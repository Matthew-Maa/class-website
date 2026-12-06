/**
 * 学号掩码（2026-11-20）
 * ============================================================================
 * 为什么需要这个 —— 上线前体检发现的真实漏洞：
 *
 *   「初始密码 = 学号」是这个站的设计（README 里写着，方便同学第一次登录）。
 *   于是只要有任何一个接口把**别人的完整学号**返回给已登录的普通同学，
 *   这个同学就能拿那个学号去登录别人的账号 —— 不需要任何技术手段。
 *
 *   实测确认（沙盒 + 读源码）：
 *     GET /api/auth/users      → 全班所有人的完整学号
 *     GET /api/campus/roster   → 全班所有人的完整学号
 *     GET /api/todos/…         → 报名表里也有完整学号
 *     …共 8 处
 *   任何一处漏掉，冒充链路就成立。所以统一走这个函数，别各处自己写。
 *
 * 掩码规则（故意只留 3 位）：
 *   'AAA00000001' → '****001'
 *   只留后 3 位，是因为：
 *     · 一个班的规模，后 3 位足以区分（前端点名/搜索还能用）
 *     · 不给出前缀，别人就没法顺着前缀把中间几位补齐
 *     · 前端 todos.html 原本就写的是 slice(-3)，正好对上，前端零改动
 *
 * 非学号原样返回：
 *   班主任的 student_id 是 'teacher'，不是学号，掩码会把它变成 'cher'，
 *   前端有 `student_id !== 'teacher'` 的判断，所以必须原样保留。
 */
'use strict';

/** 学号格式：两到三个大写字母 + 8 位数字（AAA00000001 / AAA00000018） */
const SID_RE = /^[A-Z]{2,3}\d{8}$/;

/**
 * 把学号打码成「后 3 位」。
 * @param {string} sid 原学号
 * @returns {string} '****319'；非学号格式原样返回
 */
function maskSid(sid) {
  const s = String(sid == null ? '' : sid);
  if (!SID_RE.test(s)) return s;
  return '****' + s.slice(-3);
}

/**
 * 给一批行对象里的 student_id 打码（原地修改并返回）。
 * @param {Array<Object>} rows
 * @param {boolean} isAdmin 管理员看到完整学号（后台管理需要）
 */
function maskRows(rows, isAdmin) {
  if (isAdmin) return rows;
  for (const r of rows || []) {
    if (!r) continue;
    if ('student_id' in r) r.student_id = maskSid(r.student_id);
    /* 有些查询用的别名 */
    if ('sid' in r) r.sid = maskSid(r.sid);
  }
  return rows;
}

module.exports = { maskSid, maskRows, SID_RE };
