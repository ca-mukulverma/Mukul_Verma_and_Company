import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The books bill by bill on the Books from Tally tab: sales and purchases
// apart, and the search. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const V = await jiti.import(path.join(root, "src/lib/gstr9-voucher-list.ts"));

const GSTIN = "23AAAAA0000A1Z5";
const file = {
  format: "mvc-tally-books", version: 1, company: "Test Co", readAt: "2026-05-01T00:00:00.000Z", from: "2025-04-01", to: "2026-03-31",
  groups: [], ledgers: [{ name: "Office", group: "Indirect Expenses" }], voucherTypes: ["Sales", "Purchase", "Credit Note", "Journal"].map((name) => ({ name, base: name })), stockItems: [],
  vouchers: [
    { id: "1", d: "2025-04-10", vt: "Sales", no: "S1", party: "Buyer", nar: "April sale", l: [["Buyer", -1230], ["Sales", 1000], ["Exempt", 50], ["CGST", 90], ["SGST", 90]], i: [["Widget", 1000, 4]] },
    { id: "2", d: "2025-05-11", vt: "Sales", no: "S2", party: "Buyer", l: [["Buyer", -2360], ["Sales", 2000], ["CGST", 180], ["SGST", 180]] },
    { id: "3", d: "2025-05-12", vt: "Credit Note", no: "C1", party: "Buyer", l: [["Buyer", 118], ["Sales", -100], ["CGST", -9], ["SGST", -9]] },
    { id: "4", d: "2025-04-11", vt: "Purchase", no: "P1", ref: "B77", party: "Supplier", l: [["Supplier", 1180], ["Purchases", -1000], ["Input CGST", -90], ["Input SGST", -90]] },
    { id: "5", d: "2025-05-31", vt: "Journal", no: "J1", l: [["Input CGST", 20], ["Input SGST", 20], ["Office", -40]] },
    { id: "6", d: "2025-05-20", vt: "Journal", no: "J2", l: [["CGST", -50], ["Input CGST", 50]] },
    { id: "7", d: "2025-04-15", vt: "Purchase", no: "P2", party: "Transporter", l: [["Freight", -10000], ["Input CGST", -250], ["Input SGST", -250], ["Transporter", 10000], ["RCM CGST", 250], ["RCM SGST", 250]] },
  ],
};
const role = (r, rate) => ({ role: r, ...(rate && { rate }) });
const mapping = { by: "t", at: "", source: "staff", ledgers: { Sales: role("sales"), Exempt: role("sales_exempt"), CGST: role("out_cgst"), SGST: role("out_sgst"), Purchases: role("purchase_goods"), Freight: role("purchase_services"), "Input CGST": role("in_cgst"), "Input SGST": role("in_sgst"), "RCM CGST": role("rcm_cgst", 5), "RCM SGST": role("rcm_sgst", 5), Office: role("ignore"), Buyer: role("ignore"), Supplier: role("ignore"), Transporter: role("ignore") } };
const result = B.workOutBooks([{ id: "f", file, mapping, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });

const on = (side) => result.vouchers.filter((v) => V.sidesOf(v).includes(side));
const nos = (list) => list.map((v) => v.no).sort();
const find = (q) => {
  const hit = V.voucherSearch(q);
  return nos(result.vouchers.filter((v) => hit(V.indexVoucher(v, file.vouchers[v.idx]))));
};

test("sales, notes and purchases are apart, and nothing is lost", () => {
  assert.deepEqual(nos(on("sales")), ["S1", "S2"]);
  assert.deepEqual(nos(on("notes")), ["C1"]);
  assert.deepEqual(nos(on("purchases")), ["J1", "P1", "P2"]);
  assert.deepEqual(nos(on("other")), ["J2"], "the set-off is in no figure");
});

test("a voucher with a sale and ITC is on both sides", () => {
  const h = { taxable: 0, igst: 0, cgst: 9, sgst: 9, cess: 0 };
  assert.deepEqual(V.sidesOf({ kind: "sales", rates: { 18: h }, itc: h }), ["sales", "purchases"]);
});

test("each side's totals are the period rows' figures", () => {
  const sum = (line) => Object.values(result.months).reduce((n, m) => n + (line === "exempt" ? (m.exempt ?? 0) : (m[line]?.cgst ?? 0)), 0);
  const totals = [...V.lineTotals(on("sales"), "sales"), ...V.lineTotals(on("notes"), "notes"), ...V.lineTotals(on("purchases"), "purchases")];
  assert.deepEqual(totals.map((t) => t.line), ["sales", "exempt", "notes", "itc", "rcmOut", "rcmIn"]);
  for (const t of totals) assert.equal(t.line === "exempt" ? t.h.taxable : t.h.cgst, sum(t.line), t.line);
});

test("search: number, bill number, party, date, narration, ledger, item, amount", () => {
  assert.deepEqual(find("s2"), ["S2"]);
  assert.deepEqual(find("b77"), ["P1"]);
  assert.deepEqual(find("transp"), ["P2"]);
  assert.deepEqual(find("12-05-2025"), ["C1"]);
  assert.deepEqual(find("12/05/2025"), ["C1"]);
  assert.deepEqual(find("april widget"), ["S1"], "every word must match");
  assert.deepEqual(find("freight"), ["P2"]);
  assert.deepEqual(find("2,360"), ["S2"], "the bill's total, typed with a comma");
  assert.deepEqual(find("₹10,000.00"), ["P2"]);
  assert.deepEqual(find("buyer 2000"), ["S2"]);
  assert.deepEqual(find("236"), [], "part of an amount is not the amount");
  assert.deepEqual(find("nobody"), []);
  assert.equal(find("  ").length, result.vouchers.length);
});
