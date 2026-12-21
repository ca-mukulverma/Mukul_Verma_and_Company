"""Client pack: Shri Mangalnath Constructions + Clump & Coppice Private Limited (one shared SOP).

Only names, codes, colours, the modules used and the SOP checklist live here. GSTINs and bank account numbers are
read from Tally on the office PC (Settings → Read company details from Tally); they never go into this code.
"""
from __future__ import annotations

from ..core.pack import ChecklistItem, ClientPack, CompanySpec, StarButton

PACK = ClientPack(
    app_id="MC_DESK",
    app_name="Mangalnath & Clump Desk",
    data_dir_name="MCDesk",
    companies=(
        CompanySpec("SMC", "SHRI MANGALNATH CONSTRUCTIONS", "Mangalnath", "#1F4E9D", "UCO Bank CC"),
        CompanySpec("CNC", "CLUMP & COPPICE PRIVATE LIMITED", "Clump & Coppice", "#2E7D5B",
                    "Canara, IndusInd 1071, IndusInd CC 1681"),
    ),
    # SOP sections 3-9. TDS and Payroll are not part of this client's work: hidden, not removed.
    modules=("sales", "bank", "purchases", "loans", "gst", "reports"),
    # SOP section 10, monthly checklist (due day 0 = month end).
    checklist=(
        ChecklistItem("sales", "Make new sales bills from work order and payment memorandum", 0),
        ChecklistItem("gst", "Put every new sales bill in the GST working sheet", 0),
        ChecklistItem("bank", "Bank entries from the statement; unclear lines to Suspense", 0),
        ChecklistItem("reports", "Send the Suspense list (PDF) to Sourabh Dixit", 0),
        ChecklistItem("loans", "Loan EMI: split principal and interest", 0),
        ChecklistItem("purchases", "Purchase bills from parties (purchase / asset / expense separately)", 0),
        ChecklistItem("purchases", "Match GSTR-2B with books and enter missing invoices", 0),
        ChecklistItem("gst", "Accept GST TDS credits on the portal", 0),
        ChecklistItem("gst", "Quarterly GST return working; tell the OTP person in advance", 13, "quarter"),
        ChecklistItem("reports", "Send the party the list of bills not shown on GSTR-1", 5, "march"),
    ),
    star_buttons=(
        StarButton("bank", "split_receipt", "Split BMC / DFO receipt",
                   "Bank Dr net + TDS, GST TDS, security deposit, withheld Dr / party Cr gross"),
    ),
    contact="Sourabh Dixit",
    company_specific={
        "CNC": {
            "gst": ["DFO TDS credits: ask Sourabh Dixit before accepting; then make the invoice in Tally and show "
                    "it in GSTR-1.",
                    "GST return OTP: tell Vinay Timrai in advance."],
            "sales": ["DFO Sehore bills can be 5% or 18%: choose the rate on every line."],
        },
        "SMC": {
            "gst": ["GST return OTP and data: Sourabh Dixit."],
        },
    },
)
