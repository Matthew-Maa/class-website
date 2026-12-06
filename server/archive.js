/**
 * 开发区「上传压缩包 → 一键展开」的解析层
 * ============================================================================
 * 支持：zip / tar / tar.gz / tgz / gz / 7z / rar / tar.bz2 / tar.xz
 *
 * 安全设计（班级网站对全班开放上传，这几条不能省）：
 *   1. 全程只把文件内容读进内存 / 隔离的临时目录，绝不解压到 public/ 下，
 *      更不会让任何上传文件变成可被服务器执行的脚本。
 *   2. 每个条目路径都过 safeEntryPath()：拒绝 ..、绝对路径、Windows 盘符、
 *      控制字符、超长路径（Zip Slip）。
 *   3. 限制包大小 / 条目数 / 解压后总量 / 单文件大小 / 压缩比，
 *      防止「几十 KB 的包解开几个 GB」的压缩包炸弹。
 *   4. 7z / rar 依赖外部 7-Zip；解压前先用 `7z l -slt` 把条目名全查一遍，
 *      发现一条不安全路径就整个拒绝，不给它写出临时目录的机会。
 *
 * zip / tar 系列走纯 JS（不依赖外部程序）；7z / rar 走 7z.exe（没装就明确报
 * 「请换 zip 或 tgz」，不静默失败）。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawnSync } = require('child_process');
const UPLOAD_ROOT = require('./upload_root');

/** 解压用的临时目录放在项目自己的上传根下（D 盘），用完立刻删，不往系统盘丢东西 */
function tmpRoot() {
  const d = path.join(UPLOAD_ROOT, '_tmp', 'repo_unpack');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

/**
 * 兜底常量（设置表还不可用时用）。真正生效的每次由 limits.archiveLimits()
 * 从站点设置现读，readArchive() 开头会把它放到模块级的 LIMITS 上。
 * readArchive 全程同步、没有 await，所以同一次解析里不会被别的请求改掉。
 */
const DEFAULT_LIMITS = {
  mb: 200,
  maxArchiveBytes: 200 * 1024 * 1024,   // 上传的原始包上限
  maxEntries: 1200,                      // 最多展开多少个文件
  maxTotalBytes: 200 * 1024 * 1024,     // 解压后总量
  maxFileBytes: 100 * 1024 * 1024,      // 单个文件
  maxRatio: 300,                         // 解压后 / 压缩前 的最大倍数
  maxPathLen: 200
};
let LIMITS = DEFAULT_LIMITS;

function currentLimits() {
  try { return require('./limits').archiveLimits(); }
  catch (e) { return DEFAULT_LIMITS; }
}

const FORMAT_LABEL = {
  zip: 'ZIP', tar: 'TAR', tgz: 'TGZ (tar.gz)', gz: 'GZIP',
  '7z': '7-Zip', rar: 'RAR', tbz: 'TAR.BZ2', txz: 'TAR.XZ'
};

const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.rst', '.c', '.h', '.cpp', '.cc', '.cxx', '.hpp', '.hh',
  '.py', '.pyw', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.jsonc',
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.xml', '.yaml', '.yml', '.toml',
  '.ini', '.cfg', '.conf', '.sh', '.bash', '.bat', '.cmd', '.ps1', '.sql', '.r', '.rb',
  '.go', '.rs', '.java', '.kt', '.swift', '.php', '.pl', '.lua', '.m', '.mm', '.cs',
  '.tex', '.bib', '.csv', '.tsv', '.log', '.gitignore', '.editorconfig', '.env', '.svg',
  '.vue', '.svelte', '.gradle', '.mk', '.cmake', '.ipynb'
]);
const BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.heic',
  '.pdf', '.zip', '.7z', '.rar', '.gz', '.tgz', '.tar', '.xz', '.bz2',
  '.exe', '.dll', '.so', '.dylib', '.o', '.a', '.class', '.jar', '.pyc', '.wasm',
  '.mp3', '.mp4', '.wav', '.mov', '.avi', '.mkv', '.ttf', '.woff', '.woff2', '.otf',
  '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.db', '.sqlite'
]);

function archiveKind(filename) {
  const n = String(filename || '').toLowerCase();
  if (/\.7z$/.test(n)) return '7z';
  if (/\.rar$/.test(n)) return 'rar';
  if (/\.zip$/.test(n)) return 'zip';
  if (/\.(tgz|tar\.gz|taz)$/.test(n)) return 'tgz';
  if (/\.(tbz2?|tar\.bz2)$/.test(n)) return 'tbz';
  if (/\.(txz|tar\.xz)$/.test(n)) return 'txz';
  if (/\.tar$/.test(n)) return 'tar';
  if (/\.gz$/.test(n)) return 'gz';
  return null;
}

