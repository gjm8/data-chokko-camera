// 写真・ファイルの処理（JPEG の頭を読む・ぼやけの数字・小さい絵・名前）。パイロット版から移した
import { CONFIG } from './config.js';

export function canvasToBlob(canvas, quality) {
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('JPEG にできませんでした'))), 'image/jpeg', quality));
}

// 画像を JPEG にする。rotate=true なら時計回りに90度回す。maxBytes を付けるとその大きさに収める
export async function encodeJpeg(src, w, h, rotate, maxBytes) {
  let scale = 1;
  for (let round = 0; round < 3; round++) {
    const sw = Math.round(w * scale), sh = Math.round(h * scale);
    const c = document.createElement('canvas');
    c.width = rotate ? sh : sw; c.height = rotate ? sw : sh;
    const g = c.getContext('2d');
    if (rotate) { g.translate(c.width, 0); g.rotate(Math.PI / 2); }
    g.drawImage(src, 0, 0, sw, sh);
    for (const qv of CONFIG.QUALITIES) {
      const b = await canvasToBlob(c, qv);
      if (!maxBytes || b.size <= maxBytes) return b;
    }
    scale *= 0.8;
  }
  throw new Error('写真が大きすぎます');
}

// JPEG の頭だけを読んで、大きさと向きの印（EXIF Orientation）を返す。写真を丸ごと読み込まない
export async function jpegInfo(blob) {
  const b = new DataView(await blob.slice(0, 256 * 1024).arrayBuffer());
  if (b.byteLength < 4 || b.getUint16(0) !== 0xFFD8) return null;
  let p = 2, orientation = 1, w = 0, h = 0;
  while (p + 4 <= b.byteLength) {
    if (b.getUint8(p) !== 0xFF) return null;
    const m = b.getUint8(p + 1), len = b.getUint16(p + 2);
    if (m === 0xE1 && p + 10 <= b.byteLength && b.getUint32(p + 4) === 0x45786966) {   // "Exif"
      const t = p + 10, le = b.getUint16(t) === 0x4949;
      const g16 = (o) => b.getUint16(o, le), g32 = (o) => b.getUint32(o, le);
      const ifd = t + g32(t + 4), n = g16(ifd);
      for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (g16(e) === 0x0112) orientation = g16(e + 8); }
    } else if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {   // SOF
      h = b.getUint16(p + 5); w = b.getUint16(p + 7);
      break;
    }
    p += 2 + len;
  }
  if (!w || !h) return null;
  const swap = orientation >= 5 && orientation <= 8;
  return { width: swap ? h : w, height: swap ? w : h };
}

// 写真を幅 480 に縮めた絵（ぼやけの数字と、一覧に出す絵の両方に使う）
export async function shrink(blob) {
  const bmp = await createImageBitmap(blob, { resizeWidth: 480, resizeQuality: 'medium' });
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0);
  bmp.close && bmp.close();
  return c;
}
// ぼやけの数字: 幅 480 に縮めた白黒の絵（shrink）で、輪郭の強さのばらつきを 8×6 の区画ごとに測り、上位1割の平均
export function blurScore(c) {
  const { data, width: W, height: H } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const gray = new Float32Array(W * H);
  for (let i = 0, j = 0; i < W * H; i++, j += 4) gray[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  const LW = W - 2, LH = H - 2, th = Math.floor(LH / 8), tw = Math.floor(LW / 6), vals = [];
  for (let ti = 0; ti < 8; ti++) for (let tj = 0; tj < 6; tj++) {
    let s = 0, s2 = 0, n = 0;
    for (let y = ti * th; y < (ti + 1) * th; y++) {
      for (let x = tj * tw; x < (tj + 1) * tw; x++) {
        const k = (y + 1) * W + (x + 1);
        const l = gray[k - 1] + gray[k + 1] + gray[k - W] + gray[k + W] - 4 * gray[k];
        s += l; s2 += l * l; n++;
      }
    }
    vals.push(s2 / n - (s / n) * (s / n));
  }
  vals.sort((a, b) => b - a);
  const top = vals.slice(0, Math.max(1, Math.floor(vals.length / 10)));
  return top.reduce((a, b) => a + b, 0) / top.length;
}

// 小さい絵 { thumb: 下の列に出す用, view: 一覧に出す用 }。画像は読み込んで縮める。動画は先頭の1コマ。音声と読めない画像は空
export async function makeThumbs(blob, type) {
  try {
    if (type.startsWith('image/')) {
      const bmp = await createImageBitmap(blob);
      const out = thumbsOf(bmp, bmp.width, bmp.height);
      bmp.close && bmp.close();
      return out;
    }
    if (type.startsWith('video/')) return (await videoFrame(blob)) || {};
  } catch {}
  return {};
}
export const thumbsOf = (src, w, h) => ({ thumb: drawSmall(src, w, h, CONFIG.THUMB_W), view: drawSmall(src, w, h, CONFIG.VIEW_W) });
function drawSmall(src, w, h, max) {
  const s = Math.min(1, max / w);
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7);
}
function videoFrame(blob) {
  return new Promise((res) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(blob);
    const done = (r) => { clearTimeout(t); URL.revokeObjectURL(url); v.removeAttribute('src'); res(r); };
    const t = setTimeout(() => done(null), 6000);
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    v.onloadeddata = () => { try { v.currentTime = Math.min(0.1, (v.duration || 1) / 2); } catch { done(null); } };
    v.onseeked = () => { try { done(thumbsOf(v, v.videoWidth, v.videoHeight)); } catch { done(null); } };
    v.onerror = () => done(null);
    v.src = url;
  });
}
// 動画・音声の長さ（秒）。取れなければ null
export function mediaDuration(blob, type) {
  return new Promise((res) => {
    const el = document.createElement(type.startsWith('audio/') ? 'audio' : 'video');
    const url = URL.createObjectURL(blob);
    const done = (r) => { clearTimeout(t); URL.revokeObjectURL(url); res(r); };
    const t = setTimeout(() => done(null), 6000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(isFinite(el.duration) ? el.duration : null);
    el.onerror = () => done(null);
    el.src = url;
  });
}

// 日本時間の「YYYY-MM-DD_HHMMSS」
export function stampOf(date) {
  const j = new Date(date.getTime() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${j.getUTCFullYear()}-${p(j.getUTCMonth() + 1)}-${p(j.getUTCDate())}_${p(j.getUTCHours())}${p(j.getUTCMinutes())}${p(j.getUTCSeconds())}`;
}
// 月のフォルダの名前「YYYY-MM」（日本時間）
export const monthOf = (ms) => stampOf(new Date(ms)).slice(0, 7);

// ファイル名を決める（同じ名前が続いたら _2 を付ける）。naming: datetime／dest_datetime
const usedNames = new Set();
export function fileName(stamp, ext, destName, naming) {
  const base = (naming === 'dest_datetime' && destName ? safeName(destName) + '_' : '') + stamp;
  let name = `${base}.${ext}`;
  for (let i = 2; usedNames.has(name); i++) name = `${base}_${i}.${ext}`;
  usedNames.add(name);
  return name;
}
const safeName = (s) => s.replace(/[\\/:*?"<>|]/g, '_');

export function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024 * 1024) return Math.max(1, Math.round(n / 1024)) + 'KB';
  if (n < 1024 * 1024 * 1024) return (Math.round(n / 1024 / 1024 * 10) / 10) + 'MB';
  return (Math.round(n / 1024 / 1024 / 1024 * 100) / 100) + 'GB';
}
export function fmtDuration(sec) {
  if (sec == null) return '';
  const s = Math.round(sec), m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}
