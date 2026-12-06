const express = require('express');
const router = express.Router();
const { db, localDateTime } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');
const TL = require('../todo_links');
const { maskRows } = require('../mask');

/**
 * 校验并整理「活动链接 / 二维码 / 允许忽略」这几个字段。
 * 返回 { patch } 或 { error }；PUT 是局部更新，所以只处理请求里真的带了的字段。
 */
function attachmentPatch(f, withIgnore = true) {
  const patch = {};
  if ('link_url' in f) {
    const v = TL.safeLink(f.link_url);
    if (v === null) return { error: '活动链接要以 http:// 或 https:// 开头' };
    patch.link_url = v;
  }
  if ('link_title' in f) patch.link_title = String(f.link_title ?? '').trim().slice(0, 60);
  if ('qr_url' in f) {
    const v = TL.safeQr(f.qr_url);
    if (v === null) return { error: '二维码地址不合法，请重新上传图片' };
    patch.qr_url = v;
  }
  // allow_ignore 是 todos 表专有的列。报名（signups）没有这一列，
  // 若把请求里带来的 allow_ignore 合进 UPDATE，SQLite 会报 no such column。
  if (withIgnore && 'allow_ignore' in f) patch.allow_ignore = f.allow_ignore ? 1 : 0;
  return { patch };
}

/* ------------------------------ 个人代办 ------------------------------ */
// 列表：管理员看全部；同学看“全员 + 指派给自己”的
router.get('/', auth.requireLogin, (req, res) => {
  TL.cleanupExpiredLinks();
  let rows;
  if (auth.isAdmin(req.user)) {
    rows = db.prepare(`
      SELECT t.*, u.name AS creator_name,
        (SELECT COUNT(*) FROM todo_targets x WHERE x.todo_id=t.id) AS target_count,
        (SELECT COUNT(*) FROM todo_targets x WHERE x.todo_id=t.id AND x.completed=1) AS done_count,
        (SELECT COUNT(*) FROM todo_ignores g WHERE g.todo_id=t.id) AS ignored_count,
        (SELECT COUNT(*) FROM todo_ignores g WHERE g.todo_id=t.id AND g.user_id=?) AS ignored
      FROM todos t LEFT JOIN users u ON u.id = t.created_by
      ORDER BY (t.due_time = '') ASC, t.due_time ASC, t.id DESC
    `).all(req.user.id);
  } else {
    rows = db.prepare(`
      SELECT t.*, u.name AS creator_name, tt.completed, tt.completed_at,
        (SELECT COUNT(*) FROM todo_targets x WHERE x.todo_id=t.id) AS target_count,
        CASE WHEN g.user_id IS NULL THEN 0 ELSE 1 END AS ignored
      FROM todos t
      LEFT JOIN users u ON u.id = t.created_by
      LEFT JOIN todo_targets tt ON tt.todo_id = t.id AND tt.user_id = ?
      LEFT JOIN todo_ignores g ON g.todo_id = t.id AND g.user_id = ?
      WHERE t.scope='all' OR tt.user_id IS NOT NULL
      ORDER BY (t.due_time = '') ASC, t.due_time ASC, t.id DESC
    `).all(req.user.id, req.user.id);
  }
  res.json({ items: rows });
});

/* 倒计时提醒：必须在 /:id 之前注册，否则 'reminders' 会被当成 id */
router.get('/reminders', auth.requireLogin, (req, res) => {
  TL.cleanupExpiredLinks();
  const rows = db.prepare(`
    SELECT t.id, t.title, t.category, t.due_time, t.link_url, t.link_title,
           t.qr_url, t.allow_ignore, COALESCE(tt.completed,0) AS completed
    FROM todos t
    LEFT JOIN todo_targets tt ON tt.todo_id = t.id AND tt.user_id = ?
    LEFT JOIN todo_ignores  g ON  g.todo_id = t.id AND  g.user_id = ?
    WHERE (t.scope='all' OR tt.user_id IS NOT NULL)
      AND t.due_time <> ''
      AND g.user_id IS NULL
      AND COALESCE(tt.completed,0) = 0
    ORDER BY t.due_time ASC
    LIMIT 100
  `).all(req.user.id, req.user.id);

  const now = Date.now();
  const from = now - 7 * 86400000;      // 超过一周的陈年逾期不再骚扰
  const to = now + 24 * 3600000;        // 未来 24 小时内的才进提醒
  const items = [];
  for (const r of rows) {
    const d = TL.parseDue(r.due_time);
    if (!d) continue;
    const ts = d.getTime();
    if (ts < from || ts > to) continue;
    items.push({ ...r, due_ts: ts });
  }
  res.json({ items, server_now: localDateTime(), server_ts: now });
});

