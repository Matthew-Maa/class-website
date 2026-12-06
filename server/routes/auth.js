const express = require('express');
const router = express.Router();
const { db, hashPassword, normalizePassword } = require('../db');
const auth = require('../auth');
const B = require('../birthday');
const security = require('../security');
const mask = require('../mask');
const { maskSid } = mask;   /* 单人页直接用 maskSid，别写成裸函数名 */

/** 公开用户字段（不泄露密码） */
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, student_id: u.student_id, role: u.role,
    gender: u.gender, political: u.political, birthday: u.birthday,
    birthday_hidden: u.birthday_hidden ? 1 : 0,
    hometown: u.hometown, hobbies: u.hobbies, signature: u.signature,
    avatar: u.avatar, bio: u.bio, contact: u.contact,
    theme: u.theme || 'auto', accent: u.accent || 'blue', density: u.density || 'comfortable',
    click_effects: u.click_effects || '', remind_enabled: u.remind_enabled === 0 ? 0 : 1,
    muted_until: u.muted_until, muted_reason: u.muted_reason,
    created_at: u.created_at
  };
}

/* ------------------------------------------------------------------ */
/* 生日工具（统一放在 server/birthday.js，此处仅做别名，避免两处各写一套） */
/* ------------------------------------------------------------------ */
const parseMD = B.parseMD;
const mdOnly = B.mdOf;
const startOfToday = B.startOfToday;
const daysUntilBirthday = B.daysUntilBirthday;

// 允许的个性化取值
const THEMES = ['auto', 'light', 'dark'];
const ACCENTS = ['blue', 'violet', 'teal', 'rose', 'amber'];
const DENSITIES = ['comfortable', 'compact'];
const EFFECTS = ['', 'on', 'off'];       // ''=跟随站点设置

// 登录
router.post('/login', (req, res) => {
  const { name, password } = req.body || {};
  const r = auth.login(name, password);
  security.noteLoginResult(req, !r.error);
  if (r.error) return res.status(400).json({ error: r.error });
  // 会话固定防护：这次请求若带着旧 token，先作废再发新的
  if (req.token) auth.destroySession(req.token);
  const token = auth.createSession(r.user.id);
  // 登录页「记住我」默认勾上；明确传 false 才下发会话 Cookie（关浏览器即失效）
  const remember = !(req.body && (req.body.remember === false || req.body.remember === '0' || req.body.remember === 0));
  auth.setCookie(res, token, remember, req);
  // 顺手记一次登录 IP 与粗略归属地（不阻塞、失败不影响登录，详见 server/login_trace.js）
  try { require('../login_trace').noteLogin(req, r.user); } catch (e) { /* 忽略 */ }
  // 第 9 条：默认密码=学号，第一次登录后提醒改密码。登录响应里带一个标记，
  // 前端弹一次窗；标记成「已提示」存在用户行上，不会每次登录都烦人。
  const wantPwdTip = Number(r.user.pwd_tip_done || 0) === 0;
  if (wantPwdTip) {
    try { db.prepare('UPDATE users SET pwd_tip_done = 1 WHERE id = ?').run(r.user.id); } catch (e) { /* 忽略 */ }
  }
  // 原生客户端（微信小程序等）拿不到 httpOnly Cookie，需显式声明 x-client: miniprogram 才回传 token；
  // 网页端保持原样（只下发 Cookie），不降低安全性。
  const wantsToken = req.get('x-client') === 'miniprogram'
    || (req.body && req.body.client === 'miniprogram');
  const payload = { user: publicUser(r.user), pwdTip: wantPwdTip };
  res.json(wantsToken ? { ...payload, token } : payload);
});

// 退出
router.post('/logout', (req, res) => {
  auth.destroySession(req.token);
  auth.clearCookie(res);
  res.json({ ok: true });
});

// 当前登录用户
router.get('/me', (req, res) => {
  if (!req.user) return res.json({ user: null });
  res.json({ user: publicUser(req.user) });
});

