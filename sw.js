// 電波が無くてもページを開けるようにする仕組み（サービスワーカー。仕様書_製品.md 7-5）
// 部品は「まずネットから取る（ブラウザの控えも使わず確かめる）。取れないときだけ端末の写しを使う」
// こうすると、新しいバージョンを上げたあとは、開き直すと必ず新しいものに切り替わる
// つながっているふりで答えが来ないときは、NET_MS 待って端末の写しで開く。一度間に合わなかったら、残りの部品は待たずに写しを使う
// （部品ごとに待つと何十秒もかかるため）。次に開いたときは、またネットから取るところから始める
const CACHE = 'dcc-app';
const FILES = [
  './', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/main.js', 'js/config.js', 'js/settings.js', 'js/db.js', 'js/outbox.js', 'js/photo.js', 'js/pick.js',
  'js/templates.js', 'js/hooks.js', 'js/session.js',
  'js/platform.js', 'js/camera/index.js', 'js/camera/web.js', 'js/camera/native.js',
  'js/connectors/index.js', 'js/connectors/errors.js', 'js/connectors/gdrive.js',
  'js/ui/common.js', 'js/ui/capture.js', 'js/ui/review.js', 'js/ui/dests.js', 'js/ui/settings.js', 'js/ui/setup.js', 'js/ui/nav.js', 'js/ui/waiting.js',
];
const NET_MS = 5000, INSTALL_MS = 30000, SLOW_MS = 30000;
let slowUntil = 0;
const SCOPE = new URL('./', self.location).pathname;
const OTHERS = ['pilot/', 'next/', 'tests/'].map((d) => SCOPE + d);   // 前のバージョンと古い入口には関わらない
const keyOf = (url) => new URL(url).origin + new URL(url).pathname;

// ネットから取って、端末に写しておく（stored: 写し終わり）。ms を付けると、最後まで受け取るのにそれ以上かかったら時間切れ
async function fromNet(href, ms) {
  const ac = new AbortController();
  const t = ms ? setTimeout(() => ac.abort(), ms) : 0;
  try {
    const r = await fetch(href, { cache: 'no-cache', credentials: 'same-origin', signal: ac.signal });
    const body = await r.arrayBuffer();
    const make = () => new Response(body.slice(0), { status: r.status, statusText: r.statusText, headers: r.headers });
    const stored = r.ok ? caches.open(CACHE).then((c) => c.put(keyOf(href), make())).catch(() => {}) : null;
    return { res: make(), stored };
  } catch (e) { throw Object.assign(new Error('net'), { timedOut: ac.signal.aborted }); }
  finally { clearTimeout(t); }
}
async function saved(href, navigate) {
  const c = await caches.open(CACHE);
  return (await c.match(keyOf(href))) || (navigate ? await c.match(keyOf(new URL('./', self.location).href)) : null) || null;
}

self.addEventListener('install', (e) => {
  e.waitUntil(Promise.all(FILES.map((f) => fromNet(new URL(f, self.location).href, INSTALL_MS).then((r) => r.stored).catch(() => null))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || !url.pathname.startsWith(SCOPE) || OTHERS.some((d) => url.pathname.startsWith(d))) return;
  e.respondWith((async () => {
    const navigate = req.mode === 'navigate';
    const hit = await saved(url.href, navigate).catch(() => null);
    if (hit && !navigate && Date.now() < slowUntil) return hit;
    try {
      const { res, stored } = await fromNet(url.href, hit ? NET_MS : 0);   // 写しが無いものは、来るまで待つ
      if (stored) e.waitUntil(stored);
      if (navigate) slowUntil = 0;
      return res;
    } catch (err) {
      if (err.timedOut) slowUntil = Date.now() + SLOW_MS;
      return hit || Response.error();
    }
  })());
});
