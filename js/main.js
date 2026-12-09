// 起動・画面どうしのつなぎ（仕様書_製品.md 6-1）
import { CONFIG } from './config.js';
import { load, settings, onChange as onSettings, currentDest } from './settings.js';
import { askPersist, storageInfo } from './db.js';
import * as outbox from './outbox.js';
import { createCamera } from './camera/index.js';
import { connectorOf } from './connectors/index.js';
import { preloadGis } from './connectors/gdrive.js';
import { login, refreshConn, onSession } from './session.js';
import { $ } from './ui/common.js';
import { isApp } from './platform.js';
import * as capture from './ui/capture.js';
import { bindReview, renderBatch, refreshViewer } from './ui/review.js';
import { bindDests, renderDests, onDestChange } from './ui/dests.js';
import { bindSettings, openSettings, render as renderSettings, settingsOpen } from './ui/settings.js';
import { openSetup } from './ui/setup.js';
import { bindWaiting, renderWaiting } from './ui/waiting.js';

function renderAll() {
  renderDests();
  capture.renderAccount();
  capture.renderMode();
  capture.renderStrip();
  capture.renderQueue();
  renderBatch();
}

async function boot() {
  const S = load();
  preloadGis();
  $('ver').textContent = 'v' + CONFIG.VERSION;
  const camera = createCamera();
  capture.setup(camera, login);
  capture.bindCapture(openSettings);
  bindReview();
  bindDests();
  bindWaiting();
  bindSettings(openSetup);
  $('gear').onclick = openSettings;

  outbox.onChange(() => { capture.renderStrip(); capture.renderQueue(); renderBatch(); refreshViewer(); renderWaiting(); if (settingsOpen()) renderSettings(); });
  outbox.setOnLogin((conn) => { capture.renderAccount(); refreshConn(conn); });
  onSettings(() => { renderDests(); capture.renderAccount(); });
  onSession(renderAll);
  onDestChange(() => { capture.renderAccount(); renderBatch(); });

  renderAll();
  try { await outbox.init(); } catch (e) { outbox.note('端末の保存を開けませんでした: ' + ((e && e.message) || e)); }
  renderAll();
  if (!S.setupDone) openSetup();

  capture.startCamera();
  // ログインが生きているつなぎ先は、送り先をつなぎ先から読み直す
  for (const conn of S.connections) if (connectorOf(conn).status(conn) !== 'needsLogin') refreshConn(conn);
  outbox.start();
  setInterval(capture.renderAccount, 30 * 1000);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) capture.stopCamera();
    else if ($('review').hidden) capture.startCamera();
  });
  // 端末に保存し終える前に閉じようとしたら、ひと声かける（保存し終えたものは閉じても消えない）
  window.addEventListener('beforeunload', (ev) => {
    if (outbox.busy() || capture.isCapturing()) { ev.preventDefault(); ev.returnValue = ''; }
  });

  // 電波が無くても開けるように（sw.js）。https か localhost のときだけ。アプリは中に全部持っているので要らない
  if (!isApp && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  await askPersist();
  const info = await storageInfo();
  if (info.free != null && info.free < CONFIG.LOW_STORAGE) outbox.note('スマホの空きが少なくなっています。撮りためたものを送るか、空きを作ってください');
  window.__dcc = { settings, outbox, currentDest, isApp, camera };   // 試験と実機の確認用（中身を読むだけ）
}

boot();
