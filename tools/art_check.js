/**
 * 艺术层验收：逐项实测「用户点名的每一样到底在不在、看不看得见」（2026-11-19）
 *
 * 不看源码猜，全部在真浏览器里量：
 *   1. 装饰层是否被 body 背景压住（取 canvas 上真实像素 + 元素命中测试）
 *   2. 五线谱是否浮在大块分组上、hover 才显形、不占版面高度
 *   3. 悬停音符是否真的绑上了、数量是否按档位递增
 *   4. 3D 层是否出现、是否随鼠标转动
 *   5. 开发区代码雨 + 代码底纹
 *   6. 团建红旗五角星、相册星空、休闲区向日葵
 *   7. 各板块标题下的小注释是否已清空
 *   8. 班歌候选：无校歌、每首有作者
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
const OUT = process.argv[2] || 'tools/_artcheck';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));

  console.log('\n=== 艺术层逐项验收 ===\n' + BASE + '\n');

  /* ---------- 登录 ---------- */
  if (USER && PASS) {
    await page.goto(BASE + '/login.html', { waitUntil: 'domcontentloaded' });
    await page.fill('#name', USER).catch(() => {});
    await page.fill('#password', PASS).catch(() => {});
    await Promise.all([
      page.waitForNavigation({ timeout: 12000 }).catch(() => {}),
      page.click('button[type=submit]').catch(() => {})
    ]);
  }

  /* ---------- 1. 装饰层可见性 ---------- */
  console.log('[1] 装饰层没有被背景压住');
  await page.goto(BASE + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2200);

  let r = await page.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    if (!c) return { has: false };
    const ccs = getComputedStyle(c);
    const ctx = c.getContext('2d');
    let nonEmpty = 0;
    try {
      const d = ctx.getImageData(0, 0, Math.min(c.width, 500), Math.min(c.height, 400)).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 4) nonEmpty++;
    } catch (e) { nonEmpty = -1; }
    return {
      has: true, z: ccs.zIndex, opacity: ccs.opacity, display: ccs.display,
      nonEmpty, w: c.width, h: c.height,
      containerZ: (() => { const k = document.querySelector('.container'); return k ? getComputedStyle(k).zIndex : ''; })()
    };
  });
  ok('首页有特效画布', r.has);
  ok('画布确实画出了像素（不是空画布）', r.nonEmpty > 1000, '非透明像素 ' + r.nonEmpty);
  ok('画布层级在背景之上（z-index 不是 -1）', r.z !== '-1', 'z=' + r.z);
  ok('内容层压在画布之上，文字不被遮', +r.containerZ >= 1, 'container z=' + r.containerZ);

  /* 截两张图对比：证明装饰真的看得见 */
  await page.screenshot({ path: path.join(OUT, 'index-art.png') });

  /* ---------- 2. 五线谱 ---------- */
  console.log('\n[2] 五线谱：浮在大块分组上，hover 才显形，不占版面');
  r = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.dir-group')];
    const st = groups.map(g => {
      const s = g.querySelector('.staff');
      if (!s) return null;
      const cs = getComputedStyle(s);
      const box = s.getBoundingClientRect();
      return {
        pos: cs.position, opacity: cs.opacity, h: Math.round(box.height),
        notes: s.querySelectorAll('.staff-note').length,
        lines: s.querySelectorAll('.staff-line').length,
        // 谱子里的文字：必须是 SVG 图形，不能是简谱数字
        textInside: (s.textContent || '').replace(/\s/g, '')
      };
    }).filter(Boolean);
    return {
      groupCount: groups.length,
      staffCount: st.length,
      sample: st[0] || null,
      heroHasStaff: !!document.querySelector('.hero .staff'),
      dirHeight: groups[0] ? Math.round(groups[0].getBoundingClientRect().height) : 0
    };
  });
  ok('「去处」分组有 4 个', r.groupCount === 4, '实际 ' + r.groupCount);
  ok('每个分组各挂一份五线谱', r.staffCount === 4, '实际 ' + r.staffCount);
  ok('五线谱是绝对定位（不占布局高度）', r.sample && r.sample.pos === 'absolute', 'position=' + (r.sample && r.sample.pos));
  ok('默认是隐藏的（hover 才出现）', r.sample && r.sample.opacity === '0', 'opacity=' + (r.sample && r.sample.opacity));
  ok('是五条横线画出来的谱表', r.sample && r.sample.lines >= 5, '横线 ' + (r.sample && r.sample.lines) + ' 条');
  ok('音符是图形不是简谱数字', r.sample && !/[1-7]{2,}/.test(r.sample.textInside), '谱内文字「' + (r.sample && r.sample.textInside) + '」');
  ok('报头里不再插装饰带', !r.heroHasStaff);

  /* 悬停第一个分组，看谱子显形 */
  const g0 = page.locator('.dir-group').first();
  await g0.hover();
  await page.waitForTimeout(900);
  r = await page.evaluate(() => {
    const s = document.querySelector('.dir-group .staff-float');
    return s ? { opacity: getComputedStyle(s).opacity, play: s.classList.contains('play') } : null;
  });
  ok('鼠标移进分组后五线谱浮现', r && +r.opacity > 0.3, 'opacity=' + (r && r.opacity));
  await page.screenshot({ path: path.join(OUT, 'index-staff-hover.png') });

  /* ---------- 3. 悬停音符 ---------- */
  console.log('\n[3] 入口悬停音符（kimi 式，按档位递增）');
  r = await page.evaluate(() => {
    const groups = [...document.querySelectorAll('.dir-group')];
    const rows = groups.map(g => {
      const first = g.querySelector('.dir-link');
      const box = first && first.querySelector('.__artnotes');
      return {
        group: (g.querySelector('.dir-label') || {}).textContent || '',
        hasBox: !!box,
        count: box ? box.querySelectorAll('span').length : 0
      };
    });
    const d = document.querySelector('.dir-link');
    return { rows, firstOpacity: (()=>{const b=d&&d.querySelector('.__artnotes');const sp=b&&b.querySelector('span');return sp?getComputedStyle(sp).opacity:'';})() };
  });
  ok('入口都绑上了音符容器', r.rows.every(x => x.hasBox), JSON.stringify(r.rows.map(x => x.group + ':' + x.count)));
  const counts = r.rows.map(x => x.count).filter(n => n > 0);
  ok('音符数量按档位递增（第1组最少、第4组最多）',
    counts.length >= 3 && counts[0] < counts[counts.length - 1],
    '四组分别 ' + counts.join(' / '));
  ok('默认透明（hover 才浮出）', r.firstOpacity === '0', 'opacity=' + r.firstOpacity);

  await page.locator('.dir-link').first().hover();
  await page.waitForTimeout(700);
  r = await page.evaluate(() => {
    const b = document.querySelector('.dir-link .__artnotes');
    const s = b && b.querySelector('span');
    return { on: b && b.classList.contains('on'), op: s ? getComputedStyle(s).opacity : '' };
  });
  ok('hover 后音符浮出', r.on && +r.op > 0.3, 'opacity=' + r.op);

  /* ---------- 4. 3D / 平铺（2026-11-19 移到 index.html 自己渲染） ---------- */
  console.log('\n[4] 首页 3D 展示与切换');
  r = await page.evaluate(() => {
    const plate = document.getElementById("photoPlate");
    const box = document.getElementById("sc3d");
    const stage = box && box.querySelector(".sc3d-stage");
    const items = box ? [...box.querySelectorAll(".sc3d-item")] : [];
    const loaded = box ? [...box.querySelectorAll("img")].filter(i => i.naturalWidth > 0) : [];
    const tg = document.getElementById("scToggle");
    return {
      has: !!box, mode: plate && plate.dataset.sc, n: items.length,
      loaded: loaded.length,
      persp: stage ? getComputedStyle(stage).perspective : "",
      transforms: items.map(c => getComputedStyle(c).transform.slice(0, 30)),
      toggle: tg ? [...tg.querySelectorAll("button")].map(x => x.textContent.trim()) : []
    };
  });
  ok('首页出现 3D 展示区', r.has);
  // 本仓库不带真实照片（public/assets/gallery 被 .gitignore 排除），3D 区在没有照片时
  // 只能渲染空框。所以「照片真的加载了」只在本地已经放了照片时才验，否则如实跳过。
  const galleryDir = path.join(__dirname, '..', 'public', 'assets', 'gallery');
  let hasGallery = false;
  try {
    hasGallery = fs.readdirSync(galleryDir).some(d => {
      try { return fs.readdirSync(path.join(galleryDir, d)).length > 0; } catch (e) { return false; }
    });
  } catch (e) { hasGallery = false; }
  if (hasGallery) {
    ok('照片真的加载了（不是空框）', r.loaded >= 2, r.loaded + ' 张');
  } else {
    console.log('  - 跳过「照片真的加载了」：public/assets/gallery 里没有照片（公开仓库不带真实照片），'
      + '放入照片后这一项自动生效');
  }
  ok('有透视和 3D 变换', r.persp && r.persp !== 'none' && (r.transforms||[]).every(t => t !== 'none'), 'perspective=' + r.persp);
  ok('可以切 3D / 平铺', r.toggle.join('|') === '3D 层叠|平铺', r.toggle.join('|'));
  await page.screenshot({ path: path.join(OUT, "index-3d.png") });

  /* ---------- 5. 开发区 ---------- */
  console.log('\n[5] 开发区：代码雨 + 代码底纹');
  await page.goto(BASE + '/dev.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  r = await page.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    const bg = document.querySelector('.art-codebg');
    let n = 0;
    if (c) {
      const d = c.getContext('2d').getImageData(0, 0, Math.min(c.width, 500), Math.min(c.height, 400)).data;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 4) n++;
    }
    return {
      canvasPixels: n,
      hasBg: !!bg,
      bgOpacity: bg ? getComputedStyle(bg).opacity : '',
      bgZ: bg ? getComputedStyle(bg).zIndex : '',
      bgLines: bg ? (bg.textContent || '').split('\n').length : 0
    };
  });
  ok('代码雨在画（有像素）', r.canvasPixels > 1000, '像素 ' + r.canvasPixels);
  ok('有虚化代码底纹', r.hasBg, '');
  ok('底纹真的可见（不是 z-index:-1 被压住）', r.bgZ !== '-1' && +r.bgOpacity > 0.01, 'z=' + r.bgZ + ' opacity=' + r.bgOpacity);
  ok('底纹有足够文字铺满', r.bgLines > 20, r.bgLines + ' 行');
  await page.screenshot({ path: path.join(OUT, 'dev.png') });

  /* ---------- 6. 团建 / 相册 / 休闲（2026-11-19 改为场景库，量场景而不是 CSS 元素） ---------- */
  console.log('\n[6] 团建红旗团徽、相册星空、休闲区游戏封面');
  for (const [pg, want, label] of [["league", "league", "团建（团徽+红旗）"],
                                  ["gallery", "sky", "相册（星空）"],
                                  ["fun", "covers", "休闲区（游戏封面）"]]) {
    await page.goto(BASE + "/" + pg + ".html", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1800);
    r = await page.evaluate(() => {
      const c = document.querySelector(".art-canvas");
      const kind = document.documentElement.getAttribute("data-fx-kind");
      let n = 0;
      if (c) {
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 4) n++;
      }
      return { kind, n };
    });
    ok(label + " 场景正确且在画", r.kind === want && r.n > 3000, "kind=" + r.kind + " 像素=" + r.n);
  }
  /* ---------- 7. 小注释 ---------- */
  console.log('\n[7] 各板块标题下不再有小注释');
  const pages = ['dev', 'fun', 'gallery', 'league', 'links', 'notices', 'resources', 'teambuilding', 'todos', 'works', 'feedback', 'helps', 'identity', 'members', 'drafts', 'exam'];
  let leftOver = [];
  for (const p of pages) {
    await page.goto(BASE + '/' + p + '.html', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(350);
    const n = await page.evaluate(() => {
      const h = document.querySelector('.page-head h1');
      if (!h) return 0;
      const sib = h.parentElement.querySelector('.sub');
      return sib && sib.textContent.trim() ? 1 : 0;
    });
    if (n) leftOver.push(p);
  }
  ok('17 个页面的标题下都没小注释了', leftOver.length === 0, '仍有：' + leftOver.join(', '));

  /* ---------- 8. 班歌 ---------- */
  console.log('\n[8] 班歌候选：无校歌、每首带作者');
  await page.goto(BASE + '/identity.html', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1800);
  r = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#songList .song-row')];
    return rows.map(x => ({
      title: (x.querySelector('.song-title') || {}).textContent || '',
      note: (x.querySelector('.song-note') || {}).textContent || ''
    }));
  });
  ok('候选里有歌', r.length >= 20, r.length + ' 首');
  ok('校歌已去掉', !r.some(x => /永恒的东风/.test(x.title)));
  const noAuthor = r.filter(x => !x.note.trim()).map(x => x.title);
  ok('每首都有作者/出处', noAuthor.length === 0, '缺作者：' + noAuthor.join('、'));
  console.log('     样例：' + r.slice(0, 4).map(x => x.title + '—' + x.note).join(' | '));

  console.log('\n控制台报错：' + (errs.length ? errs.join(' | ') : '无'));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await browser.close();
  process.exit(fail ? 1 : 0);
})();
