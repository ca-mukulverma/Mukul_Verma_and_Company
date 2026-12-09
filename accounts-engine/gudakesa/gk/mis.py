"""MIS for MVC and for the client's directors (1.4.0: made automatically every day, much more detail).

Sheets: Dashboard (headline figures with last month / this month), Profit & loss by month, Sales by month, Sales
by customer (month-wise), Collections and payments by month, Receivables ageing + open bills, Payables, Bank & cash,
Expenses by month, GST by month, Statutory balances, Top suppliers, Deal margin, Work pending in the Desk.
Also a one-page PDF summary for the client.
"""
from __future__ import annotations

import collections
import datetime as dt

from .bank import money, pdate
from .gst import amt, ledger_groups
from .xl import Book

BANKS = ("Bank Accounts", "Bank OD A/c", "Cash-in-Hand")


def _kind(ch: list[str]) -> str:
    for g, k in (("Sales Accounts", "sales"), ("Direct Incomes", "dinc"), ("Indirect Incomes", "iinc"),
                 ("Purchase Accounts", "purch"), ("Direct Expenses", "dexp"), ("Indirect Expenses", "iexp")):
        if g in ch:
            return k
    return ""


def build(tables: dict, masters: dict, bills: list[dict], invoices: list[dict], purchases: list[dict],
          d1: dt.date, d2: dt.date, as_on: dt.date | None = None, balances: dict | None = None,
          extras: dict | None = None) -> dict:
    """balances = {ledger: closing balance, Dr positive} on as_on (Tally); extras = Desk figures (pending work)."""
    as_on = as_on or dt.date.today()
    balances = balances or {}
    extras = extras or {}
    lpar, chain = ledger_groups(masters)
    vch = {v["VCH_KEY"]: v for v in tables.get("Vouchers", [])}
    by_v = collections.defaultdict(list)
    for le in tables.get("LedgerEntries", []):
        by_v[le["VCH_KEY"]].append(le)
    pl = collections.defaultdict(lambda: collections.defaultdict(float))       # kind -> month -> amount (+ = income)
    sales_c = collections.defaultdict(lambda: collections.defaultdict(float))
    exp_m = collections.defaultdict(lambda: collections.defaultdict(float))
    gst_m = collections.defaultdict(lambda: collections.defaultdict(float))
    coll_m = collections.defaultdict(float)
    paid_m = collections.defaultdict(float)
    bank_in = collections.defaultdict(float)
    bank_out = collections.defaultdict(float)
    supp = collections.defaultdict(float)
    bills_n = collections.defaultdict(int)
    p1, p2 = d1.strftime("%Y%m%d"), d2.strftime("%Y%m%d")
    for key, ls in by_v.items():
        v = vch.get(key, {})
        if v.get("ISCANCELLED") == "Yes" or v.get("ISOPTIONAL") == "Yes":
            continue
        d = v.get("DATE", "")
        if not d or not (p1 <= d <= p2):
            continue
        m = d[:4] + "-" + d[4:6]
        chs = {le.get("LEDGERNAME", ""): chain(le.get("LEDGERNAME", "")) for le in ls}
        bank_amt = sum(-amt(le) for le in ls if any(g in chs[le.get("LEDGERNAME", "")] for g in BANKS))
        has_sale = False
        for le in ls:
            led = le.get("LEDGERNAME", "")
            ch = chs[led]
            a = amt(le)                                        # credit positive
            k = _kind(ch)
            if k:
                pl[k][m] += a
                if k == "sales":
                    has_sale = True
                    sales_c[v.get("PARTYLEDGERNAME", "") or "?"][m] += a
                if k in ("purch", "dexp", "iexp"):
                    exp_m[led][m] += -a
            if "Duties & Taxes" in ch:
                n = led.upper()
                if "GST" in n and "INPUT" in n:
                    gst_m["Input"][m] += -a                    # debit = input tax
                elif "GST" in n and ("OUTPUT" in n or "PAYABLE" in n):
                    gst_m["Output"][m] += a
            if any(g in ch for g in BANKS):
                (bank_in if -a > 0 else bank_out)[led] += abs(a)
            if bank_amt > 0 and "Sundry Debtors" in ch and a > 0:
                coll_m[m] += a
            if bank_amt < 0 and "Sundry Creditors" in ch and a < 0:
                paid_m[m] += -a
            if "Sundry Creditors" in ch and a > 0 and not bank_amt:
                supp[led] += a
        if has_sale:
            bills_n[m] += 1
    months = []
    cur = dt.date(d1.year, d1.month, 1)
    while cur <= min(d2, as_on) or not months:
        months.append(cur.strftime("%Y-%m"))
        cur = dt.date(cur.year + (cur.month == 12), cur.month % 12 + 1, 1)
        if cur > d2:
            break

    def g(k, m):
        return round(pl[k].get(m, 0.0), 2)
    pl_rows = []
    for m in months:
        sales, dinc, iinc = g("sales", m), g("dinc", m), g("iinc", m)
        purch, dexp, iexp = -g("purch", m), -g("dexp", m), -g("iexp", m)
        gp = round(sales + dinc - purch - dexp, 2)
        net = round(gp + iinc - iexp, 2)
        pl_rows.append([m, sales, dinc, purch, dexp, gp, iinc, iexp, net,
                        round(net / sales * 100, 1) if sales else None])
    tot = [round(sum(r[i] or 0 for r in pl_rows), 2) for i in range(1, 9)]
    # receivables ageing (Tally bills)
    age = []
    buckets = collections.defaultdict(lambda: [0.0] * 5)
    for b in bills:
        pend = -money(b.get("BILLCL"))           # Tally: negative closing = debit = receivable
        bd = pdate(b.get("BILLDATE"))
        if pend <= 0 or not bd:
            continue
        days = (as_on - bd).days
        i = 0 if days <= 30 else 1 if days <= 60 else 2 if days <= 90 else 3
        party = b.get("BILLPARTY", "")
        buckets[party][i] += pend
        buckets[party][4] += pend
        age.append([party, b.get("BILLREF", ""), bd, round(pend, 2), days, b.get("BILLDUE", "")])
    ageing = sorted(([p] + [round(x, 2) for x in v] for p, v in buckets.items()), key=lambda r: -r[5])
    # deal margin
    inv_by_no = {i["number"]: i for i in invoices}
    deals = []
    for p in purchases:
        if p.get("status") != "POSTED":
            continue
        sale = inv_by_no.get(p.get("sale_invoice_no") or "")
        st = sale["taxable"] if sale else None
        cost = float(p.get("inr_amount") or 0)
        deals.append([p.get("inv_date"), p.get("vendor"), p.get("inv_no"), p.get("end_customer"),
                      p.get("sale_invoice_no") or "", st, cost,
                      round(st - cost, 2) if st is not None else None,
                      round((st - cost) / st * 100, 1) if st else None])
    exp_rows = [[led] + [round(exp_m[led].get(m, 0), 2) for m in months] + [round(sum(exp_m[led].values()), 2)]
                for led in sorted(exp_m, key=lambda l: -sum(exp_m[l].values()))]
    cust_rows = [[c] + [round(sales_c[c].get(m, 0), 2) for m in months] + [round(sum(sales_c[c].values()), 2)]
                 for c in sorted(sales_c, key=lambda c: -sum(sales_c[c].values())) if sum(sales_c[c].values())]
    # balances on the day (Tally closing balances)
    def under(groups):
        return {n: v for n, v in balances.items() if any(gp in chain(n) for gp in groups)}
    bank_bal = sorted(([n, round(v, 2)] for n, v in under(BANKS).items()), key=lambda r: -abs(r[1]))
    debtors = under(("Sundry Debtors",))
    creditors = under(("Sundry Creditors",))
    pay_rows = sorted(([n, round(-v, 2)] for n, v in creditors.items() if round(-v, 2)), key=lambda r: -r[1])
    duties = under(("Duties & Taxes",))
    gst_bal = round(-sum(v for n, v in duties.items() if "GST" in n.upper()), 2)
    tds_pay = round(-sum(v for n, v in duties.items() if "TDS" in n.upper()), 2)
    tds_recv = round(sum(v for n, v in balances.items() if "TDS" in n.upper() and "Duties & Taxes" not in chain(n)
                         and v > 0), 2)
    stat_rows = ([[n, round(-v, 2), "payable" if v < 0 else "receivable / credit"] for n, v in sorted(duties.items())
                  if round(v, 2)] +
                 [[n, round(v, 2), "TDS deducted by customers"] for n, v in balances.items()
                  if "TDS" in n.upper() and "Duties & Taxes" not in chain(n) and round(v, 2)])
    gst_rows = [[m, round(gst_m["Output"].get(m, 0), 2), round(gst_m["Input"].get(m, 0), 2),
                 round(gst_m["Output"].get(m, 0) - gst_m["Input"].get(m, 0), 2)] for m in months]
    cash_rows = [[m, round(coll_m.get(m, 0), 2), round(paid_m.get(m, 0), 2), bills_n.get(m, 0)] for m in months]
    total_sales = round(sum(r[1] for r in pl_rows), 2)
    receivable = round(sum(r[5] for r in ageing), 2) if ageing else round(sum(v for v in debtors.values() if v > 0), 2)
    last3 = [r[1] for r in pl_rows[-3:]]
    per_day = sum(last3) / max(1, 30 * len(last3))
    this_m, prev_m = (pl_rows[-1] if pl_rows else None), (pl_rows[-2] if len(pl_rows) > 1 else None)
    growth = (round((this_m[1] - prev_m[1]) / prev_m[1] * 100, 1) if this_m and prev_m and prev_m[1] else None)
    top_supp = sorted(([n, round(v, 2)] for n, v in supp.items()), key=lambda r: -r[1])[:15]
    head = {
        "total_sales": total_sales, "total_receivable": receivable,
        "over_90": round(sum(r[4] for r in ageing), 2), "gross_profit": tot[4], "net_profit": tot[7],
        "net_margin": round(tot[7] / total_sales * 100, 1) if total_sales else None,
        "cash_bank": round(sum(r[1] for r in bank_bal), 2), "payable": round(sum(r[1] for r in pay_rows), 2),
        "gst_payable": gst_bal, "tds_payable": tds_pay, "tds_receivable": tds_recv,
        "dso": round(receivable / per_day) if per_day else None, "growth": growth,
        "this_month": this_m[0] if this_m else "", "this_month_sales": this_m[1] if this_m else 0,
        "last_month_sales": prev_m[1] if prev_m else 0,
        "collected": round(sum(coll_m.values()), 2), "paid": round(sum(paid_m.values()), 2),
        "bills": sum(bills_n.values()), "as_on": as_on.isoformat()}
    return {"sales_month": [[m, g("sales", m)] for m in months],
            "sales_customer": sorted(([c, round(sum(v.values()), 2)] for c, v in sales_c.items() if sum(v.values())),
                                     key=lambda r: -r[1]),
            "customer_month": cust_rows, "pl": pl_rows, "pl_total": tot,
            "ageing": ageing, "age_lines": age, "deals": deals, "expenses": exp_rows, "months": months,
            "bank": bank_bal, "bank_flow": sorted(([n, round(bank_in[n], 2), round(bank_out[n], 2)]
                                                    for n in set(bank_in) | set(bank_out)), key=lambda r: r[0]),
            "payables": pay_rows, "statutory": stat_rows, "gst_month": gst_rows, "cash_month": cash_rows,
            "top_suppliers": top_supp, "pending": extras.get("pending") or [], "head": head,
            "total_sales": total_sales, "total_receivable": receivable, "over_90": head["over_90"]}


