/**
 * 诊断：设置抽屉能不能打开、里面的「美术版/功能版」按钮点得到吗（2026-11-19）
 */
const { chromium } = require('playwright-core');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  await p.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2000);

  const state1 = await p.evaluate(() => {
    const fab = document.querySelector('.art-fab');
    const box = document.querySelector('#artSettings');
    const fb = fab ? fab.getBoundingClientRect() : null;
    const cs = fab ? getComputedStyle(fab) : null;
    // 悬浮按钮那个点上，最上层元素是谁
    let atPoint = null;
    if (fb) {
      const el = document.elementFromPoint(fb.left + fb.width / 2, fb.top + fb.height / 2);
      atPoint = el ? el.tagName + '.' + String(el.className).split(' ')[0] + '#' + (el.id || '') : 'null';
    }
    return {
      hasFab: !!fab, hasBox: !!box,
      fabBox: fb ? { x: Math.round(fb.x), y: Math.round(fb.y), w: Math.round(fb.width), h: Math.round(fb.height) } : null,
      fabZ: cs ? cs.zIndex : '', fabOpacity: cs ? cs.opacity : '',
      fabDisplay: cs ? cs.display : '',
      atPoint,
      boxOpen: box ? box.classList.contains('open') : null,
      boxTransform: box ? getComputedStyle(box).transform : '',
      segCount: box ? box.querySelectorAll('[data-seg]').length : 0,
      segLabels: box ? [...box.querySelectorAll('[data-seg]')].map(s => s.dataset.seg + ':' + s.querySelectorAll('button').length) : []
    };
  });
  console.log('初始状态：', JSON.stringify(state1, null, 1));

  // 点一下浮动按钮
  await p.evaluate(() => { const f = document.querySelector('.art-fab'); if (f) f.click(); });
  await p.waitForTimeout(700);

  const state2 = await p.evaluate(() => {
    const box = document.querySelector('#artSettings');
    if (!box) return { has: false };
    const btns = [...box.querySelectorAll('[data-seg="mode"] button')];
    return {
      has: true,
      open: box.classList.contains('open'),
      transform: getComputedStyle(box).transform,
      right: getComputedStyle(box).right,
      boxRect: (() => { const r = box.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
      modeBtns: btns.map(x => ({
        text: x.textContent.trim(),
        visible: x.getBoundingClientRect().width > 0,
        rect: (() => { const r = x.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })(),
        on: x.classList.contains('on')
      })),
      allSegs: [...box.querySelectorAll('[data-seg]')].map(s => s.dataset.seg)
    };
  });
  console.log('\n点击浮动按钮后：', JSON.stringify(state2, null, 1));

  await p.screenshot({ path: 'tools/_diag_settings.png' });

  // 直接点「功能版」看有没有反应
  const clicked = await p.evaluate(() => {
    const b = document.querySelector('#artSettings [data-seg="mode"] button[data-v="func"]');
    if (!b) return 'no button';
    b.click();
    return document.documentElement.getAttribute('data-ui-mode');
  });
  await p.waitForTimeout(500);
  const after = await p.evaluate(() => ({
    mode: document.documentElement.getAttribute('data-ui-mode'),
    canvasDisplay: (() => { const c = document.querySelector('.art-canvas'); return c ? getComputedStyle(c).display : ''; })(),
    staffDisplay: (() => { const s = document.querySelector('.staff-float'); return s ? getComputedStyle(s).display : ''; })()
  }));
  console.log('\n点「功能版」后：', clicked, JSON.stringify(after));
  console.log('\n报错：' + (errs.length ? errs.join(' | ') : '无'));

  await b.close();
})();
