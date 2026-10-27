// ==UserScript==
// @name         Hema 商品信息捕获器
// @namespace    http://tampermonkey.net/
// @version      1.1.1
// @description  拦截 queryArrivalNoticeDetailNew.json 请求，自动提取 id 和完整路径（参照 fetch-arrival-notice.user.js 实现）
// @author       You
// @match        *://*/*
// @connect      *
// @run-at       document-start
// @grant        GM_notification
// @grant        GM_setClipboard
// @grant        GM_addStyle
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_xmlhttpRequest
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  // ========== 配置区 ==========
  const TARGET_PATTERN = /queryArrivalNoticeDetailNew\.json/i;
  const LIST_PATTERN = /queryArrivalNoticeNew\.json/i;
  const ID_PARAM_NAMES = ['id', 'arrivalNoticeId', 'noticeId', 'notice_id', 'Id'];
  const SHOW_NOTIFICATION = false;  // ← 右下角系统通知：true=弹；false=不弹（全局开关，关闭后上传/登录/列表解析/捕获详情都不弹）
  const AUTO_COPY_ID = false;
  const ENABLE_DEBUG_LOG = true;     // 面板中显示调试日志
  const ENABLE_PO_FALLBACK = true;   // 用 PerformanceObserver 作为第三层兜底捕获
  const CAPTURE_RESPONSE_BODY = true; // 是否读取响应体并筛选字段
  // 精简导出字段映射：输出字段=源字段（支持逗号分隔）
  const DEFAULT_FIELD_MAPPING = 'barcode=barcode,code=itemCode,name=itemName,deptName=deptName';

  // ---- 批量获取详情配置（从列表接口 queryArrivalNoticeNew.json 提取 ID 后批量请求详情）----
  const BATCH_CONCURRENCY = 1;     // 同时最多请求多少个详情（避免被限流，建议 2-5）
  const BATCH_DELAY_MIN_MS = 5000; // 每个详情之间的随机延时下限（毫秒）
  const BATCH_DELAY_MAX_MS = 10000; // 每个详情之间的随机延时上限（毫秒）
  const BATCH_RETRY = 2;           // 单个详情失败重试次数（不含首次）
  const BATCH_PAGE_SIZE = 200;     // 详情请求的 pageSize（与你手动点击时保持一致）
  const AUTO_BATCH_FROM_LIST = false; // 捕获到列表后是否自动开始批量（=true 省一步手动点）

  // ========== 上传功能配置（POST 到商品库 import 接口） ==========
  const UPLOAD_URL_DEFAULT = 'https://api.yjmc.xyz/api/products/import';
  const UPLOAD_FIELD_MAP = { barcode: 'barcode', code: 'code', name: 'name', deptName: 'deptName' };
  const UPLOAD_MODE_DEFAULT = 'incremental'; // full=全量(覆盖) / incremental=增量(追加)
  const uploadState = {
    running: false,
    lastResult: null,   // { ok, status, statusText, data, rawText, error, startedAt, endedAt, totalSent, extra }
  };

  // ========== 自动登录配置（POST https://api.yjmc.xyz/api/auth/login） ==========
  // 登录接口规约（来自浏览器抓包）：
  //   POST https://api.yjmc.xyz/api/auth/login
  //   Content-Type: application/json
  //   Origin: https://tm.yjmc.xyz
  //   Referer: https://tm.yjmc.xyz/
  //   Body: {"password":"<管理口令>"}
  const LOGIN_URL = 'https://api.yjmc.xyz/api/auth/login';
  const LOGIN_ORIGIN = 'https://tm.yjmc.xyz';
  const LOGIN_REFERER = 'https://tm.yjmc.xyz/';
  const ADMIN_PASSWORD_DEFAULT = '030209';           // 默认管理口令（用户已提供）
  const SESSION_TOKEN_TTL_MS = 30 * 60 * 1000;        // session token 缓存有效期 50 分钟（保守，避免边界过期）
  const SESSION_TOKEN_AHEAD_REFRESH_MS = 5 * 60 * 1000; // 距过期还剩 5 分钟时主动刷新
  // session 状态（运行时 + GM 持久化 an_session_token）
  const sessionState = {
    token: '',            // 登录后拿到的 session token（塞进 X-Admin-Token）
    tokenField: '',       // 实际从响应里取 token 用的字段路径（首次登录后回填，便于日志诊断）
    obtainedAt: 0,        // 上次登录成功时间戳
    expiresAt: 0,         // 过期时间戳
    lastLoginAt: 0,       // 上次登录尝试时间戳（含失败）
    lastLoginError: '',   // 上次登录错误信息
    loggingIn: false,     // 是否正在登录中（防止并发重复登录）
  };

  // ========== 存储区 ==========
  const capturedData = [];
  const capturedKeys = new Set(); // 去重（同 URL + 时间戳相近视为同一条）
  const simplifiedItems = [];     // 筛选后的精简条目：{barcode, code, name}
  const simplifiedKeys = new Set(); // 精简条目去重键：barcode||code
  const simplifiedMeta = { mergedAt: null, total: 0, dedupHit: 0, fromResponse: [], ids: new Set() };
  const debugLogs = [];
  let interceptorInstalled = false;
  let poInstalled = false;
  let renderTimer = null;
  let fieldMapping = DEFAULT_FIELD_MAPPING; // 可在 UI 中修改

  // --- 列表捕获 + 批量详情 ---
  const capturedLists = [];  // 列表接口捕获记录：{time, timestamp, fullUrl, source, idCount, ids[], totalNum, batchRunAt}
  const capturedListKeys = new Set(); // 1s 去重
  const batchState = {
    running: false, cancel: false,
    total: 0, done: 0, succeeded: 0, failed: 0,
    ids: [], index: 0, cursor: 0,
    startedAt: null, endedAt: null,
    lastError: null,
    batchId: 0, // 每次启动递增，避免取消后旧线程继续写计数
    // ===== 详细时间（新增） =====
    // 各并发通道「正在进行的防风控等待」列表：[{w:通道号, delay:总延时ms, startedAt:起始时间戳}]
    // 并发>1 时多个 worker 可能同时等待，必须按通道隔离，否则会互相覆盖/误清导致进度条闪烁
    activeWaits: [],
    totalWaitMs: 0,           // 累计等待延时（所有 randomDelay 之和）
    totalReqMs: 0,            // 累计请求耗时（所有 attempt 内 fetch 起止时间差之和）
    reqCount: 0,              // 已完成 fetch 次数（用于平均）
    waitCount: 0,             // 已执行 randomDelay 次数（用于平均）
    lastWaitMs: 0,            // 最近一次 randomDelay（ms）
    lastReqMs: 0,             // 最近一次 fetch 耗时（ms）
    lastIdResult: null,       // 最近一条结果：{idx, id, reqMs, waitMs, attempts, ok, err}
    recent: [],               // 最近 20 条结果（按结束时间倒序/顺序，新的放尾）
  };

  // ========== 工具函数 ==========
  // 右下角系统通知统一入口（SHOW_NOTIFICATION=false 时全部不弹，要开改配置即可）
  function fireNotification(opts) {
    if (!SHOW_NOTIFICATION) return;
    try {
      if (typeof GM_notification !== 'function') return;
      const o = opts || {};
      const p = {
        title: typeof o === 'string' ? o : (o.title || 'Hema 商品信息捕获器'),
        text: (typeof o === 'object' && o.text) ? String(o.text) : '',
        timeout: Number(typeof o === 'object' && o.timeout ? o.timeout : 3000) || 3000,
      };
      GM_notification(p);
    } catch (_) {}
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  // ========== 跨 window 通信层（处理工作台 iframe 场景）==========
  // 工作台页面（window.top）创建面板 + 唯一存储区；内部 iframe 只做 XHR/fetch 劫持 + 把捕获到的数据桥接送到顶层 TOP_API
  const GLOBAL_SINGLETON_KEY = '__arrivalNoticeCaptureInstanceV1__'; // 每个 window 单例标记（顶层/iframe 各自 window 独立）
  const TOP_API_NAMESPACE = '__arrivalNoticeCaptureTopApiV1__';
  // 是否顶层窗口（面板只在顶层创建，劫持器在所有 window 里都装，但桥接策略不同）
  function isTopWindow() {
    try {
      if (typeof window === 'undefined') return true;
      return window.top === window;
    } catch (_) { return true; } // 跨域访问 top 失败时保守判定为顶层（不会再桥）
  }
  // 判断是否可直接访问 window.top（同域才能直接调 TOP_API，否则用 BroadcastChannel 兜底）
  function canAccessTop() {
    try {
      if (typeof window === 'undefined' || !window.top) return false;
      // eslint-disable-next-line no-unused-expressions
      window.top.document; // 同域才不抛
      return window.top !== window ? true : false;  // 顶层返回 false（自己就是 top 不用桥）
    } catch (_) { return false; }
  }
  // BroadcastChannel 兜底 channel（跨域 iframe 时用，同域用 TOP_API 更快）
  const BC_CHANNEL = 'arrival-notice-capture-bridge-v1';
  // 在顶层 window 上挂 TOP_API 接收入口（iframe 里捕获就调这里的 fn，把数据合并到顶层存储）
  function ensureTopApi() {
    if (!isTopWindow()) return null;
    const w = (typeof window !== 'undefined') ? window : null;
    if (!w) return null;
    if (w[TOP_API_NAMESPACE] && typeof w[TOP_API_NAMESPACE] === 'object') return w[TOP_API_NAMESPACE];
    const api = {
      version: 1,
      createdAt: Date.now(),
      // iframe 桥接入口：统一调用顶层的 handleCapture / handleListCapture / processResponseText / processListResponseText
      // 直接把数据写入顶层 capturedData / capturedLists / simplifiedItems
      handleCapture: (arg) => { try { handleCapture(arg && arg.urlStr, arg && arg.method, arg && arg.layer, arg && arg.fromBridge || 'BRIDGE'); } catch (e) { console.error('[TOP_API.handleCapture]', e); } },
      handleListCapture: (arg) => { try { return handleListCapture(arg && arg.urlStr, arg && arg.method, arg && arg.layer, arg && arg.fromBridge || 'BRIDGE'); } catch (e) { console.error('[TOP_API.handleListCapture]', e); return null; } },
      processResponseText: (arg) => { try { processResponseText(arg && arg.responseText, arg && arg.reqInfo, arg && arg.extra); } catch (e) { console.error('[TOP_API.processResponseText]', e); } },
      processListResponseText: (arg) => { try { processListResponseText(arg && arg.responseText, arg && arg.listInfo, arg && arg.extra); } catch (e) { console.error('[TOP_API.processListResponseText]', e); } },
      routeBReFetch: (arg) => { try { return routeBReFetch(arg && arg.info); } catch (e) { console.error('[TOP_API.routeBReFetch]', e); return null; } },
      scheduleRender: () => { try { scheduleRender(); } catch (_) {} },
    };
    try {
      Object.defineProperty(w, TOP_API_NAMESPACE, { value: api, writable: false, configurable: false, enumerable: false });
    } catch (_) {
      try { w[TOP_API_NAMESPACE] = api; } catch (_) {}
    }
    // 顶层再开 BroadcastChannel 监听（跨域 iframe 场景）
    try {
      if (typeof BroadcastChannel === 'function') {
        const bc = new BroadcastChannel(BC_CHANNEL);
        bc.onmessage = (ev) => {
          const msg = ev && ev.data;
          if (!msg || typeof msg !== 'object') return;
          if (msg.type === 'handleCapture') api.handleCapture(msg.arg);
          else if (msg.type === 'handleListCapture') api.handleListCapture(msg.arg);
          else if (msg.type === 'processResponseText') api.processResponseText(msg.arg);
          else if (msg.type === 'processListResponseText') api.processListResponseText(msg.arg);
        };
        api._broadcastChannel = bc;
      }
    } catch (_) {}
    return api;
  }
  // iframe 侧：优先 window.top[TOP_API_NAMESPACE] 直调，失败（跨域）走 BroadcastChannel 发送
  function bridgeToTop(type, arg) {
    if (isTopWindow()) return null; // 顶层自己不桥
    // 1) 同域直调
    try {
      const topApi = (window && window.top && window.top[TOP_API_NAMESPACE]) || null;
      if (topApi && typeof topApi[type] === 'function') {
        return topApi[type](arg);
      }
    } catch (_) {}
    // 2) 跨域 BroadcastChannel 兜底
    try {
      if (typeof BroadcastChannel === 'function') {
        const bc = new BroadcastChannel(BC_CHANNEL);
        bc.postMessage({ type: type, arg: arg || null });
        // BroadcastChannel 不需要长期持有，发完就关
        setTimeout(function () { try { bc.close(); } catch (_) {} }, 3000);
        return true;
      }
    } catch (_) {}
    return null;
  }

  function resolveFullUrl(urlStr) {
    try {
      return new URL(urlStr, location.href).href;
    } catch (_) {
      return urlStr;
    }
  }

  function extractIdFromUrl(urlStr) {
    try {
      const u = new URL(urlStr, location.href);
      // 1. 优先 URL 查询参数
      for (const name of ID_PARAM_NAMES) {
        const val = u.searchParams.get(name);
        if (val != null && val !== '') return val;
      }
      // 2. 路径参数：.../xxx/{id}/queryArrivalNoticeDetailNew.json
      const parts = u.pathname.split('/').filter(Boolean);
      for (let i = 0; i < parts.length; i++) {
        if (TARGET_PATTERN.test(parts[i]) && i > 0) {
          const prev = parts[i - 1];
          if (/^\d+$/.test(prev)) return prev;
        }
      }
      // 3. 兜底：路径中任意纯数字段（>=6位）
      for (let i = parts.length - 1; i >= 0; i--) {
        if (/^\d{6,}$/.test(parts[i])) return parts[i];
      }
    } catch (_) {}
    return null;
  }

  function formatTime(d) {
    const pad = (n) => n < 10 ? '0' + n : n;
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatTimeShort(d) {
    const pad = (n) => n < 10 ? '0' + n : n;
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function debugLog(msg, level) {
    if (!ENABLE_DEBUG_LOG) return;
    const line = `[${formatTimeShort(new Date())}] [${level || 'INFO'}] ${msg}`;
    debugLogs.push(line);
    if (debugLogs.length > 500) debugLogs.shift();
    console.log('[Hema商品信息捕获器]', msg);
    scheduleRender();
  }

  // ========== 捕获处理 ==========
  function handleCapture(urlStr, method, layer, _ignoredBridgeMark) {
    try {
      if (!urlStr || typeof urlStr !== 'string') return;
      if (!TARGET_PATTERN.test(urlStr)) return;

      // iframe 场景：自己不处理，全部桥接送到顶层 TOP_API（已由 TOP_API 再次调用的话带 bridgeMark，不递归）
      const isBridgeCall = _ignoredBridgeMark === 'BRIDGE' || /^BRIDGE/i.test(layer || '');
      if (!isTopWindow() && !isBridgeCall) {
        bridgeToTop('handleCapture', { urlStr: urlStr, method: method, layer: layer, fromBridge: 'BRIDGE' });
        return;
      }

      const fullUrl = resolveFullUrl(urlStr);
      const id = extractIdFromUrl(fullUrl);
      const isPO = /^PO/i.test(layer || '');

      // 去重策略（优先级从强到弱）：
      //  1) 已经存在同 fullUrl 的条目（capturedData 内） → 不再插入
      //  2) capturedKeys 纯 URL 去重（不用时间戳窗口，避免三层拦截跨 1 秒边界出现双条）
      //  3) 来源是 PO（PerformanceObserver）时只要 1 或 2 命中就直接跳过（PO 拿不到响应体，不能插"等待解析"幽灵行）
      if (capturedData.some((x) => x && x.fullUrl === fullUrl)) {
        debugLog(`[${layer || '?'}] 去重跳过（URL 已在详情捕获列表中）: id=${id || '-'}`, 'SKIP');
        return;
      }
      const dedupKey = fullUrl;
      if (capturedKeys.has(dedupKey)) {
        debugLog(`[${layer || '?'}] 去重跳过（URL 已命中 capturedKeys）: id=${id || '-'}`, 'SKIP');
        return;
      }
      // PO 层兜底：就算前面都没命中，PO 也绝不插"第一个记录"——第一个记录必须来自 XHR/FETCH（能读到响应体）
      // 只有 capturedData 非空且同 id 已存在的情况下 PO 都直接跳过（上面已覆盖），这里再对 PO 加一道保险：
      if (isPO && capturedData.length > 0) {
        // 有 id 就比对 id 存在；没 id 就比对 fullUrl 存在（前面已过）
        if (id && capturedData.some((x) => x.id === id)) {
          debugLog(`[${layer || '?'}] 去重跳过（PO，同 id 已存在）: id=${id}`, 'SKIP');
          return;
        }
      }
      capturedKeys.add(dedupKey);
      // capturedKeys 做 FIFO 清理（防止无限增长，同 routeBRequested 的策略）
      if (capturedKeys.size > 500) {
        let i = 0;
        for (const k of capturedKeys) {
          if (i++ < 250) capturedKeys.delete(k); else break;
        }
      }

      const item = {
        time: formatTime(new Date()),
        timestamp: Date.now(),
        method: (method || 'GET').toUpperCase(),
        source: layer || 'NETWORK',
        fullUrl: fullUrl,
        id: id || '',
      };

      capturedData.push(item);
      debugLog(`[${layer || 'NETWORK'}] ✅ 捕获命中 → id=${item.id || '(未提取到)'}，方法=${item.method}`, 'HIT');

      // 关键：参考 fetch-arrival-notice.user.js 的"自己发请求拿响应"策略
      // 路线 A：从拦截到的 XHR/fetch 的响应体读取文本（已在拦截层挂好监听器处理）
      // 路线 B：脚本自己立即 fetch 一次（带 cookies、no-cache），走 buildGuardedResult → processGuardedResult
      //         （100% 可靠，响应体文本纯文本，不会受 responseType/bodyUsed 干扰）
      if (CAPTURE_RESPONSE_BODY) {
        try {
          routeBReFetch({
            id: item.id,
            fullUrl: item.fullUrl,
            method: item.method,
            source: 'AUTO-REFETCH',
            timestamp: item.timestamp,
          });
        } catch (_) {}
      }

      // 通知
      if (SHOW_NOTIFICATION) {
        try {
          fireNotification({
            title: '捕获到商品详情请求',
            text: `ID: ${item.id || '(未提取到)'}\n${item.fullUrl}`,
            timeout: 5000,
          });
        } catch (_) {}
      }

      // 自动复制
      if (AUTO_COPY_ID && item.id && typeof GM_setClipboard === 'function') {
        try { GM_setClipboard(item.id, 'text'); } catch (_) {}
      }

      console.log('[Hema商品信息捕获器] 命中:', item);
      scheduleRender();
    } catch (e) {
      console.error('[Hema商品信息捕获器] handleCapture 出错:', e);
    }
  }

  // ========== 响应体筛选（参照 fetch-arrival-notice.user.js 数据处理流程）==========
  // 工具函数 1: 检查是否是 HTML（错误页、网关拦截等）
  function looksLikeHtml(text) {
    if (!text) return false;
    const head = text.trimStart().slice(0, 512);
    return /^\s*</i.test(head) || /<!DOCTYPE/i.test(head) || /<html/i.test(head);
  }

  // 工具函数 2: 简单 JSON 解析（参照参考脚本的 safeParseJson）
  function safeParseJson(text) {
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch (e) {
      return { ok: false, error: (e && e.message) || String(e) };
    }
  }

  // 工具函数 3: 常见前缀剥离 + safeParseJson 的容错版（BOM / while(1); / )]}' 等）
  function safeParseJsonLenient(rawText) {
    if (rawText == null || typeof rawText !== 'string') {
      return { ok: false, error: 'empty-response' };
    }
    let t = rawText;
    // 1) UTF-8 BOM
    if (t.charCodeAt(0) === 0xFEFF) t = t.slice(1);
    // 2) 常见反 CSRF 前缀（循环，最多 5 次）
    const prefixes = [
      /^\s*while\s*\(\s*1\s*\)\s*;?\s*/,
      /^\s*for\s*\(\s*;\s*;\s*\)\s*;?\s*/,
      /^\s*\)\s*\]?\s*}?\s*'?\s*,?\s*/,
      /^\s*\/\*[\s\S]*?\*\/\s*/,
    ];
    for (let i = 0; i < 5; i++) {
      let changed = false;
      for (let j = 0; j < prefixes.length; j++) {
        if (prefixes[j].test(t)) { t = t.replace(prefixes[j], ''); changed = true; }
      }
      if (!changed) break;
    }
    t = t.trim();
    if (!t) return { ok: false, error: 'empty-after-strip' };
    // 3) 标准解析
    const p = safeParseJson(t);
    if (p.ok) return p;
    // 4) 失败 → 宽松模式（单引号转双引号，无引号 key 补引号），再失败用 Function
    const relaxed = t
      .replace(/([{,])\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*:/g, '$1"$2":')
      .replace(/'/g, '"');
    const p2 = safeParseJson(relaxed);
    if (p2.ok) return p2;
    try {
      const fn = new Function('return (' + t + ')');
      const d = fn();
      if (d && typeof d === 'object') return { ok: true, data: d };
    } catch (_) {}
    return p; // 返回第一次失败的原始错误
  }

  function headerToMap(headersStr) {
    const map = {};
    if (!headersStr) return map;
    String(headersStr).split(/\r?\n/).forEach((line) => {
      const idx = line.indexOf(':');
      if (idx <= 0) return;
      const k = line.slice(0, idx).trim().toLowerCase();
      const v = line.slice(idx + 1).trim();
      if (k) map[k] = v;
    });
    return map;
  }

  // 工具函数 4: 检查响应并构造统一结果（参照参考脚本的 buildGuardedResult）
  function buildGuardedResult({ url, status, statusText, responseText, headersMap }) {
    // 允许的 status：
    //   2xx：正常响应
    //   304：Not Modified（缓存命中但仍有完整 body）
    //   0：CORS 预检/本地特殊场景，用户脚本在同域下 0 也可能有正确 body
    const statusOk = (
      (typeof status === 'number') &&
      ((status >= 200 && status < 300) || status === 304 || status === 0)
    );
    const contentType = (headersMap && headersMap['content-type']) || '';
    const contentIsJson = contentType && /(json|javascript)/i.test(contentType);
    const isHtml = looksLikeHtml(responseText);

    if (!statusOk) {
      const snippet = (responseText || '').slice(0, 260);
      return {
        ok: false, url, status,
        error: `HTTP ${status}${statusText ? ' ' + statusText : ''}${snippet ? ' · ' + snippet.replace(/\s+/g, ' ') : ''}`,
        html: isHtml, raw: responseText,
      };
    }
    if (isHtml) {
      const snippet = (responseText || '').slice(0, 260).replace(/\s+/g, ' ');
      return { ok: false, url, status: status || 200,
        error: `接口返回的不是 JSON，看起来是 HTML 错误页（可能被代理/网关拦截）。前 260 字符：${snippet}`,
        html: true, raw: responseText };
    }
    if (contentType && !contentIsJson) {
      // Content-Type 不匹配，但仍尝试解析
    }
    if (contentIsJson && responseText && /^\s*[\{\[]/.test(responseText)) {
      const parsed = safeParseJsonLenient(responseText);
      if (parsed.ok) return { ok: true, url, status, data: parsed.data };
      return { ok: false, url, status, error: `JSON 解析失败：${parsed.error}`, raw: responseText };
    }
    const parsed = safeParseJsonLenient(responseText || '');
    if (parsed.ok) return { ok: true, url, status, data: parsed.data };
    return { ok: responseText != null, url, status, data: responseText, raw: true, parseError: parsed.error };
  }

  // 工具函数 5: 深层定位数据数组（与参考脚本完全一致）
  // ancestors：从根对象到「数组所在父对象」的链路，用于回填只存在于表头层的字段（如 deptName）
  function findDataArrayDeep(obj, depth, chain) {
    if (depth < 0 || !obj || typeof obj !== 'object') return null;
    const path = (chain || []).concat([obj]);
    const keys = ['list', 'rows', 'records', 'items', 'detailList', 'dataList', 'resultList', 'details', 'data'];
    // 1) 当前层优先检查常见键名（元素需为对象，排除字符串/数字数组）
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const arr = obj[k];
      if (Array.isArray(arr) && arr.length && arr.some((it) => it && typeof it === 'object' && !Array.isArray(it))) {
        return { array: arr, parent: obj, key: k, ancestors: path };
      }
    }
    // 2) 递归子对象（浅层优先）
    const ownKeys = Object.keys(obj);
    for (let i = 0; i < ownKeys.length; i++) {
      const v = obj[ownKeys[i]];
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const found = findDataArrayDeep(v, depth - 1, path);
        if (found) return found;
      }
    }
    return null;
  }

  function detectDataArrayInfo(json) {
    if (!json || typeof json !== 'object') return null;
    // 快速路径：先看顶层常见键
    const shallowKeys = ['list', 'rows', 'records', 'result', 'items', 'data'];
    for (let i = 0; i < shallowKeys.length; i++) {
      const k = shallowKeys[i];
      const arr = json[k];
      if (Array.isArray(arr) && arr.length && arr.some((it) => it && typeof it === 'object' && !Array.isArray(it))) {
        return { array: arr, parent: json, key: k, ancestors: [json] };
      }
    }
    // 深层递归（最多 6 层）——自然覆盖 info.noticeDetailResult.list 等嵌套结构
    return findDataArrayDeep(json, 6);
  }

  // 工具函数 6: 字段映射（与参考脚本完全一致）—— DEFAULT_FIELD_MAPPING 在顶部存储区声明
  function parseFieldMapping(str) {
    const defaultMapping = [
      { out: 'barcode',  src: 'barcode' },
      { out: 'code',     src: 'itemCode' },
      { out: 'name',     src: 'itemName' },
      { out: 'deptName', src: 'deptName' },
    ];
    if (!str || typeof str !== 'string' || !str.trim()) return defaultMapping.slice();
    const map = [];
    str.split(/[,;\n]/).forEach((pair) => {
      const parts = pair.split(/[=:]/);
      if (parts.length >= 2) {
        const out = parts[0] && parts[0].trim();
        const src = parts[1] && parts[1].trim();
        if (out && src) map.push({ out, src });
      } else if (parts[0] && parts[0].trim()) {
        const f = parts[0].trim();
        map.push({ out: f, src: f });
      }
    });
    return map.length ? map : defaultMapping.slice();
  }

  // ancestors 可选：明细行上取不到的字段（如 deptName 只在到货单表头）逐层向上回填
  function buildSimplifiedItems(rawItems, mapping, ancestors) {
    const ctx = Array.isArray(ancestors)
      ? ancestors.filter((x) => x && typeof x === 'object' && !Array.isArray(x))
      : [];
    return (rawItems || []).map((row) => {
      const o = {};
      mapping.forEach((m) => {
        let v = row && typeof row === 'object' ? row[m.src] : undefined;
        if (v == null || v === '') {
          for (let i = ctx.length - 1; i >= 0; i--) {
            const cv = ctx[i][m.src];
            if (cv != null && cv !== '') { v = cv; break; }
          }
        }
        if (v == null) v = '';
        if (typeof v === 'object') try { v = JSON.stringify(v); } catch (_) { v = String(v); }
        o[m.out] = String(v);
      });
      return o;
    });
  }

  // 去重主键：参考脚本简化版全字段 + 原始 id/itemCode 辅助区分
  function simplifiedPrimaryKey(simpRow, origRawRow) {
    const parts = [];
    if (simpRow && typeof simpRow === 'object') {
      Object.keys(simpRow).sort().forEach((k) => parts.push(`${k}=${simpRow[k] == null ? '' : String(simpRow[k])}`));
    }
    if (origRawRow && typeof origRawRow === 'object') {
      ['id', 'itemCode', 'barcode', 'arrivalNoticeDetailId', 'detailId'].forEach((k) => {
        if (origRawRow[k] != null && String(origRawRow[k]).trim()) parts.push(`raw_${k}=${origRawRow[k]}`);
      });
    }
    return parts.length ? parts.join('||') : JSON.stringify(simpRow);
  }

  // 内部请求标记：路线 B 发起的 fetch 会被 L2 拦截器再次看到，用此标记避免：
  //   1) 重复加入「原始请求捕获记录」
  //   2) 再次触发路线 B（死循环）
  //   3) 路线 A 响应体处理（路线 B 自己已处理，避免重复解析同一响应）
  const INTERNAL_MARKER_PROP = '__arrivalNoticeInternalRouteB__';

  // 路线 B 兜底：脚本自己发起一次 fetch（带 cookies），走参考脚本 requestWithFetch 的流程
  const routeBRequested = new Set();
  function routeBReFetch(reqInfo) {
    try {
      if (!reqInfo || !reqInfo.fullUrl) return;
      // 去重键：优先用 id（同一到货单无论参数如何都只发一次路线 B）
      const key = reqInfo.id ? ('id:' + reqInfo.id) : ('url:' + reqInfo.fullUrl);
      if (routeBRequested.has(key)) return;
      routeBRequested.add(key);
      if (routeBRequested.size > 200) {
        // 防止缓存无限增长，FIFO 清理前一半
        let i = 0;
        for (const k of routeBRequested) { if (i++ < 100) routeBRequested.delete(k); else break; }
      }
      debugLog(`[路线B] 兜底重发请求（id=${reqInfo.id || '-'}）：${reqInfo.fullUrl.slice(0, 120)}${reqInfo.fullUrl.length > 120 ? '…' : ''}`, 'INFO');
      const controller = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      const timer = setTimeout(() => controller && controller.abort(), 20000);
      const headers = { Accept: 'application/json, text/plain, */*;q=0.8' };
      const init = {
        method: reqInfo.method || 'GET',
        credentials: 'include',
        cache: 'no-cache',
        signal: controller ? controller.signal : undefined,
        headers: headers,
      };
      // 打内部标记，让安装在 window.fetch 上的拦截器识别并跳过此请求（避免再捕获+再触发路线B）
      init[INTERNAL_MARKER_PROP] = true;
      const promise = fetch(reqInfo.fullUrl, init);
      promise.then(async (res) => {
        clearTimeout(timer);
        const headersMap = {};
        if (res.headers && typeof res.headers.forEach === 'function') {
          res.headers.forEach((v, k) => { headersMap[k.toLowerCase()] = v; });
        }
        let text = '';
        try { text = await res.text(); } catch (e) {
          debugLog(`[路线B] 读取响应文本失败：${e && e.message || e}`, 'ERROR');
          return;
        }
        const guarded = buildGuardedResult({
          url: reqInfo.fullUrl, status: res.status, statusText: res.statusText,
          responseText: text, headersMap,
        });
        if (!guarded.ok) {
          debugLog(`[路线B] 兜底请求失败：${guarded.error || 'unknown'}，请排查登录态 / 跨域`, 'WARN');
          return;
        }
        debugLog(`[路线B] 兜底请求成功（status=${guarded.status}），转入 processGuardedResult`, 'HIT');
        processGuardedResult(guarded, reqInfo);
      }).catch((e) => {
        clearTimeout(timer);
        debugLog(`[路线B] 兜底请求异常：${e && e.message || e}`, 'ERROR');
      });
    } catch (e) {
      debugLog(`[路线B] 兜底异常：${e && e.message || e}`, 'ERROR');
    }
  }

  // processGuardedResult：对 buildGuardedResult 产出的 { ok, data, url, status } 做数据提取 + 去重合并（完全按参考脚本的处理风格）
  function processGuardedResult(guarded, reqInfo) {
    const src = (reqInfo && reqInfo.source) || '?';
    const reqId = (reqInfo && reqInfo.id) || '?';
    try {
      if (!guarded || !guarded.ok) {
        debugLog(`[处理] guarded 结果不可用（ok=false）：${guarded && guarded.error ? guarded.error.slice(0, 160) : 'unknown'}`, 'WARN');
        return;
      }
      const data = guarded.data;
      if (data == null) {
        debugLog('[处理] guarded.data 为空 / null', 'WARN');
        return;
      }
      // 如果 data 还是字符串（raw: true），尝试再次解析
      let json = data;
      if (typeof data === 'string') {
        const p = safeParseJsonLenient(data);
        if (!p.ok) {
          debugLog(`[处理] guarded.data 仍为字符串且再次解析失败：${p.error}`, 'WARN');
          return;
        }
        json = p.data;
      }
      if (!json || typeof json !== 'object') {
        debugLog(`[处理] JSON 不是对象（${typeof json}），无法定位数组`, 'WARN');
        return;
      }
      debugLog(`[处理] JSON 就绪（顶层类型=${Array.isArray(json) ? 'array' : 'object'}）。开始 detectDataArrayInfo 定位数据数组…`, 'INFO');

      const mapping = parseFieldMapping(fieldMapping);
      const info = detectDataArrayInfo(json);
      if (!info || !info.array || !info.array.length) {
        const topKeys = Object.keys(json).slice(0, 15).join(', ');
        debugLog(`[处理] ✗ 未找到数据数组。顶层键={${topKeys}}。字段映射：${mapping.map(x=>x.out+'='+x.src).join(',')}`, 'WARN');
        return;
      }

      const simpArr = buildSimplifiedItems(info.array, mapping, info.ancestors);
      let added = 0, dup = 0;
      (simpArr || []).forEach((simp, idx) => {
        const origRawRow = info.array[idx];
        const key = simplifiedPrimaryKey(simp, origRawRow);
        if (simplifiedKeys.has(key)) { dup++; return; }
        simplifiedKeys.add(key);
        simplifiedItems.push(Object.assign({}, simp, {
          _arrivalId: (reqInfo && reqInfo.id) || '',
          _index: idx,
          _path: info && info.key ? info.key : '',
        }));
        added++;
      });

      simplifiedMeta.mergedAt = new Date().toISOString();
      simplifiedMeta.total = simplifiedItems.length;
      simplifiedMeta.dedupHit += dup;
      simplifiedMeta.fromResponse.push({
        id: reqId,
        url: (reqInfo && reqInfo.fullUrl) || guarded.url || '',
        source: src,
        foundAt: info && info.key ? info.key : '',
        rawCount: info.array.length,
        added, dup,
      });
      if (reqInfo && reqInfo.id) simplifiedMeta.ids.add(String(reqInfo.id));
      debugLog(`✅ 响应解析：${info.array.length} 条 → 新增 ${added} 条，去重跳过 ${dup} 条（累计 ${simplifiedItems.length}）。来源=${src}，路径=${info && info.key || 'unknown'}`, 'HIT');
      scheduleRender();
    } catch (e) {
      debugLog('processGuardedResult 异常：' + (e && e.message || e), 'ERROR');
    }
  }

  // processResponseText：收到拦截到的响应文本，先走 buildGuardedResult 统一校验 → processGuardedResult
  function processResponseText(responseText, reqInfo, extra) {
    if (!CAPTURE_RESPONSE_BODY) return;
    // iframe → 直接桥到顶层（不做本地解析）
    if (!isTopWindow()) {
      bridgeToTop('processResponseText', { responseText: responseText, reqInfo: reqInfo || null, extra: extra || null });
      return;
    }
    try {
      if (!responseText || typeof responseText !== 'string') {
        debugLog(`[解析] 响应体为空或不是字符串（${typeof responseText}）。若持续出现此问题，请等待「路线B兜底」自动重发。`, 'WARN');
        return;
      }
      const src = (reqInfo && reqInfo.source) || '?';
      const reqId = (reqInfo && reqInfo.id) || '?';
      const preview = responseText.length > 300 ? responseText.slice(0, 300) + '…（总' + responseText.length + '字节）' : responseText;
      debugLog(`[解析] 收到响应（${src}，id=${reqId}）长度=${responseText.length}，前300字符: ${preview.replace(/\s+/g, ' ')}`, 'INFO');

      // 构造 headersMap（可用 extra 传入，大部分拦截情况拿不到 headers，留空）
      const headersMap = (extra && extra.headersMap) || {};
      const status = (extra && extra.status) || 200;
      const statusText = (extra && extra.statusText) || '';

      const guarded = buildGuardedResult({
        url: (reqInfo && reqInfo.fullUrl) || '',
        status, statusText,
        responseText: responseText,
        headersMap,
      });

      if (guarded.ok) {
        processGuardedResult(guarded, reqInfo);
      } else {
        debugLog(`[解析] buildGuardedResult 返回 ok=false：${(guarded.error || '').slice(0, 180)}${guarded.html ? '（HTML 错误页，可能未登录）' : ''}`, 'WARN');
      }
    } catch (e) {
      debugLog('processResponseText 异常：' + (e && e.message || e), 'ERROR');
    }
  }

  // ---------- 列表捕获（queryArrivalNoticeNew.json）----------
  function handleListCapture(urlStr, method, layer, _ignoredBridgeMark) {
    try {
      if (!urlStr || typeof urlStr !== 'string') return;
      if (!LIST_PATTERN.test(urlStr)) return;
      const fullUrl = resolveFullUrl(urlStr);
      const isPO = /^PO/i.test(layer || '');
      // iframe 桥接（与详情一致）
      const isBridgeCall = _ignoredBridgeMark === 'BRIDGE' || /^BRIDGE/i.test(layer || '');
      if (!isTopWindow() && !isBridgeCall) {
        bridgeToTop('handleListCapture', { urlStr: urlStr, method: method, layer: layer, fromBridge: 'BRIDGE' });
        return;
      }

      // 去重策略（与详情侧保持一致）：
      //  1) capturedLists 内已存在同 fullUrl → 不再插入（避免跨 1 秒边界出现两条）
      //  2) capturedListKeys 纯 URL 去重（不用时间戳窗口）
      //  3) 来源是 PO → 绝不插入"第一条"（PO 拿不到响应体，不能造成"等待解析"幽灵行一直卡在列表）
      if (capturedLists.some((x) => x && x.fullUrl === fullUrl)) {
        debugLog(`[列表·${layer || '?'}] 去重跳过（URL 已在列表捕获中）`, 'SKIP');
        return;
      }
      const dedupKey = fullUrl;
      if (capturedListKeys.has(dedupKey)) {
        debugLog(`[列表·${layer || '?'}] 去重跳过（URL 已命中 capturedListKeys）`, 'SKIP');
        return;
      }
      // PO 保险：绝不作为"第一条"插入（PO 没有响应体可读，必然留下"⏳ 等待解析"幽灵行）
      if (isPO && capturedLists.length === 0) {
        debugLog(`[列表·${layer || '?'}] 去重跳过（PO，且列表捕获为空 → 等 XHR/FETCH 先插入）`, 'SKIP');
        return;
      }
      capturedListKeys.add(dedupKey);
      // capturedListKeys FIFO 清理
      if (capturedListKeys.size > 200) {
        let i = 0;
        for (const k of capturedListKeys) {
          if (i++ < 100) capturedListKeys.delete(k); else break;
        }
      }

      const item = {
        time: formatTime(new Date()),
        timestamp: Date.now(),
        method: (method || 'GET').toUpperCase(),
        source: layer || 'NETWORK',
        fullUrl: fullUrl,
        idCount: 0, ids: [], totalNum: 0,
        parsed: false, parseError: null, batchRunAt: null,
      };
      capturedLists.unshift(item);
      if (capturedLists.length > 20) capturedLists.length = 20;
      debugLog(`[列表·${layer || 'NETWORK'}] ✅ 捕获列表请求 → URL=${fullUrl.slice(0, 150)}`, 'HIT');
      scheduleRender();
      return item;
    } catch (e) {
      console.error('[列表捕获] handleListCapture 出错:', e);
      return null;
    }
  }

  // 从列表响应的 list item 里提取到货单 ID，支持多个常见字段名
  function extractNoticeIdFromRow(row) {
    if (!row || typeof row !== 'object') return null;
    const idFields = ['id', 'noticeId', 'arrivalNoticeId', 'bizOrderId', 'bizId', 'queryId'];
    for (let i = 0; i < idFields.length; i++) {
      const v = row[idFields[i]];
      if (v != null && v !== '' && !Number.isNaN(Number(v))) return String(v);
    }
    return null;
  }

  // ---- URL 参数解析 / 序列化 ----
  // 解析 queryArrivalNoticeNew.json 的查询参数，返回 {baseUrl, params: {k:v数组}}
  function parseListUrl(fullUrl) {
    let base = '';
    const params = [];
    try {
      let u = String(fullUrl || '');
      const qi = u.indexOf('?');
      if (qi === -1) {
        base = u;
        return { baseUrl: base, params: params };
      }
      base = u.slice(0, qi);
      const qs = u.slice(qi + 1);
      const parts = qs.split('&');
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i];
        if (!p) continue;
        const ei = p.indexOf('=');
        let k, v;
        if (ei === -1) { k = p; v = ''; } else { k = p.slice(0, ei); v = p.slice(ei + 1); }
        try { k = decodeURIComponent(k.replace(/\+/g, ' ')); } catch (_) {}
        try { v = decodeURIComponent(v.replace(/\+/g, ' ')); } catch (_) {}
        params.push({ k: k, v: v });
      }
    } catch (_) {}
    if (!base) base = 'https://ums.hemaos.com/in/arrivalNoticeManager/queryArrivalNoticeNew.json';
    return { baseUrl: base, params: params };
  }

  function serializeListUrl(baseUrl, paramsArr) {
    const parts = [];
    for (let i = 0; i < (paramsArr || []).length; i++) {
      const p = paramsArr[i];
      if (!p) continue;
      const k = String(p.k || '').trim();
      if (!k) continue;
      const v = String(p.v == null ? '' : p.v);
      try { parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v)); } catch (_) {}
    }
    if (!parts.length) return baseUrl;
    return baseUrl + (baseUrl.indexOf('?') === -1 ? '?' : '&') + parts.join('&');
  }

  // 自定义列表请求：用 GM_xmlhttpRequest GET 列表接口 → 解析 ids → 插入 capturedLists 顶
  function customFetchList(fullUrl, opts) {
    return new Promise((resolve) => {
      fullUrl = resolveFullUrl(String(fullUrl || ''));
      const startedAt = Date.now();
      // 先按 handleListCapture 插入一条占位（source="用户自定义"），URL 去重
      let existingIdx = capturedLists.findIndex((x) => x && x.fullUrl === fullUrl);
      let entry;
      if (existingIdx >= 0) {
        entry = capturedLists[existingIdx];
      } else {
        const key = fullUrl;
        if (capturedListKeys.has(key)) {
          for (let i = 0; i < capturedLists.length; i++) if (capturedLists[i] && capturedLists[i].fullUrl === fullUrl) { existingIdx = i; entry = capturedLists[i]; break; }
        }
        if (!entry) {
          capturedListKeys.add(key);
          entry = { time: formatTime(new Date()), timestamp: Date.now(), method: 'GET', source: '用户自定义', fullUrl: fullUrl, idCount: 0, ids: [], totalNum: 0, parsed: false, parseError: null, batchRunAt: null, _custom: true };
          capturedLists.unshift(entry);
          existingIdx = 0;
          if (capturedLists.length > 20) capturedLists.length = 20;
        }
      }
      scheduleRender();
      const doneError = (msg) => {
        if (existingIdx >= 0 && capturedLists[existingIdx] === entry) { entry.parsed = true; entry.parseError = msg || '请求失败'; }
        debugLog(`[列表·自定义] GET 失败：${msg || ''} | URL=${fullUrl.slice(0, 180)}`, 'ERROR');
        scheduleRender(); resolve({ ok: false, error: msg, ids: [], entry: entry });
      };
      const sendVia = (typeof GM_xmlhttpRequest === 'function') ? 'GM_xmlhttpRequest' : 'window.fetch';
      debugLog(`[列表·自定义] GET ${fullUrl.slice(0, 180)} | 通道=${sendVia}`, 'INFO');
      if (typeof GM_xmlhttpRequest === 'function') {
        try {
          const ctrl = GM_xmlhttpRequest({
            method: 'GET', url: fullUrl, timeout: 60000,
            onreadystatechange: (res) => {
              try { debugLog(`[列表·自定义] GM readyState=${res.readyState} status=${res.status || '-'} bytes=${String(res.responseText||'').length}`, 'INFO'); } catch (_) {}
            },
            onload: (res) => {
              const st = Number(res.status) || 0;
              const body = String(res.responseText || '');
              if (st < 200 || st >= 300) return doneError(`HTTP ${st} ${String(res.statusText || '').slice(0, 80)}${body.slice(0, 200)}`);
              // 复用 processListResponseText 流程：先找 entry
              processListResponseText(body, entry, { status: st, statusText: String(res.statusText || ''), headersMap: {}, customFetch: true });
              setTimeout(() => {
                const idsNow = (entry && entry.ids) ? entry.ids : [];
                resolve({ ok: true, ids: idsNow.slice(), entry: entry, rawText: body });
              }, 180);
            },
            onerror: (res) => { doneError(`网络错误/Grant 被拒绝（${String((res && res.error) || '').slice(0, 120) || 'onerror'}）：需在 Tampermonkey 设置里允许 ums.hemaos.com 域名`); },
            ontimeout: () => { doneError('请求超时 60s'); },
          });
          if (ctrl && typeof ctrl.abort === 'function') { /* placeholder for future cancel */ }
          return;
        } catch (e) {
          doneError('GM_xmlhttpRequest 调用异常：' + String(e.message || e).slice(0, 160));
          return;
        }
      }
      if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
        try {
          const ctrl = new window.AbortController();
          const t = setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, 60000);
          window.fetch(fullUrl, { method: 'GET', credentials: 'include', signal: ctrl.signal }).then((resp) => {
            clearTimeout(t);
            const st = Number(resp.status) || 0;
            return resp.text().then((body) => {
              if (st < 200 || st >= 300) return doneError(`HTTP ${st}${body.slice(0, 240)}`);
              processListResponseText(body, entry, { status: st, statusText: String(resp.statusText || ''), headersMap: {}, customFetch: true });
              setTimeout(() => {
                const idsNow = (entry && entry.ids) ? entry.ids : [];
                resolve({ ok: true, ids: idsNow.slice(), entry: entry, rawText: body });
              }, 180);
            });
          }).catch((e) => {
            clearTimeout(t);
            doneError('fetch 失败：' + String(e && e.message ? e.message : e).slice(0, 180));
          });
          return;
        } catch (e) {
          doneError('window.fetch 调用异常：' + String(e.message || e).slice(0, 160));
          return;
        }
      }
      doneError('无可用请求通道（需要 Tampermonkey GM_xmlhttpRequest 或 window.fetch）');
    });
  }

  // 列表响应解析（走 buildGuardedResult → 找 list 数组 → 提取 id 数组）
  function processListResponseText(responseText, listInfo, extra) {
    if (!CAPTURE_RESPONSE_BODY) return;
    if (!isTopWindow()) {
      bridgeToTop('processListResponseText', { responseText: responseText, listInfo: listInfo || null, extra: extra || null });
      return;
    }
    try {
      if (!responseText || typeof responseText !== 'string') {
        debugLog('[列表·解析] 响应体为空，无法提取 ID', 'WARN');
        if (listInfo) listInfo.parseError = '空响应体';
        scheduleRender();
        return;
      }
      const headersMap = (extra && extra.headersMap) || {};
      const status = (extra && extra.status) || 200;
      const statusText = (extra && extra.statusText) || '';
      const guarded = buildGuardedResult({
        url: (listInfo && listInfo.fullUrl) || '',
        status, statusText, responseText, headersMap,
      });
      if (!guarded.ok) {
        debugLog(`[列表·解析] buildGuardedResult 失败：${(guarded.error || '').slice(0, 200)}`, 'WARN');
        if (listInfo) listInfo.parseError = guarded.error || '解析失败';
        scheduleRender();
        return;
      }
      const data = guarded.data;
      // 深层找 list / rows / records 等
      const info = detectDataArrayInfo(data);
      const ids = [];
      if (info && info.array && info.array.length) {
        for (let i = 0; i < info.array.length; i++) {
          const id = extractNoticeIdFromRow(info.array[i]);
          if (id) ids.push(id);
        }
      }
      // totalNum 从常见的层级读取
      let totalNum = 0;
      try {
        const tn = (data && data.totalNum)
          || (data && data.info && data.info.totalNum)
          || (data && data.info && data.info.arrivalNoticeResult && data.info.arrivalNoticeResult.totalNum)
          || (data && data.data && data.data.totalNum)
          || (data && data.total) || (data && data._total);
        totalNum = Number(tn) || ids.length || 0;
      } catch (_) { totalNum = ids.length || 0; }

      if (listInfo) {
        listInfo.parsed = true;
        listInfo.ids = ids.slice();
        listInfo.idCount = ids.length;
        listInfo.totalNum = totalNum || ids.length;
        listInfo.parseError = ids.length ? null : '未提取到ID（数组结构未识别/字段名未匹配）';
      }
      debugLog(`[列表·解析] ✅ 提取到 ${ids.length} 个到货单 ID（页面显示总数 totalNum=${totalNum}）`, 'HIT');
      if (ids.length > 0) debugLog(`[列表·解析] ID 预览：${ids.slice(0, 5).join('、')}${ids.length > 5 ? '… 共' + ids.length + ' 个' : ''}`, 'INFO');
      scheduleRender();

      if (AUTO_BATCH_FROM_LIST && ids.length > 0 && !batchState.running) {
        debugLog('[批量] AUTO_BATCH_FROM_LIST=true → 立即启动批量获取详情', 'INFO');
        runBatchDetailFetch({ ids: ids.slice(), pageSize: BATCH_PAGE_SIZE, fromList: listInfo });
      }
    } catch (e) {
      debugLog('[列表·解析] processListResponseText 异常：' + (e && e.message || e), 'ERROR');
      if (listInfo) listInfo.parseError = '异常：' + (e && e.message || e);
      scheduleRender();
    }
  }

  // ---------- 批量详情调度器 ----------
  // 解析详情接口的 origin：优先用列表/详情捕获记录里的真实 origin，兜底 ums.hemaos.com
  // （脚本可能在 portalpro.hemaos.com 等"壳页面"运行，location.href 不是接口域名）
  const DETAIL_DEFAULT_ORIGIN = 'https://ums.hemaos.com';
  function resolveDetailOrigin() {
    try {
      // 1. 从已捕获的详情请求里取
      for (let i = 0; i < capturedData.length; i++) {
        const u = capturedData[i] && capturedData[i].fullUrl;
        if (u) { const x = new URL(u, location.href); if (x && x.origin) return x.origin; }
      }
      // 2. 从已捕获的列表请求里取（列表与详情是同域名）
      for (let i = 0; i < capturedLists.length; i++) {
        const u = capturedLists[i] && capturedLists[i].fullUrl;
        if (u) { const x = new URL(u, location.href); if (x && x.origin) return x.origin; }
      }
    } catch (_) {}
    // 3. 兜底（盒马到货通知实际接口域名）
    return DETAIL_DEFAULT_ORIGIN;
  }

  function buildDetailUrl(id, pageSize) {
    const path = '/in/arrivalNoticeManager/queryArrivalNoticeDetailNew.json';
    const qs = new URLSearchParams({
      id: String(id),
      pageSize: String(pageSize || 200),
      page: '0',
      pageNo: '1',
      itemCode: '',
      _input_charset: 'utf-8',
    });
    const origin = resolveDetailOrigin();
    try { return new URL(path + '?' + qs.toString(), origin + '/').href; }
    catch (_) { return origin + path + '?' + qs.toString(); }
  }
  function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  async function runBatchDetailFetch({ ids, pageSize, fromList }) {
    if (!ids || !ids.length) {
      debugLog('[批量] 无 ID，跳过批量', 'WARN');
      return;
    }
    if (batchState.running) {
      debugLog('[批量] 已有批量任务在进行，请先取消或等待完成', 'WARN');
      return;
    }
    const myBatchId = ++batchState.batchId;
    const total = ids.length;
    Object.assign(batchState, {
      running: true, cancel: false,
      total, done: 0, succeeded: 0, failed: 0,
      ids: ids.slice(), index: 0, cursor: 0,
      startedAt: Date.now(), endedAt: null, lastError: null,
      // ===== 详细时间（重置） =====
      activeWaits: [],
      totalWaitMs: 0, totalReqMs: 0, reqCount: 0, waitCount: 0,
      lastWaitMs: 0, lastReqMs: 0, lastIdResult: null, recent: [],
    });
    if (fromList) fromList.batchRunAt = Date.now();
    scheduleRender();
    const batchOrigin = resolveDetailOrigin();
    debugLog(`[批量] 🚀 启动：共 ${total} 个到货单，并发=${BATCH_CONCURRENCY}，pageSize=${pageSize || BATCH_PAGE_SIZE}，重试=${BATCH_RETRY}，每个间隔=${BATCH_DELAY_MIN_MS}-${BATCH_DELAY_MAX_MS}ms 随机，origin=${batchOrigin}`, 'HIT');
    debugLog(`[批量] 首个详情 URL 预览：${buildDetailUrl(ids[0], pageSize || BATCH_PAGE_SIZE)}`, 'INFO');

    const concurrency = Math.max(1, Math.min(20, Number(BATCH_CONCURRENCY) || 1));
    let cursor = 0;

    // 随机延时 [min, max] 毫秒（防风控：每个详情之间随机 5-10s）
    function randomDelay() {
      const min = Math.max(0, Number(BATCH_DELAY_MIN_MS) || 0);
      const max = Math.max(min, Number(BATCH_DELAY_MAX_MS) || min);
      if (max <= 0) return 0;
      return min + Math.floor(Math.random() * (max - min + 1));
    }

    async function worker(workerNo) {
      let myLastWaitMs = 0; // 本通道上一次「实际」等待时长，作为下一条请求的前置等待
      while (cursor < total && !batchState.cancel && batchState.batchId === myBatchId) {
        const idx = cursor++;
        if (batchState.batchId === myBatchId) batchState.cursor = cursor; // 实时同步已认领数，供渲染层显示队列进度
        const id = ids[idx];
        const waitBefore = myLastWaitMs;
        myLastWaitMs = 0;
        try {
          await fetchOneDetailWithRetry(id, pageSize, myBatchId, { idx: idx, waitMs: waitBefore });
        } catch (e) {
          debugLog(`[批量] 通道${workerNo} worker 异常（id=${id}）：${e && e.message || e}`, 'ERROR');
          // 记一条失败汇总（以防 fetchOneDetailWithRetry 内部没写入计数）
          try {
            if (batchState.batchId === myBatchId) {
              const totalDone = Number(batchState.done) + Number(batchState.succeeded) + Number(batchState.failed);
              if (!(totalDone > idx + 1)) { /* no-op, only safety */ }
            }
          } catch (_) {}
        }
        // 每个详情之间随机延时（5-10s），最后一个不等
        if (cursor < total && !batchState.cancel && batchState.batchId === myBatchId) {
          const delay = randomDelay();
          if (delay > 0) {
            debugLog(`[批量] 通道${workerNo} 等待 ${(delay / 1000).toFixed(2)}s 后请求下一个（剩余 ${total - cursor} 个）`, 'INFO');
            // 本通道的等待条目（并发时各写各的，互不干扰）
            const waitEntry = { w: workerNo, delay: delay, startedAt: Date.now() };
            if (batchState.batchId === myBatchId) {
              batchState.activeWaits.push(waitEntry);
              batchState.lastWaitMs = delay;
              scheduleRender();
            }
            // 分段 sleep，便于取消时尽快退出
            const step = 200;
            let waited = 0;
            while (waited < delay) {
              if (batchState.cancel || batchState.batchId !== myBatchId) break;
              await sleep(Math.min(step, delay - waited));
              waited += step;
              scheduleRender(); // 每 200ms 重刷等待条的「已等待/剩余」
            }
            // 等待结束（正常完成或被取消）：只移除本通道自己的条目，按实际等待时长累计
            if (batchState.batchId === myBatchId) {
              const ai = batchState.activeWaits.indexOf(waitEntry);
              if (ai >= 0) batchState.activeWaits.splice(ai, 1);
              const actualWaited = Math.max(0, Math.min(delay, waited));
              batchState.totalWaitMs += actualWaited;
              batchState.waitCount += 1;
              myLastWaitMs = actualWaited;
              scheduleRender();
            }
          }
        }
      }
    }

    const workers = [];
    for (let i = 0; i < concurrency; i++) workers.push(worker(i + 1));
    try { await Promise.all(workers); }
    catch (e) { debugLog('[批量] 全部 worker 异常：' + (e && e.message || e), 'ERROR'); }

    batchState.running = false;
    batchState.endedAt = Date.now();
    if (batchState.batchId === myBatchId) {
      batchState.index = cursor;
      batchState.cursor = cursor;
      batchState.activeWaits = []; // 兜底：确保所有等待条目都被清掉
    }
    scheduleRender();
    const durSec = batchState.endedAt && batchState.startedAt ? ((batchState.endedAt - batchState.startedAt) / 1000).toFixed(1) : '?';
    debugLog(`[批量] ${batchState.cancel ? '⏹ 用户取消' : '✅ 完成'}：${batchState.succeeded}/${total} 成功，${batchState.failed} 失败，耗时 ${durSec}s，累计精简条目 ${simplifiedItems.length}`, batchState.cancel ? 'WARN' : 'HIT');
  }

  async function fetchOneDetailWithRetry(id, pageSize, myBatchId, extraCtx) {
    const url = buildDetailUrl(id, pageSize || BATCH_PAGE_SIZE);
    const seqIdx = extraCtx && typeof extraCtx.idx === 'number' ? extraCtx.idx : -1;
    // 前置等待优先用 worker 显式传入的「本通道」实际等待时长（并发时共享 lastWaitMs 会张冠李戴）
    const waitBeforeMs = (extraCtx && typeof extraCtx.waitMs === 'number' && extraCtx.waitMs > 0)
      ? extraCtx.waitMs
      : (batchState && typeof batchState.lastWaitMs === 'number' && batchState.batchId === myBatchId ? batchState.lastWaitMs : 0);
    let lastErr = null;
    let attempts = 0;
    let totalReqMs = 0;
    for (let attempt = 0; attempt <= BATCH_RETRY; attempt++) {
      attempts = attempt + 1;
      if (batchState.cancel || batchState.batchId !== myBatchId) return;
      const reqStart = Date.now();
      try {
        const res = await fetch(url, {
          method: 'GET', credentials: 'include', cache: 'no-cache',
          headers: { Accept: 'application/json, text/plain, */*;q=0.8' },
        });
        const reqDur = Date.now() - reqStart;
        totalReqMs += reqDur;
        if (!res || (res.status !== 0 && res.status !== 304 && (res.status < 200 || res.status >= 400))) {
          throw new Error(`HTTP ${res ? res.status : '?'}`);
        }
        const text = await res.text();
        const fakeInfo = {
          id: String(id),
          fullUrl: url,
          method: 'GET',
          source: 'BATCH(' + (attempt + 1) + ')',
          timestamp: Date.now(),
        };
        processResponseText(text, fakeInfo, { status: (res && res.status) || 200, statusText: (res && res.statusText) || '' });
        // 成功：记时间
        batchState.totalReqMs += reqDur;
        batchState.reqCount += 1;
        batchState.lastReqMs = reqDur;
        const rec = { idx: seqIdx, id: String(id), reqMs: reqDur, waitMs: waitBeforeMs, attempts: attempts, ok: true, err: null, t: Date.now() };
        batchState.lastIdResult = rec;
        batchState.recent.push(rec);
        if (batchState.recent.length > 20) batchState.recent = batchState.recent.slice(-20);
        batchState.succeeded += 1;
        batchState.done += 1;
        scheduleRender();
        return;
      } catch (e) {
        const reqDur = Date.now() - reqStart;
        totalReqMs += reqDur;
        lastErr = e && e.message ? e.message : String(e);
        debugLog(`[批量] id=${id} 第 ${attempt + 1}/${BATCH_RETRY + 1} 次失败（耗时 ${(reqDur/1000).toFixed(2)}s）：${lastErr}${attempt < BATCH_RETRY ? ' → 500ms 后重试' : ''}`, 'WARN');
        if (attempt < BATCH_RETRY) await sleep(500 * (attempt + 1));
      }
    }
    // 全部重试失败：记时间
    batchState.totalReqMs += totalReqMs;
    batchState.reqCount = Math.max(1, batchState.reqCount + 1);  // 失败也累计一条（attempts 次都算进 reqMs 了），不重复叠加 attempts 计数
    batchState.lastReqMs = totalReqMs;
    const failRec = { idx: seqIdx, id: String(id), reqMs: totalReqMs, waitMs: waitBeforeMs, attempts: attempts, ok: false, err: lastErr || '未知错误', t: Date.now() };
    batchState.lastIdResult = failRec;
    batchState.recent.push(failRec);
    if (batchState.recent.length > 20) batchState.recent = batchState.recent.slice(-20);
    batchState.failed += 1;
    batchState.done += 1;
    batchState.lastError = `id=${id} 全部重试失败：${lastErr || '未知错误'}（${attempts} 次重试，累计 ${(totalReqMs/1000).toFixed(2)}s）`;
    scheduleRender();
  }

  function cancelBatch() {
    if (!batchState.running) { debugLog('[批量] 当前没有运行中的批量任务', 'WARN'); return; }
    batchState.cancel = true;
    debugLog('[批量] ⏹ 已请求取消，正在等待当前并发内的请求返回后停止…', 'WARN');
  }

  function clearSimplified() {
    simplifiedItems.length = 0;
    simplifiedKeys.clear();
    simplifiedMeta.mergedAt = null;
    simplifiedMeta.total = 0;
    simplifiedMeta.dedupHit = 0;
    simplifiedMeta.fromResponse.length = 0;
    simplifiedMeta.ids.clear();
  }

  // ========== iframe 劫持器（工作台/多窗口场景：业务在 iframe 里）==========
  // 顶层 window 启动时要给所有子 iframe 的 contentWindow 也装 XHR/fetch 劫持，否则 iframe 里的请求捕获不到
  // iframe 自身 window 运行时不再重复装劫持（用 iframeWindow 上挂的 data-an-hijacked 标记）
  function installIframeHijack() {
    // 只用顶层 window 去遍历子 iframe（自己是 iframe 的话不装，因为每个子 iframe 也会被 Tampermonkey 注入独立脚本实例）
    if (!isTopWindow()) return;
    // 顶层给已存在的 iframe 尝试装劫持：同域才生效，跨域访问 contentWindow 直接抛错忽略
    const allIframes = [];
    try {
      const direct = document.querySelectorAll ? Array.from(document.querySelectorAll('iframe')) : [];
      direct.forEach(function (f) { allIframes.push(f); });
      // 再扫描嵌套 iframe（最多 3 层）
      function scan(root, depth) {
        if (!root || depth > 2) return;
        try {
          const frames = root.querySelectorAll ? Array.from(root.querySelectorAll('iframe')) : [];
          for (let i = 0; i < frames.length; i++) {
            allIframes.push(frames[i]);
            try {
              if (frames[i].contentDocument) scan(frames[i].contentDocument, depth + 1);
            } catch (_) {}
          }
        } catch (_) {}
      }
      scan(document, 0);
    } catch (_) {}
    for (let i = 0; i < allIframes.length; i++) {
      try {
        const fw = allIframes[i] && allIframes[i].contentWindow;
        if (!fw) continue;
        // 访问 contentWindow 的任何属性都可能跨域，所以用 try/catch 包
        // eslint-disable-next-line no-unused-expressions
        fw.document; // 同域才不抛
        if (fw[GLOBAL_SINGLETON_KEY]) continue;
        try {
          Object.defineProperty(fw, GLOBAL_SINGLETON_KEY, {
            value: { hijackedAt: Date.now(), byParent: true },
            writable: false, configurable: false, enumerable: false,
          });
        } catch (_) { try { fw[GLOBAL_SINGLETON_KEY] = { hijackedAt: Date.now(), byParent: true }; } catch (_) {} }
        // 直接对 fw 安装 XHR + fetch 劫持
        try {
          installInterceptorOn(fw, { fromParent: true });
          debugLog('[iframe 劫持] ✅ 已为第 ' + (i + 1) + ' 个 iframe 安装拦截器', 'INIT');
        } catch (e) {
          debugLog('[iframe 劫持] 第 ' + (i + 1) + ' 个 iframe 安装失败：' + (e && e.message || e), 'WARN');
        }
      } catch (_) {
        // 跨域 → 无法访问 contentWindow，依赖 Tampermonkey @match 自身注入脚本实例
      }
    }

    // MutationObserver：后面动态新增的 iframe 也要装
    try {
      if (typeof MutationObserver !== 'function') return;
      const mo = new MutationObserver(function (mutations) {
        for (let i = 0; i < mutations.length; i++) {
          const added = mutations[i] && mutations[i].addedNodes;
          if (!added) continue;
          for (let j = 0; j < added.length; j++) {
            const node = added[j];
            if (!node || node.nodeType !== 1) continue;
            let iframes = [];
            try {
              if (node.nodeName === 'IFRAME') iframes.push(node);
              if (node.querySelectorAll) iframes = iframes.concat(Array.from(node.querySelectorAll('iframe') || []));
            } catch (_) {}
            for (let k = 0; k < iframes.length; k++) {
              const iframe = iframes[k];
              // iframe onload 后才有可能 contentDocument 可访问，但很多 iframe 还会再异步跳转，所以尝试立即 + 1s 后两次
              const tryHijack = (why) => {
                try {
                  const fw = iframe && iframe.contentWindow;
                  if (!fw) return;
                  // eslint-disable-next-line no-unused-expressions
                  fw.document;
                  if (fw[GLOBAL_SINGLETON_KEY]) return;
                  try {
                    Object.defineProperty(fw, GLOBAL_SINGLETON_KEY, {
                      value: { hijackedAt: Date.now(), byParent: true },
                      writable: false, configurable: false, enumerable: false,
                    });
                  } catch (_) { try { fw[GLOBAL_SINGLETON_KEY] = { hijackedAt: Date.now(), byParent: true }; } catch (_) {} }
                  installInterceptorOn(fw, { fromParent: true });
                  debugLog('[iframe 劫持] ✅ 新增的 iframe 拦截器安装完成（' + why + '）', 'INIT');
                } catch (_) {}
              };
              tryHijack('immediate');
              setTimeout(function () { tryHijack('onload-1s'); }, 1000);
              setTimeout(function () { tryHijack('onload-3s'); }, 3000);
              try { iframe.addEventListener('load', function () { tryHijack('iframe-load-event'); }); } catch (_) {}
            }
          }
        }
      });
      mo.observe(document.documentElement || document.body || document, {
        childList: true, subtree: true,
      });
      debugLog('[iframe 劫持] MutationObserver 已启动，会自动为后续新增的 iframe 装劫持', 'INIT');
    } catch (_) {}
  }

  // 在指定的 window 对象（可以是 iframe.contentWindow）上装 XHR + fetch 劫持
  // 直接复制 installInterceptor 的核心代码，但不调用 scheduleRender/UI 相关（UI 只在顶层）
  function installInterceptorOn(win, opts) {
    if (!win) return;
    const fromParent = !!(opts && opts.fromParent);
    // 劫持 XHR
    try {
      const XHR = win.XMLHttpRequest;
      if (!XHR) return;
      const OrigXHROpen = XHR.prototype.open;
      XHR.prototype.open = function (method, url) {
        const xhr = this;
        let isTarget = false;
        let isListTarget = false;
        let reqInfo = null;
        let listInfo = null;
        try {
          isTarget = TARGET_PATTERN.test(url);
          isListTarget = LIST_PATTERN.test(url);
          const mUpper = (method || 'GET').toUpperCase();
          if (isTarget) {
            handleCapture(url, mUpper, fromParent ? 'XHR(PARENT)' : 'XHR');
            if (CAPTURE_RESPONSE_BODY) {
              const fullUrl = resolveFullUrl(url);
              reqInfo = {
                id: extractIdFromUrl(fullUrl) || '',
                fullUrl: fullUrl,
                method: mUpper,
                source: fromParent ? 'XHR(PARENT)' : 'XHR',
                timestamp: Date.now(),
              };
              xhr._anReqInfo = reqInfo;
              xhr._anProcessed = false;
              xhr.addEventListener('readystatechange', function () {
                if (xhr.readyState === 4) tryProcessXhrOnceOn(win, xhr, xhr._anReqInfo);
              });
              xhr.addEventListener('loadend', function () {
                tryProcessXhrOnceOn(win, xhr, xhr._anReqInfo);
              });
              setTimeout(function () { tryProcessXhrOnceOn(win, xhr, xhr._anReqInfo); }, 0);
            }
          } else if (isListTarget) {
            listInfo = handleListCapture(url, mUpper, fromParent ? 'XHR(PARENT)' : 'XHR');
            if (CAPTURE_RESPONSE_BODY && listInfo) {
              xhr._anListInfo = listInfo;
              xhr._anListProcessed = false;
              xhr.addEventListener('readystatechange', function () {
                if (xhr.readyState === 4) tryProcessListXhrOnceOn(xhr, xhr._anListInfo);
              });
              xhr.addEventListener('loadend', function () {
                tryProcessListXhrOnceOn(xhr, xhr._anListInfo);
              });
              setTimeout(function () { tryProcessListXhrOnceOn(xhr, xhr._anListInfo); }, 0);
            }
          }
        } catch (_) {}
        return OrigXHROpen.apply(xhr, arguments);
      };

      function tryProcessXhrOnceOn(targetWin, xhr, info) {
        if (!xhr || xhr._anProcessed) return;
        if (xhr.readyState !== 4) return;
        try {
          const text = (xhr.responseText != null) ? xhr.responseText
            : (xhr.response && typeof xhr.response === 'string') ? xhr.response : null;
          if (text != null && text !== '') {
            xhr._anProcessed = true;
            processResponseText(text, info, { status: xhr.status || 200, statusText: xhr.statusText || '' });
          } else if (info) {
            routeBReFetch(info);
          }
        } catch (e) {
          if (info) routeBReFetch(info);
        }
      }
      function tryProcessListXhrOnceOn(xhr, listInfo) {
        if (!xhr || xhr._anListProcessed) return;
        if (xhr.readyState !== 4) return;
        try {
          const text = (xhr.responseText != null) ? xhr.responseText
            : (xhr.response && typeof xhr.response === 'string') ? xhr.response : null;
          if (text != null && text !== '') {
            xhr._anListProcessed = true;
            processListResponseText(text, listInfo, { status: xhr.status || 200, statusText: xhr.statusText || '' });
          }
        } catch (_) {}
      }
    } catch (_) {}

    // 劫持 fetch
    try {
      const origFetch = win.fetch;
      if (typeof origFetch !== 'function') return;
      win.fetch = function (input, init) {
        let url = null;
        let method = 'GET';
        let isTarget = false;
        let isListTarget = false;
        let reqInfo = null;
        let listInfo = null;
        try {
          if (typeof input === 'string') url = input;
          else if (input && typeof input === 'object' && input.url) {
            url = input.url; method = (input.method || 'GET').toUpperCase();
          }
          if (init && init.method) method = String(init.method).toUpperCase();
          isTarget = !!(url && TARGET_PATTERN.test(url));
          isListTarget = !!(url && LIST_PATTERN.test(url));
          if (isTarget) {
            handleCapture(url, method, fromParent ? 'FETCH(PARENT)' : 'FETCH');
            if (CAPTURE_RESPONSE_BODY) {
              const fullUrl = resolveFullUrl(url);
              reqInfo = {
                id: extractIdFromUrl(fullUrl) || '',
                fullUrl: fullUrl,
                method: (method || 'GET').toUpperCase(),
                source: fromParent ? 'FETCH(PARENT)' : 'FETCH',
                timestamp: Date.now(),
              };
            }
          } else if (isListTarget) {
            listInfo = handleListCapture(url, method, fromParent ? 'FETCH(PARENT)' : 'FETCH');
          }
        } catch (_) {}
        const promise = origFetch.apply(win, arguments);
        if (isTarget && reqInfo) {
          return promise.then(function (res) {
            try {
              const st = res && res.status ? res.status : 200;
              if (res && st >= 200 && st < 400 && typeof res.clone === 'function') {
                try {
                  res.clone().text().then(function (t) {
                    processResponseText(t, reqInfo, { status: st, statusText: (res && res.statusText) || '' });
                  }).catch(function () {
                    try { if (res && !res.bodyUsed && typeof res.text === 'function') res.text().then(function (t) { processResponseText(t, reqInfo, { status: st }); }).catch(function () {}); } catch (_) {}
                  });
                } catch (_) { if (reqInfo) routeBReFetch(reqInfo); }
              } else if (reqInfo) routeBReFetch(reqInfo);
            } catch (_) { if (reqInfo) routeBReFetch(reqInfo); }
            return res;
          }, function (err) { try { if (reqInfo) routeBReFetch(reqInfo); } catch (_) {} throw err; });
        } else if (isListTarget && listInfo) {
          return promise.then(function (res) {
            try {
              const st = res && res.status ? res.status : 200;
              if (res && (st === 0 || (st >= 200 && st < 400)) && typeof res.clone === 'function') {
                res.clone().text().then(function (t) {
                  processListResponseText(t, listInfo, { status: st, statusText: (res && res.statusText) || '' });
                }).catch(function () {
                  try {
                    if (res && !res.bodyUsed && typeof res.text === 'function') {
                      res.text().then(function (t) { processListResponseText(t, listInfo, { status: st }); }).catch(function () {});
                    }
                  } catch (_) {}
                });
              }
            } catch (_) {}
            return res;
          });
        }
        return promise;
      };
    } catch (_) {}
  }

  // ========== 网络拦截器（参照 fetch-arrival-notice.user.js + 三层兜底 + 响应体读取）==========
  function installInterceptor() {
    if (interceptorInstalled) return;
    interceptorInstalled = true;

    // 直接在当前 window 安装 XHR + fetch（当前 window 可能是顶层也可能是 iframe，iframe 场景下由 Tampermonkey 注入独立实例）
    installInterceptorOn(typeof window !== 'undefined' ? window : null, { fromParent: false });

    // 从 XHR 实例读取响应的工具函数：兼容 responseType=json/blob 等情况
    function readXhrBody(xhr) {
      let text = null, from = 'responseText';
      try { text = xhr.responseText; } catch (e) { text = null; from = 'responseText-failed'; }
      if ((text == null || text === '') && xhr.response !== undefined && xhr.response !== null) {
        try {
          if (typeof xhr.response === 'string') { text = xhr.response; from = 'response-string'; }
          else if (typeof xhr.response === 'object') { text = JSON.stringify(xhr.response); from = 'response-object'; }
        } catch (_) {}
      }
      // 兜底：responseXML
      if ((text == null || text === '') && xhr.responseXML && typeof XMLSerializer !== 'undefined') {
        try { text = new XMLSerializer().serializeToString(xhr.responseXML); from = 'responseXML'; } catch (_) {}
      }
      return { text: text, from };
    }

    function tryProcessXhrOnce(xhr, info) {
      if (!xhr || xhr._anProcessed) return;
      if (xhr.readyState !== 4) return;
      try {
        if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 400)) {
          debugLog(`[XHR] 响应状态异常：HTTP ${xhr.status}（id=${info && info.id || '?'}）`, 'WARN');
        }
        const { text, from } = readXhrBody(xhr);
        if (text != null && text !== '') {
          xhr._anProcessed = true;
          debugLog(`[XHR] 读取响应成功（${from}，长度=${text.length}），开始解析…id=${info && info.id || '?'}`, 'INFO');
          processResponseText(text, info, { status: xhr.status || 200, statusText: xhr.statusText || '' });
        } else {
          debugLog(`[XHR] 响应体为空（${from}，readyState=${xhr.readyState}，status=${xhr.status}）id=${info && info.id || '?'}，将启动「路线B兜底重发请求」`, 'WARN');
          // 路线 A 失败 → 立即启动路线 B（脚本自己 fetch，带 cookies）
          if (info) routeBReFetch(info);
        }
      } catch (e) {
        debugLog('[XHR] 读取响应异常：' + (e && e.message || e) + '，将启动路线B兜底', 'ERROR');
        if (info) routeBReFetch(info);
      }
    }

    function tryProcessListXhrOnce(xhr, listInfo) {
      if (!xhr || xhr._anListProcessed) return;
      if (xhr.readyState !== 4) return;
      try {
        if (xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 400)) {
          debugLog(`[XHR-列表] 响应状态异常：HTTP ${xhr.status}`, 'WARN');
        }
        const { text, from } = readXhrBody(xhr);
        if (text != null && text !== '') {
          xhr._anListProcessed = true;
          debugLog(`[XHR-列表] 读取列表响应成功（${from}，长度=${text.length}），开始解析…`, 'INFO');
          processListResponseText(text, listInfo, { status: xhr.status || 200, statusText: xhr.statusText || '' });
        } else {
          debugLog(`[XHR-列表] 列表响应体为空（${from}，status=${xhr.status}），放弃解析（可稍后手动点按钮触发批量）`, 'WARN');
        }
      } catch (e) {
        debugLog('[XHR-列表] 读取列表响应异常：' + (e && e.message || e), 'ERROR');
      }
    }

    // ---- Layer 1: XMLHttpRequest.prototype.open（最早阶段，URL 已能拿到） + 响应体监听（增强版） ----
    try {
      const OrigXHROpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function (method, url) {
        const xhr = this;
        let isTarget = false;
        let isListTarget = false;
        let reqInfo = null;
        try {
          isTarget = TARGET_PATTERN.test(url);
          isListTarget = LIST_PATTERN.test(url);
          const mUpper = (method || 'GET').toUpperCase();
          if (isTarget) {
            handleCapture(url, mUpper, 'XHR');
            if (CAPTURE_RESPONSE_BODY) {
              const fullUrl = resolveFullUrl(url);
              reqInfo = {
                id: extractIdFromUrl(fullUrl) || '',
                fullUrl: fullUrl,
                method: mUpper,
                source: 'XHR',
                timestamp: Date.now(),
              };
              xhr._anReqInfo = reqInfo;
              xhr._anProcessed = false;

              xhr.addEventListener('readystatechange', function () {
                if (xhr.readyState === 4) tryProcessXhrOnce(xhr, xhr._anReqInfo);
              });
              xhr.addEventListener('loadend', function () {
                tryProcessXhrOnce(xhr, xhr._anReqInfo);
              });
              // 若缓存命中，可能此时已经 readyState === 4：立即尝试读取（兼容同步 XHR / from-cache）
              setTimeout(function () { tryProcessXhrOnce(xhr, xhr._anReqInfo); }, 0);
            }
          } else if (isListTarget) {
            const listInfo = handleListCapture(url, mUpper, 'XHR');
            if (CAPTURE_RESPONSE_BODY && listInfo) {
              xhr._anListInfo = listInfo;
              xhr._anListProcessed = false;
              xhr.addEventListener('readystatechange', function () {
                if (xhr.readyState === 4) tryProcessListXhrOnce(xhr, xhr._anListInfo);
              });
              xhr.addEventListener('loadend', function () {
                tryProcessListXhrOnce(xhr, xhr._anListInfo);
              });
              setTimeout(function () { tryProcessListXhrOnce(xhr, xhr._anListInfo); }, 0);
            }
          }
        } catch (e) { debugLog('[XHR-open] 异常：' + (e && e.message || e), 'ERROR'); }
        return OrigXHROpen.apply(xhr, arguments);
      };
      debugLog('Layer 1 已安装：XMLHttpRequest.prototype.open 劫持（含增强响应体读取 + 列表拦截）', 'INIT');
    } catch (e) {
      debugLog('Layer 1 安装失败：' + (e && e.message || e), 'ERROR');
    }

    // 从 Fetch Response 读取响应：优先 clone，失败 → 直接 text() → 最后都不行启动路线 B 兜底
    function readFetchBody(res, reqInfo, responseStatus) {
      let routeBRan = false;
      function tryRunRouteB(reason) {
        if (routeBRan) return;
        routeBRan = true;
        debugLog(`[Fetch] 触发路线 B 兜底（${reason}）id=${reqInfo && reqInfo.id || '?'}`, 'WARN');
        if (reqInfo) routeBReFetch(reqInfo);
      }
      function doRead(source, text) {
        try {
          if (text == null || text === '') {
            debugLog(`[Fetch] ${source} 返回空文本，启动路线B`, 'WARN');
            tryRunRouteB('empty-text');
            return;
          }
          debugLog(`[Fetch] 读取响应成功（${source}，长度=${text.length}），id=${reqInfo && reqInfo.id || '?'}`, 'INFO');
          processResponseText(text, reqInfo, { status: responseStatus || 200 });
        } catch (e) {
          debugLog(`[Fetch] doRead 异常：${e && e.message || e}`, 'ERROR');
          tryRunRouteB('doRead-error');
        }
      }
      try {
        if (!res) { tryRunRouteB('null-response'); return; }
        if (typeof res.clone === 'function') {
          try {
            const cloned = res.clone();
            cloned.text().then(function (text) { doRead('clone-text', text); })
              .catch(function (e) {
                debugLog(`[Fetch] clone.text() 失败：${e && e.message || e}，尝试直接 text()`, 'WARN');
                fallbackRead();
              });
            return;
          } catch (e) {
            debugLog(`[Fetch] clone() 抛错：${e && e.message || e}`, 'WARN');
          }
        }
        fallbackRead();
      } catch (e) {
        debugLog('[Fetch] readFetchBody 异常：' + (e && e.message || e), 'ERROR');
        tryRunRouteB('readFetchBody-exception');
      }
      function fallbackRead() {
        try {
          if (res && typeof res.text === 'function' && !res.bodyUsed) {
            debugLog(`[Fetch] 兜底：直接 text()（bodyUsed=false，即使消耗 body 也以捕获优先）`, 'WARN');
            res.text().then(function (t) { doRead('direct-text', t); }).catch(function (e) {
              debugLog(`[Fetch] direct text() 失败：${e && e.message || e}`, 'ERROR');
              tryRunRouteB('direct-text-failed');
            });
            return;
          }
          tryRunRouteB(res && res.bodyUsed ? 'body-already-consumed' : 'no-text-available');
        } catch (e2) {
          tryRunRouteB('fallbackRead-exception');
        }
      }
    }

    // ---- Layer 2: window.fetch + 响应体读取（增强） ----
    try {
      const origFetch = window.fetch;
      if (typeof origFetch === 'function') {
        window.fetch = function (input, init) {
          let url = null;
          let method = 'GET';
          let isTarget = false;
          let isListTarget = false;
          let reqInfo = null;
          let listInfo = null;
          // 路线 B 自己发起的 fetch 打了此标记 → 跳过捕获 + 跳过路线 A 响应体处理
          const isInternalRouteB = !!(init && init[INTERNAL_MARKER_PROP]);
          try {
            if (typeof input === 'string') {
              url = input;
            } else if (input && typeof input === 'object' && input.url) {
              url = input.url;
              method = (input.method || 'GET').toUpperCase();
            }
            if (init && init.method) method = String(init.method).toUpperCase();
            isTarget = !!(url && TARGET_PATTERN.test(url));
            isListTarget = !!(url && LIST_PATTERN.test(url));

            if (isTarget && !isInternalRouteB) {
              handleCapture(url, method, 'FETCH');
              if (CAPTURE_RESPONSE_BODY) {
                const fullUrl = resolveFullUrl(url);
                reqInfo = {
                  id: extractIdFromUrl(fullUrl) || '',
                  fullUrl: fullUrl,
                  method: (method || 'GET').toUpperCase(),
                  source: 'FETCH',
                  timestamp: Date.now(),
                };
              }
            } else if (isTarget && isInternalRouteB) {
              debugLog(`[Fetch] 识别为「路线 B 内部请求」，跳过捕获记录 + 跳过路线A响应体处理（交由路线B自己的代码处理）`, 'INFO');
            } else if (isListTarget && !isInternalRouteB) {
              const info = handleListCapture(url, method, 'FETCH');
              if (CAPTURE_RESPONSE_BODY && info) {
                listInfo = info;
              }
            }
          } catch (_) {}

          const promise = origFetch.apply(this, arguments);
          if (isTarget && reqInfo) {
            return promise.then(function (res) {
              try {
                debugLog(`[Fetch] 收到响应（status=${res && res.status}，ok=${res && res.ok}，id=${reqInfo.id || '?'}）`, 'INFO');
                const st = res && res.status ? res.status : 200;
                if (res && st >= 200 && st < 400) {
                  readFetchBody(res, reqInfo, st);
                } else {
                  debugLog(`[Fetch] 响应状态非 2xx（status=${st}），仍尝试读取，若失败则启动兜底`, 'WARN');
                  readFetchBody(res, reqInfo, st);
                }
              } catch (e) {
                debugLog('[Fetch] then 阶段异常：' + (e && e.message || e) + ' → 启动路线 B', 'ERROR');
                try { if (reqInfo) routeBReFetch(reqInfo); } catch (_) {}
              }
              return res;
            }, function (err) {
              try {
                debugLog('[Fetch] 请求失败（id=' + (reqInfo && reqInfo.id || '?') + '）：' + (err && err.message || err) + ' → 启动路线 B', 'WARN');
                if (reqInfo) routeBReFetch(reqInfo);
              } catch (_) {}
              throw err;
            });
          } else if (isListTarget && listInfo) {
            // 列表接口：也读取响应体，解析 ID 数组
            return promise.then(function (res) {
              try {
                debugLog(`[Fetch-列表] 收到列表响应（status=${res && res.status}，ok=${res && res.ok}）`, 'INFO');
                const st = res && res.status ? res.status : 200;
                if (res && typeof res.clone === 'function' && (st === 0 || (st >= 200 && st < 400))) {
                  try {
                    res.clone().text().then(function (t) {
                      processListResponseText(t, listInfo, { status: st, statusText: (res && res.statusText) || '' });
                    }).catch(function (e) {
                      debugLog('[Fetch-列表] clone.text() 失败：' + (e && e.message || e), 'WARN');
                      try {
                        if (res && !res.bodyUsed && typeof res.text === 'function') {
                          res.text().then(function (t2) {
                            processListResponseText(t2, listInfo, { status: st, statusText: (res && res.statusText) || '' });
                          }).catch(function () {});
                        }
                      } catch (_) {}
                    });
                  } catch (e) { debugLog('[Fetch-列表] 读取异常：' + (e && e.message || e), 'ERROR'); }
                }
              } catch (_) {}
              return res;
            });
          }
          return promise;
        };
        debugLog('Layer 2 已安装：window.fetch 劫持（含增强响应体读取 + 列表拦截）', 'INIT');
      } else {
        debugLog('Layer 2 跳过：window.fetch 不存在', 'WARN');
      }
    } catch (e) {
      debugLog('Layer 2 安装失败：' + (e && e.message || e), 'ERROR');
    }

    // ---- Layer 3: PerformanceObserver（兜底，避免原型被缓存/Service Worker 绕过） ----
    if (ENABLE_PO_FALLBACK) installPerformanceObserver();
  }

  function installPerformanceObserver() {
    if (poInstalled) return;
    try {
      if (typeof PerformanceObserver !== 'function' || typeof performance === 'undefined') {
        debugLog('Layer 3 跳过：当前环境不支持 PerformanceObserver', 'WARN');
        return;
      }
      // 先把已存在的 resource entries 扫一遍
      const entries = performance.getEntriesByType('resource');
      entries.forEach((e) => {
        try { handleCapture(e.name, 'GET', 'PO-EXISTING'); } catch (_) {}
        try { handleListCapture(e.name, 'GET', 'PO-EXISTING'); } catch (_) {}
      });
      // 注册观察者
      const po = new PerformanceObserver((list) => {
        list.getEntries().forEach((entry) => {
          try {
            if (!entry || !entry.name) return;
            // initiatorType 可能是 fetch/xmlhttprequest/other
            const method = (entry.initiatorType === 'xmlhttprequest') ? 'GET' : 'GET';
            handleCapture(entry.name, method, 'PO');
            handleListCapture(entry.name, method, 'PO');
          } catch (_) {}
        });
      });
      try {
        po.observe({ type: 'resource', buffered: true });
      } catch (_) {
        po.observe({ entryTypes: ['resource'] });
      }
      poInstalled = true;
      debugLog(`Layer 3 已安装：PerformanceObserver(resource)，初始化扫描到 ${entries.length} 条历史请求`, 'INIT');
    } catch (e) {
      debugLog('Layer 3 安装失败：' + (e && e.message || e), 'ERROR');
    }
  }

  // ========== 自检功能（手动构造假请求，验证三层拦截是否正常） ==========
  function runSelfTest() {
    const testId = 'TEST-' + Date.now();
    // 假 URL，保持 queryArrivalNoticeDetailNew.json 关键字即可（404 没关系，拦截阶段就会被捕获）
    const testUrl = `${location.origin || 'https://example.com'}/in/arrivalNoticeManager/queryArrivalNoticeDetailNew.json?id=${testId}&_selfTest=1`;

    // A. 真实发起 FETCH + XHR 请求（验证拦截层是否正常）
    debugLog(`🧪 [1/3] 构造 FETCH 请求 → id=${testId}`, 'TEST');
    try {
      fetch(testUrl, { method: 'GET', cache: 'no-store', credentials: 'omit' }).catch(() => {});
    } catch (e) {
      debugLog('自检 fetch 抛错（可忽略）：' + (e && e.message || e), 'TEST');
    }
    setTimeout(() => {
      debugLog(`🧪 [2/3] 构造 XHR 请求 → id=${testId}-XHR`, 'TEST');
      try {
        const testUrl2 = testUrl + '&_t=' + Date.now();
        const xhr = new XMLHttpRequest();
        xhr.open('GET', testUrl2);
        try { xhr.send(null); } catch (_) {}
      } catch (e) {
        debugLog('自检 XHR 抛错（可忽略）：' + (e && e.message || e), 'TEST');
      }
    }, 150);

    // B. 直接喂一份模拟响应数据（结构与用户提供的一致），验证响应解析/筛选/字段映射是否完整跑通
    setTimeout(() => {
      debugLog(`🧪 [3/3] 注入模拟响应体，验证字段映射与解析流程`, 'TEST');
      const mockJson = {
        code: 200,
        info: {
          noticeDetailResult: {
            list: [
              { barcode: '6974679710130', itemCode: '415490023', itemName: '盒补补 楼上牌破壁灵芝孢子粉 1g*120' },
              { barcode: '6901234567890', itemCode: '100000001',  itemName: '（模拟数据）测试商品 A' },
            ],
            totalNum: 2,
          },
        },
        success: true,
      };
      const mockText = JSON.stringify(mockJson);
      processResponseText(mockText, { id: testId, fullUrl: testUrl, method: 'GET', source: 'TEST-MOCK' });
    }, 400);

    setTimeout(() => {
      const hitCount = capturedData.filter((x) => x.id && x.id.indexOf(testId) >= 0).length;
      const simAdded = simplifiedItems.filter((x) => (x._arrivalId || '').indexOf(testId) >= 0).length;
      const msg = `🧪 自检结束：捕获请求 ${hitCount} / 2（XHR+FETCH）；解析精简条目 ${simAdded}（模拟响应）。若两项都 > 0 → 链路正常`;
      debugLog(msg, (hitCount > 0 && simAdded > 0) ? 'HIT' : 'WARN');
    }, 1500);
  }

  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => {
      renderTimer = null;
      try { renderList(); } catch (_) {}
      try { renderCapturedLists(); } catch (_) {}
      try { renderBatchProgress(); } catch (_) {}
      try { renderSimplified(); } catch (_) {}
      try { renderLog(); } catch (_) {}
      try { renderUploadStatus(); } catch (_) {}
      try { renderSessionStatus(); } catch (_) {}
      try {
        const el = document.getElementById('an-count');
        if (el) el.textContent = String(capturedData.length);
        const lst = document.getElementById('an-list-count');
        if (lst) lst.textContent = String(capturedLists.length);
        // mini-stats 顶栏：详情 / 列表 / 精简
        const ms = document.getElementById('an-mini-stats');
        if (ms) ms.textContent = `${capturedData.length}/${capturedLists.length}/${simplifiedItems.length}`;
        // 精简计数 mini
        const sm = document.getElementById('an-simp-count-mini');
        if (sm) sm.textContent = String(simplifiedItems.length);
        // 各 details 计数标签
        const setTag = (id, n) => { const e = document.getElementById(id); if (e) e.textContent = String(n); };
        setTag('an-list-count-tag', capturedLists.length);
        setTag('an-simp-count-tag', simplifiedItems.length);
        setTag('an-raw-count-tag', capturedData.length);
        setTag('an-log-count-tag', debugLogs.length);
        // 状态指示灯
        const dot = document.getElementById('an-dot');
        if (dot) {
          if (batchState.running) { dot.style.background = '#2563eb'; dot.title = '批量进行中'; }
          else if (batchState.cancel) { dot.style.background = '#d97706'; dot.title = '批量已取消'; }
          else if (batchState.endedAt) { dot.style.background = '#059669'; dot.title = '批量已完成'; }
          else { dot.style.background = '#94a3b8'; dot.title = '空闲'; }
        }
      } catch (_) {}
    }, 100);
  }

  // 批量进度渲染
  function renderBatchProgress() {
    const el = document.getElementById('an-batch-progress');
    if (!el) return;
    if (!batchState.running && !batchState.endedAt) {
      el.innerHTML = '';
      return;
    }
    const total = Number(batchState.total) || 0;
    const done = Number(batchState.done) || 0;
    const ok = Number(batchState.succeeded) || 0;
    const fail = Number(batchState.failed) || 0;
    const pct = total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0;
    const statusColor = batchState.running ? '#2563eb' : (batchState.cancel ? '#d97706' : '#059669');
    const statusText = batchState.running
      ? (batchState.cancel ? `⏹ 正在停止（等待进行中请求返回）… ${done}/${total}` : `🚀 运行中… ${done}/${total}`)
      : (batchState.cancel ? `⏹ 已取消：${ok} 成功，${fail} 失败，共 ${done}/${total}` : `✅ 已完成：${ok} 成功，${fail} 失败，共 ${total}`);
    // ========== 详细时间 ==========
    const now = Date.now();
    const startedAt = batchState.startedAt || now;
    const endedAt = batchState.endedAt || (batchState.running ? now : startedAt);
    const totalElapsedMs = Math.max(0, endedAt - startedAt);
    const fmtMs = (ms) => {
      if (ms == null || !isFinite(ms)) return '-';
      ms = Number(ms) || 0;
      const neg = ms < 0; if (neg) ms = -ms;
      const s = Math.floor(ms / 1000);
      const m = Math.floor(s / 60);
      const ss = String(s % 60).padStart(2, '0');
      if (m > 0) return (neg ? '-' : '') + `${m}分${ss}秒`;
      return (neg ? '-' : '') + `${(ms / 1000).toFixed(2)}秒`;
    };
    const fmtDT = (ts) => {
      if (!ts) return '-';
      try {
        const d = new Date(ts);
        const pad = (n) => String(n).padStart(2, '0');
        return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
      } catch (_) { return ts; }
    };
    const reqCount = Number(batchState.reqCount) || 0;
    const avgReqMs = reqCount > 0 ? (Number(batchState.totalReqMs) || 0) / reqCount : 0;
    const waitCount = Number(batchState.waitCount) || 0;
    const avgWaitMs = waitCount > 0 ? (Number(batchState.totalWaitMs) || 0) / waitCount : 0;
    const lastWaitMs = Number(batchState.lastWaitMs) || 0;
    const lastReqMs = Number(batchState.lastReqMs) || 0;
    // ETA：按完成速率估算
    let etaMs = null;
    let etaReason = '';
    if (batchState.running && total > 0 && done > 0) {
      const remain = total - done;
      const rateMsPerItem = totalElapsedMs / done;  // 平均每 item 总耗时（请求+等待+并发分摊）
      const concurrency = Math.max(1, Math.min(20, Number(BATCH_CONCURRENCY) || 1));
      // ETA 近似：剩余 / (并发 / 每item平均耗时) = remain * rateMsPerItem / concurrency？不对，直接按 remain * (平均每 done 一 item 占 wallclock)
      etaMs = Math.round(rateMsPerItem * remain);
      etaReason = `按 ${done} 条平均 ${fmtMs(rateMsPerItem)}/条 估算`;
    } else if (batchState.running && total > 0 && (avgReqMs > 0 || avgWaitMs > 0)) {
      // 没有足够历史时用配置 + 平均
      const remain = total - done;
      const perItem = avgReqMs + avgWaitMs;
      const concurrency = Math.max(1, Math.min(20, Number(BATCH_CONCURRENCY) || 1));
      if (perItem > 0) { etaMs = Math.round((remain * perItem) / concurrency); etaReason = `按 (平均请求+等待)/并发 估算`; }
    }
    // 当前正在等待的延时（多通道并发：每个 worker 通道一条，独立计时，实时刷新）
    let curDelayLine = '';
    const activeWaits = (batchState.running && Array.isArray(batchState.activeWaits)) ? batchState.activeWaits : [];
    if (activeWaits.length > 0) {
      const claimed = Math.max(0, Number(batchState.cursor) || 0);
      const queueLeft = Math.max(0, total - claimed);
      const queueNextId = (queueLeft > 0 && Array.isArray(batchState.ids)) ? (batchState.ids[claimed] || null) : null;
      const waitRows = activeWaits.map((wt) => {
        const waited = Math.min(wt.delay, Math.max(0, now - wt.startedAt));
        const remain = Math.max(0, wt.delay - waited);
        const pct2 = wt.delay > 0 ? Math.min(100, Math.round(waited / wt.delay * 100)) : 0;
        return `
          <div style="margin-top:4px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:#334155;">
              <span style="display:inline-block;padding:0 5px;border-radius:3px;background:#dbeafe;color:#1e40af;font-weight:600;font-size:10.5px;">通道${wt.w}</span>
              <span style="font-variant-numeric:tabular-nums;">总 ${fmtMs(wt.delay)} · 已等 ${fmtMs(waited)} · 剩 <b style="color:#1d4ed8;">${fmtMs(remain)}</b></span>
            </div>
            <div style="margin-top:2px;height:4px;border-radius:999px;background:#bfdbfe;overflow:hidden;"><div style="width:${pct2}%;height:100%;background:#2563eb;transition:width .2s;"></div></div>
          </div>
        `;
      }).join('');
      curDelayLine = `
        <div style="margin-top:6px;padding:5px 8px;border:1px dashed #93c5fd;border-radius:5px;background:#eff6ff;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <b style="font-size:11.5px;color:#1e40af;">💤 防风控等待（${activeWaits.length} 个通道）</b>
            <span style="font-size:11px;color:#334155;">队列剩余 ${queueLeft} 条${queueNextId ? ` · 下一条 ID=${String(queueNextId).slice(0, 20)}` : ''}</span>
            <span style="margin-left:auto;font-size:11px;color:#64748b;">间隔 ${(BATCH_DELAY_MIN_MS/1000).toFixed(0)}-${(BATCH_DELAY_MAX_MS/1000).toFixed(0)}s 随机</span>
          </div>
          ${waitRows}
        </div>
      `;
    }
    // 最近 5 条明细（从 recent 尾部逆序取 5）
    const recent = batchState.recent && batchState.recent.length ? batchState.recent.slice().reverse().slice(0, 5) : [];
    const recentHtml = recent.length ? `
      <div style="margin-top:8px;">
        <div style="font-size:11px;font-weight:600;color:#334155;margin-bottom:3px;">最近 ${recent.length} 条明细（新→旧）：</div>
        <table style="width:100%;border-collapse:collapse;font-size:11px;">
          <thead>
            <tr style="background:#f1f5f9;color:#475569;">
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:left;font-weight:600;">#</th>
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:left;font-weight:600;">ID</th>
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:right;font-weight:600;">请求</th>
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:right;font-weight:600;">前置等待</th>
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:center;font-weight:600;">重试</th>
              <th style="padding:3px 5px;border:1px solid #e2e8f0;text-align:center;font-weight:600;">结果</th>
            </tr>
          </thead>
          <tbody>
            ${recent.map((r) => `
              <tr style="color:${r.ok ? '#0f172a' : '#991b1b'};">
                <td style="padding:3px 5px;border:1px solid #e2e8f0;color:#64748b;">${r.idx >= 0 ? (r.idx + 1) : '-'}</td>
                <td style="padding:3px 5px;border:1px solid #e2e8f0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">${escapeHtml(String(r.id || '').slice(0, 22))}${String(r.id || '').length > 22 ? '…' : ''}</td>
                <td style="padding:3px 5px;border:1px solid #e2e8f0;text-align:right;font-variant-numeric:tabular-nums;">${fmtMs(r.reqMs)}</td>
                <td style="padding:3px 5px;border:1px solid #e2e8f0;text-align:right;font-variant-numeric:tabular-nums;">${r.waitMs > 0 ? fmtMs(r.waitMs) : '<span style="color:#94a3b8;">—</span>'}</td>
                <td style="padding:3px 5px;border:1px solid #e2e8f0;text-align:center;font-variant-numeric:tabular-nums;">${r.attempts > 1 ? `<span style="color:#b45309;font-weight:600;">×${r.attempts}</span>` : '<span style="color:#94a3b8;">—</span>'}</td>
                <td style="padding:3px 5px;border:1px solid #e2e8f0;text-align:center;">${r.ok ? '<span style="color:#059669;font-weight:600;">✅ OK</span>' : '<span style="color:#dc2626;font-weight:600;" title="' + escapeHtml(String(r.err || '').slice(0, 180)) + '">❌ FAIL</span>'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    ` : '';
    // 统计面板（10 个关键时间指标）
    const statsHtml = `
      <div style="margin-top:6px;display:grid;grid-template-columns:repeat(4,1fr);gap:6px;">
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">启动</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;">${fmtDT(startedAt)}</div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">${batchState.endedAt ? '结束' : '当前时间'}</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;">${fmtDT(batchState.endedAt || now)}</div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#eff6ff;">
          <div style="font-size:10.5px;color:#64748b;">总耗时（墙钟）</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#1e3a8a;font-weight:600;">${fmtMs(totalElapsedMs)}</div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#f0fdf4;">
          <div style="font-size:10.5px;color:#64748b;">ETA${etaReason ? '（' + etaReason + '）' : ''}</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:${etaMs != null ? '#047857' : '#94a3b8'};font-weight:600;">${etaMs != null ? fmtMs(etaMs) + (batchState.endedAt ? ' · 已结束' : '') : (batchState.endedAt ? '已结束' : '需更多样本')}</div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">累计请求耗时</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;">${fmtMs(Number(batchState.totalReqMs) || 0)} <span style="color:#94a3b8;">(${reqCount} 次)</span></div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">累计等待延时</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;">${fmtMs(Number(batchState.totalWaitMs) || 0)} <span style="color:#94a3b8;">(${waitCount} 次)</span></div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">平均单次请求</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;font-weight:600;">${avgReqMs > 0 ? fmtMs(avgReqMs) : '<span style="color:#94a3b8;">—</span>'} ${lastReqMs > 0 ? `<span style="color:#94a3b8;">(最近 ${fmtMs(lastReqMs)})</span>` : ''}</div>
        </div>
        <div style="padding:4px 7px;border:1px solid #e2e8f0;border-radius:5px;background:#fff;">
          <div style="font-size:10.5px;color:#64748b;">平均前置等待</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;color:#0f172a;font-weight:600;">${avgWaitMs > 0 ? fmtMs(avgWaitMs) : '<span style="color:#94a3b8;">—</span>'} ${lastWaitMs > 0 ? `<span style="color:#94a3b8;">(最近 ${fmtMs(lastWaitMs)})</span>` : ''}</div>
        </div>
      </div>
    `;
    const durSec = batchState.startedAt ? (((batchState.endedAt || Date.now()) - batchState.startedAt) / 1000).toFixed(1) : '?';
    el.innerHTML = `
      <div style="margin:8px 0 0 0;padding:8px 10px;border:1px solid #e5e7eb;border-radius:6px;background:#f8fafc;">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <div style="font-size:12px;color:#334155;flex:1;min-width:0;" title="${escapeHtml(statusText)} · 耗时 ${durSec}s${batchState.lastError ? ' · 最近失败：' + batchState.lastError : ''}">
            <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${statusColor};margin-right:6px;"></span>
            <b>批量进度：</b>${escapeHtml(statusText)}
            <span style="color:#94a3b8;margin-left:8px;">（并发 ${BATCH_CONCURRENCY} · 间隔 ${(BATCH_DELAY_MIN_MS/1000).toFixed(0)}-${(BATCH_DELAY_MAX_MS/1000).toFixed(0)}s 随机 · 重试 ${BATCH_RETRY}）</span>
          </div>
          ${batchState.running ? `<button data-act="batch-cancel" class="an-btn sm danger">⏹ 取消批量</button>` : ''}
        </div>
        <div style="margin-top:5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="flex:1;min-width:180px;height:8px;border-radius:999px;background:#e5e7eb;overflow:hidden;">
            <div style="width:${pct}%;height:100%;background:linear-gradient(90deg,#2563eb,#059669);transition:width .2s;"></div>
          </div>
          <span style="font-variant-numeric:tabular-nums;font-size:11.5px;color:#334155;font-weight:600;">${pct}%</span>
          <span style="font-size:11px;color:#64748b;">${done}/${total}（${ok}✔ / ${fail}✘）</span>
        </div>
        ${curDelayLine}
        ${statsHtml}
        ${recentHtml}
        ${batchState.lastError ? `<div style="margin-top:5px;font-size:11px;color:#dc2626;">最近失败：${escapeHtml(batchState.lastError)}</div>` : ''}
      </div>
    `;
  }

  // ========== 自动登录：POST https://api.yjmc.xyz/api/auth/login ==========
  // 从登录响应里遍历查找 token 字段（用户没贴响应结构，用通用查找兜底）
  // 返回 { token, field } 或 null
  function extractSessionToken(obj) {
    if (!obj || typeof obj !== 'object') return null;
    // 候选字段名（按常见命名优先级排序）
    const candidates = [
      'token', 'adminToken', 'sessionToken', 'sessionId', 'accessToken',
      'access_token', 'authToken', 'auth_token', 'admin_token', 'jwt'
    ];
    // 第一层：直接在顶层找
    for (const k of candidates) {
      const v = obj[k];
      if (typeof v === 'string' && v.length > 0) return { token: v, field: k };
      if (typeof v === 'number' && v > 0) return { token: String(v), field: k };
    }
    // 第二层：在常见嵌套对象里找（data / result / info / payload / user）
    const nests = ['data', 'result', 'info', 'payload', 'user', 'admin'];
    for (const nk of nests) {
      const sub = obj[nk];
      if (sub && typeof sub === 'object') {
        for (const k of candidates) {
          const v = sub[k];
          if (typeof v === 'string' && v.length > 0) return { token: v, field: nk + '.' + k };
          if (typeof v === 'number' && v > 0) return { token: String(v), field: nk + '.' + k };
        }
        // 也接受嵌套对象里唯一的字符串字段（len>10，可能是 token）
        const strKeys = Object.keys(sub).filter((k) => typeof sub[k] === 'string' && sub[k].length >= 10);
        if (strKeys.length === 1) {
          return { token: sub[strKeys[0]], field: nk + '.' + strKeys[0] + '(唯一长字符串)' };
        }
      }
    }
    // 第三层：顶层唯一的字符串字段（len>10）
    const topStrKeys = Object.keys(obj).filter((k) => typeof obj[k] === 'string' && obj[k].length >= 10);
    if (topStrKeys.length === 1) {
      return { token: obj[topStrKeys[0]], field: topStrKeys[0] + '(顶层唯一长字符串)' };
    }
    return null;
  }

  // 从 GM_getValue 恢复 session 缓存（启动时调用一次）
  function restoreSessionCache() {
    try {
      const saved = GM_getValue('an_session_token', null);
      if (saved && typeof saved === 'object' && saved.token && saved.expiresAt > Date.now()) {
        sessionState.token = String(saved.token);
        sessionState.tokenField = String(saved.tokenField || '');
        sessionState.obtainedAt = Number(saved.obtainedAt) || 0;
        sessionState.expiresAt = Number(saved.expiresAt) || 0;
        debugLog(`[登录💾恢复] 命中缓存 session token | field=${sessionState.tokenField} | 剩余 ${Math.round((sessionState.expiresAt - Date.now())/1000)}s`, 'HIT');
        return true;
      }
    } catch (_) {}
    return false;
  }

  function saveSessionCache() {
    try {
      GM_setValue('an_session_token', {
        token: sessionState.token,
        tokenField: sessionState.tokenField,
        obtainedAt: sessionState.obtainedAt,
        expiresAt: sessionState.expiresAt,
      });
    } catch (_) {}
  }

  function clearSessionCache() {
    sessionState.token = '';
    sessionState.obtainedAt = 0;
    sessionState.expiresAt = 0;
    try { GM_setValue('an_session_token', null); } catch (_) {}
  }

  // session 是否有效（未过期且距过期还有 > SESSION_TOKEN_AHEAD_REFRESH_MS 才算「可用」，否则建议刷新）
  function sessionUsable() {
    return sessionState.token && sessionState.expiresAt > Date.now() + SESSION_TOKEN_AHEAD_REFRESH_MS;
  }
  function sessionExpired() {
    return !sessionState.token || sessionState.expiresAt <= Date.now();
  }

  // 登录：POST {password} → 解析响应拿 token → 写 sessionState + 持久化
  // 返回 Promise<{ok, token, field, error, status, rawText, data}>
  function loginAdmin(password) {
    return new Promise((resolve) => {
      const pw = (password != null && String(password).length) ? String(password) : ADMIN_PASSWORD_DEFAULT;
      if (sessionState.loggingIn) {
        debugLog(`[登录⏳] 已有登录进行中，跳过本次重复调用`, 'INFO');
        // 等一下再返回当前状态
        setTimeout(() => resolve({ ok: !!sessionState.token, token: sessionState.token, field: sessionState.tokenField, error: '已有登录进行中', status: 0, rawText: '', data: null }), 500);
        return;
      }
      sessionState.loggingIn = true;
      sessionState.lastLoginAt = Date.now();
      debugLog(`[登录🚀] POST ${LOGIN_URL} | body={"password":"${pw.length}位"} | Origin=${LOGIN_ORIGIN} | Referer=${LOGIN_REFERER}`, 'INFO');
      const startedAt = Date.now();
      const fail = (error, status, rawText, data) => {
        sessionState.loggingIn = false;
        sessionState.lastLoginError = String(error || '未知错误');
        debugLog(`[登录❌] ${sessionState.lastLoginError}${status ? ' | HTTP ' + status : ''}${rawText ? ' | raw前160=' + String(rawText).slice(0, 160) : ''}`, 'ERROR');
        resolve({ ok: false, token: '', field: '', error: sessionState.lastLoginError, status: status || 0, rawText: rawText || '', data: data || null });
      };
      const useGm = (typeof GM_xmlhttpRequest === 'function');
      const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Origin': LOGIN_ORIGIN,
        'Referer': LOGIN_REFERER,
        'Accept': '*/*',
      };
      const body = JSON.stringify({ password: pw });
      const onResp = (status, rawText) => {
        const dur = ((Date.now() - startedAt) / 1000).toFixed(1);
        let data = null;
        try { if (rawText) data = JSON.parse(rawText); } catch (_) { data = null; }
        debugLog(`[登录] onResponse HTTP ${status} | dur=${dur}s | rawLen=${(rawText || '').length} | raw前200=${String(rawText || '').slice(0, 200)}`, (status >= 200 && status < 300) ? 'HIT' : 'ERROR');
        if (!(status >= 200 && status < 300)) {
          const msg = (data && (data.message || data.msg || data.error)) || ('HTTP ' + status);
          fail(msg, status, rawText, data);
          return;
        }
        // 成功 → 提取 token
        const extracted = extractSessionToken(data);
        if (!extracted || !extracted.token) {
          // 找不到 token 字段 → 打印完整响应让用户告诉我字段名
          debugLog(`[登录⚠️] 响应成功但未找到 token 字段！完整响应 JSON：${JSON.stringify(data, null, 2).slice(0, 1500)}`, 'ERROR');
          fail('登录响应里找不到 token 字段（已打印完整响应到调试日志，请把响应结构告诉开发者补 tokenField）', status, rawText, data);
          return;
        }
        sessionState.token = String(extracted.token);
        sessionState.tokenField = String(extracted.field);
        sessionState.obtainedAt = Date.now();
        sessionState.expiresAt = Date.now() + SESSION_TOKEN_TTL_MS;
        sessionState.lastLoginError = '';
        sessionState.loggingIn = false;
        saveSessionCache();
        debugLog(`[登录✅] 成功拿到 session token | field=${sessionState.tokenField} | token=${sessionState.token.slice(0, 6)}***${sessionState.token.slice(-4)}（len=${sessionState.token.length}） | 有效期 ${Math.round(SESSION_TOKEN_TTL_MS/60000)}min`, 'HIT');
        fireNotification({ title: 'Hema 商品信息捕获器 - 登录成功', text: `已获取 session token（${sessionState.tokenField}），有效期 ${Math.round(SESSION_TOKEN_TTL_MS/60000)} 分钟`, timeout: 3000 });
        resolve({ ok: true, token: sessionState.token, field: sessionState.tokenField, error: '', status: status, rawText: rawText, data: data });
      };
      if (useGm) {
        try {
          GM_xmlhttpRequest({
            method: 'POST', url: LOGIN_URL, headers: headers, data: body, timeout: 30000,
            onload: (resp) => onResp(Number(resp && resp.status) || 0, String((resp && (resp.responseText || resp.response)) || '')),
            onerror: (resp) => fail(String((resp && (resp.error || resp.statusText)) || '网络错误（登录请求失败）'), Number(resp && resp.status) || 0, String((resp && (resp.responseText || resp.response)) || '')),
            ontimeout: () => fail('登录请求超时（30s）', 0, ''),
          });
        } catch (e) { fail('GM_xmlhttpRequest 调用异常：' + String(e && e.message || e), 0, ''); }
      } else if (typeof (typeof window !== 'undefined' && window.fetch) === 'function') {
        let abort = null;
        try { if (typeof AbortController === 'function') { abort = new AbortController(); setTimeout(() => { try { abort.abort(); } catch (_) {} }, 30000); } } catch (_) {}
        const fOpts = { method: 'POST', headers: headers, body: body, credentials: 'omit' };
        if (abort) fOpts.signal = abort.signal;
        window.fetch(LOGIN_URL, fOpts).then((resp) => {
          const status = Number(resp && resp.status) || 0;
          return (resp && typeof resp.text === 'function' ? resp.text() : Promise.resolve('')).then((t) => onResp(status, String(t || '')));
        }).catch((e) => fail('fetch 登录失败：' + String(e && e.message || e) + '（可能是 CORS，请确认 @grant GM_xmlhttpRequest 已生效）', 0, ''));
      } else {
        fail('无可用请求通道（既无 GM_xmlhttpRequest 也无 fetch）', 0, '');
      }
    });
  }

  // 确保拿到有效 session token：若缓存有效直接返回，否则自动登录
  // 返回 Promise<{ok, token, error, justLoggedIn}>
  function ensureSessionToken(manualPassword) {
    return new Promise((resolve) => {
      if (sessionUsable()) {
        debugLog(`[登录✓] 复用缓存 session token（剩余 ${Math.round((sessionState.expiresAt - Date.now())/1000)}s）`, 'HIT');
        resolve({ ok: true, token: sessionState.token, error: '', justLoggedIn: false });
        return;
      }
      const pw = (manualPassword != null && String(manualPassword).length) ? String(manualPassword) : ADMIN_PASSWORD_DEFAULT;
      loginAdmin(pw).then((r) => {
        if (r.ok) resolve({ ok: true, token: r.token, error: '', justLoggedIn: true });
        else resolve({ ok: false, token: '', error: r.error || '登录失败', justLoggedIn: true });
      });
    });
  }

  // ========== 上传：POST https://api.yjmc.xyz/api/products/import ==========
  // 包装 GM_xmlhttpRequest 为 Promise（跨域 + 带 referer 的场景也能走），并自动降级 fetch
  // opts: { url, token(手动X-Admin-Token，优先), adminPassword(登录口令), mode(full/incremental), items, dryRun }
  function uploadProducts(opts) {
    opts = opts || {};
    const url = (opts && opts.url) ? String(opts.url).trim() : UPLOAD_URL_DEFAULT;
    const manualToken = (opts && opts.token) ? String(opts.token).trim() : '';
    const adminPassword = (opts && opts.adminPassword) ? String(opts.adminPassword) : '';
    let mode = (opts && opts.mode) ? String(opts.mode).trim() : UPLOAD_MODE_DEFAULT;
    if (mode !== 'full' && mode !== 'incremental') mode = UPLOAD_MODE_DEFAULT;
    const dryRun = !!(opts && opts.dryRun);
    const items = Array.isArray(opts && opts.items) ? opts.items : getSimplifiedForExport();
    return new Promise((resolve) => {
      const startedAt = Date.now();
      uploadState.running = true;
      uploadState.lastResult = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: null, startedAt: startedAt, endedAt: null, totalSent: items.length, extra: { url: url, via: '', tokenLen: manualToken.length, tokenMask: manualToken ? (manualToken.slice(0, 4) + '***' + manualToken.slice(-2)) : '(空)', tokenSource: '' } };
      scheduleRender();
      // 通道选择
      const useGm = (typeof GM_xmlhttpRequest === 'function');
      const hasWindowFetch = !!(typeof window !== 'undefined' && typeof window.fetch === 'function');
      debugLog(`[上传] before-send | url=${url} | items=${items.length} | mode=${mode} | manualTokenLen=${manualToken.length} | sessionUsable=${sessionUsable()} | GM_xmlhttpRequest=${typeof GM_xmlhttpRequest} | window.fetch=${typeof (typeof window !== 'undefined' ? window.fetch : 'undefined')}`, 'INFO');

      if (!items || !items.length) {
        const r = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: '没有可上传的精简条目，请先触发批量/详情请求得到 {barcode,code,name,deptName} 数据', startedAt: startedAt, endedAt: Date.now(), totalSent: 0, extra: uploadState.lastResult.extra };
        uploadState.running = false; uploadState.lastResult = r; scheduleRender(); return resolve(r);
      }
      if (!url) {
        const r = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: '上传接口 URL 为空', startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: uploadState.lastResult.extra };
        uploadState.running = false; uploadState.lastResult = r; scheduleRender(); return resolve(r);
      }
      // 构造 body：按 UPLOAD_FIELD_MAP 映射字段，保证后端字段名一致
      const bodyRows = items.map((row) => {
        const out = {};
        Object.keys(UPLOAD_FIELD_MAP).forEach((outKey) => {
          const inKey = UPLOAD_FIELD_MAP[outKey] || outKey;
          out[outKey] = row[inKey] != null ? row[inKey] : (row[outKey] != null ? row[outKey] : '');
        });
        return out;
      });
      // 后端 /api/products/import 要求 body = { data: [ {barcode,code,name}, ... ], mode: "full"|"incremental" }
      const payload = JSON.stringify({ data: bodyRows, mode: mode });

      // dry-run：不发请求，仅展示将使用的 token 来源 + body
      if (dryRun) {
        let previewToken = '';
        let tokenSource = '';
        if (manualToken) { previewToken = manualToken; tokenSource = '手动填入（X-Admin-Token 输入框）'; }
        else if (sessionUsable()) { previewToken = sessionState.token; tokenSource = '缓存 session token（剩余 ' + Math.round((sessionState.expiresAt - Date.now())/1000) + 's）'; }
        else { previewToken = ''; tokenSource = '将自动登录获取（口令 ' + (adminPassword ? adminPassword.length+'位' : '默认 030209') + '）'; }
        const previewHeaders = { 'Content-Type': 'application/json; charset=utf-8' };
        if (previewToken) previewHeaders['X-Admin-Token'] = previewToken;
        const r = { ok: true, status: 200, statusText: 'DRY RUN', data: { dryRun: true, willSend: bodyRows.length, willMode: mode, willUrl: url, willHeaders: previewHeaders, tokenSource: tokenSource, tokenLen: previewToken.length, tokenMask: previewToken ? (previewToken.slice(0,4)+'***'+previewToken.slice(-2)) : '(空，需登录)' }, rawText: 'DRY RUN NO REQUEST SENT', error: null, startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: Object.assign({}, uploadState.lastResult.extra, { tokenSource: tokenSource }) };
        uploadState.running = false; uploadState.lastResult = r;
        debugLog(`[上传🧪DRY-RUN] 未实际发请求 | mode=${mode} | tokenSource=${tokenSource} | body 条数=${bodyRows.length}，首条=${JSON.stringify(bodyRows[0]).slice(0, 120)}`, 'HIT');
        scheduleRender(); return resolve(r);
      }

      // ====== token 来源解析：手动填入 > 缓存 session > 自动登录 ======
      const resolveToken = () => {
        if (manualToken) {
          uploadState.lastResult.extra.tokenSource = '手动填入';
          debugLog(`[上传🔑] 使用手动填入的 X-Admin-Token（len=${manualToken.length}，${manualToken.slice(0,4)}***${manualToken.slice(-2)}）`, 'INFO');
          return Promise.resolve({ ok: true, token: manualToken, justLoggedIn: false, error: '' });
        }
        uploadState.lastResult.extra.tokenSource = sessionUsable() ? '缓存session' : '自动登录';
        return ensureSessionToken(adminPassword).then((r) => {
          if (r.ok) debugLog(`[上传🔑] 使用 session token（${r.justLoggedIn ? '刚登录获取' : '缓存复用'}，len=${r.token.length}，${r.token.slice(0,4)}***${r.token.slice(-2)}）`, 'INFO');
          else debugLog(`[上传🔑❌] 获取 session token 失败：${r.error}`, 'ERROR');
          return r;
        });
      };

      // ====== 实际发送（带 effectiveToken），返回 Promise<result> ======
      const doSend = (effectiveToken) => {
        const headers = { 'Content-Type': 'application/json; charset=utf-8' };
        if (effectiveToken) headers['X-Admin-Token'] = effectiveToken;
        uploadState.lastResult.extra.tokenLen = effectiveToken.length;
        uploadState.lastResult.extra.tokenMask = effectiveToken ? (effectiveToken.slice(0, 4) + '***' + effectiveToken.slice(-2)) : '(空)';
        uploadState.lastResult.extra.via = useGm ? 'GM_xmlhttpRequest' : (hasWindowFetch ? 'fetch（降级）' : '无可用请求通道');
        debugLog(`[上传🔧选择通道] via=${uploadState.lastResult.extra.via} | headers=Content-Type:application/json${effectiveToken ? ' + X-Admin-Token(len=' + effectiveToken.length + ', ' + uploadState.lastResult.extra.tokenMask + ')' : '（无X-Admin-Token，后端将返回未提供管理口令）'}`, 'INFO');
        return new Promise((res) => {
          const finalize = (r) => { r.extra = uploadState.lastResult.extra; res(r); };
          // 通道 1：GM_xmlhttpRequest
          if (useGm) {
            try {
              const gmOpts = {
                method: 'POST', url: url, headers: headers, data: payload, timeout: 60000,
                onload: (resp) => {
                  const status = Number(resp && resp.status) || 0;
                  const rawText = (resp && (resp.responseText || resp.response)) ? String(resp.responseText || resp.response) : '';
                  const statusText = resp && resp.statusText ? String(resp.statusText) : '';
                  debugLog(`[上传] GM onload | status=${status} | rawLen=${rawText.length} | raw前160=${rawText.slice(0, 160)}`, status >= 200 && status < 300 ? 'HIT' : 'ERROR');
                  const r = { ok: (status >= 200 && status < 300), status: status, statusText: statusText, data: null, rawText: rawText, error: null, startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null };
                  try { if (rawText && rawText.length) r.data = JSON.parse(rawText); } catch (_) { r.data = null; }
                  if (!r.ok && !r.error) r.error = (r.data && (r.data.message || r.data.msg || r.data.error)) || ('HTTP ' + r.status + (r.statusText ? ' ' + r.statusText : ''));
                  finalize(r);
                },
                onerror: (resp) => {
                  const rawText = (resp && (resp.responseText || resp.response)) ? String(resp.responseText || resp.response) : '';
                  const r = { ok: false, status: Number(resp && resp.status) || 0, statusText: resp && resp.statusText ? String(resp.statusText) : '', data: null, rawText: rawText, error: String((resp && (resp.error || resp.statusText)) || '网络错误（可能跨域被浏览器拦截）'), startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null };
                  try { if (rawText) r.data = JSON.parse(rawText); } catch (_) {}
                  debugLog(`[上传] ❌ GM onerror | status=${r.status} | error=${r.error}`, 'ERROR');
                  finalize(r);
                },
                ontimeout: () => {
                  const r = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: '请求超时（60s）', startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null };
                  debugLog(`[上传] ❌ GM 超时（60s）`, 'ERROR');
                  finalize(r);
                },
                onreadystatechange: (resp) => {
                  try {
                    const rs = Number(resp && resp.readyState);
                    const st = Number(resp && resp.status);
                    if (rs === 1 || rs === 2 || rs === 3) debugLog(`[上传] GM readyState=${rs}${st ? ' status=' + st : ''}（请求已进入通道；GM_xhr 在 F12 Network 不显示是正常的）`, 'INFO');
                  } catch (_) {}
                },
              };
              debugLog(`[上传] 👉 调用 GM_xmlhttpRequest(opts)`, 'INFO');
              GM_xmlhttpRequest(gmOpts);
              return;
            } catch (e) {
              debugLog(`[上传] ❌ GM_xmlhttpRequest 抛异常，回退 fetch：${String(e && e.message || e)}`, 'ERROR');
            }
          }
          // 通道 2：fetch 降级
          if (hasWindowFetch) {
            uploadState.lastResult.extra.via = 'fetch（降级）';
            let fetchAbort = null;
            try { if (typeof AbortController === 'function') { fetchAbort = new AbortController(); setTimeout(() => { try { fetchAbort.abort(); } catch (_) {} }, 60000); } } catch (_) {}
            const fOpts = { method: 'POST', headers: headers, body: payload, credentials: 'omit' };
            if (fetchAbort) fOpts.signal = fetchAbort.signal;
            debugLog(`[上传] 👉 调用 fetch(url, {method:POST, body:len=${payload.length}})`, 'INFO');
            window.fetch(url, fOpts).then((resp) => {
              const status = Number(resp && resp.status) || 0;
              const statusText = resp && resp.statusText ? String(resp.statusText) : '';
              return (resp && typeof resp.text === 'function' ? resp.text() : Promise.resolve('')).then((rawText) => {
                const r = { ok: (status >= 200 && status < 300), status: status, statusText: statusText, data: null, rawText: String(rawText || ''), error: null, startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null };
                try { if (r.rawText) r.data = JSON.parse(r.rawText); } catch (_) { r.data = null; }
                if (!r.ok && !r.error) r.error = (r.data && (r.data.message || r.data.msg || r.data.error)) || ('HTTP ' + r.status + (r.statusText ? ' ' + r.statusText : ''));
                debugLog(`[上传] fetch ${r.ok ? '✅' : '❌'} HTTP ${r.status} | raw前200=${String(r.rawText || '').slice(0, 200)}`, r.ok ? 'HIT' : 'ERROR');
                finalize(r);
              });
            }).catch((e) => {
              const msg = String(e && (e.name === 'AbortError' ? '请求超时（60s fetch Abort）' : (e.message || String(e))));
              const hint = (msg.indexOf('Failed to fetch') >= 0) ? '（CORS/跨域拦截。请确认 @grant GM_xmlhttpRequest 已生效。）' : '';
              const r = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: msg + hint, startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null };
              debugLog(`[上传] ❌ fetch catch: ${r.error}`, 'ERROR');
              finalize(r);
            });
            return;
          }
          // 无通道
          finalize({ ok: false, status: 0, statusText: '', data: null, rawText: '', error: '当前上下文无 GM_xmlhttpRequest 也无 fetch，请检查 @grant 是否生效', startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: null });
        });
      };

      // 判断是否「会话过期」类错误（可重登重试）
      const isSessionExpired = (r) => {
        if (r.status === 401 || r.status === 419) return true;
        const msg = String(r.error || '') + ' ' + String(r.rawText || '');
        return /会话不存在|会话已过期|未登录|未提供管理口令|token.*expired|session.*expired|请重新登录|登录已失效/i.test(msg);
      };

      // ====== 主流程：拿 token → 发 → 401 则重登重试 1 次 ======
      resolveToken().then((tk) => {
        if (!tk.ok) {
          const r = { ok: false, status: 0, statusText: '', data: null, rawText: '', error: '获取上传 token 失败：' + (tk.error || '登录失败'), startedAt: startedAt, endedAt: Date.now(), totalSent: items.length, extra: uploadState.lastResult.extra };
          uploadState.running = false; uploadState.lastResult = r; scheduleRender(); resolve(r); return;
        }
        doSend(tk.token).then((r) => {
          // 成功 / 非会话过期 / 用的是手动 token（手动 token 过期无法自动重登，直接返回并提示）
          if (r.ok || !isSessionExpired(r) || manualToken) {
            if (!r.ok && manualToken && isSessionExpired(r)) {
              r.error = (r.error || '') + ' ｜ 提示：你填的是手动 X-Admin-Token 且已失效。请清空该输入框，脚本会用管理口令自动登录获取新 token。';
              debugLog(`[上传💡] 手动 token 失效，已在错误信息里提示清空输入框改用自动登录`, 'INFO');
            }
            uploadState.running = false; uploadState.lastResult = r;
            const _sum1 = (r.ok && r.data && (r.data.message || r.data.summary || r.data.result)) ? String(r.data.message || r.data.summary || r.data.result) : '';
            debugLog(`[上传] ${r.ok ? '✅ 成功' : '❌ 失败'} HTTP ${r.status} | body 条数=${items.length} | raw前200=${String(r.rawText||'').slice(0, 200)}${_sum1 ? ' | 摘要=' + _sum1 : ''}`, r.ok ? 'HIT' : 'ERROR');
            fireNotification({ title: 'Hema 商品信息捕获器 - 上传' + (r.ok ? '成功' : '失败'), text: _sum1 || (`HTTP ${r.status} · 发送 ${items.length} 条${r.error ? ' · ' + String(r.error).slice(0, 60) : ''}`), timeout: 4000 });
            scheduleRender(); resolve(r); return;
          }
          // 会话过期 → 强制重登 → 重试 1 次
          debugLog(`[上传🔄] 检测到 ${r.status} 会话过期，强制重新登录后重试 1 次`, 'INFO');
          uploadState.lastResult.extra.retry = '会话过期，重登重试中…';
          uploadState.lastResult.extra.tokenSource = '重登重试';
          scheduleRender();
          clearSessionCache();
          loginAdmin(adminPassword).then((lr) => {
            if (!lr.ok) {
              r.error = (r.error || '') + ' ｜ 重登失败：' + (lr.error || '');
              uploadState.running = false; uploadState.lastResult = r;
              debugLog(`[上传❌] 重登失败，最终返回原错误：${r.error}`, 'ERROR');
              scheduleRender(); resolve(r); return;
            }
            doSend(lr.token).then((r2) => {
              r2.extra = uploadState.lastResult.extra;
              r2.extra.retry = '已重登重试 1 次';
              uploadState.running = false; uploadState.lastResult = r2;
              const _sum2 = (r2.ok && r2.data && (r2.data.message || r2.data.summary || r2.data.result)) ? String(r2.data.message || r2.data.summary || r2.data.result) : '';
              debugLog(`[上传] 重试后 ${r2.ok ? '✅ 成功' : '❌ 仍失败'} HTTP ${r2.status} | raw前200=${String(r2.rawText||'').slice(0, 200)}${_sum2 ? ' | 摘要=' + _sum2 : ''}`, r2.ok ? 'HIT' : 'ERROR');
              fireNotification({ title: 'Hema 商品信息捕获器 - 上传' + (r2.ok ? '成功' : '失败'), text: _sum2 || (`HTTP ${r2.status} · 发送 ${items.length} 条${r2.error ? ' · ' + String(r2.error).slice(0, 60) : ''}`), timeout: 4000 });
              scheduleRender(); resolve(r2);
            });
          });
        });
      });
    });
  }

  // 上传进度/状态渲染（显示在精简结果区按钮上方，包含：运行中 / 最近结果 HTTP 状态 / 响应 JSON 预览 / 响应原始文本预览）
  function renderUploadStatus() {
    const wrap = document.getElementById('an-upload');
    if (!wrap) return;
    // 同步 URL / Token / 管理口令 输入框的值（首次渲染时）
    try {
      const urlInput = document.getElementById('an-upload-url');
      if (urlInput && !urlInput.value) {
        let saved; try { saved = GM_getValue('an_upload_url', ''); } catch (_) {}
        urlInput.value = String(saved || UPLOAD_URL_DEFAULT);
      }
      const tokenInput = document.getElementById('an-upload-token');
      if (tokenInput && !tokenInput.value) {
        let saved; try { saved = GM_getValue('an_upload_token', ''); } catch (_) {}
        tokenInput.value = String(saved || '');
      }
      const pwInput = document.getElementById('an-admin-password');
      if (pwInput && !pwInput.value) {
        let saved; try { saved = GM_getValue('an_admin_password', ''); } catch (_) {}
        pwInput.value = String(saved || ADMIN_PASSWORD_DEFAULT);
      }
      const modeInput = document.getElementById('an-upload-mode');
      if (modeInput) {
        let savedMode; try { savedMode = String(GM_getValue('an_upload_mode', '') || ''); } catch (_) {}
        const m = (savedMode === 'full' || savedMode === 'incremental') ? savedMode : UPLOAD_MODE_DEFAULT;
        if (modeInput.value !== m) modeInput.value = m;
      }
    } catch (_) {}
    const info = document.getElementById('an-upload-info');
    if (!info) return;
    if (uploadState.running) {
      info.style.display = '';
      info.innerHTML = `
        <div style="padding:6px 8px;border:1px solid #bfdbfe;border-radius:6px;background:#eff6ff;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#2563eb;animation:an-pulse 1s infinite;"></span>
            <b style="color:#1d4ed8;">上传中…</b>
            <span style="color:#64748b;font-size:11px;">POST ${escapeHtml((uploadState.lastResult && uploadState.lastResult.extra && uploadState.lastResult.extra.url) || UPLOAD_URL_DEFAULT)} · 发送 ${uploadState.lastResult ? uploadState.lastResult.totalSent : 0} 条</span>
            <span style="margin-left:auto;color:#94a3b8;font-size:11px;">${((Date.now() - ((uploadState.lastResult && uploadState.lastResult.startedAt) || Date.now()))/1000).toFixed(1)}s</span>
          </div>
        </div>
        <style>@keyframes an-pulse{0%{opacity:.3}50%{opacity:1}100%{opacity:.3}}</style>
      `;
      return;
    }
    const r = uploadState.lastResult;
    if (!r) { info.style.display = 'none'; return; }
    info.style.display = '';
    const dur = r.startedAt && r.endedAt ? ((r.endedAt - r.startedAt) / 1000).toFixed(1) + 's' : '-';
    const codeDot = r.ok ? '#059669' : (r.status >= 400 ? '#dc2626' : '#d97706');
    const codeBg = r.ok ? '#ecfdf5' : (r.status >= 400 ? '#fef2f2' : '#fffbeb');
    const codeFg = r.ok ? '#047857' : (r.status >= 400 ? '#b91c1c' : '#b45309');
    const respText = r.rawText && r.rawText.length > 2000 ? r.rawText.slice(0, 2000) + '\n… 已截断（完整原始响应 请点击右侧按钮复制）' : (r.rawText || '');
    const dataText = (r.data == null) ? '(响应未解析为 JSON)' : (JSON.stringify(r.data, null, 2).slice(0, 4000) + (JSON.stringify(r.data).length > 4000 ? '\n… 已截断' : ''));
    const statusLine = r.ok
      ? (r.data && r.data.dryRun ? `<b style="color:#0369a1;">🧪 DRY RUN 成功（未实际发请求）</b>` : `<b style="color:#047857;">✅ 上传成功</b>`)
      : `<b style="color:#b91c1c;">❌ 上传失败</b>：${escapeHtml(String(r.error || '未知错误').slice(0, 180))}`;
    // 成功时从响应里提取后端返回的摘要文案（如「增量导入完成：新增0条，更新872条，跳过0条无效（总数15435，+0)」）
    let successSummary = '';
    if (r.ok && r.data && typeof r.data === 'object') {
      const candidates = ['message', 'summary', 'result', 'msg', 'info', 'detail'];
      for (const k of candidates) {
        const v = r.data[k];
        if (typeof v === 'string' && v.length > 0) { successSummary = v; break; }
      }
      // 兜底：若 message 等字段没有，但 data 里有 imported/updated/total 等数字，自己拼一个
      if (!successSummary) {
        const n = r.data;
        const parts = [];
        if ('imported' in n || 'added' in n || 'newCount' in n) parts.push('新增' + (n.imported != null ? n.imported : (n.added != null ? n.added : n.newCount)));
        if ('updated' in n) parts.push('更新' + n.updated);
        if ('skipped' in n || 'invalid' in n) parts.push('跳过' + (n.skipped != null ? n.skipped : n.invalid));
        if ('total' in n) parts.push('总数' + n.total);
        if (parts.length) successSummary = '导入完成：' + parts.join('，');
      }
    }
    info.innerHTML = `
      <div style="padding:8px 10px;border:1px solid #e5e7eb;border-radius:7px;background:${codeBg};">
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span style="display:inline-block;padding:1px 8px;border-radius:999px;background:${codeDot};color:#fff;font-size:10px;font-weight:700;">HTTP ${r.status || '---'}</span>
          <span style="color:${codeFg};font-size:11px;font-weight:600;">${r.ok ? (r.data && r.data.dryRun ? 'DRY RUN' : '成功') : (r.status ? 'HTTP ' + r.status : '错误')}</span>
          ${statusLine}
          <span style="margin-left:auto;color:#64748b;font-size:11px;">耗时 ${dur} · 发送 ${r.totalSent} 条</span>
        </div>
        ${r.extra && r.extra.url ? `<div style="margin-top:5px;font-size:11px;color:#64748b;word-break:break-all;">POST ${escapeHtml(r.extra.url)}</div>` : ''}
        ${successSummary ? `<div style="margin-top:6px;padding:7px 10px;border:1px solid #a7f3d0;border-radius:6px;background:#ecfdf5;font-size:12.5px;color:#047857;font-weight:600;line-height:1.5;">🎉 ${escapeHtml(successSummary)}</div>` : ''}
        ${r.data && r.data.dryRun ? `<div style="margin-top:5px;padding:6px 8px;border:1px dashed #93c5fd;border-radius:5px;background:#eff6ff;font-size:11px;color:#1e40af;line-height:1.55;"><b>🧪 DRY RUN（未实际发请求）</b>：mode=<b>${escapeHtml(r.data.willMode || '-')}</b> · token 来源 = <b>${escapeHtml(r.data.tokenSource || (r.extra && r.extra.tokenSource) || '-')}</b>（len=${r.data.tokenLen||0}，${escapeHtml(r.data.tokenMask||'(空)')}）。${(r.data.tokenLen||0) === 0 ? '下一步：① 直接点 🚀上传到商品库（会自动用「🔑 管理口令」登录获取 token）；或 ② 点 🔄登录 先手动登录。' : '可直接点 🚀上传到商品库。'}</div>` : ''}
        <div style="margin-top:6px;">
          <div style="font-size:11px;font-weight:600;color:#334155;margin-bottom:3px;">响应 JSON 预览：</div>
          <div style="font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:#0f172a;color:#cbd5e1;padding:6px 8px;border-radius:5px;max-height:220px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(dataText)}</div>
        </div>
        <div style="margin-top:6px;">
          <div style="display:flex;align-items:center;gap:5px;">
            <div style="font-size:11px;font-weight:600;color:#334155;">原始响应文本预览：</div>
            <div style="margin-left:auto;display:flex;gap:5px;">
              <button data-act="upload-copy-resp-json" class="an-btn sm secondary">📋 复制响应 JSON</button>
              <button data-act="upload-copy-resp-raw" class="an-btn sm secondary">📋 复制原始文本</button>
            </div>
          </div>
          <div style="margin-top:3px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:#f8fafc;color:#475569;padding:6px 8px;border-radius:5px;max-height:180px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(respText || '(无响应体)')}</div>
        </div>
      </div>
    `;
  }

  // session 登录状态徽章渲染（更新 #an-session-status 文案/颜色）
  function renderSessionStatus() {
    const el = document.getElementById('an-session-status');
    if (!el) return;
    if (sessionState.loggingIn) {
      el.textContent = '登录中…';
      el.style.background = '#eff6ff'; el.style.color = '#1d4ed8'; el.style.borderColor = '#bfdbfe';
      return;
    }
    if (sessionState.token && sessionState.expiresAt > Date.now()) {
      const remain = Math.max(0, Math.round((sessionState.expiresAt - Date.now()) / 1000));
      const min = Math.floor(remain / 60), sec = remain % 60;
      const usable = remain > Math.round(SESSION_TOKEN_AHEAD_REFRESH_MS / 1000);
      el.textContent = `已登录 · 剩 ${min}m${sec}s${usable ? '' : '（即将过期）'}`;
      el.style.background = usable ? '#ecfdf5' : '#fffbeb';
      el.style.color = usable ? '#047857' : '#b45309';
      el.style.borderColor = usable ? '#a7f3d0' : '#fde68a';
      el.title = `token 字段=${sessionState.tokenField || '?'} · 长度=${sessionState.token.length} · 获取于 ${new Date(sessionState.obtainedAt).toLocaleTimeString()}`;
    } else if (sessionState.token) {
      el.textContent = '已过期（需重登）';
      el.style.background = '#fef2f2'; el.style.color = '#b91c1c'; el.style.borderColor = '#fecaca';
    } else {
      el.textContent = '未登录';
      el.style.background = '#fff'; el.style.color = '#64748b'; el.style.borderColor = '#e5e7eb';
    }
  }

  // 列表捕获区渲染
  function renderCapturedLists() {
    const el = document.getElementById('an-lists');
    if (!el) return;
    // 同步计数 tag
    try { const e = document.getElementById('an-list-count-tag'); if (e) e.textContent = String(capturedLists.length); } catch (_) {}
    try { const e = document.getElementById('an-list-count'); if (e) e.textContent = String(capturedLists.length); } catch (_) {}
    // 也顺手更新顶部 合并批量 按钮的计数（data-act=batch-all-ids 的按钮 innerHTML 含 N）
    try {
      const totalIds = capturedLists.reduce((s, x) => s + ((x && x.ids && x.ids.length) || 0), 0);
      document.querySelectorAll('[data-act="batch-all-ids"]').forEach(function (btn) {
        const before = btn.innerHTML;
        const after = before.replace(/（\d+）/g, `（${totalIds}）`);
        if (after !== before) btn.innerHTML = after;
      });
    } catch (_) {}
    if (!capturedLists.length) {
      el.innerHTML = `<div class="an-empty">请先在「到货通知列表」页面触发一次搜索（接口 queryArrivalNoticeNew.json），会自动捕获并解析到货单ID；或点击下方 🔍 自定义列表请求 直接填写参数。</div>`;
      return;
    }
    const html = capturedLists.map((it, i) => {
      const idStr = it.parsed
        ? (it.idCount
            ? `<span style="color:#059669;font-weight:600;">✅ 已解析 ${it.idCount} 个 ID${it.totalNum && it.totalNum !== it.idCount ? `（页面共 ${it.totalNum} 条，超出部分可能需翻页）` : ''}</span>`
            : `<span style="color:#dc2626;">⚠️ 未提取到 ID${it.parseError ? '：' + String(it.parseError).slice(0, 80) : ''}</span>`)
        : `<span style="color:#d97706;">⏳ 等待解析…</span>`;
      const idPreview = it.ids && it.ids.length
        ? `<div style="font-size:11px;color:#64748b;margin-top:3px;">ID 预览：${escapeHtml(it.ids.slice(0, 5).join('、'))}${it.ids.length > 5 ? ` … 共 ${it.ids.length} 个` : ''}</div>`
        : '';
      return `
        <div class="an-item" style="padding:8px 9px;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
            <div style="flex:1;min-width:0;">
              <div style="font-size:12px;color:#111827;">
                <span class="tag tag-po" style="background:#eef2ff;color:#4338ca;">LIST</span>
                <span class="tag tag-get" style="margin-left:4px;">${escapeHtml(it.method)}</span>
                ${it.batchRunAt ? `<span class="tag" style="background:#ecfdf5;color:#047857;margin-left:4px;">已批量</span>` : ''}
                <span style="margin-left:6px;color:#6b7280;font-size:11px;">${escapeHtml(it.time)} · ${escapeHtml(it.source || '')}</span>
              </div>
              <div style="margin-top:4px;">${idStr}</div>
              ${idPreview}
              <div style="margin-top:4px;font-size:11px;color:#64748b;word-break:break-all;">${escapeHtml(it.fullUrl.slice(0, 220))}${it.fullUrl.length > 220 ? '…' : ''}</div>
            </div>
          </div>
          <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:5px;">
            <button data-act="list-edit-idx=${i}" class="an-btn sm" title="编辑该列表请求的参数（日期/供应商/部门/商品编码等），改完后脚本重新主动 GET 该列表并解析 ID">✏️ 编辑参数</button>
            ${it.parsed && it.idCount > 0 ? `<button data-act="batch-start-idx=${i}" class="an-btn sm success" ${batchState.running ? 'disabled style="opacity:.55;cursor:not-allowed;"' : ''}>🚀 批量（${it.idCount}）</button>` : ''}
            ${it.parsed && it.ids.length > 0 ? `<button data-act="batch-copy-ids-idx=${i}" class="an-btn sm">📋 复制 ID</button>` : ''}
            <button data-act="batch-list-url=${i}" class="an-btn sm secondary">🔗 URL</button>
          </div>
        </div>
      `;
    }).join('');
    el.innerHTML = html;
  }

  // 列表参数编辑对话框（支持：编辑已有列表参数 / 新建空白列表请求）
  function openListParamDialog(seed) {
    // seed: null/undefined → 新建空白（从用户之前捕获的最近一条拿默认值，无则用系统默认）
    // seed: { fullUrl: '...' } → 从该 URL 解析参数填充
    // 常见已知参数名（用于分栏/分组提示）：
    const knownOrder = [
      '_input_charset', 'index', 'pageSize', 'fuzzyBizCode', 'supplier', 'deptCode',
      'bizOrderType', 'startDate', 'endDate', 'startArrivalDate', 'endArrivalDate',
      'itemCode', 'qcStatus', 'sourcePageIndex', 'statusList',
    ];
    let baseUrl = 'https://ums.hemaos.com/in/arrivalNoticeManager/queryArrivalNoticeNew.json';
    let params = [
      { k: '_input_charset', v: 'utf-8' },
      { k: 'index', v: '0' },
      { k: 'pageSize', v: '50' },
      { k: 'fuzzyBizCode', v: '' },
      { k: 'supplier', v: '' },
      { k: 'deptCode', v: '' },
      { k: 'bizOrderType', v: '' },
      { k: 'startDate', v: '' },
      { k: 'endDate', v: '' },
      { k: 'startArrivalDate', v: '' },
      { k: 'endArrivalDate', v: '' },
      { k: 'itemCode', v: '' },
      { k: 'qcStatus', v: '' },
      { k: 'sourcePageIndex', v: '1' },
      { k: 'statusList', v: '' },
    ];
    if (seed && seed.fullUrl) {
      const parsed = parseListUrl(seed.fullUrl);
      if (parsed && parsed.baseUrl) baseUrl = parsed.baseUrl;
      if (parsed && parsed.params && parsed.params.length) {
        // 按 URL 实际参数填充：先按 k 匹配默认 params，没匹配上的追加到末尾
        const byKey = {};
        parsed.params.forEach((p) => { byKey[p.k] = p.v; });
        const next = [];
        const used = new Set();
        knownOrder.forEach((k) => {
          if (k in byKey) { next.push({ k: k, v: byKey[k] }); used.add(k); }
          else next.push({ k: k, v: (params.find((x) => x.k === k) || {}).v || '' });
        });
        parsed.params.forEach((p) => { if (!used.has(p.k)) next.push({ k: p.k, v: p.v }); });
        params = next;
      }
    } else {
      // 新建空白：如果之前有捕获过列表，用最近那条的 baseUrl + 参数作为起始默认值（更贴近用户实际使用）
      const last = capturedLists[0];
      if (last && last.fullUrl) {
        const parsed = parseListUrl(last.fullUrl);
        if (parsed && parsed.baseUrl) baseUrl = parsed.baseUrl;
        if (parsed && parsed.params && parsed.params.length) {
          const byKey = {};
          parsed.params.forEach((p) => { byKey[p.k] = p.v; });
          const next = []; const used = new Set();
          knownOrder.forEach((k) => {
            if (k in byKey) { next.push({ k: k, v: byKey[k] }); used.add(k); }
            else next.push({ k: k, v: (params.find((x) => x.k === k) || {}).v || '' });
          });
          parsed.params.forEach((p) => { if (!used.has(p.k)) next.push({ k: p.k, v: p.v }); });
          params = next;
        }
      }
    }
    // 防止与现有 modal 重名
    if (document.getElementById('an-list-param-dialog-root')) {
      try { document.getElementById('an-list-param-dialog-root').remove(); } catch (_) {}
    }
    const root = document.createElement('div');
    root.id = 'an-list-param-dialog-root';
    root.setAttribute('style', 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:2147483646;display:flex;align-items:center;justify-content:center;padding:18px 14px;');
    const card = document.createElement('div');
    card.setAttribute('style', 'width:100%;max-width:760px;max-height:calc(100vh - 36px);display:flex;flex-direction:column;background:#fff;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 20px 45px -12px rgba(15,23,42,.45);overflow:hidden;');
    card.innerHTML = `
      <div style="display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid #e5e7eb;background:#f8fafc;">
        <b style="font-size:13px;color:#0f172a;">🔧 列表接口参数</b>
        <span style="font-size:11px;color:#64748b;">queryArrivalNoticeNew.json — 修改参数后脚本会主动 GET 并解析到货单 ID</span>
        <button id="an-list-dlg-close" class="an-btn sm secondary" style="margin-left:auto;padding:3px 8px;" title="关闭（Esc）">×</button>
      </div>
      <div id="an-list-dlg-body" style="padding:10px 14px;overflow:auto;"></div>
      <div style="padding:10px 14px;border-top:1px solid #e5e7eb;background:#f8fafc;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <span id="an-list-dlg-preview-label" style="font-size:11px;color:#64748b;min-width:0;"></span>
        <div style="flex:1;"></div>
        <button id="an-list-dlg-add-row" class="an-btn sm secondary" title="在末尾添加一个空白行（k=自定义参数名, v=自定义参数值）">＋ 添加参数行</button>
        <button id="an-list-dlg-copy" class="an-btn sm secondary" title="把当前生成的完整 URL 复制到剪贴板">📋 复制 URL</button>
        <button id="an-list-dlg-fetch" class="an-btn sm primary" title="使用当前参数主动发起一次 GET 请求，解析 ID 并加入列表捕获">🔍 解析列表</button>
        <button id="an-list-dlg-fetch-batch" class="an-btn sm success" title="解析列表后立即自动合并批量（等价于 解析列表 → 立即点该条目的 🚀批量）">🔍 解析 + 立即批量</button>
      </div>
    `;
    root.appendChild(card);
    document.body.appendChild(root);
    // ---- 渲染/绑定 ----
    const bodyEl = card.querySelector('#an-list-dlg-body');
    const previewLabel = card.querySelector('#an-list-dlg-preview-label');
    const close = () => { try { root.remove(); } catch (_) {} };
    card.querySelector('#an-list-dlg-close').addEventListener('click', close);
    root.addEventListener('click', (ev) => { if (ev.target === root) close(); });
    document.addEventListener('keydown', anListDlgEscHandler);
    function anListDlgEscHandler(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', anListDlgEscHandler); } }
    function renderRows() {
      // 行：[×] [k 输入] [v 输入]，每一行带 idx 索引
      const rowsHtml = [];
      params.forEach((p, idx) => {
        rowsHtml.push(`
          <div class="an-list-dlg-row" data-idx="${idx}" style="display:grid;grid-template-columns:28px 1fr 1.4fr;gap:6px;align-items:center;margin-bottom:5px;">
            <button data-an-del="${idx}" style="height:30px;border:1px solid #fecaca;background:#fff;color:#b91c1c;border-radius:6px;cursor:pointer;font-size:12px;padding:0;" title="删除该行">×</button>
            <input data-an-k="${idx}" type="text" class="an-input" value="${escapeHtml(String(p.k || ''))}" placeholder="参数名（如 startArrivalDate）" style="height:30px;" />
            <input data-an-v="${idx}" type="text" class="an-input" value="${escapeHtml(String(p.v == null ? '' : p.v))}" placeholder="参数值（如 2026-8-10）" style="height:30px;" />
          </div>
        `);
      });
      bodyEl.innerHTML = `
        <div style="margin-bottom:8px;">
          <div style="font-size:11px;color:#64748b;margin-bottom:3px;">基础请求 URL（需带协议和域名；大多数情况下无需更改）：</div>
          <input id="an-list-dlg-base" type="text" class="an-input" value="${escapeHtml(baseUrl)}" style="width:100%;box-sizing:border-box;height:30px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;" />
        </div>
        <div style="font-size:11px;color:#64748b;margin-bottom:4px;">查询参数（k=参数名，v=参数值。空值也会被拼到 URL 里发送）：</div>
        ${rowsHtml.join('')}
      `;
      // 事件绑定（事件委托）
      bodyEl.addEventListener('input', () => { sync(); updatePreview(); });
      bodyEl.addEventListener('click', (ev) => {
        const delBtn = ev.target.closest('button[data-an-del]');
        if (delBtn) {
          const idx = Number(delBtn.getAttribute('data-an-del'));
          if (!Number.isNaN(idx) && params[idx]) {
            params.splice(idx, 1);
            renderRows(); updatePreview();
          }
        }
      });
      const baseEl = document.getElementById('an-list-dlg-base');
      if (baseEl) baseEl.addEventListener('input', () => { baseUrl = String(baseEl.value || ''); updatePreview(); });
      sync(); updatePreview();
    }
    function sync() {
      // 从当前 DOM input 同步到 params 数组
      const rows = bodyEl.querySelectorAll('.an-list-dlg-row');
      const next = [];
      rows.forEach((r) => {
        const idx = Number(r.getAttribute('data-idx'));
        if (Number.isNaN(idx)) return;
        const kEl = r.querySelector(`input[data-an-k="${idx}"]`);
        const vEl = r.querySelector(`input[data-an-v="${idx}"]`);
        const k = kEl ? String(kEl.value || '').trim() : '';
        const v = vEl ? String(vEl.value == null ? '' : vEl.value) : '';
        next.push({ k: k, v: v });
      });
      params = next;
    }
    function buildCurrentUrl() {
      sync();
      return serializeListUrl(baseUrl, params);
    }
    function updatePreview() {
      const url = buildCurrentUrl();
      if (previewLabel) {
        const ps = (params || []).filter((x) => x && x.k).length;
        previewEl_previewLabel_innerText(previewLabel, `参数行 ${params.length}（有效 k：${ps}）· URL ${url.length} 字 · ${url.length > 180 ? url.slice(0, 180) + '…' : url}`);
      }
    }
    function previewEl_previewLabel_innerText(el, txt) { try { el.textContent = txt; } catch (_) {} }
    card.querySelector('#an-list-dlg-add-row').addEventListener('click', () => {
      sync();
      params.push({ k: '', v: '' });
      renderRows(); updatePreview();
      // 滚动到最底部，聚焦新行的 k 输入
      try {
        const lastRow = bodyEl.querySelector('.an-list-dlg-row:last-child');
        if (lastRow) { lastRow.scrollIntoView({ behavior: 'smooth', block: 'center' }); const inp = lastRow.querySelector('input[data-an-k]'); if (inp) inp.focus(); }
      } catch (_) {}
    });
    card.querySelector('#an-list-dlg-copy').addEventListener('click', () => {
      const url = buildCurrentUrl();
      try { GM_setClipboard(url, 'text'); flashBtn(card.querySelector('#an-list-dlg-copy'), '✓ 已复制 URL'); }
      catch (_) { try { navigator.clipboard && navigator.clipboard.writeText(url); flashBtn(card.querySelector('#an-list-dlg-copy'), '✓ 已复制'); } catch (e) { alert('复制失败：' + String(e && e.message ? e.message : e)); } }
    });
    function runFetch(thenBatch) {
      sync();
      const url = buildCurrentUrl();
      if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) { alert('基础请求 URL 无效（需以 http:// 或 https:// 开头）：\n' + baseUrl); return; }
      if (batchState.running) { alert('已有批量任务运行中，请先取消或等待完成'); return; }
      // 先关对话框，避免遮罩层挡住进度展示
      close();
      customFetchList(url).then((r) => {
        debugLog(`[列表·参数对话框] 完成 thenBatch=${!!thenBatch} | ok=${!!(r && r.ok)} | ids=${(r && r.ids && r.ids.length) || 0}`, 'INFO');
        fireNotification({ title: 'Hema 商品信息捕获器 - 列表解析', text: (r && r.ok ? '✅ 解析成功：' + ((r.ids && r.ids.length) || 0) + ' 个 ID' : '❌ 失败：' + String((r && r.error) || '未知错误').slice(0, 80)), timeout: 3000 });
        if (thenBatch && r && r.ok && r.entry && r.ids && r.ids.length) {
          runBatchDetailFetch({ ids: r.ids.slice(), pageSize: BATCH_PAGE_SIZE, fromList: r.entry });
        }
      });
    }
    card.querySelector('#an-list-dlg-fetch').addEventListener('click', () => runFetch(false));
    card.querySelector('#an-list-dlg-fetch-batch').addEventListener('click', () => runFetch(true));
    renderRows();
  }

  // ========== UI 面板 ==========
  function ensurePanel() {
    // 多维度检查是否已有面板（防止重复注入导致两个界面）
    // 1) 按 id
    if (document.getElementById('arrival-notice-capture-panel')) return;
    // 2) 按根节点属性（id 被篡改的情况下兜底）
    const PANEL_MARK_ATTR = 'data-arrival-notice-capture';
    try {
      const existing = document.querySelector('div[' + PANEL_MARK_ATTR + '="1"]');
      if (existing) return;
    } catch (_) {}
    // 3) 扫 documentElement / body / shadow DOM 外层是否已有 title="Hema 商品信息捕获器" 的 header
    try {
      const heads = document.querySelectorAll('header');
      for (let i = 0; i < heads.length; i++) {
        const txt = (heads[i].textContent || '').replace(/\s+/g, '');
        if (txt.indexOf('Hema商品信息捕获器') === 0) return;
      }
    } catch (_) {}

    const panel = document.createElement('div');
    panel.id = 'arrival-notice-capture-panel';
    panel.setAttribute(PANEL_MARK_ATTR, '1'); // 标记属性，防止按 id 检查失效
    panel.innerHTML = `
      <header>
        <div class="an-title">
          <span class="an-dot" id="an-dot" title="空闲"></span>
          <strong>Hema 商品信息捕获器</strong>
          <span class="an-mini-stats" id="an-mini-stats" title="详情 / 列表 / 精简">0/0/0</span>
        </div>
        <span class="an-actions">
          <button data-act="self-test" title="🧪 自检（构造假请求验证拦截 + 解析）">🧪</button>
          <button data-act="copy-simp" title="📋 复制精简 JSON">📋</button>
          <button data-act="min" title="折叠/展开（快捷键 H）">▾</button>
          <button data-act="close" title="关闭">×</button>
        </span>
      </header>
      <div class="an-body">
        <div class="an-stats">
          <span title="详情请求数">详情 <b id="an-count">0</b></span>
          <span title="列表捕获数">列表 <b id="an-list-count">0</b></span>
          <span title="精简条目数">精简 <b id="an-simp-count-mini">0</b></span>
          <span class="an-hint" title="详情接口 queryArrivalNoticeDetailNew.json
列表接口 queryArrivalNoticeNew.json">ℹ️</span>
        </div>
        <div id="an-batch-progress"></div>

        <details class="an-block" data-block="lists" open>
          <summary><span class="an-ico">📋</span>列表接口捕获<span class="an-count-tag" id="an-list-count-tag">0</span></summary>
          <div class="an-block-body">
            <div class="an-list" id="an-lists">
              <div class="an-empty">请先在「到货通知列表」页面触发一次搜索（接口 queryArrivalNoticeNew.json），会自动捕获并解析到货单ID…</div>
            </div>
            <div class="an-actions-row">
              <button data-act="list-edit-dialog-new" class="an-btn sm primary" title="弹出对话框，填写列表接口参数（日期/供应商/部门/商品编码等），脚本主动 GET 列表并解析 ID">🔍 自定义列表请求</button>
              <button data-act="batch-all-ids" class="an-btn sm success" title="合并所有列表里的 ID 并去重，批量获取详情">🚀 合并批量</button>
              <button data-act="batch-clear-lists" class="an-btn sm danger">🗑 清空列表</button>
            </div>
          </div>
        </details>

        <details class="an-block" data-block="simp" open>
          <summary><span class="an-ico">📦</span>精简结果<span class="an-count-tag" id="an-simp-count-tag">0</span></summary>
          <div class="an-block-body">
            <details class="an-sub-block">
              <summary class="an-sub-summary">字段映射（默认 barcode=barcode,code=itemCode,name=itemName,deptName=deptName）</summary>
              <div class="an-mapping-row">
                <input type="text" id="an-mapping-input" class="an-input"
                  value="${escapeHtml(fieldMapping)}"
                  placeholder="barcode=barcode,code=itemCode,name=itemName,deptName=deptName" />
                <button data-act="apply-mapping" class="an-btn sm" title="改完映射后点击，会清空现有精简条目，重新使用下一次响应解析">应用</button>
              </div>
            </details>
            <div class="an-simp-preview" id="an-simp-preview">
              <div class="an-empty">暂无精简结果。请触发到货通知详情请求，或点顶部 🧪 自检。</div>
            </div>
            <!-- 上传功能：管理口令 + 可选手动Token + URL + 上传按钮 + 状态 -->
            <div id="an-upload" style="margin-top:10px;padding:8px 10px;border:1px dashed #cbd5e1;border-radius:7px;background:#fafafa;">
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap;">🔑 管理口令：</span>
                <input type="password" id="an-admin-password" class="an-input" style="flex:1 1 140px;min-width:120px;"
                  placeholder="登录用口令（默认 030209）" />
                <button data-act="admin-relogin" class="an-btn sm" title="用此口令立即登录 api.yjmc.xyz 换取 session token 并缓存" id="an-admin-relogin-btn">🔄 登录</button>
                <span id="an-session-status" style="font-size:10.5px;color:#64748b;padding:1px 6px;border:1px solid #e5e7eb;border-radius:999px;background:#fff;">未登录</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;">
                <span style="font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap;">🔐 X-Admin-Token：</span>
                <input type="password" id="an-upload-token" class="an-input" style="flex:1 1 180px;min-width:160px;"
                  placeholder="留空=用管理口令自动登录获取；填入=手动指定 token（优先）" />
                <span style="font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap;">📡 接口 URL：</span>
                <input type="text" id="an-upload-url" class="an-input" style="flex:2 1 240px;min-width:200px;"
                  value="${escapeHtml(UPLOAD_URL_DEFAULT)}"
                  placeholder="https://api.yjmc.xyz/api/products/import" />
              </div>
              <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;">
                <span style="font-size:11px;font-weight:600;color:#1e293b;white-space:nowrap;">📦 导入模式：</span>
                <select id="an-upload-mode" class="an-input" style="flex:0 0 auto;min-width:140px;" title="full=全量导入（覆盖商品库）；incremental=增量导入（追加，不清空已有）">
                  <option value="incremental">增量 incremental（追加）</option>
                  <option value="full">全量 full（覆盖）</option>
                </select>
                <button data-act="upload-submit" class="an-btn sm success" title="将当前精简结果（barcode/code/name）POST 上传到商品库导入接口" id="an-upload-submit-btn">🚀 上传到商品库</button>
                <button data-act="upload-dry-run" class="an-btn sm secondary" title="🧪 自检上传链路（dry-run）：不发真实请求，仅展示将使用的 token 来源/headers/body" id="an-upload-dry-btn">🧪 自检上传</button>
                <button data-act="upload-copy-payload" class="an-btn sm secondary" title="先预览要发送的 body，确认没问题再上传">👁 预览上传 body</button>
              </div>
              <div id="an-upload-info" style="margin-top:8px;display:none;"></div>
            </div>
            <div class="an-actions-row">
              <button data-act="copy-simp" class="an-btn sm success">📋 复制 JSON</button>
              <button data-act="download-simp" class="an-btn sm success">⬇ JSON</button>
              <button data-act="download-simp-csv" class="an-btn sm secondary">⬇ CSV</button>
              <button data-act="clear-simp" class="an-btn sm danger">🗑 清空</button>
            </div>
          </div>
        </details>

        <details class="an-block" data-block="raw">
          <summary><span class="an-ico">📨</span>原始请求捕获<span class="an-count-tag" id="an-raw-count-tag">0</span></summary>
          <div class="an-block-body">
            <div class="an-list" id="an-list">
              <div class="an-empty">暂无捕获数据，请在页面中触发到货通知详情请求…</div>
            </div>
            <div class="an-actions-row">
              <button data-act="self-test-run" class="an-btn sm">🧪 自检</button>
              <button data-act="copy-ids" class="an-btn sm secondary">📋 复制 ID</button>
              <button data-act="export" class="an-btn sm secondary">⬇ 导出请求</button>
              <button data-act="clear-all" class="an-btn sm danger">🗑 一键清空</button>
            </div>
          </div>
        </details>

        <details class="an-block" data-block="log">
          <summary><span class="an-ico">📜</span>调试日志<span class="an-count-tag" id="an-log-count-tag">0</span></summary>
          <div class="an-block-body">
            <div class="an-log" id="an-log">等待开始…打开此区域可查看每层拦截的安装与命中情况。</div>
          </div>
        </details>

        <div class="an-help" title="键盘快捷键：
H = 折叠/展开面板
L = 切换调试日志
C = 复制精简 JSON
E = 下载精简 JSON
T = 自检
拖拽顶部标题栏可移动面板">⌨️ H/L/C/E/T 快捷键 · 拖拽标题移动</div>
      </div>
    `;
    document.documentElement.appendChild(panel);
    // 事件绑定单例锁：同一 panel DOM 绝不重复绑监听（避免点一次触发多次）
    if (panel && !panel.getAttribute('data-an-bound')) {
      bindPanelEvents(panel);
      panel.setAttribute('data-an-bound', '1');
    }
    makeDraggable(panel, panel.querySelector('header'));
    // 记忆折叠状态（用 localStorage）
    try {
      const saved = GM_getValue('an_collapsed_blocks', null);
      if (saved && typeof saved === 'object') {
        Object.keys(saved).forEach((k) => {
          const d = panel.querySelector('details[data-block="' + k + '"]');
          if (d) d.open = !!saved[k];
        });
      }
      // 监听折叠变化
      panel.querySelectorAll('details[data-block]').forEach((d) => {
        d.addEventListener('toggle', () => {
          const obj = {};
          panel.querySelectorAll('details[data-block]').forEach((x) => {
            obj[x.getAttribute('data-block')] = !!x.open;
          });
          try { GM_setValue('an_collapsed_blocks', obj); } catch (_) {}
        });
      });
    } catch (_) {}
    // 记忆位置 + mini 模式
    try {
      const pos = GM_getValue('an_panel_pos', null);
      if (pos && typeof pos === 'object' && pos.left != null && pos.top != null) {
        const maxLeft = Math.max(0, window.innerWidth - panel.offsetWidth);
        const maxTop = Math.max(0, window.innerHeight - 48);
        const left = Math.min(Math.max(0, Number(pos.left) || 0), maxLeft);
        const top = Math.min(Math.max(0, Number(pos.top) || 0), maxTop);
        panel.style.left = left + 'px'; panel.style.top = top + 'px';
        panel.style.right = 'auto';
      }
      if (GM_getValue('an_panel_min', false)) {
        const b = panel.querySelector('.an-body'); if (b) b.style.display = 'none';
        panel.classList.add('an-min');
      }
    } catch (_) {}
  }

  // 导出精简 JSON，只保留用户可见的字段（去除内部 _ 开头的元字段）
  function getSimplifiedForExport() {
    const out = [];
    simplifiedItems.forEach((row) => {
      const o = {};
      Object.keys(row).forEach((k) => {
        if (k && k[0] !== '_') o[k] = row[k];
      });
      if (Object.keys(o).length) out.push(o);
    });
    return out;
  }

  function toCsv(rows) {
    if (!rows || !rows.length) return '';
    const keys = Object.keys(rows[0]);
    const esc = (v) => {
      const s = String(v == null ? '' : v);
      if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
      return s;
    };
    return [keys.join(',')].concat(rows.map((r) => keys.map((k) => esc(r[k])).join(','))).join('\r\n');
  }

  function triggerDownload(text, filename, mime) {
    const blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 600);
  }

  function bindPanelEvents(panel) {
    const body = panel.querySelector('.an-body');
    // 折叠/展开（mini 模式）
    const toggleMin = (doSave) => {
      if (!body) return;
      const collapsed = body.style.display === 'none';
      body.style.display = collapsed ? '' : 'none';
      panel.classList.toggle('an-min', !collapsed);
      const btn = panel.querySelector('[data-act="min"]');
      if (btn) btn.textContent = collapsed ? '▾' : '▸';
      if (doSave !== false) { try { GM_setValue('an_panel_min', !collapsed); } catch (_) {} }
    };
    panel.querySelector('[data-act="min"]').addEventListener('click', () => toggleMin(true));
    // 初始化 mini 按钮图标
    try { if (GM_getValue('an_panel_min', false)) { const b = panel.querySelector('[data-act="min"]'); if (b) b.textContent = '▸'; } } catch (_) {}

    panel.querySelector('[data-act="close"]').addEventListener('click', () => {
      if (confirm('关闭捕获面板？刷新页面可重新打开。')) panel.remove();
    });
    panel.querySelectorAll('[data-act="self-test"], [data-act="self-test-run"]').forEach((b) => {
      b.addEventListener('click', () => runSelfTest());
    });
    // L 快捷键：切换调试日志区块
    panel.querySelector('[data-act="copy-simp"]').addEventListener('click', () => {
      const data = getSimplifiedForExport();
      if (!data.length) { flashBtn(panel.querySelector('[data-act="copy-simp"]'), '⚠️ 无数据'); return; }
      const text = JSON.stringify(data, null, 2);
      GM_setClipboard(text, 'text');
      flashBtn(panel.querySelector('[data-act="copy-simp"]'), `✓ ${data.length}`);
    });

    // ===== 精简结果相关 =====
    panel.querySelector('[data-act="apply-mapping"]').addEventListener('click', () => {
      const input = panel.querySelector('#an-mapping-input');
      if (!input) return;
      const raw = input.value.trim();
      const parsed = parseFieldMapping(raw);
      if (!parsed || !parsed.length) {
        alert('映射格式不正确，示例：barcode=barcode,code=itemCode,name=itemName');
        return;
      }
      fieldMapping = raw;
      clearSimplified();
      debugLog(`字段映射已应用（共 ${parsed.length} 个字段）：${parsed.map(x=>x.out+'='+x.src).join(', ')}。下一次响应解析将使用新映射。`, 'INFO');
      scheduleRender();
    });

    panel.querySelector('[data-act="download-simp"]').addEventListener('click', () => {
      const data = getSimplifiedForExport();
      if (!data.length) { alert('暂无精简数据'); return; }
      triggerDownload(JSON.stringify(data, null, 2), `Hema商品信息_simplified_${new Date().toISOString().slice(0,10)}.json`, 'application/json;charset=utf-8');
    });

    panel.querySelector('[data-act="download-simp-csv"]').addEventListener('click', () => {
      const data = getSimplifiedForExport();
      if (!data.length) { alert('暂无精简数据'); return; }
      triggerDownload('\uFEFF' + toCsv(data), `Hema商品信息_simplified_${new Date().toISOString().slice(0,10)}.csv`, 'text/csv;charset=utf-8');
    });

    panel.querySelector('[data-act="clear-simp"]').addEventListener('click', () => {
      if (!simplifiedItems.length) return;
      if (confirm('确定清空所有精简结果？')) {
        clearSimplified();
        debugLog('已清空精简结果。', 'INFO');
        scheduleRender();
      }
    });

    // ===== 上传功能：URL/Token/管理口令/导入模式 记忆 + 预览 body + 提交 + 复制响应 + 重新登录 =====
    (function bindUpload() {
      const urlInput = panel.querySelector('#an-upload-url');
      const tokenInput = panel.querySelector('#an-upload-token');
      const pwInput = panel.querySelector('#an-admin-password');
      const modeInput = panel.querySelector('#an-upload-mode');
      // 首次绑定：从 GM_getValue 回填
      try { if (urlInput && !urlInput.value) urlInput.value = String(GM_getValue('an_upload_url', '') || UPLOAD_URL_DEFAULT); } catch (_) {}
      try { if (tokenInput && !tokenInput.value) tokenInput.value = String(GM_getValue('an_upload_token', '') || ''); } catch (_) {}
      try { if (pwInput && !pwInput.value) pwInput.value = String(GM_getValue('an_admin_password', '') || ADMIN_PASSWORD_DEFAULT); } catch (_) {}
      try { if (modeInput) { const m = String(GM_getValue('an_upload_mode', '') || UPLOAD_MODE_DEFAULT); modeInput.value = (m === 'full' || m === 'incremental') ? m : UPLOAD_MODE_DEFAULT; } } catch (_) {}
      const saveNow = () => {
        try { if (urlInput) GM_setValue('an_upload_url', urlInput.value || ''); } catch (_) {}
        try { if (tokenInput) GM_setValue('an_upload_token', tokenInput.value || ''); } catch (_) {}
        try { if (pwInput) GM_setValue('an_admin_password', pwInput.value || ''); } catch (_) {}
        try { if (modeInput) GM_setValue('an_upload_mode', modeInput.value || ''); } catch (_) {}
      };
      if (urlInput) { urlInput.addEventListener('change', saveNow); urlInput.addEventListener('input', saveNow); }
      if (tokenInput) { tokenInput.addEventListener('change', saveNow); tokenInput.addEventListener('input', saveNow); }
      if (pwInput) { pwInput.addEventListener('change', saveNow); pwInput.addEventListener('input', saveNow); }
      if (modeInput) { modeInput.addEventListener('change', saveNow); }
    })();

    // 委托点击（upload-submit / upload-copy-payload / upload-copy-resp-json / upload-copy-resp-raw）
    panel.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act') || '';
      const urlInput = document.getElementById('an-upload-url');
      const tokenInput = document.getElementById('an-upload-token');
      const pwInput = document.getElementById('an-admin-password');
      const modeInput = document.getElementById('an-upload-mode');
      const curUrl = urlInput ? String(urlInput.value || '').trim() : UPLOAD_URL_DEFAULT;
      const curToken = tokenInput ? String(tokenInput.value || '').trim() : '';
      const curPw = pwInput ? String(pwInput.value || '').trim() : '';
      const curMode = modeInput ? String(modeInput.value || '').trim() : UPLOAD_MODE_DEFAULT;

      // 重新登录（用管理口令立即换取 session token 并缓存）
      if (act === 'admin-relogin') {
        if (sessionState.loggingIn) { flashBtn(btn, '⏳ 登录中'); return; }
        const pw = curPw || ADMIN_PASSWORD_DEFAULT;
        debugLog(`[登录🖱点击] 用户手动点「🔄 登录」| pwLen=${pw.length}`, 'INFO');
        flashBtn(btn, '⏳ 登录中');
        clearSessionCache();
        loginAdmin(pw).then((r) => {
          if (r.ok) flashBtn(btn, '✓ 已登录');
          else flashBtn(btn, '❌ 失败');
          scheduleRender();
        });
        return;
      }

      if (act === 'upload-copy-payload') {
        const items = getSimplifiedForExport();
        if (!items.length) { flashBtn(btn, '⚠️ 无数据'); return; }
        const bodyRows = items.map((row) => {
          const out = {};
          Object.keys(UPLOAD_FIELD_MAP).forEach((outKey) => {
            const inKey = UPLOAD_FIELD_MAP[outKey] || outKey;
            out[outKey] = row[inKey] != null ? row[inKey] : (row[outKey] != null ? row[outKey] : '');
          });
          return out;
        });
        const text = JSON.stringify({ data: bodyRows, mode: curMode }, null, 2);
        GM_setClipboard(text, 'text');
        flashBtn(btn, `✓ ${bodyRows.length}`);
        // 同时把预览放到 an-upload-info 里（方便直接对照）
        const info = document.getElementById('an-upload-info');
        if (info) {
          info.style.display = '';
          info.innerHTML = `
            <div style="padding:8px 10px;border:1px solid #e5e7eb;border-radius:7px;background:#f8fafc;">
              <div style="display:flex;align-items:center;gap:8px;">
                <b style="color:#1e40af;">👁 即将发送的 body 预览（{ data: [...], mode: "${escapeHtml(curMode)}" }，${bodyRows.length} 条）</b>
                <span style="margin-left:auto;color:#64748b;font-size:11px;">POST ${escapeHtml(curUrl || UPLOAD_URL_DEFAULT)}${curToken ? ' · 带 X-Admin-Token' : ' · 无 X-Admin-Token（将自动登录）'}</span>
              </div>
              <div style="margin-top:6px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;background:#0f172a;color:#cbd5e1;padding:6px 8px;border-radius:5px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-all;">${escapeHtml(text)}</div>
            </div>
          `;
        }
        return;
      }

      if (act === 'upload-copy-resp-json') {
        const r = uploadState.lastResult;
        if (!r) { flashBtn(btn, '⚠️ 无结果'); return; }
        const s = r.data == null ? '' : JSON.stringify(r.data, null, 2);
        if (!s) { flashBtn(btn, '⚠️ 非 JSON'); return; }
        GM_setClipboard(s, 'text'); flashBtn(btn, '✓ JSON');
        return;
      }

      if (act === 'upload-copy-resp-raw') {
        const r = uploadState.lastResult;
        if (!r || !r.rawText) { flashBtn(btn, '⚠️ 无响应'); return; }
        GM_setClipboard(r.rawText, 'text'); flashBtn(btn, `✓ ${r.rawText.length}字符`);
        return;
      }

      if (act === 'upload-submit' || act === 'upload-dry-run') {
        if (uploadState.running && act === 'upload-submit') { flashBtn(btn, '⏳ 上传中'); return; }
        const items = getSimplifiedForExport();
        if (!items.length) { flashBtn(btn, '⚠️ 无精简数据'); return; }
        if (!curUrl) { alert('请填写上传接口 URL'); return; }
        // 关键：点击后立即写入 debugLog（验证事件是否被监听到）
        debugLog(`[上传🖱点击] act=${act} | items=${items.length} | urlLen=${curUrl.length} | tokenLen=${curToken.length} (${curToken ? curToken.slice(0,4)+'***'+curToken.slice(-2) : '(空)'})`, 'INFO');
        // 立即在 info 里写占位（让用户知道按钮已生效，无需等 Network）
        const info = document.getElementById('an-upload-info');
        if (info) {
          info.style.display = '';
          info.innerHTML = `
            <div style="padding:6px 8px;border:1px solid #bae6fd;border-radius:6px;background:#f0f9ff;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#0ea5e9;animation:an-pulse 1s infinite;"></span>
                <b style="color:#0369a1;">${act === 'upload-dry-run' ? '🧪 DRY RUN：解析通道 & body 中…' : '🚀 准备上传，进入通道中…'}</b>
                <span style="margin-left:auto;color:#64748b;font-size:11px;">发送条目 ${items.length}</span>
              </div>
            </div>
            <style>@keyframes an-pulse{0%{opacity:.3}50%{opacity:1}100%{opacity:.3}}</style>
          `;
        }
        uploadProducts({ url: curUrl, token: curToken, adminPassword: curPw, mode: curMode, items: items, dryRun: act === 'upload-dry-run' }).then((r) => {
          if (r && !r.ok && !act.endsWith('dry-run')) flashBtn(btn, '❌ 失败');
          scheduleRender();
        });
        return;
      }
    });

    // ===== 捕获记录相关 =====
    panel.querySelector('[data-act="clear-all"]').addEventListener('click', () => {
      if (!capturedData.length && !debugLogs.length && !simplifiedItems.length && !capturedLists.length) return;
      if (confirm('确定清空所有捕获记录 + 列表捕获 + 精简结果 + 日志？')) {
        capturedData.length = 0;
        capturedKeys.clear();
        capturedLists.length = 0;
        capturedListKeys.clear();
        clearSimplified();
        debugLogs.length = 0;
        debugLog('已一键清空所有数据。', 'INFO');
        scheduleRender();
      }
    });

    panel.querySelector('[data-act="export"]').addEventListener('click', () => {
      if (capturedData.length === 0) { alert('暂无请求数据'); return; }
      triggerDownload(JSON.stringify(capturedData, null, 2), `Hema商品信息_requests_${new Date().toISOString().slice(0,10)}.json`, 'application/json;charset=utf-8');
    });

    panel.querySelector('[data-act="copy-ids"]').addEventListener('click', () => {
      const ids = capturedData.map((x) => x.id).filter(Boolean);
      if (!ids.length) { alert('没有可复制的 ID'); return; }
      GM_setClipboard(ids.join('\n'), 'text');
      flashBtn(panel.querySelector('[data-act="copy-ids"]'), `✓ ${ids.length}`);
    });

    // ===== 批量 / 列表捕获相关 =====
    panel.addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-act') || '';

      if (act === 'batch-cancel') {
        cancelBatch();
        scheduleRender();
        return;
      }
      if (act === 'list-edit-dialog-new') {
        openListParamDialog(null);
        return;
      }
      if (act === 'batch-clear-lists') {
        if (!capturedLists.length) return;
        if (confirm('确定清空所有列表捕获记录？（不会清空已经解析好的精简结果）')) {
          capturedLists.length = 0;
          capturedListKeys.clear();
          debugLog('已清空列表捕获记录。', 'INFO');
          scheduleRender();
        }
        return;
      }
      if (act === 'batch-all-ids') {
        const allIds = [];
        const seen = new Set();
        capturedLists.forEach((l) => {
          if (l && l.ids && l.ids.length) {
            l.ids.forEach((id) => {
              if (!seen.has(id)) { seen.add(id); allIds.push(id); }
            });
          }
        });
        if (!allIds.length) { alert('所有列表捕获中暂无可用 ID，请先在列表页触发搜索并等待解析完成'); return; }
        if (batchState.running) { alert('已有批量任务运行中，请先取消或等待完成'); return; }
        debugLog(`[批量] 用户手动点击「合并所有列表 ID」→ 共 ${allIds.length} 个去重 ID`, 'INFO');
        runBatchDetailFetch({ ids: allIds, pageSize: BATCH_PAGE_SIZE, fromList: capturedLists[0] || null });
        return;
      }

      // 基于 capturedLists 索引的按钮
      let m = act.match(/^batch-start-idx=(\d+)$/);
      if (m) {
        const idx = Number(m[1]);
        const it = capturedLists[idx];
        if (!it || !it.ids || !it.ids.length) { alert('该列表暂无可批量的 ID，请等待解析完成'); return; }
        if (batchState.running) { alert('已有批量任务运行中，请先取消或等待完成'); return; }
        debugLog(`[批量] 用户点击「列表 #${idx} 批量」→ ${it.ids.length} 个 ID`, 'INFO');
        runBatchDetailFetch({ ids: it.ids.slice(), pageSize: BATCH_PAGE_SIZE, fromList: it });
        return;
      }
      m = act.match(/^batch-copy-ids-idx=(\d+)$/);
      if (m) {
        const idx = Number(m[1]);
        const it = capturedLists[idx];
        if (!it || !it.ids || !it.ids.length) { alert('该列表暂无可复制的 ID'); return; }
        GM_setClipboard(it.ids.join('\n'), 'text');
        flashBtn(btn, `✓ ${it.ids.length}`);
        return;
      }
      m = act.match(/^batch-list-url=(\d+)$/);
      if (m) {
        const idx = Number(m[1]);
        const it = capturedLists[idx];
        if (!it || !it.fullUrl) return;
        GM_setClipboard(it.fullUrl, 'text');
        flashBtn(btn, '✓ URL');
        return;
      }
      m = act.match(/^list-edit-idx=(\d+)$/);
      if (m) {
        const idx = Number(m[1]);
        const it = capturedLists[idx];
        if (!it) return;
        openListParamDialog({ fullUrl: it.fullUrl });
        return;
      }
    });

    // ===== 列表内按钮事件委托（原始请求捕获区每行的复制按钮） =====
    panel.querySelector('#an-list').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button[data-row]');
      if (!btn) return;
      const idx = Number(btn.dataset.row);
      const act = btn.dataset.act;
      const item = capturedData[idx];
      if (!item) return;
      if (act === 'copy-id' && item.id) {
        GM_setClipboard(item.id, 'text'); flashBtn(btn, '✓ ID');
      } else if (act === 'copy-url') {
        GM_setClipboard(item.fullUrl, 'text'); flashBtn(btn, '✓ URL');
      } else if (act === 'copy-json') {
        GM_setClipboard(JSON.stringify(item, null, 2), 'text'); flashBtn(btn, '✓ JSON');
      } else if (act === 'open-url') {
        window.open(item.fullUrl, '_blank', 'noopener');
      }
    });

    // ===== 键盘快捷键（避免在输入框内触发） =====
    document.addEventListener('keydown', (ev) => {
      try {
        if (!panel || !panel.isConnected) return;
        const t = ev.target;
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
        if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
        const k = String(ev.key || '').toLowerCase();
        if (k === 'h') { ev.preventDefault(); toggleMin(true); }
        else if (k === 'l') { ev.preventDefault(); const d = panel.querySelector('details[data-block="log"]'); if (d) d.open = !d.open; }
        else if (k === 'c') { ev.preventDefault(); panel.querySelector('[data-act="copy-simp"]') && panel.querySelector('[data-act="copy-simp"]').click(); }
        else if (k === 'e') { ev.preventDefault(); panel.querySelector('[data-act="download-simp"]') && panel.querySelector('[data-act="download-simp"]').click(); }
        else if (k === 't') { ev.preventDefault(); runSelfTest(); }
      } catch (_) {}
    });
  }

  // 按钮短暂闪烁反馈（如「✓ 已复制」）
  function flashBtn(btn, text) {
    if (!btn) return;
    const orig = btn.textContent;
    const origBg = btn.style.background;
    btn.textContent = text;
    btn.style.background = '#0f766e';
    setTimeout(() => { try { btn.textContent = orig; btn.style.background = origBg; } catch (_) {} }, 1200);
  }

  function makeDraggable(el, handle) {
    let sx, sy, dx, dy, dragging = false;
    handle.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) return;
      dragging = true;
      sx = e.clientX; sy = e.clientY;
      const r = el.getBoundingClientRect();
      dx = r.left; dy = r.top;
      el.style.transition = 'none';
    });
    document.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      el.style.left = (dx + e.clientX - sx) + 'px';
      el.style.top = (dy + e.clientY - sy) + 'px';
      el.style.right = 'auto';
    });
    document.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      // 拖动结束保存位置（localStorage）
      try {
        const r = el.getBoundingClientRect();
        GM_setValue('an_panel_pos', { left: Math.max(0, Math.round(r.left)), top: Math.max(0, Math.round(r.top)) });
      } catch (_) {}
    });
  }

  function sourceTagColor(src) {
    const map = {
      'XHR':         ['#2563eb', '#dbeafe', '#1e40af'],
      'FETCH':       ['#16a34a', '#dcfce7', '#166534'],
      'PO':          ['#9333ea', '#f3e8ff', '#6b21a8'],
      'PO-EXISTING': ['#7c3aed', '#ede9fe', '#6b21a8'],
      'NETWORK':     ['#6b7280', '#f3f4f6', '#1f2937'],
    };
    const c = map[src] || map['NETWORK'];
    return `<span class="an-tag source" style="background:${c[1]};color:${c[2]};border:1px solid ${c[0]}30;">${escapeHtml(src)}</span>`;
  }

  function levelTagColor(level) {
    const map = {
      'HIT':   'background:#065f46;color:#ecfdf5;',
      'SKIP':  'background:#6b7280;color:#f3f4f6;',
      'INIT':  'background:#1d4ed8;color:#eff6ff;',
      'TEST':  'background:#c2410c;color:#fff7ed;',
      'ERROR': 'background:#b91c1c;color:#fef2f2;',
      'WARN':  'background:#a16207;color:#fefce8;',
      'INFO':  'background:#374151;color:#f9fafb;',
    };
    const c = map[level] || map['INFO'];
    return `style="${c}"`;
  }

  function renderLog() {
    const logEl = document.getElementById('an-log');
    if (!logEl) return;
    // 同步计数 tag
    try { const e = document.getElementById('an-log-count-tag'); if (e) e.textContent = String(debugLogs.length); } catch (_) {}
    if (!debugLogs.length) {
      logEl.textContent = '暂无日志。请先操作触发请求，或点击顶部 🧪 自检。';
      return;
    }
    const lines = debugLogs.slice().map((line) => {
      const m = line.match(/^(.*?)\]\s*\[([A-Z]+)\]\s*(.*)$/);
      if (m) {
        return `<span style="color:#9ca3af;">${escapeHtml(m[1])}</span> <span class="an-level-tag" ${levelTagColor(m[2])}>${escapeHtml(m[2])}</span> ${escapeHtml(m[3])}`;
      }
      return escapeHtml(line);
    });
    logEl.innerHTML = lines.join('\n');
    logEl.scrollTop = logEl.scrollHeight;
  }

  function renderSimplified() {
    const previewEl = document.getElementById('an-simp-preview');
    if (!previewEl) return;   // 找不到容器直接返回

    // 计数（已在 scheduleRender 里更新 an-simp-count-tag / an-simp-count-mini，这里只做可选兜底同步）
    try {
      const c1 = document.getElementById('an-simp-count');
      if (c1) c1.textContent = simplifiedItems.length;
      const c2 = document.getElementById('an-simp-count-mini');
      if (c2) c2.textContent = simplifiedItems.length;
      const c3 = document.getElementById('an-simp-count-tag');
      if (c3) c3.textContent = simplifiedItems.length;
      const dd = document.getElementById('an-simp-dedup');
      if (dd) dd.textContent = simplifiedMeta.dedupHit || 0;
      const mp = document.getElementById('an-mapping-input');
      if (mp && !mp.value) mp.value = fieldMapping;
    } catch (_) {}

    if (!simplifiedItems.length) {
      previewEl.innerHTML = '<div class="an-empty">暂无精简结果。请触发到货通知详情请求，或点击顶部 🧪 自检（模拟响应会生成样例数据）。</div>';
      return;
    }

    const rows = simplifiedItems.slice();
    const headMapping = parseFieldMapping(fieldMapping);
    const fields = headMapping.map((m) => ({ out: m.out, key: m.out }));
    const header = fields.map((f) => `<th>${escapeHtml(f.out)}</th>`).join('');
    const body = rows.map((row) => {
      return '<tr>' + fields.map((f) => {
        const v = String(row[f.key] == null ? '' : row[f.key]);
        return `<td title="${escapeHtml(v)}">${escapeHtml(v)}</td>`;
      }).join('') + '</tr>';
    }).join('');

    previewEl.innerHTML = `
      <div style="margin-bottom:4px;font-size:11px;color:#6b7280;">
        展示全部 ${rows.length} 条（去重命中：${simplifiedMeta.dedupHit || 0}）：
      </div>
      <div class="an-table-wrap">
        <table class="an-tbl">
          <thead><tr>${header}</tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
    `;
  }

  function renderList() {
    const listEl = document.getElementById('an-list');
    const countEl = document.getElementById('an-count');
    if (listEl) {
      if (capturedData.length === 0) {
        listEl.innerHTML = '<div class="an-empty">暂无捕获数据。请在页面中触发到货通知详情请求，或点击顶部 🧪 自检验证链路。</div>';
      } else {
        const items = capturedData.slice().reverse();
        listEl.innerHTML = items.map((item, revIdx) => {
          const origIdx = capturedData.length - 1 - revIdx;
          return `
            <div class="an-item">
              <div class="an-item-head">
                ${sourceTagColor(item.source)}
                <span class="an-tag method">${escapeHtml(item.method)}</span>
                <span class="an-time" style="margin-left:auto;">#${origIdx + 1} · ${escapeHtml(item.time)}</span>
              </div>
              <div class="an-row">
                <span class="an-label">ID</span>
                <span class="an-value an-id">${item.id ? escapeHtml(item.id) : '<i style="color:#9ca3af;">(未提取到)</i>'}</span>
              </div>
              <div class="an-row">
                <span class="an-label">完整路径</span>
                <span class="an-value an-url" title="${escapeHtml(item.fullUrl)}">${escapeHtml(item.fullUrl)}</span>
              </div>
              <div class="an-item-btns">
                <button data-row="${origIdx}" data-act="copy-id" class="an-btn sm" ${!item.id ? 'disabled' : ''}>复制 ID</button>
                <button data-row="${origIdx}" data-act="copy-url" class="an-btn sm">复制 URL</button>
                <button data-row="${origIdx}" data-act="copy-json" class="an-btn sm secondary">JSON</button>
                <button data-row="${origIdx}" data-act="open-url" class="an-btn sm secondary">打开</button>
              </div>
            </div>
          `;
        }).join('');
      }
    }
    if (countEl) countEl.textContent = capturedData.length;
    // 同步 an-raw-count-tag（如果存在）
    try { const e = document.getElementById('an-raw-count-tag'); if (e) e.textContent = String(capturedData.length); } catch (_) {}

    try { renderSimplified(); } catch (_) {}
    try { renderLog(); } catch (_) {}
  }

  // ========== 样式（紧凑布局 + 折叠区块 + mini 模式） ==========
  const PANEL_CSS = `
    #arrival-notice-capture-panel {
      position: fixed; top: 16px; right: 16px;
      width: 400px; max-height: 78vh;
      z-index: 2147483647;
      background: #fff; color: #1f2937;
      border: 1px solid #e5e7eb; border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.12);
      font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      display: flex; flex-direction: column; overflow: hidden;
      transition: width .15s, max-height .15s;
    }
    /* mini 模式：只显示顶栏 */
    #arrival-notice-capture-panel.an-min { width: auto; max-height: none; }
    #arrival-notice-capture-panel.an-min .an-body { display: none !important; }

    #arrival-notice-capture-panel header {
      padding: 8px 12px;
      background: linear-gradient(135deg, #2563eb, #4f46e5);
      color: #fff; border-top-left-radius: 10px; border-top-right-radius: 10px;
      display: flex; align-items: center; justify-content: space-between;
      cursor: move; user-select: none;
    }
    #arrival-notice-capture-panel header .an-title {
      display: flex; align-items: center; gap: 6px; min-width: 0;
    }
    #arrival-notice-capture-panel header .an-dot {
      display: inline-block; width: 8px; height: 8px; border-radius: 50%;
      background: #94a3b8; box-shadow: 0 0 0 2px rgba(255,255,255,0.3);
      flex-shrink: 0;
    }
    #arrival-notice-capture-panel header strong { font-size: 13px; }
    #arrival-notice-capture-panel header .an-mini-stats {
      font-size: 11px; background: rgba(255,255,255,0.2); padding: 1px 7px; border-radius: 999px;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      margin-left: 2px;
    }
    #arrival-notice-capture-panel header .an-actions { display: flex; gap: 3px; }
    #arrival-notice-capture-panel header .an-actions button {
      background: rgba(255,255,255,0.2); border: none; color: #fff;
      border-radius: 4px; padding: 2px 8px;
      cursor: pointer; font-size: 12px; line-height: 1.2;
    }
    #arrival-notice-capture-panel header .an-actions button:hover { background: rgba(255,255,255,0.4); }

    #arrival-notice-capture-panel .an-body { padding: 8px 10px; flex: 1; overflow-y: auto; }
    #arrival-notice-capture-panel .an-stats {
      display: flex; align-items: center; gap: 10px;
      padding: 5px 10px; background: #f8fafc; border-radius: 6px;
      margin-bottom: 8px; color: #475569; font-size: 11px;
    }
    #arrival-notice-capture-panel .an-stats b { color: #059669; font-size: 13px; }
    #arrival-notice-capture-panel .an-hint {
      margin-left: auto; color: #94a3b8; cursor: help; font-size: 12px;
    }

    /* 折叠区块（details 美化） */
    #arrival-notice-capture-panel details.an-block {
      border: 1px solid #e5e7eb; border-radius: 7px;
      margin-bottom: 6px; background: #fff; overflow: hidden;
    }
    #arrival-notice-capture-panel details.an-block > summary {
      padding: 6px 10px; cursor: pointer;
      font-weight: 600; color: #1e293b; font-size: 12px;
      background: #f8fafc; outline: none; list-style: none;
      display: flex; align-items: center; gap: 6px;
      user-select: none;
    }
    #arrival-notice-capture-panel details.an-block > summary::-webkit-details-marker { display: none; }
    #arrival-notice-capture-panel details.an-block > summary::before {
      content: '▸'; color: #94a3b8; font-size: 10px; transition: transform .15s;
    }
    #arrival-notice-capture-panel details.an-block[open] > summary::before { transform: rotate(90deg); }
    #arrival-notice-capture-panel details.an-block > summary:hover { background: #f1f5f9; }
    #arrival-notice-capture-panel details.an-block .an-ico { margin-right: 2px; }
    #arrival-notice-capture-panel .an-count-tag {
      margin-left: auto; background: #e2e8f0; color: #475569;
      padding: 0 7px; border-radius: 999px; font-size: 10px; font-weight: 700;
      min-width: 18px; text-align: center;
    }
    #arrival-notice-capture-panel details.an-block[open] > summary .an-count-tag { background: #dbeafe; color: #1d4ed8; }
    #arrival-notice-capture-panel .an-block-body { padding: 8px 10px; }

    /* 二级折叠（字段映射） */
    #arrival-notice-capture-panel details.an-sub-block > summary {
      cursor: pointer; font-size: 11px; color: #6b7280;
      padding: 3px 0; outline: none; list-style: none;
    }
    #arrival-notice-capture-panel details.an-sub-block > summary::-webkit-details-marker { display: none; }
    #arrival-notice-capture-panel details.an-sub-block > summary::before { content: '▸ '; color: #94a3b8; }
    #arrival-notice-capture-panel details.an-sub-block[open] > summary::before { content: '▾ '; }

    #arrival-notice-capture-panel .an-empty {
      padding: 18px 8px; text-align: center; color: #9ca3af; font-size: 11px;
    }
    #arrival-notice-capture-panel .an-list { margin-bottom: 6px; max-height: 320px; overflow-y: auto; }
    #arrival-notice-capture-panel .an-item {
      border: 1px solid #e5e7eb; border-radius: 6px;
      padding: 7px 9px; margin-bottom: 6px;
      background: #fafafa;
    }
    #arrival-notice-capture-panel .an-item-head {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 4px;
    }
    #arrival-notice-capture-panel .an-tag.method {
      display: inline-block; font-size: 10px; font-weight: 700;
      padding: 1px 6px; border-radius: 4px;
      background: #dbeafe; color: #1d4ed8; letter-spacing: 0.5px;
    }
    #arrival-notice-capture-panel .an-time { color: #6b7280; font-size: 11px; }
    #arrival-notice-capture-panel .an-row { display: flex; margin-bottom: 3px; word-break: break-all; }
    #arrival-notice-capture-panel .an-label {
      min-width: 60px; flex-shrink: 0; color: #92400e; font-weight: 600;
    }
    #arrival-notice-capture-panel .an-value { flex: 1; }
    #arrival-notice-capture-panel .an-id {
      color: #c2410c; font-weight: 700;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    #arrival-notice-capture-panel .an-url {
      font-size: 11px; color: #4b5563;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    }
    #arrival-notice-capture-panel .an-item-btns {
      margin-top: 6px; display: flex; gap: 5px; flex-wrap: wrap;
    }
    #arrival-notice-capture-panel .an-btn {
      display: inline-block; padding: 4px 10px; border-radius: 5px;
      background: #2563eb; color: #fff; border: none; cursor: pointer;
      font-size: 11px; margin: 0; transition: background .12s;
    }
    #arrival-notice-capture-panel .an-btn:hover { background: #1d4ed8; }
    #arrival-notice-capture-panel .an-btn.sm { padding: 3px 8px; font-size: 11px; }
    #arrival-notice-capture-panel .an-btn.secondary { background: #6b7280; }
    #arrival-notice-capture-panel .an-btn.secondary:hover { background: #4b5563; }
    #arrival-notice-capture-panel .an-btn.success { background: #059669; }
    #arrival-notice-capture-panel .an-btn.success:hover { background: #047857; }
    #arrival-notice-capture-panel .an-btn.danger { background: #dc2626; }
    #arrival-notice-capture-panel .an-btn.danger:hover { background: #b91c1c; }
    #arrival-notice-capture-panel .an-btn[disabled] { opacity: 0.45; cursor: not-allowed; }
    #arrival-notice-capture-panel .an-actions-row {
      display: flex; gap: 5px; padding-top: 6px;
      flex-wrap: wrap;
    }
    #arrival-notice-capture-panel .an-actions-row .an-btn { flex: 1; min-width: 70px; }
    #arrival-notice-capture-panel .an-tag {
      display: inline-block; font-size: 10px; font-weight: 700;
      padding: 1px 6px; border-radius: 4px; letter-spacing: 0.3px;
      margin-right: 5px; line-height: 1.6;
    }
    #arrival-notice-capture-panel .an-tag.source { font-weight: 600; }
    #arrival-notice-capture-panel .an-log {
      margin-top: 4px; padding: 7px 9px;
      background: #0f172a; color: #cbd5e1;
      border-radius: 6px; max-height: 220px; overflow-y: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 11px; line-height: 1.55;
      white-space: pre-wrap; word-break: break-all;
    }
    #arrival-notice-capture-panel .an-level-tag {
      display: inline-block; font-size: 10px; font-weight: 700;
      padding: 1px 5px; border-radius: 3px; margin: 0 3px;
    }
    #arrival-notice-capture-panel .an-simp-section {
      background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 7px; padding: 8px 10px;
    }
    #arrival-notice-capture-panel .an-simp-head {
      display: flex; align-items: center; justify-content: space-between;
      margin-bottom: 6px;
    }
    #arrival-notice-capture-panel .an-simp-title { font-weight: 700; color: #166534; font-size: 13px; }
    #arrival-notice-capture-panel .an-simp-count { font-size: 11px; color: #166534; }
    #arrival-notice-capture-panel .an-simp-count b { color: #15803d; font-size: 13px; }
    #arrival-notice-capture-panel .an-mapping-row {
      display: flex; align-items: center; gap: 5px;
      background: #fff; border: 1px solid #d1fae5; border-radius: 5px;
      padding: 5px 7px; margin: 6px 0;
    }
    #arrival-notice-capture-panel .an-input {
      flex: 1; padding: 3px 7px;
      border: 1px solid #86efac; border-radius: 4px;
      font-size: 11px; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      background: #fff; color: #1f2937; outline: none; min-width: 0;
    }
    #arrival-notice-capture-panel .an-input:focus {
      border-color: #16a34a; box-shadow: 0 0 0 2px #bbf7d0;
    }
    #arrival-notice-capture-panel .an-table-wrap {
      max-height: 260px; overflow: auto;
      border: 1px solid #86efac; border-radius: 6px; background: #fff;
    }
    #arrival-notice-capture-panel .an-tbl { width: 100%; border-collapse: collapse; font-size: 11px; }
    #arrival-notice-capture-panel .an-tbl th {
      background: #dcfce7; color: #14532d;
      position: sticky; top: 0; z-index: 1;
      padding: 5px 7px; text-align: left;
      border-bottom: 1px solid #86efac;
      font-weight: 700; white-space: nowrap;
    }
    #arrival-notice-capture-panel .an-tbl td {
      padding: 4px 7px; border-bottom: 1px dashed #d1fae5; color: #1f2937;
      max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    }
    #arrival-notice-capture-panel .an-tbl tr:last-child td { border-bottom: none; }
    #arrival-notice-capture-panel .an-tbl tr:hover td { background: #f0fdf4; }
    #arrival-notice-capture-panel .an-help {
      margin-top: 8px; padding: 5px 8px;
      font-size: 10px; color: #94a3b8;
      background: #f8fafc; border-radius: 5px;
      text-align: center; cursor: help;
    }
    /* 滚动条美化 */
    #arrival-notice-capture-panel ::-webkit-scrollbar { width: 8px; height: 8px; }
    #arrival-notice-capture-panel ::-webkit-scrollbar-thumb {
      background: #cbd5e1; border-radius: 4px;
    }
    #arrival-notice-capture-panel ::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
    #arrival-notice-capture-panel ::-webkit-scrollbar-track { background: transparent; }
  `;

  // 注入样式：优先 GM_addStyle，失败或不可用时回退到 <style>，避免因样式注入异常导致脚本整体中断
  (function injectPanelStyle() {
    try {
      if (typeof GM_addStyle === 'function') {
        GM_addStyle(PANEL_CSS);
        return;
      }
    } catch (_) {}
    try {
      const style = document.createElement('style');
      style.id = 'arrival-notice-capture-style';
      style.textContent = PANEL_CSS;
      (document.head || document.documentElement).appendChild(style);
    } catch (_) {}
  })();

  // ========== 启动 ==========
  // 全局单例锁：防止 Tampermonkey 多次注入 / 某些框架再次触发，导致出现两个面板
  // （GLOBAL_SINGLETON_KEY 定义在上面的「跨 window 通信层」，此处不重复声明）
  function start() {
    // 顶层 window 实例锁（防顶层重复注入）
    if (isTopWindow() && typeof window !== 'undefined' && window[GLOBAL_SINGLETON_KEY]) {
      console.log('[Hema商品信息捕获器] 顶层已存在实例，跳过重复启动。');
      return;
    }
    // iframe window 实例锁（防同一 iframe 内脚本多次注入）
    if (!isTopWindow() && typeof window !== 'undefined' && window[GLOBAL_SINGLETON_KEY]) {
      console.log('[Hema商品信息捕获器] 当前 iframe 已存在实例，跳过重复启动。');
      return;
    }
    try {
      if (typeof window !== 'undefined') {
        Object.defineProperty(window, GLOBAL_SINGLETON_KEY, {
          value: { startedAt: Date.now(), isTop: isTopWindow() },
          writable: false, configurable: false, enumerable: false,
        });
      }
    } catch (_) {
      try { if (typeof window !== 'undefined') window[GLOBAL_SINGLETON_KEY] = { startedAt: Date.now(), isTop: isTopWindow() }; } catch (_) {}
    }

    debugLog(
      '脚本启动（' + (isTopWindow() ? '顶层 window，将创建唯一面板' : '内部 iframe window，不建面板，仅做 XHR/fetch 劫持 → 桥接数据到顶层') + '），目标匹配：' + TARGET_PATTERN,
      'INIT'
    );

    // 顶层 window：恢复上次缓存的 session token（避免每次刷新都要重新登录）
    if (isTopWindow()) {
      try { restoreSessionCache(); } catch (_) {}
      // session 状态徽章每 15s 刷新一次（倒计时）
      setInterval(() => { try { renderSessionStatus(); } catch (_) {} }, 15000);
    }

    // 所有 window（顶层 + iframe）都先在自己 window 上装 XHR/fetch 劫持
    installInterceptor();

    if (isTopWindow()) {
      // ===== 只在顶层 window 做：挂 TOP_API（iframe 里捕获的数据统一送到这里） + 创建面板 + 子 iframe 劫持 + 批量调度器存储 =====
      ensureTopApi();
      // 顶层为已存在 / 后续新增的同域子 iframe 主动装劫持（Tampermonkey 没注入时兜底）
      installIframeHijack();

      const initUI = () => {
        try {
          ensurePanel();
          renderList();
          renderCapturedLists();
          renderBatchProgress();
          renderSimplified();
          renderLog();
          debugLog('UI 面板已就绪（仅顶层 window 显示）。业务页面若在 iframe 内，捕获到的数据会桥接至此面板。点击「🧪 自检拦截」可验证三层捕获链路是否正常。', 'INFO');
        } catch (e) {
          console.error('[Hema商品信息捕获器] UI 初始化失败:', e);
        }
      };

      if (document.body) {
        initUI();
      } else {
        document.addEventListener('DOMContentLoaded', initUI, { once: true });
        // 兜底：DOMContentLoaded 可能已过（document-end 注入），200ms 后再试一次
        setTimeout(function fallbackInitUI() {
          try {
            if (!document.body) return;
            if (document.getElementById('arrival-notice-capture-panel')) return;
            initUI();
          } catch (_) {}
        }, 200);
      }
    } else {
      // ===== iframe window：不建面板，只做劫持；把捕获到的数据桥接到顶层 TOP_API =====
      debugLog('当前为内部 iframe window：仅安装劫持器 + 桥接数据到顶层面板（不创建独立面板）', 'INIT');
      // 尝试触发顶层 scheduleRender（若 1s 后顶层才建好 TOP_API，则后续请求会正常桥接）
      const kickTop = () => { try { bridgeToTop('scheduleRender'); } catch (_) {} };
      setTimeout(kickTop, 300);
      setTimeout(kickTop, 1000);
    }
  }

  start();
})();
