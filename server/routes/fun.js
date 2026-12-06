/**
 * 休闲区 · 后端
 * ============================================================================
 * 只有小游戏，没有「每日抽一抽」——站长 2026-11-06 要求删掉那个，
 * 改成从 GitHub 找几个真能玩的开源小游戏，游戏文件在 public/games/ 下。
 *
 * 两部分：
 *   1. 网站自带小游戏：清单只在 server/builtin_games.js 里维护，接口只发清单，
 *      静态文件由 server.js 的 /games 路由托管（要登录才能打开）。
 *   2. 站长自建的小游戏库：登记网址 / 本机端口，或上传 exe、zip 等文件。
 *
 * 安全：
 *   - 内置游戏的 slug 走白名单，不接受任意路径；
 *   - 上传的文件只当「字节」存着，服务器绝不执行；静态目录已有
 *     nosniff + CSP sandbox，另外下载一律走 /file 接口强制 attachment。
 *   - 端口探测只连 127.0.0.1，端口范围 1~65535，不做任意主机探测。
 */
'use strict';
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const net = require('net');
const multer = require('multer');
const { db } = require('../db');
const auth = require('../auth');
const siteLimits = require('../limits');
const BUILTIN = require('../builtin_games');
const UPLOAD_ROOT = require('../upload_root');

/* ------------------------------------------------------------------ */
/* 网站自带小游戏（清单 = server/builtin_games.js）                    */
/* ------------------------------------------------------------------ */
router.get('/builtin', auth.requireLogin, (req, res) => {
  res.json({ items: BUILTIN.publicList() });
});

/* ------------------------------------------------------------------ */
/* 站长自建的小游戏库                                                  */
/* ------------------------------------------------------------------ */
const GAME_EXT = new Set(['exe', 'msi', 'zip', '7z', 'rar', 'apk', 'jar']);

function safeLink(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.length > 500) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  return u.toString().slice(0, 500);
}

router.get('/games', auth.requireLogin, (req, res) => {
  const items = db.prepare(`SELECT * FROM fun_games WHERE status = 'normal' ORDER BY id DESC LIMIT 100`).all();
  res.json({ items, game_max_mb: siteLimits.publicLimits().game_max_mb });
});

router.post('/games', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const f = req.body || {};
  const title = String(f.title || '').trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: '名称不能为空' });
  const kind = ['link', 'port'].includes(f.kind) ? f.kind : 'link';
  let url = '', port = 0;
  if (kind === 'link') {
    url = safeLink(f.url);
    if (url === null) return res.status(400).json({ error: '游戏链接要以 http:// 或 https:// 开头' });
    if (!url) return res.status(400).json({ error: '请填写游戏链接' });
  } else {
    port = Number(f.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      return res.status(400).json({ error: '端口要填 1~65535 之间的数字' });
  }
  const info = db.prepare(`INSERT INTO fun_games
      (title, description, kind, url, port, icon, created_by) VALUES (?,?,?,?,?,?,?)`)
    .run(title, String(f.description || '').trim().slice(0, 500), kind, url, port,
         String(f.icon || '🎮').slice(0, 8), req.user.id);
  res.json({ ok: true, id: info.lastInsertRowid });
});

/** 上传 exe / zip：一次请求建一条记录，限制每次现读后台设置 */
router.post('/games/upload', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const L = siteLimits.gameLimits();
  multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: L.maxBytes, files: 1 },
    fileFilter(req2, file, cb) {
      const ext = (path.extname(file.originalname || '').replace(/^\./, '') || '').toLowerCase();
      if (!GAME_EXT.has(ext))
        return cb(new Error('小游戏文件只收 exe / msi / zip / 7z / rar / apk / jar；网页游戏请改用「登记链接」'));
      cb(null, true);
    }
  }).single('file')(req, res, err => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE'
        ? `文件超过 ${L.mb}MB 上限（站长可在后台调大）` : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: '没有收到文件' });
    const title = String((req.body && req.body.title) || '').trim().slice(0, 120);
    if (!title) return res.status(400).json({ error: '名称不能为空' });

    const ext = path.extname(req.file.originalname).toLowerCase();
    const name = Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext;
    const dir = path.join(UPLOAD_ROOT, 'fun_games');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), req.file.buffer);   // 同步写完即关句柄
    const info = db.prepare(`INSERT INTO fun_games
        (title, description, kind, file_url, file_name, file_size, icon, created_by) VALUES (?,?,?,?,?,?,?,?)`)
      .run(title, String((req.body && req.body.description) || '').trim().slice(0, 500),
           'file', '/uploads/fun_games/' + name,
           path.basename(req.file.originalname).slice(0, 150), req.file.size,
           String((req.body && req.body.icon) || '🎮').slice(0, 8), req.user.id);
    res.json({ ok: true, id: info.lastInsertRowid });
  });
});

router.delete('/games/:id', auth.requireLogin, auth.requireAdmin, (req, res) => {
  const g = db.prepare('SELECT * FROM fun_games WHERE id = ?').get(req.params.id);
  if (!g) return res.status(404).json({ error: '没有这个游戏' });
  db.prepare("UPDATE fun_games SET status = 'deleted' WHERE id = ?").run(g.id);
  if (g.kind === 'file' && /^\/uploads\/fun_games\/[A-Za-z0-9._-]+$/.test(g.file_url)) {
    try { fs.unlinkSync(path.join(UPLOAD_ROOT, 'fun_games', path.basename(g.file_url))); }
    catch (e) { /* 文件已不在不影响记录删除 */ }
  }
  res.json({ ok: true });
});

/** 下载：强制 attachment，不让浏览器把 exe 当页面打开 */
router.get('/games/:id/file', auth.requireLogin, (req, res) => {
  const g = db.prepare("SELECT * FROM fun_games WHERE id = ? AND status = 'normal'").get(req.params.id);
  if (!g || g.kind !== 'file') return res.status(404).send('没有这个文件');
  if (!/^\/uploads\/fun_games\/[A-Za-z0-9._-]+$/.test(g.file_url || '')) return res.status(404).send('地址不合法');
  const p = path.join(UPLOAD_ROOT, 'fun_games', path.basename(g.file_url));
  if (!fs.existsSync(p)) return res.status(404).send('文件已被清理');
  const fallback = String(g.file_name || 'game.exe').replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition',
    `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(g.file_name || 'game.exe')}`);
  res.sendFile(p);
});

/** 本机端口开没开：只连 127.0.0.1，600ms 超时，给页面显示「可以进 / 没启动」 */
router.get('/games/:id/ping', auth.requireLogin, (req, res) => {
  const g = db.prepare("SELECT * FROM fun_games WHERE id = ? AND status = 'normal'").get(req.params.id);
  if (!g || g.kind !== 'port') return res.json({ online: false, reason: '不是本机端口游戏' });
  const sock = new net.Socket();
  let done = false;
  const finish = online => {
    if (done) return;
    done = true; sock.destroy();
    res.json({ online });
  };
  sock.setTimeout(600);
  sock.on('connect', () => finish(true));
  sock.on('timeout', () => finish(false));
  sock.on('error', () => finish(false));
  sock.connect(g.port, '127.0.0.1');
});

module.exports = router;
