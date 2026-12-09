"""New versions through the MVC Control Centre, and 'support files' sent to MVC.

How an update reaches a client PC (see docs/UPDATES.md):
  MV + Claude Code change the code -> pull request -> merged -> GitHub builds GudakesaDesk_Setup_<v>.exe ->
  MV clicks 'Publish update' in the Control Centre -> at its next contact (weekdays 11:30 / 1 / 4 / 7) every client
  PC learns about it -> the app shows 'Update available - Install' -> download (checked with SHA-256) -> silent
  install -> the app restarts. Data (the database folder) is never touched by an update.

Website endpoints used (key in the Authorization header, same as rules / reports):
  GET  /api/desk/version  -> {"version": "1.2.0", "url": "https://.../download?v=1.2.0", "sha256": "...",
                              "notes": "what is new", "mandatory": false}
  GET  <url>              -> the installer (.exe)
  POST /api/desk/support  -> multipart file 'file' (zip) + 'note' -> {"ok": true, "id": ...}
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import zipfile

import requests

from .db import VERSION, _cfg_dir
from .central import DEFAULT_URL, CentralError, _call


def newer(a: str, b: str) -> bool:
    """True if version a is newer than b ('1.10.0' > '1.9.2')."""
    def parts(v):
        return [int(p) if p.isdigit() else 0 for p in (v or "0").split(".")]
    return parts(a) > parts(b)


def check(db) -> dict | None:
    """Ask the Control Centre for the latest version. Saves the answer in settings; None if nothing new or the
    website does not offer updates yet."""
    st = db.settings()
    if not st.get("_central_key"):
        return None
    try:
        res = _call(st, "GET", "/api/desk/version")
    except CentralError as e:
        if "404" in str(e):
            return None          # website not offering updates yet - not an error
        raise
    if res.get("version") and newer(res["version"], VERSION) and res.get("url"):
        db.set_setting("_update_available", json.dumps(res))
        db.log("UPDATE", f"version {res['version']} available")
        return res
    db.set_setting("_update_available", "")
    return None


def available(db) -> dict | None:
    raw = db.settings().get("_update_available") or ""
    try:
        res = json.loads(raw) if raw else None
    except ValueError:
        return None
    return res if res and newer(res.get("version", "0"), VERSION) else None


def download(db, info: dict, progress=None) -> str:
    st = db.settings()
    url = info["url"]
    if url.startswith("/"):
        url = (st.get("Control Centre URL") or DEFAULT_URL).rstrip("/") + url
    dest = os.path.join(tempfile.gettempdir(), f"GudakesaDesk_Setup_{info['version']}.exe")
    h = hashlib.sha256()
    with requests.get(url, stream=True, timeout=60, headers={
            "Authorization": f"Bearer {(st.get('_central_key') or '').strip()}",
            "User-Agent": f"GudakesaDesk/{VERSION}"}) as r:
        if not r.ok:
            raise CentralError(f"download failed ({r.status_code})")
        total = int(r.headers.get("content-length") or 0)
        got = 0
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 16):
                f.write(chunk)
                h.update(chunk)
                got += len(chunk)
                if progress and total:
                    progress(f"Downloading update {info['version']} … {got * 100 // total}%")
    if info.get("sha256") and h.hexdigest().lower() != info["sha256"].lower():
        os.remove(dest)
        raise CentralError("the downloaded file is damaged (check-sum does not match) - not installed")
    db.log("UPDATE", f"version {info['version']} downloaded")
    return dest


def update_script(setup: str, pyw: str, app: str) -> str:
    """The steps that run after this app has closed, as a .cmd file. (1.2.0 passed them to 'cmd /c' as one quoted
    string; Python escaped the inner quotes as \\" which cmd does not understand, so Windows said "cannot find '\\'"
    and the installer never ran.) A batch file needs no nested quotes."""
    return ("@echo off\r\n"
            "rem Gudakesa Desk update - made by the app, deletes itself when done\r\n"
            "ping -n 5 127.0.0.1 >nul\r\n"
            f'"{setup}" /S\r\n'
            f'start "" "{pyw}" "{app}"\r\n'
            'del "%~f0"\r\n')


def install_and_restart(db, setup: str) -> None:
    """Run the installer silently after this app has closed, then start the new version. Windows only."""
    inst = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))   # ...\GudakesaDesk
    pyw = os.path.join(inst, "python", "pythonw.exe")
    app = os.path.join(inst, "app", "GudakesaDesk.pyw")
    bat = os.path.join(tempfile.gettempdir(), "GudakesaDesk_update.cmd")
    with open(bat, "w", encoding="ascii", errors="replace", newline="") as f:
        f.write(update_script(setup, pyw, app))
    u = available(db) or {}
    if u:                                   # shown once by the new version: "Updated to x.y.z - what is new"
        db.set_setting("_whats_new_pending", json.dumps({"version": u.get("version"), "notes": u.get("notes") or ""}))
    db.log("UPDATE", f"installing {os.path.basename(setup)}")
    subprocess.Popen(["cmd", "/c", bat], creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), close_fds=True)


# ------------------------------------------------------------------ support file for MVC
def support_zip(db, note: str = "") -> str:
    """Logs + version + a list of settings names (no passwords, no keys) for MVC to look at with Claude Code.
    Client data (Tally replies) is added only by 'Tally check for MVC' - not here."""
    out = os.path.join(db.data_dir, "reports", f"support_{dt.datetime.now():%Y%m%d_%H%M}.zip")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for name in ("app.log", "crash.log"):
            p = os.path.join(_cfg_dir(), name)
            if os.path.exists(p):
                with open(p, "rb") as f:
                    data = f.read()[-2_000_000:]
                z.writestr(name, data)
        st = db.settings()
        safe = {k: v for k, v in st.items() if not k.startswith("_") and "pass" not in k.lower()
                and "key" not in k.lower() and not callable(v)}
        z.writestr("about.json", json.dumps({"version": VERSION, "python": sys.version, "note": note,
                                             "settings": safe,
                                             "recent_log": db.q("SELECT at,user,action,detail FROM log "
                                                                "ORDER BY id DESC LIMIT 300")}, indent=1,
                                            default=str))
    return out


def send_support(db, note: str = "") -> str:
    st = db.settings()
    path = support_zip(db, note)
    url = (st.get("Control Centre URL") or DEFAULT_URL).rstrip("/") + "/api/desk/support"
    with open(path, "rb") as f:
        r = requests.post(url, files={"file": (os.path.basename(path), f, "application/zip")},
                          data={"note": note}, timeout=60,
                          headers={"Authorization": f"Bearer {(st.get('_central_key') or '').strip()}",
                                   "User-Agent": f"GudakesaDesk/{VERSION}"})
    if r.status_code == 404:
        raise CentralError(f"the website cannot receive support files yet. The file is saved here - send it to "
                           f"MVC privately:\n{path}")
    if not r.ok:
        raise CentralError(f"not sent ({r.status_code}). The file is saved here:\n{path}")
    db.log("SUPPORT", f"support file sent to MVC ({os.path.basename(path)})")
    return path


def whats_new_after_update(db) -> dict | None:
    """Once, on the first start of a newly installed version: {version, notes} to show staff; then forgotten."""
    raw = db.settings().get("_whats_new_pending") or ""
    if not raw:
        return None
    try:
        info = json.loads(raw)
    except ValueError:
        info = {}
    if info.get("version") != VERSION:
        return None
    db.set_setting("_whats_new_pending", "")
    return info
