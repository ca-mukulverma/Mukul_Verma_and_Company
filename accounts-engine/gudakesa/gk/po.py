"""Purchase orders: reading a PO PDF, POs billed in parts (instalments / schedule / as and when), and the
'already billed in Tally' check. Pure logic here - database and Tally calls are in services.py."""
from __future__ import annotations

import calendar
import datetime as dt
import re

OWN_GSTIN = "08AALCG7394K1ZT"

KINDS = {"ONE": "One bill", "INSTALMENTS": "Equal instalments", "SCHEDULE": "Fixed schedule",
         "OPEN": "As and when (up to PO value)"}
FREQ_MONTHS = {"Monthly": 1, "Quarterly": 3, "Half-yearly": 6, "Yearly": 12}


def norm(po: str) -> str:
    """PO numbers are compared without spaces / case / dashes-vs-slashes, so 'SMS/2026/74774 ' = 'sms/2026/74774'."""
    return re.sub(r"[\s\-_/\\.:#]", "", (po or "").upper())


def add_months(d: dt.date, n: int) -> dt.date:
    y, m = divmod(d.month - 1 + n, 12)
    y, m = d.year + y, m + 1
    return dt.date(y, m, min(d.day, calendar.monthrange(y, m)[1]))


def instalments(value: float, n: int, first: dt.date, freq: str) -> list[tuple[dt.date, float]]:
    """Equal parts; the last part takes the paise difference so the parts add up to the PO value exactly."""
    n = max(1, int(n or 1))
    step = FREQ_MONTHS.get(freq or "Monthly", 1)
    part = round((value or 0) / n, 2)
    out = [(add_months(first, i * step), part) for i in range(n)]
    out[-1] = (out[-1][0], round((value or 0) - part * (n - 1), 2))
    return out


def status(po: dict, schedule: list[dict], bills: list[dict], today: dt.date) -> dict:
    """Where a PO stands. bills = sales already made on this PO [{number, date, taxable}]."""
    value = float(po.get("value") or 0)
    billed = round(sum(float(b.get("taxable") or 0) for b in bills), 2)
    done = len(bills)
    kind = po.get("kind") or "ONE"
    planned = len(schedule) if kind in ("INSTALMENTS", "SCHEDULE") else (1 if kind == "ONE" else None)
    left_value = round(value - billed, 2) if value else None
    nxt = None
    if kind in ("INSTALMENTS", "SCHEDULE") and done < len(schedule):
        nxt = schedule[done]
    elif kind == "ONE" and not done:
        nxt = {"due": po.get("first_bill") or po.get("po_date"), "amount": value}
    elif kind == "OPEN" and (left_value or 0) > 0.5:
        nxt = {"due": None, "amount": left_value}
    due = None
    if nxt and nxt.get("due"):
        try:
            due = dt.date.fromisoformat(str(nxt["due"])[:10])
        except ValueError:
            due = None
    if left_value is not None and left_value < -0.5:
        state = "OVER-BILLED"
    elif (planned is not None and done >= planned) or (left_value is not None and abs(left_value) <= 0.5 and value):
        state = "COMPLETE"
    elif due and due < today:
        state = "OVERDUE"
    elif due and (due - today).days <= 7:
        state = "DUE SOON"
    else:
        state = "OPEN"
    return {"billed": billed, "bills_done": done, "bills_planned": planned,
            "bills_left": (planned - done) if planned is not None else None,
            "value_left": left_value, "next_due": due, "next_amount": (nxt or {}).get("amount"), "state": state}


# ------------------------------------------------------------------ reading a PO
_NUM = r"[0-9][0-9,]*(?:\.[0-9]{1,2})?"
_MON = {m.lower(): i for i, m in enumerate(calendar.month_abbr) if m}


def money(t: str) -> float | None:
    try:
        return float(t.replace(",", ""))
    except (TypeError, ValueError):
        return None


def parse_date(t: str) -> dt.date | None:
    t = (t or "").strip().replace("‐", "-")
    m = re.search(r"(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})", t)
    if m:
        d, mo, y = (int(g) for g in m.groups())
        y = y + 2000 if y < 100 else y
        try:
            return dt.date(y, mo, d)
        except ValueError:
            return None
    m = re.search(r"(\d{1,2})(?:st|nd|rd|th)?[\s\-./]*([A-Za-z]{3})[A-Za-z]*[\s\-./,]*(\d{2,4})", t)
    if m and m.group(2).lower() in _MON:
        y = int(m.group(3))
        y = y + 2000 if y < 100 else y
        try:
            return dt.date(y, _MON[m.group(2).lower()], int(m.group(1)))
        except ValueError:
            return None
    m = re.search(r"([A-Za-z]{3})[A-Za-z]*\s+(\d{1,2}),?\s+(\d{4})", t)
    if m and m.group(1).lower() in _MON:
        try:
            return dt.date(int(m.group(3)), _MON[m.group(1).lower()], int(m.group(2)))
        except ValueError:
            return None
    return None


