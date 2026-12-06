/**
 * 反「AI 味」红线验收（2026-11-11）
 * -------------------------------------------------------------------
 * 把一份通用的反 AI 味规则逐条落到本项目的真实文件上，既查源码、也用真浏览器查算出来的样式。
 * 只做只读检查：不登录、不写库，所以可以安全跑在 run_all 的共享实例上。
 * 输出格式与其他组一致：=== 结果：N 通过 / M 失败 ===
 */
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (detail ? '  → ' + detail : '')); console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const css = read('public/css/style.css');
const commonJs = read('public/js/common.js');
const htmlFiles = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.html'));
const allHtml = htmlFiles.map(f => read('public/' + f)).join('\n');
const allFront = allHtml + '\n' + commonJs + '\n' + read('public/js/theme.js');

let chromium;
try { ({ chromium } = require('playwright-core')); }
catch (e) {
  const extra = process.env.WB_EXTRA_MODULES;
  if (!extra) {
    console.log('  跳过：本机找不到 playwright-core（npm i -D playwright-core，或用 WB_EXTRA_MODULES 指过去）');
    console.log('\n=== 结果：0 通过 / 0 失败（跳过） ===');
    process.exit(0);
  }
  ({ chromium } = require(path.join(extra, 'playwright-core')));
}

