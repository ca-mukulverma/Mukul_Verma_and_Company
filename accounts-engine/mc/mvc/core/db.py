"""Local data: one SQLite file per client app in Documents\\<App>\\, plus the standard folders per company.

Tables
  kv            small settings (last company, Tally URL, ...)
  company_info  facts read from Tally per company: GSTIN, bank account numbers (used by the file guards)
  log           Activity log: who, which company, what, Tally voucher no. (Standard part 7)
  drafts        unposted work; always belongs to one company and one module
  users         staff names and which companies each may open
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import sqlite3
import threading

SCHEMA = """
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS company_info (
  code TEXT PRIMARY KEY, gstin TEXT, banks TEXT, refreshed_at TEXT);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user TEXT, company TEXT, module TEXT,
  action TEXT NOT NULL, detail TEXT, tally_ref TEXT);
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT NOT NULL, module TEXT NOT NULL, kind TEXT,
  payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'amber', created TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS users (
  name TEXT PRIMARY KEY, companies TEXT NOT NULL DEFAULT '*', is_admin INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS drafts_by_company ON drafts(company, module);
CREATE TABLE IF NOT EXISTS bank_memory (
  company TEXT NOT NULL, key TEXT NOT NULL, direction TEXT NOT NULL, ledger TEXT NOT NULL, vch_type TEXT,
  count INTEGER NOT NULL DEFAULT 1, source TEXT NOT NULL, last TEXT,
  PRIMARY KEY (company, key, direction, ledger, source));
CREATE TABLE IF NOT EXISTS statements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT NOT NULL, bank_ledger TEXT NOT NULL, file TEXT,
  first TEXT, last TEXT, opening REAL, closing REAL, tally_opening REAL, lines INTEGER, at TEXT, by TEXT);
CREATE TABLE IF NOT EXISTS suspense_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT NOT NULL, tally_key TEXT NOT NULL, date TEXT, vch_type TEXT,
  vch_no TEXT, bank TEXT, sus_ledger TEXT, narration TEXT, amount REAL, direction TEXT, status TEXT NOT NULL DEFAULT 'OPEN',
  answer TEXT, ledger TEXT, answered_by TEXT, answered_at TEXT, cleared_at TEXT, cleared_ref TEXT, note TEXT,
  UNIQUE (company, tally_key));
