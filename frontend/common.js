/**
 * common.js - 前端公共函数库
 * 提取自 app.js / weight-barcode.js / time-barcode.js / data-management.js / stats.js
 * 包含：API配置、Toast提示、版本控制、统计上报、关键词高亮等通用功能
 */

// API 基础路径 - 来源优先级：
//   1) URL 参数 ?api=xxx（临时指定后端，便于调试 / 切环境）
//   2) window.__API_BASE__（各页面内联脚本按访问来源计算好的值）
//   3) 同源 /api 兜底（后端直接托管前端时的 IP / 局域网 / 反代访问）
var API_BASE = (function() {
    var q = (location.search.match(/[?&]api=([^&]*)/) || [])[1];
    if (q) return decodeURIComponent(q).replace(/\/+$/, '');
    if (window.__API_BASE__) return String(window.__API_BASE__).replace(/\/+$/, '');
    return '/api';
})();

// 当前页面 HTML 文件名 → 对应 JS 文件名 映射
var PAGE_JS_MAP = {
    'tm.html': 'app.js',
    'weight-barcode.html': 'weight-barcode.js',
    'time-barcode.html': 'time-barcode.js',
    'data-management.html': 'data-management.js',
    'stats.html': 'stats.js',
    'zcode.html': 'zcode.js',
    'labour.html': 'labour.js',
    'batch.html': 'batch.js'
};

// 获取当前页面 HTML 文件名
function getCurrentPageName() {
    return location.pathname.split('/').pop() || 'tm.html';
}

// 获取当前页面对应的 JS 文件名
function getCurrentJsName() {
    return PAGE_JS_MAP[getCurrentPageName()] || '';
}

// ====== 弹窗滚动锁定 ======
// 打开弹窗时锁定背景滚动（手机端用 position:fixed + top 偏移，关闭后恢复原位置）
var __pageScrollY = 0;
function lockPageScroll() {
    if (document.body.classList.contains('modal-open')) return;
    __pageScrollY = window.scrollY || window.pageYOffset || 0;
    document.body.style.top = -__pageScrollY + 'px';
    document.body.classList.add('modal-open');
}
function unlockPageScroll() {
    if (!document.body.classList.contains('modal-open')) return;
    document.body.classList.remove('modal-open');
    document.body.style.top = '';
    window.scrollTo(0, __pageScrollY);
}

// ====== Toast 提示 ======
function showToast(message, type) {
    type = type || 'success';
    var existing = document.querySelector('.toast');
    if (existing) existing.remove();
    var toast = document.createElement('div');
    toast.className = 'toast ' + type;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(function() { toast.remove(); }, 2500);
}

// ====== HTML 转义 ======
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// ====== 管理端鉴权（token 读写与登录/登出请求） ======
// 读取登录态 token：优先 localStorage（保持登录），其次 sessionStorage（会话级）
function readAdminToken() {
    return localStorage.getItem('adminToken') || sessionStorage.getItem('adminToken') || '';
}
function readAdminTokenExpiresAt() {
    return parseInt(localStorage.getItem('adminTokenExpiresAt') || sessionStorage.getItem('adminTokenExpiresAt')) || 0;
}
function authStorage(remember) {
    return remember ? localStorage : sessionStorage;
}
// 持久化登录态：按“保持登录”选择存储位置，未勾选时清理 localStorage 残留
function persistAdminSession(token, expiresAt, remember) {
    var storage = authStorage(remember);
    storage.setItem('adminToken', token);
    storage.setItem('adminTokenExpiresAt', String(expiresAt));
    if (!remember) {
        localStorage.removeItem('adminToken');
        localStorage.removeItem('adminTokenExpiresAt');
    }
}
function clearAdminSession() {
    localStorage.removeItem('adminToken');
    localStorage.removeItem('adminTokenExpiresAt');
    sessionStorage.removeItem('adminToken');
    sessionStorage.removeItem('adminTokenExpiresAt');
}
function requestAdminLogin(password) {
    return fetch(API_BASE + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password })
    }).then(function(r) {
        return r.json().catch(function() { return { success: false }; });
    });
}
function requestAdminLogout(token) {
    return fetch(API_BASE + '/auth/logout', {
        method: 'POST',
        headers: { 'X-Admin-Token': token || '' }
    }).catch(function() {});
}

// ====== 版本控制 ======

// UTF-8 编码（等价 TextEncoder，兼容没有 TextEncoder 的环境）
function utf8Bytes(str) {
    var s = String(str == null ? '' : str);
    var out = [];
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i);
        if (c < 0x80) {
            out.push(c);
        } else if (c < 0x800) {
            out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
        } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            var c2 = s.charCodeAt(i + 1);
            if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
                i++;
            } else {
                out.push(0xef, 0xbf, 0xbd);
            }
        } else {
            out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
    }
    return new Uint8Array(out);
}

