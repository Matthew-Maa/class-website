#!/usr/bin/env node
/**
 * 内置小游戏：生成 + 校验
 * ============================================================================
 * 三个用法（默认那一个会进 npm test，另外两个是站长以后换游戏时才用）：
 *
 *   node tools/build_games.js                     # 只校验现有 public/games/，不联网、不写文件
 *   node tools/build_games.js --build            # 用 WB_GAMES_SRC 指向的本地源码目录重建
 *   node tools/build_games.js --fetch            # 从 GitHub 重新下载源码后重建（要联网）
 *
 *   WB_GAMES_SRC 目录里应有 <slug>/ 子目录，每个子目录是该仓库解压后的内容：
 *     WB_GAMES_SRC="<外部游戏源码目录>" node tools/build_games.js --build
 *
 * 游戏清单、出处、许可证、下载版本全都只写在 server/builtin_games.js 里，
 * 这里不抄第二份。来源.txt 与 来源与许可.md 由本脚本从那份清单生成。
 *
 * ★ 为什么要有「校验」：交付前自测要能离线跑，不能每次都去 GitHub 拉包。
 *   校验项覆盖「文件齐不齐 / 有没有偷偷连外网 / 出处留没留」。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'public', 'games');
const { BUILTIN_GAMES } = require(path.join(ROOT, 'server', 'builtin_games.js'));

let passed = 0, failed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (detail ? '  → ' + detail : '')); }
}
function must(t, from, to, label) {
  if (!t.includes(from)) throw new Error('改写点没找到：' + label + ' → ' + String(from).slice(0, 70));
  return t.split(from).join(to);
}
function soft(t, from, to) { return t.includes(from) ? t.split(from).join(to) : t; }

/* 每个游戏运行必需的文件（相对源码根目录）。没列进来的一律不带进网站。 */
const KEEP = {
  '2048': [
    'index.html', 'favicon.ico', 'LICENSE.txt',
    'style/main.css', 'style/fonts/clear-sans.css',
    'style/fonts/ClearSans-Bold-webfont.eot', 'style/fonts/ClearSans-Bold-webfont.svg', 'style/fonts/ClearSans-Bold-webfont.woff',
    'style/fonts/ClearSans-Light-webfont.eot', 'style/fonts/ClearSans-Light-webfont.svg', 'style/fonts/ClearSans-Light-webfont.woff',
    'style/fonts/ClearSans-Regular-webfont.eot', 'style/fonts/ClearSans-Regular-webfont.svg', 'style/fonts/ClearSans-Regular-webfont.woff',
    'js/bind_polyfill.js', 'js/classlist_polyfill.js', 'js/animframe_polyfill.js',
    'js/keyboard_input_manager.js', 'js/html_actuator.js', 'js/grid.js', 'js/tile.js',
    'js/local_storage_manager.js', 'js/game_manager.js', 'js/application.js'
  ],
  tetris: ['index.html', 'stats.js', 'texture.jpg', 'LICENSE'],
  snake: ['snake.html', 'snake.js', 'snake-graphics.png', 'LICENSE'],
  breakout: ['index.html', 'css/main.css', 'js/main.js', 'images/favicon.png', 'LICENSE'],
  flappy: ['index.html', 'jogo.js', 'sprites.png', 'efeitos/hit.wav', 'LICENSE.md'],
  pong: ['index.html', 'pong.css', 'game.js', 'pong.js',
         'images/press1.png', 'images/press2.png', 'images/winner.png',
         'sounds/goal.wav', 'sounds/ping.wav', 'sounds/pong.wav', 'sounds/wall.wav', 'LICENSE']
};

/** 右下角一条中文玩法提示 + 回站链接；不遮挡游戏，逻辑代码一行不动 */
function gameBar(g) {
  return `
<!-- 班级网站本地化：中文玩法提示 + 返回链接（原游戏逻辑未改动） -->
<div id="wb-game-bar" style="position:fixed;right:10px;bottom:10px;z-index:2147483647;display:flex;gap:10px;align-items:center;max-width:calc(100vw - 20px);box-sizing:border-box;background:rgba(18,22,30,.88);color:#f5f7fa;padding:8px 12px;border-radius:999px;font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI','Microsoft YaHei',sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.28)">
  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${g.ico} <b>${g.title}</b> · ${g.howto}</span>
  <a href="/fun.html" style="color:#8ecbff;text-decoration:none;white-space:nowrap;flex:none">回休闲区 ↗</a>
</div>
`;
}
function injectBar(html, g) {
  const bar = gameBar(g);
  if (html.includes('</body>')) return must(html, '</body>', bar + '</body>', g.slug + ' 注入提示条');
  if (html.includes('</html>')) return must(html, '</html>', bar + '</html>', g.slug + ' 注入提示条');
  return html + bar;
}
function dropLines(text, predicate) {
  return text.split(/\r?\n/).filter(l => !predicate(l)).join('\n');
}

