// まとめて確認・大きく見る（パイロット版 v0.4.x の操作を引き継ぎ、動画・音声の再生を足した）
import { $, el } from './common.js';
import { currentDest } from '../settings.js';
import * as outbox from '../outbox.js';
import * as pick from '../pick.js';
import { fmtSize, fmtDuration } from '../photo.js';
import { openDestSheet } from './dests.js';
import { unitOf, renderStrip } from './capture.js';
import { pushScreen, closeScreen } from './nav.js';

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

// 「送るもの」の画面（連続モードで撮ったもの・選んだもの）。撮る画面の［確認する］［ファイルから送る］から
export function openBatch() { $('batch').hidden = false; pushScreen('batch', hideBatch); renderBatch(); }
function hideBatch() { $('batch').hidden = true; }
export function closeBatch() { if (!closeScreen('batch')) hideBatch(); }

/* ---- 選び足す（［＋ 写真・動画］［＋ 音声］）。選ぶたびにこの画面の一覧に足す ---- */
function pickFiles(kind) {
  const inp = $('pickInput');
  inp.value = '';
  inp.accept = pick.acceptAttr(kind);
  inp.click();
}
async function onPicked() {
  const files = Array.from($('pickInput').files || []);
  $('pickInput').value = '';
  if (!files.length) return;   // 選択画面でやめたら、この画面のまま
  const total = files.reduce((s, f) => s + f.size, 0);
  if (total > 20 * 1024 * 1024) outbox.note(`${files.length}件（${fmtSize(total)}）を読み込んでいます…`);
  await pick.addPicked(files);
  renderStrip();
  renderBatch();
}

export function renderBatch() {
  dropUrls();
  if ($('batch').hidden) return;
  const ds = outbox.drafts();
  const picked = ds.some((i) => i.source === 'picked');
  $('batchTitle').textContent = ds.length ? `${picked ? '送るもの' : '撮った写真'} ${ds.length}${unitOf(ds)}` : '送るもの';
  $('batchHint').hidden = ds.length === 0;
  const d = currentDest(); $('batchDest').textContent = d ? d.name : '';
  $('batchSend').textContent = ds.length ? `まとめて送る（${ds.length}${unitOf(ds)}）` : 'まとめて送る';
  $('batchSend').disabled = ds.length === 0;
  const grid = $('grid');
  grid.innerHTML = '';
  if (!ds.length) grid.append(el('p', { class: 'empty', text: '上の［＋ 写真・動画］か［＋ ファイル］から、スマホに保存してあるものを選んでください。何回でも選び足せます。' }));
  ds.forEach((it, i) => {
    const k = kindOf(it);
    const cell = el('div', { class: 'cell' + (it.blur ? ' blur' : '') });
    // 小さい絵が作れた＝ブラウザで読める画像。読めない画像（HEIC など）は印を出す
    if (k === 'image' && it.thumb) cell.append(el('img', { alt: `${i + 1}つ目`, src: (it.blob && urlOf(it)) || it.thumb }));
    else if (it.thumb) cell.append(el('img', { alt: `${i + 1}つ目`, src: it.thumb }));
    else if (k === 'audio') cell.append(el('span', { class: 'icon', text: '♪' }));
    else if (k === 'video') cell.append(el('span', { class: 'icon', text: '▶' }));
    else cell.append(el('span', { class: 'icon ext', text: (it.ext || 'file').toUpperCase() }));   // 絵の出ないファイルは拡張子で見分ける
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
function openViewer(id) { viewIdx = outbox.drafts().findIndex((i) => i.id === id); showViewer(); $('viewer').hidden = false; pushScreen('viewer', hideViewer); }
function stopMedia() { for (const m of [$('viewVideo'), $('viewAudio')]) { try { m.pause(); } catch {} m.removeAttribute('src'); } }
function showViewer() {
  const ds = outbox.drafts();
  const it = ds[viewIdx];
  if (!it) { closeViewer(); return; }
  stopMedia();
  let k = kindOf(it);
  if ((k === 'image' && !it.thumb) || (k !== 'image' && k !== 'video' && k !== 'audio')) k = 'other';   // 読めない画像・そのほかのファイルは、名前と大きさだけ出す
  $('viewImg').hidden = k !== 'image'; $('viewVideo').hidden = k !== 'video'; $('viewAudioBox').hidden = k !== 'audio' && k !== 'other';
  $('viewAudio').hidden = k !== 'audio';
  document.querySelector('#viewAudioBox .icon').textContent = k === 'audio' ? '♪' : (it.ext || 'file').toUpperCase();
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
function hideViewer() { stopMedia(); $('viewer').hidden = true; $('viewImg').removeAttribute('src'); viewIdx = -1; }
function closeViewer() { if (!closeScreen('viewer')) hideViewer(); }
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
  $('addMedia').onclick = () => pickFiles('media');
  $('addFile').onclick = () => pickFiles('file');
  $('pickInput').addEventListener('change', onPicked);
  $('viewBack').onclick = closeViewer;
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
