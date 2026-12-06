#!/usr/bin/env node
/**
 * 内置小游戏「真的能玩」回归
 * ============================================================================
 * 静态校验（tools/build_games.js）只能证明文件齐、没外链；这里用真浏览器把
 * 6 个游戏逐个打开、按开始键、比较操作前后的画面，确认不是摆着好看的死页面。
 *
 * 每个游戏检查：
 *   - 页面 200、有中文玩法提示条；
 *   - 有 canvas 或 2048 的方块容器；
 *   - 按真实操作键 / 点鼠标之后画面确实变了；
 *   - 全程没有页面报错，没有请求站外资源（断网可玩）；
 *   - 没有 404 的资源（图片 / 音效 / 字体缺一个都会在这里露出来）。
 * 另外检查：没登录直接访问游戏会被挡回登录页；旧抽签接口已下线。
 *
 * 用法：node tools/games_play_test.js（需 Edge + playwright-core，服务由 npm test 起）
 */
'use strict';
const { chromium } = require('playwright-core');
const path = require('path');
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8101';
// 必须用 publicList()：原始 BUILTIN_GAMES 里没有 url 字段，拼接出来会是
// http://127.0.0.1:8102undefined，浏览器直接报 Cannot navigate to invalid URL。
const { publicList } = require(path.join(__dirname, '..', 'server', 'builtin_games.js'));
const GAMES = publicList();

let pass = 0, fail = 0;
const fails = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; fails.push(name + (extra ? ' — ' + extra : '')); console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 每个游戏「用户会做的那个动作」：开始游戏 + 随便操作一下 */
const ACTIONS = {
  '2048': async p => {
    await p.waitForSelector('.tile-container .tile', { timeout: 8000 });
    for (const k of ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) {
      await p.keyboard.press(k); await sleep(140);
    }
  },
  tetris: async p => {
    await p.keyboard.press('Space'); await sleep(200);
    await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowUp');
  },
  snake: async p => {
    await p.keyboard.press('ArrowRight'); await sleep(200);
    await p.keyboard.press('ArrowDown');
  },
  breakout: async p => { await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowLeft'); },
  flappy: async p => {
    const box = await p.locator('canvas').boundingBox();
    const x = box ? box.x + box.width / 2 : 640, y = box ? box.y + box.height / 2 : 450;
    await p.mouse.click(x, y); await sleep(220); await p.mouse.click(x, y);
  },
  pong: async p => { await p.keyboard.press('1'); }
};

/** 取一帧画面：canvas 用像素，2048 用方块 DOM */
async function snapshot(p) {
  return p.evaluate(() => {
    // 有的游戏不止一块 canvas：俄罗斯方块有「下一块」预览、stats.js 的帧率小图、主画布。
    // 必须取面积最大的那块（主画面）；取第一块会拿到预览图，新随机的下一块恰好同形状时
    // 前后两帧逐字节相同，被误判成「操作之后画面没变」。
    const c = [...document.querySelectorAll('canvas')]
      .sort((a, b) => (b.width * b.height) - (a.width * a.height))[0];
    if (c) { try { return 'canvas:' + c.toDataURL(); } catch (e) { return 'canvas:ERR:' + e.message; } }
    const t = document.querySelector('.tile-container');
    return t ? 'dom:' + t.innerHTML : '';
  });
}

(async () => {
  console.log('\n=== 内置小游戏真玩一遍 ===\n');
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });

  // 无 cookie 的独立上下文：验证游戏页也要登录
  const anon = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const anonPage = await anon.newPage();
  await anonPage.goto(BASE + '/games/2048/index.html', { waitUntil: 'domcontentloaded' });
  ok('没登录直接打开游戏会被挡回登录页', /\/login\.html/.test(anonPage.url()), anonPage.url());
  await anon.close();

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
  const login = await ctx.request.post(BASE + '/api/auth/login', {
    data: { name: '示例站长', password: (process.env.TEST_ADMIN_PASS || 'devtest') }
  });
  ok('管理员登录成功', login.status() === 200, 'HTTP ' + login.status());
  if (login.status() !== 200) {
    await browser.close(); console.log('\n=== 结果：' + pass + ' 通过 / ' + (fail + 1) + ' 失败 ==='); process.exit(1);
  }

  // 旧功能必须彻底下线
  const d = await ctx.request.get(BASE + '/api/fun/daily');
  ok('旧的每日抽签接口已下线', d.status() === 404, 'HTTP ' + d.status());
  const r = await ctx.request.post(BASE + '/api/fun/roll', { data: { kind: 'pig' } });
  ok('旧的「换一个」接口已下线', r.status() === 404, 'HTTP ' + r.status());

  for (const g of GAMES) {
    const page = await ctx.newPage();
    const errors = [], external = [], missing = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => {
      if (m.type() !== 'error') return;
      const t = m.text();
      // headless 下音频自动播放被拦属于环境限制，不是游戏坏了
      if (/autoplay|NotAllowedError|play\(\) failed/i.test(t)) return;
      errors.push('console: ' + t);
    });
    page.on('request', q => {
      const u = q.url();
      if (/^https?:\/\//.test(u) && !u.startsWith(BASE)) external.push(u);
    });
    page.on('response', q => { if (q.status() >= 400) missing.push(q.status() + ' ' + q.url().replace(BASE, '')); });
    // 打桩音频播放：headless 环境没有声卡，避免把 NotAllowed 当成游戏 bug
    await page.addInitScript(() => {
      try { HTMLMediaElement.prototype.play = function () { return Promise.resolve(); }; } catch (e) {}
    });

    let resp = null;
    try {
      resp = await page.goto(BASE + g.url, { waitUntil: 'load', timeout: 20000 });
    } catch (e) { errors.push('goto: ' + e.message); }
    ok(`${g.title}：页面能打开`, !!resp && resp.status() === 200, resp ? 'HTTP ' + resp.status() : '没拿到响应');
    await sleep(350);
    ok(`${g.title}：有中文玩法提示条`, await page.locator('#wb-game-bar').count() === 1);
    const hasStage = await page.evaluate(() => !!document.querySelector('canvas, .tile-container'));
    ok(`${g.title}：有游戏画面`, hasStage);

    const before = await snapshot(page);
    try { await (ACTIONS[g.slug] || (async () => {}))(page); }
    catch (e) { errors.push('操作: ' + e.message); }
    await sleep(700);
    const after = await snapshot(page);
    ok(`${g.title}：操作之后画面真的变了`, !!before && !!after && before !== after,
      '前=' + String(before).length + ' 后=' + String(after).length);
    ok(`${g.title}：没有页面报错`, errors.length === 0, errors.slice(0, 2).join(' | '));
    ok(`${g.title}：没有请求站外资源`, external.length === 0, external.slice(0, 2).join(' | '));
    ok(`${g.title}：图片音效字体没有 404`, missing.length === 0, missing.slice(0, 3).join(' | '));
    await page.close();
  }

  await browser.close();
  if (fails.length) console.log('\n失败项：\n  - ' + fails.join('\n  - '));
  console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
  process.exit(fail ? 1 : 0);
})().catch(e => {
  console.error('测试异常：' + e.stack);
  console.log(`\n=== 结果：${pass} 通过 / ${fail + 1} 失败 ===`);
  process.exit(1);
});
