// ====== 状态 ======
const state = {
    store: 'products',                              // 当前数据集：'products'(普通商品) | 'products-s'(散称商品)
    token: readAdminToken(),                        // 会话 token
    tokenExpiresAt: readAdminTokenExpiresAt(),      // token 过期时间戳
    rememberLogin: !!localStorage.getItem('adminToken'), // 是否保持登录（由 token 存储位置决定）
    page: 1,                                        // 商品列表当前页码
    pageSize: 20,                                   // 每页条数
    keyword: '',                                    // 商品列表搜索关键词
    sort: 'asc',                                    // 商品列表排序：'asc'(正序) | 'desc'(倒序)
    total: 0,                                       // 商品列表总条数（用于分页计算）
    parsedImportData: null,                         // 预览解析后的待导入数据（确认导入前暂存）
    blacklist: [],                                  // 导入黑名单 [{ key, note, addedAt }]
    blPage: 1,                                      // 黑名单明细当前页码
    blPageSize: 20,                                 // 黑名单明细每页条数
    fbPage: 1,
    fbPageSize: 20,
    fbTotal: 0,
    fbStatus: '',
    fbKeyword: '',
    fbList: [],

    umsPage: 1,                                     // UMS 补录记录当前页码
    umsPageSize: 20,                                // UMS 补录记录每页条数
    umsKeyword: '',                                 // UMS 补录记录搜索关键词
    umsTotal: 0,                                    // UMS 补录记录总条数
    labourLogPage: 1,                               // 劳动能力修改记录当前页码
    labourLogPageSize: 20,                          // 劳动能力修改记录每页条数
    labourLogKeyword: '',                           // 劳动能力修改记录搜索关键词
    labourLogTotal: 0,                              // 劳动能力修改记录总条数
    staffLogPage: 1,                                // 班组状态修改记录当前页码
    staffLogPageSize: 20,                           // 班组状态修改记录每页条数
    staffLogKeyword: '',                            // 班组状态修改记录搜索关键词
    staffLogTotal: 0,                               // 班组状态修改记录总条数
    annList: [],                                    // 公告列表（全部，含禁用）
    annEditingId: null,                             // 当前编辑中的公告 ID（null 表示未选中）
    annEditingDraft: null,                          // 当前编辑中的公告草稿对象
    annImages: [],                                  // 公告图片 URL 列表（编辑中暂存）
    currentDiff: null,                              // 当前快照差异对比结果（added/removed/changed）
    currentDiffTab: 'added',                        // 差异对比当前激活的标签页：'added' | 'removed' | 'changed'
    deviceAuthRows: [],                             // 授权设备列表（全部）
    deviceAuthPage: 1,                              // 授权管理当前页码
    deviceAuthPageSize: 10,                         // 授权管理每页条数
    deviceAuthKeyword: ''                           // 授权码搜索关键词
};

// ====== 公告图片管理样式 ======
// 随 JS 注入，避免手机端缓存/部署遗漏旧 CSS 导致缩略图以原图尺寸溢出
(function injectAnnAdminStyles() {
    if (document.getElementById('ann-admin-style')) return;
    var css =
        '.ann-img-list{display:flex;flex-wrap:wrap;gap:10px;margin:8px 0 6px;}' +
        '.ann-img-item{position:relative;width:96px;height:96px;max-width:100%;border-radius:8px;overflow:hidden;border:1px solid #e0e0e0;background:#fafafa;flex-shrink:0;}' +
        '.ann-img-item img{width:100%;height:100%;object-fit:cover;cursor:zoom-in;display:block;}' +
        '.ann-img-remove{position:absolute;top:2px;right:2px;width:22px;height:22px;min-width:0;min-height:0;padding:0;margin:0;border:none;border-radius:50%;background:rgba(0,0,0,.55);color:#fff;font-size:14px;line-height:1;display:flex;align-items:center;justify-content:center;cursor:pointer;}' +
        '.ann-img-remove:hover{background:rgba(220,38,38,.85);}' +
        '.ann-img-empty{color:#bbb;font-size:13px;padding:8px 0;}' +
        '@media screen and (max-width:768px){' +
            '.ann-img-item{width:72px;height:72px;}' +
            '.ann-img-remove{width:24px;height:24px;min-width:0;min-height:0;top:3px;right:3px;}' +
            '#annImgUploadBtn{order:1;}' +
            '#annImgUrlBtn{order:2;}' +
            '#annImgUrl{order:3;flex:0 0 100% !important;width:100% !important;min-width:0 !important;margin-top:2px;}' +
        '}';
    var el = document.createElement('style');
    el.id = 'ann-admin-style';
    el.textContent = css;
    document.head.appendChild(el);
})();

// ====== DOM 引用 ======
const dom = {
    storeSelect: document.getElementById('storeSelect'),
    totalCount: document.getElementById('totalCount'),
    logoutBtn: document.getElementById('logoutBtn'),
    authSection: document.getElementById('authSection'),
    passwordInput: document.getElementById('passwordInput'),
    loginBtn: document.getElementById('loginBtn'),
    rememberLogin: document.getElementById('rememberLogin'),
    authMsg: document.getElementById('authMsg'),
    loginStatus: document.getElementById('loginStatus'),
    loginCountdown: document.getElementById('loginCountdown'),
    apiDebugLink: document.getElementById('apiDebugLink'),
    managePanel: document.getElementById('managePanel'),
    searchInput: document.getElementById('searchInput'),
    searchBtn: document.getElementById('searchBtn'),
    sortBtn: document.getElementById('sortBtn'),
    listBody: document.getElementById('listBody'),
    prevBtn: document.getElementById('prevBtn'),
    nextBtn: document.getElementById('nextBtn'),
    pageInfo: document.getElementById('pageInfo'),
    addBarcode: document.getElementById('addBarcode'),
    addCode: document.getElementById('addCode'),
    addName: document.getElementById('addName'),
    addDeptName: document.getElementById('addDeptName'),
    addBtn: document.getElementById('addBtn'),
    fileInput: document.getElementById('fileInput'),
    pasteInput: document.getElementById('pasteInput'),
    previewBtn: document.getElementById('previewBtn'),
    importBtn: document.getElementById('importBtn'),
    importPreview: document.getElementById('importPreview'),
    blacklistInput: document.getElementById('blacklistInput'),
    blacklistNote: document.getElementById('blacklistNote'),
    blacklistAddBtn: document.getElementById('blacklistAddBtn'),
    blacklistBody: document.getElementById('blacklistBody'),
    blacklistDetail: document.getElementById('blacklistDetail'),
    blacklistToggle: document.getElementById('blacklistToggle'),
    blacklistCount: document.getElementById('blacklistCount'),
    blPrevBtn: document.getElementById('blPrevBtn'),
    blNextBtn: document.getElementById('blNextBtn'),
    blPageInfo: document.getElementById('blPageInfo'),
    umsBody: document.getElementById('umsBody'),
    umsSection: document.getElementById('umsSection'),
    umsSearchInput: document.getElementById('umsSearchInput'),
    umsSearchBtn: document.getElementById('umsSearchBtn'),
    umsRefreshBtn: document.getElementById('umsRefreshBtn'),
    barcodeFeedbackSection: document.getElementById('barcodeFeedbackSection'),
    fbBody: document.getElementById('fbBody'),
    fbStatusFilter: document.getElementById('fbStatusFilter'),
    fbKeyword: document.getElementById('fbKeyword'),
    fbQueryBtn: document.getElementById('fbQueryBtn'),
    fbRefreshBtn: document.getElementById('fbRefreshBtn'),
    fbCounts: document.getElementById('fbCounts'),
    fbPrevBtn: document.getElementById('fbPrevBtn'),
    fbNextBtn: document.getElementById('fbNextBtn'),
    fbPageInfo: document.getElementById('fbPageInfo'),
    umsPrevBtn: document.getElementById('umsPrevBtn'),
    umsNextBtn: document.getElementById('umsNextBtn'),
    umsPageInfo: document.getElementById('umsPageInfo'),
    labourLogBody: document.getElementById('labourLogBody'),
    labourLogSearchInput: document.getElementById('labourLogSearchInput'),
    labourLogSearchBtn: document.getElementById('labourLogSearchBtn'),
    labourLogRefreshBtn: document.getElementById('labourLogRefreshBtn'),
    labourLogPrevBtn: document.getElementById('labourLogPrevBtn'),
    labourLogNextBtn: document.getElementById('labourLogNextBtn'),
    labourLogPageInfo: document.getElementById('labourLogPageInfo'),
    staffLogBody: document.getElementById('staffLogBody'),
    staffLogSearchInput: document.getElementById('staffLogSearchInput'),
    staffLogSearchBtn: document.getElementById('staffLogSearchBtn'),
    staffLogRefreshBtn: document.getElementById('staffLogRefreshBtn'),
    staffLogPrevBtn: document.getElementById('staffLogPrevBtn'),
    staffLogNextBtn: document.getElementById('staffLogNextBtn'),
    staffLogPageInfo: document.getElementById('staffLogPageInfo'),
    annList: document.getElementById('annList'),
    annNewBtn: document.getElementById('annNewBtn'),
    annEditEmpty: document.getElementById('annEditEmpty'),
    annEditForm: document.getElementById('annEditForm'),
    annEnabled: document.getElementById('annEnabled'),
    annDeleteBtn: document.getElementById('annDeleteBtn'),
    annResetBtn: document.getElementById('annResetBtn'),
    annMoveUpBtn: document.getElementById('annMoveUpBtn'),
    annMoveDownBtn: document.getElementById('annMoveDownBtn'),
    annMode: document.getElementById('annMode'),
    annTitle: document.getElementById('annTitle'),
    annContent: document.getElementById('annContent'),
    annStatus: document.getElementById('annStatus'),
    annSaveBtn: document.getElementById('annSaveBtn'),
    annImgUploadBtn: document.getElementById('annImgUploadBtn'),
    annImgFile: document.getElementById('annImgFile'),
    annImgUrl: document.getElementById('annImgUrl'),
    annImgUrlBtn: document.getElementById('annImgUrlBtn'),
    annImgList: document.getElementById('annImgList'),
    exportBtn: document.getElementById('exportBtn'),
    exportExcelBtn: document.getElementById('exportExcelBtn'),
    snapRefreshBtn: document.getElementById('snapRefreshBtn'),
    snapListBody: document.getElementById('snapListBody'),
    snapDiffSection: document.getElementById('snapDiffSection'),
    snapDiffTitle: document.getElementById('snapDiffTitle'),
    snapDiffSummary: document.getElementById('snapDiffSummary'),
    snapDiffCloseBtn: document.getElementById('snapDiffCloseBtn'),
    diffAddedCount: document.getElementById('diffAddedCount'),
    diffRemovedCount: document.getElementById('diffRemovedCount'),
    diffChangedCount: document.getElementById('diffChangedCount'),
    diffTableHead: document.getElementById('diffTableHead'),
    diffTableBody: document.getElementById('diffTableBody'),
    featureStockQuery: document.getElementById('featureStockQuery'),
    featureReplenishQuery: document.getElementById('featureReplenishQuery'),
    featureMoveQuery: document.getElementById('featureMoveQuery'),
    featureFlowQuery: document.getElementById('featureFlowQuery'),
    featureBackupQuery: document.getElementById('featureBackupQuery'),
    featureFlowMoveJump: document.getElementById('featureFlowMoveJump'),
    featureLabourQuery: document.getElementById('featureLabourQuery'),
    featureStaffQuery: document.getElementById('featureStaffQuery'),
    featureStaffIndicators: document.getElementById('featureStaffIndicators'),
    featureStaffResources: document.getElementById('featureStaffResources'),
    featureSaveBtn: document.getElementById('featureSaveBtn'),
    featureStatus: document.getElementById('featureStatus'),
    deviceAuthRefreshBtn: document.getElementById('deviceAuthRefreshBtn'),
    deviceAuthStatus: document.getElementById('deviceAuthStatus'),
    deviceAuthBody: document.getElementById('deviceAuthBody'),
    deviceAuthSearch: document.getElementById('deviceAuthSearch'),
    deviceAuthCleanupBtn: document.getElementById('deviceAuthCleanupBtn'),
    deviceAuthPrevBtn: document.getElementById('deviceAuthPrevBtn'),
    deviceAuthNextBtn: document.getElementById('deviceAuthNextBtn'),
    deviceAuthPageInfo: document.getElementById('deviceAuthPageInfo'),
    batchPollStatus: document.getElementById('batchPollStatus'),
    batchPollResumeBtn: document.getElementById('batchPollResumeBtn')
};

// ====== 初始化 ======
document.addEventListener('DOMContentLoaded', function() {
    bindEvents();
    // 若本地有有效 token，直接进入（操作接口时 401 会自动登出）
    if (state.token && state.tokenExpiresAt > Date.now()) {
        unlockPage();
        closeLoginModal();
        enterManagePanel();
    } else if (state.token) {
        clearAuthState();
        lockPage();
        openLoginModal();
    } else {
        lockPage();
        openLoginModal();
    }
    loadCount();
    checkVersionUpdate();
    reportPageView();
    reportVisitor();
});

function lockPage() {
    const container = document.querySelector('.container');
    if (container) container.classList.add('locked');
}

function unlockPage() {
    const container = document.querySelector('.container');
    if (container) container.classList.remove('locked');
}

function openLoginModal() {
    const modal = document.getElementById('loginModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    const pwdInput = document.getElementById('loginModalPassword');
    if (pwdInput) {
        pwdInput.value = '';
        setTimeout(function() { pwdInput.focus(); }, 50);
    }
    const rememberCb = document.getElementById('loginModalRemember');
    if (rememberCb) {
        rememberCb.checked = !!localStorage.getItem('adminToken');
    }
    const msg = document.getElementById('loginModalMsg');
    if (msg) { msg.textContent = ''; msg.className = 'login-modal-msg'; }
}

function closeLoginModal() {
    const modal = document.getElementById('loginModal');
    if (modal) modal.classList.add('hidden');
}

function doModalLogin() {
    const pwdInput = document.getElementById('loginModalPassword');
    const password = pwdInput ? pwdInput.value.trim() : '';
    const msg = document.getElementById('loginModalMsg');
    const confirmBtn = document.getElementById('loginModalConfirm');
    if (!password) {
        if (msg) { msg.textContent = '请输入口令'; msg.className = 'login-modal-msg error'; }
        return;
    }
    if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '登录中...'; }
    requestAdminLogin(password)
    .then(function(data) {
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '登录'; }
        if (data.success) {
            const rememberCb = document.getElementById('loginModalRemember');
            state.rememberLogin = !!(rememberCb && rememberCb.checked);
            state.token = data.token;
            state.tokenExpiresAt = data.expiresAt;
            persistAdminSession(data.token, data.expiresAt, state.rememberLogin);
            if (msg) { msg.textContent = '登录成功'; msg.className = 'login-modal-msg success'; }
            setTimeout(function() {
                closeLoginModal();
                unlockPage();
                enterManagePanel();
            }, 300);
        } else {
            if (msg) { msg.textContent = data.message || '口令错误'; msg.className = 'login-modal-msg error'; }
        }
    })
    .catch(function() {
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '登录'; }
        if (msg) { msg.textContent = '登录失败，请检查服务连接'; msg.className = 'login-modal-msg error'; }
    });
}

