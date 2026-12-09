"""PC の通し試験の小道具: 偽の Google（ログイン・ドライブ）と、リポジトリのファイルを公開の住所で出す仕掛け。
本物の Google にはつながない。ドライブの偽物は、2026-12-05 に本物で確かめた動き（通し番号で探す・分けて送る・
どこまで届いたかを 308 と Range で返す）と、2026-12-09 に確かめた動き（ゴミ箱に入れたフォルダへ送っても 200 で受け取る）を真似る。"""
import json
import mimetypes
import re
import uuid
from pathlib import Path
from urllib.parse import urlparse, parse_qs

BASE = "https://gjm8.github.io/data-chokko-camera/"
FOLDER = "application/vnd.google-apps.folder"
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "Location, Range",
        "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS"}

FAKE_GIS = """
window.__tokenRequests = 0;
window.google = { accounts: { oauth2: {
  initTokenClient(cfg) { return { requestAccessToken(opt) { window.__tokenRequests++; window.__lastHint = opt && opt.login_hint; window.__lastPrompt = opt && opt.prompt;
      setTimeout(() => cfg.callback({ access_token: 'fake-' + Date.now(), expires_in: 3599, scope: cfg.scope }), 50); } }; },
  hasGrantedAllScopes() { return true; },
  revoke(t, cb) { cb && cb(); },
} } };
"""


def serve_repo(ctx, repo_root: Path, patch=None):
    """公開の住所（gjm8.github.io/data-chokko-camera/…）で、手元のリポジトリのファイルを出す。
    patch = {'next/js/config.js': [(正規表現, 置き換え), …]}: 待ち時間を短くするなど、試験のときだけ中身を替える"""
    def handler(route, request):
        path = urlparse(request.url).path[len("/data-chokko-camera/"):]
        if path == "" or path.endswith("/"):
            path += "index.html"
        f = repo_root / path
        if not f.is_file():
            return route.fulfill(status=404, body="not found")
        ctype = "text/javascript; charset=utf-8" if f.suffix == ".js" else \
            "application/manifest+json" if f.suffix == ".webmanifest" else \
            (mimetypes.guess_type(f.name)[0] or "application/octet-stream")
        if ctype.startswith("text/html"):
            ctype = "text/html; charset=utf-8"
        body = f.read_bytes()
        for pat, rep in (patch or {}).get(path, []):
            body = re.sub(pat, rep, body.decode("utf-8")).encode("utf-8")
        return route.fulfill(body=body, content_type=ctype)
    ctx.route(re.compile(r"^https://gjm8\.github\.io/data-chokko-camera/.*"), handler)
    ctx.route(re.compile(r"^https://accounts\.google\.com/gsi/client.*"),
              lambda r: r.fulfill(body=FAKE_GIS, content_type="text/javascript"))
    ctx.route(re.compile(r"^https://fonts\.(googleapis|gstatic)\.com/.*"), lambda r: r.fulfill(body="", content_type="text/css"))


