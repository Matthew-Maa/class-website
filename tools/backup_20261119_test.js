/**
 * 数据备份专项（2026-11-19）
 *
 * 这个功能很特殊：它会把**全班密码哈希和盐**打包送出去。
 * 所以测的重点不是"能不能下"，而是"**谁能下**"。
 *
 * 验八件事：
 *   1. 未登录 → 401（连试都不许试）
 *   2. 普通同学 → 403（这是最要紧的一条）
 *   3. 普通管理员 → 403（管理员也不行，只有最高管理员）
 *   4. 最高管理员 → 200，拿到的是真 zip
 *   5. zip 里确实有 class.db，且能读出正确的表结构
 *   6. 备份里的账号数 = 库里的账号数（不是空壳）
 *   7. 预览接口的条数与库一致
 *   8. 响应头禁止缓存（备份包不能被中间层留存）
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
const PORT = Number(process.env.BK_PORT || 8135);
const BASE = 'http://127.0.0.1:' + PORT;
const SANDBOX = path.join(ROOT, '_backup_sandbox');
const PW = process.env.TEST_ADMIN_PASS || 'devtest';

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' —— ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' —— ' + extra : '')); }
}

let child = null;

function prepare() {
  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  fs.rmSync(SANDBOX, { recursive: true, force: true });
  fs.mkdirSync(path.join(SANDBOX, 'uploads'), { recursive: true });
  const testDb = path.join(SANDBOX, 'class.db');
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
  src.prepare('VACUUM INTO ?').run(testDb);
  src.close();

  const db = new Database(testDb);
  // 造三个身份，口令统一，方便逐个验权限
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(PW, salt, 64).toString('hex');
  const superRow = db.prepare("SELECT id FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1").get();
  if (superRow) {
    db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, superRow.id);
  }
  // 普通同学
  const member = db.prepare("SELECT id, name FROM users WHERE role = 'member' ORDER BY id LIMIT 1").get();
  if (member) db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, member.id);
  // 普通管理员（role=admin）
  let adminRow = db.prepare("SELECT id, name FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get();
  if (!adminRow) {
    const info = db.prepare("INSERT INTO users (name, student_id, role, password_hash, password_salt) VALUES (?,?,?,?,?)")
      .run('【自测】普通管理员', 'BKADMIN01', 'admin', hash, salt);
    adminRow = { id: info.lastInsertRowid, name: '【自测】普通管理员' };
  } else {
    db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, adminRow.id);
  }
  const usersCount = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  db.close();

  return {
    superName: superRow ? db0name(testDb, superRow.id) : '',
    memberName: member ? member.name : '',
    adminName: adminRow.name,
    usersCount
  };
}
function db0name(file, id) {
  const D = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  const d = new D(file, { readonly: true });
  const r = d.prepare('SELECT name FROM users WHERE id = ?').get(id);
  d.close();
  return r ? r.name : '';
}

function start() {
  child = spawn(NODE, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env, PORT: String(PORT),
      DB_PATH: path.join(SANDBOX, 'class.db'),
      UPLOAD_ROOT: path.join(SANDBOX, 'uploads'),
      NO_BROWSER: '1', WB_LOGIN_MAX_FAILS: '50'
    },
    stdio: 'ignore', windowsHide: true
  });
}

function cleanup() {
  if (child) { try { child.kill(); } catch (e) {} }
  try { fs.rmSync(SANDBOX, { recursive: true, force: true }); } catch (e) {}
}

async function waitUp(ms = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { const r = await fetch(BASE + '/login.html'); if (r.ok) return true; } catch (e) {}
    await new Promise(r => setTimeout(r, 250));
  }
  return false;
}

async function login(name) {
  const r = await fetch(BASE + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ name, password: PW })
  });
  const cookie = r.headers.get('set-cookie') || '';
  let b = {};
  try { b = await r.json(); } catch (e) {}
  return { status: r.status, cookie: cookie.split(';')[0], user: b.user || {} };
}

(async () => {
  console.log('\n=== 数据备份专项 ===\n' + BASE + '\n');
  let info;
  try {
    info = prepare();
    start();
    if (!await waitUp()) throw new Error('测试实例没起来');

    const unauth = await fetch(BASE + '/api/admin/backup');
    ok('未登录访问备份 → 401（连试都不给试）', unauth.status === 401, 'HTTP ' + unauth.status);

    if (info.memberName) {
      const stu = await login(info.memberName);
      const r = await fetch(BASE + '/api/admin/backup', { headers: { cookie: stu.cookie } });
      ok('普通同学访问备份 → 403（最要紧的一条）', r.status === 403, 'HTTP ' + r.status);
      const pv = await fetch(BASE + '/api/admin/backup/preview', { headers: { cookie: stu.cookie } });
      ok('普通同学连预览都不行 → 403', pv.status === 403, 'HTTP ' + pv.status);
    } else ok('普通同学访问备份 → 403', false, '找不到普通同学账号');

    const adm = await login(info.adminName);
    ok('普通管理员登录成功（对照组）', adm.status === 200, 'HTTP ' + adm.status + ' role=' + adm.user.role);
    const r2 = await fetch(BASE + '/api/admin/backup', { headers: { cookie: adm.cookie } });
    ok('普通管理员也拿不到备份 → 403（只有最高管理员可以）', r2.status === 403, 'HTTP ' + r2.status);

    const su = await login(info.superName);
    ok('最高管理员登录成功', su.status === 200 && /superadmin/.test(su.user.role || ''),
      'HTTP ' + su.status + ' role=' + su.user.role);

    // 预览
    const pv = await fetch(BASE + '/api/admin/backup/preview', { headers: { cookie: su.cookie } });
    const pvJson = await pv.json().catch(() => ({}));
    ok('最高管理员能看预览', pv.status === 200 && typeof pvJson.users === 'number', 'HTTP ' + pv.status);
    ok('预览里的账号数与库一致', pvJson.users === info.usersCount,
      '预览=' + pvJson.users + ' 库=' + info.usersCount);

    // 下载
    const res = await fetch(BASE + '/api/admin/backup', { headers: { cookie: su.cookie } });
    ok('最高管理员能下载备份', res.status === 200, 'HTTP ' + res.status);
    ok('返回的是 zip 而不是报错页面',
      /application\/zip/.test(res.headers.get('content-type') || ''),
      'type=' + res.headers.get('content-type'));
    ok('备份包禁止缓存（不能被中间层留存）',
      /no-store/.test(res.headers.get('cache-control') || ''),
      'cache-control=' + res.headers.get('cache-control'));

    const buf = Buffer.from(await res.arrayBuffer());
    // 只判「不是空文件 / 不是报错页」，具体内容下面解开后逐项验。
    // 不按绝对体积判：空库打包天然就小，写死 50KB 会在新装的库上误报。
    ok('备份包体积合理（不是空文件）', buf.length > 5000, '大小=' + (buf.length / 1024).toFixed(0) + ' KB');
    ok('确实是个 zip（文件头 PK）', buf[0] === 0x50 && buf[1] === 0x4b, '头=' + buf.slice(0, 2).toString('hex'));

    // 把包解开，验证里面真的是个能用的数据库
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bkcheck-'));
    const zpath = path.join(tmp, 'b.zip');
    fs.writeFileSync(zpath, buf);
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const un = require('child_process').spawnSync('powershell', ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zpath}' -DestinationPath '${outDir}' -Force`],
      { encoding: 'utf8', timeout: 60000 });
    const dbExtracted = path.join(outDir, 'class.db');
    ok('包里有 class.db', fs.existsSync(dbExtracted), un.status !== 0 ? '解压失败：' + (un.stderr || '').slice(0, 120) : '没找到');

    if (fs.existsSync(dbExtracted)) {
      const D = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
      const d = new D(dbExtracted, { readonly: true });
      const cnt = d.prepare('SELECT COUNT(*) c FROM users').get().c;
      const tables = d.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().length;
      d.close();
      ok('备份里的账号数与线上库一致', cnt === info.usersCount, '备份=' + cnt + ' 库=' + info.usersCount);
      ok('备份里的表结构完整（不是空壳）', tables > 20, '表数=' + tables);
    }
    ok('包里附了备份说明', fs.existsSync(path.join(outDir, '备份说明.txt')));

    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  } catch (e) {
    ok('测试环境启动', false, e.message.slice(0, 160));
  } finally {
    cleanup();
  }
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})();
