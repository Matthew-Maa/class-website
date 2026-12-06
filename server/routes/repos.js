const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const { db } = require('../db');
const auth = require('../auth');
const { cleanText } = require('../sanitize');
const archive = require('../archive');
const siteLimits = require('../limits');
const LANG = require('../languages');
const UPLOAD_ROOT = require('../upload_root');

let AdmZip = null;
try { AdmZip = require('adm-zip'); } catch (e) { /* 未安装则降级 */ }

/** 生成兼容中文文件名的 Content-Disposition（RFC 5987） */
function attachment(filename) {
  const fallback = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

/** repo_files.content 里存的是文本或 base64，取回真正的字节 */
function fileBuffer(f) {
  return f.is_binary ? Buffer.from(f.content || '', 'base64') : Buffer.from(f.content || '', 'utf8');
}
/** 原始上传名只留文件名，别让路径分隔符混进 Content-Disposition */
function cleanUploadName(s) {
  return String(s || 'archive.zip').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').slice(0, 150) || 'archive.zip';
}

/**
 * 只收「GitHub 仓库页」链接，别的域名一律挡掉。
 * 这个值会直接进 <a href>，所以不能用 startsWith('https://github.com') 这类判断：
 * https://github.com.evil.com/x 也能过。用 URL 解析后精确比 hostname。
 * 返回 '' = 没填；null = 填了但不合法；否则返回规范化后的 https://github.com/owner/repo[…]
 */
function safeGithubUrl(s) {
  const raw = String(s || '').trim();
  if (!raw) return '';
  if (/[\s\x00-\x1f]/.test(raw)) return null;
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') return null;
  if (u.username || u.password || u.port) return null;
  const seg = u.pathname.split('/').filter(Boolean);
  if (seg.length < 2) return null;                  // 至少要有 用户名/仓库名 两段
  // 只认 GitHub 允许的字符：用户名是字母数字和连字符，仓库名多允许 . _ 。
  // 不这么卡的话 https://github.com/a/b@evil.com 会被当成一个合法仓库名存下来，
  // 前端点出去就到了别的站（@ 后面才是真正的域名）。
  const owner = seg[0];
  const repo = seg[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})?$/.test(owner)) return null;
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || /^\./.test(repo) || repo === '..') return null;
  return 'https://github.com/' + owner + '/' + repo;
}
function archiveDiskPath(url) {
  if (!/^\/uploads\/repo_archives\/[A-Za-z0-9._-]+$/.test(String(url || ''))) return null;
  const p = path.join(UPLOAD_ROOT, 'repo_archives', path.basename(url));
  return fs.existsSync(p) ? p : null;
}
function releaseArchive(url) {
  if (!/^\/uploads\/repo_archives\/[A-Za-z0-9._-]+$/.test(String(url || ''))) return 0;
  const p = path.join(UPLOAD_ROOT, 'repo_archives', path.basename(url));
  try { fs.unlinkSync(p); return 1; } catch (e) { return 0; }
}

/**
 * 压缩包先收进内存，再由我们自己同步写到项目内的临时目录。
 * 用 multer 的磁盘存储时，Windows 上文件流刚 finish、句柄还没关，7-Zip 立刻去读
 * 会报「opening」打不开；同步写文件写完就关，没有这个时间窗口。
 *
 * 大小上限每次请求现读站点设置（站长在后台改完立刻生效），所以不能在模块加载时
 * 就创建一个固定的 multer 实例 —— 那样改了设置要重启网站才管用。
 */
function makeArchiveUpload(limitBytes) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: limitBytes, files: 1 },
    fileFilter(req, file, cb) {
      if (!archive.archiveKind(file.originalname))
        return cb(new Error('只支持 zip / tgz / tar / 7z / rar 压缩包，请把代码重新打包'));
      cb(null, true);
    }
  }).single('file');
}

/* -------------------- 自动语言识别 -------------------- */
/**
 * 把某个仓库当前所有文件的语言重算一遍，写关联表 + 更新主语言。
 * manual 传 undefined 表示「沿用作者手动填的标签」；传 '' 表示「清空手动标签」。
 *
 * 以前这里在没传 manual 时会退回用 repos.language（主语言）当手动标签，
 * 结果删掉 .java 文件之后，旧主语言 Java 又被当成手动标签加回来，永远去不掉。
 * 主语言是自动算出来的结果，不能反过来当输入；手动标签单独存在 manual_languages 里。
 */
