/**
 * 2026-11-05 本轮改动回归测试
 *
 *   1. 登录页密码栏文案（标签 / 占位符 / 输入框类型）
 *   2. 数据守卫（无测试残留）+ 各列表接口可用性；不写死正式内容的条数
 *   3. 生日：管理员补 / 改 / 清空、非法日期被拒、生日榜与当天祝福同步、同学自己改
 *   4. 启动 / 隧道脚本静态校验（GBK、CRLF、新目录路径）
 *
 * 用法：node tools/regression_20261105.js
 * 依赖：Node 18+ 内置 fetch、项目自带的 better-sqlite3；服务需已在本机 8101 运行。
 * 注意：第 3 组会临时改写一位同学的生日，全部包在 try/finally 里，跑完一定恢复原值。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const ROOT = path.join(__dirname, '..');
const PROJ_DIR = ROOT;

// 跑隔离测试时，服务端用 DB_PATH 指向数据库副本；核对数据的脚本必须看同一个库，
// 否则会出现「接口写副本、断言读真库」的假失败（也避免误改真实数据）。
const db = new Database(process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
const cnt = t => db.prepare('SELECT COUNT(*) c FROM ' + t).get().c;

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function req(method, url, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body !== undefined) {
    opt.headers['Content-Type'] = 'application/json';
    opt.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + url, opt);
  let data = null;
  if ((res.headers.get('content-type') || '').includes('json')) data = await res.json();
  return { status: res.status, body: data };
}
async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = (raw || []).filter(Boolean).map(c => c.split(';')[0]).join('; ');
  return { cookie, body: await res.json(), status: res.status };
}
const bdOf = id => (db.prepare('SELECT birthday FROM users WHERE id = ?').get(id) || {}).birthday || '';

(async () => {
  console.log('\n=== 2026-11-05 本轮改动回归 ===\n' + BASE + '\n');

  /* ---------- 1. 登录页：密码栏不再叫「学号」 ---------- */
  console.log('[1] 登录页密码栏');
  const html = await (await fetch(BASE + '/login.html')).text();
  ok('标签是「密码」', /<label class="field">密码\s*<span class="req">/.test(html));
  ok('不再把密码栏标成「学号」', !/<label class="field">学号/.test(html));
  ok('输入框是密码类型（不明文）', /id="password"\s+type="password"/.test(html));
  ok('占位符改成了「请输入密码」', html.includes('placeholder="请输入密码"'));
  ok('仍讲清楚默认密码是学号', html.includes('默认密码是你的学号'));

  /* ---------- 2. 数据守卫 + 接口可用性 ----------
     2026-11-06 改：原来把「论坛 0 篇 / 作品 0 篇 / 待办 1 条 / 相册正好 148 张」
     写死成判据。同学后来自己传了论坛帖、作品、讲义，也删了国庆待办，
     这些正常改动全被判成失败。现在只查「测试垃圾有没有残留」和「接口还通不通」，
     正式内容有多少条由数据自己说了算。                                       */
  console.log('\n[2] 数据守卫与接口可用性');
  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  ok('管理员登录成功', admin.status === 200 && admin.body.user, 'HTTP ' + admin.status);
  if (!admin.body.user) throw new Error('管理员登录失败，后续用例无法执行');

  const MARK = /【测试】|【UI自测】|恶化代码|接口测试活动|自动测试|测试帖|测试文章|课后作业提交提醒|篮球赛报名/;
  const watched = [
    ['forum_posts', 'title'], ['works', 'title'], ['repos', 'name'], ['repo_files', 'path'],
    ['resources', 'title'], ['notices', 'title'], ['todos', 'title'],
    ['tb_activities', 'title'], ['tb_ideas', 'title'], ['drafts', 'title']
  ];
  const residue = [];
  for (const [t, col] of watched) {
    try {
      // 软删除的行是「已经清掉的」，不算残留；团建点子测试就靠软删除回收。
      const cols = db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
      const sel = cols.includes('status') ? `${col} v, status` : `${col} v`;
      const rows = db.prepare(`SELECT ${sel} FROM ${t}`).all();
      residue.push(...rows
        .filter(r => !('status' in r) || r.status !== 'deleted')
        .map(r => String(r.v || ''))
        .filter(v => MARK.test(v))
        .map(v => t + ':' + v));
    } catch (e) { /* 表结构变了就跳过，不误报 */ }
  }
  ok('全站没有留下带测试标记的内容', residue.length === 0,
    residue.length ? '残留：' + residue.slice(0, 3).join('、') : '');
  const notices = db.prepare('SELECT id,title FROM notices ORDER BY id').all();
  ok('演示通知（作业提醒 / 篮球赛）已删除',
    !notices.some(n => n.title.includes('课后作业提交提醒') || n.title.includes('篮球赛报名')));
  ok('网站上线公告保留', notices.some(n => n.title.includes('正式上线')));
  ok('班级相册一张没删（不少于 148 张）', cnt('gallery') >= 148, '剩 ' + cnt('gallery'));
  const ideasNormal = db.prepare("SELECT COUNT(*) c FROM tb_ideas WHERE status = 'normal'").get().c;
  // 2026-11-06 改：站长说开站预置的那 42 条示例点子「没啥用」，迁移里先归档
  // 再清掉（只删种子，同学自己贡献的一条不动）。所以这里应该剩 0 条，不是 42 条。
  ok('42 条示例点子已清空', ideasNormal === 0, '剩 ' + ideasNormal);
  const ideaApi = await req('GET', '/api/teambuilding/ideas', undefined, admin.cookie);
  ok('团建点子接口条数与库里一致',
    ideaApi.status === 200 && (ideaApi.body.items || []).length === ideasNormal,
    'HTTP ' + ideaApi.status + ' 条数 ' + (ideaApi.body.items || []).length);
  const nApi = await req('GET', '/api/notices', undefined, admin.cookie);
  ok('通知接口可用', nApi.status === 200 && Array.isArray(nApi.body.items || nApi.body),
    'HTTP ' + nApi.status);
  const tApi = await req('GET', '/api/todos', undefined, admin.cookie);
  ok('待办接口可用', tApi.status === 200 && Array.isArray(tApi.body.items || tApi.body),
    'HTTP ' + tApi.status);
  const aApi = await req('GET', '/api/teambuilding/activities', undefined, admin.cookie);
  ok('团建活动接口可用', aApi.status === 200 && Array.isArray(aApi.body.items || aApi.body),
    'HTTP ' + aApi.status);
  ok('50 个同学账号都在', cnt('users') >= 50, '剩 ' + cnt('users'));
  ok('论坛 12 个分区都在', cnt('forum_sections') >= 12, '剩 ' + cnt('forum_sections'));
  const wr = await req('GET', '/api/works', undefined, admin.cookie);
  ok('作品列表接口仍可用', wr.status === 200, 'HTTP ' + wr.status);

  /* ---------- 3. 生日：管理员补 / 同学自己改 ---------- */
  console.log('\n[3] 生日跟随同学设置');
  const target = db.prepare(
    "SELECT id,name,student_id,birthday FROM users WHERE IFNULL(birthday,'') = '' AND role = 'member' ORDER BY student_id LIMIT 1"
  ).get();
  ok('存在生日为空的同学（这条数据就是要补的）', !!target);
  if (!target) throw new Error('找不到生日为空的同学，无法验证补生日');
  const original = target.birthday || '';
  const url = '/api/admin/users/' + target.id + '/birthday';
  const meId = admin.body.user.id;
  const meOriginal = bdOf(meId);

  try {
    // 3.1 非法输入一律挡住
    for (const [bad, label] of [
      ['2008-02-30', '2 月 30 日'], ['2008/3/15', '斜杠格式'],
      ['2099-01-01', '未来年份'], ['随便填', '乱填'], ['2008-13-01', '13 月']
    ]) {
      const r = await req('PUT', url, { birthday: bad }, admin.cookie);
      ok('非法生日被拒：' + label, r.status === 400, 'HTTP ' + r.status);
    }
    ok('被拒之后库里仍是空', bdOf(target.id) === '');

    // 3.2 管理员补一个生日
    const set = await req('PUT', url, { birthday: '2008-03-15' }, admin.cookie);
    ok('管理员能帮同学补生日', set.status === 200 && set.body.user.birthday === '2008-03-15',
      'HTTP ' + set.status + ' ' + JSON.stringify(set.body));
    ok('库里存的是标准 YYYY-MM-DD', bdOf(target.id) === '2008-03-15', bdOf(target.id));

    // 3.3 单数字月日自动补零（前端 date 控件只认补零格式）
    const set2 = await req('PUT', url, { birthday: '2008-3-5' }, admin.cookie);
    ok('单数字月日自动补零', set2.status === 200 && set2.body.user.birthday === '2008-03-05',
      JSON.stringify(set2.body));

    // 3.4 生日榜立刻跟上，且不外传出生年份
    const board = await req('GET', '/api/auth/birthdays?days=366', undefined, admin.cookie);
    const hit = (board.body.items || []).find(x => x.id === target.id);
    ok('生日榜立刻出现这位同学', !!hit && hit.md === '03-05', JSON.stringify(hit));
    ok('生日榜只给月-日，不给出生年份', !!hit && !('birthday' in hit) && !('year' in hit));

    // 3.5 后台成员列表返回生日字段（前端「改生日」按钮靠它）
    const users = await req('GET', '/api/admin/users', undefined, admin.cookie);
    const u = (users.body.items || []).find(x => x.id === target.id);
    ok('后台成员列表带上了生日', !!u && u.birthday === '2008-03-05', JSON.stringify(u && u.birthday));

    // 3.6 当天祝福联动：设成今天 → 出现；改走 → 立刻撤掉
    const now = new Date();
    const p = n => String(n).padStart(2, '0');
    const todayMD = '2000-' + p(now.getMonth() + 1) + '-' + p(now.getDate());
    await req('PUT', url, { birthday: todayMD }, admin.cookie);
    const t1 = await req('GET', '/api/birthday/today', undefined, admin.cookie);
    ok('生日设成今天后，首页当天祝福出现他',
      (t1.body.items || []).some(x => x.user_id === target.id), JSON.stringify(t1.body).slice(0, 160));
    await req('PUT', url, { birthday: '2008-03-05' }, admin.cookie);
    const t2 = await req('GET', '/api/birthday/today', undefined, admin.cookie);
    ok('生日改走后，当天祝福立刻撤掉（不留脏数据）',
      !(t2.body.items || []).some(x => x.user_id === target.id));

    // 3.7 清空
    const clr = await req('PUT', url, { birthday: '' }, admin.cookie);
    ok('管理员可以清空生日', clr.status === 200 && clr.body.user.birthday === '');
    const board2 = await req('GET', '/api/auth/birthdays?days=366', undefined, admin.cookie);
    ok('清空后生日榜不再有他', !(board2.body.items || []).some(x => x.id === target.id));

    // 3.8 普通权限不能改别人生日
    const other = await login('示例同学46', 'AAA00000047');
    if (other.status === 200) {
      const deny = await req('PUT', url, { birthday: '2001-01-01' }, other.cookie);
      ok('普通同学不能改别人的生日', deny.status === 401 || deny.status === 403, 'HTTP ' + deny.status);
    }

    // 3.9 同学自己在「个人主页 → 编辑资料」改，走同一套校验
    try {
      const self = await req('PUT', '/api/auth/profile', { birthday: '2000-01-02' }, admin.cookie);
      ok('自己改生日成功（同学设置）', self.status === 200 && self.body.user.birthday === '2000-01-02',
        'HTTP ' + self.status + ' ' + JSON.stringify(self.body).slice(0, 120));
      const selfBad = await req('PUT', '/api/auth/profile', { birthday: '2000-02-30' }, admin.cookie);
      ok('自己填非法生日也被挡住', selfBad.status === 400, 'HTTP ' + selfBad.status);
      const board3 = await req('GET', '/api/auth/birthdays?days=366', undefined, admin.cookie);
      ok('自己改的生日同样进生日榜', (board3.body.items || []).some(x => x.id === meId && x.md === '01-02'));
    } finally {
      await req('PUT', '/api/auth/profile', { birthday: meOriginal }, admin.cookie);
    }
  } finally {
    // 无论中间哪一步炸了，都把测试对象的生日还原
    await req('PUT', url, { birthday: original }, admin.cookie);
    ok('测试后生日已还原成原值', bdOf(target.id) === original, bdOf(target.id));
    ok('测试后管理员自己的生日也还原了', bdOf(meId) === meOriginal, bdOf(meId));
  }

  /* ---------- 4. 项目入口 ---------- */
  // 原先这一段校验本机部署用的 启动.bat / 开隧道.bat（含本机绝对路径、cpolar 安装位置、
  // 指定 Node 路径）。那些脚本属于个人部署环境，不随仓库分发，所以这里只保留
  // 「入口文件在不在」这一条通用检查。
  console.log('\n[4] 项目入口');
  ok('项目入口 server/server.js 存在', fs.existsSync(path.join(PROJ_DIR, 'server', 'server.js')));

  db.close();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fails.length) { console.log('失败项：'); fails.forEach(f => console.log('  - ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试异常：', e);
  try { db.close(); } catch (_) { /* ignore */ }
  process.exit(1);
});
