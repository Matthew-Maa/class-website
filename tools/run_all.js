/**
 * 交付前自测总入口：npm test
 *
 * 一条命令依次跑完全部检查，最后打一张汇总表；有任何一项不绿就返回 1。
 *   1. 整站冒烟（页面 + 接口）        tools/smoke_test.js
 *   2. 团建设专项接口                tools/teambuilding_test.js
 *   3. 本轮改动回归                  tools/regression_20261105.js
 *   4. 新功能回归 + 真实点击          tools/regression_features_20261105.js / ui_*.js
 *   5. 压缩包 / 草稿 / 缓存专项       tools/regression_archive_drafts_cache_20261105.js
 *   6. 八项改造专项（语言/链接/报名/团建/休闲区/上限/身份/50人）
 *                                      tools/regression_20261106.js / ui_20261106_test.js / stress_50.js
 *   7. 内置小游戏（文件/出处/真玩一遍）tools/build_games.js / games_play_test.js
 *   8. 班级团建改版（只投放学习内容 / 点开链接后才能打卡）
 *                                      tools/league_gate_test.js
 *   9. 手机端 375×812 审计            tools/mobile_audit.js
 *  10. 基础网络防护专项              tools/security_test.js（放最后：会真的锁一个测试姓名）
 *  11. 后台手动增删成员              tools/admin_crud_test.js（真加一个、真删一个，跑完清干净）
 *
 * 默认：自己起一个隔离实例（8102），用真库的一致性副本跑，跑完关掉、删掉副本。
 *      不用先双击「启动.bat」，也不会碰真实数据、不受同学自己改密码影响。
 * 显式设了 BASE：沿用调用方指定的服务（例如已经在跑的 8101），环境变量原样下传。
 */
