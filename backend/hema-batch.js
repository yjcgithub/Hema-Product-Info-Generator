/**
 * hema-batch.js - 批次单状态监控（production-board 生产看板，只读）
 *
 * 上游：
 *   POST {BATCH_BASE}/getPackageOrderBatchList  { merchantCode, shopCode } → 在途 / 已取消批次单全量列表
 *   GET  {BATCH_BASE}/getPickOrderWorkStatusList → 各拣货分区 × 状态单数（工作台「拣货状态监控」同源）
 *
 * 登录态：与劳动能力 / 商品接口共用 cookie 接口（返回 {cookie, backup}），
 *          Cookie 里的 X-XSRF-TOKEN 同步到 xsrf-token 请求头；主账号失败自动切换备用账号。
 * 缓存：监控页每 30 秒轮询，服务端缓存 15 秒，避免多台设备重复打上游。
 */
const BATCH_BASE = (process.env.UMS_BATCH_BASE || 'https://production-board.hemaos.com/production/workbench').replace(/\/+$/, '');
const BATCH_ORIGIN = process.env.UMS_BATCH_ORIGIN || 'https://portalpro.hemaos.com';
const BATCH_REFERER = process.env.UMS_BATCH_REFERER || (BATCH_ORIGIN + '/pages/productionSupervisorWorkbench.html');
const COOKIE_URL = process.env.UMS_COOKIE_URL || 'https://api.yjmc.xyz/hpe/api/ums/cookie';
const MERCHANT_CODE = process.env.UMS_BATCH_MERCHANT_CODE || 'HM';
const SHOP_CODE = process.env.UMS_BATCH_SHOP_CODE || '20005';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TIMEOUT_MS = 10000;
const CACHE_TTL_MS = 15 * 1000;

// 上游状态码 → 中文（未收录的码原样展示，避免臆测）
const STATUS_TEXT = {
  toPick: '待拣货',
  picking: '拣货中',
  picked: '拣货完成',
  toPackage: '待打包',
  packaging: '打包中',
  outStoreWaiting: '未过机',
  cancel: '已取消'
};

let cachedCookies = null; // [主账号 cookie, 备用账号 cookie]
let batchCache = { at: 0, key: '', items: null };
// 批次明细缓存：点击批次号时才查询，同一批次 15 秒内复用
const relationCache = new Map(); // batchOrderNo -> { at, data }

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

