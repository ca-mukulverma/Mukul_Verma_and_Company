"""Billing engine: invoice calculation, checks, Tally Sales + TDS-journal XML, amount in words."""
from __future__ import annotations

import calendar
import json
import datetime as dt
import re
from dataclasses import dataclass, field
from decimal import ROUND_HALF_UP, Decimal

from .tally import tdate, x

STATE_CODES = {
    "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh",
    "05": "Uttarakhand", "06": "Haryana", "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh",
    "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland", "14": "Manipur",
    "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal",
    "20": "Jharkhand", "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat",
    "26": "Dadra and Nagar Haveli and Daman and Diu", "27": "Maharashtra", "29": "Karnataka",
    "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu", "34": "Puducherry",
    "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh",
    "96": "Other Country",
}
_CH = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"


def gstin_ok(g: str) -> bool:
    if not re.match(r"^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$", g or ""):
        return False
    s = 0
    for i, c in enumerate(g[:14]):
        v = _CH.index(c) * (2 if i % 2 else 1)
        s += v // 36 + v % 36
    return _CH[(36 - s % 36) % 36] == g[-1]


def num(v) -> str:
    """10 -> '10', 2.5 -> '2.5' (no scientific notation)."""
    d = Decimal(str(v))
    return f"{d:f}".rstrip("0").rstrip(".") if "." in f"{d:f}" else f"{d:f}"


def r2(v) -> Decimal:
    return Decimal(str(v)).quantize(Decimal("0.01"), ROUND_HALF_UP)


def r0(v) -> Decimal:
    return Decimal(str(v)).quantize(Decimal("1"), ROUND_HALF_UP)


def as_date(v) -> dt.date | None:
    if v in (None, ""):
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    s = str(v).strip()
    for f in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%d-%b-%Y", "%d-%b-%y", "%d.%m.%Y"):
        try:
            return dt.datetime.strptime(s, f).date()
        except ValueError:
            pass
    raise ValueError(f"date not understood: {v!r} (use DD-MM-YYYY)")


def s(v) -> str:
    return "" if v is None else str(v).strip()


# ---------------------------------------------------------------- invoice model
@dataclass
class Line:
    ledger: str
    amount: Decimal
    desc: list[str]
    sac: str = ""


@dataclass
class Invoice:
    kind: str                     # LICENCE / RESOURCE
    source_sheet: str
    source_row: int
    key: str                      # duplicate-protection key
    date: dt.date
    customer: str
    cust: dict
    po_no: str
    po_date: dt.date | None
    lines: list[Line]
    narration: str
    terms_delivery: str = "Immediate"
    consignee: dict = field(default_factory=dict)
    number: str = ""
    warnings: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    # computed
    taxable: Decimal = Decimal(0)
    igst: Decimal = Decimal(0)
    cgst: Decimal = Decimal(0)
    sgst: Decimal = Decimal(0)
    round_off: Decimal = Decimal(0)
    total: Decimal = Decimal(0)
    tds_pct: Decimal = Decimal(0)
    tds: Decimal = Decimal(0)
    credit_days: int = 30
    supply: str = "Taxable"       # Taxable / SEZ-LUT / Export-LUT
    pay_terms: str = ""           # payment terms in the PO's words (printed); blank = "<n> Days from the date of Invoice"
    tds_entry: bool = True        # make the TDS receivable journal for this bill (TDS is never printed on the bill)

    @property
    def terms_text(self) -> str:
        return self.pay_terms or (f"{self.credit_days} Days from the date of Invoice" if self.credit_days
                                  else "Immediate")

    @property
    def net_receivable(self) -> Decimal:
        return self.total - self.tds

    @property
    def due_date(self) -> dt.date:
        return self.date + dt.timedelta(days=self.credit_days)


