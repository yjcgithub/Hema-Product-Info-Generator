// --- 常量与状态管理 ---
const STORAGE_KEY = 'barcode_history_v2';
let historyData = [];

// 功能开关（由 /api/features 加载，默认开启；关闭后首页隐藏对应入口）
let featureFlags = { stockQuery: true, replenishQuery: true, moveQuery: true, flowQuery: true,
    backupQuery: true, flowMoveJump: true, labourQuery: true, staffQuery: true };

function loadFeatureFlags() {
    fetch(API_BASE + '/features')
        .then(r => r.json())
        .then(res => {
            if (!res || !res.success || !res.data) return;
            featureFlags.stockQuery = res.data.stockQuery !== false;
            featureFlags.replenishQuery = res.data.replenishQuery !== false;
            featureFlags.moveQuery = res.data.moveQuery !== false;
            featureFlags.flowQuery = res.data.flowQuery !== false;
            featureFlags.backupQuery = res.data.backupQuery !== false;
            featureFlags.flowMoveJump = res.data.flowMoveJump !== false;
            featureFlags.labourQuery = res.data.labourQuery !== false;
            featureFlags.staffQuery = res.data.staffQuery !== false;
            applyFeatureFlags();
        })
        .catch(() => {});
}

// 按功能开关同步首页按钮显示：开启=恢复显示并重新绑定，关闭=隐藏并解除点击
// （原来只隐藏、不恢复，管理界面关掉再打开后按钮会一直消失到刷新页面）
function applyFeatureFlags() {
    // 四个查询按钮的显示由 updateDeviceAuthUI 统一决定：
    // 必须「已有查询结果 && 对应开关开启 &&（需要授权的项已授权）」才显示，
    // 仅看开关会让页面一打开就把按钮顶出来（没有输入也没有查询结果时不该显示）。
    updateDeviceAuthUI();
}

// 管理界面改动开关后，主页无需刷新即可跟随（BroadcastChannel / storage / 切回标签页三路兜底）
function initFeatureSync() {
    let lastAt = 0;
    const reload = function () {
        const now = Date.now();
        if (now - lastAt < 2000) return;   // 合并短时间内的多次触发
        lastAt = now;
        loadFeatureFlags();
    };
    const reloadNow = function () { lastAt = 0; loadFeatureFlags(); };
    try {
        if (typeof BroadcastChannel === 'function') {
            const ch = new BroadcastChannel('hep-features');
            ch.onmessage = function () { reloadNow(); };
        }
    } catch (e) { /* 忽略 */ }
    try {
        window.addEventListener('storage', function (e) {
            if (e && e.key === 'hep-features-rev') reloadNow();
        });
    } catch (e) { /* 忽略 */ }
    document.addEventListener('visibilitychange', function () {
        if (!document.hidden) reload();
    });
    try { window.addEventListener('focus', reload); } catch (e) { /* 忽略 */ }
    // 暴露给其它脚本（如管理页同窗打开时）
    window.__HEP_FEATURES_RELOAD__ = reloadNow;
}

// ====== 本机授权（补货 / 移库 / 流水查询） ======
// 默认隐藏三个查询按钮；点击「点击授权」展示四位识别码，管理员在后台授权后生效
const DEVICE_ID_KEY = '__DEVICE_ID__';
const deviceAuth = { deviceId: '', code: '', authorized: false };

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

function initDeviceAuth() {
    deviceAuth.deviceId = getDeviceId();
    fetch(API_BASE + '/device-auth/claim', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: deviceAuth.deviceId })
    })
        .then(parseJsonResponse)
        .then(res => {
            if (!res || !res.success) return;
            deviceAuth.code = String(res.code || '');
            deviceAuth.authorized = res.authorized === true;
            renderDeviceAuthCode();
            updateDeviceAuthUI();
        })
        .catch(() => { /* 后端未更新时保持隐藏，不影响库存查询 */ });
}

function renderDeviceAuthCode() {
    const el = document.getElementById('deviceAuthCode');
    if (el) el.textContent = deviceAuth.code || '----';
}

// 连续点击页头 5 次打开「更多功能」（本机授权）
function initHeaderTapTrigger() {
    const header = document.querySelector('.header');
    if (!header) return;
    let count = 0;
    let timer = null;
    header.addEventListener('click', function(e) {
        // 忽略导航按钮、输入框等交互元素
        if (e.target.closest('a, button, input, textarea, select')) return;
        count++;
        if (timer) clearTimeout(timer);
        timer = setTimeout(function() {
            count = 0;
            timer = null;
        }, 1000);
        if (count >= 5) {
            count = 0;
            clearTimeout(timer);
            timer = null;
            openDeviceAuthModal();
        }
    });
}

// 同步授权相关 UI：已授权后页头显示「已授权」
function updateDeviceAuthUI() {
    if (dom.deviceAuthBadge) {
        dom.deviceAuthBadge.style.display = deviceAuth.authorized ? '' : 'none';
    }
    // 劳动能力入口：本机授权且功能开关开启时显示
    if (dom.labourNavLink) {
        dom.labourNavLink.style.display = (deviceAuth.authorized && featureFlags.labourQuery) ? '' : 'none';
    }
    // 班组状态入口：只看功能开关（不需要本机授权）
    if (dom.staffNavLink) {
        dom.staffNavLink.style.display = featureFlags.staffQuery ? '' : 'none';
    }
    const hasProduct = !!(lastGenContext && lastGenContext.result && lastGenContext.result.product);
    // 按当前商品刷新查询按钮；还没有任何查询结果时保持隐藏（打开页面 / 清空后都不显示）
    if (hasProduct) {
        setProductActionButtons(lastGenContext.result);
    } else {
        hideProductActionButtons();
    }
    // 授权状态变化后，同步「版本」下方的拣货状态统计条
    try { syncPickStatsLine(); } catch (e) { /* 忽略 */ }
}

function openDeviceAuthModal() {
    if (document.getElementById('__deviceAuthModal__')) return;
    const overlay = document.createElement('div');
    overlay.id = '__deviceAuthModal__';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal device-auth-modal">
            <h3>本机授权</h3>
            <div class="modal-body">
                <div class="device-auth-code" id="deviceAuthCode">${deviceAuth.code ? escapeHtml(deviceAuth.code) : '----'}</div>
                <div class="device-auth-tip">请将上方四位识别码提供给管理员授权<br>授权后补货查询 / 移库查询 / 流水查询会自动显示</div>
            </div>
            <div class="modal-footer">
                <button type="button" class="btn-modal btn-cancel">关闭</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    lockPageScroll();

    let timer = null;
    if (!deviceAuth.authorized) {
        timer = setInterval(checkDeviceAuthStatus, 3000);
    }
    if (!deviceAuth.code) initDeviceAuth();

    function checkDeviceAuthStatus() {
        fetch(API_BASE + '/device-auth/status?deviceId=' + encodeURIComponent(deviceAuth.deviceId))
            .then(parseJsonResponse)
            .then(res => {
                if (!res || !res.success) return;
                if (res.code && res.code !== deviceAuth.code) {
                    deviceAuth.code = String(res.code);
                    renderDeviceAuthCode();
                }
                if (res.authorized === true) {
                    deviceAuth.authorized = true;
                    closeModal();
                    updateDeviceAuthUI();
                    showToast('授权成功，查询功能已开启', 'success');
                }
            })
            .catch(() => {});
    }

    const onEsc = e => { if (e.key === 'Escape') closeModal(); };
    function closeModal() {
        clearInterval(timer);
        document.removeEventListener('keydown', onEsc);
        overlay.remove();
        unlockPageScroll();
    }
    overlay.querySelector('.btn-cancel').addEventListener('click', closeModal);
    overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });
    document.addEventListener('keydown', onEsc);
}

// ====== Z码（折扣条码）工具函数 ======
// isZCode / parseZCode / parseZCodeOld/Short/New / buildZCode / Z_CODE_REGEX
// 已抽取到 zcode-lib.js（主界面与 zcode.html 折扣码生成页共用），由 tm.html 在 app.js 之前引入

// 获取 DOM 元素引用
const dom = {
    codeInput: document.getElementById('codeInput'),
    generateBtn: document.getElementById('generateBtn'),
    clearBtn: document.getElementById('clearBtn'),
    inputClearBtn: document.getElementById('inputClearBtn'),
    barcodeSvg: document.getElementById('barcodeSvg'),
    barcodeCaption: document.getElementById('barcodeCaption'),
    productInfo: document.getElementById('productInfo'),
    barcodeSourceBtn: document.getElementById('barcodeSourceBtn'),
    badScanBtn: document.getElementById('badScanBtn'),
    stockQueryBtn: document.getElementById('stockQueryBtn'),
    backupQueryBtn: document.getElementById('backupQueryBtn'),
    replenishQueryBtn: document.getElementById('replenishQueryBtn'),
    moveQueryBtn: document.getElementById('moveQueryBtn'),
    flowQueryBtn: document.getElementById('flowQueryBtn'),
    deviceAuthBadge: document.getElementById('deviceAuthBadge'),
    labourNavLink: document.getElementById('labourNavLink'),
    staffNavLink: document.getElementById('staffNavLink'),
    historyList: document.getElementById('historyList'),
    productNameInput: document.getElementById('productNameInput'),
    productClearBtn: document.getElementById('productClearBtn'),
    productDropdown: document.getElementById('productDropdown'),
    barcodeDropdown: document.getElementById('barcodeDropdown'),
    scanBtn: document.getElementById('scanBtn'),
    scanModal: document.getElementById('scanModal'),
    scanVideo: document.getElementById('scanVideo'),
    scanCloseBtn: document.getElementById('scanCloseBtn'),
    scanStatus: document.getElementById('scanStatus'),
    scanTorchBtn: document.getElementById('scanTorchBtn'),
    scanZoomBtn: document.getElementById('scanZoomBtn'),
    scanCaptureBtn: document.getElementById('scanCaptureBtn'),
    scanEngineBtn: document.getElementById('scanEngineBtn'),
    qrcodeArea: document.getElementById('qrcodeArea')
};

// 解析 JSON 响应：后端未部署新接口/网关返回 HTML 时，替换为可读错误
function parseJsonResponse(response) {
    return response.text().then(text => {
        try {
            return JSON.parse(text);
        } catch (e) {
            throw new Error('接口返回异常（HTTP ' + response.status + '），请确认后端服务已更新');
        }
    });
}

// ====== 主页「版本」下方的拣货状态统计条（前场 / 后场 × 待拣货 / 拣货中）======
// 数据源与工作台同源：GET /api/batch/pick-status（服务端缓存 10 秒），需本机授权
const PICK_STATS_POLL_MS = 15000;
const PICK_STATS_REFRESH_MIN_MS = 5000;   // 手动刷新节流（与旧行为一致）
let pickStatsTimer = null;
let pickStatsLastManual = 0;

function pickStatsLineEl() {
    let el = document.getElementById('pickStatsLine');
    if (el) return el;
    const anchor = document.getElementById('versionInfo');
    if (!anchor || !anchor.parentNode) return null;
    el = document.createElement('div');
    el.id = 'pickStatsLine';
    el.style.cssText = 'font-size:11px;line-height:1.45;color:rgba(255,255,255,0.9);' +
        'margin:1px 0 6px;display:none;font-variant-numeric:tabular-nums;white-space:normal;';
    // 整条可点：跳到「批次单状态监控」，去那里看明细 / 超时告警
    el.title = '点击查看批次单状态监控（右侧 ⟳ 只刷新数据）';
    el.setAttribute('role', 'link');
    el.setAttribute('tabindex', '0');
    // 内容每次刷新都会整体重绘，所以用事件委托：点 ⟳ 只刷新，点其它位置跳转
    el.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('.pick-stats-refresh') : null;
        if (btn) { e.preventDefault(); e.stopPropagation(); manualRefreshPickStats(); return; }
        goBatchMonitor();
    });
    el.addEventListener('keydown', function (e) {
        // 焦点在 ⟳ 上时交给按钮自己处理（Enter / 空格会触发 click）
        if (e.target && e.target.closest && e.target.closest('.pick-stats-refresh')) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goBatchMonitor(); }
    });
    anchor.parentNode.insertBefore(el, anchor.nextSibling);
    return el;
}

// ⟳ 手动刷新：5 秒节流 + 图标转一圈作为反馈（不跳转）
function manualRefreshPickStats() {
    const now = Date.now();
    if (now - pickStatsLastManual < PICK_STATS_REFRESH_MIN_MS) return;
    pickStatsLastManual = now;
    const btn = document.querySelector('#pickStatsLine .pick-stats-refresh');
    if (btn) {
        btn.classList.remove('is-spinning');
        void btn.offsetWidth;                 // 重启动画
        btn.classList.add('is-spinning');
        setTimeout(function () { btn.classList.remove('is-spinning'); }, 720);
    }
    refreshPickStats();
}

// 统计条点击：跳到期次单状态监控页（先停轮询，避免跳转前再发一次请求）
function goBatchMonitor() {
    if (pickStatsTimer) { clearInterval(pickStatsTimer); pickStatsTimer = null; }
    location.href = 'batch.html';
}

// 待拣货分级配色：>10 橙 / >16 红 / >20 红加粗（与工作台统计条同一套阈值）
function pickStatsColor(v) {
    if (v > 20) return '#ffccc7';
    if (v > 16) return '#ffa39e';
    if (v > 10) return '#ffd591';
    return 'inherit';
}

function renderPickStats(totals) {
    const line = pickStatsLineEl();
    if (!line) return;
    const areas = ['前场', '后场'];
    const seg = areas.map(function (area) {
        const t = (totals && totals[area]) || {};
        const toPick = Number(t.toPick) || 0;
        const picking = Number(t.picking) || 0;
        const weight = toPick > 16 ? 'font-weight:600;' : '';
        return '<span style="opacity:.75;margin-right:3px;">' + area + '</span>' +
            '待拣货 <b style="color:' + pickStatsColor(toPick) + ';' + weight + '">' + toPick + '</b>' +
            '<span style="opacity:.45;margin:0 5px;">·</span>' +
            '拣货中 <b>' + picking + '</b>';
    }).join('<span style="opacity:.3;margin:0 7px;">|</span>');
    line.innerHTML = seg +
        '<span class="pick-stats-go" aria-hidden="true">查看›</span>' +
        '<button type="button" class="pick-stats-refresh" title="立即刷新（5 秒内不重复）" aria-label="立即刷新统计">⟳</button>';
    line.style.display = '';
}

// cookie / 授权失效时直接收起来（不再空转请求）
function hidePickStats() {
    const line = document.getElementById('pickStatsLine');
    if (line) line.style.display = 'none';
}

function refreshPickStats() {
    if (!deviceAuth.authorized || !deviceAuth.deviceId) { hidePickStats(); return; }
    if (document.hidden) return;
    fetch(API_BASE + '/batch/pick-status', { headers: { 'X-Device-Id': deviceAuth.deviceId } })
        .then(function (r) { return r.json(); })
        .then(function (res) {
            if (!res || !res.success || !res.totals) { hidePickStats(); return; }
            renderPickStats(res.totals);
        })
        .catch(function () { /* 网络抖动：保留上一次内容，不闪 */ });
}

