/* =====================================================================
 公共脚本：API 客户端 + 布局 + UI 组件
 ===================================================================== */

/* 兜底：万一某个页面忘了引入 js/theme.js，也不至于整页报错 */
if (!window.Theme) {
 window.Theme = {
 THEMES: ['auto', 'light', 'dark'], ACCENTS: ['blue'], DENSITIES: ['comfortable', 'compact'],
 get: () => ({ theme: 'auto', accent: 'blue', density: 'comfortable' }),
 set: () => window.Theme.get(), apply: () => {}, hydrate: () => {},
 isDark: () => false
 };
}

let ME = null; // 当前登录用户（提前声明，缓存 / 草稿模块在初始化时就要用）
let SETTINGS = {}; // 站点设置

/* =====================================================================
 本机缓存：按「谁在用这台电脑」分开存
 - 有网时永远拿服务器最新内容，顺手在本机留一份；
 - 断网 / 服务器没开时，自动显示本机上次看过的内容，不再整页空白；
 - key 里带账号 id，换人登录不会看到上一个人的页面数据；
 - 只缓存「看」的内容，密码、草稿、上传动作一概不缓存。
 ===================================================================== */
const CacheBox = {
 VERSION: 'v1',
 PREFIX: 'classsite:cache:v1:',
 OWNER_KEY: 'classsite:cache-owner',
 MAX_ITEMS: 120,
 MAX_BYTES: 512 * 1024,
 CACHEABLE: [
 /^\/site$/, /^\/notices(\?|$)/, /^\/todos(\?|$)/, /^\/todos\/reminders$/,
 /^\/gallery(\?|$)/, /^\/works(\?|$)/, /^\/resources(\?|$)/, /^\/repos(\?|$)/,
 /^\/repos\/\d+$/, /^\/forum\//, /^\/teambuilding\//, /^\/exam\//,
 /^\/league\//, /^\/fun\//,
 /^\/birthday\//, /^\/auth\/birthdays$/, /^\/auth\/users$/, /^\/auth\/users\/\d+$/
 ],
 owner() {
 if (ME && ME.id) return 'u' + ME.id;
 try { return 'n:' + (localStorage.getItem(this.OWNER_KEY) || 'anon'); } catch (e) { return 'anon'; }
 },
 fullKey(path) { return this.PREFIX + this.owner() + ':' + path; },
 isCacheable(path) {
 if (/password|token|logout|login|draft/i.test(path)) return false;
 return this.CACHEABLE.some(re => re.test(path));
 },
 get(path) {
 try {
 const raw = localStorage.getItem(this.fullKey(path));
 if (!raw) return null;
 const o = JSON.parse(raw);
 return (o && typeof o === 'object' && 'data' in o) ? o : null;
 } catch (e) { return null; }
 },
 set(path, data) {
 if (!this.isCacheable(path)) return;
 try {
 const text = JSON.stringify({ t: Date.now(), data });
 if (text.length > this.MAX_BYTES) return; // 单条太大就不存
 const keys = this.keys();
 if (keys.length >= this.MAX_ITEMS) {
 // 满了就丢最旧的 10 条，别让 localStorage 撑爆
 keys.sort((a, b) => (JSON.parse(localStorage.getItem(a) || '{}').t || 0) - (JSON.parse(localStorage.getItem(b) || '{}').t || 0));
 keys.slice(0, 10).forEach(k => localStorage.removeItem(k));
 }
 localStorage.setItem(this.fullKey(path), text);
 } catch (e) { /* 隐私模式 / 配额满，忽略即可，不影响上网 */ }
 },
 keys() {
 const out = [];
 try {
 const p = this.PREFIX + this.owner() + ':';
 for (let i = 0; i < localStorage.length; i++) {
 const k = localStorage.key(i);
 if (k && k.startsWith(p)) out.push(k);
 }
 } catch (e) {}
 return out;
 },
 stats() {
 const keys = this.keys();
 let bytes = 0;
 keys.forEach(k => { try { bytes += (localStorage.getItem(k) || '').length * 2; } catch (e) {} });
 return { count: keys.length, bytes };
 },
 clearAll() {
 let n = 0;
 try {
 // 先把要删的键名一次性收齐，再按名字删。
 // 不能边用 localStorage.key(i) 遍历边 removeItem：删一条后面的下标就全变了，
 // 实测 12 条会漏掉 1 条（点「清除本机缓存」后统计仍显示 1 份）。
 const keys = [];
 for (let i = 0; i < localStorage.length; i++) {
 const k = localStorage.key(i);
 if (k && k.startsWith(this.PREFIX)) keys.push(k);
 }
 keys.forEach(k => { localStorage.removeItem(k); n++; });
 if (window.caches && caches.keys) {
 caches.keys().then(ks => ks.filter(k => k.startsWith('wb-class-')).forEach(k => caches.delete(k))).catch(() => {});
 }
 } catch (e) {}
 return n;
 },
 _offlineNotified: false,
 noteOffline() {
 if (this._offlineNotified) return;
 this._offlineNotified = true;
 if (typeof toast === 'function') toast('现在连不上网站，先给你看这台电脑上存的内容', 'err');
 setTimeout(() => { this._offlineNotified = false; }, 60000);
 }
};

