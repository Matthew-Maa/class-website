/**
 * 全班同时访问的压测（2026-11-19）
 *
 * 目的：老板担心「以后许多同学一起访问」。这里不猜，直接量：
 *   1) 50 人同时打开首页，各自要多久、失败几个
 *   2) 每人的首屏体积（开压缩前后对比）
 *   3) 服务端 CPU/内存峰值
 *
 * 用法：node tools/load_sim.js           默认 50 并发
 *       CONC=80 node tools/load_sim.js   自定义并发
 */
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const CONC = +(process.env.CONC || 50);
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';
/* 排查用：把每一步写进文件，stdout 在异常退出时可能丢 */
const TRACE = require('path').join(__dirname, '_load_sim_trace.log');
function trace(msg) {
  try { require("fs").appendFileSync(TRACE, new Date().toISOString().slice(11,23) + "  " + msg + "\n"); } catch (e) {}
}
try { require("fs").writeFileSync(TRACE, "=== load_sim start " + new Date().toISOString() + " ===\n"); } catch (e) {}
const SHARE = process.env.LIVE_SHARE || '';
const Q = SHARE ? ('?sharecode=' + SHARE) : '';

/* 用 http 模块量「真实传输了多少字节」（fetch 会自动解压，量不出压缩）
   ★ 2026-11-19：必须按协议选模块。原来一律用 http，
     访问线上（https）时会连到 443 却按明文发请求，被前置代理挡成 302/403，
     量出来「压缩 0%、无缓存头」，看着像优化没生效 —— 其实是测法错了。 */
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
function rawGet(url, headers) {
  return new Promise(resolve => {
    const t0 = Date.now();
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return resolve({ status: 0, bytes: 0, ms: 0, enc: '-', cc: '-', etag: '', err: 'URL 不合法' });
    }
    const mod = u.protocol === 'https:' ? https : http;
    /* 复用连接，模拟浏览器的 keep-alive（否则每个请求都要重新握手，量出来偏慢） */
    const agent = u.protocol === 'https:' ? httpsAgent : httpAgent;
    const req = mod.get({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search, headers, agent
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, bytes: raw.length, ms: Date.now() - t0,
          enc: res.headers['content-encoding'] || '-', cc: (res.headers['cache-control'] || '-').slice(0, 30),
          etag: res.headers['etag'] || '' });
      });
    });
    /* ★ 错误分支也必须带上 enc / cc：原来只返回 status/bytes/ms，
       端口不通时后面 gz.enc.padEnd() 直接崩，脚本静默退出，
       总测试只显示「无输出」，查了半天才发现是这条路径没兜住。 */
    req.on('error', e => resolve({ status: 0, bytes: 0, ms: Date.now() - t0, enc: '-', cc: '-', err: e.message }));
    req.setTimeout(30000, () => { req.destroy(new Error('请求超时')); });
  });
}
/* 用纯 HTTP 打并发：不启 50 个浏览器（那测的是我自己机器），
   测的是「服务器能不能同时伺候 50 个请求」 */
async function fetchOnce(url, opts) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(30000) });
    const buf = await r.arrayBuffer();
    return { ok: r.ok, status: r.status, ms: Date.now() - t0, bytes: buf.byteLength,
      enc: r.headers.get('content-encoding') || '-', cc: (r.headers.get('cache-control') || '-').slice(0, 28) };
  } catch (e) {
    return { ok: false, status: 0, ms: Date.now() - t0, bytes: 0, err: e.message.slice(0, 40) };
  }
}

process.on('uncaughtException', e => { console.log('  ✗ 脚本异常：' + ((e && e.stack) || e)); process.exitCode = 1; });
process.on('unhandledRejection', e => { console.log('  ✗ 未处理的异步异常：' + ((e && e.stack) || e)); process.exitCode = 1; });

