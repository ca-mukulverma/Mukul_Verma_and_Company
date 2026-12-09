"""TDS checking (docs/AUTOMATION_PLAN.md §4-F): what Gudakesa should deduct, whether it did, and whether it paid.

All sections, limits, rates, due dates and interest come from the Rules table (Income-tax Act 2025 - sections
renumbered; old section names are kept only for ledger names). A missing rule stops the check with a message.

1. Vendor list  - the Desk proposes it from Tally (supplier, what they were paid for, TDS ledger used before, PAN);
                  MV corrects it once (Masters > TDS on vendors) and it is remembered (confirmed = 1).
2. Expenses     - running yearly total per vendor vs the limit; red flags: due but not deducted, wrong rate, no PAN,
                  lower-deduction certificate expired / used up.
3. Deposits     - TDS deducted month by month vs paid, due date, late-payment interest (estimate).
4. Returns      - deductee-wise quarterly sheets (non-salary from Tally, salary from Payroll) + due dates.
5. Form 16A     - which customer gave the TDS certificate for which quarter.
"""
from __future__ import annotations

import collections
import datetime as dt
import math
import re

from . import rules as R
from .db import DB

# nature -> label, old section, rate rule(s), ledger Setting
NATURES = {
    "PROFESSIONAL": ("Professional fees", "194J(b)", "TDS.PROFESSIONAL.RATE", "Ledger TDS Payable 194J"),
    "TECHNICAL": ("Technical services", "194J(a)", "TDS.TECHNICAL.RATE", "Ledger TDS Payable 194J"),
    "CONTRACT.COMPANY": ("Contractor - company / firm", "194C", "TDS.CONTRACT.COMPANY.RATE", "Ledger TDS Payable 194C"),
    "CONTRACT.INDIVIDUAL": ("Contractor - individual / HUF", "194C", "TDS.CONTRACT.INDIVIDUAL.RATE",
                            "Ledger TDS Payable 194C"),
    "RENT.BUILDING": ("Rent - building", "194I(b)", "TDS.RENT.BUILDING.RATE", "Ledger TDS Payable 194I"),
    "RENT.MACHINERY": ("Rent - machinery", "194I(a)", "TDS.RENT.MACHINERY.RATE", "Ledger TDS Payable 194I"),
    "COMMISSION": ("Commission / brokerage", "194H", "TDS.COMMISSION.RATE", ""),
    "NONE": ("No TDS (goods / foreign / exempt)", "", "", ""),
}
KEYWORDS = [  # words in the expense ledger or party name -> nature
    (r"\brent|lease|premises|office space", "RENT.BUILDING"),
    (r"machine|equipment hire|vehicle hire|car hire", "RENT.MACHINERY"),
    (r"professional|legal|audit|consult|advocate|chartered|ca fees|retainer", "PROFESSIONAL"),
    (r"technical|development|software service|it service|support service|implementation", "TECHNICAL"),
    (r"commission|brokerage", "COMMISSION"),
    (r"contract|labour|courier|transport|freight|printing|advertis|catering|security|housekeeping|repair|"
     r"maintenance|manpower", "CONTRACT"),
]
COMPANY = re.compile(r"\b(pvt|private|ltd|limited|llp|corporation|corp|inc|co\.|company|& co|associates|firm|"
                     r"enterprises|industries|solutions|services|technologies)\b", re.I)
FOREIGN = re.compile(r"\b(inc|pty|gmbh|llc|plc|bv|sarl|pte)\b\.?$", re.I)


def is_tds_ledger(n: str) -> bool:
    u = (n or "").upper()
    return ("TDS" in u or "TCS" in u) and not ("RECIV" in u or "RECEV" in u or "RECEIV" in u) and "INTEREST" not in u


def _chain(masters: dict):
    gpar = {g.get("NAME"): g.get("PARENT", "") for g in masters.get("GROUP", [])}
    lpar = {l.get("NAME", "").strip(): l.get("PARENT", "") for l in masters.get("LEDGER", [])}

    def chain(name: str) -> list[str]:
        out, p, seen = [], lpar.get(name, ""), set()
        while p and p not in seen:
            out.append(p)
            seen.add(p)
            p = gpar.get(p, "")
        return out
    return chain


