"""①土台の作り替え（next/）の PC の通し試験。偽のカメラ＋偽の Google（tests/fakes.py）で、本物にはつながない。
仕様書_製品.md 11 節「①で足す試験」と 12 節「①の完成の条件」を、PC で確かめられる範囲で通す。
使い方:  py -3 -X utf8 e2e_next.py <リポジトリのフォルダ> <出力フォルダ>
"""
import datetime
import json
import os
import re
import struct
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from fakes import serve_repo, FakeDrive, BASE, FOLDER  # noqa: E402

REPO = Path(sys.argv[1])
OUT = Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)
URL = BASE + "next/"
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


def new_page(browser, drive, init=None, width=380):
    ctx = browser.new_context(viewport={"width": width, "height": 800}, device_scale_factor=2, permissions=["camera"],
                              is_mobile=True, has_touch=True, service_workers="block")
    serve_repo(ctx, REPO)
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
    page.click("#batchBtn")
    check("確認で3枚が並ぶ", len(page.query_selector_all("#grid .cell")) == 3)
    page.click("#grid .cell >> nth=0")
    check("大きく見る画面に 1 / 3", page.inner_text("#viewCount") == "1 / 3")
    page.click("#viewNext")
    box = page.locator("#viewer").bounding_box()
    page.mouse.move(box["width"] * 0.75, box["height"] / 2); page.mouse.down(); page.mouse.move(box["width"] * 0.25, box["height"] / 2, steps=5); page.mouse.up()
    check("› と左へ払うで 3 / 3", page.inner_text("#viewCount") == "3 / 3")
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
    drive.files[subs["通帳"]]["trashed"] = True
    page.click(".dest:has-text('通帳')")
    n = len(drive.uploads())
    shoot_send(page)
    page.wait_for_selector("#queue li.failed button:has-text('未整理へ')", timeout=15000)
    check("消された送り先は外れ、「見つかりません」と出る", "見つかりません" in page.inner_text("#queue") and "通帳" not in dests(page), dests(page))
    page.click("#queue li.failed button:has-text('未整理へ')")
    wait_idle(page)
    check("［未整理へ］で未整理に送られる", len(drive.uploads()) == n + 1 and drive.uploads()[-1]["parents"] == [subs["未整理"]])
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


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=False, args=[
            "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"])
        for sc in (scenario_fresh, scenario_pilot, scenario_cellular):
            try:
                sc(browser)
            except Exception as e:
                check(sc.__name__ + " が最後まで走る", False, repr(e)[:400])
        browser.close()
    ng = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(ng)}/{len(results)} OK")
    sys.exit(1 if ng else 0)


if __name__ == "__main__":
    main()
