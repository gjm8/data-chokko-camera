"""PC での通し試験（偽のカメラ + Google を模した応答）。
本物の Google にはつながない。index.html の流れ（ログイン→フォルダ作成→撮影→確認→送信→失敗→再送）を確かめる。
使い方:  py -3 e2e_mock.py <index.html> <出力フォルダ>
"""
import datetime
import json
import os
import re
import struct
import sys
import uuid
from pathlib import Path

from playwright.sync_api import sync_playwright

INDEX = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
URL = "https://gjm8.github.io/data-chokko-camera/"

FAKE_GIS = """
window.__tokenRequests = 0;
window.google = { accounts: { oauth2: {
  initTokenClient(cfg) { return { requestAccessToken(opt) { window.__tokenRequests++; window.__lastHint = opt && opt.login_hint;
      setTimeout(() => cfg.callback({ access_token: 'fake-' + Date.now(), expires_in: 3599, scope: cfg.scope }), 50); } }; },
  hasGrantedAllScopes() { return true; },
} } };
"""


class FakeDrive:
    def __init__(self):
        self.files = {}
        self.fail_next_upload = 0
        self.creates = 0

    def handle(self, route, request):
        url = request.url
        m = request.method
        if "/about" in url:
            return route.fulfill(json={"user": {"emailAddress": "tester@example.com"}})
        if "/upload/drive/v3/files" in url and m == "POST":
            if self.fail_next_upload:
                self.fail_next_upload -= 1
                return route.fulfill(status=500, json={"error": {"message": "boom"}})
            body = request.post_data_buffer
            meta = json.loads(re.search(rb"\r\n\r\n(\{.*?\})\r\n", body).group(1))
            parent = meta["parents"][0]
            if parent not in self.files:   # ゴミ箱に入れたフォルダへは、本物も受け取ってしまう（2026-12-09 に確かめた）
                return route.fulfill(status=404, json={"error": {"message": "File not found: " + parent}})
            fid = uuid.uuid4().hex[:10]
            # 画像の中身は「Content-Type: image/…」の見出しのあと（JPEG 以外の画像も受け取る・v0.4.2）
            img_head = body.find(b"Content-Type: image/")
            img_start = body.find(b"\r\n\r\n", img_head) + 4
            data = body[img_start:body.rfind(b"\r\n--")]
            self.files[fid] = {**meta, "trashed": False, "size": len(data)}
            (OUT / ("upload_" + meta["name"])).write_bytes(data)
            return route.fulfill(json={"id": fid, "name": meta["name"]})
        if re.search(r"/drive/v3/files\?", url) and m == "POST":
            meta = json.loads(request.post_data)
            fid = "fld" + uuid.uuid4().hex[:8]
            self.files[fid] = {**meta, "trashed": False}
            self.creates += 1
            return route.fulfill(json={"id": fid})
        mm = re.search(r"/drive/v3/files/([^?]+)\?", url)
        if mm and m == "GET":
            f = self.files.get(mm.group(1))
            if not f:
                return route.fulfill(status=404, json={"error": {"message": "not found"}})
            return route.fulfill(json={"id": mm.group(1), "trashed": self.in_trash(mm.group(1))})
        if "/drive/v3/files?" in url and m == "GET":
            from urllib.parse import urlparse, parse_qs
            q = parse_qs(urlparse(url).query)["q"][0]
            mname = re.search(r"name='(.*?)'", q)
            name = mname.group(1) if mname else None
            parent = re.search(r"'([^']+)' in parents", q).group(1)
            hits = [{"id": k, "name": v["name"]} for k, v in self.files.items()
                    if (name is None or v["name"] == name) and parent in v.get("parents", []) and not self.in_trash(k)
                    and v.get("mimeType") == "application/vnd.google-apps.folder"]
            return route.fulfill(json={"files": hits})
        return route.fulfill(status=400, json={"error": {"message": "unhandled " + url}})

    def in_trash(self, fid):
        f = self.files.get(fid)
        return bool(f) and (f["trashed"] or any(self.in_trash(p) for p in f.get("parents", [])))

    def folder(self, name, parent):
        for k, v in self.files.items():
            if v["name"] == name and parent in v.get("parents", []) and not v["trashed"]:
                return k
        return None

    def uploads(self):
        return [v for v in self.files.values() if str(v.get("mimeType", "")).startswith("image/")]


