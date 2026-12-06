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
fab.title='界面设置';
fab.setAttribute('aria-label','界面设置');
fab.innerHTML='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6V21h-4v-.1a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.6-1H3v-4h.1a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1a1.7 1.7 0 0 0 1.9.3A1.7 1.7 0 0 0 10 3V3h4v.1a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1H21v4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
document.body.appendChild(fab);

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
