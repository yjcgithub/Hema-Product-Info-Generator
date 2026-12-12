// ====== 劳动能力管理（查询 / 修改） ======
// 后端接口：/api/labour/query、/api/labour/configs、/api/labour/sub-capacities、/api/labour/capacity/:laborId

const DEVICE_ID_KEY = '__DEVICE_ID__';
const deviceAuth = { deviceId: '', code: '', authorized: false };

const state = {
    configs: [],
    people: [],
    page: 1,
    pageSize: 20,
    totalPage: 1,
    keyword: '',
    editing: null,
    catalog: [],            // 当前编辑对象可选的能力（配置 + 已存在但不可配置的能力）
    catalogMap: {},
    selected: {},           // code -> { subCode: true }
    subOpen: {},            // code -> true 表示展开二级能力
    subOptions: {},         // code -> 子能力数组
    subFetched: {},         // code -> true 表示已从上游拉取过完整子能力列表
    filter: '',
    levelConfigs: [],        // 等级能力配置（如「边拣边播组包上限」可选值）
    levelSelected: {},       // code -> { value, name }（编辑中的选择）
    othersOpen: false,      // 「其他能力」是否展开（默认折叠）
    changedCaps: {},        // 保存成功后需高亮的能力 code（临时）
    changedLevels: {},      // 保存成功后需高亮的等级能力 code（临时）
    groupMode: false,       // true = 当前列表来自姓名组批量查询（不分页）
    activeGroupName: '',    // 当前查询的姓名组
    includeInactive: false  // 是否显示离职（INACTIVE）人员
};

const dom = {
    authCard: document.getElementById('authCard'),
    deviceCode: document.getElementById('deviceCode'),
    authStatus: document.getElementById('authStatus'),
    mainPanel: document.getElementById('mainPanel'),
    nameInput: document.getElementById('nameInput'),
    namePicker: document.getElementById('namePicker'),
    namePickerList: document.getElementById('namePickerList'),
    searchBtn: document.getElementById('searchBtn'),
    inactiveToggle: document.getElementById('inactiveToggle'),
    queryStatus: document.getElementById('queryStatus'),
    peopleBody: document.getElementById('peopleBody'),
    pager: document.getElementById('pager'),
    pageInfo: document.getElementById('pageInfo'),
    prevBtn: document.getElementById('prevBtn'),
    nextBtn: document.getElementById('nextBtn'),
    editor: document.getElementById('editor'),
    editorTitle: document.getElementById('editorTitle'),
    editorMeta: document.getElementById('editorMeta'),
    capFilter: document.getElementById('capFilter'),
    capStats: document.getElementById('capStats'),
    capList: document.getElementById('capList'),
    editorMsg: document.getElementById('editorMsg'),
    saveBtn: document.getElementById('saveBtn'),
    cancelBtn: document.getElementById('cancelBtn'),
    nameGroupChips: document.getElementById('nameGroupChips'),
    nameGroupManageBtn: document.getElementById('nameGroupManageBtn'),
    groupSwitchBar: document.getElementById('groupSwitchBar'),
    groupSwitchButtons: document.getElementById('groupSwitchButtons'),
    groupSwitchStatus: document.getElementById('groupSwitchStatus'),
    groupSwitchProgress: document.getElementById('groupSwitchProgress'),
    groupSwitchProgressFill: document.getElementById('groupSwitchProgressFill'),
    groupSwitchProgressText: document.getElementById('groupSwitchProgressText'),
    nameGroupModal: document.getElementById('nameGroupModal'),
    groupNameInput: document.getElementById('groupNameInput'),
    groupNamesInput: document.getElementById('groupNamesInput'),
    groupSaveBtn: document.getElementById('groupSaveBtn'),
    groupResetBtn: document.getElementById('groupResetBtn'),
    groupMsg: document.getElementById('groupMsg'),
    groupList: document.getElementById('groupList'),
    groupCloseBtn: document.getElementById('groupCloseBtn'),
    groupTabs: document.getElementById('groupTabs'),
    quickSwitchButtons: document.getElementById('quickSwitchButtons'),
    quickSwitchManageBtn: document.getElementById('quickSwitchManageBtn'),
    capGroupNameInput: document.getElementById('capGroupNameInput'),
    capGroupFilter: document.getElementById('capGroupFilter'),
    capGroupPicker: document.getElementById('capGroupPicker'),
    capGroupLevels: document.getElementById('capGroupLevels'),
    capGroupSaveBtn: document.getElementById('capGroupSaveBtn'),
    capGroupResetBtn: document.getElementById('capGroupResetBtn'),
    capGroupMsg: document.getElementById('capGroupMsg'),
    capGroupList: document.getElementById('capGroupList'),
    switchNameInput: document.getElementById('switchNameInput'),
    switchOffFilter: document.getElementById('switchOffFilter'),
    switchOnFilter: document.getElementById('switchOnFilter'),
    switchOffPicker: document.getElementById('switchOffPicker'),
    switchOnPicker: document.getElementById('switchOnPicker'),
    switchLevels: document.getElementById('switchLevels'),
    switchSaveBtn: document.getElementById('switchSaveBtn'),
    switchResetBtn: document.getElementById('switchResetBtn'),
    switchMsg: document.getElementById('switchMsg'),
    switchList: document.getElementById('switchList')
};

// ====== 请求 ======
function apiFetch(path, options) {
    const opts = options || {};
    const headers = { 'Content-Type': 'application/json' };
    if (deviceAuth.deviceId) headers['X-Device-Id'] = deviceAuth.deviceId;
    const init = { method: opts.method || 'GET', headers: headers };
    if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
    return fetch(API_BASE + path, init).then(function(r) {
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
    loadConfigs();
    loadGroups();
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

// ====== 能力配置 ======
let configsLoading = false;
function loadConfigs() {
    if (state.configs.length || configsLoading) return;
    configsLoading = true;
    dom.queryStatus.textContent = '正在加载能力配置…';
    apiFetch('/labour/configs')
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载能力配置失败');
            state.configs = data.items || [];
            dom.queryStatus.textContent = '能力配置已加载（' + state.configs.length + ' 项）';
            preloadSubOptions();
            if (dom.nameGroupModal.style.display !== 'none') {
                renderCapGroupPicker();
                renderSwitchPickers();
                renderCapGroupList();
                renderSwitchList();
            }
        })
        .catch(function(err) {
            dom.queryStatus.textContent = '能力配置加载失败：' + (err.message || '未知错误');
        })
        .finally(function() {
            configsLoading = false;
        });
}

// 关闭编辑器并清空编辑态（重新查询后避免残留上一个人的编辑内容）
function closeEditor() {
    state.editing = null;
    state.selected = {};
    state.subOpen = {};
    state.subOptions = {};
    state.subFetched = {};
    state.levelSelected = {};
    clearSavedChanges();
    dom.editor.style.display = 'none';
    dom.editorMsg.textContent = '';
    dom.editorMsg.className = 'msg';
}

// ====== 姓名下拉候选（UMS 用户中心 queryByFuzzyText，点选后再查劳动能力） ======
let namePickerTimer = null;
let namePickerSeq = 0;
let namePickerCounts = {};   // 姓名 -> UMS 同名人数

function hideNamePicker() {
    if (!dom.namePicker) return;
    dom.namePicker.style.display = 'none';
    dom.namePickerList.innerHTML = '';
}

// 输入后拉取姓名候选（同名合并为一条并统计人数），失败时静默
function fetchNamePicker() {
    const keyword = dom.nameInput.value.trim();
    const seq = ++namePickerSeq;
    if (!keyword) {
        namePickerCounts = {};
        hideNamePicker();
        return;
    }
    apiFetch('/labour/fuzzy-users?name=' + encodeURIComponent(keyword))
        .then(function(data) {
            if (seq !== namePickerSeq) return; // 丢弃过期输入的结果
            if (!data || !data.success) {
                hideNamePicker();
                return;
            }
            const groups = [];
            const index = {};
            namePickerCounts = {};
            (data.items || []).forEach(function(it) {
                const name = String((it && it.name) || '').trim();
                if (!name) return;
                if (index[name] == null) {
                    index[name] = { name: name, count: 0 };
                    groups.push(index[name]);
                }
                index[name].count++;
            });
            groups.forEach(function(g) { namePickerCounts[g.name] = g.count; });
            renderNamePicker(groups);
        })
        .catch(function() {
            if (seq === namePickerSeq) hideNamePicker();
        });
}

function renderNamePicker(groups) {
    if (!dom.namePicker || !groups.length) {
        hideNamePicker();
        return;
    }
    dom.namePickerList.innerHTML = groups.map(function(g) {
        const count = g.count > 1 ? '<span class="name-picker-count">同名 ' + g.count + ' 人</span>' : '';
        return '<button type="button" class="name-picker-item" data-name="' + escapeHtml(g.name) + '" data-count="' + g.count + '">' +
            escapeHtml(g.name) + count + '</button>';
    }).join('');
    dom.namePicker.style.display = '';
}

// ====== 人员查询 ======
function searchPeople(resetPage) {
    const name = dom.nameInput.value.trim();
    if (!name) {
        showToast('请输入姓名', 'warning');
        return;
    }
    if (resetPage) state.page = 1;
    const sameCount = namePickerCounts[name] || 0;
    hideNamePicker();
    // 翻页时不再重复姓名搜索
    runLabourQuery(name, resetPage === false ? 0 : sameCount);
}

function runLabourQuery(name, sameCount) {
    state.groupMode = false;
    state.activeGroupName = '';
    state.keyword = name;
    dom.searchBtn.disabled = true;
    dom.queryStatus.textContent = '查询中…';
    return apiFetch('/labour/query?name=' + encodeURIComponent(name) +
        '&pageNo=' + state.page + '&pageSize=' + state.pageSize +
        '&includeInactive=' + (state.includeInactive ? '1' : '0'))
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '查询失败');
            state.people = data.items || [];
            state.totalPage = (data.page && data.page.totalPage) || 1;
            closeEditor();
            renderPeople();
            const total = (data.page && data.page.totalCount) || state.people.length;
            const hidden = data.hiddenInactive || 0;
            dom.queryStatus.textContent = '共 ' + total + ' 人' +
                (sameCount > 1 ? '（UMS 同名 ' + sameCount + ' 人）' : '') +
                (hidden > 0 ? '（已隐藏 ' + hidden + ' 名离职人员）' : '');
        })
        .catch(function(err) {
            state.people = [];
            closeEditor();
            renderPeople();
            dom.queryStatus.textContent = '查询失败：' + (err.message || '未知错误');
        })
        .finally(function() {
            dom.searchBtn.disabled = false;
        });
}

// 「显示离职人员」开关：切换后按当前视图重新查询
function updateInactiveToggle() {
    if (!dom.inactiveToggle) return;
    dom.inactiveToggle.classList.toggle('active', state.includeInactive === true);
    dom.inactiveToggle.textContent = state.includeInactive ? '隐藏离职人员' : '显示离职人员';
}

function toggleInactive() {
    state.includeInactive = state.includeInactive !== true;
    updateInactiveToggle();
    if (state.groupMode) {
        const group = nameGroups.find(function(g) { return g.name === state.activeGroupName; });
        if (group) {
            queryNameGroup(group.id);
            return;
        }
    }
    if (dom.nameInput.value.trim()) searchPeople(true);
}

function updateGroupSwitchBar() {
    if (!dom.groupSwitchBar) return;
    const show = state.groupMode && state.people.length > 0 && switchRules.length > 0;
    dom.groupSwitchBar.style.display = show ? '' : 'none';
    if (!show) {
        dom.groupSwitchStatus.textContent = '';
        hideGroupSwitchProgress();
    }
}