/** 压缩包里的路径 → 安全的仓库内相对路径；不安全返回 null */
function safeEntryPath(raw) {
  let p = String(raw || '').replace(/\\/g, '/');
  p = p.replace(/[\x00-\x1f\x7f]/g, '');
  p = p.replace(/^[a-zA-Z]:/, '');           // 去掉盘符
  while (p.startsWith('/')) p = p.slice(1);
  const segs = p.split('/').filter(s => s && s !== '.');
  if (!segs.length) return null;
  if (segs.some(s => s === '..' || /[:\x00-\x1f]/.test(s))) return null;
  const out = segs.join('/');
  if (out.length > LIMITS.maxPathLen) return null;
  return out;
}

/** 能不能当代码文本直接展示 */
function isTextFile(name, buf) {
  if (!buf.length) return true;
  if (buf.includes(0)) return false;
  const ext = path.extname(name).toLowerCase();
  if (BINARY_EXT.has(ext)) return false;
  if (TEXT_EXT.has(ext)) return true;
  const s = buf.toString('utf8');
  const bad = (s.match(/\uFFFD/g) || []).length;
  return bad / Math.max(1, s.length) < 0.01;
}

/** 按扩展名猜一个 MIME，用来决定二进制文件能不能在页面里直接预览 */
function mimeOf(name) {
  const e = path.extname(name).toLowerCase();
  const map = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
    '.webp': 'image/webp', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
    '.pdf': 'application/pdf', '.txt': 'text/plain', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4'
  };
  return map[e] || 'application/octet-stream';
}

/* ------------------------------ ZIP ------------------------------ */
function parseZip(file) {
  let AdmZip;
  try { AdmZip = require('adm-zip'); }
  catch (e) { throw new Error('服务器缺少 ZIP 解析组件，请联系班委'); }
  const z = new AdmZip(file);
  const out = [];
  for (const e of z.getEntries()) {
    if (e.isDirectory) continue;
    try { out.push({ path: e.entryName, data: e.getData() }); }
    catch (err) { /* 加密 / 损坏的条目跳过，不让一个坏文件毁掉整个包 */ }
  }
  return out;
}

/* ------------------------------ TAR ------------------------------ */
function cstr(buf) {
  const i = buf.indexOf(0);
  return buf.subarray(0, i < 0 ? buf.length : i).toString('utf8').trim();
}
function octal(buf) {
  const s = cstr(buf).trim();
  if (!s) return 0;
  const n = parseInt(s, 8);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
/** PAX 扩展头里的 path= 记录（长文件名 / 中文名常见） */
function paxPath(buf) {
  const s = buf.toString('utf8');
  let p = 0;
  while (p < s.length) {
    const sp = s.indexOf(' ', p);
    if (sp < 0) break;
    const len = parseInt(s.slice(p, sp), 10);
    if (!Number.isFinite(len) || len <= 0 || p + len > s.length) break;
    const rec = s.slice(sp + 1, p + len).replace(/\n$/, '');
    const eq = rec.indexOf('=');
    if (eq > 0 && rec.slice(0, eq) === 'path') return rec.slice(eq + 1);
    p += len;
  }
  return null;
}
function parseTar(buf) {
  const out = [];
  let off = 0, longName = null, pax = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    off += 512;
    if (h.every(b => b === 0)) break;                 // 两个全零块 = 结束
    const name = cstr(h.subarray(0, 100));
    const prefix = cstr(h.subarray(345, 500));
    const size = octal(h.subarray(124, 136));
    const type = String.fromCharCode(h[156] || 0);
    if (size > LIMITS.maxTotalBytes || off + size > buf.length) break;
    const data = Buffer.from(buf.subarray(off, off + size));
    off += Math.ceil(size / 512) * 512;

    if (type === 'L') { longName = cstr(data); continue; }        // GNU long name
    if (type === 'x' || type === 'g') { pax = paxPath(data) || pax; continue; } // PAX
    if (type === '5' || type === '2' || type === '1') continue;   // 目录 / 链接一律跳过
    const full = pax || longName || (prefix ? prefix + '/' + name : name);
    pax = null; longName = null;
    out.push({ path: full, data });
  }
  return out;
}

