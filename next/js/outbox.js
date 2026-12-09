// 送信待ち（仕様書_製品.md 7 節）
// 撮ったもの・選んだものは端末に保存してから送る。送り終えたら消す。途中で閉じても続きから送る
// state: draft（連続モード・選んだものを撮りためた）／queued（送信待ち）／sending（送っている）／failed（送れなかった）
//        waitLogin（ログインを待つ）／waitWifi（Wi-Fi を待つ）／waitNet（電波を待つ）
import { CONFIG, MB } from './config.js';
import { db } from './db.js';
import { settings, connById, destById, inboxOf, mergeFolders } from './settings.js';
import { connectorOf } from './connectors/index.js';
import { monthOf, fileName } from './photo.js';
import { beforeQueue } from './hooks.js';

const items = new Map();
let seqN = 0;
const nextSeq = () => Date.now() * 1000 + (seqN++ % 1000);
const listeners = new Set();
let running = false, timer = null;
export const recentDone = [];          // 「✓ 送れました」の行（4秒だけ）
let onLogin = () => {};

export const onChange = (f) => listeners.add(f);
export const setOnLogin = (f) => { onLogin = f; };
function emit() { for (const f of listeners) { try { f(); } catch (e) { console.error(e); } } }

export const list = () => [...items.values()].sort((a, b) => a.seq - b.seq);
export const drafts = () => list().filter((i) => i.state === 'draft');
const SENDING_STATES = ['queued', 'sending', 'failed', 'waitLogin', 'waitWifi', 'waitNet'];
export const unsent = () => list().filter((i) => SENDING_STATES.includes(i.state));
export const get = (id) => items.get(id);
export const newId = () => (crypto.randomUUID ? crypto.randomUUID() : 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2));
const connIdOf = (it) => (it.destId || '').split(':')[0];
const isCellular = () => !!(navigator.connection && navigator.connection.type === 'cellular');

// 端末への保存。空きが足りないなどで保存できなくても、止めずに送るのは続ける（送り終えれば空きが戻る）。保存できたら true
async function keep(it) {
  if (items.get(it.id) !== it) return false;   // 待っているあいだに消された
  try { await db.put(it); it.saved = true; return true; }
  catch (e) { console.warn('端末に保存できませんでした', e); return false; }
}
async function forget(id) { try { await db.del(id); } catch (e) { console.warn('端末の保存から消せませんでした', e); } }

// 開いたとき: 端末に残っているものを読む。送っている途中・待っているあいだに閉じられたものは、送信待ちに戻して自動で送り始める（7-2・7-4）
// ログイン・Wi-Fi・電波の待ちは、送るときにもう一度見て決め直す。送りかけかもしれないものは、届いていないかを先に確かめる
const RESUME = ['queued', 'sending', 'waitLogin', 'waitWifi', 'waitNet'];
export async function init() {
  for (const it of await db.all()) {
    it.saved = true;
    if (it.state === 'queued' || it.state === 'sending') it.maybeSent = true;
    if (RESUME.includes(it.state)) { it.state = 'queued'; it.tries = 0; }
    items.set(it.id, it);
  }
  window.addEventListener('online', () => wake('waitNet'));
  if (navigator.connection && navigator.connection.addEventListener) navigator.connection.addEventListener('change', () => { if (!isCellular()) wake('waitWifi'); });
  emit();
}
export function start() { kick(); }

// 端末の保存から読み直した中身に替える（大きいものをメモリに抱えないため）
async function rehydrate(it) { try { const s = await db.get(it.id); if (s && s.blob) it.blob = s.blob; } catch {} }

// 撮りためる（連続モード・選んだもの）
export async function addDraft(it) {
  it.state = 'draft'; it.seq = it.seq || nextSeq(); it.tries = 0;
  items.set(it.id, it);
  emit();
  if (it.blobP && !it.blob) {
    try { it.blob = await it.blobP; it.size = it.blob.size; }
    catch (e) { items.delete(it.id); emit(); throw e; }
  }
  if (!items.has(it.id)) return;   // 待っているあいだに消された
  it.saving = true;
  const ok = await keep(it);
  if (ok) await rehydrate(it);
  it.saving = false;
  if (!ok && items.has(it.id) && it.state === 'draft') {
    // 選んだものはスマホに元があるので入れない。撮った写真はここにしか無いので、消さずに持っておいて知らせる
    if (it.source !== 'camera') { items.delete(it.id); emit(); throw new Error('端末に保存できませんでした'); }
    note('撮った写真を端末に保存できませんでした。ページを閉じる前に送ってください');
  }
  emit();
}
// あとから分かったこと（ぼやけの判定など）を保存し直す
export async function touch(it) { if (!it.saving && it.blob) await keep(it); emit(); }
export async function removeDraft(id) { items.delete(id); emit(); await forget(id); }

