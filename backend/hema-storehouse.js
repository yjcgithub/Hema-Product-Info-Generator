/**
 * hema-storehouse.js - 仓内作业单据查询（后备任务）
 *
 * 现状：后备任务已接入 shop-portal；其余单据可复用同一套「可配置的通用查询」：
 *   1) 用环境变量配置接口（如 UMS_BACKUP_TASK_URL；后备任务已内置默认地址）；
 *   2) 复用 hema-batch 的 requestUrl（主/备 cookie、xsrf、10 秒超时、重试）；
 *   3) 返回结构做通用归一化：自动从常见位置捞出数组（info.list / data.list / data.rows / result.data…）。
 * 拿到真实接口后，只需在配置里填 URL / 方法 / 固定参数，必要时再补字段映射。
 */
const { requestUrl } = require('./hema-batch');

function safeJson(str) {
  if (!str) return {};
  try {
    const v = JSON.parse(str);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch (e) {
    return {};
  }
}

// 后备任务（已接入）：POST { "pageIndex","pageSize","skuCode","drawOperatorId","demandTimeStart","demandTimeEnd" }
const BACKUP_URL = process.env.UMS_BACKUP_TASK_URL || 'https://shop-portal.hemaos.com/router/queryBack2BackTaskPage';
const BACKUP_MAX_PAGE_SIZE = 100;

// 后备任务展示字段（顺序即表格列顺序，中文表头在前端 LABELS 里映射）
const BACKUP_FIELDS = ['taskStatus', 'skuCode', 'skuName', 'skuBarcode',
  'planQuantity', 'actualQuantity', 'outOfStock',
  'fromCabinetCode', 'toCabinetCode', 'recommendToCabinetCode',
  'drawOperatorName', 'demandTime', 'createTime', 'offShelfTime', 'onShelfTime', 'finishTime',
  'groupPackageCode', 'taskScene', 'cancelReason'];

const KINDS = {
  backup: {
    key: 'backup',
    label: '后备任务',
    url: BACKUP_URL,
    method: 'POST',
    params: safeJson(process.env.UMS_BACKUP_TASK_PARAMS)
  },
};

// 常见的「数组在第几层」路径：命中第一个含对象的数组即返回
function extractRows(data) {
  const seen = [];
  const tryPath = (obj, path) => {
    let cur = obj;
    for (let i = 0; i < path.length; i++) {
      if (!cur || typeof cur !== 'object') return null;
      cur = cur[path[i]];
    }
    return Array.isArray(cur) ? cur : null;
  };
  const paths = [
    ['info', 'list'], ['info', 'rows'], ['info', 'records'], ['info', 'data'],
    ['data', 'list'], ['data', 'rows'], ['data', 'records'], ['data', 'data'], ['data'],
    ['result', 'data', 'list'], ['result', 'data'],
    ['list'], ['rows'], ['records'], ['items']
  ];
  for (let i = 0; i < paths.length; i++) {
    const arr = tryPath(data, paths[i]);
    if (arr) { seen.push(paths[i].join('.')); return arr; }
  }
  if (Array.isArray(data)) return data;
  return null;
}

function extractTotal(data, rows) {
  const cand = [data && data.total, data && data.totalNum, data && data.info && data.info.totalNum,
    data && data.info && data.info.total, data && data.data && data.data.total, data && data.data && data.data.totalNum];
  for (let i = 0; i < cand.length; i++) {
    const n = Number(cand[i]);
    if (isFinite(n) && n > 0) return n;
  }
  return rows ? rows.length : 0;
}

function pickParams(extra) {
  const out = {};
  const src = extra || {};
  Object.keys(src).forEach(function (k) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) return;
    if (k === 'kind' || k === 'refresh') return;
    const v = src[k];
    if (v == null) return;
    const str = String(v);
    if (str.length > 200) return;
    out[k] = str;
  });
  return out;
}

function buildUrl(cfg, params) {
  const u = new URL(cfg.url);
  Object.keys(params).forEach(function (k) { u.searchParams.set(k, params[k]); });
  return u.toString();
}

