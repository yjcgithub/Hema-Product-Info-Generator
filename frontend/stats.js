﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿// ====== DOM 引用 ======
const dom = {
    refreshBtn: document.getElementById('refreshBtn'),
    resetBtn: document.getElementById('resetBtn'),
    totalRequests: document.getElementById('totalRequests'),
    totalVisitors: document.getElementById('totalVisitors'),
    todayVisitors: document.getElementById('todayVisitors'),
    apiRequests: document.getElementById('apiRequests'),
    barcodeQueries: document.getElementById('barcodeQueries'),
    stockQueries: document.getElementById('stockQueries'),
    replenishQueries: document.getElementById('replenishQueries'),
    barcodeGenerated: document.getElementById('barcodeGenerated'),
    errorCount: document.getElementById('errorCount'),
    startTime: document.getElementById('startTime'),
    lastActiveTime: document.getElementById('lastActiveTime'),
    uptime: document.getElementById('uptime'),
    avgDaily: document.getElementById('avgDaily'),
    hourlyChart: document.getElementById('hourlyChart'),
    dailyChart: document.getElementById('dailyChart'),
    pageRank: document.getElementById('pageRank'),
    apiRank: document.getElementById('apiRank'),
        generatedProductRank: document.getElementById('generatedProductRank'),
        generatedProductSub: document.getElementById('generatedProductSub'),
    methodRank: document.getElementById('methodRank'),
    dataOps: document.getElementById('dataOps'),
    dailyTable: document.getElementById('dailyTable'),
    dailyDateRange: document.getElementById('dailyDateRange'),
    dailyPagination: document.getElementById('dailyPagination'),
    dailyPrevBtn: document.getElementById('dailyPrevBtn'),
    dailyNextBtn: document.getElementById('dailyNextBtn'),
    dailyPageInfo: document.getElementById('dailyPageInfo'),
    dailyPageSize: document.getElementById('dailyPageSize'),
    barcodeRecordsTable: document.getElementById('barcodeRecordsTable'),
    barcodeRecordsSub: document.getElementById('barcodeRecordsSub'),
    barcodePagination: document.getElementById('barcodePagination'),
    barcodePrevBtn: document.getElementById('barcodePrevBtn'),
    barcodeNextBtn: document.getElementById('barcodeNextBtn'),
    barcodePageInfo: document.getElementById('barcodePageInfo'),
    barcodePageSize: document.getElementById('barcodePageSize'),
    loginStatus: document.getElementById('loginStatus'),
    loginCountdown: document.getElementById('loginCountdown'),
    loginBtn: document.getElementById('loginBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    loginModal: document.getElementById('loginModal'),
    loginPasswordInput: document.getElementById('loginPasswordInput'),
    rememberLoginCb: document.getElementById('rememberLogin'),
    loginConfirmBtn: document.getElementById('loginConfirmBtn'),
    loginCancelBtn: document.getElementById('loginCancelBtn'),
    loginModalMsg: document.getElementById('loginModalMsg'),
        resetModal: document.getElementById('resetModal'),
        resetModalMsg: document.getElementById('resetModalMsg'),
        resetSelectAllBtn: document.getElementById('resetSelectAllBtn'),
        resetClearBtn: document.getElementById('resetClearBtn'),
        resetConfirmBtn: document.getElementById('resetConfirmBtn'),
        resetCancelBtn: document.getElementById('resetCancelBtn'),
    logsPanel: document.getElementById('logsPanel'),
    logsSub: document.getElementById('logsSub'),
    logsTable: document.getElementById('logsTable'),
    logTypeSelect: document.getElementById('logTypeSelect'),
    logDateSelect: document.getElementById('logDateSelect'),
    logKeywordInput: document.getElementById('logKeywordInput'),
    logSearchBtn: document.getElementById('logSearchBtn'),
    logTotalInfo: document.getElementById('logTotalInfo'),
    logsPagination: document.getElementById('logsPagination'),
    logPrevBtn: document.getElementById('logPrevBtn'),
    logNextBtn: document.getElementById('logNextBtn'),
    logPageInfo: document.getElementById('logPageInfo'),
    logPageSize: document.getElementById('logPageSize'),
    barcodeTypeFilter: document.getElementById('barcodeTypeFilter'),
    zcodeEntryLink: document.getElementById('zcodeEntryLink'),
    queryTypeFilter: document.getElementById('queryTypeFilter'),
    queryRecordsTable: document.getElementById('queryRecordsTable'),
    queryRecordsSub: document.getElementById('queryRecordsSub'),
    queryRecordsPagination: document.getElementById('queryRecordsPagination'),
    queryPrevBtn: document.getElementById('queryPrevBtn'),
    queryNextBtn: document.getElementById('queryNextBtn'),
    queryPageInfo: document.getElementById('queryPageInfo'),
    queryPageSize: document.getElementById('queryPageSize')
};

// ====== 登录状态 ======
let adminToken = readAdminToken();
let tokenExpiresAt = readAdminTokenExpiresAt();
let rememberLogin = !!localStorage.getItem('adminToken');
let countdownTimer = null;

// ====== 自动刷新倒计时 ======
const REFRESH_INTERVAL = 60;
let refreshCountdown = REFRESH_INTERVAL;
const countdownEl = document.getElementById('autoRefreshCountdown');
    const RESET_ITEM_LABELS = {
        requests: '访问统计',
        visitors: '累计用户',
        barcode_queries: '条码查询统计',
        stock_queries: '库存查询统计',
        replenish_queries: '补货查询统计',
        barcode_generation: '条码生成统计',
        errors: '错误统计',
        data_ops: '数据操作统计'
    };

function updateRefreshCountdown() {
    refreshCountdown--;
    if (refreshCountdown <= 0) {
        refreshCountdown = REFRESH_INTERVAL;
        loadStats();
    }
    if (countdownEl) countdownEl.textContent = '(' + refreshCountdown + 's)';
}

function resetRefreshCountdown() {
    refreshCountdown = REFRESH_INTERVAL;
    if (countdownEl) countdownEl.textContent = '(' + refreshCountdown + 's)';
}

// ====== 每日明细分页状态（客户端分页） ======
let dailyPage = 1;
let dailyPageSize = 15;
let dailyTotalPages = 1;
let dailyRowsCache = [];

// ====== 条码记录分页状态 ======
let barcodePage = 1;
let barcodePageSize = 20;
let barcodeTotalPages = 1;
let barcodeTypeFilter = ''; // ''=全部 | standard | weight | time | zcode

// ====== 查询明细分页状态 ======
let queryPage = 1;
let queryPageSize = 20;
let queryTotalPages = 1;
let queryTypeFilter = ''; // ''=全部 | stock | replenish | move | flow

// ====== 日志分页状态 ======
let logPage = 1;
let logPageSize = 20;
let logTotalPages = 1;
let logCurrentType = 'access';
let logCurrentDate = '';
let logCurrentKeyword = '';

// ====== 初始化 ======
document.addEventListener('DOMContentLoaded', function() {
    dom.refreshBtn.addEventListener('click', function() {
        loadStats();
        resetRefreshCountdown();
    });
    dom.resetBtn.addEventListener('click', resetStats);
    if (dom.loginBtn) dom.loginBtn.addEventListener('click', openLoginModal);
    if (dom.logoutBtn) dom.logoutBtn.addEventListener('click', logout);
    if (dom.loginConfirmBtn) dom.loginConfirmBtn.addEventListener('click', doLogin);
    if (dom.loginCancelBtn) dom.loginCancelBtn.addEventListener('click', closeLoginModal);
        if (dom.resetConfirmBtn) dom.resetConfirmBtn.addEventListener('click', confirmResetSelection);
        if (dom.resetCancelBtn) dom.resetCancelBtn.addEventListener('click', closeResetModal);
        if (dom.resetSelectAllBtn) dom.resetSelectAllBtn.addEventListener('click', function() { setAllResetItemsChecked(true); });
        if (dom.resetClearBtn) dom.resetClearBtn.addEventListener('click', function() { setAllResetItemsChecked(false); });
    if (dom.loginPasswordInput) {
        dom.loginPasswordInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') doLogin();
        });
    }

    if (dom.barcodePrevBtn) dom.barcodePrevBtn.addEventListener('click', function() {
        if (barcodePage > 1) {
            barcodePage--;
            loadBarcodeRecords();
        }
    });
    if (dom.barcodeNextBtn) dom.barcodeNextBtn.addEventListener('click', function() {
        if (barcodePage < barcodeTotalPages) {
            barcodePage++;
            loadBarcodeRecords();
        }
    });
    if (dom.barcodePageSize) dom.barcodePageSize.addEventListener('change', function() {
        barcodePageSize = parseInt(this.value) || 20;
        barcodePage = 1;
        loadBarcodeRecords();
    });
    if (dom.barcodeTypeFilter) dom.barcodeTypeFilter.addEventListener('click', function(e) {
        const chip = e.target.closest('.filter-chip');
        if (!chip) return;
        const type = chip.dataset.type || '';
        if (type === barcodeTypeFilter) return;
        barcodeTypeFilter = type;
        this.querySelectorAll('.filter-chip').forEach(b => b.classList.toggle('active', b === chip));
        barcodePage = 1;
        loadBarcodeRecords();
    });

    if (dom.queryPrevBtn) dom.queryPrevBtn.addEventListener('click', function() {
        if (queryPage > 1) {
            queryPage--;
            loadQueryRecords();
        }
    });
    if (dom.queryNextBtn) dom.queryNextBtn.addEventListener('click', function() {
        if (queryPage < queryTotalPages) {
            queryPage++;
            loadQueryRecords();
        }
    });
    if (dom.queryPageSize) dom.queryPageSize.addEventListener('change', function() {
        queryPageSize = parseInt(this.value) || 20;
        queryPage = 1;
        loadQueryRecords();
    });
    if (dom.queryTypeFilter) dom.queryTypeFilter.addEventListener('click', function(e) {
        const chip = e.target.closest('.filter-chip');
        if (!chip) return;
        const type = chip.dataset.type || '';
        if (type === queryTypeFilter) return;
        queryTypeFilter = type;
        this.querySelectorAll('.filter-chip').forEach(b => b.classList.toggle('active', b === chip));
        queryPage = 1;
        loadQueryRecords();
    });

    // 每日明细分页事件（客户端分页）
    if (dom.dailyPrevBtn) dom.dailyPrevBtn.addEventListener('click', function() {
        if (dailyPage > 1) {
            dailyPage--;
            renderDailyTablePage();
        }
    });
    if (dom.dailyNextBtn) dom.dailyNextBtn.addEventListener('click', function() {
        if (dailyPage < dailyTotalPages) {
            dailyPage++;
            renderDailyTablePage();
        }
    });
    if (dom.dailyPageSize) dom.dailyPageSize.addEventListener('change', function() {
        dailyPageSize = parseInt(this.value) || 15;
        dailyPage = 1;
        renderDailyTablePage();
    });

    // 日志相关事件
    if (dom.logTypeSelect) dom.logTypeSelect.addEventListener('change', function() {
        logCurrentType = this.value;
        logPage = 1;
        loadLogDates();
        loadLogs();
    });
    if (dom.logDateSelect) dom.logDateSelect.addEventListener('change', function() {
        logCurrentDate = this.value;
        logPage = 1;
        loadLogs();
    });
    if (dom.logSearchBtn) dom.logSearchBtn.addEventListener('click', function() {
        logCurrentKeyword = dom.logKeywordInput ? dom.logKeywordInput.value.trim() : '';
        logPage = 1;
        loadLogs();
    });
    if (dom.logKeywordInput) {
        dom.logKeywordInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                logCurrentKeyword = this.value.trim();
                logPage = 1;
                loadLogs();
            }
        });
    }
    if (dom.logPrevBtn) dom.logPrevBtn.addEventListener('click', function() {
        if (logPage > 1) {
            logPage--;
            loadLogs();
        }
    });
    if (dom.logNextBtn) dom.logNextBtn.addEventListener('click', function() {
        if (logPage < logTotalPages) {
            logPage++;
            loadLogs();
        }
    });
    if (dom.logPageSize) dom.logPageSize.addEventListener('change', function() {
        logPageSize = parseInt(this.value) || 20;
        logPage = 1;
        loadLogs();
    });

    loadStats();
    // 每秒更新倒计时，60 秒自动刷新
    setInterval(updateRefreshCountdown, 1000);

    checkVersionUpdate();
    reportPageView();
    reportVisitor();

    // 已有有效 token 显示登录状态
    if (adminToken && tokenExpiresAt > Date.now()) {
        showLoginStatus();
    } else if (adminToken) {
        clearAuthState();
    } else {
        updateLoginButtons();
    }
});

