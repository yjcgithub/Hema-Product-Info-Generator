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
// 商品信息接口（fresh-board 门户 SKU 列表）：关键词参数默认 skuName，其余为固定查询参数
const ITEM_URL = process.env.UMS_ITEM_URL || 'https://fresh-board.hemaos.com/portalSkuInfo/listSkuInfo';
const ITEM_PARAM = process.env.UMS_ITEM_PARAM || 'skuName';
const ITEM_FIXED_PARAMS = [
  ['pageSize', '50'],
  ['searchType', '1'],
  ['sortField', '4'],
  ['deptNo', ''],
  ['desc', 'true'],
  ['pageIndex', '1']
];
// 条码补全接口（旧 UMS）：新门户接口不返回条码，缺失时按 skuCode 回查一次
const BARCODE_URL = process.env.UMS_BARCODE_URL || 'https://ums.hemaos.com/base/itemManager/querySearchItemWithCargoOwner.json';
// 补货单查询接口（shop 子系统）：POST JSON，需把 cookie 里的 X-XSRF-TOKEN 同时放进 xsrf-token 头
// B2C 批次单查询（打包单接口）：用于历史批次补全打包人 / 滑道
const B2C_BATCH_URL = process.env.UMS_B2C_BATCH_URL || 'https://ums.hemaos.com/out/b2cBatchOrderManager/listB2cBatchOrder.json';
const REPLENISH_URL = process.env.UMS_REPLENISH_URL || 'https://shop.hemaos.com/replenish/listPageOfPost';
const REPLENISH_ORIGIN = process.env.UMS_REPLENISH_ORIGIN || 'https://portalpro.hemaos.com';
const REPLENISH_STATUS_DEFAULT = ['100', '300', '900'];
// 移库记录查询接口（soc 子系统）：GET，按操作日期 + 商品编码分页查询
const MOVE_URL = process.env.UMS_MOVE_URL || 'https://soc.hemaos.com/sameDeptMoveRecord/list';
const MOVE_ORIGIN = process.env.UMS_MOVE_ORIGIN || 'https://soc.hemaos.com';
// 流水查询（rest-hm WDK 异步查询）：先 asynRun 拿 taskId，再 getAsynResult 轮询结果
const FLOW_URL = process.env.UMS_FLOW_URL || 'https://rest-hm.hemaos.com/bundle/http.json';
const FLOW_ORIGIN = process.env.UMS_FLOW_ORIGIN || 'https://portalpro.hemaos.com';
const FLOW_NODE_KEY = process.env.UMS_FLOW_NODE_KEY || 'GPILogDetailWithoutGroupBy.query';
const FLOW_WAREHOUSE_ID = process.env.UMS_FLOW_WAREHOUSE_ID || '24442432';
const FLOW_WAREHOUSE_NAME = process.env.UMS_FLOW_WAREHOUSE_NAME || '昆明盒马鲜生顺城购物中心店';
const FLOW_USER_ID = process.env.UMS_FLOW_USER_ID || '519860016';
const FLOW_MERCHANT_CODE = process.env.UMS_FLOW_MERCHANT_CODE || 'HM';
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

let cachedCookies = null; // [主账号 cookie, 备用账号 cookie]

function fetchWithTimeout(url, options) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  return fetch(url, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
}

// 从 cookie 接口返回值里收集主/备 cookie（去重、去空）
function collectCookies(data) {
  const list = [];
  [data && data.cookie, data && data.backup].forEach(function(value) {
    const cookie = typeof value === 'string' ? value.trim() : '';
    if (cookie && !list.includes(cookie)) list.push(cookie);
  });
  return list;
}

async function fetchCookies() {
  const res = await fetchWithTimeout(COOKIE_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`cookie 接口 HTTP ${res.status}`);
  const data = await res.json();
  const list = collectCookies(data);
  if (!list.length) throw new Error('cookie 接口未返回有效 cookie');
  cachedCookies = list;
  return list;
}

async function getCookies(force) {
  if (!force && cachedCookies && cachedCookies.length) return cachedCookies;
  return fetchCookies();
}

/**
 * 主 → 备 cookie 依次尝试；一轮都失败后强制刷新 cookie 再试一轮。
 * worker(cookie) 返回：
 *   { done: true, result }                最终结果（成功，或不可换 cookie 的业务失败）
 *   { done: false, reason, message }      本次 cookie 失败，换下一个
 */
