/**
 * 后台「手动添加 / 删除成员」专项（2026-11-10 班会前补）
 * ============================================================================
 * 站长问：「是否允许手动添加和删除成员？」——代码里本来就有：
 *   添加：POST /api/admin/users（管理员）+ POST /api/admin/users/import（批量导入）
 *   删除：DELETE /api/admin/users/:id（仅站长，不能删自己，连带清理内容）
 * 但原来的 731 项自测没真跑过这条完整路径，等于只看了代码没按过按钮。
 * 这组在隔离副本上真发请求：加一个人 → 登录 → 改名 → 越权被挡 → 删掉 → 人数回原样。
 *
 * 用法：node tools/admin_crud_test.js  （BASE 可指定；只在 npm test 隔离副本上跑）
 * 无论成功失败，finally 都会把本次建的测试成员删干净，绝不留在库里。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
let BASE = process.env.BASE || '';
let child = null, sandbox = null;

/**
 * 没有 BASE 就自己起一个隔离实例（真库只读副本）。
 * 2026-11-11 加：这一组以前只能寄生于 run_all 的 8102，
 * 一旦那一轮里别的组把登录失败计数打满，这里就会拿正确口令也登不上。
 */
async function startOwnIfNeeded() {
  if (BASE) return;
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  sandbox = path.join(ROOT, '_admin_sandbox');
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, 'uploads'), { recursive: true });
  const testDb = path.join(sandbox, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();
  const db = new Database(testDb);
  const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get('示例站长');
  const pw = process.env.TEST_ADMIN_PASS || 'devtest';
  if (u) {
    db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE name = ?')
      .run(crypto.scryptSync(pw, u.password_salt, 64).toString('hex'), u.password_salt, '示例站长');
  }
  db.close();
  const PORT = process.env.ADMIN_PORT || '8121';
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
  throw new Error('隔离实例没起来');
}
function cleanupAll() {
  if (child) { try { child.kill(); } catch (e) {} }
  if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} }
}
const ROOT = path.join(__dirname, '..');
const ADMIN = process.env.WB_TEST_USER || '示例站长';
const PWS = [(process.env.TEST_ADMIN_PASS || 'devtest'), (process.env.TEST_ADMIN_PASS || 'devtest')]
  .filter((v, i, a) => a.indexOf(v) === i);

const TAG = 'WBCRUD' + String(Date.now()).slice(-8);
const S1 = TAG + 'A', S2 = TAG + 'B', S3 = TAG + 'C';
const N1 = '【自测】临时同学A', N1B = '【自测】改过名', N2 = '【自测】导入B', N3 = '【自测】导入C';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}

