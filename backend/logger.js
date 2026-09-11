const fs = require('fs');
const path = require('path');

const LOG_DIR = path.join(__dirname, 'logs');
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

function getLogDateStr(d) {
  const date = d || new Date();
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60000;
  return new Date(utcMs + 8 * 3600000).toISOString().split('T')[0];
}

function getLogFile(type, dateStr) {
  return path.join(LOG_DIR, `${type}-${dateStr}.log`);
}

function getClientIp(req) {
  const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.connection?.remoteAddress || req.socket?.remoteAddress || 'unknown';
}

const logStreams = new Map();

function getLogStream(type, dateStr) {
  const key = `${type}-${dateStr}`;
  let stream = logStreams.get(key);
  if (stream && !stream.destroyed && stream.writable) return stream;
  try {
    const logFile = getLogFile(type, dateStr);
    stream = fs.createWriteStream(logFile, { flags: 'a', encoding: 'utf-8' });
    stream.on('error', (err) => {
      console.error(`[logger] stream ${key} error:`, err.message);
      logStreams.delete(key);
      try { stream.destroy(); } catch (e) {}
    });
    logStreams.set(key, stream);
    return stream;
  } catch (err) {
    console.error(`[logger] 创建 stream ${key} 失败:`, err.message);
    return null;
  }
}

function cleanupLogStreams() {
  const today = getLogDateStr();
  for (const [key, stream] of logStreams) {
    const dashIdx = key.lastIndexOf('-');
    if (dashIdx < 0) continue;
    const dateStr = key.slice(dashIdx + 1);
    if (dateStr !== today) {
      try { stream.end(); } catch (e) {}
      logStreams.delete(key);
    }
  }
}
setInterval(cleanupLogStreams, 3600000);

process.on('SIGINT', () => {
  for (const [, stream] of logStreams) {
    try { stream.end(); } catch (e) {}
  }
  process.exit(0);
});
process.on('SIGTERM', () => {
  for (const [, stream] of logStreams) {
    try { stream.end(); } catch (e) {}
  }
  process.exit(0);
});

function writeLog(type, data) {
  try {
    const dateStr = getLogDateStr();
    const stream = getLogStream(type, dateStr);
    if (!stream) return false;
    const logEntry = JSON.stringify({
      time: new Date().toISOString(),
      ...data
    });
    return stream.write(logEntry + '\n');
  } catch (err) {
    console.error('[logger] 写入失败:', err.message);
    return false;
  }
}

function logAccess(req, res, duration) {
  const pathStr = req.originalUrl || req.url || '';
  if (pathStr.startsWith('/logs') || pathStr.endsWith('.ico') ||
      pathStr.endsWith('.css') || pathStr.endsWith('.js') ||
      pathStr.endsWith('.png') || pathStr.endsWith('.jpg') ||
      pathStr.endsWith('.svg')) {
    return;
  }
  writeLog('access', {
    type: 'access',
    method: req.method,
    path: pathStr,
    status: res.statusCode,
    duration: duration || 0,
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'] || ''
  });
}

function logAction(req, action, target, detail) {
  writeLog('action', {
    type: 'action',
    action: action,
    target: target,
    detail: detail || {},
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'] || ''
  });
}

function logError(req, err, context) {
  writeLog('error', {
    type: 'error',
    message: err.message || String(err),
    stack: err.stack || '',
    path: (req && (req.originalUrl || req.url)) || '',
    method: (req && req.method) || '',
    context: context || {},
    ip: req ? getClientIp(req) : '',
    userAgent: (req && req.headers['user-agent']) || ''
  });
}

