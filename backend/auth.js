const crypto = require('crypto');

function parseScryptHash(hashStr) {
  if (!hashStr || typeof hashStr !== 'string') return null;
  const parts = hashStr.split('$');
  if (parts.length < 3 || parts[0] !== 'scrypt') return null;
  const salt = Buffer.from(parts[1], 'hex');
  const hash = Buffer.from(parts[2], 'hex');
  if (!salt.length || !hash.length) return null;
  const N = parts[3] ? parseInt(parts[3]) : 16384;
  const r = parts[4] ? parseInt(parts[4]) : 8;
  const p = parts[5] ? parseInt(parts[5]) : 1;
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return null;
  return { salt, hash, N, r, p, keylen: hash.length };
}

function verifyPassword(input, plaintext, scryptMeta) {
  const inputStr = String(input == null ? '' : input);
  if (scryptMeta) {
    try {
      const derived = crypto.scryptSync(inputStr, scryptMeta.salt, scryptMeta.keylen,
        { N: scryptMeta.N, r: scryptMeta.r, p: scryptMeta.p });
      if (derived.length !== scryptMeta.hash.length) return false;
      return crypto.timingSafeEqual(derived, scryptMeta.hash);
    } catch (e) {
      return false;
    }
  }
  if (plaintext) {
    const key = crypto.randomBytes(32);
    const a = crypto.createHmac('sha256', key).update(inputStr).digest();
    const b = crypto.createHmac('sha256', key).update(plaintext).digest();
    return crypto.timingSafeEqual(a, b);
  }
  return false;
}

