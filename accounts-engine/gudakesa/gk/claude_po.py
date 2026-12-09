"""Reading a PO with Claude chat - no Claude API, no cost per PO (MV, 28-Nov-2026).

How it works (Billing → 'Read PO with Claude'):
  1. Staff choose the PO file. The Desk copies it to evidence\\, puts the INSTRUCTIONS below on the clipboard, opens
     Claude chat (claude.ai) in the browser and opens the folder with the PO selected.
  2. Staff drag the PO into the chat, paste (Ctrl+V) and press Enter. Claude reads every page and answers with ONE
     block of text in a fixed format (JSON).
  3. Staff click 'Copy' on Claude's answer and press 'Paste Claude's answer' in the Desk (or save Claude's answer as
     a .json file and load it). The Desk checks the answer (amounts add up, GSTIN valid, customer known, PO not
     billed before) and makes a DRAFT order, which staff check and approve as before.

Nothing is posted: the draft order goes through the same checks as any order.
"""
from __future__ import annotations

import datetime as dt
import json
import re

from . import po as PO
from .billing import gstin_ok

FORMAT = 2            # bump when the format below changes; older answers are still read

INSTRUCTIONS = """Please read the attached Purchase Order (PO) carefully - every page, every table, the small print.

WHO IS WHO: We are GUDAKESA TECHNOLOGIES PRIVATE LIMITED (GSTIN 08AALCG7394K1ZT, Jaipur) - the SUPPLIER /
VENDOR. The customer who ISSUED the PO is the BUYER. Our own name, GSTIN and address are NOT the buyer.

Reply with ONLY one JSON code block (no other words), exactly in this shape. If several POs are attached, reply with
a JSON list [ {...}, {...} ], one object per PO.

```json
{
  "gk_po_format": 2,
  "po_no": "the PO number exactly as printed",
  "po_date": "DD-MM-YYYY",
  "buyer_name": "", "buyer_gstin": "", "buyer_address": "", "buyer_state": "",
  "ship_to_name": "", "ship_to_address": "", "ship_to_state": "",
  "end_customer": "the end user / licensee if the PO names one, else blank",
  "currency": "INR",
  "items": [
    {"description": "product / service name\\nusers or seats\\nentitlement / licence / SEN numbers\\nsite or URL\\nsubscription period",
     "sac_hsn": "", "qty": 0, "unit_rate": 0, "amount_before_gst": 0,
     "period_from": "DD-MM-YYYY", "period_to": "DD-MM-YYYY"}
  ],
  "value_before_gst": 0,
  "gst_amount": 0,
  "total_with_gst": 0,
  "payment_terms_text": "the PO's own words, e.g. 'Net 45 days from invoice date'",
  "credit_days": null,
  "delivery_terms": "",
  "billing": {"kind": "ONE", "parts": 1, "frequency": "", "schedule": []},
  "tds_percent_mentioned": null,
  "notes": []
}
```

RULES
1. Every value must come from the PO. Never guess. If something is not in the PO, leave it "" or null and write
   what is missing in "notes".
2. Amounts: plain numbers, no commas, no currency sign (e.g. 220912.50). A credit / discount line is a negative
   amount. "value_before_gst" = sum of the items' "amount_before_gst".
3. "credit_days" = days allowed for payment counted from the invoice date: "Net 45" -> 45, "30 days from invoice"
   -> 30, "100% advance" or "immediate" -> 0. If the PO says nothing about payment, use null.
4. "billing.kind": "ONE" = one bill for the whole PO; "INSTALMENTS" = equal parts (fill "parts" and "frequency":
   Monthly / Quarterly / Half-yearly / Yearly); "SCHEDULE" = fixed dates and amounts (fill "schedule" as
   [{"due": "DD-MM-YYYY", "amount": 0}]); "OPEN" = billed as and when, up to the PO value.
5. Item "description": one line per fact (product, users, entitlement number, site, period). No prices in the
   description. NEVER copy passwords, logins or OTPs.
6. If amounts are in US dollars or any currency other than rupees, write it in "currency" and in "notes".
7. Dates always DD-MM-YYYY.
"""


class AnswerError(ValueError):
    pass


def _json_blocks(text: str) -> list:
    """The JSON in Claude's answer: inside ```json fences, or the first { ... } / [ ... ] in the text."""
    t = (text or "").strip().replace("“", '"').replace("”", '"')
    fences = re.findall(r"```(?:json)?\s*(.*?)```", t, re.S | re.I)
    cands = fences + [t]
    for c in cands:
        c = c.strip()
        start = min([i for i in (c.find("{"), c.find("[")) if i >= 0], default=-1)
        if start < 0:
            continue
        end = max(c.rfind("}"), c.rfind("]"))
        chunk = c[start:end + 1]
        chunk = re.sub(r",\s*([}\]])", r"\1", chunk)          # trailing commas
        try:
            data = json.loads(chunk)
        except ValueError:
            continue
        return data if isinstance(data, list) else [data]
    raise AnswerError("No answer in the right format was found. In Claude chat click 'Copy' under Claude's answer "
                      "(the whole answer), then try again.")


def _num(v) -> float | None:
    if v in (None, ""):
        return None
    try:
        return round(float(str(v).replace(",", "").replace("₹", "").replace("Rs.", "").strip()), 2)
    except ValueError:
        return None


def _date(v) -> dt.date | None:
    return PO.parse_date(str(v)) if v not in (None, "") else None


