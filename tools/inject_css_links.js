/**
 * 把全局样式表与场景库写进每个页面的 <head>（2026-11-19）
 *
 * 为什么要这么做：
 *   样式表原来是 art-layer.js / common.js 运行时才注入的，
 *   而设置抽屉、浮动按钮、搜索面板在那之后就已经创建好了 ——
 *   样式还没到，元素先出来，于是每换一页都会闪一下没样式的白块。
 *   放进 head 做成真正的 <link> / <script>，浏览器解析到就先加载。
 *
 * 2026-11-19 更新：新增 js/bg-scenes.js（页面专属背景场景库）。
 *   它必须在 art-layer.js 之前就位，否则挂场景时拿不到场景库。
 *
 * 用法：node tools/inject_css_links.js          先看会改哪些
 *       node tools/inject_css_links.js --write  真改
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const WRITE = process.argv.includes('--write');

/* 样式表：插在 style.css 之后 */
const LINKS = ['css/art-layer.css', 'css/site-search.css'];
/* 脚本：插在 theme.js 之后（theme.js 负责首帧定主题与视图模式，必须最先） */
const SCRIPTS = ['js/bg-scenes.js', 'js/art-layer.js', 'js/site-search.js'];

const files = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));
let changed = 0;

for (const f of files) {
  const p = path.join(PUB, f);
  let s = fs.readFileSync(p, 'utf8');
  const before = s;

  /* 1) 样式表 */
  const cssAnchor = /<link rel="stylesheet" href="css\/style\.css">\s*\n/;
  if (cssAnchor.test(s)) {
    let add = '';
    for (const href of LINKS) {
      if (!s.includes('href="' + href + '"')) add += `<link rel="stylesheet" href="${href}">\n`;
    }
    if (add) s = s.replace(cssAnchor, m => m + add);
  }

  /* 2) 脚本 */
  const jsAnchor = /<script src="js\/theme\.js"><\/script>\s*\n/;
  if (jsAnchor.test(s)) {
    let add = '';
    for (const src of SCRIPTS) {
      if (!s.includes('src="' + src + '"')) add += `<script src="${src}" defer></script>\n`;
    }
    if (add) s = s.replace(jsAnchor, m => m + add);
  }

  if (s !== before) {
    changed++;
    console.log('  ' + f.padEnd(22) + ' 补充引用');
    if (WRITE) fs.writeFileSync(p, s);
  }
}
console.log('\n共 ' + changed + ' 个页面' + (WRITE ? '，已写入（加 --write 才改）' : '，未写入（加 --write 才改）'));