/* ------------------------------ 简易 API 客户端 ------------------------------ */
const API = {
 async request(method, path, body, isForm) {
 const opt = { method, headers: {}, credentials: 'same-origin' };
 if (body !== undefined) {
 if (isForm) { opt.body = body; }
 else { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
 }
 const cacheable = method === 'GET' && CacheBox.isCacheable(path);
 let res;
 try {
 res = await fetch('/api' + path, opt);
 } catch (e) {
 if (cacheable) {
 const hit = CacheBox.get(path);
 if (hit) { CacheBox.noteOffline(); return hit.data; }
 }
 // 2026-11-11：断网时原来直接把 fetch 的原始异常抛出去，页面上是空白或一句英文。
 // 改成一句能照着做的话。注意这里**不自动重试**：登录/提交类请求一重试就可能
 // 连错几次触发后端的防爆破锁定，反而把人挡在外面；要重试由用户自己点。
 const err = new Error('网络连接失败，请检查网络后重试');
 err.cause = e;
 throw err;
 }
 let data = null;
 const ct = res.headers.get('content-type') || '';
 if (ct.includes('application/json')) data = await res.json();
 else data = await res.text();
 if (!res.ok) {
 // 服务器临时挂了也别让整页空白，有本机存的就先顶上
 if (cacheable && res.status >= 500) {
 const hit = CacheBox.get(path);
 if (hit) { CacheBox.noteOffline(); return hit.data; }
 }
 const msg = (data && data.error) || (typeof data === 'string' ? data : '请求失败');
 const err = new Error(msg);
 err.status = res.status; err.data = data;
 throw err;
 }
 if (cacheable) CacheBox.set(path, data);
 return data;
 },
 get(p) { return this.request('GET', p); },
 post(p, b) { return this.request('POST', p, b === undefined ? {} : b); },
 put(p, b) { return this.request('PUT', p, b); },
 del(p, b) { return this.request('DELETE', p, b); },
 async upload(file, type = 'misc') {
 const fd = new FormData();
 fd.append('file', file);
 return this.request('POST', '/upload?type=' + encodeURIComponent(type), fd, true);
 }
};

/* ------------------------------ DOM 工具 ------------------------------ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstElementChild; }
function esc(s) {
 return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmtTime(t) {
 if (!t) return '';
 const d = new Date(String(t).replace(' ', 'T'));
 if (isNaN(d)) return t;
 const diff = (Date.now() - d.getTime()) / 1000;
 if (diff < 60) return '刚刚';
 if (diff < 3600) return Math.floor(diff / 60) + ' 分钟前';
 if (diff < 86400) return Math.floor(diff / 3600) + ' 小时前';
 if (diff < 86400 * 7) return Math.floor(diff / 86400) + ' 天前';
 const p = n => String(n).padStart(2, '0');
 return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function fmtFull(t) {
 if (!t) return '';
 const d = new Date(String(t).replace(' ', 'T'));
 if (isNaN(d)) return t;
 const p = n => String(n).padStart(2, '0');
 return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function isOverdue(t) {
 if (!t) return false;
 const d = new Date(String(t).replace(' ', 'T'));
 return !isNaN(d) && d.getTime() < Date.now();
}
const AV_HUES = [221, 189, 160, 32, 0, 262, 330, 173];
function avatarHue(name) {
 let h = 0; for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) % 997;
 return AV_HUES[h % AV_HUES.length];
}
/**
 * 生成头像 HTML（size: 24/32/40/72/96）—— 色相由姓名决定，明暗跟随主题
 *
 * 2026-11-19 加缩略图：站长的头像原图 246KB，而顶栏只显示 32px ——
 * 每开一页都要拉这 246KB，全班 50 人一起用光这一张图就要传 12MB。
 * 现在 ≤96px 的一律用 -thumb.jpg（约 3KB），大图才用原图。
 * 缩略图由 tools/make_avatar_thumbs.js 生成，上传头像时也会顺带生成。
 *
 * ★★★★★ 2026-11-20 修存储型 XSS（渗透测试 F1，严重）
 *   原来的写法是把 URL 拼进内联 onerror 的 JS 单引号串：
 *     onerror="this.src='${esc(url)}'"
 *   esc() 会把 ' 转成 &#39;，看着安全；但浏览器解析 HTML 属性值时会**先把实体解码**
 *   再交给 JS 引擎，于是 &#39; 变回 '，直接跳出字符串 ——
 *   普通成员把 payload 存进自己的头像，站长一打开成员页就在**站长的会话里**执行了。
 *   （实测：等图片真的 404 之后，注入的代码确实执行了。）
 *
 *   esc() 没错，错在「用 HTML 转义去保护一段 JS 代码」。这两层编码不通用。
 *
 *   现在：HTML 里只放**纯数据**（data-av-src / data-av-initial），
 *   不拼任何 JS；加载失败由下面的委托监听统一处理。
 *   data 属性的值只经过 esc()，永远是字符串，不会被当成代码执行。
 */
function avatar(name, url, size = 40) {
  const s = `avatar-${size}`;
  const initial = esc((name || '?').slice(0, 1));
  if (url) {
    /* 小于等于 96 用缩略图；文件名以图片扩展名结尾才替换，避免误改带参数的地址 */
    let src = url;
    if (size <= 96 && /\.(jpe?g|png|webp)$/i.test(url)) {
      src = url.replace(/\.(jpe?g|png|webp)$/i, '-thumb.jpg');
    }
    /* 注意：这里没有 onerror，也没有任何拼进去的 JS */
    return `<img class="avatar ${s}" src="${esc(src)}" alt="${esc(name)}" loading="lazy" decoding="async" ` +
      `data-av-src="${esc(url)}" data-av-initial="${initial}" data-av-cls="${s}" data-av-hue="${avatarHue(name)}">`;
  }
  return `<div class="avatar ${s}" style="--av-h:${avatarHue(name)}">${initial}</div>`;
}

/*
  头像加载失败的处理（全站委托一次，不依赖任何内联脚本）
  缩略图不存在 → 退回原图；原图也没有 → 换成姓名首字色块。
  用捕获阶段（capture）是因为 error 事件不冒泡，普通 addEventListener 抓不到。
*/
(function bindAvatarFallback() {
  if (window.__avFallbackBound) return;
  window.__avFallbackBound = true;
  document.addEventListener('error', function (e) {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute('data-av-src')) return;

    const full = img.getAttribute('data-av-src');
    /* 第一步：缩略图失败 → 换原图（只换一次，别再触发自己） */
    if (!img.dataset.avRetried && full) {
      img.dataset.avRetried = '1';
      img.src = full;
      return;
    }
    /* 第二步：原图也失败 → 换成首字色块 */
    const div = document.createElement('div');
    div.className = img.getAttribute('data-av-cls') || 'avatar';
    div.style.setProperty('--av-h', img.getAttribute('data-av-hue') || '221');
    div.textContent = img.getAttribute('data-av-initial') || '?';
    img.replaceWith(div);
  }, true);
})();
function badgeRole(role) {
 if (role === 'superadmin') return '<span class="badge badge-accent">站长</span>';
 if (role === 'admin') return '<span class="badge badge-primary">管理员</span>';
 return '<span class="badge">普通成员</span>';
}

/* ------------------------------ Toast ------------------------------ */
function toast(msg, type = '') {
 let wrap = $('.toast-wrap');
 if (!wrap) { wrap = el('<div class="toast-wrap"></div>'); document.body.appendChild(wrap); }
 const t = el(`<div class="toast ${type}">${esc(msg)}</div>`);
 wrap.appendChild(t);
 setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 300); }, 2600);
}

/* =====================================================================
 自动草稿：一边打字一边存，误点别处也不会丢
 - 本机 localStorage 立即存（最快，断网也在）；
 - 登录状态下再防抖同步到自己的账号（换设备也在）；
 - 弹窗有内容时，点弹窗外 / 按 Esc 不再「闪退」，只提示怎么关。
 ===================================================================== */
function draftable(n) {
 if (!n || n.disabled || n.readOnly || n.hasAttribute('data-no-draft') || n.closest('[data-no-draft]')) return false;
 const t = (n.type || 'text').toLowerCase();
 return !['password', 'file', 'hidden', 'submit', 'button', 'reset', 'image'].includes(t);
}
function draftFieldId(n, i) {
 return n.id ? '#' + n.id : '@' + i + ':' + String(n.className || '').split(' ')[0];
}
function defaultSnapshot(root) {
 const out = {};
 $$('input, textarea, select', root).forEach((n, i) => {
 if (!draftable(n)) return;
 out[draftFieldId(n, i)] = (n.type === 'checkbox' || n.type === 'radio') ? !!n.checked : n.value;
 });
 return out;
}
function defaultRestore(root, snap) {
 $$('input, textarea, select', root).forEach((n, i) => {
 if (!draftable(n)) return;
 const k = draftFieldId(n, i);
 if (!Object.prototype.hasOwnProperty.call(snap, k)) return;
 const v = snap[k];
 if (n.type === 'checkbox' || n.type === 'radio') n.checked = !!v;
 else n.value = String(v ?? '');
 try { n.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) {}
 });
}