def compute(inv: Invoice, home_state_code: str, gst_rate: Decimal) -> Invoice:
    """gst_rate = full rate in % (IGST); CGST and SGST are half each. Comes from the Rules table."""
    half = Decimal(str(gst_rate)) / 200
    inv.taxable = sum((l.amount for l in inv.lines), Decimal(0))
    g = s(inv.cust.get("GSTIN")).upper()
    code = g[:2] if g else s(inv.cust.get("State Code")).zfill(2)
    inv.supply = s(inv.cust.get("Supply Type")) or "Taxable"
    if inv.supply == "Taxable":
        if code == home_state_code:
            inv.cgst = sum((r2(l.amount * half) for l in inv.lines), Decimal(0))
            inv.sgst = inv.cgst
        else:
            inv.igst = sum((r2(l.amount * half * 2) for l in inv.lines), Decimal(0))
    gross = inv.taxable + inv.igst + inv.cgst + inv.sgst
    if s(inv.cust.get("Round Off")).upper() == "NO":
        inv.total, inv.round_off = gross, Decimal(0)
    else:
        inv.total = r0(gross)
        inv.round_off = inv.total - gross
    tp = inv.cust.get("TDS %")
    inv.tds_pct = Decimal(str(tp)) if tp not in (None, "") else Decimal(0)
    inv.tds = r0(inv.taxable * inv.tds_pct / 100) if inv.tds_pct else Decimal(0)
    cd = inv.cust.get("Credit Days")
    inv.credit_days = int(cd) if cd not in (None, "") else 30
    return inv


# ---------------------------------------------------------------- building invoices from the database
def cust_view(c: dict | None) -> dict:
    """Database customer row -> the keys used by the calculation / XML / PDF code."""
    if not c:
        return {}
    g = s(c.get("gstin")).upper()
    return {"Tally Ledger": c.get("ledger"), "Print Name": c.get("print_name") or c.get("ledger"),
            "Address": c.get("address"), "PIN": c.get("pin"), "State": c.get("state"),
            "State Code": g[:2] if g else "", "GSTIN": g, "Registration Type": c.get("reg_type") or "Regular",
            "Supply Type": c.get("supply_type") or "Taxable",
            "TDS %": c.get("tds_pct") if c.get("tds_pct") not in (None, "") else None,
            "Credit Days": c.get("credit_days") or 30, "Round Off": c.get("round_off") or "YES",
            "Attn": c.get("attn"), "Other Reference": c.get("other_ref")}


def month_bounds(ym: str) -> tuple[dt.date, dt.date]:
    y, m = int(ym[:4]), int(ym[5:7])
    return dt.date(y, m, 1), dt.date(y, m, calendar.monthrange(y, m)[1])


def _finish(inv: Invoice, st: dict) -> Invoice:
    if inv.cust:
        if "_rule" not in st:
            raise ValueError("rules not loaded: pass db.settings()")
        compute(inv, s(st.get("State Code") or "08").zfill(2), Decimal(str(st["_rule"]("GST.RATE.SERVICES", inv.date))))
        g = s(inv.cust.get("GSTIN")).upper()
        if g and not gstin_ok(g):
            inv.errors.append(f"customer GSTIN {g} fails the checksum")
        if inv.cust.get("TDS %") in (None, ""):
            inv.warnings.append("TDS % not set for this customer or this bill - no TDS receivable entry")
        if inv.po_date and inv.date < inv.po_date:
            inv.errors.append(f"bill date {inv.date:%d-%m-%Y} is before PO date {inv.po_date:%d-%m-%Y}")
        if inv.taxable <= 0:
            inv.errors.append("taxable value is zero or negative")
    return inv


def bill_choices(inv: Invoice, rec: dict, st: dict) -> Invoice:
    """What staff chose on this bill (MV, 28-Nov-2026), over the customer's defaults:
    * payment terms read from the PO (days + the PO's words) - printed on the bill, used for the due date in Tally;
    * TDS % the customer will deduct, and whether the TDS receivable journal is made at all. TDS is for our books
      only: it is never printed on the bill."""
    if rec.get("credit_days") not in (None, ""):
        inv.credit_days = max(0, int(float(rec["credit_days"])))
    inv.pay_terms = s(rec.get("pay_terms"))
    if rec.get("tds_pct") not in (None, ""):
        inv.tds_pct = Decimal(str(rec["tds_pct"]))
        inv.tds = r0(inv.taxable * inv.tds_pct / 100) if inv.tds_pct else Decimal(0)
        inv.warnings = [w for w in inv.warnings if not w.startswith("TDS % not set")]
    default_entry = s(st.get("Post TDS Journal")).upper() == "YES"
    inv.tds_entry = bool(int(rec["tds_entry"])) if rec.get("tds_entry") not in (None, "") else default_entry
    return inv