function cookieValue(cookie, name) {
  for (const part of String(cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

async function fetchCookies() {
  const res = await fetchWithTimeout(COOKIE_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`cookie 接口 HTTP ${res.status}`);
  const data = await res.json();
  const list = [];
  [data && data.cookie, data && data.backup].forEach(function(value) {
    const cookie = typeof value === 'string' ? value.trim() : '';
    if (cookie && !list.includes(cookie)) list.push(cookie);
  });
  if (!list.length) throw new Error('cookie 接口未返回有效 cookie');
  cachedCookies = list;
  return list;
}

async function getCookies(force) {
  if (!force && cachedCookies && cachedCookies.length) return cachedCookies;
  return fetchCookies();
}

/**
 * 调用上游接口（主 / 备账号依次尝试，失败自动刷新 cookie 重试一次）
 * @returns {Promise<{ok:boolean, data?:any, message?:string, reason?:string}>}
 */
async function requestUrl(url, method, body) {
  const label = '批次单接口';
  let lastError = `${label}请求失败`;
  let lastReason = 'api';
  for (let attempt = 0; attempt < 2; attempt++) {
    let cookies;
    try {
      cookies = await getCookies(attempt > 0);
    } catch (err) {
      return { ok: false, reason: 'cookie', message: `获取 cookie 失败：${err.message}` };
    }

    for (let i = 0; i < cookies.length; i++) {
      const cookie = cookies[i];
      const xsrf = cookieValue(cookie, 'X-XSRF-TOKEN');
      const headers = {
        accept: 'application/json, text/plain, */*',
        Cookie: cookie,
        Origin: BATCH_ORIGIN,
        Referer: BATCH_REFERER,
        'User-Agent': UA
      };
      if (body !== undefined) headers['content-type'] = 'application/json;charset=UTF-8';
      if (xsrf) headers['xsrf-token'] = xsrf;

      let res;
      try {
        res = await fetchWithTimeout(url, {
          method: method || 'GET',
          headers: headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          redirect: 'manual'
        });
      } catch (err) {
        lastError = `请求${label}失败：${err.message}`;
        lastReason = 'network';
        continue;
      }

      if ([301, 302, 303, 307, 308, 401, 403].includes(res.status)) {
        cachedCookies = null;
        lastError = `${label}未登录（登录态缺失或已过期）`;
        lastReason = 'auth';
        continue;
      }
      if (!res.ok) {
        lastError = `${label} HTTP ${res.status}`;
        lastReason = 'http';
        continue;
      }

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        cachedCookies = null;
        lastError = `${label}返回非 JSON（可能登录态已失效）`;
        lastReason = 'parse';
        continue;
      }
      if (data && data.success === false) {
        lastError = data.message || data.msgInfo || `${label}返回失败`;
        lastReason = 'api';
        continue;
      }
      return { ok: true, data: data };
    }
  }
  return { ok: false, reason: lastReason, message: lastError };
}

// 剩余秒数指标：odd 为负数表示已超时秒数，正数表示剩余秒数
function mapOdd(remain, threshold, percentage) {
  return {
    remain: remain == null ? null : Number(remain),
    threshold: threshold == null ? null : Number(threshold),
    percentage: percentage == null ? null : Number(percentage)
  };
}

// 上游字段可能是数组或单个字符串，统一成字符串数组
function toStringArray(value) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map(v => String(v)).filter(Boolean);
}

// 同一批次可能包含多个任务组（每个拣货容器一个），按出现顺序去重
function uniqueTaskGroups(containers) {
  const out = [];
  (Array.isArray(containers) ? containers : []).forEach(function (c) {
    const no = String((c && c.pickTaskGroupNo) || '');
    if (no && out.indexOf(no) < 0) out.push(no);
  });
  return out;
}

function mapItem(it) {
  const code = String((it && it.batchOrderStatusCode) || '');
  const containers = (Array.isArray(it && it.pickContainerVOS) ? it.pickContainerVOS : []).map(c => ({
    partitionName: String((c && c.partitionName) || ''),
    containerCode: String((c && c.containerCode) || ''),
    recognitionDesc: String((c && c.recognitionDesc) || ''),
    recognition: !!(c && c.recognition === true),
    virtualContainer: !!(c && c.virtualContainer === true),
    pickerName: String((c && c.pickerName) || ''),
    pickFinishTimedOut: !!(c && c.pickFinishTimedOut === true),
    pickTaskGroupNo: String((c && c.pickTaskGroupNo) || '')
  }));
  return {
    batchOrderNo: String((it && it.batchOrderNo) || ''),
    waveOrderNo: String((it && it.waveOrderNo) || ''),
    status: code,
    statusText: STATUS_TEXT[code] || code,
    beforeStatus: String((it && it.beforeCancelSatatusCode) || ''),
    beforeStatusText: String((it && it.beforeCancelSatatusText) || ''),
    cancelTime: String((it && it.cancelTime) || ''),
    optTime: it && it.batchOptTime != null ? Number(it.batchOptTime) : null,
    taskType: String((it && it.shopGroupTaskType) || ''),
    mergeType: String((it && it.mergeType) || ''),
    urgency: !!(it && it.urgency === true),
    taskGrouped: !!(it && it.taskGrouped === true),
    hangUp: it && it.hangUp != null ? it.hangUp : null,
    tags: toStringArray(it && it.tags),
    taskGroupNos: uniqueTaskGroups(it && it.pickContainerVOS),
    // 上游展示用文案：待拣货 / 拣货中 / 对应拣货容器
    pickArea: toStringArray(it && it.pickArea),
    pickDetail: toStringArray(it && it.pickDetail),
    pickPartitionDesc: toStringArray(it && it.pickPartitionDesc),
    preProduction: it && it.preProduction != null ? it.preProduction : null,
    pick: mapOdd(it && it.pickOdd, it && it.pickOddThreshold, it && it.pickOddPercentage),
    warehouse: mapOdd(it && it.warehouseOdd, it && it.warehouseOddThreshold, it && it.warehouseOddPercentage),
    delivery: mapOdd(it && it.deliveryOdd, it && it.deliveryOddThreshold, it && it.deliveryOddPercentage),
    sla: mapOdd(it && it.slaWhseOdd, it && it.slaWhseOddThreshold, it && it.slaWhseOddPercentage),
    packageWorkerName: String((it && it.packageWorkerName) || ''),
    packageDuration: it && it.packageDuration != null ? it.packageDuration : null,
    packageTunnelNo: it && it.packageTunnelNo != null ? it.packageTunnelNo : null,
    containers: containers
  };
}

/**
 * 查询批次单列表（只读）
 * @param {{shopCode?:string, refresh?:boolean}} opts
 */
async function queryPackageOrders(opts) {
  const options = opts || {};
  if (pollDisabled) {
    return { ok: false, reason: 'disabled', message: '批次单获取已关闭（cookie 失效超过 1 天），请管理员在「数据管理 → 批次单监控」手动开启' };
  }
  const shopCode = String(options.shopCode || SHOP_CODE).trim() || SHOP_CODE;
  const key = MERCHANT_CODE + '|' + shopCode;
  const now = Date.now();

  if (!options.refresh && batchCache.items && batchCache.key === key && now - batchCache.at < CACHE_TTL_MS) {
    return { ok: true, items: batchCache.items, fetchedAt: batchCache.at, cached: true };
  }

  const result = await requestUrl(BATCH_BASE + '/getPackageOrderBatchList', 'POST', {
    merchantCode: MERCHANT_CODE,
    shopCode: shopCode
  });
  if (!result.ok) return result;

  const payload = (result.data && result.data.result) || {};
  if (payload.isSuccess === false) {
    return { ok: false, reason: 'api', message: payload.errorMessage || '批次单接口返回失败' };
  }

  const items = (Array.isArray(payload.data) ? payload.data : []).map(mapItem);
  batchCache = { at: now, key: key, items: items };
  // 任意一次成功拉取（含页面 /batch/orders 刷新）都说明 cookie 已恢复，立即退出「失效降频」
  markPollHealthy();
  return { ok: true, items: items, fetchedAt: now, cached: false };
}

// ====== 拣货状态监控（getPickOrderWorkStatusList）：上游各拣货分区 × 状态单数 ======
// 统计条直接复用页面「拣货状态监控」的数据，不再从批次列表推算
let pickStatusCache = { at: 0, key: '', data: null };
const PICK_STATUS_TTL_MS = 10 * 1000;
const PICK_STATUS_FIELDS = {
  waitGroupPack: 'waitingGrouped',
  grouping: 'grouping',
  toPick: 'toPick',
  toPickUnPush: 'toPickUnPush',
  toPickPushed: 'toPickPushed',
  picking: 'picking'
};

// 跨区 / 虚拟分区不计入前后场统计
function isVirtualPickArea(group) {
  const code = String((group && group.primarysortingGoodsPartitionCode) || '');
  const desc = String((group && group.primarysortingGoodsPartitionDesc) || '');
  return /VirtualCode/i.test(code) || desc.indexOf('虚拟') >= 0 || desc.indexOf('跨区') >= 0;
}

/**
 * 查询「拣货状态监控」：前场 / 后场 × 待组包 / 组包中 / 待检 / 拣货中 单数（只读）
 * @param {{refresh?:boolean}} opts
 */
async function queryPickWorkStatus(opts) {
  const options = opts || {};
  if (pollDisabled) {
    return { ok: false, reason: 'disabled', message: '批次单获取已关闭（cookie 失效超过 1 天），请管理员在「数据管理 → 批次单监控」手动开启' };
  }
  const now = Date.now();
  const key = 'pick|' + SHOP_CODE;
  if (!options.refresh && pickStatusCache.data && pickStatusCache.key === key && now - pickStatusCache.at < PICK_STATUS_TTL_MS) {
    return Object.assign({ ok: true, fetchedAt: pickStatusCache.at, cached: true }, pickStatusCache.data);
  }

  const result = await requestUrl(BATCH_BASE + '/getPickOrderWorkStatusList', 'GET');
  if (!result.ok) return result;
  if (result.data && result.data.isSuccess === false) {
    return { ok: false, reason: 'api', message: result.data.errorMessage || '拣货状态接口返回失败' };
  }

  const payload = (result.data && result.data.data) || {};
  const EMPTY_COUNTS = function () {
    return { waitingGrouped: 0, grouping: 0, toPick: 0, toPickUnPush: 0, toPickPushed: 0, picking: 0 };
  };
  const totals = { '前场': EMPTY_COUNTS(), '后场': EMPTY_COUNTS() };
  const areas = [];
  (Array.isArray(payload.resourceGroupData) ? payload.resourceGroupData : []).forEach(function (group) {
    if (!group || isVirtualPickArea(group)) return;
    const name = String(group.primarysortingGoodsPartitionDesc || '');
    const area = name.indexOf('后场') >= 0 ? '后场' : '前场';
    const counts = EMPTY_COUNTS();
    (Array.isArray(group.pickOrderStatusGroup) ? group.pickOrderStatusGroup : []).forEach(function (s) {
      const field = PICK_STATUS_FIELDS[String((s && s.pickOrderStatusCode) || '')];
      if (!field) return;
      const n = Number(s.pickOrderCount) || 0;
      counts[field] += n;
      totals[area][field] += n;
    });
    areas.push({ code: String(group.primarysortingGoodsPartitionCode || ''), name: name, area: area, counts: counts });
  });

  const data = { totals: totals, areas: areas };
  pickStatusCache = { at: now, key: key, data: data };
  markPollHealthy();
  return { ok: true, totals: totals, areas: areas, fetchedAt: now, cached: false };
}

function mapSku(s) {
  return {
    code: String((s && s.skuCode) || ''),
    name: String((s && s.skuName) || ''),
    status: String((s && s.skuStatusCode) || ''),
    statusText: STATUS_TEXT[String((s && s.skuStatusCode) || '')] || String((s && s.skuStatusCode) || ''),
    need: s && s.skuPickNeedCount != null ? Number(s.skuPickNeedCount) : null,
    actual: s && s.skuPickActualCount != null ? Number(s.skuPickActualCount) : null,
    location: String((s && s.skuPickLocationNo) || ''),
    unit: String((s && s.skuPickUnit) || ''),
    cancel: s && s.cancel != null ? Number(s.cancel) : null,
    tags: String((s && s.tags) || '')
  };
}

function mapPickOrder(po) {
  const code = String((po && po.pickOrderStatusCode) || '');
  return {
    pickOrderNo: String((po && po.pickOrderNo) || ''),
    status: code,
    statusText: String((po && po.pickOrderDisplayStatus) || STATUS_TEXT[code] || code),
    // 拣货人：上游放在 supportResource / name 字段（可能为空）
    pickerName: String((po && (po.supportResource || po.name)) || ''),
    areaCode: String((po && po.areaCode) || ''),
    areaName: String((po && po.areaName) || ''),
    total: po && po.total != null ? Number(po.total) : null,
    finish: po && po.finish != null ? Number(po.finish) : null,
    taskGroupNo: String((po && po.pickTaskGroupNo) || ''),
    tags: String((po && po.tags) || ''),
    hangUp: !!(po && po.hangUp === true),
    pickDuration: po && po.pickDuration != null ? Number(po.pickDuration) : null,
    skus: (Array.isArray(po && po.skuList) ? po.skuList : []).map(mapSku)
  };
}

/**
 * 查询某批次的拣货单 / SKU 明细（只读）
 * @param {string} batchOrderNo
 * @param {{shopCode?:string, refresh?:boolean}} opts
 */
async function queryBatchRelation(batchOrderNo, opts) {
  const options = opts || {};
  const no = String(batchOrderNo || '').trim();
  if (!no) return { ok: false, reason: 'invalid', message: '缺少批次号' };
  if (pollDisabled) {
    return { ok: false, reason: 'disabled', message: '批次单获取已关闭（cookie 失效超过 1 天），请管理员在「数据管理 → 批次单监控」手动开启' };
  }
  const shopCode = String(options.shopCode || SHOP_CODE).trim() || SHOP_CODE;
  const now = Date.now();

  const hit = relationCache.get(no);
  if (!options.refresh && hit && now - hit.at < CACHE_TTL_MS) {
    return { ok: true, data: hit.data, fetchedAt: hit.at, cached: true };
  }

  const result = await requestUrl(BATCH_BASE + '/getPickOrderBatchRelationship', 'POST', {
    merchantCode: MERCHANT_CODE,
    shopCode: shopCode,
    batchOrderNo: no
  });
  if (!result.ok) return result;

  const payload = (result.data && result.data.result) || {};
  if (payload.isSuccess === false) {
    return { ok: false, reason: 'api', message: payload.errorMessage || '批次明细接口返回失败' };
  }

  const raw = payload.data || {};
  const code = String(raw.batchOrderStatusCode || '');
  const data = {
    batchOrderNo: no,
    status: code,
    statusText: STATUS_TEXT[code] || code,
    optTime: raw.batchOptTime != null ? Number(raw.batchOptTime) : null,
    partCancel: !!(raw.partCancel === true),
    tags: String(raw.tags || ''),
    pickOrders: (Array.isArray(raw.detail) ? raw.detail : []).map(mapPickOrder)
  };

  relationCache.set(no, { at: now, data: data });
  if (relationCache.size > 500) {
    relationCache.delete(relationCache.keys().next().value);
  }
  return { ok: true, data: data, fetchedAt: now, cached: false };
}

// ====== 后端定时拉取 + 历史批次归档 ======
// 页面关闭后仍持续获取：定时刷新上游列表，把「上一轮存在、本轮消失」的批次快照写入 SQLite
const dbMod = require('./db');
const db = dbMod.db;
const getMeta = dbMod.getMeta;
const setMeta = dbMod.setMeta;
const POLL_INTERVAL_MS = Math.max(10000, parseInt(process.env.BATCH_POLL_INTERVAL_MS, 10) || 30 * 1000);
const AUTH_FAIL_POLL_INTERVAL_MS = 60 * 60 * 1000; // cookie 失效后降频为 1 小时一次
const AUTH_DISABLE_AFTER_MS = 24 * 60 * 60 * 1000; // 失效持续 1 天则停止获取，需手动开启
const POLL_DISABLED_BY_ENV = process.env.BATCH_POLL_DISABLED === '1';
// 历史批次不再限制条数（每天 04:00 清空），由前端分页展示
// 定点拉取时段（东八区）：固定 07:00 ~ 22:45，不再读取拣货效率接口的 auto.timeStart/timeEnd
const POLL_WINDOW_START = '07:00';
const POLL_WINDOW_END = '22:45';

let pollTimer = null;
let lastItems = null; // 上一次成功拉取的批次列表
let skipLogged = ''; // 已在日志里提示过的时段，避免每 30 秒刷屏
// cookie 失效后的降频 / 关闭状态（落库，重启后仍生效，需手动恢复）
let authFailAt = Number(getMeta('batch_poll_auth_fail_at', 0)) || 0;
let pollDisabled = getMeta('batch_poll_disabled', '0') === '1';
let nextPollAt = 0;
let currentIntervalMs = POLL_INTERVAL_MS;

// 与拣货效率系统 umsInTimeWindow 同口径：东八区、分钟级、含首尾；未设 = 全天
function inPickingWindow(win) {
  if (!win || (!win.start && !win.end)) return true;
  const now = new Date(Date.now() + 8 * 3600 * 1000);
  const cur = now.getUTCHours() * 60 + now.getUTCMinutes();
  const toMinutes = function (hhmm, dflt) {
    const parts = String(hhmm || '').split(':');
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    if (!isFinite(h)) return dflt;
    return h * 60 + (isFinite(m) ? m : 0);
  };
  const start = toMinutes(win.start, 0);
  const end = toMinutes(win.end, 23 * 60 + 59);
  if (start > end) return true; // 跨零点 / 配置异常：按全天处理，避免完全不拉取
  return cur >= start && cur <= end;
}

// 定时拉取时归档「刚消失」的批次：上一轮存在、本轮已不在实时列表
const upsertHistoryStmt = db.prepare(
  'INSERT INTO batch_history (batch_order_no, data, archived_at) VALUES (?, ?, ?) ' +
  'ON CONFLICT(batch_order_no) DO UPDATE SET data = excluded.data, archived_at = excluded.archived_at'
);
const listHistoryStmt = db.prepare(
  'SELECT data, archived_at FROM batch_history WHERE archived_at > 0 ' +
  'ORDER BY archived_at DESC, rowid DESC'
);
const archiveTx = db.transaction(function (list, archivedAt) {
  list.forEach(function (it) {
    if (!it || !it.batchOrderNo) return;
    upsertHistoryStmt.run(it.batchOrderNo, JSON.stringify(it), archivedAt);
  });
});

function archiveMissing(prevItems, nextItems) {
  if (!prevItems || !prevItems.length) return 0;
  const alive = new Set(nextItems.map(function (it) { return it.batchOrderNo; }));
  const gone = prevItems.filter(function (it) {
    return it.batchOrderNo && !alive.has(it.batchOrderNo);
  });
  if (!gone.length) return 0;
  archiveTx(gone, Date.now());
  return gone.length;
}

// ====== 每天 04:00（东八区）清空历史批次 ======
const HISTORY_CLEAR_HOUR = 4;
const clearHistoryStmt = db.prepare('DELETE FROM batch_history');
let historyClearTimer = null;

function msUntilNextHistoryClear() {
  const now = Date.now();
  const cn = new Date(now + 8 * 3600 * 1000);
  let target = Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate(), HISTORY_CLEAR_HOUR, 0, 0) - 8 * 3600 * 1000;
  if (target <= now) target += 24 * 3600 * 1000;
  return target - now;
}

