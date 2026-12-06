const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

/** 禁言拦截 */
function blockIfMuted(req, res, next) {
  if (auth.isMuted(req.user)) {
    return res.status(403).json({
      error: `你已被禁言至 ${req.user.muted_until}${req.user.muted_reason ? '（原因：' + req.user.muted_reason + '）' : ''}`
    });
  }
  next();
}

/**
 * 清洗贴子里的图片路径（2026-11-10 第 6 条）
 * 只接受本站上传接口产出的 /uploads/<子目录>/<文件名>，
 * 挡掉 javascript:、外站图片、以及 ../../ 这种穿越写法。
 * 最多 9 张（九宫格），够发作业截图和活动照片了。
 */
const MAX_IMAGES = 9;
function cleanImages(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(',');
  const out = [];
  for (const it of arr) {
    const s = String(it || '').trim();
    if (!s) continue;
    if (!/^\/uploads\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9._-]+$/.test(s)) continue;
    if (s.includes('..')) continue;
    if (!out.includes(s)) out.push(s);
    if (out.length >= MAX_IMAGES) break;
  }
  return out.join(',');
}

/* ------------------------------ 分区 ------------------------------ */
router.get('/sections', (req, res) => {
  const rows = db.prepare(`
    SELECT s.*,
      (SELECT COUNT(*) FROM forum_posts p WHERE p.section_id = s.id AND p.status='normal') AS post_count,
      (SELECT p.title FROM forum_posts p WHERE p.section_id = s.id AND p.status='normal'
        ORDER BY p.is_pinned DESC, p.id DESC LIMIT 1) AS last_title,
      (SELECT MAX(p.created_at) FROM forum_posts p WHERE p.section_id = s.id AND p.status='normal') AS last_time
    FROM forum_sections s ORDER BY s.sort_order ASC, s.id ASC
  `).all();
  res.json({ items: rows });
});