def sale_narration(inv: Invoice) -> str:
    """Tally narration of the sales voucher: always starts with the PO number and date (MV, 17-Nov), then any
    narration typed on the bill (or 'Attn: ...'). The PO line is not repeated if staff already typed it."""
    po = s(inv.po_no)
    head = ""
    if po:
        label = "Order by" if po.lower().startswith(("whatsapp", "email", "mail")) else "Against PO No."
        head = f"{label} {po}" + (f" dt {inv.po_date:%d-%m-%Y}" if inv.po_date else "")
    rest = s(inv.narration)
    if head and po.lower() in rest.lower():
        return rest
    return f"{head}. {rest}" if head and rest else head or rest


def order_invoice(o: dict, cust: dict | None, st: dict, today: dt.date | None = None) -> Invoice:
    today = today or dt.date.today()
    cv = cust_view(cust)
    lines = []
    for ln in json.loads(o.get("lines_json") or "[]"):
        if ln.get("amount") in (None, ""):
            continue
        desc = [t for t in s(ln.get("description")).splitlines() if t.strip()]
        lines.append(Line(s(ln.get("ledger")) or s(st.get("Default Sales Ledger (Licence)")) or "SOFTWARES",
                          r2(ln["amount"]), desc, s(ln.get("sac"))))
    attn = s(cv.get("Attn"))
    inv = Invoice("LICENCE", "orders", o.get("id") or 0, f"ORD|{o.get('id')}",
                  as_date(o.get("bill_date")) or today, s(o.get("customer")), cv,
                  s(o.get("po_no")), as_date(o.get("po_date")), lines,
                  s(o.get("narration")) or (f"Attn: {attn}" if attn else ""),
                  s(o.get("terms_delivery")) or "Immediate",
                  {"name": s(o.get("consignee_name")), "address": s(o.get("consignee_address")),
                   "state": s(o.get("consignee_state"))})
    if s(o.get("status")).upper() == "BILLED":
        inv.errors.append(f"already billed as {o.get('invoice_no')}")
    if not cust:
        inv.errors.append(f"customer '{o.get('customer')}' is not in Customers")
    if not lines:
        inv.errors.append("no item lines with an amount")
    if not inv.po_no:
        inv.errors.append("PO number / WhatsApp reference missing")
    if s(o.get("source")).upper() == "WHATSAPP" and not s(o.get("evidence")):
        inv.warnings.append("WhatsApp order: attach the screenshot")
    return bill_choices(_finish(inv, st), o, st)


def resource_invoice(d: dict, r: dict | None, cust: dict | None, st: dict, today: dt.date | None = None) -> Invoice:
    today = today or dt.date.today()
    rname, ym = s(d.get("resource")), s(d.get("month"))
    key = f"RES|{d.get('id')}"
    if not r:
        inv = Invoice("RESOURCE", "resource_days", d.get("id") or 0, key, today, "", {}, "", None, [], "")
        inv.errors.append(f"resource '{rname}' is not in Resources")
        return inv
    try:
        m1, m2 = month_bounds(ym)
    except (ValueError, IndexError):
        inv = Invoice("RESOURCE", "resource_days", d.get("id") or 0, key, today, "", {}, "", None, [], "")
        inv.errors.append(f"month '{ym}' must look like 2026-11")
        return inv
    dim = (m2 - m1).days + 1
    days = Decimal(str(d.get("days") or 0))
    ot = Decimal(str(d.get("ot_days") or 0))
    rate = Decimal(str(r.get("rate") or 0))
    raw = rate * (days + ot) / dim
    rnd = s(r.get("rounding")).lower()
    if rnd.startswith("rupee down"):
        amt = Decimal(int(raw))
    elif rnd.startswith("rupee"):
        amt = r0(raw)
    else:
        amt = r2(raw)
    p_from = as_date(d.get("period_from")) or max(m1, as_date(r.get("date_from")) or m1)
    p_to = as_date(d.get("period_to")) or min(m2, as_date(r.get("date_to")) or m2)
    role = s(r.get("role")) or "Sr. Atlassian Jira Developer"
    desc = [f"Contract Resource - {role}", f"{rname}: {p_from:%d %b %Y} to {p_to:%d %b %Y}",
            f"Days: {num(days)} of {dim}" + (f" + Overtime: {num(ot)} day(s)" if ot else ""),
            f"Rate: Rs {rate:,.2f} per month"]
    narr = (f"Contract Resource - {role}. {rname} {m1:%b %Y} ({p_from:%d %b} to {p_to:%d %b %Y}), "
            f"{num(days)}/{dim} days" + (f", OT {num(ot)} day(s)" if ot else "") +
            (f". Days as told by {s(d.get('told_by'))}" if s(d.get("told_by")) else ""))
    inv = Invoice("RESOURCE", "resource_days", d.get("id") or 0, key, as_date(d.get("bill_date")) or today,
                  s(r.get("customer")), cust_view(cust), s(r.get("po_no")), as_date(r.get("po_date")),
                  [Line(s(r.get("sales_ledger")) or s(st.get("Default Sales Ledger (Resource)"))
                        or "Consulting Services Receipt", amt, desc)], narr)
    if s(d.get("status")).upper() == "BILLED":
        inv.errors.append(f"already billed as {d.get('invoice_no')}")
    if not cust:
        inv.errors.append(f"customer '{r.get('customer')}' is not in Customers")
    if days <= 0:
        inv.errors.append("days worked not entered")
    if days > dim:
        inv.errors.append(f"days worked {num(days)} exceed {dim} days in the month")
    rf, rt = as_date(r.get("date_from")), as_date(r.get("date_to"))
    if (rf and m2 < rf) or (rt and m1 > rt):
        inv.errors.append(f"{ym} is outside the PO period")
    if not r.get("active"):
        inv.warnings.append(f"{rname} is marked inactive in Resources")
    if ot:
        inv.warnings.append(f"overtime {num(ot)} day(s) - confirm customer approval")
    return bill_choices(_finish(inv, st), d, st)


