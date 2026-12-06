/**
 * 班级网站 · 备份引擎
 * ============================================================================
 * 由 backup.bat 调用，也可单独运行：
 *     node server/backup.js                 # 智能备份（uploads 没变就只备份数据库）
 *     node server/backup.js --full          # 强制完整备份（数据库 + uploads）
 *     node server/backup.js --no-uploads    # 只备份数据库
 *     node server/backup.js --dry-run       # 只报告将要做什么，不写任何文件
 *     node server/backup.js --out D:\x --keep 8
 *
 * 备份产物：`示例班级\班级网站备份\自动\backup-{full|db}-YYYYMMDD-HHMM.zip`
 *   - 内含 class.db（SQLite 一致性快照：WAL checkpoint + VACUUM INTO）
 *   - full 模式另含 uploads/ 全量
 *   - 保留最近 N 份（默认 8 份 = 8 周），更早的自动删除
 *
 * 实现要点：
 *   * **不复制 uploads**：直接用 bsdtar 的多 `-C` 能力从源目录打包，
 *     省掉 680MB 的临时拷贝（既快又省磁盘）。
 *   * **打包后校验**：文件存在 + 大小 > 0 + 包内确实含 class.db +
 *     （full 模式）确实含 uploads/；任一不过就把包改名 .FAILED.zip 并报错。
 *   * **全量/增量自动判断**：uploads 目前 681MB/17 个文件且几乎不变，
 *     每周全量打 8 份 = 5.4GB 冗余。故按 uploads 指纹（文件数+总字节+最新mtime）
 *     判断：变了才 full，没变就只备份数据库，并在包里写 UPLOADS_FROM.txt
 *     指明哪一份 full 包含完整 uploads。要强制全量：`backup.bat --full`。
 */
const path = require('path');
const fs = require('fs');
const os = require('os');

const ROOT = path.join(__dirname, '..');                                   // 班级网站/
const DB_SRC = process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db');
const UPLOADS_DIR = path.join(ROOT, 'public', 'uploads');
const { zip, listZip } = require('./zip');

/* ----------------------------- 参数解析 ----------------------------- */
const argv = process.argv.slice(2);
const has = f => argv.includes(f);
function opt(name, def) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
}
const FORCE_FULL = has('--full');
const NO_UPLOADS = has('--no-uploads');
const DRY = has('--dry-run');
const QUIET = has('--quiet');
const KEEP = Math.max(1, parseInt(opt('--keep', '8'), 10) || 8);
const OUT_DIR = opt('--out', path.join(ROOT, '..', '班级网站备份', '自动'));

const log = (...a) => { if (!QUIET) console.log(...a); };
const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
function human(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
  return (n / 1073741824).toFixed(2) + ' GB';
}

