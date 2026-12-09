"""What the screens of the Gudakesa Desk window (MVC portal) ask the engine for.

The desktop screens (gk/ui/*.py, Qt) read the database and call gk/services.py directly. In the portal the screens
are web pages, so the same reading and the same small steps the Qt screens did are here, one function per screen
action, written from the Qt code line by line. Business work stays in services.py and the other modules.
"""
from __future__ import annotations

import datetime as dt
import json
import os

from . import billing as B
from . import services as S
from .db import VERSION, user_name

STATUS_COLORS = {"DRAFT": "#FFF8E1", "READY": "#E3F2FD", "BILLED": "#E8F5E9", "HOLD": "#FCE4EC"}


def _cols(db, table: str, row: dict) -> dict:
    """Only the table's own columns (a screen row may carry worked-out extras such as 'amount')."""
    have = {r["name"] for r in db.q(f"PRAGMA table_info({table})")}
    return {k: v for k, v in row.items() if k in have}


def _now() -> str:
    return dt.datetime.now().isoformat(timespec="seconds")


# ------------------------------------------------------------------ window
def ui_text() -> dict:
    from . import ui_text as T
    return {"BUTTONS": {k: list(v) for k, v in T.BUTTONS.items()}, "WORDS": dict(T.WORDS)}


def settings(db) -> dict:
    st = {k: v for k, v in db.settings().items() if not callable(v)}
    st["_version"] = VERSION
    return st


def status(db) -> dict:
    st = db.settings()
    return {"tally": S.tally_of(db).up(), "test": S.is_test_copy(db, st), "company": st.get("Tally Company") or ""}


def daily_jobs(db, progress=None) -> dict:
    """gk/app.py daily_jobs: monthly drafts, the suspense message, and (Tally open) the daily check, MIS and bank
    memory. Each part keeps its own 'done today' mark, so opening the window again does not repeat work."""
    from . import suspense as SU
    out = {}
    try:
        out["drafts"] = S.make_monthly_drafts(db)
    except Exception as e:  # noqa - never disturb the user; the Home list shows what is not done
        out["drafts_error"] = str(e)
    try:
        r = SU.ask_files(db)
        out["suspense"] = bool(r)
    except Exception as e:  # noqa
        out["suspense_error"] = str(e)
    try:
        if S.tally_of(db).up():
            S.run_daily_check(db)
            S.auto_mis(db)
            S.auto_memory(db)
            out["tally_jobs"] = True
    except Exception as e:  # noqa
        out["tally_error"] = str(e)
    return out


def central_tick(db) -> str | None:
    from . import central
    try:
        return central.tick(db)
    except Exception as e:  # noqa - must never disturb the user
        return f"failed: {e}"


# ------------------------------------------------------------------ Home
def home(db) -> dict:
    d = S.dashboard(db)
    h = dt.datetime.now().hour
    d["hello"] = ("Good morning" if h < 12 else "Good afternoon" if h < 17 else "Good evening") + \
        f", {user_name().title()}"
    d["todo"] = [{"text": t, "target": g, "level": lv} for t, g, lv in S.todo_items(db)]
    d["chart"] = [[dt.date.fromisoformat(r["m"] + "-01").strftime("%b"), r["t"] or 0] for r in reversed(d["sales_by_month"])]
    return d


# ------------------------------------------------------------------ Billing (gk/ui/billing_pages.py BillingPage)
ORDER_FILTERS = {"Open (draft + ready + hold)": "status IN ('DRAFT','READY','HOLD')", "Ready": "status='READY'",
                 "Draft": "status='DRAFT'", "Billed": "status='BILLED'", "All": "1=1"}


def billing_lists(db, flt: str = "Open (draft + ready + hold)", search: str = "") -> dict:
    rows = db.q(f"SELECT * FROM orders WHERE {ORDER_FILTERS.get(flt, '1=1')} ORDER BY id DESC")
    q = (search or "").lower()
    if q:
        rows = [r for r in rows if q in (r["customer"] or "").lower() or q in (r["po_no"] or "").lower()]
    for r in rows:
        r["amount"] = r["taxable"] if r["taxable"] is not None else sum(
            float(l.get("amount") or 0) for l in json.loads(r["lines_json"] or "[]"))
    days = db.q("SELECT * FROM resource_days ORDER BY month DESC, resource")
    st = db.settings()
    for d in days:
        if d["amount"] is None:
            try:
                d["amount"] = float(S.build_invoice(db, "resource_days", d["id"], st).taxable)
            except Exception:  # noqa
                d["amount"] = None
    return {"orders": rows, "days": days, "po_usage": S.po_usage(db), "pos": po_rows(db)}


def po_rows(db) -> list[dict]:
    rows = S.po_list(db)
    for r in rows:
        r["done_txt"] = f"{r['bills_done']} / {r['bills_planned']}" if r["bills_planned"] else str(r["bills_done"])
        r["next_due"] = r["next_due"].isoformat() if r["next_due"] else ""
    return rows


