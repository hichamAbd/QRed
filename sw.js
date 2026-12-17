// Offline copy of QRed. Bump CACHE with every change (same number as APP_VERSION in js/app.js and version.json).
const CACHE = 'qred-v5';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/platform.js', 'js/app.js', 'js/parse.js', 'js/scan.js', 'js/decode-worker.js', 'js/extra-readers.js', 'js/qr-rescue.js', 'js/vendor/zxing.js', 'js/vendor/zxing-cpp.wasm',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (e) => {
  // 'reload' skips the browser's own short-term cache, so an update never mixes old and new files
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (e) => {
  // Only touch QRed's own caches: other apps share this web address.
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('qred-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('message', (e) => { if (e.data === 'skipWaiting') self.skipWaiting(); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.endsWith('/version.json')) return; // always asked fresh, never cached
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./') : null)).then((hit) => hit || fetch(req))
  );
});
