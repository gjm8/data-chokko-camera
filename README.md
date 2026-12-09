# データ直行カメラ

スマホのブラウザで紙を撮り、そのまま自分の Google ドライブへ送る Web アプリ。保存してあるファイル（写真・動画・音声・PDF など）も選んで送れる。
撮った写真は、送り終えるまで端末に持ち、送り終えたら残さない。

- 公開URL: https://gjm8.github.io/data-chokko-camera/
- 前のバージョン（v0.4.x）: https://gjm8.github.io/data-chokko-camera/pilot/
- `next/` は、2026-12-09 の入れ替えまで新しいバージョンを置いていた場所。開くと公開URLへ移る
- 作り: ブラウザがそのまま読める形（ES モジュール）。ビルドの道具・外部サーバーなし。`index.html`（画面）・`js/`（プログラム）・`sw.js`（電波なしで開く仕組み）
- ログイン: Google Identity Services のトークン方式／スコープは `drive.file` のみ
- 送り先: マイドライブ/データ直行カメラ/ の中のフォルダ
- ファイル名: `YYYY-MM-DD_HHMMSS.jpg`（日本時間・シャッターを押した時刻。設定で替えられる）

仕様書・設定の控え・セッションログ・プログラムの正本は Google ドライブの
`claude_home_pc\projects\データ直行カメラapp\` にある。

## 開発の続け方（どの PC でも）

```
git clone https://github.com/gjm8/data-chokko-camera.git
```

正本（Google ドライブの `コード\`）を直し、`_tools\sync_code.py` で clone したフォルダへ写してから push する。1〜2分で公開URLに反映される。
`js/config.js` の `VERSION` を上げておくと、スマホで新しいバージョンが読み込まれたかを画面右下で確かめられる。
部品（`js/` のファイル）を足したら、`sw.js` の `FILES` にも足す。
試験の回し方は `tests/README.md`。

## Android アプリ

同じ画面とプログラムを Capacitor で包んだもの。組み立て方は `app/README.md`（`bash app/build.sh`）。アプリのときだけ、カメラとログインがスマホ本来の仕組みになる（`js/platform.js`）。