function pad2(n) { return String(n).padStart(2, '0'); }
function dayKey(offsetDays) {
  const d = new Date();
  d.setDate(d.getDate() + (offsetDays || 0));
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/**
 * 后备任务查询（shop-portal）
 * opts: { pageIndex, pageSize, skuCode, drawOperatorId, demandTimeStart, demandTimeEnd }
 */
async function queryBackup(opts) {
  const options = opts || {};
  const pageIndex = Math.max(1, parseInt(options.pageIndex, 10) || 1);
  const pageSize = Math.min(BACKUP_MAX_PAGE_SIZE, Math.max(1, parseInt(options.pageSize, 10) || 10));
  const body = {
    pageIndex: pageIndex,
    pageSize: pageSize
  };
  // 只有传了才带，避免上游把空串当条件
  const skuCode = String(options.skuCode == null ? '' : options.skuCode).trim();
  if (skuCode) body.skuCode = skuCode;
  const operatorId = String(options.drawOperatorId == null ? '' : options.drawOperatorId).trim();
  if (operatorId) body.drawOperatorId = operatorId;
  // 需求时间窗口：默认最近两天（含今天）
  body.demandTimeStart = String(options.demandTimeStart || dayKey(-1)).slice(0, 10);
  body.demandTimeEnd = String(options.demandTimeEnd || dayKey(0)).slice(0, 10);
  Object.assign(body, KINDS.backup.params);

  const res = await requestUrl(BACKUP_URL, 'POST', body, { timeoutMs: 30000, maxAttempts: 1 });
  if (!res.ok) {
    if (res.reason === 'auth') return { ok: false, reason: 'auth', message: '登录态已过期，请重新同步 Cookie 后重试' };
    return res;
  }
  const data = res.data || {};
  if (data.success === false) {
    return { ok: false, reason: 'upstream', message: data.message || '上游返回失败' };
  }
  const payload = data.data || {};
  const list = Array.isArray(payload.results) ? payload.results : [];
  const rows = list.map(function (it) {
    const row = {};
    BACKUP_FIELDS.forEach(function (k) { row[k] = it[k] == null ? '' : it[k]; });
    return row;
  });
  return {
    ok: true,
    kind: 'backup',
    label: '后备任务',
    url: BACKUP_URL,
    params: body,
    rows: rows,
    total: Number(payload.total) || rows.length,
    pageIndex: pageIndex,
    pageSize: pageSize,
    serverPaged: true,
    fetchedAt: Date.now()
  };
}

/**
 * 查询某类单据
 * @param {'backup'} kind
 * @param {object} opts 透传的查询参数（?page=1&num=20…），以及 refresh
 */
async function query(kind, opts) {
  const options = opts || {};
  const cfg = KINDS[kind];
  if (!cfg) return { ok: false, reason: 'invalid', message: '未知单据类型：' + kind };
  if (kind === 'backup') return queryBackup(options);
  if (!cfg.url) {
    return {
      ok: false,
      reason: 'unconfigured',
      message: cfg.label + '接口尚未配置：把接口地址给我后，设置 UMS_' +
        'BACKUP_TASK' + '_URL 即可（支持 _METHOD / _PARAMS）'
    };
  }
  const params = Object.assign({}, cfg.params, pickParams(options));
  const url = buildUrl(cfg, params);
  const res = await requestUrl(url, cfg.method, cfg.method === 'GET' ? undefined : params);
  if (!res.ok) {
    if (res.reason === 'auth') {
      return { ok: false, reason: 'auth', message: '登录态已过期，请重新同步 Cookie 后重试' };
    }
    return res;
  }
  const data = res.data || {};
  const rows = extractRows(data) || [];
  const total = extractTotal(data, rows);
  return {
    ok: true,
    kind: kind,
    label: cfg.label,
    url: cfg.url,
    params: params,
    rows: rows,
    total: total,
    fetchedAt: Date.now()
  };
}

function status() {
  return Object.keys(KINDS).map(function (k) {
    const cfg = KINDS[k];
    return { kind: k, label: cfg.label, configured: !!cfg.url, url: cfg.url ? cfg.url.replace(/\?.*$/, '') : '', method: cfg.method };
  });
}

module.exports = { query, queryBackup, status, extractRows, extractTotal, KINDS };
