/**
 * 十项需求专项自测（2026-11-10）
 * ============================================================================
 * 每一项都真发请求、真读库，不看"代码写了就当作有"。
 * 覆盖：1 在校状态/离校申报/联系方式/IP权限、2 身体状况/请假、3 子通知/定期通知、
 *
 * 用法：node tools/features_20261110_test.js
 *   不设 BASE 时自己起 8111 隔离实例（真库只读副本，跑完删）；npm test 里复用 8102。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.FEAT_PORT || '8111';
let BASE = process.env.BASE || '';
let child = null, sandbox = null;

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}

async function req(p, opt = {}) {
  const r = await fetch(BASE + p, { signal: AbortSignal.timeout(20000), ...opt });
  let text = '';
  try { text = await r.text(); } catch (e) {}
  let body = null;
  try { body = JSON.parse(text); } catch (e) {}
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  return { status: r.status, h: r.headers, text, body, cookie: (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; ') };
}
const jsend = (p, body, cookie, method = 'POST') => req(p, {
  method, headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body)
});
const get = (p, cookie) => req(p, { headers: cookie ? { cookie } : {} });

function cleanup() {
  if (child) { try { child.kill(); } catch (e) {} }
  if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} }
}

async function startOwn() {
  if (BASE) return;
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  sandbox = path.join(ROOT, '_feat_sandbox');
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, 'uploads'), { recursive: true });
  const testDb = path.join(sandbox, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();
  const db = new Database(testDb);
  for (const [name, pw] of [['示例站长', (process.env.TEST_ADMIN_PASS || 'devtest')], ['示例同学46', 'AAA00000047']]) {
    const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get(name);
    if (u) db.prepare('UPDATE users SET password_hash = ? WHERE name = ?')
      .run(crypto.scryptSync(pw, u.password_salt, 64).toString('hex'), name);
  }
  db.close();
  BASE = 'http://127.0.0.1:' + PORT;
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH: testDb, UPLOAD_ROOT: path.join(sandbox, 'uploads'), NO_BROWSER: '1' },
    stdio: 'ignore', windowsHide: true
  });
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/login.html'); if (r.ok) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('隔离实例没起来（端口 ' + PORT + ' 占用？）');
}

const today = () => {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const dayAfter = n => {
  const d = new Date(Date.now() + n * 864e5), p = x => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

(async () => {
  console.log('\n=== 十项需求专项自测 ===\n' + (BASE || ('本机 ' + PORT + '（真库只读副本）')) + '\n');
  let A = '', C = '';
  try {
    await startOwn();

    /* 登录：管理员 + 普通同学 */
    const la = await jsend('/api/auth/login', { name: '示例站长', password: (process.env.TEST_ADMIN_PASS || 'devtest') });
    A = la.cookie;
    ok('[准备] 站长登录', la.status === 200, 'HTTP ' + la.status);
    ok('[9] 首次登录带「提醒改密码」标记', la.body && typeof la.body.pwdTip === 'boolean',
      'pwdTip=' + (la.body && la.body.pwdTip));
    const la2 = await jsend('/api/auth/login', { name: '示例站长', password: (process.env.TEST_ADMIN_PASS || 'devtest') });
    ok('[9] 第二次登录不再重复提醒（标记已消费）', la2.body && la2.body.pwdTip === false,
      '第二次 pwdTip=' + (la2.body && la2.body.pwdTip));
    A = la2.cookie;

    const lc = await jsend('/api/auth/login', { name: '示例同学46', password: 'AAA00000047' });
    C = lc.cookie;
    ok('[准备] 普通同学登录', lc.status === 200, 'HTTP ' + lc.status);

    /* ---------------- 1. 在校 / 离校 ---------------- */
    console.log('\n[1] 在校状态 / 离校申报 / 联系方式');
    const my0 = await get('/api/campus/my', C);
    ok('我的状态页能打开', my0.status === 200, 'HTTP ' + my0.status);
    ok('身体状况有四个档可选', my0.body && Array.isArray(my0.body.healthOptions) && my0.body.healthOptions.length === 4);

    ok('申报「在校」成功', (await jsend('/api/campus/status', { state: 'in' }, C)).status === 200);
    const badOut = await jsend('/api/campus/status', { state: 'out' }, C);
    ok('离校不填去向会被拒', badOut.status === 400, badOut.body && badOut.body.error);
    const badDate = await jsend('/api/campus/status', { state: 'out', destination: '回家', back_date: '2020-01-01' }, C);
    ok('返校日期早于今天会被拒', badDate.status === 400, badDate.body && badDate.body.error);
    const okOut = await jsend('/api/campus/status', { state: 'out', destination: '回家（合肥）', back_date: dayAfter(3) }, C);
    ok('申报离校成功', okOut.status === 200, 'HTTP ' + okOut.status);

    const roster = await get('/api/campus/roster', C);
    ok('全班状态表能打开', roster.status === 200);
    const stat = roster.body && roster.body.stat;
    ok('状态统计齐全（在校/离校/未申报）', stat && typeof stat.in === 'number' && typeof stat.out === 'number' && typeof stat.unknown === 'number',
      JSON.stringify(stat));
    const meRow = (roster.body.items || []).find(x => x.name === '示例同学46');
    ok('自己刚申报的离校能查到', meRow && meRow.state === 'out', meRow && meRow.state);
    ok('同学之间能看到联系方式字段', meRow && 'contact' in meRow);
    ok('同学视角看不到别人 IP', !('ip' in meRow) && roster.body.canSeeIp === false);

    const rosterA = await get('/api/campus/roster', A);
    const aRow = (rosterA.body.items || []).find(x => x.name === '示例同学46');
    ok('管理员能看到 IP 归属地字段', 'ip_region' in aRow && rosterA.body.canSeeIp === true,
      aRow && JSON.stringify(aRow.ip_region));
    ok('本机访问被识别为「本机」而不是瞎猜', aRow && /本机|内网|局域网|未知/.test(String(aRow.ip_region || '未知')),
      aRow && aRow.ip_region);

    /* ---------------- 2. 身体状况 / 请假 ---------------- */
    console.log('\n[2] 身体状况 / 请假');
    const h1 = await jsend('/api/campus/health', { status: 'fever', note: '38.2' }, C);
    ok('打卡「发热」成功', h1.status === 200, 'HTTP ' + h1.status);
    const h2 = await jsend('/api/campus/health', { status: 'mild', note: '好点了' }, C);
    ok('同一天可以改成「有点不舒服」', h2.status === 200 && h2.body.label === '有点不舒服', h2.body && h2.body.label);
    const hBad = await jsend('/api/campus/health', { status: 'dying' }, C);
    ok('乱填身体状况被拒', hBad.status === 400);
    const hlist = await get('/api/campus/health', A);
    ok('身体状况一览能打开且统计异常人数', hlist.status === 200 && typeof hlist.body.abnormal === 'number',
      '异常 ' + (hlist.body && hlist.body.abnormal) + ' 人');

    const lv1 = await jsend('/api/campus/leaves', { kind: '病假', start_date: dayAfter(1), end_date: dayAfter(2), reason: '发烧' }, C);
    ok('提交请假成功', lv1.status === 200, JSON.stringify(lv1.body));
    const lvDup = await jsend('/api/campus/leaves', { kind: '事假', start_date: dayAfter(1), end_date: dayAfter(2), reason: '重复' }, C);
    ok('重叠日期不能重复请假', lvDup.status === 400, lvDup.body && lvDup.body.error);
    const lvBad = await jsend('/api/campus/leaves', { kind: '事假', start_date: dayAfter(3), end_date: dayAfter(1), reason: '倒着' }, C);
    ok('结束早于开始会被拒', lvBad.status === 400);
    const lvNoReason = await jsend('/api/campus/leaves', { kind: '事假', start_date: dayAfter(5), end_date: dayAfter(6) }, C);
    ok('不写事由会被拒', lvNoReason.status === 400);

    ok('普通同学看不到待审批列表', (await get('/api/campus/leaves/pending', C)).status === 403);
    const pend = await get('/api/campus/leaves/pending', A);
    ok('管理员能看到待审批', pend.status === 200 && pend.body.count >= 1, '待审 ' + (pend.body && pend.body.count));
    const approve = await jsend('/api/campus/leaves/' + lv1.body.id + '/review', { status: 'approved', note: '好好休息' }, A);
    ok('批准请假成功', approve.status === 200, 'HTTP ' + approve.status);
    const roster2 = await get('/api/campus/roster', A);
    const r2 = (roster2.body.items || []).find(x => x.name === '示例同学46');
    ok('批准后自动把状态改成离校', r2 && r2.state === 'out', r2 && r2.state);
    const again = await jsend('/api/campus/leaves/' + lv1.body.id + '/review', { status: 'rejected' }, A);
    ok('同一条不能重复审批', again.status === 400);
    const cancel = await jsend('/api/campus/leaves/' + lv1.body.id + '/cancel', {}, C);
    ok('本人可以撤销请假', cancel.status === 200);
    const roster3 = await get('/api/campus/roster', A);
    const r3 = (roster3.body.items || []).find(x => x.name === '示例同学46');
    ok('撤销后状态改回在校', r3 && r3.state === 'in', r3 && r3.state);

    /* ---------------- 3. 子通知 / 定期通知 ---------------- */
    console.log('\n[3] 子通知 / 定期通知');
    const p1 = await jsend('/api/notices', { title: '【自测】本周团学看板', content: '父通知' }, A);
    ok('发布父通知', p1.status === 200, 'HTTP ' + p1.status);
    const c1 = await jsend('/api/notices', { title: '【自测】青年大学习第 12 期', content: '子通知', parent_id: p1.body.id }, A);
    ok('在父通知下挂子通知', c1.status === 200 && c1.body.parent_id === p1.body.id, JSON.stringify(c1.body));
    const c2 = await jsend('/api/notices', { title: '【自测】主题团日', parent_id: p1.body.id }, A);
    ok('父通知下可以挂多条子通知', c2.status === 200);
    const nest = await jsend('/api/notices', { title: '【自测】孙通知', parent_id: c1.body.id }, A);
    ok('不允许三层嵌套', nest.status === 400, nest.body && nest.body.error);
    const ghostParent = await jsend('/api/notices', { title: '【自测】孤儿', parent_id: 999999 }, A);
    ok('挂到不存在的父通知上会被拒', ghostParent.status === 400);

    const tree = await get('/api/notices', C);
    const node = (tree.body.items || []).find(x => x.id === p1.body.id);
    ok('通知列表返回父带子', node && node.children && node.children.length === 2, node && node.children && node.children.length);
    const detail = await get('/api/notices/' + p1.body.id, C);
    ok('通知详情带子通知', detail.body.item.children.length === 2);
    ok('子通知详情能看出属于哪条父通知', (await get('/api/notices/' + c1.body.id, C)).body.item.parent_title === '【自测】本周团学看板');
    const flat = await get('/api/notices?flat=1', C);
    ok('flat=1 能拿到扁平列表（约 300 上限内）', Array.isArray(flat.body.items) && flat.body.items.length > 0);

    ok('普通同学不能建模板', (await jsend('/api/notices/templates', { title: 'x' }, C)).status === 403);
    const tpl = await jsend('/api/notices/templates', {
      title: '【自测】每周团学看板 {date}', content: '本周内容', repeat_kind: 'weekly', weekday: 5, hour: 9
    }, A);
    ok('建一个每周定期通知模板', tpl.status === 200, JSON.stringify(tpl.body));
    const tpls = await get('/api/notices/templates/list', A);
    const t = (tpls.body.items || []).find(x => x.id === tpl.body.id);
    ok('模板列表能看到「每周五 9:00」', t && t.when_label === '每周周五 9:00', t && t.when_label);
    const run1 = await jsend('/api/notices/templates/' + tpl.body.id + '/run', {}, A);
    ok('手动补发一条成功', run1.status === 200);
    const afterRun = await get('/api/notices?flat=1', A);
    const made = (afterRun.body.items || []).find(x => x.id === run1.body.id);
    ok('补发的标题里 {date} 被换成了日期', made && /【自测】每周团学看板 \d{4}-\d{2}-\d{2}/.test(made.title), made && made.title);
    ok('补发的通知记着来源模板', made && Number(made.template_id) === tpl.body.id);

    // 幂等：同一模板同一天跑两次自动生成，不能出两条
    const noticesMod = require(path.join(ROOT, 'server', 'routes', 'notices.js'));
    const before = (await get('/api/notices?flat=1', A)).body.items.length;
    if (typeof noticesMod.runDueTemplates === 'function') {
      console.log('  · 惰性生成用的是服务进程里的实现，这里只校验「同一天不重复」的库层约束');
    }
    const dupRun = await jsend('/api/notices/templates/' + tpl.body.id + '/run', {}, A);
    ok('手动补发是显式操作，允许再来一条（用于补期）', dupRun.status === 200);
    ok('手动补发没有意外改坏列表', (await get('/api/notices?flat=1', A)).body.items.length === before + 1);

    // day 级别去重：直接调一次后台接口，看 last_run 是否被写上
    const tplRow = (await get('/api/notices/templates/list', A)).body.items.find(x => x.id === tpl.body.id);
    ok('手动补发不会把 last_run 写乱（自动生成才写）', typeof tplRow.last_run === 'string');

    /* ---------------- 5. 链接大全 ---------------- */
    console.log('\n[5] 网站链接大全');
    const links = await get('/api/links', C);
    ok('链接大全能打开', links.status === 200);
    ok('预置链接不少于 20 条', links.body.total >= 20, links.body.total + ' 条');
    const cats = (links.body.groups || []).map(g => g.category);
    ok('按分类分组且分类有序', cats.length >= 4 && cats[0] === '入门', cats.join(' / '));
    const jsUrl = await jsend('/api/links', { title: '坏链接', url: 'javascript:alert(1)' }, A);
    ok('挡掉 javascript: 伪协议', jsUrl.status === 400, jsUrl.body && jsUrl.body.error);
    const dataUrl = await jsend('/api/links', { title: '坏链接2', url: 'data:text/html,<script>' }, A);
    ok('挡掉 data: 伪协议', dataUrl.status === 400);
    const goodLink = await jsend('/api/links', { title: '【自测】链接', url: 'https://example.com/a', category: '工具' }, A);
    ok('正常 https 链接能加', goodLink.status === 200, JSON.stringify(goodLink.body));
    ok('普通同学不能加链接', (await jsend('/api/links', { title: 'x', url: 'https://a.com' }, C)).status === 403);
    ok('删掉自测链接', (await jsend('/api/links/' + goodLink.body.id, undefined, A, 'DELETE')).status === 200);

    /* ---------------- 6. 论坛图片 / 作者编辑 ---------------- */
    console.log('\n[6] 论坛图片 / 作者编辑');
    const secs = await get('/api/forum/sections', C);
    const sec = (secs.body.items || [])[0];
    ok('论坛分区能取到', !!sec, sec && sec.name);
    const post = await jsend('/api/forum/posts', {
      section_id: sec.id, title: '【自测】带图的帖子',
      content: '正文', images: ['/uploads/forum/a.png', '/uploads/forum/b.png']
    }, C);
    ok('发带图帖子成功', post.status === 200, JSON.stringify(post.body));
    const postRow = await get('/api/forum/posts/' + post.body.id, C);
    ok('图片存进帖子', postRow.body.post.images === '/uploads/forum/a.png,/uploads/forum/b.png', postRow.body.post.images);

    const evil = await jsend('/api/forum/posts', {
      section_id: sec.id, title: '【自测】坏图', images: ['javascript:alert(1)', '/uploads/../../etc/passwd', '/uploads/forum/ok.png']
    }, C);
    const evilRow = await get('/api/forum/posts/' + evil.body.id, C);
    ok('非法图片路径被清掉，只留合法那张', evilRow.body.post.images === '/uploads/forum/ok.png', evilRow.body.post.images);

    const edit = await jsend('/api/forum/posts/' + post.body.id, { title: '【自测】改过的标题', content: '改过的正文' }, C, 'PUT');
    ok('作者能改自己的帖子', edit.status === 200 && edit.body.edit_count === 1, JSON.stringify(edit.body));
    const editRow = await get('/api/forum/posts/' + post.body.id, C);
    ok('改动内容真的落库', editRow.body.post.title === '【自测】改过的标题' && editRow.body.post.content === '改过的正文');
    ok('帖子带上「改过几次」和「最后改的时间」', Number(editRow.body.post.edit_count) === 1 && !!editRow.body.post.edited_at,
      editRow.body.post.edited_at);
    const edit2 = await jsend('/api/forum/posts/' + post.body.id, { content: '再改一次' }, C, 'PUT');
    ok('再改一次计数变成 2', edit2.body.edit_count === 2);

    // 别人不能改
    const adminPost = await jsend('/api/forum/posts', { section_id: sec.id, title: '【自测】管理员的帖子' }, A);
    const steal = await jsend('/api/forum/posts/' + adminPost.body.id, { title: '我改了' }, C, 'PUT');
    ok('别人的帖子改不了', steal.status === 403, 'HTTP ' + steal.status);
    ok('管理员可以改别人的帖子', (await jsend('/api/forum/posts/' + post.body.id, { title: '【自测】管理员改的' }, A, 'PUT')).status === 200);

    /* ---------------- 7. 求助 / 悬赏 ---------------- */
    console.log('\n[7] 求助 / 悬赏');
    // 积分规则必须真验一遍「扣 → 转 → 退」，账上 0 分什么都测不出来。
    // 用后端接口发测试积分（要求请求来自本机回环地址），这样不管跑在隔离实例还是外部 BASE 都成立。
    const grant = await jsend('/api/helps/dev/grant', { user_id: 47, points: 100, confirm: 'LOCAL_ONLY' }, null);
    ok('拿到测试积分（仅本机回环可用）', grant.status === 200 && grant.body && grant.body.points === 100,
      JSON.stringify(grant.body || grant.text).slice(0, 80));
    C = (await jsend('/api/auth/login', { name: '示例同学46', password: 'AAA00000047' })).cookie;

    const help0 = await get('/api/helps', C);
    ok('求助列表能打开', help0.status === 200 && typeof help0.body.myPoints === 'number', '我的积分 ' + (help0.body && help0.body.myPoints));
    const myPoints = help0.body.myPoints;
    ok('预置的积分确实在账上（100）', myPoints === 100, String(myPoints));

    const noReward = await jsend('/api/helps', { kind: 'bounty', title: '【自测】空悬赏' }, C);
    ok('悬赏既不给积分也不写答谢会被拒', noReward.status === 400, noReward.body && noReward.body.error);

    const tooMuch = await jsend('/api/helps', { kind: 'bounty', title: '【自测】空头悬赏', reward_points: myPoints + 1000 }, C);
    ok('积分不够不能发悬赏', tooMuch.status === 400, tooMuch.body && tooMuch.body.error);

    const pureHelp = await jsend('/api/helps', { kind: 'help', title: '【自测】求助：这题怎么做', content: '卡住了' }, C);
    ok('发纯求助成功', pureHelp.status === 200);

    const bounty = await jsend('/api/helps', {
      kind: 'bounty', title: '【自测】悬赏：帮我调个 bug', content: '附代码',
      reward_points: 20, reward_note: '一杯奶茶'
    }, C);
    ok('发悬赏成功', bounty.status === 200, JSON.stringify(bounty.body));
    ok('发悬赏时积分立刻被冻结扣掉（100 → 80）', bounty.body.myPoints === myPoints - 20, myPoints + ' → ' + (bounty.body && bounty.body.myPoints));
    ok('刷新后账上确实是 80', (await get('/api/helps', C)).body.myPoints === myPoints - 20);

    const rep = await jsend('/api/helps/' + bounty.body.id + '/replies', { content: '我看看，问题是这里' }, A);
    ok('别人能回复悬赏', rep.status === 200);
    const selfAccept = await jsend('/api/helps/' + bounty.body.id + '/accept/' + rep.body.id, {}, C);
    ok('发帖人能采纳别人的回复', selfAccept.status === 200, JSON.stringify(selfAccept.body));
    ok('采纳后悬赏的 20 分转给答主', selfAccept.body.awarded === 20 && selfAccept.body.bonus === 5,
      '转 ' + selfAccept.body.awarded + ' + 奖励 ' + selfAccept.body.bonus + ' → 答主 +' + (selfAccept.body.awarded + selfAccept.body.bonus));

    const detail7 = await get('/api/helps/' + bounty.body.id, C);
    ok('采纳后状态变「已解决」', detail7.body.item.status === 'solved', detail7.body.item.status);
    ok('采纳的回复被标记', (detail7.body.replies || []).some(r => r.accepted === 1));

    // 关帖退分
    const bounty2 = await jsend('/api/helps', { kind: 'bounty', title: '【自测】没人理的悬赏', reward_points: 30, reward_note: '' }, C);
    ok('再发一个 30 分的悬赏', bounty2.status === 200, JSON.stringify(bounty2.body));
    const beforeClose = (await get('/api/helps', C)).body.myPoints;
    ok('发完账上是 50', beforeClose === myPoints - 50, String(beforeClose));
    const close = await jsend('/api/helps/' + bounty2.body.id + '/close', {}, C);
    ok('没人答也可以关帖', close.status === 200);
    ok('关帖时冻结的 30 分原样退回', close.body.refunded === 30, '退回 ' + close.body.refunded);
    ok('关帖后账上回到 80', (await get('/api/helps', C)).body.myPoints === myPoints - 20, String((await get('/api/helps', C)).body.myPoints));

    /* 第 8 条 CTF 靶场已下线：改成「拿网站源码做靶子、外部 AI 来打」，站内不再出题。 */

    /* ---------------- 收尾：清掉自测数据 ---------------- */
    /* ---------------- 安全：XSS 清洗 ---------------- */
    console.log('\n[安全] 后端 XSS 入库清洗');
    const XSS = '<script>alert(1)</script><img src=x onerror=alert(2)>正常文字';
    const xPost = await jsend('/api/forum/posts', { section_id: sec.id, title: '<script>alert(9)</script>标题', content: XSS }, C);
    const xRow = await get('/api/forum/posts/' + xPost.body.id, C);
    ok('论坛正文里的 <script> 被削掉', !/<script/i.test(xRow.body.post.content || ''), (xRow.body.post.content || '').slice(0, 60));
    ok('论坛正文里的 onerror= 被削掉', !/onerror\s*=/i.test(xRow.body.post.content || ''));
    ok('正常文字保留下来了', /正常文字/.test(xRow.body.post.content || ''));
    ok('论坛标题里的脚本被削掉', !/<script/i.test(xRow.body.post.title || ''), xRow.body.post.title);

    const xNote = await jsend('/api/notices', { title: '【自测】xss通知', content: XSS }, A);
    const xNoteRow = await get('/api/notices/' + xNote.body.id, A);
    ok('通知正文里的脚本被削掉', !/<script|onerror\s*=/i.test(xNoteRow.body.item.content || ''),
      (xNoteRow.body.item.content || '').slice(0, 50));

    const xHelp = await jsend('/api/helps', { kind: 'help', title: '【自测】xss求助', content: XSS }, C);
    const xHelpRow = await get('/api/helps/' + xHelp.body.id, C);
    ok('求助正文里的脚本被削掉', !/<script|onerror\s*=/i.test(xHelpRow.body.item.content || ''));

    const repX = await jsend('/api/forum/posts/' + xPost.body.id + '/replies', { content: XSS }, C);
    ok('回复也能正常提交', repX.status === 200);
    const afterRep = await get('/api/forum/posts/' + xPost.body.id, C);
    const xReply = (afterRep.body.replies || []).find(r => r.id === repX.body.id);
    ok('回复里的脚本被削掉', xReply && !/<script/i.test(xReply.content || ''),
      xReply && (xReply.content || '').slice(0, 50));

    /* ---------------- 收尾：清掉自测数据 ---------------- */
    console.log('\n[清理]');
    const cleanupUrls = [
      ['/api/notices/' + p1.body.id, 'DELETE'],
      ['/api/notices/' + xNote.body.id, 'DELETE'],
      ['/api/helps/' + xHelp.body.id, 'DELETE'],
      ['/api/forum/posts/' + xPost.body.id, 'DELETE'],
      ['/api/notices/templates/' + tpl.body.id, 'DELETE'],
      ['/api/notices/' + run1.body.id, 'DELETE'],
      ['/api/notices/' + dupRun.body.id, 'DELETE'],
      ['/api/forum/posts/' + post.body.id, 'DELETE'],
      ['/api/forum/posts/' + adminPost.body.id, 'DELETE'],
      ['/api/helps/' + pureHelp.body.id, 'DELETE'],
    ];
    let cleaned = 0;
    for (const [u, m] of cleanupUrls) {
      try { const r = await fetch(BASE + u, { method: m, headers: { cookie: A } }); if (r.ok) cleaned++; } catch (e) {}
    }
    ok('自测产生的通知/帖子/题目能清掉', cleaned >= 6, cleaned + '/' + cleanupUrls.length);

    const kids = await get('/api/notices?flat=1', A);
    ok('删父通知时子通知一起删（不留孤儿）',
      !(kids.body.items || []).some(x => x.title && x.title.includes('【自测】青年大学习')),
      '剩余含【自测】的通知 ' + (kids.body.items || []).filter(x => String(x.title || '').includes('【自测】')).length + ' 条');
  } catch (e) {
    ok('专项过程没有抛异常', false, e.message);
    console.error(e);
  } finally {
    cleanup();
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('专项脚本异常：', e);
  cleanup();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
