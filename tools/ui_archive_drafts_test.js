/**
 * 真实点击测试 · 2026-11-05 新三项
 * ============================================================================
 * 用真浏览器把「用户会点的那一下」都点一遍：
 *   上传压缩包 → 自动跳仓库页 → 点文件看代码 / 看图片 → 写一半点遮罩不闪退
 *   → 重开自动恢复 → 草稿箱继续写 / 删除 / 清空 → 清本机缓存 → 记住我的 Cookie
 *
 * 用法：node tools/ui_archive_drafts_test.js <测试姓名> <测试密码>
 *       （run_all.js 会把手机审计用的同一套账号传进来；也可设 ADMIN_PASS 环境变量）
 * 依赖：Edge + playwright-core（run_all.js 会设 NODE_PATH）
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const NAME = process.argv[2] || process.env.WB_TEST_USER || '';
const PASS = process.argv[3] || process.env.ADMIN_PASS || '';
const UPLOAD_ROOT = process.env.UPLOAD_ROOT || require('../server/upload_root');

let pass = 0, fail = 0;
const fails = [], jsErrors = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function api(method, url, cookie, body) {
  const opt = { method, headers: cookie ? { cookie } : {} };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(BASE + url, opt);
  let j = null; try { j = await r.json(); } catch (e) {}
  return { status: r.status, body: j };
}
function makeZip() {
  const z = new AdmZip();
  z.addFile('README.md', Buffer.from('# 【UI自测】代码包\n'));
  z.addFile('img/pic.png', Buffer.from(
    '89504e470d0a1a0a0000000d494844520000000100000001080600000' +
    '01f15c4890000000d4944415478da63fcffff3f0300050001ff9c9e1e' +
    '1d0000000049454e44ae426082', 'hex'));
  z.addFile('src/main.py', Buffer.from('print("hello world")\n'));
  return z.toBuffer();
}
function archiveFiles() {
  const dir = path.join(UPLOAD_ROOT, 'repo_archives');
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => fs.statSync(path.join(dir, n)).isFile()).length : 0;
}

(async () => {
  console.log('\n=== 真实点击 · 压缩包 / 草稿 / 缓存 ===\n' + BASE + '\n');
  if (!NAME || !PASS) {
    console.log('  ✗ 缺少测试账号（命令行参数或 ADMIN_PASS 环境变量）');
    console.log('\n=== 结果：0 通过 / 1 失败 ===\n');
    process.exit(1);
  }

  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => jsErrors.push(e.message));

  let repoId = 0, cookie = '';
  const beforeArchives = archiveFiles();

  try {
    /* ---------- 0. 从登录页真点一次登录 ---------- */
    console.log('[0] 登录');
    await page.goto(BASE + '/login.html', { waitUntil: 'networkidle' });
    await page.fill('#name', NAME);
    await page.fill('#password', PASS);
    await page.click('#submitBtn');
    await page.waitForTimeout(900);
    const sid = (await ctx.cookies()).find(c => c.name === 'classsite_sid');
    cookie = (await ctx.cookies()).map(c => c.name + '=' + c.value).join('; ');
    ok('登录成功并拿到登录 Cookie', !!sid, page.url());
    ok('勾了「记住我」拿到的是长期 Cookie', !!sid && sid.expires > 0,
      sid ? 'expires=' + sid.expires : 'no cookie');

    /* ---------- 1. 上传压缩包 → 自动展开 ---------- */
    console.log('\n[1] 开发区：传压缩包');
    await page.goto(BASE + '/dev.html', { waitUntil: 'networkidle' });
    await page.click('#newRepo');
    await page.waitForSelector('#r_file');
    ok('新建仓库弹窗里有压缩包上传框', await page.locator('#r_file').count() === 1);
    await page.setInputFiles('#r_file', {
      name: '【UI自测】代码包.zip', mimeType: 'application/zip', buffer: makeZip()
    });
    await page.fill('#r_name', '【UI自测】压缩包仓库');
    await page.fill('#r_desc', '自动测试，跑完就删');
    await page.click('#saveArchive');
    await page.waitForURL(/repo\.html\?id=\d+/, { timeout: 20000 });
    repoId = Number(new URL(page.url()).searchParams.get('id'));
    ok('上传后自动跳到仓库页', !!repoId, page.url());
    await page.waitForSelector('#tree .file-row', { timeout: 10000 });
    const rows = await page.locator('#tree .file-row').count();
    ok('文件树把压缩包里的文件都列出来了', rows === 3, '实际 ' + rows + ' 个');
    const info = await page.textContent('body');
    ok('页面写明「由压缩包自动展开」', /自动展开/.test(info));

    await page.locator('#tree .file-row').nth(0).click();
    await page.waitForTimeout(350);
    ok('点文本文件能直接看代码',
      /README\.md/.test(await page.textContent('#fileTitle')) &&
      /UI自测/.test((await page.textContent('#fileView pre.code')) || ''));

    await page.locator('#tree .file-row').nth(1).click();
    await page.waitForTimeout(350);
    const img = page.locator('#fileView img');
    ok('点图片文件直接显示预览',
      await img.count() === 1 && /\/raw$/.test((await img.getAttribute('src')) || ''));

    await page.locator('#tree .file-row').nth(2).click();
    await page.waitForTimeout(350);
    ok('点 src 里的代码文件能看内容',
      /hello world/.test((await page.textContent('#fileView pre.code')) || ''));

    /* ---------- 2. 弹窗防误关 + 自动草稿 ---------- */
    console.log('\n[2] 写一半点错地方不闪退');
    await page.goto(BASE + '/dev.html', { waitUntil: 'networkidle' });
    await page.click('#newRepo');
    await page.fill('#r_name', '【UI自测】写到一半');
    await page.fill('#r_desc', '这段话不能丢');
    await page.waitForTimeout(2300);          // 本机 500ms + 服务器 1800ms 都落盘

    await page.locator('.modal-mask.show').click({ position: { x: 4, y: 4 } });
    await page.waitForTimeout(250);
    ok('点弹窗外的空白处不会闪退', await page.locator('.modal-mask.show').count() === 1);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    ok('按 Esc 也不会把写了一半的内容弄丢', await page.locator('.modal-mask.show').count() === 1);
    ok('点错地方时给了「已自动存好」的提示',
      /自动存好/.test(await page.textContent('body')));

    await page.locator('.modal-mask.show .modal-close').click();
    await page.waitForTimeout(300);
    ok('点右上角 × 能正常关掉', await page.locator('.modal-mask.show').count() === 0);

    await page.click('#newRepo');
    await page.waitForSelector('.draft-bar', { timeout: 5000 });
    ok('重新打开弹窗，标题自动恢复',
      await page.inputValue('#r_name') === '【UI自测】写到一半',
      await page.inputValue('#r_name'));
    ok('重新打开弹窗，正文也自动恢复',
      await page.inputValue('#r_desc') === '这段话不能丢',
      await page.inputValue('#r_desc'));
    const draftsRemote = await api('GET', '/api/drafts', cookie);
    ok('草稿同时也存进了自己的账号',
      (draftsRemote.body.items || []).some(x => JSON.stringify(x.data).includes('这段话不能丢')));

    await page.click('[data-draft-reset]');
    await page.waitForTimeout(200);
    ok('点「清空重来」把内容清掉',
      await page.inputValue('#r_name') === '' && await page.inputValue('#r_desc') === '');
    ok('点「清空重来」后恢复提示条消失', await page.locator('.draft-bar').count() === 0);
    await page.locator('.modal-mask.show .modal-close').click();
    await page.waitForTimeout(300);

    /* ---------- 3. 草稿箱：继续写 / 删除 / 清空 ---------- */
    console.log('\n[3] 我的草稿箱');
    await page.click('#newRepo');
    await page.fill('#r_name', '【UI自测】给草稿箱的一条');
    await page.fill('#r_desc', '从草稿箱继续写');
    await page.waitForTimeout(2300);
    await page.locator('.modal-mask.show .modal-close').click();
    await page.waitForTimeout(300);

    await page.click('#navUser');
    await page.waitForSelector('a[href="drafts.html"]');
    await page.click('a[href="drafts.html"]');
    await page.waitForURL(/drafts\.html/, { timeout: 10000 });
    await page.waitForSelector('.draft-card', { timeout: 10000 });
    ok('账号菜单里能进「我的草稿箱」', await page.locator('.draft-card').count() >= 1);
    ok('草稿箱显示已和账号同步', /已和账号同步/.test(await page.textContent('#listWrap')));

    await page.locator('[data-act="go"]').first().click();
    await page.waitForURL(/dev\.html\?draft=/, { timeout: 10000 });
    await page.waitForSelector('.draft-bar', { timeout: 10000 });
    ok('点「继续写」自动打开原来的弹窗', await page.locator('.modal-mask.show').count() === 1);
    ok('点「继续写」内容接着在',
      /继续写/.test(await page.inputValue('#r_desc')),
      await page.inputValue('#r_desc'));
    await page.locator('.modal-mask.show .modal-close').click();
    await page.waitForTimeout(250);

    await page.goto(BASE + '/drafts.html', { waitUntil: 'networkidle' });
    await page.waitForSelector('.draft-card', { timeout: 10000 });
    const nBefore = await page.locator('.draft-card').count();
    await page.locator('[data-act="del"]').first().click();
    await page.waitForSelector('#__ok');
    await page.click('#__ok');
    await page.waitForTimeout(500);
    const nAfter = await page.locator('.draft-card').count();
    ok('点「删除」并确认后少一条草稿', nAfter < nBefore, nBefore + ' → ' + nAfter);

    await page.click('#clearAll');
    await page.waitForSelector('#__ok');
    await page.click('#__ok');
    await page.waitForTimeout(600);
    ok('点「清空全部草稿」后变成空态',
      /草稿箱是空的/.test(await page.textContent('#listWrap')));

    /* ---------- 4. 本机缓存 ---------- */
    console.log('\n[4] 本机缓存 / 离线兜底');
    await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
    await page.click('#navUser');
    await page.click('#__pref');
    await page.waitForSelector('#cacheStat');
    ok('个性化面板能看见本机缓存统计',
      /已在这台电脑存 \d+ 份/.test(await page.textContent('#cacheStat')),
      await page.textContent('#cacheStat'));
    await page.click('#__cacheClear');
    await page.waitForTimeout(300);
    ok('点「清除本机缓存」后统计归零',
      /存 0 份/.test(await page.textContent('#cacheStat')),
      await page.textContent('#cacheStat'));
    await page.locator('.modal-mask.show [data-close]').first().click();

    /* ---------- 5. 不勾「记住我」 ---------- */
    console.log('\n[5] Cookie 记住我');
    const c2 = await browser.newContext();
    const p2 = await c2.newPage();
    await p2.goto(BASE + '/login.html', { waitUntil: 'networkidle' });
    await p2.fill('#name', NAME);
    await p2.fill('#password', PASS);
    await p2.uncheck('#remember');
    await p2.click('#submitBtn');
    await p2.waitForTimeout(800);
    const sid2 = (await c2.cookies()).find(c => c.name === 'classsite_sid');
    ok('不勾「记住我」是关浏览器就失效的 Cookie', !!sid2 && sid2.expires === -1,
      sid2 ? 'expires=' + sid2.expires : 'no cookie');
    await c2.close();

    /* ---------- 6. 清理 ---------- */
    console.log('\n[6] 清理测试数据');
    if (repoId) {
      const d = await api('DELETE', '/api/repos/' + repoId, cookie);
      ok('测试仓库已删除', d.status === 200);
    }
    const clr = await api('DELETE', '/api/drafts', cookie);
    ok('测试草稿已清空', clr.status === 200);
    const afterArchives = archiveFiles();
    ok('上传目录没有留下测试压缩包', afterArchives === beforeArchives,
      '前 ' + beforeArchives + ' / 后 ' + afterArchives);
    ok('全程没有 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '));
  } catch (e) {
    ok('测试流程跑完（未中途抛异常）', false, (e && e.message || String(e)).slice(0, 200));
  } finally {
    try { await browser.close(); } catch (e) {}
    // 兜底清理：万一中途抛异常，也不把测试仓库 / 草稿留在库里
    if (cookie) {
      try { if (repoId) await api('DELETE', '/api/repos/' + repoId, cookie); } catch (e) {}
      try { await api('DELETE', '/api/drafts', cookie); } catch (e) {}
    }
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('\n测试异常：' + (e && e.stack || e));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
