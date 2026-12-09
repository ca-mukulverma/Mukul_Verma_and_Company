"""Suspense clearance (docs/AUTOMATION_PLAN.md §4-E).

Where items come from
  * BANK  - bank lines staff cannot identify. Marked UNKNOWN on the Bank screen: they stay in the Desk and are NOT
            posted (MV, 23-Nov-2026), so Tally stays clean; posted once, to the right ledger, when the answer comes.
  * TALLY - entries already sitting in Tally's Suspense ledger (Settings 'Ledger Suspense'); cleared by a NEW journal
            (the old voucher is never touched).

Status of an item
  UNKNOWN  -> staff could not identify it
  ASK      -> MVC staff marked it 'Ask client'; a reminder goes EVERY DAY until answered (MV, 23-Nov-2026)
  ANSWERED -> the client's answer is in (Excel or text); a ledger is suggested
  CLEARED  -> posted (bank line) or journal made (Tally suspense)
  EXPLAINED-> kept with a written reason (e.g. parked by MV) - counts as done for Month close
"""
from __future__ import annotations

import datetime as dt
import os
import re

from .db import DB, user_name
from . import memory as M

OPEN = ("UNKNOWN", "ASK", "ANSWERED")


def now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


def inr(v) -> str:
    from .billing import inr as _inr
    return _inr(v)


# ------------------------------------------------------------------ items
def mark_unknown(db: DB, line_ids: list[int], note: str = "") -> int:
    """Bank lines staff cannot identify -> Unknown (kept in the Desk, not posted)."""
    n = 0
    with db.tx():
        for i in line_ids:
            ln = db.one("SELECT l.*, a.name bank FROM bank_lines l JOIN bank_accounts a ON a.id=l.account_id "
                        "WHERE l.id=?", (i,))
            if not ln or ln["status"] == "POSTED":
                continue
            db.update("bank_lines", i, {"status": "UNKNOWN"})
            if not db.one("SELECT id FROM suspense_items WHERE bank_line_id=?", (i,)):
                db.insert("suspense_items", {
                    "source": "BANK", "bank_line_id": i, "date": ln["date"], "amount": ln["credit"] or ln["debit"],
                    "direction": "IN" if ln["credit"] else "OUT", "narration": ln["narration"], "bank": ln["bank"],
                    "status": "UNKNOWN", "note": note or None, "created_at": now()})
            n += 1
    if n:
        db.log("SUSPENSE", f"{n} bank line(s) marked unknown")
    return n


def import_tally_suspense(db: DB, tables: dict) -> int:
    """Read entries of the Suspense ledger from Tally vouchers (Tally.vouchers() tables) as items."""
    led = (db.settings().get("Ledger Suspense") or "Suspense").strip()
    vch = {v["VCH_KEY"]: v for v in tables.get("Vouchers", [])}
    n = 0
    with db.tx():
        for le in tables.get("LedgerEntries", []):
            if (le.get("LEDGERNAME") or "").strip() != led:
                continue
            key = f"{le['VCH_KEY']}#{le.get('LINE')}"
            if db.one("SELECT id FROM suspense_items WHERE tally_key=?", (key,)):
                continue
            v = vch.get(le["VCH_KEY"], {})
            d = v.get("DATE", "")
            dr, cr = float(le.get("DR") or 0), float(le.get("CR") or 0)
            db.insert("suspense_items", {
                "source": "TALLY", "tally_key": key, "date": f"{d[:4]}-{d[4:6]}-{d[6:8]}" if len(d) == 8 else None,
                "amount": round(abs(dr - cr), 2), "direction": "OUT" if dr > cr else "IN",
                "narration": f"{v.get('VOUCHERTYPENAME', '')} {v.get('VOUCHERNUMBER', '')}: {v.get('NARRATION') or ''}"
                             .strip(), "bank": "", "status": "UNKNOWN", "created_at": now()})
            n += 1
    if n:
        db.log("SUSPENSE", f"{n} entr(ies) read from Tally's '{led}' ledger")
    return n


