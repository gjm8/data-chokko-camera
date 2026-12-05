// 電波が無くてもページを開けるようにする仕組み（サービスワーカー。仕様書_製品.md 7-5）
// 部品は「まずネットから取る（ブラウザの控えも使わず確かめる）。取れないときだけ端末の写しを使う」
// こうすると、新しいバージョンを上げたあとは、開き直すと必ず新しいものに切り替わる
const CACHE = 'dcc-next';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/main.js', 'js/config.js', 'js/settings.js', 'js/db.js', 'js/outbox.js', 'js/photo.js', 'js/pick.js',
  'js/templates.js', 'js/hooks.js', 'js/session.js',
  'js/camera/index.js', 'js/camera/web.js',
  'js/connectors/index.js', 'js/connectors/errors.js', 'js/connectors/gdrive.js',
  'js/ui/common.js', 'js/ui/capture.js', 'js/ui/review.js', 'js/ui/dests.js', 'js/ui/settings.js', 'js/ui/setup.js', 'js/ui/nav.js',
];
const SCOPE = new URL('./', self.location).pathname;
const keyOf = (url) => new URL(url).origin + new URL(url).pathname;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE)
    .then((c) => Promise.all(FILES.map((f) => fetch(new URL(f, self.location), { cache: 'no-cache' })
      .then((r) => (r.ok ? c.put(keyOf(new URL(f, self.location)), r) : null)).catch(() => null))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE)) return;
  e.respondWith((async () => {
    try {
      const r = await fetch(url.href, { cache: 'no-cache', credentials: 'same-origin' });
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(keyOf(url.href), copy)); }
      return r;
    } catch {
      const c = await caches.open(CACHE);
      return (await c.match(keyOf(url.href)))
        || (req.mode === 'navigate' ? await c.match(keyOf(new URL('./', self.location).href)) : null)
        || Response.error();
    }
  })());
});
