// スマホに保存してあるファイルを種類を問わず選んで、撮りためた列（draft）に入れる（仕様書_製品.md 6-6・K7・K8）
import { CONFIG, MB } from './config.js';
import { settings } from './settings.js';
import { storageInfo } from './db.js';
import { makeThumb, mediaDuration, encodeJpeg, stampOf, fmtSize } from './photo.js';
import * as outbox from './outbox.js';

// 大きさによらず元のまま送る画像の種類（拡張子）
const PASS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
// 種類が空のときに名前から決める
const BY_EXT = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp', mkv: 'video/x-matroska',
  m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav', aac: 'audio/aac', ogg: 'audio/ogg', opus: 'audio/ogg', amr: 'audio/amr', flac: 'audio/flac',
  pdf: 'application/pdf', html: 'text/html', htm: 'text/html', txt: 'text/plain', csv: 'text/csv', json: 'application/json', zip: 'application/zip',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};
const extOf = (name) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(name || ''); return m ? m[1].toLowerCase() : ''; };
export const kindOf = (type) => (type || '').split('/')[0];
const KIND_NAME = { image: '画像', video: '動画', audio: '音声' };

// 選択画面に出す種類（2026-12-05 Xperia の Chrome で確かめた）
// ［＋ 写真・動画］: 写真と動画だけを指定 → いつもの写真の選択画面（候補が一覧で並ぶ）
// ［＋ ファイル］: 写真・動画以外の全部を指定 → 振り分けを挟まずに Android 標準の「ファイル」の画面が開く
//   （何も指定しない・すべてを指定・写真や動画を混ぜると、カメラと「写真と動画」の振り分けの画面になる）
export const acceptAttr = (kind) => (kind === 'media' ? 'image/*,video/*' : 'application/*,text/*,audio/*,font/*,model/*,message/*');

let adding = 0;
export const addingCount = () => adding;

// files: 選ばれた File の一覧。入れたものの数を返す
export async function addPicked(files) {
  const S = settings();
  const maxB = S.files.maxMB > 0 ? S.files.maxMB * MB : Infinity;
  let room = CONFIG.MAX_BATCH - outbox.drafts().length - adding;
  if (room <= 0) { outbox.note(`${CONFIG.MAX_BATCH}件までです。［確認する］から送ってから選んでください`); return 0; }
  const info = await storageInfo();
  let free = info.free;
  const take = [];
  for (const f of files) {
    const type = f.type || BY_EXT[extOf(f.name)] || 'application/octet-stream';
    const kind = kindOf(type);
    if (f.size > maxB) { outbox.note(`「${f.name}」は ${fmtSize(f.size)} で、上限の ${S.files.maxMB}MB を超えています`); continue; }
    if (free != null && free - f.size < CONFIG.LOW_STORAGE) { outbox.note(`スマホの空きが足りないため「${f.name}」を入れられません`); continue; }
    if (room <= 0) { outbox.note(`${CONFIG.MAX_BATCH}件までです。${files.length - take.length}件は入れませんでした`); break; }
    if (free != null) free -= f.size;
    room--;
    take.push({ f, type, kind });
  }
  adding += take.length;
  let n = 0;
  for (const { f, type, kind } of take) {
    try { await addOne(f, type, kind); n++; }
    catch (e) { outbox.note(`「${f.name}」を入れられませんでした（${(e && e.message) || e}）`); }
    finally { adding--; }
  }
  return n;
}

async function addOne(f, type, kind) {
  const at = f.lastModified || Date.now();      // そのファイルの保存日時で名前を付ける
  let blob = f, ext = extOf(f.name) || PASS[type] || (type.split('/')[1] || 'bin');
  if (kind === 'image' && !PASS[type]) {
    // BMP など、そのまま送るには向かない種類は JPEG にする。読めない種類（HEIC など）は元のまま
    try {
      const bmp = await createImageBitmap(f);
      blob = await encodeJpeg(bmp, bmp.width, bmp.height, false);
      bmp.close && bmp.close();
      type = 'image/jpeg'; ext = 'jpg';
    } catch { blob = f; }
  }
  const it = {
    id: outbox.newId(), blob, type, size: blob.size, ext, stamp: stampOf(new Date(at)), capturedAt: at,
    source: 'picked', origName: f.name,
    thumb: await makeThumb(blob, type),
    duration: kind === 'video' || kind === 'audio' ? await mediaDuration(blob, type) : undefined,
  };
  await outbox.addDraft(it);
}

export const kindName = (type) => KIND_NAME[kindOf(type)] || 'ファイル';