def _by_voucher(tables: dict) -> dict[str, list[dict]]:
    out = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        out[le["VCH_KEY"]].append(le)
    return out


def _date(v: dict) -> dt.date | None:
    d = v.get("DATE", "")
    return dt.date(int(d[:4]), int(d[4:6]), int(d[6:8])) if len(d) == 8 else None


def nature_of_text(text: str, party: str = "") -> str | None:
    low = (text or "").lower()
    for rx, nat in KEYWORDS:
        if re.search(rx, low):
            if nat == "CONTRACT":
                return "CONTRACT.COMPANY" if COMPANY.search(party or "") else "CONTRACT.INDIVIDUAL"
            return nat
    return None


def rate_for(db: DB, nature: str, on=None) -> float:
    key = NATURES.get(nature, ("", "", "", ""))[2]
    return R.num(db, key, on) if key else 0.0


# ------------------------------------------------------------------ 1. vendor list
def propose_vendors(db: DB, tables: dict, masters: dict) -> list[dict]:
    """Suppliers from Tally with a proposed nature, PAN and rate. Confirmed rows (MV corrected) are kept."""
    chain = _chain(masters)
    pan = {l.get("NAME", "").strip(): (l.get("INCOMETAXNUMBER") or l.get("PANNUMBER") or "").strip().upper()
           for l in masters.get("LEDGER", [])}
    creditors = [l.get("NAME", "").strip() for l in masters.get("LEDGER", [])
                 if "Sundry Creditors" in chain(l.get("NAME", "").strip())]
    imports = {r["vendor"] for r in db.q("SELECT vendor FROM purchases WHERE rcm=1")}
    lines = _by_voucher(tables)
    seen = collections.defaultdict(lambda: {"exp": collections.Counter(), "tds": collections.Counter(), "n": 0})
    for k, ls in lines.items():
        names = [le.get("LEDGERNAME", "") for le in ls]
        for c in set(names) & set(creditors):
            s = seen[c]
            s["n"] += 1
            for n in names:
                ch = chain(n)
                if is_tds_ledger(n):
                    s["tds"][n] += 1
                elif any(g in ch for g in ("Indirect Expenses", "Direct Expenses", "Purchase Accounts",
                                           "Fixed Assets")):
                    s["exp"][n] += 1
    out = []
    keep = {r["ledger"]: r for r in db.q("SELECT * FROM vendor_tds")}
    with db.tx():
        for c in sorted(creditors):
            if c in keep and keep[c].get("confirmed"):
                out.append(keep[c])
                continue
            s = seen.get(c, {"exp": collections.Counter(), "tds": collections.Counter(), "n": 0})
            why = []
            nat = None
            tled = s["tds"].most_common(1)[0][0] if s["tds"] else ""
            if c in imports or FOREIGN.search(c):
                nat, why = "NONE", ["foreign supplier (import of services, RCM)"]
            elif tled:
                u = tled.upper()
                nat = ("RENT.BUILDING" if "194I" in u else "CONTRACT.COMPANY" if "194C" in u else
                       "PROFESSIONAL" if "194J" in u else "COMMISSION" if "194H" in u else None)
                if nat == "CONTRACT.COMPANY" and not COMPANY.search(c):
                    nat = "CONTRACT.INDIVIDUAL"
                why.append(f"TDS ledger used before: {tled}")
            if not nat and s["exp"]:
                top = s["exp"].most_common(1)[0][0]
                if "Purchase Accounts" in chain(top) or "Fixed Assets" in chain(top):
                    nat, why = "NONE", [f"goods / assets ({top})"]
                else:
                    nat = nature_of_text(top, c)
                    if nat:
                        why.append(f"expense ledger: {top}")
            if not nat:
                nat = nature_of_text(c, c)
                if nat:
                    why.append("from the supplier's name")
            row = {"ledger": c, "section": nat or "", "nature": NATURES.get(nat or "", ("",))[0], "pan": pan.get(c, ""),
                   "rate": rate_for(db, nat) if nat else None, "tds_ledger": tled or None, "source": "TALLY",
                   "confirmed": 0, "notes": "; ".join(why) or "could not tell - choose the nature"}
            if c in keep:
                db.x("UPDATE vendor_tds SET section=?, nature=?, pan=COALESCE(NULLIF(pan,''),?), rate=?, tds_ledger=?, "
                     "notes=? WHERE ledger=?", (row["section"], row["nature"], row["pan"], row["rate"],
                                               row["tds_ledger"], row["notes"], c))
            else:
                db.insert("vendor_tds", row)
            out.append(row)
    db.log("TDS", f"vendor list proposed from Tally: {len(out)} supplier(s)")
    return out


