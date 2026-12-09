// 画面の小道具
import { pushScreen, closeScreen, isOpen } from './nav.js';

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
