/**
 * 团建设模块专项接口测试（临时脚本）
 * 用法：node tools/_tb_test.js
 */
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
let pass = 0, fail = 0;
const fails = [];
// 放到外层：万一中间某条用例抛异常，catch 里也能把已经建出来的测试内容收干净，
// 否则下一条回归脚本会把它当成「全站残留的测试垃圾」报错。
const created = { acts: [], ideas: [], photos: [] };
const COOKIE = { member: '', admin: '' };
async function cleanupAll() {
  for (const id of created.ideas) {
    try { await req('DELETE', '/api/teambuilding/ideas/' + id, undefined, COOKIE.admin); } catch (e) {}
  }
  for (const id of created.photos) {
    try { await req('DELETE', '/api/teambuilding/photos/' + id, undefined, COOKIE.admin); } catch (e) {}
  }
  for (const id of created.acts) {
    try { await req('DELETE', '/api/teambuilding/activities/' + id, undefined, COOKIE.admin); } catch (e) {}
  }
}
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function req(method, path, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(BASE + path, opt);
  let data = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) data = await res.json();
  return { status: res.status, body: data };
}
async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  return { cookie: (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; '), body: await res.json(), status: res.status };
}

(async () => {
  console.log('\n=== 团建设模块接口测试 ===\n' + BASE + '\n');

  const member = await login('示例同学46', 'AAA00000047');
  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  COOKIE.member = member.cookie; COOKIE.admin = admin.cookie;
  ok('同学登录', member.status === 200 && member.body.user, 'HTTP ' + member.status);
  ok('管理员登录', admin.status === 200 && admin.body.user.role === 'superadmin');

  /* ---------- 1. 鉴权 ---------- */
  console.log('\n[1] 鉴权');
  const anon = await req('GET', '/api/teambuilding/activities');
  ok('未登录访问被拒', anon.status === 401 || anon.status === 403, 'HTTP ' + anon.status);

  /* ---------- 2. 概览 ---------- */
  console.log('\n[2] 概览');
  const ov = await req('GET', '/api/teambuilding/overview', undefined, member.cookie);
  ok('GET /overview → 200', ov.status === 200, 'HTTP ' + ov.status);
  ok('stats 结构完整', ov.body && ov.body.stats &&
    typeof ov.body.stats.activities === 'number' && typeof ov.body.stats.open === 'number' &&
    typeof ov.body.stats.ideas === 'number' && typeof ov.body.stats.photos === 'number');
  ok('upcoming 是数组', Array.isArray(ov.body.upcoming));
  const basePhotos = (ov.body && ov.body.stats && ov.body.stats.photos) || 0;

  /* ---------- 3. 活动 ----------
     2026-11-06 改：原来依赖库里预置的「示例活动」，同学在页面上把它删掉之后整组
     就崩了。现在自己建一条测试活动当样本，跑完删掉；条数只跟「跑之前的基线」比。 */
  console.log('\n[3] 活动');
  const list0 = await req('GET', '/api/teambuilding/activities', undefined, member.cookie);
  ok('GET /activities → 200', list0.status === 200);
  const baseActs = Array.isArray(list0.body.items) ? list0.body.items.length : 0;

  const aPost = await req('POST', '/api/teambuilding/activities',
    { title: '【测试】接口测试活动（示例）', summary: 's', status: 'open', capacity: 2, location: '测试地点', budget: '0' },
    admin.cookie);
  ok('管理员发起活动 → 200', aPost.status === 200 && aPost.body.id, JSON.stringify(aPost.body));
  if (!aPost.body.id) throw new Error('建不了测试活动，后续用例无法执行');
  created.acts.push(aPost.body.id);
  const AID = aPost.body.id;

  const list = await req('GET', '/api/teambuilding/activities', undefined, member.cookie);
  ok('列表里有刚建的活动', Array.isArray(list.body.items) && list.body.items.some(x => x.id === AID));
  const seed = (list.body.items || []).find(x => x.id === AID);
  ok('活动带 signed / signup_count 字段', seed && 'signed' in seed && 'signup_count' in seed);

  const detail = await req('GET', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('GET /activities/:id → 200', detail.status === 200);
  ok('详情含 activity / signups / mine', detail.body.activity && Array.isArray(detail.body.signups) && 'mine' in detail.body);

  const mPost = await req('POST', '/api/teambuilding/activities', { title: 'X' }, member.cookie);
  ok('同学发起活动被拒（403）', mPost.status === 403, 'HTTP ' + mPost.status);

  const noTitle = await req('POST', '/api/teambuilding/activities', { title: '   ' }, admin.cookie);
  ok('空标题被拒（400）', noTitle.status === 400);

  /* ---------- 4. 报名 ---------- */
  console.log('\n[4] 报名');
  const s1 = await req('POST', `/api/teambuilding/activities/${AID}/signup`, { people: 1, note: '周六下午' }, member.cookie);
  ok('同学报名 → 200', s1.status === 200, JSON.stringify(s1.body));
  let d2 = await req('GET', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('报名后 signup_count = 1', d2.body.activity.signup_count === 1, 'got ' + d2.body.activity.signup_count);
  ok('mine 有值', d2.body.mine && d2.body.mine.people === 1);

  const s2 = await req('POST', `/api/teambuilding/activities/${AID}/signup`, { people: 2, note: '改了' }, member.cookie);
  ok('重复报名 = 更新而非新增', s2.status === 200);
  d2 = await req('GET', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('更新后仍是 1 条记录 / people=2', d2.body.activity.signup_count === 1 && d2.body.activity.people_total === 2,
    `count=${d2.body.activity.signup_count} people=${d2.body.activity.people_total}`);

  const over = await req('POST', `/api/teambuilding/activities/${AID}/signup`, { people: 3 }, admin.cookie);
  ok('超出人数上限被拒（400）', over.status === 400, 'HTTP ' + over.status + ' ' + JSON.stringify(over.body));

  const un = await req('DELETE', `/api/teambuilding/activities/${AID}/signup`, undefined, member.cookie);
  ok('取消报名 → 200', un.status === 200);
  d2 = await req('GET', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('取消后 signup_count = 0', d2.body.activity.signup_count === 0);

  /* ---------- 5. 点子库 ----------
     2026-11-06 改：站长说开站预置的 42 条示例点子「没啥用」，迁移里已经清空并
     归档到 docs/_归档/。旧的「种子 >= 42 条」「game 20 条 / spot 16 条」判据
     现在全部反过来才对；功能（贡献 / 编辑 / 点赞 / 删除）本身一条没动。 */
  console.log('\n[5] 点子库');
  const ideas = await req('GET', '/api/teambuilding/ideas', undefined, member.cookie);
  ok('GET /ideas → 200', ideas.status === 200 && Array.isArray(ideas.body.items));
  ok('42 条示例点子已清空', ideas.body.items.length === 0, 'got ' + ideas.body.items.length);
  const games = await req('GET', '/api/teambuilding/ideas?kind=game', undefined, member.cookie);
  ok('kind=game 过滤接口正常', games.status === 200 && Array.isArray(games.body.items) &&
    games.body.items.every(x => x.kind === 'game'));
  const spots = await req('GET', '/api/teambuilding/ideas?kind=spot', undefined, member.cookie);
  ok('kind=spot 过滤接口正常', spots.status === 200 && Array.isArray(spots.body.items) &&
    spots.body.items.every(x => x.kind === 'spot'));

  // 管理员先建一条，专门用来验证「普通同学不能改 / 不能删别人的点子」。
  // 以前直接拿种子 id=1 当靶子，种子清空后那个 id 已经不存在，会误判成 404。
  const aIdea = await req('POST', '/api/teambuilding/ideas',
    { kind: 'spot', title: '【测试】管理员的点子', content: 'x' }, admin.cookie);
  ok('管理员建靶子点子 → 200', aIdea.status === 200 && aIdea.body.id, JSON.stringify(aIdea.body));
  if (aIdea.body && aIdea.body.id) created.ideas.push(aIdea.body.id);
  const AIDEA = aIdea.body && aIdea.body.id;

  const iPost = await req('POST', '/api/teambuilding/ideas', { kind: 'game', title: '【测试】瞎玩', content: 'x', meta: 'y' }, member.cookie);
  ok('同学贡献点子 → 200', iPost.status === 200 && iPost.body.id);
  created.ideas.push(iPost.body.id);
  const IID = iPost.body.id;

  const iList = await req('GET', '/api/teambuilding/ideas', undefined, member.cookie);
  const iRow = (iList.body.items || []).find(x => x.id === IID);
  ok('点子带 liked / like_count', !!iRow && 'liked' in iRow && 'like_count' in iRow,
    JSON.stringify(iRow && { liked: iRow.liked, like_count: iRow.like_count }));

  const iPutOwn = await req('PUT', '/api/teambuilding/ideas/' + IID, { title: '【测试】改过' }, member.cookie);
  ok('编辑自己的点子 → 200', iPutOwn.status === 200);
  const iPutOther = await req('PUT', '/api/teambuilding/ideas/' + AIDEA, { title: 'hack' }, member.cookie);
  ok('编辑别人的点子被拒（403）', iPutOther.status === 403, 'HTTP ' + iPutOther.status);
  const iDelOther = await req('DELETE', '/api/teambuilding/ideas/' + AIDEA, undefined, member.cookie);
  ok('删除别人的点子被拒（403）', iDelOther.status === 403, 'HTTP ' + iDelOther.status);

  /* ---------- 6. 点赞 ---------- */
  console.log('\n[6] 点赞');
  const l1 = await req('POST', `/api/teambuilding/ideas/${IID}/like`, {}, member.cookie);
  ok('点赞 → liked=1 / count=1', l1.body.liked === 1 && l1.body.like_count === 1, JSON.stringify(l1.body));
  const l2 = await req('POST', `/api/teambuilding/ideas/${IID}/like`, {}, member.cookie);
  ok('再点一次 = 取消 → liked=0 / count=0', l2.body.liked === 0 && l2.body.like_count === 0, JSON.stringify(l2.body));
  const l3 = await req('POST', `/api/teambuilding/ideas/${IID}/like`, {}, admin.cookie);
  ok('另一个人点赞 → count=1', l3.body.like_count === 1);

  /* ---------- 7. 照片墙 ---------- */
  console.log('\n[7] 照片墙');
  const badUrl = await req('POST', '/api/teambuilding/photos', { url: 'https://evil.com/x.jpg' }, member.cookie);
  ok('外链地址被拒（400）', badUrl.status === 400, 'HTTP ' + badUrl.status);
  const trav = await req('POST', '/api/teambuilding/photos', { url: '/uploads/teambuilding/../../class.db' }, member.cookie);
  ok('路径穿越被拒（400）', trav.status === 400, 'HTTP ' + trav.status);
  const badAct = await req('POST', '/api/teambuilding/photos', { url: '/uploads/teambuilding/x.jpg', activity_id: 999999 }, member.cookie);
  ok('关联不存在的活动被拒（404）', badAct.status === 404, 'HTTP ' + badAct.status);

  const pPost = await req('POST', '/api/teambuilding/photos',
    { url: '/uploads/teambuilding/test-photo.jpg', caption: '【测试】', activity_id: AID }, member.cookie);
  ok('上传照片记录 → 200', pPost.status === 200 && pPost.body.id, JSON.stringify(pPost.body));
  created.photos.push(pPost.body.id);
  const plist = await req('GET', '/api/teambuilding/photos', undefined, member.cookie);
  ok('GET /photos 含新记录', plist.body.items.some(p => p.id === pPost.body.id));
  ok('照片带 uploader_name / activity_title',
    plist.body.items.find(p => p.id === pPost.body.id).uploader_name === '示例同学46');
  const pDelOther = await req('DELETE', '/api/teambuilding/photos/' + pPost.body.id, undefined, admin.cookie);
  ok('管理员可删他人照片', pDelOther.status === 200);

  /* ---------- 8. 编辑 / 删除活动 ---------- */
  console.log('\n[8] 活动编辑与删除');
  const aPut = await req('PUT', '/api/teambuilding/activities/' + AID, { status: 'done' }, admin.cookie);
  ok('管理员编辑活动 → 200', aPut.status === 200);
  const d3 = await req('GET', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('状态已改为 done', d3.body.activity.status === 'done');
  const signDone = await req('POST', `/api/teambuilding/activities/${AID}/signup`, { people: 1 }, member.cookie);
  ok('已结束的活动不能报名（400）', signDone.status === 400, 'HTTP ' + signDone.status);
  const mDel = await req('DELETE', '/api/teambuilding/activities/' + AID, undefined, member.cookie);
  ok('同学删除活动被拒（403）', mDel.status === 403, 'HTTP ' + mDel.status);

  /* ---------- 清理 ---------- */
  console.log('\n[9] 清理测试数据');
  const c1 = await req('DELETE', '/api/teambuilding/ideas/' + IID, undefined, member.cookie);
  ok('删除测试点子', c1.status === 200);
  const c2 = await req('DELETE', '/api/teambuilding/activities/' + AID, undefined, admin.cookie);
  ok('删除测试活动', c2.status === 200);
  await cleanupAll();               // 靶子点子等剩余测试内容一并收掉
  const after = await req('GET', '/api/teambuilding/overview', undefined, admin.cookie);
  ok('清理后活动数回到跑之前的基线', after.body.stats.activities === baseActs,
    'got ' + after.body.stats.activities + ' / base ' + baseActs);
  ok('清理后照片数回到跑之前的基线', after.body.stats.photos === basePhotos,
    'got ' + after.body.stats.photos + ' / base ' + basePhotos);

  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(async e => {
  console.error('测试异常：', e);
  await cleanupAll();              // 崩了也不能把测试内容留在库里
  process.exit(1);
});
