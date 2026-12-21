"""Client pack: Advitiya Imaging & Medical Systems Private Limited (SOP: Accounts – Advitiya Imaging).

One company. Work done in the MVC office from the data collected once a month at Sanket Diagnostic Centre, Zone 1,
MP Nagar (opposite DB Mall). No GST for this client. Bank account numbers are read from Tally on the office PC
(Settings → Read company details from Tally); they never go into this code.
"""
from __future__ import annotations

from ..core.pack import ChecklistItem, ClientPack, CompanySpec
from ..modules.daysheet import SalesModule
from ..modules.expenses import ExpensesModule
from ..modules.loans import LoansModule
from ..modules.payroll import PayrollModule
from ..modules.tds import TdsModule

PACK = ClientPack(
    app_id="ADVITIYA_DESK",
    app_name="Advitiya Imaging Desk",
    data_dir_name="AdvitiyaDesk",
    companies=(
        # the company's name in the client's Tally (the export shows 'ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd
        # 2024-2025 - (from 1-Apr-25)'; the '- (from …)' part is matched by itself)
        CompanySpec("AIM", "ADVITIYA IMAGING AND MEDICAL SYSTEMS P Ltd 2024-2025", "Advitiya Imaging", "#0F6E78",
                    "all bank accounts (statements from Dr. Rajeev Misra)"),
    ),
    # SOP section 1: sales, expense vouchers, bank, loans, salary + EPF, TDS. No GST (screen hidden, not removed).
    modules=("sales", "bank", "purchases", "loans", "tds", "payroll", "reports"),
    registry={"sales": SalesModule, "purchases": ExpensesModule, "loans": LoansModule, "payroll": PayrollModule,
              "tds": TdsModule},
    contact="Dr. Rajeev Misra",
    contacts=(
        ("Dr. Rajeev Misra", "+91 98260 50032", "Accounting data: day sheet, expense and consumable vouchers, salary "
                                                 "sheet, TDS sheet, bank and loan statements; all doubts (one list)"),
        ("Dr. Rachna Belapurkar", "+91 72473 70846", "OTP for the TDS return and Income Tax work"),
        ("Dr. Sumit Vema (Director)", "+91 88271 70846", "Only important matters"),
    ),
    # SOP section 11, monthly checklist (due day 0 = month end).
    checklist=(
        ChecklistItem("reports", "Call Dr. Rajeev Misra, then visit Sanket Diagnostic Centre and collect the month's "
                                 "data (list in Reports & Send)", 7),
        ChecklistItem("sales", "Sales from the Day Sheet: cash and UPI separately, every day's total agrees", 0),
        ChecklistItem("sales", "UPI tie-up with the bank; the difference to UPI charges", 0),
        ChecklistItem("purchases", "Daily expense vouchers and consumable purchase vouchers entered", 0),
        ChecklistItem("bank", "Bank entries done; closing balance agrees with the statement", 0),
        ChecklistItem("loans", "Loan EMI: interest booked separately (194A)", 0),
        ChecklistItem("payroll", "Salary and EPF payable booked as per the salary sheet", 0),
        ChecklistItem("tds", "TDS entries as per the TDS sheet; TDS paid booked from the bank", 0),
        ChecklistItem("reports", "Send all doubts to Dr. Rajeev Misra together (Questions list)", 0),
        ChecklistItem("tds", "Quarterly TDS return: data ready, tell Dr. Rachna Belapurkar for the OTP", 20, "quarter"),
    ),
    company_specific={
        "AIM": {
            "sales": ["Remark blank = CASH (never skip it). Paytm / UPI = UPI. Both written = split. Madhuban "
                      "Hospital = credit sale.",
                      "UPI money that reaches the bank is booked in Bank as Bank Dr / UPI A/c Cr – not as sales again."],
            "purchases": ["No GST for this client, so no GSTR-2B: this screen is for the daily expense vouchers and "
                          "consumable purchase vouchers (SOP 5).",
                          "Consumables paid by bank: only Consumables Dr / Party Cr here; the payment is booked in Bank."],
            "bank": ["UPI credits: Bank Dr / UPI A/c Cr. Cash deposit: Contra (Bank Dr / Cash Cr), never income.",
                     "EMI: the whole EMI to the loan ledger here; the interest is booked from Loans.",
                     "Salary paid: Staff Dr / Bank Cr. TDS / EPF deposited: payable Dr / Bank Cr."],
            "loans": ["Bajaj Finance: interest for the whole of 2026-27 is already in Tally (shown grey when brought "
                      "in); the EMI itself is booked from Bank.",
                      "New loan: entries not done yet – bring in its repayment schedule from the start."],
            "tds": ["Challans are paid by the client itself: write their details in ④ for the return."],
            "payroll": ["Stipend / no-PF staff: work out the PF position in detail (pending point)."],
        },
    },
    # Where the books stood on 21-Dec-2026 (MVC status sheet). (module, text, entered up to)
    pending=(
        # From the client's current Tally (Day Book export, 21-Dec-2026). The MVC status sheet said more was done; the
        # Tally is what counts.
        ("sales", "Day Sheet sales (cash, UPI, Madhuban) are in Tally for April–May 2026 only – June to November to "
                  "enter (Day Sheets needed for Jun, Jul, Aug, Oct, Nov)", "2026-05-31"),
        ("sales", "UPI charges: none booked for 2026-27 – do the UPI tie-up for each month once its sales and bank "
                  "are in", ""),
        ("bank", "IDFC bank is in Tally up to 31-Jul-2026 – August to November to enter (statements needed)",
         "2026-07-31"),
        ("purchases", "Cash expense vouchers are in Tally up to May 2026 (party bills up to 23-Jul) – June to "
                      "November to enter (Aug vouchers received as a scanned PDF)", "2026-05-31"),
        ("payroll", "No salary booked at all for 2026-27 – April to November salary journals to enter (salary sheets "
                    "needed for Apr–Aug, Oct, Nov); no EPF ledgers in Tally yet – create them", ""),
        ("tds", "TDS entries are in Tally for April–June 2026 – July to November to enter; Q3 return due 31-Jan-2027 "
                "(challans paid by the client)", "2026-06-30"),
        ("loans", "Bajaj Finance interest is entered for the whole year; EMIs come with the bank (to 31-Jul in "
                  "Tally). The NEW loan is not in Tally at all – get its schedule and sanction letter", "2026-07-31"),
        ("reports", "FY 2025-26: the expense increase made while finalising the audit is one lump – break it into "
                    "small parts (needs the audited ledgers)", ""),
    ),
    # The work is on FY 2026-27 only; FY 2025-26 (Tally) is read to learn ledgers and habits, never entered again.
    books_from="2026-04-01",
    future=(
        "Start asking the client for advance tax payments (15 Jun, 15 Sep, 15 Dec, 15 Mar).",
        "Discuss with the client: take the sales and purchase data twice a month instead of once.",
        "PF working: work out in detail the staff on stipend, where PF is not deducted.",
    ),
)
