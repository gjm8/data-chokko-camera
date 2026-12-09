// 撮る画面（1枚ずつ／連続）・送信の行・撮りためた列・ファイルから送る（パイロット版 v0.4.3 の操作をそのまま引き継ぐ）
import { $, el } from './common.js';
import { CONFIG } from '../config.js';
import { settings, save, currentDest, connById } from '../settings.js';
import { connectorOf } from '../connectors/index.js';
import * as outbox from '../outbox.js';
import * as pick from '../pick.js';
import { shrink, blurScore, thumbsOf, stampOf, fmtSize } from '../photo.js';
import { openDestSheet } from './dests.js';
import { openBatch, openViewer } from './review.js';
import { pushScreen, closeScreen } from './nav.js';
import { askDiscard, openWaiting } from './waiting.js';
import { isApp } from '../platform.js';

let camera = null, login = () => {};
export function setup(cam, loginFn) { camera = cam; login = loginFn; }

/* ---- カメラ ---- */
function camMessage(kind) {
  const m = $('camMsg');
  m.innerHTML = '';
  if (!kind) { m.hidden = true; return; }
  if (kind === 'unsupported') m.append(el('p', { text: 'このブラウザではカメラを使えません。Chrome で開いてください。' }));
  else if (kind === 'denied') m.append(el('p', {}, el('b', { text: 'カメラが許可されていません' })),
    el('p', { class: 'sub', text: isApp ? 'スマホの設定 → アプリ → データ直行カメラ → 権限 → カメラ を「許可」にして、アプリを開き直してください。'
      : 'アドレス欄の左のマーク → 権限 → カメラ を「許可」にして、ページを開き直してください。' }));
  else m.append(el('p', {}, el('b', { text: 'カメラを開けませんでした' })), el('p', { class: 'sub', text: kind }),
    el('button', { class: 'big', type: 'button', text: 'もう一度', onclick: () => startCamera() }));
  m.hidden = false;
}
export async function startCamera() {
  const r = await camera.start($('video'));
  camMessage(r.error || '');
  updateShutter();
}
export function stopCamera() { camera.stop(); updateShutter(); }

/* ---- ライト（使える機種・アプリだけ。仕様書_製品.md 6-5） ---- */
function renderTorch() {
  const b = $('torch');
  b.hidden = !(camera.ready && camera.caps().torch);
  b.classList.toggle('on', !!camera.torchOn);
  b.setAttribute('aria-pressed', String(!!camera.torchOn));
}
async function toggleTorch(ev) {
  ev.stopPropagation();
  try { await camera.setTorch(!camera.torchOn); } catch (e) { outbox.note('ライトを点けられませんでした'); }
  renderTorch();
}

// 映像を押したら、丸い印を出してピントを合わせ直す
function onFinderTap(ev) {
  if (!camera.ready || !$('camMsg').hidden || !$('loginCard').hidden) return;
  if (ev.target.closest && ev.target.closest('#queue, #strip, #torch')) return;
  const r = $('finder').getBoundingClientRect();
  const x = ev.clientX - r.left, y = ev.clientY - r.top;
  const ring = $('focusRing');
  ring.style.left = x + 'px'; ring.style.top = y + 'px';
  ring.classList.remove('on'); void ring.offsetWidth; ring.classList.add('on');
  camera.refocus({ x: x / r.width, y: y / r.height });
}

