/**
 * 账号枚举 / 后台页泄露专项（2026-11-10 同学报告后补）
 * ============================================================================
 * 同学的原话（AI + 人工攻击）：
 *   1) 登录接口对「姓名不存在」和「密码错误」返回不同文案 ⇒ 可以零成本试出谁在班里；
 *   2) 登录页写明默认密码是学号，而未登录也能打开的 admin.html 里，
 *      批量导入的示例文字写着真实姓名+学号 ⇒ 两者一拼就能批量接管账号。
 *
 * 这组脚本先把这两条按原样打一遍（修复前应当报红），修复后必须转绿：
 *   - 两种失败的状态码、提示文字逐字一致，且不再出现「未找到/不存在/该姓名」
 *   - 未登录打开 /admin.html 不再直接给后台页面，最终落在登录页
 *   - public/ 下所有 html/js 里不得硬编码真实学号
 *
 * 用法：node tools/security_enum_test.js
 *   - 不设 BASE 时自己起一个 8109 实例（真库只读 VACUUM 副本，跑完删）
 *   - npm test 里 BASE 已指向 8102 隔离实例，直接复用
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.ENUM_PORT || '8109';
let BASE = process.env.BASE || '';
let child = null, sandbox = null;

let pass = 0, fail = 0;
let VICTIM = '';          // 用来当"故意输错"靶子的临时账号
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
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

function cleanup() {
  if (child) { try { child.kill(); } catch (e) {} }
  if (sandbox) { try { fs.rmSync(sandbox, { recursive: true, force: true }); } catch (e) {} }
}

async function startOwnServer() {
  if (BASE) return;
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  const crypto = require('crypto');
  sandbox = path.join(ROOT, '_enum_sandbox');
  fs.rmSync(sandbox, { recursive: true, force: true });
  fs.mkdirSync(path.join(sandbox, 'uploads'), { recursive: true });
  const testDb = path.join(sandbox, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();
  const db = new Database(testDb);
  const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get('示例站长');
  if (u) {
    const h = crypto.scryptSync((process.env.TEST_ADMIN_PASS || 'devtest'), u.password_salt, 64).toString('hex');
    db.prepare('UPDATE users SET password_hash = ? WHERE name = ?').run(h, '示例站长');
  }
  db.close();
  BASE = 'http://127.0.0.1:' + PORT;
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DB_PATH: testDb, UPLOAD_ROOT: path.join(sandbox, 'uploads'), NO_BROWSER: '1' },
    stdio: 'ignore', windowsHide: true
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/login.html'); if (r.ok) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  throw new Error('隔离实例没起来（端口 ' + PORT + ' 被占用？）');
}

(async () => {
  console.log('\n=== 账号枚举 / 后台页泄露专项 ===\n' + (BASE || ('本机 ' + PORT + '（真库只读副本）')) + '\n');
  try {
    await startOwnServer();

    const ADMIN = process.env.WB_TEST_USER || '示例站长';
    const PW = (process.env.TEST_ADMIN_PASS || 'devtest');

    /* 0. 先确认正常登录没被误伤 */
    const lg = await raw('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: ADMIN, password: PW })
    });
    ok('站长仍能正常登录（改动没有误伤）', lg.status === 200, 'HTTP ' + lg.status);

    /* 1. 两种失败必须长得一模一样 */
    const GHOST = '查无此人' + Date.now();
    // 2026-11-11：故意输错密码时用一个**临时造出来的账号**，不要拿站长的名字去试。
    // 原因：这条一错，站长账号的失败计数就 +1，同一轮里后面几组再登站长就成了"连续失败"，
    // 被防爆破锁住 ⇒ 整轮报一串莫名的 400。测试之间不该互相污染。
    const BADPW = 'definitely-wrong-' + Date.now();
    // VICTIM 在外层声明，finally 里要删掉它
    VICTIM = ADMIN;
    try {
      const mk = await raw('/api/admin/users', {
        method: 'POST', headers: { 'Content-Type': 'application/json', cookie: (await raw('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: ADMIN, password: process.env.TEST_ADMIN_PASS || 'devtest' })
        })).cookie },
        body: JSON.stringify({ name: '【自测】枚举靶子', student_id: 'ENUM' + String(Date.now()).slice(-6) })
      });
      if (mk.status === 200) VICTIM = '【自测】枚举靶子';
    } catch (e) { /* 造不出来就退回站长，但下面会把它算成信息项 */ }
    const t0 = Date.now();
    const ghost = await raw('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: GHOST, password: BADPW })
    });
    const tGhost = Date.now() - t0;
    const t1 = Date.now();
    const wrong = await raw('/api/auth/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: VICTIM, password: BADPW })
    });
    const tWrong = Date.now() - t1;

    ok('不存在的姓名返回 400', ghost.status === 400, 'HTTP ' + ghost.status);
    ok('存在的姓名 + 错密码返回 400', wrong.status === 400, 'HTTP ' + wrong.status);
    ok('两种失败的状态码一致', ghost.status === wrong.status, ghost.status + ' vs ' + wrong.status);

    const ge = String((ghost.body && ghost.body.error) || ghost.text || '').trim();
    const we = String((wrong.body && wrong.body.error) || wrong.text || '').trim();
    ok('两种失败的提示文字逐字一致', ge === we, JSON.stringify(ge) + ' vs ' + JSON.stringify(we));
    ok('提示里不再区分「姓名不存在」', !/未找到|不存在|没有这个|该姓名|查无|名单/.test(ge + we), ge);
    ok('两次响应耗时同一量级（差 < 300ms，仅信息项）', Math.abs(tGhost - tWrong) < 300, tGhost + 'ms vs ' + tWrong + 'ms');

    /* 2. 后台页面：没登录不能直接把界面和示例名单发出去 */
    const anon = await raw('/admin.html', { redirect: 'manual' });
    const loc = anon.h.get('location') || '';
    const blocked = [301, 302, 303, 307, 308, 401, 403].includes(anon.status)
      || !anon.text.includes('批量导入名单');
    ok('没登录时后台页不再直接给页面', blocked, 'HTTP ' + anon.status + (loc ? ' → ' + loc : ''));

    const anonFollow = await raw('/admin.html');
    ok('没登录打开后台页最终落在登录页',
      /登录/.test(anonFollow.text) && !anonFollow.text.includes('批量导入名单'));
    ok('未登录拿到的页面里没有真实学号',
      !/[A-Z]{2,3}\d{8}/.test(anonFollow.text));

    /* 3. 前端源码里不许硬编码真实名单 */
    const files = [];
    (function walk(d) {
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (/\.(html|js)$/.test(f)) files.push(p);
      }
    })(path.join(ROOT, 'public'));
    const leaks = [];
    for (const f of files) {
      const s = fs.readFileSync(f, 'utf8');
      const m = s.match(/[A-Z]{2,3}\d{8}/g);
      if (m) leaks.push(path.relative(ROOT, f) + ' → ' + [...new Set(m)].join(','));
    }
    ok('前端源码里没有硬编码真实学号（扫了 ' + files.length + ' 个文件）', leaks.length === 0, leaks.join(' | '));

    const lp = fs.readFileSync(path.join(ROOT, 'public', 'login.html'), 'utf8');
    ok('登录页不再出现「未找到该姓名的同学」', !lp.includes('未找到该姓名的同学'));
  } catch (e) {
    ok('专项过程没有抛异常', false, e.message);
  } finally {
    // 把临时造的"枚举靶子"账号删掉，别在班里多留一个人
    try {
      if (VICTIM && VICTIM !== ADMIN) {
        const li = await raw('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: ADMIN, password: process.env.TEST_ADMIN_PASS || 'devtest' })
        });
        if (li.status === 200 && li.cookie) {
          const list = await raw('/api/admin/users', { headers: { cookie: li.cookie } });
          const me = ((list.body && list.body.items) || []).find(u => u.name === VICTIM);
          if (me) await raw('/api/admin/users/' + me.id, { method: 'DELETE', headers: { cookie: li.cookie } });
        }
      }
    } catch (e) { /* 清理失败不影响结论 */ }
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