/* --------------------- 1. 数据库一致性快照 --------------------- */
function snapshotDb(dest) {
  const Database = require('better-sqlite3');
  let db;
  try {
    db = new Database(DB_SRC);
    db.pragma('busy_timeout = 10000');
    db.pragma('wal_checkpoint(TRUNCATE)');            // WAL 落盘，保证快照完整
    db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`);
    db.close();
    return { mode: 'VACUUM INTO（一致性快照）', extra: [] };
  } catch (e) {
    try { if (db && db.open) db.close(); } catch (_) {}
    log('  ⚠ VACUUM INTO 失败（' + e.message + '），退化为文件级复制（含 -wal/-shm）');
    const extra = [];
    fs.copyFileSync(DB_SRC, dest);
    for (const sfx of ['-wal', '-shm']) {
      if (fs.existsSync(DB_SRC + sfx)) {
        fs.copyFileSync(DB_SRC + sfx, dest + sfx);
        extra.push('class.db' + sfx);
      }
    }
    return { mode: '文件级复制（含 -wal/-shm）', extra };
  }
}

/* --------------------- 2. uploads 指纹 --------------------- */
function walk(dir, acc = { count: 0, bytes: 0, mtime: 0 }) {
  if (!fs.existsSync(dir)) return acc;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    let st;
    try { st = fs.statSync(p); } catch (e) { continue; }
    if (st.isDirectory()) walk(p, acc);
    else { acc.count++; acc.bytes += st.size; acc.mtime = Math.max(acc.mtime, st.mtimeMs); }
  }
  return acc;
}

/* --------------------- 3. 打包（纯 Node，免拷贝） --------------------- */
/** 收集要打包的条目：staging 里的文件 + （full 模式）uploads 下全部文件 */
function collectEntries(stagingDir, includeUploads) {
  const list = [];
  for (const f of fs.readdirSync(stagingDir)) {
    const p = path.join(stagingDir, f);
    if (fs.statSync(p).isFile()) list.push({ name: f, src: p });
  }
  if (includeUploads && fs.existsSync(UPLOADS_DIR)) {
    const base = path.basename(UPLOADS_DIR);            // "uploads"
    (function walkInto(dir, rel) {
      for (const n of fs.readdirSync(dir)) {
        const p = path.join(dir, n);
        if (fs.statSync(p).isDirectory()) walkInto(p, rel + '/' + n);
        else list.push({ name: base + rel + '/' + n, src: p });
      }
    })(UPLOADS_DIR, '');
  }
  return list;
}

/* --------------------- 主流程 --------------------- */
(function main() {
  const t0 = Date.now();
  log('');
  log('═══ 班级网站备份 ═══');
  log('  时间    : ' + new Date().toLocaleString('zh-CN'));
  log('  数据库  : ' + DB_SRC);
  log('  上传目录: ' + UPLOADS_DIR);
  log('  输出目录: ' + OUT_DIR);
  log('  保留份数: ' + KEEP);

  if (!fs.existsSync(DB_SRC)) { console.error('\n✗ 找不到数据库文件，已中止。'); process.exit(1); }

  const fp = walk(UPLOADS_DIR);
  const fingerprint = `${fp.count}-${fp.bytes}-${Math.round(fp.mtime)}`;
  const metaPath = path.join(OUT_DIR, '_last_full.json');
  let prev = null;
  try { prev = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {}

  const uploadsChanged = !prev || prev.fingerprint !== fingerprint;
  const mode = (NO_UPLOADS || (!FORCE_FULL && !uploadsChanged)) ? 'db' : 'full';

  log('  uploads : ' + fp.count + ' 个文件 / ' + human(fp.bytes) +
      (prev ? (uploadsChanged ? '（自上次备份后有变化）' : '（与上次备份一致）') : '（无历史记录）'));
  log('  模式    : ' + (mode === 'full' ? '完整备份（数据库 + uploads）' : '仅数据库（uploads 未变化）'));
  if (mode === 'db' && prev) log('            uploads 完整副本见：' + prev.archive);

  if (DRY) { log('\n（--dry-run：未写入任何文件）'); return; }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'cls-bak-'));
  const name = `backup-${mode}-${stamp()}.zip`;
  const outZip = path.join(OUT_DIR, name);

  try {
    /* 1) 数据库 */
    log('\n[1/4] 导出数据库一致性快照…');
    const snap = snapshotDb(path.join(staging, 'class.db'));
    log('      ✓ ' + snap.mode + ' → ' + human(fs.statSync(path.join(staging, 'class.db')).size));

    /* 2) 说明文件（uploads 已就地打包，无需复制） */
    log('[2/4] 生成说明文件…' + (mode === 'full' ? '（uploads 直接从源目录打包，不产生临时拷贝）' : ''));
    if (mode === 'db') {
      fs.writeFileSync(path.join(staging, 'UPLOADS_FROM.txt'),
        `本备份包【未包含】uploads 目录（打包时 uploads 与上次完整备份完全一致）。\r\n` +
        `完整 uploads 副本位于：${prev ? prev.archive : '（无）'}\r\n` +
        `如需强制完整备份，请运行：backup.bat --full\r\n`, 'utf8');
    }
    fs.writeFileSync(path.join(staging, '_BACKUP_INFO.txt'),
      `班级网站备份\r\n` +
      `打包时间   : ${new Date().toLocaleString('zh-CN')}\r\n` +
      `备份模式   : ${mode === 'full' ? '完整（数据库 + uploads）' : '仅数据库'}\r\n` +
      `数据库导出 : ${snap.mode}\r\n` +
      `uploads    : ${mode === 'full' ? fp.count + ' 个文件 / ' + human(fp.bytes) : '未包含（见 UPLOADS_FROM.txt）'}\r\n` +
      `源数据库   : ${DB_SRC}\r\n` +
      `源上传目录 : ${UPLOADS_DIR}\r\n\r\n` +
      `【恢复方法】\r\n` +
      `1. 解压本包；\r\n` +
      `2. 停掉服务，把 class.db 覆盖到 班级网站\\server\\data\\class.db；\r\n` +
      `3. 若本包含 uploads\\，覆盖到 班级网站\\public\\uploads\\；\r\n` +
      `   若不含，从 UPLOADS_FROM.txt 指明的那个完整包里取 uploads\\；\r\n` +
      `4. 启动服务（start.bat）即可。\r\n`, 'utf8');
    log('      ✓ _BACKUP_INFO.txt' + (mode === 'db' ? ' + UPLOADS_FROM.txt' : ''));

    /* 3) 打包 */
    log('[3/4] 打包 ' + name + ' …');
    const entries = collectEntries(staging, mode === 'full');
    let z;
    try { z = zip(outZip, entries); }
    catch (e) { throw new Error('打包失败：' + e.message); }

    /* 4) 备份后校验 */
    log('[4/4] 备份后校验…');
    const st = fs.statSync(outZip);
    const names = listZip(outZip);
    const hasDb = names ? names.some(n => /(^|\/)class\.db$/.test(n)) : true;
    const hasUploads = names ? names.some(n => n.startsWith('uploads/')) : (mode === 'full');
    const checks = [
      ['文件存在', fs.existsSync(outZip)],
      ['大小 > 0', st.size > 0],
      ['中央目录可读（' + (names ? names.length : '?') + ' 个条目）', !!names && names.length === z.entries],
      ['包含 class.db', hasDb],
      [mode === 'full' ? '包含 uploads/' : '不含 uploads/（符合预期）', mode === 'full' ? hasUploads : !hasUploads]
    ];
    let allOk = true;
    for (const [k, v] of checks) { log(`      ${v ? '✓' : '✗'} ${k}`); if (!v) allOk = false; }
    log('      包大小 ' + human(st.size) + '，原始 ' + human(z.raw) +
        '，压缩 ' + z.deflated + ' / 直接存储 ' + z.stored +
        '，用时 ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

    if (!allOk) {
      fs.renameSync(outZip, outZip.replace(/\.zip$/, '.FAILED.zip'));
      throw new Error('校验未通过，已把该包改名为 .FAILED.zip 便于排查');
    }

    if (mode === 'full') {
      fs.writeFileSync(metaPath,
        JSON.stringify({ fingerprint, archive: name, at: new Date().toISOString() }, null, 2), 'utf8');
    }

    /* 保留策略 */
    const all = fs.readdirSync(OUT_DIR).filter(f => /^backup-.*\.zip$/.test(f)).sort().reverse();
    const drop = all.slice(KEEP);
    if (drop.length) {
      log('\n[清理] 保留最近 ' + KEEP + ' 份，删除 ' + drop.length + ' 份旧备份：');
      for (const f of drop) {
        try { fs.unlinkSync(path.join(OUT_DIR, f)); log('      − ' + f); }
        catch (e) { log('      ✗ 删除失败 ' + f + '：' + e.message); }
      }
      try {
        const m = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        if (drop.includes(m.archive)) { fs.unlinkSync(metaPath); log('      ! 完整副本已被清理，下次备份将自动转为完整备份'); }
      } catch (e) {}
    } else {
      log('\n[清理] 当前共 ' + all.length + ' 份备份，未超过 ' + KEEP + ' 份上限');
    }

    fs.appendFileSync(path.join(OUT_DIR, '_backup_log.txt'),
      `${new Date().toLocaleString('zh-CN')}\t${name}\t${mode}\t${human(st.size)}\t校验通过\r\n`, 'utf8');

    log('\n✅ 备份完成：' + outZip);
  } catch (err) {
    console.error('\n✗ 备份失败：' + err.message);
    try {
      fs.appendFileSync(path.join(OUT_DIR, '_backup_log.txt'),
        `${new Date().toLocaleString('zh-CN')}\t${name}\t${mode}\t-\t失败：${err.message}\r\n`, 'utf8');
    } catch (e) {}
    process.exitCode = 1;
  } finally {
    try { fs.rmSync(staging, { recursive: true, force: true }); } catch (e) {}
  }
})();
