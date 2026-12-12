/**
 * hema-staff.js - 班组工作状态 / 派工回收指标（production-board 生产看板）
 *
 * 上游（与批次单共用登录态）：
 *   POST {BATCH_BASE}/getDispatchRecoverIndicators  {}                        → 店铺参数 + staffList
 *   POST {BATCH_BASE}/getWorkerStatusInfo  {groupCompanyUserId, ...}          → 单人状态（status: 1 工作中 / 0 小休）
 *   POST {BATCH_BASE}/adjustWorkerState    {..., userState}                    → 0 小休 / 1 工作中
 *
 * 非生产状态（data-fucker 看板，同一套登录态）：
 *   POST https://data-fucker.hemaos.com/productionBoard/queryStaffConfig
 *        {groupCompanyUserIdList:[],statusList:[],taskTypeList:[]}  → 全员当前状态 + 状态时长 + 最后工种
 *   GET  https://data-fucker.hemaos.com/productionBoard/queryStaffStatus   → 按工种分组的人员（有任务的人）
 *
 * 说明：
 *   - cookie / xsrf-token / 主备账号切换全部复用 hema-batch 的 requestUrl；
 *   - staffList 每 10 秒缓存，避免多台设备重复打上游；状态修改成功后清空缓存；
 *   - userState 与 getWorkerStatusInfo 的 status 同义不同名，别写反（0=小休）。
 */
const { requestUrl, batchConfig } = require('./hema-batch');
const { db } = require('./db');

// 上游状态码 → 中文（未收录的原样展示，不臆测）
const STATUS_TEXT = {
  working: '作业中',
  packing: '打包中',
  pai_and_not_confirm: '派单未领取',
  pai_and_receive: '派单已领取',
  resting: '空闲',
  not_working: '小休'
};
// 列表排序：作业中 → 派单未领取 → 空闲 → 小休
const STATUS_ORDER = {
  working: 0,
  packing: 1,
  pai_and_not_confirm: 2,
  pai_and_receive: 2,
  resting: 3,
  not_working: 4
};

const CACHE_TTL_MS = 10 * 1000;          // 上游结果内存缓存

// ====== 非生产状态（queryStaffConfig / queryStaffStatus）======
const NONPROD_CONFIG_URL = process.env.STAFF_CONFIG_URL || 'https://data-fucker.hemaos.com/productionBoard/queryStaffConfig';
const NONPROD_STATUS_URL = process.env.STAFF_STATUS_URL || 'https://data-fucker.hemaos.com/productionBoard/queryStaffStatus';
const NONPROD_CACHE_TTL_MS = 15 * 1000;   // 非生产状态缓存
// 生产 / 非生产：currentStatus（staffStatusEnum 小写）里 working 视为生产，其余（小休 / 离开）算非生产
const NONPROD_STATUS_TEXT = { working: '作业中', not_working: '小休', leave: '离开' };
// 工种码 → 中文（上游没给文案时兜底）
const TASK_TYPE_TEXT = {
  replenish_back_to_front: '补货',
  replenish_back_to_back: '后场补货',
  replenish_front_to_back: '前场补货',
  fifo_front_to_back: '先进先出前备后',
  fifo_back_to_back: '先进先出后场',
  reserve: '预留',
  pick_front: '前场拣货',
  pick_back: '后场拣货',
  pick_and_pack: '拣打包'
};
let nonProdCache = { at: 0, data: null };
const EVENT_KEEP_DAYS = 60;             // 状态变更事件保留天数
const MISSING_KEEP_DAYS = 7;            // 「以前返回过、这次没返回」的人保留天数
const SNAPSHOT_META_SYNC = 'staff:last_sync';
const SNAPSHOT_META_COUNTS = 'staff:last_counts';
const SNAPSHOT_META_SOURCES = 'staff:last_sources';
const WORKER_ID_RE = /^[0-9a-f]{32}$/i;
const TIMEOUT_GUARD_MS = 15000;

let cache = { at: 0, data: null, key: '' };

function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// 上游响应有两种外壳：{result:{isSuccess,data}} 或 {success,data}，统一取出 data
function unwrap(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.result && typeof body.result === 'object') {
    if (body.result.isSuccess === false) return null;
    return body.result.data === undefined ? body.result : body.result.data;
  }
  if (body.success === false) return null;
  return body.data === undefined ? body : body.data;
}