def write_bmp(path, w, h):
    """24 ビットの BMP（圧縮なし）を書く。ブラウザが JPEG にし直す種類の試験用"""
    row = w * 3
    pad = (4 - row % 4) % 4
    base = bytes((x * 5) % 256 for x in range(row))
    data = b"".join(base[y % 97:] + base[:y % 97] + b"\0" * pad for y in range(h))
    head = b"BM" + struct.pack("<IHHI", 54 + len(data), 0, 0, 54)
    info = struct.pack("<IiiHHIIiiII", 40, w, h, 1, 24, 0, len(data), 2835, 2835, 0, 0)
    path.write_bytes(head + info + data)


results = []


def check(label, ok, detail=""):
    results.append((label, bool(ok), detail))
    print(("OK   " if ok else "NG   ") + label + (("  " + str(detail)) if detail else ""))


def shoot_and_send(page):
    page.click("#shutter")
    page.wait_for_selector("#review:not([hidden])", timeout=15000)
    page.click("#send")


def main():
    html = INDEX.read_text(encoding="utf-8").replace("__CLIENT_ID__", "test-client.apps.googleusercontent.com")
    html = re.sub(r"ALIVE_MS: \d+", "ALIVE_MS: 0", html)   # 試験のあいだは、フォルダを毎回確かめる
    drive = FakeDrive()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=False, args=[
            "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        ctx = browser.new_context(viewport={"width": 412, "height": 860}, device_scale_factor=2,
                                  permissions=["camera"], is_mobile=True, has_touch=True)
        ctx.route(re.compile(r"^https://gjm8\.github\.io/data-chokko-camera/.*"),
                  lambda r: r.fulfill(body=html, content_type="text/html; charset=utf-8"))
        ctx.route(re.compile(r"^https://accounts\.google\.com/gsi/client.*"),
                  lambda r: r.fulfill(body=FAKE_GIS, content_type="text/javascript"))
        ctx.route(re.compile(r"^https://www\.googleapis\.com/.*"), drive.handle)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        ready = "!document.getElementById('shutter').disabled"

        # 1. 初回: ログイン → フォルダ作成
        page.goto(URL)
        page.wait_for_selector("#loginCard:not([hidden])")
        page.wait_for_function(ready, timeout=15000)
        page.screenshot(path=str(OUT / "01_first_open.png"))
        page.click("#loginBtn")
        page.wait_for_function("localStorage.getItem('dcc.folders')", timeout=10000)
        root = drive.folder("データ直行カメラ", "root")
        subs = {d: drive.folder(d, root) for d in ["未整理", "自治会", "光熱費", "ノート"]}
        check("初回ログインでフォルダ5つを作る", root and all(subs.values()) and drive.creates == 5, f"creates={drive.creates}")
        check("既定の送り先は未整理", page.inner_text(".dest[aria-pressed=true]") == "未整理")

        # 2. 何も選ばずに撮って送る → 未整理
        page.click("#shutter")
        page.wait_for_selector("#review:not([hidden])", timeout=15000)
        page.screenshot(path=str(OUT / "02_review.png"))
        page.click("#send")
        page.wait_for_selector("#queue li.done", timeout=10000)
        up = drive.uploads()
        check("未整理に上がる", len(up) == 1 and up[0]["parents"] == [subs["未整理"]])
        check("名前が YYYY-MM-DD_HHMMSS.jpg", up and re.fullmatch(r"\d{4}-\d\d-\d\d_\d{6}\.jpg", up[0]["name"]), up and up[0]["name"])
        check("送信後すぐ撮れる", page.is_hidden("#review") and page.is_enabled("#shutter"))

        # 3. 自治会を選んで送る
        page.click(".dest:has-text('自治会')")
        page.click("#shutter")
        page.wait_for_selector("#review:not([hidden])")
        check("確認画面に送り先が出る", page.inner_text("#reviewDest") == "自治会")
        page.click("#send")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=10000)
        page.wait_for_timeout(300)
        check("自治会に上がる", drive.uploads()[-1]["parents"] == [subs["自治会"]])
        page.screenshot(path=str(OUT / "03_after_send.png"))

        # 4. 開き直しても送り先が残る
        page.reload()
        page.wait_for_function(ready, timeout=15000)
        check("開き直しても送り先=自治会", page.inner_text(".dest[aria-pressed=true]") == "自治会")
        check("ログイン済みならログイン案内は出ない", page.is_hidden("#loginCard"))

        # 5. 撮り直し
        n = len(drive.uploads())
        page.click("#shutter")
        page.wait_for_selector("#review:not([hidden])")
        page.click("#retake")
        page.wait_for_function(ready, timeout=15000)
        check("撮り直しで送られない・カメラに戻る", len(drive.uploads()) == n and page.is_hidden("#review"))

        # 6. ログイン切れ → 送るの1タップでログインして送る
        page.evaluate("""() => { const t = JSON.parse(localStorage.getItem('dcc.token')); t.expires_at = Date.now() - 1000;
                                 localStorage.setItem('dcc.token', JSON.stringify(t)); }""")
        page.reload()
        page.wait_for_function(ready, timeout=15000)
        check("切れていてもメールを覚えていれば案内カードは出ない", page.is_hidden("#loginCard"))
        before = page.evaluate("window.__tokenRequests")
        shoot_and_send(page)
        page.wait_for_selector("#queue li.done", timeout=10000)
        check("切れた後も［送る］1タップで送れる", page.evaluate("window.__tokenRequests") == before + 1 and len(drive.uploads()) == n + 1)
        check("ログインにメールのヒントを渡す", page.evaluate("window.__lastHint") == "tester@example.com")

        # 7. 失敗 → 再送
        drive.fail_next_upload = 1
        shoot_and_send(page)
        page.wait_for_selector("#queue li.failed .retry", timeout=10000)
        page.screenshot(path=str(OUT / "04_failed.png"))
        check("失敗が画面でわかる", "送れませんでした" in page.inner_text("#queue li.failed"))
        page.click("#queue li.failed .retry")
        page.wait_for_function("!document.querySelector('#queue li.failed') && !document.querySelector('#queue li.sending')", timeout=10000)
        check("再送で送れる", len(drive.uploads()) == n + 2)

        # 8. ドライブで送り先フォルダを消された → 作り直して送る
        drive.files[subs["自治会"]]["trashed"] = True
        shoot_and_send(page)
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=10000)
        new_sub = drive.folder("自治会", root)
        check("ゴミ箱に入れられたフォルダを作り直して送る", new_sub and new_sub != subs["自治会"] and drive.uploads()[-1]["parents"] == [new_sub])
        del drive.files[new_sub]
        n8 = len(drive.uploads())
        shoot_and_send(page)
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=10000)
        new2 = drive.folder("自治会", root)
        check("完全に消されたフォルダも作り直して送る", new2 and new2 != new_sub and len(drive.uploads()) == n8 + 1 and drive.uploads()[-1]["parents"] == [new2])

        # 9. ブラウザの保存が消えた → 名前で探し直す（作り直さない）
        creates = drive.creates
        page.evaluate("localStorage.removeItem('dcc.folders')")
        page.reload()
        page.wait_for_function("localStorage.getItem('dcc.folders')", timeout=10000)
        check("保存が消えても既存フォルダを探して使う", drive.creates == creates)

        # 10. 新しいフォルダを作る → 送り先になり、そこへ送れる
        creates = drive.creates
        page.click(".dest.add")
        page.wait_for_selector("#newFolder:not([hidden])")
        page.click("#nfOk")
        check("名前が空なら作らない", "名前を入れて" in page.inner_text("#nfErr") and drive.creates == creates)
        page.fill("#nfName", "  町内会  ")
        page.screenshot(path=str(OUT / "05_new_folder.png"))
        page.click("#nfOk")
        page.wait_for_selector("#newFolder[hidden]", state="attached", timeout=10000)
        cho = drive.folder("町内会", root)
        check("町内会をデータ直行カメラの直下に作る", cho and drive.creates == creates + 1)
        check("作ったフォルダが選ばれる", page.inner_text(".dest[aria-pressed=true]") == "町内会")
        n = len(drive.uploads())
        shoot_and_send(page)
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=10000)
        check("町内会へ送れる", len(drive.uploads()) == n + 1 and drive.uploads()[-1]["parents"] == [cho])
        page.screenshot(path=str(OUT / "06_custom_dest.png"))

        # 11. 同じ名前を入れたら新しく作らずそれを選ぶ
        page.click(".dest:has-text('未整理')")
        creates = drive.creates
        page.click(".dest.add"); page.fill("#nfName", "町内会"); page.click("#nfOk")
        check("同じ名前は作らずに選ぶ", drive.creates == creates and page.inner_text(".dest[aria-pressed=true]") == "町内会")

        # 11b. 自分で作った送り先がゴミ箱に入れられたあと、3枚まとめて送る → 1つだけ作り直して、3枚ともそこへ
        drive.files[cho]["trashed"] = True
        creates, n = drive.creates, len(drive.uploads())
        page.click("#modeBtn")
        for _ in range(3):
            page.wait_for_function(ready, timeout=15000)
            page.click("#shutter")
        page.wait_for_function("batch.length === 3 && batch.every((b) => b.blob)", timeout=15000)
        page.click("#batchBtn")
        page.click("#batchSend")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=15000)
        old, cho = cho, drive.folder("町内会", root)
        ups = drive.uploads()[n:]
        check("ゴミ箱に入れられた送り先へ3枚まとめて送ると、フォルダを1つだけ作り直して3枚とも入る",
              cho and cho != old and drive.creates == creates + 1 and len(ups) == 3 and all(u["parents"] == [cho] for u in ups), f"creates +{drive.creates - creates} {len(ups)}枚")
        check("選んでいた送り先はそのまま", page.inner_text(".dest[aria-pressed=true]") == "町内会", page.inner_text(".dest[aria-pressed=true]"))
        page.click("#modeBtn")

        # 12. 別の端末（ブラウザの保存なし）でもログインすると町内会が並ぶ
        page.evaluate("() => { const t = localStorage.getItem('dcc.token'); localStorage.clear(); localStorage.setItem('dcc.token', t); }")
        page.reload()
        page.wait_for_function("localStorage.getItem('dcc.custom') && localStorage.getItem('dcc.custom').includes('町内会')", timeout=10000)
        names = page.eval_on_selector_all(".dest:not(.add)", "els => els.map(e => e.textContent)")
        check("別の端末でも作ったフォルダが並ぶ", names == ["未整理", "自治会", "光熱費", "ノート", "町内会"], names)

        # 13. ドライブで町内会を消したら、開き直すと送り先から外れる
        page.click(".dest:has-text('町内会')")
        drive.files[cho]["trashed"] = True
        page.reload()
        page.wait_for_function("!JSON.parse(localStorage.getItem('dcc.custom') || '[]').includes('町内会')", timeout=10000)
        check("消されたフォルダは外れ、送り先は未整理に戻る",
              page.inner_text(".dest[aria-pressed=true]") == "未整理" and not page.is_visible(".dest:has-text('町内会')"))

        # 14. 確認画面の写真がカメラの映像と同じ位置に出る
        page.click(".dest:has-text('自治会')")
        page.wait_for_function(ready, timeout=15000)
        page.click("#shutter")
        page.wait_for_selector("#review:not([hidden])")
        fr = page.evaluate("JSON.stringify(document.getElementById('finder').getBoundingClientRect())")
        pr = page.evaluate("JSON.stringify(document.querySelector('#review .pic').getBoundingClientRect())")
        import json as _j
        fr, pr = _j.loads(fr), _j.loads(pr)
        check("確認画面の写真が映像と同じ位置", abs(fr["top"] - pr["top"]) < 1 and abs(fr["height"] - pr["height"]) < 1, f"finder={fr['top']:.0f}/{fr['height']:.0f} pic={pr['top']:.0f}/{pr['height']:.0f}")
        page.screenshot(path=str(OUT / "07_review_aligned.png"))
        # 15. 送れた行は数秒で消える（撮り直しのあとに残らない）
        n = len(drive.uploads())
        fh = lambda: page.evaluate("Math.round(document.getElementById('finder').getBoundingClientRect().height * 10) / 10")
        h0 = fh()
        page.click("#send")
        page.wait_for_selector("#queue li.done", timeout=10000)
        h1 = fh()
        page.wait_for_timeout(4800)
        h2 = fh()
        check("送る前・送った直後・4秒後で映像の枠の高さが同じ", h0 == h1 == h2, f"{h0} {h1} {h2}")
        check("送れました の行は数秒で消える", page.query_selector("#queue li.done") is None and len(drive.uploads()) == n + 1)
        # 16. 映像を押すとピントの丸い印が出る
        page.click("#finder", position={"x": 120, "y": 200})
        check("映像を押すとピントの印が出る", "on" in (page.get_attribute("#focusRing", "class") or ""))
        # 17. 連続モード: 3枚撮る → 確認 → 1枚消す → まとめて送る
        page.click("#modeBtn")
        check("連続モードに切り替わる", "連続" in page.inner_text("#modeBtn b"))
        for k in range(3):
            page.wait_for_function(ready, timeout=15000)
            page.click("#shutter")
        page.wait_for_function("document.querySelectorAll('#strip .th').length === 3", timeout=10000)
        check("撮るたびに下に小さく並ぶ（確認画面は出ない）", page.is_hidden("#review") and page.inner_text("#batchCount") == "3枚")
        check("写真の列が出ても映像の枠の高さが同じ", fh() == h0, f"{h0} -> {fh()}")
        page.screenshot(path=str(OUT / "08_burst_strip.png"))
        page.wait_for_function(ready, timeout=15000)
        page.click("#batchBtn")
        page.wait_for_selector("#batch:not([hidden])")
        check("確認で3枚が並ぶ", len(page.query_selector_all("#grid .cell")) == 3)
        page.query_selector_all("#grid .cell")[0].click()
        page.wait_for_selector("#viewer:not([hidden])")
        check("大きく見る画面に 1 / 3", page.inner_text("#viewCount") == "1 / 3")
        page.click("#viewNext")
        check("› で次の写真 2 / 3", page.inner_text("#viewCount") == "2 / 3")
        page.mouse.move(330, 400); page.mouse.down(); page.mouse.move(150, 410, steps=5); page.mouse.up()
        check("左へ払うと次の写真 3 / 3", page.inner_text("#viewCount") == "3 / 3")
        page.mouse.move(100, 400); page.mouse.down(); page.mouse.move(300, 405, steps=5); page.mouse.up()
        check("右へ払うと前の写真 2 / 3", page.inner_text("#viewCount") == "2 / 3")
        page.screenshot(path=str(OUT / "10_viewer.png"))
        page.click("#viewClose")
        page.click("#grid .cell:nth-child(2) .del")
        check("✕ で1枚消せる", len(page.query_selector_all("#grid .cell")) == 2 and "2枚" in page.inner_text("#batchSend"))
        page.screenshot(path=str(OUT / "09_batch.png"))
        # 送る直前に送り先を選び直す（自治会 → 光熱費）
        page.click("#batchTo")
        page.wait_for_selector("#destSheet:not([hidden])")
        page.screenshot(path=str(OUT / "11_dest_sheet.png"))
        page.click("#destList .dest:has-text('光熱費')")
        check("送り先の一覧で選び直せる", page.is_hidden("#destSheet") and page.inner_text("#batchDest") == "光熱費")
        n = len(drive.uploads())
        page.click("#batchSend")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=15000)
        ups = drive.uploads()[n:]
        kounetsu = drive.folder("光熱費", root)
        check("まとめて送るで2枚が選び直した光熱費に上がる", len(ups) == 2 and all(u["parents"] == [kounetsu] for u in ups), [u["name"] for u in ups])
        page.click(".dest:has-text('自治会')")
        jichi = drive.folder("自治会", root)
        # 1枚ずつの確認画面でも選び直せる
        page.click("#modeBtn")
        page.wait_for_function(ready, timeout=15000)
        page.click("#shutter")
        page.wait_for_selector("#review:not([hidden])")
        page.click("#reviewTo")
        page.click("#destList .dest:has-text('ノート')")
        check("確認画面でも送り先を選び直せる", page.inner_text("#reviewDest") == "ノート")
        n = len(drive.uploads())
        page.click("#send")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=15000)
        check("選び直したノートに上がる", drive.uploads()[n:] and drive.uploads()[-1]["parents"] == [drive.folder("ノート", root)])
        page.click(".dest:has-text('自治会')")
        page.click("#modeBtn")
        check("送ったら列が空になる", page.is_hidden("#strip") and page.is_hidden("#batchBtn") and page.is_hidden("#batch"))
        page.click("#modeBtn")
        # 18. ドライブで見る: 選んでいる送り先のフォルダを開く
        print("DEBUG folders:", page.evaluate("localStorage.getItem('dcc.folders')"), "dest:", page.evaluate("localStorage.getItem('dcc.dest')"))
        page.evaluate("() => { window.__opened = []; window.__stacks = []; window.open = (u) => { window.__opened.push(u === undefined ? 'UNDEF' : u); window.__stacks.push(new Error().stack.split('\\n').slice(1,4).join(' | ')); return null; }; }")
        page.click("#openFolder")
        opened = page.evaluate("window.__opened")
        print("DEBUG stacks:", page.evaluate("window.__stacks"))
        check("ドライブで見るで送り先のフォルダを開く", opened == ["https://drive.google.com/drive/folders/" + jichi], opened)

        # 19. スマホに保存してある画像を選んで送る（v0.4.2・1枚ずつのモードのまま）
        pick_dir = OUT / "pick"
        pick_dir.mkdir(exist_ok=True)
        jpg_bytes = sorted(OUT.glob("upload_*.jpg"))[0].read_bytes()
        jpg = pick_dir / "photo.jpg"
        jpg.write_bytes(jpg_bytes)
        png = pick_dir / "screen.png"
        png.write_bytes((OUT / "01_first_open.png").read_bytes())
        bmp = pick_dir / "big.bmp"
        write_bmp(bmp, 1800, 1400)   # 約 7.5MB・そのままは送れない種類
        bad = pick_dir / "broken.jpg"
        bad.write_bytes(b"not an image " * 200)
        t0 = datetime.datetime(2026, 1, 2, 3, 4, 5, tzinfo=datetime.timezone(datetime.timedelta(hours=9))).timestamp()
        os.utime(png, (t0, t0))
        page.click(".dest:has-text('光熱費')")
        # Xperia 1 IV の Chrome の幅（約 380）で、ボタンの文字が折り返さず、左下がシャッターに重ならないか
        page.set_viewport_size({"width": 380, "height": 800})
        page.wait_for_timeout(300)
        tw = page.evaluate("""() => { const a = document.getElementById('account'), s = a.textContent, out = [];
            const wraps = (id) => { const e = document.getElementById(id), h = e.offsetHeight; e.style.whiteSpace = 'nowrap';
              const h2 = e.offsetHeight; e.style.whiteSpace = ''; return h !== h2 ? id : null; };
            for (const t of ['● ログイン中', 'ログイン（切れています）', 'ログイン']) {
              a.textContent = t;
              for (const id of ['openFolder', 'account', 'pickBtn', 'modeBtn']) { const w = wraps(id); if (w) out.push(t + ':' + w); }
              if (a.getBoundingClientRect().right > innerWidth) out.push(t + ':はみ出し');
            }
            a.textContent = s;
            if (document.querySelector('.rightcol').getBoundingClientRect().left < document.getElementById('shutter').getBoundingClientRect().right) out.push('右下がシャッターに重なる');
            if (Math.abs(document.getElementById('pickBtn').offsetHeight - document.getElementById('modeBtn').offsetHeight) > 1) out.push('［画像から送る］と［1枚ずつ］の高さが違う');
            return out; }""")
        page.screenshot(path=str(OUT / "12_pick_button_380.png"))
        page.set_viewport_size({"width": 412, "height": 860})
        page.wait_for_timeout(300)
        check("幅380でボタンの文字が折り返さず、重ならない", not tw, tw)
        n = len(drive.uploads())
        with page.expect_file_chooser() as fc_info:
            page.click("#pickBtn")
        fc = fc_info.value
        check("［画像から送る］で何枚も選べる選択画面が開く", fc.is_multiple())
        fc.set_files([str(jpg), str(png), str(bmp), str(bad)])
        page.wait_for_selector("#batch:not([hidden])")
        page.wait_for_function("batch.length === 3 && batch.every((b) => b.blob && b.thumb)", timeout=30000)
        page.screenshot(path=str(OUT / "13_picked_batch.png"))
        check("選ぶとまとめて確認の画面に3枚並ぶ（読めない1枚は入れない）", len(page.query_selector_all("#grid .cell")) == 3)
        check("読めない画像は知らせる", "broken.jpg" in page.inner_text("#queue"), page.inner_text("#queue"))
        check("見出しは「送る写真 3枚」", page.inner_text("#batchTitle") == "送る写真 3枚", page.inner_text("#batchTitle"))
        check("送り先は光熱費", page.inner_text("#batchDest") == "光熱費")
        page.click("#batchSend")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=15000)
        ups = drive.uploads()[n:]
        check("選んだ3枚が光熱費に上がる", len(ups) == 3 and all(u["parents"] == [kounetsu] for u in ups), [(u["name"], u["mimeType"]) for u in ups])
        check("PNG は PNG のまま、保存日時の名前で上がる",
              any(u["mimeType"] == "image/png" and u["name"] == "2026-01-02_030405.png" for u in ups), [u["name"] for u in ups])
        same = [u for u in ups if u["mimeType"] == "image/jpeg" and (OUT / ("upload_" + u["name"])).read_bytes() == jpg_bytes]
        check("JPEG は中身を変えずにそのまま上がる", len(same) == 1)
        conv = [u for u in ups if u["mimeType"] == "image/jpeg" and u not in same]
        conv_ok = len(conv) == 1 and conv[0]["name"].endswith(".jpg") and conv[0]["size"] < 5 * 1024 * 1024 \
            and (OUT / ("upload_" + conv[0]["name"])).read_bytes()[:2] == b"\xff\xd8"
        check("BMP は JPEG にして 5MB 未満で上がる", conv_ok, [(u["name"], u["size"]) for u in conv])
        check("送ったら列が空・カメラに戻る", page.is_hidden("#strip") and page.is_hidden("#batch") and page.is_enabled("#shutter"))
        # 一度に 20 枚まで
        png_bytes = png.read_bytes()
        page.set_input_files("#pickInput", [{"name": f"p{i}.png", "mimeType": "image/png", "buffer": png_bytes} for i in range(21)])
        page.wait_for_function("batch.length === 20 && batch.every((b) => b.blob)", timeout=60000)
        check("21枚選ぶと20枚だけ入り、知らせる", page.evaluate("batch.length") == 20 and "1枚は入れませんでした" in page.inner_text("#queue"), page.inner_text("#queue"))
        page.click("#batchBack")
        check("続けて撮るで戻ると下の列に20枚・1枚ずつでも撮れる", page.inner_text("#batchCount") == "20枚" and page.is_enabled("#shutter"))
        check("撮りためた写真があるあいだは右下が［確認する］に替わる", page.is_hidden("#pickBtn") and page.is_visible("#batchBtn"))
        page.click("#batchBtn")
        n = len(drive.uploads())
        page.click("#batchSend")
        page.wait_for_function("!document.querySelector('#queue li.sending')", timeout=30000)
        check("20枚まとめて送れる", len(drive.uploads()) == n + 20)
        check("送ったら右下が［画像から送る］に戻る", page.is_visible("#pickBtn") and page.is_hidden("#batchBtn"))

        sizes = [u["size"] for u in drive.uploads()]
        check("写真は 5MB 未満", max(sizes) < 5 * 1024 * 1024, f"max={max(sizes)}B")
        check("ページのエラーなし", not errors, "; ".join(errors))
        browser.close()

    ng = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(ng)}/{len(results)} OK")
    sys.exit(1 if ng else 0)


if __name__ == "__main__":
    main()
