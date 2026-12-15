// オフライン用。
// 方式:ネットにつながるときは毎回最新を取りに行き(取れたら保存し直す)、
//       つながらないときだけ保存しておいた分を使う。→ 版を上げれば次に開いたとき必ず新しくなる。
// SW_BUILD は js/version.js の APP_VERSION と同じ番号にそろえる(このファイルの中身が変わることで、
// 古い仕組みが入った端末でも新しい仕組みに入れ替わる)。
const SW_BUILD = '1.10.0';
const CACHE = `arrowcube-${SW_BUILD}`;
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './css/style.css',
  './js/main.js', './js/game.js', './js/shapes.js', './js/audio.js', './js/version.js', './levels/boards.json',
  './vendor/three.module.js', './vendor/three.core.js', './vendor/TrackballControls.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('arrowcube-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      throw err;
    }
  })());
});
