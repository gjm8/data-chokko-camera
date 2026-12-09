// はじめての設定（仕様書_製品.md 8-2）: ひな形を選ぶ → つなぎ先をつなぐ → 送り先ができた状態で撮る画面へ
import { $, el } from './common.js';
import { settings, save, mergeFolders, nextConnId } from '../settings.js';
import { connectorTypes } from '../connectors/index.js';
import { TEMPLATES, templateById } from '../templates.js';
import { sessionChanged } from '../session.js';

let tpl = null;
export const setupOpen = () => !$('setup').hidden;
export function openSetup() { tpl = settings().template && settings().template !== 'pilot' ? settings().template : null; $('setup').hidden = false; step1(); }
function close() { $('setup').hidden = true; sessionChanged(); }

function step1() {
  const page = $('setup');
  page.innerHTML = '';
  page.append(el('h1', { text: 'データ直行カメラ' }),
    el('p', { class: 'note', text: '撮った紙や保存してあるファイルを、あなたの Google ドライブへそのまま届けるカメラです。' }),
    el('h2', { text: '何に使いますか（あとから変えられます）' }));
  for (const t of TEMPLATES) {
    page.append(el('button', { type: 'button', class: 'tpl', 'aria-pressed': String(tpl === t.id), onclick: () => { tpl = t.id; step1(); } },
      el('b', { text: t.name }), el('span', { text: `${t.dests.join('・')}　${t.note}` })));
  }
  page.append(el('button', { type: 'button', class: 'btn wide', text: '次へ', disabled: !tpl, onclick: step2 }));
  if (settings().setupDone) page.append(el('button', { type: 'button', class: 'btn sub wide', text: 'やめる', onclick: close }));
}

function step2() {
  const S = settings();
  const page = $('setup');
  page.innerHTML = '';
  const t = templateById(tpl);
  const type = connectorTypes()[0];
  const existing = S.connections.find((c) => c.type === type.type);
  const err = el('p', { class: 'note', style: 'color:#fca5a5' });
  page.append(el('h1', { text: 'つなぎ先' }),
    el('p', { class: 'note', text: `写真を送る先とつなぎます。いまは Google ドライブだけです。ドライブに「データ直行カメラ」フォルダを作り、その中に ${t.dests.join('・')} を用意します。` }),
    el('p', { class: 'note', text: '「このアプリは Google で確認されていません」と出たら［続行］、次の画面ではチェックを入れて［続行］を押してください（テスト中のアプリのため）。' }));
  const btn = el('button', { type: 'button', class: 'btn wide', text: existing ? `${existing.account || 'Google ドライブ'} を使う` : 'Google ドライブとつなぐ' });
  // 途中で失敗して［もう一度つなぐ］を押しても、同じつなぎ先を使う（押すたびに作ると、同じアカウントのつなぎ先が増えるため）
  const conn = existing || { id: nextConnId(), type: type.type, name: type.label, account: '', state: {} };
  // ★押した処理の中でつなぐ（ログインの窓）
  btn.onclick = () => {
    btn.disabled = true; btn.textContent = 'つないでいます…'; err.textContent = '';
    type.connect(conn)
      .then(async () => {
        if (!conn.account && type.whoami) conn.account = await type.whoami(conn);
        if (!S.connections.includes(conn)) S.connections.push(conn);
        save();
        let folders = await type.listFolders(conn);
        for (const name of t.dests) if (!folders.some((f) => f.name === name)) folders.push(await type.createFolder(conn, name));
        mergeFolders(conn.id, folders);
        // ひな形の並びを先頭に・月ごと
        const ids = t.dests.map((n) => S.dests.find((d) => d.conn === conn.id && d.name === n)).filter(Boolean);
        for (const d of ids) d.byMonth = t.byMonth.includes(d.name);
        S.destOrder = [...ids.map((d) => d.id), ...S.destOrder.filter((id) => !ids.some((d) => d.id === id))];
        S.lastDest = ids[0] ? ids[0].id : S.lastDest;
        S.template = t.id; S.setupDone = true;
        save();
        step3();
      })
      .catch((e) => { err.textContent = (e && e.message) || String(e); btn.disabled = false; btn.textContent = 'もう一度つなぐ'; });
  };
  page.append(btn, err, el('button', { type: 'button', class: 'btn sub wide', text: '戻る', onclick: step1 }));
}

function step3() {
  const S = settings();
  const page = $('setup');
  page.innerHTML = '';
  page.append(el('h1', { text: '準備ができました' }),
    el('p', { class: 'note', text: '送り先: ' + S.dests.filter((d) => !d.hidden).map((d) => d.name + (d.byMonth ? '（月ごと）' : '')).join('・') }),
    el('p', { class: 'note', text: '送り先は、撮る画面の［＋ 追加］や、左上の ⚙（設定）で足したり並べ替えたりできます。' }),
    el('button', { type: 'button', class: 'btn wide', text: '撮りはじめる', onclick: close }));
}
