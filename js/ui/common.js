// 画面の小道具
import { pushScreen, closeScreen, isOpen } from './nav.js';
import { isApp } from '../platform.js';

// 押した感じ（2026-12-09 社長「グイッと押した感」）: 押しているあいだ、ボタンを縮めて暗くする（index.html の .press）。
// 軽く触れただけでも見えるよう、少なくとも 0.15 秒は出す。アプリでは、大事なボタン（撮る・送る・消す）を押したときに短く震える
const BUZZ = '#shutter, #send, #batchSend, #viewDel, #grid .del, #cfYes, #waitAll, .wrow .mini, #queue li button';
let pressed = null, since = 0;
function release() {
  const b = pressed;
  if (!b) return;
  pressed = null;
  setTimeout(() => b.classList.remove('press'), Math.max(0, 150 - (performance.now() - since)));
}
document.addEventListener('pointerdown', (e) => {
  const b = e.target.closest && e.target.closest('button');
  if (!b || b.disabled) return;
  release();
  pressed = b; since = performance.now();
  b.classList.add('press');
  if (isApp && navigator.vibrate && b.matches(BUZZ)) { try { navigator.vibrate(15); } catch {} }
}, true);
for (const t of ['pointerup', 'pointercancel']) document.addEventListener(t, release, true);

export const $ = (id) => document.getElementById(id);

// 要素を作る: el('button', { class: 'mini', text: '上へ', onclick }, 子…)
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e[k] = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') e[k] = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c);
  return e;
}

// 確かめの窓。はいなら true。戻るキーは左のボタン（no）と同じ
export function confirmBox(text, yes = 'はい', danger = true, no = 'やめる') {
  if (isOpen('confirm')) return Promise.resolve(false);
  return new Promise((res) => {
    let answer = false;
    $('cfText').textContent = text;
    $('cfYes').textContent = yes;
    $('cfNo').textContent = no;
    $('cfYes').className = 'btn' + (danger ? ' danger' : '');
    $('confirm').hidden = false;
    pushScreen('confirm', () => { $('confirm').hidden = true; $('cfYes').onclick = $('cfNo').onclick = null; res(answer); });
    $('cfYes').onclick = () => { answer = true; closeScreen('confirm'); };
    $('cfNo').onclick = () => closeScreen('confirm');
  });
}
