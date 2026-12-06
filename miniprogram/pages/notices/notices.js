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
    return api.get('/notices', { auth: false }).then(function (r) {
      const items = ((r && r.items) || []).map(function (n) {
        return {
          id: n.id,
          title: n.title,
          author: n.author_name || '',
          headline: !!n.is_headline,
          time: fmt.fmtTime(n.created_at),
          summary: String(n.content || '').replace(/\s+/g, ' ').slice(0, 60)
        };
      });
      that.setData({ loading: false, items: items });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  open(e) {
    wx.navigateTo({ url: '/pages/notice/notice?id=' + e.currentTarget.dataset.id });
  }
});
