/**
 * 生日模块：日期工具 + 祝福生成 + 过期清理
 *
 * 被 routes/auth.js（「近期生日」列表）与 routes/birthday.js（生日当天祝福）共用，
 * 避免同一套「月-日 解析 / 距离下次生日天数」在两处各写一遍、日后改一处漏一处。
 */
const fs = require('fs');
const path = require('path');
const { db } = require('./db');

/* ------------------------------ 日期工具 ------------------------------ */

/** 'YYYY-MM-DD' → { m, d }；非法返回 null */
function parseMD(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(s || '').trim());
  if (!m) return null;
  const mo = +m[2], d = +m[3];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return { m: mo, d: d };
}

/** 'YYYY-MM-DD' → 'MM-DD'（只保留月日，用于对外展示，绝不外传出生年份） */
function mdOf(s) {
  const p = parseMD(s);
  return p ? `${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}` : '';
}

/** 今天 0 点（本地时区） */
function startOfToday() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

/** 今天 'YYYY-MM-DD'（本地时区） */
function todayStr(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 下一次生日（含今天）距今天数；2/29 落在平年时按 2/28 处理 */
function daysUntilBirthday(md, today) {
  const y = today.getFullYear();
  const build = yy => {
    const dt = new Date(yy, md.m - 1, md.d);
    if (dt.getMonth() === md.m - 1 && dt.getDate() === md.d) return dt;
    return new Date(yy, md.m - 1, 28);   // 2/29 → 2/28
  };
  let dt = build(y);
  if (dt < today) dt = build(y + 1);
  return Math.round((dt - today) / 86400000);
}

function isLeapYear(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }

/** 判断某人的生日（'YYYY-MM-DD'）是否正好是 `day`（'YYYY-MM-DD'）这一天 */
function isBirthdayOn(birthday, day) {
  const b = parseMD(birthday), t = parseMD(day);
  if (!b || !t) return false;
  if (b.m === t.m && b.d === t.d) return true;
  // 2/29 出生：平年顺延到 2/28 过生日
  if (b.m === 2 && b.d === 29 && t.m === 2 && t.d === 28 && !isLeapYear(Number(String(day).slice(0, 4)))) return true;
  return false;
}

/* ------------------------------ 生日写入 ------------------------------ */

/**
 * 把任意输入规范成 'YYYY-MM-DD'；空串表示清空；非法返回 null。
 * 前端 <input type="date"> 与 parseMD 都只认这个格式，统一存法可避免
 * '2008-3-5'、'2008/3/5' 之类混进库里、让生日榜莫名其妙漏人。
 * 年份限制在 1900 ~ 今年，并用 Date 回读挡掉 2 月 30 日这种假日期。
 */
function normalizeBirthday(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const md = parseMD(s);
  if (!md) return null;
  const y = Number(s.slice(0, 4));
  const thisYear = new Date().getFullYear();
  if (y < 1900 || y > thisYear) return null;
  const dt = new Date(y, md.m - 1, md.d);
  if (dt.getFullYear() !== y || dt.getMonth() !== md.m - 1 || dt.getDate() !== md.d) return null;
  return `${y}-${String(md.m).padStart(2, '0')}-${String(md.d).padStart(2, '0')}`;
}

/**
 * 生日（或隐藏开关）被改动后，清掉「今天已经生成、但现在不该再有」的祝福与照片。
 * 下次访问 /api/birthday/today 时 ensureWishes 会按新日期幂等补回，不会重复。
 * 只在确实不再是寿星时才动数据，避免把同学自己写的祝福语冲掉。
 */
function syncBirthdayChange(userId, birthday, hidden) {
  const day = todayStr();
  if (!hidden && isBirthdayOn(birthday, day)) return 0;
  let n = 0;
  try {
    const photos = db.prepare(
      'SELECT id, url FROM birthday_photos WHERE user_id = ? AND day = ?'
    ).all(userId, day);
    for (const p of photos) {
      const fp = localPathOf(p.url);
      if (fp) { try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (e) { /* 文件删不掉不阻塞 */ } }
    }
    n += db.prepare('DELETE FROM birthday_photos WHERE user_id = ? AND day = ?').run(userId, day).changes;
    n += db.prepare('DELETE FROM birthday_wishes WHERE user_id = ? AND day = ?').run(userId, day).changes;
  } catch (e) {
    console.warn('[birthday] 生日变更后的清理失败：', e.message);
  }
  return n;
}

/* ------------------------------ 祝福语 ------------------------------ */

const WISH_TEMPLATES = [
  n => `🎂 今天是 ${n} 同学的生日！全班一起祝你生日快乐，新的一岁继续闪闪发光～`,
  n => `🎉 生日快乐，${n}！愿你许的愿都成真，想做的事都顺利。`,
  n => `🎈 ${n} 同学生日快乐！又长了一岁，愿你在这个班的日子越来越好。`,
  n => `🍰 祝 ${n} 生日快乐！今天的蛋糕要多吃两块，因为全班都在替你高兴。`,
  n => `✨ ${n}，生日快乐！愿新的一岁里，学业顺利、心事都轻。`,
  n => `🎁 今天是 ${n} 的生日！全班祝你：所求皆如愿，所行化坦途。`
];

/** 生成祝福语（用 userId + 日期做种子，保证同一天多次访问文案稳定，不会来回变） */
function makeWish(name, userId, day) {
  const s = String(userId) + '|' + day;
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) % 100003;
  return WISH_TEMPLATES[h % WISH_TEMPLATES.length](name);
}

