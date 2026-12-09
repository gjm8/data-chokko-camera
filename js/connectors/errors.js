// つなぎ先の失敗の種類（仕様書_製品.md 6-4）。送信待ちはこの種類で動きを変える
export class LoginNeeded extends Error { constructor(m) { super(m || 'ログインが切れています'); this.kind = 'login'; } }
export class NetError extends Error { constructor(m) { super(m || 'つながりません'); this.kind = 'net'; } }
export class NoFolder extends Error { constructor(m) { super(m || '送り先のフォルダが見つかりません'); this.kind = 'nofolder'; } }
export class OtherError extends Error { constructor(m) { super(m); this.kind = 'other'; } }
