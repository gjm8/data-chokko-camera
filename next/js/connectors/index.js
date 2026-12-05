// つなぎ先の登録簿と共通の形（仕様書_製品.md 6-4）
// 部品の形: { type, label, caps, connect, status, listFolders, createFolder, ensureChild, upload, exists, folderUrl, disconnect }
export { LoginNeeded, NetError, NoFolder, OtherError } from './errors.js';
import { gdrive } from './gdrive.js';

const registry = { gdrive };
export const connectorOf = (conn) => registry[conn.type];
export const connectorTypes = () => Object.values(registry);
