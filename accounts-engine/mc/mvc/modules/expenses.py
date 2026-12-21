"""Daily expense vouchers and consumable purchase vouchers (Advitiya SOP section 5), on the standard Purchases screen
(this client has no GST, so no GSTR-2B: the screen holds the client's vouchers).

How the vouchers come in (SOP automation): the paper vouchers are scanned together into one PDF, the PDF is turned
into Excel (the desk gives a template and a Claude prompt for it), the Excel is checked against the paper, then it
is brought in here. The Excel has one row per voucher:
    Date | Voucher No | Description | Amount | Paid by (Cash / Bank / Credit) | Party | Expense head (optional)

The three kinds of voucher (SOP):
  1. Direct cash expense              Payment: Expense Dr / Cash Cr
  2. Expense booked to a party, then  Journal: Expense Dr / Party Cr   and   Payment: Party Dr / Cash Cr
     paid by cash
  3. Consumable purchase paid by bank Journal: Consumables Dr / Party Cr   (the bank payment Party Dr / Bank Cr comes
                                      from the Bank screen – never booked twice)
A party bill not yet paid ("Credit") is only the journal. The expense head comes from the description (repairs,
stationery, courier, petrol & diesel, ambulance, consumables …) or the Excel's own head column; a description the
desk does not know is asked once and remembered. Professional fees and the like: TDS may apply (TDS sheet, SOP 9).
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from ..core import masters as MS
from ..core.bankread import s
from ..core.entries import EntryModule
from ..core.modules import StepText
from ..core.sheets import SheetError, excel_date, is_total, num, records
from ..core.vouchers import r2

WANT = {
    "date": ["date", "voucherdate", "vchdate", "billdate", "dt"],
    "vno": ["voucherno", "voucher no", "vno", "vchno", "vch no", "voucher", "slipno", "srno", "sno", "no"],
    "desc": ["description", "particulars", "details", "narration", "purpose", "expense details", "item"],
    "amount": ["amount", "amt", "total", "rs", "rupees", "value"],
    "paid": ["paidby", "paid by", "mode", "paymentmode", "payment mode", "payment", "paid"],
    "party": ["party", "partyname", "party name", "paidto", "paid to", "vendor", "supplier", "name"],
    "head": ["expensehead", "expense head", "head", "ledger", "account", "expense"],
    "paydate": ["paymentdate", "payment date", "paiddate", "paid on"],
}
# expense head -> words in the description (SOP: repairs, stationery, courier, petrol & diesel, ambulance, consumables)
HEAD_WORDS = [
    ("Consumables", r"CONSUMABLE|\bFILMS?\b|CONTRAST|SYRINGE|GLOVE|REAGENT|CHEMICAL|DEVELOPER|FIXER|CANNULA|"
                    r"GEL\b|\bCD\b|\bDVD\b|X-?RAY|ENVELOPE|COTTON|SPIRIT|MEDICINE|INJECTION|IV SET|PRINTER ROLL"),
    ("Repairs & Maintenance", r"REPAIR|MAINTEN|SERVIC|MECHANIC|PLUMB|ELECTRICIAN|FITTING|WELD|PAINT|CARPENT"),
    ("Stationery & Printing", r"STATION|PRINT|PAPER|\bPENS?\b|XEROX|PHOTO ?COPY|\bFILES?\b|REGISTER|TONER|CARTRIDGE"),
    ("Courier & Postage", r"COURIER|POSTAGE|SPEED ?POST|DTDC|BLUE ?DART|POST OFFICE"),
    ("Petrol & Diesel", r"PETROL|DIESEL|\bFUEL\b|\bCNG\b|PUMP"),
    ("Ambulance Expenses", r"AMBULANCE"),
    ("Water Expenses", r"\bWATER\b|\bJAR\b|SARVAJAL|BISLERI"),
    ("Tea & Refreshment", r"\bTEA\b|COFFEE|REFRESH|SNACK|NASHTA|MILK|BISCUIT"),
    ("Conveyance", r"\bAUTO\b|CONVEYANCE|TRAVEL|\bFARE\b|TAXI|RAPIDO|\bOLA\b|UBER|BUS\b|TRAIN"),
    ("Electricity", r"ELECTRICITY|MPEB|MPMKVVCL|BIJLI|LIGHT BILL"),
    ("Telephone & Internet", r"MOBILE|RECHARGE|INTERNET|BROADBAND|\bPHONE\b|JIO|AIRTEL|\bBSNL\b|WIFI"),
    ("Cleaning & Housekeeping", r"CLEAN|HOUSEKEEP|SWEEP|PHENYL|HARPIC|BROOM|DUSTBIN|GARBAGE|SAFAI"),
    ("Professional Fees", r"PROFESSIONAL|CONSULT|DOCTOR'?S? FEE|RADIOLOGIST|REPORTING FEE|LEGAL|ADVOCATE"),
    ("Rent", r"\bRENT\b"),
    ("Office Expenses", r"OFFICE|PUJA|POOJA|FLOWER|LOCK|KEY\b|BULB|TUBE ?LIGHT|BATTERY"),
]
TDS_HINT = r"PROFESSIONAL|CONSULT|FEE|RENT|CONTRACT|COMMISSION|REPORTING"
PROMPT = """The attached PDF has scanned, handwritten "SANKET IMAGING CENTER – CASH VOUCHER" slips (a unit of Advitiya
Imaging), one per page, often turned sideways. Read every page and make an Excel table with exactly these columns:
Date | Voucher No | Description | Amount | Paid by | Party | Page
- One row per voucher, in the order of the PDF. Date as DD-MM-YYYY (the 'Date' at the top right; year 2026).
- Voucher No: as written at 'VOUCHER NO' (blank if not written).
- Description: the DEBIT line(s) as written, in English, e.g. "Being amount cash paid to Gabbar Ambulance, Pt. Name
  Narmda Bai, CT Head". Keep the patient name and the test if written.