def order_form(db) -> dict:
    st = db.settings()
    return {"customers": [c["ledger"] for c in db.q("SELECT ledger FROM customers WHERE active=1 ORDER BY ledger")],
            "ledgers": sorted(set(S.ledger_list(db)) | {"SOFTWARES", "Software (Cloud)", "Jira Annual Standard",
                                                      "Consulting Services Receipt", "Service & Installation",
                                                      "Seats", "Figma", "Slack Pro"}),
            "default_ledger": st.get("Default Sales Ledger (Licence)") or "",
            "post_tds": (st.get("Post TDS Journal") or "").upper() == "YES",
            "resources": [r["name"] for r in db.q("SELECT name FROM resources ORDER BY active DESC, name")],
            "last_month": (dt.date.today().replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")}


def customer_tds(db, ledger: str):
    c = db.one("SELECT tds_pct FROM customers WHERE ledger=?", (ledger,)) if ledger else None
    return (c or {}).get("tds_pct")


def resource_customer(db, name: str) -> str:
    r = db.one("SELECT customer FROM resources WHERE name=?", (name,))
    return (r or {}).get("customer") or ""


def _tds_text(inv) -> str:
    if not inv.tds:
        return "no TDS"
    return (f"TDS ₹ {B.inr(inv.tds)} → customer pays ₹ {B.inr(inv.net_receivable)}"
            + ("" if inv.tds_entry else "   (no entry in Tally)"))


def _order_inv(db, o: dict):
    c = db.one("SELECT * FROM customers WHERE ledger=?", (o.get("customer"),))
    return B.order_invoice({**o, "status": "DRAFT"}, c, db.settings())


def order_calc(db, o: dict) -> dict:
    try:
        inv = _order_inv(db, o)
        gst = inv.igst + inv.cgst + inv.sgst
        return {"calc": f"Taxable {B.inr(inv.taxable)}  +  GST {B.inr(gst)}  =  Total ₹ {B.inr(inv.total)}"
                        f"     |  due {inv.due_date:%d-%m-%Y}", "tds": _tds_text(inv)}
    except Exception as e:  # noqa
        return {"calc": str(e), "tds": ""}


def order_preview(db, o: dict) -> str:
    return S.draft_pdf(db, _order_inv(db, o))


def order_check(db, o: dict, status: str) -> dict:
    """Before saving as READY: problems that stop it, warnings to confirm."""
    if status != "READY":
        return {"hard": [], "warnings": []}
    inv = _order_inv(db, o)
    return {"hard": [e for e in inv.errors if "already billed" not in e], "warnings": list(inv.warnings)}


def order_save(db, o: dict, status: str) -> int:
    o = _cols(db, "orders", o)
    o["status"] = status
    if not o.get("id"):
        o["created_by"], o["created_at"] = user_name(), _now()
    o.pop("_row", None)
    oid = db.upsert("orders", o)
    db.log("ORDER", f"#{oid} {o['customer']} {o['po_no']} -> {status}")
    return oid


def order_copy(db, oid: int) -> dict:
    o = db.one("SELECT * FROM orders WHERE id=?", (oid,))
    for k in ("id", "invoice_no", "taxable", "gst", "total", "tds", "posted_at", "bill_date"):
        o[k] = None
    o["status"] = "DRAFT"
    return o


def _days_inv(db, d: dict):
    r = db.one("SELECT * FROM resources WHERE name=?", (d.get("resource"),))
    c = db.one("SELECT * FROM customers WHERE ledger=?", (r["customer"],)) if r else None
    return B.resource_invoice({**d, "status": "DRAFT"}, r, c, db.settings())


def days_calc(db, d: dict) -> dict:
    try:
        inv = _days_inv(db, d)
        return {"calc": f"Bill: {B.inr(inv.taxable)} + GST {B.inr(inv.igst + inv.cgst + inv.sgst)} = ₹ {B.inr(inv.total)}"
                        + ("\n⚠ " + "; ".join(inv.errors) if inv.errors else ""), "tds": _tds_text(inv)}
    except Exception as e:  # noqa
        return {"calc": str(e), "tds": ""}


def full_month(month: str) -> int | None:
    try:
        a, b = B.month_bounds(month)
        return (b - a).days + 1
    except Exception:  # noqa
        return None


def days_check(db, d: dict, status: str) -> dict:
    hard = []
    if status == "READY":
        inv = _days_inv(db, d)
        hard = [e for e in inv.errors if "already billed" not in e]
    dup = db.one("SELECT id FROM resource_days WHERE resource=? AND month=? AND id<>? AND status<>'HOLD'",
                 (d.get("resource"), d.get("month"), d.get("id") or 0))
    return {"hard": hard, "dup": bool(dup)}


def days_save(db, d: dict, status: str) -> int:
    d = _cols(db, "resource_days", d)
    d["status"] = status
    if not d.get("id"):
        d["created_by"], d["created_at"] = user_name(), _now()
    rid = db.upsert("resource_days", d)
    db.log("DAYS", f"#{rid} {d['resource']} {d['month']} {d['days']}+{d['ot_days']} -> {status}")
    return rid


def add_all_days(db) -> str:
    last = (dt.date.today().replace(day=1) - dt.timedelta(days=1))
    ym = last.strftime("%Y-%m")
    n = 0
    for r in db.q("SELECT name FROM resources WHERE active=1"):
        if not db.one("SELECT id FROM resource_days WHERE resource=? AND month=?", (r["name"], ym)):
            db.insert("resource_days", {"month": ym, "resource": r["name"], "days": last.day, "ot_days": 0,
                                        "status": "DRAFT", "created_by": user_name(),
                                        "remarks": "full month assumed - confirm with Microgenesis",
                                        "created_at": _now()})
            n += 1
    return (f"{n} draft row(s) added for {ym} with full-month days. Edit the days as told by "
            "Microgenesis, then mark READY.")


def mark(db, table: str, ids: list[int], status: str) -> list[str]:
    if table not in ("orders", "resource_days"):
        raise ValueError("bad table")
    st = db.settings()
    bad = []
    for rid in ids:
        r = db.one(f"SELECT * FROM {table} WHERE id=?", (rid,))
        if not r or r["status"] == "BILLED":
            continue
        if status == "READY":
            inv = S.build_invoice(db, table, rid, st)
            if inv.errors:
                bad.append(f"#{rid}: " + "; ".join(inv.errors))
                continue
        db.update(table, rid, {"status": status})
    return bad


def remove(db, table: str, ids: list[int]) -> int:
    if table not in ("orders", "resource_days"):
        raise ValueError("bad table")
    n = 0
    for rid in ids:
        r = db.one(f"SELECT status FROM {table} WHERE id=?", (rid,))
        if r and r["status"] != "BILLED":
            db.delete(table, rid)
            db.log("DELETE", f"{table} #{rid}")
            n += 1
    return n


# ------------------------------------------------------------------ POs billed in parts (gk/ui/po_pages.py)
def po_kinds() -> dict:
    from . import po as PO
    return {"kinds": PO.KINDS, "freq": list(PO.FREQ_MONTHS)}


def po_get(db, pid: int) -> dict:
    p = db.one("SELECT * FROM pos WHERE id=?", (pid,))
    p["schedule"] = db.q("SELECT due, amount, note FROM po_schedule WHERE po_id=? ORDER BY due", (pid,))
    return p


def po_preview(kind: str, value: float, n: int, first: str | None, po_date: str | None, freq: str) -> str:
    from . import po as PO
    if kind == "INSTALMENTS" and value and n:
        f = dt.date.fromisoformat(first or po_date or dt.date.today().isoformat())
        parts = PO.instalments(value, n, f, freq)
        return (f"{len(parts)} bills of Rs {B.inr(parts[0][1])} - first {parts[0][0]:%d-%m-%Y}, "
                f"last {parts[-1][0]:%d-%m-%Y}.")
    if kind == "OPEN":
        return "Bill any amount any time; the app stops when the PO value is used up."
    if kind == "ONE":
        return "Only one bill allowed on this PO - a second bill is blocked."
    return ""


def po_save(db, p: dict, sched_rows: list[list[str]]) -> int:
    """PODialog.save: sched_rows = [[date DD-MM-YYYY, amount, note], ...]."""
    from . import po as PO
    k = p.get("kind")
    if not (p.get("customer") or "").strip():
        raise ValueError("choose the customer")
    if k in ("INSTALMENTS", "OPEN") and not p.get("value"):
        raise ValueError("enter the PO value before GST")
    sched = []
    if k == "SCHEDULE":
        for r, cells in enumerate(sched_rows, 1):
            cells = [(c or "").strip() for c in (list(cells) + ["", "", ""])[:3]]
            if not cells[0] and not cells[1]:
                continue
            d = PO.parse_date(cells[0])
            amt = PO.money(cells[1])
            if not d or not amt:
                raise ValueError(f"schedule row {r}: date must be DD-MM-YYYY and amount a number")
            sched.append({"due": d.isoformat(), "amount": amt, "note": cells[2]})
        if not sched:
            raise ValueError("add the bill dates and amounts of the schedule")
    row_ = {"customer": p["customer"].strip(), "po_no": (p.get("po_no") or "").strip(), "po_date": p.get("po_date"),
            "kind": k, "value": p.get("value") or (sum(s_["amount"] for s_ in sched) if sched else None),
            "bills_planned": int(p.get("bills_planned") or 0) if k == "INSTALMENTS" else (len(sched) or None),
            "frequency": p.get("frequency") if k == "INSTALMENTS" else "", "first_bill": p.get("first_bill"),
            "period_to": p.get("period_to"), "ledger": (p.get("ledger") or "").strip(),
            "description": (p.get("description") or "").strip(), "notes": (p.get("notes") or "").strip(),
            "status": "OPEN"}
    return S.save_po(db, row_, sched if k == "SCHEDULE" else None)


def po_bills_text(db, po_no: str) -> str:
    b = S.po_bills(db, po_no)
    return "\n".join(f"{x['number']}  {x['date']}  Rs {B.inr(x['taxable'] or 0)} before GST  ({x['source']})"
                     for x in b) or "No bill made on this PO yet."


def po_results_text(res: list[dict], claude: bool) -> str:
    lines = []
    for r in res:
        if not r["ok"]:
            lines.append(f"✖ {r['file']}: {r['msg']}")
            continue
        mark_ = "✖" if r["duplicate"] else ("!" if r["missing"] else "✔")
        terms = ""
        if claude:
            terms = (f", payment {r['credit_days']} days" if r.get("credit_days") is not None else "") + \
                    (f" ('{r['pay_terms']}')" if r.get("pay_terms") else "")
        lines.append(f"{mark_} {r['file']}\n     → draft order #{r['order']}: {r['customer'] or '(customer?)'}, "
                     f"PO {r['po_no'] or '(number?)'}, value before GST "
                     f"{B.inr(r['taxable']) if r['taxable'] else '(amount?)'}{terms}"
                     + ("".join(f"\n     • {n}" for n in r["notes"]) if r["notes"] else ""))
    tail = ("\n\nEach PO is now a DRAFT order in Billing. Open it (double-click), check every field against the PO, "
            + ("choose the sales ledger, then 'Save - ready to bill'. " if claude else
               "choose the sales ledger, shorten the description, then 'Save - ready to bill'. ")
            + "✖ = do not bill (already billed or not read).")
    return "\n".join(lines) + tail


def read_po_files(db, paths: list[str], progress=None) -> str:
    return po_results_text(S.import_po_files(db, paths, progress=progress), False)


def claude_po_import(db, text: str, evidence: str = "", progress=None) -> str:
    return po_results_text(S.claude_po_import(db, text, evidence, progress=progress), True)


def claude_instructions() -> str:
    from . import claude_po as CP
    return CP.INSTRUCTIONS


# ------------------------------------------------------------------ Approve & Post (ApprovePage)
def _approve_row(i) -> dict:
    return {"ok": "✖" if i.errors else ("!" if i.warnings else "✔"), "kind": i.kind.title(),
            "date": i.date.isoformat(), "customer": i.customer, "po": i.po_no, "taxable": float(i.taxable),
            "gst": float(i.igst + i.cgst + i.sgst), "total": float(i.total), "tds": float(i.tds),
            "net": float(i.net_receivable), "problems": "; ".join(i.errors + i.warnings) or "OK - ready to post",
            "errors": list(i.errors), "warnings": list(i.warnings), "table": i.source_sheet, "id": i.source_row,
            "key": i.key}


def approve_list(db, check: bool = False, progress=None) -> dict:
    invs = S.ready_invoices(db)
    out = {"rows": [], "next": None}
    if check:
        t = S.tally_of(db)
        if not t.up():
            raise RuntimeError("Tally is not reachable. Open TallyPrime and load the company.")
        S.check_against_tally(db, invs, t)
        st = db.settings()
        a, b = B.fy_bounds(dt.date.today())
        n = B.next_number(t.sales_numbers(a, b), st["Invoice Prefix"])
        out["next"] = f"{st['Invoice Prefix']}{n:0{int(st.get('Number Width') or 3)}d}"
    out["rows"] = [_approve_row(i) for i in invs]
    return out


def draft_for(db, table: str, rid: int) -> str:
    return S.draft_pdf(db, S.build_invoice(db, table, rid))


def post_invoices(db, keys: list[list], progress=None) -> list[list]:
    res = S.post_invoices(db, [(k[0], int(k[1])) for k in keys], progress=progress)
    return [[r["ok"], (f"{r.get('number')} posted - {r['msg']}" if r["ok"] else r["msg"])] for r in res]


# ------------------------------------------------------------------ WhatsApp Outbox (OutboxPage)
def outbox(db, only_new: bool = True) -> list[dict]:
    rows = db.q(f"SELECT * FROM invoices {'WHERE shared=0' if only_new else ''} ORDER BY number DESC")
    for r in rows:
        r["shared_txt"] = "✔ yes" if r["shared"] else "—"
    return rows


def outbox_mark(db, ids: list[int]) -> None:
    for rid in ids:
        r = db.one("SELECT number FROM invoices WHERE id=?", (rid,))
        if r:
            db.update("invoices", rid, {"shared": 1})
            db.log("SHARED", f"{r['number']} shared on WhatsApp")


def reprint(db, rid: int) -> str | None:
    """Re-create the PDF of a posted invoice (e.g. after the stamp image changed)."""
    r = db.one("SELECT * FROM invoices WHERE id=?", (rid,))
    if not r or r["source_table"] not in ("orders", "resource_days"):
        return None
    src = db.one(f"SELECT * FROM {r['source_table']} WHERE id=?", (r["source_id"],))
    if not src:
        return None
    st = db.settings()
    tmp = dict(src)
    tmp["status"] = "DRAFT"
    tmp["bill_date"] = r["date"]                 # worked out on the posted date (GST rate of that day)
    if r["source_table"] == "orders":
        c = db.one("SELECT * FROM customers WHERE ledger=?", (src["customer"],))
        inv = B.order_invoice(tmp, c, st)
    else:
        res = db.one("SELECT * FROM resources WHERE name=?", (src["resource"],))
        c = db.one("SELECT * FROM customers WHERE ledger=?", (res["customer"],))
        inv = B.resource_invoice(tmp, res, c, st)
    inv.number = r["number"]
    from . import pdfinv
    pdfinv.render(inv, st, r["pdf_path"], db.stamp)
    return r["pdf_path"]


# ------------------------------------------------------------------ Bank (gk/ui/other_pages.py BankPage, LineDialog)
BANK_FILTERS = {"To do": "status IN ('NEW','SUGGESTED')", "Posted": "status='POSTED'", "Ignored": "status='IGNORED'",
                "Already in Tally": "status='IN_TALLY'", "Unknown (suspense)": "status='UNKNOWN'", "All": "1=1"}


def _with_password(password: str, fn, *a, **kw):
    """A PDF statement's password is typed on the computer and kept only in that browser (never in the portal):
    it is handed to the statement reader for this one call when the account has none saved."""
    from . import bank as BK
    orig = BK.read_statement
    BK.read_statement = lambda path, pw="", *x, **y: orig(path, pw or password or "", *x, **y)
    try:
        return fn(*a, **kw)
    finally:
        BK.read_statement = orig


def bank_accounts(db) -> list[dict]:
    return [{"id": a["id"], "label": f"{a['name']}  ({a['tally_ledger']})"} for a in db.q("SELECT * FROM bank_accounts ORDER BY id")]


def bank_lines(db, account_id: int, flt: str = "To do") -> dict:
    from . import bank as BK
    rows = db.q(f"SELECT * FROM bank_lines WHERE account_id=? AND {BANK_FILTERS.get(flt, '1=1')} ORDER BY date, id",
                (account_id,))
    for r in rows:
        r["_split_err"] = []
        if r.get("splits_json"):
            r["_split_err"] = BK.check_splits(r, BK.splits_of(r))[0] if r["status"] != "POSTED" else []
            r["vch_type"] = f"{r.get('vch_type') or ''} SPLIT"
            r["ledger"] = (r["note"] or "").split(": ", 1)[-1]
            if r["_split_err"]:
                r["confidence"] = "CHECK"
    todo = [r for r in rows if r["status"] in ("NEW", "SUGGESTED")]
    n_in = (db.one("SELECT COUNT(*) n FROM bank_lines WHERE account_id=? AND status='IN_TALLY'", (account_id,))
            or {}).get("n") or 0
    summ = (f"{len(todo)} to do  •  {sum(1 for r in todo if r['ledger'])} with a ledger"
            + (f"  •  {n_in} already in Tally (not posted again)" if n_in else ""))
    return {"rows": rows, "summary": summ}


def line_form(db, line_id: int) -> dict:
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    leds = S.ledger_list(db) or [c["ledger"] for c in db.q("SELECT ledger FROM customers")]
    return {"line": ln, "ledgers": leds, "bills": S.open_bills(db)}


def line_save(db, line_id: int, upd: dict, rule: str = "") -> None:
    led = (upd.get("ledger") or "").strip()
    db.update("bank_lines", line_id, {"vch_type": upd.get("vch_type"), "ledger": led,
                                      "bill_ref": (upd.get("bill_ref") or "").strip(),
                                      "note": (upd.get("note") or "").strip(),
                                      "status": "SUGGESTED" if led else "NEW", "confidence": "Manual"})
    if (rule or "").strip():
        S.add_rule_from_line(db, line_id, rule.strip())


def import_statement(db, account_id: int, path: str, password: str = "", progress=None) -> list:
    return list(_with_password(password, S.import_statement, db, account_id, path))


def replay_statement(db, account_id: int, path: str, password: str = "", progress=None) -> dict:
    return _with_password(password, S.replay_statement, db, account_id, path, progress=progress)


def refresh_tally_bank(db, progress=None) -> str:
    n1 = S.refresh_outstanding(db, progress)
    n2 = S.refresh_ledgers(db, progress)
    S.suggest_bank(db)
    cnt = {x["g"]: x["n"] for x in db.q("SELECT primary_group AS g, COUNT(*) AS n FROM ledger_cache GROUP BY primary_group")}
    msg = (f"{n1} open bills and {n2} ledgers read from Tally "
           f"({cnt.get('Sundry Debtors', 0)} customers, {cnt.get('Sundry Creditors', 0)} suppliers, "
           f"{cnt.get('Bank Accounts', 0)} banks).\n\nThey are kept in the background: the open bills are "
           "used to match money received, and the ledgers fill the 'Ledger' choices. This list shows "
           "bank statement lines only - it fills after 'Import statement…'.")
    if not n1:
        msg += ("\n\nNo open bills came from Tally's Bills Receivable. If Tally does show bills receivable, "
                "go to Settings → 'Tally check for MVC' and send the file to MVC.")
    return msg


def bank_ignore(db, ids: list[int]) -> None:
    for rid in ids:
        r = db.one("SELECT status FROM bank_lines WHERE id=?", (rid,))
        if r and r["status"] != "POSTED":
            db.update("bank_lines", rid, {"status": "IGNORED"})


def bank_unignore(db, ids: list[int]) -> None:
    """Back to to-do (a line found in Tally only after the person said it is a different entry - asked on screen)."""
    for rid in ids:
        r = db.one("SELECT * FROM bank_lines WHERE id=?", (rid,))
        if not r:
            continue
        if r["status"] == "IN_TALLY":
            db.update("bank_lines", rid, {"tally_match": f"NOT SAME (checked by {user_name()})"})
            db.log("BANK", f"line {rid}: staff say it is not the Tally entry {r['note']}")
        if r["status"] in ("IGNORED", "IN_TALLY"):
            db.update("bank_lines", rid, {"status": "SUGGESTED" if r["ledger"] else "NEW"})


def bank_unknown(db, ids: list[int]) -> int:
    from . import suspense as SU
    ok = [r["id"] for r in (db.one("SELECT id, status FROM bank_lines WHERE id=?", (i,)) for i in ids)
          if r and r["status"] in ("NEW", "SUGGESTED")]
    if ok:
        SU.mark_unknown(db, ok)
    return len(ok)


def green_summary(db, account_id: int) -> dict:
    rows = S.green_lines(db, account_id)
    return {"n": len(rows), "total": sum((r["credit"] or 0) + (r["debit"] or 0) for r in rows),
            "test": S.is_test_copy(db)}


def bank_results(res: list[dict]) -> list[list]:
    return [[x["ok"], f"line {x['id']}: {x['msg']}"] for x in res]


def post_green(db, account_id: int, progress=None) -> list[list]:
    return bank_results(S.post_green(db, account_id, progress=progress))


def post_bank_lines(db, ids: list[int], progress=None) -> list[list]:
    return bank_results(S.post_bank_lines(db, ids, progress=progress))


# ------------------------------------------------------------------ Bank split (gk/ui/bank_split.py)
def split_form(db, line_id: int) -> dict:
    from . import bank as BK
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (ln["account_id"],))
    st = db.settings()
    money_in = bool(ln["credit"])
    try:
        rounding = st["_rule"]("TDS.ROUNDING", ln["date"])
    except Exception:  # noqa
        rounding = ""
    return {"line": ln, "money_in": money_in, "amount": ln["credit"] or ln["debit"], "bank_ledger": acc["tally_ledger"],
            "splits": BK.splits_of(ln) or [],
            "ledgers": S.ledger_list(db) or [c["ledger"] for c in db.q("SELECT ledger FROM customers")],
            "presets": S.tds_presets(db, money_in, ln["date"]), "rounding": rounding, "gst_heads": list(BK.GST_HEADS)}


def split_status(db, line_id: int, splits: list[dict]) -> dict:
    """SplitDialog.update_status: balanced or what is wrong."""
    from . import bank as BK
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    acc = db.one("SELECT * FROM bank_accounts WHERE id=?", (ln["account_id"],))
    err, warn = BK.check_splits(ln, splits, acc["tally_ledger"])
    d = BK.split_difference(ln, splits)
    if not err:
        return {"text": "✔ Balanced - ready to post" + (f"   ({'; '.join(warn)})" if warn else ""),
                "level": "amber" if warn else "green", "diff": d}
    return {"text": (f"✖ Lines are ₹ {B.inr(abs(d))} {'LESS' if d > 0 else 'MORE'} than the bank amount"
                     if abs(d) > 0.004 else "✖ " + err[0]) +
                    ("" if abs(d) <= 0.004 or len(err) == 1 else f"   •   {len(err) - 1} more to fix"),
            "level": "red", "diff": d}


def tds_split(db, line_id: int, party: str, tds_ledger: str, rate: float, bill: str, gst_pct: float) -> dict:
    """TdsHelper.splits: the two lines (or why not)."""
    from . import bank as BK
    ln = db.one("SELECT * FROM bank_lines WHERE id=?", (line_id,))
    rounding = db.settings()["_rule"]("TDS.ROUNDING", ln["date"])
    try:
        sp = BK.tds_split(ln["credit"] or ln["debit"], bool(ln["credit"]), party, tds_ledger, rate, bill, rounding,
                          gst_pct)
        return {"splits": sp, "text": "  •  ".join(f"{x['side']} {x['ledger'] or '(choose)'}  ₹ {B.inr(x['amount'])}"
                                                   for x in sp)}
    except ValueError as e:
        return {"splits": None, "text": str(e)}


def gst_split(db, amounts: dict) -> list[dict]:
    from . import bank as BK
    return BK.gst_challan_split(amounts, db.settings())


def save_splits(db, line_id: int, splits: list[dict]) -> list[str]:
    err, _ = S.save_splits(db, line_id, splits)
    return list(err)


# ------------------------------------------------------------------ Purchases & RCM (PurchasesPage, PurchaseDialog)
def purchases(db) -> list[dict]:
    from .purchases import rcm_amount
    st_ = db.settings()
    rows = db.q("SELECT * FROM purchases ORDER BY inv_date DESC")
    inv = {i["number"]: i["taxable"] for i in db.q("SELECT number, taxable FROM invoices")}
    for r in rows:
        try:
            r["rcm_tax"] = rcm_amount(r, st_) if r["rcm"] and r["inr_amount"] else None
        except Exception:  # noqa - a missing rule shows as blank here; posting says why
            r["rcm_tax"] = None
        sv = inv.get(r["sale_invoice_no"] or "")
        r["margin"] = round(sv - r["inr_amount"], 2) if sv is not None and r["inr_amount"] else None
    return rows


def purchase_form(db, pid: int | None = None) -> dict:
    p = db.one("SELECT * FROM purchases WHERE id=?", (pid,)) if pid else \
        {"status": "DRAFT", "rcm": 1, "currency": "USD", "igst_rate": S.rules_num(db, "GST.RCM.IMPORT_RATE")}
    if p.get("igst_rate") in (None, ""):
        p["igst_rate"] = S.rules_num(db, "GST.RCM.IMPORT_RATE", p.get("inv_date"))
    return {"p": p, "vendors": ["Atlassian Pty Ltd", "Figma, Inc."] + S.ledger_list(db),
            "customers": [c["ledger"] for c in db.q("SELECT ledger FROM customers ORDER BY ledger")],
            "sales": [i["number"] for i in db.q("SELECT number FROM invoices ORDER BY number DESC")]}


def purchase_save(db, p: dict) -> int:
    p = _cols(db, "purchases", p)
    p["inr_amount"] = round(float(p.get("fx_amount") or 0) * float(p.get("rate") or 0), 2) or None
    p["rate"] = p.get("rate") or None
    return db.upsert("purchases", p)


def read_purchase_pdfs(db, paths: list[str], progress=None) -> list[list]:
    out = []
    for p in paths:
        try:
            S.import_purchase_pdf(db, p)
            out.append([True, os.path.basename(p)])
        except Exception as e:  # noqa
            out.append([False, f"{os.path.basename(p)}: {e}"])
    return out


def purchase_delete(db, ids: list[int]) -> None:
    for rid in ids:
        r = db.one("SELECT status FROM purchases WHERE id=?", (rid,))
        if r and r["status"] != "POSTED":
            db.delete("purchases", rid)


def post_purchases(db, ids: list[int], create: bool = False, progress=None) -> list[list]:
    """[[ok, msg]]: ok None = a ledger is missing in Tally (the screen asks to create it)."""
    out = []
    for rid in ids:
        r = db.one("SELECT * FROM purchases WHERE id=?", (rid,))
        if not r or r["status"] != "DRAFT":
            continue
        if progress:
            progress(f"Posting {r['inv_no']} …")
        try:
            out.append([True, f"{r['inv_no']}: {S.post_purchase(db, rid, create)}"])
        except LookupError as e:
            out.append([None, f"{r['inv_no']}: {e}"])
        except Exception as e:  # noqa
            out.append([False, f"{r['inv_no']}: {e}"])
    return out


# ------------------------------------------------------------------ period bar (PeriodBar)
def periods() -> dict:
    t = dt.date.today()
    e = t.replace(day=1) - dt.timedelta(days=1)
    qs = (t.month - 1) // 3 * 3 + 1
    qe = dt.date(t.year, qs, 1) - dt.timedelta(days=1)
    qb = dt.date(qe.year, qe.month - 2, 1)
    a, b = B.fy_bounds(t)
    return {"last_month": [e.replace(day=1).isoformat(), e.isoformat()], "last_q": [qb.isoformat(), qe.isoformat()],
            "fy": [a.isoformat(), min(b, t).isoformat()]}


def _fd(v) -> str:
    try:
        return dt.date.fromisoformat(str(v)[:10]).strftime("%d-%m-%Y")
    except ValueError:
        return str(v or "")


def _d(s):
    return dt.date.fromisoformat(str(s)[:10])


# ------------------------------------------------------------------ GST (GstPage)
def run_gst(db, d1: str, d2: str, progress=None) -> dict:
    path, w, s = S.run_gst(db, _d(d1), _d(d2), progress=progress)
    return {"path": path, "issues": [{"a": i[0], "b": i[1], "c": i[2]} for i in w["issues"]], "s": s}


def gst_inputs(db) -> dict:
    inp = S.input_ledgers(db)
    names = [r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group='Duties & Taxes' "
                                     "OR parent='Duties & Taxes' OR upper(name) LIKE '%GST%' ORDER BY name")]
    return {"text": "Input tax ledgers (from Tally): " + "   ".join(
        f"{h}: {inp.get(h) or '✖ not found'}" for h in ("IGST", "CGST", "SGST")), "ok": all(inp.values()),
        "current": inp, "names": names}


