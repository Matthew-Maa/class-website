/**
 * 生日祝福接口
 *
 *   GET    /api/birthday/today       公开：今天的寿星 + 祝福语 + 生日照片（首页滚动 / 轮播用）
 *   POST   /api/birthday/photos      登录：寿星本人当天上传照片（进首页轮播，次日自动清除）
 *   DELETE /api/birthday/photos/:id  登录：删除自己的生日照片
 *   PUT    /api/birthday/wish        登录：寿星本人当天自定义祝福语
 */
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');
const B = require('../birthday');

/** 每人每天最多上传几张（防止刷屏，也避免首页轮播被一个人占满） */
const MAX_PHOTOS_PER_DAY = 9;

/* ------------------------------ 今天的生日 ------------------------------ */
router.get('/today', (req, res) => {
  // 每次访问顺手清理过期数据（便宜、幂等；另有服务端定时任务兜底）
  B.cleanupExpired();

  if (!B.birthdayEnabled()) {
    return res.json({ enabled: false, date: B.todayStr(), items: [], me: null });
  }
  const day = B.todayStr();
  B.ensureWishes(day);

  const wishes = db.prepare(
    `SELECT w.user_id, w.message, u.name, u.avatar
     FROM birthday_wishes w JOIN users u ON u.id = w.user_id
     WHERE w.day = ? ORDER BY w.id ASC`
  ).all(day);

  const photos = db.prepare(
    'SELECT id, user_id, url, caption FROM birthday_photos WHERE day = ? ORDER BY id ASC'
  ).all(day);
  const byUser = new Map();
  for (const p of photos) {
    if (!byUser.has(p.user_id)) byUser.set(p.user_id, []);
    byUser.get(p.user_id).push(p);
  }

  const items = wishes.map(w => ({
    user_id: w.user_id,
    name: w.name,
    avatar: w.avatar || '',
    message: w.message || '',
    photos: byUser.get(w.user_id) || []
  }));

  const mine = req.user ? items.find(x => x.user_id === req.user.id) : null;
  res.json({
    enabled: true,
    date: day,
    items,
    me: req.user ? {
      is_birthday: !!mine,
      can_upload: !!mine,
      max_photos: MAX_PHOTOS_PER_DAY,
      photos: mine ? mine.photos : [],
      message: mine ? mine.message : ''
    } : null
  });
});

/* ------------------------------ 上传生日照片 ------------------------------ */
router.post('/photos', auth.requireLogin, (req, res) => {
  if (!B.birthdayEnabled()) return res.status(403).json({ error: '生日功能已关闭' });
  const day = B.todayStr();
  const isToday = B.celebrantsOn(day).some(u => u.id === req.user.id);
  if (!isToday) return res.status(403).json({ error: '只有今天过生日的同学才能上传生日照片' });

  const { url, caption } = req.body || {};
  if (!url) return res.status(400).json({ error: '请先上传图片' });
  if (!B.localPathOf(url)) return res.status(400).json({ error: '非法的图片地址' });

  const n = db.prepare('SELECT COUNT(*) c FROM birthday_photos WHERE user_id = ? AND day = ?')
    .get(req.user.id, day).c;
  if (n >= MAX_PHOTOS_PER_DAY)
    return res.status(400).json({ error: `今天最多上传 ${MAX_PHOTOS_PER_DAY} 张，明天会自动清空` });

  const info = db.prepare(
    'INSERT INTO birthday_photos (user_id, day, url, caption) VALUES (?,?,?,?)'
  ).run(req.user.id, day, url, String(caption || '').slice(0, 100));
  res.json({ ok: true, id: info.lastInsertRowid });
});

/* ------------------------------ 删除自己的生日照片 ------------------------------ */
router.delete('/photos/:id', auth.requireLogin, (req, res) => {
  const row = db.prepare('SELECT * FROM birthday_photos WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '照片不存在' });
  if (row.user_id !== req.user.id && !auth.isAdmin(req.user))
    return res.status(403).json({ error: '只能删除自己上传的生日照片' });
  db.prepare('DELETE FROM birthday_photos WHERE id = ?').run(row.id);
  const p = B.localPathOf(row.url);
  if (p) { try { require('fs').unlinkSync(p); } catch (e) { /* 文件可能已不在 */ } }
  res.json({ ok: true });
});

/* ------------------------------ 自定义祝福语 ------------------------------ */
router.put('/wish', auth.requireLogin, (req, res) => {
  if (!B.birthdayEnabled()) return res.status(403).json({ error: '生日功能已关闭' });
  const day = B.todayStr();
  const isToday = B.celebrantsOn(day).some(u => u.id === req.user.id);
  if (!isToday) return res.status(403).json({ error: '只有今天过生日的同学才能修改祝福语' });

  const msg = String((req.body || {}).message || '').trim().slice(0, 200);
  if (!msg) return res.status(400).json({ error: '祝福语不能为空' });
  B.ensureWishes(day);
  db.prepare('UPDATE birthday_wishes SET message = ? WHERE user_id = ? AND day = ?')
    .run(msg, req.user.id, day);
  res.json({ ok: true, message: msg });
});

module.exports = router;
