const api = require('../../utils/api');
const fmt = require('../../utils/format');

const cfg = require('../../config');

Page({
  data: {
    needLogin: false,
    loading: true,
    err: '',
    courses: [],
    counts: {},
    course: '',
    q: '',
    items: [],
    total: 0
  },

  onShow() {
    if (!api.ensureLogin()) {
      this.setData({ needLogin: true, loading: false });
      return;
    }
    this.setData({ needLogin: false });
    if (!this.data.items.length) this.load();
  },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    const qs = [];
    if (this.data.course) qs.push('course=' + encodeURIComponent(this.data.course));
    if (this.data.q) qs.push('q=' + encodeURIComponent(this.data.q));
    const path = '/resources' + (qs.length ? '?' + qs.join('&') : '');

    return api.get(path).then(function (r) {
      const items = ((r && r.items) || []).map(function (x) {
        return {
          id: x.id,
          title: x.title,
          desc: x.description || '',
          course: x.course || '其他',
          size: fmt.fmtSize(x.size),
          uploader: x.uploader_name || '',
          downloads: x.downloads || 0,
          ext: (String(x.url || '').split('.').pop() || '').toUpperCase().slice(0, 5),
          time: fmt.fmtTime(x.created_at)
        };
      });
      that.setData({
        loading: false,
        items: items,
        courses: (r && r.courses) || [],
        counts: (r && r.counts) || {},
        total: (r && r.total) || items.length
      });
    }).catch(function (e) {
      if (e.status === 401) return that.setData({ loading: false, needLogin: true });
      that.setData({ loading: false, err: e.message });
    });
  },

  pickCourse(e) {
    const c = e.currentTarget.dataset.c;
    this.setData({ course: this.data.course === c ? '' : c });
    this.load();
  },

  onSearch(e) { this.setData({ q: e.detail.value }); },
  doSearch() { this.load(); },
  clearSearch() { this.setData({ q: '' }); this.load(); },

  /** 下载并用系统能力打开（需带 token，因此不能直接给 <image>/<web-view> 用） */
  download(e) {
    const id = e.currentTarget.dataset.id;
    const title = e.currentTarget.dataset.title || '';
    const url = cfg.API + '/resources/' + id + '/download';
    api.openFile(url, title || ('resource-' + id));
  },

  goLogin() { wx.navigateTo({ url: '/pages/login/login' }); }
});
