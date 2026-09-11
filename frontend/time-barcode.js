const STORAGE_KEY = 'time_barcode_history_v1';
let historyData = [];

let currentProduct = null;

// EAN/UPC 模10校验码计算（与 weight-barcode 一致）
function calculateCheckDigit(digits) {
    let sum = 0;
    const len = digits.length;
    for (let i = 0; i < len; i++) {
        const digit = parseInt(digits[len - 1 - i], 10);
        if (i % 2 === 0) {
            sum += digit * 3;
        } else {
            sum += digit * 1;
        }
    }
    const mod = sum % 10;
    return mod === 0 ? 0 : 10 - mod;
}

// 生成带时间的条码
// 格式: 98 + 商品条码(7) + 日期(4, MMDD) + 随机数(2) + 校验码(1) = 16位
function generateTimeBarcode(productBarcode, dateStr, randomStr) {
    const pb = String(productBarcode).trim();

    if (pb.length !== 7 || !/^\d{7}$/.test(pb)) {
        return { error: '商品条码必须是7位数字' };
    }

    const ds = String(dateStr).trim();
    if (ds.length !== 4 || !/^\d{4}$/.test(ds)) {
        return { error: '日期必须是4位数字（MMDD格式）' };
    }

    const rs = String(randomStr).trim();
    if (rs.length !== 2 || !/^\d{2}$/.test(rs)) {
        return { error: '随机码必须是2位数字' };
    }

    const prefix = '98';
    const first15 = prefix + pb + ds + rs;
    const checkDigit = calculateCheckDigit(first15);
    const fullBarcode = first15 + checkDigit;

    return {
        productBarcode: pb,
        dateStr: ds,
        randomStr: rs,
        checkDigit: checkDigit,
        fullBarcode: fullBarcode
    };
}

// 生成2位随机数
function generateRandomCode() {
    return String(Math.floor(Math.random() * 100)).padStart(2, '0');
}

// DOM 引用
const dom = {
    productNameInput: document.getElementById('productNameInput'),
    productClearBtn: document.getElementById('productClearBtn'),
    productDropdown: document.getElementById('productDropdown'),
    barcodeDropdown: document.getElementById('barcodeDropdown'),
    productBarcodeInput: document.getElementById('productBarcodeInput'),
    productBarcodeClearBtn: document.getElementById('productBarcodeClearBtn'),
    dateInput: document.getElementById('dateInput'),
    dateClearBtn: document.getElementById('dateClearBtn'),
    datePicker: document.getElementById('datePicker'),
    datePickerWrap: document.getElementById('datePickerWrap'),
    randomInput: document.getElementById('randomInput'),
    randomClearBtn: document.getElementById('randomClearBtn'),
    generateRandomBtn: document.getElementById('generateRandomBtn'),
    generateBtn: document.getElementById('generateBtn'),
    barcodeSvg: document.getElementById('barcodeSvg'),
    barcodeCaption: document.getElementById('barcodeCaption'),
    infoProductName: document.getElementById('infoProductName'),
    infoProductBarcode: document.getElementById('infoProductBarcode'),
    infoDate: document.getElementById('infoDate'),
    infoRandom: document.getElementById('infoRandom'),
    infoCheckDigit: document.getElementById('infoCheckDigit'),
    historyList: document.getElementById('historyList'),
    clearBtn: document.getElementById('clearBtn'),
    scanBtn: document.getElementById('scanBtn'),
    scanModal: document.getElementById('scanModal'),
    scanVideo: document.getElementById('scanVideo'),
    scanCloseBtn: document.getElementById('scanCloseBtn'),
    scanStatus: document.getElementById('scanStatus'),
    scanTorchBtn: document.getElementById('scanTorchBtn'),
    scanZoomBtn: document.getElementById('scanZoomBtn'),
    scanCaptureBtn: document.getElementById('scanCaptureBtn'),
    scanEngineBtn: document.getElementById('scanEngineBtn'),
    qrcodeArea: document.getElementById('qrcodeArea'),
    codeFormatCheck: document.getElementById('codeFormatCheck')
};

