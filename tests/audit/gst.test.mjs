import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import * as F from "./fixtures.mjs";

// GST working, parties, materiality and the checks added after the first real books (made-up data only).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/audit/books.ts"));
const R = await jiti.import(path.join(root, "src/lib/audit/registers.ts"));
const GST = await jiti.import(path.join(root, "src/lib/audit/gst.ts"));
const P = await jiti.import(path.join(root, "src/lib/audit/parties.ts"));
const M = await jiti.import(path.join(root, "src/lib/audit/more.ts"));
const MAT = await jiti.import(path.join(root, "src/lib/audit/materiality.ts"));
const S = await jiti.import(path.join(root, "src/lib/audit/settings.ts"));

const masters = (ledgers, at = "2026-12-01T00:00:00Z") => ({ company: { name: "X" }, groups: [...F.GROUPS.map((g) => ({ ...g, parent: g.parent || "Primary" }))], ledgers, at });
const doc = (gstin, invNo, date, taxable, period) => ({ gstin, supplier: "S", invNo, date, taxable, igst: 0, cgst: taxable * 0.09, sgst: taxable * 0.09, cess: 0, itcAvailable: true, rcm: false, kind: "B2B", period });

test("balances: Tally's opening is at this year's start; earlier years run backwards; 'Primary' is not a group", () => {
  const m = masters([F.L("Cash", "Cash-in-Hand", 1000), F.L("Rent", "Indirect Expenses")]);
  const b = { masters: m, vouchers: [F.V("2026-03-20", "Payment", 1, [["Rent", 300], ["Cash", -300]]), F.V("2026-05-10", "Payment", 2, [["Rent", 200], ["Cash", -200]])] };
  const t = new B.Tree(m);
  assert.equal(B.balanceOn(b, "Cash", "2026-06-30", t), 800, "1,000 on 1-Apr-2026 less 200");
  assert.equal(B.balanceOn(b, "Cash", "2026-03-19", t), 1300, "before the March payment: 1,000 + 300");
  assert.equal(t.nature("Rent"), "expense", "found through Indirect Expenses, though its parent says Primary");
});

test("2B lists: a bill entered later clears by itself with how; cleared ones stay 2 months", () => {
  const m = masters([F.L("Supplier", "Sundry Creditors", 0, { gstin: F.SUP_GSTIN }), F.L("Purchase 18%", "Purchase Accounts"), F.L("Input CGST 9%", "Duties & Taxes"), F.L("Input SGST 9%", "Duties & Taxes")]);
  const bill = (no, date, amt) => F.V(date, "Purchase", no, [["Purchase 18%", amt], ["Input CGST 9%", amt * 0.09], ["Input SGST 9%", amt * 0.09], ["Supplier", -amt * 1.18]], { ref: no });
  const docs = [doc(F.SUP_GSTIN, "A-1", "2026-11-03", 1000, "2026-11"), doc(F.SUP_GSTIN, "A-2", "2026-11-05", 2000, "2026-11")];
  // day 1: A-1 in books; A-2 not; B-9 in books but not in 2B
  let books = { masters: m, vouchers: [bill("A-1", "2026-11-03", 1000), bill("B-9", "2026-11-20", 500)] };
  let items = GST.track2b([], R.registerBills(books, "2026-04-01", "2026-12-14"), docs, "2026-12-14");
  assert.deepEqual(items.filter((i) => i.status === "open").map((i) => `${i.side}:${i.invNo}`).sort(), ["not_in_2b:B-9", "not_in_books:A-2"]);
  // 15th: A-2 entered in Tally
  books = { masters: m, vouchers: [...books.vouchers, bill("A-2", "2026-11-05", 2000)] };
  items = GST.track2b(items, R.registerBills(books, "2026-04-01", "2026-12-15"), docs, "2026-12-15");
  const a2 = items.find((i) => i.invNo === "A-2");
  assert.equal(a2.status, "cleared");
  assert.equal(a2.clearedOn, "2026-12-15");
  assert.match(a2.how, /entered in Tally/);
  assert.equal(items.find((i) => i.invNo === "B-9").status, "open");
  // two months later it drops off
  items = GST.track2b(items, R.registerBills(books, "2026-04-01", "2027-02-20"), docs, "2027-02-20");
  assert.ok(!items.some((i) => i.invNo === "A-2"));
  assert.equal(GST.trackFindings(items, "2027-02-20").length, 1);
});

