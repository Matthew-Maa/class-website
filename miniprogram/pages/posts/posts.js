const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: { loading: true, err: '', items: [], sid: '', name: '' },

  onLoad(query) {
    const name = decodeURIComponent(query.name || '帖子列表');
    this.setData({ sid: query.sid, name: name });
    wx.setNavigationBarTitle({ title: name });
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/forum/sections/' + this.data.sid + '/posts', { auth: false }).then(function (r) {
      const items = ((r && r.items) || []).map(function (p) {
        return {
          id: p.id,
          title: p.title,
          author: p.author_name || '匿名',
          pinned: !!p.is_pinned,
          locked: !!p.is_locked,
          replies: p.reply_count || 0,
          views: p.views || 0,
          time: fmt.fmtTime(p.created_at)
        };
      });
      that.setData({ loading: false, items: items });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  open(e) {
    wx.navigateTo({ url: '/pages/post/post?id=' + e.currentTarget.dataset.id });
  }
});
