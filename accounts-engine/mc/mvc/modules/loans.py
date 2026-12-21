"""Loan accounts (Advitiya SOP section 7): the interest part of every EMI as its own entry.

The EMI itself is a bank debit, booked from the Bank screen against the loan ledger (Loan A/c Dr / Bank Cr, the
whole EMI). Here the lender's repayment schedule (or loan statement) is brought in, and for every instalment the
interest is booked:   Journal  Interest on loan Dr / Loan A/c Cr.
So the loan ledger goes down by the principal only, and the interest is a separate expense – 194A TDS is worked on
this interest (TDS screen / SOP 9).

Never guess a break-up: no schedule, no entry (SOP). Instalments whose interest is already in Tally (an entry on the
loan ledger for the same amount within 5 days) are shown grey, so a year already entered (Bajaj Finance) is not
entered again. ④: the loan ledger in Tally against the schedule's outstanding, and the year's interest per lender
for 194A.
"""
from __future__ import annotations

import collections
import datetime as dt
import re

from ..core import masters as MS
from ..core.bankread import s
from ..core.entries import EntryModule
from ..core.modules import StepText
from ..core.sheets import SheetError, excel_date, is_total, num, records
from ..core.vouchers import r2

WANT = {
    "date": ["duedate", "due date", "emidate", "emi date", "installmentdate", "instalmentdate", "date", "dueon",
             "repaymentdate", "paymentdate"],
    "no": ["installmentno", "instalmentno", "instno", "inst. no", "emino", "no", "srno", "sno", "inst"],
    "emi": ["emi", "emiamount", "instlamt", "instl.amt", "installment", "instalment", "installmentamount",
            "instalmentamount", "amount"],
    "principal": ["principal", "principalcomponent", "principalamount", "prin", "principalpaid"],
    "interest": ["interest", "interestcomponent", "interestamount", "int", "interestpaid"],
    "balance": ["closingprincipal", "closingbalance", "principaloutstanding", "outstanding", "balance", "closing",
                "os", "balanceprincipal"],
}
LOAN_GROUPS = ("Loans (Liability)", "Secured Loans", "Unsecured Loans")


