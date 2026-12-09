"""Bank statements: read Excel / CSV / PDF (incl. password-protected HDFC PDFs), suggest the Tally entry for
every line (customer receipts matched to open bills, rules for payments), and build the Tally voucher XML."""
from __future__ import annotations

import csv
import datetime as dt
import hashlib
import itertools
import re

from .billing import inr, s
from .tally import tdate, x

DATE_FMTS = ("%d/%m/%y", "%d/%m/%Y", "%d-%m-%Y", "%d-%m-%y", "%Y-%m-%d", "%d-%b-%Y", "%d-%b-%y", "%d %b %Y",
             "%b %d, %Y", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%d %B %Y")
MONEY = re.compile(r"^-?\(?[\d,]+\.\d{2}\)?(?:\s*(?:Cr|Dr))?$", re.I)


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
    if v is None or v == "":
        return 0.0
    if isinstance(v, (int, float)):
        return float(v)
    t = str(v).replace("−", "-").replace(",", "").replace("INR", "").replace("₹", "").strip()
    neg = t.startswith("(") and t.endswith(")")
    t = t.strip("()")
    m = re.search(r"-?\d+(?:\.\d+)?", t)
    if not m:
        return 0.0
    val = float(m.group())
    return -abs(val) if neg else val


# ------------------------------------------------------------------ table readers
def _from_rows(rows: list[list]) -> list[dict]:
    """Find the header row and map columns. Works for HDFC/ICICI/IDFC/SBI exports and simple CSVs."""
    def norm(c):
        return re.sub(r"[^a-z]", "", str(c or "").lower())
    hdr_i, cols = None, {}
    for i, r in enumerate(rows[:80]):
        n = [norm(c) for c in r]
        if any(c in ("date", "txndate", "transactiondate", "valuedate", "postdate") for c in n) and \
                any(("narration" in c or "particular" in c or "description" in c or "remark" in c) for c in n):
            hdr_i = i
            for j, c in enumerate(n):
                if "date" in c and "value" not in c and "date" not in cols:
                    cols["date"] = j
                elif ("narration" in c or "particular" in c or "description" in c or "remark" in c) \
                        and "narr" not in cols:
                    cols["narr"] = j
                elif ("chq" in c or "ref" in c or "cheque" in c) and "ref" not in cols:
                    cols["ref"] = j
                elif ("withdraw" in c or c in ("debit", "debitamount", "dr", "debitamt")) and "dr" not in cols:
                    cols["dr"] = j
                elif ("deposit" in c or c in ("credit", "creditamount", "cr", "creditamt")) and "cr" not in cols:
                    cols["cr"] = j
                elif "balance" in c and "bal" not in cols:
                    cols["bal"] = j
                elif c.startswith("amount") and "amt" not in cols:
                    cols["amt"] = j
            if "date" in cols:
                cols.setdefault("date", 0)
            break
    if hdr_i is None:
        raise ValueError("Could not find the header row (Date / Narration / Withdrawal / Deposit) in this file.")
    out, last = [], None
    for r in rows[hdr_i + 1:]:
        r = list(r) + [None] * 10
        d = pdate(r[cols["date"]])
        narr = s(r[cols.get("narr", 1)])
        if not d:
            if last is not None and narr and not any(r[cols[k]] for k in ("dr", "cr", "amt") if k in cols):
                last["narration"] += " " + narr          # wrapped narration line
            continue
        if narr.lower().startswith(("starting balance", "opening balance", "closing balance", "ending balance")):
            continue
        if "amt" in cols and "dr" not in cols:
            a = money(r[cols["amt"]])
            dr, cr = (abs(a), 0.0) if a < 0 else (0.0, a)
        else:
            dr, cr = abs(money(r[cols["dr"]])) if "dr" in cols else 0.0, abs(money(r[cols["cr"]])) if "cr" in cols else 0.0
        if not dr and not cr:
            continue
        last = {"date": d, "narration": narr, "ref": s(r[cols["ref"]]) if "ref" in cols else "",
                "debit": round(dr, 2), "credit": round(cr, 2),
                "balance": money(r[cols["bal"]]) if "bal" in cols else None}
        out.append(last)
    return out


def read_excel(path: str) -> list[dict]:
    if path.lower().endswith(".xls"):
        import xlrd
        sh = xlrd.open_workbook(path).sheet_by_index(0)
        rows = []
        for i in range(sh.nrows):
            row = []
            for j in range(sh.ncols):
                c = sh.cell(i, j)
                if c.ctype == xlrd.XL_CELL_DATE:
                    row.append(xlrd.xldate_as_datetime(c.value, 0))
                else:
                    row.append(c.value)
            rows.append(row)
    else:
        from openpyxl import load_workbook
        ws = load_workbook(path, data_only=True, read_only=True).worksheets[0]
        rows = [list(r) for r in ws.iter_rows(values_only=True)]
    return _from_rows(rows)


def read_csv(path: str) -> list[dict]:
    with open(path, encoding="utf-8-sig", errors="replace", newline="") as f:
        return _from_rows([r for r in csv.reader(f)])


_OCR = None


def _ocr_engine():
    global _OCR
    if _OCR is None:
        from rapidocr_onnxruntime import RapidOCR
        _OCR = RapidOCR()
    return _OCR


def ocr_words(path: str, page_no: int, password: str = "", dpi: int = 300) -> list[dict]:
    """Scanned page -> words with positions in PDF points (same shape as pdfplumber's extract_words)."""
    import numpy as np
    import pypdfium2 as pdfium
    doc = pdfium.PdfDocument(path, password=password or None)
    scale = dpi / 72
    img = doc[page_no].render(scale=scale).to_pil().convert("RGB")
    doc.close()
    res, _ = _ocr_engine()(np.array(img))
    words = []
    for box, text, conf in res or []:
        xs = [p[0] for p in box]
        ys = [p[1] for p in box]
        x0, x1, top = min(xs) / scale, max(xs) / scale, min(ys) / scale
        parts = text.split()
        total = sum(len(p) for p in parts) + max(len(parts) - 1, 0) or 1
        pos = 0
        for p in parts:                                  # spread the segment width over its words
            if re.fullmatch(r"[\dOoIl,.()-]+", p) and re.search(r"\d", p):
                p = p.replace("O", "0").replace("o", "0").replace("I", "1").replace("l", "1")
                if p.count(".") > 1:                     # 400.000.00 -> 400,000.00
                    head, tail = p.rsplit(".", 1)
                    p = head.replace(".", ",") + "." + tail
            wx0 = x0 + (x1 - x0) * pos / total
            pos += len(p) + 1
            wx1 = x0 + (x1 - x0) * min(pos - 1, total) / total
            words.append({"text": p, "x0": wx0, "x1": wx1, "top": top})
    return words


def read_pdf(path: str, password: str = "", progress=None) -> list[dict]:
    import pdfplumber
    try:
        pdf = pdfplumber.open(path, password=password or None)
        pages = pdf.pages
    except Exception as e:
        raise ValueError("This PDF is password protected. Put the password in Bank Accounts "
                         "(HDFC uses the Customer ID)." if "password" in str(e).lower() or "encrypt" in str(e).lower()
                         else f"Could not open PDF: {e}") from e
    txns, cur = [], None
    col_x = {}
    opening = None
    scanned = 0
    for pno, pg in enumerate(pages):
        cur = None                                   # never carry page headers into the last narration
        words = pg.extract_words(keep_blank_chars=False, use_text_flow=False, x_tolerance=1.5)
        if len(words) < 5:                           # scanned image page -> read it with OCR
            if progress:
                progress(f"Reading scanned page {pno + 1} of {len(pages)} (OCR) ...")
            try:
                words = ocr_words(path, pno, password)
                scanned += 1
            except ImportError:
                raise ValueError("This PDF is a scanned image and the OCR part is not installed.")
        if not words:
            continue
        lines = []
        for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
            if lines and abs(lines[-1][0]["top"] - w["top"]) < 4:
                lines[-1].append(w)
            else:
                lines.append([w])
        lines = [sorted(l, key=lambda w: w["x0"]) for l in lines]
        for ln in lines:
            text = " ".join(w["text"] for w in ln)
            low = text.lower().replace(" ", "")
            if ("withdrawal" in low or "debit" in low) and ("deposit" in low or "credit" in low) and "date" in low:
                for w in ln:
                    t = w["text"].lower()
                    if t.startswith("withdraw") or t.startswith("debit"):
                        col_x["dr"] = w["x1"]
                    elif t.startswith("deposit") or t.startswith("credit"):
                        col_x["cr"] = w["x1"]
                    elif "balance" in t:
                        col_x["bal"] = w["x1"]
                continue
            if "openingbalance" in low:
                nums = [w for w in ln if MONEY.match(w["text"])]
                if nums:
                    opening = money(nums[-1]["text"])
            d = pdate(ln[0]["text"])
            if d is None and len(ln) > 2:
                d = pdate(" ".join(w["text"] for w in ln[:3]))
            nums = [w for w in ln[1:] if MONEY.match(w["text"])]
            if d and nums:
                amt_words = nums[-2:] if len(nums) >= 2 else nums
                bal = money(amt_words[-1]["text"]) if len(amt_words) == 2 else None
                aw = amt_words[0]
                narr = " ".join(w["text"] for w in ln[1:] if w not in nums and not pdate(w["text"]))
                cur = {"date": d, "narration": narr, "ref": "", "amount": money(aw["text"]), "x": aw["x1"],
                       "balance": bal, "debit": 0.0, "credit": 0.0}
                txns.append(cur)
            elif cur is not None and not nums and len(text) < 120 and not low.startswith(("page", "statement")):
                cur["narration"] += " " + text
    # decide debit / credit: by running balance first, by column position otherwise
    prev = opening
    for t in txns:
        a = abs(t["amount"])
        if prev is not None and t["balance"] is not None and abs(abs(prev - t["balance"]) - a) < 0.05:
            is_cr = t["balance"] > prev
        elif col_x.get("dr") and col_x.get("cr"):
            is_cr = abs(t["x"] - col_x["cr"]) < abs(t["x"] - col_x["dr"])
        else:
            is_cr = "cr" in t["narration"].lower()[:8]
        t["credit" if is_cr else "debit"] = round(a, 2)
        prev = t["balance"] if t["balance"] is not None else None
        for k in ("amount", "x"):
            t.pop(k, None)
        refs = [w for w in t["narration"].split() if re.fullmatch(r"[A-Z0-9]{12,22}", w) and re.search(r"\d{6}", w)]
        t["ref"] = refs[0] if refs else ""
    if not txns:
        raise ValueError("No transactions found in this PDF" + (" (scanned pages were read by OCR but no dated "
                         "lines with amounts were found - check it is a statement)" if scanned else "."))
    # running-balance check: flag any line whose amount does not explain the balance change
    prev = None
    for t in txns:
        if prev is not None and t["balance"] is not None and \
                abs(round(prev + t["credit"] - t["debit"], 2) - t["balance"]) > 0.05:
            t["narration"] = "[CHECK AMOUNT] " + t["narration"]
        prev = t["balance"] if t["balance"] is not None else None
    if scanned:
        for t in txns:
            t["narration"] = "[OCR] " + t["narration"]
    return txns


def read_statement(path: str, password: str = "", progress=None) -> list[dict]:
    p = path.lower()
    if p.endswith((".xlsx", ".xlsm", ".xls")):
        return read_excel(path)
    if p.endswith((".csv", ".txt")):
        return read_csv(path)
    if p.endswith(".pdf"):
        return read_pdf(path, password, progress)
    raise ValueError("Use the Excel (.xls/.xlsx), CSV or PDF statement.")


def line_hash(account_id: int, r: dict) -> str:
    key = f"{account_id}|{r['date']}|{squash(r['narration'])[:60]}|{r['debit']:.2f}|{r['credit']:.2f}|{r.get('balance')}"
    return hashlib.sha1(key.encode()).hexdigest()


# ------------------------------------------------------------------ suggestions
STOP = {"PRIVATE", "LIMITED", "PVT", "LTD", "INDIA", "THE", "AND", "COMPANY", "CO", "LLP", "INC", "SERVICES",
        "SOLUTIONS", "TECHNOLOGIES", "TECHNOLOGY", "SOFTWARE", "SYSTEMS", "INFOTECH", "M/S", "OF", "&"}


def squash(t: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", (t or "").upper())


def name_keys(name: str) -> list[str]:
    words = [w for w in re.split(r"[^A-Za-z0-9]+", (name or "").upper()) if w]
    core = [w for w in words if w not in STOP and len(w) >= 3]
    keys = []
    if len(core) >= 2:
        keys.append(core[0] + core[1])
    if core and len(core[0]) >= 5:
        keys.append(core[0])
    if len(words) >= 2:
        keys.append(words[0] + words[1])
    return [k for k in dict.fromkeys(keys) if len(k) >= 5]


OWN = ("GUDAKESATECHNOLOGIESPRIVATELIMITED", "GUDAKESATECHNOLOGIESPVTLTD", "GUDAKESATECHNOLOGIES",
       "GUDAKESATECHNOLOGIE", "GUDAKESATECHNOLOG", "GUDAKESATECH", "GUDAKESA")


def find_party(narr: str, names: list[str]) -> str | None:
    sq = squash(narr)
    for o in OWN:                       # our own name in the narration must not match a customer
        sq = sq.replace(o, "|")
    best, best_len = None, 0
    for n in names:
        for k in name_keys(n):
            if k in sq and len(k) > best_len:
                best, best_len = n, len(k)
    return best


def suggest(line: dict, customers: list[dict], open_bills: list[dict], rules: list[dict],
            creditors: list[str]) -> dict:
    """Returns vch_type, ledger, bill_ref, confidence, note."""
    narr = line["narration"]
    sq = squash(narr)
    money_in = line["credit"] > 0
    amt = line["credit"] or line["debit"]
    def by_rule():
        for r in rules:
            kw = squash(r["keyword"])
            if kw and kw in sq and (r["direction"] in ("ANY", None, "") or (r["direction"] == "IN") == money_in):
                vt = r["vch_type"] if r["vch_type"] in ("Contra", "Journal") else ("Receipt" if money_in else "Payment")
                return {"vch_type": vt, "ledger": r["ledger"], "bill_ref": "", "confidence": "Rule",
                        "note": r.get("note") or f"rule: {r['keyword']}"}
        return None
    if not money_in:
        hit = by_rule()
        if hit:
            return hit
    if money_in:
        cust = find_party(narr, [c["ledger"] for c in customers] + [c["print_name"] for c in customers
                                                                   if c.get("print_name")])
        if cust:
            led = next((c["ledger"] for c in customers if cust in (c["ledger"], c.get("print_name"))), cust)
            bills = [b for b in open_bills if b["party"] == led and b["pending"] > 0.5]
            # one bill: net of TDS, or full
            for b in bills:
                for exp, how in ((b["expected"], "net of TDS"), (b["pending"], "full")):
                    if abs(exp - amt) <= 1.0:
                        return {"vch_type": "Receipt", "ledger": led, "bill_ref": b["bill"], "confidence": "High",
                                "note": f"matches {b['bill']} ({how})"}
            # two or three bills together
            for k in (2, 3):
                for combo in itertools.combinations(bills[:12], k):
                    if abs(sum(b["expected"] for b in combo) - amt) <= 1.0 * k:
                        return {"vch_type": "Receipt", "ledger": led, "bill_ref": ";".join(b["bill"] for b in combo),
                                "confidence": "High", "note": f"matches {k} bills (net of TDS)"}
            return {"vch_type": "Receipt", "ledger": led, "bill_ref": "", "confidence": "Medium",
                    "note": f"customer found; no bill of Rs {inr(amt)} - goes On Account"}
        hit = by_rule()
        if hit:
            return hit
        # no name: amount match across all bills
        hits = [b for b in open_bills if abs(b["expected"] - amt) <= 1.0 or abs(b["pending"] - amt) <= 1.0]
        if len(hits) == 1:
            b = hits[0]
            return {"vch_type": "Receipt", "ledger": b["party"], "bill_ref": b["bill"], "confidence": "Medium",
                    "note": f"amount matches {b['bill']} of {b['party']} - check name"}
    else:
        v = find_party(narr, creditors)
        if v:
            return {"vch_type": "Payment", "ledger": v, "bill_ref": "", "confidence": "Medium",
                    "note": "vendor name found in narration"}
    return {"vch_type": "Receipt" if money_in else "Payment", "ledger": "", "bill_ref": "", "confidence": "",
            "note": "choose the ledger"}


# ------------------------------------------------------------------ Tally voucher
def voucher_xml(line: dict, bank_ledger: str, billwise: bool, bill_amounts: list[tuple[str, float]] | None = None
                ) -> str:
    """Receipt / Payment / Contra. bill_amounts = [(bill, amount)] for Agst Ref; rest On Account."""
    d = line["date"] if isinstance(line["date"], dt.date) else dt.date.fromisoformat(line["date"])
    vt = line["vch_type"]
    amt = round(line["credit"] or line["debit"], 2)
    money_in = line["credit"] > 0
    narr = f"{line['narration']} {('Ref ' + line['ref']) if line.get('ref') else ''}".strip()[:240]
    # party side amount sign: money in -> party credit (+); money out -> party debit (-)
    p_amt = amt if money_in else -amt
    bills = ""
    if billwise:
        allocs = list(bill_amounts or [])
        used = round(sum(a for _, a in allocs), 2)
        for bill, a in allocs:
            sgn = a if money_in else -a
            bills += (f"<BILLALLOCATIONS.LIST><NAME>{x(bill)}</NAME><BILLTYPE>Agst Ref</BILLTYPE>"
                      f"<AMOUNT>{sgn:.2f}</AMOUNT></BILLALLOCATIONS.LIST>")
        rest = round(amt - used, 2)
        if rest > 0.004:
            sgn = rest if money_in else -rest
            bills += (f"<BILLALLOCATIONS.LIST><NAME>On Account</NAME><BILLTYPE>On Account</BILLTYPE>"
                      f"<AMOUNT>{sgn:.2f}</AMOUNT></BILLALLOCATIONS.LIST>")
    bank_alloc = (f"<BANKALLOCATIONS.LIST><DATE>{tdate(d)}</DATE><INSTRUMENTDATE>{tdate(d)}</INSTRUMENTDATE>"
                  f"<BANKERSDATE>{tdate(d)}</BANKERSDATE><TRANSACTIONTYPE>Others</TRANSACTIONTYPE>"
                  f"<INSTRUMENTNUMBER>{x(line.get('ref') or '')}</INSTRUMENTNUMBER>"
                  f"<AMOUNT>{-p_amt:.2f}</AMOUNT></BANKALLOCATIONS.LIST>")
    party = (f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(line['ledger'])}</LEDGERNAME>"
             f"<ISDEEMEDPOSITIVE>{'No' if money_in else 'Yes'}</ISDEEMEDPOSITIVE><AMOUNT>{p_amt:.2f}</AMOUNT>"
             f"{bills}</ALLLEDGERENTRIES.LIST>")
    bank = (f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(bank_ledger)}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>{'Yes' if money_in else 'No'}</ISDEEMEDPOSITIVE><AMOUNT>{-p_amt:.2f}</AMOUNT>"
            f"{bank_alloc}</ALLLEDGERENTRIES.LIST>")
    first, second = (bank, party) if money_in else (party, bank)
    return (f'<VOUCHER VCHTYPE="{x(vt)}" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(d)}</DATE><EFFECTIVEDATE>{tdate(d)}</EFFECTIVEDATE>"
            f"<VOUCHERTYPENAME>{x(vt)}</VOUCHERTYPENAME><NARRATION>{x(narr)}</NARRATION>"
            f"<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>{first}{second}</VOUCHER>")