def confirm_vendor(db: DB, ledger: str, section: str, pan: str = "", rate: float | None = None, **ldc) -> None:
    if section and section not in NATURES:
        raise ValueError(f"nature must be one of {', '.join(NATURES)}")
    row = {"section": section, "nature": NATURES.get(section, ("",))[0], "pan": (pan or "").upper().strip(),
           "rate": rate if rate is not None else (rate_for(db, section) if section else None), "confirmed": 1,
           "source": "MV"}
    row.update({k: v for k, v in ldc.items() if k in ("ldc_no", "ldc_rate", "ldc_limit", "ldc_from", "ldc_to", "notes")})
    if db.one("SELECT ledger FROM vendor_tds WHERE ledger=?", (ledger,)):
        cols = ", ".join(f"{k}=?" for k in row)
        db.x(f"UPDATE vendor_tds SET {cols} WHERE ledger=?", [*row.values(), ledger])
    else:
        db.insert("vendor_tds", {"ledger": ledger, **row})
    db.log("TDS", f"vendor {ledger}: {section} confirmed")


# ------------------------------------------------------------------ 2. expenses: due vs deducted
def expense_check(db: DB, tables: dict, masters: dict, fy_start: dt.date, on: dt.date | None = None) -> list[dict]:
    """One row per voucher with a vendor that has a TDS nature. tables must cover the year from fy_start.
    Each row: date, voucher, vendor, nature, base, tds, expected, running, flag ('' = OK)."""
    on = on or dt.date.today()
    chain = _chain(masters)
    vendors = {r["ledger"]: r for r in db.q("SELECT * FROM vendor_tds WHERE COALESCE(section,'') NOT IN ('','NONE')")}
    vch = {v["VCH_KEY"]: v for v in tables.get("Vouchers", [])}
    lines = _by_voucher(tables)
    rows = []
    running = collections.defaultdict(float)
    crossed: set[str] = set()
    for k in sorted(lines, key=lambda k: (vch.get(k, {}).get("DATE", ""), k)):
        v = vch.get(k, {})
        d = _date(v)
        if not d or d < fy_start:
            continue
        ls = lines[k]
        names = {le.get("LEDGERNAME", "") for le in ls}
        for vend in names & set(vendors):
            vt = vendors[vend]
            nat = vt["section"]
            base = sum(float(le.get("DR") or 0) for le in ls
                       if any(g in chain(le.get("LEDGERNAME", "")) for g in ("Indirect Expenses", "Direct Expenses")))
            if base <= 0:
                continue                                   # a payment against a bill: TDS was due on the bill
            tds = sum(float(le.get("CR") or 0) - float(le.get("DR") or 0) for le in ls
                      if is_tds_ledger(le.get("LEDGERNAME", "")))
            running[vend] += base
            m_total = sum(r["base"] for r in rows if r["vendor"] == vend and r["date"].month == d.month) + base
            try:
                if nat.startswith("CONTRACT"):
                    due = base > R.num(db, "TDS.CONTRACT.SINGLE_LIMIT", d) or running[vend] > R.num(
                        db, "TDS.CONTRACT.YEAR_LIMIT", d)
                elif nat.startswith("RENT"):
                    due = m_total > R.num(db, "TDS.RENT.MONTH_LIMIT", d)
                else:
                    lim = {"PROFESSIONAL": "TDS.PROFESSIONAL.LIMIT", "TECHNICAL": "TDS.TECHNICAL.LIMIT",
                           "COMMISSION": "TDS.COMMISSION.LIMIT"}.get(nat)
                    due = running[vend] > R.num(db, lim, d) if lim else True
                rate = rate_for(db, nat, d)
                if not (vt.get("pan") or "").strip():
                    rate = max(rate, R.num(db, "TDS.NOPAN.RATE", d))
            except KeyError as e:
                raise KeyError(f"{e} - add it on the Rules screen before the TDS check") from e
            ldc_ok = bool(vt.get("ldc_no")) and (not vt.get("ldc_from") or vt["ldc_from"] <= d.isoformat()) and \
                (not vt.get("ldc_to") or d.isoformat() <= vt["ldc_to"]) and \
                (not vt.get("ldc_limit") or running[vend] <= float(vt["ldc_limit"]))
            if ldc_ok and vt.get("ldc_rate") is not None:
                rate = float(vt["ldc_rate"])
            expected = round(base * rate / 100) if due else 0
            flag = ""
            catch_up = 0.0
            if due and vend not in crossed:
                crossed.add(vend)
                earlier = running[vend] - base
                if earlier > 0 and not nat.startswith("RENT"):
                    catch_up = round(earlier * rate / 100)
            if due and tds < 0.5:
                flag = "TDS due but not deducted"
            elif due and abs(tds - expected - catch_up) > max(1, expected * 0.05) and tds < expected + catch_up:
                flag = f"deducted at a lower rate ({tds / base * 100:.2f}% instead of {rate:g}%)"
            if not due and tds > 0.5:
                flag = "TDS deducted below the limit (check)"
            if flag == "" and due and not (vt.get("pan") or "").strip():
                flag = "no PAN - higher rate applies"
            if vt.get("ldc_no") and not ldc_ok:
                flag = (flag + "; " if flag else "") + "lower-deduction certificate expired / limit used up"
            late = ""
            if flag.startswith("TDS due"):
                months = max(1, math.ceil(((on - d).days + 1) / 30))
                late = round((expected + catch_up) * R.num(db, "TDS.INTEREST.LATE_DEDUCTION", d) / 100 * months)
            rows.append({"date": d, "voucher": f"{v.get('VOUCHERTYPENAME', '')} {v.get('VOUCHERNUMBER', '')}",
                         "vendor": vend, "nature": NATURES[nat][0], "section": NATURES[nat][1], "pan": vt.get("pan") or "",
                         "base": round(base, 2), "tds": round(tds, 2), "rate": rate, "expected": expected + catch_up,
                         "running": round(running[vend], 2), "flag": flag, "interest": late})
    return rows


