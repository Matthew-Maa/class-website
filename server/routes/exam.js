/**
 * 考试周互助打卡（WB06，2026-10-02）
 *
 * 目标：考试周把「各自复习」变成「一起扛」。三件套 ——
 *   1. 打卡    —— 每日学习目标（选科目 + 写一句今日目标 + 完成后勾掉）
 *   2. 互助角  —— 「我有 / 我求」两栏，发资料、求资料
 *   3. 鼓励墙  —— 匿名一句话（**不做回复**，防吵架）
 *   另加「🎲 骰子抽签每日寄语」（呼应吹牛骰子）增加趣味。
 *
 * 纪律（对应任务单「不要做」）：
 *   - **不做排行榜**：只统计「参与人数 / 打卡条数」，任何接口都不返回个人排名；
 *   - **鼓励墙不做回复**：表里没有回复字段，前端也不给入口；
 *   - **匿名但留后端记录**：`exam_cheers.author_id` 只在库里留存（防恶意），
 *     任何读取接口都不返回它，仅管理员在导出时可见。
 *   - 考期结束由管理员「封存」→ 之后只读，并可导出 markdown 存档。
 */
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

// 复习科目（对齐本学期 8 门课 + 其他）
const SUBJECTS = [
  '数学分析(B1)', '力学A', '化学原理B', '计算机程序设计',
  '科学、技术与工程导论', '先进制造实践', '思想道德与法治',
  '习近平新时代中国特色社会主义思想概论', '英语', '其他'
];

// 🎲 骰子抽签寄语池（每天按日期确定性抽一条，全站一致）
const CHEER_TIPS = [
  '骰子掷出 6 点：今天多刷一道题，明天少慌一分钟。',
  '骰子掷出 1 点：别怕慢，慢就是稳，稳就是快。',
  '骰子掷出 4 点：扛不住的时候，来打卡页看看——你不是一个人在熬。',
  '骰子掷出 3 点：先把会做的做对，难题留给状态好的自己。',
  '骰子掷出 5 点：今天的目标小一点没关系，完成它。',
  '骰子掷出 2 点：累了就睡，睡醒了接着干，别硬耗。',
  '骰子掷出 6 点：你现在的每一步，都在给期末的自己攒运气。',
  '骰子掷出 1 点：焦虑是因为你在乎，把它换成一道题的时间。',
  '骰子掷出 3 点：错题比新题值钱，回头看一眼。',
  '骰子掷出 5 点：找个同学一起自习，两个人比一个人熬得住。',
  '骰子掷出 2 点：今天没状态？那就只做一件小事，也算数。',
  '骰子掷出 4 点：考试考的是"会的都做对"，不是"全都不会"。'
];