async function raw(p, opt = {}) {
  const r = await fetch(BASE + p, { signal: AbortSignal.timeout(15000), ...opt });
  let text = '';
  try { text = await r.text(); } catch (e) {}
  let body = null;
  try { body = JSON.parse(text); } catch (e) {}
  const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [r.headers.get('set-cookie')];
  return {
    status: r.status, h: r.headers, text, body,
    cookie: (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; ')
  };
}
function login(name, password) {
  return raw('/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
}
function send(p, body, cookie, method = 'POST') {
  return raw(p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
}
const list = cookie => raw('/api/admin/users', { headers: cookie ? { cookie } : {} });

(async () => {
  try { await startOwnIfNeeded(); } catch (e) { console.log('隔离实例启动失败：' + e.message); }
  console.log('\n=== 后台手动增删成员专项 ===\n' + BASE + '\n');

  /* ---------- 源码级：按钮真的绑了事件、接口真的挂了权限 ---------- */
  const html = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const srv = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'admin.js'), 'utf8');
  ok('页面上有「＋ 添加成员」按钮', html.includes('id="addBtn"') && html.includes('＋ 添加成员'));
  ok('「添加成员」按钮绑定了处理函数', /#addBtn'\)\.onclick\s*=\s*addUser/.test(html));
  ok('页面上有「批量导入名单」按钮', html.includes('id="importBtn"') && /#importBtn'\)\.onclick\s*=\s*importUsers/.test(html));
  // 按钮写在模板字符串里，中间隔着反引号，别用一条正则硬跨；看它前后一段上下文就行
  const delIdx = html.indexOf('data-del=');
  const delCtx = delIdx >= 0 ? html.slice(Math.max(0, delIdx - 240), delIdx + 90) : '';
  ok('页面上有「删除」按钮，且只对站长显示',
    delIdx >= 0 && /isSuper\(\)/.test(delCtx) && /u\.role\s*!==\s*'superadmin'/.test(delCtx));
  ok('删除按钮点了真会调删除接口', /API\.del\('\/admin\/users\/'\s*\+\s*b\.dataset\.del\)/.test(html));
  ok('新增成员接口要求管理员登录', /router\.post\('\/users',\s*auth\.requireAdmin/.test(srv));
  ok('删除成员接口只放给站长', /router\.delete\('\/users\/:id',\s*auth\.requireSuperAdmin/.test(srv));
  ok('删除接口禁止删掉自己', /不能删除自己/.test(srv));

  /* ---------- 真发请求 ---------- */
  let PW = null, A = '';
  for (const p of PWS) {
    const r = await login(ADMIN, p);
    if (r.status === 200) { PW = p; A = r.cookie; break; }
  }
  ok('站长能登录（后面所有操作都用它）', !!PW, '试过 ' + PWS.length + ' 个口令');
  if (!PW) {
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
    process.exit(1);
  }

  const before = await list(A);
  ok('后台人员列表能打开', before.status === 200, 'HTTP ' + before.status);
  const baseCount = (before.body && before.body.items || []).length;
  const me = (before.body && before.body.items || []).find(u => u.name === ADMIN);
  ok('列表里找得到站长本人', !!me);

  let created = null;
  try {
    const add = await send('/api/admin/users', { name: N1, student_id: S1, role: 'member' }, A);
    ok('手动添加一个成员成功', add.status === 200 && !!(add.body && add.body.ok), 'HTTP ' + add.status);
    created = add.body && add.body.id;

    const afterAdd = await list(A);
    const u1 = (afterAdd.body && afterAdd.body.items || []).find(u => u.student_id === S1);
    ok('新成员立刻出现在人员列表里', !!u1);
    ok('新成员默认身份是同学', !!u1 && u1.role === 'member', u1 && u1.role);
    ok('人数比添加前多 1', (afterAdd.body && afterAdd.body.items || []).length === baseCount + 1);

    const li = await login(N1, S1);
    ok('新成员用学号当初始密码能登录', li.status === 200, 'HTTP ' + li.status);
    const C = li.cookie;

    const dup = await send('/api/admin/users', { name: N1, student_id: S1, role: 'member' }, A);
    ok('学号重复时不允许再添加', dup.status === 400, 'HTTP ' + dup.status);

    ok('普通成员看不到人员列表', (await list(C)).status === 403);
    ok('普通成员不能添加成员', (await send('/api/admin/users', { name: '冒名', student_id: TAG + 'X' }, C)).status === 403);
    ok('普通成员不能删除成员', (await send('/api/admin/users/' + created, undefined, C, 'DELETE')).status === 403);

    const rename = await send('/api/admin/users/' + created, { name: N1B }, A, 'PUT');
    const afterRename = await list(A);
    const ur = (afterRename.body && afterRename.body.items || []).find(u => u.student_id === S1);
    ok('改名保存成功并能在列表看到', rename.status === 200 && !!ur && ur.name === N1B, ur && ur.name);

    const reset = await send('/api/admin/users/' + created + '/reset-password', {}, A);
    ok('站长能帮成员重置密码', reset.status === 200, 'HTTP ' + reset.status);

    const imp1 = await send('/api/admin/users/import', {
      users: [{ name: N2, student_id: S2 }, { name: N3, student_id: S3 }], mode: 'add'
    }, A);
    ok('批量导入名单能新增成员', imp1.status === 200 && imp1.body && imp1.body.added === 2,
      JSON.stringify(imp1.body));
    const imp2 = await send('/api/admin/users/import', {
      users: [{ name: N3 + '（改）', student_id: S3 }], mode: 'upsert'
    }, A);
    ok('导入的覆盖模式能更新已有姓名', imp2.status === 200 && imp2.body && imp2.body.updated === 1,
      JSON.stringify(imp2.body));

    const del = await send('/api/admin/users/' + created, undefined, A, 'DELETE');
    ok('站长删除成员成功', del.status === 200 && !!(del.body && del.body.ok), 'HTTP ' + del.status);
    const afterDel = await list(A);
    ok('删除后列表里查不到这个人', !(afterDel.body && afterDel.body.items || []).some(u => u.student_id === S1));

    const oldSession = await raw('/api/auth/me', { headers: { cookie: C } });
    ok('被删成员的旧登录状态立即失效', !oldSession.body || !oldSession.body.user,
      JSON.stringify(oldSession.body).slice(0, 80));

    ok('删一个不存在的人会明确报 404',
      (await send('/api/admin/users/99999999', undefined, A, 'DELETE')).status === 404);
    const selfDel = me ? await send('/api/admin/users/' + me.id, undefined, A, 'DELETE') : { status: 0 };
    ok('站长也不允许删掉自己', selfDel.status === 400, 'HTTP ' + selfDel.status);
  } finally {
    /* 无论前面哪一步炸了，都把带本次标记的测试成员清干净 */
    try {
      const cur = await list(A);
      const leftovers = (cur.body && cur.body.items || []).filter(u => String(u.student_id).startsWith(TAG));
      for (const u of leftovers) await send('/api/admin/users/' + u.id, undefined, A, 'DELETE');
      const fin = await list(A);
      const n = (fin.body && fin.body.items || []).length;
      const rest = (fin.body && fin.body.items || []).filter(u => String(u.student_id).startsWith(TAG)).length;
      console.log('\n  清理：本次建的 ' + leftovers.length + ' 个测试成员已删除，剩 ' + rest + ' 个；人数 ' + baseCount + ' → ' + n);
      ok('测试成员全部清干净，没有留在名单里', rest === 0, '剩 ' + rest);
      ok('全班人数回到测试前', n === baseCount, baseCount + ' → ' + n);
    } catch (e) {
      ok('清理与人数复核能正常完成', false, e.message);
    }
  }

  cleanupAll();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('专项脚本异常：', e);
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
