/**
 * zcode.js - 折扣码（Z码）生成页逻辑
 * 本页面为独立管理员工具：必须登录后才能使用；
 * 主界面（tm.html）通过输入/扫码查看编辑 Z码不受此限制（见 app.js）。
 * 依赖：common.js（API_BASE/showToast/reportPageView/checkVersionUpdate）、zcode-lib.js（isZCode/buildZCode）、JsBarcode
 */

// ====== DOM 引用 ======
var dom = {
    appContainer: document.getElementById('appContainer'),
    loginModal: document.getElementById('loginModal'),
    loginPasswordInput: document.getElementById('loginPasswordInput'),
    rememberLoginCb: document.getElementById('rememberLogin'),
    loginConfirmBtn: document.getElementById('loginConfirmBtn'),
    loginModalMsg: document.getElementById('loginModalMsg'),
    logoutBtn: document.getElementById('logoutBtn'),
    formatBadge: document.getElementById('formatBadge'),
    formatToggle: document.getElementById('formatToggle'),
    fieldsWrap: document.getElementById('fieldsWrap'),
    previewCode: document.getElementById('previewCode'),
    generateBtn: document.getElementById('generateBtn'),
    barcodeSvg: document.getElementById('barcodeSvg'),
    barcodeCaption: document.getElementById('barcodeCaption'),
    copyBtn: document.getElementById('copyBtn'),
    productInfo: document.getElementById('productInfo'),
    qrcodeArea: document.getElementById('qrcodeArea'),
    codeFormatCheck: document.getElementById('codeFormatCheck')
};

// ====== 登录状态（与 stats/data-management 页共用同一套 token 存储） ======
var adminToken = localStorage.getItem('adminToken') || sessionStorage.getItem('adminToken') || '';
var tokenExpiresAt = parseInt(localStorage.getItem('adminTokenExpiresAt') || sessionStorage.getItem('adminTokenExpiresAt')) || 0;
var rememberLogin = !!localStorage.getItem('adminToken');
var STORAGE_KEY = 'barcode_history_v2'; // 与主页共享历史，生成的折扣码也会出现在主页历史中

// ====== 表单状态（切换格式时保留同名字段值） ======
var FORMAT_ORDER = ['short', 'old', 'new'];
var currentFormat = 'short';
var formState = {
    staffId: '', discount: '', reserved1: '',
    weight: '', reserved3: '',
    expireMonth: '', expireDay: '',
    reserved2: '', productBarcode: ''
};

