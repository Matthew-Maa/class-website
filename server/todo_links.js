/**
 * 代办「活动链接 / 二维码」的公共规则。
 *
 * 三件事都放在这里，避免前后端各写一套：
 *   1. 链接 / 二维码地址的合法性（挡掉 javascript: 和任意服务器路径）
 *   2. 截止时间的解析（datetime-local 存的是 'YYYY-MM-DD HH:MM'，
 *      批量导入可能只给 'YYYY-MM-DD'，那天要按 23:59:59 算，不能一大早就当过期）
 *   3. 活动结束后自动清除：清空字段 + 删掉二维码图片文件
 */
const path = require('path');
const fs = require('fs');
const { db, localDateTime } = require('./db');
const UPLOAD_ROOT = require('./upload_root');

const QR_PREFIX = '/uploads/todo_qr/';

/** 活动链接只许 http/https；返回 ''（空）、合法字符串、或 null（非法） */
function safeLink(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 500) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString().slice(0, 500);
}

/** 二维码只许指向本站上传目录里的一个文件名，不许给外链或带路径的地址 */
function safeQr(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (!s.startsWith(QR_PREFIX)) return null;
  const name = s.slice(QR_PREFIX.length);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
  return QR_PREFIX + name;
}

/**
 * 把 due_time 解析成本地 Date。
 * 只给日期时按当天 23:59:59 算 —— 「10 月 1 日截止」不该在 10 月 1 日 0 点就过期。
 */
function parseDue(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) {
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }
  const y = +m[1], mo = +m[2], da = +m[3];
  const dateOnly = m[4] === undefined;
  const d = new Date(y, mo - 1, da,
    dateOnly ? 23 : +m[4], dateOnly ? 59 : +m[5], dateOnly ? 59 : +(m[6] || 0));
  // 回读校验：2 月 30 日之类会被 Date 自动进位，这里挡掉
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== da) return null;
  return d;
}

function isExpired(due, now = Date.now()) {
  const d = typeof due === 'string' ? parseDue(due) : due;
  return !!d && d.getTime() < now;
}

function qrFilePath(url) {
  if (!url || !url.startsWith(QR_PREFIX)) return null;
  const name = url.slice(QR_PREFIX.length);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
  return path.join(UPLOAD_ROOT, 'todo_qr', name);
}

/**
 * 删二维码文件；只有没被别的「代办或报名」继续引用时才真删。
 * 报名也能挂二维码了，所以两个表都得查 —— 否则删一个报名会把仍在用的图删掉。
 */
function releaseQr(url, excludeTodoId, excludeSignupId) {
  const fp = qrFilePath(url);
  if (!fp) return 0;
  const t = db.prepare('SELECT COUNT(*) c FROM todos WHERE qr_url = ? AND id <> ?')
    .get(url, excludeTodoId || -1).c;
  const s = db.prepare('SELECT COUNT(*) c FROM signups WHERE qr_url = ? AND id <> ?')
    .get(url, excludeSignupId || -1).c;
  if (t + s > 0) return 0;
  try {
    if (fs.existsSync(fp)) { fs.unlinkSync(fp); return 1; }
  } catch (e) { console.warn('[todo_links] 删除二维码文件失败：', e.message); }
  return 0;
}

/**
 * 活动结束（截止 / 报名时间已过）就把链接和二维码清掉。
 * 只清附件，不删记录本身 —— 任务与报名名单还要留着给班委看。
 * 返回 { todos, signups, files }，启动日志和测试都用它核对。
 */
function cleanupExpiredLinks(now = Date.now()) {
  let todoRows, signupRows;
  try {
    todoRows = db.prepare("SELECT id, due_time, qr_url FROM todos WHERE link_url <> '' OR qr_url <> ''").all();
    signupRows = db.prepare("SELECT id, deadline, qr_url FROM signups WHERE link_url <> '' OR qr_url <> ''").all();
  } catch (e) { return { todos: 0, signups: 0, files: 0 }; }

  const expiredTodos = todoRows.filter(r => isExpired(r.due_time, now));
  const expiredSignups = signupRows.filter(r => isExpired(r.deadline, now));
  if (!expiredTodos.length && !expiredSignups.length) return { todos: 0, signups: 0, files: 0 };

  const stamp = localDateTime();
  const upTodo = db.prepare(
    "UPDATE todos SET link_url = '', link_title = '', qr_url = '', attachments_cleared_at = ? WHERE id = ?"
  );
  const upSignup = db.prepare(
    "UPDATE signups SET link_url = '', link_title = '', qr_url = '', attachments_cleared_at = ? WHERE id = ?"
  );
  db.transaction(() => {
    for (const r of expiredTodos) upTodo.run(stamp, r.id);
    for (const r of expiredSignups) upSignup.run(stamp, r.id);
  })();

  // 文件删除放在事务提交之后：数据库写失败时，图还在，不会留下"记录说有、图没了"的坏状态
  let files = 0;
  for (const r of expiredTodos) if (r.qr_url) files += releaseQr(r.qr_url, -1, -1);
  for (const r of expiredSignups) if (r.qr_url) files += releaseQr(r.qr_url, -1, -1);
  return { todos: expiredTodos.length, signups: expiredSignups.length, files };
}

module.exports = {
  QR_PREFIX, safeLink, safeQr, parseDue, isExpired,
  qrFilePath, releaseQr, cleanupExpiredLinks
};
