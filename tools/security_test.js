/**
 * 2026-11-07 基础网络防护专项
 * ============================================================================
 * 站长要求：「安全起见，给班级网站加一点基本的网络防护措施」。
 *
 * 全部真发请求验证，不看自检表：
 *   1. 安全响应头齐全、版本招牌关掉、接口结果不进缓存
 *   2. .git / .env / 数据库 / 源码目录 / 备份文件一律 404，正常页面不受影响
 *   3. 连续输错密码会被临时挡住；伪造 X-Forwarded-For 绕不过去；
 *      换姓名不受牵连；输对一次就恢复
 *   4. 别的网站发过来的写操作被拒；本站来源和不带头（小程序 / 脚本）正常
 *   5. 重新登录会换掉旧会话号，旧号立刻失效
 *   6. 正常业务接口、静态资源、游戏出处页都照常可用
 *   7. 5xx 不再回显内部报错（源码级断言）
 *
 * 用法：node tools/security_test.js  （BASE 可指定服务；只在 npm test 隔离副本上跑）
 * 注意：本组会真的把一个不存在的姓名打到锁定状态，放在 JOBS 最后跑，
 *       不影响其它组的登录。锁定只存在于内存，服务重启即清空。
 */
'use strict';
const fs = require('fs');
const { spawn } = require('child_process');
const path = require('path');
// 2026-11-11：改成「有 BASE 就用，没有就自己起一个隔离实例」，
// 这样它既能被 run_all 独立调起，也能单独手工跑。
let BASE = process.env.BASE || '';
let child = null, sandbox = null;

