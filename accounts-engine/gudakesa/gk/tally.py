"""TallyPrime XML server client (port 9000). Works from any office PC that can reach the Tally PC."""
from __future__ import annotations

import collections
import datetime as dt
import re
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

import requests

from . import txparse

SESSION = requests.Session()
SESSION.trust_env = False
BAD_REFS = re.compile(r"&#(?:x0*[0-8bcef]|x0*1[0-9a-f]|0*[0-8]|0*1[1-2]|0*1[4-9]|0*2[0-9]|0*3[01]);", re.I)
BAD_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
PREFIX = re.compile(r"<(/?)([A-Za-z][A-Za-z0-9]*):")


def x(v) -> str:
    return escape(str(v if v is not None else ""))


def tdate(d: dt.date) -> str:
    return d.strftime("%Y%m%d")


def d_mon(d: dt.date) -> str:
    return f"{d.day}-{d:%b-%Y}"


def months(d1: dt.date, d2: dt.date):
    cur = dt.date(d1.year, d1.month, 1)
    while cur <= d2:
        nxt = dt.date(cur.year + (cur.month == 12), cur.month % 12 + 1, 1)
        yield max(cur, d1), min(nxt - dt.timedelta(days=1), d2)
        cur = nxt


class TallyError(Exception):
    pass


