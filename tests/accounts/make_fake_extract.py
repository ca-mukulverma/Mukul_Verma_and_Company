"""Build a SYNTHETIC Tally extract for tests/mock_tally.py, so tests run without client data.

Ledger names match the settings and seed.json; amounts, bills and vouchers are made up.
Usage: python tests/make_fake_extract.py <out-folder>
"""
import json
import os
import sys
from xml.sax.saxutils import escape, quoteattr

HERE = os.path.dirname(os.path.abspath(__file__))
SEED = json.load(open(os.path.join(HERE, "..", "..", "accounts-engine", "gudakesa", "gk", "assets", "seed.json"), encoding="utf-8"))

GROUPS = {  # name -> parent
    "Sundry Debtors": "Current Assets", "Sundry Creditors": "Current Liabilities",
    "Duties & Taxes": "Current Liabilities", "Provisions": "Current Liabilities", "Bank Accounts": "Current Assets",
    "Loans & Advances (Asset)": "Current Assets", "Sales Accounts": "Primary", "Purchase Accounts": "Primary",
    "Indirect Expenses": "Primary", "Direct Expenses": "Primary", "Indirect Incomes": "Primary",
    "Current Assets": "Primary", "Current Liabilities": "Primary",
    "Salary Payable": "Current Liabilities", "Suspense A/c": "Primary",   # as in Gudakesa's real Tally
}
LEDGERS = {
    # sales / GST / misc (names from Settings)
    "SOFTWARES": "Sales Accounts", "Consulting Services Receipt": "Sales Accounts",
    "Output IGST@18%": "Duties & Taxes", "OUTPUT CGST@ 9%": "Duties & Taxes", "OUTPUT SGST @9%": "Duties & Taxes",
    "Input IGST@18%": "Duties & Taxes", "Input CGST@9%": "Duties & Taxes", "Input SGST@9%": "Duties & Taxes",
    "Round Off": "Indirect Expenses", "TDS Recivable 26-27": "Loans & Advances (Asset)",
    "Software Licence Purchase": "Indirect Expenses", "Input IGST RCM 18%": "Duties & Taxes",
    "IGST RCM Payable": "Duties & Taxes", "GST Interest": "Indirect Expenses", "Late Fee on GST": "Indirect Expenses",
    "Tds 194J": "Duties & Taxes", "Tds 194C": "Duties & Taxes", "Tds 194I": "Duties & Taxes",
    "Tds- Salary": "Duties & Taxes", "Interest on TDS": "Indirect Expenses",
    "Atlassian Invoice": "Indirect Expenses", "BANK CHARGES": "Indirect Expenses", "Office Rent": "Indirect Expenses",
    # payroll
    "Salary Expenses": "Indirect Expenses", "Employer PF Contribution": "Indirect Expenses",
    "Employer ESIC Contribution": "Indirect Expenses", "EPF Administration Charges": "Indirect Expenses",
    # one ledger per employee under the group Salary Payable (Meena Sharma is missing on purpose: the Desk creates it)
    "Asha Rao": "Salary Payable", "Ravi Kumar": "Salary Payable", "EPF Payable": "Salary Payable",
    "Other  Deduction": "Salary Payable", "ESIC Payable": "Duties & Taxes",
    "Professional Tax Payable": "Duties & Taxes", "Staff Advance": "Loans & Advances (Asset)",
    "Suspense": "Suspense A/c",
    # creditors (made up)
    "Atlassian Pty Ltd": "Sundry Creditors", "Figma Inc": "Sundry Creditors", "Sharma Properties": "Sundry Creditors",
    "Quick Couriers": "Sundry Creditors",
}
for b in SEED["banks"]:
    LEDGERS[b["tally_ledger"]] = "Bank Accounts"
for c in SEED["customers"]:
    LEDGERS[c["ledger"]] = "Sundry Debtors"

# made-up open bills: (party, bill, date, pending amount)
BILLS = [("MICROGENESIS TECHSOFT PRIVATE LIMITED", "GTPL/26-27/030", "20261001", 159300.00),
         ("SOFTMART SOLUTIONS", "GTPL/26-27/041", "20261015", 118000.00),
         ("MATRIX COMSEC PVT LTD", "GTPL/26-27/043", "20261020", 236000.00)]


