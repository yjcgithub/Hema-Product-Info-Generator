/**
 * 盒马 UMS 商品查询客户端
 *
 * 流程：cookie 接口取 cookie（内存缓存）→ 带 cookie 请求 UMS 商品接口（queryItem/searchItems）。
 * 另提供 queryStock()：按商品编码/条码查库存（接口地址由 UMS_STOCK_URL 配置），
 * 登录态与商品接口共用同一套 cookie 方法与内存缓存。
 * 注意：cookie 必须保持接口返回的原样（URL 编码形式）直接放入 Cookie 头，不能 decode，
 * 否则 UMS 会返回登录页 HTML。
 */
const COOKIE_URL = process.env.UMS_COOKIE_URL || 'https://api.yjmc.xyz/hpe/api/ums/cookie';
const ITEM_URL = process.env.UMS_ITEM_URL || 'https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json';
// 库存接口（fresh-board）：与商品接口不是同一套登录态，cookie 来源单独配置
const STOCK_URL = process.env.UMS_STOCK_URL || 'https://fresh-board.hemaos.com/stockoutOrder/findCurrentStocks';
const STOCK_PARAM = process.env.UMS_STOCK_PARAM || 'skuCode';
const STOCK_WAREHOUSE = process.env.UMS_STOCK_WAREHOUSE || '20005';
// 部门名称 → 库存接口 deptNo（必须与商品实际所属部门一致，否则接口返回 0 条）
const STOCK_DEPT_MAP = {
  '蔬菜部': '107',
  '标准品部': '114',
  '中餐部': '024',
  '肉类禽蛋部': '110',
  '水果部': '108',
  '其他部门': '540104',
  '餐饮联营商部': '025',
  '海鲜水产部': '111',
  '日配部': '112',
  '海鲜岛': '113',
  '烘焙部': '102',
  '卡部': '031',
  '行政部': '198',
  '物流部': '199'
};
// 商品未维护部门（或部门名不在上表）时使用的 deptNo：其他部门
const STOCK_DEPT_DEFAULT = '540104';
// 配置了 UMS_STOCK_DEPT 则忽略映射，所有查询固定用该部门
const STOCK_DEPT_FORCED = (process.env.UMS_STOCK_DEPT || '').trim();
// 库存 cookie：①明文（优先）②接口取（缓存，失败清缓存重取）③都未配置时回退共用 cookie
const STOCK_COOKIE = (process.env.UMS_STOCK_COOKIE || '').trim();
const STOCK_COOKIE_URL = process.env.UMS_STOCK_COOKIE_URL || '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const TIMEOUT_MS = 10000;

let cachedCookie = null;

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

async function fetchCookie() {
  const res = await fetchWithTimeout(COOKIE_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`cookie 接口 HTTP ${res.status}`);
  const data = await res.json();
  const cookie = data && typeof data.cookie === 'string' ? data.cookie.trim() : '';
  if (!cookie) throw new Error('cookie 接口未返回有效 cookie');
  cachedCookie = cookie;
  return cookie;
}

async function getCookie(force) {
  if (!force && cachedCookie) return cachedCookie;
  return fetchCookie();
}

// 库存接口 cookie 缓存（仅 UMS_STOCK_COOKIE_URL 方式使用）
let cachedStockCookie = null;

/**
 * 取库存接口的 cookie
 * ① UMS_STOCK_COOKIE 明文（优先，直接返回，不缓存不刷新）
 * ② UMS_STOCK_COOKIE_URL 接口取（内存缓存，force 时重取）
 * ③ 两者都未配置 → 回退到商品接口的共用 cookie
 */
async function getStockCookie(force) {
  if (STOCK_COOKIE) return STOCK_COOKIE;
  if (!STOCK_COOKIE_URL) return getCookie(force);
  if (!force && cachedStockCookie) return cachedStockCookie;

  const res = await fetchWithTimeout(STOCK_COOKIE_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`库存 cookie 接口 HTTP ${res.status}`);
  const data = await res.json();
  const cookie = String((data && data.cookie) || (data && data.backup) || '').trim();
  if (!cookie) throw new Error('库存 cookie 接口未返回有效 cookie');
  cachedStockCookie = cookie;
  return cookie;
}

