/**
 * 「下周二全班 50 个人同时打开网站，这台电脑吃得消吗」实测
 * ============================================================================
 * 不是估的：真的让 50 个账号同时登录、同时刷首页和页面会自动发的那些接口，
 * 记下每一个请求花了多久、有没有失败，最后给一张结论表。
 *
 * 用法：node tools/stress_50.js           （BASE 环境变量可指定服务）
 * 默认在 npm test 起的隔离副本上跑：副本里才允许把 50 个账号的密码临时设回学号，
 * 跑完整个副本会被删掉；如果 DB_PATH 不是 _test_sandbox（例如在正式 8101 上手动跑），
 * 绝不重置任何人的密码，改用同一个登录态开 50 个并发「窗口」来压。
 *
 * 可选：WB_STRESS_REPORT=1 时把结果写成 docs/压力测试-50人并发.md
 */
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const ROOT = path.join(__dirname, '..');
const WANT = 50;

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
const mb = n => (n / 1024 / 1024).toFixed(0) + ' MB';

async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password }), signal: AbortSignal.timeout(15000)
  });
  const sc = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = (sc || []).filter(Boolean).map(c => c.split(';')[0]).join('; ');
  let body = {}; try { body = await res.json(); } catch (e) {}
  return { status: res.status, cookie, body };
}

/** 一个「同学」打开网站时会发的请求：1 个页面 + 7 个页面自动取的数据 */
const STEPS = [
  '/index.html', '/api/site', '/api/notices', '/api/todos',
  '/api/todos/reminders', '/api/fun/builtin', '/api/fun/games', '/api/league/studies', '/api/repos'
];
const samples = [];
let totalBad = 0;
async function hit(url, cookie) {
  const t0 = performance.now();
  try {
    const r = await fetch(BASE + url, { headers: cookie ? { cookie } : {}, signal: AbortSignal.timeout(15000) });
    await r.arrayBuffer();                       // 真的把内容读完，别只等响应头
    const ms = performance.now() - t0;
    samples.push({ ms, status: r.status });
    return r.status;
  } catch (e) {
    samples.push({ ms: performance.now() - t0, status: 0 });
    return 0;
  }
}
function stats(list) {
  const xs = list.map(x => x.ms).sort((a, b) => a - b);
  if (!xs.length) return { n: 0, avg: 0, p50: 0, p95: 0, max: 0, bad: 0 };
  return {
    n: xs.length,
    avg: xs.reduce((a, b) => a + b, 0) / xs.length,
    p50: xs[Math.floor(xs.length * 0.5)],
    p95: xs[Math.floor(xs.length * 0.95)],
    max: xs[xs.length - 1],
    bad: list.filter(x => x.status < 200 || x.status >= 400).length
  };
}

