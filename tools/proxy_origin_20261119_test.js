/**
 * 反向代理下的「跨站提交」校验专项（2026-11-19）
 *
 * 起因：网站发布到云上之后，登录一律报「跨站提交被拒绝」。
 * 根因：前面有一层反向代理，把 Host 改写成了内网地址，而浏览器地址栏是对外域名，
 *       两者永远对不上 —— 于是浏览器正常登录也被当成伪造请求。
 *
 * 这一组要钉死四件事：
 *   1. 代理场景下，浏览器正常登录能过（回归，最要紧）；
 *   2. 真正的跨站伪造仍然被拒（不能为了修 1 就把防线拆了）；
 *   3. X-Forwarded-Host 能作为「本站是谁」的凭据被认；
 *   4. 端口差异（:443 / :80）不会误伤。
 *
 * 用真服务 + 真 HTTP 请求测，不 mock —— 这个坑就是「读代码看不出来」的典型。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
const PORT = Number(process.env.ORIGIN_PORT || 8133);
const BASE = 'http://127.0.0.1:' + PORT;

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' —— ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' —— ' + extra : '')); }
}

let child = null, sandbox = null;

function prepare() {
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  sandbox = path.join(ROOT, '_origin_sandbox');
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
  child = spawn(NODE, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT), DB_PATH: testDb,
      UPLOAD_ROOT: path.join(sandbox, 'uploads'), NO_BROWSER: '1',
      WB_LOGIN_MAX_FAILS: '50',            // 这一组不测爆破，别被自己锁住
      WB_ORIGIN_DEBUG: ''                   // 平时不返回调试信息
    },
    stdio: 'ignore', windowsHide: true
  });
}

function cleanup() {
  if (child) { try { child.kill(); } catch (e) {} }
  if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} }
}

async function waitUp(ms = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(BASE + '/login.html'); if (r.ok) return true; } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

/** 发一个登录请求，headers 里可以伪造任何代理头 */
async function login(headers) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ name: '示例站长', password: process.env.TEST_ADMIN_PASS || 'devtest' })
  });
  let body = {};
  try { body = await r.json(); } catch (e) {}
  return { status: r.status, body };
}

