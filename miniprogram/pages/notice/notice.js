const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: { loading: true, err: '', item: null, attachments: [] },

  onLoad(query) {
    this.id = query.id;
    this.load();
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/notices/' + this.id, { auth: false }).then(function (r) {
      const n = r.item || {};
      that.setData({
        loading: false,
        item: {
          id: n.id,
          title: n.title,
          content: n.content || '',
          author: n.author_name || '',
          time: fmt.fmtFull(n.created_at)
        },
        attachments: that.parseAttachments(n.attachments)
      });
      wx.setNavigationBarTitle({ title: n.title || '通知' });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  /** attachments 字段后端存的是字符串，可能是 JSON 数组、逗号分隔或单条链接 */
  parseAttachments(raw) {
    const s = String(raw || '').trim();
    if (!s) return [];
    let list = [];
    if (s.charAt(0) === '[') {
      try {
        const arr = JSON.parse(s);
        if (Array.isArray(arr)) {
          list = arr.map(function (x) {
            if (typeof x === 'string') return { url: x, name: '' };
            return { url: (x && (x.url || x.path)) || '', name: (x && x.name) || '' };
          });
        }
      } catch (e) { /* 落到下面按分隔符切 */ }
    }
    if (!list.length) {
      list = s.split(/[\n,;]+/).map(function (x) { return { url: x.trim(), name: '' }; });
    }
    return list.filter(function (x) { return x.url; }).map(function (x) {
      return {
        url: api.abs(x.url),
        name: x.name || decodeURIComponent(String(x.url).split('/').pop() || '附件')
      };
    });
  },

  /** 复制全文（方便转发到班级群） */
  copy() {
    const it = this.data.item;
    if (!it) return;
    wx.setClipboardData({
      data: it.title + '\n\n' + it.content,
      success: function () { wx.showToast({ title: '已复制', icon: 'success' }); }
    });
  },

  openAttachment(e) {
    const url = e.currentTarget.dataset.url;
    const name = e.currentTarget.dataset.name || '';
    if (!url) return;
    if (/\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(url)) {
      wx.previewImage({ urls: [url] });
      return;
    }
    // 其它附件：下载后用系统能力打开（文档/压缩包等）
    wx.showLoading({ title: '打开中…' });
    wx.downloadFile({
      url: url,
      success(res) {
        wx.hideLoading();
        if (res.statusCode !== 200) return wx.showToast({ title: '下载失败', icon: 'none' });
        wx.openDocument({
          filePath: res.tempFilePath,
          showMenu: true,
          fail() { wx.showToast({ title: '该格式暂不支持预览：' + name, icon: 'none' }); }
        });
      },
      fail() {
        wx.hideLoading();
        wx.showToast({ title: '下载失败', icon: 'none' });
      }
    });
  }
});