PO_PATTERNS = [
    r"Purchase\s*Order\s*(?:No|Number|#)\s*\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.]{3,})",
    r"PURCHASE ORDER NO\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_.]{3,})",
    r"P\.?O\.?\s*(?:No|Number|#)\s*\.?\s*[:\-]*\s*([A-Z0-9][A-Z0-9/\-_.‐]{3,})",
    r"PO NO\.?\s+PO DATE\s*\n\s*([A-Z0-9][A-Z0-9/\-_.]{3,})",                  # heading line, value below
    r"Order\s*No\.?\s*[:\-]\s*([A-Z0-9][A-Z0-9/\-_.]{3,})",
]
DATE_PATTERNS = [
    r"P\.?O\.?\s*Date\s*[:\-.]*\s*([0-9A-Za-z][0-9A-Za-z/\-.‐ ,]{5,14})",
    r"PO NO\.?\s+PO DATE\s*\n\s*\S+\s+([A-Za-z]{3}[a-z]* \d{1,2},? \d{4})",
    r"Dated\s*[:\-.]*\s*([0-9A-Za-z][0-9A-Za-z/\-.‐ ,]{5,14})",
    r"(?:^|\s)Date\s*[:\-.]+\s*([0-9A-Za-z][0-9A-Za-z/\-.‐ ,]{5,14})",
]
TAXABLE_PATTERNS = [
    r"Sub\s*-?\s*Total[^0-9\n]*(" + _NUM + ")",
    r"TOTAL TAXABLE AMOUNT[^0-9]*?(" + _NUM + ")",
    r"Grand Total[^0-9\n]*\n?\s*Total\s+(" + _NUM + ")",
    r"^\s*Total\s+(" + _NUM + r")\.?\s*$",
]
TOTAL_PATTERNS = [
    r"Grand Total[^0-9\n]*(" + _NUM + ")",
    r"Total Value\s*\(Inclusive of GST\)[^0-9\n]*(" + _NUM + ")",
    r"Total Value\s*:\s*(" + _NUM + ")",
    r"(?:^|\s)Total\s*(?:₹|Rs\.?|INR)?\s*(" + _NUM + r")\s*$",
]


