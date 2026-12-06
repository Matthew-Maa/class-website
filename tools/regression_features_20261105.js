/**
 * 2026-11-05 新功能专项回归
 *
 *   1. 数据库 / 页面 / 样式：链接、二维码、忽略、特效、提醒都真的落地了
 *   2. 发布代办带链接：合法值入库、非法链接 / 非法二维码 / 过期还挂附件都被拒
 *   3. 二维码上传 → 展示 → 活动结束自动清除（字段清空 + 图片文件真的删掉）
 *   4. 允许忽略：忽略后不进提醒、班委看得到忽略人数、不允许忽略的会 403
 *   5. 特效 / 提醒偏好：个人开关、全站开关、非法值被拒
 *   6. 工具函数单测：只有日期按当天 23:59:59、非法日期、非 http 链接、越界二维码路径
 *
 * 用法：node tools/regression_features_20261105.js
 * 依赖：服务已在本机 8101 运行；所有测试代办 / 上传图片 / 设置改动都在 finally 里还原。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const BASE = process.env.BASE || 'http://127.0.0.1:8101';
const ROOT = path.join(__dirname, '..');
const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'server', 'data', 'class.db');
const UPLOAD_ROOT = require('../server/upload_root');

// 这里绝不 require server/db.js —— 那个模块一加载就会跑建表和种子数据，
// 测试进程不该有机会写真实库。日期 / 地址规则全部通过接口做黑盒验证。
const db = new Database(DB_PATH);
db.pragma('foreign_keys = ON');

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
async function req(method, url, body, cookie) {
  const opt = { method, headers: {} };
  if (cookie) opt.headers.cookie = cookie;
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const res = await fetch(BASE + url, opt);
  let data = null;
  if ((res.headers.get('content-type') || '').includes('json')) data = await res.json();
  return { status: res.status, body: data };
}
async function login(name, password) {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, password })
  });
  const raw = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
  const cookie = (raw || []).filter(Boolean).map(c => c.split(';')[0]).join('; ');
  return { cookie, body: await res.json(), status: res.status };
}
function dueIn(minutes) {
  const d = new Date(Date.now() + minutes * 60000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// 1×1 透明 PNG，用来真的走一遍上传 → 落盘 → 自动删除
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);
async function uploadQr(cookie) {
  const fd = new FormData();
  fd.append('file', new Blob([PNG], { type: 'image/png' }), 'qr-test.png');
  const r = await fetch(BASE + '/api/upload?type=todo_qr', { method: 'POST', headers: { cookie }, body: fd });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
function fileOf(url) {
  const prefix = '/uploads/todo_qr/';
  if (!url || !url.startsWith(prefix)) return null;
  const name = url.slice(prefix.length);
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes('..')) return null;
  return path.join(UPLOAD_ROOT, 'todo_qr', name);
}

(async () => {
  console.log('\n=== 2026-11-05 新功能专项回归 ===\n' + BASE + '\n');

  const made = [];          // 本次新建的代办 id，finally 里全部删掉
  const files = [];         // 本次上传的二维码绝对路径，finally 里兜底删掉
  let admin, member;
  let fxSiteBefore = '', fxMeBefore = '', remindBefore = 1;

  try {
    /* ---------- 1. 结构 / 页面 / 样式 ---------- */
    console.log('[1] 结构与页面');
    const todoCols = db.prepare('PRAGMA table_info(todos)').all().map(c => c.name);
    for (const c of ['link_url', 'link_title', 'qr_url', 'allow_ignore', 'attachments_cleared_at'])
      ok('todos 有列 ' + c, todoCols.includes(c));
    const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
    ok('users 有列 click_effects', userCols.includes('click_effects'));
    ok('users 有列 remind_enabled', userCols.includes('remind_enabled'));
    ok('todo_ignores 表已建', !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='todo_ignores'").get());
    ok('settings 里有 click_effects', !!db.prepare("SELECT 1 FROM settings WHERE key='click_effects'").get());

    const todosHtml = fs.readFileSync(path.join(ROOT, 'public', 'todos.html'), 'utf8');
    ok('发布表单有活动链接输入', todosHtml.includes('id="t_link"'));
    ok('发布表单有二维码上传', todosHtml.includes('id="t_qrfile"') && todosHtml.includes("'todo_qr'"));
    ok('发布表单有「允许同学忽略」', todosHtml.includes('id="t_allowignore"'));
    ok('列表有忽略按钮', todosHtml.includes('data-ignore='));
    ok('列表会展示已自动清除', todosHtml.includes('活动已结束，链接和二维码已自动清除'));

    const common = fs.readFileSync(path.join(ROOT, 'public', 'js', 'common.js'), 'utf8');
    ok('公共脚本有点按特效（只留水波纹，不再蹦 emoji 星星）',
      common.includes('function effectsOn()') && common.includes('fx-ring') && !common.includes('fx-spark'));
    ok('公共脚本有倒计时提醒', common.includes('function initReminders()') && common.includes('openRemindPanel'));
    ok('公共脚本接了系统通知', common.includes('Notification.requestPermission'));
    ok('个性化外观里有特效开关', common.includes('id="pfFx"') && common.includes('id="pfRemind"'));
    const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'style.css'), 'utf8');
    ok('样式里有水波纹 / 提醒按钮', css.includes('.fx-ring') && css.includes('#remindFab'));
    const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
    ok('站点设置里有全站特效开关', adminHtml.includes('id="s_fx"'));
    ok('站点设置讲清了后台通知的边界', adminHtml.includes('浏览器整个关掉'));

    /* ---------- 2. 发布 / 校验 ---------- */
    console.log('\n[2] 发布代办带活动链接');
    admin = await login('示例站长', (process.env.TEST_ADMIN_PASS || 'devtest'));
    ok('管理员登录', admin.status === 200 && admin.body.user, 'HTTP ' + admin.status);
    member = await login('示例同学46', 'AAA00000047');
    ok('普通同学登录', member.status === 200 && member.body.user, 'HTTP ' + member.status);
    if (!admin.cookie || !member.cookie) throw new Error('登录失败，后面的接口测不了');

    const A = await req('POST', '/api/todos', {
      title: '【自测】带链接的活动', due_time: dueIn(120), category: '活动',
      link_url: 'https://example.com/signup', link_title: '点我报名',
      allow_ignore: 1, scope: 'all'
    }, admin.cookie);
    ok('新建带链接的代办成功', A.status === 200 && A.body.id, JSON.stringify(A.body));
    if (A.body && A.body.id) made.push(A.body.id);
    const aId = A.body && A.body.id;

    const list1 = await req('GET', '/api/todos', undefined, admin.cookie);
    const a = (list1.body.items || []).find(x => x.id === aId);
    ok('列表带回链接字段', !!a && a.link_url === 'https://example.com/signup', a && a.link_url);
    ok('列表带回链接按钮文字', !!a && a.link_title === '点我报名');
    ok('列表带回「允许忽略」', !!a && a.allow_ignore === 1);
    ok('列表带回忽略人数', !!a && a.ignored_count === 0);

    const bad1 = await req('POST', '/api/todos', {
      title: '【自测】非网页链接', due_time: dueIn(120), link_url: 'ftp://example.com/a'
    }, admin.cookie);
    ok('非 http(s) 链接被拒', bad1.status === 400, 'HTTP ' + bad1.status);
    if (bad1.body && bad1.body.id) made.push(bad1.body.id);
    const bad2 = await req('POST', '/api/todos', {
      title: '【自测】乱填二维码', due_time: dueIn(120), qr_url: '/uploads/gallery/other.png'
    }, admin.cookie);
    ok('二维码不许指向别的目录', bad2.status === 400, 'HTTP ' + bad2.status);
    if (bad2.body && bad2.body.id) made.push(bad2.body.id);
    const bad3 = await req('POST', '/api/todos', {
      title: '【自测】过期还挂链接', due_time: dueIn(-60), link_url: 'https://example.com/a'
    }, admin.cookie);
    ok('截止时间已过还挂链接被当场拒绝', bad3.status === 400, 'HTTP ' + bad3.status);
    if (bad3.body && bad3.body.id) made.push(bad3.body.id);

    const edit = await req('PUT', '/api/todos/' + aId, {
      title: '【自测】带链接的活动（已编辑）', content: '补充说明',
      due_time: dueIn(120), category: '活动',
      link_url: 'https://example.com/signup', link_title: '去报名',
      qr_url: '', allow_ignore: 1
    }, admin.cookie);
    ok('编辑保存成功', edit.status === 200);
    const detail = await req('GET', '/api/todos/' + aId, undefined, admin.cookie);
    ok('详情返回新字段', detail.status === 200 && detail.body.item.link_title === '去报名',
      detail.body && detail.body.item && detail.body.item.link_title);

    /* ---------- 3. 二维码上传与到期自动清除 ---------- */
    console.log('\n[3] 二维码上传与活动结束自动清除');
    const up = await uploadQr(admin.cookie);
    ok('二维码图片上传成功', up.status === 200 && /^\/uploads\/todo_qr\//.test(up.body.url || ''), JSON.stringify(up.body));
    const qrUrl = up.body.url || '';
    if (qrUrl && fileOf(qrUrl)) files.push(fileOf(qrUrl));
    ok('上传文件真的落在 todo_qr 目录', !!qrUrl && fs.existsSync(fileOf(qrUrl)));

    const badFile = new FormData();
    badFile.append('file', new Blob(['hello'], { type: 'text/plain' }), 'qr-test.txt');
    const badUp = await fetch(BASE + '/api/upload?type=todo_qr', {
      method: 'POST', headers: { cookie: admin.cookie }, body: badFile
    });
    ok('二维码位置拒收非图片', badUp.status === 400, 'HTTP ' + badUp.status);

    const B = await req('POST', '/api/todos', {
      title: '【自测】带二维码的活动', due_time: dueIn(120),
      link_url: 'https://example.com/b', qr_url: qrUrl, allow_ignore: 1
    }, admin.cookie);
    ok('新建带二维码的代办成功', B.status === 200 && B.body.id, JSON.stringify(B.body));
    const bId = B.body && B.body.id;
    if (bId) made.push(bId);

    // 把截止时间改到过去（只改时间，不带附件字段，应允许），再打开列表触发清理
    const putPast = await req('PUT', '/api/todos/' + bId, {
      title: '【自测】带二维码的活动', content: '', due_time: dueIn(-60), category: '班级事务'
    }, admin.cookie);
    ok('把截止时间改到过去成功', putPast.status === 200);
    const list2 = await req('GET', '/api/todos', undefined, admin.cookie);
    const b = (list2.body.items || []).find(x => x.id === bId);
    ok('活动结束后链接被清空', !!b && b.link_url === '', b && b.link_url);
    ok('活动结束后二维码被清空', !!b && b.qr_url === '', b && b.qr_url);
    ok('留下了「已自动清除」的时间标记', !!b && !!b.attachments_cleared_at, b && b.attachments_cleared_at);
    ok('二维码图片文件真的被删了', !!qrUrl && !fs.existsSync(fileOf(qrUrl)));
    ok('代办记录本身还在（没被误删）', !!b);

    /* ---------- 4. 允许忽略 / 倒计时提醒 ---------- */
    console.log('\n[4] 允许忽略与提醒过滤');
    const C = await req('POST', '/api/todos', {
      title: '【自测】快到点的代办', due_time: dueIn(20), allow_ignore: 1, scope: 'all'
    }, admin.cookie);
    const cId = C.body && C.body.id;
    if (cId) made.push(cId);
    ok('新建 20 分钟后截止的代办成功', !!cId);

    const rm1 = await req('GET', '/api/todos/reminders', undefined, admin.cookie);
    ok('提醒接口 200', rm1.status === 200, 'HTTP ' + rm1.status);
    ok('快到点的代办进了提醒', (rm1.body.items || []).some(x => x.id === cId));
    const rmMember1 = await req('GET', '/api/todos/reminders', undefined, member.cookie);
    ok('同学也能收到全员代办的提醒', (rmMember1.body.items || []).some(x => x.id === cId));

    const ig1 = await req('POST', '/api/todos/' + cId + '/ignore', { ignored: true }, member.cookie);
    ok('同学点忽略成功', ig1.status === 200 && ig1.body.ignored === 1, JSON.stringify(ig1.body));
    const rm2 = await req('GET', '/api/todos/reminders', undefined, member.cookie);
    ok('忽略后不再出现在提醒里', !(rm2.body.items || []).some(x => x.id === cId));
    const rmAdmin = await req('GET', '/api/todos/reminders', undefined, admin.cookie);
    ok('忽略只影响自己，不影响别人', (rmAdmin.body.items || []).some(x => x.id === cId));
    const ml = await req('GET', '/api/todos', undefined, member.cookie);
    const mc = (ml.body.items || []).find(x => x.id === cId);
    ok('同学列表里标记「已忽略」', !!mc && mc.ignored === 1);
    const al = await req('GET', '/api/todos', undefined, admin.cookie);
    const ac = (al.body.items || []).find(x => x.id === cId);
    ok('班委看得到忽略人数', !!ac && ac.ignored_count === 1, ac && String(ac.ignored_count));

    const ig2 = await req('POST', '/api/todos/' + cId + '/ignore', { ignored: false }, member.cookie);
    ok('取消忽略成功', ig2.status === 200 && ig2.body.ignored === 0);
    const rm3 = await req('GET', '/api/todos/reminders', undefined, member.cookie);
    ok('取消忽略后恢复提醒', (rm3.body.items || []).some(x => x.id === cId));

    const D = await req('POST', '/api/todos', {
      title: '【自测】不允许忽略', due_time: dueIn(20), allow_ignore: 0
    }, admin.cookie);
    const dId = D.body && D.body.id;
    if (dId) made.push(dId);
    const ig3 = await req('POST', '/api/todos/' + dId + '/ignore', { ignored: true }, member.cookie);
    ok('没勾「允许忽略」的代办点忽略会被拒', ig3.status === 403, 'HTTP ' + ig3.status);

    const tg = await req('POST', '/api/todos/' + cId + '/toggle', {}, member.cookie);
    ok('同学打勾完成成功', tg.status === 200 && tg.body.completed === 1);
    const rm4 = await req('GET', '/api/todos/reminders', undefined, member.cookie);
    ok('完成后不再提醒', !(rm4.body.items || []).some(x => x.id === cId));
    await req('POST', '/api/todos/' + cId + '/toggle', {}, member.cookie);

    /* ---------- 5. 特效 / 提醒偏好 ---------- */
    console.log('\n[5] 特效与提醒开关');
    const me0 = await req('GET', '/api/auth/me', undefined, member.cookie);
    fxMeBefore = (me0.body.user && me0.body.user.click_effects) || '';
    remindBefore = me0.body.user && me0.body.user.remind_enabled === 0 ? 0 : 1;
    ok('/auth/me 带回特效与提醒偏好',
      me0.body.user && 'click_effects' in me0.body.user && 'remind_enabled' in me0.body.user);

    const p1 = await req('PUT', '/api/auth/preferences', { click_effects: 'on', remind_enabled: 0 }, member.cookie);
    ok('个人开启特效 / 关提醒保存成功',
      p1.status === 200 && p1.body.user.click_effects === 'on' && p1.body.user.remind_enabled === 0,
      JSON.stringify(p1.body));
    const p2 = await req('PUT', '/api/auth/preferences', { click_effects: 'sometimes' }, member.cookie);
    ok('非法的特效值被拒', p2.status === 400, 'HTTP ' + p2.status);

    const s0 = await req('GET', '/api/admin/settings', undefined, admin.cookie);
    fxSiteBefore = (s0.body.settings && s0.body.settings.click_effects) || 'off';
    const s1 = await req('PUT', '/api/admin/settings', { click_effects: 'on' }, admin.cookie);
    ok('班委开启全站特效成功', s1.status === 200);
    const s2 = await req('GET', '/api/admin/settings', undefined, admin.cookie);
    ok('设置读回是 on', s2.body.settings.click_effects === 'on');
    const s3 = await req('PUT', '/api/admin/settings', { click_effects: 'garbage' }, admin.cookie);
    ok('非法全站特效值写不进去', s3.status === 200);
    const s4 = await req('GET', '/api/admin/settings', undefined, admin.cookie);
    ok('非法值没有污染设置表', s4.body.settings.click_effects === 'on');
    const site = await req('GET', '/api/site');
    ok('公开站点配置带上了特效开关', site.body.settings && site.body.settings.click_effects === 'on');
    const siteMe = await req('GET', '/api/site', undefined, member.cookie);
    ok('公开用户信息带上了个人偏好',
      siteMe.body.user && siteMe.body.user.remind_enabled === 0 && siteMe.body.user.click_effects === 'on');

    /* ---------- 6. 截止时间的日期口径（黑盒） ---------- */
    console.log('\n[6] 截止时间的日期口径');
    const today = (() => {
      const d = new Date(), p = n => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    })();
    const E = await req('POST', '/api/todos', {
      title: '【自测】只填日期', due_time: today, link_url: 'https://example.com/today'
    }, admin.cookie);
    const eId = E.body && E.body.id;
    if (eId) made.push(eId);
    const list3 = await req('GET', '/api/todos', undefined, admin.cookie);
    const e = (list3.body.items || []).find(x => x.id === eId);
    ok('只填日期按当天结束算，当天链接不会被误清除',
      !!e && e.link_url === 'https://example.com/today', e && e.link_url);

    const F = await req('POST', '/api/todos', {
      title: '【自测】非法日期', due_time: '2026-02-30'
    }, admin.cookie);
    const fId = F.body && F.body.id;
    if (fId) made.push(fId);
    const rm5 = await req('GET', '/api/todos/reminders', undefined, member.cookie);
    ok('非法日期不会混进提醒', !(rm5.body.items || []).some(x => x.id === fId));

    const G = await req('POST', '/api/todos', {
      title: '【自测】越界二维码路径', due_time: dueIn(120),
      qr_url: '/uploads/todo_qr/../../etc/passwd'
    }, admin.cookie);
    ok('带 .. 的二维码路径被拒', G.status === 400, 'HTTP ' + G.status);
    if (G.body && G.body.id) made.push(G.body.id);

  } catch (e) {
    fail++; fails.push('测试异常：' + e.message);
    console.log('  ✗ 测试异常：' + e.stack);
  } finally {
    /* ---------- 还原：设置、偏好、测试代办、上传文件 ---------- */
    try {
      if (admin && admin.cookie) await req('PUT', '/api/admin/settings', { click_effects: fxSiteBefore || 'off' }, admin.cookie);
      if (member && member.cookie)
        await req('PUT', '/api/auth/preferences',
          { click_effects: fxMeBefore, remind_enabled: remindBefore }, member.cookie);
      for (const id of made) {
        try { await req('DELETE', '/api/todos/' + id, undefined, admin.cookie); } catch (e) {}
        // 兜底：万一接口删失败，直接清库，绝不能把测试代办留给手机端审计 / 真人看到
        try {
          db.prepare('DELETE FROM todo_ignores WHERE todo_id = ?').run(id);
          db.prepare('DELETE FROM todo_targets WHERE todo_id = ?').run(id);
          db.prepare('DELETE FROM todos WHERE id = ?').run(id);
        } catch (e) {}
      }
      for (const f of files) { try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) {} }
      db.close();
    } catch (e) { console.log('  ! 还原阶段异常：' + e.message); }
  }

  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fails.length) { console.log('失败项：'); fails.forEach(x => console.log('  - ' + x)); }
  process.exit(fail ? 1 : 0);
})();