function upstreamMessage(body, fallback) {
  if (!body || typeof body !== 'object') return fallback;
  const r = (body.result && typeof body.result === 'object') ? body.result : {};
  return r.errorMessage || body.message || body.msgInfo || body.errorDesc || r.errorCode || fallback;
}

function upstreamFailed(body) {
  if (!body || typeof body !== 'object') return true;
  if (body.success === false) return true;
  if (body.result && typeof body.result === 'object') return body.result.isSuccess === false;
  return false;
}

function mapStaff(raw) {
  const s = raw || {};
  const statusCode = String(s.workStatusCode || '');
  const areas = Array.isArray(s.areas) ? s.areas : [];
  const caps = Array.isArray(s.capacities) ? s.capacities : [];
  return {
    id: String(s.groupCompanyUserId || ''),
    name: String(s.name || ''),
    statusCode: statusCode,
    statusText: String(s.workStatusDesc || STATUS_TEXT[statusCode] || statusCode || '--'),
    statusDuration: toNum(s.workStatusDuration),          // 秒；小休时上游给 null
    statusSort: toNum(s.workStatusSort),
    taskType: s.taskType || null,
    areas: areas.map(function (a) {
      return { code: String((a && a.code) || ''), name: String((a && a.name) || '') };
    }),
    capacities: caps.map(function (c) {
      return {
        code: String((c && c.code) || ''),
        name: String((c && c.name) || ''),
        allowSubCapacity: !!(c && c.allowSubCapacity),
        subCount: Array.isArray(c && c.subCapacities) ? c.subCapacities.length : 0
      };
    }),
    pickPackMaxGroup: s.pickPackMaxGroup == null ? null : String(s.pickPackMaxGroup),
    recoverCnt: toNum(s.recoverCnt),
    consecutiveRecoverCnt: toNum(s.consecutiveRecoverCnt),
    dispatchCnt: toNum(s.dispatchCnt),
    recoverRate: toNum(s.recoverRate),                     // 0~1
    effectiveFrom: s.effectiveFrom || null,
    effectiveTo: s.effectiveTo || null,
    laborId: s.laborId || null,
    allowModifyCapacity: s.allowModifyCapacity !== false
  };
}

function sortStaff(a, b) {
  const oa = STATUS_ORDER[a.statusCode];
  const ob = STATUS_ORDER[b.statusCode];
  const sa = oa === undefined ? 9 : oa;
  const sb = ob === undefined ? 9 : ob;
  if (sa !== sb) return sa - sb;
  return (b.recoverRate || 0) - (a.recoverRate || 0);
}

/**
 * 班组指标（人员状态 + 派工回收率）
 *
 * 上游三个接口的人员名单**互不一致**（实测 25 / 21 / 11，只有部分重叠），必须取并集：
 *   1. getDispatchRecoverIndicators  → 有派单回收指标，但只覆盖部分人员
 *   2. getWorkResources              → 人员资源清单（含工种/分区/状态）
 *   3. getPickOrderWorkStatusList    → 各拣货分区下的 workers[]（只在这份里的人，例如「涂亚萍」）
 *
 * 合并规则：按 groupCompanyUserId 去重；有指标数据的为准，其余来源补齐状态/分区/工种，
 * 只在名单里出现的人指标留空（前端显示「无派单」而不是 0%）。
 *
 * @param {{refresh?:boolean}} [opts]
 */
