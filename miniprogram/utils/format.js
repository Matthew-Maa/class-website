/** 通用格式化工具（与网页端 common.js 的口径保持一致） */

const DAY_NAMES = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];

/** 相对时间：刚刚 / x 分钟前 / x 小时前 / x 天前 / YYYY-MM-DD */
function fmtTime(t) {
  if (!t) return '';
  const d = new Date(String(t).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(t);
  const diff = (Date.now() - d.getTime()) / 1000;
  if (diff < 60) return '刚刚';
  if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
  if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
  if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' 天前';
  return fmtDate(d);
}

function pad(n) { return String(n).padStart(2, '0'); }

function fmtDate(t) {
  if (!t) return '';
  const d = (t instanceof Date) ? t : new Date(String(t).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(t);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

/** YYYY-MM-DD HH:mm */
function fmtFull(t) {
  if (!t) return '';
  const d = new Date(String(t).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(t);
  return fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/** 是否已过期（用于代办截止时间） */
function isOverdue(t) {
  if (!t) return false;
  const d = new Date(String(t).replace(' ', 'T'));
  return !isNaN(d.getTime()) && d.getTime() < Date.now();
}

/** 今天星期几（1=周一 … 7=周日），用于课表高亮 */
function todayWeekday() {
  return (new Date().getDay() + 6) % 7 + 1;
}

/** 头像色相：由姓名决定，保证同一个人颜色稳定 */
const AV_HUES = [221, 189, 160, 32, 0, 262, 330, 173];
function avatarHue(name) {
  let h = 0;
  const s = String(name || '');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 997;
  return AV_HUES[h % AV_HUES.length];
}

/** 首字（无头像时的占位） */
function initial(name) {
  return String(name || '?').slice(0, 1);
}

/** 课表配色：按课程次序取色，避免课名哈希撞色 */
const HUES = [221, 347, 152, 32, 262, 173, 20, 189, 285, 96];
function hueAt(i) { return HUES[i % HUES.length]; }

/** 字节数 → 可读体积 */
function fmtSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return v + ' B';
  if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB';
  if (v < 1024 * 1024 * 1024) return (v / 1024 / 1024).toFixed(1) + ' MB';
  return (v / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

/**
 * 按 URL 扩展名判断资源类型。
 * 注意：后端 works.file_type 实测取值是 'file'，不可靠，
 * 因此统一以扩展名为准，只在扩展名缺失时回退到 file_type。
 * @returns {'image'|'video'|'audio'|'doc'|'other'}
 */
const EXT_KIND = {
  jpg: 'image', jpeg: 'image', png: 'image', gif: 'image', webp: 'image',
  bmp: 'image', avif: 'image', heic: 'image', ico: 'image',
  mp4: 'video', webm: 'video', mov: 'video', m4v: 'video', avi: 'video', mkv: 'video', ogv: 'video',
  mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', flac: 'audio', aac: 'audio',
  pdf: 'doc', doc: 'doc', docx: 'doc', ppt: 'doc', pptx: 'doc',
  xls: 'doc', xlsx: 'doc', csv: 'doc', txt: 'doc', md: 'doc', rtf: 'doc', epub: 'doc',
  zip: 'archive', rar: 'archive', '7z': 'archive', tar: 'archive', gz: 'archive', bz2: 'archive', xz: 'archive'
};

function kindOfUrl(url, fallback) {
  const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(String(url || ''));
  const ext = m ? m[1].toLowerCase() : '';
  if (EXT_KIND[ext]) return EXT_KIND[ext];
  if (fallback === 'video' || fallback === 'image') return fallback;
  return 'other';
}

function extOf(url) {
  const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(String(url || ''));
  return m ? m[1].toUpperCase() : '';
}

module.exports = {
  DAY_NAMES: DAY_NAMES,
  fmtTime: fmtTime,
  fmtDate: fmtDate,
  fmtFull: fmtFull,
  isOverdue: isOverdue,
  todayWeekday: todayWeekday,
  avatarHue: avatarHue,
  initial: initial,
  hueAt: hueAt,
  fmtSize: fmtSize,
  kindOfUrl: kindOfUrl,
  extOf: extOf
};
