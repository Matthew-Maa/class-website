/* =====================================================================
   站内功能搜索 site-search.js
   ---------------------------------------------------------------------
   放在顶栏，输入即匹配全站板块和功能，↑↓ 选、回车打开、Esc 关。
   两类动作：
     go   —— 跳到页面（可以带 query，比如直接打开某人的资料筛选）
     act  —— 就地执行（切主题、切美术/功能版、开设置抽屉、打开导航设置…）
   索引写在 INDEX 里，加新页面时在这里补一条即可。
   ===================================================================== */
(function () {
  'use strict';
  if (window.__siteSearchReady) return;
  window.__siteSearchReady = true;

  /* ---------------- 索引 ---------------- */
  /* k = 关键词（空格分隔，命中任意一个都算） */
  var INDEX = [
    { t: '首页', d: '班级门户 · 通知头条 · 班级风采', href: 'index.html', g: '板块', k: 'home 首页 主页 门户 开始' },
    { t: '通知', d: '班委发布的通知、截止时间与附件', href: 'notices.html', g: '板块', k: 'notice 通知 公告 消息 截止 头条' },
    { t: '代办 · 报名', d: '个人待办清单与活动报名', href: 'todos.html', g: '板块', k: 'todo 代办 待办 任务 报名 清单' },
    { t: '班级活动', d: '活动 · 点子库 · 照片墙', href: 'teambuilding.html', g: '板块', k: '活动 团建活动 点子 照片墙' },
    { t: '团建', d: '青年大学习等学习内容，点开链接后打卡', href: 'league.html', g: '板块', k: '团建 打卡 青年大学习 学习内容' },
    /* 2026-11-20：「在校状态」板块已下线，搜索结果里也一并去掉，别搜出死链 */
    { t: '论坛', d: '课程问题、科研交流、闲聊各有分区', href: 'forum.html', g: '板块', k: 'forum 论坛 帖子 讨论 闲聊 课程 科研' },
    { t: '求助悬赏', d: '提问与积分悬赏', href: 'helps.html', g: '板块', k: 'help 求助 悬赏 提问 积分' },
    { t: '作品', d: '同学上传的摄影、文章、绘画与音乐', href: 'works.html', g: '板块', k: 'work 作品 摄影 文章 绘画 音乐' },
    { t: '班级风采', d: '班级相册，按活动分好类', href: 'gallery.html', g: '板块', k: 'gallery 相册 照片 风采 图片 影像' },
    { t: '学习资料', d: '按课程和类型整理的笔记、课件与真题', href: 'resources.html', g: '板块', k: 'resource 资料 课件 真题 笔记 学习' },
    { t: '考试打卡', d: '考试周打卡、互助与鼓励', href: 'exam.html', g: '板块', k: 'exam 考试 打卡 复习 期末' },
    { t: '常用链接', d: '教务处、图书馆、邮箱等常用入口', href: 'links.html', g: '板块', k: 'link 链接 网址 教务 图书馆 邮箱' },
    { t: '开发区', d: '代码仓库、压缩包与源码', href: 'dev.html', g: '板块', k: 'dev 开发 代码 仓库 repo git 源码' },
    { t: '休闲区', d: '6 个离线小游戏', href: 'fun.html', g: '板块', k: 'fun 休闲 游戏 放松 玩' },
    { t: '班徽 · 班服 · 班歌', d: '班歌投票、班徽班服上传', href: 'identity.html', g: '板块', k: 'identity 班徽 班服 班歌 投票 上传 设计' },
    { t: '班级成员', d: '全班同学名单与生日', href: 'members.html', g: '板块', k: 'member 成员 同学 名单 生日 通讯录' },
    { t: '意见箱', d: '匿名给班委提建议', href: 'feedback.html', g: '板块', k: 'feedback 意见 建议 匿名 反馈' },
    { t: '我的主页', d: '个人资料、头像、改密码', href: 'profile.html', g: '账号', k: 'profile 我的 主页 资料 头像 密码 改密码' },
    { t: '草稿箱', d: '写到一半的内容都存在这里', href: 'drafts.html', g: '账号', k: 'draft 草稿 未完成 存档' },
    { t: '管理后台', d: '账号、站点设置、通知模板、数据备份', href: 'admin.html', g: '管理', k: 'admin 后台 管理 设置 备份 账号 权限' },
    { t: '登录', d: '账号登录', href: 'login.html', g: '账号', k: 'login 登录 登陆 进入' },

    /* ---------- 功能类：点了就地生效 ---------- */
    { t: '切换到深色', d: '深色 · 沉浸主题', g: '外观', k: 'dark 深色 暗色 夜间 黑色 主题', act: 'themeDark' },
    { t: '切换到浅色', d: '浅色 · 通透主题', g: '外观', k: 'light 浅色 亮色 日间 白色 主题', act: 'themeLight' },
    { t: '美术版', d: '保留全部装饰、动效与排版', g: '外观', k: 'art 美术版 艺术版 好看 装饰 动效', act: 'modeArt' },
    { t: '功能版', d: '收起装饰，通知和功能优先', g: '外观', k: 'func 功能版 简洁 极简 信息 紧凑', act: 'modeFunc' },
    { t: '开启动效', d: '星空、代码雨、音符等全部打开', g: '外观', k: 'fx 动效 动画 特效 开启', act: 'fxOn' },
    { t: '关闭动效', d: '省电、老旧设备更流畅', g: '外观', k: 'fx 动效 动画 特效 关闭 省电', act: 'fxOff' },
    { t: '界面设置', d: '明暗主题 / 美术版 / 功能版', g: '外观', k: 'setting 设置 界面 外观 主题 ui', act: 'openSettings' },
    { t: '导航设置', d: '显示哪些入口、怎么排序', g: '外观', k: 'nav 导航 菜单 排序 自定义 显示', act: 'navCustom' }
  ];

  /* ---------------- 动作表 ---------------- */
  var ACT = {
    themeDark: function () { setTheme('dark'); },
    themeLight: function () { setTheme('light'); },
    modeArt: function () { if (window.ArtLayer) window.ArtLayer.setMode('art'); },
    modeFunc: function () { if (window.ArtLayer) window.ArtLayer.setMode('func'); },
    fxOn: function () { if (window.ArtLayer) window.ArtLayer.setFx(true); },
    fxOff: function () { if (window.ArtLayer) window.ArtLayer.setFx(false); },
    openSettings: function () {
      var b = document.getElementById('artSettings');
      if (b) { b.classList.add('open'); return true; }
      return false;
    },
    navCustom: function () {
      var btn = document.getElementById('navCustomBtn');
      if (btn) { btn.click(); return true; }
      return false;
    }
  };
  function setTheme(v) {
    if (window.Theme && window.Theme.set) window.Theme.set({ theme: v });
    else document.documentElement.setAttribute('data-theme', v);
  }

  /* ---------------- 匹配 ---------------- */
  function norm(s) {
    return String(s == null ? '' : s)
      .toLowerCase()
      /* 全角转半角，免得打「ｂｂｓ」搜不到 */
      .replace(/[\uFF01-\uFF5E]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })
      .replace(/\s+/g, '');
  }
  function score(item, q) {
    var T = norm(item.t), D = norm(item.d), K = norm(item.k);
    if (T === q) return 100;
    if (T.indexOf(q) === 0) return 90;
    if (T.indexOf(q) >= 0) return 80;
    if (K.indexOf(q) >= 0) return 60;
    if (D.indexOf(q) >= 0) return 40;
    /* 逐字命中（「班服」打「班」+「服」也算） */
    var hit = 0;
    for (var i = 0; i < q.length; i++) if (T.indexOf(q[i]) >= 0 || K.indexOf(q[i]) >= 0) hit++;
    if (hit === q.length) return 20;
    return 0;
  }
  function search(q) {
    q = norm(q);
    if (!q) return [];
    var out = [];
    for (var i = 0; i < INDEX.length; i++) {
      var s = score(INDEX[i], q);
      if (s > 0) out.push({ item: INDEX[i], s: s, i: i });
    }
    out.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    return out.slice(0, 9).map(function (x) { return x.item; });
  }

  /* ---------------- 界面 ---------------- */
  var box, input, panel, list, cur = -1, results = [];

  function build() {
    if (document.getElementById('ssBox')) return true;
    var right = document.querySelector('.nav-right');
    if (!right) return false;

    box = document.createElement('div');
    box.id = 'ssBox';
    box.innerHTML =
      '<button id="ssOpen" class="icon-btn" title="搜索功能（Ctrl+K）" aria-label="搜索">' +
      '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">' +
      '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg></button>' +
      '<div id="ssField">' +
      '<input id="ssInput" type="search" placeholder="搜板块或功能，比如「班歌」「深色」「备份」" autocomplete="off" spellcheck="false">' +
      '<kbd id="ssEsc">Esc</kbd>' +
      '</div>';
    right.insertBefore(box, right.firstChild);

    panel = document.createElement('div');
    panel.id = 'ssPanel';
    panel.innerHTML = '<div id="ssList"></div><div id="ssFoot">↑↓ 选择 · 回车打开 · Esc 关闭</div>';
    document.body.appendChild(panel);

    input = box.querySelector('#ssInput');
    list = panel.querySelector('#ssList');

    box.querySelector('#ssOpen').addEventListener('click', function () { open(); });
    input.addEventListener('input', function () { render(input.value); });
    input.addEventListener('focus', function () { open(); });
    input.addEventListener('keydown', onKey);
    panel.addEventListener('mousedown', function (e) { e.preventDefault(); });  /* 别让输入框失焦 */

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
      else if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); open(); }
      else if (e.key === 'Escape' && box.classList.contains('on')) close();
    });
    document.addEventListener('click', function (e) {
      if (!box.contains(e.target) && !panel.contains(e.target)) close();
    });
    return true;
  }

  function open() {
    if (!build()) return;
    box.classList.add('on');
    panel.classList.add('on');
    input.value = '';
    render('');
    setTimeout(function () { input.focus(); }, 20);
  }
  function close() {
    if (!box) return;
    box.classList.remove('on');
    panel.classList.remove('on');
    input.blur();
    cur = -1;
  }

  function render(q) {
    results = q.trim() ? search(q) : defaultList();
    list.innerHTML = '';
    if (!results.length) {
      list.innerHTML = '<div id="ssEmpty">没找到「' + esc(q) + '」。换个说法试试，比如只打两个字。</div>';
      cur = -1;
      return;
    }
    var lastG = '';
    results.forEach(function (it, i) {
      if (it.g !== lastG) {
        lastG = it.g;
        var h = document.createElement('div');
        h.className = 'ss-g';
        h.textContent = it.g;
        list.appendChild(h);
      }
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'ss-row';
      row.dataset.i = i;
      row.innerHTML = '<span class="ss-t">' + esc(it.t) + '</span>' +
        '<span class="ss-d">' + esc(it.d || '') + '</span>' +
        (it.act ? '<span class="ss-tag">设置</span>' : '<span class="ss-tag">前往</span>');
      row.addEventListener('click', function () { run(it); });
      row.addEventListener('mouseenter', function () { setCur(i); });
      list.appendChild(row);
    });
    cur = -1;
  }

  function defaultList() {
    /* 没输入时给几个常去的，别给一屏空白 */
    var hot = ['通知', '班徽 · 班服 · 班歌', '班级风采', '论坛', '界面设置', '功能版'];
    return INDEX.filter(function (x) { return hot.indexOf(x.t) >= 0; });
  }

  function setCur(i) {
    cur = i;
    Array.prototype.forEach.call(list.querySelectorAll('.ss-row'), function (r, k) {
      r.classList.toggle('on', k === i);
    });
  }

  function onKey(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!results.length) return;
      var step = e.key === 'ArrowDown' ? 1 : -1;
      var next = cur + step;
      if (next < 0) next = results.length - 1;
      if (next >= results.length) next = 0;
      setCur(next);
      var el = list.querySelector('.ss-row.on');
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      var it = results[cur >= 0 ? cur : 0];
      if (it) run(it);
    }
  }

  function run(it) {
    close();
    if (it.act) {
      var okDone = false;
      try { okDone = ACT[it.act] ? ACT[it.act]() !== false : false; } catch (err) { okDone = false; }
      /* 设置抽屉/导航设置依赖别的模块，没生效就退回到「界面设置」按钮 */
      if (!okDone) {
        var fab = document.querySelector('.art-fab');
        if (fab) fab.click();
      }
      return;
    }
    if (it.href) location.href = it.href;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 顶栏是异步渲染的，早中晚各试一次 */
  build();
  setTimeout(build, 300);
  setTimeout(build, 1200);
  window.addEventListener('load', build);
})();