document.addEventListener('DOMContentLoaded', function () {
    loadHistory();
    bindEvents();
    const now = new Date();
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    dom.dateInput.value = mm + dd;
    updateDateClearBtn();
    dom.randomInput.value = generateRandomCode();
    updateRandomClearBtn();
    updateDatePickerHint();
    checkVersionUpdate();
    reportPageView();
    reportVisitor();
    initCodeFormatCheck();
});

// 从 API 搜索商品名称（散称商品）
function searchProductsByNameFromAPI(keyword) {
    return fetch(API_BASE + '/products/search?keyword=' + encodeURIComponent(keyword) + '&limit=20')
        .then(response => response.json())
        .then(result => result.data || [])
        .catch(error => {
            console.error('API 搜索失败', error);
            return [];
        });
}

// 从 API 查询商品（条码或编码）（散称商品）
function searchProductFromAPI(input) {
    return fetch(API_BASE + '/products/query?input=' + encodeURIComponent(input))
        .then(response => response.json())
        .then(result => {
            if (result.found) {
                return {
                    type: result.type,
                    product: result.product,
                    relatedBarcodes: result.relatedBarcodes || []
                };
            }
            return { type: null, product: null, relatedBarcodes: [] };
        })
        .catch(error => {
            console.error('API 查询失败', error);
            return { type: null, product: null, relatedBarcodes: [] };
        });
}

