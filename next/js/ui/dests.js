// 送り先の並び・送る直前の選び直し・新しいフォルダ・ドライブで見る（仕様書_製品.md 8-4）
import { $, el } from './common.js';
import { settings, save, visibleDests, currentDest, setLastDest, connById, destById, newDest } from '../settings.js';
import { connectorOf } from '../connectors/index.js';
import * as outbox from '../outbox.js';
import { pushScreen, closeScreen } from './nav.js';

const listeners = new Set();
export const onDestChange = (f) => listeners.add(f);

export function selectDest(id) { setLastDest(id); renderDests(); for (const f of listeners) f(); }

function destButton(d, onclick) {
  const S = settings();
  const b = el('button', { type: 'button', class: 'dest', title: d.name, 'aria-pressed': String(d.id === (currentDest() || {}).id), onclick });
  b.append(d.name);
  if (S.connections.length > 1) { const c = connById(d.conn); b.append(el('small', { text: c ? c.name : '' })); }
  return b;
}

export function renderDests() {
  const box = $('dests');
  box.innerHTML = '';
  for (const d of visibleDests()) box.appendChild(destButton(d, () => selectDest(d.id)));
  if (settings().connections.length) box.appendChild(el('button', { type: 'button', class: 'dest add', text: '＋ 追加', title: '新しいフォルダを作る', onclick: () => openNewFolder() }));
  const sel = box.querySelector('[aria-pressed="true"]');
  if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest' });
  const cur = currentDest();
  for (const id of ['batchDest', 'reviewDest']) $(id).textContent = cur ? cur.name : '';
  // 「見る」は、選んでいる送り先のつなぎ先が開ける形のときだけ
  const conn = cur && connById(cur.conn);
  const c = conn && connectorOf(conn);
  $('openFolder').hidden = !(c && c.caps.openFolder);
  if (c) $('openFolder').textContent = c.type === 'gdrive' ? 'ドライブで見る' : '見る';
  if (!$('destSheet').hidden) renderDestList();
}

/* ---- 送る直前に選び直す ---- */
export function openDestSheet() { renderDestList(); $('destSheet').hidden = false; pushScreen('destSheet', hideDestSheet); }
function hideDestSheet() { $('destSheet').hidden = true; }
export function closeDestSheet() { if (!closeScreen('destSheet')) hideDestSheet(); }
function renderDestList() {
  const box = $('destList');
  box.innerHTML = '';
  for (const d of visibleDests()) box.appendChild(destButton(d, () => { selectDest(d.id); closeDestSheet(); }));
  box.appendChild(el('button', { type: 'button', class: 'dest add', text: '＋ 追加', onclick: () => { closeDestSheet(); openNewFolder(); } }));
}

/* ---- 新しいフォルダ ---- */
let nfConn = null, nfDone = null;
export function openNewFolder(connId, then) {
  const cur = currentDest();
  nfConn = connId || (cur && cur.conn) || (settings().connections[0] || {}).id;
  nfDone = then || null;
  const conn = connById(nfConn);
  $('nfWhere').textContent = settings().connections.length > 1 && conn
    ? `${conn.name} の「データ直行カメラ」の中に作って、送り先にします。` : '「データ直行カメラ」の中に作って、送り先にします。';
  $('nfName').value = ''; $('nfErr').textContent = ''; $('nfOk').disabled = false;
  $('newFolder').hidden = false;
  pushScreen('newFolder', hideNewFolder);
  setTimeout(() => $('nfName').focus(), 50);
}
function hideNewFolder() { $('newFolder').hidden = true; $('nfName').blur(); }
export function closeNewFolder() { if (!closeScreen('newFolder')) hideNewFolder(); }
function nameError(name) {
  if (!name) return 'フォルダの名前を入れてください';
  if (name.length > 30) return '30文字までにしてください';
  if (/[\\/]/.test(name)) return '「/」は使えません';
  return '';
}
// ★ボタンを押した処理の中で呼ぶ（ログインが切れていたら、ここでログインの窓を開く）
export function createFolderClicked() {
  const name = $('nfName').value.trim().replace(/\s+/g, ' ');
  const err = nameError(name);
  if (err) { $('nfErr').textContent = err; return; }
  const S = settings();
  const same = S.dests.find((d) => d.conn === nfConn && d.name === name);
  if (same) { same.hidden = false; save(); selectDest(same.id); closeNewFolder(); if (nfDone) nfDone(same); return; }
  const conn = connById(nfConn);
  const c = connectorOf(conn);
  $('nfOk').disabled = true; $('nfErr').textContent = '作っています…';
  c.connect(conn)
    .then(() => c.createFolder(conn, name))
    .then((f) => {
      save();   // 親フォルダの ID が変わったかもしれない
      let d = S.dests.find((x) => x.conn === conn.id && x.folder === f.id);
      if (!d) { d = newDest(conn.id, f.id, f.name); S.dests.push(d); S.destOrder.push(d.id); save(); }
      selectDest(d.id); closeNewFolder();
      if (nfDone) nfDone(d);
    })
    .catch((e) => { $('nfErr').textContent = 'フォルダを作れませんでした（' + ((e && e.message) || e) + '）'; })
    .finally(() => { $('nfOk').disabled = false; });
}

/* ---- 送り先のフォルダを開く ---- */
export function openFolderClicked() {
  const d = currentDest();
  const conn = d && connById(d.conn);
  if (!conn) return;
  const url = connectorOf(conn).folderUrl(conn, d.folder);
  if (url) window.open(url, '_blank'); else outbox.note('このつなぎ先は、ここから開けません');
}

export function bindDests() {
  $('openFolder').onclick = openFolderClicked;
  $('destClose').onclick = closeDestSheet;
  $('destSheet').addEventListener('click', (ev) => { if (ev.target === $('destSheet')) closeDestSheet(); });
  $('nfOk').onclick = createFolderClicked;
  $('nfCancel').onclick = closeNewFolder;
  $('nfName').addEventListener('input', () => { $('nfErr').textContent = ''; });
  $('nfName').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); createFolderClicked(); } });
  $('newFolder').addEventListener('click', (ev) => { if (ev.target === $('newFolder')) closeNewFolder(); });
}
export { destById };
