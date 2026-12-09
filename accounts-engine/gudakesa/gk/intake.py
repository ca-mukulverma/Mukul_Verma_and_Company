"""WhatsApp intake, Desk side (docs/AUTOMATION_PLAN.md §4-B).

MVC's dedicated WhatsApp number sits in the client's group. A small listener on MVC's office PC sends every message
to the MV Company app; files go to a private file store. This Desk collects its files (and the group's text
messages) at its contact times - weekdays 11:30 / 13:00 / 16:00 / 19:00 - or on 'Get WhatsApp files', confirms
them (the website then deletes its copy) and puts each one where it belongs:

  BANK      bank statement           -> Bank: imported, lines suggested (never posted)        [automatic]
  PURCHASE  Atlassian / Figma etc.   -> Purchases & RCM: read as DRAFT                         [automatic]
  SUSPENSE  the filled suspense Excel -> Suspense: answers read                                [automatic]
  PO        purchase order PDF       -> Billing: read into a DRAFT order, approved on a click   [automatic]
  ORDER     order screenshot / text  -> Billing: new order DRAFT with the evidence             [click]
  DAYS      Microgenesis days / OT   -> Billing: enter the days                                [click]
  PAYROLL   attendance / changes     -> Payroll: inputs for the month                          [click]
  DOCUMENT  26AS, 2B, challans …     -> filed by month                                         [automatic]
  TEXT      typed message            -> suspense answers matched; otherwise logged as information

No AI: file type, words in the file name and message (English + Hinglish), and who sent it. When staff move a file
to another kind ('Re-file'), the Desk remembers that sender / file-name pattern.
"""
from __future__ import annotations

import datetime as dt
import os
import re
import shutil

from .db import DB, user_name

KINDS = {
    "BANK": "Bank statement", "PURCHASE": "Purchase / import invoice", "SUSPENSE": "Suspense answers (Excel)",
    "PO": "Purchase order", "ORDER": "Order (screenshot / message)", "DAYS": "Resource days / OT",
    "PAYROLL": "Attendance / salary change", "DOCUMENT": "Document (26AS, 2B, challan, letter)", "TEXT": "Message",
    "OTHER": "Other",
}
AUTO = {"BANK", "PURCHASE", "SUSPENSE", "PO", "DOCUMENT", "TEXT"}
WORDS = [  # (regex on file name + caption, kind) - first match wins
    (r"suspense|please explain", "SUSPENSE"),
    (r"statement|stmt|bank|acct ?st|a/c ?st|passbook|\bhdfc\b|\bicici\b|\bidfc\b|\bsbi\b", "BANK"),
    (r"\bpo\b|purchase ?order|p\.o\.|order no", "PO"),
    (r"atlassian|figma|invoice from|tax invoice|bill from|purchase bill", "PURCHASE"),
    (r"attendance|salary|payroll|leave|lop|joining|joined|resign|increment|hazri|tankhwah", "PAYROLL"),
    (r"days|\bot\b|overtime|timesheet|working days|din", "DAYS"),
    (r"bill bana|bill banao|invoice bana|bill kar|raise (an )?invoice|make (a )?bill|order|licen[cs]e|renewal|quote",
     "ORDER"),
    (r"26as|2b|gstr|challan|tds cert|form ?16|notice|letter|certificate|ais|tis", "DOCUMENT"),
]


def _pattern_keys(sender: str, file_name: str) -> list[str]:
    stem = re.sub(r"[\d_\-\s.]+", " ", os.path.splitext(file_name or "")[0].lower()).strip()
    stem = re.sub(r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|"
                  r"july|august|september|october|november|december|img|wa|scan)\b", " ", stem)
    stem = " ".join(stem.split()[:3])
    keys = []
    if sender and stem:
        keys.append(f"sender+name:{sender}|{stem}")
    if stem:
        keys.append(f"name:{stem}")
    if sender:
        keys.append(f"sender:{sender}")
    return keys