async function withCookieFallback(getCookiesFn, worker) {
  let last = { ok: false, reason: 'upstream', message: '盒马 UMS 查询失败' };
  for (let round = 0; round < 2; round++) {
    let cookies;
    try {
      cookies = await getCookiesFn(round > 0);
    } catch (err) {
      return { ok: false, reason: 'cookie', message: `获取 cookie 失败：${err.message}` };
    }
    for (let i = 0; i < cookies.length; i++) {
      const outcome = await worker(cookies[i]);
      if (outcome && outcome.done) return outcome.result;
      if (outcome) {
        last = { ok: false, reason: outcome.reason || 'upstream', message: outcome.message || last.message };
      }
    }
  }
  return last;
}

// 库存接口 cookie 缓存（仅 UMS_STOCK_COOKIE_URL 方式使用）
let cachedStockCookies = null;

/**
 * 取库存接口的 cookie 列表（主 → 备）
 * ① UMS_STOCK_COOKIE 明文（优先，直接返回，不缓存不刷新）
 * ② UMS_STOCK_COOKIE_URL 接口取（内存缓存，force 时重取）
 * ③ 两者都未配置 → 回退到商品接口的共用 cookie
 */
async function getStockCookies(force) {
  if (STOCK_COOKIE) return [STOCK_COOKIE];
  if (!STOCK_COOKIE_URL) return getCookies(force);
  if (!force && cachedStockCookies && cachedStockCookies.length) return cachedStockCookies;

  const res = await fetchWithTimeout(STOCK_COOKIE_URL, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`库存 cookie 接口 HTTP ${res.status}`);
  const data = await res.json();
  const list = collectCookies(data);
  if (!list.length) throw new Error('库存 cookie 接口未返回有效 cookie');
  cachedStockCookies = list;
  return list;
}

