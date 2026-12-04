/* さんぽログ Service Worker: アプリ本体だけをキャッシュ（Googleマップ等の外部通信には関与しない） */
const SHELL = 'walklog-shell-v1';
const FILES = ['./', 'index.html', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== SHELL).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith((async () => {
    try { const res = await fetch(req, { cache: 'no-cache' }); if (res.ok) (await caches.open(SHELL)).put(req, res.clone()); return res; }
    catch { return (await caches.match(req, { ignoreSearch: true })) || caches.match('index.html'); }
  })());
});
