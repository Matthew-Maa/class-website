const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: { loading: true, err: '', items: [] },

  onLoad() { this.load(); },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/forum/sections', { auth: false }).then(function (r) {
      const items = ((r && r.items) || []).map(function (s) {
        return {
          id: s.id,
          name: s.name,
          desc: s.description || '',
          icon: s.icon || '💬',
          locked: !!s.is_locked,
          count: s.post_count || 0,
          lastTitle: s.last_title || '',
          lastTime: s.last_time ? fmt.fmtTime(s.last_time) : ''
        };
      });
      that.setData({ loading: false, items: items });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  open(e) {
    wx.navigateTo({
      url: '/pages/posts/posts?sid=' + e.currentTarget.dataset.id +
           '&name=' + encodeURIComponent(e.currentTarget.dataset.name)
    });
  }
});
