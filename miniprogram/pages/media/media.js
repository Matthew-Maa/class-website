Page({
  data: { url: '', title: '', poster: '' },

  onLoad(query) {
    const url = decodeURIComponent(query.url || '');
    const title = decodeURIComponent(query.title || '视频');
    this.setData({ url: url, title: title });
    wx.setNavigationBarTitle({ title: title });
  },

  onError() {
    wx.showToast({ title: '视频加载失败', icon: 'none' });
  }
});
