﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const { logAccess, logAction, logError, readLogs, getLogDates, getLogDateStr, getClientIp, cleanupOldLogs } = require(path.join(__dirname, 'logger'));
const { createAuth } = require(path.join(__dirname, 'auth'));
const { db, getMeta, setMeta } = require(path.join(__dirname, 'db'));
const ums = require(path.join(__dirname, 'hema-ums'));
const labour = require(path.join(__dirname, 'hema-labour'));
const storehouse = require(path.join(__dirname, 'hema-storehouse'));
const batch = require(path.join(__dirname, 'hema-batch'));
const staff = require(path.join(__dirname, 'hema-staff'));

const app = express();
const PORT = process.env.PORT || 3000;
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || ''; // 明文口令（建议留空，改用 ADMIN_PASSWORD_HASH）
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || ''; // scrypt$saltHex$hashHex，优先使用
const SNAPSHOT_RETENTION = parseInt(process.env.SNAPSHOT_RETENTION) || 20;
const SESSION_TTL = parseInt(process.env.SESSION_TTL) || 7200; // 会话有效期（秒），默认2小时

// 登录失败限流配置
const LOGIN_MAX_FAILS = parseInt(process.env.LOGIN_MAX_FAILS) || 5;
const LOGIN_LOCK_MS = (parseInt(process.env.LOGIN_LOCK_SECONDS) || 300) * 1000;

const { hasAdminPassword, requireAdmin, loginHandler, logoutHandler, sessionHandler, SCRYPT_META, adminSessions } = createAuth(
  ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, LOGIN_MAX_FAILS, LOGIN_LOCK_MS, SESSION_TTL
);

if (!ADMIN_PASSWORD && !SCRYPT_META) {
  console.warn('[安全警告] 未配置管理口令（ADMIN_PASSWORD 或 ADMIN_PASSWORD_HASH），所有写操作将返回 503');
} else if (ADMIN_PASSWORD === '123' || ADMIN_PASSWORD === 'admin' || ADMIN_PASSWORD === 'password') {
  console.warn('[安全警告] 当前使用默认/弱口令，强烈建议改为复杂口令或使用 ADMIN_PASSWORD_HASH（scrypt$saltHex$hashHex）');
}
if (SCRYPT_META) {
  console.log('[安全] 已加载 ADMIN_PASSWORD_HASH（scrypt），优先使用哈希校验');
}

// 获取北京时间（UTC+8），用于快照文件名和时间显示，避免服务器时区差异
function getBeijingTime() {
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
  return new Date(utcMs + 8 * 3600000);
}

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// 解析允许的跨域来源列表：未配置时默认拒绝所有跨域请求（仅允许同源）
const ALLOWED_ORIGIN_LIST = ALLOWED_ORIGINS
  ? ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
  : [];

function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGIN_LIST.includes(origin)) return true;
  const originHost = new URL(origin).hostname;
  return ALLOWED_ORIGIN_LIST.some(allowed => {
    const allowedHost = new URL(allowed).hostname;
    return originHost === allowedHost;
  });
}

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isOriginAllowed(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Password, X-Admin-Token, X-Device-Id');
    res.header('Access-Control-Allow-Credentials', 'true');
    res.header('Access-Control-Max-Age', '600');
  }
  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  next();
});

// 启动时提示 CORS 配置状态
if (ALLOWED_ORIGIN_LIST.length === 0) {
  console.warn('[CORS] 未配置 ALLOWED_ORIGINS，已拒绝所有跨域请求（同源仍可访问）');
} else {
  console.log(`[CORS] 已允许跨域来源: ${ALLOWED_ORIGIN_LIST.join(', ')}`);
}

// 拦截快照目录的静态访问，防止商品数据快照被公开下载
app.use('/snapshots', (req, res) => {
  res.status(403).json({ success: false, message: '禁止访问快照目录' });
});

// API 接口添加缓存控制，确保数据新鲜
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-cache');
  next();
});

// 每日清理一次过期日志
setInterval(cleanupOldLogs, 86400000);
cleanupOldLogs(); // 启动时清理一次

const WATCHED_FILES = [
  'common.js', 'scanner.js',
  'app.js', 'style.css',
  'weight-barcode.js', 'time-barcode.js',
  'data-management.js', 'data-management.css',
  'stats.js', 'stats.css',
  'labour.js', 'labour.css',
  'batch.js', 'batch.css',
  'staff.js', 'staff.css',

  'index.html', 'tm.html',
  'stats.html', 'zcode.html', 'labour.html', 'batch.html', 'staff.html',
  'weight-barcode.html', 'time-barcode.html',
  'data-management.html', 'api-debug.html'
];

const FRONTEND_URL = process.env.FRONTEND_URL || '';

// 前端静态资源目录：本地开发/单机部署时由本服务同源托管（生产环境前端可由独立域名承载）
const FRONTEND_DIR = path.join(__dirname, '..', 'frontend');

// 版本号和文件哈希缓存（由 computeContentVersion 统一更新，/api/version 直接读取）
let appVersion = '';
let fileHashes = {};

// SSE 版本广播：客户端池 + 心跳
const versionSSEClients = new Set();
let versionSSEPingTimer = null;

function buildVersionPayload() {
  const productsInfo = productsStore.getInfo();
  const productsSInfo = productsSStore.getInfo();
  return {
    version: appVersion,
    files: { ...fileHashes },
    data: {
      products: {
        count: productsInfo.count,
        lastUpdated: productsInfo.lastUpdated
      },
      products_s: {
        count: productsSInfo.count,
        lastUpdated: productsSInfo.lastUpdated
      }
    },
    updatedAt: new Date().toISOString()
  };
}

function formatSSEEvent(event, data, id) {
  const body = (typeof data === 'string' ? data : JSON.stringify(data || {}))
    .split(/\r?\n/).map(l => 'data: ' + l).join('\n');
  return (id ? `id: ${id}\n` : '') + (event ? `event: ${event}\n` : '') + body + '\n\n';
}

function ensureVersionSSEPing() {
  if (versionSSEPingTimer) return;
  versionSSEPingTimer = setInterval(() => {
    if (versionSSEClients.size === 0) return;
    const payload = formatSSEEvent('ping', { ts: Date.now() });
    for (const client of versionSSEClients) {
      try { client.write(payload); } catch (e) { try { client.end(); } catch (_) {} versionSSEClients.delete(client); }
    }
  }, 20000);
  try { versionSSEPingTimer.unref(); } catch (e) {}
}

function broadcastVersionUpdate() {
  if (versionSSEClients.size === 0) return;
  const payload = buildVersionPayload();
  const id = payload.updatedAt.replace(/[^0-9]/g, '');
  const data = formatSSEEvent('version', payload, id);
  for (const client of versionSSEClients) {
    try { client.write(data); } catch (e) { try { client.end(); } catch (_) {} versionSSEClients.delete(client); }
  }
  console.log(`[version] 已广播版本更新至 ${versionSSEClients.size} 个客户端: ${appVersion}`);
}

const https = require('https');
const http = require('http');

function fetchFileContent(url, maxRedirects) {
  maxRedirects = maxRedirects == null ? 5 : maxRedirects;
  return new Promise((resolve) => {
    if (maxRedirects < 0) { resolve(null); return; }
    const protocol = url.startsWith('https') ? https : http;
    const req = protocol.get(url, { timeout: 5000 }, (res) => {
      // 跟随重定向（301/302/303/307/308）
      if ([301, 302, 303, 307, 308].indexOf(res.statusCode) !== -1 && res.headers.location) {
        res.resume(); // 消费响应体
        try {
          var redirectUrl = new URL(res.headers.location, url).href;
          resolve(fetchFileContent(redirectUrl, maxRedirects - 1));
        } catch (e) {
          resolve(null);
        }
        return;
      }
      if (res.statusCode !== 200) {
        res.resume(); // 消费响应流，避免内存泄漏
        resolve(null);
        return;
      }
      var data = [];
      res.on('data', function(chunk) { data.push(chunk); });
      res.on('end', function() { resolve(Buffer.concat(data)); });
    });
    req.on('error', function() { resolve(null); });
    req.on('timeout', function() { req.destroy(); resolve(null); });
  });
}

async function computeFileHash(file) {
  if (FRONTEND_URL) {
    const url = `${FRONTEND_URL}/${file}`;
    const content = await fetchFileContent(url);
    if (content) {
      return crypto.createHash('sha256').update(content).digest('hex').substring(0, 12);
    }
    console.log(`[version] 从前端服务器获取 ${file} 失败，尝试本地`);
  }
  const localFrontendPath = path.join(FRONTEND_DIR, file);
  const filePath = fs.existsSync(localFrontendPath) ? localFrontendPath : path.join(__dirname, file);
  if (fs.existsSync(filePath)) {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex').substring(0, 12);
  }
  return null;
}

async function computeContentVersion() {
  const hash = crypto.createHash('sha256');
  let foundCount = 0;
  const newFileHashes = {};
  for (const file of WATCHED_FILES) {
    const h = await computeFileHash(file);
    newFileHashes[file] = h || 'N/A';
    if (h) {
      hash.update(h);
      foundCount++;
    }
  }
  // 更新缓存供 /api/version 使用，避免每次请求都重新获取文件
  fileHashes = newFileHashes;
  console.log(`[version] 组合哈希完成，找到 ${foundCount}/${WATCHED_FILES.length} 个文件`);
  return hash.digest('hex').substring(0, 12);
}

// ====== 使用量统计 ======
const STATS_FILE = path.join(__dirname, 'stats.json');
let stats = {
  startTime: new Date().toISOString(),
  lastActiveTime: null,
  totalRequests: 0,
  apiRequests: 0,
  barcodeQueries: 0,
  stockQueries: 0,
  replenishQueries: 0,
  barcodeGenerated: 0,
  pageViews: {},
  apiEndpoints: {},
  httpMethods: {},
  dailyStats: {},
  hourlyStats: {},
  errors: { total: 0, client: 0, server: 0 },
  dataOps: { add: 0, update: 0, delete: 0, import: 0 },
  visitors: {
    total: 0,
    today: 0,
    daily: {},
    ids: []
  }
};

const RESET_ALL_STATS_ITEMS = ['requests', 'visitors', 'barcode_queries', 'stock_queries', 'replenish_queries', 'barcode_generation', 'errors', 'data_ops'];

// ====== 条码生成记录（SQLite 存储，最多保留 5000 条；id 越大越新） ======
const BARCODE_RECORDS_FILE = path.join(__dirname, 'barcode-records.json'); // 旧 JSON，仅用于首次导入
const MAX_BARCODE_RECORDS_FILE = 5000; // 最多保留 5000 条
let barcodeRecordsCount = 0;           // 总生成次数
let cachedBarcodeRecords = null;       // 内存缓存（id 降序，即最新在前）

const dbSelBarcodeRecords = db.prepare('SELECT time, barcode, name, type FROM barcode_records ORDER BY id DESC LIMIT ?');
const dbInsBarcodeRecord = db.prepare('INSERT INTO barcode_records (time, barcode, name, type) VALUES (?, ?, ?, ?)');
const dbTrimBarcodeRecords = db.prepare(
  'DELETE FROM barcode_records WHERE id <= COALESCE((SELECT id FROM barcode_records ORDER BY id DESC LIMIT 1 OFFSET ?), -1)'
);

function loadBarcodeRecords() {
  // 首次运行：把旧的 barcode-records.json 导入数据库（仅当表为空时执行）
  if (db.prepare('SELECT COUNT(*) AS c FROM barcode_records').get().c === 0 && fs.existsSync(BARCODE_RECORDS_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(BARCODE_RECORDS_FILE, 'utf-8'));
      const records = Array.isArray(saved.records) ? saved.records : [];
      if (records.length > 0) {
        // 旧文件为「最新在前」，倒序写入使最新记录获得最大 id
        db.transaction(() => {
          for (let i = records.length - 1; i >= 0; i--) {
            const r = records[i] || {};
            dbInsBarcodeRecord.run(
              String(r.time == null ? '' : r.time),
              String(r.barcode == null ? '' : r.barcode),
              String(r.name == null ? '' : r.name),
              String(r.type == null ? '' : r.type)
            );
          }
        })();
        setMeta('barcodeRecords:total', saved.total || records.length);
        console.log(`[barcode-records] 已从 JSON 导入 ${records.length} 条到 SQLite`);
      }
    } catch (err) {
      console.error('[barcode-records] 导入失败:', err.message);
    }
  }
  barcodeRecordsCount = parseInt(getMeta('barcodeRecords:total')) || 0;
  dbTrimBarcodeRecords.run(MAX_BARCODE_RECORDS_FILE);
  cachedBarcodeRecords = null;
  const rows = dbSelBarcodeRecords.all(MAX_BARCODE_RECORDS_FILE);
  cachedBarcodeRecords = rows;
  console.log(`[barcode-records] 已从 SQLite 加载 ${rows.length} 条记录，总生成 ${barcodeRecordsCount} 次`);
}

// 追加一条生成记录：落库 + 维护内存缓存 + 清理超出上限的旧记录
function appendBarcodeRecord(record) {
  dbInsBarcodeRecord.run(record.time, record.barcode, record.name, record.type);
  dbTrimBarcodeRecords.run(MAX_BARCODE_RECORDS_FILE);
  if (cachedBarcodeRecords) {
    cachedBarcodeRecords.unshift(record);
    if (cachedBarcodeRecords.length > MAX_BARCODE_RECORDS_FILE) {
      cachedBarcodeRecords.length = MAX_BARCODE_RECORDS_FILE;
    }
  }
  barcodeWeightCacheDirty = true;
  topGeneratedProductsCacheDirty = true;
}

// 获取所有条码记录（内存缓存，最新在前）
function getAllBarcodeRecords() {
  if (cachedBarcodeRecords === null) {
    cachedBarcodeRecords = dbSelBarcodeRecords.all(MAX_BARCODE_RECORDS_FILE);
  }
  return cachedBarcodeRecords;
}

// 清空所有条码记录（统计重置用）
function clearBarcodeRecords() {
  db.prepare('DELETE FROM barcode_records').run();
  setMeta('barcodeRecords:total', 0);
  barcodeRecordsCount = 0;
  cachedBarcodeRecords = [];
}

// ====== 条码生成次数权重缓存（避免每次搜索都重建 Map） ======
let barcodeWeightCache = null;
let barcodeWeightCacheDirty = true;
let topGeneratedProductsCache = null;
let topGeneratedProductsCacheDirty = true;

function getBarcodeWeightMap() {
  if (barcodeWeightCache && !barcodeWeightCacheDirty) return barcodeWeightCache;
  barcodeWeightCache = new Map();
  for (const rec of getAllBarcodeRecords()) {
    if (rec && rec.barcode) {
      barcodeWeightCache.set(rec.barcode, (barcodeWeightCache.get(rec.barcode) || 0) + 1);
    }
  }
  barcodeWeightCacheDirty = false;
  return barcodeWeightCache;
}

// 条码生成记录类型白名单（与前端上报的 type 字段一致）
const BARCODE_RECORD_TYPES = ['standard', 'weight', 'time', 'zcode'];

// 归一化记录类型：缺失或未知类型按 standard 处理
function normalizeRecordType(t) {
  const v = String(t || '').toLowerCase();
  return BARCODE_RECORD_TYPES.includes(v) ? v : 'standard';
}

// 解析单条记录的实际类型：显式 type 合法则用之；旧数据缺 type 时按条码内容识别（Z开头折扣码）
function resolveRecordType(rec) {
  if (rec && BARCODE_RECORD_TYPES.includes(String(rec.type || '').toLowerCase())) {
    return rec.type.toLowerCase();
  }
  if (rec && /^[zZ]\d{19,27}$/.test(String(rec.barcode || '').trim())) {
    return 'zcode';
  }
  return 'standard';
}

function getBarcodeRecordsPage(page, pageSize, type) {
  let records = getAllBarcodeRecords();
  // 类型筛选（白名单校验，非法值不过滤）
  const filterType = String(type || '').toLowerCase();
  if (filterType && BARCODE_RECORD_TYPES.includes(filterType)) {
    records = records.filter(r => normalizeRecordType(r && r.type) === filterType);
  }
  const total = records.length;
  const p = Math.max(1, parseInt(page) || 1);
  const ps = Math.max(1, Math.min(100, parseInt(pageSize) || 20));
  const totalPages = Math.ceil(total / ps);
  const start = (p - 1) * ps;
  // 输出时规范化类型（旧数据无 type 字段时按 standard 展示），不改动落库原始记录
  const data = records.slice(start, start + ps)
    .map(r => Object.assign({}, r, { type: normalizeRecordType(r && r.type) }));
  return {
    records: data,
    total: total,
    totalCount: barcodeRecordsCount,
    page: p,
    pageSize: ps,
    totalPages: totalPages
  };
}

function getTopGeneratedProducts(limit) {
  const lim = Math.max(1, Math.min(50, parseInt(limit) || 15));
  if (topGeneratedProductsCache && !topGeneratedProductsCacheDirty && topGeneratedProductsCache.limit === lim) {
    return topGeneratedProductsCache.data;
  }

  const grouped = new Map();
  for (const rec of getAllBarcodeRecords()) {
    const barcode = String(rec && rec.barcode || '').trim();
    const name = String(rec && rec.name || '').trim();
    const recType = resolveRecordType(rec);
    if (!barcode && !name) continue;
    const key = barcode || name;
    if (!grouped.has(key)) {
      grouped.set(key, {
        barcode: barcode,
        name: name,
        type: recType,
        count: 0,
        lastTime: String(rec && rec.time || '')
      });
    }
    const item = grouped.get(key);
    item.count++;
    if (!item.name && name) item.name = name;
    if (!item.barcode && barcode) item.barcode = barcode;
    if (recType !== 'standard') item.type = recType;
    if (String(rec && rec.time || '') > item.lastTime) item.lastTime = String(rec && rec.time || '');
  }

  const result = Array.from(grouped.values())
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (String(b.lastTime) !== String(a.lastTime)) {
        return String(b.lastTime).localeCompare(String(a.lastTime));
      }
      return String(a.barcode || a.name).localeCompare(String(b.barcode || b.name));
    })
    .slice(0, lim)
    .map(item => ({
      barcode: item.barcode,
      name: item.name,
      type: item.type,
      count: item.count
    }));

  topGeneratedProductsCache = { limit: lim, data: result };
  topGeneratedProductsCacheDirty = false;
  return result;
}

function normalizeResetItems(items) {
  if (!Array.isArray(items)) return RESET_ALL_STATS_ITEMS.slice();
  const normalized = items
    .map(item => String(item || '').trim().toLowerCase())
    .filter(item => RESET_ALL_STATS_ITEMS.includes(item));
  return normalized.length > 0 ? Array.from(new Set(normalized)) : RESET_ALL_STATS_ITEMS.slice();
}

function zeroDailyStatsField(field) {
  for (const date of Object.keys(stats.dailyStats || {})) {
    if (stats.dailyStats[date]) stats.dailyStats[date][field] = 0;
  }
}

function pruneEmptyDailyStats() {
  for (const date of Object.keys(stats.dailyStats || {})) {
    const item = stats.dailyStats[date] || {};
    const hasValue = (item.requests || 0) > 0 ||
      (item.apiRequests || 0) > 0 ||
      (item.barcodeQueries || 0) > 0 ||
      (item.stockQueries || 0) > 0 ||
      (item.replenishQueries || 0) > 0 ||
      (item.barcodeGenerated || 0) > 0 ||
      (item.errors || 0) > 0;
    if (!hasValue) delete stats.dailyStats[date];
  }
}

// ====== 访客 ID 的 Set 镜像（O(1) 查重，stats.visitors.ids 仍是数组用于序列化） ======
let visitorIdsSet = new Set();          // 全局访客 ID 集合
let dailyVisitorSets = {};              // 日期 -> Set<visitorId>

function rebuildVisitorSets() {
  visitorIdsSet = new Set(stats.visitors.ids || []);
  dailyVisitorSets = {};
  for (const date of Object.keys(stats.visitors.daily || {})) {
    dailyVisitorSets[date] = new Set(stats.visitors.daily[date].visitors || []);
  }
}

function loadStats() {
  if (fs.existsSync(STATS_FILE)) {
    try {
      const content = fs.readFileSync(STATS_FILE, 'utf-8');
      const saved = JSON.parse(content);
      Object.assign(stats, {
        totalRequests: saved.totalRequests || 0,
        apiRequests: saved.apiRequests || 0,
        barcodeQueries: saved.barcodeQueries || 0,
        stockQueries: saved.stockQueries || 0,
        replenishQueries: saved.replenishQueries || 0,
        barcodeGenerated: saved.barcodeGenerated || 0,
        pageViews: saved.pageViews || {},
        apiEndpoints: saved.apiEndpoints || {},
        httpMethods: saved.httpMethods || {},
        dailyStats: saved.dailyStats || {},
        hourlyStats: saved.hourlyStats || {},
        errors: saved.errors || { total: 0, client: 0, server: 0 },
        dataOps: saved.dataOps || { add: 0, update: 0, delete: 0, import: 0 },
        visitors: saved.visitors || { total: 0, today: 0, daily: {}, ids: [] },
        startTime: saved.startTime || new Date().toISOString(),
        lastActiveTime: saved.lastActiveTime || null
      });
      rebuildVisitorSets();
      console.log('[stats] 已加载统计数据');
    } catch (err) {
      console.error('[stats] 加载失败:', err.message);
    }
  }
}
loadStats();
loadBarcodeRecords();

let saveStatsTimer = null;
const STATS_RETENTION_DAYS = 90; // dailyStats/hourlyStats 保留天数

// 清理过期的 dailyStats / hourlyStats / dailyVisitorSets（避免长期运行后内存膨胀）
function cleanupOldDailyStats() {
  const cutoff = getLogDateStr(new Date(getBeijingTime().getTime() - STATS_RETENTION_DAYS * 86400000));
  let cleaned = 0;
  for (const date of Object.keys(stats.dailyStats || {})) {
    if (date < cutoff) { delete stats.dailyStats[date]; cleaned++; }
  }
  for (const date of Object.keys(stats.hourlyStats || {})) {
    if (date < cutoff) { delete stats.hourlyStats[date]; cleaned++; }
  }
  for (const date of Object.keys(stats.visitors.daily || {})) {
    if (date < cutoff) {
      delete stats.visitors.daily[date];
      delete dailyVisitorSets[date];
      cleaned++;
    }
  }
  return cleaned;
}

function scheduleSaveStats() {
  if (saveStatsTimer) return;
  saveStatsTimer = setTimeout(() => {
    saveStatsTimer = null;
    // 保存前清理过期数据
    const cleaned = cleanupOldDailyStats();
    if (cleaned > 0) console.log(`[stats] 已清理 ${cleaned} 个过期日统计条目`);
    const tmpFile = STATS_FILE + '.tmp';
    // 异步写入：不阻塞事件循环
    fs.writeFile(tmpFile, JSON.stringify(stats), 'utf-8', (err) => {
      if (err) { console.error('[stats] 写入失败:', err.message); return; }
      fs.rename(tmpFile, STATS_FILE, (err) => {
        if (err) console.error('[stats] 重命名失败:', err.message);
      });
    });
  }, 2000);
}

