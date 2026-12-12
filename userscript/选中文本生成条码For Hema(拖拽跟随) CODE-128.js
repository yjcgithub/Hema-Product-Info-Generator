// ==UserScript==
// @name         选中文本生成条码For Hema(拖拽跟随) CODE-128
// @namespace    http://tampermonkey.net/
// @version      V6.00
// @description  选中文字后拖动显示悬浮窗并跟随，拖拽到悬浮窗生成CODE-128条形码并跟随鼠标；同时内置「拣货效率同步」面板：在 UMS 页面取数回传到拣货效率统计后端；并集成生产主管工作台的「批次单增强」（历史批次 / 拣货人员与滑道筛选 / 时间列同步）
// @author       YJC / hema-picking-efficiency
// @match        https://portalpro.hemaos.com/*
// @match        https://ums.hemaos.com/*
// @match        https://production-board.hemaos.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_cookie
// @connect      *
// @run-at       document-idle
// @license MIT
// ==/UserScript==

/* 说明：本文件 = 条码脚本（原样保留）+ 文件末尾追加的「拣货效率同步」面板 + 「批次单增强」模块。
   1) 已去掉 greasyfork 的 @downloadURL / @updateURL —— 否则在线更新会把追加的同步代码覆盖掉；
   2) 已把 @grant none 换成 GM_* 权限（同步面板需要 GM_xmlhttpRequest / GM_cookie）；
   3) 同步面板只在顶层窗口创建，iframe 里不重复出现（见文件末尾的判断）。 */

/* ============================== 统一配置区 ==============================
   所有可调项集中在这里，改完保存、刷新页面即生效；正文不再出现散落的魔法值。
   ├─ common  ：脚本级标识与通用常量（单例键 / 重试间隔 / 字体）
   ├─ barcode ：拖拽生成 CODE-128 条码（配置持久化在 localStorage）
   └─ sync    ：拣货效率同步（面板 / 接口 / 自动同步；配置持久化在 GM 存储）
   注：CODE128_PATTERNS 是 CODE-128 编码表（协议数据，非配置项），仍留在使用处附近。
   ====================================================================== */
var US_CFG = {
  /* ---------------------------- 通用 ---------------------------- */
  common: {
    singletonKey: '__barcodeInstanceV2__',                        // 防重复注入（条码功能）
    configUiSingletonKey: '__tm_barcode_config_ui_created_v2__',  // 防重复创建设置面板
    bodyRetryMs: 50,                                              // body 未就绪时的重试间隔
    fontStack: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'
  },

  /* ------------------------- 条码功能 ------------------------- */
  barcode: {
    storageKey: 'tm_barcode_config',            // localStorage 键名
    defaults: {                                 // 首次运行的默认配置
      barWidth: 2,
      barHeight: 100,
      showConfig: false,
      countdownTime: 2,
      enabled: false,
      removeWatermark: false
    },
    domIds: [                                   // 脚本重载时需要先清理的旧 DOM
      'tm-drop-zone',
      'tm-barcode-container',
      'tm-config-panel',
      'tm-toggle-btn'
    ],
    el: {                                       // 面板元素 id（HTML 与 JS 都从这里取，保证一处修改）
      dropZone: 'tm-drop-zone',
      container: 'tm-barcode-container',
      toggleBtn: 'tm-toggle-btn',
      barcode: 'tm-barcode',
      panel: 'tm-config-panel',
      saveBtn: 'saveConfigBtn',
      closeBtn: 'closeConfigBtn',
      width: 'barWidthInput',
      height: 'barHeightInput',
      countdown: 'countdownTimeInput',
      enabled: 'enabledCheckbox',
      watermark: 'removeWatermarkCheckbox'
    }
  },

  /* ------------------------ 拣货效率同步 ------------------------ */
  sync: {
    umsPath: '/out/PickOrderManager/listPickOrderForB2C.json',   // 拣货单接口路径
    openUrl: 'http://8.137.63.172:40043/',                       // 「打开统计页面」跳转地址
    maxPages: 400,              // 分页保护上限，与后端一致
    maxLog: 300,                // 调试日志最多保留条数
    pageSize: 100,              // 每页条数兜底（后端 /api/ums/config 返回的 num 优先）
    backendTimeoutMs: 180000,   // 请求后端的超时
    umsTimeoutMs: 60000,        // 请求拣货单接口的超时（GM_xmlhttpRequest 降级路径）
    autoCheckMs: 15000,         // 自动同步：多久检查一次是否到点
    countdownTickMs: 1000,      // 状态 / 倒计时刷新间隔
    intervalMin: 5,             // 自动同步间隔默认值（分钟）
    intervalMinLimit: 1,        // 自动同步间隔允许的最小值（分钟）
    intervalMaxLimit: 1440,     // 自动同步间隔允许的最大值（分钟）
    mountTries: 20,             // 等待条码设置面板出现的轮询次数
    mountIntervalMs: 500,       // 轮询间隔（与 mountTries 相乘 = 最长等待时间）
    panelWidth: 'min(264px, calc(100vw - 32px))',  // 挂进条码面板时的宽度
    floatingWidth: 240,         // 找不到条码面板时的浮动面板宽度
    hostId: 'hps-host',         // 浮动面板（找不到条码设置面板时的兜底）宿主 id
    domId: 'hps-cfg',           // 同步卡片根节点 id（<style> 也用它限定作用域）
    keys: {                     // GM 存储键名
      base: 'base', enabled: 'enabled', intervalMin: 'intervalMin', range: 'range',
      incremental: 'incremental', apiOrigin: 'apiOrigin', path: 'path', last: 'last'
    },
    defaults: {                 // 首次运行的默认值（被 GM 存储里已有的值覆盖）
      base: 'http://8.137.63.172:3001',
      enabled: false,           // 自动同步：默认关闭，需在面板里手动勾选
      intervalMin: 5,
      range: 'today',           // today | y2 | d3 | d7
      incremental: true,
      apiOrigin: 'https://ums.hemaos.com',   // 接口所在域（可能与页面域不同）
      path: ''                  // 空 = 用上面的 umsPath
    },
    el: {                       // 同步面板元素 id（HTML 与 JS 都从这里取）
      dot: 'hpsDot', state: 'hpsState',
      base: 'hpsBase', on: 'hpsOn', min: 'hpsMin', range: 'hpsRange', inc: 'hpsInc',
      now: 'hpsNow', test: 'hpsTest', open: 'hpsOpen', tip: 'hpsTip',
      dbgHead: 'hpsDbgH', dbgArrow: 'hpsDbgA', dbgCount: 'hpsDbgN', dbgBody: 'hpsDbgBody',
      dbgCopy: 'hpsDbgCopy', dbgClear: 'hpsDbgClr',
      apiOrigin: 'hpsApiOrigin', path: 'hpsPath',
      ckHead: 'hpsCkH', ckArrow: 'hpsCkA', ckCount: 'hpsCkN', ckBody: 'hpsCkB', ckVal: 'hpsCkVal',
      ckSave: 'hpsCkSave', ckCopy: 'hpsCkCopy', ckRefresh: 'hpsCkRefresh'
    },
    /* 内联样式：整块 UI 会被塞进条码设置面板，所以全部走内联样式；
       颜色/边框统一用 --hps-* 变量，深色模式只需在 #hps-cfg.tm-dark 上换一套变量 */
    styles: {
      inp: 'width:100%;box-sizing:border-box;border:1px solid var(--hps-bd,#cbd5e1);border-radius:8px;padding:5px 8px;font:inherit;color:var(--hps-fg,#0f172a);background:var(--hps-bg,#fff);outline:none',
      row: 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:6px',
      lab: 'display:inline-flex;align-items:center;gap:5px;min-width:0',
      chk: 'width:14px;height:14px;accent-color:#2563eb;margin:0;flex:none',
      num: 'width:44px;box-sizing:border-box;flex:none;border:1px solid var(--hps-bd,#cbd5e1);border-radius:8px;padding:3px 6px;font:inherit;color:var(--hps-fg,#0f172a);background:var(--hps-bg,#fff);outline:none',
      sel: 'min-width:0;flex:1;border:1px solid var(--hps-bd,#cbd5e1);border-radius:8px;padding:3px 6px;font:inherit;color:var(--hps-fg,#0f172a);background:var(--hps-bg,#fff);outline:none',
      btn: 'border:1px solid var(--hps-btn-bd,#c9d6ea);background:var(--hps-btn-bg,#fff);border-radius:8px;padding:4px 10px;font:inherit;cursor:pointer;color:var(--hps-fg,#0f172a);text-align:center',
      grid2: 'display:grid;grid-template-columns:1fr 1fr;gap:7px 8px;margin-top:9px',
      lb: 'color:var(--hps-muted,#94a3b8);font-size:11px',
      linkS: 'border:0;background:transparent;color:var(--hps-accent,#2563eb);cursor:pointer;font:11px/1 inherit;padding:0 3px',
      secH: 'display:flex;align-items:center;gap:6px;cursor:pointer;color:var(--hps-sec-h,#475569);font-weight:600;user-select:none',
      sec: 'margin-top:9px;border-top:1px dashed var(--hps-line,#e2e8f0);padding-top:7px',
      card: 'padding:9px 10px;box-sizing:border-box;border:1px solid var(--hps-card-bd,#e2e8f0);border-radius:12px;background:var(--hps-card,#f8fafc);font:12px/1.6 -apple-system,"Segoe UI","Microsoft YaHei",sans-serif;color:var(--hps-fg,#0f172a);',
      logBox: 'height:96px;overflow:auto;background:var(--hps-bg,#fff);border:1px solid var(--hps-card-bd,#e2e8f0);border-radius:6px;padding:5px 6px'
    }
  }
};

(function() {
    'use strict';

    // 本脚本用于 Hema 系统：拖拽选中文本生成 CODE-128 条形码浮动窗口
    // 支持拖放目标、悬浮显示以及生成后跟随鼠标移动的条码展示

    const CFG_COMMON = US_CFG.common;               // 通用配置（见文件顶部「统一配置区」）
    const CFG_BARCODE = US_CFG.barcode;             // 条码功能配置
    const EL = CFG_BARCODE.el;                      // 面板元素 id：HTML 与 JS 共用一份

    const GLOBAL_SINGLETON_KEY = CFG_COMMON.singletonKey;
    const isTopWindow = () => {
        try {
            if (typeof window === 'undefined') return true;
            return window.top === window;
        } catch (_) { return true; }
    };
    const IS_TOP = isTopWindow();

    const isTopShellWindow = () => {
        if (!IS_TOP) return false;
        try {
            const body = document.body;
            if (!body) return false;
            const iframeCount = body.querySelectorAll('iframe').length;
            if (iframeCount === 0) return false;

            const shellTags = new Set(['IFRAME', 'SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'TEMPLATE']);
            const visibleChildren = Array.from(body.children).filter((el) => {
                if (shellTags.has(el.tagName)) return false;
                const style = window.getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return false;
                const rect = el.getBoundingClientRect();
                return rect.width > 8 && rect.height > 8;
            });
            const hasNonIframeVisibleChild = visibleChildren.some(el => el.tagName !== 'IFRAME');
            if (hasNonIframeVisibleChild) return false;

            const visibleText = (body.innerText || '').trim();
            if (visibleText.length < 500) return true;

            if (visibleChildren.length <= 1) return true;

            const businessSelectors = [
                '#app',
                '#root',
                '.app',
                '.main',
                '.workspace',
                '.pro-layout',
                '.portal-wrapper',
                '[data-v-app]',
                '[id*="portal"]',
                '[class*="portal"]'
            ];
            for (const sel of businessSelectors) {
                if (body.querySelector(sel)) return false;
            }
            return true;
        } catch (_) {
            return false;
        }
    };
    const shouldCreateConfig = () => {
        if (isTopShellWindow()) return false;
        return shouldCreateConfigPanel();
    };
    let SHOULD_CREATE_CONFIG = null;

    const CONFIG_UI_SINGLETON_KEY = CFG_COMMON.configUiSingletonKey;
    const CLAIM_TTL_MS = 8000;   // 面板归属心跳有效期：超时且全站找不到 UI 时允许其它框架接管
    const claimTarget = () => {
        try { return (window.top && window.top !== window) ? window.top : window; } catch (_) { return window; }
    };
    const readClaimAt = () => {
        try {
            const c = claimTarget()[CONFIG_UI_SINGLETON_KEY];
            return c && typeof c === 'object' ? (Number(c.at) || 0) : 0;
        } catch (_) { return 0; }
    };
    const claimFresh = () => {
        const at = readClaimAt();
        return at > 0 && Date.now() - at < CLAIM_TTL_MS;
    };
    const touchClaim = () => {
        try { claimTarget()[CONFIG_UI_SINGLETON_KEY] = { at: Date.now() }; } catch (_) {}
    };
    const shouldCreateConfigPanel = () => {
        try {
            // 全站已有现成面板（本框架或其它同源框架）：不再创建
            if (hasBarcodeUiAnywhere()) return false;
            // 其它实例刚认领、正在创建：先让位；实例失联后由看门狗接管
            if (claimFresh()) return false;
            touchClaim();
            return true;
        } catch (_) {
            return true;
        }
    };

    const BARCODE_DOM_IDS = CFG_BARCODE.domIds;
    // DOM 清理延迟到 ensureBodyThen 中执行，确保 body 已存在
    // 用属性选择器清掉「所有」同 id 节点：旧版脚本与合并版可能各插一份
    const cleanupOldDom = () => {
        BARCODE_DOM_IDS.forEach((id) => {
            try {
                const list = document.querySelectorAll('[id="' + id + '"]');
                for (let i = 0; i < list.length; i++) {
                    if (list[i].parentNode) list[i].parentNode.removeChild(list[i]);
                }
            } catch (_) {}
        });
    };

    // 同源文档集合（顶层 + 各层 iframe）
    const sameOriginDocs = () => {
        const docs = [];
        const add = (win, depth) => {
            if (!win || depth > 3) return;
            let doc = null;
            try { doc = win.document; } catch (e) { return; }
            if (!doc || docs.indexOf(doc) >= 0) return;
            docs.push(doc);
            let frames = null;
            try { frames = win.frames; } catch (e) { return; }
            for (let i = 0; frames && i < frames.length; i++) add(frames[i], depth + 1);
        };
        let topWin = window;
        try { topWin = window.top || window; } catch (e) { topWin = window; }
        add(topWin, 0);
        return docs;
    };

    // 全站（同源框架）是否还存在「条码设置」入口 / 面板
    const hasBarcodeUiAnywhere = () => {
        const docs = sameOriginDocs();
        for (let i = 0; i < docs.length; i++) {
            try {
                if (docs[i].getElementById(EL.toggleBtn) || docs[i].getElementById(EL.panel)) return true;
            } catch (_) {}
        }
        return false;
    };

    // 清掉其它同源框架里的「条码设置」按钮 / 面板（常见于同时装了旧版条码脚本：两层各出一个按钮）
    const removeBarcodeUiInOtherDocs = () => {
        const ids = [CFG_BARCODE.el.panel, CFG_BARCODE.el.toggleBtn];
        sameOriginDocs().forEach((doc) => {
            if (doc === document) return;
            ids.forEach((id) => {
                try {
                    const list = doc.querySelectorAll('[id="' + id + '"]');
                    for (let i = 0; i < list.length; i++) {
                        if (list[i].parentNode) list[i].parentNode.removeChild(list[i]);
                    }
                } catch (_) {}
            });
        });
    };

    // 只保留本实例创建的按钮 / 面板，其它同 id 节点（旧脚本或重复注入）移除
    const dedupeBarcodeUi = () => {
        // 自己的入口被页面重渲染移除时先挂回去，避免把其它框架里唯一的一份也删掉
        if (!toggleBtn || !toggleBtn.isConnected) {
            ensureConfigUiMounted();
            if (!toggleBtn || !toggleBtn.isConnected) return;
        }
        touchClaim(); // 心跳：告诉其它框架「面板还活着」
        try {
            const toggles = document.querySelectorAll('[id="' + EL.toggleBtn + '"]');
            for (let i = 0; i < toggles.length; i++) {
                if (toggles[i] !== toggleBtn && toggles[i].parentNode) {
                    toggles[i].parentNode.removeChild(toggles[i]);
                }
            }
            const panels = document.querySelectorAll('[id="' + EL.panel + '"]');
            for (let i = 0; i < panels.length; i++) {
                if (panels[i] !== configPanel && panels[i].parentNode) {
                    panels[i].parentNode.removeChild(panels[i]);
                }
            }
        } catch (_) {}
        removeBarcodeUiInOtherDocs();
    };

    if (typeof window !== 'undefined' && window[GLOBAL_SINGLETON_KEY]) {
        return;
    }
    try {
        if (typeof window !== 'undefined') {
            Object.defineProperty(window, GLOBAL_SINGLETON_KEY, {
                value: { startedAt: Date.now(), isTop: IS_TOP },
                writable: false, configurable: false, enumerable: false
            });
        }
    } catch (_) {
        try { if (typeof window !== 'undefined') window[GLOBAL_SINGLETON_KEY] = { startedAt: Date.now(), isTop: IS_TOP }; } catch (_) {}
    }

    const ensureBodyThen = (fn) => {
        let executed = false;
        const run = () => {
            if (executed) return;
            if (document.body) { executed = true; try { fn(); } catch (_) {} }
            else { setTimeout(run, CFG_COMMON.bodyRetryMs); }
        };
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', run, { once: true });
        } else {
            run();
        }
    };

    const CONFIG_KEY = CFG_BARCODE.storageKey;
    const DEFAULT_CONFIG = CFG_BARCODE.defaults;
    let config;
    try {
        const saved = JSON.parse(localStorage.getItem(CONFIG_KEY));
        config = saved ? Object.assign({}, DEFAULT_CONFIG, saved) : Object.assign({}, DEFAULT_CONFIG);
    } catch (_) {
        config = Object.assign({}, DEFAULT_CONFIG);
    }

    const CODE128_PATTERNS = [
        '11011001100','11001101100','11001100110','10010011000','10010001100',
        '10001001100','10011001000','10011000100','10001100100','11001001000',
        '11001000100','11000100100','10110011100','10011011100','10011001110',
        '10111001100','10011101100','10011100110','11001110010','11001011100',
        '11001001110','11011100100','11001110100','11101101110','11101001100',
        '11100101100','11100100110','11101100100','11100110100','11100110010',
        '11011011000','11011000110','11000110110','10100011000','10001011000',
        '10001000110','10110001000','10001101000','10001100010','11010001000',
        '11000101000','11000100010','10110111000','10110001110','10001101110',
        '10111011000','10111000110','10001110110','11101110110','11010001110',
        '11000101110','11011101000','11011100010','11011101110','11101011000',
        '11101000110','11100010110','11101101000','11101100010','11100011010',
        '11101111010','11001000010','11110001010','10100110000','10100001100',
        '10010110000','10010000110','10000101100','10000100110','10110010000',
        '10110000100','10011010000','10011000010','10000110100','10000110010',
        '11000010010','11001010000','11110111010','11000010100','10001111010',
        '10100111100','10010111100','10010011110','10111100100','10011110100',
        '10011110010','11110100100','11110010100','11110010010','11011011110',
        '11011110110','11110110110','10101111000','10100011110','10001011110',
        '10111101000','10111100010','11110101000','11110100010','10111011110',
        '10111101110','11101011110','11110101110','11010000100','11010010000',
        '11010011100','1100011101011'
    ];

    const $ = s => document.querySelector(s);
    const $$ = s => document.querySelectorAll(s);
    const createEl = (tag, props = {}) => Object.assign(document.createElement(tag), props);

    const rmWatermark = () => {
        if(config.removeWatermark) {
            const wm = $('.page-watermark');
            if(wm) wm.remove();
        }
    };

    const genCode128 = text => {
        if (!text) return [];

        const normalize = (str) => {
            let result = '';
            for (let i = 0; i < str.length; i++) {
                const ascii = str.charCodeAt(i);
                if (ascii >= 32 && ascii <= 126) {
                    result += str[i];
                }
            }
            return result;
        };

        const isDigit = (ch) => ch >= '0' && ch <= '9';
        const digitRunLength = (str, start) => {
            let len = 0;
            while (start + len < str.length && isDigit(str[start + len])) {
                len += 1;
            }
            return len;
        };

        const canUseCodeCAt = (str, index) => {
            const len = digitRunLength(str, index);
            return len >= 4 || (index === 0 && len >= 2);
        };

        const START_CODE_B = 104;
        const START_CODE_C = 105;
        const CODE_CODE_B = 100;
        const CODE_CODE_C = 99;
        const STOP_CODE = 106;

        const clean = normalize(text);
        if (!clean) return [];

        let codes = [];
        let pos = 0;
        let currentSet = canUseCodeCAt(clean, 0) ? 'C' : 'B';
        codes.push(currentSet === 'C' ? START_CODE_C : START_CODE_B);

        while (pos < clean.length) {
            if (currentSet === 'C') {
                const runLen = digitRunLength(clean, pos);
                if (runLen < 2) {
                    currentSet = 'B';
                    codes.push(CODE_CODE_B);
                    continue;
                }

                const pairs = Math.floor(runLen / 2);
                for (let i = 0; i < pairs; i++) {
                    const pair = clean.substr(pos + i * 2, 2);
                    codes.push(parseInt(pair, 10));
                }
                pos += pairs * 2;

                if (runLen % 2 === 1) {
                    currentSet = 'B';
                    codes.push(CODE_CODE_B);
                    continue;
                }
            } else {
                const runLen = digitRunLength(clean, pos);
                if (runLen >= 4) {
                    currentSet = 'C';
                    codes.push(CODE_CODE_C);
                    continue;
                }

                const ascii = clean.charCodeAt(pos);
                if (ascii < 32 || ascii > 126) {
                    pos += 1;
                    continue;
                }
                codes.push(ascii - 32);
                pos += 1;
            }
        }

        let checksum = codes[0];
        for (let i = 1; i < codes.length; i++) {
            checksum += codes[i] * i;
        }
        checksum %= 103;
        codes.push(checksum, STOP_CODE);

        const bars = [];
        codes.forEach(code => {
            const pattern = CODE128_PATTERNS[code];
            if (!pattern) return;
            for (let i = 0; i < pattern.length; i++) {
                bars.push(parseInt(pattern[i], 10));
            }
        });

        return bars;
    };

    const FONT_STACK = CFG_COMMON.fontStack;

    let dropZone = null;
    let container = null;
    let configPanel = null;
    let toggleBtn = null;

    // ====== 深色模式：整块插件 UI（设置面板 / 悬浮按钮 / 条码窗 / 同步卡 / 批次卡）跟随页面主题 ======
    const TM_DARK_CLASS = 'tm-dark';

    function ensureTmStyle() {
        if (document.getElementById('tm-css')) return;
        const style = document.createElement('style');
        style.id = 'tm-css';
        style.textContent = `
            /* 右下角「条码设置」按钮 */
            #${EL.toggleBtn}{position:fixed;right:1px;bottom:10px;z-index:2147483646;height:auto;padding:6px 10px;border:1px solid #cbd5e1;border-radius:999px;background:#fff;color:#1f2937;box-shadow:0 18px 38px rgba(15,23,42,.18);cursor:pointer;font:400 12px/1.4 ${FONT_STACK};transition:transform .18s ease,box-shadow .18s ease,background .18s ease,color .18s ease,border-color .18s ease;}
            #${EL.toggleBtn}:hover{color:#2563eb;border-color:#2563eb;}
            #${EL.toggleBtn}.tm-on{background:#2563eb;border-color:#2563eb;color:#fff;}
            #${EL.toggleBtn}.tm-on:hover{background:#1d4ed8;border-color:#1d4ed8;transform:translateY(-1px);box-shadow:0 20px 45px rgba(15,23,42,.22);}
            #${EL.toggleBtn}.tm-on:active{background:#1e40af;border-color:#1e40af;transform:translateY(1px);}
            #${EL.toggleBtn}.tm-dark{background:#1f2937;border-color:#3a4150;color:#e5e7eb;box-shadow:0 18px 38px rgba(0,0,0,.55);}
            #${EL.toggleBtn}.tm-dark:hover{color:#7cb0ff;border-color:#3c6fd6;}
            #${EL.toggleBtn}.tm-dark.tm-on{background:#2563eb;border-color:#2563eb;color:#fff;}

            /* 条码设置面板 */
            #${EL.panel}{width:min(264px,calc(100vw - 32px));max-height:calc(100vh - 32px);overflow-y:auto;overflow-x:hidden;background:#fff;color:#0f172a;border:1px solid #e5e7eb;border-radius:14px;box-shadow:0 18px 44px rgba(15,23,42,.18);font:12px/1.5 ${FONT_STACK};}
            #${EL.panel} .tm-head{display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-bottom:1px solid #eef2f7;cursor:move;user-select:none;}
            #${EL.panel} .tm-title{font-size:13px;font-weight:600;color:#0f172a;}
            #${EL.panel} .tm-body{padding:12px 14px 10px;}
            #${EL.panel} .tm-group{padding:0 12px;border:1px solid #eef2f7;border-radius:10px;background:#f8fafc;}
            #${EL.panel} .tm-help-wrap{position:relative;}
            #${EL.panel} .tm-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 0;cursor:pointer;}
            #${EL.panel} .tm-row + .tm-row{border-top:1px solid #eef2f7;}
            #${EL.panel} .tm-label{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#334155;}
            #${EL.panel} .tm-help{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;border-radius:50%;background:#dbeafe;color:#1d4ed8;font-size:10px;line-height:1;cursor:help;}
            #${EL.panel} .tm-switch{position:relative;display:inline-block;flex:0 0 auto;width:34px;height:18px;}
            #${EL.panel} .tm-switch input{position:absolute;width:0;height:0;opacity:0;margin:0;}
            #${EL.panel} .tm-switch i{position:absolute;top:0;right:0;bottom:0;left:0;border-radius:999px;background:#d5dbe3;transition:background .15s;}
            #${EL.panel} .tm-switch i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.25);transition:transform .15s;}
            #${EL.panel} .tm-switch input:checked + i{background:#2563eb;}
            #${EL.panel} .tm-switch input:checked + i::after{transform:translateX(16px);}
            #${EL.panel} .tm-switch input:focus-visible + i{box-shadow:0 0 0 3px rgba(37,99,235,.2);}
            #${EL.panel} .tm-params{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px;}
            #${EL.panel} .tm-param{display:flex;flex-direction:column;gap:4px;font-size:11px;color:#64748b;}
            #${EL.panel} .tm-param input{width:100%;height:30px;padding:0 8px;border:1px solid #dbe3ec;border-radius:8px;font-size:12px;color:#0f172a;background:#fff;outline:none;font-family:inherit;box-sizing:border-box;}
            #${EL.panel} .tm-param input:focus{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.14);}
            #${EL.panel} .tm-actions{display:flex;gap:8px;margin-top:12px;}
            #${EL.panel} .tm-btn{flex:1;height:30px;border:1px solid #dbe3ec;border-radius:8px;background:#fff;color:#475569;font-size:12px;cursor:pointer;font-family:inherit;}
            #${EL.panel} .tm-btn:hover{border-color:#93c5fd;color:#2563eb;}
            #${EL.panel} .tm-btn-primary{border-color:#2563eb;background:#2563eb;color:#fff;}
            #${EL.panel} .tm-btn-primary:hover{background:#1d4ed8;border-color:#1d4ed8;color:#fff;}
            #${EL.panel} .tm-foot{display:flex;justify-content:center;margin-top:10px;padding-top:8px;border-top:1px solid #eef2f7;}
            #${EL.panel} .tm-power{color:#94a3b8;text-decoration:none;font-size:11px;}
            #${EL.panel} .tm-power:hover{color:#475569;}
            #${EL.panel} .tm-help-pop{position:absolute;top:36px;left:0;right:0;width:auto;min-width:0;max-width:none;background:#fff;color:#0f172a;padding:10px 12px;border-radius:12px;font-size:12px;display:none;z-index:2147483647;box-shadow:0 15px 40px rgba(15,23,42,.16);line-height:1.65;border:1px solid #e2e8f0;box-sizing:border-box;}
            #${EL.panel} .tm-help-arrow{position:absolute;right:18px;width:0;height:0;border-left:7px solid transparent;border-right:7px solid transparent;}
            #${EL.panel} .tm-help-arrow-outer{top:-10px;border-bottom:10px solid #e2e8f0;}
            #${EL.panel} .tm-help-arrow-inner{top:-9px;border-left-width:6px;border-right-width:6px;border-bottom:9px solid #fff;}
            #${EL.panel} .tm-help-title{font-weight:600;margin-bottom:8px;color:#1d4ed8;font-size:13px;}
            #${EL.panel} .tm-help-line{color:#475569;}
            #${EL.panel} .tm-help-warn{margin-top:8px;color:#92400e;background:#fef3c7;border:1px solid #fcd34d;padding:8px 10px;border-radius:8px;font-size:12px;}

            /* 条码设置面板（深色） */
            #${EL.panel}.tm-dark{background:#1f1f1f;color:#e5e5e5;border-color:#303030;box-shadow:0 18px 44px rgba(0,0,0,.6);}
            #${EL.panel}.tm-dark .tm-head{border-bottom-color:#303030;}
            #${EL.panel}.tm-dark .tm-title{color:#e5e5e5;}
            #${EL.panel}.tm-dark .tm-group{background:#262626;border-color:#303030;}
            #${EL.panel}.tm-dark .tm-row + .tm-row{border-top-color:#303030;}
            #${EL.panel}.tm-dark .tm-label{color:#d9d9d9;}
            #${EL.panel}.tm-dark .tm-help{background:#1e3a5f;color:#93c5fd;}
            #${EL.panel}.tm-dark .tm-switch i{background:#434343;}
            #${EL.panel}.tm-dark .tm-switch i::after{background:#e5e5e5;}
            #${EL.panel}.tm-dark .tm-switch input:checked + i{background:#2563eb;}
            #${EL.panel}.tm-dark .tm-param{color:#8c8c8c;}
            #${EL.panel}.tm-dark .tm-param input{background:#1f1f1f;border-color:#434343;color:#e5e5e5;}
            #${EL.panel}.tm-dark .tm-btn{background:#262626;border-color:#434343;color:#bfbfbf;}
            #${EL.panel}.tm-dark .tm-btn:hover{border-color:#3c6fd6;color:#7cb0ff;}
            #${EL.panel}.tm-dark .tm-btn-primary{background:#2563eb;border-color:#2563eb;color:#fff;}
            #${EL.panel}.tm-dark .tm-btn-primary:hover{background:#1d4ed8;border-color:#1d4ed8;}
            #${EL.panel}.tm-dark .tm-foot{border-top-color:#303030;}
            #${EL.panel}.tm-dark .tm-power{color:#8c8c8c;}
            #${EL.panel}.tm-dark .tm-power:hover{color:#bfbfbf;}
            #${EL.panel}.tm-dark .tm-help-pop{background:#1f1f1f;color:#e5e5e5;border-color:#303030;box-shadow:0 15px 40px rgba(0,0,0,.6);}
            #${EL.panel}.tm-dark .tm-help-arrow-outer{border-bottom-color:#303030;}
            #${EL.panel}.tm-dark .tm-help-arrow-inner{border-bottom-color:#1f1f1f;}
            #${EL.panel}.tm-dark .tm-help-title{color:#7cc4ff;}
            #${EL.panel}.tm-dark .tm-help-line{color:#bfbfbf;}
            #${EL.panel}.tm-dark .tm-help-warn{background:#2b2111;border-color:#7a5418;color:#f0b45b;}

            /* 条码悬浮窗 */
            #${EL.container}{background:rgba(255,255,255,.98);color:#222;border:1px solid #e5e7eb;border-radius:10px;box-shadow:0 18px 40px rgba(15,23,42,.18);font:13px/1.5 ${FONT_STACK};}
            #${EL.container} #original-text{color:#6b7280;background:#f9fafb;border:1px solid #e5e7eb;}
            #${EL.container} #countdown-display{color:#991b1b;}
            #${EL.container}.tm-dark{background:rgba(31,31,31,.98);color:#e5e5e5;border-color:#303030;box-shadow:0 18px 40px rgba(0,0,0,.6);}
            #${EL.container}.tm-dark #original-text{color:#a6a6a6;background:#262626;border-color:#303030;}
            #${EL.container}.tm-dark #countdown-display{color:#ff7875;}
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    function bgLum(el) {
        if (!el) return null;
        try {
            const bg = getComputedStyle(el).backgroundColor || '';
            const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(bg);
            if (!m) return null;
            const a = m[4] == null ? 1 : Number(m[4]);
            if (a < 0.5) return null; // 透明背景忽略，继续向上找
            return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
        } catch (e) { return null; }
    }

    // 工作台的深色底常画在 #root / #app 这类外层容器上，body 仍是白色；
    // 固定定位的浮层（设置卡）祖先只有 body，必须再采一次「页面根容器」的底色
    function pageRootLum() {
        try {
            const cands = [document.querySelector('#root'), document.querySelector('#app'),
                document.querySelector('#container'), document.body && document.body.firstElementChild];
            for (let i = 0; i < cands.length; i++) {
                const el = cands[i];
                if (!el || el.nodeType !== 1) continue;
                const l = bgLum(el);
                if (l != null) return l;
            }
        } catch (e) { /* 忽略 */ }
        return null;
    }

    function isDarkPage() {
        try {
            const html = document.documentElement, body = document.body;
            // 批次增强模块已判定过的主题直接复用
            if (html.classList.contains('hep-dark')) return true;
            const flags = [
                html.getAttribute('data-theme') || '',
                String(html.className || '').replace(/\b(hep|tm)-dark\b/g, ''),
                body ? (body.getAttribute('data-theme') || '') : '',
                body ? String(body.className || '').replace(/\b(hep|tm)-dark\b/g, '') : ''
            ].join(' ').toLowerCase();
            if (/(^|[\s_-])(dark|night)([\s_-]|$)/.test(flags)) return true;
        } catch (e) { /* 忽略 */ }
        let lum = bgLum(document.body);
        if (lum == null) lum = bgLum(document.documentElement);
        const rootLum = pageRootLum();
        if (rootLum != null && rootLum < 0.45) return true;   // 页面根容器是深色
        return lum != null && lum < 0.45;
    }

    function applyTmTheme() {
        const dark = isDarkPage();
        const targets = [
            configPanel,
            toggleBtn,
            container,
            document.getElementById(US_CFG.sync.domId),
            document.getElementById(US_CFG.sync.hostId)
        ];
        for (let i = 0; i < targets.length; i++) {
            const el = targets[i];
            if (!el) continue;
            el.classList.toggle(TM_DARK_CLASS, dark);
            // 让批次增强卡片（.hep-dark .hep-set）跟随面板主题
            if (el === configPanel) el.classList.toggle('hep-dark', dark);
        }
    }

    ensureBodyThen(() => {
        cleanupOldDom();
        ensureTmStyle();
        if (isTopShellWindow()) return;
        // 每个非壳框架都跑看门狗：入口被重渲染移除会挂回，全站丢失会重建
        startConfigUiWatchdog();
        dropZone = createEl('div', {
            id: EL.dropZone,
            textContent: '拖拽至此\n生成条码',
            style: `
                position: fixed;
                z-index: 2147483646;
                width: 144px;
                min-height: 88px;
                padding: 10px 10px;
                background: linear-gradient(135deg, rgba(37,99,235,0.95), rgba(59,130,246,0.92));
                border: 1px solid rgba(59,130,246,0.9);
                border-radius: 14px;
                display: none;
                align-items: center;
                justify-content: center;
                text-align: center;
                font-weight: 600;
                color: #fff;
                font-size: 13px;
                font-family: ${FONT_STACK};
                line-height: 1.5;
                cursor: move;
                transition: transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
                box-shadow: 0 20px 40px rgba(15,23,42,0.18);
                pointer-events: auto;
                white-space: pre-line;
            `
        });
        document.body.appendChild(dropZone);

        container = createEl('div', {
            id: EL.container,
            innerHTML: `
                <div style="padding:10px 12px;background:linear-gradient(135deg,#2563eb,#4f46e5);color:#fff;border-top-left-radius:10px;border-top-right-radius:10px;display:flex;align-items:center;justify-content:space-between;cursor:move;user-select:none;font-family:${FONT_STACK};">
                    <strong style="font-size:14px;">条形码生成 (CODE-128)</strong>
                </div>
                <div style="padding:10px 12px;">
                    <div id="original-text" style="margin:6px 0;word-break:break-all;text-align:center;font-size:12px;padding:8px 10px;border-radius:4px;font-family:${FONT_STACK};min-height:38px;"></div>
                    <div id="${EL.barcode}" style="display:flex;background:#ffffff;overflow-x:auto;overflow-y:hidden;margin-top:0;border:1px solid #e5e7eb;border-radius:6px;padding:14px 0;min-height:110px;">
                    </div>
                    <div id="countdown-display" style="margin:8px 0 0;text-align:center;font-size:13px;font-weight:500;padding:4px 0;font-family:${FONT_STACK};"></div>
                </div>
            `,
            style: `
                position:fixed;top:16px;left:16px;z-index:2147483647;
                display:none;
                max-width:min(620px,calc(100vw - 32px));
                max-height:calc(100vh - 32px);
                overflow:hidden;
            `
        });
        document.body.appendChild(container);
        applyTmTheme();
    });

    // ====== 「条码设置」UI：创建 / 被页面重渲染移除后重挂 / 实例失联后接管 ======
    let configUiCreated = false;
    let dedupeTimer = null;

    function ensureConfigUiMounted() {
        if (!configUiCreated || !document.body) return;
        if (toggleBtn && !toggleBtn.isConnected) {
            ensureTmStyle();
            document.body.appendChild(toggleBtn);
            if (configPanel && !configPanel.isConnected) document.body.appendChild(configPanel);
            applyTmTheme();
        }
    }

    function createConfigUI() {
        if (configUiCreated || !document.body) return;
        // 创建前先清掉其它同源框架里的旧条码 UI，避免同屏出现两个「条码设置」
        removeBarcodeUiInOtherDocs();
        configPanel = createEl('div', {
            id: EL.panel,
            innerHTML: `
                <div class="tm-head"><span class="tm-title">条形码设置</span></div>
                <div class="tm-body">
                    <div class="tm-group">
                        <div class="tm-help-wrap">
                            <label class="tm-row" id="enabledLabel">
                                <span class="tm-label">启用功能<span class="tm-help">?</span></span>
                                <span class="tm-switch"><input type="checkbox" id="${EL.enabled}" ${config.enabled?'checked':''}><i></i></span>
                            </label>
                            <div id="helpContent" class="tm-help-pop">
                                <div style="position:relative;">
                                    <div class="tm-help-arrow tm-help-arrow-outer"></div>
                                    <div class="tm-help-arrow tm-help-arrow-inner"></div>
                                    <div class="tm-help-title">使用说明</div>
                                    <div class="tm-help-line">1. 拖选或双击需要转为条码的内容。</div>
                                    <div class="tm-help-line">2. 按住鼠标左键不放开始拖动，悬浮窗会跟随文本移动。</div>
                                    <div class="tm-help-line">3. 将选中的文本拖拽到悬浮窗上，即可生成条码。</div>
                                    <div class="tm-help-warn">保存后刷新可应用所有设置。</div>
                                </div>
                            </div>
                        </div>
                        <label class="tm-row">
                            <span class="tm-label">移除水印</span>
                            <span class="tm-switch"><input type="checkbox" id="${EL.watermark}" ${config.removeWatermark?'checked':''}><i></i></span>
                        </label>
                    </div>
                    <div class="tm-params">
                        <label class="tm-param"><span>宽度</span><input type="number" id="${EL.width}" min="1" max="5" value="${config.barWidth}"></label>
                        <label class="tm-param"><span>高度</span><input type="number" id="${EL.height}" min="80" max="300" value="${config.barHeight}"></label>
                        <label class="tm-param"><span>倒计时</span><input type="number" id="${EL.countdown}" min="1" max="60" value="${config.countdownTime}"></label>
                    </div>
                    <div class="tm-actions">
                        <button id="${EL.saveBtn}" class="tm-btn tm-btn-primary">保存</button>
                        <button id="${EL.closeBtn}" class="tm-btn">关闭</button>
                    </div>
                    <div class="tm-foot">
                        <a href="https://yjmc.xyz/s/QRACz" target="_blank" class="tm-power">Powered by Qwen with YJC</a>
                    </div>
                </div>
            `,
            style: `
                position:fixed;top:16px;right:16px;z-index:2147483647;
                display:${config.showConfig?'block':'none'};
            `
        });
        document.body.appendChild(configPanel);

        toggleBtn = createEl('button', {
            id: EL.toggleBtn,
            className: config.enabled ? 'tm-on' : '',
            textContent: '条码设置',
            onclick: () => {
                if (!configPanel) return;
                configPanel.style.display = configPanel.style.display === 'block' ? 'none' : 'block';
                config.showConfig = configPanel.style.display === 'block';
                localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
            }
        });
        document.body.appendChild(toggleBtn);

        configUiCreated = true;
        touchClaim();
        // 旧版脚本可能稍后才注入：持续兜底，保证整屏只保留一个入口
        dedupeBarcodeUi();
        if (!dedupeTimer) dedupeTimer = setInterval(dedupeBarcodeUi, 2000);
        applyTmTheme();
    }

    function ensureConfigUi() {
        if (configUiCreated) { ensureConfigUiMounted(); return; }
        if (SHOULD_CREATE_CONFIG === null) SHOULD_CREATE_CONFIG = shouldCreateConfig();
        if (!SHOULD_CREATE_CONFIG) {
            // 之前判定「由其它框架创建」，但现在全站已找不到 UI（原框架刷新 / 被移除）：允许接管
            if (!isTopShellWindow() && !hasBarcodeUiAnywhere() && !claimFresh()) {
                touchClaim();
                SHOULD_CREATE_CONFIG = true;
            }
        }
        if (!SHOULD_CREATE_CONFIG) return;
        // 本框架里已有同 id 节点（旧实例残留）：直接接管，避免再创建一份
        const existedBtn = document.getElementById(EL.toggleBtn);
        if (existedBtn) {
            toggleBtn = existedBtn;
            configPanel = document.getElementById(EL.panel);
            configUiCreated = true;
            touchClaim();
            if (!dedupeTimer) dedupeTimer = setInterval(dedupeBarcodeUi, 2000);
            return;
        }
        createConfigUI();
    }

    // 看门狗：入口被页面重渲染移除就挂回去；全站丢失则重建
    function startConfigUiWatchdog() {
        setInterval(ensureConfigUi, 3000);
    }

    ensureBodyThen(() => { ensureConfigUi(); });

    ensureBodyThen(() => {
        if (SHOULD_CREATE_CONFIG === null) SHOULD_CREATE_CONFIG = shouldCreateConfig();
        if (!SHOULD_CREATE_CONFIG) return;
        const enabledLabel = $('#enabledLabel');
        const helpContent = $('#helpContent');
        if (enabledLabel && helpContent) {
            enabledLabel.addEventListener('mouseenter', () => { helpContent.style.display = 'block'; });
            enabledLabel.addEventListener('mouseleave', () => { helpContent.style.display = 'none'; });
            helpContent.addEventListener('mouseenter', () => { helpContent.style.display = 'block'; });
            helpContent.addEventListener('mouseleave', () => { helpContent.style.display = 'none'; });
        }
    });

    // 主题跟随：页面切浅色/深色、或批次增强模块判定出主题后重新对齐
    ensureBodyThen(() => {
        applyTmTheme();
        setInterval(applyTmTheme, 3000);
        try {
            const opt = { attributes: true, attributeFilter: ['class', 'data-theme'] };
            new MutationObserver(applyTmTheme).observe(document.documentElement, opt);
            if (document.body) new MutationObserver(applyTmTheme).observe(document.body, opt);
        } catch (e) { /* 忽略 */ }
    });

    const renderBarcode = bars => {
        const barcodeEl = $('#tm-barcode');
        barcodeEl.innerHTML = '';

        const quietZone = 10;
        for(let i = 0; i < quietZone; i++) {
            const space = createEl('div', {
                style: `width:${config.barWidth}px;height:${config.barHeight}px;background:white;display:inline-block;vertical-align:top;`
            });
            barcodeEl.appendChild(space);
        }

        bars.forEach(bit => {
            const bar = createEl('div', {
                style: `width:${config.barWidth}px;height:${config.barHeight}px;background-color:${bit===1?'#000000':'#FFFFFF'};display:inline-block;vertical-align:top;`
            });
            barcodeEl.appendChild(bar);
        });

        for(let i = 0; i < quietZone; i++) {
            const space = createEl('div', {
                style: `width:${config.barWidth}px;height:${config.barHeight}px;background:white;display:inline-block;vertical-align:top;`
            });
            barcodeEl.appendChild(space);
        }
    };

    let countdownInterval;
    let followMouseInterval;
    let currentMouseMoveHandler = null;
    let isDragging = false;

    const showBarcode = (text, x, y) => {
        if(text && config.enabled && container) {
            const bars = genCode128(text);
            if(bars.length > 0) {
                renderBarcode(bars);
                const origTextEl = $('#original-text');
                if (origTextEl) origTextEl.textContent = `原文: ${text}`;

                container.style.left = '16px';
                container.style.top = '16px';
                container.style.display = 'block';

                if(countdownInterval) clearInterval(countdownInterval);
                if(followMouseInterval) clearInterval(followMouseInterval);

                if(currentMouseMoveHandler) {
                    document.removeEventListener('mousemove', currentMouseMoveHandler);
                }

                let isFollowing = true;

                const followMouse = (e) => {
                    if (!isFollowing) return;
                    container.style.left = (e.clientX + 10) + 'px';
                    container.style.top = (e.clientY + 10) + 'px';
                };

                currentMouseMoveHandler = followMouse;
                document.addEventListener('mousemove', followMouse);

                let sec = config.countdownTime;
                const cdEl = $('#countdown-display');
                if (cdEl) cdEl.textContent = ` ${sec}秒后关闭`;

                countdownInterval = setInterval(() => {
                    sec--;
                    if (cdEl) cdEl.textContent = ` ${sec}秒后关闭`;
                    if(sec <= 0) {
                        clearInterval(countdownInterval);
                        isFollowing = false;
                        document.removeEventListener('mousemove', followMouse);
                        container.style.display = 'none';
                    }
                }, 1000);
            }
        }
    };

    // 供「批次单增强」模块调用：点容器号 → 生成 CODE-128 条码
    try {
        window.__TM_SHOW_BARCODE__ = function (text) {
            const v = String(text == null ? '' : text).trim();
            if (!v) return false;
            const was = config.enabled;
            config.enabled = true;          // 点击是显式行为，不受「拖拽生成」开关影响
            try { showBarcode(v, 16, 16); } catch (e) { /* 忽略 */ }
            finally { config.enabled = was; }
            return true;
        };
    } catch (e) { /* 忽略 */ }

    document.addEventListener('dragstart', (e) => {
        if (!config.enabled || !dropZone) return;

        const selectedText = window.getSelection().toString().trim();
        if (selectedText) {
            e.dataTransfer.setData('text/plain', selectedText);
            dropZone.style.display = 'flex';
            dropZone.style.left = (e.clientX + 10) + 'px';
            dropZone.style.top = (e.clientY + 10) + 'px';
            isDragging = true;
        }
    });

    document.addEventListener('mousemove', (e) => {
        if (isDragging && dropZone && dropZone.style.display === 'flex') {
            dropZone.style.left = (e.clientX + 10) + 'px';
            dropZone.style.top = (e.clientY + 10) + 'px';
        }
    });

    document.addEventListener('dragend', () => {
        isDragging = false;
        if (dropZone) dropZone.style.display = 'none';
    });

    ['dragover', 'drop'].forEach(eventType => {
        document.addEventListener(eventType, (e) => {
            if (!config.enabled) return;
            e.preventDefault();
        });
    });

    ensureBodyThen(() => {
        if (!dropZone) return;
        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            const data = e.dataTransfer.getData('text/plain');
            if(data) {
                const rect = dropZone.getBoundingClientRect();
                const x = rect.left;
                const y = rect.bottom;
                showBarcode(data, x, y);
            }
            dropZone.style.display = 'none';
        });

        dropZone.addEventListener('dragenter', (e) => {
            if (!config.enabled) return;
            e.preventDefault();
            dropZone.style.background = 'linear-gradient(135deg, rgba(16,185,129,0.96), rgba(164,230,206,0.95))';
            dropZone.style.borderColor = '#10b981';
            dropZone.style.color = '#065f46';
            dropZone.style.boxShadow = '0 22px 45px rgba(16,185,129,0.22)';
            dropZone.style.transform = 'scale(1.04)';
            dropZone.textContent = '释放生成!';
        });

        dropZone.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget || !dropZone.contains(e.relatedTarget)) {
                 dropZone.style.background = 'linear-gradient(135deg, rgba(59,130,246,0.95), rgba(37,99,235,0.92))';
                 dropZone.style.borderColor = 'rgba(59,130,246,0.9)';
                 dropZone.style.color = '#ffffff';
                 dropZone.style.boxShadow = '0 20px 40px rgba(15,23,42,0.18)';
                 dropZone.style.transform = 'scale(1)';
                 dropZone.textContent = '拖拽至此\n生成条码';
            }
        });

        dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
        });
    });

    ensureBodyThen(() => {
        if (SHOULD_CREATE_CONFIG === null) SHOULD_CREATE_CONFIG = shouldCreateConfig();
        if (!SHOULD_CREATE_CONFIG) return;
        const saveBtn = $('#' + EL.saveBtn);
        const closeBtn = $('#' + EL.closeBtn);
        if (!saveBtn || !closeBtn) return;

        saveBtn.onclick = () => {
            config.barWidth = parseInt($('#' + EL.width).value) || DEFAULT_CONFIG.barWidth;
            config.barHeight = parseInt($('#' + EL.height).value) || DEFAULT_CONFIG.barHeight;
            config.countdownTime = parseInt($('#' + EL.countdown).value) || DEFAULT_CONFIG.countdownTime;
            config.enabled = $('#' + EL.enabled).checked;
            config.removeWatermark = $('#' + EL.watermark).checked;

            config.showConfig = false;
            localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
            if(config.removeWatermark) rmWatermark();
            if (configPanel) configPanel.style.display = 'none';
            location.reload();
        };

        closeBtn.onclick = () => {
            if (configPanel) configPanel.style.display = 'none';
            config.showConfig = false;
            localStorage.setItem(CONFIG_KEY, JSON.stringify(config));
        };
    });

    if(config.removeWatermark) {
        rmWatermark();
        const observer = new MutationObserver(rmWatermark);
        observer.observe(document.body, { childList: true, subtree: true });
    }
})();

/* ================= 「拣货效率同步」（合并自 hema-pick-sync.user.js） =================
   取 UMS 拣货单数据回传到「拣货效率统计」后端入库。
   · 全部 UI 放在条码脚本的「条码设置」面板里（状态 / 设置 / 立即同步 / 调试日志 / 捕获的 Cookie）；
     若该面板在本窗口不存在，退化为右上角的独立浮动面板
   · 页面域与接口域不同时（portalpro.hemaos.com → ums.hemaos.com），在「调试日志 → 接口域」里改
   · 请求接口：先走 fetch（自动带 Cookie），被 CORS 拦则自动改走 GM_xmlhttpRequest
   ================================================================================== */
(function () {
  'use strict';

  // 本文件还兼管条码脚本（不能加 @noframes），这里自己判断：只在顶层窗口建面板，iframe 里不重复出现
  try { if (window.top !== window) return; } catch (e) { return; }

  /* ---------- 配置：全部取自文件顶部「统一配置区」的 US_CFG.sync ---------- */
  var CFG_S = US_CFG.sync;              // 同步模块配置
  var K = CFG_S.keys;                   // GM 存储键名
  var EL_S = CFG_S.el;                  // 同步面板元素 id
  var S = CFG_S.styles;                 // 内联样式
  var UMS_PATH = CFG_S.umsPath;         // 接口路径（cfg.path 为空时的兜底）
  var OPEN_URL = CFG_S.openUrl;         // 「打开统计页面」跳转地址
  var MAX_PAGES = CFG_S.maxPages;       // 分页保护上限，与后端一致
  var MAX_LOG = CFG_S.maxLog;           // 调试日志最多保留条数

  var cfg = {
    base: GM_getValue(K.base, CFG_S.defaults.base),
    enabled: GM_getValue(K.enabled, CFG_S.defaults.enabled),    // 自动同步：默认关闭，需在面板里手动勾选
    intervalMin: GM_getValue(K.intervalMin, CFG_S.defaults.intervalMin),
    range: GM_getValue(K.range, CFG_S.defaults.range),          // today | y2 | d3 | d7
    incremental: GM_getValue(K.incremental, CFG_S.defaults.incremental),
    apiOrigin: GM_getValue(K.apiOrigin, CFG_S.defaults.apiOrigin),  // 接口所在域（可能与页面域不同）
    path: GM_getValue(K.path, UMS_PATH)        // 接口路径，可改（排查 404 用）
  };
  var last = GM_getValue(K.last, null);        // { at, ok, msg, added, replaced, records, pages, range }
  var running = false;
  var stateText = '尚未同步';
  var stateCls = '';

  function saveCfg() {
    GM_setValue(K.base, cfg.base);
    GM_setValue(K.enabled, !!cfg.enabled);
    GM_setValue(K.intervalMin, cfg.intervalMin);
    GM_setValue(K.range, cfg.range);
    GM_setValue(K.incremental, !!cfg.incremental);
    GM_setValue(K.apiOrigin, cfg.apiOrigin);
    GM_setValue(K.path, cfg.path);
  }

  function api(path) {
    return String(cfg.base || '').replace(/\/+$/, '') + path;
  }
  // 接口域：允许留空（留空则回退到页面所在域）
  function apiOrigin() {
    var o = String(cfg.apiOrigin || '').trim();
    if (!o) return location.origin;
    if (!/^https?:\/\//i.test(o)) o = 'https://' + o;
    return o.replace(/\/+$/, '');
  }
  function umsPath() {
    var p = String(cfg.path || UMS_PATH).trim() || UMS_PATH;
    return p.charAt(0) === '/' ? p : '/' + p;
  }

  /* ---------- 小工具 ---------- */
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fmtTime(t) {
    var d = new Date(t);
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function hm(t) {
    var d = new Date(t);
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function oneLine(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function rangeOf() {
    var end = new Date(), start = new Date();
    if (cfg.range === 'y2') start.setDate(start.getDate() - 1);
    else if (cfg.range === 'd3') start.setDate(start.getDate() - 2);
    else if (cfg.range === 'd7') start.setDate(start.getDate() - 6);
    return { start: fmtDate(start), end: fmtDate(end) };
  }

  /* ---------- 请求 ---------- */
  // 请求后端：走 GM_xmlhttpRequest，不受页面跨域限制
  function http(method, url, body) {
    dbg('→ 后端 ' + method + ' ' + url);
    return new Promise(function (resolve, reject) {
      GM_xmlhttpRequest({
        method: method,
        url: url,
        headers: body ? { 'Content-Type': 'application/json' } : {},
        data: body ? JSON.stringify(body) : undefined,
        timeout: CFG_S.backendTimeoutMs,
        onload: function (res) {
          dbg('← 后端 ' + res.status + '（' + method + ' ' + url.replace(/^.*\/api/, '/api') + '）',
            res.status >= 400 ? 'err' : 'ok');
          var j = null;
          try { j = JSON.parse(res.responseText); }
          catch (e) {
            return reject(new Error('后端未返回 JSON（HTTP ' + res.status + '）：' +
              oneLine(res.responseText).slice(0, 120)));
          }
          if (res.status >= 400) return reject(new Error(j.error || ('HTTP ' + res.status)));
          resolve(j);
        },
        ontimeout: function () {
          dbg('后端请求超时：' + url, 'err');
          reject(new Error('请求后端超时'));
        },
        onerror: function () {
          dbg('无法连接后端：' + url, 'err');
          reject(new Error('无法连接后端（检查地址、服务是否已启动）'));
        }
      });
    });
  }

  // 拣货单接口请求：先按普通 fetch（浏览器自动带该域 Cookie）；
  // 页面域与接口域不同（如 portalpro.hemaos.com → ums.hemaos.com）且接口没开放 CORS 时，
  // fetch 会直接抛网络错误，这里自动改走 GM_xmlhttpRequest（扩展网络层：不受 CORS 限制，同样自动带目标域 Cookie）
  function umsRequest(url) {
    return fetch(url, {
      credentials: 'include',
      headers: { Accept: 'application/json, text/plain, */*' }
    }).then(function (res) {
      return res.text().then(function (t) { return { status: res.status, text: t, via: 'fetch' }; });
    }, function (e) {
      dbg('fetch 被拦截（多为跨域 CORS）：' + ((e && e.message) || e) + ' → 改用 GM_xmlhttpRequest', 'warn');
      return new Promise(function (resolve, reject) {
        GM_xmlhttpRequest({
          method: 'GET',
          url: url,
          headers: { Accept: 'application/json, text/plain, */*' },
          timeout: CFG_S.umsTimeoutMs,
          onload: function (r) { resolve({ status: r.status, text: r.responseText || '', via: 'GM' }); },
          ontimeout: function () { reject(new Error('接口请求超时：' + url)); },
          onerror: function () { reject(new Error('接口请求失败（网络不可达）：' + url)); }
        });
      });
    });
  }

  // 拣货单接口：按「接口域名 + 接口路径」拼 URL（同源则浏览器自动带上当前登录态 Cookie）
  function fetchPage(index, start, end, num) {
    var q = '?pickOperateType=3&pickOrderCode=&externalBatchCode=&subTaskType=&deliveryCodes=' +
      '&index=' + index + '&num=' + num +
      '&startDate=' + encodeURIComponent(start) + '&endDate=' + encodeURIComponent(end);
    var url = apiOrigin() + umsPath() + q;
    dbg('→ 接口 GET ' + url);
    return umsRequest(url).then(function (r) {
      if (r.status !== 200) {
        var extra = oneLine(r.text).slice(0, 140);
        dbg('← 接口 ' + r.status + '（via ' + r.via + '）' + (extra ? ' body: ' + extra : ''), 'err');
        throw new Error('接口返回 HTTP ' + r.status + '（via ' + r.via + '）：' + url +
          (r.status === 404 ? '　提示：接口域名/路径不对，可在「调试日志」里改' : '') +
          (extra ? '，返回片段：' + extra : ''));
      }
      var j, text = r.text;
      try { j = JSON.parse(text); }
      catch (e) {
        dbg('← 接口 200 但不是 JSON（登录态可能已失效）：' + oneLine(text).slice(0, 120), 'err');
        throw new Error('接口未返回 JSON（登录态可能已失效）：' + oneLine(text).slice(0, 100));
      }
      if (j.code !== 200 || !j.info) {
        dbg('← 接口 200 但 code=' + j.code + '：' + oneLine(JSON.stringify(j)).slice(0, 120), 'err');
        throw new Error('接口返回异常：' + oneLine(JSON.stringify(j)).slice(0, 150));
      }
      dbg('← 接口 200（via ' + r.via + '）index=' + index + ' 本页 ' + ((j.info.list || []).length) +
        ' 条 / 共 ' + (j.info.totalNum || 0) + ' 条', 'ok');
      return j;
    });
  }

  /* ---------- 同步主流程 ---------- */
  function sync() {
    if (running) return Promise.resolve();
    running = true;
    var rg = rangeOf(), pages = [], got = 0, total = 0, reached = false, complete = false, num = CFG_S.pageSize;
    setState('同步中…', 'run');
    dbg('— 开始同步 ' + rg.start + ' ~ ' + rg.end + (cfg.incremental ? '（增量）' : '（全量）') + ' —', 'run');

    return http('GET', api('/api/ums/config'))
      .then(function (j) { if (j && j.num) num = j.num; }, function (e) {
        dbg('读取后端配置失败，用默认每页 ' + num + ' 条：' + ((e && e.message) || e), 'warn');
      })
      .then(function () {
        function step(index) {
          return fetchPage(index, rg.start, rg.end, num).then(function (j) {
            var list = (j.info && j.info.list) || [];
            pages.push(j);
            got += list.length;
            total = Number(j.info && j.info.totalNum) || got;
            setState('同步中… 第 ' + (index + 1) + '/' + Math.max(1, Math.ceil(total / num)) +
              ' 页，已取 ' + got + '/' + total, 'run');
            if (!list.length || got >= total) { complete = true; return null; }
            if (pages.length >= MAX_PAGES) return null;
            if (!cfg.incremental) return step(index + 1);
            return http('POST', api('/api/ums/known'), {
              codes: list.map(function (x) { return String(x.code); })
            }).then(function (k) {
              if (k && k.known >= list.length) { reached = true; return null; }  // 整页都已入库：追平
              return step(index + 1);
            });
          });
        }
        return step(0);
      })
      .then(function () {
        dbg('回传后端：' + pages.length + ' 页，complete=' + complete + '，reached=' + reached);
        return http('POST', api('/api/ums/agent/data'), {
          startDate: rg.start, endDate: rg.end, complete: complete, reached: reached, pages: pages
        });
      })
      .then(function (r) {
        last = {
          at: Date.now(), ok: true, range: rg.start + ' ~ ' + rg.end, pages: pages.length,
          added: r.added || 0, replaced: r.replaced || 0,
          records: (r.meta && r.meta.recordCount) || 0,
          msg: (complete ? '全量' : '增量追平') + '，数据集 #' + r.id
        };
        running = false;
        GM_setValue('last', last);
        setState(lastText(), 'ok');
        tip('同步完成，可点「打开统计页面」查看', 'ok');
        showOpen(true);   // 同步成功：露出跳转按钮
        dbg('同步完成：新增 ' + last.added + ' 条，覆盖 ' + last.replaced + ' 条，合计 ' + last.records + ' 条', 'ok');
        refreshCookie(true, true);   // 顺手把最新 Cookie 推给后端：后端自己取数时也不会因登录态过期而失败
      })
      .catch(function (e) {
        last = {
          at: Date.now(), ok: false, range: rg.start + ' ~ ' + rg.end,
          msg: (e && e.message) || String(e)
        };
        running = false;
        GM_setValue('last', last);
        setState(lastText(), 'err');
        tip('同步失败', 'err');
        dbg('同步失败：' + last.msg, 'err');
        refreshCookie(true);
      });
  }

  function lastText() {
    if (!last) return '尚未同步';
    if (!last.ok) return '上次同步失败 ' + fmtTime(last.at) + '（' + last.range + '）：' + last.msg;
    return '上次同步 ' + fmtTime(last.at) + '（' + last.range + '，' + last.msg + '）：新增 ' +
      (last.added || 0) + ' 条' +
      ((last.replaced || 0) ? '，覆盖旧明细 ' + last.replaced + ' 条' : '') +
      '，共 ' + (last.records || 0) + ' 条';
  }
  function countdownText() {
    if (!cfg.enabled) return '自动同步：已关闭';
    var at = last && last.at ? last.at : 0;
    if (!at) return '自动同步：每 ' + cfg.intervalMin + ' 分钟，等待首次执行';
    var left = at + cfg.intervalMin * 60000 - Date.now();
    return '自动同步：每 ' + cfg.intervalMin + ' 分钟，' + (left > 0 ? Math.ceil(left / 1000) + ' 秒后执行' : '即将执行');
  }

  /* ---------- 面板：整块同步 UI ----------
     这一整块会被放进条码脚本的「条码设置」面板里（见本文件末尾的挂载逻辑），
     所以全部用内联样式（S = US_CFG.sync.styles）；元素 id 统一由 US_CFG.sync.el 提供，
     只有日志行的着色用一小段 <style> 限定在 #<US_CFG.sync.domId> 内 */
  var cfgBlock = document.createElement('div');
  cfgBlock.id = CFG_S.domId;
  // 自成一张卡片：与上方条码设置视觉分离
  cfgBlock.setAttribute('style', S.card);
  cfgBlock.innerHTML = [
    // 标题 + 状态（状态点 / 底色随结果变化）
    '<div style="display:flex;align-items:center;gap:6px">',
    '  <span id="' + EL_S.dot + '" style="width:8px;height:8px;border-radius:50%;background:#cbd5e1;flex:none"></span>',
    '  <span style="font-weight:600;color:var(--hps-accent,#1d4ed8)">拣货效率同步</span>',
    '</div>',
    '<div id="' + EL_S.state + '" class="hps-state" style="margin:5px 0 10px;padding:6px 8px;border-radius:8px;font-size:11px;line-height:1.5;font-variant-numeric:tabular-nums;word-break:break-all">尚未同步</div>',
    // 后端地址
    '<div style="' + S.lb + '">后端地址</div>',
    '<input id="' + EL_S.base + '" type="text" placeholder="如 http://localhost:3001/hpe" style="margin-top:3px;' + S.inp + '">',
    // 取数选项（两列）
    '<div style="' + S.grid2 + '">',
    '  <label style="' + S.lab + ';cursor:pointer"><input id="' + EL_S.on + '" type="checkbox" style="' + S.chk + '">自动同步</label>',
    '  <label style="' + S.lab + '">每<input id="' + EL_S.min + '" type="number" min="1" max="1440" step="1" style="' + S.num + '">分钟</label>',
    '  <label style="' + S.lab + '">范围<select id="' + EL_S.range + '" style="' + S.sel + '">',
    '    <option value="today">当天</option><option value="y2">昨天 ~ 今天</option>',
    '    <option value="d3">最近 3 天</option><option value="d7">最近 7 天</option></select></label>',
    '  <label style="' + S.lab + ';cursor:pointer"><input id="' + EL_S.inc + '" type="checkbox" style="' + S.chk + '">增量</label>',
    '</div>',
    // 操作（两个按钮一行，跳转按钮占整行）
    '<div style="' + S.grid2 + '">',
    '  <button id="' + EL_S.now + '" style="' + S.btn + '">立即同步</button>',
    '  <button id="' + EL_S.test + '" style="' + S.btn + '">测试接口</button>',
    '  <a id="' + EL_S.open + '" href="' + OPEN_URL + '" target="_blank" rel="noopener" title="' + OPEN_URL + '"',
    '    style="grid-column:1 / -1;display:none;text-decoration:none;' + S.btn + '">打开统计页面 ↗</a>',
    '</div>',
    '<div id="' + EL_S.tip + '" class="hps-tip" style="margin-top:6px;font-size:11px;min-height:14px"></div>',
    '<div style="' + S.sec + '">',
    '  <div id="' + EL_S.dbgHead + '" style="' + S.secH + '"><span id="' + EL_S.dbgArrow + '" style="width:10px;color:var(--hps-muted,#94a3b8)">▸</span><span>调试日志</span>',
    '    <span id="' + EL_S.dbgCount + '" style="color:var(--hps-muted,#94a3b8);font-weight:400"></span><span style="flex:1"></span>',
    '    <button id="' + EL_S.dbgCopy + '" style="' + S.linkS + '">复制</button>',
    '    <button id="' + EL_S.dbgClear + '" style="' + S.linkS + '">清空</button></div>',
    '  <div id="' + EL_S.dbgBody + '" style="display:none">',
    '    <div style="' + S.row + '"><span>接口域</span>',
    '      <input id="' + EL_S.apiOrigin + '" type="text" placeholder="https://ums.hemaos.com" style="flex:1;min-width:0;' + S.inp + '"></div>',
    '    <div style="' + S.row + '"><span>接口路径</span>',
    '      <input id="' + EL_S.path + '" type="text" style="flex:1;min-width:0;' + S.inp + '"></div>',
    '    <div id="' + EL_S.dbgArea + '" style="' + S.logBox + '"></div>',
    '  </div>',
    '</div>',
    '<div style="' + S.sec + '">',
    '  <div id="' + EL_S.ckHead + '" style="' + S.secH + '"><span id="' + EL_S.ckArrow + '" style="width:10px;color:var(--hps-muted,#94a3b8)">▸</span><span>捕获的 Cookie</span>',
    '    <span id="' + EL_S.ckCount + '" style="color:var(--hps-muted,#94a3b8);font-weight:400"></span><span style="flex:1"></span>',
    '    <button id="' + EL_S.ckSave + '" style="' + S.linkS + '">存到服务端</button>',
    '    <button id="' + EL_S.ckCopy + '" style="' + S.linkS + '">复制</button>',
    '    <button id="' + EL_S.ckRefresh + '" style="' + S.linkS + '">刷新</button></div>',
    '  <div id="' + EL_S.ckBody + '" style="display:none">',
    '    <textarea id="' + EL_S.ckVal + '" readonly placeholder="点「刷新」从浏览器读取（含 HttpOnly 登录态）"',
    '      style="width:100%;box-sizing:border-box;height:56px;resize:vertical;border:1px solid var(--hps-bd,#cbd5e1);background:var(--hps-bg,#fff);border-radius:8px;padding:5px 6px;font:11px/1.4 ui-monospace,Consolas,monospace;color:var(--hps-fg,#0f172a)"></textarea>',
    '    <div style="color:var(--hps-muted,#94a3b8);font-size:11px;margin-top:4px">「存到服务端」后，后端可自己带 Cookie 取数；也可复制粘贴到后端「实时获取 → 接口 Cookie → 设置」</div>',
    '  </div>',
    '</div>',
    '<style>#' + CFG_S.domId + ' .hps-ln{font:10px/1.4 ui-monospace,Consolas,monospace;color:#475569;word-break:break-all;white-space:pre-wrap}',
    '#' + CFG_S.domId + ' .hps-ln.ok{color:#047857}#' + CFG_S.domId + ' .hps-ln.err{color:#b91c1c}',
    '#' + CFG_S.domId + ' .hps-ln.warn{color:#b45309}#' + CFG_S.domId + ' .hps-ln.run{color:#1d4ed8}',
    // 状态条 / 提示文字：颜色交给 class，方便整体切深色
    '#' + CFG_S.domId + ' .hps-state{background:#f1f5f9;color:#64748b}',
    '#' + CFG_S.domId + ' .hps-state.run{background:#eff6ff;color:#1d4ed8}',
    '#' + CFG_S.domId + ' .hps-state.ok{background:#ecfdf5;color:#047857}',
    '#' + CFG_S.domId + ' .hps-state.err{background:#fef2f2;color:#b91c1c}',
    '#' + CFG_S.domId + ' .hps-tip{color:#64748b}',
    '#' + CFG_S.domId + ' .hps-tip.ok{color:#047857}',
    '#' + CFG_S.domId + ' .hps-tip.err{color:#b91c1c}',
    '#' + CFG_S.domId + ' select option{background:#fff;color:#0f172a}',
    // 深色：只换一套变量 + 状态/日志色
    '#' + CFG_S.domId + '.tm-dark{--hps-fg:#e5e5e5;--hps-bg:#1f1f1f;--hps-bd:#434343;--hps-card:#262626;--hps-card-bd:#303030;--hps-line:#303030;--hps-muted:#8c8c8c;--hps-sec-h:#bfbfbf;--hps-accent:#7cc4ff;--hps-btn-bg:#262626;--hps-btn-bd:#434343}',
    '#' + CFG_S.domId + '.tm-dark input[type=checkbox]{accent-color:#3c6fd6}',
    '#' + CFG_S.domId + '.tm-dark .hps-state{background:#303030;color:#a6a6a6}',
    '#' + CFG_S.domId + '.tm-dark .hps-state.run{background:#17233d;color:#7cc4ff}',
    '#' + CFG_S.domId + '.tm-dark .hps-state.ok{background:#162312;color:#95de64}',
    '#' + CFG_S.domId + '.tm-dark .hps-state.err{background:#2a1215;color:#ff7875}',
    '#' + CFG_S.domId + '.tm-dark .hps-tip{color:#8c8c8c}',
    '#' + CFG_S.domId + '.tm-dark .hps-tip.ok{color:#95de64}',
    '#' + CFG_S.domId + '.tm-dark .hps-tip.err{color:#ff7875}',
    '#' + CFG_S.domId + '.tm-dark .hps-ln{color:#a6a6a6}',
    '#' + CFG_S.domId + '.tm-dark .hps-ln.ok{color:#95de64}#' + CFG_S.domId + '.tm-dark .hps-ln.err{color:#ff7875}',
    '#' + CFG_S.domId + '.tm-dark .hps-ln.warn{color:#f0b45b}#' + CFG_S.domId + '.tm-dark .hps-ln.run{color:#7cc4ff}',
    '#' + CFG_S.domId + '.tm-dark select option{background:#1f1f1f;color:#e5e5e5}</style>'
  ].join('');

  var $ = function (sel) { return cfgBlock.querySelector(sel); };

  /* ---------- 元素引用（全部在 cfgBlock 内，id 见 US_CFG.sync.el） ---------- */
  var elBase = $('#' + EL_S.base), elOn = $('#' + EL_S.on), elMin = $('#' + EL_S.min),
    elRange = $('#' + EL_S.range), elInc = $('#' + EL_S.inc);
  var elState = $('#' + EL_S.state), elTip = $('#' + EL_S.tip), elOpen = $('#' + EL_S.open), elDot = $('#' + EL_S.dot);
  var elLogBody = $('#' + EL_S.dbgArea), elLogN = $('#' + EL_S.dbgCount), elPath = $('#' + EL_S.path), elLogA = $('#' + EL_S.dbgArrow);
  var elApiOrigin = $('#' + EL_S.apiOrigin);
  var elCkVal = $('#' + EL_S.ckVal), elCkN = $('#' + EL_S.ckCount), elCkA = $('#' + EL_S.ckArrow);

  /* ---------- 调试日志 ---------- */
  var logBuf = [];
  function dbg(msg, cls) {
    logBuf.push({ t: Date.now(), m: String(msg), c: cls || '' });
    if (logBuf.length > MAX_LOG) logBuf.splice(0, logBuf.length - MAX_LOG);
    try { console.log('[拣货效率同步]', msg); } catch (e) { /* ignore */ }
    renderLog();
  }
  function logText() {
    return logBuf.map(function (x) { return fmtTime(x.t) + '  ' + x.m; }).join('\n');
  }
  function renderLog() {
    if (!elLogBody) return;
    elLogBody.innerHTML = logBuf.map(function (x) {
      return '<div class="hps-ln ' + x.c + '">' + esc(hm(x.t)) + ' ' + esc(x.m) + '</div>';
    }).join('');
    elLogBody.scrollTop = elLogBody.scrollHeight;
    elLogN.textContent = logBuf.length ? '(' + logBuf.length + ')' : '';
  }

  /* ---------- Cookie 捕获（含 HttpOnly / 分区） ---------- */
  /* 实测：只用 GM_cookie 的 url 过滤拿不到「浏览器真正会发的全部 Cookie」
     （真实接口请求 14 项，url 过滤只回 8 项）。原因有两处，这里都已处理：
       1) 分区 Cookie（CHIPS）：盒马的 WDK_SECRET / WDK_UA / WDKSESSID / X-XSRF-TOKEN 等
          Domain 虽是父域 .hemaos.com，但带 Partition Key Site = https://hemaos.com，
          而 chrome.cookies（GM_cookie 的底座）不带 partitionKey 时只返回「未分区」的那部分
          —— 故每路探测后面都补一遍带 partitionKey:{}（空对象 = 不限分区）的查询；
       2) 其余按「真实接口地址 / 站点根 / 各级域名」多路探测后取并集，
          自己按 RFC 6265 的 domain-match + path-match 过滤，只留会发给该接口的，
          并按分区过滤（只保留「未分区」或「分区 = 当前顶层站点」的，浏览器也只发这些）。
     注意探测地址要用真实接口路径：站点根的 path 是 '/'，会漏掉 Path 更窄的 Cookie。 */
  function probeUrl() {
    return apiOrigin() + umsPath();
  }
  function hostOf(url) { try { return String(new URL(url).hostname || '').toLowerCase(); } catch (e) { return ''; } }
  function pathOf(url) { try { return new URL(url).pathname || '/'; } catch (e) { return '/'; } }
  function topSite() {                      // 顶层站点（partitionKey.topLevelSite）：scheme + 有效域
    var parts = String(location.hostname || '').toLowerCase().split('.');
    var n = 2;
    if (parts.length > 2 && /^(com|net|org|gov|edu|co)$/.test(parts[parts.length - 2]) &&
      /^(cn|uk|jp|hk|tw|kr|sg|au|nz|br|in)$/.test(parts[parts.length - 1])) n = 3;
    return location.protocol + '//' + parts.slice(-n).join('.');
  }
  function partMatch(c) {                   // 分区 Cookie 只在「顶层站点 = 该分区」时才会被浏览器发出
    var pk = c && c.partitionKey;
    if (!pk || !pk.topLevelSite) return true;
    return String(pk.topLevelSite).toLowerCase().replace(/\/+$/, '') === topSite();
  }
  function domainMatch(cd, host) {          // cookie 域 = host 本身，或 host 的父域
    var d = String(cd || '').replace(/^\./, '').toLowerCase();
    return !!d && (host === d || host.slice(-(d.length + 1)) === '.' + d);
  }
  function pathMatch(cp, reqPath) {         // cookie 路径是请求路径前缀，且落在 '/' 边界上
    var p = cp || '/';
    if (p === reqPath) return true;
    if (reqPath.indexOf(p) !== 0) return false;
    return p.charAt(p.length - 1) === '/' || reqPath.charAt(p.length) === '/';
  }
  function cookieQueries(url) {             // 多路探测：url / 逐级 domain 过滤；再各补一遍带 partitionKey 的
    var host = hostOf(url), qs = [{ url: url }, { url: apiOrigin() + '/' }];
    var parts = host.split('.');
    for (var i = 0; i < parts.length - 1; i++) qs.push({ domain: parts.slice(i).join('.') });
    return qs.concat(qs.map(function (q) {
      var p = { partitionKey: {} };
      for (var k in q) p[k] = q[k];
      return p;
    }));
  }
  // url：要读取哪个地址的 Cookie；cb 收到 (list, probes)，list = [{ name, value, path, domain }]
  function readCookies(url, cb) {
    var out = [], raw = [], probes = [], host = hostOf(url), reqPath = pathOf(url);
    var add = function (name, value, path, domain) {
      if (!name) return;
      var p = path || '/';
      for (var i = 0; i < out.length; i++) if (out[i].name === name && out[i].path === p) return;
      out.push({ name: name, value: value, path: p, domain: domain || '' });
    };
    var finish = function () {
      raw.forEach(function (c) {
        if (!c || !c.name) return;
        if (!partMatch(c) || !domainMatch(c.domain, host) || !pathMatch(c.path, reqPath)) return;
        add(c.name, c.value, c.path, c.domain);
      });
      // 接口域与页面域相同时，再用 document.cookie 补非 HttpOnly 那部分（拿不到 Path/Domain，按 '/' 记）
      if (url.indexOf(location.origin) === 0) {
        try {
          (document.cookie || '').split(/;\s*/).forEach(function (kv) {
            if (!kv) return;
            var i = kv.indexOf('=');
            if (i > 0) add(kv.slice(0, i), kv.slice(i + 1), '/', host);
          });
        } catch (e) { /* ignore */ }
      }
      cb(out, probes);
    };
    if (typeof GM_cookie === 'undefined' || !GM_cookie || !GM_cookie.list) {
      dbg('当前脚本管理器不支持 GM_cookie，只能读到非 HttpOnly Cookie（登录态多半拿不到）', 'warn');
      return finish();
    }
    var qs = cookieQueries(url), qi = 0;
    var step = function () {
      if (qi >= qs.length) return finish();
      var q = qs[qi++];
      try {
        GM_cookie.list(q, function (list, err) {
          if (err) dbg('GM_cookie ' + JSON.stringify(q) + ' 读取失败：' + (err.message || err), 'warn');
          var flat = list || [];
          probes.push(JSON.stringify(q) + '→' + flat.length);
          flat.forEach(function (c) { if (c && c.name) raw.push(c); });
          step();
        });
      } catch (e) {
        dbg('GM_cookie ' + JSON.stringify(q) + ' 调用异常：' + ((e && e.message) || e), 'warn');
        step();
      }
    };
    step();
  }
  // 拼 Cookie 请求头：同名按「path 最长 → 域名最具体」取一份（与浏览器发送顺序一致）
  function cookieStr(list) {
    var best = {};
    list.forEach(function (c) {
      var p = c.path || '/', d = c.domain || '', b = best[c.name];
      if (!b || p.length > (b.path || '/').length ||
        (p.length === (b.path || '/').length && d.length > (b.domain || '').length)) {
        best[c.name] = { name: c.name, value: c.value, path: p, domain: d };
      }
    });
    return Object.keys(best).map(function (k) { return best[k].name + '=' + best[k].value; }).join('; ');
  }
  // quiet：不写调试日志；push：读到后顺带存到后端
  function refreshCookie(quiet, push) {
    var target = probeUrl();
    readCookies(target, function (list, probes) {
      var s = cookieStr(list);
      elCkVal.value = s;
      elCkN.textContent = list.length ? '(' + list.length + ' 项 / ' + s.length + ' 字符)' : '(空)';
      if (!quiet) {
        dbg('捕获 Cookie（' + target + '）：' + list.length + ' 项' +
          (list.length ? '（' + list.map(function (c) { return c.name; }).join(', ') + '）' :
            '　—— 该地址读不到 Cookie，同步可能未登录') +
          (probes && probes.length ? '　［探测：' + probes.join('，') + '］' : ''),
          list.length ? 'ok' : 'warn');
      }
      if (push && s) saveCookie(true);
      // 真实接口地址读不到时，退回站点根再读一次（个别脚本管理器对 url 过滤更严）
      if (!list.length && target !== apiOrigin() + '/') {
        readCookies(apiOrigin() + '/', function (l2) {
          if (!l2.length) return;
          elCkVal.value = cookieStr(l2);
          elCkN.textContent = '(接口路径读不到，显示站点根 ' + l2.length + ' 项)';
          if (!quiet) dbg('站点根 ' + apiOrigin() + '/ 有 ' + l2.length + ' 项 Cookie（仅备查）', 'warn');
        });
      }
    });
  }

  /* 把捕获到的 Cookie 推送到后端（POST /api/ums/config {cookie}）：
     后端规则：与已存的主 / 备用 Cookie 相同 → 跳过；与主不同 → 写入「备用 Cookie」槽
     （不覆盖主 Cookie，主失效时自动回退到它）；主 Cookie 为空时这份作为主 Cookie。
     auto=true 时不弹「没读到」的错误（同步成功后的自动推送用） */
  function saveCookie(auto) {
    function doSave(str) {
      if (!str) {
        if (!auto) tip('还没读到 Cookie，先点「刷新」', 'err');
        return;
      }
      http('POST', api('/api/ums/config'), { cookie: str }).then(function (j) {
        var ok = !!(j && (j.cookieSet || j.cookieBackupSet));
        dbg('Cookie 已推送到服务端（' + str.length + ' 字符' + (ok ? '，服务端已确认' : '') + '）', 'ok');
        tip('Cookie 已推送到服务端' + (ok ? '' : '（服务端未确认）'), ok ? 'ok' : 'err');
      }, function (e) {
        var msg = (e && e.message) || e;
        dbg('Cookie 推送到服务端失败：' + msg, 'err');
        tip('Cookie 推送失败：' + msg, 'err');
      });
    }
    var cur = (elCkVal.value || '').trim();
    if (cur) return doSave(cur);
    // 输入框还是空的（还没刷新过）：先读一次再存
    readCookies(probeUrl(), function (list) {
      var s = cookieStr(list);
      elCkVal.value = s;
      elCkN.textContent = s ? '(' + list.length + ' 项 / ' + s.length + ' 字符)' : '(空)';
      doSave(s);
    });
  }

  /* ---------- 渲染 ---------- */
  // 状态（上次同步结果 + 自动同步倒计时）画在设置面板里，倒计时一行淡一些
  function paintState() {
    var tone = running ? 'run' : (stateCls === 'ok' ? 'ok' : (stateCls === 'err' ? 'err' : ''));
    elDot.style.background = { run: '#2563eb', ok: '#10b981', err: '#ef4444' }[tone] || '#cbd5e1';
    elState.className = 'hps-state' + (tone ? ' ' + tone : '');
    elState.innerHTML = esc(stateText) + '<br><span style="color:var(--hps-muted,#94a3b8)">' + esc(countdownText()) + '</span>';
  }

  function paint() {
    elBase.value = cfg.base;
    elOn.checked = !!cfg.enabled;
    elMin.value = cfg.intervalMin;
    elRange.value = cfg.range;
    elInc.checked = !!cfg.incremental;
    elPath.value = cfg.path;
    elApiOrigin.value = cfg.apiOrigin;
    paintState();
  }

  function setState(text, cls) {
    stateText = text || stateText;
    stateCls = cls || '';
    paint();
  }

  function tip(text, cls) {
    elTip.textContent = text || '';
    elTip.className = 'hps-tip' + (cls ? ' ' + cls : '');
  }

  // 同步成功后显示「打开统计页面」跳转按钮（指向 OPEN_URL）
  function showOpen(on) { elOpen.style.display = on ? 'block' : 'none'; }

  function section(headerEl, bodyEl, arwEl) {
    headerEl.addEventListener('click', function (ev) {
      if (ev.target && ev.target.tagName === 'BUTTON') return;   // 点按钮不折叠
      var hide = bodyEl.style.display !== 'none';
      bodyEl.style.display = hide ? 'none' : 'block';
      arwEl.textContent = hide ? '▸' : '▾';
    });
  }

  /* ---------- 交互 ---------- */
  elBase.addEventListener('change', function () {
    cfg.base = elBase.value.trim();
    saveCfg();
    tip('后端地址已保存', 'ok');
    dbg('后端地址改为 ' + cfg.base);
  });
  elPath.addEventListener('change', function () {
    cfg.path = elPath.value.trim() || UMS_PATH;
    elPath.value = cfg.path;
    saveCfg();
    tip('接口路径已保存', 'ok');
    dbg('接口路径改为 ' + cfg.path);
  });
  elApiOrigin.addEventListener('change', function () {
    cfg.apiOrigin = elApiOrigin.value.trim();
    saveCfg();
    tip('接口域名已保存为 ' + apiOrigin(), 'ok');
    dbg('接口域名改为 ' + apiOrigin() + '（页面域 ' + location.origin + '）');
    refreshCookie(true);
  });
  elOn.addEventListener('change', function () {
    cfg.enabled = elOn.checked;
    saveCfg();
    tip(cfg.enabled ? '自动同步已开启' : '自动同步已关闭', 'ok');
    paint();
  });
  elMin.addEventListener('change', function () {
    var n = Math.round(Number(elMin.value) || CFG_S.intervalMin);
    cfg.intervalMin = Math.min(CFG_S.intervalMaxLimit, Math.max(CFG_S.intervalMinLimit, n));
    saveCfg();
    tip('间隔已设为每 ' + cfg.intervalMin + ' 分钟', 'ok');
    paint();
  });
  elRange.addEventListener('change', function () {
    cfg.range = elRange.value;
    saveCfg();
    tip('日期范围已保存', 'ok');
    paint();
  });
  elInc.addEventListener('change', function () {
    cfg.incremental = elInc.checked;
    saveCfg();
    tip(cfg.incremental ? '增量：遇到已入库即停' : '全量：整段区间重取', 'ok');
  });
  $('#' + EL_S.now).addEventListener('click', function () { tip('', ''); sync(); });
  $('#' + EL_S.test).addEventListener('click', function () { tip('', ''); testApi(); });

  section($('#' + EL_S.dbgHead), $('#' + EL_S.dbgBody), elLogA);
  section($('#' + EL_S.ckHead), $('#' + EL_S.ckBody), elCkA);

  /* 把整块同步 UI 放进条码脚本的「条码设置」面板（保存 / 关闭按钮上方）。
     该面板可能比本脚本晚创建、或不在本窗口创建，所以轮询 US_CFG.sync.mountTries 次；
     实在找不到就退化为独立浮动面板，功能不丢 */
  (function mount() {
    var tries = 0;
    var timer = setInterval(function () {
      var saveBtn = document.getElementById(US_CFG.barcode.el.saveBtn);
      if (saveBtn && saveBtn.parentNode && saveBtn.parentNode.parentNode) {
        var panel = document.getElementById(US_CFG.barcode.el.panel);
        // 同步模块内容较多：把条码设置面板放宽一点、并可纵向滚动，避免挤在一列里换行 / 溢出屏幕
        if (panel) {
          panel.style.width = CFG_S.panelWidth;
          panel.style.maxHeight = 'calc(100vh - 32px)';
          panel.style.overflowY = 'auto';
          panel.style.overflowX = 'hidden';
        }
        cfgBlock.style.marginTop = '10px';   // 与上方条码设置留出间距（卡片自带边框）
        saveBtn.parentNode.parentNode.insertBefore(cfgBlock, saveBtn.parentNode);
        clearInterval(timer);
        return;
      }
      if (++tries >= CFG_S.mountTries) {
        clearInterval(timer);
        mountFloating();
      }
    }, CFG_S.mountIntervalMs);
  })();

  function mountFloating() {
    var host = document.createElement('div');
    host.id = CFG_S.hostId;
    (document.body || document.documentElement).appendChild(host);
    var root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>:host{all:initial;--hps-bg:#fff;--hps-bd:#dbe3ef}:host(.tm-dark){--hps-bg:#1f1f1f;--hps-bd:#303030}' +
      '.w{position:fixed;top:10px;right:10px;z-index:2147483647;' +
      'width:' + CFG_S.floatingWidth + 'px;box-sizing:border-box;background:var(--hps-bg);border:1px solid var(--hps-bd);border-radius:10px;' +
      'box-shadow:0 8px 24px rgba(15,23,42,.18);padding:10px}</style><div class="w"></div>';
    root.querySelector('.w').appendChild(cfgBlock);
  }

  $('#' + EL_S.dbgClear).addEventListener('click', function () { logBuf = []; renderLog(); });
  $('#' + EL_S.dbgCopy).addEventListener('click', function () { copy(logText(), '调试日志'); });
  $('#' + EL_S.ckRefresh).addEventListener('click', function () { refreshCookie(false); });
  $('#' + EL_S.ckSave).addEventListener('click', function () { saveCookie(false); });
  $('#' + EL_S.ckCopy).addEventListener('click', function () {
    if (!elCkVal.value) return tip('还没有读到 Cookie，先点「刷新」', 'err');
    copy(elCkVal.value, 'Cookie');
  });

  function copy(text, what) {
    if (!text) return tip('没有可复制的内容', 'err');
    function fallback() {
      try {
        elCkVal.value = text;
        elCkVal.removeAttribute('readonly');
        elCkVal.select();
        document.execCommand('copy');
        elCkVal.setAttribute('readonly', 'readonly');
        tip(what + '已复制到剪贴板', 'ok');
      } catch (e) { tip('复制失败，请手动选中「' + what + '」里的内容', 'err'); }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { tip(what + '已复制到剪贴板', 'ok'); }, fallback);
    } else { fallback(); }
  }

  // 测试接口：只取第 1 页，把 URL / 状态 / 返回片段写进调试日志
  function testApi() {
    dbg('— 测试接口 —', 'run');
    dbg('页面地址 ' + location.href);
    dbg('接口地址 ' + apiOrigin() + umsPath());
    dbg('User-Agent ' + navigator.userAgent);
    var rg = rangeOf(), num = CFG_S.pageSize;
    http('GET', api('/api/ums/config'))
      .then(function (j) { if (j && j.num) num = j.num; }, function (e) {
        dbg('读取后端配置失败（不影响接口测试）：' + ((e && e.message) || e), 'warn');
      })
      .then(function () { return fetchPage(0, rg.start, rg.end, num); })
      .then(function (j) {
        var list = (j.info && j.info.list) || [];
        dbg('测试成功：totalNum=' + j.info.totalNum + '，本页 ' + list.length + ' 条', 'ok');
        tip('测试成功：本页 ' + list.length + ' 条', 'ok');
      })
      .catch(function (e) {
        dbg('测试失败：' + ((e && e.message) || e), 'err');
        tip('测试失败，看调试日志', 'err');
      });
  }

  GM_registerMenuCommand('立即同步', function () { sync(); });
  GM_registerMenuCommand('测试接口', function () { testApi(); });
  GM_registerMenuCommand('打开 / 关闭设置面板', function () {
    var p = document.getElementById(US_CFG.barcode.el.panel);
    if (p) p.style.display = p.style.display === 'block' ? 'none' : 'block';
    else tip('没找到设置面板，点页面右下角的「条码设置」');
  });

  /* ---------- 自动同步：每 autoCheckMs 检查一次是否到点；每 countdownTickMs 只更新倒计时 ---------- */
  setInterval(function () {
    if (running) return;
    var at = last && last.at ? last.at : 0;
    if (cfg.enabled && (!at || Date.now() - at >= cfg.intervalMin * 60000)) { sync(); return; }
    paintState();
  }, CFG_S.autoCheckMs);

  setInterval(function () { if (!running) paintState(); }, CFG_S.countdownTickMs);

  /* ---------- 首屏 ---------- */
  if (last) { stateText = lastText(); stateCls = last.ok ? 'ok' : 'err'; }
  renderLog();
  paint();
  showOpen(!!(last && last.ok));   // 之前成功同步过：直接显示跳转按钮
  dbg('同步模块已加载：' + location.href + '（脚本 v' +
    (((typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '?')
      .replace(/^v/i, '')) + '）');
  dbg('页面域 ' + location.origin + ' → 接口域 ' + apiOrigin() + umsPath());
  dbg('接口登录态是 HttpOnly Cookie、且未必在页面域上：① 同步请求由浏览器 / 扩展自动带上 Cookie；' +
    '② 下方「捕获的 Cookie」按真实接口地址读取（含 HttpOnly），可复制或保存到服务端给「自动获取」用', '');
  refreshCookie(true);

  /* 供本文件的批次单增强模块复用：读取目标地址的浏览器 Cookie，并推送到服务端
     批次接口报「cookie 失效」时自动调用它，把页面上真实登录态补回后端 */
  window.__HPS_COOKIE_API__ = {
    captureAndSave: function (url, done) {
      function finish(ok, msg) {
        try { if (done) done(ok, msg); } catch (e) { /* 忽略回调异常 */ }
      }
      readCookies(url, function (list) {
        var s = cookieStr(list);
        if (!s) return finish(false, '未读取到 Cookie');
        http('POST', api('/api/ums/config'), { cookie: s }).then(function (j) {
          var ok = !!(j && (j.cookieSet || j.cookieBackupSet));
          dbg('Cookie 已自动推送到服务端（' + s.length + ' 字符' + (ok ? '，服务端已确认' : '') + '）', ok ? 'ok' : 'warn');
          finish(ok, ok ? '' : '服务端未确认');
        }, function (e) {
          var msg = (e && e.message) || String(e);
          dbg('Cookie 自动推送失败：' + msg, 'err');
          finish(false, msg);
        });
      });
    }
  };
})();


/* =====================================================================================
   批次单增强（原 production-workbench-batch-enhance.user.js，整段追加，独立 IIFE）
   - 仅在能检测到「批次单状态监控」卡片的页面生效，其余页面自动空转；
   - 支持工作台在 iframe 中打开（本文件中不设 @noframes）；
   - 功能：历史批次（后端定时拉取时归档「刚消失」的批次，保留 3 天，后端分页展示）/
     拣货人员筛选 / 对应滑道精确筛选 / 原生时间列与后端快照一致（不做每秒跳动）；
   - 历史批次分页：后端分页（每页 20 / 50 / 100 条可选，默认 100；筛选条件随请求下发），显示总数与页码；
   - 历史批次分页标签克隆自「已取消」，与原生分页的间距 / 分隔线 / 字号保持一致；
   - 时间列只按后端返回的快照改写一次，不改变页面原有字体（继承单元格字体）；
   - 筛选输入框（拣货人员 / 对应滑道）对齐原生「请输入整数」输入框样式（Fusion next-input），
     悬停、聚焦只高亮当前输入框，深色主题下自动重新同步；
   - 「历史批次」开关：控制历史批次分页是否注入及是否请求历史接口；
   - 设置入手：本页有宿主设置面板时并入面板，否则右下角「批次设置」浮动入口（跨 iframe 生效，持久化在 GM 存储）；
   - 深色模式：自动识别页面主题（data-theme / dark class / 背景亮度），筛选、历史表格、分页条、明细弹窗、
     时间列、浮动设置面板跟随；宿主条形码面板（含同步卡）已整体适配深色；
   - 授权状态不再显示右下角徽标（原 #hep-chip 已移除）；
   - 依赖后端 https://api.yjmc.xyz/api（设备授权，GM_xmlhttpRequest 已授权）。
   - 如同时安装了旧的独立批次脚本，请卸载其中一个，避免重复注入。
   ===================================================================================== */
(function () {
    'use strict';

    // ====== 配置 ======
    // 后端入口：IP 直连（默认）与域名，可在设置面板「接口地址」一键切换；
    // 也可用「设置后端地址」菜单命令填任意 /api 地址。
    const API_PRESETS = [
        { id: 'ip', label: 'IP', base: 'http://8.137.63.172:40042/api' },
        { id: 'domain', label: '域名', base: 'https://api.yjmc.xyz/api' }
    ];
    const LEGACY_API_BASE = 'https://api.yjmc.xyz/api'; // 旧版默认值，仅用于一次性迁移到 IP
    const DEFAULT_API_BASE = API_PRESETS[0].base;      // 默认：IP

    function normBase(v) {
        return String(v == null ? '' : v).trim().replace(/\/+$/, '');
    }
    function presetIdOf(base) {
        const b = normBase(base);
        for (let i = 0; i < API_PRESETS.length; i++) {
            if (normBase(API_PRESETS[i].base) === b) return API_PRESETS[i].id;
        }
        return '';
    }
    // 默认入口改为 IP：只有「没存过」或「存的还是旧默认域名」时才迁移一次，
    // 之后用户手动选过的地址不会被覆盖。
    (function migrateApiBaseToIp() {
        const DONE_KEY = 'hep_api_base_ip_default';
        if (GM_getValue(DONE_KEY, false) === true) return;
        const saved = normBase(GM_getValue('hep_api_base', ''));
        if (!saved || saved === normBase(LEGACY_API_BASE)) GM_setValue('hep_api_base', DEFAULT_API_BASE);
        GM_setValue(DONE_KEY, true);
    })();
    const HISTORY_PAGE_SIZE = 100; // 历史批次每页条数（后端归档拣货完成 / 已取消及刚消失的批次，服务端分页）
    const HISTORY_TAB_COLOR = 'rgb(123,131,148)'; // 历史批次标签文字色（与原生分页一致）
    const HISTORY_TAB_ACTIVE_COLOR = 'rgb(78,126,245)'; // 选中「历史批次」时的文字色
    // 统计：前场/后场 × 待组包/组包中/待拣货/待拣未下/拣货中
    // optional 项（待拣未下）只在对应场次有数据时显示
    const STAT_STATUSES = [
        { code: 'waitingGrouped', label: '待组包' },
        { code: 'grouping', label: '组包中' },
        { code: 'toPick', label: '待拣货' },
        { code: 'toPickUnPush', label: '待拣未下', optional: true },
        { code: 'picking', label: '拣货中' }
    ];
    const HISTORY_REFRESH_MS = 60000;
    const STATUS_POLL_MS = 5000;
    // 拣货超时告警：批次下任一拣货单的拣货时长超过阈值即命中（时长只在批次明细接口里）
    // 阈值可在设置面板「告警阈值」里选（5 / 8 / 10 / 15 分钟），默认 8 分钟
    const ALERT_MIN_PRESETS = [5, 8, 10, 15];
    const ALERT_MIN_DEFAULT = 8;
    const DETAIL_MAX_CONCURRENT = 3;   // 明细预热并发上限，避免打爆 /batch/orders
    const DETAIL_TTL_MS = 30000;       // 明细缓存有效期

    // 当前阈值（秒）
    function alertSec() {
        const m = Number(state.options && state.options.alertMin) || ALERT_MIN_DEFAULT;
        return Math.max(1, m) * 60;
    }

    // 设置面板里的功能开关（数组顺序即展示顺序；key 同时作为 setOptions 的补丁字段名）
    const OPTION_ROWS = [
        { key: 'history', id: 'hep-opt-history', gm: 'hep_history_enabled', label: '历史批次' },
        { key: 'live', id: 'hep-opt-live', gm: 'hep_live_tick', label: '秒级走时',
          tip: '剩余时间每秒倒计时、作业 / 打包时长每秒正计时；只改数字，不动进度条' },
        { key: 'stats', id: 'hep-opt-stats', gm: 'hep_stats_enabled', label: '拣货统计条',
          tip: '在状态分页右侧显示各拣货分区的待拣 / 拣货中单数，点击气泡可手动刷新' },
        { key: 'efficiency', id: 'hep-opt-efficiency', gm: 'hep_eff_enabled', label: '拣货效率',
          tip: '在统计条右侧显示前场/后场拣货效率（行/时）与数据时间；关闭后不再请求效率接口' },
        { key: 'effDelta', id: 'hep-opt-eff-delta', gm: 'hep_eff_delta_enabled', label: '效率涨跌箭头',
          tip: '效率数字右侧显示与上次获取值的对比：绿▲上升 / 红▼下降' },
        { key: 'effFetch', id: 'hep-opt-eff-fetch', gm: 'hep_eff_fetch_enabled', label: '双击效率取数',
          tip: '双击效率项触发「拣货效率系统」立即取数（POST /api/ums/fetch）；单击仍然只刷新' },
        { key: 'codeBarcode', id: 'hep-opt-code-barcode', gm: 'hep_code_barcode_enabled', label: '容器号条码',
          tip: '点击容器号（实时 / 历史 / 批次明细里）生成 CODE-128 条码；关闭后容器号恢复成普通文字' },
        { key: 'filters', id: 'hep-opt-filters', gm: 'hep_filters_enabled', label: '人员/滑道筛选',
          tip: '在原生筛选区追加拣货员 / 打包人 / 批次单号 / 对应滑道的本地筛选框' },
        { key: 'container', id: 'hep-opt-container', gm: 'hep_container_enabled', label: '明细显示容器号',
          tip: '在批次明细里，把每个拣货单对应的拣货容器号显示在「拣货」下方' },
        { key: 'theme', id: 'hep-opt-theme', gm: 'hep_theme_enabled', label: '深色主题跟随',
          tip: '跟随工作台深色 / 浅色主题调整本插件配色；关闭后固定浅色' },
        { key: 'alert', id: 'hep-opt-alert', gm: 'hep_alert_enabled', label: '超时告警',
          tip: '拣货批次内任一拣货单时长 > 8 分钟时，在统计条右侧显示红色「需要注意」气泡；点击跳到「待拣货与拣货中」分页并只看超时批次，再点取消（回到原分页与滚动位置）' }
    ];
    function optionHtml() {
        return OPTION_ROWS.map(function (o) {
            return '<label class="hep-set-opt"' + (o.tip ? ' title="' + o.tip + '"' : '') + '>' +
                '<span class="hep-set-label">' + o.label + '</span>' +
                '<span class="hep-switch"><input type="checkbox" id="' + o.id + '"><i></i></span>' +
                '</label>';
        }).join('');
    }
    function readOption(key) {
        for (let i = 0; i < OPTION_ROWS.length; i++) {
            if (OPTION_ROWS[i].key === key) return GM_getValue(OPTION_ROWS[i].gm, true) !== false;
        }
        return true;
    }



    // ==================== 设置面板（批次单增强） ====================
    // 设置项定义在文件顶部：OPTION_ROWS（6 个开关）+ API_PRESETS（IP / 域名）。
    // 这里集中「卡片构建 → 状态渲染 → 挂载到宿主面板 → 右下角浮动入口」全链路，
    // 以及「设置后端地址 / 重新申请本机授权」两个菜单入口，改设置只动这一段。
    // ====== 设置面板（并入底座脚本的「条形码设置」） ======
    let hepSettings = null;

    function buildSettings() {
        const box = document.createElement('div');
        box.id = 'hep-settings';
        box.className = 'hep-set';
        box.innerHTML =
            '<div class="hep-set-head">' +
            '<span class="hep-set-title">批次单增强</span>' +
            '<span class="hep-set-badge" id="hep-auth-text">—</span>' +
            '</div>' +
            '<div class="hep-set-opts">' +
            optionHtml() +
            '<span class="hep-set-opt" title="拣货时长超过该阈值的拣货单计入「需要注意」气泡">' +
            '<span class="hep-set-label">告警阈值</span>' +
            '<span class="hep-seg" id="hep-opt-alertmin">' +
            ALERT_MIN_PRESETS.map(function (m) {
                return '<button type="button" data-hep-min="' + m + '">' + m + '</button>';
            }).join('') +
            '</span>' +
            '</span>' +
            '<span class="hep-set-opt" title="后端接口地址：IP 直连（默认）或域名，点一下即时切换">' +
            '<span class="hep-set-label">接口地址</span>' +
            '<span class="hep-seg" id="hep-opt-api">' +
            '<button type="button" data-hep-base="ip">IP</button>' +
            '<button type="button" data-hep-base="domain">域名</button>' +
            '</span>' +
            '</span>' +
            '</div>' +
            '<div class="hep-set-note" id="hep-api-current"></div>' +
            '<div class="hep-set-info">' +
            '<span class="hep-set-k">识别码</span>' +
            '<span class="hep-set-code" id="hep-device-code">—</span>' +
            '</div>' +
            '<div class="hep-set-actions">' +
            '<button type="button" id="hep-device-reset" class="hep-set-reset">重新申请授权</button>' +
            '</div>' +
            '<div id="hep-set-note" class="hep-set-note"></div>' +
            '<div class="hep-set-note hep-set-foot">历史批次默认只显示当天；往期在批次页按日期调取（保留 3 天）</div>';

        box.querySelector('#hep-device-reset').addEventListener('click', function () {
            const api = findActiveApi();
            if (api && api.status().started) {
                api.reset();
            } else {
                GM_setValue('hep_device_id', '');
                state.deviceId = '';
                state.code = '';
                state.authorized = false;
            }
            paintSettings();
        });

        // 功能开关：按 OPTION_ROWS 统一绑定（历史批次 / 秒级走时 / 拣货统计条 / 人员滑道筛选 / 批次明细 / 明细容器号 / 深色主题 / 超时告警）
        const optBoxes = {};
        OPTION_ROWS.forEach(function (o) { optBoxes[o.key] = box.querySelector('#' + o.id); });
        function applyOptions() {
            const patch = {};
            OPTION_ROWS.forEach(function (o) {
                patch[o.key] = !!(optBoxes[o.key] && optBoxes[o.key].checked);
            });
            const api = findActiveApi();
            // 只要存在批次模块就交给它保存（不限「已启动」，否则开关只改了界面、没落盘）
            if (api && api.setOptions) {
                api.setOptions(patch);
            } else {
                OPTION_ROWS.forEach(function (o) {
                    state.options[o.key] = patch[o.key];
                    GM_setValue(o.gm, patch[o.key]);
                    if (o.key === 'history') {
                        if (patch.history) {
                            state.historyAutoOff = false;
                            GM_setValue('hep_history_auto_off', false);
                        } else if (state.historyMode) {
                            setHistoryMode(false);
                        }
                    }
                    if (o.key === 'live' && !patch.live) restoreNativeCells(cardRoot());
                });
            }
            paintSettings();
        }
        OPTION_ROWS.forEach(function (o) {
            if (optBoxes[o.key]) optBoxes[o.key].addEventListener('change', applyOptions);
        });

        // 接口地址：IP（默认）/ 域名 一键切换；立刻落盘并让批次模块重新申请识别码
        const segBox = box.querySelector('#hep-opt-api');
        if (segBox) {
            Array.prototype.slice.call(segBox.querySelectorAll('button')).forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    if (e && e.preventDefault) e.preventDefault();
                    const id = btn.getAttribute('data-hep-base');
                    const preset = API_PRESETS.filter(function (p) { return p.id === id; })[0];
                    if (!preset) return;
                    const api = findActiveApi();
                    if (api && api.setBase) {
                        api.setBase(preset.base);
                    } else {
                        state.apiBase = normBase(preset.base);
                        GM_setValue('hep_api_base', state.apiBase);
                    }
                    paintSettings();
                });
            });
        }
        // 告警阈值：5 / 8 / 10 / 15 分钟，点一下即时生效（明细缓存不变，只重算命中）
        const minBox = box.querySelector('#hep-opt-alertmin');
        if (minBox) {
            Array.prototype.slice.call(minBox.querySelectorAll('button')).forEach(function (btn) {
                btn.addEventListener('click', function (e) {
                    if (e && e.preventDefault) e.preventDefault();
                    const m = Number(btn.getAttribute('data-hep-min')) || ALERT_MIN_DEFAULT;
                    const api = findActiveApi();
                    if (api && api.setAlertMin) {
                        api.setAlertMin(m);
                    } else {
                        state.options.alertMin = m;
                        GM_setValue('hep_alert_min', m);
                        const r = cardRoot();
                        if (r) renderStatBar(r);
                    }
                    paintSettings();
                });
            });
        }
        return box;
    }

    function paintSettings() {
        if (!hepSettings || !hepSettings.parentNode) return;
        // 顶层壳页面与工作台 iframe 会各跑一份脚本：只允许「挂载设置卡的实例」刷新，
        // 否则两个实例会交替写入提示语，出现「修改将在打开后生效」与清空说明来回闪烁。
        // 原挂载者失联（如 iframe 刷新）超过 8 秒后由仍在运行的实例接管。
        const owner = hepSettings.getAttribute('data-hep-owner');
        if (owner && owner !== INSTANCE_ID) {
            const ownerAt = Number(hepSettings.getAttribute('data-hep-owner-at')) || 0;
            if (Date.now() - ownerAt < 8000) return;
        }
        hepSettings.setAttribute('data-hep-owner', INSTANCE_ID);
        hepSettings.setAttribute('data-hep-owner-at', String(Date.now()));
        ensureCssInRoot(hepSettings);
        // 深色：优先看本实例判定的主题；其次看卡片所在树 / 祖先的 tm-dark、hep-dark（浮层 ShadowRoot、跨文档挂载时祖先类不通用）
        let cardDark = state.options.theme !== false && !!state.dark;
        if (!cardDark && state.options.theme !== false) {
            try {
                const rt = hepSettings.getRootNode();
                const hostEl = rt && rt.host;
                if (hostEl && hostEl.classList &&
                    (hostEl.classList.contains('tm-dark') || hostEl.classList.contains('hep-dark'))) cardDark = true;
            } catch (e) { /* 忽略 */ }
            if (!cardDark) {
                for (let up = hepSettings.parentElement; up && up !== document.body; up = up.parentElement) {
                    if (up.classList && (up.classList.contains('tm-dark') || up.classList.contains('hep-dark'))) { cardDark = true; break; }
                }
            }
        }
        if (!cardDark && state.options.theme !== false) {
            try { if (isDarkTheme(hepSettings)) cardDark = true; } catch (e) { /* 忽略 */ }
        }
        if (!cardDark && hepLooksDark(hepSettings)) cardDark = true;
        if (hepSettings.classList.contains('hep-dark') !== cardDark) {
            hepSettings.classList.toggle('hep-dark', cardDark);
        }
        try {
            const wrap = hepSettings.closest ? hepSettings.closest('.hep-set-float') : null;
            if (wrap && wrap.classList.contains('hep-dark') !== cardDark) wrap.classList.toggle('hep-dark', cardDark);
        } catch (e) { /* 忽略 */ }
        const api = findActiveApi();
        const st = api ? api.status() : { started: false, code: state.code, authorized: state.authorized, apiBase: state.apiBase };
        const auth = hepSettings.querySelector('#hep-auth-text');
        if (auth) {
            auth.textContent = st.authorized ? '已授权' : '未授权';
            const darkNow = hepSettings.classList.contains('hep-dark');
            auth.style.color = st.authorized
                ? (darkNow ? '#95de64' : '#047857')
                : (darkNow ? '#f0c75e' : '#b45309');
            auth.style.background = st.authorized
                ? (darkNow ? '#162312' : '#ecfdf5')
                : (darkNow ? '#2b2111' : '#fffbeb');
        }
        const codeEl = hepSettings.querySelector('#hep-device-code');
        if (codeEl) codeEl.textContent = st.code || '—';
        const note = hepSettings.querySelector('#hep-set-note');
        if (note) {
            const histOff = st.historyAutoOff !== undefined
                ? st.historyAutoOff
                : (GM_getValue('hep_history_auto_off', false) === true);
            const statOff = st.statsAutoOff !== undefined
                ? st.statsAutoOff
                : (GM_getValue('hep_stats_auto_off', false) === true);
            const names = [];
            if (histOff) names.push('历史批次');
            if (statOff) names.push('拣货统计条');
            if (names.length) {
                note.textContent = '登录态失效，' + names.join(' / ') + ' 已自动关闭，需手动勾选恢复';
            } else {
                note.textContent = st.started ? '' : '未打开批次单页面时，修改将在打开后生效';
            }
        }
        // 开关状态以 GM 存储为准：跨框架共享，避免其他框架的旧状态把勾选状态刷回去
        OPTION_ROWS.forEach(function (o) {
            const el = hepSettings.querySelector('#' + o.id);
            if (el) el.checked = GM_getValue(o.gm, true) !== false;
        });
        // 接口地址：高亮当前生效项，并在下方显示完整地址（跨框架时以 GM 存储为准）
        const curBase = normBase(st.apiBase || GM_getValue('hep_api_base', DEFAULT_API_BASE) || state.apiBase);
        const segBox = hepSettings.querySelector('#hep-opt-api');
        if (segBox) {
            const cur = presetIdOf(curBase);
            Array.prototype.slice.call(segBox.querySelectorAll('button')).forEach(function (btn) {
                btn.classList.toggle('active', btn.getAttribute('data-hep-base') === cur);
            });
        }
        const curEl = hepSettings.querySelector('#hep-api-current');
        if (curEl) curEl.textContent = '接口：' + (curBase || '—');
        // 告警阈值：高亮当前档位
        const curMin = Number(st.alertMin) || Number(GM_getValue('hep_alert_min', ALERT_MIN_DEFAULT)) || ALERT_MIN_DEFAULT;
        const minBox = hepSettings.querySelector('#hep-opt-alertmin');
        if (minBox) {
            Array.prototype.slice.call(minBox.querySelectorAll('button')).forEach(function (btn) {
                btn.classList.toggle('active', Number(btn.getAttribute('data-hep-min')) === curMin);
            });
        }
    }

    // 同源文档集合（顶层壳页面 + 各层 iframe），用于把设置卡并入宿主的「条码设置」面板
    function sameOriginDocs() {
        const docs = [];
        function add(win, depth) {
            if (!win || depth > 3) return;
            let doc = null;
            try { doc = win.document; } catch (e) { return; }
            if (!doc || docs.indexOf(doc) >= 0) return;
            docs.push(doc);
            let frames = null;
            try { frames = win.frames; } catch (e) { return; }
            for (let i = 0; frames && i < frames.length; i++) add(frames[i], depth + 1);
        }
        let topWin = window;
        try { topWin = window.top || window; } catch (e) { topWin = window; }
        add(topWin, 0);
        if (docs.indexOf(document) < 0) docs.push(document);
        return docs;
    }

    function findHostPanel() {
        const docs = sameOriginDocs();
        for (let i = 0; i < docs.length; i++) {
            try {
                const panel = docs[i].getElementById('tm-config-panel');
                const saveBtn = docs[i].getElementById('saveConfigBtn');
                if (panel && saveBtn) return { doc: docs[i], panel: panel, saveBtn: saveBtn };
            } catch (e) { /* 跨域忽略 */ }
        }
        return null;
    }

    function mountSettings() {
        const host = findHostPanel();
        if (!host) return false;
        const row = host.saveBtn.parentNode;
        const body = row && row.parentNode;
        if (!body) return false;
        if (hepSettings && hepSettings.parentNode === body) return true;
        // 另有实例已挂过设置卡：直接复用，避免出现两张「批次增强」
        const existed = body.querySelector('.hep-set');
        if (existed) {
            hepSettings = existed;
            paintSettings();
            return true;
        }
        if (!hepSettings) hepSettings = buildSettings();
        injectCss(host.doc); // 跨文档挂载时宿主文档也需要一份样式
        body.insertBefore(hepSettings, row);
        ensureCssInRoot(hepSettings);   // 浮层/跨文档时补样式（深色规则也靠它）
        hepSettings.setAttribute('data-hep-owner', INSTANCE_ID); // 挂载者负责刷新设置卡
        hepSettings.setAttribute('data-hep-owner-at', String(Date.now()));
        // 多个框架的实例可能同时挂载：只保留一张设置卡
        const cards = body.querySelectorAll('.hep-set');
        if (cards.length > 1) {
            for (let i = 1; i < cards.length; i++) {
                if (cards[i] !== hepSettings && cards[i].parentNode) {
                    cards[i].parentNode.removeChild(cards[i]);
                }
            }
            if (hepSettings !== cards[0] && cards[0].parentNode) {
                if (hepSettings.parentNode) hepSettings.parentNode.removeChild(hepSettings);
                hepSettings = cards[0];
            }
        }
        // 已并入宿主面板：移除浮动设置入口与浮层
        const floatBox = document.getElementById('hep-settings-float');
        if (floatBox && floatBox.parentNode) floatBox.parentNode.removeChild(floatBox);
        const floatBtn = document.getElementById('hep-settings-btn');
        if (floatBtn && floatBtn.parentNode) floatBtn.parentNode.removeChild(floatBtn);
        paintSettings();
        return true;
    }

    // 本页（及同源框架）没有宿主设置面板时，右下角提供「批次设置」浮动入口
    function toggleFloatingSettings() {
        let box = document.getElementById('hep-settings-float');
        if (!box) {
            box = document.createElement('div');
            box.id = 'hep-settings-float';
            box.className = 'hep-set-float';
            if (!hepSettings) hepSettings = buildSettings();
            box.appendChild(hepSettings);
            document.body.appendChild(box);
            paintSettings();
        }
        box.style.display = box.style.display === 'block' ? 'none' : 'block';
    }

    function ensureSettingsButton() {
        if (!state.started) return;
        const existing = document.getElementById('hep-settings-btn');
        const floatBox = document.getElementById('hep-settings-float');
        if (findHostPanel()) {
            // 宿主「条码设置」面板存在（可能在其他同源框架里）：设置卡并入面板，不再显示第二个按钮
            if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
            if (floatBox && floatBox.parentNode) floatBox.parentNode.removeChild(floatBox);
            return;
        }
        if (existing) return;
        const btn = document.createElement('button');
        btn.id = 'hep-settings-btn';
        btn.type = 'button';
        btn.className = 'hep-set-btn';
        btn.textContent = '批次设置';
        btn.addEventListener('click', toggleFloatingSettings);
        document.body.appendChild(btn);
    }

    GM_registerMenuCommand('设置后端地址', function () {
        const v = prompt('批次增强后端地址（/api 前缀，也可在设置面板中修改）', state.apiBase);
        if (v && v.trim()) {
            const next = v.trim().replace(/\/+$/, '');
            const api = findActiveApi();
            if (api) api.setBase(next);
            else {
                state.apiBase = next;
                GM_setValue('hep_api_base', next);
            }
            alert('已保存：' + next + '（刷新页面生效）');
        }
    });

    GM_registerMenuCommand('重新申请本机授权', function () {
        resetDevice(false);
    });

    // 状态文案与圆点颜色（与上游 / 本系统 light 主题一致）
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

    const state = {
        apiBase: String(GM_getValue('hep_api_base', DEFAULT_API_BASE) || DEFAULT_API_BASE).replace(/\/+$/, ''),
        deviceId: '',
        code: '',
        authorized: false,
        picker: '',
        packer: '',
        orderNo: '',
        tunnel: '',
    container: '',   // 容器筛选：匹配「对应拣货容器」列，比较时自动补 X 前缀
    merge: '',       // 历史批次合流情况筛选：'' 全部 / back 纯后场 / hang 合流 / front 纯前场
        historyDay: cnDayKey(0),   // 历史批次查看的归档日期（默认今天，可切换到昨天/前天）
        historyDayAuto: true,      // 是否跟随「今天」：手动点「昨天」后置 false，过 0 点后自动切回今天
        skuItem: '',     // 商品编码筛选（查 UMS 拣货单接口，得到命中的批次号集合）
        nativeDetailNo: '',   // 最近点击行对应的批次号（原生详情弹窗里补容器号用）
        skuSet: null,    // { 批次号: 1 }，null = 未启用
        skuCount: 0,
        skuWaves: [],    // 命中批次的波次号（其他分页若只显示波次号，也能命中）
        skuName: '',     // 用名称查询时解析到的商品名
        skuSuggestTimer: null,
        skuSuggestItems: [],
        skuSuggestFor: '',
        skuAt: 0,        // 最近一次查询成功的时间
        skuTick: null,   // 查询中计时器
        skuShowResult: false,   // 按钮上是否还在显示结果（5 秒后自动重置）
        skuResetTimer: null,
        skuCandidates: 0,
        skuLoading: false,
        skuError: '',
        historyMode: false,
        history: [],
        historyAt: 0,
        historyPage: 1,
        historyPageSize: HISTORY_PAGE_SIZE,
        historyTotal: 0,
        bfMissing: 0,     // 历史批次里还缺打包人的条数（显示在页签括号后）
        historyPages: 1,
        loadingHistory: false,
        orders: [],
        orderMap: {},
        ordersAt: 0,
        loadingOrders: false,
        // 拣货状态监控统计（上游各拣货分区 × 状态单数，见 /batch/pick-status）
        pickStats: null,
        pickStatsAt: 0,
        taskStat: null,        // 非生产看板任务统计（补货 / 预留 / 后场补后场）
        taskStatAt: 0,
        loadingTaskStat: false,
        lastTaskClickAt: 0,
        eff: null,        // 拣货效率（拣货效率系统 /api/latest 汇总）
        effAt: 0,
        loadingPickStats: false,
        started: false,
        dark: false,
        options: (function () {
            const o = {};
            OPTION_ROWS.forEach(function (r) { o[r.key] = readOption(r.key); });
            // 超时告警阈值（分钟）：设置面板「告警阈值」可选 5 / 8 / 10 / 15
            o.alertMin = Number(GM_getValue('hep_alert_min', ALERT_MIN_DEFAULT)) || ALERT_MIN_DEFAULT;
            return o;
        })(),
        // 登录态失效后自动关闭历史批次：需用户手动开启才会恢复
        historyAutoOff: GM_getValue('hep_history_auto_off', false) === true,
        // 登录态失效后自动关闭拣货统计条：需用户手动开启才会恢复
        statsAutoOff: GM_getValue('hep_stats_auto_off', false) === true,
        detailNo: '',
        detailStatus: '',
        detailItem: null,   // 打开明细时对应的批次条目（含 containers）
        details: {},
        pickOverQueue: [],     // 待预热明细的批次号（拣货中批次）
        pickOverActive: {},    // 正在拉取明细的批次号，避免重复请求
        pickOverFilter: false, // 「需要注意」筛选开关：开启后列表只保留超时批次
        pickOverPrevTab: '',   // 点开筛选前所在的分页（关闭时切回去；'history' 表示历史批次视图）
    pickOverPrevScroll: null, // 点开筛选前的滚动位置（关闭时一并还原）
        pollTimer: null,
        syncTimer: null,
        gapsKey: '',       // 间距校正的收敛签名（视口/控件数/主题），未变则跳过布局读取
        btnStyleKey: '',   // 「清空筛选」按钮模板样式签名，未变则不重算
        inputStyleKey: '', // 筛选输入框样式预判键（视口/主题/控件数）
        barAlignKey: '',   // 统计条垂直对齐签名（内容/视口/主题/分页）
        lastError: ''
    };

    // 当前脚本实例标识：多个框架各跑一份时，设置卡只由「挂载它的实例」刷新
    const INSTANCE_ID = randHex(8);

    // ====== 工具 ======
    function esc(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function txt(el) {
        return (el && el.textContent || '').trim();
    }

    function pad2(n) {
        return (n < 10 ? '0' : '') + n;
    }

    // 1416'58"（分钟位补零，与上游原生展示一致：02'45" / 09'14" / 75'29"）
    function formatOptTime(sec) {
        if (sec == null || isNaN(sec)) return '--';
        const total = Math.max(0, Math.round(Number(sec)));
        return pad2(Math.floor(total / 60)) + "'" + pad2(total % 60) + '"';
    }

    // 剩余时间（可为负：负值表示已超时，带 - 前缀）
    function formatRemain(sec) {
        if (sec == null || isNaN(sec)) return '--';
        const total = Math.round(Math.abs(Number(sec)));
        const text = pad2(Math.floor(total / 60)) + "'" + pad2(total % 60) + '"';
        return Number(sec) < 0 ? '-' + text : text;
    }

    // 仅改文本节点，避免触发 childList 观察（不打断原生渲染）
    // 注意：站点用 React 15，动态文本会渲染成 <!-- react-text -->文本<!-- /react-text -->。
    // 直接写 textContent 会把注释标记一起删掉，站点下次渲染时会在 replaceDelimitedText 里抛错
    // （Cannot read properties of null (reading 'firstChild')），因此这里只改已有文本节点。
    function setText(node, text) {
        if (!node) return;
        const kids = node.childNodes;
        let firstText = null;
        for (let i = 0; i < kids.length; i++) {
            if (kids[i].nodeType !== 3) continue;
            if (!firstText) {
                firstText = kids[i];
                if (firstText.nodeValue !== text) firstText.nodeValue = text;
            } else if (kids[i].nodeValue) {
                kids[i].nodeValue = '';
            }
        }
        if (firstText) return;
        // 没有文本节点（React 注释标记之间为空）：插到第一个注释标记之后，保持标记成对
        for (let i = 0; i < kids.length; i++) {
            if (kids[i].nodeType === 8) {
                node.insertBefore(document.createTextNode(text), kids[i].nextSibling);
                return;
            }
        }
        // 有元素子节点（如进度条）时不动，避免整段重建原生结构
        if (node.children && node.children.length) return;
        node.textContent = text;
    }

    // 11-06 19:35:20
    function formatDateTime(ts) {
        if (!ts) return '--';
        const d = new Date(Number(ts));
        return (d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
            pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function formatTime(ts) {
        if (!ts) return '--';
        const d = new Date(Number(ts));
        return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function randHex(len) {
        let s = '';
        while (s.length < len) s += Math.random().toString(16).slice(2);
        return s.slice(0, len);
    }

    function statusColor(code) {
        return STATUS_COLOR[code] || '#8c8c8c';
    }

    function statusTextOf(it) {
        return it.statusText || STATUS_TEXT[it.status] || it.status || '--';
    }

    // 合流情况：优先上游 mergeType（back / front / hang），缺失时按分区名推断
    function mergeInfo(it) {
        const type = String((it && it.mergeType) || '');
        if (type === 'back') return { label: '纯后场', cls: 'back' };
        if (type === 'front') return { label: '纯前场', cls: 'front' };
        if (type === 'hang') return { label: '合流', cls: 'hang' };
        const names = (it.containers || []).map(function (c) { return c.partitionName || ''; }).join(' ');
        if (!names) return { label: '--', cls: '' };
        const hasFront = names.indexOf('前场') >= 0;
        const hasBack = names.indexOf('后场') >= 0;
        if (hasFront && hasBack) return { label: '合流', cls: 'hang' };
        if (hasFront) return { label: '纯前场', cls: 'front' };
        if (hasBack) return { label: '纯后场', cls: 'back' };
        return { label: '--', cls: '' };
    }

    // 任务组编号（20005ZB261105000021 → 组021）
    function groupTag(no) {
        const m = /(\d{3})$/.exec(String(no || ''));
        return m ? '组' + m[1] : '';
    }

    // ====== 后端接口（GM_xmlhttpRequest 绕过 CORS） ======
    // 效率接口跟随「接口地址」切换：IP 预设（或自定义 IP/局域网地址）→ IP 上的效率服务
    function effSrcOf() {
        const base = normBase(state.apiBase || '');
        const id = presetIdOf(base);
        if (id === 'ip') return 'ip';
        if (id === 'domain') return 'domain';
        // 自定义地址：主机是 IPv4 / localhost / 内网段 → 认为走 IP
        const m = /^https?:\/\/([^\/:]+)/i.exec(base);
        const host = m ? m[1] : '';
        if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host) || /^localhost$/i.test(host)) return 'ip';
        return 'domain';
    }

    function apiRequest(method, path, body) {
        return new Promise(function (resolve, reject) {
            const headers = { 'X-Device-Id': state.deviceId };
            if (body) headers['Content-Type'] = 'application/json';
            GM_xmlhttpRequest({
                method: method,
                url: state.apiBase + path,
                headers: headers,
                data: body ? JSON.stringify(body) : undefined,
                timeout: 15000,
                onload: function (r) {
                    let data = null;
                    try { data = JSON.parse(r.responseText); } catch (e) { /* 非 JSON */ }
                    if ((r.status === 401 || r.status === 403) && data) {
                        if (data.code === 'device-unauthorized' || data.code === 'device-required') {
                            state.authorized = false;
                            paintChip();
                            startStatusPolling();
                        }
                    }
                    resolve(data || { success: false, message: '接口返回异常（HTTP ' + r.status + '）' });
                },
                onerror: function () { reject(new Error('网络错误')); },
                ontimeout: function () { reject(new Error('请求超时')); }
            });
        });
    }

    function ensureDevice() {
        state.deviceId = String(GM_getValue('hep_device_id', '') || '');
        if (!state.deviceId) {
            state.deviceId = 'dev-' + randHex(32);
            GM_setValue('hep_device_id', state.deviceId);
        }
        apiRequest('POST', '/device-auth/claim', { deviceId: state.deviceId })
            .then(function (d) {
                if (!d || !d.success) throw new Error((d && d.message) || '获取本机识别码失败');
                state.code = String(d.code || '');
                state.authorized = d.authorized === true;
                paintChip();
                if (state.authorized) {
                    loadHistory();
                    loadOrders();
                    loadPickStats();
                    loadTaskStat();
                    loadEfficiency();
                } else {
                    startStatusPolling();
                }
            })
            .catch(function (err) {
                state.lastError = err.message || '';
                paintChip(state.lastError);
                startStatusPolling();
            });
    }

    function startStatusPolling() {
        if (state.pollTimer) return;
        state.pollTimer = setInterval(function () {
            if (!state.deviceId) return;
            if (state.authorized) {
                clearInterval(state.pollTimer);
                state.pollTimer = null;
                return;
            }
            apiRequest('GET', '/device-auth/status?deviceId=' + encodeURIComponent(state.deviceId))
                .then(function (d) {
                    if (!d || !d.success) return;
                    state.code = String(d.code || state.code || '');
                    if (d.authorized === true) {
                        state.authorized = true;
                        paintChip();
                        loadHistory();
                        loadOrders();
                        loadPickStats();
                        clearInterval(state.pollTimer);
                        state.pollTimer = null;
                        if (state.historyMode) renderHistory();
                    } else {
                        paintChip();
                    }
                })
                .catch(function () { /* 忽略轮询错误 */ });
        }, STATUS_POLL_MS);
    }

    // ====== 登录态失效：自动关闭历史批次（需手动开启才恢复） ======
    function isAuthError(d) {
        if (!d) return false;
        // disabled：后端因 cookie 失效超过 1 天已关闭获取
        if (d.reason === 'auth' || d.reason === 'cookie' || d.reason === 'disabled') return true;
        const msg = String(d.message || '');
        return msg.indexOf('未登录') >= 0 || msg.indexOf('登录态') >= 0;
    }

    // ====== cookie 失效自愈：复用同步模块的「读取浏览器 Cookie → 上传后端」 ======
    // 上游批次接口地址：按它读取浏览器真正会发送的 Cookie（含 HttpOnly / 分区 Cookie）
    const BATCH_COOKIE_URL = 'https://production-board.hemaos.com/production/workbench/getPackageOrderBatchList';
    let cookieRecoverAt = 0;
    let cookieRecovering = false;

    function findCookieApi() {
        try { if (window.__HPS_COOKIE_API__) return window.__HPS_COOKIE_API__; } catch (e) { /* 忽略 */ }
        try { if (window.top && window.top.__HPS_COOKIE_API__) return window.top.__HPS_COOKIE_API__; } catch (e) { /* 忽略 */ }
        try {
            const win = window.top || window;
            const frames = win.frames || [];
            for (let i = 0; i < frames.length; i++) {
                const api = frames[i] && frames[i].__HPS_COOKIE_API__;
                if (api) return api;
            }
        } catch (e) { /* 跨域忽略 */ }
        return null;
    }

    /**
     * 尝试用浏览器 Cookie 恢复后端登录态（1 小时最多一次，成功后自动重拉数据）
     * @param {(ok:boolean, skipped?:boolean)=>void} [done] skipped=true 表示节流中/正在尝试，没有真正失败
     */
    function tryRecoverCookie(done) {
        const finish = function (ok, skipped) {
            if (!done) return;
            try { done(!!ok, !!skipped); } catch (e) { /* 忽略回调异常 */ }
        };
        if (cookieRecovering) return finish(false, true);
        if (Date.now() - cookieRecoverAt < 3600000) return finish(false, true);
        const api = findCookieApi();
        if (!api || !api.captureAndSave) return finish(false, false);
        cookieRecovering = true;
        cookieRecoverAt = Date.now();
        console.info('[批次增强] 检测到 cookie 失效，尝试读取浏览器 cookie 并上传后端…');
        api.captureAndSave(BATCH_COOKIE_URL, function (ok, msg) {
            cookieRecovering = false;
            console.info('[批次增强] cookie 自动恢复' + (ok ? '成功，重新拉取数据' : '失败：' + (msg || '未知原因')));
            if (ok) {
                setTimeout(function () {
                    if (!state.authorized) return;
                    loadOrders(true);
                    loadPickStats(true);
                    if (state.options.history) loadHistory(1);
                }, 1500);
            }
            finish(!!ok, false);
        });
    }

    function disableByAuth(msg) {
        const err = msg || '登录态失效';
        const off = [];
        if (state.options.history) {
            state.historyAutoOff = true;
            GM_setValue('hep_history_auto_off', true);
            state.options.history = false;
            GM_setValue('hep_history_enabled', false);
            if (state.historyMode) setHistoryMode(false);
            off.push('历史批次');
        }
        // 统计条同样依赖登录态（/batch/pick-status 也会失效）：一起关掉，避免它一直空转报错
        if (state.options.stats) {
            state.statsAutoOff = true;
            GM_setValue('hep_stats_auto_off', true);
            state.options.stats = false;
            GM_setValue('hep_stats_enabled', false);
            off.push('拣货统计条');
        }
        state.lastError = err;
        if (off.length) {
            console.warn('[批次增强] 登录态失效，已自动关闭 ' + off.join(' / ') + '（需手动开启）：' + err);
        }
        paintSettings();
    }

    // 兼容旧调用名
    function disableHistoryByAuth(msg) { disableByAuth(msg); }

    // 某天的次日（UMS 用 startDate ~ endDate，endDate 传次日）
    function cnDayNextKey(day) {
        const t = Date.parse(String(day) + 'T00:00:00+08:00') + 86400000;
        const d = new Date(t + 8 * 3600 * 1000);
        return d.getUTCFullYear() + '-' +
            String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
            String(d.getUTCDate()).padStart(2, '0');
    }

    // 归档日期：东亚时区的 YYYY-MM-DD（offset 单位天，-1 = 昨天）
    function cnDayKey(offset) {
        const d = new Date(Date.now() + 8 * 3600 * 1000 + (offset || 0) * 86400000);
        return d.getUTCFullYear() + '-' +
            String(d.getUTCMonth() + 1).padStart(2, '0') + '-' +
            String(d.getUTCDate()).padStart(2, '0');
    }

    // 归档日期切换按钮（今天 / 昨天 / 前天）；商品筛选时按批次号跨天查询，不显示
    // 历史批次表头的右侧工具区：归档日期（今天/昨天）+ 手动刷新，与标题同一行
    function historyToolsHtml() {
        const days = state.skuSet ? '' :
            '<span class="hep-hist-days-label">归档日期</span>' +
            [
                { key: cnDayKey(0), label: '今天' },
                { key: cnDayKey(-1), label: '昨天' }
            ].map(function (o) {
                return '<button type="button" class="hep-day-btn' + (o.key === state.historyDay ? ' on' : '') +
                    '" data-hep-day="' + o.key + '">' + o.label + '</button>';
            }).join('');
        // 刷新紧挨标题文字右侧；归档日期单独一组、靠行尾右侧
        const daysGroup = days ? '<span class="hep-hist-days">' + days + '</span>' : '';
        const mergeSel = '<select class="hep-hist-merge" data-hep-merge="1" title="按合流情况筛选历史批次">' +
            ['', 'back', 'hang', 'front'].map(function (v) {
                const label = v === '' ? '合流：全部' : (v === 'back' ? '纯后场' : (v === 'hang' ? '合流' : '纯前场'));
                return '<option value="' + v + '"' + ((state.merge || '') === v ? ' selected' : '') + '>' + label + '</option>';
            }).join('') + '</select>';
        return '<span class="hep-hist-tools">' +
            '<button type="button" class="hep-hist-refresh" data-hep-refresh="1" title="刷新批次数据：实时批次 + 历史批次 + 统计（同批次监控页的「刷新」）">刷新</button>' +
            mergeSel +
            '<button type="button" class="hep-hist-refresh" data-hep-backfill="1" title="从批次单接口补全历史批次缺失的打包人（队列每 1~2 分钟补一条）">补全</button>' +
            '</span>' + daysGroup;
    }

    // ====== 历史批次补全：页内弹窗（统计 / 进度 / 待补全列表）======
    const bfModal = { el: null, status: null, rows: [], total: 0, page: 1, kind: 'pending', loading: false, timer: null, size: 20 };

    function bfFmt(ms) {
        const t = Number(ms) || 0;
        if (!t) return '—';
        const d = new Date(t);
        const p = function (n) { return String(n).padStart(2, '0'); };
        return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    }

    function ensureBfModal() {
        if (bfModal.el) return bfModal.el;
        const el = document.createElement('div');
        el.className = 'hep-bf-mask';
        el.innerHTML =
            '<div class="hep-bf-panel">' +
                '<div class="hep-bf-head"><span>历史批次补全</span>' +
                    '<span class="hep-bf-sub">UMS 打包单接口 · 每 1~2 分钟补一条 · 纯后场取拣货人 · 只补空字段</span>' +
                    '<button type="button" class="hep-bf-close" title="关闭">×</button></div>' +
                '<div class="hep-bf-body">' +
                    '<div class="hep-bf-stats">' +
                        '<span>未补全 <b class="warn" data-bf="pending">–</b></span>' +
                        '<span>已补全 <b class="ok" data-bf="filled">–</b></span>' +
                                                '<span>归档总数 <b data-bf="total">–</b></span>' +
                    '</div>' +
                    '<div class="hep-bf-progress"><i data-bf="bar"></i></div>' +
                    '<div class="hep-bf-meta"><span data-bf="barText">—</span><span data-bf="queueText"></span></div>' +
                    '<div class="hep-bf-toolbar">' +
                        '<button type="button" class="hep-bf-btn primary" data-bf-act="toggle">开始补全</button>' +
                        '<button type="button" class="hep-bf-btn" data-bf-act="once">立即补一条</button>' +
                        '<button type="button" class="hep-bf-btn" data-bf-act="reload">刷新</button>' +
                        '<span class="hep-bf-tabs">' +
                            '<button type="button" class="hep-bf-tab on" data-bf-kind="pending">待补全</button>' +
                            '<button type="button" class="hep-bf-tab" data-bf-kind="filled">已补全</button>' +
                        '</span>' +
                        '<span class="hep-bf-last" data-bf="last"></span>' +
                    '</div>' +
                    '<div class="hep-bf-table-wrap"><table class="hep-bf-table"><thead><tr>' +
                        '<th>批次单号</th><th>最后状态</th><th>归档时间</th><th>打包人</th><th>尝试</th><th>最近结果</th>' +
                    '</tr></thead><tbody data-bf="rows"><tr><td class="hep-bf-empty" colspan="6">加载中…</td></tr></tbody></table></div>' +
                    '<div class="hep-bf-pager"><span data-bf="pageInfo"></span>' +
                        '<button type="button" class="hep-bf-btn" data-bf-act="prev">上一页</button>' +
                        '<button type="button" class="hep-bf-btn" data-bf-act="next">下一页</button></div>' +
                '</div>' +
            '</div>';
        el.addEventListener('click', function (e) {
            if (e.target === el || (e.target.closest && e.target.closest('.hep-bf-close'))) { closeBfModal(); return; }
            const actBtn = e.target.closest ? e.target.closest('[data-bf-act]') : null;
            if (actBtn) {
                const act = actBtn.getAttribute('data-bf-act');
                if (act === 'toggle') bfAction((bfModal.status && bfModal.status.active) ? 'stop' : 'start');
                else if (act === 'once') bfAction('once');
                else if (act === 'reload') bfRefresh();
                else if (act === 'prev' && bfModal.page > 1) { bfModal.page--; bfLoadRows(); }
                else if (act === 'next' && bfModal.page * bfModal.size < bfModal.total) { bfModal.page++; bfLoadRows(); }
                return;
            }
            const tab = e.target.closest ? e.target.closest('[data-bf-kind]') : null;
            if (tab) {
                const kind = tab.getAttribute('data-bf-kind');
                if (kind === bfModal.kind) return;
                bfModal.kind = kind;
                bfModal.page = 1;
                Array.prototype.slice.call(el.querySelectorAll('[data-bf-kind]')).forEach(function (b) {
                    b.classList.toggle('on', b.getAttribute('data-bf-kind') === kind);
                });
                bfLoadRows();
            }
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && bfModal.el && bfModal.el.style.display !== 'none') closeBfModal();
        });
        document.body.appendChild(el);
        bfModal.el = el;
        return el;
    }

    function bfQ(sel) { const el = bfModal.el; return el ? el.querySelector(sel) : null; }
    function bfSet(key, text) { const n = bfQ('[data-bf="' + key + '"]'); if (n) n.textContent = text; }

    function bfRenderStatus() {
        const st = bfModal.status;
        if (!st || !bfModal.el) return;
        const pending = Number(st.missing != null ? st.missing : st.pending) || 0;
        const filled = Number(st.filledTotal) || 0;
        const total = Number(st.total) || 0;
        bfSet('pending', String(pending));
        bfSet('filled', String(filled));
        bfSet('total', String(total));
        const done = filled + pending + skipped;
        const pct = done > 0 ? Math.round((filled / done) * 100) : 0;
        const bar = bfQ('[data-bf="bar"]');
        if (bar) bar.style.width = pct + '%';
        bfSet('barText', '进度 ' + pct + '%（已补全 ' + filled + ' / 待处理 ' + (filled + pending) + '）');
        bfSet('queueText', (st.active ? '队列运行中' : '队列已暂停') + ' · 每 ' + (st.intervalSec || '60~120') + ' 秒一条 · 每条最多 ' + (st.maxAttempts || 2) + ' 次' + (st.pickerFilled ? ' · 纯后场取拣货人 ' + st.pickerFilled : ''));
        bfSet('last', st.lastResult || '');
        const toggle = bfQ('[data-bf-act="toggle"]');
        if (toggle) toggle.textContent = st.active ? '暂停补全' : '开始补全';
    }

    function bfRenderRows() {
        const body = bfQ('[data-bf="rows"]');
        if (!body) return;
        if (!bfModal.rows.length) {
            body.innerHTML = '<tr><td class="hep-bf-empty" colspan="6">' +
                (bfModal.kind === 'filled' ? '还没有补全成功的记录' : '没有未补全的记录') + '</td></tr>';
        } else {
            body.innerHTML = bfModal.rows.map(function (it) {
                const packer = String(it.packageWorkerName || '').trim();
                const max = (bfModal.status && bfModal.status.maxAttempts) || 2;
                return '<tr><td class="hep-bf-no">' + esc(it.batchOrderNo) + '</td>' +
                    '<td>' + esc(it.statusText || it.status || '—') + '</td>' +
                    '<td class="hep-bf-no">' + esc(bfFmt(it.archivedAt)) + '</td>' +
                    '<td>' + (packer ? esc(packer) : '—') + '</td>' +
                    '<td>' + (it.tries ? it.tries + ' / ' + max : '—') + '</td>' +
                    '<td>' + esc(it.lastResult || (packer ? '已补全' : '—')) + '</td></tr>';
            }).join('');
        }
        const pages = Math.max(1, Math.ceil(bfModal.total / bfModal.size));
        bfSet('pageInfo', '共 ' + bfModal.total + ' 条 · 第 ' + bfModal.page + ' / ' + pages + ' 页');
        const prev = bfQ('[data-bf-act="prev"]'); if (prev) prev.disabled = bfModal.page <= 1;
        const next = bfQ('[data-bf-act="next"]'); if (next) next.disabled = bfModal.page >= pages;
    }

    function bfLoadStatus() {
        return apiRequest('GET', '/batch/history/backfill').then(function (d) {
            if (d && d.success) { bfModal.status = d; if (bfModal.el && bfModal.el.style.display !== 'none') bfRenderStatus(); }
            return d;
        }).catch(function () { return null; });
    }

    function bfLoadRows() {
        if (bfModal.loading) return Promise.resolve();
        bfModal.loading = true;
        const offset = (bfModal.page - 1) * bfModal.size;
        return apiRequest('GET', '/batch/history/backfill/rows?kind=' + bfModal.kind + '&offset=' + offset + '&limit=' + bfModal.size)
            .then(function (d) {
                if (!d || !d.success) throw new Error((d && d.message) || '读取失败');
                bfModal.rows = Array.isArray(d.items) ? d.items : [];
                bfModal.total = Number(d.total) || 0;
                bfRenderRows();
            })
            .catch(function (err) {
                const body = bfQ('[data-bf="rows"]');
                if (body) body.innerHTML = '<tr><td class="hep-bf-empty" colspan="6">' + esc(err.message || '读取失败') + '</td></tr>';
            })
            .finally(function () { bfModal.loading = false; });
    }

    function bfRefresh() { return bfLoadStatus().then(function () { return bfLoadRows(); }); }

    function bfAction(name) {
        return apiRequest('POST', '/batch/history/backfill', { action: name }).then(function (d) {
            if (d && d.status) bfModal.status = d.status;
            bfRenderStatus();
            return bfRefresh();
        }).catch(function () { /* 忽略 */ });
    }

    function openBfModal() {
        ensureBfModal();
        bfModal.el.style.display = 'flex';
        bfModal.page = 1;
        bfRefresh();
        if (bfModal.timer) clearInterval(bfModal.timer);
        bfModal.timer = setInterval(function () {
            if (document.hidden || !bfModal.el || bfModal.el.style.display === 'none') return;
            bfLoadStatus();
        }, 3000);
    }

    function closeBfModal() {
        if (bfModal.el) bfModal.el.style.display = 'none';
        if (bfModal.timer) { clearInterval(bfModal.timer); bfModal.timer = null; }
    }

    // 历史批次表头（标题 + 右侧工具区，同一行）
    function historyHeadHtml(text) {
        return '<div class="hep-hist-head"><span class="hep-hist-title">' + esc(text) + '</span>' +
            historyToolsHtml() + '</div>';
    }

    // 历史批次：后端分页（筛选条件随请求下发，一次只取当前页）
    function historyQuery(page) {
        const q = ['page=' + page, 'pageSize=' + state.historyPageSize];
        const pk = state.picker.trim();
        const bw = state.packer.trim();
        const no = state.orderNo.trim();
        const tk = state.tunnel.trim();
        if (pk) q.push('picker=' + encodeURIComponent(pk));
        if (bw) q.push('packer=' + encodeURIComponent(bw));
        if (no) q.push('orderNo=' + encodeURIComponent(no));
        if (tk) q.push('tunnel=' + encodeURIComponent(tk));
        // 容器尾号：服务端筛选（历史批次不再只筛当前页）
        const ct = String(state.container || '').trim().replace(/^[xX]+/, '');
        if (ct) q.push('container=' + encodeURIComponent(ct));
        if (state.merge) q.push('merge=' + encodeURIComponent(state.merge));
        // 商品查询命中的批次：按批次号过滤（后端跨全部保留天数取数）
        if (state.skuSet) {
            const nos = Object.keys(state.skuSet);
            if (nos.length) q.push('nos=' + encodeURIComponent(nos.slice(0, 500).join(',')));
        }
        if (!state.skuSet) q.push('day=' + encodeURIComponent(state.historyDay || cnDayKey(0)));
        return '/batch/history?' + q.join('&');
    }

    // 按商品编码查批次：拿 UMS 返回的批次号集合，直接筛表格 + 历史列表（不新建视图）
    function querySkuItem() {
        const code = String(state.skuItem || '').trim();
        const el = document.getElementById('hep-item');
        if (el) state.skuItem = el.value.trim();
        // 扫码枪通常以回车结尾、可能带空格/换行：统一清理
        const val = String(state.skuItem || '').replace(/[\r\n\t]/g, '').trim();
        if (val.length < 2) {
            state.skuError = '请输入商品编码或名称（至少 2 个字符）';
            paintSkuHint();
            return;
        }
        if (state.skuLoading || !state.authorized) return;
        if (state.skuResetTimer) { clearTimeout(state.skuResetTimer); state.skuResetTimer = null; }
        state.skuShowResult = false;
        state.skuLoading = true;
        state.skuError = '';
        paintSkuHint();
        // 纯数字 → 直接按编码查；否则先检索商品（UMS querySearchItemWithCargoOwner）再按编码查
        if (!/^\d{4,}$/.test(val)) {
            apiRequest('GET', '/batch/search-item?q=' + encodeURIComponent(val))
                .then(function (d) {
                    if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                    if (!d || !d.success) { state.skuError = (d && d.message) || '商品检索失败'; return; }
                    const items = d.items || [];
                    state.skuCandidates = items.length;
                    if (!items.length) {
                        state.skuError = '没有找到匹配的商品：' + val;
                        state.skuLoading = false;
                        paintSkuHint();
                        return;
                    }
                    const exact = items.filter(function (x) {
                        return x.code === val || x.name === val || x.barcode === val;
                    })[0];
                    const pick = exact || items[0];
                    queryBatchesForItem(pick.code, pick.name || '');
                })
                .catch(function (err) {
                    state.skuError = err.message || '商品检索失败';
                    state.skuLoading = false;
                    paintSkuHint();
                });
            return;
        }
        queryBatchesForItem(val, '');
    }

    // 按商品编码查批次（编码已确定；name 仅用于提示）
    function queryBatchesForItem(code, name) {
        const day = state.historyDay || cnDayKey(0);
        const dayEnd = cnDayNextKey(day);
        apiRequest('GET', '/batch/by-item?code=' + encodeURIComponent(code) +
                '&startDate=' + day + '&endDate=' + dayEnd)
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success) { state.skuError = (d && d.message) || '商品查询失败'; return; }
                const map = {};
                (d.batches || []).forEach(function (b) { if (b && b.batchOrderCode) map[String(b.batchOrderCode)] = 1; });
                state.skuSet = map;
                state.skuCount = (d.batches || []).length;
                state.skuWaves = (d.batches || [])
                    .map(function (b) { return String((b && b.waveOrderCode) || '').toLowerCase(); })
                    .filter(Boolean);
                state.skuItem = code;
                state.skuName = (d.resolvedItem && d.resolvedItem.name) || name || '';
                state.skuAt = Date.now();
                state.skuShowResult = true;
                scheduleSkuReset();
                state.historyPage = 1;
                syncClearBtn(cardRoot());
                applyNativeFilter(cardRoot());
                if (state.historyMode) loadHistory(1);
                updateTabLabel();
                paintSkuHint();
            })
            .catch(function (err) { state.skuError = err.message || '商品查询失败'; })
            .then(function () { state.skuLoading = false; paintSkuHint(); });
    }

    // 「查」按钮与「清空筛选」保持完全一致的配色/字号：用当前主题下的探针按钮量出计算样式再套用
    function syncItemBtnStyle(scope) {
        const s = scope || document;
        if (!s || !s.querySelector) return;
        const holder = s.querySelector('.hep-fields') || (document.querySelector ? document.querySelector('.hep-fields') : null);
        if (!holder || !holder.querySelector) return;
        const btn = holder.querySelector('#hep-item-btn');
        if (!btn || !holder.parentNode) return;
        // 探针：同 class、不带 .on（避免清空按钮「有筛选时变红」的状态串到「查」上）
        const probe = document.createElement('button');
        probe.type = 'button';
        probe.className = 'hep-clear-btn hep-item-btn';
        probe.textContent = '查';
        probe.style.position = 'absolute';
        probe.style.visibility = 'hidden';
        probe.style.pointerEvents = 'none';
        holder.parentNode.appendChild(probe);
        let c = null;
        try { c = window.getComputedStyle(probe); } catch (e) { c = null; }
        if (!c) { if (probe.parentNode) probe.parentNode.removeChild(probe); return; }
        const props = ['color', 'backgroundColor', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
            'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
            'borderTopStyle', 'borderRightStyle', 'borderBottomStyle', 'borderLeftStyle',
            'borderRadius', 'fontWeight', 'fontFamily', 'lineHeight', 'paddingLeft', 'paddingRight'];   // fontSize 不复制：用 .hep-item-btn 自己的小字号
        props.forEach(function (p) {
            const css = p.replace(/[A-Z]/g, function (m) { return '-' + m.toLowerCase(); });
            if (c[p]) btn.style.setProperty(css, c[p], 'important');
        });
        btn.style.removeProperty('font-size');   // 旧版本复制过 font-size，这里清掉让 CSS 生效
        if (probe.parentNode) probe.parentNode.removeChild(probe);
        // 探针在深色下来自主题类；若主题判定没生效但界面是深色，再按实际底色兜底一次
        const qDark = hepLooksDark(btn);
        btn.classList.toggle('hep-dark', qDark);
        if (qDark) {
            ['background-color', 'border-color', 'color'].forEach(function (p) { btn.style.removeProperty(p); });
        }
    }

    // ====== 商品输入提示（UMS 商品检索，下拉列出匹配商品）======
    function hideItemSuggest() {
        const box = document.getElementById('hep-item-suggest');
        if (!box) return;
        box.style.display = 'none';
        box.innerHTML = '';
        state.skuSuggestItems = [];
        state.skuSuggestFor = '';
    }

    function renderItemSuggest(items, query) {
        const box = document.getElementById('hep-item-suggest');
        if (!box) return;
        state.skuSuggestItems = items || [];
        state.skuSuggestFor = query || '';
        if (!items || !items.length) {
            box.innerHTML = '<div class="hep-item-suggest-empty">没有匹配的商品</div>';
            box.style.display = '';
            return;
        }
        box.innerHTML = items.slice(0, 12).map(function (it, i) {
            return '<div class="hep-item-suggest-row" data-idx="' + i + '" data-code="' + esc(it.code) + '">' +
                '<span class="hep-item-suggest-code">' + esc(it.code) + '</span>' +
                '<span class="hep-item-suggest-name">' + esc(it.name || '') + '</span>' +
                (it.spec || it.unit ? '<span class="hep-item-suggest-spec">' + esc((it.spec || '') + (it.unit ? ' / ' + it.unit : '')) + '</span>' : '') +
                '</div>';
        }).join('');
        box.style.display = '';
    }

    function loadItemSuggest(q) {
        if (!q || q.length < 2 || !state.authorized) { hideItemSuggest(); return; }
        apiRequest('GET', '/batch/search-item?q=' + encodeURIComponent(q))
            .then(function (d) {
                if (!d || !d.success) { hideItemSuggest(); return; }
                const el = document.getElementById('hep-item');
                if (!el || String(el.value || '').trim() !== q) return;   // 输入已变，丢弃过期结果
                renderItemSuggest(d.items || [], q);
            })
            .catch(function () { hideItemSuggest(); });
    }

    // 取建议里最匹配的一条（编码/名称/条码完全相同优先，否则第一条）
    function suggestPick(query) {
        const items = state.skuSuggestItems || [];
        if (!items.length) return null;
        const exact = items.filter(function (x) {
            return x.code === query || x.name === query || x.barcode === query;
        })[0];
        return exact || items[0];
    }

    // 商品查询状态提示（画在「查」按钮的 title 上，不额外占位）
    // 「查」按钮内的文字：查询中 Ns → N 个批次（不显示时间）；错误只放在悬停提示里
    function paintSkuHint() {
        const btn = document.getElementById('hep-item-btn');
        if (state.skuLoading) startSkuTick();
        else stopSkuTick();
        if (btn) {
            btn.disabled = !!state.skuLoading;
            if (!state.skuLoading) {
                btn.textContent = (state.skuSet && state.skuShowResult) ? (state.skuCount + ' 个批次') : '查';
            }
        }
        const it = document.getElementById('hep-item');
        const tip = state.skuError ? state.skuError
            : (state.skuSet ? ('商品 ' + state.skuItem + (state.skuName ? ' ' + state.skuName : '') + '：' + state.skuCount +
                ' 个批次 · 归档日期 ' + (state.historyDay || '')) : '输入商品编码或名称后点「查」，按当前归档日期查');
        if (btn) btn.title = tip;
        if (it) it.title = tip;
    }

    // 查询结果在按钮上只停留 5 秒，然后恢复成「查」（筛选本身仍然生效）
    var SKU_RESULT_HOLD_MS = 5000;
    function scheduleSkuReset() {
        if (state.skuResetTimer) clearTimeout(state.skuResetTimer);
        state.skuResetTimer = setTimeout(function () {
            state.skuResetTimer = null;
            state.skuShowResult = false;
            paintSkuHint();
        }, SKU_RESULT_HOLD_MS);
    }

    // 查询中的计时（显示在按钮里：查询中 1s / 2s …）
    function startSkuTick() {
        if (state.skuTick) return;
        const startedAt = Date.now();
        const tick = function () {
            const b = document.getElementById('hep-item-btn');
            if (!b) return;
            b.textContent = '查询中 ' + Math.round((Date.now() - startedAt) / 1000) + 's';
        };
        tick();
        state.skuTick = setInterval(tick, 1000);
    }

    function stopSkuTick() {
        if (!state.skuTick) return;
        clearInterval(state.skuTick);
        state.skuTick = null;
    }

    // 与批次监控页（batch.html）的「↻ 刷新」等价：强制刷新实时批次，同时刷新历史与统计
    function refreshAll() {
        if (!state.authorized) return;
        if (!state.loadingOrders) loadOrders(true);
        if (state.options.history && !state.loadingHistory) loadHistory(state.historyPage || 1);
        // 统计与效率各自按自己的节奏刷新（点统计条 / 点效率各刷各的），这里不联动
    }

    // 过 0 点：还在「跟随今天」时把归档日期切到新的一天（已手动选昨天的不动）
    function ensureHistoryDayFresh() {
        if (!state.historyDayAuto) return false;
        const today = cnDayKey(0);
        if (state.historyDay === today) return false;
        state.historyDay = today;
        state.historyPage = 1;
        if (state.historyMode) renderHistory();
        loadHistory(1);
        return true;
    }

    function loadHistory(page) {
        if (!state.authorized || state.loadingHistory || !state.options.history) return;
        if (ensureHistoryDayFresh()) return;   // 已切到新的一天，内部会发起加载
        if (page) state.historyPage = page;
        state.loadingHistory = true;
        if (state.historyMode) renderHistory();
        apiRequest('GET', historyQuery(state.historyPage))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success) return;
                state.history = Array.isArray(d.items) ? d.items : [];
                state.historyTotal = Number(d.total) || 0;
        loadBfStatus();
                state.historyPages = Math.max(1, Number(d.pages) || 1);
                state.historyPage = Math.max(1, Number(d.page) || 1);
                state.historyAt = Date.now();
                updateTabLabel();
                if (state.historyMode) renderHistory();
            })
            .catch(function (err) {
                state.lastError = err.message || '';
                console.warn('[批次增强] 历史批次加载失败：' + state.lastError);
            })
            .then(function () {
                state.loadingHistory = false;
                if (state.historyMode) renderHistory();
            });
    }

    // 筛选变化后延迟请求（避免逐字输入触发多次请求）
    let historyFilterTimer = null;
    function loadHistoryFiltered() {
        if (!state.historyMode) return;
        if (historyFilterTimer) clearTimeout(historyFilterTimer);
        historyFilterTimer = setTimeout(function () {
            historyFilterTimer = null;
            if (state.historyMode) loadHistory(1);
        }, 300);
    }

    // ====== 在途批次数据（供原生表格时间列使用） ======
    function loadOrders(force) {
        if (!state.authorized || state.loadingOrders) return;
        state.loadingOrders = true;
        apiRequest('GET', '/batch/orders' + (force ? '?refresh=1' : ''))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) {
                    // 先尝试用浏览器 cookie 自愈；真正失败才关闭历史批次
                    tryRecoverCookie(function (ok, skipped) {
                        if (!ok && !skipped) disableHistoryByAuth(d.message);
                    });
                    return;
                }
                if (!d || !d.success || !Array.isArray(d.items)) return;
                const map = {};
                d.items.forEach(function (it) {
                    if (it && it.batchOrderNo) map[String(it.batchOrderNo)] = it;
                });
                state.orders = d.items;
                state.orderMap = map;
                state.ordersAt = fetchBaseline(d.fetchedAt);
                warmPickDetails();   // 预热拣货中批次明细，用于「需要注意」超时告警
                const root = cardRoot();
                if (root) applyTimeCells(root);
            // 筛选开着时顺带重排：批次完结后能立刻退出「只看超时批次」
            if (state.pickOverFilter && root) applyNativeFilter(root);
            })
            .catch(function () { /* 忽略时间列刷新失败 */ })
            .then(function () { state.loadingOrders = false; });
    }

    // ====== 拣货状态监控（与工作台「拣货状态监控」面板同源） ======
    let lastPickStatsClickAt = 0; // 手动刷新节流：5 秒内只允许一次
    // 手动刷新时统计条右侧的气泡圈（加载指示）
    function setStatSpinning(on) {
        const spin = document.getElementById('hep-stat-spin');
        if (spin) spin.classList.toggle('on', !!on);
    }
    function loadPickStats(force) {
        if (!state.options.stats) return; // 统计条已关闭：不再请求 /batch/pick-status
        if (!state.authorized || state.loadingPickStats) return;
        state.loadingPickStats = true;
        if (force) setStatSpinning(true);
        // force：跳过服务端 10 秒缓存，手动刷新时使用
        apiRequest('GET', '/batch/pick-status' + (force ? '?refresh=1' : ''))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success || !d.totals) return;
                state.pickStats = d.totals;
                state.pickStatsAt = Number(d.fetchedAt) || Date.now();
                const root = cardRoot();
                if (root) renderStatBar(root);
            })
            .catch(function () { /* 忽略统计刷新失败 */ })
            .then(function () {
                state.loadingPickStats = false;
                if (force) setStatSpinning(false);
            });
    }


    // 任务统计的自动刷新时段：07:00 ~ 24:00（凌晨不自动拉；手动点击不受限）
    function inTaskStatWindow() {
        const h = new Date().getHours();
        return h >= 7 && h < 24;
    }

    // 非生产看板任务统计：补货（后场补前场）/ 预留 / 后场补后场，显示「待派工/作业中」
    function loadTaskStat(force) {
        if (!state.options.stats) return;      // 统计条关闭时不再请求
        if (!force && !inTaskStatWindow()) return;   // 自动刷新只在 7:00~24:00
        if (!state.authorized || state.loadingTaskStat) return;
        state.loadingTaskStat = true;
        const root0 = cardRoot();
        if (root0) renderStatBar(root0);   // 立刻显示「刷新中」的弱化效果（与效率一致）
        apiRequest('GET', '/batch/task-stat' + (force ? '?refresh=1' : ''))
            .then(function (d) {
                if (!d || !d.success || !d.summary) return;
                state.taskStat = { summary: d.summary, at: Number(d.at) || Date.now() };
                state.taskStatAt = Date.now();
                const root = cardRoot();
                if (root) renderStatBar(root);
            })
            .catch(function () { /* 忽略任务统计失败 */ })
            .then(function () {
                state.loadingTaskStat = false;
                const root1 = cardRoot();
                if (root1) renderStatBar(root1);   // 清掉「刷新中」的弱化
            });
    }
    // 双击效率项：触发「拣货效率系统」立即取数（POST /api/ums/fetch），完成后自动刷新
    function triggerEfficiencyFetch() {
        if (state.options.effFetch === false) return;   // 设置里关掉「双击效率取数」
        if (!state.authorized || state.effFetching) return;
        state.effFetching = true;
        paintEffFetch(true);
        // 增量取数：遇到「整页都已入库」即停，只补新增，不重抓整段（全量会替换当天数据）
        apiRequest('POST', '/batch/efficiency/fetch?src=' + effSrcOf(), { incremental: true })
            .then(function (d) {
                if (d && d.success && d.started) {
                    state.effFetchNote = '已开始增量取数：' + (d.range || '今日');
                    // 上游是后台任务：每 5 秒看一次进度，完成（或失败）后立刻刷新效率
                    pollEffFetch(Date.now(), 0);
                } else {
                    setEffFetchError((d && d.message) || '未知错误');
                }
            })
            .catch(function (e) {
                setEffFetchError((e && e.message) || '网络异常');
            })
            .then(function () {
                state.effFetching = false;
                paintEffFetch(false);
                const root = cardRoot();
                if (root) renderStatBar(root);
            });
    }

    // 取数进度轮询：最多 ~90 秒；拿到结果或失败就停，然后刷新一次效率
    function pollEffFetch(startAt, tries) {
        if (tries >= 18) {
            state.effFetching = false;
            paintEffFetch(false);
            setEffFetchError('取数超时（仍在后台运行，可稍后单击效率查看结果）');
            return;
        }
        setTimeout(function () {
            apiRequest('GET', '/batch/efficiency/progress?src=' + effSrcOf())
                .then(function (d) {
                    const r = (d && d.result) || null;
                    const cfg = (d && d.config) || null;
                    const at = r && r.at ? Date.parse(r.at) : 0;
                    const done = r && (r.ok === true || r.ok === false) && at >= startAt - 2000;
                    if (done) {
                        if (r.ok) {
                            state.effFetchNote = '增量取数完成：' + (r.range || '') +
                                (r.out && r.out.added != null ? '，新增 ' + r.out.added + ' 条' : '');
                            state.effFetchError = '';
                            loadEfficiency(true);
                        } else {
                            state.effFetching = false;
                            paintEffFetch(false);
                            setEffFetchError(r.error || '上游取数失败');
                            loadEfficiency(true);
                        }
                        return;
                    }
                    // 自动任务占了正在取数：提示一下，继续等
                    if (cfg && cfg.auto && cfg.auto.enabled) state.effFetchNote = '取数中…（自动任务 ' + (cfg.auto.nextAt ? '下次 ' + String(cfg.auto.nextAt).slice(11, 16) : '运行中') + '）';
                    pollEffFetch(startAt, tries + 1);
                })
                .catch(function () { pollEffFetch(startAt, tries + 1); });
        }, 5000);
    }

    // 取数失败：弹一次提示 + 胶囊上显性标记（30 秒后自动消失）
    function setEffFetchError(message) {
        state.effFetchNote = '取数失败：' + (message || '未知错误');
        state.effFetchError = state.effFetchNote;
        state.effFetchErrorAt = Date.now();
        const root = cardRoot();
        if (root) renderStatBar(root);
        if (message) alert('取数失败：' + message);
        if (state.effErrTimer) clearTimeout(state.effErrTimer);
        state.effErrTimer = setTimeout(function () {
            state.effErrTimer = null;
            state.effFetchError = '';
            const r = cardRoot();
            if (r) renderStatBar(r);
        }, 30000);
    }

    // 取数中的提示：把效率数字临时换成「取数中」，并禁用重复触发
    function paintEffFetch(on) {
        state.effFetching = !!on;
        const root = cardRoot();
        if (root) renderStatBar(root);   // 类由 effHtml 输出，轮询/统计刷新都不会把它冲掉
    }

    // ====== 拣货效率（拣货效率系统 /api/latest：rows / hours / eff）======
    function loadEfficiency(force) {
        if (state.options.efficiency === false) return;   // 设置里关掉「拣货效率」后不再请求
        if (!state.authorized || state.loadingEff) return;
        state.loadingEff = true;
        const r0 = cardRoot();
        if (r0) renderStatBar(r0);   // 立刻显示「刷新中」的弱化效果
        // src=ip|domain：让后端也切到对应地址上的效率服务（IP → http://8.137.63.172:3001/api）
        apiRequest('GET', '/batch/efficiency?src=' + effSrcOf() + (force ? '&refresh=1' : ''))
            .then(function (d) {
                if (!d || d.success !== true) return;
                // 涨跌对比：只有「数值真的增减」才更新标记；数值相同一律不动（箭头保留上次方向）
                const EPS = 0.05;
                const snap = function (x) {
                    return {
                        eff: Number(x.eff) || 0,
                        front: x.front ? (Number(x.front.eff) || 0) : null,
                        back: x.back ? (Number(x.back.eff) || 0) : null,
                        at: x.periodEnd || ''
                    };
                };
                const prev = state.effPrev;
                if (prev) {
                    if (!state.effDelta) state.effDelta = {};
                    const mark = function (name, cur) {
                        const was = prev[name];
                        if (cur == null || was == null) return;
                        const d0 = Number(cur) - Number(was);
                        if (!isFinite(d0) || Math.abs(d0) < EPS) return;   // 相同/微差：保留原标记
                        state.effDelta[name] = {
                            dir: d0 > 0 ? 'up' : 'down',
                            delta: d0,
                            from: Number(was),
                            fromAt: prev.at || '',
                            to: Number(cur),
                            toAt: d.periodEnd || ''
                        };
                    };
                    mark('front', d.front ? Number(d.front.eff) || 0 : null);
                    mark('back', d.back ? Number(d.back.eff) || 0 : null);
                    mark('eff', Number(d.eff) || 0);
                }
                state.effPrev = snap(d);
                state.eff = d;
                state.effAt = Number(d.fetchedAt) || Date.now();
                const root = cardRoot();
                if (root) renderStatBar(root);
            })
            .catch(function () { /* 忽略效率获取失败 */ })
            .then(function () { state.loadingEff = false; });
    }

    // ====== 授权状态（只在设置面板展示，不再显示右下角徽标） ======
    function paintChip() {
        paintSettings();
    }

    // ====== 重新申请本机授权 ======
    function resetDevice(silent) {
        GM_setValue('hep_device_id', '');
        state.history = [];
        state.orders = [];
        state.orderMap = {};
        state.ordersAt = 0;
        state.pickStats = null;
        state.pickStatsAt = 0;
        state.authorized = false;
        state.code = '';
        state.deviceId = '';
        paintChip();
        // 不限「已启动」：工作台把批次表放在 iframe 里时本实例没有批次表，也要能申请识别码
        ensureDevice();
        if (!silent) alert('已重新申请识别码，请查看设置面板中的识别码并在后台授权');
    }


    // 跨 iframe 暴露状态 / 操作：设置面板可能和批次模块不在同一个文档
    function exposeApi() {
        try {
            window.__HEP_BATCH_API__ = {
                status: function () {
                    return {
                        started: !!state.started,
                        code: state.code,
                        authorized: state.authorized,
                        apiBase: state.apiBase,
                        options: {
                            history: !!state.options.history, live: !!state.options.live,
                            stats: !!state.options.stats, filters: !!state.options.filters,
                            efficiency: state.options.efficiency !== false,
                            effDelta: state.options.effDelta !== false,
                            effFetch: state.options.effFetch !== false,
                            codeBarcode: state.options.codeBarcode !== false,
                            container: !!state.options.container,
                            theme: !!state.options.theme,
                            alert: !!state.options.alert,
                            alertMin: Number(state.options.alertMin) || ALERT_MIN_DEFAULT
                        },
                        historyAutoOff: !!state.historyAutoOff,
                        statsAutoOff: !!state.statsAutoOff
                    };
                },
                setOptions: function (patch) {
                    if (!patch) return false;
                    let changed = false;
                    OPTION_ROWS.forEach(function (o) {
                        if (typeof patch[o.key] !== 'boolean' || patch[o.key] === state.options[o.key]) return;
                        state.options[o.key] = patch[o.key];
                        GM_setValue(o.gm, patch[o.key]);
                        // 历史批次：手动开启时清掉「登录态失效自动关闭」标记；关闭时退出历史页签
                        if (o.key === 'history') {
                            if (patch.history) {
                                state.historyAutoOff = false;
                                GM_setValue('hep_history_auto_off', false);
                            } else if (state.historyMode) {
                                setHistoryMode(false);
                            }
                        }
                        // 统计条：手动开启时清掉「登录态失效自动关闭」标记
                        if (o.key === 'stats' && patch.stats) {
                            state.statsAutoOff = false;
                            GM_setValue('hep_stats_auto_off', false);
                        }
                        // 秒级走时：关闭时立刻把三列还原成原生文本并摘掉标记
                        if (o.key === 'live' && !patch.live) restoreNativeCells(cardRoot());
                        // 效率相关：立刻按新开关重绘统计条；刚打开时顺手拉一次
                        if (o.key === 'efficiency' && patch.efficiency) loadEfficiency(true);
                        if (o.key === 'efficiency' || o.key === 'effDelta') {
                            const r0 = cardRoot();
                            if (r0) renderStatBar(r0);
                        }
                        // 容器号条码：关掉时立刻还原成纯文字；打开时重新包装
                        if (o.key === 'codeBarcode') {
                            const r1 = cardRoot();
                            if (r1) {
                                if (patch.codeBarcode === false) unwrapBarcodeCodes(r1);
                                else wrapContainerCells(r1);
                            }
                            if (state.detailNo) {
                                const body = document.getElementById('hep-detail-body');
                                const entry = state.details[state.detailNo];
                                if (body && entry) setDetailHtml(body, entry);
                            }
                            if (state.historyMode) renderHistory();
                        }
                        changed = true;
                    });
                    if (changed && state.started) {
                        sync();
                        if (state.historyMode) renderHistory();
                        if (state.options.history) loadHistory();
                        // 明细弹窗开着时，开关改了要立刻反映（容器号显示/隐藏）
                        if (state.detailNo) {
                            const body = document.getElementById('hep-detail-body');
                            const entry = state.details[state.detailNo];
                            if (body && entry) setDetailHtml(body, entry);
                        }
                    }
                    return changed;
                },
                setBase: function (v) {
                    const base = String(v || '').trim().replace(/\/+$/, '');
                    if (!base || base === state.apiBase) return false;
                    state.apiBase = base;
                    GM_setValue('hep_api_base', base);
                    state.authorized = false;
                    state.code = '';
                    paintChip();
                    if (state.started) ensureDevice(); // 后端地址变了：本实例也要重新申请识别码
                    return true;
                },
                setAlertMin: function (min) {
                    const m = Number(min) || ALERT_MIN_DEFAULT;
                    if (m === state.options.alertMin) return false;
                    state.options.alertMin = m;
                    GM_setValue('hep_alert_min', m);
                    const root = cardRoot();
                    if (root) renderStatBar(root);   // 阈值变了，命中数量随之变化
                    scheduleSync();                  // 筛选开着时同步过滤结果
                    return true;
                },
                reset: function () {
                    resetDevice(true);
                    return true;
                }
            };
        } catch (e) { /* 忽略 */ }
    }

    // 找到真正接管批次页的那个实例（本窗口或同源子/父框架）
    function findActiveApi() {
        try {
            if (window.__HEP_BATCH_API__ && window.__HEP_BATCH_API__.status().started) return window.__HEP_BATCH_API__;
        } catch (e) { /* 忽略 */ }
        let top = window;
        try { top = window.top || window; } catch (e) { top = window; }
        function scan(win, depth) {
            if (!win || depth > 3) return null;
            try {
                if (win !== window && win.__HEP_BATCH_API__ && win.__HEP_BATCH_API__.status().started) return win.__HEP_BATCH_API__;
            } catch (e) { /* 跨域忽略 */ }
            let frames;
            try { frames = win.frames; } catch (e) { return null; }
            for (let i = 0; i < frames.length; i++) {
                const found = scan(frames[i], depth + 1);
                if (found) return found;
            }
            return null;
        }
        const found = scan(top, 0);
        if (found) return found;
        try { return window.__HEP_BATCH_API__ || null; } catch (e) { return null; }
    }

    

    



    

    



    

    // ====== 定位「批次单状态监控」卡片 ======
    // 卡片根节点缓存：全页扫 div/span 找「批次单状态监控」很贵，命中后 2 秒内复用
    // （节点仍挂在文档里且内部还有表格才算有效；切页签 / 整块重渲染时自动重算）
    let cardRootCache = { el: null, at: 0 };
    function cardRoot() {
        const now = Date.now();
        const c = cardRootCache;
        if (c.el && c.el.isConnected !== false && now - c.at < 2000 &&
            c.el.querySelector && c.el.querySelector('.next-table-header')) {
            return c.el;
        }
        const nodes = Array.prototype.slice.call(document.querySelectorAll('div,span'))
            .filter(function (el) { return txt(el) === '批次单状态监控'; });
        if (!nodes.length) { cardRootCache = { el: null, at: 0 }; return null; }
        let leaf = nodes[0];
        nodes.forEach(function (el) {
            if (el.querySelectorAll('*').length <= leaf.querySelectorAll('*').length) leaf = el;
        });
        let el = leaf;
        while (el && !el.querySelector('table')) el = el.parentElement;
        cardRootCache = { el: el, at: now };
        return el;
    }

    // 快速判断当前文档是否已渲染出批次表（避免在门户首页做全量扫描）
    function hasBatchTable() {
        return !!document.querySelector('.next-table-header');
    }

    // ====== 深色模式 ======
    function bgLum(el) {
        if (!el) return null;
        try {
            const bg = getComputedStyle(el).backgroundColor || '';
            const m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:[,\s/]+([\d.]+))?/.exec(bg);
            if (!m) return null;
            const a = m[4] == null ? 1 : Number(m[4]);
            if (a < 0.5) return null; // 透明背景忽略，继续向上找
            return (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
        } catch (e) { return null; }
    }

    // 这套 UI 是否处于深色：先信主题判定，再退回到「元素实际底色」
    //（工作台 iframe / 浮层面板里主题类可能读不到，但底色一定是黑的）
    function hepPageLum(el) {
        // 从父级往上找：元素自己的底色（如白色按钮）不能代表整体是深色
        let node = (el && el.parentElement) || document.body;
        for (let i = 0; node && i < 8; i++) {
            const l = bgLum(node);
            if (l != null) return l;
            node = node.parentElement;
        }
        return null;
    }
    function hepLooksDark(el) {
        if (state.options && state.options.theme === false) return false;
        if (state.dark) return true;
        const l = hepPageLum(el);
        return l != null && l < 0.45;
    }

    // 深色判定：① 主题标记（html/body/任意祖先）② color-scheme ③ 页面底色 ④ 卡片向上找底色
        function isDarkTheme(root) {
        const DARK_RE = /(^|[\s_-])(dark|night)([\s_-]|$)/;
        try {
            const nodes = [document.documentElement, document.body].filter(Boolean);
            // 主题标记可能挂在包裹层而不是 html/body：从卡片一路往上都看一遍
            let up = root || cardRoot() || document.body;
            for (let i = 0; up && i < 16; i++) { nodes.push(up); up = up.parentElement; }
            const flags = nodes.map(function (el) {
                const cls = String(el.className || '').replace(/\bhep-dark\b/g, '');   // 排除我们自己加的类
                return (el.getAttribute ? (el.getAttribute('data-theme') || '') : '') + ' ' + cls;
            }).join(' ').toLowerCase();
            if (DARK_RE.test(flags)) return true;
        } catch (e) { /* 忽略 */ }
        try {
            const scheme = String(getComputedStyle(document.documentElement).colorScheme || '').toLowerCase();
            if (scheme.indexOf('dark') >= 0 && scheme.indexOf('light') < 0) return true;
        } catch (e) { /* 忽略 */ }
        // ===== 内嵌 iframe：父页面才是主题来源，必须早于「本页底色」判断 =====
        // 工作台在壳页 iframe 里时，iframe 自身文档往往没有主题标记；
        // 如果本页自己又铺了浅色底，先按本页底色判断会一路判成浅色（内嵌后不跟随）。
        let inFrame = false;
        let parentReadable = false;
        try {
            let w = window;
            for (let d = 0; d < 3 && w && w.parent && w.parent !== w; d++) {
                w = w.parent;
                inFrame = true;
                const doc = w.document;                 // 跨域访问会抛错，落到 catch
                if (!doc) break;
                parentReadable = true;
                const ph = doc.documentElement, pb = doc.body;
                const pFlags = [ph, pb].filter(Boolean).map(function (p) {
                    return (p.getAttribute ? (p.getAttribute('data-theme') || '') : '') + ' ' +
                        String(p.className || '').replace(/\bhep-dark\b/g, '');
                }).join(' ').toLowerCase();
                if (DARK_RE.test(pFlags)) return true;
                const pLum = pb ? bgLum(pb) : (ph ? bgLum(ph) : null);
                if (pLum != null) return pLum < 0.45;
            }
        } catch (e) { /* 跨域父框架：读不到，走下面的系统偏好 */ }
        // ===== 本页判断：先看「插件所在区域」的实际底色，再看文字颜色 =====
        // 工作台常把深色底画在 #root 之类的外层容器上，body 仍是白色；
        // 只看 body 会一路判成浅色（表现为深色模式不适配）。
        const anchorEl = (root && root.nodeType === 1) ? root : (cardRoot() || document.body);
        // 注意：这里绝对不能临时摘/加 class 再测量——那会触发 attribute 观察者，
        // 和 applyTheme 形成「改类 → 回调 → 再改类」的死循环，整页卡住。
        // 改为：测量时跳过插件自己注入的节点（我们的深色样式只会影响这些节点）。
        const isOwnNode = function (el) {
            if (!el || el.nodeType !== 1) return false;
            const id = String(el.id || '');
            if (id.indexOf('hep-') === 0) return true;
            return /(^|s)hep-/.test(String(el.className || ''));
        };
        let areaLum = null;
        let node = anchorEl;
        for (let i = 0; node && i < 20; i++) {
            if (!isOwnNode(node)) {
                const lum = bgLum(node);
                if (lum != null) { areaLum = lum; break; }
            }
            node = node.parentElement;
        }
        // 文字颜色：深色主题通常是浅色字（中间灰阶时用来补判）
        let textIsLight = null;
        try {
            let base = anchorEl;
            for (let i = 0; base && i < 12 && isOwnNode(base); i++) base = base.parentElement;
            const cs = getComputedStyle(base && base.nodeType === 1 ? base : document.body);
            const nums = String(cs.color || '').replace('rgba(', '').replace('rgb(', '').replace(')', '').split(',');
            if (nums.length >= 3) {
                const lum = (0.299 * Number(nums[0]) + 0.587 * Number(nums[1]) + 0.114 * Number(nums[2])) / 255;
                textIsLight = lum > 0.62;
            }
        } catch (e) { /* 忽略 */ }
        // 设置卡挂在浮层里（祖先只有浮层 + body），看不到画在 #root / #app 上的深色底；
        // 只要「页面内容根容器」是深色，就按深色处理（工作台深色模式就是这种结构）
        try {
            const cands = [document.querySelector('#root'), document.querySelector('#app'),
                document.querySelector('#container'), document.body && document.body.firstElementChild];
            for (let i = 0; i < cands.length; i++) {
                const el = cands[i];
                if (!el || el.nodeType !== 1) continue;
                const rl = bgLum(el);
                if (rl == null) continue;
                if (rl < 0.45) return true;
                if (areaLum == null) areaLum = rl;
                break;
            }
        } catch (e) { /* 忽略 */ }
        if (areaLum != null) {
            if (areaLum < 0.45) return true;          // 区域底色偏暗 → 深色
            if (areaLum > 0.75) return false;         // 区域底色明显浅 → 浅色
            if (textIsLight != null) return textIsLight;
            return false;
        }
        const bodyLum = bgLum(document.body);
        if (bodyLum != null) return bodyLum < 0.5 || textIsLight === true;
        if (textIsLight != null) return textIsLight;
        // 跨域 iframe 读不到父文档时，退回系统级深色偏好
        if (inFrame && !parentReadable) {
            try {
                if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) return true;
            } catch (e2) { /* 忽略 */ }
        }
        return false;
    }

    function applyTheme(root) {
        let dark = false;
        // 关掉「深色主题跟随」：固定浅色（只影响本插件注入的元素，不改原生页面）
        if (state.options.theme) {
            try { dark = isDarkTheme(root); } catch (e) { dark = false; }
        }
        // 常驻复查必须无条件挂上：下面「状态没变就 return」会让它在浅色页面永远启动不了
        watchParentTheme();
        watchDocumentTheme();
        // 不能只比 state：React 会整段重写 html.className，把我们的 hep-dark 抹掉，
        // 此时 state.dark 仍是 true 就永远不会补回去（表现为深色适配突然失效）
        const html = document.documentElement;
        const has = html.classList.contains('hep-dark');
        if (dark === state.dark && has === dark) return;
        state.dark = dark;
        html.classList.toggle('hep-dark', dark);
        // 主题切换后原生输入框样式会变，延后一拍重新同步
        lastInputStyle = '';
        setTimeout(function () { applyNativeInputStyle(cardRoot()); }, 300);
        watchParentTheme();
        watchDocumentTheme();
    }

    // 父框架（同源）切换主题时同步刷新：iframe 内收不到类变更通知，这里挂个观察者
    let themeParentObserver = null;
    // 工作台切主题时：html/body 的属性变化 + 每 2 秒兜底复查一次
    let themeDocObserver = null;
    let themeTick = null;
    function watchDocumentTheme() {
        if (!themeDocObserver && window.MutationObserver && document.documentElement) {
            try {
                themeDocObserver = new MutationObserver(function () { applyTheme(null); });
                themeDocObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
                if (document.body) {
                    themeDocObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
                }
            } catch (e) { /* 忽略 */ }
        }
        if (!themeTick) {
            themeTick = setInterval(function () {
                if (!state.options.theme) return;
                applyTheme(null);
            }, 2000);
            if (themeTick.unref) themeTick.unref();
        }
    }

    function watchParentTheme() {
        if (themeParentObserver) return;
        try {
            if (!window.parent || window.parent === window) return;
            const doc = window.parent.document;
            if (!doc || !doc.documentElement || !window.MutationObserver) return;
            themeParentObserver = new MutationObserver(function () { applyTheme(null); });
            themeParentObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
            if (doc.body) themeParentObserver.observe(doc.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
        } catch (e) { /* 跨域忽略 */ }
    }

    function headerCells(root) {
        const table = root.querySelector('.next-table-header table');
        return table ? Array.prototype.slice.call(table.querySelectorAll('th')) : [];
    }

    function nativeTable(root) {
        const ths = headerCells(root);
        for (let i = 0; i < ths.length; i++) {
            if (txt(ths[i]) === '批次/波次单号') return ths[i].closest('table');
        }
        return null;
    }

    // 原生表格外层容器（.next-loading-component）
    function nativeWrapper(root) {
        const t = nativeTable(root);
        if (!t) return null;
        const nt = t.closest('.next-table');
        return nt ? (nt.parentElement || nt) : t;
    }

    function bodyRows(root) {
        return Array.prototype.slice.call(root.querySelectorAll('.next-table-body tr'))
            .filter(function (tr) {
                if (tr.closest('#hep-history')) return false;
                if (tr.querySelector('th')) return false;
                if (tr.querySelector('.next-table-empty')) return false;
                return tr.querySelectorAll('td').length > 0;
            });
    }

    // ====== 原生筛选（拣货人员 / 对应滑道，本地过滤 DOM 行） ======
    // 原生输入框是 React 受控组件：直接改 .value 不会更新它的内部 state，
    // 下一次渲染会把旧值写回 DOM（表现为「清空后一闪又恢复」）。
    // 必须调用原型上的 value setter 绕过 React 的 value tracker，再派发 input 事件。
    function setNativeInputValue(el, val) {
        if (!el) return;
        const doc = el.ownerDocument || document;
        const win = doc.defaultView || window;
        let done = false;
        try {
            const proto = win.HTMLInputElement && win.HTMLInputElement.prototype;
            const desc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
            if (desc && desc.set) {
                desc.set.call(el, val);
                done = true;
            }
        } catch (e) { /* 退回直接赋值 */ }
        if (!done) el.value = val;
        try {
            el.dispatchEvent(new win.Event('input', { bubbles: true }));
        } catch (e) {
            try {
                const ev = doc.createEvent('Event');
                ev.initEvent('input', true, false);
                el.dispatchEvent(ev);
            } catch (e2) { /* 忽略 */ }
        }
    }

    // 筛选框的悬停 / 聚焦配色（固定色，与工作台其它控件区分开）
    const FIELD_ACTIVE_COLOR = '#42A2FD';
    const FIELD_ACTIVE_RING = 'rgba(66,162,253,.22)';

    function injectFilters(root) {
        // 关掉「人员/滑道筛选」：撤掉已注入的筛选框，交回原生筛选
        if (!state.options.filters) {
            const old = root.querySelector('.hep-fields');
            if (old && old.parentNode) old.parentNode.removeChild(old);
            return;
        }
        if (root.querySelector('.hep-fields')) return;
        const dur = root.querySelector('input[placeholder="请输入整数"]');
        if (!dur) return;
        // 找到「时长输入框」所在的表单项，插到其后紧跟的「分钟」标签之后，避免打断原生分组
        let item = dur;
        while (item && item.parentElement && String(item.className).indexOf('Item-') < 0) {
            item = item.parentElement;
        }
        let anchor = item;
        if (item && item.nextElementSibling && txt(item.nextElementSibling) === '分钟') {
            anchor = item.nextElementSibling;
        }
        // 复用原生「批次/波次单号」输入框（页面上已有 #filterBatchOrderNo，不再重复造一个）
        const nativeOrder = root.querySelector('#filterBatchOrderNo') ||
            Array.prototype.slice.call(root.querySelectorAll('input')).filter(function (el) {
                const ph = String(el.getAttribute('placeholder') || '').replace(/\s+/g, '');
                return ph.indexOf('批次/波次单号') >= 0;
            })[0] || null;
        state.gapsKey = '';
        const holder = document.createElement('span');
        holder.className = 'hep-fields';
        holder.innerHTML =
            '<input class="hep-input" id="hep-picker" placeholder="拣货员" title="支持中文姓名或拼音：首字母 yjc / 全拼 yangjiachen / 混合 yangjc" autocomplete="off">' +
            '<input class="hep-input" id="hep-packer" placeholder="打包人" title="支持中文姓名或拼音：首字母 yjc / 全拼 yangjiachen / 混合 yangjc" autocomplete="off">' +
            (nativeOrder ? '' : '<input class="hep-input" id="hep-order-no" placeholder="批次/波次单号" autocomplete="off" data-hep-width="132">') +
            '<input class="hep-input" id="hep-tunnel" placeholder="对应滑道" autocomplete="off">' +
            '<span class="hep-container-wrap" title="容器号固定以 X 开头，只需输入 X 后面的部分">' +
                '<input class="hep-input" id="hep-container" placeholder="容器尾号" autocomplete="off" data-hep-width="104">' +
            '</span>' +
            '<span class="hep-item-wrap" title="输入商品编码或名称，查出包含该商品的批次并筛选表格（查 UMS 商品库 / 拣货单接口）">' +
                '<input class="hep-input" id="hep-item" placeholder="商品编码/名称" autocomplete="off" data-hep-width="132">' +
                '<button type="button" class="hep-clear-btn hep-item-btn" id="hep-item-btn">查</button>' +
                '<div class="hep-item-suggest" id="hep-item-suggest" style="display:none"></div>' +
            '</span>' +
            '<button type="button" class="hep-clear-btn" id="hep-clear-filter">清空筛选</button>';
        if (anchor && anchor.parentNode) {
            anchor.parentNode.insertBefore(holder, anchor.nextSibling);
        } else {
            return;
        }
        const picker = holder.querySelector('#hep-picker');
        const packer = holder.querySelector('#hep-packer');
        const orderNo = nativeOrder || holder.querySelector('#hep-order-no');
        const tunnel = holder.querySelector('#hep-tunnel');
        const container = holder.querySelector('#hep-container');
        picker.value = state.picker;
        packer.value = state.packer;
        if (nativeOrder) state.orderNo = orderNo.value || '';
        else orderNo.value = state.orderNo;
        tunnel.value = state.tunnel;
        if (container) container.value = state.container || '';
        const itemInput = holder.querySelector('#hep-item');
        const itemBtn = holder.querySelector('#hep-item-btn');
        if (itemInput) itemInput.value = state.skuItem || '';
        const onFilterInput = function (el, key) {
            return function () {
                state[key] = el.value;
                state.historyPage = 1;
                syncClearBtn(cardRoot());   // 任意筛选框有内容就高亮「清空筛选」
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            };
        };
        picker.addEventListener('input', onFilterInput(picker, 'picker'));
        packer.addEventListener('input', onFilterInput(packer, 'packer'));
        orderNo.addEventListener('input', onFilterInput(orderNo, 'orderNo'));
        tunnel.addEventListener('input', onFilterInput(tunnel, 'tunnel'));
        if (container) {
            container.addEventListener('input', function () {
                const raw = String(container.value || '');
                const stripped = raw.replace(/^[xX]+/, '');   // 前缀 X 由控件固定显示，输入不用打
                if (stripped !== raw) container.value = stripped;
                state.container = stripped;
                state.historyPage = 1;
                syncClearBtn(cardRoot());
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            });
        }
        if (itemInput) {
            itemInput.addEventListener('keydown', function (e) {
                if (e.key === 'Escape') { hideItemSuggest(); return; }
                if (e.key !== 'Enter') return;
                e.preventDefault();
                const box = document.getElementById('hep-item-suggest');
                const open = box && box.style.display !== 'none';
                const pick = open ? suggestPick(String(itemInput.value || '').trim()) : null;
                if (pick) {
                    itemInput.value = pick.code;
                    state.skuItem = pick.code;
                    hideItemSuggest();
                    queryBatchesForItem(pick.code, pick.name || '');
                    return;
                }
                querySkuItem();
            });
            // 清空商品框后（不点查）不改变已生效的筛选，点「清空筛选」或重新查才生效
            itemInput.addEventListener('input', function () {
                state.skuItem = itemInput.value.trim();
                syncClearBtn(cardRoot());
                const q = state.skuItem;
                if (state.skuSuggestTimer) clearTimeout(state.skuSuggestTimer);
                if (q.length < 2) { hideItemSuggest(); return; }
                state.skuSuggestTimer = setTimeout(function () { loadItemSuggest(q); }, 300);
            });
            itemInput.addEventListener('blur', function () { setTimeout(hideItemSuggest, 180); });
            const itemSuggest = holder.querySelector('#hep-item-suggest');
            if (itemSuggest) {
                itemSuggest.addEventListener('mousedown', function (e) {
                    const row = e.target && e.target.closest ? e.target.closest('.hep-item-suggest-row') : null;
                    if (!row) return;
                    e.preventDefault();
                    const code = row.getAttribute('data-code');
                    const idx = parseInt(row.getAttribute('data-idx'), 10);
                    const pick = (state.skuSuggestItems || [])[isNaN(idx) ? 0 : idx];
                    if (!code) return;
                    itemInput.value = code;
                    state.skuItem = code;
                    hideItemSuggest();
                    syncClearBtn(cardRoot());
                    queryBatchesForItem(code, (pick && pick.name) || '');
                });
            }
        }
        if (itemBtn) itemBtn.addEventListener('click', function (e) { e.preventDefault(); querySkuItem(); });
        // 清空筛选：所有条件一起重置，并重新拉取历史批次
        const clearBtn = holder.querySelector('#hep-clear-filter');
        if (clearBtn) {
            clearBtn.addEventListener('click', function (e) {
                e.preventDefault();
                picker.value = '';
                packer.value = '';
                // 原生「批次/波次单号」由 React 受控：必须走 setter + input 事件，
                // 否则 React 下次渲染会把旧值写回来（清空后又被恢复）
                if (nativeOrder) setNativeInputValue(nativeOrder, '');
                else orderNo.value = '';
                tunnel.value = '';
                if (container) container.value = '';
                if (itemInput) itemInput.value = '';
                state.picker = '';
                state.packer = '';
                state.orderNo = '';
                state.tunnel = '';
                state.container = '';
                state.skuItem = '';
                hideItemSuggest();
                state.skuAt = 0;
                state.skuShowResult = false;
                if (state.skuResetTimer) { clearTimeout(state.skuResetTimer); state.skuResetTimer = null; }
                state.skuSet = null;
                state.skuCount = 0;
                state.skuWaves = [];
                state.skuError = '';
                state.historyPage = 1;
                syncClearBtn(cardRoot());
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            });
        }
        syncItemBtnStyle(cardRoot());
        // 悬停 / 聚焦：仅当前框高亮（与原生输入框一致）；原生的单号框保持原生样式
        [picker, packer, tunnel, container].filter(Boolean).concat(nativeOrder ? [] : [orderNo]).forEach(function (el) {
            // 悬停 / 聚焦：统一用 #42A2FD（行内 !important，压得住宿主页面样式）
            const applyState = function () {
                el.style.setProperty('border-color', FIELD_ACTIVE_COLOR, 'important');
                el.style.setProperty('box-shadow', '0 0 0 2px ' + FIELD_ACTIVE_RING, 'important');
            };
            const resetState = function () {
                el.style.removeProperty('border-color');
                el.style.removeProperty('box-shadow');
                if (inputBaseBorderColor) el.style.borderColor = inputBaseBorderColor;
                if (inputBaseShadow) el.style.boxShadow = inputBaseShadow;
            };
            el.addEventListener('mouseenter', function () { el.dataset.hepHover = '1'; applyState(); });
            el.addEventListener('mouseleave', function () {
                el.removeAttribute('data-hep-hover');
                if (document.activeElement !== el) resetState();
            });
            el.addEventListener('focus', function () { applyState(); });
            el.addEventListener('blur', function () {
                if (!el.dataset.hepHover) resetState();
            });
        });
        applyNativeInputStyle(root);
        applyNativeButtonStyle(root);
        unifyFieldGaps(root);
    }

    // ====== 统一筛选行间距 ======
    // 目标：[拣货员][打包人][对应滑道][清空筛选][查询] 五个控件等距（FIELD_GAP）。
    // 组内间距由 .hep-fields 的 gap 保证；组与左右原生元素之间的实际间隙来源不确定
    // （可能是原生 margin，也可能是父级 flex gap），这里按实测几何反推需要补/减多少，
    // 反复执行会自我校正，不会累积漂移。
    const FIELD_GAP = 8;
    function unifyFieldGaps(root) {
        const scope = root || document;
        if (!scope || !scope.querySelector) return;
        const holder = scope.querySelector('.hep-fields') || (document.querySelector ? document.querySelector('.hep-fields') : null);
        if (!holder || !holder.parentElement) return;
        const kids = Array.prototype.slice.call(holder.querySelectorAll('.hep-input, .hep-clear-btn, .hep-item-btn'));
        if (!kids.length) return;
        // 收敛锁：视口宽度 / 控件数量 / 主题都没变时，说明上一轮已经校平，直接跳过全部布局读取
        const gapsKey = window.innerWidth + '|' + kids.length + '|' + (state.dark ? 'd' : 'l');
        if (state.gapsKey === gapsKey) return;
        syncItemBtnStyle(scope);
        const rect = function (el) {
            try { return el.getBoundingClientRect(); } catch (e) { return null; }
        };
        const first = kids[0], last = kids[kids.length - 1];
        const rf = rect(first), rl = rect(last);
        if (!rf || !rl) return;
        // 左邻：holder 之前最近一个可见兄弟
        let prev = null;
        for (let el = holder.previousElementSibling; el; el = el.previousElementSibling) {
            const r = rect(el);
            if (r && r.width > 1 && r.height > 1) { prev = el; break; }
        }
        // 右邻：原生「查询」按钮（可能不在同一个父级下，按文本在整个卡片里找）
        let next = null;
        const buttons = scope.querySelectorAll('button');
        for (let i = 0; i < buttons.length; i++) {
            const b = buttons[i];
            if (b.closest && b.closest('.hep-fields')) continue;
            if (String(txt(b)).replace(/\s+/g, '') !== '查询') continue;
            const r = rect(b);
            if (r && r.width > 1 && r.height > 1) { next = b; break; }
        }
        const cs = getComputedStyle(holder);
        const curMl = parseFloat(cs.marginLeft) || 0;
        const curMr = parseFloat(cs.marginRight) || 0;
        let ml = curMl, mr = curMr;
        const rp = prev ? rect(prev) : null;
        const rn = next ? rect(next) : null;
        // 实测间隙与目标间隙的差值，直接用 margin 补上（margin 与间隙 1:1）
        if (rp && rp.right > 0) ml += (rp.right + FIELD_GAP) - rf.left;
        if (rn && rn.left > 0) mr += (rl.right + FIELD_GAP) - rn.left;
        // 限制在合理区间，避免原生布局异常时把整行拉坏
        ml = Math.max(-40, Math.min(48, Math.round(ml)));
        mr = Math.max(-40, Math.min(48, Math.round(mr)));
        if (Math.abs(ml - curMl) >= 1) holder.style.marginLeft = ml + 'px';
        if (Math.abs(mr - curMr) >= 1) holder.style.marginRight = mr + 'px';
        if (cs.gap !== FIELD_GAP + 'px') holder.style.gap = FIELD_GAP + 'px';
        if (rp && rn) state.gapsKey = gapsKey;   // 两端都量到了才算锁定，否则下轮重试
    }

    // ====== 筛选命中高亮 ======
    // 优先用 CSS Custom Highlight API（不改 React 管理的 DOM，最安全）；
    // 不支持时退回给命中的单元格加类（只加 class，不动文本节点）。
    const HIT_HL = 'hep-filter-hit';

    function clearFilterHighlight(root) {
        try {
            if (window.CSS && CSS.highlights) CSS.highlights.delete(HIT_HL);
        } catch (e) { /* 忽略 */ }
        if (!root) return;
        Array.prototype.forEach.call(root.querySelectorAll('td.hep-hit-cell'), function (td) {
            td.classList.remove('hep-hit-cell');
        });
    }

    // targets: [{ term / pinyin / digits / wholeText, idx: [列号...] }]
    function applyFilterHighlight(root, targets) {
    clearFilterHighlight(root);
    if (!targets || !targets.length) return;
    const useApi = !!(window.CSS && CSS.highlights && typeof Highlight === 'function');
    const ranges = [];

    const hitAt = function (td, node, start, len) {
        if (useApi) {
            try {
                const r = document.createRange();
                r.setStart(node, start);
                r.setEnd(node, start + len);
                ranges.push(r);
            } catch (e) { /* 忽略 */ }
        } else if (td) {
            td.classList.add('hep-hit-cell');
        }
    };

    // 单个文本节点里按模式找命中段
    const scanNode = function (td, node, item) {
        const text = String(node.nodeValue || '');
        if (!text) return;
        if (item.wholeText) {                 // 整段文字（时长值等短字段）
            if (text.trim()) hitAt(td, node, 0, text.length);
            return;
        }
        if (item.pinyin) {                    // 拼音姓名：命中「杨嘉晨」这一小段
            const re = /[\u4e00-\u9fff]+/g;
            let m;
            while ((m = re.exec(text))) {
                if (pyMatch(m[0], item.pinyin)) hitAt(td, node, m.index, m[0].length);
            }
            return;
        }
        if (item.digits) {                    // 容器尾号：X000746 里的「000746」
            const re = /[0-9]+/g;
            let m;
            while ((m = re.exec(text))) {
                const norm = m[0].replace(/^0+/, '');
                if (norm && (norm.indexOf(item.digits) >= 0 || item.digits.indexOf(norm) >= 0)) {
                    hitAt(td, node, m.index, m[0].length);
                }
            }
            return;
        }
        const term = String(item.term || '').toLowerCase();
        if (!term) return;
        const lower = text.toLowerCase();
        let from = 0, at;
        while ((at = lower.indexOf(term, from)) >= 0) {
            hitAt(td, node, at, term.length);
            from = at + term.length;
        }
    };

    bodyRows(root).forEach(function (tr) {
        if (tr.style.display === 'none') return;
        const tds = tr.querySelectorAll('td');
        targets.forEach(function (item) {
            if (!item || !item.idx || !item.idx.length) return;
            item.idx.forEach(function (ci) {
                const td = tds[ci];
                if (!td) return;
                const walker = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, null);
                let node;
                while ((node = walker.nextNode())) scanNode(td, node, item);
            });
        });
    });
    if (!useApi || !ranges.length) return;
    try { CSS.highlights.set(HIT_HL, new Highlight(...ranges)); } catch (e) { /* 忽略 */ }
}

    
/* ===== 姓名拼音（首字母 / 全拼 / 混合，如 yjc、yangjiachen、yangjc 都能匹配「杨嘉晨」）===== */

const PY_BASE = 0x4E00;
// 每个码位一个不带声调的拼音音节（'|' 分隔，空 = 无读音），覆盖 CJK 基本区
const PY_SYL_RAW = 'yi|ding|kao|qi|shang|xia|han|wan|zhang|san|shang|xia|ji|bu|yu|mian|gai|chou|chou|zhuan|qie|pi|shi|shi|qiu|bing|ye|cong|dong|si|cheng|diu|qiu|liang|diu|you|liang|yan|bing|sang|gun|jiu|ge|ya|qiang|zhong|ji|jie|feng|guan|chuan|chan|lin|zhuo|zhu|ba|wan|dan|wei|zhu|jing|li|ju|pie|fu|yi|yi|nai|wu|jiu|jiu|tuo|me|yi|yi|zhi|wu|zha|hu|fa|le|yin|ping|pang|qiao|hu|guai|cheng|cheng|yi|yin|ya|mie|jiu|qi|ye|xi|xiang|gai|jiu|xia|hu|shu|dou|shi|ji|nang|jia|ju|shi|mao|hu|mai|luan|zi|ru|xue|yan|fu|sha|na|gan|suo|yu|cui|zhe|qian|zhi|gui|gan|luan|lin|yi|jue|le|ma|yu|zheng|shi|shi|er|chu|yu|kui|yu|yun|hu|qi|wu|jing|si|sui|gen|gen|ya|xie|ya|qi|ya|ji|tou|wang|kang|da|jiao|hai|yi|chan|heng|mu|ye|xiang|jing|ting|liang|xiang|jing|ye|qin|bo|you|xie|dan|lian|duo|wei|ren|ren|ji|ji|wang|yi|shen|ren|le|ding|ze|jin|pu|chou|ba|zhang|jin|jie|bing|reng|cong|fo|san|lun|bing|cang|zai|shi|ta|zhang|fu|xian|xian|tuo|hong|tong|ren|qian|gan|ge|bo|dai|ling|yi|chao|chang|sa|chang|yi|mu|men|ren|fan|chao|yang|qian|zhong|pi|wo|wu|jian|jia|yao|feng|cang|ren|wang|fen|di|fang|zhong|qi|pei|yu|diao|dun|wu|yi|xin|kang|yi|ji|ai|wu|ji|fu|fa|xiu|jin|pi|dan|fu|tang|zhong|you|huo|hui|yu|cui|yun|san|wei|chuan|che|ya|qian|shang|chang|lun|cang|xun|xin|wei|zhu|ze|xian|nu|bo|gu|ni|ni|xie|ban|xu|ling|zhou|shen|qu|ci|beng|shi|ga|pi|yi|si|yi|zheng|dian|han|mai|dan|zhu|bu|qu|bi|zhao|ci|wei|di|zhu|zuo|you|yang|ti|zhan|he|bi|tuo|she|yu|yi|fu|zuo|gou|ning|tong|ni|xian|qu|yong|wa|qian|shi|ka|bao|pei|hui|he|lao|xiang|ge|yang|bai|fa|ming|jia|er|bing|ji|hen|huo|gui|quan|tiao|jiao|ci|yi|shi|xing|shen|tuo|kan|zhi|gai|lai|yi|chi|kua|guang|li|yin|shi|mi|zhu|xu|you|an|lu|mou|er|lun|dong|cha|chi|xun|gong|zhou|yi|ru|cun|xia|si|dai|lv|ta|jiao|zhen|ce|qiao|kuai|chai|ning|nong|jin|wu|hou|jiong|cheng|zhen|zuo|chou|qin|lv|ju|shu|ting|shen|tui|bo|nan|xiao|bian|tui|yu|xi|cu|e|qiu|xu|guang|ku|wu|jun|yi|fu|liang|zu|qiao|li|yong|hun|jing|qian|san|pei|su|fu|xi|li|fu|ping|bao|yu|qi|xia|xin|xiu|yu|di|che|chou|zhi|yan|lia|li|lai|si|jian|xiu|fu|huo|ju|xiao|pai|jian|biao|chu|fei|feng|ya|an|bei|yu|xin|bi|hu|chang|zhi|bing|jiu|yao|cui|lia|wan|lai|cang|zong|ge|guan|bei|tian|shu|shu|men|dao|tan|jue|chui|xing|peng|tang|hou|yi|qi|ti|gan|jing|jie|sui|chang|jie|fang|zhi|kong|juan|zong|ju|qian|ni|lun|zhuo|wo|luo|song|leng|hun|dong|zi|ben|wu|ju|nai|cai|jian|zhai|ye|zhi|sha|qing|ning|ying|cheng|qian|yan|ruan|zhong|chun|jia|ji|wei|yu|bing|ruo|ti|wei|pian|yan|feng|tang|wo|e|xie|che|sheng|kan|di|zuo|cha|ting|bei|xie|huang|yao|zhan|chou|yan|you|jian|xu|zha|ci|fu|bi|zhi|zong|mian|ji|yi|xie|xun|cai|duan|ce|zhen|ou|tou|tou|bei|za|lou|jie|wei|fen|chang|gui|sou|zhi|su|xia|fu|yuan|rong|li|nu|yun|jiang|ma|bang|dian|tang|hao|jie|xi|shan|qian|jue|cang|chu|san|bei|xiao|yong|yao|tan|suo|yang|fa|bing|jia|dai|zai|tang|gu|bin|chu|nuo|can|lei|cui|yong|zao|zong|beng|song|ao|chuan|yu|zhai|zu|shang|chuang|jing|chi|sha|han|zhang|qing|yan|di|xie|lou|bei|piao|jin|lian|lu|man|qian|xian|tan|ying|dong|zhuan|xiang|shan|qiao|jiong|tui|zun|pu|xi|lao|chang|guang|liao|qi|cheng|chan|wei|ji|bo|hui|chuan|tie|dan|jiao|jiu|seng|fen|xian|ju|e|jiao|jian|tong|lin|bo|gu|xian|su|xian|jiang|min|ye|jin|jia|qiao|pi|feng|zhou|ai|sai|yi|jun|nong|chan|yi|dang|jing|xuan|kuai|jian|chu|dan|jiao|sha|zai|can|bin|an|ru|tai|chou|chai|lan|ni|jin|qian|meng|wu|ning|qiong|ni|chang|lie|lei|lv|kuang|bao|yu|biao|zan|zhi|si|you|hao|qing|chen|li|teng|wei|long|chu|chan|rang|shu|hui|li|luo|zan|nuo|tang|yan|lei|nang|er|wu|yun|zan|yuan|xiong|chong|zhao|xiong|xian|guang|dui|ke|dui|mian|tu|chang|er|dui|er|jin|tu|si|yan|yan|shi||dang|qian|dou|fen|mao|shen|dou||jing|li|huang|ru|wang|nei|quan|liang|yu|ba|gong|liu|xi|han|lan|gong|tian|guan|xing|bing|qi|ju|dian|zi|fen|yang|jian|shou|ji|yi|ji|chan|jiong|mao|ran|nei|yuan|mao|gang|ran|ce|jiong|ce|zai|gua|jiong|mao|zhou|mao|gou|xu|mian|mi|rong|yin|xie|kan|jun|nong|yi|mi|shi|guan|meng|zhong|ju|yuan|ming|kou|lin|fu|xie|mi|bing|dong|tai|gang|feng|bing|hu|chong|jue|hu|kuang|ye|leng|pan|fu|min|dong|xian|lie|qia|jian|jing|sou|mei|tu|qi|gu|zhun|song|jing|liang|qing|diao|ling|dong|gan|jian|yin|cou|ai|li|chuang|ming|zhun|cui|si|duo|jin|lin|lin|ning|xi|du|ji|fan|fan|fan|feng|ju|chu|zheng|feng|mu|zhi|fu|feng|ping|feng|kai|huang|kai|gan|deng|ping|qian|xiong|kuai|tu|ao|chu|ji|dang|han|han|zao|dao|diao|dao|ren|ren|chuang|fen|qie|yi|ji|kan|qian|cun|chu|wen|ji|dan|xing|hua|wan|jue|li|yue|lie|liu|ze|gang|chuang|fu|chu|qu|diao|shan|min|ling|zhong|pan|bie|jie|jie|pao|li|shan|bie|chan|jing|gua|geng|dao|chuang|kui|ku|duo|er|zhi|shua|quan|sha|ci|ke|jie|gui|ci|gui|kai|duo|ji|ti|jing|lou|luo|ze|yuan|cuo|xue|ke|la|qian|sha|chuang|gua|jian|cuo|li|ti|fei|pou|chan|qi|chuang|zi|gang|wan|bo|ji|duo|qing|shan|du|jian|ji|bo|yan|ju|huo|sheng|jian|duo|duan|wu|gua|fu|sheng|jian|ge|da|kai|chuang|chuan|chan|tuan|lu|li|peng|shan|piao|kou|jiao|gua|qiao|jue|hua|zha|zhuo|lian|ju|pi|liu|gui|jiao|gui|jian|jian|tang|huo|ji|jian|yi|jian|zhi|chan|jian|mo|li|zhu|li|ya|quan|ban|gong|jia|wu|mai|lie|jin|keng|xie|zhi|dong|zhu|nu|jie|qu|shao|yi|zhu|mo|li|jin|lao|lao|juan|kou|yang|wa|xiao|mou|kuang|jie|lie|he|shi|ke|jin|gao|bo|min|chi|lang|yong|yong|mian|ke|xun|juan|qing|lu|bu|meng|chi|lei|kai|mian|dong|xu|xu|kan|wu|yi|xun|weng|sheng|lao|mu|lu|piao|shi|ji|qin|jiang|chao|quan|xiang|yi|jue|fan|juan|tong|ju|dan|xie|mai|xun|xun|lv|li|che|rang|quan|bao|shao|yun|jiu|bao|gou|wu|yun|wen|xiong|gai|gai|bao|cong|yi|xiong|peng|ju|tao|ge|pu|e|pao|fu|gong|da|jiu|gong|bi|hua|bei|nao|shi|fang|jiu|yi|za|jiang|kang|jiang|kuang|hu|xia|qu|fan|gui|qie|zang|kuang|fei|hu|yu|gui|kui|hui|dan|gui|lian|lian|suan|du|jiu|jue|xi|pi|qu|yi|ke|yan|bian|ni|qu|shi|xun|qian|nian|sa|zu|sheng|wu|hui|ban|shi|xi|wan|hua|xie|wan|bei|zu|zhuo|xie|dan|mai|nan|dan|ji|bo|shuai|bo|kuang|bian|bu|zhan|ka|lu|you|lu|xi|gua|wo|xie|jie|jie|wei|ang|qiong|zhi|mao|yin|wei|shao|ji|que|luan|chi|juan|xie|xu|jin|que|wu|ji|e|qing|xi|san|chang|wei|e|ting|li|zhe|han|li|ya|ya|yan|she|di|zha|pang|ya|qie|ya|zhi|ce|pang|ti|li|she|hou|ting|zui|cuo|fei|yuan|ce|yuan|xiang|yan|li|jue|sha|dian|chu|jiu|jin|ao|gui|yan|si|li|chang|lan|li|yan|yan|yuan|si|gong|lin|rou|qu|qu|er|lei|du|xian|zhuan|san|can|can|can|can|ai|dai|you|cha|ji|you|shuang|fan|shou|guai|ba|fa|ruo|shi|shu|zhuo|qu|shou|bian|xu|jia|pan|sou|ji|wei|sou|die|rui|cong|kou|gu|ju|ling|gua|dao|kou|zhi|jiao|zhao|ba|ding|ke|tai|chi|shi|you|qiu|po|ye|hao|si|tan|chi|le|diao|ji|liao|hong|mie|xu|mang|chi|ge|xuan|yao|zi|he|ji|diao|cun|tong|ming|hou|li|tu|xiang|zha|xia|ye|lv|ya|ma|ou|huo|yi|jun|chou|lin|tun|yin|fei|bi|qin|qin|jie|bu|fou|ba|dun|fen|e|han|ting|keng|shun|qi|hong|zhi|yin|wu|wu|chao|na|xue|xi|chui|dou|wen|hou|hong|wu|gao|ya|jun|lv|e|ge|mei|dai|qi|cheng|wu|gao|fu|jiao|hong|chi|sheng|na|tun|wu|yi|dai|ou|li|bei|yuan|guo|wen|qiang|wu|e|shi|juan|pen|wen|ne|m|ling|ran|you|di|zhou|shi|zhou|tie|xi|yi|qi|ping|zi|gu|ci|wei|xu|he|nao|ga|pei|yi|xiao|shen|hu|ming|da|qu|ju|gan|za|tuo|duo|pou|pao|bie|fu|yang|he|za|he|hai|jiu|yong|fu|da|zhou|wa|ka|gu|ka|zuo|bu|long|dong|ning|ta|si|xian|huo|qi|er|e|guang|zha|xi|yi|lie|zi|mie|mi|zhi|yao|ji|zhou|ge|shu|zan|xiao|ke|hui|kua|huai|tao|xian|e|xuan|xiu|guo|yan|lao|yi|ai|pin|shen|tong|hong|xiong|duo|wa|ha|zai|you|die|pai|xiang|ai|gen|kuang|ya|da|xiao|bi|hui|nian|hua|xing|kuai|duo|fen|ji|nong|mou|yo|hao|yuan|long|pou|mang|ge|o|chi|shao|li|na|zu|he|ku|xiao|xian|lao|bo|zhe|zha|liang|ba|mie|lie|sui|fu|bu|han|heng|geng|shuo|ge|you|yan|gu|gu|bei|han|suo|chun|yi|ai|jia|tu|xian|wan|li|xi|tang|zuo|qiu|che|wu|zao|ya|dou|qi|di|qin|ma|mo|gong|dou|qu|lao|liang|suo|zao|huan|lang|sha|ji|zu|wo|feng|jin|hu|qi|shou|wei|shua|chang|er|li|qiang|an|ze|yo|nian|yu|tian|lai|sha|xi|tuo|hu|ai|zhao|nou|ken|zhuo|zhuo|shang|di|heng|lin|a|cai|xiang|tun|wu|wen|cui|sha|gu|qi|qi|tao|dan|dan|ye|zi|bi|cui|chuai|he|ya|qi|zhe|fei|liang|xian|pi|sha|la|ze|ying|gua|pa|zhe|se|zhuan|nie|guo|luo|yan|di|quan|chan|bo|ding|lang|xiao|ju|tang|chi|ti|an|jiu|dan|ka|yong|wei|nan|shan|yu|zhe|la|jie|hou|han|die|zhou|chai|wai|nuo|yu|yin|za|yao|o|mian|hu|yun|chuan|hui|huan|huan|xi|he|ji|kui|zhong|wei|sha|xu|huang|duo|nie|xuan|liang|yu|sang|chi|qiao|yan|dan|pen|can|li|yo|zha|wei|miao|ying|pen|bu|kui|xi|yu|jie|lou|ku|zao|hu|ti|yao|he|a|xiu|qiang|se|yong|su|hong|xie|ai|suo|ma|cha|hai|ke|da|sang|chen|ru|sou|wa|ji|pang|wu|qian|shi|ge|zi|jie|lao|weng|wa|si|chi|hao|suo||hai|suo|qin|nie|he|zhi|sai|n|ge|na|die|ai|qiang|tong|bi|ao|ao|lian|zui|zhe|mo|sou|sou|tan|di|qi|jiao|chong|jiao|kai|tan|shan|cao|jia|ai|xiao|piao|lou|ga|gu|xiao|hu|hui|guo|ou|xian|ze|chang|xu|po|de|ma|ma|hu|lei|du|ga|tang|ye|beng|ying|sai|jiao|mi|xiao|hua|mai|ran|chuai|peng|lao|xiao|ji|zhu|chao|kui|zui|xiao|si|hao|fu|liao|qiao|xi|chu|chan|dan|hei|xun|e|zun|fan|chi|hui|zan|chuang|cu|dan|yu|tun|ceng|jiao|ye|xi|qi|hao|lian|xu|deng|hui|yin|pu|jue|qin|xun|nie|lu|si|yan|ying|da|zhan|o|zhou|jin|nong|yue|xie|qi|e|zao|yi|shi|jiao|yuan|ai|yong|jue|kuai|yu|pen|dao|ga|hm|dun|dang|xin|sai|pi|pi|yin|zui|ning|di|lan|ta|huo|ru|hao|xia|ye|duo|pi|chou|ji|jin|hao|ti|chang|xun|me|ca|ti|lu|hui|bo|you|nie|yin|hu|me|hong|zhe|li|liu|hai|nang|xiao|mo|yan|li|lu|long|mo|dan|chen|pin|pi|xiang|huo|mo|xi|duo|ku|yan|chan|ying|rang|dian|la|ta|xiao|jue|chuo|huan|huo|zhuan|nie|xiao|ca|li|chan|chai|li|yi|luo|nang|za|su|xi|zen|jian|za|zhu|lan|nie|nang|lan|lo|wei|hui|yin|qiu|si|nin|jian|hui|xin|yin|nan|tuan|tuan|dun|kang|yuan|jiong|pian|yun|cong|hu|hui|yuan|e|guo|kun|cong|tong|tu|wei|lun|guo|qun|ri|ling|gu|guo|tai|guo|tu|you|guo|yin|hun|pu|yu|han|yuan|lun|quan|yu|qing|guo|chuan|wei|yuan|quan|ku|pu|yuan|yuan|ya|tu|tu|tu|tuan|lve|hui|yi|huan|luan|luan|tu|ya|tu|ting|sheng|pu|lu|kuai|ya|zai|wei|ge|yu|wu|gui|pi|yi|di|qian|qian|zhen|zhuo|dang|qia|xia|shan|kuang|chang|qi|nie|mo|ji|jia|zhi|zhi|ban|xun|yi|qin|mei|jun|rong|tun|fang|ben|ben|tan|kan|huai|zuo|keng|bi|jing|di|jing|ji|kuai|di|jing|jian|tan|li|ba|wu|fen|zhui|po|ban|tang|kun|qu|tan|zhi|tuo|gan|ping|dian|gua|ni|tai|pi|jiong|yang|fo|ao|lu|qiu|mu|ke|gou|xue|ba|chi|che|ling|zhu|fu|hu|zhi|chui|la|long|long|lu|ao|dai|pao|min|xing|dong|ji|he|lv|ci|chi|lei|gai|yin|hou|dui|zhao|fu|guang|yao|duo|duo|gui|cha|yang|yin|fa|gou|yuan|die|xie|ken|shang|shou|e|bing|dian|hong|ya|kua|da|ka|dang|kai|hang|nao|an|xing|xian|yuan|bang|fu|ba|yi|yin|han|xu|chui|qin|geng|ai|beng|fang|que|yong|jun|jia|di|mai|lang|juan|cheng|shan|jin|zhe|lie|lie|pu|cheng|hua|bu|shi|xun|guo|jiong|ye|nian|di|yu|bu|ya|quan|sui|pi|qing|wan|ju|lun|zheng|kong|chong|dong|dai|tan|an|cai|chu|beng|kan|zhi|duo|yi|zhi|yi|pei|ji|zhun|qi|sao|ju|ni|ku|ke|tang|kun|ni|jian|dui|jin|gang|yu|e|peng|gu|tu|leng|fang|ya|qian|kun|an|shen|duo|nao|tu|cheng|yin|hun|bi|lian|guo|die|zhuan|hou|bao|bao|yu|di|mao|jie|ruan|ye|geng|kan|zong|yu|huang|e|yao|yan|bao|ci|mei|chang|du|tuo|yin|feng|zhong|jie|jin|heng|gang|chun|jian|ping|lei|xiang|huang|leng|duan|wan|xuan|ji|ji|kuai|ying|ta|cheng|yong|kai|su|su|shi|mi|ta|weng|cheng|tu|tang|que|zhong|li|zhong|bang|sai|zang|dui|tian|wu|zheng|xun|ge|zhen|ai|gong|yan|kan|tian|yuan|wen|xie|liu|hai|lang|chang|peng|beng|chen|lu|lu|ou|qian|mei|mo|zhuan|shuang|shu|lou|chi|man|biao|jing|ce|shu|zhi|zhang|kan|yong|dian|chen|zhi|xi|guo|qiang|jin|di|shang|mu|cui|yan|ta|zeng|qian|qiang|liang|wei|zhui|qiao|zeng|xu|shan|shan|ba|pu|kuai|dong|fan|que|mo|dun|dun|zun|di|sheng|duo|duo|tan|deng|mu|fen|huang|tan|da|ye|zhu|jian|ao|qiang|ji|qiao|ken|yi|pi|bi|dian|jiang|ye|yong|xue|tan|lan|ju|huai|dang|rang|qian|xun|xian|xi|he|ai|ya|dao|hao|ruan|jin|lei|kuang|lu|yan|tan|wei|huai|long|long|rui|li|lin|rang|chan|xun|yan|lei|ba|wan|shi|ren|san|zhuang|zhuang|sheng|yi|mai|ke|zhu|zhuang|hu|hu|kun|yi|hu|xu|kun|shou|mang|zun|shou|yi|zhi|gu|chu|jiang|feng|bei|zhai|bian|sui|qun|ling|fu|cuo|xia|xiong|xie|nao|xia|kui|xi|wai|yuan|mao|su|duo|duo|ye|qing|wai|gou|gou|qi|meng|meng|yin|huo|chen|da|ze|tian|tai|fu|guai|yao|yang|hang|gao|shi|tao|tai|tou|yan|bi|yi|kua|jia|duo|hua|kuang|yun|jia|ba|en|lian|huan|di|yan|pao|juan|qi|nai|feng|xie|fen|dian|quan|kui|zou|huan|qi|kai|zha|ben|yi|jiang|tao|zang|ben|xi|huang|fei|diao|xun|beng|dian|ao|she|weng|ha|ao|wu|ao|jiang|lian|duo|yun|jiang|shi|fen|huo|bi|luan|duo|nv|nu|ding|nai|qian|jian|ta|jiu|nuan|cha|hao|xian|fan|ji|shuo|ru|fei|wang|hong|zhuang|fu|ma|dan|ren|fu|jing|yan|hai|wen|zhong|pa|du|ji|keng|zhong|yao|jin|yun|miao|fou|chi|yue|zhuang|niu|yan|na|xin|fen|bi|yu|tuo|feng|wan|fang|wu|yu|gui|du|ba|ni|zhou|zhuo|zhao|da|ni|yuan|tou|xian|zhi|e|mei|mo|qi|bi|shen|qie|e|he|xu|fa|zheng|min|ban|mu|fu|ling|zi|zi|shi|ran|shan|yang|man|jie|gu|si|xing|wei|zi|ju|shan|pin|ren|yao|dong|jiang|shu|ji|gai|xiang|hua|juan|jiao|gou|lao|jian|jian|yi|nian|zhi|ji|ji|xian|heng|guang|jun|kua|yan|ming|lie|pei|e|you|yan|cha|shen|yin|shi|gui|quan|zi|song|wei|hong|wa|lou|ya|rao|jiao|luan|ping|xian|shao|li|cheng|xie|mang|fu|suo|mei|wei|ke|chuo|chuo|ting|niang|xing|nan|yu|na|pou|nei|juan|shen|zhi|han|di|zhuang|e|pin|tui|xian|mian|wu|yan|wu|ai|yan|yu|si|yu|wa|li|xian|ju|qu|zhui|qi|xian|zhuo|dong|chang|lu|ai|e|e|lou|mian|cong|pou|ju|po|cai|ling|wan|biao|xiao|shu|qi|hui|fan|wo|rui|tan|fei|fei|jie|tian|ni|quan|jing|hun|jing|qian|dian|xing|hu|wan|lai|bi|yin|chou|chuo|fu|jing|lun|an|lan|kun|yin|ya|ju|li|dian|xian|hua|hua|ying|chan|shen|ting|dang|yao|wu|nan|chuo|jia|tou|xu|yu|wei|di|rou|mei|dan|ruan|qin|hui|wo|qian|chun|miao|fu|jie|duan|yi|zhong|mei|huang|mian|an|ying|xuan|jie|wei|mei|yuan|zheng|qiu|shi|xie|tuo|lian|mao|ran|si|pian|wei|wa|cu|hu|ao|jie|bao|xu|tou|gui|chu|yao|pi|xi|yuan|ying|rong|ru|chi|liu|mei|pan|ao|ma|gou|kui|qin|jia|sao|zhen|yuan|jie|rong|ming|ying|ji|su|niao|xian|tao|pang|lang|nao|bao|ai|pi|pin|yi|piao|yu|lei|xuan|man|yi|zhang|kang|yong|ni|li|di|gui|yan|jin|zhuan|chang|ze|han|nen|lao|mo|zhe|hu|hu|ao|nen|qiang|ma|pie|gu|wu|qiao|tuo|zhan|miao|xian|xian|mo|liao|lian|hua|gui|deng|zhi|xu|yi|hua|xi|kui|rao|xi|yan|chan|jiao|mei|fan|fan|xian|yi|hui|jiao|fu|shi|bi|shan|sui|qiang|lian|huan|xin|niao|dong|yi|can|ai|niang|ning|ma|tiao|chou|jin|ci|yu|pin|rong|ru|nai|yan|tai|ying|qian|niao|yue|ying|mian|bi|ma|shen|xing|ni|du|liu|yuan|lan|yan|shuang|ling|jiao|niang|lan|qian|ying|shuang|hui|quan|mi|li|luan|yan|zhu|lan|zi|jie|jue|jue|kong|yun|ma|zi|cun|sun|fu|bei|zi|xiao|xin|meng|si|tai|bao|ji|gu|nu|xue|you|zhuan|hai|luan|sun|nao|mie|cong|qian|shu|can|ya|zi|ni|fu|zi|li|xue|bo|ru|nai|nie|nie|ying|luan|mian|ning|rong|ta|gui|zhai|qiong|yu|shou|an|tu|song|wan|rou|yao|hong|yi|jing|zhun|mi|zhu|dang|hong|zong|guan|zhou|ding|wan|yi|bao|shi|shi|chong|shen|ke|xuan|shi|you|huan|yi|tiao|shi|xian|gong|cheng|qun|gong|xiao|zai|zha|bao|hai|yan|xiao|jia|shen|chen|rong|huang|mi|kou|kuan|bin|su|cai|zan|ji|yuan|ji|yin|mi|kou|qing|he|zhen|jian|fu|ning|bing|huan|mei|qin|han|yu|shi|ning|jin|ning|zhi|yu|bao|kuan|ning|qin|mo|cha|ju|gua|qin|hu|wu|liao|shi|ning|zhai|shen|wei|xie|kuan|hui|liao|jun|huan|yi|yi|bao|qin|chong|bao|feng|cun|dui|si|xun|dao|lv|dui|shou|po|feng|zhuan|fu|she|ke|jiang|jiang|zhuan|wei|zun|xun|shu|dui|dao|xiao|jie|shao|er|er|er|ga|jian|shu|chen|shang|shang|mo|ga|chang|liao|xian|xian|kun|you|wang|you|liao|liao|yao|mang|wang|wang|wang|ga|yao|duo|kui|zhong|jiu|gan|gu|gan|tui|gan|gan|shi|yin|chi|kao|ni|jin|wei|niao|ju|pi|ceng|xi|bi|ju|jie|tian|qu|ti|jie|wu|diao|shi|shi|ping|ji|xie|zhen|xie|ni|zhan|xi|wei|man|e|lou|ping|ti|fei|shu|xie|tu|lv|lv|xi|ceng|lv|ju|xie|ju|jue|liao|jue|shu|xi|che|tun|ni|shan|wa|xian|li|e|hui|hui|long|yi|qi|ren|wu|han|shen|yu|chu|sui|qi|ren|yue|ban|yao|ang|ya|wu|jie|e|ji|qian|fen|wan|qi|cen|qian|qi|cha|jie|qu|gang|xian|ao|lan|dao|ba|zuo|zuo|yang|ju|gang|ke|gou|xue|po|li|tiao|qu|yan|fu|xiu|jia|ling|tuo|pi|ao|dai|kuang|yue|qu|hu|po|min|an|tiao|ling|chi|ping|dong|han|kui|xiu|mao|tong|xue|yi|bian|he|ba|luo|e|fu|xun|die|lu|en|er|gai|quan|dong|yi|mu|shi|an|wei|huan|zhi|mi|li|ji|tong|wei|you|qia|xia|li|yao|jiao|zheng|luan|jiao|e|e|yu|xie|bu|qiao|qun|feng|feng|nao|li|you|xian|rong|dao|shen|cheng|tu|geng|jun|gao|xia|yin|yu|lang|kan|lao|lai|xian|que|kong|chong|chong|ta|lin|hua|ju|lai|qi|min|kun|kun|zu|gu|cui|ya|ya|gang|lun|lun|leng|jue|duo|zheng|guo|yin|dong|han|zheng|wei|xiao|pi|yan|song|jie|beng|zu|ku|dong|zhan|gu|yin|zi|ze|huang|yu|wai|yang|feng|qiu|yang|ti|yi|zhi|shi|zai|yao|e|zhu|kan|lv|yan|mei|han|ji|ji|huan|ting|sheng|mei|qian|wu|yu|zong|lan|ke|yan|yan|wei|zong|cha|sui|rong|ke|qin|yu|qi|lou|tu|dui|xi|weng|cang|dang|rong|jie|kai|liu|wu|song|qiao|zi|wei|beng|dian|cuo|qian|yong|nie|cuo|ji|shi|ruo|song|zong|jiang|liao|kang|chan|die|cen|ding|tu|lou|zhang|zhan|zhan|ao|cao|qu|qiang|cui|zui|dao|dao|xi|yu|pei|long|xiang|ceng|bo|qin|jiao|yan|lao|zhan|lin|liao|liao|jin|deng|duo|zun|jiao|gui|yao|jiao|yao|jue|zhan|yi|xue|nao|ye|ye|yi|nie|xian|ji|xie|ke|xi|di|ao|zui|wei|yi|rong|dao|ling|jie|yu|yue|yin|ru|jie|li|gui|long|long|dian|rong|xi|ju|chan|ying|kui|yan|wei|nao|quan|chao|cuan|luan|dian|dian|nie|yan|yan|yan|kui|yan|chuan|kuai|chuan|zhou|huang|jing|xun|chao|chao|lie|gong|zuo|qiao|ju|gong|ju|wu|pu|pu|cha|qiu|qiu|ji|yi|si|ba|zhi|zhao|xiang|yi|jin|xun|juan|ba|xun|jin|fu|za|bi|shi|bu|ding|shuai|fan|nie|shi|fen|pa|zhi|xi|hu|dan|wei|zhang|tang|dai|mo|pei|pa|tie|bo|lian|zhi|zhou|bo|zhi|di|mo|yi|yi|ping|qia|juan|ru|shuai|dai|zhen|shui|qiao|zhen|shi|qun|xi|bang|dai|gui|chou|ping|zhang|san|wan|dai|wei|chang|sha|qi|ze|guo|mao|du|hou|zheng|xu|mi|wei|wo|fu|yi|bang|ping|die|gong|pan|huang|tao|mi|jia|teng|hui|zhong|shan|man|mu|biao|guo|ze|mu|bang|zhang|jing|chan|fu|zhi|hu|fan|chuang|bi|bi|zhang|mi|qiao|chan|fen|meng|bang|chou|mie|chu|jie|xian|lan|gan|ping|nian|jian|bing|bing|xing|gan|yao|huan|you|you|ji|guang|pi|ting|ze|guang|zhuang|mo|qing|bi|qin|dun|chuang|gui|ya|bai|jie|xu|lu|wu|zhuang|ku|ying|di|pao|dian|ya|miao|geng|ci|fu|tong|pang|fei|xiang|yi|zhi|tiao|zhi|xiu|du|zuo|xiao|tu|gui|ku|mang|ting|you|bu|bing|cheng|lai|bi|ji|an|shu|kang|yong|tuo|song|shu|qing|yu|yu|miao|sou|ce|xiang|fei|jiu|e|gui|liu|sha|lian|lang|sou|zhi|bu|qing|jiu|jiu|jin|ao|kuo|lou|yin|liao|dai|lu|yi|chu|chan|tu|si|xin|miao|chang|wu|fei|guang|ku|kuai|bi|qiang|xie|lin|lin|liao|lu|ji|ying|xian|ting|yong|li|ting|yin|xun|yan|ting|di|pai|jian|hui|nai|hui|gong|nian|kai|bian|yi|qi|nong|fen|ju|yan|yi|zang|bi|yi|yi|er|san|shi|er|shi|shi|gong|diao|yin|hu|fu|hong|wu|tui|chi|jiang|ba|shen|di|zhang|jue|tao|fu|di|mi|xian|hu|chao|nu|jing|zhen|yi|mi|quan|wan|shao|ruo|xuan|jing|diao|zhang|jiang|qiang|peng|dan|qiang|bi|bi|she|dan|jian|gou|ge|fa|bi|kou|jian|bie|xiao|dan|guo|jiang|hong|mi|guo|wan|jue|ji|ji|gui|dang|lu|lu|tuan|hui|zhi|hui|hui|yi|yi|yi|yi|yue|yue|shan|xing|wen|tong|yan|yan|yu|chi|cai|biao|diao|bin|peng|yong|piao|zhang|ying|chi|chi|zhuo|tuo|ji|pang|zhong|yi|wang|che|bi|di|ling|fu|wang|zheng|cu|wang|jing|dai|xi|xun|hen|yang|huai|lv|hou|wang|cheng|zhi|xu|jing|tu|cong|zhi|lai|cong|de|pai|xi|dong|ji|chang|zhi|cong|zhou|lai|yu|xie|jie|jian|shi|jia|bian|huang|fu|xun|wei|pang|yao|wei|xi|zheng|piao|ti|de|zheng|zheng|bie|de|chong|che|jiao|hui|jiao|hui|mei|long|xiang|bao|qu|xin|xin|bi|yi|le|ren|dao|ding|gai|ji|ren|ren|chan|tan|te|te|gan|qi|shi|cun|zhi|wang|mang|xi|fan|ying|tian|min|wen|zhong|chong|wu|ji|wu|xi|jia|you|wan|cong|song|kuai|yu|bian|zhi|qi|cui|chen|tai|tun|qian|nian|hun|xiong|niu|kuang|xian|xin|kang|hu|kai|fen|huai|tai|song|wu|ou|chang|chuang|ju|yi|bao|chao|min|pei|zuo|zen|yang|ju|ban|nu|nao|zheng|pa|bu|tie|hu|hu|ju|da|lian|si|chou|di|dai|yi|tu|you|fu|ji|peng|xing|yuan|ni|guai|fu|xi|bi|you|qie|xuan|cong|bing|huang|xu|chu|bi|shu|xi|tan|yong|zong|dui|mo|zhi|yi|shi|nen|xun|shi|xi|lao|heng|kuang|mou|zhi|xie|lian|tiao|huang|die|hao|kong|gui|heng|xi|jiao|shu|si|hu|qiu|yang|hui|hui|chi|jia|yi|xiong|guai|lin|hui|zi|xu|chi|shang|nv|hen|en|ke|dong|tian|gong|quan|xi|qia|yue|peng|ken|de|hui|e|xiao|tong|yan|kai|ce|nao|yun|mang|yong|yong|yuan|pi|kun|qiao|yue|yu|tu|jie|xi|zhe|lin|ti|han|hao|qie|ti|bu|yi|qian|hui|xi|bei|man|yi|heng|song|quan|cheng|kui|wu|wu|you|li|liang|huan|cong|yi|yue|li|nin|nao|e|que|xuan|qian|wu|min|cong|fei|bei|de|cui|chang|men|li|ji|guan|guan|xing|dao|qi|kong|tian|lun|xi|kan|gun|ni|qing|chou|dun|guo|zhan|jing|wan|yuan|jin|ji|lan|yu|huo|he|quan|tan|ti|ti|nie|wang|chuo|hu|hun|xi|chang|xin|wei|hui|e|suo|zong|jian|yong|dian|ju|can|cheng|de|bei|qie|can|dan|guan|duo|nao|yun|xiang|zhui|die|huang|chun|qiong|re|xing|ce|bian|min|zong|ti|qiao|chou|bei|xuan|wei|ge|qian|wei|yu|yu|bi|xuan|huan|min|bi|yi|mian|yong|kai|dang|yin|e|chen|mao|qia|ke|yu|ai|qie|yan|nuo|gan|yun|zong|sai|leng|fen|ying|kui|kui|que|gong|yun|su|su|qi|yao|song|huang|ji|gu|ju|chuang|ni|xie|kai|zheng|yong|cao|xun|shen|bo|kai|yuan|xi|hun|yong|yang|li|sao|tao|yin|ci|xu|qian|tai|huang|yun|shen|ming|gong|she|cong|piao|mu|mu|guo|chi|can|can|can|cui|min|te|zhang|tong|ao|shuang|man|guan|que|zao|jiu|hui|kai|lian|ou|song|qin|yin|lv|shang|wei|tuan|man|qian|she|yong|qing|kang|di|zhi|lou|juan|qi|qi|yu|ping|liao|cong|you|chong|zhi|tong|cheng|qi|qu|peng|bei|bie|qiong|jiao|zeng|chi|lian|ping|kui|hui|qiao|cheng|yin|yin|xi|xi|dan|tan|duo|dui|dui|su|jue|ce|xiao|fan|fen|lao|lao|chong|han|qi|xian|min|jing|liao|wu|can|jue|cu|xian|tan|sheng|pi|yi|chu|xian|nao|dan|tan|jing|song|han|jiao|wei|xuan|dong|qin|qin|ju|cao|ken|xie|ying|ao|mao|yi|lin|se|jun|huai|men|lan|ai|lin|yan|kuo|xia|chi|yu|yin|dai|meng|ai|meng|dui|qi|mo|lan|men|chou|zhi|nuo|nuo|yan|yang|bo|zhi|kuang|kuang|you|fu|liu|mie|cheng|hui|chan|meng|lan|huai|xuan|rang|chan|ji|ju|huan|she|yi|lian|nan|mi|tang|jue|gang|gang|zhuang|ge|yue|wu|jian|xu|shu|rong|xi|cheng|wo|jie|ge|jian|qiang|huo|qiang|zhan|dong|qi|jia|die|zei|jia|ji|zhi|kan|ji|kui|gai|deng|zhan|qiang|ge|jian|jie|yu|jian|yan|lu|hu|zhan|xi|xi|chuo|dai|qu|hu|hu|hu|e|shi|ti|mao|hu|li|fang|suo|bian|dian|jiong|shang|yi|yi|shan|hu|fei|yan|shou|shou|cai|zha|qiu|le|pu|ba|da|reng|fan|ru|zai|tuo|zhang|diao|kang|yu|ku|gan|shen|cha|tuo|gu|kou|wu|den|qian|zhi|ren|kuo|men|sao|yang|niu|ban|che|rao|xi|qian|ban|jia|yu|fu|ao|xi|pi|zhi|zhi|e|den|zhao|cheng|ji|yan|kuang|bian|chao|ju|wen|hu|yue|jue|ba|qin|dan|zheng|yun|wan|ne|yi|shu|zhua|pou|tou|dou|kang|zhe|pou|fu|pao|ba|ao|ze|tuan|kou|lun|qiang|yun|hu|bao|bing|zhi|peng|nan|bu|pi|tai|yao|zhen|zha|yang|bao|he|ni|ye|di|chi|pi|jia|mo|mei|chen|ya|chou|qu|min|chu|jia|fu|zha|zhu|dan|chai|mu|nian|la|fu|pao|ban|pai|lin|na|guai|qian|ju|tuo|ba|tuo|tuo|ao|ju|zhuo|pan|zhao|bai|bai|di|ni|ju|kuo|long|jian|qia|yong|lan|ning|bo|ze|qian|hen|kuo|shi|jie|zheng|nin|gong|gong|quan|shuan|cun|za|kao|yi|xie|ce|hui|pin|zhuai|shi|na|bai|chi|gua|zhi|kuo|duo|duo|zhi|qie|an|nong|zhen|ge|jiao|kua|dong|na|tiao|lie|zha|lv|die|wa|jue|lie|ju|zhi|luan|ya|wo|ta|xie|nao|dang|jiao|zheng|ji|hui|xian|yu|ai|tuo|nuo|cuo|bo|geng|ti|zhen|cheng|sa|sa|keng|mei|nong|ju|peng|jian|yi|ting|shan|rua|wan|xie|cha|feng|jiao|wu|jun|jiu|tong|kun|huo|tu|zhuo|pou|lv|ba|han|shao|nie|juan|ze|shu|ye|jue|bu|wan|bu|zun|ye|zhai|lv|sou|tuo|lao|sun|bang|jian|huan|dao|wei|wan|qin|peng|she|lie|min|men|fu|bai|ju|dao|wo|ai|juan|yue|zong|chen|chui|jie|tu|ben|na|nian|ruo|zuo|wo|qi|xian|cheng|dian|sao|lun|qing|gang|duo|shou|diao|pou|di|zhang|hun|ji|tao|qia|qi|pai|shu|qian|ling|ye|ya|jue|zheng|liang|gua|yi|huo|shan|zheng|lve|cai|tan|che|bing|jie|ti|kong|tui|yan|cuo|zhou|ju|tian|qian|ken|bai|pa|jie|lu|guai|ming|jie|zhi|dan|meng|can|sao|guan|peng|yuan|nuo|jian|zheng|jiu|jian|yu|yan|kui|nan|hong|rou|pi|wei|sai|zou|xuan|miao|ti|nie|cha|shi|zong|zhen|yi|xun|yong|bian|yang|huan|yan|zan|an|xu|ya|wo|ke|chuai|ji|ti|la|la|chen|kai|jiu|jiu|tu|jie|hui|gen|chong|xiao|die|xie|yuan|qian|ye|cha|zha|bei|yao|wei|beng|lan|wen|qin|chan|ge|lou|zong|gen|jiao|gou|qin|rong|que|chou|chuai|zhan|sun|sun|bo|chu|rong|bang|cuo|sao|ke|yao|dao|zhi|nu|la|jian|sou|qiu|gao|xian|shuo|sang|jin|mie|e|chui|nuo|shan|ta|zha|tang|pan|ban|da|li|tao|hu|zhi|wa|hua|qian|wen|qiang|tian|zhen|e|xie|nuo|quan|cha|zha|ge|wu|en|she|kang|she|shu|bai|yao|bin|sou|tan|sa|chan|suo|jiu|chong|chuang|guai|bing|feng|shuai|di|qi|sou|zhai|lian|cheng|chi|guan|lu|luo|lou|zong|gai|hu|zha|chuang|tang|hua|cui|nai|mo|jiang|gui|ying|zhi|ao|zhi|nie|man|chan|kou|chu|she|tuan|jiao|mo|mo|zhe|can|keng|biao|jiang|yao|gou|qian|liao|ji|ying|jue|pie|pie|lao|dun|xian|ruan|gui|zan|yi|xian|cheng|cheng|sa|nao|hong|si|han|guang|da|zun|nian|lin|zheng|hui|zhuang|jiao|ji|cao|dan|dan|che|bo|che|jue|fu|liao|ben|fu|qiao|bo|cuo|zhuo|zhuan|wei|pu|qin|dun|nian|hua|xie|lu|jiao|cuan|ta|han|qiao|wo|jian|gan|yong|lei|nang|lu|shan|zhuo|ze|pu|chuo|ji|dang|se|cao|qing|qing|huan|jie|qin|kuai|dan|xie|ka|pi|bai|ao|ju|ye|e|meng|sou|mi|ji|tai|zhuo|dao|xing|lan|ca|ju|ye|ru|ye|ye|ni|wo|jie|bin|ning|ge|zhi|zhi|kuo|mo|jian|xie|lie|tan|bai|sou|lu|lve|rao|ti|pan|yang|lei|ca|shu|zan|nian|xian|jun|huo|li|la|huan|ying|lu|long|qian|qian|zan|qian|lan|xian|ying|mei|rang|chan|weng|cuan|xie|she|luo|jun|mi|chi|zan|luan|tan|zuan|li|dian|wa|dang|jiao|jue|lan|li|nang|zhi|gui|gui|qi|xun|pu|pu|shou|kao|you|gai|yi|gong|gan|ban|fang|zheng|po|dian|kou|min|wu|gu|he|ce|xiao|mi|chu|ge|di|xu|jiao|min|chen|jiu|shen|duo|yu|chi|ao|bai|xu|jiao|duo|lian|nie|bi|chang|dian|duo|yi|gan|san|ke|yan|dun|ji|tou|xiao|duo|jiao|jing|yang|xia|min|shu|ai|qiao|ai|zheng|di|zhen|fu|shu|liao|qu|xiong|yi|jiao|shan|jiao|zhuo|yi|lian|bi|li|xiao|xiao|wen|xue|qi|qi|zhai|bin|jue|zhai|lang|fei|ban|ban|lan|yu|lan|wei|dou|sheng|liao|jia|hu|xie|jia|yu|zhen|jiao|wo|tiao|dou|jin|chi|yin|fu|qiang|zhan|qu|zhuo|zhan|duan|cuo|si|xin|zhuo|zhuo|qin|lin|zhuo|chu|duan|zhu|fang|chan|hang|yu|shi|pei|you|mei|pang|qi|zhan|mao|lv|pei|pi|liu|fu|fang|xuan|jing|jing|ni|zu|zhao|yi|liu|shao|jian|yu|yi|qi|zhi|fan|piao|fan|zhan|kuai|sui|yu|wu|ji|ji|ji|huo|ri|dan|jiu|zhi|zao|xie|tiao|xun|xu|ga|la|gan|han|tai|di|xu|chan|shi|kuang|yang|shi|wang|min|min|tun|chun|wu|yun|bei|ang|ze|ban|jie|kun|sheng|hu|fang|hao|gui|chang|xuan|ming|hun|fen|qin|hu|yi|xi|xin|yan|ze|fang|tan|shen|ju|yang|zan|bing|xing|ying|xuan|po|zhen|ling|chun|hao|mei|zuo|mo|bian|xu|hun|zhao|zong|shi|shi|yu|fei|die|mao|ni|chang|wen|dong|ai|bing|ang|zhou|long|xian|kuang|tiao|chao|shi|huang|huang|xuan|kui|xu|jiao|jin|zhi|jin|shang|tong|hong|yan|gai|xiang|shai|xiao|ye|yun|hui|han|han|jun|wan|xian|kun|zhou|xi|cheng|sheng|bu|zhe|zhe|wu|wan|hui|hao|chen|wan|tian|zhuo|zui|zhou|pu|jing|xi|shan|ni|xi|qing|qi|jing|gui|zheng|yi|zhi|an|wan|lin|liang|chang|wang|xiao|zan|fei|xuan|geng|yi|xia|yun|hui|xu|min|kui|ye|ying|shu|wei|shu|qing|mao|nan|jian|nuan|an|yang|chun|yao|suo|pu|ming|jiao|kai|gao|weng|chang|qi|hao|yan|li|ai|ji|ji|men|zan|xie|hao|mu|mo|cong|ni|zhang|hui|bao|han|xuan|chuan|liao|xian|tan|jing|pie|lin|tun|xi|yi|ji|huang|dai|ye|ye|li|tan|tong|xiao|fei|shen|zhao|hao|yi|xiang|xing|shen|jiao|bao|jing|yan|ai|ye|ru|shu|meng|xun|yao|pu|li|chen|kuang|die|liao|yan|huo|lu|xi|rong|long|nang|luo|luan|shai|tang|yan|zhu|yue|yue|qu|ye|geng|ye|hu|he|shu|cao|cao|sheng|man|ceng|ceng|ti|zui|can|xu|hui|yin|qie|fen|pi|yue|you|ruan|peng|fen|fu|ling|fei|qu|ti|nv|tiao|shuo|zhen|lang|lang|zui|ming|huang|wang|tun|chao|ji|qi|ying|zong|wang|tong|lang|lao|meng|long|mu|deng|wei|mo|ben|zha|shu|shu|mu|zhu|ren|ba|pu|duo|duo|dao|li|gui|ji|jiu|bi|xiu|cheng|ci|sha|ru|za|quan|qian|yu|gan|wu|cha|shan|xun|fan|wu|zi|li|xing|cai|cun|ren|biao|tuo|di|zhang|mang|chi|yi|gai|gong|du|li|qi|shu|gang|tiao|jie|mian|wan|lai|jiu|mang|yang|ma|miao|si|yuan|hang|fei|bei|jie|dong|gao|yao|xian|chu|chun|pa|shu|hua|xin|chou|zhu|chou|song|ban|song|ji|wo|jin|gou|ji|mao|pi|bi|wang|ang|fang|fen|yi|fu|nan|xi|hu|ya|dou|xin|zhen|yao|lin|rui|e|mei|zhao|guo|zhi|cong|yun|hua|sheng|shu|zao|di|li|lu|jian|cheng|song|qiang|feng|zhan|xiao|xian|ku|ping|tai|xi|zhi|guai|xiao|jia|jia|gou|bao|mo|yi|ye|ye|shi|nie|bi|duo|yi|ling|bing|ni|la|he|ban|fan|zhong|dai|ci|yang|fu|bai|mou|gan|qi|ran|rou|mao|shao|song|zhe|xia|you|shen|gui|tuo|zha|nan|ning|yong|di|zhi|zha|cha|dan|gu|bu|jiu|ao|fu|jian|ba|duo|ke|nai|zhu|bi|liu|chai|shan|si|chu|pei|shi|guai|zha|yao|cheng|jiu|shi|zhi|liu|mei|li|rong|zha|zao|biao|zhan|zhi|long|dong|lu|sheng|li|lan|yong|shu|xun|shuan|qi|zhen|qi|li|yi|xiang|zhen|li|se|gua|kan|ben|ren|xiao|bai|ren|bing|zi|chou|yi|ci|xu|zhu|jian|zui|er|er|you|fa|gong|kao|lao|zhan|lie|yin|yang|he|gen|yi|shi|ge|zai|luan|fu|jie|heng|gui|tao|guang|wei|kuang|ru|an|an|juan|yi|zhuo|ku|zhi|qiong|tong|sang|sang|huan|ju|jiu|xue|duo|zhui|yu|zan||ying|jie|liu|zhan|ya|rao|zhen|dang|qi|qiao|hua|gui|jiang|zhuang|xun|suo|sha|zhen|bei|ting|kuo|jing|po|ben|fu|rui|tong|jue|xi|lang|liu|feng|qi|wen|jun|gan|su|liang|qiu|ting|you|mei|bang|long|peng|zhuang|di|xuan|tu|zao|ao|gu|bi|di|han|zi|zhi|ren|bei|geng|jian|huan|wan|nuo|jia|tiao|ji|xiao|lv|hun|shao|cen|fen|song|meng|wu|li|li|dou|qin|ying|suo|ju|ti|xie|kun|zhuo|shu|chan|fan|wei|jing|li|bin|xia|fo|tao|zhi|lai|lian|jian|zhuo|ling|li|qi|bing|lun|cong|qian|mian|qi|qi|cai|gun|chan|de|fei|pai|bang|bang|hun|zong|cheng|zao|ji|li|peng|yu|yu|gu|jun|dong|tang|gang|wang|di|cuo|fan|cheng|zhan|qi|yuan|yan|yu|quan|yi|sen|ren|chui|leng|qi|zhuo|fu|ke|lai|zou|zou|zhao|guan|fen|fen|shen|qing|ni|wan|guo|lu|hao|jie|yi|chou|ju|ju|cheng|zuo|liang|qiang|zhi|chui|ya|ju|bei|jiao|zhuo|zi|bin|peng|ding|chu|chang|men|hua|jian|gui|xi|du|qian|dao|gui|dian|luo|zhi|quan|ming|fu|geng|peng|shan|yi|tuo|sen|duo|ye|fu|wei|wei|duan|jia|zong|jian|yi|shen|xi|yan|yan|chuan|jian|chun|yu|he|zha|wo|pian|bi|yao|huo|xu|ruo|yang|la|yan|ben|hui|kui|jie|kui|si|feng|xie|tuo|zhi|jian|mu|mao|chu|hu|hu|lian|leng|ting|nan|yu|you|mei|song|xuan|xuan|yang|zhen|pian|ye|ji|jie|ye|chu|dun|yu|zou|wei|mei|ti|ji|jie|kai|qiu|ying|rou|huang|lou|le|quan|xiang|pin|shi|gai|tan|lan|wen|yu|chen|lv|ju|shen|chu|bi|xie|jia|yi|zhan|fu|nuo|mi|lang|rong|gu|jian|ju|ta|yao|zhen|bang|sha|yuan|zi|ming|su|jia|yao|jie|huang|gan|fei|zha|qian|ma|sun|yuan|xie|rong|shi|zhi|cui|wen|ting|liu|rong|tang|que|zhai|si|sheng|ta|ke|xi|gu|qi|gao|gao|sun|pan|tao|ge|chun|dian|nou|ji|shuo|gou|chui|qiang|cha|qian|huai|mei|xu|gang|gao|zhuo|tuo|qiao|yang|dian|jia|kan|zui|dao|long|bin|zhu|sang|xi|ji|lian|hui|yong|qian|guo|gai|gai|tuan|hua|qi|sen|cui|peng|you|hu|jiang|hu|huan|gui|nie|yi|gao|kang|gui|gui|cao|man|jin|di|zhuang|le|lang|chen|cong|li|xiu|qing|shuang|fan|tong|guan|ze|su|lei|lu|liang|mi|lou|chao|su|ke|chu|tang|biao|lu|jiu|zhe|zha|shu|zhang|man|mo|niao|yang|tiao|peng|zhu|sha|xi|quan|heng|jian|cong|ji|yan|qiang|xue|ying|er|xun|zhi|qiao|zui|cong|pu|shu|hua|kui|zhen|zun|yue|shan|xi|chun|dian|fa|gan|mo|wu|qiao|rao|lin|liu|qiao|xian|run|fan|zhan|tuo|lao|yun|shun|dun|cheng|tang|meng|ju|cheng|su|jue|jue|dian|hui|ji|nuo|xiang|tuo|ning|rui|zhu|tong|zeng|fen|qiong|ran|heng|qian|gu|liu|lao|gao|chu|xi|sheng|zi|san|ji|dou|jing|lu|jian|chu|yuan|ta|shu|jiang|tan|lin|nong|yin|xi|hui|shan|zui|xuan|cheng|gan|ju|zui|yi|qin|pu|yan|lei|feng|hui|dang|ji|sui|bo|ping|cheng|chu|zhua|gui|ji|jie|jia|qing|zhai|jian|qiang|dao|yi|biao|song|she|lin|li|cha|meng|yin|tao|tai|mian|qi|tuan|bin|huo|ji|qian|ni|ning|yi|gao|kan|yin|nou|qing|yan|qi|mi|zhao|gui|chun|ji|kui|po|deng|chu|ge|mian|you|zhi|huang|qian|lei|lei|sa|lu|li|cuan|lv|mie|hui|ou|lv|zhi|gao|du|yuan|li|fei|zhuo|sou|lian|jiang|chu|qing|zhu|lu|yan|li|zhu|chen|jie|e|su|huai|nie|yu|long|lai|jiao|xian|gui|ju|xiao|ling|ying|jian|yin|you|ying|xiang|nong|bo|chan|lan|ju|shuang|she|wei|cong|quan|qu|cang|jiu|yu|luo|li|cuan|luan|dang|jue|yan|lan|lan|zhu|lei|li|ba|nang|yu|ling|guang|qian|ci|huan|xin|yu|yi|qian|ou|xu|chao|chu|qi|kai|yi|jue|xi|xu|he|yu|kui|lang|kuan|shuo|xi|ai|yi|qi|chua|chi|qin|kuan|kan|kuan|kan|chuan|sha|gua|yin|xin|xie|yu|qian|xiao|ye|ge|wu|tan|jin|ou|hu|ti|huan|xu|pen|xi|xiao|chua|she|shan|han|chu|yi|e|yu|chuo|huan|zhi|zheng|ci|bu|wu|qi|bu|bu|wai|ju|qian|chi|se|chi|se|zhong|sui|sui|li|ze|yu|li|gui|dai|e|si|jian|zhe|mo|mo|yao|mo|cu|yang|tian|sheng|dai|shang|xu|xun|shu|can|jue|piao|qia|qiu|su|qing|yun|lian|yi|fou|zhi|ye|can|hun|dan|ji|die|zhen|yun|wen|chou|bin|ti|jin|shang|yin|diao|jiu|hui|cuan|yi|dan|du|jiang|lian|bin|du|jian|jian|shu|ou|duan|zhu|yin|qing|yi|sha|qiao|ke|xiao|xun|dian|hui|hui|gu|qiao|ji|yi|ou|hui|duan|yi|xiao|wu|guan|mu|mei|mei|ai|jie|du|yu|bi|bi|bi|pi|pi|bi|chan|mao|hao|cai|pi|lie|jia|zhan|sai|mu|tuo|xun|er|rong|xian|ju|mu|hao|qiu|dou|sha|tan|pei|ju|duo|cui|bi|san|san|mao|sai|shu|shu|tuo|he|jian|ta|san|lv|mu|mao|tong|rong|chang|pu|lu|zhan|sao|zhan|meng|lu|qu|die|shi|di|min|jue|mang|qi|pie|nai|qi|dao|xian|chuan|fen|yang|nei|bin|fu|shen|dong|qing|qi|yin|xi|hai|yang|an|ya|ke|qing|ya|dong|dan|lv|qing|yang|yun|yun|shui|shui|zheng|bing|yong|dang|shui|le|ni|tun|fan|gui|ting|zhi|qiu|bin|ze|mian|cuan|hui|diao|han|cha|zhuo|chuan|wan|fan|da|xi|tuo|mang|qiu|qi|shan|pin|han|qian|wu|wu|xun|si|ru|gong|jiang|chi|wu|tu|jiu|tang|zhi|zhi|qian|mi|gu|wang|jing|jing|rui|jun|hong|tai|quan|ji|bian|bian|gan|wen|zhong|fang|xiong|jue|hu|niu|qi|fen|xu|xu|qin|yi|wo|yun|yuan|hang|yan|shen|chen|dan|you|dun|hu|huo|qi|mu|nv|mei|da|mian|mi|chong|pang|bi|sha|zhi|pei|pan|zhui|za|gou|liu|mei|ze|feng|ou|li|lun|cang|feng|wei|hu|mo|mei|shu|ju|za|tuo|tuo|tuo|he|li|mi|yi|fa|fei|you|tian|zhi|zhao|gu|zhan|yan|si|kuang|jiong|ju|xie|qiu|yi|jia|zhong|quan|po|hui|mi|ben|ze|zhu|le|you|gu|hong|gan|fa|mao|si|hu|ping|ci|fan|zhi|su|ning|cheng|ling|pao|bo|qi|si|ni|ju|sa|zhu|sheng|lei|xuan|jue|fu|pan|min|tai|yang|ji|yong|guan|beng|xue|long|lu|dan|luo|xie|po|ze|jing|yin|pan|jie|ye|hui|hui|zai|cheng|yin|wei|hou|jian|yang|lie|si|ji|er|xing|fu|sa|se|zhi|yin|wu|xi|kao|zhu|jiang|luo|luo|an|dong|ti|mou|lei|yi|mi|quan|jin|po|wei|xiao|xie|hong|xu|su|kuang|tao|qie|ju|er|zhou|ru|ping|xun|xiong|zhi|guang|huan|ming|huo|wa|qia|pai|wu|qu|liu|yi|jia|jing|qian|jiang|jiao|zhen|shi|zhuo|ce|fa|hui|ji|liu|chan|hun|hu|nong|xun|jin|lie|qiu|wei|zhe|jun|han|bang|mang|zhuo|you|xi|bo|dou|huan|hong|yi|pu|ying|lan|hao|lang|han|li|geng|fu|wu|lian|chun|feng|yi|yu|tong|lao|hai|jin|jia|chong|jiong|mei|sui|cheng|pei|xian|shen|tu|kun|ping|nie|han|jing|xiao|she|nian|tu|yong|xiao|xian|ting|e|su|tun|juan|cen|ti|li|shui|si|lei|shui|tao|du|lao|lai|lian|wei|wo|yun|huan|di|heng|run|jian|zhang|se|fu|guan|xing|shou|shuan|ya|chuo|zhang|ye|kong|wo|han|tuo|dong|he|wo|ju|she|liang|hun|ta|zhuo|dian|qie|de|juan|zi|xi|xiao|qi|gu|guo|yan|lin|tang|zhou|peng|hao|chang|shu|qi|fang|zhi|lu|nao|ju|tao|cong|lei|zhe|ping|fei|song|tian|pi|dan|yu|ni|yu|lu|gan|mi|jing|ling|lun|yin|cui|qu|huai|yu|nian|shen|biao|chun|hu|yuan|lai|hun|qing|yan|qian|tian|miao|zhi|yin|bo|ben|yuan|wen|ruo|fei|qing|yuan|ke|ji|she|yuan|se|lu|zi|du|yi|jian|mian|pai|xi|yu|yuan|shen|shen|rou|huan|zhu|jian|nuan|yu|qiu|ting|qu|du|fan|zha|bo|wo|wo|di|wei|wen|ru|xie|ce|wei|he|gang|yan|hong|xuan|mi|ke|mao|ying|yan|you|hong|miao|sheng|mei|zai|hun|nai|gui|chi|e|pai|mei|lian|qi|qi|mei|tian|cou|wei|can|tuan|mian|hui|mo|xu|ji|pen|jian|jian|hu|feng|xiang|yi|yin|zhan|shi|jie|zhen|huang|tan|yu|bi|min|shi|tu|sheng|yong|ju|dong|tuan|jiao|jiao|qiu|yan|tang|long|huo|yuan|nan|ban|you|quan|zhuang|liang|chan|xian|chun|nie|zi|wan|shi|man|ying|la|kui|feng|jian|xu|lou|wei|gai|bo|ying|po|jin|yan|tang|yuan|suo|yuan|lian|yao|meng|zhun|cheng|ke|tai|ta|wa|liu|gou|sao|ming|zha|shi|yi|lun|ma|pu|wei|li|zai|wu|xi|wen|qiang|ze|shi|su|ai|qin|sou|yun|xiu|yin|rong|hun|su|suo|ni|ta|shi|ru|ai|pan|chu|chu|pang|weng|cang|mie|ge|dian|hao|huang|xi|zi|di|zhi|xing|fu|jie|hua|ge|zi|tao|teng|sui|bi|jiao|hui|gun|yin|gao|long|zhi|yan|she|man|ying|chun|lv|lan|luan|yao|bin|tan|yu|xiu|hu|bi|biao|zhi|jiang|kou|shen|shang|di|mi|ao|lu|hu|hu|you|chan|fan|yong|gun|man|qing|yu|piao|ji|ya|chao|qi|xi|ji|lu|lou|long|jin|guo|cong|lou|zhi|gai|qiang|li|yan|cao|jiao|cong|chun|tuan|ou|teng|ye|xi|mi|tang|mo|shang|han|lian|lan|wa|chi|gan|feng|xuan|yi|man|zi|mang|kang|luo|peng|shu|zhang|zhang|zhuang|xu|huan|huo|jian|yan|shuang|liao|cui|ti|yang|jiang|cong|ying|hong|xiu|shu|guan|ying|xiao|zong|kun|xu|lian|zhi|wei|pi|yu|jiao|po|dang|hui|jie|wu|pa|ji|pan|wei|su|qian|qian|xi|lu|xi|xun|dun|huang|min|run|su|lao|zhen|cong|yi|zhe|wan|shan|tan|chao|xun|kui|ye|shao|tu|zhu|sa|hei|bi|shan|chan|chan|shu|tong|pu|lin|wei|se|se|cheng|jiong|cheng|hua|jiao|lao|che|gan|cun|hong|si|shu|peng|han|yun|liu|hong|fu|hao|he|xian|jian|shan|xi|yu|lu|lan|ning|yu|lin|mian|zao|dang|huan|ze|xie|yu|li|shi|xue|ling|wan|zi|yong|hui|can|lian|dian|ye|ao|huan|zhen|chan|man|dan|dan|yi|sui|pi|ju|ta|qin|ji|zhuo|lian|nong|guo|jin|fen|se|ji|sui|hui|chu|ta|song|ding|se|zhu|lai|bin|lian|mi|shi|shu|mi|ning|ying|ying|meng|jin|qi|bi|ji|hao|ru|cui|wo|tao|yin|yin|dui|ci|huo|qing|lan|jun|ai|pu|zhuo|wei|bin|gu|qian|ying|bin|kuo|fei|cang|me|jian|wei|luo|zan|lv|li|you|yang|lu|si|zhi|ying|du|wang|hui|xie|pan|shen|biao|chan|mo|liu|jian|pu|se|cheng|gu|bin|huo|xian|lu|qin|han|ying|rong|li|jing|xiao|ying|sui|wei|xie|huai|xue|zhu|long|lai|dui|fan|hu|lai|shu|ling|ying|mi|ji|lian|jian|ying|fen|lin|yi|jian|yue|chan|dai|rang|jian|lan|fan|shuang|yuan|zhuo|feng|she|lei|lan|cong|qu|yong|qian|fa|guan|jue|yan|hao|ying|sa|zan|luan|yan|li|mi|shan|tan|dang|jiao|chan|ying|hao|ba|zhu|lan|lan|nang|wan|luan|xun|xian|yan|gan|yan|yu|huo|biao|mie|guang|deng|hui|xiao|xiao|hui|hong|ling|zao|zhuan|jiu|zha|xie|chi|zhuo|zai|zai|can|yang|qi|zhong|fen|niu|jiong|wen|pu|yi|lu|chui|pi|kai|pan|yan|kai|pang|mu|chao|liao|gui|kang|dun|guang|xin|zhi|guang|guang|wei|qiang|bian|da|xia|zheng|zhu|ke|zhao|fu|ba|xie|xie|ling|zhuo|xuan|ju|tan|pao|jiong|pao|tai|tai|bing|yang|tong|shan|zhu|zha|dian|wei|shi|lian|chi|huang|zhou|hu|shuo|lan|ting|jiao|xu|heng|quan|lie|huan|yang|xiu|xiu|xian|yin|wu|zhou|yao|shi|wei|tong|mie|zai|kai|hong|lao|xia|zhu|xuan|zheng|po|yan|hui|guang|che|hui|kao|ju|fan|shao|ye|hui||tang|jin|re|lie|xi|fu|jiong|xie|pu|ting|zhuo|ting|wan|hai|peng|lang|yan|xu|feng|chi|rong|hu|xi|shu|he|xun|ku|juan|xiao|xi|yan|han|zhuang|jun|di|xie|ji|wu|yan|lv|han|yan|huan|men|ju|dao|bei|fen|lin|kun|hun|tun|xi|cui|wu|hong|chao|fu|wo|jiao|cong|feng|ping|qiong|ruo|xi|qiong|xin|chao|yan|yan|yi|jue|yu|gang|ran|pi|xiong|gang|sheng|chang|shao|xiong|nian|geng|wei|chen|he|kui|zhong|duan|xia|hui|feng|lian|xuan|xing|huang|jiao|jian|bi|ying|zhu|wei|tuan|shan|xi|nuan|nuan|chan|yan|jiong|jiong|yu|mei|sha|wei|zha|jin|qiong|rou|mei|huan|xu|zhao|wei|fan|qiu|sui|yang|lie|zhu|jie|zao|gua|bao|hu|yun|nan|shi|liang|bian|gou|tui|tang|chao|shan|en|bo|huang|xie|xi|wu|xi|yun|he|he|xi|yun|xiong|nai|shan|qiong|yao|xun|mi|lian|ying|wu|rong|gong|yan|qiang|liu|xi|bi|biao|cong|lu|jian|shu|yi|lou|peng|sui|yi|teng|jue|zong|yun|hu|yi|zhi|ao|wei|liu|han|ou|re|jiong|man|kun|shang|cuan|zeng|jian|xi|xi|xi|yi|xiao|chi|huang|chan|ye|tan|ran|yan|xun|qiao|jun|deng|dun|shen|jiao|fen|si|liao|yu|lin|tong|shao|fen|fan|yan|xun|lan|mei|tang|yi|jiong|men|jing|jiao|ying|yu|yi|xue|lan|tai|zao|can|sui|xi|que|zong|lian|hui|zhu|xie|ling|wei|yi|xie|zhao|hui|da|nong|lan|ru|xian|he|xun|jin|chou|dao|yao|he|lan|biao|rong|li|mo|bao|ruo|lv|la|ao|xun|kuang|shuo|liao|li|lu|jue|liao|yan|xi|xie|long|ye|can|rang|yue|lan|cong|jue|chong|guan|ju|che|mi|tang|lan|zhu|lan|ling|cuan|yu|zhao|zhao|pa|zheng|pao|cheng|yuan|ai|wei|han|jue|jue|fu|ye|ba|die|ye|yao|zu|shuang|er|pan|chuang|ke|zang|die|qiang|yong|qiang|pian|ban|pan|chao|jian|pai|du|chuang|yu|zha|bian|die|bang|bo|chuang|you|you|du|ya|cheng|niu|niu|pin|jiu|mou|ta|mu|lao|ren|mang|fang|mao|mu|gang|wu|yan|ge|bei|si|jian|gu|you|ge|sheng|mu|di|qian|quan|quan|zi|te|xi|mang|keng|qian|wu|gu|xi|li|li|pou|ji|gang|zhi|ben|quan|chun|du|ju|jia|jian|feng|pian|ke|ju|kao|chu|xi|bei|luo|jie|ma|san|wei|mao|dun|tong|qiao|jiang|xi|li|du|lie|pai|piao|bo|xi|chou|wei|kui|chou|quan|quan|ba|fan|qiu|ji|chai|zhuo|an|ge|zhuang|guang|ma|you|kang|bo|hou|ya|yin|huan|zhuang|yun|kuang|niu|di|kuang|zhong|mu|bei|pi|ju|yi|sheng|pao|xia|tuo|hu|ling|fei|pi|ni|yao|you|gou|xue|ju|dan|bo|ku|xian|ning|huan|hen|jiao|he|zhao|ji|xun|shan|ta|rong|shou|tong|lao|du|xia|shi|kuai|zheng|yu|sun|yu|bi|mang|xi|juan|li|xia|yin|suan|lang|bei|zhi|yan|sha|li|han|xian|jing|pai|fei|xiao|bai|qi|ni|biao|yin|lai|lie|jian|qiang|kun|yan|guo|zong|mi|chang|yi|zhi|zheng|ya|meng|cai|cu|she|lie|dian|luo|hu|zong|gui|wei|feng|wo|yuan|xing|zhu|mao|wei|chuan|xian|tuan|ya|nao|xie|jia|hou|bian|you|you|mei|cha|yao|sun|bo|ming|hua|yuan|sou|ma|yuan|dai|yu|shi|hao|qiang|yi|zhen|cang|hao|man|jing|jiang|mo|zhang|chan|ao|ao|hao|cui|ben|jue|bi|bi|huang|pu|lin|xu|tong|yao|liao|shuo|xiao|shou|dun|jiao|ge|juan|du|hui|kuai|xian|xie|ta|xian|xun|ning|bian|huo|nou|meng|lie|nao|guang|shou|lu|ta|xian|mi|rang|huan|nao|luo|xian|qi|jue|xuan|miao|zi|lv|lu|yu|su|wang|qiu|ga|ding|le|ba|ji|hong|di|chuan|gan|jiu|yu|qi|yu|chang|ma|hong|wu|fu|wen|jie|ya|bin|bian|bang|yue|jue|men|jue|wan|jian|mei|dan|pin|wei|huan|xian|qiang|ling|dai|yi|an|ping|dian|fu|xuan|xi|bo|ci|gou|jia|shao|po|ci|ke|ran|sheng|shen|yi|zu|jia|min|shan|liu|bi|zhen|zhen|jue|fa|long|jin|jiao|jian|li|guang|xian|zhou|gong|yan|xiu|yang|xu|luo|su|zhu|qin|yin|xun|bao|er|xiang|yao|xia|hang|gui|chong|xu|ban|pei|lao|dang|ying|hui|wen|e|cheng|di|wu|wu|cheng|jun|mei|bei|ting|xian|chu|han|xuan|yan|qiu|xuan|lang|li|xiu|fu|liu|ya|xi|ling|li|jin|lian|suo|suo|feng|wan|dian|pin|zhan|se|min|yu|ju|chen|lai|min|sheng|wei|tian|chu|zuo|beng|cheng|hu|qi|e|kun|chang|qi|beng|wan|lu|cong|guan|yan|diao|bei|lin|qin|pi|pa|que|zhuo|qin|fa|jin|qiong|du|jie|hun|yu|mao|mei|chun|xuan|ti|xing|dai|rou|min|jian|wei|ruan|huan|xie|chuan|jian|zhuan|chang|lian|quan|xia|duan|yuan|ya|nao|hu|ying|yu|huang|rui|se|liu|shi|rong|suo|yao|wen|wu|zhen|jin|ying|ma|tao|liu|tang|li|lang|gui|zhen|qiang|cuo|jue|zhao|yao|ai|bin|shu|chang|kun|zhuan|cong|jin|yi|cui|cong|qi|li|jing|suo|qiu|xuan|ao|lian|men|zhang|yin|ye|ying|wei|lu|wu|deng|xiu|zeng|xun|qu|dang|lin|liao|qiong|su|huang|gui|pu|jing|fan|jin|liu|ji|hui|jing|ai|bi|can|qu|zao|dang|jiao|gun|tan|hui|huan|se|sui|tian|chu|yu|jin|lu|bin|shu|wen|zui|lan|xi|zi|xuan|ruan|wo|gai|lei|du|li|zhi|rou|li|zan|qiong|ti|gui|sui|la|long|lu|li|zan|lan|ying|mi|xiang|qiong|guan|dao|zan|huan|gua|bo|die|bo|hu|zhi|piao|ban|rang|li|wa||xiang|qian|ban|pen|fang|dan|weng|ou|||wa|hu|ling|yi|ping|ci|bai|juan|chang|chi||dang|meng|bu|zhui|ping|bian|zhou|zhen||ci|ying|qi|xian|lou|di|ou|meng|zhuan|beng|lin|zeng|wu|pi|dan|weng|ying|yan|gan|dai|shen|tian|tian|han|chang|sheng|qing|shen|chan|chan|rui|sheng|su|shen|yong|shuai|lu|fu|yong|beng|feng|ning|tian|you|jia|shen|zha|dian|fu|nan|dian|ping|ting|hua|ting|zhen|zai|meng|bi|bi|liu|xun|liu|chang|mu|yun|fan|fu|geng|tian|jie|jie|quan|wei|fu|tian|mu|duo|pan|jiang|wa|da|nan|liu|ben|zhen|chu|mu|mu|ce|tian|gai|bi|da|zhi|lve|qi|lve|pan|yi|fan|hua|she|yu|mu|jun|yi|liu|she|die|chou|hua|dang|zhui|ji|wan|jiang|cheng|chang|tun|lei|ji|cha|liu|die|tuan|lin|jiang|jiang|chou|pi|die|die|pi|jie|dan|shu|shu|zhi|yi|ne|nai|ding|bi|jie|liao|gang|ge|jiu|zhou|xia|shan|xu|nve|li|yang|chen|you|ba|jie|jue|qi|xia|cui|bi|yi|li|zong|chuang|feng|zhu|pao|pi|gan|ke|ci|xue|zhi|dan|zhen|fa|zhi|teng|ju|ji|fei|ju|shan|jia|xuan|zha|bing|nie|zheng|yong|jing|quan|teng|tong|yi|jie|wei|hui|tan|yang|chi|zhi|hen|ya|mei|dou|jing|xiao|tong|tu|mang|pi|xiao|suan|fu|li|zhi|cuo|duo|wu|sha|lao|shou|huan|xian|yi|beng|zhang|guan|tan|fei|ma|lin|chi|ji|tian|an|chi|bi|bi|min|gu|dui|e|wei|yu|cui|ya|zhu|cu|dan|shen|zhong|chi|yu|hou|feng|la|yang|chen|tu|yu|guo|wen|huan|ku|jia|yin|yi|lou|sao|jue|chi|xi|guan|yi|wen|ji|chuang|ban|hui|liu|chai|shou|nve|dian|da|bie|tan|zhang|biao|shen|cu|luo|yi|zong|chou|zhang|zhai|sou|se|que|diao|lou|lou|mo|qin|yin|ying|huang|fu|liao|long|qiao|liu|lao|xian|fei|dan|yin|he|ai|ban|xian|guan|gui|nong|yu|wei|yi|yong|pi|lei|li|shu|dan|lin|dian|lin|lai|bie|ji|chi|yang|xuan|jie|zheng|me|li|huo|lai|ji|dian|xuan|ying|yin|qu|yong|tan|dian|luo|luan|luan|bo|bo|gui|ba|fa|deng|fa|bai|bai|qie|ji|zao|zao|mao|de|pa|jie|huang|gui|ci|ling|gao|mo|ji|jiao|peng|gao|ai|e|hao|han|bi|wan|chou|qian|xi|ai|xiao|hao|huang|hao|ze|cui|hao|xiao|ye|po|hao|jiao|ai|xing|huang|li|piao|he|jiao|pi|gan|pao|zhou|jun|qiu|cun|que|zha|gu|jun|jun|zhou|zha|gu|zhao|du|min|qi|ying|yu|bei|zhao|zhong|pen|he|ying|he|yi|bo|wan|he|ang|zhan|yan|jian|he|yu|kui|fan|gai|dao|pan|fu|qiu|sheng|dao|lu|zhan|meng|li|jin|xu|jian|pan|guan|an|lu|xu|zhou|dang|an|gu|li|mu|ding|gan|xu|mang|wang|zhi|qi|yuan|tian|xiang|dun|xin|xi|pan|feng|dun|min|ming|sheng|shi|yun|mian|pan|fang|miao|dan|mei|mao|kan|xian|kou|shi|yang|zheng|yao|shen|huo|da|zhen|kuang|ju|shen|yi|sheng|mei|mo|zhu|zhen|zhen|mian|shi|yuan|die|ni|zi|zi|chao|zha|xuan|bing|mi|long|sui|tong|mi|die|di|ne|ming|xuan|chi|kuang|juan|mou|zhen|tiao|yang|yan|mo|zhong|mo|zhe|zheng|mei|suo|shao|han|huan|di|cheng|cuo|juan|e|man|xian|xi|kun|lai|jian|shan|tian|gun|wan|leng|shi|qiong|lie|ya|jing|zheng|li|lai|sui|juan|shui|sui|du|bi|pi|mu|hun|ni|lu|yi|jie|cai|zhou|yu|hun|ma|xia|xing|hui|gun|zai|chun|jian|mei|du|hou|xuan|tian|kui|gao|rui|mao|xu|fa|wo|miao|chou|kui|mi|weng|kou|dang|chen|ke|sou|xia|qiong|mo|ming|man|fen|ze|zhang|yi|diao|kou|mo|shun|cong|lou|chi|man|piao|cheng|gui|meng|wan|run|pie|xi|qiao|pu|zhu|deng|shen|shun|liao|che|xian|kan|ye|xu|tong|mou|lin|gui|jian|ye|ai|hui|zhan|jian|gu|zhao|qu|mei|chou|sao|ning|xun|yao|huo|meng|mian|pin|mian|lei|kuang|jue|xuan|mian|huo|lu|meng|long|guan|man|xi|chu|tang|kan|zhu|mao|jin|jin|yu|shuo|ze|jue|shi|yi|shen|zhi|hou|shen|ying|ju|zhou|jiao|cuo|duan|ai|jiao|zeng|yue|ba|shi|ding|qi|ji|zi|gan|wu|zhe|ku|gang|xi|fan|kuang|dang|ma|sha|dan|jue|li|fu|min|e|huo|kang|zhi|qi|kan|jie|bin|e|ya|pi|zhe|yan|sui|zhuan|che|dun|wa|yan|jin|feng|fa|mo|zha|ju|yu|ke|tuo|tuo|di|zhai|zhen|e|fu|mu|zhu|la|bian|nu|ping|peng|ling|pao|le|po|bo|po|shen|za|ai|li|long|tong|yong|li|kuang|chu|keng|quan|zhu|kuang|gui|e|nao|qia|lu|wei|ai|ge|xian|xing|yan|dong|peng|xi|lao|hong|shuo|xia|qiao|qing|wei|qiao|yi|keng|xiao|que|chan|lang|hong|yu|xiao|xia|mang|luo|yong|che|che|wo|liu|ying|mang|que|yan|sha|kun|yu|chi|hua|lu|chen|jian|nve|song|zhuo|keng|peng|yan|zhui|kong|cheng|qi|zong|qing|lin|jun|bo|ding|min|diao|jian|he|lu|ai|sui|que|leng|bei|yin|dui|wu|qi|lun|wan|dian|nao|bei|qi|chen|ruan|yan|die|ding|du|tuo|jie|ying|bian|ke|bi|wei|shuo|zhen|duan|xia|dang|ti|nao|peng|jian|di|tan|cha|tian|qi|dun|feng|xuan|que|que|ma|gong|nian|su|e|ci|liu|si|tang|bang|hua|pi|wei|sang|lei|cuo|tian|xia|xi|lian|pan|wei|yun|dui|zhe|ke|la|zhuan|yao|gun|zhuan|chan|qi|ao|peng|liu|lu|kan|chuang|chen|yin|lei|biao|qi|mo|qi|cui|zong|qing|chuo|lun|ji|shan|lao|qu|zeng|deng|jian|xi|lin|ding|tan|huang|pan|za|qiao|di|li|jian|jiao|xi|zhang|qiao|dun|jian|yu|zhui|he|ke|ze|lei|jie|chu|ye|que|dang|yi|jiang|pi|pi|yu|pin|e|ai|ke|jian|yu|ruan|meng|pao|ci|bo|yang|ma|ca|xian|kuang|lei|lei|zhi|li|li|fan|que|pao|ying|li|long|long|mo|bo|shuang|guan|lan|ca|yan|shi|shi|li|reng|she|yue|si|qi|ta|ma|xie|yao|xian|qi|qi|zhi|beng|dui|zhong|ren|yi|shi|you|zhi|tiao|fu|fu|mi|zu|zhi|suan|mei|zuo|qu|hu|zhu|shen|sui|ci|chai|mi|lv|yu|xiang|wu|tiao|piao|zhu|gui|xia|zhi|ji|gao|zhen|gao|shui|jin|shen|gai|kun|di|dao|huo|tao|qi|gu|guan|zui|ling|lu|bing|jin|dao|zhi|lu|chan|bi|zhe|hui|you|xi|yin|zi|huo|zhen|fu|yuan|wu|xian|yang|zhi|yi|mei|si|di|bei|zhuo|zhen|yong|ji|gao|tang|si|ma|ta|fu|xuan|qi|yu|xi|ji|si|chan|dan|gui|sui|li|nong|mi|dao|li|rang|yue|ti|zan|lei|rou|yu|yu|li|xie|qin|he|tu|xiu|si|ren|tu|zi|cha|gan|yi|xian|bing|nian|qiu|qiu|zhong|fen|hao|yun|ke|miao|zhi|jing|bi|zhi|yu|mi|ku|ban|pi|ni|li|you|zu|pi|bo|ling|mo|cheng|nian|qin|yang|zuo|zhi|zhi|shu|ju|zi|huo|ji|cheng|tong|zhi|huo|he|yin|zi|zhi|jie|ren|du|yi|zhu|hui|nong|fu|xi|gao|lang|fu|xun|shui|lv|kun|gan|jing|ti|cheng|tu|shao|shui|ya|lun|lu|gu|zuo|ren|zhun|bang|bai|ji|zhi|zhi|kun|leng|peng|ke|bing|chou|zui|yu|su|lve|xiang|yi|xi|bian|ji|fu|pi|nuo|jie|zhong|zong|xu|cheng|dao|wen|xian|zi|yu|ji|xu|zhen|zhi|dao|jia|ji|gao|gao|gu|rong|sui|rong|ji|kang|mu|can|mei|zhi|ji|lu|su|ji|ying|wen|qiu|se|he|yi|huang|qie|ji|sui|xiao|pu|jiao|zhuo|zhong|zui|lv|sui|nong|se|hui|rang|nuo|yu|pin|ji|tui|wen|cheng|huo|kuang|lv|biao|se|rang|zhuo|li|cuan|xue|wa|jiu|qiong|xi|qiong|kong|yu|shen|jing|yao|chuan|zhun|tu|lao|qie|zhai|yao|bian|bao|yao|bing|wa|zhu|jiao|qiao|diao|wu|gui|yao|zhi|chuang|yao|tiao|jiao|chuang|jiong|xiao|cheng|kou|cuan|wo|dan|ku|ke|zhuo|xu|su|guan|kui|dou|zhuo|xun|wo|wa|ya|yu|ju|qiong|yao|yao|tiao|chao|yu|tian|diao|ju|liao|xi|wu|kui|chuang|zhao|kuan|kuan|long|cheng|cui|liao|zao|cuan|qiao|qiong|dou|zao|long|qie|li|chu|shi|fu|qian|chu|hong|qi|hao|sheng|fen|shu|miao|qu|zhan|zhu|ling|long|bing|jing|jing|zhang|bai|si|jun|hong|tong|song|jing|diao|yi|shu|jing|qu|jie|ping|duan|li|zhuan|ceng|deng|cun|wai|jing|kan|jing|zhu|zhu|le|peng|yu|chi|gan|mang|zhu|wan|du|ji|jiao|ba|suan|ji|qin|zhao|sun|ya|zhui|yuan|hu|hang|xiao|cen|bi|bi|jian|yi|dong|shan|sheng|da|di|zhu|na|chi|gu|li|qie|min|bao|tiao|si|fu|ce|ben|fa|da|zi|di|ling|ze|nu|fu|gou|fan|jia|gan|fan|shi|mao|po|ti|jian|qiong|long|min|bian|luo|gui|qu|chi|yin|yao|xian|bi|qiong|kuo|deng|xiao|jin|quan|sun|ru|fa|kuang|zhu|tong|ji|da|hang|ce|zhong|kou|lai|bi|shai|dang|zheng|ce|fu|yun|tu|pa|li|lang|ju|guan|jian|han|tong|xia|zhi|cheng|suan|shi|zhu|zuo|xiao|shao|ting|ce|yan|gao|kuai|gan|chou|kuang|gang|yun|ou|qian|xiao|jian|pou|lai|zou|bi|bi|bi|ge|tai|guai|yu|jian|dao|gu|chi|zheng|qing|sha|zhou|lu|bo|ji|lin|suan|jun|fu|zha|gu|kong|qian|qian|jun|chui|guan|yuan|ce|zu|bo|ze|qie|tuo|luo|dan|xiao|ruo|jian|xuan|bian|sun|xiang|xian|ping|zhen|xing|hu|yi|zhu|yue|chun|lv|wu|dong|shuo|ji|jie|huang|xing|mei|fan|chuan|zhuan|pian|feng|zhu|huang|qie|hou|qiu|miao|qian|gu|kui|shi|lou|yun|he|tang|yue|chou|gao|fei|ruo|zheng|gou|nie|qian|xiao|cuan|long|peng|du|li|bi|zhuo|chu|shai|chi|zhu|qiang|long|lan|jian|bu|li|hui|bi|di|cong|yan|peng|can|zhuan|pi|piao|dou|yu|mie|tuan|ze|shai|gui|yi|hu|chan|kou|cu|ping|zao|ji|gui|su|lou|ce|lu|nian|suo|cuan|diao|suo|le|duan|zhu|xiao|bo|mi|shai|dang|liao|dan|dian|fu|jian|min|kui|dai|jiao|deng|huang|sun|lao|zan|xiao|lu|shi|zan|qi|pai|qi|pai|gan|ju|lu|lu|yan|bo|dang|sai|zhua|gou|qian|lian|bu|zhou|lai|shi|lan|kui|yu|yue|hao|zhen|tai|ti|nie|chou|ji|yi|qi|teng|zhuan|zhou|fan|sou|zhou|qian|zhuo|teng|lu|lu|jian|tuo|ying|yu|lai|long|qie|lian|lan|qian|yue|zhong|qu|lian|bian|duan|zuan|li|si|luo|ying|yue|zhuo|yu|mi|di|fan|shen|zhe|shen|nv|he|lei|xian|zi|ni|cun|zhang|qian|zhai|bi|ban|wu|sha|kang|rou|fen|bi|cui|yin|zhe|mi|tai|hu|ba|li|gan|ju|po|mo|cu|zhan|zhou|chi|su|tiao|li|xi|su|hong|tong|zi|ce|yue|zhou|lin|zhuang|bai|lao|fen|er|qu|he|liang|xian|fu|liang|can|jing|li|yue|lu|ju|qi|cui|bai|zhang|lin|zong|jing|guo|hua|san|san|tang|bian|rou|mian|hou|xu|zong|hu|jian|zan|ci|li|xie|fu|nuo|bei|gu|xiu|gao|tang|qiu|jia|cao|zhuang|tang|mi|san|fen|zao|kang|jiang|mo|san|san|nuo|xi|liang|jiang|kuai|bo|huan|shu|zong|xian|nuo|tuan|nie|li|zuo|di|nie|tiao|lan|mi|si|jiu|xi|gong|zheng|jiu|you|ji|cha|zhou|xun|yue|hong|yu|he|wan|ren|wen|wen|qiu|na|zi|tou|niu|fou|ji|shu|chun|pi|zhen|sha|hong|zhi|ji|fen|yun|ren|dan|jin|su|fang|suo|cui|jiu|za|ba|jin|fu|zhi|qi|zi|chou|hong|za|lei|xi|fu|xie|shen|bo|zhu|qu|ling|zhu|shao|gan|yang|fu|tuo|zhen|dai|chu|shi|zhong|xian|zu|jiong|ban|qu|mo|shu|zui|kuang|jing|ren|hang|xie|jie|zhu|chou|gua|bai|jue|kuang|hu|ci|huan|geng|tao|jie|ku|jiao|quan|gai|luo|xuan|beng|xian|fu|gei|dong|rong|tiao|yin|lei|xie|juan|xu|gai|die|tong|si|jiang|xiang|hui|jue|zhi|jian|juan|chi|mian|zhen|lv|cheng|qiu|shu|bang|tong|xiao|huan|qin|geng|xiu|ti|tou|xie|hong|xi|fu|ting|sui|dui|kun|fu|jing|hu|zhi|yan|jiong|feng|ji|xu|ren|zong|chen|duo|li|lv|liang|chou|quan|shao|qi|qi|zhun|qi|wan|qian|xian|shou|wei|qi|tao|wan|gang|wang|beng|zhui|cai|guo|cui|lun|liu|qi|zhan|bi|chuo|ling|mian|qi|qie|tian|zong|gun|zou|xi|zi|xing|liang|jin|fei|rui|min|yu|zong|fan|lv|xu|ying|shang|qi|xu|xiang|jian|ke|xian|ruan|mian|ji|duan|chong|di|min|miao|yuan|xie|bao|si|qiu|bian|huan|geng|cong|mian|wei|fu|wei|tou|gou|miao|xie|lian|zong|bian|yun|yin|ti|gua|zhi|yun|cheng|chan|dai|xia|yuan|zong|xu|sheng|wei|geng|xuan|ying|jin|yi|zhui|ni|bang|gu|pan|zhou|jian|ci|quan|shuang|yun|xia|cui|xi|rong|tao|fu|yun|chen|gao|ru|hu|zai|teng|xian|su|zhen|zong|tao|huang|cai|bi|feng|cu|li|suo|yan|xi|zong|lei|juan|qian|man|zhi|lv|mu|piao|lian|mi|xuan|zong|ji|shan|sui|fan|lv|beng|yi|sao|mou|yao|qiang|hun|xian|ji|sha|xiu|ran|xuan|sui|qiao|zeng|zuo|zhi|shan|san|lin|yu|fan|liao|chuo|zun|jian|rao|chan|rui|xiu|hui|hua|zuan|xi|qiang|yun|da|sheng|hui|xi|se|jian|jiang|huan|zao|cong|xie|jiao|bi|dan|yi|nong|sui|yi|shai|xu|ji|bin|qian|lan|pu|xun|zuan|qi|peng|yao|mo|lei|xie|zuan|kuang|you|xu|lei|xian|chan|jiao|lu|chan|ying|cai|rang|xian|zui|zuan|luo|li|dao|lan|lei|lian|si|jiu|yu|hong|zhou|xian|ge|yue|ji|wan|kuang|ji|ren|wei|yun|hong|chun|pi|sha|gang|na|ren|zong|lun|fen|zhi|wen|fang|zhu|zhen|niu|shu|xian|gan|xie|fu|lian|zu|shen|xi|zhi|zhong|zhou|ban|fu|chu|shao|yi|jing|dai|bang|rong|jie|ku|rao|die|hang|hui|gei|xuan|jiang|luo|jue|jiao|tong|geng|xiao|juan|xiu|xi|sui|tao|ji|ti|ji|xu|ling|ying|xu|qi|fei|chuo|shang|gun|sheng|wei|mian|shou|beng|chou|tao|liu|quan|zong|zhan|wan|lv|zhui|zi|ke|xiang|jian|mian|lan|ti|miao|ji|yun|hui|si|duo|duan|bian|xian|gou|zhui|huan|di|lv|bian|min|yuan|jin|fu|ru|zhen|feng|cui|gao|chan|li|yi|jian|bin|piao|man|lei|ying|suo|mou|sao|xie|liao|shan|zeng|jiang|qian|qiao|huan|jiao|zuan|fou|xie|gang|fou|que|fou|qi|bo|ping|xiang|zhao|gang|ying|ying|qing|xia|guan|zun|tan|cheng|qi|weng|ying|lei|tan|lu|guan|wang|wang|gang|wang|han|luo|luo|fu|shen|fa|gu|zhu|ju|mao|gu|min|gang|ba|gua|ti|juan|fu|shen|yan|zhao|zui|gua|zhuo|yu|zhi|an|fa|lan|shu|si|pi|ma|liu|ba|fa|li|chao|wei|bi|ji|zeng|chong|liu|ji|juan|mi|zhao|luo|pi|ji|ji|luan|yang|mi|qiang|da|mei|yang|you|you|fen|ba|gao|yang|gu|qiang|zang|gao|ling|yi|zhu|di|xiu|qiang|yi|xian|rong|qun|qun|qiang|huan|suo|xian|yi|yang|qiang|qian|yu|geng|jie|tang|yuan|xi|fan|shan|fen|shan|lian|lei|geng|nou|qiang|chan|yu|gong|yi|chong|weng|fen|hong|chi|chi|cui|fu|xia|ben|yi|la|yi|pi|ling|liu|zhi|qu|xi|xie|xiang|xi|xi|ke|qiao|hui|hui|xiao|sha|hong|jiang|di|cui|fei|dao|sha|chi|zhu|jian|xuan|chi|pian|zong|wan|hui|hou|he|he|han|ao|piao|yi|lian|hou|ao|lin|pen|qiao|ao|fan|yi|hui|xuan|dao|yao|lao|lao|kao|mao|zhe|qi|gou|gou|gou|die|die|er|shua|ruan|nai|nai|duan|lei|ting|zi|geng|chao|hao|yun|ba|pi|yi|si|qu|jia|ju|huo|chu|lao|lun|ji|tang|ou|lou|nou|jiang|pang|zha|lou|ji|lao|huo|you|mo|huai|er|yi|ding|ye|da|song|qin|yun|chi|dan|dan|hong|geng|zhi|pan|nie|dan|zhen|che|ling|zheng|you|wa|liao|long|zhi|ning|tiao|er|ya|tie|gua|xu|lian|hao|sheng|lie|pin|jing|ju|bi|di|guo|wen|xu|ping|cong|ding|ni|ting|ju|cong|kui|lian|kui|cong|lian|weng|kui|lian|lian|cong|ao|sheng|song|ting|kui|nie|zhi|dan|ning|qie|ni|ting|ting|long|yu|yu|zhao|si|su|yi|su|si|zhao|zhao|rou|yi|le|ji|qiu|ken|cao|ge|bo|huan|huang|chi|ren|xiao|ru|zhou|yuan|du|gang|rong|gan|cha|wo|chang|gu|zhi|han|fu|fei|fen|pei|pang|jian|fang|zhun|you|na|ang|ken|ran|gong|yu|wen|yao|qi|pi|qian|xi|xi|fei|ken|jing|tai|shen|zhong|zhang|xie|shen|wei|zhou|die|dan|fei|ba|bo|qu|tian|bei|gua|tai|zi|fei|zhi|ni|ping|zi|fu|pang|zhen|xian|zuo|pei|jia|sheng|zhi|bao|mu|qu|hu|ke|chi|yin|xu|yang|long|dong|ka|lu|jing|nu|yan|pang|kua|yi|guang|hai|ge|dong|chi|jiao|xiong|xiong|er|an|heng|pian|neng|zi|gui|cheng|tiao|zhi|cui|mei|xie|cui|xie|mai|mai|ji|xie|nin|kuai|sa|zang|qi|nao|mi|nong|luan|wan|bo|wen|wan|xiu|jiao|jing|you|heng|cuo|lie|shan|ting|mei|chun|shen|qian|de|juan|cu|xiu|xin|tuo|pao|cheng|nei|pu|dou|tuo|niao|nao|pi|gu|luo|li|lian|zhang|cui|jie|liang|shui|pi|biao|lun|pian|lei|kui|chui|dan|tian|nei|jing|nai|la|ye|yan|ren|shen|chuo|fu|fu|ju|fei|qiang|wan|dong|pi|guo|zong|ding|wo|mei|ni|zhuan|chi|cou|luo|ou|di|an|xing|nao|shu|shuan|nan|yun|zhong|rou|e|sai|tu|yao|jian|wei|jiao|yu|jia|duan|bi|chang|fu|xian|ni|mian|wa|teng|tui|bang|qian|lv|wa|shou|tang|su|zhui|ge|yi|bo|liao|ji|pi|xie|gao|lv|bin|ou|chang|lu|guo|pang|chuai|biao|jiang|fu|tang|mo|xi|zhuan|lv|jiao|ying|lv|zhi|xue|cun|lin|tong|peng|ni|chuai|liao|cui|gui|xiao|teng|fan|zhi|jiao|shan|hu|cui|run|xiang|sui|fen|ying|shan|zhua|dan|kuai|nong|tun|lian|bi|yong|jue|chu|yi|juan|la|lian|sao|tun|gu|qi|cui|bin|xun|nao|wo|zang|xian|biao|xing|kuan|la|yan|lu|huo|za|luo|qu|zang|luan|ni|za|chen|qian|wo|guang|zang|lin|guang|zi|jiao|nie|chou|ji|gao|chou|mian|nie|zhi|zhi|ge|jian|die|zhi|xiu|tai|zhen|jiu|xian|yu|cha|yao|yu|chong|xi|xi|jiu|yu|yu|xing|ju|jiu|xin|she|she|she|jiu|shi|tan|shu|shi|tian|tan|pu|pu|guan|hua|tian|chuan|shun|xia|wu|zhou|dao|chuan|shan|yi|fan|pa|tai|fan|ban|chuan|hang|fang|ban|bi|lu|zhong|jian|cang|ling|zhu|ze|duo|bo|xian|ge|chuan|xia|lu|qiong|pang|xi|kua|fu|zao|feng|li|shao|yu|lang|ting|yu|wei|bo|meng|nian|ju|huang|shou|ke|bian|mu|die|dao|bang|cha|yi|sou|cang|cao|lou|dai|xue|yao|chong|deng|dang|qiang|lu|yi|ji|jian|huo|meng|qi|lu|lu|chan|shuang|gen|liang|jian|jian|se|yan|fu|ping|yan|yan|cao|cao|yi|le|ting|jiao|ai|nai|tiao|jiao|jie|peng|wan|yi|chai|mian|mi|gan|qian|yu|yu|shao|qiong|du|hu|qi|mang|zi|hui|sui|zhi|xiang|pi|fu|tun|wei|wu|zhi|qi|shan|wen|qian|ren|fu|kou|jie|lu|xu|ji|qin|qi|yan|fen|ba|rui|xin|ji|hua|hua|fang|wu|jue|gou|zhi|yun|qin|ao|chu|mao|ya|fei|reng|hang|cong|yin|you|bian|yi|qie|wei|li|pi|e|xian|chang|cang|zhu|su|ti|yuan|ran|ling|tai|shao|di|miao|qing|li|yong|ke|mu|bei|bao|gou|min|yi|yi|ju|pie|ruo|ku|ning|ni|bo|bing|shan|xiu|yao|xian|ben|hong|ying|zha|dong|ju|die|nie|gan|hu|ping|mei|fu|sheng|gu|bi|wei|fu|zhuo|mao|fan|jia|mao|mao|ba|ci|mo|zi|zhi|chi|ji|jing|long|cong|niao|yuan|xue|ying|qiong|ge|ming|li|rong|yin|gen|qian|chai|chen|yu|hao|zi|lie|wu|ji|gui|ci|jian|ci|gou|guang|mang|cha|jiao|jiao|fu|yu|zhu|zi|jiang|hui|yin|cha|fa|rong|ru|chong|mang|tong|zhong|qian|zhu|xun|huan|fu|quan|gai|da|jing|xing|chuan|cao|jing|er|an|qiao|chi|ren|jian|ti|huang|ping|li|jin|lao|shu|zhuang|da|jia|rao|bi|ce|qiao|hui|ji|dang|zi|rong|hun|xing|luo|ying|xun|jin|sun|yin|mai|hong|zhou|yao|du|wei|li|dou|fu|ren|yin|he|bi|bu|yun|di|tu|sui|sui|cheng|chen|wu|bie|xi|geng|li|pu|zhu|mo|li|zhuang|zuo|tuo|qiu|sha|suo|chen|peng|ju|mei|meng|xing|jing|che|shen|jun|yan|ting|you|cuo|guan|han|you|cuo|jia|wang|su|niu|shao|xian|lang|fu|e|mo|wen|jie|nan|mu|kan|lai|lian|shi|wo|tu|xian|huo|you|ying|ying|gong|chun|mang|mang|ci|wan|jing|di|qu|dong|jian|zou|gu|la|lu|ju|wei|jun|nie|kun|he|pu|zai|gao|guo|fu|lun|chang|chou|song|chui|zhan|men|cai|ba|li|tu|bo|han|bao|qin|juan|xi|qin|di|jie|pu|dang|jin|qiao|tai|geng|hua|gu|ling|fei|qin|an|wang|beng|zhou|yan|ju|jian|lin|tan|shu|tian|dao|hu|qi|he|cui|tao|chun|bi|chang|huan|fei|lai|qi|meng|ping|wei|dan|sha|huan|yan|yi|tiao|qi|wan|ce|nai|zhen|tuo|jiu|tie|luo|bi|yi|pan|bo|pao|ding|ying|ying|ying|xiao|sa|qiu|ke|xiang|wan|yu|yu|fu|lian|xuan|xuan|nan|ce|wo|chun|xiao|yu|bian|mao|an|e|luo|ying|kuo|kuo|jiang|mian|zuo|zuo|zu|bao|rou|xi|ye|an|qu|jian|fu|lv|jing|pen|feng|hong|hong|hou|yan|tu|zhu|zi|xiang|ren|ge|qia|qing|mi|huang|shen|pu|gai|dong|zhou|jian|wei|bo|wei|pa|ji|hu|zang|jia|duan|yao|sui|cong|quan|wei|zhen|kui|ting|hun|xi|shi|qi|lan|zong|yao|yuan|mei|yun|shu|di|zhuan|guan|ran|xue|chan|kai|kui|hua|jiang|lou|wei|pai|you|sou|yin|shi|chun|shi|yun|zhen|lang|ru|meng|li|que|suan|yuan|li|ju|xi|bang|chu|xu|tu|liu|huo|dian|qian|zu|po|cuo|yuan|chu|yu|kuai|pan|pu|pu|na|shuo|xi|fen|yun|zheng|jian|ji|ruo|cang|en|mi|hao|sun|zhen|ming|sou|xu|liu|xi|gu|lang|rong|weng|gai|cuo|shi|tang|luo|ru|suo|xuan|bei|yao|gui|bi|zong|gun|zuo|tiao|ce|pei|lan|dan|ji|li|shen|lang|yu|ling|ying|mo|diao|tiao|mao|tong|chu|peng|an|lian|cong|xi|ping|qiu|jin|chun|jie|wei|tui|cao|yu|yi|zi|liao|bi|lu|xu|bu|zhang|lei|qiang|man|yan|ling|ji|biao|gun|han|di|su|lu|she|shang|di|mie|xun|man|bo|di|cuo|zhe|shen|xuan|wei|hu|ao|mi|lou|cu|zhong|cai|po|jiang|mi|cong|niao|hui|juan|yin|jian|nian|shu|yin|guo|chen|hu|sha|kou|qian|ma|zang|ze|qiang|dou|lian|lin|kou|ai|bi|li|wei|ji|qian|sheng|fan|meng|ou|chan|dian|xun|jiao|rui|rui|lei|yu|qiao|chu|hua|jian|mai|yun|bao|you|qu|lu|rao|hui|e|ti|fei|jue|zui|fa|ru|fen|kui|shun|rui|ya|xu|fu|jue|dang|wu|dong|si|xiao|xi|long|wen|shao|qi|jian|yun|sun|ling|yu|xia|weng|ji|hong|si|nong|lei|xuan|yun|yu|xi|hao|bao|hao|ai|wei|hui|hui|ji|ci|xiang|wan|mie|yi|leng|jiang|can|shen|qiang|lian|ke|yuan|da|ti|tang|xue|bi|zhan|sun|xian|fan|ding|xie|gu|xie|shu|jian|hao|hong|sa|xin|xun|yao|bai|sou|shu|xun|dui|pin|wei|ning|chou|mai|ru|piao|tai|ji|zao|chen|zhen|er|ni|ying|gao|cong|xiao|qi|fa|jian|xu|kui|ji|bian|diao|mi|lan|jin|cang|miao|qiong|qie|xian|liao|ou|xian|su|lv|yi|xu|xie|li|yi|la|lei|jiao|di|zhi|bei|teng|yao|mo|huan|biao|fan|sou|tan|tui|qiong|qiao|wei|liu|hui|ou|gao|yun|bao|li|shu|chu|ai|lin|zao|xuan|qin|lai|huo|tuo|wu|rui|rui|qi|heng|lu|su|tui|meng|yun|ping|yu|xun|ji|jiong|xuan|mo|qiu|su|jiong|peng|nie|bo|rang|yi|xian|yu|ju|lian|lian|yin|qiang|ying|long|tou|hua|yue|ling|qu|yao|fan|mei|han|kui|lan|ji|dang|man|lei|lei|hui|feng|zhi|wei|kui|zhan|huai|li|ji|mi|lei|huai|luo|ji|kui|lu|jian|sa|teng|lei|quan|xiao|yi|luan|men|bie|hu|hu|lu|nve|lv|si|xiao|qian|chu|hu|xu|cuo|fu|xu|xu|lu|hu|yu|hao|jiao|ju|guo|bao|yan|zhan|zhan|kui|bin|xi|shu|chong|qiu|diao|ji|qiu|ding|shi|xia|jue|zhe|she|yu|han|zi|hong|hui|meng|ge|sui|xia|chai|shi|yi|ma|xiang|fang|e|ba|chi|qian|wen|wen|rui|bang|pi|yue|yue|jun|qi|tong|yin|qi|can|yuan|jue|hui|qin|qi|zhong|ya|hao|mu|wang|fen|fen|hang|gong|zao|fu|ran|jie|fu|chi|dou|bao|xian|ni|dai|qiu|you|zha|ping|chi|you|he|han|ju|li|fu|ran|zha|gou|pi|pi|xian|zhu|diao|bie|bing|gu|zhan|qu|she|tie|ling|gu|dan|gu|ying|li|cheng|qu|mou|ge|ci|hui|hui|mang|fu|yang|wa|lie|zhu|yi|xian|kuo|jiao|li|yi|ping|qi|ha|she|yi|wang|mo|qiong|qie|gui|qiong|zhi|man|lao|zhe|jia|nao|si|qi|xing|jie|qiu|shao|yong|jia|tui|che|bei|e|han|shu|xuan|feng|shen|shen|fu|xian|zhe|wu|fu|li|lang|bi|chu|yuan|you|jie|dan|yan|ting|dian|tui|hui|wo|zhi|song|fei|ju|mi|qi|qi|yu|jun|la|meng|qiang|si|xi|lun|li|die|tiao|tao|kun|han|han|yu|bang|fei|pi|wei|dun|yi|yuan|suo|quan|qian|rui|ni|qing|wei|liang|guo|wan|dong|e|ban|di|wang|can|yang|ying|guo|chan|ding|la|ke|jie|xie|ting|mao|xu|mian|yu|jie|shi|xuan|huang|yan|bian|rou|wei|fu|yuan|mei|wei|fu|ru|xie|you|qiu|mao|xia|ying|shi|chong|tang|zhu|zong|ti|fu|yuan|kui|meng|la|du|hu|qiu|die|li|wo|yun|qu|nan|lou|chun|rong|ying|jiang|ban|lang|pang|si|xi|ci|xi|yuan|weng|lian|sou|ban|rong|rong|ji|wu|xiu|han|qin|yi|bi|hua|tang|yi|du|nai|he|hu|gui|ma|ming|yi|wen|ying|te|zhong|cang|sao|qi|man|tiao|shang|shi|cao|chi|di|ao|lu|wei|zhi|tang|chen|piao|qu|pi|yu|jian|luo|lou|qin|zhong|yin|jiang|shuai|wen|xiao|wan|zhe|zhe|ma|ma|guo|liu|mao|xi|cong|li|man|xiao|chang|zhang|mang|xiang|mo|zui|si|qiu|te|zhi|peng|peng|jiao|qu|bie|liao|pan|gui|xi|ji|zhuan|huang|fei|lao|jue|jue|hui|yin|chan|jiao|shan|nao|xiao|wu|chong|xun|si|chu|cheng|dang|li|xie|shan|yi|jing|da|chan|qi|ci|xiang|she|luo|qin|ying|chai|li|zei|xuan|lian|zhu|ze|xie|mang|xie|qi|rong|jian|meng|hao|ru|huo|zhuo|jie|pin|he|mie|fan|lei|jie|la|min|li|chun|li|qiu|nie|lu|du|xiao|zhu|long|li|long|feng|ye|pi|nang|gu|juan|ying|shu|xi|can|qu|quan|du|can|man|qu|jie|zhu|zhuo|xue|huang|nv|pei|nv|xin|zhong|mai|er|ka|mie|xi|xing|yan|kan|yuan|qu|ling|xuan|shu|xian|tong|xiang|jie|xian|ya|hu|wei|dao|chong|wei|dao|zhun|heng|qu|yi|yi|bu|gan|yu|biao|cha|yi|shan|chen|fu|gun|fen|shuai|jie|na|zhong|dan|yi|zhong|zhong|jie|zhi|xie|ran|zhi|ren|qin|jin|jun|yuan|mei|chai|ao|niao|hui|ran|jia|tuo|ling|dai|bao|pao|yao|zuo|bi|shao|tan|ju|he|xue|xiu|zhen|yi|pa|bo|di|wa|fu|gun|zhi|zhi|ran|pan|yi|mao|tuo|na|gou|xuan|zhe|qu|bei|yu|xi|mi|bo|bo|fu|chi|chi|ku|ren|jiang|jia|jian|bo|jie|er|ge|ru|zhu|gui|yin|cai|lie|ka|xing|zhuang|dang|xu|kun|ken|niao|shu|jia|kun|cheng|li|juan|shen|pou|ge|yi|yu|zhen|liu|qiu|qun|ji|yi|bu|zhuang|shui|sha|qun|li|lian|lian|ku|jian|fou|chan|bi|kun|tao|yuan|ling|chi|chang|chou|duo|biao|liang|shang|pei|pei|fei|yuan|luo|guo|yan|du|ti|zhi|ju|yi|qi|guo|gua|ken|qi|ti|ti|fu|chong|xie|bian|die|kun|duan|xiu|xiu|he|yuan|bao|bao|fu|yu|tuan|yan|hui|bei|chu|lv|pao|dan|yun|ta|gou|da|huai|rong|yuan|ru|nai|jiong|suo|ban|tui|chi|sang|niao|ying|jie|qian|huai|ku|lian|lan|li|zhe|shi|lv|yi|die|xie|xian|wei|biao|cao|ji|qiang|sen|bao|xiang|bi|fu|jian|zhuan|jian|cui|ji|dan|za|fan|bo|xiang|xin|bie|rao|man|lan|ao|ze|gui|cao|sui|nong|chan|lian|bi|jin|dang|shu|tan|bi|lan|fu|ru|zhi|dui|shu|wa|shi|bai|xie|bo|chen|lai|long|xi|xian|lan|zhe|dai|ju|zan|shi|jian|pan|yi|lan|ya|xi|xi|yao|feng|tan|fu|fiao|fu|ba|he|ji|ji|jian|guan|bian|yan|gui|jue|pian|mao|mi|mi|mie|shi|si|chan|luo|jue|mi|tiao|lian|yao|zhi|jun|xi|shan|wei|xi|tian|yu|lan|e|du|qin|pang|ji|ming|ying|gou|qu|zhan|jin|guan|deng|jian|luo|qu|jian|wei|jue|qu|luo|lan|shen|di|guan|jian|guan|yan|gui|mi|shi|chan|lan|jue|ji|xi|di|tian|yu|gou|jin|qu|jiao|qiu|jin|cu|jue|zhi|chao|ji|gu|dan|zi|di|shang|hua|quan|ge|shi|jie|gui|gong|chu|jie|hun|qiu|xing|su|ni|ji|lu|zhi|zha|bi|xing|hu|shang|gong|zhi|xue|chu|xi|yi|li|jue|xi|yan|xi|yan|yan|ding|fu|qiu|qiu|jiao|hong|ji|fan|xun|diao|hong|chai|tao|xu|jie|yi|ren|xun|yin|shan|qi|tuo|ji|xun|yin|e|fen|ya|yao|song|shen|yin|xin|jue|xiao|ne|chen|you|zhi|xiong|fang|xin|chao|she|yan|sa|zhun|xu|yi|yi|su|chi|he|shen|he|xu|zhen|zhu|zheng|gou|zi|zi|zhan|gu|fu|jian|die|ling|di|yang|li|nao|pan|zhou|gan|yi|ju|yao|zha|yi|yi|qu|zhao|ping|bi|xiong|qu|ba|da|zu|tao|zhu|ci|zhe|yong|xu|xun|yi|huang|he|shi|cha|xiao|shi|hen|cha|gou|gui|quan|hui|jie|hua|gai|xiang|wei|shen|zhou|tong|mi|zhan|ming|e|hui|yan|xiong|gua|er|bing|tiao|yi|lei|zhu|kuang|kua|wu|yu|teng|ji|zhi|ren|cu|lang|e|kuang|ei|shi|ting|dan|bei|chan|you|keng|qiao|qin|shua|an|yu|xiao|cheng|jie|xian|wu|wu|gao|song|bu|hui|jing|shuo|zhen|shuo|du|hua|chang|shui|jie|ke|qu|cong|xiao|sui|wang|xian|fei|chi|ta|yi|ni|yin|diao|pi|zhuo|chan|chen|zhun|ji|qi|tan|zhui|wei|ju|qing|dong|zheng|ze|zou|qian|zhuo|liang|jian|chu|hao|lun|shen|biao|hua|pian|yu|die|xu|pian|shi|xuan|shi|hun|hua|e|zhong|di|xie|fu|pu|ting|jian|qi|yu|zi|zhuan|xi|hui|yin|an|xian|nan|chen|feng|zhu|yang|yan|huang|xuan|ge|nuo|qi|mou|ye|wei|xing|teng|zhou|shan|jian|po|kui|huang|huo|ge|ying|mi|xiao|mi|xi|qiang|chen|xue|ti|su|bang|chi|qian|shi|jiang|yuan|xie|he|tao|yao|yao|lu|yu|biao|cong|qing|li|mo|mo|shang|zhe|miu|jian|ze|jie|lian|lou|can|ou|gun|xi|zhuo|ao|ao|jin|zhe|yi|hu|jiang|man|chao|han|hua|chan|xu|zeng|se|xi|zha|dui|zheng|nao|lan|e|ying|jue|ji|zun|jiao|bo|hui|zhuan|wu|zen|zha|shi|qiao|tan|zen|pu|sheng|xuan|zao|tan|dang|sui|xian|ji|jiao|jing|zhan|nang|yi|ai|zhan|pi|hui|hua|yi|yi|shan|rang|nou|qian|dui|ta|hu|zhou|hao|ai|ying|jian|yu|jian|hui|du|zhe|xuan|zan|lei|shen|wei|chan|li|yi|bian|zhe|yan|e|chou|wei|chou|yao|chan|rang|yin|lan|chen|xie|nie|huan|zan|yi|dang|zhan|yan|du|yan|ji|ding|fu|ren|ji|jie|hong|tao|rang|shan|qi|tuo|xun|yi|xun|ji|ren|jiang|hui|ou|ju|ya|ne|xu|e|lun|xiong|song|feng|she|fang|jue|zheng|gu|he|ping|zu|shi|xiong|zha|su|zhen|di|zhou|ci|qu|zhao|bi|yi|yi|kuang|lei|shi|gua|shi|ji|hui|cheng|zhu|shen|hua|dan|gou|quan|gui|xun|yi|zheng|gai|xiang|cha|hun|xu|zhou|jie|wu|yu|qiao|wu|gao|you|hui|kuang|shuo|song|ei|qing|zhu|zou|nuo|du|zhuo|fei|ke|wei|yu|shui|shen|diao|chan|liang|zhun|sui|tan|shen|yi|mou|chen|die|huang|jian|xie|xue|ye|wei|e|yu|xuan|chan|zi|an|yan|di|mi|pian|xu|mo|dang|su|xie|yao|bang|shi|qian|mi|jin|man|zhe|jian|miu|tan|zen|qiao|lan|pu|jue|yan|qian|zhan|chen|gu|qian|hong|xia|ji|hong|han|hong|xi|xi|huo|liao|han|du|long|dou|jiang|qi|shi|li|deng|wan|bi|shu|xian|feng|zhi|zhi|yan|yan|shi|chu|hui|tun|yi|tun|yi|jian|ba|hou|e|chu|xiang|huan|jian|ken|gai|ju|fu|xi|bin|hao|yu|zhu|jia|fen|xi|bo|wen|huan|bin|di|zong|fen|yi|zhi|bao|chai|an|pi|na|pi|gou|na|you|diao|mo|si|xiu|huan|kun|he|hao|mo|an|mao|li|ni|bi|yu|jia|tuan|mao|pi|xi|yi|ju|mo|chu|tan|huan|jue|bei|zhen|yuan|fu|cai|gong|te|yi|hang|wan|pin|huo|fan|tan|guan|ze|zhi|er|zhu|shi|bi|zi|er|gui|pian|bian|mai|dai|sheng|kuang|fei|tie|yi|chi|mao|he|bi|lu|lin|hui|gai|pian|zi|jia|xu|zei|jiao|gai|zang|jian|ying|xun|zhen|she|bin|bin|qiu|she|chuan|zang|zhou|lai|zan|ci|chen|shang|tian|pei|geng|xian|mai|jian|sui|fu|tan|cong|cong|zhi|ji|zhang|du|jin|xiong|chun|yun|bao|zai|lai|feng|cang|ji|sheng|yi|zhuan|fu|gou|sai|ze|liao|yi|bai|chen|wan|zhi|zhui|biao|yun|zeng|dan|zan|yan|pu|shan|wan|ying|jin|gan|xian|zang|bi|du|shu|yan|shang|xuan|long|gan|zang|bei|zhen|fu|yuan|gong|cai|ze|xian|bai|zhang|huo|zhi|fan|tan|pin|bian|gou|zhu|guan|er|jian|ben|shi|tie|gui|kuang|dai|mao|fei|he|yi|zei|zhi|jia|hui|zi|lin|lu|zang|zi|gai|jin|qiu|zhen|lai|she|fu|du|ji|shu|shang|ci|bi|zhou|geng|pei|dan|lai|feng|zhui|fu|zhuan|sai|ze|yan|zan|yun|zeng|shan|ying|gan|chi|xi|she|nan|tong|xi|cheng|he|cheng|zhe|xia|tang|zou|zou|li|jiu|fu|zhao|gan|qi|shan|qiong|yin|xian|zi|jue|qin|chi|ci|chen|chen|die|ju|chao|di|xi|zhan|jue|yue|qu|ji|chi|chu|gua|xue|zi|tiao|duo|lie|gan|suo|cu|xi|zhao|su|yin|ju|jian|que|tang|chuo|cui|lu|qu|dang|qiu|zi|ti|qu|chi|huang|qiao|qiao|jiao|zao|ti|er|zan|zan|zu|pa|bao|ku|ke|dun|jue|fu|chen|jian|fang|zhi|ta|yue|ba|qi|yue|qiang|tuo|tai|yi|nian|ling|mei|ba|die|ku|tuo|jia|ci|pao|qia|zhu|ju|dian|zhi|fu|pan|ju|shan|bo|ni|ju|li|gen|yi|ji|duo|xian|jiao|duo|zhu|quan|kua|zhuai|gui|qiong|kui|xiang|chi|lu|pian|zhi|jia|tiao|cai|jian|da|qiao|bi|xian|duo|ji|ju|ji|shu|tu|chu|jing|nie|xiao|bu|xue|cun|mu|shu|liang|yong|jiao|chou|qiao|mou|ta|jian|qi|wo|wei|chuo|jie|ji|nie|ju|nie|lun|lu|leng|huai|ju|chi|wan|quan|ti|bo|zu|qie|yi|cu|zong|cai|zong|peng|zhi|zheng|dian|zhi|yu|duo|dun|chuan|yong|zhong|di|zha|chen|chuai|jian|gua|tang|ju|fu|zu|die|pian|rou|nuo|ti|cha|tui|jian|dao|cuo|qi|ta|qiang|nian|dian|ti|ji|nie|pan|liu|zan|bi|chong|lu|liao|cu|tang|dai|su|xi|kui|ji|zhi|qiang|di|pan|zong|lian|beng|zao|nian|bie|tui|ju|deng|ceng|xian|fan|chu|zhong|dun|bo|cu|cu|jue|jue|lin|ta|qiao|jue|pu|liao|dun|cuan|guan|zao|da|bi|bi|zhu|ju|chu|qiao|dun|chou|ji|wu|yue|nian|lin|lie|zhi|li|zhi|chan|chu|duan|wei|long|lin|xian|wei|zuan|lan|xie|rang|sa|nie|ta|qu|ji|cuan|cuo|xi|kui|jue|lin|shen|gong|dan|fen|qu|ti|duo|duo|gong|lang|ren|luo|ai|ji|ju|tang|kong|lao|yan|mei|kang|qu|lou|lao|duo|zhi|yan|ti|dao|ying|yu|che|ya|gui|jun|wei|yue|xin|dai|xuan|fan|ren|shan|kuang|shu|tun|chen|dai|e|na|qi|mao|ruan|kuang|qian|zhuan|hong|hu|qu|kuang|di|ling|dai|ao|zhen|fan|kuang|yang|peng|bei|gu|gu|pao|zhu|rong|e|ba|zhou|zhi|yao|ke|yi|zhi|shi|ping|er|gong|ju|jiao|guang|lu|kai|quan|zhou|zai|zhi|she|liang|yu|shao|you|wan|yin|zhe|wan|fu|qing|zhou|ni|leng|zhe|zhan|liang|zi|hui|wang|chuo|guo|kan|yi|peng|qian|gun|nian|ping|guan|bei|lun|pai|liang|ruan|rou|ji|yang|xian|chuan|cou|chun|ge|you|hong|shu|fu|zi|fu|wen|ben|zhan|yu|wen|tao|gu|zhen|xia|yuan|lu|jiao|chao|zhuan|wei|hun|xue|zhe|jiao|zhan|bu|lao|fen|fan|lin|ge|se|kan|huan|yi|ji|zhui|er|yu|jian|hong|lei|pei|li|li|lu|lin|che|ya|gui|xuan|dai|ren|zhuan|e|lun|ruan|hong|gu|ke|lu|zhou|zhi|yi|hu|zhen|li|yao|qing|shi|zai|zhi|jiao|zhou|quan|lu|jiao|zhe|fu|liang|nian|bei|hui|gun|wang|liang|chuo|zi|cou|fu|ji|wen|shu|pei|yuan|xia|nian|lu|zhe|lin|xin|gu|ci|ci|pi|zui|bian|la|la|ci|xue|ban|bian|bian|bian|xue|bian|ban|ci|bian|bian|chen|ru|nong|nong|chan|chuo|chuo|yi|reng|bian|bian|shi|yu|liao|da|chan|gan|qian|yu|yu|qi|xun|yi|guo|mai|qi|za|wang|tu|zhun|ying|da|yun|jin|hang|ya|fan|wu|da|e|hai|zhe|da|jin|yuan|wei|lian|chi|che|ni|tiao|zhi|yi|jiong|jia|chen|dai|er|di|po|zhu|die|ze|tao|shu|tuo|qu|jing|hui|dong|you|mi|beng|ji|nai|yi|jie|zhui|lie|xun|tui|song|shi|tao|pang|hou|ni|dun|jiong|xuan|xun|bu|you|xiao|qiu|tou|zhu|qiu|di|di|tu|jing|ti|dou|yi|zhe|tong|guang|wu|shi|cheng|su|zao|qun|feng|lian|suo|hui|li|gu|lai|ben|cuo|jue|beng|huan|dai|lu|you|zhou|jin|yu|chuo|kui|wei|ti|yi|da|yuan|luo|bi|nuo|yu|dang|sui|dun|sui|yan|chuan|chi|ti|yu|shi|zhen|you|yun|e|bian|guo|e|xia|huang|qiu|dao|da|wei|nan|yi|gou|yao|chou|liu|xun|ta|di|chi|yuan|su|ta|qian|ma|yao|guan|zhang|ao|shi|ca|chi|su|zao|zhe|dun|di|lou|chi|cuo|lin|zun|rao|qian|xuan|yu|yi|e|liao|ju|shi|bi|yao|mai|xie|sui|hai|zhan|teng|er|miao|bian|bian|la|li|yuan|yao|luo|li|yi|ting|deng|qi|yong|shan|han|yu|mang|ru|qiong|xi|kuang|fu|kang|bin|fang|xing|na|xin|shen|bang|yuan|cun|huo|xie|bang|wu|ju|you|han|tai|qiu|bi|pi|bing|shao|bei|wa|di|zou|ye|lin|kuang|gui|zhu|shi|ku|yu|gai|he|qie|zhi|ji|huan|hou|xing|jiao|xi|gui|nuo|lang|jia|kuai|zheng|lang|yun|yan|cheng|dou|xi|lv|fu|wu|fu|gao|hao|lang|jia|geng|jun|ying|bo|xi|bei|li|yun|bu|xiao|qi|pi|qing|guo|zhou|tan|zou|ping|lai|ni|chen|you|bu|xiang|dan|ju|yong|qiao|yi|dou|yan|mei|ruo|bei|e|shu|juan|yu|yun|hou|kui|xiang|xiang|sou|tang|ming|xi|ru|chu|zi|zou|ye|wu|xiang|yun|hao|yong|bi|mao|chao|fu|liao|yin|zhuan|hu|qiao|yan|zhang|man|qiao|xu|deng|bi|xun|bi|zeng|wei|zheng|mao|shan|lin|po|dan|meng|ye|cao|kuai|feng|meng|zou|kuang|lian|zan|chan|you|ji|yan|chan|cuo|ling|huan|xi|feng|zan|li|you|ding|qiu|zhuo|pei|zhou|yi|gan|yu|jiu|yan|zui|mao|zhen|xu|dou|zhen|fen|yuan|fu|yun|tai|tian|qia|tuo|cu|han|gu|su|po|chou|zai|ming|lao|chuo|chou|you|tong|zhi|xian|jiang|cheng|yin|tu|jiao|mei|ku|suan|lei|pu|zui|hai|yan|shai|niang|wei|lu|lan|yan|tao|pei|zhan|chun|tan|zui|zhui|cu|kun|ti|xian|du|hu|xu|xing|tan|qiu|chun|yun|po|ke|sou|mi|quan|chou|cuo|yun|yong|ang|zha|hai|tang|jiang|piao|chen|yu|li|zao|lao|yi|jiang|bu|jiao|xi|tan|fa|nong|yi|li|ju|yan|yi|niang|ru|xun|chou|yan|ling|mi|mi|niang|xin|jiao|shai|mi|yan|bian|cai|shi|you|shi|shi|li|zhong|ye|liang|li|jin|jin|ga|yi|liao|dao|zhao|ding|po|qiu|ba|fu|zhen|zhi|ba|luan|fu|nai|diao|shan|qiao|kou|chuan|zi|fan|hua|hua|han|gang|qi|mang|ri|di|si|xi|yi|chai|shi|tu|xi|nv|qian|qiu|jian|pi|ye|jin|ba|fang|chen|xing|dou|yue|qian|fu|bu|na|xin|e|jue|dun|gou|yin|qian|ban|sa|ren|chao|niu|fen|yun|yi|qin|pi|guo|hong|yin|jun|diao|yi|zhong|xi|gai|ri|huo|tai|kang|yuan|lu|e|qin|duo|zi|ni|tu|shi|min|gu|ke|ling|bing|si|gu|bo|pi|yu|si|zuo|bu|you|tian|jia|zhen|shi|shi|zhi|ju|chan|shi|shi|xuan|zhao|bao|he|bi|sheng|chu|shi|bo|zhu|chi|za|po|tong|qian|fu|zhai|mao|qian|fu|li|yue|pi|yang|ban|bo|jie|gou|shu|zheng|mu|xi|xi|di|jia|mu|tan|huan|yi|si|kuang|ka|bei|jian|tong|xing|hong|jiao|chi|er|ge|bing|shi|mou|jia|yin|jun|zhou|chong|xiang|tong|mo|lei|ji|yu|xu|ren|zun|zhi|qiong|shan|chi|xian|xing|quan|pi|tie|zhu|xiang|ming|kua|yao|xian|xian|xiu|jun|cha|lao|ji|pi|ru|mi|yi|yin|guang|an|diu|you|se|kao|qian|luan|si|ai|diao|han|rui|shi|keng|qiu|xiao|zhe|xiu|zang|ti|cuo|gua|hong|zhong|tou|lv|mei|lang|wan|xin|yun|bei|wu|su|yu|chan|ding|bo|han|jia|hong|cuan|feng|chan|wan|zhi|si|xuan|hua|yu|tiao|kuang|zhuo|lve|xing|qin|shen|han|lve|ye|chu|zeng|ju|xian|e|mang|pu|li|pan|rui|cheng|gao|li|te|bing|zhu|zhen|tu|liu|zui|ju|chang|yuan|jian|gang|diao|tao|chang|lun|guo|ling|pi|lu|li|qiang|pou|juan|min|zui|peng|an|pi|xian|ya|zhui|lei|a|kong|ta|kun|du|nei|chui|zi|zheng|ben|nie|zong|chun|tan|ding|qi|qian|zhui|ji|yu|jin|guan|mao|chang|tian|xi|lian|tao|gu|cuo|shu|zhen|lu|meng|lu|hua|biao|ga|lai|ken|fang|wu|nai|wan|zan|hu|de|xian|pian|huo|liang|fa|men|kai|ying|di|lian|guo|xian|du|tu|wei|zong|fu|rou|ji|e|jun|chen|ti|zha|hu|yang|duan|xia|yu|keng|sheng|huang|wei|fu|zhao|cha|qie|shi|hong|kui|tian|mou|qiao|qiao|hou|tou|cong|huan|ye|min|jian|duan|jian|song|kui|hu|xuan|zhe|jie|zhen|bian|zhong|zi|xiu|ye|mei|pai|ai|jie|qian|mei|suo|da|bang|xia|lian|suo|kai|liu|yao|ye|nou|weng|rong|tang|suo|qiang|li|shuo|chui|bo|pan|da|bi|sang|gang|zi|wu|ying|huang|tiao|liu|kai|sun|sha|sou|wan|hao|zhen|zhen|lang|yi|yuan|tang|nie|xi|jia|ge|ma|juan|song|zu|suo|xia|feng|wen|na|lu|suo|ou|zu|tuan|xiu|guan|xuan|lian|shou|ao|man|mo|luo|bi|wei|liu|di|san|zong|yi|lu|ao|keng|qiang|cui|qi|chang|tang|man|yong|chan|feng|jing|biao|shu|lou|xiu|cong|long|zan|jian|cao|li|xia|xi|kang|shuang|beng|zhang|qian|cheng|lu|hua|ji|pu|hui|qiang|po|lin|se|xiu|san|cheng|kui|si|liu|nao|huang|pie|sui|fan|qiao|quan|yang|tang|xiang|jue|jiao|zun|liao|qie|lao|dui|xin|zan|ji|jian|zhong|deng|ya|ying|dui|jue|nou|zan|pu|tie|fan|cheng|ding|shan|kai|jian|fei|sui|lu|juan|hui|yu|lian|zhuo|qiao|jian|zhuo|lei|bi|tie|huan|ye|duo|guo|dang|ju|fen|da|bei|yi|ai|zong|xun|diao|zhu|heng|zhui|ji|nie|he|huo|qing|bin|ying|kui|ning|xu|jian|jian|qian|cha|zhi|mie|li|lei|ji|zuan|kuang|shang|peng|la|du|shuo|chuo|lv|biao|bao|lu|xian|kuan|long|e|lu|xin|jian|lan|bo|jian|yao|chan|xiang|jian|xi|guan|cang|nie|lei|cuan|qu|pan|luo|zuan|luan|zao|nie|jue|tang|zhu|lan|jin|ga|yi|zhen|ding|zhao|po|liao|tu|qian|chuan|shan|sa|fan|diao|men|nv|yang|chai|xing|gai|bu|tai|ju|dun|chao|zhong|na|bei|gang|ban|qian|yao|qin|jun|wu|gou|kang|fang|huo|tou|niu|ba|yu|qian|zheng|qian|gu|bo|ke|po|bu|bo|yue|zuan|mu|tan|jia|dian|you|tie|bo|ling|shuo|qian|mao|bao|shi|xuan|ta|bi|ni|pi|duo|xing|kao|lao|er|mang|ya|you|cheng|jia|ye|nao|zhi|dang|tong|lv|diao|yin|kai|zha|zhu|xi|ding|diu|xian|hua|quan|sha|ha|diao|ge|ming|zheng|se|jiao|yi|chan|chong|tang|an|yin|ru|zhu|lao|pu|wu|lai|te|lian|keng|xiao|suo|li|zeng|chu|guo|gao|e|xiu|cuo|lve|feng|xin|liu|kai|jian|rui|ti|lang|qin|ju|a|qiang|zhe|nuo|cuo|mao|ben|qi|de|ke|kun|chang|xi|gu|luo|chui|zhui|jin|zhi|xian|juan|huo|pei|tan|ding|jian|ju|meng|zi|qie|ying|kai|qiang|si|e|cha|qiao|zhong|duan|sou|huang|huan|ai|du|mei|lou|zi|fei|mei|mo|zhen|bo|ge|nie|tang|juan|nie|na|liu|gao|bang|yi|jia|bin|rong|biao|tang|man|luo|beng|yong|jing|di|zu|xuan|liu|chan|jue|liao|pu|lu|dui|lan|pu|cuan|qiang|deng|huo|lei|huan|zhuo|lian|yi|cha|biao|la|chan|xiang|zhang|chang|jiu|ao|die|qu|liao|mi|zhang|men|ma|shuan|shan|huo|men|yan|bi|han|bi|shan|kai|kang|beng|hong|run|san|xian|xian|jian|min|xia|shui|dou|zha|nao|zhan|peng|xia|ling|bian|bi|run|ai|guan|ge|ge|fa|chu|hong|gui|min|se|kun|lang|lv|ting|sha|ju|yue|yue|chan|qu|lin|chang|shai|kun|yan|wen|yan|e|hun|yu|wen|hong|bao|hong|qu|yao|wen|ban|an|wei|yin|kuo|que|lan|du|quan|feng|tian|nie|ta|kai|he|que|chuang|guan|dou|qi|kui|tang|guan|piao|kan|xi|hui|chan|pi|dang|huan|ta|wen|ta|men|shuan|shan|yan|han|bi|wen|chuang|run|wei|xian|hong|jian|min|kang|men|zha|nao|gui|wen|ta|min|lv|kai|fa|ge|he|kun|jiu|yue|lang|du|yu|yan|chang|xi|wen|hun|yan|e|chan|lan|qu|hui|kuo|que|he|tian|da|que|han|huan|fu|fu|le|dui|xin|qian|wu|gai|zhi|yin|yang|dou|e|sheng|ban|pei|keng|yun|ruan|zhi|pi|jing|fang|yang|yin|zhen|jie|cheng|e|qu|di|zu|zuo|dian|ling|a|tuo|tuo|bei|bing|fu|ji|lu|long|chen|xing|duo|lou|mo|jiang|shu|duo|xian|er|gui|yu|gai|shan|jun|qiao|xing|chun|fu|bi|xia|shan|sheng|zhi|pu|dou|yuan|zhen|chu|xian|dao|nie|yun|xian|pei|fei|zou|yi|dui|lun|yin|ju|chui|chen|pi|ling|tao|xian|lu|sheng|xian|yin|zhu|yang|reng|xia|chong|yan|yin|shu|di|yu|long|wei|wei|nie|dui|sui|an|huang|jie|sui|yin|gai|yan|hui|ge|yun|wu|kui|ai|xi|tang|ji|zhang|dao|ao|xi|yin|sa|rao|lin|tui|deng|jiao|sui|sui|ao|xian|fen|ni|er|ji|dao|xi|yin|zhi|hui|long|xi|li|li|li|zhui|hu|zhi|sun|juan|nan|yi|que|yan|qin|qian|xiong|ya|ji|gu|huan|zhi|gou|juan|ci|yong|ju|chu|hu|za|luo|yu|chou|diao|sui|han|wo|shuang|guan|chu|za|yong|ji|xi|chou|liu|li|nan|xue|za|ji|ji|yu|yu|xue|na|fou|se|mu|wen|fen|pang|yun|li|chi|yang|ling|lei|an|bao|wu|dian|dang|hu|wu|diao|xu|ji|mu|chen|xiao|zha|ting|zhen|pei|mei|ling|qi|zhou|huo|sha|fei|hong|zhan|yin|ni|zhu|tun|lin|ling|dong|ying|wu|ling|shuang|ling|xia|hong|yin|mai|mai|yun|liu|meng|bin|wu|wei|kuo|yin|xi|yi|ai|dan|teng|xian|yu|lu|long|dai|ji|pang|yang|ba|pi|wei|feng|xi|ji|mai|meng|meng|lei|li|huo|ai|fei|dai|long|ling|ai|feng|li|bao|he|he|he|bing|qing|qing|jing|tian|zhen|jing|cheng|qing|jing|jing|dian|jing|tian|fei|fei|kao|mi|mian|mian|bao|ye|tian|hui|ye|ge|ding|cha|qian|ren|di|du|wu|ren|qin|jin|xue|niu|ba|yin|sa|na|mo|zu|da|ban|yi|yao|tao|bei|jie|hong|pao|yang|bing|yin|ge|tao|jie|xie|an|an|hen|gong|qia|da|qiao|ting|man|ying|sui|tiao|qiao|xuan|kong|beng|ta|shang|bing|kuo|ju|la|xie|rou|bang|eng|qiu|qiu|he|qiao|mu|ju|jian|bian|di|jian|wen|tao|gou|ta|bei|xie|pan|ge|bi|kuo|tang|lou|gui|qiao|xue|ji|jian|jiang|chan|da|hu|xian|qian|du|wa|jian|lan|wei|ren|fu|mei|quan|ge|wei|qiao|han|chang|kuo|rou|yun|she|wei|ge|bai|tao|gou|yun|gao|bi|wei|sui|du|wa|du|wei|ren|fu|han|wei|yun|tao|jiu|jiu|xian|xie|xian|ji|yin|za|yun|shao|le|peng|huang|ying|yun|peng|an|yin|xiang|hu|ye|ding|qing|kui|xiang|shun|han|xu|yi|xu|e|song|kui|qi|hang|yu|wan|ban|dun|di|dan|pan|po|ling|che|jing|lei|he|qiao|e|e|wei|xie|kuo|shen|yi|yi|hai|dui|yu|ping|lei|fu|jia|tou|hui|kui|jia|luo|ting|cheng|ying|yun|hu|han|jing|tui|tui|pin|lai|tui|zi|zi|chui|ding|lai|tan|han|qian|ke|cui|xuan|qin|yi|sai|ti|e|e|yan|wen|kan|yong|zhuan|yan|xian|xin|yi|yuan|sang|dian|dian|jiang|kui|lei|lao|piao|wai|man|cu|yao|hao|qiao|gu|xun|yan|hui|chan|ru|meng|bin|xian|pin|lu|lan|nie|quan|ye|ding|qing|han|xiang|shun|xu|xu|wan|gu|dun|qi|ban|song|hang|yu|lu|ling|po|jing|jie|jia|ting|he|ying|jiong|ke|yi|pin|hui|tui|han|ying|ying|ke|ti|yong|e|zhuan|yan|e|nie|man|dian|sang|hao|lei|chan|ru|pin|quan|feng|biao|gua|fu|xia|zhan|biao|sa|ba|tai|lie|gua|xuan|shao|ju|biao|si|wei|yang|yao|sou|kai|sou|fan|liu|xi|liu|piao|piao|liu|biao|biao|biao|liao|biao|se|feng|xiu|feng|yang|zhan|biao|sa|ju|si|sou|yao|liu|piao|biao|biao|fei|fan|fei|fei|shi|shi|can|ji|ding|si|tuo|zhan|sun|xiang|tun|ren|yu|juan|chi|yin|fan|fan|sun|yin|tou|yi|zuo|bi|jie|tao|bao|ci|tie|si|bao|shi|duo|hai|ren|tian|jiao|jia|bing|yao|tong|ci|xiang|yang|juan|er|yan|le|xi|can|bo|nei|e|bu|jun|dou|su|yu|shi|yao|hun|guo|shi|jian|zhui|bing|xian|bu|ye|tan|fei|zhang|wei|guan|e|nuan|yun|hu|huang|tie|hui|jian|hou|ai|tang|fen|wei|gu|cha|song|tang|bo|gao|xi|kui|liu|sou|tao|ye|wen|mo|tang|man|bi|yu|xiu|jin|san|kui|zhuan|shan|chi|dan|yi|ji|rao|cheng|yong|tao|wei|xiang|zhan|fen|hai|meng|yan|mo|chan|xiang|luo|zan|nang|shi|ding|ji|tuo|tang|tun|xi|ren|yu|chi|fan|yin|jian|shi|bao|si|duo|yi|er|rao|xiang|he|le|jiao|xi|bing|bo|dou|e|yu|nei|jun|guo|hun|xian|guan|cha|kui|gu|sou|chan|ye|mo|bo|liu|xiu|jin|man|san|zhuan|nang|shou|kui|guo|xiang|fen|bo|ni|bi|bo|tu|han|fei|jian|an|ai|fu|xian|yun|xin|fen|pin|xin|ma|yu|feng|han|di|tuo|zhe|chi|xun|zhu|zhi|pei|xin|ri|sa|yun|wen|zhi|dan|lv|you|bo|bao|jue|tuo|yi|qu|wen|qu|jiong|po|zhao|yuan|pei|zhou|ju|zhu|nu|ju|pi|zang|jia|ling|zhen|tai|fu|yang|shi|bi|tuo|tuo|si|liu|ma|pian|tao|zhi|rong|teng|dong|xun|quan|shen|jiong|er|hai|bo|zhu|yin|luo|zhou|dan|hai|liu|ju|song|qin|mang|lang|han|tu|xuan|tui|jun|e|cheng|xing|ai|lu|zhui|zhou|she|pian|kun|tao|lai|zong|ke|qi|qi|yan|fei|sao|yan|ge|yao|wu|pian|cong|pian|qian|fei|huang|qian|huo|yu|ti|quan|xia|zong|kui|rou|si|gua|tuo|gui|sou|qian|cheng|zhi|liu|peng|teng|xi|cao|du|yan|yuan|zou|sao|shan|qi|zhi|shuang|lu|xi|luo|zhang|mo|ao|can|biao|cong|qu|bi|zhi|yu|xu|hua|bo|su|xiao|lin|zhan|dun|liu|tuo|ceng|dian|jiao|tie|yan|luo|zhan|jing|yi|ye|tuo|pin|zhou|yan|long|lv|teng|xiang|ji|shuang|ju|xi|huan|li|biao|ma|yu|tuo|xun|chi|qu|ri|bo|lv|zang|shi|si|fu|ju|zou|zhu|tuo|nu|jia|yi|dai|xiao|ma|yin|jiao|hua|luo|hai|pian|biao|li|cheng|yan|xing|qin|jun|qi|qi|ke|zhui|zong|su|can|pian|zhi|kui|sao|wu|ao|liu|qian|shan|biao|luo|cong|chan|zhou|ji|shuang|xiang|gu|wei|wei|wei|yu|gan|yi|ang|tou|jie|bao|bei|ci|ti|di|ku|hai|qiao|hou|kua|ge|tui|geng|pian|bi|ke|qia|yu|sui|lou|bo|xiao|bang|bo|ci|kuan|bin|mo|liao|lou|xiao|du|zang|sui|ti|bin|kuan|lu|gao|gao|qiao|kao|qiao|lao|sao|biao|kun|kun|di|fang|xiu|ran|mao|dan|kun|bin|fa|tiao|pi|zi|fa|ran|ti|bao|bi|mao|fu|er|rong|qu|gong|xiu|kuo|ji|peng|zhua|shao|suo|ti|li|bin|zong|di|peng|song|zheng|quan|zong|shun|jian|tuo|hu|la|jiu|qi|lian|zhen|bin|peng|ma|san|man|man|seng|xu|lie|qian|qian|nang|huan|kuo|ning|bin|lie|rang|dou|dou|nao|hong|xi|dou|han|dou|dou|jiu|chang|yu|yu|ge|yan|fu|qin|gui|zong|liu|gui|shang|yu|gui|mei|ji|qi|ga|kui|hun|ba|po|mei|xu|yan|xiao|liang|yu|tui|qi|wang|liang|wei|gan|chi|piao|bi|mo|ji|xu|chou|yan|zhan|yu|dao|ren|jie|ba|hong|tuo|diao|ji|xu|e|e|sha|hang|tun|mo|jie|shen|ban|yuan|pi|lu|wen|hu|lu|za|fang|fen|na|you|pian|mo|he|xia|qu|han|pi|ling|tuo|bo|qiu|ping|fu|bi|ci|wei|ju|diao|ba|you|gun|pi|nian|xing|tai|bao|fu|zha|ju|gu|shi|dong|dai|ta|jie|shu|hou|xiang|er|an|wei|zhao|zhu|yin|lie|luo|tong|ti|yi|bing|wei|jiao|ku|gui|xian|ge|hui|lao|fu|kao|xiu|duo|jun|ti|mian|shao|zha|suo|qin|yu|nei|zhe|gun|geng|su|wu|qiu|shan|pu|huan|tiao|li|sha|sha|kao|meng|cheng|li|zou|xi|yong|shen|zi|qi|zheng|xiang|nei|chun|ji|diao|qie|gu|zhou|dong|lai|fei|ni|yi|kun|lu|jiu|chang|jing|lun|ling|zou|li|meng|zong|zhi|nian|hu|yu|di|shi|shen|huan|ti|hou|xing|zhu|la|zong|zei|bian|bian|huan|quan|zei|wei|wei|yu|chun|rou|die|huang|lian|yan|qiu|qiu|jian|bi|e|yang|fu|sai|gan|xia|tuo|hu|shi|ruo|xuan|wen|qian|hao|wu|fang|sao|liu|ma|shi|shi|guan|zi|teng|ta|yao|e|yong|qian|qi|wen|ruo|shen|lian|ao|le|hui|min|ji|tiao|qu|jian|shen|man|xi|qiu|biao|ji|ji|zhu|jiang|xiu|zhuan|yong|zhang|kang|xue|bie|yu|qu|xiang|bo|jiao|xun|su|huang|zun|shan|shan|fan|gui|lin|xun|miao|xi|zeng|xiang|fen|guan|hou|kuai|zei|sao|zhan|gan|gui|ying|li|chang|lei|shu|ai|ru|ji|xu|hu|shu|li|lie|li|mie|zhen|xiang|e|lu|guan|li|xian|yu|dao|ji|you|tun|lu|fang|ba|he|ba|ping|nian|lu|you|zha|fu|ba|bao|hou|pi|tai|gui|jie|kao|wei|er|tong|zei|hou|kuai|ji|jiao|xian|zha|xiang|xun|geng|li|lian|jian|li|shi|tiao|gun|sha|huan|jun|ji|yong|qing|ling|qi|zou|fei|kun|chang|gu|ni|nian|diao|jing|shen|shi|zi|fen|die|bi|chang|ti|wen|wei|sai|e|qiu|fu|huang|quan|jiang|bian|sao|ao|qi|ta|guan|yao|pang|jian|le|biao|xue|bie|man|min|yong|wei|xi|gui|shan|lin|zun|hu|gan|li|zhan|guan|niao|yi|fu|li|jiu|bu|yan|fu|diao|ji|feng|ru|gan|shi|feng|ming|bao|yuan|zhi|hu|qin|fu|ban|wen|jian|shi|yu|fou|yao|jue|jue|pi|huan|zhen|bao|yan|ya|zheng|fang|feng|wen|ou|dai|ge|ru|ling|mie|fu|tuo|min|li|bian|zhi|ge|yuan|ci|qu|xiao|chi|dan|ju|yao|gu|zhong|yu|yang|yu|ya|tie|yu|tian|ying|dui|wu|er|gua|ai|zhi|yan|heng|xiao|jia|lie|zhu|yang|ti|hong|luo|ru|mou|ge|ren|jiao|xiu|zhou|chi|luo|heng|nian|e|luan|jia|ji|tu|huan|tuo|bu|wu|juan|yu|bo|jun|jun|bi|xi|jun|ju|tu|jing|ti|e|e|kuang|hu|wu|shen|lai|jiao|pan|lu|pi|shu|fu|an|zhuo|peng|qin|qian|bei|diao|lu|que|jian|ju|tu|ya|yuan|qi|li|ye|zhui|kong|duo|kun|sheng|qi|jing|yi|yi|jing|zi|lai|dong|qi|chun|geng|ju|jue|yi|zun|ji|shu|ying|chi|miao|rou|an|qiu|ti|hu|ti|e|jie|mao|fu|chun|tu|yan|he|yuan|pian|kun|mei|hu|ying|chuan|wu|ju|dong|cang|fang|he|ying|yuan|xian|weng|shi|he|chu|tang|xia|ruo|liu|ji|gu|jian|sun|han|ci|ci|yi|yao|yan|ji|li|tian|kou|ti|ti|yi|tu|ma|xiao|gao|tian|chen|ji|tuan|zhe|ao|yao|yi|ou|chi|zhi|liu|yong|lv|bi|shuang|zhuo|yu|wu|jue|yin|ti|si|jiao|yi|hua|bi|ying|su|huang|fan|jiao|liao|yan|gao|jiu|xian|xian|tu|mai|zun|yu|ying|lu|tuan|xian|xue|yi|pi|chu|luo|xi|yi|ji|ze|yu|zhan|ye|yang|pi|ning|hu|mi|ying|meng|di|yue|yu|lei|bu|lu|he|long|shuang|yue|ying|guan|qu|li|luan|niao|jiu|ji|yuan|ming|shi|ou|ya|cang|bao|zhen|gu|dong|lu|ya|xiao|yang|ling|chi|qu|yuan|xue|tuo|si|zhi|er|gua|xiu|heng|zhou|ge|luan|hong|wu|bo|li|juan|gu|e|yu|xian|ti|wu|que|miao|an|kun|bei|peng|qian|chun|geng|yuan|su|hu|he|e|gu|qiu|ci|mei|wu|yi|yao|weng|liu|ji|yi|jian|he|yi|ying|zhe|liu|liao|jiao|jiu|yu|lu|huan|zhan|ying|hu|meng|guan|shuang|lu|jin|ling|jian|xian|cuo|jian|jian|yan|cuo|lu|you|cu|ji|pao|cu|pao|zhu|jun|zhu|jian|mi|mi|yu|liu|chen|jun|lin|ni|qi|lu|jiu|jun|jing|li|xiang|xian|jia|mi|li|she|zhang|lin|jing|qi|ling|yan|cu|mai|mai|he|chao|fu|mian|mian|fu|pao|qu|qu|mou|fu|xian|lai|qu|mian|chi|feng|fu|qu|mian|ma|me|mo|hui|mi|zou|nun|fen|huang|huang|jin|guang|tian|tou|hong|hua|kuang|hong|shu|li|nian|chi|hei|hei|yi|qian|dan|xi|tun|mo|mo|qian|dai|chu|you|dian|yi|xia|yan|qu|mei|yan|qing|yue|li|dang|du|can|yan|yan|yan|dan|an|zhen|dai|can|yi|mei|zhan|yan|du|lu|zhi|fen|fu|fu|mian|min|yuan|cu|qu|chao|wa|zhu|zhi|meng|ao|bie|tuo|bi|yuan|chao|tuo|ding|mi|nai|ding|zi|gu|gu|dong|fen|tao|yuan|pi|chang|gao|qi|yuan|tang|teng|shu|shu|fen|fei|wen|ba|diao|tuo|zhong|qu|sheng|shi|you|shi|ting|wu|ju|jing|hun|ju|yan|tu|si|xi|xian|yan|lei|bi|yao|qiu|han|wu|wu|hou|xie|e|zha|xiu|weng|zha|nong|nang|qi|zhai|ji|zi|ji|ji|qi|ji|chi|chen|chen|he|ya|yin|xie|bao|ze|xie|chai|chi|yan|ju|tiao|ling|ling|chu|quan|xie|ken|nie|jiu|yao|chuo|yun|yu|chu|yi|ni|ze|zou|qu|yun|yan|ou|e|wo|yi|ci|zou|dian|chu|jin|ya|chi|chen|he|yin|ju|ling|bao|tiao|zi|ken|yu|chuo|qu|wo|long|pang|gong|pang|yan|long|long|gong|kan|da|ling|da|long|gong|kan|gui|qiu|bie|gui|yue|chui|he|jue|xie|yu|||||zhan||wang||||zou|||||shou||||||luan||||||||shan|liang|||zheng|||||liang|gang|ta|mai|||||ge|dan||||||||||||||||||||||ao|tian|ni|||han|ba|lao|tuo|dong|zhi|lang|an|tuo|mi|mai|bu|jia||lang|xing';
// 多音字备选首字母：「字 + 字母」平铺，如 曾cz解jx
const PY_ALT_RAW = '丁z丂qy万m丌q不f且cj丞sz丱k串gq丼d丿y乁j乂a乃a乇z么y乐y乑pz乘s乙j乜n乾g乿l予z事z于wx亏y亘x些s亝z亞e亟q亢g亥j亨px亶cz亹m仅fn仇jq介g从z仛cdz仠h仡wy以s仯m仰a仱j仳b件m仸f任l份b仿p伃x伈l伉g伋f伎qz伒y众y会k传z伯m伴p伹z伺s伽jq佁acs佃t佄g但ty佋s位l体bc佔cd佗y余tx佚d佛b佝jk佫g佮e佰m佴n佻dyz佼x侅h侉ehw侗t侟j侥y侧z侱t侲c侸d便p俆s俊ds俏x俓y俔x俛m俞s俟s信s俥j俶st俸b俺y俾p俿c倀z倅z倍p倓d倕z倘c倚j倜dz倞l倢q偅ct假gx偈q偒d偕j偞yz偢qz偪f偬c偲s側z偽eg傀k傂s傋g傍p傔j傕q傛r傢x傪s傭c傮c傰p傳z傶q僁s僄b僋l僑j僔c僕b僜dt僝z僣j僤cs僥y僧c僪y僭z僮cz價q儃dstz儋s儔d儗ay儥d儭q儴x儵t儶x儻c儿r兄k免w兑r兒n兓z兔c兪sz共h其j典t兹c内r冉dn册z冯p冰n冼s净c凵k凹w划g刨b券x刹c刺q剅d削qs前j剟c剠l剡y剢z剥p剬tz副p剳z剴a創q剸z剹j剽b剿c劋c劗z劦l助c劾k勑l勖m務m勜y募b勥q勦j勭d勷x勺dz勿m匀j包fp匋y匕p匙c匡w匨c匮g匱k区o匼ae匿t區gko半p卑p卒c单cs卙c卜p卝g卞p卟j占t卡q卤x卬y卵k卷gq卹s卻jx厂ahy厃y厈a厎z厓a厔s厕s厖m厘c厝j厦x厱q厶m厷h厸m厹q叀h参s參s叓l叕jly受d叚x叟x古k句gq叨t召s叭p可g台sy叱eh叶x号x司c叹y吁y吃q吅s吇j合g吋dy吓h吖a吚x吟j吡p吤gx吥p否p吧p吨t吩p吪h听y吭h吱q吲s吳y吴t吵m吷cj吺r吽o吾y呀x呃a呅w呆ab呇m呈k告j呎y呒m呔t呡m呫c呬c呮z呰cjx呲z味m呴gh呵ak呷jx呹c呺h呼x呾ty呿k咀z咁hx咍t咎g咔n咖gj咥dz咦x咬j咭qx咮r咯kl咰x咳gh咶gs咸j咹an咼hw哅h哆cz哇gh哈st哌g哏hn哐q哕y哦e哧hx哨x哩my哱p哺f哽ny哾y唇z唊q唌dy唑s唔mn唝h唡y唪b唫y唬gx唲w唵n唶j唸d唼q啁dt啇sz啈ez啊e啋x啌q啍dxz啐ez啑djtz啘w啙c啚t啜z啞e啡bp啢y啨q啳j啴t啻d喈x喊jk喋qz喏r喔w喙z喛xy喜c喝ky喟h喠c喢c喥z喦y喫k喬j單cstz喯b喰qs喳c喿q嗃x嗄sx嗆c嗊g嗌wy嗑hx嗒t嗔t嗗g嗙b嗛x嗺s嘀z嘁z嘄d嘅g嘇c嘏j嘐bjlm嘔cx嘘s嘬z嘮cx嘯c嘲z嘸mw嘼sx嘽dt嘾t嘿m噁w噃b噆c噈hz噋k噎s噡d噢ay噣d噦h噫a噭cq噱x噲gw噴f噷x嚂h嚄ow嚇h嚊x嚋z嚌z嚔z嚗p嚙y嚛y嚣a嚯x囁z囂a囃z囋c囐eny囗g囝ny团q囤t园w圈j團c圜y土cd圣k圩xy圪y圫tz圱s圳chq圻y坆f均y坈k坉d坋f坏p坓x坔l块y坢p坥j坨y坫z坬w坯h坳y坷j坻d垂z垌t垠k垦y垧j垩s垸h垺p垾a埃z埄f埅d埆j埉x埏y埐q埔b埝d埡ew埢j埤b埥z埩c埫st埯y埱t埳x埶s埻dg埿b堆z堇q堊y堋b堕h堝w堡p堤stw堥w堧n堨ae堪c報f堲j場ds堵z堷p堿kx塂j塈x塌d塔d塗d塜p填cz塲s塹j塼t墅y墆d墐q增c墠c墢f墤t墥t墫c墮h墲w墽a墿t壅w壆bj壇ds壏l声q壳q夃y夆p夏j夕y夗w夘w大t夬j夭w夯b失y夲b夵t夹g夾gx奃t奇ajy奊lp奋k奏c契jx奓cs奔f奟k奠tz奡x奤pt奥y奲c女r奵t奸g她cj妁y妃p妋y妎j妔h妖j妗x妚p妜j妞h妧y妯c妷y姍px姐xz姓s姕c姚t姣x姥m姫z姬y姰x姱h姶y姺x姼jt姽w娃g娊d娍s娒w娕l娝b娞s娩w娪y娭x娶js娷s娾e婄b婑nw婕q婘j婜j婠g婤z婥n婩n婫h婸y婺m婼r媂t媆n媐x媕ey媞dtz媠dn媪wy媮y媰z媲b媵s媿c嫀s嫅s嫈x嫎b嫖b嫗k嫚y嫢z嫥t嫧c嫨n嫶j嬈y嬐jy嬗c嬛qx嬥d嬬n嬭e孃r孅x孈x孉h孎cs孖z孨n孫x孱jz孴y學hj宁z它y宅cd宊j完k宓f宛y客q宲s家g容y宿qx寘t寠l實z寨qs審p寰x寵l封b尃bp射y将q將qy專st尉y尌z尚c尢w尥n尨p尵z尾y尿s屈j屎x屏b属z屟t屬z屯z屰jp屵y屸h屹g屽a岂k岈x岋j岎c岨jz峇k峊n峒t峙s峤q峫y峿w崎y崒c崛y崤y崥b崫j崵d崼d嵁z嵇x嵊c嵌hk嵍m嵑j嵒n嵣t嵤y嵦a嵪k嵺j嶄c嶉z嶒z嶜q嶠q嶡j嶦s嶮y嶰j嶷n嶼x巂jx巆hy巋w巙n巛s巜h巠x巡sy巨q差j己q已s巳y巷h巽z巿p币y市f帑n帓w帕m帗f帘c帱d帴j帹q帺j幅b幆k幓q幘c幠w幢z幬d干a平b幵q幸n幹h幺m幾q广ay庄p庇p庉t庍tx度z庳p庵ey庶z廁sz廆hw廈x廑q廞q廣k廧s弁p弄l弆q弇n式t弟t弡z弮j弲y強j弹t强j彀k彈t彊q彌n彖s彗s彡x彦p彭b彯m彳f彴b彵y彷f徎z徙s從z徥t徦x徧p徬b徲c徵c徸z徼y忀r忂j忊t忏q忐k忑d忓h忔y忕t忚l忞w忪z忬s忮q忯s忱d忳dz忹w忼h忾q怀f怐k怕b怗z怘g怙t怚cqz怞y怠y怢d怫b怵x怶p恁r恂s恃z恆g恌y恍g恑w恓q恔x恗k恝q恫t恮z恶w恿t悁j悂b悆s悇y悈k悎j悛x悝l惆dq惊l惌w惐x惓j惔d惛m惝t惡hw惢r惰t惴cg惵t惽h惿s愁jq愉t愍f愒hq愓sty愖dx愘k感h愠w愩h愾qx慅c慉c慊x慎z慝n慥c慬j慳x慴z慸c憁s憕dz憖x憚c憞t憢j憧z憾d懁h懆s懊y懝n懠j懢x懽g戆z戇g戌q戏h戔c戕z或y戚c戛g戡z戧c戯x戲hsy戺y房p扁p扄j才z扐c扒p扚ly扛g扜w扝w扞h扠z扡cy扢jq扭cz扮fh扰y扱cq扳p扶p扸z扺q扻ks找h承z技q抂w抄s把p抌s抐r投d抗g折st抝n抨b抪p抬c抭t抱p抲q抴s抵qz抻s押jx拁y拂bp担j拈d拊b拌p拍b拓z拔f拖c拗ny拘g拚bf招qs括g拱j拴q拵z拸ch拺s拼b拽y拾j挃d挄g挈js挌h挐r挑d挕s挝z挟j挫z挻y挼ls挾j捁k捄q捆h捇c捈cs捊f捍gx捎qx捐y捔z捖g捗pz捝sy捥y捧f捬b捰l捲q捵nt捶d捷cq捼w捽cs捾x掀h掇z掉n掊f掎y排b掔w掘k掜n掝x掞y掟d探x接csx控q措z掫c掱s掸s掺s掾c揁k揂y揃q揄cs揈jx揊c揌c揍c提cds插z揔s揖j揘h揞y揟j握o揢q揣dtz揥d揩j揭hq揰d揱s揲sy揳j援h揵j搉h搊z搋y搑n搒p搕e搚x搛l搜x搞kq搤y搥d搨d搩j搫b搬s搭t搰k搱n搳qx搶c搷s摌s摎ln摓p摕tz摖c摡x摢c摧z摨z摪q摮q摰c摳o摵m摶z摷c摺lx摻s摼q摽p撅g撇b撋s撍q撓rx撕x撖q撜c撝w撟k撢tx撣cstz撥f撨sx撫m撮z撰sx撱t撲b撽jy撾z撿l擇y擊x擏j擐jx擔s擖gjlqyz擗b擣c擩n擭h擳j擴gt擽y擿z攃s攄l攈p攉q攒c攕j攘nx攙s攝nz攢c攤n攦s攩t支q攲j攼h敃f敄m敊s敌h敕s敞z敠q敥j敦tz敧q敫q敱z敺o斁dt斄t斗z斜cy斡g斥z斦z斫c斮z斳j方pw斺j於w施y斿l旁b旄w旇b族cs无m既x旬j旮x旰h旲y旽z昂y昆h昋j昔c昙y昞f昧w是t昰x昳y昵z晁z晇k晟js景y晵d晻y暅x暇j暏d暕l暖x暠h暧n暴p曏s曝b曷e曾z最c朁jq會k月r有w朊w朌b服b朏k朐cx朓y朘j朚mw朝z朞q期j朣c札y朮z术z朱s朷mt朹q机w朾tz杂d杅w杒e杓dsz杔z杜t杝dtyz杣s杫xz杭k杮b杴q杷b杸d杻n杼s枂y枇b枈p枉k枋b析s枓z枕c枘n果l枝q枞z枮z枯g枱cs枸jq枹f枻x柁t柂dl柅c柈p柑q柙j柚z柜j柟r柠cz柢c柣d查z柨p柭fp柮wz柴z柵z柷z柸b柹f柽j栅cs栎y栒s栓q栖x栜c栝kt校jq栩y栫z核gk栺z格hl桃z桅g桊q桋t桐d桔x桙m桧h桭c桯y桲b桿h梀y梋j梌c梎y梏j梘x梡k梢x梣q梧y梩qs梭x梱h棁rt棇s棋j棍ah棏z棑b棓p棣t棧c棬j棯s棰d棱c棲x棴s棷s棽c椄q椆dz椉s椊c椌k椎z椏e椑p椯c椲h椷h椹z椾z楂c楇gk楖j楛k楤c楥y楪d楬q楮z楯cs楱c楴ds楷j概j榅y榐cn榑b榜p榝x榦h槀k槁k槇z構j槌dz槍c槏lx槛j槢d槣g槫qs槭csz槯z槱c槷xy槽z槾w槿q樀z樁c樂y樅z樆c樔j樘c樚d樛l樞o樠l樢m樣x横g樲z樴y橈n橋j橏j橐dl橔t橖c橙d橚qx橝tx橢d橦cz橧c橪y橾q檀s檐d檘b檜hk檞x檠j檡st檫s檮cd檷m檻j檽r櫂d櫎g櫖c櫟y櫬gq櫰g櫹q櫼s欀r欃z欈z權g欑z欓t次z欥h欦hx欪qx欬a欯k欱x欸ex欹q欻hx欽y款x欿dq歁q歃x歇y歍y歏q歒x歖y歘x歙x歛l歭z歸k歹e歾w殁w殍b殑j殕by殖s殙m殨k殸ks殺x殼q殽y毆kq毋m母w比p毭n毳qx毹y毼dk氀dsy氂l氏jz氐z氜r氣x氶c氼m氽q氿jq汀d汁sx汃p汋qsy汍h汏t汓y汖c汗g汙y池t汤s汥j汧y汩hy汪h汭t汱f汵ch汶m汸p決qx汼y汽gy汾p沆k沇w沈ct沌ctz沓t沕fw沗t沬h沮z沰d沱cd沴z沶cs治c沾cdt泂y泃g泄y泅y泆d泊b泌b泏k泑a泔h泖l泚z泜c泞z泣ls泧x泫j泬x泵lp泷s泺p洀z洊c洋x洒cx洓qz洚h洝ey洞t洩y洫y洮dy洯j洸h活g洼g洽h派bm洿h浅j浍k浒x浚cx浛g浟d浧cz浩g浬h浲h浸q浹x浽n涀j涂cy涇q涉d涊r涌c涎dy涒y涓xy涔qz涡g涪p涭t液s涳n涴y淁j淈h淊h淌c淍d淑c淖cz淙s淡ty淢x淦h淨c淪g淬z淰s淲h淳z混gk淺cjz渂m渑s渞w渠j渥o渦g渧t温y渫dqyz港h渱g渴hj游l渹q渾g湃b湍z湏m湔qz湛cdjsty湝x湞c湟k湣h湩t湪n湫q湯sy湴p湷h溃h溉x溎g溓nx溚d溝k溥bf溦m溪q溱z溴c溺r滀x滇tz滈x滊q滋cx滎y滑g滧x滯c滲lq滸x漂b漎s漙z漡t漢t漦t漨bp漬qs漯t漴cs漷k漸cq漺c漻x潏js潐q潑b潒xy潘bf潙g潚x潝y潠s潢g潨z潬t潭dxy潯y潰x潳z潼cz澄d澆an澉h澍z澠s澡c澤dsy澨c澫mo澬c澮k澳y澴x澶dz澹st濂x濄w濆p濈s濊w濎t濔n濕tx濞p濟q濡en濢z濤cds濫j濬x濭k濯s濺z濼p瀅j瀋cp瀑b瀢d瀤w瀧s瀰n瀳z瀼n灂j灄n灌h灑lx灒cq灘hn灥q灬h灹y炃b炅g炎t炏y炐f炔qx炕h炖t炪c炮b炰f烄y烏y烔d烛c烜h烠a烲c烴j烻s焄h焆y焌q焏q焘t焞j無m焣j焥a焦q焬y焯z焸gy焻g煇xy煒h煔q煖x煠y煨y煴w煾y熀y熇kx熑q熒jx熙y熜z熝a熢bf熣c熨w熯r燀d燂qx燆x燉t燋qz燌b燍x燖q燙d營c燠a燤l燥s燭k燹b燾t燿s爌h爍ly爓x爞t爻x爾mn爿q牑m牓p牞l牫qz牰c牴z犄y犆t犍q犛l犧s犪r犴hj犵h犺g犻fp犿f狂j狄t狋cq狌x狏y狟x狠ky狡x狢m狤k狧s狪d狵z狶s狻jx狼h猈p猎qx猓l猗ejw猚w猭s猰jq猲gh猵p猼p獃a獋g獖f獝y獞z獟x獦lx獪h獬hj獮m獳r獶y獷j獻s獾q玀e玅y玆x率s王y玚y玟m玢f玧y玪lqy玵g珆t珇j珢k珵t珶t琁q琕b琗c琞w琟y琣p瑒dy瑗h瑱t瑲c瑹t璅z璏z璚j璯k璷f璸p璾j瓊x瓕x瓗w瓛y瓟p瓠g瓡h瓨h瓩w瓿p甄j甎c甘h甫p甬d甭q甴y甸sty町dz甽q畇t畐b畗f畜x畟j畤cs畨f番bp畬y畸q畹y疋sy疌q疐d疑n疔n疙y疟y疦x疨y疴eq疵jz疹c疺b痀g痋c痏y痑s痕g痡p痦p痪t痭p痳m痶d痷ey痾k瘈z瘍d瘕x瘟y瘣l瘧y瘨c瘳l瘵j療s癉t癌y癐w癛b發b百m癿b皀bx皅b皇w皋h皖h皛jp皪b皻c皽d盅c盍k盒a盓w盛c監k盤x盩c盯c盳m盷mx盹z盻p盼f盾sy省x眃h眈c眑a眗kx眙c眣c眩hj眪f眫p眭hwx眰z眴s眼w睃j睄qx睇t睉z睔hl睖c睟z睢hw睪dgz睫s睽j睾h瞀w瞉j瞋st瞏h瞠z瞤s瞥b瞯j瞴w瞶kw瞷x瞿j矃c矆wxy矌g矔q矖l矜gq矞jx矣x石d矵d矸h矺d矻q矼kq砉x砏fp研x砝gj砠z砢l砥z砲b砵e硄g硅h硊gh硌l硍ky硎k硐lt硔g硜q硝q硞k硥b硧t硪ey硫c硬g硾d碂c碈h碊z碏x碙g碟s碡z碣ky碪ak碮d碱x碿x磃t磅p磆gk磈k磍qy磎q磏q磑ag磓z磚t磝q磩z磹d磺gk磻b磼s磽a礆x礉aq礊h礐h礘q礙y礦g示qz祁z祇cz祈g祊f祌c祕b祖j祝c祠s祢n祭z祱l禅s禓s禨q禪st禰nx离c秅n秇z种c秏m秘b租j秤p积z秲s秳k秴g移c秿bp稄z稌s税t稘q稞h稟l稠dt稡s稧q稫b種c稴jl稵j稷z稹b稽q稾jk穇s穉ct穋j穘r穛b穜t穧z穪b穮p穱j穳z穴j穵y穹k穿y窀t窋k窌lp窐w窒d窖z窨y窬d窯q窶l窼k窾c立w竘k竜n童z竧z竵h竺d竻j笍r笏w笒hj笓p笚nx笤s笧s筊j筋q筍xy筒d筠j筧x筩dy筴j筽w箁bf箄p箈c箉d箌z箎h箐j箑z箘q箠z箢w箬n箴j箵s箷s箹c箾qx篅d篔x篢g篦p篧h篬c篲s篴z篸z篹s篻b篿z簉c簍j簎j簜t簨z簻k籈j籋m籌t籓bp籧j籴z粃p粆c粇j粘n粢cj粣s粥y粹s精q粿h糶d糸s系j約d紅gj紆o紇gj純qtz紕bc紗m紡b紬z紲y紵s紹c紾jt組q絏y絓k絔m絙g絜qx絞x絠a絣p給jx絧t絩d絮cn絯h絹x絺z絻w綃s綄w綅x綆b綉x綏rt綖x綝s綢dt綪z維y綴c綷z綸g綺y緂c緄h総c緝q緟z緡h緤y緰xy緶p緷g緼w縎h縐c縒s縗s縝z縱c縳z總c縿cx繀c繁p繅z繆jl繇z繑j繒c繘j繚r繩my繪g繫j繰qs繳hz繵ct繹s繻r纀f纅l纔s纕sx纖j纚sx红g纤q纥h纶g给j缉q缏p缲s缴z缺k罜d罤k罫h罱n罷p羏x羗y羙m羛x羡y羧z義x羫k羬xy羹l羽h翍b翛s翟z翢z翮l翵q耆sz而n耎n耏e耑z耗m耙p耛c耝c耳r耶x耷z聉tz聏n聑z聱y聶syz職t聻j肄s肆t肋j肐q肑d肜c肢s肣q肥b肨f肩x肫ct肮gh育z肶b肷x肸b肺p胂c胆t胇b胍h胏f胔cj胕z胜qx胝cd胞p胲g胵z胶x胺e能tx胿k脀z脔j脘h脛k脞q脟p脠c脥j脦t脧z脨j脩ty脪c脮t脯f脹c脺s脾b腂gh腃jq腄h腊x腌a腍d腏z腔k腝er腞dt腧y腯d腱q膀p膁xy膊lp膔b膕h膘p膚l膞c膠hn膪z膭dk膰p膴mw膸w膻d臈g臑er臒y臡l臤x臦j臧c臩j臭x臱b至d臷z臸j臾k舂z舄qt舌g舒y舙q舡x舩f般p舼h舽f艌q艐jz艞t艟tz艧w艮h艴bp艻j艼d艽q艾y艿r芋x芍dqx芎x芐x芒hw芘b芚c芟w芥g芦h芧z芩y芪c芭p芴h芻z苐d苕t苙j苛h苞p苣q苦gh苧z苩p苫ct苴bcxz苻p苼r苾m茀b茄q茇fp茈z茋d茖l茛j茜x茝z茟w茠kx茤d茧c茫h茭qx茮n茲c茷bp荃c荅t草z荑y荒k荖c荠q荤x荥y荨q荹p荼csy荽w莀n莆f莉c莋j莑f莔qx莖y莘x莜d莞w莠x莤y莥r莦x莧w莩p莬m菀y菅g菆c菍r菏g菥s菨s菩b菬z菭cz華k菳j菴y菹z菽j萁j萆p萑z萒j萩j萭j萯b萷s萹p萿h葉s葐f著c葚s葝j葡b董z葥q葭x葰j葴q葶d葷x蒍ehk蒐h蒘n蒝h蒡p蒣s蒦w蒩j蒲b蒿g蓁q蓔z蓧t蓨x蓫z蓯sz蓲fox蓴t蓻j蓿s蔃j蔇x蔈p蔍c蔓w蔕c蔖z蔚y蔞j蔡s蔢b蔪s蔫y蔵c蔽p蕁tx蕃bp蕈t蕉q蕊j蕎j蕘y蕝z蕞j蕩t蕰y蕹y蕺q薁a薋z薍l薔s薙z薜p薟kly薥z薧k薳y薵dz薶w薺cq藃h藇y藋z藏z藖q藥ls藨p藪c藴w藷z藸z蘀z蘁e蘄j蘖b蘘nx蘞x蘧j蘫l蘬gh蘴s虑b虒txz處j虠h虩s虫h虰c虵y虷g虹gj虾h蚄b蚌fp蚔z蚕t蚖w蚗q蚘y蚝c蚣z蚫p蚰z蚳d蚴n蚵k蚺t蚼qx蚾b蛆j蛇cty蛒l蛖b蛙j蛞s蛡x蛣j蛤eg蛩g蛪n蛸x蛾y蜄z蜅p蜍y蜎x蜒d蜓d蜕y蜚bp蜡jqz蜤x蜩d蜮g蜱m蜳t蜴x蜷j蜹w蜻j蜼t蜾l蝃z蝎h蝕l蝙p蝚n蝤jy蝥w蝦hj蝩z蝭c蝶t蝷x蝸gl蝹a蝺y螃b螅c螇q螌hp螔s螕p螛x螝h螫z螲d螶j螹c蟈y蟜q蟠f蟣q蟦b蟫x蟬st蟯r蟱m蟲tz蟺cdt蟻j蟿j蠀j蠃g蠖y蠩c蠭p蠰rs蠱y蠸h蠼j蠾s衃f行h衕d衖l衘y衯p衰c衹qt衿q袂y袌p袍b袒z袔k袘t袚f袜m袢f袦j袩c被p袲n袳dnq袷q袸z袹m袼l裌x裒b裓j裢s裧t裨p裯d裳c裴f裷g裺a裼x裿q褆s褈z褊p褍t褎y褕t褘y褚z褞w褥n褨c褩p褶dx褹n襃p襆p襈j襎b襏f襗dy襘h襜d襝c襡d襢cz襳s襸c覂b覃qy見x規x覕p覘dj覵b覿j见x角gl觖gk觝z觟x解x觭q觰d觳jq觷h觿w訄k訇j訑dst訜b訢y訤n訬m許h詀cdt詆t詑dtx詒dt詘c詥g詧q詫d詬h詳y詶c詷d詹d詻l誀c誂d誃cd誇q誒xy説ty誳j誺l調tz諀b諎cj諔j諕x諗n諜x諟d諣g諦t諫l諭t諰as諳t諴g諸c諿x謁a謅c謉dgt謍h謏s謓z謕s謙z謚xy謜q謞x謣x謤p謯z謲sz謳x謵c謶s謻c謼x譀x譁w譂d譊x譌gw譑q譔q譕m譖j識z譧l譮x譸c譺ny讉t许h识z说y调t谷ly谾l谿j豃g豈k豉c豊f豚d豣y豧p豩h豫sx豰gh貀d貇m貈m貉m貍my貗y貫w貶f貸t費b賁flp賈g賹a贇b贍d贛z贾g赦c赨x赫s赶q赺q赽g赿d趁nz趃t趄q超t越h趍q趏h趐c趑c趙d趜q趞j趟cz趠tz趡jw趣cz趥c趨c趪g趫cj趯y足j趵cpz趶w趹g趼y趽p趿qs跁p跂jz跅c跈cjt跌t跐z跑b跔q跕tz跘b跙qz跛p跢c跣s跤q跦c跧z跩s跬x跮d跰b跳d跼q跾c跿cd踁k踃q踅c踆qz踑j踒r踓c踔dtz踖q踜c踡j踢d踣p踤c踦jq踧d踩k踰c踱c踶cstz踹ds踻t踼s踾b蹃r蹄d蹅z蹊x蹍cz蹔c蹚c蹛z蹢z蹣lm蹨r蹱c蹲cqz蹴jz蹶g蹻qx躍t躒y躔z躠x躦z躩q身j軃t車j軋gz軒hj軙q軥gj軧c軬b軵f軺d軼dz軽q較x輅hy輇c載d輐y輑q輗y輠h輦l輭e輱k輴s輵eqy輹b輼y輾n轁k轄h轇x车j轧gz辗z辟bm辥y辨p辯p辴z达t迆t迋gk迒x还f迡c迣c迤t迦x迬w迭y迱y追dt适k逄f透s逐dt逗qtz逘s這y逛k逞y造c逡sx逢p逫z逬p逯d逾d逿t遁qx遃a遇o過h達t違h遗w遞s遟xz適dtz遰s遲z選s遺sw遽q還x邌c邑e邓s邚f邟h邢g邪sy邺q郂h郃x郄x郅j郇x郍f郗c郚y郝s郢c部p郩a郰j郴l郵c鄒j鄗jq鄜l鄤w鄫c鄵s鄹j鄿q酂z酄q酇c酈z酐h酖d酡d酢z酦f酮cd酻f醀z醃a醈d醋z醎j醒cj醔c醛c醧o醮qz醱p醳s醶jlx醷a醻ds釃l釋y重ct野s釐tx釓q釘l釤x釥j釪y釫w釬g釰j釶y釽z釿y鈀p鈂qz鈆z鈈p鈉r鈊q鈐h鈒x鈕c鈗d鈚b鈲p鈶ct鈷h鈾z鈿d鉀g鉃z鉄t鉆qt鉇y鉈ty鉋p鉍s鉏jxz鉐z鉗a鉚l鉛y鉤q鉥x鉨n鉩n鉮s鉵z鉺k鉻l鉼p鉿ghk銄j銉s銊h銐l銒j銕y銗h銚dqt銛gt銴z銸n銹y銾g銿y鋀d鋅z鋆j鋋y鋌t鋑j鋖t鋗j鋘w鋙w鋜c鋞j鋟j鋤j鋨t鋭dy鋷n鋺w錀f錁k錇f錋b錍b錎gq錒k錕g錗wz錞d錟xy錡y錢j錣c錫t錭d錯x錽j鍇j鍉cs鍊j鍖z鍩n鍱x鍺d鍼q鎈c鎉t鎊p鎐z鎑gt鎒h鎗c鎘g鎚dz鎝s鎞p鎣j鎬g鎮t鏂k鏃c鏒cq鏓c鏕a鏖b鏩z鏸rs鏾x鐀g鐍y鐖q鐟t鐰cs鐱q鐲s鐵d鐶x鐺ct鐻q鐼b鑐r鑛g鑠ly鑯q鑲r鑴h钀y钭d钯p钿t铅y铛c铤t铫y铻y锬x镐h镡tx長c长c閄s閈b開q閒j閘gy閜e閞g閡ghk閧x閶t閼y闂jx闆p闇y闋jk闍s闕j闛c關w闞hx闟st闣t阇s阏y阘t阚k阣y阤ty阨a阬g阮y阸a阽y阿e陀d陁yz陂p附b降x陏s限w陘j陚w陟d陠b除sz陫p陰a陳z陴b陶dy陼d陾e隃y隄t隊sz隋dt隑aq隓d隔jr隗gw隘e隦p隧z隩y險jy隶dy隹cw隺q隻h雃j雇h雉ksy雋z雚h雛j離cg雩x雭x雱f雺m需nr霅sy震s霍s霧m霰s霸p霾l霿w靃s靉y青j靓l靘j靚l靦m革j靬hjk靸t靺w鞈st鞋w鞕b鞘s鞙j鞝z鞞p鞠q鞢dz鞨ms鞫q鞴f鞼h鞽j韃t韋h韏j韒s韛f韞w韡x韢h韹y頁x頃k頇a頌r頎k頏g頑k頒f頜gq頞a頡j頦k頨b頫t頴j頸g頻b顃s顇z顈j題d顐h顑y顚t顡z顤q顩hq顫sz颈g颉x颌g颤z颩d颮p颯l颰f颳j颵x食y飦g飩z飬y飭s飱c飳z飴s飾c餄h餐s餙x餛k餡k餤d餧n餫h餰z餲h餳x饀x饋t饌x饐e饑q饧x饹g馇z馗q馘x馞p馥b馧w馮p馯q馱d馲t馶s馸j駃k駘dz駱j騃st騆d騎j騤j騩t騫j騯b騶q騷x騺c驁y驃p驕qx驡z驪c驫p驮d骀t骠p骯k骰g骱x骴z骸g骹jx髂g髆p髈p髉j髟ps髳r髶e髺y鬄t鬌cd鬤n鬨x鬩h鬲el鬴l鬵x鬹x鬻jz鬾q魄bt魋c魟g魣y魤h魥jq魭w魮b魳s魺g魼x鮆j鮈gq鮋c鮍j鮏z鮑p鮚q鮝z鮥g鮧y鮨q鮭hkwx鯆b鯈cy鯖q鯦a鯨q鯽j鰈qz鰓x鰔jx鰖w鰜j鰟p鰥k鰨d鰪g鰺c鱃q鱄lt鱓t鱖j鱣s鱦ms鱮y鲑x鲭z鳥dq鳩qz鳭z鳱hy鳷c鳺g鳻f鳽qz鴁a鴂g鴓b鴖w鴝g鴢a鴩h鴳ae鴹x鴺y鵁x鵃d鵅g鵍gj鵏p鵠g鵣c鵪y鵬f鶄q鶉t鶌q鶗c鶝b鶣b鶨z鶩m鶬q鶻h鶼q鶽x鷉s鷕x鷸s鸀z鸂q鸊b鸛hq鸟d鹄h鹘h鹹j麃b麆c麇q麕q麗s麙y麲y黐l黚j點z黨ct黬j黮stz黰y黱z黳w黵d黹x鼂z鼎z鼕t鼜c鼥f鼳x鼿h齁k齃h齊jz齍j齐j齛s齜z齟z齦qy齬w齮q齰c齱c齵y齾e龈y龍m龏w龐l龜jq龟jq鿎d鿭x';

const PY_SYL = PY_SYL_RAW.split('|');

const PY_ALT = (function () {
    const map = {};
    let i = 0;
    while (i < PY_ALT_RAW.length) {
        const ch = PY_ALT_RAW.charAt(i);
        i++;
        let letters = '';
        while (i < PY_ALT_RAW.length && PY_ALT_RAW.charAt(i) >= 'a' && PY_ALT_RAW.charAt(i) <= 'z') {
            letters += PY_ALT_RAW.charAt(i);
            i++;
        }
        if (letters) map[ch] = letters;
    }
    return map;
}());

function pySyllable(ch) {
    const cp = ch.codePointAt(0);
    if (cp < PY_BASE || cp >= PY_BASE + PY_SYL.length) return '';
    return PY_SYL[cp - PY_BASE];
}

// 单字可选的匹配片段：完整音节 / 首字母 / 多音字备选首字母
function pyOptionsOf(ch) {
    if (!ch) return [];
    const cp = ch.codePointAt(0);
    if ((cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122)) return [ch.toLowerCase()];
    const s = pySyllable(ch);
    if (!s) return [];
    const out = [s, s.charAt(0)];
    const alt = PY_ALT[ch];
    if (alt) {
        for (let i = 0; i < alt.length; i++) out.push(alt.charAt(i));
    }
    return out;
}

function pyTokens(text) {
    return String(text == null ? '' : text)
        .split(/[^\u4e00-\u9fffa-zA-Z]+/)
        .filter(function (t) { return !!t; });
}

// 姓名 → 拼音首字母（多个人名用空格分隔），如 「杨嘉晨 陈博」→「yjc cb」
function pyInitials(text) {
    return pyTokens(text).map(function (t) {
        const chars = Array.from(t);
        let out = '';
        for (let i = 0; i < chars.length; i++) {
            const s = pySyllable(chars[i]);
            if (s) out += s.charAt(0);
            else if (/[a-zA-Z]/.test(chars[i])) out += chars[i].toLowerCase();
        }
        return out;
    }).filter(function (s) { return !!s; }).join(' ');
}

// 姓名 → 全拼（多个人名用空格分隔），如 「杨嘉晨」→「yangjiachen」
function pySpell(text) {
    return pyTokens(text).map(function (t) {
        const chars = Array.from(t);
        let out = '';
        for (let i = 0; i < chars.length; i++) {
            const s = pySyllable(chars[i]);
            if (s) out += s;
            else if (/[a-zA-Z]/.test(chars[i])) out += chars[i].toLowerCase();
        }
        return out;
    }).filter(function (s) { return !!s; }).join(' ');
}

// 姓名 → 所有可能的拼音首字母组合（多音字展开，最多 16 个变体），如 曾小贤 → 「cxx zxx」
function pyInitialsAll(text) {
    const out = [];
    pyTokens(text).forEach(function (t) {
        const chars = Array.from(t);
        let variants = [''];
        for (let i = 0; i < chars.length; i++) {
            const s = pySyllable(chars[i]);
            if (!s) continue;
            const letters = s.charAt(0) + ((PY_ALT[chars[i]] || ''));
            const next = [];
            for (let v = 0; v < variants.length; v++) {
                for (let k = 0; k < letters.length; k++) {
                    next.push(variants[v] + letters.charAt(k));
                    if (next.length >= 16) break;
                }
                if (next.length >= 16) break;
            }
            if (next.length) variants = next;
        }
        variants.forEach(function (v) { if (v) out.push(v); });
    });
    return out.join(' ');
}

function pyIsLatin(q) {
    return /^[a-z]+$/.test(String(q || '').toLowerCase());
}

// 拼音匹配：支持「首字母 yjc」「全拼 yangjiachen」「混合 yangjc」，
// 允许从姓名任意位置开始（包含匹配），多音字任一读音都算命中
function pyMatch(text, query) {
    const q = String(query == null ? '' : query).toLowerCase().replace(/[^a-z]/g, '');
    if (!q) return false;
    const tokens = pyTokens(text);
    for (let t = 0; t < tokens.length; t++) {
        const chars = Array.from(tokens[t]);
        const opts = chars.map(pyOptionsOf);
        for (let start = 0; start < chars.length; start++) {
            let states = { 0: true };
            for (let i = start; i < chars.length; i++) {
                const next = {};
                const list = opts[i] || [];
                for (const k in states) {
                    const at = Number(k);
                    for (let o = 0; o < list.length; o++) {
                        const piece = list[o];
                        if (q.substr(at, piece.length) === piece) next[at + piece.length] = true;
                    }
                }
                if (next[q.length]) return true;
                if (!Object.keys(next).length) break;
                states = next;
            }
        }
    }
    return false;
}

function applyNativeFilter(root) {
        if (!root) return;
        // 自愈：预警批次已全部完结（或告警被关）时先摘掉「只看超时批次」，
        // 否则过滤条件无人可命中，整张表会被隐藏成空表。
        if (state.pickOverFilter && (!state.options.alert || !overPickList().length)) {
            state.pickOverFilter = false;
        }
        // 关掉「人员/滑道筛选」：把所有被我们藏起来的行恢复显示
        if (!state.options.filters) {
            bodyRows(root).forEach(function (tr) {
                if (tr.style.display === 'none') tr.style.display = '';
            });
            clearFilterHighlight(root);
            scheduleDetailHighlight();
            return;
        }
        // 原生「批次作业时长 > N 分钟」也算一个条件（只有它时同样要高亮时长列）
        let optOver = false;
        try {
            const optInput = root.querySelector('#filterBatchOptTime') ||
                Array.prototype.slice.call(root.querySelectorAll('input')).filter(function (el) {
                    const ph = String(el.getAttribute('placeholder') || '').replace(/\s+/g, '');
                    return ph.indexOf('请输入整数') >= 0;
                })[0];
            optOver = !!(optInput && Number(optInput.value) > 0);
        } catch (e) { /* 忽略 */ }
        // 快路径（最前）：所有条件都为空时，连表头都不必扫
        if (!state.picker.trim() && !state.packer.trim() && !state.orderNo.trim() &&
            !state.tunnel.trim() && !state.container.trim() && !state.pickOverFilter && !optOver &&
            !(state.skuSet && Object.keys(state.skuSet).length)) {
            bodyRows(root).forEach(function (tr) {
                if (tr.style.display === 'none') tr.style.display = '';
            });
            clearFilterHighlight(root);
            scheduleDetailHighlight();
            return;
        }
        const ths = headerCells(root);
        const heads = ths.map(txt);
        const personIdx = [];
        const packerIdx = [];
        const orderIdx = [];
        const tunnelIdx = [];
        const containerIdx = [];
        const durIdx = [];
        heads.forEach(function (h, i) {
            // 列名可能带后缀（如「待拣货(3)」「拣货中 2」），用包含匹配更稳
            const key = String(h || '').replace(/\s+/g, '');
            // 拣货员只筛这三列：待拣货 / 拣货中 / 对应拣货容器（已取消页用「当前作业人」）
            if (key === '当前作业人' || key === '作业人' || key === '拣货员' || key === '拣货人' ||
                key.indexOf('待拣货') >= 0 ||
                key.indexOf('拣货中') >= 0) {
                personIdx.push(i);
            }
            // 打包人只筛「打包人」这一列
            if (key.indexOf('打包人') >= 0) packerIdx.push(i);
            if (key.indexOf('批次') >= 0 && (key.indexOf('单号') >= 0 || key.indexOf('波次') >= 0)) orderIdx.push(i);
            if (key.indexOf('滑道') >= 0) tunnelIdx.push(i);
            if (h.indexOf('容器') >= 0) containerIdx.push(i);
            if (key.indexOf('作业时长') >= 0) durIdx.push(i);
        });
        const pk = state.picker.trim().toLowerCase();
        const bw = state.packer.trim().toLowerCase();
        const no = state.orderNo.trim().toLowerCase();
        const tk = state.tunnel.trim().toLowerCase();
        const ct = state.container.trim().toLowerCase();
        const cellText = function (tds, i) { return tds[i] ? String(tds[i].textContent || '') : ''; };
        // 滑道匹配：先在「滑道列」里按精确值（支持数字等价，010 与 10 等价）；
        // 一行都没精确命中时才降级为包含匹配（页面上是「A-01」而只输入「01」也能用）
        const tunnelExactOf = function (tds) {
            const raw = tunnelIdx.length
                ? tunnelIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                : Array.prototype.map.call(tds, function (td) { return td.textContent || ''; }).join(' ');
            const parts = String(raw || '').split(/[\s,，、\/]+/);
            for (let i = 0; i < parts.length; i++) {
                const v = parts[i].trim().toLowerCase();
                if (!v) continue;
                if (v === tk) return true;
                if (!isNaN(Number(v)) && !isNaN(Number(tk)) && Number(v) === Number(tk)) return true;
            }
            return false;
        };
        const allRows = bodyRows(root);
        let tunnelStrict = true;
        if (tk) tunnelStrict = allRows.some(function (tr) { return tunnelExactOf(tr.querySelectorAll('td')); });
        allRows.forEach(function (tr) {
            const tds = tr.querySelectorAll('td');
            let show = true;
            if (show && pk) {
                let hay = '';
                if (personIdx.length) {
                    hay = personIdx.map(function (i) { return cellText(tds, i); }).join(' ');
                } else {
                    hay = Array.prototype.map.call(tds, function (td, i) {
                        if (heads[i] === '批次/波次单号' || packerIdx.indexOf(i) >= 0) return '';
                        return td.textContent;
                    }).join(' ');
                }
                show = hay.toLowerCase().indexOf(pk) >= 0 || pyMatch(hay, pk);
                if (!show) {   // 列名不认识 / 名字不在这一列：退回整行找
                    const whole = Array.prototype.map.call(tds, function (td) { return td.textContent || ''; }).join(' ');
                    show = whole.toLowerCase().indexOf(pk) >= 0 || pyMatch(whole, pk);
                }
            }
            if (show && bw) {
                let hay;
                if (packerIdx.length) {
                    hay = packerIdx.map(function (i) { return cellText(tds, i); }).join(' ');
                } else {
                    // 兜底：整行找，但排除拣货员相关列，避免与拣货员筛选串味
                    hay = Array.prototype.map.call(tds, function (td, i) {
                        if (heads[i] === '批次/波次单号' || personIdx.indexOf(i) >= 0) return '';
                        return td.textContent;
                    }).join(' ');
                }
                show = hay.toLowerCase().indexOf(bw) >= 0 || pyMatch(hay, bw);
                if (!show) {
                    const whole = Array.prototype.map.call(tds, function (td) { return td.textContent || ''; }).join(' ');
                    show = whole.toLowerCase().indexOf(bw) >= 0 || pyMatch(whole, bw);
                }
            }
            if (show && no) {
                const hay = orderIdx.length
                    ? orderIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                    : '';
                show = hay.toLowerCase().indexOf(no) >= 0;
            }
            if (show && tk) {
                if (tunnelStrict) {
                    show = tunnelExactOf(tds);
                } else {
                    const cell = tunnelIdx.length
                        ? tunnelIdx.map(function (i) { return cellText(tds, i); }).join(' ').toLowerCase()
                        : Array.prototype.map.call(tds, function (td) { return td.textContent || ''; }).join(' ').toLowerCase();
                    show = cell.indexOf(tk) >= 0;
                }
            }
            if (show && ct) {
                // 容器号模糊匹配：忽略 X 前缀与前导 0，按「包含」命中
                //   746 / 000746 / x000746 → X000746、VH000746 都能命中
                //   46 → 命中 X000746（前导 0 去掉后包含）
                // 依次在「容器」列、整行、批次数据 containers 里找
                const digits = ct.replace(/^[xX]+/, '');
                const norm = digits.replace(/^0+/, '');
                const exactKey = 'x' + digits;
                const colHay = containerIdx.length
                    ? containerIdx.map(function (i) { return cellText(tds, i); }).join(' ').toLowerCase()
                    : '';
                let rowText = '';
                for (let i = 0; i < tds.length; i++) rowText += ' ' + (tds[i].textContent || '');
                rowText = rowText.toLowerCase();
                const it = orderIdx.length ? orderOf(tds, orderIdx[0]) : null;
                const codes = (it && Array.isArray(it.containers) ? it.containers : [])
                    .map(function (c) { return String((c && c.containerCode) || ''); })
                    .join(' ')
                    .toLowerCase();
                const pools = [colHay, rowText, codes];
                const anyIn = function (needle) {
                    if (!needle) return false;
                    for (let i = 0; i < pools.length; i++) {
                        if (pools[i] && pools[i].indexOf(needle) >= 0) return true;
                    }
                    return false;
                };
                let hit = anyIn(exactKey);
                // 模糊：去前导 0 后的数字（≥2 位、≤8 位）只要包含就算命中
                if (!hit && norm.length >= 2 && norm.length <= 8) hit = anyIn(norm);
                // 再兜一层原样数字（输入含前导 0 时，页面上的写法可能完全一致）
                if (!hit && digits.length >= 2) hit = anyIn(digits);
                show = hit;
            }
            // 商品筛选：只保留商品命中的批次（按批次号匹配，和拣货员/打包人筛选一样直接略过其它行）
            if (show && state.skuSet) {
                const keys = Object.keys(state.skuSet);
                if (keys.length) {
                    let rowText = '';
                    for (let i = 0; i < tds.length; i++) rowText += ' ' + (tds[i].textContent || '');
                    rowText = rowText.toLowerCase();
                    const waves = (state.skuWaves || []).filter(function (w) { return !!w; });
                    const anyIn = function (list) {
                        for (let k = 0; k < list.length; k++) {
                            const needle = String(list[k] || '').toLowerCase();
                            if (needle && rowText.indexOf(needle) >= 0) return true;
                        }
                        return false;
                    };
                    // 各分页首列可能是批次号，也可能只显示波次号：单号列、整行都试一遍
                    const orderCell = orderIdx.length && tds[orderIdx[0]] ? String(tds[orderIdx[0]].textContent || '').toLowerCase() : '';
                    const anyInCell = function (list) {
                        if (!orderCell) return false;
                        for (let k = 0; k < list.length; k++) {
                            const needle = String(list[k] || '').toLowerCase();
                            if (needle && orderCell.indexOf(needle) >= 0) return true;
                        }
                        return false;
                    };
                    show = anyInCell(keys) || anyInCell(waves) || anyIn(keys) || anyIn(waves);
                }
            }
            // 「需要注意」筛选：只看拣货超时的批次
            if (show && state.pickOverFilter && state.options.alert) {
                const it = orderIdx.length ? orderOf(tds, orderIdx[0]) : null;
                show = !!(it && it.status === 'picking' && pickOverNo(String(it.batchOrderNo || '')));
            }
            // 同值不写：写 style 属性会触发 body 的 MutationObserver，把自己再叫起来
            const wantDisplay = show ? '' : 'none';
            if (tr.style.display !== wantDisplay) tr.style.display = wantDisplay;
        });
        // 命中内容高亮：把当前生效的筛选词在对应列里标出来
        const targets = [];
        const allIdx = heads.map(function (h, i) { return i; });
        if (pk) targets.push({ term: pk, idx: allIdx });
        if (bw) targets.push({ term: bw, idx: allIdx });
        if (no) targets.push({ term: no, idx: orderIdx.length ? orderIdx : allIdx });
        if (tk) targets.push({ term: tk, idx: tunnelIdx.length ? tunnelIdx : allIdx });
        if (ct) {
            const cDigits = ct.replace(/^[xX]+/, '');
            targets.push({ term: 'x' + cDigits, idx: containerIdx });
            const cNorm = cDigits.replace(/^0+/, '');
            if (cNorm.length >= 2 && cNorm !== cDigits) targets.push({ term: cNorm, idx: containerIdx });
        }
        // ===== 文字级高亮：拼音姓名 / 容器数字 / 商品批次号 / 时长值 =====
        if (pk) targets.push({ pinyin: pk, idx: allIdx });
        if (bw) targets.push({ pinyin: bw, idx: allIdx });
        if (ct) {
            targets.push({ digits: ct.replace(/^[xX]+/, '').replace(/^0+/, ''), idx: containerIdx.length ? containerIdx : allIdx });
        }
        if (state.skuSet && Object.keys(state.skuSet).length && orderIdx.length) {
            const seen = {};
            Object.keys(state.skuSet).concat(state.skuWaves || []).forEach(function (code) {
                const term = String(code || '').toLowerCase();
                if (!term || seen[term]) return;
                seen[term] = 1;
                targets.push({ term: term, idx: orderIdx });
            });
        }
        if (state.pickOverFilter || optOver) targets.push({ wholeText: true, idx: durIdx });
        applyFilterHighlight(root, targets);
        scheduleDetailHighlight();
    }

    // ====== 让筛选输入框与原生输入框观感一致 ======
    // 版式（高度 / 内边距 / 边框 / 宽度）沿用「批次作业时长」整数框的既有基线；
    // 只让「字号与文字颜色」跟随原生「批次/波次单号」文本框，宽度保持不变。
    let lastInputStyle = '';
    let inputBaseBorderColor = '';
    let inputBaseShadow = '';

    function applyNativeInputStyle(root) {
        const scope = root || document;
        const native = scope.querySelector('#filterBatchOptTime') || scope.querySelector('input[placeholder="请输入整数"]');
        // 字体模板：原生「批次/波次单号」文本框（拿不到时退回版式模板）
        let fontSrc = scope.querySelector('#filterBatchOrderNo');
        if (!fontSrc) {
            const list = scope.querySelectorAll('input');
            for (let i = 0; i < list.length; i++) {
                const ph = String(list[i].getAttribute('placeholder') || '').replace(/\s+/g, '');
                if (ph.indexOf('批次/波次单号') >= 0) { fontSrc = list[i]; break; }
            }
        }
        const holder = (scope.querySelector && scope.querySelector('.hep-fields')) || document.querySelector('.hep-fields');
        if (!native || !holder) return;
        // 廉价预判：视口 / 主题 / 控件数量都没变就不必再做 getComputedStyle 采样
        const preKey = window.innerWidth + '|' + (state.dark ? 'd' : 'l') + '|' + holder.childElementCount;
        if (state.inputStyleKey === preKey) return;
        const wrap = native.closest('.next-input') || native;
        const cs = getComputedStyle(native);
        const ws = getComputedStyle(wrap);
        const fs = getComputedStyle(fontSrc || native);
        let width = 0;
        try { width = Math.round(wrap.getBoundingClientRect().width); } catch (e) { width = 0; }
        if (!width || width < 20) width = 96;
        width = Math.max(80, Math.min(220, width));
        const style = {
            height: ws.height && ws.height !== 'auto' ? ws.height : cs.height,
            width: width + 'px',
            padding: cs.padding,
            border: ws.border && ws.border.indexOf('0px') !== 0 ? ws.border : cs.border,
            borderRadius: ws.borderRadius && ws.borderRadius !== '0px' ? ws.borderRadius : cs.borderRadius,
            background: ws.backgroundColor && ws.backgroundColor !== 'rgba(0, 0, 0, 0)' ? ws.backgroundColor : cs.backgroundColor,
            // 字号跟随「批次/波次单号」；文字颜色固定 #9AA3B3（与原生输入框解耦，避免被模板覆盖）
            color: '#9AA3B3',
            fontSize: fs.fontSize || cs.fontSize,
            lineHeight: cs.lineHeight,
            fontFamily: cs.fontFamily,
            boxShadow: ws.boxShadow && ws.boxShadow !== 'none' ? ws.boxShadow : ''
        };
        const sig = JSON.stringify(style);
        const inputs = holder.querySelectorAll('.hep-input');
        // data-hep-width：个别输入框（批次/波次号）需要更宽，优先使用自身宽度
        for (let i = 0; i < inputs.length; i++) {
            const own = inputs[i].getAttribute('data-hep-width');
            if (own && inputs[i].style.width !== own + 'px') inputs[i].style.width = own + 'px';
        }
        if (sig === lastInputStyle) return;
        lastInputStyle = sig;
        state.inputStyleKey = preKey;
        state.gapsKey = '';   // 输入框宽高变了，左右间隙需要重新校平
        inputBaseBorderColor = (ws.borderColor && ws.borderColor !== 'rgba(0, 0, 0, 0)') ? ws.borderColor : cs.borderColor;
        inputBaseShadow = style.boxShadow || '';
        for (let i = 0; i < inputs.length; i++) {
            Object.keys(style).forEach(function (k) {
                if (k === 'width' && inputs[i].getAttribute('data-hep-width')) return;
                // 容器框左侧要留给固定的 X：不覆盖它的内边距
                if (inputs[i].id === 'hep-container' && k === 'padding') return;
                if (style[k]) inputs[i].style[k] = style[k];
            });
        }
    }

    // ====== 「清空筛选」按钮复用原生「查询」按钮的样式（高度 / 边框 / 圆角 / 配色） ======
    // 任意筛选条件有内容时高亮「清空筛选」按钮（四个框含原生「批次/波次单号」）
    function syncClearBtn(scope) {
        const s = scope || document;
        const btn = s.querySelector('#hep-clear-filter');
        if (!btn || !btn.classList) return;
        const holder = btn.parentNode;
        let has = false;
        ['#hep-picker', '#hep-packer', '#hep-order-no', '#hep-tunnel', '#hep-container', '#hep-item'].forEach(function (sel) {
            if (has) return;
            const el = (holder && holder.querySelector ? holder.querySelector(sel) : null) ||
                (s.querySelector ? s.querySelector(sel) : null);
            if (el && String(el.value || '').trim()) has = true;
        });
        if (!has && s.querySelector) {
            const nat = s.querySelector('#filterBatchOrderNo');
            if (nat && String(nat.value || '').trim()) has = true;
        }
        btn.classList.toggle('on', has);
        // 深色兜底：每轮同步都执行（不依赖能否找到原生「查询」按钮——
        // 工作台筛选行可能没有这个按钮，之前的逻辑会提前 return，导致只有它保持浅色）
        const darkNow = hepLooksDark(btn);
        btn.classList.toggle('hep-dark', darkNow);
        if (darkNow) {
            btn.style.removeProperty('background');
            btn.style.removeProperty('background-color');
            btn.style.removeProperty('border-color');
        }
        // 文字颜色始终交给 CSS（浅色 #4e7ef5 / 深色 #7fa4ff，与「查」按钮一致）
        if (btn.style && btn.style.color) btn.style.removeProperty('color');
    }

    function applyNativeButtonStyle(root) {
        const scope = root || document;
        const btn = scope.querySelector('#hep-clear-filter');
        if (!btn) return;
        // 深色：先按实际底色把配色兜住（下面找不到原生「查询」按钮也不会退回白底）
        const dark0 = hepLooksDark(btn);
        btn.classList.toggle('hep-dark', dark0);
        if (dark0) {
            btn.style.removeProperty('background');
            btn.style.removeProperty('background-color');
            btn.style.removeProperty('border-color');
        }
        // 以筛选行内的原生「查询」按钮为模板
        let native = null;
        const candidates = scope.querySelectorAll('button, .next-btn');
        for (let i = 0; i < candidates.length; i++) {
            if (txt(candidates[i]).replace(/\s+/g, '') === '查询') { native = candidates[i]; break; }
        }
        if (!native) return;
        // 模板签名没变就不重算（省掉 getComputedStyle 与 10 次 style 写入）
        const sig = window.innerWidth + '|' + (state.dark ? 'd' : 'l') + '|' + (native.className || '') + '|' + (btn.className || '');
        if (state.btnStyleKey === sig) return;
        const cs = getComputedStyle(native);
        const style = {
            height: cs.height,
            padding: cs.padding,
            border: cs.border,
            borderRadius: cs.borderRadius,
            background: cs.backgroundColor,
            color: cs.color,
            fontSize: cs.fontSize,
            lineHeight: cs.lineHeight,
            fontFamily: cs.fontFamily,
            boxShadow: cs.boxShadow
        };
        // 深色下不能照搬原生「查询」按钮（它可能是浅色）：配色改用插件深色，并带 !important，
        // 避免被别处的内联样式或后续重算冲掉；有筛选时的红色高亮（.on）由 CSS !important 覆盖
        const dark = hepLooksDark(btn);
        btn.classList.toggle('hep-dark', dark);
        // 深色：清掉颜色类内联，让 .hep-clear-btn.hep-dark（!important）接管，
        // 有筛选时 .on 的红色规则更靠后，仍然优先
        // 只接管背景/边框与几何；文字颜色一律用插件自己的（与「查」按钮同一套配色），
        // 不复制原生按钮的文字色——原生可能是浅底白字，复制过来在白底按钮上就看不见了
        const colorKeys = ['background', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor'];
        Object.keys(style).forEach(function (k) {
            if (!style[k]) return;
            if (k === 'color') { btn.style.removeProperty('color'); return; }
            if (dark && colorKeys.indexOf(k) >= 0) { btn.style.removeProperty(k); return; }
            btn.style[k] = style[k];
        });
        if (dark) {
            btn.style.removeProperty('background-color');
            btn.style.removeProperty('border-color');
        }
        state.btnStyleKey = sig;
    }

    // ====== 原生表格时间列：改用后端返回的时长 / 剩余时间快照（不做每秒跳动） ======
    function orderOf(tds, noIdx) {
        if (!tds[noIdx]) return null;
        const m = /\d{15,}/.exec(tds[noIdx].textContent || '');
        return m ? (state.orderMap[m[0]] || null) : null;
    }

    // 上游原生时间文本：1312′36′′ / 09′14″ / 02'45"（引号可能是 U+2032 撇号、U+2033 双撇号或 ASCII，
    // 分钟位可能补零）。放宽匹配后这些格式都能被识别，秒级倒计时才会真正落到这一格文字上。
    const NATIVE_TIME_RE = /^-?\d+[\u2032\u00b4']\d{2}[\u2033\u2032"']{1,2}$/;
    const PLUGIN_TIME_RE = /^-?\d+'\d{2}"$/;
    // 被改写前的原生文本（保留原生引号样式），关掉「秒级走时」时原样还回去
    const NATIVE_TEXT_ATTR = 'data-hep-native';

    function looksLikeTimeNode(node) {
        if (!node) return false;
        const t = String(node.textContent == null ? '' : node.textContent).trim();
        return t === '' || NATIVE_TIME_RE.test(t) || PLUGIN_TIME_RE.test(t);
    }

    function clearTimeMark(node, cls) {
        if (!node) return;
        node.classList.remove(cls);
        node.removeAttribute('data-hep-dur');
        node.removeAttribute('data-hep-remain');
        node.removeAttribute(NATIVE_TEXT_ATTR);
    }

    // 在单元格里找承载原生时间文本的节点（不进入进度条内部）。
    // 只在文本确实是时间格式时才返回：切换页签后列索引可能错位，避免把时间写进「对应拣货容器」等列。
    function findTimeTarget(td, cls) {
        if (!td) return null;
        const marked = td.querySelector('.' + cls);
        if (marked) {
            if (looksLikeTimeNode(marked)) return marked;
            clearTimeMark(marked, cls);
        }
        if (td.classList.contains(cls)) {
            if (looksLikeTimeNode(td)) return td;
            clearTimeMark(td, cls);
        }
        const progress = td.querySelector('.next-progress, [class*="progress"]');
        const all = td.querySelectorAll('*');
        for (let i = 0; i < all.length; i++) {
            const node = all[i];
            if (progress && (node === progress || progress.contains(node))) continue;
            if (node.children && node.children.length) continue; // 只认叶子元素
            if (NATIVE_TIME_RE.test((node.textContent || '').trim())) {
                node.classList.add(cls);
                return node;
            }
        }
        // 时间文本直接挂在单元格上：只改文本节点，不重建 DOM（避免打断 React 渲染）
        const first = td.firstChild;
        if (td.childNodes.length === 1 && first && first.nodeType === 3 &&
            NATIVE_TIME_RE.test(String(first.nodeValue || '').trim())) {
            td.classList.add(cls);
            return td;
        }
        return null;
    }

    // 写入时间文本：只动文本节点，并把改写前的原生文本留档（关掉「秒级走时」时原样还回去）
    function writeTimeNode(node, shown, markAttr) {
        const last = node.getAttribute(markAttr);
        const cur = txt(node);
        // 当前文本不是上一次写进去的 → 说明这是原生文本（或 React 重绘后的新值），先留档再覆盖
        if (cur !== last) node.setAttribute(NATIVE_TEXT_ATTR, cur);
        if (last === shown && cur === shown) return;
        node.setAttribute(markAttr, shown);
        setText(node, shown);
    }

    // 作业 / 打包时长：上游值是「拉取那一刻」的已用秒数，两次拉取之间按本地时钟每秒 +1（正计时）。
    // 同样只改承载数字的文本节点，不动任何进度条。
    function setDurCell(td, sec, elapsed) {
        if (!td || sec == null || isNaN(sec)) return;
        const node = findTimeTarget(td, 'hep-timer');
        if (!node) return;
        writeTimeNode(node, formatOptTime(Math.round(Number(sec)) + (Number(elapsed) || 0)), 'data-hep-dur');
    }

    // 关掉「秒级走时」：把三列还原成原生文本、摘掉全部标记，之后完全交回页面自己刷新
    function restoreNativeCells(root) {
        if (!root) return;
        ['hep-timer', 'hep-remain-text'].forEach(function (cls) {
            const nodes = Array.prototype.slice.call(root.querySelectorAll('.' + cls));
            nodes.forEach(function (node) {
                const native = node.getAttribute(NATIVE_TEXT_ATTR);
                if (native != null) setText(node, native);
                node.classList.remove(cls);
                node.removeAttribute('data-hep-dur');
                node.removeAttribute('data-hep-remain');
                node.removeAttribute(NATIVE_TEXT_ATTR);
            });
        });
    }

    // 服务端返回的 fetchedAt 是「快照生成时刻」（命中 15 秒服务端缓存时会比现在早），
    // 以它为基准能让秒级倒计时更贴近真实剩余；缺失或时钟偏差过大（服务端与本地不同步）时退回本地时刻。
    function fetchBaseline(fetchedAt) {
        const now = Date.now();
        const at = Number(fetchedAt);
        if (!isFinite(at) || at <= 0) return now;
        const age = now - at;
        if (!isFinite(age) || age < 0 || age > 60000) return now;
        return now - age;
    }

    // 距离最近一次拉取（基准时刻）已经过去的整秒数。
    // 以绝对时间为基准而非累加，页面切到后台再回来也不会漂移。
    // 关掉「秒级走时」时恒为 0：三列时间只显示后端这次给的值（等价于跟随 30 秒刷新）。
    function elapsedSinceFetch() {
        if (!state.options.live) return 0;
        const base = Number(state.ordersAt) || 0;
        if (!base) return 0;
        const sec = Math.floor((Date.now() - base) / 1000);
        return sec > 0 ? sec : 0;
    }

    // 剩余时间列：上游 remain 是「拉取那一刻」的剩余秒数，两次拉取之间按本地时钟每秒递减。
    // 只改承载数字的文本节点，进度条（width / style）一律不碰。
    function setRemainCell(td, metric, elapsed) {
        if (!td || !metric || metric.remain == null) return; // 无数据时保留原生展示
        const node = findTimeTarget(td, 'hep-remain-text');
        if (!node) return; // 找不到原生时间文本时不改写，避免破坏原生进度条
        writeTimeNode(node, formatRemain(Number(metric.remain) - (Number(elapsed) || 0)), 'data-hep-remain');
    }

    // 表头名可能带图标/空白，按包含匹配
    function headIndex(heads, name) {
        for (let i = 0; i < heads.length; i++) {
            if (heads[i].indexOf(name) >= 0) return i;
        }
        return -1;
    }

    function applyTimeCells(root) {
        if (!root || state.historyMode || !state.orders.length) return;
        // 关掉「秒级走时」：完全不接管这三列，让页面按自己的节奏显示原生时间
        if (!state.options.live) return;
        const ths = headerCells(root);
        if (!ths.length) return;
        const heads = ths.map(txt);
        let noIdx = headIndex(heads, '批次/波次单号');
        if (noIdx < 0) noIdx = headIndex(heads, '批次单号'); // 组包模式下表头为「组包/批次单号」
        if (noIdx < 0) return;
        const durIdx = headIndex(heads, '批次作业时长');
        const packDurIdx = headIndex(heads, '打包时长');
        // 表头已改名：拣货剩余时间（原「仓内剩余时间」）/ 出库SLA剩余时间（原「履约剩余时间」）
        // 两个名字都认；取值也跟着换：新表头用 pickOdd / slaWhseOdd，旧表头仍是 warehouseOdd / deliveryOdd
        let whIdx = headIndex(heads, '拣货剩余时间');
        const whNew = whIdx >= 0;
        if (whIdx < 0) whIdx = headIndex(heads, '仓内剩余时间');
        let dlIdx = headIndex(heads, '出库SLA剩余时间');
        const dlNew = dlIdx >= 0;
        if (dlIdx < 0) dlIdx = headIndex(heads, '履约剩余时间');
        if (durIdx < 0 && packDurIdx < 0 && whIdx < 0 && dlIdx < 0) return;
        const elapsed = elapsedSinceFetch();
        bodyRows(root).forEach(function (tr) {
            const tds = tr.querySelectorAll('td');
            // 表头与行的列数不一致（切页签的中间态）时跳过，避免按索引写错列
            if (tds.length !== ths.length) return;
            const it = orderOf(tds, noIdx);
            if (!it) return;
            // 已取消批次的剩余时间与作业时长都已定稿，不再随本地时钟变化
            const live = it.status === 'cancel' ? 0 : elapsed;
            // 打包时长只在该批次仍处于「打包中」时正计时，其余状态视为已定稿
            const packLive = it.status === 'packaging' ? elapsed : 0;
            if (durIdx >= 0) setDurCell(tds[durIdx], it.optTime, live);
            if (packDurIdx >= 0) setDurCell(tds[packDurIdx], it.packageDuration, packLive);
            if (whIdx >= 0) setRemainCell(tds[whIdx], whNew ? it.pick : it.warehouse, live);
            if (dlIdx >= 0) setRemainCell(tds[dlIdx], dlNew ? it.sla : it.delivery, live);
        });
    }

    // 秒级走时：剩余时间倒计时、作业 / 打包时长正计时，都只重绘数字文本。
    // applyTimeCells 按「显示文本」去重（data-hep-remain / data-hep-dur），因此每秒复用它是安全的。
    function tickCountdown() {
        if (!state.options.live) return; // 设置里关掉「秒级走时」后不再每秒重绘
        if (document.hidden) return; // 后台标签页不空转，回到前台时按基准时刻一次性对齐
        if (state.historyMode || !state.orders.length) return;
        const root = cardRoot();
        if (!root) return;
        applyTimeCells(root);
    }

    // ====== 历史批次分页 ======
    function tabGroup(root) {
        return root.querySelector('.hippo-radio-group.text-radio-group-medium');
    }

    // 切换到原生的某个状态分页（如「拣货中」）：点它内部的 radio，走页面自己的选中逻辑
    function selectNativeTab(root, label) {
        const group = tabGroup(root);
        if (!group || !label) return false;
        const want = String(label).replace(/\s+/g, '');
        const labels = Array.prototype.slice.call(group.querySelectorAll('label.hippo-radio-wrapper'));
        for (let i = 0; i < labels.length; i++) {
            const lb = labels[i];
            if (lb.id === 'hep-history-tab') continue;
            const el = lb.querySelector('.hippo-radio-label') || lb;
            const t = txt(el).replace(/\s+/g, '');
            // 分页文案可能带计数（如「拣货中(12)」），用前缀匹配
            if (t !== want && t.indexOf(want) !== 0) continue;
            const input = lb.querySelector('input[type="radio"]');
            const isOn = function () { return input ? !!input.checked : lb.classList.contains('checked'); };
            // 已经在该分页就不必再点（以 radio 为准，避免类别滞后导致判断错误）
            if (isOn()) return true;
            try {
                (input || lb).click();
            } catch (e) {
                try { lb.click(); } catch (e2) { return false; }
            }
            // 个别版本 React 只在 label / 文字节点上监听：radio 没切换成就补点一次 label
            setTimeout(function () {
                if (isOn()) return;
                try { lb.click(); } catch (e) { /* 忽略 */ }
            }, 60);
            return true;
        }
        return false;
    }

    // 当前选中的原生分页文案（去掉计数后缀，如「拣货中(12)」→「拣货中」）
    function currentNativeTabLabel(root) {
        const group = tabGroup(root);
        if (!group) return '';
        const labels = Array.prototype.slice.call(group.querySelectorAll('label.hippo-radio-wrapper'));
        for (let i = 0; i < labels.length; i++) {
            const lb = labels[i];
            if (lb.id === 'hep-history-tab') continue;
            // 选中态以原生 radio 为准（插件的 checked 类可能滞后/残留），没有 radio 时才退回类
            const input = lb.querySelector('input[type="radio"]');
            const active = input ? !!input.checked : lb.classList.contains('checked');
            if (!active) continue;
            const el = lb.querySelector('.hippo-radio-label') || lb;
            return txt(el).replace(/\s+/g, '').replace(/[（(].*$/, '');
        }
        return '';
    }

    // 关闭「需要注意」筛选：切回点开之前所在的分页（历史批次视图单独还原）
    function restorePickOverTab() {
        const back = state.pickOverPrevTab;
        state.pickOverPrevTab = '';
        if (!back) return false;
        const root = cardRoot();
        if (!root) return false;
        if (back === 'history') {
            if (state.options.history && !state.historyMode) setHistoryMode(true);
            return true;
        }
        return selectNativeTab(root, back);
    }

    function injectTab(root) {
        const group = tabGroup(root);
        if (!group) return;
        if (!state.options.history) {
            const old = group.querySelector('#hep-history-tab');
            if (old && old.parentNode) old.parentNode.removeChild(old);
            return;
        }
        if (!group.querySelector('#hep-history-tab')) {
            // 用最后一个原生分页（「已取消」）作为模板：间距 / 分隔线 / 字号与它完全一致
            const samples = group.querySelectorAll('label.hippo-radio-wrapper');
            const sample = samples.length ? samples[samples.length - 1] : null;
            let tab;
            if (sample) {
                tab = sample.cloneNode(true);
                const input = tab.querySelector('input');
                if (input && input.parentNode) input.parentNode.removeChild(input);
                tab.classList.remove('checked');
                // 克隆自原生节点：清掉埋点属性，避免重复
                tab.removeAttribute('data-spm-anchor-id');
                Array.prototype.slice.call(tab.querySelectorAll('[data-spm-anchor-id]')).forEach(function (el) {
                    el.removeAttribute('data-spm-anchor-id');
                });
            } else {
                tab = document.createElement('label');
                tab.className = 'hippo-radio-wrapper';
                tab.appendChild(document.createElement('span')).className = 'hippo-radio-label';
            }
            tab.id = 'hep-history-tab';
            const label = tab.querySelector('.hippo-radio-label');
            if (label) {
                label.style.color = HISTORY_TAB_COLOR;
                label.textContent = '历史批次';
            } else {
                tab.style.color = HISTORY_TAB_COLOR;
                tab.textContent = '历史批次';
            }
            tab.addEventListener('click', function (e) {
                e.preventDefault();
                e.stopPropagation();
                // 与原生单选一致：已选中时再点不切换，退出请点原生分页
                if (!state.historyMode) setHistoryMode(true);
            });
            group.appendChild(tab);
        }
        if (!group.dataset.hepBound) {
            group.dataset.hepBound = '1';
            // 原生分页：点击即退出历史批次（即使点的是当前已选中的分页也能切回）
            group.addEventListener('click', function (e) {
                const lb = e.target && e.target.closest ? e.target.closest('label.hippo-radio-wrapper') : null;
                if (!lb || lb.id === 'hep-history-tab') return;
                if (state.historyMode) setHistoryMode(false);
                // 原生分页切换后 React 会重建表格，稍后再套一次筛选（商品/人员/滑道等都适用）
                setTimeout(function () {
                    const r = cardRoot();
                    if (r) applyNativeFilter(r);
                }, 80);
            }, true);
            group.addEventListener('change', function (e) {
                if (e.target && e.target.type === 'radio' && state.historyMode) setHistoryMode(false);
            });
        }
        updateTabLabel();
        applyTabSelection(root);
    }

    // 拉一次补全状态，把「未补全 N」显示到历史批次页签
    function loadBfStatus() {
        return apiRequest('GET', '/batch/history/backfill').then(function (d) {
            if (d && d.success) {
                const n = Number(d.missing) || 0;
                if (n !== state.bfMissing) {
                    state.bfMissing = n;
                    updateTabLabel();
                }
            }
            return d;
        }).catch(function () { return null; });
    }

    function updateTabLabel() {
        const tab = document.getElementById('hep-history-tab');
        if (!tab) return;
        const n = state.historyTotal || state.history.length;
        const missing = state.authorized ? (state.bfMissing || 0) : 0;
        const text = '历史批次' + (state.authorized && n ? '(' + n + ')' : '') +
            (missing ? ' · ' + missing : '');
        const color = state.historyMode ? HISTORY_TAB_ACTIVE_COLOR : HISTORY_TAB_COLOR;
        const label = tab.querySelector('.hippo-radio-label');
        if (label) {
            label.style.color = color;
            label.textContent = text;
        } else {
            tab.style.color = color;
            tab.textContent = text;
        }
    }

    // 历史批次与原生分页互斥选中：进入时只取消原生分页的选中样式（保留其原有灰色），退出时按真实选中的 radio 还原
    function applyTabSelection(root) {
        const group = tabGroup(root);
        if (!group) return;
        const ours = document.getElementById('hep-history-tab');
        Array.prototype.slice.call(group.querySelectorAll('label.hippo-radio-wrapper')).forEach(function (lb) {
            if (lb.id === 'hep-history-tab') return;
            if (state.historyMode) {
                lb.classList.remove('checked');
                lb.classList.remove('hep-muted');
            } else {
                lb.classList.remove('hep-muted');
                const input = lb.querySelector('input[type="radio"]');
                if (input && input.checked) lb.classList.add('checked');
                else lb.classList.remove('checked');
            }
        });
        if (ours) {
            ours.classList.toggle('checked', state.historyMode);
            ours.classList.toggle('hep-muted', !state.historyMode);
            // 选中时蓝色，未选中恢复原生灰
            const color = state.historyMode ? HISTORY_TAB_ACTIVE_COLOR : HISTORY_TAB_COLOR;
            const label = ours.querySelector('.hippo-radio-label');
            if (label) label.style.color = color;
            else ours.style.color = color;
        }
    }

    // ====== 前场/后场 × 状态 单数统计（放在「历史批次」右侧） ======
    // 数据来自工作台「拣货状态监控」同源接口（/batch/pick-status）：
    //   待组包 = waitGroupPack；组包中 = grouping；待拣货 = toPick；拣货中 = picking；
    //   待拣未下 = toPickUnPush（仅在该场有数据时显示）；
    //   前后场按上游拣货分区（分区名含「后场」= 后场，其余 = 前场），跨区 / 虚拟分区不计
    function statCounts() {
        const zero = function () {
            return { waitingGrouped: 0, grouping: 0, toPick: 0, toPickUnPush: 0, toPickPushed: 0, picking: 0 };
        };
        const src = state.pickStats || {};
        return {
            '前场': Object.assign(zero(), src['前场'] || {}),
            '后场': Object.assign(zero(), src['后场'] || {})
        };
    }

    // ====== 拣货超时告警：批次下任一拣货单的拣货时长（pickDuration）超过阈值即命中 ======
    // 时长只在批次明细接口里，拣货中批次需预热明细（30 秒缓存 + 并发上限）
    function pickOverNo(no) {
        const entry = state.details[no];
        if (!entry || entry.error || !entry.data) return false;
        const pos = entry.data.pickOrders || [];
        for (let i = 0; i < pos.length; i++) {
            const po = pos[i];
            if (!po) continue;
            // 只检测「正在拣货」的拣货单：已拣完 / 已取消的单子时长再长也不算超时
            if (String(po.status) !== 'picking') continue;
            if (Number(po.pickDuration) > alertSec()) return true;
        }
        return false;
    }

    function overPickList() {
        if (!state.options.alert) return [];
        return (state.orders || []).filter(function (it) {
            return it && it.status === 'picking' && it.batchOrderNo && pickOverNo(String(it.batchOrderNo));
        });
    }

    // 点击反馈：气泡轻微缩放 + 一圈外扩高亮（视觉确认「点到了」）
    function flashAlert(el) {
        if (!el) return;
        try {
            el.classList.remove('hep-alert-flash');
            void el.offsetWidth;                       // 强制重排，动画可重复触发
            el.classList.add('hep-alert-flash');
            setTimeout(function () { try { el.classList.remove('hep-alert-flash'); } catch (e) {} }, 460);
        } catch (e) { /* 忽略 */ }
    }

    // 记录 / 恢复页面滚动位置：切分页会把列表滚回顶部，退出筛选时回到原位置
    function scrollSnapshot() {
        try {
            const box = document.scrollingElement || document.documentElement;
            return { win: box ? box.scrollTop : 0 };
        } catch (e) { return null; }
    }
    function restoreScroll(snap) {
        if (!snap || snap.win == null) return;
        try {
            const box = document.scrollingElement || document.documentElement;
            if (box) box.scrollTop = snap.win;
        } catch (e) { /* 忽略 */ }
    }

    // 跳到能看到超时批次的状态分页。
    // 注意：工作台把「待拣货」与「拣货中」合并在同一个分页里，直接按「拣货中」这个名字
    // 找会匹配不到（表现为点了没反应），所以按语义挑选：同时含「待拣」+「拣货」的最优先。
    function jumpToAlertTab(root) {
        const group = tabGroup(root);
        if (!group) return false;
        const labels = Array.prototype.slice.call(group.querySelectorAll('label.hippo-radio-wrapper'))
            .filter(function (lb) { return lb.id !== 'hep-history-tab'; });
        const cands = labels.map(function (lb) {
            const el = lb.querySelector('.hippo-radio-label') || lb;
            return { t: txt(el).replace(/\s+/g, '') };
        }).filter(function (c) { return c.t; });
        const pick = function (re) {
            for (let i = 0; i < cands.length; i++) if (re.test(cands[i].t)) return cands[i].t;
            return '';
        };
        // ① 工作台把两者合并成一个分页，实际文案是「待拣货与拣货中(12)」：
        //    同时含「待拣」和「拣货」→ 命中
        let want = pick(/待拣.*拣货|拣货.*待拣/);
        // ② 只含「拣货」（拣货中 / 拣货作业）
        if (!want) want = pick(/拣货/);
        // ③ 只含「待拣」
        if (!want) want = pick(/待拣/);
        // ④ 兜底「全部」
        if (!want) want = pick(/全部/);
        return want ? selectNativeTab(root, want) : false;
    }

    // 预警批次已全部完结（或告警总开关被关掉）：自动退出「只看超时批次」，
    // 恢复到点击气泡之前的列表视图 —— 否则过滤条件无人可命中，表格会空掉。
    function exitPickOverFilter() {
        if (!state.pickOverFilter) return false;
        state.pickOverFilter = false;
        restorePickOverTab();                       // 切回点开之前所在的分页
        restoreScroll(state.pickOverPrevScroll);    // 同时回到原来的滚动位置
        state.pickOverPrevScroll = null;
        const root = cardRoot();
        if (root) applyNativeFilter(root);
        return true;
    }

    function pumpPickOverQueue() {
        while (Object.keys(state.pickOverActive).length < DETAIL_MAX_CONCURRENT && state.pickOverQueue.length) {
            const no = state.pickOverQueue.shift();
            state.pickOverActive[no] = true;
            apiRequest('GET', '/batch/orders/' + encodeURIComponent(no))
                .then(function (d) {
                    if (!d || !d.success) throw new Error((d && d.message) || '加载明细失败');
                    state.details[no] = { at: Date.now(), data: d.data };
                })
                .catch(function (err) {
                    state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
                })
                .then(function () {
                    delete state.pickOverActive[no];
                    pumpPickOverQueue();
                    const root = cardRoot();
                    if (root) renderStatBar(root);   // 明细到货后刷新气泡
                    scheduleSync();                  // 筛选开着时同步过滤结果
                });
        }
    }

    function warmPickDetails() {
        if (!state.options.alert) return;
        (state.orders || []).forEach(function (it) {
            if (!it || it.status !== 'picking' || !it.batchOrderNo) return;
            const no = String(it.batchOrderNo);
            const hit = state.details[no];
            if (hit && Date.now() - hit.at < DETAIL_TTL_MS) return;
            if (state.pickOverActive[no] || state.pickOverQueue.indexOf(no) >= 0) return;
            state.pickOverQueue.push(no);
        });
        pumpPickOverQueue();
    }

    function renderStatBar(root) {
        const group = tabGroup(root);
        if (!group) return;
        let bar = document.getElementById('hep-stat-bar');
        if (!bar) {
            bar = document.createElement('span');
            bar.id = 'hep-stat-bar';
            bar.className = 'hep-stat-bar';
        }
        // 点击气泡框手动刷新：最多 5 秒一次，静默刷新（无提示）
        if (bar.getAttribute('data-hep-click') !== '1') {
            bar.setAttribute('data-hep-click', '1');
            bar.style.cursor = 'pointer';
            bar.addEventListener('click', function () {
                const now = Date.now();
                if (now - lastPickStatsClickAt < 5000) return;
                lastPickStatsClickAt = now;
                loadPickStats(true);
            });
        }
        // 始终紧跟在「历史批次」右侧
        const tab = group.querySelector('#hep-history-tab');
        if (tab) {
            if (tab.nextSibling !== bar) group.insertBefore(bar, tab.nextSibling);
        } else if (bar.parentNode !== group) {
            group.appendChild(bar);
        }
        // 手动刷新时的气泡圈：紧跟统计条右侧
        let spin = document.getElementById('hep-stat-spin');
        if (!spin) {
            spin = document.createElement('span');
            spin.id = 'hep-stat-spin';
            spin.className = 'hep-stat-spin';
        }
        if (bar.nextSibling !== spin) group.insertBefore(spin, bar.nextSibling);
        // 高度与原生分页对齐：取原生 label 的实际高度
        const sample = group.querySelector('label.hippo-radio-wrapper');
        const h = sample && sample.offsetHeight ? sample.offsetHeight : 0;
        if (h > 0) {
            const want = h + 'px';
            if (bar.style.height !== want) bar.style.height = want;
        }
        const c = statCounts();
        // 待拣货告警：>10 橙色，>18 红色，≥20 红色闪烁
        const pickCls = function (v) {
            if (v > 20) return 'hep-blink';
            if (v > 16) return 'hep-danger';
            if (v > 10) return 'hep-warn';
            return '';
        };
        const seg = function (area) {
            const x = c[area];
            const items = STAT_STATUSES.filter(function (s) {
                // optional 项（待拣未下）：该场为 0 时不显示
                if (s.optional) return (Number(x[s.code]) || 0) > 0;
                return true;
            }).map(function (s) {
                const v = Number(x[s.code]) || 0;
                // 待拣货按阈值分级；「待拣未下」整项红色加粗（默认隐藏，仅在 >0 时出现）
                const unpush = s.code === 'toPickUnPush';
                const cls = s.code === 'toPick' ? pickCls(v) : '';
                return '<span class="hep-stat-item' + (unpush ? ' hep-unpush' : '') + '">' + s.label + ' <b' +
                    (cls ? ' class="' + cls + '"' : '') + '>' + v + '</b></span>';
            }).join('');
            return '<span class="hep-stat-seg"><span class="hep-stat-area">' + area + '</span>' + items + '</span>';
        };
        // 拣货中 · 存在拣货单时长超过阈值：气泡告警（点击筛选 / 再次点击取消）
        const over = overPickList();
        // 超时批次已全部完结（或告警被关）：自动退出筛选，回到点击前的视图
        if (state.pickOverFilter && (!state.options.alert || !over.length)) exitPickOverFilter();
        const alertHtml = (over.length || state.pickOverFilter)
            ? '<span id="hep-pick-alert" class="hep-stat-alert' + (state.pickOverFilter ? ' on' : '') +
              '" title="拣货中 · 存在拣货时长 > ' + Math.round(alertSec() / 60) +
              ' 分钟的拣货单（点击筛选 / 再次点击取消）">需要注意 <b>' + over.length + '</b></span>'
            : '';
        // 拣货效率：取自「拣货效率系统」当日汇总（rows ÷ hours）
        // 独立刷新：点这一项只刷效率，不影响左侧的状态统计
        const effHtml = state.options.efficiency === false ? '' : (function () {
            const e = state.eff;
            const loadingCls = state.loadingEff ? ' hep-eff-loading' : '';
            const fetchingCls = state.effFetching ? ' hep-eff-fetching' : '';   // 由渲染输出，重渲染不丢
            const errCls = state.effFetchError ? ' hep-eff-error' : '';
            const fmt = function (v) { return (Number(v) || 0).toFixed(1); };
            // 涨跌标记：只记录「数值真的增减」；数值相同时保留上一次的方向与幅度
            const marks = state.options.effDelta === false ? null : (state.effDelta || null);
            const delta = function (name) {
                const m = marks ? marks[name] : null;
                if (!m || !m.dir) return { html: '', text: '' };
                const up = m.dir === 'up';
                const dAbs = Math.abs(Number(m.delta) || 0);
                return {
                    html: '<span class="hep-eff-delta ' + (up ? 'up' : 'down') + '">' + (up ? '▲' : '▼') + '</span>',
                    text: (up ? '↑+' : '↓-') + dAbs.toFixed(1)
                };
            };
            const item = function (label, v, dl) {
                return '<span class="hep-stat-item">' + label + ' <b>' + v + '</b>' + ((dl && dl.html) || '') + '</span>';
            };
            if (!e) {
                return '<span class="hep-stat-seg hep-stat-eff hep-eff-dim' + loadingCls + fetchingCls + errCls + '" title="拣货效率加载中…（点击刷新 / 双击取数）">' +
                    '<span class="hep-stat-area">效率</span>' + item('前', '--') + item('后', '--') + '</span>';
            }
            const hasSplit = !!(e.front || e.back);
            const dFront = delta('front');
            const dBack = delta('back');
            const dTotal = delta('eff');
            const body = hasSplit
                ? item('前', e.front ? fmt(e.front.eff) : '--', dFront) + item('后', e.back ? fmt(e.back.eff) : '--', dBack)
                : item('合计', fmt(e.eff), dTotal);
            const parts = [state.effFetching ? '正在向拣货效率系统取数…' : ('拣货效率（' + (e.date || '今日') + '）')];
            if (marks) {
                const cmp = [];
                const markText = function (label, m, d0) {
                    if (!m || !d0.text) return;
                    const fromAt = m.fromAt ? '（较 ' + m.fromAt + '）' : '';
                    cmp.push(label + ' ' + d0.text + fromAt);
                };
                markText('前', marks.front, dFront);
                markText('后', marks.back, dBack);
                if (!hasSplit) markText('合计', marks.eff, dTotal);
                if (cmp.length) parts.push('最近一次变化：' + cmp.join('，'));
            }
            if (state.effFetchNote) parts.push(state.effFetchNote);
            if (state.effFetchError) parts.push(state.effFetchError);
            if (e.front) parts.push('前场：' + (e.front.rows || 0) + ' 行 ÷ ' + fmt(e.front.hours) + ' 工时 = ' + fmt(e.front.eff) + ' 行/时');
            if (e.back) parts.push('后场：' + (e.back.rows || 0) + ' 行 ÷ ' + fmt(e.back.hours) + ' 工时 = ' + fmt(e.back.eff) + ' 行/时');
            parts.push('合计：' + (Number(e.rows) || 0) + ' 行 ÷ ' + fmt(e.hours) + ' 工时 = ' + fmt(e.eff) + ' 行/时，参与 ' + (Number(e.persons) || 0) + ' 人（点击刷新效率）');
            const timeHtml = e.periodEnd
                ? '<span class="hep-stat-item hep-eff-meta" title="数据时间 ' + (e.date || '') + ' ' + String(e.periodStart || '') +
                  (e.periodStart ? '~' : '') + String(e.periodEnd) + '（共 ' + (Number(e.recordCount) || 0) + ' 条记录）">' +
                  String(e.periodEnd) + '</span>'
                : '';
            return '<span class="hep-stat-seg hep-stat-eff' + loadingCls + fetchingCls + errCls + '" title="' + parts.join(' · ').replace(/"/g, '') + '">' +
                '<span class="hep-stat-area">效率</span>' + body + '<span class="hep-stat-item hep-eff-meta">行/时</span>' + timeHtml + '</span>';
        })();
        // 任务统计段：补货（三项汇总）/ 预留 / 后场补后场，数字是「待派工/作业中」
        const taskHtml = (function () {
            const t = state.taskStat && state.taskStat.summary;
            const loadCls = state.loadingTaskStat ? ' hep-stat-task-loading' : '';
            const pair = function (v) {
                const x = v || { dispatch: 0, working: 0 };
                return '<b>' + (Number(x.dispatch) || 0) + '</b>/<b>' + (Number(x.working) || 0) + '</b>';
            };
            // 超时（listTaskQty 的 overtime）→ 红字；数量为 0 → 白字
            const flag = function (v) {
                const x = v || { dispatch: 0, working: 0, total: 0 };
                if (x.overtime) return ' hep-task-ot';
                if ((Number(x.total) || 0) === 0) return ' hep-task-zero';
                return '';
            };
            if (!t) {
                return '<span class="hep-stat-seg hep-stat-task hep-stat-task-dim' + loadCls + '" title="补货 / 预留 / 后场补后场（待派工/作业中），加载中…（点击刷新）">' +
                    '<span class="hep-stat-area">任务</span>' +
                    '<span class="hep-stat-item">补货 <b>--</b></span>' +
                    '<span class="hep-stat-item">预留 <b>--</b></span>' +
                    '<span class="hep-stat-item">后补后 <b>--</b></span></span>';
            }
            const rep = t.replenish || { dispatch: 0, working: 0 };
            const res = t.reserve || { dispatch: 0, working: 0 };
            const b2b = t.backToBack || { dispatch: 0, working: 0 };
            const tip = '补货（后场补前场）：待派工 ' + rep.dispatch + ' · 作业中 ' + rep.working +
                '；预留：待派工 ' + res.dispatch + ' · 作业中 ' + res.working +
                '；后场补后场：待派工 ' + b2b.dispatch + ' · 作业中 ' + b2b.working +
                '（数字=待派工/作业中，点击刷新，服务端缓存 10 秒）';
            return '<span class="hep-stat-seg hep-stat-task' + loadCls + '" title="' + tip + '">' +
                '<span class="hep-stat-area">任务</span>' +
                '<span class="hep-stat-item' + flag(rep) + '">补货 ' + pair(rep) + '</span>' +
                '<span class="hep-stat-item' + flag(res) + '">预留 ' + pair(res) + '</span>' +
                '<span class="hep-stat-item' + flag(b2b) + '">后补后 ' + pair(b2b) + '</span></span>';
        })();
        const html = seg('前场') + '<span class="hep-stat-sep"></span>' + seg('后场') + alertHtml + effHtml + taskHtml;
        const hasAlert = !!(over.length || state.pickOverFilter);
        if (bar.classList.contains('has-alert') !== hasAlert) bar.classList.toggle('has-alert', hasAlert);
        if (bar.innerHTML !== html) bar.innerHTML = html;
        // 「需要注意」气泡：点击切换「只看超时批次」，再点一次取消
        const alertEl = bar.querySelector('#hep-pick-alert');
        if (alertEl && alertEl.getAttribute('data-hep-click') !== '1') {
            alertEl.setAttribute('data-hep-click', '1');
            alertEl.addEventListener('click', function () {
                const turningOn = !state.pickOverFilter;
                state.pickOverFilter = turningOn;
                const r = cardRoot();
                if (!r) return;
                flashAlert(alertEl);                    // 点击反馈：缩放 + 外扩高亮
                if (turningOn) {
                    // 记住来时的分页与滚动位置（历史批次视图单独标记），再切到状态分页：
                    // 超时批次都是 status=picking，停在别的分页过滤后一条都看不到
                    state.pickOverPrevTab = state.historyMode ? 'history' : currentNativeTabLabel(r);
                    state.pickOverPrevScroll = scrollSnapshot();
                    if (state.historyMode) setHistoryMode(false);
                    jumpToAlertTab(r);
                } else {
                    restorePickOverTab();   // 关闭筛选：切回点开之前的分页
                    restoreScroll(state.pickOverPrevScroll);
                    state.pickOverPrevScroll = null;
                }
                applyNativeFilter(r);
                renderStatBar(r);
                scheduleSync();   // 分页切走后页面会重渲染，稍后再套一次筛选
            });
        }


        // 任务统计：点击刷新（5 秒内最多一次）
        const taskEl = bar.querySelector('.hep-stat-task');
        if (taskEl && taskEl.getAttribute('data-hep-click') !== '1') {
            taskEl.setAttribute('data-hep-click', '1');
            taskEl.addEventListener('click', function (e) {
                if (e && e.stopPropagation) e.stopPropagation();
                const now = Date.now();
                if (now - (state.lastTaskClickAt || 0) < 5000) return;
                state.lastTaskClickAt = now;
                loadTaskStat(true);
            });
        }

        // 效率项：点击只刷新效率（5 秒内最多一次）
        const effEl = bar.querySelector('.hep-stat-eff');
        if (effEl && effEl.getAttribute('data-hep-click') !== '1') {
            effEl.setAttribute('data-hep-click', '1');
            effEl.addEventListener('click', function (e) {
                if (e && e.stopPropagation) e.stopPropagation();   // 不要冒泡到统计条的整体点击
                const now = Date.now();
                if (now - (state.lastEffClickAt || 0) < 5000) return;
                state.lastEffClickAt = now;
                loadEfficiency(true);
            });
            // 双击：让「拣货效率系统」去 UMS 取一次数（POST /api/ums/fetch）
            effEl.addEventListener('dblclick', function (e) {
                if (e) { e.stopPropagation(); if (e.preventDefault) e.preventDefault(); }
                triggerEfficiencyFetch();
            });
        }

        // 与「历史批次」标签垂直居中对齐：直接读取实测位置校正（原生分组可能是 inline-block / flex）
        // 内容 / 视口 / 主题 / 选中分页都没变时，对齐位移不会变，省掉 2~4 次布局读取
        const alignKey = window.innerWidth + '|' + (state.dark ? 'd' : 'l') + '|' +
            (spin.classList.contains('on') ? 's' : '') + '|' + (sample ? (sample.getAttribute('class') || '') : '') + '|' + html;
        if (sample && state.barAlignKey !== alignKey) {
            // 直接在当前位移基础上求差值：不再「先清零 → 测量 → 再写」，省掉两次强制重排
            const curDy = function (el) {
                const m = /translateY\((-?[\d.]+)px\)/.exec(el.style.transform || '');
                return m ? Number(m[1]) : 0;
            };
            const lr = sample.getBoundingClientRect();
            const br = bar.getBoundingClientRect();
            const dy = Math.round((lr.top + lr.bottom - br.top - br.bottom) / 2) + curDy(bar);
            const wantTf = dy ? 'translateY(' + dy + 'px)' : '';
            if ((bar.style.transform || '') !== wantTf) bar.style.transform = wantTf;
            // 气泡圈与统计条垂直居中（用 top 校正，避免覆盖旋转动画的 transform）
            if (spin.classList.contains('on')) {
                const curTop = parseFloat(spin.style.top) || 0;
                const br2 = bar.getBoundingClientRect();
                const sr = spin.getBoundingClientRect();
                const dy2 = Math.round((br2.top + br2.bottom - sr.top - sr.bottom) / 2) + curTop;
                const wantTop = dy2 ? dy2 + 'px' : '';
                if ((spin.style.top || '') !== wantTop) spin.style.top = wantTop;
            }
            state.barAlignKey = alignKey;
        }
    }

    function ensureHistoryBox(root) {
        if (!root) return null;
        let box = document.getElementById('hep-history');
        if (box && root.contains(box)) return box;
        if (box && box.parentNode) box.parentNode.removeChild(box);
        box = document.createElement('div');
        box.id = 'hep-history';
        box.className = 'hep-history';
        box.style.display = state.historyMode ? '' : 'none';
        const wrapper = nativeWrapper(root);
        if (wrapper && wrapper.parentNode) {
            wrapper.parentNode.insertBefore(box, wrapper.nextSibling);
        } else {
            root.appendChild(box);
        }
        // 点击历史行 → 弹出批次单拣货明细；点击分页按钮 → 翻页
        // 合流筛选：change 事件单独绑（click 委托里拿不到 select 的选值变化）
        box.addEventListener('change', function (e) {
            const sel = e.target && e.target.closest ? e.target.closest('[data-hep-merge]') : null;
            if (!sel) return;
            state.merge = String(sel.value || '');
            state.historyPage = 1;
            loadHistory(1);
        });
        box.addEventListener('click', function (e) {
            const bfBtn = e.target && e.target.closest ? e.target.closest('[data-hep-backfill]') : null;
            if (bfBtn) {
                openBfModal();
                return;
            }
            const refreshBtn = e.target && e.target.closest ? e.target.closest('[data-hep-refresh]') : null;
            if (refreshBtn) {
                if (refreshBtn.disabled) return;
                refreshBtn.disabled = true;
                const prev = refreshBtn.textContent;
                refreshBtn.textContent = '刷新中…';
                refreshAll();
                setTimeout(function() {
                    if (refreshBtn.isConnected !== false) {
                        refreshBtn.disabled = false;
                        refreshBtn.textContent = prev || '刷新';
                    }
                }, 1200);
                return;
            }
            const dayBtn = e.target && e.target.closest ? e.target.closest('[data-hep-day]') : null;
            if (dayBtn) {
                const d = dayBtn.getAttribute('data-hep-day');
                if (d && d !== state.historyDay) {
                    state.historyDay = d;
                    state.historyDayAuto = (d === cnDayKey(0));
                    state.historyPage = 1;
                    // 商品筛选生效时，按新归档日期重新查商品
                    if (state.skuSet && state.skuItem) queryBatchesForItem(state.skuItem, state.skuName);
                    else loadHistory(1);
                }
                return;
            }
            const pageBtn = e.target && e.target.closest ? e.target.closest('[data-hep-page]') : null;
            if (pageBtn) {
                const dir = pageBtn.getAttribute('data-hep-page');
                if (dir === 'prev' && state.historyPage > 1) loadHistory(state.historyPage - 1);
                else if (dir === 'next' && state.historyPage < state.historyPages) loadHistory(state.historyPage + 1);
                return;
            }
            const tr = e.target && e.target.closest ? e.target.closest('tr[data-no]') : null;
            if (tr) openDetail(tr.getAttribute('data-no'), tr.getAttribute('data-status'));
        });
        // 每页条数
        box.addEventListener('change', function (e) {
            if (!e.target || e.target.id !== 'hep-history-size') return;
            const n = parseInt(e.target.value, 10);
            state.historyPageSize = isNaN(n) || n <= 0 ? HISTORY_PAGE_SIZE : n;
            loadHistory(1);
        });
        return box;
    }

    function setHistoryMode(on) {
        state.historyMode = on;
        const root = cardRoot();
        if (!root) return;
        const wrapper = nativeWrapper(root);
        if (wrapper) wrapper.style.display = on ? 'none' : '';
        const box = ensureHistoryBox(root);
        if (box) box.style.display = on ? '' : 'none';
        applyTabSelection(root);
        if (on) {
            state.historyPage = 1;
            renderHistory();
            loadHistory();
        } else {
            clearHistoryHighlight();
            applyNativeFilter(root);
            // React 重建表格后再套一次（商品/人员/滑道筛选在切换分页后依然生效）
            setTimeout(function () {
                const r = cardRoot();
                if (r) applyNativeFilter(r);
            }, 80);
        }
    }

    // 文本里的容器号包成可点（与表格单元格同一套类名，外观不变）
    function hepWrapCodes(text) {
        if (state.options.codeBarcode === false) return esc(text);
        return esc(text).replace(HEP_CODE_RE, function (m) {
            return '<span class="hep-barcode-code" data-hep-bc="' + m + '" title="点击生成条码">' + m + '</span>';
        });
    }

    function containerHtml(it) {
        if (Array.isArray(it.pickPartitionDesc) && it.pickPartitionDesc.length) {
            return it.pickPartitionDesc.map(function (v) { return '<div>' + hepWrapCodes(v) + '</div>'; }).join('');
        }
        const list = (it.containers || []).filter(function (c) { return c.containerCode || c.partitionName; });
        if (!list.length) return '--';
        return list.map(function (c) {
            const prefix = c.recognitionDesc ? esc(c.recognitionDesc + '：') : '';
            const code = c.containerCode && state.options.codeBarcode !== false
                ? '<span class="hep-barcode-code" data-hep-bc="' + esc(c.containerCode) + '" title="点击生成条码">' + esc(c.containerCode) + '</span>'
                : esc(c.containerCode || '');
            const rest = [c.partitionName, c.pickerName].filter(Boolean).map(function (v) { return esc(v); }).join('-');
            const tail = rest ? (code ? '-' : '') + rest : '';
            if (!code && !rest) return '<div>--</div>';
            return '<div>' + prefix + code + tail + '</div>';
        }).join('');
    }

    function batchNoHtml(it) {
        const groups = (Array.isArray(it.taskGroupNos) ? it.taskGroupNos : []).map(groupTag).filter(Boolean);
        const tags = Array.isArray(it.tags) ? it.tags : [];
        const chips = tags.map(function (t) {
            const isCancel = String(t).indexOf('取消') >= 0;
            return '<span class="hep-tag' + (isCancel ? ' error' : '') + '">' + esc(t) + '</span>';
        }).concat(groups.map(function (g) {
            return '<span class="hep-tag">' + esc(g) + '</span>';
        })).join('');
        return '<div class="hep-no">' + esc(it.batchOrderNo || '-') + '</div>' +
            '<div class="hep-wave">/ ' + esc(it.waveOrderNo || '-') + '</div>' +
            (chips ? '<div class="hep-tags">' + chips + '</div>' : '');
    }

    function mergeCellHtml(it) {
        const m = mergeInfo(it);
        return '<span class="hep-merge ' + m.cls + '">' + esc(m.label) + '</span>';
    }


    // ====== 历史批次表格的筛选命中高亮 ======
    function clearHistoryHighlight() {
        const box = document.getElementById('hep-history');
        if (!box) return;
        const marks = box.querySelectorAll('mark.hep-history-mark');
        for (let i = 0; i < marks.length; i++) {
            const m = marks[i];
            const parent = m.parentNode;
            if (!parent) continue;
            parent.replaceChild(document.createTextNode(m.textContent || ''), m);
            parent.normalize();
        }
    }

    function historyHighlightTargets() {
        const out = [];
        const pushText = function (v) {
            const s = String(v == null ? '' : v).trim().toLowerCase();
            if (s) out.push({ term: s });
        };
        pushText(state.picker);
        pushText(state.packer);
        pushText(state.orderNo);
        pushText(state.tunnel);
        if (String(state.picker || '').trim()) out.push({ pinyin: String(state.picker).trim().toLowerCase() });
        if (String(state.packer || '').trim()) out.push({ pinyin: String(state.packer).trim().toLowerCase() });
        const c = String(state.container || '').trim().replace(/^[xX]+/, '').replace(/^0+/, '');
        if (c) out.push({ digits: c });
        if (state.skuSet) {
            Object.keys(state.skuSet).concat(state.skuWaves || []).forEach(function (code) {
                const t = String(code || '').trim().toLowerCase();
                if (t) out.push({ term: t });
            });
        }
        return out;
    }

    function applyHistoryHighlight() {
        clearHistoryHighlight();
        const box = document.getElementById('hep-history');
        if (!box) return;
        const targets = historyHighlightTargets();
        if (!targets.length) return;

        // 先收集文本节点再改，避免边改边遍历
        const nodes = [];
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            const parent = node.parentElement;
            if (parent && parent.closest && (parent.closest('.hep-hist-head') || parent.closest('mark.hep-history-mark'))) continue;
            if (String(node.nodeValue || '').trim()) nodes.push(node);
        }

        nodes.forEach(function (n) {
            const text = n.nodeValue || '';
            const spans = [];
            const addSpan = function (start, len) { if (len > 0) spans.push([start, start + len]); };
            targets.forEach(function (item) {
                if (item.term) {
                    const low = text.toLowerCase();
                    let from = 0, at;
                    while ((at = low.indexOf(item.term, from)) >= 0) {
                        addSpan(at, item.term.length);
                        from = at + item.term.length;
                    }
                } else if (item.pinyin) {
                    const re = /[\u4e00-\u9fff]+/g;
                    let m;
                    while ((m = re.exec(text))) if (pyMatch(m[0], item.pinyin)) addSpan(m.index, m[0].length);
                } else if (item.digits) {
                    const re = /[0-9]+/g;
                    let m;
                    while ((m = re.exec(text))) {
                        const norm = m[0].replace(/^0+/, '');
                        if (norm && (norm.indexOf(item.digits) >= 0 || item.digits.indexOf(norm) >= 0)) addSpan(m.index, m[0].length);
                    }
                }
            });
            if (!spans.length) return;
            spans.sort(function (a, b) { return a[0] - b[0]; });
            const merged = [];
            spans.forEach(function (sp) {
                const last = merged[merged.length - 1];
                if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
                else merged.push([sp[0], sp[1]]);
            });
            const frag = document.createDocumentFragment();
            let pos = 0;
            merged.forEach(function (sp) {
                if (sp[0] > pos) frag.appendChild(document.createTextNode(text.slice(pos, sp[0])));
                const mark = document.createElement('mark');
                mark.className = 'hep-history-mark';
                mark.textContent = text.slice(sp[0], sp[1]);
                frag.appendChild(mark);
                pos = sp[1];
            });
            if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
            if (n.parentNode) n.parentNode.replaceChild(frag, n);
        });
    }

    function renderHistory() {
        const box = document.getElementById('hep-history');
        if (!box) return;
        clearHistoryHighlight();
        if (!state.authorized) {
            box.innerHTML = '<div class="hep-empty">历史批次需要本机授权：识别码 <b>' + esc(state.code || '----') +
                '</b>，请管理员在「数据管理 → 授权管理」授权后自动加载</div>';
            return;
        }
        // 后端分页：state.history 已是「当前页」数据，筛选与分页都由后端完成
        const rows = state.history;
        if (!rows.length) {
            const filtered = !!(state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim());
            const otherDay = state.historyDay !== cnDayKey(0);
            const emptyText = state.loadingHistory
                ? '正在加载历史批次…'
                : (filtered ? '没有符合条件的批次单'
                    : (otherDay ? '该日期暂无历史批次（保留 3 天，可切换到其它日期）'
                        : '暂无历史批次（批次拣货完成 / 已取消后自动归档）'));
            const emptyHead = '历史批次 0 条' +
                (state.loadingHistory ? ' · 正在加载…' : (state.historyAt ? ' · 更新于 ' + formatTime(state.historyAt) : ''));
            box.innerHTML = historyHeadHtml(emptyHead) +
                '<div class="hep-empty">' + emptyText + '</div>';
            return;
        }
        const total = state.historyTotal || rows.length;
        const pages = Math.max(1, state.historyPages || 1);
        const head = '<tr>' +
            '<th></th>' +
            '<th>批次/波次单号</th>' +
            '<th>合流情况</th>' +
            '<th>最后状态</th>' +
            '<th>打包人</th>' +
            '<th>对应滑道</th>' +
            '<th>对应容器</th>' +
            '<th>批次作业时长</th>' +
            '<th>归档时间</th>' +
            '</tr>';
        const body = rows.map(function (it) {
            return '<tr data-no="' + esc(it.batchOrderNo || '') + '" data-status="' + esc(it.status || '') + '">' +
                '<td class="hep-col-dot"><span class="hep-dot" style="background:' + statusColor(it.status) + '"></span></td>' +
                '<td class="hep-col-no">' + batchNoHtml(it) + '</td>' +
                '<td>' + mergeCellHtml(it) + '</td>' +
                '<td>' + esc(statusTextOf(it)) + '</td>' +
                '<td>' + esc(it.packageWorkerName || '--') + '</td>' +
                '<td>' + (it.packageTunnelNo == null || it.packageTunnelNo === '' ? '--' : esc(it.packageTunnelNo)) + '</td>' +
                '<td class="hep-container">' + containerHtml(it) + '</td>' +
                '<td class="hep-opt-time">' + esc(formatOptTime(it.optTime)) + '</td>' +
                '<td class="hep-col-time">' + esc(formatDateTime(it.archivedAt)) + '</td>' +
                '</tr>';
        }).join('');
        box.innerHTML =
            historyHeadHtml('历史批次 ' + total + ' 条' +
                ((state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim()) ? ' · 已筛选' : '') +
                (state.skuSet ? ' · 商品 ' + state.skuCount + ' 个批次' : '') +
                ' · 更新于 ' + formatTime(state.historyAt)) +
            '<table class="hep-table">' +
            '<colgroup>' +
            '<col style="width:28px"><col style="width:320px"><col style="width:96px">' +
            '<col style="width:96px"><col style="width:90px"><col style="width:72px">' +
            '<col><col style="width:96px"><col style="width:124px">' +
            '</colgroup>' +
            '<thead>' + head + '</thead><tbody>' + body + '</tbody></table>' +
            historyPagerHtml(total, pages);
        applyHistoryHighlight();
    }

    // 历史批次分页条
    function historyPagerHtml(total, pages) {
        const sizes = [20, 50, 100];
        const options = sizes.map(function (n) {
            return '<option value="' + n + '"' + (n === state.historyPageSize ? ' selected' : '') + '>' + n + ' 条/页</option>';
        }).join('');
        return '<div class="hep-pager">' +
            '<span class="hep-pager-info">共 ' + total + ' 条 · 第 ' + state.historyPage + ' / ' + pages + ' 页</span>' +
            '<button type="button" class="hep-pager-btn" data-hep-page="prev"' +
                (state.historyPage <= 1 ? ' disabled' : '') + '>上一页</button>' +
            '<button type="button" class="hep-pager-btn" data-hep-page="next"' +
                (state.historyPage >= pages ? ' disabled' : '') + '>下一页</button>' +
            '<select id="hep-history-size" class="hep-pager-select">' + options + '</select>' +
            '</div>';
    }

    // ====== 批次单拣货明细弹窗 ======
    function ensureDetailModal() {
        let modal = document.getElementById('hep-detail-modal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'hep-detail-modal';
        modal.className = 'hep-modal';
        modal.style.display = 'none';
        modal.innerHTML =
            '<div class="hep-modal-mask" data-hep-close="1"></div>' +
            '<div class="hep-modal-panel">' +
                '<div class="hep-modal-head"><span>批次单拣货明细</span>' +
                    '<button type="button" class="hep-modal-close" data-hep-close="1">×</button></div>' +
                '<div class="hep-modal-body" id="hep-detail-body"></div>' +
                '<div class="hep-flow-legend">' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#d99c34"></i>待拣货</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#4e7ef5"></i>拣货中</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#52c41a"></i>拣货完成</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#ff7161"></i>已取消</span>' +
                    '<span class="hep-legend-item"><i class="hep-legend-dot" style="background:#8c8c8c"></i>已挂起</span>' +
                '</div>' +
            '</div>';
        modal.addEventListener('click', function (e) {
            if (e.target && e.target.getAttribute('data-hep-close')) closeDetail();
        });
        document.body.appendChild(modal);
        return modal;
    }

    // ====== 批次明细弹窗内的筛选命中高亮 ======
    const DETAIL_HL = 'hep-detail-hit';

    function detailHighlightTerms() {
        const out = [];
        const pushText = function (v) {
            const s = String(v == null ? '' : v).trim();
            if (s) out.push({ term: s.toLowerCase() });
        };
        pushText(state.picker);
        pushText(state.packer);
        pushText(state.orderNo);
        pushText(state.tunnel);
        pushText(state.skuItem);          // 商品筛选时填的编码 / 名称
        // 拼音姓名：明细里是「杨嘉晨」，输入 yjc 也要亮
        if (String(state.picker || '').trim()) out.push({ pinyin: String(state.picker).trim().toLowerCase() });
        if (String(state.packer || '').trim()) out.push({ pinyin: String(state.packer).trim().toLowerCase() });
        // 容器尾号：X000746 输 746 时按数字段亮
        const c = String(state.container || '').trim().replace(/^[xX]+/, '').replace(/^0+/, '');
        if (c) out.push({ digits: c });
        return out;
    }

    function clearDetailHighlight(root) {
        const scope = root || document;
        if (!scope.querySelectorAll) return;
        Array.prototype.forEach.call(scope.querySelectorAll('mark.hep-detail-mark'), function (m) {
            const parent = m.parentNode;
            if (!parent) return;
            parent.replaceChild(document.createTextNode(m.textContent || ''), m);
            parent.normalize();
        });
        try {
            if (window.CSS && CSS.highlights) CSS.highlights.delete(DETAIL_HL);
        } catch (e) { /* 忽略 */ }
    }

    // 明细弹窗是脚本自己渲染的节点（不归 React 管），直接插 <mark> 最稳妥：
    // ::highlight() 在部分沙箱/注册表环境下不生效，这里不依赖它。
    function applyDetailHighlight(root) {
        if (!root) return;
        clearDetailHighlight(root);
        const targets = detailHighlightTerms();
        if (!targets.length) return;

        // 先收集文本节点，避免边改边遍历
        const nodes = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
        let node;
        while ((node = walker.nextNode())) {
            const text = String(node.nodeValue || '');
            if (text.trim()) nodes.push(node);
        }

        nodes.forEach(function (n) {
            const text = n.nodeValue || '';
            const spans = [];
            const addSpan = function (start, len) { if (len > 0) spans.push([start, start + len]); };
            targets.forEach(function (item) {
                if (item.term) {
                    const low = text.toLowerCase();
                    let from = 0, at;
                    while ((at = low.indexOf(item.term, from)) >= 0) {
                        addSpan(at, item.term.length);
                        from = at + item.term.length;
                    }
                } else if (item.pinyin) {
                    const re = /[\u4e00-\u9fff]+/g;
                    let m;
                    while ((m = re.exec(text))) if (pyMatch(m[0], item.pinyin)) addSpan(m.index, m[0].length);
                } else if (item.digits) {
                    const re = /[0-9]+/g;
                    let m;
                    while ((m = re.exec(text))) {
                        const norm = m[0].replace(/^0+/, '');
                        if (norm && (norm.indexOf(item.digits) >= 0 || item.digits.indexOf(norm) >= 0)) addSpan(m.index, m[0].length);
                    }
                }
            });
            if (!spans.length) return;
            spans.sort(function (a, b) { return a[0] - b[0]; });
            const merged = [];
            spans.forEach(function (sp) {
                const last = merged[merged.length - 1];
                if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
                else merged.push([sp[0], sp[1]]);
            });
            const frag = document.createDocumentFragment();
            let pos = 0;
            merged.forEach(function (sp) {
                if (sp[0] > pos) frag.appendChild(document.createTextNode(text.slice(pos, sp[0])));
                const mark = document.createElement('mark');
                mark.className = 'hep-detail-mark';
                mark.textContent = text.slice(sp[0], sp[1]);
                frag.appendChild(mark);
                pos = sp[1];
            });
            if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
            if (n.parentNode) n.parentNode.replaceChild(frag, n);
        });
    }


    // ====== 原生批次详情（页面自带的抽屉 / 弹窗）高亮 ======
    const NATIVE_DETAIL_HL = 'hep-native-detail-hit';
    let nativeDetailCache = null;
    let nativeDetailCacheAt = 0;
    let nativeDetailWatching = false;

    function nativeDetailRoots(doc) {
        const d = doc || document;
        const win = d.defaultView || window;
        // 命中过的弹窗缓存 3 秒：正文每秒都在刷新，避免每次都全文档找
        if (d === document && nativeDetailCache && nativeDetailCache.isConnected !== false &&
            Date.now() - nativeDetailCacheAt < 3000) {
            try {
                const st0 = win.getComputedStyle(nativeDetailCache);
                if (st0.display !== 'none' && st0.visibility !== 'hidden' &&
                    /(拣货|批次|容器|商品)/.test(String(nativeDetailCache.textContent || ''))) {
                    return [nativeDetailCache];
                }
            } catch (e) { /* 忽略 */ }
        }
        const sels = ['[role="alertdialog"]', '[role="dialog"]', '[aria-modal="true"]',
            '.hippo-dialog', '.hippo-dialog-content', '.hippo-modal', '.hippo-modal-content',
            '.hippo-drawer', '.hippo-drawer-content', '.next-dialog', '.next-overlay-inner',
            '.ant-modal', '.ant-drawer',
            '[class*="dialog"]', '[class*="Dialog"]', '[class*="drawer"]', '[class*="Drawer"]',
            '[class*="modal"]', '[class*="Modal"]'];
        const out = [];
        const consider = function (el) {
            if (!el || out.indexOf(el) >= 0) return;
            if (el.closest && el.closest('#hep-detail-modal')) return;
            let st = null;
            try { st = win.getComputedStyle(el); } catch (e) { st = null; }
            if (st && (st.display === 'none' || st.visibility === 'hidden')) return;
            const text = String(el.textContent || '');
            if (text.length < 8) return;
            if (!/(拣货|批次|容器|商品)/.test(text)) return;
            out.push(el);
        };
        sels.forEach(function (sel) {
            Array.prototype.forEach.call(d.querySelectorAll(sel), consider);
        });
        // 兜底：按标题「批次单拣货明细」找最近一个 fixed/absolute 的大容器（原生弹窗类名可能被混淆）
        if (!out.length) {
            // 先做一次廉价字符串检查：页面上根本没有这个弹窗就不再遍历文本节点
            if (String((d.body || d.documentElement).textContent || '').indexOf('批次单拣货明细') < 0) return out;
            try {
                const walker = d.createTreeWalker(d.body || d.documentElement, NodeFilter.SHOW_TEXT, null);
                let n;
                while ((n = walker.nextNode())) {
                    if (String(n.nodeValue || '').indexOf('批次单拣货明细') < 0) continue;
                    let el = n.parentElement;
                    for (let i = 0; el && i < 12; i++, el = el.parentElement) {
                        const st = win.getComputedStyle(el);
                        const box = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
                        if ((st.position === 'fixed' || st.position === 'absolute') && box && box.width > 200) {
                            consider(el);
                            break;
                        }
                    }
                    if (out.length) break;
                }
            } catch (e) { /* 忽略 */ }
        }
        if (d === document) {
            nativeDetailCache = out.length ? out[0] : null;
            nativeDetailCacheAt = Date.now();
        }
        return out;
    }

    function nativeDetailDocs() {
        const docs = [];
        const add = function (d) { if (d && docs.indexOf(d) < 0) docs.push(d); };
        add(document);
        try {
            let w = window;
            for (let i = 0; i < 2 && w.parent && w.parent !== w; i++) {
                w = w.parent;
                add(w.document);
            }
        } catch (e) { /* 跨域父页面：忽略 */ }
        return docs;
    }

    function clearNativeDetailHighlight() {
        nativeDetailDocs().forEach(function (d) {
            try {
                const css = d.defaultView && d.defaultView.CSS;
                if (css && css.highlights) css.highlights.delete(NATIVE_DETAIL_HL);
            } catch (e) { /* 忽略 */ }
            try {
                Array.prototype.slice.call(d.querySelectorAll('mark.hep-native-detail-mark')).forEach(function (m) {
                    const parent = m.parentNode;
                    if (!parent) return;
                    parent.replaceChild(d.createTextNode(m.textContent || ''), m);
                    parent.normalize();
                });
            } catch (e) { /* 忽略 */ }
        });
    }


    // 原生详情里补「对应拣货容器」：原生弹窗本身不带容器号，从批次数据里取
    function rememberedItemFor(no) {
        if (!no) return null;
        const pools = [state.orders || [], state.history || []];
        for (let p = 0; p < pools.length; p++) {
            const list = pools[p];
            for (let i = 0; i < list.length; i++) {
                const it = list[i];
                if (!it) continue;
                if (String(it.batchOrderNo) === no || String(it.waveOrderNo) === no) return it;
            }
        }
        return null;
    }

    function detailBatchNoOf(root) {
        if (state.nativeDetailNo) return state.nativeDetailNo;
        const m = String(root.textContent || '').match(/\d{15,22}/);
        return m ? m[0] : '';
    }

    function injectNativeContainers(root) {
        if (!root || !root.insertBefore) return;
        if (state.options.container === false) return;
        if (root.querySelector('.hep-native-containers')) return;
        const no = detailBatchNoOf(root);
        const it = rememberedItemFor(no);
        const list = (it && Array.isArray(it.containers) ? it.containers : []).filter(function (c) {
            return c && (c.containerCode || c.partitionName);
        });
        if (!list.length) return;
        const box = document.createElement('div');
        box.className = 'hep-native-containers';
        let html = '<span class="hep-native-containers-k">对应拣货容器</span>';
        list.forEach(function (c) {
            const code = String(c.containerCode || '');
            const part = String(c.partitionName || '').replace(/\*[A-Z]$/, '');
            const extra = [];
            if (part) extra.push(part);
            if (c.pickerName) extra.push('拣货 ' + c.pickerName);
            if (c.pickFinishTimedOut) extra.push('拣货超时');
            const codeHtml = code && state.options.codeBarcode !== false
                ? '<span class="hep-barcode-code" data-hep-bc="' + code + '" title="点击生成条码">' + code + '</span>'
                : (code || '—');
            html += '<span class="hep-native-container">' + codeHtml +
                (extra.length ? '<i class="hep-native-container-extra">' + extra.join(' · ') + '</i>' : '') + '</span>';
        });
        box.innerHTML = html;
        const title = Array.prototype.slice.call(root.querySelectorAll('*')).filter(function (el) {
            return el.children.length === 0 && String(el.textContent || '').indexOf('批次单拣货明细') >= 0;
        })[0];
        if (title && title.parentNode) title.parentNode.insertBefore(box, title.nextSibling);
        else root.insertBefore(box, root.firstChild);
    }

    function ensureDetailStyle(d) {
        try {
            if (!d || d.getElementById('hep-detail-hl-style')) return;
            const st = d.createElement('style');
            st.id = 'hep-detail-hl-style';
            const dark = !!(document.documentElement && document.documentElement.classList.contains('hep-dark'));
            st.textContent = dark
                ? '::highlight(hep-native-detail-hit){background:#8a6200;color:#fff;}'
                : '::highlight(hep-native-detail-hit){background:#ffd666;color:#1f1f1f;}';
            (d.head || d.documentElement).appendChild(st);
        } catch (e) { /* 忽略 */ }
    }

    function applyNativeDetailHighlight() {
        clearNativeDetailHighlight();
        const targets = detailHighlightTerms();
        if (!targets.length) return;
        nativeDetailDocs().forEach(function (d) {
            const win = d.defaultView;
            if (!win) return;
            const useApi = !!(win.CSS && win.CSS.highlights && typeof win.Highlight === 'function');
            ensureDetailStyle(d);
            const roots = nativeDetailRoots(d);
            roots.forEach(function (r) { try { injectNativeContainers(r); } catch (e) { /* 忽略 */ } });
            if (!roots.length) return;
            const ranges = [];
            const push = function (node, start, len) {
                if (len <= 0) return;
                try {
                    const r = d.createRange();
                    r.setStart(node, start);
                    r.setEnd(node, start + len);
                    ranges.push(r);
                } catch (e) { /* 忽略 */ }
            };
            roots.forEach(function (root) {
                const walker = d.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
                let node;
                while ((node = walker.nextNode())) {
                    const text = String(node.nodeValue || '');
                    if (!text.trim()) continue;
                    targets.forEach(function (item) {
                        if (item.term) {
                            const low = text.toLowerCase();
                            let from = 0, at;
                            while ((at = low.indexOf(item.term, from)) >= 0) {
                                push(node, at, item.term.length);
                                from = at + item.term.length;
                            }
                        } else if (item.pinyin) {
                            const re = /[\u4e00-\u9fff]+/g;
                            let m;
                            while ((m = re.exec(text))) if (pyMatch(m[0], item.pinyin)) push(node, m.index, m[0].length);
                        } else if (item.digits) {
                            const re = /[0-9]+/g;
                            let m;
                            while ((m = re.exec(text))) {
                                const norm = m[0].replace(/^0+/, '');
                                if (norm && (norm.indexOf(item.digits) >= 0 || item.digits.indexOf(norm) >= 0)) push(node, m.index, m[0].length);
                            }
                        }
                    });
                }
            });
            if (useApi && ranges.length) {
                try { win.CSS.highlights.set(NATIVE_DETAIL_HL, new win.Highlight(...ranges)); } catch (e) { /* 忽略 */ }
            }
            // 不支持 CSS Highlight API（油猴隔离环境常见）→ 退回 <mark>，弹窗是原生 React 节点，
            // 只插入/移除我们自己的 mark，重渲染后由 MutationObserver 重新补
            if (!useApi && roots.length) {
                roots.forEach(function (root) {
                    const n2 = [];
                    const w2 = d.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
                    let t2;
                    while ((t2 = w2.nextNode())) {
                        const p2 = t2.parentElement;
                        if (p2 && p2.closest && p2.closest('mark.hep-native-detail-mark')) continue;
                        if (String(t2.nodeValue || '').trim()) n2.push(t2);
                    }
                    n2.forEach(function (n3) {
                        const text = n3.nodeValue || '';
                        const spans = [];
                        targets.forEach(function (item) {
                            if (item.term) {
                                const low = text.toLowerCase();
                                let from = 0, at;
                                while ((at = low.indexOf(item.term, from)) >= 0) { spans.push([at, at + item.term.length]); from = at + item.term.length; }
                            } else if (item.pinyin) {
                                const re = /[\u4e00-\u9fff]+/g;
                                let m2;
                                while ((m2 = re.exec(text))) if (pyMatch(m2[0], item.pinyin)) spans.push([m2.index, m2.index + m2[0].length]);
                            } else if (item.digits) {
                                const re = /[0-9]+/g;
                                let m2;
                                while ((m2 = re.exec(text))) {
                                    const norm = m2[0].replace(/^0+/, '');
                                    if (norm && (norm.indexOf(item.digits) >= 0 || item.digits.indexOf(norm) >= 0)) spans.push([m2.index, m2.index + m2[0].length]);
                                }
                            }
                        });
                        if (!spans.length) return;
                        spans.sort(function (a, b) { return a[0] - b[0]; });
                        const merged = [];
                        spans.forEach(function (sp) {
                            const last = merged[merged.length - 1];
                            if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
                            else merged.push([sp[0], sp[1]]);
                        });
                        const frag = d.createDocumentFragment();
                        let pos = 0;
                        merged.forEach(function (sp) {
                            if (sp[0] > pos) frag.appendChild(d.createTextNode(text.slice(pos, sp[0])));
                            const mark = d.createElement('mark');
                            mark.className = 'hep-native-detail-mark';
                            mark.textContent = text.slice(sp[0], sp[1]);
                            frag.appendChild(mark);
                            pos = sp[1];
                        });
                        if (pos < text.length) frag.appendChild(d.createTextNode(text.slice(pos)));
                        if (n3.parentNode) n3.parentNode.replaceChild(frag, n3);
                    });
                });
            }
        });
    }

    function ensureNativeDetailWatch() {
        if (nativeDetailWatching || !document.body || !window.MutationObserver) return;
        nativeDetailWatching = true;
        let t = null;
        const kick = function () {
            if (t) return;
            t = setTimeout(function () { t = null; try { applyNativeDetailHighlight(); } catch (e) { /* 忽略 */ } }, 220);
        };
        try {
            new MutationObserver(kick).observe(document.body, { childList: true, subtree: true });
        } catch (e) { /* 忽略 */ }
        document.addEventListener('click', function (e) {
            try {
                const tr = e.target && e.target.closest ? e.target.closest('tr') : null;
                if (tr) {
                    const first = tr.querySelector('td');
                    const m = String((first && first.textContent) || '').match(/\d{15,22}/);
                    if (m) state.nativeDetailNo = m[0];
                }
            } catch (err) { /* 忽略 */ }
            [350, 900, 1600].forEach(function (ms) {
                setTimeout(function () { try { applyNativeDetailHighlight(); } catch (e) { /* 忽略 */ } }, ms);
            });
        }, true);
    }

    let detailHighlightTimer = null;
    function scheduleDetailHighlight() {
        ensureNativeDetailWatch();
        if (detailHighlightTimer) return;
        detailHighlightTimer = setTimeout(function () {
            detailHighlightTimer = null;
            try {
                const modal = document.getElementById('hep-detail-modal');
                if (modal && modal.style.display !== 'none') {
                    const body = document.getElementById('hep-detail-body');
                    if (body && body.innerHTML) applyDetailHighlight(body);
                }
            } catch (e) { /* 忽略 */ }
            try { applyNativeDetailHighlight(); } catch (e) { /* 忽略 */ }
        }, 150);
    }

    // 明细渲染统一出口：写完内容后套一次高亮
    function setDetailHtml(body, entry) {
        if (!body) return;
        body.innerHTML = renderDetail(entry);
        applyDetailHighlight(body);
    }

    function openDetail(no, batchStatus) {
        if (!no) return;
        state.detailNo = no;
        state.detailStatus = batchStatus || '';
        // 明细接口不返回容器信息，从实时列表 / 历史列表里取对应条目
        state.detailItem = (state.orders || []).filter(function (x) { return String(x && x.batchOrderNo) === no; })[0] ||
            (state.history || []).filter(function (x) { return String(x && x.batchOrderNo) === no; })[0] || null;
        ensureDetailModal().style.display = '';
        document.body.style.overflow = 'hidden';
        const body = document.getElementById('hep-detail-body');
        body.innerHTML = '<div class="hep-detail-loading">加载明细…</div>';

        const hit = state.details[no];
        if (hit && !hit.error && Date.now() - hit.at < 30000) {
            setDetailHtml(body, hit);
            return;
        }
        apiRequest('GET', '/batch/orders/' + encodeURIComponent(no))
            .then(function (d) {
                if (!d || !d.success) throw new Error((d && d.message) || '加载明细失败');
                state.details[no] = { at: Date.now(), data: d.data };
            })
            .catch(function (err) {
                state.details[no] = { at: Date.now(), error: err.message || '加载明细失败' };
            })
            .then(function () {
                if (state.detailNo === no) {
                    setDetailHtml(body, state.details[no]);
                }
            });
    }

    function closeDetail() {
        state.detailNo = '';
        state.detailItem = null;
        clearDetailHighlight();
        const modal = document.getElementById('hep-detail-modal');
        if (modal) modal.style.display = 'none';
        document.body.style.overflow = '';
    }

    function renderDetail(entry) {
        if (!entry) return '<div class="hep-detail-loading">加载明细…</div>';
        if (entry.error) return '<div class="hep-detail-loading">' + esc(entry.error) + '</div>';
        const d = entry.data || {};
        const pickOrders = d.pickOrders || [];
        if (!pickOrders.length) return '<div class="hep-detail-loading">该批次没有拣货单明细</div>';

        const batchStatus = state.detailStatus || d.status || '';
        const batchTag = d.partCancel ? '部分取消' : (d.tags || '');
        // 对应拣货容器（来自批次条目：容器号 / 分区 / 拣货员 / 虚拟容器等标记）
        const item = state.detailItem || {};
        const containers = state.options.container === false ? []
            : (Array.isArray(item.containers) ? item.containers : []).filter(function (c) {
                return c && (c.containerCode || c.partitionName);
            });
        const cByGroup = {};
        containers.forEach(function (c) { if (c.pickTaskGroupNo) cByGroup[c.pickTaskGroupNo] = c; });
        const gap = 16;
        const n = pickOrders.length;
        const inset = n > 1 ? 'calc((100% - ' + (gap * (n - 1)) + 'px) / ' + n + ' / 2)' : '50%';

        let html = '<div class="hep-flow-scroll"><div class="hep-flow">' +
            '<div class="hep-flow-top">' +
                '<div class="hep-flow-card">' +
                    '<div class="hep-flow-card-line"><span class="hep-dot" style="background:' + statusColor(batchStatus) + '"></span>批次单：' +
                        '<span class="hep-detail-no">' + esc(d.batchOrderNo || '-') + '</span></div>' +
                    '<div class="hep-flow-card-dur">' + esc(formatOptTime(d.optTime)) + '</div>' +
                    (batchTag ? '<div class="hep-flow-tag">' + esc(batchTag) + '</div>' : '') +
                '</div>' +
            '</div>' +
            '<div class="hep-flow-fork">' +
                '<span class="hep-fork-stem"></span>' +
                (n > 1 ? '<span class="hep-fork-bar" style="left:' + inset + ';right:' + inset + '"></span>' : '') +
            '</div>' +
            '<div class="hep-flow-cols" style="gap:' + gap + 'px">';

        pickOrders.forEach(function (po) {
            const group = groupTag(po.taskGroupNo);
            const poContainer = cByGroup[po.taskGroupNo] || null;
            html += '<div class="hep-flow-col">' +
                '<div class="hep-flow-col-head">' +
                    '<div class="hep-flow-col-status">' +
                        esc(po.statusText || STATUS_TEXT[po.status] || po.status || '--') + '</div>' +
                    '<div class="hep-flow-col-picker">' + esc(po.pickerName || '--') + '</div>' +
                    (poContainer ? '<div class="hep-flow-col-container">' +
                        (poContainer.containerCode && state.options.codeBarcode !== false
                            ? hepCodeSpan(poContainer.containerCode)
                            : esc(poContainer.containerCode || poContainer.partitionName || '-')) + '</div>' : '') +
                    '<div class="hep-flow-col-dur">' + esc(formatOptTime(po.pickDuration)) +
                        '&nbsp;&nbsp;' + (po.finish == null ? '-' : po.finish) + ' / ' + (po.total == null ? '-' : po.total) + '</div>' +
                '</div>' +
                '<div class="hep-flow-card">' +
                    '<div class="hep-flow-card-line"><span class="hep-dot" style="background:' + statusColor(po.status) + '"></span>拣货单：' +
                        '<span class="hep-detail-no">' + esc(po.pickOrderNo || '-') + '</span></div>' +
                    '<div class="hep-flow-card-sub">' + esc(po.areaName || po.areaCode || '-') +
                        esc(po.tags || '') + '</div>' +
                    (group ? '<div class="hep-tag">' + esc(group) + '</div>' : '') +
                '</div>' +
                '<div class="hep-flow-link"></div>' +
                '<div class="hep-flow-skus">';
            (po.skus || []).forEach(function (s) {
                html += '<div class="hep-flow-sku">' +
                    '<div class="hep-flow-sku-line">' +
                        '<span class="hep-dot" style="background:' + statusColor(s.status) + '"></span>' +
                        '<span class="hep-sku-code">' + esc(s.code || '-') + '</span>' +
                        '<span class="hep-flow-sku-meta">' + esc(s.location || '-') + '</span>' +
                        '<span class="hep-flow-sku-meta">' + (s.need == null ? '-' : s.need) + esc(s.unit || '') + '</span>' +
                    '</div>' +
                    '<div class="hep-flow-sku-name">' + esc(s.name || '-') + '</div>' +
                    '</div>';
            });
            html += '</div></div>';
        });
        return html + '</div></div></div>';
    }

    // ====== 容器号：点击生成 CODE-128 条码 ======
    // 容器号形如 X000746（字母前缀 + 4~12 位数字）；只在本插件不拥有的表格区域里包装
    const HEP_CODE_RE = /([A-Za-z]{1,3}\d{4,12})/g;
    const HEP_CODE_TEST = /[A-Za-z]{1,3}\d{4,12}/;

    function hepCodeSpan(code) {
        return '<span class="hep-barcode-code" data-hep-bc="' + esc(code) + '" title="点击生成条码">' + esc(code) + '</span>';
    }

    // 把纯文本里的容器号换成可点元素（递归到文本节点，不改动其它结构）
    function wrapBarcodeTextNodes(node) {
        if (!node || !node.childNodes) return;
        Array.prototype.slice.call(node.childNodes).forEach(function (n) {
            if (n.nodeType === 3) {
                const t = n.nodeValue || '';
                if (!HEP_CODE_TEST.test(t)) return;
                const frag = document.createDocumentFragment();
                t.split(HEP_CODE_RE).forEach(function (part, i) {
                    if (!part) return;
                    if (i % 2 === 1) {
                        const sp = document.createElement('span');
                        sp.className = 'hep-barcode-code';
                        sp.setAttribute('data-hep-bc', part);
                        sp.setAttribute('title', '点击生成条码');
                        sp.textContent = part;
                        frag.appendChild(sp);
                    } else {
                        frag.appendChild(document.createTextNode(part));
                    }
                });
                if (n.parentNode) n.parentNode.replaceChild(frag, n);
                return;
            }
            if (n.nodeType !== 1) return;
            if (n.classList && (n.classList.contains('hep-barcode-code') || n.classList.contains('hep-detail-modal'))) return;
            if (n.closest && (n.closest('.hep-fields') || n.closest('.hep-hist-head') ||
                n.closest('#hep-detail-modal') || n.closest('#hep-cfg') || n.closest('.hep-item-suggest'))) return;
            if (n.children && n.children.length > 4) return;   // 结构太复杂就别动
            wrapBarcodeTextNodes(n);
        });
    }

    // 关闭开关：把已经包过的容器号还原成纯文本（保留可点前的外观）
    function unwrapBarcodeCodes(root) {
        if (!root) return;
        const list = root.querySelectorAll('.hep-barcode-code');
        for (let i = 0; i < list.length; i++) {
            const el = list[i];
            if (el.parentNode) el.parentNode.replaceChild(document.createTextNode(el.textContent || ''), el);
        }
    }

    // 校正已包装节点的 data-hep-bc：文字被页面改过时以文字为准（属性只做兜底）
    function syncBarcodeSpans(scope) {
        if (!scope || !scope.querySelectorAll) return;
        const list = scope.querySelectorAll('.hep-barcode-code');
        for (let i = 0; i < list.length; i++) {
            const el = list[i];
            const shown = String(el.textContent || '').trim();
            const m = shown.match(/^[A-Za-z]{1,3}\d{4,12}$/);
            if (m) {
                if (el.getAttribute('data-hep-bc') !== m[0]) el.setAttribute('data-hep-bc', m[0]);
            } else {
                // 文字已经不是单个容器号了（被页面改成别的文案）：还原成纯文本，等下一轮重新包装
                if (el.parentNode) el.parentNode.replaceChild(document.createTextNode(el.textContent || ''), el);
            }
        }
    }

    // 只处理「容器」相关单元格，避免把其它数字（批次号/时间）也变成可点
    function wrapContainerCells(root) {
        if (!root || !HEP_CODE_TEST) return;
        if (state.options.codeBarcode === false) { unwrapBarcodeCodes(root); return; }
        const rows = root.querySelectorAll('tr');
        for (let i = 0; i < rows.length && i < 400; i++) {
            const tr = rows[i];
            if (!tr) continue;
            const tds = tr.children;
            for (let j = 0; j < tds.length; j++) {
                const td = tds[j];
                if (!td || td.tagName !== 'TD') continue;
                const txt = td.textContent || '';
                if (!HEP_CODE_TEST.test(txt)) continue;
                if (txt.length > 240) continue;
                wrapBarcodeTextNodes(td);
                syncBarcodeSpans(td);
            }
        }
    }

    // 点击容器号：生成条码，不触发行点击（不开明细）
    let barcodeClickBound = false;
    function bindBarcodeClick() {
        if (barcodeClickBound) return;
        barcodeClickBound = true;
        document.addEventListener('click', function (e) {
            const el = e.target && e.target.closest ? e.target.closest('.hep-barcode-code') : null;
            if (!el) return;
            if (state.options.codeBarcode === false) return;   // 设置里关掉「容器号条码」
            e.preventDefault();
            e.stopPropagation();
            // 以「看到的文字」为准：React 局部重渲染可能只换文字、data-hep-bc 还是旧的，
            // 只看属性就会出现「点 A 出 B」（有概率发生）
            const shown = String(el.textContent || '').trim();
            const m = shown.match(/[A-Za-z]{1,3}\d{4,12}/);
            const code = (m ? m[0] : (shown || el.getAttribute('data-hep-bc') || '')).trim();
            showHepBarcode(code);
        }, true);
    }

    // 生成条码：优先让条码脚本的悬浮条码来显示；没有条码脚本时用页面自带 JsBarcode 兜底
    function showHepBarcode(code) {
        const v = String(code == null ? '' : code).trim();
        if (!v) return;
        const bridge = window.__TM_SHOW_BARCODE__;
        if (typeof bridge === 'function') {
            try { if (bridge(v) !== false) return; } catch (e) { /* 落到兜底 */ }
        }
        openHepBarcodeModal(v);
    }

    let hepBcModal = null;
    function openHepBarcodeModal(code) {
        if (!hepBcModal) {
            hepBcModal = document.createElement('div');
            hepBcModal.className = 'hep-bc-mask';
            hepBcModal.innerHTML =
                '<div class="hep-bc-box">' +
                    '<div class="hep-bc-head"><span>容器号条码</span>' +
                        '<button type="button" class="hep-bc-close" title="关闭">×</button></div>' +
                    '<div class="hep-bc-body"><div class="hep-bc-svg-wrap"><svg class="hep-bc-svg"></svg></div>' +
                        '<div class="hep-bc-value"></div></div>' +
                '</div>';
            document.body.appendChild(hepBcModal);
            hepBcModal.addEventListener('click', function (e) {
                if (e.target === hepBcModal || (e.target.closest && e.target.closest('.hep-bc-close'))) {
                    hepBcModal.style.display = 'none';
                }
            });
        }
        const wrap = hepBcModal.querySelector('.hep-bc-svg-wrap');
        hepBcModal.querySelector('.hep-bc-value').textContent = code;
        // 上一次可能退化成文字兜底：这里重新建 svg
        if (!wrap.querySelector('.hep-bc-svg')) {
            wrap.innerHTML = '<svg class="hep-bc-svg"></svg>';
        }
        const svg = wrap.querySelector('.hep-bc-svg');
        svg.innerHTML = '';
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        let drawn = false;
        if (typeof window.JsBarcode === 'function') {
            try {
                window.JsBarcode(svg, code, { format: 'CODE128', displayValue: false, margin: 12, height: 72, lineColor: '#000' });
                drawn = true;
            } catch (e) { drawn = false; }
        }
        if (!drawn) wrap.innerHTML = '<div class="hep-bc-fallback">' + esc(code) + '</div>';
        hepBcModal.style.display = 'flex';
    }

    // ====== 双击商品编码：只选中编码本身 ======    // ====== 双击商品编码：只选中编码本身 ======
    // 编码 / 库位 / 数量是相邻的行内 span（只有 CSS 间距、没有空白字符），
    // 原生双击会把三段并成一串一起选中；这里接管选择范围。
    let skuDblBound = false;
    function bindSkuCodeSelect() {
        if (skuDblBound) return;
        skuDblBound = true;
        function selectCodeOnly(target) {
            const el = target && target.closest ? target.closest('.hep-sku-code') : null;
            if (!el) return false;
            try {
                const range = document.createRange();
                range.selectNodeContents(el);
                const sel = window.getSelection();
                if (!sel) return false;
                sel.removeAllRanges();
                sel.addRange(range);
            } catch (e) { /* 忽略 */ }
            return true;
        }
        // 双击的第 2 次按下就接管，阻止浏览器原生「整串选中」
        document.addEventListener('mousedown', function (e) {
            if (e.detail < 2) return;
            if (selectCodeOnly(e.target)) e.preventDefault();
        }, true);
        // 兜底：某些浏览器/输入设备只触发 dblclick
        document.addEventListener('dblclick', function (e) {
            if (selectCodeOnly(e.target)) e.preventDefault();
        }, true);
    }

    // ====== 同步（React 每次重渲染后重新挂载我们的节点） ======
    function applyModeState(root) {
        if (!state.options.history && state.historyMode) setHistoryMode(false);
        const wrapper = nativeWrapper(root);
        if (wrapper) wrapper.style.display = state.historyMode ? 'none' : '';
        const box = ensureHistoryBox(root);
        if (!box) return;
        box.style.display = state.historyMode ? '' : 'none';
        if (state.historyMode && !box.firstChild) renderHistory();
        applyTabSelection(root);
    }

    // 拣货统计条：关闭时把气泡和转圈元素一起摘掉，再交回原生分页
    function syncStatBar(root) {
        if (!state.options.stats) {
            ['hep-stat-bar', 'hep-stat-spin'].forEach(function (id) {
                const el = document.getElementById(id);
                if (el && el.parentNode) el.parentNode.removeChild(el);
            });
            return;
        }
        renderStatBar(root);
    }

    // body 观察器引用：sync 期间先断开，避免「我们写入 → 观察器 → 再 sync」的 250ms 自激循环
    let bodyObserver = null;

    function sync() {
        if (!hasBatchTable()) return;
        const root = cardRoot();
        if (!root) return;
        if (bodyObserver) bodyObserver.disconnect();
        try {
            applyTheme(root);
            ensureSettingsButton();
            injectFilters(root);
            injectTab(root);
            syncStatBar(root);
            applyModeState(root);
            applyNativeFilter(root);
            unifyFieldGaps(root);
            // 同一批批次数据只预热一次明细（否则每轮 sync 都会打一遍明细接口）
            if (state.ordersAt !== state.lastWarmOrdersAt) {
                state.lastWarmOrdersAt = state.ordersAt;
                warmPickDetails();
            }
            syncClearBtn(root);
            applyTimeCells(root);
            bindBarcodeClick();
            wrapContainerCells(root);
        } finally {
            if (bodyObserver) bodyObserver.observe(document.body, { childList: true, subtree: true });
        }
    }

    function scheduleSync(muts) {
        // 只关心「结构性」变化：节点增删。文本/属性变化（我们每秒刷新时间列、
        // 页面刷新数字）不触发整轮 sync，避免每 250ms 全量重排一次
        if (muts && typeof muts.length === 'number') {
            let relevant = false;
            for (let i = 0; i < muts.length && !relevant; i++) {
                const m = muts[i];
                if (m.type !== 'childList') continue;
                const list = (m.addedNodes && m.addedNodes.length) ? m.addedNodes : m.removedNodes;
                if (!list || !list.length) continue;
                for (let k = 0; k < list.length; k++) {
                    const n = list[k];
                    if (!n || n.nodeType !== 1) continue;
                    if (n.closest && (n.closest('#hep-history') || n.closest('.hep-fields') ||
                        n.closest('.hep-hist-head') || n.closest('.hep-item-suggest'))) continue;
                    relevant = true;
                    break;
                }
            }
            if (!relevant) return;
        }
        if (state.syncTimer) clearTimeout(state.syncTimer);
        state.syncTimer = setTimeout(sync, 250);
    }

    // ====== 样式 ======
    function injectCss(targetDoc) {
        const doc = targetDoc || document;
        if (doc.getElementById('hep-css')) return;
        const style = doc.createElement('style');
        style.id = 'hep-css';
        style.textContent = [
            '.hep-fields{display:inline-flex;align-items:center;gap:8px;height:32px;margin:0 8px;vertical-align:middle;}',
            // 容器框沿用普通筛选框样式，只在框内最左侧固定显示 X（不占独立控件、不可编辑）
            '::highlight(hep-filter-hit){background:#ffe58f;color:#1f1f1f;}',
            '::highlight(hep-native-detail-hit){background:#ffd666;color:#1f1f1f;}',
            '.hep-native-detail-mark{background:#ffd666;color:#1f1f1f;border-radius:2px;padding:0 1px;}',
            '.hep-history-mark{background:#ffe58f;color:#1f1f1f;border-radius:2px;padding:0 1px;}',
            '.hep-native-containers{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;margin:8px 0;padding:6px 8px;border:1px dashed #d9d9d9;border-radius:6px;font-size:12px;color:#3f4652;line-height:1.6;}',
            '.hep-native-containers-k{color:#8c93a1;font-size:11px;}',
            '.hep-native-container{display:inline-flex;align-items:baseline;gap:4px;}',
            '.hep-native-container-extra{font-style:normal;color:#8c93a1;font-size:11px;}',
            '.hep-dark .hep-native-containers{border-color:#3a3a3a;color:#d9d9d9;}',
            '.hep-dark .hep-native-containers-k{color:#8c8c8c;}',
            // 容器号：颜色/字号完全继承原单元格，只加可点手感
    '.hep-barcode-code{color:inherit;font:inherit;cursor:pointer;}',
    '.hep-barcode-code:hover{text-decoration:underline;text-decoration-style:dotted;text-underline-offset:2px;background:rgba(127,127,127,.12);border-radius:2px;}',
    '.hep-bc-mask{position:fixed;inset:0;z-index:2147483600;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.45);}',
    '.hep-bc-box{width:min(460px,calc(100vw - 32px));background:#fff;border-radius:10px;box-shadow:0 18px 40px rgba(0,0,0,.28);overflow:hidden;}',
    '.hep-bc-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #f0f0f0;font-size:13px;color:#8c8c8c;}',
    '.hep-bc-close{border:0;background:transparent;font-size:18px;line-height:1;color:#8c8c8c;cursor:pointer;}',
    '.hep-bc-close:hover{color:#262c36;}',
    '.hep-bc-body{padding:16px;text-align:center;}',
    '.hep-bc-svg-wrap{padding:2px 0;}',
    '.hep-bc-svg{width:100%;height:auto;max-height:140px;display:block;margin:0 auto;}',
    '.hep-bc-value{margin-top:10px;font-size:18px;font-weight:600;letter-spacing:1px;color:#1f2329;}',
    '.hep-bc-fallback{padding:20px 0;color:#8c8c8c;font-size:13px;}',
    '.hep-dark .hep-bc-box{background:#1f1f1f;}',
    '.hep-dark .hep-bc-head{border-bottom-color:#303030;color:#a6a6a6;}',
    '.hep-dark .hep-bc-value{color:#f0f0f0;}',
    '.hep-detail-containers{margin-top:4px;display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;}',
            '.hep-detail-k{font-size:11px;color:#8c93a1;flex:0 0 auto;}',
            '.hep-detail-container{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:#3f4652;' +
                'background:#f2f5fa;border:1px solid #e3e8f0;border-radius:4px;padding:1px 6px;' +
                'font-variant-numeric:tabular-nums;}',
            '.hep-detail-flag{font-style:normal;font-size:10px;color:#8c93a1;}',
            '.hep-flow-col-container{font-size:11px;color:#8c93a1;line-height:1.5;margin:-2px 0 2px;' +
                'font-variant-numeric:tabular-nums;}',
            '.hep-dark .hep-detail-k{color:#8c8c8c;}',
            '.hep-dark .hep-detail-container{background:#262626;border-color:#3a3a3a;color:#d9d9d9;}',
            '.hep-dark .hep-detail-flag{color:#8c8c8c;}',
            '.hep-dark .hep-flow-col-container{color:#8c8c8c;}',
            '.hep-detail-mark{background:#ffd666;color:#1f1f1f;border-radius:3px;padding:0 1px;' +
                'font-weight:600;-webkit-box-decoration-break:clone;box-decoration-break:clone;}',
            '.hep-dark .hep-detail-mark{background:#8a6d00;color:#fff;}',
            '.hep-dark ::highlight(hep-filter-hit){background:#7a5c00;color:#fff;}',
            '.hep-dark ::highlight(hep-native-detail-hit){background:#8a6200;color:#fff;}',
            '.hep-dark .hep-native-detail-mark{background:#8a6200;color:#fff;}',
            '.hep-dark .hep-history-mark{background:#7a5c00;color:#fff;}',
            '.hep-hit-cell{background:#fffbe6 !important;}',
            '.hep-dark .hep-hit-cell{background:#3a2f00 !important;}',
            '.hep-container-wrap{position:relative;display:inline-block;}',
            '.hep-container-wrap::before{content:"X";position:absolute;left:9px;top:50%;transform:translateY(-50%);' +
                'font-size:13px;line-height:1;color:#8c93a1;pointer-events:none;}' +
            // 用 !important 压住宿主页输入框样式（antd 常带内边距），否则文字会顶到 X 上
            '.hep-container-wrap .hep-input{padding-left:26px !important;text-indent:0 !important;}',
            '.hep-container-wrap .hep-input::placeholder{padding-left:0;}',
            '.hep-dark .hep-container-wrap::before{color:#8c8c8c;}',
            '.hep-item-wrap{position:relative;display:inline-flex;align-items:center;gap:4px;}',
            '.hep-item-suggest{position:absolute;top:calc(100% + 4px);left:0;z-index:100;min-width:300px;max-height:260px;overflow:auto;background:#fff;border:1px solid #e5e8ef;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,.14);padding:4px 0;}',
            '.hep-item-suggest-row{display:flex;align-items:baseline;gap:8px;padding:6px 10px;cursor:pointer;font-size:12.5px;white-space:nowrap;}',
            '.hep-item-suggest-row:hover{background:#f2f7ff;}',
            '.hep-item-suggest-code{color:#262c36;font-weight:600;}',
            '.hep-item-suggest-name{color:#3d4450;}',
            '.hep-item-suggest-spec{margin-left:auto;color:#8c93a1;}',
            '.hep-item-suggest-empty{padding:8px 10px;color:#6b7280;font-size:12.5px;}',
            '.hep-dark .hep-item-suggest{background:#1f1f1f;border-color:#3a3a3a;}',
            '.hep-dark .hep-item-suggest-row:hover{background:#262e3d;}',
            '.hep-dark .hep-item-suggest-code{color:#f0f0f0;}',
            '.hep-dark .hep-item-suggest-name{color:#d9d9d9;}',
            // 「查」按钮与「清空筛选」统一样式：共用 .hep-clear-btn，这里只补最小宽度与禁用态
            // 拣货员/打包人/单号/滑道/容器尾号：输入的内容 100% 纯白（占位符颜色不变）
            '#hep-picker, #hep-packer, #hep-order-no, #hep-tunnel, #hep-container{color:#fff !important;-webkit-text-fill-color:#fff !important;caret-color:#fff;}',
            // 商品输入框：输入后的内容 100% 纯白
            '#hep-item{color:#fff !important;-webkit-text-fill-color:#fff !important;caret-color:#fff;}',
            // 输入前（占位符）统一 #C9CED8
            '#hep-picker::placeholder, #hep-packer::placeholder, #hep-order-no::placeholder, #hep-tunnel::placeholder, #hep-container::placeholder, #hep-item::placeholder, ' +
                '#hep-picker::-webkit-input-placeholder, #hep-item::-webkit-input-placeholder{color:#C9CED8 !important;opacity:1 !important;-webkit-text-fill-color:#C9CED8 !important;}',
            'html #hep-picker::placeholder, html #hep-packer::placeholder, html #hep-order-no::placeholder, html #hep-tunnel::placeholder, html #hep-container::placeholder, html #hep-item::placeholder, ' +
                'html #hep-item::-webkit-input-placeholder{color:#C9CED8 !important;opacity:1 !important;-webkit-text-fill-color:#C9CED8 !important;}',
            '.hep-item-btn{min-width:48px;padding:0 10px;white-space:nowrap;}',
            // 字号单独提权：.hep-clear-btn 的 14px 规则在后面，同权重会盖掉 .hep-item-btn
            '.hep-clear-btn.hep-item-btn{font-size:13px;}',
            '.hep-item-btn:disabled{opacity:.6;cursor:default;}',
            '.hep-input{width:96px;height:32px;padding:0 8px;font-size:14px;color:#9AA3B3;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;line-height:30px;}',
            '.hep-input::placeholder{color:#9AA3B3;}',
            '.hep-input:hover, .hep-input:focus{border-color:#42A2FD !important;' +
                'box-shadow:0 0 0 2px rgba(66,162,253,.22) !important;}',
            '.hep-clear-btn{height:32px;padding:0 12px;font-size:14px;color:#6C7787;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;cursor:pointer;line-height:30px;white-space:nowrap;}',
            '.hep-clear-btn:not(.on):hover{border-color:#42A2FD !important;}',
            // 深色（按钮自己带 hep-dark 时也生效）；放在 .on 之前，有筛选时仍是红色
            // 深色只改背景与边框；文字颜色保持原样（沿用原生按钮复制的颜色，不额外染色）
            '.hep-clear-btn.hep-dark{background:#1f1f1f !important;border-color:#434343 !important;color:#EBF3FF !important;}',
            '.hep-clear-btn.hep-dark:not(.on):hover{border-color:#3c6fd6 !important;color:#EBF3FF !important;}',
            '.hep-clear-btn.on{background:#ff4d4f !important;border-color:#ff4d4f !important;color:#fff !important;}',
            '.hep-clear-btn.on:hover{background:#e23c3e !important;border-color:#e23c3e !important;}',
            '#hep-history-tab{cursor:pointer;}',
            '#hep-history-tab .hippo-radio-label{cursor:pointer;color:rgb(123,131,148) !important;}',
            '#hep-history-tab.checked .hippo-radio-label{color:rgb(78,126,245) !important;}',
            '#hep-history-tab:hover .hippo-radio-label{color:rgb(78,126,245) !important;}',
            '.hep-stat-bar{display:inline-flex;align-items:center;gap:5px;height:24px;margin-left:6px;font-size:11.5px;line-height:1;color:rgb(123,131,148);white-space:nowrap;vertical-align:middle;}',
            '.hep-stat-seg{display:inline-flex;align-items:center;gap:6px;height:100%;padding:0 7px;border-radius:999px;background:#f5f7fa;border:1px solid #eaedf2;box-sizing:border-box;}',
            '.hep-stat-area{font-weight:600;color:#6b7280;}',
            // 效率段：外观完全复用拣货统计条的 .hep-stat-seg 胶囊，只补交互与数据时间小字
            '.hep-stat-eff{cursor:pointer;transition:opacity .15s;}',
            '.hep-stat-eff.hep-eff-loading{opacity:.55;}',
            '.hep-stat-eff:hover .hep-stat-item b{text-decoration:underline;text-underline-offset:2px;}',
            '.hep-stat-eff .hep-eff-meta{font-size:10px;letter-spacing:0;color:#a0a6b2;}',
            '.hep-stat-eff.hep-eff-fetching{opacity:.7;}',
            '.hep-eff-delta{margin-left:2px;font-size:9.5px;line-height:1;}',
            '.hep-eff-delta.up{color:#52c41a;}',
            '.hep-eff-delta.down{color:#ff4d4f;}',
            '.hep-dark .hep-eff-delta.up{color:#49aa19;}',
            '.hep-dark .hep-eff-delta.down{color:#ff7875;}',
            '.hep-stat-eff.hep-eff-error .hep-stat-area::after{content:"取数失败";margin-left:4px;font-size:10px;color:#ff4d4f;}',
            '.hep-dark .hep-stat-eff.hep-eff-error .hep-stat-area::after{color:#ff7875;}',
            '.hep-stat-eff.hep-eff-fetching .hep-stat-area::after{content:"取数中";margin-left:4px;font-size:10px;color:#fa8c16;}',
            '.hep-stat-eff.hep-eff-dim .hep-stat-item b{color:#8c93a1;}',
            '.hep-dark .hep-stat-eff .hep-eff-meta{color:#6f7783;}',
            '.hep-dark .hep-stat-eff.hep-eff-dim .hep-stat-item b{color:#8c93a1;}',
            '.hep-stat-item{display:inline-flex;align-items:center;gap:3px;color:#8c93a1;}',
        '.hep-stat-bar.has-alert{gap:4px;}',
        '.hep-stat-bar.has-alert .hep-stat-seg{gap:4px;padding:0 6px;}',
        '.hep-stat-task{cursor:pointer;}',
        '.hep-stat-task.hep-stat-task-loading{opacity:.55;}',
        '.hep-stat-task .hep-stat-item b{color:#42A2FD;}',
        '.hep-stat-task .hep-stat-item.hep-task-ot, .hep-stat-task .hep-stat-item.hep-task-ot b{color:#ff4d4f;font-weight:700;}',
        '.hep-stat-task .hep-stat-item.hep-task-zero, .hep-stat-task .hep-stat-item.hep-task-zero b{color:#c9ced8;}',
        '.hep-stat-task.hep-stat-task-dim .hep-stat-item b{color:#8c93a1;}',
        '.hep-dark .hep-stat-task .hep-stat-item b{color:#69b1ff;}',
        '.hep-dark .hep-stat-task .hep-stat-item.hep-task-ot, .hep-dark .hep-stat-task .hep-stat-item.hep-task-ot b{color:#ff7875;font-weight:700;}',
        '.hep-dark .hep-stat-task .hep-stat-item.hep-task-zero, .hep-dark .hep-stat-task .hep-stat-item.hep-task-zero b{color:#fff;}',
            '.hep-stat-item b{font-weight:600;color:#3f4652;font-variant-numeric:tabular-nums;}',
            // 待拣货告警：橙 / 红 / 红色闪烁
            '.hep-stat-item b.hep-warn{color:#fa8c16;}',
            '.hep-stat-item b.hep-danger{color:#ff4d4f;}',
            '.hep-stat-item.hep-unpush{color:#ff4d4f;font-weight:600;}',
            '.hep-stat-item.hep-unpush b{color:#ff4d4f;font-weight:700;}',
            '.hep-stat-item b.hep-blink{color:#ff4d4f !important;animation:hep-blink 1s ease-in-out infinite;}',
            '@keyframes hep-blink{0%,100%{opacity:1}50%{opacity:.3}}',
            '.hep-stat-sep{width:1px;height:12px;background:#e5e8ee;}',
            // 拣货超时告警气泡：默认淡红底 → 激活（筛选打开）变实心红
            '.hep-stat-alert{display:inline-flex;align-items:center;gap:2px;height:22px;padding:0 6px;border-radius:999px;background:#fff1f0;border:1px solid #ffa39e;color:#cf1322;font-size:11px;line-height:1;white-space:nowrap;cursor:pointer;user-select:none;box-sizing:border-box;}',
            '.hep-stat-alert b{font-weight:600;font-variant-numeric:tabular-nums;}',
            '.hep-stat-alert:hover{border-color:#ff4d4f;}',
            '.hep-stat-alert{cursor:pointer;-webkit-tap-highlight-color:transparent;transition:transform .12s ease,box-shadow .2s ease;}',
            '.hep-stat-alert:active{transform:scale(.93);}',
            '.hep-stat-alert.hep-alert-flash{animation:hepAlertFlash .44s ease-out;}',
            '@keyframes hepAlertFlash{0%{box-shadow:0 0 0 0 rgba(255,77,79,.55);}100%{box-shadow:0 0 0 12px rgba(255,77,79,0);}}',
            '.hep-stat-alert.on{background:#ff4d4f;border-color:#ff4d4f;color:#fff;}',
            // 手动刷新时的气泡圈（右侧加载指示）
            '.hep-stat-spin{display:none;position:relative;width:12px;height:12px;margin-left:8px;border-radius:50%;border:2px solid #e7ebf2;border-top-color:#4e7ef5;box-sizing:border-box;animation:hep-spin .7s linear infinite;vertical-align:middle;}',
            '.hep-stat-spin.on{display:inline-block;}',
            '@keyframes hep-spin{to{transform:rotate(360deg)}}',
            '.hep-muted .hippo-radio-label{color:#666 !important;}',
            '.hep-history{padding:4px 0 4px;max-height:calc(100vh - 300px);overflow:auto;}',
            '.hep-hist-head{display:flex;align-items:center;gap:10px;min-height:24px;line-height:1.5;margin:6px 0 8px;font-size:12px;color:#8c8c8c;}',
            '.hep-hist-title{flex:0 1 auto;min-width:0;max-width:62%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
            '.hep-hist-tools{flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;margin-left:4px;}',
        '.hep-hist-merge{height:24px;padding:0 4px;font-size:12px;color:#4e7ef5;background:#fff;border:1px solid #d9d9d9;border-radius:4px;cursor:pointer;}',
    '.hep-bf-mask{position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.45);display:none;align-items:center;justify-content:center;}',
    '.hep-bf-panel{width:min(1000px,calc(100vw - 40px));max-height:82vh;display:flex;flex-direction:column;background:#fff;border-radius:10px;box-shadow:0 12px 40px rgba(0,0,0,.28);overflow:hidden;color:#1f2329;font-size:13px;}',
    '.hep-bf-head{display:flex;align-items:center;gap:8px;padding:12px 16px;border-bottom:1px solid #eef2f7;font-size:15px;font-weight:600;}',
    '.hep-bf-sub{font-weight:400;color:#8c8c8c;font-size:12px;}',
    '.hep-bf-close{margin-left:auto;border:0;background:transparent;font-size:22px;line-height:1;cursor:pointer;color:#8c8c8c;}',
    '.hep-bf-body{padding:12px 16px 16px;overflow:auto;}',
    '.hep-bf-stats{display:flex;gap:14px;flex-wrap:wrap;margin-bottom:8px;}',
    '.hep-bf-stats span{color:#8c8c8c;font-size:12px;}',
    '.hep-bf-stats b{font-size:18px;margin-left:4px;color:#1f2329;}',
    '.hep-bf-stats b.ok{color:#52c41a;} .hep-bf-stats b.warn{color:#fa8c16;}',
    '.hep-bf-progress{height:8px;background:#eef2f8;border-radius:6px;overflow:hidden;}',
    '.hep-bf-progress i{display:block;height:100%;width:0;background:#52c41a;transition:width .3s;}',
    '.hep-bf-meta{display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;color:#8c8c8c;font-size:12px;margin:6px 0 10px;}',
    '.hep-bf-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px;}',
    '.hep-bf-btn{height:28px;padding:0 12px;border-radius:6px;border:1px solid #d9d9d9;background:#fff;cursor:pointer;font:inherit;color:#1f2329;}',
    '.hep-bf-btn.primary{border-color:#4e7ef5;background:#4e7ef5;color:#fff;}',
    '.hep-bf-tabs{display:inline-flex;gap:4px;}',
    '.hep-bf-tab{height:28px;padding:0 12px;border-radius:6px;border:1px solid #d9d9d9;background:#fff;cursor:pointer;font:inherit;color:#1f2329;}',
    '.hep-bf-tab.on{border-color:#4e7ef5;color:#4e7ef5;background:#f0f5ff;}',
    '.hep-bf-last{color:#8c8c8c;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;}',
    '.hep-bf-table-wrap{border:1px solid #eef2f7;border-radius:8px;overflow:auto;max-height:46vh;}',
    '.hep-bf-table{width:100%;border-collapse:collapse;}',
    '.hep-bf-table th,.hep-bf-table td{padding:7px 10px;border-bottom:1px solid #f0f3f8;text-align:left;white-space:nowrap;}',
    '.hep-bf-table th{background:#fafbfd;color:#8c8c8c;font-weight:500;}',
    '.hep-bf-no{font-variant-numeric:tabular-nums;}',
    '.hep-bf-empty{padding:22px;text-align:center;color:#8c8c8c;}',
    '.hep-bf-pager{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin-top:10px;color:#8c8c8c;font-size:12px;}',
    '.hep-dark .hep-bf-panel{background:#1f1f1f;color:#e5e5e5;}',
    '.hep-dark .hep-bf-head,.hep-dark .hep-bf-table td{border-color:#303030;}',
    '.hep-dark .hep-bf-table th{background:#232323;}',
    '.hep-dark .hep-bf-btn,.hep-dark .hep-bf-tab{background:#262626;border-color:#3a3a3a;color:#e5e5e5;}',
    '.hep-dark .hep-bf-tab.on{background:#111d33;}',
    '.hep-dark .hep-bf-progress{background:#2a2a2a;}',
    '.hep-dark .hep-hist-merge{background:#1f1f1f;border-color:#3a3a3a;color:#8fb8ff;}',
            '.hep-hist-refresh{height:24px;padding:0 10px;font-size:12.5px;color:#4e7ef5;background:#fff;border:1px solid #d9d9d9;border-radius:12px;cursor:pointer;line-height:22px;}',
            '.hep-hist-refresh:hover{border-color:#91d5ff;color:#1890ff;}',
            '.hep-dark .hep-hist-refresh{background:#1f1f1f;border-color:#3a3a3a;color:#8fb8ff;}',
            // 历史批次表格：与本系统 batch.html 的 .batch-table 样式保持一致
            '.hep-table{width:100%;table-layout:fixed;border-collapse:collapse;font-size:13px;}',
            '.hep-table thead th{position:sticky;top:0;z-index:1;padding:12px;background:#fafafa;border-bottom:1px solid #f0f0f0;color:#8c8c8c;font-weight:500;text-align:center;white-space:nowrap;}',
            '.hep-table td{padding:12px;border-bottom:1px solid #f0f0f0;text-align:center;vertical-align:middle;color:#333;line-height:1.5;}',
            '.hep-table tbody tr:last-child td{border-bottom:none;}',
            '.hep-table tr:hover td{background:#fbfdff;}',
            '.hep-table .hep-col-dot{width:28px;}',
            '.hep-table .hep-col-no{text-align:left;vertical-align:top;}',
            '.hep-dot{display:inline-block;width:8px;height:8px;border-radius:50%;vertical-align:middle;}',
            '.hep-merge-icon{color:#f759ab;margin-right:6px;font-size:13px;}',
            '.hep-timer{color:#333;}',
            '.hep-no{font-size:13px;color:#1890ff;line-height:1.5;}',
            '.hep-wave{margin-top:2px;font-size:13px;color:#595959;line-height:1.5;}',
            '.hep-container{font-size:12px;color:#595959;line-height:1.6;overflow-wrap:anywhere;}',
            '.hep-container div{line-height:1.6;}',
            '.hep-opt-time{font-family:Consolas,"Courier New",monospace;font-size:13px;color:#333;}',
            '.hep-col-time{white-space:nowrap;}',
            '.hep-tags{margin-top:5px;display:flex;flex-wrap:wrap;gap:4px;}',
            '.hep-tag{display:inline-block;padding:0 6px;border:1px solid #ffd591;border-radius:2px;background:#fff7e6;color:#d46b08;font-size:12px;}',
            '.hep-tag.error{border-color:#ffa39e;background:#fff1f0;color:#cf1322;}',
            '.hep-merge{display:inline-block;padding:0 6px;border:1px solid #b7eb8f;border-radius:2px;background:#f6ffed;color:#52c41a;font-size:12px;}',
            '.hep-merge.hang{border-color:#ffe58f;background:#fffbe6;color:#d99c34;}',
            '.hep-merge.front{border-color:#ffa39e;background:#fff1f0;color:#ff4d4f;}',
            '.hep-empty{padding:26px 0;text-align:center;font-size:13px;color:#6b7280;}',
            '.hep-pager{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:10px 2px 2px;font-size:12px;color:#8c8c8c;}',
            '.hep-pager-info{margin-right:auto;}',
            '.hep-hist-days{display:inline-flex;align-items:center;gap:6px;margin-left:auto;font-size:12.5px;color:#6b7280;}',
            '.hep-hist-days-label{margin-right:2px;}',
            '.hep-day-btn{flex:0 0 auto;height:24px;padding:0 10px;font-size:12.5px;color:#595959;background:#fff;border:1px solid #d9d9d9;border-radius:12px;cursor:pointer;line-height:22px;}',
            '.hep-day-btn:hover{color:#1890ff;border-color:#91d5ff;}',
            '.hep-day-btn.on{background:#e8f3ff !important;border-color:#42A2FD !important;color:#1677ff !important;font-weight:600;}',
            '.hep-dark .hep-day-btn{background:#1f1f1f;color:#d9d9d9;border-color:#3a3a3a;}',
            '.hep-dark .hep-day-btn.on{background:#12325a !important;border-color:#42A2FD !important;color:#8fb8ff !important;}',
            '.hep-pager-btn{height:26px;padding:0 10px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;color:#595959;font-size:12px;cursor:pointer;font-family:inherit;}',
            '.hep-pager-btn:hover:not(:disabled){color:#1890ff;border-color:#91d5ff;}',
            '.hep-pager-btn:disabled{opacity:.45;cursor:not-allowed;}',
            '.hep-pager-select{height:26px;padding:0 6px;border:1px solid #d9d9d9;border-radius:4px;background:#fff;color:#595959;font-size:12px;outline:none;font-family:inherit;}',
            '.hep-table tbody tr[data-no]{cursor:pointer;}',
            '.hep-modal{position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;}',
            '.hep-modal-mask{position:absolute;top:0;right:0;bottom:0;left:0;background:rgba(0,0,0,.45);}',
            '.hep-modal-panel{position:relative;display:flex;flex-direction:column;width:min(1220px,96vw);height:min(88vh,880px);background:#1F1F2C;border-radius:8px;box-shadow:0 8px 32px rgba(0,0,0,.55);overflow:hidden;}',
            '.hep-modal-head{display:flex;align-items:center;justify-content:space-between;padding:11px 16px;border-bottom:1px solid #2E3142;font-size:13.5px;color:#b9c0d4;}',
            '.hep-modal-close{border:none;background:transparent;color:#b9c0d4;font-size:20px;line-height:1;cursor:pointer;}',
            '.hep-modal-close:hover{color:#fff;}',
            '.hep-modal-body{flex:1;overflow-y:auto;padding:14px;}',
            '.hep-detail-loading{padding:30px 0;text-align:center;color:#8b93a7;font-size:13px;}',
            '.hep-detail-no{color:#e8ebf5;}',
            '.hep-flow-scroll{width:100%;overflow-x:auto;}',
            '.hep-flow{width:max-content;margin:0 auto;}',
            '.hep-flow-top{display:flex;justify-content:center;}',
            '.hep-flow-top .hep-flow-card{width:260px;max-width:100%;}',
            '.hep-flow-fork{position:relative;height:22px;}',
            '.hep-fork-stem{position:absolute;left:50%;top:0;bottom:0;border-left:1px dashed #3A3F52;}',
            '.hep-fork-bar{position:absolute;top:50%;border-top:1px dashed #3A3F52;}',
            '.hep-flow-cols{display:flex;align-items:flex-start;justify-content:center;}',
            '.hep-flow-col{position:relative;flex:0 0 236px;min-width:0;}',
            '.hep-flow-col::before{content:"";position:absolute;left:50%;top:0;height:18px;border-left:1px dashed #3A3F52;}',
            '.hep-flow-col-head{padding:18px 0 8px;text-align:center;}',
            '.hep-flow-col-status{font-size:12.5px;color:#8b93a7;}',
            '.hep-flow-col-picker{margin-top:3px;font-size:12.5px;color:#e8ebf5;}',
            '.hep-flow-col-dur{margin-top:2px;font-size:12.5px;color:#e8ebf5;}',
            '.hep-flow-card{padding:9px;background:#262A38;border:1px solid #333849;text-align:center;}',
            '.hep-flow-card-line{font-size:12.5px;color:#e8ebf5;}',
            '.hep-flow-card-line .hep-dot{margin-right:6px;}',
            '.hep-flow-card-dur,.hep-flow-card-sub{margin-top:2px;font-size:12.5px;color:#e8ebf5;}',
            '.hep-flow-card-sub{color:#a8b0c4;}',
            '.hep-flow-tag{display:inline-block;margin-top:6px;padding:0 6px;border:1px solid #a61d24;border-radius:2px;background:#2A1215;color:#ff7875;font-size:11.5px;}',
            '.hep-flow-link{position:relative;padding:12px 0;text-align:center;}',
            '.hep-flow-link::before{content:"";position:absolute;left:50%;top:0;bottom:0;border-left:1px dashed #3A3F52;}',
            '.hep-flow-skus{padding:9px;background:#262A38;border:1px solid #333849;text-align:center;}',
            '.hep-flow-sku{margin-bottom:9px;}',
            '.hep-flow-sku:last-child{margin-bottom:0;}',
            '.hep-flow-sku-line{font-size:12.5px;color:#e8ebf5;}',
            '.hep-flow-sku-line .hep-dot{margin-right:6px;}',
            '.hep-flow-sku-meta{margin-left:8px;color:#a8b0c4;}',
            '.hep-flow-sku-name{margin-top:2px;font-size:12.5px;color:#8b93a7;}',
            '.hep-flow-legend{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:14px;padding:8px 12px;border-top:1px solid #2E3142;font-size:11.5px;color:#8b93a7;}',
            '.hep-legend-item{display:inline-flex;align-items:center;}',
            '.hep-legend-dot{display:inline-block;width:9px;height:9px;margin-right:5px;border-radius:2px;}',

            // ====== 批次增强设置卡片 / 右下角浮动入口 ======
            '.hep-set{margin-top:10px;padding:12px;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;font-size:12px;line-height:1.5;color:#334155;}',
            '.hep-set-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;}',
            '.hep-set-title{font-weight:600;font-size:13px;color:#0f172a;}',
            '.hep-set-badge{flex:0 0 auto;padding:1px 8px;border-radius:999px;background:#f1f5f9;color:#64748b;font-size:11px;line-height:18px;}',
            '.hep-set-opts{display:flex;flex-direction:column;gap:0;padding:2px 10px;border:1px solid #e8edf3;border-radius:8px;background:#fff;}',
            '.hep-set-opt{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:7px 0;cursor:pointer;user-select:none;}',
            '.hep-set-opt + .hep-set-opt{border-top:1px solid #f1f5f9;}',
            '.hep-set-label{font-size:12px;color:#334155;}',
            '.hep-switch{position:relative;display:inline-block;flex:0 0 auto;width:34px;height:18px;}',
            '.hep-switch input{position:absolute;width:0;height:0;opacity:0;margin:0;}',
            '.hep-switch i{position:absolute;top:0;right:0;bottom:0;left:0;border-radius:999px;background:#d5dbe3;transition:background .15s;}',
            '.hep-switch i::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(15,23,42,.25);transition:transform .15s;}',
            '.hep-switch input:checked + i{background:#2563eb;}',
            '.hep-switch input:checked + i::after{transform:translateX(16px);}',
            '.hep-switch input:focus-visible + i{box-shadow:0 0 0 3px rgba(37,99,235,.2);}',
            '.hep-seg{display:inline-flex;flex:0 0 auto;border:1px solid #dbe3ec;border-radius:6px;overflow:hidden;background:#fff;}',
            '.hep-seg button{padding:2px 9px;border:none;background:transparent;color:#475569;font-size:11px;line-height:18px;cursor:pointer;font-family:inherit;}',
            '.hep-seg button + button{border-left:1px solid #e8edf3;}',
            '.hep-seg button.active{background:#2563eb;color:#fff;}',
            '.hep-seg button:hover:not(.active){color:#1890ff;}',
            '.hep-set-info{display:flex;align-items:center;gap:8px;margin-top:8px;padding:7px 10px;border:1px solid #e8edf3;border-radius:8px;background:#fff;}',
            '.hep-set-k{flex:0 0 auto;font-size:11px;color:#94a3b8;}',
            '.hep-set-code{font-family:Consolas,"Courier New",monospace;font-size:13px;letter-spacing:1px;color:#15b1fe;word-break:break-all;}',
            '.hep-set-actions{display:flex;justify-content:flex-end;margin-top:8px;}',
            '.hep-set-reset{padding:5px 10px;border:1px solid #dbe3ec;border-radius:6px;background:#fff;color:#475569;font-size:11px;line-height:1.4;cursor:pointer;font-family:inherit;}',
            '.hep-set-reset:hover{border-color:#91d5ff;color:#1890ff;}',
            '.hep-set-note{margin-top:6px;font-size:11px;color:#94a3b8;line-height:1.5;}',
            '.hep-set-note:empty{display:none;}',
            '.hep-set-foot{margin-top:2px;color:#a8b3c2;}',
            '.hep-set-btn{position:fixed;right:16px;bottom:16px;z-index:2147483001;padding:6px 10px;border:1px solid #2563eb;border-radius:999px;background:#2563eb;color:#fff;font-size:12px;line-height:1.4;cursor:pointer;box-shadow:0 6px 18px rgba(15,23,42,.18);font-family:inherit;}',
            '.hep-set-btn:hover{background:#1d4ed8;border-color:#1d4ed8;}',
            '.hep-set-float{position:fixed;right:16px;bottom:56px;z-index:2147483002;width:250px;max-height:calc(100vh - 80px);overflow:auto;padding:10px;border:1px solid #e2e8f0;border-radius:12px;background:#fff;box-shadow:0 16px 36px rgba(15,23,42,.18);display:none;}',
            '.hep-set-float .hep-set{margin-top:0;padding:0;border:none;background:transparent;}',

            // ====== 深色模式（html.hep-dark） ======
            '.hep-dark .hep-input{background:#1f1f1f;border-color:#434343;color:#9AA3B3;}',
            '.hep-dark .hep-clear-btn{background:#1f1f1f;border-color:#434343;color:#EBF3FF;}',
            '.hep-dark .hep-input::placeholder{color:#9AA3B3;}',
            '.hep-dark .hep-muted .hippo-radio-label{color:#a6a6a6 !important;}',
            '.hep-dark .hep-stat-bar{color:#a6a6a6;}',
            '.hep-dark .hep-stat-seg{background:#262626;border-color:#303030;}',
            '.hep-dark .hep-stat-area{color:#d9d9d9;}',
            '.hep-dark .hep-stat-item{color:#a6a6a6;}',
            '.hep-dark .hep-stat-item b{color:#f0f0f0;}',
            // 深色下分级色必须显式声明：与上面的基础色特异性相同，否则会被它压成灰白
            '.hep-dark .hep-stat-item b.hep-warn{color:#fa8c16;}',
            '.hep-dark .hep-stat-item b.hep-danger{color:#ff4d4f;}',
            '.hep-dark .hep-stat-item.hep-unpush{color:#ff7875;font-weight:600;}',
            '.hep-dark .hep-stat-item.hep-unpush b{color:#ff7875;font-weight:700;}',
            '.hep-dark .hep-stat-sep{background:#303030;}',
            '.hep-dark .hep-stat-alert{background:#2a1a1a;border-color:#7a2b28;color:#ff9c94;}',
            '.hep-dark .hep-stat-alert:hover{border-color:#ff4d4f;}',
            '.hep-dark .hep-stat-alert.on{background:#ff4d4f;border-color:#ff4d4f;color:#fff;}',
            '.hep-dark .hep-stat-spin{border-color:#3a3a3a;border-top-color:#4e7ef5;}',
            '.hep-dark .hep-hist-head{color:#a6a6a6;}',
            '.hep-dark .hep-table thead th{background:#1f1f1f;border-bottom-color:#303030;color:#bfbfbf;}',
            '.hep-dark .hep-table td{border-bottom-color:#303030;color:#e5e5e5;}',
            '.hep-dark .hep-table tr:hover td{background:#262626;}',
            '.hep-dark .hep-table .hep-container{color:#bfbfbf;}',
            '.hep-dark .hep-opt-time{color:#e5e5e5;}',
            '.hep-dark .hep-no{color:#66a9ff;}',
            '.hep-dark .hep-wave{color:#a6a6a6;}',
            '.hep-dark .hep-tag{border-color:#7a5418;background:#2b2111;color:#f0b45b;}',
            '.hep-dark .hep-tag.error{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-merge{border-color:#3f6a2a;background:#162312;color:#95de64;}',
            '.hep-dark .hep-merge.hang{border-color:#7a5418;background:#2b2111;color:#f0c75e;}',
            '.hep-dark .hep-merge.front{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-empty{color:#8c8c8c;}',
            '.hep-dark .hep-hist-days{color:#8c93a1;}',
            '.hep-dark .hep-item-suggest-empty{color:#8c93a1;}',
            '.hep-dark .hep-pager{color:#a6a6a6;}',
            '.hep-dark .hep-pager-btn{background:#262626;border-color:#434343;color:#bfbfbf;}',
            '.hep-dark .hep-pager-btn:hover:not(:disabled){color:#7cc4ff;border-color:#3c6fd6;}',
            '.hep-dark .hep-pager-select{background:#262626;border-color:#434343;color:#e5e5e5;}',
            '.hep-dark .hep-timer{color:#e5e5e5;}',
            '.hep-dark .hep-modal-mask{background:rgba(0,0,0,.65);}',
            '.hep-dark .hep-modal-panel{background:#1F1F2C;box-shadow:0 8px 32px rgba(0,0,0,.55);}',
            '.hep-dark .hep-modal-head{border-bottom-color:#2E3142;color:#b9c0d4;}',
            '.hep-dark .hep-modal-close{color:#b9c0d4;}',
            '.hep-dark .hep-modal-close:hover{color:#fff;}',
            '.hep-dark .hep-flow-card,.hep-dark .hep-flow-skus{background:#262A38;border-color:#333849;}',
            '.hep-dark .hep-flow-card-line,.hep-dark .hep-flow-sku-line,.hep-dark .hep-flow-col-picker,' +
            '.hep-dark .hep-flow-col-dur,.hep-dark .hep-flow-card-dur{color:#e8ebf5;}',
            '.hep-dark .hep-flow-card-sub,.hep-dark .hep-flow-col-status,.hep-dark .hep-flow-sku-name,' +
            '.hep-dark .hep-flow-sku-meta{color:#a8b0c4;}',
            '.hep-dark .hep-detail-no{color:#e8ebf5;}',
            '.hep-dark .hep-detail-loading{color:#8b93a7;}',
            '.hep-dark .hep-fork-stem,.hep-dark .hep-flow-col::before,' +
            '.hep-dark .hep-flow-link::before{border-color:#3A3F52;}',
            '.hep-dark .hep-fork-bar{border-top-color:#3A3F52;}',
            '.hep-dark .hep-flow-tag{border-color:#a61d24;background:#2a1215;color:#ff7875;}',
            '.hep-dark .hep-flow-legend{border-top-color:#2E3142;color:#8b93a7;}',
            '.hep-dark .hep-set-float,.hep-set-float.hep-dark{background:#1f1f1f;border-color:#303030;box-shadow:0 16px 36px rgba(0,0,0,.55);}',
            '.hep-dark .hep-set-float .hep-set{background:transparent;}',
            '.hep-dark .hep-set,.hep-set.hep-dark{background:#1f1f1f;border-color:#303030;color:#d9d9d9;}',
            '.hep-dark .hep-set-title{color:#e5e5e5;}',
            '.hep-dark .hep-set-badge{background:#2a2a2a;color:#bfbfbf;}',
            '.hep-dark .hep-set-opts,.hep-dark .hep-set-info{background:#262626;border-color:#303030;}',
            '.hep-dark .hep-set-opt + .hep-set-opt{border-top-color:#303030;}',
            '.hep-dark .hep-set-label{color:#d9d9d9;}',
            '.hep-dark .hep-switch i{background:#434343;}',
            '.hep-dark .hep-seg{background:#262626;border-color:#434343;}',
            '.hep-dark .hep-seg button{color:#bfbfbf;}',
            '.hep-dark .hep-seg button + button{border-left-color:#434343;}',
            '.hep-dark .hep-set-k{color:#8c8c8c;}',
            '.hep-dark .hep-set-code{color:#7cc4ff;}',
            '.hep-dark .hep-set-reset{background:#262626;border-color:#434343;color:#bfbfbf;}',
            '.hep-dark .hep-set-note{color:#8c8c8c;}',
            '.hep-dark .hep-set-foot{color:#8c8c8c;}',
            // 卡片自身带 hep-dark 时（浮层 ShadowRoot / 跨文档挂载，祖先类不通用的场景）
            '.hep-set.hep-dark{background:#1f1f1f;border-color:#303030;color:#d9d9d9;}',
            '.hep-set.hep-dark .hep-set-title{color:#e5e5e5;}',
            '.hep-set.hep-dark .hep-set-badge{background:#2a2a2a;color:#bfbfbf;}',
            '.hep-set.hep-dark .hep-set-opts,.hep-set.hep-dark .hep-set-info{background:#262626;border-color:#303030;}',
            '.hep-set.hep-dark .hep-set-opt + .hep-set-opt{border-top-color:#303030;}',
            '.hep-set.hep-dark .hep-set-label{color:#d9d9d9;}',
            '.hep-set.hep-dark .hep-switch i{background:#434343;}',
            '.hep-set.hep-dark .hep-switch i::after{background:#e5e5e5;}',
            '.hep-set.hep-dark .hep-seg{background:#262626;border-color:#434343;}',
            '.hep-set.hep-dark .hep-seg button{color:#bfbfbf;}',
            '.hep-set.hep-dark .hep-seg button + button{border-left-color:#434343;}',
            '.hep-set.hep-dark .hep-set-k{color:#8c8c8c;}',
            '.hep-set.hep-dark .hep-set-code{color:#7cc4ff;}',
            '.hep-set.hep-dark .hep-set-reset{background:#262626;border-color:#434343;color:#bfbfbf;}',
            '.hep-set.hep-dark .hep-set-note{color:#8c8c8c;}',
            '.hep-set.hep-dark .hep-set-foot{color:#8c8c8c;}',
            '.hep-set.hep-dark .hep-switch input:checked + i{background:#2563eb;}',
            '.hep-seg button.active{background:#2563eb;border-color:#2563eb;color:#fff;}',
            '.hep-set.hep-dark .hep-seg button.active{background:#2563eb;border-color:#2563eb;color:#fff;}'
        ].join('\n');
        (doc.head || doc.documentElement).appendChild(style);
        HEP_CSS_TEXT = style.textContent;
    }

    // 卡片被挂到别的文档 / ShadowRoot 时（浮层面板、宿主面板），把同一份样式补到它所在的根里
    let HEP_CSS_TEXT = '';
    function ensureCssInRoot(node) {
        if (!node || !node.getRootNode) return;
        try {
            const root = node.getRootNode();
            if (!root || root === document || root.nodeType !== 11) return;   // 11 = ShadowRoot
            if (root.getElementById && root.getElementById('hep-css')) return;
            const style = document.createElement('style');
            style.id = 'hep-css';
            style.textContent = HEP_CSS_TEXT || '';
            (root.head || root).appendChild(style);
        } catch (e) { /* 忽略 */ }
    }

    // ====== 启动 ======
    function init() {
        injectCss();
        applyTheme(null);
        bindSkuCodeSelect();   // 双击商品编码只选中编码（全局委托，一次即可）
        // 设置面板可能与本模块不在同一框架（条码面板只在其中一个窗口创建）：每个框架都尝试挂载
        let mountTries = 0;
        const mountTimer = setInterval(function () {
            if (mountSettings() || ++mountTries > 40) clearInterval(mountTimer);
        }, 500);
        setInterval(paintSettings, 2000);

        // 工作台把批次表放在 iframe 中：本实例不会启动（当前文档没有批次表），
        // 但仍要申请识别码，否则设置卡的「识别码」会一直显示「—」、无法在后台授权。
        setTimeout(function () { if (!state.started) ensureDevice(); }, 3000);

        let tries = 0;
        const timer = setInterval(function () {
            if (hasBatchTable() && cardRoot()) {
                clearInterval(timer);
                state.started = true;
                sync();
                ensureDevice();
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadHistory();
                }, HISTORY_REFRESH_MS);
                loadOrders();
                loadPickStats();
                loadTaskStat();
                loadEfficiency();
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadOrders();
                }, 30000);
                // 效率变化慢（上游按 20 分钟网格取数），10 分钟刷一次即可
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadEfficiency();
                }, 10 * 60 * 1000);
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadPickStats();
                }, 15000);
                // 任务统计（补货/预留/后补后）变化慢：每 5 分钟轮询一次（点击胶囊可立即刷新）
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadTaskStat();
                }, 5 * 60 * 1000);
                // 数据仍是 30 秒一拉，但剩余时间按本地时钟每秒倒计时（只改数字，不动进度条）
                setInterval(tickCountdown, 1000);
            } else if (++tries > 180) {
                clearInterval(timer);
            }
        }, 1000);

        bodyObserver = new MutationObserver(scheduleSync);
        bodyObserver.observe(document.body, { childList: true, subtree: true });
        // 视口变化会改变列宽与间距：清掉收敛签名，让下一轮重新测量
        window.addEventListener('resize', function () {
            state.gapsKey = '';
            state.btnStyleKey = '';
            state.barAlignKey = '';
            state.inputStyleKey = '';
            scheduleSync();
        });
        // 主题切换（html/body 的 class 或 data-theme 变化）后立即重新对齐
        const themeObserver = new MutationObserver(scheduleSync);
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme'] });
        // 兜底：React 偶尔只改属性 / 复用节点，定时重新对齐一次
        setInterval(sync, 3000);
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && state.detailNo) closeDetail();
        });
    }





    exposeApi();

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