// 纯 JS SHA-256（HTTP 明文页面没有 crypto.subtle，必须自己算）
var SHA256_K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];

function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

// 返回大端十六进制串（与 crypto.subtle 的 SHA-256 结果一致）
function sha256Hex(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var len = bytes.length;
    var blocks = Math.ceil((len + 9) / 64);
    var buf = new Uint8Array(blocks * 64);
    buf.set(bytes, 0);
    buf[len] = 0x80;
    var dv = new DataView(buf.buffer);
    dv.setUint32(blocks * 64 - 8, Math.floor(len / 536870912));  // 高位（本场景恒为 0）
    dv.setUint32(blocks * 64 - 4, (len * 8) >>> 0);
    var w = new Uint32Array(64);
    for (var i = 0; i < blocks; i++) {
        var off = i * 64, j;
        for (j = 0; j < 16; j++) w[j] = dv.getUint32(off + j * 4);
        for (j = 16; j < 64; j++) {
            var x = w[j - 15], y = w[j - 2];
            var s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
            var s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
            w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
        }
        var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
        for (j = 0; j < 64; j++) {
            var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
            var ch = (e & f) ^ (~e & g);
            var t1 = (h + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
            var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
            var maj = (a & b) ^ (a & c) ^ (b & c);
            var t2 = (S0 + maj) >>> 0;
            h = g; g = f; f = e; e = (d + t1) >>> 0;
            d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var hex = '';
    for (var k = 0; k < 8; k++) hex += ('00000000' + H[k].toString(16)).slice(-8);
    return hex;
}

// 计算当前页面 HTML 内容的哈希值（前端自行 fetch，避免服务器跨域获取不准）
// HTTP 明文页面没有 crypto.subtle（非安全上下文），自动退回纯 JS SHA-256
function computeSelfHtmlHash() {
    var page = getCurrentPageName();
    return fetch(page + '?t=' + Date.now(), { cache: 'no-cache' })
        .then(function(r) { return r.text(); })
        .then(function(html) {
            if (window.crypto && window.crypto.subtle && window.TextEncoder) {
                var encoder = new TextEncoder();
                return window.crypto.subtle.digest('SHA-256', encoder.encode(html))
                    .then(function(buf) {
                        var arr = Array.from(new Uint8Array(buf));
                        return arr.map(function(b) { return b.toString(16).padStart(2, '0'); }).join('').substring(0, 12);
                    })
                    .catch(function() { return sha256Hex(utf8Bytes(html)).substring(0, 12); });
            }
            return sha256Hex(utf8Bytes(html)).substring(0, 12);
        })
        .catch(function() { return null; });
}

function formatDataTime(ts) {
    if (!ts) return '';
    var d = new Date(ts);
    var pad = function(n) { return n < 10 ? '0' + n : n; };
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// 显示版本信息（页面哈希 + JS 哈希 + 数据版本）
function showVersionInfo(data) {
    var versionEl = document.getElementById('versionInfo');
    if (!versionEl) return;
    var jsFile = getCurrentJsName();
    var jsHash = (data.files && data.files[jsFile]) || null;
    var dataInfo = data.data && data.data.products;
    var dataText = '';
    if (dataInfo && dataInfo.lastUpdated) {
        dataText = ' | 数据更新: ' + formatDataTime(dataInfo.lastUpdated);
    }
    // 先显示 JS 版本
    versionEl.textContent = (jsHash ? ('JS: ' + jsHash) : ('版本: ' + data.version)) + dataText;
    // 异步计算并补充页面 HTML 版本（HTTP 明文页面也能算，见 computeSelfHtmlHash）
    computeSelfHtmlHash().then(function(htmlHash) {
        if (!htmlHash) return;
        var html = '页面: ' + htmlHash;
        if (jsHash) html += ' | JS: ' + jsHash;
        html += dataText;
        versionEl.textContent = html;
    });
}

// 版本检查 / 广播相关状态
var __VERSION_POLL_TIMER__ = null;
var __VERSION_SSE__ = null;
var __VERSION_SSE_RETRY__ = null;
var __VERSION_SSE_FAILED__ = false;

function getCurrentAppVersion() {
    return window.__APP_VERSION__ || localStorage.getItem('__APP_VERSION__') || '';
}

function setCurrentAppVersion(version) {
    if (!version) return;
    window.__APP_VERSION__ = version;
    try { localStorage.setItem('__APP_VERSION__', version); } catch (e) {}
}

function notifyVersionUpdate(version) {
    if (!version) return;
    var current = getCurrentAppVersion();
    if (!current) {
        setCurrentAppVersion(version);
        return;
    }
    if (version === current) return;
    try {
        var dismissed = localStorage.getItem('__DISMISSED_VERSION__');
        if (dismissed === version) return;
    } catch (e) {}
    showUpdateModal(version);
}

// 检查版本更新（返回 Promise，方便 SSE 复用）
function checkVersionUpdate(options) {
    var opts = options || {};
    var silent = !!opts.silent;
    var currentVersion = getCurrentAppVersion();
    return fetch(API_BASE + '/version')
        .then(function (r) { return r.json(); })
        .then(function (data) {
            if (!data || !data.success || !data.version) return null;
            showVersionInfo(data);
            if (!silent) {
                if (!currentVersion) {
                    setCurrentAppVersion(data.version);
                } else if (data.version !== currentVersion) {
                    notifyVersionUpdate(data.version);
                }
            } else if (data.version !== currentVersion) {
                notifyVersionUpdate(data.version);
            }
            return data;
        })
        .catch(function () {
            return null;
        });
}

// 定时轮询版本更新（页面长开场景兜底，无论 SSE 是否生效都会启动）
function startVersionPolling(intervalMs) {
    if (__VERSION_POLL_TIMER__) return;
    var ms = parseInt(intervalMs) > 0 ? parseInt(intervalMs) : 45000;
    __VERSION_POLL_TIMER__ = setInterval(function () {
        checkVersionUpdate({ silent: true });
    }, ms);
    try { __VERSION_POLL_TIMER__.unref && __VERSION_POLL_TIMER__.unref(); } catch (e) {}
}

// SSE：订阅服务端版本广播（成功则推送秒级生效，失败或断线自动退化为纯轮询）
function startVersionSSE() {
    if (typeof EventSource === 'undefined') {
        __VERSION_SSE_FAILED__ = true;
        return;
    }
    if (__VERSION_SSE__) return;
    try {
        __VERSION_SSE__ = new EventSource(API_BASE + '/version/stream', { withCredentials: true });
    } catch (e) {
        __VERSION_SSE_FAILED__ = true;
        return;
    }

    function failoverPoll() {
        if (__VERSION_SSE_FAILED__) return;
        __VERSION_SSE_FAILED__ = true;
        try { console.warn('[version] SSE 不可用，退回定时轮询'); } catch (e) {}
        stopVersionSSE();
        if (!__VERSION_POLL_TIMER__) startVersionPolling(45000);
    }

    function reconnect() {
        stopVersionSSE();
        if (__VERSION_SSE_FAILED__) return;
        var delay = 5000;
        if (__VERSION_SSE_RETRY__) clearTimeout(__VERSION_SSE_RETRY__);
        __VERSION_SSE_RETRY__ = setTimeout(function () {
            __VERSION_SSE_RETRY__ = null;
            startVersionSSE();
        }, delay);
    }

    __VERSION_SSE__.addEventListener('open', function () {
        try { console.info('[version] SSE 已连接，等待版本广播'); } catch (e) {}
    });

    __VERSION_SSE__.addEventListener('version', function (evt) {
        try {
            var payload = JSON.parse(evt.data || '{}');
            if (payload && payload.version) {
                showVersionInfo({
                    success: true,
                    version: payload.version,
                    files: payload.files || {},
                    data: payload.data || {}
                });
                notifyVersionUpdate(payload.version);
            }
        } catch (e) {}
    });

    __VERSION_SSE__.addEventListener('ping', function () {
        // 保持连接即可
    });

    __VERSION_SSE__.addEventListener('error', function () {
        // EventSource 在支持环境下会按 reconnection time 自动重连；
        // 这里如果立即持续失败则退化成纯轮询兜底
        if (__VERSION_SSE__ && __VERSION_SSE__.readyState === 2) {
            reconnect();
        }
    });

    // SSE 启动后若 15 秒内没收到 open 且页面可见性变化也不报错，再额外兜底
    setTimeout(function () {
        if (__VERSION_SSE__ && __VERSION_SSE__.readyState === 0) {
            failoverPoll();
        }
    }, 15000);
}

function stopVersionSSE() {
    if (__VERSION_SSE__) {
        try { __VERSION_SSE__.close(); } catch (e) {}
        __VERSION_SSE__ = null;
    }
    if (__VERSION_SSE_RETRY__) {
        clearTimeout(__VERSION_SSE_RETRY__);
        __VERSION_SSE_RETRY__ = null;
    }
}

// 页面进入后台时保留心跳；回到前台立即触发一次检查
if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
            checkVersionUpdate({ silent: true });
        }
    });
}