# ------------------------------------------------------------------ split entries (one bank line -> several ledgers)
# A split is {"side": "Dr"|"Cr", "ledger": str, "amount": float > 0, "bill_ref": str (optional, ';' separated)}.
# The bank ledger is never in the splits: it is added by the voucher (Cr for money out, Dr for money in).
# Rule: money OUT  -> Dr total - Cr total = bank amount;  money IN -> Cr total - Dr total = bank amount.

def r2(v) -> float:
    return round(float(v or 0) + 1e-9, 2)


def splits_of(line: dict) -> list[dict]:
    import json
    try:
        return [s_ for s_ in json.loads(line.get("splits_json") or "[]") if s_.get("ledger") or s_.get("amount")]
    except ValueError:
        return []


def split_difference(line: dict, splits: list[dict]) -> float:
    """What is still to be allocated (0 = balanced). Positive = splits short of the bank amount."""
    amt = r2(line["credit"] or line["debit"])
    dr = sum(r2(s_["amount"]) for s_ in splits if s_.get("side") == "Dr")
    cr = sum(r2(s_["amount"]) for s_ in splits if s_.get("side") == "Cr")
    net = (cr - dr) if line["credit"] else (dr - cr)
    return r2(amt - net)


def check_splits(line: dict, splits: list[dict], bank_ledger: str = "", ledgers: set[str] | None = None
                 ) -> tuple[list[str], list[str]]:
    """Errors block posting; warnings are shown in yellow."""
    err, warn = [], []
    if not splits:
        err.append("no split lines")
    for i, s_ in enumerate(splits, 1):
        if s_.get("side") not in ("Dr", "Cr"):
            err.append(f"line {i}: choose Dr or Cr")
        if not (s_.get("ledger") or "").strip():
            err.append(f"line {i}: ledger missing")
        elif bank_ledger and s_["ledger"] == bank_ledger:
            err.append(f"line {i}: the bank ledger itself cannot be a split line")
        elif ledgers is not None and s_["ledger"] not in ledgers:
            err.append(f"line {i}: ledger '{s_['ledger']}' not in Tally")
        if r2(s_.get("amount")) <= 0:
            err.append(f"line {i}: amount must be more than zero")
    diff = split_difference(line, splits)
    if abs(diff) > 0.004:
        err.append(f"split lines are Rs {abs(diff):,.2f} {'LESS' if diff > 0 else 'MORE'} than the bank amount")
    names = [s_.get("ledger") for s_ in splits]
    if len(set(names)) < len(names):
        warn.append("the same ledger is used twice - fine if intended")
    return err, warn


