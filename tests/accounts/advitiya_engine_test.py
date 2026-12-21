"""Advitiya Imaging Desk engine (accounts-engine/mc/mvc with packs/advitiya.py) against the fake Tally
(tests/accounts/mc_mock_tally.py with MOCK_CLIENT=advitiya; made-up data only). Plain CPython, no browser:

    python3 tests/accounts/advitiya_engine_test.py

Covers the SOP: Day Sheet (blank = cash, Paytm = UPI, split, Madhuban credit, unclear remark, day total), UPI tie-up,
expense vouchers (cash / party + cash / consumables by bank), loan interest (already-entered month grey), salary + EPF,
TDS sheet and the quarterly return data, ledger map, posting and not posting twice.
"""
from __future__ import annotations

import datetime as dt
import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ["MOCK_CLIENT"] = "advitiya"
sys.path.insert(0, os.path.join(ROOT, "accounts-engine", "mc"))
sys.path.insert(0, os.path.join(ROOT, "tests", "accounts"))

import mc_mock_tally as mock  # noqa: E402
from openpyxl import Workbook  # noqa: E402

from mvc import api  # noqa: E402
from mvc.core.db import DB  # noqa: E402
from mvc.core.session import Session  # noqa: E402
from mvc.packs.advitiya import PACK  # noqa: E402

CO = "ADVITIYA IMAGING & MEDICAL SYSTEMS PRIVATE LIMITED"


def xlsx(path: str, sheets: dict[str, list[list]]) -> str:
    wb = Workbook()
    wb.remove(wb.active)
    for name, rows in sheets.items():
        ws = wb.create_sheet(name)
        for r in rows:
            ws.append(r)
    wb.save(path)
    return path