/** 本地化：只做去外链、改提示文字、注入提示条。改不动的地方写在 changes 里。 */
const TRANSFORM = {
  '2048': {
    'index.html': (t, g) => {
      let s = t;
      s = dropLines(s, l => l.includes('apple-touch-startup-image'));
      s = s.replace(/<p>\s*<strong class="important">Note:<\/strong>[\s\S]*?<\/p>/,
        '<p class="game-explanation"><strong class="important">说明：</strong>这是 2048 的开源原版，已放到班级网站里离线运行，不连任何外部网站。</p>');
      s = s.replace(/<p>\s*Created by[\s\S]*?<\/p>/,
        '<p>Created by Gabriele Cirulli. Based on 1024 by Veewo Studio and conceptually similar to Threes by Asher Vollmer.（MIT，出处见 来源.txt）</p>');
      s = must(s, 'Join the numbers and get to the <strong>2048 tile!</strong>',
        '把相同数字合到一起，凑出 <strong>2048</strong>！', '2048 开场白');
      s = must(s, '<a class="restart-button">New Game</a>', '<a class="restart-button">新游戏</a>', '2048 新游戏');
      s = must(s, '<a class="keep-playing-button">Keep going</a>', '<a class="keep-playing-button">继续玩</a>', '2048 继续玩');
      s = must(s, '<a class="retry-button">Try again</a>', '<a class="retry-button">再来一次</a>', '2048 再来一次');
      s = s.replace(/<strong class="important">How to play:<\/strong>[\s\S]*?<\/p>/,
        '<strong class="important">玩法：</strong>用方向键（手机上滑动）移动方块，相同数字撞在一起就会合并。<br>凑出 2048 就算赢，格子填满且没法再动就结束。</p>');
      return injectBar(s, g);
    }
  },
  tetris: {
    'index.html': (t, g) => {
      let s = t;
      s = must(s, 'Press Space to Play.', '按空格键开始', 'tetris 开始提示');
      s = must(s, '<p>score <span id="score">', '<p>得分 <span id="score">', 'tetris 得分');
      s = must(s, '<p>rows <span id="rows">', '<p>消行 <span id="rows">', 'tetris 消行');
      return injectBar(s, g);
    }
  },
  snake: {
    'snake.html': (t, g) => injectBar(t, g),
    'snake.js': (t) => {
      let s = t;
      s = must(s, '"Press any key to start!"', '"按任意键开始"', 'snake 开始提示');
      s = soft(s, '"Loaded "', '"已加载 "');
      return s;
    }
  },
  breakout: {
    'index.html': (t, g) => injectBar(t, g),
    'js/main.js': (t) => {
      let s = t;
      s = must(s, '"YOU WIN, CONGRATS!"', '"你赢了！"', 'breakout 胜利');
      s = must(s, '"GAME OVER"', '"游戏结束"', 'breakout 失败');
      s = must(s, '"Score: "', '"得分："', 'breakout 得分');
      s = must(s, '"Lives: "', '"生命："', 'breakout 生命');
      return s;
    }
  },
  flappy: {
    'index.html': (t, g) => {
      let s = dropLines(t, l => l.includes('fonts.gstatic.com') || l.includes('fonts.googleapis.com'));
      return injectBar(s, g);
    },
    'jogo.js': (t) => must(t, '\'35px "VT323"\'', "'35px monospace'", 'flappy 离线字体')
  },
  pong: {
    'index.html': (t, g) => {
      let s = t;
      s = s.replace(/<ul class='parts'>[\s\S]*?<\/ul>/, '');       // /part1~part5 是教程绝对路径，子目录下点不得
      s = must(s, '<h2>This is Pong!</h2>', '<h2>乒乓 Pong</h2>', 'pong 标题');
      s = s.replace(/<div class='description'>[\s\S]*?<\/div>/,
        `<div class='description'>
      <p>一台电脑，两个人就能打。</p>
      <p>按 <b>1</b> 单人（跟电脑打）<br>
         按 <b>2</b> 双人（同一台电脑）<br>
         按 <b>0</b> 看电脑自己打自己</p>
      <p>玩家一：<b>Q</b> 上 / <b>A</b> 下<br>
         玩家二：<b>P</b> 上 / <b>L</b> 下</p>
      <p>按 <b>Esc</b> 中途退出。</p>
    </div>`);
      s = soft(s, "sound: ", "音效: ");
      return injectBar(s, g);
    }
  }
};