function bindEvents() {
    dom.storeSelect.addEventListener('change', function() {
        state.store = this.value;
        state.page = 1;
        state.keyword = '';
        dom.searchInput.value = '';
        dom.snapDiffSection.style.display = 'none';
        state.blacklist = [];
        state.blPage = 1;
        loadCount();
        applyUmsVisibility();
        if (state.token) {
            loadList();
            loadSnapshots();
            loadBlacklist();
        }
    });
    dom.loginBtn.addEventListener('click', doLogin);
    dom.passwordInput.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') doLogin();
    });
    // 登录弹窗事件
    var modalConfirmBtn = document.getElementById('loginModalConfirm');
    var modalCancelBtn = document.getElementById('loginModalCancel');
    var modalPassword = document.getElementById('loginModalPassword');
    var loginModal = document.getElementById('loginModal');
    if (modalConfirmBtn) modalConfirmBtn.addEventListener('click', doModalLogin);
    if (modalCancelBtn) modalCancelBtn.addEventListener('click', function() {
        location.href = 'tm.html';
    });
    if (modalPassword) {
        modalPassword.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') doModalLogin();
        });
    }
    if (dom.logoutBtn) {
        dom.logoutBtn.addEventListener('click', doLogout);
    }
    dom.searchBtn.addEventListener('click', function() {
        state.page = 1;
        state.keyword = dom.searchInput.value.trim();
        loadList();
    });
    dom.searchInput.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') {
            state.page = 1;
            state.keyword = dom.searchInput.value.trim();
            loadList();
        }
    });
    if (dom.sortBtn) {
        dom.sortBtn.addEventListener('click', function() {
            state.sort = state.sort === 'asc' ? 'desc' : 'asc';
            state.page = 1;
            dom.sortBtn.textContent = state.sort === 'asc' ? '倒序' : '正序';
            loadList();
        });
    }
    dom.prevBtn.addEventListener('click', function() {
        if (state.page > 1) { state.page--; loadList(); }
    });
    dom.nextBtn.addEventListener('click', function() {
        const maxPage = Math.max(1, Math.ceil(state.total / state.pageSize));
        if (state.page < maxPage) { state.page++; loadList(); }
    });
    dom.addBtn.addEventListener('click', addProduct);
    dom.previewBtn.addEventListener('click', previewImport);
    dom.importBtn.addEventListener('click', doImport);
    if (dom.blacklistAddBtn) dom.blacklistAddBtn.addEventListener('click', addBlacklist);
    if (dom.blacklistToggle) {
        dom.blacklistToggle.addEventListener('click', function() {
            if (dom.blacklistDetail) dom.blacklistDetail.classList.toggle('open');
        });
    }
    if (dom.blPrevBtn) {
        dom.blPrevBtn.addEventListener('click', function() {
            if (state.blPage > 1) { state.blPage--; renderBlacklist(); }
        });
    }
    if (dom.blNextBtn) {
        dom.blNextBtn.addEventListener('click', function() {
            const maxPage = Math.max(1, Math.ceil(state.blacklist.length / state.blPageSize));
            if (state.blPage < maxPage) { state.blPage++; renderBlacklist(); }
        });
    }
    // UMS 补录记录
    if (dom.umsSearchBtn) {
        dom.umsSearchBtn.addEventListener('click', function() {
            state.umsPage = 1;
            state.umsKeyword = dom.umsSearchInput ? dom.umsSearchInput.value.trim() : '';
            loadUmsRecords();
        });
    }
    if (dom.umsSearchInput) {
        dom.umsSearchInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                state.umsPage = 1;
                state.umsKeyword = this.value.trim();
                loadUmsRecords();
            }
        });
    }
    // 扫码失败反馈
    if (dom.fbRefreshBtn) dom.fbRefreshBtn.addEventListener('click', function () { state.fbPage = 1; loadBarcodeFeedback(); });
    if (dom.fbQueryBtn) dom.fbQueryBtn.addEventListener('click', function () {
        state.fbStatus = dom.fbStatusFilter ? dom.fbStatusFilter.value : '';
        state.fbKeyword = dom.fbKeyword ? dom.fbKeyword.value.trim() : '';
        state.fbPage = 1;
        loadBarcodeFeedback();
    });
    if (dom.fbKeyword) dom.fbKeyword.addEventListener('keypress', function (e) {
        if (e.key === 'Enter' && dom.fbQueryBtn) dom.fbQueryBtn.click();
    });
    if (dom.fbPrevBtn) dom.fbPrevBtn.addEventListener('click', function () { if (state.fbPage > 1) { state.fbPage--; loadBarcodeFeedback(); } });
    if (dom.fbNextBtn) dom.fbNextBtn.addEventListener('click', function () { state.fbPage++; loadBarcodeFeedback(); });
    if (dom.fbBody) dom.fbBody.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-fb-act]') : null;
        if (!btn) return;
        onFeedbackAction(btn.getAttribute('data-fb-act'), parseInt(btn.getAttribute('data-fb-id'), 10));
    });

    if (dom.umsRefreshBtn) {
        dom.umsRefreshBtn.addEventListener('click', function() {
            state.umsPage = 1;
            loadUmsRecords();
        });
    }
    if (dom.umsPrevBtn) {
        dom.umsPrevBtn.addEventListener('click', function() {
            if (state.umsPage > 1) { state.umsPage--; loadUmsRecords(); }
        });
    }
    if (dom.umsNextBtn) {
        dom.umsNextBtn.addEventListener('click', function() {
            const maxPage = Math.max(1, Math.ceil(state.umsTotal / state.umsPageSize));
            if (state.umsPage < maxPage) { state.umsPage++; loadUmsRecords(); }
        });
    }
    // 劳动能力修改记录
    if (dom.labourLogSearchBtn) {
        dom.labourLogSearchBtn.addEventListener('click', function() {
            state.labourLogPage = 1;
            state.labourLogKeyword = dom.labourLogSearchInput ? dom.labourLogSearchInput.value.trim() : '';
            loadLabourLogs();
        });
    }
    if (dom.labourLogSearchInput) {
        dom.labourLogSearchInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                state.labourLogPage = 1;
                state.labourLogKeyword = this.value.trim();
                loadLabourLogs();
            }
        });
    }
    if (dom.labourLogRefreshBtn) {
        dom.labourLogRefreshBtn.addEventListener('click', function() {
            state.labourLogPage = 1;
            loadLabourLogs();
        });
    }
    if (dom.labourLogPrevBtn) {
        dom.labourLogPrevBtn.addEventListener('click', function() {
            if (state.labourLogPage > 1) { state.labourLogPage--; loadLabourLogs(); }
        });
    }
    if (dom.labourLogNextBtn) {
        dom.labourLogNextBtn.addEventListener('click', function() {
            const maxPage = Math.max(1, Math.ceil(state.labourLogTotal / state.labourLogPageSize));
            if (state.labourLogPage < maxPage) { state.labourLogPage++; loadLabourLogs(); }
        });
    }
    // 班组状态修改记录
    if (dom.staffLogSearchBtn) {
        dom.staffLogSearchBtn.addEventListener('click', function() {
            state.staffLogPage = 1;
            state.staffLogKeyword = dom.staffLogSearchInput ? dom.staffLogSearchInput.value.trim() : '';
            loadStaffLogs();
        });
    }
    if (dom.staffLogSearchInput) {
        dom.staffLogSearchInput.addEventListener('keypress', function(e) {
            if (e.key === 'Enter') {
                state.staffLogPage = 1;
                state.staffLogKeyword = this.value.trim();
                loadStaffLogs();
            }
        });
    }
    if (dom.staffLogRefreshBtn) {
        dom.staffLogRefreshBtn.addEventListener('click', function() {
            state.staffLogPage = 1;
            loadStaffLogs();
        });
    }
    if (dom.staffLogPrevBtn) {
        dom.staffLogPrevBtn.addEventListener('click', function() {
            if (state.staffLogPage > 1) { state.staffLogPage--; loadStaffLogs(); }
        });
    }
    if (dom.staffLogNextBtn) {
        dom.staffLogNextBtn.addEventListener('click', function() {
            const maxPage = Math.max(1, Math.ceil(state.staffLogTotal / state.staffLogPageSize));
            if (state.staffLogPage < maxPage) { state.staffLogPage++; loadStaffLogs(); }
        });
    }
    if (dom.annNewBtn) dom.annNewBtn.addEventListener('click', createAnnouncement);
    if (dom.annSaveBtn) dom.annSaveBtn.addEventListener('click', saveAnnouncement);
    if (dom.annResetBtn) dom.annResetBtn.addEventListener('click', resetAnnouncementDraft);
    if (dom.annDeleteBtn) dom.annDeleteBtn.addEventListener('click', deleteAnnouncement);
    if (dom.annMoveUpBtn) dom.annMoveUpBtn.addEventListener('click', function () { moveAnnouncement(-1); });
    if (dom.annMoveDownBtn) dom.annMoveDownBtn.addEventListener('click', function () { moveAnnouncement(1); });
    if (dom.annImgUploadBtn) dom.annImgUploadBtn.addEventListener('click', function() {
        if (!state.annEditingId && !state.annEditingDraft) { showToast('请先新建或选择公告', 'warning'); return; }
        if (dom.annImgFile) dom.annImgFile.click();
    });
    if (dom.annImgFile) dom.annImgFile.addEventListener('change', function() {
        const file = this.files && this.files[0];
        if (file) uploadAnnImage(file);
        this.value = '';
    });
    if (dom.annImgUrlBtn) dom.annImgUrlBtn.addEventListener('click', addAnnImageUrl);
    if (dom.annImgUrl) dom.annImgUrl.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') { e.preventDefault(); addAnnImageUrl(); }
    });
    dom.exportBtn.addEventListener('click', exportData);
    dom.exportExcelBtn.addEventListener('click', exportExcel);
    dom.snapRefreshBtn.addEventListener('click', loadSnapshots);
    if (dom.featureSaveBtn) dom.featureSaveBtn.addEventListener('click', saveFeatureSettings);
    if (dom.deviceAuthRefreshBtn) dom.deviceAuthRefreshBtn.addEventListener('click', loadDeviceAuthList);
    if (dom.deviceAuthCleanupBtn) dom.deviceAuthCleanupBtn.addEventListener('click', cleanupUnauthorizedDevices);
    if (dom.deviceAuthSearch) dom.deviceAuthSearch.addEventListener('input', function() {
        state.deviceAuthKeyword = this.value.trim();
        state.deviceAuthPage = 1;
        renderDeviceAuthTable();
    });
    if (dom.deviceAuthPrevBtn) dom.deviceAuthPrevBtn.addEventListener('click', function() {
        if (state.deviceAuthPage > 1) {
            state.deviceAuthPage--;
            renderDeviceAuthTable();
        }
    });
    if (dom.deviceAuthNextBtn) dom.deviceAuthNextBtn.addEventListener('click', function() {
        state.deviceAuthPage++;
        renderDeviceAuthTable();
    });
    if (dom.batchPollResumeBtn) dom.batchPollResumeBtn.addEventListener('click', resumeBatchPolling);
    if (dom.deviceAuthBody) {
        dom.deviceAuthBody.addEventListener('click', function(e) {
            const btn = e.target.closest('button[data-device-action]');
            if (!btn) return;
            const code = btn.getAttribute('data-code');
            const tr = btn.closest('tr');
            const input = tr ? tr.querySelector('.device-remark-input') : null;
            const remark = input ? input.value.trim() : '';
            const action = btn.getAttribute('data-device-action');
            if (action === 'delete') {
                if (!confirm('确定删除识别码 ' + code + ' 的授权记录？\n删除后该设备需重新申请授权。')) return;
                deleteDeviceAuth(code);
                return;
            }
            const current = btn.getAttribute('data-authorized') === '1';
            const authorized = action === 'authorize' ? true : (action === 'revoke' ? false : current);
            authorizeDevice(code, remark, authorized, action);
        });
    }
    dom.snapDiffCloseBtn.addEventListener('click', function() {
        dom.snapDiffSection.style.display = 'none';
    });
    document.querySelectorAll('.diff-tab').forEach(function(tab) {
        tab.addEventListener('click', function() {
            document.querySelectorAll('.diff-tab').forEach(t => t.classList.remove('active'));
            this.classList.add('active');
            state.currentDiffTab = this.dataset.tab;
            renderDiffTab();
        });
    });
}

// ====== 统一请求 ======
function apiFetch(path, options = {}) {
    const { method = 'GET', body, auth = false } = options;
    const headers = { 'Content-Type': 'application/json' };
    if (auth) {
        if (!state.token) {
            return Promise.reject(new Error('未登录'));
        }
        headers['X-Admin-Token'] = state.token;
    }
    const opts = { method, headers };
    if (body !== undefined) opts.body = JSON.stringify(body);
    return fetch(API_BASE + path, opts).then(res => {
        // 401 表示 token 过期，清除登录状态
        if (res.status === 401 && auth) {
            clearAuthState();
            showToast('会话已过期，请重新登录', 'error');
        }
        return res;
    });
}

function clearAuthState() {
    state.token = '';
    state.tokenExpiresAt = 0;
    state.rememberLogin = false;
    // 清除两种存储中的登录态，避免残留
    clearAdminSession();
    if (dom.loginStatus) dom.loginStatus.style.display = 'none';
    if (dom.logoutBtn) dom.logoutBtn.style.display = 'none';
    if (dom.apiDebugLink) dom.apiDebugLink.style.display = 'none';
    if (dom.authSection) dom.authSection.style.display = 'block';
    if (dom.managePanel) dom.managePanel.style.display = 'none';
    stopCountdown();
    // 重新锁定页面，显示登录弹窗
    lockPage();
    openLoginModal();
}

// ====== 登录 ======
let countdownTimer = null;

function doLogin() {
    const pwd = dom.passwordInput.value.trim();
    if (!pwd) {
        dom.authMsg.textContent = '请输入口令';
        dom.authMsg.className = 'auth-msg error';
        return;
    }
    dom.loginBtn.disabled = true;
    dom.loginBtn.textContent = '登录中...';
    requestAdminLogin(pwd)
        .then(data => {
            dom.loginBtn.disabled = false;
            dom.loginBtn.textContent = '登录';
            if (data.success) {
                state.token = data.token;
                state.tokenExpiresAt = data.expiresAt;
                // 根据是否勾选"保持登录"选择存储方式
                state.rememberLogin = !!(dom.rememberLogin && dom.rememberLogin.checked);
                persistAdminSession(data.token, data.expiresAt, state.rememberLogin);
                dom.authMsg.textContent = '登录成功';
                dom.authMsg.className = 'auth-msg success';
                enterManagePanel();
            } else {
                dom.authMsg.textContent = data.message || '口令错误';
                dom.authMsg.className = 'auth-msg error';
            }
        })
        .catch(() => {
            dom.loginBtn.disabled = false;
            dom.loginBtn.textContent = '登录';
            dom.authMsg.textContent = '登录失败，请检查服务连接';
            dom.authMsg.className = 'auth-msg error';
        });
}