def tds_split(net: float, money_in: bool, party: str, tds_ledger: str, rate_pct: float, bill_ref: str = "",
              rounding: str = "Rupee", gst_pct: float = 0) -> list[dict]:
    """Bank shows the NET amount; TDS was deducted.
    No GST on the bill:   gross = net / (1 - rate)                    (MV's rule)
    GST on the bill:      TDS is on the value before GST, so base = net / (1 + gst - rate), TDS = rate x base
    Payment (we deducted TDS): Dr party gross, Cr TDS payable.  Receipt (customer deducted): Cr party gross,
    Dr TDS receivable. TDS is rounded to the rupee by default; gross = net + TDS so the voucher always balances."""
    rate, gst = float(rate_pct) / 100, float(gst_pct or 0) / 100
    if not 0 < rate < 1:
        raise ValueError("TDS rate must be between 0 and 100 %")
    if net <= 0:
        raise ValueError("bank amount must be more than zero")
    tds = net * rate / (1 + gst - rate)
    tds = float(round(tds + 1e-9)) if (rounding or "Rupee").lower().startswith("rupee") else r2(tds)
    gross = r2(net + tds)
    if money_in:
        return [{"side": "Cr", "ledger": party, "amount": gross, "bill_ref": bill_ref},
                {"side": "Dr", "ledger": tds_ledger, "amount": tds, "bill_ref": ""}]
    return [{"side": "Dr", "ledger": party, "amount": gross, "bill_ref": bill_ref},
            {"side": "Cr", "ledger": tds_ledger, "amount": tds, "bill_ref": ""}]