const Draft = {
 PREFIX: 'classsite:draft:v1:',
 SAVE_DELAY: 500,
 SYNC_DELAY: 1800,
 _syncTimers: {},
 _localTimers: {},
 owner() { return (ME && ME.id) ? 'u' + ME.id : 'anon'; },
 fullKey(k) { return this.PREFIX + this.owner() + ':' + k; },
 page() { return location.pathname.split('/').pop() || 'index.html'; },
 loadLocal(key) {
 try { return JSON.parse(localStorage.getItem(this.fullKey(key)) || 'null'); } catch (e) { return null; }
 },
 saveLocal(key, payload) {
 try { localStorage.setItem(this.fullKey(key), JSON.stringify({ t: Date.now(), ...payload })); } catch (e) {}
 },
 scheduleServer(key, payload) {
 clearTimeout(this._syncTimers[key]);
 this._syncTimers[key] = setTimeout(() => {
 if (!ME) return; // 没登录就只存本机
 API.put('/drafts', {
 key, title: payload.title || '未命名草稿', page: payload.page || this.page(), data: payload.data || {}
 }).catch(() => { /* 断网先留在本机，下次打开还在 */ });
 }, this.SYNC_DELAY);
 },
 save(key, payload) {
 this.saveLocal(key, payload);
 this.scheduleServer(key, payload);
 },
 clear(key) {
 try { localStorage.removeItem(this.fullKey(key)); } catch (e) {}
 clearTimeout(this._syncTimers[key]);
 clearTimeout(this._localTimers[key]);
 if (ME) API.del('/drafts/one', { key }).catch(() => {});
 },
 listLocal() {
 const out = [], p = this.PREFIX + this.owner() + ':';
 try {
 for (let i = 0; i < localStorage.length; i++) {
 const k = localStorage.key(i);
 if (!k || !k.startsWith(p)) continue;
 let o = {}; try { o = JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) {}
 out.push({ key: k.slice(p.length), title: o.title || '未命名草稿', page: o.page || '', t: o.t || 0, data: o.data || {} });
 }
 } catch (e) {}
 return out.sort((a, b) => b.t - a.t);
 },
 clearAllLocal() {
 const p = this.PREFIX + this.owner() + ':';
 try {
 for (let i = localStorage.length - 1; i >= 0; i--) {
 const k = localStorage.key(i);
 if (k && k.startsWith(p)) localStorage.removeItem(k);
 }
 } catch (e) {}
 },
 showRestoredBar(mask, key) {
 const body = $('.modal-body', mask);
 if (!body) return;
 const bar = el('<div class="draft-bar">已恢复上次没写完的内容 <button type="button" class="btn btn-sm btn-ghost" data-draft-reset>清空重来</button></div>');
 body.insertBefore(bar, body.firstChild);
 $('[data-draft-reset]', bar).onclick = () => {
 this.clear(key);
 $$('input, textarea, select', mask).forEach(n => {
 if (!draftable(n)) return;
 if (n.type === 'checkbox' || n.type === 'radio') n.checked = false;
 else n.value = '';
 });
 bar.remove();
 toast('草稿已清空', 'ok');
 };
 },
 bindModal(mask, key, title, opts = {}) {
 const collect = opts.collect || defaultSnapshot;
 const restore = opts.restore || defaultRestore;
 const snap = this.loadLocal(key);
 if (snap && snap.data && Object.keys(snap.data).length) {
 restore(mask, snap.data); // 监听还没挂，恢复不会触发一次多余的保存
 this.showRestoredBar(mask, key);
 }
 const onEdit = () => {
 clearTimeout(this._localTimers[key]);
 this._localTimers[key] = setTimeout(() => {
 this.save(key, { title, page: this.page(), data: collect(mask) });
 }, this.SAVE_DELAY);
 };
 mask.addEventListener('input', onEdit, true);
 mask.addEventListener('change', onEdit, true);
 },
 bindElement(n, key, title, doRestore = true) {
 if (!n || n.dataset.draftBound) return;
 n.dataset.draftBound = '1';
 if (doRestore) {
 const snap = this.loadLocal(key);
 if (snap && snap.data && snap.data.v && !n.value) n.value = String(snap.data.v);
 }
 n.addEventListener('input', () => {
 clearTimeout(this._localTimers[key]);
 this._localTimers[key] = setTimeout(() => {
 this.save(key, { title, page: this.page(), data: { v: n.value } });
 }, this.SAVE_DELAY);
 });
 },
 initPage() {
 const page = this.page();
 const scan = () => {
 $$('textarea').forEach((n, i) => {
 if (!draftable(n) || n.closest('.modal-mask') || n.dataset.draftBound) return;
 const label = (n.id || n.getAttribute('placeholder') || '#' + i).slice(0, 60);
 this.bindElement(n, page + '|输入框|' + label, page + ' · 正在写的内容');
 });
 };
 scan();
 setTimeout(scan, 400); // 有些页面是 initLayout 之后才把内容渲染出来
 setTimeout(scan, 1500);
 // 之后动态生成的输入框（评论区等）：第一次输入时补绑，不覆盖已有内容
 document.addEventListener('input', e => {
 const n = e.target;
 if (!n || n.tagName !== 'TEXTAREA' || !draftable(n) || n.closest('.modal-mask') || n.dataset.draftBound) return;
 const label = (n.id || n.getAttribute('placeholder') || '动态输入框').slice(0, 60);
 this.bindElement(n, page + '|输入框|' + label, page + ' · 正在写的内容', false);
 }, true);
 },
 _flashAt: 0,
 flash(mask) {
 const m = $('.modal', mask);
 if (m) {
 m.classList.remove('modal-nudge');
 void m.offsetWidth;
 m.classList.add('modal-nudge');
 setTimeout(() => m.classList.remove('modal-nudge'), 450);
 }
 if (Date.now() - this._flashAt > 2500) {
 this._flashAt = Date.now();
 toast('写的东西已自动存好；关闭请点右上角 × 或「取消」', '');
 }
 }
};

/* 静态资源离线兜底：有网永远拿最新，只有连不上时才用本机存过的那份 */
if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
 window.addEventListener('load', () => {
 navigator.serviceWorker.register('/sw.js').catch(() => { /* 不支持就当没有，不影响正常使用 */ });
 });
}

/* ------------------------------ 弹窗 ------------------------------ */
/**
 * @param opts.draft 'auto'（默认，有可编辑字段就开草稿）/ true / false
 * @param opts.draftKey / draftTitle / draftId 区分「编辑 A」和「编辑 B」，别串草稿
 * @param opts.collect / opts.restore 自定义草稿内容（如开发区动态文件行）
 */
function openModal(html, { onClose, draft = 'auto', draftKey, draftTitle, draftId, collect, restore } = {}) {
 // 这里只套遮罩层，不要再套一层 <div class="modal">：
 // 所有调用方传进来的都是 modalHtml() 的结果，本身已经是一个 .modal 了。
 // 以前多套一层会出现两个 .modal（外 560px 套住内 820px），
 // 结果 .modal-lg 的最大宽度从来没生效过，边框和阴影也叠了两遍。
 const mask = el(`<div class="modal-mask show">${html}</div>`);
 document.body.appendChild(mask);
 document.body.style.overflow = 'hidden';

 const fields = $$('input, textarea, select', mask).filter(draftable);
 const draftOn = draft === true || (draft === 'auto' && fields.length > 0);
 const title = draftTitle || (($('.modal-head h3', mask) || {}).textContent || '弹窗').trim().slice(0, 100);
 const key = draftKey || (Draft.page() + '|' + title + '|' + (draftId || ''));
 let savedAt = 0;

 if (draftOn) Draft.bindModal(mask, key, title, { collect, restore });
 // 点了「保存 / 创建 / 发布」且随后弹窗被关掉 ⇒ 视为提交成功，草稿可以清了；
 // 保存失败时页面不会关弹窗，草稿就一直留着。
 mask.addEventListener('click', e => {
 const b = e.target.closest && e.target.closest('.modal-foot .btn, .modal-foot a.btn');
 if (!b || b.hasAttribute('data-close') || /取消|关闭|知道了|返回/.test(b.textContent || '')) return;
 savedAt = Date.now();
 }, true);

 function close() {
 if (draftOn && savedAt && Date.now() - savedAt < 5000) Draft.clear(key);
 else if (draftOn) {
 // 退出时把最后一笔立刻落盘，别依赖防抖
 clearTimeout(Draft._localTimers[key]);
 Draft.save(key, { title, page: Draft.page(), data: (collect || defaultSnapshot)(mask) });
 }
 mask.remove(); document.body.style.overflow = '';
 document.removeEventListener('keydown', onKey);
 if (onClose) onClose();
 }
 function closeByAccident() {
 if (draftOn) { Draft.flash(mask); return; } // 有内容：不关，只提示
 close();
 }
 mask.addEventListener('click', e => { if (e.target === mask) closeByAccident(); });
 function onKey(e) { if (e.key === 'Escape') closeByAccident(); }
 document.addEventListener('keydown', onKey);
 mask.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', close));

 return {
 el: mask, close, draftKey: draftOn ? key : null,
 clearDraft() { if (draftOn) Draft.clear(key); }
 };
}
function modalHtml({ title, body, foot = '', size = '' }) {
 return `<div class="modal ${size}">
 <div class="modal-head"><h3>${title}</h3><button class="modal-close" data-close>&times;</button></div>
 <div class="modal-body">${body}</div>
 ${foot ? `<div class="modal-foot">${foot}</div>` : ''}
 </div>`;
}
function confirmDialog(msg, { title = '确认操作', okText = '确定', danger = false } = {}) {
 return new Promise(resolve => {
 const m = openModal(modalHtml({
 title,
 body: `<p class="mb-0">${esc(msg)}</p>`,
 foot: `<button class="btn" data-close>取消</button>
 <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="__ok">${esc(okText)}</button>`
 }), { onClose: () => resolve(false) });
 $('#__ok', m.el).addEventListener('click', () => { resolve(true); m.close(); });
 });
}

