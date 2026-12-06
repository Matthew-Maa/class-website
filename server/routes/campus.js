/**
 * 在校状态 / 请假 / 身体状况（2026-11-10 十项需求第 1、2 条）
 * ============================================================================
 * 第 1 条：离校返校状态
 *   - 每个人自己申报「在校 / 离校 + 去向 + 预计返校日」
 *   - 登录时顺手记一次 IP 的粗略归属地，放在申报记录上供班委核对
 *   - 隐私：IP 和归属地**只有管理员看得到**，同学之间只看在校/离校这个状态本身
 *
 * 第 2 条：身体状况 + 请假
 *   - 身体状况一人一天一条，可以改（今天不舒服了随时补）
 *   - 请假走「提交 → 管理员审批」，审批结果会写回关联的离校申报
 *
 * 接口一览
 *   GET    /api/campus/my                 我的当前状态（申报 + 今天身体状况 + 我的请假）
 *   POST   /api/campus/status             提交 / 修改在校状态
 *   GET    /api/campus/roster             全班状态（同学看状态，管理员看 IP）
 *   POST   /api/campus/health             今天身体状况打卡
 *   GET    /api/campus/health             身体状况一览
 *   POST   /api/campus/leaves             提交请假
 *   GET    /api/campus/leaves             我的请假 / 管理员看全部
 *   GET    /api/campus/leaves/pending     待审批（管理员）
 *   POST   /api/campus/leaves/:id/review  审批（管理员）
 *   POST   /api/campus/leaves/:id/cancel  撤销自己的请假
 */
'use strict';
const express = require('express');
const router = express.Router();
const { db, localDateTime } = require('../db');
const auth = require('../auth');
const { maskSid, maskRows } = require('../mask');

const STATES = ['in', 'out'];
const HEALTH = ['good', 'mild', 'fever', 'see_doctor'];
const HEALTH_LABEL = { good: '正常', mild: '有点不舒服', fever: '发热', see_doctor: '已就医' };
const LEAVE_KINDS = ['事假', '病假', '其他'];

const today = () => localDateTime().slice(0, 10);
const isAdmin = u => u && (u.role === 'admin' || u.role === 'superadmin');
const clean = (v, n = 200) => String(v == null ? '' : v).trim().slice(0, n);

function dayOk(s) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
}

/* ------------------------------ 我的状态 ------------------------------ */
router.get('/my', auth.requireLogin, (req, res) => {
  const uid = req.user.id;
  const status = db.prepare('SELECT * FROM absence_reports WHERE user_id = ?').get(uid) || null;
  const health = db.prepare('SELECT * FROM health_checks WHERE user_id = ? AND day = ?').get(uid, today()) || null;
  const leaves = db.prepare(
    'SELECT * FROM leaves WHERE user_id = ? ORDER BY id DESC LIMIT 20'
  ).all(uid);
  // 同学看不到自己那条记录的 IP 部分（虽然是自己的，但页面上没必要，也免得截图外传）
  if (status) { delete status.ip; delete status.ip_region; }
  res.json({
    status, health, leaves,
    healthOptions: HEALTH.map(k => ({ key: k, label: HEALTH_LABEL[k] })),
    leaveKinds: LEAVE_KINDS
  });
});

/* --------------------------- 申报在校 / 离校 --------------------------- */
router.post('/status', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const state = String(f.state || '');
  if (!STATES.includes(state)) return res.status(400).json({ error: '状态只能是「在校」或「离校」' });

  const destination = clean(f.destination, 60);
  const backDate = clean(f.back_date, 10);
  const reason = clean(f.reason, 100);
  const note = clean(f.note, 200);

  if (state === 'out') {
    if (!destination) return res.status(400).json({ error: '离校要写去哪，比如「回家（合肥）」「南京」' });
    if (backDate && !dayOk(backDate)) return res.status(400).json({ error: '返校日期格式要是 YYYY-MM-DD' });
    if (backDate && backDate < today()) return res.status(400).json({ error: '返校日期不能早于今天' });
  }

  const now = localDateTime();
  const old = db.prepare('SELECT * FROM absence_reports WHERE user_id = ?').get(req.user.id);
  const ip = req.user.last_ip || '';
  const region = req.user.last_ip_region || '';

  if (old) {
    db.prepare(
      `UPDATE absence_reports SET state = ?, destination = ?, reason = ?, back_date = ?, note = ?,
        ip = ?, ip_region = ?, created_at = ? WHERE user_id = ?`
    ).run(state, state === 'out' ? destination : '', state === 'out' ? reason : '',
          state === 'out' ? backDate : '', note, ip, region, now, req.user.id);
  } else {
    db.prepare(
      `INSERT INTO absence_reports (user_id, state, destination, reason, back_date, note, ip, ip_region, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`
    ).run(req.user.id, state, state === 'out' ? destination : '', state === 'out' ? reason : '',
          state === 'out' ? backDate : '', note, ip, region, now);
  }
  res.json({ ok: true, state, savedAt: now });
});