// 授权状态变化时调用：授权了就拉一次并开始轮询，没授权就收起并停止
function syncPickStatsLine() {
    if (!deviceAuth.authorized) {
        if (pickStatsTimer) { clearInterval(pickStatsTimer); pickStatsTimer = null; }
        hidePickStats();
        return;
    }
    refreshPickStats();
    if (!pickStatsTimer) {
        pickStatsTimer = setInterval(refreshPickStats, PICK_STATS_POLL_MS);
        document.addEventListener('visibilitychange', function () {
            if (!document.hidden) refreshPickStats();
        });
    }
}

// --- 初始化 ---
document.addEventListener('DOMContentLoaded', function () {
    loadHistory();
    bindEvents();
    updateInputClearBtn();
    updateProductNameInputClearBtn();
    initLoginModal();
    initAdminLink();
    checkVersionUpdate();
    reportPageView();
    reportVisitor();
    loadFeatureFlags();
    initFeatureSync();
    initDeviceAuth();
    syncPickStatsLine();
    initHeaderTapTrigger();
    initCodeFormatCheck();
});

function searchProductsByNameFromAPI(keyword) {
    const url = API_BASE + '/products/search?keyword=' + encodeURIComponent(keyword) + '&limit=20';
    console.log('[API] 搜索请求:', url);
    return fetch(url)
        .then(response => {
            console.log('[API] 搜索响应状态:', response.status, response.statusText);
            return response.json();
        })
        .then(result => {
            console.log('[API] 搜索响应数据:', result);
            return result.data || [];
        })
        .catch(error => {
            console.error('[API] 搜索失败:', error);
            return [];
        });
}

// 显示商品名称搜索下拉菜单
function showProductDropdown(products) {
    if (!dom.productDropdown) return;

    const keyword = (dom.productNameInput.value || '').trim();

    if (products.length === 0 && !keyword) {
        dom.productDropdown.innerHTML = '';
        dom.productDropdown.style.display = 'none';
        return;
    }

    let html = '';
    products.forEach((product, index) => {
        html += `
            <div class="product-dropdown-item" data-code="${product.code}" data-barcode="${product.barcode}" data-name="${product.name}" style="animation-delay: ${index * 0.05}s">
                <span class="product-dropdown-name">${highlightKeyword(product.name, dom.productNameInput.value)}</span>
                <span class="product-dropdown-code">${product.code}</span>
            </div>
        `;
    });

    dom.productDropdown.innerHTML = html;
    dom.productDropdown.style.display = 'block';

    dom.productDropdown.querySelectorAll('.product-dropdown-item').forEach(item => {
        item.addEventListener('click', function() {
            const code = this.getAttribute('data-code');
            const barcode = this.getAttribute('data-barcode');
            const name = this.getAttribute('data-name');

            selectProduct(code, barcode, name);
        });
    });

    // 本地无匹配且有关键词：在名称下拉中提供「尝试从盒马UMS获取」入口
    if (products.length === 0 && keyword) {
        renderProductUmsEntry(keyword);
    }
}

// 商品名称下拉：渲染「尝试从盒马UMS获取」入口
function renderProductUmsEntry(keyword) {
    if (!dom.productDropdown) return;
    const safe = String(keyword).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    dom.productDropdown.innerHTML = `
        <div class="product-dropdown-item ums-dropdown-item">
            <span class="ums-dropdown-text">本地未找到，尝试从盒马UMS获取「${safe}」</span>
        </div>
    `;
    dom.productDropdown.style.display = 'block';
    const entry = dom.productDropdown.querySelector('.ums-dropdown-item');
    if (!entry) return;
    // 阻止默认失焦，避免下拉在异步检索期间被隐藏
    entry.addEventListener('mousedown', e => e.preventDefault());
    entry.addEventListener('click', () => searchProductFromUms(keyword));
}

// 点击「尝试从盒马UMS获取」：文本检索 UMS，把候选商品列在同一下拉中
function searchProductFromUms(keyword) {
    const textEl = dom.productDropdown && dom.productDropdown.querySelector('.ums-dropdown-text');
    if (textEl) textEl.textContent = '正在检索盒马UMS...';
    fetch(API_BASE + '/products/ums-search?keyword=' + encodeURIComponent(keyword) + '&limit=20')
        .then(response => response.json())
        .then(res => {
            if (res && res.found && res.items && res.items.length) {
                renderUmsResultDropdown(res.items);
            } else {
                showToast((res && res.message) || '盒马 UMS 未检索到商品', 'error');
                renderProductUmsEntry(keyword);
            }
        })
        .catch(error => {
            showToast('检索失败：' + error.message, 'error');
            renderProductUmsEntry(keyword);
        });
}

// 商品名称下拉：渲染 UMS 候选商品（点击后补录入库并选中生成）
function renderUmsResultDropdown(items) {
    if (!dom.productDropdown) return;
    const keyword = (dom.productNameInput.value || '').trim();
    dom.productDropdown.innerHTML = items.map((p, index) => `
        <div class="product-dropdown-item barcode-item ums-result-item" style="animation-delay: ${index * 0.05}s">
            <div class="barcode-item-top">
                <span class="barcode-item-barcode">${highlightKeyword(p.barcode || p.code, keyword)}</span>
                <span class="ums-result-tag">UMS</span>
            </div>
            <div class="barcode-item-name">${highlightKeyword(p.name, keyword)} · ${p.code}</div>
        </div>
    `).join('');
    dom.productDropdown.style.display = 'block';

    dom.productDropdown.querySelectorAll('.ums-result-item').forEach((item, index) => {
        item.addEventListener('mousedown', e => e.preventDefault());
        item.addEventListener('click', () => importAndSelectUms(items[index]));
    });
}

// 商品名称下拉：把 UMS 候选商品补录入库，成功后选中并生成
function importAndSelectUms(product) {
    dom.productDropdown.style.display = 'none';
    fetch(API_BASE + '/products/ums-fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // 新门户 SKU 接口不返回条码：没有条码时用商品编码检索，后端会回查条码
        body: JSON.stringify({ input: product.barcode || product.code })
    })
        .then(response => response.json())
        .then(res => {
            if (res && res.found && res.product) {
                showToast('已从盒马UMS获取并保存商品', 'success');
                selectProduct(res.product.code, res.product.barcode, res.product.name);
            } else {
                showToast((res && res.message) || '补录失败', 'error');
            }
        })
        .catch(error => {
            showToast('补录失败：' + error.message, 'error');
        });
}

// 选择商品后填充信息并生成条码
function selectProduct(code, barcode, name) {
    dom.productNameInput.value = name;
    dom.codeInput.value = barcode;

    if (dom.productDropdown) {
        dom.productDropdown.style.display = 'none';
    }

    updateInputClearBtn();
    updateProductNameInputClearBtn();

    generateBarcode();
}

// 按条码/编码模糊搜索商品
function searchByBarcodeFromAPI(keyword) {
    return fetch(API_BASE + '/products/search-barcode?keyword=' + encodeURIComponent(keyword) + '&limit=20')
        .then(response => response.json())
        .then(result => result.data || [])
        .catch(error => {
            console.error('API 条码搜索失败', error);
            return [];
        });
}

// 显示条码搜索下拉菜单
function showBarcodeDropdown(products) {
    if (!dom.barcodeDropdown) return;

    const keyword = dom.codeInput.value.trim();
    const canFetchUms = /^\d+$/.test(keyword);

    // 本地无匹配且输入非纯数字时：不展示下拉
    if (products.length === 0 && !canFetchUms) {
        dom.barcodeDropdown.innerHTML = '';
        dom.barcodeDropdown.style.display = 'none';
        return;
    }

    let html = '';
    products.forEach((product, index) => {
        html += `
            <div class="product-dropdown-item barcode-item" data-code="${product.code}" data-barcode="${product.barcode}" data-name="${product.name}" style="animation-delay: ${index * 0.05}s">
                <div class="barcode-item-top">
                    <span class="barcode-item-barcode">${highlightKeyword(product.barcode, keyword)}</span>
                    <span class="barcode-item-code">${highlightKeyword(product.code, keyword)}</span>
                </div>
                <div class="barcode-item-name">${product.name}</div>
            </div>
        `;
    });

    // 本地无匹配且输入为纯数字：追加「尝试从盒马UMS获取」入口
    if (products.length === 0 && canFetchUms) {
        html += `
            <div class="product-dropdown-item ums-dropdown-item" data-ums-input="${keyword}">
                <span class="ums-dropdown-text">本地未找到，尝试从盒马UMS获取</span>
            </div>
        `;
    }

    dom.barcodeDropdown.innerHTML = html;
    dom.barcodeDropdown.style.display = 'block';

    dom.barcodeDropdown.querySelectorAll('.product-dropdown-item').forEach(item => {
        item.addEventListener('click', function() {
            const umsInput = this.getAttribute('data-ums-input');
            if (umsInput) {
                fetchProductFromUmsDropdown(umsInput, this);
                return;
            }
            const barcode = this.getAttribute('data-barcode');
            const name = this.getAttribute('data-name');
            const code = this.getAttribute('data-code');

            dom.codeInput.value = barcode;
            dom.barcodeDropdown.style.display = 'none';
            updateInputClearBtn();
            if (dom.productNameInput) {
                dom.productNameInput.value = name;
                updateProductNameInputClearBtn();
            }
            generateBarcode();
        });
    });
}

// 通过条码下拉菜单从盒马 UMS 拉取商品（后端会写入商品库），成功后填充输入并生成
function fetchProductFromUmsDropdown(input, itemEl) {
    if (itemEl) {
        itemEl.classList.add('loading');
        itemEl.querySelector('.ums-dropdown-text').textContent = '正在获取...';
    }
    dom.barcodeDropdown.style.display = 'none';
    fetch(API_BASE + '/products/ums-fetch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: input })
    })
        .then(response => response.json())
        .then(res => {
            if (res && res.found && res.product) {
                dom.codeInput.value = res.product.barcode || input;
                if (dom.productNameInput) {
                    dom.productNameInput.value = res.product.name || '';
                    updateProductNameInputClearBtn();
                }
                updateInputClearBtn();
                showToast('已从盒马UMS获取并保存商品', 'success');
                generateBarcode();
            } else {
                showToast((res && res.message) || '未获取到商品', 'error');
            }
        })
        .catch(error => {
            showToast('获取失败：' + error.message, 'error');
        });
}

// 更新商品名称输入框清空按钮状态
function updateProductNameInputClearBtn() {
    if (!dom.productClearBtn) return;
    const hasValue = dom.productNameInput.value && dom.productNameInput.value.trim().length > 0;
    if (hasValue) dom.productClearBtn.classList.remove('hidden');
    else dom.productClearBtn.classList.add('hidden');
}

// 绑定事件监听器
function bindEvents() {
    dom.generateBtn.addEventListener('click', function() { generateBarcode(); });
    dom.clearBtn.addEventListener('click', clearHistory);
    if (dom.barcodeSourceBtn) {
        dom.barcodeSourceBtn.addEventListener('click', toggleBarcodeSource);
    }
    if (dom.badScanBtn) {
        dom.badScanBtn.addEventListener('click', submitBarcodeFeedback);
    }
    if (dom.inputClearBtn) {
        dom.inputClearBtn.addEventListener('click', function () {
            dom.codeInput.value = '';
            dom.codeInput.focus();
            updateInputClearBtn();
        });
    }

    if (dom.scanBtn) {
        dom.scanBtn.addEventListener('click', startScan);
    }
    if (dom.scanCloseBtn) {
        dom.scanCloseBtn.addEventListener('click', stopScan);
    }
    if (dom.scanCaptureBtn) {
        dom.scanCaptureBtn.addEventListener('click', manualCapture);
    }
    if (dom.scanEngineBtn) {
        dom.scanEngineBtn.addEventListener('click', switchEngine);
    }

    if (dom.productNameInput) {
        let searchTimeout;
        dom.productNameInput.addEventListener('input', function() {
            clearTimeout(searchTimeout);
            const keyword = this.value.trim();
            searchTimeout = setTimeout(() => {
                if (keyword) {
                    searchProductsByNameFromAPI(keyword).then(results => {
                        showProductDropdown(results);
                    });
                } else {
                    showProductDropdown([]);
                }
            }, 200);
        });

        dom.productNameInput.addEventListener('focus', function() {
            const keyword = this.value.trim();
            if (keyword) {
                searchProductsByNameFromAPI(keyword).then(results => {
                    showProductDropdown(results);
                });
            }
        });

        dom.productNameInput.addEventListener('blur', function() {
            setTimeout(() => {
                if (dom.productDropdown) {
                    dom.productDropdown.style.display = 'none';
                }
            }, 200);
        });

        if (dom.productClearBtn) {
            dom.productClearBtn.addEventListener('click', function() {
                dom.productNameInput.value = '';
                dom.productNameInput.focus();
                updateProductNameInputClearBtn();
                if (dom.productDropdown) {
                    dom.productDropdown.style.display = 'none';
                }
            });
        }

        dom.productNameInput.addEventListener('keyup', updateProductNameInputClearBtn);
        dom.productNameInput.addEventListener('change', updateProductNameInputClearBtn);
        dom.productNameInput.addEventListener('paste', () => setTimeout(updateProductNameInputClearBtn, 0));
        dom.productNameInput.addEventListener('cut', () => setTimeout(updateProductNameInputClearBtn, 0));
    }

    dom.codeInput.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            if (dom.barcodeDropdown && dom.barcodeDropdown.style.display === 'block') {
                dom.barcodeDropdown.style.display = 'none';
            }
            generateBarcode();
        }
    });
    dom.codeInput.addEventListener('input', updateInputClearBtn);
    dom.codeInput.addEventListener('keyup', updateInputClearBtn);
    dom.codeInput.addEventListener('change', updateInputClearBtn);
    dom.codeInput.addEventListener('focus', updateInputClearBtn);
    dom.codeInput.addEventListener('paste', () => setTimeout(updateInputClearBtn, 0));
    dom.codeInput.addEventListener('cut', () => setTimeout(updateInputClearBtn, 0));

    // 条码模糊搜索
    let barcodeSearchTimeout;
    dom.codeInput.addEventListener('input', function() {
        clearTimeout(barcodeSearchTimeout);
        const keyword = this.value.trim();
        barcodeSearchTimeout = setTimeout(() => {
            if (keyword && keyword.length >= 1) {
                searchByBarcodeFromAPI(keyword).then(results => {
                    showBarcodeDropdown(results);
                });
            } else {
                showBarcodeDropdown([]);
            }
        }, 200);
    });

    dom.codeInput.addEventListener('focus', function() {
        const keyword = this.value.trim();
        if (keyword) {
            searchByBarcodeFromAPI(keyword).then(results => {
                showBarcodeDropdown(results);
            });
        }
    });

    dom.codeInput.addEventListener('blur', function() {
        setTimeout(() => {
            if (dom.barcodeDropdown) {
                dom.barcodeDropdown.style.display = 'none';
            }
        }, 200);
    });
}