# ------------------------------------------------------------------ 3. deducted vs deposited
def months_or_part(a: dt.date, b: dt.date) -> int:
    """Months or part of a month from a to b (interest counting)."""
    if b <= a:
        return 0
    m = (b.year - a.year) * 12 + (b.month - a.month)
    if b.day > a.day:
        m += 1
    return max(m, 1)


def deposit_check(db: DB, tables: dict, on: dt.date | None = None) -> list[dict]:
    """Per month: deducted (credits to TDS ledgers), paid (debits, i.e. challans), due date, short, interest."""
    on = on or dt.date.today()
    vch = {v["VCH_KEY"]: v for v in tables.get("Vouchers", [])}
    ded = collections.defaultdict(float)
    pays = []
    for le in tables.get("LedgerEntries", []):
        if not is_tds_ledger(le.get("LEDGERNAME", "")):
            continue
        d = _date(vch.get(le["VCH_KEY"], {"DATE": le.get("DATE", "")}))
        if not d:
            continue
        cr, dr = float(le.get("CR") or 0), float(le.get("DR") or 0)
        if cr:
            ded[(d.year, d.month)] += cr
        if dr:
            pays.append([d, dr])
    pays.sort()
    out = []
    for (y, m) in sorted(ded):
        amt = round(ded[(y, m)], 2)
        me = dt.date(y + (m == 12), m % 12 + 1, 1) - dt.timedelta(days=1)
        dd = R.num(db, "TDS.DUE.DEPOSIT", me)
        due = dt.date(y, 4, 30) if m == 3 else dt.date(me.year + (me.month == 12), me.month % 12 + 1, int(dd))
        left, paid_on, paid, interest = amt, None, 0.0, 0.0
        irate = R.num(db, "TDS.INTEREST.LATE_DEPOSIT", me) / 100
        for p in pays:                                 # oldest challan pays the oldest month first
            if left <= 0.005:
                break
            if p[1] <= 0.005 or p[0] < dt.date(y, m, 1):
                continue
            use = min(left, p[1])
            p[1] -= use
            left -= use
            paid += use
            paid_on = p[0]
            if p[0] > due:                             # this part was paid late
                interest += use * irate * months_or_part(me, p[0])
        if left > 0.005 and on > due:                  # still not paid: interest up to today
            interest += left * irate * months_or_part(me, on)
        interest = round(interest)
        late = bool(paid_on and paid_on > due)
        status = ("OK" if left <= 0.005 and not late else
                  f"paid late on {paid_on:%d-%m-%Y}" if left <= 0.005 else
                  f"Rs {left:,.2f} NOT PAID" + (" - overdue" if on > due else ""))
        out.append({"month": f"{y}-{m:02d}", "deducted": amt, "paid": round(paid, 2), "due": due,
                    "paid_on": paid_on, "short": round(max(left, 0), 2), "interest": interest, "status": status})
    return out