def next_number(existing: dict[str, str] | list[str], prefix: str) -> int:
    nums = []
    for no in existing:
        m = re.match(re.escape(prefix) + r"(\d+)$", no or "")
        if m:
            nums.append(int(m.group(1)))
    return max(nums) + 1 if nums else 1


def fy_bounds(d: dt.date) -> tuple[dt.date, dt.date]:
    y = d.year if d.month >= 4 else d.year - 1
    return dt.date(y, 4, 1), dt.date(y + 1, 3, 31)


def caption(inv: Invoice, st: dict) -> str:
    tmpl = s(st.get("WhatsApp Caption")) or "Invoice {number} dt {date} | {customer} | Rs {total}"
    try:
        return tmpl.format(
            number=inv.number, date=f"{inv.date:%d-%m-%Y}", customer=s(inv.cust.get("Print Name")) or inv.customer,
            po=(f"PO {inv.po_no}" if inv.po_no else "No PO"), taxable=inr(inv.taxable),
            gst=inr(inv.igst + inv.cgst + inv.sgst), total=inr(inv.total), tds_pct=num(inv.tds_pct),
            tds=inr(inv.tds), net=inr(inv.net_receivable), due=f"{inv.due_date:%d-%m-%Y}", terms=inv.terms_text)
    except (KeyError, ValueError):
        return f"Invoice {inv.number} dt {inv.date:%d-%m-%Y} | {inv.customer} | Rs {inr(inv.total)}"

# ---------------------------------------------------------------- Tally XML
def _udf(lines: list[str]) -> str:
    if not lines:
        return ""
    body = "".join(f'<UDF:USERDESCRIPTION DESC="`User Description`">{x(t)}</UDF:USERDESCRIPTION>' for t in lines)
    return (f'<UDF:USERDESCRIPTION.LIST DESC="`User Description`" ISLIST="YES" TYPE="String" INDEX="29">'
            f"{body}</UDF:USERDESCRIPTION.LIST>")


def _amt(credit: Decimal) -> str:
    """Tally sign: credit positive with ISDEEMEDPOSITIVE No, debit negative with Yes."""
    return f"<ISDEEMEDPOSITIVE>{'No' if credit >= 0 else 'Yes'}</ISDEEMEDPOSITIVE><AMOUNT>{credit:.2f}</AMOUNT>"