def classify(db: DB, file_name: str, caption: str, sender: str = "") -> tuple[str, str]:
    """(kind, why)."""
    for k in _pattern_keys(sender, file_name):
        r = db.one("SELECT kind, count FROM intake_memory WHERE pattern=?", (k,))
        if r and (r["count"] or 0) >= 1 and not k.startswith("sender:"):
            return r["kind"], f"learnt: {k.split(':', 1)[0]} ({r['count']}x)"
    if not file_name:
        return "TEXT", "typed message"
    text = f"{file_name} {caption or ''}".lower()
    ext = os.path.splitext(file_name)[1].lower()
    for rx, kind in WORDS:
        if re.search(rx, text):
            if kind == "BANK" and ext not in (".pdf", ".xls", ".xlsx", ".csv"):
                continue
            if kind == "SUSPENSE" and ext not in (".xlsx", ".xls"):
                continue
            return kind, f"words: {re.search(rx, text).group(0)}"
    r = db.one("SELECT kind, count FROM intake_memory WHERE pattern=?", (f"sender:{sender}",)) if sender else None
    if r and (r["count"] or 0) >= 2:
        return r["kind"], f"usual kind from this sender ({r['count']}x)"
    if ext in (".jpg", ".jpeg", ".png", ".webp"):
        return "ORDER", "picture (orders come as screenshots)"
    return "DOCUMENT" if ext in (".pdf",) else "OTHER", "nothing recognised"


def learn(db: DB, sender: str, file_name: str, kind: str) -> None:
    now = dt.date.today().isoformat()
    for k in _pattern_keys(sender, file_name):
        db.x("INSERT INTO intake_memory(pattern, kind, count, last_used) VALUES(?,?,1,?) ON CONFLICT(pattern) DO "
             "UPDATE SET count=CASE WHEN kind=excluded.kind THEN count+1 ELSE 1 END, kind=excluded.kind, "
             "last_used=excluded.last_used", (k, kind, now))


# ------------------------------------------------------------------ receiving
def save_item(db: DB, item: dict, content: bytes | None) -> int | None:
    """Store one item from the website (file bytes or a text message). Returns the intake id (None if seen before)."""
    wa_id = str(item.get("waId") or item.get("id"))
    if db.one("SELECT id FROM intake_files WHERE wa_id=?", (wa_id,)):
        return None
    name = re.sub(r'[\\/:*?"<>|]+', "_", item.get("fileName") or "")
    path = None
    when = (item.get("receivedAt") or dt.datetime.now().isoformat())[:19]
    if content is not None and name:
        folder = os.path.join(db.data_dir, "inbox", when[:7])
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, f"{when[:10]}_{wa_id[-6:]}_{name}")
        with open(path, "wb") as f:
            f.write(content)
    kind, why = classify(db, name, item.get("caption") or item.get("text") or "", item.get("sender") or "")
    return db.insert("intake_files", {
        "wa_id": wa_id, "received_at": when, "sender": item.get("sender"), "sender_name": item.get("senderName"),
        "caption": item.get("caption") or item.get("text"), "file_name": name or None, "path": path, "kind": kind,
        "status": "NEW", "note": why})


def fetch(db: DB, progress=None) -> dict:
    """Collect waiting files / messages from the MV Company app, confirm them, use the automatic kinds."""
    import requests
    from . import central
    st = db.settings()
    if not central.configured(st):
        raise central.CentralError("This PC is not linked to the MVC Control Centre (Settings).")
    res = central._call(st, "GET", "/api/desk/files")
    got, ids = [], []
    for item in res.get("items") or []:
        content = None
        if item.get("url"):
            if progress:
                progress(f"Downloading {item.get('fileName')} …")
            try:
                r = requests.get(item["url"], timeout=120)
                r.raise_for_status()
                content = r.content
            except requests.RequestException as e:
                db.log("INTAKE-FAIL", f"{item.get('fileName')}: {e}")
                continue                     # not confirmed: comes again next time
        iid = save_item(db, item, content)
        ids.append(item.get("id"))
        if iid:
            got.append(iid)
    if ids:
        central._call(st, "POST", "/api/desk/files/ack", {"ids": ids})
    used = 0
    for iid in got:
        r = db.one("SELECT kind FROM intake_files WHERE id=?", (iid,))
        if r["kind"] in AUTO:
            try:
                use(db, iid)
                used += 1
            except Exception as e:  # noqa - leave it NEW for staff, with the reason
                db.update("intake_files", iid, {"note": f"could not use automatically: {e}"[:300]})
    db.set_setting("_intake_last", dt.datetime.now().isoformat(timespec="minutes"))
    if got:
        db.log("INTAKE", f"{len(got)} WhatsApp item(s) received, {used} used automatically")
    return {"received": len(got), "used": used}


# ------------------------------------------------------------------ using
def _bank_account(db: DB, path: str, caption: str) -> int | None:
    accs = db.q("SELECT * FROM bank_accounts WHERE COALESCE(tally_ledger,'')<>''")
    text = f"{os.path.basename(path)} {caption or ''}"
    for a in accs:                                     # last 4 digits of the account number
        no = re.sub(r"\D", "", a.get("account_no") or "")
        if no and no[-4:] in re.sub(r"\D", " ", text).split() + [re.sub(r"\D", "", text)[-4:]]:
            return a["id"]
    for a in accs:
        no = re.sub(r"\D", "", a.get("account_no") or "")
        if no and no[-4:] in re.sub(r"\D", "", text):
            return a["id"]
    for a in accs:
        if (a["name"] or "").split()[0].lower() in text.lower():
            return a["id"]
    return accs[0]["id"] if len(accs) == 1 else None