const { spawnSync, spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// 项目的 better-sqlite3 是按 Node 24（ABI 137）编译的，而终端里默认的 node 可能是
// 22（ABI 127），直接跑会 ERR_DLOPEN_FAILED。发现版本不对就用固定的 Node 24
// 重新执行一遍自己，保证「npm test」在哪儿敲都能跑通。
const NODE24 = 'C:/Program Files/nodejs/node.exe';
if (process.versions.modules !== 137 && fs.existsSync(NODE24) && !process.env.WB_REEXEC) {
  const r = spawnSync(NODE24, [__filename], {
    stdio: 'inherit', env: { ...process.env, WB_REEXEC: '1' }
  });
  process.exit(r.status === null ? 1 : r.status);
}

const ROOT = path.join(__dirname, '..');
const NODE = process.execPath;
/* 浏览器类测试依赖 playwright-core。正常情况下它应该装在项目的 node_modules 里，
   仓库里不再写死任何本机目录；机器上装在别处时用环境变量指过去：
     set WB_EXTRA_MODULES=<那个目录>\node_modules  （Windows）
     export WB_EXTRA_MODULES=<那个目录>/node_modules  （macOS / Linux）
   不设也照样能跑，只是「需要开浏览器」的那几组会被跳过。 */
const EXTRA_MODULES = process.env.WB_EXTRA_MODULES || '';

/* ------------------------------------------------------------------
   站长姓名不再写死（2026-11-19）
   - 原来这里硬编码了真实姓名，导致这份代码没法给同学用（姓名会漏出去）。
   - 改成「从库里自动取第一个最高管理员」，谁拿到这套代码都能直接跑。
   ------------------------------------------------------------------ */
let _adminNameCache = null;
function ADMIN_NAME() {
  if (_adminNameCache) return _adminNameCache;
  if (process.env.WB_TEST_USER) { _adminNameCache = process.env.WB_TEST_USER; return _adminNameCache; }
  try {
    const Database = require('better-sqlite3');
    const dbPath = process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db');
    const d = new Database(dbPath, { readonly: true });
    const row = d.prepare("SELECT name FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1").get()
      || d.prepare('SELECT name FROM users ORDER BY id LIMIT 1').get();
    d.close();
    _adminNameCache = row ? row.name : '示例同学01';
  } catch (e) {
    _adminNameCache = '示例同学01';
  }
  return _adminNameCache;
}

/* ------------------------------------------------------------------
   自带隔离实例（默认）
   - VACUUM INTO 复制真库：直接 copyFile 会漏掉 WAL 里还没写回主文件的内容，
     拿旧数据测出来的「全绿」是假的。VACUUM INTO 会给出包含 WAL 的一致快照。
   - 真库全程只读；只有副本里两个测试账号的口令被设回建站默认值，
     这样同学自己改过管理员密码后，npm test 照样一条命令能跑。
   ------------------------------------------------------------------ */
let isolated = null;
if (!process.env.BASE) {
  const Database = require('better-sqlite3');
  const crypto = require('crypto');
  const PORT = process.env.TEST_PORT || '8102';
  const SANDBOX = path.join(ROOT, '_test_sandbox');
  const realDb = path.join(ROOT, 'server', 'data', 'class.db');
  const testDb = path.join(SANDBOX, 'class.db');
  const testUploads = path.join(SANDBOX, 'uploads');

  try {
    fs.rmSync(SANDBOX, { recursive: true, force: true });
    fs.mkdirSync(testUploads, { recursive: true });
    const src = new Database(realDb, { readonly: true });
    src.prepare('VACUUM INTO ?').run(testDb);
    src.close();

    const db = new Database(testDb);
    const hash = (pw, salt) => crypto.scryptSync(pw, salt, 64).toString('hex');
    const upd = db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE name = ?');
    for (const [name, pw] of [[ADMIN_NAME(), (process.env.TEST_ADMIN_PASS || 'devtest')]]) {
      const u = db.prepare('SELECT password_salt FROM users WHERE name = ?').get(name);
      if (u) upd.run(hash(pw, u.password_salt), u.password_salt, name);
    }
    // 复核：改完之后库里的 hash 到底是不是 ADMIN_PASS 算出来的
    const chkU = db.prepare('SELECT password_hash, password_salt FROM users WHERE name = ?').get(ADMIN_NAME());
    const expect = hash(process.env.TEST_ADMIN_PASS || 'devtest', chkU.password_salt);
    console.log('  [复核] 副本里站长 hash 与 ADMIN_PASS 一致：' + (expect === chkU.password_hash));
    db.close();

    // 2026-11-11：整轮测试里会有好几次「故意输错密码」（测枚举、测防爆破、测 5xx）。
    // 默认阈值 8 次很容易被打满，导致后面几组拿正确口令也登不上、报一串莫名的 400。
    // 这里的副本是测试专用的，把阈值放宽到 50；真正验「8 次锁定」的那一组会自己显式改回来。
    process.env.WB_LOGIN_MAX_FAILS = process.env.WB_LOGIN_MAX_FAILS || '50';

    process.env.BASE = 'http://127.0.0.1:' + PORT;
    process.env.DB_PATH = testDb;
    process.env.UPLOAD_ROOT = testUploads;
    process.env.WB_TEST_USER = ADMIN_NAME();
    // 副本里用开发专用口令（不写真实口令，源码可以安心交给外部审计）
    process.env.ADMIN_PASS = process.env.TEST_ADMIN_PASS || 'devtest';
    /*
      2026-11-20：给测试环境打开 dev 工具。
      起因：渗透测试 F6 发现 /api/helps/dev/grant 能改任何人的积分，
      而它只靠「回环 IP + 明文口令 LOCAL_ONLY」把关 —— 隧道部署时等于无鉴权。
      处理方式是**默认关闭**（生产不设 WB_DEV_TOOLS 就 404）。
      但「十项需求接口专项」里有一组积分测试要用它预置分数，
      关掉之后那 9 项全红了。所以：只在测试的临时副本里打开，
      生产包绝不带这个变量。
    */
    process.env.WB_DEV_TOOLS = '1';

    const child = spawn(NODE, [path.join(ROOT, 'server', 'server.js')], {
      cwd: ROOT, env: { ...process.env, PORT }, stdio: 'ignore', windowsHide: true
    });
    isolated = { child, sandbox: SANDBOX };

    // 同步等服务真的能访问再开跑，别让第一组撞上「连接被拒」
    const probe = spawnSync(NODE, ['-e', `
      (async () => {
        for (let i = 0; i < 60; i++) {
          try { const r = await fetch(${JSON.stringify(process.env.BASE + '/login.html')}); if (r.ok) process.exit(0); } catch (e) {}
          await new Promise(r => setTimeout(r, 250));
        }
        process.exit(1);
      })();
    `], { encoding: 'utf8', timeout: 20000 });
    if (probe.status !== 0) throw new Error('隔离服务没起来（端口 ' + PORT + ' 被占用或服务启动失败）');
    console.log('隔离自测实例：' + process.env.BASE + '（真实数据只读，副本跑完即删）');

    // 自检：主进程亲自登录一次，确认副本里的口令真的是 ADMIN_PASS。
    // 这一段是 2026-11-11 加的——之前几组测试报"站长登录 400"，光看子进程输出查不出来，
    // 在这里当场验一遍就知道问题在"副本没改到"还是"子进程参数不对"。
    const pwNow = process.env.ADMIN_PASS;
    const chk = spawnSync(NODE, ['-e', `
      (async () => {
        const r = await fetch(${JSON.stringify(process.env.BASE)} + '/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: process.env.WB_TEST_USER || ADMIN_NAME(), password: ${JSON.stringify(pwNow)} })
        });
        console.log('SELFCHECK ' + r.status);
      })();
    `], { encoding: 'utf8', timeout: 20000 });
    const mChk = (chk.stdout || '').match(/SELFCHECK (\d+)/);
    if (!mChk || mChk[1] !== '200') {
      console.log('  ⚠ 自检失败：副本里的站长口令和 ADMIN_PASS(' + JSON.stringify(pwNow) + ') 对不上，'
        + '后面几组的登录会报 400。检查 _test_sandbox/class.db 是否真的被改过。');
    }
  } catch (e) {
    console.error('准备隔离实例失败：' + e.message);
    if (isolated) { try { isolated.child.kill(); } catch (e2) {} }
    process.exit(1);
  }
}

const JOBS = [
  { name: '整站冒烟（页面 + 接口）', file: 'tools/smoke_test.js' },
  { name: '团建设专项接口', file: 'tools/teambuilding_test.js' },
  { name: '本轮改动回归', file: 'tools/regression_20261105.js' },
  { name: '新功能回归（链接/二维码/忽略/提醒/特效）', file: 'tools/regression_features_20261105.js' },
  { name: '真实点击（登录 + 改生日）', file: 'tools/ui_interaction_test.js' },
  { name: '真实点击（链接/二维码/忽略/特效/提醒）', file: 'tools/ui_features_test.js' },
  { name: '专项回归（压缩包/草稿/缓存）', file: 'tools/regression_archive_drafts_cache_20261105.js' },
  { name: '真实点击（压缩包/草稿/缓存）', file: 'tools/ui_archive_drafts_test.js',
    args: [process.env.WB_TEST_USER || ADMIN_NAME(), (process.env.TEST_ADMIN_PASS || 'devtest')] },
  { name: '八项改造专项回归', file: 'tools/regression_20261106.js' },
  { name: '八项改造真实点击', file: 'tools/ui_20261106_test.js' },
  { name: '班级团建改版（学习内容 / 打卡门禁）', file: 'tools/league_gate_test.js' },
  { name: '班徽/班服/班歌（投票+上传）', file: 'tools/identity_test.js', isolatedOnly: true, port: '8401' },
  { name: '每日一句（后台增删改+接口）', file: 'tools/hero_daily_test.js' },
  { name: '站内功能搜索', file: 'tools/search_test.js' },
  { name: '艺术层（动效/五线谱/3D）', file: 'tools/art_check.js' },
  { name: '页面专属背景（16 条）', file: 'tools/bg_check.js', timeout: 420000,
    env: { WB_TEST_USER: process.env.WB_TEST_USER || ADMIN_NAME(), WB_TEST_PASS: process.env.TEST_ADMIN_PASS || 'devtest' } },
  // 2026-11-20：背景"会不会自己在闪"。站长发现通知纸上的条纹在跳，
  // 根因是渲染循环里每帧重新取随机数（形状每帧重算）。这个检查直接数随机数
  // 被调用的次数，比看截图靠谱，几十毫秒出结果。
  { name: '背景静态性（不闪）', file: 'tools/bg_static_check.js', timeout: 120000 },
  // 2026-11-20：公开的源码包里**不能含真实姓名学号**。
  // 起因是真发生过 —— 「完整源码」包里带着 roster.js，真实名单被公开挂了好几天。
  // 这个检查解压线上那两个包、拿真实名单反查，红就意味着正在泄露。
  // 2026-11-20：学号 = 初始密码，所以接口不能把别人的完整学号给普通成员。
  // 上线前体检实测漏了 8 处（成员列表、全班状态、报名名单、CTF 排行榜…），已全部掩码。
  // 掩码靠「每处都记得调用」维持，这个静态检查扫所有路由，防以后新增接口漏掉。
  { name: '学号不外泄（普通成员看不到完整学号）', file: 'tools/sid_leak_check.js', timeout: 60000 },
  // 对比度检查已并入『页面专属背景』第 7 段（独立跑会被系统掐断、输出全丢）
  { name: '内置小游戏文件与出处校验', file: 'tools/build_games.js' },
  // 2026-11-19 加载优化：压缩是否生效、缓存头对不对、50 人并发顶不顶得住。
  // 以前这三件事都是「改了就算」，没人验；一旦压缩中间件被误删，全班一起用就会明显变慢。
  { name: '加载优化（压缩/缓存/并发）', file: 'tools/load_sim.js', env: { CONC: '50' }, useNode24: true },
  { name: '真玩一遍 6 个小游戏', file: 'tools/games_play_test.js' },
  // 带账号登录后再审计：否则每个页面都会跳回登录页，等于只测了一页
  { name: '手机端审计 375×812', file: 'tools/mobile_audit.js', mobile: true,
    args: ['', ADMIN_NAME(), (process.env.TEST_ADMIN_PASS || 'devtest')] },
  // 50 人并发会把副本里前 50 个账号的口令重置成学号（包括站长），
  // 所以必须排在手机端审计之后，否则后面再拿 devtest 登站长会全被送去登录页。
  { name: '50 人同时访问实测', file: 'tools/stress_50.js' },
  // 真跑一遍「添加成员 → 登录 → 改名 → 越权被挡 → 删除 → 人数复原」
  // ↓ 这四组都要用站长口令登录，必须各自跑在干净实例上，不能共享 8102：
  //   共享时前一组一旦产生登录失败计数，后一组就会被防爆破挡住，报一串莫名的 400。
  { name: '后台手动增删成员', file: 'tools/admin_crud_test.js', isolatedOnly: true, port: '8121' },
  // 十项需求（2026-11-10）：在校状态/请假/子通知/链接/论坛图/悬赏/改密码提醒
  { name: '十项需求接口专项', file: 'tools/features_20261110_test.js', isolatedOnly: true, port: '8122' },
  // ↓ 以下两组都会**故意输错密码**（测防爆破 / 测枚举），所以必须排在最后。
  //   2026-11-11 踩过的坑：枚举测试习惯性拿站长的姓名去输错，结果把站长的失败计数打满，
  //   后面几组再登站长就被防爆破锁住，报一串莫名的 HTTP 400。
  //   现在：枚举测试改用临时账号当靶子（用完删），并且这两组统一放最后。
  { name: '账号枚举 / 后台页泄露', file: 'tools/security_enum_test.js', isolatedOnly: true, port: '8123' },
  // 这一组要验「连错 8 次就锁」，所以它必须显式拿回默认阈值 8（上面为别的组放宽成了 50）
  { name: '基础网络防护专项', file: 'tools/security_test.js', isolatedOnly: true, port: '8124', env: { WB_LOGIN_MAX_FAILS: '8' } },
  // 2026-11-11 导航改版：滚动位置 / 宽版铺开 / 分组与自定义导航。
  // 用共享实例 8102 即可（它不故意输错密码），跑完会自己把导航设置恢复默认。
  // 导航组也要干净登录态，自己起实例（端口 8126），别用被前面用例打过失败计数的 8102
  { name: '导航改版验收（滚动 / 宽度 / 自定义）', file: 'tools/nav_20261111_test.js', isolatedOnly: true, port: '8126' },
  // 2026-11-11 反「AI 味」红线：查源码 + 真浏览器查算出来的样式。只读、不登录，可跑共享实例。
  { name: '反 AI 味红线验收', file: 'tools/anti_ai_20261111_test.js' },
  // 2026-11-19 发布到云上之后登录一律报「跨站提交被拒绝」——根因是反向代理改写了 Host。
  // 这一组把「代理场景能登、伪造场景仍拒」两头都钉住，自己起实例（端口 8133）。
  { name: '反向代理下的跨站校验', file: 'tools/proxy_origin_20261119_test.js', isolatedOnly: true, port: '8133' },
  // 2026-11-19 一键下载备份：重点不是"能不能下"，而是"**谁能下**"——
  // 包里含全班密码哈希，普通同学和管理员都必须被挡（自己起实例，端口 8135）。
  { name: '数据备份（权限与包内容）', file: 'tools/backup_20261119_test.js', isolatedOnly: true, port: '8135' },
  // 2026-11-19 同学反馈「改了密码还是登不上」：根因是新密码末尾带空格时，
  // 存进去的哈希带着空格，而登录那边会去空格 —— 两边口径不一致，账号直接锁死。
  // 这一组把「改完能登、旧密码失效、带空格不再锁死」全钉住（自己起实例，端口 8399）。
  { name: '改密码（改完真能登）', file: 'tools/password_change_20261119_test.js', isolatedOnly: true, port: '8399' }
];

// 数据守卫：自测里有几个用例会真的写库。开跑前给全班生日拍个快照，
// 跑完发现谁被改了就自动还原，并且把这次自测判成不绿 —— 不许悄悄改真人数据。
function birthdaySnapshot() {
  try {
    const Database = require('better-sqlite3');
    const d = new Database(process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db'), { readonly: true });
    const m = new Map(d.prepare('SELECT id, birthday FROM users').all().map(r => [r.id, r.birthday || '']));
    d.close();
    return m;
  } catch (e) { return null; }
}
const bdBefore = birthdaySnapshot();

const env = {
  ...process.env,
  NODE_PATH: [EXTRA_MODULES, process.env.NODE_PATH].filter(Boolean).join(path.delimiter)
};

console.log('\n================ 班级网站 · 交付前自测 ================');
console.log('运行 Node：' + NODE + '  (v' + process.versions.node + ' / ABI ' + process.versions.modules + ')\n');
const rows = [];
let allGreen = true;

for (const job of JOBS) {
  const t0 = Date.now();
  const jobEnv = { ...env, ...(job.env || {}) };
  if (job.isolatedOnly) {
    // 让它自己起实例：不传 BASE，只告诉它用哪个端口
    delete jobEnv.BASE;
    jobEnv.FEAT_PORT = job.port; jobEnv.ENUM_PORT = job.port;
    jobEnv.ADMIN_PORT = job.port; jobEnv.SEC_PORT = job.port;
    jobEnv.NAV_PORT = job.port;
  }
  const r = spawnSync(job.useNode24 ? NODE24 : NODE, [job.file, ...(job.args || [])], {
    cwd: ROOT, encoding: 'utf8', env: jobEnv, timeout: job.timeout || 300000
  });
  const out = (r.stdout || '') + (r.stderr || '');
  if (process.env.WB_DEBUG_PW === '1') {
    console.log('      [debug] job=' + job.name + ' ADMIN_PASS=' + JSON.stringify(process.env.ADMIN_PASS) +
                ' TEST_ADMIN_PASS=' + JSON.stringify(process.env.TEST_ADMIN_PASS) + ' BASE=' + process.env.BASE);
  }
  let passed = 0, failed = 0;

  if (job.mobile) {
    passed = (out.match(/✓ 无问题/g) || []).length;
    failed = (out.match(/^\s+\S+\s+[⚠✗]/gm) || []).length;
    if (r.status !== 0 || r.error) failed = Math.max(failed, 1);
  } else {
    const m = out.match(/=== 结果：(\d+) 通过 \/ (\d+) 失败 ===/);
    if (m) { passed = +m[1]; failed = +m[2]; }
    else failed = 1;                       // 没打出汇总 = 脚本中途崩了
    if (r.status !== 0 || r.error) failed = Math.max(failed, 1);
  }
  if (r.error) failed = Math.max(failed, 1);

  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const green = failed === 0 && passed > 0;
  if (!green) allGreen = false;
  rows.push({ name: job.name, passed, failed, secs, green });
  console.log(`  ${green ? '✓' : '✗'} ${job.name.padEnd(26)} ${String(passed).padStart(3)} 通过 / ${String(failed).padStart(2)} 失败   ${secs}s`);

  // 不绿就把明细打出来，省得再单独跑一遍找错
  if (!green) {
    const lines = out.split(/\r?\n/).filter(l => /✗|⚠|失败项|Error|异常|测试异常/.test(l));
    lines.slice(0, 25).forEach(l => console.log('      ' + l.trim()));
    if (!lines.length) {
      /* 2026-11-19：原来只说「(无输出)」，等于什么都没查出来。
         现在把原始输出的头尾都打出来，能直接看出是崩了、还是根本没跑起来。 */
      const raw = out.trim();
      if (!raw) {
        console.log('      (脚本没有任何输出)  status=' + r.status + ' signal=' + r.signal +
          (r.error ? ' error=' + r.error.message : '') + ' 文件=' + job.file);
      } else {
        console.log('      (脚本有输出但没有失败标记，下面是原始输出前 20 行)');
        out.split(/\r?\n/).slice(0, 20).forEach(l => console.log('      | ' + l));
      }
    }
  }
}

// 团建设专项会「新建 → 软删除」测试点子，跑完把带【测试】标记的软删除行物理清掉，
// 免得每跑一次自测，库里就多两条垃圾。
let cleaned = 0;
try {
  const Database = require('better-sqlite3');
  const d = new Database(process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db'));
  cleaned = d.prepare("DELETE FROM tb_ideas WHERE status = 'deleted' AND title LIKE '【测试】%'").run().changes;
  d.close();
} catch (e) { /* 清理失败不影响测试结论，下次跑还会再试 */ }
console.log('\n  测试残留清理：' + cleaned + ' 条软删除的测试点子');

const bdAfter = birthdaySnapshot();
if (bdBefore && bdAfter) {
  const drift = [...bdBefore].filter(([id, v]) => bdAfter.get(id) !== v);
  if (drift.length) {
    try {
      const Database = require('better-sqlite3');
      const d = new Database(process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db'));
      const up = d.prepare('UPDATE users SET birthday = ? WHERE id = ?');
      for (const [id, v] of drift) up.run(v, id);
      d.close();
      console.log('  数据守卫：发现 ' + drift.length + ' 处生日漂移，已按跑前快照自动还原');
    } catch (e) { console.log('  数据守卫：还原失败 ' + e.message); }
    allGreen = false;                 // 还原了也要报出来，说明有用例不干净
  } else {
    console.log('  数据守卫：全班生日与跑前一致，无漂移');
  }
}

const sumP = rows.reduce((a, b) => a + b.passed, 0);
const sumF = rows.reduce((a, b) => a + b.failed, 0);
console.log('\n------------------------------------------------------');
console.log('  合计：' + sumP + ' 项通过 / ' + sumF + ' 项失败，' + rows.length + ' 组检查');
console.log('  结论：' + (allGreen ? '全绿，可以交付' : '有失败项，不许交付'));
console.log('======================================================\n');

// 自己起的服务自己关，副本目录自己删；真实库和正式上传目录从头到尾没打开过写句柄。
if (isolated) {
  try { isolated.child.kill(); } catch (e) {}
  spawnSync(NODE, ['-e', 'setTimeout(()=>{}, 900)']);   // 等文件句柄松开，Windows 上才删得掉
  for (let i = 0; i < 5; i++) {
    try { fs.rmSync(isolated.sandbox, { recursive: true, force: true }); break; }
    catch (e) { spawnSync(NODE, ['-e', 'setTimeout(()=>{}, 400)']); }
  }
  console.log('  隔离实例已关闭，测试副本已删除：' + (fs.existsSync(isolated.sandbox) ? '删除失败，请手动清理 _test_sandbox' : '是'));
}
process.exit(allGreen ? 0 : 1);