def read_answer(text: str, customers: list[dict]) -> list[dict]:
    """Claude's answer -> [{order fields..., 'notes': [...], 'missing': [...], 'billing': {...}}], checked."""
    out = []
    by_gstin = {(c.get("gstin") or "").upper(): c for c in customers if c.get("gstin")}
    for p in _json_blocks(text):
        if not isinstance(p, dict):
            continue
        notes = [str(n) for n in (p.get("notes") or []) if str(n).strip()]
        missing = []
        gstin = re.sub(r"\s", "", str(p.get("buyer_gstin") or "")).upper()
        if gstin == PO.OWN_GSTIN:
            notes.append("Claude gave OUR OWN GSTIN as the buyer - check the customer")
            gstin = ""
        if gstin and not gstin_ok(gstin):
            notes.append(f"buyer GSTIN {gstin} fails the checksum - check it on the PO")
        cust = by_gstin.get(gstin)
        if not cust and p.get("buyer_name"):
            name = str(p["buyer_name"]).lower()
            core = re.sub(r"\s+(private|pvt\.?|limited|ltd\.?)\b.*", "", name).strip()
            hits = [c for c in customers if core and len(core) > 4 and core in (c.get("ledger") or "").lower()]
            if len(hits) == 1:
                cust = hits[0]
                notes.append("customer found by name (GSTIN not matched) - check")
        if not cust:
            missing.append("customer")
            notes.append(f"customer not in Masters: {p.get('buyer_name') or '?'} {gstin}".strip())
        if gstin == "23ARJPG0127E1ZH":
            notes.append("PO is for Gudakesa Technologies (proprietorship), not the Pvt Ltd - check which company bills")
        items = []
        for it in p.get("items") or []:
            if not isinstance(it, dict):
                continue
            amt = _num(it.get("amount_before_gst"))
            desc = str(it.get("description") or "").strip()
            desc = "\n".join(l for l in desc.splitlines() if not re.search(r"password|passwd|\bpwd\b|\botp\b|login", l, re.I))
            pf, pt = _date(it.get("period_from")), _date(it.get("period_to"))
            if pf and pt and "period" not in desc.lower():
                desc += f"\nPeriod: {pf:%d %b %Y} to {pt:%d %b %Y}"
            if amt is None and not desc:
                continue
            items.append({"ledger": "", "amount": amt or 0, "description": desc.strip(),
                          "sac": str(it.get("sac_hsn") or "").strip()})
        value = _num(p.get("value_before_gst"))
        s_items = round(sum(i["amount"] for i in items), 2)
        if value is None and items:
            value = s_items
        if items and value is not None and abs(s_items - value) > 1:
            notes.append(f"items add up to {s_items:,.2f} but the PO value before GST is {value:,.2f} - check")
        total = _num(p.get("total_with_gst"))
        gst = _num(p.get("gst_amount"))
        if value and total and gst is not None and abs(value + gst - total) > 2:
            notes.append(f"value {value:,.2f} + GST {gst:,.2f} is not the total {total:,.2f} - check")
        if not items:
            items = [{"ledger": "", "amount": value or 0, "description": ""}]
            missing.append("items")
        cur = str(p.get("currency") or "INR").upper()
        if cur not in ("INR", "RS", "RUPEES", "₹", ""):
            notes.append(f"amounts are in {cur} - enter the rupee value")
        po_no = str(p.get("po_no") or "").strip()
        po_date = _date(p.get("po_date"))
        if not po_no:
            missing.append("PO number")
        if not po_date:
            missing.append("PO date")
        if not value:
            missing.append("value before GST")
        cd = p.get("credit_days")
        try:
            cd = int(float(cd)) if cd not in (None, "") else None
        except (TypeError, ValueError):
            cd = None
        terms = re.sub(r"\s+", " ", str(p.get("payment_terms_text") or "")).strip()[:90]
        if cd is None and terms:
            cd = PO.terms_days(terms)
        if terms and cd is None:
            notes.append(f"payment terms '{terms}' - fill the credit days")
        if p.get("tds_percent_mentioned") not in (None, ""):
            notes.append(f"PO mentions TDS {p['tds_percent_mentioned']}% - check the TDS on the bill")
        billing = p.get("billing") if isinstance(p.get("billing"), dict) else {}
        out.append({
            "customer": cust["ledger"] if cust else "", "gstin": gstin, "buyer_name": str(p.get("buyer_name") or ""),
            "po_no": po_no, "po_date": po_date, "taxable": value, "total": total,
            "consignee_name": str(p.get("ship_to_name") or "").strip()
            if (p.get("ship_to_name") or "").strip().lower() != str(p.get("buyer_name") or "").strip().lower() else "",
            "consignee_address": str(p.get("ship_to_address") or "").replace("\n", " | ").strip(),
            "consignee_state": str(p.get("ship_to_state") or "").strip(),
            "end_customer": str(p.get("end_customer") or "").strip(),
            "terms_delivery": str(p.get("delivery_terms") or "").strip()[:60] or "Immediate",
            "pay_terms": terms, "credit_days": cd, "items": items, "billing": billing,
            "notes": notes, "missing": missing})
        if not out[-1]["consignee_name"]:
            out[-1]["consignee_address"] = out[-1]["consignee_state"] = ""
    if not out:
        raise AnswerError("Claude's answer has no PO in it.")
    return out
