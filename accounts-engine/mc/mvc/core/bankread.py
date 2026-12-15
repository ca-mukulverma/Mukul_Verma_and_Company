"""Bank statements of any bank: Excel (.xlsx/.xls), CSV or PDF (text PDFs; scanned pages need OCR).

Ported from Gudakesa Desk's reader (proven on HDFC / ICICI / IDFC / SBI exports) and extended for this client's
banks (UCO, Canara, IndusInd, Sadguru, Union, SBI):
  * balances written '12,345.67 Dr' / 'Cr' keep their sign (cash-credit accounts run in Dr);
  * the account number printed on the statement is picked up, so the app knows which bank ledger it is;
  * one line per transaction: wrapped narrations are joined.

Each line: {date (date), narration, ref, debit, credit, balance (float|None)}. debit = money out of the bank.
"""
from __future__ import annotations

import csv
import datetime as dt
import re

DATE_FMTS = ("%d/%m/%y", "%d/%m/%Y", "%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%d-%b-%Y", "%d-%b-%y", "%d %b %Y",
             "%b %d, %Y", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%d %B %Y", "%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M:%S",
             "%d-%b-%Y %H:%M:%S", "%d %b %y")
MONEY = re.compile(r"^-?\(?[\d,]+\.\d{2}\)?(?:\s*(?:Cr|Dr)\.?)?$", re.I)
UTR = re.compile(r"\b(?=[A-Z0-9]*\d{6})[A-Z]{0,6}\d[A-Z0-9]{10,21}\b")


class StatementError(ValueError):
    pass


def s(v) -> str:
    return "" if v is None else re.sub(r"\s+", " ", str(v)).strip()


def pdate(v) -> dt.date | None:
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    t = str(v).strip()
    for f in DATE_FMTS:
        try:
            return dt.datetime.strptime(t, f).date()
        except ValueError:
            pass
    return None


def money(v) -> float:
    """'1,23,456.70', '(500.00)', '-12.5', '3,021.00 Dr' -> float. 'Dr' (a balance owed to the bank) is minus."""
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    t = str(v).replace("−", "-").replace(",", "").replace("INR", "").replace("₹", "").strip()
    neg = (t.startswith("(") and t.endswith(")")) or bool(re.search(r"(?:^|[^A-Z])DR\.?$", t, re.I))   # '...09Dr' too
    t = t.strip("()")
    m = re.search(r"-?\d+(?:\.\d+)?", t)
    if not m:
        return 0.0
    val = float(m.group())
    return -abs(val) if neg else val


def account_numbers(text: str) -> list[str]:
    """Long digit runs that look like account numbers (9-18 digits) near 'Account' words, then any."""
    out = []
    for m in re.finditer(r"(?:A/?C|ACCOUNT)(?:\s*(?:NO|NUMBER|#))?\.?\s*[:\-]?\s*([0-9][0-9 ]{8,22}[0-9])", text, re.I):
        out.append(re.sub(r"\D", "", m.group(1)))
    out += re.findall(r"\b\d{9,18}\b", text)
    return list(dict.fromkeys(o for o in out if 9 <= len(o) <= 18))


# ------------------------------------------------------------------ table readers
def _norm(c) -> str:
    return re.sub(r"[^a-z]", "", str(c or "").lower())