function scheduleHistoryClear() {
  const delay = msUntilNextHistoryClear();
  historyClearTimer = setTimeout(function () {
    try {
      const info = clearHistoryStmt.run();
      console.log('[batch] 04:00 清空历史批次完成，删除 ' + info.changes + ' 条');
    } catch (err) {
      console.error('[batch] 清空历史批次失败：' + err.message);
    }
    scheduleHistoryClear();
  }, delay);
  if (historyClearTimer.unref) historyClearTimer.unref();
  console.log('[batch] 历史批次每天 04:00 清空，下次约 ' + Math.round(delay / 60000) + ' 分钟后');
}

// cookie 失效类失败（登录态过期 / cookie 接口不可用）
function isAuthFailure(result) {
  return !!result && (result.reason === 'auth' || result.reason === 'cookie');
}

function pollStatus() {
  const win = { start: POLL_WINDOW_START, end: POLL_WINDOW_END };
  return {
    enabled: !POLL_DISABLED_BY_ENV && !pollDisabled,
    disabled: pollDisabled,
    envDisabled: POLL_DISABLED_BY_ENV,
    authFailAt: authFailAt || 0,
    intervalMs: currentIntervalMs,
    nextPollAt: nextPollAt || 0,
    // 便于判断「真的能拉到数据」：最近一次成功拉取时间 / 当前在途条数
    lastFetchAt: batchCache.at || 0,
    activeItems: lastItems ? lastItems.length : 0,
    // 拣货效率系统执行时段：不在时段内只是暂停拉取，并非异常
    inWindow: inPickingWindow(win),
    windowStart: win.start,
    windowEnd: win.end
  };
}