def items(db: DB, status: tuple | None = None) -> list[dict]:
    rows = db.q("SELECT * FROM suspense_items ORDER BY date, id")
    today = dt.date.today()
    for r in rows:
        r["age"] = (today - dt.date.fromisoformat(r["date"][:10])).days if r.get("date") else 0
        r["bucket"] = "0-30" if r["age"] <= 30 else "31-60" if r["age"] <= 60 else "60+"
    return [r for r in rows if not status or r["status"] in status]


def ageing(db: DB) -> dict:
    out = {"0-30": [0, 0.0], "31-60": [0, 0.0], "60+": [0, 0.0]}
    for r in items(db, OPEN):
        out[r["bucket"]][0] += 1
        out[r["bucket"]][1] += r["amount"] or 0
    return out


def mark_ask(db: DB, ids: list[int]) -> int:
    n = 0
    for i in ids:
        r = db.one("SELECT status FROM suspense_items WHERE id=?", (i,))
        if r and r["status"] == "UNKNOWN":
            db.update("suspense_items", i, {"status": "ASK", "asked_at": now()})
            n += 1
    db.log("SUSPENSE", f"{n} item(s) marked 'Ask client'")
    return n


def explain(db: DB, ids: list[int], reason: str) -> None:
    if not (reason or "").strip():
        raise ValueError("write why it is kept (e.g. 'parked by MV')")
    for i in ids:
        db.update("suspense_items", i, {"status": "EXPLAINED", "note": reason.strip()})
    db.log("SUSPENSE", f"{len(ids)} item(s) explained: {reason.strip()}")


def reopen(db: DB, ids: list[int]) -> None:
    for i in ids:
        r = db.one("SELECT status FROM suspense_items WHERE id=?", (i,))
        if r and r["status"] == "EXPLAINED":
            db.update("suspense_items", i, {"status": "UNKNOWN"})


# ------------------------------------------------------------------ asking the client
# What the client chooses first (MV, 28-Nov-2026): the nature of the entry; then a ledger of that nature only.
# (label, Excel range name, Tally groups whose ledgers are offered)
NATURES = [
    ("Payment to a supplier / party", "N_SUPPLIER", ("Sundry Creditors",)),
    ("Money from a customer", "N_CUSTOMER", ("Sundry Debtors",)),
    ("Expense", "N_EXPENSE", ("Indirect Expenses", "Direct Expenses", "Purchase Accounts")),
    ("Income", "N_INCOME", ("Indirect Incomes", "Direct Incomes", "Sales Accounts")),
    ("Loan taken / repaid by us", "N_LOAN_TAKEN", ("Loans (Liability)", "Secured Loans", "Unsecured Loans",
                                                  "Bank OD A/c")),
    ("Loan / advance given by us", "N_LOAN_GIVEN", ("Loans & Advances (Asset)", "Deposits (Asset)")),
    ("Salary / staff", "N_STAFF", ("@salary",)),
    ("Tax paid (GST / TDS / income tax)", "N_TAX", ("Duties & Taxes",)),
    ("Director / owner's money", "N_CAPITAL", ("Capital Account", "Reserves & Surplus")),
    ("Asset bought / sold", "N_ASSET", ("Fixed Assets", "Investments")),
    ("Transfer between our own accounts", "N_OWN", ("Bank Accounts", "Cash-in-Hand", "Bank OD A/c")),
    ("Something else (write in column 3)", "N_OTHER", ()),
]


def nature_ledgers(db: DB) -> dict[str, list[str]]:
    """{nature label: [ledger names]} from the ledger list read from Tally (Bank → Refresh bills & ledgers)."""
    st = db.settings()
    sal_group = (st.get("Salary Payable Group") or "Salary Payable").strip()
    staff = {st.get("Ledger Staff Advance") or "", st.get("Ledger Salary Payable") or ""} - {""}
    rows = db.q("SELECT name, parent, primary_group FROM ledger_cache ORDER BY name")
    out = {}
    for lab, _, groups in NATURES:
        if "@salary" in groups:
            names = [r["name"] for r in rows if r["parent"] == sal_group or r["name"] in staff]
            names += [e["tally_ledger"] for e in db.q("SELECT tally_ledger FROM employees WHERE active=1 AND "
                                                      "COALESCE(tally_ledger,'')<>''")]
        else:
            names = [r["name"] for r in rows if r["parent"] in groups or r["primary_group"] in groups]
        out[lab] = sorted(dict.fromkeys(names)) or ["(write the name in column 3)"]
    return out