/* ------------------------------ 布局 ------------------------------ */
/**
 * 导航（2026-11-11 重做）
 * ============================================================================
 * 用户报的三个问题，全在这里解决：
 * 1. 点完导航跳回页面开头 —— 原因是整页跳转，浏览器把滚动位置归零。
 * 现在每页跳转前把纵向滚动位置和导航横向位置存进 sessionStorage，新页面加载后还原。
 * 2. 后面的链接被挤出屏幕，要拖横向滚动条才找得到 —— 导航按「组」归类，
 * 组与组之间有分隔；并且允许站长隐藏不用的项（隐藏项不再占位置）。
 * 3. 想让导航更清晰 —— 加 emoji 图标 + 分组 + 当前页高亮加粗下划线。
 *
 * 自定义：站长在「导航设置」里勾选显示哪些、调顺序，存在 site_nav 设置里（全站生效）。
 * 普通同学也能自己调整（只影响自己这台机器），存在 localStorage。
 */
const NAV_ITEMS = [
 // group 只用于视觉分组，不影响权限
 { href: 'index.html', label: '首页', key: 'home', group: '' },
 { href: 'notices.html', label: '通知', key: 'notices', group: '班务' },
 { href: 'todos.html', label: '代办', key: 'todos', group: '班务' },
 /* 2026-11-20：「在校」板块（campus.html）已按站长要求下线。
    说是用处不大 —— 平时没人主动报在校/离校，反而多一个要维护的东西。
    页面文件保留在 _下线归档/ 里，将来想恢复直接搬回来 + 把这行取消注释即可。 */
 { href: 'teambuilding.html', label: '活动', key: 'teambuilding', group: '班务' },
 { href: 'league.html', label: '团建', key: 'league', group: '班务' },
 { href: 'forum.html', label: '论坛', key: 'forum', group: '交流' },
 { href: 'helps.html', label: '悬赏', key: 'helps', group: '交流' },
 { href: 'works.html', label: '作品', key: 'works', group: '交流' },
 { href: 'gallery.html', label: '风采', key: 'gallery', group: '交流' },
 { href: 'resources.html', label: '资料', key: 'resources', group: '学习' },
 { href: 'exam.html', label: '考试', key: 'exam', group: '学习' },
 { href: 'links.html', label: '链接', key: 'links', group: '学习' },
 { href: 'dev.html', label: '开发区', key: 'dev', group: '学习' },
 { href: 'fun.html', label: '休闲', key: 'fun', group: '其他' },
 { href: 'identity.html', label: '班徽', key: 'identity', group: '其他' },
 { href: 'members.html', label: '成员', key: 'members', group: '其他' },
 { href: 'feedback.html', label: '意见箱', key: 'feedback', group: '其他' }
];

const NAV_LS_KEY = 'classsite:nav-pref'; // 本机偏好（普通同学）
const NAV_SCROLL_KEY = 'classsite:nav-scroll'; // 导航横向位置

/** 读本机导航偏好：{ hidden: [key...], order: [key...] } */
function navPref() {
 try {
 const j = JSON.parse(localStorage.getItem(NAV_LS_KEY) || '{}');
 return { hidden: Array.isArray(j.hidden) ? j.hidden : [], order: Array.isArray(j.order) ? j.order : [] };
 } catch (e) { return { hidden: [], order: [] }; }
}
function saveNavPref(p) {
 try { localStorage.setItem(NAV_LS_KEY, JSON.stringify(p)); } catch (e) {}
}

/**
 * 算出当前这台机器该显示哪些导航项：
 * 站点级设置（站长）→ 本机偏好（覆盖站点级，只影响自己）
 * 都保证「首页」永远在第一位、不能被隐藏——不然自己都回不去。
 */
function navResolved() {
 const siteHidden = String(SETTINGS.nav_hidden || '').split(',').filter(Boolean);
 const siteOrder = String(SETTINGS.nav_order || '').split(',').filter(Boolean);
 const local = navPref();
 const hidden = new Set([...siteHidden, ...local.hidden].filter(k => k !== 'home'));
 const orderIdx = kk => {
 const o = local.order.length ? local.order : siteOrder;
 const i = o.indexOf(kk);
 return i < 0 ? 999 : i;
 };
 return NAV_ITEMS
 .filter(i => !hidden.has(i.key))
 .slice()
 .sort((a, b) => {
 if (a.key === 'home') return -1;
 if (b.key === 'home') return 1;
 return orderIdx(a.key) - orderIdx(b.key);
 });
}

/* ---------------------------- 自定义导航 ---------------------------- */
/**
 * 站长改的是"全站默认"（存进站点设置，所有人生效），
 * 普通同学改的是"只我这台机器"（存 localStorage）。
 * 首页永远显示、不能隐藏——不然点到别的页就回不来了。
 */
function openNavCustom(activeKey) {
 const isAdmin = ME && (ME.role === 'admin' || ME.role === 'superadmin');
 const siteHidden = String(SETTINGS.nav_hidden || '').split(',').filter(Boolean);
 const local = navPref();
 // 编辑的是"当前这一层"的偏好：站长编辑站点级，其他人编辑本机
 const cur = isAdmin
 ? { hidden: siteHidden.slice(), order: String(SETTINGS.nav_order || '').split(',').filter(Boolean) }
 : { hidden: local.hidden.slice(), order: local.order.slice() };
 const hiddenSet = new Set(cur.hidden);

 // 拖动排序：先按当前 order 排好，没在 order 里的按默认顺序接在后面
 const orderIdx = kk => { const i = cur.order.indexOf(kk); return i < 0 ? 999 : i; };
 const list = NAV_ITEMS.slice().sort((a, b) => (a.key === 'home' ? -1 : b.key === 'home' ? 1 : orderIdx(a.key) - orderIdx(b.key)));

 let work = list.map(i => ({ ...i, on: !hiddenSet.has(i.key) || i.key === 'home' }));

 const m = openModal(modalHtml({
 title: '自定义导航',
 size: 'modal-lg',
 body: `
 <div class="hint mb-10">
 ${isAdmin ? '你是站长，这里改的是<b>全站默认</b>，所有人都会看到。' : '这里改的是<b>你自己这台机器</b>，不影响别人。'}
 首页不能隐藏（不然回不来）。
 </div>
 <div id="navCfgList"></div>`,
 foot: `<button class="btn" id="resetNav">恢复默认</button>
 <button class="btn" data-close>取消</button>
 <button class="btn btn-primary" id="saveNav">保存</button>`
 }));

 function renderCfg() {
 $('#navCfgList', m.el).innerHTML = work.map((i, idx) => `
 <div class="flex items-center gap-10" data-idx="${idx}"
 style="padding:8px 10px;border-radius:2px;margin-bottom:6px;background:var(--surface-2)">
 <input type="checkbox" ${i.on ? 'checked' : ''} ${i.key === 'home' ? 'disabled' : ''} data-on="${idx}">
 <span class="cfg-label" style="flex:1;font-weight:600">${esc(i.label)}</span>
 <span class="muted small">${esc(i.group || '')}</span>
 <button class="btn btn-sm" data-up="${idx}" ${idx === 0 ? 'disabled' : ''}>↑</button>
 <button class="btn btn-sm" data-down="${idx}" ${idx === work.length - 1 ? 'disabled' : ''}>↓</button>
 </div>`).join('');
 $$('[data-on]', m.el).forEach(cb => cb.onchange = () => { work[+cb.dataset.on].on = cb.checked; });
 $$('[data-up]', m.el).forEach(b => b.onclick = () => {
 const i = +b.dataset.up; if (i === 0) return;
 [work[i - 1], work[i]] = [work[i], work[i - 1]]; renderCfg();
 });
 $$('[data-down]', m.el).forEach(b => b.onclick = () => {
 const i = +b.dataset.down; if (i >= work.length - 1) return;
 [work[i + 1], work[i]] = [work[i], work[i + 1]]; renderCfg();
 });
 }
 renderCfg();

 $('#resetNav', m.el).onclick = () => {
 work = NAV_ITEMS.map(i => ({ ...i, on: true }));
 work.sort((a, b) => (a.key === 'home' ? -1 : b.key === 'home' ? 1 : 0));
 renderCfg();
 };

 $('#saveNav', m.el).onclick = async () => {
 const hideKeys = work.filter(i => !i.on && i.key !== 'home').map(i => i.key);
 const orderKeys = work.map(i => i.key);
 if (isAdmin) {
 try {
 await API.put('/admin/settings', { nav_hidden: hideKeys.join(','), nav_order: orderKeys.join(',') });
 SETTINGS.nav_hidden = hideKeys.join(',');
 SETTINGS.nav_order = orderKeys.join(',');
 toast('已保存，全站生效', 'ok');
 m.close();
 setTimeout(() => location.reload(), 400);
 return;
 } catch (e) { return toast(e.message, 'err'); }
 }
 saveNavPref({ hidden: hideKeys, order: orderKeys });
 toast('已保存，只影响这台机器', 'ok');
 m.close();
 setTimeout(() => location.reload(), 300);
 };
}