def set_inputs(db, chosen: dict) -> None:
    for h, v in chosen.items():
        if h in ("IGST", "CGST", "SGST"):
            db.set_setting(f"Ledger Input {h}", v)
    db.log("SETTINGS", "input tax ledgers chosen from Tally's list")


GST2B_PICK = {"Not in books - enter in Tally": lambda r: r["status"].startswith("IN 2B"),
              "In books, not in 2B": lambda r: r["status"].startswith("IN BOOKS"),
              "Value difference": lambda r: r["status"] == "VALUE DIFFERENCE",
              "Matched": lambda r: r["status"] == "MATCHED",
              "ITC not available": lambda r: r["status"].startswith("ITC NOT")}


def gst2b(db, flt: str = "All") -> dict:
    rows = S.gst2b_rows(db)
    for r in rows:
        r["done"] = "✔ entered" if r["posted"] else ""
    pick = GST2B_PICK.get(flt, lambda r: True)
    per = (db.settings().get("_gst2b_period") or "").replace("_", " to ")
    n = lambda k: sum(1 for r in rows if r["status"].startswith(k))  # noqa: E731
    return {"rows": [r for r in rows if pick(r)],
            "summary": (f"{per}:  {n('MATCHED')} matched  •  {n('IN 2B')} not in books  •  {n('IN BOOKS')} not in 2B"
                        f"  •  {n('VALUE')} differ") if rows else "No 2B matched yet",
            "path": db.settings().get("_gst2b_path") or ""}


