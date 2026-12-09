"""Parsers for TallyPrime XML exports (masters, vouchers, reports). From MVC Tally extractor."""
from __future__ import annotations
import collections
import re
import xml.etree.ElementTree as ET

# --------------------------------------------------------------------------
# flattening helpers  (capture every field Tally sends, without guessing)
# --------------------------------------------------------------------------
def txt(el: ET.Element | None) -> str:
    return (el.text or "").strip() if el is not None else ""


def scalars(el: ET.Element, prefix: str = "") -> dict[str, str]:
    """All attributes + all leaf children that carry a value."""
    row: dict[str, str] = {}
    for k, v in el.attrib.items():
        if v.strip():
            row[f"{prefix}@{k}"] = v.strip()
    for ch in el:
        if len(ch) == 0:
            v = txt(ch)
            if v:
                key = prefix + ch.tag
                row[key] = (row[key] + " | " + v) if key in row else v
        elif ch.tag.startswith("UDF_") and ch.tag.endswith(".LIST"):
            vals = [txt(x) for x in ch.iter() if len(x) == 0 and txt(x)]
            if vals:
                key = prefix + ch.tag[:-5]
                row[key] = (row[key] + " | " if key in row else "") + " / ".join(vals)
    return row


def list_lines(el: ET.Element, list_tag: str) -> str:
    """Join simple repeated lists such as ADDRESS.LIST/ADDRESS."""
    vals = []
    for lst in el.findall(list_tag):
        for ch in lst:
            v = txt(ch)
            if v:
                vals.append(v)
    return " | ".join(vals)


def last_list_scalars(el: ET.Element, list_tag: str, prefix: str) -> dict[str, str]:
    found = [x for x in el.findall(list_tag) if len(x)]
    if not found:
        return {}
    last = found[-1]
    row = scalars(last, prefix)
    addr = list_lines(last, "ADDRESS.LIST")
    if addr:
        row[prefix + "ADDRESS"] = addr
    return row


def merge(base: dict, child: dict, prefix: str) -> dict:
    """base fields first; a child field that would overwrite one is renamed prefix+field."""
    out = dict(base)
    for k, v in child.items():
        out[(prefix + k) if k in base else k] = v
    return out


def amount(v: str) -> float:
    if not v:
        return 0.0
    # Tally amounts can look like "-1234.50" or "1234.50 Dr" or "$ 10 @ 83 = 830"
    m = re.findall(r"-?\d[\d,]*\.?\d*", v.split("=")[-1])
    return float(m[0].replace(",", "")) if m else 0.0


def qty(v: str) -> float:
    m = re.findall(r"-?\d[\d,]*\.?\d*", v or "")
    return float(m[0].replace(",", "")) if m else 0.0


def dr_cr(row: dict, amt_key: str = "AMOUNT") -> None:
    a = amount(row.get(amt_key, ""))
    row["DR"] = round(-a, 2) if a < 0 else 0.0
    row["CR"] = round(a, 2) if a > 0 else 0.0


# --------------------------------------------------------------------------
# masters
# --------------------------------------------------------------------------
MASTER_TAGS = ["GROUP", "LEDGER", "VOUCHERTYPE", "COSTCATEGORY", "COSTCENTRE",
               "CURRENCY", "UNIT", "GODOWN", "STOCKGROUP", "STOCKCATEGORY",
               "STOCKITEM", "BUDGET", "TAXUNIT", "ATTENDANCETYPE",
               "EMPLOYEEGROUP", "EMPLOYEE", "PAYHEAD", "TDSNATUREOFPAYMENT",
               "TDSRATE", "GSTREGISTRATION", "TAXCLASSIFICATION"]