def ask_files(db: DB, on: dt.date | None = None, force: bool = False) -> dict | None:
    """The day's message + Excel for every item marked 'Ask client' and not answered. Made once a day (the daily
    reminder); staff send it from the Outbox. Returns {text, xlsx, n} or None if nothing to ask / already made.

    1.4.0: the client only clicks - column 1 'What is it?' is a drop-down (payment to supplier, expense, income,
    loan, salary, tax ...), column 2 then offers only the ledgers of that kind from Tally, column 3 is for a note."""
    on = on or dt.date.today()
    rows = [r for r in items(db, ("ASK",))]
    if not rows:
        return None
    if not force and all((r.get("last_reminder") or "")[:10] == on.isoformat() for r in rows):
        return None
    st = db.settings()
    folder = os.path.join(db.data_dir, "outbox", "Suspense")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, f"Suspense_{on:%Y-%m-%d}.xlsx")
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font, PatternFill
    from openpyxl.workbook.defined_name import DefinedName
    from openpyxl.worksheet.datavalidation import DataValidation
    wb = Workbook()
    ws = wb.active
    ws.title = "Please explain"
    ws.append([f"{st.get('Company Name', '')} - bank entries we could not identify (as on {on:%d-%m-%Y})"])
    ws["A1"].font = Font(bold=True, size=12)
    ws.append(["For each line: (1) click the yellow cell and choose what it is, (2) choose the party / ledger, "
               "(3) add a note if needed. Save and send this file back in the group."])
    ws.append([])
    head = ["Ref", "Date", "Bank", "Money", "Amount (Rs)", "Bank narration", "1. What is it? (choose)",
            "2. Which party / ledger? (choose)", "3. Anything to add (optional)"]
    ws.append(head)
    for c in ws[4]:
        c.font = Font(bold=True)
        c.alignment = Alignment(wrap_text=True, vertical="top")
    yellow = PatternFill("solid", fgColor="FFF2CC")
    for r in rows:
        ws.append([f"S{r['id']}", dt.date.fromisoformat(r["date"][:10]) if r.get("date") else "", r.get("bank") or "",
                   "Received" if r["direction"] == "IN" else "Paid", r["amount"], r.get("narration") or "", "", "", ""])
        for col in (7, 8, 9):
            ws.cell(ws.max_row, col).fill = yellow
        ws.cell(ws.max_row, 2).number_format = "DD-MM-YYYY"
        ws.cell(ws.max_row, 5).number_format = "#,##0.00"
    for col, w in zip("ABCDEFGHI", (8, 12, 16, 10, 14, 50, 34, 40, 36)):
        ws.column_dimensions[col].width = w
    # the lists behind the drop-downs (sheet 'Lists', hidden)
    lists = wb.create_sheet("Lists")
    nl = nature_ledgers(db)
    lists.cell(1, 1, "What is it?")
    lists.cell(1, 2, "List name")
    for i, (lab, rng, _) in enumerate(NATURES, 2):
        lists.cell(i, 1, lab)
        lists.cell(i, 2, rng)
        col = i + 1
        lists.cell(1, col, lab)
        names = nl[lab]
        for j, n in enumerate(names, 2):
            lists.cell(j, col, n)
        letter = lists.cell(1, col).column_letter
        wb.defined_names[rng] = DefinedName(rng, attr_text=f"Lists!${letter}$2:${letter}${len(names) + 1}")
    wb.defined_names["NATURES"] = DefinedName("NATURES", attr_text=f"Lists!$A$2:$A${len(NATURES) + 1}")
    wb.defined_names["NATURE_MAP"] = DefinedName("NATURE_MAP", attr_text=f"Lists!$A$2:$B${len(NATURES) + 1}")
    lists.sheet_state = "hidden"
    last = ws.max_row
    dv1 = DataValidation(type="list", formula1="=NATURES", allow_blank=True, showDropDown=False)
    dv1.promptTitle, dv1.prompt = "What is it?", "Choose from the list"
    dv2 = DataValidation(type="list", formula1="=INDIRECT(VLOOKUP($G5,NATURE_MAP,2,FALSE))", allow_blank=True,
                         showErrorMessage=False)
    dv2.promptTitle, dv2.prompt = "Party / ledger", "Choose column 1 first, then the name from this list"
    ws.add_data_validation(dv1)
    ws.add_data_validation(dv2)
    dv1.add(f"G5:G{last}")
    dv2.add(f"H5:H{last}")
    ws.freeze_panes = "A5"
    wb.save(path)
    total = sum(r["amount"] or 0 for r in rows)
    first = all(not r.get("last_reminder") for r in rows)
    link = ""
    try:                                     # 1.4.1: the phone link (MV Company app) - easiest for the client
        link = publish_link(db) or ""
    except Exception as e:  # noqa - the Excel still goes; the link is added when the website answers
        db.log("SUSPENSE-LINK-FAIL", str(e)[:200])
    lines = [("Dear Sir/Madam, " if first else "Reminder: ") +
             f"we could not identify {len(rows)} bank entr{'y' if len(rows) == 1 else 'ies'} "
             f"(total Rs {inr(total)})."]
    if link:
        lines.append(f"Please tap this link on your phone - for each entry choose what it is and the party, then "
                     f"press Send (takes a minute):\n{link}")
        lines.append("Or fill the attached file (choose from the yellow drop-downs) and send it back, or reply here "
                     "like 'S12 = salary advance to Ramesh'.")
    else:
        lines.append("Please open the attached file - for each line just choose (1) what it is and (2) the party / "
                     "ledger from the yellow drop-downs, save and send it back here. Or reply here like "
                     "'S12 = salary advance to Ramesh'.")
    for r in rows[:15]:
        lines.append(f"S{r['id']}  {r['date'][8:10]}-{r['date'][5:7]}  {'Recd' if r['direction'] == 'IN' else 'Paid'} "
                     f"Rs {inr(r['amount'])}  {(r.get('narration') or '')[:45]}")
    if len(rows) > 15:
        lines.append(f"... and {len(rows) - 15} more in the file")
    text = "\n".join(lines)
    with open(path[:-5] + "_whatsapp.txt", "w", encoding="utf-8") as f:
        f.write(text + "\n")
    with db.tx():
        for r in rows:
            db.update("suspense_items", r["id"], {"last_reminder": on.isoformat(), "reminders": (r["reminders"] or 0) + 1})
    db.log("SUSPENSE", f"{'reminder' if not first else 'request'} for {len(rows)} item(s) put in the Outbox: {path}")
    return {"text": text, "xlsx": path, "n": len(rows), "link": link}


