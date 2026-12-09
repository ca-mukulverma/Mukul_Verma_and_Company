"""GST working for a month or quarter, straight from Tally: GSTR-1 tables, GSTR-3B summary, ITC and RCM,
HSN summary, documents issued, and a list of problems to fix before filing."""
from __future__ import annotations

import collections
import datetime as dt
import re

from .billing import STATE_CODES, s
from .purchases import rcm_amount
from .xl import Book

INDIAN_STATES = set(STATE_CODES.values())


def ledger_groups(masters: dict) -> tuple[dict, callable]:
    gpar = {g.get("NAME"): g.get("PARENT", "") for g in masters.get("GROUP", [])}
    lpar = {l.get("NAME"): l.get("PARENT", "") for l in masters.get("LEDGER", [])}

    def chain(ledger: str) -> list[str]:
        out, p, seen = [], lpar.get(ledger, ""), set()
        while p and p not in seen and p != "Primary":
            out.append(p)
            seen.add(p)
            p = gpar.get(p, "")
        return out
    return lpar, chain


def amt(r) -> float:
    """credit minus debit of one ledger line"""
    return round(float(r.get("CR") or 0) - float(r.get("DR") or 0), 2)


def build(tables: dict, masters: dict, customers: list[dict], purchases: list[dict], st: dict,
          d1: dt.date, d2: dt.date) -> dict:
    lpar, chain = ledger_groups(masters)
    cust = {c["ledger"]: c for c in customers}
    lines = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        lines[le["VCH_KEY"]].append(le)

    def kind(led: str) -> str:
        ch = chain(led)
        u = led.upper()
        if "Sales Accounts" in ch:
            return "SALES"
        if "Duties & Taxes" in ch or "GST" in u:
            if u in (s(st.get("Ledger RCM Input IGST")).upper(), s(st.get("Ledger RCM Output IGST")).upper()):
                return "RCM"
            for h in ("IGST", "CGST", "SGST", "UTGST", "CESS"):
                if h in u:
                    return ("IN_" if ("INPUT" in u or "ITC" in u) else "OUT_") + h
        return ""

    out = {"b2b": [], "sez": [], "exp": [], "b2c": [], "cdn": [], "itc": [], "issues": [], "docs": [],
           "hsn": collections.defaultdict(lambda: [0, 0.0, 0.0, 0.0, 0.0, 0.0])}
    series = collections.defaultdict(list)
    cancelled = collections.defaultdict(int)
    for v in tables.get("Vouchers", []):
        d = v.get("DATE", "")
        if not (d1.strftime("%Y%m%d") <= d <= d2.strftime("%Y%m%d")) or v.get("ISOPTIONAL") == "Yes":
            continue
        vt = v.get("VOUCHERTYPENAME", "")
        no = v.get("VOUCHERNUMBER", "")
        date = dt.datetime.strptime(d, "%Y%m%d").date()
        ls = lines.get(v["VCH_KEY"], [])
        if vt == "Sales":
            series[re.sub(r"\d+$", "", no)].append(no)
            if v.get("ISCANCELLED") == "Yes":
                cancelled[re.sub(r"\d+$", "", no)] += 1
                continue
        tot = collections.Counter()
        hsn = ""
        for le in ls:
            k = kind(le.get("LEDGERNAME", ""))
            if k:
                tot[k] += amt(le)
            if k == "SALES" and le.get("GSTHSNNAME"):
                hsn = le["GSTHSNNAME"]
        party = v.get("PARTYLEDGERNAME", "")
        c = cust.get(party, {})
        gstin = (v.get("PARTYGSTIN") or c.get("gstin") or "").upper()
        pos = v.get("PLACEOFSUPPLY") or v.get("STATENAME") or ""
        if vt in ("Sales", "Credit Note", "Debit Note"):
            taxable = round(tot["SALES"], 2)              # credit notes come out negative
            igst, cgst, sgst = (round(tot[f"OUT_{h}"], 2) for h in ("IGST", "CGST", "SGST"))
            value = round(taxable + igst + cgst + sgst, 2)
            row = [date, no, party, gstin, pos, taxable, igst, cgst, sgst, value, hsn or s(st.get("SAC"))]
            supply = s(c.get("supply_type"))
            reg = v.get("GSTREGISTRATIONTYPE", "")
            if vt != "Sales":
                out["cdn"].append([vt] + row)
            elif supply == "SEZ-LUT" or "SEZ" in reg.upper():
                out["sez"].append(row + [s(st.get("LUT No"))])
                if igst or cgst or sgst:
                    out["issues"].append([no, party, "SEZ customer but GST charged - check LUT / supply type"])
            elif supply == "Export-LUT" or (pos and pos not in INDIAN_STATES) or reg == "Unknown":
                out["exp"].append(row + [s(st.get("LUT No"))])
            elif gstin:
                out["b2b"].append(row)
            else:
                out["b2c"].append(row)
            # checks
            if vt == "Sales" and taxable <= 0:
                out["issues"].append([no, party, "no taxable value found (sales ledger not under Sales Accounts?)"])
            if gstin and pos and gstin[:2] in STATE_CODES and STATE_CODES[gstin[:2]] != pos and \
                    supply not in ("SEZ-LUT", "Export-LUT"):
                out["issues"].append([no, party, f"place of supply '{pos}' differs from GSTIN state "
                                                 f"'{STATE_CODES[gstin[:2]]}' - check"])
            home = s(st.get("State"))
            if pos == home and igst:
                out["issues"].append([no, party, "IGST charged on an intra-state supply"])
            if pos and pos != home and (cgst or sgst):
                out["issues"].append([no, party, "CGST/SGST charged on an inter-state supply"])
            rate = float(st["_rule"]("GST.RATE.SERVICES", date))
            if taxable and abs((igst + cgst + sgst) - round(taxable * rate / 100, 2)) > 1 and \
                    supply not in ("SEZ-LUT", "Export-LUT") and pos in INDIAN_STATES:
                out["issues"].append([no, party, f"tax {igst + cgst + sgst:,.2f} is not {rate:g}% of {taxable:,.2f}"])
            if gstin and not re.match(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$", gstin):
                out["issues"].append([no, party, f"GSTIN '{gstin}' looks wrong"])
            hk = hsn or s(st.get("SAC"))
            h = out["hsn"][(hk, "B2B" if gstin else "B2C")]
            h[0] += 1
            h[1] += taxable
            h[2] += igst
            h[3] += cgst
            h[4] += sgst
            h[5] += value
        else:
            itc = {h: -round(tot[f"IN_{h}"], 2) for h in ("IGST", "CGST", "SGST")}
            if any(itc.values()):
                out["itc"].append([date, vt, no, party, itc["IGST"], itc["CGST"], itc["SGST"],
                                   v.get("NARRATION", "")[:80]])
    for pre, nos in series.items():
        nums = sorted(int(re.search(r"(\d+)$", n).group(1)) for n in nos if re.search(r"(\d+)$", n))
        if nums:
            missing = sorted(set(range(nums[0], nums[-1] + 1)) - set(nums))
            out["docs"].append([pre or "(no prefix)", f"{pre}{nums[0]:03d}", f"{pre}{nums[-1]:03d}", len(nos),
                                cancelled[pre], len(nos) - cancelled[pre]])
            if missing:
                out["issues"].append([pre, "", f"invoice numbers missing in Tally: {', '.join(map(str, missing[:20]))}"])
            dups = [n for n, k in collections.Counter(nos).items() if k > 1]
            if dups:
                out["issues"].append([pre, "", f"duplicate invoice numbers: {', '.join(dups)}"])
    # RCM from purchases booked through the app
    out["rcm"] = []
    for p in purchases:
        pd_ = dt.date.fromisoformat(p["inv_date"]) if p.get("inv_date") else None
        if pd_ and d1 <= pd_ <= d2 and p.get("rcm") and p.get("status") == "POSTED":
            tax = rcm_amount(p, st)
            out["rcm"].append([pd_, p["vendor"], p["inv_no"], p.get("currency"), p.get("fx_amount"), p.get("rate"),
                               p["inr_amount"], tax, p.get("end_customer") or ""])
            if p.get("billed_to_gstin") and p["billed_to_gstin"] != s(st.get("GSTIN")):
                out["issues"].append([p["inv_no"], p["vendor"], "import invoice not in the Pvt Ltd's GSTIN"])
    return out


def summary(w: dict) -> dict:
    def col(rows, i):
        return round(sum(r[i] or 0 for r in rows), 2)
    b = w["b2b"] + w["b2c"]
    cd = w["cdn"]
    s_ = {
        "taxable": col(b, 5) + col([r[1:] for r in cd], 5), "igst": col(b, 6) + col([r[1:] for r in cd], 6),
        "cgst": col(b, 7) + col([r[1:] for r in cd], 7), "sgst": col(b, 8) + col([r[1:] for r in cd], 8),
        "zero": col(w["sez"], 5) + col(w["exp"], 5),
        "rcm_value": col(w["rcm"], 6), "rcm_tax": col(w["rcm"], 7),
        "itc_igst": col(w["itc"], 4), "itc_cgst": col(w["itc"], 5), "itc_sgst": col(w["itc"], 6),
    }
    # set-off: IGST credit -> IGST, then CGST, then SGST; CGST credit -> CGST then IGST; SGST -> SGST then IGST
    liab = {"IGST": s_["igst"], "CGST": s_["cgst"], "SGST": s_["sgst"]}
    cr = {"IGST": s_["itc_igst"] + s_["rcm_tax"], "CGST": s_["itc_cgst"], "SGST": s_["itc_sgst"]}
    for src, order in (("IGST", ("IGST", "CGST", "SGST")), ("CGST", ("CGST", "IGST")), ("SGST", ("SGST", "IGST"))):
        for head in order:
            use = min(cr[src], liab[head])
            liab[head] -= use
            cr[src] -= use
    s_["cash"] = {k: round(v, 2) for k, v in liab.items()}
    s_["cash_rcm"] = s_["rcm_tax"]          # RCM tax must be paid in cash, not from credit
    s_["carry"] = {k: round(v, 2) for k, v in cr.items()}
    return s_


def write_excel(w: dict, path: str, st: dict, d1: dt.date, d2: dt.date) -> str:
    sm = summary(w)
    bk = Book(f"{st.get('Company Name')} - GST working", f"GSTIN {st.get('GSTIN')} | {d1:%d-%m-%Y} to {d2:%d-%m-%Y}")
    H = ["Date", "Invoice No", "Party", "GSTIN", "Place of supply", "Taxable", "IGST", "CGST", "SGST", "Invoice value",
         "HSN/SAC"]
    M = (5, 6, 7, 8, 9)
    bk.sheet("GSTR-1 B2B (4A)", H, w["b2b"], [11, 17, 40, 18, 15, 14, 12, 12, 12, 14, 10], M, total_cols=M)
    bk.sheet("GSTR-1 SEZ (6B)", H + ["LUT"], w["sez"], [11, 17, 40, 18, 15, 14, 12, 12, 12, 14, 10, 18], M,
             note="SEZ supplies under LUT - report in Table 6B (not B2B)", total_cols=M)
    bk.sheet("GSTR-1 Export (6A)", H + ["LUT"], w["exp"], [11, 17, 40, 18, 15, 14, 12, 12, 12, 14, 10, 18], M,
             total_cols=M)
    bk.sheet("GSTR-1 B2C (7)", H, w["b2c"], [11, 17, 40, 18, 15, 14, 12, 12, 12, 14, 10], M, total_cols=M)
    bk.sheet("GSTR-1 CDN (9B)", ["Type"] + H, w["cdn"], [12, 11, 17, 40, 18, 15, 14, 12, 12, 12, 14, 10],
             tuple(i + 1 for i in M), total_cols=tuple(i + 1 for i in M))
    hsn_rows = [[k[0], k[1], v[0], round((v[2] + v[3] + v[4]) / v[1] * 100, 2) if v[1] else 0, round(v[1], 2), round(v[2], 2), round(v[3], 2), round(v[4], 2), round(v[5], 2)]
                for k, v in sorted(w["hsn"].items())]
    bk.sheet("GSTR-1 HSN (12)", ["HSN/SAC", "B2B/B2C", "No. of lines", "Rate %", "Taxable", "IGST", "CGST", "SGST",
                                 "Total value"], hsn_rows, [12, 9, 10, 8, 15, 13, 13, 13, 15], (4, 5, 6, 7, 8),
             total_cols=(4, 5, 6, 7, 8))
    bk.sheet("GSTR-1 Docs (13)", ["Series", "From", "To", "Total", "Cancelled", "Net issued"], w["docs"],
             [18, 18, 18, 9, 10, 10])
    bk.sheet("ITC (4A5)", ["Date", "Voucher type", "No", "Party", "IGST", "CGST", "SGST", "Narration"], w["itc"],
             [11, 12, 14, 40, 13, 13, 13, 60], (4, 5, 6), total_cols=(4, 5, 6))
    bk.sheet("RCM import of services", ["Invoice date", "Vendor", "Invoice no", "Currency", "Foreign amount",
                                        "Rate", "INR value", "IGST (RCM)", "End customer"], w["rcm"],
             [11, 22, 18, 8, 14, 9, 15, 13, 30], (4, 6, 7),
             note="Report in 3B 3.1(d) and pay IGST in cash; same IGST is ITC in 4A(2) Import of services.",
             total_cols=(4, 6, 7))
    bk.sheet("Problems to fix", ["Invoice / series", "Party", "What is wrong"], w["issues"], [20, 40, 100])
    bk.kv("GSTR-3B summary", [
        ("# 3.1 Outward supplies", "Taxable", "IGST", "CGST", "SGST"),
        ("(a) Taxable supplies (B2B + B2C - credit notes)", sm["taxable"], sm["igst"], sm["cgst"], sm["sgst"]),
        ("(b) Zero rated - SEZ / export under LUT", sm["zero"], 0, 0, 0),
        ("(d) Inward supplies liable to reverse charge (import of services)", sm["rcm_value"], sm["rcm_tax"], 0, 0),
        ("# 4 Input tax credit", "", "IGST", "CGST", "SGST"),
        ("(A)(2) Import of services (RCM paid)", "", sm["rcm_tax"], 0, 0),
        ("(A)(5) All other ITC (from Tally input ledgers)", "", sm["itc_igst"], sm["itc_cgst"], sm["itc_sgst"]),
        ("# Payment", "", "IGST", "CGST", "SGST"),
        ("Tax payable in cash on outward supplies after set-off", "", sm["cash"]["IGST"], sm["cash"]["CGST"],
         sm["cash"]["SGST"]),
        ("RCM tax payable in cash (cannot use credit)", "", sm["cash_rcm"], 0, 0),
        ("Total cash payment", "", sm["cash"]["IGST"] + sm["cash_rcm"], sm["cash"]["CGST"], sm["cash"]["SGST"]),
        ("Credit carried forward", "", sm["carry"]["IGST"], sm["carry"]["CGST"], sm["carry"]["SGST"]),
        ("# Checks", "", "", "", ""),
        ("Problems listed in 'Problems to fix'", len(w["issues"]), "", "", ""),
    ], note="Working prepared by Gudakesa Desk from Tally. Check with the portal (GSTR-2B for ITC) before filing.")
    return bk.save(path)