// ====== 登录弹窗 ======
let loginCallback = null;

function openLoginModal(callback) {
    loginCallback = callback || null;
    if (!dom.loginModal) return;
    dom.loginModal.style.display = 'flex';
    lockPageScroll();
    if (dom.loginPasswordInput) {
        dom.loginPasswordInput.value = '';
        dom.loginPasswordInput.focus();
    }
    if (dom.rememberLoginCb) {
        dom.rememberLoginCb.checked = rememberLogin;
    }
    if (dom.loginModalMsg) {
        dom.loginModalMsg.textContent = '';
        dom.loginModalMsg.className = 'login-modal-msg';
    }
}

function closeLoginModal() {
    if (dom.loginModal) dom.loginModal.style.display = 'none';
    unlockPageScroll();
    loginCallback = null;
}

    function getResetItemInputs() {
        return Array.prototype.slice.call(document.querySelectorAll('input[name="resetItem"]'));
    }

    function setAllResetItemsChecked(checked) {
        getResetItemInputs().forEach(function(input) {
            input.checked = !!checked;
        });
        if (dom.resetModalMsg) {
            dom.resetModalMsg.textContent = '';
            dom.resetModalMsg.className = 'login-modal-msg';
        }
    }

    function getSelectedResetItems() {
        return getResetItemInputs()
            .filter(function(input) { return input.checked; })
            .map(function(input) { return input.value; });
    }

    function openResetModal() {
        if (!dom.resetModal) return;
        setAllResetItemsChecked(true);
        dom.resetModal.style.display = 'flex';
        lockPageScroll();
    }

    function closeResetModal() {
        if (dom.resetModal) dom.resetModal.style.display = 'none';
        unlockPageScroll();
        if (dom.resetConfirmBtn) {
            dom.resetConfirmBtn.disabled = false;
            dom.resetConfirmBtn.textContent = '确认重置';
        }
    }

    function confirmResetSelection() {
        const items = getSelectedResetItems();
        if (items.length === 0) {
            if (dom.resetModalMsg) {
                dom.resetModalMsg.textContent = '请至少选择一项统计数据';
                dom.resetModalMsg.className = 'login-modal-msg error';
            }
            return;
        }
        doReset(items);
    }