// 各格式字段定义（顺序即展示顺序，rows 决定换行分组）
var FORMAT_DEFS = {
    new: {
        badge: ['format-new', '格式一（2位折扣+重量+7位条码）'],
        rows: [
            [
                { key: 'staffId', label: 'ID（4位）', type: 'text', maxlength: 4 },
                { key: 'discount', label: '折扣（2位）', type: 'number', min: 0, max: 99, ph: '80' },
                { key: 'reserved1', label: '占位1（1位）', type: 'text', maxlength: 1 }
            ],
            [
                { key: 'weight', label: '称重重量（4位）', type: 'text', maxlength: 4, ph: '0449' },
                { key: 'reserved3', label: '占位2（1位）', type: 'text', maxlength: 1 }
            ],
            [
                { key: 'expireMonth', label: '月份（2位）', type: 'text', maxlength: 2, ph: '07' },
                { key: 'expireDay', label: '日期（2位）', type: 'text', maxlength: 2, ph: '16' }
            ]
        ],
        barcodeLabel: '商品条码（7位）',
        barcodeMaxlength: 7,
        barcodeKeys: ['staffId', 'discount', 'reserved1', 'weight', 'reserved3', 'expireMonth', 'expireDay', 'productBarcode']
    },
    short: {
        badge: ['format-short', '格式三（2位折扣+7位条码）'],
        rows: [
            [
                { key: 'staffId', label: 'ID（3位）', type: 'text', maxlength: 3 },
                { key: 'discount', label: '折扣（2位）', type: 'number', min: 0, max: 99, ph: '80' },
                { key: 'reserved1', label: '占位1（1位）', type: 'text', maxlength: 1 }
            ],
            [
                { key: 'expireMonth', label: '月份（2位）', type: 'text', maxlength: 2, ph: '07' },
                { key: 'expireDay', label: '日期（2位）', type: 'text', maxlength: 2, ph: '27' },
                { key: 'reserved2', label: '占位2（2位）', type: 'text', maxlength: 2 }
            ]
        ],
        barcodeLabel: '商品条码（7位）',
        barcodeMaxlength: 7,
        barcodeKeys: ['staffId', 'discount', 'reserved1', 'expireMonth', 'expireDay', 'reserved2', 'productBarcode']
    },
    old: {
        badge: ['format-old', '格式二（2位折扣+13位条码）'],
        rows: [
            [
                { key: 'staffId', label: 'ID（3位）', type: 'text', maxlength: 3 },
                { key: 'discount', label: '折扣（2位）', type: 'number', min: 0, max: 99, ph: '60' },
                { key: 'reserved1', label: '占位1（1位）', type: 'text', maxlength: 1 }
            ],
            [
                { key: 'expireMonth', label: '月份（2位）', type: 'text', maxlength: 2, ph: '07' },
                { key: 'expireDay', label: '日期（2位）', type: 'text', maxlength: 2, ph: '26' }
            ]
        ],
        standalone: [
            { key: 'reserved2', label: '占位2（2-3位）', type: 'text', maxlength: 5 }
        ],
        barcodeLabel: '商品条码（13位）',
        barcodeMaxlength: 13,
        barcodeKeys: ['staffId', 'discount', 'reserved1', 'expireMonth', 'expireDay', 'reserved2', 'productBarcode']
    }
};

