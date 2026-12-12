// ====== 批次单状态监控（生产看板，只读） ======
// 后端接口：/api/batch/orders（服务端缓存 15 秒）、/api/batch/orders/:batchOrderNo

const DEVICE_ID_KEY = '__DEVICE_ID__';
const deviceAuth = { deviceId: '', code: '', authorized: false };

const REFRESH_INTERVAL_MS = 30000;
const DETAIL_TTL_MS = 30000;

// 历史批次：后端定时拉取归档（/api/batch/history），浏览器本地再兜底保存一份
const HISTORY_KEY = '__BATCH_HISTORY__';
const HISTORY_LIMIT = 300;

// 状态文案与圆点颜色（已收录的上游状态码：toPick / picking / toPackage / packaging / outStoreWaiting / cancel）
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
// 与上游 BACTH_ORDER_STATUS_COLOR（light 主题）一致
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
// 状态分类标签页（固定五类；未收录的码会追加成独立标签，标签取上游状态文案或原始码）
const STATUS_GROUPS = [
    { key: 'prepick', label: '待拣货与拣货中', codes: ['toPick', 'picking'] },
    { key: 'prepack', label: '待打包', codes: ['toPackage'] },
    { key: 'packing', label: '打包中', codes: ['packaging'] },
    { key: 'notscan', label: '未过机', codes: ['outStoreWaiting'] },
    { key: 'cancel', label: '已取消', codes: ['cancel'] }
];

// 拣货状态统计条（与工作台「拣货状态监控」同源）：前场/后场 × 状态单数
// 待拣未下 仅在对应场次有数据时显示
const STAT_STATUSES = [
    { code: 'waitingGrouped', label: '待组包' },
    { code: 'grouping', label: '组包中' },
    { code: 'toPick', label: '待拣货' },
    { code: 'toPickUnPush', label: '待拣未下', optional: true },
    { code: 'picking', label: '拣货中' }
];
const STAT_POLL_MS = 15000;             // 统计条刷新间隔
const STAT_CLICK_THROTTLE_MS = 5000;    // 手动刷新节流
const PICK_ALERT_SEC = 8 * 60;          // 拣货超时阈值：批次下任一拣货单时长超过 8 分钟即命中
const DETAIL_MAX_CONCURRENT = 3;        // 明细预热并发上限，避免打爆上游

const state = {
    items: [],
    history: [],      // 本地历史批次（localStorage）
    fetchedAt: 0,
    keyword: '',
    picker: '',
    packer: '',
    tunnel: '',       // 对应滑道（实时与历史都生效）
    minMinutes: 0,
    category: '',
    historyPage: 1,       // 历史批次分页（服务端分页）
    historyPageSize: 20,
    merge: '',             // 历史批次合流情况筛选：'' 全部 / back 纯后场 / hang 合流 / front 纯前场
    backfill: null,        // 补全队列状态（服务端返回）
    historyDay: todayKey(),  // 归档日期（YYYY-MM-DD，默认今天）
    historyDays: [],      // 有归档的日期（服务端返回）
    historyTotal: 0,      // 归档数据总条数（服务端返回）
    historyPages: 1,      // 归档数据总页数
    historyOffline: false, // 后端不可用时退回 localStorage 快照
    historyLoading: false,
    skuSet: null,      // 按商品查批次后，命中的批次号集合（null = 未启用）
    skuQuery: '',      // 当前商品筛选的查询词
    skuData: null,     // 最近一次查询结果
    skuLoading: false,
    skuTick: null,      // 查询计时器
    skuSuggestTimer: null,
    skuSuggestItems: [],
    skuName: '',        // 解析到的商品名（编码查询时为空）
    skuView: false,     // 表格是否处于「商品查询结果」视图
    skuPage: 1,
    skuPageSize: 20,
    autoRefresh: true,
    timer: null,
    loadedAt: 0,       // 本次数据到达本地的时间，用于剩余时间倒计时
    countdownTimer: null,
    loading: false,
    details: {},      // batchOrderNo -> { at, data } / { at, error }
    detailNo: '',     // 当前弹窗展示的批次号
    detailStatus: '',  // 当前弹窗对应列表行的批次状态（明细接口在途批次不返回状态时兜底）
    pickStats: null,      // 拣货状态统计（前场/后场 × 状态）
    loadingPickStats: false,
    statTimer: null,
    lastStatClickAt: 0,
    pickOverFilter: false, // 「需要注意」筛选开关：开启后列表只保留命中的批次
    detailQueue: [],       // 待预热明细的批次号（拣货中批次）
    detailActive: {}       // 正在拉取明细的批次号，避免重复请求
};