router.get('/:id', auth.requireLogin, (req, res) => {
  const t = db.prepare(`
    SELECT t.*, u.name AS creator_name FROM todos t
    LEFT JOIN users u ON u.id = t.created_by WHERE t.id = ?`).get(req.params.id);
  if (!t) return res.status(404).json({ error: '代办不存在' });
  let mine = null;
  if (!auth.isAdmin(req.user)) {
    if (t.scope === 'all') mine = db.prepare('SELECT * FROM todo_targets WHERE todo_id=? AND user_id=?').get(t.id, req.user.id);
    else mine = db.prepare('SELECT * FROM todo_targets WHERE todo_id=? AND user_id=?').get(t.id, req.user.id);
    if (t.scope !== 'all' && !mine) return res.status(403).json({ error: '无权查看' });
  }
  const targets = auth.isAdmin(req.user) ? db.prepare(`
    SELECT tt.*, u.name, u.student_id,
      CASE WHEN g.user_id IS NULL THEN 0 ELSE 1 END AS ignored
    FROM todo_targets tt
    JOIN users u ON u.id = tt.user_id
    LEFT JOIN todo_ignores g ON g.todo_id = tt.todo_id AND g.user_id = tt.user_id
    WHERE tt.todo_id = ? ORDER BY u.student_id`).all(t.id) : [];
  const ignored = !!db.prepare('SELECT 1 FROM todo_ignores WHERE todo_id = ? AND user_id = ?')
    .get(t.id, req.user.id);
  res.json({ item: t, mine, targets, ignored });
});

// 新建（管理员）：scope=all 或 selected + target_user_ids
router.post('/', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const { title, content, due_time, category, scope, target_user_ids } = f;
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const a = attachmentPatch(f);
  if (a.error) return res.status(400).json({ error: a.error });
  // 截止时间已经过了还挂链接 / 二维码，会被清理任务立刻抹掉，不如当场说清楚
  if (TL.isExpired(due_time || '') && (a.patch.link_url || a.patch.qr_url))
    return res.status(400).json({ error: '截止时间已经过了，链接和二维码会自动清除；请先把截止时间改到以后' });

  const tx = db.transaction(() => {
    const info = db.prepare(
      `INSERT INTO todos
        (title, content, due_time, category, scope, created_by,
         link_url, link_title, qr_url, allow_ignore)
       VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(
      title, content || '', due_time || '', category || '班级事务',
      scope === 'selected' ? 'selected' : 'all', req.user.id,
      a.patch.link_url || '', a.patch.link_title || '', a.patch.qr_url || '',
      a.patch.allow_ignore || 0
    );
    const todoId = info.lastInsertRowid;
    if (scope === 'selected' && Array.isArray(target_user_ids)) {
      const ins = db.prepare('INSERT INTO todo_targets (todo_id, user_id) VALUES (?,?)');
      for (const uid of target_user_ids) ins.run(todoId, uid);
    }
    return todoId;
  });
  const id = tx();
  res.json({ ok: true, id });
});

// 批量导入代办（管理员）：body = { items: [{title, due_time, content, category, scope, target_user_ids}] }
router.post('/import', auth.requireAdmin, (req, res) => {
  const items = (req.body && req.body.items) || [];
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: '导入列表为空' });
  let added = 0, skipped = 0;
  const tx = db.transaction(() => {
    for (const it of items) {
      const title = String(it.title || '').trim();
      if (!title) { skipped++; continue; }
      // 批量导入的纯文本格式没有链接列；这里只是给将来带附件的调用留个口子
      const a = attachmentPatch(it);
      const patch = a.error ? {} : a.patch;
      const info = db.prepare(
        `INSERT INTO todos
          (title, content, due_time, category, scope, created_by,
           link_url, link_title, qr_url, allow_ignore)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      ).run(cleanText(title, 200), cleanText(it.content, 4000), it.due_time || '', it.category || '班级事务',
            it.scope === 'selected' ? 'selected' : 'all', req.user.id,
            patch.link_url || '', patch.link_title || '', patch.qr_url || '',
            patch.allow_ignore || 0);
      if (it.scope === 'selected' && Array.isArray(it.target_user_ids)) {
        const ins = db.prepare('INSERT INTO todo_targets (todo_id, user_id) VALUES (?,?)');
        for (const uid of it.target_user_ids) ins.run(info.lastInsertRowid, uid);
      }
      added++;
    }
  });
  tx();
  res.json({ ok: true, added, skipped });
});