def parse_masters(root: ET.Element) -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = collections.defaultdict(list)
    for msg in root.iter("TALLYMESSAGE"):
        for obj in msg:
            tag = obj.tag
            row = scalars(obj)
            row.setdefault("NAME", obj.get("NAME", "") or txt(obj.find("NAME")))
            aliases = []
            for nl in obj.iter("NAME.LIST"):
                aliases += [txt(n) for n in nl.findall("NAME") if txt(n)]
            if aliases:
                row["ALL_NAMES_ALIASES"] = " | ".join(dict.fromkeys(aliases))
            if tag == "LEDGER":
                addr = list_lines(obj, "ADDRESS.LIST")
                if addr:
                    row["ADDRESS"] = addr
                row.update(last_list_scalars(obj, "LEDMAILINGDETAILS.LIST", "MAIL_"))
                row.update(last_list_scalars(obj, "LEDGSTREGDETAILS.LIST", "GSTREG_"))
                row.update(last_list_scalars(obj, "GSTDETAILS.LIST", "GSTDET_"))
                row.update(last_list_scalars(obj, "TDSCATEGORYDETAILS.LIST", "TDSCAT_"))
                row.update(last_list_scalars(obj, "PAYMENTDETAILS.LIST", "BANKPAY_"))
                row.update(last_list_scalars(obj, "BANKDETAILS.LIST", "BANK_"))
                ob = [x for x in obj.findall("BILLALLOCATIONS.LIST") if len(x)]
                row["OPENING_BILLS_COUNT"] = len(ob)
                for b in ob:
                    br = scalars(b, "")
                    br["LEDGER"] = row["NAME"]
                    out["_OpeningBills"].append(br)
            if tag == "STOCKITEM":
                row.update(last_list_scalars(obj, "GSTDETAILS.LIST", "GSTDET_"))
                row.update(last_list_scalars(obj, "HSNDETAILS.LIST", "HSN_"))
            if tag == "VOUCHERTYPE":
                row.update(last_list_scalars(obj, "VOUCHERNUMBERSERIES.LIST", "SERIES_"))
            out[tag].append(row)
    return out


