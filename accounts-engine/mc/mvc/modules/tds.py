"""TDS entries from the client's TDS sheet, and the quarterly TDS return data (Advitiya SOP sections 9 and 10).

The TDS sheet (from Dr. Rajeev Misra) says, line by line, whose TDS was cut, on what amount, how much and under which
section. The books follow the sheet exactly – the desk never changes a section or a rate; it only points out what
looks odd (rate not the usual one, PAN missing / wrong).

  Entry   Journal: Party Dr / TDS payable (section-wise ledger, e.g. TDS Payable 194J) Cr
  Paid    the challan from the bank is booked in Bank (TDS payable Dr / Bank Cr); for this client the challans are
          paid by the client itself – their details are written here (④ Challans) for the return.

④ Quarterly return (office files it; OTP from Dr. Rachna Belapurkar): an Excel with the deductees (name, PAN,
section, date, amount, TDS), the section totals, the challans, and the books check (TDS payable credited in Tally in
the quarter vs the sheet). Due by the end of the month after the quarter (Q4: 31 May).
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from ..core import masters as MS
from ..core.bankread import s
from ..core.entries import EntryModule
from ..core.modules import StepText
from ..core.sheets import SheetError, excel_date, fy_quarter, is_total, match_columns, num, quarter_range, records, tables
from ..core.vouchers import r2

WANT = {
    "date": ["dateofpayment", "date of payment", "paymentdate", "creditdate", "dateofcredit", "billdate", "date"],
    "party": ["nameofdeductee", "deducteename", "deductee", "partyname", "party name", "party", "name"],
    "pan": ["pan", "panno", "pan no", "pannumber", "panofdeductee"],
    "section": ["section", "sec", "tdssection", "under section", "nature"],
    "amount": ["amountpaid", "amount paid", "amountcredited", "grossamount", "billamount", "taxableamount", "amount",
               "paid"],
    "tds": ["tdsamount", "tds amount", "taxdeducted", "tdsdeducted", "tds"],
    "rate": ["rate", "tdsrate", "rate%", "%"],
}
PAN = re.compile(r"^[A-Z]{5}\d{4}[A-Z]$")
USUAL = {"194A": (10,), "194C": (1, 2), "194J": (2, 10), "194I": (2, 10), "194H": (2, 5), "194Q": (0.1,),
         "192": (), "194": (10,), "194D": (2, 5), "194O": (0.1, 1), "194M": (2, 5)}
DUE = {1: "31-Jul", 2: "31-Oct", 3: "31-Jan", 4: "31-May"}


SEC_HEAD = re.compile(r"^\s*1?9\s*([2-6])\s*([A-Z]{0,2})\b")


def section_of(v) -> str:
    """'194J', '194 J', '194-J(b)', and the client's own '94A-10% COMPANY' / '94C - 2% COMPANY' -> 194A / 194C."""
    t = s(v).upper().replace(" ", "").replace("-", "")
    m = re.search(r"(19[2-6][A-Z]{0,2})", t)
    if m:
        return m.group(1)
    m = SEC_HEAD.match(s(v).upper().replace("-", " "))
    return f"19{m.group(1)}{m.group(2)}" if m else t


def section_heading_rows(path: str) -> list[dict]:
    """The client's TDS sheet (seen Sep-2026): no Section column; a heading row per section ('94A-10% COMPANY |
    PAN | DATE | AMOUNT | TDS | CODE | PAID', or only '194I-10%') with the parties below it in the same column."""
    out = []
    want = {k: v for k, v in WANT.items() if k not in ("party", "section")}
    for name, rows in tables(path):
        sec, pcol, cols = "", None, {}
        for j, row in enumerate(rows, start=1):
            cells = [x for x in row]
            head = next(((i, x) for i, x in enumerate(cells) if isinstance(x, str) and SEC_HEAD.match(
                x.upper().replace("-", " ")) and "%" in x), None)
            if head:
                sec, pcol = section_of(head[1]), head[0]
                c = match_columns(cells, want)
                if "tds" in c:
                    cols = c
                continue
            if pcol is None or not cols:
                continue
            party = s(cells[pcol]) if pcol < len(cells) else ""
            rec = {f: (cells[k] if k < len(cells) else None) for f, k in cols.items()}
            if not party or not num(rec.get("tds")):
                continue                                   # totals and blank lines
            rec.update(party=party, section=sec, _sheet=name, _row=j, _date_hint=None, _title="", _table=0,
                       _text=" ".join(str(x) for x in cells if x not in (None, "")))
            out.append(rec)
    return out


