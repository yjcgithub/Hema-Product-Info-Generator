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

// 非生产看板「任务统计」：补货（前/后场互相补 + 后场补后场）、预留、报损、下架等任务的
// 待派工（dispatchTaskCnt）/ 作业中（workingTaskCnt）单数。GET，无需参数，登录态同上。
const TASKSTAT_URL = process.env.UMS_TASKSTAT_URL || 'https://production-board.hemaos.com/nonprodBoard/queryTaskStat';
const TASKSTAT_TTL_MS = 10 * 1000;
const TASKQTY_URL = process.env.UMS_TASKQTY_URL || 'https://production-board.hemaos.com/production/workbench/listTaskQty';
let taskStatCache = { at: 0, data: null };

// 上游任务类型 → 中文标签（未收录的原样展示，避免臆测）
const TASK_LABELS = {
  replenish_back_to_front: '补货（后场补前场）',
  replenish_front_to_back: '补货（前场补后场）',
  replenish_back_to_back: '补货（后场补后场）',
  reserve: '预留',
  destory: '报损',
  supplier_return_event: '供应商退货',
  urgent_expiry_inspection: '紧急临期检查',
  loop_inventory_event: '循环盘点',
  expiry_inspection: '临期检查',
  find_good_item: '找货',
  fifo_front_to_back: '先进先出（前补后）',
  off_shelf: '下架',
  gold_cabinet_move: '金柜移库'
};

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

function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Number(timeoutMs) || TIMEOUT_MS);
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
async function requestUrl(url, method, body, opts) {
  const options = opts || {};
  const timeoutMs = Number(options.timeoutMs) || TIMEOUT_MS;
  const maxAttempts = Math.max(1, Number(options.maxAttempts) || 2);
  const label = '批次单接口';
  let lastError = `${label}请求失败`;
  let lastReason = 'api';
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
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
        }, timeoutMs);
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
    containers: containers,
    // 姓名拼音首字母（输入 yjc 匹配「杨嘉晨」）：供前端本地筛选，避免前端重复内置拼音表
    pickerPy: pinyin.initialsAll(
      toStringArray(it && it.pickDetail)
        .concat(containers.map(function (c) { return c.pickerName; }))
        .join(' ')
    ),
    packerPy: pinyin.initialsAll(String((it && it.packageWorkerName) || '')),
    // 全拼（yangjiachen）：前端 haystack 拼上后，输入全拼也能命中
    pickerSpell: pinyin.spell(
      toStringArray(it && it.pickDetail)
        .concat(containers.map(function (c) { return c.pickerName; }))
        .join(' ')
    ),
    packerSpell: pinyin.spell(String((it && it.packageWorkerName) || ''))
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

// ====== 按商品编码查批次（直接查 UMS 拣货单接口，不扫批次明细）======
// 接口：https://ums.hemaos.com/out/PickOrderManager/listPickOrderForB2C.json?itemCode=...
// 返回的 batchOrderCode 与批次监控的 batchOrderNo 同一套编码，可直接对照 / 打开明细。
const UMS_ITEM_SEARCH_URL = process.env.UMS_ITEM_SEARCH_URL ||
  'https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json';
const UMS_PICK_ORDER_URL = process.env.UMS_PICK_ORDER_URL ||
  'https://ums.hemaos.com/out/PickOrderManager/listPickOrderForB2C.json';
const UMS_ITEM_SEARCH_TTL_MS = 60 * 1000;
const UMS_ITEM_MAX_PAGES = 20;
const umsItemCache = new Map();

// 商品检索：支持商品编码 / 名称 / 条码片段（UMS querySearchItemWithCargoOwner）
const itemSearchCache = new Map();

function mapSearchItem(r) {
  return {
    code: String((r && r.code) || ''),
    name: String((r && r.name) || ''),
    brand: String((r && r.brandName) || ''),
    spec: String((r && r.specification) || ''),
    unit: String((r && (r.inventoryUnit || r.deliveryUnit)) || ''),
    barcode: String((r && r.barcode) || ''),
    status: String((r && r.itemCenterStatus) || '')
  };
}

async function searchItems(q, opts) {
  const options = opts || {};
  const key = String(q || '').trim();
  if (key.length < 2) return { ok: false, reason: 'invalid', message: '至少输入 2 个字符' };
  const now = Date.now();
  if (!options.refresh) {
    const hit = itemSearchCache.get(key.toLowerCase());
    if (hit && now - hit.at < UMS_ITEM_SEARCH_TTL_MS) return Object.assign({ ok: true, cached: true }, hit.data);
  }
  const url = UMS_ITEM_SEARCH_URL + '?searchValue=' + encodeURIComponent(key);
  const res = await requestUrl(url, 'GET', undefined, { timeoutMs: 25000, maxAttempts: 1 });
  if (!res.ok) {
    if (res.reason === 'auth') {
      return { ok: false, reason: 'auth', message: 'UMS 登录态已过期，请在「拣货效率系统」重新同步 Cookie（或等油猴脚本自动同步）后重试' };
    }
    if (res.reason === 'network') return { ok: false, reason: 'network', message: '商品检索接口响应超时，请稍后重试' };
    return res;
  }
  const info = (res.data || {}).info;
  const list = Array.isArray(info) ? info : [];
  const items = list.map(mapSearchItem).filter(function (x) { return !!x.code; });
  const data = {
    query: key,
    total: Number((res.data || {}).total) || items.length,
    items: items,
    fetchedAt: Date.now()
  };
  itemSearchCache.set(key.toLowerCase(), { at: Date.now(), data: data });
  if (itemSearchCache.size > 100) itemSearchCache.delete(itemSearchCache.keys().next().value);
  return Object.assign({ ok: true, cached: false }, data);
}

function cnDate(offsetDays) {
  const d = new Date(Date.now() + 8 * 3600 * 1000 + (offsetDays || 0) * 86400000);
  return d.getUTCFullYear() + '-' +
    String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(d.getUTCDate()).padStart(2, '0');
}

