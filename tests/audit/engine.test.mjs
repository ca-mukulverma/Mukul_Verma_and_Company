import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import * as F from "./fixtures.mjs";

// The Audit Desk's checks (src/lib/audit, docs/AUDIT_DESK.md) on made-up books only.
// Run: node --test tests/audit/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/audit/books.ts"));
const C = await jiti.import(path.join(root, "src/lib/audit/cash.ts"));
const R = await jiti.import(path.join(root, "src/lib/audit/registers.ts"));
const G = await jiti.import(path.join(root, "src/lib/audit/gstr2b.ts"));
const K = await jiti.import(path.join(root, "src/lib/audit/bank.ts"));
const T = await jiti.import(path.join(root, "src/lib/audit/tds.ts"));
const LG = await jiti.import(path.join(root, "src/lib/audit/ledgers.ts"));
const GR = await jiti.import(path.join(root, "src/lib/audit/gst-returns.ts"));
const S = await jiti.import(path.join(root, "src/lib/audit/settings.ts"));
const RUN = await jiti.import(path.join(root, "src/lib/audit/run.ts"));

const adv = F.advantage();
const settings = { ...S.defaultSettings("ADVANTAGE", "Advantage Marketing"), kind: "proprietorship", gstin: F.ADV_GSTIN, partner: "RUDRA" };
const checks = (fs, c) => fs.filter((f) => f.check === c);

test("helpers: dates, numbers, invoice keys, group tree", () => {
  assert.equal(B.toYmd("05/11/2026"), "2026-11-05");
  assert.equal(B.toYmd("5-Nov-26"), "2026-11-05");
  assert.equal(B.toYmd("20261105"), "2026-11-05");
  assert.equal(B.toYmd(46331), "2026-11-05");
  assert.equal(B.num("2,00,000.00"), 200000);
  assert.equal(B.num("(1,500)"), -1500);
  assert.equal(B.num("1,500 Cr"), -1500);
  assert.equal(B.invKey("so/0001"), "SO0001");
  assert.equal(B.lastNumber("SG/2627/0844"), "844");
  assert.equal(B.fyOf("2027-02-01").label, "2026-27");
  const t = new B.Tree(adv.masters);
  assert.ok(t.isCash("Cash"));
  assert.ok(t.isBank("SBI Current A/c"));
  assert.ok(t.under("Alpha Traders", "Current Assets"));
  assert.equal(t.nature("Freight Inward"), "expense");
  assert.equal(B.taxHead(t, "Output CGST 9%"), "cgst");
  assert.equal(B.taxHead(t, "TDS Payable 194C"), "tds");
  assert.equal(B.taxHead(t, "RCM CGST Payable"), "rcm");
  assert.equal(B.rateInName("Output IGST 18%"), 18);
  assert.equal(B.balanceOn(adv, "Cash", "2026-11-04"), 50000 - 2500 - 15000 + 250000);
});

test("cash: 40A(3), 269ST, duplicates, negative balance, vouching list keeps marks", () => {
  const f = C.cashFindings(adv, settings, "2026-11-01", "2026-11-30");
  assert.equal(checks(f, "cash_40A3").length, 2, "15,000 and 90,000 paid in cash");
  assert.equal(checks(f, "cash_269ST").length, 1);
  assert.equal(checks(f, "cash_duplicate").length, 2, "both entries of the same day and amount are flagged");
  // 50,000 - 2,500 - 15,000 + 2,50,000 - 2,500 - 2,500 - 2,00,000 - 90,000 = -12,500 on 7 Nov
  const neg = checks(f, "cash_negative");
  assert.equal(neg.length, 1);
  assert.equal(neg[0].date, "2026-11-07");
  assert.equal(neg[0].amount, -12500);

  const list = C.vouchingList(adv, settings, "2026-11-01", "2026-11-30");
  assert.ok(list.lines.every((l) => l.type !== "Contra" || l.side === "payment"), "the deposit to the bank is on the list (a cash payment)");
  assert.equal(list.lines.filter((l) => l.side === "receipt").length, 1);
  assert.ok(list.lines.find((l) => l.amount === 90000).flags.some((x) => x.includes("40A(3)")));
  const marked = { ...list, lines: list.lines.map((l, i) => (i === 0 ? { ...l, mark: "problem", problem: "No voucher", by: "Staff" } : l)) };
  const again = C.mergeVouching(marked, C.vouchingList(adv, settings, "2026-11-01", "2026-11-30"));
  assert.equal(again.lines[0].mark, "problem");
  assert.equal(again.lines[0].problem, "No voucher");
});

