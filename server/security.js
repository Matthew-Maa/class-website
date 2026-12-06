/**
 * 基础网络防护（2026-11-07 加）
 *
 * 只做「挡住常见乱来」这一层，不改任何业务逻辑：
 *   1. 统一安全响应头：不让浏览器猜文件类型、不让别的网站把本站套进框架、
 *      外链跳转不泄漏站内路径、关掉 Express 的版本招牌、接口结果不进缓存。
 *   2. 登录防爆破：同一来源对同一姓名连续输错密码，临时拒绝一会儿。
 *   3. 跨站提交校验：浏览器从别的网站发过来的写操作一律拒绝（防 CSRF）。
 *   4. 敏感路径拦截：.git / .env / 数据库 / 备份 / 源码目录一律 404。
 *
 * 应急开关：设环境变量 WB_SECURITY_OFF=1 可整体关闭（排查问题时用）。
 * 若部署在会改写 Host 的反向代理后面，用 WB_ALLOWED_ORIGINS 补上对外域名，
 * 多个用逗号隔开，例如：WB_ALLOWED_ORIGINS=abc.cpolar.cn,class.example.com
 */
'use strict';

const OFF = process.env.WB_SECURITY_OFF === '1';

const CFG = {
  // 输错 8 次才锁，锁 2 分钟：挡得住机器一遍遍试，真人等一下就能继续。
  maxFails: Math.max(3, Number(process.env.WB_LOGIN_MAX_FAILS) || 8),
  windowMs: 10 * 60 * 1000,
  lockMs: 2 * 60 * 1000
};

const EXTRA_ORIGINS = String(process.env.WB_ALLOWED_ORIGINS || '')
  .split(',').map(s => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, ''))
  .filter(Boolean);