function mapUmsPickOrder(r) {
  const batchNo = String((r && r.batchOrderCode) || '') ||
    (Array.isArray(r && r.batchOrderCodes) && r.batchOrderCodes.length ? String(r.batchOrderCodes[0]) : '');
  return {
    pickOrderNo: String((r && r.code) || ''),
    batchOrderCode: batchNo,
    batchOrderCodes: Array.isArray(r && r.batchOrderCodes) ? r.batchOrderCodes : (batchNo ? [batchNo] : []),
    waveOrderCode: String((r && r.waveOrderCode) || ''),
    pickerName: String((r && (r.operatorName || r.partnerName || r.workNumber)) || ''),
    startTime: String((r && r.startPickingDate) || ''),
    endTime: String((r && r.endPickingDate) || ''),
    lines: r && r.pickLineNum != null ? Number(r.pickLineNum) : null,
    qty: r && r.pickNumber != null ? Number(r.pickNumber) : null,
    partitionText: String((r && r.partitionText) || ''),
    status: r && r.status != null ? String(r.status) : '',
    statusText: String((r && r.statusText) || ''),
    pickOrderType: String((r && r.pickOrderType) || ''),
    hangUp: !!(r && r.isHangPickOrder === true),
    timeout: !!(r && r.pickTimeOutFlag === true),
    containers: Array.isArray(r && r.containerCodes) ? r.containerCodes : (r && r.containerCodeStr ? [String(r.containerCodeStr)] : [])
  };
}

/**
 * 按商品编码查批次：直接查 UMS 拣货单接口，按 batchOrderCode 汇总
 * @param {string} code 商品编码
 * @param {{startDate?:string, endDate?:string, num?:number}} opts
 */
async function searchBatchesByItem(code, opts) {
  const options = opts || {};
  const rawQuery = String(code || '').trim();
  if (!rawQuery) return { ok: false, reason: 'invalid', message: '请输入商品编码或名称' };
  let item = rawQuery;
  let resolvedItem = null;
  let candidates = 0;
  // 条码（扫码枪）：EAN-8/12/13、UPC-14 长度不是商品编码，先检索出真实商品编码
  const isDigits = /^\d+$/.test(rawQuery);
  const barcodeLike = isDigits && [8, 12, 13, 14].indexOf(rawQuery.length) >= 0;
  // 非纯数字（商品名 / 条码片段 / 不完整编码）→ 先检索商品，取最匹配的一条
  if (!/^\d{4,}$/.test(rawQuery) || barcodeLike) {
    const found = await searchItems(rawQuery, { refresh: options.refresh });
    if (!found.ok) return found;
    candidates = found.items.length;
    if (!candidates) return { ok: false, reason: 'notfound', message: '没有找到匹配的商品：' + rawQuery };
    const exact = found.items.filter(function (x) {
      return x.code === rawQuery || x.name === rawQuery || x.barcode === rawQuery;
    })[0];
    const pick = exact || found.items[0];
    item = pick.code;
    resolvedItem = pick;
  }
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(options.startDate || '')) ? String(options.startDate) : cnDate(0);
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(options.endDate || '')) ? String(options.endDate) : cnDate(1);
  const num = Math.min(Math.max(Number(options.num) || 50, 1), 200);
  const key = item + '|' + startDate + '|' + endDate + '|' + num;
  const now = Date.now();
  if (!options.refresh) {
    const hit = umsItemCache.get(key);
    if (hit && now - hit.at < UMS_ITEM_SEARCH_TTL_MS) return Object.assign({ ok: true, cached: true }, hit.data);
  }

  const all = [];
  let total = null;
  let pages = 0;
  for (let index = 0; index < UMS_ITEM_MAX_PAGES; index++) {
    const url = UMS_PICK_ORDER_URL +
      '?pickOperateType=3&pickOrderCode=&externalBatchCode=' +
      '&itemCode=' + encodeURIComponent(item) +
      '&subTaskType=&deliveryCodes=' +
      '&index=' + index + '&num=' + num +
      '&startDate=' + startDate + '&endDate=' + endDate;
    const res = await requestUrl(url, 'GET', undefined, { timeoutMs: 30000, maxAttempts: 1 });
    if (!res.ok) {
      if (res.reason === 'auth') {
        return {
          ok: false, reason: 'auth',
          message: 'UMS 登录态已过期，请在「拣货效率系统」重新同步 Cookie（或等油猴脚本自动同步）后重试'
        };
      }
      if (res.reason === 'network') {
        return { ok: false, reason: 'network', message: 'UMS 接口响应超时，请稍后重试（商品查询较慢时约 5~20 秒）' };
      }
      return res;
    }
    const data = res.data || {};
    const info = data.info || data.result || data;
    const list = Array.isArray(info.list) ? info.list : [];
    pages++;
    if (total == null) {
      total = info.totalNum != null ? Number(info.totalNum) : (data.total != null ? Number(data.total) : list.length);
      total = isFinite(total) ? total : list.length;
    }
    list.forEach(function (r) { all.push(mapUmsPickOrder(r)); });
    if (all.length >= total || list.length < num) break;
  }

  // 按批次号汇总
  const map = {};
  all.forEach(function (r) {
    if (!r.batchOrderCode) return;
    const b = map[r.batchOrderCode] || (map[r.batchOrderCode] = {
      batchOrderCode: r.batchOrderCode,
      waveOrderCode: r.waveOrderCode,
      pickers: [],
      statusTexts: [],
      containers: [],
      pickOrders: [],
      lineTotal: 0,
      qtyTotal: 0,
      startTime: '',
      endTime: '',
      hangUp: false,
      timeout: false
    });
    if (r.pickerName && b.pickers.indexOf(r.pickerName) < 0) b.pickers.push(r.pickerName);
    if (r.statusText && b.statusTexts.indexOf(r.statusText) < 0) b.statusTexts.push(r.statusText);
    (r.containers || []).forEach(function (c) { if (c && b.containers.indexOf(String(c)) < 0) b.containers.push(String(c)); });
    b.lineTotal += Number(r.lines) || 0;
    b.qtyTotal += Number(r.qty) || 0;
    if (r.startTime && (!b.startTime || r.startTime < b.startTime)) b.startTime = r.startTime;
    if (r.endTime && (!b.endTime || r.endTime > b.endTime)) b.endTime = r.endTime;
    if (r.hangUp) b.hangUp = true;
    if (r.timeout) b.timeout = true;
    b.pickOrders.push(r);
  });
  const batches = Object.keys(map).map(function (k) { return map[k]; })
    .sort(function (a, b2) { return String(b2.endTime).localeCompare(String(a.endTime)); });

  // 标注是否还在实时批次列表里（不影响主结果，取不到就全部 false）
  let liveNos = [];
  try {
    const live = await queryPackageOrders({});
    if (live && live.ok) liveNos = (live.items || []).map(function (x) { return x.batchOrderNo; });
  } catch (e) { /* 忽略 */ }
  batches.forEach(function (b) { b.inLive = liveNos.indexOf(b.batchOrderCode) >= 0; });

  const data = {
    itemCode: item,
    query: rawQuery,
    resolvedItem: resolvedItem,
    candidates: candidates,
    startDate: startDate,
    endDate: endDate,
    total: total == null ? all.length : total,
    pages: pages,
    batchCount: batches.length,
    batches: batches,
    fetchedAt: Date.now()
  };
  umsItemCache.set(key, { at: Date.now(), data: data });
  if (umsItemCache.size > 50) umsItemCache.delete(umsItemCache.keys().next().value);
  return Object.assign({ ok: true, cached: false }, data);
}

