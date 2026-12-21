"""The desk inside the MV Company app (website docs/ACCOUNTS.md: 'Mangalnath & Clump', 'Advitiya Imaging').

The same engine as the desktop (mvc/core, mvc/modules, mvc/api) runs in the desk window, in the browser (Pyodide).
Only the edges change, and only here (same design as Gudakesa Desk's gk/web.py, proven in the portal):

  * Tally:    requests for http://localhost:9000 go through the MV Company Tally extension on the MVC PC
              (reading, and one new voucher or ledger at a time; nothing is ever changed or deleted).
  * Website:  Control Centre calls (/api/desk/...) go to the portal with the person's sign-in
              ('X-Accounts-Desk: mc-smc' / 'mc-cnc'), no key.
  * Database: desk.db lives in Cloudflare R2. After every action the window saves it back; if someone else saved in
              between, their copy is taken and this person's changes are applied on top again (replay of the SQL
              statements). Posting to Tally takes a lock first, so two people cannot post the same lines.
  * Files:    reports and statements are kept in R2 under the same paths (/data/SMC/reports/...).
  * Sign-in:  the portal's.
"""
from __future__ import annotations

import base64
import builtins
import dataclasses
import datetime as dt
import decimal
import inspect
import json
import os
import shutil
import sqlite3
import time
import traceback

DATA = "/data"
DB_FILE = "desk.db"
STATE = {"db": None, "session": None, "pending": [], "capture": True, "locked": 0, "remote": set(), "seen": {},
         "dirty": False}
LOCKED_CALLS = {"bank_post", "sus_clear", "mod_post"}          # one person at a time


# ------------------------------------------------------------------ talking to the window
def _ask(kind: str, payload: dict | None = None):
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


# ------------------------------------------------------------------ Tally and the website through the window
def _install_links():
    from .core import central, tally

    def post(url: str, xml: str, timeout: int):
        r = _ask("tally", {"xml": xml, "timeout": int((timeout or 300) * 1000)})
        if not r or not r.get("ok"):
            raise tally.TallyNotReachable((r or {}).get("error") or "The MV Company Tally extension is not answering. "
                                          "Open this window on the MVC PC in Chrome with the extension.")
        import xml.etree.ElementTree as ET
        try:
            return ET.fromstring(tally.clean_xml(r["text"]))
        except ET.ParseError as e:
            raise tally.TallyError(f"Tally sent an answer that could not be read: {e}") from e

    def ping(url: str = "", timeout: int = 4) -> bool:
        r = _ask("tally-up")
        return bool(r and r.get("ok"))

    def http(method: str, url: str, headers: dict, body: bytes | None, timeout: int = 60):
        r = _ask("http", {"method": method, "url": url, "headers": headers,
                          "body": base64.b64encode(body).decode() if body else None, "timeout": timeout * 1000})
        if not r or r.get("error"):
            raise central.CentralError((r or {}).get("error") or "no answer from the MV Company app")
        return int(r["status"]), base64.b64decode(r.get("body") or "")
    tally._post = post
    tally.ping = ping
    central._http = http
    central.WEB["on"] = True


# ------------------------------------------------------------------ files kept in R2
_orig_open = builtins.open
_orig_exists = os.path.exists


def _rel(path: str) -> str | None:
    p = os.path.normpath(str(path)).replace("\\", "/")
    base = os.path.normpath(DATA).replace("\\", "/")
    return p[len(base) + 1:] if p.startswith(base + "/") else None


def _need(path) -> None:
    try:
        path = os.fspath(path)
    except TypeError:
        return
    rel = _rel(path) if isinstance(path, str) else None
    if not rel or rel.startswith(DB_FILE) or _orig_exists(path) or rel not in STATE["remote"]:
        return
    r = _ask("file-get", {"path": rel})
    if r and r.get("ok"):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with _orig_open(path, "wb") as f:
            f.write(base64.b64decode(r["data"]))
        st = os.stat(path)
        STATE["seen"][rel] = (st.st_mtime, st.st_size)


def _open(file, mode="r", *a, **kw):
    if isinstance(file, (str, os.PathLike)) and not any(c in mode for c in "wax"):
        _need(file)
    return _orig_open(file, mode, *a, **kw)


def _install_files():
    builtins.open = _open


