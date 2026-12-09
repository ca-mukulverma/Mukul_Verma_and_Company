"""Stand-in for TallyPrime built from a real extract (raw XML replies). For testing only."""
import os, re, sys
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, HTTPServer
RAW = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("GK_RAW", "raw_extract")
LOG = os.environ.get("MOCK_LOG", "/tmp/mock_imports.xml")
def raw(name): return open(os.path.join(RAW, name), encoding="utf-8").read()
MASTERS = raw("10_all_masters.xml")
LEDGERS = re.findall(r'<LEDGER NAME="([^"]+)"', MASTERS)
PARENTS = dict(re.findall(r'<LEDGER NAME="([^"]+)">.*?<PARENT>([^<]*)</PARENT>', MASTERS))
COMPANY = "Gudakesa Technologies Private Limited"
NEW_LEDGERS, SALES = [], []
MON = {m: i for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(), 1)}
VOUCHERS = []   # every voucher accepted, as dicts (tests can read them via the log file)


def check_import(b: str) -> list[str]:
    """Do what real Tally does before accepting: ledgers must exist, each voucher must balance (Dr = Cr),
    bill-wise allocations must add up to the ledger line."""
    errs = []
    body = re.sub(r"<(/?)UDF:", r"<\1UDF_", b)
    body = re.sub(r'xmlns:UDF="[^"]*"', "", body)
    root = ET.fromstring(body)
    known = set(LEDGERS) | set(NEW_LEDGERS)
    for v in root.iter("VOUCHER"):
        total = 0.0
        for le in list(v.findall("ALLLEDGERENTRIES.LIST")) + list(v.findall("LEDGERENTRIES.LIST")):
            name = (le.findtext("LEDGERNAME") or "").strip()
            amt = float(le.findtext("AMOUNT") or 0)
            total += amt
            if name not in known:
                errs.append(f"Ledger '{name}' does not exist!")
            deemed = (le.findtext("ISDEEMEDPOSITIVE") or "").strip()
            if deemed and (deemed == "Yes") != (amt < 0):
                errs.append(f"ISDEEMEDPOSITIVE does not match the sign for '{name}' ({amt})")
            bl = [float(x.findtext("AMOUNT") or 0) for x in le.findall("BILLALLOCATIONS.LIST")]
            if bl and abs(sum(bl) - amt) > 0.005:
                errs.append(f"Bill allocations {sum(bl):.2f} do not match ledger amount {amt:.2f} for '{name}'")
        if abs(total) > 0.005:
            errs.append(f"Voucher totals do not match! Dr/Cr difference {total:.2f}")
    return errs


class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(b"<RESPONSE>TallyPrime Server is Running</RESPONSE>")
    def do_POST(self):
        b = self.rfile.read(int(self.headers["Content-Length"])).decode()
        co = re.search(r"<SVCURRENTCOMPANY>([^<]*)</SVCURRENTCOMPANY>", b)
        if co and co.group(1).replace("&amp;", "&") != COMPANY and "Import Data" not in b:
            # what real Tally answers when the company name does not match an open company
            r = "<ENVELOPE><BODY><DATA><LINEERROR>Could not set &apos;SVCurrentCompany&apos; to &apos;" + co.group(1) + "&apos;</LINEERROR></DATA></BODY></ENVELOPE>"
            self.send_response(200); self.end_headers(); self.wfile.write(r.encode("utf-16")); return
        if "MVCCompanyList" in b:
            r = '<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="Gudakesa Technologies Private Limited"><NAME>Gudakesa Technologies Private Limited</NAME></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>'
        elif "MVCLed" in b:
            r = "<ENVELOPE><BODY><DATA><COLLECTION>" + "".join(f'<LEDGER NAME="{n}"><NAME>{n}</NAME><PARENT>{PARENTS.get(n, "")}</PARENT></LEDGER>' for n in LEDGERS + NEW_LEDGERS) + "</COLLECTION></DATA></BODY></ENVELOPE>"
        elif "MVCGrpP" in b:
            r = "<ENVELOPE><BODY><DATA><COLLECTION>" + "".join(f'<GROUP NAME="{n}"><NAME>{n}</NAME><PARENT>{p}</PARENT></GROUP>' for n, p in re.findall(r'<GROUP NAME="([^"]+)"><NAME>[^<]*</NAME><PARENT>([^<]*)</PARENT>', MASTERS)) + "</COLLECTION></DATA></BODY></ENVELOPE>"
        elif "List of Accounts" in b:
            # a file EMPTY_LOA in the extract folder makes this report come back empty (seen on some Tally setups)
            r = "<ENVELOPE></ENVELOPE>" if os.path.exists(os.path.join(RAW, "EMPTY_LOA")) else MASTERS
        elif "MVCSalesNos" in b:
            nos = re.findall(r"<VOUCHERNUMBER>(GTPL/26-27/\d+)</VOUCHERNUMBER>", raw("20_vouchers_2026_11_daybook.xml") + raw("20_vouchers_2026_10_collection.xml"))
            r = "<ENVELOPE><BODY><DATA><COLLECTION>" + "".join(f"<VOUCHER><VOUCHERNUMBER>{n}</VOUCHERNUMBER><DATE>20261102</DATE></VOUCHER>" for n in nos + SALES) + "</COLLECTION></DATA></BODY></ENVELOPE>"
        elif "MVCVch" in b:
            m = re.search(r"SVFROMDATE TYPE='Date'>\d+-(\w{3})-(\d{4})", b)
            f = f"20_vouchers_{m.group(2)}_{MON[m.group(1)]:02d}_collection.xml"
            f2 = f.replace("collection", "daybook")
            r = raw(f) if os.path.exists(os.path.join(RAW, f)) else raw(f2) if os.path.exists(os.path.join(RAW, f2)) else "<ENVELOPE></ENVELOPE>"
        elif "Bills Receivable" in b:
            r = raw("31_billsreceivable.xml")
        elif "Trial Balance" in b:
            r = raw("30_trial_balance.xml")
        elif "Import Data" in b:
            errs = check_import(b)
            if errs:
                r = ("<RESPONSE><CREATED>0</CREATED><ALTERED>0</ALTERED><ERRORS>1</ERRORS><EXCEPTIONS>0</EXCEPTIONS>"
                     + "".join(f"<LINEERROR>{e}</LINEERROR>" for e in errs) + "</RESPONSE>")
                self.send_response(200); self.end_headers(); self.wfile.write(r.encode("utf-16")); return
            with open(LOG, "a") as fh: fh.write(b + "\n\n")
            NEW_LEDGERS.extend(re.findall(r'<LEDGER NAME="([^"]+)" ACTION="Create"', b))
            SALES.extend(re.findall(r'VCHTYPE="Sales".*?<VOUCHERNUMBER>([^<]+)', b))
            r = "<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><EXCEPTIONS>0</EXCEPTIONS><CANCELLED>0</CANCELLED></RESPONSE>"
        else:
            r = "<ENVELOPE></ENVELOPE>"
        self.send_response(200); self.end_headers(); self.wfile.write(r.encode("utf-16"))
HTTPServer(("127.0.0.1", int(os.environ.get("MOCKPORT", 9000))), H).serve_forever()