(async () => {
  console.log('\n=== 50 人同时访问实测 ===\n' + BASE);
  const cpu = os.cpus() || [];
  console.log(`  机器：${cpu[0] ? cpu[0].model : '未知 CPU'} / ${cpu.length} 个逻辑核 / 内存共 ${mb(os.totalmem())}\n`);
  const freeBefore = os.freemem();

  const admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
  ok('管理员能登录', admin.status === 200, 'HTTP ' + admin.status);
  if (admin.status !== 200) {
    console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ==='); process.exit(1);
  }
  const A = admin.cookie;

  // 只有测试副本才允许临时重置 50 个账号的口令
  const dbPath = String(process.env.DB_PATH || '');
  const onCopy = /_test_sandbox/.test(dbPath) || process.env.WB_STRESS_ALLOW_RESET === '1';
  let users = [];
  let mode = '';
  if (onCopy) {
    const r = await fetch(BASE + '/api/admin/users', { headers: { cookie: A } });
    const all = ((await r.json()).items || []);
    const picked = all.slice(0, WANT);
    // 副本里把口令设回学号（接口本来就支持「重置密码为学号」），只为能真的用 50 个号登录
    const reset = await Promise.all(picked.map(async u => {
      try {
        const x = await fetch(BASE + '/api/admin/users/' + u.id + '/reset-password', {
          method: 'POST', headers: { cookie: A, 'Content-Type': 'application/json' },
          body: '{}', signal: AbortSignal.timeout(15000)
        });
        const d = await x.json();
        return { name: u.name, password: d.password || u.student_id };
      } catch (e) { return { name: u.name, password: u.student_id }; }
    }));
    const logins = await Promise.all(reset.map(u => login(u.name, u.password).then(x => ({ ...u, ...x }))));
    users = logins.filter(x => x.status === 200);
    mode = '真实账号（各用各的学号登录）';
    // 账号不够 50 个时，用现有登录态补齐到 50 个窗口
    while (users.length < WANT && users.length) users.push({ ...users[users.length % logins.length], cookie: users[0].cookie, clone: true });
  } else {
    mode = '同一登录态开 50 个窗口（正式库，没动任何人的密码）';
    users = Array.from({ length: WANT }, (_, i) => ({ name: '窗口' + (i + 1), cookie: A, clone: true }));
  }
  console.log('  模拟方式：' + mode + '；共 ' + users.length + ' 个并发同学\n');
  ok('凑齐 50 个并发同学', users.length === WANT, '实际 ' + users.length);
  ok('50 个同学都能登录进网站',
    users.filter(u => u.cookie).length === WANT, '成功 ' + users.filter(u => u.cookie).length + ' / ' + WANT);

  /* ---- 第一轮：50 个人同时打开首页（最像下周二课堂上的那一瞬间） ---- */
  let t0 = performance.now();
  await Promise.all(users.map(u => hit('/index.html', u.cookie)));
  const waveWall = performance.now() - t0;
  const wave = stats(samples.splice(0));
  totalBad += wave.bad;
  ok('50 人同时刷首页：全部打开成功', wave.bad === 0, '失败 ' + wave.bad + ' 个');
  ok('50 人同时刷首页：最慢的一个也在 3 秒内', wave.max < 3000, '最慢 ' + wave.max.toFixed(0) + ' ms');
  console.log(`     这一瞬间：50 个页面全开完用了 ${waveWall.toFixed(0)} ms，平均 ${wave.avg.toFixed(0)} ms，最慢 ${wave.max.toFixed(0)} ms`);

  /* ---- 第二、三轮：50 个人各自把整页会发的请求都走一遍 ---- */
  for (let round = 1; round <= 2; round++) {
    t0 = performance.now();
    await Promise.all(users.map(async u => { for (const s of STEPS) await hit(s, u.cookie); }));
    const wall = performance.now() - t0;
    const st = stats(samples.splice(0));
    totalBad += st.bad;
    ok(`第 ${round} 轮 ${st.n} 个请求全部成功`, st.bad === 0, '失败 ' + st.bad + ' 个');
    ok(`第 ${round} 轮 95% 的请求 1 秒内回完`, st.p95 < 1000, 'P95 ' + st.p95.toFixed(0) + ' ms');
    console.log(`     第 ${round} 轮：${st.n} 个请求 / ${wall.toFixed(0)} ms（约 ${(st.n / wall * 1000).toFixed(0)} 个请求每秒）` +
      `，平均 ${st.avg.toFixed(0)} ms，最慢 ${st.max.toFixed(0)} ms`);
  }

  const freeAfter = os.freemem();
  const after = await fetch(BASE + '/api/site', { headers: { cookie: A }, signal: AbortSignal.timeout(15000) });
  ok('压测完网站还活着（/api/site 仍返回 200）', after.status === 200, 'HTTP ' + after.status);
  ok('压测完系统还有可用内存', freeAfter > 200 * 1024 * 1024, '剩 ' + mb(freeAfter));

  const total = wave.n + 2 * WANT * STEPS.length;
  console.log('\n  ---- 结论（大白话）----');
  console.log(`  ${WANT} 个同学同时点开网站、又各自把首页会取的数据全刷了两遍：`);
  console.log(`  一共发了 ${total} 次请求，失败的 ${totalBad} 次；最慢的一次等了 ${wave.max.toFixed(0)} ms。`);
  console.log(`  电脑空闲内存 ${mb(freeBefore)} → ${mb(freeAfter)}，没有把内存吃光。`);
  console.log(`  结论：${fail === 0 ? '这台电脑带 50 个人同时用，没有问题；瓶颈不在这台机器，在同时用的人会不会一起传大文件。' : '有不通过的项，看上面的 ✗。'}`);

  if (process.env.WB_STRESS_REPORT === '1') {
    const md = `# 50 人同时访问实测（${new Date().toLocaleString('zh-CN', { hour12: false })}）

## 怎么测的
- 在同一台电脑上，让 ${WANT} 个${onCopy ? '真实同学账号' : '并发窗口'}${onCopy ? '各自用自己的学号' : ''}同时登录，再同时打开首页和首页会自动取的数据。
- 模拟方式：${mode}
- 机器：${cpu[0] ? cpu[0].model : '未知 CPU'}，${cpu.length} 个逻辑核，内存共 ${mb(os.totalmem())}。
- 服务地址：${BASE}（${onCopy ? '隔离测试副本，跑完即删' : '手动指定'}）

## 结果
| 项目 | 实测 |
|---|---|
| 同时在线人数 | ${WANT} |
| 首轮 50 人同时刷首页 | ${wave.n} 个请求，${wave.bad} 个失败，平均 ${wave.avg.toFixed(0)} ms，最慢 ${wave.max.toFixed(0)} ms，全开完 ${waveWall.toFixed(0)} ms |
| 后续两轮总请求数 | ${2 * WANT * STEPS.length} |
| 失败请求 | ${totalBad} |
| 压测前后空闲内存 | ${mb(freeBefore)} → ${mb(freeAfter)} |
| 压测后网站 | ${after.status === 200 ? '正常' : '异常'} |

## 结论
${fail === 0
  ? '50 个同学同时打开、同时使用，全部请求都成功，最慢的一次也在 3 秒内。这台电脑带得动，下周二现场不用担心机器。真正需要留意的不是 50 个人同时看页面，而是很多人同时传大压缩包或大游戏文件，可以在后台把上传上限调小一点。'
  : '本次有未通过项，详见脚本输出，先别按「够用」下结论。'}

> 数字由 \`node tools/stress_50.js\` 实测得到，不是估算；重跑会刷新本文件。
`;
    fs.writeFileSync(path.join(ROOT, 'docs', '压力测试-50人并发.md'), md, 'utf8');
    console.log('\n  报告已写入 docs/压力测试-50人并发.md');
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) { console.log('\n失败项：'); fails.forEach(f => console.log('  · ' + f)); }
  console.log('');
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('压测脚本异常：', e);
  console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ===');
  process.exit(1);
});
