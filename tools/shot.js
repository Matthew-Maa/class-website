/**
 * 截图工具（Playwright-core + 本机 Edge）
 * 用法：
 *   node tools/shot.js <输出目录> <宽> <高> [页面列表,逗号分隔] [登录名] [密码]
 * 例：
 *   node tools/shot.js shots 375 812 index,gallery
 *   node tools/shot.js shots 1280 900 "" 示例同学46 AAA00000047
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';

const OUT = process.argv[2] || 'shots';
const W = +(process.argv[3] || 1280);
const H = +(process.argv[4] || 900);
const LIST = (process.argv[5] || 'index,gallery,forum,teambuilding,league,fun,notices,todos,works,resources,dev,feedback,members,profile,drafts').split(',');
const USER = process.argv[6] || '';
const PASS = process.argv[7] || '';

const DEFAULT_PAGES = [
  'index', 'gallery', 'forum', 'teambuilding', 'league', 'fun', 'notices', 'notice', 'todos', 'works',
  'work', 'resources', 'exam', 'dev', 'feedback', 'members', 'profile', 'login', 'admin', 'post', 'repo', 'drafts'
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({
    viewport: { width: W, height: H }, locale: 'zh-CN', deviceScaleFactor: 1
  });

  if (USER) {
    const r = await ctx.request.post(BASE + '/api/auth/login', { data: { name: USER, password: PASS } });
    console.log('登录 ' + USER + ' → HTTP ' + r.status());
  }

  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(page.url() + ' :: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push(page.url() + ' :: console: ' + m.text()); });

  const list = LIST[0] === '' ? DEFAULT_PAGES : LIST;
  for (const name of list) {
    const url = BASE + '/' + name + '.html';
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForTimeout(700);
      const file = path.join(OUT, `${name}-${W}x${H}.png`);
      await page.screenshot({ path: file, fullPage: true });
      // 顺带检测横向溢出
      const over = await page.evaluate(() => ({
        docW: document.documentElement.scrollWidth,
        winW: window.innerWidth,
        offenders: Array.from(document.querySelectorAll('body *'))
          .filter(el => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(0, 6)
          .map(el => (el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : '')).slice(0, 70))
      }));
      const flag = over.docW > over.winW + 1 ? `  ⚠ 横向溢出 ${over.docW}>${over.winW} :: ${over.offenders.join(' | ')}` : '';
      console.log(`  📸 ${name}${flag}`);
    } catch (e) {
      console.log(`  ✗ ${name} 失败：${e.message}`);
    }
  }

  if (errs.length) {
    console.log('\n⚠ 页面 JS 报错 ' + errs.length + ' 条：');
    [...new Set(errs)].slice(0, 20).forEach(e => console.log('  · ' + e));
  } else {
    console.log('\n✓ 无页面 JS 报错');
  }
  await browser.close();
})();