test("registers: tax x rate, CGST = SGST, inter-state IGST", () => {
  const bills = R.registerBills(adv, "2026-11-01", "2026-11-30");
  const s101 = bills.find((b) => b.number === "S-101");
  assert.deepEqual([s101.taxable, s101.cgst, s101.sgst, s101.kind], [10000, 900, 900, "sales"]);
  assert.equal(R.effectiveRate(s101), 18);
  const f = R.registerFindings(bills, F.ADV_GSTIN);
  assert.deepEqual(checks(f, "cgst_ne_sgst").map((x) => x.voucher), ["S-102"]);
  assert.deepEqual(checks(f, "inter_cgst").map((x) => x.voucher), ["S-103"]);
  assert.equal(checks(f, "tax_wrong").length, 0, "S-102's total tax is still 18%");
});

test("GSTR-2B: parse, match with reasons", () => {
  const docs = G.parse2b(F.B2B_JSON);
  assert.equal(docs.length, 4);
  assert.equal(docs[0].period, "2026-11");
  assert.equal(docs[0].date, "2026-11-12");
  const bills = R.registerBills(adv, "2026-11-01", "2026-11-30");
  const rows = G.match2b(bills, docs);
  const byRef = (r) => rows.find((x) => x.bill?.ref === r);
  assert.equal(byRef("SO/0001").status, "matched");
  assert.match(byRef("SO/0001").why[0], /typed differently/);
  assert.equal(byRef("SO-2").status, "different");
  assert.ok(byRef("SO-2").why.some((w) => w.startsWith("taxable")));
  assert.equal(byRef("M-77").status, "books_only");
  const only2b = rows.filter((r) => r.status === "2b_only").map((r) => r.doc.invNo);
  assert.deepEqual(only2b.sort(), ["QT-9", "SO-3"], "transport bill (no tax in books) and the missing SO-3");
  const f = G.match2bFindings(rows);
  assert.ok(f.find((x) => x.check === "2b_books_only").title.includes("not in GSTR-2B"));
});

test("bank: statement reading, pairing, entered twice, BRS, suspense rising", () => {
  const { lines, problem } = K.readStatement(F.STATEMENT_ROWS);
  assert.equal(problem, undefined);
  assert.equal(lines.length, 4);
  assert.deepEqual(lines[0], { date: "2026-11-06", narration: "CASH DEPOSIT", ref: "", amount: 200000, balance: 414000 });
  assert.equal(lines[2].amount, -23600);
  const bk = K.bookLines(adv, "SBI Current A/c", "2026-11-01", "2026-11-30");
  const m = K.matchBank(lines, bk, 4);
  assert.equal(m.paired.length, 3);
  assert.deepEqual(m.notInBooks.map((x) => x.narration), ["BANK CHARGES"]);
  assert.equal(m.twice.length, 1);
  assert.deepEqual(m.notInBank.map((x) => x.number), ["17"]);
  const r = K.brs(adv, "SBI Current A/c", lines, "2026-11-25", m);
  assert.equal(r.books, 373600);
  assert.equal(r.bank, 401610);
  assert.equal(r.difference, -23600, "the entry made twice is the difference");
  const f = K.bankFindings("SBI Current A/c", m, r, settings, "2027-01-15", new B.Tree(adv.masters));
  assert.ok(checks(f, "bank_not_in_books").length === 1);
  assert.ok(checks(f, "bank_twice").length === 1);
  assert.ok(checks(f, "brs_old").length === 1, "cheque of 20 Nov still open on 15 Jan");
  assert.ok(checks(f, "brs_difference").length === 1);

  const tr = K.suspense(adv, "2026-08-01", "2026-11-30", "2026-12-15");
  assert.equal(tr.length, 1);
  assert.deepEqual(tr[0].months.map((x) => x.closing), [-7000, -10000, -14000, -14000]);
  const sf = K.suspenseFindings(tr, settings);
  assert.equal(checks(sf, "suspense_old").length, 3);
});

