/**
 * 线上验收（2026-11-19）
 * 与本地验收同样的判据，只是换成线上地址。
 * 注意：登录必须带 Origin 头，否则会被跨站校验挡成 400。
 */
const { chromium } = require('playwright-core');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.LIVE_BASE || 'https://wbapp-dfaidvewzckwutuwtacgju.apps.workbuddy.host';
const SHARE = process.env.LIVE_SHARE || '45RL5ROZK3';
const USER = process.env.LIVE_USER || '示例站长';
const PASS = process.env.LIVE_PASS || '';

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };

(async () => {
  console.log('\n=== 线上验收 ===\n' + BASE + '\n');
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });

  const lr = await ctx.request.post(BASE + '/api/auth/login?sharecode=' + SHARE, {
    data: { name: USER, password: PASS },
    headers: { Origin: BASE }
  });
  ok('线上登录', lr.status() === 200, 'HTTP ' + lr.status());

  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('c:' + m.text()); });

  await p.goto(BASE + '/?sharecode=' + SHARE, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(3500);

  /* 搜索 */
  let r = await p.evaluate(() => ({
    box: !!document.querySelector('#ssBox'),
    open: !!document.querySelector('#ssOpen'),
    entry: !!document.querySelector('#artEntryBtn')
  }));
  ok('顶栏有搜索入口', r.box && r.open);
  ok('顶栏有「界面」入口', r.entry);

  await p.click('#ssOpen');
  await p.fill('#ssInput', '班歌');
  await p.waitForTimeout(600);
  r = await p.evaluate(() => [...document.querySelectorAll('#ssPanel .ss-row .ss-t')].map(x => x.textContent));
  ok('线上搜「班歌」有结果', r.some(t => /班徽/.test(t)), r.join(' / '));
  await p.keyboard.press('Escape');

  /* 界面入口能打开设置抽屉，里面有美术版/功能版 */
  await p.click('#artEntryBtn');
  await p.waitForTimeout(500);
  r = await p.evaluate(() => {
    const box = document.querySelector('#artSettings');
    return {
      open: box && box.classList.contains('open'),
      mode: box ? [...box.querySelectorAll('[data-seg="mode"] button')].map(x => x.textContent.trim()) : []
    };
  });
  ok('点「界面」能打开设置抽屉', r.open);
  ok('抽屉里有「美术版 / 功能版」两个按钮', r.mode.join('') === '美术版功能版', r.mode.join('/'));
  await p.keyboard.press('Escape');

  /* 艺术层：画布有像素、五线谱浮在分组上、3D 在、悬停音符绑上 */
  r = await p.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    let n = 0;
    if (c) {
      const d = c.getContext('2d').getImageData(0, 0, Math.min(c.width, 500), Math.min(c.height, 400)).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 4) n++;
    }
    const groups = [...document.querySelectorAll('.dir-group')];
    const staffs = groups.map(g => g.querySelector('.staff-float')).filter(Boolean);
    return {
      pixels: n,
      canvasZ: c ? getComputedStyle(c).zIndex : '',
      groupCount: groups.length,
      staffCount: staffs.length,
      staffPos: staffs[0] ? getComputedStyle(staffs[0]).position : '',
      staffOpacity: staffs[0] ? getComputedStyle(staffs[0]).opacity : '',
      noteHead: staffs[0] ? staffs[0].querySelectorAll('.note-head').length : 0,
      notesOnEntry: document.querySelectorAll('.__artnotes').length,
      has3d: !!document.querySelector('.art3d'),
      cards3d: document.querySelectorAll('.art3d-card').length
    };
  });
  ok('画布在画（不是空画布）', r.pixels > 1000, r.pixels + ' 像素');
  ok('画布没有被背景压住', r.canvasZ !== '-1', 'z=' + r.canvasZ);
  ok('四个分组各挂五线谱', r.staffCount === 4, r.staffCount + '/' + r.groupCount);
  ok('五线谱是浮层、默认隐藏', r.staffPos === 'absolute' && r.staffOpacity === '0', r.staffPos + ' opacity=' + r.staffOpacity);
  ok('五线谱画了真音符（符头）', r.noteHead >= 10, r.noteHead + ' 个符头');
  ok('入口绑上了悬停音符', r.notesOnEntry > 0, r.notesOnEntry + ' 处');
  ok('首页有 3D 层叠卡片', r.has3d && r.cards3d >= 3, r.cards3d + ' 张');

  /* 小注释 */
  const pages = ['dev', 'fun', 'gallery', 'league', 'links', 'notices', 'resources', 'teambuilding', 'todos', 'works', 'members', 'identity', 'exam'];
  let left = [];
  for (const pg of pages) {
    await p.goto(BASE + '/' + pg + '.html?sharecode=' + SHARE, { waitUntil: 'domcontentloaded' });
    await p.waitForTimeout(400);
    const has = await p.evaluate(() => {
      const h = document.querySelector('.page-head h1');
      if (!h) return false;
      const s = h.parentElement.querySelector('.sub');
      return !!(s && s.textContent.trim());
    });
    if (has) left.push(pg);
  }
  ok('各板块标题下没有小注释', left.length === 0, '仍有：' + left.join(', '));

  /* 班歌候选 */
  await p.goto(BASE + '/identity.html?sharecode=' + SHARE, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2000);
  r = await p.evaluate(() => [...document.querySelectorAll('#songList .song-row')].map(x => ({
    t: (x.querySelector('.song-title') || {}).textContent || '',
    n: (x.querySelector('.song-note') || {}).textContent || ''
  })));
  ok('线上班歌候选有 25 首', r.length === 25, r.length + ' 首');
  ok('线上已去掉校歌', !r.some(x => /永恒的东风/.test(x.t)));
  ok('线上每首都有作者', r.every(x => x.n.trim()), r.filter(x => !x.n.trim()).map(x => x.t).join(','));

  console.log('\n控制台报错：' + (errs.length ? errs.slice(0, 3).join(' | ') : '无'));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