def _2b_text(s: dict) -> str:
    return (f"Matched {s['matched']}; ITC at risk (in books, not in 2B) {s['at_risk']}; bills missing "
            f"in books {s['missing_in_books']}; value differences {s['differences']}; Desk vs Tally "
            f"{s['desk_vs_tally']}; RCM problems {s['rcm_problems']}.\n\nCash to pay: "
            + ", ".join(f"{k} ₹ {B.inr(v)}" for k, v in s["cash"].items()) +
            f", RCM ₹ {B.inr(s['rcm_cash'])}\n\nThe list below shows every bill. Bills 'not in books' "
            "can be entered in Tally: select them, 'Choose ledger for selected…', then 'Enter "
            "selected in Tally'.")


def run_2b_mvc(db, d1: str, d2: str, progress=None) -> dict:
    path, s = S.run_gst_2b_from_mvc(db, _d(d1), _d(d2), progress=progress)
    db.set_setting("_gst2b_path", path)
    return {"path": path, "text": _2b_text(s)}


def run_2b_files(db, d1: str, d2: str, paths: list[str], progress=None) -> dict:
    path, s = S.run_gst_2b(db, _d(d1), _d(d2), paths if len(paths) > 1 else paths[0], progress=progress)
    db.set_setting("_gst2b_path", path)
    return {"path": path, "text": _2b_text(s)}


