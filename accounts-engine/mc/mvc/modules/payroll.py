"""Salary and EPF payable (Advitiya SOP section 8), from the salary sheet Dr. Rajeev Misra gives.

One month = one draft with two journals, amounts exactly as in the sheet (the desk never recalculates salary):
  Salary booking   Salary Dr (gross) / Staff A/c Cr (net, per person when the person has a ledger, else Salary
                   payable) / EPF payable (employee contribution) Cr / Staff advance Cr (other deductions)
  Employer EPF     EPF (employer contribution) Dr / EPF payable (employer contribution) Cr
Salary paid from the bank (Staff Dr / Bank Cr) and EPF deposited (EPF payable Dr / Bank Cr) come from the Bank screen.

Checks: gross − EPF − other deductions = net for every person (red if not – the sheet is wrong). A person with salary
but no PF is amber: a stipend / no-PF case (SOP future point: work out PF for these in detail).
"""
from __future__ import annotations

import datetime as dt
import re

from ..core import masters as MS
from ..core.bankread import s
from ..core.entries import EntryModule
from ..core.modules import StepText
from ..core.sheets import SheetError, is_total, month_range, num, records
from ..core.vouchers import r2

WANT = {
    "name": ["employeename", "employee name", "staffname", "staff name", "name", "employee", "nameofemployee"],
    "gross": ["grosssalary", "gross salary", "gross", "grossearning", "totalearning", "totalearnings", "earned",
              "totalsalary", "salary", "grosspay"],
    "epf_ee": ["epf", "pf", "employeepf", "epfemployee", "pfemployee", "pfdeduction", "eepf", "epf12",
               "employeecontribution", "pf12"],
    "epf_er": ["employerpf", "epfemployer", "pfemployer", "erpf", "employercontribution", "employerepf",
               "employershare"],
    "other": ["otherdeduction", "otherdeductions", "advance", "advancerecovery", "deduction", "deductions", "tds"],
    "net": ["netsalary", "net salary", "netpay", "netpayable", "net", "takehome", "payable", "amountpaid"],
    "type": ["type", "category", "stipend", "remark", "remarks"],
}


