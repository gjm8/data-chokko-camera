"""データ直行カメラ（新しいバージョン）の PC の通し試験。偽のカメラ＋偽の Google（tests/fakes.py）で、本物にはつながない。
仕様書_製品.md 11 節「①で足す試験」と 12 節「①の完成の条件」を、PC で確かめられる範囲で通す。
使い方:  py -3 -X utf8 e2e_app.py <リポジトリのフォルダ> <出力フォルダ>
"""
import datetime
import json
import os
import re
import struct
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fakes import serve_repo, FakeDrive, BASE, FOLDER  # noqa: E402

REPO = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
URL = BASE
MB = 1024 * 1024
JST = datetime.timezone(datetime.timedelta(hours=9))
results = []


def check(label, ok, detail=""):
    results.append((label, bool(ok), detail))
    print(("OK   " if ok else "NG   ") + label + (("  " + str(detail)) if detail else ""), flush=True)


def write_bmp(path, w, h):
    row = w * 3
    pad = (4 - row % 4) % 4
    base = bytes((x * 5) % 256 for x in range(row))
    data = b"".join(base[y % 97:] + base[:y % 97] + b"\0" * pad for y in range(h))
    path.write_bytes(b"BM" + struct.pack("<IHHI", 54 + len(data), 0, 0, 54)
                     + struct.pack("<IiiHHIIiiII", 40, w, h, 1, 24, 0, len(data), 2835, 2835, 0, 0) + data)


READY = "!document.getElementById('shutter').disabled"
IDLE = "!document.querySelector('#queue li.sending') && window.__dcc && window.__dcc.outbox.list().filter(i => i.state !== 'draft').length === 0"


def new_page(browser, drive, init=None, width=380, patch=None):
    ctx = browser.new_context(viewport={"width": width, "height": 800}, device_scale_factor=2, permissions=["camera"],
                              is_mobile=True, has_touch=True, service_workers="block")
    serve_repo(ctx, REPO, patch)
    ctx.route(re.compile(r"^https://www\.googleapis\.com/.*"), drive.handle)
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    return ctx, page, errors


def dests(page):
    return page.eval_on_selector_all("#dests .dest:not(.add)", "els => els.map(e => e.firstChild.textContent)")


def selected(page):
    return page.eval_on_selector("#dests .dest[aria-pressed=true]", "e => e.firstChild.textContent")


def shoot_send(page):
    page.wait_for_function(READY, timeout=15000)
    page.click("#shutter")
    page.wait_for_selector("#review:not([hidden])")
    page.click("#send")


def wait_idle(page, ms=20000):
    page.wait_for_function(IDLE, timeout=ms)


def month_now():
    return datetime.datetime.now(JST).strftime("%Y-%m")