def guide_2b(db, why: str = "") -> dict:
    page = db.settings().get("_mvc_client_page") or S.gst2b_download_page(db)
    return {"url": page, "text": ((f"The Desk could not take the 2B by itself:\n{why}\n\n" if why else "") +
            "Where the GSTR-2B is:\n"
            "1. MV Company app → Clients → Gudakesa Technologies → Compliance.\n"
            "2. Open the GSTR-3B of the month: the GSTR-2B JSON is filed there (MVC staff upload it from the GST "
            "portal: Returns → GSTR-2B → Download → Generate JSON).\n"
            "3. Once it is there, '1. Get 2B from MV Company app & match' takes it by itself. Or download it and "
            "use 'Choose 2B file & match…'.\n\nOpen the MV Company app page now?")}


def ledger_choices_2b(db) -> dict:
    exp = [r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group IN ('Indirect Expenses',"
                                   "'Direct Expenses','Purchase Accounts','Fixed Assets') ORDER BY name")]
    sup = [r["name"] for r in db.q("SELECT name FROM ledger_cache WHERE primary_group='Sundry Creditors' ORDER BY name")]
    return {"expense": exp or S.ledger_list(db), "suppliers": sup, "voucher": db.settings().get("2B Voucher Type") or "Purchase",
            "test": S.is_test_copy(db)}


def set_2b_ledger(db, ids: list[int], ledger: str, party: str = "") -> None:
    for rid in ids:
        ch = {"ledger": ledger}
        if party and len(ids) == 1:
            ch["party_ledger"] = party
        db.update("gst2b_rows", rid, ch)


def post_2b(db, ids: list[int], create_parties: bool = False, progress=None) -> list[list]:
    return [[x["ok"], x["msg"]] for x in S.post_2b_rows(db, ids, None, create_parties, progress=progress)]