function doLogin() {
    const password = dom.loginPasswordInput ? dom.loginPasswordInput.value.trim() : '';
    if (!password) {
        if (dom.loginModalMsg) {
            dom.loginModalMsg.textContent = '请输入口令';
            dom.loginModalMsg.className = 'login-modal-msg error';
        }
        return;
    }
    if (dom.loginConfirmBtn) {
        dom.loginConfirmBtn.disabled = true;
        dom.loginConfirmBtn.textContent = '登录中...';
    }
    requestAdminLogin(password)
    .then(data => {
        if (dom.loginConfirmBtn) {
            dom.loginConfirmBtn.disabled = false;
            dom.loginConfirmBtn.textContent = '登录';
        }
        if (data.success) {
            adminToken = data.token;
            tokenExpiresAt = data.expiresAt;
            rememberLogin = !!(dom.rememberLoginCb && dom.rememberLoginCb.checked);
            persistAdminSession(data.token, data.expiresAt, rememberLogin);
            if (dom.loginModalMsg) {
                dom.loginModalMsg.textContent = '登录成功';
                dom.loginModalMsg.className = 'login-modal-msg success';
            }
            showLoginStatus();
            const cb = loginCallback;
            closeLoginModal();
            if (typeof cb === 'function') cb();
        } else {
            if (dom.loginModalMsg) {
                dom.loginModalMsg.textContent = data.message || '口令错误';
                dom.loginModalMsg.className = 'login-modal-msg error';
            }
        }
    })
    .catch(err => {
        if (dom.loginConfirmBtn) {
            dom.loginConfirmBtn.disabled = false;
            dom.loginConfirmBtn.textContent = '登录';
        }
        if (dom.loginModalMsg) {
            dom.loginModalMsg.textContent = '登录失败，请检查服务连接';
            dom.loginModalMsg.className = 'login-modal-msg error';
        }
    });
}

// ====== 登出 ======
function logout() {
    if (!confirm('确认退出登录？')) return;
    requestAdminLogout(adminToken);
    clearAuthState();
    showToast('已登出', 'success');
}

// ====== 切换登录/登出按钮显示 ======
function updateLoginButtons() {
    const loggedIn = adminToken && tokenExpiresAt > Date.now();
    if (dom.loginBtn) dom.loginBtn.style.display = loggedIn ? 'none' : '';
    if (dom.logoutBtn) dom.logoutBtn.style.display = loggedIn ? '' : 'none';
}

// ====== 加载统计数据 ======
function loadStats() {
    fetch(API_BASE + '/stats')
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            renderStats(data.data);
        })
        .catch(err => {
            showToast('加载失败: ' + (err.message || '未知错误'), 'error');
        });
}

// ====== 重置统计 ======
function resetStats() {
    if (adminToken && tokenExpiresAt > Date.now()) {
            openResetModal();
        return;
    }

        openLoginModal(openResetModal);
}

    function doReset(items) {
        const selectedLabels = items.map(function(item) {
            return RESET_ITEM_LABELS[item] || item;
        });
        if (dom.resetConfirmBtn) {
            dom.resetConfirmBtn.disabled = true;
            dom.resetConfirmBtn.textContent = '重置中...';
        }
    fetch(API_BASE + '/stats/reset', {
        method: 'POST',
            headers: {
                'X-Admin-Token': adminToken,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ items: items })
    })
    .then(r => {
        if (r.status === 401) {
            clearAuthState();
            throw new Error('会话已过期，请重新操作');
        }
        return r.json();
    })
    .then(data => {
        if (data.success) {
                closeResetModal();
                showToast((data.message || '统计已重置') + '：' + selectedLabels.join('、'), 'success');
            loadStats();
        } else {
            throw data;
        }
    })
    .catch(err => {
            if (dom.resetConfirmBtn) {
                dom.resetConfirmBtn.disabled = false;
                dom.resetConfirmBtn.textContent = '确认重置';
            }
            if (dom.resetModalMsg) {
                dom.resetModalMsg.textContent = err.message || '未知错误';
                dom.resetModalMsg.className = 'login-modal-msg error';
            }
        showToast('重置失败: ' + (err.message || '未知错误'), 'error');
    });
}

function showLoginStatus() {
    if (dom.loginStatus) dom.loginStatus.style.display = '';
    startCountdown();
    // 显示条码记录类型筛选栏与折扣码生成入口（仅管理员可见）
    if (dom.barcodeTypeFilter) dom.barcodeTypeFilter.style.display = '';
    if (dom.zcodeEntryLink) dom.zcodeEntryLink.style.display = '';
    barcodePage = 1;
    loadBarcodeRecords();
    // 查询明细筛选栏
    if (dom.queryTypeFilter) dom.queryTypeFilter.style.display = '';
    queryPage = 1;
    loadQueryRecords();
    // 显示日志面板并加载
    if (dom.logsPanel) dom.logsPanel.style.display = '';
    if (dom.logsSub) dom.logsSub.textContent = '系统操作记录';
    logPage = 1;
    loadLogDates();
    loadLogs();
    updateLoginButtons();
}