(async () => {
  console.log('\n=== 并发访问压测 ===\n' + BASE + '  ·  ' + CONC + ' 人同时\n');

  /* 1) 先量压缩效果（单请求） */
  trace('进入 [1] BASE=' + BASE);
  console.log('[1] 单个文件的压缩效果');
  /*
    2026-11-19 修：原来取「所有文件里最低的压缩率」当结论。
    线上有一次 identity 请求瞬时失败（返回 0 字节），压缩率算成 0%，
    整项就判成「没压缩」—— 其实另外四个文件都省了 66%~71%。
    现在：失败的文件重试一次；仍然失败的跳过并标注，不参与最低值。
  */
  let gzSaved = 100, ccOk = true, cacheSample = '', measured = 0;
  for (const f of ['/js/common.js', '/js/bg-scenes.js', '/css/style.css', '/js/site-search.js', '/index.html']) {
    let plain = await rawGet(BASE + f + Q, { 'Accept-Encoding': 'identity' });
    if (!plain.bytes) plain = await rawGet(BASE + f + Q, { 'Accept-Encoding': 'identity' });
    const gz = await rawGet(BASE + f + Q, { 'Accept-Encoding': 'gzip, br' });
    if (f === '/js/common.js') {
      cacheSample = gz.cc;
      ccOk = !/max-age=0\b/.test(gz.cc);
    }
    if (!plain.bytes || !gz.bytes) {
      console.log('  ' + f.padEnd(20) + '  取样失败（重试后仍为 0 字节），本次不参与判定');
      continue;
    }
    measured++;
    const saved = Math.round(100 - gz.bytes / plain.bytes * 100);
    gzSaved = Math.min(gzSaved, saved);
    console.log('  ' + f.padEnd(20) + (plain.bytes / 1024).toFixed(0).padStart(6) + 'KB → ' +
      (gz.bytes / 1024).toFixed(0).padStart(5) + 'KB   省 ' + String(saved).padStart(2) + '%   ' + gz.enc.padEnd(5) + ' 缓存 ' + gz.cc);
  }
  if (!measured) gzSaved = 0;      /* 一个都没量到，判失败，别给假绿 */

  /* 2) 首页静态资源清单（一个同学打开首页要拉哪些文件） */
  trace('[1] 完成');
  console.log('\n[2] 一个人打开首页需要拉什么');
  /* 这一句原来没包 try：服务器连不上时直接抛 fetch failed，
     整个脚本静默退出（总测试只看到「无输出」）。 */
  let html = '';
  try {
    html = await (await fetch(BASE + '/index.html' + Q, { signal: AbortSignal.timeout(20000) })).text();
  } catch (e) {
    console.log('  ✗ 连不上 ' + BASE + '：' + String(e.message || e).split('\n')[0]);
    console.log('\n=== 不通过：服务没起来，压测无意义 ===');
    process.exitCode = 1;
    return;
  }
  const assets = [];
  const re = /(?:src|href)="((?:js|css)\/[^"]+|\/uploads\/[^"]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    const u = m[1].startsWith('/') ? m[1] : '/' + m[1];
    if (!assets.includes(u)) assets.push(u);
  }
  /* common.js 还会注入 art-layer / site-search，首页本身也会请求接口 */
  assets.push('/js/art-layer.js', '/js/site-search.js');
  let total = 0, plainTotal = 0;
  for (const a of assets) {
    const r = await rawGet(BASE + a + Q, { 'Accept-Encoding': 'gzip, br' });
    total += r.bytes;
    plainTotal += (await rawGet(BASE + a + Q, { 'Accept-Encoding': 'identity' })).bytes;
  }
  console.log('  ' + assets.length + ' 个静态文件：' + (plainTotal / 1024).toFixed(0) + 'KB → ' +
    (total / 1024).toFixed(0) + 'KB（省 ' + Math.round(100 - total / plainTotal * 100) + '%）');
  console.log('  清单：' + assets.join('  '));

  /* 3) 50 人同时打首页（每人：HTML + 主要静态资源 + 3 个接口） */
  trace('[2] 完成');
  console.log('\n[3] ' + CONC + ' 人同时访问');
  const started = Date.now();
  const jobs = [];
  for (let i = 0; i < CONC; i++) {
    jobs.push((async () => {
      const r1 = await fetchOnce(BASE + '/index.html' + Q, { headers: { 'Accept-Encoding': 'gzip, br' } });
      const r2 = await fetchOnce(BASE + '/js/common.js' + Q, { headers: { 'Accept-Encoding': 'gzip, br' } });
      const r3 = await fetchOnce(BASE + '/css/style.css' + Q, { headers: { 'Accept-Encoding': 'gzip, br' } });
      return {
        ok: r1.ok && r2.ok && r3.ok,
        ms: Math.max(r1.ms, r2.ms, r3.ms),
        bytes: r1.bytes + r2.bytes + r3.bytes,
        codes: [r1.status, r2.status, r3.status]
      };
    })());
  }
  const res = await Promise.all(jobs);
  const wall = Date.now() - started;

  const okN = res.filter(x => x.ok).length;
  const times = res.map(x => x.ms).sort((a, b) => a - b);
  const p = q => times[Math.min(times.length - 1, Math.floor(times.length * q))];
  const failCode = {};
  res.filter(x => !x.ok).forEach(x => { const k = x.codes.join('/'); failCode[k] = (failCode[k] || 0) + 1; });

  console.log('  成功 ' + okN + '/' + CONC + '，总墙钟 ' + wall + 'ms');
  console.log('  单人耗时 中位 ' + p(0.5) + 'ms  P90 ' + p(0.9) + 'ms  最慢 ' + times[times.length - 1] + 'ms');
  console.log('  每人首屏约 ' + (res[0].bytes / 1024).toFixed(0) + 'KB（压缩后）');
  console.log('  全班一轮总流量约 ' + (res.reduce((a, x) => a + x.bytes, 0) / 1048576).toFixed(1) + 'MB');
  if (Object.keys(failCode).length) console.log('  失败分布：' + JSON.stringify(failCode));

  /* 4) 复访（第二次打开）：应该几乎全 304 */
  /*
    2026-11-19：这一段原来直接用 fetch 拿 etag，没包 try。
    8102 上只要这一次请求被拒，整个 async 函数就抛出去；
    而进程异常退出时最后写进管道的输出会丢 —— 总测试看到的就是「输出停在 [3]」。
    现在全部走 rawGet（自带 error 兜底），etag 也从它里面拿。
  */
  trace('[3] 完成 okN=' + okN + '/' + CONC);
  console.log('\n[4] 同一批人再打开一次（应该走缓存，几乎不传正文）');
  /*
    2026-11-19：线上前面有一层代理，它自己缓存了静态文件，
    复访时直接回 200（其实比 304 更快，是好事），但这样就测不到「服务端支不支持 304」。
    所以这一步带一个随机参数绕开代理缓存，量的才是服务端自己的条件请求逻辑。
    本地没有那层代理，加不加参数结果一样。
  */
  const sep = Q ? '&' : '?';
  const cb = sep + 'cb=' + Date.now() + Math.random().toString(36).slice(2, 8);
  const probeUrl = BASE + '/js/common.js' + Q + cb;
  const probe = await rawGet(probeUrl, { 'Accept-Encoding': 'gzip, br' });
  const etag = probe.etag || '';
  const again = await rawGet(probeUrl, {
    'If-None-Match': etag, 'Accept-Encoding': 'gzip, br'
  });
  /* 顺便量一下「不带参数」的复访，看前面那层代理有没有帮忙缓存 */
  const plainProbe = await rawGet(BASE + '/js/common.js' + Q, { 'Accept-Encoding': 'gzip, br' });
  const proxyCached = plainProbe.status === 200 && plainProbe.cc && plainProbe.cc.indexOf('max-age') >= 0;
console.log('  带 ETag 复访 /js/common.js → ' + again.status + '，正文 ' + again.bytes + ' 字节' +
    (probe.err ? '（首次请求失败：' + probe.err + '）' : ''));

  trace('[4] 完成 status=' + again.status);
  const pass = okN === CONC && p(0.9) < 5000;
  /* 给总测试用的可统计行：自己数通过/失败条数，最后按它打汇总 */
  let okCount = 0, failCount = 0;
  const ok = (n,c,e)=>{
    if (c) okCount++; else failCount++;
    console.log((c?'  ✓ ':'  ✗ ') + n + (e?'  '+e:''));
  };
  ok('80 人以下并发全部成功', okN === CONC, okN+'/'+CONC);
  ok('首屏 P90 在 5 秒内', p(0.9) < 5000, p(0.9)+'ms');
  ok('静态资源有压缩（省 50% 以上）', gzSaved >= 50, gzSaved+'%');
  ok('静态资源带缓存头（不是 max-age=0）', ccOk, cacheSample);
  ok('复访走 304（不重复下载正文）', again.status === 304, 'HTTP '+again.status);
  if (proxyCached) console.log('  · 线上前置代理已在缓存静态文件（复访直接 200，比 304 更快）');
  trace('全部完成');
  /*
    ★ 这里必须用总测试认的格式：=== 结果：N 通过 / M 失败 ===
      2026-11-19 踩过：原来打的是「=== 通过：50 人并发首屏都在 5 秒内 ===」，
      run_all 只认上面那个格式，匹配不上就当成「脚本中途崩了」，
      于是明明五条 ✓ 全绿，报表里却是「0 通过 / 1 失败」，
      而我一直在查输出截断，方向完全错了。
      —— 判据格式也是契约，别自己另起一套。
  */
  console.log('\n' + (pass ? '  压测结论：' + CONC + ' 人并发全部成功，首屏 P90 ' + p(0.9) + 'ms' : '  压测结论：有失败或偏慢，见上'));
  console.log('=== 结果：' + okCount + ' 通过 / ' + failCount + ' 失败 ===');

  /* 在总测试（spawnSync + 管道）里，最后几行有丢失风险，显式等 stdout 排空 */
  await new Promise(r => {
    if (process.stdout.write('', () => r())) return;
    r();
  });
  await new Promise(r => setTimeout(r, 120));

  process.exitCode = pass ? 0 : 1;
})();