function stopPollTimer() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
  nextPollAt = 0;
}

function scheduleNext(delay) {
  stopPollTimer();
  if (POLL_DISABLED_BY_ENV || pollDisabled) return;
  currentIntervalMs = delay;
  nextPollAt = Date.now() + delay;
  pollTimer = setTimeout(pollOnce, delay);
  if (pollTimer.unref) pollTimer.unref();
}

function disablePolling(reason) {
  pollDisabled = true;
  setMeta('batch_poll_disabled', '1');
  stopPollTimer();
  console.warn('[batch] 已停止批次单获取：' + reason + '；请在「数据管理 → 批次单监控」手动开启');
}

// 手动恢复：清空失效计时与关闭标记，按正常间隔重新拉取
function resumeBatchPolling() {
  if (POLL_DISABLED_BY_ENV) {
    return { ok: false, message: '后端已通过 BATCH_POLL_DISABLED=1 禁用批次单获取，请先修改环境变量' };
  }
  pollDisabled = false;
  authFailAt = 0;
  setMeta('batch_poll_disabled', '0');
  setMeta('batch_poll_auth_fail_at', 0);
  cachedCookies = null; // 强制重新取 cookie
  console.log('[batch] 已手动恢复批次单获取，间隔 ' + (POLL_INTERVAL_MS / 1000) + ' 秒');
  scheduleNext(0);
  return { ok: true };
}