test("TDS: 194C missed on transport, 194J deducted, unpaid month; RCM on the bill not in 2B", () => {
  const rows = T.tdsWorking(adv, settings, "2026-11-01", "2026-11-30");
  const ram = rows.find((r) => r.party === "Ram Transport");
  assert.equal(ram.section, "194C");
  assert.equal(ram.rate, 1, "PAN of an individual");
  assert.equal(ram.due, 400);
  assert.equal(ram.deducted, 0);
  const ca = rows.find((r) => r.party === "CA Sharma");
  assert.equal(ca.section, "194J");
  assert.equal(ca.due, 6000);
  assert.equal(ca.deducted, 6000);
  const quick = rows.find((r) => r.party === "Quick Transport");
  assert.equal(quick.due, 0, "12,000 is under the 30,000 limit");
  const months = T.tdsDeposits(adv, rows, "2027-01-15");
  assert.equal(months[0].deducted, 6000);
  assert.equal(months[0].paid, 0);
  const f = T.tdsFindings(rows, months, "2027-01-15");
  assert.equal(checks(f, "tds_short").length, 1);
  assert.equal(checks(f, "tds_unpaid").length, 1);
  // a declaration with PAN takes 194C off
  const decl = T.tdsWorking(adv, settings, "2026-11-01", "2026-11-30", new Set(["ram transport"]));
  assert.equal(decl.find((r) => r.party === "Ram Transport").due, 0);

  const docs = G.parse2b(F.B2B_JSON);
  const rcm = T.rcmWorking(adv, settings, "2026-11-01", "2026-11-30", docs);
  assert.deepEqual(rcm.map((r) => [r.party, r.in2b, r.rcm]), [["Ram Transport", false, 2000], ["Quick Transport", true, 0]]);
  assert.equal(checks(T.rcmFindings(adv, rcm), "rcm_short").length, 1);
});

test("ledgers: wrong group by name, changes since the last snapshot", () => {
  const f = LG.wrongGroupFindings(adv.masters, settings);
  const names = f.map((x) => x.party).sort();
  assert.deepEqual(names, ["Household Expenses", "Security Deposit - Landlord"]);
  const prev = LG.snapshot({ ...adv.masters, ledgers: adv.masters.ledgers.map((l) => (l.name === "Freight Inward" ? { ...l, parent: "Indirect Expenses" } : l)).concat([{ name: "Old Loan", parent: "Unsecured Loans", opening: -50000 }]) }, "2026-09-30");
  const now = LG.snapshot(adv.masters, "2026-11-30");
  const d = LG.diffSnapshots(prev, now, 100000);
  assert.deepEqual(d.moved.map((x) => x.name), ["Freight Inward"]);
  assert.deepEqual(d.removed.map((x) => x.name), ["Old Loan"]);
  const df = LG.diffFindings(d, prev.date);
  assert.equal(checks(df, "ledger_moved").length, 1);
  assert.equal(checks(df, "ledger_removed").length, 1);
});

