// Y-SprintCom service worker: installable app, background notifications, offline app shell and an offline map-tile cache.
const VERSION = 'v1.8.95', SHELL = 'shell-' + VERSION, TILES = 'tiles-v3', TILE_MAX = 9000;
const SHELL_URLS = ['/', '/tuning.html?v=1.8.16', '/logo.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest', '/sponsor-petron.png', '/sponsor-yamaha.webp', '/sponsor-freedconn.webp', '/race-track.jpg?v=2', '/ride-tools.js?v=1.1.0', '/map3d.js?v=1.4.3', '/mic-worklet.js?v=2.0', '/ns-worklet.js?v=1.0', '/bg-timer.js?v=1.0', '/lan.js?v=1.6.1', '/vendor/maplibre-gl.js', '/vendor/maplibre-gl.css', '/vendor/leaflet.min.js', '/vendor/leaflet.min.css', '/vendor/qrcode.min.js', '/vendor/jsQR.min.js', '/enhance.css?v=1.1.13', '/perf.css?v=1.0.2', '/enhance.js?v=1.1.14'];
const STATIC_EXT = /\.(?:js|css|svg|png|jpg|jpeg|webp|webmanifest)$/;
const isTile = u => /\/tile\/\d+\/\d+\/\d+/.test(u.pathname) || /\/\d+\/\d+\/\d+\.(?:png|pbf|mvt|webp|jpg)$/.test(u.pathname) || (u.hostname === 'tiles.openfreemap.org' && /\/(?:planet|fonts|sprites?)\//.test(u.pathname) || /\/fonts\/.+\.pbf$/.test(u.pathname));
self.addEventListener('install', e => {
  // best effort: one missing file must never block the install
  e.waitUntil(caches.open(SHELL).then(c => Promise.all(SHELL_URLS.map(u => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if ((k.startsWith('shell-') && k !== SHELL) || (k.startsWith('tiles-') && k !== TILES)) await caches.delete(k);   // old versions go away (also purges cached CARTO "API KEY REQUIRED" tiles)
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  const r = e.request; if (r.method !== 'GET') return;
  let u; try { u = new URL(r.url); } catch { return; }
  if (u.origin === location.origin) {
    // live endpoints (SSE, polling, API) are never touched by the worker
    const page = r.mode === 'navigate' && (u.pathname === '/' || u.pathname === '/tuning.html'), asset = u.pathname !== '/sw.js' && STATIC_EXT.test(u.pathname);
    if (!page && !asset) return;
    e.respondWith((async () => {
      const c = await caches.open(SHELL), key = page ? (u.pathname === '/tuning.html' ? r.url : '/') : r.url;
      if (page) {                                                  // app page: network first (always fresh), cached copy when the signal is weak/offline
        try { const res = await fetch(r); if (res && res.ok) c.put(key, res.clone()).catch(() => {}); return res; }
        catch { return (await c.match(key)) || Response.error(); }
      }
      const hit = await c.match(key);                              // assets: cached copy now, refreshed in the background
      const net = fetch(r).then(res => { if (res && (res.ok || (res.type === 'opaque' && u.pathname.startsWith('/vendor/')))) c.put(key, res.clone()).catch(() => {}); return res; }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
    return;
  }
  if (/^(cdnjs\.cloudflare\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)$/.test(u.hostname)) {   // libraries & fonts: keep a copy for no-internet rides
    e.respondWith((async () => {
      const c = await caches.open(SHELL), hit = await c.match(r.url);
      const net = fetch(r).then(res => { if (res && (res.ok || res.type === 'opaque')) c.put(r.url, res.clone()).catch(() => {}); return res; }).catch(() => null);
      return hit || (await net) || Response.error();
    })());
    return;
  }
  if (!isTile(u)) return;
  e.respondWith((async () => {
    const c = await caches.open(TILES), hit = await c.match(r.url);
    if (hit) return hit;
    try {
      const res = await fetch(r);
      if (res && (res.ok || res.type === 'opaque')) { c.put(r.url, res.clone()).then(async () => { const k = await c.keys(); if (k.length > TILE_MAX) for (const x of k.slice(0, k.length - TILE_MAX)) c.delete(x); }).catch(() => {}); }
      return res;
    } catch (err) { return hit || Response.error(); }
  })());
});
self.addEventListener('message', e => { if (e.data === 'clearTiles') e.waitUntil(caches.delete(TILES)); });
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(l => {
    for (const c of l) { if ('focus' in c) return c.focus(); }
    return self.clients.openWindow('/');
  }));
});

self.addEventListener('message', e => { if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting(); });