// ====== 按商品（SKU）查批次（扫描明细，保留给接口调用）======
// 实时批次列表里没有 SKU，只能逐个批次查明细（relationCache 已缓存 30 秒）。
// 为控制上游压力：并发 3、每个请求之间 120ms、单次最多扫 120 个批次，结果缓存 60 秒。
const SKU_SEARCH_TTL_MS = 60 * 1000;
const SKU_SEARCH_MAX_SCAN = 120;
const skuSearchCache = new Map();

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

/**
 * 按商品编码 / 名称查批次（实时批次，扫描明细）
 * @param {string} q 商品编码（纯数字按包含匹配）或名称片段
 * @param {{limit?:number, refresh?:boolean}} opts
 */
async function searchBatchesBySku(q, opts) {
  const options = opts || {};
  const raw = String(q || '').trim();
  if (!raw) return { ok: false, reason: 'invalid', message: '请输入商品编码或名称' };
  if (raw.length < 2) return { ok: false, reason: 'invalid', message: '至少输入 2 个字符' };
  const key = raw.toLowerCase();
  const now = Date.now();
  if (!options.refresh) {
    const hit = skuSearchCache.get(key);
    if (hit && now - hit.at < SKU_SEARCH_TTL_MS) {
      return Object.assign({ ok: true, cached: true }, hit.data);
    }
  }

  const list = await queryPackageOrders({});
  if (!list.ok) return list;
  const all = list.items || [];
  // nos：只扫这些批次（前端把当前筛选结果里的批次号传过来，避免全量扫描）
  const nos = Array.isArray(options.nos)
    ? options.nos.map(function (x) { return String(x || '').trim(); }).filter(Boolean)
    : [];
  const base = nos.length
    ? nos.map(function (no) {
        return all.filter(function (it) { return it.batchOrderNo === no; })[0];
      }).filter(Boolean)
    : all;
  const maxScan = Math.min(base.length, Math.max(1, Number(options.limit) || SKU_SEARCH_MAX_SCAN));
  const targets = base.slice(0, maxScan);
  const items = base;
  const isNum = /^\d+$/.test(raw);

  const matched = [];
  const matchedSet = {};
  const queue = targets.slice();
  let scanned = 0;
  let failed = 0;

  async function worker() {
    while (queue.length) {
      const it = queue.shift();
      if (!it) break;
      try {
        const r = await queryBatchRelation(it.batchOrderNo);
        scanned++;
        if (!r.ok) { failed++; }
        else {
          const hitPickOrders = [];
          (r.data.pickOrders || []).forEach(function (po) {
            const skus = (po.skus || []).filter(function (s) {
              if (!s) return false;
              if (isNum) return String(s.code || '').indexOf(raw) >= 0;
              return String(s.code || '').indexOf(raw) >= 0 ||
                String(s.name || '').toLowerCase().indexOf(key) >= 0;
            });
            if (skus.length) {
              hitPickOrders.push({
                pickOrderNo: po.pickOrderNo,
                pickerName: po.pickerName,
                statusText: po.statusText,
                status: po.status,
                areaName: po.areaName,
                skus: skus
              });
            }
          });
          if (hitPickOrders.length && !matchedSet[it.batchOrderNo]) {
            matchedSet[it.batchOrderNo] = true;
            matched.push({
              batchOrderNo: it.batchOrderNo,
              status: it.status,
              statusText: it.statusText,
              optTime: it.optTime,
              packageWorkerName: it.packageWorkerName,
              packageTunnelNo: it.packageTunnelNo,
              pickOrders: hitPickOrders
            });
          }
        }
      } catch (e) {
        failed++;
      }
      await sleep(120);
    }
  }

  await Promise.all([worker(), worker(), worker()]);

  // 按实时列表原顺序输出，便于和表格对照
  const order = {};
  targets.forEach(function (it, i) { order[it.batchOrderNo] = i; });
  matched.sort(function (a, b) { return (order[a.batchOrderNo] || 0) - (order[b.batchOrderNo] || 0); });

  const data = {
    query: raw,
    total: items.length,
    scannedScope: nos.length ? 'filtered' : 'all',
    scanned: scanned,
    failed: failed,
    truncated: items.length > maxScan,
    matchedCount: matched.length,
    matched: matched,
    fetchedAt: Date.now()
  };
  skuSearchCache.set(key, { at: Date.now(), data: data });
  if (skuSearchCache.size > 50) skuSearchCache.delete(skuSearchCache.keys().next().value);
  return Object.assign({ ok: true, cached: false }, data);
}

// ====== 后端定时拉取 + 历史批次归档 ======
// 页面关闭后仍持续获取：定时刷新上游列表，把「上一轮存在、本轮消失」的批次快照写入 SQLite
const dbMod = require('./db');
const db = dbMod.db;
const getMeta = dbMod.getMeta;
const setMeta = dbMod.setMeta;
const historyDb = require('./history-db');
const ums = require('./hema-ums');
const pinyin = require('./pinyin');

