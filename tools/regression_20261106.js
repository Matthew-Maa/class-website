/**
 * 2026-11-06 八项改造专项回归
 * ============================================================================
 * 覆盖：上传上限后台可配 / 开发区自动语言识别 / 报名附件与编辑 / 班级团建拆分 /
 *       人员管理身份标签 / 休闲区 / 点子库清空 / 开发区 GitHub 链接。
 *
 * 用法：node tools/regression_20261106.js   （BASE 环境变量可指定服务）
 * 只在本轮自测的隔离副本上跑：会新建仓库、报名、学习内容、小游戏，跑完自己删干净。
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
  return { cookie: (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; '), status: res.status, body: await res.json() };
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

/** 造一个真 zip（内含 py / js / java），验证「传包 → 自动出语言标签」 */
async function uploadZip(cookie, name, entries) {
  let AdmZip;
  try { AdmZip = require('adm-zip'); } catch (e) { return null; }
  const z = new AdmZip();
  for (const [p, content] of Object.entries(entries)) z.addFile(p, Buffer.from(content, 'utf8'));
  const fd = new FormData();
  fd.append('file', new Blob([z.toBuffer()], { type: 'application/zip' }), name);
  fd.append('name', '【测试】多语言包');
  const res = await fetch(BASE + '/api/repos/from-archive', { method: 'POST', headers: { cookie }, body: fd });
  let d = {}; try { d = await res.json(); } catch (e) {}
  return { status: res.status, body: d };
}