const dom = {
    authCard: document.getElementById('authCard'),
    deviceCode: document.getElementById('deviceCode'),
    authStatus: document.getElementById('authStatus'),
    mainPanel: document.getElementById('mainPanel'),
    keywordInput: document.getElementById('keywordInput'),
    pickerInput: document.getElementById('pickerInput'),
    packerInput: document.getElementById('packerInput'),
    tunnelInput: document.getElementById('tunnelInput'),
    durationInput: document.getElementById('durationInput'),
    searchBtn: document.getElementById('searchBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    autoRefreshToggle: document.getElementById('autoRefreshToggle'),
    statusTabs: document.getElementById('statusTabs'),
    batchStat: document.getElementById('batchStat'),
    batchStatSpin: document.getElementById('batchStatSpin'),
    queryStatus: document.getElementById('queryStatus'),
    batchHead: document.getElementById('batchHead'),
    batchBody: document.getElementById('batchBody'),
    historyPager: document.getElementById('historyPager'),
    pagerInfo: document.getElementById('pagerInfo'),
    pagerPrev: document.getElementById('pagerPrev'),
    pagerNext: document.getElementById('pagerNext'),
    pagerSize: document.getElementById('pagerSize'),
    historyDay: document.getElementById('historyDay'),
    mergeSelect: document.getElementById('mergeSelect'),
    historyBackfillBtn: document.getElementById('historyBackfillBtn'),
    backfillModal: document.getElementById('backfillModal'),
    backfillMask: document.getElementById('backfillMask'),
    backfillCloseBtn: document.getElementById('backfillCloseBtn'),
    bfPending: document.getElementById('bfPending'),
    bfFilled: document.getElementById('bfFilled'),
    bfSkipped: document.getElementById('bfSkipped'),
    bfTotal: document.getElementById('bfTotal'),
    bfBarFill: document.getElementById('bfBarFill'),
    bfBarText: document.getElementById('bfBarText'),
    bfQueueText: document.getElementById('bfQueueText'),
    bfToggleBtn: document.getElementById('bfToggleBtn'),
    bfOnceBtn: document.getElementById('bfOnceBtn'),
    bfReloadBtn: document.getElementById('bfReloadBtn'),
    bfTabPending: document.getElementById('bfTabPending'),
    bfTabFilled: document.getElementById('bfTabFilled'),
    bfLastResult: document.getElementById('bfLastResult'),
    bfRowsBody: document.getElementById('bfRowsBody'),
    bfPageInfo: document.getElementById('bfPageInfo'),
    bfPrevBtn: document.getElementById('bfPrevBtn'),
    bfNextBtn: document.getElementById('bfNextBtn'),
    backfillState: document.getElementById('backfillState'),
    skuInput: document.getElementById('skuInput'),
    skuSuggest: document.getElementById('skuSuggest'),
    skuDay: document.getElementById('skuDay'),
    skuSearchBtn: document.getElementById('skuSearchBtn'),
    skuStatus: document.getElementById('skuStatus'),
    skuChip: document.getElementById('skuChip'),
    skuModal: document.getElementById('skuModal'),
    skuMask: document.getElementById('skuMask'),
    skuCloseBtn: document.getElementById('skuCloseBtn'),
    skuBody: document.getElementById('skuBody'),
    skuModalTitle: document.getElementById('skuModalTitle'),
    skuApplyBtn: document.getElementById('skuApplyBtn'),
    skuClearBtn: document.getElementById('skuClearBtn'),
    detailModal: document.getElementById('detailModal'),
    detailMask: document.getElementById('detailMask'),
    detailCloseBtn: document.getElementById('detailCloseBtn'),
    detailBody: document.getElementById('detailBody')
};

// ====== 请求 ======
function apiFetch(path) {
    const headers = {};
    if (deviceAuth.deviceId) headers['X-Device-Id'] = deviceAuth.deviceId;
    return fetch(API_BASE + path, { headers: headers }).then(function(r) {
        return r.text().then(function(text) {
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

// POST（补全历史批次等写操作）；错误处理与 apiFetch 一致
function apiPost(path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (deviceAuth.deviceId) headers['X-Device-Id'] = deviceAuth.deviceId;
    return fetch(API_BASE + path, { method: 'POST', headers: headers, body: JSON.stringify(body || {}) })
        .then(function(r) {
            return r.text().then(function(text) {
                let data;
                try { data = JSON.parse(text); }
                catch (e) { throw new Error('接口返回异常（HTTP ' + r.status + '）'); }
                if (r.status === 401 || r.status === 403) throw new Error((data && data.message) || '本机未授权，请先完成授权');
                return data;
            });
        });
}

// ====== 本机授权 ======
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
    dom.authCard.style.display = '';
    dom.mainPanel.style.display = 'none';
    if (dom.deviceCode) dom.deviceCode.textContent = deviceAuth.code || '----';
    if (dom.authStatus) dom.authStatus.textContent = message || '等待管理员授权…（每 3 秒自动检测）';
}

function enterMain() {
    if (authPollTimer) {
        clearInterval(authPollTimer);
        authPollTimer = null;
    }
    dom.authCard.style.display = 'none';
    dom.mainPanel.style.display = '';
    loadOrders(false);
    startAutoRefresh();
    loadPickStats(false);
    startStatRefresh();
    refreshBackfillState();   // 进页面就先取一次「未补全 N」，历史批次页签要用
}

function claimDevice() {
    return fetch(API_BASE + '/device-auth/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: deviceAuth.deviceId })
    })
        .then(function(r) { return r.json(); })
        .then(function(data) {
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
        .then(function(r) { return r.json(); })
        .then(function(data) {
            if (!data || !data.success) throw new Error((data && data.message) || '查询授权状态失败');
            deviceAuth.code = String(data.code || deviceAuth.code || '');
            deviceAuth.authorized = data.authorized === true;
            if (dom.deviceCode) dom.deviceCode.textContent = deviceAuth.code || '----';
            if (deviceAuth.authorized) {
                enterMain();
            } else if (!silent) {
                showAuthCard('等待管理员授权…（每 3 秒自动检测）');
            }
            return deviceAuth.authorized;
        })
        .catch(function(err) {
            if (!silent) showAuthCard('授权状态查询失败：' + (err.message || '未知错误'));
            return false;
        });
}

function startAuthPolling() {
    if (authPollTimer) return;
    authPollTimer = setInterval(function() {
        if (!deviceAuth.authorized) checkDeviceStatus(true);
    }, 3000);
}

function initDeviceAuth() {
    deviceAuth.deviceId = getDeviceId();
    showAuthCard('正在获取本机识别码…');
    claimDevice()
        .then(function(authorized) {
            if (authorized) {
                enterMain();
                return null;
            }
            return checkDeviceStatus(false);
        })
        .then(function() { startAuthPolling(); })
        .catch(function(err) {
            showAuthCard(err.message || '获取本机识别码失败');
            startAuthPolling();
        });
}

// ====== 历史批次（本地 localStorage，不请求后端） ======
function loadHistory() {
    try {
        const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
        state.history = Array.isArray(list)
            ? list.filter(function(it) { return it && it.batchOrderNo; })
            : [];
    } catch (e) {
        state.history = [];
    }
}

function saveHistory() {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(state.history.slice(0, HISTORY_LIMIT)));
    } catch (e) { /* 本地存储不可用时忽略 */ }
}

// 后端在定时拉取时归档「刚消失」的批次（独立库 history.db，保留 3 天）：
// 归档数据走服务端分页 / 筛选（保留 3 天可能有上千条，不能整包拉下来），
// 拉取失败时退回 localStorage 快照作离线兜底。
// 东八区「今天」的 YYYY-MM-DD
function todayKey() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' +
        String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
}

function dayKeyOf(ms) {
    const d = new Date(Number(ms) + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' +
        String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
}

// 归档日期下拉：今天 / 昨天 / 前天（保留 3 天），带条数
function renderHistoryDaySelect() {
    if (!dom.historyDay) return;
    const today = todayKey();
    const DAY = 86400000;
    const labels = ['今天', '昨天', '前天'];
    const counts = {};
    (state.historyDays || []).forEach(function (d) { counts[d.day] = d.count; });
    const opts = [];
    for (let i = 0; i < 3; i++) {
        const key = dayKeyOf(Date.parse(today + 'T00:00:00+08:00') - i * DAY);
        const n = counts[key];
        opts.push('<option value="' + key + '">' + labels[i] + ' ' + key.slice(5) +
            (n == null ? '' : '（' + n + '）') + '</option>');
    }
    dom.historyDay.innerHTML = opts.join('');
    dom.historyDay.value = state.historyDay || today;
    // 商品查询的日期与「归档日期」同一个选择：查商品时按这一天查
    if (dom.skuDay) {
        dom.skuDay.innerHTML = opts.join('');
        dom.skuDay.value = state.historyDay || today;
    }
}

function historyQuery(page) {
    const q = ['page=' + Math.max(1, Number(page) || 1), 'pageSize=' + state.historyPageSize];
    const skuNos = state.skuSet && state.skuSet.size ? Array.from(state.skuSet) : [];
    if (skuNos.length) {
        // 按商品查到的批次：按批次号过滤，跨全部保留天数（不再受归档日期限制）
        q.push('nos=' + encodeURIComponent(skuNos.slice(0, 500).join(',')));
    } else {
        q.push('day=' + encodeURIComponent(state.historyDay || todayKey()));
    }
    if (state.keyword.trim()) q.push('orderNo=' + encodeURIComponent(state.keyword.trim()));
    if (state.picker.trim()) q.push('picker=' + encodeURIComponent(state.picker.trim()));
    if (state.packer.trim()) q.push('packer=' + encodeURIComponent(state.packer.trim()));
    if (state.tunnel.trim()) q.push('tunnel=' + encodeURIComponent(state.tunnel.trim()));
    if (state.merge) q.push('merge=' + encodeURIComponent(state.merge));
    return '/batch/history?' + q.join('&');
}

// 把当前页并入本地快照（离线兜底），按批次号去重、按归档时间倒序、最多 HISTORY_LIMIT 条
function mergeHistoryCache(items) {
    if (!items || !items.length) return;
    let cached = [];
    try { cached = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch (e) { cached = []; }
    if (!Array.isArray(cached)) cached = [];
    const map = {};
    cached.concat(items).forEach(function(it) {
        if (!it || !it.batchOrderNo) return;
        const prev = map[it.batchOrderNo];
        if (!prev || (Number(it.archivedAt) || 0) >= (Number(prev.archivedAt) || 0)) map[it.batchOrderNo] = it;
    });
    const merged = Object.keys(map).map(function(k) { return map[k]; })
        .sort(function(a, b) { return (Number(b.archivedAt) || 0) - (Number(a.archivedAt) || 0); })
        .slice(0, HISTORY_LIMIT);
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(merged)); } catch (e) { /* 忽略 */ }
}

function refreshHistory(page) {
    if (page) state.historyPage = Math.max(1, Number(page) || 1);
    state.historyLoading = true;
    return apiFetch(historyQuery(state.historyPage))
        .then(function(data) {
            if (!data || !data.success) throw new Error((data && data.message) || '读取归档数据失败');
            state.historyOffline = false;
            state.history = (data.items || [])
                .filter(function(it) { return it && it.batchOrderNo; })
                .sort(function(a, b) {
                    return (Number(b.archivedAt) || 0) - (Number(a.archivedAt) || 0);
                });
            state.historyTotal = Number(data.total) || state.history.length;
            state.historyPages = Math.max(1, Number(data.pages) || 1);
            if (data.day) state.historyDay = String(data.day);        // 服务端会夹在保留期内
            state.historyDays = Array.isArray(data.days) ? data.days : state.historyDays;
            if (state.historyPage > state.historyPages) state.historyPage = state.historyPages;
            mergeHistoryCache(state.history);
            renderHistoryDaySelect();
            renderTabs();
            if (state.category === 'history') renderTable();
            updateQueryStatus();
        })
        .catch(function() {
            // 后端不可用：用本地快照，无分页
            state.historyOffline = true;
            loadHistory();
            // 离线快照也按所选日期过滤
            const wantDay = state.historyDay || todayKey();
            state.history = (state.history || []).filter(function(it) {
                return it && it.archivedAt && dayKeyOf(it.archivedAt) === wantDay;
            });
            state.historyTotal = state.history.length;
            state.historyPages = 1;
            state.historyPage = 1;
            renderTabs();
            if (state.category === 'history') renderTable();
            updateQueryStatus();
        })
        .finally(function() {
            state.historyLoading = false;
            // 加载中的文案要在这里抹掉（上面的 updateQueryStatus 早于 finally）
            if (state.category === 'history') updateQueryStatus();
        });
}

// 只保留列表展示需要的字段快照
function historyEntry(it, archivedAt) {
    return {
        batchOrderNo: it.batchOrderNo,
        waveOrderNo: it.waveOrderNo,
        status: it.status,
        statusText: it.statusText,
        beforeStatus: it.beforeStatus,
        beforeStatusText: it.beforeStatusText,
        cancelTime: it.cancelTime,
        mergeType: it.mergeType,
        tags: it.tags,
        taskGroupNos: it.taskGroupNos,
        containers: it.containers,
        pickArea: it.pickArea,
        pickDetail: it.pickDetail,
        pickPartitionDesc: it.pickPartitionDesc,
        packageWorkerName: it.packageWorkerName,
        packageDuration: it.packageDuration,
        packageTunnelNo: it.packageTunnelNo,
        optTime: it.optTime,
        archivedAt: archivedAt
    };
}

function upsertHistory(entry) {
    state.history = state.history.filter(function(h) {
        return h.batchOrderNo !== entry.batchOrderNo;
    });
    state.history.unshift(entry);
    if (state.history.length > HISTORY_LIMIT) state.history.length = HISTORY_LIMIT;
}

// 上一轮列表里存在、本轮已消失的批次 → 归档到本地历史
function archiveMissing(prevItems, nextItems) {
    if (!prevItems.length) return;
    const alive = {};
    nextItems.forEach(function(it) { alive[it.batchOrderNo] = true; });
    const now = Date.now();
    let changed = false;
    prevItems.forEach(function(it) {
        if (!it.batchOrderNo || alive[it.batchOrderNo]) return;
        upsertHistory(historyEntry(it, now));
        changed = true;
    });
    if (changed) saveHistory();
}

// ====== 数据加载 ======
function loadOrders(force) {
    if (state.loading) return;
    state.loading = true;
    dom.refreshBtn.disabled = true;
    dom.queryStatus.textContent = '正在加载批次单…';
    return apiFetch('/batch/orders' + (force ? '?refresh=1' : ''))
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载批次单失败');
            const prevItems = state.items;
            state.items = data.items || [];
            archiveMissing(prevItems, state.items);
            state.fetchedAt = data.fetchedAt || Date.now();
            state.loadedAt = Date.now();
            renderTabs();
            renderTable();
            updateQueryStatus();
            refreshHistory();
            warmPickDetails(); // 拣货中批次预热明细，用于「需要注意」超时告警
        })
        .catch(function(err) {
            dom.queryStatus.textContent = '加载失败：' + (err.message || '未知错误');
            if (!state.items.length) {
                dom.batchBody.innerHTML = '<tr><td class="empty" colspan="' + TABLE_COLS[tableMode()].length + '">加载失败，请稍后重试</td></tr>';
            }
        })
        .finally(function() {
            state.loading = false;
            dom.refreshBtn.disabled = false;
        });
}

function updateQueryStatus() {
    if (state.skuView) {
        const n = visibleRows().length;
        const total = (state.skuData && state.skuData.batches || []).length;
        dom.queryStatus.textContent = '商品 ' + (state.skuQuery || '') + '：' + total + ' 个批次' +
            (n !== total ? ' · 筛选 ' + n + ' 个' : '') +
            (state.skuData && state.skuData.startDate ? ' · ' + state.skuData.startDate + ' ~ ' + state.skuData.endDate : '');
        return;
    }
    if (!state.fetchedAt) return;
    if (state.category === 'history') {
        let text;
        if (state.historyOffline) {
            const filtered = visibleRows().length;
            text = '历史 ' + state.history.length + ' 条（离线快照）';
            if (filtered !== state.history.length) text += ' · 筛选 ' + filtered + ' 条';
        } else {
            text = (state.historyDay || todayKey()).slice(5) + ' 归档 ' + state.historyTotal +
                ' 条 · 第 ' + state.historyPage + ' / ' + state.historyPages + ' 页';
            if (state.historyLoading) text += ' · 加载中…';
        }
        if (state.skuSet && state.skuSet.size) text = '商品 ' + (state.skuQuery || '') + ' · ' + state.skuSet.size + ' 个批次 · ' + text;
        text += ' · ' + (state.skuSet && state.skuSet.size ? '按归档日期 ' + (state.historyDay || todayKey()).slice(5) : '保留 3 天');
        if (state.skuSet && state.skuSet.size && state.skuName) text = state.skuName + ' · ' + text;
        if (!state.autoRefresh) text += ' · 自动更新已关闭';
        dom.queryStatus.textContent = text;
        return;
    }
    const filtered = visibleRows().length;
    let text = '共 ' + state.items.length + ' 条';
    if (filtered !== state.items.length) text += ' · 筛选 ' + filtered + ' 条';
    text += ' · 更新于 ' + formatTime(state.fetchedAt);
    if (!state.autoRefresh) text += ' · 自动更新已关闭';
    dom.queryStatus.textContent = text;
}

// ====== 拣货状态统计条（前场/后场 × 状态；点击可手动刷新） ======
function statCounts() {
    const zero = function () {
        return { waitingGrouped: 0, grouping: 0, toPick: 0, toPickUnPush: 0, picking: 0 };
    };
    const src = state.pickStats || {};
    return {
        '前场': Object.assign(zero(), src['前场'] || {}),
        '后场': Object.assign(zero(), src['后场'] || {})
    };
}

// 待拣货告警：>10 橙色，>18 红色，≥20 红色闪烁
function pickWarnCls(v) {
    if (v > 20) return 'blink';
    if (v > 16) return 'danger';
    if (v > 10) return 'warn';
    return '';
}

// ====== 拣货超时告警：批次下任一拣货单的拣货时长（pickDuration）超过 8 分钟即命中 ======
// 时长只在批次明细接口里，拣货中批次需预热明细（30 秒缓存 + 并发上限）
function pickOverNo(no) {
    const entry = state.details[no];
    if (!entry || entry.error || !entry.data) return false;
    const pos = entry.data.pickOrders || [];
    for (let i = 0; i < pos.length; i++) {
        if (Number(pos[i] && pos[i].pickDuration) > PICK_ALERT_SEC) return true;
    }
    return false;
}

function overPickBatches() {
    return (state.items || []).filter(function(it) {
        return it && it.status === 'picking' && pickOverNo(String(it.batchOrderNo));
    });
}

function warmPickDetails() {
    (state.items || []).forEach(function(it) {
        if (!it || it.status !== 'picking' || !it.batchOrderNo) return;
        const no = String(it.batchOrderNo);
        const hit = state.details[no];
        if (hit && Date.now() - hit.at < DETAIL_TTL_MS) return;
        if (state.detailActive[no] || state.detailQueue.indexOf(no) >= 0) return;
        state.detailQueue.push(no);
    });
    pumpDetailQueue();
}

function pumpDetailQueue() {
    while (Object.keys(state.detailActive).length < DETAIL_MAX_CONCURRENT && state.detailQueue.length) {
        const no = state.detailQueue.shift();
        state.detailActive[no] = true;
        apiFetch('/batch/orders/' + encodeURIComponent(no))
            .then(function(data) {
                if (!data || !data.success) throw new Error((data && data.message) || '加载明细失败');
                state.details[no] = { at: Date.now(), data: data.data };
            })
            .catch(function(err) {
                state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
            })
            .then(function() {
                delete state.detailActive[no];
                pumpDetailQueue();
                scheduleAlertSync(); // 明细到货后尽快刷新气泡与筛选结果
            });
    }
}

// 明细并发到货时合并刷新，避免重复渲染
let alertSyncTimer = null;
function scheduleAlertSync() {
    if (alertSyncTimer) return;
    alertSyncTimer = setTimeout(function() {
        alertSyncTimer = null;
        if (!state.items.length) return;
        renderStatBar();
        renderTable();
    }, 200);
}

function renderStatBar() {
    if (!dom.batchStat) return;
    const c = statCounts();
    const seg = function(area) {
        const x = c[area];
        const items = STAT_STATUSES.filter(function(s) {
            if (s.optional) return (Number(x[s.code]) || 0) > 0;
            return true;
        }).map(function(s) {
            const v = Number(x[s.code]) || 0;
            const cls = s.code === 'toPick' ? pickWarnCls(v) : '';
            return '<span class="stat-item">' + s.label + ' <b' +
                (cls ? ' class="' + cls + '"' : '') + '>' + v + '</b></span>';
        }).join('');
        return '<span class="stat-seg"><span class="stat-area">' + area + '</span>' + items + '</span>';
    };
    // 拣货中 · 存在拣货单时长 > 8 分钟：统计气泡右侧告警，点击筛选 / 再次点击取消
    const over = overPickBatches();
    const alertHtml = (over.length || state.pickOverFilter)
        ? '<span id="batchPickAlert" class="stat-alert' + (state.pickOverFilter ? ' on' : '') +
          '" title="拣货中 · 存在拣货时长 > 8 分钟的拣货单（点击筛选 / 再次点击取消）">需要注意 <b>' +
          over.length + '</b></span>'
        : '';
    dom.batchStat.innerHTML = seg('前场') + '<span class="stat-sep"></span>' + seg('后场') + alertHtml;
}

function setStatSpinning(on) {
    if (dom.batchStatSpin) dom.batchStatSpin.classList.toggle('on', !!on);
}

function loadPickStats(force) {
    if (!deviceAuth.authorized || state.loadingPickStats) return Promise.resolve();
    state.loadingPickStats = true;
    if (force) setStatSpinning(true);
    return apiFetch('/batch/pick-status' + (force ? '?refresh=1' : ''))
        .then(function(data) {
            if (!data || !data.success || !data.totals) return;
            state.pickStats = data.totals;
            renderStatBar();
        })
        .catch(function() { /* 忽略统计刷新失败 */ })
        .finally(function() {
            state.loadingPickStats = false;
            if (force) setStatSpinning(false);
        });
}

function startStatRefresh() {
    stopStatRefresh();
    state.statTimer = setInterval(function() {
        if (document.hidden || !state.autoRefresh) return;
        loadPickStats(false);
    }, STAT_POLL_MS);
}

function stopStatRefresh() {
    if (state.statTimer) {
        clearInterval(state.statTimer);
        state.statTimer = null;
    }
}

function startAutoRefresh() {
    stopAutoRefresh();
    if (!state.autoRefresh) return;
    state.timer = setInterval(function() {
        if (document.hidden) return; // 后台标签页不轮询
        loadOrders(false);
    }, REFRESH_INTERVAL_MS);
}

function stopAutoRefresh() {
    if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
    }
}

