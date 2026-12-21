"""Made-up sheets for the Advitiya window tests (tests/accounts/advitiya-engine.test.mjs, advitiya-window-ui.mjs).

    python3 advitiya_make_sheets.py out.xlsx daysheet|daysheet5|salary|vouchers
daysheet5 has a fifth bill whose remark the desk cannot understand (staff choose cash / UPI on screen).
"""
import datetime as dt
import sys

from openpyxl import Workbook

out, kind = sys.argv[1], sys.argv[2]
wb = Workbook()
ws = wb.active
day = dt.date(2026, 11, 2)
if kind.startswith("daysheet"):
    ws.title = "Nov"
    rows = [["Date", "Patient Name", "Bill No", "Amount", "Remark"],
            [day, "A", "1", 500, None], [day, "B", "2", 700, "Paytm"], [day, "C", "3", 1000, "cash 400 paytm 600"],
            [day, "D", "4", 1500, "Madhuban"]]
    if kind == "daysheet5":
        rows += [[day, "E", "5", 300, "ref Dr X"], ["Total", None, None, 4000, None]]
    else:
        rows += [["Total", None, None, 3700, None]]
elif kind == "vouchers":
    rows = [["Date", "Voucher No", "Description", "Amount", "Paid by", "Party"],
            [dt.date(2026, 8, 3), "11", "Petrol for ambulance car", 500, "Cash", None],
            [dt.date(2026, 8, 5), "13", "X-ray films", 12500, "Bank", "Shree Medical Agencies"]]
elif kind == "rps":                         # a lender's repayment schedule as a PDF table (Bajaj-like layout)
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.platypus import SimpleDocTemplate, Table, TableStyle
    data = [["Inst. No", "Due Date", "Opening Principal", "Instl.Amt", "Principal", "Interest", "TDS Amount",
             "Closing Principal"],
            ["30", "02/09/2025", "1,00,000.00", "10,000.00", "7,000.00", "3,000.00", "0.00", "93,000.00"],
            ["42", "02/09/2026", "93,000.00", "10,000.00", "7,100.00", "2,900.00", "0.00", "85,900.00"]]
    t = Table(data)
    t.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, (0, 0, 0))]))
    SimpleDocTemplate(out, pagesize=landscape(A4)).build([t])
    sys.exit(0)
else:
    rows = [["Name", "Gross Salary", "EPF", "Employer PF", "Net Salary"], ["Ramesh Kumar", 15000, 1800, 1800, 13200]]
for r in rows:
    ws.append(r)
wb.save(out)
