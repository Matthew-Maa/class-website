/* =====================================================================
   个性化：主题 / 强调色 / 界面密度
   ---------------------------------------------------------------------
   本文件在 <head> 中同步加载，先于首屏渲染执行，避免主题闪烁。
   偏好优先级：localStorage（本机即时） > 账号设置（跨设备） > 默认值
   ===================================================================== */
(function () {
  'use strict';

  var KEY = 'classsite:pref';
  var THEMES = ['auto', 'light', 'dark'];
  var ACCENTS = ['blue', 'violet', 'teal', 'rose', 'amber'];
  var DENSITIES = ['comfortable', 'compact'];
  var DEFAULTS = { theme: 'auto', accent: 'blue', density: 'comfortable' };

  function pick(v, list, def) { return list.indexOf(v) >= 0 ? v : def; }

  function read() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return Object.assign({}, DEFAULTS);
      var o = JSON.parse(raw) || {};
      return {
        theme: pick(o.theme, THEMES, DEFAULTS.theme),
        accent: pick(o.accent, ACCENTS, DEFAULTS.accent),
        density: pick(o.density, DENSITIES, DEFAULTS.density)
      };
    } catch (e) { return Object.assign({}, DEFAULTS); }
  }

  function write(pref) {
    try { localStorage.setItem(KEY, JSON.stringify(pref)); } catch (e) { /* 隐私模式忽略 */ }
  }

  var current = read();
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  /** 把偏好写进 <html>，CSS 据此切换令牌 */
  function apply(pref, opts) {
    current = pref;
    var root = document.documentElement;
    var resolved = pref.theme;
    if (pref.theme === 'auto') resolved = (media && media.matches) ? 'dark' : 'light';

    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-mode', pref.theme);
    root.setAttribute('data-accent', pref.accent);
    root.setAttribute('data-density', pref.density);
    if (opts && opts.persist) write(pref);
  }

  function set(patch, opts) {
    var next = Object.assign({}, current, patch);
    apply(next, Object.assign({ persist: true }, opts || {}));
    return next;
  }

  // 跟随系统时，系统切换要实时响应
  if (media) {
    var onSys = function () { if (current.theme === 'auto') apply(current); };
    if (media.addEventListener) media.addEventListener('change', onSys);
    else if (media.addListener) media.addListener(onSys);
  }

  // 首屏立即生效
  apply(current);

  /* ------------------------------------------------------------------
     美术版 / 功能版：也在首帧前定好（2026-11-19）
     原来这个属性由 art-layer.js 在 body 之后才设，于是每换一个页面都会
     先按「美术版」画一遍、再切成功能版，看着像闪了一下。
     偏好键跟 art-layer.js 共用同一个，避免两边各记一套。
     ------------------------------------------------------------------ */
  try {
    var rawArt = JSON.parse(localStorage.getItem('classsite:art') || '{}');
    var mode = rawArt.mode === 'func' ? 'func' : 'art';
    var fx = rawArt.fx !== false;
    document.documentElement.setAttribute('data-ui-mode', mode);
    document.documentElement.setAttribute('data-fx', fx ? 'on' : 'off');
    var p = (location.pathname.split('/').pop() || 'index.html').replace(/\?.*/, '').replace(/\.html$/, '') || 'index';
    document.documentElement.setAttribute('data-page', p);
  } catch (e) {
    document.documentElement.setAttribute('data-ui-mode', 'art');
  }

  window.Theme = {
    DEFAULTS: DEFAULTS, THEMES: THEMES, ACCENTS: ACCENTS, DENSITIES: DENSITIES,
    get: function () { return Object.assign({}, current); },
    set: set,
    apply: apply,
    /** 用服务端保存的偏好覆盖本机（仅当本机从未设置过时） */
    hydrate: function (server) {
      if (!server) return;
      var hasLocal = false;
      try { hasLocal = !!localStorage.getItem(KEY); } catch (e) {}
      if (hasLocal) return;
      apply({
        theme: pick(server.theme, THEMES, DEFAULTS.theme),
        accent: pick(server.accent, ACCENTS, DEFAULTS.accent),
        density: pick(server.density, DENSITIES, DEFAULTS.density)
      }, { persist: true });
    },
    /** 当前是否处于深色（用于切换按钮的图标） */
    isDark: function () { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  };
})();