// 一次性迁移：老版本把 batch_history 建在 data.db，这里搬到 history.db 并删掉旧表
(function migrateHistoryOnce() {
  const r = historyDb.migrateFrom(db);
  if (r.error) console.warn('[batch] 历史批次迁移失败：' + r.error);
  else if (r.moved) console.log('[batch] 已把 ' + r.moved + ' 条历史批次迁移到独立库 ' + historyDb.dbFile);
}());
const POLL_INTERVAL_MS = Math.max(10000, parseInt(process.env.BATCH_POLL_INTERVAL_MS, 10) || 30 * 1000);
const AUTH_FAIL_POLL_INTERVAL_MS = 60 * 60 * 1000; // cookie 失效后降频为 1 小时一次
const AUTH_DISABLE_AFTER_MS = 24 * 60 * 60 * 1000; // 失效持续 1 天则停止获取，需手动开启
const POLL_DISABLED_BY_ENV = process.env.BATCH_POLL_DISABLED === '1';
// 历史批次存在独立库 history.db，保留 3 天（按归档时间滚动清理），由前端分页展示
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
// 写入独立库 history.db（与主库 data.db 分开）
const archiveTx = function (list, archivedAt) {
  const pairs = list
    .filter(function (it) { return it && it.batchOrderNo; })
    .map(function (it) { return [String(it.batchOrderNo), JSON.stringify(it)]; });
  if (pairs.length) historyDb.upsertMany(pairs, archivedAt);
};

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

// ====== 历史批次保留期：默认 3 天，每小时按归档时间滚动清理一次 ======
const HISTORY_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
let historyPruneTimer = null;

function pruneHistoryOnce() {
  try {
    const removed = historyDb.prune(Date.now());
    if (removed) {
      console.log('[batch] 历史批次已清理 ' + removed + ' 条（保留 ' + historyDb.keepDays + ' 天）');
    }
    return removed;
  } catch (err) {
    console.error('[batch] 清理历史批次失败：' + err.message);
    return 0;
  }
}

function scheduleHistoryPrune() {
  pruneHistoryOnce();   // 启动先清一次，把过期数据尽早腾掉
  if (historyPruneTimer) return;
  historyPruneTimer = setInterval(pruneHistoryOnce, HISTORY_PRUNE_INTERVAL_MS);
  if (historyPruneTimer.unref) historyPruneTimer.unref();
  console.log('[batch] 历史批次存于 ' + historyDb.dbFile + '，保留 ' + historyDb.keepDays +
    ' 天（当前 ' + historyDb.count() + ' 条）');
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
  // 预热 UMS cookie：夜间不轮询时，按商品查批次等手动查询就不用再等一次冷启动
  getCookies().catch(function () { /* 失败不阻塞启动，真正查询时会重试 */ });
  scheduleHistoryPrune(); // 历史清理与拉取开关无关，始终按保留期执行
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
  // 历史批次补全队列（每 1~2 分钟补一条；没有待补记录时只空转、不请求上游）
  try { startHistoryBackfill(); } catch (e) { /* 忽略 */ }
}

// 合流情况：优先上游 mergeType（back / front / hang），缺失时按容器分区名推断
function mergeInfoOf(it) {
  const type = String((it && it.mergeType) || '');
  if (type === 'back') return { code: 'back', label: '纯后场' };
  if (type === 'front') return { code: 'front', label: '纯前场' };
  if (type === 'hang') return { code: 'hang', label: '合流' };
  const names = (Array.isArray(it && it.containers) ? it.containers : [])
    .map(function (c) { return (c && c.partitionName) || ''; }).join(' ');
  if (!names) return { code: '', label: '--' };
  const hasFront = names.indexOf('前场') >= 0;
  const hasBack = names.indexOf('后场') >= 0;
  if (hasFront && hasBack) return { code: 'hang', label: '合流' };
  if (hasFront) return { code: 'front', label: '纯前场' };
  if (hasBack) return { code: 'back', label: '纯后场' };
  return { code: '', label: '--' };
}

// 历史批次筛选（与脚本端历史批次的筛选口径一致）
// 拣货员：容器拣货人 / 待拣货与拣货中的派单文案，不含打包人
function historyPickerHay(it) {
  const names = (Array.isArray(it.containers) ? it.containers : []).map(function (c) {
    return (c && c.pickerName) || '';
  });
  const hay = names
    .concat(Array.isArray(it.pickArea) ? it.pickArea : [])            // 待拣货列
    .concat(Array.isArray(it.pickDetail) ? it.pickDetail : [])        // 拣货中列
    .concat(Array.isArray(it.pickPartitionDesc) ? it.pickPartitionDesc : [])  // 对应拣货容器列
    .join(' ');
  // 追加拼音首字母：「杨嘉晨」→ yjc，输入 yjc 也能命中
  return (hay + ' ' + pinyin.initialsAll(hay)).toLowerCase();
}

// 打包人：仅打包人员字段
function historyPackerHay(it) {
  const name = String(it.packageWorkerName || '');
  // 追加拼音首字母（输入 zl 匹配「赵磊」）
  return (name + ' ' + pinyin.initialsAll(name)).toLowerCase();
}

// 批次 / 波次单号
function historyOrderHay(it) {
  return (String(it.batchOrderNo || '') + ' ' + String(it.waveOrderNo || '')).toLowerCase();
}

// 容器号：容器编码（X000746）+「对应拣货容器 / 待拣货 / 拣货中」文案里的容器号，
// 输入尾号即可命中（前端会把开头固定的 X 去掉再传）
function historyContainerHay(it) {
  const codes = (Array.isArray(it.containers) ? it.containers : []).map(function (c) {
    return (c && c.containerCode) || '';
  });
  const hay = codes
    .concat(Array.isArray(it.pickPartitionDesc) ? it.pickPartitionDesc : [])
    .concat(Array.isArray(it.pickArea) ? it.pickArea : [])
    .concat(Array.isArray(it.pickDetail) ? it.pickDetail : [])
    .join(' ');
  return hay.toLowerCase();
}

// 东八区日期边界：day=YYYY-MM-DD（缺省=今天），并夹在保留期内
const HISTORY_TZ_OFFSET = 8 * 3600 * 1000;
const HISTORY_DAY_MS = 24 * 3600 * 1000;

function toDayKey(ms) {
  const d = new Date(Number(ms) + HISTORY_TZ_OFFSET);
  return d.getUTCFullYear() + '-' +
    String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(d.getUTCDate()).padStart(2, '0');
}

function historyDayRange(dayStr) {
  const now = Date.now();
  const t = new Date(now + HISTORY_TZ_OFFSET);
  const todayStart = Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()) - HISTORY_TZ_OFFSET;
  const earliest = todayStart - (historyDb.keepDays - 1) * HISTORY_DAY_MS;   // 保留期内的最早一天
  let start = todayStart;
  const s = String(dayStr || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - HISTORY_TZ_OFFSET;
    if (isFinite(d)) start = d;
  }
  if (start > todayStart) start = todayStart;
  if (start < earliest) start = earliest;
  return { from: start, to: start + HISTORY_DAY_MS, day: toDayKey(start) };
}