/* ------------------------------ 工具 ------------------------------ */
const p2 = n => String(n).padStart(2, '0');
function localDay(d = new Date()) {
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}
function shiftDay(day, delta) {
  const [y, m, d] = day.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return localDay(dt);
}
function hash(s) { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
const dailyTip = day => CHEER_TIPS[hash(day) % CHEER_TIPS.length];

function getMeta() {
  const o = {};
  for (const r of db.prepare('SELECT * FROM exam_meta').all()) o[r.key] = r.value;
  return o;
}
const isArchived = () => getMeta().exam_archived === '1';
function setMeta(k, v) {
  db.prepare('INSERT INTO exam_meta (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, String(v));
}

/** 连续打卡天数：从今天（或昨天）往前数，连续有打卡记录的天数 */
function streakOf(userId, day) {
  const days = new Set(db.prepare('SELECT DISTINCT day FROM exam_checkins WHERE user_id = ?').all(userId).map(r => r.day));
  let n = 0, cur = days.has(day) ? day : shiftDay(day, -1);
  while (days.has(cur)) { n++; cur = shiftDay(cur, -1); }
  return n;
}

/* ------------------------------ 概览 ------------------------------ */
router.get('/overview', auth.requireLogin, (req, res) => {
  const day = localDay();
  const meta = getMeta();
  const c = (sql, ...args) => db.prepare(sql).get(...args).c;
  const stats = {
    todayUsers: c('SELECT COUNT(DISTINCT user_id) c FROM exam_checkins WHERE day = ?', day),   // 今日打卡人数
    todayCheckins: c('SELECT COUNT(*) c FROM exam_checkins WHERE day = ?', day),
    todayDone: c("SELECT COUNT(*) c FROM exam_checkins WHERE day = ? AND done = 1", day),
    totalCheckins: c('SELECT COUNT(*) c FROM exam_checkins'),
    helps: c("SELECT COUNT(*) c FROM exam_helps WHERE status='normal'"),
    cheers: c("SELECT COUNT(*) c FROM exam_cheers WHERE status='normal'")
  };
  const members = db.prepare("SELECT COUNT(*) c FROM users WHERE student_id <> 'teacher'").get().c;
  res.json({
    day, meta, archived: isArchived(), stats,
    members, subjects: SUBJECTS, tip: dailyTip(day),
    mine: {
      today: db.prepare('SELECT * FROM exam_checkins WHERE user_id = ? AND day = ?').all(req.user.id, day),
      streak: streakOf(req.user.id, day)
    }
  });
});

/* ------------------------------ 打卡 ------------------------------ */
router.get('/checkins', auth.requireLogin, (req, res) => {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : localDay();
  const items = db.prepare(`
    SELECT k.*, u.name AS user_name, u.avatar AS user_avatar
    FROM exam_checkins k LEFT JOIN users u ON u.id = k.user_id
    WHERE k.day = ? ORDER BY k.done DESC, k.id ASC`).all(day);
  // 今日打卡人数（去重）+ 完成数
  const users = new Set(items.map(i => i.user_id)).size;
  const done = items.filter(i => i.done).length;
  res.json({ day, items, users, done, mine: items.filter(i => i.user_id === req.user.id) });
});

router.post('/checkins', auth.requireLogin, (req, res) => {
  if (isArchived()) return res.status(403).json({ error: '考期已封存，不能再打卡' });
  const f = req.body || {};
  const subject = SUBJECTS.includes(f.subject) ? f.subject : '其他';
  const goal = String(f.goal || '').trim().slice(0, 120);
  if (!goal) return res.status(400).json({ error: '写一句今日目标吧（一句话就行）' });
  const day = localDay();
  db.prepare(`
    INSERT INTO exam_checkins (user_id, day, subject, goal) VALUES (?,?,?,?)
    ON CONFLICT(user_id, day, subject) DO UPDATE SET goal = excluded.goal`)
    .run(req.user.id, day, subject, goal);
  res.json({ ok: true, day });
});

router.put('/checkins/:id/done', auth.requireLogin, (req, res) => {
  const k = db.prepare('SELECT * FROM exam_checkins WHERE id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: '打卡记录不存在' });
  if (k.user_id !== req.user.id) return res.status(403).json({ error: '只能勾选自己的打卡' });
  if (isArchived()) return res.status(403).json({ error: '考期已封存' });
  const done = k.done ? 0 : 1;
  db.prepare("UPDATE exam_checkins SET done = ?, done_at = CASE WHEN ?=1 THEN datetime('now','localtime') ELSE '' END WHERE id = ?")
    .run(done, done, k.id);
  res.json({ ok: true, done });
});

router.delete('/checkins/:id', auth.requireLogin, (req, res) => {
  const k = db.prepare('SELECT * FROM exam_checkins WHERE id = ?').get(req.params.id);
  if (!k) return res.status(404).json({ error: '打卡记录不存在' });
  if (k.user_id !== req.user.id) return res.status(403).json({ error: '只能删除自己的打卡' });
  if (isArchived()) return res.status(403).json({ error: '考期已封存' });
  db.prepare('DELETE FROM exam_checkins WHERE id = ?').run(k.id);
  res.json({ ok: true });
});

/* ------------------------------ 互助角 ------------------------------ */
router.get('/helps', auth.requireLogin, (req, res) => {
  const kind = ['have', 'need'].includes(req.query.kind) ? req.query.kind : '';
  const items = db.prepare(`
    SELECT h.*, u.name AS author_name, u.avatar AS author_avatar
    FROM exam_helps h LEFT JOIN users u ON u.id = h.author_id
    WHERE h.status = 'normal' ${kind ? 'AND h.kind = ?' : ''}
    ORDER BY h.id DESC LIMIT 200`).all(...(kind ? [kind] : []));
  res.json({ items });
});

router.post('/helps', auth.requireLogin, (req, res) => {
  if (isArchived()) return res.status(403).json({ error: '考期已封存，不能再发互助' });
  const f = req.body || {};
  const title = String(f.title || '').trim();
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const kind = f.kind === 'have' ? 'have' : 'need';
  const info = db.prepare(
    'INSERT INTO exam_helps (kind, subject, title, content, author_id) VALUES (?,?,?,?,?)'
  ).run(kind, SUBJECTS.includes(f.subject) ? f.subject : '其他',
        title.slice(0, 80), String(f.content || '').slice(0, 1000), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/helps/:id', auth.requireLogin, (req, res) => {
  const h = db.prepare('SELECT * FROM exam_helps WHERE id = ?').get(req.params.id);
  if (!h) return res.status(404).json({ error: '条目不存在' });
  if (h.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare("UPDATE exam_helps SET status='deleted' WHERE id = ?").run(h.id);
  res.json({ ok: true });
});

/* ------------------------------ 鼓励墙（匿名） ------------------------------ */
router.get('/cheers', auth.requireLogin, (req, res) => {
  // 注意：绝不 SELECT author_id 之外的东西；只回一个「是不是我发的」布尔，用于让我能删自己的
  const rows = db.prepare(`
    SELECT id, content, created_at,
           (author_id = ?) AS mine
    FROM exam_cheers WHERE status = 'normal'
    ORDER BY id DESC LIMIT 200`).all(req.user.id);
  res.json({ items: rows, canModerate: auth.isAdmin(req.user) });
});

router.post('/cheers', auth.requireLogin, (req, res) => {
  if (isArchived()) return res.status(403).json({ error: '考期已封存' });
  const content = String((req.body || {}).content || '').trim().slice(0, 100);
  if (!content) return res.status(400).json({ error: '写一句话吧' });
  const info = db.prepare('INSERT INTO exam_cheers (content, author_id) VALUES (?,?)').run(cleanText(content, 200), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/cheers/:id', auth.requireLogin, (req, res) => {
  const c = db.prepare('SELECT * FROM exam_cheers WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: '留言不存在' });
  if (c.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare("UPDATE exam_cheers SET status='hidden' WHERE id = ?").run(c.id);
  res.json({ ok: true });
});

/* ------------------------------ 数据 / 封存 ------------------------------ */
// 参与率统计（供「结束后总结话术 + 数据截图」用；只给汇总，不给排名）
router.get('/stats', auth.requireLogin, (req, res) => {
  const members = db.prepare("SELECT COUNT(*) c FROM users WHERE student_id <> 'teacher'").get().c;
  const byDay = db.prepare(`
    SELECT day, COUNT(DISTINCT user_id) AS users, COUNT(*) AS checkins,
           SUM(CASE WHEN done=1 THEN 1 ELSE 0 END) AS done
    FROM exam_checkins GROUP BY day ORDER BY day ASC`).all();
  const totalUsers = db.prepare('SELECT COUNT(DISTINCT user_id) c FROM exam_checkins').get().c;
  res.json({
    members, totalUsers, byDay,
    helps: db.prepare("SELECT COUNT(*) c FROM exam_helps WHERE status='normal'").get().c,
    cheers: db.prepare("SELECT COUNT(*) c FROM exam_cheers WHERE status='normal'").get().c,
    rate: members ? Math.round(totalUsers / members * 100) : 0
  });
});

// 设置 / 查看考期
router.post('/period', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  if (f.start !== undefined) setMeta('exam_start', String(f.start).slice(0, 10));
  if (f.end !== undefined) setMeta('exam_end', String(f.end).slice(0, 10));
  res.json({ ok: true, meta: getMeta() });
});

// 封存 / 解封（管理员）
router.post('/archive', auth.requireLogin, auth.requireAdmin, (req, res) => {
  setMeta('exam_archived', (req.body || {}).archived === false ? '0' : '1');
  res.json({ ok: true, archived: isArchived() });
});

// 导出 markdown 存档（管理员）
router.get('/export', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const meta = getMeta();
  const byDay = db.prepare(`
    SELECT day, COUNT(DISTINCT user_id) AS users, COUNT(*) AS checkins,
           SUM(CASE WHEN done=1 THEN 1 ELSE 0 END) AS done
    FROM exam_checkins GROUP BY day ORDER BY day ASC`).all();
  const members = db.prepare("SELECT COUNT(*) c FROM users WHERE student_id <> 'teacher'").get().c;
  const totalUsers = db.prepare('SELECT COUNT(DISTINCT user_id) c FROM exam_checkins').get().c;
  const helps = db.prepare(`
    SELECT h.*, u.name AS author_name FROM exam_helps h LEFT JOIN users u ON u.id=h.author_id
    WHERE h.status='normal' ORDER BY h.kind, h.id`).all();
  const cheers = db.prepare("SELECT * FROM exam_cheers WHERE status='normal' ORDER BY id").all();

  const L = [];
  L.push('# 考试周互助打卡 · 封存存档', '');
  L.push(`- 导出时间：${new Date().toLocaleString('zh-CN')}`);
  L.push(`- 考期：${meta.exam_start || '—'} ～ ${meta.exam_end || '—'}`);
  L.push(`- 参与：**${totalUsers} / ${members} 人**（参与率 ${members ? Math.round(totalUsers / members * 100) : 0}%）`);
  L.push('');
  L.push('## 每日打卡汇总（不含个人排名）', '');
  L.push('| 日期 | 打卡人数 | 打卡条数 | 已完成 |', '|---|---|---|---|');
  for (const d of byDay) L.push(`| ${d.day} | ${d.users} | ${d.checkins} | ${d.done} |`);
  L.push('');
  L.push('## 互助角留档', '');
  if (!helps.length) L.push('（无）');
  for (const h of helps) L.push(`- **[${h.kind === 'have' ? '我有' : '我求'}] ${h.subject}** ${h.title}${h.content ? ' —— ' + h.content : ''}（${h.author_name || '—'}）`);
  L.push('');
  L.push('## 鼓励墙留档（内容匿名；作者列仅供班委核对，不对外）', '');
  if (!cheers.length) L.push('（无）');
  for (const c of cheers) L.push(`- ${c.content}　<!-- uid:${c.author_id || '-'} -->`);
  L.push('');

  const name = `考试周打卡存档_${(meta.exam_end || localDay()).replace(/-/g, '')}.md`;
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.send(L.join('\n'));
});

module.exports = router;
module.exports.SUBJECTS = SUBJECTS;