# ------------------------------------------------------------------ 1.4.1: phone link (MV Company app)
def link_payload(db: DB) -> dict:
    """The entries waiting for the client and the client's own Tally ledgers, grouped by nature (as in the Excel)."""
    st = db.settings()
    rows = items(db, ("ASK",))
    nl = nature_ledgers(db)
    return {"company": st.get("Company Name") or "",
            "items": [{"ref": f"S{r['id']}", "date": (r.get("date") or "")[:10], "amount": round(r["amount"] or 0, 2),
                       "direction": r["direction"], "narration": (r.get("narration") or "")[:200],
                       "bank": r.get("bank") or ""} for r in rows],
            "natures": [{"label": lab, "ledgers": [n for n in nl[lab] if not n.startswith("(write")]}
                        for lab, _, _ in NATURES]}


def publish_link(db: DB) -> str | None:
    """Send the entries waiting for the client to the MV Company app; returns the phone link (the same every day)
    or None when the Desk is not connected. Sent again only when the list changed (no needless contact)."""
    import hashlib
    import json
    from . import central as C
    st = db.settings()
    if not C.configured(st):
        return None
    pay = link_payload(db)
    if not pay["items"] and not st.get("_suspense_link"):
        return None                                # nothing asked yet: no contact needed
    sig = hashlib.sha1(json.dumps(pay, sort_keys=True).encode()).hexdigest()
    if st.get("_suspense_link_sig") == sig and st.get("_suspense_link"):
        return st["_suspense_link"]
    res = C._call(st, "POST", "/api/desk/suspense", pay)
    db.set_setting("_suspense_link", res.get("url") or "")
    db.set_setting("_suspense_link_sig", sig)
    db.log("SUSPENSE", f"phone link updated: {len(pay['items'])} entr(ies) for the client")
    return res.get("url")