def sales_xml(inv: Invoice, st: dict) -> str:
    c = inv.cust
    addr = [t for t in s(c.get("Address")).split("|") if t.strip()]
    addr_xml = "".join(f"<ADDRESS>{x(t.strip())}</ADDRESS>" for t in addr)
    baddr_xml = "".join(f"<BASICBUYERADDRESS>{x(t.strip())}</BASICBUYERADDRESS>" for t in addr)
    gstin = s(c.get("GSTIN")).upper()
    state = s(c.get("State")) or STATE_CODES.get(gstin[:2], "")
    pos = state
    party = x(inv.customer)
    printname = x(s(c.get("Print Name")) or inv.customer)
    order = ""
    if inv.po_no:
        order = ("<INVOICEORDERLIST.LIST>"
                 + (f"<BASICORDERDATE>{tdate(inv.po_date)}</BASICORDERDATE>" if inv.po_date else "")
                 + f"<BASICPURCHASEORDERNO>{x(inv.po_no)}</BASICPURCHASEORDERNO></INVOICEORDERLIST.LIST>")
    party_line = (f"<LEDGERENTRIES.LIST><LEDGERNAME>{party}</LEDGERNAME><ISPARTYLEDGER>Yes</ISPARTYLEDGER>"
                  f"{_amt(-inv.total)}<BILLALLOCATIONS.LIST><NAME>{x(inv.number)}</NAME>"
                  f"<BILLCREDITPERIOD>{inv.credit_days} Days</BILLCREDITPERIOD><BILLTYPE>New Ref</BILLTYPE>"
                  f"<AMOUNT>{-inv.total:.2f}</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>")
    sale_lines = "".join(
        f"<LEDGERENTRIES.LIST><LEDGERNAME>{x(l.ledger)}</LEDGERNAME>{_amt(l.amount)}{_udf(l.desc)}"
        f"</LEDGERENTRIES.LIST>" for l in inv.lines)
    tax = ""
    for led_key, val in (("Ledger IGST", inv.igst), ("Ledger CGST", inv.cgst), ("Ledger SGST", inv.sgst)):
        if val:
            tax += (f"<LEDGERENTRIES.LIST><LEDGERNAME>{x(st[led_key])}</LEDGERNAME>{_amt(val)}"
                    f"</LEDGERENTRIES.LIST>")
    ro = ""
    if inv.round_off:
        ro = (f"<LEDGERENTRIES.LIST><LEDGERNAME>{x(st['Ledger Round Off'])}</LEDGERNAME>"
              f"{_amt(inv.round_off)}</LEDGERENTRIES.LIST>")
    cons = inv.consignee if inv.consignee.get("name") else {}
    return (
        f'<VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Invoice Voucher View">'
        f'<ADDRESS.LIST TYPE="String">{addr_xml}</ADDRESS.LIST>'
        f'<BASICBUYERADDRESS.LIST TYPE="String">{baddr_xml}</BASICBUYERADDRESS.LIST>'
        f"<DATE>{tdate(inv.date)}</DATE><EFFECTIVEDATE>{tdate(inv.date)}</EFFECTIVEDATE>"
        f"<GSTREGISTRATIONTYPE>{x(s(c.get('Registration Type')) or 'Regular')}</GSTREGISTRATIONTYPE>"
        f"<STATENAME>{x(state)}</STATENAME><COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>"
        f"<NARRATION>{x(sale_narration(inv))}</NARRATION>"
        + (f"<PARTYGSTIN>{x(gstin)}</PARTYGSTIN>" if gstin else "")
        + f"<PLACEOFSUPPLY>{x(pos)}</PLACEOFSUPPLY><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>"
        f"<PARTYNAME>{party}</PARTYNAME>"
        f'<GSTREGISTRATION TAXTYPE="GST" TAXREGISTRATION="{x(st["GSTIN"])}">{x(st["Tally GST Registration"])}</GSTREGISTRATION>'
        f"<CMPGSTIN>{x(st['GSTIN'])}</CMPGSTIN><CMPGSTSTATE>{x(st['State'])}</CMPGSTSTATE>"
        f"<CMPGSTREGISTRATIONTYPE>Regular</CMPGSTREGISTRATIONTYPE>"
        f"<PARTYLEDGERNAME>{party}</PARTYLEDGERNAME><VOUCHERNUMBER>{x(inv.number)}</VOUCHERNUMBER>"
        f"<BASICBUYERNAME>{printname}</BASICBUYERNAME><PARTYMAILINGNAME>{printname}</PARTYMAILINGNAME>"
        f"<PARTYPINCODE>{x(s(c.get('PIN')))}</PARTYPINCODE>"
        + (f"<CONSIGNEEMAILINGNAME>{x(cons['name'])}</CONSIGNEEMAILINGNAME>"
           f"<CONSIGNEESTATENAME>{x(cons.get('state') or state)}</CONSIGNEESTATENAME>" if cons else
           (f"<CONSIGNEEGSTIN>{x(gstin)}</CONSIGNEEGSTIN>" if gstin else "")
           + f"<CONSIGNEEMAILINGNAME>{printname}</CONSIGNEEMAILINGNAME>"
           f"<CONSIGNEEPINCODE>{x(s(c.get('PIN')))}</CONSIGNEEPINCODE><CONSIGNEESTATENAME>{x(state)}</CONSIGNEESTATENAME>")
        + "<CONSIGNEECOUNTRYNAME>India</CONSIGNEECOUNTRYNAME>"
        f"<BASICDUEDATEOFPYMT>{inv.credit_days} Days</BASICDUEDATEOFPYMT>"
        f"<BASICBASEPARTYNAME>{party}</BASICBASEPARTYNAME>"
        f"<PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW><VCHENTRYMODE>Accounting Invoice</VCHENTRYMODE>"
        f"<ISINVOICE>Yes</ISINVOICE>{order}{party_line}{sale_lines}{tax}{ro}</VOUCHER>")


