// Keeps the app shell and the text-reader files cached so it opens fast.
const V = 'cardscan-v4';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'lookup.js', 'manifest.json', 'icon-180.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.hostname === 'api.tcgdex.net') return; // prices always live
  const isShell = u.origin === location.origin;
  const isLib = /cdn\.jsdelivr\.net|tessdata|assets\.tcgdex\.net|fonts\.(googleapis|gstatic)\.com/.test(u.hostname + u.pathname);
  if (!isShell && !isLib) return;
  e.respondWith(caches.open(V).then(async c => {
    const hit = await c.match(e.request);
    const net = fetch(e.request).then(r => { if (r.ok || r.type === 'opaque') c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return isShell ? (await net) || hit : hit || net;
  }));
});
