/**
 * 新功能「真实点击」回归：用户会做的动作，先替他做一遍
 *
 *   1. 管理员打开「代办 · 报名」→ 新建代办 → 填链接 → 真的选一张二维码图片上传
 *      → 勾「允许同学忽略」→ 发布 → 列表里能看到链接按钮和二维码
 *   2. 点二维码看大图
 *   3. 右下角倒计时提醒按钮出现 → 点开能看到这条和实时倒计时
 *   4. 账号 → 个性化外观 → 开「点击特效」→ 页面上真的出现水波纹 / 小图标
 *   5. 站点设置里有全站特效开关
 *   6. 换普通同学登录 → 点「忽略」→ 列表标记已忽略、提醒里不再有这条
 *
 * 用法：node tools/ui_features_test.js（需 Edge + playwright-core，服务在 8101）
 * 所有测试代办 / 上传图片 / 个人设置都在 finally 里还原，绝不留在真实库里。
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const ROOT = path.join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db');
const UPLOAD_ROOT = require('../server/upload_root');
const TITLE = '【UI自测】活动链接与二维码';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function dueIn(minutes) {
  const d = new Date(Date.now() + minutes * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

(async () => {
  console.log('\n=== 新功能真实点击回归 ===\n');
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'zh-CN' });
  await adminCtx.request.post(BASE + '/api/auth/login', {
    data: { name: '示例站长', password: (process.env.TEST_ADMIN_PASS || 'devtest') }
  });
  const page = await adminCtx.newPage();
  page.setDefaultTimeout(15000);

  let todoId = null, qrUrl = '', fxBefore = '';
  let memberCtx = null;

  try {
    const me = await (await adminCtx.request.get(BASE + '/api/auth/me')).json();
    fxBefore = (me.user && me.user.click_effects) || '';

    /* ---------- 1. 发布一条带链接和二维码的代办 ---------- */
    console.log('[1] 发布代办：填链接、选二维码、勾允许忽略');
    await page.goto(BASE + '/todos.html?tab=todo', { waitUntil: 'networkidle' });
    await sleep(700);
    await page.locator('#newTodo').click();
    await sleep(250);
    ok('新建弹窗打开', await page.locator('#t_title').isVisible());
    await page.locator('#t_title').fill(TITLE);
    await page.locator('#t_due').fill(dueIn(90));
    await page.locator('#t_link').fill('https://example.com/ui-test');
    await page.locator('#t_linktitle').fill('去报名');
    await page.locator('#t_qrfile').setInputFiles({
      name: 'qr-ui-test.png', mimeType: 'image/png', buffer: PNG
    });
    await page.waitForFunction(() => {
      const i = document.querySelector('#t_qrimg');
      return i && i.style.display !== 'none' && i.src.indexOf('/uploads/todo_qr/') >= 0;
    }, { timeout: 8000 });
    ok('二维码上传后立刻出现预览', await page.locator('#t_qrimg').isVisible());
    qrUrl = await page.locator('#t_qrimg').getAttribute('src');
    ok('预览地址落在二维码专用目录', /^\/uploads\/todo_qr\//.test(qrUrl || ''), qrUrl);
    await page.locator('#t_allowignore').check();
    ok('「允许同学忽略」勾得上', await page.locator('#t_allowignore').isChecked());
    await page.locator('#save').click();
    await page.waitForFunction(() => !document.querySelector('#t_title'), { timeout: 8000 });
    ok('发布后弹窗关闭', (await page.locator('#t_title').count()) === 0);

    await page.waitForFunction(t => {
      const rows = Array.from(document.querySelectorAll('.todo-row'));
      return rows.some(r => r.textContent.indexOf(t) >= 0);
    }, TITLE, { timeout: 8000 });
    const row = page.locator('.todo-row').filter({ hasText: TITLE }).first();
    todoId = await row.getAttribute('data-id');
    ok('列表里出现了新代办', !!todoId, 'id=' + todoId);
    ok('列表里有活动链接按钮', (await row.locator('.attach-link').count()) === 1);
    ok('链接按钮文字是「去报名」', (await row.locator('.attach-link').innerText()).includes('去报名'));
    ok('链接地址正确', (await row.locator('.attach-link').getAttribute('href')) === 'https://example.com/ui-test');
    ok('列表里有二维码缩略图', (await row.locator('img.attach-qr').count()) === 1);
    ok('列表里标了「可忽略」', (await row.innerText()).includes('可忽略'));

    /* ---------- 2. 点二维码看大图 ---------- */
    console.log('\n[2] 点二维码看大图');
    await row.locator('img.attach-qr').click();
    await sleep(300);
    ok('大图弹窗打开', (await page.locator('.attach-qr.big').count()) >= 1);
    await page.locator('.modal-mask.show [data-close]').last().click();
    await sleep(250);

    /* ---------- 3. 倒计时提醒按钮 ---------- */
    console.log('\n[3] 右下角倒计时提醒');
    await page.waitForSelector('#remindFab', { timeout: 8000 });
    ok('右下角出现提醒按钮', await page.locator('#remindFab').isVisible());
    await page.locator('#remindFab').click();
    await sleep(350);
    const panelText = await page.locator('#rmList').innerText();
    ok('提醒面板里能看到这条代办', panelText.includes(TITLE), panelText.slice(0, 100));
    ok('提醒面板里有实时倒计时', /还有|已超时/.test(panelText));
    ok('面板里有「开启系统通知」按钮', (await page.locator('#rmNotif').count()) === 1);
    ok('面板里讲清了浏览器关掉的限制',
      (await page.locator('.modal-mask.show').innerText()).includes('浏览器整个关掉'));
    await page.locator('.modal-mask.show [data-close]').last().click();
    await sleep(250);

    /* ---------- 4. 点击特效 ---------- */
    console.log('\n[4] 账号 → 个性化外观 → 开点击特效');
    await page.locator('#navUser').click();
    await sleep(250);
    await page.locator('#__pref').click();
    await sleep(300);
    ok('个性化外观面板里有特效开关', (await page.locator('#pfFx .pref-opt').count()) === 3);
    ok('个性化外观面板里有提醒开关', (await page.locator('#pfRemind .pref-opt').count()) === 2);
    await page.locator('#pfFx [data-fx="on"]').click();
    await sleep(600);
    const fxSaved = await page.locator('#pfFx .pref-opt.on').getAttribute('data-fx');
    ok('特效开关已切到「开启」', fxSaved === 'on', String(fxSaved));
    await page.locator('.modal-mask.show [data-close]').last().click();
    await sleep(300);
    await sleep(200);                        // 避开特效的 110ms 节流
    await page.locator('h1').first().click();
    const fxCount = await page.evaluate(() =>
      document.querySelectorAll('.fx-ring, .fx-spark').length);
    ok('点页面真的出现水波纹 / 小图标', fxCount > 0, '元素数=' + fxCount);

    /* ---------- 5. 站点设置里的全站开关 ---------- */
    console.log('\n[5] 管理后台 → 站点设置');
    await page.goto(BASE + '/admin.html', { waitUntil: 'networkidle' });
    await sleep(500);
    await page.locator('[data-tab="settings"]').click();
    await sleep(400);
    ok('站点设置里有「点击特效（全站默认）」', (await page.locator('#s_fx').count()) === 1);
    ok('站点设置里有倒计时提醒说明',
      (await page.locator('#view').innerText()).includes('浏览器整个关掉'));

    /* ---------- 6. 普通同学点「忽略」 ---------- */
    console.log('\n[6] 同学视角：点忽略');
    memberCtx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'zh-CN' });
    await memberCtx.request.post(BASE + '/api/auth/login', {
      data: { name: '示例同学46', password: 'AAA00000047' }
    });
    const mp = await memberCtx.newPage();
    mp.setDefaultTimeout(15000);
    await mp.goto(BASE + '/todos.html?tab=todo', { waitUntil: 'networkidle' });
    await sleep(700);
    const mrow = mp.locator('.todo-row').filter({ hasText: TITLE }).first();
    ok('同学能看到这条全员代办', (await mrow.count()) === 1);
    ok('同学这边有「忽略」按钮', (await mrow.locator('[data-ignore]').count()) === 1);
    await mrow.locator('[data-ignore]').click();
    await sleep(700);
    const mrow2 = mp.locator('.todo-row').filter({ hasText: TITLE }).first();
    ok('点完后列表标记「已忽略 · 不再提醒」', (await mrow2.innerText()).includes('已忽略'));
    ok('按钮变成「取消忽略」', (await mrow2.locator('[data-ignore]').innerText()).includes('取消忽略'));
    const stillReminded = await mp.evaluate(async t => {
      const r = await (await fetch('/api/todos/reminders')).json();
      return (r.items || []).some(x => x.title === t);
    }, TITLE);
    ok('忽略后倒计时提醒里真的没有这条了', !stillReminded);
    await mrow2.locator('[data-ignore]').click();      // 取消忽略，还原
    await sleep(600);
    const back = await mp.evaluate(async t => {
      const r = await (await fetch('/api/todos/reminders')).json();
      return (r.items || []).some(x => x.title === t);
    }, TITLE);
    ok('点「取消忽略」后提醒恢复', back);

  } catch (e) {
    ok('脚本执行到底没有抛异常', false, e.message + '\n' + (e.stack || '').split('\n').slice(1, 3).join('\n'));
  } finally {
    /* ---------- 还原：偏好、代办、忽略记录、二维码文件 ---------- */
    try {
      await adminCtx.request.put(BASE + '/api/auth/preferences', {
        data: { click_effects: fxBefore }
      });
      if (todoId) {
        try { await adminCtx.request.delete(BASE + '/api/todos/' + todoId); } catch (e) {}
        const d = new Database(DB_PATH);
        d.pragma('foreign_keys = ON');
        d.prepare('DELETE FROM todo_ignores WHERE todo_id = ?').run(todoId);
        d.prepare('DELETE FROM todo_targets WHERE todo_id = ?').run(todoId);
        d.prepare("DELETE FROM todos WHERE title = ?").run(TITLE);
        d.close();
      }
      if (qrUrl && qrUrl.startsWith('/uploads/todo_qr/')) {
        const fp = path.join(UPLOAD_ROOT, 'todo_qr', path.basename(qrUrl));
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      }
    } catch (e) { ok('还原阶段没有异常', false, e.message); }
    if (memberCtx) await memberCtx.close().catch(() => {});
    await adminCtx.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