// 送信待ちに入れる（［送る］［3件を送る］）。★押した操作の中で呼ぶ（ログインが切れていたら、ここで窓を開く）
export function queue(its, dest) {
  const conn = connById(dest.conn);
  const S = settings();
  const saves = [];
  let unsaved = 0;
  for (const it of its) {
    it.destId = dest.id; it.destName = dest.name;
    if (!it.name) it.name = fileName(it.stamp, it.ext, dest.name, S.naming);
    it.state = 'queued'; it.tries = 0; it.lastError = ''; it.errCode = ''; it.seq = it.seq || nextSeq();
    beforeQueue(it);
    items.set(it.id, it);
    it.saving = true;
    saves.push((async () => {
      try { if (!it.blob && it.blobP) { it.blob = await it.blobP; it.size = it.blob.size; } }
      catch { it.saving = false; items.delete(it.id); emit(); return; }   // 撮影の失敗（知らせは撮る画面が出す）
      if (await keep(it)) await rehydrate(it);
      else if (!it.saved) unsaved++;   // 保存できなくても消さない。中身は持っているので、そのまま送る
      it.saving = false;
    })());
  }
  emit();
  const c = conn && connectorOf(conn);
  if (c && c.status(conn) === 'needsLogin') {
    c.connect(conn).then(() => { onLogin(conn); wake('waitLogin', conn.id); }).catch(() => {});
  }
  Promise.all(saves).then(() => {
    if (unsaved) note(`${unsaved}件を端末に保存できませんでした。送り終わるまで、ページを閉じないでください`);
    kick();
  });
}

async function kick() {
  if (running) return;
  running = true;
  try {
    for (;;) {
      const now = Date.now();
      const it = list().find((i) => i.state === 'queued' && !i.saving && !(i.nextAt > now));
      if (!it) break;
      try { await sendOne(it); }
      catch (e) { console.error(e); await fail(it, 'other', (e && e.message) || String(e)); }   // 思わぬ失敗でも、後ろを止めない
    }
  } finally { running = false; }
  clearTimeout(timer);
  const later = list().filter((i) => i.state === 'queued' && i.nextAt > Date.now());
  if (later.length) timer = setTimeout(kick, Math.max(50, Math.min(...later.map((i) => i.nextAt)) - Date.now() + 50));
}

async function sendOne(it) {
  const dest = destById(it.destId);
  const conn = connById(connIdOf(it));
  if (!conn) return fail(it, 'other', 'つなぎ先が外されています');
  const c = connectorOf(conn);
  if (c.status(conn) === 'needsLogin') { await waitLogin(conn.id); return; }
  const lim = settings().files.wifiOnlyMB;
  if (lim > 0 && it.size >= lim * MB && !it.forceNow && isCellular()) { it.state = 'waitWifi'; await keep(it); emit(); return; }
  it.state = 'sending'; it.progress = 0;
  await keep(it); emit();
  try {
    if (it.maybeSent && !it.upload && await c.exists(conn, it.id)) { await done(it); return; }   // もう届いていた
    let folder = dest ? dest.folder : (it.destId || '').split(':')[1];
    if (dest && dest.byMonth) folder = (await c.ensureChild(conn, folder, monthOf(it.capturedAt))).id;
    const blob = it.blob || ((await db.get(it.id)) || {}).blob;
    if (!blob) throw Object.assign(new Error('写真が端末に残っていません'), { kind: 'other' });
    await c.upload(conn, folder, blob, { id: it.id, name: it.name, type: it.type || blob.type }, {
      session: it.upload,
      setSession: async (s) => { it.upload = s || undefined; await keep(it); },
      progress: (n, t) => { it.progress = t ? n / t : 1; emit(); },
    });
    await done(it);
  } catch (e) { await onError(it, conn, c, e); }
}