function enterManagePanel() {
    dom.authSection.style.display = 'none';
    dom.managePanel.style.display = 'block';
    if (dom.logoutBtn) dom.logoutBtn.style.display = '';
    if (dom.loginStatus) dom.loginStatus.style.display = '';
    if (dom.apiDebugLink) {
        dom.apiDebugLink.style.display = '';
        dom.apiDebugLink.href = 'api-debug.html?api=' + encodeURIComponent(API_BASE);
    }
    startCountdown();
    loadList();
    loadSnapshots();
    loadBlacklist();
    loadAnnouncementAdmin();
    loadFeatureSettings();
    loadDeviceAuthList();
    loadBatchPollStatus();
    applyUmsVisibility();
    if (dom.barcodeFeedbackSection) dom.barcodeFeedbackSection.style.display = '';
    loadBarcodeFeedback();
    loadLabourLogs();
    loadStaffLogs();
}

function doLogout() {
    if (state.token) {
        requestAdminLogout(state.token);
    }
    // 清除所有登录态
    clearAdminSession();
    state.token = '';
    state.tokenExpiresAt = 0;
    state.rememberLogin = false;
    // 跳转回首页
    location.href = 'tm.html';
}

// 有效期倒计时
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
    const remaining = state.tokenExpiresAt - Date.now();
    if (remaining <= 0) {
        stopCountdown();
        if (state.token) {
            clearAuthState();
            showToast('会话已过期，请重新登录', 'error');
        }
        return;
    }
    if (!dom.loginCountdown) return;
    const mins = Math.floor(remaining / 60000);
    const secs = Math.floor((remaining % 60000) / 1000);
    let label;
    if (remaining < 300000) {
        label = '<span style="color:#ff4d4f;">还剩 ' + mins + '分' + String(secs).padStart(2, '0') + '秒</span>';
    } else if (remaining < 3600000) {
        label = '<span style="color:#fa8c16;">还剩 ' + mins + '分' + String(secs).padStart(2, '0') + '秒</span>';
    } else {
        const hours = Math.floor(mins / 60);
        const m = mins % 60;
        label = '还剩 ' + hours + '小时' + m + '分';
    }
    dom.loginCountdown.innerHTML = label;
}

// ====== 数据数量 ======
function loadCount() {
    apiFetch('/' + state.store + '/count').then(r => r.json()).then(data => {
        dom.totalCount.textContent = data.count;
    }).catch(() => {
        dom.totalCount.textContent = '-';
    });
}

// ====== 列表 ======
function loadList() {
    const params = new URLSearchParams({
        page: state.page,
        pageSize: state.pageSize
    });
    if (state.keyword) params.set('keyword', state.keyword);
    if (state.sort) params.set('sort', state.sort);

    dom.listBody.innerHTML = '<tr><td colspan="4" class="empty-tip">加载中...</td></tr>';

    apiFetch('/' + state.store + '/list?' + params.toString()).then(r => r.json()).then(data => {
        state.total = data.total;
        renderList(data);
        renderPagination(data);
        loadCount();
    }).catch(err => {
        dom.listBody.innerHTML = '<tr><td colspan="5" class="empty-tip">加载失败: ' + err.message + '</td></tr>';
    });
}

function renderList(data) {
    if (!data.data || data.data.length === 0) {
        dom.listBody.innerHTML = '<tr><td colspan="5" class="empty-tip">暂无数据</td></tr>';
        return;
    }
    let html = '';
    data.data.forEach(item => {
        const barcode = escapeHtml(item.barcode);
        const code = escapeHtml(item.code);
        const name = escapeHtml(item.name);
        const deptName = escapeHtml(item.deptName || '');
        html += '<tr data-barcode="' + barcode + '">' +
            '<td class="col-barcode">' + barcode + '</td>' +
            '<td class="col-code">' + code + '</td>' +
            '<td class="col-name">' + name + '</td>' +
            '<td class="col-dept">' + deptName + '</td>' +
            '<td class="col-actions">' +
                '<button class="btn-primary btn-sm btn-edit" data-barcode="' + barcode + '">编辑</button> ' +
                '<button class="btn-danger btn-sm" data-barcode="' + barcode + '">删除</button> ' +
                '<button class="btn-warning btn-sm btn-blacklist" data-code="' + code + '" title="加入导入黑名单（按编码保护该商品全部条码）">拉黑</button>' +
            '</td>' +
            '</tr>';
    });
    dom.listBody.innerHTML = html;

    dom.listBody.querySelectorAll('.btn-danger').forEach(btn => {
        btn.addEventListener('click', function() {
            deleteProduct(this.getAttribute('data-barcode'));
        });
    });

    dom.listBody.querySelectorAll('.btn-edit').forEach(btn => {
        btn.addEventListener('click', function() {
            startEdit(this.getAttribute('data-barcode'));
        });
    });

    dom.listBody.querySelectorAll('.btn-blacklist').forEach(btn => {
        btn.addEventListener('click', function() {
            quickAddBlacklist(this.getAttribute('data-code'));
        });
    });
}

function renderPagination(data) {
    const maxPage = Math.max(1, Math.ceil(data.total / data.pageSize));
    dom.pageInfo.textContent = data.page + '/' + maxPage + ' (共' + data.total + '条)';
    dom.prevBtn.disabled = data.page <= 1;
    dom.nextBtn.disabled = data.page >= maxPage;
}

// ====== 编辑 ======
function startEdit(barcode) {
    const row = dom.listBody.querySelector('tr[data-barcode="' + barcode + '"]');
    if (!row || row.classList.contains('editing')) return;

    row.classList.add('editing');

    const barcodeCell = row.querySelector('.col-barcode');
    const codeCell = row.querySelector('.col-code');
    const nameCell = row.querySelector('.col-name');
    const deptCell = row.querySelector('.col-dept');
    const actionsCell = row.querySelector('.col-actions');

    const originalBarcode = barcodeCell.textContent.trim();
    const originalCode = codeCell.textContent.trim();
    const originalName = nameCell.textContent.trim();
    const originalDeptName = deptCell.textContent.trim();

    barcodeCell.innerHTML = '<input type="text" class="edit-input edit-barcode" value="' + escapeHtml(originalBarcode) + '" maxlength="30">';
    codeCell.innerHTML = '<input type="text" class="edit-input edit-code" value="' + escapeHtml(originalCode) + '" maxlength="50">';
    nameCell.innerHTML = '<input type="text" class="edit-input edit-name" value="' + escapeHtml(originalName) + '" maxlength="100">';
    deptCell.innerHTML = '<input type="text" class="edit-input edit-dept" value="' + escapeHtml(originalDeptName) + '" maxlength="50">';
    actionsCell.innerHTML = '<button class="btn-success btn-sm btn-save" data-barcode="' + originalBarcode + '">保存</button> ' +
                           '<button class="btn-warning btn-sm btn-cancel" data-barcode="' + originalBarcode + '">取消</button>';

    row.querySelector('.edit-name').focus();

    row.querySelector('.btn-save').addEventListener('click', function() {
        saveEdit(originalBarcode, row);
    });

    row.querySelector('.btn-cancel').addEventListener('click', function() {
        cancelEdit(originalBarcode);
    });
}

function saveEdit(originalBarcode, row) {
    const newBarcode = row.querySelector('.edit-barcode').value.trim();
    const newCode = row.querySelector('.edit-code').value.trim();
    const newName = row.querySelector('.edit-name').value.trim();
    const newDeptName = row.querySelector('.edit-dept').value.trim();

    if (!newBarcode || !newCode || !newName) {
        showToast('请填写完整的条码、编码、名称', 'error');
        return;
    }

    apiFetch('/' + state.store + '/' + encodeURIComponent(originalBarcode), {
        method: 'PUT',
        body: { barcode: newBarcode, code: newCode, name: newName, deptName: newDeptName },
        auth: true
    }).then(r => {
        if (!r.ok) {
            return r.json().then(err => { throw err; });
        }
        return r.json();
    }).then(data => {
        if (data.success) {
            if (data.snapshotWarning) {
                showToast('修改成功，但快照保存失败: ' + data.snapshotWarning, 'warning');
            } else {
                showToast('修改成功', 'success');
            }
            loadList();
        } else {
            throw data;
        }
    }).catch(err => {
        if (err && err.reason === 'duplicate') {
            showToast('条码已存在', 'error');
        } else if (err && err.reason === 'not_found') {
            showToast('商品不存在', 'error');
        } else {
            showToast('修改失败: ' + (err.message || '未知错误'), 'error');
        }
    });
}

function cancelEdit(originalBarcode) {
    loadList();
}

// ====== 新增 ======
function addProduct() {
    const barcode = dom.addBarcode.value.trim();
    const code = dom.addCode.value.trim();
    const name = dom.addName.value.trim();
    const deptName = dom.addDeptName.value.trim();

    if (!barcode || !code || !name) {
        showToast('请填写完整的条码、编码、名称', 'error');
        return;
    }

    apiFetch('/' + state.store, {
        method: 'POST',
        body: { barcode, code, name, deptName },
        auth: true
    }).then(r => {
        if (!r.ok) {
            return r.json().then(err => { throw err; });
        }
        return r.json();
    }).then(data => {
        if (data.success) {
            if (data.snapshotWarning) {
                showToast('新增成功，但快照保存失败: ' + data.snapshotWarning, 'warning');
            } else {
                showToast('新增成功', 'success');
            }
            dom.addBarcode.value = '';
            dom.addCode.value = '';
            dom.addName.value = '';
            dom.addDeptName.value = '';
            dom.addBarcode.focus();
            loadList();
        } else {
            throw data;
        }
    }).catch(err => {
        if (err && err.reason === 'duplicate') {
            showToast('条码已存在', 'error');
        } else {
            showToast('新增失败: ' + (err.message || '未知错误'), 'error');
        }
    });
}

// ====== 删除 ======
function deleteProduct(barcode) {
    if (!confirm('确定要删除条码 ' + barcode + ' 吗？')) return;

    apiFetch('/' + state.store + '/' + encodeURIComponent(barcode), {
        method: 'DELETE',
        auth: true
    }).then(r => {
        if (!r.ok) {
            return r.json().then(err => { throw err; });
        }
        return r.json();
    }).then(data => {
        if (data.success) {
            if (data.snapshotWarning) {
                showToast('已删除，但快照保存失败: ' + data.snapshotWarning, 'warning');
            } else {
                showToast('已删除', 'success');
            }
            loadList();
        } else {
            throw data;
        }
    }).catch(err => {
        showToast('删除失败: ' + (err.message || '未知错误'), 'error');
    });
}

// ====== 导出 ======
function exportData() {
    apiFetch('/' + state.store + '/export').then(r => r.blob()).then(blob => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        const ts = formatTimestamp(new Date());
        a.download = state.store + '-' + ts + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        showToast('导出成功', 'success');
    }).catch(err => {
        showToast('导出失败: ' + err.message, 'error');
    });
}

// ====== SheetJS 按需加载（约 860KB，空闲时后台预加载，避免阻塞首屏） ======
let xlsxLoadPromise = null;
function loadXLSX() {
    if (window.XLSX) return Promise.resolve(true);
    if (xlsxLoadPromise) return xlsxLoadPromise;
    xlsxLoadPromise = new Promise(function(resolve, reject) {
        const s = document.createElement('script');
        s.src = 'libs/xlsx.full.min.js';
        s.onload = function() { resolve(true); };
        s.onerror = function() { xlsxLoadPromise = null; reject(new Error('Excel 组件加载失败，请检查网络')); };
        document.head.appendChild(s);
    });
    return xlsxLoadPromise;
}
// 页面空闲时后台预加载，用户点击导入/导出时通常已就绪
if ('requestIdleCallback' in window) {
    requestIdleCallback(function() { loadXLSX().catch(function() {}); });
} else {
    setTimeout(function() { loadXLSX().catch(function() {}); }, 1500);
}

// ====== 导出 Excel ======
function exportExcel() {
    loadXLSX().then(() => apiFetch('/' + state.store + '/export').then(r => r.json())).then(data => {
        if (!Array.isArray(data) || data.length === 0) {
            showToast('没有数据可导出', 'warning');
            return;
        }
        // 按编码分组，同一编码的多个条码用逗号连接；跳过误导入的表头行
        const headerKeywords = ['商品编码', '商品名称', '商品条码'];
        const grouped = {};
        const order = [];
        data.forEach(item => {
            if (headerKeywords.includes(String(item.code).trim()) ||
                headerKeywords.includes(String(item.name).trim()) ||
                headerKeywords.includes(String(item.barcode).trim())) {
                return;
            }
            const key = item.code;
            if (!grouped[key]) {
                grouped[key] = { code: item.code, name: item.name, deptName: item.deptName || '', barcodes: [] };
                order.push(key);
            }
            // 部门：同编码下取首个非空值
            if (!grouped[key].deptName && item.deptName) grouped[key].deptName = item.deptName;
            if (item.barcode) grouped[key].barcodes.push(item.barcode);
        });

        const headers = ['商品编码', '商品名称', '商品条码', '部门'];
        const rows = order.map(key => [
            grouped[key].code,
            grouped[key].name,
            grouped[key].barcodes.join(','),
            grouped[key].deptName
        ]);

        const ws = XLSX.utils.aoa_to_sheet([headers].concat(rows));
        ws['!cols'] = [{ wch: 15 }, { wch: 40 }, { wch: 30 }, { wch: 16 }];

        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'data');

        const ts = formatTimestamp(new Date());
        XLSX.writeFile(wb, state.store + '-' + ts + '.xlsx');
        showToast('导出成功（共 ' + rows.length + ' 条商品）', 'success');
    }).catch(err => {
        showToast('导出失败: ' + err.message, 'error');
    });
}

// ====== 导入解析 ======
function getImportMode() {
    const checked = document.querySelector('input[name="importMode"]:checked');
    return checked ? checked.value : 'incremental';
}