// 任意一次成功拉取（定时拉取或页面 /batch/orders）都证明 cookie 可用：
// 立即清掉「失效降频」标记并按正常间隔继续拉取，避免实际能拉却卡在 1 小时重试
function markPollHealthy() {
  if (POLL_DISABLED_BY_ENV || pollDisabled) return;
  if (!authFailAt) return;
  authFailAt = 0;
  setMeta('batch_poll_auth_fail_at', 0);
  console.log('[batch] 拉取已恢复正常，间隔恢复为 ' + (POLL_INTERVAL_MS / 1000) + ' 秒');
  scheduleNext(POLL_INTERVAL_MS);
}

async function pollOnce() {
  pollTimer = null;
  nextPollAt = 0;
  if (POLL_DISABLED_BY_ENV || pollDisabled) return;
  let delay = POLL_INTERVAL_MS;
  try {
    const win = { start: POLL_WINDOW_START, end: POLL_WINDOW_END };
    if (!inPickingWindow(win)) {
      const key = (win.start || '') + '~' + (win.end || '');
      if (skipLogged !== key) {
        skipLogged = key;
        console.log('[batch] 当前不在拣货单取数时段（' + win.start + ' ~ ' + win.end + '），暂停定时拉取');
      }
    } else {
      skipLogged = '';
      const result = await queryPackageOrders({ refresh: true });
      if (!result.ok) {
        console.warn('[batch] 定时拉取失败：' + (result.message || result.reason || '未知错误'));
        if (isAuthFailure(result)) {
          if (!authFailAt) {
            authFailAt = Date.now();
            setMeta('batch_poll_auth_fail_at', authFailAt);
          }
          const downMs = Date.now() - authFailAt;
          if (downMs >= AUTH_DISABLE_AFTER_MS) {
            disablePolling('cookie 失效已超过 1 天');
            return;
          }
          console.warn('[batch] cookie 失效，改为每 1 小时重试一次（页面手动刷新仍可尝试）');
          delay = AUTH_FAIL_POLL_INTERVAL_MS;
        }
      } else {
        if (authFailAt) {
          authFailAt = 0;
          setMeta('batch_poll_auth_fail_at', 0);
          console.log('[batch] cookie 已恢复，恢复正常拉取间隔');
        }
        // 只归档「刚消失」的批次（仍在实时列表的不进历史）
        if (lastItems) {
          const count = archiveMissing(lastItems, result.items);
          if (count) console.log('[batch] 已归档历史批次 ' + count + ' 条');
        }
        lastItems = result.items;
      }
    }
  } catch (err) {
    console.error('[batch] 定时拉取异常：' + err.message);
  }
  scheduleNext(delay);
}

