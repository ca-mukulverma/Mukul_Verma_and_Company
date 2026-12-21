"""Learn the client's own way of entering from their Tally (Settings → Learn from Tally).

The work is on the current year only, but last year's books say how things were entered: which ledger the Day Sheet
sales go to, the UPI ledger, the voucher types, the salary and loan-interest ledgers, the TDS ledger of each section,
the expense ledgers used most. This reads the vouchers (same shape as Tally.vouchers: date, type, number, party,
narration, lines [(ledger, amount)] with Dr minus) and gives the ledger map and the voucher types. Nothing here posts.

Seen on Advitiya's books (FY 2025-26):
  cash sales     Receipt   Cash Dr / RECEIPT-MRI/CT/USG/OTHERS-CASH Cr, one a day
  UPI sales      Receipt   UPI/PHONE PAY Dr / the same sales ledger Cr
  credit sales   Sales     Madhuban Hospital Dr / RECEIPT-MRI/CT/USG/OTHERS-CREDIT Cr, one a bill
  UPI charges    Journal   PHONE PAY CHARGES/COMMISSION Dr / UPI/PHONE PAY Cr
  salary         Journal   Salary to Staff Dr / each person's ledger Cr ('being salary booked for … month')
  loan interest  Journal   Interest-Bajaj Dr / Bajaj Finance-476413828 Cr ('being interest booked …')
  TDS            Journal   party Dr / TDS Payable-94 J Cr; on Bajaj interest: Bajaj Finance-TDS Receivable Dr
"""
from __future__ import annotations

import collections
import re

from .bankmemory import squash


def section_in(name: str) -> str:
    """'TDS Payable-94 J' / 'TDS-Payable-94 I' / 'Tds-Payable-94C' / 'TDS 194J' -> '194J'."""
    u = name.upper()
    if "TDS" not in u:
        return ""
    m = re.search(r"(?<!\d)1?9\s*([2-6])\s*-?\s*([A-Z]{1,2})?\b", u.split("TDS", 1)[1] or u)
    if not m:
        return ""
    return f"19{m.group(1)}{m.group(2) or ''}"


def _dr(v) -> list[str]:
    return [l for l, a in v["lines"] if a < 0]


def _cr(v) -> list[str]:
    return [l for l, a in v["lines"] if a > 0]