function clearAuthState() {
    adminToken = '';
    tokenExpiresAt = 0;
    rememberLogin = false;
    clearAdminSession();
    if (dom.loginStatus) dom.loginStatus.style.display = 'none';
        closeResetModal();
    stopCountdown();
    if (dom.barcodeRecordsTable) {
        dom.barcodeRecordsTable.innerHTML = '<tr><td colspan="4" class="empty-tip">需管理员登录后查看</td></tr>';
    }
    if (dom.barcodeRecordsSub) {
        dom.barcodeRecordsSub.textContent = '最近生成';
    }
    // 隐藏类型筛选栏与折扣码入口，筛选状态重置为“全部”
    if (dom.barcodeTypeFilter) dom.barcodeTypeFilter.style.display = 'none';
    if (dom.zcodeEntryLink) dom.zcodeEntryLink.style.display = 'none';
    barcodeTypeFilter = '';
    if (dom.barcodeTypeFilter) {
        dom.barcodeTypeFilter.querySelectorAll('.filter-chip').forEach(function(b) {
            b.classList.toggle('active', !b.dataset.type);
        });
    }
    // 查询明细：清空并隐藏筛选
    if (dom.queryRecordsTable) {
        dom.queryRecordsTable.innerHTML = '<tr><td colspan="10" class="empty-tip">需管理员登录后查看</td></tr>';
    }
    if (dom.queryRecordsSub) dom.queryRecordsSub.textContent = '库存 / 补货 / 移库 / 流水查询记录';
    if (dom.queryRecordsPagination) dom.queryRecordsPagination.style.display = 'none';
    if (dom.queryTypeFilter) dom.queryTypeFilter.style.display = 'none';
    queryTypeFilter = '';
    if (dom.queryTypeFilter) {
        dom.queryTypeFilter.querySelectorAll('.filter-chip').forEach(function(b) {
            b.classList.toggle('active', !b.dataset.type);
        });
    }
    // 隐藏日志面板
    if (dom.logsPanel) dom.logsPanel.style.display = 'none';
    if (dom.logsTable) {
        dom.logsTable.innerHTML = '<tr><td colspan="4" class="empty-tip">需管理员登录后查看</td></tr>';
    }
    if (dom.logsSub) dom.logsSub.textContent = '需管理员登录后查看';
    if (dom.logsPagination) dom.logsPagination.style.display = 'none';
    updateLoginButtons();
}

function startCountdown() {
    stopCountdown();
    updateCountdown();
    countdownTimer = setInterval(updateCountdown, 1000);
}

function stopCountdown() {
    if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
    }
}

function updateCountdown() {
    const remaining = tokenExpiresAt - Date.now();
    if (remaining <= 0) {
        stopCountdown();
        if (adminToken) clearAuthState();
        return;
    }
    if (!dom.loginCountdown) return;
    const mins = Math.floor(remaining / 60000);
    const secs = Math.floor((remaining % 60000) / 1000);
    let label;
    if (remaining < 300000) {
        label = '<span style="color:#ff4d4f;">' + mins + '分' + String(secs).padStart(2, '0') + '秒</span>';
    } else if (remaining < 3600000) {
        label = '<span style="color:#fa8c16;">' + mins + '分' + String(secs).padStart(2, '0') + '秒</span>';
    } else {
        const hours = Math.floor(mins / 60);
        const m = mins % 60;
        label = hours + '小时' + m + '分';
    }
    dom.loginCountdown.innerHTML = label;
}

// ====== 渲染统计数据 ======
function renderStats(s) {
    // 概览卡片
    dom.totalRequests.textContent = s.totalRequests.toLocaleString();
    dom.apiRequests.textContent = s.apiRequests.toLocaleString();
    dom.barcodeQueries.textContent = s.barcodeQueries.toLocaleString();
    if (dom.stockQueries) dom.stockQueries.textContent = (s.stockQueries || 0).toLocaleString();
    if (dom.replenishQueries) dom.replenishQueries.textContent = (s.replenishQueries || 0).toLocaleString();
    dom.barcodeGenerated.textContent = (s.barcodeGenerated || 0).toLocaleString();
    dom.errorCount.textContent = (s.errors.total || 0).toLocaleString();

    // 访客统计
    if (s.visitors) {
        if (dom.totalVisitors) dom.totalVisitors.textContent = (s.visitors.total || 0).toLocaleString();
        if (dom.todayVisitors) dom.todayVisitors.textContent = (s.visitors.today || 0).toLocaleString();
    } else {
        if (dom.totalVisitors) dom.totalVisitors.textContent = '0';
        if (dom.todayVisitors) dom.todayVisitors.textContent = '0';
    }

    // 运行信息
    const start = new Date(s.startTime);
    const now = new Date();

    dom.startTime.textContent = formatBeijingDateTime(start);
    dom.lastActiveTime.textContent = s.lastActiveTime ? formatBeijingDateTime(new Date(s.lastActiveTime)) : '暂无';
    dom.uptime.textContent = formatDuration(now - start);

    const days = Object.keys(s.dailyStats || {}).sort();
    if (days.length > 0) {
        const avg = Math.round(s.totalRequests / days.length);
        dom.avgDaily.textContent = avg.toLocaleString() + ' 次/天';
        if (dom.dailyDateRange) {
            dom.dailyDateRange.textContent = days[0] + ' ~ ' + days[days.length - 1];
        }
    } else {
        dom.avgDaily.textContent = '-';
    }

    // 今日小时分布（dailyStats/hourlyStats 的键是北京时间）
    const todayStr = getBeijingDateStr();
    renderHourlyChart(s.hourlyStats[todayStr] || {});

    // 每日趋势
    renderDailyChart(s.dailyStats || {});

    // 页面访问排行
    renderRankList(dom.pageRank, s.pageViews);

    // API 接口排行
    renderRankList(dom.apiRank, s.apiEndpoints);

        // 高频商品生成排行
        renderGeneratedProductRank(s.topGeneratedProducts || []);

    // HTTP 方法分布
    renderRankList(dom.methodRank, s.httpMethods);

    // 数据操作统计
    const ops = s.dataOps || {};
    const opsMap = {
        '新增 (POST)': ops.add || 0,
        '修改 (PUT)': ops.update || 0,
        '删除 (DELETE)': ops.delete || 0,
        '导入 (IMPORT)': ops.import || 0
    };
    renderRankList(dom.dataOps, opsMap);

    // 每日明细表格
    renderDailyTable(s.dailyStats || {}, (s.visitors && s.visitors.daily) || {});

    // 条码生成记录（需登录）
    if (adminToken && tokenExpiresAt > Date.now()) {
        loadBarcodeRecords();
        loadQueryRecords();
    }
}