/* ---------------------------- 全班状态一览 ---------------------------- */
router.get('/roster', auth.requireLogin, (req, res) => {
  const admin = isAdmin(req.user);
  const rows = db.prepare(
    `SELECT u.id, u.name, u.student_id, u.contact, u.role,
            a.state, a.destination, a.reason, a.back_date, a.note, a.created_at,
            a.ip, a.ip_region,
            h.status AS health, h.note AS health_note, h.updated_at AS health_at
       FROM users u
       LEFT JOIN absence_reports a ON a.user_id = u.id
       LEFT JOIN health_checks   h ON h.user_id = u.id AND h.day = ?
      ORDER BY u.student_id`
  ).all(today());

  const items = rows.map(r => {
    const base = {
      id: r.id, name: r.name, student_id: r.student_id,
      state: r.state || 'unknown',            // 还没申报过 = unknown
      destination: r.destination || '',
      reason: r.reason || '',
      back_date: r.back_date || '',
      note: r.note || '',
      updated_at: r.created_at || '',
      health: r.health || '',
      health_label: r.health ? (HEALTH_LABEL[r.health] || r.health) : '',
      health_note: r.health_note || '',
      health_at: r.health_at || ''
    };
    // 联系方式：同学之间互相看得到（班里本来就互相有微信），但 IP 只给管理员
    base.contact = r.contact || '';
    /*
      2026-11-20：学号也只给管理员看完整值（详见 server/mask.js 的说明）。
      这条链尤其危险：/campus/roster 一次就返回全班 50 人，而学号就是初始密码。
    */
    if (!admin) base.student_id = maskSid(r.student_id);
    if (admin) { base.ip = r.ip || ''; base.ip_region = r.ip_region || ''; }
    return base;
  });

  const stat = { total: items.length, in: 0, out: 0, unknown: 0, sick: 0 };
  for (const it of items) {
    if (it.state === 'in') stat.in++;
    else if (it.state === 'out') stat.out++;
    else stat.unknown++;
    if (it.health && it.health !== 'good') stat.sick++;
  }
  res.json({ items, stat, canSeeIp: admin, today: today() });
});

/* ----------------------------- 身体状况 ----------------------------- */
router.post('/health', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const status = String(f.status || '');
  if (!HEALTH.includes(status)) return res.status(400).json({ error: '请选一个身体状况' });
  const note = clean(f.note, 200);
  const d = today();
  const now = localDateTime();
  db.prepare(
    `INSERT INTO health_checks (user_id, day, status, note, updated_at) VALUES (?,?,?,?,?)
     ON CONFLICT(user_id, day) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`
  ).run(req.user.id, d, status, note, now);
  res.json({ ok: true, day: d, status, label: HEALTH_LABEL[status] });
});

router.get('/health', auth.requireLogin, (req, res) => {
  const day = dayOk(req.query.day) ? req.query.day : today();
  const rows = db.prepare(
    `SELECT h.*, u.name, u.student_id FROM health_checks h
       JOIN users u ON u.id = h.user_id WHERE h.day = ? ORDER BY u.student_id`
  ).all(day);
  const bad = rows.filter(r => r.status !== 'good');
  /* 2026-11-20：这里原来也把全班完整学号给普通成员，一并掩码（理由见 server/mask.js） */
  const items = maskRows(rows, isAdmin(req.user)).map(r => ({ ...r, label: HEALTH_LABEL[r.status] || r.status }));
  res.json({
    day, items,
    abnormal: bad.length,
    total: db.prepare('SELECT COUNT(*) c FROM users').get().c
  });
});