// 修改自己的资料
router.put('/profile', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  /*
    ★ 2026-11-20 服务端校验头像（渗透测试 F1，严重）
      前端那个 XSS 已经修了（不再拼内联 JS），但**只修前端不够**：
      任何能发 PUT 请求的人都能往 avatar 里塞任意字符串，
      将来某处再出现一个拼字符串的渲染，同样的洞就回来了。
      所以在这一层就把 avatar 锁成「站内上传路径 + 图片扩展名」。
  */
  if ('avatar' in f) {
    const av = String(f.avatar ?? '').trim();
    if (av) {
      /*
        只允许：/uploads/... 或 http(s) 图片地址，且必须以图片扩展名结尾。
        明确拒绝：空以外的任何带引号、尖括号、javascript: 的串。
        注意不要用「黑名单过滤字符」的思路 —— 那永远漏；
        这里是白名单：形态对不上就直接不存。
        ★ 另外必须显式拒绝 `..`：`/uploads/../../server/a.jpg` 形态上是合法的
          （字符都在 [\w\-./] 里），但它是路径穿越，不该被当成头像。
      */
      const okShape = !av.includes('..') && (
        /^\/uploads\/[\w\-./]+\.(jpe?g|png|gif|webp|bmp|avif)$/i.test(av) ||
        /^https?:\/\/[\w\-.:@%/?=&~+]+\.(jpe?g|png|gif|webp|bmp|avif)(\?[^"'<>]*)?$/i.test(av)
      );
      if (!okShape) {
        return res.status(400).json({ error: '头像地址不合法，请用站内上传的图片' });
      }
    }
  }
  const allow = ['gender', 'political', 'hometown', 'hobbies', 'signature', 'avatar', 'bio', 'contact'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(String(f[k] ?? '')); }
  // 生日单独规范化：统一存 'YYYY-MM-DD'，非法日期直接拒绝，避免生日榜漏人
  if ('birthday' in f) {
    const norm = B.normalizeBirthday(f.birthday);
    if (norm === null) return res.status(400).json({ error: '生日格式不对，请填 YYYY-MM-DD（年份不晚于今年）' });
    sets.push('birthday = ?'); vals.push(norm);
  }
  const birthdayChanged = ('birthday' in f) || ('birthday_hidden' in f);
  // 隐私开关：是否在「近期生日」中隐藏自己
  if ('birthday_hidden' in f) { sets.push('birthday_hidden = ?'); vals.push(f.birthday_hidden ? 1 : 0); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.user.id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  // 生日改了 / 改成隐藏后，今天已生成的祝福不该继续挂着
  if (birthdayChanged) B.syncBirthdayChange(u.id, u.birthday, u.birthday_hidden);
  res.json({ ok: true, user: publicUser(u) });
});

// 修改密码
router.put('/password', auth.requireLogin, (req, res) => {
  const { oldPassword } = req.body || {};
  // 前后空格一律去掉：登录那边会 trim，这里必须一样，否则「末尾带个空格」会把账号锁死
  const newPassword = normalizePassword((req.body || {}).newPassword);
  if (!newPassword || newPassword.length < 4)
    return res.status(400).json({ error: '新密码至少 4 位' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!auth.login(u.name, oldPassword).user)
    return res.status(400).json({ error: '原密码不正确' });
  const { hash, salt } = hashPassword(newPassword);
  db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, u.id);
  /*
    2026-11-20 改密之后把**其它设备**上的会话踢掉。
    原来的问题：改了密码，之前登着的设备还能继续用 —— 改了等于没改。
    保留当前这一个（就是本人正在用的这台），免得一改密码把自己也挤下线。

    ★ 取当前会话必须从 req.cookies 里拿：
      `req.get('classsite_sid')` 读的是**请求头**，而 session 是放在 Cookie 里的，
      用它只会得到空字符串 —— 于是 keepToken 为空，等于把**自己这个**也踢了，
      表现为「刚改完密码，下一次请求就 401」。（实测踩到：改密测试从 400 变 401。）
  */
  let killed = 0;
  try {
    const me = (req.cookies && req.cookies[auth.COOKIE_NAME]) || req.get('x-session-token') || '';
    killed = auth.killSessionsOf(u.id, me);
  } catch (e) { /* 忽略：踢会话失败不影响改密本身 */ }
  res.json({ ok: true, killed });
});

// 保存个性化偏好（主题 / 强调色 / 界面密度），跟随账号跨设备生效
router.put('/preferences', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const sets = [], vals = [];
  if (f.theme !== undefined) {
    if (!THEMES.includes(f.theme)) return res.status(400).json({ error: '非法主题' });
    sets.push('theme = ?'); vals.push(f.theme);
  }
  if (f.accent !== undefined) {
    if (!ACCENTS.includes(f.accent)) return res.status(400).json({ error: '非法强调色' });
    sets.push('accent = ?'); vals.push(f.accent);
  }
  if (f.density !== undefined) {
    if (!DENSITIES.includes(f.density)) return res.status(400).json({ error: '非法密度' });
    sets.push('density = ?'); vals.push(f.density);
  }
  if (f.click_effects !== undefined) {
    if (!EFFECTS.includes(f.click_effects)) return res.status(400).json({ error: '非法的特效设置' });
    sets.push('click_effects = ?'); vals.push(f.click_effects);
  }
  if (f.remind_enabled !== undefined) {
    sets.push('remind_enabled = ?'); vals.push(f.remind_enabled ? 1 : 0);
  }
  if (!sets.length) return res.json({ ok: true, user: publicUser(req.user) });
  vals.push(req.user.id);
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  res.json({ ok: true, user: publicUser(u) });
});

// 全部成员（用于 @、选择接收人、展示）
router.get('/users', auth.requireLogin, (req, res) => {
  const rows = db.prepare(
    'SELECT id, name, student_id, role, gender, signature, avatar, hobbies FROM users ORDER BY student_id'
  ).all();
  /*
    2026-11-20 上线前体检发现：这里原来把**全班完整学号**返回给任何登录用户。
    而「初始密码 = 学号」是本站设计 ⇒ 任何一个同学拿到别人的学号，
    就能直接登录别人的账号（实测这条链成立）。管理员保留完整学号（后台点名要用），
    普通成员只看到后 3 位（前端本来就只用后 3 位做区分）。
  */
  res.json({ users: mask.maskRows(rows, auth.isAdmin(req.user)) });
});

// 近期生日（未来 30 天，含今天）—— 只返回姓名 + 月-日，绝不返回出生年份/年龄
router.get('/birthdays', auth.requireLogin, (req, res) => {
  const board = db.prepare("SELECT value FROM settings WHERE key = 'birthday_board'").get();
  if (board && board.value === 'off') return res.json({ enabled: false, items: [] });

  const days = Math.max(1, Math.min(366, Number(req.query.days) || 30));
  const today = startOfToday();
  const rows = db.prepare(
    "SELECT id, name, avatar, birthday FROM users WHERE birthday != '' AND IFNULL(birthday_hidden, 0) = 0"
  ).all();

  const items = [];
  for (const r of rows) {
    const md = parseMD(r.birthday);
    if (!md) continue;
    const n = daysUntilBirthday(md, today);
    if (n < 0 || n > days) continue;
    items.push({
      id: r.id,
      name: r.name,
      avatar: r.avatar || '',
      md: `${String(md.m).padStart(2, '0')}-${String(md.d).padStart(2, '0')}`,
      days: n,
      is_today: n === 0
    });
  }
  items.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name, 'zh'));
  res.json({ enabled: true, window_days: days, items });
});