function getTodayStr() {
  const d = getBeijingTime();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// YYYY-MM-DD 加减天数（移库查询默认按 3 天区间）
function shiftDateStr(dateStr, days) {
  const parts = String(dateStr || '').split('-').map(Number);
  if (parts.length !== 3 || parts.some(n => isNaN(n))) return getTodayStr();
  const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  d.setUTCDate(d.getUTCDate() + days);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function getHourStr() {
  return String(getBeijingTime().getHours()).padStart(2, '0');
}

// 将具体路径规范化为 API 端点模式（如 /api/products/barcode/123 → /api/products/barcode/:barcode）
function normalizeApiEndpoint(reqPath) {
  let p = reqPath.split('?')[0];
  // /api/products/barcode/xxx → /api/products/barcode/:barcode
  p = p.replace(/\/api\/(products|products-s)\/barcode\/[^/]+/, '/api/$1/barcode/:barcode');
  // /api/products/code/xxx → /api/products/code/:code
  p = p.replace(/\/api\/(products|products-s)\/code\/[^/]+/, '/api/$1/code/:code');
  // /api/products/xxx (PUT/DELETE 单条) → /api/products/:barcode
  p = p.replace(/\/api\/(products|products-s)\/[^/]+$/, '/api/$1/:barcode');
  // /api/products/snapshots/xxx/restore
  p = p.replace(/\/api\/(products|products-s)\/snapshots\/[^/]+\/restore/, '/api/$1/snapshots/:file/restore');
  // /api/products/snapshots/xxx/diff
  p = p.replace(/\/api\/(products|products-s)\/snapshots\/[^/]+\/diff/, '/api/$1/snapshots/:file/diff');
  return p;
}

const SKIP_STATS_PATHS = [
  '/api/stats',
  '/api/stats/barcode',
  '/api/stats/barcode-records',
  '/api/stats/query-records',
  '/api/stats/pageview',
  '/api/stats/visitor',
  '/api/stats/reset',
  '/api/logs',
  '/api/logs/dates',
  '/api/version',
  '/api/version/stream',
  '/api/auth/session',
  '/api/announcement',
  '/api/announcements',
  '/api/announcement/upload',
  '/stats',
  '/favicon.ico',
  '/stats.html',
  '/stats.css',
  '/stats.js'
];

app.use((req, res, next) => {
  // 最后活跃时间（所有请求都更新，包括跳过统计的）
  stats.lastActiveTime = new Date().toISOString();
  const startTime = Date.now();

  if (SKIP_STATS_PATHS.includes(req.path)) {
    scheduleSaveStats();
    res.on('finish', () => {
      const duration = Date.now() - startTime;
      logAccess(req, res, duration);
    });
    return next();
  }

  const today = getTodayStr();
  const hour = getHourStr();
  const reqPath = req.path;

  stats.totalRequests++;

  if (!stats.dailyStats[today]) {
    stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, stockQueries: 0, replenishQueries: 0, barcodeGenerated: 0, errors: 0 };
  }
  stats.dailyStats[today].requests++;

  if (!stats.hourlyStats[today]) {
    stats.hourlyStats[today] = {};
  }
  stats.hourlyStats[today][hour] = (stats.hourlyStats[today][hour] || 0) + 1;

  stats.httpMethods[req.method] = (stats.httpMethods[req.method] || 0) + 1;

  // 页面访问统计（.html 文件）
  if (/\.html$/i.test(reqPath)) {
    const page = reqPath.replace(/^\//, '');
    stats.pageViews[page] = (stats.pageViews[page] || 0) + 1;
  }

  if (reqPath.startsWith('/api/')) {
    stats.apiRequests++;
    stats.dailyStats[today].apiRequests++;

    const endpoint = normalizeApiEndpoint(reqPath);
    stats.apiEndpoints[endpoint] = (stats.apiEndpoints[endpoint] || 0) + 1;

    if (reqPath.includes('/barcode/') || reqPath.includes('/query') || reqPath.includes('/search')) {
      stats.barcodeQueries++;
      stats.dailyStats[today].barcodeQueries++;
    }

    // 库存查询统计（GET /api/products/ums-stock：按商品编码/条码查盒马实时库存）
    if (reqPath === '/api/products/ums-stock') {
      stats.stockQueries++;
      stats.dailyStats[today].stockQueries = (stats.dailyStats[today].stockQueries || 0) + 1;
    }

    // 补货查询统计（GET /api/products/ums-replenish：按商品编码查盒马补货单）
    if (reqPath === '/api/products/ums-replenish') {
      stats.replenishQueries++;
      stats.dailyStats[today].replenishQueries = (stats.dailyStats[today].replenishQueries || 0) + 1;
    }

    // 数据操作统计
    if (reqPath.includes('/import')) {
      stats.dataOps.import++;
    } else if (req.method === 'POST' && /^\/api\/(products|products-s)$/.test(reqPath)) {
      stats.dataOps.add++;
    } else if (req.method === 'PUT') {
      stats.dataOps.update++;
    } else if (req.method === 'DELETE' && /^\/api\/(products|products-s)\//.test(reqPath)) {
      stats.dataOps.delete++;
    }
  }

  // 响应完成后统计错误（仅统计 API 请求的错误，不统计静态资源 404）
  res.on('finish', () => {
    const status = res.statusCode;
    const duration = Date.now() - startTime;

    // 记录访问日志
    logAccess(req, res, duration);

    if (status >= 400 && reqPath.startsWith('/api/')) {
      stats.errors.total++;
      if (!stats.dailyStats[today]) stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, stockQueries: 0, replenishQueries: 0, errors: 0 };
      stats.dailyStats[today].errors = (stats.dailyStats[today].errors || 0) + 1;
      if (status >= 500) {
        stats.errors.server++;
      } else {
        stats.errors.client++;
      }
      // 记录错误日志（400 以上的 API 错误）
      logError(req, new Error(`HTTP ${status}`), { statusCode: status });
      scheduleSaveStats();
    }
  });

  scheduleSaveStats();
  next();
});

app.get('/api/stats', (req, res) => {
  res.json({
    success: true,
    data: {
      startTime: stats.startTime,
      lastActiveTime: stats.lastActiveTime,
      totalRequests: stats.totalRequests,
      apiRequests: stats.apiRequests,
      barcodeQueries: stats.barcodeQueries,
      stockQueries: stats.stockQueries,
      replenishQueries: stats.replenishQueries,
      barcodeGenerated: stats.barcodeGenerated,
      pageViews: stats.pageViews,
      apiEndpoints: stats.apiEndpoints,
      httpMethods: stats.httpMethods,
      dailyStats: stats.dailyStats,
      hourlyStats: stats.hourlyStats,
      errors: stats.errors,
      dataOps: stats.dataOps,
      topGeneratedProducts: getTopGeneratedProducts(15),
      visitors: {
        total: stats.visitors.total,
        today: stats.visitors.today,
        daily: stats.visitors.daily
      }
    }
  });
});

// 条码生成上报（接收详细内容）
app.post('/api/stats/barcode', (req, res) => {
  stats.barcodeGenerated++;
  barcodeRecordsCount++;
  setMeta('barcodeRecords:total', barcodeRecordsCount);
  const today = getTodayStr();
  if (!stats.dailyStats[today]) {
    stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, stockQueries: 0, replenishQueries: 0, barcodeGenerated: 0, errors: 0 };
  }
  stats.dailyStats[today].barcodeGenerated = (stats.dailyStats[today].barcodeGenerated || 0) + 1;

  const body = req.body || {};
  const record = {
    time: new Date().toISOString(),
    barcode: body.barcode ? String(body.barcode).slice(0, 100) : '',
    name: body.name ? String(body.name).slice(0, 100) : '',
    type: body.type ? String(body.type).slice(0, 20) : 'standard'
  };
  if (record.barcode || record.name) {
    appendBarcodeRecord(record); // 落库 + 维护缓存 + 标记权重统计需重建
  }

  scheduleSaveStats();
  res.json({ success: true });
});

// 页面访问上报
app.post('/api/stats/pageview', (req, res) => {
  const body = req.body || {};
  const page = body.page ? String(body.page).replace(/^\//, '').slice(0, 100) : '';
  if (page) {
    stats.pageViews[page] = (stats.pageViews[page] || 0) + 1;
    scheduleSaveStats();
  }
  res.json({ success: true });
});

// 访客上报（设备指纹方式）
app.post('/api/stats/visitor', (req, res) => {
  const body = req.body || {};
  const visitorId = body.visitorId ? String(body.visitorId).slice(0, 64) : '';
  if (!visitorId) {
    return res.json({ success: true, isNew: false });
  }
  const today = getTodayStr();
  let isNew = false;
  // O(1) 查重：用 Set 镜像判断是否为新访客
  if (!visitorIdsSet.has(visitorId)) {
    visitorIdsSet.add(visitorId);
    stats.visitors.ids.push(visitorId);
    stats.visitors.total = stats.visitors.ids.length;
    isNew = true;
  }
  if (!stats.visitors.daily[today]) {
    stats.visitors.daily[today] = { visitors: [], count: 0 };
    dailyVisitorSets[today] = new Set();
  }
  const todayData = stats.visitors.daily[today];
  if (!dailyVisitorSets[today].has(visitorId)) {
    dailyVisitorSets[today].add(visitorId);
    todayData.visitors.push(visitorId);
    todayData.count = todayData.visitors.length;
    stats.visitors.today = todayData.count;
  }
  scheduleSaveStats();
  res.json({ success: true, isNew: isNew });
});

// 查询条码生成记录（需鉴权，支持分页与类型筛选 ?type=standard|weight|time|zcode）
// ===== 扫码失败反馈（条码生成页提交 → 管理端处理）=====
// 公开提交：同一 IP 3 秒 1 次；管理端可编辑 / 从 UMS 重取 / 标记修复
const feedbackRateMap = new Map();
app.post('/api/barcode-feedback', (req, res) => {
  try {
    const body = req.body || {};
    const input = String(body.input || '').trim().slice(0, 200);
    if (!input) return res.status(400).json({ success: false, message: '缺少条码内容' });
    const ip = getClientIp(req) || '';
    const now = Date.now();
    const last = feedbackRateMap.get(ip) || 0;
    if (now - last < 3000) return res.status(429).json({ success: false, message: '提交太频繁，请稍后再试' });
    feedbackRateMap.set(ip, now);
    if (feedbackRateMap.size > 500) {
      for (const [k, t] of feedbackRateMap) if (now - t > 60000) feedbackRateMap.delete(k);
    }
    const barcode = String(body.barcode || '').trim().slice(0, 200);
    const productCode = String(body.productCode || '').trim().slice(0, 100);
    const productName = String(body.productName || '').trim().slice(0, 200);
    const deptName = String(body.deptName || '').trim().slice(0, 100);
    const note = String(body.note || '').trim().slice(0, 1000);
    const reason = ['task', 'other'].includes(String(body.reason || '')) ? String(body.reason) : '';
    const deviceId = String(req.headers['x-device-id'] || '').trim().slice(0, 100);

    // 重复提交合并：同一 input + barcode 且仍「待处理」→ 更新那一条（次数 +1），不再新增
    const dup = db.prepare("SELECT * FROM barcode_feedback WHERE status='new' AND input=? AND barcode=? ORDER BY id DESC LIMIT 1").get(input, barcode);
    if (dup) {
      db.prepare('UPDATE barcode_feedback SET created_at=?, product_code=?, product_name=?, dept_name=?, note=?, reason=?, dup_count=?, device_id=?, ip=? WHERE id=?')
        .run(
          now,
          productCode || dup.product_code,
          productName || dup.product_name,
          deptName || dup.dept_name,
          note || dup.note,
          reason || dup.reason,
          (Number(dup.dup_count) || 1) + 1,
          deviceId || dup.device_id,
          ip,
          dup.id
        );
      return res.json({ success: true, id: dup.id, merged: true, dupCount: (Number(dup.dup_count) || 1) + 1 });
    }

    const info = db.prepare(
      'INSERT INTO barcode_feedback (created_at, input, barcode, product_code, product_name, dept_name, note, reason, status, device_id, ip) ' +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)"
    ).run(now, input, barcode, productCode, productName, deptName, note, reason, deviceId, ip);
    res.json({ success: true, id: info.lastInsertRowid });
  } catch (err) {
    res.status(500).json({ success: false, message: '提交失败：' + err.message });
  }
});

// 管理端列表
app.get('/api/barcode-feedback', requireAdmin, (req, res) => {
  try {
    const status = ['new', 'fixed', 'ignored'].includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const keyword = String(req.query.keyword || '').trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
    const where = [];
    const args = [];
    if (status) { where.push('status = ?'); args.push(status); }
    if (keyword) {
      where.push('(input LIKE ? OR barcode LIKE ? OR product_code LIKE ? OR product_name LIKE ? OR note LIKE ?)');
      const q = '%' + keyword + '%';
      args.push(q, q, q, q, q);
    }
    const w = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const total = db.prepare('SELECT COUNT(*) c FROM barcode_feedback' + w).get(...args).c;
    const items = db.prepare('SELECT * FROM barcode_feedback' + w + ' ORDER BY id DESC LIMIT ? OFFSET ?')
      .all(...args, pageSize, (page - 1) * pageSize);
    const counts = { all: 0, new: 0, fixed: 0, ignored: 0 };
    db.prepare('SELECT status, COUNT(*) c FROM barcode_feedback GROUP BY status').all().forEach(function (r) {
      counts[r.status] = r.c;
      counts.all += r.c;
    });
    res.json({ success: true, total: total, page: page, pages: Math.max(1, Math.ceil(total / pageSize)), items: items, counts: counts });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取失败：' + err.message });
  }
});

// 管理端操作：update=编辑 | refetch=从 UMS 重取 | fixed/ignored/reopen=改状态
app.post('/api/barcode-feedback/:id', requireAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ success: false, message: '记录 ID 无效' });
    const row = db.prepare('SELECT * FROM barcode_feedback WHERE id = ?').get(id);
    if (!row) return res.status(404).json({ success: false, message: '记录不存在' });
    const body = req.body || {};
    const action = String(body.action || '').toLowerCase();

    if (action === 'update') {
      const str = function (v, max) { return String(v == null ? '' : v).trim().slice(0, max || 200); };
      const status = ['new', 'fixed', 'ignored'].includes(String(body.status || '')) ? String(body.status) : row.status;
      const reason = ['task', 'other', ''].includes(String(body.reason || '')) ? String(body.reason || '') : row.reason;
      db.prepare('UPDATE barcode_feedback SET input=?, barcode=?, product_code=?, product_name=?, dept_name=?, note=?, reason=?, status=?, resolved_at=? WHERE id=?')
        .run(
          str(body.input, 200),
          str(body.barcode, 200),
          str(body.productCode, 100),
          str(body.productName, 200),
          str(body.deptName, 100),
          str(body.note, 1000),
          reason,
          status,
          status === 'new' ? null : (row.resolved_at || Date.now()),
          id
        );
      return res.json({ success: true, item: db.prepare('SELECT * FROM barcode_feedback WHERE id=?').get(id) });
    }

    if (action === 'refetch') {
      const key = String(row.input || row.barcode || row.product_code || '').trim();
      if (!key) return res.json({ success: false, message: '没有可查询的条码/编码' });
      const r = await ums.queryItem(key);
      if (!r.ok || !r.item) return res.json({ success: false, message: r.message || 'UMS 未查到该商品' });
      const it = r.item;
      const resolution = 'UMS 重取 ' + new Date().toLocaleString('zh-CN', { hour12: false }) +
        '：编码 ' + (it.code || '-') + ' / 条码 ' + (it.barcode || '-') + ' / ' + (it.name || '-');
      db.prepare("UPDATE barcode_feedback SET barcode=?, product_code=?, product_name=?, dept_name=?, resolution=?, status='fixed', resolved_at=? WHERE id=?")
        .run(
          String(it.barcode || row.barcode || '').slice(0, 200),
          String(it.code || row.product_code || '').slice(0, 100),
          String(it.name || row.product_name || '').slice(0, 200),
          String(it.deptName || row.dept_name || '').slice(0, 100),
          resolution, Date.now(), id
        );
      return res.json({ success: true, item: db.prepare('SELECT * FROM barcode_feedback WHERE id=?').get(id) });
    }

    const st = action === 'fixed' ? 'fixed' : (action === 'ignored' ? 'ignored' : (action === 'reopen' ? 'new' : ''));
    if (!st) return res.json({ success: false, message: '未知操作' });
    db.prepare('UPDATE barcode_feedback SET status=?, resolved_at=? WHERE id=?')
      .run(st, st === 'new' ? null : Date.now(), id);
    res.json({ success: true, item: db.prepare('SELECT * FROM barcode_feedback WHERE id=?').get(id) });
  } catch (err) {
    res.status(500).json({ success: false, message: '操作失败：' + err.message });
  }
});

// 管理端删除
app.delete('/api/barcode-feedback/:id', requireAdmin, (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    db.prepare('DELETE FROM barcode_feedback WHERE id=?').run(id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: '删除失败：' + err.message });
  }
});

app.get('/api/stats/barcode-records', requireAdmin, (req, res) => {
  const page = req.query.page;
  const pageSize = req.query.pageSize;
  const type = req.query.type;
  if (page || pageSize) {
    const result = getBarcodeRecordsPage(page, pageSize, type);
    res.json({ success: true, data: result });
    return;
  }
  // 兼容旧版：不传分页参数时返回全部记录（仍支持类型筛选）
  {
    const filteredRecords = type && BARCODE_RECORD_TYPES.includes(String(type).toLowerCase())
      ? getAllBarcodeRecords().filter(r => resolveRecordType(r) === String(type).toLowerCase())
      : getAllBarcodeRecords();
    // 输出时规范化类型（旧数据无 type 字段时按条码内容识别）
    const allRecords = filteredRecords
      .map(r => Object.assign({}, r, { type: resolveRecordType(r) }));
    res.json({
      success: true,
      data: {
        records: allRecords,
        total: allRecords.length,
        page: 1,
        pageSize: allRecords.length,
        totalPages: 1
      }
    });
    return;
  }
});

// 重置统计数据（需鉴权）
app.post('/api/stats/reset', requireAdmin, (req, res) => {
  const resetItems = normalizeResetItems((req.body || {}).items);
  const isFullReset = resetItems.length === RESET_ALL_STATS_ITEMS.length &&
    RESET_ALL_STATS_ITEMS.every(item => resetItems.includes(item));
  const oldStartTime = stats.startTime;
  const oldStats = {
    totalRequests: stats.totalRequests,
    apiRequests: stats.apiRequests,
    barcodeQueries: stats.barcodeQueries,
    stockQueries: stats.stockQueries,
    replenishQueries: stats.replenishQueries,
    barcodeGenerated: stats.barcodeGenerated,
    errors: Object.assign({}, stats.errors),
    dataOps: Object.assign({}, stats.dataOps),
    visitors: { total: stats.visitors.total, today: stats.visitors.today }
  };

  if (saveStatsTimer) { clearTimeout(saveStatsTimer); saveStatsTimer = null; }

  if (isFullReset) {
    stats = {
      startTime: new Date().toISOString(),
      lastActiveTime: null,
      totalRequests: 0,
      apiRequests: 0,
      barcodeQueries: 0,
      stockQueries: 0,
      replenishQueries: 0,
      barcodeGenerated: 0,
      pageViews: {},
      apiEndpoints: {},
      httpMethods: {},
      dailyStats: {},
      hourlyStats: {},
      errors: { total: 0, client: 0, server: 0 },
      dataOps: { add: 0, update: 0, delete: 0, import: 0 },
      visitors: {
        total: 0,
        today: 0,
        daily: {},
        ids: []
      }
    };
    clearBarcodeRecords();
    barcodeWeightCache = null;
    barcodeWeightCacheDirty = true;
    topGeneratedProductsCache = null;
    topGeneratedProductsCacheDirty = true;
    visitorIdsSet = new Set();
    dailyVisitorSets = {};
    dbDelAllQueryLogs.run();
  } else {
    if (resetItems.includes('requests')) {
      stats.totalRequests = 0;
      stats.apiRequests = 0;
      stats.pageViews = {};
      stats.apiEndpoints = {};
      stats.httpMethods = {};
      stats.hourlyStats = {};
      zeroDailyStatsField('requests');
      zeroDailyStatsField('apiRequests');
    }
    if (resetItems.includes('visitors')) {
      stats.visitors = { total: 0, today: 0, daily: {}, ids: [] };
      visitorIdsSet = new Set();
      dailyVisitorSets = {};
    }
    if (resetItems.includes('barcode_queries')) {
      stats.barcodeQueries = 0;
      zeroDailyStatsField('barcodeQueries');
    }
    if (resetItems.includes('stock_queries')) {
      stats.stockQueries = 0;
      zeroDailyStatsField('stockQueries');
      dbDelQueryLogsByType.run('stock');
    }
    if (resetItems.includes('replenish_queries')) {
      stats.replenishQueries = 0;
      zeroDailyStatsField('replenishQueries');
      dbDelQueryLogsByType.run('replenish');
    }
    if (resetItems.includes('barcode_generation')) {
      stats.barcodeGenerated = 0;
      zeroDailyStatsField('barcodeGenerated');
      clearBarcodeRecords();
      barcodeWeightCache = null;
      barcodeWeightCacheDirty = true;
      topGeneratedProductsCache = null;
      topGeneratedProductsCacheDirty = true;
    }
    if (resetItems.includes('errors')) {
      stats.errors = { total: 0, client: 0, server: 0 };
      zeroDailyStatsField('errors');
    }
    if (resetItems.includes('data_ops')) {
      stats.dataOps = { add: 0, update: 0, delete: 0, import: 0 };
    }
    pruneEmptyDailyStats();
  }

  logAction(req, 'reset_stats', 'stats', { oldStartTime, oldStats, resetItems, fullReset: isFullReset });
  scheduleSaveStats();
  res.json({
    success: true,
    message: isFullReset ? '统计已全部重置' : '已按所选项目重置统计',
    oldStartTime,
    resetItems,
    fullReset: isFullReset
  });
});

// ====== 日志查询接口（需鉴权） ======

// 获取可用日志日期列表
app.get('/api/logs/dates', requireAdmin, (req, res) => {
  const type = req.query.type || 'access';
  const validTypes = ['access', 'action', 'error'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({ success: false, message: 'type 参数必须是 access/action/error' });
  }
  const dates = getLogDates(type);
  res.json({ success: true, data: dates });
});

// 查询日志（支持分页、关键词筛选）
app.get('/api/logs', requireAdmin, (req, res) => {
  const type = req.query.type || 'access';
  const date = req.query.date || getLogDateStr();
  const page = parseInt(req.query.page) || 1;
  const pageSize = parseInt(req.query.pageSize) || 50;
  const keyword = req.query.keyword || '';

  const validTypes = ['access', 'action', 'error'];
  if (!validTypes.includes(type)) {
    return res.status(400).json({ success: false, message: 'type 参数必须是 access/action/error' });
  }

  readLogs(type, date, { page, pageSize, keyword }, (err, result) => {
    if (err) {
      return res.status(500).json({ success: false, message: '日志读取失败', error: err.message });
    }
    res.json({ success: true, data: result });
  });
});

app.post('/api/auth/login', loginHandler);
app.post('/api/auth/logout', logoutHandler);
app.get('/api/auth/session', sessionHandler);

// 稳定 Top-K 选择：按 cmp 升序保留前 k 个，键相等时保持输入顺序。
// 与「稳定排序后 slice(0, k)」结果等价，但避免对全部候选项做 O(m log m) 全量排序。
function selectTopK(arr, k, cmp) {
  if (k <= 0 || arr.length === 0) return [];
  // 需要全部结果时直接稳定排序，避免大 k 下插入位移退化为 O(m²)
  if (k >= arr.length) return arr.slice().sort(cmp);
  const top = [];
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    // 在已选序列中定位插入点：跳过所有「应排在 c 之后」的元素，相等者之后插入以保持稳定
    let pos = top.length;
    while (pos > 0 && cmp(top[pos - 1], c) > 0) pos--;
    if (top.length < k) {
      top.splice(pos, 0, c);
    } else if (pos < k) {
      top.splice(pos, 0, c);
      top.pop();
    }
  }
  return top;
}

