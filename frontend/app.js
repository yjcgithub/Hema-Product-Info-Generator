﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿﻿// --- 常量与状态管理 ---
const STORAGE_KEY = 'barcode_history_v2';
let historyData = [];

// 功能开关（由 /api/features 加载，默认开启；关闭后首页隐藏对应入口）
let featureFlags = { stockQuery: true, replenishQuery: true };

function loadFeatureFlags() {
    fetch(API_BASE + '/features')
        .then(r => r.json())
        .then(res => {
            if (!res || !res.success || !res.data) return;
            featureFlags.stockQuery = res.data.stockQuery !== false;
            featureFlags.replenishQuery = res.data.replenishQuery !== false;
            if (!featureFlags.stockQuery && dom.stockQueryBtn) {
                dom.stockQueryBtn.style.display = 'none';
                dom.stockQueryBtn.onclick = null;
            }
        })
        .catch(() => {});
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
    stockQueryBtn: document.getElementById('stockQueryBtn'),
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

    searchProductFromAPI(code).then(result => {
        displayProductInfo(result, code);
        noteGenContext(code, result);
        addToHistory(code, result.product, result.relatedBarcodes);
        var name = result.product ? result.product.name : '';
        reportBarcodeGenerated(code, name, 'standard');
    });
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

// 条码区操作按钮（「库存查询」）：有商品且功能开启时显示并绑定当前商品
function setProductActionButtons(result) {
    const hasProduct = !!(result && result.product);
    const enabled = hasProduct && featureFlags.stockQuery;
    if (dom.stockQueryBtn) {
        dom.stockQueryBtn.style.display = enabled ? '' : 'none';
        dom.stockQueryBtn.onclick = null;
        if (enabled) {
            dom.stockQueryBtn.onclick = () => openStockQueryModal(result.product, result.relatedBarcodes);
        }
    }
}

function hideProductActionButtons() {
    if (!dom.stockQueryBtn) return;
    dom.stockQueryBtn.style.display = 'none';
    dom.stockQueryBtn.onclick = null;
}

// ====== 库存查询：条码区「库存查询」按钮 → 弹窗展示 ======
// 数据来源：后端 GET /api/products/ums-stock?input=<商品编码或条码>
function openStockQueryModal(product, relatedBarcodes) {
    const p = product || {};
    const code = String(p.code == null ? '' : p.code).trim();
    const relatedList = Array.isArray(relatedBarcodes)
        ? relatedBarcodes.map(x => String((x && x.barcode) || x || '').trim()).filter(Boolean)
        : [];
    const barcode = String(p.barcode || relatedList[0] || '').trim();
    // 顶部「商品条码」最多显示 2 个（本商品条码优先，其次同编码的关联条码）
    const shownBarcodes = [];
    [barcode].concat(relatedList).forEach(b => {
        if (b && shownBarcodes.indexOf(b) < 0 && shownBarcodes.length < 2) shownBarcodes.push(b);
    });
    const name = String(p.name == null ? '' : p.name).trim();
    const deptName = String(p.deptName == null ? '' : p.deptName).trim();
    const query = code || barcode;
    if (!query) {
        showToast('缺少商品编码/条码，无法查询库存', 'error');
        return;
    }
    if (document.getElementById('__stockModal__')) return;

    const overlay = document.createElement('div');
    overlay.id = '__stockModal__';
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
        <div class="modal stock-modal">
            <h3>库存查询</h3>
            <div class="modal-body">
                <div class="stock-product">
                    ${code ? `<div class="product-item"><span class="product-label">商品编码：</span><span class="product-value product-code">${escapeHtml(code)}</span></div>` : ''}
                    ${shownBarcodes.length ? `<div class="product-item"><span class="product-label">商品条码：</span><span class="product-value product-barcode">${escapeHtml(shownBarcodes.join(', '))}</span></div>` : ''}
                    ${name ? `<div class="product-item"><span class="product-label">商品名称：</span><span class="product-value product-name">${escapeHtml(name)}</span></div>` : ''}
                </div>
                <div class="stock-result">正在查询…</div>
                ${featureFlags.replenishQuery ? `
                <div class="replenish-embed">
                    <div class="replenish-embed-title">补货查询</div>
                    ${replenishFiltersHtml()}
                    <div class="replenish-result" style="display:none;"></div>
                </div>` : ''}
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
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', onEsc);

    const resultBox = overlay.querySelector('.stock-result');
    fetch(API_BASE + '/products/ums-stock?input=' + encodeURIComponent(query))
        .then(parseJsonResponse)
        .then(res => renderStockResult(resultBox, res, deptName))
        .catch(error => {
            resultBox.innerHTML = '<div class="stock-empty">查询失败：' + escapeHtml(error.message || '网络异常') + '</div>';
        });

    // 补货查询直接嵌在库存弹窗底部，点击「查询」后再展开结果（功能关闭时不渲染）
    if (featureFlags.replenishQuery) initReplenishQuery(overlay, p);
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

    queryBtn.addEventListener('click', () => {
        const from = root.querySelector('.rp-from').value || todayDateStr();
        const to = root.querySelector('.rp-to').value || from;
        const statuses = Array.prototype.map.call(
            root.querySelectorAll('.rp-status input:checked'),
            i => i.value
        );
        resultBox.style.display = '';
        if (from > to) { resultBox.innerHTML = stockEmpty('开始日期不能晚于结束日期'); return; }
        if (!statuses.length) { resultBox.innerHTML = stockEmpty('请至少选择一个状态'); return; }
        queryBtn.disabled = true;
        resultBox.innerHTML = '正在查询…';
        fetch(API_BASE + '/products/ums-replenish?input=' + encodeURIComponent(query) +
              '&from=' + encodeURIComponent(from) +
              '&to=' + encodeURIComponent(to) +
              '&status=' + encodeURIComponent(statuses.join(',')))
            .then(parseJsonResponse)
            .then(res => renderReplenishResult(resultBox, res))
            .catch(err => { resultBox.innerHTML = stockEmpty('查询失败：' + (err.message || '网络异常')); })
            .finally(() => { queryBtn.disabled = false; });
    });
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