// ====== 工具 ======
function formatTime(ts) {
    const d = new Date(ts);
    return [d.getHours(), d.getMinutes(), d.getSeconds()]
        .map(function(n) { return (n < 10 ? '0' : '') + n; })
        .join(':');
}

function pad2(n) {
    return (n < 10 ? '0' : '') + n;
}

// 归档时间：11-06 18:42:02
function formatDateTime(ts) {
    if (!ts) return '--';
    const d = new Date(ts);
    return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + formatTime(ts);
}

// 批次作业时长：1416'58"
function formatOptTime(sec) {
    if (sec == null || isNaN(sec)) return '--';
    const total = Math.max(0, Math.round(sec));
    return Math.floor(total / 60) + "'" + pad2(total % 60) + '"';
}

// 剩余时间（可为负：负值表示已超时，带 - 前缀）
function formatRemain(sec) {
    if (sec == null || isNaN(sec)) return '--';
    const total = Math.round(Math.abs(sec));
    const text = Math.floor(total / 60) + "'" + pad2(total % 60) + '"';
    return sec < 0 ? '-' + text : text;
}

// 任务组编号（20005ZB261105000021 → 组021）
function groupTag(taskGroupNo) {
    const m = /(\d{3})$/.exec(String(taskGroupNo || ''));
    return m ? '组' + m[1] : '';
}

function statusColor(code) {
    return STATUS_COLOR[code] || '#8c8c8c';
}

// 合流情况：上游 mergeType → back 纯后场 / front 纯前场 / hang 合流；缺失时按分区名推断
function mergeInfo(item) {
    const type = String((item && item.mergeType) || '');
    if (type === 'back') return { label: '纯后场', cls: 'back' };
    if (type === 'front') return { label: '纯前场', cls: 'front' };
    if (type === 'hang') return { label: '合流', cls: 'both' };
    const names = (item.containers || []).map(function(c) { return c.partitionName || ''; }).join(' ');
    if (!names) return { label: '--', cls: '' };
    const hasFront = names.indexOf('前场') >= 0;
    const hasBack = names.indexOf('后场') >= 0;
    if (hasFront && hasBack) return { label: '合流', cls: 'both' };
    if (hasFront) return { label: '纯前场', cls: 'front' };
    if (hasBack) return { label: '纯后场', cls: 'back' };
    return { label: '--', cls: '' };
}

function workerText(item) {
    const picker = (item.containers || []).map(function(c) { return c.pickerName; }).filter(Boolean).join('、');
    if (picker) return picker;
    if (item.packageWorkerName) return item.packageWorkerName;
    return '--';
}

function taskGroupOf(item) {
    for (let i = 0; i < (item.containers || []).length; i++) {
        if (item.containers[i].pickTaskGroupNo) return item.containers[i].pickTaskGroupNo;
    }
    return '';
}

// ====== 筛选（全部在本地执行，不请求后端） ======
// 拣货员筛选的检索范围：「待拣货」「拣货中」「对应拣货容器」三列（不含打包人列）
// 另附后端算好的拼音首字母（输入 yjc 匹配「杨嘉晨」）
function pickerHaystack(it) {
    const names = (it.containers || []).map(function(c) { return c.pickerName || ''; });
    return names
        .concat(it.pickArea || [])            // 待拣货列
        .concat(it.pickDetail || [])          // 拣货中列
        .concat(it.pickPartitionDesc || [])   // 对应拣货容器列（上游文案）
        .concat([it.pickerPy || ''])
        .concat([it.pickerSpell || ''])      // 全拼：输入 yangjiachen 也能命中
        .join(' ')
        .toLowerCase();
}

// 打包人筛选的检索范围：只看「打包人」列（不含拣货相关列）
function packerHaystack(it) {
    return ((it.packageWorkerName || '') + ' ' + (it.packerPy || '') + ' ' + (it.packerSpell || '')).toLowerCase();
}

function matchFilters(it) {
    // 按商品查批次：只保留命中的批次（和拣货员/打包人筛选一样直接过滤现有表格）
    if (state.skuSet && state.skuSet.size && !state.skuSet.has(it.batchOrderNo)) return false;
    const kw = state.keyword.trim().toLowerCase();
    const picker = state.picker.trim().toLowerCase();
    const minSec = (Number(state.minMinutes) || 0) * 60;
    if (kw) {
        const hay = ((it.batchOrderNo || '') + ' ' + (it.waveOrderNo || '')).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
    }
    if (picker && pickerHaystack(it).indexOf(picker) < 0) return false;
    const packer = state.packer.trim().toLowerCase();
    if (packer && packerHaystack(it).indexOf(packer) < 0) return false;
    if (minSec > 0 && !(it.optTime != null && it.optTime > minSec)) return false;
    return true;
}

// 滑道：先精确（含数字等价，010 与 10 等价），全都无精确命中才降级为包含匹配
function tunnelValueOf(it) {
    if (!it || it.packageTunnelNo == null) return '';
    return String(it.packageTunnelNo).trim().toLowerCase();
}

function tunnelExact(it, q) {
    const v = tunnelValueOf(it);
    if (!v) return false;
    if (v === q) return true;
    return !isNaN(Number(v)) && !isNaN(Number(q)) && Number(v) === Number(q);
}

function filterByTunnel(list, q) {
    const tn = String(q || '').trim().toLowerCase();
    if (!tn) return list;
    const exact = list.filter(function(it) { return tunnelExact(it, tn); });
    if (exact.length) return exact;
    return list.filter(function(it) { return tunnelValueOf(it).indexOf(tn) >= 0; });
}

function baseFiltered() {
    return filterByTunnel(state.items.filter(matchFilters), state.tunnel);
}

function historyFiltered() {
    // 服务端分页 + 筛选：直接返回当前页
    if (!state.historyOffline) return state.history;
    const list = state.history.filter(matchFilters);
    // 离线快照：cls 用的是样式名（合流=both），与接口的 merge 取值（hang）对应
    const wantCls = state.merge === 'hang' ? 'both' : state.merge;
    const merged = state.merge
        ? list.filter(function(it) { return mergeInfo(it).cls === wantCls; })
        : list;
    return filterByTunnel(merged, state.tunnel);
}

function visibleRows() {
    if (state.skuView) return skuFilteredBatches();
    if (state.category === 'history') return historyFiltered();
    let list = baseFiltered();
    if (state.category) {
        list = list.filter(function(it) { return categoryOf(it.status) === state.category; });
    }
    // 「需要注意」：只保留拣货中且存在拣货单拣货时长超阈值的批次
    if (state.pickOverFilter) {
        list = list.filter(function(it) {
            return it.status === 'picking' && pickOverNo(String(it.batchOrderNo));
        });
    }
    return list;
}

function categoryOf(code) {
    for (let i = 0; i < STATUS_GROUPS.length; i++) {
        if (STATUS_GROUPS[i].codes.indexOf(code) >= 0) return STATUS_GROUPS[i].key;
    }
    return 'other:' + (code || '');
}

// ====== 状态标签页 ======
function renderTabs() {
    const list = baseFiltered();
    const counts = {};
    const others = [];
    list.forEach(function(it) {
        const key = categoryOf(it.status);
        counts[key] = (counts[key] || 0) + 1;
        if (key.indexOf('other:') === 0 && others.indexOf(key) < 0) others.push(key);
    });
    const tabs = STATUS_GROUPS.map(function(g) {
        return { key: g.key, label: g.label, count: counts[g.key] || 0 };
    });
    // 未收录的状态码：按出现顺序追加（标签用上游返回的状态文案或原始码）
    others.forEach(function(key) {
        const code = key.slice(6);
        const sample = list.find(function(it) { return categoryOf(it.status) === key; });
        const label = (sample && STATUS_TEXT[code]) || (sample && sample.statusText) || code;
        tabs.push({ key: key, label: label, count: counts[key] });
    });
    // 历史批次（本地保存）固定在已取消之后
    tabs.push({
        key: 'history', label: '历史批次',
        count: state.historyOffline ? historyFiltered().length : (state.historyTotal || state.history.length)
    });
    const ordered = tabs.filter(function(t) { return t.key !== 'cancel' && t.key !== 'history'; })
        .concat(tabs.filter(function(t) { return t.key === 'cancel'; }))
        .concat(tabs.filter(function(t) { return t.key === 'history'; }));
    if (!ordered.some(function(t) { return t.key === state.category; })) {
        state.category = ordered.length ? ordered[0].key : '';
    }
    // 滑道筛选对实时和历史都生效，输入框常显
    if (dom.tunnelInput) dom.tunnelInput.style.display = '';
    if (state.category === 'history') renderHistoryDaySelect();
    dom.statusTabs.innerHTML = ordered.map(function(t) {
        // 历史批次：括号后面再显示「未补全 N」（还缺打包人的归档条数）
        let tail = '';
        if (t.key === 'history' && state.backfill && state.backfill.missing) {
            tail = '<span class="tab-sub" title="还缺打包人的归档批次数量">· ' + Number(state.backfill.missing) + '</span>';
        }
        return '<button type="button" class="status-tab' + (t.key === state.category ? ' active' : '') +
            '" data-category="' + escapeHtml(t.key) + '">' +
            escapeHtml(t.label) + '(' + t.count + ')' + tail + '</button>';
    }).join('');
}

