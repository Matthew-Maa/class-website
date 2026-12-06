/**
 * 班级空间 服务端入口
 * 技术栈：Node.js + Express + SQLite（better-sqlite3）
 * 零外部服务依赖，单文件数据库，可直接部署到任意云服务器。
 */
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');

const { db, DB_PATH } = require('./db');
const auth = require('./auth');
const birthday = require('./birthday');
const todoLinks = require('./todo_links');
const siteLimits = require('./limits');
const { DEFAULT_HERO_DAILY } = require('./hero_daily');
const security = require('./security');
/* 静态资源的压缩 + 缓存（零依赖，用 Node 自带 zlib） */
const { compressionAndCache } = require('./middleware/serve-optimized');
/* 静态资源根目录：多处要用，统一一处，别到处都是 path.join(__dirname,'..','public') */
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const app = express();
const PORT = process.env.PORT || 8101;
const HOST = process.env.HOST || '0.0.0.0';

/*
  ★★★ 2026-11-20 改 trust proxy（渗透测试 F5，中高）
    原来是 `app.set('trust proxy', 1)` —— 采信一层代理写进来的 X-Forwarded-For。
    问题：`trust proxy = 1` 的含义是「相信最近一跳」，而**直连时那一跳就是客户端自己**，
    于是任何人加一个 `X-Forwarded-For: 10.1.2.3` 就能让 req.ip 变成 10.1.2.3。
    实测后果：普通同学申报「在校状态」时带上这个头，班委看到的位置就变成"校园内网"，
    等于绕过了"IP 定位核对"这个设计目的。

    现在的做法：默认**完全不信**任何代理头（trust proxy = false），req.ip 恒等于 TCP 连接地址。
    只有明确部署在反向代理后面时，才设环境变量 WB_TRUST_PROXY=1 打开。
    —— 宁可少一个功能，也不能让"看起来在内网"这种假信息骗过班委。

    注意：如果线上是隧道部署（cloudflared/cpolar），打开后所有请求的 remoteAddress
    也会变成 127.0.0.1，那时"按 IP 定位"本身就没有意义了，应当在页面上明说。
*/
const TRUST_PROXY = process.env.WB_TRUST_PROXY === '1';
app.set('trust proxy', TRUST_PROXY ? 1 : false);
// 别在响应头里告诉别人「我是 Express」，少给扫站工具递线索
app.disable('x-powered-by');

// 基础网络防护：敏感路径 → 安全头 → 请求体 → 跨站校验 → 登录限速
app.use(security.blockSensitivePaths);
app.use(security.securityHeaders);

app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));
app.use(cookieParser());
app.use(security.sameOriginGuard);
app.use(auth.attachUser);
// 登录接口单独限速，必须挂在 /api/auth 路由之前
app.use('/api/auth/login', security.loginGuard);

/*
  公开站点配置（无需登录即可读取，用于登录页展示班级名）

  ★★★ 2026-11-20 删掉 ?probe=1 诊断（渗透测试 F12）
    这段是 11-19 排查跨站误伤时临时加的，注释里自己也写了"定位完就删掉"。
    它的问题比"临时"严重得多：匹配规则里有 `cookie`，
    所以任何人不登录、只要在地址后面加 `?probe=1`，就能让服务器
    **把请求里的完整 Cookie（含 session token）回显出来** ——
    配合一个能让人"访问指定链接"的场景（比如发到群里），就能直接偷会话。

    现在整段删除。以后要排查代理头，用 WB_DEV_TOOLS=1 在本地开，别放在线上。
*/
app.get('/api/site', (req, res) => {
  const rows = db.prepare('SELECT * FROM settings').all();
  const obj = {}; for (const r of rows) obj[r.key] = r.value;
  /*
    2026-11-22：首屏那句「每日一句」以前写死在 index.html 里，改一句要重新发布整站。
    现在存在 settings.hero_daily（JSON 数组），站长和老师在后台就能增删改。

    这里顺手解析好再给前端：settings 里的值一律是字符串，让每个页面各自 JSON.parse
    迟早会有人漏 try/catch —— 一句坏数据把整个首屏搞白，不值得。
    解析失败（老库没这项、或者被人写坏了）就退回默认那几句，页面永远有内容。
  */
  let daily = null;
  try {
    const raw = obj.hero_daily;
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) daily = arr.filter(x => typeof x === 'string' && x.trim());
    }
  } catch (e) { daily = null; }
  res.json({
    settings: obj,
    heroDaily: (daily && daily.length) ? daily : DEFAULT_HERO_DAILY,
    limits: siteLimits.publicLimits(),
    logged: !!req.user,
    user: req.user ? {
      id: req.user.id, name: req.user.name, role: req.user.role,
      theme: req.user.theme || 'auto', accent: req.user.accent || 'blue',
      density: req.user.density || 'comfortable',
      click_effects: req.user.click_effects || '',
      remind_enabled: req.user.remind_enabled === 0 ? 0 : 1
    } : null
  });
});

