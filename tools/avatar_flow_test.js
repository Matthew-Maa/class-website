/**
 * 头像上传流程复现 / 回归（2026-11-11）
 * 用户报：示例同学07说改了头像，别人看不到。
 * 按「一个普通同学实际会做的动作」逐步走一遍，看在哪一步丢掉。
 */
const { chromium } = require('playwright-core');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8113';

let pass = 0, fail = 0;
const fails = [];
const ok = (n, c, e = '') => {
  if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); }
  else { fail++; fails.push(n + (e ? ' — ' + e : '')); console.log('  ✗ ' + n + (e ? '  ' + e : '')); }
};

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  const r = await ctx.request.post(BASE + '/api/auth/login', { data: { name: '示例同学07', password: 'AAA00000007' } });
  ok('普通同学登录', r.status() === 200, 'HTTP ' + r.status());

  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(BASE + '/profile.html', { waitUntil: 'networkidle' });
  await p.waitForTimeout(700);

  await p.click('#editBtn');
  await p.waitForTimeout(400);
  ok('编辑资料弹窗打开', await p.locator('#e_avatar_file').count() === 1);

  // 关键：只点「上传」，看有没有提示，以及是否自动保存
  const fileInput = p.locator('#e_avatar_file');
  await fileInput.setInputFiles({
    name: 'a.png', mimeType: 'image/png',
    buffer: Buffer.from('89504e470d0a1a0a0000000d49484452000000080000000808020000004b6d29dc0000001849444154789c63fcffff3f0303030303030303030303030000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
  });
  await p.waitForTimeout(1500);
  const avatarVal = await p.locator('#e_avatar').inputValue();
  ok('选完图片后地址框自动填上了', !!avatarVal, avatarVal);

  // 查服务端此刻有没有存下来（不点保存的情况下）
  const before = await (await ctx.request.get(BASE + '/api/auth/me')).json();
  ok('★不点保存时服务端还没有头像（这就是他踩的坑）', !before.user.avatar,
    '此时 avatar=' + JSON.stringify(before.user.avatar));

  // 现在点保存，再查
  await p.click('#save');
  await p.waitForTimeout(1500);
  const after = await (await ctx.request.get(BASE + '/api/auth/me')).json();
  ok('点了保存之后服务端存下了', !!after.user.avatar, after.user.avatar);

  ok('整页没有脚本报错', errs.length === 0, errs.join(' | '));
  await b.close();
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  if (fail) fails.forEach(f => console.log('  · ' + f));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