function computeLangs(repoId, manual) {
  const row = db.prepare('SELECT manual_languages FROM repos WHERE id = ?').get(repoId) || {};
  const paths = db.prepare('SELECT path FROM repo_files WHERE repo_id = ?').all(repoId).map(x => x.path);
  const extra = manual === undefined ? (row.manual_languages || '') : manual;
  return LANG.detectLanguages(paths, extra);
}
/** 只写关联表（调用方已经在事务里时用这个） */
function setRepoLanguages(repoId, langs) {
  const ins = db.prepare('INSERT OR IGNORE INTO repo_languages (repo_id, language) VALUES (?,?)');
  for (const l of langs) ins.run(repoId, l);
}
/** 事务版：文件被增删改后调用（不传 manual = 沿用已保存的手动标签） */
function refreshRepoLanguages(repoId, manual) {
  const langs = computeLangs(repoId, manual);
  db.transaction(() => {
    db.prepare('DELETE FROM repo_languages WHERE repo_id = ?').run(repoId);
    setRepoLanguages(repoId, langs);
    db.prepare('UPDATE repos SET language = ? WHERE id = ?').run(langs[0] || '', repoId);
  })();
  return langs;
}

function tempArchiveFile(req) {
  const dir = path.join(UPLOAD_ROOT, '_tmp', 'repo_upload');
  fs.mkdirSync(dir, { recursive: true });
  // 7-Zip 有时要靠扩展名认格式，临时文件保留原包的后缀
  const m = String(req.file.originalname || '').toLowerCase()
    .match(/(\.tar\.gz|\.tgz|\.tar\.bz2|\.tar\.xz|\.7z|\.rar|\.zip|\.tar|\.gz|\.tbz2?|\.txz|\.taz)$/);
  const p = path.join(dir, 'up-' + Date.now() + '-' + crypto.randomBytes(6).toString('hex') + (m ? m[0] : ''));
  fs.writeFileSync(p, req.file.buffer);
  return p;
}

/** 把解析好的条目写进某个仓库（新建或整包替换都用它） */
function writeEntries(repoId, entries) {
  const ins = db.prepare(
    'INSERT INTO repo_files (repo_id, path, content, size, is_binary, mime) VALUES (?,?,?,?,?,?)'
  );
  for (const e of entries) {
    const content = e.is_text ? e.data.toString('utf8') : e.data.toString('base64');
    ins.run(repoId, e.path, content, e.size, e.is_text ? 0 : 1, e.mime);
  }
}
function saveOriginalArchive(tmpFile, originalName) {
  const dir = path.join(UPLOAD_ROOT, 'repo_archives');
  fs.mkdirSync(dir, { recursive: true });
  const ext = (String(originalName).toLowerCase().match(/(\.tar\.gz|\.tgz|\.tar\.bz2|\.tar\.xz|\.7z|\.rar|\.zip|\.tar|\.gz|\.tbz2|\.txz)$/) || ['.bin'])[0];
  const name = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext;
  fs.copyFileSync(tmpFile, path.join(dir, name));
  return '/uploads/repo_archives/' + name;
}

function repoDetail(id, userId) {
  const r = db.prepare(`SELECT r.*, u.name AS author_name, u.avatar AS author_avatar
    FROM repos r LEFT JOIN users u ON u.id = r.author_id WHERE r.id = ?`).get(id);
  if (!r) return null;
  r.files = db.prepare('SELECT id, path, size, is_binary, mime, created_at FROM repo_files WHERE repo_id = ? ORDER BY path').all(id);
  r.languages = db.prepare('SELECT language FROM repo_languages WHERE repo_id = ? ORDER BY language').all(id).map(x => x.language);
  r.starred = !!db.prepare('SELECT 1 FROM repo_stars WHERE repo_id=? AND user_id=?').get(id, userId);
  return r;
}