def tds_xml(inv: Invoice, st: dict) -> str:
    narr = (f"TDS @{num(inv.tds_pct)}% expected on invoice {inv.number} dt {inv.date:%d-%m-%Y} "
            f"(taxable Rs {inv.taxable:,.2f}). To be matched with Form 26AS.")
    return (f'<VOUCHER VCHTYPE="Journal" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(inv.date)}</DATE><EFFECTIVEDATE>{tdate(inv.date)}</EFFECTIVEDATE>"
            f"<VOUCHERTYPENAME>Journal</VOUCHERTYPENAME><NARRATION>{x(narr)}</NARRATION>"
            f"<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(st['Ledger TDS Receivable'])}</LEDGERNAME>"
            f"{_amt(-inv.tds)}</ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(inv.customer)}</LEDGERNAME>{_amt(inv.tds)}"
            f"<BILLALLOCATIONS.LIST><NAME>{x(inv.number)}</NAME><BILLTYPE>Agst Ref</BILLTYPE>"
            f"<AMOUNT>{inv.tds:.2f}</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST></VOUCHER>")


# ---------------------------------------------------------------- amount in words (Indian)
_ONES = ("Zero One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve Thirteen Fourteen "
         "Fifteen Sixteen Seventeen Eighteen Nineteen").split()
_TENS = "  Twenty Thirty Forty Fifty Sixty Seventy Eighty Ninety".split(" ")


def _w(n: int) -> str:
    if n < 20:
        return _ONES[n]
    if n < 100:
        return _TENS[n // 10] + ("" if n % 10 == 0 else " " + _ONES[n % 10])
    if n < 1000:
        return _ONES[n // 100] + " Hundred" + ("" if n % 100 == 0 else " " + _w(n % 100))
    for div, name in ((10**7, "Crore"), (10**5, "Lakh"), (1000, "Thousand")):
        if n >= div:
            return _w(n // div) + f" {name}" + ("" if n % div == 0 else " " + _w(n % div))
    return ""


def words_inr(amount: Decimal) -> str:
    rupees = int(amount)
    paise = int((amount - rupees) * 100)
    t = f"INR {_w(rupees)}"
    if paise:
        t += f" and {_w(paise)} paise"
    return t + " Only"


def inr(v: Decimal) -> str:
    """Indian digit grouping: 12,34,567.89"""
    neg = v < 0
    v = abs(Decimal(v)).quantize(Decimal("0.01"))
    whole, frac = f"{v:.2f}".split(".")
    if len(whole) > 3:
        head, tail = whole[:-3], whole[-3:]
        parts = []
        while len(head) > 2:
            parts.insert(0, head[-2:])
            head = head[:-2]
        if head:
            parts.insert(0, head)
        whole = ",".join(parts) + "," + tail
    return ("-" if neg else "") + whole + "." + frac
