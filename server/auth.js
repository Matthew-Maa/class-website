/**
 * 鉴权层：基于 Cookie + Session 表。
 * 登录方式：姓名 + 学号（默认密码=学号，可在个人主页修改）。
 */
const crypto = require('crypto');
const { db, verifyPassword } = require('./db');

const COOKIE_NAME = 'classsite_sid';
const SESSION_DAYS = 30;

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5);
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .run(token, userId, expires.toISOString());
  return token;
}

function destroySession(token) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}

/**
 * 让某个人的所有会话立即失效（2026-11-20，对应渗透测试 F4）
 *
 * 用途：改密码 / 管理员重置密码之后调用。
 * 为什么必须做：原来的问题是「密码改了，但之前登着的设备还能继续用」——
 * 攻击者偷到一个 session 之后，受害者改密码也赶不走他，改密码形同虚设。
 *
 * @param {number} userId
 * @param {string} [keepToken] 保留这一个（本人改密时保留自己当前会话，免得自己被踢下线）
 * @returns {number} 踢掉了几个会话
 */
function killSessionsOf(userId, keepToken) {
  if (!userId) return 0;
  const info = keepToken
    ? db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(userId, keepToken)
    : db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  return info.changes || 0;
}

function userFromToken(token) {
  if (!token) return null;
  const row = db.prepare(
    `SELECT s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`
  ).get(token);
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  delete row.expires_at;
  return row;
}

/**
 * 给「姓名不存在」的情况做一次等成本校验用的假账。
 * 长度与真实哈希/盐一致，保证 scrypt 的计算量和正常账号一样。
 */
const FAKE_HASH = '0'.repeat(128);
const FAKE_SALT = '0'.repeat(32);

/**
 * 登录校验：姓名 + 密码（默认密码为学号）
 *
 * 2026-11-10 同学报告后修：原来「姓名不存在」和「密码错误」返回不同文案，
 * 等于给了一个免费接口去试出班里有哪些人。现在两种情况一律回同一句话；
 * 不存在的姓名也照样跑一遍密码校验，避免靠响应快慢再区分一次。
 */
function login(name, password) {
  const user = db.prepare('SELECT * FROM users WHERE name = ?').get(String(name || '').trim());
  const raw = String(password == null ? '' : password);
  const pw = raw.trim();
  if (!user) {
    verifyPassword(pw, FAKE_HASH, FAKE_SALT);
    return { error: '姓名或密码不正确' };
  }
  let ok = verifyPassword(pw, user.password_hash, user.password_salt);
  // 去空格不通过时，再按原样试一次。
  // 2026-11-19 之前改过的密码可能把末尾空格算进了哈希，这类账号按原样输入（带空格）还能进，
  // 至少不会因为一个空格彻底锁死。
  if (!ok && pw !== raw) ok = verifyPassword(raw, user.password_hash, user.password_salt);
  if (!ok) return { error: '姓名或密码不正确' };
  return { user };
}

/* -------------------------- Express 中间件 -------------------------- */
/**
 * 挂载当前登录用户。token 来源（按优先级）：
 *   1) Cookie `classsite_sid`   —— 网页端
 *   2) 请求头 `x-session-token` —— 微信小程序等原生客户端（不便携带 httpOnly Cookie）
 * 两者共用同一张 sessions 表与同一套过期逻辑，互不影响。
 */
function attachUser(req, res, next) {
  const token = (req.cookies ? req.cookies[COOKIE_NAME] : null)
    || req.get('x-session-token')
    || null;
  req.user = userFromToken(token);
  req.token = token;
  next();
}

function requireLogin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录', needLogin: true });
  next();
}

function isAdmin(user) {
  return user && (user.role === 'admin' || user.role === 'superadmin');
}
function isSuperAdmin(user) {
  return user && user.role === 'superadmin';
}
function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录', needLogin: true });
  if (!isAdmin(req.user)) return res.status(403).json({ error: '需要管理员权限' });
  next();
}
function requireSuperAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: '请先登录', needLogin: true });
  if (!isSuperAdmin(req.user)) return res.status(403).json({ error: '需要最高管理员权限' });
  next();
}

/** 判断用户是否处于禁言状态 */
function isMuted(user) {
  if (!user || !user.muted_until) return false;
  return new Date(user.muted_until) > new Date();
}

/**
 * remember=true  → 30 天持久 Cookie（换天 / 重开浏览器都还登着）
 * remember=false → 会话 Cookie（关掉浏览器就失效，适合机房 / 公用电脑）
 * 两种情况服务端都用同一张 sessions 表，只是浏览器保存 Cookie 的时长不同。
 */
function setCookie(res, token, remember = true, req = null) {
  const opt = { httpOnly: true, sameSite: 'lax' };
  // 经 https 隧道 / 反代对外时，Cookie 只在加密连接里发送。
  // req.secure 由 Express 按 trust proxy=1 算出，普通 http 局域网访问不受影响。
  if (req && req.secure) opt.secure = true;
  if (remember) opt.maxAge = SESSION_DAYS * 864e5;
  res.cookie(COOKIE_NAME, token, opt);
}
function clearCookie(res) {
  res.clearCookie(COOKIE_NAME);
}

module.exports = {
  COOKIE_NAME, createSession, destroySession, killSessionsOf, userFromToken, login,
  attachUser, requireLogin, requireAdmin, requireSuperAdmin,
  isAdmin, isSuperAdmin, isMuted, setCookie, clearCookie
};
