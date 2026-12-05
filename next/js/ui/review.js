// まとめて確認・大きく見る（パイロット版 v0.4.x の操作を引き継ぎ、動画・音声の再生を足した）
import { $, el } from './common.js';
import { currentDest } from '../settings.js';
import * as outbox from '../outbox.js';
import { fmtSize, fmtDuration } from '../photo.js';
import { openDestSheet } from './dests.js';
import { unitOf } from './capture.js';

const urls = new Map();   // 通し番号 → 大きく見る用の URL
const urlOf = (it) => {
  if (!it.blob) return null;
  if (!urls.has(it.id)) urls.set(it.id, URL.createObjectURL(it.blob));
  return urls.get(it.id);
};
function dropUrls() {
  const live = new Set(outbox.drafts().map((i) => i.id));
  for (const [id, u] of urls) if (!live.has(id)) { URL.revokeObjectURL(u); urls.delete(id); }
}
const kindOf = (it) => (it.type || 'image/').split('/')[0];

export function openBatch() { $('batch').hidden = false; renderBatch(); }
export function closeBatch() { $('batch').hidden = true; }

export function renderBatch() {
  dropUrls();
  if ($('batch').hidden) return;
  const ds = outbox.drafts();
  const picked = ds.some((i) => i.source === 'picked');
  $('batchTitle').textContent = `${picked ? '送るもの' : '撮った写真'} ${ds.length}${unitOf(ds)}`;
  const d = currentDest(); $('batchDest').textContent = d ? d.name : '';
  $('batchSend').textContent = `まとめて送る（${ds.length}${unitOf(ds)}）`;
  $('batchSend').disabled = ds.length === 0;
  const grid = $('grid');
  grid.innerHTML = '';
  ds.forEach((it, i) => {
    const k = kindOf(it);
    const cell = el('div', { class: 'cell' + (it.blur ? ' blur' : '') });
    // 小さい絵が作れた＝ブラウザで読める画像。読めない画像（HEIC など）は印を出す
    if (k === 'image' && it.thumb) cell.append(el('img', { alt: `${i + 1}つ目`, src: (it.blob && urlOf(it)) || it.thumb }));
    else if (it.thumb) cell.append(el('img', { alt: `${i + 1}つ目`, src: it.thumb }));
    else cell.append(el('span', { class: 'icon', text: k === 'audio' ? '♪' : k === 'video' ? '▶' : '□' }));
    cell.append(el('span', { class: 'no', text: String(i + 1) }));
    if (it.blur) cell.append(el('span', { class: 'bw', text: 'ピンぼけかも' }));
    if (it.source === 'picked') {
      const dur = it.duration != null ? ' ・' + fmtDuration(it.duration) : '';
      cell.append(el('span', { class: 'info', text: `${it.origName || ''} ${fmtSize(it.size)}${dur}` }));
    }
    cell.append(el('button', { type: 'button', class: 'del', text: '✕', 'aria-label': `${i + 1}つ目を消す`,
      onclick: (ev) => { ev.stopPropagation(); outbox.removeDraft(it.id); } }));
    cell.onclick = () => openViewer(it.id);
    grid.append(cell);
  });
}

// ★押した処理の中で送信待ちに入れる
function sendBatch() {
  const ds = outbox.drafts();
  const d = currentDest();
  if (!ds.length || !d) return;
  closeBatch();
  outbox.queue(ds, d);
}

/* ---- 大きく見る: 左右に払うか ‹ › で前後へ ---- */
let viewIdx = -1;
function openViewer(id) { viewIdx = outbox.drafts().findIndex((i) => i.id === id); showViewer(); $('viewer').hidden = false; }
function stopMedia() { for (const m of [$('viewVideo'), $('viewAudio')]) { try { m.pause(); } catch {} m.removeAttribute('src'); } }
function showViewer() {
  const ds = outbox.drafts();
  const it = ds[viewIdx];
  if (!it) { closeViewer(); return; }
  stopMedia();
  let k = kindOf(it);
  if (k === 'image' && !it.thumb) k = 'other';   // 読めない画像は、名前と大きさだけ出す
  $('viewImg').hidden = k !== 'image'; $('viewVideo').hidden = k !== 'video'; $('viewAudioBox').hidden = k !== 'audio' && k !== 'other';
  $('viewAudio').hidden = k !== 'audio';
  document.querySelector('#viewAudioBox .icon').textContent = k === 'audio' ? '♪' : '□';
  if (k === 'other') $('viewAudioName').textContent = `${it.origName || ''} ${fmtSize(it.size)}（この画面では見られません。元のまま送ります）`;
  if (k === 'image') $('viewImg').src = urlOf(it) || it.thumb || '';
  else if (k === 'video') { $('viewVideo').src = urlOf(it) || ''; if (it.thumb) $('viewVideo').poster = it.thumb; }
  else if (k === 'audio') { $('viewAudio').src = urlOf(it) || ''; $('viewAudioName').textContent = `${it.origName || ''} ${fmtSize(it.size)}`; }
  $('viewBlur').hidden = !it.blur;
  $('viewCount').textContent = `${viewIdx + 1} / ${ds.length}`;
  $('viewPrev').disabled = viewIdx <= 0;
  $('viewNext').disabled = viewIdx >= ds.length - 1;
}
function stepViewer(d) {
  const n = viewIdx + d;
  if (n < 0 || n >= outbox.drafts().length) return;
  viewIdx = n; showViewer();
}
function closeViewer() { stopMedia(); $('viewer').hidden = true; $('viewImg').removeAttribute('src'); viewIdx = -1; }
async function deleteViewing() {
  const it = outbox.drafts()[viewIdx];
  if (!it) return;
  await outbox.removeDraft(it.id);
  const n = outbox.drafts().length;
  if (!n) { closeViewer(); return; }
  if (viewIdx >= n) viewIdx = n - 1;   // 消したら次（最後なら前）を出す
  showViewer();
}
let swipe = null;
function onDown(ev) { if (ev.target.closest('button, video, audio')) return; swipe = { x: ev.clientX, y: ev.clientY }; }
function onUp(ev) {
  if (!swipe) return;
  const dx = ev.clientX - swipe.x, dy = ev.clientY - swipe.y;
  swipe = null;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) stepViewer(dx < 0 ? 1 : -1);   // 左へ払うと次
}

export function bindReview() {
  $('batchBack').onclick = closeBatch;
  $('batchSend').onclick = sendBatch;
  $('batchTo').onclick = openDestSheet;
  $('viewClose').onclick = closeViewer;
  $('viewDel').onclick = deleteViewing;
  $('viewPrev').onclick = () => stepViewer(-1);
  $('viewNext').onclick = () => stepViewer(1);
  $('viewer').addEventListener('pointerdown', onDown);
  $('viewer').addEventListener('pointerup', onUp);
  $('viewer').addEventListener('pointercancel', () => { swipe = null; });
}
export const viewerOpen = () => !$('viewer').hidden;
export function refreshViewer() { if (viewerOpen()) { const n = outbox.drafts().length; if (!n) closeViewer(); else { if (viewIdx >= n) viewIdx = n - 1; } } }
