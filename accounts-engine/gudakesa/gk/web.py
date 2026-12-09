"""Gudakesa Desk inside the MVC portal (website repo docs/ACCOUNTS.md).

The same engine as the desktop app (every gk/*.py except the Qt screens) runs in the Gudakesa Desk window of the
portal, in the browser (Pyodide = Python compiled for the browser). Only the edges change, and only here:

  * Tally:    requests to http://localhost:9000 go through the MV Company Tally extension on the MVC PC
              (gk-tally-export / gk-tally-import: reading, and one new voucher or ledger at a time).
  * Website:  the Control Centre calls (/api/desk/...) go to the portal itself with the person's sign-in
              ("X-Accounts-Desk: gudakesa") instead of a PC key.
  * Database: gudakesa.db lives in Cloudflare R2. After every action the window saves it back; if someone else saved
              in between, their copy is taken and this person's changes are applied on top of it again (replay of the
              SQL statements), so nobody's work is overwritten. The Tally posting lock is saved at once.
  * Files:    outbox PDFs, reports, payslips, evidence ... are kept in R2 under the same paths as on the PC
              (/data/outbox/2026-12/...). A file made on another day is fetched from R2 when the engine opens it.
  * OCR:      scanned PDFs / photos are read with Tesseract in the browser (the desktop used RapidOCR).
  * Sign-in:  the portal's sign-in; Admin = admin, the 'Reviewer' switch = reviewer, others = staff.

Nothing here changes a calculation, an XML or a PDF: billing, bank, GST, TDS, payroll, MIS are the desktop code.
"""
from __future__ import annotations

import base64
import builtins
import dataclasses
import datetime as dt
import decimal
import importlib
import inspect
import json
import os
import shutil
import socket
import sqlite3
import sys
import traceback
import types
from urllib.parse import urlencode, urlparse

DATA = "/data"
SITE = ""                       # the portal's address, set by start()
DESK = "gudakesa"
WEB_KEY = "web-session"         # stands in for the PC key: the portal uses the person's sign-in

STATE = {"db": None, "pending": [], "capture": True, "locked": 0, "remote": set(), "seen": {}, "dirty": False}


# ------------------------------------------------------------------ talking to the window (JavaScript)
def _ask(kind: str, payload: dict | None = None):
    """Ask the window for something and wait for the answer (Tally, the website, R2, OCR)."""
    import gkhost
    from pyodide.ffi import run_sync
    out = run_sync(gkhost.ask(kind, json.dumps(payload or {}, default=jsonable)))
    return json.loads(out) if out else None


def _progress_fn():
    def progress(text):
        try:
            import gkhost
            gkhost.progress(str(text))
        except Exception:  # noqa - progress text is only a nicety
            pass
    return progress


# ------------------------------------------------------------------ 'requests' for the engine
class RequestException(Exception):
    pass


class HTTPError(RequestException):
    pass


