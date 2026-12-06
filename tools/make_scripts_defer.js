/**
 * 首屏加载优化：把「不阻塞首屏」的脚本改成 defer（2026-11-19）
 *
 * 问题：
 *   js/bg-scenes.js 是 51KB（压缩后 15KB），它只是画背景，
 *   但写在 <head> 里没加 defer —— 浏览器必须下载并执行完它才继续解析页面，
 *   首屏白等一个和内容无关的文件。
 *   theme.js 不能动：它要在首帧前把主题/视图模式定好，否则会闪一下白底。
 *
 * 做法：
 *   <script src="js/bg-scenes.js"></script>  →  <script src="js/bg-scenes.js" defer></script>
 *
 * 但要注意时序：art-layer.js 是 common.js 里动态注入的，
 *   注入时 bg-scenes.js 可能还没执行完（defer 是在解析完之后按顺序执行）。
 *   所以 art-layer.js 里要「等 ArtScenes 就位再挂场景」，否则背景会挂不上。
 *   这一段已经在 art-layer.js 的 mountScene 里做了兜底，这里再补一次延时重试。
 *
 * 用法：node tools/make_scripts_defer.js          看会改哪些
 *       node tools/make_scripts_defer.js --write  真改
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const WRITE = process.argv.includes('--write');

/* 这些脚本不参与首屏渲染，可以 defer */
const DEFER = ['js/bg-scenes.js'];

const files = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));
let changed = 0;

for (const f of files) {
  const p = path.join(PUB, f);
  let s = fs.readFileSync(p, 'utf8');
  const before = s;

  for (const src of DEFER) {
    const re = new RegExp('<script src="' + src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"></script>', 'g');
    s = s.replace(re, '<script src="' + src + '" defer></script>');
  }

  if (s !== before) {
    changed++;
    console.log('  ' + f.padEnd(22) + ' 改为 defer');
    if (WRITE) fs.writeFileSync(p, s);
  }
}
console.log('\n共 ' + changed + ' 个页面' + (WRITE ? '，已写入' : '，未写入（加 --write 才改）'));
