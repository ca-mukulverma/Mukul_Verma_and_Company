"""Daily self-check of Tally entries (docs/AUTOMATION_PLAN.md §4-I). Read-only: nothing is changed in Tally.

Runs once a day (when the Desk starts, for the days not yet checked) and on 'Run now'. Each problem becomes an
exception: OPEN -> OK (with a reason) / QUERY (asked client or MV) / FIXED. An exception marked OK is never raised
again for the same voucher (UNIQUE check + ref), so the list only shows what is new.
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from . import rules as R
from .db import DB, user_name

LABELS = {
    "CASH": "Cash payment / receipt above the limit",
    "NARRATION": "Voucher without narration",
    "DUP_BILL": "Same supplier bill number twice",
    "SALES_NOT_DESK": "Sales voucher in Tally not made through the Desk / out of series",
    "DESK_NOT_TALLY": "Desk bill not found in Tally",
    "GST_RATE": "GST rate on a bill differs from the customer / service setting",
    "GSTIN": "B2B customer without GSTIN, or wrong state for place of supply",
    "CLOSED_MONTH": "Entry added or altered in a CLOSED month",
    "NEG_BALANCE": "Negative bank / cash balance",
    "TDS_NO_PARTY": "TDS ledger used without a party",
    "TDS_DUE": "Expense where TDS was due but not deducted (or short)",
    "NOT_IN_2B": "Purchase not in GSTR-2B for 2 months",
    "SUSPENSE_OLD": "Suspense item older than 60 days",
    "ON_ACCOUNT": "Receipt 'On Account' not set against a bill",
    "DEBTOR_OLD": "Customer bill older than 90 days",
}
RED = {"CLOSED_MONTH", "NEG_BALANCE", "TDS_DUE", "DESK_NOT_TALLY", "CASH"}


def add(db: DB, day: dt.date, key: str, ref: str, detail: str, amount: float | None = None) -> bool:
    """Record an exception unless the same one (check + ref) was raised before. True if new."""
    cur = db.con.execute("INSERT OR IGNORE INTO exceptions(day, check_key, ref, detail, amount, status, created_at) "
                         "VALUES(?,?,?,?,?, 'OPEN', ?)", (day.isoformat(), key, ref, detail[:500], amount,
                                                           dt.datetime.now().isoformat(timespec="seconds")))
    return cur.rowcount == 1


def set_status(db: DB, ids: list[int], status: str, reason: str = "") -> None:
    if status not in ("OPEN", "OK", "QUERY", "FIXED"):
        raise ValueError("status must be OPEN, OK, QUERY or FIXED")
    if status == "OK" and not (reason or "").strip():
        raise ValueError("write why it is OK")
    now = dt.datetime.now().isoformat(timespec="seconds")
    for i in ids:
        db.update("exceptions", i, {"status": status, "reason": (reason or "").strip() or None, "done_by": user_name(),
                                    "done_at": now})
    db.log("CHECK", f"{len(ids)} exception(s) marked {status}" + (f": {reason.strip()}" if reason else ""))


def open_list(db: DB) -> list[dict]:
    rows = db.q("SELECT * FROM exceptions WHERE status IN ('OPEN','QUERY') ORDER BY day DESC, id DESC")
    for r in rows:
        r["what"] = LABELS.get(r["check_key"], r["check_key"])
        r["level"] = "red" if r["check_key"] in RED else "yellow"
    return rows


def _d(s: str) -> dt.date | None:
    return dt.date(int(s[:4]), int(s[4:6]), int(s[6:8])) if s and len(s) >= 8 and s[:8].isdigit() else None


def _vlabel(v: dict) -> str:
    d = _d(v.get("DATE", ""))
    return f"{v.get('VOUCHERTYPENAME', '')} {v.get('VOUCHERNUMBER', '')} {d:%d-%m-%Y}" if d else v.get("VCH_KEY", "")


def run(db: DB, day: dt.date, tables: dict, masters: dict, fy_tables: dict | None = None,
        balances: dict[str, float] | None = None, tally_sales: dict[str, str] | None = None,
        closed_changes: list[dict] | None = None) -> dict:
    """Run every check for one day. tables = Tally vouchers of the day's month (duplicates and series need the
    month); fy_tables = from the start of the financial year (TDS); balances = {bank/cash ledger: closing on day};
    tally_sales = sales numbers of the month; closed_changes = close.watch() result.
    Returns {check_key: number of new exceptions}."""
    st = db.settings()
    new = collections.Counter()

    def put(key, ref, detail, amount=None):
        if add(db, day, key, ref, detail, amount):
            new[key] += 1
    gpar = {g.get("NAME"): g.get("PARENT", "") for g in masters.get("GROUP", [])}
    lpar = {l.get("NAME", "").strip(): l.get("PARENT", "") for l in masters.get("LEDGER", [])}

    def under(led: str, group: str) -> bool:
        p, seen = lpar.get(led, ""), set()
        while p and p not in seen:
            if p == group:
                return True
            seen.add(p)
            p = gpar.get(p, "")
        return False
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    ds = day.strftime("%Y%m%d")
    vday = [v for v in tables.get("Vouchers", []) if v.get("DATE", "") == ds and v.get("ISCANCELLED") != "Yes"]
    cash_limit = R.num(db, "CHECK.CASH_LIMIT", day)
    tds_rec = (st.get("Ledger TDS Receivable") or "").upper()
    for v in vday:
        ls = lines.get(v["VCH_KEY"], [])
        lab = _vlabel(v)
        # 1 cash
        for le in ls:
            led = le.get("LEDGERNAME", "")
            amt = abs(float(le.get("DR") or 0) - float(le.get("CR") or 0))
            if (under(led, "Cash-in-Hand") or led.upper() == "CASH") and amt > cash_limit:
                put("CASH", v["VCH_KEY"], f"{lab}: cash Rs {amt:,.2f} (limit Rs {cash_limit:,.0f})", amt)
        # 2 narration
        if not (v.get("NARRATION") or "").strip():
            put("NARRATION", v["VCH_KEY"], f"{lab}: no narration")
        # 10 TDS without a party
        tds_cr = [le for le in ls if re.search(r"\bTDS\b", (le.get("LEDGERNAME") or "").upper())
                  and (le.get("LEDGERNAME") or "").upper() != tds_rec and float(le.get("CR") or 0) > 0]
        if tds_cr:
            parties = [le for le in ls if under(le.get("LEDGERNAME", ""), "Sundry Creditors") or
                       under(le.get("LEDGERNAME", ""), "Sundry Debtors") or
                       under(le.get("LEDGERNAME", ""), st.get("Salary Payable Group") or "Salary Payable")]
            if not parties and (v.get("VOUCHERTYPENAME") or "") != "Payroll":
                put("TDS_NO_PARTY", v["VCH_KEY"], f"{lab}: TDS credited without a supplier / employee in the voucher")
    # 3 duplicate supplier bills (in the month)
    seen = collections.defaultdict(list)
    for v in tables.get("Vouchers", []):
        ref = (v.get("REFERENCE") or "").strip()
        if ref and v.get("VOUCHERTYPENAME") in ("Purchase", "Journal") and v.get("ISCANCELLED") != "Yes":
            party = v.get("PARTYLEDGERNAME") or next((le.get("LEDGERNAME") for le in lines.get(v["VCH_KEY"], [])
                                                      if under(le.get("LEDGERNAME", ""), "Sundry Creditors")), "")
            seen[(party, re.sub(r"[^A-Z0-9]", "", ref.upper()))].append(v)
    for (party, ref), vs in seen.items():
        if len(vs) > 1 and any(x.get("DATE") == ds for x in vs):
            put("DUP_BILL", f"{party}|{ref}", f"{party}: bill {vs[0].get('REFERENCE')} booked {len(vs)} times: "
                + ", ".join(_vlabel(x) for x in vs))
    # 4 / 5 sales vs Desk
    prefix = st.get("Invoice Prefix") or ""
    desk = {r["number"]: r for r in db.q("SELECT number, date, customer, taxable, igst, cgst, sgst FROM invoices")}
    for v in vday:
        if (v.get("VOUCHERTYPENAME") or "") != "Sales":
            continue
        no = v.get("VOUCHERNUMBER", "")
        if no not in desk:
            why = "not made through the Desk" if no.startswith(prefix) else f"number not in the series {prefix}…"
            put("SALES_NOT_DESK", no, f"{_vlabel(v)} - {why}")
    if tally_sales is not None:
        for no, r in desk.items():
            if r["date"] and r["date"] <= day.isoformat() and r["date"][:7] == day.strftime("%Y-%m") and no not in tally_sales:
                put("DESK_NOT_TALLY", no, f"Desk bill {no} dated {r['date']} ({r['customer']}) is not in Tally")
    # 6 / 7 GST on sales of the day
    cust = {c["ledger"]: c for c in db.q("SELECT * FROM customers")}
    from .gst import STATE_CODES
    for v in vday:
        if (v.get("VOUCHERTYPENAME") or "") != "Sales":
            continue
        ls = lines.get(v["VCH_KEY"], [])
        party = v.get("PARTYLEDGERNAME") or ""
        c = cust.get(party, {})
        taxable = sum(float(le.get("CR") or 0) - float(le.get("DR") or 0) for le in ls
                      if under(le.get("LEDGERNAME", ""), "Sales Accounts"))
        tax = sum(float(le.get("CR") or 0) - float(le.get("DR") or 0) for le in ls
                  if re.search(r"GST", (le.get("LEDGERNAME") or "").upper()) and "OUTPUT" in (le.get("LEDGERNAME") or "").upper())
        zero = (c.get("supply_type") or "") in ("SEZ-LUT", "Export-LUT")
        rate = 0 if zero else R.num(db, "GST.RATE.SERVICES", day)
        if taxable > 0 and abs(tax - taxable * rate / 100) > 1:
            put("GST_RATE", v["VCH_KEY"], f"{_vlabel(v)} {party}: tax {tax:,.2f} on {taxable:,.2f} is not {rate:g}%")
        gstin = (v.get("PARTYGSTIN") or c.get("gstin") or "").upper()
        if (c.get("reg_type") or "Regular") == "Regular" and not zero and not gstin:
            put("GSTIN", f"{v['VCH_KEY']}|nogstin", f"{_vlabel(v)} {party}: registered customer without GSTIN")
        pos = v.get("PLACEOFSUPPLY") or ""
        if gstin and pos and gstin[:2] in STATE_CODES and STATE_CODES[gstin[:2]] != pos and not zero:
            put("GSTIN", f"{v['VCH_KEY']}|pos", f"{_vlabel(v)} {party}: place of supply {pos} but GSTIN is "
                                                 f"{STATE_CODES[gstin[:2]]}")
    # 8 closed months changed
    for ch in closed_changes or []:
        put("CLOSED_MONTH", f"{ch['ym']}|{ch['kind']}|{ch['ref']}", f"{ch['ym']} is closed - {ch['detail']}")
    # 9 negative balances
    for led, bal in (balances or {}).items():
        if bal < -0.5:
            put("NEG_BALANCE", f"{led}|{day.isoformat()}", f"{led}: balance Rs {bal:,.2f} on {day:%d-%m-%Y}", bal)
    # 11 TDS due not deducted (needs the year)
    if fy_tables is not None:
        from . import tdscheck as TC
        from .billing import fy_bounds
        fy1, _ = fy_bounds(day)
        try:
            for r in TC.expense_check(db, fy_tables, masters, fy1, day):
                if r["date"] == day and r["flag"] and "below the limit" not in r["flag"]:
                    put("TDS_DUE", f"{r['voucher']}|{r['vendor']}", f"{r['voucher']} {r['vendor']}: {r['flag']} "
                                                                    f"(expected Rs {r['expected']:,.0f})", r["expected"])
        except KeyError as e:
            put("TDS_DUE", f"rules|{day.isoformat()}", f"TDS check could not run: {e}")
    # 12 not in 2B for 2 months (from the last GST 2B run)
    import json
    for r in json.loads(st.get("_gst_unmatched") or "[]"):
        if r.get("date") and (day - dt.date.fromisoformat(r["date"])).days > 60:
            put("NOT_IN_2B", f"{r['gstin']}|{r['inv_no']}", f"{r['party']} bill {r['inv_no']} of {r['date']}: not in "
                                                            "GSTR-2B for 2 months - ITC at risk", r.get("tax"))
    # 13 suspense
    old = int(R.num(db, "CHECK.SUSPENSE_DAYS", day))
    for s in db.q("SELECT * FROM suspense_items WHERE status IN ('UNKNOWN','ASK','ANSWERED')"):
        if s.get("date") and (day - dt.date.fromisoformat(s["date"][:10])).days > old:
            put("SUSPENSE_OLD", f"S{s['id']}", f"S{s['id']} {s['date']} Rs {s['amount']:,.2f} {s['narration'] or ''}"
                                               f" - open more than {old} days", s["amount"])
    # 14 receipts On Account (posted from the Desk without a bill)
    days_oa = int(R.num(db, "CHECK.ONACCOUNT_DAYS", day))
    for b in db.q("SELECT * FROM bank_lines WHERE status='POSTED' AND credit>0 AND COALESCE(bill_ref,'')='' "
                  "AND COALESCE(splits_json,'')=''"):
        if b["ledger"] in cust and (day - dt.date.fromisoformat(b["date"][:10])).days > days_oa:
            put("ON_ACCOUNT", f"bank{b['id']}", f"{b['date']} Rs {b['credit']:,.2f} from {b['ledger']} posted On "
                                                f"Account - set it against the bill(s) in Tally", b["credit"])
    # 15 old customer bills
    days_d = int(R.num(db, "CHECK.DEBTOR_DAYS", day))
    for o in db.q("SELECT * FROM outstanding"):
        if o.get("bill_date") and (day - dt.date.fromisoformat(o["bill_date"])).days > days_d:
            put("DEBTOR_OLD", f"{o['party']}|{o['bill']}", f"{o['party']} bill {o['bill']} of {o['bill_date']}: "
                                                          f"Rs {o['pending']:,.2f} pending over {days_d} days",
                o["pending"])
    db.set_setting("_check_last_day", day.isoformat())
    db.log("CHECK", f"daily self-check {day}: " + (", ".join(f"{k} {n}" for k, n in new.items()) or "nothing new"))
    return dict(new)


def summary(db: DB) -> dict:
    rows = open_list(db)
    return {"open": len(rows), "red": sum(1 for r in rows if r["level"] == "red"),
            "query": sum(1 for r in rows if r["status"] == "QUERY"), "last_day": db.settings().get("_check_last_day")}