function renderPeople() {
    updateGroupSwitchBar();
    if (!state.people.length) {
        dom.peopleBody.innerHTML = '<tr><td colspan="6" class="empty">未查询到人员</td></tr>';
        dom.pager.style.display = 'none';
        return;
    }
    dom.peopleBody.innerHTML = state.people.map(function(p, idx) {
        const active = p.workStatus === 'ACTIVE';
        const actions = '<div class="row-actions">' +
            '<button type="button" class="btn btn-outline btn-sm" data-edit="' + idx + '">编辑能力</button>' +
            (state.groupMode
                ? '<button type="button" class="btn btn-outline btn-sm danger" data-remove="' + idx + '">移出分组</button>'
                : '') +
            '</div>';
        return '<tr>' +
            '<td data-label="姓名"><div class="person-name">' + escapeHtml(p.name || '-') + '</div>' +
                '<div class="person-sub">' + escapeHtml(p.laborId || '') + '</div></td>' +
            '<td data-label="工号">' + escapeHtml(p.workNo || p.accountUserName || '-') + '</td>' +
            '<td data-label="门店">' + escapeHtml(p.locationCode || '-') + '</td>' +
            '<td data-label="状态"><span class="state-tag' + (active ? '' : ' off') + '">' +
                escapeHtml(active ? '在职' : (p.workStatus === 'INACTIVE' ? '离职' : (p.workStatus || '-'))) + '</span></td>' +
            '<td data-label="能力数">' + (p.capacities ? p.capacities.length : 0) + ' 项</td>' +
            '<td data-label="操作">' + actions + '</td>' +
            '</tr>';
    }).join('');
    dom.pager.style.display = state.groupMode ? 'none' : 'flex';
    dom.pageInfo.textContent = '第 ' + state.page + ' / ' + state.totalPage + ' 页';
    dom.prevBtn.disabled = state.page <= 1;
    dom.nextBtn.disabled = state.page >= state.totalPage;
}

// ====== 确认弹窗（替代 window.confirm，统一页面样式） ======
// 返回 Promise<boolean>；取消 / 点遮罩 / Esc 视为取消
function confirmLabour(options) {
    const opts = options || {};
    return new Promise(function(resolve) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay labour-confirm';
        overlay.innerHTML =
            '<div class="modal confirm-modal">' +
                '<h3>' + escapeHtml(opts.title || '请确认') + '</h3>' +
                '<div class="confirm-body">' + escapeHtml(opts.message || '') + '</div>' +
                '<div class="modal-actions">' +
                    '<button type="button" class="btn btn-outline" data-confirm="cancel">' +
                        escapeHtml(opts.cancelText || '取消') + '</button>' +
                    '<button type="button" class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') +
                        '" data-confirm="ok">' + escapeHtml(opts.confirmText || '确定') + '</button>' +
                '</div>' +
            '</div>';

        let settled = false;
        function done(ok) {
            if (settled) return;
            settled = true;
            document.removeEventListener('keydown', onKey);
            if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
            resolve(ok);
        }
        function onKey(e) {
            if (e.key === 'Escape') done(false);
            else if (e.key === 'Enter') done(true);
        }

        overlay.addEventListener('click', function(e) {
            if (e.target === overlay) { done(false); return; }
            const btn = e.target.closest('button[data-confirm]');
            if (!btn) return;
            done(btn.getAttribute('data-confirm') === 'ok');
        });
        document.addEventListener('keydown', onKey);
        document.body.appendChild(overlay);
    });
}

// ====== 分组（服务端存储：姓名组 / 能力组 / 快速切换） ======
const NAME_GROUP_MAX = 30;
let nameGroups = [];
let capGroups = [];
let switchRules = [];
let editingGroupId = 0;
let editingCapGroupId = 0;
let editingSwitchId = 0;
let capPickerSelected = {};
let capPickerOrder = [];
let capPickerSubs = {};
let switchOffSubs = {};
let switchOnSubs = {};
let capGroupLevels = {};   // 能力组配置的等级能力 code -> { value, name }
let switchLevels = {};     // 快速切换规则配置的等级能力
// 子能力页面级缓存：同一页面内不重复请求
const subOptionCache = {};
const subRequestCache = {};

function normalizeNameGroup(item) {
    const d = (item && item.data) || {};
    const names = (Array.isArray(d.names) ? d.names : []).map(function(s) {
        return String(s == null ? '' : s).trim();
    }).filter(Boolean);
    const members = (Array.isArray(d.members) ? d.members : []).map(function(m) {
        return {
            name: String((m && m.name) || '').trim(),
            workNo: String((m && m.workNo) || '').trim(),
            laborId: String((m && m.laborId) || '').trim()
        };
    }).filter(function(m) { return m.name; });
    return { id: item.id, name: item.name, names: names, members: members };
}

function normalizeCapGroup(item) {
    const d = (item && item.data) || {};
    const codes = (Array.isArray(d.codes) ? d.codes : []).map(function(c) { return String(c || '').trim(); }).filter(Boolean);
    const subs = {};
    if (d.subs && typeof d.subs === 'object' && !Array.isArray(d.subs)) {
        codes.forEach(function(code) {
            const arr = (Array.isArray(d.subs[code]) ? d.subs[code] : []).map(function(s) { return String(s || '').trim(); }).filter(Boolean);
            if (arr.length) subs[code] = arr;
        });
    }
    return { id: item.id, name: item.name, codes: codes, subs: subs, levels: normalizeLevels(d.levels) };
}

function normalizeSwitchRule(item) {
    const d = (item && item.data) || {};
    const arr = function(v) {
        return (Array.isArray(v) ? v : []).map(function(c) { return String(c || '').trim(); }).filter(Boolean);
    };
    const subMap = function(v, parents) {
        const out = {};
        if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
        parents.forEach(function(code) {
            const subs = arr(v[code]);
            if (subs.length) out[code] = subs;
        });
        return out;
    };
    const on = arr(d.on);
    const off = arr(d.off);
    return {
        id: item.id,
        name: item.name,
        on: on,
        off: off,
        onSubs: subMap(d.onSubs, on),
        offSubs: subMap(d.offSubs, off),
        levels: normalizeLevels(d.levels)
    };
}

// 等级能力配置归一化：{ code: { value, name } }
function normalizeLevels(v) {
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    Object.keys(v).forEach(function(code) {
        const item = v[code];
        if (!item) return;
        const value = item.value == null ? '' : String(item.value);
        if (!value) return;
        out[code] = { value: value, name: String(item.name == null ? value : item.name) };
    });
    return out;
}

// 提交时剔除空值
function levelPayloadOf(map) {
    const out = {};
    Object.keys(map || {}).forEach(function(code) {
        const item = map[code];
        if (!item || item.value == null || item.value === '') return;
        out[code] = { value: String(item.value), name: String(item.name || item.value) };
    });
    return out;
}

function loadGroups() {
    return apiFetch('/labour/groups')
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载分组失败');
            const items = data.items || [];
            nameGroups = items.filter(function(g) { return g.type === 'name'; }).map(normalizeNameGroup);
            capGroups = items.filter(function(g) { return g.type === 'cap'; }).map(normalizeCapGroup);
            switchRules = items.filter(function(g) { return g.type === 'switch'; }).map(normalizeSwitchRule);
            renderNameGroups();
            renderQuickSwitch();
            if (state.groupMode) updateGroupSwitchBar();
            if (state.editing) renderCapList();
            if (dom.nameGroupModal.style.display !== 'none') {
                renderGroupList();
                renderCapGroupList();
                renderSwitchList();
            }
        })
        .catch(function(err) {
            dom.queryStatus.textContent = '分组加载失败：' + (err.message || '未知错误');
        });
}

function saveGroupRequest(type, id, name, data) {
    const body = { type: type, name: name, data: data };
    if (id) return apiFetch('/labour/groups/' + id, { method: 'PUT', body: body });
    return apiFetch('/labour/groups', { method: 'POST', body: body });
}

function parseNames(text) {
    const seen = {};
    return String(text || '').split(/[,，、;；\n\r]+/).map(function(s) {
        return s.trim();
    }).filter(function(s) {
        if (!s || seen[s]) return false;
        seen[s] = true;
        return true;
    });
}

function capNameMap() {
    const map = {};
    state.configs.forEach(function(c) { map[c.code] = c.name || c.code; });
    return map;
}

// ---- 弹窗与标签页 ----
function switchGroupTab(tab) {
    const tabs = dom.groupTabs.querySelectorAll('.group-tab');
    Array.prototype.forEach.call(tabs, function(btn) {
        btn.classList.toggle('active', btn.getAttribute('data-tab') === tab);
    });
    const panels = dom.nameGroupModal.querySelectorAll('.group-panel');
    Array.prototype.forEach.call(panels, function(p) {
        p.style.display = p.getAttribute('data-panel') === tab ? '' : 'none';
    });
    if (tab === 'cap') {
        renderCapGroupPicker();
        renderCapGroupLevels();
        preloadSubOptions();
    }
    if (tab === 'switch') {
        renderSwitchPickers();
        renderSwitchLevels();
        preloadSubOptions();
    }
    if (!state.levelConfigs.length) loadLevelConfigs();
}

function openGroupModal(tab) {
    dom.nameGroupModal.style.display = '';
    resetGroupForm();
    resetCapGroupForm();
    resetSwitchForm();
    switchGroupTab(tab || 'name');
    renderGroupList();
    renderCapGroupList();
    renderSwitchList();
    loadGroups();
}

function closeGroupModal() {
    dom.nameGroupModal.style.display = 'none';
}

// ---- 姓名组 ----
function renderNameGroups() {
    if (!nameGroups.length) {
        dom.nameGroupChips.innerHTML = '<span class="name-group-empty">未设置姓名组</span>';
        return;
    }
    dom.nameGroupChips.innerHTML = nameGroups.map(function(g) {
        return '<button type="button" class="name-group-chip" data-group="' + g.id + '">' +
            escapeHtml(g.name) + '<em>' + g.names.length + '</em></button>';
    }).join('');
}

function renderGroupList() {
    if (!nameGroups.length) {
        dom.groupList.innerHTML = '<div class="group-empty">还没有姓名组</div>';
        return;
    }
    dom.groupList.innerHTML = nameGroups.map(function(g) {
        return '<div class="group-row">' +
            '<div class="group-row-main">' +
                '<strong>' + escapeHtml(g.name) + '</strong>' +
                '<span>' + g.names.length + ' 人 · ' + escapeHtml(g.names.join('、')) + '</span>' +
            '</div>' +
            '<div class="group-row-actions">' +
                '<button type="button" class="btn btn-outline btn-sm" data-group-edit="' + g.id + '">编辑</button>' +
                '<button type="button" class="btn btn-outline btn-sm danger" data-group-del="' + g.id + '">删除</button>' +
            '</div>' +
        '</div>';
    }).join('');
}

function resetGroupForm() {
    editingGroupId = 0;
    dom.groupNameInput.value = '';
    dom.groupNamesInput.value = '';
    dom.groupMsg.textContent = '';
    dom.groupMsg.className = 'msg';
}

function saveGroupFromForm() {
    const name = dom.groupNameInput.value.trim();
    const names = parseNames(dom.groupNamesInput.value);
    if (!name) {
        dom.groupMsg.textContent = '请输入组名';
        dom.groupMsg.className = 'msg error';
        return;
    }
    if (!names.length) {
        dom.groupMsg.textContent = '请输入至少一个姓名';
        dom.groupMsg.className = 'msg error';
        return;
    }
    if (names.length > NAME_GROUP_MAX) {
        dom.groupMsg.textContent = '每组最多 ' + NAME_GROUP_MAX + ' 人';
        dom.groupMsg.className = 'msg error';
        return;
    }
    const dup = nameGroups.some(function(g) {
        return g.name === name && g.id !== editingGroupId;
    });
    if (dup) {
        dom.groupMsg.textContent = '已存在同名分组「' + name + '」';
        dom.groupMsg.className = 'msg error';
        return;
    }
    const prev = editingGroupId ? nameGroups.find(function(g) { return g.id === editingGroupId; }) : null;
    const prevMembers = (prev && Array.isArray(prev.members)) ? prev.members : [];
    // 保留仍在组内的成员工号记录（同名人员靠它区分）
    const members = prevMembers.filter(function(m) { return names.indexOf(m.name) >= 0; });

    dom.groupSaveBtn.disabled = true;
    const targetId = editingGroupId;
    saveGroupRequest('name', targetId, name, { names: names, members: members })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '保存失败');
            const saved = normalizeNameGroup(data.item);
            if (targetId) {
                const idx = nameGroups.findIndex(function(g) { return g.id === targetId; });
                if (idx >= 0) nameGroups[idx] = saved;
            } else {
                nameGroups.push(saved);
            }
            renderNameGroups();
            renderGroupList();
            resetGroupForm();
            dom.groupMsg.textContent = '已保存「' + name + '」';
            dom.groupMsg.className = 'msg success';
        })
        .catch(function(err) {
            dom.groupMsg.textContent = err.message || '保存失败';
            dom.groupMsg.className = 'msg error';
        })
        .finally(function() {
            dom.groupSaveBtn.disabled = false;
        });
}

