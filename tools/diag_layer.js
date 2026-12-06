/**
 * 诊断：canvas 到底有没有画出来、被什么挡住了（2026-11-19）
 */
const path = require('path');
const { chromium } = require('playwright-core');
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = 'https://wbapp-dfaidvewzckwutuwtacgju.apps.workbuddy.host';
const SHARE = '45RL5ROZK3';

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  await p.goto(BASE + '/?sharecode=' + SHARE, { waitUntil: 'domcontentloaded' });
  await p.waitForTimeout(2500);

  const r = await p.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    const out = {};
    const cs = el => el ? getComputedStyle(el) : null;
    const bcs = cs(document.body);
    out.body = {
      bg: bcs.backgroundColor, opacity: bcs.opacity, transform: bcs.transform,
      filter: bcs.filter, isolation: bcs.isolation, contain: bcs.contain,
      position: bcs.position, zIndex: bcs.zIndex
    };
    const hcs = cs(document.documentElement);
    out.html = { bg: hcs.backgroundColor, bgImage: hcs.backgroundImage };

    if (c) {
      const ccs = cs(c);
      out.canvas = {
        z: ccs.zIndex, pos: ccs.position, display: ccs.display, opacity: ccs.opacity,
        w: c.width, h: c.height, cssW: ccs.width, cssH: ccs.height,
        // 数一下画布上有多少非透明像素
        nonEmpty: (() => {
          try {
            const ctx = c.getContext('2d');
            const d = ctx.getImageData(0, 0, Math.min(c.width, 600), Math.min(c.height, 400)).data;
            let n = 0;
            for (let i = 3; i < d.length; i += 4) if (d[i] > 4) n++;
            return n;
          } catch (e) { return 'ERR ' + e.message; }
        })()
      };
    }

    // 谁在这个位置（画布中央偏上，避开卡片）
    const el = document.elementFromPoint(640, 120);
    out.atPoint = el ? (el.tagName + '.' + (el.className || '') + ' #' + (el.id || '')) : 'null';

    // body 的直接子元素
    out.bodyChildren = [...document.body.children].slice(0, 8).map(x => x.tagName + (x.className ? '.' + String(x.className).split(' ')[0] : ''));
    return out;
  });
  console.log(JSON.stringify(r, null, 1));

  // 对比截图：原样 / 强行把 canvas 提到最上层
  await p.screenshot({ path: 'tools/_diag_before.png' });
  await p.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    if (c) { c.style.zIndex = '1'; c.style.opacity = '1'; }
  });
  await p.waitForTimeout(600);
  await p.screenshot({ path: 'tools/_diag_after.png' });
  console.log('\n两张截图已存 tools/_diag_before.png / _diag_after.png');
  await b.close();
})();