def learn(vouchers: list[dict], since: str = "") -> dict:
    """{map: {head: ledger}, vch_types: {sales_cash|sales_upi|sales_credit: type}, uses: {ledger: count},
        tds_parties: {section: [ledgers]}, staff: [ledgers], notes: [what was learnt, in words]}"""
    recent = collections.Counter()
    uses = collections.Counter()
    for v in vouchers:
        for l, _ in v["lines"]:
            uses[l] += 1
            if not since or v["date"] >= since:
                recent[l] += 1

    def best(counter: collections.Counter) -> str:
        return counter.most_common(1)[0][0] if counter else ""

    two = [v for v in vouchers if len(v["lines"]) == 2]
    m: dict[str, str] = {}
    types: dict[str, str] = {}
    notes: list[str] = []
    # Cash: the ledger called Cash, else the most used Dr of Receipts whose name says CASH
    cash = next((l for l in uses if l.strip().upper() in ("CASH", "CASH A/C", "CASH IN HAND")), "")
    if cash:
        m["CASH"] = cash
    # Sales: the Cr ledger of two-line Receipts with Cash Dr
    sales = best(collections.Counter(_cr(v)[0] for v in two if v["type"] != "Contra" and _dr(v) == [cash] and _cr(v)))
    if cash and sales:
        m["SALES"] = sales
        types["sales_cash"] = best(collections.Counter(v["type"] for v in two if _dr(v) == [cash] and _cr(v) == [sales]))
        notes.append(f"Cash sales: {types['sales_cash']} – {cash} Dr / {sales} Cr")
        upi = best(collections.Counter(_dr(v)[0] for v in two if _cr(v) == [sales] and _dr(v) and _dr(v)[0] != cash))
        if upi:
            m["UPI"] = upi
            types["sales_upi"] = best(collections.Counter(v["type"] for v in two if _dr(v) == [upi] and _cr(v) == [sales]))
            notes.append(f"UPI sales: {types['sales_upi']} – {upi} Dr / {sales} Cr")
            ch = best(collections.Counter(_dr(v)[0] for v in two if _cr(v) == [upi] and _dr(v) and
                                          re.search(r"CHARGE|COMMISSION|MDR", _dr(v)[0].upper())))
            if ch:
                m["UPI_CHARGES"] = ch
                notes.append(f"UPI charges: {ch} Dr / {upi} Cr")
    # Credit sales: Sales vouchers / a Cr ledger with CREDIT in its name
    cred = [v for v in two if v["type"].upper().startswith("SALES") or any("CREDIT" in l.upper() and "RECEIPT" in l.upper()
                                                                       for l in _cr(v))]
    if cred:
        led = best(collections.Counter(_cr(v)[0] for v in cred if _cr(v)))
        if led:
            m["CREDIT_SALES"] = led
            types["sales_credit"] = best(collections.Counter(v["type"] for v in cred))
            parties = collections.Counter(_dr(v)[0] for v in cred if _dr(v))
            notes.append(f"Credit sales: {types['sales_credit']} – {', '.join(p for p, _ in parties.most_common(3))} Dr "
                         f"/ {led} Cr, one voucher a bill")
    # Salary: the Dr ledger of month-end salary journals; the Cr ledgers are the staff
    sal = [v for v in vouchers if v["type"] == "Journal" and "SALAR" in (v.get("narration") or "").upper()
           and len(_cr(v)) >= 2]
    staff = sorted({l for v in sal for l in _cr(v)})
    if sal:
        m["SALARY"] = best(collections.Counter(_dr(v)[0] for v in sal if len(_dr(v)) == 1))
        notes.append(f"Salary: Journal – {m['SALARY']} Dr / each person's own ledger Cr ({len(staff)} staff ledgers)")
    # Loan interest: Journals 'interest' crediting a loan ledger
    for v in two:
        if v["type"] == "Journal" and "INTEREST" in (v.get("narration") or "").upper() + " ".join(_dr(v)).upper():
            if _dr(v) and _cr(v) and "INTEREST" in _dr(v)[0].upper():
                m[f"INTEREST:{_cr(v)[0]}"] = _dr(v)[0]
    for k in [k for k in m if k.startswith("INTEREST:")]:
        notes.append(f"Loan interest: Journal – {m[k]} Dr / {k.split(':', 1)[1]} Cr")
    # TDS: section ledgers by name; who is debited for each section
    tds_leds = collections.defaultdict(collections.Counter)
    for l, n in uses.items():
        sec = section_in(l)
        if sec and "RECEIVABLE" not in l.upper():
            tds_leds[sec][l] += recent[l] * 3 + n
    for sec, c in tds_leds.items():
        m[f"TDS:{sec}"] = best(c)
    tds_parties = collections.defaultdict(set)
    for v in vouchers:
        if v["type"] != "Journal":
            continue
        secs = {section_in(l) for l in _cr(v)} - {""}
        for sec in secs:
            tds_parties[sec].update(_dr(v))
    if tds_leds:
        notes.append("TDS ledgers: " + ", ".join(f"{s} → {m[f'TDS:{s}']}" for s in sorted(tds_leds)))
    return {"map": {k: v for k, v in m.items() if v}, "vch_types": types,
            "uses": dict(uses), "recent": dict(recent), "tds_parties": {k: sorted(v) for k, v in tds_parties.items()},
            "staff": staff, "notes": notes}


def match_name(name: str, ledgers: list[str], fuzzy: bool = False) -> str:
    """A person / party written in a sheet ('MR SAURABH NINAVE', 'BAJAJ FINANCE') against ledger names
    ('Saurabh Ninave', 'Prabhat Verma-Salary', 'Bajaj Finance-TDS Receivable'): titles and '-Salary' tails left out."""
    def core(t: str) -> str:
        t = re.sub(r"^\s*(MR|MRS|MISS|MS|DR|SMT|SHRI|M/S)\.?\s+", "", t.upper())
        t = re.sub(r"[-(].*$", "", t)                       # 'Prabhat Verma-Salary', 'X (Shares …)'
        t = re.sub(r"\b(SALARY|CONSULTANCY|PVT|LTD|LIMITED)\b", "", t)
        return squash(t)
    want = core(name)
    if not want:
        return ""
    exact = [l for l in ledgers if core(l) == want]
    if len(exact) == 1:
        return exact[0]
    starts = [l for l in ledgers if core(l) and (core(l).startswith(want) or want.startswith(core(l)))
              and min(len(core(l)), len(want)) >= 6]
    if len(starts) == 1:
        return starts[0]
    if fuzzy:                                 # a short list (the staff, or the parties of a TDS section): spelling slips
        import difflib
        scored = sorted(((difflib.SequenceMatcher(None, want, core(l)).ratio(), l) for l in ledgers if core(l)),
                        reverse=True)
        if scored and scored[0][0] >= 0.8 and (len(scored) == 1 or scored[0][0] - scored[1][0] >= 0.08):
            return scored[0][1]
    return ""
