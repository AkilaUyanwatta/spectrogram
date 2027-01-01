// Offline cache for the app. Bump VERSION when files change so old caches are cleared.
const VERSION = 'v9';
const CACHE = `spectrogram-${VERSION}`;
const FILES = [
  './', 'index.html', 'spectro.html', 'mic.html', 'train.html', 'theory.html', 'circle.html',
  'style.css', 'mic.css', 'train.css', 'theory.css', 'circle.css', 'ui.css',
  'app.js', 'mic.js', 'train.js', 'theory.js', 'circle.js', 'pwa.js', 'piano.js',
  'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png',
  'icons/apple-touch-icon.png', 'icons/favicon-32.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('spectrogram-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Serve from cache straight away, and refresh the cached copy in the background,
// so edits show up on the next visit and everything works offline.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      const network = fetch(req)
        .then((res) => {
          if (res.ok) cache.put(req, res.clone());
          return res;
        })
        .catch(() => null);
      if (cached) {
        e.waitUntil(network);
        return cached;
      }
      const res = await network;
      return res || (req.mode === 'navigate' ? cache.match('index.html') : Response.error());
    })
  );
});
