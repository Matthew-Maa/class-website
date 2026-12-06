/** 手机端溢出定位：找出到底是哪个元素把页面撑宽了 */
const { chromium } = require('playwright-core');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8114';

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 375, height: 812 }, locale: 'zh-CN', isMobile: true, hasTouch: true });
  await ctx.request.post(BASE + '/api/auth/login', { data: { name: '示例站长', password: 'devtest' } });
  for (const page of ['index', 'notices', 'gallery']) {
    const p = await ctx.newPage();
    await p.goto(BASE + '/' + page + '.html', { waitUntil: 'networkidle' });
    await p.waitForTimeout(600);
    const r = await p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const out = { vw, docW: document.documentElement.scrollWidth, culprits: [] };
      document.querySelectorAll('*').forEach(el => {
        const b = el.getBoundingClientRect();
        if (b.width === 0) return;
        if (b.right > vw + 1 || b.left < -1) {
          out.culprits.push({
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            cls: String(el.className || '').slice(0, 40),
            right: Math.round(b.right),
            width: Math.round(b.width),
            text: (el.textContent || '').trim().slice(0, 24)
          });
        }
      });
      // 只留最外层（父元素已经越界的就不重复报子元素）
      out.culprits = out.culprits.slice(0, 12);
      return out;
    });
    console.log('\n=== ' + page + ' === viewport=' + r.vw + ' docW=' + r.docW);
    r.culprits.forEach(c => console.log(`  ${c.tag}${c.id ? '#' + c.id : ''}.${c.cls} right=${c.right} w=${c.width} "${c.text}"`));
    await p.close();
  }
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });
