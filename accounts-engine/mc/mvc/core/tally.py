"""TallyPrime XML link (port 9000). Built from what worked on real Tally in Gudakesa Desk and SG Desk.

Standard part 7: EVERY request names the company. There is no default company: a Tally object without a company
cannot be made, and nothing is written to Tally unless that company is loaded there right now.
"""
from __future__ import annotations

import collections
import datetime as dt
import html
import re
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

_BAD_ENTITY = re.compile(r"&#(x?[0-9A-Fa-f]+);")
_CTRL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_NO_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def x(v) -> str:
    return escape(str(v if v is not None else ""))


def d_mon(d: dt.date) -> str:
    return f"{d.day}-{d:%b-%Y}"


def tdate(d: dt.date) -> str:
    return d.strftime("%Y%m%d")


def months(d1: dt.date, d2: dt.date):
    cur = dt.date(d1.year, d1.month, 1)
    while cur <= d2:
        nxt = dt.date(cur.year + (cur.month == 12), cur.month % 12 + 1, 1)
        yield max(cur, d1), min(nxt - dt.timedelta(days=1), d2)
        cur = nxt


def same_company(a: str, b: str) -> bool:
    """Tally ignores case; names may come escaped (&amp;) and with stray spaces. A company split by period shows as
    'NAME - (from 1-Apr-25)': the period part is left out of the comparison."""
    def norm(s):
        s = re.sub(r"\s+", " ", html.unescape(s or "")).strip().upper()
        return re.sub(r"\s*-\s*\(FROM [^)]*\)\s*$", "", s)
    return norm(a) == norm(b)


def clean_xml(text: str) -> str:
    def fix(m):
        v = m.group(1)
        n = int(v[1:], 16) if v[0] in "xX" else int(v)
        return m.group(0) if n in (9, 10, 13) or n >= 32 else ""
    text = _BAD_ENTITY.sub(fix, text)
    text = re.sub(r"&(?!#?\w+;)", "&amp;", text)                       # stray '&' in names
    text = re.sub(r"<(/?)([A-Za-z][\w.]*):(?=[A-Za-z_])", r"<\1\2_", text)   # <UDF:..> without a namespace
    text = re.sub(r"\sxmlns:\w+=\"[^\"]*\"", "", text)
    text = re.sub(r"^<\?xml[^>]*\?>", "", text.strip())
    return _CTRL.sub("", text)


def decode(raw: bytes) -> str:
    if raw[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return raw.decode("utf-16")
    if len(raw) > 3 and raw[1:2] == b"\x00" and raw[3:4] == b"\x00":
        return raw.decode("utf-16-le", "replace")
    return raw.decode("utf-8", "replace")


def num(s) -> float:
    try:
        return float(str(s or "0").replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


class TallyError(Exception):
    pass


class TallyNotReachable(TallyError):
    pass


class CompanyNotLoaded(TallyError):
    """The company is not open in Tally. The message tells staff exactly what to do."""
    def __init__(self, company: str, loaded: list[str]):
        self.company, self.loaded = company, loaded
        open_now = ", ".join(loaded) if loaded else "no company"
        super().__init__(
            f"{company} is not open in Tally (Tally has {open_now} open).\n"
            f"In TallyPrime press F3 (Select Company) and open {company}.\n"
            "If Tally refuses because another company with the same number is open, first shut that company "
            "(F3 → Shut Company), then open this one.")


def ping(url: str = "http://localhost:9000", timeout: int = 4) -> bool:
    try:
        with _NO_PROXY.open(url, timeout=timeout) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def loaded_companies(url: str = "http://localhost:9000", timeout: int = 30) -> list[str]:
    xml = ("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>"
           "<ID>MVCCompanyList</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML"
           "</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME='MVCCompanyList' ISMODIFY='No'>"
           "<TYPE>Company</TYPE><FETCH>Name</FETCH></COLLECTION></TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>")
    root = _post(url, xml, timeout)
    names = [html.unescape((c.get("NAME") or c.findtext("NAME") or "")).strip() for c in root.iter("COMPANY")]
    return [n for n in names if n]       # real TallyPrime also sends one blank COMPANY


def _post(url: str, xml: str, timeout: int) -> ET.Element:
    req = urllib.request.Request(url, data=xml.encode("utf-8"),
                                 headers={"Content-Type": "text/xml;charset=utf-8"}, method="POST")
    try:
        with _NO_PROXY.open(req, timeout=timeout) as r:
            raw = r.read()
    except (urllib.error.URLError, OSError) as e:
        raise TallyNotReachable(f"Tally is not answering at {url}. Is TallyPrime open on this PC? ({e})") from e
    try:
        return ET.fromstring(clean_xml(decode(raw)))
    except ET.ParseError as e:
        raise TallyError(f"Tally sent an answer that could not be read: {e}") from e


class Tally:
    def __init__(self, url: str, company: str, timeout: int = 300):
        if not company or not company.strip():
            raise ValueError("A Tally link must always name the company (MVC Desk Standard part 7)")
        self.url = (url or "http://localhost:9000").rstrip("/")
        self.company = company.strip()
        self.timeout = timeout

    # ----------------------------------------------------------------- company guard
    def is_loaded(self) -> bool:
        return any(same_company(n, self.company) for n in loaded_companies(self.url))

    def require_loaded(self) -> None:
        names = loaded_companies(self.url)
        hit = next((n for n in names if same_company(n, self.company)), None)
        if not hit:
            raise CompanyNotLoaded(self.company, names)
        self.company = hit                    # every request names the company exactly as Tally has it loaded

    # ----------------------------------------------------------------- reads
    def post(self, xml: str) -> ET.Element:
        return _post(self.url, xml, self.timeout)

    @staticmethod
    def _check(root: ET.Element) -> ET.Element:
        errs = [(e.text or "").strip() for e in root.iter("LINEERROR") if (e.text or "").strip()]
        if errs:
            raise TallyError("Tally says: " + "; ".join(errs[:3]))
        return root

    def collection(self, cid: str, typ: str, fetch: str, formula: str = "", sv: str = "",
                   extra_tdl: str = "") -> ET.Element:
        flt = f"<FILTER>{cid}F</FILTER>" if formula else ""
        sysf = f"<SYSTEM TYPE='Formulae' NAME='{cid}F'>{x(formula)}</SYSTEM>" if formula else ""
        xml = ("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>"
               f"<TYPE>Collection</TYPE><ID>{cid}</ID></HEADER><BODY><DESC><STATICVARIABLES>"
               "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>"
               f"<SVCURRENTCOMPANY>{x(self.company)}</SVCURRENTCOMPANY>{sv}</STATICVARIABLES>"
               f"<TDL><TDLMESSAGE><COLLECTION NAME='{cid}' ISMODIFY='No'><TYPE>{typ}</TYPE>"
               f"{extra_tdl}<FETCH>{fetch}</FETCH>{flt}</COLLECTION>{sysf}</TDLMESSAGE></TDL>"
               "</DESC></BODY></ENVELOPE>")
        return self._check(self.post(xml))

    def ledgers(self) -> list[dict]:
        root = self.collection("MVCLed", "Ledger",
                               "Name, Parent, OpeningBalance, ClosingBalance, PartyGSTIN, IsBillWiseOn")
        out = []
        for l in root.iter("LEDGER"):
            name = html.unescape(l.get("NAME") or l.findtext("NAME") or "").strip()
            if name:
                out.append({"name": name, "parent": html.unescape(l.findtext("PARENT") or "").strip(),
                            "opening": num(l.findtext("OPENINGBALANCE")),
                            "closing": num(l.findtext("CLOSINGBALANCE")),
                            "gstin": (l.findtext("PARTYGSTIN") or "").strip(),
                            "billwise": (l.findtext("ISBILLWISEON") or "").strip().lower() == "yes"})
        return out

    def groups(self) -> dict[str, str]:
        """group name -> parent group ('' for a primary group)."""
        root = self.collection("MVCGrp", "Group", "Name, Parent")
        out = {}
        for g in root.iter("GROUP"):
            name = html.unescape(g.get("NAME") or g.findtext("NAME") or "").strip()
            if name:
                out[name] = html.unescape(g.findtext("PARENT") or "").strip()
        return out

    def masters(self) -> dict:
        """Ledgers with their primary group (the top of the group chain), for choosing and checking ledgers."""
        groups = self.groups()

        def primary(g: str) -> str:
            seen = set()
            while groups.get(g) and g not in seen:
                seen.add(g)
                g = groups[g]
            return g
        leds = self.ledgers()
        for l in leds:
            l["primary"] = primary(l["parent"]) if l["parent"] else ""
        return {"ledgers": leds, "groups": groups}

    def company_facts(self) -> dict:
        """GSTIN (from the sales vouchers' company GSTIN) and bank account numbers (from bank ledgers).
        These feed the file guards; they are kept on the office PC only."""
        root = self.collection("MVCCmpG", "Voucher", "CMPGSTIN", "$$IsSales:$VoucherTypeName")
        gstins = collections.Counter((v.findtext("CMPGSTIN") or "").strip().upper() for v in root.iter("VOUCHER"))
        gstins.pop("", None)
        banks = []
        root = self.collection("MVCBank", "Ledger", "Name, Parent, BankDetails, IFSCode",
                               "$$IsBelongsTo:$$GroupBank OR $$IsBelongsTo:$$GroupBankOD")
        for l in root.iter("LEDGER"):
            name = html.unescape(l.get("NAME") or "").strip()
            acc = re.sub(r"\D", "", l.findtext("BANKDETAILS") or "")
            if name:
                banks.append({"ledger": name, "account": acc, "ifsc": (l.findtext("IFSCODE") or "").strip()})
        return {"gstin": gstins.most_common(1)[0][0] if gstins else "", "banks": banks}

    def vouchers(self, d1: dt.date, d2: dt.date, progress=None) -> list[dict]:
        """All vouchers with ledger lines, month by month. Some TallyPrime setups ignore the period, so the
        program also keeps only vouchers inside each month and drops repeats (learnt on SG's Tally)."""
        out, seen = [], set()
        ms = list(months(d1, d2))
        for i, (m1, m2) in enumerate(ms, 1):
            if progress:
                progress(f"Reading {self.company}: {m1:%b %Y} ({i}/{len(ms)})")
            sv = f"<SVFROMDATE TYPE='Date'>{d_mon(m1)}</SVFROMDATE><SVTODATE TYPE='Date'>{d_mon(m2)}</SVTODATE>"
            root = self.collection(
                "MVCVch", "Voucher",
                "Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Narration, Reference, MasterID, "
                "AllLedgerEntries.LedgerName, AllLedgerEntries.Amount",
                f'$Date >= $$Date:"{d_mon(m1)}" AND $Date <= $$Date:"{d_mon(m2)}"', sv)
            for v in root.iter("VOUCHER"):
                d = (v.findtext("DATE") or "").strip()
                if not d or not (tdate(m1) <= d <= tdate(m2)):
                    continue
                key = (v.findtext("MASTERID") or "").strip() or (d, v.findtext("VOUCHERTYPENAME"),
                                                                 v.findtext("VOUCHERNUMBER"))
                if key in seen:
                    continue
                seen.add(key)
                out.append({
                    "key": "|".join(map(str, key)) if isinstance(key, tuple) else f"M{key}",
                    "date": f"{d[:4]}-{d[4:6]}-{d[6:8]}",
                    "type": (v.findtext("VOUCHERTYPENAME") or "").strip(),
                    "number": (v.findtext("VOUCHERNUMBER") or "").strip(),
                    "party": html.unescape(v.findtext("PARTYLEDGERNAME") or "").strip(),
                    "narration": re.sub(r"\s+", " ", v.findtext("NARRATION") or "").strip(),
                    "reference": (v.findtext("REFERENCE") or "").strip(),
                    "lines": [(html.unescape(e.findtext("LEDGERNAME") or "").strip(), num(e.findtext("AMOUNT")))
                              for e in v.iter("ALLLEDGERENTRIES.LIST")],
                })
        return out

    # ----------------------------------------------------------------- writes (company must be open)
    def import_xml(self, inner: str, report: str = "Vouchers") -> dict:
        self.require_loaded()
        env = ("<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>"
               f"<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>{report}</REPORTNAME>"
               f"<STATICVARIABLES><SVCURRENTCOMPANY>{x(self.company)}</SVCURRENTCOMPANY></STATICVARIABLES>"
               "</REQUESTDESC><REQUESTDATA>"
               f"<TALLYMESSAGE xmlns:UDF=\"TallyUDF\">{inner}</TALLYMESSAGE>"
               "</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>")
        root = self.post(env)
        res = {k: int((root.findtext(f".//{k}") or "0").strip() or 0)
               for k in ("CREATED", "ALTERED", "ERRORS", "EXCEPTIONS", "CANCELLED", "LASTVCHID")}
        res["LINEERROR"] = [(e.text or "").strip() for e in root.iter("LINEERROR") if (e.text or "").strip()]
        res["ok"] = (res["CREATED"] + res["ALTERED"]) > 0 and not res["ERRORS"] and not res["EXCEPTIONS"]
        return res
