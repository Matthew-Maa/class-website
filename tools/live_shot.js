/**
 * 线上实拍：确认艺术层到底有没有生效（2026-11-19）
 * 用法：node tools/live_shot.js <输出目录> <宽> <高> [页面]
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.LIVE_BASE || 'https://wbapp-dfaidvewzckwutuwtacgju.apps.workbuddy.host';
const SHARE = process.env.LIVE_SHARE || '45RL5ROZK3';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || '';

const OUT = process.argv[2] || 'shots_live';
const W = +(process.argv[3] || 1440);
const H = +(process.argv[4] || 900);
const PAGES = (process.argv[5] || 'index').split(',');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('PAGEERROR: ' + e.message));
  page.on('requestfailed', r => logs.push('REQFAIL: ' + r.url() + ' ' + (r.failure() || {}).errorText));

  if (USER && PASS) {
    await page.goto(BASE + '/login.html?sharecode=' + SHARE, { waitUntil: 'domcontentloaded' });
    await page.fill('#name', USER).catch(() => {});
    await page.fill('#password', PASS).catch(() => {});
    await Promise.all([
      page.waitForNavigation({ timeout: 15000 }).catch(() => {}),
      page.click('button[type=submit]').catch(() => {})
    ]);
    console.log('登录后地址：' + page.url());
  }

  for (const p of PAGES) {
    const url = BASE + '/' + (p === 'index' ? '' : p + '.html') + '?sharecode=' + SHARE;
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1600);

    const info = await page.evaluate(() => {
      const root = document.documentElement;
      const cs = el => el ? getComputedStyle(el) : null;
      const canvas = document.querySelector('.art-canvas');
      const staff = document.querySelector('.staff');
      const fab = document.querySelector('.art-fab');
      const settings = document.querySelector('#artSettings');
      const report = {
        theme: root.getAttribute('data-theme'),
        uiMode: root.getAttribute('data-ui-mode'),
        page: root.getAttribute('data-page'),
        hasCss: !!document.querySelector('link[data-art-layer]'),
        cssHref: (document.querySelector('link[data-art-layer]') || {}).href || '',
        hasCanvas: !!canvas,
        canvasBox: canvas ? canvas.getBoundingClientRect().toJSON() : null,
        canvasDisplay: canvas ? cs(canvas).display : '',
        canvasOpacity: canvas ? cs(canvas).opacity : '',
        canvasZ: canvas ? cs(canvas).zIndex : '',
        hasFab: !!fab,
        fabBox: fab ? fab.getBoundingClientRect().toJSON() : null,
        hasSettings: !!settings,
        hasStaff: !!staff,
        staffHtml: staff ? staff.outerHTML.slice(0, 400) : '',
        staffBox: staff ? staff.getBoundingClientRect().toJSON() : null,
        staffParent: staff ? (staff.parentElement.className || staff.parentElement.tagName) : '',
        noteBoxes: [...document.querySelectorAll('.__artnotes')].length,
        smalls: [...document.querySelectorAll('.dir-link small')].length,
        smallSample: [...document.querySelectorAll('.dir-link small')].slice(0, 3).map(x => x.textContent),
        bodyBg: cs(document.body).backgroundColor,
        heroBg: (() => { const h = document.querySelector('.hero'); return h ? cs(h).backgroundColor : ''; })(),
        dailyText: (document.querySelector('#heroDaily') || {}).textContent || ''
      };
      return report;
    });
    console.log('\n=== ' + p + ' ===');
    console.log(JSON.stringify(info, null, 1));

    await page.screenshot({ path: path.join(OUT, p + '.png'), fullPage: false });
    await page.screenshot({ path: path.join(OUT, p + '-full.png'), fullPage: true });
  }

  console.log('\n=== 控制台 ===');
  logs.slice(0, 40).forEach(l => console.log('  ' + l));
  if (!logs.length) console.log('  (无报错)');

  await browser.close();
})();
