/**
 * 通知：子通知 + 定期通知（2026-11-10 十项需求第 3 条）
 * ============================================================================
 * 一、子通知
 *   一条大通知下面可以挂几条子通知，比如：
 *     「本周团学看板」 → 「青年大学习第 12 期」 / 「主题团日活动」 / 「志愿时长统计」
 *   子通知有自己的标题、正文、截止日期，仍然出现在首页通知栏里，
 *   只是在通知页里会缩进显示「属于：XXX」。
 *
 * 二、定期通知
 *   建一个「模板」，写好标题正文和频率（每周 / 每两周 / 每月），到点自动生成一条真通知。
 *   ★ 生成时机是「有人打开网站时顺手检查一次」（惰性生成），不依赖系统计划任务。
 *     好处：电脑关机期间不会堆积几十条补发；坏处：一直没人访问就不会生成。
 *     班级网站大家天天开，这个取舍是合适的。
 *   ★ 防重复：模板上记 last_run，同一天同一模板只生成一次（事务里再查一遍，防并发）。
 */
'use strict';
const express = require('express');
const router = express.Router();
const { db, localDateTime } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');

const REPEAT = ['weekly', 'biweekly', 'monthly'];
const REPEAT_LABEL = { weekly: '每周', biweekly: '每两周', monthly: '每月' };
const todayStr = () => localDateTime().slice(0, 10);
const clean = (v, n = 4000) => String(v == null ? '' : v).trim().slice(0, n);

/* ================================================================== */
/* 一、通知本体（含子通知）                                             */
/* ================================================================== */

/** 把扁平列表组装成「父 → 子」两层 */
function buildTree(rows) {
  const byId = new Map();
  for (const r of rows) { r.children = []; byId.set(r.id, r); }
  const tops = [];
  for (const r of rows) {
    const pid = Number(r.parent_id || 0);
    if (pid > 0 && byId.has(pid)) byId.get(pid).children.push(r);
    else tops.push(r);
  }
  for (const r of rows) r.children.sort((a, b) => a.id - b.id);
  return tops;
}

/** 列表：首页和通知页都用这个。默认返回顶级，带子通知 */
router.get('/', (req, res) => {
  const rows = db.prepare(
    `SELECT n.*, u.name AS author_name,
            (SELECT COUNT(*) FROM notices c WHERE c.parent_id = n.id) AS child_count,
            p.title AS parent_title
       FROM notices n
       LEFT JOIN users u ON u.id = n.author_id
       LEFT JOIN notices p ON p.id = n.parent_id
      ORDER BY n.priority DESC, n.id DESC LIMIT 300`
  ).all();

  if (req.query.flat === '1') return res.json({ items: rows });

  const tree = buildTree(rows).filter(r => Number(r.parent_id || 0) === 0);
  res.json({ items: tree, flat: rows.length });
});

/** 某条通知的详情（附带它的子通知） */
router.get('/:id(\\d+)', (req, res) => {
  const row = db.prepare(
    `SELECT n.*, u.name AS author_name, p.title AS parent_title
       FROM notices n LEFT JOIN users u ON u.id = n.author_id
       LEFT JOIN notices p ON p.id = n.parent_id WHERE n.id = ?`
  ).get(req.params.id);
  if (!row) return res.status(404).json({ error: '通知不存在' });
  row.children = db.prepare(
    `SELECT n.*, u.name AS author_name FROM notices n
      LEFT JOIN users u ON u.id = n.author_id
      WHERE n.parent_id = ? ORDER BY n.id`
  ).all(row.id);
  res.json({ item: row });
});

router.post('/', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = clean(f.title, 200);
  if (!title) return res.status(400).json({ error: '标题不能为空' });

  // 子通知：父必须存在，且父本身不能是子（只允许两层，避免嵌套到看不清）
  const parentId = Number(f.parent_id) || 0;
  if (parentId > 0) {
    const p = db.prepare('SELECT id, parent_id FROM notices WHERE id = ?').get(parentId);
    if (!p) return res.status(400).json({ error: '要挂的那条上级通知不存在' });
    if (Number(p.parent_id || 0) > 0) return res.status(400).json({ error: '只支持两层：子通知下面不能再挂子通知' });
  }

  const info = db.prepare(
    `INSERT INTO notices (title, content, author_id, is_headline, priority, attachments, deadline, parent_id)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(cleanText(title, 200), cleanText(f.content, 20000), req.user.id, f.is_headline ? 1 : 0,
        Number(f.priority) || 0, clean(f.attachments, 4000), clean(f.deadline, 40), parentId);
  res.json({ ok: true, id: info.lastInsertRowid, parent_id: parentId });
});

router.put('/:id(\\d+)', auth.requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM notices WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '通知不存在' });
  const f = req.body || {};
  const allow = ['title', 'content', 'is_headline', 'priority', 'attachments', 'deadline'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(['title','content'].includes(k) ? cleanText(f[k], k==='title'?200:20000) : f[k]); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.params.id);
  db.prepare(`UPDATE notices SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});

router.delete('/:id(\\d+)', auth.requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  // 删父通知时把子通知一起删掉，否则子通知会变成"孤儿"漂在列表里
  const kids = db.prepare('SELECT id FROM notices WHERE parent_id = ?').all(id).map(r => r.id);
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM notices WHERE parent_id = ?').run(id);
    db.prepare('DELETE FROM notices WHERE id = ?').run(id);
  });
  tx();
  res.json({ ok: true, deleted_children: kids.length });
});

/* ================================================================== */
/* 二、定期通知模板（必须放在 /:id 之前注册，否则 templates 会被当成 id） */
/* ================================================================== */

/**
 * 判断一个模板今天该不该生成。weekday: 1=周一 … 7=周日
 */