// ====== 表头（已取消 / 拣货类 / 打包类 列不同） ======
const TABLE_COLS = {
    cancel: ['', '批次/波次单号', '合流情况', '当前作业人', '取消时间', '取消环节', '批次作业时长'],
    picking: ['', '批次/波次单号', '合流情况', '待拣货', '拣货中', '拣货挂起', '对应滑道', '对应拣货容器', '批次作业时长', '拣货剩余时间', '出库SLA剩余时间'],
    packing: ['', '批次/波次单号', '合流情况', '打包人', '打包时长', '对应滑道', '对应拣货容器', '批次作业时长', '拣货剩余时间', '出库SLA剩余时间'],
    history: ['', '批次/波次单号', '合流情况', '最后状态', '打包人', '对应滑道', '对应容器', '批次作业时长', '归档时间'],
    sku: ['', '批次/波次单号', '最后状态', '拣货员', '拣货单数', '拣货行数', '拣货件数', '时间段', '实时']
};

// 待打包 / 打包中 / 未过机 使用打包列，其余在途状态使用拣货列
function tableMode() {
    if (state.skuView) return 'sku';
    if (state.category === 'cancel') return 'cancel';
    if (state.category === 'history') return 'history';
    if (state.category === 'prepack' || state.category === 'packing' || state.category === 'notscan') return 'packing';
    return 'picking';
}

// 表头列样式：批次/波次单号与剩余时间列左对齐，其余居中
const HEAD_CLASS = {
    '批次/波次单号': 'col-no',
    '拣货剩余时间': 'remain-cell',
    '出库SLA剩余时间': 'remain-cell'
};

function renderHead() {
    const cols = TABLE_COLS[tableMode()];
    dom.batchHead.innerHTML = '<tr>' + cols.map(function(c, i) {
        const cls = i === 0 ? 'col-dot' : (HEAD_CLASS[c] || '');
        return '<th' + (cls ? ' class="' + cls + '"' : '') + '>' + escapeHtml(c) + '</th>';
    }).join('') + '</tr>';
}

// ====== 列表渲染 ======
function noCellHtml(it) {
    const no = escapeHtml(it.batchOrderNo || '');
    const groupNos = (Array.isArray(it.taskGroupNos) && it.taskGroupNos.length)
        ? it.taskGroupNos
        : (taskGroupOf(it) ? [taskGroupOf(it)] : []);
    const groups = groupNos.map(groupTag).filter(Boolean);
    const tags = Array.isArray(it.tags) ? it.tags : [];
    const chips = tags.map(function(t) {
        const isCancel = String(t).indexOf('取消') >= 0;
        return '<span class="task-tag' + (isCancel ? ' error' : '') + '">' + escapeHtml(t) + '</span>';
    }).concat(groups.map(function(g) {
        return '<span class="task-tag">' + escapeHtml(g) + '</span>';
    })).join('');
    return '<td class="col-no">' +
        '<a href="javascript:void(0)" class="batch-link" data-no="' + no + '">' + escapeHtml(it.batchOrderNo || '-') + '</a>' +
        '<div class="wave-no">/ ' + escapeHtml(it.waveOrderNo || '-') + '</div>' +
        (chips ? '<div class="row-tags">' + chips + '</div>' : '') +
        '</td>';
}

function mergeCellHtml(it) {
    const m = mergeInfo(it);
    return '<td><span class="merge-tag' + (m.cls ? ' ' + m.cls : '') + '">' + escapeHtml(m.label) + '</span></td>';
}

function dotHtml(it) {
    return '<span class="dot" style="background:' + statusColor(it.status) + '"></span>';
}

// 剩余时间进度条（percentage 为「剩余 / 上游额定窗口」，0–1），data-* 供每秒倒计时刷新
function renderBar(metric) {
    if (!metric || metric.remain == null) return '--';
    const remain = Number(metric.remain);
    const pct = metric.percentage == null ? 0 : Math.max(0, Math.min(1, Number(metric.percentage)));
    return '<div class="remain" data-remain="' + remain + '" data-pct="' + pct + '">' +
        '<div class="bar"><div class="bar-fill" style="width:' + (pct * 100).toFixed(0) + '%"></div></div>' +
        '<div class="bar-text">' + escapeHtml(formatRemain(remain)) + '</div>' +
        '</div>';
}

// 每秒刷新剩余时间倒计时与作业 / 打包时长正计时（以数据到达本地的时刻为基准）
function updateCountdowns() {
    if (!state.loadedAt) return;
    const elapsed = (Date.now() - state.loadedAt) / 1000;
    const nodes = dom.batchBody.querySelectorAll('.remain[data-remain]');
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const baseRemain = Number(node.getAttribute('data-remain'));
        const remain = baseRemain - elapsed;
        const text = node.querySelector('.bar-text');
        if (text) text.textContent = formatRemain(remain);
        const fill = node.querySelector('.bar-fill');
        if (fill) {
            // percentage 与剩余秒数成正比：按初始比例线性缩放，避免用 threshold 误算
            const pct0 = Number(node.getAttribute('data-pct'));
            let pct = 0;
            if (pct0 >= 1) pct = 1;
            else if (pct0 > 0 && baseRemain > 0) pct = pct0 * (remain / baseRemain);
            fill.style.width = (Math.max(0, Math.min(1, pct)) * 100).toFixed(0) + '%';
        }
    }
    const timers = dom.batchBody.querySelectorAll('.timer[data-base]');
    for (let j = 0; j < timers.length; j++) {
        const base = Number(timers[j].getAttribute('data-base'));
        timers[j].textContent = formatOptTime(base + elapsed);
    }
}

function startCountdown() {
    stopCountdown();
    state.countdownTimer = setInterval(updateCountdowns, 1000);
}

function stopCountdown() {
    if (state.countdownTimer) {
        clearInterval(state.countdownTimer);
        state.countdownTimer = null;
    }
}

// 时长：记录初始秒数，由 updateCountdowns 每秒递增计时
function timeHtml(sec) {
    if (sec == null || isNaN(sec)) return '--';
    return '<span class="timer" data-base="' + Number(sec) + '">' + escapeHtml(formatOptTime(sec)) + '</span>';
}

// 上游文案数组 → 每行一条
function listCellHtml(list) {
    if (!Array.isArray(list) || !list.length) return '--';
    return list.map(function(v) { return '<div>' + escapeHtml(v) + '</div>'; }).join('');
}

// 容器号：字母前缀 + 4~12 位数字（如 X000746），点击生成 CODE-128 条码
const CONTAINER_CODE_RE = /([A-Za-z]{1,3}\d{4,12})/g;

// 把文本里的容器号包成可点元素（先转义，再在纯文本上匹配，避免破坏标签）
function wrapContainerCodes(text) {
    return escapeHtml(text).replace(CONTAINER_CODE_RE, function(m) {
        return '<span class="container-code" data-barcode="' + m + '" title="点击生成条码">' + m + '</span>';
    });
}

function containerCodeHtml(code) {
    const v = String(code || '').trim();
    if (!v) return '';
    return '<span class="container-code" data-barcode="' + escapeHtml(v) + '" title="点击生成条码">' + escapeHtml(v) + '</span>';
}

// 对应拣货容器：已识别：X000746-蔬菜/水果/日配/肉禽 *A-王沫清
function containerListHtml(it) {
    const list = (it.containers || []).filter(function(c) {
        return c.containerCode || c.partitionName;
    });
    if (!list.length) return '--';
    return list.map(function(c) {
        const prefix = c.recognitionDesc ? escapeHtml(c.recognitionDesc + '：') : '';
        const code = containerCodeHtml(c.containerCode);
        const rest = [c.partitionName, c.pickerName].filter(Boolean).map(function(v) { return escapeHtml(v); }).join('-');
        const tail = rest ? (code ? '-' : '') + rest : '';
        if (!code && !rest) return '<div>--</div>';
        return '<div>' + prefix + code + tail + '</div>';
    }).join('');
}

// 上游文案里的容器号也做成可点（历史批次 / 对应拣货容器列）
function containerDescHtml(list) {
    if (!Array.isArray(list) || !list.length) return '--';
    return list.map(function(v) { return '<div>' + wrapContainerCodes(String(v == null ? '' : v)) + '</div>'; }).join('');
}

function containerTextOf(it) {
    return Array.isArray(it.pickPartitionDesc)
        ? containerDescHtml(it.pickPartitionDesc)
        : containerListHtml(it);
}

function renderCancelRow(it) {
    return '<tr class="batch-row" data-no="' + escapeHtml(it.batchOrderNo || '') + '" data-status="' + escapeHtml(it.status || '') + '">' +
        '<td class="col-dot">' + dotHtml(it) + '</td>' +
        noCellHtml(it) +
        mergeCellHtml(it) +
        '<td class="worker">' + escapeHtml(workerText(it)) + '</td>' +
        '<td>' + escapeHtml(it.cancelTime || '--') + '</td>' +
        '<td>' + escapeHtml(it.beforeStatusText || it.beforeStatus || '--') + '</td>' +
        '<td class="opt-time">' + escapeHtml(formatOptTime(it.optTime)) + '</td>' +
        '</tr>';
}

function renderActiveRow(it) {
    // 待拣货 / 拣货中 直接使用上游文案（拣货中只含进行中的分区，已拣完的不展示）
    const waiting = Array.isArray(it.pickArea)
        ? it.pickArea
        : (it.containers || []).filter(function(c) { return !c.pickerName; })
            .map(function(c) { return c.partitionName || '-'; });
    const picking = Array.isArray(it.pickDetail)
        ? it.pickDetail
        : (it.containers || []).filter(function(c) { return c.pickerName; })
            .map(function(c) { return (c.partitionName || '-') + '·' + c.pickerName; });
    const containerText = containerTextOf(it);
    return '<tr class="batch-row" data-no="' + escapeHtml(it.batchOrderNo || '') + '" data-status="' + escapeHtml(it.status || '') + '">' +
        '<td class="col-dot">' + dotHtml(it) + '</td>' +
        noCellHtml(it) +
        mergeCellHtml(it) +
        '<td class="container-cell">' + listCellHtml(waiting) + '</td>' +
        '<td class="container-cell">' + listCellHtml(picking) + '</td>' +
        '<td>' + (it.hangUp ? '已挂起' : '--') + '</td>' +
        '<td>' + (it.packageTunnelNo == null ? '--' : escapeHtml(String(it.packageTunnelNo))) + '</td>' +
        '<td class="container-list">' + containerText + '</td>' +
        '<td class="opt-time">' + timeHtml(it.optTime) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.pick) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.sla) + '</td>' +
        '</tr>';
}