// 业务路由
const uploadRouter = require('./routes/upload');
app.use('/api/auth', require('./routes/auth').router);
app.use('/api/upload', uploadRouter);
app.use('/api/gallery', require('./routes/gallery'));
app.use('/api/notices', require('./routes/notices'));
app.use('/api/birthday', require('./routes/birthday'));
app.use('/api/forum', require('./routes/forum'));
app.use('/api/teambuilding', require('./routes/teambuilding'));
app.use('/api/exam', require('./routes/exam'));
app.use('/api/todos', require('./routes/todos'));
app.use('/api/works', require('./routes/works'));
app.use('/api/resources', require('./routes/resources'));
app.use('/api/feedback', require('./routes/feedback'));
app.use('/api/repos', require('./routes/repos'));
app.use('/api/drafts', require('./routes/drafts'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/league', require('./routes/league'));   // 班级团建（学习内容 + 点开链接后才能打卡）
app.use('/api/fun', require('./routes/fun'));         // 休闲区（网站自带小游戏 + 站长自建游戏库）
app.use('/api/links', require('./routes/links'));     // 网站链接大全（十项需求 5）
app.use('/api/campus', require('./routes/campus').router);   // 在校状态 / 请假 / 身体状况（十项需求 1、2）
app.use('/api/helps', require('./routes/helps'));     // 求助 / 悬赏（十项需求 7）
app.use('/api/ctf', require('./routes/ctf'));         // CTF 靶场（十项需求 8）
app.use('/api/identity', require('./routes/identity')); // 班徽 / 班服 / 班歌（投票 + 上传）

// 上传目录：即便白名单已挡住脚本类文件，这里再加一层保险。
// 注意必须挂载 uploadRouter.UPLOAD_ROOT（而不是 public/uploads），
// 否则用 UPLOAD_ROOT 环境变量指向别处时，上传的文件会取不到。
/*
  源码包白名单（2026-11-20）
  ------------------------------------------------------------------
  起因：开发区的「完整源码」包里曾经带着 server/roster.js（全班真实姓名 + 学号）。
  重新打包时本地把旧包删了，但**发布是整目录上传、不会删掉服务器上的旧文件** ——
  那些含真实名单的包还躺在服务器上，只要有人手里有旧链接就还能下载。

  所以在静态托管之前加一道：/uploads/repo_archives/ 下的文件，
  必须在数据库 repos 表里有对应记录才放行。旧包失去了记录，自然就下载不到了。

  这样以后也安全：任何人想绕过页面直接猜 URL 拿包，都拿不到。
*/
app.use('/uploads/repo_archives', (req, res, next) => {
  const name = path.basename(req.path);
  if (!name || name === '/') return next();
  try {
    const row = db.prepare(
      "SELECT 1 FROM repos WHERE status = 'normal' AND archive_url LIKE ?"
    ).get('%/' + name);
    if (!row) return res.status(404).type('txt').send('这个源码包已下线或不存在');
  } catch (e) {
    /* 数据库异常时不要连带把上传文件全挡住，交给后面的静态服务 */
  }
  next();
});

/*
  演练沙盒的身份标记（2026-11-20）
  ------------------------------------------------------------------
  站长要把外部 AI 接进来打副本。风险是：外部 AI 一旦配错端口打到真站，
  它会为了"证明漏洞存在"一直做到成功为止 —— **会真删数据**。

  真站和沙盒的接口内容一模一样，光看数据分不出哪边是副本。所以由沙盒进程
  自己声明身份（测试实例启动时可传 WB_ARENA=1），这里做两件事：
    · 每个响应加一个响应头 X-Arena-Sandbox: 1
    · 每个 HTML 页面顶部插一条醒目横幅
  这样外部 AI 能自证"我打的是副本"，配错了一眼就发现。
  这个分支在真站上永不触发（真站没有这个环境变量）。
*/
const IS_ARENA = process.env.WB_ARENA === '1';
if (IS_ARENA) {
  app.use((req, res, next) => {
    res.setHeader('X-Arena-Sandbox', '1');
    next();
  });
}

app.use('/uploads', (req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  next();
});
app.use('/uploads', express.static(uploadRouter.UPLOAD_ROOT, {
  index: false, dotfiles: 'ignore', fallthrough: true, maxAge: '7d'
}));

/*
  已下线的页面（2026-11-20）
  ------------------------------------------------------------------
  「在校状态」板块按站长要求下线了。本地文件已归档到 _下线归档/，
  但发布是「整目录上传」，云端不会自动删掉旧文件 —— 实测发布后
  /campus.html 仍然返回 200 和完整页面。
  所以在这里拦一道：直接访问旧地址的人（书签、别处链接）会被送回通知页，
  不会看到一个已经没人维护的页面。
  将来要恢复：把文件从 _下线归档/ 搬回 public/，再把这里那行删掉。
*/
const RETIRED_PAGES = {
  '/campus.html': '/notices.html'
};
app.get(Object.keys(RETIRED_PAGES), (req, res) => {
  res.redirect(302, RETIRED_PAGES[req.path]);
});

// 站点图标：部分浏览器/爬虫仍会直接请求 /favicon.ico，统一回落到 SVG 图标，避免 404 噪音
app.get('/favicon.ico', (req, res) => {
  res.type('image/svg+xml').sendFile(path.join(__dirname, '..', 'public', 'favicon.svg'));
});

// 网站自带小游戏（public/games/）：这些是随站发布的开源小游戏，和班级其他内容一样要登录。
// 必须挂在通用静态托管之前，且末尾要有 404 兜底：否则文件不存在时请求会 fallthrough
// 到下面的 express.static(public)，绕过这里的登录判断，把没登录的人也放进去。
app.use('/games',
  (req, res, next) => {
    if (!req.user) return res.redirect('/login.html');
    next();
  },
  express.static(path.join(__dirname, '..', 'public', 'games'), {
    index: 'index.html', dotfiles: 'ignore', fallthrough: true
  }),
  (req, res) => res.status(404).send('没有这个游戏')
);

// 后台页面：没登录就不把界面发出去。
// 数据本身有接口鉴权，但页面源码里带着操作入口和示例文字，不该给陌生人看。
app.get('/admin.html', (req, res, next) => {
  if (!req.user) return res.redirect('/login.html');
  next();
});

// 静态资源
/*
  2026-11-19 加压缩与缓存：
    原来静态文件一律 Cache-Control: max-age=0 且不压缩，
    每开一页都要把 common.js(54KB) + bg-scenes.js(51KB) + style.css(50KB) 原样重下一遍。
    全班 50 人一起用的时候，这是最实在的瓶颈。
  这一层必须挂在 express.static 之前：命中就由它直接发（带 gzip/br 与缓存头），
  没命中（目录、非法路径）就 next() 交给后面原本的静态服务。
*/
app.use(compressionAndCache(PUBLIC_DIR));
app.use(express.static(PUBLIC_DIR));

// 404 (API)
app.use('/api', (req, res) => res.status(404).json({ error: '接口不存在' }));

// 错误处理：4xx 保留原本能帮用户改错的提示；5xx 只回一句人话，
// 内部报错（数据库路径、SQL、调用栈）只写进服务端日志，不往外递。
app.use((err, req, res, next) => {
  console.error('[error]', err);
  if (res.headersSent) return next(err);
  const status = Number(err.status || err.statusCode) || 500;
  const safe = status >= 400 && status < 500;
  res.status(status).json({ error: safe ? (err.message || '请求有误') : '服务器开小差了，请稍后再试' });
});

const server = app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  ┌────────────────────────────────────────────┐');
  console.log('  │   班级空间 已启动   │');
  console.log('  └────────────────────────────────────────────┘');
  console.log(`  本机访问:   http://localhost:${PORT}`);
  console.log(`  数据库:     ${DB_PATH}`);
  console.log(`  上传目录:   ${uploadRouter.UPLOAD_ROOT}`);
  console.log('');
});