async function done(it) {
  items.delete(it.id);
  await forget(it.id);
  const row = { id: it.id, name: it.name, destName: it.destName };
  recentDone.unshift(row);
  emit();
  setTimeout(() => { const i = recentDone.indexOf(row); if (i >= 0) { recentDone.splice(i, 1); emit(); } }, CONFIG.DONE_HIDE_MS);
}

async function onError(it, conn, c, e) {
  const kind = (e && e.kind) || 'other';
  it.tries = (it.tries || 0) + 1;
  it.lastError = (e && e.message) || String(e);
  if (kind === 'login') { await waitLogin(conn.id); return; }
  if (kind === 'net') {
    if (!it.upload) it.maybeSent = true;   // 届いたのに答えが返らなかったかもしれない
    if (it.tries <= CONFIG.RETRY_MS.length && navigator.onLine !== false) { it.state = 'queued'; it.nextAt = Date.now() + CONFIG.RETRY_MS[it.tries - 1]; }
    else it.state = 'waitNet';
  } else if (kind === 'nofolder') {
    if (!it.folderRetried) {
      it.folderRetried = true;
      try { mergeFolders(conn.id, await c.listFolders(conn)); } catch {}
      if (destById(it.destId)) { it.state = 'queued'; await keep(it); emit(); return; }
    }
    it.state = 'failed'; it.errCode = 'nofolder';
    it.lastError = `送り先のフォルダ「${it.destName}」が見つかりません`;
  } else {
    it.state = 'failed'; it.errCode = 'other';
  }
  await keep(it); emit();
}
async function fail(it, code, msg) { it.state = 'failed'; it.errCode = code; it.lastError = msg; await keep(it); emit(); }
async function waitLogin(connId) {
  for (const i of list()) if (connIdOf(i) === connId && (i.state === 'queued' || i.state === 'sending')) { i.state = 'waitLogin'; await keep(i); }
  emit();
}
// 待っているものを送信待ちに戻して送る
export async function wake(state, connId) {
  for (const i of list()) {
    if (i.state !== state || (connId && connIdOf(i) !== connId)) continue;
    i.state = 'queued'; i.nextAt = 0; if (state === 'waitNet') i.tries = 0;
    await keep(i);
  }
  emit(); kick();
}

/* ---- 画面のボタンから（★押した操作の中で呼ぶ） ---- */
function withLogin(connId, then) {
  const conn = connById(connId);
  if (!conn) return;
  const c = connectorOf(conn);
  if (c.status(conn) === 'needsLogin') {
    return c.connect(conn).then(() => { onLogin(conn); then(); }).catch((e) => note(e.message));
  }
  then();
}
export function retry(id) {
  const it = items.get(id);
  if (!it) return;
  withLogin(connIdOf(it), async () => { it.state = 'queued'; it.tries = 0; it.nextAt = 0; it.folderRetried = false; await keep(it); emit(); kick(); });
}
export function loginAndSend(connId) { withLogin(connId, () => wake('waitLogin', connId)); }
export async function sendNowOnCellular() {
  for (const i of list()) if (i.state === 'waitWifi') { i.forceNow = true; i.state = 'queued'; await keep(i); }
  emit(); kick();
}
export function sendWaitingNet() { wake('waitNet'); }
export async function toInbox(id) {
  const it = items.get(id);
  const ib = it && inboxOf(connIdOf(it));
  if (!ib) return;
  it.destId = ib.id; it.destName = ib.name; it.state = 'queued'; it.tries = 0; it.folderRetried = false;
  await keep(it); emit(); kick();
}
// 送れなかったもの・待っているものを、送らずに消す（ui/waiting.js から。確かめの窓は画面側で出す）。消せたら true。送っている最中・送り終えたものは消さない
export async function discard(id) {
  const it = items.get(id);
  if (!it || it.state === 'sending' || it.state === 'draft') return false;
  items.delete(id); emit(); await forget(id);
  return true;
}
export async function clearAll() { items.clear(); await db.clear(); emit(); }
export const busy = () => list().some((i) => i.saving || !i.saved);   // 端末に保存し終えていないものがあるか

/* ---- 画面に出す知らせ ---- */
export const notes = [];
export function note(text) {
  const n = { text };
  notes.unshift(n); emit();
  setTimeout(() => dropNote(n), 8000);
}
export function dropNote(n) { const i = notes.indexOf(n); if (i >= 0) { notes.splice(i, 1); emit(); } }
