// BillBarabar service worker — network-first with cache fallback.
// Bump CACHE whenever the shell changes so old copies are purged.
const CACHE = 'billbarabar-v1';
const CORE = ['/', '/app.html', '/favicon.svg', '/pay.html', '/styles.css', '/patch.css', '/theme.js'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== location.origin) return;      // CDN (fonts, OCR, QR) — leave to the network
  if (url.pathname.startsWith('/ocr/')) return;    // local OCR assets (dev only)

  // network first: always try the fresh version, fall back to cache offline
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('/')))
  );
});