// 显示商品名称搜索下拉菜单
function showProductDropdown(products) {
    if (!dom.productDropdown) return;

    if (products.length === 0) {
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
}

function selectProduct(code, barcode, name) {
    currentProduct = { code, barcode, name };
    dom.productNameInput.value = name;

    const shortBarcode = String(barcode).trim().substring(0, 7);
    dom.productBarcodeInput.value = shortBarcode;

    if (dom.productDropdown) {
        dom.productDropdown.style.display = 'none';
    }

    updateProductClearBtn();
    updateProductBarcodeClearBtn();
    generateBarcode();
}

// 按条码/编码模糊搜索商品（散称商品）
function searchByBarcodeFromAPI(keyword) {
    return fetch(API_BASE + '/products/search-barcode?keyword=' + encodeURIComponent(keyword) + '&limit=20')
        .then(response => response.json())
        .then(result => result.data || [])
        .catch(error => {
            console.error('API 条码搜索失败', error);
            return [];
        });
}

function showBarcodeDropdown(products) {
    if (!dom.barcodeDropdown) return;

    if (products.length === 0) {
        dom.barcodeDropdown.innerHTML = '';
        dom.barcodeDropdown.style.display = 'none';
        return;
    }

    const keyword = dom.productBarcodeInput.value.trim();
    let html = '';
    products.forEach((product, index) => {
        const shortBarcode = String(product.barcode).trim().substring(0, 7);
        html += `
            <div class="product-dropdown-item barcode-item" data-code="${product.code}" data-barcode="${product.barcode}" data-name="${product.name}" style="animation-delay: ${index * 0.05}s">
                <div class="barcode-item-top">
                    <span class="barcode-item-barcode">${highlightKeyword(shortBarcode, keyword)}</span>
                    <span class="barcode-item-code">${highlightKeyword(product.code, keyword)}</span>
                </div>
                <div class="barcode-item-name">${product.name}</div>
            </div>
        `;
    });

    dom.barcodeDropdown.innerHTML = html;
    dom.barcodeDropdown.style.display = 'block';

    dom.barcodeDropdown.querySelectorAll('.product-dropdown-item').forEach(item => {
        item.addEventListener('click', function() {
            const barcode = this.getAttribute('data-barcode');
            const name = this.getAttribute('data-name');
            const code = this.getAttribute('data-code');

            currentProduct = { code, barcode, name };
            const shortBarcode = String(barcode).trim().substring(0, 7);
            dom.productBarcodeInput.value = shortBarcode;
            dom.barcodeDropdown.style.display = 'none';
            updateProductBarcodeClearBtn();
            if (dom.productNameInput) {
                dom.productNameInput.value = name;
                updateProductClearBtn();
            }
            generateBarcode();
        });
    });
}

function updateProductClearBtn() {
    if (!dom.productClearBtn) return;
    const hasValue = dom.productNameInput.value && dom.productNameInput.value.trim().length > 0;
    if (hasValue) dom.productClearBtn.classList.remove('hidden');
    else dom.productClearBtn.classList.add('hidden');
}

function updateProductBarcodeClearBtn() {
    if (!dom.productBarcodeClearBtn) return;
    const hasValue = dom.productBarcodeInput.value && dom.productBarcodeInput.value.trim().length > 0;
    if (hasValue) dom.productBarcodeClearBtn.classList.remove('hidden');
    else dom.productBarcodeClearBtn.classList.add('hidden');
}

function updateDateClearBtn() {
    if (!dom.dateClearBtn) return;
    const hasValue = dom.dateInput.value && dom.dateInput.value.trim().length > 0;
    if (hasValue) dom.dateClearBtn.classList.remove('hidden');
    else dom.dateClearBtn.classList.add('hidden');
}

// 更新日期选择控件提示文字状态
function updateDatePickerHint() {
    if (!dom.datePicker || !dom.datePickerWrap) return;
    if (dom.datePicker.value) {
        dom.datePicker.classList.add('has-value');
        dom.datePickerWrap.classList.add('has-value');
    } else {
        dom.datePicker.classList.remove('has-value');
        dom.datePickerWrap.classList.remove('has-value');
    }
}

function updateRandomClearBtn() {
    if (!dom.randomClearBtn) return;
    const hasValue = dom.randomInput.value && dom.randomInput.value.trim().length > 0;
    if (hasValue) dom.randomClearBtn.classList.remove('hidden');
    else dom.randomClearBtn.classList.add('hidden');
}

function bindEvents() {
    dom.generateBtn.addEventListener('click', generateBarcode);
    if (dom.clearBtn) {
        dom.clearBtn.addEventListener('click', clearHistory);
    }

    dom.productBarcodeInput.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') {
            if (dom.barcodeDropdown && dom.barcodeDropdown.style.display === 'block') {
                dom.barcodeDropdown.style.display = 'none';
            }
            generateBarcode();
        }
    });
    dom.dateInput.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') generateBarcode();
    });
    dom.randomInput.addEventListener('keypress', function (e) {
        if (e.key === 'Enter') generateBarcode();
    });

    // 商品条码清空按钮
    if (dom.productBarcodeClearBtn) {
        dom.productBarcodeClearBtn.addEventListener('click', function () {
            dom.productBarcodeInput.value = '';
            dom.productBarcodeInput.focus();
            updateProductBarcodeClearBtn();
        });
    }
    dom.productBarcodeInput.addEventListener('input', updateProductBarcodeClearBtn);
    dom.productBarcodeInput.addEventListener('keyup', updateProductBarcodeClearBtn);
    dom.productBarcodeInput.addEventListener('change', updateProductBarcodeClearBtn);
    dom.productBarcodeInput.addEventListener('focus', updateProductBarcodeClearBtn);
    dom.productBarcodeInput.addEventListener('paste', () => setTimeout(updateProductBarcodeClearBtn, 0));
    dom.productBarcodeInput.addEventListener('cut', () => setTimeout(updateProductBarcodeClearBtn, 0));

    // 条码模糊搜索
    let barcodeSearchTimeout;
    dom.productBarcodeInput.addEventListener('input', function() {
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

    dom.productBarcodeInput.addEventListener('focus', function() {
        const keyword = this.value.trim();
        if (keyword) {
            searchByBarcodeFromAPI(keyword).then(results => {
                showBarcodeDropdown(results);
            });
        }
    });

    dom.productBarcodeInput.addEventListener('blur', function() {
        setTimeout(() => {
            if (dom.barcodeDropdown) {
                dom.barcodeDropdown.style.display = 'none';
            }
        }, 200);
    });

    // 日期输入
    if (dom.dateClearBtn) {
        dom.dateClearBtn.addEventListener('click', function () {
            dom.dateInput.value = '';
            dom.dateInput.focus();
            updateDateClearBtn();
        });
    }
    dom.dateInput.addEventListener('input', function() {
        this.value = this.value.replace(/\D/g, '');
        updateDateClearBtn();
    });
    dom.dateInput.addEventListener('keyup', updateDateClearBtn);
    dom.dateInput.addEventListener('change', updateDateClearBtn);
    dom.dateInput.addEventListener('focus', updateDateClearBtn);
    dom.dateInput.addEventListener('paste', () => setTimeout(updateDateClearBtn, 0));
    dom.dateInput.addEventListener('cut', () => setTimeout(updateDateClearBtn, 0));

    // 日期选择器 → 自动填充 MMDD
    if (dom.datePicker) {
        dom.datePicker.addEventListener('change', function() {
            updateDatePickerHint();
            if (this.value) {
                const parts = this.value.split('-'); // YYYY-MM-DD
                if (parts.length === 3) {
                    const mm = parts[1];
                    const dd = parts[2];
                    dom.dateInput.value = mm + dd;
                    updateDateClearBtn();
                    dom.randomInput.focus();
                }
            }
        });
    }

    // 随机码输入
    if (dom.randomClearBtn) {
        dom.randomClearBtn.addEventListener('click', function () {
            dom.randomInput.value = '';
            dom.randomInput.focus();
            updateRandomClearBtn();
        });
    }
    dom.randomInput.addEventListener('input', function() {
        this.value = this.value.replace(/\D/g, '');
        updateRandomClearBtn();
    });
    dom.randomInput.addEventListener('keyup', updateRandomClearBtn);
    dom.randomInput.addEventListener('change', updateRandomClearBtn);
    dom.randomInput.addEventListener('focus', updateRandomClearBtn);
    dom.randomInput.addEventListener('paste', () => setTimeout(updateRandomClearBtn, 0));
    dom.randomInput.addEventListener('cut', () => setTimeout(updateRandomClearBtn, 0));

    // 随机生成按钮
    if (dom.generateRandomBtn) {
        dom.generateRandomBtn.addEventListener('click', function() {
            dom.randomInput.value = generateRandomCode();
            updateRandomClearBtn();
        });
    }

    // 扫码按钮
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

    // 商品名称搜索事件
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
                    currentProduct = null;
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
                updateProductClearBtn();
                currentProduct = null;
                if (dom.productDropdown) {
                    dom.productDropdown.style.display = 'none';
                }
            });
        }

        dom.productNameInput.addEventListener('keyup', updateProductClearBtn);
        dom.productNameInput.addEventListener('change', updateProductClearBtn);
        dom.productNameInput.addEventListener('paste', () => setTimeout(updateProductClearBtn, 0));
        dom.productNameInput.addEventListener('cut', () => setTimeout(updateProductClearBtn, 0));
    }
}