/* ---- 撮る ---- */
let capturing = false;   // きれいな写真を撮っている最中（約1秒）。そのあいだシャッターは押せない
export function updateShutter() {
  const S = settings();
  $('shutter').disabled = !camera.ready || capturing || (S.mode === 'burst' && outbox.drafts().length >= CONFIG.MAX_BATCH);
  renderTorch();
}
export function renderMode() {
  const burst = settings().mode === 'burst';
  const b = $('modeBtn');
  b.classList.toggle('burst', burst);
  b.innerHTML = burst ? '<b>連続</b>1枚ずつにする' : '<b>1枚ずつ</b>連続にする';
  updateShutter();
}
function toggleMode() { const S = settings(); S.mode = S.mode === 'burst' ? 'single' : 'burst'; save(); renderMode(); }
function flash() { $('flash').classList.add('on'); requestAnimationFrame(() => requestAnimationFrame(() => $('flash').classList.remove('on'))); }
function startCapture() {
  capturing = true; updateShutter();
  const p = camera.takePhoto();
  p.finally(() => { capturing = false; updateShutter(); }).catch(() => {});
  return p;
}
function newShot() {
  const at = Date.now();
  return { id: outbox.newId(), capturedAt: at, stamp: stampOf(new Date(at)), source: 'camera', type: 'image/jpeg', ext: 'jpg', blob: null };
}
function onShutter() {
  if (!camera.ready || capturing) return;
  if (settings().mode === 'burst') shootBurst(); else shootSingle();
}

/* --- 1枚ずつ: 確認画面 --- */
let current = null;
function placeReviewPic() {
  const r = $('finder').getBoundingClientRect();
  const pic = document.querySelector('#review .pic');
  pic.style.top = r.top + 'px'; pic.style.height = r.height + 'px';
}
function shootSingle() {
  $('quick').width = 0;   // 前の絵を残さない（アプリでは絵を取らず、後ろの映像を見せる）
  camera.grabFrame($('quick'));
  flash();
  const cur = newShot();
  cur.blobP = startCapture().then((blob) => {
    cur.blob = blob; cur.size = blob.size;
    if (current === cur) {
      cur.url = URL.createObjectURL(blob);
      const img = $('shot');
      img.onload = () => { if (current === cur) img.hidden = false; };
      img.src = cur.url;
      camera.setEnabled(false);   // 確認画面のあいだは裏の映像を止める
    }
    shrink(blob).then((c) => {
      Object.assign(cur, thumbsOf(c, c.width, c.height));   // 送信を待っているものの一覧で見分ける用
      if (settings().blurWarn) { cur.blur = blurScore(c) < CONFIG.BLUR_LIMIT; if (current === cur) $('reviewBlur').hidden = !cur.blur; }
      outbox.touch(cur);
    }).catch(() => {});
    return blob;
  });
  cur.blobP.catch((e) => { if (current === cur) closeReview(); outbox.note('撮影に失敗: ' + e.message); });
  current = cur;
  $('shot').hidden = true; $('shot').removeAttribute('src');
  $('reviewBlur').hidden = true;
  const d = currentDest(); $('reviewDest').textContent = d ? d.name : '';
  placeReviewPic();
  $('review').hidden = false;
  pushScreen('review', hideReview);
}
// 戻るキー・［撮り直し］・［送る］で閉じる
export function closeReview() { if (!closeScreen('review')) hideReview(); }
function hideReview() {
  $('review').hidden = true;
  if (current && current.url) URL.revokeObjectURL(current.url);
  $('shot').removeAttribute('src'); $('shot').hidden = true;
  current = null;
  camera.setEnabled(true);
  if (!camera.ready && !document.hidden) startCamera();
}
// ★押した処理の中で送信待ちに入れる（ログインが切れていたら、ここで窓を開く）
function onSend() {
  if (!current) return;
  const cur = current, d = currentDest();
  if (!d) { outbox.note('送り先がありません。設定からつないでください'); return; }
  closeReview();
  outbox.queue([cur], d);
}

/* --- 連続: 撮った写真を端末にためて、最後にまとめて確認して送る --- */
function shootBurst() {
  if (outbox.drafts().length >= CONFIG.MAX_BATCH) { outbox.note(CONFIG.MAX_BATCH + '件までです。［確認する］から送ってください'); return; }
  const it = newShot();
  const c = document.createElement('canvas');
  // 押した瞬間の絵をすぐ出す（一覧の絵は、写真ができてから作る）。アプリでは少しあとに届く
  Promise.resolve(camera.grabFrame(c, CONFIG.THUMB_W)).then((ok) => { if (ok && !it.thumb) { it.thumb = c.toDataURL('image/jpeg', 0.7); renderStrip(); } });
  flash();
  it.blobP = startCapture().then((blob) => {
    // 小さい絵を、送る写真そのものから作り直す（一覧で見えるものと送るものを同じにする）
    shrink(blob).then((s) => { Object.assign(it, thumbsOf(s, s.width, s.height)); if (settings().blurWarn) it.blur = blurScore(s) < CONFIG.BLUR_LIMIT; outbox.touch(it); }).catch(() => {});
    return blob;
  });
  outbox.addDraft(it).catch((e) => outbox.note('撮影に失敗: ' + e.message));
}