/* 生日照片「次日自动清除」：启动时先清一次，之后每小时兜底一次 */
try {
  const n = birthday.cleanupExpired();
  if (n) console.log(`[birthday] 启动清理：已移除 ${n} 张过期生日照片`);
} catch (e) { console.warn('[birthday] 启动清理失败：', e.message); }
setInterval(() => {
  try {
    const n = birthday.cleanupExpired();
    if (n) console.log(`[birthday] 定时清理：已移除 ${n} 张过期生日照片`);
  } catch (e) { /* 定时任务失败不致命 */ }
}, 3600 * 1000).unref();

/* 代办「活动结束自动删除链接 / 二维码」：
   启动时清一次 + 每 5 分钟兜底；另外每次打开代办列表 / 拉提醒时也会顺手清一次，
   这样就算服务一直不重启，活动一结束、下一位同学点进来就看不到失效二维码了。 */
try {
  const r = todoLinks.cleanupExpiredLinks();
  if (r.todos || r.signups) console.log(`[todo] 启动清理：代办 ${r.todos} 条、报名 ${r.signups} 条已结束活动的链接/二维码已清除（${r.files} 个图片文件）`);
} catch (e) { console.warn('[todo] 启动清理失败：', e.message); }
setInterval(() => {
  try {
    const r = todoLinks.cleanupExpiredLinks();
    if (r.todos || r.signups) console.log(`[todo] 定时清理：代办 ${r.todos} 条、报名 ${r.signups} 条已结束活动的链接/二维码已清除（${r.files} 个图片文件）`);
  } catch (e) { /* 定时任务失败不致命 */ }
}, 5 * 60 * 1000).unref();

// 端口被占用时给一句人话，而不是甩一坨调用栈
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('');
    console.error(`  [启动失败] 端口 ${PORT} 已被占用。`);
    console.error('  如果网站本来就在运行，那不用再开 —— 直接打开浏览器访问：');
    console.error(`      http://localhost:${PORT}`);
    console.error('  如果打不开，说明占用端口的不是它：关掉那个程序，或换个端口启动：');
    console.error(`      set PORT=8080 && npm start`);
    console.error('');
    process.exit(1);
  }
  throw err;
});