// 列表
router.get('/', auth.requireLogin, (req, res) => {
  const { q, language } = req.query;
  const params = [];
  let where = [];
  /*
    2026-11-20：加「隐藏」状态（status='hidden'）。
    站长决定暂时不公开班级网站源码 —— 他想先组织专人优化，不想让大家一锅粥地看。
    用隐藏而不是删除：数据、文件、评论全留着，将来一句话就能放出来。
    管理员仍能看到（后台要管理），普通同学看不到。
  */
  if (!auth.isAdmin(req.user)) where.push("r.status != 'hidden'");
  if (q) { where.push('(r.name LIKE ? OR r.description LIKE ?)'); params.push('%' + q + '%', '%' + q + '%'); }
  // 一个仓库现在可以有多个语言标签，筛选要能命中其中任意一个
  if (language) {
    where.push('EXISTS (SELECT 1 FROM repo_languages rl WHERE rl.repo_id = r.id AND rl.language = ?)');
    params.push(language);
  }
  const rows = db.prepare(`
    SELECT r.*, u.name AS author_name,
      (SELECT COUNT(*) FROM repo_files f WHERE f.repo_id = r.id) AS file_count,
      (SELECT COUNT(*) FROM repo_comments c WHERE c.repo_id = r.id AND c.status='normal') AS comment_count,
      (SELECT COUNT(*) FROM repo_stars s WHERE s.repo_id = r.id) AS star_count,
      (SELECT group_concat(rl.language, '|') FROM repo_languages rl WHERE rl.repo_id = r.id) AS lang_list
    FROM repos r LEFT JOIN users u ON u.id = r.author_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY r.updated_at DESC, r.id DESC LIMIT 200`).all(...params);
  const items = rows.map(r => {
    const { lang_list, ...rest } = r;   // 别把内部拼接串漏给前端
    return { ...rest, languages: lang_list ? lang_list.split('|') : (r.language ? [r.language] : []) };
  });
  const langs = db.prepare('SELECT DISTINCT language FROM repo_languages ORDER BY language').all().map(x => x.language);
  res.json({ items, languages: langs, archive_formats: ['zip', 'tgz', 'tar', '7z', 'rar'],
             archive_max_mb: siteLimits.publicLimits().archive_max_mb });
});

/* ------------------------------------------------------------------ */
/* 上传压缩包 → 一键展开（必须在所有 /:id 路由之前注册）                */
/* ------------------------------------------------------------------ */
function handleArchiveUpload(req, res, next) {
  const L = siteLimits.archiveLimits();
  req.archiveLimits = L;               // 解压层用同一份限制，别出现「收下了又嫌大」
  makeArchiveUpload(L.maxArchiveBytes)(req, res, err => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? `压缩包超过 ${L.mb}MB 上限，请精简后再传（站长可在后台调大）`
        : err.message;
      return res.status(400).json({ error: msg, limit_mb: L.mb });
    }
    next();
  });
}

/** 新建仓库：直接传一个代码压缩包 */
router.post('/from-archive', auth.requireLogin, handleArchiveUpload, (req, res) => {
  if (!req.file) return res.status(400).json({ error: '没有收到压缩包' });
  const tmp = tempArchiveFile(req);
  let parsed, diskUrl = '';
  try {
    parsed = archive.readArchive(tmp, req.file.originalname, req.archiveLimits);
    const f = req.body || {};
    const base = cleanUploadName(req.file.originalname).replace(/(\.tar\.gz|\.tgz|\.tar\.bz2|\.tar\.xz|\.7z|\.rar|\.zip|\.tar|\.gz|\.tbz2|\.txz)$/i, '');
    const name = String(f.name || '').trim().slice(0, 120) || base || '我的代码';
    diskUrl = saveOriginalArchive(tmp, req.file.originalname);
    // 包里有 .py / .js / .java 就自动认出来，不需要上传的人自己填「主要语言」
    const langs = LANG.detectLanguages(parsed.entries.map(e => e.path), String(f.language || ''));

    const tx = db.transaction(() => {
      const info = db.prepare(
        `INSERT INTO repos (name, description, language, manual_languages, author_id,
          archive_url, archive_name, archive_size, archive_format, archive_file_count)
         VALUES (?,?,?,?,?,?,?,?,?,?)`
      ).run(name, String(f.description || '').slice(0, 2000), langs[0] || '',
        String(f.language || '').trim().slice(0, 120),
        req.user.id, diskUrl, cleanUploadName(req.file.originalname), parsed.archive_bytes,
        parsed.format_label, parsed.entries.length);
      const rid = Number(info.lastInsertRowid);
      writeEntries(rid, parsed.entries);
      setRepoLanguages(rid, langs);
      return rid;
    });
    const id = tx();
    res.json({
      ok: true, id, file_count: parsed.entries.length, skipped: parsed.skipped,
      format: parsed.format_label, total_bytes: parsed.total_bytes, languages: langs
    });
  } catch (e) {
    if (diskUrl) releaseArchive(diskUrl);
    res.status(400).json({ error: e.message || '压缩包解析失败' });
  } finally {
    try { fs.unlinkSync(tmp); } catch (err) { /* 临时文件已移走或已删 */ }
  }
});