class _Response:
    def __init__(self, status: int, content: bytes, headers: dict | None = None, url: str = ""):
        self.status_code, self.content, self.headers, self.url = status, content, headers or {}, url

    @property
    def ok(self) -> bool:
        return 200 <= self.status_code < 400

    @property
    def text(self) -> str:
        return self.content.decode("utf-8", "replace")

    def json(self):
        return json.loads(self.text)

    def raise_for_status(self):
        if not self.ok:
            raise HTTPError(f"{self.status_code} for {self.url}")

    def iter_content(self, chunk_size=65536):
        for i in range(0, len(self.content), chunk_size):
            yield self.content[i:i + chunk_size]

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def _send(method: str, url: str, params=None, data=None, json=None, headers=None, files=None, timeout=None,  # noqa
          **_):
    method = method.upper()
    host = (urlparse(url).hostname or "").lower()
    if host in ("localhost", "127.0.0.1"):                       # TallyPrime, through the extension
        if method == "GET":
            r = _ask("tally-up")
            if not r or not r.get("ok"):
                raise RequestException((r or {}).get("error") or "Tally extension not answering")
            return _Response(200, b"<RESPONSE>TallyPrime Server is Running</RESPONSE>", url=url)
        xml = data.decode("utf-8") if isinstance(data, (bytes, bytearray)) else str(data or "")
        r = _ask("tally", {"xml": xml, "timeout": int((timeout or 300) * 1000)})
        if not r or not r.get("ok"):
            raise RequestException((r or {}).get("error") or "Tally extension not answering")
        return _Response(200, r["text"].encode("utf-8"), url=url)
    if params:
        url += ("&" if "?" in url else "?") + urlencode(params)
    hdrs = {k: v for k, v in (headers or {}).items() if k.lower() not in ("user-agent",)}
    if hdrs.get("Authorization", "").strip() == f"Bearer {WEB_KEY}":
        hdrs.pop("Authorization")
        hdrs["X-Accounts-Desk"] = DESK
    body = None
    parts = None
    if json is not None:
        import json as _j
        body = base64.b64encode(_j.dumps(json).encode()).decode()
        hdrs["Content-Type"] = "application/json"
    elif data is not None:
        raw = data if isinstance(data, (bytes, bytearray)) else str(data).encode()
        body = base64.b64encode(bytes(raw)).decode()
    if files:
        parts = []
        for field, spec in files.items():
            fname, fobj = spec[0], spec[1]
            ctype = spec[2] if len(spec) > 2 else "application/octet-stream"
            content = fobj.read() if hasattr(fobj, "read") else fobj
            parts.append({"field": field, "name": fname, "type": ctype,
                          "data": base64.b64encode(content).decode()})
    r = _ask("http", {"method": method, "url": url, "headers": hdrs, "body": body, "files": parts,
                      "timeout": int((timeout or 60) * 1000)})
    if not r or r.get("error"):
        raise RequestException((r or {}).get("error") or "no answer")
    return _Response(int(r["status"]), base64.b64decode(r.get("body") or ""), r.get("headers") or {}, url)


class _Session:
    def __init__(self):
        self.trust_env = True
        self.headers = {}

    def request(self, method, url, **kw):
        return _send(method, url, **kw)

    def get(self, url, **kw):
        return _send("GET", url, **kw)

    def post(self, url, **kw):
        return _send("POST", url, **kw)

    def close(self):
        pass


def _install_requests():
    m = types.ModuleType("requests")
    m.RequestException, m.HTTPError, m.ConnectionError, m.Timeout = (RequestException, HTTPError, RequestException,
                                                                       RequestException)
    m.Session, m.Response = _Session, _Response
    m.request = lambda method, url, **kw: _send(method, url, **kw)
    m.get = lambda url, **kw: _send("GET", url, **kw)
    m.post = lambda url, **kw: _send("POST", url, **kw)
    exc = types.ModuleType("requests.exceptions")
    exc.RequestException, exc.HTTPError, exc.ConnectionError = RequestException, HTTPError, RequestException
    m.exceptions = exc
    sys.modules["requests"] = m
    sys.modules["requests.exceptions"] = exc


# ------------------------------------------------------------------ files kept in R2
def _rel(path: str) -> str | None:
    p = os.path.normpath(str(path))
    if p.startswith(DATA + "/"):
        return p[len(DATA) + 1:]
    return None


def _need(path) -> None:
    """A /data file made on another day (or by someone else): fetch it from R2 before the engine opens it."""
    try:
        path = os.fspath(path)
    except TypeError:
        return
    if not isinstance(path, str):
        return
    rel = _rel(path)
    if not rel or rel in ("gudakesa.db", "gudakesa.db-journal") or _orig_exists(path):
        return
    if rel not in STATE["remote"]:
        return
    r = _ask("file-get", {"path": rel})
    if r and r.get("ok"):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with _orig_open(path, "wb") as f:
            f.write(base64.b64decode(r["data"]))
        st = os.stat(path)
        STATE["seen"][rel] = (st.st_mtime, st.st_size)


_orig_open = builtins.open
_orig_exists = os.path.exists
_orig_isfile = os.path.isfile
_orig_getsize = os.path.getsize


def _open(file, mode="r", *a, **kw):
    if isinstance(file, (str, os.PathLike)) and not any(c in mode for c in "wax"):
        _need(file)
    return _orig_open(file, mode, *a, **kw)


def _exists(p):
    try:
        if _orig_exists(p):
            return True
        rel = _rel(os.fspath(p))
        return bool(rel and (rel in STATE["remote"] or any(r.startswith(rel + "/") for r in STATE["remote"])))
    except TypeError:
        return _orig_exists(p)


def _isfile(p):
    try:
        if _orig_isfile(p):
            return True
        rel = _rel(os.fspath(p))
        return bool(rel and rel in STATE["remote"])
    except TypeError:
        return _orig_isfile(p)