async function initLayout(activeKey, { requireAuth = true } = {}) {
 // 拉取当前用户与站点设置
 try {
 const s = await API.get('/site');
 SETTINGS = s.settings || {};
 /*
   2026-11-22：/api/site 把一个解析好的 heroDaily 数组单独放在顶层（不在 settings 里），
   因为 settings 里存的是字符串，每个页面各自 JSON.parse 容易漏 try/catch。
   这里挂回 SETTINGS 上，页面统一从 SETTINGS.heroDaily 取。
 */
 if (Array.isArray(s.heroDaily)) SETTINGS.heroDaily = s.heroDaily;
 ME = s.user || null;
 if (s.user) Theme.hydrate(s.user); // 账号里保存的偏好（仅当本机没设置过时生效）
 } catch (e) { /* ignore */ }
 if (requireAuth && !ME) {
 location.href = 'login.html?redirect=' + encodeURIComponent(location.pathname.split('/').pop() + location.search);
 return { me: null, settings: SETTINGS };
 }
 if (ME) { // 补全用户资料
 try { const r = await API.get('/auth/me'); if (r.user) { ME = r.user; Theme.hydrate(ME); } } catch (e) {}
 }
 document.title = (document.title ? document.title + ' · ' : '') + (SETTINGS.site_name || '班级空间');

 // 按分组渲染：组与组之间加一条竖线，让一眼能看出"这块是班务、那块是交流"
 const shown = navResolved();
 let lastGroup = null;
 const links = shown.map(i => {
 const sep = (i.group && i.group !== lastGroup) ? `<span class="nav-sep" aria-hidden="true"></span>` : '';
 lastGroup = i.group;
 const active = i.key === activeKey;
 return `${sep}<a class="nav-link ${active ? 'active' : ''}" href="${esc(i.href)}" data-navkey="${esc(i.key)}"
 ${active ? 'aria-current="page"' : ''}>${esc(i.label)}</a>`;
 }).join('');
 const adminLink = (ME && (ME.role === 'admin' || ME.role === 'superadmin'))
 ? `<span class="nav-sep"></span><a class="nav-link ${activeKey === 'admin' ? 'active' : ''}" href="admin.html">管理</a>` : '';

 const right = `
 <button class="icon-btn text" id="navCustomBtn" title="自定义导航" aria-label="自定义导航">导航</button>
 <button class="icon-btn" id="themeBtn" title="切换明暗主题" aria-label="切换明暗主题">${Theme.isDark() ? '☀' : '☾'}</button>
 ${ME
 ? `<div class="nav-user" id="navUser" title="${esc(ME.name)}">
 ${avatar(ME.name, ME.avatar, 32)}
 <span class="nav-username">${esc(ME.name)}</span>
 </div>`
 : `<a class="btn btn-primary btn-sm" href="login.html">登录</a>`}`;

 const header = el(`<header class="site-header">
 <nav class="nav">
 <a class="nav-brand" href="index.html" title="${esc(SETTINGS.site_name || '班级空间')}"><span class="nav-logo">班</span>
 <span>示例班级</span></a>
 <button class="nav-burger" id="navBurger" aria-label="展开导航">☰</button>
 <div class="nav-links" id="navLinks">${links}${adminLink}
 <a class="nav-link nav-custom-in-menu" href="#" id="navCustomInMenu">自定义导航</a></div>
 <div class="nav-right">${right}</div>
 </nav>
 </header>`);
 document.body.insertBefore(header, document.body.firstChild);

 const navLinks = $('#navLinks');

 /* ---------- 解决"点完导航跳回页面开头" ---------- */
 // 整页跳转必然把滚动位置归零，所以在跳之前把位置存起来，新页面加载后还原。
 // 导航条的横向位置也一起存，这样从"常用链接"点回来时，它还停在原来的位置。
 try {
 const saved = JSON.parse(sessionStorage.getItem(NAV_SCROLL_KEY) || '{}');
 if (saved.y && location.pathname.split('/').pop() === saved.page) {
 // 同一页（刷新/回到同一页）才还原纵向位置，换页面就老老实实从顶部开始。
 // 2026-11-11 修：页面内容大多是异步渲染的，刚加载时高度不够，
 // 只滚一次会被浏览器压到当时的最大高度（实测 900 只回到 266），看着还是"跳回去了"。
 // 所以要反复补滚到真正到位；用户一有滚动动作就立刻停手，别把人往回拽。
 let tries = 0, stopped = false;
 const stop = () => { stopped = true; };
 ['wheel', 'touchstart', 'keydown'].forEach(ev =>
 window.addEventListener(ev, stop, { once: true, passive: true }));
 const restore = () => {
 if (stopped) return;
 window.scrollTo(0, saved.y);
 if (++tries < 16 && Math.abs(window.scrollY - saved.y) > 2) {
 setTimeout(() => requestAnimationFrame(restore), 90);
 }
 };
 requestAnimationFrame(restore);
 }
 if (saved.x && navLinks) requestAnimationFrame(() => { navLinks.scrollLeft = saved.x; });
 } catch (e) {}

 navLinks?.addEventListener('click', e => {
 const a = e.target.closest('a');
 if (!a) return;
 try {
 sessionStorage.setItem(NAV_SCROLL_KEY, JSON.stringify({
 page: location.pathname.split('/').pop(),
 y: window.scrollY || 0,
 x: navLinks.scrollLeft || 0
 }));
 } catch (e) {}
 navLinks.classList.remove('open');
 });

 $('#navCustomBtn')?.addEventListener('click', e => {
 e.preventDefault(); e.stopPropagation();
 openNavCustom(activeKey);
 });
 $('#navCustomInMenu')?.addEventListener('click', e => {
 e.preventDefault(); e.stopPropagation();
 navLinks.classList.remove('open');
 openNavCustom(activeKey);
 });
 $('#navBurger')?.addEventListener('click', e => {
 e.stopPropagation();
 navLinks?.classList.toggle('open');
 });
 // 移动端：点菜单里的链接 / 点页面空白 / 按 Esc 都自动收起菜单
 navLinks?.addEventListener('click', e => { if (e.target.closest('a')) navLinks.classList.remove('open'); });
 document.addEventListener('click', e => {
 if (!navLinks?.classList.contains('open')) return;
 if (e.target.closest('#navLinks') || e.target.closest('#navBurger')) return;
 navLinks.classList.remove('open');
 });
 document.addEventListener('keydown', e => { if (e.key === 'Escape') navLinks?.classList.remove('open'); });
 $('#navUser')?.addEventListener('click', () => userMenu());
 $('#themeBtn')?.addEventListener('click', () => {
 const next = Theme.isDark() ? 'light' : 'dark';
 Theme.set({ theme: next });
 $('#themeBtn').textContent = Theme.isDark() ? '☀' : '☾';
 if (ME) API.put('/auth/preferences', { theme: next }).catch(() => {});
 });

 // 管理员：意见箱待处理数量小红点
 if (ME && (ME.role === 'admin' || ME.role === 'superadmin')) {
 API.get('/feedback/stats').then(r => {
 if (r && r.pending > 0) {
 const a = document.querySelector('.nav-link[href="feedback.html"]');
 if (a) a.insertAdjacentHTML('beforeend', `<span class="nav-dot">${r.pending}</span>`);
 }
 }).catch(() => {});
 }

 // 页脚（2026-11-23：原来两行 —— 全称一行、副题一行，两行都含"本班"，重复。
 // 并成一行全称 + 年份，校名只在页脚出现这一次）
 const footer = el(`<footer class="site-footer">
 <b>${esc(SETTINGS.site_name || '班级空间')}</b>
 &nbsp;&copy;&nbsp; ${new Date().getFullYear()}
 </footer>`);
 document.body.appendChild(footer);
 if (ME) { try { localStorage.setItem(CacheBox.OWNER_KEY, ME.name); } catch (e) {} }
 Draft.initPage(); // 页面里的输入框也自动存草稿
 initReminders(); // 登录状态下，每个页面都挂上倒计时提醒

 // 从草稿箱点「继续写」过来：直接帮他把原来的弹窗打开，内容会自动恢复
 const draftParam = param('draft');
 if (draftParam) {
 setTimeout(() => {
 const btn = $('[data-draft-open]');
 if (btn) { btn.click(); toast('草稿已恢复，接着写吧', 'ok'); }
 else toast('草稿还在，点页面上的「新建 / 发布」按钮就能接着写', 'ok');
 }, 550);
 }
 return { me: ME, settings: SETTINGS };
}

