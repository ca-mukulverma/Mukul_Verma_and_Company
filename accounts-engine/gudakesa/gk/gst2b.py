"""GST additions (docs/AUTOMATION_PLAN.md §4-G): purchases vs GSTR-2B, Desk bills vs Tally sales, RCM check,
3B working with ITC taken only from 2B-matched bills.

GSTR-2B file: the JSON downloaded from the GST portal (Returns > GSTR-2B > Download JSON), or its Excel (B2B sheet).
"""
from __future__ import annotations

import collections
import datetime as dt
import json
import re

from .billing import s


def _num(v) -> float:
    try:
        return round(float(str(v).replace(",", "")), 2)
    except (TypeError, ValueError):
        return 0.0


def _date(v) -> dt.date | None:
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    for f in ("%d-%m-%Y", "%d/%m/%Y", "%Y-%m-%d", "%d-%b-%Y", "%d-%b-%y"):
        try:
            return dt.datetime.strptime(str(v).strip(), f).date()
        except ValueError:
            pass
    return None


def inv_key(no: str) -> str:
    """'INV/2026-27/0045' and 'inv 45' must match: letters+digits only, leading zeros of the last number dropped."""
    t = re.sub(r"[^A-Z0-9]", "", (no or "").upper())
    m = re.search(r"(\d+)$", t)
    return (t[:m.start()] + str(int(m.group(1)))) if m else t


def last_number(no: str) -> str:
    m = re.search(r"(\d+)\D*$", no or "")
    return str(int(m.group(1))) if m else ""


def parse_2b(path: str) -> list[dict]:
    """[{gstin, supplier, inv_no, date, taxable, igst, cgst, sgst, cess, itc_ok, kind}] - B2B invoices and CDNs."""
    rows = []
    if path.lower().endswith(".json"):
        data = json.load(open(path, encoding="utf-8"))
        doc = (data.get("data") or data).get("docdata") or {}
        for kind in ("b2b", "b2ba", "cdnr", "cdnra"):
            for sup in doc.get(kind, []) or []:
                for inv in sup.get("inv", []) or sup.get("nt", []) or []:
                    sign = -1 if kind.startswith("cdn") and (inv.get("typ") or inv.get("ntty")) == "C" else 1
                    rows.append({"gstin": (sup.get("ctin") or "").upper(), "supplier": sup.get("trdnm") or "",
                                 "inv_no": inv.get("inum") or inv.get("ntnum") or "", "date": _date(inv.get("dt")),
                                 "taxable": sign * _num(inv.get("txval")), "igst": sign * _num(inv.get("igst")),
                                 "cgst": sign * _num(inv.get("cgst")), "sgst": sign * _num(inv.get("sgst")),
                                 "cess": sign * _num(inv.get("cess")),
                                 "itc_ok": (inv.get("itcavl") or "Y").upper() != "N", "kind": kind.upper(),
                                 "rcm": (inv.get("rev") or "N").upper() == "Y"})
        return rows
    from openpyxl import load_workbook
    wb = load_workbook(path, data_only=True, read_only=True)
    ws = next((w for w in wb.worksheets if w.title.strip().upper().startswith("B2B")), wb.worksheets[0])
    data = [list(r) for r in ws.iter_rows(values_only=True)]
    hi = next(i for i, r in enumerate(data) if any("gstin" in str(c or "").lower() for c in r))
    head = [" ".join(str(c or "").lower() for c in col) for col in zip(*data[hi:hi + 2])]

    def ci(*keys):
        return next((i for i, h in enumerate(head) if all(k in h for k in keys)), None)
    ig, isup, ino, idt, itx = ci("gstin"), ci("trade"), ci("invoice", "number"), ci("invoice", "date"), ci("taxable")
    iig, icg, isg, ice, iav = ci("integrated"), ci("central"), ci("state"), ci("cess"), ci("itc", "avail")
    for r in data[hi + 2:]:
        if ig is None or not r[ig] or not re.match(r"^\d{2}[A-Z]{5}", str(r[ig]).strip().upper()):
            continue
        rows.append({"gstin": str(r[ig]).strip().upper(), "supplier": s(r[isup]) if isup is not None else "",
                     "inv_no": s(r[ino]), "date": _date(r[idt]) if idt is not None else None,
                     "taxable": _num(r[itx]), "igst": _num(r[iig]) if iig is not None else 0,
                     "cgst": _num(r[icg]) if icg is not None else 0, "sgst": _num(r[isg]) if isg is not None else 0,
                     "cess": _num(r[ice]) if ice is not None else 0,
                     "itc_ok": (s(r[iav]).upper() != "NO") if iav is not None else True, "kind": "B2B", "rcm": False})
    return rows


