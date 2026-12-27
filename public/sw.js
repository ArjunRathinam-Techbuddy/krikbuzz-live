// Offline support: network first, falling back to the last saved copy.
const CACHE = 'kb-v4';
const SHELL = ['/', '/app.js', '/styles.css', '/icon.svg', '/manifest.webmanifest'];
const SCORECARD = '/api/matches/demo/scorecard';

self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL).then(() => c.add(SCORECARD).catch(() => {}))).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(
  caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Private responses are never cached.
  if (e.request.headers.has('authorization')) return;
  // Ball requests are saved without ?since= so the latest scorecard is found offline.
  const key = url.pathname.endsWith('/balls') ? url.pathname : e.request;
  e.respondWith(fetch(e.request).then((res) => {
    // An empty "nothing new" ball list must not replace the saved one.
    if (res.ok && !(url.pathname.endsWith('/balls') && url.searchParams.get('since') !== null && res.headers.get('content-length') === '12')) {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(key, copy));
    }
    return res;
  }).catch(async () => (await caches.match(key)) || Response.error()));
});
