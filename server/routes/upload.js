const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const auth = require('../auth');

// 上传根目录全站只定义一次（见 server/upload_root.js）
const UPLOAD_ROOT = require('../upload_root');

/* ------------------------------------------------------------------ */
/* 头像缩略图：128px、质量 82，约 3KB。                                 */
/* 用 Windows 自带 .NET（System.Drawing），不引入第三方图片库。          */
/* 生成失败不要紧：前端 avatar() 有 onerror 会回落到原图。              */
/* ------------------------------------------------------------------ */
const { execFile } = require('child_process');

function makeAvatarThumb(srcPath) {
  return new Promise((resolve, reject) => {
    const dst = srcPath.replace(/\.(jpe?g|png|webp)$/i, '-thumb.jpg');
    if (dst === srcPath) return resolve('skip');
    /* 只有 Windows 有 .NET / PowerShell。
       线上是 Linux 沙箱：这里直接跳过，不改动任何东西 ——
       前端 avatar() 有 onerror 会回落到原图，功能不受影响。
       缩略图由本机 `node tools/make_avatar_thumbs.js` 预生成后一起发布。 */
    if (process.platform !== 'win32') return resolve('skip-non-windows');
    const ps = [
      'Add-Type -AssemblyName System.Drawing',
      '$img = [System.Drawing.Image]::FromFile($env:SRC)',
      'try {',
      '  $w=$img.Width; $h=$img.Height; $m=128',
      '  $s=[Math]::Min($m/$w, $m/$h); if ($s -gt 1) { $s = 1 }',
      '  $nw=[int][Math]::Round($w*$s); $nh=[int][Math]::Round($h*$s)',
      '  $bmp = New-Object System.Drawing.Bitmap $nw, $nh',
      '  $g = [System.Drawing.Graphics]::FromImage($bmp)',
      '  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
      '  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
      '  $g.DrawImage($img, 0, 0, $nw, $nh)',
      '  $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }',
      '  $ep = New-Object System.Drawing.Imaging.EncoderParameters 1',
      '  $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), 82',
      '  $bmp.Save($env:DST, $codec, $ep)',
      '  $g.Dispose(); $bmp.Dispose()',
      '} finally { $img.Dispose() }'
    ].join('; ');
    execFile('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { timeout: 30000, env: { ...process.env, SRC: srcPath, DST: dst } },
      (err) => (err ? reject(err) : resolve(dst)));
  });
}

/* ------------------------------------------------------------------ */
/* 扩展名白名单 —— 严禁 html / svg / js 等可执行脚本的类型。            */
/* 否则文件会被静态服务以 text/html 返回，造成同源存储型 XSS。          */
/* ------------------------------------------------------------------ */
const ALLOWED_EXT = new Set([
  // 图片
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'ico', 'heic',
  // 音视频
  'mp4', 'webm', 'mov', 'm4v', 'avi', 'mkv', 'ogv',
  'mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac',
  // 文档
  'pdf', 'doc', 'docx', 'ppt', 'pptx', 'xls', 'xlsx', 'csv', 'txt', 'md', 'rtf', 'epub',
  // 压缩包（tgz 是开发区最常用的代码打包格式，别漏）
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz'
]);

const QR_IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif', 'ico', 'heic']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz']);

function safeExt(originalname) {
  const ext = (path.extname(originalname || '').replace(/^\./, '') || '').toLowerCase();
  return ALLOWED_EXT.has(ext) ? ext : null;
}

/** 只允许字母数字下划线中划线的子目录名 */
function safeSub(v) {
  const s = String(v || 'misc').replace(/[^a-zA-Z0-9_-]/g, '');
  return s || 'misc';
}

const storage = multer.diskStorage({
  destination(req, file, cb) {
    const dir = path.join(UPLOAD_ROOT, safeSub(req.query.type));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename(req, file, cb) {
    const ext = safeExt(file.originalname);
    const name = Date.now() + '-' + crypto.randomBytes(4).toString('hex') + (ext ? '.' + ext : '');
    cb(null, name);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 }, // 1GB
  fileFilter(req, file, cb) {
    const ext = safeExt(file.originalname);
    if (!ext) {
      return cb(new Error('不支持的文件类型：' + (path.extname(file.originalname) || '未知') +
        '。允许上传图片、音视频、Office 文档、PDF 与压缩包。'));
    }
    // 代办二维码只收图片：否则有人能把 pdf / zip 挂到二维码位置，前端 <img> 会一片空白
    if (safeSub(req.query.type) === 'todo_qr' && !QR_IMAGE_EXT.has(ext)) {
      return cb(new Error('二维码请上传图片文件（jpg / png / gif / webp / bmp）'));
    }
    if (safeSub(req.query.type) === 'repo_archive' && !ARCHIVE_EXT.has(ext)) {
      return cb(new Error('开发区只收代码压缩包（zip / tgz / tar / 7z / rar）'));
    }
    cb(null, true);
  }
});

// 单文件上传（手动调用 multer 以便把错误转成友好的 JSON）
router.post('/', auth.requireLogin, (req, res, next) => {
  upload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? '文件超过 1GB 上限' : err.message;
      return res.status(400).json({ error: msg });
    }
    next();
  });
}, (req, res) => {
  if (!req.file) return res.status(400).json({ error: '未收到文件' });
  const sub = safeSub(req.query.type);

  /* 2026-11-19：头像是唯一会被每页加载很多次的图片（顶栏、成员列表、论坛都用），
     原图动辄两三百 KB，全班一起用很吃带宽。
     这里上传完顺手生成一张 128px 缩略图（约 3KB），前端 ≤96px 的场合自动用它。
     异步做、不阻塞响应；失败也不影响上传结果（前端有 onerror 回落到原图）。 */
  if (sub === 'avatars' && /\.(jpe?g|png|webp)$/i.test(req.file.filename)) {
    makeAvatarThumb(path.join(UPLOAD_ROOT, 'avatars', req.file.filename)).catch(() => {});
  }

  res.json({
    ok: true,
    url: '/uploads/' + sub + '/' + req.file.filename,
    name: req.file.originalname,
    size: req.file.size,
    mime: req.file.mimetype
  });
});

module.exports = router;
module.exports.UPLOAD_ROOT = UPLOAD_ROOT;
