/**
 * history-db.js - 批次历史独立数据库（better-sqlite3）
 *
 * 与 data.db 分开存一个文件，避免历史归档把主库撑大、也方便单独备份 / 清理。
 *   文件：默认 backend/history.db，可用环境变量 HISTORY_DB_FILE 指定（绝对或相对本目录）
 *   表：batch_history(batch_order_no 主键, data 快照 JSON, archived_at 归档时间 ms)
 *   保留：默认 3 天，可用 HISTORY_KEEP_DAYS 调整；按 archived_at 滚动清理
 *
 * 老版本把 batch_history 建在 data.db 里，这里提供 migrateFrom() 做一次性搬迁，
 * 搬完删掉旧表（数据已在新库里，不会丢）。
 */
const path = require('path');
const Database = require('better-sqlite3');

const envFile = process.env.HISTORY_DB_FILE || 'history.db';
const DB_FILE = path.isAbsolute(envFile) ? envFile : path.join(__dirname, envFile);
const KEEP_DAYS = Math.max(1, Number(process.env.HISTORY_KEEP_DAYS) || 3);
const KEEP_MS = KEEP_DAYS * 24 * 3600 * 1000;

const db = new Database(DB_FILE);
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS batch_history (
  batch_order_no TEXT PRIMARY KEY,
  data           TEXT NOT NULL,
  archived_at    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_batch_history_time ON batch_history(archived_at);
`);

const upsertStmt = db.prepare(
  'INSERT INTO batch_history (batch_order_no, data, archived_at) VALUES (?, ?, ?) ' +
  'ON CONFLICT(batch_order_no) DO UPDATE SET data = excluded.data, archived_at = excluded.archived_at'
);
const listStmt = db.prepare(
  'SELECT data, archived_at FROM batch_history WHERE archived_at > 0 ' +
  'ORDER BY archived_at DESC, rowid DESC'
);
const listRangeStmt = db.prepare(
  'SELECT data, archived_at FROM batch_history WHERE archived_at > 0 ' +
  'AND archived_at >= ? AND archived_at < ? ORDER BY archived_at DESC, rowid DESC'
);
const pruneStmt = db.prepare('DELETE FROM batch_history WHERE archived_at <= ?');
// 补全数据用：只改 data，不动 archived_at（归档时间保持原样）
const updateDataStmt = db.prepare('UPDATE batch_history SET data = ? WHERE batch_order_no = ?');
const countStmt = db.prepare('SELECT COUNT(*) AS n FROM batch_history');
const oldestStmt = db.prepare('SELECT MIN(archived_at) AS t FROM batch_history WHERE archived_at > 0');

// pairs: [[batchOrderNo, dataJson], ...]
const upsertManyTx = db.transaction(function (pairs, archivedAt) {
  pairs.forEach(function (p) {
    if (!p || !p[0] || !p[1]) return;
    upsertStmt.run(String(p[0]), String(p[1]), archivedAt);
  });
});

function upsertMany(pairs, archivedAt) {
  if (!Array.isArray(pairs) || !pairs.length) return 0;
  upsertManyTx(pairs, Number(archivedAt) || Date.now());
  return pairs.length;
}

function listAll() {
  return listStmt.all();
}

// 取某个时间区间内的归档（[from, to) 毫秒时间戳）
function listRange(from, to) {
  const a = Number(from) || 0;
  const b = Number(to) || Number.MAX_SAFE_INTEGER;
  return listRangeStmt.all(a, b);
}

// 有归档的日期（东八区 YYYY-MM-DD）与条数，供前端展示可调取的日期
function dayCounts() {
  const map = {};
  listStmt.all().forEach(function (row) {
    const t = Number(row.archived_at) || 0;
    if (!t) return;
    const d = new Date(t + 8 * 3600 * 1000);
    const key = d.getUTCFullYear() + '-' +
      String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
      String(d.getUTCDate()).padStart(2, '0');
    map[key] = (map[key] || 0) + 1;
  });
  return Object.keys(map).sort().reverse().map(function (day) {
    return { day: day, count: map[day] };
  });
}

function count() {
  const row = countStmt.get();
  return (row && row.n) || 0;
}

function oldestAt() {
  const row = oldestStmt.get();
  return (row && row.t) || 0;
}

// 删除超过保留期的记录；返回删除条数
function prune(now) {
  const cutoff = (Number(now) || Date.now()) - KEEP_MS;
  const info = pruneStmt.run(cutoff);
  return info.changes || 0;
}

// 补全某条历史快照（只改 data，不动归档时间）；返回是否命中
function updateData(batchOrderNo, dataJson) {
  const no = String(batchOrderNo || '').trim();
  if (!no || !dataJson) return false;
  const info = updateDataStmt.run(String(dataJson), no);
  return (info.changes || 0) > 0;
}

// 一次性迁移：把主库 data.db 里的老 batch_history 搬到本库，然后删掉旧表
function migrateFrom(mainDb) {
  if (!mainDb || typeof mainDb.prepare !== 'function') return { moved: 0, dropped: false };
  try {
    const exists = mainDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='batch_history'")
      .get();
    if (!exists) return { moved: 0, dropped: false };
    const rows = mainDb.prepare('SELECT batch_order_no, data, archived_at FROM batch_history').all();
    const pairs = rows
      .filter(function (r) { return r && r.batch_order_no && r.data; })
      .map(function (r) { return [r.batch_order_no, r.data, r.archived_at]; });
    // 逐条按各自的 archived_at 写入，保持原有归档时间
    const tx = db.transaction(function () {
      pairs.forEach(function (p) {
        upsertStmt.run(String(p[0]), String(p[1]), Number(p[2]) || Date.now());
      });
    });
    tx();
    mainDb.exec('DROP TABLE IF EXISTS batch_history');
    return { moved: pairs.length, dropped: true };
  } catch (err) {
    return { moved: 0, dropped: false, error: err.message };
  }
}

module.exports = {
  db,
  dbFile: DB_FILE,
  keepDays: KEEP_DAYS,
  keepMs: KEEP_MS,
  upsertMany,
  listAll,
  listRange,
  dayCounts,
  count,
  oldestAt,
  prune,
  updateData,
  migrateFrom
};
