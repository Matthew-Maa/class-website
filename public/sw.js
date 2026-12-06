/**
 * 班级网站 · 离线兜底
 * ============================================================================
 * 策略：network-first。只要连得上就永远用服务器最新版本，顺手在本机留一份；
 * 只有连不上（网站没开 / 断网）时，才把本机存过的页面、样式、图片拿出来。
 * 这样改了代码不会有人一直看到旧版，断网时又不至于整页打不开。
 *
 * /api/ 的数据不走这里，由 common.js 的 CacheBox 按账号分开管。
 */
const CACHE = 'wb-class-v1';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k.startsWith('wb-class-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;

  e.respondWith(
    fetch(req).then(res => {
      if (res && res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(async () => {
      const hit = await caches.match(req);
      if (hit) return hit;
      if (req.mode === 'navigate') {
        return new Response(
          '<!doctype html><meta charset="utf-8"><title>暂时连不上</title>' +
          '<div style="font:16px/1.8 system-ui;padding:40px;max-width:520px;margin:auto">' +
          '<h2>暂时连不上班级网站</h2><p>这台电脑还没存过这个页面。等网站开了再打开一次，之后断网也能看。</p>' +
          '<p><a href="javascript:location.reload()">重新试一次</a></p></div>',
          { headers: { 'Content-Type': 'text/html; charset=utf-8' } }
        );
      }
      return new Response('', { status: 503, statusText: 'offline' });
    })
  );
});
