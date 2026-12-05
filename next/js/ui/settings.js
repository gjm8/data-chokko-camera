// 設定の画面（撮る画面の左上の歯車から。仕様書_製品.md 8-1）
import { $, el, confirmBox } from './common.js';
import { CONFIG } from '../config.js';
import { settings, save, orderedDests, connById, removeConnection, nextConnId, mergeFolders, resetAll } from '../settings.js';
import { connectorOf, connectorTypes } from '../connectors/index.js';
import { storageInfo } from '../db.js';
import * as outbox from '../outbox.js';
import { login, refreshConn, sessionChanged } from '../session.js';
import { fmtSize, stampOf } from '../photo.js';
import { openNewFolder } from './dests.js';
import { renderMode } from './capture.js';
import { pushScreen, closeScreen } from './nav.js';

let openSetup = () => {};
export function bindSettings(setupFn) { openSetup = setupFn; }
export const settingsOpen = () => !$('settings').hidden;
export function openSettings() { $('settings').hidden = false; pushScreen('settings', hideSettings); render(); }
function hideSettings() { $('settings').hidden = true; sessionChanged(); }
export function closeSettings() { if (!closeScreen('settings')) hideSettings(); }

const unsentOf = (connId) => outbox.list().filter((i) => (i.destId || '').startsWith(connId + ':') && i.state !== 'draft');

function section(title, ...kids) { return [el('h2', { text: title }), ...kids]; }
function item(cls, name, sub, ...btns) {
  return el('div', { class: 'item' + (cls ? ' ' + cls : '') }, el('div', { class: 'nm' }, name, sub ? el('small', { text: sub }) : null), ...btns);
}
const mini = (text, onclick, extra = {}) => el('button', { type: 'button', class: 'mini' + (extra.on ? ' on' : ''), text, onclick, disabled: extra.disabled, 'aria-label': extra.label });