// 滑道匹配：先按「精确 + 数字等价」（010 与 10 等价），全都没命中才降级为包含匹配，
// 避免输入「1」时把 10~19、21 全带出来；但表里写的是「A-01」而只输入「01」时也能命中
function tunnelValueOf(it) {
  if (!it || it.packageTunnelNo == null) return '';
  return String(it.packageTunnelNo).trim().toLowerCase();
}

function tunnelExactMatch(value, q) {
  if (!value) return false;
  if (value === q) return true;
  return !isNaN(Number(value)) && !isNaN(Number(q)) && Number(value) === Number(q);
}

// 返回已归档批次：默认只给「当天」；带 day=YYYY-MM-DD 才调取其它天（限保留期内）
// 不带 page → 该天全部（兼容旧调用）；带 page → 服务端筛选 + 分页
function queryHistory(opts) {
  opts = opts || {};
  const range = historyDayRange(opts.day);
  const nos = Array.isArray(opts.nos)
    ? opts.nos.map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 500)
    : [];
  // 带 nos（按商品查到的批次号）时跨全部保留天数取数，不再受「归档日期」限制
  const rows = nos.length ? historyDb.listAll() : historyDb.listRange(range.from, range.to);
  const items = rows.map(function (row) {
    try {
      return Object.assign(JSON.parse(row.data), { archivedAt: Number(row.archived_at) || 0 });
    } catch (e) {
      return null;
    }
  }).filter(Boolean);

  const picker = String(opts.picker || '').trim().toLowerCase();
  const packer = String(opts.packer || '').trim().toLowerCase();
  const orderNo = String(opts.orderNo || '').trim().toLowerCase();
  const tunnel = String(opts.tunnel || '').trim().toLowerCase();
  // 容器号：去掉可能带上的 X 前缀（X000746 → 000746），按包含匹配
  const container = String(opts.container || '').trim().toLowerCase().replace(/^x+/, '');
  // 合流情况：back 纯后场 / front 纯前场 / hang 合流（空=全部）
  const merge = String(opts.merge || '').trim().toLowerCase();

  // 注意：筛选要在「有没有 page」之前做，否则不带 page 的调用会绕过筛选
  let filtered = items.filter(function (it) {
    if (picker && historyPickerHay(it).indexOf(picker) < 0 && !pinyin.match(historyPickerHay(it), picker)) return false;
    if (packer && historyPackerHay(it).indexOf(packer) < 0 && !pinyin.match(historyPackerHay(it), packer)) return false;
    if (orderNo && historyOrderHay(it).indexOf(orderNo) < 0) return false;
    if (container && historyContainerHay(it).indexOf(container) < 0) return false;
    if (merge && mergeInfoOf(it).code !== merge) return false;
    return true;
  });
  if (nos.length) {
    const set = {};
    nos.forEach(function (no) { set[no] = true; });
    filtered = filtered.filter(function (it) { return !!set[String(it.batchOrderNo)]; });
  }
  if (tunnel) {
    const exact = filtered.filter(function (it) { return tunnelExactMatch(tunnelValueOf(it), tunnel); });
    filtered = exact.length ? exact : filtered.filter(function (it) {
      return tunnelValueOf(it).indexOf(tunnel) >= 0;
    });
  }

  const hasPage = opts.page != null && String(opts.page) !== '';
  if (!hasPage) {
    return { ok: true, items: filtered, total: filtered.length, day: range.day, from: range.from, to: range.to, days: historyDb.dayCounts() };
  }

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
    pages: pages,
    day: range.day,
    from: range.from,
    to: range.to,
    days: historyDb.dayCounts()
  };
}

// ====== 历史批次补全（从「批次单接口」补打包人等缺失字段）======
// 打包人只出现在实时批次列表（getPackageOrderBatchList）里，归档快照可能为空；
// 这里用队列慢慢补：每 1~2 分钟取一条待补记录，与当前实时列表按批次号匹配
// （不比较「最后状态」，也不改状态 / 归档时间），命中就补空字段。
const BACKFILL_MIN_DELAY_MS = 60 * 1000;
const BACKFILL_MAX_DELAY_MS = 120 * 1000;
const BACKFILL_MAX_ATTEMPTS = 2;
const backfillState = {
  timer: null,
  running: false,
  startedAt: 0,
  lastAt: 0,
  lastResult: '',
  filled: 0,
  tried: 0,
  attempts: new Map(),   // batchOrderNo -> { tries, at, result }（避免对永远查不到的批次死循环）
  lastNo: '',            // 最近处理过的批次号
  stopRequested: false
};

// 只补「最近归档」的批次：默认今天 0 点（东八区）之后归档的；BACKFILL_WINDOW_HOURS>0 时按「最近 N 小时」
const BACKFILL_WINDOW_HOURS = Math.max(0, Number(process.env.BACKFILL_WINDOW_HOURS || 0)) || 0;
function backfillWindowStart(nowMs) {
    const now = Number(nowMs || Date.now());
    if (BACKFILL_WINDOW_HOURS > 0) return now - BACKFILL_WINDOW_HOURS * 3600 * 1000;
    const cn = now + 8 * 3600 * 1000;
    return Math.floor(cn / 86400000) * 86400000 - 8 * 3600 * 1000;
}

// 纯后场批次不补全（打包在生产端不产生打包单，补也补不到，直接跳过省队列时间）
function isBackOnly(it) {
  try {
    return mergeInfoOf(it).code === 'back';
  } catch (e) {
    return false;
  }
}

// 纯后场的「打包人」就是拣货人：优先容器上的 pickerName，退回 pickDetail 文案（"分区-姓名-已拣x分"）
function pickerOf(it) {
    const names = [];
    const push = function (v) {
        const n = String(v || '').trim();
        if (n && names.indexOf(n) < 0) names.push(n);
    };
    (Array.isArray(it && it.containers) ? it.containers : []).forEach(function (c) { push(c && c.pickerName); });
    if (!names.length) {
        (Array.isArray(it && it.pickDetail) ? it.pickDetail : []).forEach(function (line) {
            const parts = String(line || '').split('-');
            if (parts.length >= 2) push(parts[1]);
        });
    }
    return names.join('、');
}

