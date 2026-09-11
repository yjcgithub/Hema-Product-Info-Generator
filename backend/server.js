﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

require('dotenv').config({ path: path.join(__dirname, '.env') });

const { logAccess, logAction, logError, readLogs, getLogDates, getLogDateStr, getClientIp, cleanupOldLogs, LOG_RETENTION_DAYS } = require(path.join(__dirname, 'logger'));
const { createAuth } = require(path.join(__dirname, 'auth'));

const app = express();
const PORT = process.env.PORT || 3000;
const ALLOWED_ORIGINS = process.env.ALLOWED_ORIGINS || '';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '030209'; // 明文口令（建议留空，改用 ADMIN_PASSWORD_HASH）
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH || ''; // scrypt$saltHex$hashHex，优先使用
const SNAPSHOT_RETENTION = parseInt(process.env.SNAPSHOT_RETENTION) || 20;
const SESSION_TTL = parseInt(process.env.SESSION_TTL) || 7200; // 会话有效期（秒），默认2小时

// 登录失败限流配置
const LOGIN_MAX_FAILS = parseInt(process.env.LOGIN_MAX_FAILS) || 5;
const LOGIN_LOCK_MS = (parseInt(process.env.LOGIN_LOCK_SECONDS) || 300) * 1000;

const { hasAdminPassword, requireAdmin, loginHandler, logoutHandler, sessionHandler, SCRYPT_META, adminSessions, loginFailTracker, cleanupSessions } = createAuth(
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
    res.header('Access-Control-Allow-Headers', 'Content-Type, X-Admin-Password, X-Admin-Token');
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
  'index.html', 'tm.html',
  'stats.html', 'zcode.html',
  'weight-barcode.html', 'time-barcode.html',
  'data-management.html', 'api-debug.html'
];

const FRONTEND_URL = process.env.FRONTEND_URL || '';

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
  const filePath = path.join(__dirname, file);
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

const MAX_BARCODE_RECORDS = 500;
const RESET_ALL_STATS_ITEMS = ['requests', 'visitors', 'barcode_queries', 'barcode_generation', 'errors', 'data_ops'];

// ====== 条码生成记录（独立文件存储） ======
const BARCODE_RECORDS_FILE = path.join(__dirname, 'barcode-records.json');
const MAX_BARCODE_RECORDS_FILE = 5000; // 独立文件最多保存 5000 条
let barcodeRecordsCount = 0; // 总生成次数（从独立文件统计）
let pendingBarcodeRecords = []; // 待写入文件的新记录缓冲区
let cachedFileRecords = null; // 文件记录内存缓存，避免每次搜索都读磁盘

function loadBarcodeRecords() {
  if (fs.existsSync(BARCODE_RECORDS_FILE)) {
    try {
      const content = fs.readFileSync(BARCODE_RECORDS_FILE, 'utf-8');
      const saved = JSON.parse(content);
      const records = Array.isArray(saved.records) ? saved.records : [];
      barcodeRecordsCount = saved.total || records.length;
      cachedFileRecords = records;
      console.log(`[barcode-records] 已加载 ${records.length} 条记录，总生成 ${barcodeRecordsCount} 次`);
    } catch (err) {
      console.error('[barcode-records] 加载失败:', err.message);
    }
  } else if (fs.existsSync(STATS_FILE)) {
    // 一次性迁移：从 stats.json 中迁移旧版条码记录到独立文件
    try {
      const content = fs.readFileSync(STATS_FILE, 'utf-8');
      const saved = JSON.parse(content);
      const oldRecords = Array.isArray(saved.barcodeRecords) ? saved.barcodeRecords : [];
      if (oldRecords.length > 0) {
        const tmpFile = BARCODE_RECORDS_FILE + '.tmp';
        fs.writeFileSync(tmpFile, JSON.stringify({
          total: oldRecords.length,
          records: oldRecords
        }), 'utf-8');
        fs.renameSync(tmpFile, BARCODE_RECORDS_FILE);
        barcodeRecordsCount = oldRecords.length;
        cachedFileRecords = oldRecords;
        console.log(`[barcode-records] 已从 stats.json 迁移 ${oldRecords.length} 条记录`);
      }
    } catch (err) {
      console.error('[barcode-records] 迁移失败:', err.message);
    }
  }
}

