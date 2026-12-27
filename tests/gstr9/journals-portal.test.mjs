import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Journals touching GST ledgers in Tally (set-offs, ITC reversed, RCM with
// ITC, CGST / SGST / IGST corrections), the GSTR-9 PDF reader, quarterly
// periods and the GSTR 9 WORKING sheet. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const P = await jiti.import(path.join(root, "src/lib/gst-read/gstr9.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const OTHER = "27AABCU9603R1ZM";

const file = {
  format: "mvc-tally-books",
  version: 1,
  company: "C",
  readAt: "",
  from: "",
  to: "",
  groups: [],
  ledgers: [
    { name: "Local Party", group: "Sundry Debtors", gstin: "23AABCL1234M1ZQ" },
    { name: "Office Expenses", group: "Indirect Expenses" },
    { name: "Outside Party", group: "Sundry Debtors", gstin: OTHER },
  ],
  voucherTypes: [
    { name: "Sales", base: "Sales" },
    { name: "Journal", base: "Journal" },
    { name: "Purchase", base: "Purchase" },
  ],
  stockItems: [],
  vouchers: [
    // Inter-state sale booked with CGST + SGST: a correction to suggest
    { id: "1", d: "2025-04-10", vt: "Sales", no: "S1", party: "Outside Party", l: [["Outside Party", -1180], ["Sales", 1000], ["CGST", 90], ["SGST", 90]] },
    // Purchase with ITC
    { id: "2", d: "2025-04-11", vt: "Purchase", no: "P1", party: "Local Party", l: [["Local Party", 1180], ["Purchases", -1000], ["Input CGST", -90], ["Input SGST", -90]] },
    // Journal crediting input tax: ITC reversed
    { id: "3", d: "2025-05-31", vt: "Journal", no: "J1", l: [["Input CGST", 20], ["Input SGST", 20], ["Office Expenses", -40]] },
    // Set-off of output tax against input tax: left out
    { id: "4", d: "2025-05-20", vt: "Journal", no: "J2", l: [["CGST", -50], ["Input CGST", 50]] },
    // RCM and its ITC in one journal: both taken
    { id: "5", d: "2025-06-05", vt: "Journal", no: "J3", l: [["Input IGST", -30], ["RCM IGST Payable", 30]] },
    // A sale passed as a journal
    { id: "6", d: "2025-06-06", vt: "Journal", no: "J4", party: "Local Party", l: [["Local Party", -590], ["Sales", 500], ["CGST", 45], ["SGST", 45]] },
  ],
};
const mapping = {
  by: "t",
  at: "",
  source: "staff",
  ledgers: {
    Sales: { role: "sales" },
    Purchases: { role: "purchase_goods" },
    "Office Expenses": { role: "ignore" },
    CGST: { role: "out_cgst" },
    SGST: { role: "out_sgst" },
    "Input CGST": { role: "in_cgst" },
    "Input SGST": { role: "in_sgst" },
    "Input IGST": { role: "in_igst" },
    "RCM IGST Payable": { role: "rcm_igst", rate: 18 },
    "Local Party": { role: "ignore" },
    "Outside Party": { role: "ignore" },
  },
};

test("journals: ITC reversed, set-off left out, RCM with ITC, sale as journal", () => {
  const res = B.workOutBooks([{ id: "f1", file, mapping, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });
  assert.equal(res.months["2025-05"].itcReversed.cgst, 20);
  assert.equal(res.months["2025-05"].itc.cgst, -20, "the reversal reduces the ITC of the books");
  assert.equal(res.leftOut.setoffs, 1);
  assert.equal(res.months["2025-06"].rcmOut.igst, 30);
  assert.equal(res.months["2025-06"].rcmOut.taxable, 166.67, "taxable value from the RCM ledger's rate");
  assert.equal(res.months["2025-06"].rcmIn.igst, 30);
  assert.equal(res.months["2025-06"].itc, undefined, "ITC on RCM is kept out of the ITC");
  assert.equal(res.months["2025-06"].sales.taxable, 500);
  assert.ok(res.vouchers.find((v) => v.no === "J4").journal);
  // CGST + SGST on an inter-state sale
  const s = res.suggestions.find((x) => x.no === "S1");
  assert.ok(s);
  assert.deepEqual(s.proposed, { igst: 180, cgst: 0, sgst: 0 });
});

test("staff decisions: correction accepted, set-off taken, voucher left out", () => {
  const review = {
    "f1|1": { fix: { igst: 180, cgst: 0, sgst: 0 }, by: "s", at: "" },
    "f1|6": { treat: "leave", by: "s", at: "" },
  };
  const res = B.workOutBooks([{ id: "f1", file, mapping, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 }, review);
  assert.equal(res.months["2025-04"].sales.igst, 180);
  assert.equal(res.months["2025-04"].sales.cgst, 0);
  assert.equal(res.suggestions.length, 0);
  assert.equal(res.leftOut.byStaff, 1);
  assert.equal(res.months["2025-06"].sales, undefined);
});

test("quarterly periods: one row per quarter, rates added up", () => {
  const periods = W.workPeriods([
    { start: "2025-04", months: ["2025-04", "2025-05", "2025-06"], quarterly: true },
    { start: "2025-07", months: ["2025-07"], quarterly: false },
  ]);
  assert.equal(periods[0].label, "Apr–Jun 2025");
  assert.equal(periods[0].quarterly, true);
  const h = (t) => ({ taxable: t, igst: 0, cgst: t * 0.09, sgst: t * 0.09, cess: 0 });
  const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const state = W.readState({
    books: { "2025-04": { sales: h(100) }, "2025-05": { sales: h(200) } },
    bookRates: { "2025-04": { rates: { 18: { sales: h(100), notes: Z } } }, "2025-05": { rates: { 18: { sales: h(200), notes: Z } } } },
  });
  const r = W.periodRates(state, periods, null);
  assert.equal(r.length, 2);
  assert.equal(r[0].booksNet.taxable, 300);
  assert.equal(r[0].rates["18"].sales.taxable, 300);
  assert.equal(r[0].ratesDontAdd, null);
});

test("GSTR-9 PDF: system-computed figures read table by table", () => {
  const lines = `FORM GSTR-9
Annual Return
Financial Year 2024-25
GSTIN ${GSTIN}
System Computed
4 Details of advances, inward and outward supplies made during the financial year on which tax is payable
A Supplies made to un-registered persons (B2C) 1,00,000.00 9,000.00 9,000.00 0.00 0.00
B Supplies made to registered persons (B2B) 50,000.00 4,500.00 4,500.00 0.00 0.00
5 Details of Outward supplies
D Exempted 2,000.00 0.00 0.00 0.00 0.00
6 Details of ITC
A Total amount of input tax credit availed through FORM GSTR-3B (sum total of Table 4A of FORM GSTR-3B) 5,000.00 5,000.00 100.00 0.00
8 Other ITC related information
A ITC as per GSTR-2B (Table 3(I) thereof) 6,000.00 6,000.00 200.00 0.00
Pt. V Particulars of the transactions for the previous FY declared in returns of April to September of current FY
10 Supplies / tax declared through Amendments (+) (net of debit notes) 3,000.00 270.00 270.00 0.00 0.00
13 ITC availed for the previous financial year 300.00 300.00 0.00 0.00`.split("\n");
  assert.ok(P.isGstr9Pdf(lines));
  const r = P.readGstr9Pdf(lines);
  assert.equal(r.gstin, GSTIN);
  assert.equal(r.rows["4A"].taxable, 100000);
  assert.equal(r.rows["4B"].central, 4500);
  assert.equal(r.rows["5D"].taxable, 2000);
  assert.equal(r.rows["6A"].central, 5000);
  assert.equal(r.rows["6A"].integrated, 100);
  assert.equal(r.rows["8A"].central, 6000);
  assert.equal(r.rows["10"].taxable, 3000);
  assert.equal(r.rows["13"].central, 300);
  assert.equal(r.rows["4K"], undefined, "a row not in the PDF is not taken from a later table");
});
