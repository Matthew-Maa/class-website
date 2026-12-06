/**
 * 班徽 / 班服 / 班歌 专项测试（2026-11-19）
 *
 * 覆盖站长提的四条规则：
 *   1) 班歌投票：每人 3 首，权重 3 / 2 / 1；可改票，改票覆盖不叠加。
 *   2) 班徽 / 班服：允许上传图片，格式要兼容，非图片地址必须拒绝。
 *   3) 结果与作品暂时不公开：普通同学看不到票数、看不到别人的作品。
 *   4) 公开开关只有管理员能改。
 *
 * 自己起一个隔离实例（临时库 + 独立端口），跑完关掉、删库，不碰真库。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
const PORT = Number(process.env.IDENT_TEST_PORT || 8401);
const TMP_DB = path.join(ROOT, '_ident_test.db');
const ADMIN = 'devtest';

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
const tok = r => (r.cookie.match(/classsite_sid=([^;]+)/) || [])[1];

async function waitUp() {
  for (let i = 0; i < 60; i++) {
    try { const r = await req('GET', '/login.html'); if (r.status === 200) return true; } catch (e) {}
    await sleep(500);
  }
  return false;
}

(async () => {
  console.log('=== 班徽 / 班服 / 班歌 专项 ===\n');

  const Database = require(path.join(ROOT, 'node_modules', 'better-sqlite3'));
  for (const f of [TMP_DB, TMP_DB + '-wal', TMP_DB + '-shm']) if (fs.existsSync(f)) fs.unlinkSync(f);
  const src = new Database(path.join(ROOT, 'server', 'data', 'class.db'));
  src.exec(`VACUUM INTO '${TMP_DB.replace(/\\/g, '/')}'`);
  src.close();

  // 临时库：超管口令改成 devtest，方便测「管理员视角」
  const { hashPassword } = require(path.join(ROOT, 'server', 'db.js'));
  const t = new Database(TMP_DB);
  const admin = t.prepare("SELECT id, name FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1").get();
  const member = t.prepare("SELECT id, name, student_id FROM users WHERE role = 'member' ORDER BY id LIMIT 1").get();
  const hp = hashPassword(ADMIN);
  t.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?')
    .run(hp.hash, hp.salt, admin.id);
  const songCount = t.prepare('SELECT COUNT(*) c FROM anthem_songs').get().c;
  const ids = t.prepare('SELECT id FROM anthem_songs ORDER BY sort_order, id LIMIT 6').all().map(r => r.id);
  t.close();

  const child = spawn(NODE, [path.join(ROOT, 'server', 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PORT: String(PORT), DB_PATH: TMP_DB }),
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let err = '';
  child.stderr.on('data', d => err += d);

  try {
    if (!await waitUp()) { console.log('实例没起来：\n' + err.slice(0, 800)); process.exit(1); }

    ok('班歌候选已就位（≥20 首）', songCount >= 20, '实际 ' + songCount + ' 首');

    // 登录两个身份
    let r = await req('POST', '/api/auth/login', { name: admin.name, password: ADMIN });
    ok('管理员登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));
    const tAdmin = tok(r);

    r = await req('POST', '/api/auth/login', { name: member.name, password: member.student_id });
    ok('普通同学登录', r.status === 200 && r.body && r.body.user, r.raw.slice(0, 120));
    const tMem = tok(r);

    // ---------- 班歌 ----------
    r = await req('GET', '/api/identity/anthem', null, tMem);
    ok('歌单能读到，数量一致', r.status === 200 && r.body.songs.length === songCount,
      '状态=' + r.status + ' 数量=' + (r.body && r.body.songs && r.body.songs.length));
    ok('普通同学拿不到票数（tally 不返回）', r.body && r.body.tally === undefined);
    ok('普通同学拿不到投票人数', r.body && r.body.voterCount === undefined);

    r = await req('POST', '/api/identity/anthem/vote', { song_ids: ids.slice(0, 2) }, tMem);
    ok('只投 2 首被拒', r.status === 400, '状态=' + r.status);

    r = await req('POST', '/api/identity/anthem/vote', { song_ids: [ids[0], ids[0], ids[1]] }, tMem);
    ok('三首有重复被拒', r.status === 400, '状态=' + r.status);

    r = await req('POST', '/api/identity/anthem/vote', { song_ids: [ids[0], ids[1], 999999] }, tMem);
    ok('投不存在的歌被拒', r.status === 400, '状态=' + r.status);

    r = await req('POST', '/api/identity/anthem/vote', { song_ids: ids.slice(0, 3) }, tMem);
    ok('正常投三首成功', r.status === 200 && r.body && r.body.ok, r.raw.slice(0, 120));
    ok('三票的档位是 1/2/3', r.body && r.body.mine.map(x => x.rank).join(',') === '1,2,3',
      JSON.stringify(r.body && r.body.mine));

    // 改票：换成另外三首
    r = await req('POST', '/api/identity/anthem/vote', { song_ids: ids.slice(3, 6) }, tMem);
    ok('改票成功', r.status === 200 && r.body && r.body.ok, r.raw.slice(0, 120));
    const nowMine = (r.body.mine || []).map(x => x.song_id);
    ok('改票后只剩新的三首（旧票被覆盖，不是叠加）',
      nowMine.length === 3 && nowMine.join(',') === ids.slice(3, 6).join(','),
      JSON.stringify(nowMine));

    // 管理员看票数：加权分 = 3+2+1 = 6，且只落在新的三首上
    r = await req('GET', '/api/identity/anthem', null, tAdmin);
    const tally = (r.body && r.body.tally) || [];
    const totalScore = tally.reduce((a, x) => a + x.score, 0);
    ok('管理员能看到票数表', tally.length === songCount, '行数=' + tally.length);
    ok('加权总分 = 3+2+1 = 6', totalScore === 6, '实际 ' + totalScore);
    const top = tally.filter(x => x.score > 0);
    ok('有分的正好三首，分数是 3 / 2 / 1',
      top.length === 3 && top.map(x => x.score).sort((a, b) => b - a).join(',') === '3,2,1',
      JSON.stringify(top.map(x => [x.title, x.score])));

    // ---------- 班徽 / 班服 ----------
    r = await req('GET', '/api/identity/works?kind=emblem', null, tMem);
    ok('普通同学看不到别人的作品', r.status === 200 && r.body.all === undefined);

    r = await req('POST', '/api/identity/works', { kind: 'emblem', image_url: 'https://example.com/a.png' }, tMem);
    ok('外站图片地址被拒', r.status === 400, '状态=' + r.status);

    r = await req('POST', '/api/identity/works', { kind: 'emblem', image_url: '/uploads/identity_emblem/x.exe' }, tMem);
    ok('非图片扩展名被拒', r.status === 400, '状态=' + r.status);

    r = await req('POST', '/api/identity/works', { kind: 'emblem', image_url: '/uploads/identity_emblem/x.png' }, tMem);
    ok('合法图片地址能提交', r.status === 200 && r.body && r.body.ok, r.raw.slice(0, 120));
    const wId = r.body && r.body.id;

    // 兼容性：几种常见格式都要能过
    for (const ext of ['jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic']) {
      r = await req('POST', '/api/identity/works', { kind: 'uniform', image_url: '/uploads/identity_uniform/y.' + ext }, tMem);
      ok('接受 .' + ext + ' 格式', r.status === 200, '状态=' + r.status);
    }

    r = await req('GET', '/api/identity/works?kind=emblem', null, tAdmin);
    ok('管理员能看到全部作品', r.status === 200 && Array.isArray(r.body.all) && r.body.all.length >= 1,
      '条数=' + (r.body && r.body.all && r.body.all.length));

    r = await req('GET', '/api/identity/works?kind=emblem', null, tMem);
    ok('普通同学只看得到自己传的', r.status === 200 && r.body.mine.length === 1);

    // ---------- 公开开关 ----------
    r = await req('POST', '/api/identity/publish', { public: true }, tMem);
    ok('普通同学不能改公开开关', r.status === 403, '状态=' + r.status);

    r = await req('POST', '/api/identity/publish', { public: true }, tAdmin);
    ok('管理员可以打开公开', r.status === 200 && r.body.publicResults === true);

    r = await req('GET', '/api/identity/anthem', null, tMem);
    ok('公开之后普通同学也能看到票数', r.body && Array.isArray(r.body.tally));

    r = await req('POST', '/api/identity/publish', { public: false }, tAdmin);
    ok('管理员可以关回不公开', r.status === 200 && r.body.publicResults === false);
    r = await req('GET', '/api/identity/anthem', null, tMem);
    ok('关回之后普通同学又看不到票数', r.body && r.body.tally === undefined);

    // ---------- 汇总接口不泄露 ----------
    r = await req('GET', '/api/identity/overview', null, tMem);
    ok('汇总接口只有自己的进度', r.status === 200 && r.body.myVoteCount === 3 && r.body.tally === undefined,
      JSON.stringify(r.body));

    // ---------- 删除 ----------
    r = await req('DELETE', '/api/identity/works/' + wId, null, tMem);
    ok('能删掉自己传的作品', r.status === 200 && r.body.ok);
    r = await req('DELETE', '/api/identity/works/' + wId, null, tMem);
    ok('删不存在的作品返回 404', r.status === 404, '状态=' + r.status);

    // ---------- 页面 ----------
    r = await req('GET', '/identity.html');
    ok('页面能打开', r.status === 200 && /班徽/.test(r.raw));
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