router.post('/sections', auth.requireAdmin, (req, res) => {
  const { name, description, icon, kind, sort_order } = req.body || {};
  if (!name) return res.status(400).json({ error: '分区名称不能为空' });
  const info = db.prepare(
    `INSERT INTO forum_sections (name, description, icon, kind, sort_order) VALUES (?,?,?,?,?)`
  ).run(name, description || '', icon || '💬', kind || 'subject',
        Number(sort_order) || (db.prepare('SELECT IFNULL(MAX(sort_order),0)+1 n FROM forum_sections').get().n));
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/sections/:id', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const allow = ['name', 'description', 'icon', 'kind', 'sort_order', 'is_locked'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.params.id);
  db.prepare(`UPDATE forum_sections SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});

router.delete('/sections/:id', auth.requireSuperAdmin, (req, res) => {
  db.prepare('DELETE FROM forum_sections WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/* ------------------------------ 帖子 ------------------------------ */
router.get('/sections/:id/posts', (req, res) => {
  const rows = db.prepare(`
    SELECT p.*, u.name AS author_name, u.avatar AS author_avatar,
      (SELECT COUNT(*) FROM forum_replies r WHERE r.post_id = p.id AND r.status='normal') AS reply_count
    FROM forum_posts p LEFT JOIN users u ON u.id = p.author_id
    WHERE p.section_id = ? AND p.status='normal'
    ORDER BY p.is_pinned DESC, p.id DESC LIMIT 200
  `).all(req.params.id);
  res.json({ items: rows });
});

router.get('/posts/:id', (req, res) => {
  const post = db.prepare(`
    SELECT p.*, u.name AS author_name, u.avatar AS author_avatar, s.name AS section_name
    FROM forum_posts p LEFT JOIN users u ON u.id = p.author_id
    LEFT JOIN forum_sections s ON s.id = p.section_id
    WHERE p.id = ?`).get(req.params.id);
  if (!post || post.status !== 'normal') return res.status(404).json({ error: '帖子不存在' });
  db.prepare('UPDATE forum_posts SET views = views + 1 WHERE id = ?').run(post.id);
  post.views = (post.views || 0) + 1; // 返回自增后的值，前端展示才准确
  const replies = db.prepare(`
    SELECT r.*, u.name AS author_name, u.avatar AS author_avatar, u.role AS author_role
    FROM forum_replies r LEFT JOIN users u ON u.id = r.author_id
    WHERE r.post_id = ? AND r.status='normal' ORDER BY r.id ASC`).all(post.id);
  /*
    2026-11-20（渗透测试 F11，中）
    这个接口不需要登录，但回复里带着 author_role —— 匿名访问者能看出谁是站长/管理员。
    配合"默认密码=学号"，等于告诉外面的人"先打这个账号"。

    前端要用 author_role 显示身份徽章（post.html / repo.html / work.html 都在用），
    所以不能删字段；但**没登录的人不需要看徽章**。
    规则：未登录时把 author_role 和 author_id 一起去掉。
  */
  if (!req.user) {
    for (const r of replies) {
      delete r.author_role;
      delete r.author_id;
    }
    delete post.author_id;
  }
  res.json({ post, replies });
});

router.post('/posts', auth.requireLogin, blockIfMuted, (req, res) => {
  const { section_id, title, content, images } = req.body || {};
  if (!section_id || !title) return res.status(400).json({ error: '分区和标题不能为空' });
  const sec = db.prepare('SELECT * FROM forum_sections WHERE id = ?').get(section_id);
  if (!sec) return res.status(404).json({ error: '分区不存在' });
  if (sec.is_locked && !auth.isAdmin(req.user)) return res.status(403).json({ error: '该分区已锁定，暂不能发帖' });
  const info = db.prepare(
    `INSERT INTO forum_posts (section_id, title, content, author_id, images) VALUES (?,?,?,?,?)`
  ).run(section_id, cleanText(title, 200), cleanText(content, 20000), req.user.id, cleanImages(images));
  res.json({ ok: true, id: info.lastInsertRowid });
});

/**
 * 编辑帖子：作者本人或管理员。
 * 第 6 条要求"发表者可以修改已发布的内容"，所以这里额外记录改过几次、最后改的时间，
 * 前端会在帖子上标一个「已编辑」，避免"我明明记得不是这么写的"这种争议。
 */
router.put('/posts/:id', auth.requireLogin, blockIfMuted, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '只能编辑自己的帖子' });
  if (post.is_locked && post.author_id === req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '这个帖子已被锁定，不能再改' });

  const f = req.body || {};
  const sets = [], vals = [];
  if (f.title != null) { sets.push('title = ?'); vals.push(cleanText(f.title, 200)); }
  if (f.content != null) { sets.push('content = ?'); vals.push(cleanText(f.content, 20000)); }
  if (f.images != null) { sets.push('images = ?'); vals.push(cleanImages(f.images)); }
  if (!sets.length) return res.json({ ok: true, changed: false });

  sets.push('edit_count = IFNULL(edit_count,0) + 1');
  sets.push("edited_at = datetime('now','localtime')");
  sets.push("updated_at = datetime('now','localtime')");
  vals.push(post.id);
  db.prepare(`UPDATE forum_posts SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  const now = db.prepare('SELECT edit_count, edited_at FROM forum_posts WHERE id = ?').get(post.id);
  res.json({ ok: true, changed: true, edit_count: now.edit_count, edited_at: now.edited_at });
});

router.delete('/posts/:id', auth.requireLogin, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  if (post.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '无权删除' });
  db.prepare(`UPDATE forum_posts SET status='deleted' WHERE id = ?`).run(post.id);
  res.json({ ok: true });
});

router.post('/posts/:id/pin', auth.requireAdmin, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  db.prepare('UPDATE forum_posts SET is_pinned = ? WHERE id = ?').run(post.is_pinned ? 0 : 1, post.id);
  res.json({ ok: true, is_pinned: post.is_pinned ? 0 : 1 });
});

router.post('/posts/:id/lock', auth.requireAdmin, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: '帖子不存在' });
  db.prepare('UPDATE forum_posts SET is_locked = ? WHERE id = ?').run(post.is_locked ? 0 : 1, post.id);
  res.json({ ok: true, is_locked: post.is_locked ? 0 : 1 });
});

/* ------------------------------ 回复 ------------------------------ */
router.post('/posts/:id/replies', auth.requireLogin, blockIfMuted, (req, res) => {
  const post = db.prepare('SELECT * FROM forum_posts WHERE id = ?').get(req.params.id);
  if (!post || post.status !== 'normal') return res.status(404).json({ error: '帖子不存在' });
  if (post.is_locked && !auth.isAdmin(req.user)) return res.status(403).json({ error: '该帖子已锁定' });
  const { content } = req.body || {};
  if (!content || !content.trim()) return res.status(400).json({ error: '回复内容不能为空' });
  const info = db.prepare(
    'INSERT INTO forum_replies (post_id, content, author_id) VALUES (?,?,?)'
  ).run(post.id, cleanText(content.trim(), 5000), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/replies/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM forum_replies WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '回复不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '无权删除' });
  db.prepare(`UPDATE forum_replies SET status='deleted' WHERE id = ?`).run(r.id);
  res.json({ ok: true });
});

module.exports = router;