function renderPackingRow(it) {
    return '<tr class="batch-row" data-no="' + escapeHtml(it.batchOrderNo || '') + '" data-status="' + escapeHtml(it.status || '') + '">' +
        '<td class="col-dot">' + dotHtml(it) + '</td>' +
        noCellHtml(it) +
        mergeCellHtml(it) +
        '<td class="worker">' + escapeHtml(it.packageWorkerName || '--') + '</td>' +
        '<td class="opt-time">' + timeHtml(it.packageDuration) + '</td>' +
        '<td>' + (it.packageTunnelNo == null ? '--' : escapeHtml(String(it.packageTunnelNo))) + '</td>' +
        '<td class="container-list">' + containerTextOf(it) + '</td>' +
        '<td class="opt-time">' + timeHtml(it.optTime) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.pick) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.sla) + '</td>' +
        '</tr>';
}

function renderHistoryRow(it) {
    const statusText = it.statusText || STATUS_TEXT[it.status] || it.status || '--';
    return '<tr class="batch-row" data-no="' + escapeHtml(it.batchOrderNo || '') + '" data-status="' + escapeHtml(it.status || '') + '">' +
        '<td class="col-dot">' + dotHtml(it) + '</td>' +
        noCellHtml(it) +
        mergeCellHtml(it) +
        '<td>' + escapeHtml(statusText) + '</td>' +
        '<td class="worker">' + escapeHtml(it.packageWorkerName || '--') + '</td>' +
        '<td>' + (it.packageTunnelNo == null ? '--' : escapeHtml(String(it.packageTunnelNo))) + '</td>' +
        '<td class="container-list">' + containerTextOf(it) + '</td>' +
        '<td class="opt-time">' + escapeHtml(formatOptTime(it.optTime)) + '</td>' +
        '<td>' + escapeHtml(formatDateTime(it.archivedAt)) + '</td>' +
        '</tr>';
}

function renderTable() {
    renderHead();
    const allRows = visibleRows();
    const mode = tableMode();
    const colspan = TABLE_COLS[mode].length;
    if (!state.loadedAt) state.loadedAt = Date.now();
    if (!allRows.length) {
        renderPager(mode, 0);
        const emptyText = mode === 'history'
            ? '暂无历史批次（批次从实时列表消失后自动归档）'
            : (state.items.length ? '没有符合条件的批次单' : '暂无批次单');
        dom.batchBody.innerHTML = '<tr><td class="empty" colspan="' + colspan + '">' + emptyText + '</td></tr>';
        return;
    }
    let rows = allRows;
    if (mode === 'sku') {
        const pageSize = state.skuPageSize;
        const pages = Math.max(1, Math.ceil(allRows.length / pageSize));
        if (state.skuPage > pages) state.skuPage = pages;
        if (state.skuPage < 1) state.skuPage = 1;
        const start = (state.skuPage - 1) * pageSize;
        rows = allRows.slice(start, start + pageSize);
        renderPager(mode, allRows.length);
    } else if (mode === 'history') {
        if (state.historyOffline) {
            // 离线：本地切片
            const pageSize = state.historyPageSize;
            const pages = Math.max(1, Math.ceil(allRows.length / pageSize));
            if (state.historyPage > pages) state.historyPage = pages;
            if (state.historyPage < 1) state.historyPage = 1;
            const start = (state.historyPage - 1) * pageSize;
            rows = allRows.slice(start, start + pageSize);
            renderPager(mode, allRows.length);
        } else {
            // 在线：当前页就是服务端返回的这一页
            renderPager(mode, state.historyTotal);
        }
    } else {
        renderPager(mode, allRows.length);
    }
    dom.batchBody.innerHTML = rows.map(function(it) {
        if (mode === 'sku') return renderSkuRow(it);
        if (mode === 'cancel') return renderCancelRow(it);
        if (mode === 'history') return renderHistoryRow(it);
        if (mode === 'packing') return renderPackingRow(it);
        return renderActiveRow(it);
    }).join('');
    updateCountdowns();
}

// ====== 历史批次补全：页内弹窗（统计 / 进度 / 待补全·已补全列表 / 开始·暂停）======
const BF_PAGE_SIZE = 50;
const bfState = { open: false, status: null, rows: [], total: 0, page: 1, kind: 'pending', loading: false, timer: null, rowsTimer: null };

