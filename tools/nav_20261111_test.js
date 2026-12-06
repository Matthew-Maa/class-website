/**
 * 导航改版验收（2026-11-11）
 * 对着用户说的三个具体毛病逐条验：
 *   1. 点导航以后跳回页面开头 → 现在应记住滚动位置
 *   2. 有的页面缩成窄窄一条 → 链接大全等应为宽版铺开
 *   3. 导航要能自己添加、隐藏，更清晰 → 分组 + 自定义面板
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ROOT = path.join(__dirname, '..');
let BASE = process.env.BASE || '';
const PW = process.env.TEST_ADMIN_PASS || 'devtest';

/**
 * 没有 BASE 就自己起一个隔离实例（真库只读副本）。
 * 2026-11-11：挂进 npm test 后，共享实例上前面十几组会攒下登录失败计数，
 * 轮到这组时连正确口令都登不上（HTTP 400）。自己起一个就彻底隔开。
 */
let child = null, sandbox = null;
async function startOwnIfNeeded() {
  if (BASE) return;
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  sandbox = path.join(ROOT, '_nav_sandbox');
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, 'uploads'), { recursive: true });
  const testDb = path.join(sandbox, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();
  const db = new Database(testDb);
  const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get('示例站长');
  if (u) db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE name = ?')
    .run(crypto.scryptSync(PW, u.password_salt, 64).toString('hex'), u.password_salt, '示例站长');
  db.close();
  const PORT = process.env.NAV_PORT || '8126';
  BASE = 'http://127.0.0.1:' + PORT;
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH: testDb,
           UPLOAD_ROOT: path.join(sandbox, 'uploads'), NO_BROWSER: '1' },
    stdio: 'ignore', windowsHide: true
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/login.html'); if (r.ok) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('隔离实例没起来');
}
function cleanupAll() {
  if (child) { try { child.kill(); } catch (e) {} }
  if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} }
}

let pass = 0, fail = 0;
const fails = [];
const ok = (n, c, e = '') => {
  if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); }
  else { fail++; fails.push(n + (e ? ' — ' + e : '')); console.log('  ✗ ' + n + (e ? '  ' + e : '')); }
};

