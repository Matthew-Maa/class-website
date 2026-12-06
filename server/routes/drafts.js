/**
 * 草稿箱：每人一份，自动保存输入到一半的内容
 * ============================================================================
 * 前端边打字边存本机 localStorage（最快、断网也不丢），同时防抖同步到这里，
 * 这样换一台设备 / 清了浏览器缓存，草稿还在自己账号里。
 * 草稿按 (user_id, key) 隔离，谁也读不到别人的。
 */
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');

const MAX_KEY = 200;
const MAX_BYTES = 200 * 1024;   // 单条草稿最多 200KB
const MAX_ITEMS = 120;          // 每人最多 120 条，超了丢最旧的

function cleanKey(v) {
  return String(v || '').trim().slice(0, MAX_KEY);
}
function safeJson(v) {
  try { return JSON.parse(v); } catch (e) { return {}; }
}

router.use(auth.requireLogin);

// 我的草稿列表
router.get('/', (req, res) => {
  const rows = db.prepare(
    'SELECT key, title, page, data, updated_at FROM drafts WHERE user_id = ? ORDER BY updated_at DESC, key ASC'
  ).all(req.user.id);
  res.json({
    count: rows.length,
    items: rows.map(r => ({ ...r, data: safeJson(r.data) }))
  });
});

// 存一条（key 相同就是覆盖）
router.put('/', (req, res) => {
  const f = req.body || {};
  const key = cleanKey(f.key);
  if (!key) return res.status(400).json({ error: '草稿标识不能为空' });
  const data = JSON.stringify(f.data ?? {});
  if (Buffer.byteLength(data) > MAX_BYTES)
    return res.status(413).json({ error: '这条草稿太长了，请精简后分几次保存' });

  db.prepare(`
    INSERT INTO drafts (user_id, key, title, page, data, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
    ON CONFLICT(user_id, key) DO UPDATE SET
      title = excluded.title, page = excluded.page,
      data = excluded.data, updated_at = excluded.updated_at
  `).run(req.user.id, key, String(f.title || '').slice(0, 120), String(f.page || '').slice(0, 200), data);

  // 只保留最近 MAX_ITEMS 条
  db.prepare(`
    DELETE FROM drafts WHERE user_id = ? AND key NOT IN (
      SELECT key FROM drafts WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?
    )
  `).run(req.user.id, req.user.id, MAX_ITEMS);

  res.json({ ok: true, key });
});

// 删一条（提交成功后用）
router.delete('/one', (req, res) => {
  const key = cleanKey(req.body && req.body.key);
  if (!key) return res.status(400).json({ error: '草稿标识不能为空' });
  db.prepare('DELETE FROM drafts WHERE user_id = ? AND key = ?').run(req.user.id, key);
  res.json({ ok: true });
});

// 清空我的全部草稿
router.delete('/', (req, res) => {
  const r = db.prepare('DELETE FROM drafts WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true, cleared: r.changes });
});

module.exports = router;
