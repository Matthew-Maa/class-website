const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');

// 列表（首页轮播 + 风采页）
router.get('/', (req, res) => {
  const onlyPublished = !auth.isAdmin(req.user);
  const where = onlyPublished ? "WHERE status='published'" : '';
  /*
    2026-11-19 加 limit / 字段裁剪：首页只要「合影优先 + 每个活动 2 张」最多 18 条，
    但原来一次把 148 条全查出来（含 uploader_name、描述等），打包 50KB JSON。
    全班在手机流量下打开首页，这 50KB 是白花的。
    现在：
      ?limit=N  只取前 N 条（首页传 24，留点余量给「生日照片置顶」）
      默认仍然全量返回（相册页要用），只是顺手去掉几个首页用不到的重字段。
  */
  /* ★ 注意这个边界：不能写成 Math.max(1, parseInt(x) || 0) ——
     不传 limit 时是 0（表示「不限」），Math.max(1, 0) 会把它抬成 1，
     结果「不带参数的请求只返回 1 条」（2026-11-19 实测踩到）。
     0 就是 0，只有明确传了正数才加 LIMIT。 */
  const raw = parseInt(req.query.limit, 10);
  const limit = Number.isFinite(raw) && raw > 0 ? Math.min(500, raw) : 0;
  /* 字段按真实表结构写（PRAGMA table_info(gallery)：
     id,title,description,url,type,category,cover,uploader_id,sort_order,status,created_at）
     这里特意只挑首页/列表真正要用的列，description 这类长文本不取。 */
  const sql =
    `SELECT g.id, g.title, g.category, g.url, g.cover, g.type, g.created_at,
            g.uploader_id, g.status, g.sort_order, u.name AS uploader_name
     FROM gallery g
     LEFT JOIN users u ON u.id = g.uploader_id
     ${where} ORDER BY g.sort_order ASC, g.id DESC` + (limit ? ' LIMIT ' + limit : '');
  const rows = db.prepare(sql).all();
  res.json({ items: rows, total: rows.length, limited: !!limit });
});

// 详情
router.get('/:id', (req, res) => {
  const row = db.prepare(
    `SELECT g.*, u.name AS uploader_name FROM gallery g
     LEFT JOIN users u ON u.id = g.uploader_id WHERE g.id = ?`
  ).get(req.params.id);
  if (!row || (row.status !== 'published' && !auth.isAdmin(req.user)))
    return res.status(404).json({ error: '内容不存在' });
  res.json({ item: row });
});

// 新增（管理员）
router.post('/', auth.requireAdmin, (req, res) => {
  const { title, description, url, type, category, cover } = req.body || {};
  if (!title || !url) return res.status(400).json({ error: '标题和文件不能为空' });
  const info = db.prepare(
    `INSERT INTO gallery (title, description, url, type, category, cover, uploader_id, sort_order)
     VALUES (?,?,?,?,?,?,?, (SELECT IFNULL(MAX(sort_order),0)+1 FROM gallery))`
  ).run(title, description || '', url, type || 'image', category || '班级活动', cover || '', req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

// 编辑（管理员）
router.put('/:id', auth.requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM gallery WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '内容不存在' });
  const f = req.body || {};
  const allow = ['title', 'description', 'url', 'type', 'category', 'cover', 'sort_order', 'status'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.params.id);
  db.prepare(`UPDATE gallery SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});

// 删除（管理员）
router.delete('/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM gallery WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