(async () => {
  try { await startOwnIfNeeded(); }
  catch (e) { console.log('隔离实例启动失败：' + e.message); cleanupAll(); process.exit(1); }
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 800 }, locale: 'zh-CN' });
  const r = await ctx.request.post(BASE + '/api/auth/login', { data: { name: '示例站长', password: PW } });
  ok('站长登录', r.status() === 200, 'HTTP ' + r.status());

  /* ---------- 1. 导航不再跳回页首 ---------- */
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await p.waitForTimeout(800);

  await p.evaluate(() => window.scrollTo(0, 900));
  await p.waitForTimeout(400);
  const beforeY = await p.evaluate(() => window.scrollY);
  ok('先把页面滚到中间', beforeY > 500, 'scrollY=' + beforeY);

  // 点导航里靠后的项，然后回到首页，看滚动位置
  const navCount = await p.locator('#navLinks a.nav-link').count();
  ok('导航项渲染出来了', navCount >= 15, navCount + ' 项');
  await p.locator('#navLinks a.nav-link').nth(navCount - 3).click();
  await p.waitForTimeout(1200);
  const navScroll = await p.evaluate(() => {
    const el = document.querySelector('#navLinks');
    if (!el) return { left: -1, fits: false };
    return { left: el.scrollLeft, fits: el.scrollWidth <= el.clientWidth + 1 };
  });
  // 2026-11-12：导航收紧后 18 项在 1280 屏能全部放下，已经没有“横向位置”可记；
  // 能全部放下时这条自然成立，只有放不下时才必须大于 0。
  ok('导航横向位置被记住了（或导航已能全部放下）', navScroll.left > 0 || navScroll.fits,
    'scrollLeft=' + navScroll.left + ' fits=' + navScroll.fits);

  // 纵向：滚到中间后点「首页」（指向当前页），整页重载回来应还停在原处。
  // 换到别的页面按设计从顶部开始，所以只验「回到同一页」这一条。
  // 先清掉存的位置，避免上面那次点击留下的记录把这测成假通过。
  await p.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await p.evaluate(() => sessionStorage.clear());
  await p.waitForTimeout(500);
  await p.evaluate(() => window.scrollTo(0, 900));
  await p.waitForTimeout(300);
  const selfLink = p.locator('#navLinks a.nav-link[href="index.html"]').first();
  ok('导航里有指回首页的项', await selfLink.count() === 1);
  await selfLink.click();
  await p.waitForTimeout(1800);
  const backY = await p.evaluate(() => window.scrollY);
  ok('回到同一页时滚动位置没被清零', backY > 500, 'scrollY=' + backY);

  /* ---------- 2. 宽度：宽版页面真的铺开 ---------- */
  await p.goto(BASE + '/links.html', { waitUntil: 'networkidle' });
  await p.waitForTimeout(600);
  const linksW = await p.evaluate(() => {
    const c = document.querySelector('.container');
    const cs = getComputedStyle(c);
    return { maxW: cs.maxWidth, width: Math.round(c.getBoundingClientRect().width),
             cols: (() => {
               const g = document.querySelector('.link-grid');
               return g ? getComputedStyle(g).gridTemplateColumns.split(' ').length : 0;
             })() };
  });
  ok('链接页用宽版容器', parseFloat(linksW.maxW) > 1200, 'maxWidth=' + linksW.maxW);
  ok('链接按多列铺开（不是窄窄一条）', linksW.cols >= 3, linksW.cols + ' 列');

  await p.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  await p.waitForTimeout(400);
  const idxW = await p.evaluate(() => getComputedStyle(document.querySelector('.container')).maxWidth);
  ok('阅读型页面仍保持 1200 上限（不会一行太长）', parseFloat(idxW) === 1200, 'maxWidth=' + idxW);

  /* ---------- 3. 导航分组 + 自定义 ---------- */
  /* 2026-11-20：原来借用 campus.html（已下线），顺手改成 league.html 却撞上问题 ——
     团建页会弹「有 2 条学习内容还没看」的提醒，遮罩盖住整个页面，
     点导航按钮直接超时 30 秒。那个提醒是正常功能，不能为了测试删掉；
     所以这里换到不弹窗的通知页，并且不管在哪一页都先把已打开的弹窗关掉。 */
  await p.goto(BASE + '/notices.html', { waitUntil: 'networkidle' });
  await p.waitForTimeout(600);
  await p.evaluate(() => {
    document.querySelectorAll('.modal-mask.show').forEach(m => m.classList.remove('show'));
  });
  await p.waitForTimeout(200);
  const seps = await p.locator('#navLinks .nav-sep').count();
  ok('导航有分组分隔线', seps >= 3, seps + ' 条');
  const hasIcons = await p.locator('#navLinks .nav-ico').count();
  ok('导航项是纯文字（不再用 emoji 图标）', hasIcons === 0, hasIcons + ' 个图标');

  await p.click('#navCustomBtn');
  await p.waitForTimeout(500);
  ok('自定义导航面板能打开', await p.locator('#navCfgList').count() === 1);
  const rowsBefore = await p.locator('#navCfgList > div').count();
  ok('面板里列出了全部导航项', rowsBefore >= 15, rowsBefore + ' 项');
  const upBtns = await p.locator('[data-up]').count();
  ok('每项都有上移按钮', upBtns === rowsBefore, upBtns + '/' + rowsBefore);

  // 隐藏一个非首页项，保存，看导航真的少一项
  const hiddenKey = await p.evaluate(() => {
    const boxes = [...document.querySelectorAll('#navCfgList input[data-on]')];
    const target = boxes.find(x => !x.disabled && x.checked);
    if (!target) return null;
    const idx = +target.dataset.on;
    const label = target.closest('div').querySelector('.cfg-label')?.textContent || '';
    target.click();
    return { idx, label };
  });
  ok('能勾掉某一项（首页不可勾掉）', !!hiddenKey, hiddenKey ? hiddenKey.label : '没找到可勾的项');

  await p.click('#saveNav');
  await p.waitForTimeout(1500);
  const navAfter = await p.locator('#navLinks a.nav-link').count();
  ok('保存后导航项确实少了一个', navAfter === navCount - 1, navCount + ' → ' + navAfter);

  // 恢复默认，别把用户导航改坏
  await p.click('#navCustomBtn');
  await p.waitForTimeout(400);
  await p.click('#resetNav');
  await p.waitForTimeout(300);
  await p.click('#saveNav');
  await p.waitForTimeout(1500);
  const navRestored = await p.locator('#navLinks a.nav-link').count();
  ok('「恢复默认」能把导航还原', navRestored === navCount, navRestored + '/' + navCount);

  ok('全程没有脚本报错', errs.length === 0, errs.join(' | '));

  await b.close();
  cleanupAll();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) fails.forEach(f => console.log('  · ' + f));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验收脚本异常：', e); process.exit(1); });
