/**
 * 站内功能搜索验收（2026-11-19）
 * 真浏览器里点：搜索框出现、输入能匹配、上下键选、回车真跳/真生效。
 */
const { chromium } = require('playwright-core');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };

(async () => {
  console.log('\n=== 站内功能搜索 ===\n' + BASE + '\n');
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (USER && PASS) await ctx.request.post(BASE + '/api/auth/login', { data: { name: USER, password: PASS } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));

  await p.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);

  /* 1. 入口在顶栏 */
  let r = await p.evaluate(() => {
    const box = document.querySelector('#ssBox');
    if (!box) return { has: false };
    const btn = box.querySelector('#ssOpen');
    const bb = btn.getBoundingClientRect();
    const hb = document.querySelector('.site-header');
    return {
      has: true,
      inHeader: hb ? hb.contains(box) : false,
      btnVisible: bb.width > 0,
      btnRect: { x: Math.round(bb.x), y: Math.round(bb.y), w: Math.round(bb.width) },
      headerH: hb ? Math.round(hb.getBoundingClientRect().height) : 0
    };
  });
  ok('顶栏有搜索入口', r.has && r.inHeader);
  ok('搜索按钮可见', r.btnVisible, JSON.stringify(r.btnRect));

  /* 2. 点开、输入 */
  await p.click('#ssOpen');
  await p.waitForTimeout(400);
  r = await p.evaluate(() => {
    const f = document.querySelector('#ssField');
    const inp = document.querySelector('#ssInput');
    return { fieldShown: f && getComputedStyle(f).display !== 'none', focused: document.activeElement === inp };
  });
  ok('点击后展开输入框', r.fieldShown);
  ok('输入框自动获得焦点', r.focused);

  await p.fill('#ssInput', '班歌');
  await p.waitForTimeout(400);
  r = await p.evaluate(() => {
    const rows = [...document.querySelectorAll('#ssPanel .ss-row')];
    return {
      panelOn: document.querySelector('#ssPanel').classList.contains('on'),
      n: rows.length,
      first: rows[0] ? rows[0].querySelector('.ss-t').textContent : '',
      texts: rows.map(x => x.querySelector('.ss-t').textContent)
    };
  });
  ok('结果面板弹出', r.panelOn);
  ok('搜「班歌」能匹配到班徽班服班歌', r.texts.some(t => /班徽/.test(t)), r.texts.join(' / '));

  /* 3. 回车真跳转 */
  await p.keyboard.press('Enter');
  await p.waitForTimeout(1600);
  ok('回车跳到班徽班服班歌页', p.url().includes('identity.html'), p.url());

  /* 4. 功能类：搜「深色」→ 回车真的换主题 */
  await p.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1800);
  /* 先把主题强制设成浅色，否则上一轮跑过会留在深色，这条就测不出来 */
  await p.evaluate(() => { if (window.Theme && window.Theme.set) window.Theme.set({ theme: 'light' }); else document.documentElement.setAttribute('data-theme', 'light'); });
  await p.waitForTimeout(300);
  const themeBefore = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await p.click('#ssOpen');
  await p.fill('#ssInput', '深色');
  await p.waitForTimeout(400);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(600);
  const themeAfter = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  ok('搜「深色」回车后主题真的切了', themeAfter === 'dark' && themeBefore !== 'dark', themeBefore + ' → ' + themeAfter);

  /* 5. 搜「功能版」→ 切到功能版，装饰收起 */
  await p.click('#ssOpen');
  await p.fill('#ssInput', '功能版');
  await p.waitForTimeout(400);
  await p.keyboard.press('Enter');
  await p.waitForTimeout(700);
  r = await p.evaluate(() => ({
    mode: document.documentElement.getAttribute('data-ui-mode'),
    canvas: (() => { const c = document.querySelector('.art-canvas'); return c ? getComputedStyle(c).display : ''; })(),
    staff: (() => { const s = document.querySelector('.staff-float'); return s ? getComputedStyle(s).display : ''; })()
  }));
  ok('搜「功能版」能切到功能版', r.mode === 'func', 'mode=' + r.mode);
  ok('功能版里装饰真的收起', r.canvas === 'none' && r.staff === 'none');

  /* 切回美术版，后面还要用 */
  await p.evaluate(() => window.ArtLayer && window.ArtLayer.setMode('art'));

  /* 6. 方向键 + Esc */
  await p.click('#ssOpen');
  await p.fill('#ssInput', '通知');
  await p.waitForTimeout(400);
  await p.keyboard.press('ArrowDown');
  await p.waitForTimeout(200);
  r = await p.evaluate(() => {
    const on = document.querySelector('#ssPanel .ss-row.on');
    return { has: !!on, text: on ? on.querySelector('.ss-t').textContent : '' };
  });
  ok('↓ 键能选中第一项', r.has, r.text);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(300);
  r = await p.evaluate(() => ({
    panel: document.querySelector('#ssPanel').classList.contains('on'),
    on: document.querySelector('#ssBox').classList.contains('on')
  }));
  ok('Esc 能收起', !r.panel && !r.on);

  /* 7. Ctrl+K 快捷键 */
  await p.keyboard.press('Control+k');
  await p.waitForTimeout(400);
  r = await p.evaluate(() => document.querySelector('#ssBox').classList.contains('on'));
  ok('Ctrl+K 能唤起搜索', r);
  await p.keyboard.press('Escape');

  /* 8. 搜不到时给提示，不炸 */
  await p.click('#ssOpen');
  await p.fill('#ssInput', 'zzzzz不存在');
  await p.waitForTimeout(400);
  r = await p.evaluate(() => ({
    empty: !!document.querySelector('#ssEmpty'),
    rows: document.querySelectorAll('#ssPanel .ss-row').length
  }));
  ok('搜不到时显示提示而不是空白', r.empty && r.rows === 0);
  await p.keyboard.press('Escape');

  /* 9. 每个页面都能用（不是只有首页） */
  const pages = ['gallery', 'forum', 'identity', 'dev', 'members', 'admin'];
  let missing = [];
  for (const pg of pages) {
    await p.goto(BASE + '/' + pg + '.html', { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(900);
    const has = await p.evaluate(() => !!document.querySelector('#ssBox #ssOpen'));
    if (!has) missing.push(pg);
  }
  ok('抽查 6 个页面都有搜索入口', missing.length === 0, '缺：' + missing.join(','));

  /* 10. 手机宽度下不撑破 */
  await p.setViewportSize({ width: 375, height: 812 });
  await p.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1600);
  await p.click('#ssOpen').catch(() => {});
  await p.fill('#ssInput', '通知').catch(() => {});
  await p.waitForTimeout(400);
  r = await p.evaluate(() => ({
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    sw: document.documentElement.scrollWidth,
    panelW: (() => { const x = document.querySelector('#ssPanel'); return x ? Math.round(x.getBoundingClientRect().width) : 0; })(),
    vw: window.innerWidth
  }));
  ok('手机上不产生横向滚动', !r.overflowX, 'scrollWidth=' + r.sw + ' / 屏宽 ' + r.vw);
  ok('手机上结果面板不超出屏宽', r.panelW > 0 && r.panelW <= r.vw, r.panelW + ' / ' + r.vw);

  console.log('\n控制台报错：' + (errs.length ? errs.join(' | ') : '无'));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
