/**
 * 登录后顺手记一笔「最近一次 IP + 粗略归属地」（2026-11-10 第 1 条）
 * ============================================================================
 * 为什么单独放一个文件：
 *   - auth.js 是鉴权核心，里面不该塞网络请求；
 *   - 查归属地要发 HTTP，必须**不阻塞**、**失败了也不影响任何人**。
 *
 * 做法：
 *   - 登录成功后立刻写 IP（同步、微秒级），归属地先填缓存里已知的，未知就留空；
 *   - 归属地异步去查，查到了再补写一次（同一秒内不重复发请求）。
 *   - 高频路径上只做一次「距上次记录不足 2 分钟就跳过」的判断，避免每刷一次页面都写库。
 */
'use strict';

const { db, localDateTime } = require('./db');
const ipRegion = require('./ip_region');

const RECORD_GAP_MS = 2 * 60 * 1000;   // 同一个人 2 分钟内只记一次

/**
 * 记录一次登录/访问
 * @param {object} req  express 请求（要拿 req.ip）
 * @param {object} user 已经验证通过的用户行
 */
function noteLogin(req, user) {
  if (!user || !user.id) return;
  let ip = '';
  try { ip = ipRegion.normalizeIp(req.ip || (req.socket && req.socket.remoteAddress)); } catch (e) { ip = ''; }
  if (!ip) return;

  const now = new Date();
  const nowStr = localDateTime(now);
  const last = user.last_seen_at || '';
  if (last) {
    const gap = now - new Date(last.replace(' ', 'T'));
    if (gap >= 0 && gap < RECORD_GAP_MS && user.last_ip === ip) return;
  }

  const known = ipRegion.regionSync(ip);   // 内网直接有结论；公网先留空
  try {
    db.prepare('UPDATE users SET last_ip = ?, last_ip_region = ?, last_seen_at = ? WHERE id = ?')
      .run(ip, known, nowStr, user.id);
  } catch (e) { return; }

  // 异步补查；查不到就算了，绝不回写到登录响应里
  ipRegion.lookupRegion(ip).then(region => {
    if (!region || region === '未知' || region === known) return;
    try {
      db.prepare('UPDATE users SET last_ip_region = ? WHERE id = ? AND last_ip = ?')
        .run(region, user.id, ip);
      // 离校申报表里的归属地也跟着更新，班委看到的才是最新的
      db.prepare('UPDATE absence_reports SET ip_region = ? WHERE user_id = ? AND ip = ?')
        .run(region, user.id, ip);
    } catch (e) { /* 写失败不影响登录 */ }
  }).catch(() => {});
}

module.exports = { noteLogin };