def from_rows(rows: list[list]) -> dict:
    """Find the header row, map the columns, read every transaction. Returns {lines, header_text}."""
    hdr_i, cols = None, {}
    for i, r in enumerate(rows[:80]):
        n = [_norm(c) for c in r]
        has_date = any(c in ("date", "txndate", "transactiondate", "valuedate", "postdate", "trandate",
                             "transdate", "postingdate", "txnpostdate") for c in n)
        has_narr = any(("narration" in c or "particular" in c or "description" in c or "remark" in c
                        or c in ("details", "transactiondetails")) for c in n)
        if has_date and has_narr:
            hdr_i = i
            for j, c in enumerate(n):
                if "date" in c and "value" not in c and "date" not in cols:
                    cols["date"] = j
                elif ("narration" in c or "particular" in c or "description" in c or "remark" in c
                      or c in ("details", "transactiondetails")) and "narr" not in cols:
                    cols["narr"] = j
                elif ("chq" in c or "ref" in c or "cheque" in c or "instrument" in c) and "ref" not in cols:
                    cols["ref"] = j
                elif ("withdraw" in c or c in ("debit", "debitamount", "dr", "debitamt", "debits", "withdrawalamt",
                                               "withdrawals")) and "dr" not in cols:
                    cols["dr"] = j
                elif ("deposit" in c or c in ("credit", "creditamount", "cr", "creditamt", "credits")) \
                        and "cr" not in cols:
                    cols["cr"] = j
                elif "balance" in c and "bal" not in cols:
                    cols["bal"] = j
                elif (c.startswith("amount") or c in ("amt", "txnamount", "transactionamount")) and "amt" not in cols:
                    cols["amt"] = j
                elif c in ("drcr", "crdr", "type", "dc", "debitcredit") and "dc" not in cols:
                    cols["dc"] = j
            if "date" in cols:
                break
    if hdr_i is None:
        raise StatementError("Could not find the header row (Date / Narration / Withdrawal / Deposit) in this file. "
                             "Please use the statement as the bank gives it (Excel or PDF).")
    header_text = " ".join(s(c) for r in rows[:hdr_i] for c in r if c not in (None, ""))
    out, last = [], None
    for r in rows[hdr_i + 1:]:
        r = list(r) + [None] * 12
        d = pdate(r[cols["date"]])
        narr = s(r[cols.get("narr", 1)])
        has_amount = any(r[cols[k]] not in (None, "") for k in ("dr", "cr", "amt") if k in cols)
        if not d:
            if last is not None and narr and not has_amount:
                last["narration"] = (last["narration"] + " " + narr).strip()      # wrapped narration line
            continue
        if narr.lower().startswith(("starting balance", "opening balance", "closing balance", "ending balance",
                                    "balance b/f", "balance c/f", "b/f", "c/f")):
            continue
        if "amt" in cols and "dr" not in cols:
            a = money(r[cols["amt"]])
            dc = s(r[cols["dc"]]).upper() if "dc" in cols else ""
            if dc.startswith("D"):
                dr, cr = abs(a), 0.0
            elif dc.startswith("C"):
                dr, cr = 0.0, abs(a)
            else:
                dr, cr = (abs(a), 0.0) if a < 0 else (0.0, a)
        else:
            dr = abs(money(r[cols["dr"]])) if "dr" in cols else 0.0
            cr = abs(money(r[cols["cr"]])) if "cr" in cols else 0.0
        if not dr and not cr:
            continue
        last = {"date": d, "narration": narr, "ref": s(r[cols["ref"]]) if "ref" in cols else "",
                "debit": round(dr, 2), "credit": round(cr, 2),
                "balance": money(r[cols["bal"]]) if "bal" in cols and r[cols["bal"]] not in (None, "") else None}
        out.append(last)
    return {"lines": out, "header_text": header_text}


def _excel_rows(path: str) -> list[list]:
    if path.lower().endswith(".xls"):
        import xlrd
        try:
            book = xlrd.open_workbook(path)
        except Exception as e:  # noqa - some banks send HTML/XML named .xls
            with open(path, "rb") as f:
                head = f.read(2000).lower()
            if b"<html" in head or b"<table" in head:
                return _html_rows(path)
            raise StatementError(f"Could not open this .xls file: {e}") from e
        sh = book.sheet_by_index(0)
        rows = []
        for i in range(sh.nrows):
            row = []
            for j in range(sh.ncols):
                c = sh.cell(i, j)
                row.append(xlrd.xldate_as_datetime(c.value, book.datemode) if c.ctype == xlrd.XL_CELL_DATE else c.value)
            rows.append(row)
        return rows
    from openpyxl import load_workbook
    wb = load_workbook(path, data_only=True, read_only=True)
    best = []
    for ws in wb.worksheets:                     # the sheet with the most rows is the statement
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
        if len(rows) > len(best):
            best = rows
    return best


