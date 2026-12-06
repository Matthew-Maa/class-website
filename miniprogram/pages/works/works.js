const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: {
    needLogin: false,
    loading: true,
    err: '',
    cats: [],
    cat: '',
    items: [],
    detail: null,
    comments: [],
    liked: false,
    commentText: '',
    sending: false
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
    const q = this.data.cat ? ('?category=' + encodeURIComponent(this.data.cat)) : '';
    return api.get('/works' + q).then(function (r) {
      const items = ((r && r.items) || []).map(function (w) {
        return {
          id: w.id,
          title: w.title,
          desc: w.description || '',
          category: w.category || '其他',
          type: fmt.kindOfUrl(w.url, w.file_type),
          url: api.abs(w.url),
          thumb: api.abs(w.cover || w.url),
          isMedia: ['image', 'video'].indexOf(fmt.kindOfUrl(w.url, w.file_type)) >= 0,
          author: w.author_name || '匿名',
          likes: w.like_count || 0,
          comments: w.comment_count || 0,
          liked: !!w.liked,
          time: fmt.fmtTime(w.created_at)
        };
      });
      that.setData({
        loading: false,
        items: items,
        cats: (r && r.categories) || []
      });
    }).catch(function (e) {
      if (e.status === 401) return that.setData({ loading: false, needLogin: true });
      that.setData({ loading: false, err: e.message });
    });
  },

  pickCat(e) {
    const c = e.currentTarget.dataset.c;
    this.setData({ cat: this.data.cat === c ? '' : c });
    this.load();
  },

  goLogin() { wx.navigateTo({ url: '/pages/login/login' }); },

  like(e) {
    const id = e.currentTarget.dataset.id;
    const that = this;
    api.post('/works/' + id + '/like').then(function (r) {
      that.setData({
        items: that.data.items.map(function (w) {
          if (w.id !== id) return w;
          return Object.assign({}, w, { liked: !!r.liked, likes: r.likes });
        }),
        liked: !!r.liked
      });
    }).catch(function (e2) { api.toast(e2.message); });
  },

  open(e) {
    const id = e.currentTarget.dataset.id;
    const that = this;
    api.get('/works/' + id).then(function (r) {
      const w = r.work || {};
      that.setData({
        detail: {
          id: w.id,
          title: w.title,
          desc: w.description || '',
          category: w.category || '',
          type: fmt.kindOfUrl(w.url, w.file_type),
          url: api.abs(w.url),
          cover: api.abs(w.cover || w.url),
          author: w.author_name || '匿名',
          likes: w.likes || 0,
          time: fmt.fmtFull(w.created_at)
        },
        comments: ((r && r.comments) || []).map(function (c) {
          return {
            id: c.id,
            content: c.content || '',
            author: c.author_name || '匿名',
            hue: fmt.avatarHue(c.author_name),
            initial: fmt.initial(c.author_name),
            time: fmt.fmtTime(c.created_at)
          };
        }),
        liked: !!r.liked
      });
    }).catch(function (e2) { api.toast(e2.message); });
  },

  closeDetail() {
    this.setData({ detail: null, comments: [], commentText: '' });
  },

  previewMedia() {
    const d = this.data.detail;
    if (!d) return;
    if (d.type === 'video') {
      wx.navigateTo({ url: '/pages/media/media?url=' + encodeURIComponent(d.url) + '&title=' + encodeURIComponent(d.title) });
      return;
    }
    if (d.type === 'image') {
      wx.previewImage({ urls: [d.url] });
      return;
    }
    // 文档 / 压缩包 / 音视频等：下载后用系统能力打开
    api.openFile(d.url, d.title);
  },

  onComment(e) { this.setData({ commentText: e.detail.value }); },

  sendComment() {
    const that = this;
    const text = String(this.data.commentText || '').trim();
    if (!text) return api.toast('评论不能为空');
    if (!this.data.detail) return;
    this.setData({ sending: true });
    api.post('/works/' + this.data.detail.id + '/comments', { content: text }).then(function () {
      that.setData({ commentText: '' });
      wx.showToast({ title: '已发表', icon: 'success' });
      const id = that.data.detail.id;
      that.closeDetail();
      that.open({ currentTarget: { dataset: { id: id } } });
      that.load();
    }).catch(function (e) {
      api.toast(e.message);
    }).then(function () {
      that.setData({ sending: false });
    });
  },

  noop() { /* 阻止弹层穿透 */ }
});
