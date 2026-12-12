/**
 * hema-labour.js - 盒马劳动能力查询 / 修改（atp-middleware，只读查询 + 能力保存）
 *
 * 上游：
 *   POST {LABOUR_BASE}/laborBasic/queryByCondition         按姓名分页查询人员及能力
 *   GET  {LABOUR_BASE}/laborCapacity/getAllConfigs         一级能力配置（仅 canConfig=true）
 *   GET  {LABOUR_BASE}/laborCapacity/getAllLevelConfigs    等级能力配置（如「边拣边播组包上限」可选值）
 *   POST {LABOUR_BASE}/laborCapacity/getSubCapacityByParent 批量查询子能力（body 为父能力 code 数组）
 *   POST {LABOUR_BASE}/laborCapacity/saveCapacities/:laborId 保存某人能力
 *   POST {LABOUR_BASE}/laborCapacity/saveLevelCapacities/:laborId 保存某人等级能力
 *
 * 登录态：与商品接口共用 cookie 接口（含 WDKSESSID / WDK_SECRET / WDK_UA）；
 *        接口同时返回主账号 cookie 与 backup 备用账号 cookie，
 *        主 cookie 请求失败（未登录/无权限/登录页）时自动切换 backup 重试。
 *        并把 Cookie 中的 X-XSRF-TOKEN 同步到 xsrf-token 请求头。
 */
const LABOUR_BASE = (process.env.UMS_LABOUR_BASE || 'https://atp-middleware.hemaos.com/portalApi').replace(/\/+$/, '');
const LABOUR_ORIGIN = process.env.UMS_LABOUR_ORIGIN || 'https://portalpro.hemaos.com';
// UMS 用户中心：仅用于姓名联想（queryByFuzzyText），实际劳动能力查询仍走 LABOUR_BASE
const USER_BASE = (process.env.UMS_USER_BASE || 'https://ums.hemaos.com').replace(/\/+$/, '');
const USER_ORIGIN = process.env.UMS_USER_ORIGIN || USER_BASE;
const COOKIE_URL = process.env.UMS_COOKIE_URL || 'https://api.yjmc.xyz/hpe/api/ums/cookie';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TIMEOUT_MS = 10000;