// 追加查询参数；URL 里已带同名参数时不重复追加（方便直接把完整示例 URL 配进 UMS_STOCK_URL）
function withParam(url, key, val) {
  if (val === undefined || val === null || val === '') return url;
  const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`[?&]${escaped}=`, 'i').test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${encodeURIComponent(key)}=${encodeURIComponent(val)}`;
}

// 设置查询参数（已存在则替换值）：商品接口允许直接配完整示例 URL，但 skuName 必须按本次输入覆盖
function setParam(url, key, val) {
  const escaped = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`([?&])${escaped}=[^&]*`);
  const pair = `${encodeURIComponent(key)}=${encodeURIComponent(val == null ? '' : val)}`;
  if (re.test(url)) return url.replace(re, `$1${pair}`);
  return `${url}${url.includes('?') ? '&' : '?'}${pair}`;
}

// 部门代码 → 名称（库存映射表的反向查找，用于接口只返回 deptNo 时回填部门名）
const DEPT_NO_TO_NAME = Object.keys(STOCK_DEPT_MAP).reduce((acc, name) => {
  acc[STOCK_DEPT_MAP[name]] = name;
  return acc;
}, {});

/**
 * 由部门代码（如库存接口返回的 departmentCode）反查部门名称
 * @param {string} deptNo 部门代码
 * @returns {string} 部门名称，未命中返回空字符串
 */
function getDeptNameByCode(deptNo) {
  const key = String(deptNo == null ? '' : deptNo).trim();
  return key ? (DEPT_NO_TO_NAME[key] || '') : '';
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
 * 从接口响应中定位 SKU 数组（兼容 list / records / rows / info 等常见包裹）
 * 返回 null 表示结构未识别；返回空数组表示接口正常但没有数据
 */
function extractSkuList(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  const candidates = [
    data.data && data.data.dataList,
    data.data && data.data.list,
    data.data && data.data.records,
    data.data && data.data.rows,
    data.data && data.data.items,
    data.data && data.data.data,
    data.dataList,
    data.list,
    data.records,
    data.rows,
    data.items,
    data.info,
    data.result && data.result.list,
    data.result && data.result.records
  ];
  for (let i = 0; i < candidates.length; i++) {
    if (Array.isArray(candidates[i])) return candidates[i];
  }
  return null;
}

// 按候选字段名取值（空串/undefined/null 视为未命中）
function pickField(raw, keys) {
  for (let i = 0; i < keys.length; i++) {
    const v = raw && raw[keys[i]];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

// 单条 SKU → 商品库字段（部门优先取名称，只有 deptNo 时按映射表反查）
function toSkuItem(raw) {
  let deptName = pickField(raw, ['deptName', 'departmentName', 'deptNm', 'dept']);
  if (!deptName) {
    const deptNo = pickField(raw, ['deptNo', 'deptCode', 'departmentCode']);
    if (deptNo && DEPT_NO_TO_NAME[deptNo]) deptName = DEPT_NO_TO_NAME[deptNo];
  }
  return {
    barcode: pickField(raw, ['barcode', 'barCode', 'skuBarcode', 'itemBarcode']),
    code: pickField(raw, ['skuCode', 'itemCode', 'code', 'goodsCode']),
    name: pickField(raw, ['skuName', 'itemName', 'name', 'goodsName']),
    deptName: deptName
  };
}

/**
 * 调用盒马 UMS 检索商品（条码、编码或名称文本均可）
 * 接口：{UMS_ITEM_URL}?pageSize=50&searchType=1&sortField=4&deptNo=&desc=true&{UMS_ITEM_PARAM}=<检索值>&pageIndex=1
 * @param {string} searchValue 检索值
 * @returns {Promise<{ok:boolean, items?:Array<{barcode:string,code:string,name:string,deptName:string}>, reason?:string, message?:string}>}
 */
async function requestItems(searchValue) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!value) {
    return { ok: false, reason: 'invalid', message: '请输入商品条码、编码或名称' };
  }

  // 固定参数（pageSize/searchType/...）+ 本次检索值；已配在 URL 里的同名参数会被覆盖
  let url = ITEM_URL;
  ITEM_FIXED_PARAMS.forEach(([k, v]) => { url = setParam(url, k, v); });
  url = setParam(url, ITEM_PARAM, value);

  return withCookieFallback(getCookies, async (cookie) => {
    let res;
    try {
      res = await fetchWithTimeout(url, {
        headers: {
          'Cookie': cookie,
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*'
        }
      });
    } catch (err) {
      return { done: false, reason: 'upstream', message: `请求盒马 UMS 失败：${err.message}` };
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      // 返回 HTML 登录页说明 cookie 失效
      cachedCookies = null;
      return { done: false, reason: 'auth', message: '盒马 UMS 返回非 JSON（登录态可能已失效）' };
    }

    const list = extractSkuList(data);
    if (!list) {
      const okFlag = data && (data.success === true || Number(data.code) === 200);
      if (okFlag) return { done: true, result: { ok: false, reason: 'not_found', message: '盒马 UMS 未查询到该商品' } };
      cachedCookies = null;
      return {
        done: false,
        reason: 'upstream',
        message: `盒马 UMS 返回结构未识别（keys=${Object.keys(data || {}).slice(0, 8).join(',')}）`
      };
    }

    // 新门户接口不返回条码，这里只要求编码+名称；条码由 queryItem() 补齐
    const items = list.map(toSkuItem).filter(it => it.code && it.name);
    if (items.length === 0) {
      if (list.length > 0) {
        return {
          done: true,
          result: {
            ok: false,
            reason: 'upstream',
            message: `盒马 UMS 返回 ${list.length} 条但字段未识别（keys=${Object.keys(list[0] || {}).slice(0, 10).join(',')}）`
          }
        };
      }
      return { done: true, result: { ok: false, reason: 'not_found', message: '盒马 UMS 未查询到该商品' } };
    }
    return { done: true, result: { ok: true, items } };
  });
}

/**
 * 条码补全：调用旧 UMS 接口按编码/条码/名称检索，取第一条带条码的结果
 * （新门户接口 listSkuInfo 不返回条码；失败一律返回 null，由调用方兜底）
 * @param {string} searchValue 商品编码/条码/名称
 * @returns {Promise<{barcode:string, code:string, name:string}|null>}
 */
async function fetchBarcode(searchValue) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!value) return null;
  let cookies;
  try {
    cookies = await getCookies();
  } catch (err) {
    return null;
  }
  // 主 → 备依次尝试，任一可用即可
  for (let i = 0; i < cookies.length; i++) {
    try {
      const res = await fetchWithTimeout(`${BARCODE_URL}?searchValue=${encodeURIComponent(value)}`, {
        headers: {
          'Cookie': cookies[i],
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*'
        }
      });
      const data = JSON.parse(await res.text());
      const list = Array.isArray(data && data.info) ? data.info
        : (Array.isArray(data && data.data) ? data.data : []);
      for (let j = 0; j < list.length; j++) {
        const raw = list[j] || {};
        const barcode = String(raw.barcode || '').trim();
        if (barcode) {
          return {
            barcode: barcode,
            code: String(raw.code || '').trim(),
            name: String(raw.name || '').trim()
          };
        }
      }
    } catch (err) {
      // 忽略：条码补全失败不影响主流程，换下一个 cookie
    }
  }
  return null;
}

/**
 * 按条码/编码查询单个商品（取第一条）
 * 新门户接口不返回条码：先用旧接口按 skuCode 回查条码，查不到时若输入本身形如条码则直接采用
 * @param {string} searchValue 商品条码或编码（纯数字）
 * @returns {Promise<{ok:boolean, item?:{barcode:string,code:string,name:string,deptName:string}, reason?:string, message?:string}>}
 */
async function queryItem(searchValue) {
  const value = String(searchValue == null ? '' : searchValue).trim();
  if (!/^\d+$/.test(value)) {
    return { ok: false, reason: 'invalid', message: '仅支持纯数字的商品条码或编码' };
  }
  const result = await requestItems(value);
  if (!result.ok) return result;

  const item = result.items[0];
  if (!item.barcode) {
    const bc = await fetchBarcode(item.code);
    if (bc && bc.barcode) {
      item.barcode = bc.barcode;
      if (!item.name && bc.name) item.name = bc.name;
    } else if (/^\d{8,14}$/.test(value) && value !== item.code) {
      item.barcode = value; // 输入本身就是条码
    }
  }
  if (!item.barcode) {
    return { ok: false, reason: 'barcode', message: '盒马 UMS 未返回该商品条码，无法补录；请改用商品条码查询' };
  }
  return { ok: true, item };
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
 * 登录态：单列一套（UMS_STOCK_COOKIE / UMS_STOCK_COOKIE_URL，见 getStockCookies），
 *         接口来源按「主 → 备」双 cookie 兜底（明文来源只有一条，无法切换）；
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
  return withCookieFallback(getStockCookies, async (cookie) => {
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
      return { done: false, reason: 'upstream', message: `请求库存接口失败：${err.message}` };
    }

    // 登录态失效：302/303 跳 portal.hemaos.com，或直接 401/403
    if ([301, 302, 303, 307, 308, 401, 403].includes(res.status)) {
      const location = res.headers.get('location') || '';
      const authFail = res.status === 401 || res.status === 403 || /portal\.hemaos\.com/.test(location);
      cachedCookies = null;      // 清缓存，重试时重新取 cookie
      cachedStockCookies = null;
      return {
        done: false,
        reason: authFail ? 'auth' : 'upstream',
        message: authFail ? '库存接口未登录（登录态缺失或已过期）' : `库存接口 HTTP ${res.status}`
      };
    }

    if (!res.ok) {
      return { done: false, reason: 'upstream', message: `库存接口 HTTP ${res.status}` };
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      cachedCookies = null;
      cachedStockCookies = null;
      return { done: false, reason: 'auth', message: '库存接口返回非 JSON（登录态可能已失效）' };
    }

    // 业务失败：统一按上游异常返回 message（success=false / error 字段）
    if (data.success === false || data.error) {
      cachedCookies = null;
      cachedStockCookies = null;
      return {
        done: false,
        reason: 'upstream',
        message: data.message || data.errMsg || data.msg || '库存接口返回异常'
      };
    }
    if (data.code !== undefined && Number(data.code) !== 200 && Number(data.code) !== 0) {
      return {
        done: false,
        reason: 'upstream',
        message: data.message || data.msg || `库存接口返回异常（code=${data.code}）`
      };
    }
    return { done: true, result: { ok: true, stock: data } };
  });
}

/**
 * 从 Cookie 串里取某个键的值（原样解码，用于把 X-XSRF-TOKEN 同步到 xsrf-token 头）
 */
function cookieValue(cookie, key) {
  const m = String(cookie || '').match(new RegExp(`(?:^|;\\s*)${key}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : '';
}