# ------------------------------------------------------------------ TDS (TdsPage)
def run_tds(db, d1: str, d2: str, file26: str | None = None, progress=None) -> dict:
    path, w = S.run_tds(db, _d(d1), _d(d2), file26 or None, progress=progress)
    return {"path": path, "recon": [dict(zip("pebadx", r)) for r in w["recon"]],
            "pay": [dict(zip(["m", "l", "d", "p", "due"], [r[0], r[1], r[2], r[3], r[4].isoformat()]))
                    for r in w["pay_month"]]}


def run_tds_check(db, d1: str, d2: str, progress=None) -> dict:
    path, s = S.run_tds_check(db, _d(d1), _d(d2), progress=progress)
    return {"path": path, "text": f"Problems on expenses: {s['problems']}\nTDS not paid: ₹ {B.inr(s['not_paid'])}\n"
                                  f"Interest (estimate): ₹ {B.inr(s['interest'])}\nSuppliers not confirmed: "
                                  f"{s['vendors_unconfirmed']}\nForm 16A missing: {s['certs_missing']}"}


# ------------------------------------------------------------------ MIS (MisPage)
def _mis_view(w: dict) -> dict:
    h = w.get("head") or {}
    m = lambda v: B.inr(v or 0).split(".")[0]  # noqa: E731
    return {"k": [[m(h.get("total_sales")), f"{h.get('this_month', '')}: {m(h.get('this_month_sales'))}"
                   + (f" ({h['growth']:+.1f}% vs last month)" if h.get("growth") is not None else "")],
                  [m(h.get("total_receivable")), f"about {h['dso']} days of sales" if h.get("dso") else ""],
                  [m(h.get("over_90")), ""], [m(h.get("net_profit")), f"gross profit {m(h.get('gross_profit'))}"],
                  [m(h.get("cash_bank")), ""], [m(h.get("payable")), ""],
                  [m(h.get("gst_payable")), "balance in Tally"], [m(h.get("tds_receivable")), "TDS deducted by customers"]],
            "chart": [[dt.date.fromisoformat(r[0] + "-01").strftime("%b"), r[1]] for r in w.get("sales_month") or []],
            "ageing": [dict(zip("pabcdt", r)) for r in w.get("ageing") or []],
            "pl": [{"m": r[0], "s": r[1], "gp": r[5], "e": r[7], "n": r[8], "p": r[9]} for r in w.get("pl") or []],
            "path": w.get("path") or "", "pdf": w.get("pdf") or ""}


def mis_last(db) -> dict:
    last = json.loads(db.settings().get("_mis_last") or "{}")
    if not last:
        return {"when": "Not made yet - it is made automatically when Tally is open, or click 'Update now'", "view": None}
    return {"when": f"Last made {last.get('at', '').replace('T', ' ')} for {_fd(last.get('d1'))} to {_fd(last.get('d2'))}",
            "view": _mis_view(last)}


def run_mis(db, d1: str, d2: str, progress=None) -> dict:
    path, w = S.run_mis(db, _d(d1), _d(d2), progress=progress)
    out = mis_last(db)
    if out["view"] is None or not out["view"]["path"]:
        out["view"] = _mis_view({**w, "path": path})
    return out


# ------------------------------------------------------------------ Masters (EditGrid)
MASTER_TABLES = {"employees": "active DESC, code", "customers": "ledger", "resources": "active DESC, name", "bank_accounts": "id", "bank_rules": "keyword",
                 "vendor_tds": "confirmed, ledger", "recurring_bills": "active DESC, customer"}


def master_rows(db, table: str) -> list[dict]:
    if table not in MASTER_TABLES:
        raise ValueError("bad table")
    rows = db.q(f"SELECT * FROM {table} ORDER BY {MASTER_TABLES[table]}")
    if table == "bank_accounts":
        for r in rows:
            r.pop("pdf_password", None)
    return rows


def master_save(db, table: str, cols: list[list], rows: list[dict], deleted: list[int]) -> int:
    """EditGrid.save: every row of the grid, deleted ids; kinds text|num|check."""
    if table not in MASTER_TABLES:
        raise ValueError("bad table")
    n = 0
    with db.tx():
        for rid in deleted:
            db.delete(table, rid)
        for r in rows:
            rec = {}
            for k, _, _, kind in cols:
                v = r.get(k)
                if kind == "check":
                    rec[k] = 1 if v else 0
                else:
                    t = ("" if v is None else str(v)).strip()
                    rec[k] = (float(t.replace(",", "")) if t else None) if kind == "num" else (t or None)
            if not any(v not in (None, 0, "") for v in rec.values()):
                continue
            if r.get("id"):
                db.update(table, r["id"], rec)
            else:
                db.insert(table, rec)
            n += 1
    db.log("MASTER", f"{table} saved ({n} rows)")
    return n


# ------------------------------------------------------------------ Settings (SettingsPage)
def settings_page(db) -> dict:
    st = db.settings()
    from .central import DEFAULT_URL  # noqa: F401 - the portal link is the website itself
    rows = [{"k": k, "v": v} for k, v in sorted(st.items())
            if not k.startswith("_") and k != "Control Centre URL" and not callable(v)]
    err = st.get("_central_last_error")
    cc = (f"Client: {st.get('_central_client') or '-'}   •   rules received: "
          f"{st.get('_central_last_pull') or 'not yet'}   •   last daily report: "
          f"{st.get('_central_last_report') or 'not yet'}" + (f"\n✖ {err}" if err else ""))
    return {"rows": rows, "ledgers": S.ledger_list(db), "central": cc, "central_error": bool(err)}


def settings_save(db, values: dict) -> None:
    for k, v in values.items():
        if not k.startswith("_") and k != "Control Centre URL":
            db.set_setting(k, v or "")
    db.log("SETTINGS", "settings saved")


def central_test(db, progress=None) -> str:
    from . import central
    msg = central.test_connection(db)
    db.set_setting("_central_last_error", "")
    return msg


def tally_test(db, progress=None) -> str:
    t = S.tally_of(db)
    if not t.up():
        raise RuntimeError("No answer from Tally. On the MVC PC: TallyPrime open with the company loaded; F1 > "
                           "Settings > Connectivity > TallyPrime acts as Both, port 9000; the MV Company Tally "
                           "extension installed in this Chrome.")
    comps = t.companies()
    names = t.ledger_names()
    chk = S.ledger_settings_check(db, names)
    want = (db.settings().get("Tally Company") or "").strip()
    same = next((c for c in comps if c.lower() == want.lower()), None)
    if want in comps:
        msg = f"'{want}' found"
    elif same:
        msg = f"'{want}' found (Tally writes it '{same}' - fine, capitals do not matter)"
    else:
        msg = f"'{want}' NOT found - type the name exactly as in the list above"
    bad = [c for c in chk if c["status"] == "MISSING"]
    return (f"Connected. Companies open: {', '.join(comps) or '-'}\n{msg}; {len(names)} ledgers.\n"
            + (f"{len(bad)} ledger name(s) in Settings are not in Tally - click 'Check ledger names'."
               if bad else "All ledger names in Settings are in Tally."))


def check_ledgers(db, progress=None) -> str:
    rows = S.ledger_settings_check(db, progress=progress)
    bad = [r for r in rows if r["status"] != "OK"]
    if not bad:
        return f"All {len(rows)} ledger names are in Tally."
    lines = [f"{'✖' if r['status'] == 'MISSING' else '≈'}  {r['what']}: '{r['ledger']}' - {r['hint']}" for r in bad]
    return (f"{len(rows) - len(bad)} of {len(rows)} found in Tally. Not found:\n\n" + "\n".join(lines) +
            "\n\nFix: change the name in the table above to the Tally name and Save, "
            "or create the ledger in Tally. Postings that need a missing ledger are blocked until then.")


def missing_ledgers(db, progress=None) -> dict:
    rows = S.missing_ledgers(db)
    return {"rows": rows, "text": "\n".join(f"•  {r['ledger']}   (under {r['group']})   - {r['key']}" for r in rows),
            "test": S.is_test_copy(db)}


