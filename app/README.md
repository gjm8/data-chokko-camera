# Android アプリ（②）

Web と同じ画面とプログラム（`../index.html`・`../js/`）を、Capacitor で包んで Android アプリにする。アプリのときだけ、カメラとログインがスマホ本来の仕組みになる（`../js/platform.js` で見分ける）。

- `build.sh` 組み立て（G ドライブの外のフォルダで。既定は `C:\tmp\chokko_app`）
- `java/` Google の許可を取る部品（`DriveAuthPlugin.java`）と入口（`MainActivity.java`）
- `capacitor.config.json` アプリの名前と内部の名前（`com.gjm8.chokkocamera` は仮。製品の名前が決まったら付け直す）
- `package.json` 使う部品とバージョン／`icons.py` アイコンを作る
- 署名は開発用（PC ごとの `~/.android/debug.keystore`）。Google Cloud の Android 用の OAuth クライアントに、その SHA-1 を登録してある（`../../GoogleCloud設定手順.md` 5.5）