function startBatchPolling() {
  if (pollTimer) return;
  scheduleHistoryClear(); // 历史清理与拉取开关无关，始终按天执行
  if (POLL_DISABLED_BY_ENV) {
    console.log('[batch] 后端定时拉取已禁用（BATCH_POLL_DISABLED=1）');
    return;
  }
  if (pollDisabled) {
    console.warn('[batch] 批次单获取处于关闭状态（cookie 失效超过 1 天或已手动关闭），需在「数据管理 → 批次单监控」手动开启');
    return;
  }
  if (authFailAt) {
    if (Date.now() - authFailAt >= AUTH_DISABLE_AFTER_MS) {
      disablePolling('cookie 失效已超过 1 天');
      return;
    }
    console.log('[batch] 上次 cookie 失效尚未恢复，改为每 1 小时重试一次');
    scheduleNext(AUTH_FAIL_POLL_INTERVAL_MS);
  } else {
    pollOnce();
  }
  console.log('[batch] 后端定时拉取已启动，间隔 ' + (POLL_INTERVAL_MS / 1000) + ' 秒' +
    '，拉取时段固定 ' + POLL_WINDOW_START + ' ~ ' + POLL_WINDOW_END);
}

// 历史批次筛选（与脚本端历史批次的筛选口径一致）
// 拣货员：容器拣货人 / 待拣货与拣货中的派单文案，不含打包人
function historyPickerHay(it) {
  const names = (Array.isArray(it.containers) ? it.containers : []).map(function (c) {
    return (c && c.pickerName) || '';
  });
  return names
    .concat(Array.isArray(it.pickDetail) ? it.pickDetail : [])
    .concat(Array.isArray(it.pickPartitionDesc) ? it.pickPartitionDesc : [])
    .join(' ')
    .toLowerCase();
}

