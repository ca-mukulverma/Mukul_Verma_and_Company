"""Salary and EPF payable (Advitiya SOP section 8), from the salary sheet Dr. Rajeev Misra gives.

One month = one draft with two journals, amounts exactly as in the sheet (the desk never recalculates salary):
  Salary booking   Salary Dr (gross) / Staff A/c Cr (net, per person when the person has a ledger, else Salary
                   payable) / EPF payable (employee contribution) Cr / Staff advance Cr (other deductions)
  Employer EPF     EPF (employer contribution) Dr / EPF payable (employer contribution) Cr
Salary paid from the bank (Staff Dr / Bank Cr) and EPF deposited (EPF payable Dr / Bank Cr) come from the Bank screen.

The client's sheet (seen Sep-2026) has two tables in one sheet: staff without PF (rate, days, net = rate × days / 30,
some marked CASH) and EPF staff (salary amount, employer and employee contribution, advance, payable salary; 'HOLD').
The salary expense of a person = payable + employee PF + advance; the employer PF is booked on top.
Checks: the sheet's own arithmetic per person (red if not – the sheet is wrong). Staff without PF are amber: the
stipend / no-PF case (SOP future point: work out PF for these in detail).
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
    "sno": ["sno", "s.no.", "srno", "sr no", "slno"],
    "name": ["employeename", "employee name", "staffname", "staff name", "name", "employee", "nameofemployee"],
    "days": ["days", "paiddays", "presentdays", "workingdays", "daysworked"],
    # the full month's salary (rate); with Days, the sheet pays rate × days / 30
    "gross": ["grosssalary", "gross salary", "salaryamount", "salary amount", "gross", "grossearning",
              "totalearning", "totalearnings", "earned", "totalsalary", "salary", "grosspay"],
    "ot": ["overtime", "over time", "ot"],
    "epf_ee": ["employeecontribution", "employee contribution", "employeepf", "epfemployee", "pfemployee",
               "pfdeduction", "eepf", "epf", "pf", "epf12", "pf12"],
    "epf_er": ["employercontribution", "employer contribution", "employerpf", "epfemployer", "pfemployer", "erpf",
               "employerepf", "employershare"],
    "other": ["advance", "adavnce", "adavance", "advancerecovery", "otherdeduction", "otherdeductions", "deduction",
              "deductions", "tds"],
    # what the person gets: 'Payable salary' (salary − employee PF − advance) before 'Net salary' (which in the
    # client's EPF table also takes off the employer's share)
    "net": ["payablesalary", "payable salary", "netsalary", "net salary", "netpay", "netpayable", "net", "takehome",
            "payable", "amountpaid"],
    "type": ["type", "category", "stipend", "remark", "remarks", "post", "designation"],
}
MONTHS = {m.upper(): i for i, m in enumerate(("January", "February", "March", "April", "May", "June", "July", "August",
                                             "September", "October", "November", "December"), 1)}


def month_in(text: str) -> str:
    """'SALARY SHEET MONTH -SEPTEMBER  2026' -> '2026-09'."""
    m = re.search(r"\b(" + "|".join(MONTHS) + r"|" + "|".join(k[:3] for k in MONTHS) + r")[A-Z]*\W{0,3}(20\d{2})\b",
                  (text or "").upper())
    if not m:
        return ""
    mon = next(v for k, v in MONTHS.items() if k.startswith(m.group(1)[:3]))
    return f"{m.group(2)}-{mon:02d}"


class PayrollModule(EntryModule):
    key = "payroll"
    texts = StepText(
        bring_in="Bring in the month's salary sheet (Excel) as Dr. Rajeev Misra gives it – both tables (staff "
                 "without PF and EPF staff) are read. The month is taken from the sheet's title. Amounts are booked "
                 "exactly as in the sheet.",
        check="Red: the sheet's own figures do not agree for someone (salary for the days, PF, advance and payable). "
              "Amber 'choose the ledger for Staff: …': a person with no ledger in Tally yet – create it in Tally (F5) "
              "or choose one. "
              "Amber: staff without PF (stipend / no-PF – pending SOP point), salary on HOLD, staff paid in CASH. "
              "Each person's salary goes to their own ledger when Tally has one.",
        post="Salary journal: Salary Dr / each person Cr (payable + advance recovered, as the advance was debited to "
             "them when paid) + EPF payable (employee) Cr. "
             "Employer EPF journal. Staff paid in cash: Payment Staff Dr / Cash Cr. Salary and EPF paid from the bank "
             "are booked in Bank.",
        report="Salary summary of the month (Excel), and EPF payable in Tally vs the sheet.")

    def bring_in(self, path: str, progress=None, month: str = "", **kw) -> dict:
        try:
            recs = records(path, WANT, need=("name",), any_of=("gross", "net"))
        except SheetError as e:
            raise ValueError(f"Salary sheet: {e}") from e
        if not re.match(r"^\d{4}-\d{2}$", month or ""):
            found = next((m for m in (month_in(r["_title"]) for r in recs) if m), "") or \
                month_in(path.replace("_", " "))
            if not found:
                last = dt.date.today().replace(day=1) - dt.timedelta(days=1)
                return {"need": {"name": "month", "title": "Salary of which month?", "kind": "month",
                                 "default": f"{last:%Y-%m}"}}
            month = found
        MS.refresh(self.s)
        _, d2 = month_range(month)
        people, problems = [], []
        no_pf, cash_paid, held = [], [], []
        for r in recs:
            name = s(r.get("name"))
            if not name or is_total(r):
                continue
            if "sno" in r and r.get("sno") in (None, ""):       # notes under the table ('ADVANCE NAIM AHMED 50000')
                continue
            rate, ee, er = num(r.get("gross")), num(r.get("epf_ee")), num(r.get("epf_er"))
            other, net, ot = num(r.get("other")), num(r.get("net")), num(r.get("ot"))
            days = num(r.get("days"))
            if not rate and not net:
                continue
            earned = r2(net + ee + other) if net else r2(rate + ot)        # the salary expense for the month
            if not net:
                net = r2(earned - ee - other)
            # the sheet's own arithmetic: rate for the days worked (+ overtime) = payable + PF + advance
            if days and rate:
                due = [r2(rate * days / n + ot) for n in (30, d2.day)]
                if all(abs(x - earned) > 2 for x in due):
                    problems.append({"level": "red", "text": f"{name}: {rate:,.0f} for {days:g} days is "
                                     f"{due[0]:,.2f}, but payable {net:,.2f} + PF {ee:,.2f} + advance {other:,.2f} = "
                                     f"{earned:,.2f} – correct the salary sheet"})
            elif rate and abs(rate + ot - earned) > 1:
                problems.append({"level": "red", "text": f"{name}: salary {rate:,.2f} − PF {ee:,.2f} − advance "
                                 f"{other:,.2f} is not the payable {net:,.2f} – correct the salary sheet"})
            text = (r.get("_text") or "").upper()
            if not ee:
                no_pf.append(name)
            if re.search(r"\bCASH\b", text):
                cash_paid.append(name)
            if re.search(r"\bHOLD\b", text):
                held.append(name)
            people.append({"name": name, "gross": earned, "rate": rate, "days": days, "epf_ee": ee, "epf_er": er,
                           "other": other, "net": net, "type": s(r.get("type")), "table": r.get("_title") or "",
                           "cash": name in cash_paid, "hold": name in held})
        if not people:
            raise ValueError("No staff with a salary found in this sheet.")
        if no_pf:
            problems.append({"level": "amber", "text": f"{len(no_pf)} staff without PF (stipend / no-PF – the PF "
                             "working for them is a pending SOP point): " + ", ".join(no_pf[:6])
                             + (" …" if len(no_pf) > 6 else "")})
        if held:
            problems.append({"level": "amber", "text": "Salary on HOLD: " + ", ".join(held) + " – booked as payable, "
                             "not paid yet"})
        if cash_paid:
            problems.append({"level": "amber", "text": "Paid in CASH (a cash payment is made on the month's last "
                             "day – change the date in Tally if paid on another day): " + ", ".join(cash_paid)})
        tot = {k: r2(sum(p[k] for p in people)) for k in ("gross", "epf_ee", "epf_er", "other", "net")}
        narr = f"Salary for {d2:%B %Y} as per salary sheet ({len(people)} staff)"
        # The client's books (FY 2025-26): advances paid during the month are debited to the person's own ledger, so
        # the person is credited payable + advance recovered, and their ledger nets off.
        entries = [{"head": "SALARY", "side": "Dr", "amount": tot["gross"]}]
        entries += [{"head": f"STAFF:{p['name']}", "side": "Cr", "amount": r2(p["net"] + p["other"])}
                    for p in people if p["net"] + p["other"]]
        entries += [{"head": "EPF_EE_PAYABLE", "side": "Cr", "amount": tot["epf_ee"]}]
        vs = [self.voucher("Journal", d2.isoformat(), narr, entries)]
        if tot["epf_er"]:
            vs.append(self.voucher("Journal", d2.isoformat(), f"Employer EPF contribution for {d2:%B %Y}",
                                   [{"head": "EPF_ER_EXP", "side": "Dr", "amount": tot["epf_er"]},
                                    {"head": "EPF_ER_PAYABLE", "side": "Cr", "amount": tot["epf_er"]}]))
        cash_people = [p for p in people if p["cash"] and not p["hold"] and p["net"]]
        if cash_people:
            amt = r2(sum(p["net"] for p in cash_people))
            vs.append(self.voucher("Payment", d2.isoformat(), f"Salary for {d2:%B %Y} paid in cash: "
                                   + ", ".join(p["name"] for p in cash_people),
                                   [{"head": f"STAFF:{p['name']}", "side": "Dr", "amount": p["net"]}
                                    for p in cash_people] + [{"head": "CASH", "side": "Cr", "amount": amt}]))
        row = {"key": month, "kind": "salary", "date": d2.isoformat(), "title": f"Salary {d2:%B %Y}",
               "amount": tot["gross"], "people": people, "totals": tot, "vouchers": vs, "problems": problems,
               "notes": [f"{len(people)} staff, payable {tot['net']:,.2f}, EPF {tot['epf_ee']:,.2f} + "
                         f"{tot['epf_er']:,.2f}, advance {tot['other']:,.2f}"]}
        tags, vchs = self.posted_tags(d2.replace(day=1), d2, progress)
        sal = self.resolve("SALARY", self._map(), MS.get(self.s)["ledgers"])[0]
        hand = [f"{v['type']} {v['number']}" for v in vchs if sal and any(l == sal for l, _ in v["lines"])
                and "[MVC " not in v["narration"]]
        if hand:
            row["problems"].append({"level": "amber", "text": "Tally already has salary entries in this month ("
                                    + ", ".join(hand[:3]) + ") – use 'Already in Tally' if the month is entered"})
        how = self.add(row, tags)
        if how == "old":
            return {"message": f"Salary {d2:%B %Y} is before {self.s.db.get(f'books_from:{self.s.code}')}: the desk "
                               "does not enter it (Settings → work from)."}
        msg = (f"Salary {d2:%B %Y}: {len(people)} staff, salary {tot['gross']:,.2f}, payable {tot['net']:,.2f}, EPF "
               f"employee {tot['epf_ee']:,.2f}, employer {tot['epf_er']:,.2f}, advance {tot['other']:,.2f}"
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
