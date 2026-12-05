// ログインとログインのあと（メールアドレスを覚える・送り先をつなぎ先から読み直す）
import { save, mergeFolders } from './settings.js';
import { connectorOf } from './connectors/index.js';
import * as outbox from './outbox.js';

const listeners = new Set();
export const onSession = (f) => listeners.add(f);
const emit = () => { for (const f of listeners) f(); };

export async function refreshConn(conn) {
  const c = connectorOf(conn);
  try {
    if (!conn.account && c.whoami) { conn.account = await c.whoami(conn); save(); }
    mergeFolders(conn.id, await c.listFolders(conn));
  } catch (e) {
    if (!(e && e.kind === 'login')) outbox.note('送り先を読めませんでした: ' + ((e && e.message) || e));
  }
  emit();
}

// ★ボタンを押した処理の中で呼ぶ（await の前に connect を呼ぶため）
export function login(conn, noteEl) {
  if (noteEl) noteEl.textContent = '';
  return connectorOf(conn).connect(conn)
    .then(() => { emit(); refreshConn(conn); outbox.wake('waitLogin', conn.id); return true; })
    .catch((e) => { if (noteEl) noteEl.textContent = e.message; else outbox.note(e.message); emit(); return false; });
}
export { emit as sessionChanged };
