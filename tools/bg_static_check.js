/**
 * 背景是否「自己在闪」（2026-11-20）
 *
 * 起因：站长说通知纸上的条纹在闪。根因是「每帧现取随机数」：
 * 标题条长度、正文行长度每一帧都重新随机 → 整张纸在抖。
 *
 * ★ 判据几经修改，过程记下来，免得以后又绕回去：
 *
 *   第一版：两次独立运行，比较全部绘制指令。
 *     → 误杀。星星撒点、纸的初始位置本来就用随机，但只发生一次，之后画面是稳的。
 *
 *   第二版：同一实例连画多帧，比较「形状量的集合」。
 *     → 又误杀。金币翻转、彩带翻面是 cos(t) 驱动的平滑动画（几个百分点），
 *       而不同帧的元素数量会变（有元素飘出/进入视野），排序后逐位比较会错位，
 *       量出 165% 这种假数字。
 *
 *   第三版（就是本文件）：不猜画面，**直接数随机数被调用的次数**。
 *     · 加载 bg-scenes.js 时给 mkRng 和 Math.random 各包一层计数器；
 *     · 每个场景先画 1 帧（初始化，允许随机），然后连续画 200 帧；
 *     · 统计「初始化之后平均每帧调用几次随机数」。
 *       平均 < 0.05 次/帧  → 正常（只有"纸飘出屏幕后回收"这类低频事件才会取）
 *       平均 > 0.20 次/帧  → 判定为每帧都在变，就是"闪"
 *     这个判据不受画面内容影响，也不受元素增减影响，能直接定性。
 *
 * 用法：node tools/bg_static_check.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'public', 'js', 'bg-scenes.js');

/* 极简 canvas 上下文：什么都接住，不真画（本判据不看画面） */
function makeStubCtx() {
  const noop = () => {};
  const ctx = {
    save: noop, restore: noop, translate: noop, rotate: noop, scale: noop, setTransform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    bezierCurveTo: noop, quadraticCurveTo: noop, arc: noop, arcTo: noop, ellipse: noop,
    rect: noop, fill: noop, stroke: noop, clip: noop,
    fillRect: noop, strokeRect: noop, clearRect: noop,
    fillText: noop, strokeText: noop, setLineDash: noop, getLineDash: () => [],
    measureText: () => ({ width: 10 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    drawImage: noop, putImageData: noop, getImageData: () => ({ data: [] })
  };
  ['fillStyle', 'strokeStyle', 'lineWidth', 'globalAlpha', 'font', 'textAlign',
    'textBaseline', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY',
    'lineCap', 'lineJoin', 'globalCompositeOperation', 'filter', 'imageSmoothingEnabled'
  ].forEach(k => { ctx[k] = ''; });
  return ctx;
}

/**
 * 加载场景库，并给两个随机源装计数器。
 * counter.rand  → Math.random 被调用次数
 * counter.rng   → mkRng 生成的函数被调用次数
 */
function loadScenes(dark, counter) {
  let code = fs.readFileSync(SRC, 'utf8');

  /* ① 给 mkRng 的返回函数装计数：把 "return s / 4294967296;" 换成计数版 */
  const rngBody = 'return s / 4294967296;';
  if (!code.includes(rngBody)) {
    throw new Error('mkRng 的结构变了，需要更新本检查器的注入点');
  }
  code = code.replace(rngBody, '__rngTick(); return s / 4294967296;');

  const el = {
    setAttribute() {}, getAttribute() { return dark ? 'dark' : 'light'; },
    appendChild() {}, style: {}, classList: { add() {}, remove() {}, contains() { return false; } }
  };
  let mathRandomCount = 0;
  const sandboxMath = Object.create(Math);
  /* ② 给 Math.random 装计数 */
  sandboxMath.random = function () { mathRandomCount++; return Math.random(); };

  const sandbox = {
    document: {
      documentElement: el, body: el,
      createElement: () => el, querySelector: () => null,
      querySelectorAll: () => [], addEventListener() {}
    },
    Math: sandboxMath, Date, JSON, console,
    requestAnimationFrame: () => 0, cancelAnimationFrame() {},
    devicePixelRatio: 1, addEventListener() {},
    setTimeout, clearTimeout
  };
  sandbox.global = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.__artIsDark = () => dark;
  let rngCount = 0;
  sandbox.__rngTick = function () { rngCount++; };
  sandbox.__mathRandomCount = () => mathRandomCount;

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: 'bg-scenes.js' });

  counter.reset = function () { rngCount = 0; mathRandomCount = 0; };
  counter.read = function () { return { rng: rngCount, rand: mathRandomCount }; };
  return sandbox;
}

