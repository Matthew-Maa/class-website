const api = require('../../utils/api');
const fmt = require('../../utils/format');

const ROLE_TEXT = { superadmin: '站长', admin: '管理员', member: '成员' };

const FIELDS = [
  { k: 'gender', label: '性别', ph: '男 / 女' },
  { k: 'political', label: '政治面貌', ph: '如：共青团员' },
  { k: 'birthday', label: '生日', ph: '如：2008-05-20' },
  { k: 'hometown', label: '家乡', ph: '如：安徽合肥' },
  { k: 'hobbies', label: '兴趣爱好', ph: '如：篮球、编程' },
  { k: 'signature', label: '个性签名', ph: '一句话介绍自己' },
  { k: 'contact', label: '联系方式', ph: 'QQ / 微信 / 邮箱（可选）' }
];

Page({
  data: {
    loading: true,
    err: '',
    isMe: false,
    edit: false,
    saving: false,
    user: null,
    stats: null,
    hue: 221,
    initial: '?',
    roleText: '',
    avatarUrl: '',
    fields: [],
    bio: '',
    // 改密码
    showPwd: false,
    oldPwd: '',
    newPwd: ''
  },

  onLoad(query) {
    this.id = query.id;
    this.setData({ edit: query.edit === '1' });
    this.load();
  },

  load() {
    const that = this;
    this.setData({ loading: true, err: '' });
    return api.get('/auth/users/' + this.id).then(function (r) {
      const u = (r && r.user) || {};
      const me = getApp().globalData.user;
      const isMe = !!(me && String(me.id) === String(u.id));
      const fields = FIELDS.map(function (f) {
        return { k: f.k, label: f.label, ph: f.ph, value: u[f.k] || '' };
      });
      that.setData({
        loading: false,
        isMe: isMe,
        edit: that.data.edit && isMe,
        user: {
          id: u.id,
          name: u.name,
          student_id: u.student_id,
          role: u.role,
          contact: u.contact || ''
        },
        stats: (r && r.stats) || null,
        hue: fmt.avatarHue(u.name),
        initial: fmt.initial(u.name),
        roleText: ROLE_TEXT[u.role] || '成员',
        avatarUrl: u.avatar ? api.abs(u.avatar) : '',
        fields: fields,
        bio: u.bio || ''
      });
      wx.setNavigationBarTitle({ title: isMe ? '我的主页' : (u.name || '成员主页') });
    }).catch(function (e) {
      that.setData({ loading: false, err: e.message });
    });
  },

  toggleEdit() { this.setData({ edit: !this.data.edit }); },

  onField(e) {
    const k = e.currentTarget.dataset.k;
    const fields = this.data.fields.map(function (f) {
      if (f.k !== k) return f;
      return Object.assign({}, f, { value: e.detail.value });
    });
    this.setData({ fields: fields });
  },

  onBio(e) { this.setData({ bio: e.detail.value }); },

  pickAvatar() {
    const that = this;
    wx.chooseMedia({
      count: 1,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      success(res) {
        const f = res.tempFiles && res.tempFiles[0];
        if (!f) return;
        wx.showLoading({ title: '上传中…', mask: true });
        api.upload(f.tempFilePath, 'avatar').then(function (r) {
          wx.hideLoading();
          that.setData({ avatarUrl: api.abs(r.url) });
          wx.showToast({ title: '头像已上传', icon: 'success' });
        }).catch(function (e) {
          wx.hideLoading();
          api.toast(e.message);
        });
      }
    });
  },

  save() {
    const that = this;
    const body = { bio: this.data.bio };
    this.data.fields.forEach(function (f) { body[f.k] = f.value; });
    if (this.data.avatarUrl && this.data.avatarUrl.indexOf('http') === 0) {
      // 只把「本站相对路径」回传，避免把绝对地址写进库
      const abs = this.data.avatarUrl;
      const rel = abs.replace(api.abs(''), '') || abs;
      body.avatar = rel;
    }

    this.setData({ saving: true });
    api.put('/auth/profile', body).then(function (r) {
      if (r && r.user) getApp().setUser(r.user);
      wx.showToast({ title: '已保存', icon: 'success' });
      that.setData({ edit: false });
      that.load();
    }).catch(function (e) {
      api.toast(e.message);
    }).then(function () {
      that.setData({ saving: false });
    });
  },

  /* --------------------------- 修改密码 --------------------------- */
  togglePwd() { this.setData({ showPwd: !this.data.showPwd }); },
  onOldPwd(e) { this.setData({ oldPwd: e.detail.value }); },
  onNewPwd(e) { this.setData({ newPwd: e.detail.value }); },

  changePwd() {
    const that = this;
    const oldP = String(this.data.oldPwd || '').trim();
    const newP = String(this.data.newPwd || '').trim();
    if (newP.length < 4) return api.toast('新密码至少 4 位');
    this.setData({ saving: true });
    api.put('/auth/password', { oldPassword: oldP, newPassword: newP }).then(function () {
      wx.showToast({ title: '密码已修改', icon: 'success' });
      that.setData({ showPwd: false, oldPwd: '', newPwd: '' });
    }).catch(function (e) {
      api.toast(e.message);
    }).then(function () {
      that.setData({ saving: false });
    });
  }
});
