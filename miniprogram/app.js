const cfg = require('./config');

App({
  globalData: {
    user: null,        // 当前登录用户（含 id/name/role/...）
    settings: {},      // 站点设置（site_name / site_subtitle ...）
    ready: false       // 是否已完成一次 /api/site 拉取
  },

  onLaunch() {
    // 先用本地缓存里的用户信息把界面点亮，稍后由页面用 /api/site 校准
    try {
      const u = wx.getStorageSync(cfg.KEY.USER);
      if (u) this.globalData.user = u;
    } catch (e) { /* ignore */ }
  },

  /** 登录成功后写入 */
  setUser(user) {
    this.globalData.user = user || null;
    if (user) wx.setStorageSync(cfg.KEY.USER, user);
    else wx.removeStorageSync(cfg.KEY.USER);
  },

  /** 退出登录 */
  clearUser() {
    this.globalData.user = null;
    wx.removeStorageSync(cfg.KEY.USER);
    wx.removeStorageSync(cfg.KEY.TOKEN);
  },

  isAdmin() {
    const u = this.globalData.user;
    return !!u && (u.role === 'admin' || u.role === 'superadmin');
  }
});
