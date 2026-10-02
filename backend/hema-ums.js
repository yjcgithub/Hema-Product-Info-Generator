/**
 * 盒马 UMS 商品查询客户端
 *
 * 流程：cookie 接口取 cookie（内存缓存）→ 带 cookie 请求 UMS 商品接口。
 * 注意：cookie 必须保持接口返回的原样（URL 编码形式）直接放入 Cookie 头，不能 decode，
 * 否则 UMS 会返回登录页 HTML。
 */
const COOKIE_URL = process.env.UMS_COOKIE_URL || 'https://api.yjmc.xyz/hpe/api/ums/cookie';
const ITEM_URL = process.env.UMS_ITEM_URL || 'https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json';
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

module.exports = { queryItem, searchItems };