// ====== 渲染小时趋势（横向柱状图） ======
function renderHourlyChart(hourlyData) {
    const hours = [];
    let maxVal = 0;
    for (let h = 0; h < 24; h++) {
        const key = String(h).padStart(2, '0');
        const val = hourlyData[key] || 0;
        hours.push({ label: key, value: val });
        if (val > maxVal) maxVal = val;
    }

    if (maxVal === 0) {
        dom.hourlyChart.innerHTML = '<div class="empty-tip">今日暂无访问数据</div>';
        return;
    }

    dom.hourlyChart.innerHTML = hours.map(h => {
        const pct = maxVal > 0 ? (h.value / maxVal * 100) : 0;
        const color = getColorByValue(h.value, maxVal);
        return '<div class="bar-h">' +
            '<span class="bar-h-label">' + h.label + '</span>' +
            '<div class="bar-h-track"><div class="bar-h-fill" style="width:' + pct + '%;background:' + color + '"></div></div>' +
            '<span class="bar-h-value">' + h.value.toLocaleString() + '</span>' +
            '</div>';
    }).join('');
}

// ====== 渲染每日趋势（纵向柱状图） ======
function renderDailyChart(dailyStats) {
    const dates = Object.keys(dailyStats).sort();
    if (dates.length === 0) {
        dom.dailyChart.innerHTML = '<div class="empty-tip">暂无数据</div>';
        return;
    }

    const recentDates = dates.slice(-30);
    let maxVal = 0;
    recentDates.forEach(d => {
        if ((dailyStats[d].requests || 0) > maxVal) maxVal = dailyStats[d].requests;
    });

    if (maxVal === 0) {
        dom.dailyChart.innerHTML = '<div class="empty-tip">暂无数据</div>';
        return;
    }

    dom.dailyChart.innerHTML = recentDates.map((date, i) => {
        const val = dailyStats[date].requests || 0;
        const pct = (val / maxVal * 100);
        const shortDate = date.substring(5);
        const hue = 200 + (i * 3) % 40;
        const color = 'hsl(' + hue + ', 85%, 55%)';
        return '<div class="bar-v" style="height:' + pct + '%;background:' + color + '">' +
            '<span class="bar-v-tooltip">' + val.toLocaleString() + ' 次</span>' +
            '<span class="bar-v-label">' + shortDate + '</span>' +
            '</div>';
    }).join('');
}

// ====== 渲染排行列表 ======
function renderRankList(container, data) {
    const entries = Object.entries(data || {});
    if (entries.length === 0) {
        container.innerHTML = '<div class="empty-tip">暂无数据</div>';
        return;
    }

    entries.sort((a, b) => b[1] - a[1]);
    const top = entries.slice(0, 15);

    container.innerHTML = top.map((entry, i) => {
        const [label, value] = entry;
        const rankClass = i < 3 ? 'rank-' + (i + 1) : '';
        return '<div class="rank-item">' +
            '<span class="rank-badge ' + rankClass + '">' + (i + 1) + '</span>' +
            '<span class="rank-name" title="' + escapeHtml(label) + '">' + escapeHtml(label) + '</span>' +
            '<span class="rank-count">' + value.toLocaleString() + '</span>' +
            '</div>';
    }).join('');
}

    function renderGeneratedProductRank(items) {
        if (!dom.generatedProductRank) return;
        const list = Array.isArray(items) ? items : [];
        if (dom.generatedProductSub) {
            dom.generatedProductSub.textContent = list.length > 0 ? 'Top ' + list.length : '暂无数据';
        }
        if (list.length === 0) {
            dom.generatedProductRank.innerHTML = '<div class="empty-tip">暂无数据</div>';
            return;
        }

        const typeMap = {
            'standard': '标准条码',
            'weight': '重量条码',
            'time': '日期条码',
            'zcode': '折扣条码'
        };

        dom.generatedProductRank.innerHTML = list.map((item, i) => {
            const rankClass = i < 3 ? 'rank-' + (i + 1) : '';
            const name = escapeHtml(item.name || item.barcode || '-');
            const barcode = escapeHtml(item.barcode || '-');
            const typeLabel = escapeHtml(typeMap[item.type] || '标准条码');
            const title = escapeHtml((item.name || '-') + ' / ' + (item.barcode || '-'));
            return '<div class="rank-item">' +
                '<span class="rank-badge ' + rankClass + '">' + (i + 1) + '</span>' +
                '<div class="product-rank-main" title="' + title + '">' +
                '<span class="product-rank-name">' + name + '</span>' +
                '<span class="product-rank-meta">' +
                '<span class="product-rank-barcode">' + barcode + '</span>' +
                '<span class="product-rank-type">' + typeLabel + '</span>' +
                '</span>' +
                '</div>' +
                '<span class="rank-count">' + (item.count || 0).toLocaleString() + '</span>' +
                '</div>';
        }).join('');
    }

