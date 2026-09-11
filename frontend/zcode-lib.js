/**
 * zcode-lib.js - Z码（折扣条码）解析与生成纯函数库
 * 提取自 app.js，供 tm.html（主界面编辑弹窗）与 zcode.html（折扣码生成页）共用
 * 无 DOM 依赖，可在任意页面 <script> 直接引入
 */

// ====== Z码（折扣条码）工具函数 ======
// 旧格式：Z + 3位人员ID + 2位折扣 + 1位保留 + 4位过期(MMDD) + 2-3位保留2 + 13位商品条码
//   示例：Z4426060726016979472280064 → Z | 442 | 60 | 6 | 0726 | 01 | 6979472280064
// 新格式：Z + 4位未知 + 2位折扣 + 1位未知 + 4位重量 + 1位未知 + 4位过期(MMDD) + 7位商品条码
//   示例：Z24958000449607162277312 → Z | 2495 | 80 | 0 | 0449 | 6 | 0716 | 2277312
// 短格式：Z + 3位人员ID + 2位折扣 + 1位保留 + 4位过期(MMDD) + 2位保留2 + 7位商品条码
//   示例：Z4698060727012931324 → Z | 469 | 80 | 6 | 0727 | 01 | 2931324
// 支持 20-28 位，不区分大小写
var Z_CODE_REGEX = /^[zZ]\d{19,27}$/;

function isZCode(text) {
    return Z_CODE_REGEX.test(String(text || '').trim());
}

function parseZCodeOld(raw) {
    const len = raw.length;
    return {
        format: 'old',
        raw: raw,
        staffId: raw.substring(1, 4),
        discount: parseInt(raw.substring(4, 6), 10),
        reserved1: raw.substring(6, 7),
        expireMonth: raw.substring(7, 9),
        expireDay: raw.substring(9, 11),
        reserved2: raw.substring(11, len - 13),
        productBarcode: raw.substring(len - 13)
    };
}

function parseZCodeShort(raw) {
    const len = raw.length;
    return {
        format: 'short',
        raw: raw,
        staffId: raw.substring(1, 4),
        discount: parseInt(raw.substring(4, 6), 10),
        reserved1: raw.substring(6, 7),
        expireMonth: raw.substring(7, 9),
        expireDay: raw.substring(9, 11),
        reserved2: raw.substring(11, len - 7),
        productBarcode: raw.substring(len - 7)
    };
}

function parseZCodeNew(raw) {
    const len = raw.length;
    return {
        format: 'new',
        raw: raw,
        staffId: raw.substring(1, 5),
        discount: parseInt(raw.substring(5, 7), 10),
        reserved1: raw.substring(7, 8),
        weight: raw.substring(8, 12),
        reserved3: raw.substring(12, 13),
        expireMonth: raw.substring(13, 15),
        expireDay: raw.substring(15, 17),
        productBarcode: raw.substring(len - 7)
    };
}

function parseZCode(text) {
    const raw = String(text || '').trim();
    if (!isZCode(raw)) return null;
    const len = raw.length;

    const oldBarcode = raw.substring(len - 13);
    const shortBarcode = raw.substring(len - 7);

    if (len === 24) {
        return parseZCodeNew(raw);
    }

    if (len >= 20 && len <= 22) {
        return parseZCodeShort(raw);
    }

    if (len >= 26) {
        if (/^\d{13}$/.test(oldBarcode) && oldBarcode.startsWith('69')) {
            return parseZCodeOld(raw);
        }
        if (/^\d{7}$/.test(shortBarcode)) {
            return parseZCodeNew(raw);
        }
        return parseZCodeOld(raw);
    }

    return parseZCodeShort(raw);
}

function buildZCode(data) {
    if (data.format === 'new') {
        const staffId = String(data.staffId || '0000').padStart(4, '0').substring(0, 4);
        const discount = String(data.discount || 0).padStart(2, '0').substring(0, 2);
        const reserved1 = String(data.reserved1 || '0').substring(0, 1);
        const weight = String(data.weight || '0000').padStart(4, '0').substring(0, 4);
        const reserved3 = String(data.reserved3 || '0').padStart(1, '0').substring(0, 1);
        const month = String(data.expireMonth || 0).padStart(2, '0').substring(0, 2);
        const day = String(data.expireDay || 0).padStart(2, '0').substring(0, 2);
        const barcode = String(data.productBarcode || '').padStart(7, '0').substring(0, 7);
        return 'Z' + staffId + discount + reserved1 + weight + reserved3 + month + day + barcode;
    }

    if (data.format === 'short') {
        const staffId = String(data.staffId || '000').padStart(3, '0').substring(0, 3);
        const discount = String(data.discount || 0).padStart(2, '0').substring(0, 2);
        const reserved1 = String(data.reserved1 || '0').substring(0, 1);
        const month = String(data.expireMonth || 0).padStart(2, '0').substring(0, 2);
        const day = String(data.expireDay || 0).padStart(2, '0').substring(0, 2);
        const reserved2 = String(data.reserved2 || '').padStart(2, '0').substring(0, 2);
        const barcode = String(data.productBarcode || '').padStart(7, '0').substring(0, 7);
        return 'Z' + staffId + discount + reserved1 + month + day + reserved2 + barcode;
    }

    const staffId = String(data.staffId || '000').padStart(3, '0').substring(0, 3);
    const discount = String(data.discount || 0).padStart(2, '0').substring(0, 2);
    const reserved1 = String(data.reserved1 || '0').substring(0, 1);
    const month = String(data.expireMonth || 0).padStart(2, '0').substring(0, 2);
    const day = String(data.expireDay || 0).padStart(2, '0').substring(0, 2);
    const reserved2 = String(data.reserved2 || '').padStart(2, '0').substring(0, 5);
    const barcode = String(data.productBarcode || '').padStart(13, '0').substring(0, 13);
    return 'Z' + staffId + discount + reserved1 + month + day + reserved2 + barcode;
}
