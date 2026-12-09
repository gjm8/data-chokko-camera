// つなぎ先: Google ドライブ（Web と Android アプリ）。仕様書_製品.md 6-4・10 節
// アプリでは、ログインだけが違う: スマホの Google アカウントの許可を、Android 公式の仕組み（DriveAuth・app/java/DriveAuthPlugin.java）で窓を出さずに取る
// ログインは Google Identity Services のトークン方式（1時間の許可）・権限は drive.file だけ・親フォルダ「データ直行カメラ」
// パイロット版から変えた点: 必ず作るのは「未整理」だけ／通し番号を appProperties に付ける／5MB を超えるものは分けて送る（resumable）
import { CONFIG } from '../config.js';
import { LoginNeeded, NetError, NoFolder, OtherError } from './errors.js';
import { isApp, plugin } from '../platform.js';

const FOLDER = 'application/vnd.google-apps.folder';
const API = 'https://www.googleapis.com';
const tokKey = (conn) => 'dcc2.gdrive.' + conn.id;
const getTok = (conn) => { try { return JSON.parse(localStorage.getItem(tokKey(conn)) || 'null'); } catch { return null; } };
const setTok = (conn, t) => { try { localStorage.setItem(tokKey(conn), JSON.stringify(t)); } catch {} };
const clearTok = (conn) => { try { localStorage.removeItem(tokKey(conn)); } catch {} };
const valid = (t) => !!(t && t.access_token && t.expires_at - 60 * 1000 > Date.now());

/* ---- アプリのログイン ---- */
// 一度許可したか（したなら、あとは窓なしで取れる）。許可が取り消されたら false に戻す
const grantKey = (conn) => tokKey(conn) + '.granted';
const granted = (conn) => { try { return localStorage.getItem(grantKey(conn)) === '1'; } catch { return false; } };
const setGranted = (conn, v) => { try { v ? localStorage.setItem(grantKey(conn), '1') : localStorage.removeItem(grantKey(conn)); } catch {} };
// interactive: 窓が要るときに窓を出す（ボタンから）。false なら出さずに、要るなら LoginNeeded
async function appToken(conn, interactive) {
  const A = await plugin('DriveAuth');
  let r;
  try { r = await A.getToken({ interactive }); }
  catch (e) { throw new LoginNeeded('ログインできませんでした（' + ((e && e.message) || e) + '）'); }
  if (!r || !r.token) { setGranted(conn, false); throw new LoginNeeded(); }
  setTok(conn, { access_token: r.token, expires_at: Date.now() + 50 * 60 * 1000 });   // 残りの時間は返らないので、短めに見ておく（切れたら 401 で取り直す）
  setGranted(conn, true);
  return r.token;
}
async function accessToken(conn) {
  const t = getTok(conn);
  if (valid(t)) return t.access_token;
  if (isApp) return appToken(conn, false);
  throw new LoginNeeded();
}
const q = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

/* ---- ログイン ---- */
let client = null, pending = null;
function initGis() {
  if (client) return true;
  if (!(window.google && google.accounts && google.accounts.oauth2)) return false;
  client = google.accounts.oauth2.initTokenClient({
    client_id: CONFIG.CLIENT_ID,
    scope: CONFIG.SCOPE,
    callback: (resp) => {
      if (!pending) return;
      if (!resp || resp.error) return finish(new LoginNeeded('ログインできませんでした（' + (resp && resp.error) + '）'));
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, CONFIG.SCOPE)) return finish(new LoginNeeded('ドライブへの保存を許可してください（チェックを入れて続行）'));
      const t = { access_token: resp.access_token, expires_at: Date.now() + (Number(resp.expires_in) || 3600) * 1000 };
      setTok(pending.conn, t);
      finish(null, t.access_token);
    },
    error_callback: (err) => finish(new LoginNeeded(err && err.type === 'popup_failed_to_open'
      ? 'ログインの窓が開けませんでした。もう一度押してください' : 'ログインが終わりませんでした。もう一度押してください')),
  });
  return true;
}
function finish(err, tok) {
  const p = pending; pending = null;
  if (p) err ? p.rej(err) : p.res(tok);
}
// ログインの部品（Google Identity Services）を読む。電波なしで開いたときなど、読めなかったら、電波が戻ったとき・ログインを押したときに読み直す
let loading = false;
function loadGis() {
  if (loading || initGis()) return;
  loading = true;
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
  const end = () => { clearTimeout(t); loading = false; if (!initGis()) s.remove(); };
  const t = setTimeout(end, CONFIG.API_MS);
  s.onload = s.onerror = end;
  document.head.append(s);
}
// 押したときにすぐ窓を開けるように、起動時に呼んでおく
export function preloadGis() { if (isApp) return; loadGis(); window.addEventListener('online', loadGis); }