def _html_rows(path: str) -> list[list]:
    with open(path, encoding="utf-8", errors="ignore") as f:
        text = f.read()
    rows = []
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", text, re.S | re.I):
        cells = re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S | re.I)
        rows.append([re.sub(r"<[^>]+>|&nbsp;", " ", c).strip() for c in cells])
    return rows


def _csv_rows(path: str) -> list[list]:
    with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
        sample = f.read(4096)
        f.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel
        return [r for r in csv.reader(f, dialect)]


def read_pdf(path: str, password: str = "") -> dict:
    """Text PDFs: lines are rebuilt from word positions; debit/credit decided by the running balance."""
    import pdfplumber
    try:
        pdf = pdfplumber.open(path, password=password or None)
        pages = pdf.pages
    except Exception as e:
        if "password" in str(e).lower() or "encrypt" in str(e).lower():
            raise StatementError("This PDF statement is password protected. Enter the password the bank gave.") from e
        raise StatementError(f"Could not open the PDF: {e}") from e
    txns, col_x, opening, header = [], {}, None, []
    for pg in pages:
        cur = None
        words = pg.extract_words(keep_blank_chars=False, use_text_flow=False, x_tolerance=1.5)
        if len(words) < 5:
            raise StatementError("This PDF is a scanned picture. Please download the statement again from the bank's "
                                 "net banking as Excel or as a text PDF.")
        lines = []
        for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
            if lines and abs(lines[-1][0]["top"] - w["top"]) < 4:
                lines[-1].append(w)
            else:
                lines.append([w])
        for ln in (sorted(l, key=lambda w: w["x0"]) for l in lines):
            text = " ".join(w["text"] for w in ln)
            low = text.lower().replace(" ", "")
            if not txns and len(header) < 60:
                header.append(text)
            if ("withdrawal" in low or "debit" in low) and ("deposit" in low or "credit" in low) and "date" in low:
                for w in ln:
                    t = w["text"].lower()
                    if t.startswith("withdraw") or t.startswith("debit"):
                        col_x["dr"] = w["x1"]
                    elif t.startswith("deposit") or t.startswith("credit"):
                        col_x["cr"] = w["x1"]
                continue
            # amounts may carry a separate 'Dr'/'Cr' word after them ('10,58,091.09 Dr')
            joined = []
            for w in ln:
                if joined and w["text"].lower().rstrip(".") in ("dr", "cr") and MONEY.match(joined[-1]["text"]):
                    joined[-1] = {**joined[-1], "text": joined[-1]["text"] + " " + w["text"]}
                else:
                    joined.append(w)
            nums = [w for w in joined if MONEY.match(w["text"])]
            if "openingbalance" in low or "balanceb/f" in low or "broughtforward" in low:
                if nums:
                    opening = money(nums[-1]["text"])
                continue                                   # the opening balance is not a transaction
            # the date may come after a bank reference ('M890548 30 Nov 2026 ...', IndusInd)
            d, dwords = None, []
            for k in range(min(4, len(joined))):
                for span in (1, 3):
                    ws = joined[k:k + span]
                    if len(ws) == span and (dd := pdate(" ".join(w["text"] for w in ws))):
                        d, dwords = dd, ws
                        break
                if d:
                    break
            if d and nums:
                drop = set(map(id, nums)) | set(map(id, dwords))
                narr = " ".join(w["text"] for w in joined if id(w) not in drop and not pdate(w["text"].strip("'")))
                if len(nums) >= 3:                         # Debit / Credit / Balance columns all printed
                    dr, cr = abs(money(nums[-3]["text"])), abs(money(nums[-2]["text"]))
                    cur = {"date": d, "narration": narr, "ref": "", "amount": dr or cr, "x": 0.0,
                           "balance": money(nums[-1]["text"]), "debit": 0.0, "credit": 0.0,
                           "side": "cr" if cr and not dr else "dr"}
                else:
                    amt_words = nums[-2:] if len(nums) >= 2 else nums
                    bal = money(amt_words[-1]["text"]) if len(amt_words) == 2 else None
                    aw = amt_words[0]
                    cur = {"date": d, "narration": narr, "ref": "", "amount": abs(money(aw["text"])), "x": aw["x1"],
                           "balance": bal, "debit": 0.0, "credit": 0.0}
                if cur["amount"]:
                    txns.append(cur)
            elif cur is not None and not nums and len(text) < 120 and not low.startswith(("page", "statement")):
                cur["narration"] += " " + text
    prev = opening
    for t in txns:
        a = t["amount"]
        if t.get("side"):
            is_cr = t.pop("side") == "cr"
        elif prev is not None and t["balance"] is not None and abs(abs(prev - t["balance"]) - a) < 0.05:
            is_cr = t["balance"] > prev
        elif col_x.get("dr") and col_x.get("cr"):
            is_cr = abs(t["x"] - col_x["cr"]) < abs(t["x"] - col_x["dr"])
        else:
            is_cr = " cr" in (" " + t["narration"].lower()[:10])
        t["credit" if is_cr else "debit"] = round(a, 2)
        prev = t["balance"]
        t.pop("amount")
        t.pop("x")
    if not txns:
        raise StatementError("No transactions were found in this PDF.")
    return {"lines": txns, "header_text": " ".join(header), "opening": opening}