function updateInputClearBtn() {
    if (!dom.inputClearBtn) return;
    const hasValue = dom.codeInput.value && dom.codeInput.value.trim().length > 0;
    if (hasValue) dom.inputClearBtn.classList.remove('hidden');
    else dom.inputClearBtn.classList.add('hidden');
}

// --- 核心功能：生成条码 ---
function generateBarcode(skipZEditor) {
    const code = dom.codeInput.value.trim();

    if (!code) {
        showToast("请输入内容", 'warning');
        return;
    }

    if (!skipZEditor && isZCode(code)) {
        if (dom.barcodeSourceBtn) dom.barcodeSourceBtn.style.display = 'none';
        hideProductActionButtons();
        showZCodeEditor(code);
        return;
    }

    drawCode(code);
    if (dom.barcodeCaption) dom.barcodeCaption.textContent = code;
    if (dom.badScanBtn) dom.badScanBtn.style.display = '';

    searchProductFromAPI(code).then(result => {
        displayProductInfo(result, code);
        noteGenContext(code, result);
        addToHistory(code, result.product, result.relatedBarcodes);
        var name = result.product ? result.product.name : '';
        reportBarcodeGenerated(code, name, 'standard');
    });
}

// 「无法扫码」反馈：自建弹窗，两个原因按钮（过不了任务 / 其他）
function submitBarcodeFeedback() {
    if (!lastGenContext || !lastGenContext.inputCode) {
        showToast('请先生成条码', 'warning');
        return;
    }
    const result = lastGenContext.result || {};
    const product = result.product || {};
    const related = result.relatedBarcodes || [];
    const barcode = (related[0] && related[0].barcode) || lastGenContext.inputCode;
    const esc = function (v) {
        return String(v == null ? '' : v).replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    };

    const old = document.getElementById('__fbModal__');
    if (old) old.remove();

    const overlay = document.createElement('div');
    overlay.id = '__fbModal__';
    overlay.className = 'modal-overlay';
    overlay.innerHTML =
        '<div class="modal" style="max-width:420px">' +
            '<h3>无法扫码反馈</h3>' +
            '<div class="modal-body" style="font-size:13px;color:#555;line-height:1.7">' +
                (product.name ? '<div>商品：' + esc(product.name) + '</div>' : '') +
                '<div>条码：' + esc(barcode) + '</div>' +
                (product.code ? '<div>编码：' + esc(product.code) + '</div>' : '') +
                // 两个原因按钮
                '<div style="display:flex;gap:8px;margin-top:12px">' +
                    '<button class="btn-modal btn-confirm" data-fb-reason="task" style="flex:1">过不了任务</button>' +
                    '<button class="btn-modal" data-fb-reason="other" style="flex:1">其他</button>' +
                '</div>' +
                // 补充说明：单行高度、占满宽度，位于按钮下方
                '<input id="__fbNote__" type="text" placeholder="补充说明（可选）" ' +
                    'style="display:block;width:100%;box-sizing:border-box;margin-top:10px;height:32px;padding:0 10px;border:1px solid #ddd;border-radius:6px;font-size:13px">' +
                // 取消在补充说明下方
                '<button class="btn-modal btn-cancel" data-fb-cancel="1" style="display:block;width:100%;margin-top:8px">取消</button>' +
            '</div>' +
        '</div>';

    function close() { overlay.remove(); }
    overlay.addEventListener('click', function (e) {
        if (e.target === overlay) close();
    });
    overlay.querySelector('[data-fb-cancel]').addEventListener('click', close);

    function send(reason) {
        const noteEl = overlay.querySelector('#__fbNote__');
        const note = noteEl ? noteEl.value.trim() : '';
        close();
        fetch(API_BASE + '/barcode-feedback', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Device-Id': (typeof deviceAuth !== 'undefined' && deviceAuth.deviceId) ? deviceAuth.deviceId : ''
            },
            body: JSON.stringify({
                input: lastGenContext.inputCode,
                barcode: String(barcode || ''),
                productCode: String(product.code || ''),
                productName: String(product.name || ''),
                deptName: String(product.deptName || ''),
                note: note,
                reason: reason
            })
        })
            .then(r => r.json())
            .then(d => {
                if (d && d.success) showToast('已提交反馈，管理员会在「数据管理 → 扫码失败反馈」处理', 'success');
                else showToast('提交失败：' + ((d && d.message) || '未知错误'), 'error');
            })
            .catch(e => showToast('提交失败：' + e.message, 'error'));
    }
    overlay.querySelectorAll('[data-fb-reason]').forEach(function (btn) {
        btn.addEventListener('click', function () { send(btn.getAttribute('data-fb-reason')); });
    });

    document.body.appendChild(overlay);
}

// 从 API 查询商品（条码或编码）
function searchProductFromAPI(input) {
    return fetch(API_BASE + '/products/query?input=' + encodeURIComponent(input))
        .then(response => response.json())
        .then(result => {
            if (result.found) {
                return {
                    type: result.type,
                    product: result.product,
                    relatedBarcodes: result.relatedBarcodes.map(bc => ({ barcode: bc }))
                };
            }
            return { type: null, product: null, relatedBarcodes: [] };
        })
        .catch(error => {
            console.error('API 查询失败', error);
            return { type: null, product: null, relatedBarcodes: [] };
        });
}

function displayProductInfo(result, inputCode) {
    if (!dom.productInfo) return;

    if (result.product) {
        let barcodesHtml = '';
        if (result.relatedBarcodes && result.relatedBarcodes.length > 0) {
            const barcodes = result.relatedBarcodes.map(p => p.barcode).join(', ');
            barcodesHtml = `
                <div class="product-item">
                    <span class="product-label">商品条码：</span>
                    <span class="product-value product-barcode">${barcodes}</span>
                </div>
            `;
        }

        dom.productInfo.innerHTML = `
            <div class="product-item">
                <span class="product-label">商品编码：</span>
                <span class="product-value product-code">${result.product.code}</span>
            </div>
            ${barcodesHtml}
            <div class="product-item">
                <span class="product-label">商品名称：</span>
                <span class="product-value product-name">${result.product.name}</span>
            </div>
        `;
        setProductActionButtons(result);
    } else {
        renderProductNotFound();
    }
}

// 条码区操作按钮：有商品且对应功能开启时显示并绑定当前商品
function setProductActionButtons(result) {
    const product = result && result.product;
    const related = (result && result.relatedBarcodes) || [];
    bindActionButton(dom.stockQueryBtn, !!(product && featureFlags.stockQuery), product, related, openStockQueryModal);
    // 后备任务：跟库存查询同一区域，同样需要本机授权（数据来自 shop-portal）
    bindActionButton(dom.backupQueryBtn, !!(product && featureFlags.stockQuery && featureFlags.backupQuery && deviceAuth.authorized), product, related, openBackupQueryModal);
    bindActionButton(dom.replenishQueryBtn, !!(product && featureFlags.replenishQuery && deviceAuth.authorized), product, related, openReplenishQueryModal);
    bindActionButton(dom.moveQueryBtn, !!(product && featureFlags.moveQuery && deviceAuth.authorized), product, related, openMoveQueryModal);
    bindActionButton(dom.flowQueryBtn, !!(product && featureFlags.flowQuery && deviceAuth.authorized), product, related, openFlowQueryModal);
}

function bindActionButton(btn, enabled, product, related, handler) {
    if (!btn) return;
    btn.style.display = enabled ? '' : 'none';
    btn.onclick = null;
    if (enabled) btn.onclick = () => handler(product, related);
}

function hideProductActionButtons() {
    [dom.stockQueryBtn, dom.backupQueryBtn, dom.replenishQueryBtn, dom.moveQueryBtn, dom.flowQueryBtn].forEach(btn => {
        if (!btn) return;
        btn.style.display = 'none';
        btn.onclick = null;
    });
}

// ====== 商品查询弹窗公共骨架（库存 / 补货 / 移库 / 流水各自独立） ======
// 顶部展示商品编码、条码、名称；bodyHtml 为各自的结果区与筛选区
function openProductQueryModal(options) {
    const opts = options || {};
    const p = opts.product || {};
    const code = String(p.code == null ? '' : p.code).trim();
    const relatedList = Array.isArray(opts.relatedBarcodes)
        ? opts.relatedBarcodes.map(x => String((x && x.barcode) || x || '').trim()).filter(Boolean)
        : [];
    const barcode = String(p.barcode || relatedList[0] || '').trim();
    // 顶部「商品条码」最多显示 2 个（本商品条码优先，其次同编码的关联条码）
    const shownBarcodes = [];
    [barcode].concat(relatedList).forEach(b => {
        if (b && shownBarcodes.indexOf(b) < 0 && shownBarcodes.length < 2) shownBarcodes.push(b);
    });
    const name = String(p.name == null ? '' : p.name).trim();
    const overlayId = opts.overlayId || '__queryModal__';

    if (!code && !barcode) {
        showToast('缺少商品编码/条码，无法查询', 'error');
        return null;
    }
    if (document.getElementById(overlayId)) return null;

    const overlay = document.createElement('div');
    overlay.id = overlayId;
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal stock-modal${opts.wide ? ' query-modal-wide' : ''}${opts.modalClass ? ' ' + opts.modalClass : ''}">
            <h3>${escapeHtml(opts.title || '查询')}</h3>
            <div class="modal-body">
                <div class="stock-product">
                    ${code ? `<div class="product-item"><span class="product-label">商品编码：</span><span class="product-value product-code">${escapeHtml(code)}</span></div>` : ''}
                    ${shownBarcodes.length ? `<div class="product-item"><span class="product-label">商品条码：</span><span class="product-value product-barcode">${escapeHtml(shownBarcodes.join(', '))}</span></div>` : ''}
                    ${name ? `<div class="product-item"><span class="product-label">商品名称：</span><span class="product-value product-name">${escapeHtml(name)}</span></div>` : ''}
                </div>
                ${opts.bodyHtml || ''}
            </div>
            <div class="modal-footer">
                <button type="button" class="btn-modal btn-cancel">关闭</button>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);
    // 锁定背景页面滚动，避免弹窗内滑动时带动主界面
    lockPageScroll();

    const onEsc = e => { if (e.key === 'Escape') close(); };
    function close() {
        document.removeEventListener('keydown', onEsc);
        overlay.remove();
        unlockPageScroll();
    }
    overlay.querySelector('.btn-cancel').addEventListener('click', close);
    // 点击空白处不关闭查询弹窗（仅「关闭」按钮 / Esc 可关闭）
    document.addEventListener('keydown', onEsc);

    if (opts.prefill) overlay.__prefill = opts.prefill;
    if (typeof opts.init === 'function') opts.init(overlay, p);
    return overlay;
}

// ====== 库存查询：条码区「库存查询」按钮 → 弹窗展示 ======
// 数据来源：后端 GET /api/products/ums-stock?input=<商品编码或条码>

// 查询结果按「商品 + 查询类型」缓存在内存（不落库、刷新页面即清空）：
// 每类只保留「最近一次查询成功的商品」；同一商品关闭弹窗再次打开时直接展示缓存，
// 换商品查询后旧缓存作废（A → B → A 时 A 仍会重新请求接口）
const queryCache = {
    stock: null,
    backup: null,
    replenish: null,
    move: null,
    flow: null
};

function cacheGet(kind, key) {
    const entry = queryCache[kind];
    return entry && entry.key === key ? entry : null;
}

function cacheSet(kind, key, value) {
    queryCache[kind] = Object.assign({ key: key }, value);
}

// 打开的是另一个商品：清掉上一商品的缓存，避免下次再查上一商品时误用旧结果
function cacheClearIfOther(kind, key) {
    const entry = queryCache[kind];
    if (entry && entry.key !== key) queryCache[kind] = null;
}

// 查询中状态：保留已有结果，仅在结果区叠加「查询中…」遮罩
function setQueryLoading(box, loading) {
    if (!box) return;
    let mask = box.querySelector('.query-loading-mask');
    if (loading) {
        box.classList.add('is-loading');
        if (!mask) {
            mask = document.createElement('div');
            mask.className = 'query-loading-mask';
            mask.textContent = '查询中…';
            box.appendChild(mask);
        }
    } else {
        box.classList.remove('is-loading');
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
    }
}

// 在弹窗底部插入「刷新」按钮（命中缓存时显示，点击重新请求）
function addQueryRefreshButton(root, onRefresh) {
    const footer = root && root.querySelector('.modal-footer');
    if (!footer) return null;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-modal btn-confirm query-refresh-btn';
    btn.textContent = '刷新';
    footer.insertBefore(btn, footer.querySelector('.btn-cancel'));
    btn.addEventListener('click', function() {
        if (btn.disabled) return;
        btn.disabled = true;
        btn.textContent = '刷新中…';
        Promise.resolve(onRefresh()).finally(function() {
            btn.disabled = false;
            btn.textContent = '刷新';
        });
    });
    return btn;
}

function openStockQueryModal(product, relatedBarcodes) {
    const p = product || {};
    const query = String(p.code || p.barcode || '').trim();
    if (!query) {
        showToast('缺少商品编码/条码，无法查询库存', 'error');
        return;
    }
    cacheClearIfOther('stock', query);
    const cached = cacheGet('stock', query);
    const overlay = openProductQueryModal({
        title: '库存查询',
        overlayId: '__stockModal__',
        product: p,
        relatedBarcodes,
        bodyHtml: '<div class="stock-result">' + (cached ? '' : '正在查询…') + '</div>'
    });
    if (!overlay) return;

    const resultBox = overlay.querySelector('.stock-result');
    const deptName = String(p.deptName == null ? '' : p.deptName).trim();

    function loadStock() {
        return fetch(API_BASE + '/products/ums-stock?input=' + encodeURIComponent(query), {
            headers: { 'X-Device-Id': deviceAuth.deviceId }
        })
            .then(parseJsonResponse)
            .then(res => {
                renderStockResult(resultBox, res, deptName);
                if (res && res.success !== false) cacheSet('stock', query, { res: res, deptName: deptName });
            })
            .catch(error => {
                resultBox.innerHTML = '<div class="stock-empty">查询失败：' + escapeHtml(error.message || '网络异常') + '</div>';
            });
    }

    // 已有缓存（关闭后重开）：直接展示上次结果，并在底部提供「刷新」按钮手动请求接口
    if (cached) {
        renderStockResult(resultBox, cached.res, cached.deptName);
        addQueryRefreshButton(overlay, function() {
            setQueryLoading(resultBox, true);
            return loadStock().finally(function() {
                setQueryLoading(resultBox, false);
            });
        });
        return;
    }

    loadStock();
}

// ====== 补货查询：独立弹窗 ======
function openReplenishQueryModal(product, relatedBarcodes) {
    openProductQueryModal({
        title: '补货查询',
        overlayId: '__replenishModal__',
        product,
        relatedBarcodes,
        bodyHtml: `
            <div class="replenish-embed">
                ${replenishFiltersHtml()}
                <div class="replenish-result" style="display:none;"></div>
            </div>
        `,
        init: initReplenishQuery
    });
}

