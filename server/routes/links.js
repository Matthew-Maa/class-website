/**
 * 网站链接大全（2026-11-10 十项需求第 5 条）
 * ============================================================================
 * 一份"班里人真的会用到的网址"，按分类收好，省得每次到处问。
 *
 * 安全考虑：
 *   - 只允许 http/https，禁止 javascript: / data: 之类的伪协议（点一下就执行脚本）。
 *   - 校验通过后统一用 https 跳转（学校站点基本都支持；个别只支持 http 的保留原样）。
 *   - 首次启动写入一批预置链接，之后管理员的增删改都以数据库为准，不会被种子覆盖。
 */
'use strict';
const express = require('express');
const router = express.Router();
const { db } = require('../db');
const auth = require('../auth');

const clean = (v, n = 500) => String(v == null ? '' : v).trim().slice(0, n);

/** 只放行 http/https，其它一律拒绝 */
function safeUrl(raw) {
  const s = clean(raw, 500);
  if (!s) return '';
  let u;
  try { u = new URL(s); } catch (e) { return ''; }
  if (!/^https?:$/.test(u.protocol)) return '';
  return u.toString();
}

/* 预置清单：只在「表里一条都没有」时写入一次 */
const SEED = [
  // —— 每天最常用 ——
  ['教务系统', 'https://jw.example.edu.cn/', '学习', '选课、查成绩、看课表', '📚', 10, 1],
  ['综合教务（老版）', 'https://mis.teach.example.edu.cn/', '学习', '部分老功能还要来这里', '📖', 9, 1],
  ['网上服务大厅', 'https://i.example.edu.cn/', '入门', '一个入口找全校各种服务', '🏛️', 20, 1],
  ['统一身份认证', 'https://passport.example.edu.cn/', '入门', '改密码、忘记密码就从这进', '🔑', 19, 1],
  ['邮箱（学生）', 'https://mail.example.edu.cn/', '入门', '和老师通信、收学校通知', '✉️', 18, 1],
  ['Blackboard 网络教学', 'https://www.bb.example.edu.cn/', '学习', '课件、作业提交、课程通知', '🎓', 15, 1],
  ['第二课堂', 'https://dekt.example.edu.cn/', '事务', '活动、志愿时长、素拓学分', '🎯', 12, 1],

  // —— 学习资源 ——
  ['图书馆', 'https://lib.example.edu.cn/', '学习', '借书、查文献、找数据库', '📕', 14, 1],
  ['图书馆座位预约', 'https://libseat.example.edu.cn/', '学习', '期末抢座靠它', '💺', 13, 1],
  ['超算中心', 'https://scc.example.edu.cn/', '科研', '跑大计算、要 GPU 的地方', '🖥️', 8, 1],
  ['Vlab 虚拟实验平台', 'https://vlab.example.edu.cn/', '科研', '远程 Linux 虚拟机（校内网或隧道）', '🧪', 7, 1],
  ['云盘', 'https://pan.example.edu.cn/', '工具', '存文件、分享大文件', '☁️', 11, 1],
  ['GitLab（校内代码托管）', 'https://git.example.edu.cn/', '科研', '课程项目托管', '🦊', 6, 1],
  ['网络通 / 上网服务', 'https://netfee.example.edu.cn/', '入门', '充网费、查流量', '🌐', 17, 1],
  ['校园网自助服务', 'https://selfservice.example.edu.cn/', '入门', '设备认证、报修网络', '🔧', 16, 1],

  // —— 学院与班务 ——
  ['学院主页', 'https://college.example.edu.cn/', '学院', '学院通知、教务安排', '🏫', 30, 0],
  ['教务处', 'https://www.teach.example.edu.cn/', '学院', '教学相关通知与规定', '📋', 29, 0],
  ['学生工作部（处）', 'https://xgb.example.edu.cn/', '事务', '奖助学金、勤工助学、心理中心', '🤝', 25, 0],
  ['就业信息网', 'https://job.example.edu.cn/', '事务', '实习、招聘、宣讲会', '💼', 22, 0],
  ['校医院', 'https://hospital.example.edu.cn/', '事务', '看病、体检、开证明', '🏥', 21, 0],

  // —— 校园生活 ——
  ['学校主页', 'https://www.example.edu.cn/', '入门', '新闻、公告总入口', '🏠', 40, 0],
  ['新闻中心', 'https://news.example.edu.cn/', '入门', '学校大事', '📰', 39, 0],
  ['后勤服务（一卡通/宿舍）', 'https://hq.example.edu.cn/', '生活', '充饭卡、宿舍报修', '🍚', 23, 1],
  ['场馆预约（体育）', 'https://sport.example.edu.cn/', '生活', '羽毛球、游泳、健身房', '🏸', 24, 1]
];

function seedLinks() {
  const n = db.prepare('SELECT COUNT(*) c FROM site_links').get().c;
  if (n > 0) return;
  const ins = db.prepare(
    `INSERT INTO site_links (title, url, category, description, icon, sort_order, need_login)
     VALUES (?,?,?,?,?,?,?)`
  );
  const tx = db.transaction(() => { for (const r of SEED) ins.run(...r); });
  tx();
  console.log('[seed] 网站链接大全：写入 ' + SEED.length + ' 条预置链接');
}
seedLinks();

/* ------------------------------- 接口 ------------------------------- */
router.get('/', (req, res) => {
  const rows = db.prepare(
    "SELECT * FROM site_links WHERE status = 'normal' ORDER BY category, sort_order DESC, id"
  ).all();
  // 分类顺序按「入门 → 学习 → 科研 → 事务 → 生活 → 学院 → 工具 → 其他」
  const ORDER = ['入门', '学习', '科研', '事务', '生活', '学院', '工具', '其他'];
  const groups = new Map();
  for (const r of rows) {
    const c = r.category || '其他';
    if (!groups.has(c)) groups.set(c, []);
    groups.get(c).push(r);
  }
  const list = [...groups.keys()].sort((a, b) => {
    const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  }).map(c => ({ category: c, items: groups.get(c) }));

  res.json({ groups: list, total: rows.length });
});

router.post('/', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = clean(f.title, 100);
  const url = safeUrl(f.url);
  if (!title) return res.status(400).json({ error: '名字不能为空' });
  if (!url) return res.status(400).json({ error: '网址要以 http:// 或 https:// 开头' });
  const info = db.prepare(
    `INSERT INTO site_links (title, url, category, description, icon, sort_order, need_login, created_by)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(title, url, clean(f.category, 20) || '其他', clean(f.description, 200),
        clean(f.icon, 8) || '🔗', Number(f.sort_order) || 0, f.need_login ? 1 : 0, req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/:id', auth.requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM site_links WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '这条链接不存在' });
  const f = req.body || {};
  if ('url' in f) {
    const u = safeUrl(f.url);
    if (!u) return res.status(400).json({ error: '网址要以 http:// 或 https:// 开头' });
    f.url = u;
  }
  const allow = ['title', 'url', 'category', 'description', 'icon', 'sort_order', 'need_login', 'status'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.params.id);
  db.prepare(`UPDATE site_links SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});

router.delete('/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM site_links WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

module.exports = router;
module.exports.safeUrl = safeUrl;
module.exports.SEED_COUNT = SEED.length;