test("3B set-off order; RCM: late entries come into the next open month", () => {
  const so = GST.setOff({ igst: 100, cgst: 50, sgst: 50 }, { igst: 120, cgst: 10, sgst: 60 });
  assert.deepEqual(so.payable, { igst: 0, cgst: 20, sgst: 0 }, "IGST credit: IGST 100, then CGST 20; CGST 10; SGST 50; SGST left 10 can't go to CGST");
  assert.deepEqual(so.left, { igst: 0, cgst: 0, sgst: 10 });
  const m = masters([F.L("Freight", "Direct Expenses"), F.L("Rent", "Indirect Expenses"), F.L("Landlord", "Sundry Creditors"), F.L("Ram Transport", "Sundry Creditors"), F.L("Cash", "Cash-in-Hand")]);
  const b = { masters: m, vouchers: [
    F.V("2026-10-05", "Purchase", 1, [["Freight", 1000], ["Ram Transport", -1000]]),
    F.V("2026-11-02", "Purchase", 2, [["Rent", 10000], ["Landlord", -10000]]),
    F.V("2026-10-28", "Purchase", 3, [["Freight", 400], ["Ram Transport", -400]]), // entered after October was closed
  ] };
  const rules = [{ ledger: "Freight", kind: "transport", rate: 5 }, { ledger: "Rent", kind: "rent", rate: 18 }];
  const lines = GST.rcmLines(b, rules, "2026-04-01", "2026-11-30", []);
  const oct = lines.filter((l) => l.month === "2026-10" && l.voucher === "1").map((l) => l.guid);
  const nov = GST.rcmMonth(lines, "2026-11", new Set(oct));
  assert.deepEqual(nov.map((l) => `${l.voucher}:${l.rcm}:${!!l.late}`).sort(), ["2:1800:false", "3:20:true"]);
});

test("GSTR-1 working and the filed JSON against Marg; Marg back-dated changes", () => {
  const marg = [
    { no: "S-1", date: "2026-11-02", party: "A", gstin: "23AAACA1111A1Z1", rate: 5, taxable: 1000, cgst: 25, sgst: 25, igst: 0, kind: "INV" },
    { no: "S-2", date: "2026-11-03", party: "Walk-in", gstin: "", rate: 12, taxable: 500, cgst: 30, sgst: 30, igst: 0, kind: "INV" },
    { no: "S-3", date: "2026-11-04", party: "B", gstin: "23AAACB2222B1Z2", rate: 5, taxable: 2000, cgst: 50, sgst: 50, igst: 0, kind: "INV" },
  ];
  const w = GST.gstr1Working("2026-11", "23", marg, []);
  assert.equal(w.source, "marg");
  assert.equal(w.b2b.length, 2);
  assert.equal(w.b2cs[0].taxable, 500);
  const filedJson = { fp: "112026", b2b: [{ ctin: "23AAACA1111A1Z1", inv: [{ inum: "S-1", idt: "02-11-2026", itms: [{ itm_det: { rt: 5, txval: 1000, camt: 25, samt: 25 } }] }] }], b2cs: [{ rt: 12, txval: 500, camt: 30, samt: 30 }] };
  const p = GST.parseGstr1(filedJson);
  assert.equal(p.period, "2026-11");
  const f = GST.compareFiled(p.docs, marg, "2026-11");
  assert.deepEqual(f.map((x) => x.check), ["gstr1_missing"], "S-3 not filed");
  const later = [{ ...marg[0], taxable: 1200, cgst: 30, sgst: 30 }, marg[1], marg[2], { ...marg[2], no: "S-9", date: "2026-11-01" }];
  const ch = GST.margChanges(marg, later, "2026-11-05");
  assert.deepEqual(ch.map((c) => `${c.what}:${c.no}`).sort(), ["added:S-9", "changed:S-1"]);
  assert.ok(GST.margFresh(new Date().toISOString(), new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)));
});

