// 端末への保存（IndexedDB・データベース名 dcc・入れ物 items。仕様書_製品.md 6-3）
const DB = 'dcc', STORE = 'items';
let dbp = null;

function open() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const q = indexedDB.open(DB, 1);
      q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains(STORE)) q.result.createObjectStore(STORE, { keyPath: 'id' }); };
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  }
  return dbp;
}
function run(mode, fn) {
  return open().then((db) => new Promise((res, rej) => {
    const tx = db.transaction(STORE, mode);
    const r = fn(tx.objectStore(STORE));
    tx.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error || new Error('保存できませんでした'));
  }));
}

// 保存する形（画面だけで使う値は入れない）
const KEEP = ['id', 'seq', 'blob', 'thumb', 'view', 'name', 'stamp', 'ext', 'type', 'size', 'source', 'capturedAt',
  'destId', 'destName', 'state', 'tries', 'lastError', 'errCode', 'blur', 'upload', 'maybeSent', 'forceNow', 'origName', 'duration'];
const pack = (it) => { const o = {}; for (const k of KEEP) if (it[k] !== undefined) o[k] = it[k]; return o; };

export const db = {
  put: (it) => run('readwrite', (s) => s.put(pack(it))),
  get: (id) => run('readonly', (s) => s.get(id)),
  all: () => run('readonly', (s) => s.getAll()),
  del: (id) => run('readwrite', (s) => s.delete(id)),
  clear: () => run('readwrite', (s) => s.clear()),
};

// ブラウザに「この保存を勝手に消さないで」と頼む・使える量を見る
export async function storageInfo() {
  try {
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
    const e = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null;
    return { persisted, usage: e ? e.usage : null, quota: e ? e.quota : null, free: e ? e.quota - e.usage : null };
  } catch { return { persisted: null, usage: null, quota: null, free: null }; }
}
export async function askPersist() {
  try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch {}
  return false;
}