let saveBarcodeRecordsTimer = null;
function scheduleSaveBarcodeRecords() {
  if (saveBarcodeRecordsTimer) return;
  saveBarcodeRecordsTimer = setTimeout(() => {
    saveBarcodeRecordsTimer = null;
    try {
      const tmpFile = BARCODE_RECORDS_FILE + '.tmp';
      // 从文件读已有记录，再把待写入的新记录合并到前面
      const existingRecords = readBarcodeRecordsFromFile();
      let allRecords = pendingBarcodeRecords.concat(existingRecords);
      pendingBarcodeRecords = [];
      if (allRecords.length > MAX_BARCODE_RECORDS_FILE) {
        allRecords = allRecords.slice(0, MAX_BARCODE_RECORDS_FILE);
      }
      cachedFileRecords = allRecords;
      const payload = JSON.stringify({
        total: barcodeRecordsCount,
        records: allRecords
      });
      // 异步写入：不阻塞事件循环
      fs.writeFile(tmpFile, payload, 'utf-8', (err) => {
        if (err) { console.error('[barcode-records] 写入失败:', err.message); return; }
        fs.rename(tmpFile, BARCODE_RECORDS_FILE, (err) => {
          if (err) console.error('[barcode-records] 重命名失败:', err.message);
        });
      });
    } catch (err) {
      console.error('[barcode-records] 保存失败:', err.message);
    }
  }, 2000);
}

function readBarcodeRecordsFromFile() {
  if (cachedFileRecords !== null) return cachedFileRecords;
  try {
    if (fs.existsSync(BARCODE_RECORDS_FILE)) {
      const content = fs.readFileSync(BARCODE_RECORDS_FILE, 'utf-8');
      const saved = JSON.parse(content);
      cachedFileRecords = Array.isArray(saved.records) ? saved.records : [];
      return cachedFileRecords;
    }
  } catch (err) {
    console.error('[barcode-records] 读取失败:', err.message);
  }
  cachedFileRecords = [];
  return cachedFileRecords;
}

