/**
 * 前端加载性能体检（2026-11-19）
 *
 * 目的：全班 50 人同时访问时，首屏到底慢在哪。
 * 量的是「真浏览器实际下载了什么、花了多久、卡在哪」。
 *
 * 用法：node tools/perf_audit.js
 *       LIVE_SHARE=xxx node tools/perf_audit.js   （量线上）
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';
const SHARE = process.env.LIVE_SHARE || '';
const Q = SHARE ? ('?sharecode=' + SHARE) : '';

const PAGES = ['index', 'gallery', 'resources', 'works', 'notices', 'fun'];

(async () => {
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (USER && PASS) {
    await ctx.request.post(BASE + '/api/auth/login' + Q, {
      data: { name: USER, password: PASS }, headers: { Origin: BASE }
    }).catch(() => {});
  }
  const p = await ctx.newPage();

  console.log('\n=== 前端加载体检 ===\n' + BASE + '\n');
  const summary = [];

  for (const pg of PAGES) {
    const rec = { page: pg, reqs: [], totalBytes: 0, bytes: 0, big: [] };

    const onResp = async (resp) => {
      try {
        const req = resp.request();
        const url = resp.url().replace(BASE, '');
        if (url.startsWith('data:')) return;
        const h = resp.headers();
        const len = +(h['content-length'] || 0);
        /* 没 content-length 的（分块传输）就不统计体积，避免误判 */
        rec.reqs.push({ url, status: resp.status(), len, type: req.resourceType() });
        if (len) rec.bytes += len;
      } catch (e) {}
    };
    p.on('response', onResp);

    const t0 = Date.now();
    await p.goto(BASE + '/' + pg + '.html' + Q, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const tDom = Date.now() - t0;
    /* 等首屏主要图片加载完（不等 networkidle，相册页永远不会 idle） */
    await p.waitForTimeout(2500);
    const tAll = Date.now() - t0;

    /* 首屏渲染指标 */
    const perf = await p.evaluate(() => {
      const n = performance.getEntriesByType('navigation')[0] || {};
      const paints = {};
      performance.getEntriesByType('paint').forEach(x => { paints[x.name] = Math.round(x.startTime); });
      const res = performance.getEntriesByType('resource').map(x => ({
        name: x.name.split('/').pop().slice(0, 40),
        size: x.transferSize || x.encodedBodySize || 0,
        dur: Math.round(x.duration),
        type: x.initiatorType
      })).sort((a, b2) => b2.size - a.size);
      return {
        fcp: paints['first-contentful-paint'] || 0,
        domContentLoaded: Math.round(n.domContentLoadedEventEnd || 0),
        loadEvent: Math.round(n.loadEventEnd || 0),
        resCount: res.length,
        totalRes: res.reduce((a, x) => a + x.size, 0),
        top: res.slice(0, 6)
      };
    });

    p.off('response', onResp);

    rec.bytes = perf.totalRes;
    rec.big = perf.top.filter(x => x.size > 200 * 1024);
    summary.push({ pg, ...perf, tDom, tAll });

    console.log('[' + pg + ']');
    console.log('  首屏绘制 FCP ' + perf.fcp + 'ms | DOM ready ' + perf.domContentLoaded + 'ms | 开页耗时 ' + tDom + 'ms');
    console.log('  请求 ' + perf.resCount + ' 个，共 ' + (perf.totalRes / 1048576).toFixed(1) + 'MB');
    if (perf.top.length) {
      console.log('  最重的几项：');
      perf.top.slice(0, 5).forEach(x =>
        console.log('    ' + (x.size / 1024).toFixed(0).padStart(6) + 'KB  ' + x.type.padEnd(8) + '  ' + x.name));
    }
    console.log('');
  }

  /* 汇总：哪些资源在每一页都被拉一次（说明该缓存 / 该合并） */
  console.log('=== 结论 ===');
  const heavy = summary.filter(x => x.totalRes > 2 * 1048576);
  if (heavy.length) {
    console.log('  超过 2MB 的页面：' + heavy.map(x => x.pg + '(' + (x.totalRes / 1048576).toFixed(1) + 'MB)').join('  '));
  } else {
    console.log('  所有页面首屏都在 2MB 以内');
  }
  const slow = summary.filter(x => x.fcp > 1500);
  if (slow.length) console.log('  FCP 超过 1.5 秒：' + slow.map(x => x.pg + '(' + x.fcp + 'ms)').join('  '));
  else console.log('  FCP 都在 1.5 秒内（本地）');

  await b.close();
  process.exitCode = 0;
})();
