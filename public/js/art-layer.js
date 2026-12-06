/* =====================================================================
   全局艺术层 art-layer.js  ——  全站注入，无需改各页面
   ---------------------------------------------------------------------
   硬约束：所有特效由 Canvas / CSS 生成，不下载任何图片、动画、3D 文件。
   页面通过 [data-page] 拿到自己的专属特效；功能版自动全部关闭。
   ===================================================================== */
(function(){
'use strict';

var root=document.documentElement;
var PREF_KEY='classsite:art';
var PAGE=(location.pathname.split('/').pop()||'index.html').replace(/\?.*/,'').replace(/\.html$/,'')||'index';
root.setAttribute('data-page',PAGE);

/* ---------- 偏好：美术版 / 功能版 ---------- */
function readPref(){
  try{var o=JSON.parse(localStorage.getItem(PREF_KEY)||'{}');return {mode:o.mode==='func'?'func':'art',fx:o.fx!==false};}
  catch(e){return {mode:'art',fx:true};}
}
function writePref(p){try{localStorage.setItem(PREF_KEY,JSON.stringify(p));}catch(e){}}
var pref=readPref();
function applyMode(){root.setAttribute('data-ui-mode',pref.mode);}
applyMode();
window.ArtLayer={
  get:function(){return {mode:pref.mode,fx:pref.fx};},
  setMode:function(m){pref.mode=m==='func'?'func':'art';writePref(pref);applyMode();window.dispatchEvent(new CustomEvent('artmodechange',{detail:pref}));},
  setFx:function(v){pref.fx=!!v;writePref(pref);window.dispatchEvent(new CustomEvent('artfxchange',{detail:pref}));}
};

/* ---------- 注入 CSS ---------- */
function injectCss(){
  /* 样式表已经在 <head> 里了（见 tools/inject_css_links.js），这里只是兜底 */
  if(document.querySelector('link[href*="art-layer.css"]'))return;
  var l=document.createElement('link');
  l.rel='stylesheet';l.href=(location.pathname.indexOf('/_uipreview/')>=0?'../':'')+'css/art-layer.css';
  l.setAttribute('data-art-layer','1');document.head.appendChild(l);
}
injectCss();

/* ---------- Canvas 工具：每个页面一个画布，随窗口缩放 ---------- */
/*
  两块遮罩的第一块：压暗层（2026-11-20，按示例同学07的建议加）

  他的原话：「背景不遮内容就可以；每一页底下既然有一根线（下面写着网站名 圈c啥的），
  就不应该是透明的……可以搞两块遮罩按照这个顺序叠起来，这样保留动画但是不影响内容。」

  这里的顺序是死的：**画布在前、遮罩在后**。
  所以必须在画布已经插进 DOM 之后调用，用 insertBefore(veil, canvas.nextSibling)。
  写反了（先插遮罩、再插画布到最前面）画布会重新变成第一个元素，
  遮罩就被压到底下，看起来像"没生效"。
*/
function ensureVeilAfterCanvas(canvasEl){
  if(document.querySelector('.art-veil'))return;
  var v=document.createElement('div');
  v.className='art-veil';
  v.setAttribute('aria-hidden','true');
  var ref=canvasEl&&canvasEl.nextSibling;
  if(ref)document.body.insertBefore(v,ref);
  else document.body.appendChild(v);
}

function makeCanvas(draw,opts){
  opts=opts||{};
  var c=document.createElement('canvas');
  c.className='art-canvas';
  c.setAttribute('data-art-canvas','1');
  document.body.insertBefore(c,document.body.firstChild);
  /*
    ★ 顺序必须是这样：先把画布插成第一个，再把遮罩插成第二个。
      反过来写（先遮罩后画布）会让画布又变成第一个 —— 遮罩被压到下面，
      z-index 再对也没用，因为 DOM 顺序决定了同层级的堆叠。实测踩过。
  */
  ensureVeilAfterCanvas(c);
  var ctx=c.getContext('2d'),w=0,h=0,raf=null,t=0,running=true;
  function size(){
    var dpr=Math.min(window.devicePixelRatio||1,2);
    w=window.innerWidth;h=window.innerHeight;
    c.width=w*dpr;c.height=h*dpr;c.style.width=w+'px';c.style.height=h+'px';
    ctx.setTransform(dpr,0,0,dpr,0,0);
    /* 静态场景（比如校门）：尺寸一变就重画一次，但不开动画循环 */
    if(opts.still){ctx.clearRect(0,0,w,h);draw(ctx,w,h,0);}
  }
  size();window.addEventListener('resize',size);
  function frame(){
    if(!running)return;
    t++;ctx.clearRect(0,0,w,h);draw(ctx,w,h,t);raf=requestAnimationFrame(frame);
  }
  if(!opts.still&&pref.fx&&pref.mode==='art')frame();
  function stop(){running=false;if(raf)cancelAnimationFrame(raf);raf=null;ctx.clearRect(0,0,w,h);}
  function start(){if(opts.still){ctx.clearRect(0,0,w,h);draw(ctx,w,h,0);return;}if(running&&raf)return;running=true;t=0;frame();}
  window.addEventListener('artfxchange',function(e){e.detail.fx?start():stop();});
  window.addEventListener('artmodechange',function(e){e.detail.mode==='func'?stop():start();});
  return {stop:stop,start:start,canvas:c};
}
function isDark(){return root.getAttribute('data-theme')==='dark';}
/* 场景库要用：判断深浅、以及别的地方复用 */
window.__artIsDark=isDark;
function rand(a,b){return a+Math.random()*(b-a);}

/* ---------- 特效 1：代码雨（开发区，黑客帝国式向下飘动） ---------- */
function codeRain(){
  var glyphs='01{}[]();<>/=+-*&#$%@ABCDEF';
  var drops=[],cols=0,font=15;
  var handle=makeCanvas(function(ctx,w,h){
    cols=Math.floor(w/font);
    if(drops.length!==cols){
      drops=[];for(var i=0;i<cols;i++)drops.push(rand(-h,0));
    }
    ctx.fillStyle=isDark()?'rgba(6,10,8,.10)':'rgba(246,245,241,.13)';
    ctx.fillRect(0,0,w,h);
    ctx.font=font+'px monospace';
    for(var i=0;i<cols;i++){
      var ch=glyphs[Math.floor(Math.random()*glyphs.length)];
      ctx.fillStyle=isDark()?'rgba(110,220,150,'+rand(.25,.7)+')':'rgba(40,120,70,'+rand(.2,.5)+')';
      ctx.fillText(ch,i*font,drops[i]);
      drops[i]+=rand(2.2,5.5);
      if(drops[i]>h&&Math.random()>.975)drops[i]=rand(-200,0);
    }
  });
  /* 鼠标拖动时加速：横向拖动改速度，纵向拖动改密度感 */
  var dragging=false,boost=1,lastX=0;
  document.addEventListener('mousedown',function(e){dragging=true;lastX=e.clientX;});
  document.addEventListener('mouseup',function(){dragging=false;boost=1;});
  document.addEventListener('mousemove',function(e){
    if(!dragging)return;
    var dx=Math.abs(e.clientX-lastX);lastX=e.clientX;
    boost=Math.min(6,1+dx/12);
  });
  return handle;
}

/* ---------- 特效 2：夜间星空 / 白天光尘（首页、相册、作品） ---------- */
/*
  2026-11-19 两次修：
  ① 银河「异常闪动」：旋涡每一帧都用 rand(9,22) 重新取线宽，等于每秒抖 60 次；
     星点透明度也在 .45~.9 之间快速摆。现在线宽、半径、相位全部一次算好固定住，
     旋涡只按固定速度缓慢转，星点用很慢的呼吸（周期 20 秒级），不再跳。
  ② 「切到白天还是星空」：浅色主题下改画「阳光里的浮尘 / 云气」——
     暖色、大而柔、几乎不闪，看起来是白天而不是夜景。
*/
function starfield(swirl){
  var stars=[],rings=null,arm=0;

  /* 旋涡的 11 圈参数一次定死：半径系数、线宽、相位、透明度 */
  function buildRings(){
    rings=[];
    for(var k=0;k<11;k++){
      rings.push({
        m:(k+1)*0.055,
        w:9+k*1.1,
        ph:k*0.46,
        a:0.10+ (k%3)*0.022
      });
    }
  }

  var lastDark=null;
  var handle=makeCanvas(function(ctx,w,h,t){
    var dark=isDark();
    /* 主题一换，星点的数量和大小都要重算，否则白天还留着夜里的星星 */
    if(lastDark!==dark){lastDark=dark;stars=[];rings=null;arm=0;}
    if(stars.length===0){
      /* 密度按面积算：屏幕越大星越多，不再固定 150 让它显得空 */
      var n=dark?Math.max(180,Math.round(w*h/5200)):Math.max(40,Math.round(w*h/26000));
      for(var i=0;i<n;i++)stars.push({
        x:Math.random()*w,y:Math.random()*h,
        r:dark?rand(1.0,2.6):rand(6,18),
        p:rand(0,6.28),
        s:rand(.15,.35)          /* 呼吸速度：很慢，20 秒级别 */
      });
    }
    if(!rings)buildRings();

    /* ---- 浅色：阳光浮尘 + 云气，不画星空 ---- */
    if(!dark){
      /* 三团柔和云气，位置固定，极慢地漂 */
      for(var c=0;c<3;c++){
        var cx=w*(.22+c*.28)+Math.sin(t*.0022+c)*26;
        var cy=h*(.18+c*.26)+Math.cos(t*.0018+c*2)*18;
        var rr=Math.min(w,h)*(.34-c*.05);
        var g=ctx.createRadialGradient(cx,cy,0,cx,cy,rr);
        g.addColorStop(0,'rgba(232,196,138,.10)');
        g.addColorStop(.55,'rgba(214,196,160,.05)');
        g.addColorStop(1,'rgba(0,0,0,0)');
        ctx.fillStyle=g;
        ctx.beginPath();ctx.arc(cx,cy,rr,0,6.28);ctx.fill();
      }
      /* 浮尘：大、柔、透明度几乎不变，只有极轻微的明暗 */
      stars.forEach(function(s){
        var a=.045+.02*Math.sin(t*.004*s.s*6+s.p);
        var gg=ctx.createRadialGradient(s.x,s.y,0,s.x,s.y,s.r);
        gg.addColorStop(0,'rgba(198,160,96,'+a.toFixed(3)+')');
        gg.addColorStop(1,'rgba(198,160,96,0)');
        ctx.fillStyle=gg;
        ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,6.28);ctx.fill();
      });
      return;
    }

    /* ---- 深色：稳定不闪的银河 + 星点 ---- */
    if(swirl){
      ctx.save();ctx.translate(w*.62,h*.42);
      for(var k2=0;k2<rings.length;k2++){
        var r=rings[k2];
        ctx.beginPath();
        ctx.arc(0,0,(k2+1)*Math.min(w,h)*.055,arm+r.ph,arm+r.ph+1.75);
        ctx.strokeStyle='rgba(120,145,230,'+r.a.toFixed(3)+')';
        ctx.lineWidth=r.w;                 /* 固定线宽，不再每帧随机 */
        ctx.lineCap='round';
        ctx.stroke();
      }
      ctx.restore();
      arm+=0.0035;                          /* 匀速，不跳 */
    }
    stars.forEach(function(s){
      /* 慢呼吸：振幅小，周期长 —— 看起来是「在闪」，不是「在抖」 */
      var a=.55+.28*Math.sin(t*.012*s.s*4+s.p);
      var glow=ctx.createRadialGradient(s.x,s.y,0,s.x,s.y,s.r*3.2);
      glow.addColorStop(0,'rgba(245,232,182,'+(a*.45).toFixed(3)+')');
      glow.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=glow;
      ctx.beginPath();ctx.arc(s.x,s.y,s.r*3.2,0,6.28);ctx.fill();

      ctx.beginPath();ctx.arc(s.x,s.y,s.r,0,6.28);
      ctx.fillStyle='rgba(255,246,214,'+a.toFixed(3)+')';
      ctx.fill();
      if(s.r>2.2){
        ctx.beginPath();
        ctx.moveTo(s.x-8,s.y);ctx.lineTo(s.x+8,s.y);
        ctx.moveTo(s.x,s.y-8);ctx.lineTo(s.x,s.y+8);
        ctx.strokeStyle='rgba(255,246,214,'+(a*.55).toFixed(3)+')';
        ctx.lineWidth=.9;ctx.stroke();
      }
    });
  });
  return handle;
}

/* ---------- 特效 3：浮萍/晚霞（休闲区，柔和 drifting） ---------- */
function lilyPad(){
  var pads=[];
  var handle=makeCanvas(function(ctx,w,h,t){
    /* 2026-11-19：原来只有 16 片、透明度 .09，用户说「其他地方都没有背景及特效」。
       现在铺满整屏（按面积算数量），并加一层柔光，看得见但不抢内容。 */
    if(pads.length===0){
      var n=Math.max(18,Math.round(w*h/62000));
      for(var i=0;i<n;i++)pads.push({
        x:Math.random()*w, y:rand(-40,h),
        r:rand(16,46), p:rand(0,6.28), v:rand(.08,.3)
      });
    }
    pads.forEach(function(p){
      var x=p.x+Math.sin(t*.004+p.p)*24, y=p.y+Math.cos(t*.003+p.p)*12;
      var rot=Math.sin(t*.002+p.p)*.3;
      /* 柔光底 */
      var g=ctx.createRadialGradient(x,y,0,x,y,p.r*1.5);
      g.addColorStop(0,isDark()?'rgba(96,170,138,.14)':'rgba(74,150,112,.10)');
      g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=g;
      ctx.beginPath();ctx.ellipse(x,y,p.r*1.5,p.r*.85,rot,0,6.28);ctx.fill();
      /* 叶面 */
      ctx.beginPath();ctx.ellipse(x,y,p.r,p.r*.55,rot,0,6.28);
      ctx.fillStyle=isDark()?'rgba(84,158,126,.16)':'rgba(62,144,104,.13)';
      ctx.fill();
      ctx.strokeStyle=isDark()?'rgba(132,214,182,.26)':'rgba(52,124,92,.22)';
      ctx.lineWidth=1.1;ctx.stroke();
    });
  });
  return handle;
}

/* ---------- 首页 3D 展示：已移交 index.html 自己渲染（2026-11-19） ---------- */
/*
  原因：3D 要用真实的班级照片，照片数据在 index.html 里，全局脚本拿不到。
  原来在这里凭空造 4 张卡片、路径写死，既占地方又只露一小条。
  现在由首页渲染，并自带「3D / 平铺」切换；这里不再插手。
*/

/* ---------- 开发区：代码雨 + 虚化代码背景（用户点名要的） ---------- */
/*
  之前 codeRain() 只画在 z-index:-1 的画布上，被 body 背景挡住，等于没做。
  层级已修；这里再给开发区补一层「被压暗的代码纹理」背景，让代码雨有东西可落。
*/
function devBackdrop(){
  if(pref.mode==='func')return;
  if(PAGE!=='dev'&&PAGE!=='repo')return;
  if(document.querySelector('.art-codebg'))return;
  var bg=document.createElement('div');
  bg.className='art-codebg';
  var lines=[];
  /* 2026-11-19：原来只生成 60 行，铺不满整屏、看着像零星几行。
     按视口高度算行数（13px 字号 × 2.0 行距 ≈ 26px 一行），再多给一倍做滚动余量。 */
  var need=Math.ceil((window.innerHeight||900)/26)*2+20;
  var pool=['function','const','await','return','if','for','class','import','export','async','try','catch','let','var','new','this','map','filter'];
  var guard=0;
  while(lines.length<need&&guard++<600){
    var w=2+Math.floor(Math.random()*5),row=[];
    for(var i=0;i<w;i++)row.push(pool[Math.floor(Math.random()*pool.length)]);
    lines.push(row.join(' ')+' {');
  }
  bg.textContent=lines.join('\n');
  document.body.appendChild(bg);
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',devBackdrop);
else devBackdrop();


var page=PAGE;

/* =====================================================================
   按页面挂专属背景（2026-11-19 按站长 16 条要求重做）
   ---------------------------------------------------------------------
   场景实现都在 js/bg-scenes.js 里，这里只负责「哪一页用哪一个」，
   以及「哪些页面明确不要背景」。原来那套「四档浓淡」（浮萍 / 稿纸 / 光尘）
   用户觉得没设计感，已经整套换掉。
   ===================================================================== */
function mountScene(){
  /* 功能版：一个都不挂 */
  if(pref.mode!=='art'){
    root.setAttribute('data-fx-kind','none');
    /* 重置标记：切回美术版时要能重新挂上，否则会被下面的防重复挡住 */
    mountScene._done=false;
    return;
  }
  /*
    2026-11-19：bg-scenes.js 改成 defer 了（它 51KB，原来会卡住首屏解析）。
    defer 的执行顺序是「HTML 解析完之后、DOMContentLoaded 之前」，
    而 art-layer.js 是 common.js 动态注入的，可能反而先跑 —— 这时 window.ArtScenes 还不存在。

    ★ 原来这里是「300ms 一次、最多等 3 秒」，机器一忙（自测时同时开了十来个浏览器）
      三秒就超时，直接降级成极淡光斑，量出来每页都是 kind=dust，看着像背景没做。
      「等固定时长」本身就是错的 —— 该等的是「那件事发生了没有」。

    现在改成等事件：deferred 脚本一定在 DOMContentLoaded 之前执行完，
    所以只要挂到 DOMContentLoaded 上，就一定拿得到场景库；再留 1 秒兜底。
  */
  if(!window.ArtScenes){
    if(!mountScene._waiting){
      mountScene._waiting=true;
      var again=function(){mountScene._waiting=false;mountScene();};
      if(document.readyState==='loading'){
        document.addEventListener('DOMContentLoaded',again,{once:true});
      }
      window.addEventListener('load',again,{once:true});   /* 双保险 */
      setTimeout(again,1000);                              /* 万一事件已错过 */
    }
    return;
  }
  mountScene._waiting=false;
  mountScene._wait=0;
  if(mountScene._done)return;          /* 别重复挂 */
  mountScene._done=true;

  var s=window.ArtScenes.lookup(PAGE);
  root.setAttribute('data-fx-kind',s.none?'none':(s.key||'dust'));

  /* 明确「不要背景」：连 body 上那层暖色光晕也要去掉（靠 CSS 的 [data-fx-kind="none"]） */
  if(s.none)return;

  if(!pref.fx)return;
  if(s.key==='rain'){codeRain();return;}
  if(!s.fn)return;

  /* 场景函数返回的是「画一帧」的回调，包进 makeCanvas 才有动画和缩放 */
  var fn = s.fn();
  if(typeof fn==='function')makeCanvas(fn,{still:!!s.still});
}

/* 旧的兜底（场景库缺失时用） */
function dustField(){
  if(!pref.fx||pref.mode!=='art')return;
  var dots=[];
  makeCanvas(function(ctx,w,h,t){
    var dark=isDark();
    if(!dots.length){
      for(var i=0;i<70;i++)dots.push({x:Math.random()*w,y:Math.random()*h,r:rand(12,36),p:rand(0,6.28),s:rand(.2,.5)});
    }
    dots.forEach(function(d){
      var a=.035+.02*Math.sin(t*.006*d.s+d.p);
      var g=ctx.createRadialGradient(d.x,d.y,0,d.x,d.y,d.r);
      g.addColorStop(0,(dark?'rgba(170,190,255,':'rgba(196,160,96,')+a.toFixed(3)+')');
      g.addColorStop(1,'rgba(0,0,0,0)');
      ctx.fillStyle=g;
      ctx.beginPath();ctx.arc(d.x,d.y,d.r,0,6.28);ctx.fill();
    });
  });
}

mountScene();
window.addEventListener('artmodechange',function(){mountScene();});
window.addEventListener('artfxchange',function(){mountScene();});

/* 团徽红旗、向日葵这些原来靠 CSS 元素硬塞，现在都并进了场景库：
   团建 = 场景里的红旗 + 团徽，休闲区 = 游戏封面。这里不再单独注入。 */

/* ---------- 首页：五线谱 = 示例校歌 ---------- */
/* 简谱开头：5 5 6 | 5.4 3 2 | 1. 2 5 5 | 6 5 | 1.3 5 3 | 6 -
   2026-11-19 修：之前直接把简谱数字（5 5 6…）当文字写进 span，用户看到一排数字，
   完全不像五线谱。改为 SVG 画真音符：椭圆符头 + 符干 + 八分音符的符尾。

   2026-11-19 二次修：四个分组原来放的是同一段旋律（画面上 13 个音符一模一样，
   听起来也只差几个音），用户直接说「四个部分的旋律相同」。
   现在把开头四小节切成四句，每个分组只放自己那一句 —— 画出来的音符和弹出的音
   是同一组，四组互不相同。 */
var SONG=[
  {n:'5',f:392.00},{n:'5',f:392.00},{n:'6',f:440.00},
  {n:'5',f:392.00},{n:'4',f:349.23},{n:'3',f:329.63},{n:'2',f:293.66},
  {n:'1',f:261.63},{n:'2',f:293.66},{n:'5',f:392.00},{n:'5',f:392.00},
  {n:'6',f:440.00},{n:'5',f:392.00}
];
/* 四句，对应「去处」的四个分组：班务 / 交流 / 学习 / 其他 */
var PHRASES=[
  [0,1,2,3],      // 5 5 6 5
  [3,4,5,6],      // 5 4 3 2
  [6,7,8,9],      // 2 1 2 5
  [4,5,6,7]       // 4 3 2 1（收尾下行）
];
var SVGNS='http://www.w3.org/2000/svg';
/* 简谱音高 → 五线谱纵坐标。1 在下加一间，7 在第三间，一个八度均匀铺开 */
function pitchY(n){
  var TOP=20,GAP=7;                 // 五条线：20 / 27 / 34 / 41 / 48
  var v=parseInt(n,10)||1;
  return 52-(v-1)*(30/6);           // 1→52（下加一间），7→22（第三间上方）
}
function buildStaff(host,notes){
  if(!host)return null;
  notes=notes&&notes.length?notes:SONG;
  var W=Math.max(260,Math.min(700,notes.length*46+60)),H=68;
  var TOP=20,GAP=7;
  var svg=document.createElementNS(SVGNS,'svg');
  svg.setAttribute('viewBox','0 0 '+W+' '+H);
  svg.setAttribute('class','staff-svg');
  svg.setAttribute('preserveAspectRatio','xMidYMid meet');
  svg.setAttribute('aria-hidden','true');

  /* 五条横线 */
  for(var i=0;i<5;i++){
    var ln=document.createElementNS(SVGNS,'line');
    ln.setAttribute('x1',6);ln.setAttribute('x2',W-6);
    ln.setAttribute('y1',TOP+i*GAP);ln.setAttribute('y2',TOP+i*GAP);
    ln.setAttribute('class','staff-line');
    svg.appendChild(ln);
  }
  /* 谱号：用高音谱号字符，省得画贝塞尔 */
  var clef=document.createElementNS(SVGNS,'text');
  clef.setAttribute('x',10);clef.setAttribute('y',TOP+4*GAP+2);
  clef.setAttribute('class','staff-clef');clef.textContent='\uD834\uDD1E';
  svg.appendChild(clef);

  /* 每个音符：符头 + 符干 + 符尾 */
  var x0=46,x1=W-16;
  notes.forEach(function(x,i){
    var cx=x0+(x1-x0)*(notes.length>1?i/(notes.length-1):0.5);
    var cy=pitchY(x.n);
    var g=document.createElementNS(SVGNS,'g');
    g.setAttribute('class','staff-note');
    g.style.setProperty('--i',i);

    var head=document.createElementNS(SVGNS,'ellipse');
    head.setAttribute('cx',cx);head.setAttribute('cy',cy);
    head.setAttribute('rx',5.6);head.setAttribute('ry',4.1);
    head.setAttribute('transform','rotate(-20 '+cx+' '+cy+')');
    head.setAttribute('class','note-head');
    g.appendChild(head);

    /* 符干方向：中线以下的往上竖，以上往下竖（跟真谱子一致） */
    var mid=TOP+2*GAP;
    var up=cy>=mid;
    var stem=document.createElementNS(SVGNS,'line');
    stem.setAttribute('x1',cx+5.1);stem.setAttribute('x2',cx+5.1);
    stem.setAttribute('y1',cy);
    stem.setAttribute('y2',up?cy-21:cy+21);
    stem.setAttribute('class','note-stem');
    g.appendChild(stem);

    /* 符尾：八分音符一条弧，让它看起来是音符而不是火柴棍 */
    var tail=document.createElementNS(SVGNS,'path');
    var yEnd=up?cy-21:cy+21;
    var d=up
      ? 'M'+(cx+5.1)+' '+yEnd+' q7 5 5 12 q-2 -6 -5 -7'
      : 'M'+(cx+5.1)+' '+yEnd+' q7 -5 5 -12 q-2 6 -5 7';
    tail.setAttribute('d',d);
    tail.setAttribute('class','note-tail');
    g.appendChild(tail);

    /* 下加线：1 / 2 落在谱表下方时要补一条短线，不然音符像悬空的 */
    if(cy>TOP+4*GAP+3){
      var led=document.createElementNS(SVGNS,'line');
      led.setAttribute('x1',cx-9);led.setAttribute('x2',cx+9);
      led.setAttribute('y1',cy);led.setAttribute('y2',cy);
      led.setAttribute('class','staff-ledger');
      g.appendChild(led);
    }
    svg.appendChild(g);
  });

  var wrap=document.createElement('div');
  wrap.className='staff';
  wrap.appendChild(svg);
  host.appendChild(wrap);
  return wrap;
}
window.ArtSong={build:buildStaff,notes:SONG};

/*
  2026-11-19 改（站长两次指出）：
  ① 之前把五线谱当一条装饰带插进报头，白占一块版面 —— 不要。
  ② 站长要的是「放在某些大块的按键上，鼠标移过去才浮现」。
  ⇒ 现在挂到「去处」的四个大分组（班务 / 交流 / 学习 / 其他）上，
    position:absolute 浮在分组内部，不占任何布局高度；hover 才慢慢显形并弹校歌。
*/
function bindNotes(){
  if(pref.mode==='func')return;
  if(page!=='index')return;

  var groups=document.querySelectorAll('.dir-group');
  if(!groups.length)return;

  groups.forEach(function(g,gi){
    if(g.querySelector('.staff'))return;
    if(getComputedStyle(g).position==='static')g.style.position='relative';
    g.classList.add('staff-host');

    /* 每个分组只用自己那一句：画出来的音符 = 弹出的音，四组互不相同 */
    var phrase=PHRASES[gi%PHRASES.length].map(function(k){return SONG[k];});

    var staff=buildStaff(g,phrase);
    if(!staff)return;
    staff.classList.add('staff-float');
    staff.dataset.seg=String(gi);

    g.addEventListener('mouseenter',function(){
      staff.classList.add('play');
      try{
        var AC=window.AudioContext||window.webkitAudioContext;
        if(!AC)return;
        window._songAC=window._songAC||new AC();
        var ac=window._songAC;
        if(ac.state==='suspended')ac.resume();
        /* 弹的就是上面画的那一句 */
        phrase.forEach(function(x,i){
          var o=ac.createOscillator(),gn=ac.createGain(),tt=ac.currentTime+i*.22;
          o.type='sine';o.frequency.value=x.f;
          gn.gain.setValueAtTime(0,tt);
          gn.gain.linearRampToValueAtTime(.022,tt+.02);
          gn.gain.exponentialRampToValueAtTime(.0001,tt+.36);
          o.connect(gn);gn.connect(ac.destination);o.start(tt);o.stop(tt+.38);
        });
      }catch(e){}
    });
    g.addEventListener('mouseleave',function(){staff.classList.remove('play');});
  });
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',bindNotes);
else bindNotes();

/* 首页「去处」是异步渲染的，DOM 一变就补绑 */
(function(){
  if(page!=='index')return;
  if(!window.MutationObserver)return;
  var t=null;
  var mo=new MutationObserver(function(){
    if(t)return;t=setTimeout(function(){t=null;if(pref.mode!=='func')bindNotes();},300);
  });
  mo.observe(document.body,{childList:true,subtree:true});
})();

/* ---------- 全站音符悬停：入口按档位配 1/2/3/5 个音符 ---------- */
/*
  2026-11-19 修（两个真 bug）：
  ① 选择器写的是 `.dir-groups a`，但首页入口实际是 `a.dir-link` —— 属性不匹配，
     实测 noteBoxes = 0，一个音符都没绑上，用户自然觉得「悬停动画没生效」。
  ② 首页入口是 await 之后异步渲染的，DOMContentLoaded 那一刻页面还是空的。
     只绑一次必然抓不到，改成 MutationObserver 盯着，元素一出现就绑。
  ③ 原来数量用的是 Math.random()，跟「档位越高音符越复杂」的设计无关，改成按分组序号取值。
*/
var NOTE_GLYPHS=['\u2669','\u266A','\u266B','\u266C'];   // ♩ ♪ ♫ ♬
var TIER_NOTES=[1,2,3,5];                                 // 四档：1 / 2 / 3 / 5 个音符
var TIER_FREQ=[261.63,329.63,392.00,523.25];              // C4 / E4 / G4 / C5，档位越高越亮

function noteCountFor(el,idx){
  var host=el.closest('[data-note-tier]');
  if(host)return TIER_NOTES[+host.dataset.noteTier%TIER_NOTES.length];
  return TIER_NOTES[idx%TIER_NOTES.length];
}

function attachNotes(el,idx,count){
  if(el.querySelector('.__artnotes'))return;
  if(getComputedStyle(el).position==='static')el.style.position='relative';
  var box=document.createElement('span');
  box.className='__artnotes';
  for(var i=0;i<count;i++){
    var s=document.createElement('span');
    s.textContent=NOTE_GLYPHS[i%NOTE_GLYPHS.length];
    s.style.setProperty('--i',i);
    box.appendChild(s);
  }
  el.appendChild(box);

  el.addEventListener('mouseenter',function(){
    box.classList.add('on');
    /* 档位越高音调越高，跟 kimi 会员页那套一个思路 */
    try{
      var AC=window.AudioContext||window.webkitAudioContext;
      if(!AC)return;
      window._toneAC=window._toneAC||new AC();
      var ac=window._toneAC;
      if(ac.state==='suspended')ac.resume();
      var o=ac.createOscillator(),g=ac.createGain(),tt=ac.currentTime;
      o.type='sine';o.frequency.value=TIER_FREQ[idx%TIER_FREQ.length];
      g.gain.setValueAtTime(0,tt);
      g.gain.linearRampToValueAtTime(.02,tt+.02);
      g.gain.exponentialRampToValueAtTime(.0001,tt+.28);
      o.connect(g);g.connect(ac.destination);o.start(tt);o.stop(tt+.3);
    }catch(e){}
  });
  el.addEventListener('mouseleave',function(){box.classList.remove('on');});
}

function bindPlaceNotes(){
  if(pref.mode==='func')return;
  var sel='.dir-link,.place,.quick-entry,.entry-card,.dir-group a';
  var all=[];
  document.querySelectorAll(sel).forEach(function(el){ if(all.indexOf(el)<0)all.push(el); });
  all.forEach(function(el){
    /* 同一组里的顺序决定档位：第一组 1 个、第二组 2 个、第三组 3 个、第四组 5 个 */
    var group=el.closest('.dir-group');
    var idx=0;
    if(group){
      var groups=[].slice.call(document.querySelectorAll('.dir-group'));
      idx=Math.max(0,groups.indexOf(group));
    }else{
      idx=all.indexOf(el);
    }
    attachNotes(el,idx,noteCountFor(el,idx));
  });
}

/* 异步渲染也能抓到：DOM 一变就补绑一次（节流 200ms） */
var _bindTimer=null;
function scheduleBind(){
  if(pref.mode==='func')return;
  if(_bindTimer)return;
  _bindTimer=setTimeout(function(){_bindTimer=null;bindPlaceNotes();},200);
}
function watchNotes(){
  bindPlaceNotes();
  if(!window.MutationObserver)return;
  var mo=new MutationObserver(scheduleBind);
  mo.observe(document.body,{childList:true,subtree:true});
  window.addEventListener('artmodechange',function(e){
    if(e.detail.mode==='func'){
      document.querySelectorAll('.__artnotes').forEach(function(n){n.remove();});
    }else scheduleBind();
  });
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',watchNotes);
else watchNotes();

})();

/* =====================================================================
   全局设置抽屉：主题明暗 + 美术版/功能版
   由 art-layer.js 注入，不依赖任何单页改动
   ===================================================================== */
(function(){
'use strict';
if(window.__artSettingsReady)return;
window.__artSettingsReady=true;

var root=document.documentElement,ART=window.ArtLayer,THEME=window.Theme;

/* ---------- 抽屉 ---------- */
var box=document.createElement('aside');
box.id='artSettings';
box.setAttribute('aria-label','界面设置');
box.innerHTML=
'<div class="as-head"><h3>界面设置</h3><button class="as-x" data-close aria-label="关闭">×</button></div>'+
'<p class="as-hint">按你喜欢的样子调，设置会记住。</p>'+
'<div class="as-label">明暗主题</div>'+
'<div class="as-seg" data-seg="theme">'+
'  <button data-v="dark">深色 · 沉浸</button>'+
'  <button data-v="light">浅色 · 通透</button>'+
'</div>'+
'<p class="as-note">两套各自重排配色、边框、阴影和照片明暗，不是只换背景。</p>'+
'<div class="as-label">界面版本</div>'+
'<div class="as-seg" data-seg="mode">'+
'  <button data-v="art">美术版</button>'+
'  <button data-v="func">功能版</button>'+
'</div>'+
'<p class="as-note">功能版收起装饰，通知和各项功能优先，信息更紧凑。</p>'+
'<div class="as-label">动效</div>'+
'<div class="as-seg" data-seg="fx">'+
'  <button data-v="on">开启动效</button>'+
'  <button data-v="off">关闭动效</button>'+
'</div>'+
'<p class="as-note">动效全部由代码生成，不占图片和视频空间。</p>';
document.body.appendChild(box);

/* ---------- 浮动按钮 ---------- */
var fab=document.createElement('button');
fab.className='art-fab';
fab.title='界面设置（明暗 / 美术版 / 功能版）';
fab.setAttribute('aria-label','界面设置');
fab.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21h-4v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3v-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V3h4v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1H21v4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
document.body.appendChild(fab);

/*
  2026-11-19 加：站长反馈「设置里找不到切换美术版/功能版的地方」。
  根因是入口只有右下角一个半透明齿轮，没有任何文字，谁也不会想到去点它。
  这里在顶栏加一个带文字的「界面」按钮，点开同一个抽屉；右下角仍保留。
*/
var fabReady=false;
function addHeaderEntry(){
  if(fabReady)return;
  var right=document.querySelector('.nav-right');
  if(!right)return;
  if(right.querySelector('#artEntryBtn')){fabReady=true;return;}
  var btn=document.createElement('button');
  btn.className='icon-btn text';
  btn.id='artEntryBtn';
  btn.title='界面设置：明暗主题 / 美术版 / 功能版';
  btn.textContent='界面';
  btn.addEventListener('click',function(){box.classList.add('open');sync();});
  /* 放在「导航」按钮后面，跟顶栏其他文字按钮排一起 */
  var navBtn=right.querySelector('#navCustomBtn');
  if(navBtn&&navBtn.nextSibling)right.insertBefore(btn,navBtn.nextSibling);
  else right.insertBefore(btn,right.firstChild);
  fabReady=true;
}
addHeaderEntry();
/* 顶栏是异步渲染的（要先拿到用户信息），晚一点再补一次 */
setTimeout(addHeaderEntry,300);
setTimeout(addHeaderEntry,1200);
window.addEventListener('load',addHeaderEntry);

function open(){box.classList.add('open');}
function close(){box.classList.remove('open');}
fab.addEventListener('click',open);
box.querySelector('[data-close]').addEventListener('click',close);
document.addEventListener('keydown',function(e){if(e.key==='Escape')close();});

/* ---------- 同步按钮状态 ---------- */
function sync(){
  var theme=root.getAttribute('data-theme');
  var mode=ART?ART.get().mode:'art';
  var fx=ART?ART.get().fx:true;
  box.querySelectorAll('[data-seg="theme"] button').forEach(function(b){b.classList.toggle('on',b.dataset.v===theme);});
  box.querySelectorAll('[data-seg="mode"] button').forEach(function(b){b.classList.toggle('on',b.dataset.v===mode);});
  box.querySelectorAll('[data-seg="fx"] button').forEach(function(b){b.classList.toggle('on',b.dataset.v===(fx?'on':'off'));});
}

/* ---------- 事件 ---------- */
box.querySelectorAll('[data-seg] button').forEach(function(b){
  b.addEventListener('click',function(){
    var kind=b.closest('[data-seg]').dataset.seg,v=b.dataset.v;
    if(kind==='theme'){
      if(THEME&&THEME.set)THEME.set({theme:v});
      else root.setAttribute('data-theme',v);
    }else if(kind==='mode'&&ART){ART.setMode(v);}
    else if(kind==='fx'&&ART){ART.setFx(v==='on');}
    sync();
  });
});

/* 主题在别处被改（比如页面自己的切换按钮）也同步 */
window.addEventListener('artmodechange',sync);
window.addEventListener('artfxchange',sync);
var mo=new MutationObserver(sync);
mo.observe(root,{attributes:true,attributeFilter:['data-theme','data-ui-mode']});
sync();
})();