- Amount: 'Total Rs.' in rupees, numbers only. Check it against 'Rupees … only' in words; if they differ write ???.
- Paid by: from the CREDIT line: "By cash paid" -> Cash; cheque / NEFT / bank / UPI -> Bank; not paid yet -> Credit.
- Party: who was paid (e.g. Gabbar Ambulance), if written; blank for a plain cash expense with no name.
- Page: the page number of the PDF, so each row can be checked against the paper.
- Where something cannot be read, write ??? in that cell. Never guess an amount.
Give the table as an .xlsx file."""


def head_from(desc: str) -> str:
    up = s(desc).upper()
    for head, rx in HEAD_WORDS:
        if re.search(rx, up):
            return head
    return ""


def desc_key(desc: str) -> str:
    words = [w for w in re.split(r"[^A-Z]+", s(desc).upper()) if len(w) >= 3][:3]
    return " ".join(words) or s(desc)[:30].upper()


def mode_of(paid: str) -> str:
    p = s(paid).upper()
    if not p:
        return ""
    if re.search(r"CASH", p):
        return "CASH"
    if re.search(r"BANK|NEFT|RTGS|IMPS|UPI|CHEQUE|CHQ|ONLINE|TRANSFER|PAYTM", p):
        return "BANK"
    if re.search(r"CREDIT|DUE|UNPAID|PARTY|LATER|BILL", p):
        return "CREDIT"
    return ""


class ExpensesModule(EntryModule):
    key = "purchases"
    texts = StepText(
        bring_in="Bring in the Excel made from the scanned vouchers (Date, Voucher No, Description, Amount, Paid by, "
                 "Party). Check the Excel against the paper vouchers first. Template and Claude prompt below.",
        check="Each voucher gets its expense head from the description. Amber: a head or party the desk does not "
              "know (choose the ledger once – it is remembered), or a point to check (TDS, paid by bank without a "
              "party). Write doubts for Rajeev Sir in Reports & Send → Questions.",
        post="Cash expense: Payment Expense Dr / Cash Cr. Party: Journal Expense Dr / Party Cr, and the cash payment "
             "Party Dr / Cash Cr. Consumables paid by bank: only the journal (the payment is booked from Bank).",
        report="Month list of the vouchers entered, by head (Excel).")

    # ① ----------------------------------------------------------------------------------------------------------
    def bring_in(self, path: str, progress=None, **kw) -> dict:
        if progress:
            progress("Reading the vouchers")
        try:
            recs = records(path, WANT, need=("amount",), any_of=("desc", "party"))
        except SheetError as e:
            raise ValueError(f"Voucher sheet: {e}") from e
        MS.refresh(self.s)
        rows, skipped = [], 0
        seen = collections.Counter()
        for r in recs:
            if is_total(r):
                continue
            amt = num(r.get("amount"))
            d = excel_date(r.get("date")) or r["_date_hint"]
            if not amt:
                skipped += 1
                continue
            rows.append(self.make(r, d, amt, seen))
        if not rows:
            raise ValueError("No vouchers with an amount were found.")
        dates = [dt.date.fromisoformat(x["date"]) for x in rows if x["date"]]
        tags = set()
        if dates:
            tags, _ = self.posted_tags(min(dates), max(dates), progress)
        res = collections.Counter(self.add(x, tags) for x in rows)
        msg = (f"{len(rows)} voucher(s): {res['added']} new, {res['replaced']} brought in again"
               + (f", {res['posted']} already posted (kept)" if res["posted"] else "")
               + (f". {skipped} line(s) without an amount left out." if skipped else ".") + self.old_note(res))
        self.s.db.log(self.s.code, self.key, "Vouchers brought in", msg)
        return {"message": msg}

    def make(self, r: dict, d: dt.date | None, amt: float, seen: collections.Counter) -> dict:
        desc, party, vno = s(r.get("desc")), s(r.get("party")), s(r.get("vno"))
        head = s(r.get("head")) or head_from(desc)
        exp_head = f"EXP:{head}" if head else f"EXP:{desc_key(desc)}"
        mode = mode_of(r.get("paid"))
        problems, notes = [], []
        if "???" in r.get("_text", ""):
            problems.append({"level": "red", "text": "The Excel has ??? (not read from the scan) – correct the Excel"})
        if not d:
            problems.append({"level": "red", "text": "No date"})
        consumable = head == "Consumables"
        if not mode:
            mode = "BANK" if consumable and party else "CASH"
            notes.append(f"'Paid by' blank: taken as {mode.lower()}")
            if party and not consumable:
                problems.append({"level": "amber", "text": f"Paid by is blank and a party is written: taken as cash "
                                 f"paid to {party} – check the voucher"})
        day = d.isoformat() if d else ""
        narr = f"Vch {vno or '-'} dt {d:%d-%m-%Y}: {desc}" if d else desc
        dr_head = "CONSUMABLES" if consumable else exp_head
        vs = []
        party_led = self.resolve(f"PARTY:{party}", self._map(), MS.get(self.s)["ledgers"])[0] if party else ""
        if mode == "CASH" and party and not party_led:
            # paid in cash to someone with no ledger (e.g. an ambulance driver): a plain cash expense, as in the books
            vs.append(self.voucher("Payment", day, narr if party.upper() in narr.upper() else f"{narr} ({party})",
                                   [{"head": dr_head, "side": "Dr", "amount": amt},
                                    {"head": "CASH", "side": "Cr", "amount": amt}], vno))
            notes.append(f"{party} has no ledger: booked as a cash expense")
        elif mode == "CASH" and not party:
            vs.append(self.voucher("Payment", day, narr, [{"head": dr_head, "side": "Dr", "amount": amt},
                                                          {"head": "CASH", "side": "Cr", "amount": amt}], vno))
        elif party:
            vs.append(self.voucher("Journal", day, narr, [{"head": dr_head, "side": "Dr", "amount": amt},
                                                          {"head": f"PARTY:{party}", "side": "Cr", "amount": amt}], vno))
            if mode == "CASH":
                pd = excel_date(r.get("paydate")) or d
                vs.append(self.voucher("Payment", pd.isoformat() if pd else day, f"Paid in cash: {narr}",
                                       [{"head": f"PARTY:{party}", "side": "Dr", "amount": amt},
                                        {"head": "CASH", "side": "Cr", "amount": amt}], vno))
            elif mode == "BANK":
                notes.append("payment from Bank screen")
        else:                                           # bank / credit without a party
            problems.append({"level": "red", "text": f"Paid by {mode.lower()} but no party. A bank payment with no "
                             "bill is booked from the Bank screen (Expense Dr / Bank Cr): remove this line, or write "
                             "the party in the Excel and bring it in again"})
        if re.search(TDS_HINT, desc.upper()):
            problems.append({"level": "amber", "text": "Fees / rent / contract: TDS may apply – see the TDS sheet "
                             "(SOP 9); book the TDS from the TDS screen"})
        base = f"{day}|{vno or desc_key(desc)}|{amt:.2f}"
        seen[base] += 1
        key = base + (f"|{seen[base]}" if seen[base] > 1 else "")
        return {"key": key, "kind": "voucher", "date": day, "title": f"{vno or '-'} · {desc[:60]}", "amount": amt,
                "vno": vno, "desc": desc, "party": party, "mode": mode, "head": head or "?",
                "vouchers": vs, "problems": problems, "notes": notes}

    # ④ ----------------------------------------------------------------------------------------------------------
    def reports(self) -> list[dict]:
        return [{"key": "template", "title": "Excel template + Claude prompt for the scanned vouchers",
                 "tip": "The columns the desk reads; the prompt turns the scanned PDF into this Excel"},
                {"key": "month_list", "title": "Vouchers of a month by head (Excel)",
                 "ask": [{"name": "month", "title": "Month", "kind": "month"}]}]

    def report(self, what: str = "", progress=None, month: str = "", **kw) -> dict:
        from openpyxl import Workbook
        from openpyxl.styles import Font
        if what == "template":
            wb = Workbook()
            ws = wb.active
            ws.title = "Vouchers"
            ws.append(["Date", "Voucher No", "Description", "Amount", "Paid by", "Party"])
            for c in ws[1]:
                c.font = Font(bold=True)
            ws.append([dt.date.today(), "101", "Petrol for ambulance", 500, "Cash", ""])
            ws.append([dt.date.today(), "102", "X-ray films", 12500, "Bank", "Shree Medical Agencies"])
            ws.cell(2, 1).number_format = ws.cell(3, 1).number_format = "DD-MM-YYYY"
            for col, w in zip("ABCDEF", (12, 11, 40, 12, 10, 30)):
                ws.column_dimensions[col].width = w
            path = self.s.db.out_path(self.s.code, "Voucher_template", "blank", "xlsx")
            wb.save(path)
            return {"message": "Template downloaded. The Claude prompt is copied: attach the scanned PDF of the "
                               "vouchers in claude.ai and paste it.", "files": [path], "copy": PROMPT}
        if what == "month_list":
            if not re.match(r"^\d{4}-\d{2}$", month or ""):
                raise ValueError("Choose the month")
            rows = sorted((d["payload"] for d in self.s.db.drafts(self.s.code, self.key)
                           if d["payload"].get("date", "").startswith(month)), key=lambda r: (r["date"], r["vno"]))
            wb = Workbook()
            ws = wb.active
            ws.title = "Vouchers"
            ws.append(["Date", "Voucher No", "Description", "Head", "Party", "Paid by", "Amount", "Status"])
            for c in ws[1]:
                c.font = Font(bold=True)
            by_head = collections.defaultdict(float)
            for r in rows:
                ws.append([dt.date.fromisoformat(r["date"]), r["vno"], r["desc"], r["head"], r["party"], r["mode"],
                           r["amount"], r.get("reason", "")])
                ws.cell(ws.max_row, 1).number_format = "DD-MMM-YYYY"
                by_head[r["head"]] += r["amount"]
            ws2 = wb.create_sheet("By head")
            ws2.append(["Head", "Amount"])
            for h, a in sorted(by_head.items()):
                ws2.append([h, r2(a)])
            path = self.s.db.out_path(self.s.code, "Vouchers", month, "xlsx")
            wb.save(path)
            return {"message": f"{len(rows)} voucher(s) in {month}.", "files": [path]}
        return super().report(what)