// ====== 移库查询：独立弹窗 ======
function openMoveQueryModal(product, relatedBarcodes, prefill) {
    openProductQueryModal({
        title: '移库查询',
        overlayId: '__moveModal__',
        modalClass: 'query-modal-move',
        product,
        relatedBarcodes,
        prefill: prefill || null,
        bodyHtml: `
            <div class="replenish-embed move-embed">
                ${moveFiltersHtml()}
                <div class="replenish-result move-result" style="display:none;"></div>
            </div>
        `,
        init: initMoveQuery
    });
}

// ====== 后备任务查询：库存查询区「后备任务」按钮 → 弹窗（补货查询同款卡片样式） ======
// 数据来源：GET /api/storehouse/backup?pageIndex=&pageSize=&skuCode=&demandTimeStart=&demandTimeEnd=
// 上游：shop-portal queryBack2BackTaskPage（服务端分页）
function openBackupQueryModal(product, relatedBarcodes) {
    openProductQueryModal({
        title: '后备任务',
        overlayId: '__backupModal__',
        product,
        relatedBarcodes,
        bodyHtml: `
            <div class="replenish-embed backup-embed">
                ${backupFiltersHtml()}
                <div class="replenish-result backup-result" style="display:none;"></div>
            </div>
        `,
        init: initBackupQuery
    });
}

// 筛选区：需求日期区间 + 每页条数（沿用补货查询的 .rp-* 样式）
function backupFiltersHtml() {
    const today = todayDateStr();
    const from = yesterdayDateStr();
    return `
        <div class="replenish-filters">
            <div class="rp-row">
                <span class="rp-label">需求日期</span>
                <input type="date" class="bk-from" value="${from}">
                <span class="rp-tilde">~</span>
                <input type="date" class="bk-to" value="${today}">
            </div>
            <div class="rp-row rp-actions">
                <button type="button" class="rp-query-btn bk-query-btn">查询</button>
            </div>
        </div>
    `;
}

function initBackupQuery(root, product) {
    if (!root) return;
    const p = product || {};
    const skuCode = String(p.code || '').trim();
    const resultBox = root.querySelector('.backup-result');
    const queryBtn = root.querySelector('.bk-query-btn');
    if (!resultBox || !queryBtn) return;

    // 单次查询取满上游允许的最大页（100 条），不再上下翻页
    const PAGE_SIZE = 100;
    const cacheKey = function () {
        const from = (root.querySelector('.bk-from').value || '').trim();
        const to = (root.querySelector('.bk-to').value || '').trim();
        return skuCode + '|' + from + '|' + to;
    };

    // 同一商品 + 同一日期区间：关闭弹窗再打开直接展示上次结果（内存缓存，刷新页面即清空）
    cacheClearIfOther('backup', cacheKey());
    const cached = cacheGet('backup', cacheKey());
    if (cached) {
        resultBox.style.display = '';
        renderBackupResult(resultBox, cached.res, cached.from, cached.to);
    }

    function runQuery() {
        const from = (root.querySelector('.bk-from').value || '').trim();
        const to = (root.querySelector('.bk-to').value || '').trim();
        resultBox.style.display = '';
        if (from && to && from > to) { resultBox.innerHTML = stockEmpty('开始日期不能晚于结束日期'); return Promise.resolve(); }
        queryBtn.disabled = true;
        setQueryLoading(resultBox, true);
        const qs = 'pageIndex=1&pageSize=' + PAGE_SIZE +
            (skuCode ? '&skuCode=' + encodeURIComponent(skuCode) : '') +
            (from ? '&demandTimeStart=' + encodeURIComponent(from) : '') +
            (to ? '&demandTimeEnd=' + encodeURIComponent(to) : '');
        return fetch(API_BASE + '/storehouse/backup?' + qs, {
            headers: { 'X-Device-Id': deviceAuth.deviceId }
        })
            .then(parseJsonResponse)
            .then(res => {
                setQueryLoading(resultBox, false);
                renderBackupResult(resultBox, res, from, to);
                if (res && res.success) cacheSet('backup', cacheKey(), { res: res, from: from, to: to });
            })
            .catch(err => {
                setQueryLoading(resultBox, false);
                resultBox.innerHTML = stockEmpty('查询失败：' + (err.message || '网络异常'));
            })
            .finally(() => { queryBtn.disabled = false; });
    }

    queryBtn.addEventListener('click', runQuery);
    if (cached) addQueryRefreshButton(root, runQuery);
}

// 渲染后备任务结果：与「补货查询」同一套卡片（起始柜位 → 数量 → 目标柜位 + 信息行）
function renderBackupResult(box, res, from, to) {
    if (!box) return;
    if (!res || res.success === false) {
        box.innerHTML = stockEmpty((res && res.message) || '查询失败');
        return;
    }
    const items = Array.isArray(res.rows) ? res.rows : [];
    if (!items.length) { box.innerHTML = stockEmpty('暂无后备任务'); return; }
    const meta = [(from || '') + ' ~ ' + (to || ''), '共 ' + ((res.total || items.length)) + ' 条'].join(' · ');
    box.innerHTML = '<div class="stock-meta">' + escapeHtml(meta) + '</div>' + backupCards(items);
    const toggle = box.querySelector('.rp-toggle');
    if (toggle) {
        toggle.addEventListener('click', () => {
            const expanded = box.classList.toggle('rp-expanded');
            toggle.textContent = expanded ? '收起其余 ' + (items.length - 1) + ' 条' : '展开其余 ' + (items.length - 1) + ' 条';
        });
    }
}

// 后备任务卡片（复用 .rp-card / .rp-info-* 样式，默认只显示第一条）
function backupCards(list) {
    const arr = list || [];
    const cards = arr.map(it => {
        const from = String(it.fromCabinetCode || '').trim() || '—';
        const to = String(it.toCabinetCode || '').trim() || '—';
        const dispatched = String(it.taskStatus || '').trim() === '已下发';
        const qty = replenishQty(dispatched ? it.planQuantity : it.actualQuantity);
        const qtyLabel = dispatched ? '应补数量' : '数量';
        const info = (label, value) => '<div class="rp-info-item">' +
            '<span class="rp-info-label">' + escapeHtml(label) + '</span>' +
            '<span class="rp-info-value">' + escapeHtml(value == null ? '' : String(value)) + '</span>' +
            '</div>';
        return '<div class="rp-card">' +
            '<div class="rp-card-flow">' +
            '<div class="rp-flow-item"><span class="rp-flow-value">' + escapeHtml(from) + '</span><span class="rp-flow-label">补出柜位</span></div>' +
            '<div class="rp-flow-item rp-flow-qty"><span class="rp-flow-value">' + escapeHtml(qty || '—') + '</span><span class="rp-flow-label">' + escapeHtml(qtyLabel) + '</span></div>' +
            '<div class="rp-flow-item"><span class="rp-flow-value">' + escapeHtml(to) + '</span><span class="rp-flow-label">补入柜位</span></div>' +
            '</div>' +
            '<div class="rp-card-rows">' +
            '<div class="rp-info-row">' + info('操作人', it.drawOperatorName) + info('推荐柜位', it.recommendToCabinetCode) + '</div>' +
            '<div class="rp-info-row">' + info('任务领取', it.drawTime) + info('任务结束', it.finishTime) + '</div>' +
            '<div class="rp-info-row">' + info('任务状态', it.taskStatus) + info('需求时间', it.demandTime) + '</div>' +
            '</div>' +
            '</div>';
    }).join('');
    const toggle = arr.length > 1
        ? '<button type="button" class="rp-toggle">展开其余 ' + (arr.length - 1) + ' 条</button>'
        : '';
    return '<div class="replenish-cards">' + cards + '</div>' + toggle;
}

// ====== 流水查询：独立弹窗 ======
function openFlowQueryModal(product, relatedBarcodes) {
    openProductQueryModal({
        title: '流水查询',
        overlayId: '__flowModal__',
        wide: true,
        product,
        relatedBarcodes,
        bodyHtml: `
            <div class="replenish-embed flow-embed">
                ${flowFiltersHtml()}
                <div class="replenish-result flow-result" style="display:none;"></div>
            </div>
        `,
        init: initFlowQuery
    });
}

// 渲染库存结果：{success, data:{skuCode, shopCode, departmentCode, isSaleList[], noSaleList[]}}
// 每行字段：locType / locCode / realStockQty / allocateStockQty / realAvailableStock
// deptName：商品库里维护的部门名（有值时优先展示，接口只返回 departmentCode）
function renderStockResult(box, res, deptName) {
    if (!box) return;
    if (!res || res.success === false) {
        box.innerHTML = stockEmpty((res && res.message) || '查询失败');
        return;
    }
    if (!res.found) {
        box.innerHTML = stockEmpty(res.message || '暂无库存数据');
        return;
    }
    const data = (res.stock && res.stock.data) || {};
    const saleList = Array.isArray(data.isSaleList) ? data.isSaleList : [];
    const noSaleList = Array.isArray(data.noSaleList) ? data.noSaleList : [];
    if (saleList.length === 0 && noSaleList.length === 0) {
        box.innerHTML = stockEmpty('该商品暂无库存数据');
        return;
    }
    // 部门优先用后端反查出的名称，其次商品库名称；都没有时不展示编码
    const deptLabel = String((res && res.deptName) || deptName || '').trim();
    const meta = [
        data.shopCode ? '门店 ' + data.shopCode : '',
        deptLabel ? '部门 ' + deptLabel : ''
    ].filter(Boolean).join(' · ');
    box.innerHTML =
        (meta ? '<div class="stock-meta">' + escapeHtml(meta) + '</div>' : '') +
        stockTable('可售库位', saleList) +
        stockTable('不可售库位', noSaleList);
}

function stockEmpty(text) {
    return '<div class="stock-empty">' + escapeHtml(text) + '</div>';
}

// 单张库存表
function stockTable(title, list) {
    const head = '<thead><tr><th>库位类型</th><th>库位</th><th>实物库存</th><th>占用</th><th>可用库存</th></tr></thead>';
    const arr = Array.isArray(list) ? list.slice() : [];
    // 接口把「汇总」合计行放在数组首位，这里挪到表格最下方
    const sumIdx = arr.findIndex(it => it && String(it.locType || '').trim() === '汇总');
    if (sumIdx >= 0) arr.push(arr.splice(sumIdx, 1)[0]);
    const rows = arr.map(it => '<tr>' +
        '<td>' + escapeHtml(it.locType == null ? '' : it.locType) + '</td>' +
        '<td>' + escapeHtml(it.locCode == null ? '' : it.locCode) + '</td>' +
        '<td class="num">' + escapeHtml(it.realStockQty == null ? '' : it.realStockQty) + '</td>' +
        '<td class="num">' + escapeHtml(it.allocateStockQty == null ? '' : it.allocateStockQty) + '</td>' +
        '<td class="num">' + escapeHtml(it.realAvailableStock == null ? '' : it.realAvailableStock) + '</td>' +
        '</tr>').join('');
    return '<div class="stock-group">' +
        '<div class="stock-group-title">' + escapeHtml(title) + '（' + (list ? list.length : 0) + '）</div>' +
        '<div class="stock-table-wrap"><table class="stock-table">' + head + '<tbody>' +
        (rows || '<tr><td colspan="5" class="stock-table-empty">暂无数据</td></tr>') +
        '</tbody></table></div></div>';
}

// ====== 补货查询：条码区「补货查询」按钮 → 弹窗（日期区间 + 状态筛选） ======
// 数据来源：后端 GET /api/products/ums-replenish?input=&from=&to=&status=
const REPLENISH_STATUS_OPTIONS = [
    { code: '11', label: '已下发', checked: true },
    { code: '100', label: '待处理', checked: true },
    { code: '300', label: '处理中', checked: true },
    { code: '900', label: '已完成', checked: true },
    { code: '999', label: '已关闭', checked: false }
];

// 北京时间的 YYYY-MM-DD（日期筛选默认值）
function todayDateStr() {
    const utcMs = Date.now() + new Date().getTimezoneOffset() * 60000;
    const bj = new Date(utcMs + 8 * 3600000);
    const pad = n => String(n).padStart(2, '0');
    return bj.getFullYear() + '-' + pad(bj.getMonth() + 1) + '-' + pad(bj.getDate());
}
// 昨天（北京时间）
function yesterdayDateStr() {
    const pad = n => String(n).padStart(2, '0');
    const bj = new Date(Date.now() + 8 * 3600000 - 86400000);
    return bj.getUTCFullYear() + '-' + pad(bj.getUTCMonth() + 1) + '-' + pad(bj.getUTCDate());
}

// 补货筛选区（嵌入库存查询弹窗底部）
function replenishFiltersHtml() {
    const today = todayDateStr();
    return `
        <div class="replenish-filters">
            <div class="rp-row">
                <span class="rp-label">需求日期</span>
                <input type="date" class="rp-from" value="${today}">
                <span class="rp-tilde">~</span>
                <input type="date" class="rp-to" value="${today}">
            </div>
            <div class="rp-row">
                <span class="rp-label">状态</span>
                <div class="rp-status">
                    ${REPLENISH_STATUS_OPTIONS.map(o => `<label class="rp-check"><input type="checkbox" value="${o.code}"${o.checked ? ' checked' : ''}><span>${o.label}</span></label>`).join('')}
                </div>
            </div>
            <div class="rp-row rp-actions">
                <button type="button" class="rp-query-btn">查询</button>
            </div>
        </div>
    `;
}

// 绑定补货查询：点击「查询」后才展开结果区
function initReplenishQuery(root, product) {
    if (!root) return;
    const p = product || {};
    const query = String(p.code || p.barcode || '').trim();
    const resultBox = root.querySelector('.replenish-result');
    const queryBtn = root.querySelector('.rp-query-btn');
    if (!query || !resultBox || !queryBtn) return;

    // 同一商品已查询过：直接展示缓存结果，并在底部提供「刷新」按钮
    cacheClearIfOther('replenish', query);
    const cached = cacheGet('replenish', query);
    if (cached) {
        resultBox.style.display = '';
        renderReplenishResult(resultBox, cached.res);
    }

    function runQuery() {
        const from = root.querySelector('.rp-from').value || todayDateStr();
        const to = root.querySelector('.rp-to').value || from;
        const statuses = Array.prototype.map.call(
            root.querySelectorAll('.rp-status input:checked'),
            i => i.value
        );
        resultBox.style.display = '';
        if (from > to) { resultBox.innerHTML = stockEmpty('开始日期不能晚于结束日期'); return Promise.resolve(); }
        if (!statuses.length) { resultBox.innerHTML = stockEmpty('请至少选择一个状态'); return Promise.resolve(); }
        queryBtn.disabled = true;
        setQueryLoading(resultBox, true);
        return fetch(API_BASE + '/products/ums-replenish?input=' + encodeURIComponent(query) +
              '&from=' + encodeURIComponent(from) +
              '&to=' + encodeURIComponent(to) +
              '&status=' + encodeURIComponent(statuses.join(',')), {
            headers: { 'X-Device-Id': deviceAuth.deviceId }
        })
            .then(parseJsonResponse)
            .then(res => {
                setQueryLoading(resultBox, false);
                renderReplenishResult(resultBox, res);
                if (res && res.success !== false) cacheSet('replenish', query, { res: res });
            })
            .catch(err => {
                setQueryLoading(resultBox, false);
                resultBox.innerHTML = stockEmpty('查询失败：' + (err.message || '网络异常'));
            })
            .finally(() => { queryBtn.disabled = false; });
    }

    queryBtn.addEventListener('click', runQuery);
    if (cached) addQueryRefreshButton(root, runQuery);
}

