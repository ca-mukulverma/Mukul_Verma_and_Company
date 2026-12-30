import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Table 14 of GSTR-9C from the books (src/lib/gstr9c-expenses.ts)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const [B, E] = await Promise.all(["gstr9-books.ts", "gstr9c-expenses.ts"].map((f) => jiti.import(path.join(root, "src/lib", f))));

const L = {
  "Purchase of Diesel 18%": ["purchase_goods", "Local Purchase"],
  "Freight Inward": ["purchase_services", "Direct Expenses"],
  "Office Rent": ["purchase_services", "Indirect Expenses"],
  "Audit Fees": ["purchase_services", "Indirect Expenses"],
  Computer: ["capital_goods", "Fixed Assets"],
  "Club Fees": ["blocked", "Indirect Expenses"],
  "Input CGST": ["in_cgst", "Duties & Taxes"],
  "Input SGST": ["in_sgst", "Duties & Taxes"],
  "RCM CGST": ["rcm_cgst", "Duties & Taxes"],
  "RCM SGST": ["rcm_sgst", "Duties & Taxes"],
  Supplier: ["ignore", "Sundry Creditors"],
};
const file = (list) => ({
  format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "", stockItems: [],
  groups: [{ name: "Local Purchase", parent: "Purchase Accounts" }],
  ledgers: Object.entries(L).map(([name, [, group]]) => ({ name, group })),
  voucherTypes: ["Purchase", "Journal", "Debit Note"].map((x) => ({ name: x, base: x })),
  vouchers: list.map(([vt, l], i) => ({ id: `${i}`, d: "2025-05-31", vt, no: `${i}`, party: "Supplier", l })),
});
const mapping = { by: "t", at: "", source: "staff", ledgers: Object.fromEntries(Object.entries(L).map(([k, [role]]) => [k, { role }])) };
const bill = (lines, gst, vt = "Purchase") => [vt, [...lines.map(([n, a]) => [n, -a]), ["Input CGST", -gst / 2], ["Input SGST", -gst / 2], ["Supplier", lines.reduce((s, [, a]) => s + a, gst)]]];
const run = (list, more = 0) => {
  const src = [{ id: "f", file: file(list), mapping, filter: { kind: "all" } }];
  const res = B.workOutBooks(src, { gstin: "23AAFFC2640H1ZX", fy: 2025 }, {});
  const tax = (h) => (h ? h.igst + h.cgst + h.sgst + h.cess : 0);
  const total = Object.values(res.months).reduce((s, m) => s + tax(m.itc) + tax(m.rcmIn), 0) + more;
  const x = E.expenses14Tally(src, res, total);
  assert.equal(Math.round(Object.values(x.rows).reduce((s, r) => s + r.itc, 0) * 100), Math.round(total * 100), "total ITC is the books'");
  return x;
};

test("purchases in A, all else in P as Others; one bill of two expenses split by value", () => {
  const { rows, labels } = run([bill([["Purchase of Diesel 18%", 1000], ["Freight Inward", 500]], 270), bill([["Office Rent", 100]], 18), bill([["Audit Fees", 200]], 36), bill([["Computer", 1000]], 180)]);
  assert.deepEqual(rows["14A"], { value: 1000, itc: 180, eligible: 180 });
  assert.deepEqual(rows["14P"], { value: 1800, itc: 324, eligible: 324 });
  assert.deepEqual(Object.keys(rows).sort(), ["14A", "14P"]);
  assert.deepEqual(labels, { "14P": "Others" });
});

test("a return comes off value and ITC, blocked ITC is not eligible", () => {
  const { rows, blocked } = run([bill([["Purchase of Diesel 18%", 1000]], 180), bill([["Purchase of Diesel 18%", -100]], -18, "Debit Note"), bill([["Club Fees", 100]], 18)]);
  assert.deepEqual(rows["14A"], { value: 900, itc: 162, eligible: 162 });
  assert.deepEqual(rows["14P"], { value: 100, itc: 18, eligible: 0 });
  assert.equal(blocked, 18);
});

test("ITC reversed by journal lessens the ITC, not the value", () => {
  const { rows, reversed } = run([bill([["Office Rent", 100]], 18), ["Journal", [["Office Rent", -4], ["Input CGST", 2], ["Input SGST", 2]]]]);
  assert.deepEqual(rows["14P"], { value: 100, itc: 14, eligible: 14 });
  assert.equal(reversed, 4);
});

test("reverse charge ITC and ITC not in Tally add up in P", () => {
  const rcm = ["Journal", [["Freight Inward", -1000], ["Supplier", 1000], ["RCM CGST", 25], ["RCM SGST", 25], ["Input CGST", -25], ["Input SGST", -25]]];
  const { rows, labels } = run([rcm], 300);
  assert.deepEqual(rows, { "14P": { value: 1000, itc: 350, eligible: 350 } });
  assert.deepEqual(labels, { "14P": "Others" });
});

test("books without ledgers: GSTR-9's capital goods and services in P, the rest purchases", () => {
  const input = { values: new Map([["6B-CG", { value: { central: 50, state: 50 } }], ["6B-IS", { value: { integrated: 20 } }]]) };
  assert.deepEqual(E.expenses14Types(input, 1000).rows, { "14A": { itc: 880, eligible: 880 }, "14P": { itc: 120, eligible: 120 } });
  assert.deepEqual(E.expenses14Types(input, 60).rows, { "14A": { itc: 60, eligible: 60 } });
});

test("filling again replaces table 14 only", () => {
  const r = E.fill14({ rows: { "14C": { itc: 1 }, "5B": { amount: 2 } }, labels: { "14Q": "x", "9O": "y" } }, { rows: { "14A": { itc: 5 } }, labels: {} });
  assert.deepEqual(r, { use14: true, rows: { "5B": { amount: 2 }, "14A": { itc: 5 } }, labels: { "9O": "y" } });
});

test("imports are purchases; freight and expenses mapped as goods are not", () => {
  Object.assign(L, { "Import of Goods": ["purchase_goods", "Local Purchase"], "Freight on Purchase": ["purchase_goods", "Local Purchase"], "Diesel": ["purchase_goods", "Direct Expenses"], "Packing Material": ["purchase_goods", "Direct Expenses"] });
  mapping.ledgers = Object.fromEntries(Object.entries(L).map(([k, [role]]) => [k, { role }]));
  const { ledgers } = run([bill([["Import of Goods", 100]], 18), bill([["Freight on Purchase", 100]], 18), bill([["Diesel", 100]], 18), bill([["Packing Material", 100]], 18)]);
  assert.deepEqual(Object.fromEntries(ledgers.map((x) => [x.ledger, x.code])), { "Import of Goods": "14A", "Freight on Purchase": "14P", Diesel: "14P", "Packing Material": "14A" });
});