/* ------------------------------ 业务操作 ------------------------------ */

/** 生日功能总开关：沿用站点设置 birthday_board（off 即整站关闭） */
function birthdayEnabled() {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'birthday_board'").get();
  return !(r && r.value === 'off');
}

/** 当天寿星（已隐藏生日的同学不参与；返回 {id,name,avatar,birthday}） */
function celebrantsOn(day = todayStr()) {
  const rows = db.prepare(
    "SELECT id, name, avatar, birthday FROM users WHERE birthday != '' AND IFNULL(birthday_hidden,0) = 0"
  ).all();
  return rows.filter(r => isBirthdayOn(r.birthday, day));
}

/**
 * 为当天寿星补齐祝福记录（幂等：INSERT OR IGNORE，不覆盖同学自己改过的祝福语）。
 * 返回当天寿星的 user_id 数组。
 */
function ensureWishes(day = todayStr()) {
  const list = celebrantsOn(day);
  if (!list.length) return [];
  const ins = db.prepare('INSERT OR IGNORE INTO birthday_wishes (user_id, day, message) VALUES (?,?,?)');
  const tx = db.transaction(() => {
    for (const u of list) ins.run(u.id, day, makeWish(u.name, u.id, day));
  });
  tx();
  return list.map(u => u.id);
}

/** 生日照片的落盘根目录（与 routes/upload.js 保持一致） */
function uploadRoot() {
  return process.env.UPLOAD_ROOT
    ? path.resolve(process.env.UPLOAD_ROOT)
    : path.join(__dirname, '..', 'public', 'uploads');
}

/**
 * 把生日照片地址安全地映射回磁盘路径。
 * 只接受 `/uploads/birthday/...` 形式（即走本项目上传接口、且落在生日目录里的文件），
 * 其余一律返回 null —— 防止外链、路径穿越，也防止把别人的文件挂进生日轮播。
 */
function localPathOf(url) {
  const s = String(url || '');
  if (!s.startsWith('/uploads/birthday/')) return null;
  const rel = s.slice('/uploads/'.length);
  if (!rel || rel.includes('..')) return null;
  const root = path.resolve(uploadRoot());
  const p = path.resolve(root, rel);
  return p.startsWith(root) ? p : null;
}

/**
 * 清理过期数据（每次启动 + 每小时 + 访问首页时调用）：
 *   1. 删除「不是今天」的生日照片记录，并删掉对应文件；
 *   2. 删除过期的祝福记录；
 *   3. 顺带清掉上传目录里超过 2 天没人认领的孤儿文件（上传后没提交的）。
 * 返回删除的照片条数。
 */
function cleanupExpired(day = todayStr()) {
  let removed = 0;
  try {
    const rows = db.prepare('SELECT id, url FROM birthday_photos WHERE day < ?').all(day);
    if (rows.length) {
      const del = db.prepare('DELETE FROM birthday_photos WHERE id = ?');
      for (const r of rows) {
        const p = localPathOf(r.url);
        if (p) { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) { /* 文件删不掉不阻塞记录清理 */ } }
        del.run(r.id);
        removed++;
      }
    }
    db.prepare('DELETE FROM birthday_wishes WHERE day < ?').run(day);
  } catch (e) {
    console.warn('[birthday] 清理失败：', e.message);
  }
  // 孤儿文件：birthday 目录下 mtime 超过 2 天的文件（上传了但没提交/没登记的）
  try {
    const dir = path.join(uploadRoot(), 'birthday');
    if (fs.existsSync(dir)) {
      const cutoff = Date.now() - 2 * 864e5;
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        try {
          const st = fs.statSync(p);
          if (st.isFile() && st.mtimeMs < cutoff) fs.unlinkSync(p);
        } catch (e) { /* ignore */ }
      }
    }
  } catch (e) { /* ignore */ }
  return removed;
}

module.exports = {
  parseMD, mdOf, startOfToday, todayStr, daysUntilBirthday, isBirthdayOn, isLeapYear,
  normalizeBirthday, syncBirthdayChange,
  makeWish, birthdayEnabled, celebrantsOn, ensureWishes, cleanupExpired, localPathOf, uploadRoot
};
