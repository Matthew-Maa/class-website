/**
 * 浏览器交互实测（2026-11-10 十项需求）
 * 用本机 Edge 真点一遍：在校状态申报 / 身体状况打卡 / 链接搜索 / 求助弹窗 / CTF 管理面板 / 通知按钮
 * 用法：BASE=http://127.0.0.1:8112 NODE_PATH=<playwright-core 所在目录> node tools/ui_20261110_test.js
 */
const { chromium } = require('playwright-core');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8112';
const USER = process.env.WB_TEST_USER || '示例站长';
const PASS = (process.env.TEST_ADMIN_PASS || 'devtest');

let pass = 0, fail = 0;
const fails = [];
const ok = (n, c, e = '') => {
  if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); }
  else { fail++; fails.push(n + (e ? ' — ' + e : '')); console.log('  ✗ ' + n + (e ? '  ' + e : '')); }
};

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  const r = await ctx.request.post(BASE + '/api/auth/login', { data: { name: USER, password: PASS } });
  ok('管理员登录成功', r.status() === 200, 'HTTP ' + r.status());

  /* 2026-11-20：「在校状态」板块已按站长要求下线（campus.html 归档到 _下线归档/），
     这一整段页面级 E2E 随之移除。后端 /api/campus/* 仍然保留、
     在 features 专项里还有接口层测试，将来若恢复页面可以直接用。 */

  /* ---------------- 链接大全 ---------------- */
  const p2 = await ctx.newPage();
  await p2.goto(BASE + '/links.html', { waitUntil: 'networkidle' });
  await p2.waitForTimeout(500);
  const allLinks = await p2.locator('.link-item').count();
  ok('链接全部渲染', allLinks >= 20, allLinks + ' 条');
  await p2.fill('#search', '图书馆');
  await p2.waitForTimeout(300);
  const filtered = await p2.locator('.link-item').count();
  ok('搜索「图书馆」能筛出结果', filtered >= 1 && filtered < allLinks, filtered + ' / ' + allLinks);
  const href = await p2.locator('.link-item').first().getAttribute('href');
  ok('链接是 https 开头', String(href || '').startsWith('https://'), href);
  const tgt = await p2.locator('.link-item').first().getAttribute('target');
  ok('链接新窗口打开', tgt === '_blank', String(tgt));
  await p2.close();

  /* ---------------- 求助 / 悬赏 ---------------- */
  const p3 = await ctx.newPage();
  const e3 = [];
  p3.on('pageerror', e => e3.push(e.message));
  await p3.goto(BASE + '/helps.html', { waitUntil: 'networkidle' });
  await p3.waitForTimeout(500);
  await p3.click('#newBtn');
  await p3.waitForTimeout(400);
  ok('点「发一个」弹出表单', await p3.locator('#h_title').isVisible());
  ok('有积分输入框', await p3.locator('#h_points').isVisible());
  ok('有自定义答谢输入框', await p3.locator('#h_note').isVisible());
  await p3.keyboard.press('Escape');
  await p3.waitForTimeout(300);
  ok('求助页无脚本错误', e3.length === 0, e3.join(' | '));
  await p3.close();

  /* ---------------- CTF ---------------- */
  const p4 = await ctx.newPage();
  const e4 = [];
  p4.on('pageerror', e => e4.push(e.message));
  await p4.goto(BASE + '/ctf.html', { waitUntil: 'networkidle' });
  await p4.waitForTimeout(500);
  await p4.click('#adminBtn');
  await p4.waitForTimeout(400);
  ok('CTF 管理面板能打开', await p4.locator('#c_code').isVisible());
  ok('CTF 页无脚本错误', e4.length === 0, e4.join(' | '));
  await p4.close();

  /* ---------------- 通知 ---------------- */
  const p5 = await ctx.newPage();
  await p5.goto(BASE + '/notices.html', { waitUntil: 'networkidle' });
  await p5.waitForTimeout(600);
  ok('通知页有「定期通知」按钮', await p5.locator('#tplBtn').isVisible());
  const childBtns = await p5.locator('[data-child]').count();
  ok('通知上有「＋子通知」按钮', childBtns > 0, childBtns + ' 个');
  await p5.click('#tplBtn');
  await p5.waitForTimeout(500);
  ok('定期通知面板能打开', await p5.locator('#t_title').isVisible());
  await p5.close();

  /* ---------------- 论坛 ---------------- */
  const p6 = await ctx.newPage();
  const e6 = [];
  p6.on('pageerror', e => e6.push(e.message));
  await p6.goto(BASE + '/forum.html', { waitUntil: 'networkidle' });
  await p6.waitForTimeout(600);
  ok('论坛页无脚本错误', e6.length === 0, e6.join(' | '));
  await p6.close();

  /* ---------------- 班徽班服班歌 ---------------- */
  const p7 = await ctx.newPage();
  await p7.goto(BASE + '/identity.html', { waitUntil: 'networkidle' });
  await p7.waitForTimeout(400);
  const cards = await p7.locator('.ident-card').count();
  ok('三张卡片都在（班徽/班服/班歌）', cards === 3, cards + ' 张');
  const pend = await p7.locator('.pending-tag').count();
  ok('三项都标了「待定」', pend === 3, pend + ' 个');
  await p7.close();

  /* ---------------- 导航 ---------------- */
  const p8 = await ctx.newPage();
  await p8.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await p8.waitForTimeout(700);
  const navTxt = await p8.locator('#navLinks').innerText();
  for (const k of ['在校', '悬赏', '链接', '班徽']) {
    ok('导航里有「' + k + '」', navTxt.includes(k));
  }
  await p8.close();

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  await b.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('交互实测异常：', e); process.exit(1); });
