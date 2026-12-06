/**
 * 团建设 · 独立模块（2026-10-02 从论坛分区拆出）
 *
 * 一个模块解决三件事：
 *   1. 活动   —— 班委发起团建活动，同学报名（+1），活动结束后可回看
 *   2. 点子库 —— 破冰游戏 / 周边地点 / 组局小贴士，人人可补充、可点赞
 *   3. 照片墙 —— 每次活动的合影与花絮
 *
 * 权限约定：
 *   - 所有接口都要求登录（班级内部活动，不对外）
 *   - 发起 / 删除活动 = 管理员；编辑活动 = 发起人本人或管理员
 *   - 点子 / 照片 = 登录即可发，删除限本人或管理员
 */
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const { db } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

const STATUSES = ['planning', 'open', 'done', 'cancelled'];
const KINDS = ['game', 'spot', 'tip'];

/**
 * 只接受本模块上传目录里的图片地址。
 * 为什么用「前缀白名单」而不是 path.resolve 判断：
 * path.resolve(root, 'https://evil.com/x.jpg') 会把它当相对路径拼成本地路径，
 * 反而能通过 startsWith(root) 校验（2026-10-01 在生日模块踩过这个坑）。
 */
function tbUploadUrl(u) {
  const s = String(u || '');
  if (!s.startsWith('/uploads/teambuilding/')) return null;
  const rel = s.slice('/uploads/'.length);
  if (!rel || rel.includes('..')) return null;
  return s;
}

/** 活动查询：带上报名人数 / 总人数 / 照片数 */
const ACT_SELECT = `
  SELECT a.*, u.name AS author_name, u.avatar AS author_avatar,
    (SELECT COUNT(*) FROM tb_signups s WHERE s.activity_id = a.id) AS signup_count,
    (SELECT IFNULL(SUM(s.people),0) FROM tb_signups s WHERE s.activity_id = a.id) AS people_total,
    (SELECT COUNT(*) FROM tb_photos p WHERE p.activity_id = a.id) AS photo_count
  FROM tb_activities a LEFT JOIN users u ON u.id = a.author_id`;

function getActivity(id) {
  return db.prepare(ACT_SELECT + ' WHERE a.id = ?').get(id);
}

/** 从请求体里取字段，缺省时回退到旧值（支持局部更新） */
function pick(f, key, old, max) {
  if (f[key] === undefined || f[key] === null) return old;
  return String(f[key]).slice(0, max);
}

/* ------------------------------ 概览 ------------------------------ */
router.get('/overview', auth.requireLogin, (req, res) => {
  const c = sql => db.prepare(sql).get().c;
  const stats = {
    activities: c('SELECT COUNT(*) c FROM tb_activities'),
    open: c("SELECT COUNT(*) c FROM tb_activities WHERE status IN ('planning','open')"),
    joined: c('SELECT COUNT(*) c FROM tb_signups'),
    ideas: c("SELECT COUNT(*) c FROM tb_ideas WHERE status='normal'"),
    photos: c('SELECT COUNT(*) c FROM tb_photos')
  };
  const upcoming = db.prepare(`
    SELECT a.*,
      (SELECT COUNT(*) FROM tb_signups s WHERE s.activity_id = a.id) AS signup_count,
      (SELECT IFNULL(SUM(s.people),0) FROM tb_signups s WHERE s.activity_id = a.id) AS people_total
    FROM tb_activities a
    WHERE a.status IN ('planning','open')
    ORDER BY CASE a.status WHEN 'open' THEN 0 ELSE 1 END, a.id DESC LIMIT 3`).all();
  res.json({ stats, upcoming });
});

/* ------------------------------ 活动 ------------------------------ */
router.get('/activities', auth.requireLogin, (req, res) => {
  const items = db.prepare(`
    SELECT a.*, u.name AS author_name, u.avatar AS author_avatar,
      (SELECT COUNT(*) FROM tb_signups s WHERE s.activity_id = a.id) AS signup_count,
      (SELECT IFNULL(SUM(s.people),0) FROM tb_signups s WHERE s.activity_id = a.id) AS people_total,
      (SELECT COUNT(*) FROM tb_photos p WHERE p.activity_id = a.id) AS photo_count,
      EXISTS(SELECT 1 FROM tb_signups s WHERE s.activity_id = a.id AND s.user_id = ?) AS signed
    FROM tb_activities a LEFT JOIN users u ON u.id = a.author_id
    ORDER BY CASE a.status
               WHEN 'open' THEN 0 WHEN 'planning' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
             a.id DESC LIMIT 100`).all(req.user.id);
  res.json({ items });
});