// 纯后场批次：不用打包单接口，直接用拣货人当打包人（批量、无网络请求）
function fillBackPickers(limit) {
    let rows = [];
    try { rows = historyDb.listAll(); } catch (e) { return 0; }
    let filled = 0;
    const cap = Math.max(1, Math.min(500, Number(limit) || 300));
    for (let i = 0; i < rows.length && filled < cap; i++) {
        let it = null;
        try { it = JSON.parse(rows[i].data); } catch (e) { continue; }
        if (!it || !it.batchOrderNo) continue;
        if ((Number(rows[i].archived_at) || 0) < backfillWindowStart()) continue;   // 只补最近归档的
        if (hasRealPacker(it)) continue;       // 「（未领取）」也算没领到，继续补
        if (isCancelled(it)) continue;         // 已取消批次不补
        if (!isBackOnly(it)) continue;
        const picker = pickerOf(it);
        if (!picker) continue;
        it.packageWorkerName = picker;
        it.backfilledAt = Date.now();
        it.backfillSource = 'picker';
        try { historyDb.updateData(String(it.batchOrderNo), JSON.stringify(it)); filled++; } catch (e) { /* 忽略单条失败 */ }
    }
    return filled;
}

// 打包人是否「已真正领到」：空、或只有「（未领取）」都算未领，需要补全
function hasRealPacker(it) {
    const v = String((it && it.packageWorkerName) || '').trim();
    if (!v) return false;
    if (/未领取/.test(v)) return false;
    return true;
}

// 已取消批次不补全（取消单不再产生打包数据，补也补不到，直接跳过）
function isCancelled(it) {
    const code = String((it && it.status) || '').toLowerCase();
    if (code === 'cancel' || code === 'cancelled') return true;
    return String((it && it.statusText) || '').indexOf('取消') >= 0;
}

// 东八区 YYYY-MM-DD（打包单接口按天查）
function umsDayKey(ms) {
  const d = new Date(Number(ms || Date.now()) + 8 * 3600 * 1000);
  return d.getUTCFullYear() + '-' +
    String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(d.getUTCDate()).padStart(2, '0');
}

// 待补全的历史行：缺打包人、且尝试次数未超上限
function pendingBackfillRows() {
  const out = [];
  let rows = [];
  try { rows = historyDb.listAll(); } catch (e) { return out; }
  rows.forEach(function (row) {
    let it = null;
    try { it = JSON.parse(row.data); } catch (e) { return; }
    if (!it || !it.batchOrderNo) return;
    if ((Number(row.archived_at) || 0) < backfillWindowStart()) return;   // 只补最近归档的
    if (hasRealPacker(it)) return;             // 「（未领取）」也当作缺打包人
    // 纯后场：打包人 = 拣货人，由 fillBackPickers 直接写，不走打包单接口
    if (isBackOnly(it)) return;
    if (isCancelled(it)) return;               // 已取消批次不补
    const no = String(it.batchOrderNo);
    const meta = backfillState.attempts.get(no);
    const tries = (meta && meta.tries) || 0;
    if (tries >= BACKFILL_MAX_ATTEMPTS) return;
    out.push({ no: no, item: it, tries: tries, meta: meta || null, archivedAt: Number(row.archived_at) || 0 });
  });
  // 归档越久越先补（先补最近消失的，命中率更高）
  out.sort(function (a, b) { return (b.item.archivedAt || 0) - (a.item.archivedAt || 0); });
  return out;
}

// 补一条：拉一次实时列表，按批次号匹配后只补空字段
async function backfillOnce() {
  if (backfillState.running) return { ok: false, reason: 'busy', message: '正在补全上一条' };
  const pending = pendingBackfillRows();
  if (!pending.length) {
    backfillState.lastResult = '没有待补全的记录';
    return { ok: true, skipped: true, pending: 0 };
  }
  const target = pending[0];
  backfillState.running = true;
  backfillState.tried += 1;
  // 按归档日期查打包单接口（一次一条，队列节流）
  const day = target.archivedAt ? umsDayKey(target.archivedAt) : umsDayKey(Date.now());
  try {
    const res = await ums.queryB2cBatchOrder(target.no, { day: day });
    if (!res || res.ok === false) {
      backfillState.lastResult = '打包单接口失败：' + ((res && res.message) || (res && res.reason) || '');
      return { ok: false, reason: (res && res.reason) || 'api', message: backfillState.lastResult };
    }
    if (!res.found) {
      const tries = ((backfillState.attempts.get(target.no) || {}).tries || 0) + 1;
      backfillState.attempts.set(target.no, { tries: tries, at: Date.now(), result: '打包单接口没有该批次' });
      backfillState.lastNo = target.no;
      backfillState.lastResult = '打包单接口没有 ' + target.no + '（' + day + '，第 ' + tries + '/' + BACKFILL_MAX_ATTEMPTS + ' 次，跳过）';
      return { ok: true, filled: false, no: target.no };
    }
    const hit = res.item || {};
    const merged = Object.assign({}, target.item);
    const gotPacker = String(hit.operatorName || '').trim();
    if (!gotPacker) {
      const tries = ((backfillState.attempts.get(target.no) || {}).tries || 0) + 1;
      backfillState.attempts.set(target.no, { tries: tries, at: Date.now(), result: '打包单里打包人为空' });
      backfillState.lastNo = target.no;
      backfillState.lastResult = target.no + ' 在打包单里但打包人为空（第 ' + tries + '/' + BACKFILL_MAX_ATTEMPTS + ' 次）';
      return { ok: true, filled: false, no: target.no };
    }
    merged.packageWorkerName = gotPacker;
    if (merged.packageTunnelNo == null && hit.slideway && hit.slideway !== '--') {
      merged.packageTunnelNo = /^\d+$/.test(hit.slideway) ? Number(hit.slideway) : hit.slideway;
    }
    merged.backfilledAt = Date.now();
    merged.backfillSource = 'ums-b2c';
    historyDb.updateData(target.no, JSON.stringify(merged));
    backfillState.attempts.delete(target.no);
    backfillState.lastNo = target.no;
    backfillState.filled += 1;
    backfillState.lastResult = '已补全 ' + target.no + ' 打包人：' + gotPacker + '（' + day + '）';
    return { ok: true, filled: true, no: target.no, packageWorkerName: gotPacker };
  } finally {
    backfillState.running = false;
    backfillState.lastAt = Date.now();
  }
}