def book_purchases(tables: dict, masters: dict, d1: dt.date, d2: dt.date) -> list[dict]:
    """Purchases / expenses with input GST in Tally: [{date, voucher, party, gstin, inv_no, taxable, igst, cgst, sgst}]."""
    gstin_of = {l.get("NAME", "").strip(): (l.get("GSTREG_GSTIN") or l.get("PARTYGSTIN") or "").upper()
                for l in masters.get("LEDGER", [])}
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)
    out = []
    for v in tables.get("Vouchers", []):
        d = v.get("DATE", "")
        if not (d1.strftime("%Y%m%d") <= d <= d2.strftime("%Y%m%d")):
            continue
        ls = lines.get(v["VCH_KEY"], [])
        tax = collections.Counter()
        taxable = 0.0
        party = v.get("PARTYLEDGERNAME", "")
        for le in ls:
            n = (le.get("LEDGERNAME") or "").upper()
            amt = float(le.get("DR") or 0) - float(le.get("CR") or 0)
            if ("INPUT" in n or "ITC" in n) and "RCM" not in n:
                for h in ("IGST", "CGST", "SGST"):
                    if h in n:
                        tax[h] += amt
            elif amt > 0 and not any(w in n for w in ("GST", "TDS", "ROUND")):
                taxable += amt
            if amt < 0 and not party:
                party = le.get("LEDGERNAME", "")
        if not any(abs(x) > 0.005 for x in tax.values()):
            continue
        exp = [le for le in ls if float(le.get("DR") or 0) - float(le.get("CR") or 0) > 0 and not any(
            w in (le.get("LEDGERNAME") or "").upper() for w in ("GST", "TDS", "ROUND"))]
        main = max(exp, key=lambda le: float(le.get("DR") or 0) - float(le.get("CR") or 0)) if exp else {}
        out.append({"exp_ledger": (main.get("LEDGERNAME") or "").strip(), "date": dt.datetime.strptime(d, "%Y%m%d").date(),
                    "voucher": f"{v.get('VOUCHERTYPENAME', '')} {v.get('VOUCHERNUMBER', '')}", "party": party,
                    "gstin": (v.get("PARTYGSTIN") or gstin_of.get(party, "")).upper(),
                    "inv_no": v.get("REFERENCE") or v.get("SUPPLIERINVOICENO") or v.get("VOUCHERNUMBER", ""),
                    "taxable": round(taxable, 2), "igst": round(tax["IGST"], 2), "cgst": round(tax["CGST"], 2),
                    "sgst": round(tax["SGST"], 2)})
    return out


def match(books: list[dict], b2b: list[dict], tol: float = 2.0) -> list[dict]:
    """[{status, ...}] status: MATCHED / VALUE DIFFERENCE / IN BOOKS NOT IN 2B / IN 2B NOT IN BOOKS / ITC NOT AVAILABLE."""
    left = list(b2b)
    out = []

    def tax(r):
        return r["igst"] + r["cgst"] + r["sgst"]
    for b in books:
        cand = [r for r in left if r["gstin"] == b["gstin"] and inv_key(r["inv_no"]) == inv_key(b["inv_no"])]
        if not cand:   # same supplier, same last number or same tax: invoice typed differently
            cand = [r for r in left if r["gstin"] == b["gstin"] and (
                last_number(r["inv_no"]) == last_number(b["inv_no"]) or abs(tax(r) - tax(b)) <= tol)]
        if cand:
            r = cand[0]
            left.remove(r)
            diff = round(tax(r) - tax(b), 2)
            status = ("ITC NOT AVAILABLE (2B says no)" if not r["itc_ok"] else
                      "MATCHED" if abs(diff) <= tol and abs(r["taxable"] - b["taxable"]) <= max(tol, 0.01 * b["taxable"])
                      else "VALUE DIFFERENCE")
            out.append({**b, "status": status, "b2b_inv": r["inv_no"], "b2b_tax": round(tax(r), 2),
                        "book_tax": round(tax(b), 2), "diff": diff, "itc_ok": r["itc_ok"], "b2b": r})
        else:
            out.append({**b, "status": "IN BOOKS, NOT IN 2B - ITC at risk", "b2b_inv": "", "b2b_tax": 0,
                        "book_tax": round(tax(b), 2), "diff": -round(tax(b), 2), "itc_ok": False, "b2b": None})
    for r in left:
        out.append({"date": r["date"], "voucher": "", "party": r["supplier"], "gstin": r["gstin"], "inv_no": "",
                    "taxable": r["taxable"], "igst": r["igst"], "cgst": r["cgst"], "sgst": r["sgst"],
                    "status": "IN 2B, NOT IN BOOKS - bill missing", "b2b_inv": r["inv_no"], "b2b_tax": round(tax(r), 2),
                    "book_tax": 0, "diff": round(tax(r), 2), "itc_ok": r["itc_ok"], "b2b": r})
    return out