(async () => {
  console.log('\n=== 2026-11-06 八项改造专项回归 ===\n' + BASE + '\n');
  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  const member = await login('示例同学46', 'AAA00000047');
  ok('管理员/同学都能登录', admin.status === 200 && member.status === 200,
    `admin=${admin.status} member=${member.status}`);
  if (admin.status !== 200 || member.status !== 200) {
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==='); process.exit(1);
  }
  const A = admin.cookie, M = member.cookie;
  const made = { repos: [], signups: [], studies: [], games: [] };

  try {
    /* ---------------- 1. 上传上限后台可配 ---------------- */
    console.log('\n[1] 上传上限：站长后台可改、立刻生效');
    const site0 = await GET('/api/site', A);
    const L0 = (site0.body && site0.body.limits) || {};
    ok('/api/site 返回 limits 四字段',
      ['archive_max_mb', 'game_max_mb', 'min_mb', 'max_mb'].every(k => k in L0), JSON.stringify(L0));
    ok('默认值 200MB、范围 10~2048',
      L0.archive_max_mb === 200 && L0.game_max_mb === 200 && L0.min_mb === 10 && L0.max_mb === 2048,
      JSON.stringify(L0));
    const set = await PUT('/api/admin/settings', A, {
      archive_max_mb: 256, game_max_mb: 128, site_name: (site0.body.settings || {}).site_name || '班级空间'
    });
    ok('后台保存 256 / 128 成功', set.status === 200, 'HTTP ' + set.status);
    const site1 = await GET('/api/site', A);
    const reposL = await GET('/api/repos', A);
    const gamesL = await GET('/api/fun/games', A);
    ok('改完不用重启：/api/site 立刻是 256 / 128',
      site1.body.limits.archive_max_mb === 256 && site1.body.limits.game_max_mb === 128,
      JSON.stringify(site1.body.limits));
    ok('开发区列表同步显示新上限', reposL.body.archive_max_mb === 256, String(reposL.body.archive_max_mb));
    ok('休闲区列表同步显示新上限', gamesL.body.game_max_mb === 128, String(gamesL.body.game_max_mb));
    for (const [k, v] of [['archive_max_mb', 5], ['archive_max_mb', 3000], ['game_max_mb', 'abc']]) {
      const r = await PUT('/api/admin/settings', A, { [k]: v });
      ok('非法上限 ' + k + '=' + v + ' 被拒', r.status === 400, 'HTTP ' + r.status);
    }
    // 还原成本轮默认值，别把副本（以及后续的测试）留在奇怪的配置上
    await PUT('/api/admin/settings', A, { archive_max_mb: L0.archive_max_mb || 200, game_max_mb: L0.game_max_mb || 200 });
    const site2 = await GET('/api/site', A);
    ok('改回默认值生效', site2.body.limits.archive_max_mb === (L0.archive_max_mb || 200));

    /* ---------------- 2. 自动语言识别 ---------------- */
    console.log('\n[2] 开发区：按文件自动认语言（.js 不是 Java）');
    const LANG = require(path.join(ROOT, 'server', 'languages'));
    const det = LANG.detectLanguages(['a/main.py', 'web/app.js', 'src/Main.java']);
    ok('纯函数：py/js/java 三种都认出',
      ['Python', 'JavaScript', 'Java'].every(x => det.includes(x)), det.join(','));
    ok('纯函数：.js 不会被当成 Java',
      LANG.detectLanguages(['only.js']).join() === 'JavaScript', LANG.detectLanguages(['only.js']).join());
    ok('纯函数：node_modules / README 不算语言',
      LANG.detectLanguages(['node_modules/x/a.py', 'README.md']).length === 0);
    ok('纯函数：手动补充标签会合入',
      LANG.detectLanguages(['a.py'], 'C++').includes('C++'));

    const r1 = await POST('/api/repos', A, {
      name: '【测试】多语言仓库', description: '回归用',
      files: [
        { path: 'main.py', content: 'print(1)' },
        { path: 'web/app.js', content: 'console.log(1)' },
        { path: 'src/Main.java', content: 'class Main {}' }
      ]
    });
    ok('手动建仓库成功', r1.status === 200 && r1.body.id, JSON.stringify(r1.body));
    if (r1.body && r1.body.id) made.repos.push(r1.body.id);
    ok('新建返回三语言标签',
      r1.body && ['Python', 'JavaScript', 'Java'].every(x => (r1.body.languages || []).includes(x)),
      JSON.stringify(r1.body && r1.body.languages));
    const d1 = await GET('/api/repos/' + r1.body.id, A);
    ok('详情页返回 languages 数组',
      d1.body && d1.body.repo && ['Python', 'JavaScript', 'Java'].every(x => (d1.body.repo.languages || []).includes(x)),
      JSON.stringify(d1.body && d1.body.repo && d1.body.repo.languages));
    const list1 = await GET('/api/repos', A);
    const row1 = (list1.body.items || []).find(x => String(x.id) === String(r1.body.id));
    ok('列表项也带 languages', row1 && row1.languages && row1.languages.length === 3,
      JSON.stringify(row1 && row1.languages));
    ok('全局语言下拉含三种',
      ['Python', 'JavaScript', 'Java'].every(x => (list1.body.languages || []).includes(x)));
    const filtered = await GET('/api/repos?language=JavaScript', A);
    ok('按 JavaScript 筛选能命中该仓库',
      (filtered.body.items || []).some(x => String(x.id) === String(r1.body.id)));
    const javaOnly = await GET('/api/repos?language=Kotlin', A);
    ok('筛选不存在的语言不会误命中',
      !(javaOnly.body.items || []).some(x => String(x.id) === String(r1.body.id)));
    // 删掉 java 文件后应立刻重算
    const javaFile = ((d1.body && d1.body.repo && d1.body.repo.files) || []).find(f => f.path.endsWith('.java'));
    if (javaFile) {
      const delF = await DEL(`/api/repos/${r1.body.id}/files/${javaFile.id}`, A);
      ok('删掉 .java 文件后语言重算，不再有 Java',
        delF.status === 200 && !(delF.body.languages || []).includes('Java'),
        JSON.stringify(delF.body && delF.body.languages));
    } else ok('删掉 .java 文件后语言重算', false, '没找到 java 文件');

    const z = await uploadZip(A, 'langs.zip', {
      'src/main.py': 'print(1)', 'web/app.js': 'console.log(1)', 'Foo.java': 'class Foo {}'
    });
    ok('压缩包上传成功', z && z.status === 200 && z.body.id, JSON.stringify(z && z.body));
    if (z && z.body && z.body.id) made.repos.push(z.body.id);
    ok('压缩包里 .py/.js/.java 自动出三个标签',
      z && z.body && ['Python', 'JavaScript', 'Java'].every(x => (z.body.languages || []).includes(x)),
      JSON.stringify(z && z.body && z.body.languages));

    /* ---------------- 3. GitHub 链接 ---------------- */
    console.log('\n[3] 开发区：只贴一个 GitHub 链接也能建仓库');
    const ghOK = 'https://github.com/torvalds/linux';
    const g1 = await POST('/api/repos', A, {
      name: '【测试】GitHub 链接仓库', description: '回归用', github_url: ghOK, files: []
    });
    ok('合法 GitHub 链接 + 0 个文件可建仓库', g1.status === 200 && g1.body.id, JSON.stringify(g1.body));
    if (g1.body && g1.body.id) made.repos.push(g1.body.id);
    const gd = await GET('/api/repos/' + (g1.body && g1.body.id), A);
    ok('详情返回规范化 github_url', gd.body.repo && gd.body.repo.github_url === ghOK,
      String(gd.body && gd.body.repo && gd.body.repo.github_url));
    ok('详情文件数为 0 也不报错（纯外链仓库）', gd.body.repo && gd.body.repo.files.length === 0);
    const gl = await GET('/api/repos', A);
    const grow = (gl.body.items || []).find(x => String(x.id) === String(g1.body && g1.body.id));
    ok('列表项带 github_url（卡片能显示入口）', grow && grow.github_url === ghOK);
    const badUrls = [
      'javascript:alert(1)', 'https://github.com.evil.com/a/b', 'http://github.com/a/b',
      'https://github.com/onlyone', 'https://evil.com/a/b', 'https://github.com/a/b@evil.com'
    ];
    for (const u of badUrls) {
      const r = await POST('/api/repos', A, { name: '【测试】非法链接', github_url: u, files: [] });
      ok('挡掉非法链接 ' + u.slice(0, 42), r.status === 400, 'HTTP ' + r.status);
    }
    const gh2 = await PUT('/api/repos/' + (g1.body && g1.body.id), A, { github_url: 'https://www.github.com/a/b.git' });
    ok('编辑时能改成 www / .git 形式并规范化',
      gh2.status === 200, 'HTTP ' + gh2.status);
    const gd2 = await GET('/api/repos/' + (g1.body && g1.body.id), A);
    ok('规范化后是 https://github.com/a/b',
      gd2.body.repo && gd2.body.repo.github_url === 'https://github.com/a/b',
      String(gd2.body && gd2.body.repo && gd2.body.repo.github_url));
    const noRight = await PUT('/api/repos/' + (g1.body && g1.body.id), M, { github_url: ghOK });
    ok('普通同学不能改别人的仓库', noRight.status === 403, 'HTTP ' + noRight.status);
    const badEdit = await PUT('/api/repos/' + (g1.body && g1.body.id), A, { github_url: 'javascript:alert(1)' });
    ok('编辑时非法链接也被挡', badEdit.status === 400, 'HTTP ' + badEdit.status);
    const clearGh = await PUT('/api/repos/' + (g1.body && g1.body.id), A, { github_url: '' });
    ok('留空保存可移除链接', clearGh.status === 200);
    const gd3 = await GET('/api/repos/' + (g1.body && g1.body.id), A);
    ok('移除后 github_url 为空', gd3.body.repo && gd3.body.repo.github_url === '');

    /* ---------------- 4. 报名附件 + 编辑 ---------------- */
    console.log('\n[4] 报名：和代办一样能挂链接/二维码，还能编辑');
    const s1 = await POST('/api/todos/signups', A, {
      title: '【测试】带附件的报名', description: '回归用', deadline: '2027-12-31 23:59',
      max_people: 10, link_url: 'https://example.com/form', link_title: '点我填表',
      qr_url: '/uploads/todo_qr/regression-test.png'
    });
    ok('新建报名带链接 + 二维码成功', s1.status === 200 && s1.body.id, JSON.stringify(s1.body));
    if (s1.body && s1.body.id) made.signups.push(s1.body.id);
    const sl = await GET('/api/todos/signups/list', A);
    const srow = (sl.body.items || []).find(x => String(x.id) === String(s1.body && s1.body.id));
    ok('报名列表返回 link_url / link_title / qr_url',
      srow && srow.link_url && srow.link_title === '点我填表' && srow.qr_url,
      JSON.stringify(srow && { l: srow.link_url, t: srow.link_title, q: srow.qr_url }));
    // 关键回归：前端会把 allow_ignore 一起带过来，报名表没有这一列，旧代码会 SQL 报错
    const su = await PUT('/api/todos/signups/' + (s1.body && s1.body.id), A, {
      title: '【测试】带附件的报名（已改）', allow_ignore: 1,
      link_url: 'https://example.com/new', link_title: '新入口'
    });
    ok('编辑报名带 allow_ignore 不触发 no such column', su.status === 200, 'HTTP ' + su.status + ' ' + JSON.stringify(su.body));
    const sd = await GET('/api/todos/signups/' + (s1.body && s1.body.id), A);
    ok('编辑后标题与链接都更新',
      sd.body.item && /已改/.test(sd.body.item.title) && /\/new/.test(sd.body.item.link_url || ''),
      JSON.stringify(sd.body && sd.body.item && { t: sd.body.item.title, l: sd.body.item.link_url }));
    const badLink = await POST('/api/todos/signups', A, { title: '【测试】非法链接', link_url: 'javascript:alert(1)' });
    ok('报名非法链接被挡', badLink.status === 400, 'HTTP ' + badLink.status);
    const noAuthS = await POST('/api/todos/signups', M, { title: '【测试】同学不能发' });
    ok('普通同学不能发布报名', noAuthS.status === 403, 'HTTP ' + noAuthS.status);

    /* ---------------- 5. 班级团建：只投放学习内容 + 点开链接后才能打卡 ---------------- */
    console.log('\n[5] 班级团建：只投放学习内容 + 点开链接后才能打卡');
    const st = await GET('/api/league/studies', A);
    const studies = (st.body && st.body.items) || [];
    ok('团建学习内容至少两条', studies.length >= 2, '条数=' + studies.length);
    ok('每条都带学习内容链接（http/https）',
      studies.every(x => /^https?:\/\//.test(x.url || '')));
    ok('每条含 read_count / read / opened 字段',
      studies.every(x => 'read_count' in x && 'read' in x && 'opened' in x));
    ok('页面数据里不再有机构标签和自己写的说明文字',
      studies.every(x => !['党中央', '团中央', '学校团委'].includes(x.tag) && !x.summary),
      studies.map(x => x.tag + '|' + (x.summary || '')).join(', '));
    const noAuthL = await POST('/api/league/studies', M, { title: '【测试】同学添加' });
    ok('普通同学不能添加学习内容', noAuthL.status === 403, 'HTTP ' + noAuthL.status);
    const badUrl = await POST('/api/league/studies', A, { title: '【测试】非法', url: 'javascript:alert(1)' });
    ok('学习内容非法链接被挡', badUrl.status === 400, 'HTTP ' + badUrl.status);
    const noUrl = await POST('/api/league/studies', A, { title: '【测试】没有链接' });
    ok('没有链接的学习内容不让加', noUrl.status === 400, 'HTTP ' + noUrl.status);
    const ns = await POST('/api/league/studies', A, {
      title: '【测试】学习条目', source: '回归', url: 'https://www.gqt.org.cn/'
    });
    ok('管理员可新增学习内容', ns.status === 200 && ns.body.id, JSON.stringify(ns.body));
    if (ns.body && ns.body.id) made.studies.push(ns.body.id);
    const SID = ns.body.id;

    // 门禁：没点开链接就打卡 ⇒ 拒绝；点开之后才放行
    const gate = await POST('/api/league/studies/' + SID + '/read', M, {});
    ok('没点开链接时打卡被拒（403）', gate.status === 403, 'HTTP ' + gate.status);
    const op = await POST('/api/league/studies/' + SID + '/open', M, {});
    ok('点开链接会记下来', op.status === 200 && op.body.opened === 1, JSON.stringify(op.body));
    const opAnon = await POST('/api/league/studies/' + SID + '/open', null, {});
    ok('未登录不能上报打开记录', opAnon.status === 401, 'HTTP ' + opAnon.status);
    const read1 = await POST('/api/league/studies/' + SID + '/read', M, {});
    const read2 = await POST('/api/league/studies/' + SID + '/read', M, {});
    ok('点开之后能打卡，重复点不重复计数',
      read1.body.read_count === 1 && read2.body.read_count === 1,
      `${read1.body.read_count} / ${read2.body.read_count}`);
    const ed = await PUT('/api/league/studies/' + SID, A, { title: '【测试】学习条目（已改）' });
    ok('管理员可编辑学习内容', ed.status === 200);
    const edUrl = await PUT('/api/league/studies/' + SID, A, { url: 'https://www.xuexi.cn/' });
    ok('管理员改链接后返回 url_changed=1',
      edUrl.status === 200 && edUrl.body.url_changed === 1, JSON.stringify(edUrl.body));
    const unread = await POST('/api/league/studies/' + SID + '/read', M, { cancel: true });
    ok('取消打卡后计数回到 0（取消不设门禁）', unread.body.read_count === 0, String(unread.body.read_count));
    const gate2 = await POST('/api/league/studies/' + SID + '/read', M, {});
    ok('换了链接要重新点开才能打卡', gate2.status === 403, 'HTTP ' + gate2.status);
    const ideas = await GET('/api/teambuilding/ideas', A);
    ok('42 条点子库示例已清空', (ideas.body.items || []).length === 0,
      '条数=' + ((ideas.body.items || []).length));
    const arcPath = path.join(ROOT, 'docs', '_归档', '点子库示例数据-归档.json');
    let arc = null;
    try { arc = JSON.parse(fs.readFileSync(arcPath, 'utf8')); } catch (e) {}
    // 归档文件是 { archived_at, reason, ideas, likes }，正文在 ideas 里，不是 items
    const arcRows = arc ? (Array.isArray(arc) ? arc : (arc.ideas || arc.items || [])) : [];
    // docs/_归档 是作者本机的一次性迁移留档，不随源码分发；没有这份文件时这条无从判起，如实跳过。
    if (fs.existsSync(arcPath)) {
      ok('清空前已归档留档（42 条）', arcRows.length === 42, '归档条数=' + arcRows.length);
    } else {
      console.log('  - 跳过「清空前已归档留档」：本仓库不带 docs/_归档（历史迁移留档不随源码分发）');
    }
    const nav = fs.readFileSync(path.join(ROOT, 'public', 'js', 'common.js'), 'utf8');
    // 判据按 key 而不是中文标签：导航文字调整过（2026-11-11 缩短过长的名字），
    // 但"活动 / 团建 / 休闲区是三个独立入口"这个事实不变。
    ok('导航里 活动 / 团建 / 休闲区 是三个独立入口',
      /key: 'teambuilding'/.test(nav) && /key: 'league'/.test(nav) && /key: 'fun'/.test(nav));

    /* ---------------- 6. 休闲区 ---------------- */
    console.log('\n[6] 休闲区：每日抽一抽已删 + 内置小游戏 + 自建游戏库');
    const BUILTIN = require(path.join(ROOT, 'server', 'builtin_games.js'));
    const bi = await GET('/api/fun/builtin', M);
    ok('内置游戏清单能取到', bi.status === 200 && Array.isArray(bi.body && bi.body.items),
      JSON.stringify(bi.body).slice(0, 120));
    const items = (bi.body && bi.body.items) || [];
    ok('内置 6 个小游戏，与代码清单逐条一致',
      items.length === 6 && items.length === BUILTIN.BUILTIN_GAMES.length
        && items.every((x, i) => x.slug === BUILTIN.BUILTIN_GAMES[i].slug),
      '个数=' + items.length);
    ok('每个游戏都有 名称 / 玩法 / 出处 / 许可 / 地址',
      items.every(x => x.slug && x.title && x.howto && x.source && x.license && x.url));
    ok('游戏地址只指向本站 /games/<slug>/index.html',
      items.every(x => BUILTIN.gameUrl(x.slug) === x.url && /^\/games\/[a-z0-9]+\/index\.html$/.test(x.url)));
    ok('出处都是 github.com 仓库页',
      items.every(x => /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(x.source)));
    ok('许可证明示（全部 MIT）', items.every(x => x.license === 'MIT'));
    const gamePage = await GET('/games/2048/index.html', M);
    ok('登录态能打开内置游戏页面', gamePage.status === 200 && /html/.test(gamePage.ct),
      'HTTP ' + gamePage.status + ' ' + gamePage.ct);

    // 「每日抽一抽」按站长要求整体删除：接口、前端、文案都不许留
    const day1 = await GET('/api/fun/daily', M);
    ok('GET /api/fun/daily 已下线', day1.status === 404, 'HTTP ' + day1.status);
    const roll = await POST('/api/fun/roll', M, { kind: 'pig' });
    ok('POST /api/fun/roll 已下线', roll.status === 404, 'HTTP ' + roll.status);
    const funHtml = fs.readFileSync(path.join(ROOT, 'public', 'fun.html'), 'utf8');
    ok('休闲区页面不再有每日抽一抽 / 换一个 / 塔罗 / 猪猪',
      !/每日抽一抽|data-roll|塔罗|猪猪|抽签/.test(funHtml));
    const funJs = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'fun.js'), 'utf8');
    ok('后端不再有卡池与抽签接口',
      !/'\/daily'|'\/roll'|makeResult|POOLS/.test(funJs));

    // 「默契挑战」是站长自己加的入口，可能被删（真库里已软删）。
    // 所以判据改成：**有就验端口探测，没有就自己建一个临时的验**，不能因为用户删了就报红。
    const gm = await GET('/api/fun/games', M);
    let preset = (gm.body.items || []).find(x => x.kind === 'port' && x.port === 8106);

    // 端口探测功能本身必须可用：没有现成入口就临时建一个来验
    if (!preset) {
      const tmp = await POST('/api/fun/games', A, { title: '【测试】端口探测验证', kind: 'port', port: 8106 });
      if (tmp.status === 200 && tmp.body && tmp.body.id) {
        preset = { id: tmp.body.id, temp: true };
      }
    }
    ok('端口类小游戏入口存在或能建（用于验端口探测）', !!preset,
      JSON.stringify((gm.body.items || []).map(x => [x.title, x.kind, x.port])));
    if (preset) {
      const ping = await GET('/api/fun/games/' + preset.id + '/ping', M);
      ok('端口探测返回 online 布尔值', typeof (ping.body && ping.body.online) === 'boolean');
      // 临时建的那条用完删掉，别在库里留垃圾
      if (preset.temp) { try { await DEL('/api/fun/games/' + preset.id, A); } catch (e) {} }
    } else ok('端口探测返回 online 布尔值', false, '没能建出端口类入口');
    const noAuthG = await POST('/api/fun/games', M, { title: '【测试】同学添加', kind: 'link', url: 'https://example.com' });
    ok('普通同学不能添加小游戏', noAuthG.status === 403, 'HTTP ' + noAuthG.status);
    const badPort = await POST('/api/fun/games', A, { title: '【测试】坏端口', kind: 'port', port: 99999 });
    ok('非法端口被拒', badPort.status === 400, 'HTTP ' + badPort.status);
    const badGameUrl = await POST('/api/fun/games', A, { title: '【测试】坏链接', kind: 'link', url: 'javascript:alert(1)' });
    ok('非法游戏链接被挡', badGameUrl.status === 400, 'HTTP ' + badGameUrl.status);
    const ng = await POST('/api/fun/games', A, {
      title: '【测试】链接游戏', kind: 'link', url: 'https://example.com/game', description: '回归用'
    });
    ok('管理员可登记链接游戏', ng.status === 200 && ng.body.id, JSON.stringify(ng.body));
    if (ng.body && ng.body.id) made.games.push(ng.body.id);
    const rmG = await DEL('/api/fun/games/' + ng.body.id, A);
    ok('可删除小游戏（软删除）', rmG.status === 200);
    const gl2 = await GET('/api/fun/games', M);
    ok('删除后不再出现在列表', !(gl2.body.items || []).some(x => String(x.id) === String(ng.body.id)));

    /* ---------------- 7. 人员管理身份标签 ---------------- */
    console.log('\n[7] 后台人员管理：一眼看出普通成员 / 管理员');
    const users = await GET('/api/admin/users', A);
    ok('成员接口返回 role 字段',
      (users.body.items || []).length > 0 && users.body.items.every(u => 'role' in u));
    ok('common.js 的 badgeRole 给普通成员打「普通成员」',
      /return '<span class="badge">普通成员<\/span>'/.test(nav), '未找到普通成员徽章');
    const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
    ok('人员表有「身份」列与三档徽章',
      /<th>身份<\/th>/.test(adminHtml) && /站长/.test(adminHtml) && /管理员/.test(adminHtml) && /同学/.test(adminHtml));

    /* ---------------- 8. 前端页面与文案 ---------------- */
    console.log('\n[8] 新页面 / 弹窗宽度 / 限额设置入口');
    for (const p of ['league', 'fun']) {
      const r = await fetch(BASE + '/' + p + '.html');
      ok(p + '.html 可访问', r.status === 200, 'HTTP ' + r.status);
    }
    const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
    ok('首页有班级团建 / 休闲区入口',
      /league\.html/.test(index) && /fun\.html/.test(index));
    const todos = fs.readFileSync(path.join(ROOT, 'public', 'todos.html'), 'utf8');
    ok('报名弹窗与代办同宽（modal-lg）',
      /function editSignup\([\s\S]{0,400}size: 'modal-lg'/.test(todos));
    ok('报名弹窗有活动链接 / 二维码 / 编辑入口',
      /id="g_link"/.test(todos) && /id="g_qrfile"/.test(todos) && /data-edit="\$\{s\.id\}"/.test(todos));
    const dev = fs.readFileSync(path.join(ROOT, 'public', 'dev.html'), 'utf8');
    ok('开发区有 GitHub 链接入口 + 动态上限占位',
      /id="r_github"/.test(dev) && /id="saveGithub"/.test(dev) && /id="r_maxmb"/.test(dev));
    ok('开发区列表展示多语言标签与 GitHub 标记',
      /x\.languages/.test(dev) && /GitHub/.test(dev));
    const repo = fs.readFileSync(path.join(ROOT, 'public', 'repo.html'), 'utf8');
    ok('仓库详情有 GitHub 打开按钮 + 编辑字段',
      /在 GitHub 打开/.test(repo) && /id="rg"/.test(repo));
    ok('后台设置页有两个上传上限输入框',
      /id="s_archive"/.test(adminHtml) && /id="s_game"/.test(adminHtml));
  } catch (e) {
    ok('回归脚本执行过程无异常', false, e.stack || e.message);
  } finally {
    /* ---------------- 清理：所有测试数据自己删干净 ---------------- */
    for (const id of made.repos) { try { await DEL('/api/repos/' + id, A); } catch (e) {} }
    for (const id of made.signups) { try { await DEL('/api/todos/signups/' + id, A); } catch (e) {} }
    for (const id of made.studies) { try { await DEL('/api/league/studies/' + id, A); } catch (e) {} }
    for (const id of made.games) { try { await DEL('/api/fun/games/' + id, A); } catch (e) {} }
    console.log(`\n  清理：仓库 ${made.repos.length} / 报名 ${made.signups.length} / 学习条目 ${made.studies.length} / 小游戏 ${made.games.length}`);
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})();