def scenario_fresh(browser):
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive)

    # ---- はじめての設定（ひな形: レシート・経費） ----
    page.goto(URL)
    page.wait_for_selector("#setup:not([hidden])")
    page.screenshot(path=str(OUT / "01_setup.png"))
    page.click(".tpl:has-text('レシート・経費')")
    page.click("#setup button:has-text('次へ')")
    page.click("#setup button:has-text('Google ドライブとつなぐ')")
    page.wait_for_selector("#setup h1:has-text('準備ができました')", timeout=15000)
    root = drive.folder("データ直行カメラ", "root")
    subs = {n: drive.folder(n, root) for n in ["未整理", "レシート", "請求書", "通帳"]}
    check("はじめての設定で、ひな形の送り先が4つできる", root and all(subs.values()), subs)
    page.click("#setup button:has-text('撮りはじめる')")
    check("撮る画面の送り先がひな形の順に並ぶ", dests(page) == ["未整理", "レシート", "請求書", "通帳"], dests(page))
    check("最初の送り先は未整理", selected(page) == "未整理")
    S = page.evaluate("window.__dcc.settings()")
    bym = {d["name"]: d["byMonth"] for d in S["dests"]}
    check("レシート・請求書は月ごとに分ける", bym.get("レシート") and bym.get("請求書") and not bym.get("未整理"), bym)
    check("メールアドレスを覚える", S["connections"][0]["account"] == "tester@example.com")
    check("はじめてのあとはログイン中と出る", "ログイン中" in page.inner_text("#account"))

    # ---- 1枚撮って送る ----
    shoot_send(page)
    wait_idle(page)
    up = drive.uploads()
    check("未整理に1枚上がる", len(up) == 1 and up[0]["parents"] == [subs["未整理"]])
    check("名前は 日付_時刻.jpg・種類は JPEG", up and re.fullmatch(r"\d{4}-\d\d-\d\d_\d{6}\.jpg", up[0]["name"]) and up[0]["mimeType"] == "image/jpeg", up and up[0]["name"])
    check("通し番号（appProperties.dccId）が付く", up and (up[0].get("appProperties") or {}).get("dccId"))
    check("送り終えたら端末に残さない", page.evaluate("window.__dcc.outbox.list().length") == 0)

    # ---- 月ごとに分ける ----
    page.click(".dest:has-text('レシート')")
    shoot_send(page)
    wait_idle(page)
    mfold = drive.folder(month_now(), subs["レシート"])
    check("レシートは月のフォルダ（" + month_now() + "）に入る", mfold and drive.uploads()[-1]["parents"] == [mfold])

    # ---- 連続モード・開き直しても残る ----
    page.click(".dest:has-text('未整理')")
    page.click("#modeBtn")
    for _ in range(3):
        page.wait_for_function(READY, timeout=15000)
        page.click("#shutter")
    page.wait_for_function("window.__dcc.outbox.drafts().length === 3 && window.__dcc.outbox.drafts().every(i => !i.saving && i.blob)", timeout=20000)
    check("連続で3枚撮ると下に並び、右下が［確認する］に替わる", page.inner_text("#batchCount") == "3枚" and page.is_hidden("#pickBtn"))
    page.reload()
    page.wait_for_function("window.__dcc && window.__dcc.outbox.drafts().length === 3", timeout=15000)
    check("撮りためた3枚が、開き直しても残っている", page.inner_text("#batchCount") == "3枚" and page.is_visible("#strip"))
    check("連続モードのまま開く", "連続" in page.inner_text("#modeBtn b"))
    page.click("#strip .th >> nth=1")
    page.wait_for_selector("#viewer:not([hidden])", timeout=3000)
    check("撮る画面の下の小さな写真を押すと大きく開く（2 / 3）", page.inner_text("#viewCount") == "2 / 3" and page.is_visible("#viewDel"), page.inner_text("#viewCount"))
    page.click("#viewBack")
    check("［← 戻る］で撮る画面に戻る（消えていない）", page.is_hidden("#viewer") and page.is_hidden("#batch") and page.inner_text("#batchCount") == "3枚")
    page.click("#batchBtn")
    check("確認で3枚が並ぶ", len(page.query_selector_all("#grid .cell")) == 3)
    check("2件以上は［3件を送る］", page.inner_text("#batchSend") == "3件を送る", page.inner_text("#batchSend"))
    srcs = page.eval_on_selector_all("#grid .cell img", "els => els.map(e => [e.src.slice(0, 5), e.naturalWidth])")
    check("一覧は縮めた絵を使う（原寸の写真を並べない）", len(srcs) == 3 and all(s == "data:" and 0 < w <= 480 for s, w in srcs), srcs)
    page.click("#grid .cell >> nth=0")
    check("大きく見る画面に 1 / 3", page.inner_text("#viewCount") == "1 / 3")
    page.click("#viewNext")
    page.wait_for_function("document.getElementById('viewCount').textContent === '2 / 3' && !document.getElementById('viewImg').style.transform", timeout=5000)
    box = page.locator("#viewer").bounding_box()
    page.mouse.move(box["width"] * 0.75, box["height"] / 2); page.mouse.down(); page.mouse.move(box["width"] * 0.45, box["height"] / 2, steps=5)
    mid = page.evaluate("document.getElementById('viewImg').style.transform")
    page.mouse.move(box["width"] * 0.25, box["height"] / 2, steps=3); page.mouse.up()
    page.wait_for_function("document.getElementById('viewCount').textContent === '3 / 3' && !document.getElementById('viewImg').style.transform", timeout=5000)
    check("› と左へ払うで 3 / 3（払っているあいだ、写真が指についてくる）", page.inner_text("#viewCount") == "3 / 3" and "translateX(-" in mid, mid)
    nav = page.locator("#viewPrev").bounding_box()   # ‹ の上から右へなぞり始める
    page.mouse.move(nav["x"] + nav["width"] / 2, box["height"] / 2); page.mouse.down(); page.mouse.move(box["width"] * 0.6, box["height"] / 2, steps=8); page.mouse.up()
    page.wait_for_function("document.getElementById('viewCount').textContent === '2 / 3' && !document.getElementById('viewImg').style.transform", timeout=5000)
    page.mouse.move(box["width"] * 0.5, box["height"] / 2); page.mouse.down(); page.mouse.move(box["width"] * 0.42, box["height"] / 2, steps=8); page.mouse.up()
    page.wait_for_timeout(400)
    check("右へ払うと前（2 / 3。‹ の上から払い始めてもよい）。少しだけ払ったときは替わらずに元へ戻る", page.inner_text("#viewCount") == "2 / 3" and not page.evaluate("document.getElementById('viewImg').style.transform"))
    page.click("#viewNext")
    page.wait_for_function("document.getElementById('viewCount').textContent === '3 / 3' && !document.getElementById('viewImg').style.transform", timeout=5000)
    page.click("#viewDel")
    page.wait_for_function("window.__dcc.outbox.drafts().length === 2")
    page.click("#viewClose")
    check("消すと2枚になる", len(page.query_selector_all("#grid .cell")) == 2)
    page.click("#batchTo")
    page.click("#destList .dest:has-text('請求書')")
    n = len(drive.uploads())
    page.click("#batchSend")
    wait_idle(page)
    ups = drive.uploads()[n:]
    seik = drive.folder(month_now(), subs["請求書"])
    check("選び直した請求書（月のフォルダ）に2枚上がる", len(ups) == 2 and all(u["parents"] == [seik] for u in ups))
    page.click("#modeBtn")

    # ---- 電波が無いとき ----
    n = len(drive.uploads())
    ctx.set_offline(True); drive.offline = True
    shoot_send(page)
    page.wait_for_function("window.__dcc.outbox.list().some(i => i.state === 'waitNet')", timeout=15000)
    check("電波が無いと、送信待ちに残り「電波を待っています」と出る", "電波を待っています" in page.inner_text("#queue") and len(drive.uploads()) == n)
    page.screenshot(path=str(OUT / "02_offline.png"))
    drive.offline = False; ctx.set_offline(False)
    wait_idle(page, 30000)
    check("電波が戻ると送られる", len(drive.uploads()) == n + 1)

    # ---- 二重に上げない（答えが返らなかった） ----
    seen = drive.uploads_seen
    drive.drop_next_reply = 1
    shoot_send(page)
    wait_idle(page, 30000)
    check("答えが返らなくても、届いていれば送り直さない（通し番号で確かめる）", drive.uploads_seen == seen + 1 and drive.exists_queries >= 1, f"seen +{drive.uploads_seen - seen} exists={drive.exists_queries}")
    # 送っている途中でページを閉じて開き直す
    seen, q0 = drive.uploads_seen, drive.exists_queries
    drive.drop_next_reply = 1
    shoot_send(page)
    page.wait_for_function("window.__dcc.outbox.list().some(i => i.maybeSent)", timeout=15000)
    page.reload()
    page.wait_for_function("window.__dcc", timeout=15000)
    wait_idle(page, 30000)
    check("送っている途中で開き直しても、二重に上がらない", drive.uploads_seen == seen + 1 and drive.exists_queries > q0, f"seen +{drive.uploads_seen - seen}")

    # ---- 相手の一時的なエラー（500）は自動でやり直す ----
    drive.fail_next_upload, drive.fail_status = 1, 500
    n = len(drive.uploads())
    shoot_send(page)
    wait_idle(page, 30000)
    check("相手の一時的なエラー（500）は、自動でやり直して届く", len(drive.uploads()) == n + 1)
    # ---- 取り返せない失敗 → 再送 ----
    drive.fail_next_upload, drive.fail_status = 1, 400
    n = len(drive.uploads())
    shoot_send(page)
    page.wait_for_selector("#queue li.failed", timeout=15000)
    check("失敗が画面でわかる", "送れませんでした" in page.inner_text("#queue li.failed"))
    page.click("#queue li.failed button:has-text('再送')")
    wait_idle(page)
    check("再送で送れる", len(drive.uploads()) == n + 1)

    # ---- ログインが切れた（401） ----
    drive.unauth_next = 1
    n = len(drive.uploads())
    shoot_send(page)
    page.wait_for_selector("#queue li.wait button:has-text('ログインして送る')", timeout=15000)
    check("ログインが切れると［ログインして送る］が出る", "ログインが切れています" in page.inner_text("#queue"))
    before = page.evaluate("window.__tokenRequests")
    page.click("#queue li.wait button:has-text('ログインして送る')")
    wait_idle(page)
    check("［ログインして送る］1回で送れる", len(drive.uploads()) == n + 1 and page.evaluate("window.__tokenRequests") == before + 1)
    check("ログインにメールのヒントを渡す", page.evaluate("window.__lastHint") == "tester@example.com")

    # ---- フォルダが消された ----
    drive.trash(subs["通帳"])
    page.click(".dest:has-text('通帳')")
    n = len(drive.uploads())
    shoot_send(page)
    page.wait_for_selector("#queue li.failed button:has-text('未整理へ')", timeout=15000)
    check("消された送り先は外れ、「見つかりません」と出る", "見つかりません" in page.inner_text("#queue") and "通帳" not in dests(page), dests(page))
    page.click("#queue li.failed button:has-text('未整理へ')")
    wait_idle(page)
    check("［未整理へ］で未整理に送られる", len(drive.uploads()) == n + 1 and drive.uploads()[-1]["parents"] == [subs["未整理"]])
    check("ゴミ箱に入れたフォルダへは送っていない", drive.lost() == [], drive.lost())
    check("送り先は未整理に戻る", selected(page) == "未整理")

    # ---- 新しいフォルダ ----
    page.click(".dest.add")
    page.fill("#nfName", "町内会")
    page.click("#nfOk")
    page.wait_for_selector("#newFolder", state="hidden")
    cho = drive.folder("町内会", root)
    check("［＋ 追加］で町内会を作って選ぶ", cho and selected(page) == "町内会")

    # ---- ファイルから送る（画像・動画・音声） ----
    pick = OUT / "pick"
    pick.mkdir(exist_ok=True)
    jpg_bytes = drive.data(drive.uploads()[0])
    (pick / "photo.jpg").write_bytes(jpg_bytes)
    (pick / "screen.png").write_bytes((OUT / "01_setup.png").read_bytes())
    t0 = datetime.datetime(2026, 1, 2, 3, 4, 5, tzinfo=JST).timestamp()
    os.utime(pick / "screen.png", (t0, t0))
    write_bmp(pick / "big.bmp", 1800, 1400)
    (pick / "movie.mp4").write_bytes(os.urandom(12 * MB))
    (pick / "voice.m4a").write_bytes(os.urandom(300 * 1024))
    (pick / "photo.heic").write_bytes(b"not decodable heic" * 50)
    page.click(".dest:has-text('未整理')")
    check("右下は［ファイルから送る］", "ファイル" in page.inner_text("#pickBtn"))
    page.click("#pickBtn")
    page.wait_for_selector("#batch:not([hidden])")
    check("［ファイルから送る］で「送るもの」の画面が開き、［← 戻る］と［＋］が並ぶ",
          page.inner_text("#batchTitle") == "送るもの" and page.is_visible("#batchBack") and page.is_visible("#addMedia") and page.is_visible("#addFile")
          and "選び足せます" in page.inner_text("#grid"), page.inner_text("#batchTitle"))
    page.screenshot(path=str(OUT / "03a_send_files_empty.png"))
    with page.expect_file_chooser() as fc:
        page.click("#addMedia")
    check("［＋ 写真・動画］の選択画面は写真と動画だけ（いつもの写真の選択画面になるように）", fc.value.is_multiple() and page.get_attribute("#pickInput", "accept") == "image/*,video/*")
    fc.value.set_files([str(pick / x) for x in ["photo.jpg", "screen.png", "big.bmp", "movie.mp4", "photo.heic"]])
    page.wait_for_function("window.__dcc.outbox.drafts().length === 5 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=60000)
    with page.expect_file_chooser() as fc:
        page.click("#addFile")
    check("［＋ ファイル］の選択画面は写真・動画以外の全部（標準のファイルの画面が開くように）", page.get_attribute("#pickInput", "accept") == "application/*,text/*,audio/*,font/*,model/*,message/*")
    fc.value.set_files([str(pick / "voice.m4a")])
    page.wait_for_function("window.__dcc.outbox.drafts().length === 6 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=60000)
    check("選び足すと一覧に増える（5件 → 6件）・画面はそのまま", page.is_visible("#batch") and len(page.query_selector_all("#grid .cell")) == 6)
    gap = page.evaluate("() => { const c = [...document.querySelectorAll('#grid .cell')].map(e => e.getBoundingClientRect()); return [c[2].top - c[0].bottom, c[4].top - c[2].bottom]; }")
    check("一覧のマス目が上下で重ならない（6件・3段）", all(g >= 0 for g in gap), gap)
    page.wait_for_timeout(500)
    page.screenshot(path=str(OUT / "03_picked.png"))
    infos = page.eval_on_selector_all("#grid .cell .info", "els => els.filter(e => e.getBoundingClientRect().height > 0).map(e => e.textContent)")
    check("選んだものには名前と大きさが出る", len(infos) == 6 and any("movie.mp4 12MB" in x for x in infos), infos)
    check("6件が並び、見出しは「送るもの 6件」", len(page.query_selector_all("#grid .cell")) == 6 and page.inner_text("#batchTitle") == "送るもの 6件", page.inner_text("#batchTitle"))
    drive.abort_chunk_at = 8 * MB   # 動画の2回目の分を途中で切る
    n = len(drive.uploads())
    page.click("#batchSend")
    wait_idle(page, 90000)
    ups = drive.uploads()[n:]
    by = {u["mimeType"]: u for u in ups}
    check("6件とも未整理に上がる", len(ups) == 6 and all(u["parents"] == [subs["未整理"]] for u in ups), [(u["name"], u["mimeType"]) for u in ups])
    check("JPEG は中身を変えずに上がる", any(drive.data(u) == jpg_bytes for u in ups))
    check("PNG は PNG のまま、保存日時の名前", "image/png" in by and by["image/png"]["name"] == "2026-01-02_030405.png", by.get("image/png", {}).get("name"))
    bmp_up = [u for u in ups if u["mimeType"] == "image/jpeg" and drive.data(u) != jpg_bytes]
    check("BMP は JPEG にする", len(bmp_up) == 1 and bmp_up[0]["name"].endswith(".jpg"))
    v = by.get("video/mp4")
    check("12MB の動画は分けて送り、途中で切れても続きから届く", v and v["size"] == 12 * MB and v["name"].endswith(".mp4")
          and sum(1 for s, ln in drive.chunks if s == 0) == 1, drive.chunks)
    au = [u for u in ups if u["mimeType"].startswith("audio/")]
    check("音声は元のまま（m4a・種類はブラウザが付けたまま）", len(au) == 1 and au[0]["name"].endswith(".m4a") and au[0]["size"] == 300 * 1024, [(u["name"], u["mimeType"]) for u in au])
    check("読めない画像（HEIC）も元のまま送る", "image/heic" in by and by["image/heic"]["name"].endswith(".heic"))

    # ---- 設定の画面 ----
    page.click("#gear")
    page.wait_for_selector("#settings:not([hidden])")
    page.screenshot(path=str(OUT / "04_settings.png"), full_page=True)
    page.click("#settings button[aria-label='未整理を下へ']")
    page.click("#settings .item:has-text('請求書') button:has-text('隠す')")
    page.click("#settings .item:has-text('未整理') button:has-text('月ごと')")
    page.click("#settings label:has-text('送り先＋日付＋時刻')")
    page.select_option("#settings select[aria-label='1つの上限']", "10")
    page.click("#settings button:has-text('← 戻る')")
    order = dests(page)
    check("設定で並べ替えると撮る画面も替わる（未整理が2番目）", order[:2] == ["レシート", "未整理"], order)
    check("隠した請求書は撮る画面に出ない", "請求書" not in order)
    n = len(drive.uploads())
    page.click(".dest:has-text('未整理')")
    shoot_send(page)
    wait_idle(page)
    last = drive.uploads()[-1]
    mf = drive.folder(month_now(), subs["未整理"])
    check("未整理を月ごとにすると月のフォルダに入る", last["parents"] == [mf])
    check("ファイル名を「送り先＋日付＋時刻」にできる", last["name"].startswith("未整理_"), last["name"])
    # ---- どんなファイルでも送れる（HTML・PDF・CSV） ----
    (pick / "page.html").write_bytes(b"<html><body>test</body></html>")
    PDF = b"%PDF-1.4" + b"\x0a" + b"%test" + b"\x0a"
    (pick / "doc.pdf").write_bytes(PDF)
    (pick / "data.csv").write_bytes(b"a,b" + b"\x0a" + b"1,2" + b"\x0a")
    page.click("#pickBtn")
    with page.expect_file_chooser() as fc:
        page.click("#addFile")
    fc.value.set_files([str(pick / x) for x in ["page.html", "doc.pdf", "data.csv"]])
    page.wait_for_function("window.__dcc.outbox.drafts().length === 3 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=20000)
    exts = page.eval_on_selector_all("#grid .cell .icon.ext", "els => els.map(e => e.textContent)")
    check("HTML・PDF・CSV も入り、一覧では拡張子で見分けられる", sorted(exts) == ["CSV", "HTML", "PDF"], exts)
    page.screenshot(path=str(OUT / "03b_any_files.png"))
    n = len(drive.uploads())
    page.click("#batchSend")
    wait_idle(page)
    ups = drive.uploads()[n:]
    got = sorted((u["name"].rsplit(".", 1)[1], u["mimeType"]) for u in ups)
    check("HTML・PDF・CSV が元のまま（種類と拡張子そのまま）届く", got == [("csv", "text/csv"), ("html", "text/html"), ("pdf", "application/pdf")]
          and any(drive.data(u) == PDF for u in ups), got)
    # 上限（設定で 10MB にした）
    (pick / "big.m4a").write_bytes(os.urandom(11 * MB))
    page.set_input_files("#pickInput", [str(pick / "big.m4a")])
    page.wait_for_timeout(800)
    check("上限 10MB を超えるものは入らず知らせる", page.evaluate("window.__dcc.outbox.drafts().length") == 0 and "上限" in page.inner_text("#queue"))
    page.click("#pickBtn")
    check("「送るもの」の画面でも、上限の知らせが見える", toast_seen(page, "上限"))
    page.screenshot(path=str(OUT / "03c_note_batch.png"))
    page.click("#toast button")
    check("知らせを押すと消える", page.query_selector("#toast button") is None)
    page.click("#batchBack")

    # ---- Android の戻るキーで1つ前の画面へ（アプリから出ない） ----
    page.wait_for_function(READY, timeout=15000)
    page.click("#shutter")
    page.wait_for_selector("#review:not([hidden])")
    n = len(drive.uploads())
    page.go_back()
    page.wait_for_selector("#review", state="hidden")
    check("確認画面で戻るキー → 撮る画面（送らない）", page.url.startswith(URL) and len(drive.uploads()) == n and page.is_visible("#shutter"))
    page.click("#modeBtn")
    page.wait_for_function(READY, timeout=15000)
    page.click("#shutter")
    page.wait_for_function("window.__dcc.outbox.drafts().length === 1 && !window.__dcc.outbox.drafts()[0].saving", timeout=20000)
    page.click("#batchBtn")
    page.click("#grid .cell >> nth=0")
    page.wait_for_selector("#viewer:not([hidden])")
    page.go_back()
    page.wait_for_selector("#viewer", state="hidden")
    check("大きく見る画面で戻るキー → 送るものの画面", page.is_visible("#batch"))
    page.go_back()
    page.wait_for_selector("#batch", state="hidden")
    check("送るものの画面で戻るキー → 撮る画面（撮ったものは残る）", page.url.startswith(URL) and page.inner_text("#batchCount") == "1枚")
    page.click("#batchBtn")
    check("1件のときは［送る］", page.inner_text("#batchSend") == "送る", page.inner_text("#batchSend"))
    page.click("#grid .cell >> nth=0")
    page.click("#viewBack")
    check("大きく見る画面の［← 戻る］→ 送るものの画面", page.is_hidden("#viewer") and page.is_visible("#batch"))
    page.click("#grid .cell .del")
    page.click("#batchBack")
    page.click("#modeBtn")
    page.click("#gear")
    page.wait_for_selector("#settings:not([hidden])")
    page.go_back()
    page.wait_for_selector("#settings", state="hidden")
    check("設定で戻るキー → 撮る画面", page.url.startswith(URL) and page.is_visible("#shutter"))

    # ---- 幅 380 で上の段が折り返さない ----
    tw = page.evaluate("""() => { const a = document.getElementById('account'), s = a.textContent, out = [];
        const wraps = (id) => { const e = document.getElementById(id), h = e.offsetHeight; e.style.whiteSpace = 'nowrap'; const h2 = e.offsetHeight; e.style.whiteSpace = ''; return h !== h2; };
        for (const t of ['● ログイン中', 'ログイン（切れています）']) { a.textContent = t;
          for (const id of ['gear', 'openFolder', 'account', 'pickBtn', 'modeBtn']) if (wraps(id)) out.push(t + ':' + id);
          if (a.getBoundingClientRect().right > innerWidth) out.push(t + ':はみ出し'); }
        a.textContent = s; return out; }""")
    check("幅380でボタンの文字が折り返さず、はみ出さない", not tw, tw)
    page.screenshot(path=str(OUT / "05_camera.png"))

    # ---- 全部消す → はじめての設定 ----
    page.click("#gear")
    page.click("#settings button:has-text('このアプリの設定を全部消す')")
    page.go_back()
    page.wait_for_timeout(300)
    check("確かめの窓で戻るキー → 窓だけ閉じる（設定の画面のまま・何も消えない）", page.is_hidden("#confirm") and page.is_visible("#settings")
          and page.evaluate("localStorage.getItem('dcc2.settings')") is not None)
    if page.is_visible("#confirm"):
        page.click("#cfNo")
    if page.is_hidden("#settings"):
        page.click("#gear")
    page.click("#settings button:has-text('このアプリの設定を全部消す')")
    page.click("#cfYes")
    page.wait_for_selector("#setup:not([hidden])")
    check("全部消すと、はじめての設定に戻る", page.evaluate("localStorage.getItem('dcc2.settings')") is None)
    check("ページのエラーなし（はじめての人）", not errors, "; ".join(errors))
    ctx.close()


def scenario_pilot(browser):
    """パイロット版の設定がある状態で開く → 引き継がれ、はじめての設定が出ない"""
    drive = FakeDrive(OUT)
    root = "fldROOT01"
    drive.files[root] = {"id": root, "name": "データ直行カメラ", "mimeType": FOLDER, "parents": ["root"], "trashed": False}
    sub = {}
    for n in ["未整理", "自治会", "光熱費", "ノート", "町内会"]:
        fid = "fld" + str(len(sub)) + "x"
        drive.files[fid] = {"id": fid, "name": n, "mimeType": FOLDER, "parents": [root], "trashed": False}
        sub[n] = fid
    exp = int(time.time() * 1000) + 3000 * 1000
    pilot = {"dcc.folders": {"root": root, "sub": sub}, "dcc.custom": ["町内会"], "dcc.dest": "自治会",
             "dcc.email": "tester@example.com", "dcc.mode": "burst", "dcc.token": {"access_token": "pilot-token", "expires_at": exp}}
    init = ("if (!localStorage.getItem('dcc2.settings') && !localStorage.getItem('dcc.folders')) {"
            f"const P = {json.dumps(pilot, ensure_ascii=False)};"
            "for (const k in P) localStorage.setItem(k, JSON.stringify(P[k])); }")
    ctx, page, errors = new_page(browser, drive, init=init)
    page.goto(URL)
    page.wait_for_function("window.__dcc", timeout=15000)
    page.wait_for_timeout(1000)
    check("パイロット版の設定があれば、はじめての設定は出ない", page.is_hidden("#setup"))
    check("パイロット版の送り先がそのまま並ぶ", dests(page) == ["未整理", "自治会", "光熱費", "ノート", "町内会"], dests(page))
    check("最後に選んだ送り先（自治会）が引き継がれる", selected(page) == "自治会")
    check("モード（連続）が引き継がれる", "連続" in page.inner_text("#modeBtn b"))
    check("ログインが引き継がれる（ログイン中）", "ログイン中" in page.inner_text("#account"))
    check("パイロット版の設定は消さない", page.evaluate("localStorage.getItem('dcc.folders')") is not None)
    page.click("#modeBtn")
    shoot_send(page)
    wait_idle(page)
    check("ログインの窓なしで自治会に送れる", drive.uploads() and drive.uploads()[-1]["parents"] == [sub["自治会"]] and page.evaluate("window.__tokenRequests") == 0)
    page.click("#gear")
    page.click("#settings button:has-text('このアプリの設定を全部消す')")
    page.click("#cfYes")
    page.wait_for_selector("#setup:not([hidden])")
    page.reload()
    page.wait_for_function("window.__dcc", timeout=15000)
    check("全部消して開き直しても、前のバージョンの設定は戻らない（はじめての設定が出る・前のバージョンの設定は残る）",
          page.is_visible("#setup") and page.evaluate("localStorage.getItem('dcc.folders')") is not None)
    check("ページのエラーなし（引き継ぎ）", not errors, "; ".join(errors))
    ctx.close()


def scenario_cellular(browser):
    """モバイル回線のあいだは、大きいものを Wi-Fi まで待たせる"""
    drive = FakeDrive(OUT)
    init = """
      (() => { const listeners = [];
        const conn = { type: 'cellular', addEventListener: (t, f) => listeners.push(f) };
        Object.defineProperty(navigator, 'connection', { get: () => conn });
        window.__toWifi = () => { conn.type = 'wifi'; listeners.forEach(f => f()); }; })();
    """
    ctx, page, errors = new_page(browser, drive, init=init)
    page.goto(URL)
    page.click(".tpl:has-text('自分で決める')")
    page.click("#setup button:has-text('次へ')")
    page.click("#setup button:has-text('Google ドライブとつなぐ')")
    page.click("#setup button:has-text('撮りはじめる')")
    big = OUT / "pick" / "wifi.mp4"
    big.parent.mkdir(exist_ok=True)
    big.write_bytes(os.urandom(25 * MB))
    page.click("#pickBtn")
    page.set_input_files("#pickInput", [str(big)])
    page.wait_for_selector("#batch:not([hidden])", timeout=30000)
    page.wait_for_function("window.__dcc.outbox.drafts().length === 1", timeout=30000)
    page.wait_for_function("window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=30000)
    shoot_n = len(drive.uploads())
    page.click("#batchSend")
    page.wait_for_function("window.__dcc.outbox.list().some(i => i.state === 'waitWifi')", timeout=15000)
    page.wait_for_selector("#queue li.wait:has-text('Wi-Fi を待っています')", timeout=5000)
    check("モバイル回線では 20MB 以上を待たせ「Wi-Fi を待っています」と出る", "Wi-Fi を待っています" in page.inner_text("#queue") and len(drive.uploads()) == shoot_n,
          f"queue={page.inner_text('#queue')!r} uploads={len(drive.uploads())}/{shoot_n} batch_hidden={page.is_hidden('#batch')}")
    shoot_send(page)
    page.wait_for_function(f"window.__dcc.outbox.list().filter(i => i.state !== 'draft' && i.state !== 'waitWifi').length === 0", timeout=20000)
    check("小さい写真はモバイル回線でも送る", len(drive.uploads()) == shoot_n + 1)
    page.evaluate("window.__toWifi()")
    wait_idle(page, 60000)
    check("Wi-Fi になると送られる", len(drive.uploads()) == shoot_n + 2 and drive.uploads()[-1]["size"] == 25 * MB)
    check("ページのエラーなし（モバイル回線）", not errors, "; ".join(errors))
    ctx.close()


FAST = {"js/config.js": [(r"API_MS: \d+", "API_MS: 1500"), (r"STALL_MS: \d+", "STALL_MS: 1500"), (r"REPLY_MS: \d+", "REPLY_MS: 1500"),
                             (r"ALIVE_MS: \d+", "ALIVE_MS: 0"), (r"RETRY_MS: \[[^\]]*\]", "RETRY_MS: [300, 300, 300]")]}
PUT_FAIL = """
  (() => { const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v) {
      if (window.__putFail && window.__putFail(v)) throw new DOMException('full', 'QuotaExceededError');
      return orig.apply(this, arguments); }; })();
"""


def quick_setup(page, name="自分で決める"):
    page.goto(URL)
    page.click(f".tpl:has-text('{name}')")
    page.click("#setup button:has-text('次へ')")
    page.click("#setup button:has-text('Google ドライブとつなぐ')")
    page.click("#setup button:has-text('撮りはじめる')")


def states(page):
    return page.evaluate("window.__dcc.outbox.list().map(i => i.state + (i.lastError ? ':' + i.lastError : ''))")


def toast_seen(page, word):
    """知らせが、ほかの画面に隠れずに見えているか（その場所を押したら知らせに当たるか）"""
    page.wait_for_timeout(200)
    return page.evaluate("""(word) => { const b = [...document.querySelectorAll('#toast button')].find(x => x.textContent.includes(word)); if (!b) return false;
        const r = b.getBoundingClientRect(); return r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === b; }""", word)


def tidy(page):
    """前の確かめで残ったものを片づける（次の確かめに響かないように）"""
    page.evaluate("window.__dcc.outbox.list().forEach(i => window.__dcc.outbox.removeDraft(i.id))")
    page.reload()
    page.wait_for_function("window.__dcc", timeout=15000)


def step(label, fn):
    """1つが失敗しても、次の確かめに進む"""
    try:
        r = fn()
        ok, detail = r if isinstance(r, tuple) else (r, "")
    except Exception as e:
        ok, detail = False, repr(e)[:200]
    check(label, ok, detail)


def scenario_reopen(browser):
    """待っているあいだに閉じて開き直すと、自動で送り始める（レビュー #1）"""
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)
    quick_setup(page)

    def net():
        ctx.set_offline(True); drive.offline = True
        shoot_send(page)
        page.wait_for_function("window.__dcc.outbox.list().some(i => i.state === 'waitNet')", timeout=15000)
        page.wait_for_timeout(500)
        page.goto("about:blank")                      # 閉じる
        drive.offline = False; ctx.set_offline(False)  # 閉じているあいだに電波が戻る
        n = len(drive.uploads())
        page.goto(URL)
        page.wait_for_function("window.__dcc", timeout=15000)
        page.wait_for_timeout(4000)
        return len(drive.uploads()) == n + 1, states(page)
    step("「電波を待っています」のまま閉じても、開き直すと自動で送る（#1）", net)
    check("ページのエラーなし（開き直し）", not errors, "; ".join(errors))
    ctx.close()

    drive = FakeDrive(OUT)
    init = """Object.defineProperty(navigator, 'connection', { get: () => ({ type: localStorage.getItem('__net') || 'cellular', addEventListener() {} }) });"""
    ctx, page, errors = new_page(browser, drive, init=init, patch=FAST)
    quick_setup(page)

    def wifi():
        big = OUT / "pick" / "wifi2.mp4"
        big.parent.mkdir(exist_ok=True)
        big.write_bytes(os.urandom(21 * MB))
        page.click("#pickBtn")
        page.set_input_files("#pickInput", [str(big)])
        page.wait_for_function("window.__dcc.outbox.drafts().length === 1 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=30000)
        page.click("#batchSend")
        page.wait_for_function("window.__dcc.outbox.list().some(i => i.state === 'waitWifi')", timeout=15000)
        page.wait_for_timeout(800)
        page.reload()
        page.wait_for_function("window.__dcc", timeout=15000)
        page.wait_for_timeout(2000)
        still = len(drive.uploads()) == 0 and "Wi-Fi を待っています" in page.inner_text("#queue")
        page.evaluate("localStorage.setItem('__net', 'wifi')")   # 閉じているあいだに Wi-Fi になる
        page.reload()
        page.wait_for_function("window.__dcc", timeout=15000)
        page.wait_for_timeout(6000)
        return still and len(drive.uploads()) == 1, (still, states(page))
    step("「Wi-Fi を待っています」のまま閉じたら、モバイル回線では待ち続け、Wi-Fi で開き直すと自動で送る（#1）", wifi)
    ctx.close()


def scenario_net(browser):
    """つながっているふり・答えの途中切れ・混雑・受付切れ・月のフォルダ（レビュー #3 #4 #7 #10 #13）"""
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)
    quick_setup(page, "レシート・経費")
    root = drive.folder("データ直行カメラ", "root")
    subs = {n: drive.folder(n, root) for n in ["未整理", "レシート"]}

    def hang():
        n = len(drive.uploads())
        drive.hang_next_upload = 1
        shoot_send(page)
        page.wait_for_timeout(300)
        shoot_send(page)
        wait_idle(page, 12000)
        return len(drive.uploads()) == n + 2, states(page)
    step("送信に答えが来なければ時間切れにしてやり直し、後ろの1枚も止まらない（#3）", hang)
    tidy(page)

    def cut():
        seen = drive.uploads_seen
        drive.cut_next_reply = 1
        shoot_send(page)
        wait_idle(page, 8000)
        return drive.uploads_seen == seen + 1, f"seen +{drive.uploads_seen - seen}"
    step("答えが途中で切れても「送れませんでした」にせず、届いていれば送り直さない（#13）", cut)
    tidy(page)

    def rate():
        n = len(drive.uploads())
        drive.fail_next_upload, drive.fail_status, drive.fail_reason = 1, 403, "userRateLimitExceeded"
        shoot_send(page)
        wait_idle(page, 8000)
        return len(drive.uploads()) == n + 1, states(page)
    step("Google の「使いすぎ」（userRateLimitExceeded）は、自動でやり直す（#4）", rate)
    drive.fail_reason = None
    tidy(page)

    def month():
        page.click(".dest:has-text('レシート')")
        shoot_send(page); wait_idle(page)
        old = drive.folder(month_now(), subs["レシート"])
        out = []
        for how in ("ゴミ箱", "完全に消す"):
            if how == "ゴミ箱":
                drive.trash(old)                       # 月のフォルダだけを、ドライブでゴミ箱に入れた
            else:
                del drive.files[old]                   # ゴミ箱からも消した
            n = len(drive.uploads())
            shoot_send(page)
            wait_idle(page, 8000)
            new = drive.folder(month_now(), subs["レシート"])
            out.append((how, bool(new and new != old and len(drive.uploads()) == n + 1 and drive.uploads()[-1]["parents"] == [new])))
            old = new
        return all(ok for _, ok in out) and not drive.lost(), (out, drive.lost(), states(page))
    step("月のフォルダがゴミ箱に入れられた・完全に消されたら、作り直して送る（#10）", month)
    tidy(page)

    def big_trash():
        # 大きいファイルを分けて送っている途中で、送り先がゴミ箱に入れられた
        mv = OUT / "pick" / "trash.mp4"
        mv.parent.mkdir(exist_ok=True)
        mv.write_bytes(os.urandom(9 * MB))
        page.click(".dest:has-text('通帳')")
        drive.abort_chunk_at = 8 * MB
        page.click("#pickBtn")
        page.set_input_files("#pickInput", [str(mv)])
        page.wait_for_function("window.__dcc.outbox.drafts().length === 1 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=30000)
        n = len(drive.uploads())
        page.click("#batchSend")
        for _ in range(100):                           # 2回目の分が切れたところで、ゴミ箱に入れる
            if drive.abort_chunk_at is None:
                break
            page.wait_for_timeout(20)
        drive.trash(drive.folder("通帳", root))
        page.click("#queue li.failed button:has-text('未整理へ')", timeout=8000)
        wait_idle(page, 20000)
        return len(drive.uploads()) == n + 1 and drive.uploads()[-1]["parents"] == [subs["未整理"]] and not drive.lost(), drive.lost()
    step("分けて送る途中で送り先がゴミ箱に入れられたら、［未整理へ］で未整理に届く", big_trash)
    tidy(page)
    page.click(".dest:has-text('未整理')")

    def session():
        # 全部届いたあと、答えが返る前に切れて、受付も切れた
        mv = OUT / "pick" / "sess.mp4"
        mv.parent.mkdir(exist_ok=True)
        mv.write_bytes(os.urandom(9 * MB))
        seen = drive.uploads_seen
        orig = drive.handle
        st = {"dropped": False}

        def handle(route, request):
            if not st["dropped"] and request.method == "PUT" and request.headers.get("content-range", "").startswith(f"bytes {8 * MB}-"):
                st["dropped"] = True
                sid = re.search(r"upload_id=(\w+)", request.url).group(1)
                s = drive.sessions.pop(sid)           # 受付は切れた
                drive._store(s["meta"], s["data"] + (request.post_data_buffer or b""))   # でもファイルは届いている
                return route.abort()
            return orig(route, request)
        ctx.route(re.compile(r"^https://www\.googleapis\.com/.*"), handle)
        page.click("#pickBtn")
        page.set_input_files("#pickInput", [str(mv)])
        page.wait_for_function("window.__dcc.outbox.drafts().length === 1 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=30000)
        page.click("#batchSend")
        wait_idle(page, 20000)
        return st["dropped"] and drive.uploads_seen == seen + 1, f"dropped={st['dropped']} seen +{drive.uploads_seen - seen}"
    step("分けて送る受付が切れていても、届いていれば二重に上げない（#7）", session)
    check("ページのエラーなし（つながらない）", not errors, "; ".join(errors))
    ctx.close()


def scenario_discard(browser):
    """「送れませんでした」を消す（レビュー #11）"""
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)
    quick_setup(page)

    def discard():
        drive.fail_next_upload, drive.fail_status = 1, 400
        n = len(drive.uploads())
        shoot_send(page)
        page.wait_for_selector("#queue li.failed", timeout=8000)
        page.screenshot(path=str(OUT / "06_failed.png"))
        page.click("#gear")
        page.click("#settings .item:has-text('Google ドライブ') button:has-text('外す')")
        check("設定で［外す］が断られた理由が、設定の画面で見える", toast_seen(page, "外せません") and page.is_hidden("#confirm"))
        page.screenshot(path=str(OUT / "09_note_settings.png"))
        page.click("#settings button:has-text('このアプリの設定を全部消す')")
        check("［全部消す］が断られた理由も、設定の画面で見える", toast_seen(page, "消せません") and page.is_hidden("#confirm"))
        page.evaluate("document.getElementById('settings').scrollTop = 0")
        page.click("#settings button:has-text('← 戻る')")
        check("撮る画面に戻ると、手前の知らせは引っ込む（撮る画面の行に出る）", not page.is_visible("#toast") and "外せません" in page.inner_text("#queue"))
        page.click("#queue li.failed button:has-text('消す')", timeout=3000)
        page.wait_for_selector("#confirm:not([hidden])")
        page.screenshot(path=str(OUT / "07_discard.png"))
        page.click("#cfNo")
        kept = page.evaluate("window.__dcc.outbox.list().length") == 1
        page.click("#queue li.failed button:has-text('消す')")
        page.click("#cfYes")
        page.wait_for_function("window.__dcc.outbox.list().length === 0", timeout=5000)
        page.reload()
        page.wait_for_function("window.__dcc", timeout=15000)
        page.wait_for_timeout(800)
        gone = page.evaluate("window.__dcc.outbox.list().length") == 0
        page.click("#gear")
        page.click("#settings .item:has-text('Google ドライブ') button:has-text('外す')")
        page.wait_for_selector("#confirm:not([hidden])", timeout=3000)   # 外す確かめの窓まで進める
        page.click("#cfNo")
        page.click("#settings button:has-text('← 戻る')")
        return kept and gone and len(drive.uploads()) == n, (kept, gone)
    step("「送れませんでした」を［消す］で消せて、つなぎ先を外せるようになる（#11）", discard)

    def narrow():
        drive.trash(drive.folder("未整理", drive.folder("データ直行カメラ", "root")))
        shoot_send(page)
        page.wait_for_selector("#queue li.failed button:has-text('未整理へ')", timeout=8000)
        page.screenshot(path=str(OUT / "08_failed3.png"))
        out = page.evaluate("""() => { const li = document.querySelector('#queue li.failed'), r = li.getBoundingClientRect();
            const bs = [...li.querySelectorAll('button')].map(b => b.getBoundingClientRect());
            return { n: bs.length, inside: bs.every(b => b.left >= r.left && b.right <= r.right + 0.5), name: li.querySelector('.nm').getBoundingClientRect().width }; }""")
        return out["n"] == 3 and out["inside"] and out["name"] >= 120, out
    step("ボタンが3つ並んでも、幅380ではみ出さず名前が読める", narrow)
    check("ページのエラーなし（消す）", not errors, "; ".join(errors))
    ctx.close()


def scenario_stop(browser):
    """送信を待っているものをやめる（v0.5.8）: 1件は確かめの窓、2件以上は一覧から"""
    row_ok = """() => { const li = document.querySelector('#queue li.wait'), r = li.getBoundingClientRect();
        const bs = [...li.querySelectorAll('button')].map(b => b.getBoundingClientRect());
        return bs.length === 2 && bs.every(b => b.left >= r.left && b.right <= r.right + 0.5) && li.querySelector('.nm').getBoundingClientRect().width >= 150; }"""
    # ---- Wi-Fi 待ち（1件） ----
    drive = FakeDrive(OUT)
    init = "Object.defineProperty(navigator, 'connection', { get: () => ({ type: 'cellular', addEventListener() {} }) });"
    ctx, page, errors = new_page(browser, drive, init=init, patch=FAST)
    quick_setup(page)

    def wifi():
        big = OUT / "pick" / "stop.mp4"
        big.parent.mkdir(exist_ok=True)
        big.write_bytes(os.urandom(21 * MB))
        page.click("#pickBtn")
        page.set_input_files("#pickInput", [str(big)])
        page.wait_for_function("window.__dcc.outbox.drafts().length === 1 && window.__dcc.outbox.drafts().every(i => !i.saving)", timeout=30000)
        page.click("#batchSend")
        page.wait_for_selector("#queue li.wait:has-text('Wi-Fi を待っています')", timeout=15000)
        page.screenshot(path=str(OUT / "10_stop_wifi.png"))
        layout = page.evaluate(row_ok)
        page.click("#queue li.wait button:has-text('やめる')")
        text = page.inner_text("#cfText")
        page.screenshot(path=str(OUT / "13_stop_confirm.png"))
        label = page.inner_text("#cfNo")
        page.click("#cfNo")
        kept = page.evaluate("window.__dcc.outbox.list().length") == 1
        page.click("#queue li.wait button:has-text('やめる')")
        page.click("#cfYes")
        page.wait_for_function("window.__dcc.outbox.list().length === 0", timeout=5000)
        page.reload(); page.wait_for_function("window.__dcc", timeout=15000); page.wait_for_timeout(800)
        gone = page.evaluate("window.__dcc.outbox.list().length") == 0
        return label == "消さない" and layout and kept and gone and "元のファイルは消えません" in text and not drive.uploads(), (layout, kept, gone, text)
    step("Wi-Fi を待っている動画を［やめる］で消せる（窓で［消さない］なら残る）", wifi)
    ctx.close()

    # ---- 電波待ち（3件のうち1件だけ） ----
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)
    quick_setup(page)

    def wait_net(n):
        ctx.set_offline(True); drive.offline = True
        for _ in range(n):
            shoot_send(page)
            page.wait_for_timeout(1100)     # 名前（秒）を変える
        page.wait_for_function(f"window.__dcc.outbox.list().filter(i => i.state === 'waitNet').length === {n}", timeout=15000)

    def some():
        wait_net(3)
        names = page.evaluate("window.__dcc.outbox.list().map(i => i.name)")
        page.click("#queue li.wait button:has-text('やめる')")
        page.wait_for_selector("#waitSheet:not([hidden])", timeout=3000)
        page.screenshot(path=str(OUT / "11_stop_list.png"))
        rows = len(page.query_selector_all("#waitList .wrow"))
        pics = page.eval_on_selector_all("#waitList .wrow img", "els => els.filter(e => e.naturalWidth > 0).length")
        page.click(f"#waitList button[aria-label='{names[1]}を消す']")
        page.click("#cfYes")
        page.wait_for_function("document.querySelectorAll('#waitList .wrow').length === 2", timeout=5000)
        page.go_back()
        page.wait_for_selector("#waitSheet", state="hidden")
        drive.offline = False; ctx.set_offline(False)
        wait_idle(page, 20000)
        sent = sorted(u["name"] for u in drive.uploads())
        return rows == 3 and pics == 3 and sent == sorted([names[0], names[2]]), (rows, pics, names, sent)
    step("電波を待っている3件のうち1件だけをやめ、残りの2件は電波が戻ると届く（一覧は戻るキーで閉じる）", some)
    tidy(page)

    def every():
        n = len(drive.uploads())
        wait_net(2)
        page.click("#queue li.wait button:has-text('やめる')")
        page.click("#waitAll")
        page.click("#cfYes")
        page.wait_for_function("window.__dcc.outbox.list().length === 0", timeout=5000)
        page.wait_for_timeout(300)
        closed = page.is_hidden("#waitSheet")
        drive.offline = False; ctx.set_offline(False)
        page.wait_for_timeout(1500)
        return closed and len(drive.uploads()) == n, (closed, len(drive.uploads()) - n)
    step("［2件とも消す］でまとめてやめられ、一覧が閉じる", every)
    tidy(page)

    def late():
        n = len(drive.uploads())
        wait_net(1)
        page.click("#queue li.wait button:has-text('やめる')")
        page.wait_for_selector("#confirm:not([hidden])")
        drive.offline = False; ctx.set_offline(False)      # 確かめの窓のあいだに電波が戻り、送り終える
        wait_idle(page, 20000)
        page.click("#cfYes")
        page.wait_for_selector("#queue li.note:has-text('消していません')", timeout=5000)
        return len(drive.uploads()) == n + 1, len(drive.uploads()) - n
    step("確かめの窓を出しているあいだに送り終えたら、消したことにせず知らせる", late)
    tidy(page)

    def login():
        drive.unauth_next = 1
        n = len(drive.uploads())
        shoot_send(page)
        page.wait_for_selector("#queue li.wait button:has-text('ログインして送る')", timeout=15000)
        page.screenshot(path=str(OUT / "12_stop_login.png"))
        layout = page.evaluate(row_ok)
        page.click("#queue li.wait button:has-text('やめる')")
        page.click("#cfYes")
        page.wait_for_function("window.__dcc.outbox.list().length === 0", timeout=5000)
        page.click("#gear")
        page.click("#settings .item:has-text('Google ドライブ') button:has-text('外す')")
        page.wait_for_selector("#confirm:not([hidden])", timeout=3000)
        page.click("#cfNo")
        return layout and len(drive.uploads()) == n, layout
    step("ログイン待ちも［やめる］で消せて、つなぎ先を外せるようになる", login)
    check("ページのエラーなし（やめる）", not errors, "; ".join(errors))
    ctx.close()


FAKE_APP = """
(() => {
  // Android アプリのふり（js/platform.js が見る window.Capacitor と、スマホの部品の偽物）。本物の動きは 2026-12-09 に Xperia で確かめた
  const L = (window.__appLog = []);
  const S = (window.__appState = { n: 0, tok: 0, torch: 'off', box: null });
  const granted = () => localStorage.getItem('__granted') === '1';
  const CameraPreview = {
    async checkPermissions() { return { camera: localStorage.getItem('__camDenied') ? 'denied' : 'granted' }; },
    async requestPermissions() { return { camera: localStorage.getItem('__camDenied') ? 'denied' : 'granted' }; },
    async start(o) { L.push(['start', o.y, o.width, o.height]); S.box = o; },
    async getPreviewSize() { return { x: S.box.x, y: S.box.y + 24, width: S.box.width, height: S.box.height }; },   // 本物は上端をステータスバーのぶん二重に足す
    async stop() { L.push(['stop']); },
    async setFocus(p) { L.push(['focus', p.x, p.y]); },
    async setFlashMode(o) { S.torch = o.flashMode; },
    async capture(o) { L.push(['capture', o.orientation]); return { value: '/data/cache/' + (++S.n) + '.jpg' }; },
    async deleteFile(o) { L.push(['delete', o.path]); },
  };
  const DriveAuth = {
    async getToken(o) { L.push(['token', !!o.interactive]); if (!granted() && !o.interactive) return { needsLogin: true };
      const shown = !granted(); localStorage.setItem('__granted', '1'); return { token: 'app-' + (++S.tok), shownWindow: shown }; },
    async clearToken(o) { L.push(['clear', o.token]); },
  };
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { CameraPreview, DriveAuth },
    convertFileSrc: (p) => 'https://gjm8.github.io/__appfile' + p };
  window.__swCalls = 0;
  if (navigator.serviceWorker) navigator.serviceWorker.register = () => { window.__swCalls++; return Promise.resolve(); };
})();
"""


def scenario_app(browser):
    """Android アプリのとき（v0.6.0）: スマホ本来のカメラとログインの部品を使う（偽物で、本物にはつながない）"""
    from PIL import Image
    import io
    buf = io.BytesIO()
    Image.new("RGB", (600, 800), (40, 120, 200)).save(buf, "JPEG", quality=85)
    photo = buf.getvalue()
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, init=FAKE_APP, patch=FAST)
    gis = []
    ctx.route(re.compile(r"^https://accounts\.google\.com/.*"), lambda r: (gis.append(r.request.url), r.abort()))
    ctx.route(re.compile(r"^https://gjm8\.github\.io/__appfile/.*"), lambda r: r.fulfill(body=photo, content_type="image/jpeg"))
    log = lambda: page.evaluate("window.__appLog.splice(0)")   # noqa: E731

    def setup():
        quick_setup(page)
        page.wait_for_function("window.__dcc && window.__dcc.camera.ready", timeout=10000)
        L = log()
        return (page.evaluate("window.__dcc.isApp") and ["token", True] in L and "ログイン中" in page.inner_text("#account")
                and page.evaluate("document.documentElement.classList.contains('nativeCam')") and page.is_visible("#torch")
                and not gis and page.evaluate("window.__swCalls") == 0), (L, gis)
    step("アプリ: はじめての設定で一度だけ許可の画面を出してつなぎ、ログインの部品（Web 用）や sw.js は使わない", setup)

    def place():
        first = page.evaluate("localStorage.getItem('dcc2.camDy')")
        page.reload(); page.wait_for_function("window.__dcc && window.__dcc.camera.ready", timeout=10000)
        L = log(); starts = [x for x in L if x[0] == "start"]
        top = page.evaluate("document.getElementById('camHole').getBoundingClientRect().top")
        return first == "24" and len(starts) == 1 and abs(starts[0][1] - (top - 24)) <= 1 and abs(starts[0][2] * 4 / 3 - starts[0][3]) <= 2, (first, starts, top)
    step("アプリ: 映像のずれを1回目に測って直し、次からは開き直さない。映像は写真と同じ 3:4", place)

    def focus_torch():
        box = page.locator("#finder").bounding_box()
        page.mouse.click(box["x"] + box["width"] * 0.25, box["y"] + box["height"] * 0.75)
        page.click("#torch"); page.wait_for_timeout(200)
        on = page.evaluate("window.__appState.torch") == "torch" and "on" in page.get_attribute("#torch", "class")
        page.click("#torch"); page.wait_for_timeout(200)
        off = page.evaluate("window.__appState.torch") == "off"
        f = [x for x in log() if x[0] == "focus"]
        return on and off and f and abs(f[0][1] - 0.25) < 0.02 and abs(f[0][2] - 0.75) < 0.02, (on, off, f)
    step("アプリ: 押した所にピント（0〜1 の位置で渡す）・ライトの入り切り", focus_torch)

    def shoot():
        n = len(drive.uploads())
        shoot_send(page); wait_idle(page)
        L = log(); up = drive.uploads()[n:]
        return (len(up) == 1 and drive.data(up[0]) == photo and ["capture", "preview"] in L and any(x[0] == "delete" for x in L)), L
    step("アプリ: 撮った写真（向きは画面に合わせる）がそのまま届き、一時ファイルは消す", shoot)

    def burst():
        n = len(drive.uploads())
        page.click("#modeBtn")
        for _ in range(2):
            page.wait_for_function(READY, timeout=10000); page.click("#shutter")
        page.wait_for_function("window.__dcc.outbox.drafts().length === 2 && window.__dcc.outbox.drafts().every(i => i.saved && !i.saving && i.view)", timeout=15000)
        page.click("#batchBtn"); page.click("#batchSend"); wait_idle(page); page.click("#modeBtn")
        return len(drive.uploads()) == n + 2, len(drive.uploads()) - n
    step("アプリ: 連続で撮って送れる（一覧の絵は写真から作る）", burst)

    def silent():
        log(); n = len(drive.uploads())
        page.evaluate("() => { const k = 'dcc2.gdrive.c1', t = JSON.parse(localStorage.getItem(k)); t.expires_at = Date.now() - 1000; localStorage.setItem(k, JSON.stringify(t)); }")
        shoot_send(page); wait_idle(page)
        L = log()
        return len(drive.uploads()) == n + 1 and ["token", False] in L and ["token", True] not in L and "ログインが切れています" not in page.inner_text("#queue"), L
    step("アプリ: 1時間の許可が切れても、窓を出さずに取り直して送る", silent)

    def unauth():
        log(); n = len(drive.uploads())
        drive.unauth_next = 1
        shoot_send(page); wait_idle(page)
        L = log()
        return len(drive.uploads()) == n + 1 and any(x[0] == "clear" for x in L) and "ログインが切れています" not in page.inner_text("#queue"), L
    step("アプリ: 許可が使えなくなっていたら（401）、捨てて取り直し、そのまま送る", unauth)

    def revoked():
        n = len(drive.uploads())
        page.evaluate("() => { localStorage.removeItem('__granted'); localStorage.removeItem('dcc2.gdrive.c1'); localStorage.removeItem('dcc2.gdrive.c1.granted'); }")
        page.reload(); page.wait_for_function("window.__dcc && window.__dcc.camera.ready", timeout=10000)
        log(); shoot_send(page); wait_idle(page)
        L = log()
        return len(drive.uploads()) == n + 1 and ["token", True] in L, (len(drive.uploads()) - n, L)
    step("アプリ: スマホで許可が取り消されていたら、［送る］を押したときに許可の画面を出して送る", revoked)

    def denied():
        page.evaluate("localStorage.setItem('__camDenied', '1')")
        page.reload(); page.wait_for_function("window.__dcc", timeout=10000)
        page.wait_for_selector("#camMsg:not([hidden])", timeout=10000)
        t = page.inner_text("#camMsg")
        page.evaluate("localStorage.removeItem('__camDenied')")
        return "スマホの設定" in t and page.is_hidden("#torch") and not page.evaluate("document.documentElement.classList.contains('nativeCam')"), t
    step("アプリ: カメラが許可されていなければ、スマホの設定での直し方を出す", denied)
    check("ページのエラーなし（アプリ）", not errors, "; ".join(errors))
    page.screenshot(path=str(OUT / "14_app.png"))
    ctx.close()


def scenario_storage(browser):
    """端末に保存できないとき（レビュー #2 #5 #6）"""
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, init=PUT_FAIL, patch=FAST)
    page.on("dialog", lambda d: d.accept())
    quick_setup(page)

    def sending():
        n = len(drive.uploads())
        page.evaluate("() => { window.__putFail = (v) => v.state === 'sending'; }")
        shoot_send(page); page.wait_for_timeout(300); shoot_send(page)
        wait_idle(page, 8000)
        return len(drive.uploads()) == n + 2, states(page)
    step("送る途中の記録を保存できなくても、止まらずに送る（#2）", sending)
    page.evaluate("() => { window.__putFail = null; }")

    def single():
        page.reload(); page.wait_for_function("window.__dcc", timeout=15000); wait_idle(page)
        n = len(drive.uploads())
        page.evaluate("() => { window.__putFail = () => true; }")
        shoot_send(page)
        page.wait_for_selector("#queue li.note:has-text('保存できませんでした')", timeout=8000)
        wait_idle(page, 8000)
        return len(drive.uploads()) == n + 1, states(page)
    step("撮った1枚を端末に保存できなくても、捨てずに送って知らせる（#6）", single)
    page.evaluate("() => { window.__putFail = null; }")

    def drafts():
        page.click("#modeBtn")
        for _ in range(2):
            page.wait_for_function(READY, timeout=15000); page.click("#shutter")
        page.wait_for_function("window.__dcc.outbox.drafts().length === 2 && window.__dcc.outbox.drafts().every(i => !i.saving && i.blob)", timeout=20000)
        page.wait_for_timeout(800)
        n = len(drive.uploads())
        drive.offline = True
        page.evaluate("() => { window.__putFail = () => true; }")
        page.click("#batchBtn"); page.click("#batchSend")
        page.wait_for_timeout(2500)
        alive = page.evaluate("window.__dcc.outbox.list().length")
        page.reload()                                  # 送れないまま閉じる → 前に保存したものは残っている
        page.wait_for_function("window.__dcc", timeout=15000)
        left = page.evaluate("window.__dcc.outbox.list().length")
        drive.offline = False
        return alive == 2 and left == 2 and len(drive.uploads()) == n, (alive, left)
    step("送るときに保存し直せなくても、前に保存した写真は消えない（#6）", drafts)
    page.evaluate("window.__dcc.outbox.drafts().forEach(i => window.__dcc.outbox.removeDraft(i.id))")
    page.wait_for_timeout(500)

    def picked():
        page.evaluate("() => { window.__putFail = () => true; }")
        f = OUT / "pick" / "nosave.csv"
        f.parent.mkdir(exist_ok=True)
        f.write_bytes(b"a,b")
        page.click("#pickBtn")
        page.set_input_files("#pickInput", [str(f)])
        page.wait_for_function("window.__dcc.outbox.notes.some(n => n.text.includes('nosave.csv'))", timeout=8000)
        n = page.evaluate("window.__dcc.outbox.list().length")
        page.click("#batchBack")
        return n == 0, n
    step("選んだものを端末に保存できなければ、一覧に残さず知らせる（#5）", picked)

    def burst():
        page.wait_for_function(READY, timeout=15000); page.click("#shutter")
        page.wait_for_selector("#queue li.note:has-text('ページを閉じる前に送ってください')", timeout=8000)
        n = len(drive.uploads())
        page.click("#batchBtn"); page.click("#batchSend")
        wait_idle(page, 8000)
        return len(drive.uploads()) == n + 1, states(page)
    step("連続で撮った写真を保存できなくても、持っておいて送れる（#5）", burst)
    check("ページのエラーなし（保存できない）", not errors, "; ".join(errors))
    ctx.close()


def scenario_login_parts(browser):
    """はじめての設定のやり直し・ログインの部品の読み直し（レビュー #9 #12）"""
    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)

    def twice():
        page.goto(URL)
        page.click(".tpl:has-text('レシート・経費')")
        page.click("#setup button:has-text('次へ')")
        drive.fail_folder_creates = 99
        page.click("#setup button:has-text('Google ドライブとつなぐ')")
        page.wait_for_selector("#setup button:has-text('もう一度つなぐ')", timeout=8000)
        page.click("#setup button:has-text('もう一度つなぐ')")
        page.wait_for_timeout(1000)
        drive.fail_folder_creates = 0
        page.click("#setup button:has-text('もう一度つなぐ')")
        page.wait_for_selector("#setup h1:has-text('準備ができました')", timeout=8000)
        page.click("#setup button:has-text('撮りはじめる')")
        n = page.evaluate("window.__dcc.settings().connections.length")
        return n == 1 and dests(page) == ["未整理", "レシート", "請求書", "通帳"], (n, dests(page))
    step("はじめての設定で［もう一度つなぐ］を押しても、つなぎ先は1つ（#9）", twice)
    ctx.close()

    drive = FakeDrive(OUT)
    ctx, page, errors = new_page(browser, drive, patch=FAST)
    st = {"down": True}
    ctx.route(re.compile(r"^https://accounts\.google\.com/gsi/client.*"), lambda r: r.abort() if st["down"] else r.fallback())

    def gis():
        page.goto(URL)
        page.click(".tpl:has-text('自分で決める')")
        page.click("#setup button:has-text('次へ')")
        page.wait_for_timeout(500)
        page.click("#setup button:has-text('Google ドライブとつなぐ')")
        page.wait_for_selector("#setup button:has-text('もう一度つなぐ')", timeout=8000)
        st["down"] = False
        page.evaluate("window.dispatchEvent(new Event('online'))")   # 電波が戻った
        page.wait_for_timeout(800)
        page.click("#setup button:has-text('もう一度つなぐ')")
        page.wait_for_selector("#setup h1:has-text('準備ができました')", timeout=8000)
        return True
    step("電波なしで開いても、電波が戻るとログインの部品を読み直してログインできる（#12）", gis)
    ctx.close()