// 渲染补货结果：{success, found, from, to, total, items[]}
function renderReplenishResult(box, res) {
    if (!box) return;
    if (!res || res.success === false) {
        box.innerHTML = stockEmpty((res && res.message) || '查询失败');
        return;
    }
    if (!res.found) {
        box.innerHTML = stockEmpty(res.message || '暂无补货记录');
        return;
    }
    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
        box.innerHTML = stockEmpty('暂无补货记录');
        return;
    }
    const meta = [res.from + ' ~ ' + res.to, '共 ' + (res.total || items.length) + ' 条'].join(' · ');
    box.innerHTML = '<div class="stock-meta">' + escapeHtml(meta) + '</div>' + replenishCards(items);
    const toggle = box.querySelector('.rp-toggle');
    if (toggle) {
        toggle.addEventListener('click', () => {
            const expanded = box.classList.toggle('rp-expanded');
            toggle.textContent = expanded ? '收起其余 ' + (items.length - 1) + ' 条' : '展开其余 ' + (items.length - 1) + ' 条';
        });
    }
}

// 补货单卡片：默认只显示第一条，其余折叠
function replenishCards(list) {
    const arr = list || [];
    const cards = arr.map(it => {
        const from = String(it.fromCabinetCode || '').trim() || '—';
        const to = String(it.toCabinetCode || '').trim() || '—';
        // 已下发的任务尚未执行，没有实际数，展示计划补货量（应补数量）
        const dispatched = String(it.taskStatus || '').trim() === '已下发';
        const qty = replenishQty(dispatched ? it.planQuantity : it.actualQuantity);
        const qtyLabel = dispatched ? '应补数量' : '数量';
        const info = (label, value) => '<div class="rp-info-item">' +
            '<span class="rp-info-label">' + escapeHtml(label) + '</span>' +
            '<span class="rp-info-value">' + escapeHtml(value == null ? '' : String(value)) + '</span>' +
            '</div>';
        return '<div class="rp-card">' +
            '<div class="rp-card-flow">' +
            '<div class="rp-flow-item"><span class="rp-flow-value">' + escapeHtml(from) + '</span><span class="rp-flow-label">补出库位</span></div>' +
            '<div class="rp-flow-item rp-flow-qty"><span class="rp-flow-value">' + escapeHtml(qty || '—') + '</span><span class="rp-flow-label">' + escapeHtml(qtyLabel) + '</span></div>' +
            '<div class="rp-flow-item"><span class="rp-flow-value">' + escapeHtml(to) + '</span><span class="rp-flow-label">补入库位</span></div>' +
            '</div>' +
            '<div class="rp-card-rows">' +
            '<div class="rp-info-row">' + info('操作人', it.drawOperatorName) + '</div>' +
            '<div class="rp-info-row">' + info('任务领取', it.drawTime) + info('任务结束', it.finishTime) + '</div>' +
            '<div class="rp-info-row">' + info('任务状态', it.taskStatus) + info('明细状态', it.umsTaskDetailStatus) + '</div>' +
            '</div>' +
            '</div>';
    }).join('');
    const toggle = arr.length > 1
        ? '<button type="button" class="rp-toggle">展开其余 ' + (arr.length - 1) + ' 条</button>'
        : '';
    return '<div class="replenish-cards">' + cards + '</div>' + toggle;
}

// 补货数量：去掉无意义的 .0（如 22.0 → 22）
function replenishQty(raw) {
    return raw == null ? '' : String(raw).trim().replace(/\.0+$/, '');
}

// ====== 移库查询（嵌入库存查询弹窗底部） ======
// 数据来源：后端 GET /api/products/ums-move-records?input=&from=&to=&fromLoc=&toLoc=&pageNo=&pageSize=

// 移库筛选区（按操作日期，默认最近 3 天；两个日期联动保持 3 天区间；可选移出/移入库位）
function moveFiltersHtml() {
    const to = todayDateStr();
    const from = shiftDateStr(to, -2);
    return `
        <div class="replenish-filters move-filters">
            <div class="rp-row rp-date">
                <span class="rp-label">操作日期</span>
                <input type="date" class="mv-from" value="${from}">
                <span class="rp-tilde">~</span>
                <input type="date" class="mv-to" value="${to}">
            </div>
            <div class="rp-row">
                <span class="rp-label">移出库位</span>
                <input type="text" class="mv-from-loc" placeholder="全部库位">
            </div>
            <div class="rp-row">
                <span class="rp-label">移入库位</span>
                <input type="text" class="mv-to-loc" placeholder="全部库位">
            </div>
            <div class="rp-row rp-actions">
                <button type="button" class="rp-query-btn mv-query-btn">查询</button>
            </div>
        </div>
    `;
}

// 日期字符串（YYYY-MM-DD）加减天数，返回同格式
function shiftDateStr(dateStr, days) {
    const parts = String(dateStr || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(n => isNaN(n))) return todayDateStr();
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    d.setUTCDate(d.getUTCDate() + days);
    const pad = n => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

// 绑定移库查询：点击「查询」后才展开结果区
function initMoveQuery(root, product) {
    if (!root) return;
    const p = product || {};
    const query = String(p.code || p.barcode || '').trim();
    const embed = root.querySelector('.move-embed');
    if (!embed || !query) return;
    const resultBox = embed.querySelector('.move-result');
    const queryBtn = embed.querySelector('.mv-query-btn');
    const fromInput = embed.querySelector('.mv-from');
    const toInput = embed.querySelector('.mv-to');
    const fromLocInput = embed.querySelector('.mv-from-loc');
    const toLocInput = embed.querySelector('.mv-to-loc');
    if (!resultBox || !queryBtn) return;

    // 从「流水查询」点「同档口移库」进来：按该行的时间 + 库位预填并立即查询
    const prefill = (root && root.__prefill) || null;
    if (prefill) {
        if (fromInput) fromInput.value = prefill.from || todayDateStr();
        if (toInput) toInput.value = prefill.to || prefill.from || todayDateStr();
        if (fromLocInput) fromLocInput.value = prefill.fromLoc || '';
        if (toLocInput) toLocInput.value = prefill.toLoc || '';
    }

    // 同一商品已查询过：直接展示缓存结果，并在底部提供「刷新」按钮（预填模式不用旧缓存）
    cacheClearIfOther('move', query);
    const cached = prefill ? null : cacheGet('move', query);
    if (cached) {
        resultBox.style.display = '';
        renderMoveResult(resultBox, cached.res);
    }

    // 以 3 天为一个区间：改开始日期 → 结束=开始+2 天；改结束日期 → 开始=结束-2 天
    if (fromInput && toInput) {
        fromInput.addEventListener('change', () => {
            if (fromInput.value) toInput.value = shiftDateStr(fromInput.value, 2);
        });
        toInput.addEventListener('change', () => {
            if (toInput.value) fromInput.value = shiftDateStr(toInput.value, -2);
        });
    }

    // 库位输入框支持回车查询
    [fromLocInput, toLocInput].forEach(input => {
        if (!input) return;
        input.addEventListener('keydown', e => {
            if (e.key === 'Enter') { e.preventDefault(); queryBtn.click(); }
        });
    });

    function runQuery() {
        const from = (fromInput && fromInput.value) || todayDateStr();
        const to = (toInput && toInput.value) || from;
        const fromLoc = fromLocInput ? fromLocInput.value.trim() : '';
        const toLoc = toLocInput ? toLocInput.value.trim() : '';
        resultBox.style.display = '';
        if (from > to) { resultBox.innerHTML = stockEmpty('开始日期不能晚于结束日期'); return Promise.resolve(); }
        queryBtn.disabled = true;
        setQueryLoading(resultBox, true);
        return fetch(API_BASE + '/products/ums-move-records?input=' + encodeURIComponent(query) +
              '&from=' + encodeURIComponent(from) +
              '&to=' + encodeURIComponent(to) +
              '&fromLoc=' + encodeURIComponent(fromLoc) +
              '&toLoc=' + encodeURIComponent(toLoc), {
            headers: { 'X-Device-Id': deviceAuth.deviceId }
        })
            .then(parseJsonResponse)
            .then(res => {
                setQueryLoading(resultBox, false);
                renderMoveResult(resultBox, res);
                if (res && res.success !== false) cacheSet('move', query, { res: res });
            })
            .catch(err => {
                setQueryLoading(resultBox, false);
                resultBox.innerHTML = stockEmpty('查询失败：' + (err.message || '网络异常'));
            })
            .finally(() => { queryBtn.disabled = false; });
    }

    // 预填模式（从流水「同档口移库」跳进来）：只发 1 次请求。
    // 移出侧没记录时不再自动重查——后端 UMS 接口 3 秒 1 次，连着发会触发「操作过于频繁」，
    // 改为在结果下方给一个「按移入再查」按钮，等 3 秒后才可点，由用户决定是否换侧。
    const MOVE_RETRY_WAIT_MS = 3000;   // 后端 UMS 接口统一 3 秒 1 次，等 3 秒再按不会被限流

    function showMoveRetryHint(box, loc) {
        if (!box || !loc) return;
        const hint = document.createElement('div');
        hint.className = 'move-retry';
        const tip = document.createElement('span');
        tip.className = 'move-retry-tip';
        tip.textContent = '该库位在「移出」侧没有记录';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'move-retry-btn';
        btn.disabled = true;
        let left = Math.round(MOVE_RETRY_WAIT_MS / 1000);
        const paint = function () {
            btn.textContent = '按「移入 ' + loc + '」再查' + (left > 0 ? '（' + left + 's）' : '');
        };
        paint();
        hint.appendChild(tip);
        hint.appendChild(btn);
        box.appendChild(hint);
        const timer = setInterval(function () {
            left -= 1;
            if (left > 0) { paint(); return; }
            clearInterval(timer);
            btn.disabled = false;
            paint();
        }, 1000);
        btn.addEventListener('click', function () {
            if (btn.disabled) return;
            btn.disabled = true;
            if (timer) clearInterval(timer);
            hint.remove();
            if (fromLocInput) fromLocInput.value = '';
            if (toLocInput) toLocInput.value = loc;
            runQuery().then(afterMoveEmpty);
        });
    }

    function showMoveNotice(box, text) {
        if (!box) return;
        const tip = document.createElement('div');
        tip.className = 'move-retry move-retry-only';
        tip.textContent = text;
        box.appendChild(tip);
    }

    // 查完没有记录时：带库位就给明确提示——移出侧 → 可等 3 秒按移入再查；两侧都查过 → 只提示
    function afterMoveEmpty() {
        const empty = !resultBox.querySelector('.move-table');
        if (!empty) return;
        const fromLoc = fromLocInput ? fromLocInput.value.trim() : '';
        const toLoc = toLocInput ? toLocInput.value.trim() : '';
        if (!fromLoc && !toLoc) return;
        resultBox.innerHTML = '';
        if (toLoc) { showMoveNotice(resultBox, '「移出 / 移入」两侧都没有 ' + toLoc + ' 的移库记录'); return; }
        showMoveRetryHint(resultBox, fromLoc);
    }

    function runPrefilledQuery() {
        return runQuery().then(afterMoveEmpty);
    }

    queryBtn.addEventListener('click', function () { runQuery().then(afterMoveEmpty); });
    if (cached) addQueryRefreshButton(root, runQuery);
    if (prefill && prefill.autoRun) runPrefilledQuery();
}

// 渲染移库结果：{success, found, from, to, fromLoc, toLoc, total, items[]}
function renderMoveResult(box, res) {
    if (!box) return;
    if (!res || res.success === false) {
        box.innerHTML = stockEmpty((res && res.message) || '查询失败');
        return;
    }
    if (!res.found) {
        box.innerHTML = stockEmpty(res.message || '暂无移库记录');
        return;
    }
    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
        box.innerHTML = stockEmpty('暂无移库记录');
        return;
    }
    const filterTexts = [];
    if (res.fromLoc) filterTexts.push('移出 ' + res.fromLoc);
    if (res.toLoc) filterTexts.push('移入 ' + res.toLoc);
    const meta = [
        res.from + ' ~ ' + res.to
    ].concat(filterTexts, [
        '共 ' + (res.total || items.length) + ' 条'
    ]).join(' · ');
    box.innerHTML = '<div class="stock-meta">' + escapeHtml(meta) + '</div>' + moveTable(items);
}

// 移库记录列表（表格形式，窄屏横向滚动）
function moveTable(list) {
    const rows = (list || []).map(it => {
        const from = String(it.fromStorageLocationCode || '').trim() || '—';
        const to = String(it.toStorageLocationCode || '').trim() || '—';
        const qty = replenishQty(it.quantity);
        const unit = String(it.inventoryUnit || '').trim();
        const qtyText = qty ? qty + (unit ? ' ' + unit : '') : '—';
        const area = (value) => value
            ? '<div class="move-area">' + escapeHtml(String(value)) + '</div>'
            : '';
        return '<tr>' +
            '<td>' + escapeHtml(from) + area(it.removeFunctionArea) + '</td>' +
            '<td>' + escapeHtml(to) + area(it.moveInFunctionArea) + '</td>' +
            '<td class="num">' + escapeHtml(qtyText) + '</td>' +
            '<td>' + escapeHtml(it.operatorName == null ? '' : String(it.operatorName)) + '</td>' +
            '<td class="num">' + escapeHtml(it.operateTime == null ? '' : String(it.operateTime)) + '</td>' +
            '</tr>';
    }).join('');
    return '<div class="stock-table-wrap">' +
        '<table class="stock-table move-table">' +
        '<thead><tr><th>移出库位</th><th>移入库位</th><th>数量</th><th>操作人</th><th>操作时间</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
        '</table></div>';
}

// ====== 流水查询（嵌入库存查询弹窗底部） ======
// 数据来源：后端 GET /api/products/ums-flow-records?input=&from=&to=&cabinet=&actionType=&orderType=&planOrderType=&pageNo=&pageSize=