router.put('/:id', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const old = db.prepare('SELECT * FROM todos WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({ error: '代办不存在' });

  const sets = [], vals = [];
  for (const k of ['title', 'content', 'due_time', 'category'])
    if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }

  const a = attachmentPatch(f);
  if (a.error) return res.status(400).json({ error: a.error });
  const patch = a.patch;
  const finalDue = ('due_time' in f) ? String(f.due_time || '') : old.due_time;
  // 只在「这次明确想挂新附件」且「最终截止时间已过」时拦一下；
  // 老代办过期了只改个标题，不该被拒。
  if (TL.isExpired(finalDue) &&
      ((patch.link_url !== undefined && patch.link_url) || (patch.qr_url !== undefined && patch.qr_url)))
    return res.status(400).json({ error: '截止时间已经过了，链接和二维码会自动清除；请先把截止时间改到以后' });

  for (const [k, v] of Object.entries(patch)) { sets.push(`${k} = ?`); vals.push(v); }

  // 重新挂上附件 / 把截止时间改回未来，就把「已自动清除」的标记抹掉
  const reattached = old.attachments_cleared_at &&
    (patch.link_url || patch.qr_url ||
     ('due_time' in f && finalDue && !TL.isExpired(finalDue)));
  if (reattached) sets.push("attachments_cleared_at = ''");

  let oldQr = '';
  if ('qr_url' in patch && patch.qr_url !== old.qr_url) oldQr = old.qr_url;
  if ('allow_ignore' in patch && !patch.allow_ignore) {
    // 班委关掉「允许忽略」：之前忽略过的同学要重新收到提醒，别让他们无声无息漏掉任务
    db.prepare('DELETE FROM todo_ignores WHERE todo_id = ?').run(old.id);
  }
  if (sets.length) {
    vals.push(old.id);
    db.prepare(`UPDATE todos SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }
  if (oldQr) TL.releaseQr(oldQr, old.id);
  res.json({ ok: true });
});

router.delete('/:id', auth.requireAdmin, (req, res) => {
  const t = db.prepare('SELECT qr_url FROM todos WHERE id = ?').get(req.params.id);
  db.prepare('DELETE FROM todos WHERE id = ?').run(req.params.id);
  if (t && t.qr_url) TL.releaseQr(t.qr_url, Number(req.params.id));
  res.json({ ok: true });
});

/** 同学忽略 / 取消忽略：忽略后不再进倒计时提醒，也不再弹窗 */
router.post('/:id/ignore', auth.requireLogin, (req, res) => {
  const t = db.prepare('SELECT * FROM todos WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: '代办不存在' });
  if (!t.allow_ignore) return res.status(403).json({ error: '这条代办不允许忽略' });
  if (t.scope !== 'all' &&
      !db.prepare('SELECT 1 FROM todo_targets WHERE todo_id = ? AND user_id = ?').get(t.id, req.user.id))
    return res.status(403).json({ error: '这条代办没有指派给你' });

  const on = !!(req.body && req.body.ignored);
  if (on) db.prepare('INSERT OR IGNORE INTO todo_ignores (todo_id, user_id) VALUES (?,?)').run(t.id, req.user.id);
  else db.prepare('DELETE FROM todo_ignores WHERE todo_id = ? AND user_id = ?').run(t.id, req.user.id);
  res.json({ ok: true, ignored: on ? 1 : 0 });
});

// 同学勾选完成/取消
router.post('/:id/toggle', auth.requireLogin, (req, res) => {
  const t = db.prepare('SELECT * FROM todos WHERE id = ?').get(req.params.id);
  if (!t) return res.status(404).json({ error: '代办不存在' });
  let row = db.prepare('SELECT * FROM todo_targets WHERE todo_id=? AND user_id=?').get(t.id, req.user.id);
  if (!row) {
    if (t.scope !== 'all') return res.status(403).json({ error: '该代办未指派给你' });
    db.prepare('INSERT INTO todo_targets (todo_id, user_id, completed) VALUES (?,?,0)').run(t.id, req.user.id);
    row = db.prepare('SELECT * FROM todo_targets WHERE todo_id=? AND user_id=?').get(t.id, req.user.id);
  }
  const next = row.completed ? 0 : 1;
  db.prepare(`UPDATE todo_targets SET completed=?, completed_at=? WHERE id=?`)
    .run(next, next ? new Date().toISOString() : '', row.id);
  res.json({ ok: true, completed: next });
});

/* ------------------------------ 报名 ------------------------------ */
router.get('/signups/list', auth.requireLogin, (req, res) => {
  const rows = db.prepare(`
    SELECT s.*, u.name AS creator_name,
      (SELECT COUNT(*) FROM signup_entries e WHERE e.signup_id = s.id) AS count,
      (SELECT COUNT(*) FROM signup_entries e WHERE e.signup_id = s.id AND e.user_id = ?) AS joined
    FROM signups s LEFT JOIN users u ON u.id = s.created_by
    ORDER BY s.id DESC`).all(req.user.id);
  res.json({ items: rows });
});

router.get('/signups/:id', auth.requireLogin, (req, res) => {
  const s = db.prepare(`SELECT s.*, u.name AS creator_name FROM signups s
    LEFT JOIN users u ON u.id = s.created_by WHERE s.id = ?`).get(req.params.id);
  if (!s) return res.status(404).json({ error: '报名不存在' });
  const entries = db.prepare(`
    SELECT e.*, u.name, u.student_id FROM signup_entries e
    JOIN users u ON u.id = e.user_id WHERE e.signup_id = ? ORDER BY e.id ASC`).all(s.id);
  /*
    2026-11-20：报名名单里原来带完整学号，所有登录成员都能看到全班学号。
    而学号就是初始密码 ⇒ 等于把别人账号的钥匙摆出来。
    管理员看完整（点名/核对要用），普通成员看后 3 位（认人足够）。
    （导出 CSV 那个接口是 requireAdmin，那里保留完整学号，不受影响。）
  */
  const safeEntries = maskRows(entries, auth.isAdmin(req.user));
  res.json({ item: s, entries: safeEntries, joined: entries.some(e => e.user_id === req.user.id) });
});

// 新建报名（管理员）：和代办一样，可以挂活动链接 + 二维码图片
router.post('/signups', auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const { title, description, deadline, max_people, allow_note } = f;
  if (!title) return res.status(400).json({ error: '标题不能为空' });
  const a = attachmentPatch(f, false);
  if (a.error) return res.status(400).json({ error: a.error });
  if (TL.isExpired(deadline || '') && (a.patch.link_url || a.patch.qr_url))
    return res.status(400).json({ error: '报名截止时间已经过了，链接和二维码会自动清除；请先把时间改到以后' });

  const info = db.prepare(
    `INSERT INTO signups
       (title, description, deadline, max_people, allow_note, created_by, link_url, link_title, qr_url)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(title, description || '', deadline || '', Number(max_people) || 0, allow_note ? 1 : 0,
        req.user.id, a.patch.link_url || '', a.patch.link_title || '', a.patch.qr_url || '');
  res.json({ ok: true, id: info.lastInsertRowid });
});

// 编辑报名（管理员）：以前只能删了重建，现在能改标题/时间/附件
router.put('/signups/:id', auth.requireAdmin, (req, res) => {
  const old = db.prepare('SELECT * FROM signups WHERE id = ?').get(req.params.id);
  if (!old) return res.status(404).json({ error: '报名不存在' });
  const f = req.body || {};
  if ('title' in f && !String(f.title || '').trim()) return res.status(400).json({ error: '标题不能为空' });

  const sets = [], vals = [];
  for (const k of ['title', 'description', 'deadline', 'max_people', 'allow_note']) {
    if (!(k in f)) continue;
    sets.push(`${k} = ?`);
    vals.push(k === 'max_people' ? (Number(f[k]) || 0)
            : k === 'allow_note' ? (f[k] ? 1 : 0) : f[k]);
  }
  const a = attachmentPatch(f, false);
  if (a.error) return res.status(400).json({ error: a.error });
  const patch = a.patch;
  const finalDue = ('deadline' in f) ? String(f.deadline || '') : old.deadline;
  if (TL.isExpired(finalDue) &&
      ((patch.link_url !== undefined && patch.link_url) || (patch.qr_url !== undefined && patch.qr_url)))
    return res.status(400).json({ error: '报名截止时间已经过了，链接和二维码会自动清除；请先把时间改到以后' });
  for (const [k, v] of Object.entries(patch)) { sets.push(`${k} = ?`); vals.push(v); }

  const reattached = old.attachments_cleared_at &&
    (patch.link_url || patch.qr_url || ('deadline' in f && finalDue && !TL.isExpired(finalDue)));
  if (reattached) sets.push("attachments_cleared_at = ''");

  let oldQr = '';
  if ('qr_url' in patch && patch.qr_url !== old.qr_url) oldQr = old.qr_url;
  if (sets.length) {
    vals.push(old.id);
    db.prepare(`UPDATE signups SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  }
  if (oldQr) TL.releaseQr(oldQr, -1, old.id);
  res.json({ ok: true });
});

router.delete('/signups/:id', auth.requireAdmin, (req, res) => {
  const s = db.prepare('SELECT qr_url FROM signups WHERE id = ?').get(req.params.id);
  db.prepare('DELETE FROM signups WHERE id = ?').run(req.params.id);
  if (s && s.qr_url) TL.releaseQr(s.qr_url, -1, -1);
  res.json({ ok: true });
});

router.post('/signups/:id/join', auth.requireLogin, (req, res) => {
  const s = db.prepare('SELECT * FROM signups WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).json({ error: '报名不存在' });
  if (s.deadline && new Date(s.deadline) < new Date()) return res.status(400).json({ error: '报名已截止' });
  const cnt = db.prepare('SELECT COUNT(*) c FROM signup_entries WHERE signup_id=?').get(s.id).c;
  if (s.max_people > 0 && cnt >= s.max_people) return res.status(400).json({ error: '名额已满' });
  const exist = db.prepare('SELECT * FROM signup_entries WHERE signup_id=? AND user_id=?').get(s.id, req.user.id);
  if (exist) return res.json({ ok: true, already: true });
  db.prepare('INSERT INTO signup_entries (signup_id, user_id, note) VALUES (?,?,?)')
    .run(s.id, req.user.id, (req.body && req.body.note) || '');
  res.json({ ok: true });
});

router.post('/signups/:id/leave', auth.requireLogin, (req, res) => {
  db.prepare('DELETE FROM signup_entries WHERE signup_id=? AND user_id=?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// 导出 CSV（管理员）
router.get('/signups/:id/export', auth.requireAdmin, (req, res) => {
  const s = db.prepare('SELECT * FROM signups WHERE id = ?').get(req.params.id);
  if (!s) return res.status(404).send('not found');
  const entries = db.prepare(`
    SELECT u.name, u.student_id, e.note, e.created_at FROM signup_entries e
    JOIN users u ON u.id = e.user_id WHERE e.signup_id = ? ORDER BY e.id`).all(s.id);
  let csv = '\uFEFF姓名,学号,备注,报名时间\n';
  for (const e of entries) csv += `"${e.name}","${e.student_id}","${(e.note || '').replace(/"/g, '""')}","${e.created_at}"\n`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="signup-${s.id}.csv"`);
  res.send(csv);
});

module.exports = router;
