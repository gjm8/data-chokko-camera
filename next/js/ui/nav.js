// 戻る（仕様書_製品.md 8 節「戻る」）: 撮る画面がホーム。ほかの画面が開いているあいだは、履歴に「戻る用」を1つだけ積んでおき、
// Android の戻るキー（ブラウザの「戻る」）が押されたら、いちばん上の画面を閉じる。戻るキーでアプリから出てしまわないようにする
// ボタンで閉じたときは履歴を戻さない（すぐ次の画面を開いたときに履歴の順番がずれるのを防ぐため）。
// そのため、撮る画面に戻ったあとアプリを出るとき、戻るキーが1回余分に要ることがある
const stack = [];   // { id, close }
let armed = false;  // 「戻る用」を積んであるか

function arm() { if (!armed) { history.pushState({ dcc: 1 }, ''); armed = true; } }

// 画面を開いたら呼ぶ。close は「画面を隠すだけ」の関数
export function pushScreen(id, close) {
  if (!stack.some((s) => s.id === id)) stack.push({ id, close });
  arm();
}
// ［← 戻る］のボタンや、送ったあとなど、画面の中から閉じるとき
export function closeScreen(id) {
  const i = stack.map((s) => s.id).lastIndexOf(id);
  if (i < 0) return false;
  const [s] = stack.splice(i, 1);
  s.close();
  return true;
}
export const isOpen = (id) => stack.some((s) => s.id === id);

window.addEventListener('popstate', () => {
  armed = false;
  const s = stack.pop();
  if (s) s.close();
  if (stack.length) arm();
});
