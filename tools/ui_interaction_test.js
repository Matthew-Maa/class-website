/**
 * 真实点击回归：把用户会做的动作先做一遍
 *
 *   1. 登录页：确认密码栏叫「密码」，真的输入账号密码点登录
 *   2. 后台成员管理：切 tab、看生日统计、勾「只看没填的」
 *   3. 点「改生日」→ 填日期 → 保存 → 列表立刻显示新日期
 *   4. 再点开清空 → 还原成「未填」，保证跑完不留下任何脏数据
 *
 * 用法：node tools/ui_interaction_test.js（需 Edge + playwright-core，服务在 8101）
 */
const { chromium } = require('playwright-core');
const path = require('path');
const Database = require('better-sqlite3');

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'server', 'data', 'class.db');

// 这个用例会真的改一位同学的生日。跑之前记下原值，跑完无论成功失败都还原，
// 绝不能因为脚本中途抛异常就把真人数据留在库里。
function readBd(id) {
  const d = new Database(DB_PATH, { readonly: true });
  const r = d.prepare('SELECT birthday FROM users WHERE id = ?').get(id);
  d.close();
  return (r && r.birthday) || '';
}
function restoreBd(id, value) {
  const d = new Database(DB_PATH);
  d.prepare('UPDATE users SET birthday = ? WHERE id = ?').run(value, id);
  d.close();
}

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, locale: 'zh-CN' });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  let targetId = null, originalBd = null;

  try {
    /* ---------- 1. 登录页 ---------- */
    console.log('\n=== 真实点击回归 ===\n');
    console.log('[1] 登录页');
    await page.goto(BASE + '/login.html', { waitUntil: 'networkidle' });
    ok('密码栏标签显示「密码」', (await page.locator('label.field', { hasText: '密码' }).count()) === 1);
    ok('页面上看不到「学号」当输入框标签',
      (await page.locator('label.field', { hasText: /^学号/ }).count()) === 0);
    ok('密码框输入时不明文显示', await page.locator('#password').getAttribute('type') === 'password');
    ok('提示里仍写明默认密码是学号', (await page.locator('.hint').first().innerText()).includes('学号'));

    await page.locator('#name').fill('示例站长');
    await page.locator('#password').fill((process.env.TEST_ADMIN_PASS || 'devtest'));
    await page.locator('#submitBtn').click();
    await sleep(900);
    const afterLogin = page.url();
    ok('点登录后成功进入站内', !afterLogin.includes('login.html'), afterLogin);

    /* ---------- 2. 后台成员管理 ---------- */
    console.log('\n[2] 后台 · 生日管理入口');
    await page.goto(BASE + '/admin.html', { waitUntil: 'networkidle' });
    await sleep(600);
    await page.locator('[data-tab="members"]').click();
    await sleep(700);
    const stat = await page.locator('#view').innerText();
    ok('成员页显示生日填写统计', /生日填写情况：\d+ \/ \d+ 位已填/.test(stat), stat.slice(0, 80));
    const missing = Number((stat.match(/还有 (\d+) 位没填/) || [0, 0])[1]);
    ok('能看出还有多少位没填生日', missing > 0, 'missing=' + missing);
    ok('每一行都有「改生日」按钮', (await page.locator('[data-bday]').count()) >= 40);

    // 勾「只看没填的」，应该正好筛出 missing 行，且每行都是「未填」
    await page.locator('#mOnlyMissing').check();
    await sleep(300);
    const filteredRows = await page.locator('#mBody tr').count();
    ok('「只看没填的」筛选行数正确', filteredRows === missing, filteredRows + ' vs ' + missing);
    ok('筛出来的行都标着「未填」',
      (await page.locator('#mBody tr').allInnerTexts()).every(t => t.includes('未填')));
    // 就从筛选结果里挑一位，并记下他的原始生日，跑完原样还回去
    targetId = await page.locator('[data-bday]').first().getAttribute('data-bday');
    originalBd = readBd(+targetId);
    await page.locator('#mOnlyMissing').uncheck();
    await sleep(300);

    /* ---------- 3. 真的点「改生日」 ---------- */
    console.log('\n[3] 点「改生日」填一个日期');
    const row = page.locator('#mBody tr').filter({ has: page.locator('[data-bday="' + targetId + '"]') });
    ok('点之前这位同学显示「未填」', (await row.innerText()).includes('未填'));
    await page.locator('[data-bday="' + targetId + '"]').click();
    await sleep(300);
    ok('弹窗打开了，且有日期输入框', await page.locator('#bd').isVisible());
    await page.locator('#bd').fill('2008-05-20');
    await page.locator('#save').click();
    await sleep(900);
    const row2 = page.locator('#mBody tr').filter({ has: page.locator('[data-bday="' + targetId + '"]') });
    ok('保存后这一行立刻显示 05-20', (await row2.innerText()).includes('05-20'), (await row2.innerText()).slice(0, 120));
    ok('弹窗已关闭', (await page.locator('#bd').count()) === 0);

    /* ---------- 4. 还原，不留脏数据 ---------- */
    console.log('\n[4] 还原');
    await page.locator('[data-bday="' + targetId + '"]').click();
    await sleep(300);
    await page.locator('#bd').fill(originalBd);
    await page.locator('#save').click();
    await sleep(900);
    ok('操作完生日回到原值', readBd(+targetId) === originalBd, readBd(+targetId) + ' vs ' + originalBd);
    if (originalBd === '') {
      const row3 = page.locator('#mBody tr').filter({ has: page.locator('[data-bday="' + targetId + '"]') });
      ok('界面上也回到「未填」', (await row3.innerText()).includes('未填'));
    }

    /* ---------- 5. 个人主页的补生日提醒 ---------- */
    console.log('\n[5] 个人主页提醒');
    await page.goto(BASE + '/profile.html?id=' + targetId, { waitUntil: 'networkidle' });
    await sleep(500);
    // 用管理员身份看的别人的主页，不该出现「现在去填」这种只有本人能操作的按钮
    ok('看别人主页时不会冒出「现在去填」按钮',
      (await page.locator('#fillBday').count()) === 0);

  } catch (e) {
    ok('脚本执行到底没有抛异常', false, e.message);
  } finally {
    // 无论中间哪一步炸了，都把这位同学的生日还原成跑之前的值
    if (targetId && originalBd !== null) {
      try { restoreBd(+targetId, originalBd); }
      catch (e) { ok('兜底还原生日成功', false, e.message); }
    }
    await browser.close();
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