def ledger_xml(name, parent):
    c = next((c for c in SEED["customers"] if c["ledger"] == name), None)
    mail = ""
    if c:
        mail = (f"<LEDMAILINGDETAILS.LIST><MAILINGNAME>{escape(c.get('print_name') or name)}</MAILINGNAME>"
                f"<STATE>{escape(c.get('state') or '')}</STATE><PINCODE>{escape(c.get('pin') or '')}</PINCODE>"
                "</LEDMAILINGDETAILS.LIST>")
    bw = "<ISBILLWISEON>Yes</ISBILLWISEON>" if parent in ("Sundry Debtors", "Sundry Creditors") else ""
    return (f"<TALLYMESSAGE><LEDGER NAME={quoteattr(name)}><NAME.LIST><NAME>{escape(name)}</NAME></NAME.LIST>"
            f"<PARENT>{escape(parent)}</PARENT>{bw}{mail}</LEDGER></TALLYMESSAGE>")


def masters():
    g = "".join(f"<TALLYMESSAGE><GROUP NAME={quoteattr(n)}><NAME>{escape(n)}</NAME><PARENT>"
                f"{escape('' if p == 'Primary' else p)}</PARENT></GROUP></TALLYMESSAGE>" for n, p in GROUPS.items())
    l = "".join(ledger_xml(n, p) for n, p in LEDGERS.items())
    return f"<ENVELOPE><BODY><IMPORTDATA><REQUESTDATA>{g}{l}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>"


def sale(no, date, party, taxable):
    igst = round(taxable * 0.18, 2)
    tot = taxable + igst
    return (f'<VOUCHER VCHTYPE="Sales"><GUID>fake-{no}</GUID><DATE>{date}</DATE><VOUCHERTYPENAME>Sales'
            f"</VOUCHERTYPENAME><VOUCHERNUMBER>GTPL/26-27/{no:03d}</VOUCHERNUMBER>"
            f"<PARTYLEDGERNAME>{escape(party)}</PARTYLEDGERNAME>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{escape(party)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes"
            f"</ISDEEMEDPOSITIVE><AMOUNT>-{tot:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>SOFTWARES</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>"
            f"<AMOUNT>{taxable:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST>"
            f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>Output IGST@18%</LEDGERNAME><ISDEEMEDPOSITIVE>No"
            f"</ISDEEMEDPOSITIVE><AMOUNT>{igst:.2f}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>")


def vouchers(month, nos):
    body = "".join(sale(n, f"2026{month:02d}{(n % 27) + 1:02d}", BILLS[n % 3][0], 100000 + n * 1000) for n in nos)
    return f"<ENVELOPE><BODY><DATA><COLLECTION>{body}</COLLECTION></DATA></BODY></ENVELOPE>"


def bills():
    out = ""
    for party, bill, d, amt in BILLS:
        out += (f"<BILLFIXED><BILLDATE>{d[6:]}-{['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][int(d[4:6])]}-{d[:4]}"
                f"</BILLDATE><BILLREF>{escape(bill)}</BILLREF><BILLPARTY>{escape(party)}</BILLPARTY></BILLFIXED>"
                f"<BILLCL>-{amt:.2f}</BILLCL><BILLDUE>30 Days</BILLDUE>")
    return f"<ENVELOPE>{out}</ENVELOPE>"


def main(out):
    os.makedirs(out, exist_ok=True)
    files = {"10_all_masters.xml": masters(), "20_vouchers_2026_10_collection.xml": vouchers(10, range(30, 44)),
             "20_vouchers_2026_11_daybook.xml": vouchers(11, range(44, 46)),
             "31_billsreceivable.xml": bills(), "30_trial_balance.xml": "<ENVELOPE></ENVELOPE>"}
    for n, t in files.items():
        with open(os.path.join(out, n), "w", encoding="utf-8") as f:
            f.write(t)
    print(f"fake extract written to {out}: {len(LEDGERS)} ledgers, {len(BILLS)} open bills")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "fake_extract")