function createProductStore(fileName) {
  let data = [];
  let lastUpdated = 0;
  // ====== 内存索引：O(1) 查询 barcode / code ======
  let barcodeIndex = new Map();  // barcode -> item 引用
  let codeIndex = new Map();     // code   -> item[] 引用
  let suffixIndex = new Map();   // barcode 后 4 位 -> item[] 引用（4 位短输入 O(1) 匹配）

  // ====== SQLite 持久化（读路径仍走内存索引，此处只负责落库） ======
  const storeKey = fileName.replace(/\.json$/i, '');
  const jsonFile = path.join(__dirname, fileName);
  const rowIds = new WeakMap();  // item 对象 -> products.id，用于精确更新/删除（条码可能重复）
  const dbInsProduct = db.prepare('INSERT INTO products (store, barcode, code, name, deptName) VALUES (?, ?, ?, ?, ?)');
  const dbDelProduct = db.prepare('DELETE FROM products WHERE id = ?');
  const dbDelAllProducts = db.prepare('DELETE FROM products WHERE store = ?');
  const dbSelProducts = db.prepare('SELECT id, barcode, code, name, deptName FROM products WHERE store = ? ORDER BY id');
  const dbUpdProduct = db.prepare('UPDATE products SET barcode = ?, code = ?, name = ?, deptName = ? WHERE id = ?');

  // 首次运行：把旧的 products*.json 导入数据库（仅当该数据集在库中为空时执行）
  function importProductsFromJsonIfEmpty() {
    if (db.prepare('SELECT COUNT(*) AS c FROM products WHERE store = ?').get(storeKey).c > 0) return;
    if (!fs.existsSync(jsonFile)) return;
    let arr;
    try { arr = JSON.parse(fs.readFileSync(jsonFile, 'utf-8')); } catch (e) { return; }
    if (!Array.isArray(arr) || arr.length === 0) return;
    const rows = arr.map(it => ({
      barcode: String((it && it.barcode) || ''),
      code: String((it && it.code) || ''),
      name: String((it && it.name) || ''),
      deptName: String((it && it.deptName) || '')
    }));
    db.transaction((list) => {
      for (const it of list) dbInsProduct.run(storeKey, it.barcode, it.code, it.name, it.deptName);
    })(rows);
    try { setMeta(`${storeKey}:lastUpdated`, fs.statSync(jsonFile).mtimeMs); } catch (e) { /* 忽略 */ }
    console.log(`[${fileName}] 已从 JSON 导入 ${rows.length} 条到 SQLite`);
  }

  // 全量落库（全量替换 / 快照恢复用）：清空后按内存顺序重建
  function persistAllProducts() {
    db.transaction((list) => {
      dbDelAllProducts.run(storeKey);
      for (const it of list) dbInsProduct.run(storeKey, it.barcode, it.code, it.name, it.deptName || '');
    })(data);
    const rows = dbSelProducts.all(storeKey);
    for (let i = 0; i < rows.length; i++) {
      if (data[i]) rowIds.set(data[i], rows[i].id);
    }
    setMeta(`${storeKey}:lastUpdated`, lastUpdated);
  }

  // ====== 规范化/小写预计算缓存（WeakMap：随 item 对象 GC，无内存泄漏） ======
  const normCache = new WeakMap();
  function getNorm(item) {
    let v = normCache.get(item);
    if (!v) {
      const barcodeRaw = String(item.barcode || '');
      const codeRaw = String(item.code || '');
      const nameRaw = String(item.name || '');
      v = {
        barcodeL: barcodeRaw.toLowerCase(),
        barcodeT: barcodeRaw.trim(),
        barcodeLen: barcodeRaw.length,
        codeL: codeRaw.toLowerCase(),
        codeT: codeRaw.trim(),
        nameL: nameRaw.toLowerCase()
      };
      normCache.set(item, v);
    }
    return v;
  }
  function invalidateNorm(item) {
    if (item) normCache.delete(item);
  }

  // ====== 导入黑名单：命中的商品（条码/编码精确匹配，名称模糊匹配）导入时不新增/不修改 ======
  let blacklist = [];               // [{ key, note, addedAt }]
  let blacklistSet = new Set();     // 全部 key，用于条码/编码精确匹配
  let blacklistNameKeys = [];       // 名称规则（含非数字字符的 key），用于名称模糊（包含）匹配
  const blacklistFile = fileName.replace(/\.json$/i, '') + '-blacklist.json';

  const blacklistJsonFile = path.join(__dirname, blacklistFile);
  const dbSelBlacklist = db.prepare('SELECT key, note, added_at FROM blacklist WHERE store = ? ORDER BY id');
  const dbInsBlacklist = db.prepare('INSERT INTO blacklist (store, key, note, added_at) VALUES (?, ?, ?, ?)');
  const dbDelBlacklist = db.prepare('DELETE FROM blacklist WHERE store = ? AND key = ?');

  // 首次运行：把旧的 *-blacklist.json 导入数据库（仅当库中该数据集黑名单为空时执行）
  function importBlacklistFromJsonIfEmpty() {
    if (db.prepare('SELECT COUNT(*) AS c FROM blacklist WHERE store = ?').get(storeKey).c > 0) return;
    if (!fs.existsSync(blacklistJsonFile)) return;
    let arr;
    try { arr = JSON.parse(fs.readFileSync(blacklistJsonFile, 'utf-8')); } catch (e) { return; }
    if (!Array.isArray(arr)) return;
    const seen = new Set();
    const rows = [];
    for (const e of arr) {
      const key = String((e && e.key) || '').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rows.push({ key: key, note: String((e && e.note) || ''), addedAt: (e && e.addedAt) || '' });
    }
    if (rows.length === 0) return;
    db.transaction((list) => {
      for (const e of list) dbInsBlacklist.run(storeKey, e.key, e.note, e.addedAt);
    })(rows);
    console.log(`[${blacklistFile}] 已从 JSON 导入 ${rows.length} 条黑名单到 SQLite`);
  }

  function loadBlacklist() {
    importBlacklistFromJsonIfEmpty();
    blacklist = dbSelBlacklist.all(storeKey).map(r => ({
      key: r.key,
      note: r.note,
      addedAt: r.added_at
    }));
    rebuildBlacklistIndexes();
  }

  // 名称比较用：转小写并移除所有空白/零宽字符，避免空格种类与数量差异导致漏匹配
  function normalizeNameText(s) {
    return String(s || '').trim().toLowerCase().replace(/[\s\u200b-\u200f\u2060\ufeff]+/g, '');
  }

  // 重建黑名单索引：精确匹配集合 + 名称模糊匹配规则
  function rebuildBlacklistIndexes() {
    blacklistSet = new Set(blacklist.map(e => e.key));
    // 含非数字字符的 key 视为名称规则，用于名称模糊（包含）匹配（忽略空格与零宽字符）
    blacklistNameKeys = blacklist
      .filter(e => /\D/.test(String(e.key || '')))
      .map(e => normalizeNameText(e.key))
      .filter(k => k);
  }

  // 判断是否命中黑名单：条码/编码精确匹配，名称模糊（包含）匹配（忽略空格与零宽字符）
  function isBlacklisted(barcode, code, name) {
    const b = String(barcode || '').trim();
    const c = String(code || '').trim();
    if ((!!b && blacklistSet.has(b)) || (!!c && blacklistSet.has(c))) return true;
    const n = normalizeNameText(name);
    if (n && blacklistNameKeys.length) {
      for (const k of blacklistNameKeys) {
        if (n.includes(k)) return true;
      }
    }
    return false;
  }

  function getBlacklist() {
    return blacklist.slice().sort((a, b) => String(b.addedAt).localeCompare(String(a.addedAt)));
  }

  // 批量加入黑名单；keys 可为数组或按换行/逗号/分号分隔的字符串（关键词可含空格）
  function addBlacklist(keys, note) {
    const list = Array.isArray(keys) ? keys : String(keys || '').split(/[\r\n,，;；]+/);
    const now = getBeijingTime();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
               `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    let added = 0;
    const duplicates = [];
    for (const raw of list) {
      const key = String(raw || '').trim();
      if (!key) continue;
      if (blacklistSet.has(key)) { duplicates.push(key); continue; }
      blacklistSet.add(key);
      const noteText = String(note || '').trim();
      blacklist.push({ key, note: noteText, addedAt: ts });
      dbInsBlacklist.run(storeKey, key, noteText, ts);
      added++;
    }
    if (added > 0) {
      rebuildBlacklistIndexes();
    }
    return { success: true, added, duplicates, total: blacklist.length, data: getBlacklist() };
  }

  function removeBlacklist(key) {
    const k = String(key || '').trim();
    const idx = blacklist.findIndex(e => e.key === k);
    if (idx < 0) return { success: false, reason: 'not_found' };
    blacklist.splice(idx, 1);
    dbDelBlacklist.run(storeKey, k);
    rebuildBlacklistIndexes();
    return { success: true, total: blacklist.length, data: getBlacklist() };
  }

  // barcode 后 4 位键（与 findBySuffix 的 endsWith 语义一致；长度不足 4 位不建索引）
  function suffixKeyOf(item) {
    const b = String(item.barcode || '').toLowerCase();
    return b.length >= 4 ? b.slice(-4) : '';
  }
  function addToSuffixIndex(item) {
    const k = suffixKeyOf(item);
    if (!k) return;
    let arr = suffixIndex.get(k);
    if (!arr) { arr = []; suffixIndex.set(k, arr); }
    arr.push(item);
  }
  function removeFromSuffixIndex(item) {
    const k = suffixKeyOf(item);
    if (!k) return;
    const arr = suffixIndex.get(k);
    if (!arr) return;
    const i = arr.indexOf(item);
    if (i >= 0) arr.splice(i, 1);
    if (arr.length === 0) suffixIndex.delete(k);
  }

  // 从 data 数组重建索引（load / replaceAll / merge / restoreSnapshot 后调用）
  function rebuildIndexes() {
    barcodeIndex = new Map();
    codeIndex = new Map();
    suffixIndex = new Map();
    for (const item of data) {
      const bc = String(item.barcode).trim();
      const co = String(item.code).trim();
      // barcode 唯一：相同 barcode 只保留第一条
      if (!barcodeIndex.has(bc)) barcodeIndex.set(bc, item);
      if (!codeIndex.has(co)) codeIndex.set(co, []);
      codeIndex.get(co).push(item);
      addToSuffixIndex(item);
    }
  }

  // 单条加入索引
  function indexAdd(item) {
    barcodeIndex.set(String(item.barcode).trim(), item);
    const co = String(item.code).trim();
    if (!codeIndex.has(co)) codeIndex.set(co, []);
    codeIndex.get(co).push(item);
    addToSuffixIndex(item);
  }

  // 单条从索引移除
  function indexRemove(item) {
    barcodeIndex.delete(String(item.barcode).trim());
    const co = String(item.code).trim();
    const arr = codeIndex.get(co);
    if (arr) {
      const i = arr.indexOf(item);
      if (i >= 0) arr.splice(i, 1);
      if (arr.length === 0) codeIndex.delete(co);
    }
    removeFromSuffixIndex(item);
  }

  function load() {
    importProductsFromJsonIfEmpty();
    const rows = dbSelProducts.all(storeKey);
    data = rows.map(r => ({ barcode: r.barcode, code: r.code, name: r.name, deptName: r.deptName || '' }));
    for (let i = 0; i < rows.length; i++) rowIds.set(data[i], rows[i].id);
    rebuildIndexes();
    lastUpdated = parseInt(getMeta(`${storeKey}:lastUpdated`)) || Date.now();
    console.log(`[${fileName}] 已从 SQLite 加载 ${data.length} 条商品数据（索引 ${barcodeIndex.size}/${codeIndex.size}）`);
    loadBlacklist();
  }

  function getAll() {
    return data;
  }

  function count() {
    return data.length;
  }

  function getInfo() {
    return {
      count: data.length,
      lastUpdated: lastUpdated
    };
  }

  function findByBarcode(barcode) {
    const b = String(barcode).trim();
    const product = barcodeIndex.get(b);
    if (!product) return null;
    const relatedProducts = codeIndex.get(String(product.code).trim()) || [product];
    const relatedBarcodes = [...new Set(relatedProducts.map(item => item.barcode))];
    return {
      product: {
        code: product.code,
        name: product.name,
        barcode: product.barcode,
        deptName: product.deptName || ''
      },
      relatedBarcodes,
      type: 'barcode'
    };
  }

  function findByCode(code) {
    const c = String(code).trim();
    const relatedProducts = codeIndex.get(c);
    if (!relatedProducts || relatedProducts.length === 0) return null;
    const relatedBarcodes = [...new Set(relatedProducts.map(item => item.barcode))];
    const firstProduct = relatedProducts[0];
    return {
      product: {
        code: firstProduct.code,
        name: firstProduct.name,
        barcode: firstProduct.barcode,
        deptName: firstProduct.deptName || ''
      },
      relatedBarcodes,
      type: 'code'
    };
  }

  // 按条码后缀（末尾4位）匹配：4 位短输入精确匹配失败时使用
  function findBySuffix(suffix) {
    const s = String(suffix).trim().toLowerCase();
    if (!s) return null;
    // 走「条码后 4 位」索引，避免全表扫描
    const matches = suffixIndex.get(s);
    if (!matches || matches.length === 0) return null;
    // 同编码去重
    const seenCodes = new Set();
    const unique = [];
    for (const item of matches) {
      const co = getNorm(item).codeT;
      if (!seenCodes.has(co)) {
        seenCodes.add(co);
        unique.push(item);
      }
    }
    // 条码越短（后4位占比越大）越优先，长度相同保持原顺序
    unique.sort((a, b) => getNorm(a).barcodeLen - getNorm(b).barcodeLen);
    const first = unique[0];
    const firstCode = getNorm(first).codeT;
    const relatedProducts = codeIndex.get(firstCode) || [first];
    const relatedBarcodes = [...new Set(relatedProducts.map(item => item.barcode))];
    return {
      product: {
        code: first.code,
        name: first.name,
        barcode: first.barcode,
        deptName: first.deptName || ''
      },
      relatedBarcodes,
      type: 'suffix'
    };
  }

  function query(input) {
    const i = String(input).trim();
    const byBarcode = findByBarcode(i);
    if (byBarcode) return byBarcode;
    const byCode = findByCode(i);
    if (byCode) return byCode;
    // 4 位数字输入：优先匹配条码后四位
    if (/^\d{4}$/.test(i)) {
      const bySuffix = findBySuffix(i);
      if (bySuffix) return bySuffix;
    }
    return null;
  }

  function search(keyword, limit, getWeight) {
    const kw = String(keyword).trim().toLowerCase();
    if (!kw) return { total: 0, data: [] };
    const hasWeight = typeof getWeight === 'function';

    // 一次遍历完成：过滤 + 同编码去重（保留首次出现）+ 预计算排序键
    // 预计算避免比较器内反复 getNorm/indexOf（原实现每次比较都重算）
    const seenCodes = new Set();
    const candidates = [];
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      const n = getNorm(item);
      if (!n.nameL.includes(kw)) continue;
      if (seenCodes.has(n.codeT)) continue;
      seenCodes.add(n.codeT);
      candidates.push({
        item: item,
        idx: n.nameL.indexOf(kw),
        weight: hasWeight ? (getWeight(item) || 0) : 0
      });
    }

    const lim = parseInt(limit) || 20;
    // 只需前 lim 条：稳定 Top-K 选择替代全量排序
    const top = selectTopK(candidates, lim, function (a, b) {
      if (a.idx !== b.idx) return a.idx - b.idx;
      return b.weight - a.weight;
    });
    return { total: candidates.length, data: top.map(function (c) { return c.item; }) };
  }

  function searchByBarcodeOrCode(keyword, limit, getWeight) {
    const kw = String(keyword).trim().toLowerCase();
    if (!kw) return { total: 0, data: [] };
    const hasWeight = typeof getWeight === 'function';
    // 4 位数字输入：条码后四位结尾匹配最高优先
    const suffixMode = /^\d{4}$/.test(kw);

    // 一次遍历完成：过滤 + 同编码去重（保留首次出现）+ 预计算排序键
    const seenCodes = new Set();
    const candidates = [];
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      const n = getNorm(item);
      const bcIdx = n.barcodeL.indexOf(kw);
      const coIdx = n.codeL.indexOf(kw);
      if (bcIdx < 0 && coIdx < 0) continue;
      if (seenCodes.has(n.codeT)) continue;
      seenCodes.add(n.codeT);
      candidates.push({
        item: item,
        end: suffixMode && n.barcodeL.endsWith(kw) ? 0 : 1,
        idx: Math.min(bcIdx >= 0 ? bcIdx : Infinity, coIdx >= 0 ? coIdx : Infinity),
        weight: hasWeight ? (getWeight(item) || 0) : 0
      });
    }

    const lim = parseInt(limit) || 20;
    const top = selectTopK(candidates, lim, function (a, b) {
      if (a.end !== b.end) return a.end - b.end;
      if (a.idx !== b.idx) return a.idx - b.idx;
      return b.weight - a.weight;
    });
    return { total: candidates.length, data: top.map(function (c) { return c.item; }) };
  }

  // 数据变更已由各写操作直接落库，此处只更新时间戳
  function save() {
    lastUpdated = Date.now();
    setMeta(`${storeKey}:lastUpdated`, lastUpdated);
  }

  // 保存快照到 snapshots/ 目录，保留最近 N 条
  // 关键：同步捕获数据快照+生成文件名，异步写文件避免阻塞事件循环
  function snapshot() {
    try {
      const snapDir = path.join(__dirname, 'snapshots');
      if (!fs.existsSync(snapDir)) {
        fs.mkdirSync(snapDir, { recursive: true });
      }
      const baseName = fileName.replace(/\.json$/i, '');
      const now = getBeijingTime();
      const pad = (n) => String(n).padStart(2, '0');
      const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const snapFile = path.join(snapDir, `${baseName}-snapshot-${ts}.json`);
      const snapContent = JSON.stringify(data.slice());
      // 异步落盘：不阻塞当前请求；返回的文件名与路径立即可用于日志
      fs.promises.writeFile(snapFile, snapContent, 'utf-8').catch((err) => {
        console.error(`[${fileName}] 快照写入失败:`, err.message);
      });

      // 清理旧快照，保留最近 SNAPSHOT_RETENTION 条
      const allSnaps = fs.readdirSync(snapDir)
        .filter(f => f.startsWith(`${baseName}-snapshot-`) && f.endsWith('.json'))
        .sort()
        .reverse();
      for (let i = SNAPSHOT_RETENTION; i < allSnaps.length; i++) {
        try { fs.unlinkSync(path.join(snapDir, allSnaps[i])); } catch (e) { /* 忽略删除失败 */ }
      }
      lastSnapshotTime = Date.now();
      return { success: true, file: path.basename(snapFile), count: data.length };
    } catch (err) {
      console.error(`[${fileName}] 快照保存失败:`, err.message);
      return { success: false, message: err.message };
    }
  }

  // 节流快照：单条增删改时，距离上次快照不足 SNAPSHOT_THROTTLE_MS 则跳过
  // 导入（全量/增量）仍调用 snapshot() 强制快照
  let lastSnapshotTime = 0;
  const SNAPSHOT_THROTTLE_MS = (parseInt(process.env.SNAPSHOT_THROTTLE_SECONDS) || 300) * 1000;
  function throttledSnapshot() {
    const now = Date.now();
    if (now - lastSnapshotTime < SNAPSHOT_THROTTLE_MS) {
      return { success: true, file: null, throttled: true };
    }
    return snapshot();
  }

  // 列出所有快照（按时间倒序）
  function listSnapshots() {
    try {
      const snapDir = path.join(__dirname, 'snapshots');
      if (!fs.existsSync(snapDir)) return [];
      const baseName = fileName.replace(/\.json$/i, '');
      const files = fs.readdirSync(snapDir)
        .filter(f => f.startsWith(`${baseName}-snapshot-`) && f.endsWith('.json'))
        .sort()
        .reverse();
      return files.map(f => {
        const full = path.join(snapDir, f);
        const stat = fs.statSync(full);
        let count = 0;
        try {
          const arr = JSON.parse(fs.readFileSync(full, 'utf-8'));
          if (Array.isArray(arr)) count = arr.length;
        } catch (e) { /* 忽略解析失败 */ }
        // 从文件名解析时间戳：baseName-snapshot-YYYYMMDD-HHmmss.json
        const m = f.match(/-(\d{8})-(\d{6})\.json$/);
        let timeStr = '';
        if (m) {
          const d = m[1], t = m[2];
          timeStr = `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)} ${t.slice(0,2)}:${t.slice(2,4)}:${t.slice(4,6)}`;
        }
        return { file: f, time: timeStr, size: stat.size, count, mtime: stat.mtimeMs };
      });
    } catch (err) {
      console.error(`[${fileName}] 快照列表读取失败:`, err.message);
      return [];
    }
  }

  // 从快照恢复（恢复前先对当前数据做快照）
  function restoreSnapshot(file) {
    try {
      const snapDir = path.join(__dirname, 'snapshots');
      const baseName = fileName.replace(/\.json$/i, '');
      // 严格校验文件名，防止路径穿越
      if (!/^[\w.-]+\.json$/.test(file) || !file.startsWith(`${baseName}-snapshot-`)) {
        return { success: false, message: '非法的快照文件名' };
      }
      const snapPath = path.join(snapDir, file);
      if (!fs.existsSync(snapPath)) {
        return { success: false, message: '快照文件不存在' };
      }
      const arr = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
      if (!Array.isArray(arr)) {
        return { success: false, message: '快照文件格式错误' };
      }
      // 恢复前先保存当前数据为快照
      const preSnap = snapshot();
      // 替换当前数据
      data = arr.map(normalize).filter(isValidItem);
      rebuildIndexes();
      lastUpdated = Date.now();
      persistAllProducts();
      return { success: true, count: data.length, savedSnapshot: preSnap.file };
    } catch (err) {
      console.error(`[${fileName}] 快照恢复失败:`, err.message);
      return { success: false, message: err.message };
    }
  }

  // 对比快照与当前数据的差异
  function diffSnapshot(file) {
    try {
      const snapDir = path.join(__dirname, 'snapshots');
      const baseName = fileName.replace(/\.json$/i, '');
      if (!/^[\w.-]+\.json$/.test(file) || !file.startsWith(`${baseName}-snapshot-`)) {
        return { success: false, message: '非法的快照文件名' };
      }
      const snapPath = path.join(snapDir, file);
      if (!fs.existsSync(snapPath)) {
        return { success: false, message: '快照文件不存在' };
      }
      const snapArr = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
      const snapItems = (Array.isArray(snapArr) ? snapArr : [])
        .map(normalize).filter(isValidItem);
      const snapMap = new Map(snapItems.map(d => [String(d.barcode), d]));
      const curMap = new Map(data.map(d => [String(d.barcode), d]));

      const added = [];      // 当前有、快照没有
      const removed = [];    // 快照有、当前没有
      const changed = [];    // 两边都有但内容不同

      for (const [bc, item] of curMap) {
        if (!snapMap.has(bc)) {
          added.push(item);
        } else if (JSON.stringify(snapMap.get(bc)) !== JSON.stringify(item)) {
          changed.push({ barcode: bc, before: snapMap.get(bc), after: item });
        }
      }
      for (const [bc, item] of snapMap) {
        if (!curMap.has(bc)) removed.push(item);
      }
      return {
        success: true,
        snapshotCount: snapItems.length,
        currentCount: data.length,
        added: added.slice(0, 200),      // 限制返回条数避免响应过大
        removed: removed.slice(0, 200),
        changed: changed.slice(0, 200),
        addedTotal: added.length,
        removedTotal: removed.length,
        changedTotal: changed.length
      };
    } catch (err) {
      console.error(`[${fileName}] 快照对比失败:`, err.message);
      return { success: false, message: err.message };
    }
  }

  // 字段规范化（deptName 可选，缺省为空字符串）
  function normalize(item) {
    return {
      barcode: String(item.barcode).trim(),
      code: String(item.code).trim(),
      name: String(item.name).trim(),
      deptName: String(item.deptName == null ? '' : item.deptName).trim()
    };
  }

  // 校验单条数据有效性
  function isValidItem(item) {
    return item && item.barcode && item.code && item.name &&
           String(item.barcode).trim() && String(item.code).trim() && String(item.name).trim();
  }

  // 新增单条（barcode 唯一）
  function add(input) {
    if (!isValidItem(input)) {
      return { success: false, reason: 'invalid', message: '字段缺失或为空' };
    }
    const item = normalize(input);
    const existing = barcodeIndex.get(item.barcode);
    if (existing) {
      return { success: false, reason: 'duplicate', existing };
    }
    data.push(item);
    indexAdd(item);
    const info = dbInsProduct.run(storeKey, item.barcode, item.code, item.name, item.deptName);
    rowIds.set(item, Number(info.lastInsertRowid));
    save();
    return { success: true, item };
  }

  // 删除单条（按 barcode）
  function remove(barcode) {
    const b = String(barcode).trim();
    const item = barcodeIndex.get(b);
    if (!item) {
      return { success: false, reason: 'not_found' };
    }
    const idx = data.indexOf(item);
    if (idx >= 0) data.splice(idx, 1);
    indexRemove(item);
    const rid = rowIds.get(item);
    if (rid !== undefined) { dbDelProduct.run(rid); rowIds.delete(item); }
    save();
    return { success: true, removed: item };
  }

  // 更新单条（按 barcode 定位，可改 code/name/deptName/barcode）
  function update(barcode, input) {
    const b = String(barcode).trim();
    const item = barcodeIndex.get(b);
    if (!item) {
      return { success: false, reason: 'not_found' };
    }
    const newBarcode = input.barcode ? String(input.barcode).trim() : item.barcode;
    const newCode = input.code ? String(input.code).trim() : item.code;
    const newName = input.name ? String(input.name).trim() : item.name;
    const newDeptName = input.deptName == null ? (item.deptName || '') : String(input.deptName).trim();

    if (!newBarcode || !newCode || !newName) {
      return { success: false, reason: 'invalid', message: '字段不能为空' };
    }
    // 若改了 barcode，检查新 barcode 是否与他人冲突
    if (newBarcode !== b && barcodeIndex.has(newBarcode)) {
      return { success: false, reason: 'duplicate', existing: barcodeIndex.get(newBarcode) };
    }
    // 维护索引：先按旧值移除，再按新值加入
    indexRemove(item);
    invalidateNorm(item);
    item.barcode = newBarcode;
    item.code = newCode;
    item.name = newName;
    item.deptName = newDeptName;
    indexAdd(item);
    const rid = rowIds.get(item);
    if (rid !== undefined) dbUpdProduct.run(item.barcode, item.code, item.name, item.deptName, rid);
    save();
    return { success: true, item };
  }

  // 全量替换（导入数据完全覆盖，忽略黑名单）
  function replaceAll(arr) {
    if (!Array.isArray(arr)) {
      return { success: false, reason: 'invalid', message: '数据必须是数组' };
    }
    let skipped = 0;
    const seen = new Set();
    const newData = [];
    for (const raw of arr) {
      if (!isValidItem(raw)) { skipped++; continue; }
      const item = normalize(raw);
      if (seen.has(item.barcode)) { skipped++; continue; }
      seen.add(item.barcode);
      newData.push(item);
    }
    data = newData;
    rebuildIndexes();
    lastUpdated = Date.now();
    persistAllProducts();
    return { success: true, count: data.length, skipped, total: data.length };
  }

  // 增量合并（按 barcode：存在则更新 code/name，不存在则新增；黑名单商品跳过）
  function merge(arr) {
    if (!Array.isArray(arr)) {
      return { success: false, reason: 'invalid', message: '数据必须是数组' };
    }
    let added = 0, updated = 0, skipped = 0, blacklistedCount = 0;
    for (const raw of arr) {
      if (!isValidItem(raw)) { skipped++; continue; }
      const item = normalize(raw);
      // 导入行命中黑名单（条码/编码/名称）：不新增、不修改
      if (isBlacklisted(item.barcode, item.code, item.name)) { blacklistedCount++; continue; }
      const existing = barcodeIndex.get(item.barcode);
      if (existing === undefined) {
        data.push(item);
        indexAdd(item);
        const info = dbInsProduct.run(storeKey, item.barcode, item.code, item.name, item.deptName);
        rowIds.set(item, Number(info.lastInsertRowid));
        added++;
      } else {
        // 现有条目命中黑名单（如编码被拉黑但导入行编码不同）：跳过修改
        if (isBlacklisted(existing.barcode, existing.code, existing.name)) { blacklistedCount++; continue; }
        // 更新已存在项：维护 code 索引变化
        const oldCode = String(existing.code).trim();
        invalidateNorm(existing);
        if (oldCode !== item.code) {
          indexRemove(existing);
          existing.code = item.code;
          existing.name = item.name;
          indexAdd(existing);
        } else {
          existing.name = item.name;
        }
        // deptName 为可选字段：导入行带了值才覆盖，避免清空手工维护的数据
        if (item.deptName) existing.deptName = item.deptName;
        const rid = rowIds.get(existing);
        if (rid !== undefined) dbUpdProduct.run(existing.barcode, existing.code, existing.name, existing.deptName || '', rid);
        updated++;
      }
    }
    save();
    return { success: true, added, updated, skipped, blacklisted: blacklistedCount, total: data.length };
  }

  // 分页 + 搜索列表（搜索 barcode/code/name）
  function list({ keyword, page, pageSize, sort } = {}) {
    const kw = String(keyword || '').trim().toLowerCase();
    let filtered = data;
    if (kw) {
      filtered = [];
      for (let i = 0; i < data.length; i++) {
        const item = data[i];
        const n = getNorm(item);
        if (n.barcodeL.includes(kw) || n.codeL.includes(kw) || n.nameL.includes(kw)) {
          filtered.push(item);
        }
      }
    }
    const order = String(sort || 'asc').toLowerCase();
    const total = filtered.length;
    const p = Math.max(1, parseInt(page) || 1);
    const ps = Math.max(1, parseInt(pageSize) || 50);
    const start = (p - 1) * ps;
    let pageData;
    if (order === 'desc') {
      // 逆序分页：直接从尾部截取，避免对全量数组 slice().reverse() 的整表复制
      const end = Math.max(0, total - start);
      const begin = Math.max(0, end - ps);
      pageData = filtered.slice(begin, end).reverse();
    } else {
      pageData = filtered.slice(start, start + ps);
    }
    return { total, page: p, pageSize: ps, data: pageData, sort: order };
  }

  load();

  return { load, getAll, count, getInfo, findByBarcode, findByCode, query, search, searchByBarcodeOrCode,
           save, snapshot, throttledSnapshot, listSnapshots, restoreSnapshot, diffSnapshot,
           add, remove, update, replaceAll, merge, list, normalize, isValidItem,
           getBlacklist, addBlacklist, removeBlacklist };
}

const productsStore = createProductStore('products.json');
productsStore.load();
const productsSStore = createProductStore('products_s.json');
productsSStore.load();

function registerRoutes(router, store, targetName) {
  router.get('/', (req, res) => {
    const info = store.getInfo();
    const wantAll = String(req.query.all || '').toLowerCase() === '1';
    if (wantAll) {
      res.json({ total: store.count(), data: store.getAll() });
      return;
    }
    res.json({
      success: true,
      total: info.count,
      count: info.count,
      lastUpdated: info.lastUpdated,
      file: targetName,
      message: '默认返回统计信息；若需全量商品数据，请添加查询参数 ?all=1 或使用分页接口 /list?pageSize=50'
    });
  });

  router.get('/count', (req, res) => {
    res.json({ count: store.count() });
  });

  router.get('/barcode/:barcode', (req, res) => {
    const result = store.findByBarcode(req.params.barcode);
    if (result) {
      res.json({ success: true, found: true, ...result });
    } else {
      res.json({ success: true, found: false, message: '未找到匹配的商品' });
    }
  });

  router.get('/code/:code', (req, res) => {
    const result = store.findByCode(req.params.code);
    if (result) {
      res.json({ success: true, found: true, ...result });
    } else {
      res.json({ success: true, found: false, message: '未找到匹配的商品' });
    }
  });

  // 按商品 code 聚合所有关联条码的生成次数，作为搜索排序的次级权重
  function createGenerationWeightGetter() {
    const barcodeWeight = getBarcodeWeightMap();
    const codeWeightCache = new Map();
    return function getItemWeight(item) {
      const code = String(item && item.code || '').trim();
      if (!code) {
        return barcodeWeight.get(String(item && item.barcode || '').trim()) || 0;
      }
      if (codeWeightCache.has(code)) return codeWeightCache.get(code);
      const related = store.findByCode(code);
      const relatedBarcodes = related && Array.isArray(related.relatedBarcodes) && related.relatedBarcodes.length > 0
        ? related.relatedBarcodes
        : [String(item && item.barcode || '').trim()];
      let total = 0;
      for (const barcode of relatedBarcodes) {
        total += barcodeWeight.get(String(barcode).trim()) || 0;
      }
      codeWeightCache.set(code, total);
      return total;
    };
  }

  router.get('/search', (req, res) => {
    const getWeight = createGenerationWeightGetter();
    const result = store.search(req.query.keyword, req.query.limit, getWeight);
    res.json(result);
  });

  router.get('/search-barcode', (req, res) => {
    const getWeight = createGenerationWeightGetter();
    const result = store.searchByBarcodeOrCode(req.query.keyword, req.query.limit, getWeight);
    res.json(result);
  });

  router.get('/query', (req, res) => {
    const input = (req.query.input || '').trim();
    if (!input) {
      return res.json({ success: true, found: false, message: '请输入查询内容' });
    }
    const result = store.query(input);
    if (result) {
      res.json({ success: true, found: true, ...result });
    } else {
      res.json({ success: true, found: false, message: '未找到匹配的商品' });
    }
  });

  // 分页 + 搜索列表
  router.get('/list', (req, res) => {
    const result = store.list({
      keyword: req.query.keyword,
      page: req.query.page,
      pageSize: req.query.pageSize,
      sort: req.query.sort
    });
    res.json(result);
  });

  // 导出 JSON（attachment 下载）
  router.get('/export', (req, res) => {
    const content = JSON.stringify(store.getAll(), null, 2);
    res.header('Content-Disposition', 'attachment; filename="products.json"');
    res.type('application/json').send(content);
  });

  router.post('/reload', (req, res) => {
    const previousCount = store.count();
    store.load();
    const newCount = store.count();
    res.json({
      success: true,
      previousCount,
      newCount,
      diff: newCount - previousCount
    });
  });

  // 新增单条（需鉴权）
  router.post('/', requireAdmin, (req, res) => {
    try {
      const snap = store.throttledSnapshot();
      const result = store.add(req.body || {});
      if (result.success) {
        logAction(req, 'add', targetName, { item: result.item, snapshotFile: snap.file, snapshotThrottled: !!snap.throttled });
        res.json({ ...result, snapshotWarning: !snap.success ? snap.message : undefined });
      } else if (result.reason === 'duplicate') {
        res.status(409).json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (err) {
      logError(req, err, { action: 'add', target: targetName });
      console.error('新增失败:', err);
      res.status(500).json({ success: false, message: '持久化失败' });
    }
  });

  // 更新单条（需鉴权）
  router.put('/:barcode', requireAdmin, (req, res) => {
    try {
      const snap = store.throttledSnapshot();
      const result = store.update(req.params.barcode, req.body || {});
      if (result.success) {
        logAction(req, 'update', targetName, { barcode: req.params.barcode, item: result.item, snapshotFile: snap.file, snapshotThrottled: !!snap.throttled });
        res.json({ ...result, snapshotWarning: !snap.success ? snap.message : undefined });
      } else if (result.reason === 'not_found') {
        res.status(404).json(result);
      } else if (result.reason === 'duplicate') {
        res.status(409).json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (err) {
      logError(req, err, { action: 'update', target: targetName, barcode: req.params.barcode });
      console.error('更新失败:', err);
      res.status(500).json({ success: false, message: '持久化失败' });
    }
  });

  // 删除单条（需鉴权）
  router.delete('/:barcode', requireAdmin, (req, res) => {
    try {
      const snap = store.throttledSnapshot();
      const result = store.remove(req.params.barcode);
      if (result.success) {
        logAction(req, 'delete', targetName, { barcode: req.params.barcode, removed: result.removed, snapshotFile: snap.file, snapshotThrottled: !!snap.throttled });
        res.json({ ...result, snapshotWarning: !snap.success ? snap.message : undefined });
      } else {
        res.status(404).json(result);
      }
    } catch (err) {
      logError(req, err, { action: 'delete', target: targetName, barcode: req.params.barcode });
      console.error('删除失败:', err);
      res.status(500).json({ success: false, message: '持久化失败' });
    }
  });

  // 导入数据（需鉴权）：{ data: [...], mode: 'full' | 'incremental' }
  router.post('/import', requireAdmin, (req, res) => {
    try {
      const { data: importData, mode } = req.body || {};
      if (!Array.isArray(importData)) {
        return res.status(400).json({ success: false, reason: 'invalid', message: 'data 字段必须是数组' });
      }
      if (mode !== 'full' && mode !== 'incremental') {
        return res.status(400).json({ success: false, reason: 'invalid', message: 'mode 必须是 full 或 incremental' });
      }
      const snap = store.snapshot();
      const previousCount = store.count();
      const result = mode === 'full' ? store.replaceAll(importData) : store.merge(importData);
      logAction(req, 'import', targetName, {
        mode,
        importCount: importData.length,
        previousCount,
        newCount: result.total || result.count,
        added: result.added,
        updated: result.updated,
        skipped: result.skipped,
        snapshotFile: snap.file
      });
      res.json({ ...result, previousCount, snapshotWarning: !snap.success ? snap.message : undefined });
    } catch (err) {
      logError(req, err, { action: 'import', target: targetName });
      console.error('导入失败:', err);
      res.status(500).json({ success: false, message: '持久化失败' });
    }
  });

  // ====== 导入黑名单（需鉴权） ======
  // 获取黑名单列表
  router.get('/blacklist', requireAdmin, (req, res) => {
    try {
      res.json({ success: true, data: store.getBlacklist() });
    } catch (err) {
      logError(req, err, { action: 'blacklist_list', target: targetName });
      console.error('黑名单读取失败:', err);
      res.status(500).json({ success: false, message: '黑名单读取失败' });
    }
  });

  // 加入黑名单 { keys: string|string[], note?: string }
  router.post('/blacklist', requireAdmin, (req, res) => {
    try {
      const { keys, note } = req.body || {};
      if (keys === undefined || keys === null || (Array.isArray(keys) && keys.length === 0)) {
        return res.status(400).json({ success: false, message: 'keys 不能为空' });
      }
      const result = store.addBlacklist(keys, note);
      logAction(req, 'blacklist_add', targetName, {
        keys: Array.isArray(keys) ? keys : String(keys),
        note: note || '',
        added: result.added,
        duplicates: result.duplicates
      });
      res.json(result);
    } catch (err) {
      logError(req, err, { action: 'blacklist_add', target: targetName });
      console.error('黑名单添加失败:', err);
      res.status(500).json({ success: false, message: '黑名单保存失败' });
    }
  });

  // 移出黑名单
  router.delete('/blacklist/:key', requireAdmin, (req, res) => {
    try {
      const result = store.removeBlacklist(req.params.key);
      if (result.success) {
        logAction(req, 'blacklist_remove', targetName, { key: req.params.key });
        res.json(result);
      } else {
        res.status(404).json(result);
      }
    } catch (err) {
      logError(req, err, { action: 'blacklist_remove', target: targetName, key: req.params.key });
      console.error('黑名单移除失败:', err);
      res.status(500).json({ success: false, message: '黑名单保存失败' });
    }
  });

  // 快照列表（需鉴权）
  router.get('/snapshots', requireAdmin, (req, res) => {
    try {
      const list = store.listSnapshots();
      res.json({ success: true, data: list });
    } catch (err) {
      console.error('快照列表失败:', err);
      res.status(500).json({ success: false, message: '读取快照列表失败' });
    }
  });

  // 从快照恢复（需鉴权）
  router.post('/snapshots/:file/restore', requireAdmin, (req, res) => {
    try {
      const result = store.restoreSnapshot(req.params.file);
      if (result.success) {
        logAction(req, 'restore_snapshot', targetName, {
          snapshotFile: req.params.file,
          restoredCount: result.count,
          savedSnapshot: result.savedSnapshot
        });
        res.json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (err) {
      logError(req, err, { action: 'restore_snapshot', target: targetName, file: req.params.file });
      console.error('快照恢复失败:', err);
      res.status(500).json({ success: false, message: '快照恢复失败' });
    }
  });

  // 快照差异对比（需鉴权）
  router.get('/snapshots/:file/diff', requireAdmin, (req, res) => {
    try {
      const result = store.diffSnapshot(req.params.file);
      if (result.success) {
        res.json(result);
      } else {
        res.status(400).json(result);
      }
    } catch (err) {
      console.error('快照对比失败:', err);
      res.status(500).json({ success: false, message: '快照对比失败' });
    }
  });
}

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    products: productsStore.count(),
    products_s: productsSStore.count()
  });
});

console.log(`[version] ==================== 启动时版本计算 ====================`);
console.log(`[version] __dirname = ${__dirname}`);
console.log(`[version] FRONTEND_URL = ${FRONTEND_URL}`);
console.log(`[version] 当前目录 = ${process.cwd()}`);
computeContentVersion().then(version => {
  appVersion = version;
  console.log(`[version] 初始版本号: ${appVersion}`);
  console.log(`[version] ==================== 版本计算完成 ====================`);
});

// 批次单后端定时拉取：页面关闭后仍持续获取，并把结束的批次归档为历史
batch.startBatchPolling();
// 历史批次补全队列：与轮询分开启动，避免轮询被关掉时补全也停
try { batch.startHistoryBackfill(); } catch (e) { /* 忽略 */ }

if (FRONTEND_URL) {
  setInterval(async () => {
    const newVersion = await computeContentVersion();
    if (newVersion !== appVersion) {
      console.log(`[version] 定时检测到版本变更，版本号更新为 ${newVersion}`);
      appVersion = newVersion;
      broadcastVersionUpdate();
    }
  }, 300000); // 每 5 分钟检测一次，避免过于频繁的 HTTP 请求
} else {
  WATCHED_FILES.forEach(file => {
    const localFrontendPath = path.join(FRONTEND_DIR, file);
    const filePath = fs.existsSync(localFrontendPath) ? localFrontendPath : path.join(__dirname, file);
    if (fs.existsSync(filePath)) {
      let debounceTimer = null;
      fs.watch(filePath, () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          console.log(`[version] 文件 ${file} 变更，重新计算版本...`);
          const newVersion = await computeContentVersion();
          if (newVersion !== appVersion) {
            appVersion = newVersion;
            console.log(`[version] 文件 ${file} 变更，版本号更新为 ${appVersion}`);
            broadcastVersionUpdate();
          }
        }, 1000);
      });
    } else {
      console.log(`[version] 跳过监听不存在的文件: ${filePath}`);
    }
  });
}

app.get('/api/version', (req, res) => {
  res.json(Object.assign({ success: true }, buildVersionPayload()));
});

app.get('/api/version/stream', (req, res) => {
  res.socket && res.socket.setTimeout && res.socket.setTimeout(0);
  req.socket && req.socket.setTimeout && req.socket.setTimeout(0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  // 连接建立后立即推送一次当前版本，便于客户端与本地版本对比
  const initial = buildVersionPayload();
  const initialId = initial.updatedAt.replace(/[^0-9]/g, '');
  res.write(formatSSEEvent('version', initial, initialId));

  res.flushHeaders && res.flushHeaders();

  function closeClient() {
    if (versionSSEClients.has(res)) {
      versionSSEClients.delete(res);
    }
    try { res.end(); } catch (e) {}
  }

  versionSSEClients.add(res);
  ensureVersionSSEPing();

  req.on('aborted', closeClient);
  req.on('close', closeClient);
  res.on('close', closeClient);
  res.on('finish', closeClient);
});

// 口令校验接口
app.post('/api/auth/verify', requireAdmin, (req, res) => {
  res.json({ success: true, message: '口令正确' });
});

// ====== 功能开关（meta 持久化，默认开启） ======
const FEATURE_META_KEYS = {
  stockQuery: 'feature:stock_query',
  replenishQuery: 'feature:replenish_query',
  moveQuery: 'feature:move_query',
  flowQuery: 'feature:flow_query',
  backupQuery: 'feature:backup_query',
  flowMoveJump: 'feature:flow_move_jump',
  labourQuery: 'feature:labour_query',
  staffQuery: 'feature:staff_query',
  staffIndicators: 'feature:staff_indicators',
  staffResources: 'feature:staff_resources'
};

function getFeatureFlags() {
  return {
    stockQuery: getMeta(FEATURE_META_KEYS.stockQuery, '1') !== '0',
    replenishQuery: getMeta(FEATURE_META_KEYS.replenishQuery, '1') !== '0',
    moveQuery: getMeta(FEATURE_META_KEYS.moveQuery, '1') !== '0',
    flowQuery: getMeta(FEATURE_META_KEYS.flowQuery, '1') !== '0',
    backupQuery: getMeta(FEATURE_META_KEYS.backupQuery, '1') !== '0',
    flowMoveJump: getMeta(FEATURE_META_KEYS.flowMoveJump, '1') !== '0',
    labourQuery: getMeta(FEATURE_META_KEYS.labourQuery, '1') !== '0',
    staffQuery: getMeta(FEATURE_META_KEYS.staffQuery, '1') !== '0',
    staffIndicators: getMeta(FEATURE_META_KEYS.staffIndicators, '0') !== '0',
    staffResources: getMeta(FEATURE_META_KEYS.staffResources, '0') !== '0'
  };
}

// 公开：供首页读取开关状态（隐藏入口）
app.get('/api/features', (req, res) => {
  res.json({ success: true, data: getFeatureFlags() });
});

// 管理：保存开关（需鉴权）
app.put('/api/features', requireAdmin, (req, res) => {
  const body = req.body || {};
  if (typeof body.stockQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.stockQuery, body.stockQuery ? '1' : '0');
  }
  if (typeof body.replenishQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.replenishQuery, body.replenishQuery ? '1' : '0');
  }
  if (typeof body.moveQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.moveQuery, body.moveQuery ? '1' : '0');
  }
  if (typeof body.flowQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.flowQuery, body.flowQuery ? '1' : '0');
  }
  if (typeof body.backupQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.backupQuery, body.backupQuery ? '1' : '0');
  }
  if (typeof body.flowMoveJump === 'boolean') {
    setMeta(FEATURE_META_KEYS.flowMoveJump, body.flowMoveJump ? '1' : '0');
  }
  if (typeof body.labourQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.labourQuery, body.labourQuery ? '1' : '0');
  }
  if (typeof body.staffQuery === 'boolean') {
    setMeta(FEATURE_META_KEYS.staffQuery, body.staffQuery ? '1' : '0');
  }
  if (typeof body.staffIndicators === 'boolean') {
    setMeta(FEATURE_META_KEYS.staffIndicators, body.staffIndicators ? '1' : '0');
  }
  if (typeof body.staffResources === 'boolean') {
    setMeta(FEATURE_META_KEYS.staffResources, body.staffResources ? '1' : '0');
  }
  const flags = getFeatureFlags();
  logAction(req, 'update_features', 'settings', flags);
  res.json({ success: true, data: flags });
});

// ====== 本机授权（补货 / 移库 / 流水查询） ======
// 访客点击「点击授权」后申请一个四位识别码，管理员在数据管理页手动授权并填写备注
const deviceAuthFindByDevice = db.prepare('SELECT * FROM device_auth WHERE device_id = ?');
const deviceAuthFindByCode = db.prepare('SELECT * FROM device_auth WHERE code = ?');
const deviceAuthInsert = db.prepare('INSERT INTO device_auth (device_id, code, remark, status, ip, created_at, authorized_at) VALUES (?, ?, \'\', 0, ?, ?, 0)');
const deviceAuthListStmt = db.prepare('SELECT * FROM device_auth ORDER BY status ASC, created_at DESC');
const deviceAuthUpdateStmt = db.prepare('UPDATE device_auth SET status = ?, remark = ?, authorized_at = ? WHERE code = ?');
const deviceAuthDeleteStmt = db.prepare('DELETE FROM device_auth WHERE code = ?');
// 未授权且未填备注的设备（一键清理目标）
const deviceAuthCleanupListStmt = db.prepare("SELECT code FROM device_auth WHERE status = 0 AND TRIM(COALESCE(remark, '')) = ''");
const deviceAuthCleanupStmt = db.prepare("DELETE FROM device_auth WHERE status = 0 AND TRIM(COALESCE(remark, '')) = ''");

// 设备标识：前端 localStorage 中的随机 UUID（只允许字母数字、下划线、短横线）
function normalizeDeviceId(value) {
  const s = String(value || '').trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(s) ? s : '';
}

function deviceAuthPayload(row) {
  return row ? { code: row.code, authorized: row.status === 1, remark: row.remark || '' } : { code: '', authorized: false, remark: '' };
}

// 公开：申请 / 获取本机识别码（同一设备重复调用返回同一个码）
app.post('/api/device-auth/claim', (req, res) => {
  const deviceId = normalizeDeviceId(req.body && req.body.deviceId);
  if (!deviceId) return res.status(400).json({ success: false, message: '设备标识无效' });
  const existing = deviceAuthFindByDevice.get(deviceId);
  if (existing) return res.json({ success: true, ...deviceAuthPayload(existing) });

  let code = '';
  for (let i = 0; i < 50; i++) {
    const candidate = String(Math.floor(Math.random() * 9000) + 1000);
    if (!deviceAuthFindByCode.get(candidate)) { code = candidate; break; }
  }
  if (!code) return res.status(503).json({ success: false, message: '识别码已用尽，请联系管理员' });

  deviceAuthInsert.run(deviceId, code, getClientIp(req) || '', Date.now());
  res.json({ success: true, ...deviceAuthPayload(deviceAuthFindByCode.get(code)) });
});

// 公开：查询本机授权状态（首页轮询）
app.get('/api/device-auth/status', (req, res) => {
  const deviceId = normalizeDeviceId(req.query.deviceId);
  if (!deviceId) return res.status(400).json({ success: false, message: '设备标识无效' });
  res.json({ success: true, ...deviceAuthPayload(deviceAuthFindByDevice.get(deviceId)) });
});

// 管理：授权列表
app.get('/api/device-auth/list', requireAdmin, (req, res) => {
  const rows = deviceAuthListStmt.all().map(r => ({
    code: r.code,
    remark: r.remark || '',
    authorized: r.status === 1,
    ip: r.ip || '',
    createdAt: r.created_at || 0,
    authorizedAt: r.authorized_at || 0
  }));
  res.json({ success: true, data: rows });
});

// 管理：授权 / 取消授权 / 保存备注
app.post('/api/device-auth/authorize', requireAdmin, (req, res) => {
  const body = req.body || {};
  const code = String(body.code || '').trim();
  if (!/^\d{4}$/.test(code)) return res.status(400).json({ success: false, message: '识别码应为四位数字' });
  const row = deviceAuthFindByCode.get(code);
  if (!row) return res.status(404).json({ success: false, message: '识别码不存在，请让用户先点击「点击授权」' });

  const authorized = body.authorized !== false;
  const remark = String(body.remark == null ? row.remark : body.remark).trim().slice(0, 200);
  const authorizedAt = authorized ? (row.status === 1 && row.authorized_at ? row.authorized_at : Date.now()) : 0;
  deviceAuthUpdateStmt.run(authorized ? 1 : 0, remark, authorizedAt, code);
  logAction(req, authorized ? 'device_authorize' : 'device_revoke', 'device_auth', { code, remark });

  const updated = deviceAuthFindByCode.get(code);
  res.json({
    success: true,
    data: {
      code: updated.code,
      remark: updated.remark,
      authorized: updated.status === 1,
      createdAt: updated.created_at,
      authorizedAt: updated.authorized_at
    }
  });
});

// 管理：删除授权记录（删除后该设备需重新申请识别码）
app.delete('/api/device-auth/:code', requireAdmin, (req, res) => {
  const code = String(req.params.code || '').trim();
  if (!/^\d{4}$/.test(code)) return res.status(400).json({ success: false, message: '识别码应为四位数字' });
  const row = deviceAuthFindByCode.get(code);
  if (!row) return res.status(404).json({ success: false, message: '识别码不存在' });

  deviceAuthDeleteStmt.run(code);
  logAction(req, 'device_delete', 'device_auth', { code, deviceId: row.device_id, remark: row.remark || '' });
  res.json({ success: true });
});

// 管理：一键删除未授权且未备注的设备
app.post('/api/device-auth/cleanup', requireAdmin, (req, res) => {
  const codes = deviceAuthCleanupListStmt.all().map(r => r.code);
  const info = deviceAuthCleanupStmt.run();
  if (info.changes) logAction(req, 'device_cleanup', 'device_auth', { deleted: info.changes, codes });
  res.json({ success: true, deleted: info.changes });
});

// ====== 公告（多公告系统） ======
// 公告结构：{ id, enabled, mode: 'modal'|'banner', title, content, images: [url...], order, createdAt, updatedAt }
const ANNOUNCEMENT_FILE = 'announcement.json';
// 图片物理落盘目录：1Panel 站点 docroot 下的 uploads（该目录由 nginx 以 https://zh.yjmc.xyz/uploads 对外提供）
// 若配成相对路径（如 uploads），则相对 backend/ 解析，配合 ANNOUNCE_IMG_PUBLIC_URL=/uploads
// 即可让图片走同源（域名 / IP 两种访问都能打开）。
const ANNOUNCE_IMG_DIR = (function () {
  const v = process.env.ANNOUNCE_IMG_DIR || '/1Panel/1panel/www/sites/zhy.yjmc.xyz/index/uploads';
  return path.isAbsolute(v) ? v : path.join(__dirname, v);
})();
// 图片对外访问的公开 URL 前缀（必须能被浏览器直接访问）
const ANNOUNCE_IMG_PUBLIC_URL = (process.env.ANNOUNCE_IMG_PUBLIC_URL || 'https://zh.yjmc.xyz/uploads').replace(/\/+$/, '');
const ANNOUNCE_IMG_URL_PREFIX = ANNOUNCE_IMG_PUBLIC_URL + '/';
const ANNOUNCE_MAX_IMAGES = 6;
const ANNOUNCE_MAX_IMG_BYTES = 5 * 1024 * 1024; // 单张 5MB
const ANNOUNCE_MAX_CONTENT = 2000;
const ANNOUNCE_IMG_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp'
};
let announcements = []; // 多公告数组

function genAnnId() {
  return 'ann_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// 校验并规范化公告图片地址：允许 http(s) 外链（含 https://zh.yjmc.xyz/uploads/... 完整地址）
// 或本服务相对上传路径（/uploads/...，兼容历史 /uploads/announcements/...）
function normalizeAnnImages(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of arr) {
    const u = String(raw || '').trim();
    if (!u || seen.has(u)) continue;
    const isUpload = /^\/uploads\/(?:announcements\/)?[a-zA-Z0-9._-]+$/.test(u);
    const isExternal = /^https?:\/\/[^\s"'<>]+$/i.test(u);
    if ((isUpload || isExternal) && out.length < ANNOUNCE_MAX_IMAGES) {
      seen.add(u);
      out.push(u);
    }
  }
  return out;
}

function normalizeAnnouncement(obj, existing) {
  const now = Date.now();
  const text = String((obj && obj.content) || '').trim();
  const imgs = normalizeAnnImages(obj && obj.images);
  const hasContent = !!text || imgs.length > 0;
  const enabled = hasContent && (obj && obj.enabled !== false);
  return {
    id: (existing && existing.id) || genAnnId(),
    enabled: enabled,
    mode: (obj && obj.mode === 'modal') ? 'modal' : 'banner',
    title: String((obj && obj.title) || '').trim().slice(0, 40),
    content: text.slice(0, ANNOUNCE_MAX_CONTENT),
    images: imgs,
    order: typeof (obj && obj.order) === 'number' ? obj.order : (existing ? existing.order : now),
    createdAt: (existing && existing.createdAt) || now,
    updatedAt: now
  };
}

function publicAnnouncement(a) {
  if (!a || !a.enabled) return null;
  const hasContent = String(a.content || '').trim();
  const hasImages = Array.isArray(a.images) && a.images.length > 0;
  if (!hasContent && !hasImages) return null;
  return {
    id: a.id,
    title: a.title,
    content: a.content,
    images: a.images,
    mode: a.mode,
    updatedAt: a.updatedAt
  };
}

function sortAnnouncements(list) {
  return list.slice().sort((a, b) => {
    if (a.order !== b.order) return a.order - b.order;
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });
}

// ====== 公告持久化（SQLite；公告数量很少，整体替换最简单可靠） ======
const dbSelAnnouncements = db.prepare(
  'SELECT id, enabled, mode, title, content, images, order_index, created_at, updated_at FROM announcements ORDER BY order_index ASC, updated_at DESC'
);
const dbDelAllAnnouncements = db.prepare('DELETE FROM announcements');
const dbInsAnnouncement = db.prepare(
  'INSERT INTO announcements (id, enabled, mode, title, content, images, order_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
);

function rowToAnnouncement(r) {
  let images = [];
  try { images = JSON.parse(r.images); } catch (e) { images = []; }
  return {
    id: r.id,
    enabled: !!r.enabled,
    mode: r.mode,
    title: r.title,
    content: r.content,
    images: Array.isArray(images) ? images : [],
    order: r.order_index,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  };
}

// 全量写回公告表
function persistAnnouncements(list) {
  db.transaction((items) => {
    dbDelAllAnnouncements.run();
    for (const a of items) {
      dbInsAnnouncement.run(
        a.id,
        a.enabled ? 1 : 0,
        a.mode || 'banner',
        a.title || '',
        a.content || '',
        JSON.stringify(a.images || []),
        typeof a.order === 'number' ? a.order : 0,
        a.createdAt || 0,
        a.updatedAt || 0
      );
    }
  })(list);
}

function loadAnnouncement() {
  try {
    // 首次运行：把旧的 announcement.json 导入数据库（仅当表为空时执行）
    if (db.prepare('SELECT COUNT(*) AS c FROM announcements').get().c === 0) {
      const p = path.join(__dirname, ANNOUNCEMENT_FILE);
      if (fs.existsSync(p)) {
        const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
        let list = [];
        if (Array.isArray(raw)) list = raw;
        else if (raw && typeof raw === 'object' && Array.isArray(raw.announcements)) list = raw.announcements;
        else if (raw && typeof raw === 'object') list = [raw];
        const imported = list.map(o => normalizeAnnouncement(o)).filter(a => a.id);
        if (imported.length > 0) {
          persistAnnouncements(imported);
          console.log(`[公告] 已从 JSON 导入 ${imported.length} 条到 SQLite（含单条格式迁移）`);
        }
      }
    }
    announcements = sortAnnouncements(dbSelAnnouncements.all().map(rowToAnnouncement));
    const enabledCount = announcements.filter(a => a.enabled).length;
    console.log(`[公告] 已从 SQLite 加载 ${announcements.length} 条公告（启用 ${enabledCount} 条）`);
  } catch (err) {
    console.error('[公告] 加载失败:', err.message);
    announcements = [];
  }
}

function saveAnnouncement() {
  persistAnnouncements(announcements);
}

// ========== 公开接口 ==========

// 返回所有启用的公告（兼容旧接口：若只有1条，同时返回单条 announcement 字段）
app.get('/api/announcement', (req, res) => {
  const enabled = sortAnnouncements(announcements)
    .map(a => publicAnnouncement(a))
    .filter(Boolean);
  // 兼容旧版前端：announcements 为数组，announcement 为第一条（旧版只认这个字段）
  res.json({
    success: true,
    announcements: enabled,
    announcement: enabled.length > 0 ? enabled[0] : null
  });
});

// ========== 管理接口（需鉴权） ==========

// 获取全部公告列表（含禁用的）
app.get('/api/announcements', requireAdmin, (req, res) => {
  const list = sortAnnouncements(announcements).map(a => ({
    id: a.id,
    enabled: a.enabled,
    mode: a.mode,
    title: a.title,
    content: a.content,
    images: a.images,
    order: a.order,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt
  }));
  res.json({ success: true, data: list });
});

// 新建公告
app.post('/api/announcements', requireAdmin, (req, res) => {
  try {
    const newAnn = normalizeAnnouncement(req.body);
    announcements.push(newAnn);
    announcements = sortAnnouncements(announcements);
    saveAnnouncement();
    logAction(req, 'announcement_create', 'announcement', {
      id: newAnn.id,
      enabled: newAnn.enabled,
      mode: newAnn.mode,
      title: newAnn.title,
      contentLength: newAnn.content.length,
      images: newAnn.images.length
    });
    res.json({ success: true, data: newAnn });
  } catch (err) {
    logError(req, err, { action: 'announcement_create' });
    console.error('公告创建失败:', err);
    res.status(500).json({ success: false, message: '公告创建失败' });
  }
});

// 更新单条公告
app.put('/api/announcements/:id', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id || '');
    const idx = announcements.findIndex(a => a.id === id);
    if (idx < 0) {
      return res.status(404).json({ success: false, message: '公告不存在' });
    }
    const updated = normalizeAnnouncement(req.body, announcements[idx]);
    announcements[idx] = updated;
    announcements = sortAnnouncements(announcements);
    saveAnnouncement();
    logAction(req, 'announcement_update', 'announcement', {
      id: updated.id,
      enabled: updated.enabled,
      mode: updated.mode,
      title: updated.title,
      contentLength: updated.content.length,
      images: updated.images.length
    });
    res.json({ success: true, data: updated });
  } catch (err) {
    logError(req, err, { action: 'announcement_update' });
    console.error('公告更新失败:', err);
    res.status(500).json({ success: false, message: '公告更新失败' });
  }
});

// 删除单条公告
app.delete('/api/announcements/:id', requireAdmin, (req, res) => {
  try {
    const id = String(req.params.id || '');
    const idx = announcements.findIndex(a => a.id === id);
    if (idx < 0) {
      return res.status(404).json({ success: false, message: '公告不存在' });
    }
    const removed = announcements.splice(idx, 1)[0];
    saveAnnouncement();
    logAction(req, 'announcement_delete', 'announcement', {
      id: removed.id,
      title: removed.title,
      enabled: removed.enabled
    });
    res.json({ success: true, message: '已删除' });
  } catch (err) {
    logError(req, err, { action: 'announcement_delete' });
    console.error('公告删除失败:', err);
    res.status(500).json({ success: false, message: '公告删除失败' });
  }
});

// 批量更新排序 order
app.post('/api/announcements/reorder', requireAdmin, (req, res) => {
  try {
    const orderMap = req.body && req.body.orders;
    if (!orderMap || typeof orderMap !== 'object') {
      return res.status(400).json({ success: false, message: 'orders 参数格式错误' });
    }
    for (const a of announcements) {
      if (orderMap[a.id] != null) {
        const n = parseInt(orderMap[a.id], 10);
        if (!isNaN(n)) {
          a.order = n;
          a.updatedAt = Date.now();
        }
      }
    }
    announcements = sortAnnouncements(announcements);
    saveAnnouncement();
    logAction(req, 'announcement_reorder', 'announcement', { count: announcements.length });
    res.json({ success: true, message: '排序已更新' });
  } catch (err) {
    logError(req, err, { action: 'announcement_reorder' });
    console.error('公告排序失败:', err);
    res.status(500).json({ success: false, message: '排序更新失败' });
  }
});

// 兼容旧版单条公告写接口：操作最新的一条（若无则创建）
app.post('/api/announcement', requireAdmin, (req, res) => {
  try {
    const body = req.body || {};
    const text = String(body.content || '').trim();
    const imgs = normalizeAnnImages(body.images);
    const hasContent = !!text || imgs.length > 0;
    const wantEnabled = hasContent && body.enabled !== false;

    if (!wantEnabled) {
      if (announcements.length > 0) {
        const last = announcements[announcements.length - 1];
        last.enabled = false;
        last.updatedAt = Date.now();
        saveAnnouncement();
      }
      return res.json({ success: true, announcement: null });
    }

    let target;
    if (announcements.length === 0) {
      target = normalizeAnnouncement(body);
      announcements.push(target);
    } else {
      target = normalizeAnnouncement(body, announcements[announcements.length - 1]);
      announcements[announcements.length - 1] = target;
    }
    announcements = sortAnnouncements(announcements);
    saveAnnouncement();
    logAction(req, 'announcement_update_legacy', 'announcement', {
      id: target.id,
      enabled: target.enabled,
      mode: target.mode,
      title: target.title,
      contentLength: target.content.length,
      images: target.images.length
    });
    res.json({ success: true, announcement: publicAnnouncement(target) });
  } catch (err) {
    logError(req, err, { action: 'announcement_update_legacy' });
    console.error('公告保存失败:', err);
    res.status(500).json({ success: false, message: '公告保存失败' });
  }
});

// 公告图片上传（需鉴权）；body: { image: 'data:image/png;base64,xxxx' }
app.post('/api/announcement/upload', requireAdmin, (req, res) => {
  try {
    const dataUrl = String((req.body && req.body.image) || '');
    const m = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!m) {
      return res.status(400).json({ success: false, message: '仅支持 png/jpg/gif/webp 图片' });
    }
    const ext = ANNOUNCE_IMG_TYPES[m[1]];
    const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
    if (buf.length === 0) return res.status(400).json({ success: false, message: '图片数据为空' });
    if (buf.length > ANNOUNCE_MAX_IMG_BYTES) {
      return res.status(400).json({ success: false, message: '图片不能超过 5MB' });
    }
    fs.mkdirSync(ANNOUNCE_IMG_DIR, { recursive: true });
    const fname = 'ann-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8) + '.' + ext;
    fs.writeFileSync(path.join(ANNOUNCE_IMG_DIR, fname), buf);
    logAction(req, 'announcement_image_upload', 'announcement', { file: fname, size: buf.length });
    res.json({ success: true, url: ANNOUNCE_IMG_URL_PREFIX + fname });
  } catch (err) {
    logError(req, err, { action: 'announcement_image_upload' });
    console.error('公告图片上传失败:', err);
    res.status(500).json({ success: false, message: '图片上传失败' });
  }
});

try { fs.mkdirSync(ANNOUNCE_IMG_DIR, { recursive: true }); } catch (e) { /* 忽略 */ }
loadAnnouncement();

const productsRouter = express.Router();
registerRoutes(productsRouter, productsStore, 'products');
app.use('/api/products', productsRouter);

// 盒马 UMS 补录记录：写入 ums_records 表，供数据管理页「UMS 补录记录」查看
const dbInsUmsRecord = db.prepare(
  'INSERT INTO ums_records (time, input, status, barcode, code, name, message, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
);
const dbSelUmsRecords = db.prepare(
  `SELECT time, input, status, barcode, code, name, message, ip FROM ums_records
   WHERE input LIKE @kw ESCAPE '\\' OR barcode LIKE @kw ESCAPE '\\' OR code LIKE @kw ESCAPE '\\'
      OR name LIKE @kw ESCAPE '\\' OR message LIKE @kw ESCAPE '\\'
   ORDER BY id DESC LIMIT @limit OFFSET @offset`
);
const dbSelUmsRecordsAll = db.prepare(
  'SELECT time, input, status, barcode, code, name, message, ip FROM ums_records ORDER BY id DESC LIMIT @limit OFFSET @offset'
);
const dbCntUmsRecords = db.prepare('SELECT COUNT(*) AS c FROM ums_records');
const dbCntUmsRecordsKw = db.prepare(
  `SELECT COUNT(*) AS c FROM ums_records
   WHERE input LIKE @kw ESCAPE '\\' OR barcode LIKE @kw ESCAPE '\\' OR code LIKE @kw ESCAPE '\\'
      OR name LIKE @kw ESCAPE '\\' OR message LIKE @kw ESCAPE '\\'`
);

function recordUmsLog(req, entry) {
  try {
    dbInsUmsRecord.run(
      new Date().toISOString(),
      String(entry.input || ''),
      entry.status,
      String(entry.barcode || ''),
      String(entry.code || ''),
      String(entry.name || ''),
      String(entry.message || ''),
      getClientIp(req)
    );
  } catch (err) {
    console.error('[ums] 写入补录记录失败:', err.message);
  }
}

// ====== 库存 / 补货 / 移库 / 流水查询明细（query_logs 表，最多保留 5000 条） ======
const MAX_QUERY_LOGS = 5000;
const dbInsQueryLog = db.prepare(
  'INSERT INTO query_logs (time, type, input, sku_code, sku_name, dept_name, detail, result, ip, device_code, device_remark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
);
const dbPruneQueryLog = db.prepare(
  'DELETE FROM query_logs WHERE id <= (SELECT MAX(id) FROM query_logs) - ?'
);
const dbDelQueryLogsByType = db.prepare('DELETE FROM query_logs WHERE type = ?');
const dbDelAllQueryLogs = db.prepare('DELETE FROM query_logs');
const dbSelQueryLogs = db.prepare(
  `SELECT time, type, input, sku_code, sku_name, dept_name, detail, result, ip, device_code, device_remark FROM query_logs
   WHERE (@type = '' OR type = @type)
     AND (@kw = '' OR input LIKE @kw ESCAPE '\\' OR sku_code LIKE @kw ESCAPE '\\'
       OR sku_name LIKE @kw ESCAPE '\\' OR dept_name LIKE @kw ESCAPE '\\'
       OR detail LIKE @kw ESCAPE '\\' OR result LIKE @kw ESCAPE '\\' OR ip LIKE @kw ESCAPE '\\'
       OR device_code LIKE @kw ESCAPE '\\' OR device_remark LIKE @kw ESCAPE '\\')
   ORDER BY id DESC LIMIT @limit OFFSET @offset`
);
const dbCntQueryLogs = db.prepare(
  `SELECT COUNT(*) AS c FROM query_logs
   WHERE (@type = '' OR type = @type)
     AND (@kw = '' OR input LIKE @kw ESCAPE '\\' OR sku_code LIKE @kw ESCAPE '\\'
       OR sku_name LIKE @kw ESCAPE '\\' OR dept_name LIKE @kw ESCAPE '\\'
       OR detail LIKE @kw ESCAPE '\\' OR result LIKE @kw ESCAPE '\\' OR ip LIKE @kw ESCAPE '\\'
       OR device_code LIKE @kw ESCAPE '\\' OR device_remark LIKE @kw ESCAPE '\\')`
);

// 从请求头 X-Device-Id 解析本机授权识别码与备注（未授权设备返回空）
function deviceAuthMeta(req) {
  const deviceId = normalizeDeviceId((req.get && req.get('X-Device-Id')) || req.query.deviceId);
  if (!deviceId) return { code: '', remark: '' };
  const row = deviceAuthFindByDevice.get(deviceId);
  return row ? { code: row.code || '', remark: row.remark || '' } : { code: '', remark: '' };
}

let queryLogInsertCount = 0;
function recordQueryLog(req, entry) {
  try {
    const dev = deviceAuthMeta(req);
    dbInsQueryLog.run(
      new Date().toISOString(),
      String(entry.type || 'stock'),
      String(entry.input || ''),
      String(entry.skuCode || ''),
      String(entry.skuName || ''),
      String(entry.deptName || ''),
      String(entry.detail || ''),
      String(entry.result || ''),
      getClientIp(req),
      dev.code,
      dev.remark
    );
    queryLogInsertCount++;
    if (queryLogInsertCount % 50 === 0) dbPruneQueryLog.run(MAX_QUERY_LOGS);
  } catch (err) {
    console.error('[query-log] 写入查询明细失败:', err.message);
  }
}

function escapeLikeKeyword(keyword) {
  return '%' + String(keyword).replace(/[\\%_]/g, c => '\\' + c) + '%';
}

// 查询明细（鉴权，?type=stock|replenish|move|flow&page=&pageSize=&keyword=）
app.get('/api/stats/query-records', requireAdmin, (req, res) => {
  const typeRaw = String(req.query.type || '').trim();
  const type = ['stock', 'replenish', 'move', 'flow'].includes(typeRaw) ? typeRaw : '';
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize, 10) || 20));
  const keyword = String(req.query.keyword || '').trim();
  const kw = keyword ? escapeLikeKeyword(keyword) : '';

  const total = dbCntQueryLogs.get({ type: type, kw: kw }).c;
  const records = dbSelQueryLogs.all({
    type: type,
    kw: kw,
    limit: pageSize,
    offset: (page - 1) * pageSize
  });
  res.json({
    success: true,
    data: {
      records: records,
      total: total,
      page: page,
      pageSize: pageSize,
      totalPages: Math.max(1, Math.ceil(total / pageSize))
    }
  });
});

// UMS 接口 IP 限流：每个接口同一 IP 默认每 3 秒最多 1 次（外部接口调用 + 写库保护）
// 按接口分桶，避免「先 ums-search 再 ums-fetch」的正常流程被互相挤掉
const UMS_RATE_WINDOW_MS = 3000;
// 单人保存（手动点击）：同一设备 3 秒 1 次，避免连续保存时被过度拦截
const SINGLE_SAVE_WINDOW_MS = 3000;
// 批量应用：逐人请求（前端 800–1600ms 节奏），窗口需明显小于该间隔
const BATCH_RATE_WINDOW_MS = 600;
const umsRateMap = new Map();
// 限流键优先按设备/管理员区分：同一门店出口 IP 下多台设备互不影响
function umsRateKey(req, scope) {
  const device = String(req.headers['x-device-id'] || '').trim();
  if (device) return scope + ':dev:' + device;
  const token = String(req.headers['x-admin-token'] || '').trim();
  if (token) return scope + ':admin:' + crypto.createHash('sha1').update(token).digest('hex').slice(0, 12);
  return scope + ':ip:' + (getClientIp(req) || 'unknown');
}
function umsRateRetrySeconds(req, scope, windowMs) {
  const window = windowMs == null ? UMS_RATE_WINDOW_MS : windowMs;
  const key = umsRateKey(req, scope);
  const now = Date.now();
  const last = umsRateMap.get(key) || 0;
  const elapsed = now - last;
  if (last && elapsed < window) {
    return Math.ceil((window - elapsed) / 1000) || 1;
  }
  umsRateMap.set(key, now);
  // 简单清理，避免长期运行内存增长
  if (umsRateMap.size > 5000) {
    for (const [k, ts] of umsRateMap) {
      if (now - ts >= UMS_RATE_WINDOW_MS) umsRateMap.delete(k);
    }
  }
  return 0;
}
// 命中限流时直接响应 429 并返回 true
function umsRateLimited(req, res, scope, windowMs) {
  const retry = umsRateRetrySeconds(req, scope, windowMs);
  if (retry > 0) {
    res.status(429).json({ success: false, message: `操作过于频繁，请 ${retry} 秒后重试` });
    return true;
  }
  return false;
}

// 本地库查不到商品时，尝试从盒马 UMS 拉取并写入商品库
// 公开接口：输入必须是纯数字（前端仅在「未找到匹配的商品信息 + 纯数字」时展示入口）
app.post('/api/products/ums-fetch', async (req, res) => {
  const input = String((req.body && req.body.input) || req.query.input || '').trim();
  if (!/^\d+$/.test(input)) {
    return res.status(400).json({ success: false, message: '请输入纯数字的商品条码或编码' });
  }
  if (umsRateLimited(req, res, 'fetch')) return;

  // 已存在则直接返回，不请求外部接口（不计入补录记录）
  const existing = productsStore.query(input);
  if (existing) {
    return res.json({ success: true, found: true, saved: false, ...existing });
  }

  const result = await ums.queryItem(input);
  if (!result.ok) {
    recordUmsLog(req, { input, status: 'failed', message: result.message });
    return res.json({ success: true, found: false, message: result.message });
  }

  const snap = productsStore.throttledSnapshot();
  const added = productsStore.add(result.item);
  if (!added.success && added.reason !== 'duplicate') {
    recordUmsLog(req, { input, status: 'failed', message: added.message || '写入商品库失败' });
    return res.status(500).json({ success: false, message: added.message || '写入商品库失败' });
  }
  recordUmsLog(req, {
    input,
    status: 'success',
    barcode: result.item.barcode,
    code: result.item.code,
    name: result.item.name
  });
  console.log(`[ums] ${added.success ? '新增' : '已存在'}商品：${result.item.barcode} ${result.item.name}${snap && snap.file ? `（快照 ${snap.file}）` : ''}`);

  const found = productsStore.query(input) || {
    product: result.item,
    relatedBarcodes: [result.item.barcode],
    type: 'ums'
  };
  res.json({ success: true, found: true, saved: added.success, ...found });
});

// 商品名称/条码文本检索盒马 UMS（只读，不写库）：供商品名称下拉列出候选，选中后再走 ums-fetch 补录
app.get('/api/products/ums-search', async (req, res) => {
  const keyword = String(req.query.keyword || '').trim();
  if (!keyword) {
    return res.status(400).json({ success: false, message: '请输入搜索关键词' });
  }
  if (umsRateLimited(req, res, 'search')) return;

  const result = await ums.searchItems(keyword, req.query.limit);
  if (!result.ok) {
    return res.json({ success: true, found: false, items: [], message: result.message });
  }
  res.json({ success: true, found: true, items: result.items });
});

// 商品解析：条码/编码 → 真正的 skuCode + 部门名
// 库存接口要求 skuCode 是「商品编码」（不是条码）、deptNo 必须与商品所属部门一致，
// 否则会返回空列表（表现为「本系统无库存，实际有」）；补货/移库/流水接口同样只认 skuCode。
async function resolveProductSku(input) {
  const key = String(input || '').trim();
  if (!key) return { code: '', deptName: '', name: '', source: 'empty' };

  let code = '', deptName = '', name = '', source = 'input';
  // ① 本地商品库（维护过的最准）
  try {
    const local = productsStore.query(key);
    const p = (local && local.product) || null;
    if (p) {
      code = String(p.code || '').trim();
      deptName = String(p.deptName || '').trim();
      name = String(p.name || '').trim();
      if (code) source = 'local';
    }
  } catch (e) { /* 忽略 */ }

  // ② 本地缺失编码或部门 → 问 UMS（searchItems 支持条码/编码/名称）
  if (!code || !deptName) {
    try {
      const r = await ums.searchItems(key, 10);
      const items = (r && r.ok && Array.isArray(r.items)) ? r.items : [];
      let pick = items.find(function (it) {
        return String(it.barcode || '').trim() === key || String(it.code || '').trim() === key;
      }) || (items.length === 1 ? items[0] : null);
      if (pick) {
        if (!code && pick.code) code = String(pick.code).trim();
        if (!deptName && pick.deptName) deptName = String(pick.deptName).trim();
        if (!name && pick.name) name = String(pick.name).trim();
        if (code && source === 'input') source = 'ums';
      }
    } catch (e) { /* 忽略：解析失败仍按原输入查询 */ }
  }

  return { code: code || key, deptName: deptName, name: name, source: source };
}

// 库存查询（公开，只读，不写库）：供首页商品信息面板的「库存查询」按钮调用
app.get('/api/products/ums-stock', async (req, res) => {
  const input = String(req.query.input || '').trim();
  if (!input) {
    return res.status(400).json({ success: false, message: '请输入商品条码或编码' });
  }
  if (!getFeatureFlags().stockQuery) {
    return res.status(403).json({ success: false, message: '库存查询功能已关闭' });
  }
  if (umsRateLimited(req, res, 'stock')) return;

  // 条码 → 商品编码 + 部门：库存接口只认 skuCode，且 deptNo 错就返回空
  const resolved = await resolveProductSku(input);
  const deptName = resolved.deptName || '';
  const skuCode = resolved.code || input;
  const skuName = resolved.name || '';

  let result = await ums.queryStock(skuCode, deptName);
  // 本地维护的部门可能过期（商品调过部门）：查到 0 条时用 UMS 的部门名再试一次
  if (result.ok && resolved.source === 'local') {
    const stockData0 = (result.stock && result.stock.data) || {};
    const empty0 = !((stockData0.isSaleList || []).length + (stockData0.noSaleList || []).length);
    if (empty0) {
      try {
        const r2 = await ums.searchItems(skuCode, 5);
        const items = (r2 && r2.ok && Array.isArray(r2.items)) ? r2.items : [];
        const pick = items.find(function (it) { return String(it.code || '').trim() === skuCode; }) || items[0];
        const altDept = pick && String(pick.deptName || '').trim();
        if (altDept && altDept !== deptName) {
          const retry = await ums.queryStock(skuCode, altDept);
          const d2 = (retry.stock && retry.stock.data) || {};
          if (((d2.isSaleList || []).length + (d2.noSaleList || []).length) > 0) {
            result = retry;
            deptName = altDept;
            resolved.deptName = altDept;
            resolved.source = 'ums-retry';
          }
        }
      } catch (e) { /* 忽略：保留原结果 */ }
    }
  }
  if (!result.ok) {
    recordQueryLog(req, {
      type: 'stock', input: input, skuCode: skuCode, skuName: skuName, deptName: deptName,
      detail: deptName ? '部门 ' + deptName : '',
      result: '失败：' + (result.message || '查询失败')
    });
    return res.json({ success: true, found: false, message: result.message });
  }
  const stockData = (result.stock && result.stock.data) || {};
  // 部门展示：优先商品库维护的名称，其次按接口 departmentCode 反查，避免显示「部门 108」这类编码
  const stockDeptName = deptName || ums.getDeptNameByCode(stockData.departmentCode);
  const saleCount = Array.isArray(stockData.isSaleList) ? stockData.isSaleList.length : 0;
  const noSaleCount = Array.isArray(stockData.noSaleList) ? stockData.noSaleList.length : 0;
  recordQueryLog(req, {
    type: 'stock', input: input, skuCode: skuCode, skuName: skuName, deptName: stockDeptName,
    detail: [
      stockData.shopCode ? '门店 ' + stockData.shopCode : '',
      stockDeptName ? '部门 ' + stockDeptName : ''
    ].filter(Boolean).join(' · '),
    result: '可售 ' + saleCount + ' 条 · 不可售 ' + noSaleCount + ' 条' +
      (resolved.source && resolved.source !== 'local' ? '（' + resolved.source + ' 解析 ' + skuCode + ' / ' + (deptName || '默认部门') + '）' : '')
  });
  res.json({ success: true, found: true, deptName: stockDeptName, stock: result.stock });
});

// 补货查询（公开，只读，不写库）：供首页「补货查询」按钮调用
// 参数：input=商品编码/条码，from/to=YYYY-MM-DD（默认今天），status=逗号分隔的状态码（默认 100,300,900）
// status 中 11=已下发（任务状态 taskStatus），100/300/900/999=操作状态（umsTaskDetailStatusList）
const REPLENISH_STATUS_LABELS = {
  '11': '已下发', '100': '待处理', '300': '处理中', '900': '已完成', '999': '已关闭'
};
app.get('/api/products/ums-replenish', async (req, res) => {
  const input = String(req.query.input || '').trim();
  if (!input) {
    return res.status(400).json({ success: false, message: '请输入商品编码或条码' });
  }
  if (!getFeatureFlags().replenishQuery) {
    return res.status(403).json({ success: false, message: '补货查询功能已关闭' });
  }
  if (umsRateLimited(req, res, 'replenish')) return;

  // 接口的 skuCode 是商品编码：条码/编码都先解析成商品编码
  const local = productsStore.query(input);
  const resolved = await resolveProductSku(input);
  const skuCode = resolved.code || input;

  const normDate = (v) => {
    const s = String(v || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  };
  const today = getTodayStr();
  const from = normDate(req.query.from) || today;
  const to = normDate(req.query.to) || today;
  if (from > to) {
    return res.status(400).json({ success: false, message: '开始日期不能晚于结束日期' });
  }

  const rawStatus = String(req.query.status || '').trim();
  const statusCodes = rawStatus
    ? rawStatus.split(',').map(s => s.trim()).filter(s => /^\d+$/.test(s))
    : ['100', '300', '900'];
  const taskStatus = statusCodes.indexOf('11') >= 0 ? '11' : '';
  const statusList = statusCodes.filter(s => s !== '11');
  if (!statusList.length && !taskStatus) {
    return res.status(400).json({ success: false, message: '请至少选择一个状态' });
  }

  const result = await ums.queryReplenish({
    skuCode: skuCode,
    from: from,
    to: to,
    statusList: statusList,
    taskStatus: taskStatus,
    pageSize: req.query.pageSize,
    pageIndex: req.query.pageIndex
  });
  const statusText = statusCodes.map(c => REPLENISH_STATUS_LABELS[c] || c).join('/');
  const logBase = {
    type: 'replenish',
    input: input,
    skuCode: skuCode,
    skuName: (local && local.product && local.product.name) || '',
    deptName: (local && local.product && local.product.deptName) || '',
    detail: from + ' ~ ' + to + ' · ' + statusText
  };
  if (!result.ok) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '失败：' + (result.message || '查询失败') }));
    return res.json({ success: true, found: false, message: result.message });
  }

  // 仅回传页面需要的字段，避免响应过大
  const items = result.items.map(it => ({
    skuCode: it.skuCode || '',
    skuName: it.skuName || '',
    skuBarcode: it.skuBarcode || '',
    deptName: it.deptName || '',
    demandTime: it.demandTime || '',
    drawTime: it.drawTime || '',
    demandStatus: it.demandStatus || '',
    taskStatus: it.taskStatus || '',
    umsTaskDetailStatus: it.umsTaskDetailStatus || '',
    type: it.type || '',
    planQuantity: it.planQuantity == null ? '' : it.planQuantity,
    actualQuantity: it.actualQuantity == null ? '' : it.actualQuantity,
    fromCabinetCode: it.fromCabinetCode || '',
    toCabinetCode: it.toCabinetCode || '',
    drawOperatorName: it.drawOperatorName || '',
    finishTime: it.finishTime || '',
    outOfStock: it.outOfStock || '',
    umsClosedReason: it.umsClosedReason || ''
  }));

  if (items.length === 0) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '无记录' }));
    return res.json({ success: true, found: false, message: '该商品在所选日期/状态下暂无补货记录' });
  }
  // 本地库缺失时用首条结果的商品信息补全明细
  if (!logBase.skuName && items[0].skuName) logBase.skuName = items[0].skuName;
  if (!logBase.deptName && items[0].deptName) logBase.deptName = items[0].deptName;
  recordQueryLog(req, Object.assign({}, logBase, { result: '共 ' + (result.total || items.length) + ' 条' }));
  res.json({
    success: true,
    found: true,
    skuCode: skuCode,
    from: from,
    to: to,
    total: result.total,
    items: items
  });
});

// 移库查询（公开，只读）：同部门移库记录，按操作日期 + 商品编码查询
// 参数：input=商品编码/条码，from/to=YYYY-MM-DD（默认今天），fromLoc/toLoc=移出/移入库位（可选），pageNo/pageSize=分页
app.get('/api/products/ums-move-records', async (req, res) => {
  const input = String(req.query.input || '').trim();
  if (!input) {
    return res.status(400).json({ success: false, message: '请输入商品条码或编码' });
  }
  if (!getFeatureFlags().moveQuery) {
    return res.status(403).json({ success: false, message: '移库查询功能已关闭' });
  }
  if (umsRateLimited(req, res, 'move')) return;

  // 移库接口只接受商品编码（不支持条码）：先解析成商品编码
  const local = productsStore.query(input);
  const resolved = await resolveProductSku(input);
  const skuCode = resolved.code || input;

  const normDate = (v) => {
    const s = String(v || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  };
  const today = getTodayStr();
  const to = normDate(req.query.to) || today;
  // 默认按 3 天为单位：只传 to 时 from = to - 2；都不传则最近 3 天（含今天）
  const from = normDate(req.query.from) || shiftDateStr(to, -2);
  if (from > to) {
    return res.status(400).json({ success: false, message: '开始日期不能晚于结束日期' });
  }

  const pageNo = Math.max(1, parseInt(req.query.pageNo, 10) || 1);
  const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize, 10) || 50));

  // 移出 / 移入库位（可选，上游原生筛选参数）
  const fromLoc = String(req.query.fromLoc || '').trim();
  const toLoc = String(req.query.toLoc || '').trim();

  const logBase = {
    type: 'move',
    input: input,
    skuCode: skuCode,
    skuName: (local && local.product && local.product.name) || '',
    deptName: (local && local.product && local.product.deptName) || '',
    detail: [
      from + ' ~ ' + to,
      fromLoc ? '移出 ' + fromLoc : '',
      toLoc ? '移入 ' + toLoc : ''
    ].filter(Boolean).join(' · ')
  };

  const result = await ums.queryMoveRecords({ skuCode: skuCode, from: from, to: to, fromLoc: fromLoc, toLoc: toLoc, pageNo: pageNo, pageSize: pageSize });
  if (!result.ok) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '失败：' + (result.message || '查询失败') }));
    return res.json({ success: true, found: false, message: result.message });
  }

  // 仅回传页面需要的字段
  const items = result.items.map(it => ({
    recordCode: it.recordCode || '',
    deptName: it.deptName || '',
    barCode: it.barCode || '',
    skuCode: it.skuCode || '',
    skuName: it.skuName || '',
    inventoryUnit: it.inventoryUnit || '',
    fromStorageLocationCode: it.fromStorageLocationCode || '',
    toStorageLocationCode: it.toStorageLocationCode || '',
    toStorageLocationType: it.toStorageLocationType == null ? '' : it.toStorageLocationType,
    quantity: it.quantity == null ? '' : it.quantity,
    operatorName: it.operatorName || '',
    operateTime: it.operateTime || '',
    moveInFunctionArea: it.moveInFunctionArea || '',
    removeFunctionArea: it.removeFunctionArea || ''
  }));
  if (items.length === 0) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '无记录' }));
    return res.json({ success: true, found: false, message: '该商品在所选日期内暂无移库记录' });
  }
  // 本地库缺失时用首条结果的商品信息补全明细
  if (!logBase.skuName && items[0].skuName) logBase.skuName = items[0].skuName;
  if (!logBase.deptName && items[0].deptName) logBase.deptName = items[0].deptName;
  recordQueryLog(req, Object.assign({}, logBase, { result: '共 ' + items.length + ' 条' }));
  res.json({
    success: true,
    found: true,
    skuCode: skuCode,
    from: from,
    to: to,
    fromLoc: fromLoc,
    toLoc: toLoc,
    total: items.length,
    hasMore: items.length === pageSize,
    pageNo: pageNo,
    pageSize: pageSize,
    items: items
  });
});

// 流水查询（公开，只读）：库存流水（出入库明细），按操作日期 + 商品编码 + 可选库位查询
// 参数：input=商品编码/条码，from/to=YYYY-MM-DD（默认今天），cabinet=库位（空=全部），pageNo/pageSize=分页
app.get('/api/products/ums-flow-records', async (req, res) => {
  const input = String(req.query.input || '').trim();
  if (!input) {
    return res.status(400).json({ success: false, message: '请输入商品条码或编码' });
  }
  if (!getFeatureFlags().flowQuery) {
    return res.status(403).json({ success: false, message: '流水查询功能已关闭' });
  }
  if (umsRateLimited(req, res, 'flow')) return;

  // 流水接口只接受商品编码：先解析成商品编码
  const local = productsStore.query(input);
  const resolved = await resolveProductSku(input);
  const skuCode = resolved.code || input;
  const deptName = resolved.deptName || (local && local.product && local.product.deptName) || '';

  const normDate = (v) => {
    const s = String(v || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
  };
  const today = getTodayStr();
  const from = normDate(req.query.from) || today;
  const to = normDate(req.query.to) || today;
  if (from > to) {
    return res.status(400).json({ success: false, message: '开始日期不能晚于结束日期' });
  }

  const cabinet = String(req.query.cabinet || '').trim();
  // 业务活动类型（0=全部）、操作单类型（数字码）、需求单类型（字符串码）
  const actionType = String(req.query.actionType || '').trim();
  const orderType = String(req.query.orderType || '').trim();
  const planOrderType = String(req.query.planOrderType || '').trim();
  const pageNo = Math.max(1, parseInt(req.query.pageNo, 10) || 1);
  const pageSize = Math.max(1, Math.min(100, parseInt(req.query.pageSize, 10) || 50));

  const logBase = {
    type: 'flow',
    input: input,
    skuCode: skuCode,
    skuName: (local && local.product && local.product.name) || '',
    deptName: deptName,
    detail: [
      from + ' ~ ' + to,
      cabinet ? '库位 ' + cabinet : '全部库位',
      actionType && actionType !== '0' ? '业务 ' + actionType : '',
      orderType ? '操作单 ' + orderType : '',
      planOrderType ? '需求单 ' + planOrderType : ''
    ].filter(Boolean).join(' · ')
  };

  const result = await ums.queryFlowRecords({
    skuCode: skuCode,
    from: from,
    to: to,
    cabinetCode: cabinet,
    actionType: actionType,
    orderType: orderType,
    planOrderType: planOrderType,
    deptName: deptName,
    pageNo: pageNo,
    pageSize: pageSize
  });
  if (!result.ok) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '失败：' + (result.message || '查询失败') }));
    return res.json({ success: true, found: false, message: result.message });
  }

  // 仅回传页面需要的字段
  const items = result.items.map(it => ({
    inventoryId: it.inventoryId == null ? '' : it.inventoryId,
    batchId: it.batchId == null ? '' : it.batchId,
    deptName: it.deptName || '',
    itemName: it.itemName || '',
    itemCode: it.itemCode || '',
    status: it.status || '',
    changeQuantity: it.changeQuantity == null ? '' : it.changeQuantity,
    finalTotalQuantity: it.finalTotalQuantity == null ? '' : it.finalTotalQuantity,
    inventoryUnit: it.inventoryUnit || '',
    produceDate: it.produceDate || '',
    invalidDate: it.invalidDate || '',
    gmtCreate: it.gmtCreate || '',
    cabinetCode: it.cabinetCode || '',
    actionName: it.actionName || '',
    orderType: it.orderType || '',
    planOrderType: it.planOrderType || '',
    auditSourceOrderType: it.auditSourceOrderType || '',
    auditSourceOrderNo: it.auditSourceOrderNo || '',
    planOrderCode: it.planOrderCode || '',
    orderMainCode: it.orderMainCode || '',
    transactionType: it.transactionType || ''
  }));
  const total = Number(result.total) || items.length;
  if (items.length === 0) {
    recordQueryLog(req, Object.assign({}, logBase, { result: '无记录' }));
    return res.json({ success: true, found: false, message: '该商品在所选日期/库位内暂无流水记录' });
  }
  // 本地库缺失时用首条结果的商品信息补全明细
  if (!logBase.skuName && items[0].itemName) logBase.skuName = items[0].itemName;
  if (!logBase.deptName && items[0].deptName) logBase.deptName = items[0].deptName;
  recordQueryLog(req, Object.assign({}, logBase, { result: '共 ' + total + ' 条' }));
  res.json({
    success: true,
    found: true,
    skuCode: skuCode,
    deptName: deptName,
    from: from,
    to: to,
    cabinet: cabinet,
    actionType: actionType,
    orderType: orderType,
    planOrderType: planOrderType,
    total: total,
    pageNo: pageNo,
    pageSize: pageSize,
    hasMore: pageNo * pageSize < total,
    items: items
  });
});

// ====== 劳动能力访问控制：管理员会话或已授权设备 ======
function requireLabourAccess(req, res, next) {
  const token = req.header('X-Admin-Token') || '';
  if (token) {
    const sess = adminSessions.get(token);
    if (sess && sess.expiresAt >= Date.now()) {
      sess.expiresAt = Date.now() + SESSION_TTL * 1000;
      return next();
    }
  }
  const deviceId = normalizeDeviceId(req.get('X-Device-Id') || req.query.deviceId);
  if (!deviceId) {
    return res.status(401).json({
      success: false,
      code: 'device-required',
      message: '请先获取本机识别码，并联系管理员完成授权'
    });
  }
  const row = deviceAuthFindByDevice.get(deviceId);
  if (!row || row.status !== 1) {
    return res.status(403).json({
      success: false,
      code: 'device-unauthorized',
      message: '本机尚未授权，请联系管理员在「数据管理 → 授权管理」中授权'
    });
  }
  req.deviceAuth = row;
  next();
}

// ====== 劳动能力修改记录（labour_logs） ======
const MAX_LABOUR_LOGS = 5000;
const LABOUR_LOG_FILTER_SQL =
  `WHERE (@laborId = '' OR labor_id = @laborId)
     AND (@kw = '' OR person_name LIKE @kw ESCAPE '\\' OR work_no LIKE @kw ESCAPE '\\'
       OR labor_id LIKE @kw ESCAPE '\\' OR operator LIKE @kw ESCAPE '\\'
       OR added LIKE @kw ESCAPE '\\' OR removed LIKE @kw ESCAPE '\\'
       OR added_subs LIKE @kw ESCAPE '\\' OR removed_subs LIKE @kw ESCAPE '\\'
       OR level_changes LIKE @kw ESCAPE '\\')`;
const dbInsLabourLog = db.prepare(
  'INSERT INTO labour_logs (time, labor_id, person_name, work_no, batch_id, before_count, after_count, added, removed, added_subs, removed_subs, level_changes, operator, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
);
const dbPruneLabourLog = db.prepare(
  'DELETE FROM labour_logs WHERE id <= (SELECT MAX(id) FROM labour_logs) - ?'
);
const dbSelLabourLogs = db.prepare(
  `SELECT id, time, labor_id, person_name, work_no, batch_id, before_count, after_count, added, removed, added_subs, removed_subs, level_changes, operator, ip
   FROM labour_logs ${LABOUR_LOG_FILTER_SQL} ORDER BY id DESC LIMIT @limit OFFSET @offset`
);
const dbCntLabourLogs = db.prepare(`SELECT COUNT(*) AS c FROM labour_logs ${LABOUR_LOG_FILTER_SQL}`);

function safeJsonArray(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch (e) {
    return [];
  }
}

let labourLogInsertCount = 0;
// 写入一条劳动能力修改记录（保存成功后调用；失败只打日志，不影响保存结果）
function recordLabourLog(req, entry) {
  try {
    dbInsLabourLog.run(
      new Date().toISOString(),
      String(entry.laborId || ''),
      String(entry.personName || ''),
      String(entry.workNo || ''),
      String(entry.batchId || ''),
      Number(entry.beforeCount) || 0,
      Number(entry.afterCount) || 0,
      JSON.stringify(entry.added || []),
      JSON.stringify(entry.removed || []),
      JSON.stringify(entry.addedSubs || []),
      JSON.stringify(entry.removedSubs || []),
      JSON.stringify(entry.levelChanges || []),
      String(entry.operator || ''),
      getClientIp(req)
    );
    labourLogInsertCount++;
    if (labourLogInsertCount % 50 === 0) dbPruneLabourLog.run(MAX_LABOUR_LOGS);
  } catch (err) {
    console.error('[labour-log] 写入修改记录失败:', err.message);
  }
}

// 劳动能力修改记录（鉴权；管理面板用，不受劳动能力功能开关影响）
app.get('/api/labour/logs', requireAdmin, (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize) || 20));
  const keyword = String(req.query.keyword || '').trim();
  const laborId = String(req.query.laborId || '').trim();
  const params = {
    laborId: laborId,
    kw: keyword ? escapeLikeKeyword(keyword) : '',
    limit: pageSize,
    offset: (page - 1) * pageSize
  };
  try {
    const total = dbCntLabourLogs.get(params).c;
    const rows = dbSelLabourLogs.all(params).map(r => ({
      id: r.id,
      time: r.time,
      laborId: r.labor_id,
      personName: r.person_name,
      workNo: r.work_no,
      batchId: r.batch_id,
      beforeCount: r.before_count,
      afterCount: r.after_count,
      added: safeJsonArray(r.added),
      removed: safeJsonArray(r.removed),
      addedSubs: safeJsonArray(r.added_subs),
      removedSubs: safeJsonArray(r.removed_subs),
      levelChanges: safeJsonArray(r.level_changes),
      operator: r.operator,
      ip: r.ip
    }));
    res.json({
      success: true,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      data: rows
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取劳动能力修改记录失败：' + err.message });
  }
});

// ====== 批次单状态监控（生产看板，只读） ======
// GET /api/batch/orders?refresh=1：在途 / 已取消批次单列表
// 服务端缓存 15 秒：页面 30 秒轮询 + 多设备共用，避免重复请求上游
app.get('/api/batch/orders', requireLabourAccess, async (req, res) => {
  const result = await batch.queryPackageOrders({ refresh: req.query.refresh === '1' });
  if (!result.ok) return res.json({ success: false, message: result.message || '查询批次单失败', reason: result.reason || '' });
  res.json({
    success: true,
    items: result.items,
    total: result.items.length,
    fetchedAt: result.fetchedAt,
    cached: !!result.cached
  });
});

// GET /api/batch/pick-status?refresh=1：拣货状态监控（上游各拣货分区 × 状态单数）
// 统计条口径与工作台「拣货状态监控」面板一致，服务端缓存 10 秒
app.get('/api/batch/pick-status', requireLabourAccess, async (req, res) => {
  const result = await batch.queryPickWorkStatus({ refresh: req.query.refresh === '1' });
  if (!result.ok) return res.json({ success: false, message: result.message || '查询拣货状态失败', reason: result.reason || '' });
  res.json({
    success: true,
    totals: result.totals,
    areas: result.areas,
    fetchedAt: result.fetchedAt,
    cached: !!result.cached
  });
});

// GET /api/batch/task-stat?refresh=1：非生产看板任务统计（补货 / 预留 / 后场补后场 等）
// 上游 production-board 的 /nonprodBoard/queryTaskStat，只读；服务端缓存 10 秒
app.get('/api/batch/task-stat', requireLabourAccess, async (req, res) => {
  try {
    const result = await batch.queryTaskStat(req.query.refresh === '1');
    if (!result.ok) return res.json({ success: false, message: result.message || '查询任务统计失败', reason: result.reason || '' });
    res.json({
      success: true,
      at: result.at,
      merchantCode: result.merchantCode,
      shopCode: result.shopCode,
      items: result.items,
      summary: result.summary
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '查询任务统计失败：' + err.message });
  }
});

// GET /api/batch/orders/:batchOrderNo?refresh=1：批次 → 拣货单 / SKU 明细
// 点击批次行时才请求上游，同样缓存 15 秒
app.get('/api/batch/orders/:batchOrderNo', requireLabourAccess, async (req, res) => {
  const result = await batch.queryBatchRelation(req.params.batchOrderNo, { refresh: req.query.refresh === '1' });
  if (!result.ok) return res.json({ success: false, message: result.message || '查询批次明细失败', reason: result.reason || '' });
  res.json({ success: true, data: result.data, fetchedAt: result.fetchedAt, cached: !!result.cached });
});

// GET /api/batch/search-item?q=商品编码或名称：检索商品（UMS querySearchItemWithCargoOwner），用于输入提示
app.get('/api/batch/search-item', requireLabourAccess, async (req, res) => {
  try {
    const result = await batch.searchItems(req.query.q, { refresh: req.query.refresh === '1' });
    if (!result.ok) {
      return res.json({ success: false, message: result.message || '商品检索失败', reason: result.reason || '' });
    }
    res.json({
      success: true,
      query: result.query,
      total: result.total,
      items: result.items,
      fetchedAt: result.fetchedAt,
      cached: !!result.cached
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '商品检索失败：' + err.message });
  }
});

// GET /api/batch/by-item?code=商品编码或名称&startDate=&endDate=：直接查 UMS 拣货单接口，按批次汇总
app.get('/api/batch/by-item', requireLabourAccess, async (req, res) => {
  try {
    const result = await batch.searchBatchesByItem(req.query.code, {
      startDate: req.query.startDate,
      endDate: req.query.endDate,
      num: req.query.num,
      refresh: req.query.refresh === '1'
    });
    if (!result.ok) {
      return res.json({ success: false, message: result.message || '按商品查批次失败', reason: result.reason || '' });
    }
    res.json({
      success: true,
      itemCode: result.itemCode,
      query: result.query,
      resolvedItem: result.resolvedItem,
      candidates: result.candidates || 0,
      startDate: result.startDate,
      endDate: result.endDate,
      total: result.total,
      pages: result.pages,
      batchCount: result.batchCount,
      batches: result.batches,
      fetchedAt: result.fetchedAt,
      cached: !!result.cached
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '按商品查批次失败：' + err.message });
  }
});

// GET /api/batch/by-sku?q=商品编码或名称：扫描实时批次明细，找出包含该商品的批次
app.get('/api/batch/by-sku', requireLabourAccess, async (req, res) => {
  try {
    const nos = String(req.query.nos || '')
      .split(',')
      .map(function (x) { return x.trim(); })
      .filter(Boolean)
      .slice(0, 200);
    const result = await batch.searchBatchesBySku(req.query.q, {
      limit: req.query.limit,
      nos: nos,
      refresh: req.query.refresh === '1'
    });
    if (!result.ok) {
      return res.json({ success: false, message: result.message || '按商品查批次失败', reason: result.reason || '' });
    }
    res.json({
      success: true,
      query: result.query,
      total: result.total,
      scanned: result.scanned,
      failed: result.failed,
      truncated: !!result.truncated,
      scannedScope: result.scannedScope || 'all',
      matchedCount: result.matchedCount,
      matched: result.matched,
      fetchedAt: result.fetchedAt,
      cached: !!result.cached
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '按商品查批次失败：' + err.message });
  }
});

// ====== 班组状态修改记录（staff_logs） ======
const MAX_STAFF_LOGS = 5000;
const STAFF_LOG_FILTER_SQL =
  `WHERE (@userId = '' OR user_id = @userId)
     AND (@kw = '' OR person_name LIKE @kw ESCAPE '\\' OR user_id LIKE @kw ESCAPE '\\'
       OR from_status LIKE @kw ESCAPE '\\' OR from_text LIKE @kw ESCAPE '\\'
       OR to_status LIKE @kw ESCAPE '\\' OR to_text LIKE @kw ESCAPE '\\'
       OR operator LIKE @kw ESCAPE '\\' OR ip LIKE @kw ESCAPE '\\')`;
const dbInsStaffLog = db.prepare(
  'INSERT INTO staff_logs (time, user_id, person_name, from_status, from_text, to_status, to_text, operator, ip) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
);
const dbPruneStaffLog = db.prepare(
  'DELETE FROM staff_logs WHERE id <= (SELECT MAX(id) FROM staff_logs) - ?'
);
const dbSelStaffLogs = db.prepare(
  `SELECT id, time, user_id, person_name, from_status, from_text, to_status, to_text, operator, ip
   FROM staff_logs ${STAFF_LOG_FILTER_SQL} ORDER BY id DESC LIMIT @limit OFFSET @offset`
);
const dbCntStaffLogs = db.prepare(`SELECT COUNT(*) AS c FROM staff_logs ${STAFF_LOG_FILTER_SQL}`);

let staffLogInsertCount = 0;
// 写入一条班组状态修改记录（修改成功后调用；失败只打日志，不影响修改结果）
function recordStaffLog(req, entry) {
  try {
    dbInsStaffLog.run(
      new Date().toISOString(),
      String(entry.userId || ''),
      String(entry.personName || ''),
      String(entry.fromStatus || ''),
      String(entry.fromText || ''),
      String(entry.toStatus || ''),
      String(entry.toText || ''),
      String(entry.operator || ''),
      getClientIp(req)
    );
    staffLogInsertCount++;
    if (staffLogInsertCount % 50 === 0) dbPruneStaffLog.run(MAX_STAFF_LOGS);
  } catch (err) {
    console.error('[staff-log] 写入修改记录失败:', err.message);
  }
}

// 班组状态修改记录（鉴权；管理面板用，不受班组功能开关影响）
app.get('/api/staff/logs', requireAdmin, (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize) || 20));
  const keyword = String(req.query.keyword || '').trim();
  const userId = String(req.query.userId || '').trim();
  const params = {
    userId: userId,
    kw: keyword ? escapeLikeKeyword(keyword) : '',
    limit: pageSize,
    offset: (page - 1) * pageSize
  };
  try {
    const total = dbCntStaffLogs.get(params).c;
    const rows = dbSelStaffLogs.all(params).map(r => ({
      id: r.id,
      time: r.time,
      userId: r.user_id,
      personName: r.person_name,
      fromStatus: r.from_status,
      fromText: r.from_text,
      toStatus: r.to_status,
      toText: r.to_text,
      operator: r.operator,
      ip: r.ip
    }));
    res.json({
      success: true,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      data: rows
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取班组状态修改记录失败：' + err.message });
  }
});

// ====== 班组工作状态 / 派工回收指标（生产看板 getDispatchRecoverIndicators）======
// 整体功能开关：管理页「班组状态」关闭后，所有 /api/staff/* 一律拒绝
function requireLabaccessGate(req, res, next) {
  if (!getFeatureFlags().staffQuery) {
    return res.status(403).json({
      success: false,
      code: 'feature-disabled',
      message: '管理员已关闭「班组状态」功能'
    });
  }
  return requireLabourAccess(req, res, next);
}

// GET /api/staff/indicators?refresh=1：人员状态 + 回收率，服务端缓存 10 秒
app.get('/api/staff/indicators', requireLabaccessGate, async (req, res) => {
  const flags = getFeatureFlags();
  const result = await staff.queryIndicators({
    refresh: req.query.refresh === '1',
    persisted: req.query.persisted === '1',
    // 基础功能只要工作状态：这两个接口默认关闭，由管理页开关决定
    indicators: flags.staffIndicators,
    resources: flags.staffResources
  });
  if (!result.ok) return res.json({ success: false, message: result.message || '查询班组状态失败', reason: result.reason || '' });
  res.json({
    success: true,
    shopCode: result.shopCode,
    merchantCode: result.merchantCode,
    dispatchEnable: result.dispatchEnable,
    dispatchSuccessRate: result.dispatchSuccessRate,
    staff: result.staff,
    counts: result.counts,
    total: result.total,
    fetchedAt: result.fetchedAt,
    savedAt: result.savedAt || null,
    stale: !!result.stale,
    staleReason: result.staleReason || '',
    persisted: !!result.persisted,
    cached: !!result.cached
  });
});

// GET /api/staff/non-production?refresh=1：非生产状态（小休 / 离开 / 最后工种），服务端缓存 15 秒
// 上游：POST {STAFF_CONFIG_URL}（全员当前状态）+ GET {STAFF_STATUS_URL}（按工种分组）
app.get('/api/staff/non-production', requireLabaccessGate, async (req, res) => {
  try {
    const result = await staff.queryNonProduction({ refresh: req.query.refresh === '1' });
    if (!result.ok) {
      return res.status(502).json({ success: false, message: result.message || '读取非生产状态失败', reason: result.reason || '' });
    }
    res.json({
      success: true,
      fetchedAt: result.fetchedAt,
      counts: result.counts,
      items: result.items,
      byTask: result.byTask,
      statusOk: !!result.statusOk,
      statusMessage: result.statusMessage || '',
      cached: !!result.cached
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取非生产状态失败：' + err.message });
  }
});

// ====== 仓内单据查询（后备任务 / 上架单）======
// 接口未配置时返回 reason=unconfigured（页面会提示「待接入接口」）
app.get('/api/storehouse/status', requireLabourAccess, (req, res) => {
  res.json({ success: true, kinds: storehouse.status() });
});

app.get('/api/storehouse/:kind', requireLabourAccess, async (req, res) => {
  // 后备任务受「功能开关」控制（关闭后禁止调用）
  if (req.params.kind === 'backup' && !getFeatureFlags().backupQuery) {
    return res.status(403).json({ success: false, message: '后备任务功能已关闭', reason: 'feature-off' });
  }
  try {
    const result = await storehouse.query(req.params.kind, req.query);
    if (!result.ok) {
      return res.json({ success: false, message: result.message || '查询失败', reason: result.reason || '' });
    }
    res.json({
      success: true,
      kind: result.kind,
      label: result.label,
      rows: result.rows,
      total: result.total,
      params: result.params,
      serverPaged: !!result.serverPaged,
      pageIndex: result.pageIndex,
      pageSize: result.pageSize,
      fetchedAt: result.fetchedAt
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '查询失败：' + err.message });
  }
});

// GET /api/staff/fuzzy-users?name=：班组里找不到的人，用 UMS 用户中心模糊搜（返回 name / key / gcuid）
app.get('/api/staff/fuzzy-users', requireLabaccessGate, async (req, res) => {
  try {
    const name = String(req.query.name || '').trim();
    if (name.length < 2) return res.json({ success: false, message: '至少输入 2 个字符', reason: 'param' });
    const result = await labour.queryUsersByName(name);
    if (!result.ok) return res.json({ success: false, message: result.message || 'UMS 姓名搜索失败', reason: result.reason || '' });
    res.json({ success: true, name: name, items: result.items || [], total: (result.items || []).length });
  } catch (err) {
    res.status(500).json({ success: false, message: 'UMS 姓名搜索失败：' + err.message });
  }
});

// GET /api/staff/status/:id：单人工作状态（1 工作中 / 0 小休）
app.get('/api/staff/status/:id', requireLabaccessGate, async (req, res) => {
  const result = await staff.queryWorkerState(req.params.id);
  if (!result.ok) return res.json({ success: false, message: result.message || '查询工作状态失败', reason: result.reason || '' });
  res.json({ success: true, status: result.status, state: result.state, taskCode: result.taskCode });
});

// GET /api/staff/history?limit=50：最近的工作状态变更（来自长期存档，保留 60 天）
app.get('/api/staff/history', requireLabaccessGate, (req, res) => {
  const items = staff.queryEvents({ limit: req.query.limit });
  res.json({ success: true, items, total: items.length });
});

// POST /api/staff/state：修改某人工作状态 { groupCompanyUserId, userState(0小休/1工作中) }
// 会真实改变现场人员状态，前端必须二次确认；这里额外记录审计日志
app.post('/api/staff/state', requireLabaccessGate, async (req, res) => {
  if (!getFeatureFlags().staffQuery) {
    return res.status(403).json({
      success: false,
      code: 'feature-disabled',
      message: '管理员已关闭「班组状态」功能'
    });
  }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const id = String(body.groupCompanyUserId || '').trim();
  const state = Number(body.userState);
  // 前值优先用前端当前行状态；缺失时回落到本地存档，尽量不写空记录
  const snap = staff.getSnapshotEntry(id);
  const beforeStatus = String(body.beforeStatus || '').trim() || (snap && snap.statusCode) || '';
  const beforeText = String(body.beforeStatusText || '').trim() || (snap && snap.statusText) || '';
  const personName = String(body.name || '').trim() || (snap && snap.name) || '';
  const result = await staff.setWorkerState(id, state, {
    shopCode: body.shopCode ? String(body.shopCode) : '',
    merchantCode: body.merchantCode ? String(body.merchantCode) : ''
  });
  if (!result.ok) return res.json({ success: false, message: result.message || '修改工作状态失败', reason: result.reason || '' });
  const actor = String(req.get('X-Device-Id') || '').slice(0, 16) || 'admin';
  console.log('[staff] ' + new Date().toISOString() + ' 设备 ' + actor + ' 将 ' + id + ' 设为 ' + (state === 0 ? '小休' : '工作中'));
  const toStatus = state === 0 ? 'not_working' : 'working';
  const toText = state === 0 ? '小休' : '工作中';
  const operator = labourOperator(req);
  recordStaffLog(req, {
    userId: id,
    personName: personName,
    fromStatus: beforeStatus,
    fromText: beforeText,
    toStatus: toStatus,
    toText: toText,
    operator: operator
  });
  logAction(req, 'set_staff_state', 'staff', {
    userId: id,
    name: personName,
    fromStatus: beforeStatus,
    fromText: beforeText,
    toStatus: toStatus,
    toText: toText,
    operator: operator
  });
  res.json({ success: true, userState: result.userState });
});

// GET /api/batch/poll/status：后端定时拉取状态（cookie 失效降频 / 关闭）
app.get('/api/batch/poll/status', requireAdmin, (req, res) => {
  res.json(Object.assign({ success: true }, batch.pollStatus()));
});

// POST /api/batch/poll/resume：手动恢复批次单获取（cookie 失效超过 1 天被关闭后使用）
app.post('/api/batch/poll/resume', requireAdmin, (req, res) => {
  const result = batch.resumeBatchPolling();
  if (!result.ok) return res.json({ success: false, message: result.message });
  res.json(Object.assign({ success: true }, batch.pollStatus()));
});

// ====== 拣货效率系统：手动取数（POST /api/ums/fetch）======
// 与效率统计同源策略：?src=ip → http://8.137.63.172:3001/api，src=domain → 域名侧

// POST /api/batch/efficiency/fetch：{ startDate?, endDate?, incremental? } → 触发上游取数（202 后台跑）
app.post('/api/batch/efficiency/fetch', requireLabourAccess, async (req, res) => {
  const body = req.body || {};
  const src = String(req.query.src || body.src || '') === 'ip' ? 'ip' : 'domain';
  const today = (function () {
    const d = new Date(Date.now() + 8 * 3600000);
    const p = (n) => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
  })();
  const startDate = String(body.startDate || today).trim().slice(0, 10);
  const endDate = String(body.endDate || startDate).trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return res.status(400).json({ success: false, message: '日期格式应为 YYYY-MM-DD' });
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let r, text;
    try {
      r = await fetch(effBaseOf(src) + '/ums/fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ startDate: startDate, endDate: endDate, incremental: !!body.incremental }),
        signal: controller.signal
      });
      text = await r.text();
    } finally {
      clearTimeout(timer);
    }
    let data = null;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (r.status === 202 && data && data.started) {
      // 触发成功：清掉本机效率缓存，让下一次刷新读到新数据
      effCache.delete(src);
      logAction(req, 'efficiency_fetch', 'batch', { src: src, range: data.range || (startDate + ' ~ ' + endDate) });
      return res.json({ success: true, started: true, src: src, range: data.range || '', progress: data.progress || null });
    }
    const msg = (data && (data.error || data.message)) || ('上游返回 HTTP ' + r.status);
    return res.status(r.status === 429 ? 429 : 400).json({
      success: false,
      src: src,
      status: r.status,
      message: msg,
      waitSec: data && data.waitSec,
      nextAutoAt: data && data.nextAutoAt
    });
  } catch (err) {
    res.status(502).json({ success: false, src: src, message: '触发取数失败：' + (err.message || '网络异常') });
  }
});

// GET /api/batch/efficiency/progress?src=ip：取数进度 / 最近一次结果（透传上游 /api/ums/result）
app.get('/api/batch/efficiency/progress', requireLabourAccess, async (req, res) => {
  const src = String(req.query.src || '') === 'ip' ? 'ip' : 'domain';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let result = null, config = null;
    try {
      const [r1, r2] = await Promise.all([
        fetch(effBaseOf(src) + '/ums/result', { headers: { 'Accept': 'application/json' }, signal: controller.signal }),
        fetch(effBaseOf(src) + '/ums/config', { headers: { 'Accept': 'application/json' }, signal: controller.signal })
      ]);
      result = await r1.json().catch(() => null);
      const cfg = await r2.json().catch(() => null);
      // 只回传进度相关的少量字段
      const auto = (cfg && cfg.auto) || {};
      config = {
        auto: {
          enabled: !!auto.enabled, ok: auto.ok, at: auto.at || '', error: auto.error || '',
          records: Number(auto.records) || 0, added: Number(auto.added) || 0,
          nextAt: auto.nextAt || '', intervalMin: Number(auto.intervalMin) || 0
        },
        range: (cfg && cfg.range) || null,
        cookieSet: !!(cfg && cfg.cookieSet)
      };
    } finally {
      clearTimeout(timer);
    }
    res.json({ success: true, src: src, result: result, config: config, fetchedAt: Date.now() });
  } catch (err) {
    res.json({ success: false, src: src, message: '获取进度失败：' + (err.message || '网络异常') });
  }
});

// GET /api/batch/history：历史批次（定时拉取时归档「刚消失」的批次）
// 不带 page → 返回全部（兼容旧前端）；带 page/pageSize/picker/packer/orderNo/tunnel → 服务端筛选 + 分页
// GET /api/batch/efficiency?refresh=1：拣货效率（取「拣货效率系统」/api/latest 的汇总口径）
// 上游：PICKING_EFFICIENCY_API（默认 https://api.yjmc.xyz/hpe/api）；服务端缓存 60 秒
// 与插件「接口地址」切换保持同步：IP 预设 → IP 上的效率服务；域名预设 → 域名上的效率服务
const EFF_BASE_DOMAIN = (process.env.PICKING_EFFICIENCY_API || 'https://api.yjmc.xyz/hpe/api').replace(/\/+$/, '');
const EFF_BASE_IP = (process.env.PICKING_EFFICIENCY_API_IP || 'http://8.137.63.172:3001/api').replace(/\/+$/, '');
function effBaseOf(src) { return String(src || '') === 'ip' ? EFF_BASE_IP : EFF_BASE_DOMAIN; }
const effCache = new Map(); // src -> { at, data }
app.get('/api/batch/efficiency', requireLabourAccess, async (req, res) => {
  const force = String(req.query.refresh || '') === '1';
  const src = String(req.query.src || '') === 'ip' ? 'ip' : 'domain';
  const effRaw = effCache.get(src);
  if (!force && effRaw && effRaw.data && Date.now() - effRaw.at < 60000) {
    return res.json(Object.assign({ success: true, cached: true }, effRaw.data));
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let payload = null;
    try {
      // EFF_BASE_* 已包含 /api 前缀（域名 https://api.yjmc.xyz/hpe/api；IP http://8.137.63.172:3001/api）
      const r = await fetch(effBaseOf(src) + '/latest', {
        headers: { 'Accept': 'application/json', 'User-Agent': 'HemaPortal-Plugin/1.0' },
        signal: controller.signal
      });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      payload = await r.json();
    } finally {
      clearTimeout(timer);
    }
    const totals = (payload && payload.totals) || {};
    const meta = (payload && payload.meta) || {};
    // 前场 / 后场分开统计（上游 byJobType：前场合流 / 后场合流）
    const pickType = function (kw) {
      const list = Array.isArray(payload && payload.byJobType) ? payload.byJobType : [];
      const hit = list.find(it => String((it && it.name) || '').indexOf(kw) >= 0);
      return hit ? { rows: Number(hit.rows) || 0, qty: Number(hit.qty) || 0, hours: Number(hit.hours) || 0, eff: Number(hit.eff) || 0 } : null;
    };
    const data = {
      date: meta.date || (Array.isArray(meta.dates) ? meta.dates[meta.dates.length - 1] : '') || '',
      rows: Number(totals.rows) || 0,
      qty: Number(totals.qty) || 0,
      hours: Number(totals.hours) || 0,
      eff: Number(totals.eff) || 0,
      persons: Number(totals.persons) || 0,
      recordCount: Number(meta.recordCount) || 0,
      // 数据时间：数据集覆盖时段的起止（如 07:01 ~ 17:21），用于统计条小字展示
      period: (meta && meta.period) || null,
      periodStart: (meta && meta.period && meta.period.start) || '',
      periodEnd: (meta && meta.period && meta.period.end) || '',
      dataTime: (function () {
        const p = (meta && meta.period) || {};
        const d = meta.date || '';
        return d && p.end ? (d + ' ' + p.end) : (d || '');
      })(),
      front: pickType('前场'),
      back: pickType('后场'),
      targets: (meta && meta.targets) || null,
      fetchedAt: Date.now()
    };
    data.src = src;
    data.base = effBaseOf(src);
    effCache.set(src, { at: Date.now(), data: data });
    res.json(Object.assign({ success: true, cached: false }, data));
  } catch (err) {
    res.json({ success: false, message: '拣货效率获取失败：' + (err.message || '网络异常') });
  }
});

// 历史批次补全：GET 看进度，POST {action:start|stop|once} 控制队列（1~2 分钟补一条）
app.get('/api/batch/history/backfill/rows', requireLabourAccess, (req, res) => {
  try {
    const kind = String(req.query.kind || 'pending').toLowerCase();
    res.json(Object.assign({ success: true }, batch.historyBackfillRows(kind, req.query.offset, req.query.limit)));
  } catch (err) {
    res.status(500).json({ success: false, message: '读取补全明细失败：' + err.message });
  }
});

app.get('/api/batch/history/backfill', requireLabourAccess, (req, res) => {
  try {
    res.json(Object.assign({ success: true }, batch.historyBackfillStatus()));
  } catch (err) {
    res.status(500).json({ success: false, message: '读取补全状态失败：' + err.message });
  }
});

app.post('/api/batch/history/backfill', requireLabourAccess, async (req, res) => {
  const action = String((req.body && req.body.action) || req.query.action || 'start').toLowerCase();
  try {
    if (action === 'stop') {
      return res.json(Object.assign({ success: true }, batch.stopHistoryBackfill()));
    }
    if (action === 'once') {
      const r = await batch.backfillOnce();
      return res.json(Object.assign({ success: r.ok !== false }, r, { status: batch.historyBackfillStatus() }));
    }
    res.json(Object.assign({ success: true }, batch.startHistoryBackfill({ immediate: true })));
  } catch (err) {
    res.status(500).json({ success: false, message: '补全失败：' + err.message });
  }
});

app.get('/api/batch/history', requireLabourAccess, (req, res) => {
  try {
    const result = batch.queryHistory({
      page: req.query.page,
      pageSize: req.query.pageSize,
      picker: req.query.picker,
      packer: req.query.packer,
      orderNo: req.query.orderNo,
      tunnel: req.query.tunnel,
      container: req.query.container,
      merge: req.query.merge,
      day: req.query.day,
      nos: String(req.query.nos || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 500)
    });
    res.json({
      success: true,
      items: result.items,
      total: result.total != null ? result.total : result.items.length,
      page: result.page,
      pageSize: result.pageSize,
      pages: result.pages,
      day: result.day,
      days: result.days
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取历史批次失败：' + err.message });
  }
});

// ====== 劳动能力分组（姓名组 / 能力组 / 快速切换规则） ======
// 功能开关：关闭后禁止调用劳动能力相关接口
app.use('/api/labour', (req, res, next) => {
  if (!getFeatureFlags().labourQuery) {
    return res.status(403).json({ success: false, message: '劳动能力功能已关闭' });
  }
  next();
});
const LABOUR_GROUP_TYPES = ['name', 'cap', 'switch'];
const LABOUR_GROUP_DEFAULTS = {
  cap: [
    { name: '拣货组', data: { codes: ['pick_back', 'pick_front', 'pick_and_pack', 'pick_and_sort_and_pack', 'package_pick_and_sow', 'stock_up_pick'] } },
    { name: '补货组', data: { codes: ['replenish_back_to_front', 'replenish_back_to_back', 'replenish_front_to_back', 'fifo_front_to_back', 'fifo_back_to_back'] } },
    { name: '上架收货组', data: { codes: ['putaway_task_count', 'receive_task_count', 'onshelf', 'take_delivery'] } },
    { name: '盘点巡检组', data: { codes: ['loop_inventory_event', 'cycle_count', 'expiry_inspection', 'urgent_expiry_inspection', 'validity_inspct_event', 'cycle_expiry_counting', 'inventory_spot_check', 'high_risk_count'] } },
    { name: '品质处置组', data: { codes: ['destroy', 'off_shelf', 'adjust', 'nissin_expiry', 'transfer_expiry', 'discount_expiry'] } },
    { name: '移库组', data: { codes: ['shift_inventory', 'mt_move_location_event', 'gold_cabinet_move'] } }
  ],
  switch: [
    { name: '后场模式', data: { off: ['pick_front'], on: ['pick_back', 'pick_and_pack'] } },
    { name: '前场模式', data: { off: ['pick_back', 'pick_and_pack'], on: ['pick_front'] } }
  ]
};

const labourGroupListStmt = db.prepare('SELECT id, type, name, data, sort, created_at, updated_at FROM labour_groups ORDER BY type, sort, id');
const labourGroupFindStmt = db.prepare('SELECT * FROM labour_groups WHERE id = ?');
const labourGroupNameTakenStmt = db.prepare('SELECT id FROM labour_groups WHERE type = ? AND name = ? AND id != ?');
const labourGroupInsertStmt = db.prepare('INSERT INTO labour_groups (type, name, data, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
const labourGroupUpdateStmt = db.prepare('UPDATE labour_groups SET name = ?, data = ?, updated_at = ? WHERE id = ?');
const labourGroupDeleteStmt = db.prepare('DELETE FROM labour_groups WHERE id = ?');
const labourGroupMaxSortStmt = db.prepare('SELECT COALESCE(MAX(sort), 0) AS m FROM labour_groups WHERE type = ?');
const labourGroupSortStmt = db.prepare('UPDATE labour_groups SET sort = ?, updated_at = ? WHERE id = ? AND type = ?');

function normalizeLabourGroupData(type, data) {
  const src = data && typeof data === 'object' ? data : {};
  const unique = arr => Array.from(new Set((Array.isArray(arr) ? arr : [])
    .map(v => String(v == null ? '' : v).trim())
    .filter(Boolean)));
  const normalizeSubs = (subs, parents) => {
    const out = {};
    if (!subs || typeof subs !== 'object' || Array.isArray(subs)) return out;
    parents.forEach(parent => {
      const arr = unique(subs[parent]);
      if (arr.length) out[parent] = arr;
    });
    return out;
  };
  const normalizeLevels = (levels) => {
    const out = {};
    if (!levels || typeof levels !== 'object' || Array.isArray(levels)) return out;
    Object.keys(levels).forEach(code => {
      const item = levels[code];
      if (!item || typeof item !== 'object') return;
      const value = String(item.value == null ? '' : item.value).trim();
      if (!value) return;
      out[String(code)] = {
        value: value,
        name: String(item.name == null ? value : item.name).trim() || value
      };
    });
    return out;
  };
  if (type === 'name') {
    return {
      names: unique(src.names).slice(0, 30),
      members: (Array.isArray(src.members) ? src.members : []).map(m => ({
        name: String((m && m.name) || '').trim(),
        workNo: String((m && m.workNo) || '').trim(),
        laborId: String((m && m.laborId) || '').trim()
      })).filter(m => m.name).slice(0, 60)
    };
  }
  if (type === 'cap') {
    const codes = unique(src.codes);
    return { codes: codes, subs: normalizeSubs(src.subs, codes), levels: normalizeLevels(src.levels) };
  }
  const on = unique(src.on);
  const off = unique(src.off);
  return {
    on: on,
    off: off,
    onSubs: normalizeSubs(src.onSubs, on),
    offSubs: normalizeSubs(src.offSubs, off),
    levels: normalizeLevels(src.levels)
  };
}

function parseLabourGroup(row) {
  let data = {};
  try { data = JSON.parse(row.data || '{}'); } catch (e) { data = {}; }
  return {
    id: row.id,
    type: row.type,
    name: row.name,
    data: data,
    sort: row.sort,
    updatedAt: row.updated_at
  };
}

function ensureLabourGroupDefaults() {
  // 仅在整张表为空时初始化，避免用户删空某一类分组后被重新生成
  if (labourGroupListStmt.all().length > 0) return;
  Object.keys(LABOUR_GROUP_DEFAULTS).forEach(type => {
    const now = Date.now();
    LABOUR_GROUP_DEFAULTS[type].forEach((item, idx) => {
      labourGroupInsertStmt.run(type, item.name, JSON.stringify(item.data), idx + 1, now, now);
    });
    console.log(`[labour] 已初始化默认${type === 'cap' ? '能力组' : '快速切换规则'} ${LABOUR_GROUP_DEFAULTS[type].length} 条`);
  });
}
ensureLabourGroupDefaults();

function validateLabourGroup(type, name, data) {
  if (!LABOUR_GROUP_TYPES.includes(type)) return '分组类型不正确';
  if (!name) return '请输入分组名称';
  if (name.length > 40) return '分组名称最长 40 个字符';
  if (type === 'name' && !data.names.length) return '请至少填写一个姓名';
  if (type === 'cap' && !data.codes.length) return '请至少选择一个能力';
  if (type === 'switch' && !data.on.length && !data.off.length) return '请至少选择一个能力';
  return '';
}

// 分组列表
app.get('/api/labour/groups', requireLabourAccess, (req, res) => {
  ensureLabourGroupDefaults();
  res.json({ success: true, items: labourGroupListStmt.all().map(parseLabourGroup) });
});

// 新增分组
app.post('/api/labour/groups', requireLabourAccess, (req, res) => {
  const body = req.body || {};
  const type = String(body.type || '').trim();
  const name = String(body.name || '').trim();
  const data = normalizeLabourGroupData(type, body.data);
  const error = validateLabourGroup(type, name, data);
  if (error) return res.status(400).json({ success: false, message: error });
  if (labourGroupNameTakenStmt.get(type, name, -1)) {
    return res.status(409).json({ success: false, message: '已存在同名分组' });
  }
  const now = Date.now();
  const sort = labourGroupMaxSortStmt.get(type).m + 1;
  const info = labourGroupInsertStmt.run(type, name, JSON.stringify(data), sort, now, now);
  res.json({ success: true, item: parseLabourGroup(labourGroupFindStmt.get(info.lastInsertRowid)) });
});

// 修改分组
app.put('/api/labour/groups/:id', requireLabourAccess, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = Number.isFinite(id) ? labourGroupFindStmt.get(id) : null;
  if (!row) return res.status(404).json({ success: false, message: '分组不存在' });
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const data = normalizeLabourGroupData(row.type, body.data);
  const error = validateLabourGroup(row.type, name, data);
  if (error) return res.status(400).json({ success: false, message: error });
  if (labourGroupNameTakenStmt.get(row.type, name, id)) {
    return res.status(409).json({ success: false, message: '已存在同名分组' });
  }
  labourGroupUpdateStmt.run(name, JSON.stringify(data), Date.now(), id);
  res.json({ success: true, item: parseLabourGroup(labourGroupFindStmt.get(id)) });
});

// 调整分组顺序（目前用于快速切换选项排序）
app.post('/api/labour/groups/reorder', requireLabourAccess, (req, res) => {
  const body = req.body || {};
  const type = String(body.type || '').trim();
  if (!LABOUR_GROUP_TYPES.includes(type)) {
    return res.status(400).json({ success: false, message: '分组类型不正确' });
  }
  const ids = (Array.isArray(body.ids) ? body.ids : [])
    .map(v => parseInt(v, 10))
    .filter(v => Number.isFinite(v));
  if (!ids.length) return res.status(400).json({ success: false, message: '缺少排序列表' });
  const now = Date.now();
  const tx = db.transaction(list => {
    list.forEach((id, idx) => labourGroupSortStmt.run(idx + 1, now, id, type));
  });
  tx(ids);
  res.json({ success: true });
});

// 删除分组
app.delete('/api/labour/groups/:id', requireLabourAccess, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const row = Number.isFinite(id) ? labourGroupFindStmt.get(id) : null;
  if (!row) return res.status(404).json({ success: false, message: '分组不存在' });
  labourGroupDeleteStmt.run(id);
  res.json({ success: true });
});

// ====== 劳动能力查询 / 修改（atp-middleware，需本机授权或管理员会话） ======
// 查询人员及能力：GET /api/labour/query?name=&pageNo=&pageSize=
app.get('/api/labour/query', requireLabourAccess, async (req, res) => {
  const name = String(req.query.name || '').trim();
  if (!name) return res.status(400).json({ success: false, message: '请输入姓名' });
  if (umsRateLimited(req, res, 'labour-query')) return;

  const result = await labour.queryLabours({
    nameLike: name,
    pageNo: req.query.pageNo,
    pageSize: req.query.pageSize,
    includeInactive: req.query.includeInactive === '1'
  });
  if (!result.ok) return res.json({ success: false, message: result.message || '查询失败' });
  res.json({ success: true, page: result.page, hiddenInactive: result.hiddenInactive || 0, items: result.items });
});

// 姓名联想（UMS 用户中心，仅用于输入提示）：GET /api/labour/fuzzy-users?name=
// 不做 5 秒限流（输入过程中会连续请求），依赖服务端 3 分钟缓存 + 前端防抖
app.get('/api/labour/fuzzy-users', requireLabourAccess, async (req, res) => {
  const name = String(req.query.name || '').trim();
  if (!name) return res.json({ success: true, items: [] });

  const result = await labour.queryUsersByName(name);
  if (!result.ok) return res.json({ success: false, message: result.message || '查询失败' });
  res.json({ success: true, items: result.items });
});

// 姓名组批量查询：POST /api/labour/group-query {names:[...]}
app.post('/api/labour/group-query', requireLabourAccess, async (req, res) => {
  const names = (req.body && Array.isArray(req.body.names)) ? req.body.names : [];
  if (!names.length) return res.status(400).json({ success: false, message: '缺少姓名' });
  if (umsRateLimited(req, res, 'labour-group')) return;

  const result = await labour.queryByNames(names, req.body && req.body.includeInactive === true);
  if (!result.ok) return res.json({ success: false, message: result.message || '查询失败' });
  res.json({ success: true, items: result.items, missing: result.missing, errors: result.errors });
});

// 一级能力配置（仅 canConfig=true，服务端当天缓存：每天首次请求时获取）
// 配置类加载不限流：已按天缓存，页面初始化会并发预取，本系统不再拦截
app.get('/api/labour/configs', requireLabourAccess, async (req, res) => {
  const result = await labour.getAllConfigs(req.query.refresh === '1');
  if (!result.ok) return res.json({ success: false, message: result.message || '获取能力配置失败' });
  res.json({ success: true, items: result.items, cached: !!result.cached });
});

// 批量查询子能力：POST /api/labour/sub-capacities {codes:[...]}
app.post('/api/labour/sub-capacities', requireLabourAccess, async (req, res) => {
  const codes = (req.body && Array.isArray(req.body.codes)) ? req.body.codes : [];
  if (!codes.length) return res.status(400).json({ success: false, message: '缺少父能力编码' });

  const result = await labour.getSubCapacities(codes);
  if (!result.ok) return res.json({ success: false, message: result.message || '获取子能力失败' });
  res.json({ success: true, map: result.map });
});

// 等级能力配置：GET /api/labour/level-configs（配置类加载不限流，当天缓存）
app.get('/api/labour/level-configs', requireLabourAccess, async (req, res) => {
  const result = await labour.getAllLevelConfigs(req.query.refresh === '1');
  if (!result.ok) return res.json({ success: false, message: result.message || '获取等级能力配置失败' });
  res.json({ success: true, items: result.items, cached: !!result.cached });
});

// 保存等级能力：POST /api/labour/level-capacity/:laborId
// body: { levelCapacities:[{code,value:{name,value}}], name?, workNo?, capacityCount?, beforeLevelCapacities?[] }
app.post('/api/labour/level-capacity/:laborId', requireLabourAccess, async (req, res) => {
  const laborId = String(req.params.laborId || '').trim();
  const list = req.body && Array.isArray(req.body.levelCapacities) ? req.body.levelCapacities : null;
  if (!laborId) return res.status(400).json({ success: false, message: '缺少 laborId' });
  if (!list || !list.length) return res.status(400).json({ success: false, message: '等级能力数据格式错误' });
  // 单人保存与批量应用使用不同分桶：批量（?batch=1）逐人请求，不受单人 3 秒限流影响
  const isBatchSave = req.query.batch === '1';
  if (isBatchSave
    ? umsRateLimited(req, res, 'labour-level-save-batch', BATCH_RATE_WINDOW_MS)
    : umsRateLimited(req, res, 'labour-level-save', SINGLE_SAVE_WINDOW_MS)) return;

  // 上游要求 name 为配置标题（如「边拣边播组包上限」），从配置里补齐
  const configs = await labour.getAllLevelConfigs();
  const nameMap = {};
  if (configs.ok) configs.items.forEach(it => { nameMap[it.code] = it.name; });

  const items = list.map(it => {
    const code = String(it && it.code || '').trim();
    const value = (it && it.value) || {};
    const raw = value.value;
    return {
      code: code,
      name: String((it && it.name) || nameMap[code] || ''),
      value: { name: String(value.name || raw || ''), value: raw == null ? '' : String(raw) }
    };
  }).filter(it => it.code && it.value.value !== '');
  if (!items.length) return res.status(400).json({ success: false, message: '等级能力数据格式错误' });

  const result = await labour.saveLevelCapacities(laborId, items);
  if (!result.ok || !result.saved) {
    return res.json({ success: false, message: result.message || '保存等级能力失败' });
  }

  const personName = req.body ? String(req.body.name || '').trim() : '';
  const personWorkNo = req.body ? String(req.body.workNo || '').trim() : '';
  const capacityCount = Number(req.body && req.body.capacityCount) || 0;
  const before = req.body && Array.isArray(req.body.beforeLevelCapacities) ? req.body.beforeLevelCapacities : null;
  const levelChanges = diffLevelCapacities(before, items, nameMap);
  recordLabourLog(req, {
    laborId: laborId,
    personName: personName,
    workNo: personWorkNo,
    beforeCount: capacityCount,
    afterCount: capacityCount,
    levelChanges: levelChanges,
    operator: labourOperator(req)
  });
  logAction(req, 'save_labour_level_capacities', 'labour', {
    laborId: laborId,
    name: personName,
    count: items.length,
    changes: levelChanges,
    operator: labourOperator(req)
  });
  res.json({ success: true, count: items.length });
});

// 按上游 saveCapacities 的字段格式整理（label/value → name/code 由前端完成）
function normalizeCapacityList(list) {
  return (Array.isArray(list) ? list : []).map(c => {
    const code = String(c && c.code || '').trim();
    if (!code) return null;
    return {
      name: String(c.name || code),
      code: code,
      source: c.source == null ? null : c.source,
      prodType: c.prodType == null ? null : c.prodType,
      allowSubCap: c.allowSubCap ? 1 : 0,
      groupCode: c.groupCode == null ? null : c.groupCode,
      taskType: String(c.taskType || code),
      remark: String(c.remark || c.name || ''),
      subCapacities: (Array.isArray(c.subCapacities) ? c.subCapacities : []).map(s => ({
        name: String(s.name || s.code || ''),
        code: String(s.code || ''),
        extras: s.extras || null,
        isBackAreaInExtras: s.isBackAreaInExtras,
        isStrategyAreaInExtras: s.isStrategyAreaInExtras,
        umsPartitionId: s.umsPartitionId == null ? null : s.umsPartitionId,
        disabled: false
      })).filter(s => s.code)
    };
  }).filter(Boolean);
}

// 对比保存前后的能力，得到增删明细（before 缺失时返回 null，不臆造差异）
function diffCapacities(beforeList, afterList) {
  if (!Array.isArray(beforeList)) return null;
  const indexList = list => {
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach(c => {
      const code = String(c && c.code || '').trim();
      if (!code) return;
      const subs = new Map();
      (Array.isArray(c.subCapacities) ? c.subCapacities : []).forEach(s => {
        const subCode = String(s && s.code || '').trim();
        if (subCode) subs.set(subCode, String(s.name || subCode));
      });
      map.set(code, { name: String(c.name || code), subs: subs });
    });
    return map;
  };
  const before = indexList(beforeList);
  const after = indexList(afterList);
  const added = [];
  const removed = [];
  const addedSubs = [];
  const removedSubs = [];

  after.forEach((item, code) => {
    const prev = before.get(code);
    if (!prev) {
      added.push(item.name + '(' + code + ')');
      return;
    }
    item.subs.forEach((subName, subCode) => {
      if (!prev.subs.has(subCode)) addedSubs.push(item.name + '(' + code + ')/' + subName + '(' + subCode + ')');
    });
    prev.subs.forEach((subName, subCode) => {
      if (!item.subs.has(subCode)) removedSubs.push(prev.name + '(' + code + ')/' + subName + '(' + subCode + ')');
    });
  });
  before.forEach((item, code) => {
    if (!after.has(code)) removed.push(item.name + '(' + code + ')');
  });
  return { added, removed, addedSubs, removedSubs };
}

// 对比等级能力（如「边拣边播组包上限」）的取值变化，返回可读文案数组
function diffLevelCapacities(beforeList, afterList, nameMap) {
  if (!Array.isArray(beforeList)) return [];
  const toMap = list => {
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach(it => {
      const code = String(it && it.code || '').trim();
      if (!code) return;
      const value = it.value || {};
      map.set(code, {
        label: String(value.name || value.value || ''),
        value: value.value == null ? '' : String(value.value)
      });
    });
    return map;
  };
  const before = toMap(beforeList);
  const after = toMap(afterList);
  const changes = [];
  after.forEach((item, code) => {
    const prev = before.get(code);
    if (prev && prev.value === item.value) return;
    const title = (nameMap && nameMap[code]) || code;
    changes.push(title + ': ' + (prev && prev.label ? prev.label : '未设置') + ' → ' + (item.label || item.value));
  });
  return changes;
}

// 操作人标识：授权设备记录识别码与备注，管理员令牌记为 admin
function labourOperator(req) {
  const device = req.deviceAuth;
  if (!device) return 'admin';
  return '#' + device.code + (device.remark ? ' ' + device.remark : '');
}

// 保存某人能力：POST /api/labour/capacity/:laborId {capacities:[...], name?, before?}
app.post('/api/labour/capacity/:laborId', requireLabourAccess, async (req, res) => {
  const laborId = String(req.params.laborId || '').trim();
  const list = req.body && Array.isArray(req.body.capacities) ? req.body.capacities : null;
  if (!laborId) return res.status(400).json({ success: false, message: '缺少 laborId' });
  if (!list) return res.status(400).json({ success: false, message: '能力数据格式错误' });
  if (umsRateLimited(req, res, 'labour-save', SINGLE_SAVE_WINDOW_MS)) return;

  const capacities = normalizeCapacityList(list);
  const beforeList = req.body && Array.isArray(req.body.before) ? normalizeCapacityList(req.body.before) : null;
  const personName = req.body ? String(req.body.name || '').trim() : '';
  const result = await labour.saveCapacities(laborId, capacities);
  if (!result.ok || !result.saved) {
    return res.json({ success: false, message: result.message || '保存能力失败' });
  }
  const diff = diffCapacities(beforeList, capacities);
  const personWorkNo = req.body ? String(req.body.workNo || '').trim() : '';
  recordLabourLog(req, {
    laborId: laborId,
    personName: personName,
    workNo: personWorkNo,
    beforeCount: beforeList ? beforeList.length : 0,
    afterCount: capacities.length,
    added: diff ? diff.added : [],
    removed: diff ? diff.removed : [],
    addedSubs: diff ? diff.addedSubs : [],
    removedSubs: diff ? diff.removedSubs : [],
    operator: labourOperator(req)
  });
  logAction(req, 'save_labour_capacities', 'labour', Object.assign({
    laborId: laborId,
    name: personName,
    beforeCount: beforeList ? beforeList.length : undefined,
    afterCount: capacities.length,
    operator: labourOperator(req)
  }, diff || {}));
  res.json({ success: true, count: capacities.length });
});

// 批量保存（姓名组快速切换）：POST /api/labour/capacity-batch {items:[{laborId,capacities}]}
app.post('/api/labour/capacity-batch', requireLabourAccess, async (req, res) => {
  const items = (req.body && Array.isArray(req.body.items)) ? req.body.items : [];
  if (!items.length) return res.status(400).json({ success: false, message: '缺少要保存的人员' });
  if (items.length > 30) return res.status(400).json({ success: false, message: '一次最多保存 30 人' });
  // 批量保存使用独立分桶（与单人 labour-save 分开），窗口更短以适配逐人请求节奏
  if (umsRateLimited(req, res, 'labour-save-batch', BATCH_RATE_WINDOW_MS)) return;

  const results = [];
  const changes = [];
  const batchId = 'B' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  for (let i = 0; i < items.length; i++) {
    const item = items[i] || {};
    const laborId = String(item.laborId || '').trim();
    const capacities = normalizeCapacityList(item.capacities);
    const beforeList = Array.isArray(item.before) ? normalizeCapacityList(item.before) : null;
    const personName = String(item.name || '').trim();
    if (!laborId) {
      results.push({ laborId: '', success: false, message: '缺少 laborId' });
      continue;
    }
    const result = await labour.saveCapacities(laborId, capacities);
    const saved = !!(result.ok && result.saved);
    results.push({
      laborId: laborId,
      success: saved,
      count: capacities.length,
      message: result.message || ''
    });
    if (saved) {
      const diff = diffCapacities(beforeList, capacities) || {};
      changes.push(Object.assign({
        laborId: laborId,
        name: personName,
        workNo: String(item.workNo || '').trim(),
        beforeCount: beforeList ? beforeList.length : undefined,
        afterCount: capacities.length
      }, diff));
      recordLabourLog(req, {
        laborId: laborId,
        personName: personName,
        workNo: String(item.workNo || '').trim(),
        batchId: batchId,
        beforeCount: beforeList ? beforeList.length : 0,
        afterCount: capacities.length,
        added: diff.added || [],
        removed: diff.removed || [],
        addedSubs: diff.addedSubs || [],
        removedSubs: diff.removedSubs || [],
        operator: labourOperator(req)
      });
    }
    if (i < items.length - 1) {
      // 每人之间随机等待 800–1600ms，模拟人工操作节奏，降低上游限流风险
      const delay = 800 + Math.floor(Math.random() * 801);
      await new Promise(r => setTimeout(r, delay));
    }
  }
  const okCount = results.filter(r => r.success).length;
  logAction(req, 'save_labour_capacities_batch', 'labour', {
    count: results.length,
    ok: okCount,
    operator: labourOperator(req),
    changes: changes
  });
  res.json({ success: true, ok: okCount, total: results.length, results: results });
});

// UMS 补录记录（鉴权）：分页 + 关键词搜索
app.get('/api/products/ums-records', requireAdmin, (req, res) => {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(req.query.pageSize) || 50));
  const keyword = String(req.query.keyword || '').trim();
  const offset = (page - 1) * pageSize;

  try {
    let total, data;
    if (keyword) {
      const kw = '%' + keyword.replace(/[\\%_]/g, c => '\\' + c) + '%';
      total = dbCntUmsRecordsKw.get({ kw }).c;
      data = dbSelUmsRecords.all({ kw, limit: pageSize, offset });
    } else {
      total = dbCntUmsRecords.get().c;
      data = dbSelUmsRecordsAll.all({ limit: pageSize, offset });
    }
    res.json({
      success: true,
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      keyword,
      data
    });
  } catch (err) {
    res.status(500).json({ success: false, message: '读取补录记录失败：' + err.message });
  }
});

const productsSRouter = express.Router();
registerRoutes(productsSRouter, productsSStore, 'products-s');
app.use('/api/products-s', productsSRouter);

app.use('/libs', express.static(path.join(FRONTEND_DIR, 'libs'), {
  maxAge: '30d',
  etag: true,
  lastModified: true
}));
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    const frontendPath = path.join(FRONTEND_DIR, req.path);
    const filePath = fs.existsSync(frontendPath) ? frontendPath : path.join(__dirname, req.path);
    if (fs.existsSync(filePath)) {
      let content = fs.readFileSync(filePath, 'utf-8');
      content = content.replace(/@@VERSION@@/g, appVersion);
      res.setHeader('Content-Type', 'text/html');
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.send(content);
      return;
    }
  }
  next();
});

// 版本化静态资源长缓存：形如 app.js?t=<12位版本哈希> / style.css?t=<12位版本哈希> 的请求
// 命中浏览器缓存后不再回源校验，避免旧版本 URL 被重新校验后拿到新文件（即“没点更新也更新”）。
// 注意：express.static 仅在响应未设置 Cache-Control 时才写默认值，故此处先设置即可生效。
app.use((req, res, next) => {
  if (/\.(?:js|css)$/i.test(req.path) && /[?&](?:t|v)=[0-9a-f]{12}(?:&|$)/i.test(req.originalUrl)) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  next();
});

app.use(express.static(__dirname, {
  maxAge: '0',
  etag: true,
  lastModified: true
}));

// 前端静态资源同源托管：本地开发直接访问 http://localhost:PORT/tm.html
// （生产环境前端通常由独立域名/静态服务器承载，本目录不存在时该挂载自动失效）
app.use(express.static(FRONTEND_DIR, {
  maxAge: '0',
  etag: true,
  lastModified: true
}));

app.listen(PORT, '0.0.0.0', () => {
  console.log(`服务已启动: http://localhost:${PORT}`);
  console.log(`管理口令: ${hasAdminPassword() ? '已配置' : '未配置（写操作将返回 503）'}${SCRYPT_META ? '（scrypt 哈希）' : (ADMIN_PASSWORD ? '（明文）' : '')}`);
  console.log(`CORS 跨域: ${ALLOWED_ORIGIN_LIST.length > 0 ? '已允许 ' + ALLOWED_ORIGIN_LIST.join(', ') : '未配置（默认拒绝跨域，仅允许同源）'}`);
  console.log(`登录限流: ${LOGIN_MAX_FAILS} 次失败后锁定 ${LOGIN_LOCK_MS / 1000} 秒`);
  console.log(`会话有效期: ${SESSION_TTL} 秒`);
  console.log(`快照保留: 最近 ${SNAPSHOT_RETENTION} 条/数据集（单条增删改节流 ${(parseInt(process.env.SNAPSHOT_THROTTLE_SECONDS) || 300)} 秒）`);
  console.log('');
  console.log('========== API 文档 ==========');
  console.log('');
  console.log('【基础接口】');
  console.log(`  GET     /api/health           - 健康检查（返回商品数量）`);
  console.log(`  GET     /api/version          - 服务版本号（基于文件内容哈希）`);
  console.log(`  GET     /api/announcement     - 获取当前公告（公开，无公告返回 null）`);
  console.log(`  POST    /api/announcement     - 发布/更新/关闭公告 {title,content,mode,enabled,images[]}（鉴权）`);
  console.log(`  POST    /api/announcement/upload - 公告图片上传 {image:dataURL}，返回图片URL（鉴权）`);
  console.log('');
  console.log('【认证接口】');
  console.log(`  POST    /api/auth/login       - 管理员登录（密码换 Token）`);
  console.log(`  POST    /api/auth/logout      - 管理员登出`);
  console.log(`  GET     /api/auth/session     - 查询会话状态`);
  console.log(`  POST    /api/auth/verify      - 口令校验（兼容旧版）`);
  console.log(`  鉴权头: X-Admin-Token（推荐）或 X-Admin-Password（兼容）`);
  console.log('');
  console.log('【功能开关】');
  console.log(`  GET     /api/features         - 获取功能开关（公开，{stockQuery,replenishQuery,moveQuery,flowQuery,labourQuery}）`);
  console.log(`  PUT     /api/features         - 设置功能开关 {stockQuery,replenishQuery,moveQuery,flowQuery,labourQuery}（鉴权）`);
  console.log('');
  console.log('【本机授权（补货 / 移库 / 流水查询）】');
  console.log(`  POST    /api/device-auth/claim    - 申请/获取本机四位识别码（公开，{deviceId}）`);
  console.log(`  GET     /api/device-auth/status   - 查询本机授权状态（公开，?deviceId=）`);
  console.log(`  GET     /api/device-auth/list     - 授权列表（鉴权）`);
  console.log(`  POST    /api/device-auth/authorize - 授权/取消授权/保存备注（鉴权，{code,remark,authorized}）`);
  console.log('');
  console.log('【统计接口】');
  console.log(`  GET     /api/stats            - 获取全部统计数据`);
  console.log(`  POST    /api/stats/pageview   - 页面访问上报`);
  console.log(`  POST    /api/stats/visitor    - 访客上报（设备指纹）`);
  console.log(`  POST    /api/stats/barcode    - 条码生成上报`);
  console.log(`  GET     /api/stats/barcode-records - 条码生成记录（鉴权，分页，?type=standard|weight|time|zcode 可按类型筛选）`);
  console.log(`  GET     /api/stats/query-records - 库存/补货/移库/流水查询明细（鉴权，分页，?type=stock|replenish|move|flow&keyword=）`);
  console.log(`  POST    /api/stats/reset      - 重置统计数据（鉴权）`);
  console.log('');
  console.log('【日志接口】');
  console.log(`  GET     /api/logs             - 查询日志（鉴权，?type=&date=&page=&pageSize=&keyword=）`);
  console.log(`  GET     /api/logs/dates       - 获取可用日志日期列表（鉴权，?type=）`);
  console.log(`  日志类型: access(访问) | action(操作) | error(错误)`);
  console.log('');
  console.log('【商品数据接口 - 普通商品 (/api/products)】');
  console.log(`  GET    /api/products              - 商品元信息（默认）；传 ?all=1 获取全量商品数据`);
  console.log(`  GET    /api/products/count        - 获取商品数量`);
  console.log(`  GET    /api/products/barcode/:bc  - 按条码查询`);
  console.log(`  GET    /api/products/code/:code   - 按编码查询`);
  console.log(`  GET    /api/products/search       - 按名称搜索（?keyword=&limit=）`);
  console.log(`  GET    /api/products/search-barcode - 按条码/编码搜索（?keyword=&limit=）`);
  console.log(`  GET    /api/products/query        - 综合查询（条码/编码，?input=）`);
  console.log(`  GET    /api/products/list         - 分页搜索列表（?page=&pageSize=&keyword=&sort=）`);
  console.log(`  GET    /api/products/export       - 导出 JSON 文件`);
  console.log(`  POST   /api/products/reload       - 从文件重新加载数据`);
  console.log(`  POST   /api/products/ums-fetch    - 本地查不到时从盒马 UMS 拉取并入库 {input}（公开，纯数字）`);
  console.log(`  GET    /api/products/ums-search   - 盒马 UMS 文本检索，返回候选列表（公开，?keyword=&limit=）`);
  console.log(`  GET    /api/products/ums-stock    - 盒马 UMS 库存查询（公开，?input=）`);
  console.log(`  GET    /api/products/ums-replenish - 盒马补货查询（公开，?input=&from=&to=&status=）`);
  console.log(`  GET    /api/products/ums-move-records - 盒马移库查询（公开，?input=&from=&to=&fromLoc=&toLoc=&pageNo=&pageSize=）`);
  console.log(`  GET    /api/products/ums-flow-records - 盒马流水查询（公开，?input=&from=&to=&cabinet=&actionType=&orderType=&planOrderType=&pageNo=&pageSize=）`);
  console.log(`  GET    /api/labour/query         - 劳动能力查询（需本机授权，?name=&pageNo=&pageSize=&includeInactive=1）`);
  console.log(`  GET    /api/labour/groups        - 分组列表（需本机授权，姓名组/能力组/快速切换）`);
  console.log(`  POST   /api/labour/groups        - 新增分组（需本机授权，{type,name,data}）`);
  console.log(`  PUT    /api/labour/groups/:id    - 修改分组（需本机授权，{name,data}）`);
  console.log(`  POST   /api/labour/groups/reorder - 分组排序（需本机授权，{type,ids[]}）`);
  console.log(`  DELETE /api/labour/groups/:id    - 删除分组（需本机授权）`);
  console.log(`  POST   /api/labour/group-query   - 姓名组批量查询（需本机授权，{names[],includeInactive}，最多 30 人）`);
  console.log(`  GET    /api/labour/fuzzy-users   - 姓名搜索（需本机授权，?name=，UMS queryByFuzzyText）`);
  console.log(`  GET    /api/labour/configs       - 一级能力配置（需本机授权，当天缓存，不限流）`);
  console.log(`  POST   /api/labour/sub-capacities - 批量查询子能力（需本机授权，{codes[]}，当天缓存，不限流）`);
  console.log(`  GET    /api/labour/level-configs - 等级能力配置（需本机授权，如「边拣边播组包上限」可选值，当天缓存，不限流）`);
  console.log(`  POST   /api/labour/level-capacity/:laborId - 保存等级能力（需本机授权，{levelCapacities:[{code,value:{name,value}}]}）`);
  console.log(`  POST   /api/labour/capacity/:laborId - 保存劳动能力（需本机授权，{capacities[]}）`);
  console.log(`  POST   /api/labour/capacity-batch - 批量保存劳动能力（需本机授权，{items:[{laborId,capacities}]}，最多 30 人）`);
  console.log(`  GET    /api/labour/logs         - 劳动能力修改记录（鉴权，?page=&pageSize=&keyword=&laborId=）`);
  console.log(`  GET    /api/batch/orders        - 批次单状态监控（需本机授权，?refresh=1，服务端缓存 15 秒）`);
  console.log(`  GET    /api/batch/pick-status   - 拣货状态监控统计（需本机授权，?refresh=1，缓存 10 秒）`);
  console.log(`  GET    /api/batch/orders/:batchOrderNo - 批次拣货单 / SKU 明细（需本机授权，?refresh=1）`);
  console.log(`  GET    /api/batch/poll/status   - 批次定时拉取状态（鉴权）`);
  console.log(`  POST   /api/batch/poll/resume   - 手动恢复批次单获取（鉴权）`);
  console.log(`  GET    /api/products/ums-records  - UMS 补录记录（鉴权，?page=&pageSize=&keyword=）`);
  console.log(`  POST   /api/products              - 新增单条（鉴权）`);
  console.log(`  PUT    /api/products/:barcode     - 更新单条（鉴权）`);
  console.log(`  DELETE /api/products/:barcode     - 删除单条（鉴权）`);
  console.log(`  POST   /api/products/import       - 导入数据 {data, mode:full|incremental}（鉴权）`);
  console.log(`  GET    /api/products/blacklist    - 导入黑名单列表（鉴权）`);
  console.log(`  POST   /api/products/blacklist    - 加入黑名单 {keys, note}（鉴权）`);
  console.log(`  DELETE /api/products/blacklist/:key - 移出黑名单（鉴权）`);
  console.log(`  GET    /api/products/snapshots    - 快照列表（鉴权）`);
  console.log(`  POST   /api/products/snapshots/:file/restore - 从快照恢复（鉴权）`);
  console.log(`  GET    /api/products/snapshots/:file/diff    - 快照差异对比（鉴权）`);
  console.log('');
  console.log('【商品数据接口 - 散称商品 (/api/products-s)】');
  console.log(`  接口结构同上，路径前缀为 /api/products-s`);
  console.log('');
  console.log('【数据存储说明】');
  console.log(`  data.db              - SQLite 数据库（商品/黑名单/条码生成记录/公告，WAL 模式）`);
  console.log(`  history.db           - 批次历史独立库（默认保留 3 天，HISTORY_DB_FILE / HISTORY_KEEP_DAYS 可调）`);
  console.log(`  stats.json           - 使用量统计数据（仍为 JSON）`);
  console.log(`  products*.json / *-blacklist.json / announcement.json / barcode-records.json`);
  console.log(`                         首次启动的导入源；导入后保留作为回滚备份`);
  console.log(`  snapshots/           - 数据快照目录（受保护，禁止直接访问）`);
  console.log(`  logs/                - 日志目录（按天分文件，access/action/error 三类）`);
  console.log('');
  console.log('【环境变量配置】');
  console.log(`  PORT                 - 服务端口（默认 3000）`);
  console.log(`  ADMIN_PASSWORD       - 管理员口令（明文，建议留空改用哈希）`);
  console.log(`  ADMIN_PASSWORD_HASH  - 管理员口令哈希（优先，格式 scrypt$saltHex$hashHex[$N$r$p]）`);
  console.log(`  ALLOWED_ORIGINS      - 允许的跨域来源，逗号分隔；未配置时默认拒绝所有跨域`);
  console.log(`  LOGIN_MAX_FAILS      - 登录失败最大次数（默认 5）`);
  console.log(`  LOGIN_LOCK_SECONDS   - 触发限流后锁定秒数（默认 300）`);
  console.log(`  SESSION_TTL          - 会话有效期秒数（默认 7200）`);
  console.log(`  SNAPSHOT_RETENTION   - 快照保留条数（默认 20）`);
  console.log(`  SNAPSHOT_THROTTLE_SECONDS - 单条增删改的快照节流秒数（默认 300，导入不受限）`);
  console.log(`  LOG_RETENTION_DAYS   - 日志保留天数（默认 30）`);
  console.log(`  UMS_COOKIE_URL       - 盒马 UMS cookie 接口（默认 api.yjmc.xyz/hpe/api/ums/cookie）`);
  console.log(`  UMS_ITEM_URL         - 盒马 UMS 商品查询接口（默认 fresh-board.hemaos.com/portalSkuInfo/listSkuInfo）`);
  console.log(`  UMS_ITEM_PARAM       - 商品查询接口的关键词参数名（默认 skuName）`);
  console.log(`  UMS_BARCODE_URL      - 条码补全接口（默认 ums.hemaos.com/.../querySearchItemWithCargoOwner.json）`);
  console.log(`  UMS_STOCK_URL        - 库存查询接口（默认 fresh-board.hemaos.com/stockoutOrder/findCurrentStocks）`);
  console.log(`  UMS_STOCK_PARAM      - 库存接口的 sku 参数名（默认 skuCode）`);
  console.log(`  UMS_STOCK_WAREHOUSE  - 库存接口的 warehouseCode（默认 20005）`);
  console.log(`  UMS_STOCK_DEPT       - 强制指定库存接口 deptNo（默认空；空则按商品「部门」映射，未维护→540104 其他部门）`);
  console.log(`  UMS_STOCK_COOKIE     - 库存接口 cookie 明文（优先；fresh-board 与商品接口不是同一套登录态）`);
  console.log(`  UMS_STOCK_COOKIE_URL - 库存 cookie 接口（返回 {cookie,backup}，未配 UMS_STOCK_COOKIE 时使用）`);
  console.log(`  UMS_REPLENISH_URL    - 补货查询接口（默认 shop.hemaos.com/replenish/listPageOfPost）`);
  console.log(`  UMS_REPLENISH_ORIGIN - 补货接口的 Origin/Referer（默认 portalpro.hemaos.com）`);
  console.log(`  UMS_MOVE_URL         - 移库查询接口（默认 soc.hemaos.com/sameDeptMoveRecord/list）`);
  console.log(`  UMS_MOVE_ORIGIN      - 移库接口的 Origin/Referer（默认 soc.hemaos.com）`);
  console.log(`  UMS_FLOW_URL         - 流水查询接口（默认 rest-hm.hemaos.com/bundle/http.json）`);
  console.log(`  UMS_FLOW_ORIGIN      - 流水接口的 Origin/Referer（默认 portalpro.hemaos.com）`);
  console.log(`  UMS_FLOW_WAREHOUSE_ID / UMS_FLOW_WAREHOUSE_NAME / UMS_FLOW_USER_ID / UMS_FLOW_MERCHANT_CODE - 流水查询固定门店参数`);
  console.log(`  BATCH_POLL_INTERVAL_MS - 批次单后端定时拉取间隔毫秒（默认 30000，最小 10000）`);
  console.log(`  BATCH_POLL_DISABLED  - 设为 1 关闭批次单后端定时拉取（历史批次将不再归档）`);
  console.log(`  PICKING_EFFICIENCY_API - 拣货效率系统 API 前缀（如 https://api.yjmc.xyz/hpe/api），批次定时拉取跟随其执行时段；未配置则全天运行`);
  console.log('');
  console.log('【生成 scrypt 哈希的示例】');
  console.log('  node -e "const c=require(\'crypto\');const s=c.randomBytes(16);const h=c.scryptSync(process.argv[1],s,32);console.log(\'scrypt$\'+s.toString(\'hex\')+\'$\'+h.toString(\'hex\'))" 你的口令');
  console.log('================================');
});