function userMenu() {
 const m = openModal(modalHtml({
 title: '账号',
 body: `
 <div class="flex items-center gap-16 mb-16">
 ${avatar(ME.name, ME.avatar, 72)}
 <div>
 <div class="bold" style="font-size:1.1rem">${esc(ME.name)} ${badgeRole(ME.role)}</div>
 <div class="muted small">学号：${esc(ME.student_id)}</div>
 </div>
 </div>
 <div class="grid gap-10">
 <a class="btn btn-block" href="profile.html?id=${ME.id}">我的主页</a>
 <a class="btn btn-block" href="profile.html?id=${ME.id}&edit=1">编辑资料</a>
 <button class="btn btn-block" id="__pref">个性化外观</button>
 <a class="btn btn-block" href="drafts.html">我的草稿箱</a>
 ${(ME.role === 'admin' || ME.role === 'superadmin') ? '<a class="btn btn-block" href="admin.html">管理后台</a>' : ''}
 <button class="btn btn-block btn-danger" id="__logout">退出登录</button>
 </div>`
 }));
 $('#__pref', m.el).addEventListener('click', () => { m.close(); openPreferences(); });
 $('#__logout', m.el).addEventListener('click', async () => {
 await API.post('/auth/logout');
 CacheBox.clearAll(); // 换人用同一台电脑，不留下上一个人的页面内容
 location.href = 'login.html';
 });
}

/* ------------------------------ 个性化外观 ------------------------------ */
const ACCENT_META = {
 blue: { label: '靛蓝' }, violet: { label: '紫罗兰' },
 teal: { label: '青碧' }, rose: { label: '绯樱' }, amber: { label: '琥珀' }
};
const THEME_META = {
 auto: { label: '跟随系统' },
 light: { label: '浅色' },
 dark: { label: '深色' }
};

function openPreferences() {
 const cur = Theme.get();
 const curFx = (ME && ME.click_effects) || '';
 const curRemind = !(ME && ME.remind_enabled === 0);
 const m = openModal(modalHtml({
 title: '个性化外观',
 body: `
 <div class="pref-section">
 <div class="pref-label">明暗主题</div>
 <div class="pref-options" id="pfTheme">
 ${Theme.THEMES.map(t => `<button class="pref-opt ${cur.theme === t ? 'on' : ''}" data-theme="${t}">${THEME_META[t].label}</button>`).join('')}
 </div>
 </div>
 <div class="pref-section">
 <div class="pref-label">主题强调色</div>
 <div class="pref-swatches" id="pfAccent">
 ${Theme.ACCENTS.map(a => `<button class="pref-swatch ${cur.accent === a ? 'on' : ''}"
 data-accent="${a}" title="${ACCENT_META[a].label}" aria-label="${ACCENT_META[a].label}">${cur.accent === a ? '✓' : ''}</button>`).join('')}
 </div>
 </div>
 <div class="pref-section">
 <div class="pref-label">界面密度</div>
 <div class="pref-options" id="pfDensity">
 <button class="pref-opt ${cur.density === 'comfortable' ? 'on' : ''}" data-density="comfortable">舒适</button>
 <button class="pref-opt ${cur.density === 'compact' ? 'on' : ''}" data-density="compact">紧凑</button>
 </div>
 </div>
 <div class="pref-section">
 <div class="pref-label">点击特效</div>
 <div class="pref-options" id="pfFx">
 <button class="pref-opt ${curFx === '' ? 'on' : ''}" data-fx="">跟随班级</button>
 <button class="pref-opt ${curFx === 'on' ? 'on' : ''}" data-fx="on">开启</button>
 <button class="pref-opt ${curFx === 'off' ? 'on' : ''}" data-fx="off">关闭</button>
 </div>
 <div class="hint mt-6">开启后点击页面会有水波纹；「跟随班级」听班委在站点设置里的统一开关。默认关闭。</div>
 </div>
 <div class="pref-section">
 <div class="pref-label">倒计时提醒</div>
 <div class="pref-options" id="pfRemind">
 <button class="pref-opt ${curRemind ? 'on' : ''}" data-remind="1">开启</button>
 <button class="pref-opt ${!curRemind ? 'on' : ''}" data-remind="0">关闭</button>
 </div>
 <div class="hint mt-6">代办快到点时弹窗提醒；你已经忽略的、已经打勾完成的不提醒。关掉后右下角的提醒按钮也会消失。</div>
 </div>
 <div class="pref-section">
 <div class="pref-label">本机缓存 / 断网也能看</div>
 <div class="hint" id="cacheStat">正在统计…</div>
 <div class="mt-10"><button class="btn btn-sm" id="__cacheClear">清除本机缓存</button></div>
 <div class="hint mt-6">网站会把看过的通知、代办、相册等在这台电脑上留一份，按账号分开存，换人登录不会串。有网时永远显示最新内容，只有连不上时才用存的那份。这里只存「看」的内容，不存密码。</div>
 </div>
 <div class="pref-section mb-0">
 <div class="pref-label">实时预览</div>
 <div class="pref-preview">
 <div class="pv-card">
 <div class="pv-title">班级风采</div>
 <div class="pv-sub">148 张照片 · 按活动分类</div>
 <span class="pv-btn">查看全部</span>
 </div>
 </div>
 </div>
 <div class="hint mt-16">偏好会立即生效；登录状态下同时保存到你的账号，换设备也能保持一致。</div>`,
 foot: `<button class="btn" data-close>关闭</button>`
 }));

 const sync = (patch) => {
 const next = Theme.set(patch);
 if (ME) API.put('/auth/preferences', patch).catch(() => {});
 // 刷新面板选中态
 $$('#pfTheme .pref-opt', m.el).forEach(b => b.classList.toggle('on', b.dataset.theme === next.theme));
 $$('#pfAccent .pref-swatch', m.el).forEach(b => {
 const on = b.dataset.accent === next.accent;
 b.classList.toggle('on', on);
 b.textContent = on ? '✓' : '';
 });
 $$('#pfDensity .pref-opt', m.el).forEach(b => b.classList.toggle('on', b.dataset.density === next.density));
 const tb = $('#themeBtn');
 if (tb) tb.textContent = Theme.isDark() ? '☀' : '☾';
 };

 const refreshCacheStat = () => {
 const s = CacheBox.stats();
 const elm = $('#cacheStat', m.el);
 if (elm) elm.textContent = `已在这台电脑存 ${s.count} 份页面内容，约 ${(s.bytes / 1024).toFixed(0)} KB。`;
 };
 refreshCacheStat();
 $('#__cacheClear', m.el).onclick = () => {
 const n = CacheBox.clearAll();
 refreshCacheStat();
 toast('已清除 ' + n + ' 份本机缓存，下次打开会重新下载', 'ok');
 };

 $$('#pfTheme .pref-opt', m.el).forEach(b => b.onclick = () => sync({ theme: b.dataset.theme }));
 $$('#pfAccent .pref-swatch', m.el).forEach(b => b.onclick = () => sync({ accent: b.dataset.accent }));
 $$('#pfDensity .pref-opt', m.el).forEach(b => b.onclick = () => sync({ density: b.dataset.density }));

 $$('#pfFx .pref-opt', m.el).forEach(b => b.onclick = async () => {
 $$('#pfFx .pref-opt', m.el).forEach(x => x.classList.toggle('on', x === b));
 if (!ME) return toast('登录后才能保存这个设置', 'err');
 ME.click_effects = b.dataset.fx;
 try {
 await API.put('/auth/preferences', { click_effects: b.dataset.fx });
 if (effectsOn()) previewEffects(); // 立刻试一下，别让同学不知道开了没
 toast('点击特效已保存', 'ok');
 } catch (e) { toast(e.message, 'err'); }
 });
 $$('#pfRemind .pref-opt', m.el).forEach(b => b.onclick = async () => {
 $$('#pfRemind .pref-opt', m.el).forEach(x => x.classList.toggle('on', x === b));
 if (!ME) return toast('登录后才能保存这个设置', 'err');
 ME.remind_enabled = b.dataset.remind === '1' ? 1 : 0;
 try {
 await API.put('/auth/preferences', { remind_enabled: ME.remind_enabled });
 refreshReminders();
 toast(ME.remind_enabled ? '倒计时提醒已开启' : '倒计时提醒已关闭', 'ok');
 } catch (e) { toast(e.message, 'err'); }
 });
}

