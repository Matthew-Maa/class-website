/**
 * 2026-11-06 八项改造「真实点击」回归
 * ============================================================================
 * 用户会做的动作，先替他做一遍：
 *   1. 报名：新建时填链接 → 发布 → 列表出现链接按钮 → 编辑改标题 → 删除
 *   2. 开发区：贴一个 GitHub 链接建仓库 → 跳详情 → 打开入口在 → 编辑改链接
 *   3. 后台：把上传上限改成 300 → 保存 → 刷新后还在 → 改回去
 *   4. 休闲区：点「换一个」→ 切到小游戏 → 看到默契挑战
 *   5. 班级团建：点「标记我已学习」→ 再点取消
 *   6. 全程监听页面报错
 *
 * 用法：node tools/ui_20261106_test.js（需 Edge + playwright-core）
 * 只在 npm test 的隔离副本上跑；所有新建内容 finally 里删干净。
 */
'use strict';
const { chromium } = require('playwright-core');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';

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
  console.log('\n=== 八项改造真实点击回归 ===\n');
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  const login = await ctx.request.post(BASE + '/api/auth/login', {
    data: { name: '示例站长', password: (process.env.TEST_ADMIN_PASS || 'devtest') }
  });
  ok('管理员登录成功', login.status() === 200, 'HTTP ' + login.status());
  if (login.status() !== 200) { await browser.close(); console.log('\n=== 结果：0 通过 / 1 失败 ==='); process.exit(1); }

  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

  const made = { signup: null, repo: null, limits: null, study: null };
  const TITLE = '【UI自测】报名附件';
  const GH = 'https://github.com/torvalds/linux';
  const GH2 = 'https://github.com/nodejs/node';

  try {
    /* ---------- 1. 报名：新建带链接 → 编辑 → 删除 ---------- */
    console.log('[1] 报名：新建带链接、编辑、删除');
    await page.goto(BASE + '/todos.html?tab=signup', { waitUntil: 'networkidle' });
    await sleep(500);
    await page.locator('#newSignup').click();
    await sleep(200);
    ok('新建报名弹窗打开', await page.locator('#g_title').isVisible());
    const widthNew = await page.locator('.modal').evaluate(el => el.getBoundingClientRect().width);
    ok('报名弹窗和代办一样宽（modal-lg）', widthNew >= 780, '实测 ' + Math.round(widthNew) + 'px');
    await page.locator('#g_title').fill(TITLE);
    await page.locator('#g_due').fill(dueIn(180));
    await page.locator('#g_link').fill('https://example.com/ui-signup');
    await page.locator('#g_linktitle').fill('点我填表');
    await page.locator('#save').click();
    await sleep(700);
    const link = page.locator('.attach-link', { hasText: '点我填表' }).first();
    ok('发布后列表出现活动链接按钮', await link.count() > 0 && await link.first().isVisible());
    const sl = await (await ctx.request.get(BASE + '/api/todos/signups/list')).json();
    const row = (sl.items || []).find(x => x.title === TITLE);
    ok('报名记录确实写进了库（带 link_url）', !!row && /example\.com/.test(row.link_url || ''), JSON.stringify(row && row.link_url));
    if (row) made.signup = row.id;
    if (row) {
      await page.locator(`[data-edit="${row.id}"]`).click();
      await sleep(250);
      ok('点「编辑」打开的是编辑弹窗（标题已带回）',
        (await page.locator('#g_title').inputValue()) === TITLE && await page.locator('#g_link').isVisible());
      await page.locator('#g_title').fill(TITLE + '（已改）');
      await page.locator('#g_linktitle').fill('新入口');
      await page.locator('#save').click();
      await sleep(600);
      ok('保存后列表显示新标题与新链接文字',
        (await page.locator('#view').innerText()).includes('已改') &&
        (await page.locator('#view').innerText()).includes('新入口'));
      await page.locator(`[data-del="${row.id}"]`).click();
      await sleep(200);
      await page.locator('#__ok').click();
      await sleep(500);
      const sl2 = await (await ctx.request.get(BASE + '/api/todos/signups/list')).json();
      ok('点删除后记录真的没了', !(sl2.items || []).some(x => String(x.id) === String(row.id)));
      made.signup = null;
    }

    /* ---------- 2. 开发区：GitHub 链接建仓库 ---------- */
    console.log('\n[2] 开发区：贴 GitHub 链接建仓库');
    await page.goto(BASE + '/dev.html', { waitUntil: 'networkidle' });
    await sleep(400);
    await page.locator('#newRepo').click();
    await sleep(200);
    ok('新建弹窗有 GitHub 输入框', await page.locator('#r_github').isVisible());
    const maxMb = await page.locator('#r_maxmb').innerText();
    ok('弹窗里显示的是后台设置的上限（不是写死 50MB）',
      Number(maxMb) >= 10 && Number(maxMb) <= 2048, '显示 ' + maxMb + 'MB');
    await page.locator('#r_name').fill('【UI自测】GitHub 仓库');
    await page.locator('#r_github').fill(GH);
    await page.locator('#saveGithub').click();
    await sleep(900);
    ok('点「用链接创建仓库」后跳到仓库详情', /repo\.html\?id=/.test(page.url()), page.url());
    const id = Number((page.url().match(/id=(\d+)/) || [])[1]);
    if (id) made.repo = id;
    const ghBtn = page.locator('a.btn', { hasText: '在 GitHub 打开' }).first();
    ok('详情页有「在 GitHub 打开」按钮', await ghBtn.count() > 0);
    ok('按钮指向刚填的 GitHub 地址', (await ghBtn.getAttribute('href')) === GH,
      String(await ghBtn.getAttribute('href')));
    ok('纯链接仓库给出「代码托管在 GitHub」引导',
      (await page.locator('#fileView').innerText()).includes('GitHub'));
    await page.locator('#editBtn').click();
    await sleep(250);
    ok('编辑弹窗带回 GitHub 链接', (await page.locator('#rg').inputValue()) === GH);
    await page.locator('#rg').fill(GH2);
    await page.locator('#save').click();
    await sleep(700);
    const detail = await (await ctx.request.get(BASE + '/api/repos/' + id)).json();
    ok('改成新链接后数据库里也更新了',
      detail.repo && detail.repo.github_url === GH2, String(detail.repo && detail.repo.github_url));

    /* ---------- 3. 后台上传上限 ---------- */
    console.log('\n[3] 后台：改上传上限并刷新验证');
    await page.goto(BASE + '/admin.html?tab=settings', { waitUntil: 'networkidle' });
    await sleep(500);
    ok('设置页有两个上限输入框',
      await page.locator('#s_archive').isVisible() && await page.locator('#s_game').isVisible());
    const oldA = await page.locator('#s_archive').inputValue();
    const oldG = await page.locator('#s_game').inputValue();
    made.limits = { a: oldA, g: oldG };
    await page.locator('#s_archive').fill('300');
    await page.locator('#s_game').fill('150');
    await page.locator('#save').click();
    await sleep(600);
    const siteN = await (await ctx.request.get(BASE + '/api/site')).json();
    ok('保存后接口立刻返回 300 / 150',
      siteN.limits.archive_max_mb === 300 && siteN.limits.game_max_mb === 150,
      JSON.stringify(siteN.limits));
    await page.reload({ waitUntil: 'networkidle' });
    await sleep(500);
    ok('刷新页面后设置还在', (await page.locator('#s_archive').inputValue()) === '300');
    await page.locator('#s_archive').fill(oldA);
    await page.locator('#s_game').fill(oldG);
    await page.locator('#save').click();
    await sleep(400);

    /* ---------- 4. 休闲区 ---------- */
    console.log('\n[4] 休闲区：内置小游戏 + 班里自己加的');
    await page.goto(BASE + '/fun.html', { waitUntil: 'networkidle' });
    await sleep(500);
    ok('「每日抽一抽」页签已经没了',
      await page.locator('.tab[data-tab="daily"]').count() === 0);
    ok('页面里不再出现「每日抽一抽」',
      !(await page.locator('#view').innerText()).includes('每日抽一抽'));
    const cards = page.locator('[data-builtin]');
    ok('网站自带 6 个小游戏卡片', await cards.count() === 6,
      '卡片数=' + await cards.count());
    const playBtns = page.locator('[data-play]');
    ok('每张卡片都有「开始玩」且指向本站 /games/',
      await playBtns.count() === 6
      && (await playBtns.evaluateAll(ns => ns.every(a => /^\/games\/[a-z0-9]+\/index\.html$/.test(a.getAttribute('href') || '')))));
    const popupP = page.waitForEvent('popup');
    await page.locator('[data-play="2048"]').click();
    const pop = await popupP;
    await pop.waitForLoadState('domcontentloaded');
    ok('点「开始玩」真的打开了 2048 页面',
      /\/games\/2048\/index\.html$/.test(pop.url()), pop.url());
    ok('游戏页有中文玩法提示条与返回链接',
      await pop.locator('#wb-game-bar a[href="/fun.html"]').count() === 1);
    await pop.close();
    // 2026-11-11 改：这条是站长自己加的小游戏入口，随时可能被本人删（真库里已软删）。
    // 判据从"它必须存在"改成"如果还在，页面必须真的把它显示出来"——
    // 前者会在用户删掉自己东西时误报红，后者才是我们要守的行为。
    const funTxt = await page.locator('#view').innerText();
    const hasPreset = /默契挑战/.test(funTxt);
    const apiGames = await page.evaluate(async () => {
      try { const r = await fetch('/api/fun/games'); const j = await r.json(); return (j.items || []).map(x => x.title); }
      catch (e) { return []; }
    });
    const shownInApi = apiGames.some(t => /默契挑战/.test(t));
    ok('若「默契挑战」还在列表里，页面上也看得到',
      hasPreset === shownInApi,
      '页面=' + hasPreset + ' 接口=' + shownInApi + ' 当前列表=' + JSON.stringify(apiGames));

    /* ---------- 5. 班级团建：点开链接 → 打卡 → 取消 ---------- */
    console.log('\n[5] 班级团建：点开链接后才能打卡');
    // 先建一条干净的测试内容，避免拿到自己以前打过的卡
    const mk = await ctx.request.post(BASE + '/api/league/studies', {
      data: { title: '【UI自测】学习内容', source: '回归', url: 'https://www.gqt.org.cn/' }
    });
    const mkBody = await mk.json();
    made.study = mkBody.id;
    ok('管理员能新增学习内容', mk.status() === 200 && !!mkBody.id, 'HTTP ' + mk.status());

    await page.goto(BASE + '/league.html', { waitUntil: 'networkidle' });
    await sleep(700);
    // 有待学内容时会弹提醒窗：先确认有，再关掉
    const notice = page.locator('.wb-notify');
    ok('有待学内容时进页面弹窗提醒', await notice.count() > 0);
    if (await notice.count()) {
      await notice.first().locator('.modal-foot .btn').first().click();
      await sleep(300);
    }
    ok('提醒弹窗关掉后不挡页面', await page.locator('.wb-notify').count() === 0);

    ok('页面上不再出现机构标签 / 排序说明',
      !/党中央|团中央|共青团/.test(await page.locator('#view').innerText()));

    const card = page.locator(`.study-card:has([data-read="${made.study}"])`);
    ok('新建的学习内容出现在页面上', await card.count() === 1);
    const readBtn = card.locator('[data-read]');
    ok('没点开链接时打卡按钮是灰的', await readBtn.isDisabled());

    const popupP2 = page.waitForEvent('popup');
    await card.locator('[data-open]').click();
    const pop2 = await popupP2;
    await pop2.close();
    await sleep(800);
    ok('点开链接后打卡按钮亮了', !(await readBtn.isDisabled()));

    const label0 = await readBtn.innerText();
    await readBtn.click();
    await sleep(800);
    const label1 = await readBtn.innerText();
    ok('点一下变成「我已学习」', /我已学习/.test(label1), label0 + ' → ' + label1);
    const done = page.locator('.wb-notify');
    ok('打卡成功有弹窗通知', await done.count() > 0);
    if (await done.count()) {
      await done.first().locator('.modal-foot .btn').first().click();
      await sleep(300);
    }

    await readBtn.click();
    await sleep(700);
    ok('再点一下能取消', /标记我已学习/.test(await readBtn.innerText()));

    console.log('\n[6] 全程页面报错');
    ok('没有 JS 报错 / console.error', errors.length === 0, errors.slice(0, 3).join(' | '));
  } catch (e) {
    ok('真实点击过程无异常', false, e.stack || e.message);
  } finally {
    // 兜底清理：任何一个 UI 步骤中途失败，也不把测试数据留在库里
    try {
      if (made.signup) await ctx.request.delete(BASE + '/api/todos/signups/' + made.signup);
      if (made.repo) await ctx.request.delete(BASE + '/api/repos/' + made.repo);
      if (made.study) await ctx.request.delete(BASE + '/api/league/studies/' + made.study);
      if (made.limits) await ctx.request.put(BASE + '/api/admin/settings', {
        data: { archive_max_mb: Number(made.limits.a), game_max_mb: Number(made.limits.g) }
      });
    } catch (e) { console.log('  清理失败：' + e.message); }
    await browser.close();
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('UI 回归脚本异常：', e);
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