function readLogs(type, dateStr, options, callback) {
  const logFile = getLogFile(type, dateStr);
  if (!fs.existsSync(logFile)) {
    return callback(null, { total: 0, records: [], page: options.page, pageSize: options.pageSize });
  }

  const keyword = (options.keyword || '').trim().toLowerCase();
  const page = Math.max(1, parseInt(options.page) || 1);
  const pageSize = Math.max(1, Math.min(200, parseInt(options.pageSize) || 50));
  const MAX_RECORDS = 20000;

  const readline = require('readline');
  const rl = readline.createInterface({
    input: fs.createReadStream(logFile),
    crlfDelay: Infinity
  });

  const records = [];
  let skipped = 0;

  rl.on('line', (line) => {
    if (records.length >= MAX_RECORDS) {
      rl.close();
      return;
    }
    if (!line.trim()) return;
    try {
      const record = JSON.parse(line);
      if (!keyword) {
        records.push(record);
      } else {
        // 先匹配常用字段，避免每次都把 detail 大对象也 stringify
        let ok = false;
        const commonFields = [
          record.type, record.method, record.path, record.action, record.target,
          record.message, record.status, record.ip, record.userAgent, record.user
        ];
        for (let i = 0; i < commonFields.length; i++) {
          const f = commonFields[i];
          if (typeof f === 'string' && f.toLowerCase().includes(keyword)) {
            ok = true; break;
          } else if (typeof f === 'number' && String(f).toLowerCase().includes(keyword)) {
            ok = true; break;
          }
        }
        if (!ok && record.detail && typeof record.detail === 'object') {
          try {
            const d = record.detail;
            const check = [
              d.mode, d.file, d.barcode, d.code, d.snapshotFile, d.savedSnapshot,
              d.reason, d.message, d.added, d.updated, d.skipped, d.blacklisted,
              d.preserved, d.importCount, d.previousCount, d.newCount, d.target,
              d.action, d.items, d.user, d.username, d.tokenId, d.endpoint,
              d.resetItems, d.from, d.to, d.category
            ];
            for (let i = 0; i < check.length; i++) {
              const f = check[i];
              if (typeof f === 'string' && f.toLowerCase().includes(keyword)) {
                ok = true; break;
              } else if (typeof f === 'number' && String(f).toLowerCase().includes(keyword)) {
                ok = true; break;
              } else if (Array.isArray(f) && f.some(x => typeof x === 'string' && x.toLowerCase().includes(keyword))) {
                ok = true; break;
              }
            }
          } catch (e) { /* 忽略 detail 遍历异常 */ }
        }
        if (!ok) {
          // 兜底：小概率才走全文 JSON 拼接匹配（自定义 detail 结构）
          if (JSON.stringify(record).toLowerCase().includes(keyword)) ok = true;
        }
        if (ok) records.push(record);
      }
    } catch (e) {
      skipped++;
    }
  });

  rl.on('close', () => {
    records.reverse();
    const total = records.length;
    const start = (page - 1) * pageSize;
    const pageData = records.slice(start, start + pageSize);

    callback(null, {
      total,
      records: pageData,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      truncated: records.length >= MAX_RECORDS,
      skipped
    });
  });

  rl.on('error', (err) => {
    console.error('[logger] 读取失败:', err.message);
    callback(null, { total: 0, records: [], page: 1, pageSize: 50, totalPages: 0, error: err.message });
  });
}

function getLogDates(type) {
  try {
    const prefix = `${type}-`;
    const files = fs.readdirSync(LOG_DIR).filter(f => f.startsWith(prefix) && f.endsWith('.log'));
    const dates = files.map(f => f.slice(prefix.length, -4)).sort((a, b) => b.localeCompare(a));
    return dates;
  } catch (err) {
    console.error('[logger] 获取日期列表失败:', err.message);
    return [];
  }
}

const LOG_RETENTION_DAYS = parseInt(process.env.LOG_RETENTION_DAYS) || 30;

function cleanupOldLogs() {
  try {
    if (!fs.existsSync(LOG_DIR)) return;
    const files = fs.readdirSync(LOG_DIR);
    const now = new Date();
    const utcMs = now.getTime() + now.getTimezoneOffset() * 60000;
    const beijingNow = new Date(utcMs + 8 * 3600000);
    const cutoff = new Date(beijingNow.getTime() - LOG_RETENTION_DAYS * 86400000);
    const cutoffStr = getLogDateStr(cutoff);
    let cleaned = 0;
    for (const file of files) {
      const m = file.match(/-(\d{4}-\d{2}-\d{2})\.log$/);
      if (m && m[1] < cutoffStr) {
        try {
          fs.unlinkSync(path.join(LOG_DIR, file));
          cleaned++;
        } catch (e) {}
      }
    }
    if (cleaned > 0) {
      console.log(`[logger] 已清理 ${cleaned} 个过期日志文件`);
    }
  } catch (err) {
    console.error('[logger] 清理失败:', err.message);
  }
}

module.exports = {
  logAccess,
  logAction,
  logError,
  readLogs,
  getLogDates,
  getLogDateStr,
  getClientIp,
  cleanupOldLogs,
  LOG_RETENTION_DAYS
};