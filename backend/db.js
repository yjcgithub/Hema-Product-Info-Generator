/**
 * db.js - SQLite 持久化层（better-sqlite3）
 *
 * 职责：
 *   1. 打开/创建数据库文件并建表（幂等）；
 *   2. 提供 meta 键值读写（用于记录 lastUpdated、累计生成次数等）。
 *
 * 说明：读路径仍在各模块的内存索引中进行，本模块只负责“持久化”与建表。
 *       旧的 JSON 数据在首次启动时由各模块的 load 逻辑导入（见 server.js），导入后 JSON 文件保留作为回滚备份。
 */
const path = require('path');
const Database = require('better-sqlite3');

// DB_FILE 支持绝对路径（便于备份/多实例），相对路径仍按本目录解析
const envDbFile = process.env.DB_FILE || 'data.db';
const DB_FILE = path.isAbsolute(envDbFile) ? envDbFile : path.join(__dirname, envDbFile);

const db = new Database(DB_FILE);
// WAL：读写并发更好、写入不易阻塞；NORMAL：兼顾安全与性能（崩溃最多丢失最后一个事务）
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');

db.exec(`
CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT
);

-- 商品（保留重复条码：用自增 id 维持原始顺序，读取按 id 升序）
CREATE TABLE IF NOT EXISTS products (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  store    TEXT NOT NULL,
  barcode  TEXT NOT NULL,
  code     TEXT NOT NULL,
  name     TEXT NOT NULL,
  deptName TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_products_store_id      ON products(store, id);
CREATE INDEX IF NOT EXISTS idx_products_store_barcode ON products(store, barcode);
CREATE INDEX IF NOT EXISTS idx_products_store_code    ON products(store, code);

-- 导入黑名单（按 id 维持加入顺序）
CREATE TABLE IF NOT EXISTS blacklist (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  store    TEXT NOT NULL,
  key      TEXT NOT NULL,
  note     TEXT NOT NULL DEFAULT '',
  added_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_blacklist_store_id ON blacklist(store, id);

-- 条码生成记录（id 越大越新；读取按 id 降序，最多保留 5000 条）
CREATE TABLE IF NOT EXISTS barcode_records (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  time    TEXT NOT NULL,
  barcode TEXT NOT NULL DEFAULT '',
  name    TEXT NOT NULL DEFAULT '',
  type    TEXT NOT NULL DEFAULT 'standard'
);

-- 公告（images 以 JSON 字符串存储）
CREATE TABLE IF NOT EXISTS announcements (
  id          TEXT PRIMARY KEY,
  enabled     INTEGER NOT NULL DEFAULT 0,
  mode        TEXT NOT NULL DEFAULT 'banner',
  title       TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL DEFAULT '',
  images      TEXT NOT NULL DEFAULT '[]',
  order_index INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL DEFAULT 0,
  updated_at  INTEGER NOT NULL DEFAULT 0
);

-- 盒马 UMS 补录记录（id 越大越新；读取按 id 降序）
-- status: success=成功补录入库 | failed=获取失败（UMS 未查到/cookie 失效/网络异常等）
CREATE TABLE IF NOT EXISTS ums_records (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  time    TEXT NOT NULL,
  input   TEXT NOT NULL DEFAULT '',
  status  TEXT NOT NULL DEFAULT 'failed',
  barcode TEXT NOT NULL DEFAULT '',
  code    TEXT NOT NULL DEFAULT '',
  name    TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  ip      TEXT NOT NULL DEFAULT ''
);

-- 本机授权（访客点击「点击授权」获取四位识别码，管理员在后台授权）
-- status: 0=待授权 | 1=已授权
CREATE TABLE IF NOT EXISTS device_auth (
  device_id     TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  remark        TEXT NOT NULL DEFAULT '',
  status        INTEGER NOT NULL DEFAULT 0,
  ip            TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL DEFAULT 0,
  authorized_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_device_auth_status ON device_auth(status);

-- 劳动能力分组（type: name=姓名组 | cap=能力组 | switch=快速切换规则）
-- data 为 JSON：name -> {names[],members[]}；cap -> {codes[]}；switch -> {on[],off[]}
CREATE TABLE IF NOT EXISTS labour_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL,
  name       TEXT NOT NULL,
  data       TEXT NOT NULL DEFAULT '{}',
  sort       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_labour_groups_type ON labour_groups(type, sort, id);

-- 劳动能力修改记录（每次保存成功一条；added/removed 等为 JSON 数组文本）
-- batch_id 用于把一次批量保存的多人生成同一批号；最多保留 5000 条
CREATE TABLE IF NOT EXISTS labour_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  time         TEXT NOT NULL,
  labor_id     TEXT NOT NULL DEFAULT '',
  person_name  TEXT NOT NULL DEFAULT '',
  work_no      TEXT NOT NULL DEFAULT '',
  batch_id     TEXT NOT NULL DEFAULT '',
  before_count INTEGER NOT NULL DEFAULT 0,
  after_count  INTEGER NOT NULL DEFAULT 0,
  added        TEXT NOT NULL DEFAULT '[]',
  removed      TEXT NOT NULL DEFAULT '[]',
  added_subs   TEXT NOT NULL DEFAULT '[]',
  removed_subs TEXT NOT NULL DEFAULT '[]',
  level_changes TEXT NOT NULL DEFAULT '[]',
  operator     TEXT NOT NULL DEFAULT '',
  ip           TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_labour_logs_labor ON labour_logs(labor_id, id);
CREATE INDEX IF NOT EXISTS idx_labour_logs_time ON labour_logs(time);

-- 班组状态修改记录（每次手动修改工作状态成功一条；from/to 同时保存状态码与中文文案）
-- user_id 为 groupCompanyUserId；operator 为授权设备识别码/备注，管理员记 admin
CREATE TABLE IF NOT EXISTS staff_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  time        TEXT NOT NULL,
  user_id     TEXT NOT NULL DEFAULT '',
  person_name TEXT NOT NULL DEFAULT '',
  from_status TEXT NOT NULL DEFAULT '',
  from_text   TEXT NOT NULL DEFAULT '',
  to_status   TEXT NOT NULL DEFAULT '',
  to_text     TEXT NOT NULL DEFAULT '',
  operator    TEXT NOT NULL DEFAULT '',
  ip          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_staff_logs_user ON staff_logs(user_id, id);
CREATE INDEX IF NOT EXISTS idx_staff_logs_time ON staff_logs(time);

-- 库存 / 补货 / 移库 / 流水查询明细（id 越大越新；最多保留 5000 条）
-- type: stock=库存查询 | replenish=补货查询 | move=移库查询 | flow=流水查询
CREATE TABLE IF NOT EXISTS query_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  time          TEXT NOT NULL,
  type          TEXT NOT NULL DEFAULT 'stock',
  input         TEXT NOT NULL DEFAULT '',
  sku_code      TEXT NOT NULL DEFAULT '',
  sku_name      TEXT NOT NULL DEFAULT '',
  dept_name     TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  result        TEXT NOT NULL DEFAULT '',
  ip            TEXT NOT NULL DEFAULT '',
  device_code   TEXT NOT NULL DEFAULT '',
  device_remark TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_query_logs_type_id ON query_logs(type, id);

-- 扫码失败反馈（条码生成页点「无法扫码」提交；管理端可编辑 / 从 UMS 重取）
-- status: new=待处理 | fixed=已修复 | ignored=已忽略
CREATE TABLE IF NOT EXISTS barcode_feedback (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at    INTEGER NOT NULL,
  input         TEXT NOT NULL DEFAULT '',
  barcode       TEXT NOT NULL DEFAULT '',
  product_code  TEXT NOT NULL DEFAULT '',
  product_name  TEXT NOT NULL DEFAULT '',
  dept_name     TEXT NOT NULL DEFAULT '',
  note          TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'new',
  resolution    TEXT NOT NULL DEFAULT '',
  resolved_at   INTEGER,
  device_id     TEXT NOT NULL DEFAULT '',
  ip            TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_barcode_feedback_status ON barcode_feedback(status, id DESC);

-- 批次单历史已迁到独立库 history.db（见 history-db.js）：
--   历史归档量大、保留期独立，放在主库里会把 data.db 撑大，也不方便单独备份/清理
`);

