/* 散歩マップ Service Worker: アプリ本体と地図タイルをキャッシュしてオフラインで使えるようにする */
const SHELL = 'sanpo-shell-v11';
const AUTO = 'sanpo-tiles-auto';
const FILES = ['./', 'index.html', 'app.js', 'log.js', 'power.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
  'lib/leaflet.js', 'lib/leaflet.css', 'lib/maplibre-gl.js', 'lib/maplibre-gl.css', 'lib/leaflet-maplibre-gl.js', 'lib/images/marker-icon.png', 'lib/images/marker-icon-2x.png', 'lib/images/marker-shadow.png', 'lib/images/layers.png', 'lib/images/layers-2x.png'];
const TILE_HOSTS = ['cyberjapandata.gsi.go.jp', 'tile.openstreetmap.org', 'tiles.openfreemap.org'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sanpo-shell-') && k !== SHELL).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

let puts = 0;
async function trim() {
  const c = await caches.open(AUTO), keys = await c.keys();
  if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 2500)) await c.delete(k);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // 地図のスタイル・タイル情報(JSON)は更新されるのでネット優先、オフライン時はキャッシュ
  if (TILE_HOSTS.includes(url.hostname) && !/\.(pbf|png|jpe?g|webp|mvt)$/.test(url.pathname)) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) { const c = await caches.open(AUTO); c.put(req.url, res.clone()); }
        return res;
      } catch (err) { return (await caches.match(req.url)) || new Response('', { status: 504 }); }
    })());
    return;
  }
  if (TILE_HOSTS.includes(url.hostname)) {
    // 地図タイル: キャッシュ優先、なければ取得して自動キャッシュへ
    e.respondWith((async () => {
      const hit = await caches.match(req.url);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.ok || res.type === 'opaque') {
          const c = await caches.open(AUTO); c.put(req.url, res.clone());
          if (++puts % 100 === 0) trim();
        }
        return res;
      } catch (err) { return new Response('', { status: 504 }); }
    })());
    return;
  }
  if (url.origin === location.origin) {
    // アプリ本体: ネット優先（ブラウザのHTTPキャッシュも再確認して必ず最新を取る）、オフライン時はキャッシュ
    e.respondWith((async () => {
      try {
        const res = await fetch(req, { cache: 'no-cache' });
        if (res.ok) { const c = await caches.open(SHELL); c.put(req, res.clone()); }
        return res;
      } catch (err) {
        return (await caches.match(req, { ignoreSearch: true })) || (await caches.match('index.html'));
      }
    })());
  }
});