function nextBackfillDelay() {
  return BACKFILL_MIN_DELAY_MS + Math.floor(Math.random() * (BACKFILL_MAX_DELAY_MS - BACKFILL_MIN_DELAY_MS + 1));
}

function scheduleBackfill(delay) {
  if (backfillState.stopRequested) return;
  if (backfillState.timer) clearTimeout(backfillState.timer);
  backfillState.timer = setTimeout(async function () {
    backfillState.timer = null;
    try {
      if (!backfillState.stopRequested && !pollDisabled) await backfillOnce();
    } catch (err) {
      backfillState.lastResult = '补全失败：' + err.message;
    }
    scheduleBackfill(nextBackfillDelay());
  }, Number(delay) || nextBackfillDelay());
  if (backfillState.timer.unref) backfillState.timer.unref();
}

function startHistoryBackfill(opts) {
  const options = opts || {};
  backfillState.stopRequested = false;
  if (!backfillState.startedAt) backfillState.startedAt = Date.now();
  if (backfillState.timer) return historyBackfillStatus();
  try { fillBackPickers(300); } catch (e) { /* 忽略 */ }
  scheduleBackfill(options.immediate ? 1000 : nextBackfillDelay());
  console.log('[batch] 历史批次补全队列已启动（每 1~2 分钟补一条，待补 ' + pendingBackfillRows().length + ' 条）');
  return historyBackfillStatus();
}

function stopHistoryBackfill() {
  backfillState.stopRequested = true;
  if (backfillState.timer) {
    clearTimeout(backfillState.timer);
    backfillState.timer = null;
  }
  return historyBackfillStatus();
}

function historyBackfillStatus() {
  // 纯后场：打包人 = 拣货人，直接本地写（不发请求），每次查状态先补一批
  try { fillBackPickers(300); } catch (e) { /* 忽略 */ }
  // 自愈：进程重启 / 定时器意外丢失时，只要有待补记录且没被手动暂停，就自动续上
  if (!backfillState.stopRequested && !backfillState.timer && !backfillState.running) {
    try { if (pendingBackfillRows().length) scheduleBackfill(nextBackfillDelay()); } catch (e) { /* 忽略 */ }
  }
  let pending = 0;
  try { pending = pendingBackfillRows().length; } catch (e) { pending = 0; }
  const stat = backfillRowStats();
  return {
    ok: true,
    active: !!backfillState.timer,
    running: backfillState.running,
    startedAt: backfillState.startedAt || 0,
    lastAt: backfillState.lastAt || 0,
    lastResult: backfillState.lastResult || '',
    filled: backfillState.filled || 0,
    tried: backfillState.tried || 0,
    pending: pending,
    filledTotal: stat.filled,
    skipped: stat.skipped,
    backOnly: stat.backOnly,
    backNoPicker: stat.backNoPicker,
    pickerFilled: stat.pickerFilled,
    // 未补全 = 仍缺打包人的总条数（待接口补 + 尝试用尽 + 纯后场无拣货人）
    // 未补全只算「还能补的」：补不了的（纯后场无拣货人 / 尝试用尽）默认隐藏、不计入
    missing: Math.max(0, (stat.noPacker || 0) - (stat.backNoPicker || 0) - (stat.skipped || 0)),
    unfillable: (stat.backNoPicker || 0) + (stat.skipped || 0),
    windowStart: backfillWindowStart(),
    windowHours: BACKFILL_WINDOW_HOURS,
    olderMissing: stat.olderMissing || 0,
    total: stat.total,
    maxAttempts: BACKFILL_MAX_ATTEMPTS,
    lastNo: backfillState.lastNo || '',
    intervalSec: Math.round(BACKFILL_MIN_DELAY_MS / 1000) + '~' + Math.round(BACKFILL_MAX_DELAY_MS / 1000)
  };
}

// 统计：总归档数 / 已补全（有 backfilledAt）/ 已放弃（尝试次数用尽且仍缺打包人）
function backfillRowStats() {
  let rows = [];
  try { rows = historyDb.listAll(); } catch (e) { return { total: 0, filled: 0, skipped: 0, backOnly: 0, backNoPicker: 0, pickerFilled: 0, noPacker: 0, olderMissing: 0 }; }
  let total = 0, filled = 0, skipped = 0, backOnly = 0, backNoPicker = 0, pickerFilled = 0, noPacker = 0, olderMissing = 0;
  rows.forEach(function (row) {
    let it = null;
    try { it = JSON.parse(row.data); } catch (e) { return; }
    if (!it || !it.batchOrderNo) return;
    total++;
    const hasPacker = hasRealPacker(it);
    const cancelled = isCancelled(it);
    const inWindow = (Number(row.archived_at) || 0) >= backfillWindowStart();
    if (!hasPacker && !cancelled) {
      if (inWindow) noPacker++;
      else olderMissing++;
    }
    if (it.backfilledAt && hasPacker) {
      filled++;
      if (it.backfillSource === 'picker') pickerFilled++;
      return;
    }
    if (!hasPacker && !cancelled && inWindow && isBackOnly(it)) {
      backOnly++;
      if (!pickerOf(it)) backNoPicker++;
      return;
    }
    if (!hasPacker) {
      const meta = backfillState.attempts.get(String(it.batchOrderNo));
      if (!cancelled && inWindow && meta && meta.tries >= BACKFILL_MAX_ATTEMPTS) skipped++;
    }
  });
  return { total: total, filled: filled, skipped: skipped, backOnly: backOnly, backNoPicker: backNoPicker, pickerFilled: pickerFilled, noPacker: noPacker, olderMissing: olderMissing };
}