/**
 * 查询补货单（shop 子系统，只读）
 *
 * 接口：POST {UMS_REPLENISH_URL}，body
 *   { pageSize, pageIndex, demandTimeFrom, demandTimeTo, statusList, umsTaskDetailStatusList, skuCode }
 * 登录态：复用商品接口的共用 cookie，并把其中的 X-XSRF-TOKEN 同步到 xsrf-token 请求头。
 * 实测：umsTaskDetailStatusList 才是有效筛选（100/300 待处理、900 已完成、999 已关闭）；
 *       skuCode 可空（空则返回全店补货单），支持商品编码或短条码。
 *
 * @param {{skuCode?:string, from?:string, to?:string, statusList?:string[], taskStatus?:string, pageSize?:number, pageIndex?:number}} opts
 * @returns {Promise<{ok:boolean, items?:Array, total?:number, reason?:string, message?:string}>}
 */
/**
 * 按批次单号查 B2C 批次单（打包单接口）：补齐历史批次缺的打包人 / 滑道
 * @param {string} code 批次单号（externalBatchCode）
 * @param {{day?:string}} opts day=东八区 YYYY-MM-DD（按该天查；不传则用今天）
 * @returns {Promise<{ok:boolean, found?:boolean, item?:object, message?:string, reason?:string}>}
 */