function parseFile(file) {
    return loadXLSX().then(() => new Promise((resolve, reject) => {
        const name = file.name.toLowerCase();
        const reader = new FileReader();
        reader.onload = function(e) {
            try {
                if (name.endsWith('.json')) {
                    const text = e.target.result;
                    const data = JSON.parse(text);
                    resolve(normalizeImportArray(data));
                } else if (name.endsWith('.xlsx') || name.endsWith('.xls') || name.endsWith('.csv')) {
                    const data = new Uint8Array(e.target.result);
                    const wb = XLSX.read(data, { type: 'array' });
                    resolve(parseWorkbook(wb));
                } else {
                    // 尝试当文本解析
                    const text = e.target.result;
                    resolve(parseText(text));
                }
            } catch (err) {
                reject(new Error('文件解析失败: ' + err.message));
            }
        };
        reader.onerror = () => reject(new Error('文件读取失败'));
        if (name.endsWith('.json') || name.endsWith('.csv')) {
            reader.readAsText(file);
        } else {
            reader.readAsArrayBuffer(file);
        }
    }));
}

function parseText(text) {
    text = text.trim();
    // 先尝试 JSON
    if (text.startsWith('[') || text.startsWith('{')) {
        try {
            const data = JSON.parse(text);
            return normalizeImportArray(data);
        } catch (e) {
            // 不是 JSON，当 CSV 处理
        }
    }
    // 当 CSV 处理：用 XLSX.read 解析
    const wb = XLSX.read(text, { type: 'string' });
    return parseWorkbook(wb);
}

function parseWorkbook(wb) {
    let sheet = wb.Sheets['data'] || wb.Sheets[wb.SheetNames[0]];
    if (!sheet) return { valid: [], invalid: 0 };
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
    return rowsToItems(rows);
}

// 按表头名识别各字段所在列（中英文、忽略大小写与空格）；识别不到返回 -1
function resolveColumnIndexes(headerRow) {
    const cols = { code: -1, name: -1, barcode: -1, deptName: -1 };
    (headerRow || []).forEach((raw, i) => {
        const h = String(raw == null ? '' : raw).trim().toLowerCase().replace(/\s+/g, '');
        if (!h) return;
        // 部门优先判定，避免「部门名称」被当成商品名称
        if (cols.deptName < 0 && (h.includes('部门') || h.includes('dept'))) { cols.deptName = i; return; }
        if (cols.name < 0 && (h.includes('名称') || h.includes('品名') || h === 'name')) { cols.name = i; return; }
        if (cols.code < 0 && (h.includes('编码') || h === 'code')) { cols.code = i; return; }
        if (cols.barcode < 0 && (h.includes('条码') || h.includes('barcode'))) { cols.barcode = i; return; }
    });
    return cols;
}

function rowsToItems(rows) {
    if (!rows || rows.length === 0) return { valid: [], invalid: 0 };
    let startIdx = 0;
    // 列序默认为 A=编码 B=名称 C=条码 D=部门（无表头或表头未识别时使用）
    const idx = { code: 0, name: 1, barcode: 2, deptName: 3 };
    // 检测表头：首行含 code/name/barcode/编码/名称/条码/部门 字样则跳过，并按表头名重新定位各列
    const firstRow = rows[0].map(c => String(c).toLowerCase());
    const headerKeywords = ['code', 'name', 'barcode', '编码', '名称', '条码', '部门'];
    if (firstRow.some(c => headerKeywords.some(k => c.includes(k)))) {
        startIdx = 1;
        const resolved = resolveColumnIndexes(rows[0]);
        Object.keys(idx).forEach(k => { if (resolved[k] >= 0) idx[k] = resolved[k]; });
    }
    const valid = [];
    let invalid = 0;
    for (let i = startIdx; i < rows.length; i++) {
        const row = rows[i];
        const code = String(row[idx.code] || '').trim();
        const name = String(row[idx.name] || '').trim();
        const barcodeCell = String(row[idx.barcode] || '').trim();
        const deptName = String(row[idx.deptName] || '').trim();   // 部门列可选
        if (!code || !name || !barcodeCell) {
            if (code || name || barcodeCell) invalid++;
            continue;
        }
        // 条码列可能逗号分隔多个 barcode
        const barcodes = barcodeCell.split(',').map(s => s.trim()).filter(Boolean);
        barcodes.forEach(bc => {
            valid.push({ barcode: bc, code, name, deptName });
        });
    }
    return { valid, invalid };
}

function normalizeImportArray(arr) {
    if (!Array.isArray(arr)) {
        return { valid: [], invalid: 0 };
    }
    const valid = [];
    let invalid = 0;
    arr.forEach(item => {
        if (item && item.barcode && item.code && item.name &&
            String(item.barcode).trim() && String(item.code).trim() && String(item.name).trim()) {
            valid.push({
                barcode: String(item.barcode).trim(),
                code: String(item.code).trim(),
                name: String(item.name).trim(),
                deptName: String(item.deptName == null ? '' : item.deptName).trim()
            });
        } else {
            invalid++;
        }
    });
    return { valid, invalid };
}

// 预览行：有部门时追加「 / 部门」
function formatPreviewItem(item) {
    let text = escapeHtml(item.barcode) + ' / ' + escapeHtml(item.code) + ' / ' + escapeHtml(item.name);
    if (item.deptName) text += ' / ' + escapeHtml(item.deptName);
    return text;
}

async function previewImport() {
    const file = dom.fileInput.files[0];
    const pasteText = dom.pasteInput.value.trim();
    let result = null;

    try {
        if (file) {
            result = await parseFile(file);
        } else if (pasteText) {
            await loadXLSX();
            result = parseText(pasteText);
        } else {
            showToast('请选择文件或粘贴文本', 'warning');
            return;
        }
    } catch (err) {
        showToast(err.message, 'error');
        return;
    }

    state.parsedImportData = result;
    const mode = getImportMode();
    const validCount = result.valid.length;
    const invalidCount = result.invalid;

    // 估算 JSON 请求体大小，超过 40MB 提示用户（后端限制 50MB）
    const approxSize = validCount > 0
        ? JSON.stringify({ data: result.valid.slice(0, 10), mode: 'incremental' }).length * (validCount / 10)
        : 0;
    const sizeMB = (approxSize / 1024 / 1024).toFixed(1);
    const tooLarge = approxSize > 40 * 1024 * 1024;

    let html = '<div class="preview-line">解析结果：<span class="preview-highlight">' + validCount + '</span> 条有效数据';
    if (invalidCount > 0) {
        html += '，<span class="preview-warn">' + invalidCount + ' 条无效已跳过</span>';
    }
    html += '（约 ' + sizeMB + ' MB）</div>';

    if (mode === 'incremental') {
        html += '<div class="preview-line">模式：增量更新（按条码合并，已存在则更新，不存在则新增）</div>';
    } else {
        html += '<div class="preview-line">模式：全量替换（<span class="preview-warn">将清空现有数据并替换为导入数据</span>）</div>';
    }

    // 黑名单命中统计（仅增量合并生效；全量替换忽略黑名单）
    if (mode === 'full') {
        if (state.blacklist.length > 0) {
            html += '<div class="preview-line">黑名单：全量替换将<span class="preview-warn">忽略黑名单</span>，完全以导入数据覆盖</div>';
        }
    } else {
        const blMatcher = getBlacklistMatcher();
        const blHits = result.valid.filter(item => isBlacklistHit(item, blMatcher));
        if (blHits.length > 0) {
            const sample = blHits.slice(0, 3).map(i => i.barcode + '/' + i.code + '/' + i.name).join('，');
            html += '<div class="preview-line">命中黑名单：<span class="preview-warn">' + blHits.length + '</span> 条导入时将跳过（不新增、不修改）' +
                (blHits.length > 3 ? '，如：' : '：') + escapeHtml(sample) + (blHits.length > 3 ? '…' : '') + '</div>';
        } else if (state.blacklist.length > 0) {
            html += '<div class="preview-line">黑名单：本次数据无命中（共 ' + state.blacklist.length + ' 条黑名单规则生效中）</div>';
        }
    }

    if (tooLarge) {
        html += '<div class="preview-error">数据量过大（约 ' + sizeMB + ' MB），超过后端 50MB 限制，请分批导入</div>';
        dom.importBtn.disabled = true;
    } else if (validCount > 0) {
        html += '<div class="preview-line">前3条预览：</div>';
        result.valid.slice(0, 3).forEach(item => {
            html += '<div class="preview-line">  ' + formatPreviewItem(item) + '</div>';
        });
        dom.importBtn.disabled = false;
    } else {
        html += '<div class="preview-error">没有有效数据，无法导入</div>';
        dom.importBtn.disabled = true;
    }

    dom.importPreview.innerHTML = html;
    dom.importPreview.style.display = 'block';
}

function doImport() {
    if (!state.parsedImportData || state.parsedImportData.valid.length === 0) {
        showToast('没有可导入的数据', 'warning');
        return;
    }
    const mode = getImportMode();
    const count = state.parsedImportData.valid.length;

    let confirmMsg = '';
    if (mode === 'full') {
        confirmMsg = '全量替换将清空当前所有数据（忽略黑名单）并替换为 ' + count + ' 条新数据，确定继续吗？';
    } else {
        confirmMsg = '将导入 ' + count + ' 条数据（增量合并），确定继续吗？';
    }
    if (!confirm(confirmMsg)) return;

    dom.importBtn.disabled = true;
    dom.importBtn.textContent = '导入中...';

    apiFetch('/' + state.store + '/import', {
        method: 'POST',
        body: { data: state.parsedImportData.valid, mode },
        auth: true
    }).then(r => {
        if (!r.ok) {
            return r.json().then(err => { throw err; });
        }
        return r.json();
    }).then(data => {
        if (data.success) {
            let msg = '';
            const bl = data.blacklisted || 0;
            const blText = bl ? '，黑名单保护 ' + bl + ' 条' : '';
            if (mode === 'full') {
                msg = '全量替换完成：共 ' + data.count + ' 条，跳过 ' + data.skipped + ' 条无效' +
                    (state.blacklist.length ? '（已忽略黑名单）' : '');
            } else {
                const diff = data.total - data.previousCount;
                const diffStr = (diff >= 0 ? '+' : '') + diff;
                msg = '增量导入完成：新增 ' + data.added + ' 条，更新 ' + data.updated + ' 条，跳过 ' + data.skipped + ' 条无效' + blText + '（总数 ' + data.total + '，' + diffStr + '）';
            }
            showToast(msg, data.snapshotWarning ? 'warning' : 'success');
            if (data.snapshotWarning) {
                setTimeout(() => showToast('快照保存失败: ' + data.snapshotWarning, 'warning'), 2600);
            }
            // 重置导入区
            dom.fileInput.value = '';
            dom.pasteInput.value = '';
            dom.importPreview.style.display = 'none';
            dom.importBtn.textContent = '确认导入';
            dom.importBtn.disabled = true;
            state.parsedImportData = null;
            state.page = 1;
            loadList();
        } else {
            throw data;
        }
    }).catch(err => {
        dom.importBtn.disabled = false;
        dom.importBtn.textContent = '确认导入';
        showToast('导入失败: ' + (err.message || '未知错误'), 'error');
    });
}

// ====== 导入黑名单 ======
// 条码/编码精确匹配；含非数字字符的规则视为名称，名称模糊（包含）匹配（忽略空格与零宽字符）
function normalizeNameText(s) {
    return String(s || '').trim().toLowerCase().replace(/[\s\u200b-\u200f\u2060\ufeff]+/g, '');
}

function getBlacklistMatcher() {
    const exact = new Set();
    const names = [];
    state.blacklist.forEach(e => {
        const k = String(e.key).trim();
        if (!k) return;
        exact.add(k);
        if (/\D/.test(k)) {
            const nk = normalizeNameText(k);
            if (nk) names.push(nk);
        }
    });
    return { exact: exact, names: names };
}

function isBlacklistHit(item, matcher) {
    const b = String(item.barcode || '').trim();
    const c = String(item.code || '').trim();
    if ((b && matcher.exact.has(b)) || (c && matcher.exact.has(c))) return true;
    const n = normalizeNameText(item.name);
    return !!n && matcher.names.some(k => n.includes(k));
}

function loadBlacklist() {
    apiFetch('/' + state.store + '/blacklist', { auth: true })
        .then(r => r.json())
        .then(data => {
            if (data.success) {
                state.blacklist = data.data || [];
                renderBlacklist();
            }
        })
        .catch(() => {
            if (dom.blacklistBody) {
                dom.blacklistBody.innerHTML = '<tr><td colspan="4" class="empty-tip">黑名单加载失败</td></tr>';
            }
        });
}

function renderBlacklist() {
    const total = state.blacklist.length;
    const maxPage = Math.max(1, Math.ceil(total / state.blPageSize));
    if (state.blPage > maxPage) state.blPage = maxPage;
    if (state.blPage < 1) state.blPage = 1;

    if (dom.blacklistCount) {
        dom.blacklistCount.textContent = total ? '（共 ' + total + ' 条）' : '';
    }

    if (dom.blacklistBody) {
        if (!total) {
            dom.blacklistBody.innerHTML = '<tr><td colspan="4" class="empty-tip">黑名单为空，导入时将正常更新所有商品</td></tr>';
        } else {
            const start = (state.blPage - 1) * state.blPageSize;
            const pageItems = state.blacklist.slice(start, start + state.blPageSize);
            let html = '';
            pageItems.forEach(item => {
                const key = escapeHtml(item.key);
                const note = escapeHtml(item.note || '');
                const addedAt = escapeHtml(item.addedAt || '-');
                html += '<tr>' +
                    '<td class="col-barcode">' + key + '</td>' +
                    '<td>' + (note || '<span style="color:#bbb">-</span>') + '</td>' +
                    '<td>' + addedAt + '</td>' +
                    '<td class="col-actions"><button class="btn-warning btn-sm bl-remove-btn" data-key="' + key + '">移除</button></td>' +
                    '</tr>';
            });
            dom.blacklistBody.innerHTML = html;

            dom.blacklistBody.querySelectorAll('.bl-remove-btn').forEach(btn => {
                btn.addEventListener('click', function() {
                    removeBlacklist(this.getAttribute('data-key'));
                });
            });
        }
    }

    if (dom.blPageInfo) dom.blPageInfo.textContent = state.blPage + '/' + maxPage;
    if (dom.blPrevBtn) dom.blPrevBtn.disabled = state.blPage <= 1;
    if (dom.blNextBtn) dom.blNextBtn.disabled = state.blPage >= maxPage;
}

function addBlacklist() {
    const raw = (dom.blacklistInput.value || '').trim();
    if (!raw) {
        showToast('请输入要拉黑的条码、编码或名称', 'warning');
        return;
    }
    const keys = raw.split(/[\r\n,，;；]+/).map(s => s.trim()).filter(Boolean);
    if (!keys.length) {
        showToast('请输入有效的条码、编码或名称', 'warning');
        return;
    }
    const note = (dom.blacklistNote.value || '').trim();
    dom.blacklistAddBtn.disabled = true;

    apiFetch('/' + state.store + '/blacklist', {
        method: 'POST',
        body: { keys: keys, note: note },
        auth: true
    }).then(r => r.json()).then(data => {
        dom.blacklistAddBtn.disabled = false;
        if (data.success) {
            let msg = '已加入 ' + data.added + ' 条';
            if (data.duplicates && data.duplicates.length) {
                msg += '，重复跳过 ' + data.duplicates.length + ' 条';
            }
            showToast(msg, 'success');
            dom.blacklistInput.value = '';
            dom.blacklistNote.value = '';
            state.blacklist = data.data || [];
            state.blPage = 1;
            renderBlacklist();
        } else {
            showToast(data.message || '添加失败', 'error');
        }
    }).catch(err => {
        dom.blacklistAddBtn.disabled = false;
        showToast('添加失败: ' + (err.message || '未知错误'), 'error');
    });
}