/** 已有仓库：换一个压缩包，把里面的文件整体更新 */
router.post('/:id/from-archive', auth.requireLogin, handleArchiveUpload, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user)) {
    return res.status(403).json({ error: '无权修改这个仓库' });
  }
  if (!req.file) return res.status(400).json({ error: '没有收到压缩包' });
  const tmp = tempArchiveFile(req);
  let parsed, diskUrl = '';
  try {
    parsed = archive.readArchive(tmp, req.file.originalname, req.archiveLimits);
    diskUrl = saveOriginalArchive(tmp, req.file.originalname);
    const langs = LANG.detectLanguages(parsed.entries.map(e => e.path), r.manual_languages || '');
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM repo_files WHERE repo_id = ?').run(r.id);
      writeEntries(r.id, parsed.entries);
      db.prepare(`UPDATE repos SET archive_url=?, archive_name=?, archive_size=?, archive_format=?,
        archive_file_count=?, language=?, updated_at=datetime('now','localtime') WHERE id=?`)
        .run(diskUrl, cleanUploadName(req.file.originalname), parsed.archive_bytes,
          parsed.format_label, parsed.entries.length, langs[0] || '', r.id);
      db.prepare('DELETE FROM repo_languages WHERE repo_id = ?').run(r.id);
      setRepoLanguages(r.id, langs);
    });
    tx();
    if (r.archive_url) releaseArchive(r.archive_url);
    res.json({ ok: true, file_count: parsed.entries.length, skipped: parsed.skipped,
               format: parsed.format_label, languages: langs });
  } catch (e) {
    if (diskUrl) releaseArchive(diskUrl);
    res.status(400).json({ error: e.message || '压缩包解析失败' });
  } finally {
    try { fs.unlinkSync(tmp); } catch (err) { /* ignore */ }
  }
});

/** 下载原始压缩包（保留上传时的文件名） */
/*
  隐藏仓库的统一守卫（2026-11-20）
  ------------------------------------------------------------------
  把仓库设成 status='hidden' 之后，光改列表和详情是不够的 ——
  知道 id 的人还能直接请求压缩包、单个文件、raw 内容。
  所以四个下载类接口统一先过这一关：普通同学一律当"不存在"，
  管理员照常（后台还要管理）。

  返回 true 表示已拦下（响应已发出），调用方直接 return。
*/
function blockedByHidden(req, res, repoId) {
  if (auth.isAdmin(req.user)) return false;
  const r = db.prepare('SELECT status FROM repos WHERE id = ?').get(repoId);
  if (r && r.status === 'hidden') {
    res.status(404).json({ error: '仓库不存在' });
    return true;
  }
  return false;
}

router.get('/:id/archive', auth.requireLogin, (req, res) => {
  /* 2026-11-20：隐藏仓库不给普通同学下载任何内容 */
  if (blockedByHidden(req, res, req.params.id)) return;
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r || !r.archive_url) return res.status(404).send('这个仓库没有原始压缩包');
  const p = archiveDiskPath(r.archive_url);
  if (!p) return res.status(404).send('原始压缩包已被清理');
  db.prepare('UPDATE repos SET downloads = downloads + 1 WHERE id = ?').run(r.id);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', attachment(r.archive_name || 'archive.zip'));
  res.sendFile(p);
});