def _pct(v) -> str:
    return "" if v is None else f"{v:+.1f}%" if isinstance(v, float) else str(v)


def write_excel(w: dict, path: str, st: dict, d1: dt.date, d2: dt.date) -> str:
    h = w["head"]
    bk = Book(f"{st.get('Company Name')} - MIS", f"{d1:%d-%m-%Y} to {d2:%d-%m-%Y} (as on {h['as_on']})")
    months = w["months"]
    mc = tuple(range(1, len(months) + 2))
    bk.sheet("Profit & loss by month", ["Month", "Sales", "Direct income", "Purchases", "Direct expenses",
                                        "Gross profit", "Other income", "Indirect expenses", "Net profit",
                                        "Net margin %"],
             w["pl"], [10, 15, 13, 14, 14, 15, 13, 15, 15, 10], (1, 2, 3, 4, 5, 6, 7, 8),
             note="From Tally entries of the period. Before depreciation / provisions not yet entered.",
             total_cols=(1, 2, 3, 4, 5, 6, 7, 8))
    bk.sheet("Sales by month", ["Month", "Taxable sales", "Bills made"],
             [[r[0], r[1], c[3]] for r, c in zip(w["sales_month"], w["cash_month"])], [10, 16, 10], (1,),
             total_cols=(1, 2))
    bk.sheet("Sales by customer", ["Customer"] + months + ["Total"], w["customer_month"],
             [44] + [13] * (len(months) + 1), mc, total_cols=mc)
    bk.sheet("Collections & payments", ["Month", "Received from customers", "Paid to suppliers", "Bills made"],
             w["cash_month"], [10, 20, 20, 10], (1, 2), total_cols=(1, 2, 3))
    bk.sheet("Receivables ageing", ["Customer", "0-30 days", "31-60", "61-90", "Over 90", "Total"], w["ageing"],
             [45, 14, 14, 14, 14, 15], (1, 2, 3, 4, 5), total_cols=(1, 2, 3, 4, 5))
    bk.sheet("Open bills", ["Customer", "Bill", "Bill date", "Pending", "Days", "Due"], w["age_lines"],
             [45, 18, 11, 14, 7, 12], (3,), total_cols=(3,))
    bk.sheet("Payables", ["Supplier", "We owe"], w["payables"], [45, 16], (1,), total_cols=(1,),
             note="Closing balances of Sundry Creditors in Tally (minus = advance paid).")
    bk.sheet("Bank & cash", ["Bank / cash ledger", "Balance now (Tally)"], w["bank"], [34, 18], (1,), total_cols=(1,))
    bk.sheet("Bank movement", ["Bank / cash ledger", "Money in (period)", "Money out (period)"], w["bank_flow"],
             [34, 18, 18], (1, 2), total_cols=(1, 2))
    bk.sheet("Expenses by month", ["Ledger"] + months + ["Total"], w["expenses"], [32] + [12] * (len(months) + 1),
             mc, total_cols=mc)
    bk.sheet("GST by month", ["Month", "Output GST", "Input GST (books)", "Net (before RCM)"], w["gst_month"],
             [10, 15, 17, 16], (1, 2, 3), total_cols=(1, 2, 3),
             note="From Tally's GST ledgers. The GST working / 2B match gives the figures for filing.")
    bk.sheet("Statutory balances", ["Ledger", "Amount", "What it is"], w["statutory"], [40, 16, 30], (1,))
    bk.sheet("Top suppliers", ["Supplier", "Bills booked in the period"], w["top_suppliers"], [45, 18], (1,),
             total_cols=(1,))
    bk.sheet("Deal margin", ["Purchase date", "Vendor", "Vendor invoice", "End customer", "Our sale invoice",
                             "Sale value", "Cost (INR)", "Margin", "Margin %"], w["deals"],
             [11, 18, 18, 30, 17, 14, 14, 14, 9], (5, 6, 7), total_cols=(5, 6, 7))
    bk.sheet("Work pending", ["What", "How many / amount"], w["pending"], [50, 18])
    bk.kv("Dashboard", [
        ("# Sales", "Amount", "Remark"),
        ("Taxable sales in the period", h["total_sales"], f"{h['bills']} bills"),
        (f"Sales in {h['this_month']}", h["this_month_sales"], f"vs last month {_pct(h['growth'])}"),
        ("Sales last month", h["last_month_sales"]),
        ("# Profit (from Tally entries)", "", ""),
        ("Gross profit", h["gross_profit"]),
        ("Net profit (before depreciation / provisions)", h["net_profit"], _pct(h["net_margin"]).lstrip("+")),
        ("# Money", "", ""),
        ("Bank + cash balance now", h["cash_bank"]),
        ("Received from customers in the period", h["collected"]),
        ("Paid to suppliers in the period", h["paid"]),
        ("Receivable now (Tally bills)", h["total_receivable"],
         f"about {h['dso']} days of sales" if h["dso"] is not None else ""),
        ("Of which over 90 days", h["over_90"]),
        ("We owe suppliers", h["payable"]),
        ("# Taxes", "", ""),
        ("GST payable (balance in Tally)", h["gst_payable"]),
        ("TDS payable (balance in Tally)", h["tds_payable"]),
        ("TDS deducted by customers (to claim)", h["tds_receivable"]),
        ("# Deals", "", ""),
        ("Deals with margin worked out", len([d for d in w["deals"] if d[7] is not None])),
        ("Total margin on those deals", round(sum(d[7] or 0 for d in w["deals"]), 2)),
    ], note="Made automatically by Gudakesa Desk from Tally. Check before sharing outside.")
    return bk.save(path)