GST_HEADS = ("IGST", "CGST", "SGST", "Cess", "RCM IGST", "Interest", "Late Fee")


def gst_challan_split(amounts: dict[str, float], st: dict) -> list[dict]:
    """GST paid by challan: Dr each tax / interest / late-fee ledger (names from Settings)."""
    key = {"IGST": "Ledger GST Pay IGST", "CGST": "Ledger GST Pay CGST", "SGST": "Ledger GST Pay SGST",
           "Cess": "Ledger GST Pay Cess", "RCM IGST": "Ledger GST Pay RCM IGST", "Interest": "Ledger GST Interest",
           "Late Fee": "Ledger GST Late Fee"}
    out = []
    for h in GST_HEADS:
        a = r2(amounts.get(h))
        if a > 0:
            led = (st.get(key[h]) or "").strip()
            if not led:
                raise ValueError(f"Set the ledger for GST {h} in Settings (\"{key[h]}\")")
            out.append({"side": "Dr", "ledger": led, "amount": a, "bill_ref": ""})
    return out


def split_voucher_xml(line: dict, bank_ledger: str, splits: list[dict], billwise: set[str],
                      bill_amounts: dict[int, list[tuple[str, float]]] | None = None) -> str:
    """Receipt / Payment with several ledgers. bill_amounts: split index -> [(bill, amount)] (rest On Account)."""
    d = line["date"] if isinstance(line["date"], dt.date) else dt.date.fromisoformat(line["date"])
    vt = line.get("vch_type") or ("Receipt" if line["credit"] else "Payment")
    amt = r2(line["credit"] or line["debit"])
    money_in = line["credit"] > 0
    narr = f"{line['narration']} {('Ref ' + line['ref']) if line.get('ref') else ''}".strip()[:240]
    bank_amt = -amt if money_in else amt          # Tally: debit negative
    bank = (f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(bank_ledger)}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>{'Yes' if money_in else 'No'}</ISDEEMEDPOSITIVE><AMOUNT>{bank_amt:.2f}</AMOUNT>"
            f"<BANKALLOCATIONS.LIST><DATE>{tdate(d)}</DATE><INSTRUMENTDATE>{tdate(d)}</INSTRUMENTDATE>"
            f"<BANKERSDATE>{tdate(d)}</BANKERSDATE><TRANSACTIONTYPE>Others</TRANSACTIONTYPE>"
            f"<INSTRUMENTNUMBER>{x(line.get('ref') or '')}</INSTRUMENTNUMBER>"
            f"<AMOUNT>{bank_amt:.2f}</AMOUNT></BANKALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>")
    rows = []
    for i, s_ in enumerate(splits):
        a = r2(s_["amount"])
        dr = s_["side"] == "Dr"
        val = -a if dr else a
        bills = ""
        if s_["ledger"] in billwise:
            used = 0.0
            for bill, ba in (bill_amounts or {}).get(i, []):
                bills += (f"<BILLALLOCATIONS.LIST><NAME>{x(bill)}</NAME><BILLTYPE>Agst Ref</BILLTYPE>"
                          f"<AMOUNT>{(-ba if dr else ba):.2f}</AMOUNT></BILLALLOCATIONS.LIST>")
                used = r2(used + ba)
            rest = r2(a - used)
            if rest > 0.004:
                bills += (f"<BILLALLOCATIONS.LIST><NAME>On Account</NAME><BILLTYPE>On Account</BILLTYPE>"
                          f"<AMOUNT>{(-rest if dr else rest):.2f}</AMOUNT></BILLALLOCATIONS.LIST>")
        rows.append((dr, f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(s_['ledger'])}</LEDGERNAME>"
                         f"<ISDEEMEDPOSITIVE>{'Yes' if dr else 'No'}</ISDEEMEDPOSITIVE><AMOUNT>{val:.2f}</AMOUNT>"
                         f"{bills}</ALLLEDGERENTRIES.LIST>"))
    # Tally lists debits first
    body = "".join(r for dr, r in rows if dr)
    body = (bank + body if money_in else body) + "".join(r for dr, r in rows if not dr) + ("" if money_in else bank)
    return (f'<VOUCHER VCHTYPE="{x(vt)}" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(d)}</DATE><EFFECTIVEDATE>{tdate(d)}</EFFECTIVEDATE>"
            f"<VOUCHERTYPENAME>{x(vt)}</VOUCHERTYPENAME><NARRATION>{x(narr)}</NARRATION>"
            f"<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>{body}</VOUCHER>")
