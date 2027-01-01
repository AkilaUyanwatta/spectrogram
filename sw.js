// Offline cache for the app. Bump VERSION whenever any file changes.
//
// Each version is cached as one complete set, fetched fresh from the server
// (bypassing the browser's HTTP cache), and pages are only ever served from that
// one set. So a page can never mix new HTML with an old script or stylesheet:
// updates arrive all at once, as a new version of this file.
const VERSION = 'v13';
const CACHE = `spectrogram-${VERSION}`;
const FILES = [
  './', 'index.html', 'spectro.html', 'mic.html', 'train.html', 'theory.html', 'circle.html', 'today.html',
  'style.css', 'mic.css', 'train.css', 'theory.css', 'circle.css', 'spectro.css', 'today.css', 'ui.css',
  'app.js', 'mic.js', 'train.js', 'theory.js', 'circle.js', 'today.js', 'practice.js', 'pwa.js', 'piano.js',
  'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('spectrogram-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      // Not part of the app (e.g. README images): straight from the network.
      return await fetch(req);
    } catch (err) {
      if (req.mode === 'navigate') return (await cache.match('index.html')) || Response.error();
      throw err;
    }
  })());
});