def desk_vs_tally(invoices: list[dict], tally_numbers: dict[str, str], d1: dt.date, d2: dt.date) -> list[list]:
    """Bills in Tally not made through the Desk, and Desk bills not in Tally - check before GSTR-1."""
    desk = {i["number"] for i in invoices if d1.isoformat() <= (i["date"] or "") <= d2.isoformat()}
    tally = set(tally_numbers)
    return ([[n, "in Tally, not made through the Desk"] for n in sorted(tally - desk)] +
            [[n, "made in the Desk, NOT in Tally"] for n in sorted(desk - tally)])


def rcm_check(purchases: list[dict], d1: dt.date, d2: dt.date) -> list[list]:
    out = []
    for p in purchases:
        if not p.get("rcm") or not p.get("inv_date") or not (d1.isoformat() <= p["inv_date"] <= d2.isoformat()):
            continue
        res = p.get("tally_result") or ""
        if p.get("status") != "POSTED":
            out.append([p["inv_no"], p["vendor"], "import not posted yet"])
        elif "RCM journal posted" not in res:
            out.append([p["inv_no"], p["vendor"], f"RCM journal missing: {res}"])
    return out


def threeb(gst_summary: dict, matched: list[dict]) -> dict:
    """3B working: output tax from the GST working; ITC only from 2B-matched bills with ITC available; RCM in cash."""
    itc = {h: round(sum(r[h.lower()] for r in matched if r["status"] == "MATCHED"), 2) for h in ("IGST", "CGST", "SGST")}
    liab = {"IGST": gst_summary["igst"], "CGST": gst_summary["cgst"], "SGST": gst_summary["sgst"]}
    cr = dict(itc)
    cr["IGST"] += gst_summary.get("rcm_tax", 0)        # RCM paid in cash is claimed back as ITC
    for src, order in (("IGST", ("IGST", "CGST", "SGST")), ("CGST", ("CGST", "IGST")), ("SGST", ("SGST", "IGST"))):
        for head in order:
            use = min(cr[src], liab[head])
            liab[head] -= use
            cr[src] -= use
    return {"output": {k: round(gst_summary[k.lower()], 2) for k in ("IGST", "CGST", "SGST")}, "itc_2b": itc,
            "rcm_cash": round(gst_summary.get("rcm_tax", 0), 2), "cash": {k: round(v, 2) for k, v in liab.items()},
            "carry": {k: round(v, 2) for k, v in cr.items()},
            "not_claimed": round(sum(r["book_tax"] for r in matched if r["status"] != "MATCHED" and r["voucher"]), 2)}


def write_excel(path: str, st: dict, d1: dt.date, d2: dt.date, matched, dvt, rcm, tb) -> str:
    from .xl import Book
    bk = Book(f"{st.get('Company Name')} - GSTR-2B match and 3B", f"{d1:%d-%m-%Y} to {d2:%d-%m-%Y}")
    order = {"IN BOOKS": 0, "IN 2B": 1, "VALUE": 2, "ITC NOT": 3, "MATCHED": 4}
    rows = sorted(matched, key=lambda r: next((v for k, v in order.items() if r["status"].startswith(k)), 9))
    bk.sheet("2B match", ["Status", "Date", "Voucher", "Supplier", "GSTIN", "Invoice (books)", "Invoice (2B)",
                          "Taxable", "Tax in books", "Tax in 2B", "Difference"],
             [[r["status"], r["date"], r["voucher"], r["party"], r["gstin"], r["inv_no"], r["b2b_inv"], r["taxable"],
               r["book_tax"], r["b2b_tax"], r["diff"]] for r in rows],
             [34, 11, 16, 34, 17, 16, 16, 13, 12, 12, 12], (7, 8, 9, 10), total_cols=(7, 8, 9))
    bk.kv("3B working", [("#Output tax (from GST working)", ""), *[(k, v) for k, v in tb["output"].items()],
                         ("#ITC from 2B-matched bills only", ""), *[(k, v) for k, v in tb["itc_2b"].items()],
                         ("ITC in books NOT claimed (not matched)", tb["not_claimed"]),
                         ("#Pay in cash", ""), *[(k, v) for k, v in tb["cash"].items()],
                         ("RCM IGST (always cash)", tb["rcm_cash"]),
                         ("#Credit carried forward", ""), *[(k, v) for k, v in tb["carry"].items()]],
          note="Check on the portal before filing. ITC is claimed only for bills in 2B with ITC available.")
    bk.sheet("Desk bills vs Tally", ["Invoice", "Problem"], dvt, [20, 50])
    bk.sheet("RCM check", ["Invoice", "Vendor", "Problem"], rcm, [20, 30, 60])
    return bk.save(path)


