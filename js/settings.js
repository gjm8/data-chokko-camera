// 設定の読み書き・パイロット版からの引き継ぎ（仕様書_製品.md 6-2）
import { CONFIG, defaults } from './config.js';

const KEY = 'dcc2.settings';
const NO_PILOT = 'dcc2.noPilot';   // 「全部消す」をした印。前のバージョンの設定（dcc.*）は残っているので、印が無いと開き直したときに戻ってしまう
let S = null;
const listeners = new Set();

const read = (k) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

export function load() {
  const saved = read(KEY);
  S = Object.assign(defaults(), saved || {});
  S.files = Object.assign(defaults().files, (saved && saved.files) || {});
  if (!saved && !read(NO_PILOT) && migrateFromPilot()) return S;
  return S;
}
export const settings = () => S;
export function save() { write(KEY, S); for (const f of listeners) f(S); }
export function onChange(f) { listeners.add(f); }

// パイロット版の設定（dcc.*）を読んで、新しい形に直す。パイロット版のキーは消さない
function migrateFromPilot() {
  const folders = read('dcc.folders');
  if (!folders || !folders.root) return false;
  const conn = { id: 'c1', type: 'gdrive', name: 'Google ドライブ', account: read('dcc.email') || '', state: { root: folders.root } };
  S.connections = [conn];
  const sub = folders.sub || {};
  const custom = read('dcc.custom') || [];
  const names = [...CONFIG.PILOT_DESTS, ...custom, ...Object.keys(sub)];
  const seen = new Set();
  for (const n of names) {
    if (seen.has(n) || !sub[n]) continue;
    seen.add(n);
    S.dests.push(newDest(conn.id, sub[n], n));
  }
  S.destOrder = S.dests.map((d) => d.id);
  const lastName = read('dcc.dest');
  const last = S.dests.find((d) => d.name === lastName) || S.dests.find((d) => d.name === CONFIG.INBOX);
  S.lastDest = last ? last.id : null;
  S.mode = read('dcc.mode') === 'burst' ? 'burst' : 'single';
  S.template = 'pilot';
  S.setupDone = true;
  const tok = read('dcc.token');
  if (tok && tok.access_token) write('dcc2.gdrive.' + conn.id, tok);
  save();
  return true;
}

export function newDest(connId, folderId, name) {
  return { id: `${connId}:${folderId}`, conn: connId, folder: folderId, name, hidden: false, byMonth: false };
}

// 並び順どおりの送り先（隠したものも含む）
export function orderedDests() {
  const byId = new Map(S.dests.map((d) => [d.id, d]));
  const out = [];
  for (const id of S.destOrder) if (byId.has(id)) { out.push(byId.get(id)); byId.delete(id); }
  return out.concat([...byId.values()]);
}
export const visibleDests = () => orderedDests().filter((d) => !d.hidden);
export const connById = (id) => S.connections.find((c) => c.id === id) || null;
export const destById = (id) => S.dests.find((d) => d.id === id) || null;
export function inboxOf(connId) {
  return S.dests.find((d) => d.conn === connId && d.name === CONFIG.INBOX) || S.dests.find((d) => d.conn === connId) || null;
}
export function currentDest() {
  const d = destById(S.lastDest);
  if (d) return d;
  const first = S.connections[0] && inboxOf(S.connections[0].id);
  return first || visibleDests()[0] || null;
}
export function setLastDest(id) { S.lastDest = id; save(); }

// つなぎ先から読んだフォルダの一覧で送り先を合わせる（一覧が正。端末側は並び・隠す・月ごとだけ持つ）
export function mergeFolders(connId, folders) {
  const keep = new Map(S.dests.filter((d) => d.conn === connId).map((d) => [d.folder, d]));
  const others = S.dests.filter((d) => d.conn !== connId);
  const mine = folders.map((f) => {
    const old = keep.get(f.id);
    return old ? Object.assign(old, { name: f.name }) : newDest(connId, f.id, f.name);
  });
  S.dests = others.concat(mine);
  for (const d of mine) if (!S.destOrder.includes(d.id)) S.destOrder.push(d.id);
  S.destOrder = S.destOrder.filter((id) => S.dests.some((d) => d.id === id));
  if (!destById(S.lastDest)) { const ib = inboxOf(connId); S.lastDest = ib ? ib.id : (S.dests[0] && S.dests[0].id) || null; }
  save();
}

export function removeConnection(connId) {
  S.connections = S.connections.filter((c) => c.id !== connId);
  S.dests = S.dests.filter((d) => d.conn !== connId);
  S.destOrder = S.destOrder.filter((id) => S.dests.some((d) => d.id === id));
  if (!destById(S.lastDest)) S.lastDest = (S.dests[0] && S.dests[0].id) || null;
  try { localStorage.removeItem('dcc2.gdrive.' + connId); } catch {}
  save();
}
export function nextConnId() {
  let i = 1;
  while (S.connections.some((c) => c.id === 'c' + i)) i++;
  return 'c' + i;
}

// このアプリの設定を全部消す（パイロット版のキーは残す＝パイロット版が動き続けるため）
export function resetAll() {
  for (const c of S.connections) { try { localStorage.removeItem('dcc2.gdrive.' + c.id); } catch {} }
  try { localStorage.removeItem(KEY); } catch {}
  write(NO_PILOT, 1);
  S = defaults();
  for (const f of listeners) f(S);
}