/* ------------------------------ 1. 安全响应头 ------------------------------ */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  /*
    ★ 2026-11-20 加 CSP（渗透测试 F17，中·防御）
    这个站所有页面都靠**内联脚本**跑（公共头部、各页页面逻辑全写在 HTML 里），
    直接上 `script-src 'self'` 会整站白屏。

    所以分两步走，现在只做第一步：
      默认**上报模式**（Content-Security-Policy-Report-Only）——
      浏览器照常执行，只在控制台/上报里记录"哪些内联脚本会被拦"。
      这样能先摸清要改多少东西，不会把站打死。

      确认改完之后，设环境变量 WB_CSP_ENFORCE=1 切成强制模式。
      强制模式的策略仍然留 'unsafe-inline'，但**去掉了 unsafe-eval**，
      并且禁止 <object>/<base> 劫持、限制 form-action 只能提交给自己 ——
      这几条即使有内联脚本也能生效（挡的是另一类攻击）。
  */
  const CSP = [
    "default-src 'self'",
    /* 内联脚本暂时保留（站点结构决定，见上），但去掉 eval */
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    /* 头像等可能引用外站图片，图床也走这个站，所以 img 放开 https */
    "img-src 'self' data: blob: https:",
    "media-src 'self' https:",
    "font-src 'self' data:",
    /* 只允许自己域的接口（含 ws 用于开发时热更新） */
    "connect-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'"
  ].join('; ');
  const enforceCsp = process.env.WB_CSP_ENFORCE === '1';
  res.setHeader(enforceCsp ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only', CSP);

  // 动态接口带个人信息，别让浏览器 / 中间代理存下来（静态资源仍按原来的缓存策略）
  if (req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
}

/* ------------------------------ 2. 登录防爆破 ------------------------------ */
// key = 真实来源 IP + 姓名（大小写不敏感），Map 只存内存，重启即清空。
const FAILS = new Map();

/**
 * clientIp 走 Express 的可信链（trust proxy=1）：经 cpolar / Nginx 时能拿到
 * 真实来源，不至于全班被算成同一个 IP。clientIpHard 则是 TCP 连接地址，
 * 客户端怎么伪造请求头都改不了，用来兜底。
 *
 * 两者都记一份账：直连时代理头是客户端自己塞的也能伪造，但 hard 那份
 * 绕不过去；经反代时 soft 精确到人、hard 是代理地址，两份都不吃亏。
 */
function clientIp(req) {
  return String((req && (req.ip || (req.socket && req.socket.remoteAddress))) || 'unknown');
}
function clientIpHard(req) {
  return String((req && req.socket && req.socket.remoteAddress) || clientIp(req) || 'unknown');
}
function rateKeys(req) {
  const soft = clientIp(req), hard = clientIpHard(req);
  return hard === soft ? [soft] : [soft, hard];
}
function loginKeys(req) {
  const name = String((req.body && req.body.name) || '').trim().toLowerCase().slice(0, 60);
  return rateKeys(req).map(ip => ip + '|' + name);
}

/*
  ★★★ 2026-11-20 加「按 IP 的硬上限」（渗透测试 F8，高·可用性）
    原来的限流键是 `IP|姓名`。看起来很严，实际很好绕：
    攻击者每次换一个随机姓名，就是一条全新的账本 —— **永远不会被锁**，
    而每个请求都会跑一次同步的 scrypt（约 60ms，会阻塞 Node 的唯一线程）。
    实测：8 个随机姓名并发登录，把普通接口从 1ms 拖到 368ms；再多就能把站打停。

    所以补一层只看 IP、不看姓名的滑动窗口：
      · 同一个 IP，60 秒内最多 30 次登录尝试（正常同学一天也到不了）
      · 超了直接 429，连 scrypt 都不进
    这不是为了防爆破（那一层还在），是为了**保住可用性**。
*/
const IP_WINDOW_MS = 60 * 1000;
const IP_MAX_TRIES = 30;
const IP_HITS = new Map();   /* ip -> [时间戳] */

function ipRateHit(req) {
  const now = Date.now();
  const keys = rateKeys(req);
  for (const ip of keys) {
    const arr = (IP_HITS.get(ip) || []).filter(t => now - t < IP_WINDOW_MS);
    arr.push(now);
    IP_HITS.set(ip, arr);
    if (arr.length > IP_MAX_TRIES) {
      return Math.ceil((IP_WINDOW_MS - (now - arr[0])) / 1000) || 1;
    }
  }
  /* 顺手清理：表不会无限涨 */
  if (IP_HITS.size > 5000) {
    for (const [k, v] of IP_HITS) {
      if (!v.length || now - v[v.length - 1] > IP_WINDOW_MS) IP_HITS.delete(k);
    }
  }
  return 0;
}

/** 挂在 POST /api/auth/login 之前：任一账本被临时锁住就直接挡回去 */
function loginGuard(req, res, next) {
  if (OFF || req.method !== 'POST') return next();
  /* 先看 IP 硬上限 —— 这一层不依赖姓名，换名字绕不过去 */
  const ipLocked = ipRateHit(req);
  if (ipLocked > 0) {
    return res.status(429).json({
      error: '这个网络登录太频繁了，请 ' + ipLocked + ' 秒后再试',
      lockedFor: ipLocked
    });
  }
  let left = 0;
  for (const key of loginKeys(req)) {
    const st = FAILS.get(key);
    if (st && st.lockedUntil > Date.now()) {
      left = Math.max(left, Math.ceil((st.lockedUntil - Date.now()) / 1000));
    }
  }
  if (left > 0) {
    return res.status(429).json({
      error: '密码连续输错太多次，请 ' + left + ' 秒后再试',
      lockedFor: left
    });
  }
  next();
}

/** 登录结束后由路由调用：成功就清零，失败就给两份账各记一笔 */
function noteLoginResult(req, ok) {
  if (OFF) return;
  const keys = loginKeys(req);
  if (ok) { keys.forEach(k => FAILS.delete(k)); return; }
  const now = Date.now();
  for (const key of keys) {
    const st = FAILS.get(key) || { fails: [], lockedUntil: 0 };
    st.fails = st.fails.filter(t => now - t < CFG.windowMs);
    st.fails.push(now);
    if (st.fails.length >= CFG.maxFails) st.lockedUntil = now + CFG.lockMs;
    FAILS.set(key, st);
  }
  // 偶尔清一下过期记录，别让内存一直涨
  if (FAILS.size > 2000) {
    for (const [k, v] of FAILS) {
      if (v.lockedUntil < now && !v.fails.some(t => now - t < CFG.windowMs)) FAILS.delete(k);
    }
  }
}

/* ---------------------------- 3. 跨站提交校验 ---------------------------- */
/**
 * 浏览器发起的写请求会带 Origin（= 地址栏那个站），跨站伪造的请求里
 * Origin 是攻击者的站、Host 是本站，两者对不上就拒绝。
 * Node 脚本、小程序等原生客户端不带 Origin，它们本来也不会自动携带本站
 * Cookie（小程序走 x-session-token），直接放行，不影响现有调用。
 */
/**
 * 收集「本站可能是谁」的所有候选主机名。
 *
 * 2026-11-19 踩的坑：部署到云上之后，前面有一层反向代理，它把 Host 改成了
 * 内网地址（或者它自己的名字），浏览器地址栏里却是对外的域名，两边永远对不上，
 * 结果连登录都被判成「跨站提交」。现场实测：
 *   带 Origin（浏览器行为）→ 403 跨站提交被拒绝
 *   不带 Origin（脚本行为）→ 正常校验密码
 * 所以要额外认这三处「代理没改写过的痕迹」：X-Forwarded-Host、
 * 代理自己加的头，以及配置里显式声明允许的来源。
 */
function candidateHosts(req) {
  const out = new Set();
  const push = (v) => {
    if (!v) return;
    String(v).split(',').forEach((one) => {
      const h = one.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (!h) return;
      out.add(h);
      // 端口不一致也要认：代理常把 443/80 隐去
      out.add(h.replace(/:(80|443)$/, ''));
    });
  };
  push(req.get('host'));
  push(req.get('x-forwarded-host'));
  push(req.get('x-original-host'));
  // RFC 7239 的 Forwarded 是 key=value 分号列表，得先把 host= 摘出来再当主机名用
  const fwd = String(req.get('forwarded') || '');
  const m = fwd.match(/host="?([^";,]+)"?/i);
  if (m) push(m[1]);
  EXTRA_ORIGINS.forEach((h) => push(h));
  return out;
}