const W = 1440, H = 900;
const PAGES = ['index', 'notices', 'notice', 'todos', 'teambuilding', 'league',
  'forum', 'post', 'helps', 'works', 'gallery', 'resources', 'fun', 'dev',
  'members', 'exam', 'links', 'identity', 'feedback', 'admin'];

/* 阈值：初始化之后，平均每帧的随机调用次数
   · 0.2 以上 = 每帧都在重算形状 → 就是"闪"，必须改
   · 0.02~0.2 = 有低频随机事件（火柴人换姿势、彩带飘出屏幕后回收、纸回收）
               这是有意的动画节奏，不是 bug，但要打出来让人看得到
   · 0.02 以下 = 基本可以认为完全静态 */
const BAD_PER_FRAME = 0.20;
const NOTE_PER_FRAME = 0.02;

let pass = 0, fail = 0;
const ok = (n, c, e) => { if (c) { pass++; console.log('  ✓ ' + n + (e ? '  ' + e : '')); } else { fail++; console.log('  ✗ ' + n + (e ? '  → ' + e : '')); } };

console.log('\n=== 背景每帧会不会重新取随机数（"闪"的根因） ===\n');

for (const dark of [false, true]) {
  console.log('—— ' + (dark ? '深色' : '浅色') + ' ——');
  const counter = {};
  const sandbox = loadScenes(dark, counter);

  for (const pg of PAGES) {
    const meta = sandbox.ArtScenes.lookup(pg);
    if (!meta || meta.none || !meta.fn) continue;

    const fn = meta.fn();
    if (typeof fn !== 'function') continue;

    const ctx = makeStubCtx();
    /* 第 1 帧：初始化。这里取随机数是允许的（撒星星、排初始位置）。 */
    fn(ctx, W, H, 0);

    /* 之后连续 200 帧：这一段里任何随机调用都是「画面自己在变」 */
    counter.reset();
    const FRAMES = 200;
    for (let f = 1; f <= FRAMES; f++) {
      fn(ctx, W, H, f);
    }
    const c = counter.read();
    const perFrame = (c.rng + c.rand) / FRAMES;

    if (perFrame >= BAD_PER_FRAME) {
      ok(pg + '（' + (dark ? '深' : '浅') + '）不闪', false,
        '初始化后平均每帧取 ' + perFrame.toFixed(2) + ' 次随机数（rng ' + c.rng + ' / rand ' + c.rand +
        '，共 ' + FRAMES + ' 帧）→ 形状每帧重算，看起来就是"闪"');
    } else if (perFrame >= NOTE_PER_FRAME) {
      /* 低频随机：火柴人换姿势、彩带/纸飘出屏幕后换个位置。属设计内，放行但写清楚。 */
      ok(pg + '（' + (dark ? '深' : '浅') + '）不闪', true,
        FRAMES + ' 帧共 ' + (c.rng + c.rand) + ' 次（' + perFrame.toFixed(3) + ' 次/帧，低频事件，正常）');
    } else {
      ok(pg + '（' + (dark ? '深' : '浅') + '）不闪', true,
        '初始化后 ' + FRAMES + ' 帧内只取 ' + (c.rng + c.rand) + ' 次随机数');
    }
  }
}

console.log('\n=== 结果：' + pass + ' 通过 / ' + fail + ' 失败 ===');
if (fail) {
  console.log('  说明：一次都不取 = 完全静态；偶发几次 = 元素飘出屏幕后的回收，正常；');
  console.log('        每帧都取 = 形状每帧重算，看起来就是"闪"，要改。');
}
process.exitCode = fail ? 1 : 0;
