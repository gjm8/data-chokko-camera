"""ホーム画面のアイコン（icons/icon-512.png）から、Android の大きさごとのアイコンを作る。使い方: py icons.py <icon-512.png> <android/app/src/main/res>"""
import sys
from pathlib import Path
from PIL import Image
src, res = Image.open(sys.argv[1]).convert("RGBA"), Path(sys.argv[2])
for d, n in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
    out = res / f"mipmap-{d}"; out.mkdir(parents=True, exist_ok=True)
    icon = src.resize((n, n), Image.LANCZOS)
    icon.save(out / "ic_launcher.png"); icon.save(out / "ic_launcher_round.png")
    # 形の変わるアイコン（Android 8 以降）: 108 の四角の真ん中 72 に絵を置く（外側は切られることがある）
    f = round(n * 108 / 48); fg = Image.new("RGBA", (f, f), (15, 17, 19, 255)); m = round(n * 72 / 48)
    fg.paste(src.resize((m, m), Image.LANCZOS), ((f - m) // 2, (f - m) // 2)); fg.save(out / "ic_launcher_foreground.png")
(res / "values").mkdir(exist_ok=True)
(res / "values" / "ic_launcher_background.xml").write_text('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0F1113</color>\n</resources>\n', encoding="utf-8")
print("アイコンを作った")