function bfFmtTime(ms) {
    const t = Number(ms) || 0;
    if (!t) return '—';
    return new Date(t).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function bfRenderStatus() {
    const st = bfState.status;
    if (!st) return;
    // 未补全 = 还能补的条数（补不了的默认隐藏、不统计），与页签上的「· N」保持一致
    const pending = Number(st.missing != null ? st.missing : st.pending) || 0;
    const filled = Number(st.filledTotal) || 0;
    const total = Number(st.total) || 0;
    if (dom.bfPending) dom.bfPending.textContent = String(pending);
    if (dom.bfFilled) dom.bfFilled.textContent = String(filled);
    if (dom.bfTotal) dom.bfTotal.textContent = String(total);
    const done = filled + pending + skipped;
    const pct = done > 0 ? Math.round((filled / done) * 100) : 0;
    if (dom.bfBarFill) dom.bfBarFill.style.width = pct + '%';
    if (dom.bfBarText) dom.bfBarText.textContent = '进度 ' + pct + '%（已补全 ' + filled + ' / 待处理 ' + (filled + pending) + '）';
    if (dom.bfQueueText) {
        dom.bfQueueText.textContent = (st.active ? '队列运行中' : '队列已暂停') +
            ' · 每 ' + (st.intervalSec || '60~120') + ' 秒一条' +
            ' · 每条最多 ' + (st.maxAttempts || 2) + ' 次' +
            (st.pickerFilled ? ' · 纯后场取拣货人 ' + st.pickerFilled : '') +
            (st.lastAt ? ' · 最近 ' + bfFmtTime(st.lastAt) : '');
    }
    if (dom.bfToggleBtn) {
        dom.bfToggleBtn.textContent = st.active ? '暂停补全' : '开始补全';
        dom.bfToggleBtn.classList.toggle('btn-primary', !!st.active);
    }
    if (dom.bfLastResult) {
        dom.bfLastResult.textContent = st.lastResult || '';
        dom.bfLastResult.title = st.lastResult || '';
    }
}

function bfRenderRows() {
    if (!dom.bfRowsBody) return;
    if (!bfState.rows.length) {
        dom.bfRowsBody.innerHTML = '<tr><td class="bf-empty" colspan="8">' +
            (bfState.kind === 'filled' ? '还没有补全成功的记录' : '没有未补全的记录') + '</td></tr>';
    } else {
        dom.bfRowsBody.innerHTML = bfState.rows.map(function(it) {
            const isFilled = bfState.kind === 'filled';
            const pillCls = it.status === 'cancel' ? 'cancel' : (isFilled ? 'ok' : 'warn');
            const packer = String(it.packageWorkerName || '').trim();
            const max = (bfState.status && bfState.status.maxAttempts) || 2;
            return '<tr>' +
                '<td class="bf-no">' + escapeHtml(it.batchOrderNo) + '</td>' +
                '<td class="bf-no">' + escapeHtml(it.waveOrderNo || '—') + '</td>' +
                '<td><span class="bf-pill ' + pillCls + '">' + escapeHtml(it.statusText || it.status || '—') + '</span></td>' +
                '<td class="bf-no">' + escapeHtml(bfFmtTime(it.archivedAt)) + '</td>' +
                '<td>' + (packer ? escapeHtml(packer) : '—') + '</td>' +
                '<td class="bf-tries">' + (it.tries ? it.tries + ' / ' + max : '—') + '</td>' +
                '<td>' + escapeHtml(it.lastResult || (packer ? '已补全' : '—')) + '</td>' +
                '<td class="bf-no">' + escapeHtml(bfFmtTime(it.lastTryAt || it.backfilledAt)) + '</td>' +
                '</tr>';
        }).join('');
    }
    const pages = Math.max(1, Math.ceil(bfState.total / BF_PAGE_SIZE));
    if (dom.bfPageInfo) dom.bfPageInfo.textContent = '共 ' + bfState.total + ' 条 · 第 ' + bfState.page + ' / ' + pages + ' 页';
    if (dom.bfPrevBtn) dom.bfPrevBtn.disabled = bfState.page <= 1;
    if (dom.bfNextBtn) dom.bfNextBtn.disabled = bfState.page >= pages;
}

function bfLoadStatus() {
    return apiFetch('/batch/history/backfill')
        .then(function(d) {
            if (!d || !d.success) throw new Error((d && d.message) || '读取补全状态失败');
            bfState.status = d;
            if (bfState.open) bfRenderStatus();
            // 顺带更新历史页签旁的补全状态文字
            state.backfill = d;
            if (state.category === 'history') renderBackfillState();
            return d;
        })
        .catch(function() { return null; });
}

function bfLoadRows() {
    if (bfState.loading) return Promise.resolve();
    bfState.loading = true;
    const offset = (bfState.page - 1) * BF_PAGE_SIZE;
    return apiFetch('/batch/history/backfill/rows?kind=' + encodeURIComponent(bfState.kind) +
            '&offset=' + offset + '&limit=' + BF_PAGE_SIZE)
        .then(function(d) {
            if (!d || !d.success) throw new Error((d && d.message) || '读取明细失败');
            bfState.rows = Array.isArray(d.items) ? d.items : [];
            bfState.total = Number(d.total) || 0;
            const pages = Math.max(1, Math.ceil(bfState.total / BF_PAGE_SIZE));
            if (bfState.page > pages) { bfState.page = pages; return bfLoadRows(); }
            if (bfState.open) bfRenderRows();
            return d;
        })
        .catch(function(err) {
            if (dom.bfRowsBody) dom.bfRowsBody.innerHTML = '<tr><td class="bf-empty" colspan="8">' + escapeHtml(err.message || '读取失败') + '</td></tr>';
        })
        .finally(function() { bfState.loading = false; });
}

function bfRefreshAll() {
    return bfLoadStatus().then(function() { return bfLoadRows(); });
}

function bfAction(name) {
    if (dom.bfToggleBtn) dom.bfToggleBtn.disabled = true;
    return apiPost('/batch/history/backfill', { action: name })
        .then(function(d) {
            if (d && d.status) bfState.status = d.status;
            else if (d && d.active != null) bfState.status = Object.assign({}, bfState.status || {}, d);
            bfRenderStatus();
            return bfRefreshAll();
        })
        .catch(function(err) {
            if (dom.bfLastResult) dom.bfLastResult.textContent = '操作失败：' + (err.message || '');
        })
        .finally(function() { if (dom.bfToggleBtn) dom.bfToggleBtn.disabled = false; });
}

function bfSwitchKind(kind) {
    if (bfState.kind === kind) return;
    bfState.kind = kind;
    bfState.page = 1;
    if (dom.bfTabPending) dom.bfTabPending.classList.toggle('on', kind === 'pending');
    if (dom.bfTabFilled) dom.bfTabFilled.classList.toggle('on', kind === 'filled');
    bfLoadRows();
}

function bfStartPolling() {
    bfStopPolling();
    bfState.timer = setInterval(function() {
        if (document.hidden || !bfState.open) return;
        bfLoadStatus();
    }, 3000);
    let lastFilled = bfState.status ? (Number(bfState.status.filledTotal) || 0) : null;
    bfState.rowsTimer = setInterval(function() {
        if (document.hidden || !bfState.open || bfState.loading) return;
        const filled = bfState.status ? (Number(bfState.status.filledTotal) || 0) : 0;
        if (lastFilled == null) { lastFilled = filled; return; }
        if (filled !== lastFilled) { lastFilled = filled; bfLoadRows(); }
    }, 5000);
}

function bfStopPolling() {
    if (bfState.timer) { clearInterval(bfState.timer); bfState.timer = null; }
    if (bfState.rowsTimer) { clearInterval(bfState.rowsTimer); bfState.rowsTimer = null; }
}

function openBackfillModal() {
    if (!dom.backfillModal) return;
    bfState.open = true;
    bfState.page = 1;
    dom.backfillModal.style.display = 'flex';
    document.body.classList.add('modal-open');
    bfRefreshAll();
    bfStartPolling();
}

function closeBackfillModal() {
    if (!dom.backfillModal) return;
    bfState.open = false;
    dom.backfillModal.style.display = 'none';
    document.body.classList.remove('modal-open');
    bfStopPolling();
}

// 历史批次补全队列状态：待补全 / 已补全 / 最近结果；按钮在运行中变成「暂停补全」
function renderBackfillState() {
    if (!dom.backfillState) return;
    const bf = state.backfill;
    if (!bf) { dom.backfillState.textContent = ''; return; }
    const parts = [];
    if (bf.pending != null) parts.push('待补全 ' + bf.pending);
    if (bf.filled) parts.push('已补全 ' + bf.filled);
    if (bf.lastResult) parts.push(bf.lastResult.length > 28 ? bf.lastResult.slice(0, 28) + '…' : bf.lastResult);
    dom.backfillState.textContent = parts.join(' · ');
    dom.backfillState.title = bf.lastResult || '';
    if (dom.historyBackfillBtn) dom.historyBackfillBtn.textContent = bf.active ? '暂停补全' : '补全数据';
}

function refreshBackfillState() {
    return apiFetch('/batch/history/backfill')
        .then(function(data) {
            if (!data || !data.success) return null;
            const before = state.backfill && state.backfill.filled;
            const beforeMissing = state.backfill && state.backfill.missing;
            state.backfill = data;
            renderBackfillState();
            if (beforeMissing !== data.missing) renderTabs();
            // 补全成功过：刷新当前页，让新补上来的打包人立刻显示
            if (before != null && data.filled > before && state.category === 'history') refreshHistory(state.historyPage);
            return data;
        })
        .catch(function() { return null; });
}

// 分页条：仅历史批次展示
function renderPager(mode, total) {
    if (!dom.historyPager) return;
    if (mode !== 'history' && mode !== 'sku') {
        dom.historyPager.style.display = 'none';
        return;
    }
    dom.historyPager.style.display = '';
    const dayWrap = dom.historyDay ? dom.historyDay.parentElement : null;
    if (dayWrap) dayWrap.style.display = mode === 'sku' ? 'none' : '';
    // 合流筛选 / 补全数据只在「历史批次」模式下出现
    const isHist = mode === 'history';
    if (dom.mergeSelect) dom.mergeSelect.style.display = isHist ? '' : 'none';
    if (dom.historyBackfillBtn) dom.historyBackfillBtn.style.display = isHist ? '' : 'none';
    if (dom.backfillState) dom.backfillState.style.display = isHist ? '' : 'none';
    if (isHist) renderBackfillState();

    if (mode === 'sku') {
        const pageSize = state.skuPageSize;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        if (dom.pagerInfo) {
            dom.pagerInfo.textContent = '商品查询 · 共 ' + total + ' 个批次 · 第 ' + state.skuPage + ' / ' + pages + ' 页';
        }
        if (dom.pagerPrev) dom.pagerPrev.disabled = state.skuPage <= 1;
        if (dom.pagerNext) dom.pagerNext.disabled = state.skuPage >= pages;
        if (dom.pagerSize) dom.pagerSize.value = String(pageSize);
        return;
    }

    if (dom.historyDay) dom.historyDay.disabled = false;
    const pages = (!state.historyOffline && state.historyPages)
        ? state.historyPages
        : Math.max(1, Math.ceil(total / state.historyPageSize));
    if (dom.pagerInfo) {
        dom.pagerInfo.textContent = '共 ' + total + ' 条 · 第 ' + state.historyPage + ' / ' + pages + ' 页';
    }
    if (dom.pagerPrev) dom.pagerPrev.disabled = state.historyPage <= 1;
    if (dom.pagerNext) dom.pagerNext.disabled = state.historyPage >= pages;
    if (dom.pagerSize) dom.pagerSize.value = String(state.historyPageSize);
}

// ====== 按商品查批次 ======
// 商品查询结果直接作为表格的一个视图（和拣货人员筛选一样，结果就在列表里）
function skuFilteredBatches() {
    const list = (state.skuData && state.skuData.batches) || [];
    const kw = state.keyword.trim().toLowerCase();
    const picker = state.picker.trim().toLowerCase();
    return list.filter(function(b) {
        if (kw) {
            const hay = (String(b.batchOrderCode || '') + ' ' + String(b.waveOrderCode || '')).toLowerCase();
            if (hay.indexOf(kw) < 0) return false;
        }
        if (picker) {
            const hay = (b.pickers || []).join(' ').toLowerCase();
            if (hay.indexOf(picker) < 0) return false;
        }
        return true;
    });
}

function renderSkuRow(b) {
    const status = (b.statusTexts || []).join('/') || '--';
    const time = (b.startTime || '').slice(5) + ' ~ ' + (b.endTime || '').slice(5);
    return '<tr class="batch-row" data-no="' + escapeHtml(b.batchOrderCode) + '" data-status="">' +
        '<td class="col-dot">' + (b.inLive ? '<span class="dot" style="background:#52c41a"></span>' : '<span class="dot" style="background:#d9d9d9"></span>') + '</td>' +
        '<td class="mono">' + escapeHtml(b.batchOrderCode) + (b.waveOrderCode ? '<div class="sub mono">' + escapeHtml(b.waveOrderCode) + '</div>' : '') + '</td>' +
        '<td>' + escapeHtml(status) + '</td>' +
        '<td>' + escapeHtml((b.pickers || []).join('、') || '--') + '</td>' +
        '<td>' + (b.pickOrders || []).length + '</td>' +
        '<td>' + (b.lineTotal || 0) + '</td>' +
        '<td>' + (b.qtyTotal || 0) + '</td>' +
        '<td class="mono">' + escapeHtml(time) + '</td>' +
        '<td>' + (b.inLive ? '<span class="sku-live">实时列表中</span>' : '--') + '</td>' +
        '</tr>';
}

function openSkuModal() {
    if (!dom.skuModal) return;
    dom.skuModal.style.display = '';
    document.body.style.overflow = 'hidden';
}

function closeSkuModal() {
    if (!dom.skuModal) return;
    dom.skuModal.style.display = 'none';
    if (state.detailNo === '') document.body.style.overflow = '';
}

function skuStatusColor(status) {
    return STATUS_COLOR[status] || '#8c8c8c';
}

function renderSkuResult(data) {
    if (!dom.skuBody) return;
    const list = (data && data.batches) || [];
    dom.skuModalTitle.textContent = '按商品查批次：' + (data && data.itemCode ? data.itemCode : '') +
        (data && data.startDate ? '（' + data.startDate + ' ~ ' + data.endDate + '）' : '');
    if (!list.length) {
        dom.skuBody.innerHTML = '<div class="detail-loading">该时间段内没有包含此商品的拣货单</div>';
        return;
    }
    dom.skuBody.innerHTML = list.map(function (b) {
        const status = (b.statusTexts || []).join('/') || '--';
        const head = '<div class="sku-item-head">' +
            '<span class="sku-no mono">' + escapeHtml(b.batchOrderCode) + '</span>' +
            '<span class="sku-status" style="color:' + skuStatusColor('') + '">' + escapeHtml(status) + '</span>' +
            (b.inLive ? '<span class="sku-live">实时列表中</span>' : '') +
            '<span class="sku-meta">' + escapeHtml((b.pickers || []).join('、') || '--') +
                ' · ' + escapeHtml(b.startTime || '--') + ' ~ ' + escapeHtml((b.endTime || '--').slice(11) || '--') +
                ' · ' + (b.pickOrders || []).length + ' 单 / ' + b.lineTotal + ' 行' +
                (b.qtyTotal ? ' / ' + b.qtyTotal + ' 件' : '') + '</span>' +
            '<span class="sku-open">查看明细 ›</span>' +
            '</div>';
        const hits = (b.pickOrders || []).map(function (po) {
            return '<div class="sku-hit">' +
                '<span class="sku-pick mono">' + escapeHtml(po.pickOrderNo || '-') + '</span>' +
                '<span class="sku-name">' + escapeHtml(po.pickerName || '--') + '</span>' +
                '<span class="sku-pick">' + escapeHtml(po.partitionText || '') + '</span>' +
                '<span class="sku-qty">' + escapeHtml(po.statusText || '') + '</span>' +
                (po.hangUp ? '<span class="sku-loc">已挂起</span>' : '') +
                (po.timeout ? '<span class="sku-loc">拣货超时</span>' : '') +
                (po.containers && po.containers.length ? '<span class="sku-code">' + escapeHtml(po.containers.join('、')) + '</span>' : '') +
                '</div>';
        }).join('');
        return '<div class="sku-item" data-no="' + escapeHtml(b.batchOrderCode) + '" data-status="">' +
            head + '<div class="sku-hits">' + hits + '</div></div>';
    }).join('');
}

function cnDay(offset) {
    const d = new Date(Date.now() + 8 * 3600 * 1000 + (offset || 0) * 86400000);
    return d.getUTCFullYear() + '-' +
        String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
}

// ====== 商品输入提示（UMS 商品检索）======
function hideSkuSuggest() {
    if (!dom.skuSuggest) return;
    dom.skuSuggest.style.display = 'none';
    dom.skuSuggest.innerHTML = '';
    state.skuSuggestItems = [];
}

function renderSkuSuggest(items, query) {
    if (!dom.skuSuggest) return;
    state.skuSuggestItems = items || [];
    if (!items || !items.length) {
        dom.skuSuggest.innerHTML = '<div class="sku-suggest-empty">没有匹配的商品</div>';
        dom.skuSuggest.style.display = '';
        return;
    }
    dom.skuSuggest.innerHTML = items.slice(0, 12).map(function (it, i) {
        return '<div class="sku-suggest-item" data-idx="' + i + '" data-code="' + escapeHtml(it.code) + '">' +
            '<span class="sku-suggest-code mono">' + escapeHtml(it.code) + '</span>' +
            '<span class="sku-suggest-name">' + escapeHtml(it.name || '') + '</span>' +
            (it.spec ? '<span class="sku-suggest-spec">' + escapeHtml(it.spec) + '</span>' : '') +
            (it.unit ? '<span class="sku-suggest-spec">' + escapeHtml(it.unit) + '</span>' : '') +
            '</div>';
    }).join('');
    dom.skuSuggest.style.display = '';
}

function loadSkuSuggest(q) {
    if (!q || q.length < 2) { hideSkuSuggest(); return; }
    apiFetch('/batch/search-item?q=' + encodeURIComponent(q))
        .then(function (data) {
            if (!data || !data.success) return;
            if (String(dom.skuInput.value || '').trim() !== q) return;   // 输入已变，丢弃过期结果
            renderSkuSuggest(data.items || [], q);
        })
        .catch(function () { hideSkuSuggest(); });
}

// 查询日期范围：跟随「归档日期」选择（UMS 接口用 startDate ~ endDate，endDate = 次日）
function skuRangeParams() {
    const day = state.historyDay || todayKey();
    return { startDate: day, endDate: nextDayKey(day) };
}

function nextDayKey(day) {
    const t = Date.parse(String(day) + 'T00:00:00+08:00') + 86400000;
    const d = new Date(t + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' +
        String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
        String(d.getUTCDate()).padStart(2, '0');
}

function searchBySku() {
    if (!dom.skuInput || state.skuLoading) return;
    if (dom.skuDay && !dom.skuDay.options.length) renderHistoryDaySelect();
    if (dom.skuDay && dom.skuDay.value) {
        state.historyDay = dom.skuDay.value;
        if (dom.historyDay) dom.historyDay.value = state.historyDay;
    }
    const code = dom.skuInput.value.trim();
    if (code.length < 2) {
        dom.skuStatus.textContent = '请输入商品编码或名称（至少 2 个字符）';
        return;
    }
    hideSkuSuggest();
    const range = skuRangeParams();
    state.skuLoading = true;
    dom.skuSearchBtn.disabled = true;
    const startedAt = Date.now();
    dom.skuStatus.textContent = '正在查询拣货单…';
    if (state.skuTick) clearInterval(state.skuTick);
    state.skuTick = setInterval(function() {
        if (!state.skuLoading) return;
        dom.skuStatus.textContent = '正在查询拣货单… 已 ' + Math.round((Date.now() - startedAt) / 1000) + ' 秒';
    }, 1000);
    apiFetch('/batch/by-item?code=' + encodeURIComponent(code) +
            '&startDate=' + range.startDate + '&endDate=' + range.endDate)
        .then(function (data) {
            if (!data || !data.success) throw new Error((data && data.message) || '查询失败');
            state.skuData = data;
            state.skuName = data.resolvedItem ? String(data.resolvedItem.name || '') : '';
            renderSkuResult(data);
            applySkuFilter(true);
            const inLive = (data.batches || []).filter(function (b) { return b.inLive; }).length;
            dom.skuStatus.textContent = '找到 ' + data.batchCount + ' 个批次 · ' + data.total + ' 张拣货单 · 查询 ' + data.pages +
                ' 页 · ' + formatTime(data.fetchedAt) + (data.cached ? '（缓存）' : '') +
                (inLive ? ' · ' + inLive + ' 个在实时列表' : ' · 都不在实时列表') +
                (data.resolvedItem ? ' · ' + data.itemCode + ' ' + (data.resolvedItem.name || '')
                    + (data.candidates > 1 ? '（匹配 ' + data.candidates + ' 个，取第一个）' : '') : '');
        })
        .catch(function (err) {
            dom.skuStatus.textContent = '查询失败：' + (err.message || '未知错误');
        })
        .finally(function () {
            state.skuLoading = false;
            dom.skuSearchBtn.disabled = false;
            if (state.skuTick) { clearInterval(state.skuTick); state.skuTick = null; }
        });
}

function applySkuFilter() {
    if (!state.skuData) return;
    const list = state.skuData.batches || [];
    // 和拣货员/打包人筛选一致：只把表格过滤成这些批次，不新增列、不换样式
    state.skuView = false;
    state.skuSet = new Set(list.map(function(b) { return b.batchOrderCode; }));
    state.skuQuery = state.skuData.itemCode || '';
    state.skuBatchCount = list.length;
    renderSkuChip();
    // 这些批次是已完成的，切到「历史批次」标签，让服务端按批次号过滤
    if (state.category !== 'history') {
        state.category = 'history';
        state.historyPage = 1;
    }
    renderTabs();
    refreshHistory(1);
    updateQueryStatus();
}

function clearSkuFilter() {
    state.skuSet = null;
    state.skuView = false;
    state.skuQuery = '';
    state.skuBatchCount = 0;
    state.skuData = null;
    renderSkuChip();
    renderTabs();
    if (state.category === 'history') refreshHistory(1);
    else renderTable();
    updateQueryStatus();
    closeSkuModal();
}

function renderSkuChip() {
    if (!dom.skuChip) return;
    // 商品查询结果作为表格视图时，用 chip 标明当前视图并可一键退出
    if (!state.skuView) {
        dom.skuChip.style.display = 'none';
        dom.skuChip.innerHTML = '';
        return;
    }
    dom.skuChip.style.display = 'none';
    return;
    const total = state.skuBatchCount || 0;
    const d = state.skuData || {};
    const range = d.startDate ? d.startDate.slice(5) + '~' + d.endDate.slice(5) : '';
    dom.skuChip.innerHTML = '商品：<b>' + escapeHtml(state.skuQuery) + '</b> · ' + total + ' 个批次' +
        (range ? ' · ' + escapeHtml(range) : '') +
        '<span class="sku-chip-x" id="skuChipX" title="退出商品查询">×</span>';
}

// ====== 容器号条码弹窗（点击容器号生成 CODE-128）======
let barcodeEl = null;

function closeBarcode() {
    if (!barcodeEl) return;
    barcodeEl.style.display = 'none';
}

function renderBarcodeIntoSvg(svg, value) {
    if (!svg) return;
    svg.innerHTML = '';
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    svg.removeAttribute('style');
    if (typeof JsBarcode !== 'function') {
        svg.parentElement.innerHTML = '<div class="barcode-fallback">条码库未加载：' + escapeHtml(value) + '</div>';
        return;
    }
    try {
        JsBarcode(svg, value, { format: 'CODE128', displayValue: false, margin: 12, height: 76, lineColor: '#000' });
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    } catch (err) {
        svg.parentElement.innerHTML = '<div class="barcode-fallback">' + escapeHtml(value) + '</div>';
    }
}

function openBarcode(code) {
    const value = String(code || '').trim();
    if (!value) return;
    if (!barcodeEl) {
        barcodeEl = document.createElement('div');
        barcodeEl.className = 'modal';
        barcodeEl.id = 'barcodeModal';
        barcodeEl.style.display = 'none';
        barcodeEl.innerHTML =
            '<div class="modal-mask"></div>' +
            '<div class="modal-panel barcode-panel">' +
            '  <div class="modal-header"><span>容器号条码</span>' +
            '    <button type="button" class="modal-close" data-bc-close>×</button></div>' +
            '  <div class="modal-body barcode-body">' +
            '    <div class="barcode-svg-wrap"><svg id="batchBarcodeSvg"></svg></div>' +
            '    <div class="barcode-value" id="batchBarcodeValue"></div>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(barcodeEl);
        barcodeEl.addEventListener('click', function(e) {
            if (e.target === barcodeEl || (e.target.classList && e.target.classList.contains('modal-mask')) ||
                (e.target.closest && e.target.closest('[data-bc-close]'))) {
                closeBarcode();
            }
        });
    }
    const label = barcodeEl.querySelector('#batchBarcodeValue');
    if (label) label.textContent = value;
    renderBarcodeIntoSvg(barcodeEl.querySelector('#batchBarcodeSvg'), value);
    barcodeEl.style.display = 'flex';
}

// 点击容器号：只弹条码，不触发「点行看明细」
function bindContainerBarcode() {
    document.addEventListener('click', function(e) {
        const el = e.target && e.target.closest ? e.target.closest('.container-code') : null;
        if (!el) return;
        e.preventDefault();
        e.stopPropagation();
        // 以「看到的文字」为准（表格局部刷新后 data-barcode 可能还是旧的）
        const shown = String(el.textContent || '').trim();
        const m = shown.match(/[A-Za-z]{1,3}\d{4,12}/);
        openBarcode((m ? m[0] : (shown || el.getAttribute('data-barcode') || '')).trim());
    }, true);
}

// ====== 批次明细弹窗 ======
function openDetail(no, batchStatus) {
    if (!no) return;
    state.detailNo = no;
    state.detailStatus = batchStatus || '';
    dom.detailModal.style.display = '';
    dom.detailBody.innerHTML = '<div class="detail-loading">加载明细…</div>';
    document.body.style.overflow = 'hidden';

    const hit = state.details[no];
    if (hit && !hit.error && Date.now() - hit.at < DETAIL_TTL_MS) {
        dom.detailBody.innerHTML = renderDetail(hit);
        return;
    }
    loadDetail(no);
}

function closeDetail() {
    state.detailNo = '';
    dom.detailModal.style.display = 'none';
    dom.detailBody.innerHTML = '';
    document.body.style.overflow = '';
}

// 从已归档数据里找该批次（列表当前页 / 本地快照），用于上游已无明细时兜底
function findArchived(no) {
    const hit = (state.history || []).filter(function(it) { return it && it.batchOrderNo === no; })[0];
    if (hit) return hit;
    try {
        const list = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
        return (Array.isArray(list) ? list : []).filter(function(it) { return it && it.batchOrderNo === no; })[0] || null;
    } catch (e) { return null; }
}

function loadDetail(no) {
    return apiFetch('/batch/orders/' + encodeURIComponent(no))
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载明细失败');
            state.details[no] = { at: Date.now(), data: data.data };
        })
        .catch(function(err) {
            // 上游已经查不到这个批次（归档数据）→ 用归档快照展示概要
            const archived = findArchived(no);
            if (archived) {
                state.details[no] = { at: Date.now(), archived: archived, error: null, note: err.message || '加载明细失败' };
                return;
            }
            state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
        })
        .finally(function() {
            if (state.detailNo === no) {
                dom.detailBody.innerHTML = renderDetail(state.details[no]);
            }
        });
}

