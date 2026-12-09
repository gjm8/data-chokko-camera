// バージョンと既定の値（仕様書_製品.md 6 節）
export const CONFIG = {
  VERSION: '0.6.0',
  // Google Cloud（プロジェクト data-chokko-camera）の OAuth クライアントID。秘密の値ではない
  CLIENT_ID: '73917303414-3d4rbe7ifl904r77kv79lq1csa7smura.apps.googleusercontent.com',
  SCOPE: 'https://www.googleapis.com/auth/drive.file',
  ROOT_NAME: 'データ直行カメラ',
  INBOX: '未整理',                       // どのつなぎ先にも必ずある送り先
  PILOT_DESTS: ['未整理', '自治会', '光熱費', 'ノート'],
  SIMPLE_MAX: 4.8 * 1024 * 1024,         // これ以下は1回で送る。超えたら分けて送る（resumable）
  CHUNK: 8 * 1024 * 1024,                // 分けて送る1回分（256KB の倍数）
  QUALITIES: [0.92, 0.86, 0.8, 0.72],
  BLUR_LIMIT: 150,                       // ぼやけの数字がこれ未満なら「ピンぼけかも」
  MAX_BATCH: 100,                        // 連続モード・選んだファイルを一度に持てる数
  DONE_HIDE_MS: 4000,                    // 「送れました」を出しておく時間
  RETRY_MS: [5000, 15000, 60000],        // つながらないときに自動でやり直すまでの間
  API_MS: 30000,                         // フォルダを読むなどの短いやりとりの時間切れ
  STALL_MS: 60000,                       // 中身を送っていて、これだけ1バイトも進まなければ時間切れ（遅い回線でも、進んでいれば待つ）
  REPLY_MS: 120000,                      // 中身を送り終えてから、答えを待つ時間
  ALIVE_MS: 30000,                       // 送る前に「フォルダがゴミ箱に入っていないか」を確かめたら、このあいだは聞き直さない
  THUMB_W: 240,                          // 小さい絵の幅（撮る画面の下の列）
  VIEW_W: 480,                           // 「送るもの」の一覧に出す絵の幅（原寸の写真を並べるとメモリが足りなくなるため）
  LOW_STORAGE: 200 * 1024 * 1024,        // スマホの空きがこれを切ったら知らせる
};

export const MB = 1024 * 1024;

export function defaults() {
  return {
    v: 1,
    connections: [],
    dests: [],
    destOrder: [],
    lastDest: null,
    mode: 'single',
    naming: 'datetime',
    blurWarn: true,
    files: { maxMB: 100, wifiOnlyMB: 20 },
    template: null,
    setupDone: false,
  };
}