function sourceText(g) {
  return [
    `游戏：${g.title}`,
    `来源仓库：${g.repo}`,
    `原作者：${g.author}`,
    `许可证：${g.license}（原文见本目录 ${g.licenseFile}）`,
    `下载版本：${g.branch} @ ${g.commit}`,
    `下载日期：${g.downloaded}`,
    `下载地址：https://codeload.github.com/${g.repo.replace('https://github.com/', '')}/tar.gz/refs/heads/${g.branch}`,
    '',
    '本目录是上述开源项目的本地副本，只做了下面这些「能在断网环境里玩、看得懂」的改动，',
    '游戏逻辑本身一行没改。按许可证要求保留原版权声明与许可证原文。',
    '',
    '本地化改动：',
    ...g.changes.map((c, i) => `  ${i + 1}. ${c}`),
    '',
    '本文件由 tools/build_games.js 依据 server/builtin_games.js 自动生成，请勿手工编辑。',
    ''
  ].join('\n');
}

function manifestText() {
  const lines = [
    '# 网站自带小游戏 · 来源与许可',
    '',
    '这些游戏是从 GitHub 上原样下载的开源项目，放在 `public/games/` 下随班级网站一起发布。',
    '全部是纯网页（HTML + CSS + JS），**不用联网、不用安装、不用账号以外的任何服务**；',
    '所有图片和音效都在各自目录里，断网也能玩。',
    '',
    '选游戏的标准：许可证明确宽松、纯前端无构建、资源全本地、源码尽量原样。',
    '每个目录里的 `来源.txt` 记录了版本、下载地址和逐条本地化改动；`LICENSE*` 是原项目的许可证原文。',
    '',
    '| 游戏 | 怎么玩 | 来源仓库 | 许可证 | 下载版本 |',
    '|---|---|---|---|---|'
  ];
  for (const g of BUILTIN_GAMES) {
    lines.push(`| ${g.ico} ${g.title} | ${g.howto} | [${g.repo.replace('https://github.com/', '')}](${g.repo}) | ${g.license} | \`${g.commit}\` (${g.downloaded}) |`);
  }
  lines.push('', '清单的唯一来源是 `server/builtin_games.js`；本文件由 `tools/build_games.js` 生成。', '');
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* 生成                                                                */
/* ------------------------------------------------------------------ */
function download(repo, branch, dest) {
  const url = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${branch}`;
  return new Promise((resolve, reject) => {
    https.get(url, { timeout: 60000 }, r => {
      if (r.statusCode !== 200) { r.resume(); return reject(new Error(url + ' HTTP ' + r.statusCode)); }
      const f = fs.createWriteStream(dest);
      r.pipe(f);
      f.on('finish', () => f.close(() => resolve()));
      f.on('error', reject);
    }).on('timeout', function () { this.destroy(new Error('下载超时：' + url)); }).on('error', reject);
  });
}

async function prepareSources() {
  let srcRoot = process.env.WB_GAMES_SRC;
  const fetchMode = process.argv.includes('--fetch');
  if (fetchMode) {
    srcRoot = path.join(ROOT, '_games_src_tmp');
    fs.mkdirSync(srcRoot, { recursive: true });
    for (const g of BUILTIN_GAMES) {
      const tgz = path.join(srcRoot, g.slug + '.tgz');
      console.log('  下载 ' + g.repo + ' @ ' + g.commit.slice(0, 12) + ' …');
      await download(g.repo.replace('https://github.com/', ''), g.branch, tgz);
      execFileSync('tar', ['-xzf', tgz, '-C', srcRoot], { stdio: 'pipe' });
      const top = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' }).split('\n')[0].split('/')[0];
      const from = path.join(srcRoot, top), to = path.join(srcRoot, g.slug);
      fs.rmSync(to, { recursive: true, force: true });
      fs.renameSync(from, to);
    }
  }
  if (!srcRoot) throw new Error('请设置 WB_GAMES_SRC（源码目录），或改用 --fetch 联网下载');
  if (!fs.existsSync(srcRoot)) throw new Error('源码目录不存在：' + srcRoot);
  return srcRoot;
}

function build() {
  const srcRoot = prepareSources();
  // prepareSources 在 --fetch 时是 async，这里用同步路径处理；下方 buildFrom 才真正执行
  return Promise.resolve(srcRoot).then(buildFrom);
}

function buildFrom(srcRoot) {
  fs.mkdirSync(OUT, { recursive: true });
  for (const g of BUILTIN_GAMES) {
    const from = path.join(srcRoot, g.slug), to = path.join(OUT, g.slug);
    fs.rmSync(to, { recursive: true, force: true });
    fs.mkdirSync(to, { recursive: true });
    const tf = TRANSFORM[g.slug] || {};
    for (const rel of KEEP[g.slug]) {
      const src = path.join(from, rel);
      if (!fs.existsSync(src)) throw new Error(`${g.slug} 缺少源文件：${rel}`);
      let dstRel = rel === 'snake.html' ? 'index.html' : rel;   // 贪吃蛇入口统一叫 index.html
      const dst = path.join(to, dstRel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      const isText = /\.(html|js|css)$/i.test(rel);
      if (!isText) { fs.copyFileSync(src, dst); continue; }
      let text = fs.readFileSync(src, 'utf8');
      const key = rel;
      if (tf[key]) text = tf[key](text, g);
      fs.writeFileSync(dst, text, 'utf8');
    }
    fs.writeFileSync(path.join(to, '来源.txt'), sourceText(g), 'utf8');
    console.log(`  生成 ${g.slug}/  ${fs.readdirSync(to).length} 个顶层条目`);
  }
  fs.writeFileSync(path.join(OUT, '来源与许可.md'), manifestText(), 'utf8');
  if (process.argv.includes('--fetch') && srcRoot === path.join(ROOT, '_games_src_tmp')) {
    fs.rmSync(srcRoot, { recursive: true, force: true });
  }
}

/* ------------------------------------------------------------------ */
/* 校验（默认模式，离线、只读）                                        */
/* ------------------------------------------------------------------ */
function check() {
  console.log('\n内置小游戏校验（离线，只读）');
  ok('来源与许可总表存在', fs.existsSync(path.join(OUT, '来源与许可.md')));
  for (const g of BUILTIN_GAMES) {
    const dir = path.join(OUT, g.slug);
    ok(`${g.slug}/ 目录存在`, fs.existsSync(dir));
    if (!fs.existsSync(dir)) continue;
    ok(`${g.slug}/index.html 存在`, fs.existsSync(path.join(dir, 'index.html')));
    ok(`${g.slug}/${g.licenseFile} 许可证原文在`, fs.existsSync(path.join(dir, g.licenseFile)));
    ok(`${g.slug}/来源.txt 在`, fs.existsSync(path.join(dir, '来源.txt')));

    const src = fs.readFileSync(path.join(dir, '来源.txt'), 'utf8');
    ok(`${g.slug}/来源.txt 记着仓库与版本`, src.includes(g.repo) && src.includes(g.commit));
    ok(`${g.slug}/来源.txt 记着许可证`, src.includes(g.license));

    const missing = (KEEP[g.slug] || []).filter(rel => {
      const r = rel === 'snake.html' ? 'index.html' : rel;
      return !fs.existsSync(path.join(dir, r));
    });
    ok(`${g.slug} 运行所需文件齐全（${KEEP[g.slug].length} 个）`, missing.length === 0, missing.join(','));

    // 断网可玩：不许在 src/href/@import 里出现外部地址，也不许 fetch/XHR 外网
    const texts = [];
    (function walk(d) {
      for (const f of fs.readdirSync(d)) {
        const p = path.join(d, f);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (/\.(html|js|css)$/i.test(f)) texts.push([p, fs.readFileSync(p, 'utf8')]);
      }
    })(dir);
    const ext = [];
    for (const [p, t] of texts) {
      for (const m of t.matchAll(/(?:src|href)\s*=\s*["']https?:\/\/[^"']+|@import\s+url\(\s*["']?https?:\/\/|fetch\(\s*["']https?:\/\//gi)) {
        ext.push(path.basename(p) + ': ' + m[0].slice(0, 70));
      }
    }
    ok(`${g.slug} 没有外部资源引用（断网可玩）`, ext.length === 0, ext.join(' | '));
    const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    ok(`${g.slug} 有中文玩法提示条与返回链接`, html.includes('wb-game-bar') && html.includes('/fun.html'));
  }
  console.log(`\n=== 结果：${passed} 通过 / ${failed} 失败 ===`);
  process.exitCode = failed ? 1 : 0;
}

/* ------------------------------------------------------------------ */
(async function main() {
  try {
    if (process.argv.includes('--build') || process.argv.includes('--fetch')) {
      console.log('生成内置小游戏 …');
      await build();
      console.log('生成完成，接着校验：');
      check();
    } else {
      check();
    }
  } catch (e) {
    console.error('异常：' + e.message);
    console.log(`\n=== 结果：${passed} 通过 / ${failed + 1} 失败 ===`);
    process.exitCode = 1;
  }
})();