async function queryIndicators(opts) {
  const options = opts || {};
  const now = Date.now();

  // persisted=1：只读本地存档，不打扰上游（页面首屏秒开用）；放在内存缓存之前，避免被刚拉到的数据顶掉
  if (options.persisted) {
    const snap = loadSnapshot();
    if (snap && snap.total) {
      return Object.assign({ ok: true, fetchedAt: snap.savedAt || now, savedAt: snap.savedAt || null, cached: true, persisted: true }, snap);
    }
    // 还没有任何存档：返回空列表而不是报错，避免首屏闪一条错误
    return { ok: true, persisted: true, empty: true, staff: [], counts: {}, total: 0, savedAt: null, fetchedAt: now };
  }

  // 数据源开关参与缓存键：关掉/打开某个接口后立即生效，不用等缓存过期
  const useIndicators = options.indicators !== false;
  const useResources = options.resources !== false;
  const cacheKey = (useIndicators ? 'i' : '-') + (useResources ? 'r' : '-');
  if (!options.refresh && cache.data && cache.key === cacheKey && now - cache.at < CACHE_TTL_MS) {
    return Object.assign({ ok: true, fetchedAt: cache.at, cached: true }, cache.data);
  }

  const store = { shopCode: batchConfig.shopCode, merchantCode: batchConfig.merchantCode };

  // 三个接口并发；任一失败时仍用其余数据（sources 标记供前端提示）
  // 基础功能只依赖「拣货状态」里的 workers（工作状态 + 状态切换）；
  // 另两个接口由管理页开关控制，关闭时完全不请求，也就不再提供回收率等指标
  const rInd = useIndicators
    ? await requestUrl(batchConfig.base + '/getDispatchRecoverIndicators', 'POST', {})
    : { ok: false, skipped: true, reason: 'disabled', message: '指标接口已在管理页关闭' };
  const [rRes, rPick] = await Promise.all([
    useResources
      ? requestUrl(batchConfig.base + '/getWorkResources', 'POST', store)
      : Promise.resolve({ ok: false, skipped: true, reason: 'disabled', message: '资源接口已在管理页关闭' }),
    requestUrl(batchConfig.base + '/getPickOrderWorkStatusList', 'GET')
  ]);

  const sources = {
    indicators: !!rInd.ok,
    resources: !!rRes.ok,
    pickStatus: !!rPick.ok,
    enabled: { indicators: useIndicators, resources: useResources }
  };
  if (!rInd.ok && !rRes.ok && !rPick.ok) {
    return persistFallback(
      rInd.reason || rRes.reason || rPick.reason || 'api',
      rInd.message || rRes.message || rPick.message || '班组接口请求失败',
      now
    );
  }

  let indPayload = null;
  if (sources.indicators) {
    if (upstreamFailed(rInd.data)) {
      sources.indicators = false;
      sources.indicatorsError = upstreamMessage(rInd.data, '班组指标接口返回失败');
    } else {
      indPayload = unwrap(rInd.data) || {};
    }
  }

  let resList = [];
  if (sources.resources) {
    if (upstreamFailed(rRes.data)) {
      sources.resources = false;
      sources.resourcesError = upstreamMessage(rRes.data, '人员资源接口返回失败');
    } else {
      const raw = unwrap(rRes.data);
      resList = Array.isArray(raw) ? raw : (Array.isArray(raw && raw.staffList) ? raw.staffList : []);
    }
  }

  // 拣货状态接口：各分区 resourceGroupData[].workers[]
  let pickList = [];
  if (sources.pickStatus) {
    if (upstreamFailed(rPick.data)) {
      sources.pickStatus = false;
      sources.pickStatusError = upstreamMessage(rPick.data, '拣货状态接口返回失败');
    } else {
      const picked = unwrap(rPick.data) || {};
      const groups = Array.isArray(picked.resourceGroupData) ? picked.resourceGroupData : [];
      groups.forEach(function (g) {
        const area = {
          code: String((g && g.primarysortingGoodsPartitionCode) || ''),
          name: String((g && g.primarysortingGoodsPartitionDesc) || '')
        };
        (Array.isArray(g && g.workers) ? g.workers : []).forEach(function (w) {
          const item = mapStaff(w);
          if (!item.id || !item.name) return;
          item.__area = area;
          pickList.push(item);
        });
      });
    }
  }

  const indList = (Array.isArray(indPayload && indPayload.staffList) ? indPayload.staffList : []).map(mapStaff)
    .filter(function (x) { return x.id && x.name; });
  const resMapped = resList.map(mapStaff).filter(function (x) { return x.id && x.name; });
  const pickMapped = pickList.filter(function (x) { return x.id && x.name; });

  if (!indList.length && !resMapped.length && !pickMapped.length) {
    return persistFallback(
      'api',
      sources.indicatorsError || sources.resourcesError || sources.pickStatusError || '班组接口未返回人员数据',
      now
    );
  }

  // ===== 合并 =====
  const merged = new Map();
  function addOrigin(staff, origin) {
    if (!staff.origins) staff.origins = [];
    if (staff.origins.indexOf(origin) < 0) staff.origins.push(origin);
  }
  function mergeInto(staff, extra) {
    if ((!staff.areas || !staff.areas.length) && extra.areas && extra.areas.length) staff.areas = extra.areas;
    if ((!staff.capacities || !staff.capacities.length) && extra.capacities && extra.capacities.length) staff.capacities = extra.capacities;
    if (!staff.laborId && extra.laborId) staff.laborId = extra.laborId;
    if (!staff.taskType && extra.taskType) staff.taskType = extra.taskType;
    if (!staff.pickPackMaxGroup && extra.pickPackMaxGroup) staff.pickPackMaxGroup = extra.pickPackMaxGroup;
    if ((!staff.statusText || staff.statusText === '--') && extra.statusText) staff.statusText = extra.statusText;
    if (staff.statusDuration == null && extra.statusDuration != null) staff.statusDuration = extra.statusDuration;
    if ((!staff.statusCode || staff.statusCode === '--') && extra.statusCode) staff.statusCode = extra.statusCode;
  }

  indList.forEach(function (x) {
    x.origins = [];
    addOrigin(x, 'indicators');
    merged.set(x.id, x);
  });
  resMapped.forEach(function (x) {
    const exist = merged.get(x.id);
    if (!exist) { x.origins = []; addOrigin(x, 'resources'); merged.set(x.id, x); return; }
    addOrigin(exist, 'resources');
    mergeInto(exist, x);
  });
  pickMapped.forEach(function (x) {
    const exist = merged.get(x.id);
    if (!exist) {
      x.origins = [];
      addOrigin(x, 'pickStatus');
      if ((!x.areas || !x.areas.length) && x.__area && x.__area.code) x.areas = [x.__area];
      merged.set(x.id, x);
      return;
    }
    addOrigin(exist, 'pickStatus');
    mergeInto(exist, x);
    if ((!exist.areas || !exist.areas.length) && x.__area && x.__area.code) exist.areas = [x.__area];
  });

  const staff = Array.from(merged.values());
  staff.forEach(function (s) {
    delete s.__area;
    s.hasMetrics = s.origins.indexOf('indicators') >= 0
      ? (s.recoverRate != null || s.dispatchCnt != null || s.recoverCnt != null)
      : false;
    // source 兼容旧前端：有指标的标 both/indicators，其余按首个名单来源
    s.source = s.hasMetrics ? (s.origins.length > 1 ? 'both' : 'indicators') : s.origins[0];
  });

  // ===== 保留「以前返回过、本次没返回」的人（只保留最近 MISSING_KEEP_DAYS 天内出现过的）=====
  try {
    const snap = loadSnapshot();
    const cutoff = now - MISSING_KEEP_DAYS * 86400000;
    (snap && Array.isArray(snap.staff) ? snap.staff : []).forEach(function (old) {
      if (merged.has(old.id)) return;              // 本次返回了：用新数据
      if (!old.lastSeenAt || old.lastSeenAt < cutoff) return;   // 太久没出现：不再保留
      old.notReturned = true;                      // 标记：本次未返回，状态为最后已知
      staff.push(old);
    });
  } catch (e) { /* 存档读取失败不影响主流程 */ }

  // 未返回的人排在最后
  staff.sort(function (a, b) {
    if (!!a.notReturned !== !!b.notReturned) return a.notReturned ? 1 : -1;
    return sortStaff(a, b);
  });

  const counts = {};
  staff.forEach(function (s) {
    counts[s.statusCode] = (counts[s.statusCode] || 0) + 1;
  });

  const missingCount = staff.filter(function (s) { return s.notReturned; }).length;
  const payload = indPayload || {};
  const data = {
    shopCode: String(payload.shopCode || store.shopCode || ''),
    merchantCode: String(payload.merchantCode || store.merchantCode || ''),
    dispatchEnable: payload.dispatchEnable !== false,
    dispatchSuccessRate: payload.dispatchSuccessRate == null ? null : String(payload.dispatchSuccessRate),
    staff: staff,
    counts: counts,
    total: staff.length,
    missing: missingCount,
    sources: sources,
    sourceCounts: {
      // 去重后的真实人数；raw* 为接口原始条数（上游会返回重复行）
      indicatorsEnabled: useIndicators,
      resourcesEnabled: useResources,
      indicators: indList.length,
      resources: new Set(resMapped.map(function (x) { return x.id; })).size,
      resourcesRaw: resList.length,
      pickStatus: new Set(pickMapped.map(function (x) { return x.id; })).size,
      pickStatusRaw: pickList.length,
      merged: staff.length,
      onlyList: staff.filter(function (s) { return !s.hasMetrics; }).length,
      onlyPickStatus: staff.filter(function (s) { return s.origins.length === 1 && s.origins[0] === 'pickStatus'; }).length,
      metrics: staff.filter(function (s) { return s.hasMetrics; }).length,
      notReturned: missingCount
    }
  };

  cache = { at: now, data: data, key: cacheKey };
  // 每次从上游取到数据后更新长期存档（失败不影响接口返回）
  try { saveSnapshot(data, now); } catch (e) { console.error('[staff] 存档失败：' + (e && e.message || e)); }
  return Object.assign({ ok: true, fetchedAt: now, cached: false, savedAt: now }, data);
}