/* ---- 撮りためた列・右下のボタン ---- */
const KIND_ICON = { video: '▶', audio: '♪' };
// 写真・画像だけなら「枚」、動画や音声が混じれば「件」
export const unitOf = (ds) => (ds.every((i) => (i.type || 'image/').startsWith('image/')) ? '枚' : '件');
export function renderStrip() {
  const ds = outbox.drafts();
  const strip = $('strip');
  strip.innerHTML = '';
  for (const it of ds) {
    const k = (it.type || '').split('/')[0];
    const d = el('button', { type: 'button', class: 'th' + (it.blur ? ' blur' : ''), 'aria-label': '大きく見る・消す', onclick: () => openViewer(it.id) });   // 押すと大きく開き、［これを消す］で消せる
    if (it.thumb) d.append(el('img', { src: it.thumb, alt: '' }));
    else if (KIND_ICON[k]) d.append(KIND_ICON[k]);
    else d.append(el('span', { class: 'ext', text: (it.ext || 'file').toUpperCase() }));
    if (it.thumb && KIND_ICON[k]) d.append(el('span', { class: 'k', text: KIND_ICON[k] }));
    strip.append(d);
  }
  strip.hidden = ds.length === 0;
  strip.scrollLeft = strip.scrollWidth;
  $('batchBtn').hidden = ds.length === 0;
  $('pickBtn').hidden = ds.length > 0 || pick.addingCount() > 0;   // 撮りためたものがあるあいだは［確認する］だけ
  $('batchCount').textContent = ds.length + unitOf(ds);
  updateShutter();
}