# ------------------------------------------------------------------ 1.4.0: enter a bill found only in 2B
def gstin_ledgers(masters: dict) -> dict[str, str]:
    """{GSTIN: ledger name} from Tally's ledger masters."""
    out = {}
    for l in masters.get("LEDGER", []):
        g = (l.get("GSTREG_GSTIN") or l.get("PARTYGSTIN") or "").strip().upper()
        if g and l.get("NAME"):
            out.setdefault(g, l["NAME"].strip())
    return out


def purchase_xml(row: dict, st: dict, party: str, expense_ledger: str, date: dt.date) -> str:
    """Purchase voucher for a supplier's bill that is in GSTR-2B but not in the books: Cr supplier (New Ref = the
    supplier's invoice number), Dr expense / purchase ledger (value before GST), Dr input IGST / CGST / SGST."""
    from .tally import tdate, x
    taxable, igst, cgst, sgst = (round(float(row.get(k) or 0), 2) for k in ("taxable", "igst", "cgst", "sgst"))
    total = round(taxable + igst + cgst + sgst, 2)
    vt = st.get("2B Voucher Type") or "Purchase"
    inv_no = row.get("inv_no") or ""
    narr = (f"Supplier bill {inv_no} dt {row.get('date') or ''} of {row.get('supplier') or party} - entered from "
            f"GSTR-2B (Gudakesa Desk)")
    debit = [(expense_ledger, taxable), (st.get("Ledger Input IGST"), igst), (st.get("Ledger Input CGST"), cgst),
             (st.get("Ledger Input SGST"), sgst)]
    lines = "".join(f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(led)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>"
                    f"<AMOUNT>{-a:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>" for led, a in debit if a)
    return (f'<VOUCHER VCHTYPE="{x(vt)}" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(date)}</DATE><EFFECTIVEDATE>{tdate(date)}</EFFECTIVEDATE>"
            f"<REFERENCE>{x(inv_no)}</REFERENCE>"
            + (f"<REFERENCEDATE>{tdate(row['_date'])}</REFERENCEDATE>" if row.get("_date") else "")
            + f"<VOUCHERTYPENAME>{x(vt)}</VOUCHERTYPENAME><PARTYLEDGERNAME>{x(party)}</PARTYLEDGERNAME>"
            f"<PARTYNAME>{x(party)}</PARTYNAME><PARTYGSTIN>{x(row.get('gstin') or '')}</PARTYGSTIN>"
            f"<NARRATION>{x(narr)}</NARRATION><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(party)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
            f"<AMOUNT>{total:.2f}</AMOUNT><BILLALLOCATIONS.LIST><NAME>{x(inv_no)}</NAME><BILLTYPE>New Ref</BILLTYPE>"
            f"<AMOUNT>{total:.2f}</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>{lines}</VOUCHER>")


def detect_input_ledgers(names: set[str] | list[str], st: dict) -> dict[str, str]:
    """Input IGST / CGST / SGST ledgers taken from Tally's own ledger list (MV, 28-Nov-2026: not typed by hand).
    The Settings name is kept when Tally has it; otherwise the Tally ledger whose name says input / ITC and the tax
    head (never an RCM one), preferring the 18% / 9% ledger."""
    names = list(names)
    out = {}
    for head, rate in (("IGST", "18"), ("CGST", "9"), ("SGST", "9")):
        cur = (st.get(f"Ledger Input {head}") or "").strip()
        if cur and cur in names:
            out[head] = cur
            continue
        cands = []
        for n in names:
            up = re.sub(r"\s+", "", n.upper())
            if head in up and ("INPUT" in up or "ITC" in up) and "RCM" not in up and "REVERSE" not in up:
                cands.append(n)
        cands.sort(key=lambda n: (rate not in n, len(n), n))
        out[head] = cands[0] if cands else ""
    return out