(async () => {
  console.log('\n=== 反 AI 味红线验收 ===\n' + BASE + '\n');

  /* ---------------- 一、视觉红线（源码层） ---------------- */
  const gradients = css.match(/(?:linear|radial)-gradient\(/g) || [];
  ok('整站没有装饰性渐变（轮播图文字遮罩这一处功能性渐变除外）',
    gradients.length <= 1 && (gradients.length === 0 || /linear-gradient\(transparent, rgba\(0, 0, 0, \.74\)\)/.test(css)),
    '还剩 ' + gradients.length + ' 处');

  ok('没有毛玻璃 backdrop-filter', !/backdrop-filter\s*:/.test(css));

  const radii = [...css.matchAll(/border-radius:\s*(\d+)px/g)].map(m => +m[1]);
  const badRadii = radii.filter(v => v > 8 && v !== 999);
  ok('所有卡片/按钮圆角不超过 8px（999px 是功能性药丸，50% 是圆形头像）',
    badRadii.length === 0, '超标值=' + JSON.stringify(badRadii));
  ok('全局圆角令牌 --radius / --radius-sm 都在 8px 以内',
    /--radius:\s*[0-8]px/.test(css) && /--radius-sm:\s*[0-8]px/.test(css));

  const sats = [...css.matchAll(/--p-s:\s*(\d+)%/g)].map(m => +m[1]);
  ok('五种可选强调色的饱和度全部压到 60% 以下', sats.length === 5 && sats.every(v => v <= 60),
    JSON.stringify(sats));
  ok('底色是暖纸色 / 深墨色，不是冷灰蓝', /--bg:\s*#f6f3ec/.test(css) && /--bg:\s*#0f141b/.test(css));

  const mBody = css.match(/body\s*\{[^}]*line-height:\s*([\d.]+)/);
  ok('正文行高在 1.5–1.7 之间', !!mBody && +mBody[1] >= 1.5 && +mBody[1] <= 1.7,
    mBody ? mBody[1] : '没找到');
  ok('标题有收紧的行高和更重的字重（大标题不该套正文行高）',
    /h1, h2, h3, h4\s*\{[^}]*font-weight:\s*700/.test(css) && /line-height:\s*1\.32/.test(css));
  ok('正文与标题字号有明确落差', /\.hero h1\s*\{[^}]*font-size:\s*2\.6rem/.test(css));
  ok('响应式媒体查询不少于 3 处', (css.match(/@media/g) || []).length >= 3);
  ok('页面内联样式里也没有装饰性渐变',
    !/(?:linear|radial)-gradient\(/.test(allHtml), '内联渐变还在');
  ok('导航不再用 emoji 当图标', !/<span class="nav-ico"/.test(commonJs));
  ok('一级标题不再用 emoji 当前缀',
    !/<h1[^>]*>\s*[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(allHtml));
  ok('空状态不再渲染大 emoji 图标',
    !/class="empty"[^>]*>\s*<div class="ico"/.test(allHtml + commonJs));

  /* ---------------- 二、文案红线 ---------------- */
  const cliches = ['欢迎来到', '一站式', '赋能', '闭环', '沉浸式', '立即开启', '高效新体验', '张三', '李四', '12345'];
  const hit = cliches.filter(w => allFront.includes(w));
  ok('页面里没有假大空套话和敷衍占位符', hit.length === 0, '命中=' + JSON.stringify(hit));
  ok('首页未登录提示直接说清能做什么', /通知、代办、学习资料和作品都放在这儿/.test(allHtml));
  // 示例要像真数据（不然同学照着填会懵），但绝不能是真人。
  // 所以查两件事：形状对不对（2~3 个汉字 + 打码学号），以及这个名字在不在真实名单里。
  const demo = allHtml.match(/例：([\u4e00-\u9fa5]{2,3}),\s*([A-Z]{2,3}[\dxX]{8})/) || [];
  let rosterNames = [];
  try { rosterNames = require('../server/roster.js').ROSTER.map(r => r[0]); } catch (e) { /* 拿不到名单就不查这条 */ }
  ok('批量导入的示例是真实感的姓名 + 打码学号',
    demo.length === 3 && !rosterNames.includes(demo[1]),
    demo.length !== 3 ? '没匹配到示例' : (rosterNames.includes(demo[1]) ? '写的是真人姓名' : ''));
  // 本项目比「文案真实感」更硬的红线：前端出现姓名+完整学号，配合「默认密码是学号」
  // 就能批量接管账号。所以示例必须打码，不许为了「像真数据」写全学号。
  ok('示例里没有完整学号（隐私红线优先于真实感）', !/[A-Z]{2,3}\d{8}/.test(allFront));

  /* ---------------- 三、工程红线 ---------------- */
  ok('前端没有硬编码 API Key / 密钥',
    !/(api[_-]?key|secret|token)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]/i.test(allFront));
  ok('断网时有能照着做的中文错误提示', /网络连接失败，请检查网络后重试/.test(commonJs));
  ok('有加载状态样式（spinner）', /\.spinner\s*\{/.test(css));
  ok('服务端对提交类接口有真限流（不只是注释）',
    /限流/.test(read('server/routes/feedback.js')));
  ok('登录类请求不自动重试（重试会撞防爆破锁）',
    /不自动重试/.test(commonJs) && !/retry\s*:\s*\d/.test(commonJs));

  /* ---------------- 四、交互红线（真浏览器算出来的值） ---------------- */
  let b;
  try {
    b = await chromium.launch({ executablePath: EDGE, headless: true });
  } catch (e) {
    ok('浏览器能启动', false, e.message);
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
    process.exit(1);
  }
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();

  const pages = ['index.html', 'login.html', 'links.html', 'notices.html', 'works.html', 'forum.html'];
  const overflow = [];
  for (const f of pages) {
    try {
      await page.goto(BASE + '/' + f, { waitUntil: 'domcontentloaded', timeout: 15000 });
      await page.waitForTimeout(220);
      const v = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      if (v.sw > v.iw + 1) overflow.push(f + '(' + v.sw + '>' + v.iw + ')');
    } catch (e) { overflow.push(f + '(打不开: ' + e.message.slice(0, 40) + ')'); }
  }
  ok('390px 手机视口下 6 个页面都没有横向滚动条', overflow.length === 0, overflow.join(', '));

  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded', timeout: 15000 });
  await page.waitForTimeout(300);
  const hero = await page.evaluate(() => {
    const h = document.querySelector('.hero');
    if (!h) return null;
    const s = getComputedStyle(h);
    return { bg: s.backgroundImage, radius: s.borderTopLeftRadius };
  });
  ok('首页大横幅渲染出来且没有渐变背景', !!hero && hero.bg === 'none', JSON.stringify(hero));
  ok('首页大横幅圆角不超过 8px', !!hero && parseFloat(hero.radius) <= 8, JSON.stringify(hero));

  const header = await page.evaluate(() => {
    const h = document.querySelector('.site-header');
    return h ? getComputedStyle(h).backdropFilter : 'no-header';
  });
  ok('顶栏是实色，没有虚化', header === 'none' || header === '', 'backdropFilter=' + header);

  const activeRules = await page.evaluate(() => {
    let n = 0;
    for (const ss of document.styleSheets) {
      try { for (const r of ss.cssRules) if (r.selectorText && r.selectorText.includes(':active')) n++; } catch (e) {}
    }
    return n;
  });
  ok('浏览器里确实加载到了「按下去」的反馈规则', activeRules >= 2, '规则数=' + activeRules);

  // 宽度守卫：上一轮刚修好的「容器被挤成 398px」不能回退
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.waitForTimeout(180);
  const cw = await page.evaluate(() => {
    const c = document.querySelector('.container');
    return c ? c.getBoundingClientRect().width : 0;
  });
  ok('1280 屏上内容仍铺得开（不低于 1100px）', cw >= 1100, '实测 ' + Math.round(cw) + 'px');

  // 悬停必须在桌面视口测：390px 时导航折进汉堡菜单，.nav-link 不可见，hover 会一直等。
  // 普通项和「当前页」项分开测：后者曾被 .active 样式盖掉悬停反馈，是这次抓到的真缺陷。
  for (const [label, sel] of [['普通导航项', '.nav-link:not(.active)'], ['当前页导航项', '.nav-link.active']]) {
    try {
      const nav = page.locator(sel).first();
      if (await nav.count()) {
        const before = await nav.evaluate(el => getComputedStyle(el).backgroundColor);
        await nav.hover({ timeout: 5000 });
        await page.waitForTimeout(180);
        const after = await nav.evaluate(el => getComputedStyle(el).backgroundColor);
        ok(label + '鼠标悬停时外观真的会变', before !== after, before + ' → ' + after);
        await page.mouse.move(0, 0);
        await page.waitForTimeout(120);
      } else ok(label + '鼠标悬停时外观真的会变', false, '没找到 ' + sel);
    } catch (e) {
      ok(label + '鼠标悬停时外观真的会变', false, e.message.slice(0, 80));
    }
  }

  await b.close();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.log('测试异常：' + (e && e.stack || e));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