function createAuth(ADMIN_PASSWORD, ADMIN_PASSWORD_HASH, LOGIN_MAX_FAILS, LOGIN_LOCK_MS, SESSION_TTL) {
  const SCRYPT_META = parseScryptHash(ADMIN_PASSWORD_HASH);

  function hasAdminPassword() {
    return !!SCRYPT_META || !!ADMIN_PASSWORD;
  }

  const adminSessions = new Map();
  const MAX_SESSIONS = 100;

  const loginFailTracker = new Map();
  const MAX_LOGIN_TRACKER = 1000;

  function getClientFingerprint(req) {
    const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    return xff || req.connection?.remoteAddress || req.socket?.remoteAddress || 'unknown';
  }

  function checkLoginLock(ip) {
    const rec = loginFailTracker.get(ip);
    if (!rec) return { locked: false };
    if (rec.lockedUntil && rec.lockedUntil > Date.now()) {
      return { locked: true, retryAfter: Math.ceil((rec.lockedUntil - Date.now()) / 1000) };
    }
    return { locked: false };
  }

  function recordLoginFail(ip) {
    const now = Date.now();
    let rec = loginFailTracker.get(ip);
    if (!rec || (rec.lockedUntil && rec.lockedUntil < now)) {
      rec = { fails: 0, lockedUntil: 0, firstFailAt: now };
    }
    rec.fails += 1;
    rec.firstFailAt = rec.firstFailAt || now;
    if (rec.fails >= LOGIN_MAX_FAILS) {
      rec.lockedUntil = now + LOGIN_LOCK_MS;
      rec.fails = 0;
    }
    loginFailTracker.set(ip, rec);
    if (loginFailTracker.size > MAX_LOGIN_TRACKER) {
      const sorted = Array.from(loginFailTracker.entries()).sort((a, b) => a[1].firstFailAt - b[1].firstFailAt);
      for (let i = 0; i < sorted.length - MAX_LOGIN_TRACKER; i++) {
        loginFailTracker.delete(sorted[i][0]);
      }
    }
  }

  function clearLoginFails(ip) {
    loginFailTracker.delete(ip);
  }

  function cleanupLoginFails() {
    const now = Date.now();
    for (const [ip, rec] of loginFailTracker) {
      if ((!rec.lockedUntil || rec.lockedUntil < now) && rec.fails === 0) {
        loginFailTracker.delete(ip);
      } else if (rec.firstFailAt && now - rec.firstFailAt > 30 * 60 * 1000) {
        loginFailTracker.delete(ip);
      }
    }
  }
  setInterval(cleanupLoginFails, 60000);

  function generateToken() {
    return crypto.randomBytes(32).toString('hex');
  }

  function cleanupSessions() {
    const now = Date.now();
    for (const [token, sess] of adminSessions) {
      if (sess.expiresAt < now) {
        adminSessions.delete(token);
      }
    }
  }
  setInterval(cleanupSessions, 60000);

  function requireAdmin(req, res, next) {
    if (!hasAdminPassword()) {
      return res.status(503).json({ success: false, message: '服务端未配置管理口令（ADMIN_PASSWORD 或 ADMIN_PASSWORD_HASH）' });
    }
    const token = req.header('X-Admin-Token') || '';
    if (token) {
      const sess = adminSessions.get(token);
      if (!sess) {
        return res.status(401).json({ success: false, message: '会话不存在或已过期，请重新登录' });
      }
      if (sess.expiresAt < Date.now()) {
        adminSessions.delete(token);
        return res.status(401).json({ success: false, message: '会话已过期，请重新登录' });
      }
      sess.expiresAt = Date.now() + SESSION_TTL * 1000;
      req.adminToken = token;
      return next();
    }
    const provided = req.header('X-Admin-Password') || '';
    if (!provided) {
      return res.status(401).json({ success: false, message: '未提供管理口令或会话令牌' });
    }
    const ip = getClientFingerprint(req);
    const lock = checkLoginLock(ip);
    if (lock.locked) {
      return res.status(429).json({
        success: false,
        message: `登录尝试过多，已锁定，请 ${lock.retryAfter} 秒后重试`,
        retryAfter: lock.retryAfter
      });
    }
    if (verifyPassword(provided, ADMIN_PASSWORD, SCRYPT_META)) {
      clearLoginFails(ip);
      return next();
    }
    recordLoginFail(ip);
    return res.status(401).json({ success: false, message: '口令错误' });
  }

  function loginHandler(req, res) {
    if (!hasAdminPassword()) {
      return res.status(503).json({ success: false, message: '服务端未配置管理口令' });
    }
    const ip = getClientFingerprint(req);
    const lock = checkLoginLock(ip);
    if (lock.locked) {
      res.header('Retry-After', String(lock.retryAfter));
      return res.status(429).json({
        success: false,
        message: `登录失败次数过多，已锁定，请 ${lock.retryAfter} 秒后重试`,
        retryAfter: lock.retryAfter
      });
    }
    const password = (req.body && req.body.password) || req.header('X-Admin-Password') || '';
    if (verifyPassword(password, ADMIN_PASSWORD, SCRYPT_META)) {
      clearLoginFails(ip);
      cleanupSessions();
      if (adminSessions.size >= MAX_SESSIONS) {
        return res.status(503).json({
          success: false,
          message: '当前在线管理员数量已达上限，请稍后重试'
        });
      }
      const token = generateToken();
      const expiresAt = Date.now() + SESSION_TTL * 1000;
      adminSessions.set(token, { createdAt: Date.now(), expiresAt });
      return res.json({
        success: true,
        token,
        expiresAt,
        ttl: SESSION_TTL,
        message: '登录成功'
      });
    }
    recordLoginFail(ip);
    const rec = loginFailTracker.get(ip) || { fails: 1, lockedUntil: 0 };
    const remaining = Math.max(0, LOGIN_MAX_FAILS - rec.fails);
    return res.status(401).json({
      success: false,
      message: remaining > 0 ? `口令错误，剩余尝试次数 ${remaining} 次` : '口令错误',
      remaining
    });
  }

  function logoutHandler(req, res) {
    const token = req.header('X-Admin-Token') || '';
    if (token && adminSessions.has(token)) {
      adminSessions.delete(token);
      return res.json({ success: true, message: '已登出' });
    }
    return res.json({ success: true, message: '未登录或会话已过期' });
  }

  function sessionHandler(req, res) {
    const token = req.header('X-Admin-Token') || '';
    if (!token) {
      return res.json({ loggedIn: false });
    }
    const sess = adminSessions.get(token);
    if (!sess || sess.expiresAt < Date.now()) {
      if (sess) adminSessions.delete(token);
      return res.json({ loggedIn: false });
    }
    res.json({
      loggedIn: true,
      expiresAt: sess.expiresAt,
      remaining: Math.floor((sess.expiresAt - Date.now()) / 1000)
    });
  }

  return {
    hasAdminPassword,
    requireAdmin,
    loginHandler,
    logoutHandler,
    sessionHandler,
    SCRYPT_META,
    adminSessions,
    loginFailTracker,
    cleanupSessions
  };
}

module.exports = {
  createAuth,
  parseScryptHash,
  verifyPassword
};