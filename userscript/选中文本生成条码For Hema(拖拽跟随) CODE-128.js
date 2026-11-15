// ==UserScript==
// @name         选中文本生成条码For Hema(拖拽跟随) CODE-128
// @namespace    http://tampermonkey.net/
// @version      V4.64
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
   - 功能：历史批次（后端定时拉取时归档「刚消失」的批次，每天 04:00 清空，后端分页展示）/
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
        { key: 'filters', id: 'hep-opt-filters', gm: 'hep_filters_enabled', label: '人员/滑道筛选',
          tip: '在原生筛选区追加拣货员 / 打包人 / 批次单号 / 对应滑道的本地筛选框' },
        { key: 'detail', id: 'hep-opt-detail', gm: 'hep_detail_enabled', label: '批次明细弹窗',
          tip: '点击历史批次的任意一行，弹出「批次单 → 拣货单 → SKU」明细' },
        { key: 'theme', id: 'hep-opt-theme', gm: 'hep_theme_enabled', label: '深色主题跟随',
          tip: '跟随工作台深色 / 浅色主题调整本插件配色；关闭后固定浅色' },
        { key: 'alert', id: 'hep-opt-alert', gm: 'hep_alert_enabled', label: '超时告警',
          tip: '拣货中批次内任一拣货单时长 > 8 分钟时，在统计条右侧显示红色「需要注意」气泡；点击只看超时批次，再点取消' }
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
            '<div class="hep-set-note hep-set-foot">历史批次每天 04:00 由后端清空</div>';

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

        // 功能开关：按 OPTION_ROWS 统一绑定（历史批次 / 秒级走时 / 拣货统计条 / 人员滑道筛选 / 批次明细 / 深色主题）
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
        const api = findActiveApi();
        const st = api ? api.status() : { started: false, code: state.code, authorized: state.authorized, apiBase: state.apiBase };
        const auth = hepSettings.querySelector('#hep-auth-text');
        if (auth) {
            auth.textContent = st.authorized ? '已授权' : '未授权';
            auth.style.color = st.authorized ? '#047857' : '#b45309';
            auth.style.background = st.authorized ? '#ecfdf5' : '#fffbeb';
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
        historyMode: false,
        history: [],
        historyAt: 0,
        historyPage: 1,
        historyPageSize: HISTORY_PAGE_SIZE,
        historyTotal: 0,
        historyPages: 1,
        loadingHistory: false,
        orders: [],
        orderMap: {},
        ordersAt: 0,
        loadingOrders: false,
        // 拣货状态监控统计（上游各拣货分区 × 状态单数，见 /batch/pick-status）
        pickStats: null,
        pickStatsAt: 0,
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
        details: {},
        pickOverQueue: [],     // 待预热明细的批次号（拣货中批次）
        pickOverActive: {},    // 正在拉取明细的批次号，避免重复请求
        pickOverFilter: false, // 「需要注意」筛选开关：开启后列表只保留超时批次
        pickOverPrevTab: '',   // 点开筛选前所在的分页（关闭时切回去；'history' 表示历史批次视图）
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
        return '/batch/history?' + q.join('&');
    }

    function loadHistory(page) {
        if (!state.authorized || state.loadingHistory || !state.options.history) return;
        if (page) state.historyPage = page;
        state.loadingHistory = true;
        if (state.historyMode) renderHistory();
        apiRequest('GET', historyQuery(state.historyPage))
            .then(function (d) {
                if (d && d.success === false && isAuthError(d)) { tryRecoverCookie(); return; }
                if (!d || !d.success) return;
                state.history = Array.isArray(d.items) ? d.items : [];
                state.historyTotal = Number(d.total) || 0;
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
                            detail: !!state.options.detail, theme: !!state.options.theme,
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
                        changed = true;
                    });
                    if (changed && state.started) {
                        sync();
                        if (state.historyMode) renderHistory();
                        if (state.options.history) loadHistory();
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
    function cardRoot() {
        const nodes = Array.prototype.slice.call(document.querySelectorAll('div,span'))
            .filter(function (el) { return txt(el) === '批次单状态监控'; });
        if (!nodes.length) return null;
        let leaf = nodes[0];
        nodes.forEach(function (el) {
            if (el.querySelectorAll('*').length <= leaf.querySelectorAll('*').length) leaf = el;
        });
        let el = leaf;
        while (el && !el.querySelector('table')) el = el.parentElement;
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
        // 页面底色比卡片底色更能代表主题：先看 body，再退回从卡片向上找
        const bodyLum = bgLum(document.body);
        if (bodyLum != null) return bodyLum < 0.45;
        let el = root || cardRoot() || document.body;
        for (let i = 0; el && i < 12; i++) {
            const lum = bgLum(el);
            if (lum != null) return lum < 0.45;
            el = el.parentElement;
        }
        return false;
    }

    function applyTheme(root) {
        let dark = false;
        // 关掉「深色主题跟随」：固定浅色（只影响本插件注入的元素，不改原生页面）
        if (state.options.theme) {
            try { dark = isDarkTheme(root); } catch (e) { dark = false; }
        }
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
            '<input class="hep-input" id="hep-picker" placeholder="拣货员" autocomplete="off">' +
            '<input class="hep-input" id="hep-packer" placeholder="打包人" autocomplete="off">' +
            (nativeOrder ? '' : '<input class="hep-input" id="hep-order-no" placeholder="批次/波次单号" autocomplete="off" data-hep-width="132">') +
            '<input class="hep-input" id="hep-tunnel" placeholder="对应滑道" autocomplete="off">' +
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
        picker.value = state.picker;
        packer.value = state.packer;
        if (nativeOrder) state.orderNo = orderNo.value || '';
        else orderNo.value = state.orderNo;
        tunnel.value = state.tunnel;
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
        // 清空筛选：四个条件一起重置，并重新拉取历史批次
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
                state.picker = '';
                state.packer = '';
                state.orderNo = '';
                state.tunnel = '';
                state.historyPage = 1;
                syncClearBtn(cardRoot());
                applyNativeFilter(cardRoot());
                loadHistoryFiltered();
            });
        }
        // 悬停 / 聚焦：仅当前框高亮（与原生输入框一致）；原生的单号框保持原生样式
        [picker, packer, tunnel].concat(nativeOrder ? [] : [orderNo]).forEach(function (el) {
            el.addEventListener('mouseenter', function () {
                el.dataset.hepHover = '1';
                el.style.borderColor = '#4e7ef5';
                el.style.boxShadow = '0 0 0 2px rgba(78,126,245,.12)';
            });
            el.addEventListener('mouseleave', function () {
                el.removeAttribute('data-hep-hover');
                if (document.activeElement !== el) {
                    el.style.borderColor = inputBaseBorderColor;
                    el.style.boxShadow = inputBaseShadow;
                }
            });
            el.addEventListener('focus', function () {
                el.style.borderColor = '#4e7ef5';
                el.style.boxShadow = '0 0 0 2px rgba(78,126,245,.12)';
            });
            el.addEventListener('blur', function () {
                if (!el.dataset.hepHover) {
                    el.style.borderColor = inputBaseBorderColor;
                    el.style.boxShadow = inputBaseShadow;
                }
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
        const kids = Array.prototype.slice.call(holder.querySelectorAll('.hep-input, .hep-clear-btn'));
        if (!kids.length) return;
        // 收敛锁：视口宽度 / 控件数量 / 主题都没变时，说明上一轮已经校平，直接跳过全部布局读取
        const gapsKey = window.innerWidth + '|' + kids.length + '|' + (state.dark ? 'd' : 'l');
        if (state.gapsKey === gapsKey) return;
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
            return;
        }
        // 快路径（最前）：四个条件都为空且没开「需要注意」时，连表头都不必扫
        if (!state.picker.trim() && !state.packer.trim() && !state.orderNo.trim() &&
            !state.tunnel.trim() && !state.pickOverFilter) {
            bodyRows(root).forEach(function (tr) {
                if (tr.style.display === 'none') tr.style.display = '';
            });
            return;
        }
        const ths = headerCells(root);
        const heads = ths.map(txt);
        const personIdx = [];
        const packerIdx = [];
        const orderIdx = [];
        const tunnelIdx = [];
        heads.forEach(function (h, i) {
            // 拣货员只看拣货相关列；打包人单独一列，互不串味
            if (h === '拣货中' || h === '待拣货' || h === '当前作业人' || h === '对应拣货容器') personIdx.push(i);
            if (h === '打包人') packerIdx.push(i);
            if (h === '批次/波次单号') orderIdx.push(i);
            if (h === '对应滑道') tunnelIdx.push(i);
        });
        const pk = state.picker.trim().toLowerCase();
        const bw = state.packer.trim().toLowerCase();
        const no = state.orderNo.trim().toLowerCase();
        const tk = state.tunnel.trim().toLowerCase();
        const cellText = function (tds, i) { return tds[i] ? String(tds[i].textContent || '') : ''; };
        bodyRows(root).forEach(function (tr) {
            const tds = tr.querySelectorAll('td');
            let show = true;
            if (show && pk) {
                let hay = '';
                if (personIdx.length) {
                    hay = personIdx.map(function (i) { return cellText(tds, i); }).join(' ');
                } else {
                    hay = Array.prototype.map.call(tds, function (td, i) {
                        return (heads[i] === '批次/波次单号' || heads[i] === '打包人') ? '' : td.textContent;
                    }).join(' ');
                }
                show = hay.toLowerCase().indexOf(pk) >= 0;
            }
            if (show && bw) {
                const hay = packerIdx.length
                    ? packerIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                    : '';
                show = hay.toLowerCase().indexOf(bw) >= 0;
            }
            if (show && no) {
                const hay = orderIdx.length
                    ? orderIdx.map(function (i) { return cellText(tds, i); }).join(' ')
                    : '';
                show = hay.toLowerCase().indexOf(no) >= 0;
            }
            if (show && tk) {
                const cell = tunnelIdx.length && tds[tunnelIdx[0]] ? tds[tunnelIdx[0]].textContent.trim().toLowerCase() : '';
                // 滑道精确匹配（支持纯数字等价，如 10 与 010）
                show = cell === tk ||
                    (cell !== '' && tk !== '' && !isNaN(Number(cell)) && !isNaN(Number(tk)) && Number(cell) === Number(tk));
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
        ['#hep-picker', '#hep-packer', '#hep-order-no', '#hep-tunnel'].forEach(function (sel) {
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
    }

    function applyNativeButtonStyle(root) {
        const scope = root || document;
        const btn = scope.querySelector('#hep-clear-filter');
        if (!btn) return;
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
        Object.keys(style).forEach(function (k) {
            if (style[k]) btn.style[k] = style[k];
        });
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
        const whIdx = headIndex(heads, '仓内剩余时间');
        const dlIdx = headIndex(heads, '履约剩余时间');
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
            if (whIdx >= 0) setRemainCell(tds[whIdx], it.warehouse, live);
            if (dlIdx >= 0) setRemainCell(tds[dlIdx], it.delivery, live);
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
            // 已经在该分页就不必再点（以 radio 为准，避免类别滞后导致判断错误）
            if (input ? input.checked : lb.classList.contains('checked')) return true;
            try {
                (input || lb).click();
            } catch (e) {
                try { lb.click(); } catch (e2) { return false; }
            }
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
            }, true);
            group.addEventListener('change', function (e) {
                if (e.target && e.target.type === 'radio' && state.historyMode) setHistoryMode(false);
            });
        }
        updateTabLabel();
        applyTabSelection(root);
    }

    function updateTabLabel() {
        const tab = document.getElementById('hep-history-tab');
        if (!tab) return;
        const n = state.historyTotal || state.history.length;
        const text = '历史批次' + (state.authorized && n ? '(' + n + ')' : '');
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

    // 预警批次已全部完结（或告警总开关被关掉）：自动退出「只看超时批次」，
    // 恢复到点击气泡之前的列表视图 —— 否则过滤条件无人可命中，表格会空掉。
    function exitPickOverFilter() {
        if (!state.pickOverFilter) return false;
        state.pickOverFilter = false;
        restorePickOverTab();          // 切回点开之前所在的分页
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
                const cls = s.code === 'toPick' ? pickCls(v) : '';
                return '<span class="hep-stat-item">' + s.label + ' <b' +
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
        const html = seg('前场') + '<span class="hep-stat-sep"></span>' + seg('后场') + alertHtml;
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
                if (turningOn) {
                    // 记住来时的分页（历史批次视图单独标记），再切到「拣货中」：
                    // 超时批次都是 status=picking，停在别的分页过滤后一条都看不到
                    state.pickOverPrevTab = state.historyMode ? 'history' : currentNativeTabLabel(r);
                    if (state.historyMode) setHistoryMode(false);
                    selectNativeTab(r, '拣货中');
                } else {
                    restorePickOverTab();   // 关闭筛选：切回点开之前的分页
                }
                applyNativeFilter(r);
                renderStatBar(r);
                scheduleSync();   // 分页切走后页面会重渲染，稍后再套一次筛选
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
        box.addEventListener('click', function (e) {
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
            applyNativeFilter(root);
        }
    }

    function containerHtml(it) {
        if (Array.isArray(it.pickPartitionDesc) && it.pickPartitionDesc.length) {
            return it.pickPartitionDesc.map(function (v) { return '<div>' + esc(v) + '</div>'; }).join('');
        }
        const list = (it.containers || []).filter(function (c) { return c.containerCode || c.partitionName; });
        if (!list.length) return '--';
        return list.map(function (c) {
            const detail = [c.containerCode, c.partitionName, c.pickerName].filter(Boolean).join('-');
            const prefix = c.recognitionDesc ? c.recognitionDesc + '：' : '';
            return '<div>' + esc(prefix + detail) + '</div>';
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
        return '<span class="hep-merge-icon">⊢</span>' +
            '<span class="hep-merge ' + m.cls + '">' + esc(m.label) + '</span>';
    }

    function renderHistory() {
        const box = document.getElementById('hep-history');
        if (!box) return;
        if (!state.authorized) {
            box.innerHTML = '<div class="hep-empty">历史批次需要本机授权：识别码 <b>' + esc(state.code || '----') +
                '</b>，请管理员在「数据管理 → 授权管理」授权后自动加载</div>';
            return;
        }
        // 后端分页：state.history 已是「当前页」数据，筛选与分页都由后端完成
        const rows = state.history;
        if (!rows.length) {
            const filtered = !!(state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim());
            const emptyText = state.loadingHistory
                ? '正在加载历史批次…'
                : (filtered ? '没有符合条件的批次单' : '暂无历史批次（批次拣货完成 / 已取消后自动归档）');
            box.innerHTML = '<div class="hep-empty">' + emptyText + '</div>';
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
            '<div class="hep-hist-head">历史批次 ' + total + ' 条' +
            ((state.picker.trim() || state.packer.trim() || state.orderNo.trim() || state.tunnel.trim()) ? ' · 已筛选' : '') +
            ' · 更新于 ' + formatTime(state.historyAt) + '</div>' +
            '<table class="hep-table">' +
            '<colgroup>' +
            '<col style="width:28px"><col style="width:320px"><col style="width:96px">' +
            '<col style="width:96px"><col style="width:90px"><col style="width:72px">' +
            '<col><col style="width:96px"><col style="width:124px">' +
            '</colgroup>' +
            '<thead>' + head + '</thead><tbody>' + body + '</tbody></table>' +
            historyPagerHtml(total, pages);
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

    function openDetail(no, batchStatus) {
        if (!state.options.detail) return; // 明细弹窗已关闭
        if (!no) return;
        state.detailNo = no;
        state.detailStatus = batchStatus || '';
        ensureDetailModal().style.display = '';
        document.body.style.overflow = 'hidden';
        const body = document.getElementById('hep-detail-body');
        body.innerHTML = '<div class="hep-detail-loading">加载明细…</div>';

        const hit = state.details[no];
        if (hit && !hit.error && Date.now() - hit.at < 30000) {
            body.innerHTML = renderDetail(hit);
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
                    body.innerHTML = renderDetail(state.details[no]);
                }
            });
    }

    function closeDetail() {
        state.detailNo = '';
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
            html += '<div class="hep-flow-col">' +
                '<div class="hep-flow-col-head">' +
                    '<div class="hep-flow-col-status">' +
                        esc(po.statusText || STATUS_TEXT[po.status] || po.status || '--') + '</div>' +
                    '<div class="hep-flow-col-picker">' + esc(po.pickerName || '--') + '</div>' +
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
            warmPickDetails();
            syncClearBtn(root);
            applyTimeCells(root);
        } finally {
            if (bodyObserver) bodyObserver.observe(document.body, { childList: true, subtree: true });
        }
    }

    function scheduleSync() {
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
            '.hep-input{width:96px;height:32px;padding:0 8px;font-size:14px;color:#9AA3B3;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;line-height:30px;}',
            '.hep-input::placeholder{color:#9AA3B3;}',
            '.hep-input:focus{border-color:#1890ff;box-shadow:0 0 0 2px rgba(24,144,255,.12);}',
            '.hep-clear-btn{height:32px;padding:0 12px;font-size:14px;color:#4e7ef5;background:#fff;border:1px solid #d9d9d9;border-radius:4px;outline:none;cursor:pointer;line-height:30px;white-space:nowrap;}',
            '.hep-clear-btn.on{background:#4e7ef5 !important;border-color:#4e7ef5 !important;color:#fff !important;}',
            '.hep-clear-btn.on:hover{background:#3f6fe4 !important;border-color:#3f6fe4 !important;}',
            '#hep-history-tab{cursor:pointer;}',
            '#hep-history-tab .hippo-radio-label{cursor:pointer;color:rgb(123,131,148) !important;}',
            '#hep-history-tab.checked .hippo-radio-label{color:rgb(78,126,245) !important;}',
            '#hep-history-tab:hover .hippo-radio-label{color:rgb(78,126,245) !important;}',
            '.hep-stat-bar{display:inline-flex;align-items:center;gap:8px;height:24px;margin-left:12px;font-size:12px;line-height:1;color:rgb(123,131,148);white-space:nowrap;vertical-align:middle;}',
            '.hep-stat-seg{display:inline-flex;align-items:center;gap:10px;height:100%;padding:0 10px;border-radius:999px;background:#f5f7fa;border:1px solid #eaedf2;box-sizing:border-box;}',
            '.hep-stat-area{font-weight:600;color:#6b7280;}',
            '.hep-stat-item{display:inline-flex;align-items:center;gap:4px;color:#8c93a1;}',
            '.hep-stat-item b{font-weight:600;color:#3f4652;font-variant-numeric:tabular-nums;}',
            // 待拣货告警：橙 / 红 / 红色闪烁
            '.hep-stat-item b.hep-warn{color:#fa8c16;}',
            '.hep-stat-item b.hep-danger{color:#ff4d4f;}',
            '.hep-stat-item b.hep-blink{color:#ff4d4f !important;animation:hep-blink 1s ease-in-out infinite;}',
            '@keyframes hep-blink{0%,100%{opacity:1}50%{opacity:.3}}',
            '.hep-stat-sep{width:1px;height:14px;background:#e5e8ee;}',
            // 拣货超时告警气泡：默认淡红底 → 激活（筛选打开）变实心红
            '.hep-stat-alert{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 10px;border-radius:999px;background:#fff1f0;border:1px solid #ffa39e;color:#cf1322;font-size:12px;line-height:1;white-space:nowrap;cursor:pointer;user-select:none;box-sizing:border-box;}',
            '.hep-stat-alert b{font-weight:600;font-variant-numeric:tabular-nums;}',
            '.hep-stat-alert:hover{border-color:#ff4d4f;}',
            '.hep-stat-alert.on{background:#ff4d4f;border-color:#ff4d4f;color:#fff;}',
            // 手动刷新时的气泡圈（右侧加载指示）
            '.hep-stat-spin{display:none;position:relative;width:12px;height:12px;margin-left:8px;border-radius:50%;border:2px solid #e7ebf2;border-top-color:#4e7ef5;box-sizing:border-box;animation:hep-spin .7s linear infinite;vertical-align:middle;}',
            '.hep-stat-spin.on{display:inline-block;}',
            '@keyframes hep-spin{to{transform:rotate(360deg)}}',
            '.hep-muted .hippo-radio-label{color:#666 !important;}',
            '.hep-history{padding:4px 0 4px;max-height:calc(100vh - 300px);overflow:auto;}',
            '.hep-hist-head{margin:6px 0 8px;font-size:12px;color:#8c8c8c;}',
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
            '.hep-empty{padding:26px 0;text-align:center;font-size:13px;color:#9ca3af;}',
            '.hep-pager{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px;padding:10px 2px 2px;font-size:12px;color:#8c8c8c;}',
            '.hep-pager-info{margin-right:auto;}',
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
            '.hep-dark .hep-input:focus{border-color:#3c6fd6;box-shadow:0 0 0 2px rgba(78,126,245,.25);}',
            '.hep-dark .hep-clear-btn{background:#1f1f1f;border-color:#434343;color:#7fa4ff;}',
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
            '.hep-dark .hep-set-float{background:#1f1f1f;border-color:#303030;box-shadow:0 16px 36px rgba(0,0,0,.55);}',
            '.hep-dark .hep-set-float .hep-set{background:transparent;}',
            '.hep-dark .hep-set{background:#1f1f1f;border-color:#303030;color:#d9d9d9;}',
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
            '.hep-dark .hep-set-foot{color:#8c8c8c;}'
        ].join('\n');
        (doc.head || doc.documentElement).appendChild(style);
    }

    // ====== 启动 ======
    function init() {
        injectCss();
        applyTheme(null);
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
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadOrders();
                }, 30000);
                setInterval(function () {
                    if (state.authorized && !document.hidden) loadPickStats();
                }, 15000);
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