/** 单人工作状态：status 1=工作中 / 0=小休 */
async function queryWorkerState(id) {
  const workerId = String(id || '');
  if (!WORKER_ID_RE.test(workerId)) {
    return { ok: false, reason: 'param', message: '人员 ID 格式不合法（应为 32 位十六进制）' };
  }
  const result = await requestUrl(batchConfig.base + '/getWorkerStatusInfo', 'POST', {
    groupCompanyUserId: workerId,
    shopCode: batchConfig.shopCode,
    merchantCode: batchConfig.merchantCode
  });
  if (!result.ok) return result;
  if (upstreamFailed(result.data)) {
    return { ok: false, reason: 'api', message: upstreamMessage(result.data, '工作状态查询失败') };
  }
  const payload = unwrap(result.data) || {};
  const status = toNum(payload.status);
  return {
    ok: true,
    status: status,
    state: status === 1 ? 'working' : (status === 0 ? 'not_working' : null),
    taskCode: payload.taskCode || null
  };
}

/**
 * 修改工作状态
 * @param {string} id groupCompanyUserId
 * @param {0|1} userState 0=小休 1=工作中
 * @param {{shopCode?:string, merchantCode?:string}} [store]
 */
async function setWorkerState(id, userState, store) {
  const workerId = String(id || '');
  if (!WORKER_ID_RE.test(workerId)) {
    return { ok: false, reason: 'param', message: '人员 ID 格式不合法（应为 32 位十六进制）' };
  }
  const state = Number(userState);
  if (state !== 0 && state !== 1) {
    return { ok: false, reason: 'param', message: 'userState 只能是 0（小休）或 1（工作中）' };
  }
  const info = store || {};
  const result = await requestUrl(batchConfig.base + '/adjustWorkerState', 'POST', {
    groupCompanyUserId: workerId,
    shopCode: String(info.shopCode || batchConfig.shopCode || ''),
    merchantCode: String(info.merchantCode || batchConfig.merchantCode || ''),
    userState: state
  });
  if (!result.ok) return result;
  if (upstreamFailed(result.data)) {
    return { ok: false, reason: 'api', message: upstreamMessage(result.data, '工作状态修改失败') };
  }
  const payload = unwrap(result.data);
  // 上游成功时 data 为 true；个别情况返回空，按成功处理但不臆测
  if (payload === false) {
    return { ok: false, reason: 'api', message: '上游未确认修改结果' };
  }
  cache = { at: 0, data: null };   // 下次读取拿最新状态
  return { ok: true, userState: state };
}