function editNameGroup(id) {
    const group = nameGroups.find(function(g) { return g.id === id; });
    if (!group) return;
    editingGroupId = id;
    dom.groupNameInput.value = group.name;
    dom.groupNamesInput.value = group.names.join('、');
    dom.groupMsg.textContent = '正在编辑「' + group.name + '」';
    dom.groupMsg.className = 'msg';
}

function deleteNameGroup(id) {
    const group = nameGroups.find(function(g) { return g.id === id; });
    if (!group) return;
    confirmLabour({
        message: '删除姓名组「' + group.name + '」？',
        confirmText: '删除',
        danger: true
    }).then(function(ok) {
        if (!ok) return;
        apiFetch('/labour/groups/' + id, { method: 'DELETE' })
            .then(function(data) {
                if (!data.success) throw new Error(data.message || '删除失败');
                nameGroups = nameGroups.filter(function(g) { return g.id !== id; });
                renderNameGroups();
                renderGroupList();
                resetGroupForm();
                dom.groupMsg.textContent = '已删除「' + group.name + '」';
                dom.groupMsg.className = 'msg success';
            })
            .catch(function(err) {
                dom.groupMsg.textContent = err.message || '删除失败';
                dom.groupMsg.className = 'msg error';
            });
    });
}

function queryNameGroup(id) {
    const group = nameGroups.find(function(g) { return g.id === id; });
    if (!group) return;
    state.groupMode = true;
    state.activeGroupName = group.name;
    state.page = 1;
    state.totalPage = 1;
    state.keyword = '';
    hideNamePicker();
    dom.searchBtn.disabled = true;
    dom.queryStatus.textContent = '正在查询「' + group.name + '」（' + group.names.length + ' 人）…';
    apiFetch('/labour/group-query', { method: 'POST', body: { names: group.names, includeInactive: state.includeInactive === true } })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '查询失败');
            const rawItems = data.items || [];
            state.people = filterGroupPeople(rawItems, group);
            syncGroupMembers(group, state.people);
            saveGroupRequest('name', group.id, group.name, {
                names: group.names,
                members: group.members || []
            }).catch(function() { /* 工号回写失败不阻塞展示 */ });
            closeEditor();
            renderPeople();
            const parts = ['组「' + group.name + '」共 ' + state.people.length + ' 人'];
            if (rawItems.length > state.people.length) {
                parts.push('已按组内工号排除 ' + (rawItems.length - state.people.length) + ' 人');
            }
            if (data.missing && data.missing.length) parts.push('未找到：' + data.missing.join('、'));
            if (data.errors && data.errors.length) {
                parts.push('查询失败：' + data.errors.map(function(e) { return e.name; }).join('、'));
            }
            dom.queryStatus.textContent = parts.join(' · ');
        })
        .catch(function(err) {
            state.people = [];
            closeEditor();
            renderPeople();
            dom.queryStatus.textContent = '查询失败：' + (err.message || '未知错误');
        })
        .finally(function() {
            dom.searchBtn.disabled = false;
        });
}

// 重名但工号不同时：按组内已有的工号记录过滤，已移出的人不会再次出现
function filterGroupPeople(items, group) {
    const memberMap = {};
    (group.members || []).forEach(function(m) {
        if (!m.name) return;
        if (!memberMap[m.name]) memberMap[m.name] = [];
        memberMap[m.name].push(m);
    });
    return (items || []).filter(function(p) {
        const members = memberMap[p.name];
        // 该姓名还没有工号记录（首次查询或新加姓名）时保留全部同名匹配
        if (!members || !members.length) return true;
        return members.some(function(m) {
            if (p.workNo && m.workNo) return p.workNo === m.workNo;
            if (p.laborId && m.laborId) return p.laborId === m.laborId;
            // 缺少工号/ID，无法区分同名人员，先保留
            return true;
        });
    });
}

// 查询后把结果中的工号补进分组，供同名人员按工号精确移除
function syncGroupMembers(group, people) {
    const nameSet = {};
    group.names.forEach(function(n) { nameSet[n] = true; });

    const resultNames = {};
    (people || []).forEach(function(p) {
        if (p && nameSet[p.name]) resultNames[p.name] = true;
    });
    // 本次没有返回的姓名保留原有工号记录，避免下次查询把已移除的人重新带回来
    const members = (group.members || []).filter(function(m) {
        return m.name && nameSet[m.name] && !resultNames[m.name];
    });
    const seen = {};
    members.forEach(function(m) {
        seen[String(m.workNo || '') + '|' + String(m.laborId || '') + '|' + m.name] = true;
    });

    (people || []).forEach(function(p) {
        if (!p || !nameSet[p.name]) return;
        const key = String(p.workNo || '') + '|' + String(p.laborId || '') + '|' + p.name;
        if (seen[key]) return;
        seen[key] = true;
        members.push({
            name: p.name,
            workNo: p.workNo || '',
            laborId: p.laborId || ''
        });
    });
    group.members = members;
}

// 从当前姓名组中移除一条（按工号定位；只改组内名单，不删除人员）
function removePersonFromGroup(idx) {
    const person = state.people[idx];
    if (!person || !state.activeGroupName) return;
    const group = nameGroups.find(function(g) { return g.name === state.activeGroupName; });
    if (!group) {
        showToast('当前姓名组已不存在', 'warning');
        return;
    }

    const label = (person.name || '') + (person.workNo ? '（工号 ' + person.workNo + '）' : '');
    confirmLabour({
        message: '从姓名组「' + group.name + '」中移除「' + label + '」？',
        confirmText: '移除',
        danger: true
    }).then(function(ok) {
        if (ok) doRemovePersonFromGroup(person, group);
    });
}

// 确认后从姓名组移除（只改组内名单，不删除人员）
function doRemovePersonFromGroup(person, group) {
    const members = group.members || [];
    let removed = false;

    // 优先按工号（无工号时按 laborId）精确匹配，避免同名误删
    if (person.workNo || person.laborId) {
        const mi = members.findIndex(function(m) {
            return (person.workNo && m.workNo === person.workNo) ||
                (!person.workNo && person.laborId && m.laborId === person.laborId);
        });
        if (mi >= 0) {
            members.splice(mi, 1);
            removed = true;
        }
    }

    // 回退：按姓名移除该姓名的成员记录
    if (!removed) {
        const mi = members.findIndex(function(m) { return m.name === person.name; });
        if (mi >= 0) {
            members.splice(mi, 1);
            removed = true;
        }
    }

    // 该姓名没有任何成员记录（旧分组或未同步）时直接移除姓名项
    if (!removed && !members.some(function(m) { return m.name === person.name; })) {
        const ni = group.names.indexOf(person.name);
        if (ni >= 0) {
            group.names.splice(ni, 1);
            removed = true;
        }
    }

    if (!removed) {
        showToast('未找到该人员（工号 ' + (person.workNo || '-') + '）', 'warning');
        return;
    }

    // 组内已无同名成员时，同步移除姓名项
    if (!members.some(function(m) { return m.name === person.name; })) {
        const ni = group.names.indexOf(person.name);
        if (ni >= 0) group.names.splice(ni, 1);
    }

    if (!group.names.length) {
        nameGroups = nameGroups.filter(function(g) { return g.id !== group.id; });
        state.groupMode = false;
        state.activeGroupName = '';
        apiFetch('/labour/groups/' + group.id, { method: 'DELETE' }).catch(function() {});
    } else {
        saveGroupRequest('name', group.id, group.name, { names: group.names, members: members })
            .catch(function() {
                showToast('移除成功，但同步到服务端失败', 'warning');
                loadGroups();
            });
    }
    renderNameGroups();
    if (dom.nameGroupModal.style.display !== 'none') renderGroupList();

    state.people.splice(idx, 1);
    renderPeople();
    dom.queryStatus.textContent = state.activeGroupName
        ? '组「' + state.activeGroupName + '」共 ' + state.people.length + ' 人'
        : '姓名组「' + group.name + '」已无成员，分组已删除';
}

// ---- 能力组 ----
function renderPicker(container, keyword, selected, checkClass, subSelected, subClass) {
    const kw = String(keyword || '').trim().toLowerCase();
    const list = state.configs.filter(function(c) {
        if (!kw) return true;
        return String(c.name || '').toLowerCase().indexOf(kw) >= 0 ||
            String(c.code || '').toLowerCase().indexOf(kw) >= 0;
    });
    if (!list.length) {
        container.innerHTML = '<div class="picker-empty">没有匹配的能力</div>';
        return;
    }
    container.innerHTML = list.map(function(c) {
        let html = '<div class="picker-block">' +
            '<label class="picker-item">' +
                '<input type="checkbox" class="' + checkClass + '" data-code="' + escapeHtml(c.code) + '"' +
                    (selected[c.code] ? ' checked' : '') + '>' +
                '<span class="picker-name">' + escapeHtml(c.name || c.code) + '</span>' +
                '<span class="picker-code">' + escapeHtml(c.code) + '</span>' +
            '</label>';
        if (selected[c.code] && c.allowSubCap && subSelected && subClass) {
            const subs = subOptionCache[c.code];
            if (!subs) {
                html += '<div class="picker-subs"><span class="picker-hint">子能力加载中…</span></div>';
            } else if (subs.length) {
                const chosen = subSelected[c.code] || {};
                html += '<div class="picker-subs">' + subs.map(function(s) {
                    return '<label class="picker-sub-item">' +
                        '<input type="checkbox" class="' + subClass + '" data-parent="' + escapeHtml(c.code) +
                            '" data-sub="' + escapeHtml(s.code) + '"' + (chosen[s.code] ? ' checked' : '') + '>' +
                        '<span>' + escapeHtml(s.name || s.code) + '</span>' +
                    '</label>';
                }).join('') + '</div>';
            }
        }
        return html + '</div>';
    }).join('');
}

function renderCapGroupPicker() {
    if (!state.configs.length) {
        dom.capGroupPicker.innerHTML = '<div class="picker-empty">能力配置尚未加载完成</div>';
        return;
    }
    renderPicker(dom.capGroupPicker, dom.capGroupFilter.value, capPickerSelected, 'cap-picker-check', capPickerSubs, 'cap-picker-sub');
}

function renderCapGroupLevels() {
    if (!dom.capGroupLevels) return;
    dom.capGroupLevels.innerHTML = (state.levelConfigs || []).length
        ? '<div class="level-cap-title">等级能力</div>' + levelCapsHtml(capGroupLevels, 'capGroup')
        : '';
}

function renderCapGroupList() {
    if (!capGroups.length) {
        dom.capGroupList.innerHTML = '<div class="group-empty">还没有能力组</div>';
        return;
    }
    const names = capNameMap();
    dom.capGroupList.innerHTML = capGroups.map(function(g) {
        const labels = g.codes.map(function(c) { return names[c] || c; });
        let subCount = 0;
        Object.keys(g.subs || {}).forEach(function(code) { subCount += (g.subs[code] || []).length; });
        return '<div class="group-row">' +
            '<div class="group-row-main">' +
                '<strong>' + escapeHtml(g.name) + '</strong>' +
                '<span>' + g.codes.length + ' 项' + (subCount ? '（含 ' + subCount + ' 项子能力）' : '') +
                    ' · ' + escapeHtml(labels.join('、')) + '</span>' +
            '</div>' +
            '<div class="group-row-actions">' +
                '<button type="button" class="btn btn-outline btn-sm" data-cap-edit="' + g.id + '">编辑</button>' +
                '<button type="button" class="btn btn-outline btn-sm danger" data-cap-del="' + g.id + '">删除</button>' +
            '</div>' +
        '</div>';
    }).join('');
}

function resetCapGroupForm() {
    editingCapGroupId = 0;
    capPickerSelected = {};
    capPickerOrder = [];
    capPickerSubs = {};
    capGroupLevels = {};
    dom.capGroupNameInput.value = '';
    dom.capGroupFilter.value = '';
    dom.capGroupMsg.textContent = '';
    dom.capGroupMsg.className = 'msg';
    renderCapGroupLevels();
}