test("parties: only opening, no billing, not paid, wrong side, same party twice; materiality from turnover", () => {
  const m = masters([
    F.L("Old Debtor", "Sundry Debtors", 5000), F.L("Money Only", "Sundry Debtors", 8000), F.L("Slow Payer", "Sundry Debtors"), F.L("Advance Party", "Sundry Debtors"),
    F.L("Alpha Traders HO", "Sundry Debtors"), F.L("ALPHA TRADERS_BR", "Sundry Debtors"), F.L("Sales", "Sales Accounts"), F.L("Bank", "Bank Accounts"), F.L("Pawan Loan A/c", "Sundry Debtors", -50000),
  ]);
  const b = { masters: m, vouchers: [
    F.V("2026-06-10", "Receipt", 1, [["Bank", 3000], ["Money Only", -3000]]),
    F.V("2026-05-01", "Sales", 2, [["Slow Payer", 40000], ["Sales", -40000]]),
    F.V("2026-07-01", "Receipt", 3, [["Bank", 20000], ["Advance Party", -20000]]),
    F.V("2026-08-01", "Sales", 4, [["Alpha Traders HO", 1000], ["Sales", -1000]]),
    F.V("2026-08-02", "Sales", 5, [["ALPHA TRADERS_BR", 1000], ["Sales", -1000]]),
  ] };
  const rows = P.partyReview(b, "2026-04-01", "2026-12-15", { debtors: 1000, creditors: 1000, overall: 30000 });
  const flags = (n) => rows.find((r) => r.ledger === n).flags;
  assert.ok(flags("Old Debtor").includes("opening_only"));
  assert.ok(flags("Money Only").includes("no_billing"));
  assert.ok(flags("Slow Payer").includes("no_receipt") && flags("Slow Payer").includes("old_dues") && flags("Slow Payer").includes("big"));
  assert.ok(flags("Advance Party").includes("wrong_side"));
  assert.ok(flags("Alpha Traders HO").includes("duplicate"));
  assert.ok(flags("Pawan Loan A/c").includes("loan"));
  const s = S.defaultSettings("X", "X");
  const mat = MAT.materiality(b, s, "2026-12-15");
  assert.ok(mat.overall >= 1000 && mat.trivial <= mat.performance && mat.performance <= mat.overall);
  assert.equal(MAT.materiality(b, { ...s, materiality: { debtors: 777 } }, "2026-12-15").areas.find((a) => a.id === "debtors").used, 777);
});

test("cash loans (269SS / 269T), 40A(3) per payee per day, the two companies' ledgers paired", () => {
  const m = masters([F.L("Cash", "Cash-in-Hand", 100000), F.L("Rudra Cash Loan", "Unsecured Loans"), F.L("Supplier", "Sundry Creditors")]);
  const b = { masters: m, vouchers: [
    F.V("2026-11-02", "Receipt", 1, [["Cash", 50000], ["Rudra Cash Loan", -50000]]),
    F.V("2026-11-05", "Payment", 2, [["Rudra Cash Loan", 30000], ["Cash", -30000]]),
    F.V("2026-11-06", "Payment", 3, [["Supplier", 8000], ["Cash", -8000]]),
    F.V("2026-11-06", "Payment", 4, [["Supplier", 7000], ["Cash", -7000]]),
  ] };
  assert.deepEqual(M.cashLoanFindings(b, "2026-11-01", "2026-11-30").map((f) => f.check).sort(), ["cash_loan_269SS", "cash_loan_269T"]);
  const s = S.defaultSettings("X", "X");
  assert.equal(M.cashSplitFindings(b, s, "2026-11-01", "2026-11-30").length, 1, "8,000 + 7,000 to one supplier on one day");
  const a = { masters: masters([F.L("RUDRA HERBALS (KERLA)", "Sundry Creditors", -8100)]), vouchers: [] };
  const r = { masters: masters([F.L("KAL_ADVANTAGE MARKETING", "Sundry Debtors", 8100), F.L("Bank", "Bank Accounts")]), vouchers: [F.V("2026-11-10", "Sales", "R-1", [["KAL_ADVANTAGE MARKETING", 2100], ["Bank", -2100]])] };
  const pairs = M.suggestPairs(a, { ...s, name: "Advantage Marketing" }, r, { ...s, name: "Rudra Herbals Private Limited" });
  assert.deepEqual(pairs, [{ mine: "RUDRA HERBALS (KERLA)", theirs: "KAL_ADVANTAGE MARKETING" }], "equal and opposite openings");
  const rows = M.pairReview(a, r, pairs, "2026-04-01", "2026-12-15");
  assert.equal(rows[0].difference, 2100);
  assert.equal(rows[0].missing.filter((x) => x.side === "mine").length, 1, "Rudra's bill R-1 not in Advantage");
});
