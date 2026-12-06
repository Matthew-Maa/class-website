/**
 * 移动端可用性审计（375×812）
 * 用法：node tools/mobile_audit.js [输出json路径] [登录名] [密码]
 * 产出：每页的横向溢出、点击目标过小、字号过小等量化问题清单
 */
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const OUT = process.argv[2] || '';
const USER = process.argv[3] || '';
const PASS = process.argv[4] || '';
const W = 375, H = 812;

const PAGES = ['index', 'gallery', 'forum', 'teambuilding', 'league', 'fun', 'notices', 'notice', 'todos', 'works',
  'work', 'resources', 'dev', 'feedback', 'members', 'profile', 'login', 'admin', 'post', 'repo', 'drafts',
  'identity'];

const AUDIT = () => {
  const vw = window.innerWidth;
  const vis = el => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0';
  };
  const path = el => {
    let p = el.tagName.toLowerCase();
    if (el.id) p += '#' + el.id;
    else if (typeof el.className === 'string' && el.className.trim())
      p += '.' + el.className.trim().split(/\s+/).slice(0, 3).join('.');
    return p.slice(0, 80);
  };

  // 1) 横向溢出
  const docW = document.documentElement.scrollWidth;
  const offenders = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.right > vw + 1) offenders.push({ el: path(el), right: Math.round(r.right) });
  }

  // 2) 点击目标过小（< 40px 高或 < 40px 宽）
  const small = [];
  for (const el of document.querySelectorAll('a, button, [onclick], input[type=checkbox], select, .tab, .seg-item')) {
    if (!vis(el)) continue;
    let r = el.getBoundingClientRect();
    // 复选框本体很小，但真实触控区是包裹它的 <label>：以 label 为准
    if (el.matches('input[type=checkbox]')) {
      const lab = el.closest('label');
      if (lab) {
        const lr = lab.getBoundingClientRect();
        if (lr.height >= 40) continue;
        r = lr;
      }
    }
    const txt = (el.textContent || el.value || '').trim().slice(0, 18);
    if (r.height < 40 || r.width < 40) {
      small.push({ el: path(el), w: Math.round(r.width), h: Math.round(r.height), text: txt });
    }
  }

  // 3) 字号过小（< 12px）
  const tiny = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el) || !el.textContent || !el.textContent.trim()) continue;
    if (el.children.length) continue;   // 只看叶子节点
    const fs = parseFloat(getComputedStyle(el).fontSize);
    if (fs && fs < 12) tiny.push({ el: path(el), fs: fs, text: el.textContent.trim().slice(0, 18) });
  }

  // 4) 固定宽度超出视口（排除跑马灯轨道：它本就超宽，父级 .marquee 有 overflow:hidden）
  const wide = [];
  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue;
    if (el.closest('.marquee')) continue;
    const s = getComputedStyle(el);
    const wpx = parseFloat(s.width);
    if (!isNaN(wpx) && wpx > vw + 1) wide.push({ el: path(el), w: Math.round(wpx) });
  }

  return { docW, vw, offenders: offenders.slice(0, 10), small: small.slice(0, 15), tiny: tiny.slice(0, 15), wide: wide.slice(0, 10) };
};

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, locale: 'zh-CN' });
  if (USER) await ctx.request.post(BASE + '/api/auth/login', { data: { name: USER, password: PASS } });
  const page = await ctx.newPage();
  const report = {};

  for (const name of PAGES) {
    try {
      await page.goto(BASE + '/' + name + '.html', { waitUntil: 'networkidle', timeout: 20000 });
      await page.waitForTimeout(600);
      const r = await page.evaluate(AUDIT);
      report[name] = r;
      const flags = [];
      if (r.docW > r.vw + 1) flags.push(`横向溢出 ${r.docW}>${r.vw}`);
      if (r.small.length) flags.push(`小点击目标 ${r.small.length}（${r.small[0].el} ${r.small[0].w}x${r.small[0].h}「${r.small[0].text}」）`);
      if (r.tiny.length) flags.push(`小字号 ${r.tiny.length}（${r.tiny[0].el} ${r.tiny[0].fs}px「${r.tiny[0].text}」）`);
      if (r.wide.length) flags.push(`超宽元素 ${r.wide.length}`);
      console.log(`  ${name.padEnd(10)} ${flags.length ? '⚠ ' + flags.join(' / ') : '✓ 无问题'}`);
    } catch (e) { console.log(`  ${name.padEnd(10)} ✗ ${e.message}`); }
  }

  if (OUT) { fs.writeFileSync(OUT, JSON.stringify(report, null, 2), 'utf8'); console.log('\n明细已写入 ' + OUT); }
  await browser.close();
})();