function removeBlacklist(key) {
    if (!confirm('确定将「' + key + '」移出黑名单吗？\n移出后导入数据将正常新增/修改该商品。')) return;

    apiFetch('/' + state.store + '/blacklist/' + encodeURIComponent(key), {
        method: 'DELETE',
        auth: true
    }).then(r => r.json()).then(data => {
        if (data.success) {
            showToast('已移出黑名单', 'success');
            state.blacklist = data.data || [];
            renderBlacklist();
        } else {
            showToast(data.message || '移除失败', 'error');
        }
    }).catch(err => {
        showToast('移除失败: ' + (err.message || '未知错误'), 'error');
    });
}

// 商品列表中的快速拉黑（按编码，保护该商品全部条码）
function quickAddBlacklist(code) {
    if (!confirm('确定将编码「' + code + '」加入导入黑名单吗？\n加入后该商品（含其全部条码）在导入时不会被新增或修改。')) return;

    apiFetch('/' + state.store + '/blacklist', {
        method: 'POST',
        body: { keys: [code], note: '商品列表快速拉黑' },
        auth: true
    }).then(r => r.json()).then(data => {
        if (data.success) {
            showToast('编码 ' + code + ' 已加入黑名单', 'success');
            state.blacklist = data.data || [];
            renderBlacklist();
        } else {
            showToast(data.message || '添加失败', 'error');
        }
    }).catch(err => {
        showToast('添加失败: ' + (err.message || '未知错误'), 'error');
    });
}

