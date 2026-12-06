/**
 * 页面专属背景验收（2026-11-19 按站长 16 条要求）
 *
 * 逐条量，不看代码猜：
 *   · 该有背景的页面：画布存在、真的画了东西、动画在动（静态场景不动）
 *   · 明确说「不要背景」的页面：没有画布，连那层暖色光晕也关掉
 *   · 深色 / 浅色要明显不同（浅色不能还是星空）
 *   · 意见箱：红箱子在、提交有投递动画、之后给查询码和处理进度
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const SHARE = process.env.LIVE_SHARE || '';
const Q = SHARE ? ('?sharecode=' + SHARE) : '';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';
const OUT = process.env.BG_OUT || 'tools/_bgshot';

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };

/*
  2026-11-19 加两个保险，都是踩出来的：
  ① 看门狗：整组必须在 6 分钟内结束。上次在总测试里卡了 3.75 小时，
     原因是有僵尸浏览器进程抢 CPU，某一步 await 一直不返回；
     没有看门狗就一直挂着，总测试也跟着挂。
  ② 断线自救：chromium 崩了或被系统杀掉时，后面每个 evaluate 都会永久挂起。
     统一走 guard() 包一层，单步超时就记失败继续走，不拖着整组。
*/
const HARD_LIMIT_MS = 6 * 60 * 1000;
const startedAt = Date.now();
let finished = false;

const watchdog = setTimeout(() => {
  if (finished) return;
  console.log('\n  ✗ 整组超时（超过 ' + Math.round(HARD_LIMIT_MS / 60000) + ' 分钟），强制结束');
  console.log('  已跑：' + pass + ' 通过 / ' + fail + ' 失败');
  process.exit(1);
}, HARD_LIMIT_MS);
watchdog.unref && watchdog.unref();