function shouldRun(tpl, now) {
  if (!Number(tpl.enabled)) return false;
  const ymd = localDateTime(now).slice(0, 10);
  if (tpl.last_run === ymd) return false;               // 今天已经生成过
  if (now.getHours() < Number(tpl.hour || 0)) return false;

  if (tpl.repeat_kind === 'monthly') {
    return now.getDate() === Math.min(28, Math.max(1, Number(tpl.monthday) || 1));
  }
  const jsDay = now.getDay() === 0 ? 7 : now.getDay();
  if (jsDay !== Number(tpl.weekday || 5)) return false;
  if (tpl.repeat_kind === 'biweekly') {
    // 「距 1970-01-05（周一）」的周数判断奇偶周，保证每个人算出来一样
    const d = new Date(now.getTime());
    d.setHours(0, 0, 0, 0);
    const weeks = Math.floor((d.getTime() - new Date(1970, 0, 5).getTime()) / (7 * 864e5));
    return weeks % 2 === 0;
  }
  return true;   // weekly
}

/** 惰性生成：把到点该发的定期通知补出来。幂等，随便调多少次都不会重复。 */
function runDueTemplates(now = new Date()) {
  let tpls = [];
  try { tpls = db.prepare('SELECT * FROM notice_templates WHERE enabled = 1').all(); } catch (e) { return 0; }
  let made = 0;
  for (const tpl of tpls) {
    let due = false;
    try { due = shouldRun(tpl, new Date(now.getTime())); } catch (e) { due = false; }
    if (!due) continue;
    const ymd = localDateTime(now).slice(0, 10);
    try {
      let ok = false;
      const tx = db.transaction(() => {
        const again = db.prepare('SELECT last_run FROM notice_templates WHERE id = ?').get(tpl.id);
        if (!again || again.last_run === ymd) return;        // 并发的另一个请求已经生成过
        const title = String(tpl.title).replace(/\{date\}/g, ymd);
        db.prepare(
          `INSERT INTO notices (title, content, author_id, is_headline, priority, template_id)
           VALUES (?,?,?,?,?,?)`
        ).run(title, tpl.content || '', tpl.author_id || null, tpl.is_headline ? 1 : 0,
              Number(tpl.priority) || 0, tpl.id);
        db.prepare('UPDATE notice_templates SET last_run = ? WHERE id = ?').run(ymd, tpl.id);
        ok = true;
      });
      tx();
      if (ok) made++;
    } catch (e) { /* 单条失败不影响其它模板 */ }
  }
  return made;
}

router.get('/templates/list', auth.requireAdmin, (req, res) => {
  runDueTemplates();   // 打开这个页面时顺手补发一次
  const rows = db.prepare(
    `SELECT t.*, u.name AS author_name FROM notice_templates t
       LEFT JOIN users u ON u.id = t.author_id ORDER BY t.id`
  ).all();
  const WD = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  res.json({
    items: rows.map(t => ({
      ...t,
      repeat_label: REPEAT_LABEL[t.repeat_kind] || t.repeat_kind,
      when_label: t.repeat_kind === 'monthly'
        ? `每月 ${t.monthday} 日 ${t.hour}:00`
        : `${REPEAT_LABEL[t.repeat_kind]}${WD[t.weekday] || ''} ${t.hour}:00`
    }))
  });
});

router.post('/templates', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = clean(f.title, 200);
  if (!title) return res.status(400).json({ error: '模板标题不能为空' });
  const kind = REPEAT.includes(f.repeat_kind) ? f.repeat_kind : 'weekly';
  const info = db.prepare(
    `INSERT INTO notice_templates (title, content, repeat_kind, weekday, monthday, hour, is_headline, priority, enabled, author_id)
     VALUES (?,?,?,?,?,?,?,?,?,?)`
  ).run(cleanText(title, 200), cleanText(f.content, 20000), kind,
        Math.min(7, Math.max(1, Number(f.weekday) || 5)),
        Math.min(28, Math.max(1, Number(f.monthday) || 1)),
        Math.min(23, Math.max(0, Number(f.hour) || 9)),
        f.is_headline ? 1 : 0, Number(f.priority) || 0,
        (f.enabled === false || f.enabled === 0) ? 0 : 1, req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.put('/templates/:id', auth.requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM notice_templates WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '模板不存在' });
  const f = req.body || {};
  const allow = ['title', 'content', 'repeat_kind', 'weekday', 'monthday', 'hour', 'is_headline', 'priority', 'enabled'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if (!sets.length) return res.json({ ok: true });
  vals.push(req.params.id);
  db.prepare(`UPDATE notice_templates SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  res.json({ ok: true });
});

router.delete('/templates/:id', auth.requireAdmin, (req, res) => {
  db.prepare('DELETE FROM notice_templates WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

/** 手动补发一条（班委想立刻补一期看板，不用等到周五） */
router.post('/templates/:id/run', auth.requireAdmin, (req, res) => {
  const tpl = db.prepare('SELECT * FROM notice_templates WHERE id = ?').get(req.params.id);
  if (!tpl) return res.status(404).json({ error: '模板不存在' });
  const ymd = todayStr();
  const title = String(tpl.title).replace(/\{date\}/g, ymd);
  const info = db.prepare(
    `INSERT INTO notices (title, content, author_id, is_headline, priority, template_id)
     VALUES (?,?,?,?,?,?)`
  ).run(title, tpl.content || '', tpl.author_id || req.user.id, tpl.is_headline ? 1 : 0,
        Number(tpl.priority) || 0, tpl.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

module.exports = router;
module.exports.runDueTemplates = runDueTemplates;
module.exports.buildTree = buildTree;
