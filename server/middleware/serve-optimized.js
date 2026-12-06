/* =====================================================================
   压缩 + 缓存 中间件（2026-11-19）
   ---------------------------------------------------------------------
   为什么要自己写而不是装 compression：
     发布环境每次都要重新 npm install，多一个依赖就多一次装不上的风险。
     这里用 Node 自带的 zlib，零依赖、行为可控。

   两件事：
   1) gzip：文本类资源（html/js/css/json/svg/txt/xml）压一遍再发。
      common.js 从 54KB → 约 15KB，全班 50 人同时访问时省下的不只是流量，
      更是服务器出网的带宽时间。
      压缩结果按「路径 + 修改时间 + 大小」缓存，同一个文件只压一次。

   2) 缓存头：静态资源原来一律 max-age=0，等于每次开新页都要回服务器问一遍。
      分三档：
        HTML        → no-cache（内容必须新，改了就立刻生效）
        JS / CSS    → 1 小时（没做文件名 hash，不能设太长，否则改了别人看不到）
        图片 / 字体 → 30 天（这些基本不变）
      都保留 ETag / Last-Modified，过期后靠 304 走验证，不会重复下载。
   ===================================================================== */
'use strict';

const zlib = require('zlib');
const path = require('path');

/* 值得压的类型 */
const COMPRESSIBLE = /^(text\/|application\/(javascript|json|xml|x-www-form-urlencoded)|image\/svg\+xml)/i;
/* 太小的压了反而更大（gzip 头 18 字节起） */
const MIN_SIZE = 1024;

/* 压缩结果缓存：key = 文件真实路径 → { mtimeMs, size, raw, gzip, br } */
const cache = new Map();
const MAX_CACHE = 80;          /* 只缓存最近的 80 个文件，超过就丢最旧的 */

function pickEncoding(acceptHeader) {
  const a = String(acceptHeader || '').toLowerCase();
  if (a.includes('br')) return 'br';
  if (a.includes('gzip')) return 'gzip';
  return '';
}

/** 按资源类型给缓存策略 */
function cacheControlFor(filePath, hasVersion) {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.html' || ext === '.htm') return 'no-cache';
  /*
    2026-11-20 修一个我自己埋的坑：
      js/css 原来一律 max-age=3600，但文件名没变 —— 改了代码、发布了，
      用户浏览器一小时内不去问服务器，一直用旧文件。站长看到的就是「一个都没改」。
      现在 html 里的 js/css 引用都带 ?v=<内容哈希>（tools/version_assets.js），
      版本号一变 URL 就变，所以：
        · 带 ?v=  → 可以放心缓存 30 天（内容变了 URL 必变，不会有旧文件）
        · 不带 ?v= → 退回 no-cache，每次都验证，宁可慢一点也不能给旧文件
  */
  const isAsset = /\.(js|css|mjs)$/.test(ext);
  if (isAsset) {
    return hasVersion ? 'public, max-age=2592000, immutable' : 'no-cache';
  }
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp4|webm|mp3)$/.test(ext)) {
    /*
      2026-11-22 省流：加了 immutable。
      这些媒体的文件名全是「内容确定、名字不变」的（-thumb.jpg、video-01.mp4、
      img-01.jpg 都是按编号命名的，换了内容就换名字），所以浏览器可以完全跳过
      重新验证 —— 不光是 30 天内不下载，连那个"问一下有没有变"的请求都不发了。
      少了这条，同学每次切页都会为每张图发一个 304 往返，虽然不带内容，
      但请求数上去了（相册页 148 张图 = 148 个往返）。
    */
    return 'public, max-age=2592000, immutable';
  }
  if (ext === '.json' || ext === '.txt' || ext === '.md') return 'public, max-age=600';
  return 'public, max-age=3600';
}

/**
 * 挂到 express 的静态目录之前。
 * 做法：先接住请求 → 自己读文件 → 压缩 → 发。不走 express.static，
 * 这样压缩和缓存头都在同一处，不用改一堆路由。
 */
function compressionAndCache(rootDir) {
  const fs = require('fs');

  return function (req, res, next) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    /* 只处理这个根目录下的静态文件；路径穿越要挡掉 */
    let rel;
    try {
      rel = decodeURIComponent(req.path);
    } catch (e) {
      return next();               /* 非法编码，交给后面的 404 / 静态服务 */
    }
    if (rel.includes('\0')) return next();
    const target = path.join(rootDir, rel);
    if (!target.startsWith(rootDir)) return next();

    fs.stat(target, (err, st) => {
      if (err || !st.isFile()) return next();

      /* 有 ?v= 说明是带版本号的引用，可以长缓存 */
      const hasVersion = /[?&]v=[^&]/.test(req.originalUrl || req.url || '');
      res.setHeader('Cache-Control', cacheControlFor(target, hasVersion));
      res.setHeader('Vary', 'Accept-Encoding');
      const etag = 'W/"' + st.size.toString(16) + '-' + Math.floor(st.mtimeMs).toString(16) + '"';
      res.setHeader('ETag', etag);
      res.setHeader('Last-Modified', new Date(st.mtimeMs).toUTCString());

      /* 客户端已有最新版：直接 304，一个字节正文都不发 */
      const inm = req.headers['if-none-match'];
      const ims = req.headers['if-modified-since'];
      if (inm && inm === etag) {
        res.statusCode = 304;
        return res.end();
      }
      if (!inm && ims) {
        const since = Date.parse(ims);
        if (!isNaN(since) && Math.floor(st.mtimeMs / 1000) * 1000 <= since) {
          res.statusCode = 304;
          return res.end();
        }
      }

      res.type(path.extname(target));

      /* 不值得压 / 客户端不支持：原样发 */
      const enc = pickEncoding(req.headers['accept-encoding']);
      const type = String(res.getHeader('Content-Type') || '');
      if (!enc || st.size < MIN_SIZE || !COMPRESSIBLE.test(type)) {
        res.setHeader('Content-Length', st.size);
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(target).on('error', () => res.end()).pipe(res);
      }

      /* 查缓存 */
      const key = target;
      const hit = cache.get(key);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit[enc]) {
        res.setHeader('Content-Encoding', enc);
        res.setHeader('Content-Length', hit[enc].length);
        if (req.method === 'HEAD') return res.end();
        return res.end(hit[enc]);
      }

      fs.readFile(target, (e2, buf) => {
        if (e2) return next();
        const done = (out) => {
          /* 写缓存（控制数量，避免长期跑占内存） */
          if (cache.size >= MAX_CACHE) {
            const firstKey = cache.keys().next().value;
            cache.delete(firstKey);
          }
          const rec = hit && hit.mtimeMs === st.mtimeMs ? hit : { mtimeMs: st.mtimeMs, size: st.size };
          rec[enc] = out;
          cache.set(key, rec);

          res.setHeader('Content-Encoding', enc);
          res.setHeader('Content-Length', out.length);
          if (req.method === 'HEAD') return res.end();
          res.end(out);
        };
        if (enc === 'br') {
          zlib.brotliCompress(buf, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length
            }
          }, (e3, out) => (e3 ? fallback() : done(out)));
        } else {
          zlib.gzip(buf, { level: 6 }, (e3, out) => (e3 ? fallback() : done(out)));
        }
        function fallback() {
          res.removeHeader('Content-Encoding');
          res.setHeader('Content-Length', buf.length);
          if (req.method === 'HEAD') return res.end();
          res.end(buf);
        }
      });
    });
  };
}

module.exports = { compressionAndCache, cacheControlFor };