def read_po_text(text: str, customers: list[dict] | None = None) -> dict:
    """Best-effort reading of any PO layout. Returns what was found plus 'missing' (what staff must fill in) and
    'notes'. Never guesses silently: every value comes from the PO text or is left blank."""
    t = (text or "").replace("：", ":").replace("，", ",").replace("‐", "-")    # OCR / Unicode look-alikes
    out: dict = {"po_no": "", "po_date": None, "customer": "", "gstin": "", "taxable": None, "total": None,
                 "description": "", "period": "", "pay_terms": "", "credit_days": None, "missing": [], "notes": []}
    for pat in PO_PATTERNS:
        for m in re.finditer(pat, t, re.I | re.M):
            cand = m.group(1).strip().rstrip(".,;")
            if re.search(r"\d", cand):                       # a PO number always has digits
                out["po_no"] = cand
                break
        if out["po_no"]:
            break
    for pat in DATE_PATTERNS:
        for m in re.finditer(pat, t, re.I | re.M):
            d = parse_date(m.group(1))
            if d:
                out["po_date"] = d
                break
        if out["po_date"]:
            break
    gstins = [g for g in re.findall(r"\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b", t) if g != OWN_GSTIN]
    if gstins:
        out["gstin"] = max(set(gstins), key=gstins.count)
    if customers:
        by_gstin = {(c.get("gstin") or "").upper(): c for c in customers if c.get("gstin")}
        c = by_gstin.get(out["gstin"])
        if c:
            out["customer"] = c["ledger"]
        else:
            low = t.lower()
            hits = [c for c in customers if len(c.get("ledger") or "") > 5
                    and re.sub(r"\s+(private|pvt\.?|limited|ltd\.?)\b.*", "", c["ledger"].lower()) in low]
            if len(hits) == 1:
                out["customer"] = hits[0]["ledger"]
                out["notes"].append("customer found by name (GSTIN not matched) - check")
    for pat in TAXABLE_PATTERNS:
        m = re.search(pat, t, re.I | re.M)
        if m and (money(m.group(1)) or 0) >= 100:
            out["taxable"] = money(m.group(1))
            break
    for pat in TOTAL_PATTERNS:
        vals = [money(v) for v in re.findall(pat, t, re.I | re.M)]
        vals = [v for v in vals if v]
        if vals:
            out["total"] = max(vals)
            break
    if out["taxable"] and out["total"] and out["taxable"] > out["total"]:
        out["taxable"], out["total"] = out["total"], out["taxable"]
    nums = sorted({n for n in (money(v) for v in re.findall(_NUM, t)) if n and n >= 100})
    pairs = [(a, b) for a in nums for b in nums if b > a and abs(a * 1.18 - b) <= 2]
    if not out["taxable"] and pairs:
        out["taxable"], out["total"] = max(pairs)                 # the main (largest) line
        if len({a for a, _ in pairs}) > 1:
            out["notes"].append("PO has several amounts (credit / discount lines?) - check the value before GST")
    elif out["taxable"] and out["total"] and out["taxable"] >= out["total"]:
        # value 'before GST' equals the total: if the PO also shows value x with x + 18% = total, x is the value
        match = sorted((abs(a * 1.18 - out["total"]), a) for a, b in pairs if abs(b - out["total"]) <= 2)
        if match:
            out["taxable"] = match[0][1]                      # the value whose 18% fits the total best
    if not out["taxable"] and out["total"]:
        guess = round(out["total"] / 1.18, 2)
        nums = {money(v) for v in re.findall(_NUM, t)}
        near = [n for n in nums if n and abs(n - guess) <= 1]
        if near:
            out["taxable"] = near[0]
            out["notes"].append("value before GST worked out from the total at 18% - check")
    if "23ARJPG0127E1ZH" in t:
        out["notes"].append("PO shows GSTIN 23ARJPG0127E1ZH = Gudakesa Technologies (proprietorship), not the "
                            "Pvt Ltd - check which company must bill")
    m = re.search(r"(?:Duration|Billing period|Subscription period|Period)\s*[:\-]?\s*([^\n]{6,70})", t, re.I)
    if m:
        out["period"] = _strip_amounts(m.group(1))
    out["description"] = _items_block(t)
    out["pay_terms"], out["credit_days"] = payment_terms(t)
    if out["pay_terms"] and out["credit_days"] is None:
        out["notes"].append(f"payment terms '{out['pay_terms']}' - fill the credit days")
    if re.search(r"\bUSD\b|\$\s*\d", t) and not re.search(r"₹|\bRs\.?|\bINR\b", t):
        out["notes"].append("amounts look like US dollars - check the rupee value")
    for k, label in (("po_no", "PO number"), ("po_date", "PO date"), ("customer", "customer"),
                     ("taxable", "value before GST")):
        if not out[k]:
            out["missing"].append(label)
    return out


TERMS_HEAD = (r"(?:payment\s*terms?|terms\s*of\s*payment|mode\s*/\s*terms\s*of\s*payment|credit\s*(?:period|terms|days)"
              r"|payment\s*(?:due|within|condition))")
WORD_DAYS = {"seven": 7, "fifteen": 15, "thirty": 30, "forty five": 45, "forty-five": 45, "sixty": 60, "ninety": 90}


def terms_days(text: str) -> int | None:
    """Days of credit in payment-terms words: 'Net 45' -> 45, '30 days from invoice' -> 30, '100% advance' -> 0,
    'Immediate' -> 0. None when the words give no number (staff fill it)."""
    t = (text or "").lower()
    for w, n in WORD_DAYS.items():
        t = t.replace(w + " days", f"{n} days")
    m = re.search(r"\bnet\s*[-:]?\s*(\d{1,3})\b", t) or re.search(r"(\d{1,3})\s*(?:\(\w+\)\s*)?days?\b", t)
    if m:
        return int(m.group(1))
    if re.search(r"\b(advance|immediate|on receipt|upon receipt|on delivery|due on receipt)\b", t):
        return 0
    return None