function clearCache() {
  cache = { at: 0, data: null };
  nonProdCache = { at: 0, data: null };
}

function nonProdStatusText(code, text) {
  const t = String(text || '').trim();
  if (t) return t;
  const key = String(code || '').trim().toLowerCase();
  return NONPROD_STATUS_TEXT[key] || key || '--';
}

/**
 * 非生产状态：谁在作业、谁在小休 / 离开，以及每个人最后在做什么工种
 *
 * 上游：
 *   POST {NONPROD_CONFIG_URL}  {groupCompanyUserIdList:[],statusList:[],taskTypeList:[]} → 全员 50 人左右
 *   GET  {NONPROD_STATUS_URL}  → 按工种（taskType）分组、当前有任务的人
 *
 * @param {{refresh?:boolean}} [opts]
 */
async function queryNonProduction(opts) {
  const options = opts || {};
  const now = Date.now();
  if (!options.refresh && nonProdCache.data && now - nonProdCache.at < NONPROD_CACHE_TTL_MS) {
    return Object.assign({ cached: true }, nonProdCache.data);
  }

  const cfg = await requestUrl(NONPROD_CONFIG_URL, 'POST', { groupCompanyUserIdList: [], statusList: [], taskTypeList: [] });
  if (!cfg.ok) {
    return { ok: false, reason: cfg.reason || 'api', message: cfg.message || '读取非生产状态失败' };
  }
  let list = unwrap(cfg.data);
  if (!Array.isArray(list)) list = [];
  if (!list.length) {
    return { ok: false, reason: 'empty', message: '上游没有返回人员状态' };
  }

  // 工种分组：GET 接口返回 { taskType: [person, ...] }，用它补「当前工种」与分组统计
  const st = await requestUrl(NONPROD_STATUS_URL, 'GET');
  const groups = (st.ok && unwrap(st.data)) || {};
  const taskOf = {};        // id -> { code, text }
  const byTask = [];        // [{ code, text, count, names }]
  Object.keys(groups).forEach(function (code) {
    const arr = Array.isArray(groups[code]) ? groups[code] : [];
    const text = (arr[0] && arr[0].lastTaskType && arr[0].lastTaskType.taskTypeText) ||
      TASK_TYPE_TEXT[code] || code;
    (arr || []).forEach(function (p) {
      const id = String((p && p.groupCompanyUserId) || '');
      if (id) taskOf[id] = { code: String(code), text: String(text) };
    });
    byTask.push({ code: String(code), text: String(text), count: arr.length,
      names: arr.map(function (p) { return String((p && p.name) || ''); }).filter(Boolean) });
  });
  byTask.sort(function (a, b) { return b.count - a.count; });

  const counts = { total: list.length, working: 0, notWorking: 0, leave: 0 };
  const items = list.map(function (s) {
    const id = String((s && s.groupCompanyUserId) || '');
    const code = String((s && s.currentStatus) || (s && s.staffStatusEnum) || '').toLowerCase();
    const task = taskOf[id] || null;
    const lastTask = (s && s.lastTaskType) || null;
    if (code === 'working') counts.working += 1;
    else if (code === 'leave') counts.leave += 1;
    else counts.notWorking += 1;
    return {
      id: id,
      name: String((s && s.name) || ''),
      empId: s && s.empId != null ? String(s.empId) : '',
      statusCode: code,
      statusText: nonProdStatusText(code, s && s.currentStatusText),
      durationSec: toNum(s && s.statusLast),                       // 秒
      beginAt: (s && s.statusBeginDate) || null,                   // ISO（+0000）
      taskCode: task ? task.code : String((lastTask && lastTask.taskType) || ''),
      taskText: task ? task.text : String((lastTask && lastTask.taskTypeText) || ''),
      arrangementBegin: (s && s.arrangementBegin) || null,
      arrangementEnd: (s && s.arrangementEnd) || null
    };
  });
  items.sort(function (a, b) {
    const rank = { leave: 0, not_working: 1, working: 2 };
    const ra = rank[a.statusCode] == null ? 3 : rank[a.statusCode];
    const rb = rank[b.statusCode] == null ? 3 : rank[b.statusCode];
    if (ra !== rb) return ra - rb;
    return (b.durationSec || 0) - (a.durationSec || 0);
  });

  const data = {
    ok: true,
    fetchedAt: now,
    counts: counts,
    items: items,
    byTask: byTask,
    statusOk: !!st.ok,
    statusMessage: st.ok ? '' : (st.message || '')
  };
  nonProdCache = { at: now, data: data };
  return data;
}