class TdsModule(EntryModule):
    key = "tds"
    texts = StepText(
        bring_in="Bring in the TDS sheet (Excel) as Dr. Rajeev Misra gives it: a heading per section (94A, 194I, 94J, "
                 "94C …) with the parties under it, or a Section column. Entries follow the sheet exactly.",
        check="Amber: a rate that is not the usual one for the section, or a PAN missing / not in the right form – "
              "check with the sheet; ask Rajeev Sir if the sheet itself is wrong. Never change a section or rate.",
        post="Each line: Journal Party Dr / TDS payable (its section) Cr.",
        report="Quarterly return data (deductees, sections, challans, books check) as Excel; challans paid by the "
               "client are written here.")

    def bring_in(self, path: str, progress=None, **kw) -> dict:
        try:
            recs = records(path, WANT, need=("party", "tds"), any_of=("section",))
        except SheetError as e:
            recs = section_heading_rows(path)
            if not recs:
                raise ValueError(f"TDS sheet: {e}") from e
        MS.refresh(self.s)
        rows, no_date = [], 0
        seen = collections.Counter()
        for r in recs:
            if is_total(r):
                continue
            tds, amt = num(r.get("tds")), num(r.get("amount"))
            party = s(r.get("party"))
            if not tds or not party:
                continue
            d = excel_date(r.get("date")) or r["_date_hint"]
            if not d:
                no_date += 1
                continue
            rows.append(self.make(r, d, party, amt, tds, seen))
        if not rows:
            raise ValueError("No TDS line with a party, a date and a TDS amount was found.")
        d1 = min(dt.date.fromisoformat(x["date"]) for x in rows)
        d2 = max(dt.date.fromisoformat(x["date"]) for x in rows)
        tags, vs = self.posted_tags(d1 - dt.timedelta(days=3), d2 + dt.timedelta(days=3), progress)
        tds_leds = {l["name"] for l in MS.get(self.s)["ledgers"] if "TDS" in l["name"].upper()}
        hand = [(v, l, r2(a)) for v in vs for l, a in v["lines"] if l in tds_leds and a > 0
                and "[MVC " not in v["narration"]]
        res = collections.Counter()
        for x in rows:
            for v, l, a in hand:
                if abs(a - x["tds"]) < 0.5 and abs((dt.date.fromisoformat(v["date"]) - dt.date.fromisoformat(
                        x["date"])).days) <= 3 and (x["party"].upper()[:5] in (v["party"] or "").upper() or
                                                    x["party"].upper()[:5] in " ".join(ll for ll, _ in v["lines"]).upper()):
                    x["dup"] = f"{v['type']} {v['number']} dt {v['date']}"
                    break
            res[self.add(x, tags)] += 1
        msg = (f"{len(rows)} TDS line(s) {d1:%d-%b-%Y} to {d2:%d-%b-%Y}: {res['added']} new, {res['replaced']} again"
               + (f", {res['posted']} posted before" if res["posted"] else "")
               + (f". {no_date} line(s) without a date left out." if no_date else ".") + self.old_note(res))
        self.s.db.log(self.s.code, self.key, "TDS sheet brought in", msg)
        return {"message": msg}

    def make(self, r: dict, d: dt.date, party: str, amt: float, tds: float, seen) -> dict:
        sec = section_of(r.get("section"))
        pan = s(r.get("pan")).upper().replace(" ", "")
        problems = []
        if not sec.startswith("19"):
            problems.append({"level": "red", "text": f"Section '{s(r.get('section'))}' not understood – write it as "
                             "194A / 194C / 194J … in the sheet"})
        if not PAN.match(pan):
            problems.append({"level": "amber", "text": f"PAN '{pan or 'blank'}' is not in the right form – needed "
                             "for the return (without it TDS is 20%)"})
        rate = r2(tds / amt * 100) if amt else None
        usual = USUAL.get(sec)
        if rate is not None and usual and not any(abs(rate - u) < 0.15 for u in usual):
            problems.append({"level": "amber", "text": f"TDS is {rate}% of {amt:,.2f}; usual for {sec} is "
                             + " or ".join(f"{u}%" for u in usual) + " – keep as the sheet says, ask if unsure"})
        if not amt:
            problems.append({"level": "amber", "text": "No amount paid in the sheet – needed for the return"})
        narr = f"TDS u/s {sec} on {amt:,.2f} paid to {party} dt {d:%d-%m-%Y}" + (f" (PAN {pan})" if pan else "")
        v = self.voucher("Journal", d.isoformat(), narr, [{"head": f"PARTY:{party}", "side": "Dr", "amount": tds},
                                                          {"head": f"TDS:{sec}", "side": "Cr", "amount": tds}])
        base = f"{d.isoformat()}|{party.upper()}|{sec}|{tds:.2f}"
        seen[base] += 1
        return {"key": base + (f"|{seen[base]}" if seen[base] > 1 else ""), "kind": "tds", "date": d.isoformat(),
                "title": f"{party} · {sec} · {d:%d-%b-%Y}", "amount": tds, "party": party, "pan": pan, "section": sec,
                "paid": amt, "rate": rate, "vouchers": [v], "problems": problems,
                "notes": [f"{sec} {rate}%" if rate is not None else sec]}

    # ④ challans and the return ---------------------------------------------------------------------------------
    def challans(self) -> list[dict]:
        return self.s.db.get(f"tds_challans:{self.s.code}") or []

    def add_challan(self, date: str, section: str, amount: float, bsr: str = "", number: str = "",
                    note: str = "") -> int:
        d = excel_date(date)
        if not d or float(amount or 0) <= 0:
            raise ValueError("Challan date and amount are needed")
        ch = self.challans()
        ch.append({"date": d.isoformat(), "section": section_of(section), "amount": r2(amount), "bsr": s(bsr),
                   "number": s(number), "note": s(note), "by": self.s.db.user})
        self.s.db.set(f"tds_challans:{self.s.code}", ch)
        self.s.db.log(self.s.code, self.key, "Challan written", f"{d:%d-%b-%Y} {section_of(section)} {r2(amount):,.2f}")
        return len(ch)

    def remove_challan(self, i: int) -> None:
        ch = self.challans()
        if 0 <= i < len(ch):
            gone = ch.pop(i)
            self.s.db.set(f"tds_challans:{self.s.code}", ch)
            self.s.db.log(self.s.code, self.key, "Challan removed", f"{gone['date']} {gone['amount']:,.2f}")

    def reports(self) -> list[dict]:
        last_q = fy_quarter(dt.date.today().replace(day=1) - dt.timedelta(days=1))
        return [{"key": "return", "title": "Quarterly TDS return data (Excel)",
                 "tip": "Deductees, section totals, challans and the books check for the quarter",
                 "ask": [{"name": "quarter", "title": "Quarter (e.g. 2026-27 Q3)", "kind": "text", "default": last_q}]}]

    def report(self, what: str = "", progress=None, quarter: str = "", **kw) -> dict:
        if what != "return":
            return super().report(what)
        d1, d2 = quarter_range(quarter)
        rows = sorted((d["payload"] for d in self.s.db.drafts(self.s.code, self.key)
                       if d1.isoformat() <= d["payload"]["date"] <= d2.isoformat()), key=lambda r: r["date"])
        not_posted = [r for r in rows if not all(v.get("posted") for v in r["vouchers"]) and not r.get("dup")]
        chs = [c for c in self.challans() if d1.isoformat() <= c["date"] <= (d2 + dt.timedelta(days=60)).isoformat()]
        by_sec = collections.defaultdict(lambda: [0.0, 0.0, 0])
        for r in rows:
            b = by_sec[r["section"]]
            b[0] += r["paid"]
            b[1] += r["amount"]
            b[2] += 1
        paid_sec = collections.defaultdict(float)
        for c in chs:
            paid_sec[c["section"]] += c["amount"]
        # books: TDS payable credited in Tally in the quarter, by ledger
        MS.refresh(self.s)
        vs = self.s.tally().vouchers(d1, d2, progress)
        tds_leds = sorted({l["name"] for l in MS.get(self.s)["ledgers"] if "TDS" in l["name"].upper()
                           and l.get("primary") in ("Duties & Taxes", "Current Liabilities")})
        books = {l: r2(sum(a for v in vs for ll, a in v["lines"] if ll == l and a > 0)) for l in tds_leds}
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill
        wb = Workbook()
        ws = wb.active
        ws.title = "Deductees"
        ws.append([f"{self.s.company.tally_name} – TDS return data {quarter} ({d1:%d-%b-%Y} to {d2:%d-%b-%Y})"])
        ws["A1"].font = Font(bold=True, size=12)
        ws.append([f"Due by {DUE[int(quarter[-1])]}. Filed from the office; OTP from Dr. Rachna Belapurkar."])
        ws.append([])
        ws.append(["Date of payment", "Deductee", "PAN", "Section", "Amount paid", "Rate %", "TDS", "In books"])
        for c in ws[4]:
            c.font = Font(bold=True)
        red = PatternFill("solid", fgColor="FBE0DE")
        for r in rows:
            ws.append([dt.date.fromisoformat(r["date"]), r["party"], r["pan"], r["section"], r["paid"], r["rate"],
                       r["amount"], "yes" if r not in not_posted else "NOT YET"])
            ws.cell(ws.max_row, 1).number_format = "DD-MMM-YYYY"
            if not PAN.match(r["pan"] or ""):
                ws.cell(ws.max_row, 3).fill = red
        for col, w in zip("ABCDEFGH", (14, 34, 13, 9, 14, 8, 12, 10)):
            ws.column_dimensions[col].width = w
        ws2 = wb.create_sheet("Sections")
        ws2.append(["Section", "Lines", "Amount paid", "TDS (sheet)", "Challans", "Difference"])
        for c in ws2[1]:
            c.font = Font(bold=True)
        lines = []
        for sec, (paid, tds, n) in sorted(by_sec.items()):
            diff = r2(tds - paid_sec.get(sec, 0.0))
            ws2.append([sec, n, r2(paid), r2(tds), r2(paid_sec.get(sec, 0.0)), diff])
            lines.append(f"{sec}: TDS {tds:,.2f}, challans {paid_sec.get(sec, 0.0):,.2f}"
                         + ("" if abs(diff) < 1 else f" – DIFFERENCE {diff:,.2f}"))
        ws3 = wb.create_sheet("Challans")
        ws3.append(["Date", "Section", "Amount", "BSR code", "Challan no", "Note"])
        for c in chs:
            ws3.append([dt.date.fromisoformat(c["date"]), c["section"], c["amount"], c["bsr"], c["number"], c["note"]])
        ws4 = wb.create_sheet("Books check")
        ws4.append(["TDS ledger in Tally", "Credited in the quarter (books)"])
        for l, a in books.items():
            ws4.append([l, a])
        ws4.append(["Total (books)", r2(sum(books.values()))])
        ws4.append(["Total (TDS sheet)", r2(sum(b[1] for b in by_sec.values()))])
        path = self.s.db.out_path(self.s.code, "TDS_return", quarter.replace(" ", "_"), "xlsx")
        wb.save(path)
        sheet_tot, book_tot = r2(sum(b[1] for b in by_sec.values())), r2(sum(books.values()))
        msg = "\n".join([f"{quarter}: {len(rows)} deductee line(s), TDS {sheet_tot:,.2f} (sheet), {book_tot:,.2f} "
                         "credited to TDS ledgers in Tally."] + lines +
                        ([f"{len(not_posted)} line(s) not yet in the books – post them first (SOP: books and sheet "
                          "must agree before filing)."] if not_posted else []) +
                        (["Books and sheet differ – ask Dr. Rajeev Misra before filing."] if abs(sheet_tot - book_tot)
                         >= 1 else []) +
                        ([] if chs else ["No challan written yet: get the challans the client paid (④ Challans)."]))
        self.s.db.log(self.s.code, self.key, "TDS return data made", msg)
        return {"message": msg, "files": [path]}

    def table(self) -> list[dict]:
        out = super().table()
        for r in out:
            r.setdefault("tds", r.get("amount"))
        return out

