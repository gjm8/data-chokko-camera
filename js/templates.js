// ひな形（仕様書_製品.md 8-3）。はじめての設定で選ぶ用途。最初の送り先を整えるだけで、あとから変えられる
export const TEMPLATES = [
  { id: 'documents', name: '書類の保管', note: '手紙・お知らせ・取扱説明書など', dests: ['未整理', '書類', 'ノート'], byMonth: [] },
  { id: 'receipts', name: 'レシート・経費', note: 'レシート・請求書は月ごとのフォルダに分けて入れます', dests: ['未整理', 'レシート', '請求書', '通帳'], byMonth: ['レシート', '請求書'] },
  { id: 'meetings', name: '議事録・会議', note: '会議の資料やホワイトボード', dests: ['未整理', '会議'], byMonth: [] },
  { id: 'custom', name: '自分で決める', note: '「未整理」だけで始めて、あとから足します', dests: ['未整理'], byMonth: [] },
];
export const templateById = (id) => TEMPLATES.find((t) => t.id === id) || TEMPLATES[TEMPLATES.length - 1];