def write_pdf(w: dict, path: str, st: dict, d1: dt.date, d2: dt.date) -> str:
    """One page for the client's directors: headline figures, profit by month, top customers, who owes us."""
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    from reportlab.lib.styles import getSampleStyleSheet
    from .billing import inr
    h = w["head"]
    ss = getSampleStyleSheet()
    doc = SimpleDocTemplate(path, pagesize=A4, leftMargin=14 * mm, rightMargin=14 * mm, topMargin=12 * mm,
                            bottomMargin=12 * mm)

    def money_(v):
        return "" if v in (None, "") else inr(v).split(".")[0]

    def tbl(rows, widths, head=True):
        t = Table(rows, colWidths=widths)
        style = [("FONTSIZE", (0, 0), (-1, -1), 8), ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
                 ("GRID", (0, 0), (-1, -1), 0.25, colors.HexColor("#D0D7E2")),
                 ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("TOPPADDING", (0, 0), (-1, -1), 3)]
        if head:
            style += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1F3864")),
                      ("TEXTCOLOR", (0, 0), (-1, 0), colors.white)]
        t.setStyle(TableStyle(style))
        return t
    el = [Paragraph(f"<b>{st.get('Company Name')}</b> - MIS summary", ss["Title"]),
          Paragraph(f"{d1:%d-%m-%Y} to {d2:%d-%m-%Y} &nbsp; (as on {dt.date.fromisoformat(h['as_on']):%d-%m-%Y})",
                    ss["Normal"]), Spacer(1, 6)]
    kp = [["Sales (period)", money_(h["total_sales"]), "Bank + cash now", money_(h["cash_bank"])],
          [f"Sales {h['this_month']}", f"{money_(h['this_month_sales'])}  ({_pct(h['growth'])})",
           "Receivable now", money_(h["total_receivable"])],
          ["Gross profit", money_(h["gross_profit"]), "Over 90 days", money_(h["over_90"])],
          ["Net profit*", money_(h["net_profit"]), "We owe suppliers", money_(h["payable"])],
          ["GST payable", money_(h["gst_payable"]), "TDS to claim", money_(h["tds_receivable"])]]
    el += [tbl(kp, [40 * mm, 48 * mm, 40 * mm, 48 * mm], head=False), Spacer(1, 8),
           Paragraph("<b>Profit by month</b>", ss["Heading4"]),
           tbl([["Month", "Sales", "Gross profit", "Expenses", "Net profit"]] +
               [[r[0], money_(r[1]), money_(r[5]), money_(r[7]), money_(r[8])] for r in w["pl"]],
               [30 * mm, 36 * mm, 36 * mm, 36 * mm, 36 * mm]), Spacer(1, 8),
           Paragraph("<b>Top customers</b>", ss["Heading4"]),
           tbl([["Customer", "Sales"]] + [[c[:60], money_(v)] for c, v in w["sales_customer"][:8]],
               [130 * mm, 44 * mm]), Spacer(1, 8),
           Paragraph("<b>Who owes us</b>", ss["Heading4"]),
           tbl([["Customer", "0-30", "31-60", "61-90", "Over 90", "Total"]] +
               [[r[0][:40], money_(r[1]), money_(r[2]), money_(r[3]), money_(r[4]), money_(r[5])]
                for r in w["ageing"][:8]], [64 * mm, 22 * mm, 22 * mm, 22 * mm, 22 * mm, 22 * mm]),
           Spacer(1, 6),
           Paragraph("* before depreciation and provisions not yet entered. Made by Gudakesa Desk (MVC & Company) "
                     "from Tally.", ss["Italic"])]
    doc.build(el)
    return path