def scenario_sw(p):
    """電波なしで開く仕組み（sw.js）: 新しい版に替わる・答えが来ないときは端末の写しで開く（レビュー #14）"""
    st = {"mode": "ok", "ver": "9.0.1"}
    release = threading.Event()

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            if st["mode"] == "hang":
                release.wait(40)
                return
            path = urlpath(self.path)
            f = REPO / path
            if not f.is_file():
                self.send_response(404); self.end_headers(); return
            body = f.read_bytes()
            if path.endswith("config.js"):
                body = re.sub(rb"VERSION: '[^']*'", b"VERSION: '" + st["ver"].encode() + b"'", body)
            ctype = {".js": "text/javascript; charset=utf-8", ".html": "text/html; charset=utf-8", ".png": "image/png"}.get(f.suffix, "application/json")
            self.send_response(200)
            self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass

    def urlpath(u):
        u = u.split("?")[0][len("/data-chokko-camera/"):]
        return u + "index.html" if u == "" or u.endswith("/") else u

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://localhost:{srv.server_address[1]}/data-chokko-camera/"
    browser = p.chromium.launch(channel="chrome", headless=False, args=[
        "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost"])
    ctx = browser.new_context(viewport={"width": 380, "height": 800}, permissions=["camera"])
    page = ctx.new_page()
    ver = lambda: page.inner_text("#ver")   # noqa: E731
    try:
        page.goto(url)
        page.wait_for_function("window.__dcc", timeout=15000)
        page.evaluate("navigator.serviceWorker.ready.then(() => true)")
        page.wait_for_function("navigator.serviceWorker.controller", timeout=15000)
        page.reload(); page.wait_for_function("window.__dcc", timeout=15000)

        def newver():
            st["ver"] = "9.0.2"
            page.reload(); page.wait_for_function("window.__dcc", timeout=15000)
            return ver() == "v9.0.2", ver()
        step("新しい版を上げると、開き直しただけで替わる（sw.js）", newver)

        def hang():
            st["mode"] = "hang"; st["ver"] = "9.0.3"
            t0 = time.time()
            page.goto(url, timeout=15000, wait_until="commit")
            page.wait_for_function("window.__dcc", timeout=15000)
            return ver() == "v9.0.2", f"{ver()} {time.time() - t0:.1f}秒で開いた"
        step("つながっているふりで答えが来なくても、端末の写しで開く（#14）", hang)

        def back():
            st["mode"] = "ok"
            page.goto(url, timeout=15000)
            page.wait_for_function("window.__dcc", timeout=15000)
            return ver() == "v9.0.3", ver()
        step("電波が直ったあとに開き直すと、新しい版に替わる（sw.js）", back)

        def down():
            ctx.set_offline(True)
            page.goto(url, timeout=15000)
            page.wait_for_function("window.__dcc", timeout=15000)
            ctx.set_offline(False)
            return ver() == "v9.0.3", ver()
        step("電波なしでも開く（sw.js）", down)

        def entrances():
            page.goto(url + "next/", timeout=15000)
            page.wait_for_url(url, timeout=8000)
            page.wait_for_function("window.__dcc", timeout=15000)
            v = ver()
            page.goto(url + "pilot/", timeout=15000)
            page.wait_for_function("document.getElementById('ver').textContent", timeout=15000)
            return v == "v9.0.3" and ver().startswith("v0.4."), (v, ver())
        step("古い入口（next/）は今の場所へ移り、前のバージョン（pilot/）はそのまま開く", entrances)
    finally:
        release.set()
        browser.close()
        srv.shutdown()


def main():
    only = sys.argv[3].split(",") if len(sys.argv) > 3 else None   # 一部だけ回すとき: 3つ目に scenario の名前（カンマ区切り）
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=False, args=[
            "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        for sc in (scenario_fresh, scenario_pilot, scenario_cellular, scenario_reopen, scenario_net, scenario_discard, scenario_stop, scenario_app, scenario_storage, scenario_login_parts):
            if only and sc.__name__ not in only:
                continue
            try:
                sc(browser)
            except Exception as e:
                check(sc.__name__ + " が最後まで走る", False, repr(e)[:400])
        browser.close()
        if not only or "scenario_sw" in only:
            try:
                scenario_sw(p)
            except Exception as e:
                check("scenario_sw が最後まで走る", False, repr(e)[:400])
    ng = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(ng)}/{len(results)} OK")
    sys.exit(1 if ng else 0)


if __name__ == "__main__":
    main()