function editCapGroup(id) {
    const group = capGroups.find(function(g) { return g.id === id; });
    if (!group) return;
    editingCapGroupId = id;
    capPickerSelected = {};
    capPickerOrder = [];
    capPickerSubs = {};
    group.codes.forEach(function(code) {
        capPickerSelected[code] = true;
        capPickerOrder.push(code);
    });
    Object.keys(group.subs || {}).forEach(function(code) {
        capPickerSubs[code] = {};
        (group.subs[code] || []).forEach(function(sub) { capPickerSubs[code][sub] = true; });
    });
    capGroupLevels = Object.assign({}, group.levels || {});
    dom.capGroupNameInput.value = group.name;
    dom.capGroupFilter.value = '';
    dom.capGroupMsg.textContent = '正在编辑「' + group.name + '」';
    dom.capGroupMsg.className = 'msg';
    switchGroupTab('cap');
    renderCapGroupPicker();
    renderCapGroupLevels();
}

function buildSubPayload(selectedSubs) {
    const out = {};
    Object.keys(selectedSubs || {}).forEach(function(parent) {
        const subs = Object.keys(selectedSubs[parent] || {});
        if (subs.length) out[parent] = subs;
    });
    return out;
}

function saveCapGroup() {
    const name = dom.capGroupNameInput.value.trim();
    const codes = capPickerOrder.filter(function(code) { return capPickerSelected[code]; });
    if (!name) {
        dom.capGroupMsg.textContent = '请输入组名';
        dom.capGroupMsg.className = 'msg error';
        return;
    }
    if (!codes.length) {
        dom.capGroupMsg.textContent = '请至少选择一个能力';
        dom.capGroupMsg.className = 'msg error';
        return;
    }
    if (capGroups.some(function(g) { return g.name === name && g.id !== editingCapGroupId; })) {
        dom.capGroupMsg.textContent = '已存在同名能力组「' + name + '」';
        dom.capGroupMsg.className = 'msg error';
        return;
    }
    dom.capGroupSaveBtn.disabled = true;
    const targetId = editingCapGroupId;
    saveGroupRequest('cap', targetId, name, {
        codes: codes,
        subs: buildSubPayload(capPickerSubs),
        levels: levelPayloadOf(capGroupLevels)
    })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '保存失败');
            const saved = normalizeCapGroup(data.item);
            if (targetId) {
                const idx = capGroups.findIndex(function(g) { return g.id === targetId; });
                if (idx >= 0) capGroups[idx] = saved;
            } else {
                capGroups.push(saved);
            }
            renderCapGroupList();
            if (state.editing) renderCapList();
            resetCapGroupForm();
            dom.capGroupMsg.textContent = '已保存「' + name + '」';
            dom.capGroupMsg.className = 'msg success';
        })
        .catch(function(err) {
            dom.capGroupMsg.textContent = err.message || '保存失败';
            dom.capGroupMsg.className = 'msg error';
        })
        .finally(function() {
            dom.capGroupSaveBtn.disabled = false;
        });
}

function deleteCapGroup(id) {
    const group = capGroups.find(function(g) { return g.id === id; });
    if (!group) return;
    confirmLabour({
        message: '删除能力组「' + group.name + '」？',
        confirmText: '删除',
        danger: true
    }).then(function(ok) {
        if (!ok) return;
        apiFetch('/labour/groups/' + id, { method: 'DELETE' })
            .then(function(data) {
                if (!data.success) throw new Error(data.message || '删除失败');
                capGroups = capGroups.filter(function(g) { return g.id !== id; });
                renderCapGroupList();
                if (state.editing) renderCapList();
                resetCapGroupForm();
                dom.capGroupMsg.textContent = '已删除「' + group.name + '」';
                dom.capGroupMsg.className = 'msg success';
            })
            .catch(function(err) {
                dom.capGroupMsg.textContent = err.message || '删除失败';
                dom.capGroupMsg.className = 'msg error';
            });
    });
}

// ---- 快速切换规则 ----
function renderQuickSwitch() {
    const html = switchRules.length
        ? switchRules.map(function(r) {
            return '<button type="button" class="quick-switch-btn" data-switch="' + r.id + '">' +
                escapeHtml(r.name) + '</button>';
        }).join('')
        : '<span class="quick-switch-empty">未设置规则</span>';
    dom.quickSwitchButtons.innerHTML = html;
    if (dom.groupSwitchButtons) dom.groupSwitchButtons.innerHTML = html;
}

function renderSwitchPickers() {
    if (!state.configs.length) {
        dom.switchOffPicker.innerHTML = '<div class="picker-empty">能力配置尚未加载完成</div>';
        dom.switchOnPicker.innerHTML = '<div class="picker-empty">能力配置尚未加载完成</div>';
        return;
    }
    renderPicker(dom.switchOffPicker, dom.switchOffFilter.value, switchOffSelected, 'switch-off-check', switchOffSubs, 'switch-off-sub');
    renderPicker(dom.switchOnPicker, dom.switchOnFilter.value, switchOnSelected, 'switch-on-check', switchOnSubs, 'switch-on-sub');
}

function renderSwitchLevels() {
    if (!dom.switchLevels) return;
    dom.switchLevels.innerHTML = (state.levelConfigs || []).length
        ? '<div class="level-cap-title">等级能力（应用规则时一并设置）</div>' + levelCapsHtml(switchLevels, 'switch')
        : '';
}

function subCountOf(subs) {
    let total = 0;
    Object.keys(subs || {}).forEach(function(code) { total += (subs[code] || []).length; });
    return total;
}

function renderSwitchList() {
    if (!switchRules.length) {
        dom.switchList.innerHTML = '<div class="group-empty">还没有快速切换规则</div>';
        return;
    }
    const names = capNameMap();
    dom.switchList.innerHTML = switchRules.map(function(r, idx) {
        const off = r.off.map(function(c) { return names[c] || c; });
        const on = r.on.map(function(c) { return names[c] || c; });
        const offSubCount = subCountOf(r.offSubs);
        const onSubCount = subCountOf(r.onSubs);
        const first = idx === 0;
        const last = idx === switchRules.length - 1;
        return '<div class="group-row">' +
            '<div class="group-row-main">' +
                '<strong>' + escapeHtml(r.name) + '</strong>' +
                '<span>关闭：' + escapeHtml(off.join('、') || '无') +
                    (offSubCount ? '（' + offSubCount + ' 项子能力）' : '') +
                    '；开启：' + escapeHtml(on.join('、') || '无') +
                    (onSubCount ? '（' + onSubCount + ' 项子能力）' : '') + '</span>' +
            '</div>' +
            '<div class="group-row-actions">' +
                '<button type="button" class="btn btn-outline btn-sm" data-switch-up="' + r.id + '"' +
                    (first ? ' disabled' : '') + ' title="上移">↑</button>' +
                '<button type="button" class="btn btn-outline btn-sm" data-switch-down="' + r.id + '"' +
                    (last ? ' disabled' : '') + ' title="下移">↓</button>' +
                '<button type="button" class="btn btn-outline btn-sm" data-switch-edit="' + r.id + '">编辑</button>' +
                '<button type="button" class="btn btn-outline btn-sm danger" data-switch-del="' + r.id + '">删除</button>' +
            '</div>' +
        '</div>';
    }).join('');
}

// 快速切换选项排序：上移 / 下移，保存后立即刷新按钮顺序
function moveSwitchRule(id, delta) {
    const idx = switchRules.findIndex(function(r) { return r.id === id; });
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= switchRules.length) return;
    const next = switchRules.slice();
    const tmp = next[idx];
    next[idx] = next[target];
    next[target] = tmp;
    switchRules = next;
    renderSwitchList();
    renderQuickSwitch();
    apiFetch('/labour/groups/reorder', {
        method: 'POST',
        body: {
            type: 'switch',
            ids: switchRules.map(function(r) { return r.id; })
        }
    })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '排序失败');
        })
        .catch(function(err) {
            dom.switchMsg.textContent = '排序保存失败：' + (err.message || '未知错误');
            dom.switchMsg.className = 'msg error';
            loadGroups();
        });
}

function resetSwitchForm() {
    editingSwitchId = 0;
    switchOffSelected = {};
    switchOnSelected = {};
    switchOffSubs = {};
    switchOnSubs = {};
    switchLevels = {};
    dom.switchNameInput.value = '';
    dom.switchOffFilter.value = '';
    dom.switchOnFilter.value = '';
    dom.switchMsg.textContent = '';
    dom.switchMsg.className = 'msg';
    renderSwitchLevels();
}

function editSwitchRule(id) {
    const rule = switchRules.find(function(r) { return r.id === id; });
    if (!rule) return;
    editingSwitchId = id;
    switchOffSelected = {};
    switchOnSelected = {};
    switchOffSubs = {};
    switchOnSubs = {};
    rule.off.forEach(function(code) { switchOffSelected[code] = true; });
    rule.on.forEach(function(code) { switchOnSelected[code] = true; });
    Object.keys(rule.offSubs || {}).forEach(function(code) {
        switchOffSubs[code] = {};
        (rule.offSubs[code] || []).forEach(function(sub) { switchOffSubs[code][sub] = true; });
    });
    Object.keys(rule.onSubs || {}).forEach(function(code) {
        switchOnSubs[code] = {};
        (rule.onSubs[code] || []).forEach(function(sub) { switchOnSubs[code][sub] = true; });
    });
    dom.switchNameInput.value = rule.name;
    dom.switchOffFilter.value = '';
    dom.switchOnFilter.value = '';
    switchLevels = Object.assign({}, rule.levels || {});
    dom.switchMsg.textContent = '正在编辑「' + rule.name + '」';
    dom.switchMsg.className = 'msg';
    switchGroupTab('switch');
    renderSwitchPickers();
    renderSwitchLevels();
}

function saveSwitchRule() {
    const name = dom.switchNameInput.value.trim();
    const off = Object.keys(switchOffSelected);
    const on = Object.keys(switchOnSelected);
    if (!name) {
        dom.switchMsg.textContent = '请输入规则名';
        dom.switchMsg.className = 'msg error';
        return;
    }
    if (!off.length && !on.length) {
        dom.switchMsg.textContent = '请至少勾选一个要开启或关闭的能力';
        dom.switchMsg.className = 'msg error';
        return;
    }
    const overlap = off.filter(function(code) { return on.indexOf(code) >= 0; });
    if (overlap.length) {
        dom.switchMsg.textContent = '同一能力不能同时开启和关闭';
        dom.switchMsg.className = 'msg error';
        return;
    }
    if (switchRules.some(function(r) { return r.name === name && r.id !== editingSwitchId; })) {
        dom.switchMsg.textContent = '已存在同名规则「' + name + '」';
        dom.switchMsg.className = 'msg error';
        return;
    }
    dom.switchSaveBtn.disabled = true;
    const targetId = editingSwitchId;
    const payloadSubs = function(selectedCodes, subMap) {
        const out = {};
        Object.keys(subMap || {}).forEach(function(code) {
            if (selectedCodes.indexOf(code) < 0) return;
            const subs = Object.keys(subMap[code] || {});
            if (subs.length) out[code] = subs;
        });
        return out;
    };
    saveGroupRequest('switch', targetId, name, {
        on: on,
        off: off,
        onSubs: payloadSubs(on, switchOnSubs),
        offSubs: payloadSubs(off, switchOffSubs),
        levels: levelPayloadOf(switchLevels)
    })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '保存失败');
            const saved = normalizeSwitchRule(data.item);
            if (targetId) {
                const idx = switchRules.findIndex(function(r) { return r.id === targetId; });
                if (idx >= 0) switchRules[idx] = saved;
            } else {
                switchRules.push(saved);
            }
            renderSwitchList();
            renderQuickSwitch();
            resetSwitchForm();
            dom.switchMsg.textContent = '已保存「' + name + '」';
            dom.switchMsg.className = 'msg success';
        })
        .catch(function(err) {
            dom.switchMsg.textContent = err.message || '保存失败';
            dom.switchMsg.className = 'msg error';
        })
        .finally(function() {
            dom.switchSaveBtn.disabled = false;
        });
}

