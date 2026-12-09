"""Payroll: monthly salary run, PF / ESIC / PT / TDS, salary register, payslips, PF ECR, ESIC upload, Tally journal.

Every rate and limit comes from the Rules table (gk/rules.py) for the salary month - nothing hard-coded here.
"""
from __future__ import annotations

import calendar
import datetime as dt
import math
import os
import re
from decimal import ROUND_HALF_UP, Decimal

from . import rules as R
from .billing import words_inr
from .tally import tdate, x

EARN = ("basic", "hra", "special", "other")
EARN_LABEL = {"basic": "Basic", "hra": "HRA", "special": "Special allowance", "other": "Other allowance"}


def rnd(v) -> int:
    """Nearest rupee, halves up (PF, PT, TDS, earnings)."""
    return int(Decimal(str(v or 0)).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def up(v) -> int:
    """Next higher rupee (ESIC)."""
    return int(math.ceil(round(float(v or 0), 6)))


def month_end(ym: str) -> dt.date:
    y, m = int(ym[:4]), int(ym[5:7])
    return dt.date(y, m, calendar.monthrange(y, m)[1])


def tax_year_start(ym: str) -> str:
    y, m = int(ym[:4]), int(ym[5:7])
    return f"{y if m >= 4 else y - 1}-04"


def months_left_after(ym: str) -> int:
    """Salary months left in the tax year after this one (March -> 0)."""
    return 11 - (int(ym[5:7]) - 4) % 12


def fixed_gross(e: dict) -> float:
    return sum(float(e.get(k) or 0) for k in EARN)


# ------------------------------------------------------------------ income tax (new regime)
def annual_tax_new(db, taxable: float, on) -> float:
    slabs = R.get(db, "IT.NEW.SLABS", on)
    tax = R.slab_tax(taxable, slabs)
    limit = R.num(db, "IT.NEW.REBATE_INCOME_LIMIT", on)
    if taxable <= limit:
        tax = max(0.0, tax - R.num(db, "IT.NEW.REBATE_MAX", on))
    else:
        tax = min(tax, taxable - limit)            # marginal relief just above the rebate limit
    return rnd(tax * (1 + R.num(db, "IT.CESS", on) / 100))


def suggest_tds(db, e: dict, ym: str, this_gross: float, prior_gross: float, prior_tds: float) -> tuple[int, str]:
    if (e.get("regime") or "New").lower().startswith("old"):
        return 0, "old regime: enter TDS by hand"
    on = month_end(ym)
    left = months_left_after(ym)
    still_working = not e.get("dol") or e["dol"] > on.isoformat()
    projected = (float(e.get("income_prev_employer") or 0) + prior_gross + this_gross +
                 (fixed_gross(e) * left if still_working else 0))
    taxable = max(0.0, projected - R.num(db, "IT.NEW.STD_DEDUCTION", on))
    tax = annual_tax_new(db, taxable, on)
    due = tax - prior_tds - float(e.get("tds_prev_employer") or 0)
    per = rnd(max(0.0, due) / (left + 1 if still_working else 1))
    return per, f"projected income {rnd(projected):,}; taxable {rnd(taxable):,}; tax for year {tax:,}"


# ------------------------------------------------------------------ professional tax
def pt_for(db, state: str, gross: float, ym: str) -> int:
    slabs = R.get(db, f"PT.{state}", month_end(ym), default=[]) if state else []
    amt = 0
    for frm, monthly, feb in sorted(slabs or [], key=lambda s: s[0]):
        if gross >= frm:
            amt = feb if int(ym[5:7]) == 2 else monthly
    return int(amt)


# ------------------------------------------------------------------ one employee for one month
def calc_line(db, e: dict, ln: dict, ym: str, prior_gross: float = 0, prior_tds: float = 0) -> dict:
    """ln has the inputs (lop, arrears, bonus, advance, other_ded, tds_override, pt_override). Returns ln + results."""
    on = month_end(ym)
    dim = on.day
    lop = float(ln.get("lop") or 0)
    paid = max(0.0, dim - lop)
    out = dict(ln)
    out["days_in_month"] = dim
    out["paid_days"] = paid
    notes = []
    for k in EARN:
        out[k] = rnd(float(e.get(k) or 0) * paid / dim)
    arrears, bonus = rnd(ln.get("arrears")), rnd(ln.get("bonus"))
    gross = sum(out[k] for k in EARN) + arrears + bonus
    out["gross"] = gross
    # PF
    ceiling = R.num(db, "PF.WAGE_CEILING", on)
    if e.get("pf"):
        basic = out["basic"]
        out["epf_wages"] = min(basic, ceiling) if e.get("pf_capped") else basic
        out["eps_wages"] = min(basic, ceiling) if e.get("eps") else 0
        out["edli_wages"] = min(basic, ceiling)
        out["ee_pf"] = rnd(out["epf_wages"] * R.num(db, "PF.EE_RATE", on) / 100)
        out["er_eps"] = rnd(out["eps_wages"] * R.num(db, "PF.EPS_RATE", on) / 100)
        out["er_epf"] = out["ee_pf"] - out["er_eps"]
        out["edli"] = rnd(out["edli_wages"] * R.num(db, "PF.EDLI_RATE", on) / 100)
        if arrears:
            notes.append("arrears not in PF wages - check if they are basic arrears")
    else:
        for k in ("epf_wages", "eps_wages", "edli_wages", "ee_pf", "er_eps", "er_epf", "edli"):
            out[k] = 0
    # ESIC: coverage decided on the full-month fixed gross; wages = gross without annual bonus
    limit = R.num(db, "ESIC.WAGE_LIMIT", on)
    if e.get("esic") and fixed_gross(e) <= limit:
        out["esic_wages"] = gross - bonus
        out["ee_esic"] = up(out["esic_wages"] * R.num(db, "ESIC.EE_RATE", on) / 100)
        out["er_esic"] = up(out["esic_wages"] * R.num(db, "ESIC.ER_RATE", on) / 100)
    else:
        out["esic_wages"] = out["ee_esic"] = out["er_esic"] = 0
        if e.get("esic"):
            notes.append(f"ESIC not applied: fixed gross above {rnd(limit):,} (check contribution-period rule)")
    # PT
    out["pt"] = int(ln["pt_override"]) if ln.get("pt_override") not in (None, "") else \
        pt_for(db, e.get("pt_state") or "", gross, ym)
    # TDS
    sug, why = suggest_tds(db, e, ym, gross, prior_gross, prior_tds)
    out["tds_suggested"] = sug
    out["tds"] = rnd(ln["tds_override"]) if ln.get("tds_override") not in (None, "") else sug
    notes.append("TDS: " + why)
    out["net"] = (gross - out["ee_pf"] - out["ee_esic"] - out["pt"] - out["tds"] - rnd(ln.get("advance"))
                  - rnd(ln.get("other_ded")))
    if out["net"] < 0:
        notes.append("NET PAY IS NEGATIVE")
    out["notes"] = "; ".join(notes)
    return out


def check_employee(e: dict, line: dict | None = None) -> list[str]:
    """line = this month's calculated line (ESIC number needed only when ESIC is actually deducted)."""
    err = []
    if e.get("pf") and not re.fullmatch(r"\d{12}", e.get("uan") or ""):
        err.append("UAN must be 12 digits for PF")
    esic_now = (line or {}).get("esic_wages") if line is not None else e.get("esic")
    if esic_now and not re.fullmatch(r"\d{10}", e.get("esic_ip") or ""):
        err.append("ESIC IP number must be 10 digits")
    if e.get("pan") and not re.fullmatch(r"[A-Z]{5}\d{4}[A-Z]", (e.get("pan") or "").upper()):
        err.append("PAN looks wrong")
    if not fixed_gross(e):
        err.append("salary structure is empty")
    return err


def totals(lines: list[dict]) -> dict:
    keys = ("gross", "basic", "hra", "special", "other", "arrears", "bonus", "ee_pf", "er_epf", "er_eps", "edli",
            "epf_wages", "ee_esic", "er_esic", "pt", "tds", "advance", "other_ded", "net")
    return {k: sum(rnd(l.get(k)) for l in lines) for k in keys}


def pf_admin(db, lines: list[dict], ym: str) -> int:
    t = sum(rnd(l.get("epf_wages")) for l in lines)
    if not t:
        return 0
    on = month_end(ym)
    return max(rnd(R.num(db, "PF.ADMIN_MIN", on)), rnd(t * R.num(db, "PF.ADMIN_RATE", on) / 100))


# ------------------------------------------------------------------ Tally salary journal
def per_employee(st: dict) -> bool:
    return (st.get("Salary Payable Mode") or "PER EMPLOYEE").strip().upper().startswith("PER")


def journal_entries(st: dict, lines: list[dict], admin: int,
                    emp_ledgers: dict[int, str] | None = None) -> list[tuple[str, float]]:
    """[(ledger, amount)] debit positive, credit negative; zero lines dropped. Always balances.
    emp_ledgers = {employee_id: ledger}: with 'Salary Payable Mode' PER EMPLOYEE each employee's net pay is credited
    to his own ledger (Gudakesa keeps one ledger per employee under the group Salary Payable)."""
    t = totals(lines)
    er_pf = t["er_epf"] + t["er_eps"]
    if emp_ledgers is not None and per_employee(st):
        payable = [(emp_ledgers.get(l["employee_id"]) or f"(no ledger for employee {l['employee_id']})", -l["net"])
                   for l in lines]
    else:
        payable = [(st["Ledger Salary Payable"], -t["net"])]
    rows = [(st["Ledger Salary"], t["gross"]), (st["Ledger Employer PF"], er_pf),
            (st["Ledger PF Admin & EDLI"], t["edli"] + admin), (st["Ledger Employer ESIC"], t["er_esic"]),
            *payable,
            (st["Ledger PF Payable"], -(t["ee_pf"] + er_pf + t["edli"] + admin)),
            (st["Ledger ESIC Payable"], -(t["ee_esic"] + t["er_esic"])),
            (st["Ledger TDS Payable Salary"], -t["tds"]), (st["Ledger PT Payable"], -t["pt"]),
            (st["Ledger Staff Advance"], -t["advance"]), (st["Ledger Other Salary Deductions"], -t["other_ded"])]
    merged: dict[str, float] = {}
    for led, a in rows:
        if a:
            merged[led] = merged.get(led, 0) + a
    assert abs(sum(merged.values())) < 0.005, "salary journal does not balance"
    return [(k, v) for k, v in merged.items() if v]


def journal_xml(st: dict, ym: str, lines: list[dict], admin: int, emp_ledgers: dict[int, str] | None = None) -> str:
    d = month_end(ym)
    vt = st.get("Salary Journal Voucher Type") or "Journal"
    narr = f"Salary for {d:%B %Y} - {len(lines)} employee(s) as per salary register (Gudakesa Desk)"
    body = ""
    for led, a in sorted(journal_entries(st, lines, admin, emp_ledgers), key=lambda r: -r[1]):
        dr = a > 0
        body += (f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{x(led)}</LEDGERNAME>"
                 f"<ISDEEMEDPOSITIVE>{'Yes' if dr else 'No'}</ISDEEMEDPOSITIVE>"
                 f"<AMOUNT>{-a:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>")
    return (f'<VOUCHER VCHTYPE="{x(vt)}" ACTION="Create" OBJVIEW="Accounting Voucher View">'
            f"<DATE>{tdate(d)}</DATE><EFFECTIVEDATE>{tdate(d)}</EFFECTIVEDATE><VOUCHERTYPENAME>{x(vt)}"
            f"</VOUCHERTYPENAME><NARRATION>{x(narr)}</NARRATION>"
            f"<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>{body}</VOUCHER>")


# ------------------------------------------------------------------ PF ECR 2.0
def ecr_text(rows: list[tuple[dict, dict]]) -> str:
    """UAN#~#NAME#~#GROSS#~#EPF WAGES#~#EPS WAGES#~#EDLI WAGES#~#EE#~#EPS#~#ER DIFF#~#NCP DAYS#~#REFUND"""
    out = []
    for e, l in rows:
        if not e.get("pf"):
            continue
        name = re.sub(r"[^A-Za-z .]", "", e["name"]).strip().upper()
        vals = [e["uan"], name, rnd(l["gross"]), rnd(l["epf_wages"]), rnd(l["eps_wages"]), rnd(l["edli_wages"]),
                rnd(l["ee_pf"]), rnd(l["er_eps"]), rnd(l["er_epf"]), rnd(l.get("lop")), 0]
        out.append("#~#".join(str(v) for v in vals))
    return "\n".join(out) + ("\n" if out else "")


# ------------------------------------------------------------------ ESIC monthly contribution upload
ESIC_HEADERS = ["IP Number (10 Digits)", "IP Name( Only alphabets and space )",
                "No of Days for which wages paid/payable during the month", "Total Monthly Wages",
                "Reason Code for Zero workings days(numeric only; provide 0 for all other reasons- Click on the link "
                "for reference)", " Last Working Day( Format DD/MM/YYYY  or DD-MM-YYYY)"]


def esic_rows(rows: list[tuple[dict, dict]]) -> list[list]:
    out = []
    for e, l in rows:
        if not l.get("esic_wages"):
            continue
        last = ""
        if e.get("dol"):
            last = dt.date.fromisoformat(e["dol"]).strftime("%d/%m/%Y")
        days = l.get("paid_days") or 0
        out.append([e.get("esic_ip") or "", re.sub(r"[^A-Za-z ]", "", e["name"]).strip(),
                    int(days) if float(days).is_integer() else days, rnd(l["esic_wages"]),
                    0 if days else 1, last])
    return out


def write_esic(path: str, rows: list[list]) -> str:
    """ESIC portal wants Excel 97-2003 (.xls). Falls back to .xlsx if xlwt is missing."""
    try:
        import xlwt
        wb = xlwt.Workbook()
        ws = wb.add_sheet("Sheet1")
        for j, h in enumerate(ESIC_HEADERS):
            ws.write(0, j, h)
        for i, r in enumerate(rows, 1):
            for j, v in enumerate(r):
                ws.write(i, j, v)
        wb.save(path)
        return path
    except ImportError:
        from openpyxl import Workbook
        path = path[:-4] + ".xlsx"
        wb = Workbook()
        ws = wb.active
        ws.append(ESIC_HEADERS)
        for r in rows:
            ws.append(r)
        wb.save(path)
        return path


# ------------------------------------------------------------------ salary register (Excel)
REG_COLS = [("code", "Code"), ("name", "Name"), ("designation", "Designation"), ("days_in_month", "Days"),
            ("lop", "LOP"), ("paid_days", "Paid days"), ("basic", "Basic"), ("hra", "HRA"), ("special", "Special"),
            ("other", "Other"), ("arrears", "Arrears"), ("bonus", "Bonus"), ("gross", "Gross"),
            ("epf_wages", "EPF wages"), ("ee_pf", "PF (EE 12%)"), ("ee_esic", "ESIC (EE)"), ("pt", "PT"),
            ("tds", "TDS"), ("advance", "Advance"), ("other_ded", "Other ded."), ("net", "Net pay"),
            ("er_epf", "ER EPF"), ("er_eps", "ER EPS"), ("edli", "EDLI"), ("er_esic", "ER ESIC"),
            ("bank_ac", "Bank a/c"), ("ifsc", "IFSC"), ("notes", "Notes")]


def register_xlsx(path: str, company: str, ym: str, rows: list[tuple[dict, dict]], admin: int,
                  st: dict) -> str:
    from .xl import Book
    d = month_end(ym)
    b = Book(company, f"Salary register {d:%B %Y}")
    data = []
    for e, l in rows:
        m = {**e, **l, "code": e["code"], "name": e["name"]}
        data.append([m.get(k) if k in ("code", "name", "designation", "bank_ac", "ifsc", "notes") else
                     (m.get(k) or 0) for k, _ in REG_COLS])
    money = tuple(i for i, (k, _) in enumerate(REG_COLS) if k not in ("code", "name", "designation", "days_in_month",
                                                                       "lop", "paid_days", "bank_ac", "ifsc", "notes"))
    b.sheet("Register", [h for _, h in REG_COLS], data, money_cols=money, total_cols=money,
            note="All rates from the Rules table for the month. PF admin charges are for the company, not per person.")
    t = totals([l for _, l in rows])
    b.kv("Summary", [("#Salary " + f"{d:%B %Y}", ""), ("Employees", len(rows)), ("Gross salary", t["gross"]),
                     ("Net pay (bank transfer)", t["net"]), ("#PF challan", ""), ("EE share 12%", t["ee_pf"]),
                     ("ER EPF", t["er_epf"]), ("ER EPS", t["er_eps"]), ("EDLI", t["edli"]), ("Admin charges", admin),
                     ("PF challan total", t["ee_pf"] + t["er_epf"] + t["er_eps"] + t["edli"] + admin),
                     ("#ESIC challan", ""), ("EE", t["ee_esic"]), ("ER", t["er_esic"]),
                     ("ESIC total", t["ee_esic"] + t["er_esic"]), ("#Other", ""), ("TDS on salary", t["tds"]),
                     ("Professional tax", t["pt"]), ("#Tally journal", "")] +
         [(f"{'Dr' if a > 0 else 'Cr'}  {led}", abs(a)) for led, a in
          journal_entries(st, [l for _, l in rows], admin,
                          {e["id"]: (e.get("tally_ledger") or e["name"]) for e, _ in rows})])
    return b.save(path)


# ------------------------------------------------------------------ payslip PDF
def payslip_pdf(path: str, st: dict, ym: str, e: dict, l: dict) -> str:
    from reportlab.lib.colors import Color
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from . import pdfinv
    F = "DV" if pdfinv.RUPEE != "Rs." else "Helvetica"
    FB = "DVB" if pdfinv.RUPEE != "Rs." else "Helvetica-Bold"
    d = month_end(ym)

    def dmy(v):
        try:
            return dt.date.fromisoformat(v).strftime("%d-%m-%Y")
        except (TypeError, ValueError):
            return v or ""
    c = canvas.Canvas(path, pagesize=A4)
    W, H = A4
    navy = Color(0.12, 0.22, 0.39)
    L, Rt = 18 * mm, W - 18 * mm
    y = H - 20 * mm
    c.setFont(FB, 14)
    c.setFillColor(navy)
    c.drawCentredString(W / 2, y, st.get("Company Name", ""))
    c.setFillColor(Color(0, 0, 0))
    c.setFont(F, 8.5)
    for t in (st.get("Company Address") or "").split("|"):
        y -= 11
        c.drawCentredString(W / 2, y, t.strip())
    y -= 18
    c.setFont(FB, 12)
    c.drawCentredString(W / 2, y, f"Payslip for {d:%B %Y}")
    y -= 10
    c.line(L, y, Rt, y)
    info = [("Employee code", e["code"]), ("Name", e["name"]), ("Designation", e.get("designation") or ""),
            ("Date of joining", dmy(e.get("doj"))), ("PAN", e.get("pan") or ""), ("UAN", e.get("uan") or ""),
            ("ESIC IP no", e.get("esic_ip") or ""), ("Bank a/c", e.get("bank_ac") or ""),
            ("Days in month", str(l["days_in_month"])), ("Paid days", f"{l['paid_days']:g}"),
            ("Loss of pay days", f"{float(l.get('lop') or 0):g}"), ("Tax regime", e.get("regime") or "New")]
    y -= 16
    for i, (k, v) in enumerate(info):
        col = i % 2
        x0 = L + col * (Rt - L) / 2
        c.setFont(F, 9)
        c.drawString(x0, y, k)
        c.setFont(FB, 9)
        c.drawString(x0 + 34 * mm, y, str(v))
        if col == 1:
            y -= 14
    y -= 6
    earn = [(EARN_LABEL[k], l[k]) for k in EARN if l.get(k)] + \
           [(n, l.get(k)) for n, k in (("Arrears", "arrears"), ("Bonus", "bonus")) if l.get(k)]
    ded = [(n, l.get(k)) for n, k in (("Provident fund", "ee_pf"), ("ESIC", "ee_esic"), ("Professional tax", "pt"),
                                     ("Income tax (TDS)", "tds"), ("Advance recovery", "advance"),
                                     ("Other deductions", "other_ded")) if l.get(k)]
    mid = (L + Rt) / 2
    c.setFillColor(navy)
    c.rect(L, y - 4, Rt - L, 16, fill=1, stroke=0)
    c.setFillColor(Color(1, 1, 1))
    c.setFont(FB, 9.5)
    c.drawString(L + 4, y + 1, "Earnings")
    c.drawRightString(mid - 4, y + 1, "Rs")
    c.drawString(mid + 4, y + 1, "Deductions")
    c.drawRightString(Rt - 4, y + 1, "Rs")
    c.setFillColor(Color(0, 0, 0))
    y -= 18
    for i in range(max(len(earn), len(ded))):
        c.setFont(F, 9.5)
        if i < len(earn):
            c.drawString(L + 4, y, earn[i][0])
            c.drawRightString(mid - 4, y, f"{rnd(earn[i][1]):,}")
        if i < len(ded):
            c.drawString(mid + 4, y, ded[i][0])
            c.drawRightString(Rt - 4, y, f"{rnd(ded[i][1]):,}")
        y -= 14
    c.line(L, y + 8, Rt, y + 8)
    c.setFont(FB, 9.5)
    tot_ded = sum(rnd(v) for _, v in ded)
    c.drawString(L + 4, y - 4, "Gross earnings")
    c.drawRightString(mid - 4, y - 4, f"{rnd(l['gross']):,}")
    c.drawString(mid + 4, y - 4, "Total deductions")
    c.drawRightString(Rt - 4, y - 4, f"{tot_ded:,}")
    y -= 28
    c.setFillColor(Color(0.92, 0.96, 0.93))
    c.rect(L, y - 6, Rt - L, 22, fill=1, stroke=0)
    c.setFillColor(Color(0, 0, 0))
    c.setFont(FB, 11)
    c.drawString(L + 4, y + 1, "Net pay")
    c.drawRightString(Rt - 4, y + 1, f"Rs {rnd(l['net']):,}")
    y -= 20
    c.setFont(F, 9)
    c.drawString(L + 4, y, words_inr(Decimal(rnd(l["net"]))).replace("INR", "Rupees"))
    y -= 22
    c.setFont(F, 8)
    c.setFillColor(Color(0.4, 0.4, 0.4))
    c.drawString(L, y, f"Employer contributions (not deducted from pay): PF Rs {rnd(l['er_epf']) + rnd(l['er_eps']):,}"
                       f" (EPS Rs {rnd(l['er_eps']):,}), EDLI Rs {rnd(l['edli']):,}, ESIC Rs {rnd(l['er_esic']):,}")
    y -= 12
    c.drawString(L, y, "This is a computer-generated payslip and does not need a signature.")
    c.showPage()
    c.save()
    return path