// 迁移：老库的 products 表补 deptName 列（SQLite 的 ADD COLUMN 无 IF NOT EXISTS，先探测）
{
  const cols = db.pragma('table_info(products)').map(c => c.name);
  if (!cols.includes('deptName')) {
    db.exec("ALTER TABLE products ADD COLUMN deptName TEXT NOT NULL DEFAULT ''");
    console.log('[db] products 表已新增 deptName 列');
  }
}

// 迁移：老库的 query_logs 表补 device_code / device_remark 列（记录授权识别码与备注）
{
  const cols = db.pragma('table_info(query_logs)').map(c => c.name);
  if (!cols.includes('device_code')) {
    db.exec("ALTER TABLE query_logs ADD COLUMN device_code TEXT NOT NULL DEFAULT ''");
    console.log('[db] query_logs 表已新增 device_code 列');
  }
  if (!cols.includes('device_remark')) {
    db.exec("ALTER TABLE query_logs ADD COLUMN device_remark TEXT NOT NULL DEFAULT ''");
    console.log('[db] query_logs 表已新增 device_remark 列');
  }
}

// 迁移：barcode_feedback 表补 reason 列（task=过不了任务 | other=其他）
{
  const cols = db.pragma('table_info(barcode_feedback)').map(c => c.name);
  if (cols.length && !cols.includes('reason')) {
    db.exec("ALTER TABLE barcode_feedback ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
    console.log('[db] barcode_feedback 表已新增 reason 列');
  }
}

// 迁移：barcode_feedback 表补 dup_count 列（同一输入+条码重复提交合并计数）
{
  const cols = db.pragma('table_info(barcode_feedback)').map(c => c.name);
  if (cols.length && !cols.includes('dup_count')) {
    db.exec('ALTER TABLE barcode_feedback ADD COLUMN dup_count INTEGER NOT NULL DEFAULT 1');
    console.log('[db] barcode_feedback 表已新增 dup_count 列');
  }
}

// 合并历史重复：同 input+barcode 且都处于「待处理」的，只保留最新一条并累加 dup_count
{
  try {
    const groups = db.prepare("SELECT input, barcode, COUNT(*) c FROM barcode_feedback WHERE status='new' GROUP BY input, barcode HAVING c > 1").all();
    groups.forEach(function (g) {
      const rows = db.prepare("SELECT id, dup_count FROM barcode_feedback WHERE status='new' AND input=? AND barcode=? ORDER BY id ASC").all(g.input, g.barcode);
      if (rows.length < 2) return;
      const keep = rows[rows.length - 1];
      const total = rows.reduce(function (a, r) { return a + (Number(r.dup_count) || 1); }, 0);
      db.prepare('UPDATE barcode_feedback SET dup_count=? WHERE id=?').run(total, keep.id);
      rows.slice(0, -1).forEach(function (r) { db.prepare('DELETE FROM barcode_feedback WHERE id=?').run(r.id); });
    });
    if (groups.length) console.log('[db] 已合并重复反馈 ' + groups.length + ' 组');
  } catch (e) { console.log('[db] 合并重复反馈失败：' + e.message); }
}

// 迁移：老库的 labour_logs 表补 level_changes 列（等级能力变更明细）
{
  const cols = db.pragma('table_info(labour_logs)').map(c => c.name);
  if (!cols.includes('level_changes')) {
    db.exec("ALTER TABLE labour_logs ADD COLUMN level_changes TEXT NOT NULL DEFAULT '[]'");
    console.log('[db] labour_logs 表已新增 level_changes 列');
  }
}

const getMetaStmt = db.prepare('SELECT v FROM meta WHERE k = ?');
const setMetaStmt = db.prepare(
  'INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v'
);

function getMeta(key, dflt) {
  const row = getMetaStmt.get(key);
  if (!row) return dflt === undefined ? null : dflt;
  return row.v;
}
function setMeta(key, value) {
  setMetaStmt.run(key, String(value));
}

module.exports = { db, getMeta, setMeta, DB_FILE };
