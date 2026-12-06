/**
 * 首屏「每日一句」专项测试（2026-11-22）
 *
 * 覆盖四条线：
 *   1. 接口：/api/site 的 heroDaily —— 老库没这项时给默认句库，格式不空、句数合理
 *   2. 后端校验：PUT /admin/settings 写非法 JSON / 超长句 / 重复句 / 超量，都会被挡或被清洗
 *   3. 写库读回：合法数组存进去，读回来一致（且 JSON 不会被 2000 字截断 —— 这是真踩过的坑）
 *   4. 首页渲染：index.html 不再写死句子，用接口给的数组按日期轮换
 *
 * 跑法：由 run_all.js 统一调度（它会先把管理员密码同步成测试口令，再起服务）。
 * 单独跑：先起一个服务（PORT=8471 node server/server.js），再 node tools/hero_daily_test.js
 */
const path = require('path');
const ROOT = path.join(__dirname, '..');
// run_all 会通过环境变量 BASE 告知服务地址；单独跑时默认 8471（自己起服务的端口）
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const { URL } = require('url');
const HOST = new URL(BASE).hostname;
const PORT = new URL(BASE).port || 80;
const { DEFAULT_HERO_DAILY } = require('../server/hero_daily');

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' —— ' + String(extra).slice(0, 90) : '')); }
}

function req(method, p, body, cookie) {
  const http = require('http');
  return new Promise((resolve) => {
    const data = body ? JSON.stringify(body) : null;
    const q = http.request({
      hostname: HOST, port: PORT, path: p, method,
      headers: Object.assign({ Origin: BASE, 'Content-Type': 'application/json' },
        data ? { 'Content-Length': Buffer.byteLength(data) } : {},
        cookie ? { Cookie: cookie } : {})
    }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => resolve({ s: res.statusCode, j: (() => { try { return JSON.parse(d); } catch (e) { return null; } })(), h: res.headers['set-cookie'] || [] })); });
    q.on('error', e => resolve({ s: 0, j: null, h: [], e: e.message }));
    if (data) q.write(data);
    q.end();
  });
}

(async () => {
  console.log('\n=== 每日一句（hero_daily）===\n');

  /* ---------- 1. 公开接口 ---------- */
  const site = await req('GET', '/api/site');
  ok(site.s === 200, '/api/site 可匿名访问', site.e || site.s);
  const daily = site.j && site.j.heroDaily;
  ok(Array.isArray(daily), 'heroDaily 是数组');
  ok(daily && daily.length >= 5, '句数 ≥ 5（默认句库 14 句）', daily && daily.length);
  ok(daily && daily.every(x => typeof x === 'string' && x.length <= 40), '每句都是 ≤40 字的字符串');
  ok(daily && new Set(daily).size === daily.length, '没有重复句');

  /* ---------- 登录管理员 ---------- */
  const name = process.env.WB_TEST_USER || '示例站长';
  const pw = process.env.TEST_ADMIN_PASS || 'devtest';
  const lr = await req('POST', '/api/auth/login', { name, password: pw });
  const cookie = (lr.h || []).map(c => c.split(';')[0]).join('; ');
  if (!cookie) {
    // 密码没同步成测试口令（比如单独跑且库里密码被站长改过），跳过后半段，前面的接口检查仍然有效
    console.log('  （管理员登录失败，跳过写库类用例 —— run_all.js 会先同步测试口令）');
    console.log('\n结果：' + pass + ' 通过 / ' + fail + ' 失败');
    process.exit(fail ? 1 : 0);
  }

  /* ---------- 2. 后端校验 ---------- */
  const bad1 = await req('PUT', '/api/admin/settings', { hero_daily: '这不是JSON' }, cookie);
  ok(bad1.s === 400, '非法 JSON 被拒（400）', bad1.s);
  const bad2 = await req('PUT', '/api/admin/settings', { hero_daily: { a: 1 } }, cookie);
  ok(bad2.s === 400, '非数组被拒（400）', bad2.s);

  const dirty = ['正常的一句', '', '   ', '正常的一句', 'x'.repeat(80), 42, null];
  const ok1 = await req('PUT', '/api/admin/settings', { hero_daily: dirty }, cookie);
  ok(ok1.s === 200, '脏数据整体提交返回 200', ok1.s + ' ' + JSON.stringify(ok1.j).slice(0, 60));
  const after1 = (await req('GET', '/api/admin/settings', null, cookie)).j.settings.hero_daily;
  let arr1 = []; try { arr1 = JSON.parse(after1); } catch (e) {}
  ok(Array.isArray(arr1), '清洗后仍是合法 JSON（能 parse）', String(after1).slice(0, 50));
  ok(arr1.length === 2 && arr1[0] === '正常的一句', '空串/空白/重复/非字符串都被清掉', JSON.stringify(arr1));
  ok(arr1[1] === 'x'.repeat(40), '超长句被截到 40 字', arr1[1] && arr1[1].length);

  /* ---------- 3. 超量 + 不被截断（2000 字上限的坑） ---------- */
  const many = Array.from({ length: 60 }, (_, i) => '第' + (i + 1) + '句：' + '字'.repeat(30));
  const ok2 = await req('PUT', '/api/admin/settings', { hero_daily: many }, cookie);
  ok(ok2.s === 200, '60 句整体提交返回 200', ok2.s);
  const raw2 = (await req('GET', '/api/admin/settings', null, cookie)).j.settings.hero_daily;
  ok(raw2.length > 2000, '存库原文超过 2000 字（没被统一截断）', raw2.length);
  let arr2 = null; try { arr2 = JSON.parse(raw2); } catch (e) {}
  ok(Array.isArray(arr2), '60 句存库后仍能完整 parse（没被截断成坏 JSON）');
  ok(Array.isArray(arr2) && arr2.length === 60, '60 句全在', arr2 && arr2.length);

  /* ---------- 4. 恢复默认句库，确认首页算法 ---------- */
  const ok3 = await req('PUT', '/api/admin/settings', { hero_daily: DEFAULT_HERO_DAILY }, cookie);
  ok(ok3.s === 200, '恢复默认句库', ok3.s);
  const site2 = await req('GET', '/api/site');
  const d2 = site2.j.heroDaily;
  ok(JSON.stringify(d2) === JSON.stringify(DEFAULT_HERO_DAILY), '首页接口拿到的就是默认句库');
  const expect = DEFAULT_HERO_DAILY[Math.floor(Date.now() / 86400000) % DEFAULT_HERO_DAILY.length];
  ok(typeof expect === 'string', '今日句可计算：' + expect);

  /* ---------- 5. index.html 不再写死句子 ---------- */
  const fs = require('fs');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  ok(!/const DAILY = \[/.test(html), 'index.html 里没有写死的 DAILY 数组（只留兜底 FALLBACK）');
  ok(/DAILY_FALLBACK/.test(html), '接口拿不到时的兜底数组存在');
  ok(/SETTINGS\.heroDaily/.test(html), '首页从 SETTINGS.heroDaily 取句子');

  /* ---------- 6. 后台界面元素存在 ---------- */
  const admin = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  ok(admin.includes('id="dNew"') && admin.includes('id="dAdd"'), '后台有添加入口');
  ok(admin.includes('id="dToday"'), '后台显示"今天会显示哪一句"');
  ok(/hero_daily: dailyList/.test(admin), '保存时把 dailyList 一起提交');

  // 汇总行必须是「=== 结果：N 通过 / M 失败 ===" —— run_all.js 就是按这个固定格式
  // 解析每组结果的（否则会被当成"脚本中途崩了"，整组判失败）。
  console.log('=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e.message); process.exit(1); });