function deleteSwitchRule(id) {
    const rule = switchRules.find(function(r) { return r.id === id; });
    if (!rule) return;
    confirmLabour({
        message: '删除快速切换规则「' + rule.name + '」？',
        confirmText: '删除',
        danger: true
    }).then(function(ok) {
        if (!ok) return;
        apiFetch('/labour/groups/' + id, { method: 'DELETE' })
            .then(function(data) {
                if (!data.success) throw new Error(data.message || '删除失败');
                switchRules = switchRules.filter(function(r) { return r.id !== id; });
                renderSwitchList();
                renderQuickSwitch();
                resetSwitchForm();
                dom.switchMsg.textContent = '已删除「' + rule.name + '」';
                dom.switchMsg.className = 'msg success';
            })
            .catch(function(err) {
                dom.switchMsg.textContent = err.message || '删除失败';
                dom.switchMsg.className = 'msg error';
            });
    });
}

// 应用快速切换：只改动规则列出的能力，其他已选能力保持不变
function applySwitchRule(id) {
    const rule = switchRules.find(function(r) { return r.id === id; });
    if (!rule) return;
    const needSub = [];
    rule.off.forEach(function(code) {
        const cap = state.catalogMap[code];
        if (cap && cap.configurable === false) return;
        const offSubs = (rule.offSubs || {})[code] || [];
        if (offSubs.length) {
            const chosen = state.selected[code];
            if (chosen) offSubs.forEach(function(sub) { delete chosen[sub]; });
        } else {
            if (Object.prototype.hasOwnProperty.call(state.selected, code)) delete state.selected[code];
        }
    });
    rule.on.forEach(function(code) {
        const cap = state.catalogMap[code];
        if (!cap || cap.configurable === false) return;
        const existed = Object.prototype.hasOwnProperty.call(state.selected, code);
        state.selected[code] = state.selected[code] || {};
        const onSubs = (rule.onSubs || {})[code] || [];
        onSubs.forEach(function(sub) { state.selected[code][sub] = true; });
        if ((!existed || onSubs.length) && cap.allowSubCap && !state.subFetched[code]) needSub.push(code);
    });
    // 规则里配置了等级能力时，一并写入当前编辑对象（保存时提交）
    Object.keys(rule.levels || {}).forEach(function(code) {
        const lv = rule.levels[code];
        if (!lv) return;
        state.levelSelected[code] = { value: String(lv.value), name: lv.name || String(lv.value) };
    });
    renderCapList();
    if (needSub.length) loadSubOptions(needSub);
    showToast('已应用「' + rule.name + '」', 'success');
}

// 把人员能力转成保存接口所需的字段格式
function capacitiesToPayload(list) {
    return (list || []).map(function(c) {
        return {
            name: c.name || c.code,
            code: c.code,
            source: c.source,
            prodType: c.prodType,
            allowSubCap: (c.allowSubCapacity === true || c.allowSubCapacity === 1) ? 1 : 0,
            groupCode: c.groupCode == null ? null : c.groupCode,
            taskType: c.taskType || c.code,
            remark: c.remark || c.name || c.code,
            subCapacities: (c.subCapacities || []).map(function(s) {
                return {
                    name: s.name || s.code,
                    code: s.code,
                    extras: s.extras || null,
                    isBackAreaInExtras: s.isBackAreaInExtras,
                    isStrategyAreaInExtras: s.isStrategyAreaInExtras,
                    umsPartitionId: s.umsPartitionId == null ? null : s.umsPartitionId,
                    disabled: false
                };
            })
        };
    });
}

// 对一份能力列表应用规则（仅改动规则涉及的能力，其余保持不变）
function applyRuleToCapacities(capacities, rule) {
    const offSubs = rule.offSubs || {};
    const onSubs = rule.onSubs || {};
    const result = (capacities || []).map(function(c) {
        return Object.assign({}, c, {
            subCapacities: (c.subCapacities || []).map(function(s) { return Object.assign({}, s); })
        });
    }).filter(function(c) {
        const subs = offSubs[c.code] || [];
        // 只关闭部分子能力时保留父能力
        return !(rule.off.indexOf(c.code) >= 0 && !subs.length);
    });

    const map = {};
    result.forEach(function(c) { map[c.code] = c; });

    // 关闭指定子能力
    result.forEach(function(c) {
        const subs = offSubs[c.code] || [];
        if (!subs.length) return;
        c.subCapacities = (c.subCapacities || []).filter(function(s) { return subs.indexOf(s.code) < 0; });
    });

    // 开启能力（连同指定子能力）
    rule.on.forEach(function(code) {
        const def = state.configs.find(function(c) { return c.code === code; });
        if (!def) return;
        let cap = map[code];
        if (!cap) {
            cap = {
                code: code,
                name: def.name,
                source: def.source,
                prodType: def.prodType,
                allowSubCapacity: !!def.allowSubCap,
                groupCode: def.groupCode == null ? null : def.groupCode,
                subCapacities: []
            };
            map[code] = cap;
            result.push(cap);
        }
        (onSubs[code] || []).forEach(function(subCode) {
            if ((cap.subCapacities || []).some(function(s) { return s.code === subCode; })) return;
            const opt = (subOptionCache[code] || []).find(function(s) { return s.code === subCode; });
            if (!opt) return;
            cap.subCapacities.push({
                code: opt.code,
                name: opt.name,
                extras: opt.extras || null,
                isBackAreaInExtras: opt.isBackAreaInExtras,
                isStrategyAreaInExtras: opt.isStrategyAreaInExtras,
                umsPartitionId: opt.umsPartitionId == null ? null : opt.umsPartitionId
            });
        });
    });
    return result;
}

// ====== 批量应用进度 ======
function sleep(ms) {
    return new Promise(function(resolve) { setTimeout(resolve, ms); });
}

function showGroupSwitchProgress(done, total, label) {
    if (!dom.groupSwitchProgress) return;
    if (!total) {
        hideGroupSwitchProgress();
        return;
    }
    const pct = Math.max(0, Math.min(100, Math.round(done / total * 100)));
    dom.groupSwitchProgress.style.display = '';
    dom.groupSwitchProgressFill.style.width = pct + '%';
    dom.groupSwitchProgressText.textContent = (label || '正在应用') + ' ' + done + ' / ' + total + '（' + pct + '%）';
}

function hideGroupSwitchProgress() {
    if (!dom.groupSwitchProgress) return;
    dom.groupSwitchProgress.style.display = 'none';
    dom.groupSwitchProgressFill.style.width = '0';
    dom.groupSwitchProgressText.textContent = '';
}

// 逐人提交批量保存接口，便于实时上报进度；两次请求之间保持 800–1600ms 节奏
function sendCapacityBatchWithProgress(items, onProgress) {
    const results = [];
    return items.reduce(function(chain, item, idx) {
        return chain.then(function() {
            return apiFetch('/labour/capacity-batch', { method: 'POST', body: { items: [item] } })
                .then(function(data) {
                    if (!data.success) throw new Error(data.message || '应用失败');
                    (data.results || []).forEach(function(r) { results.push(r); });
                })
                .catch(function(err) {
                    results.push({ laborId: item.laborId, success: false, message: err.message || '应用失败' });
                })
                .then(function() {
                    if (onProgress) onProgress(idx + 1, items.length, item.name || '');
                    if (idx < items.length - 1) return sleep(800 + Math.floor(Math.random() * 801));
                    return null;
                });
        });
    }, Promise.resolve()).then(function() {
        return results;
    });
}

// 批量写入等级能力（逐个人员调用等级能力保存接口）
function applyLevelsToPeople(people, levels, onProgress) {
    const codes = Object.keys(levels || {});
    if (!codes.length || !people.length) return Promise.resolve({ ok: 0, failed: [] });
    let ok = 0;
    const failed = [];
    return people.reduce(function(chain, person, idx) {
        return chain.then(function() {
            if (!person.laborId) {
                if (onProgress) onProgress(idx + 1, people.length, person.name || '');
                return null;
            }
            const items = codes.map(function(code) {
                const lv = levels[code];
                return { code: code, value: { name: lv.name || String(lv.value), value: String(lv.value) } };
            });
            // ?batch=1：批量应用走独立限流分桶，避免触发单人的 3 秒限制
            return apiFetch('/labour/level-capacity/' + encodeURIComponent(person.laborId) + '?batch=1', {
                method: 'POST',
                body: {
                    levelCapacities: items,
                    name: person.name || '',
                    workNo: person.workNo || '',
                    capacityCount: (person.capacities || []).length,
                    beforeLevelCapacities: person.levelCapacities || []
                }
            })
                .then(function(data) {
                    if (!data.success) throw new Error(data.message || '保存失败');
                    ok++;
                    const map = {};
                    (person.levelCapacities || []).forEach(function(l) { if (l.code) map[l.code] = l; });
                    codes.forEach(function(code) {
                        const lv = levels[code];
                        map[code] = {
                            code: code,
                            name: lv.name || '',
                            value: { value: String(lv.value), name: lv.name || '' }
                        };
                    });
                    person.levelCapacities = Object.keys(map).map(function(k) { return map[k]; });
                })
                .catch(function(err) {
                    failed.push((person.name || person.laborId) + '（' + (err.message || '保存失败') + '）');
                })
                .then(function() {
                    if (onProgress) onProgress(idx + 1, people.length, person.name || '');
                    // 与能力批量一致：两人之间随机等待 800–1600ms，降低上游写操作风控
                    if (idx < people.length - 1) return sleep(800 + Math.floor(Math.random() * 801));
                    return null;
                });
        });
    }, Promise.resolve()).then(function() {
        return { ok: ok, failed: failed };
    });
}

// 姓名组批量应用快速切换
function applySwitchRuleToGroup(id) {
    const rule = switchRules.find(function(r) { return r.id === id; });
    if (!rule) return;
    if (!state.groupMode || !state.people.length) {
        showToast('请先查询姓名组', 'warning');
        return;
    }
    const label = state.activeGroupName || '当前姓名组';
    confirmLabour({
        title: '批量应用',
        message: '将对「' + label + '」内 ' + state.people.length + ' 人应用「' + rule.name + '」，继续？',
        confirmText: '应用'
    }).then(function(ok) {
        if (ok) doApplySwitchRuleToGroup(rule);
    });
}

// 确认后批量应用（姓名组）
function doApplySwitchRuleToGroup(rule) {
    dom.groupSwitchStatus.textContent = '正在应用…';
    const buttons = dom.groupSwitchButtons.querySelectorAll('button');
    Array.prototype.forEach.call(buttons, function(b) { b.disabled = true; });
    const neededSubs = Object.keys(rule.onSubs || {});
    ensureSubOptions(neededSubs)
        .then(function() {
            const items = [];
            const nextByLaborId = {};
            const peopleByLaborId = {};
            state.people.forEach(function(person) {
                if (!person.laborId) return;
                const next = applyRuleToCapacities(person.capacities || [], rule);
                nextByLaborId[person.laborId] = next;
                peopleByLaborId[person.laborId] = person;
                items.push({
                    laborId: person.laborId,
                    name: person.name || '',
                    workNo: person.workNo || '',
                    capacities: capacitiesToPayload(next),
                    // 供后端记录「新增/移除」明细
                    before: capacitiesToPayload(person.capacities || [])
                });
            });
            return sendCapacityBatchWithProgress(items, function(done, total, personName) {
                showGroupSwitchProgress(done, total, '正在应用能力' + (personName ? '（' + personName + '）' : ''));
            }).then(function(results) {
                let ok = 0;
                const failed = [];
                const succeeded = [];
                results.forEach(function(r) {
                    const person = peopleByLaborId[r.laborId];
                    if (r.success) {
                        ok++;
                        if (person) {
                            person.capacities = nextByLaborId[r.laborId];
                            succeeded.push(person);
                        }
                    } else {
                        const name = (person && person.name) || r.laborId;
                        failed.push(name + (r.message ? '（' + r.message + '）' : ''));
                    }
                });
                const hasLevels = Object.keys(rule.levels || {}).length > 0;
                if (!hasLevels || !succeeded.length) return { ok: ok, total: results.length, failed: failed, levelFailed: [] };
                showGroupSwitchProgress(0, succeeded.length, '正在应用等级能力');
                return applyLevelsToPeople(succeeded, rule.levels, function(done, total, personName) {
                    showGroupSwitchProgress(done, total, '正在应用等级能力' + (personName ? '（' + personName + '）' : ''));
                }).then(function(levelResult) {
                    return {
                        ok: ok,
                        total: results.length,
                        failed: failed,
                        levelFailed: levelResult.failed || []
                    };
                });
            });
        })
        .then(function(summary) {
            hideGroupSwitchProgress();
            renderPeople();
            dom.groupSwitchStatus.textContent = '已应用 ' + summary.ok + ' / ' + summary.total +
                (summary.failed.length ? '，失败：' + summary.failed.join('、') : '') +
                (summary.levelFailed.length ? '；等级能力失败：' + summary.levelFailed.join('、') : '');
        })
        .catch(function(err) {
            hideGroupSwitchProgress();
            dom.groupSwitchStatus.textContent = '应用失败：' + (err.message || '未知错误');
        })
        .finally(function() {
            Array.prototype.forEach.call(buttons, function(b) { b.disabled = false; });
        });
}