// 某个成员的公开主页
router.get('/users/:id', auth.requireLogin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const stats = {
    posts: db.prepare("SELECT COUNT(*) c FROM forum_posts WHERE author_id = ? AND status = 'normal'").get(u.id).c,
    replies: db.prepare("SELECT COUNT(*) c FROM forum_replies WHERE author_id = ? AND status = 'normal'").get(u.id).c,
    works: db.prepare("SELECT COUNT(*) c FROM works WHERE author_id = ? AND status != 'banned'").get(u.id).c,
    repos: db.prepare('SELECT COUNT(*) c FROM repos WHERE author_id = ?').get(u.id).c
  };
  const pub = publicUser(u);
  // 隐私：别人的生日只给「月-日」；自己设了隐藏则对外完全不显示。出生年份一律不外传。
  if (!req.user || req.user.id !== u.id) {
    pub.birthday = pub.birthday_hidden ? '' : mdOnly(pub.birthday);
    delete pub.birthday_hidden;
    /*
      ★ 2026-11-20 修（渗透测试 F2，高）
        列表接口 /auth/users 早就打了码，这里**单人页漏了** ——
        任何登录用户 GET /api/auth/users/<别人的id> 就能拿到完整学号，
        而学号 = 初始密码。列表堵住了、单人页开着，等于白堵。
        规则和列表一致：管理员看完整，其他人看后 3 位。
    */
    if (!auth.isAdmin(req.user)) pub.student_id = maskSid(pub.student_id);
  }
  res.json({ user: pub, stats });
});

module.exports = { router, publicUser };
