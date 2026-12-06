/**
 * 学习资料共享角（WB07，2026-10-02 增强）
 *
 * 原有能力：按课程分类、搜索、上传（≤1GB）、下载计数、作者/管理员可改删。
 * 本轮新增：
 *   1. 每份资料多三个字段 —— 类型（课件/真题/笔记/答案/其他）、年份学期、一句话评价；
 *   2. 列表支持按「课程 × 类型」双维筛选；
 *   3. `GET /archive` 一键打包：把当前筛选下的本站文件打成一个 zip（含资料清单.md），
 *      复用 server/zip.js（纯 Node，零依赖），外链与缺失文件在清单里如实列出。
 *
 * 权限：所有接口都要登录（班内共享，不对外）。
 */
const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const os = require('os');
const { db } = require('../db');
const auth = require('../auth');
const { zip } = require('../zip');

const PUBLIC_ROOT = path.resolve(path.join(__dirname, '..', '..', 'public'));

// 资料分类：本学期课程 + 常用分类
const COURSES = [
  '数学分析(B1)', '力学A', '化学原理B', '计算机程序设计',
  '科学、技术与工程导论', '先进制造实践', '思想道德与法治',
  '习近平新时代中国特色社会主义思想概论',
  '英语', '竞赛与科研', '考研/保研', '其他'
];

// 资料类型（WB07 共享角约定）
const KINDS = ['课件', '真题', '笔记', '答案', '其他'];

function normCourse(v) {
  const s = String(v || '').trim();
  return COURSES.includes(s) ? s : '其他';
}
function normKind(v) {
  const s = String(v || '').trim();
  return KINDS.includes(s) ? s : '其他';
}

router.get('/courses', auth.requireLogin, (req, res) => res.json({ items: COURSES, kinds: KINDS }));

// 列表（支持 课程 × 类型 × 关键词 三重筛选）
router.get('/', auth.requireLogin, (req, res) => {
  const { course, kind, q } = req.query;
  const where = ["r.status = 'normal'"], params = [];
  if (course) { where.push('r.course = ?'); params.push(course); }
  if (kind) { where.push('r.kind = ?'); params.push(kind); }
  if (q) {
    where.push('(r.title LIKE ? OR r.description LIKE ? OR r.review LIKE ?)');
    params.push('%' + q + '%', '%' + q + '%', '%' + q + '%');
  }
  const rows = db.prepare(`
    SELECT r.*, u.name AS uploader_name, u.avatar AS uploader_avatar
    FROM resources r LEFT JOIN users u ON u.id = r.uploader_id
    WHERE ${where.join(' AND ')}
    ORDER BY r.id DESC LIMIT 300
  `).all(...params);

  // 各分类计数 + 各类型计数（用于筛选栏角标）
  const counts = {};
  for (const c of db.prepare("SELECT course, COUNT(*) n FROM resources WHERE status='normal' GROUP BY course").all()) {
    counts[c.course] = c.n;
  }
  const kindCounts = {};
  for (const c of db.prepare("SELECT kind, COUNT(*) n FROM resources WHERE status='normal' GROUP BY kind").all()) {
    kindCounts[c.kind] = c.n;
  }
  res.json({ items: rows, courses: COURSES, kinds: KINDS, counts, kindCounts, total: rows.length });
});

