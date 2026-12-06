/**
 * 给静态资源 URL 打版本号（2026-11-20）
 *
 * 为什么必须有这一步：
 *   2026-11-19 做加载优化时，把 js/css 的缓存设成了 1 小时
 *   （`Cache-Control: public, max-age=3600`），但**文件名没变**。
 *   结果：改了代码、发布了，用户浏览器一小时之内压根不去问服务器，
 *   一直用本机存的旧文件 —— 站长直接说「一个都没改」。
 *
 *   这是「长缓存 + 不变文件名」的经典事故。
 *   两种解法：
 *     a) 退回 no-cache，每次都用 ETag 验证 —— 安全，但每次开页多一轮往返
 *     b) 文件名/URL 带内容版本号 —— 改了 URL 就变，浏览器必然重新拉，
 *        而且可以放心设长缓存，性能最好
 *   选 b。
 *
 * 做法：读每个 js/css 文件的内容算 8 位哈希，
 * 把 html 里 `js/xxx.js` 改写成 `js/xxx.js?v=<hash>`。
 * 内容不变 → 版本号不变（缓存继续有效）；内容一变 → 版本号变（立刻拉新的）。
 *
 * 用法：
 *   node tools/version_assets.js          看哪些要改
 *   node tools/version_assets.js --write  真改
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUB = path.join(__dirname, '..', 'public');
const WRITE = process.argv.includes('--write');

/* 内容哈希：同一个文件永远得到同一个版本号 */
const versionCache = {};
function verOf(relPath) {
  if (versionCache[relPath]) return versionCache[relPath];
  const abs = path.join(PUB, relPath);
  if (!fs.existsSync(abs)) return null;
  const h = crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex').slice(0, 8);
  versionCache[relPath] = h;
  return h;
}

const files = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));
let changed = 0, refs = 0, missing = 0;

for (const f of files) {
  const p = path.join(PUB, f);
  let s = fs.readFileSync(p, 'utf8');
  const before = s;

  /*
    匹配 src="js/x.js" / href="css/x.css"，三种情况都要处理：
      1. 没版本号            → 加上
      2. 有 ?v=旧版本号       → 换成新的
      3. 有别的 query 参数    → 在后面追加 &v=（目前没有这种，留着防以后）
    只处理本地相对路径，不碰 http(s):// 和 //cdn 之类。
  */
  s = s.replace(/((?:src|href)=")((?:\.\/)?(?:js|css)\/([\w\-]+\.(?:js|css)))((?:\?[^"]*)?)(")/g,
    (m, p1, full, filename, query, p5) => {
      const rel = full.replace(/^\.\//, '');
      const v = verOf(rel);
      if (!v) { missing++; return m; }
      refs++;
      /* 已有 v= 就替换，没有就追加 */
      let q = query || '';
      if (/[?&]v=/.test(q)) q = q.replace(/([?&])v=[^&]*/, '$1v=' + v);
      else q = q ? q + '&v=' + v : '?v=' + v;
      return p1 + full + q + p5;
    });

  if (s !== before) {
    changed++;
    if (WRITE) fs.writeFileSync(p, s);
  }
}

console.log('页面 ' + files.length + ' 个，改到 ' + changed + ' 个，处理引用 ' + refs + ' 处' +
  (missing ? '，' + missing + ' 处文件不存在已跳过' : ''));
if (!WRITE) console.log('（只预演，没写入。加 --write 才改）');
else console.log('已写入。');

/* 顺手把版本号表打出来，方便核对 */
const seen = {};
for (const k of Object.keys(versionCache)) seen[k] = versionCache[k];
console.log('\n本次版本号：');
Object.keys(seen).sort().forEach(k => console.log('  ' + k.padEnd(24) + seen[k]));