async function startOwnIfNeeded() {
  if (BASE) return;
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  const crypto = require('crypto');
  sandbox = path.join(ROOT, '_sec_sandbox');
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, 'uploads'), { recursive: true });
  const testDb = path.join(sandbox, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();
  const db = new Database(testDb);
  const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get('示例站长');
  const pw = process.env.TEST_ADMIN_PASS || 'devtest';
  if (u) db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE name = ?')
    .run(crypto.scryptSync(pw, u.password_salt, 64).toString('hex'), u.password_salt, '示例站长');
  db.close();
  const PORT = process.env.SEC_PORT || '8124';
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
function login(name, password, extraHeaders = {}, cookie = '') {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (cookie) headers.cookie = cookie;
  return raw('/api/auth/login', {
    method: 'POST', headers, body: JSON.stringify({ name, password })
  });
}

(async () => {
  try { await startOwnIfNeeded(); } catch (e) { console.log('隔离实例启动失败：' + e.message); }
  console.log('\n=== 基础网络防护专项 ===\n' + BASE + '\n');

  /* 先确认管理员还能正常登录：防护不能把正常用户挡在门外 */
  let PW = null;
  for (const p of PWS) {
    const r = await login(ADMIN, p);
    if (r.status === 200) { PW = p; break; }
  }
  ok('管理员仍能正常登录（防护没误伤）', !!PW, '试过 ' + PWS.length + ' 个口令');
  if (!PW) {
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
    process.exit(1);
  }

  /* ---------------- 1. 安全响应头 ---------------- */
  console.log('\n[1] 安全响应头');
  const home = await raw('/login.html');
  ok('登录页本身能打开', home.status === 200, 'HTTP ' + home.status);
  ok('带 X-Content-Type-Options: nosniff', home.h.get('x-content-type-options') === 'nosniff',
    String(home.h.get('x-content-type-options')));
  ok('带 X-Frame-Options（别人不能把本站套进框架）',
    /SAMEORIGIN|DENY/i.test(home.h.get('x-frame-options') || ''), String(home.h.get('x-frame-options')));
  ok('带 Referrer-Policy（外链不泄漏站内路径）', !!home.h.get('referrer-policy'));
  ok('不再亮出 X-Powered-By 版本招牌', !home.h.get('x-powered-by'));
  const site = await raw('/api/site');
  ok('公开接口照常可用', site.status === 200, 'HTTP ' + site.status);
  ok('接口结果禁止缓存（个人信息不落浏览器/代理）',
    /no-store/i.test(site.h.get('cache-control') || ''), String(site.h.get('cache-control')));

  /* ---------------- 2. 敏感路径 ---------------- */
  console.log('\n[2] 敏感路径');
  const blocked = [
    '/.git/config', '/.env', '/.env.local', '/server/data/class.db',
    '/server/db.js', '/node_modules/express/package.json', '/tools/run_all.js',
    '/docs/README.md', '/package.json', '/package-lock.json',
    '/_test_sandbox/class.db', '/somewhere/backup.bak', '/somewhere/dump.sql',
    '/%2e%2e/server/data/class.db'
  ];
  for (const p of blocked) {
    const r = await raw(p);
    ok('挡住 ' + p, r.status === 404, 'HTTP ' + r.status);
  }
  ok('正常静态资源没被误伤', (await raw('/js/common.js')).status === 200);
  ok('首页没被误伤', (await raw('/index.html')).status === 200);

  /* ---------------- 3. 登录防爆破 ---------------- */
  console.log('\n[3] 登录防爆破');
  const ghost = '【安全测试】查无此人_' + Date.now();
  const codes = [];
  for (let i = 0; i < 8; i++) codes.push((await login(ghost, 'wrong-password')).status);
  ok('连续输错 8 次都按普通失败处理', codes.every(s => s === 400), codes.join(','));
  const ninth = await login(ghost, 'wrong-password');
  ok('第 9 次被临时挡住（HTTP 429）', ninth.status === 429, 'HTTP ' + ninth.status);
  ok('被挡时明确告知还要等多久',
    Number(ninth.body && ninth.body.lockedFor) > 0, JSON.stringify(ninth.body));
  const spoof = await login(ghost, 'wrong-password', {
    'x-forwarded-for': '203.0.113.' + (Math.floor(Math.random() * 200) + 1)
  });
  ok('伪造 X-Forwarded-For 假装换 IP 也绕不过去', spoof.status === 429, 'HTTP ' + spoof.status);
  const otherGhost = await login('【安全测试】另一个人_' + Date.now(), 'wrong-password');
  ok('换个姓名不受牵连', otherGhost.status === 400, 'HTTP ' + otherGhost.status);
  const wrong1 = await login(ADMIN, 'definitely-wrong');
  ok('真人偶尔输错一次仍是普通失败', wrong1.status === 400, 'HTTP ' + wrong1.status);
  const recovered = await login(ADMIN, PW);
  ok('紧接着输对就能登录（失败计数已清零）', recovered.status === 200, 'HTTP ' + recovered.status);

  /* ---------------- 4. 跨站写操作 ---------------- */
  console.log('\n[4] 跨站提交');
  const EVIL = 'https://evil.example.com';
  const crossLogin = await login(ADMIN, PW, { origin: EVIL });
  ok('别的网站发来的登录请求被拒', crossLogin.status === 403, 'HTTP ' + crossLogin.status);
  const sameHost = new URL(BASE).host;
  const sameOrigin = await login(ADMIN, PW, { origin: 'http://' + sameHost });
  ok('本站来源的登录正常', sameOrigin.status === 200, 'HTTP ' + sameOrigin.status);
  const crossLogout = await raw('/api/auth/logout', {
    method: 'POST',
    headers: { cookie: sameOrigin.cookie, origin: EVIL, 'Content-Type': 'application/json' },
    body: '{}'
  });
  ok('别的网站发来的注销请求被拒', crossLogout.status === 403, 'HTTP ' + crossLogout.status);
  const stillLogged = await raw('/api/auth/me', { headers: { cookie: sameOrigin.cookie } });
  ok('被拒之后登录态没被破坏',
    stillLogged.status === 200 && !!(stillLogged.body && stillLogged.body.user),
    JSON.stringify(stillLogged.body).slice(0, 120));
  const noOrigin = await login(ADMIN, PW);
  ok('不带 Origin 的原生客户端照常能登录', noOrigin.status === 200, 'HTTP ' + noOrigin.status);

  /* ---------------- 5. 会话固定防护 ---------------- */
  console.log('\n[5] 会话');
  const first = await login(ADMIN, PW);
  const second = await login(ADMIN, PW, {}, first.cookie);
  ok('重新登录会换一个会话号',
    !!first.cookie && !!second.cookie && first.cookie !== second.cookie,
    first.cookie + ' → ' + second.cookie);
  const oldMe = await raw('/api/auth/me', { headers: { cookie: first.cookie } });
  ok('旧会话号随即失效', !!(oldMe.body && !oldMe.body.user), JSON.stringify(oldMe.body).slice(0, 100));
  ok('新会话号能用', !!(await raw('/api/auth/me', { headers: { cookie: second.cookie } })).body.user);

  /* ---------------- 6. 正常功能不受影响 ---------------- */
  console.log('\n[6] 原有功能');
  const C = second.cookie;
  ok('后台人员接口照常可用', (await raw('/api/admin/users', { headers: { cookie: C } })).status === 200);
  ok('公告接口照常可用', (await raw('/api/notices', { headers: { cookie: C } })).status === 200);
  ok('休闲区内置游戏接口照常可用', (await raw('/api/fun/builtin', { headers: { cookie: C } })).status === 200);
  ok('学习内容接口照常可用', (await raw('/api/league/studies', { headers: { cookie: C } })).status === 200);
  ok('登录后能打开游戏出处页（.md 没被误伤）',
    (await raw('/games/' + encodeURIComponent('来源与许可.md'), { headers: { cookie: C } })).status === 200);
  const noLoginGame = await raw('/games/2048/index.html', { redirect: 'manual' });
  ok('没登录打开游戏仍会被送去登录页',
    noLoginGame.status === 302 && /login\.html/.test(noLoginGame.h.get('location') || ''),
    'HTTP ' + noLoginGame.status + ' → ' + noLoginGame.h.get('location'));

  /* ---------------- 7. 源码级断言 ---------------- */
  console.log('\n[7] 实现口径');
  const srv = fs.readFileSync(path.join(ROOT, 'server', 'server.js'), 'utf8');
  const sec = fs.readFileSync(path.join(ROOT, 'server', 'security.js'), 'utf8');
  const fb = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'feedback.js'), 'utf8');
  ok('5xx 只回一句人话、不再把内部报错递出去',
    /服务器开小差了/.test(srv) && !/res\.status\(500\)\.json\(\{ error: err\.message/.test(srv));
  ok('只采信一层代理，不是整条链都信', /app\.set\('trust proxy', 1\)/.test(srv));
  ok('关掉了 Express 版本招牌', /app\.disable\('x-powered-by'\)/.test(srv));
  ok('限流按「可信链 IP + TCP 地址」双账本记账',
    /function rateKeys/.test(sec) && /clientIpHard/.test(sec));
  ok('意见箱限流也走同一套双账本',
    /rateLimited/.test(fb) && !/headers\['x-forwarded-for'\]/.test(fb));

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  ✗ ' + f)); }
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试异常：' + (e && e.stack || e));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