// 筛选项（盒马库存枚举接口，静态维护）
// 业务活动类型（inventoryBizType，0=全部）
const FLOW_ACTION_OPTIONS = [
    { code: '0', label: '全部' },
    { code: '1', label: '采购入库' },
    { code: '2', label: '配货出库' },
    { code: '3', label: '配货入库' },
    { code: '4', label: '调拨入库' },
    { code: '5', label: '调拨出库' },
    { code: '6', label: '退仓出库' },
    { code: '7', label: '退仓入库' },
    { code: '8', label: '退供出库' },
    { code: '9', label: '移库' },
    { code: '10', label: '库存调整' },
    { code: '11', label: '销售出库' }
];
// 操作单类型（orderType，数字码）
const FLOW_ORDER_TYPE_OPTIONS = [
    { code: '', label: '全部' },
    { code: '1', label: '收货装箱单' },
    { code: '2', label: '上架单' },
    { code: '3', label: '销售子订单' },
    { code: '4', label: '拣货单明细' },
    { code: '5', label: '上架差异单' },
    { code: '6', label: '归位单' },
    { code: '7', label: '波次单' },
    { code: '8', label: '拣货单' },
    { code: '9', label: '库存占用表' },
    { code: '10', label: '库存调整单' },
    { code: '11', label: '移库单' },
    { code: '12', label: '到货通知单' },
    { code: '13', label: '拣货装箱单' },
    { code: '14', label: '人工任务单' },
    { code: '15', label: '打包单' },
    { code: '16', label: '归位装箱单' },
    { code: '17', label: '退货通知单' },
    { code: '18', label: '退货通知单明细' },
    { code: '19', label: '退货出库单' },
    { code: '20', label: '盘点计划' },
    { code: '21', label: '盘点单' },
    { code: '22', label: '差异复核' },
    { code: '23', label: '移库申请单' },
    { code: '24', label: '调拨单明细' },
    { code: '25', label: '补货单' },
    { code: '26', label: '批次单' },
    { code: '27', label: '质量反馈单' },
    { code: '28', label: '质量反馈单明细' },
    { code: '32', label: '集货装笼' },
    { code: '42', label: '集货装车' },
    { code: '50', label: 'DC移库单' },
    { code: '52', label: '集货单明细' },
    { code: '62', label: '发货单' },
    { code: '63', label: '加工仓分货任务单' },
    { code: '72', label: '分货任务状态' },
    { code: '73', label: '胶框任务单' },
    { code: '74', label: '分货任务单明细' },
    { code: '80', label: '正负冲抵' },
    { code: '82', label: '上架明细流水信息' },
    { code: '85', label: 'AGV补货回传流水信息' },
    { code: '86', label: 'AGV移库回传流水信息' },
    { code: '90', label: '领料任务单' },
    { code: '91', label: '加工任务单' },
    { code: '92', label: '发货单' },
    { code: '93', label: '领料移库明细单' },
    { code: '94', label: 'bom加工单' },
    { code: '95', label: '集货复核' },
    { code: '96', label: '原料转移单-非bom' },
    { code: '98', label: '转品单' },
    { code: '110', label: '库存部门变更单' },
    { code: '120', label: '批发单' },
    { code: '130', label: '团购单' },
    { code: '140', label: '销售逆向单' },
    { code: '150', label: '差异出库单' },
    { code: '160', label: '收发货差异单' },
    { code: '180', label: 'lu包裹' },
    { code: '181', label: 'lu包裹_影响销售' },
    { code: '190', label: '加工上架' },
    { code: '200', label: '退货装箱单' },
    { code: '210', label: '多箱规上架锁定' },
    { code: '220', label: '人工锁定' },
    { code: '230', label: '原地出清同步销售库存锁定' },
    { code: '1066', label: '三江jv回迁处理数据' },
    { code: '1067', label: '开放商家快速入库单据' },
    { code: '12001', label: '上架时差异到货通知单' },
    { code: '12002', label: '上架后差异到货通知单' },
    { code: '999999', label: '释放库存通用单据类型' },
    { code: '9999998', label: '逻辑物理仓库存转换' }
];
// 需求单类型（planOrderType，字符串码；重复 key 保留首个）
const FLOW_PLAN_TYPE_OPTIONS = [
    { code: '', label: '全部' },
    { code: 'EVERYDAY_ADJUSTMENT', label: '每日库调' },
    { code: 'NEGATIVE_INVENOTRY', label: '负库存调整' },
    { code: 'REVERSE', label: '退货库调' },
    { code: 'PRODUCT_TRANSFER_CEREMONY', label: '商转礼' },
    { code: 'PACKAGE_RECIPIENTS', label: '包材领用' },
    { code: 'PRODUCT_STORAGE', label: '成品入库' },
    { code: 'PRODUCTION_CONSUMPTION', label: '生产消耗' },
    { code: 'EVERYDAY_LOSS', label: '日常报损' },
    { code: 'ADMINISTRATIVE_RECIPIENTS', label: '行政领用' },
    { code: 'MARKET', label: '盘点差异' },
    { code: 'DIFFERENCE', label: '上架差异损耗' },
    { code: 'JOINT_GOODS_PUBLISH', label: '联营商品发布' },
    { code: 'RETURN_TO_WAREHOUSE', label: '逆向退仓' },
    { code: 'INVENTORY_INIT', label: '淘鲜达店库存初始化' },
    { code: 'TRY_EAT_RECIPIENTS_ADJUST', label: '试吃领用' },
    { code: 'DEDUCTION', label: '红冲单据' },
    { code: 'ADJUST_MT_USE', label: '联营商领料' },
    { code: 'CUSTOMER_RETURN_ADJUST', label: '客退自动报损' },
    { code: 'STALL', label: '同档口移库' },
    { code: 'ACTIVE', label: '主动移库' },
    { code: 'SUPPLIER_RETURN', label: '退供移库' },
    { code: 'EXCEPTION', label: '异常移库' },
    { code: 'NORMAL', label: '正常移库' },
    { code: 'DEFECITVE', label: '残次移库' },
    { code: 'CUSTOMER_RETURN', label: '客退移库' },
    { code: 'PASSIVE', label: '被动移库' },
    { code: 'ALLOCATE', label: '调拨移库' },
    { code: 'MATERIAL_ACQUISITION', label: '领料移库' },
    { code: 'ADVENT', label: '临期移库' },
    { code: 'EFFECTIVE_CONTROL', label: '效期管控' },
    { code: 'PICK_DIFFERENCE', label: '拣货差异移库' },
    { code: 'COMMON', label: '一般补货' },
    { code: 'URGENT', label: '紧急补货' },
    { code: 'OUTER_TO_INNER', label: '外仓往内仓补货' },
    { code: 'TO_FRONT', label: '后场往前场补货' },
    { code: 'BOM_PROCESS', label: '加工单' },
    { code: 'SALES_ORDER', label: '履约单' },
    { code: 'PICK_OUT_ORDER', label: '配货出库单' },
    { code: 'ALLOCATE_ORDER', label: '调拨出库单' },
    { code: 'RETURN_ORDER', label: '退货单' },
    { code: 'GROUPBUY', label: '团购单' },
    { code: 'WHOLESALE', label: '批发出库' },
    { code: 'DIFF_ORDER', label: '差异单' },
    { code: 'PURCHASE_ORDER', label: '采购单' },
    { code: 'DISTRIBUTE_ORDER', label: '配货单' },
    { code: 'SEND_ORDER', label: '发货单' },
    { code: 'DELIVERY_ORDER', label: '送货单' },
    { code: 'SORT_ORDER', label: '二次分拣单' },
    { code: 'B2B_SEND_ORDER', label: '大仓发货单' },
    { code: 'DIFF_RETURN_ORDER', label: '差异返仓单' },
    { code: 'ASN_ORDER', label: 'ASN单' }
];

function flowSelectOptions(list) {
    return list.map(o => '<option value="' + escapeHtml(o.code) + '">' + escapeHtml(o.label) + '</option>').join('');
}

// 流水筛选区（操作日期默认今天 + 可选库位 + 业务活动 / 操作单 / 需求单类型）
function flowFiltersHtml() {
    const today = todayDateStr();
    return `
        <div class="replenish-filters flow-filters">
            <div class="rp-row rp-date">
                <span class="rp-label">操作日期</span>
                <input type="date" class="fl-from" value="${today}">
                <span class="rp-tilde">~</span>
                <input type="date" class="fl-to" value="${today}">
            </div>
            <div class="rp-row">
                <span class="rp-label">库位</span>
                <input type="text" class="fl-cabinet" placeholder="全部库位">
            </div>
            <div class="rp-row">
                <span class="rp-label">业务活动</span>
                <select class="fl-action">${flowSelectOptions(FLOW_ACTION_OPTIONS)}</select>
            </div>
            <div class="rp-row">
                <span class="rp-label">操作单</span>
                <select class="fl-order-type">${flowSelectOptions(FLOW_ORDER_TYPE_OPTIONS)}</select>
            </div>
            <div class="rp-row">
                <span class="rp-label">需求单</span>
                <select class="fl-plan-type">${flowSelectOptions(FLOW_PLAN_TYPE_OPTIONS)}</select>
            </div>
            <div class="rp-row rp-actions">
                <button type="button" class="rp-query-btn fl-query-btn">查询</button>
            </div>
        </div>
    `;
}

// 绑定流水查询：点击「查询」后才展开结果区
function initFlowQuery(root, product) {
    if (!root) return;
    const p = product || {};
    const query = String(p.code || p.barcode || '').trim();
    const embed = root.querySelector('.flow-embed');
    if (!embed || !query) return;
    const resultBox = embed.querySelector('.flow-result');
    const queryBtn = embed.querySelector('.fl-query-btn');
    const fromInput = embed.querySelector('.fl-from');
    const toInput = embed.querySelector('.fl-to');
    const cabinetInput = embed.querySelector('.fl-cabinet');
    const actionSelect = embed.querySelector('.fl-action');
    const orderSelect = embed.querySelector('.fl-order-type');
    const planSelect = embed.querySelector('.fl-plan-type');
    if (!resultBox) return;

    // 点「同档口移库」：用该行时间 + 库位打开移库查询（自动查询，失败自动换另一侧库位再查）
    resultBox.addEventListener('click', function (e) {
        const btn = e.target && e.target.closest ? e.target.closest('[data-flow-move]') : null;
        if (!btn) return;
        const date = btn.getAttribute('data-flow-date') || todayDateStr();
        const loc = btn.getAttribute('data-flow-loc') || '';
        const old = document.getElementById('__moveModal__');
        if (old && old.parentNode) old.parentNode.removeChild(old);
        openMoveQueryModal(p, [], { from: date, to: date, fromLoc: loc, toLoc: '', autoRun: true });
    });
    if (!queryBtn) return;

    // 同一商品已查询过：直接展示缓存结果，并在底部提供「刷新」按钮
    cacheClearIfOther('flow', query);
    const cached = cacheGet('flow', query);
    if (cached) {
        resultBox.style.display = '';
        renderFlowResult(resultBox, cached.res, p);
    }

    function runQuery() {
        const from = (fromInput && fromInput.value) || todayDateStr();
        const to = (toInput && toInput.value) || from;
        const cabinet = cabinetInput ? cabinetInput.value.trim() : '';
        const actionType = actionSelect ? actionSelect.value : '0';
        const orderType = orderSelect ? orderSelect.value : '';
        const planOrderType = planSelect ? planSelect.value : '';
        resultBox.style.display = '';
        if (from > to) { resultBox.innerHTML = stockEmpty('开始日期不能晚于结束日期'); return Promise.resolve(); }
        queryBtn.disabled = true;
        setQueryLoading(resultBox, true);
        return fetch(API_BASE + '/products/ums-flow-records?input=' + encodeURIComponent(query) +
              '&from=' + encodeURIComponent(from) +
              '&to=' + encodeURIComponent(to) +
              '&cabinet=' + encodeURIComponent(cabinet) +
              '&actionType=' + encodeURIComponent(actionType) +
              '&orderType=' + encodeURIComponent(orderType) +
              '&planOrderType=' + encodeURIComponent(planOrderType), {
            headers: { 'X-Device-Id': deviceAuth.deviceId }
        })
            .then(parseJsonResponse)
            .then(res => {
                setQueryLoading(resultBox, false);
                renderFlowResult(resultBox, res, p);
                if (res && res.success !== false) cacheSet('flow', query, { res: res });
            })
            .catch(err => {
                setQueryLoading(resultBox, false);
                resultBox.innerHTML = stockEmpty('查询失败：' + (err.message || '网络异常'));
            })
            .finally(() => { queryBtn.disabled = false; });
    }

    queryBtn.addEventListener('click', runQuery);
    if (cached) addQueryRefreshButton(root, runQuery);

}

// 渲染流水结果：{success, found, from, to, cabinet, total, hasMore, items[]}
function renderFlowResult(box, res, product) {
    if (!box) return;
    if (!res || res.success === false) {
        box.innerHTML = stockEmpty((res && res.message) || '查询失败');
        return;
    }
    if (!res.found) {
        box.innerHTML = stockEmpty(res.message || '暂无流水记录');
        return;
    }
    const items = Array.isArray(res.items) ? res.items : [];
    if (items.length === 0) {
        box.innerHTML = stockEmpty('暂无流水记录');
        return;
    }
    const total = res.total || items.length;
    const labelOf = (list, code) => {
        const hit = list.find(o => o.code === String(code == null ? '' : code));
        return hit ? hit.label : '';
    };
    const filterTexts = [];
    const actionLabel = labelOf(FLOW_ACTION_OPTIONS, res.actionType || '0');
    if (actionLabel && actionLabel !== '全部') filterTexts.push('业务 ' + actionLabel);
    if (res.orderType) {
        const orderLabel = labelOf(FLOW_ORDER_TYPE_OPTIONS, res.orderType);
        if (orderLabel) filterTexts.push('操作单 ' + orderLabel);
    }
    if (res.planOrderType) {
        const planLabel = labelOf(FLOW_PLAN_TYPE_OPTIONS, res.planOrderType);
        if (planLabel) filterTexts.push('需求单 ' + planLabel);
    }
    const meta = [
        res.from + ' ~ ' + res.to,
        res.cabinet ? '库位 ' + res.cabinet : '全部库位'
    ].concat(filterTexts, [
        '共 ' + total + ' 条' + (res.hasMore ? '（显示前 ' + items.length + ' 条）' : '')
    ]).join(' · ');
    box.innerHTML = '<div class="stock-meta">' + escapeHtml(meta) + '</div>' + flowTable(items, product);
}

// 流水记录列表（表格形式，窄屏横向滚动）
// 流水「操作」列：同档口移库做成可点链接 → 按该行时间 + 库位打开移库查询
function flowActionCell(it, product) {
    const action = String((it && it.actionName) || '').trim();
    const planType = String((it && it.planOrderType) || '').trim();
    const isStall = (planType === 'STALL' || action.indexOf('同档口移库') >= 0) && featureFlags.flowMoveJump !== false;
    const text = escapeHtml(action || '—');
    if (!isStall) return text;
    const date = String((it && it.gmtCreate) || '').slice(0, 10);
    const loc = String((it && it.cabinetCode) || '').trim();
    const label = action || '同档口移库';
    return '<button type="button" class="flow-move-link" data-flow-move="1" data-flow-date="' + escapeHtml(date) +
        '" data-flow-loc="' + escapeHtml(loc) + '" title="按 ' + escapeHtml(date || '当天') +
        (loc ? ' · 库位 ' + escapeHtml(loc) : '') + ' 查询移库">' + escapeHtml(label) + '</button>';
}