def use(db: DB, iid: int, kind: str | None = None) -> str:
    """Put the item where it belongs. Never posts anything to Tally. Returns what was done."""
    from . import services as S
    from . import suspense as SU
    it = db.one("SELECT * FROM intake_files WHERE id=?", (iid,))
    kind = kind or it["kind"]
    path, cap = it.get("path"), it.get("caption") or ""
    done, ref_table, ref_id = "", None, None
    if kind == "BANK":
        acc = _bank_account(db, path or "", cap)
        if not acc:
            raise ValueError("could not tell which bank account - use 'Import statement' on the Bank screen")
        n, new = S.import_statement(db, acc, path)
        done = f"bank statement imported: {n} lines, {new} new (suggested, not posted)"
    elif kind == "PURCHASE":
        ref_id = S.import_purchase_pdf(db, path)
        ref_table, done = "purchases", "purchase read as DRAFT"
    elif kind == "SUSPENSE":
        got = SU.read_answer_file(db, path)
        done = f"{len(got)} suspense answer(s) read"
    elif kind == "TEXT":
        got = SU.match_text(db, cap) if SU.items(db, ("ASK",)) else []
        done = f"{len(got)} suspense answer(s) matched" if got else "information (logged)"
    elif kind == "PO":
        rows = S.import_po_files(db, [path])
        done = f"PO read: {len(rows)} - check and save in Billing > POs"
    elif kind == "ORDER":
        ev = os.path.join(db.data_dir, "evidence", os.path.basename(path)) if path else None
        if path:
            shutil.copy(path, ev)
        ref_id = db.insert("orders", {"status": "DRAFT", "source": "WHATSAPP", "evidence": ev, "remarks":
                                      f"WhatsApp {it['received_at'][:16]} {it.get('sender_name') or ''}: {cap}"[:400],
                                      "created_by": user_name(), "created_at": dt.datetime.now().isoformat(timespec="seconds")})
        ref_table, done = "orders", "order DRAFT made in Billing (fill customer and lines)"
    elif kind in ("DAYS", "PAYROLL"):
        done = "filed - " + ("enter the days in Billing" if kind == "DAYS" else "enter the inputs in Payroll")
    elif kind in ("DOCUMENT", "OTHER"):
        if path:
            folder = os.path.join(db.data_dir, "documents", it["received_at"][:7])
            os.makedirs(folder, exist_ok=True)
            shutil.copy(path, os.path.join(folder, os.path.basename(path)))
        done = "filed in documents"
    else:
        raise ValueError(f"unknown kind {kind}")
    status = "FILED" if kind in ("DAYS", "PAYROLL", "DOCUMENT", "OTHER", "TEXT") else "USED"
    db.update("intake_files", iid, {"kind": kind, "status": status, "ref_table": ref_table, "ref_id": ref_id,
                                    "note": done[:300], "done_by": user_name(),
                                    "done_at": dt.datetime.now().isoformat(timespec="seconds")})
    db.log("INTAKE", f"#{iid} {it.get('file_name') or 'message'}: {done}")
    return done


def refile(db: DB, iid: int, kind: str) -> str:
    """Staff move an item to another kind: the Desk learns the sender / file-name pattern, then uses it."""
    if kind not in KINDS:
        raise ValueError(f"kind must be one of {', '.join(KINDS)}")
    it = db.one("SELECT * FROM intake_files WHERE id=?", (iid,))
    learn(db, it.get("sender") or "", it.get("file_name") or "", kind)
    db.update("intake_files", iid, {"kind": kind, "status": "NEW"})
    return use(db, iid, kind)


def done(db: DB, ids: list[int]) -> None:
    for i in ids:
        db.update("intake_files", i, {"status": "DONE", "done_by": user_name(),
                                      "done_at": dt.datetime.now().isoformat(timespec="seconds")})


def listing(db: DB, only_open: bool = True) -> list[dict]:
    rows = db.q("SELECT * FROM intake_files " + ("WHERE status='NEW' " if only_open else "") +
                "ORDER BY received_at DESC LIMIT 500")
    for r in rows:
        r["what"] = KINDS.get(r["kind"], r["kind"])
    return rows