function generateBarcode() {
    const productBarcode = dom.productBarcodeInput.value.trim();
    const dateStr = dom.dateInput.value.trim();
    const randomStr = dom.randomInput.value.trim();

    if (!productBarcode) {
        showToast('请输入商品条码', 'warning');
        return;
    }
    if (!dateStr) {
        showToast('请输入日期（MMDD格式）', 'warning');
        return;
    }
    if (!randomStr) {
        showToast('请输入或生成随机码', 'warning');
        return;
    }

    const result = generateTimeBarcode(productBarcode, dateStr, randomStr);

    if (result.error) {
        showToast(result.error, 'error');
        return;
    }

    drawCode(result.fullBarcode);
    dom.barcodeCaption.textContent = result.fullBarcode;
    dom.infoProductBarcode.textContent = result.productBarcode;
    dom.infoDate.textContent = result.dateStr;
    dom.infoRandom.textContent = result.randomStr;
    dom.infoCheckDigit.textContent = result.checkDigit;

    const saveHistory = function(productName, productCode) {
        addToHistory(result.fullBarcode, productName, productCode, result.productBarcode, result.dateStr, result.randomStr);
    };

    dom.infoProductName.textContent = '查询中...';
    dom.productNameInput.value = '';
    currentProduct = null;
    updateProductClearBtn();
    searchProductFromAPI(productBarcode).then(queryResult => {
        if (queryResult.product) {
            currentProduct = {
                code: queryResult.product.code,
                barcode: queryResult.product.barcode,
                name: queryResult.product.name
            };
            dom.productNameInput.value = queryResult.product.name;
            updateProductClearBtn();
            dom.infoProductName.textContent = queryResult.product.name;
            saveHistory(queryResult.product.name, queryResult.product.code);
            reportBarcodeGenerated(result.fullBarcode, queryResult.product.name, 'time');
        } else {
            currentProduct = null;
            dom.infoProductName.textContent = '未找到商品';
            saveHistory(null, null);
            reportBarcodeGenerated(result.fullBarcode, '', 'time');
        }
    });
}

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
        showToast("生成失败：" + e.message, 'error');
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