class LoansModule(EntryModule):
    key = "loans"
    texts = StepText(
        bring_in="Bring in the lender's repayment schedule or loan statement (Excel, or the lender's PDF such as Bajaj "
                 "Finance's RPS) and choose the loan ledger. "
                 "Instalments up to today are taken. No schedule, no entry – never guess the break-up.",
        check="One line per instalment: interest Dr / loan Cr. Grey: the interest is already in Tally. The EMI "
              "itself is booked from the Bank screen (Loan Dr / Bank Cr).",
        post="Green instalments are posted as a Journal: Interest on loan Dr / Loan A/c Cr.",
        report="Loan ledger in Tally vs the schedule's outstanding, and the year's interest per lender (194A TDS).")

    def loan_ledgers(self) -> list[str]:
        return sorted(l["name"] for l in MS.get(self.s)["ledgers"]
                      if l.get("primary") in LOAN_GROUPS or l.get("parent") in LOAN_GROUPS)

    # ① ----------------------------------------------------------------------------------------------------------
    def bring_in(self, path: str, progress=None, lender: str = "", upto: str = "", **kw) -> dict:
        MS.refresh(self.s)
        loans = self.loan_ledgers()
        if not lender:
            return {"need": {"name": "lender", "title": "Which loan is this schedule for? (the loan ledger in Tally)",
                             "options": loans or [l["name"] for l in MS.get(self.s)["ledgers"]]}}
        if lender not in MS.by_name(self.s):
            raise ValueError(f"'{lender}' is not a ledger in Tally")
        try:
            recs = records(path, WANT, need=("interest",), any_of=("date", "no"))
        except SheetError as e:
            raise ValueError(f"Schedule: {e}") from e
        last = dt.date.fromisoformat(upto) if upto else dt.date.today()
        rows = []
        for r in recs:
            if is_total(r):
                continue
            d = excel_date(r.get("date"))
            interest = num(r.get("interest"))
            if not d or interest <= 0:
                continue
            rows.append({"date": d, "no": s(r.get("no")), "emi": num(r.get("emi")), "principal": num(r.get("principal")),
                         "interest": interest, "balance": num(r.get("balance")) if r.get("balance") not in (None, "")
                         else None})
        if not rows:
            raise ValueError("No instalment with a date and an interest amount was found in this schedule.")
        self.s.db.set(f"loan_schedule:{self.s.code}:{lender}",
                      [{**x, "date": x["date"].isoformat()} for x in rows])
        start = self.s.db.get(f"books_from:{self.s.code}") or ""
        older = [x for x in rows if start and x["date"].isoformat() < start and x["date"] <= last]
        due = [x for x in rows if x["date"] <= last and x not in older]
        if not due:
            msg = f"Schedule kept for {lender} ({len(rows)} instalments); none is due up to {last:%d-%b-%Y}."
            self.s.db.log(self.s.code, self.key, "Loan schedule brought in", msg)
            return {"message": msg}
        d1 = min(x["date"] for x in due) - dt.timedelta(days=5)
        tags, vs = self.posted_tags(d1, last + dt.timedelta(days=5), progress)
        int_hits = []
        emi_hits = []
        for v in vs:
            for l, a in v["lines"]:
                if l == lender and a > 0:           # loan credited (interest added)
                    int_hits.append((v, r2(a)))
                if l == lender and a < 0:           # loan debited (EMI paid)
                    emi_hits.append((v, r2(-a)))
        res = collections.Counter()
        for x in due:
            row = self.make(lender, x)
            for v, a in int_hits:
                if abs(a - x["interest"]) < 1 and abs((dt.date.fromisoformat(v["date"]) - x["date"]).days) <= 5 \
                        and "[MVC " not in v["narration"]:
                    row["dup"] = f"{v['type']} {v['number']} dt {v['date']}"
                    break
            emi = next((v for v, a in emi_hits if x["emi"] and abs(a - x["emi"]) < 1 and
                        abs((dt.date.fromisoformat(v["date"]) - x["date"]).days) <= 7), None)
            row["notes"].append(f"EMI in Tally: {emi['type']} {emi['number']}" if emi else
                                "EMI not yet in Tally (Bank screen)" if x["emi"] else "")
            row["notes"] = [n for n in row["notes"] if n]
            res[self.add(row, tags)] += 1
        msg = (f"{lender}: {len(rows)} instalments in the schedule, {len(due)} due up to {last:%d-%b-%Y}: "
               f"{res['added']} new, {res['replaced']} again" + (f", {res['posted']} posted before" if res["posted"]
                                                                 else "") + "."
               + (f" {len(older)} instalment(s) before {start} not taken (the desk works from {start})."
                  if older else ""))
        self.s.db.log(self.s.code, self.key, "Loan schedule brought in", msg)
        return {"message": msg}

    def make(self, lender: str, x: dict) -> dict:
        d = x["date"]
        problems = []
        if x["emi"] and x["principal"] and abs(x["principal"] + x["interest"] - x["emi"]) > 1:
            problems.append({"level": "amber", "text": f"Principal {x['principal']:,.2f} + interest "
                             f"{x['interest']:,.2f} is not the EMI {x['emi']:,.2f} – check the schedule"})
        narr = (f"Interest on {lender} for instalment {x['no'] or ''} due {d:%d-%m-%Y} "
                f"(EMI {x['emi']:,.2f}, principal {x['principal']:,.2f})")
        v = self.voucher("Journal", d.isoformat(), narr, [{"head": f"INTEREST:{lender}", "side": "Dr",
                                                           "amount": x["interest"]},
                                                          {"head": f"LOAN:{lender}", "ledger": lender, "side": "Cr",
                                                           "amount": x["interest"]}])
        return {"key": f"{lender}|{d.isoformat()}", "kind": "interest", "date": d.isoformat(),
                "title": f"{lender} · {d:%d-%b-%Y}", "amount": x["interest"], "lender": lender, "emi": x["emi"],
                "principal": x["principal"], "balance": x["balance"], "vouchers": [v], "problems": problems,
                "notes": []}

    def fallback(self, head: str) -> str | None:
        return "LOAN_INTEREST" if head.startswith("INTEREST:") else super().fallback(head)

    # ④ ----------------------------------------------------------------------------------------------------------
    def reports(self) -> list[dict]:
        return [{"key": "tie_up", "title": "Loan balances: Tally vs schedule",
                 "tip": "Each loan ledger's balance in Tally against the schedule's outstanding after the last "
                        "instalment due"},
                {"key": "interest_year", "title": "Interest per lender for the year (194A)",
                 "ask": [{"name": "fy", "title": "Financial year (e.g. 2026-27)", "kind": "text",
                          "default": self._fy(dt.date.today())}]}]

    @staticmethod
    def _fy(d: dt.date) -> str:
        y = d.year if d.month >= 4 else d.year - 1
        return f"{y}-{str(y + 1)[2:]}"

    def report(self, what: str = "", progress=None, fy: str = "", **kw) -> dict:
        lenders = [k.split(":", 2)[2] for k in self._schedules()]
        if what == "tie_up":
            if not lenders:
                return {"message": "No schedule brought in yet."}
            MS.refresh(self.s)
            names = MS.by_name(self.s)
            today = dt.date.today()
            lines = []
            for lender in lenders:
                sch = self.s.db.get(f"loan_schedule:{self.s.code}:{lender}") or []
                due = [x for x in sch if x["date"] <= today.isoformat() and x.get("balance") is not None]
                tally_bal = r2(names.get(lender, {}).get("closing", 0.0))     # credit balance = plus
                if not due:
                    lines.append(f"{lender}: Tally {tally_bal:,.2f}; the schedule has no outstanding column.")
                    continue
                want = due[-1]["balance"]
                ok = abs(abs(tally_bal) - want) < 1
                lines.append(f"{lender}: Tally {abs(tally_bal):,.2f}, schedule after {due[-1]['date']} "
                             f"{want:,.2f} – {'matches' if ok else 'DOES NOT MATCH (EMIs or interest not entered?)'}")
            msg = "\n".join(lines) + "\n(Tally's balance is today's closing; post the Bank and Loans for the " \
                                     "month first.)"
            self.s.db.log(self.s.code, self.key, "Loan tie-up", msg)
            return {"message": msg}
        if what == "interest_year":
            m = re.match(r"^(\d{4})-\d{2}$", fy or "")
            if not m:
                raise ValueError("Financial year like 2026-27")
            y = int(m.group(1))
            d1, d2 = dt.date(y, 4, 1).isoformat(), dt.date(y + 1, 3, 31).isoformat()
            lines = []
            for lender in lenders:
                sch = self.s.db.get(f"loan_schedule:{self.s.code}:{lender}") or []
                tot = r2(sum(x["interest"] for x in sch if d1 <= x["date"] <= d2))
                lines.append(f"{lender}: interest {tot:,.2f} in FY {fy} (schedule); TDS 194A @10% would be "
                             f"{tot * 0.10:,.2f} – compare with the TDS sheet (SOP 7.5 / 9).")
            return {"message": "\n".join(lines) or "No schedule brought in yet."}
        return super().report(what)

    def _schedules(self) -> list[str]:
        return [r["key"] for r in self.s.db.q("SELECT key FROM kv WHERE key LIKE ?",
                                              (f"loan_schedule:{self.s.code}:%",))]
