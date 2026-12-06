/**
 * 班徽 / 班服 / 班歌 路由（2026-11-19）
 * ---------------------------------------------------------------------------
 * 规则（按站长要求）：
 *   1) 班歌投票：每人选 3 首，权重依次 3 / 2 / 1 分。可改票，改票覆盖旧票。
 *   2) 班徽 / 班服：允许上传图片，兼容 jpg/jpeg/png/gif/webp/bmp/avif/ico/heic。
 *   3) 投票结果与上传作品【暂不公开】：
 *        - 普通同学：只能看到自己投了哪三首、自己传了哪些图；
 *        - 管理员：能看全部票数、全部作品（用于统计和定稿）。
 *      公开开关放在 identity_meta.public_results，默认 '0'（不公开）。
 *   4) 票数聚合只在服务端算，不通过接口返回给普通同学，避免被前端翻出来。
 */
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { db } = require('../db');
const auth = require('../auth');

/** 权重：第 1 档 3 分、第 2 档 2 分、第 3 档 1 分 */
const RANK_WEIGHT = { 1: 3, 2: 2, 3: 1 };

/** 允许的图片扩展名（与 upload.js 白名单保持一致） */
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'ico', 'heic']);

function isAdmin(u) { return u && (u.role === 'admin' || u.role === 'superadmin'); }