// 上报条码生成统计
function reportBarcodeGenerated(barcode, name, type) {
    try {
        var url = API_BASE + '/stats/barcode';
        var data = JSON.stringify({
            barcode: barcode || '',
            name: name || '',
            type: type || 'time'
        });
        fetch(url, {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json' },
            body: data
        }).catch(function(){});
    } catch(e) {}
}

// --- 历史记录管理 ---
function addToHistory(fullBarcode, productName, productCode, productBarcode, dateStr, randomStr) {
    const trimmed = String(fullBarcode).trim();
    const now = new Date();
    const timeStr = `${now.getFullYear()}/${now.getMonth() + 1}/${now.getDate()} ${padZero(now.getHours())}:${padZero(now.getMinutes())}:${padZero(now.getSeconds())}`;

    const newItem = {
        id: Date.now(),
        fullBarcode: trimmed,
        productBarcode: productBarcode || null,
        dateStr: dateStr || null,
        randomStr: randomStr || null,
        time: timeStr,
        productCode: productCode || null,
        productName: productName || null
    };

    historyData = historyData.filter(item => item.fullBarcode !== trimmed);
    historyData.unshift(newItem);

    if (historyData.length > 20) {
        historyData.length = 20;
    }

    saveToLocalStorage();
    renderHistoryList();
}