// 追加查询参数；URL 里已带同名参数时不重复追加（方便直接把完整示例 URL 配进 UMS_STOCK_URL）
function withParam(url, key, val) {
  if (val === undefined || val === null || val === '') return url;
  const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`[?&]${escaped}=`, 'i').test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(key)}=${encodeURIComponent(val)}`;
}

/**
 * 由商品部门名称解析库存接口的 deptNo
 * ① 配置了 UMS_STOCK_DEPT 时固定用它；② 命中 STOCK_DEPT_MAP；③ 否则用「其他部门」540104
 * @param {string} deptName 商品库中维护的部门名称
 */
function resolveStockDeptNo(deptName) {
  if (STOCK_DEPT_FORCED) return STOCK_DEPT_FORCED;
  const key = String(deptName == null ? '' : deptName).trim().replace(/\s+/g, '');
  return (key && STOCK_DEPT_MAP[key]) || STOCK_DEPT_DEFAULT;
}

/**
 * 调用盒马 UMS 检索商品（条码、编码或名称文本均可）
 * @param {string} searchValue 检索值
 * @returns {Promise<{ok:boolean, items?:Array<{barcode:string,code:string,name:string}>, reason?:string, message?:string}>}
 */
async function requestItems(searchValue) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!value) {
    return { ok: false, reason: 'invalid', message: '请输入商品条码、编码或名称' };
  }

  let lastError = '盒马 UMS 查询失败';
  // 首次用缓存 cookie，失败（含 cookie 失效）后强制刷新重试一次
  for (let attempt = 0; attempt < 2; attempt++) {
    let cookie;
    try {
      cookie = await getCookie(attempt > 0);
    } catch (err) {
      return { ok: false, reason: 'cookie', message: `获取 cookie 失败：${err.message}` };
    }

    let res;
    try {
      res = await fetchWithTimeout(`${ITEM_URL}?searchValue=${encodeURIComponent(value)}`, {
        headers: {
          'Cookie': cookie,
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*'
        }
      });
    } catch (err) {
      lastError = `请求盒马 UMS 失败：${err.message}`;
      continue;
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      // 返回 HTML 登录页说明 cookie 失效
      cachedCookie = null;
      lastError = '盒马 UMS 返回非 JSON（cookie 可能已失效）';
      continue;
    }

    if (!data || data.code !== 200 || !Array.isArray(data.info)) {
      lastError = `盒马 UMS 返回异常（code=${data && data.code}）`;
      continue;
    }

    // 仅保留字段完整的商品（UMS 同时返回 barcode/code/name）
    const items = data.info
      .map(raw => ({
        barcode: String((raw && raw.barcode) || '').trim(),
        code: String((raw && raw.code) || '').trim(),
        name: String((raw && raw.name) || '').trim()
      }))
      .filter(it => it.barcode && it.code && it.name);

    if (items.length === 0) {
      return { ok: false, reason: 'not_found', message: '盒马 UMS 未查询到该商品' };
    }
    return { ok: true, items };
  }

  return { ok: false, reason: 'upstream', message: lastError };
}

/**
 * 按条码/编码查询单个商品（取第一条）
 * @param {string} searchValue 商品条码或编码（纯数字）
 * @returns {Promise<{ok:boolean, item?:{barcode:string,code:string,name:string}, reason?:string, message?:string}>}
 */
async function queryItem(searchValue) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!/^\d+$/.test(value)) {
    return { ok: false, reason: 'invalid', message: '仅支持纯数字的商品条码或编码' };
  }
  const result = await requestItems(value);
  if (!result.ok) return result;
  return { ok: true, item: result.items[0] };
}

/**
 * 文本/条码检索，返回多条（供商品名称下拉选择）
 * @param {string} searchValue 检索值（条码、编码或名称）
 * @param {number} [limit] 返回条数上限（默认 20，最大 50）
 * @returns {Promise<{ok:boolean, items?:Array, reason?:string, message?:string}>}
 */
async function searchItems(searchValue, limit) {
  const result = await requestItems(searchValue);
  if (!result.ok) return result;
  const n = Math.max(1, Math.min(50, parseInt(limit, 10) || 20));
  return { ok: true, items: result.items.slice(0, n) };
}

/**
 * 查询盒马库存（fresh-board，只读）
 *
 * 接口：{UMS_STOCK_URL}?skuCode=<商品编码或条码>&warehouseCode=<UMS_STOCK_WAREHOUSE>&deptNo=<按部门名称映射>
 * 登录态：单列一套（UMS_STOCK_COOKIE / UMS_STOCK_COOKIE_URL，见 getStockCookie），
 *         未配置时回退商品接口的共用 cookie；失败清缓存刷新重试一次。
 * 失败语义：302 跳 portal.hemaos.com 或 401/403 → reason:'auth'。
 *
 * @param {string} searchValue 商品编码或条码（对应接口的 skuCode）
 * @param {string} [deptName] 商品部门名称，用于解析 deptNo（见 resolveStockDeptNo）
 * @returns {Promise<{ok:boolean, stock?:object, reason?:string, message?:string}>}
 */
async function queryStock(searchValue, deptName) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!value) {
    return { ok: false, reason: 'invalid', message: '请输入商品条码或编码' };
  }

  const url = withParam(
    withParam(withParam(STOCK_URL, STOCK_PARAM, value), 'warehouseCode', STOCK_WAREHOUSE),
    'deptNo',
    resolveStockDeptNo(deptName)
  );
  let lastError = '库存查询失败';
  let lastReason = 'upstream';

  for (let attempt = 0; attempt < 2; attempt++) {
    let cookie;
    try {
      cookie = await getStockCookie(attempt > 0);
    } catch (err) {
      return { ok: false, reason: 'cookie', message: `获取 cookie 失败：${err.message}` };
    }

    let res;
    try {
      res = await fetchWithTimeout(url, {
        redirect: 'manual', // 不自动跟随，便于识别跳 portal 的登录页
        headers: {
          'Cookie': cookie,
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest',
          'Referer': 'https://fresh-board.hemaos.com/'
        }
      });
    } catch (err) {
      lastError = `请求库存接口失败：${err.message}`;
      continue;
    }

    // 登录态失效：302/303 跳 portal.hemaos.com，或直接 401/403
    if ([301, 302, 303, 307, 308, 401, 403].includes(res.status)) {
      const location = res.headers.get('location') || '';
      lastReason = (res.status === 401 || res.status === 403 || /portal\.hemaos\.com/.test(location)) ? 'auth' : 'upstream';
      lastError = lastReason === 'auth'
        ? '库存接口未登录（登录态缺失或已过期）'
        : `库存接口 HTTP ${res.status}`;
      cachedCookie = null;      // 清缓存，重试时重新取 cookie
      cachedStockCookie = null;
      continue;
    }

    if (!res.ok) {
      lastError = `库存接口 HTTP ${res.status}`;
      continue;
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      cachedCookie = null;
      cachedStockCookie = null;
      lastError = '库存接口返回非 JSON（登录态可能已失效）';
      continue;
    }

    // 业务失败：统一按上游异常返回 message（success=false / error 字段）
    if (data.success === false || data.error) {
      cachedCookie = null;
      cachedStockCookie = null;
      lastError = data.message || data.errMsg || data.msg || '库存接口返回异常';
      continue;
    }
    if (data.code !== undefined && Number(data.code) !== 200 && Number(data.code) !== 0) {
      lastError = data.message || data.msg || `库存接口返回异常（code=${data.code}）`;
      continue;
    }
    return { ok: true, stock: data };
  }

  return { ok: false, reason: lastReason, message: lastError };
}

module.exports = { queryItem, searchItems, queryStock };

