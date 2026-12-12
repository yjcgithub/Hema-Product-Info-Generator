/**
 * staff.js - 班组工作状态页
 *
 * 数据：GET  /api/staff/indicators?refresh=1   → 人员状态 + 派工回收指标
 *       GET  /api/staff/non-production        → 非生产状态（小休 / 离开 + 最后工种，data-fucker 看板）
 *       GET  /api/staff/status/:id            → 单人工作状态（1 工作中 / 0 小休）
 *       POST /api/staff/state                → 修改状态 { groupCompanyUserId, userState }
 *
 * 需要本机授权（与劳动能力页同一套流程）。写操作会真实影响现场人员，必须二次确认。
 */
(function () {
    'use strict';

    const API_BASE = window.__API_BASE__ || (location.protocol + '//' + location.host + '/api');
    const DEVICE_ID_KEY = '__DEVICE_ID__';
    const POLL_MS = 15000;
    const LOW_RATE = 0.2;
    const FEATURE_SYNC_MS = 60000;   // 整体功能开关最久 1 分钟同步一次
    const LS_AUTO_REFRESH = 'hep_staff_auto_refresh';

    const STATUS_TEXT = {
        working: '作业中',
        packing: '打包中',
        pai_and_not_confirm: '派单未领取',
        pai_and_receive: '派单已领取',
        resting: '空闲',
        not_working: '小休',
        leave: '离开'
    };
    const STATUS_CLS = {
        working: 'status-working',
        packing: 'status-packing',
        pai_and_not_confirm: 'status-pai',
        pai_and_receive: 'status-pai',
        resting: 'status-resting',
        not_working: 'status-not',
        leave: 'status-leave'
    };
    // 标签顺序（出现未收录的状态码时自动追加在末尾）
    const TAB_ORDER = ['working', 'packing', 'pai_and_not_confirm', 'pai_and_receive', 'resting', 'not_working', 'leave'];

    const deviceAuth = { deviceId: '', code: '', authorized: false };
    const state = {
        staff: [],
        counts: {},
        store: { shopCode: '', merchantCode: '', dispatchEnable: true, dispatchSuccessRate: null },
        sources: null,          // { indicators, resources } 两个上游接口是否成功
        sourceCounts: null,     // { indicators, resources, resourcesRaw, merged, onlyResources }
        tab: 'all',
        keyword: '',
        fuzzyItems: [],        // 班组里没有时，UMS 模糊搜索到的候选
        fuzzyFor: '',
        fuzzySeq: 0,
        fuzzyTimer: null,
        fuzzyState: {},        // gcuid -> 状态文案
        lowRateOnly: false,
        loading: false,
        loadedAt: 0,
        polling: null,
        autoRefresh: true,        // 自动刷新（页面开关，本机记忆）
        featureOn: true,          // 整体功能开关（管理页控制）
        savedAt: null,            // 本地存档时间
        stale: false,             // 当前展示的是否为存档（上游失败）
        showMetrics: false,       // 「指标接口」开关：关掉时隐藏回收率等列（基础模式）
        showAreas: true,          // 分区列是否有数据
        showCaps: true,           // 工种列是否有数据
        missing: 0,               // 本次未返回、用历史状态保留的人数
        tip: { pinned: false, personId: null, kind: null },   // 小弹窗状态
        staleReason: '',
        busyIds: {},
        live: {},               // 点「状态」查到的实时状态：id -> { text, code, at }
        liveBusy: {},           // 正在查实时状态的人
        staffRaw: [],           // indicators 原始名单（未合并）
        nonProd: null,          // 非生产状态：{ counts, items, byTask, fetchedAt, error }（合并进主表）
        loadingNonProd: false
    };

    const dom = {};
    ['authCard', 'mainPanel', 'deviceCode', 'authStatus', 'summary', 'statusTabs', 'searchInput',
        'lowRateOnly', 'queryStatus', 'staffBody', 'refreshBtn', 'toast', 'versionInfo',
        'autoRefreshSwitch', 'featureOffCard'
    ].forEach(function (id) { dom[id] = document.getElementById(id); });

    // ====== 小工具 ======
    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtDur(sec) {
        if (sec == null) return '—';
        const s = Math.max(0, Math.round(Number(sec)));
        if (s < 60) return s + ' 秒';
        const m = Math.floor(s / 60);
        if (m < 60) return m + ' 分' + (s % 60 ? (s % 60) + ' 秒' : '');
        const h = Math.floor(m / 60);
        return h + ' 时' + (m % 60 ? (m % 60) + ' 分' : '');
    }

    function fmtRate(rate) {
        if (rate == null) return '—';
        return (rate * 100).toFixed(1).replace(/\.0$/, '') + '%';
    }

    function rateCls(rate) {
        if (rate == null) return '';
        if (rate < LOW_RATE) return 'rate-low';
        if (rate < 0.5) return 'rate-mid';
        return 'rate-high';
    }

    function showToast(msg, type) {
        if (!dom.toast) return;
        dom.toast.textContent = msg;
        dom.toast.style.background = type === 'error' ? 'rgba(190, 20, 24, .94)' : 'rgba(31, 35, 41, .92)';
        dom.toast.style.display = '';
        clearTimeout(showToast._t);
        showToast._t = setTimeout(function () { dom.toast.style.display = 'none'; }, 2600);
    }

    // ====== 请求 ======
    function apiFetch(path, options) {
        const opts = options || {};
        const headers = { 'Content-Type': 'application/json' };
        if (deviceAuth.deviceId) headers['X-Device-Id'] = deviceAuth.deviceId;
        const init = { method: opts.method || 'GET', headers: headers };
        if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
        return fetch(API_BASE + path, init).then(function (r) {
            return r.text().then(function (text) {
                let data;
                try { data = JSON.parse(text); }
                catch (e) { throw new Error('接口返回异常（HTTP ' + r.status + '）'); }
                if (r.status === 401 || r.status === 403) {
                    if (data && (data.code === 'device-required' || data.code === 'device-unauthorized')) {
                        deviceAuth.authorized = false;
                        showAuthCard(data.message || '本机未授权');
                        startAuthPolling();
                    }
                    throw new Error((data && data.message) || '本机未授权，请先完成授权');
                }
                return data;
            });
        });
    }

    // ====== 本机授权（与 labour.js 同一套流程） ======
    let authPollTimer = null;

    function getDeviceId() {
        try {
            let id = localStorage.getItem(DEVICE_ID_KEY);
            if (id && /^[A-Za-z0-9_-]{8,64}$/.test(id)) return id;
            id = 'dev-' + (window.crypto && crypto.randomUUID
                ? crypto.randomUUID().replace(/-/g, '')
                : (Date.now().toString(36) + Math.random().toString(36).slice(2, 10)));
            localStorage.setItem(DEVICE_ID_KEY, id);
            return id;
        } catch (e) {
            return 'dev-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        }
    }

    function showAuthCard(message) {
        if (dom.authCard) dom.authCard.style.display = '';
        if (dom.mainPanel) dom.mainPanel.style.display = 'none';
        if (dom.deviceCode) dom.deviceCode.textContent = deviceAuth.code || '----';
        if (dom.authStatus) dom.authStatus.textContent = message || '等待管理员授权…（每 3 秒自动检测）';
    }

    function enterMain() {
        if (authPollTimer) { clearInterval(authPollTimer); authPollTimer = null; }
        if (!state.featureOn) { showFeatureOff(); return; }
        if (dom.authCard) dom.authCard.style.display = 'none';
        if (dom.featureOffCard) dom.featureOffCard.style.display = 'none';
        if (dom.mainPanel) dom.mainPanel.style.display = '';
        // 先用本地存档秒开（不打扰上游），再拉实时数据覆盖
        loadIndicators({ persisted: true }).then(function () {
            if (!state.featureOn) return;
            loadIndicators({ refresh: true });
            loadNonProd(true);
        });
        startAutoRefresh();
    }

    function claimDevice() {
        return fetch(API_BASE + '/device-auth/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: deviceAuth.deviceId })
        }).then(function (r) { return r.json(); }).then(function (data) {
            if (!data || !data.success) throw new Error((data && data.message) || '获取本机识别码失败');
            deviceAuth.code = String(data.code || '');
            deviceAuth.authorized = data.authorized === true;
            if (dom.deviceCode) dom.deviceCode.textContent = deviceAuth.code || '----';
            return deviceAuth.authorized;
        });
    }

    function checkDeviceStatus(silent) {
        if (!deviceAuth.deviceId) return Promise.resolve(false);
        return fetch(API_BASE + '/device-auth/status?deviceId=' + encodeURIComponent(deviceAuth.deviceId))
            .then(function (r) { return r.json(); })
            .then(function (data) {
                if (!data || !data.success) throw new Error((data && data.message) || '查询授权状态失败');
                deviceAuth.code = String(data.code || deviceAuth.code || '');
                deviceAuth.authorized = data.authorized === true;
                if (dom.deviceCode) dom.deviceCode.textContent = deviceAuth.code || '----';
                if (deviceAuth.authorized) enterMain();
                else if (!silent) showAuthCard('等待管理员授权…（每 3 秒自动检测）');
                return deviceAuth.authorized;
            })
            .catch(function (err) {
                if (!silent) showAuthCard('授权状态查询失败：' + (err.message || '未知错误'));
                return false;
            });
    }

    function startAuthPolling() {
        if (authPollTimer) return;
        authPollTimer = setInterval(function () {
            if (!deviceAuth.authorized) checkDeviceStatus(true);
        }, 3000);
    }

    function initDeviceAuth() {
        deviceAuth.deviceId = getDeviceId();
        showAuthCard('正在获取本机识别码…');
        claimDevice()
            .then(function (authorized) {
                if (authorized) { enterMain(); return null; }
                return checkDeviceStatus(false);
            })
            .then(function () { startAuthPolling(); })
            .catch(function (err) {
                showAuthCard(err.message || '获取本机识别码失败');
                startAuthPolling();
            });
    }

    // ====== 数据 ======
    function loadIndicators(opts) {
        const o = opts || {};
        if (state.loading) return Promise.resolve();
        state.loading = true;
        if (dom.refreshBtn) dom.refreshBtn.disabled = true;
        if (dom.queryStatus) dom.queryStatus.textContent = '正在加载班组状态…';
        const q = o.persisted ? '?persisted=1' : (o.refresh ? '?refresh=1' : '');
        return apiFetch('/staff/indicators' + q)
            .then(function (data) {
                if (!data || !data.success) throw new Error((data && data.message) || '加载班组状态失败');
                state.staffRaw = Array.isArray(data.staff) ? data.staff : [];
                rebuildStaff();
                pruneLive();          // 普通行以列表为准；未返回行保留手动查到的实时状态
                state.counts = data.counts || {};
                state.store = {
                    shopCode: data.shopCode || '',
                    merchantCode: data.merchantCode || '',
                    dispatchEnable: data.dispatchEnable !== false,
                    dispatchSuccessRate: data.dispatchSuccessRate || null
                };
                state.sources = data.sources || null;
                state.sourceCounts = data.sourceCounts || null;
                state.loadedAt = data.fetchedAt || Date.now();
                state.missing = data.missing || 0;
                state.savedAt = data.savedAt || null;              // 存档时间
                state.stale = !!data.stale;                        // 上游失败、展示的是存档
                state.staleReason = data.staleReason || '';
                render();
                if (dom.queryStatus) {
                    const sc = state.sourceCounts;
                    // 指标接口关闭时没有指标概念，不显示这个拆分
                    const onlyList = sc ? (sc.onlyList != null ? sc.onlyList : (sc.onlyResources || 0)) : 0;
                    const detail = (sc && state.showMetrics)
                        ? '（有指标 ' + (sc.metrics != null ? sc.metrics : sc.indicators) + ' 人 + 仅名单 ' + onlyList + ' 人）'
                        : '';
                    const missingNote = state.missing ? '（含未返回 ' + state.missing + ' 人）' : '';
                    dom.queryStatus.textContent = '共 ' + state.staff.length + ' 人' + missingNote + detail + ' · ' +
                        new Date(state.loadedAt).toLocaleTimeString('zh-CN', { hour12: false }) +
                        (data.cached && !o.persisted ? '（缓存）' : '') +
                        (state.savedAt ? ' · 存档 ' + new Date(state.savedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '') +
                        (state.stale ? ' · ⚠ 上游失败，显示的是存档' : '') +
                        (state.autoRefresh ? '' : ' · 自动刷新已关（点「刷新」手动更新）');
                }
            })
            .catch(function (err) {
                if (dom.queryStatus) dom.queryStatus.textContent = '加载失败：' + (err.message || '未知错误');
            })
            .finally(function () {
                state.loading = false;
                if (dom.refreshBtn) dom.refreshBtn.disabled = false;
            });
    }

    // ====== 非生产状态（小休 / 离开 + 最后工种）======
    function loadNonProd(refresh) {
        if (state.loadingNonProd) return Promise.resolve();
        state.loadingNonProd = true;
        return apiFetch('/staff/non-production' + (refresh ? '?refresh=1' : ''))
            .then(function (data) {
                if (!data || !data.success) throw new Error((data && data.message) || '读取非生产状态失败');
                state.nonProd = {
                    fetchedAt: data.fetchedAt || Date.now(),
                    counts: data.counts || {},
                    items: Array.isArray(data.items) ? data.items : [],
                    byTask: Array.isArray(data.byTask) ? data.byTask : [],
                    error: data.statusOk === false ? (data.statusMessage || '工种接口暂时不可用') : ''
                };
            })
            .catch(function (err) {
                state.nonProd = state.nonProd || { counts: {}, items: [], byTask: [] };
                state.nonProd.error = err.message || '读取非生产状态失败';
            })
            .then(function () {
                state.loadingNonProd = false;
                rebuildStaff();
                render();
            });
    }

    // 把「生产（indicators）」和「非生产（queryStaffConfig）」两份名单合成一张表：
    //  · 同一人（groupCompanyUserId）只留一行，指标/分区/工种用 indicators，状态/时长/最后工种优先用非生产接口
    //  · 只在非生产接口里出现的人（例如长期「离开」）也补进列表，指标留空
    function rebuildStaff() {
        const raw = Array.isArray(state.staffRaw) ? state.staffRaw : [];
        const npItems = (state.nonProd && Array.isArray(state.nonProd.items)) ? state.nonProd.items : [];
        const npMap = {};
        npItems.forEach(function (it) { if (it && it.id) npMap[it.id] = it; });
        const known = {};
        const merged = raw.map(function (s) {
            const np = npMap[s.id];
            if (!np) return Object.assign({}, s, { notReturned: !!s.notReturned });
            known[s.id] = true;
            const npCode = String(np.statusCode || '');
            // 非生产接口给的是「全量真实状态」：离开 > 小休/作业中；indicators 未返回时也用它兜底
            const useNp = npCode === 'leave' || s.notReturned || !s.statusCode ||
                (npCode && npCode !== 'working' && s.statusCode !== npCode);
            const row = Object.assign({}, s, {
                npStatus: np.statusText,
                npCode: npCode,
                taskText: np.taskText || s.taskText || '',
                leaveAt: np.beginAt || null
            });
            if (useNp) {
                row.statusCode = npCode || s.statusCode;
                row.statusText = np.statusText || s.statusText;
                row.statusDuration = np.durationSec;
            }
            return row;
        });
        npItems.forEach(function (np) {
            if (!np || !np.id || known[np.id]) return;
            merged.push({
                id: String(np.id),
                name: String(np.name || ''),
                statusCode: String(np.statusCode || ''),
                statusText: String(np.statusText || ''),
                statusDuration: np.durationSec,
                taskText: np.taskText || '',
                leaveAt: np.beginAt || null,
                areas: [],
                capacities: [],
                hasMetrics: false,
                fromNonProd: true
            });
        });
        state.staff = merged;
    }

    // 刷新拿到新数据后：普通行以列表为准（丢掉之前的实时查询结果）；
    // 「未返回」行仍保留手动查到的结果，直到它重新出现在列表里。
    function pruneLive() {
        if (!state.live) return;
        Object.keys(state.live).forEach(function (id) {
            const row = (state.staff || []).find(function (x) { return x.id === id; });
            if (row && !row.notReturned) delete state.live[id];
        });
    }

    // 状态开始时间：同一天只显示 时:分，跨天补 MM-DD（小休久了也能看出是哪天开始的）
    function fmtClock(iso) {
        if (!iso) return '';
        const d = new Date(iso);
        if (isNaN(d.getTime())) return '';
        const now = new Date();
        const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
        const hm = d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
        if (sameDay) return hm;
        const pad = function (n) { return String(n).padStart(2, '0'); };
        return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + hm;
    }

    function startAutoRefresh() {
        if (state.polling) return;
        state.polling = setInterval(function () {
            if (!document.hidden && deviceAuth.authorized && state.autoRefresh) { loadIndicators(); loadNonProd(); }
        }, POLL_MS);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden && deviceAuth.authorized && state.autoRefresh) { loadIndicators(); loadNonProd(); }
        });
    }

    // ====== 自动刷新开关（页面级，记在本机） ======
    function applyAutoRefresh(on) {
        state.autoRefresh = !!on;
        try { localStorage.setItem(LS_AUTO_REFRESH, state.autoRefresh ? '1' : '0'); } catch (e) { /* 忽略 */ }
        if (dom.autoRefreshSwitch) dom.autoRefreshSwitch.checked = state.autoRefresh;
        if (!state.autoRefresh && dom.queryStatus && deviceAuth.authorized) {
            dom.queryStatus.textContent = '自动刷新已关闭，点「刷新」手动更新';
        }
        if (state.autoRefresh && deviceAuth.authorized) { loadIndicators(); loadNonProd(); }
    }

    function initSwitches() {
        let saved = null;
        try { saved = localStorage.getItem(LS_AUTO_REFRESH); } catch (e) { /* 忽略 */ }
        state.autoRefresh = saved === '0' ? false : true;
        if (dom.autoRefreshSwitch) {
            dom.autoRefreshSwitch.checked = state.autoRefresh;
            dom.autoRefreshSwitch.addEventListener('change', function () {
                applyAutoRefresh(dom.autoRefreshSwitch.checked);
            });
        }
    }

    // ====== 整体功能开关（同「劳动能力」：管理页「班组状态」关闭后，本页停用） ======
    function loadStaffFeature() {
        return fetch(API_BASE + '/features')
            .then(function (r) { return r.json(); })
            .then(function (d) {
                const f = (d && d.data) || {};
                const on = f.staffQuery !== false;
                const metrics = f.staffIndicators === true;   // 默认关闭：基础模式
                const changed = on !== state.featureOn || metrics !== state.showMetrics;
                state.featureOn = on;
                state.showMetrics = metrics;
                applyMetricsClass();
                if (changed) { renderSummary(); renderTabs(); renderTable(); }
                if (on) {
                    if (dom.featureOffCard) dom.featureOffCard.style.display = 'none';
                    if (deviceAuth.authorized) { loadIndicators({ refresh: true }); startAutoRefresh(); }
                } else {
                    showFeatureOff();
                }
            })
            .catch(function () { /* 读取失败保持当前状态 */ });
    }

    // 指标接口关闭 → 基础模式：隐藏回收率 / 派单回收 / 连续回收三列与低回收率筛选
    // 样式类每次都应用（首次进入时开关值没“变化”，不能用变化判断）
    function applyMetricsClass() {
        const table = document.querySelector('.staff-table');
        if (table) table.classList.toggle('no-metrics', !state.showMetrics);
        // 分区 / 工种：列表里没有任何人有该字段时整列隐藏（不显示一列「—」）
        const list = state.staff || [];
        const hasAreas = list.some(function (s) { return s.areas && s.areas.length; });
        const hasCaps = list.some(function (s) { return s.capacities && s.capacities.length; });
        state.showAreas = hasAreas;
        state.showCaps = hasCaps;
        if (table) {
            table.classList.toggle('no-areas', !hasAreas);
            table.classList.toggle('no-caps', !hasCaps);
        }
        const lowRate = dom.lowRateOnly && dom.lowRateOnly.closest('.check');
        if (lowRate) lowRate.style.display = state.showMetrics ? '' : 'none';
        if (!state.showMetrics) {
            if (dom.lowRateOnly) dom.lowRateOnly.checked = false;
            state.lowRateOnly = false;
        }
    }

    function applyMetricsMode() {
        applyMetricsClass();
        renderSummary();
        renderTabs();
        renderTable();
    }

    // 功能被关闭：隐藏主面板、停掉轮询，只留提示
    function showFeatureOff() {
        if (state.polling) { clearInterval(state.polling); state.polling = null; }
        if (dom.mainPanel) dom.mainPanel.style.display = 'none';
        if (dom.authCard) dom.authCard.style.display = 'none';
        if (dom.featureOffCard) dom.featureOffCard.style.display = '';
    }

    function initFeatureSync() {
        loadStaffFeature();
        setInterval(function () { if (!document.hidden) loadStaffFeature(); }, FEATURE_SYNC_MS);
        try {
            if (typeof BroadcastChannel === 'function') {
                const ch = new BroadcastChannel('hep-features');
                ch.onmessage = function () { loadStaffFeature(); };
            }
        } catch (e) { /* 忽略 */ }
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) loadStaffFeature();
        });
    }

    // ====== 小弹窗（groupCompanyUserId / 分区 / 工种全量） ======
    const tip = { el: null, pinned: false, personId: null, kind: null, hideTimer: null };

    function ensureTip() {
        if (!tip.el) {
            tip.el = document.createElement('div');
            tip.el.className = 'tip';
            tip.el.style.display = 'none';
            tip.el.addEventListener('mouseenter', function () { clearTimeout(tip.hideTimer); });
            tip.el.addEventListener('mouseleave', function () { if (!tip.pinned) hideTip(); });
            document.body.appendChild(tip.el);
        }
        return tip.el;
    }

    function tipContentOf(personId, kind) {
        const s = (state.staff || []).find(function (x) { return x.id === personId; });
        if (!s) return null;
        if (kind === 'uid') {
            return '<div class="tip-title">' + esc(s.name) + '</div>' +
                '<div class="tip-line mono">GCUID: ' + esc(s.id) + '</div>' +
                (s.notReturned ? '<div class="tip-line muted">本次未返回 · 最后状态 ' + esc(s.statusText || '') + '</div>' : '');
        }
        if (kind === 'areas') {
            const list = s.areas || [];
            if (!list.length) return null;
            return '<div class="tip-title">分区（' + list.length + '）</div>' + list.map(function (a) {
                const name = String(a.name || '').replace(/\*.*$/, '') || a.code;
                return '<div class="tip-line">· ' + esc(name) + (a.code ? ' <span class="muted">' + esc(a.code) + '</span>' : '') + '</div>';
            }).join('');
        }
        if (kind === 'caps') {
            const list = s.capacities || [];
            if (!list.length) return null;
            return '<div class="tip-title">工种（' + list.length + '）</div>' + list.map(function (c) {
                return '<div class="tip-line">· ' + esc(c.name || c.code) +
                    (c.code ? ' <span class="muted">' + esc(c.code) + '</span>' : '') +
                    (c.subCount ? ' <span class="muted">· ' + c.subCount + ' 个子分区</span>' : '') + '</div>';
            }).join('');
        }
        return null;
    }

    function placeTip(rect) {
        const el = ensureTip();
        el.style.display = 'block';
        el.style.left = '0px';
        el.style.top = '0px';
        const w = el.offsetWidth, h = el.offsetHeight, margin = 8;
        let left = rect.left;
        if (left + w > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - w - margin);
        let top = rect.bottom + 6;
        if (top + h > window.innerHeight - margin && rect.top - h - 6 > margin) top = rect.top - h - 6;
        el.style.left = Math.round(left) + 'px';
        el.style.top = Math.round(Math.max(margin, top)) + 'px';
    }

    function showTip(personId, kind, rect, pinned) {
        const html = tipContentOf(personId, kind);
        if (!html) return;
        const el = ensureTip();
        el.innerHTML = html;
        el.classList.toggle('pinned', !!pinned);
        tip.pinned = !!pinned;
        tip.personId = personId;
        tip.kind = kind;
        placeTip(rect);
    }

    function hideTip() {
        clearTimeout(tip.hideTimer);
        tip.pinned = false;
        tip.personId = null;
        tip.kind = null;
        if (tip.el) tip.el.style.display = 'none';
    }

    // ====== 「设置为」气泡：未返回人员的状态二选一 ======
    const setMenu = { el: null, id: null };

    // 按 id 找人：主表优先，其次 UMS 模糊候选（GCUID）
    function personOf(id) {
        const inMain = (state.staff || []).find(function (x) { return x.id === id; });
        if (inMain) return inMain;
        const fz = (state.fuzzyItems || []).find(function (x) { return String(x.gcuid || '') === String(id); });
        if (fz) return { id: String(id), name: fz.name || '', fuzzy: true };
        return null;
    }

    function ensureSetMenu() {
        if (setMenu.el) return setMenu.el;
        const el = document.createElement('div');
        el.className = 'set-menu';
        el.style.display = 'none';
        el.setAttribute('role', 'dialog');
        el.innerHTML =
            '<div class="set-menu-title"></div>' +
            '<div class="set-menu-hint"></div>' +
            '<div class="set-menu-actions">' +
                '<button type="button" class="set-menu-btn warn" data-set-target="0">设为小休</button>' +
                '<button type="button" class="set-menu-btn ok" data-set-target="1">设为工作中</button>' +
            '</div>';
        el.addEventListener('click', function (e) {
            const btn = e.target.closest ? e.target.closest('[data-set-target]') : null;
            if (!btn) return;
            const id = setMenu.id;
            if (!id) return;
            const person = personOf(id);
            const target = Number(btn.getAttribute('data-set-target'));
            hideSetMenu();
            if (person) sendStateChange(id, target, person.name, target === 0);
        });
        document.body.appendChild(el);
        setMenu.el = el;
        return el;
    }

    function hideSetMenu() {
        setMenu.id = null;
        if (setMenu.el) setMenu.el.style.display = 'none';
    }

    function showSetMenu(id, rect) {
        const person = personOf(id);
        if (!person) return;
        const el = ensureSetMenu();
        setMenu.id = id;
        const title = el.querySelector('.set-menu-title');
        if (title) title.textContent = '设置「' + person.name + '」的状态';
        const hintEl = el.querySelector('.set-menu-hint');
        if (hintEl) {
            const hint = [];
            if (state.stale) {
                const mins = state.savedAt ? Math.max(1, Math.round((Date.now() - state.savedAt) / 60000)) : 0;
                hint.push('上游接口暂时不可用，当前显示的是 ' + (mins ? mins + ' 分钟前' : '上次') + '的存档数据');
            }
            if (person.notReturned) hint.push('本次接口未返回该人员，显示的是最后已知状态');
            if (person.fuzzy) hint.push('该人员来自 UMS 用户中心（不在外场派工数据里）');
            hint.push('设置后立即生效');
            hintEl.textContent = hint.join('；');
        }
        el.style.display = 'block';
        el.style.left = '0px';
        el.style.top = '0px';
        const w = el.offsetWidth, h = el.offsetHeight, margin = 8;
        let left = rect.right - w;                       // 右侧对齐触发按钮
        if (left < margin) left = margin;
        if (left + w > window.innerWidth - margin) left = window.innerWidth - w - margin;
        let top = rect.bottom + 6;
        if (top + h > window.innerHeight - margin && rect.top - h - 6 > margin) top = rect.top - h - 6;
        el.style.left = Math.round(Math.max(margin, left)) + 'px';
        el.style.top = Math.round(Math.max(margin, top)) + 'px';
    }

    // ====== 渲染 ======
    function visibleStaff() {
        const kw = state.keyword.trim().toLowerCase();
        return state.staff.filter(function (s) {
            if (state.tab === '__missing') {
                if (!s.notReturned) return false;
            } else if (state.tab !== 'all' && s.statusCode !== state.tab) return false;
            if (state.lowRateOnly) {
                if (s.recoverRate == null) return false;
                if (s.recoverRate >= LOW_RATE) return false;
            }
            if (kw && String(s.name || '').toLowerCase().indexOf(kw) < 0) return false;
            return true;
        });
    }

    function renderSourceChips() {
        renderSummary();
    }

    // 只统计本次接口返回的人；未返回的人单独用「未返回」计数，避免把离场的人算进作业中/小休
    function currentCounts() {
        const c = {};
        (state.staff || []).forEach(function (s) {
            if (s.notReturned) return;
            c[s.statusCode] = (c[s.statusCode] || 0) + 1;
        });
        return c;
    }

    function renderSummary() {
        if (!dom.summary) return;
        const c = currentCounts();
        const DOT_CLS = {
            working: 'dot-working', packing: 'dot-working',
            pai_and_not_confirm: 'dot-pai', pai_and_receive: 'dot-pai',
            resting: 'dot-resting', not_working: 'dot-not', leave: 'dot-leave'
        };
        // 只显示实际有人的状态（0 人的不占位）
        const chips = Object.keys(c).filter(function (k) { return c[k]; }).sort(function (a, b) {
            const ia = TAB_ORDER.indexOf(a), ib = TAB_ORDER.indexOf(b);
            return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        }).map(function (k) {
            const label = STATUS_TEXT[k] || ((state.staff.find(function (s) { return s.statusCode === k; }) || {}).statusText) || k;
            return '<span class="chip"><i class="dot ' + (DOT_CLS[k] || 'dot-not') + '"></i>' + esc(label) + ' <b>' + c[k] + '</b></span>';
        }).join('');
        const store = state.store.shopCode
            ? '<span class="chip">门店 <b>' + esc(state.store.shopCode) + '</b>' + (state.store.merchantCode ? ' · ' + esc(state.store.merchantCode) : '') + '</span>'
            : '';
        const rate = state.showMetrics && state.store.dispatchSuccessRate
            ? '<span class="chip">派单成功率 <b>' + esc(state.store.dispatchSuccessRate) + '</b></span>'
            : '';
        // 当前工种分布（来自非生产接口的 queryStaffStatus 分组）——原来卡片里的信息，合并后放到摘要行
        const np = state.nonProd;
        const taskChip = np && (np.byTask || []).length
            ? '<span class="chip" title="' + esc((np.byTask || []).map(function (t) {
                return (t.text || t.code) + ' ' + (t.count || 0) + ' 人' + ((t.names || []).length ? '（' + (t.names || []).join('、') + '）' : '');
            }).join('\n')) + '">当前工种 ' + (np.byTask || []).map(function (t) {
                return esc(t.text || t.code) + ' <b>' + (t.count || 0) + '</b>';
            }).join(' · ') + '</span>'
            : '';
        const missingChip = state.missing
            ? '<span class="chip" style="color:#b06b00;border-color:#ffd591;background:#fff7e6" title="以前接口返回过、本次没返回，用最后已知状态保留显示">' +
              '未返回 <b>' + state.missing + '</b></span>'
            : '';
        const modeChip = state.showMetrics
            ? ''
            : '<span class="chip" title="管理页「指标接口」「资源接口」已关闭，只显示工作状态"><b>基础模式</b> · 仅工作状态</span>';
        const off = state.store.dispatchEnable === false
            ? '<span class="chip" style="color:#cf1322;border-color:#ffa39e;background:#fff1f0">派单已停用</span>'
            : '';
        const sc = state.sourceCounts;
        let src = '';
        if (sc) {
            const parts = [];
            if (sc.indicatorsEnabled) parts.push('指标 <b>' + sc.indicators + '</b>');
            if (sc.resourcesEnabled) parts.push('资源 <b>' + sc.resources + '</b>');
            if (sc.pickStatus != null) parts.push('拣货 <b>' + sc.pickStatus + '</b>');
            src = '<span class="chip" title="各数据源名单取并集（按人员 ID 去重）；可在管理页开关控制调用哪些接口">' +
                parts.join(' + ') + ' = <b>' + sc.merged + '</b> 人</span>';
        }
        // 只有「已启用但请求失败」才提示；主动关闭的数据源不算失败
        const failed = [];
        const enabled = (state.sources && state.sources.enabled) || {};
        if (state.sources) {
            if (enabled.indicators && state.sources.indicators === false) failed.push('指标');
            if (enabled.resources && state.sources.resources === false) failed.push('资源');
            if (state.sources.pickStatus === false) failed.push('拣货状态');
        }
        const srcWarn = failed.length
            ? '<span class="chip" style="color:#b06b00;border-color:#ffd591;background:#fff7e6">' +
              failed.join(' / ') + ' 接口失败，名单可能不全</span>'
            : '';
        dom.summary.innerHTML = store + chips + taskChip + rate + off + src + srcWarn + missingChip + modeChip;
    }

    // 标签按实际出现的状态动态生成：已收录的按固定顺序，未收录的排在后面（用上游文案）
    function renderTabs() {
        if (!dom.statusTabs) return;
        const counts = currentCounts();
        const known = TAB_ORDER.filter(function (k) { return counts[k]; });
        const extra = Object.keys(counts).filter(function (k) { return TAB_ORDER.indexOf(k) < 0 && counts[k]; });
        const labelOf = function (code) {
            if (STATUS_TEXT[code]) return STATUS_TEXT[code];
            const found = state.staff.find(function (s) { return s.statusCode === code; });
            return (found && found.statusText) || code;
        };
        let tabs = [{ key: 'all', label: '全部', n: state.staff.length - state.missing }].concat(
            known.concat(extra).map(function (k) { return { key: k, label: labelOf(k), n: counts[k] }; })
        );
        if (state.missing) tabs = tabs.concat([{ key: '__missing', label: '未返回', n: state.missing }]);
        dom.statusTabs.innerHTML = tabs.map(function (t) {
            return '<button type="button" class="tab' + (state.tab === t.key || (t.key === 'all' && state.tab === 'all') ? ' active' : '') +
                '" data-tab="' + esc(t.key) + '">' + esc(t.label) + ' ' + t.n + '</button>';
        }).join('');
    }

    function isVirtualArea(code) {
        return /Virtual/i.test(String(code || ''));
    }

    const TAG_MAX = 3;

    // 标签过多会把操作列挤出屏幕：最多展示 3 个，其余折叠成 +N（title 里给全量）
    function tagHtml(items) {
        if (!items || !items.length) return '<span class="tag-empty">—</span>';
        const shown = items.slice(0, TAG_MAX);
        const rest = items.length - shown.length;
        let html = shown.map(function (x) {
            return '<span class="tag' + (x.virtual ? ' tag-virtual' : '') + '" title="' + esc(x.title || x.text) + '">' + esc(x.text) + '</span>';
        }).join('');
        if (rest > 0) {
            html += '<span class="tag tag-more" title="' + esc(items.map(function (x) { return x.title || x.text; }).join('\n')) + '">+' + rest + '</span>';
        }
        return html;
    }

    // 整格的悬停提示：把所有分区（名称 + 编码）都列出来
    function areaTitle(areas) {
        if (!areas || !areas.length) return '';
        return '分区（' + areas.length + '）：\n' + areas.map(function (a) {
            const name = String(a.name || '').replace(/\*.*$/, '') || a.code;
            return '· ' + name + (a.code ? '（' + a.code + '）' : '');
        }).join('\n');
    }

    function areaTags(areas) {
        if (!areas || !areas.length) return '<span class="tag-empty">—</span>';
        return tagHtml(areas.map(function (a) {
            const name = String(a.name || a.code || '').replace(/\*.*$/, '');
            return { text: name || a.code, title: a.code, virtual: isVirtualArea(a.code) };
        }));
    }

    // 整格的悬停提示：把所有工种（名称 + 编码 + 子分区数）都列出来
    function capTitle(caps) {
        if (!caps || !caps.length) return '';
        return '工种（' + caps.length + '）：\n' + caps.map(function (c) {
            return '· ' + (c.name || c.code) + (c.code ? '（' + c.code + '）' : '') +
                (c.subCount ? ' · ' + c.subCount + ' 个子分区' : '');
        }).join('\n');
    }

    function capTags(caps) {
        if (!caps || !caps.length) return '<span class="tag-empty">—</span>';
        return tagHtml(caps.map(function (c) {
            return {
                text: esc(c.name || c.code) + (c.subCount ? '·' + c.subCount : ''),
                title: (c.name || c.code) + (c.code ? '（' + c.code + '）' : '') +
                    (c.subCount ? ' · ' + c.subCount + ' 个子分区' : '')
            };
        }));
    }

    function actionHtml(s) {
        if (state.busyIds[s.id]) {
            return '<span class="act-cell"><button type="button" class="btn btn-sm" disabled>处理中…</button></span>';
        }
        // 状态不可信时一律改成「设置为」气泡自选：
        //  · state.stale：上游失败，整页都是存档数据
        //  · s.notReturned：本次未返回，只有最后已知状态
        if (state.stale || s.notReturned) {
            const why = state.stale ? '上游接口暂时不可用，当前显示的是存档数据'
                : '本次接口未返回该人员，显示的是最后已知状态';
            return '<span class="act-cell">' +
                '<button type="button" class="btn btn-outline btn-sm set-state-btn" data-set-id="' + esc(s.id) +
                '" aria-haspopup="dialog" title="' + esc(why) + '，请手动选择目标状态">设置为</button>' +
                '</span>';
        }
        // 优先用「点状态查到的实时结果」判断当前状态；没有就用列表数据
        const lv = state.live && state.live[s.id];
        const curCode = (lv && lv.code) ? lv.code : s.statusCode;
        // 小休 / 离开 都算「不在生产」，按钮给「恢复工作中」；其余给「设为小休」
        const isResting = curCode === 'not_working' || curCode === 'leave';
        const target = isResting ? 1 : 0;
        const label = isResting ? '恢复工作中' : '设为小休';
        const cls = isResting ? 'btn-ok' : 'btn-warn';
        return '<span class="act-cell">' +
            '<button type="button" class="btn btn-sm ' + cls + '" data-state-id="' + esc(s.id) +
            '" data-state-target="' + target + '" data-state-name="' + esc(s.name) + '">' + label + '</button>' +
            '</span>';
    }

    // ====== 点「状态」查实时状态（/api/staff/status/:id，直接问上游，不走 10 秒缓存）======
    function queryLiveStatus(id, name) {
        if (!id || state.liveBusy[id]) return;
        state.liveBusy[id] = true;
        renderTable();
        apiFetch('/staff/status/' + encodeURIComponent(id))
            .then(function (data) {
                let text = '未知';
                let code = '';
                if (data && data.success) {
                    const st = Number(data.status);
                    if (st === 1) { text = '工作中'; code = 'working'; }
                    else if (st === 0) { text = '小休'; code = 'not_working'; }
                    else { text = data.state || '未知'; }
                } else {
                    text = '查询失败';
                }
                state.live[id] = { text: text, code: code, at: Date.now() };
            })
            .catch(function () {
                state.live[id] = { text: '查询失败', code: '', at: Date.now() };
            })
            .then(function () {
                delete state.liveBusy[id];
                renderTable();
            });
    }

    function liveNote(id) {
        const lv = state.live[id];
        if (!lv) return '';
        const t = new Date(lv.at).toLocaleTimeString('zh-CN', { hour12: false });
        return '<span class="status-live-note" title="点「状态」实时查询（不走缓存）的结果">实时 ' + t + '</span>';
    }

    // 状态格：点一下查该人员的实时状态；已有实时结果时同时显示时间
    // 状态列：
    //  · 普通行：状态来自列表（自动 / 手动刷新），不再提供手动「查状态」
    //  · 未返回行（notReturned）与未缓存行（UMS 模糊搜索）：才给「查状态」按钮，单独问一次上游
    function statusCellHtml(id, name, text, cls, fuzzy, notReturned) {
        const busy = !!state.liveBusy[id];
        const tagCls = 'status-query-tag' + (busy ? ' is-busy' : '');
        // 点过「查状态」的人：状态列改用实时结果（未缓存的真实状态）
        const lv = fuzzy ? null : (state.live && state.live[id]);
        const showText = lv && lv.text ? lv.text : (text || '--');
        const showCls = (lv && lv.code && STATUS_CLS[lv.code]) ? STATUS_CLS[lv.code] : (cls || 'status-not');
        const manual = !!fuzzy || !!notReturned;
        const pill = '<span class="status-pill ' + showCls + '">' + esc(showText) + '</span>';
        if (!manual) {
            // 不手动查：纯展示，跟随 15 秒自动刷新 / 右上角「刷新」
            return pill + (fuzzy ? '' : liveNote(id));
        }
        const attr = fuzzy ? 'data-fuzzy-status="' + esc(id) + '"' : 'data-status-id="' + esc(id) + '" data-status-name="' + esc(name || '') + '"';
        return '<button type="button" class="status-query" ' + attr + ' title="' + (fuzzy ? '未缓存：点一下查该人员的实时状态' : '本次接口未返回：点一下查实时状态') + '">' +
            pill +
            '<span class="' + tagCls + '">' + (busy ? '查询中…' : '查状态') + '</span>' +
            '</button>' + (fuzzy ? '' : liveNote(id));
    }

    // ====== 班组里搜不到的人：用 UMS 用户中心模糊搜索（queryByFuzzyText）补人 ======
    // 结果不再单独显示成一条提示，而是直接以黄色行插进表格（GCUID = code 去掉前缀 acc）
    function clearFuzzy() {
        state.fuzzyItems = [];
        state.fuzzyFor = '';
        state.fuzzyState = {};
    }

    function fuzzyRowHtml(it) {
        const gcuid = String(it.gcuid || '');
        const st = state.fuzzyState[gcuid] || '';
        const statusCls = /工作中/.test(st) ? 'status-working' : (/小休/.test(st) ? 'status-not' : 'status-resting');
        const statusCell = '<span class="val">' +
            statusCellHtml(gcuid, it.name || '', st || '未查', st ? statusCls : 'status-not', true, false) +
            '</span>';
        let cells = '<td class="col-name" data-label="姓名">' + esc(it.name || '') +
            ' <span class="tag fuzzy-tag" title="来自 UMS 用户中心（不在本班组派工数据里）">UMS</span>' +
            '<div class="fuzzy-meta">' + (it.key ? '工号 ' + esc(it.key) : '') +
            (gcuid ? (it.key ? ' · ' : '') + 'GCUID ' + esc(gcuid) : '') + '</div></td>' +
            '<td class="col-status" data-label="状态">' + statusCell + '</td>' +
            '<td class="col-dur" data-label="状态时长"><span class="val fuzzy-dim">—</span></td>';
        if (state.showMetrics) {
            cells += '<td class="col-rate" data-label="回收率"><span class="val fuzzy-dim">—</span></td>' +
                '<td class="col-cnt" data-label="派单 / 回收"><span class="val fuzzy-dim">—</span></td>' +
                '<td class="col-cons" data-label="连续回收"><span class="val fuzzy-dim">—</span></td>';
        }
        if (state.showAreas !== false) cells += '<td class="col-areas" data-label="分区"><span class="val fuzzy-dim">—</span></td>';
        if (state.showCaps !== false) cells += '<td class="col-caps" data-label="工种"><span class="val fuzzy-dim">—</span></td>';
        // 操作列：状态已知（查过状态）→ 单按钮切换；未查 / 未知 → 「设置为」气泡自选
        let actCell = '—';
        if (gcuid) {
            const known = /工作中/.test(st) || /小休/.test(st);
            if (known) {
                const restNow = /小休/.test(st);
                actCell = '<span class="act-cell">' +
                    '<button type="button" class="btn btn-sm ' + (restNow ? 'btn-ok' : 'btn-warn') + '"' +
                    ' data-state-id="' + esc(gcuid) + '" data-state-target="' + (restNow ? 1 : 0) + '"' +
                    ' data-state-name="' + esc(it.name || '') + '">' + (restNow ? '恢复工作中' : '设为小休') + '</button>' +
                    '</span>';
            } else {
                actCell = '<span class="act-cell">' +
                    '<button type="button" class="btn btn-outline btn-sm set-state-btn" data-set-id="' + esc(gcuid) +
                    '" aria-haspopup="dialog" title="还没查状态，先选目标状态（设置后立即生效）">设置为</button>' +
                    '</span>';
            }
        }
        cells += '<td class="col-act" data-label="操作">' + actCell + '</td>';
        return '<tr class="is-fuzzy">' + cells + '</tr>';
    }

    function loadFuzzyUsers(name) {
        if (!name || name.length < 2) { clearFuzzy(); return; }
        const seq = ++state.fuzzySeq;
        apiFetch('/staff/fuzzy-users?name=' + encodeURIComponent(name))
            .then(function (data) {
                if (seq !== state.fuzzySeq) return;   // 输入已变，丢弃过期结果
                if (!data || !data.success) { clearFuzzy(); renderTable(); return; }
                state.fuzzyItems = data.items || [];
                state.fuzzyFor = name;
                state.fuzzyState = {};
                renderTable();
            })
            .catch(function () { clearFuzzy(); renderTable(); });
    }

    // 用 GCUID 查该人的工作状态（/api/staff/status/:id）
    function loadFuzzyStatus(gcuid) {
        if (!gcuid) return;
        apiFetch('/staff/status/' + encodeURIComponent(gcuid))
            .then(function (data) {
                let text = '未知';
                if (data && data.success) {
                    const st = Number(data.status);
                    if (st === 1) text = '工作中';
                    else if (st === 0) text = '小休';
                    else text = data.state || '未知';
                } else if (data && data.message) text = '失败';
                state.fuzzyState[gcuid] = text;
                renderTable();
            })
            .catch(function () { state.fuzzyState[gcuid] = '失败'; renderTable(); });
    }

    function renderTable() {
        if (!dom.staffBody) return;
        const list = visibleStaff();
        const kw = state.keyword.trim();
        // UMS 候选只在「本地 0 条 + 关键词 ≥2 字 + 结果对应本次关键词」时以黄色行展示
        const fuzzyOn = !list.length && kw.length >= 2 && state.fuzzyFor === kw && (state.fuzzyItems || []).length > 0;
        if (!list.length && !fuzzyOn) {
            const cols = 3 + (state.showMetrics ? 3 : 0) + (state.showAreas === false ? -1 : 0) + (state.showCaps === false ? -1 : 0) + 1;
            dom.staffBody.innerHTML = '<tr><td colspan="' + cols + '" style="text-align:center;color:#8c93a1;padding:26px 0;">' +
                (state.staff.length ? '没有符合筛选条件的人员' : '暂无人员数据') + '</td></tr>';
            // 姓名搜索没有任何本地结果 → 去 UMS 模糊搜（防抖 300ms）
            if (kw.length >= 2) {
                if (state.fuzzyTimer) clearTimeout(state.fuzzyTimer);
                state.fuzzyTimer = setTimeout(function () { state.fuzzyTimer = null; loadFuzzyUsers(kw); }, 300);
            } else {
                clearFuzzy();
            }
            return;
        }
        if (list.length) clearFuzzy();
        const fuzzyHtml = fuzzyOn ? state.fuzzyItems.map(fuzzyRowHtml).join('') : '';
        dom.staffBody.innerHTML = (list.length ? list.map(function (s) {
            const stCls = STATUS_CLS[s.statusCode] || 'status-not';
            const stText = STATUS_TEXT[s.statusCode] || s.statusText || s.statusCode || '--';
            const rate = s.recoverRate;
            const noMetrics = s.hasMetrics === false || s.fromNonProd === true;
            const cnt = (s.dispatchCnt == null ? '—' : s.dispatchCnt) + ' / ' + (s.recoverCnt == null ? '—' : s.recoverCnt);
            const rowCls = s.notReturned ? 'is-missing' : (state.busyIds[s.id] ? 'is-busy' : '');
            const lastSeen = s.lastSeenAt ? new Date(s.lastSeenAt).toLocaleTimeString('zh-CN', { hour12: false }) : '';
            return '<tr' + (rowCls ? ' class="' + rowCls + '"' : '') + '>' +
                '<td class="col-name" data-label="姓名">' +
                '<button type="button" class="name-btn" data-uid-person="' + esc(s.id) + '">' + esc(s.name) + '</button>' +
                (s.notReturned ? ' <span class="tag tag-missing" title="本次接口未返回，显示的是 ' + esc(lastSeen) + ' 的最后状态">未返回</span>' : '') +
                (s.taskText && !s.notReturned ? ' <span class="tag" title="当前 / 最后一次任务工种（来自非生产接口）">' + esc(s.taskText) + '</span>' : '') +
                '</td>' +
                '<td class="col-status" data-label="状态"><span class="val">' + statusCellHtml(s.id, s.name, stText, stCls, false, s.notReturned) + '</span></td>' +
                '<td class="col-dur" data-label="状态时长"><span class="val">' + fmtDur(s.statusDuration) + '</span></td>' +
                '<td class="col-rate" data-label="回收率"><span class="val">' +
                (noMetrics
                    ? '<span class="tag tag-empty" title="该人员没有派单回收数据（只在名单 / 非生产接口里）">无派单</span>'
                    : '<b class="' + rateCls(rate) + '">' + fmtRate(rate) + '</b>') +
                '</span></td>' +
                '<td class="col-cnt" data-label="派单 / 回收"><span class="val">' + cnt + '</span></td>' +
                '<td class="col-cons" data-label="连续回收"><span class="val">' + (s.consecutiveRecoverCnt == null ? '—' : s.consecutiveRecoverCnt) + '</span></td>' +
                '<td class="col-areas" data-label="分区" data-tip-person="' + esc(s.id) + '" data-tip-kind="areas"><span class="val">' + areaTags(s.areas) + '</span></td>' +
                '<td class="col-caps" data-label="工种" data-tip-person="' + esc(s.id) + '" data-tip-kind="caps"><span class="val">' + capTags(s.capacities) + '</span></td>' +
                '<td class="col-act" data-label="操作">' + actionHtml(s) + '</td>' +
                '</tr>';
        }).join('') : '') + fuzzyHtml;
    }

    function render() {
        applyMetricsClass();   // 每次数据变化后重算：指标列 / 分区列 / 工种列是否该显示
        renderSummary();
        renderTabs();
        renderTable();
    }

    // ====== 自建确认弹窗（替代 window.confirm，统一样式 / 手机适配 / Esc 关闭） ======
    const confirmState = { resolver: null, keyHandler: null };

    function askConfirm(opts) {
        const o = opts || {};
        return new Promise(function (resolve) {
            const panel = {
                modal: document.getElementById('confirmModal'),
                mask: document.getElementById('confirmMask'),
                title: document.getElementById('confirmTitle'),
                text: document.getElementById('confirmText'),
                warn: document.getElementById('confirmWarn'),
                ok: document.getElementById('confirmOk'),
                cancel: document.getElementById('confirmCancel'),
                close: document.getElementById('confirmClose')
            };
            if (!panel.modal || !panel.ok) { resolve(false); return; }

            panel.title.textContent = o.title || '确认操作';
            panel.text.textContent = o.text || '';
            panel.warn.textContent = o.warn || '';
            panel.warn.className = 'confirm-warn' + (o.tone ? ' ' + o.tone : '');
            panel.warn.style.display = o.warn ? '' : 'none';
            panel.ok.textContent = o.okText || '确定';
            panel.ok.className = 'btn ' + (o.tone === 'danger' ? 'btn-danger' : 'btn-primary');
            panel.cancel.textContent = o.cancelText || '取消';

            function cleanup() {
                panel.modal.style.display = 'none';
                panel.modal.setAttribute('aria-hidden', 'true');
                document.body.classList.remove('modal-open');
                if (confirmState.keyHandler) {
                    document.removeEventListener('keydown', confirmState.keyHandler, true);
                    confirmState.keyHandler = null;
                }
                confirmState.resolver = null;
            }

            function settle(ok) {
                if (confirmState.resolver !== resolve) return;   // 已经结算过
                confirmState.resolver = null;
                cleanup();
                resolve(!!ok);
            }

            panel.ok.onclick = function () { settle(true); };
            panel.cancel.onclick = function () { settle(false); };
            panel.close.onclick = function () { settle(false); };
            panel.mask.onclick = function () { settle(false); };
            panel.modal.onclick = function (e) { if (e.target === panel.modal) settle(false); };

            confirmState.resolver = resolve;
            confirmState.keyHandler = function (e) {
                if (e.key === 'Escape') { e.preventDefault(); settle(false); }
                else if (e.key === 'Enter') { e.preventDefault(); settle(true); }
            };
            document.addEventListener('keydown', confirmState.keyHandler, true);

            panel.modal.style.display = 'flex';
            panel.modal.setAttribute('aria-hidden', 'false');
            document.body.classList.add('modal-open');
            // 手机上先聚焦主按钮，方便直接确认；桌面同理
            setTimeout(function () { try { panel.ok.focus(); } catch (e) { /* 忽略 */ } }, 30);
        });
    }

    // ====== 状态修改 ======
    function changeState(id, target, name) {
        if (state.busyIds[id]) return;
        const toRest = target === 0;
        const rowInfo = state.staff.find(function (s) { return s.id === id; });
        const staleNote = rowInfo && rowInfo.notReturned ? '（该人员本次未返回，当前显示的是最后已知状态）' : '';
        askConfirm({
            title: toRest ? '设为小休' : '恢复工作中',
            text: (toRest ? '将「' + name + '」设为小休？' : '将「' + name + '」恢复为工作中？') + staleNote,
            warn: toRest
                ? '会立即改变其生产看板作业状态（userState=0），可能影响后续派单。'
                : '会立即改变其生产看板作业状态（userState=1）。',
            tone: toRest ? 'danger' : 'ok',
            okText: toRest ? '确认设为小休' : '确认恢复'
        }).then(function (ok) {
            if (ok) sendStateChange(id, target, name, toRest);
        });
    }

    function sendStateChange(id, target, name, toRest) {
        if (state.busyIds[id]) return;
        state.busyIds[id] = true;
        renderTable();
        // 修改记录的前值：优先取当前行状态（未返回 / 存档行则为最后已知状态）
        const row = (state.staff || []).find(function (s) { return s.id === id; });
        apiFetch('/staff/state', {
            method: 'POST',
            body: {
                groupCompanyUserId: id,
                userState: target,
                name: name || (row && row.name) || '',
                beforeStatus: (row && row.statusCode) || '',
                beforeStatusText: (row && row.statusText) || '',
                shopCode: state.store.shopCode,
                merchantCode: state.store.merchantCode
            }
        }).then(function (data) {
            if (!data || !data.success) throw new Error((data && data.message) || '修改失败');
            showToast(name + ' 已' + (toRest ? '设为小休' : '恢复工作中'), 'success');
            // UMS 候选行不在主表里：单独重查 TA 的状态，让状态列立刻更新
            if (!(state.staff || []).some(function (x) { return x.id === id; })) {
                loadFuzzyStatus(id);
                return Promise.resolve();
            }
            return loadIndicators({ refresh: true });
        }).catch(function (err) {
            showToast('修改失败：' + (err.message || '未知错误'), 'error');
        }).finally(function () {
            delete state.busyIds[id];
            renderTable();
        });
    }

    // ====== 事件 ======
    function bindEvents() {
        if (dom.refreshBtn) {
            dom.refreshBtn.addEventListener('click', function () {
            loadIndicators({ refresh: true });
            loadNonProd(true);
        });
        }
        if (dom.statusTabs) {
            dom.statusTabs.addEventListener('click', function (e) {
                const btn = e.target.closest('.tab');
                if (!btn) return;
                state.tab = btn.getAttribute('data-tab') || 'all';
                renderTabs();
                renderTable();
            });
        }
        if (dom.searchInput) {
            dom.searchInput.addEventListener('input', function () {
                state.keyword = dom.searchInput.value || '';
                renderTable();
            });
        }
        if (dom.lowRateOnly) {
            dom.lowRateOnly.addEventListener('change', function () {
                state.lowRateOnly = !!dom.lowRateOnly.checked;
                renderTable();
            });
        }
        // 分区 / 工种：鼠标悬停显示全量小弹窗（触屏点一下固定显示）
        if (dom.staffBody) {
            dom.staffBody.addEventListener('mouseover', function (e) {
                if (tip.pinned) return;
                const cell = e.target.closest('[data-tip-person]');
                if (!cell) return;
                clearTimeout(tip.hideTimer);
                showTip(cell.getAttribute('data-tip-person'), cell.getAttribute('data-tip-kind'), cell.getBoundingClientRect(), false);
            });
            dom.staffBody.addEventListener('mouseout', function (e) {
                if (tip.pinned) return;
                const cell = e.target.closest('[data-tip-person]');
                if (!cell) return;
                if (e.relatedTarget && cell.contains(e.relatedTarget)) return;
                tip.hideTimer = setTimeout(hideTip, 80);
            });
            dom.staffBody.addEventListener('click', function (e) {
                const cell = e.target.closest('[data-tip-person]');
                if (cell && window.matchMedia && matchMedia('(hover: none)').matches) {
                    const id = cell.getAttribute('data-tip-person'), kind = cell.getAttribute('data-tip-kind');
                    if (tip.pinned && tip.personId === id && tip.kind === kind) hideTip();
                    else showTip(id, kind, cell.getBoundingClientRect(), true);
                }
            });
            // 姓名：点一下弹出 groupCompanyUserId（固定显示，点别处关闭）
            dom.staffBody.addEventListener('click', function (e) {
                const nameBtn = e.target.closest('[data-uid-person]');
                if (nameBtn) {
                    const id = nameBtn.getAttribute('data-uid-person');
                    if (tip.pinned && tip.personId === id && tip.kind === 'uid') { hideTip(); return; }
                    showTip(id, 'uid', nameBtn.getBoundingClientRect(), true);
                    return;
                }
                const fuzzyBtn = e.target.closest('[data-fuzzy-status]');
                if (fuzzyBtn) {
                    loadFuzzyStatus(fuzzyBtn.getAttribute('data-fuzzy-status'));
                    return;
                }
                const stBtn = e.target.closest('[data-status-id]');
                if (stBtn) {
                    queryLiveStatus(stBtn.getAttribute('data-status-id'), stBtn.getAttribute('data-status-name') || '');
                    return;
                }
                const setBtn = e.target.closest('[data-set-id]');
                if (setBtn) {
                    const id = setBtn.getAttribute('data-set-id');
                    if (setMenu.id === id && setMenu.el && setMenu.el.style.display !== 'none') { hideSetMenu(); return; }
                    showSetMenu(id, setBtn.getBoundingClientRect());
                    return;
                }
                const btn = e.target.closest('[data-state-id]');
                if (!btn) return;
                changeState(
                    btn.getAttribute('data-state-id'),
                    Number(btn.getAttribute('data-state-target')),
                    btn.getAttribute('data-state-name') || '该人员'
                );
            });
        }
    }

    // 点空白 / 滚动 / Esc：关闭固定弹窗
    document.addEventListener('click', function (e) {
        if (!tip.pinned) return;
        if (tip.el && tip.el.contains(e.target)) return;
        if (e.target.closest && e.target.closest('[data-uid-person],[data-tip-person]')) return;
        hideTip();
    }, true);
    window.addEventListener('scroll', function () { hideTip(); hideSetMenu(); }, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { hideTip(); hideSetMenu(); } });
    document.addEventListener('click', function (e) {
        if (!setMenu.id) return;
        if (setMenu.el && setMenu.el.contains(e.target)) return;
        if (e.target.closest && e.target.closest('[data-set-id]')) return;
        hideSetMenu();
    }, true);

    document.addEventListener('DOMContentLoaded', function () {
        initSwitches();
        initFeatureSync();
        bindEvents();
        initDeviceAuth();
    });
})();