// ====== UMS 补录记录 ======
// ISO 时间 → 本地 'YYYY/M/D HH:mm:ss'
function formatIsoTime(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return iso || '';
    const p = n => (n < 10 ? '0' + n : '' + n);
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
        p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

// UMS 补录仅适用于普通商品（products）数据集：散称商品（products-s）时隐藏该区块
function applyUmsVisibility() {
    if (!dom.umsSection) return;
    const isProducts = state.store === 'products';
    dom.umsSection.style.display = isProducts ? '' : 'none';
    if (isProducts && state.token) loadUmsRecords();
}

function loadUmsRecords() {
    if (!dom.umsBody) return;
    dom.umsBody.innerHTML = '<tr><td colspan="7" class="empty-tip">加载中...</td></tr>';
    const query = '?page=' + state.umsPage + '&pageSize=' + state.umsPageSize +
        '&keyword=' + encodeURIComponent(state.umsKeyword);
    apiFetch('/products/ums-records' + query, { auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            state.umsTotal = data.total || 0;
            renderUmsRecords(data.data || [], data.totalPages || 1);
        })
        .catch(err => {
            dom.umsBody.innerHTML = '<tr><td colspan="7" class="empty-tip">加载失败</td></tr>';
            showToast('加载 UMS 补录记录失败: ' + (err.message || '未知错误'), 'error');
        });
}

function renderUmsRecords(list, totalPages) {
    const maxPage = Math.max(1, totalPages);
    if (state.umsPage > maxPage) state.umsPage = maxPage;
    if (dom.umsPageInfo) dom.umsPageInfo.textContent = state.umsPage + '/' + maxPage + ' (共' + state.umsTotal + '条)';
    if (dom.umsPrevBtn) dom.umsPrevBtn.disabled = state.umsPage <= 1;
    if (dom.umsNextBtn) dom.umsNextBtn.disabled = state.umsPage >= maxPage;

    if (!list.length) {
        dom.umsBody.innerHTML = '<tr><td colspan="7" class="empty-tip">' +
            (state.umsKeyword ? '没有匹配的补录记录' : '暂无补录记录') + '</td></tr>';
        return;
    }
    dom.umsBody.innerHTML = list.map(r => {
        const ok = r.status === 'success';
        const badge = ok
            ? '<span class="ums-tag ums-tag-ok">成功</span>'
            : '<span class="ums-tag ums-tag-fail">失败</span>';
        // 成功显示商品名称，失败显示失败原因
        const tail = ok ? escapeHtml(r.name || '') : escapeHtml(r.message || '');
        return '<tr>' +
            '<td>' + escapeHtml(formatIsoTime(r.time)) + '</td>' +
            '<td>' + escapeHtml(r.input || '') + '</td>' +
            '<td>' + badge + '</td>' +
            '<td>' + escapeHtml(r.barcode || '-') + '</td>' +
            '<td>' + escapeHtml(r.code || '-') + '</td>' +
            '<td>' + (tail || '-') + '</td>' +
            '<td>' + escapeHtml(r.ip || '-') + '</td>' +
            '</tr>';
    }).join('');
}

// ====== 扫码失败反馈 ======
function formatTs(ms) {
    const d = new Date(Number(ms) || 0);
    if (isNaN(d.getTime())) return '-';
    const p = n => (n < 10 ? '0' + n : '' + n);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

function loadBarcodeFeedback() {
    if (!dom.fbBody) return;
    if (!state.token) return;
    dom.fbBody.innerHTML = '<tr><td colspan="8" class="empty-tip">加载中...</td></tr>';
    const q = '?page=' + state.fbPage + '&pageSize=' + state.fbPageSize +
        '&status=' + encodeURIComponent(state.fbStatus) +
        '&keyword=' + encodeURIComponent(state.fbKeyword);
    apiFetch('/barcode-feedback' + q, { auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            state.fbTotal = data.total || 0;
            renderBarcodeFeedback(data.items || [], data.pages || 1, data.counts || {});
        })
        .catch(err => {
            dom.fbBody.innerHTML = '<tr><td colspan="8" class="empty-tip">加载失败</td></tr>';
            showToast('加载扫码失败反馈失败：' + (err.message || '未知错误'), 'error');
        });
}

function renderBarcodeFeedback(list, pages, counts) {
    state.fbList = list;
    const maxPage = Math.max(1, pages);
    if (state.fbPage > maxPage) state.fbPage = maxPage;
    if (dom.fbPageInfo) dom.fbPageInfo.textContent = state.fbPage + '/' + maxPage + '（共 ' + state.fbTotal + ' 条）';
    if (dom.fbPrevBtn) dom.fbPrevBtn.disabled = state.fbPage <= 1;
    if (dom.fbNextBtn) dom.fbNextBtn.disabled = state.fbPage >= maxPage;
    if (dom.fbCounts) {
        dom.fbCounts.textContent = '待处理 ' + (counts.new || 0) + ' · 已修复 ' + (counts.fixed || 0) +
            ' · 已忽略 ' + (counts.ignored || 0) + ' · 全部 ' + (counts.all || 0);
    }
    if (!list.length) {
        dom.fbBody.innerHTML = '<tr><td colspan="8" class="empty-tip">暂无扫码失败反馈</td></tr>';
        return;
    }
    dom.fbBody.innerHTML = list.map(r => {
        const st = r.status === 'fixed' ? '<span class="ums-tag ums-tag-ok">已修复</span>'
            : (r.status === 'ignored' ? '<span class="ums-tag">已忽略</span>' : '<span class="ums-tag ums-tag-fail">待处理</span>');
        const reasonLabel = r.reason === 'task' ? '过不了任务' : (r.reason === 'other' ? '其他' : '');
        const ops = '<button class="btn-primary btn-sm" data-fb-act="edit" data-fb-id="' + r.id + '">编辑商品</button>' +
            '<button class="btn-danger btn-sm" data-fb-act="delete" data-fb-id="' + r.id + '">删除</button>' +
            '<button class="btn-primary btn-sm" data-fb-act="refetch" data-fb-id="' + r.id + '">UMS 重取</button>' +
            (r.status === 'new'
                ? '<button class="btn-sm" data-fb-act="fixed" data-fb-id="' + r.id + '">已修复</button>' +
                  '<button class="btn-sm" data-fb-act="ignored" data-fb-id="' + r.id + '">忽略</button>'
                : '<button class="btn-sm" data-fb-act="reopen" data-fb-id="' + r.id + '">重新处理</button>');
        return '<tr data-fb-id="' + r.id + '">' +
            '<td>' + escapeHtml(formatTs(r.created_at)) + (Number(r.dup_count) > 1 ? ' <span class="ums-tag" title="重复提交合并次数">×' + r.dup_count + '</span>' : '') + '</td>' +
            '<td>' + escapeHtml(r.input || '-') + '</td>' +
            '<td class="fb-col-barcode">' + escapeHtml(r.barcode || '-') + '</td>' +
            '<td class="fb-col-code">' + escapeHtml(r.product_code || '-') + '</td>' +
            '<td class="fb-col-name">' + escapeHtml(r.product_name || '-') +
                (r.dept_name ? '<div class="hint fb-col-dept">' + escapeHtml(r.dept_name) + '</div>' : '<div class="hint fb-col-dept"></div>') + '</td>' +
            '<td>' + (reasonLabel ? '<span class="ums-tag">' + reasonLabel + '</span> ' : '') + escapeHtml(r.note || '-') +
                (r.resolution ? '<div class="hint">' + escapeHtml(r.resolution) + '</div>' : '') + '</td>' +
            '<td>' + st + '</td>' +
            '<td class="device-auth-actions fb-col-ops">' + ops + '</td>' +
            '</tr>';
    }).join('');
}

// 反馈操作的自建确认弹窗（替代浏览器 confirm，样式与站点统一）
function fbConfirmModal(message, okText, onOk) {
    const old = document.getElementById('fbConfirmModal');
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = 'fbConfirmModal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
        '<div class="modal" style="max-width:360px">' +
            '<h3>确认操作</h3>' +
            '<div class="modal-body" style="font-size:14px;color:#555;line-height:1.7">' + escapeHtml(message) + '</div>' +
            '<div class="modal-footer">' +
                '<button class="btn-modal btn-cancel" id="fbConfirmCancel">取消</button>' +
                '<button class="btn-modal btn-confirm" id="fbConfirmOk">' + escapeHtml(okText || '确定') + '</button>' +
            '</div>' +
        '</div>';
    const close = function () { overlay.remove(); };
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    overlay.querySelector('#fbConfirmCancel').addEventListener('click', close);
    overlay.querySelector('#fbConfirmOk').addEventListener('click', function () {
        close();
        onOk();
    });
    document.body.appendChild(overlay);
}

function onFeedbackAction(act, id) {
    if (!id) return;
    if (act === 'edit') return startFeedbackProductEdit(id);
    if (act === 'delete') {
        fbConfirmModal('删除这条反馈？此操作不可恢复。', '删除', function () {
            apiFetch('/barcode-feedback/' + id, { method: 'DELETE', auth: true })
                .then(r => r.json())
                .then(d => {
                    if (!d || !d.success) throw new Error((d && d.message) || '删除失败');
                    showToast('已删除', 'success');
                    loadBarcodeFeedback();
                })
                .catch(e => showToast('删除失败：' + ((e && e.message) || '未知错误'), 'error'));
        });
        return;
    }
    const label = act === 'refetch' ? '从 UMS 重新获取' : act === 'fixed' ? '标记已修复' : (act === 'ignored' ? '忽略该反馈' : '重新处理');
    const doAction = function () {
        showToast(label + '…');
        apiFetch('/barcode-feedback/' + id, { method: 'POST', auth: true, body: { action: act } })
            .then(r => r.json())
            .then(d => {
                if (!d.success) throw d;
                showToast(label + '成功', 'success');
                loadBarcodeFeedback();
            })
            .catch(e => showToast(label + '失败：' + ((e && e.message) || '未知错误'), 'error'));
    };
    if (act === 'refetch') { doAction(); return; }
    fbConfirmModal(label + '？', label, doAction);
}

// 编辑商品：直接改商品库（products / products-s）里的这条商品，样式与商品列表的内联编辑一致
function startFeedbackProductEdit(id) {
    const rec = (state.fbList || []).find(x => x.id === id);
    if (!rec) return;
    const keys = [rec.barcode, rec.product_code, rec.input].filter(Boolean);
    const stores = ['products', 'products-s'];

    const tryNext = function (si, ki) {
        if (si >= stores.length) {
            showToast('商品库里没有该商品，请先「UMS 重取」或到商品列表补录后再编辑', 'error');
            return;
        }
        if (ki >= keys.length) { tryNext(si + 1, 0); return; }
        apiFetch('/' + stores[si] + '/query?input=' + encodeURIComponent(keys[ki]))
            .then(r => r.json())
            .then(d => {
                if (d && d.found && d.product) {
                    openFeedbackInlineEdit(rec, stores[si], d.product);
                } else {
                    tryNext(si, ki + 1);
                }
            })
            .catch(() => tryNext(si, ki + 1));
    };
    tryNext(0, 0);
}

// 弹出「编辑商品」窗口：字段与商品列表一致，保存直接写商品库
function openFeedbackInlineEdit(rec, store, product) {
    const old = document.getElementById('fbProductModal');
    if (old) old.remove();

    const barcode = String(product.barcode || rec.barcode || '');
    const code = String(product.code || rec.product_code || '');
    const name = String(product.name || rec.product_name || '');
    const dept = String(product.deptName || rec.dept_name || '');

    const overlay = document.createElement('div');
    overlay.id = 'fbProductModal';
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
        '<div class="modal" style="max-width:480px">' +
            '<h3>编辑商品</h3>' +
            '<div class="modal-body">' +
                '<div class="info-row"><label>条码:</label><input type="text" id="fbPdBarcode" maxlength="30" value="' + escapeHtml(barcode) + '"></div>' +
                '<div class="info-row"><label>编码:</label><input type="text" id="fbPdCode" maxlength="50" value="' + escapeHtml(code) + '"></div>' +
                '<div class="info-row"><label>名称:</label><input type="text" id="fbPdName" maxlength="100" value="' + escapeHtml(name) + '"></div>' +
                '<div class="info-row"><label>部门:</label><input type="text" id="fbPdDept" maxlength="50" value="' + escapeHtml(dept) + '"></div>' +
                '<div class="hint" style="margin-top:8px">保存后直接写入商品库（' + escapeHtml(store === 'products-s' ? 'products-s 散称' : 'products') + '），反馈记录不变。</div>' +
            '</div>' +
            '<div class="modal-footer">' +
                '<button class="btn-modal btn-cancel" id="fbPdCancel">取消</button>' +
                '<button class="btn-modal btn-confirm" id="fbPdSave">保存</button>' +
                '<button class="btn-modal btn-confirm" id="fbPdSaveFix">保存并标记为已修复</button>' +
            '</div>' +
        '</div>';

    function close() { overlay.remove(); }
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    document.body.appendChild(overlay);
    overlay.querySelector('#fbPdCancel').addEventListener('click', close);

    const nameInput = overlay.querySelector('#fbPdName');
    if (nameInput) nameInput.focus();

    const doSave = function (btn, markFixed) {
        const body = {
            barcode: overlay.querySelector('#fbPdBarcode').value.trim(),
            code: overlay.querySelector('#fbPdCode').value.trim(),
            name: overlay.querySelector('#fbPdName').value.trim(),
            deptName: overlay.querySelector('#fbPdDept').value.trim()
        };
        if (!body.barcode || !body.code || !body.name) {
            showToast('条码 / 编码 / 名称不能为空', 'error');
            return;
        }
        btn.disabled = true;
        apiFetch('/' + store + '/' + encodeURIComponent(barcode), { method: 'PUT', auth: true, body: body })
            .then(r => r.json())
            .then(d => {
                if (!d || !d.success) throw new Error((d && (d.message || d.reason)) || '保存失败');
                if (!markFixed) return null;
                return apiFetch('/barcode-feedback/' + rec.id, { method: 'POST', auth: true, body: { action: 'fixed' } })
                    .then(r2 => r2.json())
                    .then(d2 => {
                        if (!d2 || !d2.success) throw new Error((d2 && d2.message) || '标记已修复失败');
                    });
            })
            .then(() => {
                showToast(markFixed ? '商品已更新，并标记为已修复' : '商品已更新', 'success');
                close();
                loadBarcodeFeedback();
                if (store === state.store) loadList();
            })
            .catch(e => {
                btn.disabled = false;
                showToast('保存失败：' + ((e && e.message) || '未知错误'), 'error');
            });
    };
    overlay.querySelector('#fbPdSave').addEventListener('click', function () { doSave(this, false); });
    overlay.querySelector('#fbPdSaveFix').addEventListener('click', function () { doSave(this, true); });
}

// ====== 劳动能力修改记录 ======
function loadLabourLogs() {
    if (!dom.labourLogBody) return;
    dom.labourLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载中...</td></tr>';
    const query = '?page=' + state.labourLogPage + '&pageSize=' + state.labourLogPageSize +
        '&keyword=' + encodeURIComponent(state.labourLogKeyword);
    apiFetch('/labour/logs' + query, { auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            state.labourLogTotal = data.total || 0;
            renderLabourLogs(data.data || [], data.totalPages || 1);
        })
        .catch(err => {
            dom.labourLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载失败</td></tr>';
            showToast('加载劳动能力修改记录失败: ' + (err.message || '未知错误'), 'error');
        });
}

function renderLabourLogs(list, totalPages) {
    const maxPage = Math.max(1, totalPages);
    if (state.labourLogPage > maxPage) state.labourLogPage = maxPage;
    if (dom.labourLogPageInfo) dom.labourLogPageInfo.textContent = state.labourLogPage + '/' + maxPage + ' (共' + state.labourLogTotal + '条)';
    if (dom.labourLogPrevBtn) dom.labourLogPrevBtn.disabled = state.labourLogPage <= 1;
    if (dom.labourLogNextBtn) dom.labourLogNextBtn.disabled = state.labourLogPage >= maxPage;

    if (!list.length) {
        dom.labourLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">' +
            (state.labourLogKeyword ? '没有匹配的修改记录' : '暂无修改记录') + '</td></tr>';
        return;
    }
    dom.labourLogBody.innerHTML = list.map(r => {
        const who = (r.personName || r.laborId || '-') +
            (r.personName && r.laborId ? '（' + r.laborId + '）' : '');
        const lines = [];
        if (r.added && r.added.length) lines.push('新增：' + r.added.join('、'));
        if (r.removed && r.removed.length) lines.push('移除：' + r.removed.join('、'));
        if (r.addedSubs && r.addedSubs.length) lines.push('二级新增：' + r.addedSubs.join('、'));
        if (r.removedSubs && r.removedSubs.length) lines.push('二级移除：' + r.removedSubs.join('、'));
        if (r.levelChanges && r.levelChanges.length) lines.push('等级能力：' + r.levelChanges.join('；'));
        const detail = lines.length ? escapeHtml(lines.join('\n')).replace(/\n/g, '<br>') : '能力未变化';
        const countText = (r.beforeCount || r.afterCount) ? ((r.beforeCount || 0) + ' → ' + (r.afterCount || 0)) : '—';
        return '<tr>' +
            '<td>' + escapeHtml(formatIsoTime(r.time)) + '</td>' +
            '<td>' + escapeHtml(who) + '</td>' +
            '<td>' + escapeHtml(r.workNo || '-') + '</td>' +
            '<td>' + countText + '</td>' +
            '<td>' + detail + '</td>' +
            '<td>' + escapeHtml(r.operator || '-') + '</td>' +
            '</tr>';
    }).join('');
}

// ====== 班组状态修改记录 ======
function loadStaffLogs() {
    if (!dom.staffLogBody) return;
    dom.staffLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载中...</td></tr>';
    const query = '?page=' + state.staffLogPage + '&pageSize=' + state.staffLogPageSize +
        '&keyword=' + encodeURIComponent(state.staffLogKeyword);
    apiFetch('/staff/logs' + query, { auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            state.staffLogTotal = data.total || 0;
            renderStaffLogs(data.data || [], data.totalPages || 1);
        })
        .catch(err => {
            dom.staffLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载失败</td></tr>';
            showToast('加载班组状态修改记录失败: ' + (err.message || '未知错误'), 'error');
        });
}

function renderStaffLogs(list, totalPages) {
    const maxPage = Math.max(1, totalPages);
    if (state.staffLogPage > maxPage) state.staffLogPage = maxPage;
    if (dom.staffLogPageInfo) dom.staffLogPageInfo.textContent = state.staffLogPage + '/' + maxPage + ' (共' + state.staffLogTotal + '条)';
    if (dom.staffLogPrevBtn) dom.staffLogPrevBtn.disabled = state.staffLogPage <= 1;
    if (dom.staffLogNextBtn) dom.staffLogNextBtn.disabled = state.staffLogPage >= maxPage;

    if (!list.length) {
        dom.staffLogBody.innerHTML = '<tr><td colspan="6" class="empty-tip">' +
            (state.staffLogKeyword ? '没有匹配的修改记录' : '暂无修改记录') + '</td></tr>';
        return;
    }
    dom.staffLogBody.innerHTML = list.map(r => {
        const fromText = r.fromText || r.fromStatus || '未知';
        const toText = r.toText || r.toStatus || '未知';
        const toRest = r.toStatus === 'not_working' || toText === '小休';
        const toCls = toRest ? 'staff-log-to-rest' : 'staff-log-to-work';
        return '<tr>' +
            '<td>' + escapeHtml(formatIsoTime(r.time)) + '</td>' +
            '<td>' + escapeHtml(r.personName || '-') + '</td>' +
            '<td class="staff-log-uid" title="' + escapeHtml(r.userId || '') + '">' + escapeHtml(r.userId || '-') + '</td>' +
            '<td>' +
                '<span class="staff-log-from">' + escapeHtml(fromText) + '</span>' +
                '<span class="staff-log-arrow"> → </span>' +
                '<span class="staff-log-to ' + toCls + '">' + escapeHtml(toText) + '</span>' +
            '</td>' +
            '<td>' + escapeHtml(r.operator || '-') + '</td>' +
            '<td>' + escapeHtml(r.ip || '-') + '</td>' +
            '</tr>';
    }).join('');
}

// ====== 公告管理（多公告系统） ======
function fmtAnnTime(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const pad = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
           ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

function setAnnStatus(text) {
    if (dom.annStatus) dom.annStatus.textContent = text || '';
}

function renderAnnList() {
    if (!dom.annList) return;
    const list = state.annList || [];
    if (list.length === 0) {
        dom.annList.innerHTML = '<div style="padding:20px 10px;text-align:center;color:#bbb;font-size:13px;">暂无公告，点击右上角「+ 新建」</div>';
        return;
    }
    dom.annList.innerHTML = list.map((a, idx) => {
        const isActive = state.annEditingId && state.annEditingId === a.id;
        const title = a.title ? escapeHtml(a.title) : '<em style="color:#999;">（无标题）</em>';
        const modeTag = a.mode === 'modal'
            ? '<span style="font-size:11px;padding:1px 6px;border-radius:4px;background:#fff1f0;color:#cf1322;margin-right:4px;">弹窗</span>'
            : '<span style="font-size:11px;padding:1px 6px;border-radius:4px;background:#e6f7ff;color:#0050b3;margin-right:4px;">横幅</span>';
        const statusDot = a.enabled
            ? '<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#52c41a;margin-right:5px;"></span>'
            : '<span style="display:inline-block;width:6px;height:6px;border-radius:50%;background:#bfbfbf;margin-right:5px;opacity:.5;"></span>';
        const preview = (a.content || '').slice(0, 24);
        return '<div class="ann-list-item" data-id="' + a.id + '" style="' +
            'padding:10px 10px;border-radius:8px;cursor:pointer;border:1px solid ' +
            (isActive ? '#1890ff;background:#e6f7ff;' : 'transparent;background:#fff;') +
            'transition:all .15s;">' +
            '<div style="display:flex;align-items:center;font-size:13px;font-weight:600;margin-bottom:4px;min-height:18px;">' +
                statusDot + '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + title + '</span>' +
            '</div>' +
            '<div style="margin-bottom:4px;">' + modeTag +
                '<span style="font-size:11px;color:#999;">#' + (idx + 1) + '</span>' +
            '</div>' +
            (preview ? '<div style="font-size:12px;color:#888;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(preview) + '</div>' : '') +
            (a.images && a.images.length ? '<div style="font-size:11px;color:#999;margin-top:2px;">📷 ' + a.images.length + ' 张图片</div>' : '') +
        '</div>';
    }).join('');
    dom.annList.querySelectorAll('.ann-list-item').forEach(el => {
        el.addEventListener('click', function () {
            const id = this.dataset.id;
            selectAnnouncement(id);
        });
        el.addEventListener('mouseenter', function () {
            if (!this.classList.contains('active')) this.style.background = '#f0f7ff';
        });
        el.addEventListener('mouseleave', function () {
            const id = this.dataset.id;
            const isActive = state.annEditingId && state.annEditingId === id;
            this.style.background = isActive ? '#e6f7ff' : '#fff';
        });
    });
}

function showEditPanel() {
    if (dom.annEditEmpty) dom.annEditEmpty.style.display = 'none';
    if (dom.annEditForm) dom.annEditForm.style.display = 'block';
}

function hideEditPanel() {
    if (dom.annEditEmpty) dom.annEditEmpty.style.display = 'block';
    if (dom.annEditForm) dom.annEditForm.style.display = 'none';
    state.annEditingId = null;
    state.annEditingDraft = null;
    state.annImages = [];
    renderAnnImages();
    setAnnStatus('');
}

function draftToForm() {
    const d = state.annEditingDraft;
    if (!d) return;
    if (dom.annEnabled) dom.annEnabled.checked = !!d.enabled;
    if (dom.annMode) dom.annMode.value = d.mode === 'modal' ? 'modal' : 'banner';
    if (dom.annTitle) dom.annTitle.value = d.title || '';
    if (dom.annContent) dom.annContent.value = d.content || '';
    state.annImages = Array.isArray(d.images) ? d.images.slice() : [];
    renderAnnImages();
}

function formToDraft() {
    if (!state.annEditingDraft) state.annEditingDraft = { mode: 'banner', title: '', content: '', images: [] };
    const d = state.annEditingDraft;
    if (dom.annEnabled) d.enabled = dom.annEnabled.checked;
    if (dom.annMode) d.mode = dom.annMode.value === 'modal' ? 'modal' : 'banner';
    if (dom.annTitle) d.title = dom.annTitle.value.trim();
    if (dom.annContent) d.content = dom.annContent.value.trim();
    d.images = (state.annImages || []).slice(0, 6);
    return d;
}

// 手机端（窄屏）选择/新建公告后，把编辑面板滚动到可视区
function scrollAnnEditorIntoView() {
    if (window.innerWidth > 768) return;
    const panel = document.getElementById('annEditPanel');
    if (!panel) return;
    setTimeout(function () {
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
}

function selectAnnouncement(id) {
    const a = (state.annList || []).find(x => x.id === id);
    if (!a) return;
    state.annEditingId = id;
    state.annEditingDraft = {
        id: a.id,
        enabled: a.enabled,
        mode: a.mode,
        title: a.title || '',
        content: a.content || '',
        images: (a.images || []).slice(),
        order: a.order,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt
    };
    showEditPanel();
    draftToForm();
    const idx = (state.annList || []).findIndex(x => x.id === id);
    const total = state.annList.length;
    setAnnStatus(
        '已选择公告 #' + (idx + 1) + '/' + total +
        (a.updatedAt ? '，更新于 ' + fmtAnnTime(a.updatedAt) : '') +
        (a.createdAt ? '，创建于 ' + fmtAnnTime(a.createdAt) : '')
    );
    if (dom.annMoveUpBtn) dom.annMoveUpBtn.disabled = idx <= 0;
    if (dom.annMoveDownBtn) dom.annMoveDownBtn.disabled = idx >= total - 1;
    renderAnnList();
    scrollAnnEditorIntoView();
}

function createAnnouncement() {
    state.annEditingId = null;
    state.annEditingDraft = {
        enabled: true,
        mode: 'banner',
        title: '',
        content: '',
        images: [],
        order: Date.now()
    };
    showEditPanel();
    draftToForm();
    setAnnStatus('新建公告：填写内容后点击「保存公告」');
    renderAnnList();
    scrollAnnEditorIntoView();
}

function resetAnnouncementDraft() {
    if (!state.annEditingDraft) return;
    if (state.annEditingId) {
        selectAnnouncement(state.annEditingId);
        showToast('已重置为公告原始内容', 'info');
    } else {
        createAnnouncement();
        showToast('已清空草稿', 'info');
    }
}

async function loadAnnouncementAdmin() {
    if (dom.annList) dom.annList.innerHTML = '<div style="padding:20px;text-align:center;color:#bbb;">加载中...</div>';
    try {
        const res = await apiFetch('/announcements', { auth: true });
        const data = await res.json();
        if (data.success && Array.isArray(data.data)) {
            state.annList = data.data;
            renderAnnList();
            if (!state.annEditingId) {
                hideEditPanel();
                if (state.annList.length > 0) {
                    // 选中第一条
                    // selectAnnouncement(state.annList[0].id);
                }
            } else {
                const stillExists = state.annList.some(x => x.id === state.annEditingId);
                if (stillExists) selectAnnouncement(state.annEditingId);
                else hideEditPanel();
            }
            const total = state.annList.length;
            const enabled = state.annList.filter(x => x.enabled).length;
            if (!state.annEditingId) {
                setAnnStatus(total ? `共 ${total} 条公告（启用 ${enabled} 条）` : '');
            }
        } else {
            if (dom.annList) dom.annList.innerHTML = '<div style="padding:20px;text-align:center;color:#f5222d;">公告加载失败</div>';
        }
    } catch (e) {
        if (dom.annList) dom.annList.innerHTML = '<div style="padding:20px;text-align:center;color:#f5222d;">公告加载失败</div>';
    }
}

async function saveAnnouncement() {
    formToDraft();
    const d = state.annEditingDraft;
    if (!d) return;
    const content = String(d.content || '').trim();
    const images = (d.images || []).slice(0, 6);
    const hasContent = !!content || images.length > 0;
    if (d.enabled && !hasContent) {
        showToast('启用状态必须填写内容或添加图片', 'warning');
        return;
    }
    if (content.length > 2000) {
        showToast('公告内容过长（最多 2000 字）', 'warning');
        return;
    }
    setAnnStatus('保存中...');
    const body = {
        enabled: !!d.enabled,
        mode: d.mode === 'modal' ? 'modal' : 'banner',
        title: String(d.title || '').trim().slice(0, 40),
        content: content,
        images: images,
        order: typeof d.order === 'number' ? d.order : Date.now()
    };
    try {
        const isUpdate = !!state.annEditingId;
        const path = isUpdate ? '/announcements/' + encodeURIComponent(state.annEditingId) : '/announcements';
        const res = await apiFetch(path, {
            method: isUpdate ? 'PUT' : 'POST',
            auth: true,
            body: body
        });
        const result = await res.json();
        if (result.success) {
            showToast(isUpdate ? '公告已保存' : '公告已创建', 'success');
            await loadAnnouncementAdmin();
            if (result.data && result.data.id) {
                selectAnnouncement(result.data.id);
            }
        } else {
            setAnnStatus('');
            showToast(result.message || '保存失败', 'error');
        }
    } catch (err) {
        setAnnStatus('');
        showToast('保存失败: ' + (err.message || '未知错误'), 'error');
    }
}

async function deleteAnnouncement() {
    if (!state.annEditingId) {
        showToast('请先选择要删除的公告', 'warning');
        return;
    }
    if (!confirm('确认删除这条公告吗？删除后不可恢复。')) return;
    setAnnStatus('删除中...');
    try {
        const res = await apiFetch('/announcements/' + encodeURIComponent(state.annEditingId), {
            method: 'DELETE',
            auth: true
        });
        const result = await res.json();
        if (result.success) {
            showToast('公告已删除', 'success');
            hideEditPanel();
            await loadAnnouncementAdmin();
        } else {
            setAnnStatus('');
            showToast(result.message || '删除失败', 'error');
        }
    } catch (err) {
        setAnnStatus('');
        showToast('删除失败: ' + (err.message || '未知错误'), 'error');
    }
}

async function moveAnnouncement(delta) {
    if (!state.annEditingId) return;
    const list = state.annList || [];
    const idx = list.findIndex(x => x.id === state.annEditingId);
    const target = idx + delta;
    if (target < 0 || target >= list.length) return;
    const orders = {};
    // 先把当前 order 重新整理为连续数字，避免边界值问题
    const normalized = list.slice().map((a, i) => ({ id: a.id, base: i }));
    // 交换
    const tmp = normalized[idx]; normalized[idx] = normalized[target]; normalized[target] = tmp;
    normalized.forEach((n, i) => { orders[n.id] = (i + 1) * 1000; });
    setAnnStatus('更新排序中...');
    try {
        const res = await apiFetch('/announcements/reorder', {
            method: 'POST',
            auth: true,
            body: { orders }
        });
        const result = await res.json();
        if (result.success) {
            showToast(delta < 0 ? '已上移' : '已下移', 'success');
            const savedId = state.annEditingId;
            await loadAnnouncementAdmin();
            if (savedId) selectAnnouncement(savedId);
        } else {
            setAnnStatus('');
            showToast(result.message || '排序更新失败', 'error');
        }
    } catch (err) {
        setAnnStatus('');
        showToast('排序更新失败: ' + (err.message || '未知错误'), 'error');
    }
}

// 渲染公告图片缩略图列表
function renderAnnImages() {
    if (!dom.annImgList) return;
    const imgs = state.annImages || [];
    if (imgs.length === 0) {
        dom.annImgList.innerHTML = '<span class="ann-img-empty">暂无图片（纯文字公告）</span>';
        return;
    }
    dom.annImgList.innerHTML = imgs.map((u, i) =>
        '<div class="ann-img-item">' +
            '<img src="' + escapeHtml(u) + '" alt="公告图片' + (i + 1) + '" title="点击查看大图" data-idx="' + i + '">' +
            '<button type="button" class="ann-img-remove" data-idx="' + i + '" title="移除图片">×</button>' +
        '</div>'
    ).join('');
    dom.annImgList.querySelectorAll('.ann-img-item img').forEach(img => {
        img.addEventListener('click', function() {
            window.open(this.src, '_blank');
        });
    });
    dom.annImgList.querySelectorAll('.ann-img-remove').forEach(btn => {
        btn.addEventListener('click', function() {
            const idx = parseInt(this.dataset.idx, 10);
            state.annImages.splice(idx, 1);
            renderAnnImages();
        });
    });
}

// 本地选择图片 → 转 dataURL → 上传
function uploadAnnImage(file) {
    if (!file) return;
    if (!state.annEditingId && !state.annEditingDraft) {
        showToast('请先新建或选择公告', 'warning');
        return;
    }
    if (state.annImages.length >= 6) {
        showToast('最多添加 6 张图片', 'warning');
        return;
    }
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) {
        showToast('仅支持 png/jpg/gif/webp 图片', 'warning');
        return;
    }
    if (file.size > 5 * 1024 * 1024) {
        showToast('图片不能超过 5MB', 'warning');
        return;
    }
    const reader = new FileReader();
    reader.onload = function() {
        const dataUrl = reader.result;
        setAnnStatus('图片上传中...');
        apiFetch('/announcement/upload', {
            method: 'POST',
            auth: true,
            body: { image: dataUrl }
        }).then(r => r.json()).then(data => {
            if (data.success && data.url) {
                state.annImages.push(data.url);
                renderAnnImages();
                setAnnStatus('图片已上传，保存公告后对用户生效');
                showToast('图片上传成功', 'success');
            } else {
                setAnnStatus('');
                showToast(data.message || '图片上传失败', 'error');
            }
        }).catch(err => {
            setAnnStatus('');
            showToast('图片上传失败: ' + (err.message || '未知错误'), 'error');
        });
    };
    reader.onerror = function() {
        showToast('图片读取失败', 'error');
    };
    reader.readAsDataURL(file);
}

// 通过 URL 添加图片
function addAnnImageUrl() {
    if (!dom.annImgUrl) return;
    if (!state.annEditingId && !state.annEditingDraft) {
        showToast('请先新建或选择公告', 'warning');
        return;
    }
    const url = dom.annImgUrl.value.trim();
    if (!url) return;
    if (state.annImages.length >= 6) {
        showToast('最多添加 6 张图片', 'warning');
        return;
    }
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(url)) {
        showToast('请输入有效的 http/https 图片链接', 'warning');
        return;
    }
    if (state.annImages.indexOf(url) >= 0) {
        showToast('该图片已添加', 'warning');
        return;
    }
    state.annImages.push(url);
    dom.annImgUrl.value = '';
    renderAnnImages();
}

// ====== 工具函数 ======
function formatTimestamp(date) {
    const pad = n => String(n).padStart(2, '0');
    return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate()) + '-' +
           pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
}

function formatFileSize(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
}

// ====== 功能开关 ======
function loadFeatureSettings() {
    if (!dom.featureStockQuery || !dom.featureReplenishQuery) return;
    apiFetch('/features').then(r => r.json()).then(data => {
        if (!data.success) throw data;
        const flags = data.data || {};
        dom.featureStockQuery.checked = flags.stockQuery !== false;
        dom.featureReplenishQuery.checked = flags.replenishQuery !== false;
        if (dom.featureMoveQuery) dom.featureMoveQuery.checked = flags.moveQuery !== false;
        if (dom.featureFlowQuery) dom.featureFlowQuery.checked = flags.flowQuery !== false;
        if (dom.featureBackupQuery) dom.featureBackupQuery.checked = flags.backupQuery !== false;
        if (dom.featureFlowMoveJump) dom.featureFlowMoveJump.checked = flags.flowMoveJump !== false;
        if (dom.featureLabourQuery) dom.featureLabourQuery.checked = flags.labourQuery !== false;
        if (dom.featureStaffQuery) dom.featureStaffQuery.checked = flags.staffQuery !== false;
        if (dom.featureStaffIndicators) dom.featureStaffIndicators.checked = flags.staffIndicators === true;
        if (dom.featureStaffResources) dom.featureStaffResources.checked = flags.staffResources === true;
        if (dom.featureStatus) {
            dom.featureStatus.textContent = '当前：库存查询' + (flags.stockQuery !== false ? '开启' : '关闭') +
                '，补货查询' + (flags.replenishQuery !== false ? '开启' : '关闭') +
                '，移库查询' + (flags.moveQuery !== false ? '开启' : '关闭') +
                '，流水查询' + (flags.flowQuery !== false ? '开启' : '关闭') +
                '，后备任务' + (flags.backupQuery !== false ? '开启' : '关闭') +
                '，同档口移库跳转' + (flags.flowMoveJump !== false ? '开启' : '关闭') +
                '，劳动能力' + (flags.labourQuery !== false ? '开启' : '关闭') +
                '，班组状态' + (flags.staffQuery !== false ? '开启' : '关闭') +
                '（指标接口' + (flags.staffIndicators === true ? '开' : '关') +
                '，资源接口' + (flags.staffResources === true ? '开' : '关') + '）';
        }
    }).catch(() => {
        if (dom.featureStatus) dom.featureStatus.textContent = '开关状态加载失败';
    });
}

// 功能开关变化后通知主页：按钮显示立即跟随（不必刷新页面）
function notifyFeaturesChanged() {
    try {
        if (typeof BroadcastChannel === 'function') {
            const ch = new BroadcastChannel('hep-features');
            ch.postMessage({ type: 'features-updated', at: Date.now() });
            if (ch.close) ch.close();
        }
    } catch (e) { /* 忽略 */ }
    try { localStorage.setItem('hep-features-rev', String(Date.now())); } catch (e) { /* 忽略 */ }
}

function saveFeatureSettings() {
    const body = {
        stockQuery: !!(dom.featureStockQuery && dom.featureStockQuery.checked),
        replenishQuery: !!(dom.featureReplenishQuery && dom.featureReplenishQuery.checked),
        moveQuery: !!(dom.featureMoveQuery && dom.featureMoveQuery.checked),
        flowQuery: !!(dom.featureFlowQuery && dom.featureFlowQuery.checked),
        backupQuery: !!(dom.featureBackupQuery && dom.featureBackupQuery.checked),
        flowMoveJump: !!(dom.featureFlowMoveJump && dom.featureFlowMoveJump.checked),
        labourQuery: !!(dom.featureLabourQuery && dom.featureLabourQuery.checked),
        staffQuery: !!(dom.featureStaffQuery && dom.featureStaffQuery.checked),
        staffIndicators: !!(dom.featureStaffIndicators && dom.featureStaffIndicators.checked),
        staffResources: !!(dom.featureStaffResources && dom.featureStaffResources.checked)
    };
    if (dom.featureSaveBtn) dom.featureSaveBtn.disabled = true;
    apiFetch('/features', { method: 'PUT', body, auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw new Error(data.message || '保存失败');
            loadFeatureSettings();
            notifyFeaturesChanged();
            showToast('功能开关已保存', 'success');
        })
        .catch(err => {
            showToast('保存失败：' + (err.message || '未知错误'), 'error');
        })
        .finally(() => {
            if (dom.featureSaveBtn) dom.featureSaveBtn.disabled = false;
        });
}

// ====== 批次单获取状态（cookie 失效降频 / 关闭） ======
function fmtBatchPollTime(ts) {
    if (!ts) return '—';
    const d = new Date(Number(ts));
    const p2 = n => (n < 10 ? '0' : '') + n;
    return (d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}

function renderBatchPollStatus(data) {
    if (!dom.batchPollStatus) return;
    const disabled = data.disabled === true;
    const envDisabled = data.envDisabled === true;
    if (envDisabled) {
        dom.batchPollStatus.textContent = '获取已关闭（后端 BATCH_POLL_DISABLED=1，需修改环境变量后重启）';
    } else if (disabled) {
        dom.batchPollStatus.textContent = '获取已关闭：cookie 失效超过 1 天，需手动开启';
    } else if (data.inWindow === false) {
        const range = (data.windowStart || data.windowEnd)
            ? '（' + (data.windowStart || '00:00') + ' ~ ' + (data.windowEnd || '23:59') + '）'
            : '';
        dom.batchPollStatus.textContent = '已暂停：当前不在执行时段' + range + '，到点自动恢复';
    } else if (data.authFailAt) {
        dom.batchPollStatus.textContent = 'cookie 失效（' + fmtBatchPollTime(data.authFailAt) +
            ' 起），暂改为每 1 小时重试；超过 1 天将自动关闭获取' +
            (data.lastFetchAt ? '（最近一次成功拉取：' + fmtBatchPollTime(data.lastFetchAt) + '）' : '');
    } else {
        const sec = Math.round((Number(data.intervalMs) || 0) / 1000);
        const extra = [];
        if (data.lastFetchAt) extra.push('最近成功 ' + fmtBatchPollTime(data.lastFetchAt));
        if (data.activeItems) extra.push('在途 ' + data.activeItems + ' 条');
        if (data.windowStart || data.windowEnd) {
            extra.push('时段 ' + (data.windowStart || '00:00') + '~' + (data.windowEnd || '23:59'));
        }
        dom.batchPollStatus.textContent = '获取正常' + (sec ? '，每 ' + sec + ' 秒一次' : '') +
            (data.nextPollAt ? '，下次 ' + fmtBatchPollTime(data.nextPollAt) : '') +
            (extra.length ? '（' + extra.join('，') + '）' : '');
    }
    if (dom.batchPollResumeBtn) {
        // 失效降频时也提供「立即重试」：不必等下一次 1 小时重试
        dom.batchPollResumeBtn.style.display = ((disabled || !!data.authFailAt) && !envDisabled) ? '' : 'none';
    }
}

function loadBatchPollStatus() {
    if (!dom.batchPollStatus) return;
    apiFetch('/batch/poll/status', { auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw data;
            renderBatchPollStatus(data);
        })
        .catch(() => {
            dom.batchPollStatus.textContent = '状态加载失败';
        });
}

function resumeBatchPolling() {
    if (!confirm('确定恢复批次单获取？请确认上游 cookie 已恢复正常。')) return;
    if (dom.batchPollResumeBtn) dom.batchPollResumeBtn.disabled = true;
    apiFetch('/batch/poll/resume', { method: 'POST', auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw new Error(data.message || '恢复失败');
            showToast('已恢复批次单获取', 'success');
            renderBatchPollStatus(data);
        })
        .catch(err => {
            showToast('恢复失败：' + (err.message || '未知错误'), 'error');
        })
        .finally(() => {
            if (dom.batchPollResumeBtn) dom.batchPollResumeBtn.disabled = false;
        });
}

// ====== 授权管理（补货 / 移库 / 流水查询） ======
function loadDeviceAuthList() {
    if (!dom.deviceAuthBody) return;
    dom.deviceAuthBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载中...</td></tr>';
    apiFetch('/device-auth/list', { auth: true }).then(r => r.json()).then(data => {
        if (!data.success) throw data;
        state.deviceAuthRows = Array.isArray(data.data) ? data.data : [];
        renderDeviceAuthTable();
    }).catch(() => {
        dom.deviceAuthBody.innerHTML = '<tr><td colspan="6" class="empty-tip">加载失败</td></tr>';
        if (dom.deviceAuthStatus) dom.deviceAuthStatus.textContent = '加载失败';
    });
}

// 授权码搜索 + 分页渲染
function renderDeviceAuthTable() {
    if (!dom.deviceAuthBody) return;
    const kw = state.deviceAuthKeyword.toLowerCase();
    const rows = state.deviceAuthRows.filter(r => !kw || String(r.code || '').toLowerCase().indexOf(kw) >= 0);
    const size = state.deviceAuthPageSize;
    const maxPage = Math.max(1, Math.ceil(rows.length / size));
    if (state.deviceAuthPage > maxPage) state.deviceAuthPage = maxPage;
    if (state.deviceAuthPage < 1) state.deviceAuthPage = 1;
    const start = (state.deviceAuthPage - 1) * size;
    const pageRows = rows.slice(start, start + size);

    if (!pageRows.length) {
        dom.deviceAuthBody.innerHTML = '<tr><td colspan="6" class="empty-tip">' +
            (state.deviceAuthRows.length ? '没有匹配的授权码' : '暂无授权申请（访客点击「点击授权」后会出现在这里）') +
            '</td></tr>';
    } else {
        dom.deviceAuthBody.innerHTML = pageRows.map(r => {
            const isAuthorized = r.authorized === true;
            const stateHtml = isAuthorized
                ? '<span class="device-auth-state ok">已授权</span>'
                : '<span class="device-auth-state pending">待授权</span>';
            const toggleBtn = isAuthorized
                ? '<button class="btn-danger btn-sm" data-device-action="revoke" data-code="' + escapeHtml(r.code) + '" data-authorized="1">取消授权</button>'
                : '<button class="btn-success btn-sm" data-device-action="authorize" data-code="' + escapeHtml(r.code) + '" data-authorized="0">授权</button>';
            const remarkBtn = '<button class="btn-primary btn-sm" data-device-action="remark" data-code="' + escapeHtml(r.code) + '" data-authorized="' + (isAuthorized ? '1' : '0') + '">保存备注</button>';
            const deleteBtn = '<button class="btn-delete btn-sm" data-device-action="delete" data-code="' + escapeHtml(r.code) + '">删除</button>';
            return '<tr>' +
                '<td><span class="device-auth-code-text">' + escapeHtml(r.code) + '</span></td>' +
                '<td>' + stateHtml + '</td>' +
                '<td><input type="text" class="device-remark-input" value="' + escapeHtml(r.remark || '') + '" placeholder="如：水果部-张三"></td>' +
                '<td>' + escapeHtml(fmtAnnTime(r.createdAt) || '—') + '<br><span class="hint">' + escapeHtml(r.ip || '') + '</span></td>' +
                '<td>' + escapeHtml(fmtAnnTime(r.authorizedAt) || '—') + '</td>' +
                '<td class="device-auth-actions">' + toggleBtn + remarkBtn + deleteBtn + '</td>' +
                '</tr>';
        }).join('');
    }

    const pending = state.deviceAuthRows.filter(r => r.authorized !== true).length;
    if (dom.deviceAuthStatus) {
        let text = '共 ' + state.deviceAuthRows.length + ' 台设备，待授权 ' + pending + ' 台';
        if (kw) text += ' · 匹配 ' + rows.length + ' 条';
        dom.deviceAuthStatus.textContent = text;
    }
    if (dom.deviceAuthPageInfo) {
        dom.deviceAuthPageInfo.textContent = state.deviceAuthPage + '/' + maxPage + ' (共' + rows.length + '条)';
    }
    if (dom.deviceAuthPrevBtn) dom.deviceAuthPrevBtn.disabled = state.deviceAuthPage <= 1;
    if (dom.deviceAuthNextBtn) dom.deviceAuthNextBtn.disabled = state.deviceAuthPage >= maxPage;
}

// 一键删除「未授权且未备注」的设备
function cleanupUnauthorizedDevices() {
    if (!confirm('确定删除所有「未授权」且「没有备注」的设备？\n已授权或有备注的设备不会被删除；删除后这些设备需重新申请授权。')) return;
    if (dom.deviceAuthCleanupBtn) dom.deviceAuthCleanupBtn.disabled = true;
    apiFetch('/device-auth/cleanup', { method: 'POST', auth: true })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw new Error(data.message || '清除失败');
            if (data.deleted) {
                showToast('已删除 ' + data.deleted + ' 台未授权且未备注的设备', 'success');
            } else {
                showToast('没有「未授权且未备注」的设备', 'warning');
            }
            state.deviceAuthPage = 1;
            loadDeviceAuthList();
        })
        .catch(err => {
            showToast('清除失败：' + (err.message || '未知错误'), 'error');
        })
        .finally(() => {
            if (dom.deviceAuthCleanupBtn) dom.deviceAuthCleanupBtn.disabled = false;
        });
}

function deleteDeviceAuth(code) {
    apiFetch('/device-auth/' + encodeURIComponent(code), {
        method: 'DELETE',
        auth: true
    })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw new Error(data.message || '删除失败');
            showToast('已删除授权记录', 'success');
            loadDeviceAuthList();
        })
        .catch(err => {
            showToast('删除失败：' + (err.message || '未知错误'), 'error');
        });
}