async function queryB2cBatchOrder(code, opts) {
  const no = String(code == null ? '' : code).trim();
  if (!no) return { ok: false, reason: 'invalid', message: '缺少批次单号' };
  const day = String((opts && opts.day) || '').trim() ||
    new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const url = B2C_BATCH_URL +
    '?externalBatchCode=' + encodeURIComponent(no) +
    '&batchProperty=&batchStatus=&index=0&num=50' +
    '&startDate=' + encodeURIComponent(day + ' 00:00:00').replace(/%20/g, '+') +
    '&endDate=' + encodeURIComponent(day + ' 23:59:59').replace(/%20/g, '+');

  return withCookieFallback(getCookies, async (cookie) => {
    let res;
    try {
      res = await fetchWithTimeout(url, {
        headers: {
          'Cookie': cookie,
          'User-Agent': UA,
          'Accept': 'application/json, text/plain, */*',
          'Referer': 'https://ums.hemaos.com/'
        }
      });
    } catch (err) {
      return { done: false, reason: 'upstream', message: '请求打包单接口失败：' + err.message };
    }
    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      cachedCookies = null;
      return { done: false, reason: 'auth', message: 'UMS 打包单接口返回非 JSON（登录态可能已失效）' };
    }
    const list = (data && data.info && Array.isArray(data.info.list)) ? data.info.list : [];
    const hit = list.find(function (x) { return String(x && x.externalBatchCode) === no; });
    if (!hit) {
      return { done: true, result: { ok: true, found: false, message: '打包单接口没有该批次（当天 ' + day + '）' } };
    }
    return {
      done: true,
      result: {
        ok: true,
        found: true,
        item: {
          batchOrderNo: no,
          operatorName: String(hit.operatorName || ''),   // 打包人
          slideway: hit.slideway == null ? '' : String(hit.slideway),
          batchStatusText: String(hit.batchStatusText || ''),
          startPackingDate: String(hit.startPackingDate || ''),
          endPackingDate: String(hit.endPackingDate || ''),
          containerCodes: Array.isArray(hit.containerCodes) ? hit.containerCodes : [],
          waveCode: String(hit.waveCode || ''),
          childOrderQuanity: hit.childOrderQuanity == null ? null : Number(hit.childOrderQuanity),
          day: day
        }
      }
    };
  });
}

