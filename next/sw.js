// 2026-12-09 の入れ替えまで next/ で使っていた「電波なしで開く仕組み」を片づける（今の場所の sw.js は1つ上のフォルダ）
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.delete('dcc-next').then(() => self.registration.unregister())));
