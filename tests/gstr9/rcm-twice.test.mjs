import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// RCM booked through "GST Payable on RCM" and the ordinary output and input
// tax ledgers: counted once, and never as tax on sales or ITC on purchases

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const roles = { Income: "sales", "Output CGST": "out_cgst", "Output SGST": "out_sgst", "Input CGST": "in_cgst", "Input SGST": "in_sgst", "GST Payable on RCM": "ignore", "RCM CGST INPUT TAX": "in_cgst", "RCM SGST INPUT TAX": "in_sgst", "RCM CGST OUTPUT TAX LIAB": "rcm_cgst", "RCM SGST OUTPUT TAX LIAB": "rcm_sgst", Debtor: "ignore", Bank: "ignore", "RCM Receivable": "ignore" };
const mapping = { by: "t", at: "", source: "staff", ledgers: Object.fromEntries(Object.entries(roles).map(([k, role]) => [k, { role }])) };
const sale = ["S", [["Debtor", -1180], ["Income", 1000], ["Output CGST", 90], ["Output SGST", 90]]];
const a1 = ["A1", [["GST Payable on RCM", -60], ["Output CGST", 30], ["Output SGST", 30]]];
const a2 = ["A2", [["Input CGST", -30], ["Input SGST", -30], ["GST Payable on RCM", 60]]];
const b = ["B", [["RCM CGST INPUT TAX", -30], ["RCM SGST INPUT TAX", -30], ["RCM CGST OUTPUT TAX LIAB", 30], ["RCM SGST OUTPUT TAX LIAB", 30]]];
const work = (list, review = {}) => {
  const file = {
    format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "", groups: [], ledgers: [], stockItems: [],
    voucherTypes: [{ name: "Journal", base: "Journal" }],
    vouchers: list.map(([no, l]) => ({ id: no, d: "2025-05-31", vt: "Journal", no, l })),
  };
  const res = B.workOutBooks([{ id: "f", file, mapping, filter: { kind: "all" } }], { gstin: "23AAFFC2640H1ZX", fy: 2025 }, Object.fromEntries(Object.entries(review).map(([k, d]) => [`f|${k}`, { by: "s", at: "", ...d }])));
  return { res, m: res.months["2025-05"], v: (no) => res.vouchers.find((x) => x.no === no) };
};

test("in both sets of ledgers: counted once, as RCM", () => {
  const { res, m, v } = work([sale, a1, a2, b]);
  assert.equal(m.sales.cgst, 90, "output tax is that of the sale only");
  assert.equal(m.itc, undefined);
  assert.equal(m.rcmOut.cgst, 30);
  assert.equal(m.rcmIn.sgst, 30);
  assert.equal(res.leftOut.rcmTwice, 2);
  assert.equal(v("A1").kind, "rcmtwice");
  assert.equal(v("A2").twice.cgst, 30);
  assert.equal(res.rates["2025-05"].odd, undefined);
});

test("only through the clearing ledger: it is the RCM", () => {
  const { res, m } = work([sale, a1, a2]);
  assert.equal(m.sales.cgst, 90);
  assert.equal(m.itc, undefined);
  assert.equal(m.rcmOut.cgst, 30);
  assert.equal(m.rcmIn.cgst, 30);
  assert.equal(res.leftOut.rcmTwice, 0);
});

test("liability in the RCM ledgers, ITC only through the clearing ledger: the ITC is kept", () => {
  const { m } = work([["L", [["RCM Receivable", -60], ["RCM CGST OUTPUT TAX LIAB", 30], ["RCM SGST OUTPUT TAX LIAB", 30]]], ["I", [["Input CGST", -30], ["Input SGST", -30], ["RCM Receivable", 60]]]]);
  assert.equal(m.rcmOut.cgst, 30);
  assert.equal(m.rcmIn.cgst, 30);
  assert.equal(m.itc, undefined);
});

test("staff decide: as RCM, as the ledgers say; a set left out by hand is no longer the first booking", () => {
  assert.equal(work([a1, b], { A1: { treat: "rcm" } }).m.rcmOut.cgst, 60);
  assert.equal(work([a1, b], { A1: { treat: "include" } }).m.sales.cgst, 30);
  assert.equal(work([a1, b], { B: { treat: "leave" } }).m.rcmOut.cgst, 30);
  // A CGST / SGST correction accepted earlier doesn't bring it back
  assert.equal(work([a1, b], { A1: { fix: { igst: 0, cgst: 30, sgst: 30 } } }).m.sales, undefined);
});

test("a payment of the RCM from the bank stays out", () => {
  const { v, m } = work([b, ["P", [["RCM CGST OUTPUT TAX LIAB", -30], ["RCM SGST OUTPUT TAX LIAB", -30], ["Bank", 60]]]]);
  assert.equal(v("P").kind, "setoff");
  assert.equal(m.rcmOut.cgst, 30);
});
