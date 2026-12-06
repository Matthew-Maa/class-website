/**
 * 数据库层：SQLite（better-sqlite3）
 * 单文件数据库，随项目走，方便迁移到任何服务器。
 * 如需换 MySQL/PostgreSQL，只需替换本文件的实现，保持导出接口不变。
 */
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const LANG = require('./languages');   // 纯函数，不连库，存量仓库补语言标签时用

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'class.db');

const Database = require('better-sqlite3');

/**
 * 打开数据库。
 * 云上重新发布时，上一版进程退出留下的 -wal / -shm 会跟着新库文件一起被打开，
 * SQLite 发现日志对不上就会报「database disk image is malformed」——
 * 这种情况下 -wal 里的内容是旧的、新库文件本身是完整的，删掉日志再开一次即可。
 *
 * 2026-11-19 修：以前这段判断写在 `new Database()` 外面，但 better-sqlite3 是**懒打开**的，
 * 构造函数不碰文件，所以真正的错误永远发生在下一行 `db.pragma(...)` 上，catch 抓不到。
 * 现在改成「打开后立刻读一次 schema_version」，把坏库在这一步逼出来，再删日志重开。
 */
/**
 * 开库前先清掉「上一次发布留下的」-wal / -shm。
 *
 * 为什么必须清：发布是整目录覆盖，class.db 换成了新的，但沙箱里上一版进程留下的
 * -wal / -shm 还在。SQLite 打开时会把这些旧日志往新库上重放，页面号对不上就报
 * 「database disk image is malformed」，服务直接起不来（2026-11-19 线上就是这个）。
 *
 * 判据（2026-11-20 加强）：
 *   原来只看「-wal 比 class.db 旧」就删。这条判据在**发布**时会失效 ——
 *   发布是把别处生成好的 class.db 拷进来，它的 mtime 很可能比线上残留的 -wal 还早，
 *   于是旧日志被当成"有效日志"留下来，正好触发 malformed。
 *   （2026-11-20 线上真踩了一次：本地库 integrity_check 是 ok，上传后起不来。）
 *
 *   现在加一条更硬的判据：**读 WAL 头里的库标识，和主库对不上就直接删**。
 *   SQLite 的 -wal 文件开头 32 字节有个 salt/checksum 区，来自不同的库时必然不一致；
 *   最省事的等价判断是比较 WAL 头部记录的页大小与主库是否一致 —— 不一致就一定是别人的日志。
 *   两条判据任意一条命中就清。
 */
function dropStaleWal() {
  /*
    ★★★ 2026-11-20 晚：上面两条判据都靠不住，改用「指纹标记」。

    实测踩坑：这次发布的库 180 页，上一版线上是 1125 页，两版**页大小都是 4096**，
    所以「页大小不一致」这条判据判不出来；mtime 那条也早失效了。
    结果旧 WAL（装着 1125 页的数据）被当成有效日志重放到 180 页的新库上，
    站点还能读，但一执行 VACUUM（备份功能用的就是它）就报
    「database disk image is malformed」—— 站长点「下载备份」会直接失败。

    新判据：发布时在包内附带一个 .db-fresh，内容是这个库的 md5。
    服务启动时若发现标记存在且 md5 与当前库一致，说明**这个库是刚换上去的**，
    那么此刻目录里任何 -wal / -shm 都只可能属于上一版，直接清掉；
    清完立即删掉标记，保证以后正常重启不会误删真正有效的 WAL。
    这个判据不依赖时间、也不依赖页大小，是唯一可靠的。
  */
  const markerNames = ['db_fresh.txt', '.db-fresh'];
  const markerDir = path.dirname(DB_PATH);
  const marker = markerNames.map(n => path.join(markerDir, n)).find(p => fs.existsSync(p));
  if (marker) {
    try {
      const want = fs.readFileSync(marker, 'utf8').trim();
      const crypto = require('crypto');
      const got = crypto.createHash('md5').update(fs.readFileSync(DB_PATH)).digest('hex');
      if (want && want === got) {
        for (const ext of ['-wal', '-shm']) {
          const p = DB_PATH + ext;
          try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
        }
        console.log('[db] 检测到刚部署的新库，已清掉上一版残留的 -wal / -shm');
      }
      /* 不论是否匹配都要删标记：否则下次重启会去删一条真正有效的 WAL，那是会丢数据的 */
      fs.unlinkSync(marker);
    } catch (e) {
      try { fs.unlinkSync(marker); } catch (e2) {}
    }
  }

  const wal = DB_PATH + '-wal';
  if (!fs.existsSync(wal)) return;
  let drop = false;
  try {
    const dbT = fs.statSync(DB_PATH).mtimeMs;
    const walT = fs.statSync(wal).mtimeMs;
    if (walT + 2000 < dbT) drop = true;

    /* 再核一遍：WAL 头（前 32 字节）里记录的页大小，必须和主库头里的一致 */
    if (!drop) {
      const dbHead = Buffer.alloc(18);
      const fd1 = fs.openSync(DB_PATH, 'r');
      fs.readSync(fd1, dbHead, 0, 18, 0);
      fs.closeSync(fd1);
      const dbPageSize = dbHead.readUInt16BE(16);

      const walHead = Buffer.alloc(32);
      const fd2 = fs.openSync(wal, 'r');
      fs.readSync(fd2, walHead, 0, 32, 0);
      fs.closeSync(fd2);
      /* WAL 头第 8~11 字节是页大小（大端） */
      const walPageSize = walHead.readUInt32BE(8);
      /* 0 或异常值说明这不是合法 WAL，也清掉 */
      if (walPageSize !== dbPageSize || walPageSize === 0) drop = true;
    }
  } catch (e) { /* 读不到时间/头部，交给后面 quick_check 兜底 */ }

  if (drop) {
    for (const ext of ['-wal', '-shm']) {
      const p = DB_PATH + ext;
      try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) {}
    }
    console.log('[db] 发现与当前库不匹配的 -wal（上一次发布的残留），已清掉');
  }
}

function openDb() {
  /*
    ★ 2026-11-20：这一行必须在 try 里。
      原来直接 `dropStaleWal();`，而它内部 readUInt16BE/readUInt32BE 读的是**库文件头**——
      库文件坏到读不出头（或读到的不是 SQLite 头）时，它会抛 RangeError 之类，
      在**进入重试循环之前**就把模块炸掉，后面的"重试 + 备份恢复"一次都跑不到。
      实测就是这样：造一个坏库，db.js 当场崩，兜底逻辑形同虚设。
  */
  try { dropStaleWal(); } catch (e) { console.log('[db] 检查残留 WAL 时出错（忽略）：' + e.message); }
  let lastErr = null;
  let repaired = false;
  /* 2026-11-19：从 2 次提到 3 次，多出一次留给「索引重建」修复。
     线上真踩过：发布只换了 class.db，沙箱里还留着旧的 -wal/-shm，
     SQLite 一边读新库一边套旧日志，quick_check 报
     「wrong # of entries in index sqlite_autoindex_sessions_1」，服务起不来。
     索引本身可以从表数据重建，REINDEX 一次就好，不该因为这个整个站点打不开。 */
  for (let attempt = 0; attempt < 3; attempt++) {
    let conn;
    try {
      conn = new Database(DB_PATH);
      // 真读一遍：sqlite_master 要经过 WAL 才能读出来，坏日志会在这一步炸；
      // 再做一次完整性检查确认页面本身是好的。
      //
      // ★ 2026-11-20 晚：从 quick_check 换成 integrity_check。
      //   quick_check 会跳过索引结构的核对，实测漏过了一种坏法：
      //   站点照常能读，但一 VACUUM（备份功能）就报 malformed。
      //   库只有 4~5MB，integrity_check 也是几十毫秒，没必要省这一步。
      conn.prepare('SELECT COUNT(*) c FROM sqlite_master').get();
      const ic = conn.pragma('integrity_check')[0];
      const okText = ic && (ic.integrity_check || Object.values(ic)[0]);
      if (String(okText).toLowerCase() !== 'ok') throw new Error('integrity_check: ' + okText);
      return conn;
    } catch (e) {
      lastErr = e;
      const msg = String(e.message || '');
      try { if (conn) conn.close(); } catch (e2) {}

      /* 索引条目数和表对不上：多半是配了别的库留下的旧 -wal。
         先清日志，再 REINDEX 重建索引（索引可以从表数据重算，不会丢内容）。 */
      if (/wrong # of entries in index/i.test(msg) && !repaired) {
        repaired = true;
        for (const ext of ['-wal', '-shm']) {
          const p = DB_PATH + ext;
          try { if (fs.existsSync(p)) { fs.unlinkSync(p); console.log('[db] 清掉残留的 ' + ext); } } catch (e4) {}
        }
        try {
          const c2 = new Database(DB_PATH);
          c2.exec('REINDEX');
          c2.pragma('wal_checkpoint(TRUNCATE)');
          c2.close();
          console.log('[db] quick_check 报索引条目不一致，已 REINDEX 重建索引');
        } catch (e3) {
          console.log('[db] REINDEX 失败：' + e3.message);
        }
        continue;
      }

      /*
        ★ 2026-11-20 修：这里的「致命」判据原来只认 malformed|corrupt|quick_check，
          但 SQLite 库里坏掉时还有几种说法：
            · SQLITE_NOTADB  → "file is not a database"（文件被截断/不是库）
            · SQLITE_IOERR   → 读写错误
            · SQLITE_CANTOPEN → 打不开
          这些原来被判成"致命"，**直接 throw，连重试和恢复都不做** ——
          实测就是这样：造一个坏库，db.js 当场崩，兜底逻辑一次都没跑。
          现在反过来：只有「看起来不是数据库问题」的错误才致命，
          数据库类的错误一律往下走重试 + 备份恢复。
      */
      const dbError = /malformed|corrupt|not a database|SQLITE_NOTADB|SQLITE_CORRUPT|SQLITE_IOERR|SQLITE_CANTOPEN|quick_check|integrity_check|no such table|disk image/i.test(msg)
        || /SQLITE_/.test(String(e.code || ''));
      const fatal = !dbError;
      /*
        ★ 2026-11-20 改：原来这里是 `if (attempt === 2 || fatal) throw e;`
          意思是"最后一轮还失败就直接抛"。但「从备份恢复」的代码写在**循环外面**，
          所以最后一次 attempt 一抛，恢复逻辑永远等不到 —— 实测三次都崩在库里。
          现在：只有「非数据库类错误」才立刻抛；数据库类的错误在最后一轮**跳出循环**，
          交给下面的恢复逻辑接住。实在恢复不了，最后那一行还会把原错误抛出去。
      */
      if (fatal) throw e;
      if (attempt === 2) break;   /* 三轮都失败 → 跳出，去试备份恢复 */
      console.log('[db] 打开失败（' + msg + '），清掉残留的 -wal / -shm 再试一次');
      for (const ext of ['-wal', '-shm']) {
        const p = DB_PATH + ext;
        try {
          if (fs.existsSync(p)) { fs.unlinkSync(p); console.log('[db] 已删除 ' + ext); }
        } catch (err) { console.log('[db] 删不掉 ' + ext + '：' + err.message); }
      }
    }
  }

  /*
    ★★★ 2026-11-20 最后的兜底：库打不开时不要整站崩掉
    线上真踩过一次：发布后 server/db.js 在顶层 require 阶段抛 SQLITE_CORRUPT，
    进程直接退出 —— 表现是**整站打不开**，连登录页都进不去。

    这里加一层：三次都失败，就把坏库改名留证，然后从最近的备份恢复一份接着跑。
    宁可数据退回几小时前，也不能让全班打开就是白屏。
    （如果备份也没有，才真的抛错 —— 那时候确实没法服务。）
  */
  const recovered = tryRecoverFromBackup();
  if (recovered) {
    console.log('[db] 已从备份恢复：' + recovered);
    let conn;
    try {
      conn = new Database(DB_PATH);
      conn.prepare('SELECT COUNT(*) c FROM sqlite_master').get();
      return conn;
    } catch (e) {
      try { if (conn) conn.close(); } catch (e2) {}
      console.log('[db] 恢复后仍打不开：' + e.message);
    }
  }
  throw lastErr;
}