test("GST: sheets read by header names; final vs Marg, HSN rate-wise, GSTR-1 B2B and B2C", () => {
  const marg = GR.readSales([
    ["Marg ERP 9+ Sales Book"],
    ["Bill No", "Date", "Party Name", "GSTIN", "Taxable", "CGST", "SGST", "IGST"],
    ["A1", "01-11-2026", "Alpha Traders", "23AAACA9999A1Z1", 10000, 900, 900, 0],
    ["A2", "02-11-2026", "Walk-in", "", 1000, 25, 25, 0],
    ["A3", "03-11-2026", "Walk-in", "", 2000, 180, 180, 0],
    ["Total", "", "", "", 13000],
  ]).docs;
  assert.equal(marg.length, 3);
  assert.deepEqual(marg.map((d) => d.rate), [18, 5, 18]);
  const fin = marg.map((d) => (d.no === "A3" ? { ...d, taxable: 2100, cgst: 189, sgst: 189 } : d));
  const f1 = GR.compareDocs(fin, marg, "Final sales", "Marg sales book", "gst", "final_marg");
  assert.equal(f1.length, 1);
  assert.match(f1[0].detail, /taxable/);
  assert.equal(GR.compareTotals(fin, marg, "Final sales", "Marg sales book", "2026-11", "x").length, 1);

  const hsn = [
    { hsn: "3004", rate: 18, taxable: 10000, tax: 1800, b2b: true },
    { hsn: "3004", rate: 18, taxable: 2000, tax: 360, b2b: false },
    { hsn: "3004", rate: 5, taxable: 900, tax: 45, b2b: false },
  ];
  const hf = GR.compareHsn(hsn, marg, "2026-11");
  assert.deepEqual(hf.map((x) => x.key), ["gst:hsn:2026-11:5:B2C"]);

  const gstr1 = GR.readSales([
    ["GSTIN", "Customer Name", "State Code", "State Name", "Invoice Details", "", "", "Total Tax%", "Taxable Value", "Central Tax", "State/UT Tax", "Integrated Tax"],
    ["", "", "", "", "Invoice Number", "Invoice date", "Invoice Value", "", "", "", "", ""],
    ["23AAACA9999A1Z1", "Alpha Traders", "23", "Madhya Pradesh", "A1", "01-11-2026", 11800, 18, 10000, 900, 900, 0],
    ["", "B2C", "23", "Madhya Pradesh", "", "", "", 5, 1000, 25, 25, 0],
    ["", "B2C", "23", "Madhya Pradesh", "", "", "", 18, 1500, 135, 135, 0],
  ]).docs;
  assert.equal(gstr1.length, 3);
  assert.equal(gstr1[0].no, "A1");
  const gf = GR.compareGstr1(gstr1, marg, "2026-11");
  assert.deepEqual(gf.map((x) => x.check), ["gstr1_b2c"], "B2C at 18% is 1,500 in the sheet, 2,000 in the books");
});

test("run: everything together, with the partner company", () => {
  const rudra = F.rudra();
  const rs = { ...S.defaultSettings("RUDRA", "Rudra Herbals Private Limited"), kind: "company", gstin: F.RUDRA_GSTIN, partner: "ADVANTAGE" };
  const { lines } = K.readStatement(F.STATEMENT_ROWS);
  const withRcm = { ...settings, rcmLedgers: [{ ledger: "Freight Inward", kind: "transport", rate: 5 }] };
  const out = RUN.runChecks({
    books: adv, settings: withRcm, from: "2026-11-01", to: "2026-11-30", today: "2027-01-15",
    b2b: G.parse2b(F.B2B_JSON), statements: { "SBI Current A/c": lines },
    partner: { books: rudra, settings: rs, isA: false },
  });
  const areas = new Set(out.findings.map((f) => f.area));
  for (const a of ["cash", "bank", "sales", "purchase", "rcm", "tds", "ledgers", "intercompany"]) assert.ok(areas.has(a), a);
  assert.equal(new Set(out.findings.map((f) => f.key)).size, out.findings.length, "keys are unique");
  const ic = out.findings.find((f) => f.check === "ic_balance");
  assert.ok(ic, "Advantage shows 10,500 due from Rudra; Rudra shows 5,500 due to Advantage");
  assert.equal(ic.amount, 5000);
  assert.ok(out.skipped.some((s) => s.area === "gst"));
  // the same input gives the same keys (issues are matched on them)
  const again = RUN.runChecks({ books: adv, settings: withRcm, from: "2026-11-01", to: "2026-11-30", today: "2027-01-15", b2b: G.parse2b(F.B2B_JSON), statements: { "SBI Current A/c": lines }, partner: { books: rudra, settings: rs, isA: false } });
  assert.deepEqual(again.findings.map((f) => f.key).sort(), out.findings.map((f) => f.key).sort());
});

