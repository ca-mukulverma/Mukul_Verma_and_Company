"""Fake TallyPrime for the Mangalnath & Clump Desk tests (docs/ACCOUNTS.md section 5), copied from the mvc-desk repo's
tests/mock_tally.py. Two companies with the client pack's company names, but made-up data only (made-up GSTINs,
accounts, ledgers, vouchers).

Behaves like the real one where it matters:
  * GET / answers 'TallyPrime Server is Running';
  * the Company collection lists only LOADED companies, plus one blank entry (as real TallyPrime does);
  * a request for a company that is not loaded gets an empty answer (no data, no error), as seen on real Tally;
  * Ledger / Group / Voucher collections; vouchers filtered by the $Date formula; amounts with Tally's signs
    (a Dr line is minus);
  * imports: refused for a company that is not loaded, for an unknown ledger, or when Dr <> Cr; accepted vouchers
    are kept, so later reads see them (like Tally).
"""
from __future__ import annotations

import datetime as dt
import os
import re
import threading
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from xml.sax.saxutils import escape

GROUPS = {"Bank Accounts": "", "Bank OD A/c": "Loans (Liability)", "Loans (Liability)": "", "Sundry Debtors": "",
          "Sundry Creditors": "", "Suspense A/c": "", "Sales Accounts": "", "Indirect Expenses": "",
          "Indirect Incomes": "", "Duties & Taxes": "", "Current Assets": "", "Cash-in-Hand": "",
          "Deposits (Asset)": "", "Investments": "", "Labour Expenses": "Indirect Expenses",
          "Direct Incomes": "", "Direct Expenses": "", "Purchase Accounts": "", "Current Liabilities": "",
          "Secured Loans": "Loans (Liability)"}


def _company(gstin, banks, ledgers, vouchers=None):
    return {"gstin": gstin, "banks": banks, "ledgers": ledgers, "vouchers": vouchers or []}


def fresh_companies():
    if os.environ.get("MOCK_CLIENT") == "advitiya":
        return advitiya()
    return {
        "SHRI MANGALNATH CONSTRUCTIONS": _company(
            "23AAAAA1111A1Z5",
            [("ALPHA BANK CC", "11112222333344", "ABCD0001111")],
            [  # name, group, opening (Tally sign: Dr minus), billwise
                ("ALPHA BANK CC", "Bank OD A/c", 50000.0, False), ("CITY CORPORATION", "Sundry Debtors", -200000.0, True),
                ("STONE TRADERS", "Sundry Creditors", 0.0, True), ("SUSPENSE", "Suspense A/c", 0.0, False),
                ("SALES GST 18%", "Sales Accounts", 0.0, False), ("BANK CHARGES", "Indirect Expenses", 0.0, False),
                ("BANK INTEREST CC", "Indirect Expenses", 0.0, False), ("INPUT CGST @ 9%", "Duties & Taxes", 0.0, False),
                ("INPUT SGST @ 9%", "Duties & Taxes", 0.0, False), ("TDS RECEIVABLE", "Current Assets", 0.0, False),
                ("GST TDS RECEIVABLE", "Current Assets", 0.0, False),
                ("SECURITY DEPOSIT (CITY WORKS)", "Deposits (Asset)", 0.0, False),
                ("WITHHELD WITH CITY", "Deposits (Asset)", 0.0, False), ("RAM LABOUR", "Labour Expenses", 0.0, False),
                ("Cash", "Cash-in-Hand", 0.0, False),
            ],
            [  # history: date, type, number, narration, [(ledger, amount)]  (Dr = minus)
                ("20260410", "Payment", "1", "NEFT UCBAH261 STONE TRADERS PAYMENT", [("STONE TRADERS", -50000.0), ("ALPHA BANK CC", 50000.0)]),
                ("20260512", "Payment", "2", "mNEFTBARB0XXSTONE TRAD ERS UCBAH262", [("STONE TRADERS", -30000.0), ("ALPHA BANK CC", 30000.0)]),
                ("20260612", "Payment", "3", "NEFT STONE TRADERS", [("STONE TRADERS", -10000.0), ("ALPHA BANK CC", 10000.0)]),
                ("20260630", "Payment", "4", "12345:Int.Coll:01062026 to 30062026", [("BANK INTEREST CC", -900.0), ("ALPHA BANK CC", 900.0)]),
                ("20260701", "Payment", "5", "SERVICE CHRG NEFT", [("BANK CHARGES", -5.0), ("ALPHA BANK CC", 5.0)]),
                ("20260702", "Payment", "6", "SERVICE CHRG RTGS", [("BANK CHARGES", -25.0), ("ALPHA BANK CC", 25.0)]),
                ("20260703", "Payment", "7", "SERVICE CHRG IMPS", [("BANK CHARGES", -2.0), ("ALPHA BANK CC", 2.0)]),
                ("20260705", "Payment", "8", "MPAYIMPSPTRTR6097 SBIN XX213608IMPS", [("SUSPENSE", -2000.0), ("ALPHA BANK CC", 2000.0)]),
                ("20260706", "Receipt", "9", "UNKNOWN CREDIT 99", [("SUSPENSE", 7000.0), ("ALPHA BANK CC", -7000.0)]),
                ("20260707", "Receipt", "10", "NEFT CMS123 COMMISSIONER CITY CORPORATION", [("CITY CORPORATION", 100000.0), ("ALPHA BANK CC", -100000.0)]),
            ]),
        "CLUMP & COPPICE PRIVATE LIMITED": _company(
            "23BBBBB2222B1Z6",
            [("BETA BANK", "555566667777", "EFGH0002222")],
            [("BETA BANK", "Bank Accounts", -10000.0, False), ("FOREST OFFICE", "Sundry Debtors", 0.0, True),
             ("SUSPENSE ACCOUNT", "Suspense A/c", 0.0, False), ("SALES", "Sales Accounts", 0.0, False)]),
    }