// 一键打包归档（注意：必须放在 '/:id' 之前，否则会被当成 id 匹配）
router.get('/archive', auth.requireLogin, (req, res) => {
  const { course, kind } = req.query;
  const where = ["r.status = 'normal'"], params = [];
  if (course) { where.push('r.course = ?'); params.push(course); }
  if (kind) { where.push('r.kind = ?'); params.push(kind); }

  const rows = db.prepare(`
    SELECT r.*, u.name AS uploader_name
    FROM resources r LEFT JOIN users u ON u.id = r.uploader_id
    WHERE ${where.join(' AND ')}
    ORDER BY r.course, r.kind, r.id
  `).all(...params);
  if (!rows.length) return res.status(400).json({ error: '当前筛选下没有资料可打包' });

  const entries = [];
  const packed = [];   // 与 entries 一一对应（不含清单本身），用于生成清单表
  const skipped = [];
  const used = new Set();

  for (const r of rows) {
    if (/^https?:\/\//i.test(r.url || '')) { skipped.push({ r, why: '外链（不在本站，无法打包）' }); continue; }
    const rel = String(r.url || '').replace(/^\//, '');
    const abs = path.resolve(PUBLIC_ROOT, rel);
    if (!abs.startsWith(PUBLIC_ROOT) || !fs.existsSync(abs)) { skipped.push({ r, why: '文件缺失' }); continue; }

    const base = path.basename(r.url);
    const ext = path.extname(base);
    const stem = path.basename(base, ext);
    let name = `${r.course}/${r.kind}/${base}`;
    let i = 2;
    while (used.has(name)) name = `${r.course}/${r.kind}/${stem}_${i++}${ext}`;
    used.add(name);
    entries.push({ name, src: abs });
    packed.push({ name, r });
  }

  const now = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const humanTime = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

  const md = [
    '# 本班学习资料 · 归档包',
    '',
    `- 导出时间：${humanTime}`,
    `- 筛选条件：课程 = ${course || '全部'} ｜ 类型 = ${kind || '全部'}`,
    `- 已打包文件：**${entries.length}** 个 ｜ 未打包：${skipped.length} 条`,
    '',
    '> 本包由班级网站「学习资料」页一键生成，**仅限班内学习交流，请勿外传**。',
    '',
    '## 资料清单',
    '',
    '| # | 课程 | 类型 | 学期 | 资料名 | 上传人 | 下载 |',
    '|---|---|---|---|---|---|---|',
    ...packed.map((p, i) => `| ${i + 1} | ${p.r.course} | ${p.r.kind} | ${p.r.term || '—'} | ${p.r.title} | ${p.r.uploader_name || '—'} | ${p.r.downloads} |`),
    '',
    skipped.length ? '## 未能打包的条目\n' : '',
    ...skipped.map(s => `- [${s.why}] ${s.r.title} —— ${s.r.url}`),
    ''
  ].join('\n');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'res-archive-'));
  try {
    const manifest = path.join(tmpDir, '资料清单.md');
    fs.writeFileSync(manifest, md, 'utf8');
    entries.unshift({ name: '资料清单.md', src: manifest });

    const zipName = `本班学习资料_${stamp}.zip`;
    const outZip = path.join(tmpDir, zipName);
    zip(outZip, entries);

    res.download(outZip, zipName, (err) => {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    });
  } catch (e) {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    res.status(500).json({ error: '打包失败：' + e.message });
  }
});

// 详情
router.get('/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare(`
    SELECT r.*, u.name AS uploader_name, u.avatar AS uploader_avatar
    FROM resources r LEFT JOIN users u ON u.id = r.uploader_id WHERE r.id = ?`).get(req.params.id);
  if (!r) return res.status(404).json({ error: '资料不存在' });
  res.json({ item: r });
});

// 上传资料
router.post('/', auth.requireLogin, (req, res) => {
  if (auth.isMuted(req.user)) return res.status(403).json({ error: '你已被禁言，暂不能上传资料' });
  const { title, description, course, kind, term, review, url, file_type, size } = req.body || {};
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  if (!url) return res.status(400).json({ error: '请上传文件或填写链接' });
  const info = db.prepare(
    `INSERT INTO resources (title, description, course, kind, term, review, url, file_type, size, uploader_id)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(
    String(title).slice(0, 120),
    String(description || '').slice(0, 500),
    normCourse(course),
    normKind(kind),
    String(term || '').slice(0, 40),
    String(review || '').slice(0, 100),
    url, file_type || 'file', Number(size) || 0, req.user.id
  );
  res.json({ ok: true, id: info.lastInsertRowid });
});

// 编辑（作者或管理员）
router.put('/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM resources WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '资料不存在' });
  if (r.uploader_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权修改' });
  const f = req.body || {};
  const allow = ['title', 'description', 'course', 'kind', 'term', 'review', 'url', 'file_type'];
  const sets = [], vals = [];
  for (const k of allow) {
    if (k in f) {
      let v = f[k];
      if (k === 'course') v = normCourse(v);
      if (k === 'kind') v = normKind(v);
      sets.push(`${k} = ?`); vals.push(v);
    }
  }
  if (sets.length) { vals.push(r.id); db.prepare(`UPDATE resources SET ${sets.join(', ')} WHERE id = ?`).run(...vals); }
  res.json({ ok: true });
});

// 删除（作者或管理员）
router.delete('/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM resources WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '资料不存在' });
  if (r.uploader_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare("UPDATE resources SET status = 'deleted' WHERE id = ?").run(r.id);
  res.json({ ok: true });
});

// 下载（计数后跳转；外链也可）
router.get('/:id/download', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM resources WHERE id = ?').get(req.params.id);
  if (!r || r.status !== 'normal') return res.status(404).json({ error: '资料不存在' });
  db.prepare('UPDATE resources SET downloads = downloads + 1 WHERE id = ?').run(r.id);
  if (/^https?:\/\//i.test(r.url)) return res.redirect(r.url);
  // 本地文件：直接下载；文件缺失时给出明确提示而不是跳到静态 404
  const rel = String(r.url || '').replace(/^\//, '');
  const file = path.join(__dirname, '..', '..', 'public', rel);
  if (!file.startsWith(path.join(__dirname, '..', '..', 'public')) || !fs.existsSync(file)) {
    return res.status(404).json({ error: '文件已丢失，请联系上传者重新上传' });
  }
  res.download(file, path.basename(r.url), (err) => {
    if (err && !res.headersSent) res.status(500).json({ error: '下载失败：' + err.message });
  });
});

module.exports = router;
module.exports.COURSES = COURSES;
module.exports.KINDS = KINDS;