// ====== 编辑能力 ======
function openEditor(person) {
    state.editing = person;
    state.filter = '';
    dom.capFilter.value = '';
    state.selected = {};
    state.subOpen = {};
    state.subOptions = {};
    state.subFetched = {};
    state.catalogMap = {};
    clearSavedChanges();

    const catalog = [];
    state.configs.forEach(function(c) {
        const def = Object.assign({}, c, { configurable: true });
        catalog.push(def);
        state.catalogMap[def.code] = def;
    });
    (person.capacities || []).forEach(function(c) {
        if (!state.catalogMap[c.code]) {
            const def = {
                code: c.code,
                name: c.name,
                source: c.source,
                prodType: c.prodType,
                allowSubCap: c.allowSubCapacity === true,
                groupCode: c.groupCode == null ? null : c.groupCode,
                taskType: c.code,
                remark: c.name,
                configurable: false
            };
            catalog.push(def);
            state.catalogMap[def.code] = def;
        }
        // 选中已有能力
        const subMap = {};
        (c.subCapacities || []).forEach(function(s) { subMap[s.code] = true; });
        state.selected[c.code] = subMap;
        // 已有子能力直接作为可选项，避免丢失
        if (c.subCapacities && c.subCapacities.length) {
            const arr = state.subOptions[c.code] || [];
            const exists = {};
            arr.forEach(function(s) { exists[s.code] = true; });
            c.subCapacities.forEach(function(s) {
                if (!exists[s.code]) { arr.push(s); exists[s.code] = true; }
            });
            state.subOptions[c.code] = arr;
        }
    });
    state.catalog = catalog.sort(function(a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh');
    });

    dom.editorTitle.textContent = '编辑能力 - ' + (person.name || '');
    dom.editorMeta.textContent = [
        person.workNo ? '工号 ' + person.workNo : '',
        person.locationCode ? '门店 ' + person.locationCode : '',
        '当前 ' + ((person.capacities || []).length) + ' 项能力'
    ].filter(Boolean).join(' · ');
    dom.editorMsg.textContent = '';
    dom.editorMsg.className = 'msg';
    dom.editor.style.display = '';

    // 等级能力：按人员当前值初始化选择，配置未加载时先拉取（加载完成后会重绘）
    state.levelSelected = {};
    (person.levelCapacities || []).forEach(function(l) {
        if (!l.code) return;
        state.levelSelected[l.code] = l.value
            ? { value: String(l.value.value == null ? '' : l.value.value), name: l.value.name || '' }
            : null;
    });
    if (!state.levelConfigs.length) loadLevelConfigs();
    renderCapList();

    // 预先批量加载已有能力的子能力选项（一次请求）
    const codes = (person.capacities || [])
        .filter(function(c) { return c.allowSubCapacity === true; })
        .map(function(c) { return c.code; });
    if (codes.length) loadSubOptions(codes);
}

// 常用能力（固定预设，按以下顺序置顶显示）
const COMMON_CAP_CODES = [
    'replenish_back_to_front',   // 补货
    'replenish_back_to_back',    // 后备后
    'pick_back',                 // 后场合流拣货
    'pick_and_pack',             // 拣打一体
    'off_shelf',                 // 紧急下架任务
    'urgent_expiry_inspection',  // 紧急效期巡检
    'destroy',                   // 品质处置任务
    'pick_front',                // 前场合流拣货
    'putaway_task_count',        // 上架
    'receive_task_count',        // 收货
    'fifo_front_to_back',        // 先进先出-前备后
    'expiry_inspection',         // 效期巡检5.0
    'loop_inventory_event',      // 循环盘点
    'cycle_count',               // 周期盘点
    'reserve',                   // 预留
    'pack'                       // 打包
];
const COMMON_CAP_ORDER = {};
COMMON_CAP_CODES.forEach(function(code, idx) { COMMON_CAP_ORDER[code] = idx; });

function isCommonCap(code) {
    return Object.prototype.hasOwnProperty.call(COMMON_CAP_ORDER, code);
}

// 子能力超过该数量时默认折叠，点击展开
const SUB_FOLD_THRESHOLD = 5;

function capItemHtml(c) {
    const checked = Object.prototype.hasOwnProperty.call(state.selected, c.code);
    const locked = c.configurable === false;
    const hasSubs = checked && c.allowSubCap;
    let subs = '';
    let subToggle = '';
    if (hasSubs) {
        const options = state.subOptions[c.code];
        if (!options) {
            subs = '<div class="cap-subs"><span class="sub-hint">正在加载子能力…</span></div>';
        } else if (options.length > SUB_FOLD_THRESHOLD) {
            const subOpen = state.subOpen[c.code] === true;
            subs = subOpen ? subChipsHtml(c) : '';
            subToggle = '<button type="button" class="cap-sub-toggle" data-sub-toggle="' + escapeHtml(c.code) + '" aria-expanded="' + (subOpen ? 'true' : 'false') + '">' +
                (subOpen ? '收起二级能力 ▲' : '展开二级能力（' + options.length + ' 项）▼') + '</button>';
        } else {
            subs = subChipsHtml(c);
        }
    }
    return '<div class="cap-item' + (checked ? ' checked' : '') + (locked ? ' locked' : '') +
        (state.changedCaps[c.code] ? ' changed' : '') + '">' +
        '<div class="cap-row">' +
            '<label class="cap-head">' +
                '<input type="checkbox" class="cap-check" data-code="' + escapeHtml(c.code) + '"' +
                    (checked ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
                '<span class="cap-name">' + escapeHtml(c.name || c.code) + '</span>' +
                '<span class="cap-code">' + escapeHtml(c.code) + '</span>' +
                (locked ? '<span class="cap-lock-tip">不可配置</span>' : '') +
            '</label>' +
            subToggle +
        '</div>' +
        subs +
        '</div>';
}

// 分区内排序：已勾选（已打开）的能力排前面，其余保持原顺序
function sortCheckedFirst(arr) {
    const checked = [];
    const unchecked = [];
    arr.forEach(function(c) {
        if (Object.prototype.hasOwnProperty.call(state.selected, c.code)) checked.push(c);
        else unchecked.push(c);
    });
    return checked.concat(unchecked);
}

function renderCapList() {
    const keyword = state.filter.trim().toLowerCase();
    const list = state.catalog.filter(function(c) {
        if (!keyword) return true;
        return String(c.name || '').toLowerCase().indexOf(keyword) >= 0 ||
            String(c.code || '').toLowerCase().indexOf(keyword) >= 0;
    });

    if (!list.length) {
        dom.capList.innerHTML = '<div class="cap-empty">没有匹配的能力</div>';
        updateCapStats();
        return;
    }

    // 分区优先级：常用能力 → 能力组 → 其他能力（同一能力只出现在第一个命中的分区）
    const byCode = {};
    list.forEach(function(c) { byCode[c.code] = c; });

    const used = {};
    const common = [];
    list.forEach(function(c) {
        if (isCommonCap(c.code)) { common.push(c); used[c.code] = true; }
    });
    common.sort(function(a, b) { return COMMON_CAP_ORDER[a.code] - COMMON_CAP_ORDER[b.code]; });

    let html = '';
    if (common.length) {
        html += '<div class="cap-section-title">常用能力<span>预设 ' + common.length + ' 项</span></div>' +
            sortCheckedFirst(common).map(capItemHtml).join('');
    }

    // 等级能力紧跟在常用能力之后
    if ((state.levelConfigs || []).length) {
        html += '<div class="cap-section-title cap-section-level">等级能力<span>' +
            state.levelConfigs.length + ' 项</span></div>' + levelCapsHtml();
    }

    const groupUsed = {};
    capGroups.forEach(function(group) {
        const members = [];
        (group.codes || []).forEach(function(code) {
            // 能力组始终展示组内能力（可与常用能力重复），组间不重复
            if (groupUsed[code] || !byCode[code]) return;
            groupUsed[code] = true;
            used[code] = true;
            members.push(byCode[code]);
        });
        if (members.length) {
            html += '<div class="cap-section-title">' + escapeHtml(group.name) +
                '<span>' + members.length + ' 项</span></div>' + sortCheckedFirst(members).map(capItemHtml).join('');
        }
    });

    const others = list.filter(function(c) { return !used[c.code]; });
    const othersTitle = keyword ? '匹配结果' : (html ? '其他能力' : '全部能力');
    if (others.length) {
        // 筛选时自动展开，其余情况按用户展开状态（默认折叠）
        const othersOpen = keyword ? true : state.othersOpen === true;
        html += '<div class="cap-section-title cap-section-toggle" data-others-toggle="1" aria-expanded="' +
            (othersOpen ? 'true' : 'false') + '">' + othersTitle +
            '<span>' + others.length + ' 项 ' + (othersOpen ? '▲' : '▼') + '</span></div>';
        if (othersOpen) {
            html += sortCheckedFirst(others).map(capItemHtml).join('');
        }
    }

    dom.capList.innerHTML = html;
    updateCapStats();
}

function subChipsHtml(cap) {
    const options = state.subOptions[cap.code];
    if (!options) return '<div class="cap-subs"><span class="sub-hint">正在加载子能力…</span></div>';
    if (!options.length) return '<div class="cap-subs"><span class="sub-hint">该能力暂无子能力选项</span></div>';
    const chosen = state.selected[cap.code] || {};
    return '<div class="cap-subs">' + options.map(function(s) {
        return '<label class="sub-chip">' +
            '<input type="checkbox" class="sub-check" data-parent="' + escapeHtml(cap.code) +
                '" data-sub="' + escapeHtml(s.code) + '"' + (chosen[s.code] ? ' checked' : '') + '>' +
            '<span>' + escapeHtml(s.name || s.code) + '</span>' +
            '</label>';
    }).join('') + '</div>';
}

function updateCapStats() {
    if (!dom.capStats) return;
    const count = Object.keys(state.selected).length;
    dom.capStats.textContent = '已选 ' + count + ' 项能力';
}

function mergeSubOptions(code, list) {
    const arr = state.subOptions[code] || [];
    const exists = {};
    arr.forEach(function(s) { exists[s.code] = true; });
    (list || []).forEach(function(s) {
        if (!exists[s.code]) { arr.push(s); exists[s.code] = true; }
    });
    state.subOptions[code] = arr;
}

// 确保子能力已缓存（页面级缓存 + 服务端 10 分钟缓存），不重复请求
function ensureSubOptions(codes) {
    const wait = [];
    const missing = [];
    (codes || []).forEach(function(code) {
        if (!code || subOptionCache[code]) return;
        if (subRequestCache[code]) {
            if (wait.indexOf(subRequestCache[code]) < 0) wait.push(subRequestCache[code]);
            return;
        }
        if (missing.indexOf(code) < 0) missing.push(code);
    });
    if (missing.length) {
        const request = apiFetch('/labour/sub-capacities', { method: 'POST', body: { codes: missing } })
            .then(function(data) {
                if (!data.success) throw new Error(data.message || '加载子能力失败');
                const map = data.map || {};
                missing.forEach(function(code) { subOptionCache[code] = map[code] || []; });
            })
            .finally(function() {
                missing.forEach(function(code) { delete subRequestCache[code]; });
            });
        missing.forEach(function(code) { subRequestCache[code] = request; });
        wait.push(request);
    }
    return Promise.all(wait);
}

// 配置加载完成后，一次性拉取所有支持子能力的能力（后续复用缓存）
let subPreloadPromise = null;
function preloadSubOptions() {
    if (subPreloadPromise) return subPreloadPromise;
    const codes = state.configs.filter(function(c) { return c.allowSubCap; }).map(function(c) { return c.code; });
    if (!codes.length) return Promise.resolve();
    subPreloadPromise = ensureSubOptions(codes)
        .then(function() {
            if (dom.nameGroupModal.style.display !== 'none') {
                renderCapGroupPicker();
                renderSwitchPickers();
            }
        })
        .catch(function() { /* 子能力加载失败不阻塞分组配置 */ })
        .finally(function() { subPreloadPromise = null; });
    return subPreloadPromise;
}

function loadSubOptions(codes) {
    const missing = [];
    (codes || []).forEach(function(code) {
        if (state.subFetched[code]) return;
        if (subOptionCache[code]) {
            mergeSubOptions(code, subOptionCache[code]);
            state.subFetched[code] = true;
        } else if (missing.indexOf(code) < 0) {
            missing.push(code);
        }
    });
    if (!missing.length) {
        renderCapList();
        return;
    }
    apiFetch('/labour/sub-capacities', { method: 'POST', body: { codes: missing } })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '加载子能力失败');
            const map = data.map || {};
            missing.forEach(function(code) {
                const fetched = map[code] || [];
                subOptionCache[code] = fetched;
                mergeSubOptions(code, fetched);
                state.subFetched[code] = true;
            });
            renderCapList();
        })
        .catch(function(err) {
            dom.editorMsg.textContent = '子能力加载失败：' + (err.message || '未知错误');
            dom.editorMsg.className = 'msg error';
            renderCapList();
        });
}