function flowTable(list, product) {
    const rows = (list || []).map(it => {
        const qty = Number(it.changeQuantity);
        const qtyText = isNaN(qty) ? '—' : (qty > 0 ? '+' : '') + replenishQty(qty);
        const qtyClass = qty > 0 ? ' flow-plus' : (qty < 0 ? ' flow-minus' : '');
        const balance = replenishQty(it.finalTotalQuantity);
        const cabinet = String(it.cabinetCode || '').trim() || '—';
        return '<tr>' +
            '<td class="num">' + escapeHtml(it.gmtCreate == null ? '' : String(it.gmtCreate)) + '</td>' +
            '<td>' + escapeHtml(cabinet) + '</td>' +
            '<td class="num' + qtyClass + '">' + escapeHtml(qtyText) + '</td>' +
            '<td class="num">' + escapeHtml(balance || '—') + '</td>' +
            '<td>' + flowActionCell(it, product) + '</td>' +
            '<td>' + escapeHtml(it.orderType == null ? '' : String(it.orderType)) + '</td>' +
            '<td>' + escapeHtml(it.auditSourceOrderNo == null ? '' : String(it.auditSourceOrderNo)) + '</td>' +
            '</tr>';
    }).join('');
    return '<div class="stock-table-wrap">' +
        '<table class="stock-table flow-table">' +
        '<thead><tr><th>时间</th><th>库位</th><th>变动</th><th>结存</th><th>操作</th><th>单据类型</th><th>来源单号</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
        '</table></div>';
}

// 未匹配到商品
function renderProductNotFound() {
    dom.productInfo.innerHTML = '<div class="product-not-found">未找到匹配的商品信息</div>';
    hideProductActionButtons();
}

// 条码生成内容切换：'barcode' 用商品条码（输入内容）生成 | 'code' 用商品编码生成（偏好记忆）
let barcodeSourceMode = 'barcode';
try {
    if (localStorage.getItem('__BARCODE_SOURCE__') === 'code') barcodeSourceMode = 'code';
} catch (e) { /* localStorage 不可用时使用默认值 */ }

// 最近一次生成/恢复的上下文 { inputCode, result }，用于切换时重绘条码
let lastGenContext = null;

// 记录本次生成上下文并按当前切换模式重绘条码
function noteGenContext(inputCode, result) {
    lastGenContext = { inputCode: String(inputCode), result: result };
    applyBarcodeSource();
}

// 根据切换模式重绘条码：条码模式=输入的条码内容，编码模式=商品编码
function applyBarcodeSource() {
    if (!dom.barcodeSourceBtn) return;
    if (!lastGenContext || !lastGenContext.result || !lastGenContext.result.product) {
        dom.barcodeSourceBtn.style.display = 'none';
        hideProductActionButtons();
        return;
    }
    const product = lastGenContext.result.product;
    dom.barcodeSourceBtn.style.display = '';
    const useCode = barcodeSourceMode === 'code';
    dom.barcodeSourceBtn.textContent = useCode ? '用商品条码生成' : '用商品编码生成';
    const content = useCode ? String(product.code) : lastGenContext.inputCode;
    drawCode(content);
    if (dom.barcodeCaption) dom.barcodeCaption.textContent = content;
    if (dom.badScanBtn) dom.badScanBtn.style.display = '';
}

// 切换条码生成内容：商品条码 ↔ 商品编码
function toggleBarcodeSource() {
    barcodeSourceMode = barcodeSourceMode === 'code' ? 'barcode' : 'code';
    try { localStorage.setItem('__BARCODE_SOURCE__', barcodeSourceMode); } catch (e) { /* 忽略存储失败 */ }
    applyBarcodeSource();
}

// 绘制条码的具体实现
function drawBarcode(code) {
    try {
        const container = dom.barcodeSvg.parentElement;
        const containerRect = container.getBoundingClientRect();
        const targetHeight = Math.max(30, containerRect.height - 20);

        JsBarcode(dom.barcodeSvg, code, {
            format: "CODE128",
            lineColor: "#000",
            width: 2,
            height: targetHeight,
            displayValue: false,
            fontSize: 26,
            margin: 10,
            background: "#ffffff"
        });

        dom.barcodeSvg.removeAttribute('width');
        dom.barcodeSvg.removeAttribute('height');
        dom.barcodeSvg.setAttribute('preserveAspectRatio', 'xMidYMid slice');

        try {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            const children = dom.barcodeSvg.querySelectorAll('*');
            children.forEach(ch => {
                if (typeof ch.getBBox === 'function') {
                    const b = ch.getBBox();
                    if (b.width || b.height) {
                        minX = Math.min(minX, b.x);
                        minY = Math.min(minY, b.y);
                        maxX = Math.max(maxX, b.x + b.width);
                        maxY = Math.max(maxY, b.y + b.height);
                    }
                }
            });

            if (!isFinite(minX) || !isFinite(minY)) throw new Error('empty bbox');

            const pad = 6;
            const vbX = Math.floor(minX - pad);
            const vbY = Math.floor(minY - pad);
            const vbW = Math.ceil((maxX - minX) + pad * 2);
            const vbH = Math.ceil((maxY - minY) + pad * 2);
            dom.barcodeSvg.setAttribute('viewBox', `${vbX} ${vbY} ${vbW} ${vbH}`);
        } catch (err) {
            const container = dom.barcodeSvg.parentElement;
            const rect = container.getBoundingClientRect();
            dom.barcodeSvg.setAttribute('viewBox', `0 0 ${Math.ceil(rect.width)} ${Math.ceil(rect.height)}`);
        }
    } catch (e) {
        showToast("生成失败，请检查输入内容是否包含非法字符", 'error');
    }
}

// ====== 登录态辅助 ======
function getAdminToken() {
    return readAdminToken();
}
function getAdminTokenExpiresAt() {
    return readAdminTokenExpiresAt();
}
function isLoggedIn() {
    var token = getAdminToken();
    var expiresAt = getAdminTokenExpiresAt();
    return !!token && expiresAt > Date.now();
}

// ====== 登录弹窗 ======
var loginModal = null;
var loginPasswordInput = null;
var rememberLoginCb = null;
var loginConfirmBtn = null;
var loginCancelBtn = null;
var loginModalMsg = null;
var loginCallback = null;

function initLoginModal() {
    loginModal = document.getElementById('loginModal');
    loginPasswordInput = document.getElementById('loginPasswordInput');
    rememberLoginCb = document.getElementById('rememberLogin');
    loginConfirmBtn = document.getElementById('loginConfirmBtn');
    loginCancelBtn = document.getElementById('loginCancelBtn');
    loginModalMsg = document.getElementById('loginModalMsg');
    if (!loginModal) return;

    if (loginConfirmBtn) {
        loginConfirmBtn.addEventListener('click', doLogin);
    }
    if (loginCancelBtn) {
        loginCancelBtn.addEventListener('click', closeLoginModal);
    }
    if (loginPasswordInput) {
        loginPasswordInput.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') doLogin();
        });
    }
    // 点击遮罩空白处关闭登录弹窗
    loginModal.addEventListener('click', function(e) {
        if (e.target === loginModal) closeLoginModal();
    });
}

function openLoginModal(callback) {
    loginCallback = callback || null;
    if (!loginModal) return;
    loginModal.style.display = 'flex';
    if (loginPasswordInput) {
        loginPasswordInput.value = '';
        setTimeout(function() { loginPasswordInput.focus(); }, 50);
    }
    if (rememberLoginCb) {
        rememberLoginCb.checked = !!localStorage.getItem('adminToken');
    }
    if (loginModalMsg) {
        loginModalMsg.textContent = '';
        loginModalMsg.className = 'login-modal-msg';
    }
}

function closeLoginModal() {
    if (loginModal) loginModal.style.display = 'none';
    loginCallback = null;
}

function doLogin() {
    var password = loginPasswordInput ? loginPasswordInput.value.trim() : '';
    if (!password) {
        if (loginModalMsg) {
            loginModalMsg.textContent = '请输入口令';
            loginModalMsg.className = 'login-modal-msg error';
        }
        return;
    }
    if (loginConfirmBtn) {
        loginConfirmBtn.disabled = true;
        loginConfirmBtn.textContent = '登录中...';
    }
    requestAdminLogin(password)
    .then(function(data) {
        if (loginConfirmBtn) {
            loginConfirmBtn.disabled = false;
            loginConfirmBtn.textContent = '登录';
        }
        if (data.success) {
            var remember = !!(rememberLoginCb && rememberLoginCb.checked);
            persistAdminSession(data.token, data.expiresAt, remember);
            if (loginModalMsg) {
                loginModalMsg.textContent = '登录成功';
                loginModalMsg.className = 'login-modal-msg success';
            }
            var cb = loginCallback;
            closeLoginModal();
            if (typeof cb === 'function') cb();
        } else {
            if (loginModalMsg) {
                loginModalMsg.textContent = data.message || '口令错误';
                loginModalMsg.className = 'login-modal-msg error';
            }
        }
    })
    .catch(function() {
        if (loginConfirmBtn) {
            loginConfirmBtn.disabled = false;
            loginConfirmBtn.textContent = '登录';
        }
        if (loginModalMsg) {
            loginModalMsg.textContent = '登录失败，请检查服务连接';
            loginModalMsg.className = 'login-modal-msg error';
        }
    });
}

// ====== 管理链接跳转 ======
function initAdminLink() {
    var link = document.querySelector('a[href="data-management.html"]');
    if (!link) return;
    link.addEventListener('click', function(e) {
        e.preventDefault();
        if (isLoggedIn()) {
            location.href = 'data-management.html';
        } else {
            openLoginModal(function() {
                location.href = 'data-management.html';
            });
        }
    });
}

