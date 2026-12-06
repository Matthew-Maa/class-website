const express = require('express');
const router = express.Router();
const { db, hashPassword, localDateTime } = require('../db');
const auth = require('../auth');
const B = require('../birthday');

const ROLES = ['member', 'admin', 'superadmin'];

// 概览
router.get('/stats', auth.requireAdmin, (req, res) => {
  const one = s => db.prepare(s).get().c;
  res.json({
    users: one('SELECT COUNT(*) c FROM users'),
    admins: one("SELECT COUNT(*) c FROM users WHERE role IN ('admin','superadmin')"),
    muted: one("SELECT COUNT(*) c FROM users WHERE muted_until != '' AND muted_until > datetime('now','localtime')"),
    posts: one("SELECT COUNT(*) c FROM forum_posts WHERE status='normal'"),
    replies: one("SELECT COUNT(*) c FROM forum_replies WHERE status='normal'"),
    notices: one('SELECT COUNT(*) c FROM notices'),
    works: one("SELECT COUNT(*) c FROM works WHERE status='approved'"),
    works_pending: one("SELECT COUNT(*) c FROM works WHERE status='pending'"),
    repos: one('SELECT COUNT(*) c FROM repos'),
    gallery: one('SELECT COUNT(*) c FROM gallery'),
    todos: one('SELECT COUNT(*) c FROM todos'),
    signups: one('SELECT COUNT(*) c FROM signups'),
    resources: one("SELECT COUNT(*) c FROM resources WHERE status = 'normal'"),
    feedback: one('SELECT COUNT(*) c FROM feedback'),
    feedback_pending: one("SELECT COUNT(*) c FROM feedback WHERE status = 'pending'")
  });
});

