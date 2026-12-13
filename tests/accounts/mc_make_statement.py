"""A made-up bank statement (Excel) for the Mangalnath & Clump Desk tests: python mc_make_statement.py out.xlsx [account]
CC account, August 2026, balance shown Dr; the fake Tally (mc_mock_tally.py) has 35,932 Dr on 31-Jul."""
import sys

from openpyxl import Workbook

LINES = [
    ("03-08-2026", "NEFT STONE TRADERS UCBAH26300", 20000.00, 0),
    ("05-08-2026", "SERVICE CHRG NEFT", 5.00, 0),
    ("07-08-2026", "MPAYIMPSPTRTR7001 SBIN XX213608IMPS", 3000.00, 0),
    ("10-08-2026", "NEFT CMS999 COMMISSIONER CITY CORPORATION", 0, 90000.00),
    ("12-08-2026", "UPI/6201/RAM LABOUR/ram@ybl", 1500.00, 0),
    ("31-08-2026", "12345:Int.Coll:01082026 to 31082026", 950.00, 0),
]
out, account = sys.argv[1], (sys.argv[2] if len(sys.argv) > 2 else "11112222333344")
wb = Workbook()
ws = wb.active
ws.append(["UCO BANK - Statement of Account"])
ws.append([f"Account Number : {account}"])
ws.append(["Tran Date", "Particulars", "Chq/Ref No", "Withdrawal", "Deposit", "Balance"])
bal = -35932.00
for d, n, w, c in LINES:
    bal = round(bal + c - w, 2)
    ws.append([d, n, "", f"{w:,.2f}" if w else "", f"{c:,.2f}" if c else "", f"{abs(bal):,.2f} {'Dr' if bal < 0 else 'Cr'}"])
wb.save(out)
