const api = require('../../utils/api');
const fmt = require('../../utils/format');

const ROLE_TEXT = { superadmin: '站长', admin: '管理员', member: '' };

Page({
  data: {
    needLogin: false,
    loading: true,
    err: '',
    all: [],
    users: [],
    q: ''
  },

  onShow() {
    if (!api.ensureLogin()) {
      this.setData({ needLogin: true, loading: false });
      return;
    }
    this.setData({ needLogin: false });
    if (!this.data.all.length) this.load();
  },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/auth/users').then(function (r) {
      const all = ((r && r.users) || []).map(function (u) {
        return {
          id: u.id,
          name: u.name,
          student_id: u.student_id,
          role: u.role,
          roleText: ROLE_TEXT[u.role] || '',
          signature: u.signature || '',
          hue: fmt.avatarHue(u.name),
          initial: fmt.initial(u.name),
          avatar: u.avatar ? api.abs(u.avatar) : ''
        };
      });
      that.setData({ loading: false, all: all, users: all });
    }).catch(function (e) {
      if (e.status === 401) return that.setData({ loading: false, needLogin: true });
      that.setData({ loading: false, err: e.message });
    });
  },

  onSearch(e) {
    const q = String(e.detail.value || '').trim();
    const users = q
      ? this.data.all.filter(function (u) {
          return u.name.indexOf(q) >= 0 || String(u.student_id).indexOf(q) >= 0;
        })
      : this.data.all;
    this.setData({ q: q, users: users });
  },

  open(e) {
    wx.navigateTo({ url: '/pages/profile/profile?id=' + e.currentTarget.dataset.id });
  },

  goLogin() { wx.navigateTo({ url: '/pages/login/login' }); }
});