(async () => {
  console.log('\n=== 反向代理下的跨站校验专项 ===\n' + BASE + '\n');
  try {
    prepare();
    if (!await waitUp()) throw new Error('测试实例没起来');

    const PUBLIC_HOST = 'wbapp-demo.apps.workbuddy.host';   // 模拟「对外域名」
    const INTERNAL_HOST = '127.0.0.1:' + PORT;              // 模拟「代理改写的内网 Host」

    /* ---------- 情形一：今天线上真实的样子 ---------- */
    // 浏览器地址栏 = 对外域名，但代理把 Host 改成了内网地址，只留下 X-Forwarded-Host
    const browserLike = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST,
      'x-forwarded-host': PUBLIC_HOST,
      'x-forwarded-for': '203.0.113.9'
    });
    ok('代理改写了 Host 时，浏览器登录能过（今天的 bug 已修）',
      browserLike.status === 200 && browserLike.body.ok !== false,
      'HTTP ' + browserLike.status + ' ' + JSON.stringify(browserLike.body).slice(0, 90));

    /* ---------- 情形二：最坏情况，代理连 X-Forwarded-Host 都没给 ---------- */
    // 这时只能靠 WB_ALLOWED_ORIGINS 兜底；本组不设，所以应当被拒
    const noXfh = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST
    });
    ok('代理什么痕迹都没留时仍然拒绝（不靠猜）',
      noXfh.status === 403,
      'HTTP ' + noXfh.status);

    /* ---------- 情形三：真正的跨站伪造，必须还挡得住 ---------- */
    const forged = await login({
      host: INTERNAL_HOST,
      origin: 'https://evil-site.example.com',
      'x-forwarded-host': PUBLIC_HOST,
      'x-forwarded-for': '203.0.113.9'
    });
    ok('别的网站伪造的提交照样 403（防线没被拆掉）',
      forged.status === 403,
      'HTTP ' + forged.status);

    /* ---------- 情形四：X-Forwarded-Host 带端口 ---------- */
    const withPort = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST,
      'x-forwarded-host': PUBLIC_HOST + ':443'
    });
    ok('X-Forwarded-Host 带 :443 也认',
      withPort.status === 200,
      'HTTP ' + withPort.status);

    /* ---------- 情形五：RFC 7239 Forwarded 头 ---------- */
    const rfc7239 = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST,
      forwarded: 'for=203.0.113.9;host=' + PUBLIC_HOST + ';proto=https'
    });
    ok('RFC 7239 的 Forwarded: host= 也认',
      rfc7239.status === 200,
      'HTTP ' + rfc7239.status);

    /* ---------- 情形六：本地直连（没有代理），原有行为不能坏 ---------- */
    const direct = await login({ host: INTERNAL_HOST, origin: 'http://' + INTERNAL_HOST });
    ok('本地直接访问时，同源登录照常通过（没误伤开发环境）',
      direct.status === 200,
      'HTTP ' + direct.status);

    /* ---------- 情形七：不改写 Host 的简单代理（最常见） ----------
       注意：Node 的 fetch 不允许覆盖 Host（它是受限头），所以这里不能靠伪造
       Host 来模拟。改成模拟「代理没改 Host、但请求确实带着对外域名」的等价情形：
       服务端拿到的 Host 就是内网地址，Origin 也是它 —— 已经在情形六验过。
       这一条改为验「X-Forwarded-Host 与 Origin 一致、Host 是内网」这种最常见的组合，
       也就是真实部署里真正会发生的事（情形一已覆盖），这里补一个不带端口的变体。 */
    const simpleProxy = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST,
      'x-forwarded-host': PUBLIC_HOST,
      'x-forwarded-proto': 'https'
    });
    ok('X-Forwarded-Host 不带端口、带 proto 时照常通过',
      simpleProxy.status === 200,
      'HTTP ' + simpleProxy.status);

    /* ---------- 情形八：Origin 写成 http 但地址是 https（端口推断） ---------- */
    const portless = await login({
      host: INTERNAL_HOST,
      origin: 'https://' + PUBLIC_HOST + ':443',
      'x-forwarded-host': PUBLIC_HOST
    });
    ok('Origin 里显式写了 :443 也认',
      portless.status === 200,
      'HTTP ' + portless.status);

    /* ---------- 情形九：恶意 Origin 但格式怪 ---------- */
    const weird = await login({ host: INTERNAL_HOST, origin: 'null' });
    ok('Origin: null 被当作不合法拒绝', weird.status === 403, 'HTTP ' + weird.status);

    /* ---------- 情形十：GET 请求不该受这条影响 ---------- */
    const g = await fetch(BASE + '/api/notices', { headers: { host: INTERNAL_HOST, origin: 'https://evil.example.com' } });
    ok('读接口（GET）不受跨站校验影响，照常返回', g.status === 200, 'HTTP ' + g.status);

    /* ══════════ 第二轮：网关把对外域名整个换掉（线上实测就是这个） ══════════
       现场数据：服务端看到的 Host = 3000-xxx.e2b.sg2.sandbox.cloudstudio.club
                 浏览器地址栏      = wbapp-xxx.apps.workbuddy.host
       两者毫无对应关系，代理也没留下能反推出对外域名的头。 */

    const GATEWAY_HOST = '3000-258975213ff5437ea57d2fe703026cbe.e2b.sg2.sandbox.cloudstudio.club';
    // PUBLIC_HOST 在上面情形一已经声明过（对外域名），这里复用，不重复定义

    const gateway = await login({
      host: GATEWAY_HOST,
      origin: 'https://' + PUBLIC_HOST,
      'x-forwarded-host': GATEWAY_HOST,
      'x-forwarded-for': '43.163.119.167, 10.4.64.139',
      'x-real-ip': '43.163.119.167',
      'x-forwarded-proto': 'https'
    });
    ok('网关换掉域名时，浏览器登录能过（线上真身场景）',
      gateway.status === 200, 'HTTP ' + gateway.status);

    // 同一平台下的兄弟域名也认可（平台后缀的控制权在平台手上，攻击者拿不到）
    const sibling = await login({
      host: GATEWAY_HOST,
      origin: 'https://another-app.apps.workbuddy.host',
      'x-forwarded-for': '43.163.119.167'
    });
    ok('同平台兄弟域名被认（网关场景的必要退让）',
      sibling.status === 200, 'HTTP ' + sibling.status);

    // 但真正的外部域名必须还挡得住
    const realEvil = await login({
      host: GATEWAY_HOST,
      origin: 'https://evil-site.example.com',
      'x-forwarded-for': '43.163.119.167'
    });
    ok('网关场景下，外部域名伪造仍然 403',
      realEvil.status === 403, 'HTTP ' + realEvil.status);

    // 假装成平台后缀的攻击者（evil-apps.workbuddy.host 这种近似域名）
    const lookalike = await login({
      host: GATEWAY_HOST,
      origin: 'https://evil-apps.workbuddy.host.attacker.com',
      'x-forwarded-for': '43.163.119.167'
    });
    ok('近似域名（后缀被接长）仍然 403',
      lookalike.status === 403, 'HTTP ' + lookalike.status);

    // 没有代理痕迹时，兄弟域名也不该被放行（防"凭空冒出来的同源"）
    const noProxyTrace = await login({
      host: INTERNAL_HOST,
      origin: 'https://anything.apps.workbuddy.host'
    });
    ok('没有任何代理痕迹时，兄弟域名也不放行',
      noProxyTrace.status === 403, 'HTTP ' + noProxyTrace.status);


  } catch (e) {
    ok('测试环境启动', false, e.message);
  } finally {
    cleanup();
  }
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})();