# ------------------------------------------------------------------ 4. quarterly return working
def quarter_of(d: dt.date) -> str:
    q = {4: 1, 5: 1, 6: 1, 7: 2, 8: 2, 9: 2, 10: 3, 11: 3, 12: 3, 1: 4, 2: 4, 3: 4}[d.month]
    fy = d.year if d.month >= 4 else d.year - 1
    return f"{fy}-{str(fy + 1)[2:]} Q{q}"


def return_sheets(db: DB, exp_rows: list[dict]) -> dict:
    """{'non_salary': [[quarter, section, vendor, PAN, date, base, tds]], 'salary': [[quarter, code, name, PAN, month,
    gross, tds]], 'due': [[quarter, due date]]}"""
    ns = [[quarter_of(r["date"]), r["section"], r["vendor"], r["pan"], r["date"], r["base"], r["tds"]]
          for r in exp_rows if r["tds"] > 0.5]
    sal = []
    for r in db.q("SELECT r.month, e.code, e.name, e.pan, l.gross, l.tds FROM payroll_lines l JOIN payroll_runs r "
                  "ON r.id=l.run_id JOIN employees e ON e.id=l.employee_id ORDER BY r.month, e.code"):
        d = dt.date.fromisoformat(r["month"] + "-01")
        sal.append([quarter_of(d), r["code"], r["name"], r["pan"], r["month"], r["gross"], r["tds"]])
    due = []
    for q in sorted({x[0] for x in ns + sal}):
        fy, n = int(q[:4]), int(q[-1])
        try:
            dates = {int(a): b for a, b in R.get(db, "TDS.DUE.RETURN", dt.date(fy, 4, 1))}
            mm, dd = dates[n].split("-")
            due.append([q, dt.date(fy if n in (1, 2) else fy + 1, int(mm), int(dd))])
        except (KeyError, ValueError):
            due.append([q, None])
    return {"non_salary": ns, "salary": sal, "due": due}


# ------------------------------------------------------------------ 5. Form 16A from customers
def certificates(db: DB, on: dt.date | None = None) -> list[dict]:
    """Customer x quarter where TDS was expected on our invoices; received or missing."""
    on = on or dt.date.today()
    got = {(r["customer"], r["quarter"]): r for r in db.q("SELECT * FROM tds_certificates")}
    exp = collections.defaultdict(float)
    for i in db.q("SELECT customer, date, tds FROM invoices WHERE COALESCE(tds,0) > 0"):
        exp[(i["customer"], quarter_of(dt.date.fromisoformat(i["date"])))] += i["tds"]
    out = []
    for (c, q), amt in sorted(exp.items()):
        r = got.get((c, q))
        out.append({"customer": c, "quarter": q, "expected": round(amt, 2), "received_on": r["received_on"] if r else None,
                    "status": "RECEIVED" if r and r.get("received_on") else "MISSING"})
    return out


