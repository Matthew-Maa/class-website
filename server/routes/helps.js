/**
 * 求助 / 悬赏（2026-11-10 十项需求第 7 条）
 * ============================================================================
 * 一个帖子可以是「纯求助」，也可以挂两种答谢（用户要求 1+2，第 2 种可选）：
 *   1. 积分悬赏 —— 站内结算，发帖时先冻结，采纳后转给答题的人
 *   2. 自定义答谢 —— 自由文本，比如「一杯奶茶」「帮你调一次 bug」「请你吃饭」
 *      站内不结算，只写在帖子上，怎么兑现是两个人私下的事
 *
 * 积分规则（白纸黑字，免得扯皮）
 *   - 发悬赏时立刻从发帖人账上扣掉（冻结），账上不够就不许发
 *   - 采纳某条回复 → 积分转给答主，帖子变「已解决」
 *   - 发帖人自己关掉帖子（不采纳任何人）→ **积分原样退回**
 *   - 每采纳一次，答主额外 +5 分（班委鼓励大家帮忙，这部分由站里发，不从发帖人扣）
 */
'use strict';
const express = require('express');
const router = express.Router();
const { db, localDateTime } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

const clean = (v, n = 5000) => String(v == null ? '' : v).trim().slice(0, n);
const MAX_IMAGES = 9;

const SOLVE_BONUS = 5;          // 采纳后答主额外得的积分（站里发）

function cleanImages(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  for (const it of arr) {
    const s = String(it || '').trim();
    if (!s) continue;
    if (!/^\/uploads\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(s)) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= MAX_IMAGES) break;
  }
  return out.join(',');
}

const pointsOf = uid => {
  const r = db.prepare('SELECT points FROM users WHERE id = ?').get(uid);
  return r ? Number(r.points || 0) : 0;
};

/* ------------------------------- 列表 ------------------------------- */
router.get('/', (req, res) => {
  const status = String(req.query.status || '');
  const kind = String(req.query.kind || '');
  const where = ["h.status != 'deleted'"];
  const vals = [];
  if (['open', 'solved', 'closed'].includes(status)) { where.push('h.status = ?'); vals.push(status); }
  if (['help', 'bounty'].includes(kind)) { where.push('h.kind = ?'); vals.push(kind); }
  const rows = db.prepare(
    `SELECT h.*, u.name AS author_name, s.name AS solver_name,
            (SELECT COUNT(*) FROM help_replies r WHERE r.help_id = h.id AND r.status='normal') AS reply_count
       FROM helps h
       LEFT JOIN users u ON u.id = h.author_id
       LEFT JOIN users s ON s.id = h.solver_id
      WHERE ${where.join(' AND ')}
      ORDER BY (h.status='open') DESC, h.id DESC LIMIT 200`
  ).all(...vals);
  const mine = req.user ? pointsOf(req.user.id) : 0;
  res.json({
    items: rows.map(r => ({ ...r, can_accept: !!req.user && req.user.id === r.author_id })),
    myPoints: mine
  });
});

router.get('/:id(\\d+)', (req, res) => {
  const row = db.prepare(
    `SELECT h.*, u.name AS author_name, s.name AS solver_name
       FROM helps h LEFT JOIN users u ON u.id = h.author_id
       LEFT JOIN users s ON s.id = h.solver_id WHERE h.id = ?`
  ).get(req.params.id);
  if (!row || row.status === 'deleted') return res.status(404).json({ error: '这个帖子不存在' });
  const replies = db.prepare(
    `SELECT r.*, u.name AS author_name, u.avatar AS author_avatar
       FROM help_replies r LEFT JOIN users u ON u.id = r.author_id
      WHERE r.help_id = ? AND r.status = 'normal' ORDER BY r.accepted DESC, r.id`
  ).all(row.id);
  res.json({ item: row, replies, myPoints: req.user ? pointsOf(req.user.id) : 0 });
});