"""
COMPANY_SUBFOLDERS = ("inbox", "drafts", "reports", "outbox", "backups")


def documents_dir() -> str:
    home = os.path.expanduser("~")
    for cand in (os.path.join(home, "Documents"), os.path.join(home, "OneDrive", "Documents")):
        if os.path.isdir(cand):
            return cand
    return home


def now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


class DB:
    def __init__(self, data_dir: str):
        self.dir = data_dir
        os.makedirs(self.dir, exist_ok=True)
        self.path = os.path.join(self.dir, "desk.db")
        self._lock = threading.RLock()
        self.con = sqlite3.connect(self.path, check_same_thread=False)
        self.con.row_factory = sqlite3.Row
        self.con.executescript(SCHEMA)
        self.con.commit()
        self.user = os.environ.get("USERNAME") or os.environ.get("USER") or "staff"

    @classmethod
    def for_pack(cls, pack) -> "DB":
        base = os.environ.get("MVC_DATA_DIR") or os.path.join(documents_dir(), pack.data_dir_name)
        db = cls(base)
        for c in pack.companies:
            db.company_dir(c.code)
        return db

    # ----------------------------------------------------------------- basics
    def q(self, sql: str, args=()) -> list[sqlite3.Row]:
        with self._lock:
            return self.con.execute(sql, args).fetchall()

    def x(self, sql: str, args=()) -> int:
        with self._lock:
            cur = self.con.execute(sql, args)
            self.con.commit()
            return cur.lastrowid

    def n(self, sql: str, args=()) -> int:
        """Run a change; returns how many rows it changed."""
        with self._lock:
            cur = self.con.execute(sql, args)
            self.con.commit()
            return cur.rowcount

    def get(self, key: str, default=None):
        r = self.q("SELECT value FROM kv WHERE key=?", (key,))
        return json.loads(r[0]["value"]) if r else default

    def set(self, key: str, value) -> None:
        self.x("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
               (key, json.dumps(value)))

    # ----------------------------------------------------------------- folders (Standard part 8)
    def company_dir(self, code: str, sub: str = "") -> str:
        root = os.path.join(self.dir, code)
        for s in COMPANY_SUBFOLDERS:
            os.makedirs(os.path.join(root, s), exist_ok=True)
        return os.path.join(root, sub) if sub else root

    def out_path(self, code: str, what: str, period: str, ext: str, sub: str = "reports") -> str:
        """Standard file name: <CODE>_<What>_<period>.<ext>, e.g. SMC_Suspense_2026-11.pdf"""
        what = re.sub(r"[^A-Za-z0-9]+", "_", what).strip("_")
        period = re.sub(r"[^A-Za-z0-9-]+", "_", period).strip("_")
        return os.path.join(self.company_dir(code, sub), f"{code}_{what}_{period}.{ext.lstrip('.')}")

    # ----------------------------------------------------------------- company facts from Tally
    def save_company_info(self, code: str, gstin: str, banks: list[dict]) -> None:
        self.x("INSERT INTO company_info(code,gstin,banks,refreshed_at) VALUES(?,?,?,?) ON CONFLICT(code) DO "
               "UPDATE SET gstin=excluded.gstin, banks=excluded.banks, refreshed_at=excluded.refreshed_at",
               (code, gstin, json.dumps(banks), now()))

    def company_info(self, code: str) -> dict:
        r = self.q("SELECT * FROM company_info WHERE code=?", (code,))
        if not r:
            return {"code": code, "gstin": "", "banks": [], "refreshed_at": None}
        d = dict(r[0])
        d["banks"] = json.loads(d["banks"] or "[]")
        return d

    # ----------------------------------------------------------------- activity log (Standard part 7)
    def log(self, company: str | None, module: str | None, action: str, detail: str = "", tally_ref: str = ""):
        self.x("INSERT INTO log(at,user,company,module,action,detail,tally_ref) VALUES(?,?,?,?,?,?,?)",
               (now(), self.user, company, module, action, detail, tally_ref))

    def log_rows(self, company: str | None = None, limit: int = 500) -> list[dict]:
        if company:
            rows = self.q("SELECT * FROM log WHERE company=? OR company IS NULL ORDER BY id DESC LIMIT ?",
                          (company, limit))
        else:
            rows = self.q("SELECT * FROM log ORDER BY id DESC LIMIT ?", (limit,))
        return [dict(r) for r in rows]

    # ----------------------------------------------------------------- drafts (always one company)
    def add_draft(self, company: str, module: str, kind: str, payload: dict, status: str = "amber") -> int:
        return self.x("INSERT INTO drafts(company,module,kind,payload,status,created,updated) VALUES(?,?,?,?,?,?,?)",
                      (company, module, kind, json.dumps(payload), status, now(), now()))

    def drafts(self, company: str, module: str | None = None) -> list[dict]:
        if module:
            rows = self.q("SELECT * FROM drafts WHERE company=? AND module=? ORDER BY id", (company, module))
        else:
            rows = self.q("SELECT * FROM drafts WHERE company=? ORDER BY id", (company,))
        out = []
        for r in rows:
            d = dict(r)
            d["payload"] = json.loads(d["payload"])
            out.append(d)
        return out

    def unposted_count(self, company: str) -> int:
        return self.q("SELECT COUNT(*) n FROM drafts WHERE company=? AND status!='grey'", (company,))[0]["n"]

    def set_draft_status(self, draft_id: int, status: str) -> None:
        self.x("UPDATE drafts SET status=?, updated=? WHERE id=?", (status, now(), draft_id))

    def delete_drafts(self, company: str, module: str | None = None) -> None:
        if module:
            self.x("DELETE FROM drafts WHERE company=? AND module=?", (company, module))
        else:
            self.x("DELETE FROM drafts WHERE company=?", (company,))

    # ----------------------------------------------------------------- users
    def allowed_companies(self, user: str, all_codes: list[str]) -> list[str]:
        r = self.q("SELECT companies FROM users WHERE name=?", (user,))
        if not r or r[0]["companies"] in ("", "*"):
            return list(all_codes)
        allowed = [c.strip() for c in r[0]["companies"].split(",")]
        return [c for c in all_codes if c in allowed]

    def set_user(self, name: str, companies: str = "*", is_admin: bool = False) -> None:
        self.x("INSERT INTO users(name,companies,is_admin) VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET "
               "companies=excluded.companies, is_admin=excluded.is_admin", (name, companies, int(is_admin)))

    def close(self):
        self.con.close()