async function queryReplenish(opts) {
  const options = opts || {};
  const skuCode = String(options.skuCode == null ? '' : options.skuCode).trim();
  const from = String(options.from || '').trim();
  const to = String(options.to || '').trim();
  // statusList 为操作状态（umsTaskDetailStatusList）；taskStatus 为任务状态（当前仅 11=已下发）
  const statuses = (Array.isArray(options.statusList) ? options.statusList : REPLENISH_STATUS_DEFAULT)
    .map(s => String(s).trim()).filter(s => /^\d+$/.test(s));
  const taskStatus = /^\d+$/.test(String(options.taskStatus || '').trim())
    ? String(options.taskStatus).trim()
    : '';
  const pageSize = Math.max(1, Math.min(200, parseInt(options.pageSize, 10) || 50));
  const pageIndex = Math.max(1, parseInt(options.pageIndex, 10) || 1);

  // 单次上游请求（主 → 备 cookie 兜底，一轮都失败后刷新重试）
  async function postOnce(detailStatuses, task) {
    return withCookieFallback(getCookies, async (cookie) => {
      const headers = {
        'accept': 'application/json, text/plain, */*',
        'content-type': 'application/json;charset=UTF-8',
        'Cookie': cookie,
        'Origin': REPLENISH_ORIGIN,
        'Referer': `${REPLENISH_ORIGIN}/pages/replenishAndStock.html`,
        'User-Agent': UA
      };
      const xsrf = cookieValue(cookie, 'X-XSRF-TOKEN');
      if (xsrf) headers['xsrf-token'] = xsrf;

      const payload = {
        pageSize: pageSize,
        pageIndex: pageIndex,
        demandTimeFrom: from,
        demandTimeTo: to,
        statusList: detailStatuses,
        umsTaskDetailStatusList: detailStatuses,
        skuCode: skuCode
      };
      if (task) payload.taskStatus = task;

      let res;
      try {
        res = await fetchWithTimeout(REPLENISH_URL, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify(payload)
        });
      } catch (err) {
        return { done: false, reason: 'upstream', message: `请求补货接口失败：${err.message}` };
      }

      if (!res.ok) {
        return { done: false, reason: 'upstream', message: `补货接口 HTTP ${res.status}` };
      }

      const text = await res.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch (err) {
        cachedCookies = null;
        return { done: false, reason: 'auth', message: '补货接口返回非 JSON（登录态可能已失效）' };
      }

      if (data.success === false) {
        return { done: true, result: { ok: false, reason: 'upstream', message: data.message || data.errMsg || '补货接口返回异常' } };
      }
      const d = data.data || {};
      const items = Array.isArray(d.dataList) ? d.dataList : [];
      return { done: true, result: { ok: true, items: items, total: Number(d.totalCount) || items.length } };
    });
  }

  // 操作状态与任务状态（已下发）在接口中是不同的筛选维度，需分别查询后合并
  const requests = [];
  if (statuses.length) requests.push({ statuses: statuses, task: '' });
  if (taskStatus) requests.push({ statuses: [], task: taskStatus });

  let all = [];
  let total = 0;
  let okAny = false;
  let lastError = '补货查询失败';
  for (const req of requests) {
    const r = await postOnce(req.statuses, req.task);
    if (!r.ok) { lastError = r.message; continue; }
    okAny = true;
    all = all.concat(r.items);
    total += r.total;
  }
  if (!okAny) return { ok: false, reason: 'upstream', message: lastError };

  const seen = {};
  const items = all.filter(it => {
    const key = it.taskId || it.optOrderNo ||
      [it.skuCode, it.demandTime, it.fromCabinetCode, it.toCabinetCode].join('|');
    if (seen[key]) return false;
    seen[key] = true;
    return true;
  });
  items.sort((a, b) => String(b.demandTime || '').localeCompare(String(a.demandTime || '')));
  return { ok: true, items: items, total: Math.max(total, items.length) };
}

/**
 * 查询同部门移库记录（soc 子系统，只读）
 *
 * 接口：GET {UMS_MOVE_URL}?operateStartDate=&operateEndDate=&skuCode=&fromStorageLocationCode=&toStorageLocationCode=&pageNo=&pageSize=
 * 登录态：复用商品接口的共用 cookie，并把其中的 X-XSRF-TOKEN 同步到 xsrf-token 请求头。
 * 说明：skuCode 只接受商品编码（不支持条码）；日期按操作时间筛选、含首尾；
 *       fromStorageLocationCode / toStorageLocationCode 为上游原生支持的移出/移入库位筛选；
 *       返回 data 是数组且没有 total，需用「返回条数 === pageSize」判断是否还有下一页。
 *
 * @param {{skuCode?:string, from:string, to:string, fromLoc?:string, toLoc?:string, pageNo?:number, pageSize?:number}} opts
 * @returns {Promise<{ok:boolean, items?:Array, pageNo?:number, pageSize?:number, reason?:string, message?:string}>}
 */