def mark_certificate(db: DB, customer: str, quarter: str, received_on: str, file: str = "", amount: float = 0) -> None:
    db.x("INSERT INTO tds_certificates(customer, quarter, received_on, file, amount) VALUES(?,?,?,?,?) "
         "ON CONFLICT(customer, quarter) DO UPDATE SET received_on=excluded.received_on, file=excluded.file, "
         "amount=excluded.amount", (customer, quarter, received_on, file, amount))
    db.log("TDS", f"Form 16A {customer} {quarter} received {received_on}")


def write_excel(path: str, st: dict, d1: dt.date, d2: dt.date, exp_rows, dep_rows, ret, certs, vendors) -> str:
    from .xl import Book
    bk = Book(f"{st.get('Company Name')} - TDS checking", f"{d1:%d-%m-%Y} to {d2:%d-%m-%Y}")
    bad = [r for r in exp_rows if r["flag"]]
    bk.sheet("Problems", ["Date", "Voucher", "Vendor", "Nature", "Section", "Amount", "TDS deducted", "TDS expected",
                          "Year so far", "Problem", "Interest (est.)"],
             [[r["date"], r["voucher"], r["vendor"], r["nature"], r["section"], r["base"], r["tds"], r["expected"],
               r["running"], r["flag"], r["interest"]] for r in bad], [11, 16, 32, 22, 9, 13, 12, 12, 13, 45, 12],
             (5, 6, 7, 8, 10), note="Limits, rates and interest from the Rules table. Interest is an estimate.",
             total_cols=(6, 7, 10))
    bk.sheet("Expenses checked", ["Date", "Voucher", "Vendor", "Nature", "Section", "PAN", "Amount", "TDS deducted",
                                  "Rate %", "TDS expected", "Year so far", "Result"],
             [[r["date"], r["voucher"], r["vendor"], r["nature"], r["section"], r["pan"], r["base"], r["tds"], r["rate"],
               r["expected"], r["running"], r["flag"] or "OK"] for r in exp_rows],
             [11, 16, 32, 22, 9, 12, 13, 12, 7, 12, 13, 40], (6, 7, 9, 10), total_cols=(6, 7, 9))
    bk.sheet("Deducted vs paid", ["Month", "Deducted", "Paid", "Due date", "Paid on", "Short", "Interest (est.)",
                                  "Status"],
             [[r["month"], r["deducted"], r["paid"], r["due"], r["paid_on"], r["short"], r["interest"], r["status"]]
              for r in dep_rows], [9, 14, 14, 12, 12, 12, 12, 40], (1, 2, 5, 6), total_cols=(1, 2, 5, 6))
    bk.sheet("Return - non-salary", ["Quarter", "Section", "Deductee", "PAN", "Date", "Amount", "TDS"],
             ret["non_salary"], [13, 9, 36, 12, 11, 14, 12], (5, 6), total_cols=(5, 6))
    bk.sheet("Return - salary", ["Quarter", "Code", "Employee", "PAN", "Month", "Gross", "TDS"], ret["salary"],
             [13, 8, 30, 12, 9, 14, 12], (5, 6), total_cols=(5, 6))
    bk.sheet("Return due dates", ["Quarter", "Due date"], ret["due"], [14, 12])
    bk.sheet("Form 16A from customers", ["Customer", "Quarter", "TDS expected", "Received on", "Status"],
             [[c["customer"], c["quarter"], c["expected"], c["received_on"], c["status"]] for c in certs],
             [40, 13, 14, 12, 10], (2,), total_cols=(2,))
    bk.sheet("Vendor list", ["Supplier", "Nature", "Section", "PAN", "Rate %", "Confirmed", "Why"],
             [[v["ledger"], v.get("nature"), NATURES.get(v.get("section") or "", ("", ""))[1], v.get("pan"), v.get("rate"),
               "yes" if v.get("confirmed") else "PROPOSED", v.get("notes")] for v in vendors],
             [36, 26, 9, 12, 7, 10, 50])
    return bk.save(path)