function escAttr(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
function escapeHtml(s) {
    return String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function fieldHtml(f) {
    var val = escAttr(formState[f.key]);
    var inputmode = f.type === 'number' ? '' : ' inputmode="numeric"';
    var typeAttr = f.type === 'number' ? 'number" min="' + f.min + '" max="' + f.max + '"' : 'text"';
    var ph = f.ph ? ' placeholder="' + f.ph + '"' : '';
    return '<div class="zcode-field">' +
        '<label>' + f.label + '</label>' +
        '<input type="' + typeAttr + inputmode + ' class="zcode-input" id="z_' + f.key +
            '" maxlength="' + f.maxlength + '"' + ph + ' value="' + val + '">' +
    '</div>';
}

// ====== 渲染字段表单 ======
function renderFields() {
    var def = FORMAT_DEFS[currentFormat];
    var html = '';
    def.rows.forEach(function(row) {
        html += '<div class="zcode-row">' + row.map(fieldHtml).join('') + '</div>';
    });
    (def.standalone || []).forEach(function(f) {
        html += fieldHtml(f);
    });
    html += '<div class="zcode-field">' +
        '<label>' + def.barcodeLabel + '</label>' +
        '<input type="text" inputmode="numeric" class="zcode-input" id="z_productBarcode" maxlength="' + def.barcodeMaxlength + '" value="' + escAttr(formState.productBarcode) + '">' +
        '<div class="zcode-product-name" id="zProductName"></div>' +
    '</div>';
    dom.fieldsWrap.innerHTML = html;

    // 徽章
    dom.formatBadge.className = 'zcode-format-badge ' + def.badge[0];
    dom.formatBadge.textContent = def.badge[1];

    bindFieldEvents();
    updatePreview();
    if (formState.productBarcode) updateProductName();
}

// 从 DOM 收集字段值到 formState
function syncState() {
    Object.keys(formState).forEach(function(key) {
        var el = document.getElementById('z_' + key);
        if (el) formState[key] = el.value;
    });
}

// 按当前格式生成 buildZCode 所需数据
function getBuildData() {
    syncState();
    var data = { format: currentFormat };
    FORMAT_DEFS[currentFormat].barcodeKeys.forEach(function(key) {
        data[key] = key === 'discount' ? (parseInt(formState.discount, 10) || 0) : formState[key];
    });
    return data;
}

function updatePreview() {
    dom.previewCode.textContent = buildZCode(getBuildData());
}

// ====== 商品名称匹配 ======
var barcodeSearchTimer = null;
function updateProductName() {
    var barcodeEl = document.getElementById('z_productBarcode');
    var nameEl = document.getElementById('zProductName');
    if (!barcodeEl || !nameEl) return;
    var barcode = barcodeEl.value.trim();
    var minLength = currentFormat === 'old' ? 8 : 4;
    if (!barcode || barcode.length < minLength) {
        nameEl.textContent = '';
        nameEl.className = 'zcode-product-name';
        return;
    }
    nameEl.textContent = '查询中...';
    nameEl.className = 'zcode-product-name loading';
    searchProductByBarcode(barcode).then(function(result) {
        if (result.product) {
            nameEl.textContent = result.product.name;
            nameEl.className = 'zcode-product-name found';
        } else {
            nameEl.textContent = '未匹配到商品';
            nameEl.className = 'zcode-product-name not-found';
        }
    });
}

function searchProductByBarcode(input) {
    return fetch(API_BASE + '/products/query?input=' + encodeURIComponent(input))
        .then(function(r) { return r.json(); })
        .then(function(result) {
            if (result.found) {
                return {
                    product: result.product,
                    relatedBarcodes: (result.relatedBarcodes || []).map(function(bc) { return { barcode: bc }; })
                };
            }
            return { product: null, relatedBarcodes: [] };
        })
        .catch(function() { return { product: null, relatedBarcodes: [] }; });
}

function bindFieldEvents() {
    var inputs = dom.fieldsWrap.querySelectorAll('.zcode-input');
    inputs.forEach(function(el) {
        el.addEventListener('input', function() {
            syncState();
            updatePreview();
            if (el.id === 'z_productBarcode') {
                clearTimeout(barcodeSearchTimer);
                barcodeSearchTimer = setTimeout(updateProductName, 300);
            }
        });
    });
    var first = dom.fieldsWrap.querySelector('.zcode-input');
    if (first) first.focus();
}

// ====== 生成条码 ======
function padZero(n) { return n < 10 ? '0' + n : '' + n; }

function drawBarcode(code) {
    try {
        JsBarcode(dom.barcodeSvg, code, {
            format: 'CODE128',
            lineColor: '#000',
            width: 2,
            height: 90,
            displayValue: false,
            margin: 8,
            background: '#ffffff'
        });
    } catch (e) {
        showToast('生成失败，请检查输入内容', 'error');
    }
}

// 按用户选择的类型绘制：条码(svg) ↔ 二维码(qrcodeArea)
function showBarcodeAreaOnly() {
    if (dom.qrcodeArea) dom.qrcodeArea.style.display = 'none';
    if (dom.barcodeSvg) dom.barcodeSvg.style.display = '';
}
function showQrAreaOnly() {
    if (dom.qrcodeArea) dom.qrcodeArea.style.display = 'block';
    if (dom.barcodeSvg) dom.barcodeSvg.style.display = 'none';
}
function drawCode(content) {
    if (getCodeFormatDefault() === 'qrcode' && dom.qrcodeArea) {
        if (drawQrCode(dom.qrcodeArea, content)) {
            showQrAreaOnly();
            return;
        }
        setCodeFormatDefault('barcode');
        refreshCodeFormatCheck();
        if (typeof showToast === 'function') showToast('二维码组件未加载，已切换为条码', 'warning');
    }
    showBarcodeAreaOnly();
    drawBarcode(content);
}

// 点击分段切换时，用上次的内容按新类型重绘
window.__codeFormatChanged__ = function () {
    var content = dom.barcodeCaption ? dom.barcodeCaption.textContent : '';
    if (content) drawCode(content);
};

function renderProductInfo(result) {
    if (!dom.productInfo) return;
    if (result.product) {
        var barcodesHtml = '';
        if (result.relatedBarcodes && result.relatedBarcodes.length > 0) {
            var barcodes = result.relatedBarcodes.map(function(p) { return p.barcode; }).join(', ');
            barcodesHtml =
                '<div class="product-item"><span class="product-label">商品条码：</span>' +
                '<span class="product-value product-barcode">' + escapeHtml(barcodes) + '</span></div>';
        }
        dom.productInfo.innerHTML =
            '<div class="product-item"><span class="product-label">商品编码：</span>' +
                '<span class="product-value product-code">' + escapeHtml(result.product.code) + '</span></div>' +
            barcodesHtml +
            '<div class="product-item"><span class="product-label">商品名称：</span>' +
                '<span class="product-value product-name">' + escapeHtml(result.product.name) + '</span></div>';
    } else {
        dom.productInfo.innerHTML = '<div class="product-not-found">未找到匹配的商品信息</div>';
    }
}

// 写入与主页共享的本地历史（在主页点击该历史可直接打开编辑，不受登录限制）
function addToSharedHistory(code, product, relatedBarcodes) {
    var now = new Date();
    var timeStr = now.getFullYear() + '/' + (now.getMonth() + 1) + '/' + now.getDate() + ' ' +
        padZero(now.getHours()) + ':' + padZero(now.getMinutes()) + ':' + padZero(now.getSeconds());
    var related = (relatedBarcodes || []).map(function(p) { return p.barcode; });
    var item = {
        id: Date.now(),
        code: String(code).trim(),
        time: timeStr,
        productCode: product ? product.code : null,
        productBarcode: product ? product.barcode : null,
        productName: product ? product.name : null,
        relatedBarcodes: related
    };
    var list = [];
    try {
        var stored = localStorage.getItem(STORAGE_KEY);
        if (stored) list = JSON.parse(stored) || [];
    } catch (e) { list = []; }
    list = list.filter(function(x) { return x && x.code !== item.code; });
    list.unshift(item);
    if (list.length > 20) list.length = 20;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch (e) {}
}

function reportBarcodeGenerated(barcode, name) {
    try {
        fetch(API_BASE + '/stats/barcode', {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ barcode: barcode || '', name: name || '', type: 'zcode' })
        }).catch(function() {});
    } catch (e) {}
}