def advitiya():
    """Advitiya Imaging desk tests (tests/accounts/advitiya_engine_test.py): made-up ledgers and history only."""
    return {"ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025 - (from 1-Apr-25)": _company(
        "",
        [("ALPHA BANK", "99998888777766", "ABCD0009999")],
        [("ALPHA BANK", "Bank Accounts", -100000.0, False), ("Cash", "Cash-in-Hand", -5000.0, False),
         ("UPI A/c", "Current Assets", 0.0, False), ("Sales - Diagnostic", "Sales Accounts", 0.0, False),
         ("UPI Charges", "Indirect Expenses", 0.0, False), ("Madhuban Hospital", "Sundry Debtors", 0.0, True),
         ("Petrol & Diesel", "Indirect Expenses", 0.0, False), ("Repairs & Maintenance", "Indirect Expenses", 0.0, False),
         ("Stationery & Printing", "Indirect Expenses", 0.0, False), ("Consumables Purchase", "Purchase Accounts", 0.0, False),
         ("Shree Medical Agencies", "Sundry Creditors", 0.0, True), ("Salary", "Indirect Expenses", 0.0, False),
         ("Salary Payable", "Current Liabilities", 0.0, False),
         ("EPF Payable (Employee Contribution)", "Current Liabilities", 0.0, False),
         ("EPF Payable (Employer Contribution)", "Current Liabilities", 0.0, False),
         ("EPF (Employer Contribution)", "Indirect Expenses", 0.0, False), ("Ramesh Kumar", "Current Liabilities", 0.0, False),
         ("Bajaj Finance Loan", "Secured Loans", 300000.0, False),
         ("Interest on Bajaj Finance Loan", "Indirect Expenses", 0.0, False),
         ("TDS Payable 194J", "Duties & Taxes", 0.0, False), ("TDS Payable 194A", "Duties & Taxes", 0.0, False),
         ("Dr. Anil Sharma", "Sundry Creditors", 0.0, True), ("Suspense", "Suspense A/c", 0.0, False)],
        [("20261001", "Receipt", "1", "Cash sales 1 Oct", [("Cash", -3000.0), ("Sales - Diagnostic", 3000.0)]),
         ("20261005", "Journal", "1", "Bajaj interest Oct", [("Interest on Bajaj Finance Loan", -2500.0),
                                                              ("Bajaj Finance Loan", 2500.0)]),
         ("20261005", "Payment", "1", "ACH BAJAJ FINANCE EMI", [("Bajaj Finance Loan", -10000.0), ("ALPHA BANK", 10000.0)]),
         ("20261012", "Receipt", "2", "PAYTM SETTLEMENT", [("ALPHA BANK", -4900.0), ("UPI A/c", 4900.0)]),
         # last year, in the client's own way (made-up amounts): learnt by 'Learn from Tally'
         ("20250405", "Receipt", "3", "", [("Cash", -60000.0), ("Sales - Diagnostic", 60000.0)]),
         ("20250405", "Receipt", "4", "", [("UPI A/c", -40000.0), ("Sales - Diagnostic", 40000.0)]),
         ("20250406", "Receipt", "5", "", [("UPI A/c", -30000.0), ("Sales - Diagnostic", 30000.0)]),
         ("20250406", "Journal", "2", "", [("UPI Charges", -51.66), ("UPI A/c", 51.66)]),
         ("20250410", "Sales", "1", "", [("Madhuban Hospital", -5000.0), ("Sales - Diagnostic", 5000.0)]),
         ("20250430", "Journal", "3", "being salary booked for april month",
          [("Salary", -23000.0), ("Ramesh Kumar", 13200.0), ("Salary Payable", 9800.0)]),
         ("20250430", "Journal", "4", "being tds booked for consultancy service",
          [("Dr. Anil Sharma", -5000.0), ("TDS Payable 194J", 5000.0)])])}