// 打包人：仅打包人员字段
function historyPackerHay(it) {
  return String(it.packageWorkerName || '').toLowerCase();
}

// 批次 / 波次单号
function historyOrderHay(it) {
  return (String(it.batchOrderNo || '') + ' ' + String(it.waveOrderNo || '')).toLowerCase();
}

// 返回已归档批次：不带 page → 全部（兼容旧调用）；带 page → 服务端筛选 + 分页
function queryHistory(opts) {
  opts = opts || {};
  const items = listHistoryStmt.all().map(function (row) {
    try {
      return Object.assign(JSON.parse(row.data), { archivedAt: Number(row.archived_at) || 0 });
    } catch (e) {
      return null;
    }
  }).filter(Boolean);

  const hasPage = opts.page != null && String(opts.page) !== '';
  if (!hasPage) return { ok: true, items: items };

  const picker = String(opts.picker || '').trim().toLowerCase();
  const packer = String(opts.packer || '').trim().toLowerCase();
  const orderNo = String(opts.orderNo || '').trim().toLowerCase();
  const tunnel = String(opts.tunnel || '').trim().toLowerCase();
  const filtered = items.filter(function (it) {
    if (picker && historyPickerHay(it).indexOf(picker) < 0) return false;
    if (packer && historyPackerHay(it).indexOf(packer) < 0) return false;
    if (orderNo && historyOrderHay(it).indexOf(orderNo) < 0) return false;
    if (tunnel) {
      if (it.packageTunnelNo == null) return false;
      if (String(it.packageTunnelNo).toLowerCase().indexOf(tunnel) < 0) return false;
    }
    return true;
  });

  const pageSize = Math.min(Math.max(parseInt(opts.pageSize, 10) || 100, 1), 500);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.min(Math.max(parseInt(opts.page, 10) || 1, 1), pages);
  const start = (page - 1) * pageSize;
  return {
    ok: true,
    items: filtered.slice(start, start + pageSize),
    total: filtered.length,
    page: page,
    pageSize: pageSize,
    pages: pages
  };
}

module.exports = { queryPackageOrders, queryBatchRelation, queryPickWorkStatus, queryHistory, startBatchPolling, resumeBatchPolling, pollStatus };