// 「发现新版本」弹窗样式：内联注入。
// 原因：只有 style.css 里带这组样式，而 batch.html / 其它只加载 common.js 的页面没有 style.css，
// 弹窗会变成浏览器默认的裸样式（衬线字体 + 灰按钮）。集中在这里注入，任何页面都不会再裸奔。
function injectUpdateModalCss() {
    if (typeof document === 'undefined' || document.getElementById('__updateModalCss__')) return;
    var style = document.createElement('style');
    style.id = '__updateModalCss__';
    style.textContent = [
        '.update-modal-overlay{position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:10000;animation:fadeIn .2s ease;}',
        '.update-modal{background:#fff;border-radius:12px;padding:30px 25px 20px;width:90%;max-width:320px;max-height:86vh;overflow-y:auto;text-align:center;box-shadow:0 12px 32px rgba(17,24,39,.18);animation:slideUp .3s ease;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#333;line-height:1.5;}',
        '.update-modal-icon{font-size:48px;line-height:1;margin-bottom:10px;}',
        '.update-modal-title{font-size:18px;font-weight:700;color:#333;margin-bottom:10px;}',
        '.update-modal-desc{font-size:14px;color:#666;line-height:1.6;margin-bottom:20px;}',
        '.update-modal-btns{display:flex;gap:10px;}',
        '.update-modal-btn{flex:1;padding:12px 0;border:none;border-radius:8px;font-size:14px;font-family:inherit;cursor:pointer;transition:background-color .2s;}',
        '.update-btn-confirm{background:#1890ff;color:#fff;}',
        '.update-btn-confirm:hover{background:#40a9ff;}',
        '.update-btn-confirm:active{background:#096dd9;}',
        '@keyframes fadeIn{from{opacity:0}to{opacity:1}}',
        '@keyframes slideUp{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}',
        '@media (max-width:480px){.update-modal{padding:24px 18px 16px;border-radius:14px;}.update-modal-icon{font-size:40px;}.update-modal-title{font-size:17px;}.update-modal-desc{font-size:13px;margin-bottom:16px;}}',
        '@media (prefers-reduced-motion:reduce){.update-modal-overlay,.update-modal{animation:none;}}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
}

// 显示更新弹窗
function showUpdateModal(newVersion) {
    if (document.getElementById('__updateModal__')) return;
    injectUpdateModalCss();
    var overlay = document.createElement('div');
    overlay.id = '__updateModal__';
    overlay.className = 'update-modal-overlay';
    overlay.innerHTML =
        '<div class="update-modal">' +
            '<div class="update-modal-icon">✨</div>' +
            '<div class="update-modal-title">发现新版本</div>' +
            '<div class="update-modal-desc">系统已更新，点击下方按钮刷新页面即可加载新版本。</div>' +
            '<div class="update-modal-btns">' +
                '<button class="update-modal-btn update-btn-confirm">立即更新</button>' +
            '</div>' +
        '</div>';
    document.body.appendChild(overlay);
    overlay.querySelector('.update-btn-confirm').addEventListener('click', function () {
        localStorage.setItem('__APP_VERSION__', newVersion);
        localStorage.removeItem('__DISMISSED_VERSION__');
        location.reload(true);
    });
}

// 监听 storage 事件，跨标签页同步版本状态
window.addEventListener('storage', function (e) {
    if (e.key === '__APP_VERSION__') {
        var newVer = e.newValue;
        var oldVer = window.__APP_VERSION__;
        if (newVer && oldVer && newVer !== oldVer) {
            window.__APP_VERSION__ = newVer;
        }
    }
    if (e.key === '__DISMISSED_VERSION__') {
        var modal = document.getElementById('__updateModal__');
        if (modal && e.newValue) {
            modal.remove();
        }
    }
});

// ====== 通用确认弹窗 ======
function showConfirmModal(options) {
    var title = options.title || '确认';
    var message = options.message || '';
    var confirmText = options.confirmText || '确定';
    var cancelText = options.cancelText || '取消';
    var confirmClass = options.confirmClass || 'btn-confirm';
    var onConfirm = options.onConfirm || function(){};
    var onCancel = options.onCancel || function(){};

    var overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
        '<div class="modal">' +
            '<h3>' + title + '</h3>' +
            '<div class="modal-body" style="font-size:14px;color:#555;line-height:1.6;">' + message + '</div>' +
            '<div class="modal-footer">' +
                '<button class="btn-modal btn-cancel __confirm_cancel">' + cancelText + '</button>' +
                '<button class="btn-modal ' + confirmClass + ' __confirm_ok">' + confirmText + '</button>' +
            '</div>' +
        '</div>';

    function close() {
        overlay.remove();
    }

    overlay.querySelector('.__confirm_cancel').addEventListener('click', function() {
        close();
        onCancel();
    });
    overlay.querySelector('.__confirm_ok').addEventListener('click', function() {
        close();
        onConfirm();
    });

    document.body.appendChild(overlay);
}

// ====== 统计上报 ======

function reportPageView() {
    try {
        var page = location.pathname.replace(/^\//, '') || 'index.html';
        var url = API_BASE + '/stats/pageview';
        var data = JSON.stringify({ page: page });
        fetch(url, {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: data
        }).catch(function(){});
    } catch(e) {}
}

function getVisitorId() {
    var vid = localStorage.getItem('visitorId');
    if (!vid) {
        vid = 'v_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
        localStorage.setItem('visitorId', vid);
    }
    return vid;
}

function reportVisitor() {
    try {
        var vid = getVisitorId();
        var url = API_BASE + '/stats/visitor';
        var data = JSON.stringify({ visitorId: vid });
        fetch(url, {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: data
        }).catch(function(){});
    } catch(e) {}
}

// ====== 工具函数 ======

// 关键词高亮
function highlightKeyword(text, keyword) {
    if (!keyword) return text;
    var regex = new RegExp('(' + keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi');
    return text.replace(regex, '<span class="highlight">$1</span>');
}

// ====== 公告（支持多条） ======
var ANNOUNCE_DISMISS_KEY = '__DISMISSED_ANNOUNCEMENTS__'; // JSON.stringify({ [id]: sig })

// 公告内容转义（独立实现，避免与各页面同名函数冲突）
function escapeAnnounceText(str) {
    return String(str == null ? '' : str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// 公告图片地址白名单：http(s) 外链或本服务 /uploads/ 路径
function isSafeAnnounceImg(u) {
    var s = String(u || '').trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(s) || /^\/uploads\/[a-zA-Z0-9._\/-]+$/.test(s);
}

// 构造公告图片 HTML（已过滤非法地址、转义属性）
function announceImagesHtml(images, cls) {
    if (!images || !images.length) return '';
    var html = '';
    images.forEach(function (u) {
        if (!isSafeAnnounceImg(u)) return;
        var src = escapeAnnounceText(u);
        html += '<img class="' + cls + '" src="' + src + '" alt="公告图片" loading="lazy" onclick="window.open(this.src,\'_blank\')">';
    });
    return html;
}

function injectAnnounceStyle() {
    if (document.getElementById('__announce_style__')) return;
    var style = document.createElement('style');
    style.id = '__announce_style__';
    style.textContent = [
        '.announce-banners{width:100%;max-width:800px;box-sizing:border-box;margin:0 auto 14px;display:flex;flex-direction:column;gap:10px;}',
        '.announce-banner{position:relative;width:100%;box-sizing:border-box;background:linear-gradient(135deg,#fff8e6,#fffdf6);border:1px solid #ffe1a8;border-left:4px solid #faad14;border-radius:12px;box-shadow:0 2px 10px rgba(0,0,0,.06);padding:12px 44px 12px 14px;display:flex;align-items:flex-start;gap:10px;font-size:14px;color:#7a4f01;line-height:1.6;animation:announceSlideIn .28s ease;}',
        '@keyframes announceSlideIn{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}',
        '.announce-banner.announce-info{background:linear-gradient(135deg,#eaf6ff,#f7fbff);border-color:#cbe6ff;border-left-color:#1890ff;color:#003a8c;}',
        '.announce-banner.announce-success{background:linear-gradient(135deg,#f2ffe9,#fafff4);border-color:#d3f2b8;border-left-color:#52c41a;color:#135200;}',
        '.announce-banner.announce-danger{background:linear-gradient(135deg,#fff1f0,#fff8f7);border-color:#ffccc7;border-left-color:#ff4d4f;color:#5c0011;}',
        '.announce-banner-icon{flex-shrink:0;width:26px;height:26px;display:flex;align-items:center;justify-content:center;border-radius:50%;font-size:16px;line-height:1;background:rgba(250,173,20,.15);}',
        '.announce-banner.announce-info .announce-banner-icon{background:rgba(24,144,255,.12);}',
        '.announce-banner.announce-success .announce-banner-icon{background:rgba(82,196,26,.12);}',
        '.announce-banner.announce-danger .announce-banner-icon{background:rgba(255,77,79,.12);}',
        '.announce-banner-body{flex:1;min-width:0;padding-top:1px;}',
        '.announce-banner-title{display:block;font-weight:700;margin-bottom:2px;}',
        '.announce-banner-content{display:block;white-space:pre-wrap;word-break:break-word;}',
        '.announce-banner-imgs{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;}',
        '.announce-banner-thumb{height:52px;width:auto;max-width:140px;object-fit:cover;border-radius:8px;border:1px solid #ffe1a8;cursor:zoom-in;display:block;background:#fff;}',
        '.announce-banner.announce-info .announce-banner-thumb{border-color:#cbe6ff;}',
        '.announce-banner.announce-success .announce-banner-thumb{border-color:#d3f2b8;}',
        '.announce-banner.announce-danger .announce-banner-thumb{border-color:#ffccc7;}',
        '.announce-banner-close{position:absolute;top:8px;right:8px;width:24px;height:24px;display:flex;align-items:center;justify-content:center;padding:0;border:none;background:none;font-size:18px;line-height:1;color:#ad6800;cursor:pointer;border-radius:50%;}',
        '.announce-banner.announce-info .announce-banner-close{color:#003a8c;}',
        '.announce-banner.announce-success .announce-banner-close{color:#135200;}',
        '.announce-banner.announce-danger .announce-banner-close{color:#5c0011;}',
        '.announce-banner-close:hover{background:rgba(0,0,0,.06);}',
        '@media (max-width:640px){.announce-banner{padding:10px 38px 10px 12px;font-size:13px;}.announce-banner-icon{width:24px;height:24px;font-size:15px;}.announce-banner-thumb{height:44px;max-width:110px;}}',
        '.announce-overlay{position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:100002;display:flex;align-items:center;justify-content:center;padding:20px;}',
        '.announce-modal{background:#fff;border-radius:16px;max-width:440px;width:100%;padding:28px 24px 22px;box-shadow:0 12px 40px rgba(0,0,0,.2);text-align:center;animation:announcePop .25s ease;max-height:80vh;display:flex;flex-direction:column;box-sizing:border-box;}',
        '@keyframes announcePop{from{transform:scale(.92);opacity:0}to{transform:scale(1);opacity:1}}',
        '.announce-modal-icon{font-size:40px;line-height:1;margin-bottom:10px;}',
        '.announce-modal-title{font-size:19px;font-weight:700;color:#222;margin-bottom:12px;}',
        '.announce-modal-body{overflow-y:auto;overflow-x:hidden;flex:1;min-height:0;margin-bottom:20px;-webkit-overflow-scrolling:touch;text-align:left;}',
        '.announce-modal-images{display:flex;flex-direction:column;gap:8px;margin-bottom:12px;}',
        '.announce-modal-img{width:100%;box-sizing:border-box;border-radius:10px;display:block;cursor:zoom-in;border:1px solid #eee;}',
        '.announce-modal-content{font-size:15px;color:#555;line-height:1.7;white-space:pre-wrap;word-break:break-word;}',
        '.announce-modal-btn{width:100%;padding:11px;border:none;border-radius:10px;background:#1890ff;color:#fff;font-size:15px;font-weight:600;cursor:pointer;flex-shrink:0;}',
        '.announce-modal-btn:active{background:#096dd9;}',
        '@media (max-width:480px){.announce-modal{padding:22px 18px 18px}.announce-modal-content{font-size:14px}}'
    ].join('');
    document.head.appendChild(style);
}

function getDismissedMap() {
    try {
        var raw = localStorage.getItem(ANNOUNCE_DISMISS_KEY) || '{}';
        var obj = JSON.parse(raw);
        return obj && typeof obj === 'object' ? obj : {};
    } catch (e) { return {}; }
}

function saveDismissedMap(map) {
    try { localStorage.setItem(ANNOUNCE_DISMISS_KEY, JSON.stringify(map || {})); } catch (e) {}
}

function buildAnnSig(a) {
    return String((a && a.id) || '') + ':' + String((a && a.updatedAt) || '');
}

function isAnnDismissed(a, dismissedMap) {
    if (!a) return true;
    var map = dismissedMap || getDismissedMap();
    var expected = buildAnnSig(a); // 格式：id:updatedAt
    if (!a.id) {
        try {
            var oldVal = localStorage.getItem('__DISMISSED_ANNOUNCEMENT__');
            if (oldVal && oldVal === String(a.updatedAt)) return true;
        } catch (e) {}
        return false;
    }
    var stored = map[a.id];
    // 存的是完整 sig 或仅 updatedAt，都与期望的 sig 比对
    return stored === expected || stored === String(a.updatedAt);
}

function dismissAnnounce(a) {
    if (!a) return;
    var map = getDismissedMap();
    if (a.id) {
        map[a.id] = buildAnnSig(a);
    } else {
        // 旧版兼容
        try { localStorage.setItem('__DISMISSED_ANNOUNCEMENT__', String(a.updatedAt || '')); } catch (e) {}
        return;
    }
    saveDismissedMap(map);
}

// 顶部横幅（正常文档流，自动下推页面内容）；多条堆叠
function showAnnouncementBanners(list) {
    if (!list || !list.length) return;
    injectAnnounceStyle();
    // 先移除旧的 banners 容器，保证顺序刷新
    var oldWrap = document.getElementById('__announce_banners__');
    if (oldWrap) oldWrap.remove();
    var wrap = document.createElement('div');
    wrap.id = '__announce_banners__';
    wrap.className = 'announce-banners';
    list.forEach(function (a) {
        var imgsHtml = announceImagesHtml(a.images, 'announce-banner-thumb');
        var bar = document.createElement('div');
        // 简单分类色：title 关键字命中用不同色（纯视觉辅助，不影响功能）
        var variant = '';
        var t = String((a.title || '') + ' ' + (a.content || '')).toLowerCase();
        if (/紧急|重要|故障|维护|停服|升级|风险|注意/.test(t)) variant = ' announce-danger';
        else if (/新增|优化|完成|已修复|上线|恢复/.test(t)) variant = ' announce-success';
        else if (/提示|通知|公告|说明|周知/.test(t)) variant = ' announce-info';
        bar.className = 'announce-banner' + variant;
        bar.dataset.annId = String(a.id || '');
        bar.innerHTML =
            '<span class="announce-banner-icon">📢</span>' +
            '<div class="announce-banner-body">' +
                (a.title ? '<span class="announce-banner-title">' + escapeAnnounceText(a.title) + '</span>' : '') +
                (a.content ? '<span class="announce-banner-content">' + escapeAnnounceText(a.content) + '</span>' : '') +
                (imgsHtml ? '<div class="announce-banner-imgs">' + imgsHtml + '</div>' : '') +
            '</div>' +
            '<button class="announce-banner-close" aria-label="关闭公告" title="关闭">×</button>';
        bar.querySelector('.announce-banner-close').addEventListener('click', function () {
            dismissAnnounce(a);
            bar.remove();
            // 容器空了就移除
            if (!wrap.children.length) wrap.remove();
        });
        wrap.appendChild(bar);
    });
    document.body.insertBefore(wrap, document.body.firstChild);
}

// 居中弹窗（强提醒）：每次只弹 1 条（按顺序第一条未读），关掉后下次刷新或 visibilitychange 时弹下一条
function showAnnouncementModal(a) {
    if (!a) return;
    if (document.getElementById('__announce_modal__')) return;
    injectAnnounceStyle();
    var imgsHtml = announceImagesHtml(a.images, 'announce-modal-img');
    var overlay = document.createElement('div');
    overlay.id = '__announce_modal__';
    overlay.className = 'announce-overlay';
    overlay.dataset.annId = String(a.id || '');
    overlay.innerHTML =
        '<div class="announce-modal">' +
            '<div class="announce-modal-icon">📢</div>' +
            '<div class="announce-modal-title">' + (a.title ? escapeAnnounceText(a.title) : '公告') + '</div>' +
            '<div class="announce-modal-body">' +
                (imgsHtml ? '<div class="announce-modal-images">' + imgsHtml + '</div>' : '') +
                (a.content ? '<div class="announce-modal-content">' + escapeAnnounceText(a.content) + '</div>' : '') +
            '</div>' +
            '<button class="announce-modal-btn">我知道了</button>' +
        '</div>';
    overlay.querySelector('.announce-modal-btn').addEventListener('click', function () {
        dismissAnnounce(a);
        overlay.remove();
        // 弹窗关掉后，如果 banner 里有同一条，立即同步从 banners 移除
        tryShowNextBanner();
    });
    document.body.appendChild(overlay);
}

// 从 banners 里移除已在 dismissedMap 中命中的条目
function tryShowNextBanner() {
    var wrap = document.getElementById('__announce_banners__');
    if (!wrap) return;
    var dismissed = getDismissedMap();
    Array.prototype.forEach.call(wrap.children, function (el) {
        var id = el.dataset && el.dataset.annId;
        if (!id) return;
        var hit = dismissed[id];
        if (hit) el.remove();
    });
    if (!wrap.children.length) wrap.remove();
}

// 拉取并展示多条公告（横幅全量堆叠；弹窗按顺序只弹第一条未读）
function checkAnnouncement() {
    // 被其它页面以 iframe 嵌入时不重复弹公告（window.__HEP_NO_ANNOUNCEMENT__）
    if (typeof window !== 'undefined' && window.__HEP_NO_ANNOUNCEMENT__) return;
    fetch(API_BASE + '/announcement')
        .then(function (r) { return r.json(); })
        .then(function (data) {
            var list = Array.isArray(data && data.announcements) ? data.announcements :
                       (data && data.announcement ? [data.announcement] : []);
            if (!list.length) return;
            var valid = list.filter(function (a) {
                var hasContent = !!(a.content && String(a.content).trim());
                var hasImages = !!(a.images && a.images.length);
                return hasContent || hasImages;
            });
            if (!valid.length) return;
            var dismissed = getDismissedMap();
            var banners = [];
            var firstModal = null;
            valid.forEach(function (a) {
                if (a.mode === 'modal') {
                    if (!firstModal && !isAnnDismissed(a, dismissed)) firstModal = a;
                } else {
                    if (!isAnnDismissed(a, dismissed)) banners.push(a);
                }
            });
            if (banners.length) showAnnouncementBanners(banners);
            if (firstModal) showAnnouncementModal(firstModal);
        })
        .catch(function () { /* 公告加载失败不影响正常使用 */ });
}

// 跨标签页同步：其他标签页关闭公告后本页同步移除
window.addEventListener('storage', function (e) {
    if (e.key === ANNOUNCE_DISMISS_KEY || e.key === '__DISMISSED_ANNOUNCEMENT__') {
        var m = document.getElementById('__announce_modal__');
        if (m && m.dataset && m.dataset.annId) {
            var dismissed = getDismissedMap();
            if (dismissed[m.dataset.annId]) m.remove();
        }
        tryShowNextBanner();
    }
});

// 所有引入 common.js 的页面：自动检查公告 + 启动版本更新机制（轮询 + SSE）
function __autostartCommonTasks__() {
    checkAnnouncement();
    try {
        startVersionPolling(45000);
        startVersionSSE();
    } catch (e) {}
}
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', __autostartCommonTasks__);
} else {
    __autostartCommonTasks__();
}

// ====== 生成类型偏好：条码 / 二维码（localStorage 记忆，跨生成页共享） ======
var CODE_FORMAT_KEY = '__CODE_FORMAT__';

function getCodeFormatDefault() {
    try {
        return localStorage.getItem(CODE_FORMAT_KEY) === 'qrcode' ? 'qrcode' : 'barcode';
    } catch (e) {
        return 'barcode';
    }
}

function setCodeFormatDefault(v) {
    try {
        localStorage.setItem(CODE_FORMAT_KEY, v === 'qrcode' ? 'qrcode' : 'barcode');
    } catch (e) { /* 忽略存储失败 */ }
}

// 根据当前偏好同步“二维码”复选框勾选状态
function refreshCodeFormatCheck() {
    var cb = document.getElementById('codeFormatCheck');
    if (!cb) return;
    cb.checked = getCodeFormatDefault() === 'qrcode';
}

// 初始化生成按钮旁的“二维码”复选框（须在 DOMContentLoaded 后调用）
function initCodeFormatCheck() {
    var cb = document.getElementById('codeFormatCheck');
    if (!cb || cb.__codeFormatCheckBound) return;
    cb.__codeFormatCheckBound = true;
    cb.addEventListener('change', function () {
        var mode = cb.checked ? 'qrcode' : 'barcode';
        setCodeFormatDefault(mode);
        if (typeof window.__codeFormatChanged__ === 'function') {
            try { window.__codeFormatChanged__(mode); } catch (e2) { /* 忽略回调异常 */ }
        }
    });
    refreshCodeFormatCheck();
}

// 把文本画成二维码 SVG 到指定容器；返回是否成功
function drawQrCode(container, text) {
    if (!container) return false;
    try {
        var qrFn = (typeof qrcode === 'function') ? qrcode : (window.qrcode || null);
        if (typeof qrFn !== 'function') return false;
        var qr = qrFn(0, 'M');
        qr.addData(String(text == null ? '' : text));
        qr.make();
        container.innerHTML = qr.createSvgTag({ scalable: true, margin: 1 });
        return true;
    } catch (e) {
        return false;
    }
}

// ====== 条码/二维码渲染（各生成页共用；依赖页面全局 dom 与 drawBarcode） ======
function showBarcodeAreaOnly() {
    if (dom.qrcodeArea) dom.qrcodeArea.style.display = 'none';
    if (dom.barcodeSvg) dom.barcodeSvg.style.display = '';
}

function showQrAreaOnly() {
    if (dom.qrcodeArea) dom.qrcodeArea.style.display = 'block';
    if (dom.barcodeSvg) dom.barcodeSvg.style.display = 'none';
}

// 按用户选择的类型绘制：条码(svg) ↔ 二维码(qrcodeArea)
function drawCode(content) {
    if (getCodeFormatDefault() === 'qrcode' && dom.qrcodeArea) {
        if (drawQrCode(dom.qrcodeArea, content)) {
            showQrAreaOnly();
            return;
        }
        // 二维码库加载失败：回退条码并同步偏好
        setCodeFormatDefault('barcode');
        refreshCodeFormatCheck();
        if (typeof showToast === 'function') showToast('二维码组件未加载，已切换为条码', 'warning');
    }
    showBarcodeAreaOnly();
    drawBarcode(content);
}

// 点击分段切换时，用上次的内容按新类型重绘
window.__codeFormatChanged__ = function () {
    var content = '';
    if (dom.barcodeCaption && dom.barcodeCaption.textContent) {
        content = dom.barcodeCaption.textContent;
    } else if (dom.codeInput && dom.codeInput.value.trim()) {
        content = dom.codeInput.value.trim();
    }
    if (content) drawCode(content);
};

// 上报条码生成统计
function reportBarcodeGenerated(barcode, name, type) {
    try {
        fetch(API_BASE + '/stats/barcode', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ barcode: barcode || '', name: name || '', type: type || 'standard' })
        }).catch(function() {});
    } catch (e) {}
}