def _getsize(p):
    _need(p)
    return _orig_getsize(p)


def _install_files():
    builtins.open = _open
    io_mod = sys.modules.get("io")
    if io_mod is not None:
        io_mod.open = _open
    os.path.exists = _exists
    os.path.isfile = _isfile
    os.path.getsize = _getsize


def changed_files() -> list[str]:
    """Files under /data made or changed since the last look (to save to R2)."""
    out = []
    for root, _, files in os.walk(DATA):
        for f in files:
            p = os.path.join(root, f)
            rel = _rel(p)
            if not rel or rel.startswith("backups/") or rel.startswith("gudakesa.db") or rel == "stamp_sign.png":
                continue
            st = os.stat(p)
            sig = (st.st_mtime, st.st_size)
            if STATE["seen"].get(rel) != sig:
                STATE["seen"][rel] = sig
                out.append(rel)
    return out


def file_saved(rel: str) -> None:
    STATE["remote"].add(rel)


def put_file(rel: str, b64: str) -> str:
    """A file the person chose in the window (statement, PO, answer file ...): into /data, returns its full path."""
    rel = rel.lstrip("/")
    p = os.path.join(DATA, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with _orig_open(p, "wb") as f:
        f.write(base64.b64decode(b64))
    return p


def get_file(path: str) -> str | None:
    """A file for the window to show / download (base64)."""
    _need(path)
    if not _orig_exists(path):
        return None
    with _orig_open(path, "rb") as f:
        return base64.b64encode(f.read()).decode()


# ------------------------------------------------------------------ the database in R2
def _trace(sql: str) -> None:
    if not STATE["capture"]:
        return
    head = sql.lstrip().split(None, 1)[0].upper() if sql.strip() else ""
    if head in ("INSERT", "UPDATE", "DELETE", "REPLACE"):
        STATE["pending"].append(sql)
        STATE["dirty"] = True


def _connect(db) -> None:
    db.con = sqlite3.connect(db.path, timeout=30, isolation_level=None, check_same_thread=False)
    db.con.row_factory = sqlite3.Row
    db.con.execute("PRAGMA journal_mode=DELETE")
    db.con.set_trace_callback(_trace)


def _replace_with(db, latest: str) -> None:
    """Someone saved in between: take their copy and apply this person's changes on top of it again."""
    pending = list(STATE["pending"])
    db.con.close()
    shutil.copyfile(latest, db.path)
    _connect(db)
    STATE["capture"] = False
    try:
        db.con.execute("BEGIN IMMEDIATE")
        for sql in pending:
            db.con.execute(sql)
        db.con.execute("COMMIT")
    except Exception as e:  # noqa
        try:
            db.con.execute("ROLLBACK")
        except Exception:  # noqa
            pass
        STATE["pending"].clear()
        raise RuntimeError("Someone else changed the same entries at the same moment. Their work is kept; your last "
                           "step was not saved - please do it again. (" + str(e) + ")") from e
    finally:
        STATE["capture"] = True


def save() -> dict:
    """Save the database to R2 (only if something changed). Safe when two people work at once."""
    db = STATE["db"]
    if not STATE["dirty"]:
        return {"ok": True, "saved": False}
    for _ in range(8):
        r = _ask("save")
        if r and r.get("ok"):
            STATE["pending"].clear()
            STATE["dirty"] = False
            return {"ok": True, "saved": True}
        if r and r.get("conflict"):
            _replace_with(db, r["latest"])
            continue
        raise RuntimeError("Could not save to the MVC portal: " + str((r or {}).get("error") or "no answer"))
    raise RuntimeError("Could not save: too many people saving at the same moment. Try again.")


def refresh_if_changed() -> bool:
    """Before a screen opens: if someone else saved since, load their copy (this person has nothing unsaved)."""
    db = STATE["db"]
    if STATE["dirty"]:
        save()
    r = _ask("pull")
    if r and r.get("latest"):
        db.con.close()
        shutil.copyfile(r["latest"], db.path)
        _connect(db)
        return True
    return False


def _patch_db():
    from . import db as D

    orig_tx = D.DB.tx

    import contextlib

    @contextlib.contextmanager
    def tx(self):
        with orig_tx(self):
            yield self
        if STATE["locked"] and self is STATE["db"]:
            save()                                   # while posting to Tally: every step is saved at once

    @contextlib.contextmanager
    def lock(self, name: str = "tally_post", wait: float = 20):
        import time
        me = f"{D.user_name()}@MVC portal"
        t0 = time.time()
        while True:
            refresh_if_changed()
            r = None
            with orig_tx(self):
                r = self.one("SELECT holder, at FROM locks WHERE name=?", (name,))
                free = not r or time.time() - (r["at"] or 0) > 300 or r["holder"] == me
                if free:
                    self.x("INSERT OR REPLACE INTO locks(name,holder,at) VALUES(?,?,?)", (name, me, time.time()))
            if free:
                try:
                    _strict_save()
                    break
                except _Lost:
                    continue
            if time.time() - t0 > wait:
                raise RuntimeError(f"{r['holder']} is posting to Tally right now. Try again in a minute.")
            _ask("sleep", {"ms": 1500})
        STATE["locked"] += 1
        try:
            yield
        finally:
            STATE["locked"] -= 1
            self.x("DELETE FROM locks WHERE name=? AND holder=?", (name, me))
            save()

    D.DB.tx = tx
    D.DB.lock = lock
    D.DB._daily_backup = lambda self: None           # R2 keeps a daily copy instead (server side)


class _Lost(Exception):
    pass


def _strict_save():
    """Save the lock row; if someone saved in between, load their copy and try for the lock again."""
    r = _ask("save")
    if r and r.get("ok"):
        STATE["pending"].clear()
        STATE["dirty"] = False
        return
    if r and r.get("conflict"):
        db = STATE["db"]
        db.con.close()
        shutil.copyfile(r["latest"], db.path)
        _connect(db)
        STATE["pending"].clear()
        STATE["dirty"] = False
        raise _Lost()
    raise RuntimeError("Could not save to the MVC portal: " + str((r or {}).get("error") or "no answer"))


# ------------------------------------------------------------------ OCR (scanned PDFs, photos) in the browser
def _ocr_segments(kind: str, path: str, page_no: int = 0, password: str = "", scale: float = 1.0):
    """[(box, text, conf)] like RapidOCR: box = 4 corner points in pixels of the page drawn at 'scale'."""
    _need(path)
    with _orig_open(path, "rb") as f:
        data = base64.b64encode(f.read()).decode()
    r = _ask("ocr", {"kind": kind, "data": data, "page": page_no, "password": password or "", "scale": scale})
    if not r or not r.get("ok"):
        raise ValueError("Could not read the scanned file (OCR): " + str((r or {}).get("error") or "no answer"))
    return [([(w["x0"], w["y0"]), (w["x1"], w["y0"]), (w["x1"], w["y1"]), (w["x0"], w["y1"])], w["text"],
             w.get("conf", 0)) for w in r["words"]]


def _patch_ocr():
    import re
    from . import bank, po

    def ocr_words(path: str, page_no: int, password: str = "", dpi: int = 300) -> list[dict]:
        # same as bank.ocr_words; the page is drawn and read in the browser
        scale = dpi / 72
        res = _ocr_segments("pdf", path, page_no, password, scale)
        words = []
        for box, text, conf in res or []:
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            x0, x1, top = min(xs) / scale, max(xs) / scale, min(ys) / scale
            parts = text.split()
            total = sum(len(p) for p in parts) + max(len(parts) - 1, 0) or 1
            pos = 0
            for p in parts:
                if re.fullmatch(r"[\dOoIl,.()-]+", p) and re.search(r"\d", p):
                    p = p.replace("O", "0").replace("o", "0").replace("I", "1").replace("l", "1")
                    if p.count(".") > 1:
                        head, tail = p.rsplit(".", 1)
                        p = head.replace(".", ",") + "." + tail
                wx0 = x0 + (x1 - x0) * pos / total
                pos += len(p) + 1
                wx1 = x0 + (x1 - x0) * min(pos - 1, total) / total
                words.append({"text": p, "x0": wx0, "x1": wx1, "top": top})
        return words

    orig_file_text = po.file_text

    def file_text(path: str, progress=None):
        low = path.lower()
        if low.endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp")):
            if progress:
                progress("Reading the picture (OCR) ...")
            res = _ocr_segments("image", path)
            words = [{"text": text, "x0": min(p[0] for p in box), "top": min(p[1] for p in box) / 4}
                     for box, text, _c in res or []]
            return po._lines_from_words(words), True
        return orig_file_text(path, progress)

    bank.ocr_words = ocr_words
    po.file_text = file_text


# ------------------------------------------------------------------ start
def start(site: str, user: dict, have_db: bool, remote_files: list[str]) -> dict:
    """Called once when the window opens. user = {login, name, role: admin|reviewer|staff}."""
    global SITE
    SITE = site.rstrip("/")
    _install_requests()
    _install_files()
    socket.gethostname = lambda: "MVC portal"
    os.environ.setdefault("APPDATA", "/config")
    STATE["remote"] = set(remote_files or [])
    from . import db as D
    D.SESSION.clear()
    D.SESSION.update({"login": user.get("login") or "", "name": user.get("name") or "", "role": user.get("role")})
    D.default_data_dir = lambda: DATA
    _patch_db()
    _patch_ocr()
    from . import update
    update.available = lambda db: None               # the portal is always the latest version
    update.check = lambda db: None
    update.whats_new_after_update = lambda db: None
    STATE["capture"] = False                         # schema / migrations are not "changes" to replay
    db = D.DB(DATA)
    db.con.set_trace_callback(_trace)
    STATE["capture"] = True
    STATE["db"] = db
    from . import services as S
    fresh = not have_db
    S.seed(db)
    # the Control Centre is the portal itself, reached with the person's sign-in
    st = db.settings()
    if st.get("_central_key") != WEB_KEY:
        db.set_setting("_central_key", WEB_KEY)
    if st.get("Control Centre URL") != SITE:
        db.set_setting("Control Centre URL", SITE)
    if fresh:
        db.log("SETUP", "Gudakesa Desk started in the MVC portal")
    STATE["dirty"] = True
    for root, _, files in os.walk(DATA):              # files made by the start (stamp) are not 'changes'
        for f in files:
            p = os.path.join(root, f)
            s_ = os.stat(p)
            STATE["seen"][_rel(p)] = (s_.st_mtime, s_.st_size)
    save()
    return {"ok": True, "version": D.VERSION, "company": db.settings().get("Company Name")}


# ------------------------------------------------------------------ calling the engine from the window
def jsonable(o):
    if isinstance(o, decimal.Decimal):
        return float(o)
    if isinstance(o, (dt.datetime, dt.date)):
        return o.isoformat()
    if dataclasses.is_dataclass(o) and not isinstance(o, type):
        return {f.name: getattr(o, f.name) for f in dataclasses.fields(o)}
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    if isinstance(o, (bytes, bytearray)):
        return base64.b64encode(bytes(o)).decode()
    if isinstance(o, sqlite3.Row):
        return dict(o)
    if hasattr(o, "__dict__"):
        return {k: v for k, v in vars(o).items() if not k.startswith("_") and not callable(v)}
    return str(o)


def _resolve(name: str):
    mod, _, fn = name.rpartition(".")
    if not mod:
        raise ValueError(f"unknown function {name}")
    m = importlib.import_module("gk." + mod)
    f = getattr(m, fn)
    if not callable(f):
        raise ValueError(f"{name} is not a function")
    return f


def call(name: str, args_json: str = "[]", kwargs_json: str = "{}") -> str:
    """Run one engine function: 'services.post_invoices', [args...], {kwargs}. db and progress are given
    automatically. Saves the database afterwards. Returns JSON {ok, value} or {ok: false, error}."""
    try:
        f = _resolve(name)
        args = json.loads(args_json or "[]")
        kw = json.loads(kwargs_json or "{}")
        params = list(inspect.signature(f).parameters)
        if params and params[0] == "db":
            args = [STATE["db"]] + list(args)
        if "progress" in params and "progress" not in kw:
            kw["progress"] = _progress_fn()
        value = f(*args, **kw)
        save()
        return json.dumps({"ok": True, "value": value}, default=jsonable)
    except Exception as e:  # noqa
        traceback.print_exc()
        try:
            save()                                  # what was done before the error stays done
        except Exception:  # noqa
            pass
        return json.dumps({"ok": False, "error": str(e) or e.__class__.__name__})


def q(sql: str, args_json: str = "[]") -> str:
    """Rows for a screen (read only)."""
    try:
        if sql.lstrip().split(None, 1)[0].upper() not in ("SELECT", "WITH", "PRAGMA"):
            raise ValueError("only reading here")
        rows = STATE["db"].q(sql, json.loads(args_json or "[]"))
        return json.dumps({"ok": True, "value": rows}, default=jsonable)
    except Exception as e:  # noqa
        return json.dumps({"ok": False, "error": str(e)})