/* ------------------------------- 请假 ------------------------------- */
router.post('/leaves', auth.requireLogin, (req, res) => {
  const f = req.body || {};
  const kind = LEAVE_KINDS.includes(f.kind) ? f.kind : '事假';
  const start = clean(f.start_date, 10), end = clean(f.end_date, 10);
  const reason = clean(f.reason, 300);
  if (!dayOk(start) || !dayOk(end)) return res.status(400).json({ error: '请假起止日期要是 YYYY-MM-DD' });
  if (end < start) return res.status(400).json({ error: '结束日期不能早于开始日期' });
  if (!reason) return res.status(400).json({ error: '请假要写事由，一句话就行' });

  // 同一个人不能有两条重叠的待审批 / 已批准请假
  const dup = db.prepare(
    `SELECT id FROM leaves WHERE user_id = ? AND status IN ('pending','approved')
       AND NOT (end_date < ? OR start_date > ?)`
  ).get(req.user.id, start, end);
  if (dup) return res.status(400).json({ error: '这几天已经有一条请假了，去「我的请假」看看' });

  const info = db.prepare(
    `INSERT INTO leaves (user_id, kind, start_date, end_date, reason) VALUES (?,?,?,?,?)`
  ).run(req.user.id, kind, start, end, reason);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.get('/leaves', auth.requireLogin, (req, res) => {
  const admin = isAdmin(req.user);
  const rows = admin
    ? db.prepare(
        `SELECT l.*, u.name, u.student_id FROM leaves l JOIN users u ON u.id = l.user_id
         ORDER BY (l.status='pending') DESC, l.id DESC LIMIT 200`
      ).all()
    : db.prepare('SELECT * FROM leaves WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(req.user.id);
  res.json({ items: rows, isAdmin: admin });
});

router.get('/leaves/pending', auth.requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT l.*, u.name, u.student_id FROM leaves l JOIN users u ON u.id = l.user_id
     WHERE l.status = 'pending' ORDER BY l.id`
  ).all();
  res.json({ items: rows, count: rows.length });
});

router.post('/leaves/:id/review', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const status = f.status === 'approved' ? 'approved' : f.status === 'rejected' ? 'rejected' : null;
  if (!status) return res.status(400).json({ error: '只能批准或驳回' });
  const row = db.prepare('SELECT * FROM leaves WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '这条请假不存在' });
  if (row.status !== 'pending') return res.status(400).json({ error: '这条已经处理过了' });

  const now = localDateTime();
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE leaves SET status = ?, review_by = ?, review_note = ?, reviewed_at = ? WHERE id = ?`
    ).run(status, req.user.id, clean(f.note, 200), now, row.id);

    // 批准了就把本人的在校状态同步成「离校」，省得再手动填一遍
    if (status === 'approved') {
      const cur = db.prepare('SELECT * FROM absence_reports WHERE user_id = ?').get(row.user_id);
      const dest = (cur && cur.destination) || '请假离校';
      if (cur) {
        db.prepare('UPDATE absence_reports SET state = ?, destination = ?, back_date = ?, created_at = ? WHERE user_id = ?')
          .run('out', dest, row.end_date || '', now, row.user_id);
      } else {
        db.prepare('INSERT INTO absence_reports (user_id, state, destination, reason, back_date, created_at) VALUES (?,?,?,?,?,?)')
          .run(row.user_id, 'out', dest, row.reason || '', row.end_date || '', now);
      }
    }
  });
  tx();
  res.json({ ok: true, status });
});

router.post('/leaves/:id/cancel', auth.requireLogin, (req, res) => {
  const row = db.prepare('SELECT * FROM leaves WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: '这条请假不存在' });
  if (row.user_id !== req.user.id) return res.status(403).json({ error: '只能撤销自己的请假' });
  if (!['pending', 'approved'].includes(row.status)) return res.status(400).json({ error: '这条已经结束了，不用撤销' });
  db.prepare("UPDATE leaves SET status = 'cancelled' WHERE id = ?").run(row.id);
  // 撤销一条批准的请假，顺手把人改回在校
  if (row.status === 'approved') {
    db.prepare("UPDATE absence_reports SET state = 'in', destination = '', back_date = '', created_at = ? WHERE user_id = ?")
      .run(localDateTime(), row.user_id);
  }
  res.json({ ok: true });
});

module.exports = { router, HEALTH_LABEL, today };