class PayrollModule(EntryModule):
    key = "payroll"
    texts = StepText(
        bring_in="Bring in the month's salary sheet (Excel) and choose the month. Amounts are booked exactly as in "
                 "the sheet.",
        check="Red: gross − EPF − deductions is not the net for someone (the sheet must be corrected). Amber: a "
              "person with no PF (stipend?) – check, then Accept. Each person's net goes to their own ledger when "
              "Tally has one.",
        post="Two journals: Salary Dr / Staff Cr + EPF payable (employee) Cr; EPF (employer) Dr / EPF payable "
             "(employer) Cr. Salary and EPF paid from the bank are booked in Bank.",
        report="Salary summary of the month (Excel), and EPF payable in Tally vs the sheet.")

    def bring_in(self, path: str, progress=None, month: str = "", **kw) -> dict:
        if not re.match(r"^\d{4}-\d{2}$", month or ""):
            last = dt.date.today().replace(day=1) - dt.timedelta(days=1)
            return {"need": {"name": "month", "title": "Salary of which month?", "kind": "month",
                             "default": f"{last:%Y-%m}"}}
        try:
            recs = records(path, WANT, need=("name",), any_of=("gross", "net"))
        except SheetError as e:
            raise ValueError(f"Salary sheet: {e}") from e
        MS.refresh(self.s)
        _, d2 = month_range(month)
        people, problems = [], []
        for r in recs:
            name = s(r.get("name"))
            if not name or is_total(r):
                continue
            gross, ee, er = num(r.get("gross")), num(r.get("epf_ee")), num(r.get("epf_er"))
            other, net = num(r.get("other")), num(r.get("net"))
            if not gross and net:
                gross = r2(net + ee + other)
            if not net and gross:
                net = r2(gross - ee - other)
            if not gross:
                continue
            if abs(gross - ee - other - net) > 1:
                problems.append({"level": "red", "text": f"{name}: gross {gross:,.2f} − EPF {ee:,.2f} − deductions "
                                 f"{other:,.2f} is not the net {net:,.2f} – correct the salary sheet"})
            typ = s(r.get("type"))
            if not ee:
                problems.append({"level": "amber", "text": f"{name}: no PF deducted"
                                 + (f" ({typ})" if typ else "") + " – stipend / no-PF case? Check with the sheet"})
            people.append({"name": name, "gross": gross, "epf_ee": ee, "epf_er": er, "other": other, "net": net,
                           "type": typ})
        if not people:
            raise ValueError("No staff with a salary found in this sheet.")
        tot = {k: r2(sum(p[k] for p in people)) for k in ("gross", "epf_ee", "epf_er", "other", "net")}
        narr = f"Salary for {d2:%B %Y} as per salary sheet ({len(people)} staff)"
        entries = [{"head": "SALARY", "side": "Dr", "amount": tot["gross"]}]
        entries += [{"head": f"STAFF:{p['name']}", "side": "Cr", "amount": p["net"]} for p in people if p["net"]]
        entries += [{"head": "EPF_EE_PAYABLE", "side": "Cr", "amount": tot["epf_ee"]},
                    {"head": "SALARY_ADVANCE", "side": "Cr", "amount": tot["other"]}]
        vs = [self.voucher("Journal", d2.isoformat(), narr, entries)]
        if tot["epf_er"]:
            vs.append(self.voucher("Journal", d2.isoformat(), f"Employer EPF contribution for {d2:%B %Y}",
                                   [{"head": "EPF_ER_EXP", "side": "Dr", "amount": tot["epf_er"]},
                                    {"head": "EPF_ER_PAYABLE", "side": "Cr", "amount": tot["epf_er"]}]))
        row = {"key": month, "kind": "salary", "date": d2.isoformat(), "title": f"Salary {d2:%B %Y}",
               "amount": tot["gross"], "people": people, "totals": tot, "vouchers": vs, "problems": problems,
               "notes": [f"{len(people)} staff, net {tot['net']:,.2f}, EPF {tot['epf_ee']:,.2f} + {tot['epf_er']:,.2f}"]}
        tags, vchs = self.posted_tags(d2.replace(day=1), d2, progress)
        sal = self.resolve("SALARY", self._map(), MS.get(self.s)["ledgers"])[0]
        hand = [f"{v['type']} {v['number']}" for v in vchs if sal and any(l == sal for l, _ in v["lines"])
                and "[MVC " not in v["narration"]]
        if hand:
            row["problems"].append({"level": "amber", "text": "Tally already has salary entries in this month ("
                                    + ", ".join(hand[:3]) + ") – use 'Already in Tally' if the month is entered"})
        how = self.add(row, tags)
        msg = (f"Salary {d2:%B %Y}: {len(people)} staff, gross {tot['gross']:,.2f}, net {tot['net']:,.2f}, EPF "
               f"employee {tot['epf_ee']:,.2f}, employer {tot['epf_er']:,.2f}"
               + (" (already posted – kept)" if how == "posted" else "") + ".")
        self.s.db.log(self.s.code, self.key, "Salary sheet brought in", msg)
        return {"message": msg}

    def reports(self) -> list[dict]:
        return [{"key": "summary", "title": "Salary summary for a month (Excel)",
                 "ask": [{"name": "month", "title": "Month", "kind": "month"}]},
                {"key": "epf_check", "title": "EPF payable in Tally"}]

    def report(self, what: str = "", progress=None, month: str = "", **kw) -> dict:
        if what == "summary":
            from openpyxl import Workbook
            from openpyxl.styles import Font
            d = next((x["payload"] for x in self.s.db.drafts(self.s.code, self.key) if x["payload"].get("key") == month),
                     None)
            if not d:
                raise ValueError(f"No salary sheet brought in for {month}")
            wb = Workbook()
            ws = wb.active
            ws.append(["Name", "Gross", "EPF (employee)", "Other deductions", "Net", "EPF (employer)", "Type"])
            for c in ws[1]:
                c.font = Font(bold=True)
            for p in d["people"]:
                ws.append([p["name"], p["gross"], p["epf_ee"], p["other"], p["net"], p["epf_er"], p["type"]])
            t = d["totals"]
            ws.append(["Total", t["gross"], t["epf_ee"], t["other"], t["net"], t["epf_er"]])
            path = self.s.db.out_path(self.s.code, "Salary", month, "xlsx")
            wb.save(path)
            return {"message": d["notes"][0], "files": [path]}
        if what == "epf_check":
            MS.refresh(self.s)
            m, leds = self._map(), MS.get(self.s)["ledgers"]
            names = MS.by_name(self.s)
            out = []
            for h in ("EPF_EE_PAYABLE", "EPF_ER_PAYABLE", "SALARY_PAYABLE"):
                led = self.resolve(h, m, leds)[0]
                if led:
                    out.append(f"{led}: {abs(names.get(led, {}).get('closing', 0.0)):,.2f} "
                               f"{'Cr' if names.get(led, {}).get('closing', 0.0) > 0 else 'Dr'} (today, Tally)")
            return {"message": "\n".join(out) + "\nSOP 8.5: at month end these should equal what is still unpaid "
                                                "as per the sheet (EPF of the month is deposited by the 15th)."}
        return super().report(what)