function renderHistoryList() {
    if (!dom.historyList) return;
    dom.historyList.innerHTML = '';

    if (historyData.length === 0) {
        dom.historyList.innerHTML = '<li class="empty-tip">暂无历史记录</li>';
        return;
    }

    historyData.forEach(item => {
        const li = document.createElement('li');
        li.className = 'history-item';
        li.addEventListener('click', () => restoreFromHistory(item));

        let productHtml = '';
        if (item.productName) {
            productHtml = `
                <div class="history-product">
                    <span class="history-product-code">编码: ${item.productCode || '-'}</span>
                    <span class="history-product-name">商品: ${item.productName}</span>
                    <span class="history-product-barcodes">日期: ${item.dateStr || '-'} / 随机: ${item.randomStr || '-'}</span>
                </div>
            `;
        } else {
            productHtml = `
                <div class="history-product">
                    <span class="history-product-name">日期: ${item.dateStr || '-'} / 随机: ${item.randomStr || '-'}</span>
                </div>
            `;
        }

        li.innerHTML = `
            <div class="history-info">
                <span class="history-code">${item.fullBarcode}</span>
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

function restoreFromHistory(item) {
    if (item.productName && dom.productNameInput) {
        dom.productNameInput.value = item.productName;
        updateProductClearBtn();
        currentProduct = {
            code: item.productCode,
            barcode: item.productBarcode,
            name: item.productName
        };
    }

    if (item.productBarcode && dom.productBarcodeInput) {
        const shortBarcode = String(item.productBarcode).trim().substring(0, 7);
        dom.productBarcodeInput.value = shortBarcode;
        updateProductBarcodeClearBtn();
    }

    if (item.dateStr && dom.dateInput) {
        dom.dateInput.value = item.dateStr;
        updateDateClearBtn();
    }

    if (item.randomStr && dom.randomInput) {
        dom.randomInput.value = item.randomStr;
        updateRandomClearBtn();
    }

    drawCode(item.fullBarcode);
    if (dom.barcodeCaption) dom.barcodeCaption.textContent = item.fullBarcode;

    if (dom.infoProductName) dom.infoProductName.textContent = item.productName || '-';
    if (dom.infoProductBarcode) dom.infoProductBarcode.textContent = item.productBarcode || (item.fullBarcode ? item.fullBarcode.substring(2, 9) : '-');
    if (dom.infoDate) dom.infoDate.textContent = item.dateStr || '-';
    if (dom.infoRandom) dom.infoRandom.textContent = item.randomStr || '-';
    if (dom.infoCheckDigit) dom.infoCheckDigit.textContent = item.fullBarcode ? item.fullBarcode.slice(-1) : '-';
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
                if (!item || typeof item.fullBarcode !== 'string') return false;
                if (seen.has(item.fullBarcode)) return false;
                seen.add(item.fullBarcode);
                return true;
            });
        } catch (e) {
            console.error("解析历史数据出错", e);
        }
    }
    renderHistoryList();
}

function padZero(num) {
    return num < 10 ? '0' + num : num;
}

// 从店内码（98/99开头，16位）中提取商品条码(7位)、日期(4位)、随机数(2位)
function parseStoreTimeCode(text) {
    var digits = String(text).replace(/\D/g, '');
    if (digits.length === 16 && (digits.substring(0, 2) === '98' || digits.substring(0, 2) === '99')) {
        return {
            productBarcode: digits.substring(2, 9),
            dateStr: digits.substring(9, 13),
            randomStr: digits.substring(13, 15),
            checkDigit: digits.substring(15, 16)
        };
    }
    return null;
}

// 扫码结果处理（由 scanner.js 的 onScanSuccess 调用）
// 注意：scanActive 重置和 stopScan 调用已由 scanner.js 统一处理，此处不再重复
function handleScanResult(text) {
    var digits = String(text).replace(/\D/g, '');

    // 店内码（98/99开头，16位）：提取商品条码、日期、随机数
    var storeTimeCode = parseStoreTimeCode(digits);
    if (storeTimeCode) {
        if (navigator.vibrate) navigator.vibrate(80);
        dom.productBarcodeInput.value = storeTimeCode.productBarcode;
        dom.dateInput.value = storeTimeCode.dateStr;
        dom.randomInput.value = storeTimeCode.randomStr;
        updateProductBarcodeClearBtn();
        updateDateClearBtn();
        updateRandomClearBtn();
        dom.scanStatus.textContent = '识别成功（店内码）: 商品条码 ' + storeTimeCode.productBarcode + ' / 日期 ' + storeTimeCode.dateStr;
        dom.scanStatus.className = 'scan-status success';
        setTimeout(function() {
            generateBarcode();
        }, 300);
        return;
    }

    // 7位商品条码：直接填入
    if (digits.length === 7) {
        if (navigator.vibrate) navigator.vibrate(80);
        dom.productBarcodeInput.value = digits;
        updateProductBarcodeClearBtn();
        dom.scanStatus.textContent = '识别成功: ' + digits;
        dom.scanStatus.className = 'scan-status success';
        setTimeout(function() {
            dom.dateInput.focus();
        }, 300);
        return;
    }

    // 其他情况：直接填入商品条码
    if (navigator.vibrate) navigator.vibrate(80);
    var raw = String(text).trim();
    dom.productBarcodeInput.value = raw;
    updateProductBarcodeClearBtn();
    dom.scanStatus.textContent = '已填入: ' + raw;
    dom.scanStatus.className = 'scan-status success';
}