// ====== 渲染每日明细表格 ======
function renderDailyTable(dailyStats, dailyVisitors) {
    const dates = Object.keys(dailyStats).sort().reverse();
    dailyVisitors = dailyVisitors || {};

    // 构建全部行数据（日期倒序），缓存供分页使用
    dailyRowsCache = dates.map(date => {
        const d = dailyStats[date];
        const v = dailyVisitors[date] || {};
        return '<tr>' +
            '<td>' + date + '</td>' +
            '<td class="col-num">' + (d.requests || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (v.count || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.apiRequests || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.barcodeQueries || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.stockQueries || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.replenishQueries || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.barcodeGenerated || 0).toLocaleString() + '</td>' +
            '<td class="col-num">' + (d.errors || 0).toLocaleString() + '</td>' +
            '</tr>';
    });

    dailyPage = 1;
    renderDailyTablePage();
}

// ====== 渲染每日明细分页（客户端分页） ======
function renderDailyTablePage() {
    if (dailyRowsCache.length === 0) {
        dom.dailyTable.innerHTML = '<tr><td colspan="9" class="empty-tip">暂无数据</td></tr>';
        if (dom.dailyPagination) dom.dailyPagination.style.display = 'none';
        return;
    }

    dailyTotalPages = Math.ceil(dailyRowsCache.length / dailyPageSize);
    if (dailyPage > dailyTotalPages) dailyPage = dailyTotalPages;
    if (dailyPage < 1) dailyPage = 1;

    const start = (dailyPage - 1) * dailyPageSize;
    const pageRows = dailyRowsCache.slice(start, start + dailyPageSize);
    dom.dailyTable.innerHTML = pageRows.join('');

    if (dom.dailyPagination) dom.dailyPagination.style.display = 'flex';
    if (dom.dailyPageInfo) {
        dom.dailyPageInfo.textContent = '第 ' + dailyPage + ' / ' + dailyTotalPages + ' 页（共 ' + dailyRowsCache.length + ' 天）';
    }
    if (dom.dailyPrevBtn) dom.dailyPrevBtn.disabled = dailyPage <= 1;
    if (dom.dailyNextBtn) dom.dailyNextBtn.disabled = dailyPage >= dailyTotalPages;
    if (dom.dailyPageSize) dom.dailyPageSize.value = String(dailyPageSize);
}

// ====== 加载条码生成记录 ======
function loadBarcodeRecords() {
    if (!adminToken || tokenExpiresAt <= Date.now()) return;
    if (!dom.barcodeRecordsTable) return;

    var url = API_BASE + '/stats/barcode-records?page=' + barcodePage + '&pageSize=' + barcodePageSize
        + (barcodeTypeFilter ? '&type=' + encodeURIComponent(barcodeTypeFilter) : '');
    fetch(url, {
        headers: { 'X-Admin-Token': adminToken }
    })
    .then(r => {
        if (r.status === 401) {
            clearAuthState();
            return null;
        }
        return r.json();
    })
    .then(data => {
        if (!data || !data.success) return;
        renderBarcodeRecords(data.data || {});
    })
    .catch(() => {});
}

// ====== 渲染条码生成记录 ======
function renderBarcodeRecords(data) {
    const records = data.records || [];
    const total = data.total || 0;
    const page = data.page || 1;
    const pageSize = data.pageSize || 20;
    const totalPages = data.totalPages || 1;

    barcodePage = page;
    barcodePageSize = pageSize;
    barcodeTotalPages = totalPages;

    if (dom.barcodeRecordsSub) {
        dom.barcodeRecordsSub.textContent = '共 ' + total.toLocaleString() + ' 条记录';
    }

    if (records.length === 0) {
        const emptyText = barcodeTypeFilter ? '暂无该类型的生成记录' : '暂无生成记录';
        dom.barcodeRecordsTable.innerHTML = '<tr><td colspan="4" class="empty-tip">' + emptyText + '</td></tr>';
        if (dom.barcodePagination) dom.barcodePagination.style.display = 'none';
        return;
    }

    if (dom.barcodePagination) dom.barcodePagination.style.display = 'flex';
    if (dom.barcodePageInfo) {
        dom.barcodePageInfo.textContent = '第 ' + page + ' / ' + totalPages + ' 页';
    }
    if (dom.barcodePrevBtn) dom.barcodePrevBtn.disabled = page <= 1;
    if (dom.barcodeNextBtn) dom.barcodeNextBtn.disabled = page >= totalPages;
    if (dom.barcodePageSize) dom.barcodePageSize.value = String(pageSize);

    const typeMap = {
        'standard': '标准条码',
        'weight': '重量条码',
        'time': '日期条码',
        'zcode': '折扣条码'
    };

    dom.barcodeRecordsTable.innerHTML = records.map(rec => {
        const time = rec.time ? formatBeijingDateTime(new Date(rec.time)) : '-';
        const typeLabel = typeMap[rec.type] || rec.type || '-';
        const typeClass = 'type-tag type-' + (rec.type || 'standard');
        return '<tr>' +
            '<td class="record-time">' + time + '</td>' +
            '<td class="record-barcode">' + escapeHtml(rec.barcode || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.name || '-') + '</td>' +
            '<td><span class="' + typeClass + '">' + typeLabel + '</span></td>' +
            '</tr>';
    }).join('');
}

// ====== 加载库存 / 补货 / 移库 / 流水查询明细 ======
function loadQueryRecords() {
    if (!adminToken || tokenExpiresAt <= Date.now()) return;
    if (!dom.queryRecordsTable) return;

    var url = API_BASE + '/stats/query-records?page=' + queryPage + '&pageSize=' + queryPageSize
        + (queryTypeFilter ? '&type=' + encodeURIComponent(queryTypeFilter) : '');
    fetch(url, {
        headers: { 'X-Admin-Token': adminToken }
    })
    .then(r => {
        if (r.status === 401) {
            clearAuthState();
            return null;
        }
        return r.json();
    })
    .then(data => {
        if (!data || !data.success) return;
        renderQueryRecords(data.data || {});
    })
    .catch(() => {});
}

// ====== 渲染库存 / 补货 / 移库 / 流水查询明细 ======
function renderQueryRecords(data) {
    const records = data.records || [];
    const total = data.total || 0;
    const page = data.page || 1;
    const pageSize = data.pageSize || 20;
    const totalPages = data.totalPages || 1;

    queryPage = page;
    queryPageSize = pageSize;
    queryTotalPages = totalPages;

    if (dom.queryRecordsSub) {
        dom.queryRecordsSub.textContent = '共 ' + total.toLocaleString() + ' 条记录';
    }

    if (records.length === 0) {
        const emptyMap = {
            stock: '暂无库存查询记录',
            replenish: '暂无补货查询记录',
            move: '暂无移库查询记录',
            flow: '暂无流水查询记录'
        };
        const emptyText = emptyMap[queryTypeFilter] || '暂无查询记录';
        dom.queryRecordsTable.innerHTML = '<tr><td colspan="10" class="empty-tip">' + emptyText + '</td></tr>';
        if (dom.queryRecordsPagination) dom.queryRecordsPagination.style.display = 'none';
        return;
    }

    if (dom.queryRecordsPagination) dom.queryRecordsPagination.style.display = 'flex';
    if (dom.queryPageInfo) dom.queryPageInfo.textContent = '第 ' + page + ' / ' + totalPages + ' 页';
    if (dom.queryPrevBtn) dom.queryPrevBtn.disabled = page <= 1;
    if (dom.queryNextBtn) dom.queryNextBtn.disabled = page >= totalPages;
    if (dom.queryPageSize) dom.queryPageSize.value = String(pageSize);

    const typeMap = { stock: '库存查询', replenish: '补货查询', move: '移库查询', flow: '流水查询' };

    dom.queryRecordsTable.innerHTML = records.map(rec => {
        const time = rec.time ? formatBeijingDateTime(new Date(rec.time)) : '-';
        const typeLabel = typeMap[rec.type] || rec.type || '-';
        const typeClass = 'type-tag type-' + (rec.type || 'stock');
        return '<tr>' +
            '<td class="record-time">' + time + '</td>' +
            '<td><span class="' + typeClass + '">' + typeLabel + '</span></td>' +
            '<td class="record-code">' + escapeHtml(rec.device_code || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.device_remark || '-') + '</td>' +
            '<td class="record-barcode">' + escapeHtml(rec.input || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.sku_name || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.dept_name || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.detail || '-') + '</td>' +
            '<td class="record-name">' + escapeHtml(rec.result || '-') + '</td>' +
            '<td class="record-time">' + escapeHtml(rec.ip || '-') + '</td>' +
            '</tr>';
    }).join('');
}

function formatBeijingDateTime(d) {
    const utcMs = d.getTime() + d.getTimezoneOffset() * 60000;
    const bj = new Date(utcMs + 8 * 3600000);
    const pad = n => String(n).padStart(2, '0');
    return bj.getFullYear() + '-' + pad(bj.getMonth() + 1) + '-' + pad(bj.getDate()) + ' ' +
           pad(bj.getHours()) + ':' + pad(bj.getMinutes()) + ':' + pad(bj.getSeconds());
}

function getBeijingDateStr() {
    const utcMs = Date.now() + new Date().getTimezoneOffset() * 60000;
    const bj = new Date(utcMs + 8 * 3600000);
    const pad = n => String(n).padStart(2, '0');
    return bj.getFullYear() + '-' + pad(bj.getMonth() + 1) + '-' + pad(bj.getDate());
}

// ====== 工具函数 ======
function formatDuration(ms) {
    if (ms < 0) return '-';
    const sec = Math.floor(ms / 1000);
    const day = Math.floor(sec / 86400);
    const hour = Math.floor((sec % 86400) / 3600);
    const min = Math.floor((sec % 3600) / 60);
    if (day > 0) return day + '天' + hour + '小时';
    if (hour > 0) return hour + '小时' + min + '分钟';
    return min + '分钟';
}

function getColorByValue(val, max) {
    if (val === 0) return '#e5e7eb';
    const ratio = val / max;
    if (ratio > 0.75) return '#ff4d4f';
    if (ratio > 0.5) return '#faad14';
    if (ratio > 0.25) return '#1890ff';
    return '#52c41a';
}

// ====== 加载日志日期列表 ======
function loadLogDates() {
    if (!adminToken || tokenExpiresAt <= Date.now()) return;
    if (!dom.logDateSelect) return;

    var url = API_BASE + '/logs/dates?type=' + encodeURIComponent(logCurrentType);
    fetch(url, {
        headers: { 'X-Admin-Token': adminToken }
    })
    .then(r => {
        if (r.status === 401) {
            clearAuthState();
            return null;
        }
        return r.json();
    })
    .then(data => {
        if (!data || !data.success) return;
        var dates = data.data || [];
        if (dates.length === 0) {
            dom.logDateSelect.innerHTML = '<option value="">暂无日志</option>';
            logCurrentDate = '';
            return;
        }
        dom.logDateSelect.innerHTML = dates.map(function(d) {
            return '<option value="' + d + '">' + d + '</option>';
        }).join('');
        if (!logCurrentDate || dates.indexOf(logCurrentDate) === -1) {
            logCurrentDate = dates[0];
            dom.logDateSelect.value = dates[0];
        }
    })
    .catch(function() {});
}

// ====== 加载日志 ======
function loadLogs() {
    if (!adminToken || tokenExpiresAt <= Date.now()) return;
    if (!dom.logsTable) return;

    var params = [];
    params.push('type=' + encodeURIComponent(logCurrentType));
    if (logCurrentDate) params.push('date=' + encodeURIComponent(logCurrentDate));
    params.push('page=' + logPage);
    params.push('pageSize=' + logPageSize);
    if (logCurrentKeyword) params.push('keyword=' + encodeURIComponent(logCurrentKeyword));

    var url = API_BASE + '/logs?' + params.join('&');
    fetch(url, {
        headers: { 'X-Admin-Token': adminToken }
    })
    .then(r => {
        if (r.status === 401) {
            clearAuthState();
            return null;
        }
        return r.json();
    })
    .then(data => {
        if (!data || !data.success) return;
        renderLogs(data.data || {});
    })
    .catch(function() {});
}

// ====== 渲染日志 ======
function renderLogs(data) {
    var records = data.records || [];
    var total = data.total || 0;
    var page = data.page || 1;
    var pageSize = data.pageSize || 20;
    var totalPages = data.totalPages || 1;

    logPage = page;
    logPageSize = pageSize;
    logTotalPages = totalPages;

    if (dom.logTotalInfo) {
        dom.logTotalInfo.textContent = '共 ' + total.toLocaleString() + ' 条';
    }

    if (records.length === 0) {
        if (dom.logsTable) dom.logsTable.innerHTML = '<tr><td colspan="4" class="empty-tip">暂无日志记录</td></tr>';
        if (dom.logsPagination) dom.logsPagination.style.display = 'none';
        return;
    }

    if (dom.logsPagination) dom.logsPagination.style.display = 'flex';
    if (dom.logPageInfo) {
        dom.logPageInfo.textContent = '第 ' + page + ' / ' + totalPages + ' 页';
    }
    if (dom.logPrevBtn) dom.logPrevBtn.disabled = page <= 1;
    if (dom.logNextBtn) dom.logNextBtn.disabled = page >= totalPages;
    if (dom.logPageSize) dom.logPageSize.value = String(pageSize);

    if (dom.logsTable) {
        dom.logsTable.innerHTML = records.map(function(rec) {
            return '<tr>' +
                '<td class="record-time">' + formatBeijingDateTime(new Date(rec.time)) + '</td>' +
                '<td>' + renderLogType(rec) + '</td>' +
                '<td>' + renderLogDetail(rec) + '</td>' +
                '<td class="log-ip">' + escapeHtml(rec.ip || '-') + '</td>' +
                '</tr>';
        }).join('');
    }
}

// ====== 渲染日志类型标签 ======
function renderLogType(rec) {
    var typeMap = {
        'access': '<span class="type-tag type-standard">访问</span>',
        'action': '<span class="type-tag type-weight">操作</span>',
        'error': '<span class="type-tag type-time">错误</span>'
    };
    return typeMap[rec.type] || escapeHtml(rec.type || '-');
}

// ====== 渲染日志详情 ======
// 劳动能力操作日志：人员、能力增删、操作设备
function labourLogDetailHtml(detail) {
    var MAX_ITEMS = 12;
    function joinList(list) {
        var arr = Array.isArray(list) ? list.map(function(x) { return String(x); }) : [];
        if (!arr.length) return '';
        var shown = arr.slice(0, MAX_ITEMS).join('、');
        return shown + (arr.length > MAX_ITEMS ? ' 等 ' + arr.length + ' 项' : '');
    }
    var lines = [];
    var rows = Array.isArray(detail.changes) ? detail.changes : [detail];
    rows.forEach(function(row) {
        var parts = [];
        if (row.name) parts.push(row.name + (row.laborId ? '（' + row.laborId + '）' : ''));
        else if (row.laborId) parts.push(row.laborId);
        if (row.beforeCount !== undefined && row.afterCount !== undefined) {
            parts.push('能力 ' + row.beforeCount + ' → ' + row.afterCount);
        } else if (row.afterCount !== undefined) {
            parts.push('能力 ' + row.afterCount + ' 项');
        } else if (row.count !== undefined) {
            parts.push('能力 ' + row.count + ' 项');
        }
        var added = joinList(row.added);
        var removed = joinList(row.removed);
        var addedSubs = joinList(row.addedSubs);
        var removedSubs = joinList(row.removedSubs);
        var levelChanges = Array.isArray(row.levelChanges) ? row.levelChanges.map(function(x) { return String(x); }).join('；') : '';
        if (added) parts.push('新增: ' + added);
        if (removed) parts.push('移除: ' + removed);
        if (addedSubs) parts.push('二级新增: ' + addedSubs);
        if (removedSubs) parts.push('二级移除: ' + removedSubs);
        if (levelChanges) parts.push('等级能力: ' + levelChanges);
        if ((row.added || row.removed || row.addedSubs || row.removedSubs || row.levelChanges) &&
            !added && !removed && !addedSubs && !removedSubs && !levelChanges) {
            parts.push('能力未变化');
        }
        if (parts.length) lines.push(parts.join(' | '));
    });
    var html = '';
    if (detail.changes && detail.count !== undefined) {
        html += '<br><span style="color:#6b7280;font-size:12px;">成功 ' + Number(detail.ok) + ' / ' + Number(detail.count) + ' 人</span>';
    }
    if (lines.length) {
        html += '<br><span style="color:#6b7280;font-size:12px;line-height:1.7;">' +
            lines.map(function(line) { return escapeHtml(line); }).join('<br>') + '</span>';
    }
    if (detail.operator) {
        html += '<br><span style="color:#9ca3af;font-size:12px;">操作设备: ' + escapeHtml(detail.operator) + '</span>';
    }
    return html;
}

// 班组状态操作日志：人员、状态变更（旧 → 新）、操作设备
function staffLogDetailHtml(detail) {
    var parts = [];
    if (detail.name) parts.push(detail.name + (detail.userId ? '（' + detail.userId + '）' : ''));
    else if (detail.userId) parts.push(detail.userId);
    var from = detail.fromText || detail.fromStatus || '未知';
    var to = detail.toText || detail.toStatus || '未知';
    parts.push('状态 ' + from + ' → ' + to);
    var html = '<br><span style="color:#6b7280;font-size:12px;line-height:1.7;">' +
        escapeHtml(parts.join(' | ')) + '</span>';
    if (detail.operator) {
        html += '<br><span style="color:#9ca3af;font-size:12px;">操作设备: ' + escapeHtml(detail.operator) + '</span>';
    }
    return html;
}

function renderLogDetail(rec) {
    if (!rec) return '-';

    if (rec.type === 'access') {
        var method = (rec.method || 'GET').toUpperCase();
        var methodClass = 'method-get';
        if (method === 'POST') methodClass = 'method-post';
        else if (method === 'PUT') methodClass = 'method-put';
        else if (method === 'DELETE') methodClass = 'method-delete';

        var statusClass = rec.status && rec.status < 400 ? 'status-ok' : 'status-error';
        var statusText = rec.status || '-';

        var html = '<div class="log-detail">';
        html += '<span class="log-method-tag ' + methodClass + '">' + method + '</span>';
        html += '<span class="log-path">' + escapeHtml(rec.path || '') + '</span>';
        html += ' <span class="' + statusClass + '">' + statusText + '</span>';
        if (rec.duration !== undefined) {
            html += ' <span style="color:#9ca3af;font-size:12px;">' + rec.duration + 'ms</span>';
        }
        html += '</div>';
        return html;
    }

    if (rec.type === 'action') {
        var actionMap = {
            'add': '新增',
            'update': '修改',
            'delete': '删除',
            'import': '导入',
            'reset_stats': '重置统计',
            'restore_snapshot': '恢复快照',
            'save_labour_capacities': '保存劳动能力',
            'save_labour_capacities_batch': '批量保存劳动能力',
            'set_staff_state': '修改班组状态'
        };
        var actionLabel = actionMap[rec.action] || rec.action || '-';
        var targetLabel = rec.target || '-';

        var html = '<div class="log-detail">';
        html += '<span class="log-action-tag">' + escapeHtml(actionLabel) + '</span>';
        html += '<span class="log-target-tag">' + escapeHtml(targetLabel) + '</span>';

        if (rec.target === 'labour' && rec.detail && typeof rec.detail === 'object') {
            html += labourLogDetailHtml(rec.detail);
            html += '</div>';
            return html;
        }

        if (rec.target === 'staff' && rec.detail && typeof rec.detail === 'object') {
            html += staffLogDetailHtml(rec.detail);
            html += '</div>';
            return html;
        }

        if (rec.detail) {
            var detailStr = '';
            if (typeof rec.detail === 'object') {
                var parts = [];
                if (rec.detail.item && rec.detail.item.code) {
                    parts.push(rec.detail.item.code + ' - ' + (rec.detail.item.name || ''));
                } else if (rec.detail.barcode) {
                    parts.push('条码: ' + rec.detail.barcode);
                }
                if (rec.detail.mode) parts.push('模式: ' + rec.detail.mode);
                if (rec.detail.importCount !== undefined) parts.push('导入: ' + rec.detail.importCount);
                if (rec.detail.added !== undefined) parts.push('新增: ' + rec.detail.added);
                if (rec.detail.updated !== undefined) parts.push('更新: ' + rec.detail.updated);
                if (rec.detail.newCount !== undefined) parts.push('总数: ' + rec.detail.newCount);
                if (parts.length > 0) detailStr = parts.join(' | ');
            }
            if (detailStr) {
                html += '<br><span style="color:#6b7280;font-size:12px;">' + escapeHtml(detailStr) + '</span>';
            }
        }
        html += '</div>';
        return html;
    }

    if (rec.type === 'error') {
        var html = '<div class="log-detail">';
        html += '<span style="color:#ff4d4f;font-weight:500;">' + escapeHtml(rec.message || '未知错误') + '</span>';
        if (rec.path) {
            html += '<br><span style="color:#9ca3af;font-size:12px;">路径: ' + escapeHtml(rec.path) + '</span>';
        }
        if (rec.stack) {
            html += '<div class="log-detail-json">' + escapeHtml(rec.stack.substring(0, 200)) + '</div>';
        }
        html += '</div>';
        return html;
    }

    return '<span class="log-detail">' + escapeHtml(JSON.stringify(rec)) + '</span>';
}
