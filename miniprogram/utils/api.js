/**
 * 接口层：统一处理 基地址 / token / 错误 / 绝对化资源地址。
 * 与网页端共用同一套后端接口，仅鉴权载体不同（网页用 Cookie，这里用 x-session-token）。
 */
const cfg = require('../config');

/* ------------------------------ token ------------------------------ */
function getToken() {
  try { return wx.getStorageSync(cfg.KEY.TOKEN) || ''; } catch (e) { return ''; }
}
function setToken(t) {
  try { if (t) wx.setStorageSync(cfg.KEY.TOKEN, t); } catch (e) { /* ignore */ }
}
function clearToken() {
  try { wx.removeStorageSync(cfg.KEY.TOKEN); } catch (e) { /* ignore */ }
}

/* --------------------------- 资源地址绝对化 --------------------------- */
/** 后端返回 /uploads/xxx 这类相对路径，小程序必须补全域名才能加载 */
function abs(url) {
  if (!url) return '';
  const s = String(url);
  if (/^https?:\/\//i.test(s)) return s;
  return cfg.ASSET + (s.charAt(0) === '/' ? s : '/' + s);
}

/* ------------------------------ 请求 ------------------------------ */
function request(method, path, data, opt) {
  opt = opt || {};
  return new Promise(function (resolve, reject) {
    const header = Object.assign({ 'Content-Type': 'application/json' }, opt.header || {});
    if (opt.auth !== false) {
      const t = getToken();
      if (t) header['x-session-token'] = t;
    }
    wx.request({
      url: cfg.API + path,
      method: method,
      data: data,
      header: header,
      timeout: 20000,
      success: function (res) {
        const code = res.statusCode;
        const body = res.data;
        if (code >= 200 && code < 300) return resolve(body);

        if (code === 401) {
          clearToken();
          const app = getApp();
          if (app && app.globalData) app.globalData.user = null;
          try { wx.removeStorageSync(cfg.KEY.USER); } catch (e) { /* ignore */ }
        }
        const msg = (body && body.error) || ('请求失败（' + code + '）');
        const err = new Error(msg);
        err.status = code;
        err.data = body;
        err.needLogin = !!(body && body.needLogin);
        reject(err);
      },
      fail: function (e) {
        const err = new Error('网络异常：请检查 config.js 里的 BASE_URL，以及是否已配置 request 合法域名');
        err.raw = e;
        reject(err);
      }
    });
  });
}

/* ------------------------------ 上传 ------------------------------ */
/**
 * 上传单个文件（走 /api/upload?type=xxx）
 * @param {string} filePath 本地临时路径
 * @param {string} type     子目录名（gallery / works / resources / avatar / misc）
 */
function upload(filePath, type) {
  type = type || 'misc';
  return new Promise(function (resolve, reject) {
    const header = {};
    const t = getToken();
    if (t) header['x-session-token'] = t;
    wx.uploadFile({
      url: cfg.API + '/upload?type=' + encodeURIComponent(type),
      filePath: filePath,
      name: 'file',
      header: header,
      timeout: 120000,
      success: function (res) {
        let body = res.data;
        try { body = JSON.parse(res.data); } catch (e) { /* 保持原样 */ }
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(body);
        reject(new Error((body && body.error) || ('上传失败（' + res.statusCode + '）')));
      },
      fail: function (e) { reject(new Error(e && e.errMsg ? e.errMsg : '上传失败')); }
    });
  });
}

/* ------------------------------ 登录 / 退出 ------------------------------ */
/**
 * 登录：带 x-client: miniprogram，后端会额外回传 token（网页端仍只发 httpOnly Cookie）
 */
function login(name, password) {
  return request('POST', '/auth/login', { name: name, password: password }, {
    auth: false,
    header: { 'x-client': 'miniprogram' }
  }).then(function (r) {
    if (r && r.token) setToken(r.token);
    return r;
  });
}

function logout() {
  return request('POST', '/auth/logout', {})
    .catch(function () { /* 即使失败也清本地 */ })
    .then(function () { clearToken(); });
}

/* ------------------------------ 打开 / 下载文件 ------------------------------ */
/**
 * 下载并用系统能力打开文件。
 * 受保护的文件必须带 token，不能用 <image>/<web-view> 直连，只能走 downloadFile。
 * @param {string} url  绝对地址
 * @param {string} name 文件名（用于判断类型）
 */
function openFile(url, name) {
  const header = {};
  const t = getToken();
  if (t) header['x-session-token'] = t;

  wx.showLoading({ title: '准备中…', mask: true });
  wx.downloadFile({
    url: url,
    header: header,
    timeout: 120000,
    success(res) {
      wx.hideLoading();
      if (res.statusCode !== 200) {
        wx.showToast({ title: '下载失败（' + res.statusCode + '）', icon: 'none' });
        return;
      }
      const filePath = res.tempFilePath;
      const m = /\.([a-z0-9]+)(?:\?|#|$)/i.exec(String(name || url));
      const ext = m ? m[1].toLowerCase() : '';
      if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].indexOf(ext) >= 0) {
        wx.previewImage({ urls: [filePath] });
        return;
      }
      wx.openDocument({
        filePath: filePath,
        showMenu: true,
        fileType: ext || undefined,
        fail() {
          wx.showModal({
            title: '无法直接预览',
            content: '文件已下载，但该格式小程序无法直接打开（如压缩包、音视频等）。可在电脑上打开班级网站查看。',
            showCancel: false
          });
        }
      });
    },
    fail() {
      wx.hideLoading();
      wx.showToast({ title: '下载失败，请检查网络', icon: 'none' });
    }
  });
}

/* ------------------------------ 便捷方法 ------------------------------ */
const api = {
  get: function (p, o) { return request('GET', p, undefined, o); },
  post: function (p, d, o) { return request('POST', p, d, o); },
  put: function (p, d, o) { return request('PUT', p, d, o); },
  del: function (p, o) { return request('DELETE', p, undefined, o); },
  upload: upload,
  login: login,
  logout: logout,
  abs: abs,
  openFile: openFile,
  getToken: getToken,
  setToken: setToken,
  clearToken: clearToken,

  /**
   * 站点设置 + 当前用户。
   * 注意：接口本身是公开的，但**必须带上 token**，
   * 否则后端返回的 user 永远是 null（网页端靠 Cookie 天然带上，小程序不会自动带）。
   */
  site: function () { return request('GET', '/site'); },

  /** 统一 toast */
  toast: function (msg, icon) {
    wx.showToast({ title: String(msg || ''), icon: icon || 'none', duration: 2000 });
  },

  /**
   * 页面级登录守卫：未登录则跳登录页，返回 false。
   * 用法：if (!api.ensureLogin()) return;
   */
  ensureLogin: function () {
    const app = getApp();
    if (app && app.globalData && app.globalData.user) return true;
    if (getToken()) return true;   // 有 token 但用户信息还没拉回来，先放行，由接口 401 兜底
    wx.navigateTo({ url: '/pages/login/login' });
    return false;
  }
};

module.exports = api;