/**
 * 从备份恢复数据库（尽力而为）。
 * 找的位置：server/data/_backup/ 下的 *.db / *.bak，以及同目录的 class.db.* 快照。
 * 选「最新的、能通过 integrity_check 的那一份」。
 * @returns {string|null} 恢复用的备份文件名，失败返回 null
 */
function tryRecoverFromBackup() {
  const backups = [];
  const dirs = [
    path.join(path.dirname(DB_PATH), '_backup'),
    path.dirname(DB_PATH)
  ];
  for (const d of dirs) {
    try {
      if (!fs.existsSync(d)) continue;
      for (const f of fs.readdirSync(d)) {
        if (!/\.(db|bak)$/i.test(f) && !/\.db\./i.test(f)) continue;
        const full = path.join(d, f);
        try {
          /*
            ★ 2026-11-20：原来这里要求 >= 100000 字节，本意是"别拿空壳当备份"。
              但真踩到：测试用的 8KB 备份被这条直接过滤掉，恢复逻辑一份候选都没有，
              照样崩。真实环境里一个"只有几个人、刚建起来"的库也可能不到 100KB。
              换成更本质的判据：**能不能通过 integrity_check + 里面有没有表**，
              而不是看文件多大。
          */
          if (fs.statSync(full).size < 8192) continue;   /* SQLite 最小页数，再小连表都放不下 */
          backups.push({ full, mtime: fs.statSync(full).mtimeMs });
        } catch (e) {}
      }
    } catch (e) {}
  }
  if (!backups.length) return null;
  backups.sort((a, b) => b.mtime - a.mtime);   /* 最新的优先 */

  for (const bk of backups.slice(0, 5)) {
    try {
      const test = new Database(bk.full, { readonly: true });
      const ok = test.pragma('integrity_check', { simple: true });
      test.close();
      if (String(ok).toLowerCase() !== 'ok') continue;

      /* 坏库改名留证，别直接覆盖 —— 万一以后要查是什么坏的 */
      const bad = DB_PATH + '.corrupt-' + Date.now();
      try { fs.renameSync(DB_PATH, bad); } catch (e) {}
      for (const ext of ['-wal', '-shm']) {
        try { if (fs.existsSync(DB_PATH + ext)) fs.unlinkSync(DB_PATH + ext); } catch (e) {}
      }
      fs.copyFileSync(bk.full, DB_PATH);
      return path.basename(bk.full);
    } catch (e) { /* 这一份也不行，试下一份 */ }
  }
  return null;
}

const db = openDb();
// 启动时打一行库文件状态：云上启动失败时，看日志就能判断是文件没传全还是别的问题
try {
  const st = fs.statSync(DB_PATH);
  const parts = ['[db] ' + path.basename(DB_PATH) + ' ' + st.size + ' 字节'];
  for (const ext of ['-wal', '-shm']) {
    const p = DB_PATH + ext;
    parts.push(ext + (fs.existsSync(p) ? ' ' + fs.statSync(p).size : ' 无'));
  }
  console.error(parts.join(' | '));
} catch (e) { console.error('[db] 状态读取失败：' + e.message); }
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/* ------------------------------------------------------------------ */
/* 工具函数                                                             */
/* ------------------------------------------------------------------ */
/**
 * 口令统一规范化：前后空格一律去掉。
 * 2026-11-19 修：登录那边一直在 trim，改密码这边没有 —— 于是「新密码末尾带个空格」时，
 * 存进去的哈希带着空格，之后用带空格和不带空格都登不上，账号直接锁死。
 * 现在所有算哈希的地方都走这一个函数，两边口径不会再分叉。
 */
function normalizePassword(password) {
  return String(password == null ? '' : password).trim();
}