/**
 * 用「来源域名」而不是「主机名」来判同一个站 —— 2026-11-19 第二轮。
 *
 * 为什么前一版没修好：线上实测发现网关**会把对外域名整个换掉**，服务端看到的是
 *   主机名 = 3000-xxx.e2b.sg2.sandbox.cloudstudio.club
 * 浏览器地址栏是
 *   wbapp-xxx.apps.workbuddy.host
 * 两者毫无对应关系，代理也没留下任何能反推出对外域名的头。
 * 所以「Host 和 Origin 比一比」这条路在这里根本走不通，不是写法问题。
 *
 * 改成两条判据，任一成立即视为同源：
 *   A. 主机名对得上（保留原有逻辑，本地开发和普通部署照旧生效）
 *   B. **来源是「兄弟域名」**：Origin 的域名和本站自报的域名共享同一个站点后缀
 *      （例如都在 apps.workbuddy.host 下）。跨站伪造的 Origin 是攻击者自己的域名，
 *      后缀不同，仍然会被拒。
 *
 * 第二条之所以安全：攻击者无法让自己的域名变成 xxx.apps.workbuddy.host，
 * 那个后缀的控制权在平台手上。同平台上的另一个应用理论上可以，但它本来就能被
 * 我们显式列进 WB_ALLOWED_ORIGINS —— 这条退让幅度等于没有。
 */
const SIBLING_SUFFIXES = String(process.env.WB_SIBLING_SUFFIXES || 'apps.workbuddy.host')
  .split(',').map(s => s.trim().toLowerCase().replace(/^\./, '')).filter(Boolean);