/* ------------------------------- 发帖 ------------------------------- */
router.post('/', auth.requireLogin, (req, res) => {
  if (auth.isMuted(req.user)) return res.status(403).json({ error: '你正在被禁言，不能发帖' });
  const f = req.body || {};
  const title = clean(f.title, 200);
  const kind = f.kind === 'bounty' ? 'bounty' : 'help';
  const wantPoints = Math.max(0, Math.min(500, Number(f.reward_points) || 0));
  const rewardNote = clean(f.reward_note, 200);
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  if (kind === 'bounty' && !wantPoints && !rewardNote)
    return res.status(400).json({ error: '悬赏要么给积分，要么写一句答谢方式，不然没人知道图什么' });

  // 积分不够就不许发：不然会出现"空头悬赏"，答完人拿不到分
  if (wantPoints > pointsOf(req.user.id))
    return res.status(400).json({ error: `你的积分不够，现在只有 ${pointsOf(req.user.id)} 分` });

  let id = 0;
  const tx = db.transaction(() => {
    if (wantPoints > 0) {
      const r = db.prepare('UPDATE users SET points = points - ? WHERE id = ? AND points >= ?')
        .run(wantPoints, req.user.id, wantPoints);
      if (!r.changes) throw new Error('积分不足');
    }
    const info = db.prepare(
      `INSERT INTO helps (kind, title, content, images, reward_points, reward_note, author_id)
       VALUES (?,?,?,?,?,?,?)`
    ).run(kind, cleanText(title, 200), cleanText(f.content, 20000), cleanImages(f.images), wantPoints, cleanText(rewardNote, 200), req.user.id);
    id = info.lastInsertRowid;
  });
  try { tx(); } catch (e) {
    return res.status(400).json({ error: e.message === '积分不足' ? '积分不足，刷新一下看看当前积分' : '发布失败：' + e.message });
  }
  res.json({ ok: true, id, myPoints: pointsOf(req.user.id) });
});