def payment_terms(t: str) -> tuple[str, int | None]:
    """(the PO's payment-terms words, days) - from a 'Payment Terms' heading, or a 'within NN days' sentence.
    The words are kept short enough to print on the bill."""
    lines = (t or "").splitlines()
    for i, l in enumerate(lines):
        m = re.search(TERMS_HEAD + r"\s*[:\-–.]*\s*(.*)$", l, re.I)
        if not m:
            continue
        words = m.group(1).strip(" :-–.")
        if len(words) < 3 and i + 1 < len(lines):           # heading alone on its line: the value is below
            words = lines[i + 1].strip(" :-–.")
        words = re.sub(r"\s+", " ", words)[:90]
        if words and not re.fullmatch(r"[\d,.\s]+", words):
            return words, terms_days(words)
    m = re.search(r"([^\n.]{0,40}\bwithin\s+\d{1,3}\s*days[^\n.]{0,50})", t, re.I)
    if m and re.search(r"pay|invoice|bill", m.group(1), re.I):
        words = re.sub(r"\s+", " ", m.group(1)).strip()
        return words[:90], terms_days(words)
    return "", None


def _items_block(t: str) -> str:
    """Lines between the item heading (Description / Particulars / Item) and the sub-total - a starting point for
    the bill description. Staff shorten / correct it before saving."""
    lines = t.splitlines()
    start = next((i for i, l in enumerate(lines)
                  if re.search(r"particulars|description|item\s*&|product", l, re.I)), None)
    if start is None:
        return ""
    block = []
    for l in lines[start + 1:start + 25]:
        if re.search(r"sub\s*-?\s*total|^\s*total\b|gst\s*:|igst|cgst|amount in words|terms|\bonly\b\.?\s*[\d,.]*\s*$"
                     r"|licensee details|authori[sz]ed|^\s*for\s+[A-Z]", l, re.I):
            break
        if re.search(r"password|passwd|\blogin\b|\bpwd\b|otp", l, re.I):      # never copy credentials into a bill
            continue
        cut = _strip_amounts(l)
        if cut != l.strip():                                          # an item row: amounts were at the end
            cut = re.sub(r"^\d{1,2}\s+", "", cut)                     # so a leading number is the serial no.
        if cut and not re.fullmatch(r"[\d,.\s%-]+", cut):
            block.append(cut)
    return "\n".join(block[:10])


def _strip_amounts(l: str) -> str:
    """Drop the qty / rate / amount columns at the end of a PO line (also minus amounts of credit lines), but never
    a date ('Apr 22, 2027 1 2254.2 220912' keeps 'Apr 22, 2027')."""
    keep = 0
    mon = r"(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*"
    for m in re.finditer(mon + r"\.? \d{1,2},? \d{4}|\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|"
                         r"\d{1,2}(?:st|nd|rd|th)? " + mon + r" \d{4}", l):
        keep = m.end()
    head, tail = l[:keep], l[keep:]
    return (head + re.sub(r"(\s+-?" + _NUM + r"){2,}\s*$", "", tail)).strip()


def _lines_from_words(words: list[dict]) -> str:
    rows: list[list[dict]] = []
    for w in sorted(words, key=lambda w: (w["top"], w["x0"])):
        if rows and abs(rows[-1][0]["top"] - w["top"]) <= 6:
            rows[-1].append(w)
        else:
            rows.append([w])
    return "\n".join(" ".join(w["text"] for w in sorted(r, key=lambda w: w["x0"])) for r in rows)


def file_text(path: str, progress=None) -> tuple[str, bool]:
    """Text of a PO: PDF text if it has any, otherwise OCR (scanned PDF or a WhatsApp screenshot / photo).
    Returns (text, used_ocr)."""
    low = path.lower()
    if low.endswith((".png", ".jpg", ".jpeg", ".webp", ".bmp")):
        import numpy as np
        from PIL import Image
        from .bank import _ocr_engine
        if progress:
            progress("Reading the picture (OCR) ...")
        res, _ = _ocr_engine()(np.array(Image.open(path).convert("RGB")))
        words = []
        for box, text, _c in res or []:
            words.append({"text": text, "x0": min(p[0] for p in box), "top": min(p[1] for p in box) / 4})
        return _lines_from_words(words), True
    import pdfplumber
    with pdfplumber.open(path) as pdf:
        n = min(len(pdf.pages), 4)
        text = "\n".join((p.extract_text() or "") for p in pdf.pages[:n])
    if len(text.strip()) >= 40:
        return text, False
    from .bank import ocr_words
    parts = []
    for i in range(n):
        if progress:
            progress(f"Scanned PO - reading page {i + 1} of {n} (OCR) ...")
        parts.append(_lines_from_words(ocr_words(path, i)))
    return "\n".join(parts), True
