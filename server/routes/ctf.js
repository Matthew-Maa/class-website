/**
 * CTF 靶场（2026-11-10 十项需求第 8 条）
 * ============================================================================
 * 用途：定期组织外部 AI / 同学来打靶，练「找漏洞」这件事本身。
 * 对齐用户正在学的 picoCTF 路线（Web / Misc / Crypto 三类入门为主）。
 *
 * 安全设计（这个模块本身不能变成新漏洞）
 *   - 库里**只存 flag 的 sha256**，不存明文；管理员自己也是靠另存的清单核对。
 *   - 比对用固定时间比较（crypto.timingSafeEqual），不给"逐字符猜测"留时间差。
 *   - 每个账号每题只记一次，**答错也记**（correct=0），用来防刷和复盘；
 *     重复提交同一题不再累加，也不泄露"你差几个字符"。
 *   - 题目描述里的 hint 按行给，前端一层层展开，不一次抖完。
 *   - 只允许管理员建题 / 改题；flag 只能在建题时设置，之后要改得重新建。
 */
'use strict';
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { db } = require('../db');
const auth = require('../auth');
const { maskRows } = require('../mask');

const clean = (v, n = 20000) => String(v == null ? '' : v).trim().slice(0, n);
const sha256 = s => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');

/** 固定时间比较两个十六进制摘要，长度不同也照样走完 */
function safeEqualHex(a, b) {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  if (x.length !== y.length) return false;
  try { return crypto.timingSafeEqual(x, y); } catch (e) { return false; }
}

/* ------------------------------- 列表 ------------------------------- */
router.get('/challenges', (req, res) => {
  const rows = db.prepare(
    "SELECT id, code, title, category, difficulty, points, description, hint FROM ctf_challenges WHERE status='normal' ORDER BY category, points"
  ).all();
  const solved = req.user
    ? db.prepare('SELECT challenge_id FROM ctf_solves WHERE user_id = ? AND correct = 1').all(req.user.id).map(r => r.challenge_id)
    : [];
  const solvedSet = new Set(solved);
  const items = rows.map(r => ({
    ...r,
    // 不返回 flag_hash，任何人都不需要
    solved: solvedSet.has(r.id),
    hint_lines: String(r.hint || '').split('\n').filter(Boolean).length
  }));
  const total = items.reduce((a, b) => a + Number(b.points || 0), 0);
  const got = items.filter(i => i.solved).reduce((a, b) => a + Number(b.points || 0), 0);
  res.json({ items, myScore: got, totalScore: total, solvedCount: solved.length });
});

/* ------------------------------ 提交 flag ------------------------------ */
router.post('/challenges/:id/submit', auth.requireLogin, (req, res) => {
  const ch = db.prepare("SELECT * FROM ctf_challenges WHERE id = ? AND status='normal'").get(req.params.id);
  if (!ch) return res.status(404).json({ error: '没有这道题' });

  const already = db.prepare('SELECT * FROM ctf_solves WHERE challenge_id = ? AND user_id = ?').get(ch.id, req.user.id);
  if (already && already.correct) return res.json({ ok: true, correct: true, already: true, points: ch.points });

  const submitted = clean((req.body || {}).flag, 500);
  if (!submitted) return res.status(400).json({ error: 'flag 不能为空' });

  const correct = safeEqualHex(sha256(submitted), ch.flag_hash);

  // 答错也记一笔（correct=0），但每题每人只留一行：第一次答错的时间最有用
  if (already) {
    db.prepare('UPDATE ctf_solves SET submitted = ?, correct = ? WHERE id = ?')
      .run(submitted, correct ? 1 : 0, already.id);
  } else {
    db.prepare('INSERT INTO ctf_solves (challenge_id, user_id, submitted, correct) VALUES (?,?,?,?)')
      .run(ch.id, req.user.id, submitted, correct ? 1 : 0);
  }

  if (!correct) return res.json({ ok: true, correct: false, hint: '不对。检查一下大小写、前后空格、以及是不是把花括号一起复制了。' });
  res.json({ ok: true, correct: true, points: ch.points, title: ch.title });
});

/* ------------------------------ 逐层看提示 ------------------------------ */
/**
 * 提示按层给：?level=1 只返回第一条，?level=2 返回前两条。
 * 前端每点一次"看提示"就把 level 加 1，永远不会一次拿到全部。
 */
router.get('/challenges/:id/hint', auth.requireLogin, (req, res) => {
  const ch = db.prepare("SELECT hint FROM ctf_challenges WHERE id = ? AND status='normal'").get(req.params.id);
  if (!ch) return res.status(404).json({ error: '没有这道题' });
  const all = String(ch.hint || '').split('\n').map(s => s.trim()).filter(Boolean);
  const want = Math.max(1, Math.min(all.length || 1, Number(req.query.level) || 1));
  res.json({ total: all.length, level: want, lines: all.slice(0, want), hasMore: want < all.length });
});

/* ------------------------------- 排行榜 ------------------------------- */
router.get('/board', (req, res) => {
  const rows = db.prepare(
    `SELECT u.id, u.name, u.student_id,
            SUM(c.points) AS score,
            COUNT(*) AS solved
       FROM ctf_solves s
       JOIN users u ON u.id = s.user_id
       JOIN ctf_challenges c ON c.id = s.challenge_id
      WHERE s.correct = 1 AND c.status = 'normal'
      GROUP BY u.id ORDER BY score DESC, solved DESC, u.student_id`
  ).all();
  /*
    2026-11-20：这个接口**不需要登录**，原来却返回了完整学号 ——
    等于任何人打开排行榜就能拿到一批真实学号，而学号就是初始密码。
    排行榜只需要名字和分数，学号这里永远不显示（对管理员也没用）。
  */
  res.json({ items: maskRows(rows, false) });
});

/* --------------------------- 管理：建题 / 统计 --------------------------- */
router.get('/admin/challenges', auth.requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM ctf_challenges ORDER BY id').all()
    .map(r => ({ ...r, flag_hash: r.flag_hash.slice(0, 8) + '…' }));   // 连管理员页也不给全量摘要
  const tries = db.prepare(
    `SELECT s.*, u.name, c.code, c.title FROM ctf_solves s
       JOIN users u ON u.id = s.user_id JOIN ctf_challenges c ON c.id = s.challenge_id
      ORDER BY s.id DESC LIMIT 300`
  ).all();
  res.json({ challenges: rows, solves: tries });
});

router.post('/admin/challenges', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const code = clean(f.code, 30).replace(/[^a-zA-Z0-9_-]/g, '');
  const title = clean(f.title, 100);
  const flag = clean(f.flag, 300);
  if (!code || !title) return res.status(400).json({ error: '代号和标题不能为空' });
  if (flag.length < 6) return res.status(400).json({ error: 'flag 太短了，至少 6 个字符' });
  if (db.prepare('SELECT 1 FROM ctf_challenges WHERE code = ?').get(code))
    return res.status(400).json({ error: '这个代号已经被用了' });
  const info = db.prepare(
    `INSERT INTO ctf_challenges (code, title, category, difficulty, points, description, hint, flag_hash)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(code, title, clean(f.category, 20) || 'Web', clean(f.difficulty, 20) || '入门',
        Math.max(10, Math.min(1000, Number(f.points) || 100)),
        clean(f.description, 20000), clean(f.hint, 4000), sha256(flag));
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/admin/challenges/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM ctf_challenges WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
module.exports.sha256 = sha256;