/* ------------------------------ 7z / rar ------------------------------ */
function sevenZipBin() {
  const list = [
    process.env.SEVENZIP,
    'C:/Program Files/7-Zip/7z.exe',
    'C:/Program Files (x86)/7-Zip/7z.exe',
    '/usr/bin/7z', '/usr/bin/7za', '/usr/local/bin/7z'
  ];
  for (const p of list) if (p && fs.existsSync(p)) return p;
  return null;
}
function noSevenZip() {
  throw new Error('这台服务器没装 7-Zip，暂时解不了 7z / rar / tar.bz2。请把代码重新打包成 .zip 或 .tgz 再传，效果一样。');
}
/** 解压前先列条目名，有一条不安全就整个拒绝 */
function list7z(bin, file) {
  const r = spawnSync(bin, ['l', '-slt', '-sccUTF-8', '-y', file],
    { encoding: 'utf8', timeout: 20000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  if (r.error || r.status !== 0) {
    const why = r.error ? r.error.message
      : (String(r.stderr || '').trim() || ('7-Zip 退出码 ' + r.status));
    throw new Error('读不了这个压缩包，可能已损坏或格式不支持（' + why.slice(0, 120) + '）');
  }
  const lines = String(r.stdout || '').split(/\r?\n/);
  // -slt 输出的第一个块是「压缩包自己」，Path 是本机绝对路径（<某个 7z 文件>）。
  // 它是文件位置不是包内路径，不能拿去做穿越检查，否则每个正常 7z 都会被误杀。
  let start = lines.findIndex(l => /^-{5,}\s*$/.test(l.trim()));
  if (start >= 0) start += 1;
  else {
    const first = lines.findIndex(l => /^Path\s*=/.test(l));
    start = first >= 0 ? first + 1 : 0;
  }
  const names = [];
  for (let i = start; i < lines.length; i++) {
    const m = lines[i].match(/^Path\s*=\s*(.+)$/);
    if (m) names.push(m[1].trim());
  }
  for (const n of names) {
    const raw = String(n).replace(/\\/g, '/');
    if (/(^|\/)\.\.(\/|$)/.test(raw) || /^[a-zA-Z]:/.test(raw) || raw.startsWith('/') || /[\x00-\x1f]/.test(raw))
      throw new Error('压缩包里有不安全的路径（' + raw.slice(0, 60) + '），为了防止写到别的目录，已拒绝导入');
  }
  return names;
}
function walk(dir, base, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(full); } catch (e) { continue; }
    if (st.isSymbolicLink()) continue;          // 绝不跟随符号链接
    if (st.isDirectory()) { walk(full, base, out); continue; }
    if (!st.isFile()) continue;
    const rel = path.relative(base, full).split(path.sep).join('/');
    out.push({ path: rel, data: fs.readFileSync(full) });
  }
}
function parseExternal(bin, file) {
  list7z(bin, file);
  const tmp = fs.mkdtempSync(path.join(tmpRoot(), 'wb-repo-'));
  try {
    const r = spawnSync(bin, ['x', '-y', '-bso0', '-bsp0', '-o' + tmp, file],
      { timeout: 40000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
    if (r.error || r.status !== 0) throw new Error('解压失败，压缩包可能已损坏或有密码');
    const out = [];
    walk(tmp, tmp, out);
    return out;
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 临时目录清理失败不致命 */ }
  }
}

/* ------------------------------ 主入口 ------------------------------ */
function readArchive(file, originalName, limits) {
  LIMITS = limits || currentLimits();   // 站长在后台改了上限，下一次上传立刻生效
  const st = fs.statSync(file);
  if (st.size === 0) throw new Error('压缩包是空的');
  if (st.size > LIMITS.maxArchiveBytes)
    throw new Error('压缩包超过 ' + LIMITS.mb + 'MB 上限，请精简后再传（站长可在后台调大）');

  const kind = archiveKind(originalName) || archiveKind(file);
  if (!kind) throw new Error('只支持 zip / tgz / tar / 7z / rar 压缩包');

  let raw;
  if (kind === 'zip') raw = parseZip(file);
  else if (kind === 'tar') raw = parseTar(fs.readFileSync(file));
  else if (kind === 'tgz') raw = parseTar(zlib.gunzipSync(fs.readFileSync(file)));
  else if (kind === 'gz') {
    const base = String(originalName || 'file').replace(/\.gz$/i, '') || 'file';
    raw = [{ path: base, data: zlib.gunzipSync(fs.readFileSync(file)) }];
  } else {
    const bin = sevenZipBin();
    if (!bin) noSevenZip();
    raw = parseExternal(bin, file);
  }

  // 汇总 + 去重 + 限额
  const byPath = new Map();
  let skipped = 0, total = 0;
  for (const e of raw) {
    const p = safeEntryPath(e.path);
    if (!p || !e.data || e.data.length > LIMITS.maxFileBytes) { skipped++; continue; }
    if (byPath.has(p)) { skipped++; continue; }
    byPath.set(p, e.data);
    total += e.data.length;
    if (byPath.size > LIMITS.maxEntries || total > LIMITS.maxTotalBytes)
      throw new Error('压缩包展开后文件太多 / 太大（上限 ' + LIMITS.maxEntries + ' 个文件、' +
        Math.round(LIMITS.maxTotalBytes / (1024 * 1024)) + 'MB），请精简后再传');
  }
  if (!byPath.size) throw new Error('压缩包里没有可导入的文件（可能全是空目录或路径不合法）');
  if (total / st.size > LIMITS.maxRatio)
    throw new Error('压缩包异常：解压后体积是原包的 ' + Math.round(total / st.size) + ' 倍，已拒绝导入');

  const entries = [...byPath].map(([p, data]) => ({
    path: p, data, size: data.length,
    is_text: isTextFile(p, data),
    mime: mimeOf(p)
  })).sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: kind, format_label: FORMAT_LABEL[kind] || kind.toUpperCase(),
    entries, skipped, total_bytes: total, archive_bytes: st.size
  };
}

module.exports = {
  readArchive, archiveKind, safeEntryPath, isTextFile, mimeOf,
  sevenZipBin, FORMAT_LABEL, currentLimits,
  get LIMITS() { return LIMITS; }   // 每次都拿到当前生效的限制，不是创建时的快照
};
