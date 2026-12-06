/* =====================================================================
   页面专属背景场景 bg-scenes.js
   ---------------------------------------------------------------------
   背景由 art-layer.js 按 [data-page] 调用。硬约束：
     · 全部用 Canvas / CSS 画出来，不下载任何图片、视频、模型；
     · 每个场景的布局用固定种子生成，刷新和缩放都不会跳位置；
     · 深色 / 浅色两套配色，浅色必须是「白天」的样子，不能把夜景搬过来；
     · 功能版（data-ui-mode="func"）一律不挂。
   每个场景函数返回 {stop,start,canvas}（由 art-layer.js 的 makeCanvas 提供）。
   ===================================================================== */
(function (global) {
  'use strict';

  /* ---------------- 小工具 ---------------- */
  /* 固定种子随机：同一页面每次打开布局一致，不会看着在「乱跳」 */
  function mkRng(seed) {
    var s = (seed >>> 0) || 1;
    return function () {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }
  function rr(a, b) { return a + Math.random() * (b - a); }
  /* 取小数部分：给「固定的伪随机」用（同一个下标永远得到同一个值） */
  function fract(v) { return v - Math.floor(v); }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function rrect(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  /* 柔和色板：深色偏夜，浅色偏纸 */
  function pal(dark) {
    return dark ? {
      paper: ['#2a2620', '#2c2a24', '#242a2c', '#2e2626', '#262a22'],
      ink: 'rgba(232,226,214,',
      line: 'rgba(200,190,170,',
      warm: 'rgba(232,196,138,',
      accent: 'rgba(201,169,106,'
    } : {
      paper: ['#efe6d2', '#f3ecdd', '#e8eef0', '#f6e8e6', '#e9efe4'],
      ink: 'rgba(70,62,50,',
      line: 'rgba(120,105,80,',
      warm: 'rgba(196,150,74,',
      accent: 'rgba(168,132,64,'
    };
  }

  /* =====================================================================
     1. 通知 / 代办：不同大小、颜色的海报与张贴纸，向上滚动
        海报上的「字」和「图」都是抽象笔触，不是真的字和图片
     ===================================================================== */
  function scenePosters(seed) {
    var rng = mkRng(seed || 11);
    var papers = [];
    /*
      2026-11-20 两个真 bug，都是站长看图发现的：

      ① 「纸全在左半边」—— 根因不是运气，是随机数序列的规律性。
         原来的取法是纯随机 x = rng()*(w+40)-20，而这个线性同余发生器
         每隔固定步数取值时，低位的相关性会很强：seed=11 时前 7 个横向位置
         归一化后是 0.276/0.359/0.036/0.362/0.155/0.036/0.324，
         **最大值 0.362**，所以纸永远堆在左边 37% 的区域，右半张屏恒空。
         改法：横向改成「等间隔分列 + 抖动」（论坛页那种，一直是对的），
         从结构上保证铺满，不依赖随机数的质量。

      ② 「纸上的条纹在闪」—— 因为标题条长度 (0.42+rng()*0.3) 和正文每行长度
         是在**每帧**里现取随机数的，所以每一帧都在变长度，看起来就是闪。
         改法：这些形状在 build() 里一次算好存进对象，render 只读不改。
    */
    function build(w, h) {
      papers = [];
      /* 列数按宽度给，保证横铺：1440 宽 → 6 列
         密度是量出来的：一开始按 168px 一列排（1440 → 9 列 × 3 行 = 27 张），
         截图量到纸覆盖了整屏 47%，糊得太满、把正文压住了。
         现在 6 列 × 2 行 = 12 张，覆盖率约 20% 出头 —— 看得出是海报墙，又不抢内容。 */
      var cols = clamp(Math.round(w / 260), 4, 10);
      var rows = 2;                                  /* 每列再错落 2 张，避免排成整齐的格子 */
      for (var ci = 0; ci < cols; ci++) {
        for (var ri = 0; ri < rows; ri++) {
          var pw = 108 + rng() * 104;
          var ph2 = pw * (0.72 + rng() * 0.75);
          /* 每列居中在 (ci+0.5)/cols 的纵带上，再加一点横向抖动 */
          var cellW = w / cols;
          var x = cellW * (ci + 0.5) - pw * 0.5 + (rng() - 0.5) * cellW * 0.55;
          var y = (h + 260) * (ri / rows) - 180 + (rng() - 0.5) * 120;
          var pad = Math.round(pw * 0.11);

          /* —— 下面这些「形状参数」全部在这里定死，render 里绝不再取随机数 —— */
          var lines = 2 + Math.floor(rng() * 4);
          var hasPic = rng() > 0.5;
          /* 正文每行的长度、标题条的长度，一次算好 */
          var lineW = [];
          for (var li = 0; li < lines; li++) lineW.push(0.55 + rng() * 0.45);

          papers.push({
            x: x, y: y,
            w: pw, h: ph2,
            rot: (rng() - 0.5) * 0.16,
            tone: Math.floor(rng() * 5),
            lines: lines,
            lineW: lineW,
            titleW: 0.42 + rng() * 0.3,
            hasPic: hasPic,
            picShape: Math.floor(rng() * 3),
            sp: 0.16 + rng() * 0.26,
            pin: rng() > 0.45
          });
        }
      }
    }
    return function (ctx, w, h) {
      var d = global.__artIsDark(), P = pal(d);
      if (!papers.length) build(w, h);
      papers.forEach(function (p) {
        p.y -= p.sp;
        /* 飘出顶部才回收：只改位置，形状参数（长度、行数）保持不变，
           所以纸自己不会"闪"。回收时给一点新的横向抖动，避免整列齐头并进。 */
        if (p.y + p.h < -60) {
          p.y = h + 60 + rng() * 240;
          p.x = clamp(p.x + (rng() - 0.5) * 90, -20, w - p.w * 0.6);
        }

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);

        /* 纸的投影 */
        ctx.shadowColor = d ? 'rgba(0,0,0,.55)' : 'rgba(90,75,50,.22)';
        ctx.shadowBlur = 14;
        ctx.shadowOffsetY = 5;
        ctx.fillStyle = P.paper[p.tone];
        rrect(ctx, 0, 0, p.w, p.h, 3);
        ctx.fill();
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        /* 纸边 */
        ctx.strokeStyle = P.line + (d ? '.16)' : '.22)');
        ctx.lineWidth = 1;
        ctx.stroke();

        var pad = Math.round(p.w * 0.11);
        var y = pad + 6;

        /* 标题条（粗）—— 长度取自 build 时算好的 titleW，每帧恒定 */
        ctx.fillStyle = P.ink + (d ? '.30)' : '.28)');
        rrect(ctx, pad, y, p.w * p.titleW, 7, 2);
        ctx.fill();
        y += 16;

        /* 图块：不是真图片，是抽象图形 */
        if (p.hasPic) {
          var ph = p.h * 0.34, pw2 = p.w - pad * 2;
          ctx.fillStyle = P.warm + (d ? '.13)' : '.16)');
          rrect(ctx, pad, y, pw2, ph, 2);
          ctx.fill();
          ctx.strokeStyle = P.warm + (d ? '.26)' : '.3)');
          ctx.lineWidth = 1.4;
          if (p.picShape === 0) {
            ctx.beginPath(); ctx.arc(pad + pw2 * 0.3, y + ph * 0.55, Math.min(ph, pw2) * 0.26, 0, 6.283); ctx.stroke();
            ctx.beginPath(); ctx.moveTo(pad + pw2 * 0.12, y + ph * 0.9); ctx.lineTo(pad + pw2 * 0.5, y + ph * 0.35);
            ctx.lineTo(pad + pw2 * 0.86, y + ph * 0.9); ctx.stroke();
          } else if (p.picShape === 1) {
            for (var k = 0; k < 3; k++) {
              ctx.beginPath();
              ctx.moveTo(pad + pw2 * 0.15, y + ph * (0.3 + k * 0.22));
              ctx.lineTo(pad + pw2 * (0.55 + k * 0.12), y + ph * (0.3 + k * 0.22));
              ctx.stroke();
            }
          } else {
            ctx.beginPath(); ctx.arc(pad + pw2 * 0.5, y + ph * 0.5, Math.min(ph, pw2) * 0.3, 0, 6.283); ctx.stroke();
            ctx.beginPath(); ctx.arc(pad + pw2 * 0.5, y + ph * 0.5, Math.min(ph, pw2) * 0.14, 0, 6.283); ctx.stroke();
          }
          y += ph + 10;
        }

        /* 正文：一行行粗细不同的笔触 —— 行宽取自 build 时算好的 lineW，每帧恒定 */
        for (var i = 0; i < p.lines && y < p.h - pad; i++) {
          var lw = (p.w - pad * 2) * (p.lineW[i] || 0.7);
          ctx.fillStyle = P.ink + (d ? '.16)' : '.19)');
          rrect(ctx, pad, y, lw, 3.4, 1.7);
          ctx.fill();
          y += 10;
        }

        /* 图钉 */
        if (p.pin) {
          ctx.beginPath();
          ctx.arc(p.w / 2, 6, 3.2, 0, 6.283);
          ctx.fillStyle = d ? 'rgba(190,90,80,.75)' : 'rgba(176,72,64,.78)';
          ctx.fill();
        }
        ctx.restore();
      });
    };
  }

  /* =====================================================================
     2. 在校：示例校门（静态，只画一次）
        参照老式校门的样子：两侧立柱 + 横梁 + 校名牌，不用图片
     ===================================================================== */
  function sceneGate() {
    return function (ctx, w, h) {
      var d = global.__artIsDark();
      /* 2026-11-19：原来 0.30/0.26 太淡，连截图 OCR 都读不出校名，
         看着只是几条灰线。提到 0.42/0.36，能认出是校门但仍是背景。 */
      var a = d ? 0.42 : 0.36;                    /* 整体浓度 */
      var baseY = h * 0.92;
      var gateW = Math.min(w * 0.62, 760);
      var x0 = (w - gateW) / 2;
      var topY = h * 0.34;
      var pilW = gateW * 0.075;

      ctx.save();
      ctx.globalAlpha = a;

      /* 天光 */
      var g = ctx.createLinearGradient(0, h * 0.15, 0, baseY);
      if (d) { g.addColorStop(0, 'rgba(60,80,130,.20)'); g.addColorStop(1, 'rgba(20,26,36,.02)'); }
      else { g.addColorStop(0, 'rgba(150,190,235,.22)'); g.addColorStop(1, 'rgba(255,244,220,.05)'); }
      ctx.fillStyle = g;
      ctx.fillRect(0, h * 0.15, w, baseY - h * 0.15);

      /* 地面 */
      ctx.fillStyle = d ? 'rgba(150,160,180,.10)' : 'rgba(120,110,90,.12)';
      ctx.fillRect(0, baseY, w, h - baseY);

      /* 校门主体（线条风） */
      var ink = d ? 'rgba(226,220,208,.62)' : 'rgba(56,48,38,.66)';
      var fill = d ? 'rgba(226,220,208,.10)' : 'rgba(70,58,44,.09)';
      ctx.strokeStyle = ink;
      ctx.lineWidth = Math.max(2, gateW * 0.006);
      ctx.fillStyle = fill;

      /* 横梁 */
      var beamH = gateW * 0.085;
      rrect(ctx, x0, topY, gateW, beamH, 2);
      ctx.fill(); ctx.stroke();

      /* 两侧立柱 */
      [x0, x0 + gateW - pilW].forEach(function (px) {
        ctx.beginPath();
        ctx.rect(px, topY, pilW, baseY - topY);
        ctx.fill(); ctx.stroke();
      });
      /* 内侧两根细柱 */
      [x0 + gateW * 0.3, x0 + gateW * 0.7 - pilW * 0.6].forEach(function (px) {
        ctx.beginPath();
        ctx.rect(px, topY + beamH, pilW * 0.6, baseY - topY - beamH);
        ctx.fill(); ctx.stroke();
      });

      /* 校名牌：横梁中间一块浅色底 + 校名
         2026-11-19：校名跟整体一个透明度时几乎读不出来（截图 OCR 都认不出），
         这里单独把牌子和字提到更高的浓度 —— 它是这页最该被认出来的东西。 */
      var plateW = gateW * 0.44, plateH = beamH * 0.66;
      var plateX = x0 + (gateW - plateW) / 2, plateY = topY + beamH * 0.17;
      ctx.save();
      ctx.globalAlpha = Math.min(0.85, a * 1.9);
      ctx.fillStyle = d ? 'rgba(240,236,226,.22)' : 'rgba(250,248,242,.78)';
      rrect(ctx, plateX, plateY, plateW, plateH, 2);
      ctx.fill();

      ctx.fillStyle = d ? 'rgba(244,240,230,.92)' : 'rgba(40,34,26,.92)';
      ctx.font = '600 ' + Math.round(plateH * 0.60) + 'px "Noto Serif SC","Songti SC",serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('示例大学', plateX + plateW / 2, plateY + plateH * 0.55);
      ctx.restore();
      ctx.globalAlpha = a;

      /* 两边的树（几个重叠的圆，示意） */
      ctx.fillStyle = d ? 'rgba(96,130,110,.28)' : 'rgba(96,132,104,.30)';
      for (var i = 0; i < 5; i++) {
        var tx = x0 - 40 - i * 46, ty = baseY - 90 - (i % 2) * 26;
        ctx.beginPath(); ctx.arc(tx, ty, 52 - i * 3, 0, 6.283); ctx.fill();
        var tx2 = x0 + gateW + 40 + i * 46, ty2 = baseY - 90 - ((i + 1) % 2) * 26;
        ctx.beginPath(); ctx.arc(tx2, ty2, 52 - i * 3, 0, 6.283); ctx.fill();
      }
      ctx.restore();
    };
  }

  /* =====================================================================
     3. 活动：气球、蛋糕、彩带、礼盒 —— 多种元素，斜着飘、随机移动
     ===================================================================== */
  function sceneParty() {
    var rng = mkRng(23);
    var balloons = [], confetti = [], built = false;
    var BALLOON_COLORS = ['#e2705f', '#e9b04b', '#6fa8d6', '#77b98b', '#c98bc0', '#e08a4e'];
    function build(w, h) {
      balloons = [];
      var n = clamp(Math.round(w / 150), 7, 16);
      for (var i = 0; i < n; i++) {
        balloons.push({
          x: rng() * w, y: rng() * h,
          r: 16 + rng() * 20,
          c: BALLOON_COLORS[Math.floor(rng() * BALLOON_COLORS.length)],
          ph: rng() * 6.283,
          sp: 0.18 + rng() * 0.35,
          drift: (rng() - 0.5) * 0.9,
          lean: (rng() - 0.5) * 0.3
        });
      }
      confetti = [];
      for (var k = 0; k < 40; k++) {
        confetti.push({
          x: rng() * w, y: rng() * h,
          w: 4 + rng() * 7, h: 8 + rng() * 12,
          rot: rng() * 6.283, vr: (rng() - 0.5) * 0.09,
          c: BALLOON_COLORS[Math.floor(rng() * BALLOON_COLORS.length)],
          vy: 0.35 + rng() * 0.8, vx: (rng() - 0.5) * 0.7
        });
      }
      built = true;
    }
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      if (!built) build(w, h);
      ctx.save();
      ctx.globalAlpha = d ? 0.42 : 0.52;

      /* 彩带 / 纸屑：斜着往下飘，边飘边翻面 */
      confetti.forEach(function (c) {
        c.y += c.vy; c.x += c.vx + Math.sin((t + c.rot * 20) * 0.02) * 0.35; c.rot += c.vr;
        if (c.y > h + 20) { c.y = -20; c.x = Math.random() * w; }
        if (c.x < -20) c.x = w + 20; if (c.x > w + 20) c.x = -20;
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        ctx.fillStyle = c.c;
        ctx.globalAlpha = (d ? 0.32 : 0.45) * (0.5 + 0.5 * Math.abs(Math.cos(c.rot)));
        ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h * Math.abs(Math.cos(c.rot)));
        ctx.restore();
      });

      /* 气球：往上飘 + 左右摆，带一根线 */
      ctx.globalAlpha = d ? 0.42 : 0.5;
      balloons.forEach(function (b) {
        b.y -= b.sp;
        b.x += Math.sin(t * 0.012 + b.ph) * 0.5 + b.drift * 0.12;
        if (b.y + b.r * 2 < -40) { b.y = h + 60 + Math.random() * 120; b.x = Math.random() * w; }
        if (b.x < -40) b.x = w + 40; if (b.x > w + 40) b.x = -40;

        var ty = b.y + b.r * 1.15;
        ctx.beginPath();
        ctx.moveTo(b.x, ty);
        ctx.lineTo(b.x + b.lean * 10, ty + b.r * 3.2);
        ctx.strokeStyle = d ? 'rgba(220,214,200,.30)' : 'rgba(90,80,64,.30)';
        ctx.lineWidth = 1;
        ctx.stroke();

        /* 气球本体 + 高光 */
        var g = ctx.createRadialGradient(b.x - b.r * 0.35, b.y - b.r * 0.4, b.r * 0.1, b.x, b.y, b.r * 1.15);
        g.addColorStop(0, b.c);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(b.x, b.y, b.r * 0.92, b.r * 1.12, 0, 0, 6.283);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(b.x, b.y, b.r * 0.92, b.r * 1.12, 0, 0, 6.283);
        ctx.strokeStyle = b.c;
        ctx.globalAlpha = (d ? 0.35 : 0.42);
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.globalAlpha = d ? 0.42 : 0.5;
      });

      /* 2026-11-20：原来这里左下角放了一个两层蛋糕（含跳动的蜡烛火苗）。
         站长要求去掉 —— 活动页不一定是生日，放蛋糕容易误解。
         现在只留气球 + 彩带，画面更干净。蛋糕的绘制函数一并删掉了。 */
      ctx.restore();
    };
  }


  /* =====================================================================
     4. 团建：一片错落的红旗
        2026-11-20 按站长要求改：
          · 去掉团徽（原来右上角那个齿轮+五角星，太像徽章，压画面）
          · 红旗从 2 面加到 7 面，大小、高度、明暗都错开，形成前后层次
     ===================================================================== */
  function sceneLeague() {
    /*
      旗子的位置刻意排成「近大远小 + 高低错落」：
        远处（小、淡、靠上）→ 3 面
        中景（中等）        → 2 面
        近处（大、靠下）    → 2 面
      不用随机数：随机很容易出现两面叠在一起或者全挤一边，
      手排一遍反而更稳，也保证每个屏幕宽度下都好看（坐标全用比例）。
    */
    var FLAGS = [
      /* x,    y,    宽,      高,      相位,  透明度系数 */
      [0.050, 0.10, 0.150, 0.130, 0.00, 0.62],   /* 远 */
      [0.245, 0.06, 0.130, 0.115, 1.10, 0.55],
      [0.760, 0.09, 0.140, 0.120, 2.30, 0.58],
      [0.905, 0.05, 0.120, 0.105, 3.40, 0.50],
      [0.430, 0.30, 0.210, 0.180, 4.20, 0.80],   /* 中 */
      [0.040, 0.58, 0.250, 0.210, 5.10, 0.95],   /* 近 */
      [0.660, 0.66, 0.270, 0.225, 0.70, 1.00]
    ];
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      ctx.save();
      /* 远处整体更淡：靠每个 flag 自己的透明度系数控制 */
      ctx.globalAlpha = d ? 0.22 : 0.28;
      for (var i = 0; i < FLAGS.length; i++) {
        var f = FLAGS[i];
        var fw = Math.min(w * f[2], 320);
        var fh = Math.min(h * f[3], 230);
        ctx.save();
        ctx.globalAlpha = (d ? 0.22 : 0.28) * f[5];
        drawFlag(ctx, w * f[0], h * f[1], fw, fh, t, f[4], d);
        ctx.restore();
      }
      ctx.restore();
    };
  }

  function drawFlag(ctx, x, y, fw, fh, t, ph, dark) {
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    var seg = 8;
    for (var i = 0; i <= seg; i++) {
      var k = i / seg;
      var wave = Math.sin(t * 0.045 + ph + k * 3.4) * fh * 0.09 * k;
      ctx.lineTo(k * fw, wave - k * fh * 0.06);
    }
    for (var j = seg; j >= 0; j--) {
      var k2 = j / seg;
      var wave2 = Math.sin(t * 0.045 + ph + k2 * 3.4 - 0.5) * fh * 0.11 * k2;
      ctx.lineTo(k2 * fw, fh * (0.92 - k2 * 0.07) + wave2);
    }
    ctx.closePath();
    var g = ctx.createLinearGradient(0, 0, fw, 0);
    if (dark) { g.addColorStop(0, 'rgba(178,48,48,.85)'); g.addColorStop(1, 'rgba(120,26,30,.7)'); }
    else { g.addColorStop(0, 'rgba(206,64,58,.82)'); g.addColorStop(1, 'rgba(160,38,36,.72)'); }
    ctx.fillStyle = g;
    ctx.fill();
    /* 旗杆 */
    ctx.beginPath();
    ctx.moveTo(0, -6); ctx.lineTo(0, fh * 1.02);
    ctx.strokeStyle = dark ? 'rgba(210,204,190,.5)' : 'rgba(90,80,64,.55)';
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.restore();
  }


  /* =====================================================================
     5. 论坛：几个火柴人在讨论，3~5 套动作循环
     ===================================================================== */
  function sceneForum() {
    var rng = mkRng(37);
    var people = [], built = false;
    function build(w, h) {
      people = [];
      /* 原来只有 3~5 个小人、挤在屏幕下方一条，实测整屏只有 0.3% 有色点，
         等于看不出来。现在加大、分散到不同高度，人数也按宽度多给几个。 */
      var n = clamp(Math.round(w / 210), 4, 7);
      for (var i = 0; i < n; i++) {
        people.push({
          x: (w / (n + 1)) * (i + 1) + (rng() - 0.5) * 70,
          y: h * (0.42 + rng() * 0.34),
          s: 1.25 + rng() * 0.85,
          pose: i % 5,
          next: 60 + rng() * 90,
          ph: rng() * 6.283,
          flip: rng() > 0.5 ? -1 : 1
        });
      }
      built = true;
    }
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      if (!built) build(w, h);
      ctx.save();
      ctx.globalAlpha = d ? 0.34 : 0.40;
      var ink = d ? 'rgba(226,220,208,.9)' : 'rgba(62,54,42,.9)';

      people.forEach(function (p, idx) {
        /* 每隔一段时间换一个动作，5 套循环 */
        p.next--;
        if (p.next <= 0) { p.pose = (p.pose + 1 + Math.floor(Math.random() * 2)) % 5; p.next = 90 + Math.random() * 120; }

        var s = p.s;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.scale(p.flip * s, s);
        ctx.strokeStyle = ink;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';

        var nod = Math.sin(t * 0.05 + p.ph) * 2;   /* 头轻微点头 */
        /* 头 */
        ctx.beginPath();
        ctx.arc(0, -46 + nod, 9, 0, 6.283);
        ctx.stroke();
        /* 身体 */
        ctx.beginPath();
        ctx.moveTo(0, -37 + nod); ctx.lineTo(0, -12);
        ctx.stroke();
        /* 腿 */
        ctx.beginPath();
        ctx.moveTo(0, -12); ctx.lineTo(-8, 12); ctx.moveTo(0, -12); ctx.lineTo(8, 12);
        ctx.stroke();

        /* 手臂：五套姿势 */
        var sw = Math.sin(t * 0.05 + p.ph) * 3;
        ctx.beginPath();
        if (p.pose === 0) {                       /* 举手发言 */
          ctx.moveTo(0, -32); ctx.lineTo(-13, -22); ctx.moveTo(0, -32); ctx.lineTo(12, -54 - sw);
        } else if (p.pose === 1) {                /* 摊手 */
          ctx.moveTo(0, -32); ctx.lineTo(-16, -24); ctx.moveTo(0, -32); ctx.lineTo(16, -24);
        } else if (p.pose === 2) {                /* 抱臂思考 */
          ctx.moveTo(0, -32); ctx.lineTo(-10, -26); ctx.lineTo(10, -28); ctx.moveTo(0, -32); ctx.lineTo(10, -26); ctx.lineTo(-10, -28);
        } else if (p.pose === 3) {                /* 指向前方 */
          ctx.moveTo(0, -32); ctx.lineTo(-12, -20); ctx.moveTo(0, -32); ctx.lineTo(20, -36 - sw * 0.5);
        } else {                                   /* 叉腰 */
          ctx.moveTo(0, -32); ctx.lineTo(-13, -18); ctx.lineTo(-6, -12); ctx.moveTo(0, -32); ctx.lineTo(13, -18); ctx.lineTo(6, -12);
        }
        ctx.stroke();

        /* 说话气泡：谁在说话就浮出，里面三个点
           2026-11-19：火柴人是细线条，整屏有色点只有 0.7%，显得太空。
           气泡放大、并给脚下一道淡淡的影子，画面才有「一屋子人」的感觉。 */
        var talking = (Math.floor((t + idx * 40) / 120) % people.length) === idx;
        if (talking) {
          var bx = 16, by = -92 + Math.sin(t * 0.06) * 2, bw = 56, bh = 32;
          ctx.beginPath();
          rrect(ctx, bx, by, bw, bh, 12);
          ctx.fillStyle = d ? 'rgba(240,236,226,.13)' : 'rgba(255,252,244,.62)';
          ctx.fill();
          ctx.strokeStyle = ink;
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(bx + 10, by + bh); ctx.lineTo(bx + 4, by + bh + 11); ctx.lineTo(bx + 22, by + bh);
          ctx.stroke();
          for (var q = 0; q < 3; q++) {
            ctx.beginPath();
            ctx.arc(bx + 15 + q * 12, by + bh / 2, 2.6, 0, 6.283);
            ctx.fillStyle = ink;
            ctx.fill();
          }
        }
        /* 脚下一道影子，人物才「站」在地上 */
        ctx.beginPath();
        ctx.ellipse(0, 14, 17, 3.4, 0, 0, 6.283);
        ctx.fillStyle = d ? 'rgba(226,220,208,.13)' : 'rgba(62,54,42,.14)';
        ctx.fill();
        ctx.restore();
      });
      ctx.restore();
    };
  }

  /* =====================================================================
     6. 悬赏：西部风 —— 旧木桌 + 几张悬赏单 + 几枚金币
     ===================================================================== */
  function sceneWestern() {
    var rng = mkRng(53);
    var coins = [], built = false;
    function build(w, h) {
      coins = [];
      for (var i = 0; i < 11; i++) {
        coins.push({
          x: w * (0.12 + rng() * 0.76),
          y: h * (0.72 + rng() * 0.2),
          r: 16 + rng() * 12,
          ph: rng() * 6.283,
          tilt: rng() * 0.5 - 0.25
        });
      }
      built = true;
    }
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      if (!built) build(w, h);
      ctx.save();
      ctx.globalAlpha = d ? 0.42 : 0.46;

      /* 木桌：横板 + 木纹 + 边缘阴影 */
      var deskY = h * 0.66;
      var g = ctx.createLinearGradient(0, deskY, 0, h);
      if (d) { g.addColorStop(0, 'rgba(92,64,42,.55)'); g.addColorStop(1, 'rgba(52,36,26,.75)'); }
      else { g.addColorStop(0, 'rgba(150,108,70,.42)'); g.addColorStop(1, 'rgba(112,78,50,.52)'); }
      ctx.fillStyle = g;
      ctx.fillRect(0, deskY, w, h - deskY);

      /* 木板缝 */
      ctx.strokeStyle = d ? 'rgba(30,20,14,.45)' : 'rgba(80,54,34,.32)';
      ctx.lineWidth = 2;
      for (var i = 1; i < 4; i++) {
        var yy = deskY + (h - deskY) * (i / 4);
        ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(w, yy); ctx.stroke();
      }
      /* 木纹
         2026-11-20：原来每帧现取随机数画木纹 —— 26 条纹理每一帧都换位置，
         整张桌子在"蠕动"。木纹是静态的东西，必须先算好。
         现在按 index 生成固定的伪随机（同一条纹每帧同一位置）。 */
      ctx.strokeStyle = d ? 'rgba(190,150,110,.10)' : 'rgba(90,62,40,.14)';
      ctx.lineWidth = 1;
      for (var k = 0; k < 26; k++) {
        var r1 = fract(Math.sin(k * 12.9898 + 4.1414) * 43758.5453);
        var r2 = fract(Math.sin(k * 78.233 + 1.2345) * 43758.5453);
        var r3 = fract(Math.sin(k * 39.425 + 7.7777) * 43758.5453);
        var y2 = deskY + r1 * (h - deskY);
        ctx.beginPath();
        ctx.moveTo(r2 * w, y2);
        ctx.bezierCurveTo(w * 0.3, y2 + 4, w * 0.6, y2 - 4, w * (0.6 + r3 * 0.4), y2);
        ctx.stroke();
      }
      /* 桌沿高光 */
      ctx.fillStyle = d ? 'rgba(210,170,120,.16)' : 'rgba(230,196,150,.30)';
      ctx.fillRect(0, deskY, w, 3);

      /* 悬赏单：三张，纸边做旧、上面是 WANTED 风格的抽象版式 */
      var posters = [
        { x: w * 0.12, y: h * 0.14, w: Math.min(w * 0.2, 190), h: Math.min(h * 0.44, 250), rot: -0.05 },
        { x: w * 0.42, y: h * 0.09, w: Math.min(w * 0.22, 210), h: Math.min(h * 0.48, 270), rot: 0.03 },
        { x: w * 0.74, y: h * 0.16, w: Math.min(w * 0.18, 175), h: Math.min(h * 0.42, 240), rot: -0.02 }
      ];
      posters.forEach(function (p) {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = d ? 'rgba(214,196,164,.16)' : 'rgba(238,224,192,.62)';
        rrect(ctx, 0, 0, p.w, p.h, 2);
        ctx.fill();
        ctx.strokeStyle = d ? 'rgba(150,120,80,.35)' : 'rgba(140,104,64,.45)';
        ctx.lineWidth = 1.4;
        ctx.stroke();
        /* 大标题条（代表 WANTED） */
        ctx.fillStyle = d ? 'rgba(60,40,30,.55)' : 'rgba(70,48,32,.62)';
        ctx.fillRect(p.w * 0.12, p.h * 0.1, p.w * 0.76, p.h * 0.09);
        /* 头像框：轮廓剪影 */
        ctx.strokeStyle = d ? 'rgba(70,50,36,.5)' : 'rgba(70,48,32,.55)';
        ctx.lineWidth = 2;
        var bx = p.w * 0.24, by = p.h * 0.26, bw = p.w * 0.52, bh = p.h * 0.4;
        ctx.strokeRect(bx, by, bw, bh);
        ctx.beginPath();
        ctx.arc(bx + bw / 2, by + bh * 0.38, bw * 0.2, 0, 6.283);
        ctx.moveTo(bx + bw * 0.2, by + bh * 0.92);
        ctx.quadraticCurveTo(bx + bw / 2, by + bh * 0.55, bx + bw * 0.8, by + bh * 0.92);
        ctx.stroke();
        /* 下方的「赏金」数字：抽象粗条 */
        ctx.fillStyle = d ? 'rgba(150,60,44,.6)' : 'rgba(150,52,40,.62)';
        ctx.fillRect(p.w * 0.2, p.h * 0.73, p.w * 0.6, p.h * 0.06);
        for (var q = 0; q < 3; q++) {
          ctx.fillStyle = d ? 'rgba(70,50,36,.34)' : 'rgba(74,52,34,.38)';
          ctx.fillRect(p.w * 0.14, p.h * (0.84 + q * 0.045), p.w * (0.72 - q * 0.12), 2.6);
        }
        /* 钉子 */
        ctx.beginPath();
        ctx.arc(p.w / 2, 6, 3.4, 0, 6.283);
        ctx.fillStyle = d ? 'rgba(200,190,170,.65)' : 'rgba(120,112,96,.75)';
        ctx.fill();
        ctx.restore();
      });

      /* 金币：椭圆 + 内圈 + 高光，轻微转动 */
      coins.forEach(function (c) {
        var squish = 0.34 + 0.3 * Math.abs(Math.cos(t * 0.02 + c.ph));
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.tilt);
        ctx.beginPath();
        ctx.ellipse(0, 0, c.r, c.r * squish, 0, 0, 6.283);
        var cg = ctx.createLinearGradient(-c.r, -c.r, c.r, c.r);
        if (d) { cg.addColorStop(0, 'rgba(226,184,96,.85)'); cg.addColorStop(1, 'rgba(150,112,48,.8)'); }
        else { cg.addColorStop(0, 'rgba(240,204,120,.92)'); cg.addColorStop(1, 'rgba(178,134,58,.88)'); }
        ctx.fillStyle = cg;
        ctx.fill();
        ctx.strokeStyle = d ? 'rgba(120,88,36,.6)' : 'rgba(140,100,40,.6)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        /* 币面上的小星 */
        ctx.beginPath();
        for (var s = 0; s < 10; s++) {
          var rad = (s % 2 === 0) ? c.r * 0.44 : c.r * 0.18;
          var ang = -Math.PI / 2 + s * Math.PI / 5;
          var px = Math.cos(ang) * rad, py = Math.sin(ang) * rad * squish;
          s === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = d ? 'rgba(120,84,30,.55)' : 'rgba(150,104,36,.5)';
        ctx.fill();
        ctx.restore();
      });
      ctx.restore();
    };
  }

  /* =====================================================================
     7. 作品：向下滚动的文字（诗句 / 小说片段 / 歌词 / 台词）
        90 条，三列错开滚动，5 分钟内不重复
     ===================================================================== */
  var LINES = [
    '海内存知己，天涯若比邻', '落霞与孤鹜齐飞，秋水共长天一色',
    '长风破浪会有时，直挂云帆济沧海', '山重水复疑无路，柳暗花明又一村',
    '大鹏一日同风起，扶摇直上九万里', '莫愁前路无知己，天下谁人不识君',
    '乘风破浪会有时', '天生我材必有用，千金散尽还复来',
    '路漫漫其修远兮，吾将上下而求索', '衣带渐宽终不悔，为伊消得人憔悴',
    '众里寻他千百度，蓦然回首，那人却在灯火阑珊处',
    '人生若只如初见，何事秋风悲画扇', '十年生死两茫茫，不思量，自难忘',
    '但愿人长久，千里共婵娟', '举杯邀明月，对影成三人',
    '会当凌绝顶，一览众山小', '不畏浮云遮望眼，只缘身在最高层',
    '千磨万击还坚劲，任尔东西南北风', '宝剑锋从磨砺出，梅花香自苦寒来',
    '纸上得来终觉浅，绝知此事要躬行', '问渠那得清如许，为有源头活水来',
    '少年不识愁滋味，爱上层楼', '此心安处是吾乡',
    '愿有岁月可回首，且以深情共白头', '山川异域，风月同天',
    '所谓无底深渊，下去，也是前程万里', '满地都是六便士，他却抬头看见了月亮',
    '生活不止眼前的苟且，还有诗和远方', '你要做一个不动声色的大人了',
    '我们都是阴沟里的虫子，但总还是得有人仰望星空',
    '给岁月以文明，而不是给文明以岁月', '弱小和无知不是生存的障碍，傲慢才是',
    '不要温和地走进那个良夜', '面朝大海，春暖花开',
    '黑夜给了我黑色的眼睛，我却用它寻找光明', '卑鄙是卑鄙者的通行证，高尚是高尚者的墓志铭',
    '你站在桥上看风景，看风景的人在楼上看你',
    '从前车马很慢，书信很远，一生只够爱一个人',
    '愿你在被打击时，记起你的珍贵', '愿中国青年都摆脱冷气，只是向上走',
    '有一分热，发一分光，不必等候炬火', '其实地上本没有路，走的人多了，也便成了路',
    '沉默呵，沉默呵！不在沉默中爆发，就在沉默中灭亡',
    '我以我血荐轩辕', '寄意寒星荃不察，我以我血荐轩辕',
    '悄悄是别离的笙箫，夏虫也为我沉默',
    '你是一树一树的花开，是燕在梁间呢喃',
    '人生天地间，忽如远行客', '天地不仁，以万物为刍狗',
    '知之为知之，不知为不知，是知也', '君子和而不同，小人同而不和',
    '不患人之不己知，患不知人也', '己所不欲，勿施于人',
    '天行健，君子以自强不息', '地势坤，君子以厚德载物',
    '穷则变，变则通，通则久', '苟日新，日日新，又日新',
    '大学之道，在明明德，在亲民，在止于至善',
    '格物致知，诚意正心', '修身齐家治国平天下',
    '先天下之忧而忧，后天下之乐而乐', '不以物喜，不以己悲',
    '醉翁之意不在酒，在乎山水之间也', '水陆草木之花，可爱者甚蕃',
    '出淤泥而不染，濯清涟而不妖', '斯是陋室，惟吾德馨',
    '苔痕上阶绿，草色入帘青', '谈笑有鸿儒，往来无白丁',
    '黄沙百战穿金甲，不破楼兰终不还', '醉卧沙场君莫笑，古来征战几人回',
    '但使龙城飞将在，不教胡马度阴山', '醉里挑灯看剑，梦回吹角连营',
    '八百里分麾下炙，五十弦翻塞外声', '想当年，金戈铁马，气吞万里如虎',
    '了却君王天下事，赢得生前身后名', '可怜白发生',
    '东风夜放花千树，更吹落，星如雨', '宝马雕车香满路',
    '少年侠气，交结五都雄', '肝胆一古剑，波涛两浮萍',
    '一万年太久，只争朝夕', '世上无难事，只要肯登攀',
    '雄关漫道真如铁，而今迈步从头越', '待到山花烂漫时，她在丛中笑',
    '数风流人物，还看今朝', '独立寒秋，湘江北去，橘子洲头',
    '恰同学少年，风华正茂', '问苍茫大地，谁主沉浮',
    '这世界有那么多人，多幸运我有个我们', '我曾难自拔于世界之大',
    '像我这样优秀的人，本该灿烂过一生', '你说你最爱丁香花',
    '越过山丘，虽然已白了头', '生活像一把无情刻刀，改变了我们模样',
    '人生得意须尽欢，莫使金樽空对月',
    '五花马，千金裘，呼儿将出换美酒',
    '长风万里送秋雁，对此可以酣高楼',
    '晴空一鹤排云上，便引诗情到碧霄',
    '沉舟侧畔千帆过，病树前头万木春',
    '山明水净夜来霜，数树深红出浅黄',
    '自古逢秋悲寂寥，我言秋日胜春朝',
    '一年好景君须记，最是橙黄橘绿时',
    '竹外桃花三两枝，春江水暖鸭先知',
    '等闲识得东风面，万紫千红总是春',
    '小楼一夜听春雨，深巷明朝卖杏花',
    '沾衣欲湿杏花雨，吹面不寒杨柳风',
    '绿杨烟外晓寒轻，红杏枝头春意闹',
    '无可奈何花落去，似曾相识燕归来',
    '人生自是有情痴，此恨不关风与月',
    '两情若是久长时，又岂在朝朝暮暮',
    '今宵酒醒何处，杨柳岸晓风残月',
    '此去经年，应是良辰好景虚设',
    '落花人独立，微雨燕双飞',
    '记得小苹初见，两重心字罗衣',
    '山有木兮木有枝，心悦君兮君不知',
    '青青子衿，悠悠我心',
    '所谓伊人，在水一方',
    '桃之夭夭，灼灼其华',
    '关关雎鸠，在河之洲',
    '路出寒云外，人归暮雪时',
    '柴门闻犬吠，风雪夜归人',
    '孤舟蓑笠翁，独钓寒江雪',
    '千山鸟飞绝，万径人踪灭',
    '空山不见人，但闻人语响',
    '返景入深林，复照青苔上',
    '明月松间照，清泉石上流',
    '行到水穷处，坐看云起时',
    '江流天地外，山色有无中',
    '大漠孤烟直，长河落日圆',
    '黄河远上白云间，一片孤城万仞山',
    '春江潮水连海平，海上明月共潮生',
    '江畔何人初见月，江月何年初照人',
    '人生代代无穷已，江月年年只相似',
    '落木千山天远大，澄江一道月分明'
  ];

  function scenePoetry() {
    var rng = mkRng(71);
    var cols = [], built = false, queue = [], qi = 0;
    function nextLine() {
      /* 按打乱后的顺序一条条往下发，90 条走完才回到开头 ——
         站长要求「停留 5 分钟不重样」，随机取会撞车，顺序发才保证不重复。 */
      if (qi >= queue.length) qi = 0;
      return queue[qi++];
    }
    function build(w, h) {
      cols = [];
      var n = clamp(Math.round(w / 340), 2, 4);
      /* 打乱一份，保证一轮之内不重复 */
      var pool = LINES.slice();
      for (var i = pool.length - 1; i > 0; i--) {
        var j = Math.floor(rng() * (i + 1));
        var tmp = pool[i]; pool[i] = pool[j]; pool[j] = tmp;
      }
      queue = pool; qi = 0;

      for (var c = 0; c < n; c++) {
        var items = [];
        /* 一开始就铺满整屏：原来从屏幕上方一列排下来，打开时前十几秒什么都看不到
           （每帧只走 0.22px，等它飘进视野要十几秒）。现在均匀铺开，立刻可见。 */
        var per = Math.max(5, Math.ceil((h + 120) / 132));
        for (var k = 0; k < per; k++) {
          items.push({
            text: nextLine(),
            y: (h + 120) * (k / per) - 60 + rng() * 40,
            size: 13 + Math.floor(rng() * 5) * 2,
            a: 0.16 + rng() * 0.20,
            sp: 0.20 + rng() * 0.12
          });
        }
        cols.push({ x: (w / (n + 1)) * (c + 1) + (rng() - 0.5) * 30, items: items });
      }
      /* 第一列错开一点，避免三列齐头并进像表格 */
      if (cols[0]) cols[0].items.forEach(function (it, i) { if (i % 2) it.y += 46; });
      built = true;
    }
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      if (!built) build(w, h);
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var gap = (h + 120) / Math.max(6, Math.ceil((h + 120) / 96));
      cols.forEach(function (col) {
        col.items.forEach(function (it) {
          it.y += it.sp;                       /* 向下滚 */
          if (it.y > h + 70) {
            it.y -= h + 120;
            it.text = nextLine();
          }
          /* 上下边缘淡出，不硬切 */
          var edge = Math.min(1, Math.min(it.y + 50, h + 40 - it.y) / 110);
          if (edge <= 0) return;
          ctx.globalAlpha = Math.min(0.55, it.a * edge);
          ctx.fillStyle = d ? 'rgba(232,226,208,1)' : 'rgba(66,56,42,1)';
          ctx.font = '500 ' + it.size + 'px "Noto Serif SC","Songti SC",serif';
          ctx.fillText(it.text, col.x, it.y);
        });
      });
      ctx.restore();
    };
  }

  /* =====================================================================
     8. 星空：夜间银河 / 白天阳光与云气（两侧主题差别要一眼看出）
     ===================================================================== */
  function sceneSky() {
    var stars = [], rings = null, arm = 0, clouds = [], motes = [], lastDark = null;
    function buildRings() {
      rings = [];
      for (var k = 0; k < 11; k++)
        rings.push({ w: 9 + k * 1.1, ph: k * 0.46, a: 0.10 + (k % 3) * 0.022 });
    }
    function buildLight(w, h) {
      clouds = [];
      for (var i = 0; i < 5; i++) {
        clouds.push({
          x: (w / 5) * i + 60, y: h * (0.10 + 0.16 * i % 0.5),
          s: 0.7 + (i % 3) * 0.35, v: 0.06 + (i % 2) * 0.05, ph: i * 1.3
        });
      }
      motes = [];
      for (var k = 0; k < 60; k++) {
        motes.push({ x: Math.random() * w, y: Math.random() * h, r: 1.2 + Math.random() * 2.6, p: Math.random() * 6.28, v: 0.08 + Math.random() * 0.12 });
      }
    }
    return function (ctx, w, h, t) {
      var dark = global.__artIsDark();
      if (lastDark !== dark) { lastDark = dark; stars = []; rings = null; arm = 0; clouds = []; motes = []; }

      if (!dark) {
        /* ---------- 白天：左上一束阳光 + 几团云 + 浮尘 ---------- */
        if (!clouds.length) buildLight(w, h);
        /* 阳光斜射 */
        var sun = ctx.createLinearGradient(0, 0, w * 0.75, h);
        sun.addColorStop(0, 'rgba(255,238,196,.55)');
        sun.addColorStop(0.35, 'rgba(255,232,180,.16)');
        sun.addColorStop(1, 'rgba(255,236,190,0)');
        ctx.fillStyle = sun;
        ctx.fillRect(0, 0, w, h);
        /* 光柱 */
        ctx.save();
        ctx.globalAlpha = 0.10;
        for (var b = 0; b < 4; b++) {
          ctx.beginPath();
          ctx.moveTo(-100 + b * 60, -50);
          ctx.lineTo(180 + b * 60, -50);
          ctx.lineTo(w * (0.55 + b * 0.05), h);
          ctx.lineTo(w * (0.2 + b * 0.05), h);
          ctx.closePath();
          ctx.fillStyle = '#fff4d0';
          ctx.fill();
        }
        ctx.restore();
        /* 云：几团重叠的圆，慢速右移 */
        clouds.forEach(function (c) {
          c.x += c.v; if (c.x > w + 200) c.x = -180;
          ctx.save();
          ctx.translate(c.x, c.y + Math.sin(t * 0.004 + c.ph) * 6);
          ctx.scale(c.s, c.s);
          ctx.fillStyle = 'rgba(255,253,246,.72)';
          [[0, 0, 46], [42, 8, 34], [-40, 10, 30], [18, -18, 30]].forEach(function (o) {
            ctx.beginPath(); ctx.arc(o[0], o[1], o[2], 0, 6.283); ctx.fill();
          });
          ctx.fillStyle = 'rgba(240,232,214,.5)';
          ctx.beginPath(); ctx.ellipse(0, 26, 76, 14, 0, 0, 6.283); ctx.fill();
          ctx.restore();
        });
        /* 浮尘：暖色小亮点，缓缓上浮 */
        motes.forEach(function (m) {
          m.y -= m.v; if (m.y < -10) { m.y = h + 10; m.x = Math.random() * w; }
          var a = 0.12 + 0.10 * Math.sin(t * 0.02 + m.p);
          ctx.beginPath();
          ctx.arc(m.x + Math.sin(t * 0.01 + m.p) * 6, m.y, m.r, 0, 6.283);
          ctx.fillStyle = 'rgba(214,168,96,' + a.toFixed(3) + ')';
          ctx.fill();
        });
        return;
      }

      /* ---------- 夜里：稳定银河 + 星点 ---------- */
      if (stars.length === 0) {
        var n = Math.max(180, Math.round(w * h / 5200));
        for (var i = 0; i < n; i++) stars.push({
          x: Math.random() * w, y: Math.random() * h,
          r: rr(1.0, 2.6), p: rr(0, 6.28), s: rr(0.15, 0.35)
        });
      }
      if (!rings) buildRings();

      ctx.save();
      ctx.translate(w * 0.62, h * 0.42);
      for (var k2 = 0; k2 < rings.length; k2++) {
        var r = rings[k2];
        ctx.beginPath();
        ctx.arc(0, 0, (k2 + 1) * Math.min(w, h) * 0.055, arm + r.ph, arm + r.ph + 1.75);
        ctx.strokeStyle = 'rgba(120,145,230,' + r.a.toFixed(3) + ')';
        ctx.lineWidth = r.w;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
      ctx.restore();
      arm += 0.0035;

      stars.forEach(function (s) {
        var a = 0.55 + 0.28 * Math.sin(t * 0.012 * s.s * 4 + s.p);
        var glow = ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r * 3.2);
        glow.addColorStop(0, 'rgba(245,232,182,' + (a * 0.45).toFixed(3) + ')');
        glow.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = glow;
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r * 3.2, 0, 6.283); ctx.fill();
        ctx.beginPath(); ctx.arc(s.x, s.y, s.r, 0, 6.283);
        ctx.fillStyle = 'rgba(255,246,214,' + a.toFixed(3) + ')';
        ctx.fill();
        if (s.r > 2.2) {
          ctx.beginPath();
          ctx.moveTo(s.x - 8, s.y); ctx.lineTo(s.x + 8, s.y);
          ctx.moveTo(s.x, s.y - 8); ctx.lineTo(s.x, s.y + 8);
          ctx.strokeStyle = 'rgba(255,246,214,' + (a * 0.55).toFixed(3) + ')';
          ctx.lineWidth = 0.9; ctx.stroke();
        }
      });
    };
  }

  /* =====================================================================
     9. 资料：堆满书的书桌
     ===================================================================== */
  function sceneDesk() {
    var rng = mkRng(89);
    var books = [], built = false;
    var SPINES = ['#8c5a4a', '#5f7f6a', '#6a6f95', '#a1834c', '#7d5a76', '#4f7285', '#9a6b46', '#68806a'];
    function build(w, h) {
      books = [];
      /* 三摞书 */
      var stacks = [
        { x: w * 0.16, n: 7, base: h * 0.92 },
        { x: w * 0.44, n: 9, base: h * 0.94 },
        { x: w * 0.72, n: 6, base: h * 0.93 }
      ];
      stacks.forEach(function (st, si) {
        var y = st.base;
        for (var i = 0; i < st.n; i++) {
          var bw = 92 + rng() * 92, bh = 12 + rng() * 9;
          y -= bh + 1;
          books.push({
            x: st.x - bw / 2 + (rng() - 0.5) * 12,
            y: y, w: bw, h: bh,
            c: SPINES[(si * 3 + i) % SPINES.length],
            rot: (rng() - 0.5) * 0.05
          });
        }
      });
      built = true;
    }
    return function (ctx, w, h) {
      var d = global.__artIsDark();
      if (!built) build(w, h);
      ctx.save();
      ctx.globalAlpha = d ? 0.30 : 0.34;

      /* 桌面 */
      var deskY = h * 0.62;
      var g = ctx.createLinearGradient(0, deskY, 0, h);
      if (d) { g.addColorStop(0, 'rgba(70,60,48,.55)'); g.addColorStop(1, 'rgba(40,34,28,.7)'); }
      else { g.addColorStop(0, 'rgba(158,126,92,.30)'); g.addColorStop(1, 'rgba(126,96,66,.38)'); }
      ctx.fillStyle = g;
      ctx.fillRect(0, deskY, w, h - deskY);
      ctx.fillStyle = d ? 'rgba(200,170,130,.12)' : 'rgba(226,196,156,.28)';
      ctx.fillRect(0, deskY, w, 2.5);

      /* 书堆 */
      books.forEach(function (b) {
        ctx.save();
        ctx.translate(b.x + b.w / 2, b.y + b.h / 2);
        ctx.rotate(b.rot);
        ctx.fillStyle = b.c;
        ctx.globalAlpha = (d ? 0.26 : 0.34);
        ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
        /* 书脊上的一道压印 */
        ctx.globalAlpha = (d ? 0.30 : 0.36);
        ctx.fillStyle = d ? 'rgba(240,230,210,.5)' : 'rgba(250,244,230,.55)';
        ctx.fillRect(-b.w / 2 + 8, -b.h / 2 + b.h * 0.32, b.w * 0.42, 1.6);
        ctx.fillRect(-b.w / 2 + 8, -b.h / 2 + b.h * 0.62, b.w * 0.28, 1.4);
        ctx.restore();
      });
      /* 一本摊开的书 */
      ctx.save();
      ctx.translate(w * 0.58, deskY + 26);
      ctx.rotate(-0.04);
      ctx.fillStyle = d ? 'rgba(236,228,206,.20)' : 'rgba(252,248,238,.75)';
      ctx.beginPath();
      ctx.moveTo(-70, 0); ctx.quadraticCurveTo(0, -14, 70, 0);
      ctx.lineTo(70, 30); ctx.quadraticCurveTo(0, 16, -70, 30);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = d ? 'rgba(200,190,170,.3)' : 'rgba(150,130,100,.4)';
      ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, -10); ctx.lineTo(0, 22); ctx.stroke();
      /* 书页上的字行（抽象） */
      ctx.fillStyle = d ? 'rgba(200,190,170,.22)' : 'rgba(140,120,92,.30)';
      for (var i = 0; i < 4; i++) { ctx.fillRect(-58, 4 + i * 5, 50 - i * 4, 1.2); ctx.fillRect(8, 4 + i * 5, 50 - i * 5, 1.2); }
      ctx.restore();
      ctx.restore();
    };
  }

  /* =====================================================================
     10. 休闲：六个游戏的封面横向滚动
     ===================================================================== */
  function sceneGameCovers() {
    var COVERS = [
      { t: '2048', c: '#d8a24a', mark: 'num' },
      { t: '俄罗斯方块', c: '#5f8fc0', mark: 'blocks' },
      { t: '贪吃蛇', c: '#6aa06a', mark: 'snake' },
      { t: '打砖块', c: '#b06a9a', mark: 'brick' },
      { t: 'Flappy Bird', c: '#c9a24a', mark: 'bird' },
      { t: '乒乓', c: '#6a9aa8', mark: 'pong' }
    ];
    var off = 0;
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      ctx.save();
      ctx.globalAlpha = d ? 0.26 : 0.32;
      var cw = 132, ch = 168, gap = 34;
      var total = COVERS.length * (cw + gap);
      off += 0.42;
      if (off > total) off -= total;
      var y = h * 0.5 - ch / 2;
      for (var pass = 0; pass < 2; pass++) {
        COVERS.forEach(function (cv, i) {
          var x = i * (cw + gap) - off + pass * total;
          if (x > w + 60 || x < -cw - 60) return;
          /* 封面卡 */
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(Math.sin((t * 0.02) + i) * 0.012);
          ctx.fillStyle = cv.c;
          ctx.globalAlpha = (d ? 0.22 : 0.30);
          rrect(ctx, 0, 0, cw, ch, 6);
          ctx.fill();
          ctx.strokeStyle = d ? 'rgba(240,236,226,.35)' : 'rgba(60,50,38,.35)';
          ctx.lineWidth = 1.4;
          ctx.stroke();
          /* 封面图案 */
          ctx.globalAlpha = (d ? 0.40 : 0.48);
          ctx.strokeStyle = ctx.fillStyle = d ? 'rgba(250,246,236,.85)' : 'rgba(255,252,246,.9)';
          drawCoverMark(ctx, cv.mark, cw / 2, ch * 0.34, cw * 0.3);
          /* 标题（这里用真字，方便认） */
          ctx.globalAlpha = (d ? 0.55 : 0.62);
          ctx.fillStyle = d ? 'rgba(250,246,236,1)' : 'rgba(48,40,30,1)';
          ctx.font = '600 14px "Noto Sans SC",sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(cv.t, cw / 2, ch - 30);
          ctx.restore();
        });
      }
      ctx.restore();
    };
  }

  function drawCoverMark(ctx, kind, cx, cy, r) {
    ctx.lineWidth = 3;
    if (kind === 'num') {
      ctx.font = '700 ' + Math.round(r * 1.1) + 'px "Noto Sans SC",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('2', cx - r * 0.45, cy);
      ctx.fillText('4', cx + r * 0.45, cy);
    } else if (kind === 'blocks') {
      for (var i = 0; i < 3; i++) for (var j = 0; j < 2; j++) {
        ctx.strokeRect(cx - r * 0.8 + i * r * 0.55, cy - r * 0.5 + j * r * 0.55, r * 0.5, r * 0.5);
      }
    } else if (kind === 'snake') {
      ctx.beginPath();
      ctx.moveTo(cx - r * .8, cy + r * .5);
      ctx.lineTo(cx - r * .3, cy + r * .5); ctx.lineTo(cx - r * .3, cy - r * .1);
      ctx.lineTo(cx + r * .3, cy - r * .1); ctx.lineTo(cx + r * .3, cy - r * .5);
      ctx.lineTo(cx + r * .8, cy - r * .5);
      ctx.stroke();
    } else if (kind === 'brick') {
      for (var k = 0; k < 4; k++) ctx.strokeRect(cx - r * 0.85 + (k % 2) * r * 0.45, cy - r * 0.7 + Math.floor(k / 2) * r * 0.42, r * 0.42, r * 0.34);
      ctx.beginPath(); ctx.arc(cx, cy + r * 0.62, r * 0.14, 0, 6.283); ctx.fill();
    } else if (kind === 'bird') {
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.45, 0, 6.283); ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.2, cy - r * 0.05); ctx.lineTo(cx - r * 0.45, cy - r * 0.22);
      ctx.moveTo(cx - r * 0.4, cy + r * 0.05); ctx.lineTo(cx - r * 0.62, cy + r * 0.12);
      ctx.stroke();
      for (var q = 0; q < 3; q++) ctx.fillRect(cx - r * 0.95, cy - r * 0.6 + q * r * 0.62, r * 0.16, r * 0.32);
    } else {
      ctx.beginPath(); ctx.arc(cx - r * 0.55, cy, r * 0.16, 0, 6.283); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + r * 0.55, cy, r * 0.16, 0, 6.283); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cx - r * 0.5, cy); ctx.lineTo(cx + r * 0.5, cy); ctx.stroke();
      ctx.strokeRect(cx - r * 0.86, cy - r * 0.7, r * 0.14, r * 1.4);
      ctx.strokeRect(cx + r * 0.72, cy - r * 0.7, r * 0.14, r * 1.4);
    }
  }

  /* =====================================================================
     11. 兜底：极淡的光斑（后台、个人主页等功能页）
     ===================================================================== */
  function sceneDust() {
    var dots = [], built = false;
    return function (ctx, w, h, t) {
      var d = global.__artIsDark();
      if (!built) {
        for (var i = 0; i < 70; i++) dots.push({ x: Math.random() * w, y: Math.random() * h, r: rr(12, 36), p: rr(0, 6.28), s: rr(0.2, 0.5) });
        built = true;
      }
      dots.forEach(function (x) {
        var a = 0.035 + 0.02 * Math.sin(t * 0.006 * x.s + x.p);
        var g = ctx.createRadialGradient(x.x, x.y, 0, x.x, x.y, x.r);
        g.addColorStop(0, (d ? 'rgba(170,190,255,' : 'rgba(196,160,96,') + a.toFixed(3) + ')');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x.x, x.y, x.r, 0, 6.283); ctx.fill();
      });
    };
  }

  /* =====================================================================
     注册表：页面 → 场景
     按站长 2026-11-19 的 16 条要求逐条对照：
       1  通知/代办 → 海报上滚        2  在校 → 校门静态
       3  活动 → 气球蛋糕             4  团建 → 团徽红旗
       5  论坛 → 火柴人讨论           6  悬赏 → 西部赏金单+木桌+金币
       7  作品 → 诗文下滚             8  风采 → 星空
       9  资料 → 堆满书的书桌         10 考试 → 不要
       11 链接 → 不要                 12 开发区 → 不动
       13 休闲 → 6 个游戏封面滚动     14 班徽 → 不要
       15 成员 → 不要                 16 意见箱 → 不要（页面自带红箱子）
     ===================================================================== */
  var REGISTRY = {
    /* 有专属场景 */
    notices: { fn: function () { return scenePosters(11); }, key: 'posters' },
    notice: { fn: function () { return scenePosters(11); }, key: 'posters' },
    /* 2026-11-20：代办原来用 seed 29，站长看出来「通知和代办背景不一样」。
       这两个页面本质是同一类内容（都贴条子），背景该是同一面墙，
       所以统一到同一个种子，切页时背景也是连续的。 */
    todos: { fn: function () { return scenePosters(11); }, key: 'posters' },
    campus: { fn: sceneGate, key: 'gate', still: true },
    teambuilding: { fn: sceneParty, key: 'party' },
    league: { fn: sceneLeague, key: 'league' },
    forum: { fn: sceneForum, key: 'forum' },
    post: { fn: sceneForum, key: 'forum' },
    helps: { fn: sceneWestern, key: 'western' },
    works: { fn: scenePoetry, key: 'poetry' },
    work: { fn: scenePoetry, key: 'poetry' },
    gallery: { fn: sceneSky, key: 'sky' },
    index: { fn: sceneSky, key: 'sky' },
    resources: { fn: sceneDesk, key: 'desk' },
    fun: { fn: sceneGameCovers, key: 'covers' },
    dev: { key: 'rain' },        /* 场景由 art-layer.js 里的代码雨负责 */
    repo: { key: 'rain' },

    /* 明确不要背景（连那层暖色光晕也去掉） */
    exam: { none: true },
    links: { none: true },
    identity: { none: true },
    members: { none: true },
    feedback: { none: true }
  };

  /* 没登记的页面：极淡光斑，别让背景空着 */
  function lookup(page) {
    return REGISTRY[page] || { fn: sceneDust, key: 'dust' };
  }

  global.ArtScenes = {
    lookup: lookup,
    sceneDust: sceneDust,
    sceneSky: sceneSky,
    keys: Object.keys(REGISTRY)
  };
})(window);