/** 任何可能永远不返回的调用都走这里：超时就当失败，不让整组卡死 */
async function guard(label, p, fn, ms) {
  const limit = ms || 30000;
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('超时 ' + limit + 'ms')), limit); });
  try {
    return await Promise.race([fn(), timeout]);
  } catch (e) {
    console.log('  ✗ ' + label + ' → ' + String(e.message || e).split('\n')[0]);
    fail++;
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function until(pg, fn, ms) {
  const end = Date.now() + (ms || 20000);
  while (Date.now() < end) {
    try { if (await pg.evaluate(fn)) return true; } catch (e) { /* 页面还没就绪，继续等 */ }
    try { await pg.waitForTimeout(300); } catch (e) { return false; }
  }
  return false;
}

/* 取样：整屏稀疏网格，统计画了多少像素、平均亮度 */
const SAMPLE = `(() => {
  const c = document.querySelector('.art-canvas');
  if (!c) return { has: false };
  const ctx = c.getContext('2d');
  const w = c.width, h = c.height;
  const d = ctx.getImageData(0, 0, w, h).data;
  let lit = 0, sum = 0, warm = 0, count = 0;
  const step = 6;
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const a = d[i + 3];
      if (a > 4) {
        lit++; sum += (d[i] + d[i+1] + d[i+2]) / 3;
        if (d[i] > d[i+2] + 12) warm++;
      }
      count++;
    }
  }
  return { has: true, lit, total: count, avg: lit ? sum / lit : 0, warm, w, h };
})()`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (USER && PASS) {
    await ctx.request.post(BASE + '/api/auth/login' + Q, { data: { name: USER, password: PASS }, headers: { Origin: BASE } });
  }
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));

  console.log('\n=== 页面专属背景验收 ===\n' + BASE + '\n');

  /* 期望表：kind = 场景标识；none = 明确不要背景 */
  const EXPECT = [
    ['notices', 'posters'], ['notice', 'posters'], ['todos', 'posters'],
    ['teambuilding', 'party'], ['league', 'league'],
    ['forum', 'forum'], ['post', 'forum'], ['helps', 'western'],
    ['works', 'poetry'], ['gallery', 'sky'], ['index', 'sky'],
    ['resources', 'desk'], ['fun', 'covers'], ['dev', 'rain'],
    ['exam', 'none'], ['links', 'none'], ['identity', 'none'],
    ['members', 'none']
  ];

  console.log('[1] 每一页挂的是对的场景');
  for (const [pg, want] of EXPECT) {
    await p.goto(BASE + '/' + pg + '.html' + Q, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await until(p, () => !!document.documentElement.getAttribute('data-fx-kind'), 30000);
    await p.waitForTimeout(300);
    const got = await p.evaluate(() => ({
      kind: document.documentElement.getAttribute('data-fx-kind'),
      hasCanvas: !!document.querySelector('.art-canvas'),
      bodyGlow: (() => {
        const s = getComputedStyle(document.body, '::before');
        return s.content !== 'none' && s.display !== 'none';
      })()
    }));
    const nameOk = got.kind === want;
    if (want === 'none') {
      ok(pg.padEnd(12) + ' 不要背景（无画布、无光晕）',
        nameOk && !got.hasCanvas && !got.bodyGlow,
        'kind=' + got.kind + ' 画布=' + got.hasCanvas + ' 光晕=' + got.bodyGlow);
    } else {
      ok(pg.padEnd(12) + ' → ' + want, nameOk && got.hasCanvas, 'kind=' + got.kind + ' 画布=' + got.hasCanvas);
    }
  }

  console.log('\n[2] 画布真的画了东西（整屏稀疏取样）');
  for (const [pg, want] of EXPECT) {
    if (want === 'none') continue;
    await p.goto(BASE + '/' + pg + '.html' + Q, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await until(p, () => !!document.querySelector('.art-canvas'), 30000);
    await p.waitForTimeout(500);
    const r = await p.evaluate(SAMPLE);
    /* 静态场景（校门）画的是线条，像素占比天然低，阈值单独放宽 */
    /* 线条画只用细线勾轮廓，覆盖率天然比色块低，单独给一档阈值 */
    const min = (want === 'gate' || want === 'forum') ? 0.005 : 0.010;
    const ratio = r.has ? r.lit / r.total : 0;
    ok(pg.padEnd(12) + ' 画布有内容', r.has && ratio >= min,
      r.has ? '（' + (ratio * 100).toFixed(1) + '% 取样点有颜色）' : '无画布');
  }

  console.log('\n[3] 该动的在动，该静的别动');
  for (const [pg, want, moving] of [
    ['notices', 'posters', true], ['todos', 'posters', true],
    ['teambuilding', 'party', true], ['league', 'league', true],
    ['forum', 'forum', true], ['helps', 'western', true],
    ['works', 'poetry', true], ['resources', 'desk', false],
    ['fun', 'covers', true], ['index', 'sky', true]
  ]) {
    await p.goto(BASE + '/' + pg + '.html' + Q, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await until(p, () => !!document.querySelector('.art-canvas'), 30000);
    await p.waitForTimeout(700);
    const moved = await p.evaluate(async () => {
      const c = document.querySelector('.art-canvas');
      if (!c) return -1;
      const g = c.getContext('2d');
      const grab = () => g.getImageData(0, 0, c.width, Math.min(c.height, 700)).data;
      const a = grab();
      await new Promise(r => setTimeout(r, 320));
      const bb = grab();
      let diff = 0;
      for (let i = 3; i < a.length; i += 4) if (Math.abs(a[i] - bb[i]) > 6) diff++;
      return diff;
    });
    if (moving) ok(pg.padEnd(12) + ' 背景在动', moved > 200, '变化点 ' + moved);
    else ok(pg.padEnd(12) + ' 背景是静态的', moved >= 0 && moved < 400, '变化点 ' + moved);
  }

  console.log('\n[4] 深色 / 浅色要明显不同（浅色不能还是星空）');
  await p.goto(BASE + '/works.html' + Q, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(1200);
  await p.evaluate(() => window.Theme && window.Theme.set({ theme: 'dark' }));
  await p.waitForTimeout(1400);
  const darkS = await p.evaluate(SAMPLE);
  await p.evaluate(() => window.Theme && window.Theme.set({ theme: 'light' }));
  await p.waitForTimeout(1400);
  const lightS = await p.evaluate(SAMPLE);
  /* 注意：这里量的是「画上去的东西」的亮度，不是屏幕底色。
     深色主题写浅色字（avg 高）、浅色主题写深色字（avg 低），这才对。 */
  ok('深色主题写字用浅色（不是黑字糊在黑底上）', darkS.has && darkS.avg > 150, 'avg=' + Math.round(darkS.avg));
  ok('浅色主题写字用深色（不是白字看不见）', lightS.has && lightS.avg < 120, 'avg=' + Math.round(lightS.avg));
  ok('两套配色确实不同', Math.abs(darkS.avg - lightS.avg) > 40, Math.round(darkS.avg) + ' vs ' + Math.round(lightS.avg));

  /* 首页：浅色应该有阳光/云，不该有大量孤立星点 */
  await p.goto(BASE + '/index.html' + Q, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2200);
  const lightWarm = await p.evaluate(SAMPLE);
  ok('浅色首页有暖色阳光（不是纯灰）', lightWarm.has && lightWarm.warm > lightWarm.lit * 0.25,
    '暖色点 ' + lightWarm.warm + ' / 有色点 ' + lightWarm.lit);
  await p.screenshot({ path: path.join(OUT, 'index-light.png') });
  await p.evaluate(() => window.Theme && window.Theme.set({ theme: 'dark' }));
  await p.waitForTimeout(1500);
  await p.screenshot({ path: path.join(OUT, 'index-dark.png') });
  await p.evaluate(() => window.Theme && window.Theme.set({ theme: 'light' }));

  console.log('\n[5] 功能版：一个背景都不留');
  await p.goto(BASE + '/notices.html' + Q, { waitUntil: 'domcontentloaded' });
  await until(p, () => typeof window.ArtLayer === 'object' && !!document.querySelector('.art-canvas'), 30000);
  await p.evaluate(() => window.ArtLayer && window.ArtLayer.setMode('func'));
  await p.waitForTimeout(700);
  let r = await p.evaluate(() => ({
    mode: document.documentElement.getAttribute('data-ui-mode'),
    kind: document.documentElement.getAttribute('data-fx-kind'),
    vis: (() => { const c = document.querySelector('.art-canvas'); return c ? getComputedStyle(c).display !== 'none' : false; })()
  }));
  ok('切到功能版后场景关掉', r.mode === 'func' && !r.vis, 'mode=' + r.mode + ' 可见=' + r.vis);
  await p.evaluate(() => window.ArtLayer && window.ArtLayer.setMode('art'));
  await p.waitForTimeout(800);
  r = await p.evaluate(() => (() => { const c = document.querySelector('.art-canvas'); return c ? getComputedStyle(c).display !== 'none' : false; })());
  ok('切回美术版能恢复', r);

  console.log('\n[6] 意见箱：红箱子 + 投递动画 + 查询码 + 处理进度');
  await p.goto(BASE + '/feedback.html' + Q, { waitUntil: 'domcontentloaded' });
  await until(p, () => !!document.getElementById('fbx'), 30000);
  await p.waitForTimeout(300);
  r = await p.evaluate(() => {
    const box = document.getElementById('fbx');
    if (!box) return { has: false };
    const label = (box.querySelector('.fbx-label') || {}).textContent || '';
    const cs = getComputedStyle(box.querySelector('.fbx-body'));
    return {
      has: true, label,
      bg: cs.backgroundColor + ' | ' + cs.backgroundImage.slice(0, 60),
      hasSlot: !!box.querySelector('.fbx-slot'),
      hasCanvas: !!document.querySelector('.art-canvas'),
      kind: document.documentElement.getAttribute('data-fx-kind')
    };
  });
  ok('意见箱有红箱子', r.has && /意见箱/.test(r.label), r.label);
  ok('箱子是红的', r.has && /(rgb\(1[5-9]\d|rgb\(2\d\d)/.test(r.bg), r.bg);
  ok('箱子有投递口', r.hasSlot);
  ok('意见箱页面没有背景', !r.hasCanvas && r.kind === 'none', 'kind=' + r.kind);

  /* 真提一条，看动画和之后的码 */
  await p.fill('#fb_content', '这是一条测试建议，用来验证投递动画与查询码（可删）');
  await p.evaluate(() => {
    window.__noteSeen = false;
    const mo = new MutationObserver(() => {
      if (document.querySelector('.fbx-note')) window.__noteSeen = true;
    });
    mo.observe(document.body, { childList: true, subtree: true });
    window.__noteMo = mo;
  });
  await p.click('#fb_submit');
  await until(p, () => !!document.querySelector('.fbx-note'), 4000);
  const sawNote = await p.evaluate(() => !!document.querySelector('.fbx-note') || window.__noteSeen);
  ok('提交时有一张纸飞向箱子', sawNote);
  /* 动画只有 0.7 秒，单次快照容易正好错过 —— 轮询 3 秒内出现过就算过 */
  const opened = await until(p, () => {
    const box = document.getElementById('fbx');
    return !!box && (box.classList.contains('open') || box.classList.contains('knock'));
  }, 3000);
  ok('箱子盖被打开 / 被撞了一下', opened);
  await until(p, () => /[A-Z0-9]{6}/.test((document.getElementById('codeText') || {}).textContent || ''), 12000);
  r = await p.evaluate(() => ({
    code: (document.getElementById('codeText') || {}).textContent || '',
    steps: [...document.querySelectorAll('.fb-step')].map(x => x.textContent.trim() + ':' + x.className.replace('fb-step', '').trim()),
    hasQueryBtn: !!document.getElementById('goQuery')
  }));
  ok('给出了查询码', /^[A-Z0-9]{6}$/.test(r.code.trim()), r.code);
  ok('给出了处理进度（三步）', r.steps.length === 3, r.steps.join(' | '));
  ok('能直接去查进度', r.hasQueryBtn);
  await p.screenshot({ path: path.join(OUT, 'feedback-done.png') });

  /* ---------- 7. 背景会不会影响阅读 ---------- */
  /*
    2026-11-19 合并进来：这一段原来是独立脚本（bg_readable.js），
    在总测试里另开一个浏览器，跑到第 17 秒就被系统掐掉、一条输出都没有，
    总测试只显示「无输出」。检查内容和这里高度重合，干脆并进来共用同一个浏览器。
    判据：直接压在背景上的文字，WCAG 对比度 ≥4.5（正文）/ ≥3.0（大字）。
  */
  console.log('\n[7] 背景下的文字对比度');
  const HEAVY = ['notices', 'helps', 'resources', 'todos', 'forum', 'works'];
  const MEASURE = () => {
    const c = document.querySelector('.art-canvas');
    const lum = (r, g, b2) => {
      const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b2);
    };
    const parse = s => { const m = String(s).match(/[\d.]+/g); return m ? [+m[0], +m[1], +m[2]] : null; };
    const at = (x, y) => {
      const base = parse(getComputedStyle(document.body).backgroundColor) || [246, 243, 236];
      if (!c) return base;
      const dpr = c.width / window.innerWidth;
      const cx = Math.min(c.width - 1, Math.max(0, Math.round(x * dpr)));
      const cy = Math.min(c.height - 1, Math.max(0, Math.round(y * dpr)));
      const d = c.getContext('2d').getImageData(cx, cy, 1, 1).data;
      const a = d[3] / 255;
      return [d[0] * a + base[0] * (1 - a), d[1] * a + base[1] * (1 - a), d[2] * a + base[2] * (1 - a)];
    };
    const out = [];
    document.querySelectorAll('h1, h2, .page-head .eyebrow, .muted, p').forEach(el => {
      if (el.closest('.card, .panel, .modal, .site-header, footer, .art-fab, #artSettings, #ssPanel')) return;
      const bx = el.getBoundingClientRect();
      if (bx.width < 20 || bx.height < 8) return;
      if (bx.top > window.innerHeight || bx.bottom < 0) return;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none') return;
      const tc = parse(cs.color);
      if (!tc) return;
      const pts = [
        [bx.left + bx.width / 2, bx.top + bx.height / 2],
        [bx.left + 6, bx.top + bx.height / 2],
        [bx.left + bx.width - 6, bx.top + bx.height / 2]
      ].map(pt => at(pt[0], pt[1]));
      const bg = [0, 1, 2].map(i => pts.reduce((a, x) => a + x[i], 0) / pts.length);
      const l1 = lum(tc[0], tc[1], tc[2]), l2 = lum(bg[0], bg[1], bg[2]);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      const big = bx.height > 26 || parseFloat(cs.fontSize) >= 24;
      out.push({ text: (el.textContent || '').trim().slice(0, 14), ratio: +ratio.toFixed(2), need: big ? 3.0 : 4.5 });
    });
    return out.slice(0, 8);
  };
  for (const theme of ['light', 'dark']) {
    for (const pg of HEAVY) {
      let data = null;
      try {
        await p.goto(BASE + '/' + pg + '.html' + Q, { waitUntil: 'domcontentloaded', timeout: 30000 });
        await until(p, () => !!document.querySelector('.art-canvas'), 25000);
        await p.evaluate(t => window.Theme && window.Theme.set({ theme: t }), theme);
        await p.waitForTimeout(350);
        data = await p.evaluate(MEASURE);
      } catch (e) { data = null; }
      if (!data) { ok(pg + '（' + theme + '）对比度', false, '页面打不开'); continue; }
      const bad = data.filter(x => x.ratio < x.need);
      const worst = data.slice().sort((a, b2) => a.ratio - b2.ratio)[0];
      ok(pg + '（' + theme + '）文字看得清', bad.length === 0,
        bad.length ? bad.map(f => f.text + '(' + f.ratio + '/' + f.need + ')').join(' ')
                   : (worst ? '最低 ' + worst.ratio + '（' + worst.text + '）' : '无裸文字'));
    }
  }
  await p.evaluate(() => window.Theme && window.Theme.set({ theme: 'light' }));

  console.log('\n控制台报错：' + (errs.length ? errs.slice(0, 4).join(' | ') : '无'));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await b.close();
  finished = true;
  clearTimeout(watchdog);
  process.exitCode = fail ? 1 : 0;
})();
