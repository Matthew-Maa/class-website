/**
 * 2026-11-06 班级团建改版专项
 * ============================================================================
 * 站长要求：这一页不写本站自己组织的文字（只投放学习内容），
 *           并且必须先点开链接，才允许点「我已学习」。
 *
 * 覆盖：
 *   1. 未登录看不到内容
 *   2. 列表返回 opened 标记；不再有机构标签 / 说明文字
 *   3. 新增时链接必填、非法链接被挡
 *   4. 没点开就打卡 ⇒ 403，且人数没有偷偷 +1
 *   5. 点开后能打卡；刷新后仍算「点开过」；重复点不重复计数
 *   6. 管理员改链接 ⇒ opened 归零，要重新点；取消打卡不设门禁
 *   7. 越权（同学不能加 / 不能删）
 *   8. 页面与后端源码不再有政治表述、不再按机构排序
 *
 * 用法：node tools/league_gate_test.js   （BASE 环境变量可指定服务）
 * 只在 npm test 的隔离副本上跑：自建一条测试内容，跑完自己删掉。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  return {
    cookie: (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; '),
    status: res.status, body: await res.json()
  };
}
async function req(method, p, cookie, body) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + p, opt);
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('json')) { try { data = await res.json(); } catch (e) {} }
  return { status: res.status, body: data, ct };
}
const GET = (p, c) => req('GET', p, c);
const POST = (p, c, b) => req('POST', p, c, b);
const PUT = (p, c, b) => req('PUT', p, c, b);
const DEL = (p, c) => req('DELETE', p, c);

(async () => {
  console.log('\n=== 班级团建改版专项（学习内容 / 打卡门禁） ===\n' + BASE + '\n');
  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  const member = await login('示例同学46', 'AAA00000047');
  ok('管理员 / 同学都能登录', admin.status === 200 && member.status === 200,
    `admin=${admin.status} member=${member.status}`);
  if (admin.status !== 200 || member.status !== 200) {
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
    process.exit(1);
  }
  const A = admin.cookie, M = member.cookie;
  let sid = null;

  try {
    /* ---------- 1. 鉴权 ---------- */
    const anon = await GET('/api/league/studies', null);
    ok('未登录看不到学习内容（401）', anon.status === 401, 'HTTP ' + anon.status);

    /* ---------- 2. 列表内容 ---------- */
    const list = await GET('/api/league/studies', M);
    const items = (list.body && list.body.items) || [];
    ok('列表里有学习内容', items.length > 0, '条数=' + items.length);
    ok('每条都带链接（http/https）',
      items.every(x => /^https?:\/\//.test(x.url || '')));
    ok('列表返回 opened 标记（前端据此解锁按钮）',
      items.every(x => 'opened' in x));
    ok('不再返回机构标签 / 自己写的说明文字',
      items.every(x => !['党中央', '团中央', '学校团委'].includes(x.tag) && !x.summary),
      items.map(x => x.tag + '|' + (x.summary || '')).join(', '));

    /* ---------- 3. 新增校验 ---------- */
    const noUrl = await POST('/api/league/studies', A, { title: '【门禁测试】没有链接' });
    ok('新增时链接必填（400）', noUrl.status === 400, 'HTTP ' + noUrl.status);
    const badUrl = await POST('/api/league/studies', A, { title: '【门禁测试】非法', url: 'javascript:alert(1)' });
    ok('新增时非法链接被挡（400）', badUrl.status === 400, 'HTTP ' + badUrl.status);

    /* ---------- 4. 门禁：没点开不能打卡 ---------- */
    const mk = await POST('/api/league/studies', A, {
      title: '【门禁测试】学习内容', url: 'https://www.gqt.org.cn/'
    });
    sid = mk.body && mk.body.id;
    ok('管理员可新增学习内容', mk.status === 200 && !!sid, JSON.stringify(mk.body));

    const blocked = await POST('/api/league/studies/' + sid + '/read', M, {});
    ok('没点开链接就打卡 ⇒ 403', blocked.status === 403, 'HTTP ' + blocked.status);
    const afterBlocked = await GET('/api/league/studies', M);
    const row0 = (afterBlocked.body.items || []).find(x => x.id === sid);
    ok('被拒后人数没有偷偷 +1',
      !!row0 && row0.read_count === 0 && row0.read === 0, JSON.stringify(row0));

    /* ---------- 5. 点开之后才放行 ---------- */
    const open1 = await POST('/api/league/studies/' + sid + '/open', M, {});
    ok('点开链接能记下来', open1.status === 200 && open1.body.opened === 1, JSON.stringify(open1.body));
    const afterOpen = await GET('/api/league/studies', M);
    const row1 = (afterOpen.body.items || []).find(x => x.id === sid);
    ok('刷新后仍算「点开过」（不用重复点）', !!row1 && row1.opened === 1, JSON.stringify(row1));

    const r1 = await POST('/api/league/studies/' + sid + '/read', M, {});
    const r2 = await POST('/api/league/studies/' + sid + '/read', M, {});
    ok('点开后能打卡，重复点不重复计数',
      r1.body.read_count === 1 && r2.body.read_count === 1,
      `${r1.body.read_count} / ${r2.body.read_count}`);

    /* ---------- 6. 换链接要重点 ---------- */
    const ed = await PUT('/api/league/studies/' + sid, A, { url: 'https://www.xuexi.cn/' });
    ok('管理员改链接返回 url_changed=1',
      ed.status === 200 && ed.body.url_changed === 1, JSON.stringify(ed.body));
    const afterEd = await GET('/api/league/studies', M);
    const row2 = (afterEd.body.items || []).find(x => x.id === sid);
    ok('换链接后 opened 归零', !!row2 && row2.opened === 0, JSON.stringify(row2));

    const cancel = await POST('/api/league/studies/' + sid + '/read', M, { cancel: true });
    ok('取消打卡不设门禁',
      cancel.status === 200 && cancel.body.read_count === 0, JSON.stringify(cancel.body));
    const blocked2 = await POST('/api/league/studies/' + sid + '/read', M, {});
    ok('换链接后没重点就打卡 ⇒ 403', blocked2.status === 403, 'HTTP ' + blocked2.status);

    /* ---------- 7. 越权 ---------- */
    const memberAdd = await POST('/api/league/studies', M, {
      title: '【门禁测试】同学添加', url: 'https://example.com/'
    });
    ok('普通同学不能加学习内容（403）', memberAdd.status === 403, 'HTTP ' + memberAdd.status);
    const memberDel = await DEL('/api/league/studies/' + sid, M);
    ok('普通同学不能删学习内容（403）', memberDel.status === 403, 'HTTP ' + memberDel.status);

    /* ---------- 8. 页面与源码：不再有政治表述 ---------- */
    const page = fs.readFileSync(path.join(ROOT, 'public', 'league.html'), 'utf8');
    ok('页面源码不含「党中央 / 团中央 / 共青团 / 在前」',
      !/党中央|团中央|共青团|在前/.test(page));
    ok('页面源码不再有说明卡片和机构标签渲染',
      !/这里放的是官网入口|tagBadge|tag-central/.test(page));
    const route = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'league.js'), 'utf8');
    ok('后端不再按机构排序', !/CASE l\.tag/.test(route));
    ok('后端打卡接口带门禁（查打开记录 + 403）',
      /hasOpened/.test(route) && /league_opens/.test(route) && /403/.test(route));
    const dbSrc = fs.readFileSync(path.join(ROOT, 'server', 'db.js'), 'utf8');
    ok('启动时清老库旧文案的迁移已挂上', /neutralizeLeagueWording\(\);/.test(dbSrc));
    ok('清之前先归档留档', /团建旧文案-归档\.json/.test(dbSrc));
    ok('打开记录表已建', /CREATE TABLE IF NOT EXISTS league_opens/.test(dbSrc));
  } finally {
    if (sid) await DEL('/api/league/studies/' + sid, A);
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('门禁专项脚本异常：', e);
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