/* ------------------------------ 通用小组件 ------------------------------ */
function emptyState(text = '这里还什么都没有') {
 // 不再画大 emoji；一条短横线 + 一句实话，页面安静一点
 return `<div class="empty"><span class="empty-rule" aria-hidden="true"></span>${esc(text)}</div>`;
}
function loadingState(text = '加载中…') {
 return `<div class="loading"><div class="spinner"></div>${esc(text)}</div>`;
}
function statusBadge(status) {
 const map = { approved: ['已发布', 'badge-success'], pending: ['待审核', 'badge-warn'], banned: ['已封禁', 'badge-accent'], published: ['已发布', 'badge-success'], hidden: ['已隐藏', 'badge'] };
 const [t, c] = map[status] || [status, 'badge'];
 return `<span class="badge ${c}">${t}</span>`;
}
/** 拼接 query */
function qs(obj) {
 const p = new URLSearchParams();
 for (const [k, v] of Object.entries(obj || {})) if (v !== undefined && v !== null && v !== '') p.set(k, v);
 const s = p.toString(); return s ? '?' + s : '';
}
function param(name) { return new URLSearchParams(location.search).get(name); }
function isAdmin() { return ME && (ME.role === 'admin' || ME.role === 'superadmin'); }
function isSuper() { return ME && ME.role === 'superadmin'; }

/* =====================================================================
 点击特效
 开关优先级：我自己在「个性化外观」里选的 > 班委在「站点设置」里定的全站默认
 ===================================================================== */
let _fxLast = 0;

function effectsOn() {
 const p = ME && ME.click_effects;
 if (p === 'on') return true;
 if (p === 'off') return false;
 return !!(SETTINGS && SETTINGS.click_effects === 'on');
}
function previewEffects() {
 spawnClickFx({
 clientX: Math.round(window.innerWidth / 2), clientY: Math.round(window.innerHeight / 2), target: null
 });
}
function spawnClickFx(e) {
 if (!effectsOn()) return;
 if (e.button !== undefined && e.button !== 0) return;
 if (e.target && e.target.closest && e.target.closest('[data-no-fx]')) return;
 if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
 const now = Date.now();
 if (now - _fxLast < 110) return;
 _fxLast = now;
 const x = e.clientX, y = e.clientY;
 if (typeof x !== 'number' || typeof y !== 'number') return;

 // 只留一圈很淡的水波纹，不再往外蹦 emoji 小星星
 const ring = document.createElement('span');
 ring.className = 'fx-ring';
 ring.style.left = x + 'px'; ring.style.top = y + 'px';
 document.body.appendChild(ring);
 setTimeout(() => ring.remove(), 750);
}
document.addEventListener('pointerdown', spawnClickFx, { passive: true });

/* =====================================================================
 倒计时提醒
 数据源：GET /api/todos/reminders（已经排除完成 / 忽略 / 陈年逾期）
 前台：页面内弹窗 + 右下角悬浮按钮；后台标签页：浏览器系统通知
 ===================================================================== */
const RM_FIRED = 'classsite:remind-fired';
let _rmItems = [], _rmTimer = null, _rmPanel = null, _rmPopup = null, _rmTick = 0;

function remindEnabled() {
 if (ME && ME.remind_enabled === 0) return false;
 try { return localStorage.getItem('classsite:remind-snooze') !== '1'; } catch (e) { return true; }
}
function rmFired() {
 try { return JSON.parse(sessionStorage.getItem(RM_FIRED) || '{}') || {}; } catch (e) { return {}; }
}
function rmMark(k) {
 const o = rmFired(); o[k] = 1;
 try { sessionStorage.setItem(RM_FIRED, JSON.stringify(o)); } catch (e) { /* 隐私模式忽略 */ }
}
function rmHas(k) { return !!rmFired()[k]; }

function fmtCountdown(ts) {
 const d = ts - Date.now(), a = Math.abs(d);
 const h = Math.floor(a / 3600000), m = Math.floor((a % 3600000) / 60000);
 const txt = h >= 24 ? Math.floor(h / 24) + ' 天 ' + (h % 24) + ' 小时'
 : (h ? h + ' 小时 ' + m + ' 分' : Math.max(m, 1) + ' 分钟');
 return d >= 0 ? '还有 ' + txt : '已超时 ' + txt;
}
function notifGranted() {
 return typeof Notification !== 'undefined' && Notification.permission === 'granted';
}
function sendNotification(title, body, tag) {
 if (!notifGranted()) return false;
 try { new Notification(title, { body, tag, icon: '/favicon.svg' }); return true; }
 catch (e) { return false; }
}

/** 重新拉一次待办；页面上的忽略 / 完成 / 发布动作之后也会调它 */
async function refreshReminders() {
 if (!ME) { _rmItems = []; return; }
 if (!remindEnabled()) { _rmItems = []; renderRemindFab(); renderRemindPanel(); return; }
 try {
 const r = await API.get('/todos/reminders');
 _rmItems = r.items || [];
 } catch (e) { /* 断网就先留着上次的结果，别把提醒按钮闪没了 */ }
 renderRemindFab(); renderRemindPanel(); maybePopupReminder();
}

function renderRemindFab() {
 const fab = $('#remindFab');
 if (!ME || !remindEnabled() || !_rmItems.length) { if (fab) fab.remove(); return; }
 const soon = _rmItems.filter(x => x.due_ts - Date.now() <= 3600000).length;
 let b = fab;
 if (!b) {
 b = el('<button type="button" class="btn" id="remindFab" title="查看倒计时提醒"></button>');
 b.onclick = openRemindPanel;
 document.body.appendChild(b);
 }
 b.classList.toggle('soon', soon > 0);
 b.classList.toggle('btn-primary', soon === 0);
 b.textContent = '' + _rmItems.length + ' 项待办' + (soon ? ' · ' + soon + ' 项快到点' : '');
}

function updateCountdownTexts() {
 $$('[data-cd]').forEach(n => {
 const it = _rmItems.find(x => String(x.id) === n.dataset.cd);
 if (it) n.textContent = fmtCountdown(it.due_ts) + ' · 截止 ' + fmtFull(it.due_time);
 });
 renderRemindFab();
}

