// アプリ（Android）か Web かを見分ける（仕様書_製品.md 10 節）。アプリのときだけ、スマホ本来の部品（プラグイン）を読む
// Web では何も読まない（vendor/capacitor-core.js はアプリのときだけ使う）
export const isApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

let core = null;
const cache = new Map();
// 名前の部品（CameraPreview・DriveAuth）を返す。試験では window.Capacitor.Plugins に偽物を入れておける
export async function plugin(name) {
  if (!isApp) return null;
  if (cache.has(name)) return cache.get(name);
  const ready = window.Capacitor.Plugins && window.Capacitor.Plugins[name];
  let p = ready;
  if (!p) { core = core || await import('./vendor/capacitor-core.js'); p = core.registerPlugin(name); }
  cache.set(name, p);
  return p;
}
// 端末の中のファイルの住所を、ページから読める住所に直す
export const fileUrl = (path) => window.Capacitor.convertFileSrc(path);
