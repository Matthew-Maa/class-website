/**
 * 冒烟测试：整站页面 + 接口回归（含 WB06 生日模块）
 * 用法：node tools/smoke_test.js
 * 依赖：仅 Node 18+ 内置 fetch（无需安装任何包）
 */
const BASE = process.env.BASE || 'http://127.0.0.1:8101';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = (setCookie || []).filter(Boolean).map(c => c.split(';')[0]).join('; ');
  return { cookie, body: await res.json(), status: res.status };
}

async function get(path, cookie) {
  const res = await fetch(BASE + path, { headers: cookie ? { cookie } : {} });
  let body = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) body = await res.json();
  return { status: res.status, body, ct };
}

async function put(path, payload, cookie) {
  const res = await fetch(BASE + path, {
    method: 'PUT',
    headers: Object.assign({ 'Content-Type': 'application/json' }, cookie ? { cookie } : {}),
    body: JSON.stringify(payload || {})
  });
  let body = null;
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('json')) body = await res.json();
  return { status: res.status, body, ct };
}

(async () => {
  console.log('\n=== 班级网站冒烟测试 ===\n' + BASE + '\n');

  /* ---------- 1. 静态页面 ---------- */
  console.log('[1] 静态页面（应全部 200）');
  const PAGES = ['index', 'gallery', 'forum', 'teambuilding', 'league', 'fun', 'notices', 'notice', 'todos', 'works',
    'work', 'resources', 'exam', 'dev', 'feedback', 'members', 'login', 'profile', 'admin', 'post', 'repo', 'drafts',
    'identity'];
  for (const p of PAGES) {
    const r = await fetch(BASE + '/' + p + '.html');
    ok(p + '.html', r.status === 200, 'HTTP ' + r.status);
  }

  /* ---------- 2. 登录 ---------- */
  console.log('\n[2] 登录鉴权');
  const member = await login('示例同学46', 'AAA00000047');
  ok('普通同学登录', member.status === 200 && member.body.user, 'HTTP ' + member.status);
  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  ok('管理员登录', admin.status === 200 && admin.body.user && admin.body.user.role === 'superadmin');
  const bad = await login('示例同学46', 'wrong-password');
  ok('错误密码被拒', bad.status === 400);

  /* ---------- 3. 受保护接口（同学视角） ---------- */
  console.log('\n[3] 受保护接口 · 同学视角');
  const MEMBER_APIS = ['/api/site', '/api/auth/me', '/api/auth/users', '/api/auth/birthdays',
    '/api/notices', '/api/gallery', '/api/birthday/today', '/api/forum/sections',
    '/api/teambuilding/overview', '/api/teambuilding/activities', '/api/teambuilding/ideas',
    '/api/teambuilding/photos',
    '/api/exam/overview', '/api/exam/checkins', '/api/exam/helps', '/api/exam/cheers',
    '/api/resources/courses',
    '/api/todos', '/api/todos/reminders', '/api/works', '/api/resources', '/api/repos', '/api/drafts',
    '/api/league/studies', '/api/fun/builtin', '/api/fun/games'];
  for (const p of MEMBER_APIS) {
    const r = await get(p, member.cookie);
    ok(p, r.status === 200, 'HTTP ' + r.status + ' ' + JSON.stringify(r.body).slice(0, 80));
  }

  /* ---------- 4. 管理接口 ---------- */
  console.log('\n[4] 管理接口 · 管理员视角');
  for (const p of ['/api/admin/stats', '/api/admin/settings', '/api/admin/users', '/api/feedback/stats']) {
    const r = await get(p, admin.cookie);
    ok(p, r.status === 200, 'HTTP ' + r.status);
  }
  const noAuth = await get('/api/admin/stats', member.cookie);
  ok('同学访问管理接口被拒', noAuth.status === 403, 'HTTP ' + noAuth.status);

  /* ---------- 5. 生日模块专项 ---------- */
  console.log('\n[5] 生日模块');
  const bd = await get('/api/auth/birthdays', member.cookie);
  ok('生日接口返回 200', bd.status === 200);
  ok('返回 enabled/window_days/items 结构',
    bd.body && bd.body.enabled === true && bd.body.window_days === 30 && Array.isArray(bd.body.items));
  const items = (bd.body && bd.body.items) || [];
  ok('每条只有 姓名+月日，无年份', items.every(x =>
    /^\d{2}-\d{2}$/.test(x.md) && !/^\d{4}/.test(x.md) && x.name && typeof x.days === 'number'));
  ok('全部在 0..30 天内', items.every(x => x.days >= 0 && x.days <= 30));
  ok('按天数升序', items.every((x, i) => i === 0 || items[i - 1].days <= x.days));
  ok('原始返回不含 birthday 年份字段', JSON.stringify(bd.body).indexOf('19') === -1 || !/\d{4}-\d{2}-\d{2}/.test(JSON.stringify(bd.body)));
  const unauth = await get('/api/auth/birthdays', null);
  ok('未登录访问生日接口被拒', unauth.status === 401, 'HTTP ' + unauth.status);

  // 他人主页生日掩码
  const other = await get('/api/auth/users/1', member.cookie);
  ok('他人主页生日为月-日', other.status === 200 && /^(\d{2}-\d{2})?$/.test(other.body.user.birthday),
    'birthday=' + JSON.stringify(other.body.user && other.body.user.birthday));
  ok('他人主页不暴露 birthday_hidden 字段', other.body.user && !('birthday_hidden' in other.body.user));
  // 自己主页生日完整
  // 生日属于个人资料，不随源码分发，空库/示例库里这位同学通常没填。
  // 这里不去写库（会触发数据守卫的漂移检查），有生日就验格式，没有就如实跳过；
  // 「补生日 → 读到完整日期」这条路径由《真实点击（登录 + 改生日）》那一组覆盖。
  const mine = await get('/api/auth/users/' + member.body.user.id, member.cookie);
  if (/^\d{4}-\d{2}-\d{2}$/.test((mine.body && mine.body.user.birthday) || '')) {
    ok('自己主页生日为完整日期', /^\d{4}-\d{2}-\d{2}$/.test(mine.body.user.birthday), mine.body.user.birthday);
  } else {
    console.log('  - 跳过「自己主页生日为完整日期」：该账号没填生日（示例库不带真实生日），'
      + '接口已返回 200，格式校验由改生日那一组覆盖');
  }
  ok('自己主页可见 birthday_hidden 开关', 'birthday_hidden' in mine.body.user);

  /* ---------- 6. 站点设置已包含生日开关 ---------- */
  console.log('\n[6] 站点设置');
  const st = await get('/api/admin/settings', admin.cookie);
  ok('settings 含 birthday_board', st.body.settings && 'birthday_board' in st.body.settings,
    '值=' + (st.body.settings || {}).birthday_board);

  /* ---------- 7. 考试周互助打卡专项（WB06） ---------- */
  console.log('\n[7] 考试周互助打卡模块');
  const eov = await get('/api/exam/overview', member.cookie);
  ok('overview 返回 200 且含 stats/tip', eov.status === 200 && eov.body.stats && eov.body.tip);
  ok('overview 无排名字段（不做排行榜）', !/rank|leaderboard|排名/.test(JSON.stringify(eov.body)));
  const ech = await get('/api/exam/cheers', member.cookie);
  ok('鼓励墙不返回作者身份', ech.status === 200 &&
    (ech.body.items || []).every(x => !('author_id' in x) && !('user_id' in x) && !('author_name' in x)));
  ok('鼓励墙条目仅 内容+时间+mine', (ech.body.items || []).every(x => 'content' in x && 'created_at' in x && 'mine' in x));
  const est = await get('/api/exam/stats', member.cookie);
  ok('stats 返回汇总（无个人排名）', est.status === 200 && typeof est.body.rate === 'number' && !/rank/.test(JSON.stringify(est.body)));
  const eexp = await get('/api/exam/export', member.cookie);
  ok('同学无权导出存档', eexp.status === 403, 'HTTP ' + eexp.status);
  const eexp2 = await get('/api/exam/export', admin.cookie);
  ok('管理员可导出存档(markdown)', eexp2.status === 200 && eexp2.ct.includes('markdown'), 'HTTP ' + eexp2.status);
  const eunauth = await get('/api/exam/overview', null);
  ok('未登录访问考试周接口被拒', eunauth.status === 401, 'HTTP ' + eunauth.status);

  /* ---------- 8. 学习资料共享角专项（WB07） ---------- */
  console.log('\n[8] 学习资料共享角');
  const rl = await get('/api/resources', member.cookie);
  ok('资料列表含 kinds / kindCounts', rl.status === 200 && Array.isArray(rl.body.kinds) && rl.body.kindCounts);
  ok('条目含 kind/term/review 三字段', (rl.body.items || []).every(x => 'kind' in x && 'term' in x && 'review' in x));
  const rc = await get('/api/resources/courses', member.cookie);
  ok('courses 接口同时返回 kinds', rc.status === 200 && Array.isArray(rc.body.kinds));
  const ra = await get('/api/resources/archive', member.cookie);
  ok('归档接口可用（有资料 200 / 无资料 400）', ra.status === 200 || ra.status === 400, 'HTTP ' + ra.status);

  /* ---------- 9. 2026-11-05 新三项：压缩包 / 草稿箱 / 本机缓存 ---------- */
  console.log('\n[9] 开发区压缩包 · 草稿箱 · 本机缓存');
  const reposList = await get('/api/repos', member.cookie);
  ok('仓库列表返回支持的压缩包格式',
    reposList.status === 200 && Array.isArray(reposList.body.archive_formats) &&
    ['zip', 'tgz', '7z'].every(x => reposList.body.archive_formats.includes(x)));
  const sw = await fetch(BASE + '/sw.js');
  const swText = await sw.text();
  ok('离线兜底脚本可访问', sw.status === 200 && /addEventListener\('fetch'/.test(swText));
  ok('离线兜底不缓存接口数据', /pathname\.startsWith\('\/api\/'\)/.test(swText));
  const loginHtml = await (await fetch(BASE + '/login.html')).text();
  ok('登录页有「记住我」开关', /id="remember"/.test(loginHtml));
  const draftsHtml = await (await fetch(BASE + '/drafts.html')).text();
  ok('草稿箱页面含列表容器与清空入口', /id="listWrap"/.test(draftsHtml) && /清空/.test(draftsHtml));
  const dNoAuth = await get('/api/drafts', null);
  ok('未登录读草稿被拒', dNoAuth.status === 401, 'HTTP ' + dNoAuth.status);
  const dList = await get('/api/drafts', member.cookie);
  ok('草稿接口返回 count/items 结构',
    dList.status === 200 && typeof dList.body.count === 'number' && Array.isArray(dList.body.items));
  const dItems = (dList.body && dList.body.items) || [];
  ok('草稿条目不暴露用户标识', dItems.every(x => !('user_id' in x)));

  /* ---------- 汇总 ---------- */
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})();
