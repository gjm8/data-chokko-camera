// Android アプリのカメラ（仕様書_製品.md 6-5・10 節）。@capgo/camera-preview で、スマホ本来のカメラの映像をページの後ろに出す
// できること: 押した所にピント・ライト・最大の大きさ（Xperia で 3024×4032）。写真はアプリ専用の一時フォルダに撮り、読んだらすぐ消す（写真フォルダに残らない）
// 2026-12-09 に確認用アプリ（試験\android_check\）で、Xperia で全部確かめた
import { plugin, fileUrl } from '../platform.js';

// 映像の縦のずれ。部品が「アプリの表示欄の上端（ステータスバーのぶん）」を二重に足すため、開いたあとに測って直し、ここに覚えておく
const DY_KEY = 'dcc2.camDy';

export function createNativeCamera() {
  let C = null, on = false, torch = false;
  // 映像を出す枠: #finder の中で、写真と同じ縦横の比（3:4）の一番大きい四角（はみ出さない）。比が違うと、撮った写真まで切り取られるため
  function box(finder) {
    const r = finder.getBoundingClientRect();
    let w = r.width, h = Math.round(w * 4 / 3);
    if (h > r.height) { h = r.height; w = Math.round(h * 3 / 4); }
    return { x: Math.round(r.left + (r.width - w) / 2), y: Math.round(r.top + (r.height - h) / 2), width: Math.round(w), height: Math.round(h) };
  }
  // 映像のまわりの余った所を黒く塗る（透かしたままだと、アプリの後ろの白が見えるため）。映像の所だけ穴をあけた板を重ねる
  function hole(finder, b) {
    let h = document.getElementById('camHole');
    if (!h) { h = document.createElement('div'); h.id = 'camHole'; finder.prepend(h); }
    const r = finder.getBoundingClientRect();
    Object.assign(h.style, { left: b.x - r.left + 'px', top: b.y - r.top + 'px', width: b.width + 'px', height: b.height + 'px' });
  }
  const opts = (b, dy) => ({ position: 'rear', toBack: true, storeToFile: true, disableAudio: true, disableFocusIndicator: true, x: b.x, y: b.y - dy, width: b.width, height: b.height });

  return {
    kind: 'native',
    get ready() { return on; },
    get torchOn() { return torch; },
    // カメラを開く。失敗したら { error: 'denied'|理由 } を返す
    async start(videoEl) {
      const finder = videoEl.parentElement;
      try {
        C = C || await plugin('CameraPreview');
        const p = await C.checkPermissions({ disableAudio: true });
        if (p.camera !== 'granted') {
          const q = await C.requestPermissions({ disableAudio: true, showSettingsAlert: false });
          if (q.camera !== 'granted') return { error: 'denied' };
        }
        if (on) { await C.stop().catch(() => {}); on = false; }
        document.documentElement.classList.add('nativeCam');   // ページの映像の所を透かして、後ろのカメラの映像を見せる
        const b = box(finder);
        hole(finder, b);
        let dy = Number(localStorage.getItem(DY_KEY)) || 0;
        await C.start(opts(b, dy));
        const s = await C.getPreviewSize();
        const err = Math.round(s.y - b.y);
        if (Math.abs(err) > 2) {   // ずれていたら、そのぶん直して開き直す（はじめの1回だけ）
          dy += err; localStorage.setItem(DY_KEY, String(dy));
          await C.stop(); await C.start(opts(b, dy));
        }
        on = true; torch = false;
        return {};
      } catch (e) {
        on = false; document.documentElement.classList.remove('nativeCam');
        const m = (e && e.message) || String(e);
        return { error: /permission/i.test(m) ? 'denied' : m };
      }
    },
    stop() {
      if (C && on) C.stop().catch(() => {});
      on = false; torch = false;
      document.documentElement.classList.remove('nativeCam');
    },
    setEnabled() {},   // 確認画面は映像を覆うので、止めなくてよい
    caps() { return { refocus: true, focusPoint: true, torch: true, zoom: false }; },
    refocus(point) { if (on) C.setFocus({ x: point.x, y: point.y }).catch(() => {}); },
    async setTorch(v) {
      if (!on) return false;
      await C.setFlashMode({ flashMode: v ? 'torch' : 'off' });
      torch = !!v;
      return true;
    },
    // 今映っている絵を1コマ取る、はしない（この部品の1コマは最大の大きさの写真で、0.8秒かかるため。2026-12-09 Xperia で測った）
    // 代わりに確認画面の写真の所を透かして、写真ができるまで後ろの映像を見せる（index.html の html.nativeCam #review）
    grabFrame() { return false; },
    // 最大の大きさの写真（JPEG）。画質は部品の既定（85）のまま（ほかの値にすると、部品の中で作り直しが入って遅くなる）
    // 向きは画面に合わせる（既定はスマホの傾きで決まり、机の上の紙を真上から撮ると横向きになることがあるため。Web のカメラと同じ）
    async takePhoto() {
      if (!on) throw new Error('カメラが開いていません');
      const r = await C.capture({ orientation: 'preview' });
      try {
        const b = await (await fetch(fileUrl(r.value))).blob();
        return b.type === 'image/jpeg' ? b : new Blob([b], { type: 'image/jpeg' });
      } finally { C.deleteFile({ path: r.value }).catch(() => {}); }
    },
  };
}
