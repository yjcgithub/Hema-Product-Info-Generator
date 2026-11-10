// ==UserScript==
// @name         生产主管工作台 · 批次单增强（历史批次 / 拣货人员 / 滑道筛选）
// @namespace    hema-product-info-generator
// @version      1.0.0
// @description  在「批次单状态监控」中加入「历史批次」分页，以及拣货人员、对应滑道的本地筛选；历史批次来自本系统后端（设备授权后自动加载）
// @author       Hema Product Info Generator
// @match        https://portalpro.hemaos.com/pages/productionSupervisorWorkbench.html*
// @match        https://portalpro.hemaos.com/
// @match        https://portalpro.hemaos.com/?*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      api.yjmc.xyz
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
    'use strict';

    // ====== 配置 ======
    const DEFAULT_API_BASE = 'https://api.yjmc.xyz/api';
    const HISTORY_PAGE_SIZE = 100; // 历史批次每页条数（后端只归档刚消失的批次，前端分页）
    const HISTORY_TAB_COLOR = 'rgb(123,131,148)'; // 历史批次标签文字色（与原生分页一致）
    const HISTORY_TAB_ACTIVE_COLOR = 'rgb(78,126,245)'; // 选中「历史批次」时的文字色
    // 统计：前场/后场 × 待组包/组包中/待拣货/待拣未下/待拣已下/拣货中
    // optional 项（待拣未下 / 待拣已下）只在对应场次有数据时显示
    const STAT_STATUSES = [
        { code: 'waitingGrouped', label: '待组包' },
        { code: 'grouping', label: '组包中' },
        { code: 'toPick', label: '待拣货' },
        { code: 'toPickUnPush', label: '待拣未下', optional: true },
        { code: 'toPickPushed', label: '待拣已下', optional: true },
        { code: 'picking', label: '拣货中' }
    ];
    const HISTORY_REFRESH_MS = 60000;
    const STATUS_POLL_MS = 5000;

    // 状态文案与圆点颜色（与上游 / 本系统 light 主题一致）
    const STATUS_TEXT = {
        waitingGrouped: '待组包',
        toPick: '待拣货',
        picking: '拣货中',
        picked: '拣货完成',
        toPackage: '待打包',
        packaging: '打包中',
        outStoreWaiting: '未过机',
        cancel: '已取消'
    };
    const STATUS_COLOR = {
        waitingGrouped: '#d99c34',
        toPick: '#d99c34',
        picking: '#4e7ef5',
        picked: '#52c41a',
        toPackage: '#d99c34',
        packaging: '#4e7ef5',
        outStoreWaiting: '#46cf9f',
        cancel: '#ff7161'
    };

    const state = {
        apiBase: String(GM_getValue('hep_api_base', DEFAULT_API_BASE) || DEFAULT_API_BASE).replace(/\/+$/, ''),
        deviceId: '',
        code: '',
        authorized: false,
        picker: '',
        packer: '',
        orderNo: '',
        tunnel: '',
        historyMode: false,
        history: [],
        historyAt: 0,
        historyPage: 1,
        historyPageSize: HISTORY_PAGE_SIZE,
        historyTotal: 0,
        historyPages: 1,
        loadingHistory: false,
        orders: [],
        orderMap: {},
        ordersAt: 0,
        loadingOrders: false,
        // 拣货状态监控统计（上游各拣货分区 × 状态单数，见 /batch/pick-status）
        pickStats: null,
        pickStatsAt: 0,
        loadingPickStats: false,
        started: false,
        dark: false,
        options: {
            history: GM_getValue('hep_history_enabled', true) !== false,
            // 秒级走时：剩余时间每秒倒计时、作业/打包时长每秒正计时；关掉则只跟随 30 秒一次的数据刷新
            live: GM_getValue('hep_live_tick', true) !== false
        },
        // 登录态失效后自动关闭历史批次：需用户手动开启才会恢复
        historyAutoOff: GM_getValue('hep_history_auto_off', false) === true,
        detailNo: '',
        detailStatus: '',
        details: {},
        pollTimer: null,
        syncTimer: null,
        lastError: ''
    };

    // 当前脚本实例标识：多个框架各跑一份时，设置卡只由「挂载它的实例」刷新
    const INSTANCE_ID = randHex(8);

    // ====== 工具 ======
    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function txt(el) {
        return (el && el.textContent || '').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 1416'58"（分钟位补零，与上游原生展示一致：02'45" / 09'14" / 75'29"）
    function formatOptTime(sec) {
        if (sec == null || isNaN(sec)) return '--';
        const total = Math.max(0, Math.round(Number(sec)));
        return pad2(Math.floor(total / 60)) + "'" + pad2(total % 60) + '"';
    }

    // 剩余时间（可为负：负值表示已超时，带 - 前缀）
    function formatRemain(sec) {
        if (sec == null || isNaN(sec)) return '--';
        const total = Math.round(Math.abs(Number(sec)));
        const text = pad2(Math.floor(total / 60)) + "'" + pad2(total % 60) + '"';
        return Number(sec) < 0 ? '-' + text : text;
    }

    // 仅改文本节点，避免触发 childList 观察（不打断原生渲染）
    // 注意：站点用 React 15，动态文本会渲染成 <!-- react-text -->文本<!-- /react-text -->。
    // 直接写 textContent 会把注释标记一起删掉，站点下次渲染时会在 replaceDelimitedText 里抛错
    // （Cannot read properties of null (reading 'firstChild')），因此这里只改已有文本节点。
    function setText(node, text) {
        if (!node) return;
        const kids = node.childNodes;
        let firstText = null;
        for (let i = 0; i < kids.length; i++) {
            if (kids[i].nodeType !== 3) continue;
            if (!firstText) {
                firstText = kids[i];
                if (firstText.nodeValue !== text) firstText.nodeValue = text;
            } else if (kids[i].nodeValue) {
                kids[i].nodeValue = '';
            }
        }
        if (firstText) return;
        // 没有文本节点（React 注释标记之间为空）：插到第一个注释标记之后，保持标记成对
        for (let i = 0; i < kids.length; i++) {
            if (kids[i].nodeType === 8) {
                node.insertBefore(document.createTextNode(text), kids[i].nextSibling);
                return;
            }
        }
        // 有元素子节点（如进度条）时不动，避免整段重建原生结构
        if (node.children && node.children.length) return;
        node.textContent = text;
    }

    // 11-06 19:35:20
    function formatDateTime(ts) {
        if (!ts) return '--';
        const d = new Date(Number(ts));
        return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
            pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function formatTime(ts) {
        if (!ts) return '--';
        const d = new Date(Number(ts));
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function randHex(len) {
        let s = '';
        while (s.length < len) s += Math.random().toString(16).slice(2);
        return s.slice(0, len);
    }

    function statusColor(code) {
        return STATUS_COLOR[code] || '#8c8c8c';
    }

    function statusTextOf(it) {
        return it.statusText || STATUS_TEXT[it.status] || it.status || '--';
    }

    // 合流情况：优先上游 mergeType（back / front / hang），缺失时按分区名推断
    function mergeInfo(it) {
        const type = String((it && it.mergeType) || '');
        if (type === 'back') return { label: '纯后场', cls: 'back' };
        if (type === 'front') return { label: '纯前场', cls: 'front' };
        if (type === 'hang') return { label: '合流', cls: 'hang' };
        const names = (it.containers || []).map(function (c) { return c.partitionName || ''; }).join(' ');
        if (!names) return { label: '--', cls: '' };
        const hasFront = names.indexOf('前场') >= 0;
        const hasBack = names.indexOf('后场') >= 0;
        if (hasFront && hasBack) return { label: '合流', cls: 'hang' };
        if (hasFront) return { label: '纯前场', cls: 'front' };
        if (hasBack) return { label: '纯后场', cls: 'back' };
        return { label: '--', cls: '' };
    }

    // 任务组编号（20005ZB261105000021 → 组021）
    function groupTag(no) {
        const m = /(\d{3})$/.exec(String(no || ''));
        return m ? '组' + m[1] : '';
    }

    // ====== 后端接口（GM_xmlhttpRequest 绕过 CORS） ======
    function apiRequest(method, path, body) {
        return new Promise(function (resolve, reject) {
            const headers = { 'X-Device-Id': state.deviceId };
            if (body) headers['Content-Type'] = 'application/json';
            GM_xmlhttpRequest({
                method: method,
                url: state.apiBase + path,
                headers: headers,
                data: body ? JSON.stringify(body) : undefined,
                timeout: 15000,
                onload: function (r) {
                    let data = null;
                    try { data = JSON.parse(r.responseText); } catch (e) { /* 非 JSON */ }
                    if ((r.status === 401 || r.status === 403) && data) {
                        if (data.code === 'device-unauthorized' || data.code === 'device-required') {
                            state.authorized = false;
                            paintChip();
                            startStatusPolling();
                        }
                    }
                    resolve(data || { success: false, message: '接口返回异常（HTTP ' + r.status + '）' });
                },
                onerror: function () { reject(new Error('网络错误')); },
                ontimeout: function () { reject(new Error('请求超时')); }
            });
        });
    }

    function ensureDevice() {
        state.deviceId = String(GM_getValue('hep_device_id', '') || '');
        if (!state.deviceId) {
            state.deviceId = 'dev-' + randHex(32);
            GM_setValue('hep_device_id', state.deviceId);
        }
        apiRequest('POST', '/device-auth/claim', { deviceId: state.deviceId })
            .then(function (d) {
                if (!d || !d.success) throw new Error((d && d.message) || '获取本机识别码失败');
                state.code = String(d.code || '');
                state.authorized = d.authorized === true;
                paintChip();
                if (state.authorized) {
                    loadHistory();
                    loadOrders();
                    loadPickStats();
                } else {
                    startStatusPolling();
                }
            })
            .catch(function (err) {
                state.lastError = err.message || '';
                paintChip(state.lastError);
                startStatusPolling();
            });
    }

    function startStatusPolling() {
        if (state.pollTimer) return;
        state.pollTimer = setInterval(function () {
            if (!state.deviceId) return;
            if (state.authorized) {
                clearInterval(state.pollTimer);
                state.pollTimer = null;
                return;
            }
            apiRequest('GET', '/device-auth/status?deviceId=' + encodeURIComponent(state.deviceId))
                .then(function (d) {
                    if (!d || !d.success) return;
                    state.code = String(d.code || state.code || '');
                    if (d.authorized === true) {
                        state.authorized = true;
                        paintChip();
                        loadHistory();
                        loadOrders();
                        loadPickStats();
                        clearInterval(state.pollTimer);
                        state.pollTimer = null;
                        if (state.historyMode) renderHistory();
                    } else {
                        paintChip();
                    }
                })
                .catch(function () { /* 忽略轮询错误 */ });
        }, STATUS_POLL_MS);
    }

    // ====== 登录态失效：自动关闭历史批次（需手动开启才恢复） ======
    function isAuthError(d) {
        if (!d) return false;
        // disabled：后端因 cookie 失效超过 1 天已关闭获取
        if (d.reason === 'auth' || d.reason === 'cookie' || d.reason === 'disabled') return true;
        const msg = String(d.message || '');
        return msg.indexOf('未登录') >= 0 || msg.indexOf('登录态') >= 0;
    }

    // ====== cookie 失效自愈：复用宿主脚本的「读取浏览器 Cookie → 上传后端」 ======
    // 上游批次接口地址：按它读取浏览器真正会发送的 Cookie（含 HttpOnly / 分区 Cookie）
    const BATCH_COOKIE_URL = 'https://production-board.hemaos.com/production/workbench/getPackageOrderBatchList';
    let cookieRecoverAt = 0;
    let cookieRecovering = false;

    function findCookieApi() {
        try { if (window.__HPS_COOKIE_API__) return window.__HPS_COOKIE_API__; } catch (e) { /* 忽略 */ }
        try { if (window.top && window.top.__HPS_COOKIE_API__) return window.top.__HPS_COOKIE_API__; } catch (e) { /* 忽略 */ }
        try {
            const win = window.top || window;
            const frames = win.frames || [];
            for (let i = 0; i < frames.length; i++) {
                const api = frames[i] && frames[i].__HPS_COOKIE_API__;
                if (api) return api;
            }
        } catch (e) { /* 跨域忽略 */ }
        return null;
    }

    /**
     * 尝试用浏览器 Cookie 恢复后端登录态（1 小时最多一次，成功后自动重拉数据）
     * @param {(ok:boolean, skipped?:boolean)=>void} [done] skipped=true 表示节流中/正在尝试，没有真正失败
     */
    function tryRecoverCookie(done) {
        const finish = function (ok, skipped) {
            if (!done) return;
            try { done(!!ok, !!skipped); } catch (e) { /* 忽略回调异常 */ }
        };
        if (cookieRecovering) return finish(false, true);
        if (Date.now() - cookieRecoverAt < 3600000) return finish(false, true);
        const api = findCookieApi();
        if (!api || !api.captureAndSave) return finish(false, false);
        cookieRecovering = true;
        cookieRecoverAt = Date.now();
        console.info('[批次增强] 检测到 cookie 失效，尝试读取浏览器 cookie 并上传后端…');
        api.captureAndSave(BATCH_COOKIE_URL, function (ok, msg) {
            cookieRecovering = false;
            console.info('[批次增强] cookie 自动恢复' + (ok ? '成功，重新拉取数据' : '失败：' + (msg || '未知原因')));
            if (ok) {
                setTimeout(function () {
                    if (!state.authorized) return;
                    loadOrders(true);
                    loadPickStats(true);
                    if (state.options.history) loadHistory(1);
                }, 1500);
            }
            finish(!!ok, false);
        });
    }

    function disableHistoryByAuth(msg) {
        if (state.historyAutoOff && !state.options.history) return;
        state.historyAutoOff = true;
        GM_setValue('hep_history_auto_off', true);
        state.options.history = false;
        GM_setValue('hep_history_enabled', false);
        if (state.historyMode) setHistoryMode(false);
        state.lastError = msg || '登录态失效';
        console.warn('[批次增强] 登录态失效，已自动关闭历史批次（需手动开启）：' + state.lastError);
        paintSettings();
    }

    // 历史批次：后端分页（筛选条件随请求下发，一次只取当前页）
    function historyQuery(page) {
        const q = ['page=' + page, 'pageSize=' + state.historyPageSize];
        const pk = state.picker.trim();
        const bw = state.packer.trim();
        const no = state.orderNo.trim();
        const tk = state.tunnel.trim();
        if (pk) q.push('picker=' + encodeURIComponent(pk));
        if (bw) q.push('packer=' + encodeURIComponent(bw));
        if (no) q.push('orderNo=' + encodeURIComponent(no));
        if (tk) q.push('tunnel=' + encodeURIComponent(tk));
        return '/batch/history?' + q.join('&');
    }

    function loadHistory(page) {
        if (!state.authorized || state.loadingHistory || !state.options.history) return;
        if (page) state.historyPage = page;
        state.loadingHistory = true;
        if (state.historyMode) renderHistory();
        apiRequest('GET', historyQuery(state.historyPage))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success) return;
                state.history = Array.isArray(d.items) ? d.items : [];
                state.historyTotal = Number(d.total) || 0;
                state.historyPages = Math.max(1, Number(d.pages) || 1);
                state.historyPage = Math.max(1, Number(d.page) || 1);
                state.historyAt = Date.now();
                updateTabLabel();
                if (state.historyMode) renderHistory();
            })
            .catch(function (err) {
                state.lastError = err.message || '';
                console.warn('[批次增强] 历史批次加载失败：' + state.lastError);
            })
            .then(function () {
                state.loadingHistory = false;
                if (state.historyMode) renderHistory();
            });
    }

    // 筛选变化后延迟请求（避免逐字输入触发多次请求）
    let historyFilterTimer = null;
    function loadHistoryFiltered() {
        if (!state.historyMode) return;
        if (historyFilterTimer) clearTimeout(historyFilterTimer);
        historyFilterTimer = setTimeout(function () {
            historyFilterTimer = null;
            if (state.historyMode) loadHistory(1);
        }, 300);
    }

    // ====== 在途批次数据（供原生表格时间列使用） ======
    function loadOrders(force) {
        if (!state.authorized || state.loadingOrders) return;
        state.loadingOrders = true;
        apiRequest('GET', '/batch/orders' + (force ? '?refresh=1' : ''))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) {
                    // 先尝试用浏览器 cookie 自愈；真正失败才关闭历史批次
                    tryRecoverCookie(function (ok, skipped) {
                        if (!ok && !skipped) disableHistoryByAuth(d.message);
                    });
                    return;
                }
                if (!d || !d.success || !Array.isArray(d.items)) return;
                const map = {};
                d.items.forEach(function (it) {
                    if (it && it.batchOrderNo) map[String(it.batchOrderNo)] = it;
                });
                state.orders = d.items;
                state.orderMap = map;
                state.ordersAt = fetchBaseline(d.fetchedAt);
                const root = cardRoot();
                if (root) applyTimeCells(root);
            })
            .catch(function () { /* 忽略时间列刷新失败 */ })
            .then(function () { state.loadingOrders = false; });
    }

    // ====== 拣货状态监控（与工作台「拣货状态监控」面板同源） ======
    let lastPickStatsClickAt = 0; // 手动刷新节流：5 秒内只允许一次
    // 手动刷新时统计条右侧的气泡圈（加载指示）
    function setStatSpinning(on) {
        const spin = document.getElementById('hep-stat-spin');
        if (spin) spin.classList.toggle('on', !!on);
    }
    function loadPickStats(force) {
        if (!state.authorized || state.loadingPickStats) return;
        state.loadingPickStats = true;
        if (force) setStatSpinning(true);
        // force：跳过服务端 10 秒缓存，手动刷新时使用
        apiRequest('GET', '/batch/pick-status' + (force ? '?refresh=1' : ''))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success || !d.totals) return;
                state.pickStats = d.totals;
                state.pickStatsAt = Number(d.fetchedAt) || Date.now();
                const root = cardRoot();
                if (root) renderStatBar(root);
            })
            .catch(function () { /* 忽略统计刷新失败 */ })
            .then(function () {
                state.loadingPickStats = false;
                if (force) setStatSpinning(false);
            });
    }

    // ====== 授权状态（只在设置面板展示，不再显示右下角徽标） ======
    function paintChip() {
        paintSettings();
    }

    // ====== 重新申请本机授权 ======
    function resetDevice(silent) {
        GM_setValue('hep_device_id', '');
        state.history = [];
        state.orders = [];
        state.orderMap = {};
        state.ordersAt = 0;
        state.pickStats = null;
        state.pickStatsAt = 0;
        state.authorized = false;
        state.code = '';
        state.deviceId = '';
        paintChip();
        if (state.started) ensureDevice();
        if (!silent) alert('已重新申请识别码，请查看右下角提示并在后台授权');
    }

    // ====== 设置面板（并入底座脚本的「条形码设置」） ======
    let hepSettings = null;

    // 跨 iframe 暴露状态 / 操作：设置面板可能和批次模块不在同一个文档
    function exposeApi() {
        try {
            window.__HEP_BATCH_API__ = {
                status: function () {
                    return {
                        started: !!state.started,
                        code: state.code,
                        authorized: state.authorized,
                        apiBase: state.apiBase,
                        options: { history: !!state.options.history, live: !!state.options.live },
                        historyAutoOff: !!state.historyAutoOff
                    };
                },
                setOptions: function (patch) {
                    if (!patch) return false;
                    let changed = false;
                    if (typeof patch.history === 'boolean' && patch.history !== state.options.history) {
                        state.options.history = patch.history;
                        GM_setValue('hep_history_enabled', patch.history);
                        // 手动开启：清除「登录态失效自动关闭」标记
                        if (patch.history) {
                            state.historyAutoOff = false;
                            GM_setValue('hep_history_auto_off', false);
                        }
                        if (!patch.history && state.historyMode) setHistoryMode(false);
                        changed = true;
                    }
                    // 秒级走时：关闭时立刻把三列还原成原生文本并摘掉标记，改由页面原生刷新
                    if (typeof patch.live === 'boolean' && patch.live !== state.options.live) {
                        state.options.live = patch.live;
                        GM_setValue('hep_live_tick', patch.live);
                        if (!patch.live) restoreNativeCells(cardRoot());
                        changed = true;
                    }
                    if (changed && state.started) {
                        sync();
                        if (state.historyMode) renderHistory();
                        if (state.options.history) loadHistory();
                    }
                    return changed;
                },
                setBase: function (v) {
                    const base = String(v || '').trim().replace(/\/+$/, '');
                    if (!base || base === state.apiBase) return false;
                    state.apiBase = base;
                    GM_setValue('hep_api_base', base);
                    state.authorized = false;
                    state.code = '';
                    paintChip();
                    if (state.started) ensureDevice();
                    return true;
                },
                reset: function () {
                    resetDevice(true);
                    return true;
                }
            };
        } catch (e) { /* 忽略 */ }
    }

    // 找到真正接管批次页的那个实例（本窗口或同源子/父框架）
    function findActiveApi() {
        try {
            if (window.__HEP_BATCH_API__ && window.__HEP_BATCH_API__.status().started) return window.__HEP_BATCH_API__;
        } catch (e) { /* 忽略 */ }
        let top = window;
        try { top = window.top || window; } catch (e) { top = window; }
        function scan(win, depth) {
            if (!win || depth > 3) return null;
            try {
                if (win !== window && win.__HEP_BATCH_API__ && win.__HEP_BATCH_API__.status().started) return win.__HEP_BATCH_API__;
            } catch (e) { /* 跨域忽略 */ }
            let frames;
            try { frames = win.frames; } catch (e) { return null; }
            for (let i = 0; i < frames.length; i++) {
                const found = scan(frames[i], depth + 1);
                if (found) return found;
            }
            return null;
        }
        const found = scan(top, 0);
        if (found) return found;
        try { return window.__HEP_BATCH_API__ || null; } catch (e) { return null; }
    }

    function buildSettings() {
        const box = document.createElement('div');
        box.id = 'hep-settings';
        box.className = 'hep-set';
        box.innerHTML =
            '<div class="hep-set-head">' +
            '<span class="hep-set-title">批次单增强</span>' +
            '<span class="hep-set-badge" id="hep-auth-text">—</span>' +
            '</div>' +
            '<div class="hep-set-opts">' +
            '<label class="hep-set-opt">' +
            '<span class="hep-set-label">历史批次</span>' +
            '<span class="hep-switch"><input type="checkbox" id="hep-opt-history"><i></i></span>' +
            '</label>' +
            '<label class="hep-set-opt" title="剩余时间每秒倒计时、作业 / 打包时长每秒正计时；只改数字，不动进度条">' +
            '<span class="hep-set-label">秒级走时</span>' +
            '<span class="hep-switch"><input type="checkbox" id="hep-opt-live"><i></i></span>' +
            '</label>' +
            '</div>' +
            '<div class="hep-set-info">' +
            '<span class="hep-set-k">识别码</span>' +
            '<span class="hep-set-code" id="hep-device-code">—</span>' +
            '</div>' +
            '<div class="hep-set-actions">' +
            '<button type="button" id="hep-device-reset" class="hep-set-reset">重新申请授权</button>' +
            '</div>' +
            '<div id="hep-set-note" class="hep-set-note"></div>' +
            '<div class="hep-set-note hep-set-foot">历史批次每天 04:00 由后端清空</div>';

        box.querySelector('#hep-device-reset').addEventListener('click', function () {
            const api = findActiveApi();
            if (api && api.status().started) {
                api.reset();
            } else {
                GM_setValue('hep_device_id', '');
                state.deviceId = '';
                state.code = '';
                state.authorized = false;
            }
            paintSettings();
        });

        // 功能开关：历史批次 / 秒级走时
        const historyBox = box.querySelector('#hep-opt-history');
        const liveBox = box.querySelector('#hep-opt-live');
        function applyOptions() {
            const patch = { history: !!historyBox.checked, live: !!liveBox.checked };
            const api = findActiveApi();
            // 只要存在批次模块就交给它保存（不限「已启动」，否则开关只改了界面、没落盘）
            if (api && api.setOptions) {
                api.setOptions(patch);
            } else {
                state.options.history = patch.history;
                GM_setValue('hep_history_enabled', patch.history);
                if (patch.history) {
                    state.historyAutoOff = false;
                    GM_setValue('hep_history_auto_off', false);
                }
                state.options.live = patch.live;
                GM_setValue('hep_live_tick', patch.live);
                if (!patch.live) restoreNativeCells(cardRoot());
            }
            paintSettings();
        }
        historyBox.addEventListener('change', applyOptions);
        liveBox.addEventListener('change', applyOptions);
        return box;
    }

    function paintSettings() {
        if (!hepSettings || !hepSettings.parentNode) return;
        // 顶层壳页面与工作台 iframe 会各跑一份脚本：只允许「挂载设置卡的实例」刷新，
        // 否则两个实例会交替写入提示语，出现「修改将在打开后生效」与清空说明来回闪烁。
        // 原挂载者失联（如 iframe 刷新）超过 8 秒后由仍在运行的实例接管。
        const owner = hepSettings.getAttribute('data-hep-owner');
        if (owner && owner !== INSTANCE_ID) {
            const ownerAt = Number(hepSettings.getAttribute('data-hep-owner-at')) || 0;
            if (Date.now() - ownerAt < 8000) return;
        }
        hepSettings.setAttribute('data-hep-owner', INSTANCE_ID);
        hepSettings.setAttribute('data-hep-owner-at', String(Date.now()));
        const api = findActiveApi();
        const st = api ? api.status() : { started: false, code: state.code, authorized: state.authorized, apiBase: state.apiBase };
        const auth = hepSettings.querySelector('#hep-auth-text');
        if (auth) {
            auth.textContent = st.authorized ? '已授权' : '未授权';
            auth.style.color = st.authorized ? '#047857' : '#b45309';
            auth.style.background = st.authorized ? '#ecfdf5' : '#fffbeb';
        }
        const codeEl = hepSettings.querySelector('#hep-device-code');
        if (codeEl) codeEl.textContent = st.code || '—';
        const note = hepSettings.querySelector('#hep-set-note');
        if (note) {
            const autoOff = st.historyAutoOff !== undefined
                ? st.historyAutoOff
                : (GM_getValue('hep_history_auto_off', false) === true);
            if (autoOff) {
                note.textContent = '登录态失效，历史批次已自动关闭，需手动勾选「历史批次」恢复';
            } else {
                note.textContent = st.started ? '' : '未打开批次单页面时，修改将在打开后生效';
            }
        }
        // 开关状态以 GM 存储为准：跨框架共享，避免其他框架的旧状态把勾选状态刷回去
        const hisBox = hepSettings.querySelector('#hep-opt-history');
        if (hisBox) hisBox.checked = GM_getValue('hep_history_enabled', true) !== false;
        const liveBox = hepSettings.querySelector('#hep-opt-live');
        if (liveBox) liveBox.checked = GM_getValue('hep_live_tick', true) !== false;
    }

    // 同源文档集合（顶层壳页面 + 各层 iframe），用于把设置卡并入宿主的「条码设置」面板
    function sameOriginDocs() {
        const docs = [];
        function add(win, depth) {
            if (!win || depth > 3) return;
            let doc = null;
            try { doc = win.document; } catch (e) { return; }
            if (!doc || docs.indexOf(doc) >= 0) return;
            docs.push(doc);
            let frames = null;
            try { frames = win.frames; } catch (e) { return; }
            for (let i = 0; frames && i < frames.length; i++) add(frames[i], depth + 1);
        }
        let topWin = window;
        try { topWin = window.top || window; } catch (e) { topWin = window; }
        add(topWin, 0);
        if (docs.indexOf(document) < 0) docs.push(document);
        return docs;
    }

    function findHostPanel() {
        const docs = sameOriginDocs();
        for (let i = 0; i < docs.length; i++) {
            try {
                const panel = docs[i].getElementById('tm-config-panel');
                const saveBtn = docs[i].getElementById('saveConfigBtn');
                if (panel && saveBtn) return { doc: docs[i], panel: panel, saveBtn: saveBtn };
            } catch (e) { /* 跨域忽略 */ }
        }
        return null;
    }

    function mountSettings() {
        const host = findHostPanel();
        if (!host) return false;
        const row = host.saveBtn.parentNode;
        const body = row && row.parentNode;
        if (!body) return false;
        if (hepSettings && hepSettings.parentNode === body) return true;
        // 另有实例已挂过设置卡：直接复用，避免出现两张「批次增强」
        const existed = body.querySelector('.hep-set');
        if (existed) {
            hepSettings = existed;
            paintSettings();
            return true;
        }
        if (!hepSettings) hepSettings = buildSettings();
        injectCss(host.doc); // 跨文档挂载时宿主文档也需要一份样式
        body.insertBefore(hepSettings, row);
        hepSettings.setAttribute('data-hep-owner', INSTANCE_ID); // 挂载者负责刷新设置卡
        hepSettings.setAttribute('data-hep-owner-at', String(Date.now()));
        // 多个框架的实例可能同时挂载：只保留一张设置卡
        const cards = body.querySelectorAll('.hep-set');
        if (cards.length > 1) {
            for (let i = 1; i < cards.length; i++) {
                if (cards[i] !== hepSettings && cards[i].parentNode) {
                    cards[i].parentNode.removeChild(cards[i]);
                }
            }
            if (hepSettings !== cards[0] && cards[0].parentNode) {
                if (hepSettings.parentNode) hepSettings.parentNode.removeChild(hepSettings);
                hepSettings = cards[0];
            }
        }
        // 已并入宿主面板：移除浮动设置入口与浮层
        const floatBox = document.getElementById('hep-settings-float');
        if (floatBox && floatBox.parentNode) floatBox.parentNode.removeChild(floatBox);
        const floatBtn = document.getElementById('hep-settings-btn');
        if (floatBtn && floatBtn.parentNode) floatBtn.parentNode.removeChild(floatBtn);
        paintSettings();
        return true;
    }

    // 本页（及同源框架）没有宿主设置面板时，右下角提供「批次设置」浮动入口
    function toggleFloatingSettings() {
        let box = document.getElementById('hep-settings-float');
        if (!box) {
            box = document.createElement('div');
            box.id = 'hep-settings-float';
            box.className = 'hep-set-float';
            if (!hepSettings) hepSettings = buildSettings();
            box.appendChild(hepSettings);
            document.body.appendChild(box);
            paintSettings();
        }
        box.style.display = box.style.display === 'block' ? 'none' : 'block';
    }

    function ensureSettingsButton() {
        if (!state.started) return;
        const existing = document.getElementById('hep-settings-btn');
        const floatBox = document.getElementById('hep-settings-float');
        if (findHostPanel()) {
            // 宿主「条码设置」面板存在（可能在其他同源框架里）：设置卡并入面板，不再显示第二个按钮
            if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
            if (floatBox && floatBox.parentNode) floatBox.parentNode.removeChild(floatBox);
            return;
        }
        if (existing) return;
        const btn = document.createElement('button');
        btn.id = 'hep-settings-btn';
        btn.type = 'button';
        btn.className = 'hep-set-btn';
        btn.textContent = '批次设置';
        btn.addEventListener('click', toggleFloatingSettings);
        document.body.appendChild(btn);
    }

    // ====== 定位「批次单状态监控」卡片 ======
    function cardRoot() {
        const nodes = Array.prototype.slice.call(document.querySelectorAll('div,span'))
            .filter(function (el) { return txt(el) === '批次单状态监控'; });
        if (!nodes.length) return null;
        let leaf = nodes[0];
        nodes.forEach(function (el) {
            if (el.querySelectorAll('*').length <= leaf.querySelectorAll('*').length) leaf = el;
        });
        let el = leaf;
        while (el && !el.querySelector('table')) el = el.parentElement;
        return el;
    }

    // 快速判断当前文档是否已渲染出批次表（避免在门户首页做全量扫描）
    function hasBatchTable() {
        return !!document.querySelector('.next-table-header');
    }

    // ====== 深色模式 ======
    function bgLum(el) {
        if (!el) return null;
        try {
            const bg = getComputedStyle(el).backgroundColor || '';
            const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(bg);
            if (!m) return null;
            const a = m[4] == null ? 1 : Number(m[4]);
            if (a < 0.5) return null; // 透明背景忽略，继续向上找
            return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
        } catch (e) { return null; }
    }

    // 优先看页面主题标记，其次按卡片所在区域的实际背景亮度判断
    function isDarkTheme(root) {
        try {
            const flags = [
                document.documentElement.getAttribute('data-theme') || '',
                (document.documentElement.className || '').replace(/\bhep-dark\b/g, ''), // 排除我们自己加的类
                document.body ? (document.body.getAttribute('data-theme') || '') : '',
                document.body ? String(document.body.className || '').replace(/\bhep-dark\b/g, '') : ''
            ].join(' ').toLowerCase();
            if (/(^|[\s_-])(dark|night)([\s_-]|$)/.test(flags)) return true;
        } catch (e) { /* 忽略 */ }
        let el = root || cardRoot() || document.body;
        for (let i = 0; el && i < 12; i++) {
            const lum = bgLum(el);
            if (lum != null) return lum < 0.45;
            el = el.parentElement;
        }
        const bodyLum = bgLum(document.body);
        return bodyLum != null && bodyLum < 0.45;
    }

    function applyTheme(root) {
        let dark = false;
        try { dark = isDarkTheme(root); } catch (e) { dark = false; }
        if (dark === state.dark) return;
        state.dark = dark;
        document.documentElement.classList.toggle('hep-dark', dark);
        // 主题切换后原生输入框样式会变，延后一拍重新同步
        lastInputStyle = '';
        setTimeout(function () { applyNativeInputStyle(cardRoot()); }, 300);
    }

    function headerCells(root) {
        const table = root.querySelector('.next-table-header table');
        return table ? Array.prototype.slice.call(table.querySelectorAll('th')) : [];
    }

    function nativeTable(root) {
        const ths = headerCells(root);
        for (let i = 0; i < ths.length; i++) {
            if (txt(ths[i]) === '批次/波次单号') return ths[i].closest('table');
        }
        return null;
    }

    // 原生表格外层容器（.next-loading-component）
    function nativeWrapper(root) {
        const t = nativeTable(root);
        if (!t) return null;
        const nt = t.closest('.next-table');
        return nt ? (nt.parentElement || nt) : t;
    }

    function bodyRows(root) {
        return Array.prototype.slice.call(root.querySelectorAll('.next-table-body tr'))
            .filter(function (tr) {
                if (tr.closest('#hep-history')) return false;
                if (tr.querySelector('th')) return false;
                if (tr.querySelector('.next-table-empty')) return false;
                return tr.querySelectorAll('td').length > 0;
            });
    }

    // ====== 原生筛选（拣货人员 / 对应滑道，本地过滤 DOM 行） ======
    function injectFilters(root) {
        if (root.querySelector('.hep-fields')) return;
        const dur = root.querySelector('input[placeholder="请输入整数"]');
        if (!dur) return;
        // 找到「时长输入框」所在的表单项，插到其后紧跟的「分钟」标签之后，避免打断原生分组
        let item = dur;
        while (item && item.parentElement && String(item.className).indexOf('Item-') < 0) {
            item = item.parentElement;
        }
        let anchor = item;
        if (item && item.nextElementSibling && txt(item.nextElementSibling) === '分钟') {
            anchor = item.nextElementSibling;
        }
        // 复用原生「批次/波次单号」输入框（页面上已有 #filterBatchOrderNo，不再重复造一个）
        const nativeOrder = root.querySelector('#filterBatchOrderNo') ||
            Array.prototype.slice.call(root.querySelectorAll('input')).filter(function (el) {
                const ph = String(el.getAttribute('placeholder') || '').replace(/\s+/g, '');
                return ph.indexOf('批次/波次单号') >= 0;
            })[0] || null;
        const holder = document.createElement('span');
        holder.className = 'hep-fields';
        holder.innerHTML =
            '<input class="hep-input" id="hep-picker" placeholder="拣货员" autocomplete="off">' +
            '<input class="hep-input" id="hep-packer" placeholder="打包人" autocomplete="off">' +
            (nativeOrder ? '' : '<input class="hep-input" id="hep-order-no" placeholder="批次/波次单号" autocomplete="off" data-hep-width="132">') +
            '<input class="hep-input" id="hep-tunnel" placeholder="对应滑道" autocomplete="off">' +
            '<button type="button" class="hep-clear-btn" id="hep-clear-filter">清空筛选</button>';
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(holder, anchor.nextSibling);
        } else {
            return;
        }
        const picker = holder.querySelector('#hep-picker');
        const packer = holder.querySelector('#hep-packer');
        const orderNo = nativeOrder || holder.querySelector('#hep-order-no');
        const tunnel = holder.querySelector('#hep-tunnel');
        picker.value = state.picker;
        packer.value = state.packer;
        if (nativeOrder) state.orderNo = orderNo.value || '';
        else orderNo.value = state.orderNo;
        tunnel.value = state.tunnel;
        const onFilterInput = function (el, key) {
            return function () {
                state[key] = el.value;
                state.historyPage = 1;
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            };
        };
        picker.addEventListener('input', onFilterInput(picker, 'picker'));
        packer.addEventListener('input', onFilterInput(packer, 'packer'));
        orderNo.addEventListener('input', onFilterInput(orderNo, 'orderNo'));
        tunnel.addEventListener('input', onFilterInput(tunnel, 'tunnel'));
        // 清空筛选：四个条件一起重置，并重新拉取历史批次
        const clearBtn = holder.querySelector('#hep-clear-filter');
        if (clearBtn) {
            clearBtn.addEventListener('click', function (e) {
                e.preventDefault();
                picker.value = '';
                packer.value = '';
                orderNo.value = '';
                tunnel.value = '';
                state.picker = '';
                state.packer = '';
                state.orderNo = '';
                state.tunnel = '';
                state.historyPage = 1;
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            });
        }
        // 悬停 / 聚焦：仅当前框高亮（与原生输入框一致）；原生的单号框保持原生样式
        [picker, packer, tunnel].concat(nativeOrder ? [] : [orderNo]).forEach(function (el) {
            el.addEventListener('mouseenter', function () {
                el.dataset.hepHover = '1';
                el.style.borderColor = '#4e7ef5';
                el.style.boxShadow = '0 0 0 2px rgba(78,126,245,.12)';
            });
            el.addEventListener('mouseleave', function () {
                el.removeAttribute('data-hep-hover');
                if (document.activeElement !== el) {
                    el.style.borderColor = inputBaseBorderColor;
                    el.style.boxShadow = inputBaseShadow;
                }
            });
            el.addEventListener('focus', function () {
                el.style.borderColor = '#4e7ef5';
                el.style.boxShadow = '0 0 0 2px rgba(78,126,245,.12)';
            });
            el.addEventListener('blur', function () {
                if (!el.dataset.hepHover) {
                    el.style.borderColor = inputBaseBorderColor;
                    el.style.boxShadow = inputBaseShadow;
                }
            });
        });
        applyNativeInputStyle(root);
        applyNativeButtonStyle(root);
    }

    function applyNativeFilter(root) {
        if (!root) return;
        const ths = headerCells(root);
        const heads = ths.map(txt);
        const personIdx = [];
        const packerIdx = [];
        const orderIdx = [];
        const tunnelIdx = [];
        heads.forEach(function (h, i) {
            // 拣货员只看拣货相关列；打包人单独一列，互不串味
            if (h === '拣货中' || h === '待拣货' || h === '当前作业人' || h === '对应拣货容器') personIdx.push(i);
            if (h === '打包人') packerIdx.push(i);
            if (h === '批次/波次单号') orderIdx.push(i);
            if (h === '对应滑道') tunnelIdx.push(i);
        });
        const pk = state.picker.trim().toLowerCase();
        const bw = state.packer.trim().toLowerCase();
        const no = state.orderNo.trim().toLowerCase();
        const tk = state.tunnel.trim().toLowerCase();
        const cellText = function (tds, i) { return tds[i] ? String(tds[i].textContent || '') : ''; };
        bodyRows(root).forEach(function (tr) {
            const tds = tr.querySelectorAll('td');
            let show = true;
            if (show && pk) {
                let hay = '';
                if (personIdx.length) {
                    hay = personIdx.map(function (i) { return cellText(tds, i); }).join(' ');
                } else {
                    hay = Array.prototype.map.call(tds, function (td, i) {
                        return (heads[i] === '批次/波次单号' || heads[i] === '打包人') ? '' : td.textContent;
                    }).join(' ');
                }
                show = hay.toLowerCase().indexOf(pk) >= 0;
            }
            if (show && bw) {
                const hay = packerIdx.length
                    ? packerIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                    : '';
                show = hay.toLowerCase().indexOf(bw) >= 0;
            }
            if (show && no) {
                const hay = orderIdx.length
                    ? orderIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                    : '';
                show = hay.toLowerCase().indexOf(no) >= 0;
            }
            if (show && tk) {
                const cell = tunnelIdx.length && tds[tunnelIdx[0]] ? tds[tunnelIdx[0]].textContent.trim().toLowerCase() : '';
                // 滑道精确匹配（支持纯数字等价，如 10 与 010）
                show = cell === tk ||
                    (cell !== '' && tk !== '' && !isNaN(Number(cell)) && !isNaN(Number(tk)) && Number(cell) === Number(tk));
            }
            tr.style.display = show ? '' : 'none';
        });
    }

    // ====== 让筛选输入框与原生「请输入整数」输入框样式一致（Fusion next-input） ======
    let lastInputStyle = '';
    let inputBaseBorderColor = '';
    let inputBaseShadow = '';

    function applyNativeInputStyle(root) {
        const scope = root || document;
        const native = scope.querySelector('#filterBatchOptTime') || scope.querySelector('input[placeholder="请输入整数"]');
        const holder = document.querySelector('.hep-fields');
        if (!native || !holder) return;
        const wrap = native.closest('.next-input') || native;
        const cs = getComputedStyle(native);
        const ws = getComputedStyle(wrap);
        let width = 0;
        try { width = Math.round(wrap.getBoundingClientRect().width); } catch (e) { width = 0; }
        if (!width || width < 20) width = 96;
        width = Math.max(80, Math.min(220, width));
        const style = {
            height: ws.height && ws.height !== 'auto' ? ws.height : cs.height,
            width: width + 'px',
            padding: cs.padding,
            border: ws.border && ws.border.indexOf('0px') !== 0 ? ws.border : cs.border,
            borderRadius: ws.borderRadius && ws.borderRadius !== '0px' ? ws.borderRadius : cs.borderRadius,
            background: ws.backgroundColor && ws.backgroundColor !== 'rgba(0, 0, 0, 0)' ? ws.backgroundColor : cs.backgroundColor,
            color: cs.color,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            fontFamily: cs.fontFamily,
            boxShadow: ws.boxShadow && ws.boxShadow !== 'none' ? ws.boxShadow : ''
        };
        const sig = JSON.stringify(style);
        const inputs = holder.querySelectorAll('.hep-input');
        // data-hep-width：个别输入框（批次/波次号）需要更宽，优先使用自身宽度
        for (let i = 0; i < inputs.length; i++) {
            const own = inputs[i].getAttribute('data-hep-width');
            if (own && inputs[i].style.width !== own + 'px') inputs[i].style.width = own + 'px';
        }
        if (sig === lastInputStyle) return;
        lastInputStyle = sig;
        inputBaseBorderColor = (ws.borderColor && ws.borderColor !== 'rgba(0, 0, 0, 0)') ? ws.borderColor : cs.borderColor;
        inputBaseShadow = style.boxShadow || '';
        for (let i = 0; i < inputs.length; i++) {
            Object.keys(style).forEach(function (k) {
                if (k === 'width' && inputs[i].getAttribute('data-hep-width')) return;
                if (style[k]) inputs[i].style[k] = style[k];
            });
        }
    }

    // ====== 「清空筛选」按钮复用原生「查询」按钮的样式（高度 / 边框 / 圆角 / 配色） ======
    function applyNativeButtonStyle(root) {
        const scope = root || document;
        const btn = scope.querySelector('#hep-clear-filter');
        if (!btn) return;
        // 以筛选行内的原生「查询」按钮为模板
        let native = null;
        const candidates = scope.querySelectorAll('button, .next-btn');
        for (let i = 0; i < candidates.length; i++) {
            if (txt(candidates[i]).replace(/\s+/g, '') === '查询') { native = candidates[i]; break; }
        }
        if (!native) return;
        const cs = getComputedStyle(native);
        const style = {
            height: cs.height,
            padding: cs.padding,
            border: cs.border,
            borderRadius: cs.borderRadius,
            background: cs.backgroundColor,
            color: cs.color,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            fontFamily: cs.fontFamily,
            boxShadow: cs.boxShadow
        };
        Object.keys(style).forEach(function (k) {
            if (style[k]) btn.style[k] = style[k];
        });
    }

    // ====== 原生表格时间列：改用后端返回的时长 / 剩余时间快照（不做每秒跳动） ======
    function orderOf(tds, noIdx) {
        if (!tds[noIdx]) return null;
        const m = /\d{15,}/.exec(tds[noIdx].textContent || '');
        return m ? (state.orderMap[m[0]] || null) : null;
    }

    // 上游原生时间文本：1312′36′′ / 09′14″ / 02'45"（引号可能是 U+2032 撇号、U+2033 双撇号或 ASCII，
    // 分钟位可能补零）。放宽匹配后这些格式都能被识别，秒级倒计时才会真正落到这一格文字上。
    const NATIVE_TIME_RE = /^-?\d+[\u2032\u00b4']\d{2}[\u2033\u2032"']{1,2}$/;
    const PLUGIN_TIME_RE = /^-?\d+'\d{2}"$/;
    // 被改写前的原生文本（保留原生引号样式），关掉「秒级走时」时原样还回去
    const NATIVE_TEXT_ATTR = 'data-hep-native';

    function looksLikeTimeNode(node) {
        if (!node) return false;
        const t = String(node.textContent == null ? '' : node.textContent).trim();
        return t === '' || NATIVE_TIME_RE.test(t) || PLUGIN_TIME_RE.test(t);
    }

    function clearTimeMark(node, cls) {
        if (!node) return;
        node.classList.remove(cls);
        node.removeAttribute('data-hep-dur');
        node.removeAttribute('data-hep-remain');
        node.removeAttribute(NATIVE_TEXT_ATTR);
    }

    // 在单元格里找承载原生时间文本的节点（不进入进度条内部）。
    // 只在文本确实是时间格式时才返回：切换页签后列索引可能错位，避免把时间写进「对应拣货容器」等列。
    function findTimeTarget(td, cls) {
        if (!td) return null;
        const marked = td.querySelector('.' + cls);
        if (marked) {
            if (looksLikeTimeNode(marked)) return marked;
            clearTimeMark(marked, cls);
        }
        if (td.classList.contains(cls)) {
            if (looksLikeTimeNode(td)) return td;
            clearTimeMark(td, cls);
        }
        const progress = td.querySelector('.next-progress, [class*="progress"]');
        const all = td.querySelectorAll('*');
        for (let i = 0; i < all.length; i++) {
            const node = all[i];
            if (progress && (node === progress || progress.contains(node))) continue;
            if (node.children && node.children.length) continue; // 只认叶子元素
            if (NATIVE_TIME_RE.test((node.textContent || '').trim())) {
                node.classList.add(cls);
                return node;
            }
        }
        // 时间文本直接挂在单元格上：只改文本节点，不重建 DOM（避免打断 React 渲染）
        const first = td.firstChild;
        if (td.childNodes.length === 1 && first && first.nodeType === 3 &&
            NATIVE_TIME_RE.test(String(first.nodeValue || '').trim())) {
            td.classList.add(cls);
            return td;
        }
        return null;
    }

    // 写入时间文本：只动文本节点，并把改写前的原生文本留档（关掉「秒级走时」时原样还回去）
    function writeTimeNode(node, shown, markAttr) {
        const last = node.getAttribute(markAttr);
        const cur = txt(node);
        // 当前文本不是上一次写进去的 → 说明这是原生文本（或 React 重绘后的新值），先留档再覆盖
        if (cur !== last) node.setAttribute(NATIVE_TEXT_ATTR, cur);
        if (last === shown && cur === shown) return;
        node.setAttribute(markAttr, shown);
        setText(node, shown);
    }

    // 作业 / 打包时长：上游值是「拉取那一刻」的已用秒数，两次拉取之间按本地时钟每秒 +1（正计时）。
    // 同样只改承载数字的文本节点，不动任何进度条。
    function setDurCell(td, sec, elapsed) {
        if (!td || sec == null || isNaN(sec)) return;
        const node = findTimeTarget(td, 'hep-timer');
        if (!node) return;
        writeTimeNode(node, formatOptTime(Math.round(Number(sec)) + (Number(elapsed) || 0)), 'data-hep-dur');
    }

    // 关掉「秒级走时」：把三列还原成原生文本、摘掉全部标记，之后完全交回页面自己刷新
    function restoreNativeCells(root) {
        if (!root) return;
        ['hep-timer', 'hep-remain-text'].forEach(function (cls) {
            const nodes = Array.prototype.slice.call(root.querySelectorAll('.' + cls));
            nodes.forEach(function (node) {
                const native = node.getAttribute(NATIVE_TEXT_ATTR);
                if (native != null) setText(node, native);
                node.classList.remove(cls);
                node.removeAttribute('data-hep-dur');
                node.removeAttribute('data-hep-remain');
                node.removeAttribute(NATIVE_TEXT_ATTR);
            });
        });
    }

    // 服务端返回的 fetchedAt 是「快照生成时刻」（命中 15 秒服务端缓存时会比现在早），
    // 以它为基准能让秒级倒计时更贴近真实剩余；缺失或时钟偏差过大（服务端与本地不同步）时退回本地时刻。
    function fetchBaseline(fetchedAt) {
        const now = Date.now();
        const at = Number(fetchedAt);
        if (!isFinite(at) || at <= 0) return now;
        const age = now - at;
        if (!isFinite(age) || age < 0 || age > 60000) return now;
        return now - age;
    }

    // 距离最近一次拉取（基准时刻）已经过去的整秒数。
    // 以绝对时间为基准而非累加，页面切到后台再回来也不会漂移。
    // 关掉「秒级走时」时恒为 0：三列时间只显示后端这次给的值（等价于跟随 30 秒刷新）。
    function elapsedSinceFetch() {
        if (!state.options.live) return 0;
        const base = Number(state.ordersAt) || 0;
        if (!base) return 0;
        const sec = Math.floor((Date.now() - base) / 1000);
        return sec > 0 ? sec : 0;
    }

    // 剩余时间列：上游 remain 是「拉取那一刻」的剩余秒数，两次拉取之间按本地时钟每秒递减。
    // 只改承载数字的文本节点，进度条（width / style）一律不碰。
    function setRemainCell(td, metric, elapsed) {
        if (!td || !metric || metric.remain == null) return; // 无数据时保留原生展示
        const node = findTimeTarget(td, 'hep-remain-text');
        if (!node) return; // 找不到原生时间文本时不改写，避免破坏原生进度条
        writeTimeNode(node, formatRemain(Number(metric.remain) - (Number(elapsed) || 0)), 'data-hep-remain');
    }

    // 表头名可能带图标/空白，按包含匹配
    function headIndex(heads, name) {
        for (let i = 0; i < heads.length; i++) {
            if (heads[i].indexOf(name) >= 0) return i;
        }
        return -1;
    }

    function applyTimeCells(root) {
        if (!root || state.historyMode || !state.orders.length) return;
        // 关掉「秒级走时」：完全不接管这三列，让页面按自己的节奏显示原生时间
        if (!state.options.live) return;
        const ths = headerCells(root);
        if (!ths.length) return;
        const heads = ths.map(txt);
        let noIdx = headIndex(heads, '批次/波次单号');
        if (noIdx < 0) noIdx = headIndex(heads, '批次单号'); // 组包模式下表头为「组包/批次单号」
        if (noIdx < 0) return;
        const durIdx = headIndex(heads, '批次作业时长');
        const packDurIdx = headIndex(heads, '打包时长');
        const whIdx = headIndex(heads, '仓内剩余时间');
        const dlIdx = headIndex(heads, '履约剩余时间');
        if (durIdx < 0 && packDurIdx < 0 && whIdx < 0 && dlIdx < 0) return;
        const elapsed = elapsedSinceFetch();
        bodyRows(root).forEach(function (tr) {
            const tds = tr.querySelectorAll('td');
            // 表头与行的列数不一致（切页签的中间态）时跳过，避免按索引写错列
            if (tds.length !== ths.length) return;
            const it = orderOf(tds, noIdx);
            if (!it) return;
            // 已取消批次的剩余时间与作业时长都已定稿，不再随本地时钟变化
            const live = it.status === 'cancel' ? 0 : elapsed;
            // 打包时长只在该批次仍处于「打包中」时正计时，其余状态视为已定稿
            const packLive = it.status === 'packaging' ? elapsed : 0;
            if (durIdx >= 0) setDurCell(tds[durIdx], it.optTime, live);
            if (packDurIdx >= 0) setDurCell(tds[packDurIdx], it.packageDuration, packLive);
            if (whIdx >= 0) setRemainCell(tds[whIdx], it.warehouse, live);
            if (dlIdx >= 0) setRemainCell(tds[dlIdx], it.delivery, live);
        });
    }

    // 秒级走时：剩余时间倒计时、作业 / 打包时长正计时，都只重绘数字文本。
    // applyTimeCells 按「显示文本」去重（data-hep-remain / data-hep-dur），因此每秒复用它是安全的。
    function tickCountdown() {
        if (!state.options.live) return; // 设置里关掉「秒级走时」后不再每秒重绘
        if (document.hidden) return; // 后台标签页不空转，回到前台时按基准时刻一次性对齐
        if (state.historyMode || !state.orders.length) return;
        const root = cardRoot();
        if (!root) return;
        applyTimeCells(root);
    }

    // ====== 历史批次分页 ======
    function tabGroup(root) {
        return root.querySelector('.hippo-radio-group.text-radio-group-medium');
    }

    function injectTab(root) {
        const group = tabGroup(root);
        if (!group) return;
        if (!state.options.history) {
            const old = group.querySelector('#hep-history-tab');
            if (old && old.parentNode) old.parentNode.removeChild(old);
            return;
        }
        if (!group.querySelector('#hep-history-tab')) {
            // 用最后一个原生分页（「已取消」）作为模板：间距 / 分隔线 / 字号与它完全一致
            const samples = group.querySelectorAll('label.hippo-radio-wrapper');
            const sample = samples.length ? samples[samples.length - 1] : null;
            let tab;
            if (sample) {
                tab = sample.cloneNode(true);
                const input = tab.querySelector('input');
                if (input && input.parentNode) input.parentNode.removeChild(input);
                tab.classList.remove('checked');
                // 克隆自原生节点：清掉埋点属性，避免重复
                tab.removeAttribute('data-spm-anchor-id');
                Array.prototype.slice.call(tab.querySelectorAll('[data-spm-anchor-id]')).forEach(function (el) {
                    el.removeAttribute('data-spm-anchor-id');
                });
            } else {
                tab = document.createElement('label');
                tab.className = 'hippo-radio-wrapper';
                tab.appendChild(document.createElement('span')).className = 'hippo-radio-label';
            }
            tab.id = 'hep-history-tab';
            const label = tab.querySelector('.hippo-radio-label');
            if (label) {
                label.style.color = HISTORY_TAB_COLOR;
                label.textContent = '历史批次';
            } else {
                tab.style.color = HISTORY_TAB_COLOR;
                tab.textContent = '历史批次';
            }
            tab.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                // 与原生单选一致：已选中时再点不切换，退出请点原生分页
                if (!state.historyMode) setHistoryMode(true);
            });
            group.appendChild(tab);
        }
        if (!group.dataset.hepBound) {
            group.dataset.hepBound = '1';
            // 原生分页：点击即退出历史批次（即使点的是当前已选中的分页也能切回）
            group.addEventListener('click', function (e) {
                const lb = e.target && e.target.closest ? e.target.closest('label.hippo-radio-wrapper') : null;
                if (!lb || lb.id === 'hep-history-tab') return;
                if (state.historyMode) setHistoryMode(false);
            }, true);
            group.addEventListener('change', function (e) {
                if (e.target && e.target.type === 'radio' && state.historyMode) setHistoryMode(false);
            });
        }
        updateTabLabel();
        applyTabSelection(root);
    }

    function updateTabLabel() {
        const tab = document.getElementById('hep-history-tab');
        if (!tab) return;
        const n = state.historyTotal || state.history.length;
        const text = '历史批次' + (state.authorized && n ? '(' + n + ')' : '');
        const color = state.historyMode ? HISTORY_TAB_ACTIVE_COLOR : HISTORY_TAB_COLOR;
        const label = tab.querySelector('.hippo-radio-label');
        if (label) {
            label.style.color = color;
            label.textContent = text;
        } else {
            tab.style.color = color;
            tab.textContent = text;
        }
    }

    // 历史批次与原生分页互斥选中：进入时只取消原生分页的选中样式（保留其原有灰色），退出时按真实选中的 radio 还原
    function applyTabSelection(root) {
        const group = tabGroup(root);
        if (!group) return;
        const ours = document.getElementById('hep-history-tab');
        Array.prototype.slice.call(group.querySelectorAll('label.hippo-radio-wrapper')).forEach(function (lb) {
            if (lb.id === 'hep-history-tab') return;
            if (state.historyMode) {
                lb.classList.remove('checked');
                lb.classList.remove('hep-muted');
            } else {
                lb.classList.remove('hep-muted');
                const input = lb.querySelector('input[type="radio"]');
                if (input && input.checked) lb.classList.add('checked');
                else lb.classList.remove('checked');
            }
        });
        if (ours) {
            ours.classList.toggle('checked', state.historyMode);
            ours.classList.toggle('hep-muted', !state.historyMode);
            // 选中时蓝色，未选中恢复原生灰
            const color = state.historyMode ? HISTORY_TAB_ACTIVE_COLOR : HISTORY_TAB_COLOR;
            const label = ours.querySelector('.hippo-radio-label');
            if (label) label.style.color = color;
            else ours.style.color = color;
        }
    }

    // ====== 前场/后场 × 状态 单数统计（放在「历史批次」右侧） ======
    // 数据来自工作台「拣货状态监控」同源接口（/batch/pick-status）：
    //   待组包 = waitGroupPack；组包中 = grouping；待拣货 = toPick；拣货中 = picking；
    //   待拣未下 / 待拣已下 = toPickUnPush / toPickPushed（仅在该场有数据时显示）；
    //   前后场按上游拣货分区（分区名含「后场」= 后场，其余 = 前场），跨区 / 虚拟分区不计
    function statCounts() {
        const zero = function () {
            return { waitingGrouped: 0, grouping: 0, toPick: 0, toPickUnPush: 0, toPickPushed: 0, picking: 0 };
        };
        const src = state.pickStats || {};
        return {
            '前场': Object.assign(zero(), src['前场'] || {}),
            '后场': Object.assign(zero(), src['后场'] || {})
        };
    }

    function renderStatBar(root) {
        const group = tabGroup(root);
        if (!group) return;
        let bar = document.getElementById('hep-stat-bar');
        if (!bar) {
            bar = document.createElement('span');
            bar.id = 'hep-stat-bar';
            bar.className = 'hep-stat-bar';
        }
        // 点击气泡框手动刷新：最多 5 秒一次，静默刷新（无提示）
        if (bar.getAttribute('data-hep-click') !== '1') {
            bar.setAttribute('data-hep-click', '1');
            bar.style.cursor = 'pointer';
            bar.addEventListener('click', function () {
                const now = Date.now();
                if (now - lastPickStatsClickAt < 5000) return;
                lastPickStatsClickAt = now;
                loadPickStats(true);
            });
        }
        // 始终紧跟在「历史批次」右侧
        const tab = group.querySelector('#hep-history-tab');
        if (tab) {
            if (tab.nextSibling !== bar) group.insertBefore(bar, tab.nextSibling);
        } else if (bar.parentNode !== group) {
            group.appendChild(bar);
        }
        // 手动刷新时的气泡圈：紧跟统计条右侧
        let spin = document.getElementById('hep-stat-spin');
        if (!spin) {
            spin = document.createElement('span');
            spin.id = 'hep-stat-spin';
            spin.className = 'hep-stat-spin';
        }
        if (bar.nextSibling !== spin) group.insertBefore(spin, bar.nextSibling);
        // 高度与原生分页对齐：取原生 label 的实际高度
        const sample = group.querySelector('label.hippo-radio-wrapper');
        const h = sample && sample.offsetHeight ? sample.offsetHeight : 0;
        if (h > 0) {
            const want = h + 'px';
            if (bar.style.height !== want) bar.style.height = want;
        }
        const c = statCounts();
        // 待拣货告警：>10 橙色，>18 红色，≥20 红色闪烁
        const pickCls = function (v) {
            if (v >= 20) return 'hep-blink';
            if (v > 18) return 'hep-danger';
            if (v > 10) return 'hep-warn';
            return '';
        };
        const seg = function (area) {
            const x = c[area];
            const items = STAT_STATUSES.filter(function (s) {
                // optional 项（待拣未下 / 待拣已下）：该场为 0 时不显示
                if (s.optional) return (Number(x[s.code]) || 0) > 0;
                return true;
            }).map(function (s) {
                const v = Number(x[s.code]) || 0;
                const cls = s.code === 'toPick' ? pickCls(v) : '';
                return '<span class="hep-stat-item">' + s.label + ' <b' +
                    (cls ? ' class="' + cls + '"' : '') + '>' + v + '</b></span>';
            }).join('');
            return '<span class="hep-stat-seg"><span class="hep-stat-area">' + area + '</span>' + items + '</span>';
        };
        const html = seg('前场') + '<span class="hep-stat-sep"></span>' + seg('后场');
        if (bar.innerHTML !== html) bar.innerHTML = html;

        // 与「历史批次」标签垂直居中对齐：直接读取实测位置校正（原生分组可能是 inline-block / flex）
        if (sample) {
            if (bar.style.transform) bar.style.transform = '';
            const lr = sample.getBoundingClientRect();
            const br = bar.getBoundingClientRect();
            const dy = Math.round((lr.top + lr.bottom - br.top - br.bottom) / 2);
            if (dy) bar.style.transform = 'translateY(' + dy + 'px)';
            // 气泡圈与统计条垂直居中（用 top 校正，避免覆盖旋转动画的 transform）
            if (spin.classList.contains('on')) {
                spin.style.top = '';
                const br2 = bar.getBoundingClientRect();
                const sr = spin.getBoundingClientRect();
                const dy2 = Math.round((br2.top + br2.bottom - sr.top - sr.bottom) / 2);
                if (dy2) spin.style.top = dy2 + 'px';
            }
        }
    }

    function ensureHistoryBox(root) {
        if (!root) return null;
        let box = document.getElementById('hep-history');
        if (box && root.contains(box)) return box;
        if (box && box.parentNode) box.parentNode.removeChild(box);
        box = document.createElement('div');
        box.id = 'hep-history';
        box.className = 'hep-history';
        box.style.display = state.historyMode ? '' : 'none';
        const wrapper = nativeWrapper(root);
        if (wrapper && wrapper.parentNode) {
            wrapper.parentNode.insertBefore(box, wrapper.nextSibling);
        } else {
            root.appendChild(box);
        }
        // 点击历史行 → 弹出批次单拣货明细；点击分页按钮 → 翻页
        box.addEventListener('click', function (e) {
            const pageBtn = e.target && e.target.closest ? e.target.closest('[data-hep-page]') : null;
            if (pageBtn) {
                const dir = pageBtn.getAttribute('data-hep-page');
                if (dir === 'prev' && state.historyPage > 1) loadHistory(state.historyPage - 1);
                else if (dir === 'next' && state.historyPage < state.historyPages) loadHistory(state.historyPage + 1);
                return;
            }
            const tr = e.target && e.target.closest ? e.target.closest('tr[data-no]') : null;
            if (tr) openDetail(tr.getAttribute('data-no'), tr.getAttribute('data-status'));
        });
        // 每页条数
        box.addEventListener('change', function (e) {
            if (!e.target || e.target.id !== 'hep-history-size') return;
            const n = parseInt(e.target.value, 10);
            state.historyPageSize = isNaN(n) || n <= 0 ? HISTORY_PAGE_SIZE : n;
            loadHistory(1);
        });
        return box;
    }

    function setHistoryMode(on) {
        state.historyMode = on;
        const root = cardRoot();
        if (!root) return;
        const wrapper = nativeWrapper(root);
        if (wrapper) wrapper.style.display = on ? 'none' : '';
        const box = ensureHistoryBox(root);
        if (box) box.style.display = on ? '' : 'none';
        applyTabSelection(root);
        if (on) {
            state.historyPage = 1;
            renderHistory();
            loadHistory();
        } else {
            applyNativeFilter(root);
        }
    }

    function containerHtml(it) {
        if (Array.isArray(it.pickPartitionDesc) && it.pickPartitionDesc.length) {
            return it.pickPartitionDesc.map(function (v) { return '<div>' + esc(v) + '</div>'; }).join('');
        }
        const list = (it.containers || []).filter(function (c) { return c.containerCode || c.partitionName; });
        if (!list.length) return '--';
        return list.map(function (c) {
            const detail = [c.containerCode, c.partitionName, c.pickerName].filter(Boolean).join('-');
            const prefix = c.recognitionDesc ? c.recognitionDesc + '：' : '';
            return '<div>' + esc(prefix + detail) + '</div>';
        }).join('');
    }

    function batchNoHtml(it) {
        const groups = (Array.isArray(it.taskGroupNos) ? it.taskGroupNos : []).map(groupTag).filter(Boolean);
        const tags = Array.isArray(it.tags) ? it.tags : [];
        const chips = tags.map(function (t) {
            const isCancel = String(t).indexOf('取消') >= 0;
            return '<span class="hep-tag' + (isCancel ? ' error' : '') + '">' + esc(t) + '</span>';
        }).concat(groups.map(function (g) {
            return '<span class="hep-tag">' + esc(g) + '</span>';
        })).join('');
        return '<div class="hep-no">' + esc(it.batchOrderNo || '-') + '</div>' +
            '<div class="hep-wave">/ ' + esc(it.waveOrderNo || '-') + '</div>' +
            (chips ? '<div class="hep-tags">' + chips + '</div>' : '');
    }

    function mergeCellHtml(it) {
        const m = mergeInfo(it);
        return '<span class="hep-merge-icon">⊢</span>' +
            '<span class="hep-merge ' + m.cls + '">' + esc(m.label) + '</span>';
    }

    function renderHistory() {
        const box = document.getElementById('hep-history');
        if (!box) return;
        if (!state.authorized) {
            box.innerHTML = '<div class="hep-empty">历史批次需要本机授权：识别码 <b>' + esc(state.code || '----') +
                '</b>，请管理员在「数据管理 → 授权管理」授权后自动加载</div>';
            return;
        }
        // 后端分页：state.history 已是「当前页」数据，筛选与分页都由后端完成
        const rows = state.history;
        if (!rows.length) {
            const filtered = !!(state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim());
            const emptyText = state.loadingHistory
                ? '正在加载历史批次…'
                : (filtered ? '没有符合条件的批次单' : '暂无历史批次（批次从实时列表消失后自动归档）');
            box.innerHTML = '<div class="hep-empty">' + emptyText + '</div>';
            return;
        }
        const total = state.historyTotal || rows.length;
        const pages = Math.max(1, state.historyPages || 1);
        const head = '<tr>' +
            '<th></th>' +
            '<th>批次/波次单号</th>' +
            '<th>合流情况</th>' +
            '<th>最后状态</th>' +
            '<th>打包人</th>' +
            '<th>对应滑道</th>' +
            '<th>对应容器</th>' +
            '<th>批次作业时长</th>' +
            '<th>归档时间</th>' +
            '</tr>';
        const body = rows.map(function (it) {
            return '<tr data-no="' + esc(it.batchOrderNo || '') + '" data-status="' + esc(it.status || '') + '">' +
                '<td class="hep-col-dot"><span class="hep-dot" style="background:' + statusColor(it.status) + '"></span></td>' +
                '<td class="hep-col-no">' + batchNoHtml(it) + '</td>' +
                '<td>' + mergeCellHtml(it) + '</td>' +
                '<td>' + esc(statusTextOf(it)) + '</td>' +
                '<td>' + esc(it.packageWorkerName || '--') + '</td>' +
                '<td>' + (it.packageTunnelNo == null || it.packageTunnelNo === '' ? '--' : esc(it.packageTunnelNo)) + '</td>' +
                '<td class="hep-container">' + containerHtml(it) + '</td>' +
                '<td class="hep-opt-time">' + esc(formatOptTime(it.optTime)) + '</td>' +
                '<td class="hep-col-time">' + esc(formatDateTime(it.archivedAt)) + '</td>' +
                '</tr>';
        }).join('');
        box.innerHTML =
            '<div class="hep-hist-head">历史批次 ' + total + ' 条' +
            ((state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim()) ? ' · 已筛选' : '') +
            ' · 更新于 ' + formatTime(state.historyAt) + '</div>' +
            '<table class="hep-table">' +
            '<colgroup>' +
            '<col style="width:28px"><col style="width:320px"><col style="width:96px">' +
            '<col style="width:96px"><col style="width:90px"><col style="width:72px">' +
            '<col><col style="width:96px"><col style="width:124px">' +
            '</colgroup>' +
            '<thead>' + head + '</thead><tbody>' + body + '</tbody></table>' +
            historyPagerHtml(total, pages);
    }

    // 历史批次分页条
    function historyPagerHtml(total, pages) {
        const sizes = [20, 50, 100];
        const options = sizes.map(function (n) {
            return '<option value="' + n + '"' + (n === state.historyPageSize ? ' selected' : '') + '>' + n + ' 条/页</option>';
        }).join('');
        return '<div class="hep-pager">' +
            '<span class="hep-pager-info">共 ' + total + ' 条 · 第 ' + state.historyPage + ' / ' + pages + ' 页</span>' +
            '<button type="button" class="hep-pager-btn" data-hep-page="prev"' +
                (state.historyPage <= 1 ? ' disabled' : '') + '>上一页</button>' +
            '<button type="button" class="hep-pager-btn" data-hep-page="next"' +
                (state.historyPage >= pages ? ' disabled' : '') + '>下一页</button>' +
            '<select id="hep-history-size" class="hep-pager-select">' + options + '</select>' +
            '</div>';
    }

    // ====== 批次单拣货明细弹窗 ======
    function ensureDetailModal() {
        let modal = document.getElementById('hep-detail-modal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'hep-detail-modal';
        modal.className = 'hep-modal';
        modal.style.display = 'none';
        modal.innerHTML =
            '<div class="hep-modal-mask" data-hep-close="1"></div>' +
            '<div class="hep-modal-panel">' +
                '<div class="hep-modal-head"><span>批次单拣货明细</span>' +
                    '<button type="button" class="hep-modal-close" data-hep-close="1">×</button></div>' +
                '<div class="hep-modal-body" id="hep-detail-body"></div>' +
                '<div class="hep-flow-legend">' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#d99c34"></i>待拣货</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#4e7ef5"></i>拣货中</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#52c41a"></i>拣货完成</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#ff7161"></i>已取消</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#8c8c8c"></i>已挂起</span>' +
                '</div>' +
            '</div>';
        modal.addEventListener('click', function (e) {
            if (e.target && e.target.getAttribute('data-hep-close')) closeDetail();
        });
        document.body.appendChild(modal);
        return modal;
    }

    function openDetail(no, batchStatus) {
        if (!no) return;
        state.detailNo = no;
        state.detailStatus = batchStatus || '';
        ensureDetailModal().style.display = '';
        document.body.style.overflow = 'hidden';
        const body = document.getElementById('hep-detail-body');
        body.innerHTML = '<div class="hep-detail-loading">加载明细…</div>';

        const hit = state.details[no];
        if (hit && !hit.error && Date.now() - hit.at < 30000) {
            body.innerHTML = renderDetail(hit);
            return;
        }
        apiRequest('GET', '/batch/orders/' + encodeURIComponent(no))
            .then(function (d) {
                if (!d || !d.success) throw new Error((d && d.message) || '加载明细失败');
                state.details[no] = { at: Date.now(), data: d.data };
            })
            .catch(function (err) {
                state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
            })
            .then(function () {
                if (state.detailNo === no) {
                    body.innerHTML = renderDetail(state.details[no]);
                }
            });
    }

    function closeDetail() {
        state.detailNo = '';
        const modal = document.getElementById('hep-detail-modal');
        if (modal) modal.style.display = 'none';
        document.body.style.overflow = '';
    }

    function renderDetail(entry) {
        if (!entry) return '<div class="hep-detail-loading">加载明细…</div>';
        if (entry.error) return '<div class="hep-detail-loading">' + esc(entry.error) + '</div>';
        const d = entry.data || {};
        const pickOrders = d.pickOrders || [];
        if (!pickOrders.length) return '<div class="hep-detail-loading">该批次没有拣货单明细</div>';

        const batchStatus = state.detailStatus || d.status || '';
        const batchTag = d.partCancel ? '部分取消' : (d.tags || '');
        const gap = 16;
        const n = pickOrders.length;
        const inset = n > 1 ? 'calc((100% - ' + (gap * (n - 1)) + 'px) / ' + n + ' / 2)' : '50%';

        let html = '<div class="hep-flow-scroll"><div class="hep-flow">' +
            '<div class="hep-flow-top">' +
                '<div class="hep-flow-card">' +
                    '<div class="hep-flow-card-line"><span class="hep-dot" style="background:' + statusColor(batchStatus) + '"></span>批次单：' +
                        '<span class="hep-detail-no">' + esc(d.batchOrderNo || '-') + '</span></div>' +
                    '<div class="hep-flow-card-dur">' + esc(formatOptTime(d.optTime)) + '</div>' +
                    (batchTag ? '<div class="hep-flow-tag">' + esc(batchTag) + '</div>' : '') +
                '</div>' +
            '</div>' +
            '<div class="hep-flow-fork">' +
                '<span class="hep-fork-stem"></span>' +
                (n > 1 ? '<span class="hep-fork-bar" style="left:' + inset + ';right:' + inset + '"></span>' : '') +
            '</div>' +
            '<div class="hep-flow-cols" style="gap:' + gap + 'px">';

        pickOrders.forEach(function (po) {
            const group = groupTag(po.taskGroupNo);
            html += '<div class="hep-flow-col">' +
                '<div class="hep-flow-col-head">' +
                    '<div class="hep-flow-col-status">' +
                        esc(po.statusText || STATUS_TEXT[po.status] || po.status || '--') + '</div>' +
                    '<div class="hep-flow-col-picker">' + esc(po.pickerName || '--') + '</div>' +
                    '<div class="hep-flow-col-dur">' + esc(formatOptTime(po.pickDuration)) +
                        '&nbsp;&nbsp;' + (po.finish == null ? '-' : po.finish) + ' / ' + (po.total == null ? '-' : po.total) + '</div>' +
                '</div>' +
                '<div class="hep-flow-card">' +
                    '<div class="hep-flow-card-line"><span class="hep-dot" style="background:' + statusColor(po.status) + '"></span>拣货单：' +
                        '<span class="hep-detail-no">' + esc(po.pickOrderNo || '-') + '</span></div>' +
                    '<div class="hep-flow-card-sub">' + esc(po.areaName || po.areaCode || '-') +
                        esc(po.tags || '') + '</div>' +
                    (group ? '<div class="hep-tag">' + esc(group) + '</div>' : '') +
                '</div>' +
                '<div class="hep-flow-link"></div>' +
                '<div class="hep-flow-skus">';
            (po.skus || []).forEach(function (s) {
                html += '<div class="hep-flow-sku">' +
                    '<div class="hep-flow-sku-line">' +
                        '<span class="hep-dot" style="background:' + statusColor(s.status) + '"></span>' +
                        '<span class="hep-sku-code">' + esc(s.code || '-') + '</span>' +
                        '<span class="hep-flow-sku-meta">' + esc(s.location || '-') + '</span>' +
                        '<span class="hep-flow-sku-meta">' + (s.need == null ? '-' : s.need) + esc(s.unit || '') + '</span>' +
                    '</div>' +
                    '<div class="hep-flow-sku-name">' + esc(s.name || '-') + '</div>' +
                    '</div>';
            });
            html += '</div></div>';
        });
        return html + '</div></div></div>';
    }

    // ====== 同步（React 每次重渲染后重新挂载我们的节点） ======
    function applyModeState(root) {
        if (!state.options.history && state.historyMode) setHistoryMode(false);
        const wrapper = nativeWrapper(root);
        if (wrapper) wrapper.style.display = state.historyMode ? 'none' : '';
        const box = ensureHistoryBox(root);
        if (!box) return;
        box.style.display = state.historyMode ? '' : 'none';
        if (state.historyMode && !box.firstChild) renderHistory();
        applyTabSelection(root);
    }

    function sync() {
        if (!hasBatchTable()) return;
        const root = cardRoot();
        if (!root) return;
        applyTheme(root);
        ensureSettingsButton();
        injectFilters(root);
        injectTab(root);
        renderStatBar(root);
        applyModeState(root);
        applyNativeFilter(root);
        applyTimeCells(root);
    }

    function scheduleSync() {
        if (state.syncTimer) clearTimeout(state.syncTimer);
        state.syncTimer = setTimeout(sync, 250);
    }

    // ====== 样式 ======
    function injectCss(targetDoc) {
        const doc = targetDoc || document;
        if (doc.getElementById('hep-css')) return;
        const style = doc.createElement('style');
        style.id = 'hep-css';
        style.textContent = [
            '.hep-fields{display:inline-flex;align-items:center;gap:8px;height:32px;margin:0 8px;vertical-align:middle;}',
            '.hep-input{width:96px;height:32px;padding:0 8px;font-size:14px;color:#333;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;line-height:30px;}',
            '.hep-input:focus{border-color:#1890ff;box-shadow:0 0 0 2px rgba(24,144,255,.12);}',
            '.hep-clear-btn{height:32px;padding:0 12px;font-size:14px;color:#4e7ef5;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;cursor:pointer;line-height:30px;white-space:nowrap;}',
            '#hep-history-tab{cursor:pointer;}',
            '#hep-history-tab .hippo-radio-label{cursor:pointer;color:rgb(123,131,148) !important;}',
            '#hep-history-tab.checked .hippo-radio-label{color:rgb(78,126,245) !important;}',
            '.hep-stat-bar{display:inline-flex;align-items:center;gap:8px;height:24px;margin-left:12px;font-size:12px;line-height:1;color:rgb(123,131,148);white-space:nowrap;vertical-align:middle;}',
            '.hep-stat-seg{display:inline-flex;align-items:center;gap:10px;height:100%;padding:0 10px;border-radius:999px;background:#f5f7fa;border:1px solid #eaedf2;box-sizing:border-box;}',
            '.hep-stat-area{font-weight:600;color:#6b7280;}',
            '.hep-stat-item{display:inline-flex;align-items:center;gap:4px;color:#8c93a1;}',
            '.hep-stat-item b{font-weight:600;color:#3f4652;font-variant-numeric:tabular-nums;}',
            // 待拣货告警：橙 / 红 / 红色闪烁
            '.hep-stat-item b.hep-warn{color:#fa8c16;}',
            '.hep-stat-item b.hep-danger{color:#ff4d4f;}',
            '.hep-stat-item b.hep-blink{color:#ff4d4f !important;animation:hep-blink .9s ease-in-out infinite;}',
            '@keyframes hep-blink{0%,100%{opacity:1}50%{opacity:.3}}',
            '.hep-stat-sep{width:1px;height:14px;background:#e5e8ee;}',
            // 手动刷新时的气泡圈（右侧加载指示）
            '.hep-stat-spin{display:none;position:relative;width:12px;height:12px;margin-left:8px;border-radius:50%;border:2px solid #e7ebf2;border-top-color:#4e7ef5;box-sizing:border-box;animation:hep-spin .7s linear infinite;vertical-align:middle;}',
            '.hep-stat-spin.on{display:inline-block;}',
            '@keyframes hep-spin{to{transform:rotate(360deg)}}',
            '.hep-muted .hippo-radio-label{color:#666 !important;}',
            '.hep-history{padding:4px 0 4px;max-height:calc(100vh - 300px);overflow:auto;}',
            '.hep-hist-head{margin:6px 0 8px;font-size:12px;color:#8c8c8c;}',
            // 历史批次表格：与本系统 batch.html 的 .batch-table 样式保持一致
            '.hep-table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:13px;}',
            '.hep-table thead th{position:sticky;top:0;z-index:1;padding:12px;background:#fafafa;border-bottom:1px solid #f0f0f0;color:#8c8c8c;font-weight:500;text-align:center;white-space:nowrap;}',
            '.hep-table td{padding:12px;border-bottom:1px solid #f0f0f0;text-align:center;vertical-align:middle;color:#333;line-height:1.5;}',
            '.hep-table tbody tr:last-child td{border-bottom:none;}',
            '.hep-table tr:hover td{background:#fbfdff;}',
            '.hep-table .hep-col-dot{width:28px;}',
            '.hep-table .hep-col-no{text-align:left;vertical-align:top;}',
            '.hep-dot{display:inline-block;width:8px;height:8px;border-radius:50%;vertical-align:middle;}',
            '.hep-merge-icon{color:#f759ab;margin-right:6px;font-size:13px;}',
            '.hep-timer{color:#333;}',
            '.hep-no{font-size:13px;color:#1890ff;line-height:1.5;}',
            '.hep-wave{margin-top:2px;font-size:13px;color:#595959;line-height:1.5;}',
            '.hep-container{font-size:12px;color:#595959;line-height:1.6;overflow-wrap:anywhere;}',
            '.hep-container div{line-height:1.6;}',
            '.hep-opt-time{font-family:Consolas,"Courier New",monospace;font-size:13px;color:#333;}',
            '.hep-col-time{white-space:nowrap;}',
            '.hep-tags{margin-top:5px;display:flex;flex-wrap:wrap;gap:4px;}',
            '.hep-tag{display:inline-block;padding:0 6px;border:1px solid #ffd591;border-radius:2px;background:#fff7e6;color:#d46b08;font-size:12px;}',
            '.hep-tag.error{border-color:#ffa39e;background:#fff1f0;color:#cf1322;}',
            '.hep-merge{display:inline-block;padding:0 6px;border:1px solid #b7eb8f;border-radius:2px;background:#f6ffed;color:#52c41a;font-size:12px;}',
            '.hep-merge.hang{border-color:#ffe58f;background:#fffbe6;color:#d99c34;}',
            '.hep-merge.front{border-color:#ffa39e;background:#fff1f0;color:#ff4d4f;}',
            '.hep-empty{padding:26px 0;text-align:center;font-size:13px;color:#9ca3af;}',
            '.hep-pager{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:10px 2px 2px;font-size:12px;color:#8c8c8c;}',
            '.hep-pager-info{margin-right:auto;}',
            '.hep-pager-btn{height:26px;padding:0 10px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;color:#595959;font-size:12px;cursor:pointer;font-family:inherit;}',
            '.hep-pager-btn:hover:not(:disabled){color:#1890ff;border-color:#91d5ff;}',
            '.hep-pager-btn:disabled{opacity:.45;cursor:not-allowed;}',
            '.hep-pager-select{height:26px;padding:0 6px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;color:#595959;font-size:12px;outline:none;font-family:inherit;}',
            '.hep-table tbody tr[data-no]{cursor:pointer;}',
            '.hep-modal{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;}',
            '.hep-modal-mask{position:absolute;top:0;right:0;bottom:0;left:0;background:rgba(0,0,0,.45);}',
            '.hep-modal-panel{position:relative;display:flex;flex-direction:column;width:min(980px,94vw);height:min(88vh,880px);background:#1F1F2C;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,.55);overflow:hidden;}',
            '.hep-modal-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #2E3142;font-size:14px;color:#b9c0d4;}',
            '.hep-modal-close{border:none;background:transparent;color:#b9c0d4;font-size:20px;line-height:1;cursor:pointer;}',
            '.hep-modal-close:hover{color:#fff;}',
            '.hep-modal-body{flex:1;overflow-y:auto;padding:20px;}',
            '.hep-detail-loading{padding:40px 0;text-align:center;color:#8b93a7;font-size:13px;}',
            '.hep-detail-no{color:#e8ebf5;}',
            '.hep-flow-scroll{width:100%;overflow-x:auto;}',
            '.hep-flow{width:max-content;margin:0 auto;}',
            '.hep-flow-top{display:flex;justify-content:center;}',
            '.hep-flow-top .hep-flow-card{width:300px;max-width:100%;}',
            '.hep-flow-fork{position:relative;height:26px;}',
            '.hep-fork-stem{position:absolute;left:50%;top:0;bottom:0;border-left:1px dashed #3A3F52;}',
            '.hep-fork-bar{position:absolute;top:50%;border-top:1px dashed #3A3F52;}',
            '.hep-flow-cols{display:flex;align-items:flex-start;justify-content:center;}',
            '.hep-flow-col{position:relative;flex:0 0 280px;min-width:0;}',
            '.hep-flow-col::before{content:"";position:absolute;left:50%;top:0;height:18px;border-left:1px dashed #3A3F52;}',
            '.hep-flow-col-head{padding:24px 0 10px;text-align:center;}',
            '.hep-flow-col-status{font-size:13px;color:#8b93a7;}',
            '.hep-flow-col-picker{margin-top:4px;font-size:13px;color:#e8ebf5;}',
            '.hep-flow-col-dur{margin-top:2px;font-size:13px;color:#e8ebf5;}',
            '.hep-flow-card{padding:12px;background:#262A38;border:1px solid #333849;text-align:center;}',
            '.hep-flow-card-line{font-size:13px;color:#e8ebf5;}',
            '.hep-flow-card-line .hep-dot{margin-right:6px;}',
            '.hep-flow-card-dur,.hep-flow-card-sub{margin-top:2px;font-size:13px;color:#e8ebf5;}',
            '.hep-flow-card-sub{color:#a8b0c4;}',
            '.hep-flow-tag{display:inline-block;margin-top:6px;padding:0 6px;border:1px solid #a61d24;border-radius:2px;background:#2A1215;color:#ff7875;font-size:12px;}',
            '.hep-flow-link{position:relative;padding:16px 0;text-align:center;}',
            '.hep-flow-link::before{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:1px dashed #3A3F52;}',
            '.hep-flow-skus{padding:12px;background:#262A38;border:1px solid #333849;text-align:center;}',
            '.hep-flow-sku{margin-bottom:12px;}',
            '.hep-flow-sku:last-child{margin-bottom:0;}',
            '.hep-flow-sku-line{font-size:13px;color:#e8ebf5;}',
            '.hep-flow-sku-line .hep-dot{margin-right:6px;}',
            '.hep-flow-sku-meta{margin-left:8px;color:#a8b0c4;}',
            '.hep-flow-sku-name{margin-top:2px;font-size:13px;color:#8b93a7;}',
            '.hep-flow-legend{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:18px;padding:10px 14px;border-top:1px solid #2E3142;font-size:12px;color:#8b93a7;}',
            '.hep-legend-item{display:inline-flex;align-items:center;}',
            '.hep-legend-dot{display:inline-block;width:10px;height:10px;margin-right:5px;border-radius:2px;}',

            // ====== 批次增强设置卡片 / 右下角浮动入口 ======
            '.hep-set{margin-top:10px;padding:12px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;font-size:12px;line-height:1.5;color:#334155;}',
            '.hep-set-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;}',
            '.hep-set-title{font-weight:600;font-size:13px;color:#0f172a;}',
            '.hep-set-badge{flex:0 0 auto;padding:1px 8px;border-radius:999px;background:#f1f5f9;color:#64748b;font-size:11px;line-height:18px;}',
            '.hep-set-opts{display:flex;flex-direction:column;gap:0;padding:2px 10px;border:1px solid #e8edf3;border-radius:8px;background:#fff;}',
            '.hep-set-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 0;cursor:pointer;user-select:none;}',
            '.hep-set-opt + .hep-set-opt{border-top:1px solid #f1f5f9;}',
            '.hep-set-label{font-size:12px;color:#334155;}',
            '.hep-switch{position:relative;display:inline-block;flex:0 0 auto;width:34px;height:18px;}',
            '.hep-switch input{position:absolute;width:0;height:0;opacity:0;margin:0;}',
            '.hep-switch i{position:absolute;top:0;right:0;bottom:0;left:0;border-radius:999px;background:#d5dbe3;transition:background .15s;}',
            '.hep-switch i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.25);transition:transform .15s;}',
            '.hep-switch input:checked + i{background:#2563eb;}',
            '.hep-switch input:checked + i::after{transform:translateX(16px);}',
            '.hep-switch input:focus-visible + i{box-shadow:0 0 0 3px rgba(37,99,235,.2);}',
            '.hep-set-info{display:flex;align-items:center;gap:8px;margin-top:8px;padding:7px 10px;border:1px solid #e8edf3;border-radius:8px;background:#fff;}',
            '.hep-set-k{flex:0 0 auto;font-size:11px;color:#94a3b8;}',
            '.hep-set-code{font-family:Consolas,"Courier New",monospace;font-size:13px;letter-spacing:1px;color:#15b1fe;word-break:break-all;}',
            '.hep-set-actions{display:flex;justify-content:flex-end;margin-top:8px;}',
            '.hep-set-reset{padding:5px 10px;border:1px solid #dbe3ec;border-radius:6px;background:#fff;color:#475569;font-size:11px;line-height:1.4;cursor:pointer;font-family:inherit;}',
            '.hep-set-reset:hover{border-color:#91d5ff;color:#1890ff;}',
            '.hep-set-note{margin-top:6px;font-size:11px;color:#94a3b8;line-height:1.5;}',
            '.hep-set-note:empty{display:none;}',
            '.hep-set-foot{margin-top:2px;color:#a8b3c2;}',
            '.hep-set-btn{position:fixed;right:16px;bottom:16px;z-index:2147483001;padding:6px 10px;border:1px solid #2563eb;border-radius:999px;background:#2563eb;color:#fff;font-size:12px;line-height:1.4;cursor:pointer;box-shadow:0 6px 18px rgba(15,23,42,.18);font-family:inherit;}',
            '.hep-set-btn:hover{background:#1d4ed8;border-color:#1d4ed8;}',
            '.hep-set-float{position:fixed;right:16px;bottom:56px;z-index:2147483002;width:250px;max-height:calc(100vh - 80px);overflow:auto;padding:10px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;box-shadow:0 16px 36px rgba(15,23,42,.18);display:none;}',
            '.hep-set-float .hep-set{margin-top:0;padding:0;border:none;background:transparent;}',

            // ====== 深色模式（html.hep-dark） ======
            '.hep-dark .hep-input{background:#1f1f1f;border-color:#434343;color:#e5e5e5;}',
            '.hep-dark .hep-input:focus{border-color:#3c6fd6;box-shadow:0 0 0 2px rgba(78,126,245,.25);}',
            '.hep-dark .hep-clear-btn{background:#1f1f1f;border-color:#434343;color:#7fa4ff;}',
            '.hep-dark .hep-input::placeholder{color:#8c8c8c;}',
            '.hep-dark .hep-muted .hippo-radio-label{color:#a6a6a6 !important;}',
            '.hep-dark .hep-stat-bar{color:#a6a6a6;}',
            '.hep-dark .hep-stat-seg{background:#262626;border-color:#303030;}',
            '.hep-dark .hep-stat-area{color:#d9d9d9;}',
            '.hep-dark .hep-stat-item{color:#a6a6a6;}',
            '.hep-dark .hep-stat-item b{color:#f0f0f0;}',
            '.hep-dark .hep-stat-sep{background:#303030;}',
            '.hep-dark .hep-stat-spin{border-color:#3a3a3a;border-top-color:#4e7ef5;}',
            '.hep-dark .hep-hist-head{color:#a6a6a6;}',
            '.hep-dark .hep-table thead th{background:#1f1f1f;border-bottom-color:#303030;color:#bfbfbf;}',
            '.hep-dark .hep-table td{border-bottom-color:#303030;color:#e5e5e5;}',
            '.hep-dark .hep-table tr:hover td{background:#262626;}',
            '.hep-dark .hep-table .hep-container{color:#bfbfbf;}',
            '.hep-dark .hep-opt-time{color:#e5e5e5;}',
            '.hep-dark .hep-no{color:#66a9ff;}',
            '.hep-dark .hep-wave{color:#a6a6a6;}',
            '.hep-dark .hep-tag{border-color:#7a5418;background:#2b2111;color:#f0b45b;}',
            '.hep-dark .hep-tag.error{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-merge{border-color:#3f6a2a;background:#162312;color:#95de64;}',
            '.hep-dark .hep-merge.hang{border-color:#7a5418;background:#2b2111;color:#f0c75e;}',
            '.hep-dark .hep-merge.front{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-empty{color:#8c8c8c;}',
            '.hep-dark .hep-pager{color:#a6a6a6;}',
            '.hep-dark .hep-pager-btn{background:#262626;border-color:#434343;color:#bfbfbf;}',
            '.hep-dark .hep-pager-btn:hover:not(:disabled){color:#7cc4ff;border-color:#3c6fd6;}',
            '.hep-dark .hep-pager-select{background:#262626;border-color:#434343;color:#e5e5e5;}',
            '.hep-dark .hep-timer{color:#e5e5e5;}',
            '.hep-dark .hep-modal-mask{background:rgba(0,0,0,.65);}',
            '.hep-dark .hep-modal-panel{background:#1F1F2C;box-shadow:0 8px 32px rgba(0,0,0,.55);}',
            '.hep-dark .hep-modal-head{border-bottom-color:#2E3142;color:#b9c0d4;}',
            '.hep-dark .hep-modal-close{color:#b9c0d4;}',
            '.hep-dark .hep-modal-close:hover{color:#fff;}',
            '.hep-dark .hep-flow-card,.hep-dark .hep-flow-skus{background:#262A38;border-color:#333849;}',
            '.hep-dark .hep-flow-card-line,.hep-dark .hep-flow-sku-line,.hep-dark .hep-flow-col-picker,' +
            '.hep-dark .hep-flow-col-dur,.hep-dark .hep-flow-card-dur{color:#e8ebf5;}',
            '.hep-dark .hep-flow-card-sub,.hep-dark .hep-flow-col-status,.hep-dark .hep-flow-sku-name,' +
            '.hep-dark .hep-flow-sku-meta{color:#a8b0c4;}',
            '.hep-dark .hep-detail-no{color:#e8ebf5;}',
            '.hep-dark .hep-detail-loading{color:#8b93a7;}',
            '.hep-dark .hep-fork-stem,.hep-dark .hep-flow-col::before,' +
            '.hep-dark .hep-flow-link::before{border-color:#3A3F52;}',
            '.hep-dark .hep-fork-bar{border-top-color:#3A3F52;}',
            '.hep-dark .hep-flow-tag{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-flow-legend{border-top-color:#2E3142;color:#8b93a7;}',
            '.hep-dark .hep-set-float{background:#1f1f1f;border-color:#303030;box-shadow:0 16px 36px rgba(0,0,0,.55);}',
            '.hep-dark .hep-set-float .hep-set{background:transparent;}',
            '.hep-dark .hep-set{background:#1f1f1f;border-color:#303030;color:#d9d9d9;}',
            '.hep-dark .hep-set-title{color:#e5e5e5;}',
            '.hep-dark .hep-set-badge{background:#2a2a2a;color:#bfbfbf;}',
            '.hep-dark .hep-set-opts,.hep-dark .hep-set-info{background:#262626;border-color:#303030;}',
            '.hep-dark .hep-set-opt + .hep-set-opt{border-top-color:#303030;}',
            '.hep-dark .hep-set-label{color:#d9d9d9;}',
            '.hep-dark .hep-switch i{background:#434343;}',
            '.hep-dark .hep-set-k{color:#8c8c8c;}',
            '.hep-dark .hep-set-code{color:#7cc4ff;}',
            '.hep-dark .hep-set-reset{background:#262626;border-color:#434343;color:#bfbfbf;}',
            '.hep-dark .hep-set-note{color:#8c8c8c;}',
            '.hep-dark .hep-set-foot{color:#8c8c8c;}'
        ].join('\n');
        (doc.head || doc.documentElement).appendChild(style);
    }

    // ====== 启动 ======
    function init() {
        injectCss();
        applyTheme(null);
        // 设置面板可能与本模块不在同一框架（条码面板只在其中一个窗口创建）：每个框架都尝试挂载
        let mountTries = 0;
        const mountTimer = setInterval(function () {
            if (mountSettings() || ++mountTries > 40) clearInterval(mountTimer);
        }, 500);
        setInterval(paintSettings, 2000);

        let tries = 0;
        const timer = setInterval(function () {
            if (hasBatchTable() && cardRoot()) {
                clearInterval(timer);
                state.started = true;
                sync();
                ensureDevice();
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadHistory();
                }, HISTORY_REFRESH_MS);
                loadOrders();
                loadPickStats();
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadOrders();
                }, 30000);
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadPickStats();
                }, 15000);
                // 数据仍是 30 秒一拉，但剩余时间按本地时钟每秒倒计时（只改数字，不动进度条）
                setInterval(tickCountdown, 1000);
            } else if (++tries > 180) {
                clearInterval(timer);
            }
        }, 1000);

        new MutationObserver(scheduleSync).observe(document.body, { childList: true, subtree: true });
        // 主题切换（html/body 的 class 或 data-theme 变化）后立即重新对齐
        const themeObserver = new MutationObserver(scheduleSync);
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        // 兜底：React 偶尔只改属性 / 复用节点，定时重新对齐一次
        setInterval(sync, 3000);
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && state.detailNo) closeDetail();
        });
    }

    GM_registerMenuCommand('设置后端地址', function () {
        const v = prompt('批次增强后端地址（/api 前缀，也可在设置面板中修改）', state.apiBase);
        if (v && v.trim()) {
            const next = v.trim().replace(/\/+$/, '');
            const api = findActiveApi();
            if (api) api.setBase(next);
            else {
                state.apiBase = next;
                GM_setValue('hep_api_base', next);
            }
            alert('已保存：' + next + '（刷新页面生效）');
        }
    });

    GM_registerMenuCommand('重新申请本机授权', function () {
        resetDevice(false);
    });

    exposeApi();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
