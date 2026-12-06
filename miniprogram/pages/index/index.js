const api = require('../../utils/api');
const fmt = require('../../utils/format');

const ENTRIES = [
  { key: 'notices', label: '班级通知', ico: '📢', tab: true },
  { key: 'gallery', label: '班级风采', ico: '📷', tab: true },
  { key: 'todos', label: '代办 · 报名', ico: '✅', tab: false },
  { key: 'forum', label: '班级论坛', ico: '💬', tab: false },
  { key: 'works', label: '作品交流', ico: '🎨', tab: false },
  { key: 'resources', label: '学习资料', ico: '📚', tab: false },
  { key: 'members', label: '班级成员', ico: '👥', tab: false }
];

Page({
  data: {
    loading: true,
    err: '',
    settings: {},
    notice: null,
    photos: [],
    entries: ENTRIES
  },

  onLoad() { this.load(); },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    this.setData({ loading: true, err: '' });
    const app = getApp();
    const that = this;
    return Promise.all([
      api.site(),
      // 公开接口，但带上 token 时管理员能看到未发布的相册（与网页端一致）
      api.get('/notices').catch(function () { return { items: [] }; }),
      api.get('/gallery').catch(function () { return { items: [] }; })
    ]).then(function (res) {
      const site = res[0], notices = res[1], gallery = res[2];
      const settings = (site && site.settings) || {};
      app.globalData.settings = settings;
      app.globalData.ready = true;
      if (site && site.user) app.setUser(site.user);

      const items = (notices && notices.items) || [];
      const head = items.filter(function (n) { return n.is_headline; })[0] || items[0] || null;

      const photos = ((gallery && gallery.items) || [])
        .filter(function (g) { return g.type !== 'video'; })
        .slice(0, 10)
        .map(function (g) {
          return { id: g.id, url: api.abs(g.cover || g.url), title: g.title || '' };
        });

      that.setData({
        loading: false,
        settings: settings,
        notice: head ? {
          id: head.id,
          title: head.title,
          time: fmt.fmtTime(head.created_at),
          summary: String(head.content || '').replace(/\s+/g, ' ').slice(0, 56)
        } : null,
        photos: photos
      });
      wx.setNavigationBarTitle({ title: settings.site_name || '示例班级' });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  go(e) {
    const key = e.currentTarget.dataset.key;
    const isTab = e.currentTarget.dataset.tab;
    const url = '/pages/' + key + '/' + key;
    if (isTab) wx.switchTab({ url: url });
    else wx.navigateTo({ url: url });
  },

  openNotice(e) {
    wx.navigateTo({ url: '/pages/notice/notice?id=' + e.currentTarget.dataset.id });
  },

  preview(e) {
    const i = Number(e.currentTarget.dataset.i) || 0;
    const urls = this.data.photos.map(function (p) { return p.url; });
    if (!urls.length) return;
    wx.previewImage({ urls: urls, current: urls[i] });
  }
});