/* ---- 通信（時間切れつき）。答えを最後まで受け取ってから返す。切れた・時間切れは「つながらない」にする ---- */
const netError = (timedOut) => new NetError(timedOut ? '時間内に答えがありませんでした' : navigator.onLine === false ? '電波がありません' : 'つながりません');
// 短いやりとり
async function request(url, opts = {}) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), CONFIG.API_MS);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    return { status: r.status, ok: r.ok, headers: r.headers, text: await r.text() };
  } catch { throw netError(ac.signal.aborted); }
  finally { clearTimeout(t); }
}
// ファイルの中身を送る。大きさや回線の速さで時間が変わるので、全体の時間ではなく「進んでいるか」で見る（fetch では進み具合が分からないため XMLHttpRequest を使う）
function sendBody(url, { method, headers, body }) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest();
    let t = 0, timedOut = false;
    const watch = (ms) => { clearTimeout(t); t = setTimeout(() => { timedOut = true; x.abort(); }, ms); };
    x.open(method, url);
    for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => watch(e.loaded < e.total ? CONFIG.STALL_MS : CONFIG.REPLY_MS);
    x.upload.onload = () => watch(CONFIG.REPLY_MS);
    x.onload = () => { clearTimeout(t); res({ status: x.status, ok: x.status >= 200 && x.status < 300, headers: { get: (k) => x.getResponseHeader(k) }, text: x.responseText }); };
    x.onerror = x.onabort = () => { clearTimeout(t); rej(netError(timedOut)); };
    watch(CONFIG.STALL_MS);
    x.send(body);
  });
}
// 答えの中身を読む。途中で切れて読めないときも「つながらない」（届いたかもしれないので、次に通し番号で確かめる）
function parse(r) { try { return JSON.parse(r.text); } catch { throw new NetError('答えを最後まで受け取れませんでした'); } }

/* ---- Drive API ---- */
function check(conn, r) {
  if (r.status === 401) { clearTok(conn); throw new LoginNeeded(); }
  if (r.ok) return r.status === 204 ? null : parse(r);
  let msg = String(r.status), reason = '';
  try {
    const j = JSON.parse(r.text);
    msg += ' ' + ((j.error && j.error.message) || '');
    reason = (j.error && j.error.errors && j.error.errors[0] && j.error.errors[0].reason) || '';
  } catch {}
  if (reason === 'storageQuotaExceeded') throw new OtherError('Google ドライブの容量がいっぱいです');
  if (r.status >= 500 || r.status === 429 || /rateLimitExceeded/i.test(reason)) throw new NetError('相手が混んでいます（' + r.status + '）');
  if (r.status === 404) throw new ApiError(404, msg);
  throw new OtherError('理由: ' + msg);
}
// how.big: ファイルの中身を送る／how.raw: 答えをそのまま返す（失敗の見分けは呼んだ側でする）
async function api(conn, path, opts = {}, how = {}, again = false) {
  const tok = await accessToken(conn);
  const o = { ...opts, headers: { Authorization: 'Bearer ' + tok, ...(opts.headers || {}) } };
  const r = await (how.big ? sendBody : request)(API + path, o);
  if (r.status === 401 && isApp && !again) {
    // アプリ: 端末の控えのトークンが使えなくなっていた。捨てて、窓なしで取り直して1回だけやり直す
    clearTok(conn);
    try { await (await plugin('DriveAuth')).clearToken({ token: tok }); } catch {}
    return api(conn, path, opts, how, true);
  }
  return how.raw ? r : check(conn, r);
}
async function findFolder(conn, name, parentId) {
  const query = `name='${q(name)}' and mimeType='${FOLDER}' and trashed=false and '${parentId}' in parents`;
  const r = await api(conn, '/drive/v3/files?spaces=drive&pageSize=10&orderBy=createdTime&fields=files(id,name)&q=' + encodeURIComponent(query));
  return r.files && r.files.length ? r.files[0].id : null;
}
async function makeFolder(conn, name, parentId) {
  const r = await api(conn, '/drive/v3/files?fields=id', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }),
  });
  return r.id;
}
async function alive(conn, id) {
  if (!id) return false;
  try { const f = await api(conn, `/drive/v3/files/${encodeURIComponent(id)}?fields=id,trashed`); return !f.trashed; }
  catch (e) { if (e instanceof ApiError && e.status === 404) return false; throw e; }
}
// 親フォルダ「データ直行カメラ」: 覚えている ID → 名前で探す → 作る
async function ensureRoot(conn) {
  conn.state = conn.state || {};
  if (conn.state.root && await alive(conn, conn.state.root)) return conn.state.root;
  conn.state.root = (await findFolder(conn, CONFIG.ROOT_NAME, 'root')) || (await makeFolder(conn, CONFIG.ROOT_NAME, 'root'));
  return conn.state.root;
}
// 月ごとのフォルダの控え（送り先のフォルダ/名前 → フォルダ）。「フォルダが無い」と言われたら捨てて、次に探し直す・作り直す
const childCache = new Map();
function dropChild(folderId) { for (const [k, v] of childCache) if (v === folderId) childCache.delete(k); }
// 送る前に、フォルダがゴミ箱に入っていないかを確かめる。ゴミ箱に入れたフォルダへ送っても Google は「届いた」と答え、
// ファイルがゴミ箱の中に入ってしまうため（2026-12-09 本物で確かめた）。親がゴミ箱に入ったときも trashed になる
const aliveAt = new Map();
async function needAlive(conn, folderId) {
  if (Date.now() - (aliveAt.get(folderId) || 0) < CONFIG.ALIVE_MS) return;
  if (!await alive(conn, folderId)) { gone(folderId); throw new NoFolder(); }
  aliveAt.set(folderId, Date.now());
}
function gone(folderId) { aliveAt.delete(folderId); dropChild(folderId); }
// この通し番号のファイルが、もう届いていれば、その番号を返す（二重に上げないため。7-3）
async function findSent(conn, id) {
  const query = `appProperties has { key='dccId' and value='${q(id)}' } and trashed=false`;
  const r = await api(conn, '/drive/v3/files?spaces=drive&pageSize=1&fields=files(id)&q=' + encodeURIComponent(query));
  return r.files && r.files.length ? r.files[0].id : null;
}