/** 读一个 meta 值 */
function meta(key, def = '') {
  const r = db.prepare('SELECT value FROM identity_meta WHERE key = ?').get(key);
  return r ? r.value : def;
}
function setMeta(key, value) {
  db.prepare(`INSERT INTO identity_meta(key, value) VALUES(?, ?)
              ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(key, String(value));
}

/* ============================ 班歌 ============================ */

/** 当前用户自己的三票（按 rank 升序） */
function myVotes(userId) {
  return db.prepare(`SELECT v.rank, v.song_id, s.title
                     FROM anthem_votes v JOIN anthem_songs s ON s.id = v.song_id
                     WHERE v.user_id = ? ORDER BY v.rank`).all(userId);
}

/** 票数聚合（仅管理员可见） */
function tally() {
  const rows = db.prepare(`SELECT s.id, s.title, s.note, s.link,
                                  COALESCE(SUM(CASE v.rank WHEN 1 THEN 3 WHEN 2 THEN 2 WHEN 3 THEN 1 ELSE 0 END), 0) AS score,
                                  COUNT(v.id) AS picks
                           FROM anthem_songs s LEFT JOIN anthem_votes v ON v.song_id = s.id
                           GROUP BY s.id ORDER BY score DESC, s.sort_order, s.id`).all();
  return rows;
}

/** GET /api/identity/anthem —— 歌单 + 我的三票（不含别人票数） */
router.get('/anthem', auth.requireLogin, (req, res) => {
  const songs = db.prepare('SELECT id, title, note, link FROM anthem_songs ORDER BY sort_order, id').all();
  const mine = myVotes(req.user.id);
  const voters = db.prepare('SELECT COUNT(DISTINCT user_id) c FROM anthem_votes').get().c;
  const payload = {
    songs,
    mine,                                  // [{rank,song_id,title}] 最多 3 条
    weights: RANK_WEIGHT,
    voted: mine.length === 3,
    voterCount: isAdmin(req.user) ? voters : undefined,   // 只有管理员知道有多少人投了
    publicResults: meta('public_results', '0') === '1'
  };
  // 结果公开时，才把票数带给普通同学
  if (payload.publicResults || isAdmin(req.user)) payload.tally = tally();
  res.json(payload);
});

/** POST /api/identity/anthem/vote —— 提交三票 { song_ids: [id1,id2,id3] } */
router.post('/anthem/vote', auth.requireLogin, (req, res) => {
  const ids = Array.isArray(req.body && req.body.song_ids) ? req.body.song_ids.map(Number) : null;
  if (!ids || ids.length !== 3) return res.status(400).json({ error: '请正好选 3 首' });
  if (new Set(ids).size !== 3) return res.status(400).json({ error: '三首不能重复' });
  const exist = db.prepare(`SELECT COUNT(*) c FROM anthem_songs WHERE id IN (${ids.map(() => '?').join(',')})`)
    .get(...ids).c;
  if (exist !== 3) return res.status(400).json({ error: '有歌曲不存在' });

  const tx = db.transaction(() => {
    db.prepare('DELETE FROM anthem_votes WHERE user_id = ?').run(req.user.id);
    const ins = db.prepare('INSERT INTO anthem_votes(user_id, song_id, rank) VALUES(?,?,?)');
    ids.forEach((sid, i) => ins.run(req.user.id, sid, i + 1));
  });
  tx();
  res.json({ ok: true, mine: myVotes(req.user.id) });
});

/** POST /api/identity/anthem/songs —— 管理员加歌 */
router.post('/anthem/songs', auth.requireLogin, (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: '只有管理员能加歌' });
  const title = String((req.body && req.body.title) || '').trim();
  if (!title) return res.status(400).json({ error: '歌名不能为空' });
  const note = String((req.body && req.body.note) || '').trim();
  const link = String((req.body && req.body.link) || '').trim();
  const r = db.prepare('INSERT INTO anthem_songs(title, note, link, sort_order) VALUES(?,?,?,?)')
    .run(title, note, link, Date.now());
  res.json({ ok: true, id: r.lastInsertRowid });
});

/** DELETE /api/identity/anthem/songs/:id —— 管理员删歌（连带删票） */
router.delete('/anthem/songs/:id', auth.requireLogin, (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: '只有管理员能删歌' });
  db.prepare('DELETE FROM anthem_songs WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/* ======================= 班徽 / 班服 作品 ======================= */

/** GET /api/identity/works?kind=emblem|uniform —— 我的作品（普通同学看不到别人的） */
router.get('/works', auth.requireLogin, (req, res) => {
  const kind = req.query.kind === 'uniform' ? 'uniform' : 'emblem';
  const mine = db.prepare(`SELECT w.id, w.title, w.note, w.image_url, w.created_at, u.name AS author
                           FROM identity_works w JOIN users u ON u.id = w.user_id
                           WHERE w.kind = ? AND w.user_id = ? ORDER BY w.id DESC`)
    .all(kind, req.user.id);
  const out = { kind, mine, publicResults: meta('public_results', '0') === '1' };
  // 只有管理员（或结果公开后）才返回全部作品
  if (isAdmin(req.user) || out.publicResults) {
    out.all = db.prepare(`SELECT w.id, w.title, w.note, w.image_url, w.created_at, u.name AS author
                          FROM identity_works w JOIN users u ON u.id = w.user_id
                          WHERE w.kind = ? ORDER BY w.id DESC`).all(kind);
    out.count = out.all.length;
  }
  res.json(out);
});

/** POST /api/identity/works —— 上传一张班徽/班服图（先走 /api/upload 拿 url，再提交这里） */
router.post('/works', auth.requireLogin, (req, res) => {
  const kind = (req.body && req.body.kind) === 'uniform' ? 'uniform' : 'emblem';
  const imageUrl = String((req.body && req.body.image_url) || '').trim();
  if (!imageUrl) return res.status(400).json({ error: '请先上传图片' });
  // 只接受本站 /uploads/ 下的图片，且扩展名在白名单里
  if (!/^\/uploads\/[A-Za-z0-9_\-]+\/[A-Za-z0-9_\-\.]+$/.test(imageUrl)) {
    return res.status(400).json({ error: '图片地址不合法' });
  }
  const ext = (path.extname(imageUrl).replace(/^\./, '') || '').toLowerCase();
  if (!IMAGE_EXT.has(ext)) return res.status(400).json({ error: '只支持图片格式：jpg / png / gif / webp / bmp / avif / ico / heic' });

  const title = String((req.body && req.body.title) || '').trim().slice(0, 60);
  const note = String((req.body && req.body.note) || '').trim().slice(0, 300);
  const r = db.prepare('INSERT INTO identity_works(kind, user_id, title, note, image_url) VALUES(?,?,?,?,?)')
    .run(kind, req.user.id, title, note, imageUrl);
  res.json({ ok: true, id: r.lastInsertRowid });
});

/** DELETE /api/identity/works/:id —— 本人或管理员删 */
router.delete('/works/:id', auth.requireLogin, (req, res) => {
  const w = db.prepare('SELECT * FROM identity_works WHERE id = ?').get(req.params.id);
  if (!w) return res.status(404).json({ error: '作品不存在' });
  if (w.user_id !== req.user.id && !isAdmin(req.user)) return res.status(403).json({ error: '只能删自己的作品' });
  db.prepare('DELETE FROM identity_works WHERE id = ?').run(w.id);
  res.json({ ok: true });
});

/* ======================= 公开开关 / 汇总 ======================= */

/** GET /api/identity/overview —— 页面头部状态（不泄露票数） */
router.get('/overview', auth.requireLogin, (req, res) => {
  const songs = db.prepare('SELECT COUNT(*) c FROM anthem_songs').get().c;
  const mine = myVotes(req.user.id);
  const myEmblem = db.prepare("SELECT COUNT(*) c FROM identity_works WHERE kind='emblem' AND user_id=?").get(req.user.id).c;
  const myUniform = db.prepare("SELECT COUNT(*) c FROM identity_works WHERE kind='uniform' AND user_id=?").get(req.user.id).c;
  res.json({
    songCount: songs,
    myVoteCount: mine.length,
    myEmblem, myUniform,
    publicResults: meta('public_results', '0') === '1',
    isAdmin: isAdmin(req.user)
  });
});

/** POST /api/identity/publish —— 管理员切换「结果是否公开」 */
router.post('/publish', auth.requireLogin, (req, res) => {
  if (!isAdmin(req.user)) return res.status(403).json({ error: '只有管理员能改' });
  const on = !!(req.body && req.body.public);
  setMeta('public_results', on ? '1' : '0');
  res.json({ ok: true, publicResults: on });
});

module.exports = router;