# ------------------------------------------------------------------ one call for any file
def read_statement(path: str, password: str = "") -> dict:
    """{lines, accounts (numbers seen in the header), opening, closing, period (first, last)}"""
    p = path.lower()
    if p.endswith((".xlsx", ".xlsm", ".xls")):
        res = from_rows(_excel_rows(path))
    elif p.endswith((".csv", ".txt")):
        res = from_rows(_csv_rows(path))
    elif p.endswith((".htm", ".html")):
        res = from_rows(_html_rows(path))
    elif p.endswith(".pdf"):
        res = read_pdf(path, password)
    else:
        raise StatementError("Use the bank statement as Excel (.xls / .xlsx), CSV or PDF.")
    lines = res["lines"]
    if not lines:
        raise StatementError("The file has no transactions.")
    # statements newest-first are turned round (oldest first), keeping same-day order
    if len(lines) > 1 and lines[0]["date"] > lines[-1]["date"]:
        lines.reverse()
    for ln in lines:
        ln["narration"] = s(ln["narration"])
        if not ln.get("ref"):
            m = UTR.search(ln["narration"].upper().replace(" ", ""))
            ln["ref"] = m.group(0) if m else ""
    opening = res.get("opening")
    first = lines[0]
    if opening is None and first.get("balance") is not None:
        opening = round(first["balance"] - first["credit"] + first["debit"], 2)
    closing = next((ln["balance"] for ln in reversed(lines) if ln.get("balance") is not None), None)
    # running-balance check: a line whose amount does not explain the balance change is marked
    prev = opening
    for ln in lines:
        ln["balance_ok"] = True
        if prev is not None and ln.get("balance") is not None:
            ln["balance_ok"] = abs(round(prev + ln["credit"] - ln["debit"], 2) - ln["balance"]) < 0.05
        prev = ln["balance"] if ln.get("balance") is not None else (None if prev is None else
                                                                     round(prev + ln["credit"] - ln["debit"], 2))
    return {"lines": lines, "accounts": account_numbers(res.get("header_text", "")), "opening": opening,
            "closing": closing, "period": (lines[0]["date"], lines[-1]["date"])}