router.get('/activities/:id', auth.requireLogin, (req, res) => {
  const activity = getActivity(req.params.id);
  if (!activity) return res.status(404).json({ error: '活动不存在' });
  const signups = db.prepare(`
    SELECT s.*, u.name, u.avatar, u.role
    FROM tb_signups s LEFT JOIN users u ON u.id = s.user_id
    WHERE s.activity_id = ? ORDER BY s.id ASC`).all(activity.id);
  const photos = db.prepare('SELECT * FROM tb_photos WHERE activity_id = ? ORDER BY id DESC').all(activity.id);
  res.json({
    activity, signups, photos,
    mine: signups.find(s => s.user_id === req.user.id) || null
  });
});

router.post('/activities', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = String(f.title || '').trim();
  if (!title) return res.status(400).json({ error: '活动标题不能为空' });
  const status = STATUSES.includes(f.status) ? f.status : 'open';
  const info = db.prepare(`
    INSERT INTO tb_activities (title, summary, content, location, meet_time, budget, capacity, status, cover, author_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
    title.slice(0, 120),
    String(f.summary || '').slice(0, 200),
    String(f.content || '').slice(0, 8000),
    String(f.location || '').slice(0, 120),
    String(f.meet_time || '').slice(0, 40),
    String(f.budget || '').slice(0, 60),
    Math.max(0, Math.min(999, Number(f.capacity) || 0)),
    status,
    tbUploadUrl(f.cover) || '',
    req.user.id
  );
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/activities/:id', auth.requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM tb_activities WHERE id = ?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '只能编辑自己发起的活动' });

  const f = req.body || {};
  const title = String(f.title !== undefined ? f.title : a.title).trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: '活动标题不能为空' });
  const status = STATUSES.includes(f.status) ? f.status : a.status;

  db.prepare(`
    UPDATE tb_activities SET title=?, summary=?, content=?, location=?, meet_time=?,
      budget=?, capacity=?, status=?, cover=?, updated_at=datetime('now','localtime')
    WHERE id=?`).run(
    title,
    pick(f, 'summary', a.summary, 200),
    pick(f, 'content', a.content, 8000),
    pick(f, 'location', a.location, 120),
    pick(f, 'meet_time', a.meet_time, 40),
    pick(f, 'budget', a.budget, 60),
    f.capacity === undefined ? a.capacity : Math.max(0, Math.min(999, Number(f.capacity) || 0)),
    status,
    f.cover === undefined ? a.cover : (tbUploadUrl(f.cover) || ''),
    a.id
  );
  res.json({ ok: true });
});

router.delete('/activities/:id', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const a = db.prepare('SELECT * FROM tb_activities WHERE id = ?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '活动不存在' });
  db.prepare('DELETE FROM tb_activities WHERE id = ?').run(a.id);          // 报名记录随外键 CASCADE 删除
  db.prepare('UPDATE tb_photos SET activity_id = NULL WHERE activity_id = ?').run(a.id); // 照片保留，转为「日常花絮」
  res.json({ ok: true });
});

/* ------------------------------ 活动报名 ------------------------------ */
router.post('/activities/:id/signup', auth.requireLogin, (req, res) => {
  const a = db.prepare('SELECT * FROM tb_activities WHERE id = ?').get(req.params.id);
  if (!a) return res.status(404).json({ error: '活动不存在' });
  if (a.status === 'cancelled') return res.status(400).json({ error: '该活动已取消' });
  if (a.status === 'done') return res.status(400).json({ error: '该活动已结束，不能再报名' });

  const f = req.body || {};
  const people = Math.max(1, Math.min(20, Number(f.people) || 1));
  const note = String(f.note || '').slice(0, 200);

  if (a.capacity > 0) {
    const others = db.prepare(
      'SELECT IFNULL(SUM(people),0) n FROM tb_signups WHERE activity_id = ? AND user_id <> ?'
    ).get(a.id, req.user.id).n;
    if (others + people > a.capacity)
      return res.status(400).json({ error: `人数已满（上限 ${a.capacity} 人，已有 ${others} 人）` });
  }

  db.prepare(`
    INSERT INTO tb_signups (activity_id, user_id, people, note) VALUES (?,?,?,?)
    ON CONFLICT(activity_id, user_id) DO UPDATE SET people = excluded.people, note = excluded.note`)
    .run(a.id, req.user.id, people, note);
  res.json({ ok: true });
});

router.delete('/activities/:id/signup', auth.requireLogin, (req, res) => {
  db.prepare('DELETE FROM tb_signups WHERE activity_id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

/* ------------------------------ 点子库 ------------------------------ */
router.get('/ideas', auth.requireLogin, (req, res) => {
  const kind = KINDS.includes(req.query.kind) ? req.query.kind : '';
  const items = db.prepare(`
    SELECT i.*, u.name AS author_name, u.avatar AS author_avatar,
      (SELECT COUNT(*) FROM tb_idea_likes l WHERE l.idea_id = i.id) AS like_count,
      EXISTS(SELECT 1 FROM tb_idea_likes l WHERE l.idea_id = i.id AND l.user_id = ?) AS liked
    FROM tb_ideas i LEFT JOIN users u ON u.id = i.author_id
    WHERE i.status = 'normal' ${kind ? 'AND i.kind = ?' : ''}
    ORDER BY like_count DESC, i.id ASC LIMIT 300`).all(...(kind ? [req.user.id, kind] : [req.user.id]));
  res.json({ items });
});

router.post('/ideas', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const title = String(f.title || '').trim();
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const kind = KINDS.includes(f.kind) ? f.kind : 'game';
  const info = db.prepare(
    'INSERT INTO tb_ideas (kind, title, content, meta, author_id) VALUES (?,?,?,?,?)'
  ).run(kind, cleanText(title, 80), cleanText(f.content, 2000),
        String(f.meta || '').slice(0, 80), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/ideas/:id', auth.requireLogin, (req, res) => {
  const i = db.prepare('SELECT * FROM tb_ideas WHERE id = ?').get(req.params.id);
  if (!i || i.status !== 'normal') return res.status(404).json({ error: '点子不存在' });
  if (i.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '只能编辑自己补充的点子' });
  const f = req.body || {};
  const title = String(f.title !== undefined ? f.title : i.title).trim().slice(0, 80);
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  db.prepare('UPDATE tb_ideas SET kind=?, title=?, content=?, meta=? WHERE id=?').run(
    KINDS.includes(f.kind) ? f.kind : i.kind,
    title,
    pick(f, 'content', i.content, 2000),
    pick(f, 'meta', i.meta, 80),
    i.id
  );
  res.json({ ok: true });
});

router.delete('/ideas/:id', auth.requireLogin, (req, res) => {
  const i = db.prepare('SELECT * FROM tb_ideas WHERE id = ?').get(req.params.id);
  if (!i) return res.status(404).json({ error: '点子不存在' });
  if (i.author_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '无权删除' });
  db.prepare("UPDATE tb_ideas SET status='deleted' WHERE id = ?").run(i.id);
  res.json({ ok: true });
});

router.post('/ideas/:id/like', auth.requireLogin, (req, res) => {
  const i = db.prepare("SELECT * FROM tb_ideas WHERE id = ? AND status='normal'").get(req.params.id);
  if (!i) return res.status(404).json({ error: '点子不存在' });
  const del = db.prepare('DELETE FROM tb_idea_likes WHERE idea_id = ? AND user_id = ?').run(i.id, req.user.id);
  let liked;
  if (del.changes) liked = 0;
  else {
    db.prepare('INSERT INTO tb_idea_likes (idea_id, user_id) VALUES (?,?)').run(i.id, req.user.id);
    liked = 1;
  }
  const like_count = db.prepare('SELECT COUNT(*) c FROM tb_idea_likes WHERE idea_id = ?').get(i.id).c;
  db.prepare('UPDATE tb_ideas SET likes = ? WHERE id = ?').run(like_count, i.id);  // 冗余计数，方便外部查询
  res.json({ ok: true, liked, like_count });
});

/* ------------------------------ 照片墙 ------------------------------ */
router.get('/photos', auth.requireLogin, (req, res) => {
  const items = db.prepare(`
    SELECT p.*, u.name AS uploader_name, a.title AS activity_title
    FROM tb_photos p
    LEFT JOIN users u ON u.id = p.uploader_id
    LEFT JOIN tb_activities a ON a.id = p.activity_id
    ORDER BY p.id DESC LIMIT 200`).all();
  res.json({ items });
});

router.post('/photos', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const url = tbUploadUrl(f.url);
  if (!url) return res.status(400).json({ error: '图片地址不合法（只接受本站上传的图片）' });
  const aid = Number(f.activity_id) || null;
  if (aid && !db.prepare('SELECT 1 FROM tb_activities WHERE id = ?').get(aid))
    return res.status(404).json({ error: '关联的活动不存在' });
  const info = db.prepare(
    'INSERT INTO tb_photos (activity_id, url, caption, uploader_id) VALUES (?,?,?,?)'
  ).run(aid, url, String(f.caption || '').slice(0, 120), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/photos/:id', auth.requireLogin, (req, res) => {
  const p = db.prepare('SELECT * FROM tb_photos WHERE id = ?').get(req.params.id);
  if (!p) return res.status(404).json({ error: '照片不存在' });
  if (p.uploader_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '无权删除' });
  db.prepare('DELETE FROM tb_photos WHERE id = ?').run(p.id);

  // 顺手清掉磁盘文件（仅限本模块的上传目录，避免误删别处引用的文件）
  try {
    const rel = p.url.replace(/^\/uploads\//, '');
    const root = path.resolve(require('./upload').UPLOAD_ROOT);
    const abs = path.resolve(root, rel);
    if (abs.startsWith(root) && fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch (e) { /* 文件删不掉不影响记录删除 */ }

  res.json({ ok: true });
});

module.exports = router;