// 获取所有条码记录（文件 + 待写入缓冲区）
function getAllBarcodeRecords() {
  return pendingBarcodeRecords.concat(readBarcodeRecordsFromFile());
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

  const now = stats.lastActiveTime;
  const today = getTodayStr();
  const hour = getHourStr();
  const reqPath = req.path;

  stats.totalRequests++;
  stats.lastActiveTime = now;

  if (!stats.dailyStats[today]) {
    stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, barcodeGenerated: 0, errors: 0 };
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
      if (!stats.dailyStats[today]) stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, errors: 0 };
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
  const today = getTodayStr();
  if (!stats.dailyStats[today]) {
    stats.dailyStats[today] = { requests: 0, apiRequests: 0, barcodeQueries: 0, barcodeGenerated: 0, errors: 0 };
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
    // 加入待写入缓冲区，异步延迟保存到独立文件
    pendingBarcodeRecords.unshift(record);
    if (pendingBarcodeRecords.length > MAX_BARCODE_RECORDS) {
      pendingBarcodeRecords = pendingBarcodeRecords.slice(0, MAX_BARCODE_RECORDS);
    }
    barcodeWeightCacheDirty = true; // 标记权重缓存需要重建
    topGeneratedProductsCacheDirty = true; // 标记高频商品统计需要重建
    scheduleSaveBarcodeRecords();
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
    barcodeGenerated: stats.barcodeGenerated,
    errors: Object.assign({}, stats.errors),
    dataOps: Object.assign({}, stats.dataOps),
    visitors: { total: stats.visitors.total, today: stats.visitors.today }
  };

  if (saveStatsTimer) { clearTimeout(saveStatsTimer); saveStatsTimer = null; }
  if (resetItems.includes('barcode_generation') && saveBarcodeRecordsTimer) {
    clearTimeout(saveBarcodeRecordsTimer);
    saveBarcodeRecordsTimer = null;
  }

  if (isFullReset) {
    stats = {
      startTime: new Date().toISOString(),
      lastActiveTime: null,
      totalRequests: 0,
      apiRequests: 0,
      barcodeQueries: 0,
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
    barcodeRecordsCount = 0;
    pendingBarcodeRecords = [];
    cachedFileRecords = [];
    barcodeWeightCache = null;
    barcodeWeightCacheDirty = true;
    topGeneratedProductsCache = null;
    topGeneratedProductsCacheDirty = true;
    visitorIdsSet = new Set();
    dailyVisitorSets = {};
    try {
      if (fs.existsSync(BARCODE_RECORDS_FILE)) {
        fs.unlinkSync(BARCODE_RECORDS_FILE);
      }
    } catch (err) {
      console.error('[barcode-records] 清理失败:', err.message);
    }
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
    if (resetItems.includes('barcode_generation')) {
      stats.barcodeGenerated = 0;
      zeroDailyStatsField('barcodeGenerated');
      barcodeRecordsCount = 0;
      pendingBarcodeRecords = [];
      cachedFileRecords = [];
      barcodeWeightCache = null;
      barcodeWeightCacheDirty = true;
      topGeneratedProductsCache = null;
      topGeneratedProductsCacheDirty = true;
      try {
        if (fs.existsSync(BARCODE_RECORDS_FILE)) {
          fs.unlinkSync(BARCODE_RECORDS_FILE);
        }
      } catch (err) {
        console.error('[barcode-records] 清理失败:', err.message);
      }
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

function createProductStore(fileName) {
  let data = [];
  let lastUpdated = 0;
  // ====== 内存索引：O(1) 查询 barcode / code ======
  let barcodeIndex = new Map();  // barcode -> item 引用
  let codeIndex = new Map();     // code   -> item[] 引用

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

  function loadBlacklist() {
    const p = path.join(__dirname, blacklistFile);
    if (fs.existsSync(p)) {
      try {
        const arr = JSON.parse(fs.readFileSync(p, 'utf-8'));
        blacklist = Array.isArray(arr)
          ? arr.filter(e => e && String(e.key || '').trim()).map(e => ({
              key: String(e.key).trim(),
              note: String(e.note || ''),
              addedAt: e.addedAt || ''
            }))
          : [];
      } catch (err) {
        console.error(`[${blacklistFile}] 黑名单加载失败:`, err.message);
        blacklist = [];
      }
    } else {
      blacklist = [];
    }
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

  // 黑名单异步防抖合并写
  let blacklistSaveTimer = null;
  let blacklistSaveDirty = false;

  function doSaveBlacklist(cb) {
    try {
      const p = path.join(__dirname, blacklistFile);
      const tmp = p + '.tmp';
      const content = JSON.stringify(blacklist);
      fs.writeFile(tmp, content, 'utf-8', (err) => {
        if (err) {
          console.error(`[${blacklistFile}] 写入失败:`, err.message);
          if (cb) cb(err);
          return;
        }
        fs.rename(tmp, p, (err2) => {
          if (err2) console.error(`[${blacklistFile}] 重命名失败:`, err2.message);
          if (cb) cb(err2);
        });
      });
    } catch (err) {
      console.error(`[${blacklistFile}] 保存失败:`, err.message);
      if (cb) cb(err);
    }
  }

  function scheduleSaveBlacklist() {
    blacklistSaveDirty = true;
    if (blacklistSaveTimer) return;
    blacklistSaveTimer = setTimeout(() => {
      blacklistSaveTimer = null;
      if (!blacklistSaveDirty) return;
      blacklistSaveDirty = false;
      doSaveBlacklist();
    }, 2000);
  }

  function flushBlacklistSave(cb) {
    if (blacklistSaveTimer) {
      clearTimeout(blacklistSaveTimer);
      blacklistSaveTimer = null;
    }
    if (!blacklistSaveDirty) {
      if (cb) process.nextTick(cb, null);
      return;
    }
    blacklistSaveDirty = false;
    doSaveBlacklist(cb);
  }

  function saveBlacklist() {
    scheduleSaveBlacklist();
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
      blacklist.push({ key, note: String(note || '').trim(), addedAt: ts });
      added++;
    }
    if (added > 0) {
      rebuildBlacklistIndexes();
      saveBlacklist();
    }
    return { success: true, added, duplicates, total: blacklist.length, data: getBlacklist() };
  }

  function removeBlacklist(key) {
    const k = String(key || '').trim();
    const idx = blacklist.findIndex(e => e.key === k);
    if (idx < 0) return { success: false, reason: 'not_found' };
    blacklist.splice(idx, 1);
    rebuildBlacklistIndexes();
    saveBlacklist();
    return { success: true, total: blacklist.length, data: getBlacklist() };
  }

  // 从 data 数组重建索引（load / replaceAll / merge / restoreSnapshot 后调用）
  function rebuildIndexes() {
    barcodeIndex = new Map();
    codeIndex = new Map();
    for (const item of data) {
      const bc = String(item.barcode).trim();
      const co = String(item.code).trim();
      // barcode 唯一：相同 barcode 只保留第一条
      if (!barcodeIndex.has(bc)) barcodeIndex.set(bc, item);
      if (!codeIndex.has(co)) codeIndex.set(co, []);
      codeIndex.get(co).push(item);
    }
  }

  // 单条加入索引
  function indexAdd(item) {
    barcodeIndex.set(String(item.barcode).trim(), item);
    const co = String(item.code).trim();
    if (!codeIndex.has(co)) codeIndex.set(co, []);
    codeIndex.get(co).push(item);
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
  }

  function load() {
    const jsonPath = path.join(__dirname, fileName);
    if (fs.existsSync(jsonPath)) {
      try {
        const stat = fs.statSync(jsonPath);
        const content = fs.readFileSync(jsonPath, 'utf-8');
        data = JSON.parse(content);
        rebuildIndexes();
        lastUpdated = stat.mtime.getTime();
        console.log(`[${fileName}] 已加载 ${data.length} 条商品数据（索引 ${barcodeIndex.size}/${codeIndex.size}）`);
      } catch (err) {
        console.error(`[${fileName}] 加载失败:`, err.message);
        data = [];
        rebuildIndexes();
        lastUpdated = Date.now();
      }
    } else {
      console.warn(`[${fileName}] 文件不存在`);
      data = [];
      rebuildIndexes();
      lastUpdated = Date.now();
    }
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
        barcode: product.barcode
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
        barcode: firstProduct.barcode
      },
      relatedBarcodes,
      type: 'code'
    };
  }

  // 按条码后缀（末尾4位）匹配：4 位短输入精确匹配失败时使用
  function findBySuffix(suffix) {
    const s = String(suffix).trim().toLowerCase();
    if (!s) return null;
    const matches = [];
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      const n = getNorm(item);
      if (n.barcodeL.endsWith(s)) matches.push(item);
    }
    if (matches.length === 0) return null;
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
        barcode: first.barcode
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

    const results = [];
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (getNorm(item).nameL.includes(kw)) results.push(item);
    }

    const seenCodes = new Set();
    const uniqueResults = [];
    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      const ct = getNorm(item).codeT;
      if (!seenCodes.has(ct)) {
        seenCodes.add(ct);
        uniqueResults.push(item);
      }
    }

    uniqueResults.sort((a, b) => {
      const nameA = getNorm(a).nameL;
      const nameB = getNorm(b).nameL;
      const idxA = nameA.indexOf(kw);
      const idxB = nameB.indexOf(kw);
      if (idxA !== idxB) return idxA - idxB;
      if (typeof getWeight === 'function') {
        const weightDiff = (getWeight(b) || 0) - (getWeight(a) || 0);
        if (weightDiff !== 0) return weightDiff;
      }
      return 0;
    });

    const lim = parseInt(limit) || 20;
    const limited = uniqueResults.slice(0, lim);
    return { total: uniqueResults.length, data: limited };
  }

  function searchByBarcodeOrCode(keyword, limit, getWeight) {
    const kw = String(keyword).trim().toLowerCase();
    if (!kw) return { total: 0, data: [] };

    const results = [];
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      const n = getNorm(item);
      if (n.barcodeL.includes(kw) || n.codeL.includes(kw)) results.push(item);
    }

    const seenCodes = new Set();
    const uniqueResults = [];
    for (let i = 0; i < results.length; i++) {
      const item = results[i];
      const ct = getNorm(item).codeT;
      if (!seenCodes.has(ct)) {
        seenCodes.add(ct);
        uniqueResults.push(item);
      }
    }

    // 4 位数字输入：条码后四位结尾匹配最高优先
    const suffixMode = /^\d{4}$/.test(kw);
    uniqueResults.sort((a, b) => {
      const na = getNorm(a);
      const nb = getNorm(b);
      if (suffixMode) {
        const endA = na.barcodeL.endsWith(kw) ? 0 : 1;
        const endB = nb.barcodeL.endsWith(kw) ? 0 : 1;
        if (endA !== endB) return endA - endB;
      }
      const idxA = Math.min(
        na.barcodeL.indexOf(kw) >= 0 ? na.barcodeL.indexOf(kw) : Infinity,
        na.codeL.indexOf(kw) >= 0 ? na.codeL.indexOf(kw) : Infinity
      );
      const idxB = Math.min(
        nb.barcodeL.indexOf(kw) >= 0 ? nb.barcodeL.indexOf(kw) : Infinity,
        nb.codeL.indexOf(kw) >= 0 ? nb.codeL.indexOf(kw) : Infinity
      );
      if (idxA !== idxB) return idxA - idxB;
      if (typeof getWeight === 'function') {
        const weightDiff = (getWeight(b) || 0) - (getWeight(a) || 0);
        if (weightDiff !== 0) return weightDiff;
      }
      return 0;
    });

    const lim = parseInt(limit) || 20;
    const limited = uniqueResults.slice(0, lim);
    return { total: uniqueResults.length, data: limited };
  }

  // 原子写回 JSON 文件（temp + rename，防止写入中途损坏）
  // 异步防抖合并写：2 秒内多次变更合并为一次落盘，避免频繁同步写阻塞事件循环
  let saveStoreTimer = null;
  let saveStoreDirty = false;

  function doSaveStore(cb) {
    try {
      const jsonPath = path.join(__dirname, fileName);
      const tmpPath = jsonPath + '.tmp';
      const content = JSON.stringify(data);
      fs.writeFile(tmpPath, content, 'utf-8', (err) => {
        if (err) {
          console.error(`[${fileName}] 写入失败:`, err.message);
          if (cb) cb(err);
          return;
        }
        fs.rename(tmpPath, jsonPath, (err2) => {
          if (err2) {
            console.error(`[${fileName}] 重命名失败:`, err2.message);
          }
          if (cb) cb(err2);
        });
      });
    } catch (err) {
      console.error(`[${fileName}] 保存失败:`, err.message);
      if (cb) cb(err);
    }
  }

  function flushSaveStore(cb) {
    if (saveStoreTimer) {
      clearTimeout(saveStoreTimer);
      saveStoreTimer = null;
    }
    if (!saveStoreDirty) {
      if (cb) process.nextTick(cb, null);
      return;
    }
    saveStoreDirty = false;
    doSaveStore(cb);
  }

  function scheduleSaveStore() {
    saveStoreDirty = true;
    if (saveStoreTimer) return;
    saveStoreTimer = setTimeout(() => {
      saveStoreTimer = null;
      if (!saveStoreDirty) return;
      saveStoreDirty = false;
      doSaveStore();
    }, 2000);
  }

  function save() {
    lastUpdated = Date.now();
    scheduleSaveStore();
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
      save();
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

  // 字段规范化
  function normalize(item) {
    return {
      barcode: String(item.barcode).trim(),
      code: String(item.code).trim(),
      name: String(item.name).trim()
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
    save();
    return { success: true, removed: item };
  }

  // 更新单条（按 barcode 定位，可改 code/name/barcode）
  function update(barcode, input) {
    const b = String(barcode).trim();
    const item = barcodeIndex.get(b);
    if (!item) {
      return { success: false, reason: 'not_found' };
    }
    const newBarcode = input.barcode ? String(input.barcode).trim() : item.barcode;
    const newCode = input.code ? String(input.code).trim() : item.code;
    const newName = input.name ? String(input.name).trim() : item.name;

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
    indexAdd(item);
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
    save();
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
    if (order === 'desc') {
      filtered = filtered.slice().reverse();
    }
    const total = filtered.length;
    const p = Math.max(1, parseInt(page) || 1);
    const ps = Math.max(1, parseInt(pageSize) || 50);
    const start = (p - 1) * ps;
    const pageData = filtered.slice(start, start + ps);
    return { total, page: p, pageSize: ps, data: pageData, sort: order };
  }

  load();

  return { load, getAll, count, getInfo, findByBarcode, findByCode, query, search, searchByBarcodeOrCode,
           save, flushSave: flushSaveStore, snapshot, throttledSnapshot, listSnapshots, restoreSnapshot, diffSnapshot,
           add, remove, update, replaceAll, merge, list, normalize, isValidItem,
           getBlacklist, addBlacklist, removeBlacklist, flushBlacklistSave };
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
    const filePath = path.join(__dirname, file);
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
  const productsInfo = productsStore.getInfo();
  const productsSInfo = productsSStore.getInfo();
  res.json({
    success: true,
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
    }
  });
});