def changed_files() -> list[str]:
    out = []
    for root, _, files in os.walk(DATA):
        for f in files:
            p = os.path.join(root, f)
            rel = _rel(p)
            if not rel or rel.startswith(DB_FILE):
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
    rel = rel.lstrip("/")
    p = os.path.join(DATA, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with _orig_open(p, "wb") as f:
        f.write(base64.b64decode(b64))
    return p


def get_file(path: str) -> str | None:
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
    db.con = sqlite3.connect(db.path, timeout=30, check_same_thread=False)
    db.con.row_factory = sqlite3.Row
    db.con.execute("PRAGMA journal_mode=DELETE")
    db.con.set_trace_callback(_trace)


def _take(latest: str) -> None:
    db = STATE["db"]
    db.con.close()
    shutil.copyfile(latest, db.path)
    _connect(db)


def _replace_with(latest: str) -> None:
    """Someone saved in between: take their copy and apply this person's changes on top of it again."""
    db = STATE["db"]
    pending = list(STATE["pending"])
    _take(latest)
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
    if not STATE["dirty"]:
        return {"ok": True, "saved": False}
    for _ in range(8):
        r = _ask("save")
        if r and r.get("ok"):
            STATE["pending"].clear()
            STATE["dirty"] = False
            return {"ok": True, "saved": True}
        if r and r.get("conflict"):
            _replace_with(r["latest"])
            continue
        raise RuntimeError("Could not save to the MV Company app: " + str((r or {}).get("error") or "no answer"))
    raise RuntimeError("Could not save: too many people saving at the same moment. Try again.")


def refresh_if_changed() -> bool:
    if STATE["dirty"]:
        save()
    r = _ask("pull")
    if r and r.get("latest"):
        _take(r["latest"])
        return True
    return False


class _Lost(Exception):
    pass


def _strict_save() -> None:
    r = _ask("save")
    if r and r.get("ok"):
        STATE["pending"].clear()
        STATE["dirty"] = False
        return
    if r and r.get("conflict"):
        _take(r["latest"])
        STATE["pending"].clear()
        STATE["dirty"] = False
        raise _Lost()
    raise RuntimeError("Could not save to the MV Company app: " + str((r or {}).get("error") or "no answer"))


def _with_lock(fn, *args, **kw):
    """Posting: one person at a time (the lock row is saved at once; a lock older than 5 minutes is stale)."""
    db = STATE["db"]
    me = f"{db.user}@MV Company app"
    t0 = time.time()
    while True:
        refresh_if_changed()
        held = db.get("lock:tally_post")
        free = not held or time.time() - held.get("at", 0) > 300 or held.get("by") == me
        if free:
            db.set("lock:tally_post", {"by": me, "at": time.time()})
            try:
                _strict_save()
                break
            except _Lost:
                continue
        if time.time() - t0 > 20:
            raise RuntimeError(f"{held.get('by')} is posting to Tally right now. Try again in a minute.")
        _ask("sleep", {"ms": 1500})
    try:
        return fn(*args, **kw)
    finally:
        db.set("lock:tally_post", None)
        save()


# ------------------------------------------------------------------ start
PACKS = {"mangalnath_clump", "advitiya"}           # the client packs a desk window may open


def start(site: str, user: dict, have_db: bool, remote_files: list[str], pack_name: str = "mangalnath_clump") -> dict:
    """Called once when the window opens. user = {login, name, role: admin|reviewer|staff}. pack_name: which client
    (each desk window has its own data in R2: Mangalnath & Clump, Advitiya Imaging …)."""
    import importlib
    from .core.db import DB
    from .core.session import Session
    from . import api
    _install_links()
    _install_files()
    STATE["remote"] = set(remote_files or [])
    if pack_name not in PACKS:
        raise ValueError(f"unknown client {pack_name}")
    pack = importlib.import_module(f"{__package__}.packs.{pack_name}").PACK   # no desktop (Qt) code in the browser
    STATE["capture"] = False                         # schema creation is not a 'change' to replay
    os.makedirs(DATA, exist_ok=True)
    db = DB(DATA)
    db.con.close()
    _connect(db)
    db.user = user.get("name") or user.get("login") or "staff"
    STATE["db"] = db
    session = Session(pack, db)
    STATE["session"] = session
    STATE["capture"] = True
    if not have_db:
        db.log(None, None, "Desk started in the MV Company app", pack.app_name)
    db.log(session.code, None, "Window opened", user.get("role") or "")
    for root, _, files in os.walk(DATA):              # files made by the start are not 'changes'
        for f in files:
            p = os.path.join(root, f)
            s_ = os.stat(p)
            STATE["seen"][_rel(p)] = (s_.st_mtime, s_.st_size)
    STATE["dirty"] = True
    save()
    return api.state(session)


# ------------------------------------------------------------------ calling the engine from the window
def jsonable(o):
    if isinstance(o, decimal.Decimal):
        return float(o)
    if isinstance(o, (dt.datetime, dt.date)):
        return o.isoformat()
    if dataclasses.is_dataclass(o) and not isinstance(o, type):
        return dataclasses.asdict(o)
    if isinstance(o, (set, frozenset, tuple)):
        return list(o)
    if isinstance(o, (bytes, bytearray)):
        return base64.b64encode(bytes(o)).decode()
    if isinstance(o, sqlite3.Row):
        return dict(o)
    return str(o)


def call(name: str, args_json: str = "[]", kwargs_json: str = "{}") -> str:
    """Run one screen action from mvc/api.py by name: 'bank_rows', [args], {kwargs}. Only api functions can be
    called. Saves afterwards. Returns JSON {ok, value} or {ok: false, error}."""
    from . import api
    try:
        if name.startswith("_") or not hasattr(api, name) or not inspect.isfunction(getattr(api, name)) or \
                getattr(api, name).__module__ != api.__name__:
            raise ValueError(f"unknown action {name}")
        f = getattr(api, name)
        args = json.loads(args_json or "[]")
        kw = json.loads(kwargs_json or "{}")
        params = list(inspect.signature(f).parameters)
        if params and params[0] == "s":
            args = [STATE["session"]] + list(args)
        if "progress" in params and "progress" not in kw:
            kw["progress"] = _progress_fn()
        if name != "state":
            refresh_if_changed()
            STATE["session"].code = STATE["db"].get("web_company:" + STATE["db"].user) or STATE["session"].code
        value = _with_lock(f, *args, **kw) if name in LOCKED_CALLS else f(*args, **kw)
        if name == "switch":                          # each person keeps their own open company
            STATE["db"].set("web_company:" + STATE["db"].user, STATE["session"].code)
        save()
        return json.dumps({"ok": True, "value": value}, default=jsonable)
    except Exception as e:  # noqa
        traceback.print_exc()
        try:
            save()
        except Exception:  # noqa
            pass
        return json.dumps({"ok": False, "error": str(e) or e.__class__.__name__})