function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(normalizePassword(password), s, 64).toString('hex');
  return { hash: h, salt: s };
}
function verifyPassword(password, hash, salt) {
  if (!hash || !salt) return false;
  const a = Buffer.from(hashPassword(password, salt).hash, 'hex');
  let b;
  try { b = Buffer.from(String(hash), 'hex'); } catch (e) { return false; }
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** 把 Date 格式化为「本地时间」字符串 YYYY-MM-DD HH:MM:SS（与 SQLite datetime('now','localtime') 口径一致） */
function localDateTime(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ` +
         `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/* ------------------------------------------------------------------ */
/* 建表                                                                */
/* ------------------------------------------------------------------ */
function migrate() {
  db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    student_id    TEXT NOT NULL UNIQUE,
    password_hash TEXT,
    password_salt TEXT,
    role          TEXT NOT NULL DEFAULT 'member',   -- member | admin | superadmin
    gender        TEXT DEFAULT '',
    political     TEXT DEFAULT '',
    birthday      TEXT DEFAULT '',
    hometown      TEXT DEFAULT '',
    hobbies       TEXT DEFAULT '',
    signature     TEXT DEFAULT '',
    avatar        TEXT DEFAULT '',
    bio           TEXT DEFAULT '',
    contact       TEXT DEFAULT '',
    muted_until   TEXT DEFAULT '',
    muted_reason  TEXT DEFAULT '',
    created_at    TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    expires_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- 班级风采
  CREATE TABLE IF NOT EXISTS gallery (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT DEFAULT '',
    url         TEXT NOT NULL,
    type        TEXT NOT NULL DEFAULT 'image',      -- image | video
    category    TEXT DEFAULT '班级活动',
    cover       TEXT DEFAULT '',
    uploader_id INTEGER,
    sort_order  INTEGER DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'published',  -- published | hidden
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 论坛分区
  CREATE TABLE IF NOT EXISTS forum_sections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT DEFAULT '',
    icon        TEXT DEFAULT '💬',
    kind        TEXT NOT NULL DEFAULT 'subject',    -- subject(学科) | permanent(常驻)
    sort_order  INTEGER DEFAULT 0,
    is_locked   INTEGER DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS forum_posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    section_id  INTEGER NOT NULL,
    title       TEXT NOT NULL,
    content     TEXT DEFAULT '',
    author_id   INTEGER,
    views       INTEGER DEFAULT 0,
    is_pinned   INTEGER DEFAULT 0,
    is_locked   INTEGER DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'normal',     -- normal | deleted
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(section_id) REFERENCES forum_sections(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS forum_replies (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL,
    content    TEXT DEFAULT '',
    author_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'normal',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(post_id) REFERENCES forum_posts(id) ON DELETE CASCADE
  );

  -- 班级通知
  CREATE TABLE IF NOT EXISTS notices (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL,
    content      TEXT DEFAULT '',
    author_id    INTEGER,
    is_headline  INTEGER DEFAULT 1,
    priority     INTEGER DEFAULT 0,
    attachments  TEXT DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 个人代办
  CREATE TABLE IF NOT EXISTS todos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    content    TEXT DEFAULT '',
    due_time   TEXT DEFAULT '',
    category   TEXT DEFAULT '班级事务',
    scope      TEXT NOT NULL DEFAULT 'all',         -- all | selected
    created_by INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS todo_targets (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    todo_id      INTEGER NOT NULL,
    user_id      INTEGER NOT NULL,
    completed    INTEGER DEFAULT 0,
    completed_at TEXT DEFAULT '',
    FOREIGN KEY(todo_id) REFERENCES todos(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- 报名
  CREATE TABLE IF NOT EXISTS signups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT DEFAULT '',
    deadline    TEXT DEFAULT '',
    max_people  INTEGER DEFAULT 0,
    allow_note  INTEGER DEFAULT 1,
    created_by  INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS signup_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    signup_id  INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    note       TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(signup_id, user_id),
    FOREIGN KEY(signup_id) REFERENCES signups(id) ON DELETE CASCADE
  );

  -- 作品交流区
  CREATE TABLE IF NOT EXISTS works (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT DEFAULT '',
    category    TEXT DEFAULT '其他',                 -- 摄影 | 文章 | 绘画 | 音乐 | 视频 | 其他
    url         TEXT DEFAULT '',
    cover       TEXT DEFAULT '',
    file_type   TEXT DEFAULT 'image',
    author_id   INTEGER,
    likes       INTEGER DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'approved',    -- pending | approved | banned
    review_note TEXT DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS work_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    work_id    INTEGER NOT NULL,
    content    TEXT DEFAULT '',
    author_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'normal',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(work_id) REFERENCES works(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS work_likes (
    work_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    PRIMARY KEY(work_id, user_id)
  );

  -- 开发区（代码仓库）
  CREATE TABLE IF NOT EXISTS repos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT DEFAULT '',
    language    TEXT DEFAULT '',
    author_id   INTEGER,
    downloads   INTEGER DEFAULT 0,
    stars       INTEGER DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'normal',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  CREATE TABLE IF NOT EXISTS repo_files (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id    INTEGER NOT NULL,
    path       TEXT NOT NULL,
    content    TEXT DEFAULT '',
    size       INTEGER DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(repo_id) REFERENCES repos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    repo_id    INTEGER NOT NULL,
    content    TEXT DEFAULT '',
    author_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'normal',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(repo_id) REFERENCES repos(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS repo_stars (
    repo_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    PRIMARY KEY(repo_id, user_id)
  );

  -- 学习资料共享（WB07 共享角：按课程分类 + 类型/学期/一句话评价）
  CREATE TABLE IF NOT EXISTS resources (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT DEFAULT '',
    course      TEXT DEFAULT '其他',
    kind        TEXT DEFAULT '其他',        -- 课件 | 真题 | 笔记 | 答案 | 其他
    term        TEXT DEFAULT '',            -- 年份学期，如「2026 秋」
    review      TEXT DEFAULT '',            -- 一句话评价（推荐语）
    url         TEXT DEFAULT '',
    file_type   TEXT DEFAULT 'file',        -- pdf | ppt | doc | zip | image | link | file
    size        INTEGER DEFAULT 0,
    uploader_id INTEGER,
    downloads   INTEGER DEFAULT 0,
    status      TEXT NOT NULL DEFAULT 'normal',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 意见箱（匿名，不记录提交者身份）
  CREATE TABLE IF NOT EXISTS feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    code       TEXT NOT NULL,               -- 查询码（提交者凭此查看进度）
    category   TEXT DEFAULT '建议',          -- 建议 | 投诉 | 表扬 | 其他
    content    TEXT NOT NULL,
    contact    TEXT DEFAULT '',             -- 可选，留空即完全匿名
    status     TEXT NOT NULL DEFAULT 'pending', -- pending | done
    reply      TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 站点设置（键值）
  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- 生日祝福：当天寿星的祝福记录（每天首次访问首页时按需生成，仅当天有效）
  CREATE TABLE IF NOT EXISTS birthday_wishes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    day        TEXT NOT NULL,                 -- 生日当天 'YYYY-MM-DD'
    message    TEXT DEFAULT '',               -- 祝福语（系统生成，寿星可自定义）
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id, day)
  );

  -- 生日专属照片：寿星当天可上传进首页轮播，次日由 cleanup 自动清除
  CREATE TABLE IF NOT EXISTS birthday_photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    day        TEXT NOT NULL,                 -- 'YYYY-MM-DD'
    url        TEXT NOT NULL,
    caption    TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  /* ---------------- 团建设（独立顶级模块，2026-10-02 从论坛分区拆出） ---------------- */

  -- 团建活动：一次具体的线下活动（预告 / 报名 / 回顾都挂在它上面）
  CREATE TABLE IF NOT EXISTS tb_activities (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    summary    TEXT DEFAULT '',               -- 一句话简介，列表卡片上显示
    content    TEXT DEFAULT '',               -- 详细说明（支持换行 / 简单 Markdown 风格排版）
    location   TEXT DEFAULT '',               -- 集合地点
    meet_time  TEXT DEFAULT '',               -- 集合时间 'YYYY-MM-DD HH:MM'
    budget     TEXT DEFAULT '',               -- 预算说明，如「人均 50~80」
    capacity   INTEGER DEFAULT 0,             -- 人数上限，0 = 不限
    status     TEXT NOT NULL DEFAULT 'open',  -- planning 筹备中 | open 报名中 | done 已结束 | cancelled 已取消
    cover      TEXT DEFAULT '',
    author_id  INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 活动报名：一人一条（重复报名直接改人数，不新增记录）
  CREATE TABLE IF NOT EXISTS tb_signups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    people      INTEGER DEFAULT 1,            -- 报名人数（含自己，可带朋友/家长）
    note        TEXT DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(activity_id, user_id),
    FOREIGN KEY(activity_id) REFERENCES tb_activities(id) ON DELETE CASCADE
  );

  -- 团建点子库：破冰游戏 / 周边地点 / 组局小贴士，同学们可自由补充
  CREATE TABLE IF NOT EXISTS tb_ideas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL DEFAULT 'game',  -- game 游戏 | spot 地点 | tip 小贴士
    title      TEXT NOT NULL,
    content    TEXT DEFAULT '',
    meta       TEXT DEFAULT '',               -- 附加信息（耗时 / 道具 / 交通 / 人均…）
    likes      INTEGER DEFAULT 0,
    author_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'normal',-- normal | deleted
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 点子点赞（每人每点子一条，可取消）
  CREATE TABLE IF NOT EXISTS tb_idea_likes (
    idea_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    PRIMARY KEY(idea_id, user_id)
  );

  -- 团建照片墙（activity_id 为空 = 日常花絮，不属于某一次活动）
  CREATE TABLE IF NOT EXISTS tb_photos (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    activity_id INTEGER,
    url         TEXT NOT NULL,
    caption     TEXT DEFAULT '',
    uploader_id INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  /* ---------------- 考试周互助打卡（WB06，2026-10-02） ---------------- */
  /* 设计要点：把「各自复习」变成「一起扛」。考期结束由管理员一键封存导出。 */

  -- 打卡：同一人 / 同一天 / 同一科目 只有一条（重复提交覆盖，不新增）
  CREATE TABLE IF NOT EXISTS exam_checkins (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    day        TEXT NOT NULL,                 -- 'YYYY-MM-DD'
    subject    TEXT DEFAULT '其他',            -- 复习科目 / 内容
    goal       TEXT DEFAULT '',               -- 今日目标（一句话）
    done       INTEGER DEFAULT 0,             -- 0 未完成 | 1 已完成
    done_at    TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id, day, subject)
  );

  -- 互助角：have 我有（可分享）/ need 我求（想找）
  CREATE TABLE IF NOT EXISTS exam_helps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL DEFAULT 'need',  -- have | need
    subject    TEXT DEFAULT '其他',
    title      TEXT NOT NULL,
    content    TEXT DEFAULT '',
    author_id  INTEGER,
    status     TEXT NOT NULL DEFAULT 'normal',-- normal | deleted
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 鼓励墙：匿名一句话（author_id 仅后端留存，用于防恶意，绝不对外暴露）
  CREATE TABLE IF NOT EXISTS exam_cheers (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    content    TEXT NOT NULL,
    author_id  INTEGER,                       -- 不对外返回；仅班委可查
    status     TEXT NOT NULL DEFAULT 'normal',-- normal | hidden
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- 考期配置（键值）：exam_start / exam_end / exam_archived
  CREATE TABLE IF NOT EXISTS exam_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  `);

  // ---- 增量迁移：为老库补充新增列（幂等，重复执行安全） ----
  ensureColumn('users', 'theme', "theme TEXT DEFAULT 'auto'");       // auto | light | dark
  ensureColumn('users', 'accent', "accent TEXT DEFAULT 'blue'");     // 主题强调色
  ensureColumn('users', 'density', "density TEXT DEFAULT 'comfortable'"); // comfortable | compact
  ensureColumn('users', 'birthday_hidden', "birthday_hidden INTEGER DEFAULT 0"); // 1=在「近期生日」中隐藏自己

  // ---- 增量迁移：学习资料共享角（WB07，2026-10-02） ----
  // 老的 resources 表只有 课程/描述，这里补「类型 / 年份学期 / 一句话评价」三个字段。
  ensureColumn('resources', 'kind', "kind TEXT DEFAULT '其他'");     // 课件 | 真题 | 笔记 | 答案 | 其他
  ensureColumn('resources', 'term', "term TEXT DEFAULT ''");         // 年份学期，如「2026 秋」
  ensureColumn('resources', 'review', "review TEXT DEFAULT ''");     // 一句话评价（推荐语）

  // ---- 增量迁移：通知加截止日期（2026-11-05） ----
  ensureColumn('notices', 'deadline', "deadline TEXT DEFAULT ''");    // 截止日期 'YYYY-MM-DD HH:MM'，空=无截止

  // ---- 增量迁移：代办活动链接 / 二维码 / 允许忽略（2026-11-05） ----
  ensureColumn('todos', 'link_url', "link_url TEXT DEFAULT ''");                 // 活动报名/详情链接
  ensureColumn('todos', 'link_title', "link_title TEXT DEFAULT ''");             // 链接按钮上的文字
  ensureColumn('todos', 'qr_url', "qr_url TEXT DEFAULT ''");                     // /uploads/todo_qr/xxx.png
  ensureColumn('todos', 'allow_ignore', "allow_ignore INTEGER DEFAULT 0");       // 1=同学可以点「忽略」
  ensureColumn('todos', 'attachments_cleared_at', "attachments_cleared_at TEXT DEFAULT ''"); // 到期自动清除的时间
  ensureColumn('users', 'click_effects', "click_effects TEXT DEFAULT ''");       // ''=跟随站点 | on | off
  ensureColumn('users', 'remind_enabled', "remind_enabled INTEGER DEFAULT 1");   // 0=关掉自己的倒计时提醒

  // 「忽略」单独建表：全员代办在同学勾选完成前根本没有 todo_targets 行，
  // 把 ignored 塞进 todo_targets 会漏掉绝大多数人。
  db.exec(`
  CREATE TABLE IF NOT EXISTS todo_ignores (
    todo_id    INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (todo_id, user_id),
    FOREIGN KEY(todo_id) REFERENCES todos(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_todo_ignores_user ON todo_ignores(user_id);
  `);

  // ---- 增量迁移：开发区压缩包 + 每人草稿箱（2026-11-05） ----
  // 原包留在 uploads/repo_archives/，仓库详情里能「下载原始压缩包」；
  // 展开后的文件仍进 repo_files，二进制用 base64 存 content（is_binary=1）。
  ensureColumn('repos', 'archive_url', "archive_url TEXT DEFAULT ''");            // /uploads/repo_archives/xxx.zip
  ensureColumn('repos', 'archive_name', "archive_name TEXT DEFAULT ''");          // 上传时的原始文件名
  ensureColumn('repos', 'archive_size', "archive_size INTEGER DEFAULT 0");        // 原包字节数
  ensureColumn('repos', 'archive_format', "archive_format TEXT DEFAULT ''");      // ZIP / TGZ / 7-Zip …
  ensureColumn('repos', 'archive_file_count', "archive_file_count INTEGER DEFAULT 0");
  ensureColumn('repo_files', 'is_binary', "is_binary INTEGER DEFAULT 0");         // 1=content 里是 base64
  ensureColumn('repo_files', 'mime', "mime TEXT DEFAULT ''");                     // 预览 / 下载时用

  db.exec(`
  CREATE TABLE IF NOT EXISTS drafts (
    user_id    INTEGER NOT NULL,
    key        TEXT NOT NULL,
    title      TEXT DEFAULT '',
    page       TEXT DEFAULT '',
    data       TEXT DEFAULT '{}',
    updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (user_id, key),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_drafts_user ON drafts(user_id, updated_at DESC);
  `);

  // ---- 增量迁移：报名也能挂活动链接 / 二维码（2026-11-06） ----
  // 以前只有代办有，报名卡片上一个附件都加不了；两边现在字段完全一致。
  ensureColumn('signups', 'link_url', "link_url TEXT DEFAULT ''");
  ensureColumn('signups', 'link_title', "link_title TEXT DEFAULT ''");
  ensureColumn('signups', 'qr_url', "qr_url TEXT DEFAULT ''");
  ensureColumn('signups', 'attachments_cleared_at', "attachments_cleared_at TEXT DEFAULT ''");

  // ---- 增量迁移：开发区可以只贴一个 GitHub 链接（2026-11-06） ----
  // 没有文件、也没有压缩包的仓库是合法的：卡片直接跳外链看源码。
  ensureColumn('repos', 'github_url', "github_url TEXT DEFAULT ''");

  // ---- 增量迁移：开发区自动语言识别（2026-11-06） ----
  // 一个仓库可以同时有多个语言标签；repos.language 仍留着「主语言」给老代码用。
  // manual_languages 单独存作者手填的补充标签：主语言是算出来的结果，不能反过来
  // 当输入，否则删掉一个文件之后旧标签会被一直「补」回来。
  ensureColumn('repos', 'manual_languages', "manual_languages TEXT DEFAULT ''");
  db.exec(`
  CREATE TABLE IF NOT EXISTS repo_languages (
    repo_id  INTEGER NOT NULL,
    language TEXT NOT NULL,
    PRIMARY KEY (repo_id, language),
    FOREIGN KEY(repo_id) REFERENCES repos(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_repo_languages_name ON repo_languages(language);

  -- 班级团建：学习内容 + 「我已学习」打卡
  CREATE TABLE IF NOT EXISTS league_studies (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL,
    source       TEXT DEFAULT '',
    url          TEXT DEFAULT '',
    summary      TEXT DEFAULT '',
    tag          TEXT DEFAULT '学习',         -- 后台标记用，页面不展示
    published_at TEXT DEFAULT '',
    created_by   INTEGER,
    status       TEXT NOT NULL DEFAULT 'normal',
    created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS league_reads (
    study_id   INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (study_id, user_id),
    FOREIGN KEY(study_id) REFERENCES league_studies(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id)  REFERENCES users(id) ON DELETE CASCADE
  );
  -- 打卡门禁：必须先点开过这条学习内容的链接，才允许点「我已学习」
  CREATE TABLE IF NOT EXISTS league_opens (
    study_id   INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    opened_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    PRIMARY KEY (study_id, user_id),
    FOREIGN KEY(study_id) REFERENCES league_studies(id) ON DELETE CASCADE,
    FOREIGN KEY(user_id)  REFERENCES users(id) ON DELETE CASCADE
  );

  -- 休闲区：小游戏 / 小工具库（kind = link 外链 | port 本机端口 | file 上传文件）
  CREATE TABLE IF NOT EXISTS fun_games (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT DEFAULT '',
    kind        TEXT NOT NULL DEFAULT 'link',
    url         TEXT DEFAULT '',
    port        INTEGER DEFAULT 0,
    file_url    TEXT DEFAULT '',
    file_name   TEXT DEFAULT '',
    file_size   INTEGER DEFAULT 0,
    icon        TEXT DEFAULT '🎮',
    created_by  INTEGER,
    status      TEXT NOT NULL DEFAULT 'normal',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- ================= 2026-11-10 班会课后十项需求 =================

  -- (1) 离校 / 返校申报：一人同时只有一条「当前」记录，用 latest 标记，
  --     历史记录留着当轨迹（谁什么时候走的、什么时候回的）。
  CREATE TABLE IF NOT EXISTS absence_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    state       TEXT NOT NULL DEFAULT 'in',      -- in 在校 | out 离校
    destination TEXT DEFAULT '',                 -- 离校去向
    reason      TEXT DEFAULT '',                 -- 事由（可空）
    back_date   TEXT DEFAULT '',                 -- 预计返校日 'YYYY-MM-DD'
    note        TEXT DEFAULT '',                 -- 补充说明
    ip_region   TEXT DEFAULT '',                 -- 登录时的 IP 粗略归属地（仅管理员可见）
    ip          TEXT DEFAULT '',                 -- 原始 IP（仅管理员可见）
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- (2) 请假申请：学生提交，管理员审批
  CREATE TABLE IF NOT EXISTS leaves (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    kind        TEXT NOT NULL DEFAULT '事假',    -- 事假 | 病假 | 其他
    start_date  TEXT DEFAULT '',
    end_date    TEXT DEFAULT '',
    reason      TEXT DEFAULT '',
    status      TEXT NOT NULL DEFAULT 'pending', -- pending | approved | rejected | cancelled
    review_by   INTEGER,
    review_note TEXT DEFAULT '',
    reviewed_at TEXT DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- (2) 身体状况打卡：一人一天一条，可改
  CREATE TABLE IF NOT EXISTS health_checks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    day         TEXT NOT NULL,                   -- 'YYYY-MM-DD'
    status      TEXT NOT NULL DEFAULT 'good',     -- good 正常 | mild 轻微不适 | fever 发热 | see_doctor 已就医
    note        TEXT DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id, day),
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  -- (3) 定期通知：模板 + 生成出来的实例（实例仍然落在 notices 里，首页不用改）
  CREATE TABLE IF NOT EXISTS notice_templates (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    content     TEXT DEFAULT '',
    repeat_kind TEXT NOT NULL DEFAULT 'weekly',  -- weekly 每周 | biweekly 每两周 | monthly 每月
    weekday     INTEGER DEFAULT 5,               -- 1=周一 … 7=周日（weekly / biweekly 用）
    monthday    INTEGER DEFAULT 1,               -- 1-28（monthly 用）
    hour        INTEGER DEFAULT 9,               -- 生成时刻（本地时间）
    is_headline INTEGER DEFAULT 1,
    priority    INTEGER DEFAULT 0,
    enabled     INTEGER NOT NULL DEFAULT 1,
    last_run    TEXT DEFAULT '',                 -- 上次生成日期 'YYYY-MM-DD'
    author_id   INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- (5) 网站链接大全
  CREATE TABLE IF NOT EXISTS site_links (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    url         TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT '常用',
    description TEXT DEFAULT '',
    icon        TEXT DEFAULT '🔗',
    sort_order  INTEGER DEFAULT 0,
    need_login  INTEGER DEFAULT 0,               -- 1=要校园网/统一认证
    status      TEXT NOT NULL DEFAULT 'normal',
    created_by  INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );

  -- (7) 求助 / 悬赏
  CREATE TABLE IF NOT EXISTS helps (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL DEFAULT 'help',    -- help 求助 | bounty 悬赏
    title       TEXT NOT NULL,
    content     TEXT DEFAULT '',
    images      TEXT DEFAULT '',                 -- 逗号分隔的 /uploads/xxx
    reward_points INTEGER DEFAULT 0,             -- 积分悬赏
    reward_note TEXT DEFAULT '',                 -- 自定义答谢（奶茶/代做/请吃饭…）
    status      TEXT NOT NULL DEFAULT 'open',    -- open | solved | closed
    accepted_id INTEGER,                         -- 采纳的回复 id
    author_id   INTEGER,
    solver_id   INTEGER,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS help_replies (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    help_id    INTEGER NOT NULL,
    content    TEXT DEFAULT '',
    images     TEXT DEFAULT '',
    author_id  INTEGER,
    accepted   INTEGER DEFAULT 0,
    status     TEXT NOT NULL DEFAULT 'normal',
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    FOREIGN KEY(help_id) REFERENCES helps(id) ON DELETE CASCADE
  );

  -- (8) CTF：一题一 flag，提交记录用来算分和防刷
  CREATE TABLE IF NOT EXISTS ctf_challenges (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT NOT NULL UNIQUE,            -- 题目代号，如 web01
    title       TEXT NOT NULL,
    category    TEXT NOT NULL DEFAULT 'Web',     -- Web | Misc | Crypto
    difficulty  TEXT NOT NULL DEFAULT '入门',    -- 入门 | 进阶 | 较难
    points      INTEGER DEFAULT 100,
    description TEXT DEFAULT '',
    hint        TEXT DEFAULT '',                 -- 提示（可分多行，前端按行展开）
    flag_hash   TEXT NOT NULL,                   -- flag 的 sha256，库里不存明文
    status      TEXT NOT NULL DEFAULT 'normal',
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS ctf_solves (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    challenge_id INTEGER NOT NULL,
    user_id      INTEGER NOT NULL,
    submitted    TEXT DEFAULT '',                -- 提交原文（便于复盘，仅管理员可见）
    correct      INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(challenge_id, user_id),
    FOREIGN KEY(challenge_id) REFERENCES ctf_challenges(id) ON DELETE CASCADE
  );

  /* ---------------- 班徽 / 班服 / 班歌（2026-11-19） ----------------
     规则：
       · 班歌投票：每人可选 3 首，权重依次 3 / 2 / 1 分；可改票，改票即覆盖旧票。
       · 班徽 / 班服：允许上传图片（jpg/png/gif/webp/bmp/avif/ico/heic）。
       · 投票结果与上传作品【暂不公开】：普通同学只能看到"我已投/我已传"，
         看不到别人投了什么、也看不到票数；管理员可看全部。
  -------------------------------------------------------------------- */
  CREATE TABLE IF NOT EXISTS anthem_songs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    note        TEXT DEFAULT '',                 -- 一句话介绍 / 出处
    link        TEXT DEFAULT '',                 -- 试听链接（可选）
    sort_order  INTEGER DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS anthem_votes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    song_id     INTEGER NOT NULL,
    rank        INTEGER NOT NULL,                -- 1/2/3，对应权重 3/2/1
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime')),
    UNIQUE(user_id, rank),                       -- 一人一档只能放一首
    FOREIGN KEY(song_id) REFERENCES anthem_songs(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS identity_works (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    kind        TEXT NOT NULL,                   -- 'emblem' 班徽 | 'uniform' 班服
    user_id     INTEGER NOT NULL,
    title       TEXT DEFAULT '',
    note        TEXT DEFAULT '',
    image_url   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE TABLE IF NOT EXISTS identity_meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );
  `);

  // ---- 增量迁移：十项需求新增列（2026-11-10，幂等） ----
  // (3) 通知支持父子关系 + 来源模板
  ensureColumn('notices', 'parent_id', "parent_id INTEGER DEFAULT 0");     // 0=顶级通知；>0=挂在某条通知下
  ensureColumn('notices', 'template_id', "template_id INTEGER DEFAULT 0"); // >0 表示由定期模板生成
  // (6) 论坛帖子：作者可改 + 记录改过几次
  ensureColumn('forum_posts', 'edit_count', "edit_count INTEGER DEFAULT 0");
  ensureColumn('forum_posts', 'edited_at', "edited_at TEXT DEFAULT ''");
  // (6) 论坛帖子多图
  ensureColumn('forum_posts', 'images', "images TEXT DEFAULT ''");
  // (7) 悬赏积分：积分记在用户身上
  ensureColumn('users', 'points', "points INTEGER DEFAULT 0");             // 当前可用积分
  // (1) 离校申报：登录时顺手记一次 IP 归属地，方便核对「说在校但人在外地」
  ensureColumn('users', 'last_ip', "last_ip TEXT DEFAULT ''");
  ensureColumn('users', 'last_ip_region', "last_ip_region TEXT DEFAULT ''");
  ensureColumn('users', 'last_seen_at', "last_seen_at TEXT DEFAULT ''");
  // (9) 默认密码提醒：0=还没改过密码（登录后提示），1=已经提示过
  ensureColumn('users', 'pwd_tip_done', "pwd_tip_done INTEGER DEFAULT 0");

  // ---- 一次性迁移：移除「班级课表」功能（2026-10-01） ----
  dropScheduleTables();

  // ---- 一次性迁移：「团建设」从论坛分区拆成独立模块（2026-10-02） ----
  migrateTeamBuildingSection();

  // ---- 班歌候选：新库第一次启动时写一次（2026-11-19）----
  // 只在表为空时写，管理员后来加的歌 / 同学投的票都不会被动到。
  seedAnthemSongs();
}

/**
 * 班歌候选的初始名单。
 * 名单本身放在 server/anthem_seed.js（唯一数据源），这里只负责「空表才写」。
 * 背景：候选来自班级问卷第 6 题，去重后 25 首 + 校歌备选。
 */
function seedAnthemSongs() {
  try {
    const n = db.prepare('SELECT COUNT(*) c FROM anthem_songs').get().c;
    if (n > 0) return;
    const list = require('./anthem_seed');
    const ins = db.prepare('INSERT INTO anthem_songs(title, note, link, sort_order) VALUES(?,?,?,?)');
    const tx = db.transaction(() => list.forEach((s, i) => ins.run(s.title, s.note || '', '', i)));
    tx();
    console.log('[seed] 已写入班歌候选 ' + list.length + ' 首');
  } catch (e) {
    console.log('[seed] 班歌候选写入跳过：' + e.message);
  }
}

/**
 * 删除课表相关的三张表。
 * 背景：课表功能已下线（学校官方 App 的课表更权威），相关页面 / 接口 / 导入脚本一并移除。
 * 表里的数据是导入生成的派生数据，删除前先导出到 docs/_归档/ 留档，避免不可逆丢失。
 */
function dropScheduleTables() {
  const exists = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('schedule_courses','schedule_slots','schedule_meta')"
  ).all().map(r => r.name);
  if (!exists.length) return;   // 已经删过了

  // 先留档
  try {
    const dump = {};
    for (const t of ['schedule_courses', 'schedule_slots', 'schedule_meta']) {
      if (exists.includes(t)) dump[t] = db.prepare(`SELECT * FROM ${t}`).all();
    }
    const dir = path.join(__dirname, '..', 'docs', '_归档');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, '课表数据-归档.json');
    fs.writeFileSync(out, JSON.stringify({ archived_at: localDateTime(), reason: '课表功能下线', data: dump }, null, 2), 'utf8');
    console.log('[migrate] 课表数据已归档到', out);
  } catch (e) { console.warn('[migrate] 课表数据归档失败（仍继续删除）：', e.message); }

  db.exec('DROP TABLE IF EXISTS schedule_slots; DROP TABLE IF EXISTS schedule_courses; DROP TABLE IF EXISTS schedule_meta;');
  console.log('[migrate] 已删除课表相关表：', exists.join(', '));
}

/**
 * 一次性迁移：「团建设」从论坛分区拆成独立顶级模块（2026-10-02）。
 *
 * 背景：2026-10-01 先把团建设做成了论坛下的一个常驻分区；但「班委办事」和
 * 「大家一起玩」是两件事，混在论坛里两边都不舒服，于是拆成独立模块
 * （活动 + 报名 + 点子库 + 照片墙）。
 *
 * 安全策略：**只有当该分区里的帖子全部是系统开版帖时才删除分区**
 * （说明没有同学真正发过言）；一旦发现非种子帖，就保留分区不动，
 * 交给管理员人工确认，绝不误删真实讨论。
 */
function migrateTeamBuildingSection() {
  const sec = db.prepare("SELECT * FROM forum_sections WHERE name = '团建设'").get();
  if (!sec) return;   // 新库 / 已经迁移过

  const posts = db.prepare('SELECT * FROM forum_posts WHERE section_id = ?').all(sec.id);
  const seedOnly = posts.every(p => TB_FORUM_SEED_TITLES.includes(p.title));
  if (!seedOnly) {
    console.warn('[migrate] 「团建设」论坛分区里检测到非开版帖（可能有同学发言），已保留分区，请人工确认后再决定是否删除');
    return;
  }

  // 删除前先把内容归档，避免不可逆丢失
  try {
    const dir = path.join(__dirname, '..', 'docs', '_归档');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, '团建设论坛帖-归档.json'),
      JSON.stringify({ archived_at: localDateTime(), reason: '团建设已拆分为独立模块', data: posts }, null, 2),
      'utf8'
    );
  } catch (e) { console.warn('[migrate] 团建设帖归档失败（仍继续删除）：', e.message); }

  db.prepare('DELETE FROM forum_sections WHERE id = ?').run(sec.id); // 帖子随外键 CASCADE 一并删除
  console.log(`[migrate] 已把「团建设」从论坛分区中移除（归档 ${posts.length} 篇开版帖）`);
}

/* ------------------------------------------------------------------ */
/* 一次性迁移：点子库示例数据清空（2026-11-06，站长说这 42 条没啥用）   */
/* ------------------------------------------------------------------ */
/**
 * 安全策略（照「拆/删之前先看数据」的规矩）：
 *   1. 只删「标题属于开站种子 且 作者是站长」的行；同学自己贡献的点子一条不动。
 *   2. 删之前把整张表（含点赞）导出到 docs/_归档/，随时能翻回来。
 *   3. 用 settings 里的标记防重复，重启不会再删第二次。
 * 功能本身保留：点子库还能继续添加，只是不再预置那 42 条。
 */
function clearSeedIdeas() {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'ideas_seed_cleared'").get()) return;
  const mark = () => db.prepare(
    "INSERT INTO settings (key,value) VALUES ('ideas_seed_cleared', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
  ).run(localDateTime());

  const rows = db.prepare('SELECT * FROM tb_ideas').all();
  if (!rows.length) return mark();
  const likes = db.prepare('SELECT * FROM tb_idea_likes').all();
  const seedTitles = new Set(TB_SEED_IDEAS.map(x => x.title));
  const adminIds = new Set(db.prepare("SELECT id FROM users WHERE role IN ('admin','superadmin')").all().map(u => u.id));
  const doomed = rows.filter(r => seedTitles.has(r.title) && adminIds.has(r.author_id));
  if (!doomed.length) { console.log('[migrate] 点子库里没有开站示例数据，保留不动'); return mark(); }

  try {
    const dir = path.join(__dirname, '..', 'docs', '_归档');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '点子库示例数据-归档.json'),
      JSON.stringify({ archived_at: localDateTime(), reason: '站长要求清掉开站预置的 42 条点子，功能保留',
                       ideas: rows, likes }, null, 2), 'utf8');
  } catch (e) { console.warn('[migrate] 点子库归档失败（仍继续清理）：', e.message); }

  const ids = doomed.map(r => r.id);
  const delLike = db.prepare('DELETE FROM tb_idea_likes WHERE idea_id = ?');
  const delIdea = db.prepare('DELETE FROM tb_ideas WHERE id = ?');
  db.transaction(() => { for (const id of ids) { delLike.run(id); delIdea.run(id); } })();
  mark();
  console.log(`[migrate] 点子库示例数据已清理 ${ids.length} 条（同学自己发的保留，原数据已归档）`);
}

/**
 * 存量仓库补语言标签。每次启动全量重算（几百个文件，毫秒级），
 * 这样上传新包、手动加文件、老仓库升级用的是同一套规则，不会留下过期标签。
 */
function refreshAllRepoLanguages() {
  // 老库里 repos.language 是作者当年手填的语言。第一次升级时把它搬进
  // manual_languages，之后「手填的」和「按文件算出来的」彻底分开，只跑一次。
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'lang_manual_backfilled'").get()) {
    db.prepare("UPDATE repos SET manual_languages = language WHERE language <> '' AND manual_languages = ''").run();
    db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('lang_manual_backfilled', ?)").run(localDateTime());
  }
  const repos = db.prepare('SELECT id, language, manual_languages FROM repos').all();
  const pathsOf = db.prepare('SELECT path FROM repo_files WHERE repo_id = ?');
  const ins = db.prepare('INSERT OR IGNORE INTO repo_languages (repo_id, language) VALUES (?,?)');
  const upd = db.prepare('UPDATE repos SET language = ? WHERE id = ?');
  db.transaction(() => {
    db.prepare('DELETE FROM repo_languages').run();
    for (const r of repos) {
      const langs = LANG.detectLanguages(pathsOf.all(r.id).map(x => x.path), r.manual_languages || '');
      for (const l of langs) ins.run(r.id, l);
      if (!r.language && langs.length) upd.run(langs[0], r.id);
    }
  })();
  if (repos.length) console.log(`[migrate] 已为 ${repos.length} 个代码仓库重算语言标签`);
}

/**
 * 班级团建的两条学习内容入口。
 * 2026-11-06 站长要求：这一页不写本站自己组织的文字，只投放学习内容链接。
 * 所以这里只有「名称 + 来源 + 链接」，没有说明、没有表态、没有机构排序。
 */
const LEAGUE_SEED_STUDIES = [
  {
    title: '青年大学习',
    source: '',
    url: 'https://www.gqt.org.cn/ztjy/ckzl/xxsp/',
    summary: '', tag: '学习', published_at: ''
  },
  {
    title: '学习强国',
    source: '',
    url: 'https://www.xuexi.cn/',
    summary: '', tag: '学习', published_at: ''
  }
];

/** 老库里种子条目的标题归一化：按链接认，不按标题猜 */
const LEAGUE_SEED_TITLES = {
  'https://www.gqt.org.cn/ztjy/ckzl/xxsp/': '青年大学习',
  'https://www.xuexi.cn/': '学习强国'
};

/**
 * 把老库里两条种子自带的说明文字、机构标签清掉（2026-11-06 站长要求）。
 * 只认种子那两条链接，班委后来自己加的内容一个字都不动；先归档再改；重复跑无副作用。
 */
function neutralizeLeagueWording() {
  const seedUrls = LEAGUE_SEED_STUDIES.map(s => s.url);
  const marks = seedUrls.map(() => '?').join(',');
  const rows = db.prepare(`SELECT id, title, source, url, summary, tag FROM league_studies
      WHERE url IN (${marks})
        AND (summary <> '' OR tag IN ('党中央','团中央') OR title LIKE '%党中央%'
             OR source IN ('中国共青团网','中国共青团网 · 团员和青年主题教育学习平台','学习强国平台'))`)
    .all(...seedUrls);
  if (!rows.length) return;
  try {
    const dir = path.join(__dirname, '..', 'docs', '_归档');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '团建旧文案-归档.json'),
      JSON.stringify({
        archived_at: localDateTime(),
        reason: '站长要求班级团建页不写本站自己组织的文字，只投放学习内容链接；清掉前的原文留档',
        items: rows
      }, null, 2), 'utf8');
    console.log('[migrate] 团建旧文案已归档到 docs/_归档/团建旧文案-归档.json');
  } catch (e) { console.warn('[migrate] 团建旧文案归档失败（仍继续清理）：', e.message); }
  const upd = db.prepare("UPDATE league_studies SET summary = '', source = '', tag = '学习' WHERE id = ?");
  const ren = db.prepare('UPDATE league_studies SET title = ? WHERE id = ?');
  db.transaction(() => {
    for (const r of rows) {
      upd.run(r.id);
      const want = LEAGUE_SEED_TITLES[r.url];
      if (want && r.title !== want) ren.run(want, r.id);
    }
  })();
  console.log(`[migrate] 班级团建：已清掉 ${rows.length} 条种子内容的说明文字与机构标签（内容链接保留）`);
}

function seedLeagueStudies() {
  if (db.prepare('SELECT COUNT(*) c FROM league_studies').get().c > 0) return;
  const admin = db.prepare("SELECT id FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1").get();
  const ins = db.prepare(`INSERT INTO league_studies
    (title, source, url, summary, tag, published_at, created_by) VALUES (?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (const s of LEAGUE_SEED_STUDIES)
      ins.run(s.title, s.source, s.url, s.summary, s.tag, s.published_at, admin ? admin.id : null);
  })();
  console.log(`[seed] 班级团建：写入 ${LEAGUE_SEED_STUDIES.length} 条官方学习入口`);
}

/** 休闲区预置一条「默契挑战」：小游戏在 8106 端口，是个独立服务 */
function seedFunGames() {
  if (db.prepare('SELECT COUNT(*) c FROM fun_games').get().c > 0) return;
  db.prepare(`INSERT INTO fun_games (title, description, kind, port, icon, created_by)
              VALUES (?,?,?,?,?,?)`)
    .run('默契挑战', '班里同学自己做的多人默契小游戏。要玩之前，先在电脑上双击「启动 / 6-默契挑战-8106 / 启动.bat」；服务开着时，同局域网的同学点这里就能进。',
         'port', 8106, '🤝', null);
  console.log('[seed] 休闲区：预置「默契挑战（8106）」入口');
}

/** 若设置项不存在则写入默认值（幂等）——用于给老库补齐新增的站点设置 */
function ensureSettings() {
  const ins = db.prepare('INSERT INTO settings (key, value) VALUES (?,?)');
  const extra = {
    birthday_board: 'on',  // on=首页展示「近期生日」卡片；off=整站关闭
    click_effects: 'off',  // on=全站默认开启点击特效；off=默认关闭（同学可自己覆盖）
    archive_max_mb: '200', // 开发区压缩包上限（MB），站长可在后台改
    game_max_mb: '200'     // 休闲区小游戏文件上限（MB）
  };
  for (const [k, v] of Object.entries(extra)) {
    if (!db.prepare('SELECT 1 FROM settings WHERE key = ?').get(k)) {
      ins.run(k, v);
      console.log(`[migrate] settings 新增项 ${k} = ${v}`);
    }
  }
}

/** 若表中缺少某列则补上（SQLite 不支持 ADD COLUMN IF NOT EXISTS） */
function ensureColumn(table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some(c => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    console.log(`[migrate] ${table} 新增列 ${column}`);
  }
}

/* ------------------------------------------------------------------ */
/* 种子数据                                                             */
/* ------------------------------------------------------------------ */
// 名单在 server/roster.js（公开版为占位数据）
const { ROSTER, SUPERADMIN_IDS } = require('./roster');

// 本学期课程 —— 用于论坛学科分区（示例数据，按实际情况改）
const COURSES = [
  { name: "数学分析(B1)", icon: "📐", desc: "理科基础课" },
  { name: "力学A", icon: "🧲", desc: "理科基础课" },
  { name: "化学原理B", icon: "🧪", desc: "理科基础课" },
  { name: "计算机程序设计", icon: "💻", desc: "机房上机" },
  { name: "科学、技术与工程导论", icon: "🔬", desc: "多院系联合" },
  { name: "先进制造实践", icon: "🛠️", desc: "工程实践中心" },
  { name: "思想道德与法治", icon: "⚖️", desc: "思政课程" },
  { name: "习近平新时代中国特色社会主义思想概论", icon: "📖", desc: "思政课程" }
];

const PERMANENT_SECTIONS = [
  { name: "科研交流", icon: "🔭", desc: "课题、论文、竞赛、实验室经验分享" },
  { name: "AI 与前沿", icon: "🤖", desc: "人工智能、大模型、前沿科技讨论" },
  { name: "聊天灌水", icon: "☕", desc: "日常闲聊、生活吐槽、表情包" },
  { name: "班级事务", icon: "📌", desc: "班委工作、活动组织、意见建议" }
];

/* ------------------------------------------------------------------ */
/* 「团建设」独立模块的种子数据                                          */
/* 2026-10-02：团建设从论坛分区拆成独立模块，原 4 篇开版帖改写成结构化数据  */
/* —— 活动示例 + 点子库（20 个游戏 / 16 个地点 / 6 条组局小贴士）。        */
/* 仅在模块为空时写入，之后由同学们自由补充。                              */
/* ------------------------------------------------------------------ */

// 原论坛分区里那 4 篇开版帖的标题 —— 只用于迁移时判断「有没有同学真实发言」
const TB_FORUM_SEED_TITLES = [
  "【置顶】团建活动总帖 · 活动预告 / 报名 / 回顾都在这儿",
  "🎲 破冰游戏清单 · 20 个适合班级的零道具游戏（随取随用）",
  "📍 合肥周边团建地点清单（周末 1 日游，附交通与花费）",
  "📸 团建照片墙 · 每次活动的合影与花絮都放这儿"
];

// 活动种子：一条明确标注「示例」的筹备中活动，班委可直接编辑，也可以删掉换成自己的计划
const TB_SEED_ACTIVITIES = [
  {
    title: "【示例】国庆假期后 · 班级第一次破冰局",
    summary: "趁大家刚熟络，找个周末下午一起玩两小时，顺路吃个饭。",
    location: "待定（校内操场 or 天鹅湖）",
    meet_time: "",
    budget: "人均 0~50（看最终去哪儿）",
    capacity: 0,
    status: "planning",
    content:
`这是一条**示例活动**，用来演示「团建设」怎么用 —— 班委可以直接点「编辑」改成你们的真实计划，也可以删掉重新发起。

## 打算怎么玩

1. 先在「点子库」里挑 2~3 个破冰游戏（推荐：两真一假 → 解手链 → 谁是卧底）；
2. 地点看人数定：人少就校内操场，人多就去天鹅湖；
3. 玩完顺路吃个饭，AA 制。

## 时间怎么定

发出来之后，想去的同学点「我要报名」，并在备注里写下**你方便的时段**（比如「周六下午」「周日都行」），
班委按大家的时间挑一个重合度最高的。

---

**班委注意**：时间地点定下来后，记得回来把上面的「集合时间 / 地点 / 预算」填上，状态改成「报名中」。`
  }
];

// 点子库种子：20 个破冰游戏 + 16 个周边地点 + 6 条组局小贴士
const TB_SEED_IDEAS = [
  /* ---------- 🎲 破冰游戏（20 个） ---------- */
  { kind: "game", title: "两真一假", meta: "5~10 分钟 · 零道具 · 开场", content: "每人说三件事，两真一假，其他人猜哪句是假的。破冰神器，第一次见面就能玩。" },
  { kind: "game", title: "名字接龙", meta: "5~10 分钟 · 零道具 · 开场", content: "第一个人说「我是爱打球的张三」，第二个人要重复前面所有人再自我介绍，说错的人表演。" },
  { kind: "game", title: "抢数字", meta: "5~10 分钟 · 零道具 · 开场", content: "全员随机报 1~N，两人同时报同一个数就要喊出对方名字，喊不出的淘汰。" },
  { kind: "game", title: "大风吹", meta: "5~10 分钟 · 需要座位 · 开场", content: "一人当鬼喊「大风吹，吹戴眼镜的人」，符合条件的人必须换座位。" },
  { kind: "game", title: "你画我猜（手机版）", meta: "5~10 分钟 · 手机 · 开场", content: "手机轮流画，最简单也最容易笑场。" },
  { kind: "game", title: "谁是卧底", meta: "20~30 分钟 · 手机小程序 · 对抗", content: "6 人以上，节奏紧凑，最能看出谁在演。" },
  { kind: "game", title: "UNO / 狼人杀", meta: "20~30 分钟 · 桌游 · 对抗", content: "教室就能开，人越多越热闹。" },
  { kind: "game", title: "解手链", meta: "20~30 分钟 · 零道具 · 对抗", content: "全员手拉手围圈，打乱后不松手解开，考验协作。" },
  { kind: "game", title: "无敌风火轮", meta: "20~30 分钟 · 报纸 + 胶带 · 对抗", content: "报纸做履带，全员站进去往前挪，笑点密集。" },
  { kind: "game", title: "两人三足接力", meta: "20~30 分钟 · 绳子 · 对抗", content: "经典项目，操场或走廊都行。" },
  { kind: "game", title: "剧本推理", meta: "一节课 · 剧本 · 安静", content: "一节课的时间正好，适合下雨天在教室开。" },
  { kind: "game", title: "海龟汤", meta: "30 分钟 · 零道具 · 安静", content: "主持人给一个诡异结局，大家提问还原真相。" },
  { kind: "game", title: "猜歌名", meta: "20 分钟 · 手机 + 音响 · 安静", content: "放前奏抢答，手机连音响即可。" },
  { kind: "game", title: "成语接龙 / 飞花令", meta: "15 分钟 · 零道具 · 安静", content: "零成本，随时能开。" },
  { kind: "game", title: "真心话盲盒", meta: "20 分钟 · 纸笔 · 安静", content: "匿名写下想问的问题，随机抽。" },
  { kind: "game", title: "盲行", meta: "30 分钟 · 眼罩 · 协作", content: "一人蒙眼，搭档口头指挥绕过障碍。" },
  { kind: "game", title: "不倒森林", meta: "20 分钟 · 长杆 · 协作", content: "全员换位时接住旁边人的杆子。" },
  { kind: "game", title: "信任背摔", meta: "30 分钟 · 垫子 · 协作", content: "需要垫子，注意安全，量力而行。" },
  { kind: "game", title: "驿站传书", meta: "20 分钟 · 纸笔 · 协作", content: "一队人背对背传信息，最后比对结果。" },
  { kind: "game", title: "穿越雷阵", meta: "30 分钟 · 粉笔 / 地贴 · 协作", content: "地上画格子，只有一条安全路径，踩错重来。" },

  /* ---------- 📍 周边地点（16 个） ---------- */
  { kind: "spot", title: "校园湖景", meta: "步行 · 0 元 · 微团建", content: "就在校区里，散步拍照、晚上吹风，最省事的「微团建」。" },
  { kind: "spot", title: "附近园区 / 操场", meta: "步行 · 0 元 · 运动", content: "打篮球、踢球、夜跑，约人最方便。" },
  { kind: "spot", title: "图书馆前的草坪", meta: "步行 · 0 元 · 野餐", content: "天气好可以野餐（注意别踩草坪，看现场标识）。" },
  { kind: "spot", title: "天鹅湖 & 政务区", meta: "地铁 1 号线 · 人均 50~80", content: "夜景、散步、商圈吃饭，交通最顺。" },
  { kind: "spot", title: "淮河路步行街 / 逍遥津", meta: "地铁 2 号线 · 人均 40~60", content: "吃小吃、逛公园，老合肥的味道。" },
  { kind: "spot", title: "安徽省博物院", meta: "地铁 2 号线 · 免费（需预约）", content: "安静型、下雨天的最佳备选。" },
  { kind: "spot", title: "合柴 1972", meta: "打车 20 分钟 · 人均 30~50", content: "文创园，拍照出片。" },
  { kind: "spot", title: "罍街", meta: "打车 15 分钟 · 人均 50~90", content: "夜宵、聚会。" },
  { kind: "spot", title: "大蜀山", meta: "打车 30 分钟 · 人均 0~30", content: "合肥最出名的爬山点，2~3 小时登顶，看日出/日落都行。注意：晚上山路黑，别单独去。" },
  { kind: "spot", title: "巢湖 · 中庙 / 半汤", meta: "车程 1 小时+ · 人均 80~150", content: "湖边风景好，适合一整天，建议拼车。" },
  { kind: "spot", title: "三河古镇", meta: "车程 1 小时 · 人均 80~120", content: "古街 + 小吃，一天刚好。" },
  { kind: "spot", title: "紫蓬山", meta: "车程 1 小时 · 人均 50~80", content: "人少，适合徒步。" },
  { kind: "spot", title: "融创乐园 / 海洋馆", meta: "车程 40 分钟 · 人均 150~250", content: "想玩刺激的可以选，票价偏高。" },
  { kind: "spot", title: "黄山", meta: "2 天 · 人均 500+", content: "要提前订山上住宿，最好避开节假日。" },
  { kind: "spot", title: "宏村 / 西递", meta: "2 天 · 人均 300+", content: "和黄山可以连着玩。" },
  { kind: "spot", title: "南京 / 武汉", meta: "高铁 1~2 小时 · 人均 300~500", content: "周末说走就走。" },

  /* ---------- 💡 组局小贴士（6 条） ---------- */
  { kind: "tip", title: "人数齐了再订票订车", meta: "组局纪律", content: "别先斩后奏 —— 有人临时不来，费用不好摊。" },
  { kind: "tip", title: "费用 AA，账单当天公示", meta: "组局纪律", content: "班委垫付的钱要当天发到班级群，透明最省事。" },
  { kind: "tip", title: "行程发班级群，留紧急联系人", meta: "安全", content: "出校门前把行程和同行名单发群里，指定一个紧急联系人。" },
  { kind: "tip", title: "带家长 / 朋友提前说一声", meta: "组局纪律", content: "方便班委算人数、订位置。" },
  { kind: "tip", title: "身体接触的游戏先确认意愿", meta: "安全", content: "信任背摔这类项目，先问一句「有没有人不方便」，不勉强任何人。" },
  { kind: "tip", title: "发照片前问一下同框的同学", meta: "尊重", content: "有人不愿意露脸就打个码，或者别发。尊重每个人。" }
];

function seed() {
  const hasUsers = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (hasUsers === 0) {
    const ins = db.prepare(
      `INSERT INTO users (name, student_id, password_hash, password_salt, role, political, signature)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    const tx = db.transaction(() => {
      for (const [name, sid] of ROSTER) {
        const role = SUPERADMIN_IDS.has(sid) ? 'superadmin' : 'member'; // 站长（学号写在 roster.js 里，不进审计包）
        const { hash, salt } = hashPassword(sid); // 默认密码 = 学号
        ins.run(name, sid, hash, salt, role, '共青团员', `大家好，我是${name}~`);
      }
    });
    tx();
    console.log('[seed] 已导入班级名单：', ROSTER.length, '人');
  }

  // 确保班主任账号存在（最高权限，账号=teacher，初始密码=teacher）
  // 2026-11-19：加了 WB_FAKE_IDENTITIES=1 开关。安全演练沙盒用它，把真实姓名换掉，
  //   免得一个"演练副本"里还挂着一个真名 + 可真登的最高权限账号被外部 AI 打到。
  //   真实环境不设这个变量，行为完全不变。
  const FAKE_IDS = process.env.WB_FAKE_IDENTITIES === '1';
  const teacher = db.prepare('SELECT * FROM users WHERE student_id = ?').get('teacher');
  if (!teacher) {
    const { hash, salt } = hashPassword(FAKE_IDS ? 'ArenaTeacher!' : 'teacher');
    db.prepare(
      `INSERT INTO users (name, student_id, password_hash, password_salt, role, signature)
       VALUES (?,?,?,?,?,?)`
    ).run(FAKE_IDS ? '演练班主任' : '示例班主任', 'teacher', hash, salt, 'superadmin', FAKE_IDS ? '演练角色' : '班主任');
    console.log('[seed] 已创建班主任账号：' + (FAKE_IDS ? '演练班主任' : '示例班主任') + ' / teacher（最高管理员）');
  } else if (FAKE_IDS && teacher.name !== '演练班主任') {
    // 副本里已有真名班主任 ⇒ 就地改名（口令也换掉，杜绝用真口令登进去）
    const { hash, salt } = hashPassword('ArenaTeacher!');
    db.prepare('UPDATE users SET name = ?, password_hash = ?, password_salt = ?, signature = ? WHERE id = ?')
      .run('演练班主任', hash, salt, '演练角色', teacher.id);
    console.log('[seed] 已把班主任账号改名为演练角色');
  }

  const hasSections = db.prepare('SELECT COUNT(*) c FROM forum_sections').get().c;
  if (hasSections === 0) {
    const ins = db.prepare(
      `INSERT INTO forum_sections (name, description, icon, kind, sort_order) VALUES (?,?,?,?,?)`
    );
    let o = 0;
    for (const c of COURSES) ins.run(c.name, c.desc, c.icon, 'subject', o++);
    for (const s of PERMANENT_SECTIONS) ins.run(s.name, s.desc, s.icon, 'permanent', o++);
    console.log('[seed] 已创建论坛分区：', COURSES.length + PERMANENT_SECTIONS.length, '个');
  }

  const hasSettings = db.prepare('SELECT COUNT(*) c FROM settings').get().c;
  if (hasSettings === 0) {
    const ins = db.prepare('INSERT INTO settings (key, value) VALUES (?,?)');
    const defaults = {
      site_name: '班级空间',
      site_subtitle: '示例班级 · 班级空间',
      site_notice: '欢迎来到班级空间！',
      review_mode: 'off',            // on=作品需审核；off=直接发布
      allow_register: 'off',         // 关闭自由注册，仅名单内同学可登录
      birthday_board: 'on',          // on=首页展示「近期生日」卡片；off=整站关闭
      click_effects: 'off'           // on=全站默认开启点击特效；off=默认关闭
    };
    for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
  }

  const hasNotice = db.prepare('SELECT COUNT(*) c FROM notices').get().c;
  if (hasNotice === 0) {
    db.prepare(
      `INSERT INTO notices (title, content, is_headline, priority) VALUES (?,?,?,?)`
    ).run(
      '🎉 班级空间正式上线啦！',
      '欢迎各位同学！在这里你可以查看班级风采、参与论坛讨论、接收班级通知、管理个人代办、分享作品与代码。\n\n' +
      '【使用说明】\n1. 用「姓名 + 学号」登录（默认密码也是学号，可在个人主页修改）。\n' +
      '2. 首次登录请到「个人主页」完善自己的资料。\n' +
      '3. 管理员由站长和班主任统一设置。\n\n有任何问题请联系班委~',
      1, 100
    );
  }

  // 班级风采：优先从 media_manifest.json 导入（由 server/import_media.py 生成）
  const hasGallery = db.prepare('SELECT COUNT(*) c FROM gallery').get().c;
  if (hasGallery === 0) {
    const mf = path.join(__dirname, 'media_manifest.json');
    if (fs.existsSync(mf)) {
      try {
        const items = JSON.parse(fs.readFileSync(mf, 'utf8'));
        const ins = db.prepare(
          `INSERT INTO gallery (title, description, url, type, category, cover, sort_order)
           VALUES (?,?,?,?,?,?,?)`
        );
        const tx = db.transaction(() => {
          let i = 0;
          for (const it of items) {
            ins.run(it.title || '班级风采', it.desc || '', it.url, it.type || 'image',
                    it.category || '班级活动', it.cover || '', i++);
          }
        });
        tx();
        console.log('[seed] 已导入班级风采：', items.length, '项');
      } catch (e) { console.warn('[seed] 风采导入失败：', e.message); }
    }
  }
}

/**
 * 老库补齐：新增的常驻分区（如「团建设」）在已有数据库里不会自动出现，
 * 这里按名称幂等补插，不影响同学们自己建的分区。
 */
function ensureSections() {
  const has = db.prepare('SELECT 1 FROM forum_sections WHERE name = ?');
  const ins = db.prepare(
    'INSERT INTO forum_sections (name, description, icon, kind, sort_order) VALUES (?,?,?,?,?)'
  );
  const nextOrder = () => db.prepare('SELECT IFNULL(MAX(sort_order),0)+1 n FROM forum_sections').get().n;
  for (const s of PERMANENT_SECTIONS) {
    if (!has.get(s.name)) {
      ins.run(s.name, s.desc, s.icon, 'permanent', nextOrder());
      console.log(`[migrate] 论坛新增常驻分区：${s.icon} ${s.name}`);
    }
  }
}

/**
 * 「班级活动」模块种子：只放一个示例活动。
 * 点子库那 42 条开站示例已按站长要求清掉，这里不再写回（功能仍在，随时可自己加）。
 * 仅当一条活动都没有时才写入，避免重启冲掉同学们自己发起的活动。
 */
function seedTeamBuildingModule() {
  const n = db.prepare('SELECT COUNT(*) c FROM tb_activities').get().c;
  if (n > 0) return;

  // 站长（superadmin）作为作者
  const admin = db.prepare("SELECT id FROM users WHERE role = 'superadmin' ORDER BY id LIMIT 1").get();
  const uid = admin ? admin.id : null;

  const insA = db.prepare(
    `INSERT INTO tb_activities (title, summary, content, location, meet_time, budget, capacity, status, author_id)
     VALUES (?,?,?,?,?,?,?,?,?)`
  );
  const tx = db.transaction(() => {
    for (const a of TB_SEED_ACTIVITIES)
      insA.run(a.title, a.summary || '', a.content || '', a.location || '',
               a.meet_time || '', a.budget || '', a.capacity || 0, a.status || 'open', uid);
  });
  tx();
  console.log(`[seed] 已写入班级活动模块种子：${TB_SEED_ACTIVITIES.length} 个示例活动`);
}

migrate();
seed();
ensureSettings();           // 老库补齐新增的站点设置项（必须放在 seed() 之后）
ensureSections();           // 老库补齐新增的常驻分区
clearSeedIdeas();           // 清掉点子库 42 条开站示例（先归档，只删种子，只跑一次）
seedTeamBuildingModule();   // 班级活动示例（仅在一条活动都没有时）
seedLeagueStudies();        // 班级团建两条学习内容入口（幂等）
neutralizeLeagueWording();  // 老库里种子自带的说明文字 / 机构标签清掉（先归档，幂等）
seedFunGames();             // 休闲区预置默契挑战入口（幂等）
refreshAllRepoLanguages();  // 存量代码仓库补语言标签

module.exports = {
  db, hashPassword, verifyPassword, normalizePassword, localDateTime, DB_PATH,
  ROSTER, COURSES, PERMANENT_SECTIONS,
  TB_FORUM_SEED_TITLES, TB_SEED_ACTIVITIES, TB_SEED_IDEAS, LEAGUE_SEED_STUDIES,
  refreshAllRepoLanguages, neutralizeLeagueWording
};
