"""TDS: receivable (what customers deduct from us) reconciled with Form 26AS, and payable (what we deduct)
with monthly due dates - all worked out from Tally + the app's invoices."""
from __future__ import annotations

import collections
import datetime as dt
import re

from .bank import find_party, money, pdate
from .billing import s
from .xl import Book

TAN = re.compile(r"^[A-Z]{4}\d{5}[A-Z]$")
SECTION = re.compile(r"^(19[0-9][A-Z]{0,3}|206[A-Z]{0,3})$")


def parse_26as(path: str) -> list[dict]:
    """TRACES 26AS text download ('^' separated) or an Excel/CSV with Name, TAN, Amount, TDS columns."""
    rows = []
    if path.lower().endswith((".txt", ".text")):
        cur = None
        for line in open(path, encoding="utf-8", errors="replace"):
            f = [c.strip() for c in line.rstrip("\n").split("^")]
            tan_i = next((i for i, c in enumerate(f) if TAN.match(c)), None)
            if tan_i is not None:
                cur = {"deductor": f[tan_i - 1] if tan_i else "", "tan": f[tan_i]}
                continue
            sec_i = next((i for i, c in enumerate(f) if SECTION.match(c)), None)
            if cur and sec_i is not None:
                nums = [money(c) for c in f[sec_i + 1:] if re.fullmatch(r"-?[\d,]+\.\d{2}", c)]
                dates = [pdate(c) for c in f[sec_i + 1:] if pdate(c)]
                if len(nums) >= 2:
                    rows.append({**cur, "section": f[sec_i], "date": dates[0] if dates else None,
                                 "paid": nums[-3] if len(nums) >= 3 else nums[0], "tds": nums[-2] if len(nums) >= 3
                                 else nums[1], "status": next((c for c in f[sec_i + 1:] if c in ("F", "U", "P", "O")),
                                                              "")})
        return rows
    from openpyxl import load_workbook
    ws = load_workbook(path, data_only=True, read_only=True).worksheets[0]
    data = [list(r) for r in ws.iter_rows(values_only=True)]
    hi = next(i for i, r in enumerate(data) if any("tan" in str(c or "").lower() for c in r))
    h = [str(c or "").lower() for c in data[hi]]

    def ci(*keys):
        return next((i for i, c in enumerate(h) if any(k in c for k in keys)), None)
    iname, itan, ipaid, itds, isec, idate = (ci("name", "deductor"), ci("tan"), ci("amount paid", "paid", "credited"),
                                            ci("tax deducted", "tds"), ci("section"), ci("date"))
    for r in data[hi + 1:]:
        if itan is None or not r[itan]:
            continue
        rows.append({"deductor": s(r[iname]) if iname is not None else "", "tan": s(r[itan]),
                     "section": s(r[isec]) if isec is not None else "", "date": pdate(r[idate]) if idate is not None
                     else None, "paid": money(r[ipaid]) if ipaid is not None else 0,
                     "tds": money(r[itds]) if itds is not None else 0, "status": ""})
    return rows


def due_date(month_end: dt.date) -> dt.date:
    if month_end.month == 3:
        return dt.date(month_end.year, 4, 30)
    nxt = month_end + dt.timedelta(days=1)
    return dt.date(nxt.year, nxt.month, 7)