/** 二进制文件的原始字节（页面里 <img> / 下载都走这里） */
router.get('/:id/file/:fid/raw', auth.requireLogin, (req, res) => {
  /* 2026-11-20：隐藏仓库不给普通同学下载任何内容 */
  if (blockedByHidden(req, res, req.params.id)) return;
  const f = db.prepare('SELECT * FROM repo_files WHERE id = ? AND repo_id = ?').get(req.params.fid, req.params.id);
  if (!f) return res.status(404).send('文件不存在');
  res.setHeader('Content-Type', f.mime || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
  res.send(fileBuffer(f));
});

router.get('/:id', auth.requireLogin, (req, res) => {
  const r = repoDetail(req.params.id, req.user.id);
  /* 2026-11-20：被隐藏的仓库，普通同学访问详情报「不存在」（连存在性都不暴露） */
  if (r && r.status === 'hidden' && !auth.isAdmin(req.user)) {
    return res.status(404).json({ error: '仓库不存在' });
  }
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  r.comments = db.prepare(`SELECT c.*, u.name AS author_name, u.avatar AS author_avatar, u.role AS author_role
    FROM repo_comments c LEFT JOIN users u ON u.id = c.author_id
    WHERE c.repo_id = ? AND c.status='normal' ORDER BY c.id ASC`).all(r.id);
  res.json({ repo: r });
});

// 创建
router.post('/', auth.requireLogin, (req, res) => {
  const { name, description, language, files, github_url } = req.body || {};
  if (!name) return res.status(400).json({ error: '仓库名称不能为空' });
  const gh = safeGithubUrl(github_url);
  if (gh === null) return res.status(400).json({ error: 'GitHub 链接要形如 https://github.com/用户名/仓库名' });
  // 「只贴一个链接、一个文件都不传」是合法的：这是开发区第三种建仓库的方式
  const list = Array.isArray(files) ? files.filter(f => f && f.path) : [];
  const langs = LANG.detectLanguages(list.map(f => f.path), language || '');
  const tx = db.transaction(() => {
    const info = db.prepare(
      `INSERT INTO repos (name, description, language, manual_languages, github_url, author_id)
       VALUES (?,?,?,?,?,?)`
    ).run(String(name).trim().slice(0, 120), String(description || '').slice(0, 2000),
      langs[0] || '', String(language || '').trim().slice(0, 120), gh, req.user.id);
    const rid = info.lastInsertRowid;
    const ins = db.prepare('INSERT INTO repo_files (repo_id, path, content, size) VALUES (?,?,?,?)');
    for (const f of list) {
      const c = String(f.content ?? '');
      ins.run(rid, f.path, c, Buffer.byteLength(c));
    }
    setRepoLanguages(rid, langs);
    return rid;
  });
  const id = tx();
  res.json({ ok: true, id, languages: langs });
});

router.put('/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权修改' });
  const f = req.body || {};
  const allow = ['name', 'description'];
  const sets = [], vals = [];
  for (const k of allow) if (k in f) { sets.push(`${k} = ?`); vals.push(f[k]); }
  if ('github_url' in f) {
    const gh = safeGithubUrl(f.github_url);
    if (gh === null) return res.status(400).json({ error: 'GitHub 链接要形如 https://github.com/用户名/仓库名' });
    sets.push('github_url = ?'); vals.push(gh);
  }
  if ('language' in f) {
    sets.push('manual_languages = ?'); vals.push(String(f.language || '').trim().slice(0, 120));
  }
  sets.push("updated_at = datetime('now','localtime')");
  vals.push(r.id);
  db.prepare(`UPDATE repos SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  // 语言一律按文件重算；请求里带的 language 只当作「额外补充的标签」，不再是主语言。
  // 没带 language 时沿用上次保存的手动标签，别让改个标题就把作者补的标签冲掉。
  const langs = refreshRepoLanguages(r.id, 'language' in f ? String(f.language || '') : undefined);
  res.json({ ok: true, languages: langs });
});

router.delete('/:id', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare('DELETE FROM repos WHERE id = ?').run(r.id);
  if (r.archive_url) releaseArchive(r.archive_url);
  res.json({ ok: true });
});

// 单文件内容（二进制只给元信息，真正的字节走 /raw，别把 base64 塞进 JSON）
router.get('/:id/file/:fid', auth.requireLogin, (req, res) => {
  /* 2026-11-20：隐藏仓库不给普通同学下载任何内容 */
  if (blockedByHidden(req, res, req.params.id)) return;
  const f = db.prepare('SELECT * FROM repo_files WHERE id = ? AND repo_id = ?').get(req.params.fid, req.params.id);
  if (!f) return res.status(404).json({ error: '文件不存在' });
  res.json({
    file: {
      id: f.id, path: f.path, size: f.size, created_at: f.created_at,
      is_binary: f.is_binary || 0, mime: f.mime || '',
      content: f.is_binary ? '' : (f.content || ''),
      raw_url: `/api/repos/${req.params.id}/file/${f.id}/raw`
    }
  });
});

// 新增/覆盖文件
router.post('/:id/files', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权修改' });
  const { path: p, content } = req.body || {};
  if (!p) return res.status(400).json({ error: '文件路径不能为空' });
  const c = String(content ?? '');
  const exist = db.prepare('SELECT * FROM repo_files WHERE repo_id=? AND path=?').get(r.id, p);
  if (exist) db.prepare('UPDATE repo_files SET content=?, size=?, is_binary=0, mime=? WHERE id=?')
    .run(c, Buffer.byteLength(c), archive.mimeOf(p), exist.id);
  else db.prepare('INSERT INTO repo_files (repo_id, path, content, size, is_binary, mime) VALUES (?,?,?,?,0,?)')
    .run(r.id, p, c, Buffer.byteLength(c), archive.mimeOf(p));
  db.prepare("UPDATE repos SET updated_at = datetime('now','localtime') WHERE id = ?").run(r.id);
  const langs = refreshRepoLanguages(r.id);
  res.json({ ok: true, languages: langs });
});

router.delete('/:id/files/:fid', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).json({ error: '仓库不存在' });
  if (r.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权修改' });
  db.prepare('DELETE FROM repo_files WHERE id = ? AND repo_id = ?').run(req.params.fid, r.id);
  const langs = refreshRepoLanguages(r.id);
  res.json({ ok: true, languages: langs });
});

// 下载全部（zip）
router.get('/:id/download', auth.requireLogin, (req, res) => {
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  if (!r) return res.status(404).send('not found');
  const files = db.prepare('SELECT * FROM repo_files WHERE repo_id = ?').all(r.id);
  db.prepare('UPDATE repos SET downloads = downloads + 1 WHERE id = ?').run(r.id);
  if (AdmZip) {
    const zip = new AdmZip();
    for (const f of files) zip.addFile(f.path, fileBuffer(f));
    const buf = zip.toBuffer();
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', attachment(r.name + '.zip'));
    return res.send(buf);
  }
  // 降级：拼接为文本
  let out = `# ${r.name}\n# ${r.description}\n\n`;
  for (const f of files) out += `\n===== ${f.path} =====\n${f.is_binary ? '（二进制文件，请下载 zip 查看）' : (f.content || '')}\n`;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', attachment(r.name + '.txt'));
  res.send(out);
});

