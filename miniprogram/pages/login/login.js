const api = require('../../utils/api');

Page({
  data: {
    name: '',
    password: '',
    showPwd: false,
    loading: false,
    settings: {}
  },

  onLoad() {
    const app = getApp();
    this.setData({ settings: app.globalData.settings || {} });
    try {
      const last = wx.getStorageSync('classsite_last_name');
      if (last) this.setData({ name: last });
    } catch (e) { /* ignore */ }
    api.site().then((s) => {
      if (s && s.settings) {
        getApp().globalData.settings = s.settings;
        this.setData({ settings: s.settings });
      }
    }).catch(function () { /* ignore */ });
  },

  onName(e) { this.setData({ name: e.detail.value }); },
  onPwd(e) { this.setData({ password: e.detail.value }); },
  togglePwd() { this.setData({ showPwd: !this.data.showPwd }); },

  submit() {
    const name = String(this.data.name || '').trim();
    const pwd = String(this.data.password || '').trim();
    if (!name) return api.toast('请输入姓名');
    if (!pwd) return api.toast('请输入密码（默认是学号）');

    this.setData({ loading: true });
    api.login(name, pwd).then((r) => {
      getApp().setUser(r.user);
      try { wx.setStorageSync('classsite_last_name', name); } catch (e) { /* ignore */ }
      wx.showToast({ title: '登录成功', icon: 'success' });
      setTimeout(() => {
        const pages = getCurrentPages();
        if (pages.length > 1) wx.navigateBack();
        else wx.switchTab({ url: '/pages/me/me' });
      }, 600);
    }).catch((e) => {
      api.toast(e.message || '登录失败');
    }).then(() => {
      this.setData({ loading: false });
    });
  }
});