/* ---- 送信の行（映像の上に重ねる） ---- */
function row(cls, st, name, msg, buttons = []) {
  const li = el('li', { class: cls });
  li.append(el('span', { class: 'st', text: st }));
  const nm = el('span', { class: 'nm', text: name });
  if (msg) nm.append(el('span', { class: 'msg', text: msg }));
  li.append(nm);
  if (buttons.length) li.append(el('span', { class: 'btns' }, buttons.map(([label, fn, sub]) => el('button', { type: 'button', class: sub ? 'sub2' : null, text: label, onclick: fn }))));
  return li;
}
const stop = (filter) => ['やめる', () => openWaiting(filter), true];
export function renderQueue() {
  const all = outbox.list();
  const rows = [];
  for (const it of all.filter((i) => i.state === 'failed')) {
    const btns = [['再送', () => outbox.retry(it.id)], ['消す', () => askDiscard([it]), true]];
    if (it.errCode === 'nofolder') btns.unshift(['未整理へ', () => outbox.toInbox(it.id)]);
    rows.push(row('failed', '✕ 送れませんでした', `${it.destName} / ${it.name}`, it.lastError, btns));
  }
  for (const n of outbox.notes) rows.push(row('note', '！', n.text));
  const byConn = new Map();
  for (const i of all.filter((x) => x.state === 'waitLogin')) { const k = i.destId.split(':')[0]; byConn.set(k, (byConn.get(k) || 0) + 1); }
  for (const [cid, n] of byConn) {
    const conn = connById(cid);
    const who = settings().connections.length > 1 && conn ? `（${conn.name}）` : '';
    rows.push(row('wait', '', `送っていないものが ${n} 件あります。ログインが切れています${who}`, null, [['ログインして送る', () => outbox.loginAndSend(cid)], stop((i) => i.state === 'waitLogin' && i.destId.split(':')[0] === cid)]));
  }
  const ww = all.filter((i) => i.state === 'waitWifi');
  if (ww.length) rows.push(row('wait', '', `Wi-Fi を待っています（${ww.length} 件・${fmtSize(ww.reduce((s, i) => s + (i.size || 0), 0))}）`, null, [['今すぐ送る', () => outbox.sendNowOnCellular()], stop((i) => i.state === 'waitWifi')]));
  const wn = all.filter((i) => i.state === 'waitNet');
  if (wn.length) rows.push(row('wait', '', `電波を待っています（${wn.length} 件）`, null, [['送る', () => outbox.sendWaitingNet()], stop((i) => i.state === 'waitNet')]));
  const sending = all.filter((i) => i.state === 'sending');
  const queued = all.filter((i) => i.state === 'queued');
  if (sending.length || queued.length) {
    const s = sending[0];
    const pct = s && s.size > CONFIG.SIMPLE_MAX && s.progress != null ? ` ${Math.floor(s.progress * 100)}%` : '';
    const n = sending.length + queued.length;
    rows.push(row('sending', '送信中…' + pct, n > 1 ? `${n}件を送っています` : s ? `${s.destName} / ${s.name}` : `${queued[0].destName} / ${queued[0].name}`));
  }
  for (const d of outbox.recentDone.slice(0, 1)) rows.push(row('done', '✓ 送れました', `${d.destName} / ${d.name}`));
  const ul = $('queue');
  ul.innerHTML = '';
  for (const r of rows.slice(0, 5)) ul.append(r);
  // 設定や「送るもの」の画面が撮る画面を隠しているあいだは、同じ知らせを手前に出す（出す・隠すの切り替えは index.html の #toast）。押すと消える
  $('toast').replaceChildren(...outbox.notes.slice(0, 3).map((n) => el('button', { type: 'button', text: n.text, onclick: () => outbox.dropNote(n) })));
}

/* ---- ログインの表示 ---- */
export function renderAccount() {
  const a = $('account');
  const d = currentDest();
  const conn = d ? connById(d.conn) : settings().connections[0];
  a.classList.remove('in', 'out');
  if (!conn) { a.hidden = true; }
  else {
    a.hidden = false;
    const st = connectorOf(conn).status(conn);
    if (st !== 'needsLogin') { a.textContent = '● ログイン中'; a.classList.add('in'); }
    else if (conn.account) { a.textContent = 'ログイン（切れています）'; a.classList.add('out'); }
    else a.textContent = 'ログイン';
  }
  // はじめに出す案内: つなぎ先はあるがログインしたことが無い／つなぎ先が無い
  const S = settings();
  const card = $('loginCard');
  const fresh = conn && !conn.account && connectorOf(conn).status(conn) === 'needsLogin';
  card.hidden = !(S.setupDone && (!conn || fresh));
  if (!card.hidden) {
    card.querySelector('b').textContent = conn ? 'はじめに Google でログインしてください' : 'つなぎ先がありません';
    $('loginBtn').textContent = conn ? 'Google でログイン' : '設定を開く';
  }
}
function accountClicked() {
  const d = currentDest();
  const conn = d ? connById(d.conn) : settings().connections[0];
  if (conn) login(conn, $('loginNote'));
}

export function bindCapture(openSettings) {
  $('shutter').onclick = onShutter;
  $('modeBtn').onclick = toggleMode;
  $('batchBtn').onclick = openBatch;
  $('pickBtn').onclick = openBatch;   // 「送るもの」の画面を開き、そこで［＋ 写真・動画］［＋ ファイル］から選ぶ
  $('reviewTo').onclick = openDestSheet;
  $('retake').onclick = closeReview;
  $('send').onclick = onSend;
  $('finder').addEventListener('click', onFinderTap);
  $('torch').onclick = toggleTorch;
  $('account').onclick = accountClicked;
  $('loginBtn').onclick = () => { if (settings().connections.length) accountClicked(); else openSettings(); };
}
export const isCapturing = () => capturing || !!current;