async function queryMoveRecords(opts) {
  const options = opts || {};
  const skuCode = String(options.skuCode == null ? '' : options.skuCode).trim();
  const from = String(options.from || '').trim();
  const to = String(options.to || '').trim();
  const fromLoc = String(options.fromLoc == null ? '' : options.fromLoc).trim();
  const toLoc = String(options.toLoc == null ? '' : options.toLoc).trim();
  const pageNo = Math.max(1, parseInt(options.pageNo, 10) || 1);
  const pageSize = Math.max(1, Math.min(100, parseInt(options.pageSize, 10) || 50));
  if (!from || !to) {
    return { ok: false, reason: 'invalid', message: '请选择操作日期' };
  }

  const params = [
    ['operateStartDate', from],
    ['operateEndDate', to],
    ['pageNo', pageNo],
    ['pageSize', pageSize]
  ];
  if (skuCode) params.push(['skuCode', skuCode]);
  if (fromLoc) params.push(['fromStorageLocationCode', fromLoc]);
  if (toLoc) params.push(['toStorageLocationCode', toLoc]);
  const query = params.map(p => encodeURIComponent(p[0]) + '=' + encodeURIComponent(p[1])).join('&');
  const url = MOVE_URL + (MOVE_URL.includes('?') ? '&' : '?') + query;

  return withCookieFallback(getCookies, async (cookie) => {
    const headers = {
      'accept': 'application/json, text/plain, */*',
      'Cookie': cookie,
      'Origin': MOVE_ORIGIN,
      'Referer': `${MOVE_ORIGIN}/`,
      'User-Agent': UA
    };
    const xsrf = cookieValue(cookie, 'X-XSRF-TOKEN');
    if (xsrf) headers['xsrf-token'] = xsrf;

    let res;
    try {
      res = await fetchWithTimeout(url, { headers: headers, redirect: 'manual' });
    } catch (err) {
      return { done: false, reason: 'upstream', message: `请求移库接口失败：${err.message}` };
    }

    if ([301, 302, 303, 307, 308, 401, 403].includes(res.status)) {
      cachedCookies = null;
      return { done: false, reason: 'auth', message: '移库接口未登录（登录态缺失或已过期）' };
    }
    if (!res.ok) {
      return { done: false, reason: 'upstream', message: `移库接口 HTTP ${res.status}` };
    }

    const text = await res.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      cachedCookies = null;
      return { done: false, reason: 'auth', message: '移库接口返回非 JSON（登录态可能已失效）' };
    }
    if (data.success === false || (data.code !== undefined && String(data.code) !== '200')) {
      return { done: true, result: { ok: false, reason: 'upstream', message: data.message || data.msg || '移库接口返回异常' } };
    }
    return {
      done: true,
      result: {
        ok: true,
        items: Array.isArray(data.data) ? data.data : [],
        pageNo: pageNo,
        pageSize: pageSize
      }
    };
  });
}

/**
 * 查询库存流水（rest-hm WDK 异步接口，只读）
 *
 * 流程：① method=asynRun 提交查询，返回 taskId（缓存键字符串）；
 *      ② method=getAsynResult&paramTypes=java.lang.String&params={"taskId":"..."} 轮询，
 *         result.resultMap.sqlScript.result = { queryResult[], totalCount, fieldList }。
 * 说明：cabinetCode 可为空（空则查全部库位）；日期按操作时间筛选（含首尾，北京时间）；
 *       deptCodes 由商品部门名称映射（未维护则不传）。
 *
 * @param {{skuCode:string, from:string, to:string, cabinetCode?:string, deptName?:string, pageNo?:number, pageSize?:number}} opts
 */