class Tally:
    def __init__(self, url: str, company: str):
        self.url, self.company = (url or "http://localhost:9000").rstrip("/"), company

    def up(self) -> bool:
        try:
            return SESSION.get(self.url, timeout=4).ok
        except requests.RequestException:
            return False

    def raw(self, xml: str, timeout: int = 300) -> str:
        """Tally's reply as text, exactly as received (kept for the 'Tally check' file)."""
        try:
            r = SESSION.post(self.url, data=xml.encode("utf-8"),
                             headers={"Content-Type": "text/xml;charset=utf-8"}, timeout=timeout)
        except requests.RequestException as e:
            raise TallyError(f"Tally not reachable at {self.url}: {e}") from e
        c = r.content
        if c[:2] in (b"\xff\xfe", b"\xfe\xff"):
            return c.decode("utf-16")
        if len(c) > 3 and c[1:2] == b"\x00" and c[3:4] == b"\x00":     # UTF-16 without a BOM
            return c.decode("utf-16-le", "replace")
        return c.decode("utf-8", "replace")

    def post(self, xml: str, timeout: int = 300) -> ET.Element:
        text = self.raw(xml, timeout)
        text = BAD_CHARS.sub("", BAD_REFS.sub("", text))
        text = re.sub(r"^<\?xml[^>]*\?>", "", text.strip())
        try:
            return ET.fromstring(PREFIX.sub(r"<\1\2_", text))
        except ET.ParseError as e:
            raise TallyError(f"Tally sent an unreadable answer: {e}") from e

    # ---------------------------------------------------------- generic exports
    @staticmethod
    def _check(root: ET.Element) -> ET.Element:
        """Tally answers an export it cannot do with a LINEERROR (e.g. company name not found): say so."""
        errs = [(e.text or "").strip() for e in root.iter("LINEERROR") if (e.text or "").strip()]
        if errs:
            hint = (" - the company name in Settings ('Tally Company') must match the company open in Tally exactly"
                    if any("company" in e.lower() for e in errs) else "")
            raise TallyError("Tally says: " + "; ".join(errs[:3]) + hint)
        return root

    def _collection(self, name, typ, fetch, formula="", sv="", extra_tdl=""):
        flt = f"<FILTER>{name}F</FILTER>" if formula else ""
        sysf = f"<SYSTEM TYPE='Formulae' NAME='{name}F'>{x(formula)}</SYSTEM>" if formula else ""
        xml = ("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>"
               f"<TYPE>Collection</TYPE><ID>{name}</ID></HEADER><BODY><DESC><STATICVARIABLES>"
               "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>"
               f"<SVCURRENTCOMPANY>{x(self.company)}</SVCURRENTCOMPANY>{sv}</STATICVARIABLES>"
               f"<TDL><TDLMESSAGE><COLLECTION NAME='{name}' ISMODIFY='No'><TYPE>{typ}</TYPE>"
               f"{extra_tdl}<FETCH>{fetch}</FETCH>{flt}</COLLECTION>{sysf}</TDLMESSAGE></TDL>"
               "</DESC></BODY></ENVELOPE>")
        return self._check(self.post(xml))

    def _export(self, report: str, sv: dict | None = None) -> ET.Element:
        s = "".join(f"<{k}>{x(v)}</{k}>" for k, v in (sv or {}).items())
        return self._check(self.post("<ENVELOPE><HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER><BODY><EXPORTDATA>"
                         f"<REQUESTDESC><REPORTNAME>{x(report)}</REPORTNAME><STATICVARIABLES>"
                         f"<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT><SVCURRENTCOMPANY>{x(self.company)}"
                         f"</SVCURRENTCOMPANY>{s}</STATICVARIABLES></REQUESTDESC></EXPORTDATA></BODY></ENVELOPE>"))

    def companies(self) -> list[str]:
        xml = ("<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>"
               "<ID>MVCCompanyList</ID></HEADER><BODY><DESC><STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML"
               "</SVEXPORTFORMAT></STATICVARIABLES><TDL><TDLMESSAGE><COLLECTION NAME='MVCCompanyList' "
               "ISMODIFY='No'><TYPE>Company</TYPE><FETCH>Name</FETCH></COLLECTION></TDLMESSAGE></TDL>"
               "</DESC></BODY></ENVELOPE>")
        root = self.post(xml)
        names = [(c.get("NAME") or c.findtext("NAME") or "").strip() for c in root.iter("COMPANY")]
        return [n for n in names if n]          # real TallyPrime also sends one blank COMPANY entry

    def ledger_names(self) -> set[str]:
        root = self._collection("MVCLed", "Ledger", "Name")
        return {(l.get("NAME") or (l.findtext("NAME") or "")).strip() for l in root.iter("LEDGER")}

    def masters(self) -> dict[str, list[dict]]:
        """Groups + ledgers with GST / mailing details (List of Accounts, All Masters). If that report comes back
        without ledgers (seen on some Tally setups), ledgers and groups are read as simple collections instead."""
        root = self._export("List of Accounts", {"ACCOUNTTYPE": "All Masters"})
        m = txparse.parse_masters(root)
        if not m.get("LEDGER"):
            m = dict(m)
            m["LEDGER"] = self._named_list("MVCLedP", "Ledger", "LEDGER")
            if not m.get("GROUP"):
                m["GROUP"] = self._named_list("MVCGrpP", "Group", "GROUP")
        return m

    def _named_list(self, cname: str, typ: str, tag: str) -> list[dict]:
        root = self._collection(cname, typ, "Name, Parent")
        out = []
        for el in root.iter(tag):
            n = (el.get("NAME") or el.findtext("NAME") or "").strip()
            if n:
                out.append({"NAME": n, "PARENT": (el.findtext("PARENT") or "").strip()})
        return out

    def sales_numbers(self, d1: dt.date, d2: dt.date) -> dict[str, str]:
        sv = f"<SVFROMDATE TYPE='Date'>{d_mon(d1)}</SVFROMDATE><SVTODATE TYPE='Date'>{d_mon(d2)}</SVTODATE>"
        root = self._collection("MVCSalesNos", "Voucher", "VoucherNumber, Date, VoucherTypeName",
                                f'$$IsSales:$VoucherTypeName AND $Date >= $$Date:"{d_mon(d1)}" '
                                f'AND $Date <= $$Date:"{d_mon(d2)}"', sv)
        out = {}
        for v in root.iter("VOUCHER"):
            if len(v):
                out[(v.findtext("VOUCHERNUMBER") or "").strip()] = (v.findtext("DATE") or "").strip()
        return out

    def sales_index(self, d1: dt.date, d2: dt.date) -> list[dict]:
        """Every sales voucher in the period with its PO number(s) and ledger lines - one quick request.
        Used to stop a PO being billed twice and to track POs billed in parts."""
        sv = f"<SVFROMDATE TYPE='Date'>{d_mon(d1)}</SVFROMDATE><SVTODATE TYPE='Date'>{d_mon(d2)}</SVTODATE>"
        root = self._collection("MVCSalesPO", "Voucher", "VoucherNumber, Date, PartyLedgerName, Amount, "
                                "VoucherTypeName, InvoiceOrderList, AllLedgerEntries", "$$IsSales:$VoucherTypeName", sv)
        out, seen = [], set()
        for v in root.iter("VOUCHER"):
            if not len(v):
                continue
            no, d = (v.findtext("VOUCHERNUMBER") or "").strip(), (v.findtext("DATE") or "").strip()
            key = (no, d, (v.findtext("PARTYLEDGERNAME") or "").strip())
            if key in seen:
                continue
            seen.add(key)
            pos = sorted({(o.findtext("BASICPURCHASEORDERNO") or "").strip() for o in v.iter("INVOICEORDERLIST.LIST")} - {""})
            lines = []
            for e in v.iter("ALLLEDGERENTRIES.LIST"):
                try:
                    amt = float((e.findtext("AMOUNT") or "0").replace(",", ""))
                except ValueError:
                    amt = 0.0
                lines.append(((e.findtext("LEDGERNAME") or "").strip(), amt))
            try:
                total = -float((v.findtext("AMOUNT") or "0").replace(",", ""))
            except ValueError:
                total = 0.0
            out.append({"number": no, "date": d, "party": key[2], "pos": pos, "total": total, "lines": lines})
        return out

    def vouchers(self, d1: dt.date, d2: dt.date, progress=None) -> dict[str, list[dict]]:
        """All vouchers with ledger lines and bill allocations, pulled month by month."""
        tables: dict[str, list[dict]] = collections.defaultdict(list)
        ms = list(months(d1, d2))
        for i, (m1, m2) in enumerate(ms, 1):
            if progress:
                progress(f"Reading Tally {m1:%b %Y} ({i}/{len(ms)})")
            sv = f"<SVFROMDATE TYPE='Date'>{d_mon(m1)}</SVFROMDATE><SVTODATE TYPE='Date'>{d_mon(m2)}</SVTODATE>"
            root = self._collection(
                "MVCVch", "Voucher", "*, AllLedgerEntries, LedgerEntries, InvoiceOrderList",
                f'$Date >= $$Date:"{d_mon(m1)}" AND $Date <= $$Date:"{d_mon(m2)}"', sv,
                "<NATIVEMETHOD>*</NATIVEMETHOD>")
            part: dict[str, list[dict]] = collections.defaultdict(list)
            txparse.parse_vouchers(root, part)
            ok_keys = set()
            for v in part["Vouchers"]:
                d = v.get("DATE", "")
                if d and tdate(m1) <= d <= tdate(m2):
                    ok_keys.add(v["VCH_KEY"])
            for k, rows in part.items():
                tables[k] += [r for r in rows if r.get("VCH_KEY") in ok_keys]
        return tables

    def trial_balance(self, d1: dt.date, d2: dt.date) -> list[dict]:
        root = self._export("Trial Balance", {"SVFROMDATE": tdate(d1), "SVTODATE": tdate(d2), "EXPLODEFLAG": "Yes"})
        return txparse.parse_pairs(root, "DSPACCNAME", "DSPACCINFO")

    def closing_balances(self, on: dt.date, names: set[str] | None = None) -> dict[str, float]:
        """{ledger: closing balance on the date, Dr positive} for ledgers (all if names is None)."""
        sv = f"<SVTODATE TYPE='Date'>{d_mon(on)}</SVTODATE>"
        root = self._collection("MVCBal", "Ledger", "Name, ClosingBalance", "", sv)
        out = {}
        for l in root.iter("LEDGER"):
            n = (l.get("NAME") or l.findtext("NAME") or "").strip()
            if not n or (names is not None and n not in names):
                continue
            try:
                out[n] = -float((l.findtext("CLOSINGBALANCE") or "0").replace(",", "").split()[0])  # Tally: Dr negative
            except (ValueError, IndexError):
                pass
        return out

    def bills_receivable(self) -> list[dict]:
        return txparse.parse_bills(self._export("Bills Receivable"))

    # ---------------------------------------------------------- writes
    def import_xml(self, inner: str, report: str = "Vouchers") -> dict:
        env = ("<ENVELOPE xmlns:UDF=\"TallyUDF\"><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>"
               f"<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>{report}</REPORTNAME>"
               f"<STATICVARIABLES><SVCURRENTCOMPANY>{x(self.company)}</SVCURRENTCOMPANY></STATICVARIABLES>"
               "</REQUESTDESC><REQUESTDATA>"
               f"<TALLYMESSAGE xmlns:UDF=\"TallyUDF\">{inner}</TALLYMESSAGE>"
               "</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>")
        root = self.post(env)
        res = {k: int((root.findtext(f".//{k}") or "0").strip() or 0)
               for k in ("CREATED", "ALTERED", "ERRORS", "EXCEPTIONS", "CANCELLED")}
        res["LINEERROR"] = [(e.text or "").strip() for e in root.iter("LINEERROR")]
        res["ok"] = (res["CREATED"] + res["ALTERED"]) > 0 and not res["ERRORS"] and not res["EXCEPTIONS"]
        return res

    def import_vouchers(self, voucher_xml: str) -> dict:
        return self.import_xml(voucher_xml, "Vouchers")

    def create_ledger(self, name: str, parent: str, extra: str = "") -> dict:
        xml = (f'<LEDGER NAME="{x(name)}" ACTION="Create"><NAME.LIST><NAME>{x(name)}</NAME></NAME.LIST>'
               f"<PARENT>{x(parent)}</PARENT>{extra}</LEDGER>")
        return self.import_xml(xml, "All Masters")