function handleGenerate() {
    if (!isLoggedIn()) {
        showLoginModal();
        return;
    }
    var data = getBuildData();
    var code = buildZCode(data);
    if (!isZCode(code)) {
        showToast('生成结果不是有效的Z码格式，请检查字段', 'error');
        return;
    }

    drawCode(code);
    dom.barcodeCaption.textContent = code;
    dom.copyBtn.style.display = '';

    var productBarcode = data.productBarcode;
    searchProductByBarcode(productBarcode).then(function(result) {
        renderProductInfo(result);
        addToSharedHistory(code, result.product, result.relatedBarcodes);
        var name = result.product ? result.product.name : '';
        reportBarcodeGenerated(code, name);
    });
    showToast('折扣码已生成', 'success');
}

function handleCopy() {
    var code = dom.barcodeCaption.textContent || '';
    if (!code) return;
    var done = function() { showToast('条码已复制', 'success'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).then(done).catch(function() { fallbackCopy(code, done); });
    } else {
        fallbackCopy(code, done);
    }
}
function fallbackCopy(text, done) {
    try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
    } catch (e) { showToast('复制失败', 'error'); }
}

// ====== 鉴权 ======
function isLoggedIn() {
    return !!(adminToken && tokenExpiresAt > Date.now());
}

function getAuthStorage() {
    return rememberLogin ? localStorage : sessionStorage;
}

function showApp() {
    dom.appContainer.style.display = '';
    dom.loginModal.style.display = 'none';
    renderFields();
}

function showLoginModal() {
    dom.appContainer.style.display = 'none';
    dom.loginModal.style.display = 'flex';
    dom.loginPasswordInput.value = '';
    dom.loginModalMsg.textContent = '';
    dom.loginModalMsg.className = 'login-modal-msg';
    if (dom.rememberLoginCb) dom.rememberLoginCb.checked = rememberLogin;
    setTimeout(function() { dom.loginPasswordInput.focus(); }, 50);
}

