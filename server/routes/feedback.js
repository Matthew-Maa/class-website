const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const { db } = require('../db');
const auth = require('../auth');
const security = require('../security');

const CATEGORIES = ['建议', '投诉', '表扬', '其他'];
// 去掉容易混淆的 0 O 1 I L
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function makeCode() {
  let s = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) s += ALPHABET[bytes[i] % ALPHABET.length];
  return s;
}

/* ----------------------------- 轻量限流（防刷） ----------------------------- */
// 内存计数：同一 IP 在时间窗内的提交次数上限，避免公开意见箱被机器人刷屏
const RATE = new Map(); // ip -> [timestamps]
function rateLimited(req, kind, max, windowMs) {
  // 可信链上的 IP 和 TCP 连接地址各记一份：伪造 X-Forwarded-For 也绕不过去。
  for (const ip of security.rateKeys(req)) {
    if (tooMany(kind + ':' + ip, max, windowMs)) return true;
  }
  return false;
}
function tooMany(ip, max, windowMs) {
  const now = Date.now();
  let arr = (RATE.get(ip) || []).filter(t => now - t < windowMs);
  if (arr.length >= max) { RATE.set(ip, arr); return true; }
  arr.push(now);
  RATE.set(ip, arr);
  if (RATE.size > 5000) { // 偶尔清理，避免内存无限增长
    for (const [k, v] of RATE) if (!v.some(t => now - t < windowMs)) RATE.delete(k);
  }
  return false;
}

/* ------------------------- 匿名提交（无需登录，不记录身份） ------------------------- */
router.post('/', (req, res) => {
  if (rateLimited(req, 'post', 6, 10 * 60 * 1000)) {
    return res.status(429).json({ error: '提交过于频繁，请 10 分钟后再试' });
  }
  const { category, content, contact } = req.body || {};
  const text = String(content || '').trim();
  if (text.length < 4) return res.status(400).json({ error: '内容太短了，请至少写 4 个字' });
  if (text.length > 5000) return res.status(400).json({ error: '内容过长（最多 5000 字）' });
  const cat = CATEGORIES.includes(category) ? category : '建议';
  let code = makeCode();
  // 避免极小概率重复
  while (db.prepare('SELECT 1 FROM feedback WHERE code = ?').get(code)) code = makeCode();
  const info = db.prepare(
    'INSERT INTO feedback (code, category, content, contact) VALUES (?,?,?,?)'
  ).run(code, cat, text, String(contact || '').trim().slice(0, 100));
  res.json({ ok: true, id: info.lastInsertRowid, code });
});

// 凭查询码查看进度（无需登录；仅凭码访问，不暴露其它信息）
router.get('/query', (req, res) => {
  if (rateLimited(req, 'query', 40, 10 * 60 * 1000)) {
    return res.status(429).json({ error: '查询过于频繁，请稍后再试' });
  }
  const code = String(req.query.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: '请输入查询码' });
  const row = db.prepare(
    'SELECT id, code, category, content, status, reply, created_at, updated_at FROM feedback WHERE code = ?'
  ).get(code);
  if (!row) return res.status(404).json({ error: '查询码不存在，请核对后重试' });
  res.json({ item: row });
});

/* ------------------------------- 管理员 ------------------------------- */
router.get('/stats', auth.requireAdmin, (req, res) => {
  const pending = db.prepare("SELECT COUNT(*) c FROM feedback WHERE status = 'pending'").get().c;
  const total = db.prepare('SELECT COUNT(*) c FROM feedback').get().c;
  res.json({ pending, total, done: total - pending });
});

router.get('/', auth.requireAdmin, (req, res) => {
  const { status, category } = req.query;
  const where = [], params = [];
  if (status) { where.push('status = ?'); params.push(status); }
  if (category) { where.push('category = ?'); params.push(category); }
  const rows = db.prepare(
    `SELECT * FROM feedback ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY (status = 'pending') DESC, id DESC LIMIT 500`
  ).all(...params);
  res.json({ items: rows, categories: CATEGORIES });
});

// 标记处理状态 / 回复
router.post('/:id/status', auth.requireAdmin, (req, res) => {
  const { status, reply } = req.body || {};
  const f = db.prepare('SELECT * FROM feedback WHERE id = ?').get(req.params.id);
  if (!f) return res.status(404).json({ error: '不存在' });
  const st = ['pending', 'done'].includes(status) ? status : f.status;
  const rp = reply === undefined ? f.reply : String(reply);
  db.prepare("UPDATE feedback SET status = ?, reply = ?, updated_at = datetime('now','localtime') WHERE id = ?")
    .run(st, rp, f.id);
  res.json({ ok: true });
});

router.delete('/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM feedback WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