# --------------------------------------------------------------------------
# vouchers
# --------------------------------------------------------------------------
def parse_vouchers(root: ET.Element, tables: dict[str, list[dict]]) -> int:
    n = 0
    for v in root.iter("VOUCHER"):
        if not len(v):          # header counter <VOUCHER>0</VOUCHER>, not a voucher
            continue
        n += 1
        head = scalars(v)
        key = head.get("GUID") or head.get("MASTERID") or f"{head.get('DATE')}-{head.get('VOUCHERNUMBER')}-{n}"
        head["VCH_KEY"] = key
        orders = [scalars(o) for o in v.findall("INVOICEORDERLIST.LIST") if len(o)]
        for f in ("BASICPURCHASEORDERNO", "BASICORDERDATE", "BASICORDERREF", "BASICORDERTERMS"):
            vals = [o[f] for o in orders if o.get(f)]
            if vals:
                head["ORDER_" + f.replace("BASIC", "")] = " | ".join(vals)
        for lt, col in (("BASICBUYERADDRESS.LIST", "BUYER_ADDRESS"), ("ADDRESS.LIST", "PARTY_ADDRESS"),
                        ("BASICORDERTERMS.LIST", "ORDER_TERMS_TEXT")):
            a = list_lines(v, lt)
            if a:
                head[col] = a
        tables["Vouchers"].append(head)
        base = {"VCH_KEY": key, "DATE": head.get("DATE", ""),
                "VOUCHERTYPENAME": head.get("VOUCHERTYPENAME", head.get("@VCHTYPE", "")),
                "VOUCHERNUMBER": head.get("VOUCHERNUMBER", "")}
        line_no = 0
        # ALL* lists are the complete view; the short lists repeat part of it
        le_tag = "ALLLEDGERENTRIES.LIST" if any(len(x) for x in v.findall("ALLLEDGERENTRIES.LIST")) \
            else "LEDGERENTRIES.LIST"
        for tag in (le_tag,):
            for le in v.findall(tag):
                if not len(le):
                    continue
                line_no += 1
                row = merge({**base, "LINE": line_no, "SOURCE_LIST": tag}, scalars(le), "LE_")
                dr_cr(row)
                rates = []
                for rd in le.findall("RATEDETAILS.LIST"):
                    s = scalars(rd)
                    if s:
                        rates.append(f"{s.get('GSTRATEDUTYHEAD', '')}={s.get('GSTRATE', '')}")
                if rates:
                    row["GST_RATE_DETAILS"] = "; ".join(rates)
                tables["LedgerEntries"].append(row)
                for b in le.findall("BILLALLOCATIONS.LIST"):
                    if len(b):
                        br = merge({**base, "LINE": line_no, "LEDGER": row.get("LEDGERNAME", "")}, scalars(b), "BILL_")
                        dr_cr(br)
                        tables["BillAllocations"].append(br)
                for b in le.findall("BANKALLOCATIONS.LIST"):
                    if len(b):
                        tables["BankAllocations"].append(
                            merge({**base, "LINE": line_no, "LEDGER": row.get("LEDGERNAME", "")}, scalars(b), "BANK_"))
                for cat in le.findall("CATEGORYALLOCATIONS.LIST"):
                    for cc in cat.findall("COSTCENTREALLOCATIONS.LIST"):
                        if len(cc):
                            tables["CostCentreAllocations"].append(
                                merge({**base, "LINE": line_no, "LEDGER": row.get("LEDGERNAME", ""),
                                       "CATEGORY": txt(cat.find("CATEGORY"))}, scalars(cc), "CC_"))
                for tds in le.findall("TAXOBJECTALLOCATIONS.LIST"):
                    if len(tds):
                        tables["TaxObjectAllocations"].append(
                            merge({**base, "LINE": line_no, "LEDGER": row.get("LEDGERNAME", "")}, scalars(tds), "TAX_"))
        inv_no = 0
        inv_tag = "ALLINVENTORYENTRIES.LIST" if any(len(x) for x in v.findall("ALLINVENTORYENTRIES.LIST")) \
            else "INVENTORYENTRIES.LIST"
        for tag in (inv_tag,):
            for ie in v.findall(tag):
                if not len(ie):
                    continue
                inv_no += 1
                row = merge({**base, "ITEM_LINE": inv_no}, scalars(ie), "INV_")
                row["QTY_NUM"] = qty(row.get("ACTUALQTY") or row.get("BILLEDQTY", ""))
                row["AMOUNT_NUM"] = amount(row.get("AMOUNT", ""))
                acc = [txt(a.find("LEDGERNAME")) for a in ie.findall("ACCOUNTINGALLOCATIONS.LIST") if len(a)]
                if acc:
                    row["ACCOUNTING_LEDGERS"] = " | ".join(acc)
                tables["InventoryEntries"].append(row)
                for ba in ie.findall("BATCHALLOCATIONS.LIST"):
                    if len(ba):
                        tables["BatchAllocations"].append(
                            merge({**base, "ITEM_LINE": inv_no, "STOCKITEMNAME": row.get("STOCKITEMNAME", "")},
                              scalars(ba), "BATCH_"))
    return n


# --------------------------------------------------------------------------
# reports (trial balance, outstanding)
# --------------------------------------------------------------------------
def parse_pairs(root: ET.Element, name_tag: str, info_tag: str) -> list[dict]:
    rows, cur = [], None
    for ch in root:
        if ch.tag == name_tag:
            cur = {k: txt(x) for x in ch.iter() for k in [x.tag] if len(x) == 0 and txt(x)}
        elif ch.tag == info_tag and cur is not None:
            for x in ch.iter():
                if len(x) == 0 and txt(x):
                    cur[x.tag] = txt(x)
            rows.append(cur)
            cur = None
    return rows


def parse_bills(root: ET.Element) -> list[dict]:
    rows, cur = [], {}
    for ch in root:
        if ch.tag == "BILLFIXED":
            if cur:
                rows.append(cur)
            cur = {x.tag: txt(x) for x in ch if txt(x)}
        elif ch.tag.startswith("BILL") and cur is not None:
            cur[ch.tag] = txt(ch)
    if cur:
        rows.append(cur)
    return rows


# --------------------------------------------------------------------------
# profile: what an automation designer needs to know about this company