async function queryFlowRecords(opts) {
  const options = opts || {};
  const skuCode = String(options.skuCode == null ? '' : options.skuCode).trim();
  const from = String(options.from || '').trim();
  const to = String(options.to || '').trim();
  const cabinetCode = String(options.cabinetCode == null ? '' : options.cabinetCode).trim();
  // 业务活动类型（inventoryBizType，0=全部）、操作单类型（orderType，数字码）、需求单类型（planOrderType，字符串码）
  const actionType = String(options.actionType == null ? '' : options.actionType).trim() || '0';
  const orderType = String(options.orderType == null ? '' : options.orderType).trim();
  const planOrderType = String(options.planOrderType == null ? '' : options.planOrderType).trim();
  const deptName = String(options.deptName || '').trim().replace(/\s+/g, '');
  const deptCodes = deptName ? (STOCK_DEPT_MAP[deptName] || '') : '';
  const pageNo = Math.max(1, parseInt(options.pageNo, 10) || 1);
  const pageSize = Math.max(1, Math.min(100, parseInt(options.pageSize, 10) || 50));
  if (!skuCode) return { ok: false, reason: 'invalid', message: '缺少商品编码' };
  if (!from || !to) return { ok: false, reason: 'invalid', message: '请选择查询日期' };

  const flowParams = {
    queryBeginTime: from + ' 00:00:00',
    queryEndTime: to + ' 23:59:59',
    cabinetCode: cabinetCode,
    inventoryBizType: actionType,
    skuCode: skuCode,
    warehouseCode: STOCK_WAREHOUSE,
    merchantCode: FLOW_MERCHANT_CODE,
    warehouseId: /^\d+$/.test(FLOW_WAREHOUSE_ID) ? Number(FLOW_WAREHOUSE_ID) : FLOW_WAREHOUSE_ID,
    warehouseType: 1,
    warehouseName: FLOW_WAREHOUSE_NAME,
    userId: /^\d+$/.test(FLOW_USER_ID) ? Number(FLOW_USER_ID) : FLOW_USER_ID,
    deptCodes: deptCodes
  };
  if (orderType) flowParams.orderType = /^\d+$/.test(orderType) ? Number(orderType) : orderType;
  if (planOrderType) flowParams.planOrderType = planOrderType;

  const requestParam = {
    requestParam: {
      pageQuery: { needTotalCount: true, pageSize: pageSize, pageNum: pageNo },
      nodeKey: FLOW_NODE_KEY,
      params: flowParams
    }
  };
  const runUrl = FLOW_URL +
    '?spiId=wdk-dsl-spi&spiVersion=1.0.0&method=asynRun&bundleId=wdk-dsl-spi_wdk_ums_metrics' +
    '&paramTypes=com.wdk.olap.dsl.api.RequestParam&params=' + encodeURIComponent(JSON.stringify(requestParam));

  return withCookieFallback(getCookies, async (cookie) => {
    const headers = {
      'accept': 'application/json, text/plain, */*',
      'Cookie': cookie,
      'Origin': FLOW_ORIGIN,
      'Referer': `${FLOW_ORIGIN}/`,
      'User-Agent': UA
    };
    const xsrf = cookieValue(cookie, 'X-XSRF-TOKEN');
    if (xsrf) headers['xsrf-token'] = xsrf;

    // ① 提交异步查询，拿到 taskId
    let taskId = '';
    try {
      const r = await fetchWithTimeout(runUrl, { headers: headers, redirect: 'manual' });
      if ([301, 302, 303, 307, 308, 401, 403].includes(r.status)) {
        cachedCookies = null;
        return { done: false, reason: 'auth', message: '流水接口未登录（登录态缺失或已过期）' };
      }
      if (!r.ok) {
        return { done: false, reason: 'upstream', message: `流水接口 HTTP ${r.status}` };
      }
      const data = await r.json();
      if (!data.success || typeof data.result !== 'string') {
        return {
          done: true,
          result: { ok: false, reason: 'upstream', message: data.errorMsg || data.message || '流水查询启动失败' }
        };
      }
      taskId = data.result;
    } catch (err) {
      cachedCookies = null;
      return { done: false, reason: 'auth', message: '流水接口返回非 JSON（登录态可能已失效）' };
    }

    // ② 轮询异步结果（最多 8 次，间隔 600ms）
    const pollUrl = FLOW_URL +
      '?spiId=wdk-dsl-spi&spiVersion=1.0.0&method=getAsynResult&bundleId=wdk-dsl-spi_wdk_ums_metrics' +
      '&paramTypes=java.lang.String&params=' + encodeURIComponent(JSON.stringify({ taskId: taskId }));

    for (let i = 0; i < 8; i++) {
      let data;
      try {
        const r = await fetchWithTimeout(pollUrl, { headers: headers, redirect: 'manual' });
        if ([301, 302, 303, 307, 308, 401, 403].includes(r.status)) {
          cachedCookies = null;
          return { done: false, reason: 'auth', message: '流水接口未登录（登录态缺失或已过期）' };
        }
        if (!r.ok) {
          return { done: false, reason: 'upstream', message: `流水接口 HTTP ${r.status}` };
        }
        data = await r.json();
      } catch (err) {
        return { done: false, reason: 'auth', message: '流水接口返回非 JSON（登录态可能已失效）' };
      }
      if (!data.success) {
        return {
          done: true,
          result: { ok: false, reason: 'upstream', message: data.errorMsg || data.message || '流水查询失败' }
        };
      }
      const result = data.result || {};
      const sqlResult = result.resultMap && result.resultMap.sqlScript && result.resultMap.sqlScript.result;
      if (sqlResult) {
        return {
          done: true,
          result: {
            ok: true,
            items: Array.isArray(sqlResult.queryResult) ? sqlResult.queryResult : [],
            total: Number(sqlResult.totalCount) || 0,
            pageNo: pageNo,
            pageSize: pageSize
          }
        };
      }
      // status=running 或结果尚未生成，稍后重试
      await new Promise(resolve => setTimeout(resolve, 600));
    }
    return { done: true, result: { ok: false, reason: 'timeout', message: '流水查询超时，请稍后重试' } };
  });
}

module.exports = { queryItem, searchItems, queryStock, queryReplenish, queryB2cBatchOrder, queryMoveRecords, queryFlowRecords, getDeptNameByCode };