// 配置类数据（一级能力 / 等级能力 / 子能力）每天只获取一次：
// 当天内复用缓存，跨天后（本地日期变化）首次请求再拉取；?refresh=1 可强制刷新
function isSameLocalDay(ts) {
  const a = new Date(ts);
  const b = new Date();
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

let cachedCookies = null; // [主账号 cookie, 备用账号 cookie]
let configsCache = { at: 0, items: null };
let levelConfigsCache = { at: 0, items: null };
const subCapacityCache = new Map(); // parentCode -> { at, items }
// 按姓名查询的短时缓存：姓名组批量查询时避免重复打上游
const personCache = new Map(); // name -> { at, items }
const NAME_CACHE_TTL_MS = 3 * 60 * 1000;
// 姓名联想缓存：输入过程中会反复请求，短时缓存减少上游调用
const userCache = new Map(); // keyword -> { at, items }
const GROUP_QUERY_MAX = 30;
const GROUP_QUERY_DELAY_MS = 250;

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
 * 调用上游接口（可指定完整 URL 与 Origin）
 * @returns {Promise<{ok:boolean, data?:any, message?:string, reason?:string}>}
 */
async function requestUrl(url, origin, method, body, label) {
  const name = label || '劳动能力接口';
  let lastError = `${name}请求失败`;
  let lastReason = 'api';
  for (let attempt = 0; attempt < 2; attempt++) {
    let cookies;
    try {
      cookies = await getCookies(attempt > 0);
    } catch (err) {
      return { ok: false, reason: 'cookie', message: `获取 cookie 失败：${err.message}` };
    }

    // 先主账号，失败后自动切换备用账号
    for (let i = 0; i < cookies.length; i++) {
      const cookie = cookies[i];
      const xsrf = cookieValue(cookie, 'X-XSRF-TOKEN');
      const headers = {
        accept: 'application/json, text/plain, */*',
        Cookie: cookie,
        Origin: origin,
        Referer: `${origin}/`,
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
        lastError = `请求${name}失败：${err.message}`;
        lastReason = 'network';
        continue;
      }

      if ([301, 302, 303, 307, 308, 401, 403].includes(res.status)) {
        cachedCookies = null;
        lastError = `${name}未登录（登录态缺失或已过期）`;
        lastReason = 'auth';
        continue;
      }
      if (!res.ok) {
        lastError = `${name} HTTP ${res.status}`;
        lastReason = 'http';
        continue;
      }

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (e) {
        cachedCookies = null;
        lastError = `${name}返回非 JSON（可能登录态已失效）`;
        lastReason = 'parse';
        continue;
      }
      if (data && data.success === false) {
        lastError = data.message || data.msgInfo || `${name}返回失败`;
        lastReason = 'api';
        continue;
      }
      return { ok: true, data: data };
    }
  }
  return { ok: false, reason: lastReason, message: lastError };
}

async function request(path, method, body) {
  return requestUrl(LABOUR_BASE + path, LABOUR_ORIGIN, method, body);
}

/**
 * 按姓名分页查询人员
 * @param {{nameLike?:string, pageNo?:number, pageSize?:number, includeInactive?:boolean}} opts
 */
async function queryLabours(opts) {
  const options = opts || {};
  const pageNo = Math.max(1, parseInt(options.pageNo, 10) || 1);
  const pageSize = Math.max(1, Math.min(50, parseInt(options.pageSize, 10) || 20));
  const nameLike = String(options.nameLike == null ? '' : options.nameLike).trim();
  const includeInactive = options.includeInactive === true;

  const body = { pageNo: pageNo, pageSize: pageSize };
  if (nameLike) body.nameLike = nameLike;

  const result = await request('/laborBasic/queryByCondition', 'POST', body);
  if (!result.ok) return result;

  const payload = result.data && result.data.data ? result.data.data : {};
  const page = payload.page || {};
  const list = Array.isArray(payload.data) ? payload.data : [];
  // 默认不加载 INACTIVE（离职/停用）人员
  const mapped = list.map(it => ({
    id: it.id == null ? '' : it.id,
    laborId: it.laborId || '',
    laborType: it.laborType || '',
    name: it.name || '',
    workNo: it.workNo || '',
    accountUserName: it.accountUserName || '',
    locationCode: it.locationCode || '',
    empId: it.empId || '',
    merchantCode: it.merchantCode || '',
    workStatus: it.workStatus || '',
    employmentStatus: it.employmentStatus || '',
    empType: it.empType || '',
    salaryType: it.salaryType || '',
    orgType: it.orgType || '',
    gmtEntry: it.gmtEntry == null ? '' : it.gmtEntry,
    photo: it.photo || '',
    efficiency: it.efficiency || null,
    capacities: (Array.isArray(it.capacities) ? it.capacities : []).map(c => ({
      code: c.code || '',
      name: c.name || '',
      source: c.source,
      prodType: c.prodType,
      groupCode: c.groupCode == null ? null : c.groupCode,
      allowSubCapacity: c.allowSubCapacity === true,
      subCapacities: (Array.isArray(c.subCapacities) ? c.subCapacities : []).map(s => ({
        code: s.code || '',
        name: s.name || '',
        extras: s.extras || null,
        isBackAreaInExtras: s.isBackAreaInExtras,
        isStrategyAreaInExtras: s.isStrategyAreaInExtras,
        umsPartitionId: s.umsPartitionId == null ? null : s.umsPartitionId
      }))
    })),
    // 等级能力（如「边拣边播组包上限」= 3单）：value 为当前选中项
    levelCapacities: (Array.isArray(it.levelCapacities) ? it.levelCapacities : []).map(l => ({
      code: l.code || '',
      name: l.name || '',
      canDelete: l.canDelete === 1 || l.canDelete === true,
      value: l.value ? {
        value: l.value.value == null ? '' : String(l.value.value),
        name: l.value.name == null ? '' : String(l.value.name)
      } : null,
      suggestValue: l.suggestValue == null ? '' : String(l.suggestValue)
    })).filter(l => l.code),
    levelCapacitySelectLists: (Array.isArray(it.levelCapacitySelectLists) ? it.levelCapacitySelectLists : []).map(g => ({
      code: g.code || '',
      valueList: (Array.isArray(g.valueList) ? g.valueList : []).map(v => ({
        value: v.value == null ? '' : String(v.value),
        name: v.name == null ? '' : String(v.name)
      }))
    })).filter(g => g.code)
  }));

  // 默认不加载 INACTIVE（离职/停用）人员；前端「显示离职人员」开启时保留
  const items = mapped.filter(it => includeInactive || String(it.workStatus || '').toUpperCase() !== 'INACTIVE');

  return {
    ok: true,
    page: {
      pageNo: page.pageNo || pageNo,
      pageSize: page.pageSize || pageSize,
      totalCount: page.totalCount == null ? items.length : page.totalCount,
      totalPage: page.totalPage || 1
    },
    hiddenInactive: mapped.length - items.length,
    items: items
  };
}

/**
 * 一级能力配置（仅 canConfig=true），当天内复用缓存
 */
async function getAllConfigs(force) {
  if (!force && configsCache.items && isSameLocalDay(configsCache.at)) {
    return { ok: true, items: configsCache.items, cached: true };
  }
  const result = await request('/laborCapacity/getAllConfigs', 'GET');
  if (!result.ok) return result;
  const list = result.data && Array.isArray(result.data.data) ? result.data.data : [];
  const items = list.filter(it => it && it.canConfig === true).map(it => ({
    code: it.code || '',
    name: it.name || '',
    source: it.source,
    prodType: it.prodType,
    allowSubCap: it.allowSubCap === 1 || it.allowSubCap === true,
    groupCode: it.groupCode == null ? null : it.groupCode,
    taskType: it.taskType || '',
    remark: it.remark || ''
  }));
  configsCache = { at: Date.now(), items: items };
  return { ok: true, items: items, cached: false };
}

/**
 * 等级能力配置（如「边拣边播组包上限」的可选值），当天内复用缓存
 */
async function getAllLevelConfigs(force) {
  if (!force && levelConfigsCache.items && isSameLocalDay(levelConfigsCache.at)) {
    return { ok: true, items: levelConfigsCache.items, cached: true };
  }
  const result = await request('/laborCapacity/getAllLevelConfigs', 'GET');
  if (!result.ok) return result;
  const list = result.data && Array.isArray(result.data.data) ? result.data.data : [];
  const items = list.map(it => {
    const seen = {};
    const valueList = [];
    (Array.isArray(it.valueList) ? it.valueList : []).forEach(v => {
      const raw = v && v.value;
      const value = raw == null ? '' : String(raw);
      if (!value || seen[value]) return;
      seen[value] = true;
      valueList.push({ value: value, name: String((v && v.name) || value) });
    });
    return {
      code: String(it.code || ''),
      name: String(it.name || it.code || ''),
      valueList: valueList
    };
  }).filter(it => it.code);
  levelConfigsCache = { at: Date.now(), items: items };
  return { ok: true, items: items, cached: false };
}

/**
 * 批量查询子能力（父能力 code 数组），按父 code 当天缓存
 * @param {string[]} codes
 */
async function getSubCapacities(codes) {
  const parents = Array.from(new Set((Array.isArray(codes) ? codes : []).map(c => String(c || '').trim()).filter(Boolean)));
  if (!parents.length) return { ok: true, map: {} };

  const map = {};
  const missing = [];
  parents.forEach(code => {
    const hit = subCapacityCache.get(code);
    if (hit && isSameLocalDay(hit.at)) map[code] = hit.items;
    else missing.push(code);
  });
  if (!missing.length) return { ok: true, map: map, cached: true };

  const result = await request('/laborCapacity/getSubCapacityByParent', 'POST', missing);
  if (!result.ok) return result;

  const data = (result.data && result.data.data) || {};
  missing.forEach(code => {
    const items = (Array.isArray(data[code]) ? data[code] : []).map(s => ({
      code: s.code || '',
      name: s.name || '',
      extras: s.extras || null,
      isBackAreaInExtras: s.isBackAreaInExtras,
      isStrategyAreaInExtras: s.isStrategyAreaInExtras,
      umsPartitionId: s.umsPartitionId == null ? null : s.umsPartitionId
    }));
    map[code] = items;
    subCapacityCache.set(code, { at: Date.now(), items: items });
  });
  return { ok: true, map: map, cached: false };
}

/**
 * 保存某人的能力
 * @param {string} laborId
 * @param {Array} capacities 已按上游 normalizer 处理好的能力数组
 */
async function saveCapacities(laborId, capacities) {
  const id = String(laborId || '').trim();
  if (!id) return { ok: false, reason: 'invalid', message: '缺少 laborId' };
  if (!Array.isArray(capacities)) return { ok: false, reason: 'invalid', message: '能力数据格式错误' };
  const result = await request('/laborCapacity/saveCapacities/' + encodeURIComponent(id), 'POST', capacities);
  if (!result.ok) return result;
  const data = result.data || {};
  return {
    ok: true,
    success: data.success !== false,
    saved: data.data === true,
    message: data.message || data.msgInfo || ''
  };
}

/**
 * 保存某人的等级能力（如「边拣边播组包上限」）
 * @param {string} laborId
 * @param {Array<{code:string,name?:string,value:{name:string,value:string}}>} items
 */
async function saveLevelCapacities(laborId, items) {
  const id = String(laborId || '').trim();
  if (!id) return { ok: false, reason: 'invalid', message: '缺少 laborId' };
  if (!Array.isArray(items) || !items.length) {
    return { ok: false, reason: 'invalid', message: '等级能力数据格式错误' };
  }
  const payload = items.map(it => {
    const code = String((it && it.code) || '').trim();
    const value = (it && it.value) || {};
    const raw = value.value;
    return {
      code: code,
      name: String((it && it.name) || code),
      value: {
        name: String(value.name || raw || ''),
        value: raw == null ? '' : String(raw)
      }
    };
  }).filter(it => it.code && it.value.value !== '');
  if (!payload.length) return { ok: false, reason: 'invalid', message: '等级能力数据格式错误' };

  const result = await request('/laborCapacity/saveLevelCapacities/' + encodeURIComponent(id), 'POST', payload);
  if (!result.ok) return result;
  const data = result.data || {};
  return {
    ok: true,
    success: data.success !== false,
    saved: data.success !== false && data.data !== false,
    message: data.message || data.msgInfo || ''
  };
}

/**
 * 姓名联想：调用 UMS 用户中心 queryByFuzzyText，仅返回姓名/账号用于输入提示，
 * 不参与实际的劳动能力查询。
 * @param {string} keyword
 */
async function queryUsersByName(keyword) {
  const name = String(keyword == null ? '' : keyword).trim();
  if (!name) return { ok: true, items: [] };
  const hit = userCache.get(name);
  if (hit && Date.now() - hit.at < NAME_CACHE_TTL_MS) return { ok: true, items: hit.items };

  const url = USER_BASE + '/base/userManager/queryByFuzzyText.json?fuzzyText=' + encodeURIComponent(name);
  const result = await requestUrl(url, USER_ORIGIN, 'GET', undefined, 'UMS 用户接口');
  if (!result.ok) return result;

  const data = result.data || {};
  const list = Array.isArray(data.info) ? data.info : [];
  const items = list.map(it => {
    const code = String((it && it.code) || '');
    return {
      code: code,
      // GCUID：UMS 返回的 code 去掉前缀 acc（如 acc4eb3…1b → 4eb3…1b）
      gcuid: code.replace(/^acc/, ''),
      key: String((it && it.key) || ''),
      name: String((it && it.value) || ''),
      disable: it && it.disable === true
    };
  }).filter(it => it.name);

  userCache.set(name, { at: Date.now(), items: items });
  // 简单上限，避免长时间运行占用过多内存
  if (userCache.size > 200) userCache.delete(userCache.keys().next().value);
  return { ok: true, items: items };
}

/**
 * 按姓名组批量查询人员：逐个姓名串行查询（上游只支持 nameLike），
 * 命中同名优先，未命中同名时退回模糊结果；按 laborId 去重。
 * @param {string[]} names
 * @param {boolean} [includeInactive] 是否包含离职（INACTIVE）人员
 */
async function queryByNames(names, includeInactive) {
  const list = Array.from(new Set((Array.isArray(names) ? names : [])
    .map(n => String(n == null ? '' : n).trim())
    .filter(Boolean)));
  if (!list.length) return { ok: true, items: [], missing: [], errors: [] };
  if (list.length > GROUP_QUERY_MAX) {
    return { ok: false, message: `姓名组最多支持 ${GROUP_QUERY_MAX} 人` };
  }

  const items = [];
  const seen = {};
  const missing = [];
  const errors = [];

  for (let i = 0; i < list.length; i++) {
    const name = list[i];
    // 缓存按「姓名 + 是否含离职」区分，避免两种模式互相污染
    const cacheKey = name + (includeInactive ? '|all' : '');
    let rows = null;
    const hit = personCache.get(cacheKey);
    if (hit && Date.now() - hit.at < NAME_CACHE_TTL_MS) {
      rows = hit.items;
    } else {
      const result = await queryLabours({ nameLike: name, pageNo: 1, pageSize: 20, includeInactive: includeInactive === true });
      if (!result.ok) {
        errors.push({ name: name, message: result.message || '查询失败' });
        continue;
      }
      rows = result.items || [];
      personCache.set(cacheKey, { at: Date.now(), items: rows });
      if (i < list.length - 1) await new Promise(r => setTimeout(r, GROUP_QUERY_DELAY_MS));
    }

    const exact = rows.filter(p => p.name === name);
    const picked = exact.length ? exact : rows;
    if (!picked.length) {
      missing.push(name);
      continue;
    }
    picked.forEach(p => {
      if (!p.laborId || seen[p.laborId]) return;
      seen[p.laborId] = true;
      items.push(p);
    });
  }

  return { ok: true, items: items, missing: missing, errors: errors };
}

module.exports = { queryLabours, queryByNames, queryUsersByName, getAllConfigs, getAllLevelConfigs, getSubCapacities, saveCapacities, saveLevelCapacities };
