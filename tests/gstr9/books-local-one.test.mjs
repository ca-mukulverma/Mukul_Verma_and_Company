import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// CGST and SGST kept in one ledger ("GST 12% OUTPUT", "GST 12% INPUT").
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const wrong = {
  "SALES 12%": { role: "sales", rate: 12 },
  "PURCHASE 12%": { role: "purchase_goods" },
  Rent: { role: "purchase_services" },
  "GST 12 % OUTPUT": { role: "out_cgst", rate: 12 },
  "GST 12%  INPUT": { role: "in_cgst" },
  "GST RCM PAYABLE A/C": { role: "rcm_cgst", rate: 18 },
  "IGST 12% OUTPUT": { role: "out_igst", rate: 12 },
  Cust: { role: "ignore" },
  Supp: { role: "ignore" },
};
const right = { ...wrong, "GST 12 % OUTPUT": { role: "out_local", rate: 12 }, "GST 12%  INPUT": { role: "in_local" }, "GST RCM PAYABLE A/C": { role: "rcm_local", rate: 18 } };
const vouchers = [
  { vt: "Sales", party: "Cust", pg: "23AAAAA0000A1Z5", l: [["Cust", -1120], ["SALES 12%", 1000], ["GST 12 % OUTPUT", 120]] },
  { vt: "Credit Note", party: "Cust", pg: "23AAAAA0000A1Z5", l: [["Cust", 112], ["SALES 12%", -100], ["GST 12 % OUTPUT", -12]] },
  { vt: "Purchase", party: "Supp", pg: "23BBBBB0000B1Z5", l: [["Supp", 1008], ["PURCHASE 12%", -900], ["GST 12%  INPUT", -108]] },
  { vt: "Journal", l: [["Rent", -1000], ["Supp", 1000], ["GST 12%  INPUT", -180], ["GST RCM PAYABLE A/C", 180]] },
  // Local tax charged to a party of another state
  { vt: "Sales", party: "Cust", pg: "27AAAAA0000A1Z5", l: [["Cust", -1120], ["SALES 12%", 1000], ["GST 12 % OUTPUT", 120]] },
].map((v, i) => ({ id: String(i), d: "2025-10-15", no: `V${i}`, ...v }));
const make = (vs) => ({
  format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
  groups: [], ledgers: [{ name: "Cust", group: "Sundry Debtors" }, { name: "Supp", group: "Sundry Creditors" }],
  voucherTypes: ["Sales", "Purchase", "Journal", "Credit Note"].map((n) => ({ name: n, base: n })), stockItems: [], vouchers: vs,
});
const run = (ledgers, vs = vouchers) => B.workOutBooks([{ id: "s", file: make(vs), mapping: { ledgers }, filter: { kind: "all" } }], { gstin: "23AABFR0762K1ZC", fy: 2025 });

test("each entry is halved between CGST and SGST: output, notes, ITC and RCM", () => {
  const r = run(right);
  const m = r.months["2025-10"];
  assert.deepEqual([m.sales.taxable, m.sales.cgst, m.sales.sgst], [2000, 120, 120]);
  assert.deepEqual([m.notes.taxable, m.notes.cgst, m.notes.sgst], [100, 6, 6]);
  assert.deepEqual([m.itc.cgst, m.itc.sgst], [54, 54]);
  assert.deepEqual([m.rcmOut.taxable, m.rcmOut.cgst, m.rcmOut.sgst], [1000, 90, 90]);
  assert.deepEqual([m.rcmIn.cgst, m.rcmIn.sgst], [90, 90]);
  assert.deepEqual(Object.keys(r.rates["2025-10"]), ["12"]);
  assert.equal(r.localInOne.length, 0);
  // Only the inter-state sale is asked about: IGST
  assert.equal(r.suggestions.length, 1);
  assert.deepEqual(r.suggestions[0].proposed, { igst: 120, cgst: 0, sgst: 0 });
});

test("an odd paisa is neither lost nor piled on one head", () => {
  const vs = Array.from({ length: 200 }, (_, i) => ({ id: String(i), d: "2025-10-15", no: `${i}`, vt: "Sales", l: [["Cust", -(100.01 + i / 50 + 12.01 + i / 50)], ["SALES 12%", 100.01], ["GST 12 % OUTPUT", 12.01 + i / 50]] }));
  const s = run(right, vs).months["2025-10"].sales;
  assert.equal(Math.round((s.cgst + s.sgst) * 100), vs.reduce((t, v) => t + Math.round(v.l[2][1] * 100), 0));
  assert.ok(Math.abs(s.cgst - s.sgst) < 0.05);
});

test("such ledgers mapped as CGST alone are found, and Claude's answer is put right", () => {
  const r = run(wrong);
  assert.deepEqual(Object.fromEntries(r.localInOne.map((x) => [x.ledger, x.suggested])), { "GST 12 % OUTPUT": "out_local", "GST 12%  INPUT": "in_local", "GST RCM PAYABLE A/C": "rcm_local" });
  const { mapping, warnings } = B.readClaudeAnswer(JSON.stringify({ ledgers: wrong }), make(vouchers), "me");
  assert.deepEqual(mapping.ledgers["GST 12 % OUTPUT"], { role: "out_local", rate: 12 });
  assert.equal(mapping.ledgers["GST 12%  INPUT"].role, "in_local");
  assert.ok(warnings.some((w) => w.includes("GST 12 % OUTPUT")));
});

test("one ledger for output tax, ITC, CGST and SGST together", () => {
  const vs = [0, 1].flatMap((i) => [
    { id: `a${i}`, d: "2025-10-15", no: `a${i}`, vt: "Sales", l: [["Cust", -1120], ["SALES 12%", 1000], ["GST", 120]] },
    { id: `b${i}`, d: "2025-10-15", no: `b${i}`, vt: "Purchase", l: [["Supp", 560], ["PURCHASE 12%", -500], ["GST", -60]] },
  ]);
  const m = run({ ...right, GST: { role: "gst_local" } }, vs).months["2025-10"];
  assert.deepEqual([m.sales.cgst, m.sales.sgst, m.itc.cgst, m.itc.sgst], [120, 120, 60, 60]);
  assert.equal(run({ ...right, GST: { role: "out_local" } }, vs).bothSides[0].suggested, "gst_local");
  const { mapping } = B.readClaudeAnswer(JSON.stringify({ ledgers: { ...right, GST: { role: "out_cgst" } } }), make(vs), "me");
  assert.equal(mapping.ledgers.GST.role, "gst_local");
});

test("separate CGST and SGST ledgers are left alone, whatever they are called", () => {
  for (const [c, s] of [["Central Tax", "State Tax"], ["C-GST", "S-GST"], ["Output 1", "Output 2"]]) {
    const vs = [{ id: "1", d: "2025-10-15", no: "1", vt: "Sales", l: [["Cust", -1120], ["SALES 12%", 1000], [c, 60], [s, 60]] }];
    assert.equal(run({ ...wrong, [c]: { role: "out_cgst" }, [s]: { role: "out_sgst" } }, vs).localInOne.length, 0);
  }
  // SGST forgotten in the entry: a ledger called CGST is still CGST
  const vs = [{ id: "1", d: "2025-10-15", no: "1", vt: "Sales", l: [["Cust", -1060], ["SALES 12%", 1000], ["Output CGST", 60]] }];
  assert.equal(run({ ...wrong, "Output CGST": { role: "out_cgst" } }, vs).localInOne.length, 0);
});
