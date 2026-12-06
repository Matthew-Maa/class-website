/**
 * 班级团建 · 学习内容
 * ============================================================================
 * 和「班级活动」分开：这边只投放学习内容，那边是大家一起玩的活动。
 *
 * 内容原则（2026-11-06 站长要求）：
 *   本站不写任何自己组织的说明 / 表态文字，只登记「名称 + 来源 + 链接」。
 *   官网每期更新，写死在班里反而容易过时，也容易出问题。
 *
 * 打卡门禁：
 *   必须先点开过这条学习内容的链接（POST /studies/:id/open），
 *   才允许点「我已学习」。没点过直接调接口会被拒绝。
 *   取消打卡不受限制 —— 已经打过卡的人随时能撤销。
 */
'use strict';
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');

/** 页面不展示分类，这里只留一个中性的后台标记 */
const TAGS = ['学习', '其他'];

/** 只收 http/https 外链，挡掉 javascript: 和站内任意路径 */
function safeUrl(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 500) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString().slice(0, 500);
}

function findStudy(id) {
  return db.prepare("SELECT * FROM league_studies WHERE id = ? AND status = 'normal'").get(id);
}

function hasOpened(studyId, userId) {
  return !!db.prepare('SELECT 1 FROM league_opens WHERE study_id = ? AND user_id = ?').get(studyId, userId);
}

router.get('/studies', auth.requireLogin, (req, res) => {
  const items = db.prepare(`
    SELECT l.id, l.title, l.source, l.url, l.summary, l.tag, l.published_at, l.created_at,
      (SELECT COUNT(*) FROM league_reads r WHERE r.study_id = l.id) AS read_count,
      EXISTS(SELECT 1 FROM league_reads r WHERE r.study_id = l.id AND r.user_id = ?) AS read,
      EXISTS(SELECT 1 FROM league_opens o WHERE o.study_id = l.id AND o.user_id = ?) AS opened
    FROM league_studies l
    WHERE l.status = 'normal'
    ORDER BY l.id DESC
  `).all(req.user.id, req.user.id);
  res.json({ items });
});

router.post('/studies', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = String(f.title || '').trim().slice(0, 160);
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const url = safeUrl(f.url);
  if (url === null) return res.status(400).json({ error: '链接要以 http:// 或 https:// 开头' });
  if (!url) return res.status(400).json({ error: '请填学习内容的链接，同学要点开它才能打卡' });
  const info = db.prepare(`INSERT INTO league_studies
      (title, source, url, summary, tag, published_at, created_by) VALUES (?,?,?,?,?,?,?)`)
    .run(title, String(f.source || '').trim().slice(0, 120), url, '',
         TAGS.includes(f.tag) ? f.tag : '学习',
         String(f.published_at || '').trim().slice(0, 40), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/studies/:id', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const old = findStudy(req.params.id);
  if (!old) return res.status(404).json({ error: '这条学习内容不存在' });
  const f = req.body || {};
  const sets = [], vals = [];
  if ('title' in f) {
    const t = String(f.title || '').trim().slice(0, 160);
    if (!t) return res.status(400).json({ error: '标题不能为空' });
    sets.push('title = ?'); vals.push(t);
  }
  for (const [k, max] of [['source', 120], ['published_at', 40]]) {
    if (k in f) { sets.push(`${k} = ?`); vals.push(String(f[k] || '').trim().slice(0, max)); }
  }
  let urlChanged = false;
  if ('url' in f) {
    const u = safeUrl(f.url);
    if (u === null) return res.status(400).json({ error: '链接要以 http:// 或 https:// 开头' });
    if (!u) return res.status(400).json({ error: '链接不能为空，同学要点开它才能打卡' });
    if (u !== (old.url || '')) urlChanged = true;
    sets.push('url = ?'); vals.push(u);
  }
  if ('tag' in f && TAGS.includes(f.tag)) { sets.push('tag = ?'); vals.push(f.tag); }
  // 说明文字不再投放：显式传空就清掉，传了也不展示
  if ('summary' in f) { sets.push('summary = ?'); vals.push(''); }
  if (sets.length) {
    vals.push(old.id);
    db.prepare(`UPDATE league_studies SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }
  // 换了链接 ⇒ 之前点开的记录作废，必须重新点新链接才能打卡
  if (urlChanged) db.prepare('DELETE FROM league_opens WHERE study_id = ?').run(old.id);
  res.json({ ok: true, url_changed: urlChanged ? 1 : 0 });
});

router.delete('/studies/:id', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const id = req.params.id;
  db.transaction(() => {
    db.prepare("UPDATE league_studies SET status = 'deleted' WHERE id = ?").run(id);
    // 软删除不会触发外键 CASCADE，这里手动清掉打卡与打开记录
    db.prepare('DELETE FROM league_reads WHERE study_id = ?').run(id);
    db.prepare('DELETE FROM league_opens WHERE study_id = ?').run(id);
  })();
  res.json({ ok: true });
});

/**
 * 记一次「点开了链接」。
 * 前端在 <a> 上挂点击事件调用，不拦跳转；刷新页面后 opened 仍为真。
 */
router.post('/studies/:id/open', auth.requireLogin, (req, res) => {
  const s = findStudy(req.params.id);
  if (!s) return res.status(404).json({ error: '这条学习内容不存在' });
  db.prepare('INSERT OR IGNORE INTO league_opens (study_id, user_id) VALUES (?,?)')
    .run(s.id, req.user.id);
  res.json({ ok: true, opened: 1 });
});

/**
 * 「我已学习」打卡：一人一条，重复点不重复计数。
 * 门禁：这条有链接、且本人还没点开过 ⇒ 拒绝。取消打卡不设门禁。
 */
router.post('/studies/:id/read', auth.requireLogin, (req, res) => {
  const s = findStudy(req.params.id);
  if (!s) return res.status(404).json({ error: '这条学习内容不存在' });
  const on = !(req.body && req.body.cancel);
  if (on && s.url && !hasOpened(s.id, req.user.id)) {
    return res.status(403).json({ error: '请先点开学习内容链接，看完再打卡' });
  }
  if (on) db.prepare('INSERT OR IGNORE INTO league_reads (study_id, user_id) VALUES (?,?)').run(s.id, req.user.id);
  else db.prepare('DELETE FROM league_reads WHERE study_id = ? AND user_id = ?').run(s.id, req.user.id);
  const read_count = db.prepare('SELECT COUNT(*) c FROM league_reads WHERE study_id = ?').get(s.id).c;
  res.json({ ok: true, read: on ? 1 : 0, read_count });
});

module.exports = router;