function renderArchivedDetail(it) {
    const statusText = it.statusText || STATUS_TEXT[it.status] || it.status || '--';
    const containers = (Array.isArray(it.containers) ? it.containers : [])
        .filter(function(c) { return c && (c.containerCode || c.partitionName); })
        .map(function(c) {
            const parts = [c.containerCode || c.partitionName];
            if (c.pickerName) parts.push(c.pickerName);
            if (c.virtualContainer) parts.push('虚拟');
            return escapeHtml(parts.join(' · '));
        });
    const areas = (Array.isArray(it.pickPartitionDesc) && it.pickPartitionDesc.length)
        ? it.pickPartitionDesc
        : (Array.isArray(it.pickArea) ? it.pickArea : []);
    const rows = [
        ['批次 / 波次单号', (it.batchOrderNo || '-') + (it.waveOrderNo ? ' / ' + it.waveOrderNo : '')],
        ['最后状态', statusText],
        ['归档时间', formatDateTime(it.archivedAt)],
        ['批次作业时长', formatOptTime(it.optTime)],
        ['打包人', it.packageWorkerName || '--'],
        ['对应滑道', it.packageTunnelNo == null ? '--' : String(it.packageTunnelNo)],
        ['对应拣货容器', containers.length ? containers.join('，') : '--'],
        ['拣货分区', areas.length ? areas.join('，') : '--']
    ];
    return '<div class="archived-detail">' +
        '<div class="archived-tip">上游已查不到该批次的明细，以下为归档快照（仅概要，SKU 明细没有留存）</div>' +
        '<table class="archived-table">' +
        rows.map(function(r) {
            return '<tr><th>' + escapeHtml(r[0]) + '</th><td>' + escapeHtml(String(r[1] || '--')) + '</td></tr>';
        }).join('') +
        '</table></div>';
}

function renderDetail(entry) {
    if (!entry) return '<div class="detail-loading">加载明细…</div>';
    if (entry.archived) return renderArchivedDetail(entry.archived);
    if (entry.error) return '<div class="detail-loading error">' + escapeHtml(entry.error) + '</div>';
    const d = entry.data || {};
    const pickOrders = d.pickOrders || [];
    if (!pickOrders.length) return '<div class="detail-loading">该批次没有拣货单明细</div>';

    const batchStatus = state.detailStatus || d.status || '';
    const batchTag = d.partCancel ? '部分取消' : (d.tags || '');
    const gap = 16;
    const n = pickOrders.length;
    const inset = n > 1 ? 'calc((100% - ' + (gap * (n - 1)) + 'px) / ' + n + ' / 2)' : '50%';

    let html = '<div class="flow-scroll"><div class="flow">' +
        '<div class="flow-top">' +
            '<div class="flow-card">' +
                '<div class="flow-card-line"><span class="dot" style="background:' + statusColor(batchStatus) + '"></span>批次单：' +
                    '<span class="mono">' + escapeHtml(d.batchOrderNo || '-') + '</span></div>' +
                '<div class="flow-card-dur">' + escapeHtml(formatOptTime(d.optTime)) + '</div>' +
                (batchTag ? '<div class="flow-tag">' + escapeHtml(batchTag) + '</div>' : '') +
            '</div>' +
        '</div>' +
        '<div class="flow-fork">' +
            '<span class="fork-stem"></span>' +
            (n > 1 ? '<span class="fork-bar" style="left:' + inset + ';right:' + inset + '"></span>' : '') +
        '</div>' +
        '<div class="flow-cols" style="gap:' + gap + 'px">';

    pickOrders.forEach(function(po) {
        const group = groupTag(po.taskGroupNo);
        html += '<div class="flow-col">' +
            '<div class="flow-col-head">' +
                '<div class="flow-col-status">' + escapeHtml(po.statusText || STATUS_TEXT[po.status] || po.status || '--') + '</div>' +
                '<div class="flow-col-picker">' + escapeHtml(po.pickerName || '--') + '</div>' +
                '<div class="flow-col-dur">' + escapeHtml(formatOptTime(po.pickDuration)) +
                    '&nbsp;&nbsp;' + (po.finish == null ? '-' : po.finish) + ' / ' + (po.total == null ? '-' : po.total) + '</div>' +
            '</div>' +
            '<div class="flow-card">' +
                '<div class="flow-card-line"><span class="dot" style="background:' + statusColor(po.status) + '"></span>拣货单：' +
                    '<span class="mono">' + escapeHtml(po.pickOrderNo || '-') + '</span></div>' +
                '<div class="flow-card-sub">' + escapeHtml(po.areaName || po.areaCode || '-') +
                    escapeHtml(po.tags || '') + '</div>' +
                (group ? '<div class="task-tag">' + escapeHtml(group) + '</div>' : '') +
            '</div>' +
            '<div class="flow-link"></div>' +
            '<div class="flow-skus">' + (po.skus || []).map(function(s) {
                return '<div class="flow-sku">' +
                    '<div class="flow-sku-line"><span class="dot" style="background:' + statusColor(s.status) + '"></span>' +
                        '<span class="mono">' + escapeHtml(s.code || '-') + '</span>' +
                        '<span class="flow-sku-meta">' + escapeHtml(s.location || '-') + '</span>' +
                        '<span class="flow-sku-meta">' + (s.need == null ? '-' : s.need) + escapeHtml(s.unit || '') + '</span>' +
                    '</div>' +
                    '<div class="flow-sku-name">' + escapeHtml(s.name || '-') + escapeHtml(s.tags || '') + '</div>' +
                    '</div>';
            }).join('') + '</div>' +
            '</div>';
    });

    return html + '</div></div></div>';
}

