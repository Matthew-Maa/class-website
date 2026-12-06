const api = require('../../utils/api');
const fmt = require('../../utils/format');

const ROLE_TEXT = { superadmin: '站长', admin: '管理员', member: '成员' };

Page({
  data: {
    user: null,
    hue: 221,
    initial: '?',
    roleText: '',
    settings: {},
    checking: true
  },

  onShow() {
    this.refresh();
  },

  onPullDownRefresh() {
    this.refresh().then(function () { wx.stopPullDownRefresh(); });
  },

  refresh() {
    const that = this;
    const app = getApp();
    this.setData({ checking: true });
    return api.site().then(function (s) {
      const settings = (s && s.settings) || {};
      app.globalData.settings = settings;
      let u = (s && s.user) || null;
      if (u) app.setUser(u);
      else if (!api.getToken()) app.setUser(null);

      if (u) {
        that.setData({
          checking: false,
          settings: settings,
          user: u,
          hue: fmt.avatarHue(u.name),
          initial: fmt.initial(u.name),
          roleText: ROLE_TEXT[u.role] || '成员'
        });
      } else {
        that.setData({ checking: false, settings: settings, user: null });
      }
    }).catch(function () {
      that.setData({ checking: false, user: app.globalData.user || null });
    });
  },

  login() { wx.navigateTo({ url: '/pages/login/login' }); },

  goProfile() {
    const u = this.data.user;
    if (!u) return this.login();
    wx.navigateTo({ url: '/pages/profile/profile?id=' + u.id });
  },

  goEdit() {
    const u = this.data.user;
    if (!u) return this.login();
    wx.navigateTo({ url: '/pages/profile/profile?id=' + u.id + '&edit=1' });
  },

  go(e) {
    const url = e.currentTarget.dataset.url;
    const tab = e.currentTarget.dataset.tab;
    if (tab) wx.switchTab({ url: url });
    else wx.navigateTo({ url: url });
  },

  logout() {
    const that = this;
    wx.showModal({
      title: '退出登录',
      content: '确定要退出当前账号吗？',
      success(res) {
        if (!res.confirm) return;
        api.logout().then(function () {
          getApp().clearUser();
          that.setData({ user: null });
          wx.showToast({ title: '已退出', icon: 'success' });
        });
      }
    });
  },

  copyStudentId() {
    const u = this.data.user;
    if (!u || !u.student_id) return;
    wx.setClipboardData({ data: u.student_id });
  }
});