def fetch_link_answers(db: DB) -> list[dict]:
    """Answers the client gave on the phone link -> items ANSWERED with the chosen ledger (staff still check and
    Clear). Called at every contact time and by the Suspense screen's button."""
    from . import central as C
    st = db.settings()
    if not C.configured(st):
        return []
    res = C._call(st, "GET", "/api/desk/suspense/answers")
    known = {r["name"] for r in db.q("SELECT name FROM ledger_cache")}
    out, done = [], []
    for a in res.get("answers") or []:
        m = re.fullmatch(r"S(\d+)", str(a.get("ref") or ""))
        if not m:
            continue
        led = (a.get("ledger") or "").strip()
        text = " - ".join(x for x in (a.get("nature"), led, a.get("note")) if x)
        try:
            out.append(answer(db, int(m.group(1)), f"(phone) {text}", led if led in known else None))
        except ValueError:
            pass                                   # cleared meanwhile
        done.append(a["ref"])
    if done:
        C._call(st, "POST", "/api/desk/suspense/ack", {"refs": done})
        db.log("SUSPENSE", f"{len(out)} answer(s) received from the client's phone link")
    return out


def pending_reminder(db: DB, on: dt.date | None = None) -> bool:
    on = on or dt.date.today()
    return any((r.get("last_reminder") or "")[:10] != on.isoformat() for r in items(db, ("ASK",)))


# ------------------------------------------------------------------ answers
def _suggest_ledger(db: DB, item: dict, answer: str) -> str:
    """Ledger from the client's words: a ledger name in the answer, else memory of the answer text."""
    from .bank import find_party
    low = answer.lower()
    st = db.settings()
    for words, key in ((("salary advance", "advance to staff", "staff advance", "loan to staff"), "Ledger Staff Advance"),
                       (("gst challan", "gst payment", "gst paid"), "Ledger GST Pay IGST"),
                       (("tds challan", "tds payment", "tds paid"), "Ledger TDS Payable 194J"),
                       (("salary", "wages"), "Ledger Salary Payable")):
        if any(w in low for w in words) and st.get(key):
            if key == "Ledger Salary Payable":
                emp = find_party(answer, [e["tally_ledger"] or e["name"] for e in db.q("SELECT * FROM employees")])
                if emp:
                    return emp
                continue
            return st[key]
    names = [r["name"] for r in db.q("SELECT name FROM ledger_cache")]
    hit = find_party(answer, names)
    if hit:
        return hit
    mem = M.suggest(db, {"narration": answer, "credit": item["amount"] if item["direction"] == "IN" else 0,
                         "debit": item["amount"] if item["direction"] == "OUT" else 0})
    return mem["ledger"] if mem else ""


def answer(db: DB, item_id: int, text: str, ledger: str | None = None) -> dict:
    it = db.one("SELECT * FROM suspense_items WHERE id=?", (item_id,))
    if not it or it["status"] in ("CLEARED",):
        raise ValueError("item not found or already cleared")
    led = ledger if ledger is not None else _suggest_ledger(db, it, text)
    db.update("suspense_items", item_id, {"status": "ANSWERED", "answer": text.strip(), "answered_at": now(),
                                          "ledger": led or it.get("ledger")})
    db.log("SUSPENSE", f"S{item_id} answered: {text.strip()[:80]}" + (f" -> {led}" if led else ""))
    return db.one("SELECT * FROM suspense_items WHERE id=?", (item_id,))


