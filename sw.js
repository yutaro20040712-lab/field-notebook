// オフライン対応: アプリ本体をキャッシュし、電波がなくても起動できるようにする
const CACHE = 'fieldnb-v1';
const ASSETS = ['./', 'index.html', 'style.css', 'app.js', 'manifest.json', 'icon.svg',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  // 地図タイル: ネット優先、見たタイルはキャッシュ（オフラインでも一度見た範囲は表示）
  if (url.hostname === 'cyberjapandata.gsi.go.jp') {
    e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open('tiles').then((c) => c.put(e.request, cp)); return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  // アプリ本体: ネット優先（更新を反映）、失敗したらキャッシュ
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok && (url.origin === location.origin || ASSETS.includes(e.request.url))) { const cp = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, cp)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