function onCapToggle(code, checked) {
    const cap = state.catalogMap[code];
    if (!cap || cap.configurable === false) return;
    if (checked) {
        state.selected[code] = state.selected[code] || {};
        if (cap.allowSubCap && !state.subFetched[code]) loadSubOptions([code]);
    } else {
        delete state.selected[code];
        delete state.subOpen[code];
    }
    renderCapList();
}

function buildSavePayload() {
    const payload = [];
    const codes = Object.keys(state.selected);
    for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        const cap = state.catalogMap[code];
        if (!cap) continue;
        let subCapacities = [];
        if (cap.allowSubCap) {
            const chosen = state.selected[code] || {};
            const options = state.subOptions[code] || [];
            // 子能力允许不选（按空数组提交）
            subCapacities = options.filter(function(s) { return chosen[s.code]; });
        }
        payload.push({
            name: cap.name || code,
            code: code,
            source: cap.source,
            prodType: cap.prodType,
            allowSubCap: cap.allowSubCap ? 1 : 0,
            groupCode: cap.groupCode == null ? null : cap.groupCode,
            taskType: cap.taskType || code,
            remark: cap.remark || cap.name || '',
            subCapacities: subCapacities.map(function(s) {
                return {
                    name: s.name || s.code,
                    code: s.code,
                    extras: s.extras || null,
                    isBackAreaInExtras: s.isBackAreaInExtras,
                    isStrategyAreaInExtras: s.isStrategyAreaInExtras,
                    umsPartitionId: s.umsPartitionId == null ? null : s.umsPartitionId,
                    disabled: false
                };
            })
        });
    }
    return payload;
}

// ====== 等级能力（如「边拣边播组包上限」） ======
function loadLevelConfigs(force) {
    apiFetch('/labour/level-configs' + (force ? '?refresh=1' : ''))
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '获取等级能力配置失败');
            state.levelConfigs = data.items || [];
            if (state.editing) renderCapList();
            renderCapGroupLevels();
            renderSwitchLevels();
        })
        .catch(function(err) {
            if (dom.editorMsg) {
                dom.editorMsg.textContent = '等级能力配置加载失败：' + (err.message || '未知错误');
                dom.editorMsg.className = 'msg error';
            }
        });
}

// 等级能力下拉变化：把选中项写入目标映射（编辑器 / 能力组 / 快速切换共用）
function levelTargetByScope(scope) {
    if (scope === 'capGroup') return capGroupLevels;
    if (scope === 'switch') return switchLevels;
    return state.levelSelected;
}

function applyLevelSelect(select, target) {
    const code = select.getAttribute('data-level-code');
    if (!code) return;
    if (!target) target = levelTargetByScope(select.getAttribute('data-level-scope'));
    if (!select.value) {
        target[code] = null;
        return;
    }
    const cfg = (state.levelConfigs || []).find(function(c) { return c.code === code; });
    const opt = cfg ? (cfg.valueList || []).find(function(v) { return String(v.value) === select.value; }) : null;
    target[code] = { value: select.value, name: opt ? opt.name : select.value };
}

function levelCapsHtml(target, scope) {
    const chosen = target || state.levelSelected;
    const highlight = chosen === state.levelSelected ? state.changedLevels : null;
    const scopeAttr = scope ? ' data-level-scope="' + escapeHtml(scope) + '"' : '';
    return '<div class="level-cap-wrap">' + (state.levelConfigs || []).map(function(cfg) {
        const sel = chosen[cfg.code];
        const options = ['<option value="">未设置</option>'].concat((cfg.valueList || []).map(function(v) {
            const selected = sel && String(sel.value) === String(v.value) ? ' selected' : '';
            return '<option value="' + escapeHtml(v.value) + '"' + selected + '>' + escapeHtml(v.name) + '</option>';
        }));
        return '<div class="level-cap-row' + (highlight && highlight[cfg.code] ? ' changed' : '') + '">' +
            '<label class="level-cap-name">' + escapeHtml(cfg.name) + '</label>' +
            '<select class="level-cap-select" data-level-code="' + escapeHtml(cfg.code) + '"' + scopeAttr + '>' +
                options.join('') + '</select>' +
            '</div>';
    }).join('') + '</div>';
}

// 只提交有变化的等级能力项
function buildLevelPayload() {
    const before = {};
    ((state.editing && state.editing.levelCapacities) || []).forEach(function(l) {
        if (!l.code) return;
        before[l.code] = l.value ? String(l.value.value) : '';
    });
    const payload = [];
    (state.levelConfigs || []).forEach(function(cfg) {
        const sel = state.levelSelected[cfg.code];
        const value = sel && sel.value != null ? String(sel.value) : '';
        if (!value) return;
        if (String(before[cfg.code] || '') === value) return;
        payload.push({ code: cfg.code, value: { name: sel.name || value, value: value } });
    });
    return payload;
}

// 保存成功后把新选择同步到当前人员对象
function applyLevelSelection() {
    if (!state.editing) return;
    const map = {};
    (state.editing.levelCapacities || []).forEach(function(l) { if (l.code) map[l.code] = l; });
    (state.levelConfigs || []).forEach(function(cfg) {
        const sel = state.levelSelected[cfg.code];
        if (!sel || sel.value == null || sel.value === '') return;
        map[cfg.code] = {
            code: cfg.code,
            name: sel.name || '',
            value: { value: String(sel.value), name: sel.name || '' }
        };
    });
    state.editing.levelCapacities = Object.keys(map).map(function(k) { return map[k]; });
}

// ====== 保存成功后的变更高亮 ======
let changeHighlightTimer = null;

function snapshotCapacityState(list) {
    const out = {};
    (list || []).forEach(function(c) {
        if (!c || !c.code) return;
        out[c.code] = (c.subCapacities || []).map(function(s) { return s.code; }).sort().join('|');
    });
    return out;
}

// 对比保存前后的能力（含子能力），返回发生变化的能力 code
function diffCapacityState(before, after) {
    const changed = {};
    Object.keys(after || {}).forEach(function(code) {
        if (!Object.prototype.hasOwnProperty.call(before || {}, code) || before[code] !== after[code]) changed[code] = true;
    });
    Object.keys(before || {}).forEach(function(code) {
        if (!Object.prototype.hasOwnProperty.call(after || {}, code) || before[code] !== after[code]) changed[code] = true;
    });
    return changed;
}

// 对比保存前后的等级能力选择，返回发生变化的能力 code
function diffLevelCodes(beforeList) {
    const before = {};
    (beforeList || []).forEach(function(l) {
        if (!l.code) return;
        before[l.code] = l.value ? String(l.value.value) : '';
    });
    const changed = {};
    (state.levelConfigs || []).forEach(function(cfg) {
        const sel = state.levelSelected[cfg.code];
        const value = sel && sel.value != null ? String(sel.value) : '';
        if (String(before[cfg.code] || '') !== value) changed[cfg.code] = true;
    });
    return changed;
}

function markSavedChanges(capCodes, levelCodes) {
    state.changedCaps = capCodes || {};
    state.changedLevels = levelCodes || {};
    if (state.editing) renderCapList();
    if (changeHighlightTimer) clearTimeout(changeHighlightTimer);
    changeHighlightTimer = setTimeout(function() {
        changeHighlightTimer = null;
        state.changedCaps = {};
        state.changedLevels = {};
        if (state.editing) renderCapList();
    }, 3000);
}

function clearSavedChanges() {
    if (changeHighlightTimer) {
        clearTimeout(changeHighlightTimer);
        changeHighlightTimer = null;
    }
    state.changedCaps = {};
    state.changedLevels = {};
}

function saveCapacities() {
    if (!state.editing) return;
    let payload;
    try {
        payload = buildSavePayload();
    } catch (err) {
        dom.editorMsg.textContent = err.message;
        dom.editorMsg.className = 'msg error';
        return;
    }
    dom.saveBtn.disabled = true;
    dom.saveBtn.textContent = '保存中...';
    dom.editorMsg.textContent = '';
    dom.editorMsg.className = 'msg';
    clearSavedChanges();
    const levelPayload = buildLevelPayload();
    const beforeCaps = snapshotCapacityState(state.editing.capacities || []);
    const beforeLevelList = (state.editing.levelCapacities || []).slice();
    let changedLevels = {};
    apiFetch('/labour/capacity/' + encodeURIComponent(state.editing.laborId), {
        method: 'POST',
        body: {
            capacities: payload,
            name: state.editing.name || '',
            workNo: state.editing.workNo || '',
            // 供后端记录「新增/移除」明细
            before: capacitiesToPayload(state.editing.capacities || [])
        }
    })
        .then(function(data) {
            if (!data.success) throw new Error(data.message || '保存失败');
            // 本地同步，避免额外再查询一次上游
            state.editing.capacities = payload.map(function(p) {
                return {
                    code: p.code,
                    name: p.name,
                    source: p.source,
                    prodType: p.prodType,
                    allowSubCapacity: p.allowSubCap === 1,
                    groupCode: p.groupCode,
                    subCapacities: p.subCapacities
                };
            });
            renderPeople();
            dom.editorMeta.textContent = [
                state.editing.workNo ? '工号 ' + state.editing.workNo : '',
                state.editing.locationCode ? '门店 ' + state.editing.locationCode : '',
                '当前 ' + state.editing.capacities.length + ' 项能力'
            ].filter(Boolean).join(' · ');
            if (!levelPayload.length) return null;
            // 等级能力走独立接口，只提交有变化的项
            return apiFetch('/labour/level-capacity/' + encodeURIComponent(state.editing.laborId), {
                method: 'POST',
                body: {
                    levelCapacities: levelPayload,
                    name: state.editing.name || '',
                    workNo: state.editing.workNo || '',
                    capacityCount: payload.length,
                    beforeLevelCapacities: state.editing.levelCapacities || []
                }
            })
                .then(function(ld) {
                    if (!ld.success) throw new Error('劳动能力已保存，等级能力保存失败：' + (ld.message || '未知错误'));
                    changedLevels = diffLevelCodes(beforeLevelList);
                    applyLevelSelection();
                    return null;
                });
        })
        .then(function() {
            // 保留编辑器，高亮本次变更的能力与等级能力；成功提示改用 toast
            markSavedChanges(diffCapacityState(beforeCaps, snapshotCapacityState(payload)), changedLevels);
            showToast('劳动能力已保存', 'success');
        })
        .catch(function(err) {
            const msg = err.message || '未知错误';
            dom.editorMsg.textContent = msg.indexOf('已保存') >= 0 ? msg : '保存失败：' + msg;
            dom.editorMsg.className = 'msg error';
        })
        .finally(function() {
            dom.saveBtn.disabled = false;
            dom.saveBtn.textContent = '保存能力';
        });
}