/* ------------------------------- 回复 ------------------------------- */
router.post('/:id(\\d+)/replies', auth.requireLogin, (req, res) => {
  if (auth.isMuted(req.user)) return res.status(403).json({ error: '你正在被禁言，不能回复' });
  const help = db.prepare('SELECT * FROM helps WHERE id = ?').get(req.params.id);
  if (!help || help.status === 'deleted') return res.status(404).json({ error: '这个帖子不存在' });
  if (help.status !== 'open') return res.status(400).json({ error: '这个帖子已经结案了' });
  const content = clean((req.body || {}).content, 5000);
  if (!content) return res.status(400).json({ error: '回复内容不能为空' });
  const info = db.prepare(
    'INSERT INTO help_replies (help_id, content, images, author_id) VALUES (?,?,?,?)'
  ).run(help.id, cleanText(content, 5000), cleanImages((req.body || {}).images), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

/* ------------------------------- 采纳 ------------------------------- */
router.post('/:id(\\d+)/accept/:replyId', auth.requireLogin, (req, res) => {
  const help = db.prepare('SELECT * FROM helps WHERE id = ?').get(req.params.id);
  if (!help || help.status === 'deleted') return res.status(404).json({ error: '这个帖子不存在' });
  if (help.author_id !== req.user.id) return res.status(403).json({ error: '只有发帖的人能采纳' });
  if (help.status !== 'open') return res.status(400).json({ error: '这个帖子已经结案了' });

  const reply = db.prepare('SELECT * FROM help_replies WHERE id = ? AND help_id = ?').get(req.params.replyId, help.id);
  if (!reply || reply.status !== 'normal') return res.status(404).json({ error: '这条回复不存在' });
  if (reply.author_id === req.user.id) return res.status(400).json({ error: '不能采纳自己' });

  const award = Number(help.reward_points || 0);
  const tx = db.transaction(() => {
    db.prepare('UPDATE help_replies SET accepted = 1 WHERE id = ?').run(reply.id);
    db.prepare(
      `UPDATE helps SET status = 'solved', accepted_id = ?, solver_id = ?,
        updated_at = datetime('now','localtime') WHERE id = ?`
    ).run(reply.id, reply.author_id, help.id);
    if (award > 0) db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(award, reply.author_id);
    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(SOLVE_BONUS, reply.author_id);
  });
  tx();
  res.json({ ok: true, awarded: award, bonus: SOLVE_BONUS, solver: reply.author_id });
});

/* ----------------------------- 关帖 / 撤回 ----------------------------- */
router.post('/:id(\\d+)/close', auth.requireLogin, (req, res) => {
  const help = db.prepare('SELECT * FROM helps WHERE id = ?').get(req.params.id);
  if (!help || help.status === 'deleted') return res.status(404).json({ error: '这个帖子不存在' });
  const admin = auth.isAdmin(req.user);
  if (help.author_id !== req.user.id && !admin) return res.status(403).json({ error: '只有发帖的人能关帖' });
  if (help.status === 'closed') return res.json({ ok: true, refunded: 0 });

  let refunded = 0;
  const tx = db.transaction(() => {
    // 没采纳任何人就关帖：冻结的积分原样退回，不能让发帖人白亏
    if (help.status === 'open' && Number(help.reward_points || 0) > 0) {
      db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(Number(help.reward_points), help.author_id);
      refunded = Number(help.reward_points);
    }
    db.prepare("UPDATE helps SET status = 'closed', updated_at = datetime('now','localtime') WHERE id = ?").run(help.id);
  });
  tx();
  res.json({ ok: true, refunded, myPoints: pointsOf(req.user.id) });
});

/* --------------------------- 测试用发积分 --------------------------- */
/**
 * 给指定用户发积分。**只接受来自本机回环地址的请求**，并且要带 confirm 口令。
 * 用途：自测要验「扣分 / 转账 / 退分」必须账上有钱，0 分什么都测不出来。
 * 从公网（含隧道）访问一律 403，所以它不可能被同学拿来刷分。
 */
/*
  ★★★ 2026-11-20 关闭 /dev/grant（渗透测试 F6，中）
    这个接口能**任意设置任何人的积分**，原来只靠两道门：
      ① 请求来自回环地址
      ② 请求体里写死一个公开的口令 'LOCAL_ONLY'（源码里能读到）
    问题是：如果网站按本地隧道方式部署（cloudflared / cpolar），
    所有公网请求经过隧道后 remoteAddress 都是 127.0.0.1 —— 门①直接失效，
    门②是明文公开的 —— 等于任何人都能改任何人的积分。

    处置：默认关闭，只有显式设 WB_DEV_TOOLS=1 才开（本地调试时自己开）。
    生产环境不设这个变量，接口返回 404，就像不存在一样。
*/
router.post('/dev/grant', (req, res) => {
  if (process.env.WB_DEV_TOOLS !== '1') {
    /* 连"这个接口存在"都不告诉你 */
    return res.status(404).json({ error: '接口不存在' });
  }
  const ip = String((req.socket && req.socket.remoteAddress) || '').replace('::ffff:', '');
  const loopback = ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
  if (!loopback) return res.status(403).json({ error: '这个接口只在本机可用' });
  const f = req.body || {};
  if (f.confirm !== 'LOCAL_ONLY') return res.status(400).json({ error: '缺少确认口令' });
  const uid = Number(f.user_id) || 0;
  const pts = Math.max(0, Math.min(100000, Number(f.points) || 0));
  const u = db.prepare('SELECT id FROM users WHERE id = ?').get(uid);
  if (!u) return res.status(404).json({ error: '没有这个用户' });
  db.prepare('UPDATE users SET points = ? WHERE id = ?').run(pts, uid);
  res.json({ ok: true, user_id: uid, points: pts });
});

module.exports = router;
module.exports.cleanImages = cleanImages;
module.exports.SOLVE_BONUS = SOLVE_BONUS;
