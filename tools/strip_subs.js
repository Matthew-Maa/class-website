/**
 * 去掉各板块标题下的小注释（2026-11-19，站长反复要求过）
 *
 * ★ 2026-11-19 第一版有这个 bug：把带 id 的空容器也删了
 *   （admin.html 的 #roleTip、members.html 的 #sub），
 *   那些是 JS 要往里填内容的坑位，不是注释。
 *   删掉之后「成员页显示生日填写统计」直接挂掉，自测抓到了。
 *
 * 现在的规则（三条同时满足才删）：
 *   ① 是 page-head 里紧跟 <h1> 的 <div class="sub">
 *   ② 没有 id（有 id = JS 要填，不能删）
 *   ③ 内部有静态文字（不是空的模板占位）
 *
 * 用法：node tools/strip_subs.js          先看会改哪些
 *       node tools/strip_subs.js --write  真改
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const WRITE = process.argv.includes('--write');

/* 一次扫完全文，按 <h1>…</h1> 后面的 sub 逐个判断 */
function strip(html) {
  let out = '';
  let i = 0;
  let removed = 0;
  while (i < html.length) {
    const h1 = html.indexOf('<h1', i);
    if (h1 < 0) { out += html.slice(i); break; }
    const h1End = html.indexOf('</h1>', h1);
    if (h1End < 0) { out += html.slice(i); break; }
    const segEnd = h1End + 5;
    out += html.slice(i, segEnd);

    /* h1 后面允许有空白，然后是 sub 开始标签 */
    let j = segEnd;
    while (j < html.length && /\s/.test(html[j])) j++;
    const tagStart = html.slice(j, j + 30);
    if (tagStart.startsWith('<div class="sub"')) {
      const tagEnd = html.indexOf('>', j);
      const tag = html.slice(j, tagEnd + 1);
      const divEnd = html.indexOf('</div>', tagEnd);
      const inner = html.slice(tagEnd + 1, divEnd);

      const hasId = /\bid\s*=/.test(tag);
      const hasText = inner.replace(/<[^>]*>/g, '').trim().length > 0;
      const hasTmpl = /\$\{/.test(inner);

      if (!hasId && hasText && !hasTmpl) {
        /* 确实是写死的注释文字 → 删掉 */
        removed++;
        out += html.slice(segEnd, j);   // 保留原来的空白
        i = divEnd + 6;
        continue;
      }
    }
    i = segEnd;
  }
  return { html: out, removed };
}

const files = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));
let total = 0;

for (const f of files) {
  const p = path.join(PUB, f);
  const before = fs.readFileSync(p, 'utf8');
  const { html, removed } = strip(before);
  if (removed > 0) {
    total += removed;
    console.log('  ' + f.padEnd(22) + ' 删掉 ' + removed + ' 处');
    if (WRITE) fs.writeFileSync(p, html);
  }
}
console.log('\n共 ' + total + ' 处' + (WRITE ? '，已写入' : '，未写入（加 --write 才改）'));