def read_answer_file(db: DB, path: str) -> list[dict]:
    """The Excel sent back by the client (our own format): column 'Ref' S<id> and the yellow answer column."""
    from openpyxl import load_workbook
    ws = load_workbook(path, data_only=True, read_only=True).worksheets[0]
    data = [list(r) for r in ws.iter_rows(values_only=True)]
    hi = next((i for i, r in enumerate(data) if r and str(r[0] or "").strip().lower() == "ref"), None)
    if hi is None:
        raise ValueError("this is not the suspense file the Desk made (no 'Ref' column)")
    head = [str(c or "").lower() for c in data[hi]]
    ni = next((i for i, c in enumerate(head) if "what is it" in c), None)          # 1.4.0 drop-down columns
    li = next((i for i, c in enumerate(head) if "which party" in c), None)
    ai = next((i for i, c in enumerate(head) if "anything to add" in c or "what is this" in c), len(head) - 1)
    known = {r["name"] for r in db.q("SELECT name FROM ledger_cache")}

    def cell(r, i):
        return str(r[i] or "").strip() if i is not None and i < len(r) else ""
    out = []
    for r in data[hi + 1:]:
        if not r or not r[0]:
            continue
        m = re.fullmatch(r"S(\d+)", str(r[0]).strip(), re.I)
        nature, led, note = cell(r, ni), cell(r, li), cell(r, ai)
        if led.startswith("(write"):
            led = ""
        txt = " - ".join(x for x in (nature, led, note) if x)
        if m and txt:
            try:
                out.append(answer(db, int(m.group(1)), txt, led if led in known else None))
            except ValueError:
                pass
    return out


AMT = re.compile(r"(?<![\d.])(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(?![\d])")


def match_text(db: DB, text: str) -> list[dict]:
    """Answers typed in the group: one per line, e.g. '12-Nov 45,000 = salary advance to Ramesh' or
    'S14 - Ramesh advance'. Matched by reference, else by amount (and date if given). Returns answered items."""
    out = []
    open_items = items(db, ("ASK", "UNKNOWN"))
    for line in [l.strip() for l in re.split(r"[\n;]+", text or "") if l.strip()]:
        hit = None
        ref = re.search(r"\bS(\d+)\b", line, re.I)
        if ref:
            hit = next((i for i in open_items if i["id"] == int(ref.group(1))), None)
        words = re.split(r"\s*[=:]\s*|\s+[-–]\s+", line, maxsplit=1)
        expl = words[1] if len(words) > 1 else line
        if not hit:
            amts = [float(a.replace(",", "")) for a in AMT.findall(words[0])]
            amts = [a for a in amts if a >= 10]
            cands = [i for i in open_items if any(abs((i["amount"] or 0) - a) < 1 for a in amts)]
            dm = re.search(r"\b(\d{1,2})[\s\-/.]*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|\d{1,2})", words[0], re.I)
            if dm and len(cands) > 1:
                day = int(dm.group(1))
                cands = [i for i in cands if i.get("date") and int(i["date"][8:10]) == day] or cands
            if len(cands) == 1:
                hit = cands[0]
        if hit:
            out.append(answer(db, hit["id"], expl))
            open_items = [i for i in open_items if i["id"] != hit["id"]]
    return out


# ------------------------------------------------------------------ clearing
def journal_xml(item: dict, ledger: str, suspense_ledger: str, date: dt.date) -> str:
    """New journal moving the amount out of Suspense: money that went OUT (Suspense debited) -> Dr ledger / Cr
    Suspense; money that came IN (Suspense credited) -> Dr Suspense / Cr ledger."""
    from .tally import tdate, x
    a = round(item["amount"], 2)
    dr, cr = (ledger, suspense_ledger) if item["direction"] == "OUT" else (suspense_ledger, ledger)
    narr = (f"Suspense cleared - client's reply: {item.get('answer') or ''} (was {item.get('narration') or ''}) "
            "(Gudakesa Desk)")[:480]
    return (f'<VOUCHER VCHTYPE="Journal" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>{tdate(date)}</DATE>'
            f"<EFFECTIVEDATE>{tdate(date)}</EFFECTIVEDATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>"
            f"<NARRATION>{x(narr)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(dr)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>"
            f"<AMOUNT>-{a:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(cr)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
            f"<AMOUNT>{a:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>")


