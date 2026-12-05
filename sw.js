// オフライン用。登録時の ?v= がアプリのバージョン(js/version.js)。
// バージョンが変わるとキャッシュ名が変わり、古いキャッシュは消える。
const VERSION = new URL(self.location).searchParams.get('v') || 'dev';
const CACHE = `arrowcube-${VERSION}`;
const ASSETS = [
  './', './index.html', './manifest.webmanifest', './css/style.css',
  './js/main.js', './js/game.js', './js/audio.js', './js/version.js',
  './vendor/three.module.js', './vendor/three.core.js', './vendor/TrackballControls.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('arrowcube-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)),
  );
});
