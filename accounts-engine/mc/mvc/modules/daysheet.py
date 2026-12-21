"""Sales from the client's Day Sheet (Advitiya SOP section 4).

The Day Sheet lists every bill of the day. The remark says how it was paid:
  remark blank                 -> CASH          (SOP: blank = cash; never skip it)
  "Paytm" / UPI / GPay …       -> UPI
  cash AND UPI both written    -> split: the cash part to cash, the UPI part to UPI (amounts as written)
  a credit party (Madhuban …)  -> credit sale to that party
  anything else                -> asked (amber): staff choose cash / UPI / split / credit for that line

If the sheet has its own Cash and UPI / Paytm columns, those amounts are used as they are.

One draft per day, with up to three kinds of voucher:
  Cash sales   Cash Dr / Sales Cr           (voucher type from Settings, Receipt by default)
  UPI sales    UPI A/c Dr / Sales Cr        (Journal)
  Credit sales Party Dr / Sales Cr          (Journal, one per party)
Day check (SOP step 5): cash + UPI + credit = the day's total. When the sheet has a Total row and it does not agree,
the day is blocked (red) until the sheet is put right.

④ UPI tie-up (SOP step 6): in a month, UPI A/c gets the UPI sales (Dr) and the bank's UPI settlements (Cr, from the
Bank screen). What is left is the UPI charges: a journal UPI charges Dr / UPI A/c Cr on the month's last day.
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from ..core import masters as MS
from ..core import standard as S
from ..core.entries import EntryModule
from ..core.modules import StepText
from ..core.sheets import SheetError, excel_date, is_total, month_range, num, records
from ..core.bankread import pdate, s
from ..core.vouchers import r2

WANT = {
    "date": ["date", "billdate", "bill date", "dt", "receiptdate"],
    "amount": ["amount", "total", "netamount", "net amount", "amt", "received", "receivedamount", "billamount",
               "netpaid", "paid", "net", "totalamount"],
    "remark": ["remark", "remarks", "mode", "paymentmode", "paymode", "modeofpayment", "narration", "payment"],
    "cash": ["cash", "cashamount", "cash amt", "cashrecd", "cashreceived"],
    "upi": ["upi", "paytm", "upiamount", "paytmamount", "online", "onlineamount", "upi amt", "gpay"],
    "name": ["patientname", "patient", "name", "patient name", "ptname", "pt. name", "party", "particulars",
             "referredby"],
    "bill": ["billno", "bill no", "receiptno", "receipt no", "rno", "r .no", "regno", "srno", "sno", "sr no",
             "billnumber"],
}
UPI_WORDS = r"PAYTM|\bUPI\b|G ?PAY|PHONE ?PE|BHIM|\bQR\b|ONLINE|GOOGLE ?PAY|BHARAT ?PE|CARD|SWIPE|NEFT|IMPS"
NUM = r"(\d[\d,]*(?:\.\d+)?)"
KINDS = ("CASH", "UPI", "SPLIT", "CREDIT", "FREE")


def classify(remark: str, amount: float, credit_parties: dict[str, str]) -> dict:
    """{kind, cash, upi, party, why}"""
    r = s(remark).upper()
    out = {"kind": "", "cash": 0.0, "upi": 0.0, "party": "", "why": ""}
    for word, party in credit_parties.items():
        if word and word.upper() in r:
            return {**out, "kind": "CREDIT", "party": party, "why": f"credit: {party}"}
    due = re.search(r"(\d[\d,]*)\s*/?-?\s*DUE\b", r)
    if due:                                  # '4600 DUE': the bill's balance still to come; PAID is what came now
        rest = re.sub(r"(\d[\d,]*)\s*/?-?\s*DUE\b", "", r).strip()
        c = classify(rest, amount, credit_parties)
        if c["kind"]:
            return {**c, "due": num(due.group(1)),
                    "why": f"{c['why']}; {num(due.group(1)):,.0f} still due from the patient (booked when paid)"}
    has_upi = bool(re.search(UPI_WORDS, r))
    has_cash = bool(re.search(r"\bCASH\b", r))
    if has_upi and has_cash:
        c = re.search(r"CASH\D{0,6}" + NUM, r)
        u = re.search(r"(?:" + UPI_WORDS + r")\D{0,6}" + NUM, r)
        cash = num(c.group(1)) if c else None
        upi = num(u.group(1)) if u else None
        if cash is None and upi is not None:
            cash = r2(amount - upi)
        if upi is None and cash is not None:
            upi = r2(amount - cash)
        if cash is None or upi is None or cash < 0 or upi < 0:
            return {**out, "why": "cash and UPI both written but the amounts are not clear"}
        if abs(cash + upi - amount) > 0.5:
            return {**out, "kind": "SPLIT", "cash": cash, "upi": upi,
                    "why": f"cash {cash:,.2f} + UPI {upi:,.2f} is not the bill {amount:,.2f}"}
        return {**out, "kind": "SPLIT", "cash": cash, "upi": upi, "why": "cash + UPI"}
    if has_upi:
        card = bool(re.search(r"CARD|SWIPE", r))
        return {**out, "kind": "UPI", "upi": amount,
                "why": "card payment – taken with UPI (same machine / settlement)" if card else "remark says UPI / Paytm"}
    if not r or has_cash or r in ("-", "NIL", "0"):
        return {**out, "kind": "CASH", "cash": amount, "why": "remark blank = cash" if not r else "cash"}
    if re.search(r"\b(FREE|DISCOUNT|STAFF|CONCESSION|CANCEL)", r):
        return {**out, "why": "free / discount / cancelled? – please check"}
    return {**out, "why": f"remark '{s(remark)}' not understood"}


class SalesModule(EntryModule):
    key = "sales"
    texts = StepText(
        bring_in="Bring in the Day Sheet (Excel) for the days to enter. Every line is read: remark blank = cash, "
                 "Paytm / UPI = UPI, both written = split, Madhuban Hospital = credit sale.",
        check="One line per day: cash, UPI and credit totals. Amber: a remark the desk did not understand – open the "
              "day and choose cash / UPI / split / credit for that bill. Red: the day's total does not agree.",
        post="Green days are posted: Cash Dr / Sales Cr, UPI A/c Dr / Sales Cr, Party Dr / Sales Cr.",
        report="Month end: UPI tie-up – UPI sales vs the bank's UPI credits; the difference goes to UPI charges.")

    def credit_parties(self) -> dict[str, str]:
        return self.s.db.get(f"credit_parties:{self.s.code}") or {"MADHUBAN": "Madhuban Hospital"}

    def vch_type(self, kind: str) -> str:
        return (self.s.db.get(f"vchtype:{self.s.code}:sales_{kind}") or
                {"cash": "Receipt", "upi": "Receipt", "credit": "Sales"}[kind])

    # ① ----------------------------------------------------------------------------------------------------------
    def bring_in(self, path: str, progress=None, **kw) -> dict:
        if progress:
            progress("Reading the Day Sheet")
        try:
            recs = records(path, WANT, any_of=("amount", "cash", "upi"))
        except SheetError as e:
            raise ValueError(f"Day Sheet: {e}") from e
        parties = self.credit_parties()
        days: dict[str, dict] = collections.OrderedDict()
        no_date = 0
        last_on_sheet: dict[str, dt.date] = {}
        for r in recs:
            d = excel_date(r.get("date")) or (r["_date_hint"] if not r.get("date") else None)
            if is_total(r):
                d = d or last_on_sheet.get(r["_sheet"])          # 'Total' written in the date column
                if d:
                    t = num(r.get("amount")) or r2(num(r.get("cash")) + num(r.get("upi")))
                    days.setdefault(d.isoformat(), {"lines": [], "sheet_total": None})["sheet_total"] = t
                continue
            cash_c, upi_c = num(r.get("cash")), num(r.get("upi"))
            amt = num(r.get("amount")) or r2(cash_c + upi_c)
            if not amt and not cash_c and not upi_c:
                continue
            if not d:
                no_date += 1
                continue
            last_on_sheet[r["_sheet"]] = d
            if "cash" in r or "upi" in r:
                if cash_c or upi_c:
                    c = {"kind": "SPLIT" if cash_c and upi_c else "CASH" if cash_c else "UPI",
                         "cash": cash_c, "upi": upi_c, "party": "", "why": "from the Cash / UPI columns"}
                    if "amount" in r and r.get("amount") not in (None, "") and abs(cash_c + upi_c - amt) > 0.5:
                        c["why"] = f"cash {cash_c:,.2f} + UPI {upi_c:,.2f} is not the bill {amt:,.2f}"
                        c["kind"] = ""
                    cred = classify(r.get("remark"), amt, parties)
                    if cred["kind"] == "CREDIT":
                        c = cred
                else:
                    c = classify(r.get("remark"), amt, parties)
            else:
                c = classify(r.get("remark"), amt, parties)
            days.setdefault(d.isoformat(), {"lines": [], "sheet_total": None})["lines"].append({
                "n": len(days[d.isoformat()]["lines"]) + 1, "row": f"{r['_sheet']}!{r['_row']}",
                "name": s(r.get("name")), "bill": s(r.get("bill")), "remark": s(r.get("remark")), "amount": amt,
                **c})
        if not days:
            raise ValueError("No bills with a date were found in this Day Sheet." +
                             (f" {no_date} line(s) have no date (put the date in a Date column or the sheet name)."
                              if no_date else ""))
        if progress:
            progress("Reading the ledgers and this period's entries from Tally")
        MS.refresh(self.s)
        first, last = dt.date.fromisoformat(min(days)), dt.date.fromisoformat(max(days))
        tags, vs = self.posted_tags(first, last, progress)
        sales_led = self.resolve("SALES", self._map(), MS.get(self.s)["ledgers"])[0]
        by_day = collections.defaultdict(list)
        for v in vs:
            if sales_led and any(l == sales_led for l, _ in v["lines"]) and "[MVC " not in (v["narration"] or ""):
                by_day[v["date"]].append(f"{v['type']} {v['number']}")
        res = collections.Counter()
        for day, info in days.items():
            row = self.make_day(day, info["lines"], info["sheet_total"])
            if by_day.get(day):
                row["problems"].append({"level": "amber", "text": "Tally already has sales entries on this day ("
                                        + ", ".join(by_day[day][:4]) + "): use 'Already in Tally' if this day "
                                        "is entered"})
            res[self.add(row, tags)] += 1
        msg = (f"{sum(len(i['lines']) for i in days.values())} bills on {len(days)} day(s), "
               f"{first:%d-%b-%Y} to {last:%d-%b-%Y}: {res['added']} new, {res['replaced']} brought in again"
               + (f", {res['posted']} already posted (kept)" if res["posted"] else "")
               + (f". {no_date} line(s) without a date were left out." if no_date else ".") + self.old_note(res))
        self.s.db.log(self.s.code, self.key, "Day Sheet brought in", msg)
        return {"message": msg}

    def make_day(self, day: str, lines: list[dict], sheet_total: float | None) -> dict:
        cash = r2(sum(l["cash"] for l in lines if l["kind"] in ("CASH", "SPLIT")))
        upi = r2(sum(l["upi"] for l in lines if l["kind"] in ("UPI", "SPLIT")))
        credit = collections.defaultdict(float)
        for l in lines:
            if l["kind"] == "CREDIT":
                credit[l["party"]] += l["amount"]
        unknown = [l for l in lines if not l["kind"]]
        total = r2(sum(l["amount"] for l in lines))
        d = dt.date.fromisoformat(day)
        problems = []
        if unknown:
            problems.append({"level": "ask", "text": f"{len(unknown)} bill(s) not clear: " + "; ".join(
                f"#{l['n']} {l['amount']:,.2f} ({l['why']})" for l in unknown[:3]) + " – open the day and choose"})
        bad_split = [l for l in lines if l["kind"] == "SPLIT" and abs(l["cash"] + l["upi"] - l["amount"]) > 0.5]
        if bad_split:
            problems.append({"level": "red", "text": f"Bill #{bad_split[0]['n']}: {bad_split[0]['why']} – correct it"})
        booked = r2(cash + upi + sum(credit.values()))
        if not unknown and abs(booked - total) > 0.5:
            problems.append({"level": "red", "text": f"Cash {cash:,.2f} + UPI {upi:,.2f} + credit "
                             f"{sum(credit.values()):,.2f} = {booked:,.2f}, but the bills add to {total:,.2f}"})
        freed = r2(sum(l.get("was", 0) for l in lines if l["kind"] == "FREE"))
        if sheet_total is not None and abs(sheet_total - total - freed) > 0.5:
            problems.append({"level": "red", "text": f"The sheet's Total row says {sheet_total:,.2f} but the bills "
                             f"add to {total:,.2f} – SOP: stop and check the sheet line by line"})
        vouchers = []
        tagline = f"Day sheet {d:%d-%b-%Y}"
        if cash:
            n = sum(1 for l in lines if l["kind"] in ("CASH", "SPLIT") and l["cash"])
            vouchers.append(self.voucher(self.vch_type("cash"), day, f"{tagline}: cash sales ({n} bills)",
                                         [{"head": "CASH", "side": "Dr", "amount": cash},
                                          {"head": "SALES", "side": "Cr", "amount": cash}]))
        if upi:
            n = sum(1 for l in lines if l["kind"] in ("UPI", "SPLIT") and l["upi"])
            vouchers.append(self.voucher(self.vch_type("upi"), day, f"{tagline}: UPI / Paytm sales ({n} bills)",
                                         [{"head": "UPI", "side": "Dr", "amount": upi},
                                          {"head": "SALES", "side": "Cr", "amount": upi}]))
        for l in lines:                    # credit sales: one voucher a bill (as in the client's books)
            if l["kind"] == "CREDIT" and l["amount"]:
                who = " ".join(x for x in (f"bill {l['bill']}" if l["bill"] else "", l["name"]) if x)
                vouchers.append(self.voucher(self.vch_type("credit"), day,
                                             f"{tagline}: credit sale to {l['party']} – {who}"[:300],
                                             [{"head": f"PARTY:{l['party']}", "side": "Dr", "amount": l["amount"]},
                                              {"head": "CREDIT_SALES", "side": "Cr", "amount": l["amount"]}]))
        title = f"{d:%d-%b-%Y} ({d:%a})"
        return {"key": day, "kind": "day", "date": day, "title": title, "amount": total, "cash": cash, "upi": upi,
                "credit": r2(sum(credit.values())), "lines": lines, "sheet_total": sheet_total,
                "vouchers": vouchers, "problems": problems, "notes": [f"{len(lines)} bills"]}

    # ② ----------------------------------------------------------------------------------------------------------
    def classify_line(self, draft_id: int, n: int, kind: str, cash: float = 0, upi: float = 0, party: str = "") -> str:
        kind = kind.upper()
        if kind not in KINDS:
            raise ValueError("Choose cash, UPI, split, credit or 'not a sale'")
        d = next((x for x in self.s.db.drafts(self.s.code, self.key) if x["id"] == draft_id), None)
        if not d or d["status"] == S.GREY:
            raise ValueError("This day is posted already")
        row = d["payload"]
        if any(v.get("posted") for v in row["vouchers"]):
            raise ValueError("Part of this day is in Tally already – change it in Tally by hand")
        ln = next(l for l in row["lines"] if l["n"] == n)
        amt = ln.get("was") or ln["amount"]
        ln.pop("was", None)
        if kind == "SPLIT" and abs(float(cash) + float(upi) - amt) > 0.5:
            raise ValueError(f"Cash {float(cash):,.2f} + UPI {float(upi):,.2f} must be the bill {amt:,.2f}")
        if kind == "CREDIT" and not party:
            raise ValueError("Which party is the credit sale to?")
        ln.update(kind="" if kind == "FREE" else kind, cash=amt if kind == "CASH" else r2(cash) if kind == "SPLIT" else 0,
                  upi=amt if kind == "UPI" else r2(upi) if kind == "SPLIT" else 0, party=party if kind == "CREDIT" else "",
                  why=f"chosen by {self.s.db.user}")
        if kind == "FREE":
            ln.update(kind="FREE", amount=0.0, was=amt, why=f"not a sale (chosen by {self.s.db.user}; bill was {amt:,.2f})")
        else:
            ln["amount"] = amt
        if kind == "CREDIT" and party:
            word = re.sub(r"\s+", " ", ln["remark"]).strip().upper()
            if word and len(word) >= 4:
                cp = self.credit_parties()
                cp.setdefault(word, party)
                self.s.db.set(f"credit_parties:{self.s.code}", cp)
        lines = [l if l["kind"] != "FREE" else {**l, "cash": 0, "upi": 0} for l in row["lines"]]
        new = self.make_day(row["date"], lines, row.get("sheet_total"))
        for i, v in enumerate(new["vouchers"], 1):
            v["tag"] = f"[MVC {self.key}:{row['key']}#{i}]"
        row.update({k: new[k] for k in ("lines", "vouchers", "problems", "cash", "upi", "credit", "amount", "notes")})
        self.s.db.log(self.s.code, self.key, "Bill classified", f"{row['title']} #{n}: {kind}")
        return self.save_row(draft_id, row)

    # ④ ----------------------------------------------------------------------------------------------------------
    def reports(self) -> list[dict]:
        return [{"key": "upi_tieup", "title": "UPI tie-up for a month (UPI charges)",
                 "tip": "UPI sales put in UPI A/c vs the UPI money the bank received; the difference is UPI charges",
                 "ask": [{"name": "month", "title": "Month", "kind": "month"}]},
                {"key": "month_summary", "title": "Sales summary for a month",
                 "tip": "Day-wise cash, UPI and credit sales (Excel)", "ask": [{"name": "month", "title": "Month",
                                                                                "kind": "month"}]}]

    def report(self, what: str = "", progress=None, month: str = "", **kw) -> dict:
        if not re.match(r"^\d{4}-\d{2}$", month or ""):
            raise ValueError("Choose the month")
        d1, d2 = month_range(month)
        if what == "upi_tieup":
            return self.upi_tieup(d1, d2, progress)
        if what == "month_summary":
            return self.month_summary(month, d1, d2)
        return super().report(what)

    def upi_tieup(self, d1: dt.date, d2: dt.date, progress=None) -> dict:
        MS.refresh(self.s)
        leds = MS.get(self.s)["ledgers"]
        m = self._map()
        upi, _ = self.resolve("UPI", m, leds)
        charges, _ = self.resolve("UPI_CHARGES", m, leds)
        if not upi:
            raise ValueError("Choose the UPI ledger first (Sales → ② Check → Choose ledger, or Settings → Ledger map)")
        vs = self.s.tally().vouchers(d1, d2, progress)
        dr = r2(-sum(a for v in vs for l, a in v["lines"] if l == upi and a < 0))
        cr = r2(sum(a for v in vs for l, a in v["lines"] if l == upi and a > 0))
        pend_sales = r2(sum(dd["payload"].get("upi", 0) for dd in self.s.db.drafts(self.s.code, self.key)
                            if dd["status"] != S.GREY and d1.isoformat() <= dd["payload"].get("date", "") <= d2.isoformat()))
        pend_bank = r2(sum(dd["payload"].get("credit") or 0 for dd in self.s.db.drafts(self.s.code, "bank")
                           if dd["status"] != S.GREY and dd["payload"].get("ledger") == upi
                           and d1.isoformat() <= dd["payload"].get("date", "") <= d2.isoformat()))
        diff = r2(dr - cr)
        lines = [f"{upi}, {d1:%d-%b-%Y} to {d2:%d-%b-%Y} (from Tally):",
                 f"  UPI sales put in (Dr): {dr:,.2f}", f"  UPI received in the bank (Cr): {cr:,.2f}",
                 f"  Difference: {diff:,.2f}"]
        if pend_sales or pend_bank:
            lines.append(f"Not yet posted on the desk: UPI sales {pend_sales:,.2f}, bank UPI credits {pend_bank:,.2f}. "
                         "Post Sales and Bank for the month first, then tie up again.")
        made = None
        if dr and not cr:
            lines.append("No UPI money from the bank is in UPI A/c yet: enter the month's bank statement first "
                         "(Bank Dr / UPI A/c Cr), then tie up. No charges entry is made.")
        elif diff > 0 and not pend_sales and not pend_bank:
            share = diff / dr * 100 if dr else 100
            row = {"key": f"upi-charges-{d1:%Y-%m}", "kind": "upi_charges", "date": d2.isoformat(),
                   "title": f"UPI charges {d1:%b %Y}", "amount": diff,
                   "vouchers": [self.voucher("Journal", d2.isoformat(),
                                             f"UPI charges {d1:%b %Y}: UPI sales {dr:,.2f} less UPI received in bank "
                                             f"{cr:,.2f}", [{"head": "UPI_CHARGES", "side": "Dr", "amount": diff},
                                                            {"head": "UPI", "side": "Cr", "amount": diff}])],
                   "problems": [{"level": "amber", "text": f"UPI charges are {share:.1f}% of UPI sales – UPI of the "
                                 "month's last days may reach the bank next month; check before posting"}]
                   if share > 3 else [], "notes": [f"{share:.2f}% of UPI sales"]}
            tags, _ = self.posted_tags(d2, d2)
            how = self.add(row, tags)
            made = row["title"]
            lines.append(f"A journal 'UPI charges Dr {diff:,.2f} / {upi} Cr' is on the Check list "
                         f"({'already posted' if how == 'posted' else 'to check and post'}). "
                         f"UPI charges ledger: {charges or 'choose it'}.")
        elif diff < 0:
            lines.append("The bank received more than the UPI sales: some UPI sales of this month (or last month's "
                         "last days) are not entered, or a bank credit went to UPI A/c by mistake. Check before "
                         "booking any charges.")
        msg = "\n".join(lines)
        self.s.db.log(self.s.code, self.key, "UPI tie-up", msg)
        return {"message": msg, "draft": made}

    def month_summary(self, month: str, d1: dt.date, d2: dt.date) -> dict:
        from openpyxl import Workbook
        from openpyxl.styles import Font
        rows = sorted((d["payload"] for d in self.s.db.drafts(self.s.code, self.key)
                       if d["payload"].get("kind") == "day" and d1.isoformat() <= d["payload"]["date"] <= d2.isoformat()),
                      key=lambda r: r["date"])
        wb = Workbook()
        ws = wb.active
        ws.title = "Sales"
        ws.append([f"{self.s.company.tally_name} – sales from the Day Sheet, {d1:%B %Y}"])
        ws["A1"].font = Font(bold=True, size=12)
        ws.append([])
        ws.append(["Date", "Bills", "Cash", "UPI", "Credit", "Total", "Status"])
        for c in ws[3]:
            c.font = Font(bold=True)
        for r in rows:
            ws.append([dt.date.fromisoformat(r["date"]), len(r["lines"]), r["cash"], r["upi"], r["credit"], r["amount"],
                       r.get("reason", "")])
            ws.cell(ws.max_row, 1).number_format = "DD-MMM-YYYY"
        n = ws.max_row
        ws.append(["Total", f"=SUM(B4:B{n})", f"=SUM(C4:C{n})", f"=SUM(D4:D{n})", f"=SUM(E4:E{n})", f"=SUM(F4:F{n})"])
        for col, w in zip("ABCDEFG", (13, 8, 14, 14, 14, 14, 50)):
            ws.column_dimensions[col].width = w
        path = self.s.db.out_path(self.s.code, "Sales", month, "xlsx")
        wb.save(path)
        return {"message": f"{len(rows)} day(s) in {d1:%B %Y}.", "files": [path]}