/* ---- 送る ---- */
function multipart(meta, blob, type) {
  const boundary = 'dcc' + Math.random().toString(36).slice(2);
  return {
    boundary,
    body: new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, blob, `\r\n--${boundary}--`,
    ]),
  };
}
const nextOffset = (r) => { const rg = r.headers.get('Range'); return rg ? Number(rg.split('-')[1]) + 1 : 0; };

export const gdrive = {
  type: 'gdrive',
  label: 'Google ドライブ',
  caps: { createFolder: true, openFolder: true, needsGesture: true },

  // ★ボタンを押した処理の中で（await の前に）呼ぶこと。ログインの窓は押した操作からしか開けない
  connect(conn, opts = {}) {
    const t = getTok(conn);
    if (valid(t) && !opts.select) return Promise.resolve(t.access_token);
    if (isApp) return appToken(conn, true);   // アプリ: 要るときだけ、スマホの許可の画面が出る（アカウントの選び直しはスマホの画面で）
    if (!initGis()) {
      loadGis();
      return Promise.reject(new LoginNeeded(navigator.onLine === false ? '電波がありません。つながってから、もう一度押してください' : 'ログインの準備中です。少し待ってもう一度押してください'));
    }
    if (pending) return pending.promise;
    let res, rej;
    const promise = new Promise((a, b) => { res = a; rej = b; });
    pending = { conn, res, rej, promise };
    const o = { prompt: opts.select ? 'select_account' : '' };
    if (conn.account && !opts.select) o.login_hint = conn.account;
    client.requestAccessToken(o);
    return promise;
  },
  status(conn) {
    if (!valid(getTok(conn)) && !(isApp && granted(conn))) return 'needsLogin';   // アプリで一度許可していれば、窓なしで取れる
    return navigator.onLine === false ? 'offline' : 'ready';
  },
  async whoami(conn) {
    const r = await api(conn, '/drive/v3/about?fields=user(emailAddress)');
    return (r && r.user && r.user.emailAddress) || '';
  },
  // 送り先の一覧（親フォルダの直下のフォルダ。「未整理」が無ければ作る）
  async listFolders(conn) {
    const root = await ensureRoot(conn);
    const query = `'${root}' in parents and mimeType='${FOLDER}' and trashed=false`;
    const r = await api(conn, '/drive/v3/files?spaces=drive&pageSize=200&orderBy=createdTime&fields=files(id,name)&q=' + encodeURIComponent(query));
    const list = [];
    const seen = new Set();
    for (const f of r.files || []) if (!seen.has(f.name)) { seen.add(f.name); list.push({ id: f.id, name: f.name }); }
    if (!seen.has(CONFIG.INBOX)) list.unshift({ id: await makeFolder(conn, CONFIG.INBOX, root), name: CONFIG.INBOX });
    return list;
  },
  async createFolder(conn, name) {
    const root = await ensureRoot(conn);
    const id = (await findFolder(conn, name, root)) || (await makeFolder(conn, name, root));
    return { id, name };
  },
  // 月ごとのフォルダ（無ければ作る）
  async ensureChild(conn, folderId, name) {
    const key = folderId + '/' + name;
    if (childCache.has(key)) return { id: childCache.get(key) };
    await needAlive(conn, folderId);
    let id;
    try {
      id = await findFolder(conn, name, folderId);
      if (id && !await alive(conn, id)) id = null;   // 消した直後は、探すとまだ出てくることがある
      if (!id) id = await makeFolder(conn, name, folderId);
    } catch (e) { if (e instanceof ApiError && e.status === 404) { gone(folderId); throw new NoFolder(); } throw e; }
    aliveAt.set(id, Date.now());
    childCache.set(key, id);
    return { id };
  },
  // meta = {id（通し番号）, name, type}。hooks = { session: 前回の受付, setSession(s), progress(送った, 全部) }
  async upload(conn, folderId, blob, meta, hooks = {}) {
    const type = meta.type || blob.type || 'application/octet-stream';
    const fileMeta = { name: meta.name, parents: [folderId], mimeType: type, appProperties: { dccId: meta.id } };
    const total = blob.size;
    try { await needAlive(conn, folderId); }
    catch (e) { if (e instanceof NoFolder && hooks.session && hooks.setSession) await hooks.setSession(null); throw e; }   // 前の受付は、消されたフォルダ行きなので捨てる
    if (total <= CONFIG.SIMPLE_MAX) {
      const { boundary, body } = multipart(fileMeta, blob, type);
      try {
        const r = await api(conn, '/upload/drive/v3/files?uploadType=multipart&fields=id', {
          method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body,
        }, { big: true });
        if (hooks.progress) hooks.progress(total, total);
        return { remoteId: r.id };
      } catch (e) { if (e instanceof ApiError && e.status === 404) { gone(folderId); throw new NoFolder(); } throw e; }
    }
    // 分けて送る: 前回の受付があれば「どこまで届いたか」を聞いて続きから
    let url = hooks.session && hooks.session.url, offset = 0;
    if (url) {
      const r = await request(url, { method: 'PUT', headers: { 'Content-Range': `bytes */${total}` } });
      if (r.status === 200 || r.status === 201) return { remoteId: parse(r).id };
      if (r.status === 308) offset = nextOffset(r);
      else if (r.status >= 500 || r.status === 429) throw new NetError('相手が混んでいます（' + r.status + '）');   // 受付は残っているので、あとで聞き直す
      else {
        // 受付が切れていた。送り終えたあとに切れたのかもしれないので、新しい受付の前に通し番号で確かめる
        const sent = await findSent(conn, meta.id);
        if (sent) return { remoteId: sent };
        if (hooks.setSession) await hooks.setSession(null);
        url = null;
      }
    }
    if (!url) {
      const r = await api(conn, '/upload/drive/v3/files?uploadType=resumable&fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type, 'X-Upload-Content-Length': String(total) },
        body: JSON.stringify(fileMeta),
      }, { raw: true });
      if (r.status === 404) { gone(folderId); throw new NoFolder(); }
      if (!r.ok) check(conn, r);
      url = r.headers.get('Location');
      if (!url) throw new OtherError('分けて送る受付ができませんでした');
      if (hooks.setSession) await hooks.setSession({ url, total });
      offset = 0;
    }
    let stuck = 0;
    while (offset < total) {
      const end = Math.min(total, offset + CONFIG.CHUNK);
      const r = await sendBody(url, { method: 'PUT', headers: { 'Content-Range': `bytes ${offset}-${end - 1}/${total}` }, body: blob.slice(offset, end) });
      if (r.status === 308) {
        const n = nextOffset(r);
        stuck = n > offset ? 0 : stuck + 1;
        if (stuck >= 3) throw new NetError('送っても届いていません');
        offset = n;
        if (hooks.progress) hooks.progress(offset, total);
        continue;
      }
      if (r.status === 200 || r.status === 201) {
        const id = parse(r).id;
        if (hooks.progress) hooks.progress(total, total);
        return { remoteId: id };
      }
      if (r.status === 404 || r.status === 410) { if (hooks.setSession) await hooks.setSession(null); throw new NetError('受付が切れました。最初から送り直します'); }
      if (r.status >= 500) throw new NetError('相手が混んでいます（' + r.status + '）');
      check(conn, r);
    }
    throw new NetError('送り終わりを確かめられませんでした');
  },
  // この通し番号のファイルが、もう届いていないか（二重に上げないため。7-3）
  async exists(conn, id) { return !!(await findSent(conn, id)); },
  folderUrl(conn, folderId) { return 'https://drive.google.com/drive/folders/' + encodeURIComponent(folderId); },
  disconnect(conn) {
    const t = getTok(conn);
    try { if (!isApp && valid(t) && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(t.access_token, () => {}); } catch {}
    clearTok(conn); setGranted(conn, false);
  },
};
