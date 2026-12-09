"""Licence purchases (Atlassian, Figma ...): read the vendor invoice PDF, book the purchase in Tally and the
reverse-charge IGST (import of services), and work out the margin on each deal."""
from __future__ import annotations

import datetime as dt
import re

from .bank import pdate
from .billing import inr, s
from .tally import tdate, x

PVT_GSTIN = "08AALCG7394K1ZT"
PROP_GSTIN = "23ARJPG0127E1ZH"


def _num(t: str) -> float:
    m = re.search(r"-?[\d,]+\.\d{2}", t or "")
    return float(m.group().replace(",", "")) if m else 0.0


def parse_invoice(path: str) -> dict:
    """Best-effort read of an Atlassian or Figma invoice. Staff check and correct on screen."""
    import pdfplumber
    with pdfplumber.open(path) as pdf:
        text = "\n".join((p.extract_text() or "") for p in pdf.pages)
    out = {"vendor": "", "inv_no": "", "inv_date": None, "currency": "USD", "fx_amount": 0.0, "po_no": "",
           "end_customer": "", "description": "", "billed_to_gstin": "", "warnings": []}
    g = re.findall(r"\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]", text.replace(" ", ""))
    if PROP_GSTIN in g:
        out["billed_to_gstin"] = PROP_GSTIN
        out["warnings"].append("Billed to the PROPRIETORSHIP (Gudakesa Technologies, MP). The Pvt Ltd cannot take "
                               "this as its own import - the proprietorship must invoice the Pvt Ltd.")
    elif PVT_GSTIN in g:
        out["billed_to_gstin"] = PVT_GSTIN
    if "Atlassian" in text:
        out["vendor"] = "Atlassian Pty Ltd"
        m = re.search(r"Invoice number:\s*([A-Z]{2}-[\d-]+)", text)
        out["inv_no"] = m.group(1) if m else ""
        m = re.search(r"Invoice date:\s*([A-Za-z]{3} \d{1,2}, \d{4})", text)
        out["inv_date"] = pdate(m.group(1)) if m else None
        m = re.search(r"PO Number:\s*(\S+)", text)
        out["po_no"] = m.group(1) if m else ""
        m = re.search(r"Invoice Total:\s*USD\s*([\d,]+\.\d{2})", text)
        out["fx_amount"] = _num(m.group(1)) if m else 0.0
        m = re.search(r"Licensed to:\s*\n?\s*([^\n]+)", text)
        out["end_customer"] = m.group(1).strip() if m else ""
        sites = sorted(set(re.findall(r"([a-z0-9-]+\.atlassian\.net)", text)))
        ents = sorted(set(re.findall(r"E-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}-[A-Z0-9]{3}", text)))
        prods = re.findall(r"^\s*\d+\s+([A-Z][A-Za-z ]+?)(?:,| Annual| Premium| Standard| Cloud)", text, re.M)
        out["description"] = "; ".join(filter(None, [", ".join(dict.fromkeys(p.strip() for p in prods if "Farrer" not in p)),
                                                     ("Sites: " + ", ".join(sites)) if sites else "",
                                                     ("Entitlements: " + ", ".join(ents)) if ents else ""]))
    elif "Figma" in text:
        out["vendor"] = "Figma, Inc."
        m = re.search(r"Invoice number\s+([A-Z0-9]+(?:[ -]\d{3,})?)", text)
        out["inv_no"] = m.group(1).replace(" ", "-") if m else ""
        m = re.search(r"Date of issue\s+([A-Za-z]+ \d{1,2}, \d{4})", text)
        out["inv_date"] = pdate(m.group(1)) if m else None
        if out["inv_date"] is None and m:
            try:
                out["inv_date"] = dt.datetime.strptime(m.group(1), "%B %d, %Y").date()
            except ValueError:
                pass
        m = re.search(r"Amount due\s+\$([\d,]+\.\d{2})", text)
        out["fx_amount"] = _num(m.group(1)) if m else 0.0
        m = re.search(r"Attn:\s*([^\n]+?)(?:\s{2,}|\n)", text)
        out["end_customer"] = m.group(1).strip() if m else ""
        out["description"] = "Figma Organization seats"
    else:
        out["warnings"].append("Vendor not recognised - fill the fields by hand.")
    if not out["fx_amount"]:
        out["warnings"].append("Total not found - type the USD amount.")
    return out


def purchase_xml(p: dict, st: dict) -> str:
    d = dt.date.fromisoformat(p["inv_date"])
    amt = round(float(p["inr_amount"]), 2)
    narr = (f"{p['vendor']} invoice {p['inv_no']} dt {d:%d-%m-%Y}: {p.get('currency') or 'USD'} "
            f"{float(p['fx_amount']):,.2f} @ {float(p['rate']):.4f}. End customer: {s(p.get('end_customer'))}. "
            f"PO {s(p.get('po_no'))}. {s(p.get('description'))[:150]}")
    return (f'<VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(d)}</DATE><EFFECTIVEDATE>{tdate(d)}</EFFECTIVEDATE><REFERENCE>{x(p['inv_no'])}</REFERENCE>"
            f"<REFERENCEDATE>{tdate(d)}</REFERENCEDATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>"
            f"<PARTYLEDGERNAME>{x(p['vendor_ledger'])}</PARTYLEDGERNAME><NARRATION>{x(narr)}</NARRATION>"
            f"<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(p['vendor_ledger'])}</LEDGERNAME><ISPARTYLEDGER>Yes</ISPARTYLEDGER>"
            f"<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>{amt:.2f}</AMOUNT>"
            f"<BILLALLOCATIONS.LIST><NAME>{x(p['inv_no'])}</NAME><BILLTYPE>New Ref</BILLTYPE>"
            f"<AMOUNT>{amt:.2f}</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(st['Ledger Purchase (Licences)'])}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>{-amt:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>")


def rcm_rate(p: dict, st: dict | None = None) -> float:
    """Rate saved on the purchase; if blank, the Rules table on the invoice date."""
    if p.get("igst_rate") not in (None, ""):
        return float(p["igst_rate"])
    if st and "_rule" in st:
        return float(st["_rule"]("GST.RCM.IMPORT_RATE", p.get("inv_date")))
    raise ValueError(f"IGST rate missing on purchase {p.get('inv_no')}")


def rcm_amount(p: dict, st: dict | None = None) -> float:
    return round(float(p["inr_amount"]) * rcm_rate(p, st) / 100, 2)


def rcm_xml(p: dict, st: dict) -> str:
    d = dt.date.fromisoformat(p["inv_date"])
    tax = rcm_amount(p, st)
    narr = (f"IGST under reverse charge (import of services) @ {rcm_rate(p, st):g}% on "
            f"{p['vendor']} invoice {p['inv_no']}, value Rs {inr(p['inr_amount'])}. Pay in cash in GSTR-3B 3.1(d); "
            f"ITC in 4A(2).")
    return (f'<VOUCHER VCHTYPE="Journal" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(d)}</DATE><EFFECTIVEDATE>{tdate(d)}</EFFECTIVEDATE><VOUCHERTYPENAME>Journal</VOUCHERTYPENAME>"
            f"<NARRATION>{x(narr)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(st['Ledger RCM Input IGST'])}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>{-tax:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(st['Ledger RCM Output IGST'])}</LEDGERNAME>"
            f"<ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>{tax:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>")


REQUIRED_LEDGERS = [  # (settings key or fixed name, parent group) - created in Tally on request
    ("Ledger RCM Input IGST", "Duties & Taxes"),
    ("Ledger RCM Output IGST", "Duties & Taxes"),
]