function authorizeDevice(code, remark, authorized, action) {
    apiFetch('/device-auth/authorize', {
        method: 'POST',
        body: { code: code, remark: remark, authorized: authorized },
        auth: true
    })
        .then(r => r.json())
        .then(data => {
            if (!data.success) throw new Error(data.message || '操作失败');
            showToast(action === 'remark' ? '备注已保存' : (authorized ? '已授权' : '已取消授权'), 'success');
            loadDeviceAuthList();
        })
        .catch(err => {
            showToast('操作失败：' + (err.message || '未知错误'), 'error');
        });
}

// ====== 快照管理 ======
function loadSnapshots() {
    dom.snapListBody.innerHTML = '<tr><td colspan="4" class="empty-tip">加载中...</td></tr>';
    apiFetch('/' + state.store + '/snapshots', { auth: true }).then(r => r.json()).then(data => {
        if (!data.success) throw data;
        if (!data.data || data.data.length === 0) {
            dom.snapListBody.innerHTML = '<tr><td colspan="4" class="empty-tip">暂无快照</td></tr>';
            return;
        }
        dom.snapListBody.innerHTML = data.data.map(s => {
            return '<tr>' +
                '<td>' + escapeHtml(s.time) + '<br><span class="snap-file-name">' + escapeHtml(s.file) + '</span></td>' +
                '<td>' + s.count + '</td>' +
                '<td>' + formatFileSize(s.size) + '</td>' +
                '<td class="col-actions">' +
                    '<button class="btn-primary btn-sm" data-action="diff" data-file="' + escapeHtml(s.file) + '">对比</button> ' +
                    '<button class="btn-warning btn-sm" data-action="restore" data-file="' + escapeHtml(s.file) + '">恢复</button>' +
                '</td>' +
                '</tr>';
        }).join('');
        dom.snapListBody.querySelectorAll('button[data-action]').forEach(btn => {
            btn.addEventListener('click', function() {
                const action = this.dataset.action;
                const file = this.dataset.file;
                if (action === 'diff') showSnapshotDiff(file);
                else if (action === 'restore') restoreSnapshot(file);
            });
        });
    }).catch(err => {
        dom.snapListBody.innerHTML = '<tr><td colspan="4" class="empty-tip">加载失败</td></tr>';
        showToast('加载快照列表失败: ' + (err.message || '未知错误'), 'error');
    });
}