class State:
    def __init__(self):
        self.reset()

    def reset(self):
        self.companies = fresh_companies()
        self.loaded = set(self.companies)
        self.imports: list[tuple[str, str]] = []
        self.refuse_next = False


STATE = State()
COMPANIES = STATE.companies          # kept for older tests


def _company_of(body: str) -> str:
    m = re.search(r"<SVCURRENTCOMPANY>(.*?)</SVCURRENTCOMPANY>", body, re.S)
    return (m.group(1) if m else "").replace("&amp;", "&").strip()


def _loaded(name: str) -> str | None:
    for c in STATE.loaded:
        if c.upper() == name.upper():
            return c
    return None


def _dates(body: str):
    ds = re.findall(r'\$\$Date:&quot;(\d{1,2}-[A-Za-z]{3}-\d{4})&quot;|\$\$Date:"(\d{1,2}-[A-Za-z]{3}-\d{4})"', body)
    ds = [a or b for a, b in ds]
    if len(ds) >= 2:
        f = lambda s: dt.datetime.strptime(s, "%d-%b-%Y").strftime("%Y%m%d")
        return f(ds[0]), f(ds[1])
    return None, None


def _voucher_xml(i, v):
    date, typ, no, narr, lines = v
    les = "".join(f"<ALLLEDGERENTRIES.LIST><LEDGERNAME>{escape(l)}</LEDGERNAME><AMOUNT>{a:.2f}</AMOUNT>"
                  "</ALLLEDGERENTRIES.LIST>" for l, a in lines)
    return (f"<VOUCHER><DATE>{date}</DATE><VOUCHERTYPENAME>{typ}</VOUCHERTYPENAME><VOUCHERNUMBER>{no}</VOUCHERNUMBER>"
            f"<MASTERID>{i + 1}</MASTERID><NARRATION>{escape(narr)}</NARRATION>{les}</VOUCHER>")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, text: str):
        data = text.encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/xml; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self._send("<RESPONSE>TallyPrime Server is Running</RESPONSE>")

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode("utf-8")
        if "<TALLYREQUEST>Import Data</TALLYREQUEST>" in body:
            return self._send(self._import(body))
        if "<TYPE>Company</TYPE>" in body:
            items = "".join(f'<COMPANY NAME="{escape(n)}"><NAME>{escape(n)}</NAME></COMPANY>' for n in sorted(STATE.loaded))
            return self._send(f"<ENVELOPE><BODY><DATA><COLLECTION>{items}<COMPANY/></COLLECTION></DATA></BODY></ENVELOPE>")
        comp = _loaded(_company_of(body))
        data = STATE.companies.get(comp) if comp else None
        inner = ""
        if data and "<TYPE>Ledger</TYPE>" in body and "GroupBank" in body:
            inner = "".join(f'<LEDGER NAME="{escape(n)}"><PARENT>Bank Accounts</PARENT><BANKDETAILS>{a}</BANKDETAILS>'
                            f"<IFSCODE>{i}</IFSCODE></LEDGER>" for n, a, i in data["banks"])
        elif data and "<TYPE>Ledger</TYPE>" in body:
            inner = "".join(f'<LEDGER NAME="{escape(n)}"><PARENT>{escape(p)}</PARENT><OPENINGBALANCE>{o:.2f}'
                            f"</OPENINGBALANCE><CLOSINGBALANCE>0</CLOSINGBALANCE><ISBILLWISEON>{'Yes' if b else 'No'}"
                            "</ISBILLWISEON></LEDGER>" for n, p, o, b in data["ledgers"])
        elif data and "<TYPE>Group</TYPE>" in body:
            inner = "".join(f'<GROUP NAME="{escape(g)}"><PARENT>{escape(p)}</PARENT></GROUP>' for g, p in GROUPS.items())
        elif data and "CMPGSTIN" in body:
            inner = f"<VOUCHER><CMPGSTIN>{data['gstin']}</CMPGSTIN></VOUCHER>" * 3
        elif data and "<TYPE>Voucher</TYPE>" in body:
            d1, d2 = _dates(body)
            inner = "".join(_voucher_xml(i, v) for i, v in enumerate(data["vouchers"])
                            if not d1 or d1 <= v[0] <= d2)
        self._send(f"<ENVELOPE><BODY><DATA><COLLECTION>{inner}</COLLECTION></DATA></BODY></ENVELOPE>")

    def _import(self, body: str) -> str:
        comp = _loaded(_company_of(body))

        def refuse(why):
            return ("<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><EXCEPTIONS>0</EXCEPTIONS>"
                    f"<LINEERROR>{escape(why)}</LINEERROR></RESPONSE>")
        if not comp:
            return refuse("Could not find Company")
        if STATE.refuse_next:
            STATE.refuse_next = False
            return refuse("Ledger 'X' does not exist")
        data = STATE.companies[comp]
        m = re.search(r"<VOUCHER .*?</VOUCHER>", body, re.S)
        if m:
            v = ET.fromstring(m.group(0))
            names = {l[0] for l in data["ledgers"]}
            lines = [((e.findtext("LEDGERNAME") or ""), float(e.findtext("AMOUNT") or 0))
                     for e in v.iter("ALLLEDGERENTRIES.LIST")]
            bad = [l for l, _ in lines if l not in names]
            if bad:
                return refuse(f"Ledger '{bad[0]}' does not exist!")
            if abs(sum(a for _, a in lines)) > 0.005:
                return refuse("Voucher totals do not match!")
            for e in v.iter("ALLLEDGERENTRIES.LIST"):
                dr = (e.findtext("ISDEEMEDPOSITIVE") or "") == "Yes"
                if dr != (float(e.findtext("AMOUNT") or 0) < 0):
                    return refuse("ISDEEMEDPOSITIVE does not match the amount sign")
            typ = v.findtext("VOUCHERTYPENAME") or v.get("VCHTYPE")
            no = str(1 + sum(1 for x in data["vouchers"] if x[1] == typ))
            data["vouchers"].append((v.findtext("DATE"), typ, no, v.findtext("NARRATION") or "", lines))
        STATE.imports.append((comp, body))
        return (f"<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS>"
                f"<LASTVCHID>{len(STATE.imports)}</LASTVCHID></RESPONSE>")


def start(port: int = 0) -> tuple[ThreadingHTTPServer, str]:
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


if __name__ == "__main__":
    s, url = start(int(os.environ.get("MOCKPORT", "9900")))
    print("Fake Tally on", url, flush=True)
    s.serve_forever()