function doLogin() {
    var password = dom.loginPasswordInput.value.trim();
    if (!password) {
        dom.loginModalMsg.textContent = '请输入口令';
        dom.loginModalMsg.className = 'login-modal-msg error';
        return;
    }
    dom.loginConfirmBtn.disabled = true;
    dom.loginConfirmBtn.textContent = '登录中...';
    fetch(API_BASE + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: password })
    })
    .then(function(r) { return r.json().catch(function() { return { success: false, message: '登录失败' }; }); })
    .then(function(data) {
        dom.loginConfirmBtn.disabled = false;
        dom.loginConfirmBtn.textContent = '登录';
        if (data.success) {
            adminToken = data.token;
            tokenExpiresAt = data.expiresAt;
            rememberLogin = !!(dom.rememberLoginCb && dom.rememberLoginCb.checked);
            var storage = getAuthStorage();
            storage.setItem('adminToken', data.token);
            storage.setItem('adminTokenExpiresAt', String(data.expiresAt));
            dom.loginModalMsg.textContent = '登录成功';
            dom.loginModalMsg.className = 'login-modal-msg success';
            showToast('登录成功', 'success');
            setTimeout(showApp, 300);
        } else {
            dom.loginModalMsg.textContent = data.message || '口令错误';
            dom.loginModalMsg.className = 'login-modal-msg error';
        }
    })
    .catch(function() {
        dom.loginConfirmBtn.disabled = false;
        dom.loginConfirmBtn.textContent = '登录';
        dom.loginModalMsg.textContent = '登录失败，请检查服务连接';
        dom.loginModalMsg.className = 'login-modal-msg error';
    });
}

function doLogout() {
    fetch(API_BASE + '/auth/logout', {
        method: 'POST',
        headers: { 'X-Admin-Token': adminToken }
    }).catch(function() {});
    adminToken = '';
    tokenExpiresAt = 0;
    rememberLogin = false;
    sessionStorage.removeItem('adminToken');
    sessionStorage.removeItem('adminTokenExpiresAt');
    localStorage.removeItem('adminToken');
    localStorage.removeItem('adminTokenExpiresAt');
    showToast('已登出', 'success');
    showLoginModal();
}

// 本地已有 token 时用 session 接口校验；网络失败则按本地有效期放行（与其他页策略一致）
function verifyAndEnter() {
    if (!isLoggedIn()) {
        showLoginModal();
        return;
    }
    fetch(API_BASE + '/auth/session', {
        headers: { 'X-Admin-Token': adminToken }
    })
    .then(function(r) { return r.json(); })
    .then(function(data) {
        if (data && data.loggedIn) {
            showApp();
        } else {
            adminToken = '';
            tokenExpiresAt = 0;
            sessionStorage.removeItem('adminToken');
            sessionStorage.removeItem('adminTokenExpiresAt');
            localStorage.removeItem('adminToken');
            localStorage.removeItem('adminTokenExpiresAt');
            showLoginModal();
        }
    })
    .catch(function() {
        // 离线/跨域异常：本地 token 未过期即放行，后续接口 401 再兜底
        showApp();
    });
}

// ====== 初始化 ======
document.addEventListener('DOMContentLoaded', function() {
    dom.formatToggle.addEventListener('click', function() {
        syncState();
        var idx = FORMAT_ORDER.indexOf(currentFormat);
        currentFormat = FORMAT_ORDER[(idx + 1) % FORMAT_ORDER.length];
        renderFields();
    });
    dom.generateBtn.addEventListener('click', handleGenerate);
    dom.copyBtn.addEventListener('click', handleCopy);
    dom.logoutBtn.addEventListener('click', doLogout);
    dom.loginConfirmBtn.addEventListener('click', doLogin);
    dom.loginPasswordInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') doLogin();
    });

    reportPageView();
    reportVisitor();
    checkVersionUpdate();
    initCodeFormatCheck();

    verifyAndEnter();
});
