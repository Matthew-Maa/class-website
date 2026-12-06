const api = require('../../utils/api');

Page({
  data: {
    loading: true,
    err: '',
    cats: [],           // [{ name, count }]
    cat: '全部',
    all: [],            // 原始列表
    items: [],          // 过滤后
    imgUrls: []         // 供 previewImage 使用
  },

  onLoad() { this.load(); },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/gallery').then(function (r) {
      const all = ((r && r.items) || []).map(function (g) {
        return {
          id: g.id,
          title: g.title || '',
          desc: g.description || '',
          category: g.category || '未分类',
          type: g.type === 'video' ? 'video' : 'image',
          url: api.abs(g.url),
          thumb: api.abs(g.cover || g.url)
        };
      });

      // 分类计数（按出现顺序）
      const order = [];
      const cnt = {};
      all.forEach(function (g) {
        if (cnt[g.category] === undefined) { cnt[g.category] = 0; order.push(g.category); }
        cnt[g.category]++;
      });
      const cats = [{ name: '全部', count: all.length }].concat(order.map(function (c) {
        return { name: c, count: cnt[c] };
      }));

      that.setData({ loading: false, all: all, cats: cats });
      that.applyFilter('全部');
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  applyFilter(cat) {
    const items = (cat === '全部')
      ? this.data.all
      : this.data.all.filter(function (g) { return g.category === cat; });
    const imgUrls = items.filter(function (g) { return g.type === 'image'; })
      .map(function (g) { return g.url; });
    this.setData({ cat: cat, items: items, imgUrls: imgUrls });
  },

  pickCat(e) {
    this.applyFilter(e.currentTarget.dataset.name);
  },

  tap(e) {
    const i = Number(e.currentTarget.dataset.i);
    const it = this.data.items[i];
    if (!it) return;
    if (it.type === 'video') {
      wx.navigateTo({
        url: '/pages/media/media?url=' + encodeURIComponent(it.url) +
             '&title=' + encodeURIComponent(it.title)
      });
      return;
    }
    // 图片：在「当前筛选下的全部图片」里预览
    const idx = this.data.imgUrls.indexOf(it.url);
    wx.previewImage({
      urls: this.data.imgUrls,
      current: this.data.imgUrls[idx >= 0 ? idx : 0]
    });
  },

  previewAll() {
    if (!this.data.imgUrls.length) return;
    wx.previewImage({ urls: this.data.imgUrls, current: this.data.imgUrls[0] });
  }
});
