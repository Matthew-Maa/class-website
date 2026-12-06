const api = require('../../utils/api');
const fmt = require('../../utils/format');

Page({
  data: {
    needLogin: false,
    loading: true,
    err: '',
    tab: 'todo',            // todo | signup
    todos: [],
    signups: [],
    detail: null,           // 报名详情弹层
    detailEntries: [],
    busy: false
  },

  onShow() {
    if (!api.ensureLogin()) {
      this.setData({ needLogin: true, loading: false });
      return;
    }
    this.setData({ needLogin: false });
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(function () { wx.stopPullDownRefresh(); });
  },

  switchTab(e) {
    this.setData({ tab: e.currentTarget.dataset.t });
  },

  goLogin() { wx.navigateTo({ url: '/pages/login/login' }); },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return Promise.all([
      api.get('/todos').catch(function (e) { return { __err: e }; }),
      api.get('/todos/signups/list').catch(function (e) { return { __err: e }; })
    ]).then(function (res) {
      const t = res[0], s = res[1];

      if (t && t.__err) {
        if (t.__err.status === 401) return that.setData({ loading: false, needLogin: true });
        return that.setData({ loading: false, err: t.__err.message });
      }

      const todos = ((t && t.items) || []).map(function (x) {
        const adminView = x.completed === undefined;   // 管理员视角没有个人完成态
        return {
          id: x.id,
          title: x.title,
          content: x.content || '',
          category: x.category || '',
          due: x.due_time || '',
          dueText: x.due_time ? fmt.fmtFull(x.due_time) : '',
          overdue: x.due_time ? fmt.isOverdue(x.due_time) : false,
          completed: !!x.completed,
          done: !!x.completed,
          creator: x.creator_name || '',
          scopeAll: x.scope === 'all',
          targetCount: x.target_count || 0,
          doneCount: x.done_count || 0,
          adminView: adminView,
          progress: adminView
            ? (x.target_count
                ? (x.done_count + '/' + x.target_count + ' 人已完成')
                : '暂无完成记录')
            : ''
        };
      });

      const signups = ((s && s.items) || []).map(function (x) {
        return {
          id: x.id,
          title: x.title,
          desc: x.description || '',
          deadline: x.deadline || '',
          deadlineText: x.deadline ? fmt.fmtFull(x.deadline) : '',
          closed: x.deadline ? fmt.isOverdue(x.deadline) : false,
          max: x.max_people || 0,
          count: x.count || 0,
          joined: !!x.joined,
          creator: x.creator_name || ''
        };
      });

      that.setData({ loading: false, todos: todos, signups: signups });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  /* ------------------------------ 代办 ------------------------------ */
  toggle(e) {
    const id = e.currentTarget.dataset.id;
    const that = this;
    if (this.data.busy) return;
    this.setData({ busy: true });
    api.post('/todos/' + id + '/toggle').then(function (r) {
      const list = that.data.todos.map(function (t) {
        if (t.id !== id) return t;
        return Object.assign({}, t, { completed: !!r.completed, done: !!r.completed });
      });
      that.setData({ todos: list });
    }).catch(function (e2) {
      api.toast(e2.message);
    }).then(function () { that.setData({ busy: false }); });
  },

  showTodo(e) {
    const id = e.currentTarget.dataset.id;
    const t = this.data.todos.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    wx.showModal({
      title: t.title,
      content: t.content || '（无详细说明）',
      showCancel: false,
      confirmText: '知道了'
    });
  },

  /* ------------------------------ 报名 ------------------------------ */
  openSignup(e) {
    const id = e.currentTarget.dataset.id;
    const that = this;
    api.get('/todos/signups/' + id).then(function (r) {
      const entries = ((r && r.entries) || []).map(function (x) {
        return { id: x.id, name: x.name, student_id: x.student_id, note: x.note || '', time: fmt.fmtTime(x.created_at) };
      });
      that.setData({
        detail: Object.assign({}, r.item, { _joined: !!r.joined }),
        detailEntries: entries
      });
    }).catch(function (e2) { api.toast(e2.message); });
  },

  closeDetail() { this.setData({ detail: null, detailEntries: [] }); },

  join(e) {
    const id = e.currentTarget.dataset.id;
    const joined = e.currentTarget.dataset.joined;
    const that = this;
    const path = '/todos/signups/' + id + (joined ? '/leave' : '/join');
    api.post(path).then(function () {
      wx.showToast({ title: joined ? '已取消报名' : '报名成功', icon: 'success' });
      that.closeDetail();
      that.load();
    }).catch(function (e2) { api.toast(e2.message); });
  },

  noop() { /* 阻止弹层穿透 */ }
});
