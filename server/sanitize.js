/**
 * 富文本入库前的清洗（2026-11-10 十项需求第 6 条带来的加固）
 * ============================================================================
 * 为什么后端还要洗一遍：
 *   前端所有地方都用了 esc()，看起来已经安全。但 esc() 是"每个页面各自记得调用"，
 *   一旦以后新写一个页面忘了转义，存进库里的脚本就会在别人的浏览器里执行。
 *   所以在这里再加一层：**入库时就削掉危险片段**，让库里永远不存可执行内容。
 *
 * 做法是"削"而不是"编码"：
 *   如果把 < 变成 &lt;，库里存的是一堆转义实体，正文就不干净了，
 *   而且前端再 esc() 一次会变成 &amp;lt; 显示成乱码。
 *   所以这里只做减法：去掉标签、去掉伪协议、去掉控制字符。
 *
 * 允许保留：换行、常见标点、emoji、代码片段里的 < >（会变成全角或删除标签）
 */
'use strict';

// 会被当成 HTML 标签的东西：<script>...</script>、<img onerror=...>、<svg>、<iframe> 等
const TAG_RE = /<\s*\/?\s*[a-zA-Z][^>]*>/g;
// 事件属性残留（有些写法不带尖括号也能触发）
const EVENT_RE = /\bon[a-z]+\s*=/gi;
// 伪协议：javascript: , data:text/html , vbscript:
const PROTO_RE = /(javascript|vbscript|data)\s*:\s*/gi;
// 控制字符（保留换行 \n 和制表 \t）
const CTRL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * @param {string} s 原始文本
 * @param {number} max 最大长度
 * @returns {string} 清洗后的纯文本
 */
function cleanText(s, max = 20000) {
  let t = String(s == null ? '' : s);
  t = t.replace(CTRL_RE, '');
  t = t.replace(TAG_RE, '');
  t = t.replace(EVENT_RE, '');
  t = t.replace(PROTO_RE, '');
  // 连着三个以上的尖括号没意义，压成一个（避免有人攒出 <scr<script>ipt> 这种残片）
  t = t.replace(/[<>]{3,}/g, '<>');
  return t.slice(0, max);
}

/**
 * 是否含有明显想注入的内容（用于记录，不阻止提交）
 * 目的：不是拦人，是让管理员知道谁在往站里塞脚本，方便复盘
 */
function looksSuspicious(s) {
  const t = String(s == null ? '' : s);
  return /<\s*(script|iframe|svg|img|object|embed|link|style)\b/i.test(t) ||
         /javascript\s*:/i.test(t) ||
         /\bon(error|load|click|mouseover)\s*=/i.test(t);
}

module.exports = { cleanText, looksSuspicious };
