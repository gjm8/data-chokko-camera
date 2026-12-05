// Web のカメラ（仕様書_製品.md 6-5）。パイロット版 v0.4.x の中身をそのまま移した
// 映像は 1920×1440・写真は takePhoto で最大・押した瞬間の絵をすぐ出す・ピントは「止めてから合わせ続けるに戻す」
import { encodeJpeg, jpegInfo } from '../photo.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

export function createWebCamera() {
  let stream = null, track = null, imageCapture = null, photoSettings = null, video = null, refocusing = false;

  function setFocus(mode, point) {
    if (!track || !track.getCapabilities) return Promise.resolve(false);
    const caps = track.getCapabilities();
    if (!caps.focusMode || !caps.focusMode.includes(mode)) return Promise.resolve(false);
    const c = { focusMode: mode };
    if (point && caps.pointsOfInterest) c.pointsOfInterest = [point];
    return track.applyConstraints({ advanced: [c] }).then(() => true).catch(() => false);
  }

  return {
    kind: 'web',
    get ready() { return !!track; },
    // カメラを開く。失敗したら { error: 'denied'|'unsupported'|名前 } を返す
    async start(videoEl) {
      this.stop();
      video = videoEl;
      if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) return { error: 'unsupported' };
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        });
      } catch (e) {
        const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
        return { error: denied ? 'denied' : (e && e.name) || 'error' };
      }
      video.srcObject = stream;
      try { await video.play(); } catch {}
      track = stream.getVideoTracks()[0];
      setFocus('continuous');
      if ('ImageCapture' in window) {
        try {
          imageCapture = new ImageCapture(track);
          const pc = await withTimeout(imageCapture.getPhotoCapabilities(), 3000);
          if (pc && pc.imageWidth && pc.imageWidth.max) photoSettings = { imageWidth: pc.imageWidth.max, imageHeight: pc.imageHeight.max };
        } catch { photoSettings = null; }
      }
      return {};
    },
    stop() {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      stream = track = imageCapture = null; photoSettings = null;
    },
    setEnabled(on) { if (track) track.enabled = on; },
    caps() {
      const c = track && track.getCapabilities ? track.getCapabilities() : {};
      return { refocus: !!(c.focusMode && c.focusMode.length), focusPoint: !!c.pointsOfInterest, torch: !!c.torch, zoom: !!c.zoom };
    },
    // ピントを合わせ直す: いったん「手で決めた距離」に止めてから「合わせ続ける」に戻すと、カメラが探し直す
    async refocus(point) {
      if (!track || refocusing) return;
      refocusing = true;
      try {
        const caps = track.getCapabilities ? track.getCapabilities() : {};
        const modes = caps.focusMode || [];
        if (modes.includes('manual') && modes.includes('continuous')) {
          const s = track.getSettings();
          const d = typeof s.focusDistance === 'number' ? s.focusDistance : (caps.focusDistance && caps.focusDistance.min);
          await track.applyConstraints({ advanced: [{ focusMode: 'manual', focusDistance: d }] }).catch(() => {});
          await sleep(120);
          await setFocus('continuous', point);
        } else if (modes.includes('single-shot')) {
          await setFocus('single-shot', point);
          await sleep(1200);
          await setFocus('continuous');
        }
      } finally { refocusing = false; }
    },
    setTorch() { return Promise.resolve(false); },   // Web ではライトは使えない（②の Android で）
    // 今映っている絵を1コマ取る（確認画面にすぐ出す用。maxW を付けると縮める）
    grabFrame(canvas, maxW) {
      if (!video || !video.videoWidth) return false;
      const s = maxW ? Math.min(1, maxW / video.videoWidth) : 1;
      canvas.width = Math.round(video.videoWidth * s); canvas.height = Math.round(video.videoHeight * s);
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      return true;
    },
    // 最大の大きさの写真（JPEG）。向きが映像と違えば回してそろえる（大きさは削らない。大きい写真は分けて送る）
    async takePhoto() {
      const portrait = video.videoHeight > video.videoWidth;
      let blob = null;
      if (imageCapture) {
        try { blob = await withTimeout(imageCapture.takePhoto(photoSettings || undefined), 10000); }
        catch { try { blob = await withTimeout(imageCapture.takePhoto(), 10000); } catch { blob = null; } }
      }
      if (blob) {
        let info = null;
        try { if (blob.type === 'image/jpeg') info = await jpegInfo(blob); } catch { info = null; }
        const rotateNeeded = (wd, ht) => wd !== ht && (ht > wd) !== portrait;
        if (info && !rotateNeeded(info.width, info.height) && blob.type === 'image/jpeg') return blob;
        const bmp = await createImageBitmap(blob);
        const out = await encodeJpeg(bmp, bmp.width, bmp.height, rotateNeeded(bmp.width, bmp.height));
        bmp.close && bmp.close();
        return out;
      }
      if (!video.videoWidth) throw new Error('カメラの映像がまだ来ていません');
      return encodeJpeg(video, video.videoWidth, video.videoHeight, false);
    },
  };
}