// ====== 长期存档（SQLite）======
// 每次从上游取到数据后 upsert；状态发生变化时记一条事件（保留 60 天）
let tablesReady = false;
function ensureTables() {
  if (tablesReady) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_snapshot (
      user_id TEXT PRIMARY KEY,
      name TEXT,
      status_code TEXT,
      status_desc TEXT,
      status_duration INTEGER,
      origins TEXT,
      areas TEXT,
      capacities TEXT,
      labor_id TEXT,
      pick_pack_max_group TEXT,
      recover_rate REAL,
      dispatch_cnt INTEGER,
      recover_cnt INTEGER,
      consecutive_recover_cnt INTEGER,
      effective_from TEXT,
      effective_to TEXT,
      first_seen_at INTEGER,
      updated_at INTEGER,
      last_sync_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS staff_status_event (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      name TEXT,
      from_status TEXT,
      to_status TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_staff_event_at ON staff_status_event(at);
    CREATE INDEX IF NOT EXISTS idx_staff_event_user ON staff_status_event(user_id, at);
  `);
  tablesReady = true;
}

function jsonOf(v) { try { return JSON.stringify(v || null); } catch (e) { return null; } }
function parseJson(v) { try { return v ? JSON.parse(v) : null; } catch (e) { return null; } }

function saveSnapshot(data, now) {
  ensureTables();
  const list = Array.isArray(data && data.staff) ? data.staff : [];
  if (!list.length) return;
  const sel = db.prepare('SELECT status_code FROM staff_snapshot WHERE user_id = ?');
  const up = db.prepare(`
    INSERT INTO staff_snapshot (user_id, name, status_code, status_desc, status_duration, origins, areas, capacities,
      labor_id, pick_pack_max_group, recover_rate, dispatch_cnt, recover_cnt, consecutive_recover_cnt,
      effective_from, effective_to, first_seen_at, updated_at, last_sync_at)
    VALUES (@user_id, @name, @status_code, @status_desc, @status_duration, @origins, @areas, @capacities,
      @labor_id, @pick_pack_max_group, @recover_rate, @dispatch_cnt, @recover_cnt, @consecutive_recover_cnt,
      @effective_from, @effective_to, @first_seen_at, @updated_at, @last_sync_at)
    ON CONFLICT(user_id) DO UPDATE SET
      name = excluded.name, status_code = excluded.status_code, status_desc = excluded.status_desc,
      status_duration = excluded.status_duration, origins = excluded.origins, areas = excluded.areas,
      capacities = excluded.capacities, labor_id = excluded.labor_id,
      pick_pack_max_group = excluded.pick_pack_max_group,
      -- 指标接口关闭时不覆盖已存的指标（保住历史值）
      recover_rate = COALESCE(excluded.recover_rate, staff_snapshot.recover_rate),
      dispatch_cnt = COALESCE(excluded.dispatch_cnt, staff_snapshot.dispatch_cnt),
      recover_cnt = COALESCE(excluded.recover_cnt, staff_snapshot.recover_cnt),
      consecutive_recover_cnt = COALESCE(excluded.consecutive_recover_cnt, staff_snapshot.consecutive_recover_cnt),
      effective_from = excluded.effective_from, effective_to = excluded.effective_to,
      updated_at = excluded.updated_at, last_sync_at = excluded.last_sync_at
  `);
  const insEvent = db.prepare('INSERT INTO staff_status_event (user_id, name, from_status, to_status, at) VALUES (?, ?, ?, ?, ?)');

  const tx = db.transaction(function (rows) {
    rows.forEach(function (x) {
      const prev = sel.get(x.id);
      up.run({
        user_id: x.id,
        name: x.name || '',
        status_code: x.statusCode || '',
        status_desc: x.statusText || '',
        status_duration: x.statusDuration == null ? null : Number(x.statusDuration),
        origins: jsonOf(x.origins),
        areas: jsonOf(x.areas),
        capacities: jsonOf(x.capacities),
        labor_id: x.laborId || null,
        pick_pack_max_group: x.pickPackMaxGroup == null ? null : String(x.pickPackMaxGroup),
        recover_rate: x.recoverRate == null ? null : Number(x.recoverRate),
        dispatch_cnt: x.dispatchCnt == null ? null : Number(x.dispatchCnt),
        recover_cnt: x.recoverCnt == null ? null : Number(x.recoverCnt),
        consecutive_recover_cnt: x.consecutiveRecoverCnt == null ? null : Number(x.consecutiveRecoverCnt),
        effective_from: x.effectiveFrom || null,
        effective_to: x.effectiveTo || null,
        first_seen_at: now,
        updated_at: now,
        last_sync_at: now
      });
      const prevCode = prev && prev.status_code;
      if (prevCode && prevCode !== x.statusCode) {
        insEvent.run(x.id, x.name || '', prevCode, x.statusCode || '', now);
      }
    });
  });
  tx(list);

  try {
    const meta = db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
    meta.run(SNAPSHOT_META_SYNC, String(now));
    meta.run(SNAPSHOT_META_COUNTS, jsonOf(data.counts || {}));
    meta.run(SNAPSHOT_META_SOURCES, jsonOf({ sources: data.sources || {}, sourceCounts: data.sourceCounts || {} }));
    db.prepare('DELETE FROM staff_status_event WHERE at < ?').run(now - EVENT_KEEP_DAYS * 86400000);
    db.prepare('DELETE FROM staff_snapshot WHERE last_sync_at < ?').run(now - (MISSING_KEEP_DAYS + 23) * 86400000);
  } catch (e) { /* meta 写入失败不影响主流程 */ }
}

function loadSnapshot() {
  ensureTables();
  const rows = db.prepare('SELECT * FROM staff_snapshot ORDER BY name').all();
  if (!rows.length) return null;
  const staff = rows.map(function (r) {
    const origins = parseJson(r.origins) || [];
    return {
      id: r.user_id,
      name: r.name,
      statusCode: r.status_code,
      statusText: r.status_desc || STATUS_TEXT[r.status_code] || r.status_code || '--',
      statusDuration: r.status_duration,
      areas: parseJson(r.areas) || [],
      capacities: parseJson(r.capacities) || [],
      laborId: r.labor_id,
      pickPackMaxGroup: r.pick_pack_max_group,
      recoverRate: r.recover_rate,
      dispatchCnt: r.dispatch_cnt,
      recoverCnt: r.recover_cnt,
      consecutiveRecoverCnt: r.consecutive_recover_cnt,
      effectiveFrom: r.effective_from,
      effectiveTo: r.effective_to,
      origins: origins,
      lastSeenAt: r.last_sync_at || null,
      source: origins.indexOf('indicators') >= 0 ? (origins.length > 1 ? 'both' : 'indicators') : (origins[0] || 'snapshot'),
      hasMetrics: origins.indexOf('indicators') >= 0 && r.recover_rate != null
    };
  });
  staff.sort(sortStaff);
  const counts = {};
  staff.forEach(function (x) { counts[x.statusCode] = (counts[x.statusCode] || 0) + 1; });
  const metaGet = db.prepare('SELECT v FROM meta WHERE k = ?');
  const syncRow = metaGet.get(SNAPSHOT_META_SYNC);
  const countsRow = metaGet.get(SNAPSHOT_META_COUNTS);
  const srcRow = metaGet.get(SNAPSHOT_META_SOURCES);
  const src = parseJson(srcRow && srcRow.v) || {};
  return {
    staff: staff,
    counts: Object.keys(counts).length ? counts : (parseJson(countsRow && countsRow.v) || {}),
    total: staff.length,
    savedAt: syncRow ? Number(syncRow.v) : null,
    shopCode: batchConfig.shopCode,
    merchantCode: batchConfig.merchantCode,
    dispatchEnable: true,
    dispatchSuccessRate: null,
    sources: src.sources || {},
    sourceCounts: src.sourceCounts || null
  };
}

// 上游不可用时回落到存档；有存档就把 stale 标出来（前端提示“数据为 X 分钟前”）
function persistFallback(reason, message, now) {
  let snap = null;
  try { snap = loadSnapshot(); } catch (e) { snap = null; }
  if (snap && snap.total) {
    return Object.assign({
      ok: true,
      fetchedAt: snap.savedAt || now,
      savedAt: snap.savedAt || null,
      cached: true,
      stale: true,
      staleReason: message || reason,
      sources: { indicators: false, resources: false, pickStatus: false }
    }, snap);
  }
  return { ok: false, reason: reason, message: message };
}

/** 最近的岗位状态变更（默认 50 条） */
function queryEvents(opts) {
  ensureTables();
  const limit = Math.min(Math.max(Number((opts && opts.limit) || 50), 1), 500);
  return db.prepare('SELECT user_id AS id, name, from_status AS fromStatus, to_status AS toStatus, at FROM staff_status_event ORDER BY at DESC, id DESC LIMIT ?').all(limit);
}

/**
 * 读取某人存档中的最后状态
 * 用于「修改记录」的前值兜底：前端没带当前状态时，用上次同步到本地的状态补上
 * @param {string} id groupCompanyUserId
 * @returns {{id:string,name:string,statusCode:string,statusText:string}|null}
 */
function getSnapshotEntry(id) {
  ensureTables();
  const userId = String(id || '');
  if (!userId) return null;
  const row = db.prepare('SELECT user_id, name, status_code, status_desc FROM staff_snapshot WHERE user_id = ?').get(userId);
  if (!row) return null;
  return {
    id: row.user_id,
    name: row.name || '',
    statusCode: row.status_code || '',
    statusText: row.status_desc || STATUS_TEXT[row.status_code] || row.status_code || ''
  };
}

module.exports = {
  STATUS_TEXT,
  queryIndicators,
  queryNonProduction,
  queryWorkerState,
  setWorkerState,
  clearCache,
  loadSnapshot,
  saveSnapshot,
  queryEvents,
  getSnapshotEntry
};