def tally_check(db, progress=None) -> dict:
    path, summary = S.tally_check(db, progress=progress)
    return {"path": path, "text": summary + "\n\nThe file is downloaded to this computer. Send it to MVC privately "
                                            "(it has ledger names and bills - not in a WhatsApp group)."}


def send_support(db, note: str, progress=None) -> str:
    from . import update
    update.send_support(db, note)
    return "MVC has received the support file."


# ------------------------------------------------------------------ Activity log (LogPage)
def log_rows(db) -> list[dict]:
    return db.q("SELECT * FROM log ORDER BY id DESC LIMIT 2000")


# ------------------------------------------------------------------ Suspense (gk/ui/automation_pages.py SuspensePage)
SUSPENSE_FILTERS = {"Open": None, "Ask client": ("ASK",), "Answered": ("ANSWERED",), "Cleared": ("CLEARED",),
                    "Explained": ("EXPLAINED",), "All": None}


def suspense_list(db, flt: str = "Open") -> dict:
    from . import suspense as SU
    f = SU.OPEN if flt == "Open" else SUSPENSE_FILTERS.get(flt)
    a = SU.ageing(db)
    return {"rows": SU.items(db, f), "open": list(SU.OPEN),
            "ageing": "Open:  " + "   ".join(f"{k} days: {n} (₹ {B.inr(s)})" for k, (n, s) in a.items()),
            "test": S.is_test_copy(db)}


def suspense_message(db, progress=None) -> dict | None:
    from . import suspense as SU
    f = SU.ask_files(db, force=True)
    if not f:
        return None
    how = ("It has the PHONE LINK - the client taps it, chooses, presses Send." if f.get("link") else
           "No phone link (the Desk is not connected to the MV Company app) - attach the Excel.")
    return {"text": f["text"], "xlsx": f["xlsx"],
            "info": f"Message copied - paste it in the Gudakesa group. {how}\n\nThe Excel (to attach if needed) is "
                    f"downloaded to this computer.\n\n{f['text'][:700]}"}


def suspense_from_tally(db, progress=None) -> int:
    from . import suspense as SU
    a, _ = B.fy_bounds(dt.date.today())
    _, _, tables = S._pull(db, dt.date(a.year - 1, 4, 1), dt.date.today(), progress)
    return SU.import_tally_suspense(db, tables)


def suspense_set_ledger(db, item_id: int, ledger: str) -> None:
    from . import suspense as SU
    r = db.one("SELECT status FROM suspense_items WHERE id=?", (item_id,))
    if r and r["status"] != "CLEARED":
        db.update("suspense_items", item_id, {"ledger": ledger,
                                              "status": "ANSWERED" if r["status"] in SU.OPEN else r["status"]})


def suspense_clear(db, ids: list[int], progress=None) -> list[list]:
    from . import suspense as SU
    return [[x["ok"], x["msg"]] for x in SU.clear(db, ids, progress=progress)]


# ------------------------------------------------------------------ Daily check (ChecksPage)
def checks_list(db, flt: str = "Open") -> dict:
    from . import checks as CK
    if flt == "Open":
        rows = CK.open_list(db)
    else:
        rows = db.q("SELECT * FROM exceptions ORDER BY day DESC, id DESC LIMIT 2000")
        for r in rows:
            r["what"] = CK.LABELS.get(r["check_key"], r["check_key"])
            r["level"] = "red" if r["check_key"] in CK.RED else "yellow"
    s = CK.summary(db)
    return {"rows": rows, "state": f"Last day checked: {s['last_day'] or 'never'}   •   open {s['open']}, red {s['red']}"}


def run_check(db, day: str | None = None, progress=None) -> str:
    from . import checks as CK
    r = S.run_daily_check(db, [_d(day)] if day else None, progress=progress)
    return "New: " + (", ".join(f"{CK.LABELS.get(k, k)}: {n}" for k, n in (r or {}).items()) or "nothing")


# ------------------------------------------------------------------ Month close (ClosePage)
def close_months() -> list[list[str]]:
    t = dt.date.today().replace(day=1)
    out = []
    m = t
    for _ in range(12):
        m = (m - dt.timedelta(days=1)).replace(day=1)
        out.append([m.strftime("%Y-%m"), m.strftime("%B %Y")])
    return out


def close_view(db, ym: str) -> dict:
    from . import close as CL
    r = CL.row(db, ym)
    items = [{"ok": "✔" if i["ok"] else "✖", "text": i["text"] + ("  (tick)" if i["manual"] else ""),
              "detail": i["detail"], "by": "", "key": i["key"], "manual": i["manual"], "_ok": i["ok"]}
             for i in CL.checklist(db, ym)]
    if r["status"] == "CLOSED":
        state, closed = f"CLOSED by {r['closed_by']} on {(r['closed_at'] or '')[:16]}", True
    else:
        state, closed = "Open" + (f" (reopened: {r.get('reason')})" if r["status"] == "REOPENED" else ""), False
    return {"items": items, "state": state, "closed": closed}


def close_month(db, ym: str, progress=None) -> str:
    from . import close as CL
    from .db import is_reviewer
    if not is_reviewer():
        raise PermissionError("Only a reviewer or Admin can close a month.")
    return CL.close_month(db, ym, progress=progress)


def reopen_month(db, ym: str, reason: str) -> None:
    from . import close as CL
    from .db import is_admin
    if not is_admin():
        raise PermissionError("Only Admin (MV) can reopen a closed month.")
    CL.reopen(db, ym, reason)


# ------------------------------------------------------------------ WhatsApp inbox (InboxPage)
def inbox(db, waiting: bool = True) -> dict:
    from . import intake as IN
    return {"rows": IN.listing(db, waiting), "kinds": IN.KINDS,
            "state": f"Last collected: {db.settings().get('_intake_last') or 'never'}"}


def inbox_fetch(db, progress=None) -> str:
    from . import intake as IN
    r = IN.fetch(db, progress=progress)
    return f"{r['received']} new, {r['used']} used automatically."


# ------------------------------------------------------------------ Payroll (gk/ui/payroll_page.py)
RUN_COLS = [("code", "Code", 55, False), ("name", "Name", 140, False), ("days_in_month", "Days", 42, False),
            ("gross_fixed", "Monthly salary", 95, False),
            ("lop", "LOP days", 65, True), ("arrears", "Arrears", 75, True), ("bonus", "Bonus", 75, True),
            ("advance", "Advance recovery", 100, True), ("other_ded", "Other deduction", 95, True),
            ("pt_override", "PT (own figure)", 95, True), ("tds_override", "TDS (own figure)", 105, True),
            ("paid_days", "Paid days", 65, False), ("gross", "Gross", 90, False), ("ee_pf", "PF", 65, False),
            ("ee_esic", "ESIC", 55, False), ("pt", "PT", 50, False), ("tds_suggested", "TDS suggested", 90, False),
            ("tds", "TDS", 70, False), ("net", "Net pay", 95, False), ("notes", "Notes", 420, False)]


def payroll_months(db) -> list[str]:
    ms = [r["month"] for r in db.q("SELECT month FROM payroll_runs ORDER BY month DESC")]
    today = dt.date.today()
    last = (today.replace(day=1) - dt.timedelta(days=1)).strftime("%Y-%m")
    for m in (today.strftime("%Y-%m"), last):
        if m not in ms:
            ms.append(m)
    return sorted(set(ms), reverse=True)


