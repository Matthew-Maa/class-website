/**
 * 改密码专项测试（2026-11-19）
 *
 * 同学反馈「改了密码还是登不上」。这里把整条路走一遍：
 *   改密码 → 用新密码登录 → 用旧密码登录（应该失败）
 * 并且专门测「密码前后带空格」这种手滑情况 —— 网页端登录会 trim，改密码时如果不 trim，
 * 存进去的哈希就带着空格，之后永远对不上。
 *
 * 自己起一个隔离实例（临时库 + 随机端口），跑完关掉，不碰真库。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
const PORT = Number(process.env.PW_TEST_PORT || 8399);
const TMP_DB = path.join(ROOT, '_pw_test.db');

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
};

function req(method, p, body, token) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({
      host: '127.0.0.1', port: PORT, path: p, method,
      headers: Object.assign(
        { 'Content-Type': 'application/json', 'Origin': 'http://127.0.0.1:' + PORT },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {},
        token ? { Cookie: 'classsite_sid=' + token } : {}
      )
    }, res => {
      let s = '';
      res.on('data', d => s += d);
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(s); } catch (e) {}
        resolve({ status: res.statusCode, body: j, raw: s, cookie: (res.headers['set-cookie'] || [])[0] || '' });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await req('GET', '/login.html');
      if (r.status === 200) return true;
    } catch (e) {}
    await sleep(500);
  }
  return false;
}

(async () => {
  console.log('=== 改密码专项 ===\n');

  // 1. 做一份干净的临时库
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'));
  src.exec(`VACUUM INTO '${TMP_DB.replace(/\\/g, '/')}'`);
  src.close();

  // 2. 挑一个普通同学当被试（口令就是学号）
  const t = new Database(TMP_DB, { readonly: true });
  const u = t.prepare("SELECT name, student_id FROM users WHERE role = 'member' ORDER BY id LIMIT 1").get();
  t.close();
  if (!u) { console.log('库里没有普通同学，跳过'); process.exit(1); }
  console.log('被试：一个普通同学（口令＝学号）\n');

  const child = spawn(NODE, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: TMP_DB }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let err = '';
  child.stderr.on('data', d => err += d);

  try {
    if (!await waitUp()) { console.log('实例没起来：\n' + err.slice(0, 800)); process.exit(1); }

    // 3. 用原口令登录
    let r = await req('POST', '/api/auth/login', { name: u.name, password: u.student_id });
    ok('用原口令（学号）能登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));
    let token = (r.cookie.match(/classsite_sid=([^;]+)/) || [])[1];

    // 4. 原密码填错，必须被拒
    r = await req('PUT', '/api/auth/password', { oldPassword: 'wrong-old', newPassword: 'Abcd1234' }, token);
    ok('原密码填错时拒绝修改', r.status === 400, '状态=' + r.status);

    // 5. 正常改密码（无空格）
    r = await req('PUT', '/api/auth/password', { oldPassword: u.student_id, newPassword: 'Abcd1234' }, token);
    ok('正常改密码成功', r.status === 200 && r.body && r.body.ok, r.raw.slice(0, 120));

    r = await req('POST', '/api/auth/login', { name: u.name, password: 'Abcd1234' });
    ok('新密码能登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));

    r = await req('POST', '/api/auth/login', { name: u.name, password: u.student_id });
    ok('旧密码不能再登录', !(r.body && r.body.user), '旧密码居然还能登');

    // 6. 关键：新密码带尾随空格（手机输入法/复制常见）
    //    网页登录会 trim，所以「改密码时存的是什么」必须和登录时算的一致。
    token = ((await req('POST', '/api/auth/login', { name: u.name, password: 'Abcd1234' })).cookie.match(/classsite_sid=([^;]+)/) || [])[1];
    r = await req('PUT', '/api/auth/password', { oldPassword: 'Abcd1234', newPassword: 'Abcd1234 ' }, token);
    ok('新密码带尾随空格也能改成功', r.status === 200, r.raw.slice(0, 120));

    r = await req('POST', '/api/auth/login', { name: u.name, password: 'Abcd1234' });
    ok('带空格改过之后，输入不带空格仍能登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));

    r = await req('POST', '/api/auth/login', { name: u.name, password: 'Abcd1234 ' });
    ok('带空格改过之后，输入带空格也能登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));

    // 7. 长度下限
    r = await req('PUT', '/api/auth/password', { oldPassword: 'Abcd1234', newPassword: 'abc' }, token);
    ok('少于 4 位被拒', r.status === 400, '状态=' + r.status);
  } finally {
    child.kill();
    await sleep(600);
    for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {}
    }
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
    process.exit(fail ? 1 : 0);
  }
})();