// 单文件下载
router.get('/:id/file/:fid/download', auth.requireLogin, (req, res) => {
  /* 2026-11-20：隐藏仓库不给普通同学下载任何内容 */
  if (blockedByHidden(req, res, req.params.id)) return;
  const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(req.params.id);
  const f = db.prepare('SELECT * FROM repo_files WHERE id = ? AND repo_id = ?').get(req.params.fid, req.params.id);
  if (!r || !f) return res.status(404).send('not found');
  db.prepare('UPDATE repos SET downloads = downloads + 1 WHERE id = ?').run(r.id);
  res.setHeader('Content-Type', f.is_binary ? (f.mime || 'application/octet-stream') : 'text/plain; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', attachment(path.basename(f.path)));
  res.send(fileBuffer(f));
});

// star
router.post('/:id/star', auth.requireLogin, (req, res) => {
  const repo = db.prepare('SELECT id FROM repos WHERE id = ?').get(req.params.id);
  if (!repo) return res.status(404).json({ error: '仓库不存在' });
  const exist = db.prepare('SELECT 1 FROM repo_stars WHERE repo_id=? AND user_id=?').get(repo.id, req.user.id);
  if (exist) db.prepare('DELETE FROM repo_stars WHERE repo_id=? AND user_id=?').run(repo.id, req.user.id);
  else db.prepare('INSERT INTO repo_stars (repo_id, user_id) VALUES (?,?)').run(repo.id, req.user.id);
  const cnt = db.prepare('SELECT COUNT(*) c FROM repo_stars WHERE repo_id=?').get(repo.id).c;
  db.prepare('UPDATE repos SET stars = ? WHERE id = ?').run(cnt, repo.id);
  res.json({ ok: true, starred: !exist, stars: cnt });
});

// 评论
router.post('/:id/comments', auth.requireLogin, (req, res) => {
  if (auth.isMuted(req.user)) return res.status(403).json({ error: '你已被禁言，暂不能评论' });
  const repo = db.prepare('SELECT id FROM repos WHERE id = ?').get(req.params.id);
  if (!repo) return res.status(404).json({ error: '仓库不存在' });
  const { content } = req.body || {};
  if (!content || !content.trim()) return res.status(400).json({ error: '评论不能为空' });
  const info = db.prepare('INSERT INTO repo_comments (repo_id, content, author_id) VALUES (?,?,?)')
    .run(repo.id, cleanText(content.trim(), 5000), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

router.delete('/comments/:id', auth.requireLogin, (req, res) => {
  const c = db.prepare('SELECT * FROM repo_comments WHERE id = ?').get(req.params.id);
  if (!c) return res.status(404).json({ error: '评论不存在' });
  if (c.author_id !== req.user.id && !auth.isAdmin(req.user)) return res.status(403).json({ error: '无权删除' });
  db.prepare(`UPDATE repo_comments SET status='deleted' WHERE id = ?`).run(c.id);
  res.json({ ok: true });
});

module.exports = router;