def build(tables: dict, invoices: list[dict], customers: list[dict], rows26: list[dict], st: dict,
          d1: dt.date, d2: dt.date) -> dict:
    vch = {v["VCH_KEY"]: v for v in tables.get("Vouchers", [])}
    by_v = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        by_v[le["VCH_KEY"]].append(le)

    def is_recv(n):
        u = n.upper()
        return "TDS" in u and ("RECIV" in u or "RECEV" in u or "RECEIV" in u)

    def is_pay(n):
        u = n.upper()
        return ("TDS" in u or "TCS" in u) and not is_recv(n) and "EXP" not in u and "@" not in u

    booked = collections.defaultdict(float)       # party -> TDS receivable booked in Tally
    booked_rows, payable = [], []
    for k, ls in by_v.items():
        v = vch.get(k, {})
        d = v.get("DATE", "")
        if not d or not (d1.strftime("%Y%m%d") <= d <= d2.strftime("%Y%m%d")):
            continue
        date = dt.datetime.strptime(d, "%Y%m%d").date()
        recv = [le for le in ls if is_recv(le.get("LEDGERNAME", ""))]
        if recv:
            amt = round(sum(float(le.get("DR") or 0) - float(le.get("CR") or 0) for le in recv), 2)
            others = [le["LEDGERNAME"] for le in ls if not is_recv(le.get("LEDGERNAME", ""))]
            party = others[0] if others else ""
            booked[party] += amt
            booked_rows.append([date, v.get("VOUCHERTYPENAME"), v.get("VOUCHERNUMBER"), party, amt,
                                recv[0]["LEDGERNAME"], (v.get("NARRATION") or "")[:80]])
        for le in ls:
            if is_pay(le.get("LEDGERNAME", "")):
                others = [o["LEDGERNAME"] for o in ls if o is not le and not is_pay(o.get("LEDGERNAME", ""))]
                payable.append([date, v.get("VOUCHERTYPENAME"), v.get("VOUCHERNUMBER"), le["LEDGERNAME"],
                                ", ".join(others[:2]), float(le.get("CR") or 0), float(le.get("DR") or 0)])
    expected = collections.defaultdict(float)
    inv_rows = []
    for i in invoices:
        idt = dt.date.fromisoformat(i["date"])
        if d1 <= idt <= d2:
            expected[i["customer"]] += i.get("tds") or 0
            inv_rows.append([idt, i["number"], i["customer"], i["taxable"], i.get("tds_pct") or 0, i.get("tds") or 0])
    names = [c["ledger"] for c in customers]
    as26 = collections.defaultdict(float)
    r26 = []
    for r in rows26:
        party = find_party(r["deductor"], names) or ""
        as26[party or r["deductor"]] += r["tds"]
        r26.append([r["deductor"], r["tan"], party, r["section"], r["date"], r["paid"], r["tds"], r["status"]])
    recon = []
    for p in sorted(set(expected) | set(booked) | set(as26)):
        e, b, a = round(expected.get(p, 0), 2), round(booked.get(p, 0), 2), round(as26.get(p, 0), 2)
        diff = round(a - b, 2)
        action = ("OK" if abs(diff) < 1 else
                  "Book TDS receivable for the extra 26AS credit" if diff > 0 else
                  "Not yet in 26AS - follow up with customer for TDS deposit / correct TAN-PAN")
        recon.append([p, e, b, a, diff, action])
    # payable month-wise
    pm = collections.defaultdict(lambda: [0.0, 0.0])
    for r in payable:
        key = (r[0].strftime("%Y-%m"), r[3])
        pm[key][0] += r[5]
        pm[key][1] += r[6]
    pay_month = []
    for (m, led), (ded, paid) in sorted(pm.items()):
        y, mo = int(m[:4]), int(m[5:])
        me = (dt.date(y + (mo == 12), mo % 12 + 1, 1) - dt.timedelta(days=1))
        pay_month.append([m, led, round(ded, 2), round(paid, 2), due_date(me)])
    return {"invoices": inv_rows, "booked": booked_rows, "as26": r26, "recon": recon, "payable": payable,
            "pay_month": pay_month}


def write_excel(w: dict, path: str, st: dict, d1: dt.date, d2: dt.date) -> str:
    bk = Book(f"{st.get('Company Name')} - TDS working", f"{d1:%d-%m-%Y} to {d2:%d-%m-%Y}")
    bk.sheet("Receivable recon", ["Customer", "Expected on our invoices", "Booked in Tally", "As per 26AS",
                                  "26AS - Tally", "Action"], w["recon"], [45, 16, 16, 16, 14, 70], (1, 2, 3, 4),
             total_cols=(1, 2, 3, 4))
    bk.sheet("Our invoices", ["Date", "Invoice", "Customer", "Taxable", "TDS %", "Expected TDS"], w["invoices"],
             [11, 17, 45, 14, 7, 13], (3, 5), total_cols=(3, 5))
    bk.sheet("Booked in Tally", ["Date", "Type", "No", "Party", "TDS receivable", "Ledger", "Narration"], w["booked"],
             [11, 10, 12, 45, 14, 22, 60], (4,), total_cols=(4,))
    bk.sheet("26AS", ["Deductor", "TAN", "Matched customer", "Section", "Date", "Amount paid", "TDS", "Status"],
             w["as26"], [40, 12, 40, 8, 11, 14, 12, 7], (5, 6), total_cols=(5, 6))
    bk.sheet("Payable month-wise", ["Month", "TDS ledger", "Deducted", "Paid", "Due date"], w["pay_month"],
             [9, 22, 14, 14, 12], (2, 3), note="Due 7th of next month (30 April for March). Pay by challan ITNS 281.",
             total_cols=(2, 3))
    bk.sheet("Payable lines", ["Date", "Type", "No", "TDS ledger", "Party", "Deducted (Cr)", "Paid (Dr)"],
             w["payable"], [11, 10, 12, 22, 45, 14, 14], (5, 6), total_cols=(5, 6))
    return bk.save(path)