function showSnapshotDiff(file) {
    dom.snapDiffSection.style.display = 'block';
    dom.snapDiffTitle.textContent = '(' + file + ')';
    dom.snapDiffSummary.textContent = '对比中...';
    dom.diffTableHead.innerHTML = '';
    dom.diffTableBody.innerHTML = '<tr><td class="empty-tip">加载中...</td></tr>';
    dom.diffAddedCount.textContent = '0';
    dom.diffRemovedCount.textContent = '0';
    dom.diffChangedCount.textContent = '0';

    apiFetch('/' + state.store + '/snapshots/' + encodeURIComponent(file) + '/diff', { auth: true })
        .then(r => r.json()).then(data => {
            if (!data.success) throw data;
            state.currentDiff = data;
            dom.diffAddedCount.textContent = data.addedTotal;
            dom.diffRemovedCount.textContent = data.removedTotal;
            dom.diffChangedCount.textContent = data.changedTotal;
            const summary = '快照 ' + data.snapshotCount + ' 条 → 当前 ' + data.currentCount + ' 条 | ' +
                '新增 ' + data.addedTotal + '，删除 ' + data.removedTotal + '，修改 ' + data.changedTotal +
                (data.addedTotal > 200 || data.removedTotal > 200 || data.changedTotal > 200 ? '（仅显示前 200 条）' : '');
            dom.snapDiffSummary.textContent = summary;
            renderDiffTab();
        }).catch(err => {
            dom.snapDiffSummary.textContent = '对比失败';
            dom.diffTableBody.innerHTML = '<tr><td class="empty-tip">对比失败: ' + escapeHtml(err.message || '未知错误') + '</td></tr>';
        });
}

function renderDiffTab() {
    if (!state.currentDiff) return;
    const tab = state.currentDiffTab;
    const diff = state.currentDiff;
    let head = '';
    let body = '';

    if (tab === 'added') {
        head = '<tr><th>条码</th><th>编码</th><th>名称</th><th>部门</th></tr>';
        if (diff.added.length === 0) {
            body = '<tr><td class="empty-tip">无新增</td></tr>';
        } else {
            body = diff.added.map(item => {
                return '<tr><td class="col-barcode">' + escapeHtml(item.barcode) + '</td>' +
                    '<td class="col-code">' + escapeHtml(item.code) + '</td>' +
                    '<td class="col-name">' + escapeHtml(item.name) + '</td>' +
                    '<td class="col-dept">' + escapeHtml(item.deptName || '') + '</td></tr>';
            }).join('');
        }
    } else if (tab === 'removed') {
        head = '<tr><th>条码</th><th>编码</th><th>名称</th><th>部门</th></tr>';
        if (diff.removed.length === 0) {
            body = '<tr><td class="empty-tip">无删除</td></tr>';
        } else {
            body = diff.removed.map(item => {
                return '<tr><td class="col-barcode">' + escapeHtml(item.barcode) + '</td>' +
                    '<td class="col-code">' + escapeHtml(item.code) + '</td>' +
                    '<td class="col-name">' + escapeHtml(item.name) + '</td>' +
                    '<td class="col-dept">' + escapeHtml(item.deptName || '') + '</td></tr>';
            }).join('');
        }
    } else if (tab === 'changed') {
        head = '<tr><th>条码</th><th>字段</th><th>快照值</th><th>当前值</th></tr>';
        if (diff.changed.length === 0) {
            body = '<tr><td class="empty-tip">无修改</td></tr>';
        } else {
            body = diff.changed.map(c => {
                const rows = [];
                if (c.before.code !== c.after.code) {
                    rows.push('<tr><td class="col-barcode" rowspan="' + changedFieldCount(c) + '">' + escapeHtml(c.barcode) + '</td>' +
                        '<td>编码</td><td class="diff-row-before diff-changed-cell">' + escapeHtml(c.before.code) + '</td>' +
                        '<td class="diff-row-after diff-changed-cell">' + escapeHtml(c.after.code) + '</td></tr>');
                }
                if (c.before.name !== c.after.name) {
                    rows.push('<tr><td>名称</td><td class="diff-row-before diff-changed-cell">' + escapeHtml(c.before.name) + '</td>' +
                        '<td class="diff-row-after diff-changed-cell">' + escapeHtml(c.after.name) + '</td></tr>');
                }
                if ((c.before.deptName || '') !== (c.after.deptName || '')) {
                    rows.push('<tr><td>部门</td><td class="diff-row-before diff-changed-cell">' + escapeHtml(c.before.deptName || '') + '</td>' +
                        '<td class="diff-row-after diff-changed-cell">' + escapeHtml(c.after.deptName || '') + '</td></tr>');
                }
                if (c.before.barcode !== c.after.barcode) {
                    rows.push('<tr><td>条码</td><td class="diff-row-before diff-changed-cell">' + escapeHtml(c.before.barcode) + '</td>' +
                        '<td class="diff-row-after diff-changed-cell">' + escapeHtml(c.after.barcode) + '</td></tr>');
                }
                return rows.join('');
            }).join('');
        }
    }
    dom.diffTableHead.innerHTML = head;
    dom.diffTableBody.innerHTML = body;
}

function changedFieldCount(c) {
    let n = 0;
    if (c.before.code !== c.after.code) n++;
    if (c.before.name !== c.after.name) n++;
    if ((c.before.deptName || '') !== (c.after.deptName || '')) n++;
    if (c.before.barcode !== c.after.barcode) n++;
    return n || 1;
}

function restoreSnapshot(file) {
    if (!confirm('确定要从快照恢复吗？\n\n快照: ' + file + '\n\n恢复前会自动保存当前数据为新快照，可随时再恢复回来。')) {
        return;
    }
    apiFetch('/' + state.store + '/snapshots/' + encodeURIComponent(file) + '/restore', {
        method: 'POST',
        auth: true
    }).then(r => r.json()).then(data => {
        if (!data.success) throw data;
        let msg = '已从快照恢复，当前 ' + data.count + ' 条商品';
        if (data.savedSnapshot) {
            msg += '\n恢复前的数据已保存为快照: ' + data.savedSnapshot;
        }
        showToast(msg, 'success');
        loadCount();
        loadList();
        loadSnapshots();
    }).catch(err => {
        showToast('恢复失败: ' + (err.message || '未知错误'), 'error');
    });
}