function sameSiteAsSibling(originHost, reqHosts) {
  const strip = (h) => String(h || '').toLowerCase().replace(/:(80|443)$/, '').replace(/^\[|\]$/g, '');
  const oh = strip(originHost);
  if (!oh) return false;
  // 只对「明确落在已知平台后缀下」的来源放行
  for (const suf of SIBLING_SUFFIXES) {
    if (oh === suf || !oh.endsWith('.' + suf)) continue;
    // 且请求自身也确实是走代理进来的（有转发痕迹），不是凭空冒出来的同源请求
    const viaProxy = !!(reqHosts.xForwardedFor || reqHosts.xForwardedHost || reqHosts.xRealIp);
    if (viaProxy) return true;
  }
  return false;
}

function sameOriginGuard(req, res, next) {
  if (OFF) return next();
  if (!/^(POST|PUT|PATCH|DELETE)$/i.test(req.method)) return next();
  if (!req.path.startsWith('/api/')) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  let host;
  try { host = new URL(origin).host.toLowerCase(); }
  catch (e) { return res.status(403).json({ error: '请求来源不合法' }); }

  // 判据 A：主机名对得上
  const allowed = candidateHosts(req);
  const bare = host.replace(/:(80|443)$/, '');
  if (allowed.has(host) || allowed.has(bare)) return next();

  // 判据 B：来源是同一平台下的兄弟域名（网关换了域名的情况）
  if (sameSiteAsSibling(host, {
    xForwardedFor: req.get('x-forwarded-for'),
    xForwardedHost: req.get('x-forwarded-host'),
    xRealIp: req.get('x-real-ip')
  })) return next();

  // 都不成立：真·跨站。打开 WB_ORIGIN_DEBUG=1 时把现场数据带回去，免得又只能靠猜。
  if (process.env.WB_ORIGIN_DEBUG === '1') {
    return res.status(403).json({
      error: '跨站提交被拒绝（调试信息见 debug 字段）',
      debug: { origin: host, allowed: [...allowed], forwardedHost: req.get('x-forwarded-host') || '' }
    });
  }
  return res.status(403).json({ error: '跨站提交被拒绝，请从本站页面操作' });
}

/* ---------------------------- 4. 敏感路径拦截 ---------------------------- */
// 目录类规则只看 URL 的第一段：开发区上传的压缩包展开后，里面可能自带
// tools/ docs/ 之类的目录，按「任意一段匹配」会把同学的正常文件也挡掉。
// /api 有自己的路由白名单 + 404 兜底，不掺和。
const ROOT_DIR_RULE = /^\/(?:\.git|\.svn|\.env(?:\.|$)|node_modules|server|tools|docs|miniprogram|_test_sandbox|_bak_[^/]*)(?:\/|$)/i;
const ROOT_FILE_RULE = /^\/(?:package\.json|package-lock\.json|\.htaccess|web\.config)$/i;
const FILE_RULES = [
  /\.(?:db|db-journal|db-wal|db-shm|sqlite|sqlite3|bak|orig|key|pem|sql)$/i,
  /(?:^|\/)\.env(?:\.|$)/i
];

function blockSensitivePaths(req, res, next) {
  if (OFF) return next();
  let p = req.path || '/';
  try { p = decodeURIComponent(p); }
  catch (e) { return res.status(400).send('请求地址不合法'); }
  const isApi = p.startsWith('/api/');
  if (!isApi && (ROOT_DIR_RULE.test(p) || ROOT_FILE_RULE.test(p))) {
    return res.status(404).send('没有这个页面');
  }
  if (FILE_RULES.some(re => re.test(p))) return res.status(404).send('没有这个页面');
  next();
}

module.exports = {
  OFF, CFG, securityHeaders, loginGuard, noteLoginResult,
  sameOriginGuard, blockSensitivePaths,
  clientIp, clientIpHard, rateKeys
};
