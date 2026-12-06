/**
 * 全站上传大小限制：一律从「站点设置」里现读，站长在后台改完立刻生效。
 * ============================================================================
 * 以前 50MB 是写死在代码里的常量，改一次要动四个文件；现在只有这一处。
 * 每次请求都读一遍设置（一条主键查询，微秒级），所以后台保存后不用重启网站。
 *
 * 两个上限分开：
 *   archive_max_mb  开发区传代码压缩包（默认 200MB，可设 10~2048）
 *   game_max_mb     休闲区传小游戏文件（默认 200MB，可设 10~2048）
 */
'use strict';
const { db } = require('./db');

const MB = 1024 * 1024;
const MIN_MB = 10;
const MAX_MB = 2048;
const DEFAULTS = { archive_max_mb: 200, game_max_mb: 200 };

function readInt(key, def) {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    const n = Number(row && row.value);
    if (Number.isFinite(n) && n >= MIN_MB && n <= MAX_MB) return Math.floor(n);
  } catch (e) { /* 表还没建好时用默认值 */ }
  return def;
}

/** 给前端 /api/site 和后台设置页看的当前值 */
function publicLimits() {
  return {
    archive_max_mb: readInt('archive_max_mb', DEFAULTS.archive_max_mb),
    game_max_mb: readInt('game_max_mb', DEFAULTS.game_max_mb),
    min_mb: MIN_MB, max_mb: MAX_MB
  };
}

/**
 * 压缩包的完整限制。
 * 为什么总大小、单文件大小要跟着一起放大：只把「原包」放到 200MB，
 * 里面解开后 40MB 就报错，同学会觉得「明明说能传 200MB」——三个数得一起动。
 * 压缩比和条目数仍留着，防止一个几十 KB 的包解开几个 GB。
 */
function archiveLimits() {
  const mb = readInt('archive_max_mb', DEFAULTS.archive_max_mb);
  return {
    mb,
    maxArchiveBytes: mb * MB,
    maxTotalBytes: Math.max(40, mb) * MB,           // 解压后总量，至少 40MB
    maxFileBytes: Math.max(8, Math.min(mb, 100)) * MB, // 单文件最多 100MB
    maxEntries: 1200,
    maxRatio: 300,
    maxPathLen: 200
  };
}

function gameLimits() {
  const mb = readInt('game_max_mb', DEFAULTS.game_max_mb);
  return { mb, maxBytes: mb * MB };
}

module.exports = { MB, MIN_MB, MAX_MB, DEFAULTS, publicLimits, archiveLimits, gameLimits };