// ====== 事件绑定 ======
function bindEvents() {
    dom.searchBtn.addEventListener('click', function() { searchPeople(true); });
    dom.inactiveToggle.addEventListener('click', toggleInactive);
    dom.nameInput.addEventListener('input', function() {
        if (namePickerTimer) clearTimeout(namePickerTimer);
        namePickerTimer = setTimeout(fetchNamePicker, 250);
    });
    dom.nameInput.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            searchPeople(true);
        } else if (e.key === 'Escape') {
            hideNamePicker();
        }
    });
    dom.namePickerList.addEventListener('click', function(e) {
        const item = e.target.closest('.name-picker-item');
        if (!item) return;
        const name = item.getAttribute('data-name') || '';
        const count = parseInt(item.getAttribute('data-count'), 10) || 0;
        dom.nameInput.value = name;
        hideNamePicker();
        state.page = 1;
        runLabourQuery(name, count);
    });
    // 点击下拉菜单以外的区域时收起候选
    document.addEventListener('click', function(e) {
        if (!dom.namePicker || dom.namePicker.style.display === 'none') return;
        if (e.target === dom.nameInput || dom.namePicker.contains(e.target)) return;
        hideNamePicker();
    });
    dom.prevBtn.addEventListener('click', function() {
        if (state.page > 1) { state.page--; searchPeople(false); }
    });
    dom.nextBtn.addEventListener('click', function() {
        if (state.page < state.totalPage) { state.page++; searchPeople(false); }
    });
    dom.peopleBody.addEventListener('click', function(e) {
        const removeBtn = e.target.closest('button[data-remove]');
        if (removeBtn) {
            removePersonFromGroup(parseInt(removeBtn.getAttribute('data-remove'), 10));
            return;
        }
        const btn = e.target.closest('button[data-edit]');
        if (!btn) return;
        const idx = parseInt(btn.getAttribute('data-edit'), 10);
        const person = state.people[idx];
        if (person) openEditor(person);
    });
    dom.capFilter.addEventListener('input', function() {
        state.filter = dom.capFilter.value || '';
        renderCapList();
    });
    dom.capList.addEventListener('click', function(e) {
        const othersToggle = e.target.closest('[data-others-toggle]');
        if (othersToggle) {
            state.othersOpen = !(state.othersOpen === true);
            renderCapList();
            return;
        }
        const toggle = e.target.closest('button[data-sub-toggle]');
        if (!toggle) return;
        const code = toggle.getAttribute('data-sub-toggle');
        state.subOpen[code] = !state.subOpen[code];
        renderCapList();
    });
    dom.capList.addEventListener('change', function(e) {
        const target = e.target;
        if (target.classList.contains('level-cap-select')) {
            applyLevelSelect(target, state.levelSelected);
            return;
        }
        if (target.classList.contains('cap-check')) {
            onCapToggle(target.getAttribute('data-code'), target.checked);
        } else if (target.classList.contains('sub-check')) {
            const parent = target.getAttribute('data-parent');
            const sub = target.getAttribute('data-sub');
            state.selected[parent] = state.selected[parent] || {};
            if (target.checked) state.selected[parent][sub] = true;
            else delete state.selected[parent][sub];
            updateCapStats();
        }
    });
    // 姓名组
    dom.nameGroupChips.addEventListener('click', function(e) {
        const chip = e.target.closest('button[data-group]');
        if (!chip) return;
        queryNameGroup(parseInt(chip.getAttribute('data-group'), 10));
    });
    dom.nameGroupManageBtn.addEventListener('click', function() { openGroupModal('name'); });
    dom.groupCloseBtn.addEventListener('click', closeGroupModal);
    dom.groupTabs.addEventListener('click', function(e) {
        const tabBtn = e.target.closest('.group-tab');
        if (tabBtn) switchGroupTab(tabBtn.getAttribute('data-tab'));
    });
    dom.groupSaveBtn.addEventListener('click', saveGroupFromForm);
    dom.groupResetBtn.addEventListener('click', resetGroupForm);
    dom.groupList.addEventListener('click', function(e) {
        const editBtn = e.target.closest('button[data-group-edit]');
        if (editBtn) {
            editNameGroup(parseInt(editBtn.getAttribute('data-group-edit'), 10));
            return;
        }
        const delBtn = e.target.closest('button[data-group-del]');
        if (delBtn) deleteNameGroup(parseInt(delBtn.getAttribute('data-group-del'), 10));
    });
    // 能力组
    dom.capGroupFilter.addEventListener('input', renderCapGroupPicker);
    dom.capGroupPicker.addEventListener('change', function(e) {
        const target = e.target;
        if (target.classList.contains('cap-picker-sub')) {
            const parent = target.getAttribute('data-parent');
            const sub = target.getAttribute('data-sub');
            capPickerSubs[parent] = capPickerSubs[parent] || {};
            if (target.checked) capPickerSubs[parent][sub] = true;
            else delete capPickerSubs[parent][sub];
            return;
        }
        if (!target.classList.contains('cap-picker-check')) return;
        const code = target.getAttribute('data-code');
        if (target.checked) {
            if (!capPickerSelected[code]) {
                capPickerSelected[code] = true;
                capPickerOrder.push(code);
            }
            if (!subOptionCache[code]) preloadSubOptions();
            renderCapGroupPicker();
        } else {
            delete capPickerSelected[code];
            delete capPickerSubs[code];
            capPickerOrder = capPickerOrder.filter(function(c) { return c !== code; });
            renderCapGroupPicker();
        }
    });
    dom.capGroupSaveBtn.addEventListener('click', saveCapGroup);
    dom.capGroupLevels.addEventListener('change', function(e) {
        if (e.target.classList.contains('level-cap-select')) applyLevelSelect(e.target, capGroupLevels);
    });
    dom.capGroupResetBtn.addEventListener('click', function() {
        resetCapGroupForm();
        renderCapGroupPicker();
    });
    dom.capGroupList.addEventListener('click', function(e) {
        const editBtn = e.target.closest('button[data-cap-edit]');
        if (editBtn) {
            editCapGroup(parseInt(editBtn.getAttribute('data-cap-edit'), 10));
            return;
        }
        const delBtn = e.target.closest('button[data-cap-del]');
        if (delBtn) deleteCapGroup(parseInt(delBtn.getAttribute('data-cap-del'), 10));
    });
    // 快速切换
    dom.quickSwitchButtons.addEventListener('click', function(e) {
        const btn = e.target.closest('button[data-switch]');
        if (btn) applySwitchRule(parseInt(btn.getAttribute('data-switch'), 10));
    });
    dom.groupSwitchButtons.addEventListener('click', function(e) {
        const btn = e.target.closest('button[data-switch]');
        if (btn) applySwitchRuleToGroup(parseInt(btn.getAttribute('data-switch'), 10));
    });
    dom.quickSwitchManageBtn.addEventListener('click', function() { openGroupModal('switch'); });
    dom.switchOffFilter.addEventListener('input', renderSwitchPickers);
    dom.switchOnFilter.addEventListener('input', renderSwitchPickers);
    dom.switchOffPicker.addEventListener('change', function(e) {
        const target = e.target;
        if (target.classList.contains('switch-off-sub')) {
            const parent = target.getAttribute('data-parent');
            const sub = target.getAttribute('data-sub');
            switchOffSubs[parent] = switchOffSubs[parent] || {};
            if (target.checked) switchOffSubs[parent][sub] = true;
            else delete switchOffSubs[parent][sub];
            return;
        }
        if (!target.classList.contains('switch-off-check')) return;
        const code = target.getAttribute('data-code');
        if (target.checked) {
            switchOffSelected[code] = true;
            if (!subOptionCache[code]) preloadSubOptions();
            renderSwitchPickers();
        } else {
            delete switchOffSelected[code];
            delete switchOffSubs[code];
            renderSwitchPickers();
        }
    });
    dom.switchOnPicker.addEventListener('change', function(e) {
        const target = e.target;
        if (target.classList.contains('switch-on-sub')) {
            const parent = target.getAttribute('data-parent');
            const sub = target.getAttribute('data-sub');
            switchOnSubs[parent] = switchOnSubs[parent] || {};
            if (target.checked) switchOnSubs[parent][sub] = true;
            else delete switchOnSubs[parent][sub];
            return;
        }
        if (!target.classList.contains('switch-on-check')) return;
        const code = target.getAttribute('data-code');
        if (target.checked) {
            switchOnSelected[code] = true;
            if (!subOptionCache[code]) preloadSubOptions();
            renderSwitchPickers();
        } else {
            delete switchOnSelected[code];
            delete switchOnSubs[code];
            renderSwitchPickers();
        }
    });
    dom.switchSaveBtn.addEventListener('click', saveSwitchRule);
    dom.switchLevels.addEventListener('change', function(e) {
        if (e.target.classList.contains('level-cap-select')) applyLevelSelect(e.target, switchLevels);
    });
    dom.switchResetBtn.addEventListener('click', function() {
        resetSwitchForm();
        renderSwitchPickers();
    });
    dom.switchList.addEventListener('click', function(e) {
        const upBtn = e.target.closest('button[data-switch-up]');
        if (upBtn) {
            moveSwitchRule(parseInt(upBtn.getAttribute('data-switch-up'), 10), -1);
            return;
        }
        const downBtn = e.target.closest('button[data-switch-down]');
        if (downBtn) {
            moveSwitchRule(parseInt(downBtn.getAttribute('data-switch-down'), 10), 1);
            return;
        }
        const editBtn = e.target.closest('button[data-switch-edit]');
        if (editBtn) {
            editSwitchRule(parseInt(editBtn.getAttribute('data-switch-edit'), 10));
            return;
        }
        const delBtn = e.target.closest('button[data-switch-del]');
        if (delBtn) deleteSwitchRule(parseInt(delBtn.getAttribute('data-switch-del'), 10));
    });
    dom.saveBtn.addEventListener('click', saveCapacities);
    dom.cancelBtn.addEventListener('click', closeEditor);
}

// ====== 页签：劳动能力 / 班组状态 ======
function initPageTabs() {
    const tabs = document.getElementById('pageTabs');
    const labourPane = document.getElementById('labourPane');
    const staffPane = document.getElementById('staffPane');
    const staffTab = document.getElementById('staffTab');
    const frame = document.getElementById('staffFrame');
    if (!tabs || !labourPane || !staffPane) return;

    function select(key) {
        Array.prototype.forEach.call(tabs.querySelectorAll('.page-tab'), function (b) {
            b.classList.toggle('active', b.getAttribute('data-tab') === key);
        });
        labourPane.style.display = key === 'labour' ? '' : 'none';
        staffPane.style.display = key === 'staff' ? '' : 'none';
        // 首次切到班组状态时才加载 iframe（省一次请求）
        if (key === 'staff' && frame && frame.getAttribute('src').indexOf('staff.html') < 0) {
            frame.setAttribute('src', frame.getAttribute('data-src'));
        }
    }

    tabs.addEventListener('click', function (e) {
        const b = e.target.closest ? e.target.closest('.page-tab') : null;
        if (!b || b.style.display === 'none') return;
        select(b.getAttribute('data-tab'));
    });

    // 功能开关：管理页关掉「班组状态」时，页签不出现
    fetch(API_BASE + '/features')
        .then(function (r) { return r.json(); })
        .then(function (d) {
            const on = !(d && d.data && d.data.staffQuery === false);
            if (staffTab) staffTab.style.display = on ? '' : 'none';
            if (!on) select('labour');
            else if (/[?&]tab=staff/.test(location.search)) select('staff');
        })
        .catch(function () { /* 读不到开关就不显示页签 */ });
}

document.addEventListener('DOMContentLoaded', function() {
    bindEvents();
    updateInactiveToggle();
    renderNameGroups();
    renderQuickSwitch();
    initDeviceAuth();
    initPageTabs();
});
