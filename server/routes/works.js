const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

function getSetting(key, def) {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return r ? r.value : def;
}

const CATEGORIES = ['摄影', '文章', '绘画', '书法', '音乐', '视频', '其他'];

router.get('/categories', (req, res) => res.json({ items: CATEGORIES }));

// 列表
router.get('/', auth.requireLogin, (req, res) => {
  const { category, mine } = req.query;
  const params = [];
  let where = [];
  if (auth.isAdmin(req.user) && req.query.all === '1') {
    // 管理员可看全部（含待审核/封禁）
  } else {
    // 其他人：已通过的 + 自己上传的（含待审核/被封禁，便于作者知晓）
    where.push("(w.status = 'approved' OR w.author_id = ?)");
    params.push(req.user.id);
  }
  if (mine === '1') { where.push('w.author_id = ?'); params.push(req.user.id); }
  if (category) { where.push('w.category = ?'); params.push(category); }
  const sql = `SELECT w.*, u.name AS author_name, u.avatar AS author_avatar,
      (SELECT COUNT(*) FROM work_comments c WHERE c.work_id = w.id AND c.status='normal') AS comment_count,
      (SELECT COUNT(*) FROM work_likes l WHERE l.work_id = w.id) AS like_count,
      (SELECT COUNT(*) FROM work_likes l WHERE l.work_id = w.id AND l.user_id = ?) AS liked
    FROM works w LEFT JOIN users u ON u.id = w.author_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY w.id DESC LIMIT 200`;
  const rows = db.prepare(sql).all(req.user.id, ...params);
  res.json({ items: rows, categories: CATEGORIES, review_mode: getSetting('review_mode', 'off') });
});

router.get('/:id', auth.requireLogin, (req, res) => {
  const w = db.prepare(`SELECT w.*, u.name AS author_name, u.avatar AS author_avatar
    FROM works w LEFT JOIN users u ON u.id = w.author_id WHERE w.id = ?`).get(req.params.id);
  if (!w) return res.status(404).json({ error: '作品不存在' });
  if (w.status === 'banned' && w.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '该作品已被封禁' });
  const comments = db.prepare(`SELECT c.*, u.name AS author_name, u.avatar AS author_avatar, u.role AS author_role
    FROM work_comments c LEFT JOIN users u ON u.id = c.author_id
    WHERE c.work_id = ? AND c.status='normal' ORDER BY c.id ASC`).all(w.id);
  const liked = !!db.prepare('SELECT 1 FROM work_likes WHERE work_id=? AND user_id=?').get(w.id, req.user.id);
  res.json({ work: w, comments, liked });
});

// 上传作品（所有人）
router.post('/', auth.requireLogin, (req, res) => {
  const { title, description, category, url, cover, file_type } = req.body || {};
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const review = getSetting('review_mode', 'off') === 'on';
  const status = review && !auth.isAdmin(req.user) ? 'pending' : 'approved';
  const info = db.prepare(
    `INSERT INTO works (title, description, category, url, cover, file_type, author_id, status) VALUES (?,?,?,?,?,?,?,?)`
  ).run(title, description || '', category || '其他', url || '', cover || '', file_type || 'image', req.user.id, status);
  res.json({ ok: true, id: info.lastInsertRowid, status });
});

router.put('/:id', auth.requireLogin, (req, res) => {
  const w = db.prepare('SELECT * FROM works WHERE id = ?').get(req.params.id);
  if (!w) return res.status(404).json({ error: '作品不存在' });
  if (w.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权修改' });
  const f = req.body || {};
  const allow = ['title', 'description', 'category', 'url', 'cover', 'file_type'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if (sets.length) { vals.push(w.id); db.prepare(`UPDATE works SET ${sets.join(', ')} WHERE id = ?`).run(...vals); }
  res.json({ ok: true });
});

router.delete('/:id', auth.requireLogin, (req, res) => {
  const w = db.prepare('SELECT * FROM works WHERE id = ?').get(req.params.id);
  if (!w) return res.status(404).json({ error: '作品不存在' });
  if (w.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare('DELETE FROM works WHERE id = ?').run(w.id);
  res.json({ ok: true });
});

// 审核 / 封禁（管理员）
router.post('/:id/review', auth.requireAdmin, (req, res) => {
  const { status, note } = req.body || {};
  if (!['approved', 'banned', 'pending'].includes(status)) return res.status(400).json({ error: '非法状态' });
  db.prepare('UPDATE works SET status = ?, review_note = ? WHERE id = ?').run(status, note || '', req.params.id);
  res.json({ ok: true });
});

// 点赞
router.post('/:id/like', auth.requireLogin, (req, res) => {
  const work = db.prepare('SELECT id FROM works WHERE id = ?').get(req.params.id);
  if (!work) return res.status(404).json({ error: '作品不存在' });
  const exist = db.prepare('SELECT 1 FROM work_likes WHERE work_id=? AND user_id=?').get(work.id, req.user.id);
  if (exist) db.prepare('DELETE FROM work_likes WHERE work_id=? AND user_id=?').run(work.id, req.user.id);
  else db.prepare('INSERT INTO work_likes (work_id, user_id) VALUES (?,?)').run(work.id, req.user.id);
  const cnt = db.prepare('SELECT COUNT(*) c FROM work_likes WHERE work_id=?').get(work.id).c;
  db.prepare('UPDATE works SET likes = ? WHERE id = ?').run(cnt, work.id);
  res.json({ ok: true, liked: !exist, likes: cnt });
});

// 评论
router.post('/:id/comments', auth.requireLogin, (req, res) => {
  if (auth.isMuted(req.user)) return res.status(403).json({ error: '你已被禁言，暂不能评论' });
  const work = db.prepare('SELECT id FROM works WHERE id = ?').get(req.params.id);
  if (!work) return res.status(404).json({ error: '作品不存在' });
  const { content } = req.body || {};
  if (!content || !content.trim()) return res.status(400).json({ error: '评论不能为空' });
  const info = db.prepare('INSERT INTO work_comments (work_id, content, author_id) VALUES (?,?,?)')
    .run(work.id, cleanText(content.trim(), 5000), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/comments/:id', auth.requireLogin, (req, res) => {
  const c = db.prepare('SELECT * FROM work_comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: '评论不存在' });
  if (c.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare(`UPDATE work_comments SET status='deleted' WHERE id = ?`).run(c.id);
  res.json({ ok: true });
});

module.exports = router;
