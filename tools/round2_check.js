/**
 * 本轮七条问题逐项验收（2026-11-19 傍晚）
 * 全部在真浏览器里量，不靠看代码猜。
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require('playwright-core');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE || 'http://127.0.0.1:8471';
/* 线上需要 sharecode 才能访问，本地不需要 */
const SHARE = process.env.LIVE_SHARE || '';
const Q = SHARE ? ('?sharecode=' + SHARE) : '';
const USER = process.env.WB_TEST_USER || '';
const PASS = process.env.WB_TEST_PASS || process.env.ADMIN_PASS || 'devtest';
const OUT = process.argv[2] || 'tools/_shot2';

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };


/* 轮询等到条件成立（线上图片懒加载、接口慢，固定睡眠不可靠） */
async function until(pg, fn, ms, step) {
  const deadline = Date.now() + (ms || 25000);
  while (Date.now() < deadline) {
    try { if (await pg.evaluate(fn)) return true; } catch (e) {}
    await pg.waitForTimeout(step || 400);
  }
  return false;
}

/* 等某个选择器出现（线上沙箱慢，固定睡眠不可靠） */
async function waitFor(pg, sel, ms) {
  try { await pg.waitForSelector(sel, { timeout: ms || 25000 }); return true; }
  catch (e) { return false; }
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const b = await chromium.launch({ executablePath: EDGE, headless: true });
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (USER && PASS) {
    const r = await ctx.request.post(BASE + '/api/auth/login' + Q, { data: { name: USER, password: PASS }, headers: { Origin: BASE } });
    if (r.status() !== 200) console.log('  （登录失败 ' + r.status() + '，部分项会跳过）');
  }
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));

  console.log('\n=== 本轮七条问题验收 ===\n' + BASE + '\n');

  await p.goto(BASE + '/index.html' + Q, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitFor(p, '.staff-float', 30000);
  await waitFor(p, '.sc3d-item', 30000);
  await p.waitForTimeout(2000);

  /* ---------- 1. 去处第一块遮挡 ---------- */
  console.log('[1] 去处不遮挡、四组旋律不同');
  let r = await p.evaluate(() => {
    const groups = [...document.querySelectorAll('.dir-group')];
    const out = groups.map(g => {
      const staff = g.querySelector('.staff-float');
      if (!staff) return null;
      const gb = g.getBoundingClientRect();
      const sb = staff.getBoundingClientRect();
      /* 谱子跟每一行链接是否重叠 */
      const links = [...g.querySelectorAll('.dir-link')];
      const overlap = links.filter(a => {
        const ab = a.getBoundingClientRect();
        return !(ab.bottom <= sb.top + 1 || ab.top >= sb.bottom - 1);
      }).map(a => (a.querySelector('span') || {}).textContent);
      return {
        label: (g.querySelector('.dir-label') || {}).textContent,
        groupH: Math.round(gb.height),
        staffTop: Math.round(sb.top), staffBottom: Math.round(sb.bottom),
        groupBottom: Math.round(gb.bottom),
        overlap,
        notes: staff.querySelectorAll('.staff-note').length,
        /* 每组音符的纵坐标序列 —— 用来判断四组是不是同一段旋律 */
        ys: [...staff.querySelectorAll('.note-head')].map(h => Math.round(+h.getAttribute('cy'))),
        heads: staff.querySelectorAll('.note-head').length
      };
    }).filter(Boolean);
    return { count: out.length, groups: out };
  });
  ok('四个分组各有一份谱子', r.count === 4, r.count + ' 份');
  const anyOverlap = r.groups.filter(g => g.overlap.length);
  ok('谱子没有压在任何一行链接上', anyOverlap.length === 0,
    anyOverlap.map(g => g.label + ':' + g.overlap.join('/')).join(' | '));
  ok('谱子落在分组内部（没有溢出到下一块）', r.groups.every(g => g.staffBottom <= g.groupBottom + 1),
    r.groups.map(g => g.label + ' ' + g.staffBottom + '/' + g.groupBottom).join(' | '));
  ok('每组谱子画了音符', r.groups.every(g => g.heads >= 4), r.groups.map(g => g.heads).join('/'));
  const sigs = r.groups.map(g => g.ys.join(','));
  const uniq = new Set(sigs);
  ok('四组旋律互不相同', uniq.size === 4, sigs.map((s, i) => (i + 1) + ':' + s).join('  '));

  await p.screenshot({ path: path.join(OUT, 'index-light.png') });

  /* ---------- 2. 3D 展示 ---------- */
  console.log('\n[2] 3D 展示：占满、可见、可切换、不再叠一份原图');
  /* 图片是 lazy 加载的，先等够 3 张再量 */
  await until(p, () => [...document.querySelectorAll('.sc3d-item img')].filter(i => i.naturalWidth > 0).length >= 3, 30000);
  r = await p.evaluate(() => {
    const plate = document.getElementById('photoPlate');
    const box = document.getElementById('sc3d');
    const stage = box && box.querySelector('.sc3d-stage');
    const items = box ? [...box.querySelectorAll('.sc3d-item')] : [];
    const imgs = box ? [...box.querySelectorAll('img')] : [];
    const toggle = document.getElementById('scToggle');
    const car = document.getElementById('carouselWrap');
    return {
      hasPlate: !!plate, mode: plate && plate.dataset.sc,
      hasToggle: !!toggle,
      toggleBtns: toggle ? [...toggle.querySelectorAll('button')].map(x => x.textContent.trim()) : [],
      itemCount: items.length,
      /* 每张卡是否整张落在舞台内（不裁切） */
      allInside: items.every(it => {
        if (!stage) return false;
        const a = it.getBoundingClientRect(), s = stage.getBoundingClientRect();
        return a.top >= s.top - 2 && a.bottom <= s.bottom + 2 && a.left >= s.left - 2 && a.right <= s.right + 2;
      }),
      sizes: items.map(it => { const q = it.getBoundingClientRect(); return Math.round(q.width) + 'x' + Math.round(q.height); }),
      loadedImgs: imgs.filter(i => i.naturalWidth > 0).length,
      carouselVisible: car ? getComputedStyle(car).display !== 'none' : false,
      togglePos: toggle ? (() => { const q = toggle.getBoundingClientRect(); const pr = plate.getBoundingClientRect(); return { right: Math.round(pr.right - q.right), bottom: Math.round(pr.bottom - q.bottom) }; })() : null
    };
  });
  ok('照片区有 3D 容器', r.hasPlate && r.hasToggle);
  ok('3D 里放了多张照片', r.itemCount >= 3, r.itemCount + ' 张：' + r.sizes.join(' '));
  ok('照片真的加载了', r.loadedImgs >= 3, r.loadedImgs + ' 张有内容');
  ok('每张照片都完整露出（没被裁）', r.allInside);
  ok('右下角有切换按钮', r.togglePos && r.togglePos.right < 40 && r.togglePos.bottom < 40,
    JSON.stringify(r.togglePos));
  ok('按钮是「3D / 平铺」两个', r.toggleBtns.join('|') === '3D 层叠|平铺', r.toggleBtns.join('|'));
  ok('3D 模式下不再同时显示原轮播', !r.carouselVisible);

  /* 点「平铺」应该换成轮播 */
  await p.click('#scToggle button[data-sc="flat"]');
  await p.waitForTimeout(600);
  r = await p.evaluate(() => ({
    mode: document.getElementById('photoPlate').dataset.sc,
    sc3d: getComputedStyle(document.getElementById('sc3d')).display,
    car: getComputedStyle(document.getElementById('carouselWrap')).display,
    on: [...document.querySelectorAll('#scToggle button')].map(x => x.className).join(',')
  }));
  ok('点「平铺」切到原图展示', r.mode === 'flat' && r.sc3d === 'none' && r.car !== 'none');
  await p.screenshot({ path: path.join(OUT, 'index-flat.png') });

  await p.click('#scToggle button[data-sc="3d"]');
  await p.waitForTimeout(500);
  ok('再点「3D」能切回来',
    await p.evaluate(() => document.getElementById('photoPlate').dataset.sc) === '3d');

  /* 记住选择 */
  await p.click('#scToggle button[data-sc="flat"]');
  await p.waitForTimeout(300);
  await p.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
  /* ★ 不能等 #scToggle：它是 HTML 里写死的静态元素，一出现就有宽度，
     等它会立刻通过，而那时 renderShowcase 还没跑、偏好的还没应用上。
     要等 .sc3d-item 出现，说明渲染函数已经执行过了。 */
  await until(p, () => document.querySelectorAll('.sc3d-item').length > 0, 30000);
  await p.waitForTimeout(500);
  const kept = await p.evaluate(() => ({ ds: document.getElementById('photoPlate').dataset.sc, ls: localStorage.getItem('classsite:showcase') }));
  ok('刷新后仍记得上次选的方式', kept.ds === 'flat', '页面=' + kept.ds + ' 本机记录=' + kept.ls);
  /* 切回 3D，否则下面翻页按钮是隐藏状态，点不到 */
  await p.click('#scToggle button[data-sc="3d"]');
  await until(p, () => { const b = document.querySelector('#scNext'); return b && b.getBoundingClientRect().width > 0; }, 20000);

  /* 左右翻页 + 点击放大（2026-11-19 新增需求） */
  await waitFor(p, '.sc3d-nav', 20000);
  r = await p.evaluate(() => ({
    items: document.querySelectorAll('.sc3d-item').length,
    navs: document.querySelectorAll('.sc3d-nav').length,
    dots: document.querySelectorAll('.sc3d-dots i').length,
    caps: [...document.querySelectorAll('.sc3d-cap')].map(x => x.textContent)
  }));
  ok('左右两侧都有翻页按钮', r.navs === 2, r.navs + ' 个');
  ok('照片多时给出圆点导航', r.dots > 5, r.dots + ' 个点');

  const before = r.caps.join('|');
  await p.click('#scNext');
  await p.waitForTimeout(500);
  r = await p.evaluate(() => [...document.querySelectorAll('.sc3d-cap')].map(x => x.textContent).join('|'));
  ok('点右侧按钮能翻到下一组', r !== before && r.length > 0);
  await p.click('#scPrev');
  await p.waitForTimeout(500);
  ok('点左侧按钮能翻回去',
    (await p.evaluate(() => [...document.querySelectorAll('.sc3d-cap')].map(x => x.textContent).join('|'))) === before);

  /* 点击图片应打开大图 */
  await p.click('.sc3d-item');
  await p.waitForTimeout(700);
  r = await p.evaluate(() => {
    const lb = document.querySelector('.sc-lb');
    const im = document.querySelector('.sc-lb-img');
    return { has: !!lb, loaded: im ? im.naturalWidth : 0, cap: (document.querySelector('.sc-lb-cap') || {}).textContent || '' };
  });
  ok('点照片能打开大图', r.has && r.loaded > 200, '原图宽 ' + r.loaded + 'px');
  const cap1 = r.cap;
  await p.click('.sc-lb-nav.next');
  await p.waitForTimeout(450);
  ok('大图里也能左右翻',
    (await p.evaluate(() => (document.querySelector('.sc-lb-cap') || {}).textContent || '')) !== cap1);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(350);
  r = await p.evaluate(() => ({ has: !!document.querySelector('.sc-lb'), ov: document.body.style.overflow }));
  ok('Esc 能关掉大图，页面恢复滚动', !r.has && r.ov === '');


  await waitFor(p, '.art-canvas');
  await p.waitForTimeout(1500);

  /* ---------- 3. 星空：不闪 + 白天不是星空 ---------- */
  console.log('\n[3] 星空：稳定不闪、浅色不是星空');
  /* 连拍两帧，比较画布像素差；闪得厉害说明每帧都在跳 */
  const diff = await p.evaluate(async () => {
    const c = document.querySelector('.art-canvas');
    if (!c) return null;
    const ctx2 = c.getContext('2d');
    const grab = () => ctx2.getImageData(0, 0, Math.min(c.width, 900), Math.min(c.height, 700)).data;
    const a = grab();
    await new Promise(r => setTimeout(r, 120));
    const bb = grab();
    let changed = 0, total = 0;
    for (let i = 3; i < a.length; i += 4) {
      if (a[i] > 4 || bb[i] > 4) { total++; if (Math.abs(a[i] - bb[i]) > 40) changed++; }
    }
    return { changed, total, ratio: total ? changed / total : 0 };
  });
  console.log('     两帧像素变化占比：' + (diff ? (diff.ratio * 100).toFixed(1) + '%' : 'n/a'));
  ok('浅色主题下画面不会剧烈跳变', diff && diff.ratio < 0.35, '变化 ' + (diff ? (diff.ratio * 100).toFixed(1) : '?') + '%');

  /* 浅色下不应有「星点式」的小亮点：统计刚好 2~3px 的亮点数量 */
  r = await p.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    if (!c) return { n: -1 };
    const ctx2 = c.getContext('2d');
    const w = Math.min(c.width, 500), h = Math.min(c.height, 400);
    const d = ctx2.getImageData(0, 0, w, h).data;
    let small = 0;
    for (let y = 2; y < h - 2; y++) {
      for (let x = 2; x < w - 2; x++) {
        const i = (y * w + x) * 4 + 3;
        if (d[i] > 90) {
          /* 四周明显更暗 = 孤立亮点 */
          const up = d[((y - 2) * w + x) * 4 + 3], dn = d[((y + 2) * w + x) * 4 + 3];
          const lf = d[(y * w + x - 2) * 4 + 3], rt = d[(y * w + x + 2) * 4 + 3];
          if (up < 40 && dn < 40 && lf < 40 && rt < 40) small++;
        }
      }
    }
    return { n: small, theme: document.documentElement.getAttribute('data-theme') };
  });
  ok('浅色主题下没有成片的孤立星点', r.n >= 0 && r.n < 40, '孤立亮点 ' + r.n + ' 个');

  /* 切到深色，应该有星星 */
  await p.evaluate(() => { if (window.Theme) window.Theme.set({ theme: 'dark' }); });
  await p.waitForTimeout(1200);
  r = await p.evaluate(() => {
    const c = document.querySelector('.art-canvas');
    if (!c) return { n: -1 };
    const ctx2 = c.getContext('2d');
    const w = Math.min(c.width, 500), h = Math.min(c.height, 400);
    const d = ctx2.getImageData(0, 0, w, h).data;
    let lit = 0;
    for (let i = 3; i < d.length; i += 4) if (d[i] > 40) lit++;
    return { n: lit, theme: document.documentElement.getAttribute('data-theme') };
  });
  ok('深色主题下有星空', r.theme === 'dark' && r.n > 250, r.n + ' 个亮点');
  const diff2 = await p.evaluate(async () => {
    const c = document.querySelector('.art-canvas');
    const ctx2 = c.getContext('2d');
    const grab = () => ctx2.getImageData(0, 0, Math.min(c.width, 900), Math.min(c.height, 700)).data;
    const a = grab();
    await new Promise(r => setTimeout(r, 120));
    const bb = grab();
    let changed = 0, total = 0;
    for (let i = 3; i < a.length; i += 4) {
      if (a[i] > 4 || bb[i] > 4) { total++; if (Math.abs(a[i] - bb[i]) > 40) changed++; }
    }
    return { ratio: total ? changed / total : 0 };
  });
  ok('深色银河不狂闪', diff2 && diff2.ratio < 0.35, '变化 ' + (diff2 ? (diff2.ratio * 100).toFixed(1) : '?') + '%');
  await p.screenshot({ path: path.join(OUT, 'index-dark.png') });

  /* ---------- 4. 代码区背景 ---------- */
  console.log('\n[4] 代码区底纹：看得见');
  await p.goto(BASE + '/dev.html' + Q, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitFor(p, '.art-codebg');
  await waitFor(p, '.art-canvas');
  await p.waitForTimeout(2500);
  r = await p.evaluate(() => {
    const bg = document.querySelector('.art-codebg');
    if (!bg) return { has: false };
    const cs = getComputedStyle(bg);
    const box = bg.getBoundingClientRect();
    const lines = (bg.textContent || '').split('\n').length;
    return {
      has: true, opacity: +cs.opacity, fontSize: cs.fontSize, z: cs.zIndex,
      coversW: Math.round(box.width) >= window.innerWidth - 2,
      coversH: Math.round(box.height) >= window.innerHeight - 2,
      lines, blur: cs.filter
    };
  });
  ok('代码区有底纹', r.has);
  ok('底纹透明度足够看见（≥0.12）', r.opacity >= 0.12, 'opacity=' + r.opacity);
  ok('底纹铺满整屏', r.coversW && r.coversH);
  ok('行数足够填满（不是零星几行）', r.lines > 60, r.lines + ' 行');
  await p.screenshot({ path: path.join(OUT, 'dev.png') });

  /* ---------- 5. 全站背景特效 ---------- */
  console.log('\n[5] 每一页的背景都按站长要求挂好了');
  /* 2026-11-19 改：原来要求「每一页都有画布」，现在站长明确指定了
     考试 / 链接 / 班徽 / 成员 / 意见箱不要背景，所以分成两批验：
     该有的必须真在画，该没有的必须连画布都不存在。 */
  const NEED = [
    ["index", "sky"], ["gallery", "sky"], ["works", "poetry"], ["fun", "covers"],
    ["league", "league"], ["teambuilding", "party"], ["notices", "posters"],
    ["todos", "posters"], ["forum", "forum"], ["helps", "western"],
    ["resources", "desk"], ["dev", "rain"], ["admin", "dust"],
    ["profile", "dust"]
  ];
  const NONE = ["exam", "links", "identity", "members", "feedback"];
  const missing = [], wrongKind = [], hasBgButShouldNot = [];
  for (const [pg, want] of NEED) {
    await p.goto(BASE + "/" + pg + ".html" + Q, { waitUntil: "domcontentloaded", timeout: 60000 });
    const got = await waitFor(p, ".art-canvas", 30000);
    await p.waitForTimeout(900);
    const q = await p.evaluate(() => ({
      has: !!document.querySelector(".art-canvas"),
      kind: document.documentElement.getAttribute("data-fx-kind")
    }));
    if (!got || !q.has) missing.push(pg);
    else if (q.kind !== want) wrongKind.push(pg + ":" + q.kind + "≠" + want);
  }
  for (const pg of NONE) {
    await p.goto(BASE + "/" + pg + ".html" + Q, { waitUntil: "domcontentloaded", timeout: 60000 });
    await p.waitForTimeout(800);
    const q = await p.evaluate(() => ({
      has: !!document.querySelector(".art-canvas"),
      kind: document.documentElement.getAttribute("data-fx-kind")
    }));
    if (q.has || q.kind !== "none") hasBgButShouldNot.push(pg);
  }
  ok("该有背景的 15 页都在画", missing.length === 0, "缺：" + missing.join(","));
  ok("每页挂的是它自己的场景", wrongKind.length === 0, wrongKind.join(" | "));
  ok("明确不要背景的 5 页真的没有", hasBgButShouldNot.length === 0, "仍有：" + hasBgButShouldNot.join(","));
  /* ---------- 6. 暗色设置面板 ---------- */
  console.log('\n[6] 暗色下设置面板要看得清');
  await p.emulateMedia({ colorScheme: 'dark' });
  await p.goto(BASE + '/index.html' + Q, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await p.waitForTimeout(1800);
  await p.evaluate(() => { if (window.Theme) window.Theme.set({ theme: 'dark' }); });
  await p.evaluate(() => { const b = document.getElementById('artSettings'); if (b) b.classList.add('open'); });
  await p.waitForTimeout(600);
  r = await p.evaluate(() => {
    const lum = str => {
      const m = String(str).match(/[\d.]+/g);
      if (!m || m.length < 3) return null;
      const [r, g, b] = m.slice(0, 3).map(Number);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const box = document.getElementById('artSettings');
    const cs = getComputedStyle(box);
    const on = [...box.querySelectorAll('[data-seg] button.on')].map(x => {
      const s = getComputedStyle(x);
      const lb = lum(s.color), lg = lum(s.backgroundColor);
      return { text: x.textContent.trim(), color: s.color, bg: s.backgroundColor, contrast: lb !== null && lg !== null ? Math.abs(lb - lg) : null };
    });
    const label = box.querySelector('.as-label');
    const body = box.querySelector('.as-hint');
    const lb2 = lum(getComputedStyle(label).color), lbody = lum(getComputedStyle(body).color), lbg = lum(cs.backgroundColor);
    return {
      bg: cs.backgroundColor, text: cs.color,
      on, contrastLabel: Math.abs(lb2 - lbg), contrastHint: Math.abs(lbody - lbg)
    };
  });
  console.log('     面板底色 ' + r.bg + '，选中态对比 ' + JSON.stringify(r.on));
  ok('选中的按钮文字不发黑（对比 ≥60）', r.on.every(x => x.contrast === null || x.contrast >= 60),
    r.on.map(x => x.text + ':' + (x.contrast === null ? '?' : Math.round(x.contrast))).join(' '));
  ok('正文与底色有对比（≥80）', r.contrastHint >= 80, Math.round(r.contrastHint));
  ok('小标题与底色有对比（≥60）', r.contrastLabel >= 60, Math.round(r.contrastLabel));
  await p.screenshot({ path: path.join(OUT, 'settings-dark.png') });

  /* ---------- 7. 功能版纯信息 ---------- */
  console.log('\n[7] 功能版：去装饰、不做班级展示');
  await p.evaluate(() => window.ArtLayer && window.ArtLayer.setMode('func'));
  await p.waitForTimeout(800);
  r = await p.evaluate(() => {
    const vis = sel => { const e = document.querySelector(sel); return e ? getComputedStyle(e).display !== 'none' : false; };
    return {
      mode: document.documentElement.getAttribute('data-ui-mode'),
      canvas: vis('.art-canvas'),
      plate: vis('.photo-plate'),
      staff: vis('.staff-float'),
      daily: vis('.hero-daily'),
      kicker: vis('.hero-kicker'),
      notes: document.querySelectorAll('.__artnotes').length,
      notices: vis('#noticeCard'),
      todos: vis('#myTodos'),
      dirs: vis('#quickEntries')
    };
  });
  ok('已切到功能版', r.mode === 'func');
  ok('装饰层全部关闭', !r.canvas && !r.staff && r.notes === 0);
  ok('班级影像整块去掉', !r.plate);
  ok('报头装饰（刊头/每日一句）去掉', !r.daily && !r.kicker);
  ok('通知、代办、去处还在（信息是主体）', r.notices && r.todos && r.dirs);
  await p.screenshot({ path: path.join(OUT, 'index-func.png') });
  await p.evaluate(() => window.ArtLayer && window.ArtLayer.setMode('art'));

  /* ---------- 8. 切页不闪 ---------- */
  console.log('\n[8] 切页面不出现未加样式的中间界面');

  /*
    2026-11-19 改：原来这里每检查一次就 ctx.newPage() 开一个新页面，
    线上沙箱并发有限，开到第三个就加载不出来了 —— 量出来「抽屉是空的」，
    但那是测试自己造成的，不是页面问题（单独测 2 秒就有）。
    现在复用同一个 page，先把页面关掉再跳，避免并发。
  */
  const flashes = [];
  for (const target of ['gallery.html', 'notices.html', 'identity.html']) {
    const f = await p.evaluate(async (url) => {
      const r = await fetch(url + (location.search || ''));
      const html = await r.text();
      return {
        cssInHead: /<head>[\s\S]*?href="css\/art-layer.css"/.test(html),
        searchInHead: /<head>[\s\S]*?href="css\/site-search.css"/.test(html),
        modeEarly: /<head>[\s\S]*?js\/theme.js/.test(html)
      };
    }, target);
    if (!f.cssInHead || !f.searchInHead || !f.modeEarly) flashes.push(target);
  }
  ok('三个页面都把样式表放在 <head> 里', flashes.length === 0, '没做到：' + flashes.join(','));

  /* 实测：跳到新页后，设置抽屉与浮动按钮是否已带样式（不是裸白块） */
  await p.goto(BASE + '/gallery.html' + Q, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const gotBox = await waitFor(p, '#artSettings', 30000);
  const gotFab = await waitFor(p, '.art-fab', 20000);
  const early = await p.evaluate(() => {
    const box = document.getElementById('artSettings');
    const fab = document.querySelector('.art-fab');
    const g = el => el ? getComputedStyle(el) : null;
    return {
      boxBg: box ? g(box).backgroundColor : '',
      boxPos: box ? g(box).position : '',
      fabRadius: fab ? g(fab).borderRadius : '',
      mode: document.documentElement.getAttribute('data-ui-mode')
    };
  });
  ok('切过去时抽屉已就位（有底色、已定位）',
    gotBox && early.boxBg && early.boxBg !== 'rgba(0, 0, 0, 0)' && early.boxPos === 'fixed',
    early.boxBg + ' / ' + early.boxPos);
  ok('切过去时浮动按钮已成型（是圆的）', early.fabRadius && early.fabRadius !== '0px', early.fabRadius);
  ok('视图模式在首帧就定了', early.mode === 'art' || early.mode === 'func', early.mode);

  console.log('\n控制台报错：' + (errs.length ? errs.slice(0, 4).join(' | ') : '无'));
  console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
  await b.close();
  process.exit(fail ? 1 : 0);
})();