class FakeDrive:
    def __init__(self, out: Path):
        self.out = out
        self.files = {}
        self.sessions = {}
        self.fail_next_upload = 0       # 次の送信を失敗させる回数
        self.fail_status = 500          # そのときの答え（500 は自動でやり直す・400 は［再送］待ち）
        self.drop_next_reply = 0        # 次の送信を受け取ったうえで、答えを返さない（つながりが切れた）回数
        self.abort_chunk_at = None      # 分けて送るとき、この位置からの1回分を途中で切る
        self.unauth_next = 0            # 次の送信を「ログインが切れた（401）」にする回数
        self.offline = False            # 電波が無いつもり（全部つながらない）
        self.fail_reason = None         # 失敗の答えに付ける理由（userRateLimitExceeded など）
        self.hang_next_upload = 0       # 次の送信を受け取らず、答えもしない（つながっているふり）回数
        self.hang_lists = False         # フォルダを探す・読むに答えない
        self.cut_next_reply = 0         # 次の送信を受け取ったうえで、答えを途中で切る回数
        self.fail_folder_creates = 0    # 次のフォルダ作りを失敗させる回数
        self.before_trash = set()       # フォルダをゴミ箱に入れる前から、その中にあったファイル
        self.creates = 0
        self.uploads_seen = 0
        self.chunks = []
        self.exists_queries = 0

    # ---- 試験から見る ----
    def folder(self, name, parent):
        for k, v in self.files.items():
            if v["name"] == name and parent in v.get("parents", []) and not v["trashed"] and v.get("mimeType") == FOLDER:
                return k
        return None

    def uploads(self):
        return [v for v in self.files.values() if v.get("mimeType") != FOLDER]

    def in_trash(self, fid):
        """自分か、親のどれかがゴミ箱に入っているか"""
        f = self.files.get(fid)
        return bool(f) and (f["trashed"] or any(self.in_trash(p) for p in f.get("parents", [])))

    def trash(self, fid):
        self.before_trash |= {k for k, v in self.files.items() if v.get("mimeType") != FOLDER}
        self.files[fid]["trashed"] = True

    def lost(self):
        """ゴミ箱の中のフォルダに入ってしまったファイル（あってはならない）"""
        return [v["name"] for k, v in self.files.items() if v.get("mimeType") != FOLDER and self.in_trash(k) and k not in self.before_trash]

    def data(self, f):
        return (self.out / ("upload_" + f["id"])).read_bytes()

    # ---- 偽の応答 ----
    def _ok(self, route, body, status=200, headers=None):
        return route.fulfill(status=status, headers={**CORS, **(headers or {})}, content_type="application/json", body=json.dumps(body))

    def _store(self, meta, data):
        fid = uuid.uuid4().hex[:10]
        self.files[fid] = {**meta, "id": fid, "trashed": False, "size": len(data)}
        (self.out / ("upload_" + fid)).write_bytes(data)
        self.uploads_seen += 1
        return fid

    def _parent_ok(self, meta):
        # 完全に消されたフォルダだけ 404。ゴミ箱に入れたフォルダへは、本物も受け取ってしまう（2026-12-09 に確かめた）
        return (meta.get("parents") or ["?"])[0] in self.files

    def handle(self, route, request):
        url, m = request.url, request.method
        if self.offline:   # Playwright の set_offline だけでは、ここ（偽の相手）は答えてしまうため
            return route.abort("internetdisconnected")
        if m == "OPTIONS":
            return route.fulfill(status=200, headers=CORS, body="")
        if self.hang_lists and m == "GET" and "/drive/v3/files?" in url:
            return None   # 答えない
        if "/about" in url:
            return self._ok(route, {"user": {"emailAddress": "tester@example.com"}})
        # 分けて送る: 受付
        if "/upload/drive/v3/files" in url and "uploadType=resumable" in url and m == "POST" and "upload_id=" not in url:
            meta = json.loads(request.post_data)
            if not self._parent_ok(meta):
                return self._ok(route, {"error": {"message": "File not found"}}, 404)
            sid = uuid.uuid4().hex[:8]
            total = int(request.headers.get("x-upload-content-length", "0"))
            self.sessions[sid] = {"meta": meta, "total": total, "data": b""}
            return self._ok(route, {}, 200, {"Location": "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=" + sid})
        # 分けて送る: 中身・どこまで届いたか
        if "upload_id=" in url and m == "PUT":
            sid = parse_qs(urlparse(url).query)["upload_id"][0]
            s = self.sessions.get(sid)
            if not s:
                return self._ok(route, {"error": {"message": "gone"}}, 404)
            cr = request.headers.get("content-range", "")
            mm = re.match(r"bytes (\d+)-(\d+)/(\d+)", cr)
            if mm:
                start = int(mm.group(1))
                body = request.post_data_buffer or b""
                self.chunks.append((start, len(body)))
                if start != len(s["data"]):
                    return self._ok(route, {}, 308, {"Range": f"bytes=0-{len(s['data']) - 1}"} if s["data"] else {})
                if self.abort_chunk_at is not None and start == self.abort_chunk_at:
                    self.abort_chunk_at = None
                    return route.abort()
                s["data"] += body
            if len(s["data"]) >= s["total"] and s["total"] > 0:
                if "fid" not in s:
                    s["fid"] = self._store(s["meta"], s["data"])
                return self._ok(route, {"id": s["fid"], "name": s["meta"]["name"]}, 200)
            return self._ok(route, {}, 308, {"Range": f"bytes=0-{len(s['data']) - 1}"} if s["data"] else {})
        # 1回で送る（multipart）
        if "/upload/drive/v3/files" in url and m == "POST":
            if self.unauth_next:
                self.unauth_next -= 1
                return self._ok(route, {"error": {"message": "Invalid Credentials"}}, 401)
            if self.fail_next_upload:
                self.fail_next_upload -= 1
                err = {"message": "boom", **({"errors": [{"reason": self.fail_reason}]} if self.fail_reason else {})}
                return self._ok(route, {"error": err}, self.fail_status)
            if self.hang_next_upload:
                self.hang_next_upload -= 1
                return None   # 答えない（page 側が時間切れにするまで、そのまま）
            body = request.post_data_buffer
            meta = json.loads(re.search(rb"\r\n\r\n(\{.*?\})\r\n", body).group(1))
            if not self._parent_ok(meta):
                return self._ok(route, {"error": {"message": "File not found: " + meta["parents"][0]}}, 404)
            head = body.find(b"\r\n\r\n", body.find(b"Content-Type: ", body.find(b"}\r\n"))) + 4
            data = body[head:body.rfind(b"\r\n--")]
            fid = self._store(meta, data)
            if self.drop_next_reply:
                self.drop_next_reply -= 1
                return route.abort()
            if self.cut_next_reply:
                self.cut_next_reply -= 1
                return route.fulfill(status=200, headers=CORS, content_type="application/json", body='{"id": "' + fid[:3])
            return self._ok(route, {"id": fid, "name": meta["name"]})
        # フォルダを作る
        if re.search(r"/drive/v3/files\?", url) and m == "POST":
            if self.fail_folder_creates:
                self.fail_folder_creates -= 1
                return self._ok(route, {"error": {"message": "boom"}}, 400)
            meta = json.loads(request.post_data)
            fid = "fld" + uuid.uuid4().hex[:8]
            self.files[fid] = {**meta, "id": fid, "trashed": False}
            self.creates += 1
            return self._ok(route, {"id": fid})
        # 1つを見る
        mm = re.search(r"/drive/v3/files/([^?]+)\?", url)
        if mm and m == "GET":
            f = self.files.get(mm.group(1))
            if not f:
                return self._ok(route, {"error": {"message": "not found"}}, 404)
            return self._ok(route, {"id": mm.group(1), "trashed": self.in_trash(mm.group(1))})
        # 探す
        if "/drive/v3/files?" in url and m == "GET":
            qs = parse_qs(urlparse(url).query)["q"][0]
            ap = re.search(r"appProperties has \{ key='dccId' and value='(.*?)' \}", qs)
            if ap:
                self.exists_queries += 1
                hits = [{"id": k} for k, v in self.files.items() if (v.get("appProperties") or {}).get("dccId") == ap.group(1) and not self.in_trash(k)]
                return self._ok(route, {"files": hits})
            mname = re.search(r"name='(.*?)'", qs)
            name = mname.group(1) if mname else None
            parent = re.search(r"'([^']+)' in parents", qs).group(1)
            hits = [{"id": k, "name": v["name"]} for k, v in self.files.items()
                    if (name is None or v["name"] == name) and parent in v.get("parents", []) and not self.in_trash(k) and v.get("mimeType") == FOLDER]
            return self._ok(route, {"files": hits})
        return self._ok(route, {"error": {"message": "unhandled " + url}}, 400)