app.get('/api/version/stream', (req, res) => {
  if (req.headers.accept && /text\/event-stream/i.test(req.headers.accept) === false && req.header && req.header('Accept') === undefined) {
    // 允许显式未指定 Accept 的调用方以 SSE 响应
  }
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

// ====== 公告（多公告系统） ======
// 公告结构：{ id, enabled, mode: 'modal'|'banner', title, content, images: [url...], order, createdAt, updatedAt }
const ANNOUNCEMENT_FILE = 'announcement.json';
// 图片物理落盘目录：1Panel 站点 docroot 下的 uploads（该目录由 nginx 以 https://zh.yjmc.xyz/uploads 对外提供）
const ANNOUNCE_IMG_DIR = process.env.ANNOUNCE_IMG_DIR || '/1Panel/1panel/www/sites/zhy.yjmc.xyz/index/uploads';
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

function loadAnnouncement() {
  try {
    const p = path.join(__dirname, ANNOUNCEMENT_FILE);
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
      if (Array.isArray(raw)) {
        announcements = raw.map(o => normalizeAnnouncement(o)).filter(a => a.id);
      } else if (raw && typeof raw === 'object' && !Array.isArray(raw.announcements)) {
        const migrated = normalizeAnnouncement(raw);
        announcements = [migrated];
        console.log(`[公告] 已从单条格式迁移为多公告格式`);
        scheduleSaveAnnouncement();
      } else if (raw && Array.isArray(raw.announcements)) {
        announcements = raw.announcements.map(o => normalizeAnnouncement(o)).filter(a => a.id);
      }
      announcements = sortAnnouncements(announcements);
      const enabledCount = announcements.filter(a => a.enabled).length;
      console.log(`[公告] 已加载 ${announcements.length} 条公告（启用 ${enabledCount} 条）`);
    }
  } catch (err) {
    console.error('[公告] 加载失败:', err.message);
    announcements = [];
  }
}

// 公告异步防抖合并写
let announcementSaveTimer = null;
let announcementSaveDirty = false;

function doSaveAnnouncement(cb) {
  try {
    const p = path.join(__dirname, ANNOUNCEMENT_FILE);
    const tmp = p + '.tmp';
    const content = JSON.stringify(announcements);
    fs.writeFile(tmp, content, 'utf-8', (err) => {
      if (err) {
        console.error('[公告] 写入失败:', err.message);
        if (cb) cb(err);
        return;
      }
      fs.rename(tmp, p, (err2) => {
        if (err2) console.error('[公告] 重命名失败:', err2.message);
        if (cb) cb(err2);
      });
    });
  } catch (err) {
    console.error('[公告] 保存失败:', err.message);
    if (cb) cb(err);
  }
}

function scheduleSaveAnnouncement() {
  announcementSaveDirty = true;
  if (announcementSaveTimer) return;
  announcementSaveTimer = setTimeout(() => {
    announcementSaveTimer = null;
    if (!announcementSaveDirty) return;
    announcementSaveDirty = false;
    doSaveAnnouncement();
  }, 2000);
}

function flushSaveAnnouncement(cb) {
  if (announcementSaveTimer) {
    clearTimeout(announcementSaveTimer);
    announcementSaveTimer = null;
  }
  if (!announcementSaveDirty) {
    if (cb) process.nextTick(cb, null);
    return;
  }
  announcementSaveDirty = false;
  doSaveAnnouncement(cb);
}

function saveAnnouncement() {
  scheduleSaveAnnouncement();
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

const productsSRouter = express.Router();
registerRoutes(productsSRouter, productsSStore, 'products-s');
app.use('/api/products-s', productsSRouter);

app.use('/libs', express.static(path.join(__dirname, 'libs'), {
  maxAge: '30d',
  etag: true,
  lastModified: true
}));
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) {
    const filePath = path.join(__dirname, req.path);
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

app.listen(PORT, '0.0.0.0', () => {
  setTimeout(() => {
    try {
      readBarcodeRecordsFromFile();
    } catch (e) { /* 预加载失败不影响服务启动 */ }
  }, 100);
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
  console.log('【统计接口】');
  console.log(`  GET     /api/stats            - 获取全部统计数据`);
  console.log(`  POST    /api/stats/pageview   - 页面访问上报`);
  console.log(`  POST    /api/stats/visitor    - 访客上报（设备指纹）`);
  console.log(`  POST    /api/stats/barcode    - 条码生成上报`);
  console.log(`  GET     /api/stats/barcode-records - 条码生成记录（鉴权，分页，?type=standard|weight|time|zcode 可按类型筛选）`);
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
  console.log('【数据文件说明】');
  console.log(`  products.json        - 普通商品数据`);
  console.log(`  products_s.json      - 散称商品数据`);
  console.log(`  products-blacklist.json / products_s-blacklist.json - 导入黑名单（条码/编码精确、名称模糊）`);
  console.log(`  stats.json           - 使用量统计数据`);
  console.log(`  announcement.json    - 公告数据（单条，管理员发布后生成）`);
  console.log(`  barcode-records.json - 条码生成记录（最多 5000 条）`);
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
  console.log('');
  console.log('【生成 scrypt 哈希的示例】');
  console.log('  node -e "const c=require(\'crypto\');const s=c.randomBytes(16);const h=c.scryptSync(process.argv[1],s,32);console.log(\'scrypt$\'+s.toString(\'hex\')+\'$\'+h.toString(\'hex\'))" 你的口令');
  console.log('================================');
});