// 弹出页用：待补全 / 已补全 明细（内存里的尝试次数 + 归档快照）
function historyBackfillRows(kind, offset, limit) {
  const want = kind === 'filled' ? 'filled' : 'pending';
  const off = Math.max(0, Number(offset) || 0);
  const lim = Math.max(1, Math.min(200, Number(limit) || 50));
  let rows = [];
  try { rows = historyDb.listAll(); } catch (e) { rows = []; }
  const items = [];
  rows.forEach(function (row) {
    let it = null;
    try { it = JSON.parse(row.data); } catch (e) { return; }
    if (!it || !it.batchOrderNo) return;
    const no = String(it.batchOrderNo);
    const hasPacker = hasRealPacker(it);
    const meta = backfillState.attempts.get(no) || null;
    const tries = (meta && meta.tries) || 0;
    if (want === 'filled') {
      if (!(it.backfilledAt && hasPacker)) return;
    } else {
      if (hasPacker) return;
      if ((Number(row.archived_at) || 0) < backfillWindowStart()) return;   // 只看最近归档的
      if (isCancelled(it)) return;              // 已取消批次不补全
      // 纯后场无拣货人 / 尝试用尽：补不了，默认隐藏、不计入统计
      if (isBackOnly(it) && !pickerOf(it)) return;
      if (tries >= BACKFILL_MAX_ATTEMPTS) return;
    }
    items.push({
      batchOrderNo: no,
      waveOrderNo: String(it.waveOrderNo || ''),
      status: String(it.status || ''),
      statusText: String(it.statusText || ''),
      mergeType: String(it.mergeType || ''),
      packageWorkerName: String(it.packageWorkerName || ''),
      archivedAt: Number(row.archived_at) || 0,
      backfilledAt: Number(it.backfilledAt) || 0,
      tries: tries,
      lastTryAt: (meta && meta.at) || 0,
      lastResult: (meta && meta.result) || '',
      fillable: want === 'filled' ? true : true
    });
  });
  items.sort(function (a, b) {
    if (want !== 'filled') {
      const fa = a.fillable === false ? 1 : 0;
      const fb = b.fillable === false ? 1 : 0;
      if (fa !== fb) return fa - fb;             // 可补的在前
    }
    const ka = want === 'filled' ? a.backfilledAt : a.archivedAt;
    const kb = want === 'filled' ? b.backfilledAt : b.archivedAt;
    return kb - ka;
  });
  return { ok: true, kind: want, total: items.length, offset: off, limit: lim, items: items.slice(off, off + lim) };
}

/**
 * 任务超时标记（production-board 工作台 /production/workbench/listTaskQty）
 * POST {} → result.data.itemTasks[]：{ label, detailRequestType, overtime, highlight, taskList }
 * 返回 { [detailRequestType]: { label, overtime, counts } }
 */
async function queryTaskQty() {
  const r = await requestUrl(TASKQTY_URL, 'POST', {}, { maxAttempts: 2, timeoutMs: 10000 });
  if (!r.ok) return null;
  const d = (r.data && ((r.data.result && r.data.result.data) || r.data.data)) || {};
  const list = Array.isArray(d.itemTasks) ? d.itemTasks : [];
  const map = {};
  list.forEach(function (it) {
    if (!it || !it.detailRequestType) return;
    map[String(it.detailRequestType)] = {
      label: String(it.label || ''),
      overtime: it.overtime === true,
      highlight: it.highlight === true,
      counts: (Array.isArray(it.taskList) ? it.taskList : []).map(function (t) {
        return { title: String(t.title || ''), value: Number(t.taskCnt && t.taskCnt.value) || 0 };
      })
    };
  });
  return map;
}

/**
 * 非生产看板任务统计（补货 / 预留 / 后场补后场等）
 * 上游：GET {TASKSTAT_URL} → data.stat.{任务类型}.{dispatchTaskCnt, workingTaskCnt}
 * @param {boolean} refresh 忽略 10 秒缓存
 * @returns {Promise<{ok:boolean, items?:Array, summary?:object, message?:string}>}
 */
async function queryTaskStat(refresh) {
  if (!refresh && taskStatCache.data && Date.now() - taskStatCache.at < TASKSTAT_TTL_MS) {
    return taskStatCache.data;
  }
  const [r, qtyMap] = await Promise.all([
    requestUrl(TASKSTAT_URL, 'GET', undefined, { maxAttempts: 3, timeoutMs: 12000 }),
    queryTaskQty().catch(function () { return null; })
  ]);
  if (!r.ok) {
    return { ok: false, reason: r.reason || 'api', message: r.message || '任务统计接口查询失败' };
  }
  const body = (r.data && r.data.data) || {};
  const stat = body.stat || {};
  const num = function (v) { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const items = Object.keys(stat).map(function (key) {
    const it = stat[key] || {};
    const qty = (qtyMap && qtyMap[key]) || null;
    return {
      key: key,
      label: TASK_LABELS[key] || key,
      dispatch: num(it.dispatchTaskCnt),
      working: num(it.workingTaskCnt),
      total: num(it.dispatchTaskCnt) + num(it.workingTaskCnt),
      overtime: !!(qty && qty.overtime),
      qtyLabel: qty ? qty.label : ''
    };
  });
  const byKey = {};
  items.forEach(function (it) { byKey[it.key] = it; });
  const pick = function (k) { return byKey[k] || { dispatch: 0, working: 0, total: 0 }; };
  const sumOf = function (keys) {
    return keys.reduce(function (acc, k) {
      const it = pick(k);
      acc.dispatch += it.dispatch;
      acc.working += it.working;
      acc.total += it.total;
      return acc;
    }, { dispatch: 0, working: 0, total: 0 });
  };
  const out = {
    ok: true,
    at: Date.now(),
    merchantCode: body.merchantCode || MERCHANT_CODE,
    shopCode: body.shopCode || SHOP_CODE,
    items: items,
    summary: {
      // 「补货」只统计后场补前场（replenish_back_to_front）；前补后 / 后补后单独列
      replenish: pick('replenish_back_to_front'),
      replenishFrontToBack: pick('replenish_front_to_back'),
      backToBack: pick('replenish_back_to_back'),
      reserve: pick('reserve'),
      others: items.filter(function (it) { return !/^replenish_/.test(it.key) && it.key !== 'reserve'; })
    }
  };
  taskStatCache = { at: Date.now(), data: out };
  return out;
}

module.exports = {
  queryPackageOrders, queryBatchRelation, queryPickWorkStatus, queryHistory, queryTaskStat, mergeInfoOf,
  backfillOnce, startHistoryBackfill, stopHistoryBackfill, historyBackfillStatus, historyBackfillRows,
  searchBatchesBySku, searchBatchesByItem, searchItems,
  startBatchPolling, resumeBatchPolling, pollStatus,
  // 供 hema-staff（班组工作状态）复用同一套 cookie / xsrf / 主备账号逻辑
  requestUrl,
  batchConfig: { base: BATCH_BASE, origin: BATCH_ORIGIN, referer: BATCH_REFERER, shopCode: SHOP_CODE, merchantCode: MERCHANT_CODE }
};


