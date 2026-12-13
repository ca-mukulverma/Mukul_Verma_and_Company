"""MVC Control Centre (the MV Company app's /api/desk/* endpoints, website docs/CONTROL_CENTRE.md).

Each company of a client is its own Control Centre client (its own suspense phone link, its own report):
  Mangalnath -> code MC_SMC, Clump & Coppice -> MC_CNC (Admin adds them in Control Centre → Clients, app MC Desk).

Two ways in:
  * desk window in the MV Company app (web.py): the person's sign-in, header 'X-Accounts-Desk: mc-<code>';
  * desktop (PySide6): Settings → Control Centre address + the company's key (Authorization: Bearer mvcd_...).
"""
from __future__ import annotations

import json
import urllib.error
import urllib.request

WEB = {"on": False}                 # set by web.py: requests go to the portal with the person's sign-in


class CentralError(Exception):
    pass


def desk_header(pack_id: str, code: str) -> str:
    return f"{pack_id.split('_')[0].lower()}-{code.lower()}"           # MC_DESK + SMC -> 'mc-smc'


def _http(method: str, url: str, headers: dict, body: bytes | None, timeout: int = 60) -> tuple[int, bytes]:
    """Desktop transport (web.py replaces this with the window's fetch)."""
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (urllib.error.URLError, OSError) as e:
        raise CentralError(f"The MV Company app could not be reached: {e}") from e


def call(session, method: str, path: str, body: dict | None = None, code: str | None = None) -> dict:
    code = code or session.code
    headers = {"Content-Type": "application/json", "User-Agent": f"MCDesk/{session.pack.app_id}"}
    if WEB["on"]:
        base = ""
        headers["X-Accounts-Desk"] = desk_header(session.pack.app_id, code)
    else:
        base = (session.db.get("central_url") or "").rstrip("/")
        key = session.db.get(f"central_key:{code}") or ""
        if not base or not key:
            raise CentralError("The MV Company app link is not set up: Settings → Control Centre address and the "
                               f"key for {session.pack.company(code).tally_name}.")
        headers["Authorization"] = f"Bearer {key}"
    status, raw = _http(method, base + path, headers, json.dumps(body).encode() if body is not None else None)
    try:
        data = json.loads(raw.decode("utf-8") or "{}")
    except ValueError:
        data = {}
    if status >= 400:
        raise CentralError(data.get("error") or f"The MV Company app answered {status}")
    return data
