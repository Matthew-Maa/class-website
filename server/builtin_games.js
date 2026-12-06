/**
 * 网站自带小游戏 · 唯一清单
 * ============================================================================
 * 这里只放「随网站一起发布、放在 public/games/ 下的开源小游戏」。
 * 站长在后台自己登记的外链 / 端口 / 文件游戏仍存在 fun_games 表里，两者互不干扰。
 *
 * 这是全项目关于内置游戏的唯一规则源：
 *   - server/routes/fun.js  的 GET /api/fun/builtin 直接读它；
 *   - public/fun.html       的卡片由该接口渲染；
 *   - server/server.js      判断 slug 是否合法也用它；
 *   - tools/                的回归检查 require 它逐条核对文件、来源与许可；
 *   - public/games/来源与许可.md 和各目录的 来源.txt 由 tools/build_games.js 从它生成。
 * 新增一个游戏：在这里加一条 + 把源码放进 public/games/<slug>/，不要手写第二份清单。
 *
 * 选游戏的四条硬标准（站长想换游戏时照这个来）：
 *   1. 许可证明确宽松（MIT / BSD / Apache / CC0），LICENSE 原文随包保留；
 *   2. 纯 HTML + CSS + JS，不用构建、不用框架、不连 CDN，断网也能玩；
 *   3. 所有图片 / 音效都是仓库内的相对路径文件，下载后不改路径就能跑；
 *   4. 源码保持原样，只做「去外链 / 汉化提示 / 加返回条」这类本地化，
 *      改动逐条写在 来源.txt 里，游戏逻辑一行不动。
 */
'use strict';

const BUILTIN_GAMES = [
  {
    slug: '2048', title: '2048 · 数字合并', ico: '🔢',
    desc: '把相同数字撞在一起合并，看谁先凑出 2048。课间最容易上头的一个。',
    howto: '方向键移动；手机上直接滑动',
    repo: 'https://github.com/gabrielecirulli/2048',
    author: 'Gabriele Cirulli', license: 'MIT', licenseFile: 'LICENSE.txt',
    branch: 'master', commit: '478b6ec346e3', downloaded: '2026-11-06',
    changes: [
      'index.html：去掉作者站 / App Store / git.io 等外链，署名文字保留；删掉用不到的苹果启动图引用；界面提示改中文',
      'index.html：底部注入中文玩法提示条与「回休闲区」链接',
      '删掉 meta/ 苹果启动图、Rakefile、CONTRIBUTING.md 等运行用不到的文件；字体与 js/ 全部原样保留'
    ]
  },
  {
    slug: 'tetris', title: '俄罗斯方块', ico: '🧱',
    desc: '经典到不用介绍，消行越多速度越快，适合比谁撑得久。',
    howto: '空格开始；← → 移动，↑ 旋转，↓ 加速',
    repo: 'https://github.com/jakesgordon/javascript-tetris',
    author: 'Jake Gordon', license: 'MIT', licenseFile: 'LICENSE',
    branch: 'master', commit: 'e5c0c42f7dac', downloaded: '2026-11-06',
    changes: [
      'index.html：「按空格开始 / 得分 / 消行」等界面文字改中文；底部注入中文玩法提示条与返回链接',
      'stats.js、texture.jpg、游戏逻辑与样式全部原样保留'
    ]
  },
  {
    slug: 'snake', title: '贪吃蛇', ico: '🐍',
    desc: '吃豆子变长，别撞墙也别咬到自己。规则简单，玩起来停不下。',
    howto: '方向键控制；按任意键开始',
    repo: 'https://github.com/rembound/Snake-Game-HTML5',
    author: 'Rembound', license: 'MIT', licenseFile: 'LICENSE',
    branch: 'master', commit: '91030dd3cbec', downloaded: '2026-11-06',
    changes: [
      '入口文件名 snake.html 改成 index.html（页面里 snake.js 引用不变）',
      'snake.js：「按任意键开始」提示改中文；底部注入中文玩法提示条与返回链接',
      'snake-graphics.png、LICENSE 原样保留；删掉教程用的 screenshot.png'
    ]
  },
  {
    slug: 'breakout', title: '打砖块', ico: '🟦',
    desc: '移动挡板把球弹回去，把上面的砖块全部打光。可以用鼠标，也可以用方向键。',
    howto: '鼠标移动或 ← → 控制挡板',
    repo: 'https://github.com/SaraSanchezL/2D-breakout-game',
    author: 'Sara Sánchez L.', license: 'MIT', licenseFile: 'LICENSE',
    branch: 'main', commit: '52d1bae211d9', downloaded: '2026-11-06',
    changes: [
      'js/main.js：得分 / 生命 / 胜利 / 失败四处提示改中文；底部注入中文玩法提示条与返回链接',
      'css/main.css、images/favicon.png、LICENSE 原样保留'
    ]
  },
  {
    slug: 'flappy', title: 'Flappy Bird · 小鸟飞', ico: '🐦',
    desc: '点一下让小鸟往上扑一下，穿过水管别撞上。手残慎入。',
    howto: '点鼠标（或点屏幕）让小鸟上升',
    repo: 'https://github.com/omariosouto/flappy-bird-devsoutinho',
    author: 'Mario Souto (DevSoutinho)', license: 'MIT', licenseFile: 'LICENSE.md',
    branch: 'master', commit: '40bdef561865', downloaded: '2026-11-06',
    changes: [
      'index.html：去掉 Google Fonts 的 preconnect 与 stylesheet 两个外链，改走系统字体；底部注入中文玩法提示条与返回链接',
      'jogo.js：画布字体由在线 VT323 改成系统等宽字体（离线不缺字）',
      'efeitos/ 只保留代码实际用到的 hit.wav；删掉教程目录 arquivos_iniciais/ 与 .DS_Store',
      'sprites.png、LICENSE.md 原样保留'
    ]
  },
  {
    slug: 'pong', title: '乒乓 · 可以双人对战', ico: '🏓',
    desc: '一台电脑两个人就能打：一个人用 Q / A，另一个用 P / L。也能按 1 自己跟电脑打。',
    howto: '按 1 单人 / 2 双人；玩家一 Q A，玩家二 P L',
    repo: 'https://github.com/jakesgordon/javascript-pong',
    author: 'Jake Gordon', license: 'MIT', licenseFile: 'LICENSE',
    branch: 'master', commit: 'ca3240536e4f', downloaded: '2026-11-06',
    changes: [
      'index.html：去掉侧栏里指向 /part1~part5 的教程绝对链接（子目录下点了会跳错地方），操作说明改中文；底部注入中文玩法提示条与返回链接',
      '删掉 part1~part5 五个教程分步目录；game.js / pong.js / pong.css / images / sounds 原样保留'
    ]
  }
];

const BY_SLUG = new Map(BUILTIN_GAMES.map(g => [g.slug, g]));

function isValidSlug(s) { return BY_SLUG.has(String(s || '')); }

/** 内置游戏的站内地址；只允许清单里的 slug，不接受传入任意路径 */
function gameUrl(slug) {
  if (!isValidSlug(slug)) return null;
  return '/games/' + slug + '/index.html';
}

/** 给前端的精简版：不把 commit / 本地化记录这些内部字段发出去 */
function publicList() {
  return BUILTIN_GAMES.map(g => ({
    slug: g.slug, title: g.title, ico: g.ico, desc: g.desc,
    howto: g.howto, url: gameUrl(g.slug), source: g.repo, license: g.license
  }));
}

module.exports = { BUILTIN_GAMES, BY_SLUG, isValidSlug, gameUrl, publicList };