def clear(db: DB, ids: list[int], progress=None) -> list[dict]:
    """Post each answered item: a bank line is posted to the chosen ledger (and learnt); a Tally suspense entry gets a
    new journal. Every item needs a ledger and a person's click (this function is that click)."""
    from . import close as CL
    from . import services as S
    out = []
    st = db.settings()
    sus = (st.get("Ledger Suspense") or "Suspense").strip()
    for i in ids:
        it = db.one("SELECT * FROM suspense_items WHERE id=?", (i,))
        if not it or it["status"] == "CLEARED":
            out.append({"id": i, "ok": False, "msg": "already cleared"})
            continue
        if not (it.get("ledger") or "").strip():
            out.append({"id": i, "ok": False, "msg": f"S{i}: choose the ledger first"})
            continue
        if it["source"] == "BANK":
            ln = db.one("SELECT * FROM bank_lines WHERE id=?", (it["bank_line_id"],))
            db.update("bank_lines", ln["id"], {"status": "SUGGESTED", "ledger": it["ledger"], "confidence": "Manual",
                                               "vch_type": "Receipt" if ln["credit"] else "Payment",
                                               "note": f"client: {it.get('answer') or ''}"[:200]})
            res = S.post_bank_lines(db, [ln["id"]], progress)[0]
            if not res["ok"] and (db.one("SELECT status FROM bank_lines WHERE id=?", (ln["id"],)) or {}).get(
                    "status") == "IN_TALLY":            # found already entered in Tally: nothing to post
                db.update("suspense_items", i, {"status": "EXPLAINED", "note": res["msg"][:250]})
                out.append({"id": i, "ok": False, "msg": f"S{i}: {res['msg']}"})
                continue
            if not res["ok"]:
                db.update("bank_lines", ln["id"], {"status": "UNKNOWN"})
                out.append({"id": i, "ok": False, "msg": f"S{i}: {res['msg']}"})
                continue
            M.learn(db, M.clean(it.get("answer") or ""), it["direction"], it["ledger"], "", "SUSPENSE")
            db.update("suspense_items", i, {"status": "CLEARED", "cleared_at": now(), "cleared_by": user_name(),
                                            "tally_result": "bank line posted"})
            out.append({"id": i, "ok": True, "msg": f"S{i}: posted to {it['ledger']}"})
        else:
            d = dt.date.fromisoformat(it["date"][:10]) if it.get("date") else dt.date.today()
            if CL.is_closed(db, d):
                d = dt.date.today()               # original month closed: clear on today's date
            try:
                CL.check_open(db, d, "suspense journal")
            except ValueError as e:
                out.append({"id": i, "ok": False, "msg": f"S{i}: {e}"})
                continue
            t = S.tally_of(db)
            leds = t.ledger_names()
            miss = [n for n in (it["ledger"], sus) if n not in leds]
            if miss:
                out.append({"id": i, "ok": False, "msg": f"S{i}: not in Tally: {', '.join(miss)}"})
                continue
            with db.lock():
                res = t.import_vouchers(journal_xml(it, it["ledger"], sus, d))
            if not res["ok"]:
                out.append({"id": i, "ok": False, "msg": f"S{i}: Tally: {'; '.join(res['LINEERROR']) or res}"})
                continue
            db.update("suspense_items", i, {"status": "CLEARED", "cleared_at": now(), "cleared_by": user_name(),
                                            "tally_result": f"journal {d.isoformat()}"})
            db.log("SUSPENSE", f"S{i} cleared by journal: Rs {it['amount']:,.2f} -> {it['ledger']}")
            out.append({"id": i, "ok": True, "msg": f"S{i}: journal made, {it['ledger']}"})
    return out


def summary(db: DB) -> dict:
    rows = items(db, OPEN)
    return {"open": len(rows), "amount": round(sum(r["amount"] or 0 for r in rows), 2),
            "over60": sum(1 for r in rows if r["age"] > 60), "ask": sum(1 for r in rows if r["status"] == "ASK")}