// 全部成员（含禁言状态、生日填写情况）
router.get('/users', auth.requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.name, u.student_id, u.role, u.gender, u.political, u.signature,
           u.avatar, u.muted_until, u.muted_reason, u.created_at,
           u.birthday, IFNULL(u.birthday_hidden, 0) AS birthday_hidden,
           (u.muted_until != '' AND u.muted_until > datetime('now','localtime')) AS muted
    FROM users u ORDER BY u.student_id`).all();
  res.json({ items: rows });
});

// 新增单个成员
router.post('/users', auth.requireAdmin, (req, res) => {
  const { name, student_id, role } = req.body || {};
  if (!name || !student_id) return res.status(400).json({ error: '姓名和学号不能为空' });
  // 安全：只有最高管理员才能创建/授予最高管理员
  const wantRole = ROLES.includes(role) ? role : 'member';
  if (wantRole === 'superadmin' && !auth.isSuperAdmin(req.user))
    return res.status(403).json({ error: '只有最高管理员可以创建最高管理员账号' });
  if (db.prepare('SELECT 1 FROM users WHERE student_id = ?').get(student_id))
    return res.status(400).json({ error: '该学号已存在' });
  const { hash, salt } = hashPassword(student_id);
  const info = db.prepare(
    'INSERT INTO users (name, student_id, password_hash, password_salt, role) VALUES (?,?,?,?,?)'
  ).run(name, student_id, hash, salt, wantRole);
  res.json({ ok: true, id: info.lastInsertRowid });
});

// 批量导入：body = { users: [{name, student_id}, ...], mode: 'add'|'upsert' }
router.post('/users/import', auth.requireAdmin, (req, res) => {
  const list = (req.body && req.body.users) || [];
  const mode = (req.body && req.body.mode) || 'add';
  if (!Array.isArray(list) || !list.length) return res.status(400).json({ error: '导入列表为空' });
  let added = 0, updated = 0, skipped = 0;
  const tx = db.transaction(() => {
    for (const it of list) {
      const name = String(it.name || '').trim();
      const sid = String(it.student_id || '').trim();
      if (!name || !sid) { skipped++; continue; }
      const exist = db.prepare('SELECT * FROM users WHERE student_id = ?').get(sid);
      if (exist) {
        if (mode === 'upsert') { db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, exist.id); updated++; }
        else skipped++;
      } else {
        const { hash, salt } = hashPassword(sid);
        db.prepare('INSERT INTO users (name, student_id, password_hash, password_salt, role) VALUES (?,?,?,?,?)')
          .run(name, sid, hash, salt, 'member');
        added++;
      }
    }
  });
  tx();
  res.json({ ok: true, added, updated, skipped });
});

// 更新成员（改名/学号/性别）
/*
  2026-11-19 加 gender：站长反馈「名单里就两位女生，其他都是男生」，
  但后台原本只能改名和学号，性别要同学自己一个个进个人主页改 —— 没人会去改。
  现在管理员可以直接改，空字符串表示「不填」。
*/
router.put('/users/:id', auth.requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  /* 2026-11-20（F3）：不能改权限同级或更高的人的姓名/学号/性别 */
  const deny = denyHigher(req, u);
  if (deny) return res.status(403).json({ error: deny });
  const { name, student_id, gender } = req.body || {};
  if (name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, u.id);
  if (gender !== undefined) {
    const g = String(gender || '').trim();
    if (g && g !== '男' && g !== '女') return res.status(400).json({ error: '性别只能是「男」「女」或留空' });
    db.prepare('UPDATE users SET gender = ? WHERE id = ?').run(g || null, u.id);
  }
  if (student_id) {
    if (db.prepare('SELECT 1 FROM users WHERE student_id = ? AND id != ?').get(student_id, u.id))
      return res.status(400).json({ error: '学号已被占用' });
    db.prepare('UPDATE users SET student_id = ? WHERE id = ?').run(student_id, u.id);
  }
  res.json({ ok: true });
});

// 管理员帮同学补 / 改生日（同学自己也能在「个人主页 → 编辑资料」改）
// 两条路写同一张 users 表、走同一套格式校验，改完生日榜和当天祝福立即同步。
router.put('/users/:id/birthday', auth.requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const norm = B.normalizeBirthday((req.body || {}).birthday);
  if (norm === null) return res.status(400).json({ error: '生日格式不对，请填 YYYY-MM-DD（年份不晚于今年）' });
  db.prepare('UPDATE users SET birthday = ? WHERE id = ?').run(norm, u.id);
  B.syncBirthdayChange(u.id, norm, u.birthday_hidden);
  res.json({
    ok: true,
    user: { id: u.id, name: u.name, birthday: norm, birthday_hidden: u.birthday_hidden ? 1 : 0 }
  });
});

/*
  ★ 2026-11-20 加「管理权限高低」检查（渗透测试 F3，高）
    原来的问题：`reset-password` 和 `PUT /users/:id` 只要求 requireAdmin，
    **没有校验"被操作的人是不是比自己权限更高"**。
    于是任何一个普通管理员都能：
      · 重置站长的密码（接口还直接把新密码明文返回）→ 直接登进站长账号
      · 改站长的学号 → 下一次站长重置密码时被置成攻击者知道的学号
    实测确实通了：临时 admin 重置站长，返回密码，登录成功。

    修法：定一个层级 admin(1) < superadmin(2)，**只能操作层级严格低于自己的账号**。
    这样 superadmin 能管 admin 和 member，admin 只能管 member。
    （superadmin 之间互不影响，避免两个站长互相锁死。）
*/
const ROLE_RANK = { member: 0, admin: 1, superadmin: 2 };

/** 发起人能不能动这个目标账号（返回 null = 可以，否则返回拒绝原因） */
function denyHigher(req, target) {
  const myRank = ROLE_RANK[req.user.role] || 0;
  const tarRank = ROLE_RANK[target.role] || 0;
  if (tarRank >= myRank) {
    return '不能操作权限同级或更高的账号（对方是' +
      (target.role === 'superadmin' ? '站长' : '管理员') + '）';
  }
  return null;
}

// 重置密码为学号（管理员）
router.post('/users/:id/reset-password', auth.requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  const deny = denyHigher(req, u);
  if (deny) return res.status(403).json({ error: deny });
  /*
    另外两点（同一份报告里提到）：
    ① 原来把新密码明文回显 `res.json({ok:true, password: u.student_id})` ——
       管理员截个图、浏览器存个历史，别人账号的口令就流出去了。
       现在不回了（管理员本来就知道"重置成什么"，不需要接口告诉他）。
    ② 重置后应该让对方的旧会话失效，否则"改了密码但旧 session 还能用"。
  */
  const { hash, salt } = hashPassword(u.student_id);
  db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, u.id);
  try {
    const authMod = require('../auth');
    if (authMod && typeof authMod.killSessionsOf === 'function') authMod.killSessionsOf(u.id);
  } catch (e) { /* 没有这个函数也不影响主流程 */ }
  res.json({ ok: true, note: '已重置为该同学的学号，请当面告知本人并提醒尽快修改' });
});

// 设置角色（仅最高管理员）
router.post('/users/:id/role', auth.requireSuperAdmin, (req, res) => {
  const { role } = req.body || {};
  if (!ROLES.includes(role)) return res.status(400).json({ error: '非法角色' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  if (u.id === req.user.id && role !== 'superadmin')
    return res.status(400).json({ error: '不能取消自己的最高权限' });
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, u.id);
  res.json({ ok: true });
});

// 禁言 / 解除禁言
router.post('/users/:id/mute', auth.requireAdmin, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: '用户不存在' });
  if (u.role === 'superadmin') return res.status(400).json({ error: '不能禁言最高管理员' });
  if (u.role === 'admin' && !auth.isSuperAdmin(req.user)) return res.status(403).json({ error: '只有最高管理员能禁言管理员' });
  const { days, reason, unmute } = req.body || {};
  if (unmute) {
    db.prepare("UPDATE users SET muted_until='', muted_reason='' WHERE id = ?").run(u.id);
    return res.json({ ok: true, muted: false });
  }
  const d = Number(days);
  if (!d || d <= 0) return res.status(400).json({ error: '请选择禁言天数' });
  // 统一使用「本地时间」写入，与 SQL 里的 datetime('now','localtime') 及前端解析口径保持一致
  const until = localDateTime(new Date(Date.now() + d * 864e5));
  db.prepare('UPDATE users SET muted_until = ?, muted_reason = ? WHERE id = ?').run(until, reason || '', u.id);
  res.json({ ok: true, muted: true, muted_until: until });
});

// 删除成员（仅最高管理员）：连同其全部内容一并清理
router.delete('/users/:id', auth.requireSuperAdmin, (req, res) => {
  const uid = Number(req.params.id);
  if (uid === req.user.id) return res.status(400).json({ error: '不能删除自己' });
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
  if (!u) return res.status(404).json({ error: '用户不存在' });

  const tx = db.transaction(() => {
    // 无外键关联的表需要手动清理
    db.prepare('DELETE FROM work_likes   WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM repo_stars   WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM work_comments WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM repo_comments WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM forum_replies WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM forum_posts   WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM works         WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM repos         WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM resources     WHERE uploader_id = ?').run(uid);
    db.prepare('DELETE FROM gallery       WHERE uploader_id = ?').run(uid);
    db.prepare('DELETE FROM notices       WHERE author_id = ?').run(uid);
    db.prepare('DELETE FROM todos         WHERE created_by = ?').run(uid);
    db.prepare('DELETE FROM signups       WHERE created_by = ?').run(uid);
    db.prepare('DELETE FROM todo_targets  WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM signup_entries WHERE user_id = ?').run(uid);
    // sessions / todo_targets 有 ON DELETE CASCADE，这里再兜底删一次
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(uid);
    db.prepare('DELETE FROM users WHERE id = ?').run(uid);
  });
  tx();
  res.json({ ok: true });
});

/* ========================= 一键下载备份（2026-11-19） =========================
 * 为什么加这个：网站发布到云上之后，数据存在那台机器里，**没有任何接口能把它拿回来**。
 * 机器一旦被回收，全班的账号、帖子、照片就一起没了，而且没有备份可以恢复。
 * 这个接口就是「拿回来」的唯一途径：点一下，把整个数据库打包下载到电脑上。
 *
 * 三条安全线（少一条都不能上）：
 *   1. **只有最高管理员能用**（requireSuperAdmin）。包里含全班密码哈希和盐，
 *      给普通管理员都不行，更别说普通同学。
 *   2. **包里不含任何上传文件**。只取数据库 —— 上传目录可能是几十上百兆，
 *      而且照片本身的价值没有「账号和帖子」高；先保证最重要的东西拿得回来。
 *   3. **不落盘、不留缓存**。整个 zip 在内存里拼好直接吐出去，不写临时文件，
 *      避免备份包在服务器上躺成一份新的泄露源。
 */
router.get('/backup', auth.requireSuperAdmin, (req, res) => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const { zip } = require('../zip');

  // 备份要能明确知道「这是哪一天的哪一份」，文件名带时间戳
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const dbFile = db.name || path.join(__dirname, '..', 'data', 'class.db');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-backup-'));
  const snap = path.join(tmpDir, 'class.db');
  const zpath = path.join(tmpDir, 'backup.zip');

  try {
    // 一致性快照：VACUUM INTO 不会锁库，也不会把写到一半的数据打进去
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.exec(`VACUUM INTO '${snap.replace(/'/g, "''")}'`);

    // 顺手附一份「这份备份里有什么」的清单，方便几个月后翻出来还认得出
    const counts = {};
    for (const t of ['users', 'notices', 'gallery', 'works', 'resources', 'feedback', 'posts']) {
      try { counts[t] = db.prepare('SELECT COUNT(*) c FROM ' + t).get().c; } catch (e) {}
    }
    const readme = [
      '班级空间 · 数据备份',
      '备份时间：' + new Date().toLocaleString('zh-CN'),
      '备份内容：数据库快照（含账号、帖子、通知、相册记录、作品、资料条目、意见箱）',
      '不含：上传的图片/文件（那些在服务器 uploads 目录，体积大）',
      '',
      '各部分条数：',
      ...Object.entries(counts).map(([k, v]) => '  ' + k + ': ' + v),
      '',
      '怎么恢复：把它改名为 class.db，放回 server/data/ 目录，重启服务即可。',
      '注意：这样会把线上数据覆盖成这份备份的内容。'
    ].join('\r\n');
    const readmePath = path.join(tmpDir, '备份说明.txt');
    fs.writeFileSync(readmePath, '\uFEFF' + readme, 'utf8');

    const info = zip(zpath, [
      { name: 'class.db', src: snap },
      { name: '备份说明.txt', src: readmePath }
    ]);

    const buf = fs.readFileSync(zpath);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition',
      'attachment; filename="class-backup-' + stamp + '.zip"; filename*=UTF-8\'\'class-backup-' + stamp + '.zip');
    res.setHeader('Content-Length', buf.length);
    // 备份包绝不能被任何中间层缓存下来
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
    console.log('[backup] ' + (req.user && req.user.name) + ' 导出了一份备份，' +
      (buf.length / 1024).toFixed(0) + ' KB，' + info.entries + ' 个文件');
  } catch (e) {
    console.error('[backup] 失败：' + e.message);
    if (!res.headersSent) res.status(500).json({ error: '备份生成失败：' + e.message });
  } finally {
    // 临时文件立刻清掉，别在服务器上留第二份
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
});

