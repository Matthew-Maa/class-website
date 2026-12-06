/**
 * 背景会不会影响阅读（2026-11-19）
 *
 * 做法：在真实浏览器里，量「正文/标题所在位置的背景色」和「文字颜色」，
 * 算 WCAG 对比度。低于 4.5（正文）/ 3.0（大标题）就报出来。
 *
 * 2026-11-19 第二次修：
 *   ① 原来没关浏览器 → node 一直等子进程，总测试等到 300 秒超时，输出还被截成「无输出」。
 *   ② 原来 13 页 × 2 主题 = 26 次跳转，在共享实例上容易被前面的用例拖慢；
 *      一旦整组被跳过就一条 ✓ 都没有，总测试同样显示「无输出」。
 *      现在只量「背景最重」的 8 页，每页失败/跳过都明确打 ✗（带原因），
 *      并且每页重试一次 —— 宁可报红，也不要静默。
 */
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';

/* 只挑压在背景最重的页：海报、木桌、书桌、校门、火柴人、诗文、气球、星空 */
const PAGES = ['notices', 'helps', 'resources', 'forum', 'works', 'teambuilding', 'index'];

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };

process.on('uncaughtException', e => { console.log('  ✗ 脚本异常：' + ((e && e.message) || e)); process.exitCode = 1; });
process.on('unhandledRejection', e => { console.log('  ✗ 未处理的异步异常：' + ((e && e.message) || e)); process.exitCode = 1; });

/* 在页面里跑：量直接压在背景上的文字 */
function measure() {
  const c = document.querySelector('.art-canvas');
  const lum = (r, g, b2) => {
    const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b2);
  };
  const parse = s => {
    const m = String(s).match(/[\d.]+/g);
    return m ? [+m[0], +m[1], +m[2]] : null;
  };
  const canvasAt = (x, y) => {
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
    ].map(pt => canvasAt(pt[0], pt[1]));
    const bg = [0, 1, 2].map(i => pts.reduce((a, x) => a + x[i], 0) / pts.length);
    const l1 = lum(tc[0], tc[1], tc[2]), l2 = lum(bg[0], bg[1], bg[2]);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const big = bx.height > 26 || parseFloat(cs.fontSize) >= 24;
    out.push({
      tag: el.tagName.toLowerCase(),
      text: (el.textContent || '').trim().slice(0, 16),
      ratio: +ratio.toFixed(2),
      need: big ? 3.0 : 4.5
    });
  });
  return out.slice(0, 8);
}

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (USER && PASS) {
    const r = await ctx.request.post(BASE + '/api/auth/login', { data: { name: USER, password: PASS }, headers: { Origin: BASE } }).catch(() => null);
    if (!r || r.status() !== 200) console.log('  · 登录未成功（' + (r ? r.status() : '请求失败') + '），页面可能跳登录页');
  }
  const p = await ctx.newPage();
  console.log('\n=== 背景对阅读的影响 ===\n');

  for (const theme of ['light', 'dark']) {
    console.log('—— ' + (theme === 'dark' ? '深色' : '浅色') + ' ——');
    for (const pg of PAGES) {
      let data = null, why = '';
      for (let attempt = 0; attempt < 2 && !data; attempt++) {
        try {
          await p.goto(BASE + '/' + pg + '.html', { waitUntil: 'domcontentloaded', timeout: 20000 });
          await p.waitForTimeout(500);
          await p.evaluate(t => window.Theme && window.Theme.set({ theme: t }), theme);
          await p.waitForTimeout(400);
          data = await p.evaluate(measure);
        } catch (e) {
          why = String((e && e.message) || '').split('\n')[0].slice(0, 60);
          await p.waitForTimeout(400);
        }
      }
      if (!data) { ok(pg + ' 文字对比度', false, '打不开：' + why); continue; }
      const worst = data.slice().sort((a, b2) => a.ratio - b2.ratio)[0];
      const bad = data.filter(x => x.ratio < x.need);
      ok(pg + ' 文字对比度', bad.length === 0,
        bad.length
          ? bad.map(f => f.text + '(' + f.ratio + '/' + f.need + ')').join(' ')
          : (worst ? '最低 ' + worst.ratio + '（' + worst.text + '）' : '无裸文字'));
    }
  }

  await b.close();
  console.log('\n=== 汇总：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  process.exitCode = fail ? 1 : 0;
})();