class Advitiya(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv, cls.url = mock.start(0)

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def setUp(self):
        mock.STATE.reset()
        self.dir = tempfile.mkdtemp()
        db = DB(self.dir)
        db.set("tally_url", self.url)
        self.s = Session(PACK, db)
        api.refresh_masters(self.s)

    def tearDown(self):
        self.s.db.close()

    def f(self, name):
        return os.path.join(self.dir, name)

    def rows(self, key):
        return api.mod_rows(self.s, key)

    def posted(self):
        return [b for _, b in mock.STATE.imports]

    # ------------------------------------------------------------------------------------------------ state
    def test_menu_and_home(self):
        st = api.state(self.s)
        keys = [m["key"] for m in st["menu"]]
        self.assertNotIn("gst", keys)                       # no GST for this client
        for k in ("sales", "bank", "purchases", "loans", "tds", "payroll"):
            self.assertTrue(next(m for m in st["menu"] if m["key"] == k)["ready"], k)
        self.assertEqual(st["contact"], "Dr. Rajeev Misra")
        home = api.home(self.s)[0]
        sales = next(p for p in home["pending"] if p["module"] == "sales")
        self.assertEqual(sales["upto"], "2026-09-30")
        self.assertTrue(st["texts"]["bank"]["report"].endswith("journal.") and "Rajeev" in st["texts"]["bank"]["report"])

    # ------------------------------------------------------------------------------------------------ Sales
    def day_sheet(self):
        return xlsx(self.f("daysheet.xlsx"), {
            "Nov": [["Day Sheet – November"], ["Date", "Patient Name", "Bill No", "Amount", "Remark"],
                    [dt.date(2026, 11, 2), "A", "1", 500, None],
                    [dt.date(2026, 11, 2), "B", "2", 700, "Paytm"],
                    [dt.date(2026, 11, 2), "C", "3", 1000, "cash 400 paytm 600"],
                    [dt.date(2026, 11, 2), "D", "4", 1500, "Madhuban"],
                    [dt.date(2026, 11, 2), "E", "5", 300, "ref Dr X"],
                    ["Total", None, None, 4000, None]],
            "03.11.2026": [["Patient", "Amount", "Remarks"], ["F", 800, ""], ["G", 200, "PAYTM"]],
        })

    def test_day_sheet(self):
        r = api.mod_bring_in(self.s, "sales", self.day_sheet())
        self.assertIn("2 day(s)", r["message"])
        rows = {x["date"]: x for x in self.rows("sales")}
        d2, d3 = rows["2026-11-02"], rows["2026-11-03"]
        self.assertEqual((d2["cash"], d2["upi"], d2["credit"]), (900.0, 1300.0, 1500.0))
        self.assertEqual(d2["status"], "amber")             # bill #5 not understood
        self.assertIn("#5", d2["reason"])
        api.mod_accept(self.s, "sales", [d2["id"]])          # Accept does not post a day with an unclear bill
        d2 = next(x for x in self.rows("sales") if x["date"] == "2026-11-02")
        self.assertEqual(d2["status"], "amber")
        self.assertIn("#5", d2["reason"])
        self.assertEqual((d3["cash"], d3["upi"]), (800.0, 200.0))   # date from the sheet's name
        # bill #5 is cash: the day now adds up to the Total row
        api.sales_classify(self.s, d2["id"], 5, "CASH")
        d2 = next(x for x in self.rows("sales") if x["date"] == "2026-11-02")
        self.assertEqual(d2["cash"], 1200.0)
        self.assertNotEqual(d2["status"], "red", d2["reason"])
        # ledgers guessed from Tally names -> please check; Accept remembers them
        api.mod_accept(self.s, "sales", [d2["id"], d3["id"]])
        d2, d3 = (next(x for x in self.rows("sales") if x["date"] == d) for d in ("2026-11-02", "2026-11-03"))
        self.assertEqual(d2["status"], "green", d2["reason"])
        v = {x["entries"][0]["ledger"]: x for x in d2["vouchers"]}
        self.assertEqual(set(v), {"Cash", "UPI A/c", "Madhuban Hospital"})
        self.assertEqual(v["Cash"]["vch_type"], "Receipt")
        res = api.mod_post(self.s, "sales", [d2["id"], d3["id"]])
        self.assertEqual(res, {"posted": 2, "failed": []})
        self.assertEqual(len(self.posted()), 5)
        self.assertTrue(all("[MVC sales:" in b for b in self.posted()))
        # bring the same sheet in again: nothing to post twice
        api.mod_bring_in(self.s, "sales", self.day_sheet())
        self.assertTrue(all(x["status"] == "grey" for x in self.rows("sales")))
        # Home: books now up to 3-Nov for sales
        self.assertEqual(next(p for p in api.home(self.s)[0]["pending"] if p["module"] == "sales")["posted_upto"],
                         "2026-11-03")

    def test_day_total_blocks(self):
        path = xlsx(self.f("bad.xlsx"), {"S": [["Date", "Amount", "Remark"], [dt.date(2026, 11, 4), 500, None],
                                               ["Total", 900, None]]})
        api.mod_bring_in(self.s, "sales", path)
        row = self.rows("sales")[0]
        self.assertEqual(row["status"], "red")
        self.assertIn("Total row", row["reason"])

    def test_hand_entered_day_warns(self):
        path = xlsx(self.f("oct1.xlsx"), {"S": [["Date", "Amount", "Remark"], [dt.date(2026, 10, 1), 3000, None]]})
        api.mod_bring_in(self.s, "sales", path)
        api.mod_accept(self.s, "sales", [])                 # nothing selected: still amber
        row = self.rows("sales")[0]
        self.assertEqual(row["status"], "amber")
        self.assertTrue(any("Tally already has sales" in p["text"] for p in row["problems"]))

    def test_upi_tie_up(self):
        path = xlsx(self.f("oct.xlsx"), {"S": [["Date", "Amount", "Remark"], [dt.date(2026, 10, 12), 5000, "paytm"]]})
        api.mod_bring_in(self.s, "sales", path)
        rid = self.rows("sales")[0]["id"]
        api.mod_accept(self.s, "sales", [rid])
        api.mod_post(self.s, "sales", [rid])
        r = api.mod_report(self.s, "sales", "upi_tieup", {"month": "2026-10"})
        self.assertIn("Difference: 100.00", r["message"])
        ch = next(x for x in self.rows("sales") if x["kind"] == "upi_charges")
        self.assertEqual(ch["amount"], 100.0)
        e = ch["vouchers"][0]["entries"]
        self.assertEqual((e[0]["ledger"], e[1]["ledger"]), ("UPI Charges", "UPI A/c"))

    # ------------------------------------------------------------------------------------------------ vouchers
    def test_expense_vouchers(self):
        path = xlsx(self.f("vch.xlsx"), {"V": [
            ["Date", "Voucher No", "Description", "Amount", "Paid by", "Party"],
            [dt.date(2026, 8, 3), "11", "Petrol for ambulance car", 500, "Cash", None],
            [dt.date(2026, 8, 4), "12", "AC repair", 1200, "Cash", "Ramesh Kumar"],
            [dt.date(2026, 8, 5), "13", "X-ray films", 12500, "Bank", "Shree Medical Agencies"],
            [dt.date(2026, 8, 6), "14", "Mystery item", 90, "", None],
            [dt.date(2026, 8, 7), "15", "Some payment", 90, "Bank", None]]})
        api.mod_bring_in(self.s, "purchases", path)
        rows = {x["vno"]: x for x in self.rows("purchases")}
        self.assertEqual([v["vch_type"] for v in rows["11"]["vouchers"]], ["Payment"])
        self.assertEqual([v["vch_type"] for v in rows["12"]["vouchers"]], ["Journal", "Payment"])
        self.assertEqual([v["vch_type"] for v in rows["13"]["vouchers"]], ["Journal"])     # bank pays from Bank
        self.assertEqual(rows["13"]["vouchers"][0]["entries"][0]["ledger"], "Consumables Purchase")
        self.assertEqual(rows["14"]["status"], "amber")      # head not known
        self.assertEqual(rows["15"]["status"], "red")        # bank, no party
        heads = api.mod_heads(self.s, "purchases", [rows["14"]["id"]])
        h = next(x for x in heads if x["head"].startswith("EXP:"))
        api.mod_set_ledger(self.s, "purchases", [rows["14"]["id"]], h["head"], "Stationery & Printing")
        api.mod_accept(self.s, "purchases", [rows[k]["id"] for k in ("11", "12", "13", "14")])
        rows = {x["vno"]: x for x in self.rows("purchases")}
        for k in ("11", "12", "13", "14"):
            self.assertEqual(rows[k]["status"], "green", (k, rows[k]["reason"]))
        r = api.mod_post(self.s, "purchases", [rows[k]["id"] for k in ("11", "12", "13", "14")])
        self.assertEqual(r["posted"], 4)
        self.assertEqual(len(self.posted()), 5)
        tpl = api.mod_report(self.s, "purchases", "template")
        self.assertTrue(os.path.exists(tpl["files"][0]) and "Paid by" in tpl["copy"])

    # ------------------------------------------------------------------------------------------------ loans
    def test_loan_interest(self):
        path = xlsx(self.f("bajaj.xlsx"), {"Schedule": [
            ["Inst No", "Due Date", "EMI", "Principal", "Interest", "Closing Principal"],
            [1, dt.date(2026, 10, 5), 10000, 7500, 2500, 292500],
            [2, dt.date(2026, 11, 5), 10000, 7560, 2440, 284940],
            [3, dt.date(2099, 12, 5), 10000, 7620, 2380, 277320]]})
        r = api.mod_bring_in(self.s, "loans", path)
        self.assertIn("need", r)
        self.assertIn("Bajaj Finance Loan", r["need"]["options"])
        api.mod_bring_in(self.s, "loans", path, lender="Bajaj Finance Loan")
        rows = {x["date"]: x for x in self.rows("loans")}
        self.assertEqual(set(rows), {"2026-10-05", "2026-11-05"})          # future one not taken
        self.assertEqual(rows["2026-10-05"]["status"], "grey")             # already entered by hand
        nov = rows["2026-11-05"]
        e = nov["vouchers"][0]["entries"]
        self.assertEqual((e[0]["ledger"], e[1]["ledger"], e[0]["amount"]),
                         ("Interest on Bajaj Finance Loan", "Bajaj Finance Loan", 2440.0))
        self.assertIn("EMI not yet in Tally", " ".join(nov["notes"]))

    # ------------------------------------------------------------------------------------------------ salary
    def test_salary(self):
        path = xlsx(self.f("salary.xlsx"), {"Nov": [
            ["Name", "Gross Salary", "EPF", "Employer PF", "Net Salary", "Type"],
            ["Ramesh Kumar", 15000, 1800, 1800, 13200, ""],
            ["Sita Devi", 8000, 0, 0, 8000, "Stipend"],
            ["Total", 23000, 1800, 1800, 21200, ""]]})
        r = api.mod_bring_in(self.s, "payroll", path)
        self.assertEqual(r["need"]["name"], "month")
        api.mod_bring_in(self.s, "payroll", path, month="2026-11")
        row = self.rows("payroll")[0]
        self.assertEqual(row["status"], "amber")
        self.assertTrue(any("Sita Devi: no PF" in p["text"] for p in row["problems"]))
        sal = row["vouchers"][0]["entries"]
        by = {(e["ledger"], e["side"]): e["amount"] for e in sal}
        self.assertEqual(by[("Salary", "Dr")], 23000.0)
        self.assertEqual(by[("Ramesh Kumar", "Cr")], 13200.0)              # own ledger
        self.assertEqual(by[("Salary Payable", "Cr")], 8000.0)            # no ledger: salary payable
        self.assertEqual(by[("EPF Payable (Employee Contribution)", "Cr")], 1800.0)
        er = row["vouchers"][1]["entries"]
        self.assertEqual((er[0]["ledger"], er[1]["ledger"]), ("EPF (Employer Contribution)",
                                                              "EPF Payable (Employer Contribution)"))
        api.mod_accept(self.s, "payroll", [row["id"]])
        self.assertEqual(self.rows("payroll")[0]["status"], "green")
        self.assertEqual(api.mod_post(self.s, "payroll", [row["id"]])["posted"], 1)

    def test_salary_sheet_wrong_is_red(self):
        path = xlsx(self.f("s2.xlsx"), {"S": [["Name", "Gross", "PF", "Net"], ["A", 10000, 1200, 9000]]})
        api.mod_bring_in(self.s, "payroll", path, month="2026-11")
        self.assertEqual(self.rows("payroll")[0]["status"], "red")

    # ------------------------------------------------------------------------------------------------ TDS
    def test_tds_and_return(self):
        path = xlsx(self.f("tds.xlsx"), {"TDS": [
            ["Date", "Party Name", "PAN", "Section", "Amount Paid", "TDS"],
            [dt.date(2026, 10, 10), "Dr. Anil Sharma", "ABCDE1234F", "194J", 50000, 5000],
            [dt.date(2026, 11, 5), "Bajaj Finance Loan", "AAACB1234C", "194 A", 2440, 244],
            [dt.date(2026, 11, 9), "Dr. Anil Sharma", "BADPAN", "194J", 10000, 300]]})
        api.mod_bring_in(self.s, "tds", path)
        rows = self.rows("tds")
        self.assertEqual(len(rows), 3)
        a = next(r for r in rows if r["paid"] == 50000)
        self.assertEqual([e["ledger"] for e in a["vouchers"][0]["entries"]], ["Dr. Anil Sharma", "TDS Payable 194J"])
        bad = next(r for r in rows if r["paid"] == 10000)
        self.assertEqual(bad["status"], "amber")
        txt = " ".join(p["text"] for p in bad["problems"])
        self.assertIn("PAN", txt)
        self.assertIn("3.0%", txt)
        ids = [r["id"] for r in rows]
        api.mod_accept(self.s, "tds", ids)
        self.assertEqual(api.mod_post(self.s, "tds", ids)["posted"], 3)
        api.tds_add_challan(self.s, "2026-11-07", "194J", 5000, "0510001", "12345")
        r = api.mod_report(self.s, "tds", "return", {"quarter": "2026-27 Q3"})
        self.assertIn("3 deductee line(s)", r["message"])
        self.assertIn("194J: TDS 5,300.00, challans 5,000.00 – DIFFERENCE 300.00", r["message"])
        self.assertTrue(os.path.exists(r["files"][0]))

    # ------------------------------------------------------------------------------------------------ other
    def test_ledger_map_and_questions(self):
        m = {x["head"]: x for x in api.ledger_map(self.s)}
        self.assertEqual(m["UPI"]["ledger"], "UPI A/c")
        self.assertEqual(m["SALES"]["ledger"], "Sales - Diagnostic")
        api.ledger_map_set(self.s, "SALES", "Madhuban Hospital")
        self.assertTrue({x["head"]: x for x in api.ledger_map(self.s)}["SALES"]["sure"])
        with self.assertRaises(ValueError):
            api.ledger_map_set(self.s, "SALES", "No Such Ledger")
        api.question_add(self.s, "Voucher 14: what is the mystery item?", "purchases")
        self.assertIn("1. Voucher 14", api.questions_message(self.s))
        api.question_answer(self.s, 0, "Stationery")
        self.assertEqual(api.questions(self.s), [])
        v = api.visit_list(self.s, "2026-11")
        self.assertIn("Day sheet", v["message"])
        api.visit_mark(self.s, "2026-11", v["items"][0]["text"])
        self.assertNotIn(v["items"][0]["text"], api.visit_list(self.s, "2026-11")["message"])

    def test_tally_name_override(self):
        api.set_tally_name(self.s, "AIM", "Advitiya Imaging (2026-27)")
        self.assertEqual(api.tally_status(self.s)["state"], "not_loaded")
        api.set_tally_name(self.s, "AIM", "")
        self.assertEqual(api.tally_status(self.s)["state"], "loaded")


if __name__ == "__main__":
    unittest.main(verbosity=2)
