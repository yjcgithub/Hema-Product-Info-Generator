let currentData = [];

// --- Toast 提示（与 data-management 页面风格一致） ---
function showToast(message, type) {
    type = type || 'success';
    var existing = document.querySelector('.toast');
    if (existing) existing.remove();
    var toast = document.createElement('div');
    toast.className = 'toast ' + type;
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(function() { toast.remove(); }, 2500);
}

// 按访问来源推导默认 API 地址：?api= 覆盖 > 线上前端域名走独立 API 域名 > 其余（IP / 局域网 / 反代）同源
function defaultApiBase() {
    var q = (location.search.match(/[?&]api=([^&]*)/) || [])[1];
    if (q) return decodeURIComponent(q).replace(/\/+$/, '');
    if (location.hostname === 'tm.yjmc.xyz') return 'https://api.yjmc.xyz/api';
    return location.protocol + '//' + location.host + '/api';
}

// 优先用页面上「API 基础地址」输入框的值（可直接改地址调试），空则按访问来源推导
function getApiBase() {
    var input = document.getElementById('apiBase');
    var v = input && input.value ? String(input.value).trim() : '';
    return (v || defaultApiBase()).replace(/\/+$/, '');
}

function toggleSection(id) {
    document.getElementById(id).classList.toggle('collapsed');
}

function getStore() {
    return document.getElementById('storeSelect').value;
}

function getQuickStore() {
    return document.getElementById('quickStoreSelect').value;
}

function checkHealth() {
    const url = getApiBase() + '/health';
    appendResult('发送请求: GET ' + url);
    fetch(url)
        .then(res => res.json())
        .then(data => {
            appendResult('响应状态: 成功');
            appendResult('响应内容:\n' + JSON.stringify(data, null, 2));
            updateStatus(true, data.products || 0, data.products_s || 0);
        })
        .catch(err => {
            appendResult('响应状态: 失败 - ' + err.message);
            updateStatus(false, 0, 0);
        });
}

function loadProducts() {
    const store = getStore();
    const url = getApiBase() + '/' + store;
    appendResult('发送请求: GET ' + url);
    fetch(url)
        .then(res => res.json())
        .then(data => {
            currentData = data.data || [];
            appendResult('响应状态: 成功');
            appendResult('数据条数: ' + currentData.length);
            if (store === 'products') {
                updateStatus(true, currentData.length, null);
            } else {
                updateStatus(true, null, currentData.length);
            }
            appendResult('前3条数据:\n' + JSON.stringify(currentData.slice(0, 3), null, 2));
        })
        .catch(err => {
            appendResult('响应状态: 失败 - ' + err.message);
            updateStatus(false, 0, 0);
        });
}

function reloadServerData() {
    const store = getStore();
    const url = getApiBase() + '/' + store + '/reload';
    appendResult('发送请求: POST ' + url);
    fetch(url, { method: 'POST' })
        .then(res => res.json())
        .then(data => {
            appendResult('响应状态: 成功');
            appendResult('响应内容:\n' + JSON.stringify(data, null, 2));
            if (data.success) {
                appendResult('服务端数据已重新加载! (变化: ' + (data.diff >= 0 ? '+' : '') + data.diff + ')');
                checkHealth();
            }
        })
        .catch(err => {
            appendResult('响应状态: 失败 - ' + err.message);
        });
}

function sendRequest() {
    const method = document.getElementById('requestMethod').value;
    const path = document.getElementById('requestPath').value;
    const params = document.getElementById('requestParams').value;
    
    let url = getApiBase() + path;
    if (params && method === 'GET') {
        url += '?' + params;
    }
    
    appendResult('\n--- 发送请求 ---');
    appendResult('请求方式: ' + method);
    appendResult('请求地址: ' + url);
    
    const options = {
        method: method,
        headers: { 'Content-Type': 'application/json' }
    };
    
    if ((method === 'POST' || method === 'PUT') && params) {
        options.body = params;
    }
    
    fetch(url, options)
        .then(res => {
            appendResult('HTTP状态: ' + res.status);
            return res.json();
        })
        .then(data => {
            appendResult('响应内容:\n' + JSON.stringify(data, null, 2));
        })
        .catch(err => {
            appendResult('请求失败: ' + err.message);
        });
}

function appendQuickResult(text) {
    const output = document.getElementById('quickOutput');
    output.value += text + '\n';
    output.scrollTop = output.scrollHeight;
}

function quickQuery(type) {
    const input = document.getElementById('quickInput').value.trim();
    if (!input) {
        showToast('请输入条码或编码', 'warning');
        return;
    }

    const store = getQuickStore();

    let path;
    if (type === 'barcode') {
        path = '/' + store + '/barcode/' + encodeURIComponent(input);
    } else if (type === 'code') {
        path = '/' + store + '/code/' + encodeURIComponent(input);
    } else {
        path = '/' + store + '/query?input=' + encodeURIComponent(input);
    }

    const url = getApiBase() + path;
    appendQuickResult('--- 快速查询 ---');
    appendQuickResult('数据集: /' + store);
    appendQuickResult('查询类型: ' + type);
    appendQuickResult('输入值: ' + input);
    appendQuickResult('请求地址: ' + url);

    fetch(url)
        .then(res => res.json())
        .then(data => {
            appendQuickResult('响应内容:\n' + JSON.stringify(data, null, 2));
        })
        .catch(err => {
            appendQuickResult('请求失败: ' + err.message);
        });
}

function quickSearch() {
    const input = document.getElementById('quickInput').value.trim();
    if (!input) {
        showToast('请输入商品名称关键词', 'warning');
        return;
    }

    const store = getQuickStore();
    const path = '/' + store + '/search?keyword=' + encodeURIComponent(input) + '&limit=20';
    const url = getApiBase() + path;

    appendQuickResult('--- 名称搜索 ---');
    appendQuickResult('数据集: /' + store);
    appendQuickResult('搜索关键词: ' + input);
    appendQuickResult('请求地址: ' + url);

    fetch(url)
        .then(res => res.json())
        .then(data => {
            appendQuickResult('匹配数量: ' + (data.total || 0));
            appendQuickResult('响应内容:\n' + JSON.stringify(data, null, 2));
        })
        .catch(err => {
            appendQuickResult('请求失败: ' + err.message);
        });
}

function updateStatus(success, productsCount, productsSCount) {
    const statusEl = document.getElementById('dataStatus');
    const countEl = document.getElementById('dataCount');
    const countSEl = document.getElementById('dataCountS');

    if (success) {
        statusEl.innerHTML = '<span class="status-badge status-success">已连接</span>';
    } else {
        statusEl.innerHTML = '<span class="status-badge status-error">未连接</span>';
    }
    if (productsCount !== null && productsCount !== undefined) {
        countEl.textContent = productsCount;
    }
    if (productsSCount !== null && productsSCount !== undefined) {
        countSEl.textContent = productsSCount;
    }
}

function appendResult(text) {
    const output = document.getElementById('resultOutput');
    output.value += text + '\n';
    output.scrollTop = output.scrollHeight;
}

function clearDisplay() {
    document.getElementById('resultOutput').value = '';
    document.getElementById('quickOutput').value = '';
}

window.onload = function() {
    // ?api= 指定的地址优先，否则填当前访问来源推导出来的地址（IP 访问时为同源 /api）
    var urlParams = new URLSearchParams(window.location.search);
    var apiFromUrl = urlParams.get('api');
    var box = document.getElementById('apiBase');
    if (box) box.value = apiFromUrl || defaultApiBase();

    setTimeout(checkHealth, 500);
};