export async function render() {
  if (!settingsOpen()) return;
  const S = settings();
  const page = $('settings');
  const scroll = page.scrollTop;
  page.innerHTML = '';
  page.append(el('h1', {}, el('button', { type: 'button', class: 'backBtn', text: '← 戻る', onclick: closeSettings }), '設定'));

  // つなぎ先
  const conns = el('div', { class: 'box' });
  for (const conn of S.connections) {
    const st = connectorOf(conn).status(conn);
    const stText = st === 'ready' ? 'つながっています' : st === 'offline' ? '電波がありません' : 'ログインが要ります';
    conns.append(item('', conn.name, `${conn.account ? conn.account + '・' : ''}${stText}`,
      mini('つなぎ直す', () => login(conn).then(render)),
      mini('外す', () => disconnect(conn))));
  }
  if (!S.connections.length) conns.append(item('', 'まだありません', ''));
  page.append(...section('つなぎ先', conns, el('button', { type: 'button', class: 'btn sub wide', text: '＋ つなぎ先を足す（Google ドライブ）', onclick: addConnection })));

  // 送り先
  const list = orderedDests();
  const dbox = el('div', { class: 'box' });
  list.forEach((d, i) => {
    const conn = connById(d.conn);
    const sub = S.connections.length > 1 && conn ? conn.name : '';   // 月ごとかどうかはボタンの色で分かる
    dbox.append(item(d.hidden ? 'off' : '', d.name, sub,
      mini('↑', () => move(d.id, -1), { disabled: i === 0, label: d.name + 'を上へ' }),
      mini('↓', () => move(d.id, 1), { disabled: i === list.length - 1, label: d.name + 'を下へ' }),
      mini('月ごと', () => { d.byMonth = !d.byMonth; save(); render(); }, { on: d.byMonth }),
      mini(d.hidden ? '出す' : '隠す', () => { d.hidden = !d.hidden; save(); render(); })));
  });
  if (!list.length) dbox.append(item('', 'まだありません', ''));
  page.append(...section('送り先', dbox,
    el('p', { class: 'note', text: '隠した送り先は撮る画面に出ません（フォルダは消えません）。「月ごと」を入れると、送り先の中に「2026-12」のような月のフォルダを作って入れます。' }),
    el('div', { class: 'row', style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
      el('button', { type: 'button', class: 'btn sub', text: '＋ フォルダを足す', disabled: !S.connections.length, onclick: () => openNewFolder(null, () => render()) }),
      el('button', { type: 'button', class: 'btn sub', text: 'フォルダを読み直す', disabled: !S.connections.length, onclick: reloadFolders }))));

  // 撮り方
  const mode = el('select', { 'aria-label': 'はじめのモード', onchange: (ev) => { S.mode = ev.target.value; save(); renderMode(); } },
    el('option', { value: 'single', text: '1枚ずつ', selected: S.mode === 'single' }),
    el('option', { value: 'burst', text: '連続', selected: S.mode === 'burst' }));
  page.append(...section('撮り方', el('div', { class: 'box' },
    item('', '撮るときのモード', '撮る画面の左下でも切り替えられます', mode),
    checkItem('ピンぼけのお知らせ', 'ぼやけた写真に「ピンぼけかも」と出す', S.blurWarn, (v) => { S.blurWarn = v; save(); }))));

  // ファイル名
  const ex = stampOf(new Date());
  page.append(...section('ファイル名', el('div', { class: 'box' },
    radioItem('naming', 'datetime', '日付＋時刻', `${ex}.jpg`, S.naming === 'datetime', () => { S.naming = 'datetime'; save(); }),
    radioItem('naming', 'dest_datetime', '送り先＋日付＋時刻', `未整理_${ex}.jpg`, S.naming === 'dest_datetime', () => { S.naming = 'dest_datetime'; save(); }))));

  // 送るファイル（K8）
  const types = [['image', '画像'], ['video', '動画'], ['audio', '音声']];
  const maxSel = el('select', { 'aria-label': '1つの上限', onchange: (ev) => { S.files.maxMB = Number(ev.target.value); save(); } },
    ...[[10, '10MB'], [50, '50MB'], [100, '100MB'], [500, '500MB'], [1024, '1GB'], [0, '上限なし']].map(([v, t]) => el('option', { value: v, text: t, selected: S.files.maxMB === v })));
  const wifiSel = el('select', { 'aria-label': 'Wi-Fi のときだけ送る大きさ', onchange: (ev) => { S.files.wifiOnlyMB = Number(ev.target.value); save(); } },
    ...[[0, '切る（いつでも送る）'], [5, '5MB 以上'], [20, '20MB 以上'], [100, '100MB 以上']].map(([v, t]) => el('option', { value: v, text: t, selected: S.files.wifiOnlyMB === v })));
  const tbox = el('div', { class: 'box' },
    ...types.map(([k, t]) => checkItem(`${t}を選べる`, '', S.files.types.includes(k), (v, input) => {
      const next = v ? [...new Set([...S.files.types, k])] : S.files.types.filter((x) => x !== k);
      if (!next.length) { input.checked = true; outbox.note('1つは選んでください'); return; }
      S.files.types = types.map(([x]) => x).filter((x) => next.includes(x)); save();
    })),
    item('', '1つの上限', 'これより大きいものは入れません', maxSel),
    item('', 'Wi-Fi のときだけ送る', 'モバイル回線のあいだは、この大きさ以上を待たせます', wifiSel));
  page.append(...section('送るファイル（右下の［ファイルから送る］）', tbox,
    el('p', { class: 'note', text: 'Android の Chrome は Wi-Fi かどうかを見分けられます。見分けられない機種では、待たずに送ります。' })));

  // この端末
  const info = await storageInfo();
  const drafts = outbox.drafts().length, unsent = outbox.unsent().length;
  page.append(...section('この端末', el('div', { class: 'box' },
    item('', '送っていないもの', `送信待ち ${unsent} 件・撮りためた ${drafts} 件`),
    item('', '使っている保存の量', info.usage != null ? `${fmtSize(info.usage)}（空き ${fmtSize(info.free)}）` : '分かりません'),
    item('', '保存を勝手に消さない頼み', info.persisted ? '受け付けられています' : 'まだ受け付けられていません'),
    item('', 'バージョン', 'v' + CONFIG.VERSION))));

  // やり直し
  page.append(...section('やり直し', el('div', { style: 'display:grid;gap:10px' },
    el('button', { type: 'button', class: 'btn sub', text: 'はじめての設定をもう一度', onclick: () => { closeSettings(); openSetup(); } }),
    el('button', { type: 'button', class: 'btn danger', text: 'このアプリの設定を全部消す', onclick: wipe }))));
  page.scrollTop = scroll;
}

function checkItem(name, sub, checked, onchange) {
  const input = el('input', { type: 'checkbox', checked, onchange: (ev) => onchange(ev.target.checked, ev.target) });
  return el('label', { class: 'item' }, el('div', { class: 'nm' }, name, sub ? el('small', { text: sub }) : null), input);
}
function radioItem(group, value, name, sub, checked, onchange) {
  const input = el('input', { type: 'radio', name: group, value, checked, onchange });
  return el('label', { class: 'item' }, el('div', { class: 'nm' }, name, el('small', { text: sub })), input);
}

function move(id, d) {
  const S = settings();
  const order = orderedDests().map((x) => x.id);
  const i = order.indexOf(id), j = i + d;
  if (i < 0 || j < 0 || j >= order.length) return;
  [order[i], order[j]] = [order[j], order[i]];
  S.destOrder = order; save(); render();
}
async function reloadFolders() {
  for (const conn of settings().connections) {
    if (connectorOf(conn).status(conn) === 'needsLogin') { outbox.note(`${conn.name} はログインが要ります（［つなぎ直す］）`); continue; }
    await refreshConn(conn);
  }
  render();
}
async function disconnect(conn) {
  const n = unsentOf(conn.id).length;
  if (n) { outbox.note(`送っていないものが ${n} 件あるので外せません。送ってからにしてください`); return; }
  if (!await confirmBox(`${conn.name}（${conn.account || ''}）を外しますか？ドライブのフォルダと写真は消えません。`, '外す')) return;
  connectorOf(conn).disconnect(conn);
  removeConnection(conn.id);
  render();
}
// ★押した処理の中で呼ぶ（ログインの窓）
function addConnection() {
  const S = settings();
  const type = connectorTypes()[0];   // ①では Google ドライブだけ
  const conn = { id: nextConnId(), type: type.type, name: type.label, account: '', state: {} };
  type.connect(conn, { select: true })
    .then(async () => {
      const email = type.whoami ? await type.whoami(conn) : '';
      if (S.connections.some((c) => c.type === conn.type && c.account && c.account === email)) {
        try { localStorage.removeItem('dcc2.gdrive.' + conn.id); } catch {}
        outbox.note('そのアカウントは、もうつないであります'); return;
      }
      conn.account = email;
      if (S.connections.some((c) => c.type === conn.type)) conn.name = `${type.label}（${email}）`;
      S.connections.push(conn); save();
      mergeFolders(conn.id, await type.listFolders(conn));
      sessionChanged(); render();
    })
    .catch((e) => outbox.note(e.message));
}
async function wipe() {
  const n = outbox.unsent().length;
  if (n) { outbox.note(`送っていないものが ${n} 件あるので消せません。送ってからにしてください`); return; }
  const d = outbox.drafts().length;
  const msg = 'このアプリの設定（つなぎ先・送り先・ログイン）を全部消しますか？ドライブのフォルダと写真は消えません。' + (d ? `撮りためた ${d} 件も消えます。` : '');
  if (!await confirmBox(msg, '全部消す')) return;
  for (const c of settings().connections) connectorOf(c).disconnect(c);
  await outbox.clearAll();
  resetAll();
  closeSettings();
  openSetup();
}
