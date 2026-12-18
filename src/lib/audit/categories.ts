// Queries grouped by their kind (docs/AUDIT_DESK.md "Queries to Clear"): 4,000 single queries read as a few dozen
// kinds ("Cash balance negative – 120"), so staff clear one kind at a time. Each query stays separate and is
// marked on its own. Also which queries are not on the visit list at all (GST follow-up, worked on the GST tab).
// Pure: used by the screens, the server and the reports.
import type { Issue } from "./types";

/**
 * GST follow-up points are worked by MVC staff on the GST tab and come in the 15-day report; they are not shown on
 * the visit list: the 2B lists (in books not in 2B, in 2B not in books), purchase register vs 2B, and the filed
 * GSTR-1 / GSTR-3B against the books (each month's reason is written on the GST tab).
 */
export const OFF_VISIT_LIST = ["purchase:track:", "purchase:2b:", "gst:filed:", "gst:3b:"];
export const onVisitList = (i: Pick<Issue, "key">) => !OFF_VISIT_LIST.some((k) => i.key.startsWith(k));

const NAMES: Record<string, string> = {
  cash_negative: "Cash balance negative",
  cash_opening: "Cash opening differs from last audit",
  cash_duplicate: "Cash entry entered twice?",
  cash_40A3: "Cash payment over limit (40A(3))",
  cash_40A3_day: "Cash paid to one party in a day over limit (40A(3))",
  cash_269ST: "Cash receipt over limit (269ST)",
  cash_loan_269SS: "Loan taken in cash (269SS)",
  cash_loan_269T: "Loan repaid / given in cash (269T)",
  vouching: "Cash bill checking: problem found",
  bank_not_in_books: "Bank entry not in Tally",
  bank_twice: "Bank entry in Tally twice",
  bank_to_suspense: "Bank entry put to Suspense",
  bank_late: "Bank entry made late",
  brs_old: "Old BRS item",
  brs_difference: "BRS does not agree",
  suspense_old: "Old Suspense entry",
  suspense_rising: "Suspense going up",
  suspense_entry: "Entry put to Suspense",
  cgst_ne_sgst: "CGST and SGST not equal",
  igst_mix: "IGST and CGST/SGST on one bill",
  inter_cgst: "Inter-state bill with CGST/SGST",
  intra_igst: "Same-state bill with IGST",
  tax_wrong: "Tax not equal to value x rate",
  rate_odd: "Tax not at a GST rate",
  gst_rate_wrong: "Wrong GST rate / tax on a sales bill",
  no_taxable: "Tax charged, no taxable value",
  no_gstin: "Input tax on a party without GSTIN",
  purchase_ratio: "Purchases against sales unusual",
  "2b_books_only": "In books, not in GSTR-2B",
  "2b_2b_only": "In GSTR-2B, not in books",
  "2b_different": "Books and GSTR-2B differ",
  "2b_itc_not_available": "2B: input tax not available",
  "2b_not_in_books": "In GSTR-2B, not in books",
  "2b_not_in_2b": "In books, not in GSTR-2B",
  gstr1_missing: "Bill not in the filed GSTR-1",
  gstr1_differs: "Filed GSTR-1 differs from the books",
  gstr1_extra: "In the filed GSTR-1, not in the books",
  gstr1_b2c: "B2C in the filed GSTR-1 differs",
  gstr1_b2c_rate: "GSTR-1 B2C by rate differs",
  gstr3b_differs: "Filed GSTR-3B differs from the working",
  hsn_rate: "HSN summary differs from the books",
  marg_changed: "Marg bill changed after its day",
  marg_not_in_tally: "Marg bill not entered in Tally",
  marg_not_in_marg: "Bill in Tally, not in Marg",
  marg_differs: "Marg and Tally bill differ",
  marg_day: "Marg and Tally day's sales differ",
  rcm_short: "RCM not booked in full",
  tds_short: "TDS not / short deducted",
  tds_no_pan: "PAN missing for TDS party",
  tds_unpaid: "TDS not deposited",
  tds_late: "TDS deposited late",
  wrong_group: "Ledger may be in the wrong group",
  claude_group: "Ledger may be in the wrong group (Claude)",
  ledger_moved: "Ledger moved to another group",
  ledger_new: "New ledger since last audit",
  ledger_removed: "Ledger with a balance removed",
  books_incomplete: "Data check: app vs Tally",
  opening_differs: "Opening differs from the audited closing",
  ic_balance: "Two companies: balances do not agree",
  ic_no_ledger: "Two companies: no ledger for the other",
  ic_sale_unmatched: "Two companies: sale not in the other's purchases",
  ic_188: "Related party transactions (s.188)",
  ic_185: "Loan to director's concern (s.185)",
  ic_40A2b: "Payments to a related concern (40A(2)(b))",
  pair_balance: "Two companies: ledger pair does not agree",
  pair_bills_missing: "Two companies: bills not entered",
  party_opening_only: "Party with only an opening balance",
  party_no_billing: "Party with money but no billing",
  party_no_receipt: "Party not paid for 90+ days",
  party_old_dues: "Party dues 180+ days",
  party_wrong_side: "Party balance on the wrong side",
  party_big: "Party balance above materiality",
  party_loan: "Loan among parties",
  party_duplicate: "Same party, many ledgers",
  party_dead: "Dead party ledger",
  visit: "Added on a visit",
  staff: "Added by staff",
};

/** The kind a query belongs to, as staff read it ("Cash balance negative"). */
export function categoryOf(i: Pick<Issue, "check" | "title">): string {
  if (NAMES[i.check]) return NAMES[i.check];
  if (/_missing$|_diff$|_total$/.test(i.check)) {
    const tag = i.check.replace(/_(missing|diff|total)$/, "");
    const what = tag === "final_marg" ? "Final sales vs Marg" : tag === "marg_tally" ? "Marg vs Tally sales" : tag === "gstr1" ? "GSTR-1 sheet vs books" : tag.replace(/_/g, " ");
    return `${what}: ${i.check.endsWith("_missing") ? "bill missing" : i.check.endsWith("_diff") ? "bill differs" : "totals differ"}`;
  }
  // a title without its dates, numbers and amounts ("Cash balance negative on 06-Apr" -> "Cash balance negative")
  return i.title.replace(/\b(on|of|in|for|since)\s+[\w\-/ ]*\d[\w\-/ ]*$/i, "").replace(/[\d,.₹]+/g, "").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim() || i.check;
}

export interface Category { name: string; count: number; high: number }

/** The kinds in a list, most queries first. */
export function categories(list: Pick<Issue, "check" | "title" | "severity">[]): Category[] {
  const m = new Map<string, Category>();
  for (const i of list) {
    const name = categoryOf(i);
    const c = m.get(name) ?? { name, count: 0, high: 0 };
    c.count++;
    if (i.severity === "high") c.high++;
    m.set(name, c);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
