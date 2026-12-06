const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: {
    loading: true,
    err: '',
    post: null,
    replies: [],
    content: '',
    sending: false,
    logged: false
  },

  onLoad(query) {
    this.id = query.id;
    this.load();
  },

  onShow() {
    this.setData({ logged: !!api.getToken() });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/forum/posts/' + this.id, { auth: false }).then(function (r) {
      const p = (r && r.post) || {};
      const replies = ((r && r.replies) || []).map(function (x) {
        return {
          id: x.id,
          content: x.content || '',
          author: x.author_name || '匿名',
          role: x.author_role || 'member',
          hue: fmt.avatarHue(x.author_name),
          initial: fmt.initial(x.author_name),
          time: fmt.fmtTime(x.created_at)
        };
      });
      that.setData({
        loading: false,
        post: {
          id: p.id,
          title: p.title,
          content: p.content || '',
          author: p.author_name || '匿名',
          section: p.section_name || '',
          views: p.views || 0,
          locked: !!p.is_locked,
          hue: fmt.avatarHue(p.author_name),
          initial: fmt.initial(p.author_name),
          time: fmt.fmtFull(p.created_at)
        },
        replies: replies
      });
      wx.setNavigationBarTitle({ title: p.title || '帖子' });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  onInput(e) { this.setData({ content: e.detail.value }); },

  send() {
    const that = this;
    const text = String(this.data.content || '').trim();
    if (!text) return api.toast('回复内容不能为空');
    if (!api.ensureLogin()) return;

    this.setData({ sending: true });
    api.post('/forum/posts/' + this.id + '/replies', { content: text }).then(function () {
      that.setData({ content: '' });
      wx.showToast({ title: '回复成功', icon: 'success' });
      that.load();
    }).catch(function (e) {
      api.toast(e.message);
    }).then(function () {
      that.setData({ sending: false });
    });
  }
});