// Seen on a real client's books: sales and purchase ledgers by rate ("5 GST ... SALE", "12 IGST ... PURCHASES"),
// bills with items at two rates, and receipt numbers that start again every day.
test("books by rate ledgers: tax per line's rate, purchase ledgers named IGST, numbering that repeats", () => {
  const masters = {
    company: { name: "X" },
    groups: F.GROUPS,
    ledgers: [
      F.L("5 GST MEDICINE SALE", "Sales Accounts"), F.L("12 GST MEDICINE SALE", "Sales Accounts"),
      F.L("12 IGST MEDICINE PURCHASES", "Purchase Accounts"), F.L("S CGST", "Duties & Taxes"), F.L("S SGST", "Duties & Taxes"),
      F.L("P IGST", "Duties & Taxes"), F.L("Round Off", "Indirect Expenses"),
      F.L("Medical Store", "Sundry Debtors", 0, { gstin: F.SUP_GSTIN }), F.L("Delhi Supplier", "Sundry Creditors", 0, { gstin: F.DELHI_GSTIN }),
      F.L("Cash", "Cash-in-Hand", 100000), F.L("Party A", "Sundry Debtors"), F.L("Party B", "Sundry Debtors"),
    ],
    at: "2026-12-01T00:00:00Z",
  };
  const books = {
    masters,
    vouchers: [
      // 21,648 x 5% + 1,729.78 x 12% = 1,082.40 + 207.57 = 1,289.97 (CGST + SGST 644.99 each): right
      F.V("2026-11-02", "Sales", "CR-6", [["Medical Store", 24668], ["5 GST MEDICINE SALE", -21648], ["12 GST MEDICINE SALE", -1729.78], ["S CGST", -644.99], ["S SGST", -644.99], ["Round Off", -0.24]]),
      // the same bill with 200 too little tax
      F.V("2026-11-02", "Sales", "CR-7", [["Medical Store", 24468], ["5 GST MEDICINE SALE", -21648], ["12 GST MEDICINE SALE", -1729.78], ["S CGST", -544.99], ["S SGST", -544.99], ["Round Off", -0.24]]),
      F.V("2026-11-03", "Purchase", "P-1", [["Delhi Supplier", -46305], ["12 IGST MEDICINE PURCHASES", 41344.03], ["P IGST", 4961.28], ["Round Off", -0.31]], { type: "H.O. PURCHASES" }),
      F.V("2026-11-04", "Receipt", "1", [["Cash", 3000], ["Party A", -3000]]),
      F.V("2026-11-05", "Receipt", "1", [["Cash", 3000], ["Party A", -3000]]),
      F.V("2026-11-05", "Receipt", "2", [["Cash", 500], ["Party A", -500]]),
      F.V("2026-11-05", "Receipt", "2", [["Cash", 700], ["Party B", -700]]),
    ],
  };
  const t = new B.Tree(masters);
  assert.equal(B.lineRate("5 GST MEDICINE SALE"), 5);
  assert.equal(B.lineRate("12 IGST MEDICINE PURCHASES"), 12);
  assert.equal(B.lineRate("Sales GST 18%"), 18);
  assert.equal(B.lineRate("Medicine Sale"), null);
  assert.equal(B.taxHead(t, "12 IGST MEDICINE PURCHASES"), null, "a purchase ledger, not tax");
  const f = R.registerFindings(R.registerBills(books, "2026-11-01", "2026-11-30", t), F.ADV_GSTIN);
  assert.deepEqual(f.filter((x) => x.check === "tax_wrong").map((x) => x.voucher), ["CR-7"]);
  assert.equal(f.filter((x) => ["rate_odd", "no_taxable"].includes(x.check)).length, 0);
  const s = { ...settings, kind: "other" };
  assert.equal(checks(C.cashFindings(books, s, "2026-11-01", "2026-11-30"), "cash_duplicate").length, 0, "the same number on another day, or for another party and amount, is not a duplicate");
  assert.equal(checks(LG.wrongGroupFindings(masters, s), "wrong_group").length, 0);
});
