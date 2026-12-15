import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import * as F from "./fixtures.mjs";

// Opening check: last year's finalised books against the client's Tally (made-up data only).
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const O = await jiti.import(path.join(root, "src/lib/audit/opening.ts"));

const ledgers = [F.L("Cash", "Cash-in-Hand"), F.L("Rent", "Indirect Expenses"), F.L("Sales", "Sales Accounts"), F.L("Alpha", "Sundry Debtors"), F.L("Depreciation", "Indirect Expenses")];
const masters = (at, ls = ledgers) => ({ company: { name: "X" }, groups: F.GROUPS.map((g) => ({ ...g, parent: g.parent || "Primary" })), ledgers: ls, at });
const v = (guid, date, number, lines, extra = {}) => ({ ...F.V(date, extra.base ?? "Journal", number, lines, extra), guid });

test("entries: matched by GUID, re-made under another GUID, changed, to add, to delete", () => {
  const live = { masters: masters("2026-12-10T00:00:00Z"), vouchers: [
    v("g1", "2025-05-01", 1, [["Rent", 1000], ["Cash", -1000]]),
    v("g2", "2025-06-01", 2, [["Alpha", 5000], ["Sales", -5000]], { base: "Sales" }),
    v("g3", "2025-07-01", 3, [["Rent", 700], ["Cash", -700]]), // deleted by the audit
    v("g4", "2025-08-01", 4, [["Alpha", 300], ["Sales", -300]], { base: "Sales" }),
    v("g9", "2026-05-01", 9, [["Rent", 50], ["Cash", -50]]), // this year: not compared
  ] };
  const audited = { masters: masters("2026-04-01T00:00:00Z"), vouchers: [
    v("g1", "2025-05-01", 1, [["Rent", 1000], ["Cash", -1000]]),
    v("g2", "2025-06-01", 2, [["Alpha", 5900], ["Sales", -5900]], { base: "Sales" }), // amount changed in the audit
    v("x4", "2025-08-01", 4, [["Alpha", 300], ["Sales", -300]], { base: "Sales" }), // same entry, new GUID
    v("a1", "2026-03-31", "A1", [["Depreciation", 2500], ["Cash", -2500]]), // the audit's own entry
  ] };
  const d = O.compareVouchers(audited, live, "2025-04-01", "2026-03-31");
  assert.equal(d.same, 2);
  assert.deepEqual(d.add.map((e) => e.guid), ["a1"]);
  assert.deepEqual(d.remove.map((e) => e.guid), ["g3"]);
  assert.equal(d.change.length, 1);
  assert.deepEqual(d.change[0].what, ["Alpha 5000 → 5900", "Sales -5000 → -5900"]);
});

test("closings: balance-sheet ledgers by closing, income / expense by the year's total; audited closing from Tally's own", () => {
  // the client's Tally: opening of 2026-27 (= closing of 2025-26) as Tally gives it; vouchers of both years
  const live = { masters: masters("2026-12-10T00:00:00Z", [F.L("Cash", "Cash-in-Hand", 8300), F.L("Rent", "Indirect Expenses"), F.L("Sales", "Sales Accounts"), F.L("Alpha", "Sundry Debtors", 5000)]), vouchers: [
    v("g1", "2025-05-01", 1, [["Rent", 1700], ["Cash", -1700]]),
    v("g2", "2025-06-01", 2, [["Alpha", 5000], ["Sales", -5000]]),
  ] };
  // the finalised copy: Tally's closing on 31-Mar-2026 in the export (rent 1,000 not 1,700; depreciation added)
  const aud = { masters: masters("2026-04-01T00:00:00Z", [F.L("Cash", "Cash-in-Hand", 10000, { closing: 6500 }), F.L("Rent", "Indirect Expenses", 0, { closing: 1000 }), F.L("Sales", "Sales Accounts", 0, { closing: -5000 }), F.L("Alpha", "Sundry Debtors", 0, { closing: 5000 }), F.L("Depreciation", "Indirect Expenses", 0, { closing: 2500 })]), vouchers: [
    v("g1", "2025-05-01", 1, [["Rent", 1000], ["Cash", -1000]]),
    v("g2", "2025-06-01", 2, [["Alpha", 5000], ["Sales", -5000]]),
    v("a1", "2026-03-31", "A1", [["Depreciation", 2500], ["Cash", -2500]]),
  ] };
  const A = O.auditedAt(aud, "2026-03-31");
  const rows = O.compareClosings(A, live, "2025-04-01", "2026-03-31");
  const by = Object.fromEntries(rows.map((r) => [r.ledger, r]));
  assert.equal(by.Cash.audited, 6500);
  assert.equal(by.Cash.live, 8300);
  assert.equal(by.Rent.yearTotal, true);
  assert.equal(by.Rent.difference, 700);
  assert.equal(by.Depreciation.only, "audited");
  assert.ok(!by.Alpha && !by.Sales, "these agree");
  assert.deepEqual(O.compareMasters(aud.masters, live.masters).create, [{ ledger: "Depreciation", group: "Indirect Expenses" }]);
});

test("finalised trial balance (Excel rows): Debit / Credit or Dr / Cr balances, ledgers and groups", () => {
  const live = { masters: masters("2026-12-10T00:00:00Z", [F.L("Cash", "Cash-in-Hand", 6500), F.L("Alpha", "Sundry Debtors", 5000), F.L("Beta", "Sundry Debtors", 200)]), vouchers: [] };
  const tb = O.readTb([["Trial Balance as on 31-Mar-2026"], ["Particulars", "Debit", "Credit"], ["Cash", "6,500.00", ""], ["Alpha", "5,100.00", ""], ["Sundry Debtors", "5,200", ""], ["Grand Total", "", ""]]);
  assert.equal(tb.rows.length, 3);
  const c = O.compareTb(tb.rows, live, "2026-03-31");
  assert.equal(c.matched, 2, "Cash and the Sundry Debtors group (5,000 + 200)");
  assert.deepEqual(c.diffs.map((d) => [d.name, d.difference]), [["Beta", 200], ["Alpha", -100]].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])));
  const bal = O.readTb([["Ledger", "Closing Balance"], ["Cash", "6,500.00 Dr"], ["Capital", "10,000 Cr"]]);
  assert.deepEqual(bal.rows.map((r) => r.amount), [6500, -10000]);
  assert.ok(O.readTb([["nothing here"]]).problem);
});