// --- 历史记录管理 ---
function addToHistory(code, product, relatedBarcodes) {
    const trimmed = String(code).trim();
    const now = new Date();
    const timeStr = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()} ${padZero(now.getHours())}:${padZero(now.getMinutes())}:${padZero(now.getSeconds())}`;

    let relatedBarcodeList = [];
    if (relatedBarcodes && relatedBarcodes.length > 0) {
        relatedBarcodeList = relatedBarcodes.map(p => p.barcode);
    }

    const newItem = {
        id: Date.now(),
        code: trimmed,
        time: timeStr,
        productCode: product ? product.code : null,
        productBarcode: product ? product.barcode : null,
        productName: product ? product.name : null,
        relatedBarcodes: relatedBarcodeList
    };

    historyData = historyData.filter(item => item.code !== trimmed);

    historyData.unshift(newItem);

    if (historyData.length > 20) {
        historyData.length = 20;
    }

    saveToLocalStorage();
    renderHistoryList();
}

function renderHistoryList() {
    dom.historyList.innerHTML = '';

    if (historyData.length === 0) {
        dom.historyList.innerHTML = '<li class="empty-tip">暂无历史记录</li>';
        return;
    }

    historyData.forEach(item => {
        const li = document.createElement('li');
        li.className = 'history-item';

        li.addEventListener('click', () => restoreFromHistory(item.code, item));

        let productHtml = '';
        if (item.productName) {
            const barcodesHtml = item.relatedBarcodes && item.relatedBarcodes.length > 0
                ? `<span class="history-product-barcodes">条码: ${item.relatedBarcodes.join(', ')}</span>`
                : '';
            productHtml = `
                <div class="history-product">
                    <span class="history-product-code">编码: ${item.productCode}</span>
                    ${barcodesHtml}
                    <span class="history-product-name">${item.productName}</span>
                </div>
            `;
        }

        const isZ = isZCode(item.code);
        const zTag = isZ ? '<span class="history-z-tag">折扣码</span>' : '';

        li.innerHTML = `
            <div class="history-info">
                <div style="display:flex;align-items:center;gap:8px;">
                    <span class="history-code">${item.code}</span>
                    ${zTag}
                </div>
                <span class="history-time">${item.time}</span>
                ${productHtml}
            </div>
            <button class="btn-delete-item" data-id="${item.id}">×</button>
        `;

        const deleteBtn = li.querySelector('.btn-delete-item');
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteHistoryItem(item.id);
        });

        dom.historyList.appendChild(li);
    });
}

function restoreFromHistory(code, item) {
    dom.codeInput.value = code;

    if (isZCode(code)) {
        if (dom.barcodeSourceBtn) dom.barcodeSourceBtn.style.display = 'none';
        hideProductActionButtons();
        showZCodeEditor(code);
        return;
    }

    drawCode(code);
    if (dom.barcodeCaption) dom.barcodeCaption.textContent = code;
    if (dom.badScanBtn) dom.badScanBtn.style.display = '';

    if (item && item.productName) {
        if (dom.productNameInput) {
            dom.productNameInput.value = item.productName;
            updateProductNameInputClearBtn();
        }

        const result = {
            type: item.productBarcode === code ? 'barcode' : 'code',
            product: { code: item.productCode, name: item.productName, barcode: item.productBarcode || code },
            relatedBarcodes: item.relatedBarcodes ? item.relatedBarcodes.map(bc => ({ barcode: bc })) : []
        };
        displayProductInfo(result);
        noteGenContext(code, result);
    } else {
        searchProductFromAPI(code).then(result => {
            displayProductInfo(result, code);
            noteGenContext(code, result);
        });
    }
}

function deleteHistoryItem(id) {
    historyData = historyData.filter(item => item.id !== id);
    saveToLocalStorage();
    renderHistoryList();
}

function clearHistory() {
    showConfirmModal({
        title: '清空历史记录',
        message: '确定要清空所有历史记录吗？此操作不可恢复。',
        confirmText: '清空',
        confirmClass: 'btn-danger',
        onConfirm: function() {
            historyData = [];
            saveToLocalStorage();
            renderHistoryList();
        }
    });
}

// ====== Z码编辑弹窗 ======
function showZCodeEditor(zDataOrCode) {
    let zData;
    let originalCode = null;
    if (typeof zDataOrCode === 'string') {
        originalCode = zDataOrCode;
        zData = parseZCode(zDataOrCode);
    } else {
        zData = zDataOrCode;
    }
    if (!zData) {
        showToast('无效的Z码格式', 'error');
        return;
    }

    let currentFormat = zData.format || 'short';
    let currentZData = zData;

    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay zcode-modal-overlay';

    const formatOrder = ['short', 'old', 'new'];

    function getNextFormat() {
        const idx = formatOrder.indexOf(currentFormat);
        return formatOrder[(idx + 1) % formatOrder.length];
    }

    function getFormatLabel(fmt) {
        if (fmt === 'new') return '格式一（2位折扣+重量+7位条码）';
        if (fmt === 'old') return '格式二（2位折扣+13位条码）';
        return '格式三（2位折扣+7位条码）';
    }

    function renderFormats() {
        const isNew = currentFormat === 'new';
        const isShort = currentFormat === 'short';
        const zDataForRender = isNew ? {
            staffId: currentZData.staffId,
            discount: currentZData.discount,
            reserved1: currentZData.reserved1,
            weight: currentZData.weight,
            reserved3: currentZData.reserved3,
            expireMonth: currentZData.expireMonth,
            expireDay: currentZData.expireDay,
            reserved2: currentZData.reserved2,
            productBarcode: currentZData.productBarcode
        } : {
            staffId: currentZData.staffId,
            discount: currentZData.discount,
            reserved1: currentZData.reserved1,
            expireMonth: currentZData.expireMonth,
            expireDay: currentZData.expireDay,
            reserved2: currentZData.reserved2,
            productBarcode: currentZData.productBarcode
        };

        let fieldsHTML;
        if (isNew) {
            fieldsHTML =
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>ID（4位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zStaffId" maxlength="4" value="' + (zDataForRender.staffId || '') + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>折扣（2位）</label>' +
                        '<input type="number" class="zcode-input" id="zDiscount" min="0" max="99" placeholder="80" value="' + zDataForRender.discount + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>占位1（1位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved1" maxlength="1" value="' + (zDataForRender.reserved1 || '') + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>称重重量（4位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zWeight" maxlength="4" placeholder="0449" value="' + (zDataForRender.weight || '') + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>占位2（1位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved3" maxlength="1" value="' + (zDataForRender.reserved3 || '') + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>月份（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zMonth" maxlength="2" placeholder="07" value="' + (zDataForRender.expireMonth || '') + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>日期（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zDay" maxlength="2" placeholder="16" value="' + (zDataForRender.expireDay || '') + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-field">' +
                    '<label>商品条码（7位）</label>' +
                    '<input type="text" inputmode="numeric" class="zcode-input" id="zBarcode" maxlength="7" value="' + (zDataForRender.productBarcode || '') + '">' +
                    '<div class="zcode-product-name" id="zProductName"></div>' +
                '</div>';
        } else if (isShort) {
            fieldsHTML =
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>ID（3位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zStaffId" maxlength="3" value="' + zDataForRender.staffId + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>折扣（2位）</label>' +
                        '<input type="number" class="zcode-input" id="zDiscount" min="0" max="99" placeholder="80" value="' + zDataForRender.discount + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>占位1（1位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved1" maxlength="1" value="' + zDataForRender.reserved1 + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>月份（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zMonth" maxlength="2" placeholder="07" value="' + zDataForRender.expireMonth + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>日期（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zDay" maxlength="2" placeholder="27" value="' + zDataForRender.expireDay + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>占位2（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved2" maxlength="2" value="' + zDataForRender.reserved2 + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-field">' +
                    '<label>商品条码（7位）</label>' +
                    '<input type="text" inputmode="numeric" class="zcode-input" id="zBarcode" maxlength="7" value="' + zDataForRender.productBarcode + '">' +
                    '<div class="zcode-product-name" id="zProductName"></div>' +
                '</div>';
        } else {
            fieldsHTML =
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>ID（3位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zStaffId" maxlength="3" value="' + zDataForRender.staffId + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>折扣（2位）</label>' +
                        '<input type="number" class="zcode-input" id="zDiscount" min="0" max="99" placeholder="60" value="' + zDataForRender.discount + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>占位1（1位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved1" maxlength="1" value="' + zDataForRender.reserved1 + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-row">' +
                    '<div class="zcode-field">' +
                        '<label>月份（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zMonth" maxlength="2" placeholder="07" value="' + zDataForRender.expireMonth + '">' +
                    '</div>' +
                    '<div class="zcode-field">' +
                        '<label>日期（2位）</label>' +
                        '<input type="text" inputmode="numeric" class="zcode-input" id="zDay" maxlength="2" placeholder="26" value="' + zDataForRender.expireDay + '">' +
                    '</div>' +
                '</div>' +
                '<div class="zcode-field">' +
                    '<label>占位2（2-3位）</label>' +
                    '<input type="text" inputmode="numeric" class="zcode-input" id="zReserved2" maxlength="5" value="' + zDataForRender.reserved2 + '">' +
                '</div>' +
                '<div class="zcode-field">' +
                    '<label>商品条码（13位）</label>' +
                    '<input type="text" inputmode="numeric" class="zcode-input" id="zBarcode" maxlength="13" value="' + zDataForRender.productBarcode + '">' +
                    '<div class="zcode-product-name" id="zProductName"></div>' +
                '</div>';
        }

        var initialBuildData;
        if (currentFormat === 'new') {
            initialBuildData = {
                format: 'new',
                staffId: zDataForRender.staffId,
                discount: zDataForRender.discount,
                reserved1: zDataForRender.reserved1,
                weight: zDataForRender.weight,
                reserved3: zDataForRender.reserved3,
                expireMonth: zDataForRender.expireMonth,
                expireDay: zDataForRender.expireDay,
                productBarcode: zDataForRender.productBarcode
            };
        } else if (currentFormat === 'short') {
            initialBuildData = {
                format: 'short',
                staffId: zDataForRender.staffId,
                discount: zDataForRender.discount,
                reserved1: zDataForRender.reserved1,
                expireMonth: zDataForRender.expireMonth,
                expireDay: zDataForRender.expireDay,
                reserved2: zDataForRender.reserved2,
                productBarcode: zDataForRender.productBarcode
            };
        } else {
            initialBuildData = {
                format: 'old',
                staffId: zDataForRender.staffId,
                discount: zDataForRender.discount,
                reserved1: zDataForRender.reserved1,
                expireMonth: zDataForRender.expireMonth,
                expireDay: zDataForRender.expireDay,
                reserved2: zDataForRender.reserved2,
                productBarcode: zDataForRender.productBarcode
            };
        }

        var formatLabel = getFormatLabel(currentFormat);
        var formatBadgeClass = currentFormat === 'new' ? 'format-new' : (currentFormat === 'short' ? 'format-short' : 'format-old');

        overlay.innerHTML =
            '<div class="modal zcode-modal">' +
                // 浏览器自动填充陷阱字段（吸收密码管理器误填充）
                '<input type="text" name="prevent-user" style="display:none" autocomplete="off" tabindex="-1" aria-hidden="true">' +
                '<input type="password" name="prevent-pass" style="display:none" autocomplete="new-password" tabindex="-1" aria-hidden="true">' +
                // 固定头部
                '<header class="zcode-header">' +
                    '<div class="zcode-header-top">' +
                        '<h3>折扣条码编辑</h3>' +
                        '<button class="zcode-close" id="zCloseBtn" title="关闭" aria-label="关闭">×</button>' +
                    '</div>' +
                    '<div class="zcode-format-info">' +
                        '<span class="zcode-format-badge ' + formatBadgeClass + '">' + formatLabel + '</span>' +
                        '<button class="zcode-format-toggle" id="zFormatToggle" title="切换格式">切换格式</button>' +
                    '</div>' +
                '</header>' +
                // 固定预览区
                '<div class="zcode-preview">' +
                    '<div class="zcode-preview-label">生成结果预览</div>' +
                    '<div class="zcode-preview-code" id="zPreviewCode">' + buildZCode(initialBuildData) + '</div>' +
                '</div>' +
                // 可滚动表单区
                '<div class="zcode-body">' +
                    fieldsHTML +
                '</div>' +
                // 固定底部操作栏
                '<footer class="zcode-footer">' +
                    '<button class="btn-modal btn-cancel" id="zCancelBtn">取消</button>' +
                    '<button class="btn-modal btn-confirm" id="zConfirmBtn">生成条码</button>' +
                '</footer>' +
            '</div>';

        document.body.appendChild(overlay);
    }

        function getFormData() {
            if (currentFormat === 'new') {
                return {
                    format: 'new',
                    staffId: document.getElementById('zStaffId').value,
                    discount: parseInt(document.getElementById('zDiscount').value, 10) || 0,
                    reserved1: document.getElementById('zReserved1').value,
                    weight: document.getElementById('zWeight').value,
                    reserved3: document.getElementById('zReserved3').value,
                    expireMonth: document.getElementById('zMonth').value,
                    expireDay: document.getElementById('zDay').value,
                    productBarcode: document.getElementById('zBarcode').value
                };
            }
            if (currentFormat === 'short') {
                return {
                    format: 'short',
                    staffId: document.getElementById('zStaffId').value,
                    discount: parseInt(document.getElementById('zDiscount').value, 10) || 0,
                    reserved1: document.getElementById('zReserved1').value,
                    expireMonth: document.getElementById('zMonth').value,
                    expireDay: document.getElementById('zDay').value,
                    reserved2: document.getElementById('zReserved2').value,
                    productBarcode: document.getElementById('zBarcode').value
                };
            }
            return {
                format: 'old',
                staffId: document.getElementById('zStaffId').value,
                discount: parseInt(document.getElementById('zDiscount').value, 10) || 0,
                reserved1: document.getElementById('zReserved1').value,
                expireMonth: document.getElementById('zMonth').value,
                expireDay: document.getElementById('zDay').value,
                reserved2: document.getElementById('zReserved2').value,
                productBarcode: document.getElementById('zBarcode').value
            };
        }

        function updatePreview() {
            const data = getFormData();
            const code = buildZCode(data);
            document.getElementById('zPreviewCode').textContent = code;
        }

        let barcodeSearchTimer = null;
        function updateProductName() {
            const barcode = document.getElementById('zBarcode').value.trim();
            const nameEl = document.getElementById('zProductName');
            const minLength = currentFormat === 'old' ? 8 : 4;
            if (!barcode || barcode.length < minLength) {
                nameEl.textContent = '';
                nameEl.className = 'zcode-product-name';
                return;
            }
            nameEl.textContent = '查询中...';
            nameEl.className = 'zcode-product-name loading';
            searchProductFromAPI(barcode).then(function(result) {
                if (result.product) {
                    nameEl.textContent = result.product.name;
                    nameEl.className = 'zcode-product-name found';
                } else {
                    nameEl.textContent = '未匹配到商品';
                    nameEl.className = 'zcode-product-name not-found';
                }
            });
        }

        // 所有事件绑定封装为函数，可被 renderFormats 反复调用
        function bindEvents() {
        overlay.querySelector('#zFormatToggle').addEventListener('click', function() {
            currentFormat = getNextFormat();
            if (originalCode) {
                var newParsed;
                if (currentFormat === 'new') {
                    newParsed = parseZCodeNew(originalCode);
                } else if (currentFormat === 'short') {
                    newParsed = parseZCodeShort(originalCode);
                } else {
                    newParsed = parseZCodeOld(originalCode);
                }
                if (newParsed) {
                    currentZData = newParsed;
                }
            }
            renderFormats();
        });

        var fieldIds;
        if (currentFormat === 'new') {
            fieldIds = ['zStaffId', 'zDiscount', 'zReserved1', 'zWeight', 'zReserved3', 'zMonth', 'zDay', 'zBarcode'];
        } else if (currentFormat === 'short') {
            fieldIds = ['zStaffId', 'zDiscount', 'zReserved1', 'zMonth', 'zDay', 'zReserved2', 'zBarcode'];
        } else {
            fieldIds = ['zStaffId', 'zDiscount', 'zReserved1', 'zMonth', 'zDay', 'zReserved2', 'zBarcode'];
        }

        fieldIds.forEach(function(id) {
            var el = overlay.querySelector('#' + id);
            if (el) {
                el.addEventListener('input', function() {
                    updatePreview();
                    if (id === 'zBarcode') {
                        clearTimeout(barcodeSearchTimer);
                        barcodeSearchTimer = setTimeout(updateProductName, 300);
                    }
                });
            }
        });

        if (currentZData.productBarcode) {
            updateProductName();
        }

        overlay.querySelector('#zCancelBtn').addEventListener('click', function() {
            overlay.remove();
        });

        var closeBtn = overlay.querySelector('#zCloseBtn');
        if (closeBtn) {
            closeBtn.addEventListener('click', function() {
                overlay.remove();
            });
        }

        overlay.querySelector('#zConfirmBtn').addEventListener('click', function() {
            const data = getFormData();
            const code = buildZCode(data);

            if (!isZCode(code)) {
                showToast('生成结果不是有效的Z码格式', 'error');
                return;
            }

            const productBarcode = data.productBarcode;

            overlay.remove();
            dom.codeInput.value = code;
            updateInputClearBtn();
            // 折扣码（Z码）同样遵循“二维码”复选框偏好，不再强制按条码出图
            drawCode(code);
            if (dom.barcodeCaption) dom.barcodeCaption.textContent = code;

            searchProductFromAPI(productBarcode).then(function(result) {
                displayProductInfo(result, productBarcode);
                addToHistory(code, result.product, result.relatedBarcodes);
                var name = result.product ? result.product.name : '';
                reportBarcodeGenerated(code, name, 'zcode');
            });
        });

        const firstInput = document.getElementById('zStaffId');
        if (firstInput) firstInput.focus();
        } // end bindEvents

        // 重写 renderFormats，在重建 DOM 后自动绑定事件
        var originalRenderFormats = renderFormats;
        renderFormats = function() {
            originalRenderFormats();
            bindEvents();
        };

        renderFormats();
    }

// --- 本地存储操作 ---
function saveToLocalStorage() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(historyData));
}

function loadHistory() {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
        try {
            historyData = JSON.parse(stored);
            const seen = new Set();
            historyData = historyData.filter(item => {
                if (!item || typeof item.code !== 'string') return false;
                if (seen.has(item.code)) return false;
                seen.add(item.code);
                return true;
            });
        } catch (e) {
            console.error("解析历史数据出错", e);
        }
    }
    renderHistoryList();
}

// --- 工具函数 ---
function padZero(num) {
    return num < 10 ? '0' + num : num;
}

// 从店内码（98/99开头，16位以上）中提取7位商品条码，其他格式返回原始内容
// 注意：各页面实现可能不同，故保留在 app.js 中
function extractProductCode(text) {
    var raw = String(text).trim();
    // 包含字母或其他非数字字符时，直接返回原始内容
    if (!/^\d+$/.test(raw)) {
        return raw;
    }
    // 纯数字时，98/99 开头的店内码（16位以上）：第3-9位是7位商品条码
    if (raw.length >= 16 && (raw.substring(0, 2) === '98' || raw.substring(0, 2) === '99')) {
        return raw.substring(2, 9);
    }
    return raw;
}

// 处理扫码结果（由 scanner.js 中的 onScanSuccess 调用，仅包含页面特有逻辑）
function handleScanResult(text) {
    if (navigator.vibrate) navigator.vibrate(80);
    var raw = String(text || '').trim();
    dom.scanStatus.textContent = '识别成功: ' + raw;
    dom.scanStatus.className = 'scan-status success';

    if (isZCode(raw)) {
        dom.codeInput.value = raw;
        updateInputClearBtn();
        showZCodeEditor(raw);
        return;
    }

    var code = extractProductCode(raw);
    dom.codeInput.value = code;
    updateInputClearBtn();
    generateBarcode();
}