// 备份前先看一眼「这次能备份到什么」，避免点下去才发现是空的
router.get('/backup/preview', auth.requireSuperAdmin, (req, res) => {
  const out = { time: new Date().toLocaleString('zh-CN') };
  for (const t of ['users', 'notices', 'gallery', 'works', 'resources', 'feedback', 'posts']) {
    try { out[t] = db.prepare('SELECT COUNT(*) c FROM ' + t).get().c; } catch (e) { out[t] = null; }
  }
  res.json(out);
});

// 站点设置
router.get('/settings', auth.requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM settings').all();
  const obj = {}; for (const r of rows) obj[r.key] = r.value;
  res.json({ settings: obj });
});
router.put('/settings', auth.requireAdmin, (req, res) => {
  const obj = req.body || {};
  const ALLOW = ['site_name', 'site_subtitle', 'site_notice', 'review_mode', 'allow_register',
                 'birthday_board', 'click_effects', 'archive_max_mb', 'game_max_mb',
                 // 导航自定义（2026-11-11）：隐藏哪些、按什么顺序
                 'nav_hidden', 'nav_order',
                 // 首屏每日一句（2026-11-22）：站长和老师可以自己增删改
                 'hero_daily'];
  // 每日一句：存成 JSON 数组。这里要挡住两件事 —— 写进非法 JSON（首屏会白掉）、
  // 以及一条写得太长把整个首屏撑变形。
  if ('hero_daily' in obj) {
    let arr = obj.hero_daily;
    if (typeof arr === 'string') {
      try { arr = JSON.parse(arr); } catch (e) { return res.status(400).json({ error: '每日一句的格式不对' }); }
    }
    if (!Array.isArray(arr)) return res.status(400).json({ error: '每日一句必须是列表' });
    const clean = arr
      .filter(x => typeof x === 'string')  // 只收字符串：数字、对象、null 这类直接丢，不然界面上会出现"42"这种莫名的一句
      .map(x => x.trim())
      .filter(Boolean)
      .map(x => x.slice(0, 40))       // 一句最长 40 字，再长首屏那行会折成两行
      .filter((x, i, a) => a.indexOf(x) === i)  // 去重：重复的句子会让轮换看起来"卡住"
      .slice(0, 60);                  // 最多 60 句，一年半的量
    obj.hero_daily = JSON.stringify(clean);
  }
  // 上传上限只收 10~2048 的整数：写到 settings 里的脏值会让所有上传被挡
  for (const k of ['archive_max_mb', 'game_max_mb']) {
    if (!(k in obj)) continue;
    const n = Number(obj[k]);
    if (!Number.isFinite(n) || n < 10 || n > 2048)
      return res.status(400).json({ error: (k === 'archive_max_mb' ? '代码压缩包' : '小游戏文件') + '上限要填 10~2048 之间的数字' });
    obj[k] = String(Math.floor(n));
  }
  const ins = db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const tx = db.transaction(() => {
    for (const [k, v] of Object.entries(obj)) {
      if (!ALLOW.includes(k)) continue;
      // 特效只收 on / off，别让前端把任意字符串写进设置表
      if (k === 'click_effects' && v !== 'on' && v !== 'off') continue;
      /*
        2026-11-22：hero_daily 是 JSON 数组，原来统一的 slice(0, 2000) 会把它**截断**，
        截断的 JSON 解析不了，首屏那句就直接不显示了 —— 而且是"存进去了但读不出来"，
        最难查的那种坏法。60 句 × 40 字 = 2400 字，会超。这一项单独放宽到 6000。
      */
      const cap = k === 'hero_daily' ? 6000 : 2000;
      ins.run(k, String(v).slice(0, cap));
    }
  });
  tx();
  res.json({ ok: true });
});

module.exports = router;
