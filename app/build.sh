#!/bin/bash
# データ直行カメラの Android アプリを組み立てる（Git Bash）。正本（G ドライブの コード\）から、G ドライブの外の組み立て用フォルダへ写して組み立てる
# 使い方: bash build.sh [組み立てるフォルダ]     既定: /c/tmp/chokko_app
# できるもの: <フォルダ>/android/app/build/outputs/apk/debug/app-debug.apk   入れ方: adb install -r <それ>
# 要るもの: Node 24 以上・Android Studio（中の Java 21）・Android SDK（platforms;android-37.0・build-tools;37.0.0）・Python と Pillow
set -e
APP="$(cd "$(dirname "$0")" && pwd)"; SRC="$(dirname "$APP")"; B="${1:-/c/tmp/chokko_app}"
export JAVA_HOME="${JAVA_HOME:-C:/Program Files/Android/Android Studio/jbr}"; export ANDROID_HOME="${ANDROID_HOME:-H:/Android/Sdk}"; export GRADLE_USER_HOME="${GRADLE_USER_HOME:-H:/Android/gradle_home}"
mkdir -p "$B"; cd "$B"
cp "$APP/package.json" "$APP/capacitor.config.json" .
[ -d node_modules/@capacitor/core ] && cmp -s "$APP/package.json" .package.json.done || { npm install --no-fund --no-audit; cp "$APP/package.json" .package.json.done; }
# 画面とプログラム（Web と同じもの）。sw.js・tests・pilot・next は入れない
rm -rf www; mkdir -p www; cp -r "$SRC/index.html" "$SRC/manifest.webmanifest" "$SRC/icons" "$SRC/js" www/
[ -d android ] || npx cap add android
J=android/app/src/main/java/com/gjm8/chokkocamera; mkdir -p "$J"; cp "$APP"/java/*.java "$J/"
G=android/app/build.gradle
grep -q play-services-auth $G || sed -i 's#^dependencies {#dependencies {\n    implementation "com.google.android.gms:play-services-auth:22.0.0"#' $G
VER=$(grep -o "VERSION: '[^']*'" "$SRC/js/config.js" | cut -d"'" -f2); CODE=$(echo "$VER" | awk -F. '{print $1*10000+$2*100+$3}')
sed -i -E "s/versionName \"[^\"]*\"/versionName \"$VER\"/; s/versionCode [0-9]+/versionCode $CODE/" $G
M=android/app/src/main/AndroidManifest.xml
grep -q 'xmlns:tools' $M || sed -i 's#<manifest xmlns:android="http://schemas.android.com/apk/res/android"#<manifest xmlns:android="http://schemas.android.com/apk/res/android" xmlns:tools="http://schemas.android.com/tools"#' $M
grep -q 'android.permission.VIBRATE' $M || sed -i 's#</manifest>#    <uses-permission android:name="android.permission.VIBRATE" />\n</manifest>#' $M   # 押したときに短く震える
grep -q 'RECORD_AUDIO' $M || sed -i 's#</manifest>#    <uses-permission android:name="android.permission.RECORD_AUDIO" tools:node="remove" />\n</manifest>#' $M
grep -q 'screenOrientation' $M || sed -i 's#android:name=".MainActivity"#android:name=".MainActivity"\n            android:screenOrientation="portrait"#' $M
py -3 "$APP/icons.py" "$SRC/icons/icon-512.png" android/app/src/main/res
npx cap sync android
cd android && ./gradlew.bat assembleDebug --console=plain -q
echo "できた: $B/android/app/build/outputs/apk/debug/app-debug.apk（バージョン $VER）"