// ====== 事件绑定 ======
function applyFilters() {
    // 商品框被清空后点「查询」→ 取消商品筛选，回到原来的列表
    if (state.skuSet && dom.skuInput && !dom.skuInput.value.trim()) {
        state.skuSet = null;
        state.skuQuery = '';
        state.skuBatchCount = 0;
        state.skuData = null;
    }
    state.keyword = dom.keywordInput.value.trim();
    state.picker = dom.pickerInput.value.trim();
    state.packer = dom.packerInput ? dom.packerInput.value.trim() : '';
    state.tunnel = dom.tunnelInput ? dom.tunnelInput.value.trim() : '';
    const minutes = parseInt(dom.durationInput.value, 10);
    state.minMinutes = isNaN(minutes) || minutes < 0 ? 0 : minutes;
    state.historyPage = 1;
    renderTabs();
    renderTable();
    updateQueryStatus();
    // 归档数据在服务端分页 / 筛选，条件变了要重新取
    if (state.category === 'history') refreshHistory(1);
}

function bindEvents() {
    dom.searchBtn.addEventListener('click', applyFilters);
    dom.keywordInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
    });
    dom.pickerInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
    });
    if (dom.packerInput) {
        dom.packerInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
        });
    }
    if (dom.tunnelInput) {
        dom.tunnelInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
        });
    }
    dom.durationInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
    });
    dom.refreshBtn.addEventListener('click', function() { loadOrders(true); });
    // 统计条：点击手动刷新（5 秒内最多一次，静默）；点「需要注意」气泡改为切换筛选
    if (dom.batchStat) {
        dom.batchStat.addEventListener('click', function(e) {
            if (e.target.closest && e.target.closest('#batchPickAlert')) {
                state.pickOverFilter = !state.pickOverFilter;
                renderStatBar();
                renderTable();
                updateQueryStatus();
                return;
            }
            const now = Date.now();
            if (now - state.lastStatClickAt < STAT_CLICK_THROTTLE_MS) return;
            state.lastStatClickAt = now;
            loadPickStats(true);
        });
    }
    dom.autoRefreshToggle.addEventListener('change', function() {
        state.autoRefresh = dom.autoRefreshToggle.checked;
        if (state.autoRefresh) {
            startAutoRefresh();
            startStatRefresh();
        } else {
            stopAutoRefresh();
            stopStatRefresh();
        }
        updateQueryStatus();
    });
    dom.statusTabs.addEventListener('click', function(e) {
        const tab = e.target.closest('.status-tab');
        if (!tab) return;
        state.category = tab.getAttribute('data-category') || '';
        state.skuView = false;
        state.historyPage = 1;
        renderTabs();
        renderTable();
        updateQueryStatus();
        if (state.category === 'history') { refreshHistory(1); refreshBackfillState(); }
    });
    // 历史批次分页
    if (dom.pagerPrev) {
        dom.pagerPrev.addEventListener('click', function() {
            if (state.skuView) { if (state.skuPage > 1) { state.skuPage--; renderTable(); } }
            else if (state.historyPage > 1) {
                if (state.historyOffline) { state.historyPage--; renderTable(); }
                else refreshHistory(state.historyPage - 1);
            }
        });
    }
    if (dom.pagerNext) {
        dom.pagerNext.addEventListener('click', function() {
            if (state.skuView) { state.skuPage++; renderTable(); }
            else if (state.historyOffline) { state.historyPage++; renderTable(); }
            else refreshHistory(state.historyPage + 1);
        });
    }
    if (dom.mergeSelect) {
        dom.mergeSelect.value = state.merge || '';
        dom.mergeSelect.addEventListener('change', function() {
            state.merge = dom.mergeSelect.value || '';
            state.historyPage = 1;
            if (state.category === 'history') refreshHistory(1);
        });
    }
    if (dom.historyBackfillBtn) {
        dom.historyBackfillBtn.addEventListener('click', openBackfillModal);
    }
    if (dom.backfillCloseBtn) dom.backfillCloseBtn.addEventListener('click', closeBackfillModal);
    if (dom.backfillMask) dom.backfillMask.addEventListener('click', closeBackfillModal);
    if (dom.bfToggleBtn) dom.bfToggleBtn.addEventListener('click', function() {
        const active = !!(bfState.status && bfState.status.active);
        bfAction(active ? 'stop' : 'start');
    });
    if (dom.bfOnceBtn) dom.bfOnceBtn.addEventListener('click', function() {
        dom.bfOnceBtn.disabled = true;
        bfAction('once').finally(function() { dom.bfOnceBtn.disabled = false; });
    });
    if (dom.bfReloadBtn) dom.bfReloadBtn.addEventListener('click', bfRefreshAll);
    if (dom.bfTabPending) dom.bfTabPending.addEventListener('click', function() { bfSwitchKind('pending'); });
    if (dom.bfTabFilled) dom.bfTabFilled.addEventListener('click', function() { bfSwitchKind('filled'); });
    if (dom.bfPrevBtn) dom.bfPrevBtn.addEventListener('click', function() {
        if (bfState.page > 1) { bfState.page--; bfLoadRows(); }
    });
    if (dom.bfNextBtn) dom.bfNextBtn.addEventListener('click', function() {
        if (bfState.page * BF_PAGE_SIZE < bfState.total) { bfState.page++; bfLoadRows(); }
    });
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && bfState.open) closeBackfillModal();
    });
    // 每 20 秒同步一次补全进度（历史批次页签上的「未补全 N」要一直更新）
    setInterval(function() {
        if (!bfState.open) refreshBackfillState();
    }, 20000);
    if (dom.historyDay) {
        dom.historyDay.addEventListener('change', function() {
            state.historyDay = dom.historyDay.value || todayKey();
            state.historyPage = 1;
            if (dom.skuDay) dom.skuDay.value = state.historyDay;
            if (state.category !== 'history') state.category = 'history';
            // 商品筛选生效时，跟随归档日期重新查一遍商品
            if (state.skuSet && state.skuSet.size && dom.skuInput && dom.skuInput.value.trim()) {
                searchBySku();
                return;
            }
            refreshHistory(1);
        });
    }
    if (dom.pagerSize) {
        dom.pagerSize.addEventListener('change', function() {
            const size = parseInt(dom.pagerSize.value, 10);
            const next = isNaN(size) || size <= 0 ? 20 : size;
            if (state.skuView) { state.skuPageSize = next; state.skuPage = 1; renderTable(); return; }
            state.historyPageSize = next;
            state.historyPage = 1;
            if (state.category === 'history' && !state.historyOffline) refreshHistory(1);
            else renderTable();
        });
    }
    // 按商品查批次
    if (dom.skuDay) {
        dom.skuDay.addEventListener('change', function() {
            state.historyDay = dom.skuDay.value || todayKey();
            if (dom.historyDay) dom.historyDay.value = state.historyDay;
            state.historyPage = 1;
            // 已启用商品筛选 → 按新日期重新查；否则只切历史日期
            if (state.skuSet && state.skuSet.size && dom.skuInput && dom.skuInput.value.trim()) searchBySku();
            else if (state.category === 'history') refreshHistory(1);
        });
    }
    if (dom.skuSearchBtn) dom.skuSearchBtn.addEventListener('click', searchBySku);
    if (dom.skuInput) {
        dom.skuInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') { e.preventDefault(); searchBySku(); return; }
            if (e.key === 'Escape') hideSkuSuggest();
        });
        dom.skuInput.addEventListener('input', function() {
            const q = dom.skuInput.value.trim();
            if (state.skuSuggestTimer) clearTimeout(state.skuSuggestTimer);
            state.skuSuggestTimer = setTimeout(function() { loadSkuSuggest(q); }, 300);
        });
        dom.skuInput.addEventListener('blur', function() {
            // 延迟关闭，保证点击建议项能生效
            setTimeout(hideSkuSuggest, 180);
        });
    }
    if (dom.skuSuggest) {
        dom.skuSuggest.addEventListener('mousedown', function(e) {
            const row = e.target.closest ? e.target.closest('.sku-suggest-item') : null;
            if (!row) return;
            e.preventDefault();
            const code = row.getAttribute('data-code');
            if (!code) return;
            dom.skuInput.value = code;
            hideSkuSuggest();
            searchBySku();
        });
    }
    if (dom.skuModal) {
        dom.skuModal.addEventListener('click', function(e) {
            const t = e.target;
            if (t === dom.skuCloseBtn || (dom.skuCloseBtn && dom.skuCloseBtn.contains(t))) { closeSkuModal(); return; }
            if (t === dom.skuModal || t === dom.skuMask) { closeSkuModal(); return; }
            const item = t.closest && t.closest('.sku-item');
            if (item) {
                closeSkuModal();
                openDetail(item.getAttribute('data-no'), item.getAttribute('data-status'));
            }
        });
    }
    if (dom.skuApplyBtn) dom.skuApplyBtn.addEventListener('click', applySkuFilter);
    if (dom.skuClearBtn) dom.skuClearBtn.addEventListener('click', clearSkuFilter);
    if (dom.skuChip) {
        dom.skuChip.addEventListener('click', function(e) {
            if (e.target && e.target.id === 'skuChipX') clearSkuFilter();
        });
    }
    bindContainerBarcode();
    // 点击行任意位置打开拣货明细
    dom.batchBody.addEventListener('click', function(e) {
        const row = e.target.closest('tr.batch-row');
        if (!row) return;
        openDetail(row.getAttribute('data-no'), row.getAttribute('data-status'));
    });
    // 关闭路径统一用委托：× 按钮 / 点遮罩 / 点弹窗空白处，三条都能关（手机上没有 Esc）
    dom.detailModal.addEventListener('click', function(e) {
        const t = e.target;
        if (t === dom.detailCloseBtn || (dom.detailCloseBtn.contains && dom.detailCloseBtn.contains(t))) {
            closeDetail();
            return;
        }
        if (t === dom.detailModal || t === dom.detailMask) closeDetail();
    });
    document.addEventListener('keydown', function(e) {
        if (e.key !== 'Escape') return;
        if (barcodeEl && barcodeEl.style.display !== 'none') { closeBarcode(); return; }
        if (dom.skuModal && dom.skuModal.style.display !== 'none') { closeSkuModal(); return; }
        if (state.detailNo) closeDetail();
    });
}

document.addEventListener('DOMContentLoaded', function() {
    loadHistory();
    bindEvents();
    startCountdown();
    initDeviceAuth();
});
