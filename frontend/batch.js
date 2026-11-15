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
    tunnel: '',       // 对应滑道（仅历史批次分页生效）
    minMinutes: 0,
    category: '',
    historyPage: 1,       // 历史批次分页
    historyPageSize: 20,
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

// 后端在定时拉取时归档「刚消失」的批次（每天 04:00 清空）：拉取成功时以远端为准，失败时保留本地缓存（离线兜底）
function applyRemoteHistory(remote) {
    state.history = (remote || [])
        .filter(function(it) { return it && it.batchOrderNo; })
        .sort(function(a, b) {
            return (Number(b.archivedAt) || 0) - (Number(a.archivedAt) || 0);
        });
    saveHistory();
    renderTabs();
    if (state.category === 'history') renderTable();
    updateQueryStatus();
}

function refreshHistory() {
    return apiFetch('/batch/history')
        .then(function(data) {
            if (data && data.success) applyRemoteHistory(data.items);
        })
        .catch(function() { /* 后端不可用时保留本地历史 */ });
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
    if (!state.fetchedAt) return;
    if (state.category === 'history') {
        const filtered = visibleRows().length;
        let text = '历史 ' + state.history.length + ' 条';
        if (filtered !== state.history.length) text += ' · 筛选 ' + filtered + ' 条';
        text += ' · 后端归档';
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
function pickerHaystack(it) {
    const names = (it.containers || []).map(function(c) { return c.pickerName || ''; });
    return names
        .concat(it.pickDetail || [])
        .concat(it.pickPartitionDesc || [])
        .join(' ')
        .toLowerCase();
}

function matchFilters(it) {
    const kw = state.keyword.trim().toLowerCase();
    const picker = state.picker.trim().toLowerCase();
    const minSec = (Number(state.minMinutes) || 0) * 60;
    if (kw) {
        const hay = ((it.batchOrderNo || '') + ' ' + (it.waveOrderNo || '')).toLowerCase();
        if (hay.indexOf(kw) < 0) return false;
    }
    if (picker && pickerHaystack(it).indexOf(picker) < 0) return false;
    if (minSec > 0 && !(it.optTime != null && it.optTime > minSec)) return false;
    return true;
}

function baseFiltered() {
    return state.items.filter(matchFilters);
}

function historyFiltered() {
    const tunnel = state.tunnel.trim().toLowerCase();
    const list = state.history.filter(matchFilters);
    if (!tunnel) return list;
    return list.filter(function(it) {
        if (it.packageTunnelNo == null) return false;
        const cell = String(it.packageTunnelNo).trim().toLowerCase();
        if (!cell) return false;
        // 精确匹配（纯数字按数值等价，如 10 与 010）
        return cell === tunnel ||
            (!isNaN(Number(cell)) && !isNaN(Number(tunnel)) && Number(cell) === Number(tunnel));
    });
}

function visibleRows() {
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
    tabs.push({ key: 'history', label: '历史批次', count: historyFiltered().length });
    const ordered = tabs.filter(function(t) { return t.key !== 'cancel' && t.key !== 'history'; })
        .concat(tabs.filter(function(t) { return t.key === 'cancel'; }))
        .concat(tabs.filter(function(t) { return t.key === 'history'; }));
    if (!ordered.some(function(t) { return t.key === state.category; })) {
        state.category = ordered.length ? ordered[0].key : '';
    }
    // 滑道筛选仅历史批次分页展示
    if (dom.tunnelInput) dom.tunnelInput.style.display = state.category === 'history' ? '' : 'none';
    dom.statusTabs.innerHTML = ordered.map(function(t) {
        return '<button type="button" class="status-tab' + (t.key === state.category ? ' active' : '') +
            '" data-category="' + escapeHtml(t.key) + '">' +
            escapeHtml(t.label) + '(' + t.count + ')</button>';
    }).join('');
}

// ====== 表头（已取消 / 拣货类 / 打包类 列不同） ======
const TABLE_COLS = {
    cancel: ['', '批次/波次单号', '合流情况', '当前作业人', '取消时间', '取消环节', '批次作业时长'],
    picking: ['', '批次/波次单号', '合流情况', '待拣货', '拣货中', '拣货挂起', '对应滑道', '对应拣货容器', '批次作业时长', '仓内剩余时间', '履约剩余时间'],
    packing: ['', '批次/波次单号', '合流情况', '打包人', '打包时长', '对应滑道', '对应拣货容器', '批次作业时长', '仓内剩余时间', '履约剩余时间'],
    history: ['', '批次/波次单号', '合流情况', '最后状态', '打包人', '对应滑道', '对应容器', '批次作业时长', '归档时间']
};

// 待打包 / 打包中 / 未过机 使用打包列，其余在途状态使用拣货列
function tableMode() {
    if (state.category === 'cancel') return 'cancel';
    if (state.category === 'history') return 'history';
    if (state.category === 'prepack' || state.category === 'packing' || state.category === 'notscan') return 'packing';
    return 'picking';
}

// 表头列样式：批次/波次单号与剩余时间列左对齐，其余居中
const HEAD_CLASS = {
    '批次/波次单号': 'col-no',
    '仓内剩余时间': 'remain-cell',
    '履约剩余时间': 'remain-cell'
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
    return '<td><span class="merge-icon">⊢</span>' +
        '<span class="merge-tag' + (m.cls ? ' ' + m.cls : '') + '">' + escapeHtml(m.label) + '</span></td>';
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

// 对应拣货容器：已识别：X000746-蔬菜/水果/日配/肉禽 *A-王沫清
function containerListHtml(it) {
    const list = (it.containers || []).filter(function(c) {
        return c.containerCode || c.partitionName;
    });
    if (!list.length) return '--';
    return list.map(function(c) {
        const detail = [c.containerCode, c.partitionName, c.pickerName].filter(Boolean).join('-');
        const prefix = c.recognitionDesc ? c.recognitionDesc + '：' : '';
        return '<div>' + escapeHtml(prefix + detail) + '</div>';
    }).join('');
}

function containerTextOf(it) {
    return Array.isArray(it.pickPartitionDesc)
        ? listCellHtml(it.pickPartitionDesc)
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
        '<td class="remain-cell">' + renderBar(it.warehouse) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.delivery) + '</td>' +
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
        '<td class="remain-cell">' + renderBar(it.warehouse) + '</td>' +
        '<td class="remain-cell">' + renderBar(it.delivery) + '</td>' +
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
    if (mode === 'history') {
        const pageSize = state.historyPageSize;
        const pages = Math.max(1, Math.ceil(allRows.length / pageSize));
        if (state.historyPage > pages) state.historyPage = pages;
        if (state.historyPage < 1) state.historyPage = 1;
        const start = (state.historyPage - 1) * pageSize;
        rows = allRows.slice(start, start + pageSize);
    }
    renderPager(mode, allRows.length);
    dom.batchBody.innerHTML = rows.map(function(it) {
        if (mode === 'cancel') return renderCancelRow(it);
        if (mode === 'history') return renderHistoryRow(it);
        if (mode === 'packing') return renderPackingRow(it);
        return renderActiveRow(it);
    }).join('');
    updateCountdowns();
}

// 分页条：仅历史批次展示
function renderPager(mode, total) {
    if (!dom.historyPager) return;
    if (mode !== 'history') {
        dom.historyPager.style.display = 'none';
        return;
    }
    const pages = Math.max(1, Math.ceil(total / state.historyPageSize));
    dom.historyPager.style.display = total ? '' : 'none';
    if (dom.pagerInfo) {
        dom.pagerInfo.textContent = '共 ' + total + ' 条 · 第 ' + state.historyPage + ' / ' + pages + ' 页';
    }
    if (dom.pagerPrev) dom.pagerPrev.disabled = state.historyPage <= 1;
    if (dom.pagerNext) dom.pagerNext.disabled = state.historyPage >= pages;
    if (dom.pagerSize) dom.pagerSize.value = String(state.historyPageSize);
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

function loadDetail(no) {
    return apiFetch('/batch/orders/' + encodeURIComponent(no))
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载明细失败');
            state.details[no] = { at: Date.now(), data: data.data };
        })
        .catch(function(err) {
            state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
        })
        .finally(function() {
            if (state.detailNo === no) {
                dom.detailBody.innerHTML = renderDetail(state.details[no]);
            }
        });
}

function renderDetail(entry) {
    if (!entry) return '<div class="detail-loading">加载明细…</div>';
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
    state.keyword = dom.keywordInput.value.trim();
    state.picker = dom.pickerInput.value.trim();
    state.tunnel = dom.tunnelInput ? dom.tunnelInput.value.trim() : '';
    const minutes = parseInt(dom.durationInput.value, 10);
    state.minMinutes = isNaN(minutes) || minutes < 0 ? 0 : minutes;
    state.historyPage = 1;
    renderTabs();
    renderTable();
    updateQueryStatus();
}

function bindEvents() {
    dom.searchBtn.addEventListener('click', applyFilters);
    dom.keywordInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
    });
    dom.pickerInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(); }
    });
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
        state.historyPage = 1;
        renderTabs();
        renderTable();
        updateQueryStatus();
    });
    // 历史批次分页
    if (dom.pagerPrev) {
        dom.pagerPrev.addEventListener('click', function() {
            if (state.historyPage > 1) { state.historyPage--; renderTable(); }
        });
    }
    if (dom.pagerNext) {
        dom.pagerNext.addEventListener('click', function() {
            state.historyPage++; renderTable();
        });
    }
    if (dom.pagerSize) {
        dom.pagerSize.addEventListener('change', function() {
            const size = parseInt(dom.pagerSize.value, 10);
            state.historyPageSize = isNaN(size) || size <= 0 ? 20 : size;
            state.historyPage = 1;
            renderTable();
        });
    }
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
        if (e.key === 'Escape' && state.detailNo) closeDetail();
    });
}

document.addEventListener('DOMContentLoaded', function() {
    loadHistory();
    bindEvents();
    startCountdown();
    initDeviceAuth();
});