def payroll_view(db, month: str) -> dict:
    from . import payroll as P
    run = db.one("SELECT * FROM payroll_runs WHERE month=?", ((month or "").strip(),))
    rows = S.payroll_rows(db, run["id"]) if run else []
    lines = [{**l, "code": e["code"], "name": e["name"], "gross_fixed": P.fixed_gross(e)} for e, l in rows]
    if not run:
        state, level = "Not started", "amber"
    elif run["status"] == "POSTED":
        state, level = f"✔ POSTED to Tally {(run['posted_at'] or '')[:16]} by {run['posted_by']}", "green"
    else:
        state, level = "DRAFT - not posted yet", "amber"
    summ = ""
    if rows:
        t = P.totals([l for _, l in rows])
        admin = P.pf_admin(db, [l for _, l in rows], run["month"])
        summ = (f"{len(rows)} employees   •   Gross ₹ {B.inr(t['gross'])}   •   Net pay ₹ {B.inr(t['net'])}"
                f"   •   PF challan ₹ {B.inr(t['ee_pf'] + t['er_epf'] + t['er_eps'] + t['edli'] + admin)}"
                f"   •   ESIC ₹ {B.inr(t['ee_esic'] + t['er_esic'])}   •   TDS ₹ {B.inr(t['tds'])}")
    elif run:
        summ = "No employees in this month yet."
    return {"run": run, "lines": lines, "state": state, "level": level, "summary": summ,
            "posted": bool(run and run["status"] == "POSTED"),
            "cols": [list(c) for c in RUN_COLS]}


def payroll_start(db, month: str) -> int:
    return S.start_payroll(db, month.strip())


def payroll_save(db, month: str, inputs: list[list]) -> list[dict]:
    """RunTab.save: [[line id, {lop, arrears, ...}], ...] -> problems found by the recalculation."""
    run = db.one("SELECT * FROM payroll_runs WHERE month=?", (month.strip(),))
    if not run:
        raise ValueError("Press 'Start' first.")
    if run["status"] == "POSTED":
        raise ValueError("This month is already posted to Tally and cannot be changed.")
    edit = [k for k, _, _, e in RUN_COLS if e]
    for lid, upd in inputs:
        clean = {}
        for k in edit:
            t = str(upd.get(k) if upd.get(k) is not None else "").replace(",", "").strip()
            try:
                clean[k] = (float(t) if t else None) if k in ("tds_override", "pt_override") else (float(t) if t else 0)
            except ValueError:
                raise ValueError(f"Please check the numbers typed: '{t}'")
        db.update("payroll_lines", int(lid), clean)
    return S.recalc_payroll(db, run["id"])


def payroll_files(db, month: str, which: list[str], progress=None) -> list[str]:
    """The files to download: payslips come as one zip."""
    import zipfile
    run = db.one("SELECT * FROM payroll_runs WHERE month=?", (month.strip(),))
    out = S.payroll_files(db, run["id"], tuple(which))
    paths = [out[k] for k in ("register", "ecr", "esic") if k in out]
    if "payslips" in out:
        z = os.path.join(db.data_dir, "outbox", "Payslips", f"Payslips_{run['month']}.zip")
        with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in out["payslips"]:
                zf.write(p, os.path.basename(p))
        paths.append(z)
    return paths


def salary_ledgers_text(rows: list[dict]) -> str:
    return "\n".join(f"{'✔' if r['status'] != 'MISSING' else '✖'}  {r['code']} {r['name']}: "
                     f"{r['ledger'] or 'no ledger in Tally - use Create missing'}" for r in rows) or "No active employees."


def find_salary_ledgers(db, progress=None) -> str:
    return salary_ledgers_text(S.propose_employee_ledgers(db, progress=progress))


# ------------------------------------------------------------------ Rules (gk/ui/rules_page.py)
SRC_WORDS = {"built-in": "Built into the app", "central": "From MVC Control Centre", "local": "Changed in this office"}


def _show_rule(v) -> str:
    if isinstance(v, list):
        if v and isinstance(v[0], list) and len(v[0]) == 2 and any(isinstance(x, str) for r in v for x in r):
            return ";  ".join(f"{a}: {b}" for a, b in v)
        if v and isinstance(v[0], list) and len(v[0]) == 2:
            out, low = [], 0
            for up, rate in v:
                out.append(f"{low:,}–{up:,}: {rate}%" if up is not None else f"above {low:,}: {rate}%")
                low = up or low
            return ";  ".join(out)
        if v and isinstance(v[0], list):
            return ";  ".join(f"from {a:,}: {b}/month (Feb {c})" for a, b, c in v)
        return "none" if not v else json.dumps(v)
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return f"{v:,}" if abs(v) >= 1000 else f"{v:g}"
    return str(v)


def rules_view(db, on: str, q: str = "") -> dict:
    from . import rules as R
    q = (q or "").strip().lower()
    out = []
    for r in R.in_force(db, on):
        r["shown"] = _show_rule(json.loads(r["value"]))
        r["src"] = SRC_WORDS.get(r["source"], r["source"])
        if r["source"] == "local" and r.get("changed_by"):
            r["src"] += f" ({r['changed_by']})"
        if not q or q in f"{r['key']} {r.get('label')} {r['shown']}".lower():
            out.append(r)
    last = db.settings().get("_central_last_pull")
    return {"rows": out, "central": f"Last update from MVC Control Centre: {last}" if last else
            "Not connected to MVC Control Centre yet"}


def rule_head(r: dict) -> str:
    return (f"Rule {r['key']}   •   now {_show_rule(json.loads(r['value']))} {r.get('unit') or ''}   •   "
            f"{SRC_WORDS.get(r['source'], r['source'])}")


def rule_change(db, key: str, value_text: str, eff: str, note: str) -> None:
    from . import rules as R
    try:
        value = json.loads(value_text.strip())
    except ValueError:
        raise ValueError("The value is not in the right format. Example: 12   or   [[400000, 0], [800000, 5]]")
    if not note.strip():
        raise ValueError("Please write the reason for the change.")
    R.set_local(db, key, value, eff, note.strip(), user_name())
    db.log("RULE", f"{key} = {json.dumps(value)} from {eff} (local): {note}")


def rule_undo(db, rid: int, key: str) -> None:
    from . import rules as R
    R.remove_local(db, rid)
    db.log("RULE", f"office change to {key} removed")


def rule_history(db, key: str) -> str:
    hist = db.q("SELECT * FROM rules WHERE key=? ORDER BY effective_from DESC, source", (key,))
    return "\n".join(f"{h['effective_from']}   {_show_rule(json.loads(h['value']))}   "
                     f"[{SRC_WORDS.get(h['source'], h['source'])}{', ' + h['changed_by'] if h.get('changed_by') else ''}]"
                     f"   {h.get('notes') or ''}" for h in hist)


# ------------------------------------------------------------------ Users & admin (gk/ui/admin_page.py)
# In the portal the people and their level (Staff / Reviewer) are given by the Admin in Accounts; the sign-in is
# the portal's own. The admin screen keeps the data editor and 'Clear trial data'.
def _admin():
    from .db import is_admin
    if not is_admin():
        raise PermissionError("Admin only.")


def admin_tables(db) -> list[str]:
    from . import auth as A
    _admin()
    return A.tables(db)


def admin_table(db, name: str) -> dict:
    from . import auth as A
    _admin()
    cols, rows = A.table_rows(db, name)
    hidden = sorted(A.EDITABLE_EXCLUDE.get(name, set()))
    for r in rows:
        for c in hidden:
            r[c] = "(hidden)"
    return {"cols": cols, "rows": rows, "hidden": hidden}


def admin_save_cell(db, name: str, rowid: int, col: str, value: str) -> None:
    from . import auth as A
    _admin()
    A.save_cell(db, name, rowid, col, value)


def admin_delete_row(db, name: str, rowid: int) -> None:
    from . import auth as A
    _admin()
    A.delete_row(db, name, rowid)


def fresh_counts(db) -> str:
    from . import fresh
    _admin()
    return ", ".join(f"{k.replace('_', ' ')} {n}" for k, n in fresh.counts(db).items() if n)


def fresh_clear(db, employees: bool, desk_memory: bool) -> list[list]:
    from . import fresh
    _admin()
    r = fresh.clear(db, employees=employees, desk_memory=desk_memory)
    return ([[True, f"Backup: {r['backup']}"]] + ([[True, f"Trial files moved to: {r['files']}"]] if r["files"] else [])
            + [[True, "The Desk is ready for real work."]])