function remindListHtml() {
 if (!_rmItems.length) return emptyState('目前没有快到点的代办');
 return _rmItems.map(x => {
 const late = x.due_ts < Date.now();
 return `<div class="card card-pad mb-10 remind-item ${late ? 'late' : ''}">
 <div class="flex justify-between wrap gap-10">
 <div style="flex:1;min-width:0">
 <b>${esc(x.title)}</b>
 <div class="small ${late ? 'bold' : 'muted'}" data-cd="${x.id}">${fmtCountdown(x.due_ts)} · 截止 ${fmtFull(x.due_time)}</div>
 <div class="muted small">${esc(x.category || '班级事务')}</div>
 </div>
 <div class="btn-group">
 ${x.link_url ? `<a class="btn btn-sm" href="${esc(x.link_url)}" target="_blank" rel="noopener noreferrer">${esc(x.link_title || '活动链接')}</a>` : ''}
 <a class="btn btn-sm" href="todos.html?tab=todo">去处理</a>
 ${x.allow_ignore ? `<button class="btn btn-sm" data-rmignore="${x.id}">忽略</button>` : ''}
 </div>
 </div></div>`;
 }).join('');
}

function renderRemindPanel() {
 if (!_rmPanel || !document.body.contains(_rmPanel.el)) return;
 const box = $('#rmList', _rmPanel.el);
 if (!box) return;
 box.innerHTML = remindListHtml();
 $$('[data-rmignore]', _rmPanel.el).forEach(b => b.onclick = async () => {
 try {
 await API.post('/todos/' + b.dataset.rmignore + '/ignore', { ignored: true });
 toast('已忽略，这条不再提醒', 'ok'); refreshReminders();
 } catch (e) { toast(e.message, 'err'); }
 });
 const nb = $('#rmNotif', _rmPanel.el);
 if (nb) nb.textContent = notifGranted() ? '系统通知已开启' : '开启系统通知';
}

function openRemindPanel() {
 if (_rmPanel && document.body.contains(_rmPanel.el)) { _rmPanel.close(); return; }
 const m = openModal(modalHtml({
 title: '倒计时提醒', size: 'modal-lg',
 body: `<div id="rmList"></div>
 <div class="divider"></div>
 <div class="hint">
 <b>浏览器还开着</b>（哪怕切到后台标签页、最小化）：点「开启系统通知」并允许，就能收到系统弹窗。<br>
 <b>浏览器整个关掉</b>：网页已经不在运行，谁也没法再弹出来。那一步要另做一个常驻的桌面小程序，或者走手机 App / 微信提醒。<br>
 被你忽略的、已经打勾完成的代办，都不会出现在这里。
 </div>`,
 foot: `<button class="btn" id="rmNotif">开启系统通知</button>
 <button class="btn" id="rmTest">发条测试通知</button>
 <button class="btn" data-close>知道了</button>`
 }), { onClose: () => { _rmPanel = null; } });
 _rmPanel = m;
 $('#rmNotif', m.el).onclick = async () => {
 if (typeof Notification === 'undefined') return toast('这个浏览器不支持系统通知', 'err');
 if (Notification.permission === 'granted') return toast('系统通知已经开着了', 'ok');
 const p = await Notification.requestPermission();
 toast(p === 'granted' ? '已开启，切到后台也能收到' : '没给权限，就只有页面内弹窗', p === 'granted' ? 'ok' : 'err');
 renderRemindPanel();
 };
 $('#rmTest', m.el).onclick = () => {
 if (!sendNotification('班级空间测试通知', '看到这条，就说明后台标签页也能收到提醒了。', 'wb-test'))
 toast('请先点「开启系统通知」并允许', 'err');
 };
 renderRemindPanel();
}

function showRemindPopup(x, text) {
 const m = openModal(modalHtml({
 title: '快到点了',
 body: `<div class="bold" style="font-size:1.05rem">${esc(x.title)}</div>
 <div class="mt-10">${esc(text)}</div>
 <div class="hint mt-10">忽略这条，或者打勾完成后，就不会再提醒你了。</div>`,
 foot: `<a class="btn btn-primary" href="todos.html?tab=todo">去看看</a>
 ${x.allow_ignore ? '<button class="btn" id="__rmig">忽略这条</button>' : ''}
 <button class="btn" data-close>知道了</button>`
 }), { onClose: () => { _rmPopup = null; } });
 _rmPopup = m;
 if ($('#__rmig', m.el)) $('#__rmig', m.el).onclick = async () => {
 try {
 await API.post('/todos/' + x.id + '/ignore', { ignored: true });
 toast('已忽略，这条不再提醒', 'ok'); m.close(); refreshReminders();
 } catch (e) { toast(e.message, 'err'); }
 };
}

function maybePopupReminder() {
 if (!ME || !remindEnabled()) return;
 if (_rmPopup && document.body.contains(_rmPopup.el)) return;
 if (document.querySelector('.modal-mask.show')) return; // 已经有弹窗，别叠罗汉
 const hidden = document.visibilityState === 'hidden';
 for (const x of _rmItems) {
 const left = x.due_ts - Date.now();
 let stage = '';
 if (left > 0 && left <= 30 * 60000) stage = '30m';
 else if (left <= 0 && left > -10 * 60000) stage = 'due';
 if (!stage) continue;
 const key = x.id + ':' + stage;
 if (rmHas(key)) continue;
 const text = fmtCountdown(x.due_ts) + ' · 截止 ' + fmtFull(x.due_time);
 if (hidden) {
 // 后台标签页：拿到系统通知权限才算「提醒到了」；没权限先不记，回到前台再弹窗
 if (sendNotification('' + x.title, text, 'todo-' + key)) rmMark(key);
 continue;
 }
 rmMark(key);
 showRemindPopup(x, text);
 break; // 一次只弹一条，别把人淹了
 }
}

function initReminders() {
 if (!ME || _rmTimer) return; // 一个页面只挂一套定时器
 refreshReminders();
 _rmTimer = setInterval(() => {
 updateCountdownTexts();
 if (++_rmTick % 2 === 0) refreshReminders(); // 30 秒刷文字，60 秒拉一次接口
 }, 30000);
 document.addEventListener('visibilitychange', () => {
 if (document.visibilityState === 'visible') refreshReminders();
 });
}

/* 显式挂到 window：页面里的内联脚本、草稿箱页面都能直接取到 */
window.CacheBox = CacheBox;
window.Draft = Draft;
window.defaultSnapshot = defaultSnapshot;
window.defaultRestore = defaultRestore;

/* =====================================================================
   全局艺术层：动态脚本注入（一处生效，全站 27 页共用）
   ===================================================================== */
(function(){
  /* ★ 2026-11-19：页面 <head> 里已经直接写了 <script defer src=art-layer.js>，
     这里再注入一次会白跑一趟（而且还是串在 common.js 之后的一整轮往返）。
     只要页面上已经有了就跳过；没有（旧页面 / 预览稿）才补。 */
  if(document.querySelector('script[src*="art-layer.js"]'))return;
  var s=document.createElement('script');
  s.src=(location.pathname.indexOf('/_uipreview/')>=0?'../':'')+'js/art-layer.js';
  s.setAttribute('data-art-layer','1');
  s.async=false;
  (document.head||document.body).appendChild(s);
})();

/* =====================================================================
   站内功能搜索：顶栏搜索框（2026-11-19 加，一处注入全站生效）
   ---------------------------------------------------------------------
   ★ 2026-11-19 修：这里原来开头一句
       if(document.querySelector('link[href*="site-search.css"]'))return;
     本意是「样式表已经有了就别重复加」。可样式表现在已经写进 27 个页面的
     <head> 里了，于是这个 return 每次都在第一行命中，
     连下面的 <script> 也一并不注入 —— 搜索框整个消失。
     一个守卫看两个东西，必踩。现在样式表和脚本各判各的。
   ===================================================================== */
(function(){
  /* 样式表：head 里没有才补（正常情况已经在 head 里了，这里只是兜底） */
  if(!document.querySelector('link[href*="site-search.css"]')){
    var l=document.createElement('link');
    l.rel='stylesheet';l.href='css/site-search.css';l.setAttribute('data-site-search','1');
    (document.head||document.body).appendChild(l);
  }
  /* 脚本：功能本体。页面里已经直接引了就不重复注入 */
  if(!document.querySelector('script[src*="site-search.js"]')){
    var s=document.createElement('script');
    s.src='js/site-search.js';s.setAttribute('data-site-search','1');s.async=false;
    (document.head||document.body).appendChild(s);
  }
})();
