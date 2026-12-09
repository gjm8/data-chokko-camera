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

/* ---- 選び足す（［＋ 写真・動画］［＋ ファイル］）。選ぶたびにこの画面の一覧に足す ---- */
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
  $('batchSend').textContent = ds.length > 1 ? `${ds.length}件を送る` : '送る';   // 1件のときに「まとめて」と言わない（6-6）
  $('batchSend').disabled = ds.length === 0;
  const grid = $('grid');
  grid.innerHTML = '';
  if (!ds.length) grid.append(el('p', { class: 'empty', text: '上の［＋ 写真・動画］か［＋ ファイル］から、スマホに保存してあるものを選んでください。何回でも選び足せます。' }));
  ds.forEach((it, i) => {
    const k = kindOf(it);
    const cell = el('div', { class: 'cell' + (it.blur ? ' blur' : '') });
    // 縮めた絵を出す（原寸の写真を何十枚も並べると、メモリが足りなくなるため）。絵が作れないもの（HEIC・音声など）は印を出す
    if (it.view || it.thumb) cell.append(el('img', { alt: `${i + 1}つ目`, src: it.view || it.thumb }));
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
// 大きく見る。撮る画面の下の小さな写真からも開く（そこで［これを消す］で消せる。2026-12-09 社長）
export function openViewer(id) { viewIdx = outbox.drafts().findIndex((i) => i.id === id); showViewer(); $('viewer').hidden = false; pushScreen('viewer', hideViewer); }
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
/* ---- 写真の送り: 指についてきて、離すとスッと滑って替わる（2026-12-09 社長「写真の送りを滑らかなスライドにしたい」） ---- */
const SLIDE_MS = 200;
const layers = () => [$('viewImg'), $('viewVideo'), $('viewAudioBox')];
function moveTo(x, ms) {
  for (const e of layers()) { e.style.transition = ms ? `transform ${ms}ms ease-out` : 'none'; e.style.transform = x ? `translateX(${x}px)` : ''; }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let sliding = false;
export const viewerSliding = () => sliding;
// d: 1 で次・-1 で前。今の写真を横へ滑らせて出し、次の写真を反対側から滑らせて入れる
async function stepViewer(d) {
  const n = viewIdx + d;
  if (sliding) return;
  if (n < 0 || n >= outbox.drafts().length) { moveTo(0, SLIDE_MS); return; }   // 端では元に戻すだけ
  sliding = true;
  try {
    const W = $('viewer').clientWidth;
    moveTo(-d * W, SLIDE_MS); await wait(SLIDE_MS);
    viewIdx = n; showViewer();
    moveTo(d * W, 0);
    const img = $('viewImg');
    if (!img.hidden && img.decode) await Promise.race([img.decode().catch(() => {}), wait(600)]);   // 絵ができてから入れる（白く飛ばないように）
    void img.offsetWidth;
    moveTo(0, SLIDE_MS);   // 滑り込みが始まったら、もう次に払える（続けて素早く払っても止まらないように）
  } finally { sliding = false; }
}
function hideViewer() { stopMedia(); moveTo(0, 0); $('viewer').hidden = true; $('viewImg').removeAttribute('src'); viewIdx = -1; }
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
function onDown(ev) {
  // ‹ › の上から始めても払える（画面の端からなぞるのは自然なため）。下のボタン・［← 戻る］・動画の操作の上は除く
  if (sliding || ev.target.closest('.bar, #viewBack, video, audio')) return;
  swipe = { x: ev.clientX, y: ev.clientY, t: performance.now(), dx: 0, horiz: null };
}
function onMove(ev) {
  if (!swipe) return;
  const dx = ev.clientX - swipe.x, dy = ev.clientY - swipe.y;
  if (swipe.horiz == null && Math.abs(dx) + Math.abs(dy) > 8) swipe.horiz = Math.abs(dx) > Math.abs(dy);   // 横に動かしたときだけ
  if (!swipe.horiz) return;
  const n = outbox.drafts().length;
  const edge = (dx > 0 && viewIdx <= 0) || (dx < 0 && viewIdx >= n - 1);
  swipe.dx = dx;
  moveTo(edge ? dx * 0.3 : dx, 0);   // 端では重く動く
}
function onUp() {
  if (!swipe) return;
  const s = swipe; swipe = null;
  if (!s.horiz) { moveTo(0, 0); return; }
  const fast = Math.abs(s.dx) / Math.max(1, performance.now() - s.t) > 0.5;   // さっと払った
  if (Math.abs(s.dx) > $('viewer').clientWidth * 0.25 || (fast && Math.abs(s.dx) > 30)) stepViewer(s.dx < 0 ? 1 : -1);   // 左へ払うと次
  else moveTo(0, SLIDE_MS);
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
  $('viewer').addEventListener('pointermove', onMove);
  $('viewer').addEventListener('pointerup', onUp);
  $('viewer').addEventListener('pointercancel', () => { swipe = null; moveTo(0, SLIDE_MS); });
}
export const viewerOpen = () => !$('viewer').hidden;
export function refreshViewer() { if (viewerOpen()) { const n = outbox.drafts().length; if (!n) closeViewer(); else { if (viewIdx >= n) viewIdx = n - 1; } } }
