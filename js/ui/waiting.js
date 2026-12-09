// 送信をやめる（送らずに消す）。「送れませんでした」の［消す］と、ログイン・Wi-Fi・電波を待っているものの［やめる］から
// 待っているものが1件なら確かめの窓、2件以上なら一覧を出して、1件ずつでも、まとめてでも消せる
import { $, el, confirmBox } from './common.js';
import * as outbox from '../outbox.js';
import { fmtSize } from '../photo.js';
import { pushScreen, closeScreen, isOpen } from './nav.js';

const isShot = (it) => it.source === 'camera';
function restOf(its) {
  if (its.every(isShot)) return '撮った写真は、ほかに残っていません。';
  if (its.some(isShot)) return '撮った写真は、ほかに残っていません（選んだファイルの元は、スマホに残ります）。';
  return 'スマホにある元のファイルは消えません。';
}
export async function askDiscard(its) {
  const one = its.length === 1;
  const what = one ? `「${its[0].destName} / ${its[0].name}」` : `${its.length}件`;
  if (!await confirmBox(`${what}を、送らずに消しますか？${restOf(its)}`, one ? '消す' : `${its.length}件を消す`, true, '消さない')) return;   // 左は［消さない］（［やめる］だと、送るのをやめる意味と紛らわしい）
  let late = 0;   // 確かめの窓を出しているあいだに電波が戻るなどして、送り始めたもの
  for (const it of its) if (!await outbox.discard(it.id)) late++;
  if (late) outbox.note(`${late}件は、もう送り始めたか送り終えていたので、消していません`);
}

let filter = null;
const targets = () => (filter ? outbox.list().filter(filter) : []);
export function openWaiting(f) {
  filter = f;
  const its = targets();
  if (its.length === 1) { askDiscard(its); return; }
  if (!its.length) return;
  $('waitSheet').hidden = false;
  pushScreen('waitSheet', () => { $('waitSheet').hidden = true; });
  renderWaiting();
}
export function renderWaiting() {
  if (!isOpen('waitSheet')) return;
  const its = targets();
  if (!its.length) { closeScreen('waitSheet'); return; }   // 全部消した・送り始めた
  $('waitTitle').textContent = `送信を待っているもの ${its.length}件`;
  $('waitAll').textContent = its.length > 1 ? `${its.length}件とも消す` : '消す';
  $('waitList').replaceChildren(...its.map((it) => el('div', { class: 'wrow' },
    it.thumb || it.view ? el('img', { src: it.thumb || it.view, alt: '' }) : el('span', { class: 'ext', text: (it.ext || 'file').toUpperCase() }),
    el('div', { class: 'nm' }, `${it.destName} / ${it.name}`, el('small', { text: `${it.origName ? it.origName + ' ' : ''}${fmtSize(it.size)}` })),
    el('button', { type: 'button', class: 'mini', text: '消す', 'aria-label': it.name + 'を消す', onclick: () => askDiscard([it]) }))));
}
export function bindWaiting() {
  $('waitAll').onclick = () => askDiscard(targets());
  $('waitClose').onclick = () => closeScreen('waitSheet');
  $('waitSheet').addEventListener('click', (ev) => { if (ev.target === $('waitSheet')) closeScreen('waitSheet'); });
}
