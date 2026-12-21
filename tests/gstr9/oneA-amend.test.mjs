import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-1A amendments in GSTR-9: the portal nets them into 4A (B2C: the 1A
// PDF's 9A to unregistered persons and table 10) and 4B (the rest), and shows
// only GSTR-1's own amendments in 4K / 4L. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const S = await jiti.import(path.join(root, "src/lib/gst-read/sales.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const GSTIN = "23AENPJ9958H1ZY";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });

// A GSTR-1A PDF, as its text lines
const oneAPdf = [
  "FORM GSTR-1A",
  "Financial year 2025-26",
  "Tax period June",
  "GSTIN 23AENPJ9958H1ZY",
  "4A - Taxable outward supplies made to registered persons",
  "Total 0.00 0.00 0.00 0.00 0.00",
  "9A - Amendment to taxable outward supplies made to registered persons",
  "Net differential amount 1000.00 0.00 90.00 90.00 0.00",
  "9A - Amendment to taxable outward inter-State supplies made to",
  "unregistered person (B2CL)",
  "Net differential amount 300.00 54.00 0.00 0.00 0.00",
  "10 - Amendment to taxable outward supplies made to unregistered persons",
  "Net differential amount -200.00 0.00 -5.00 -5.00 0.00",
  "12 - HSN-wise summary",
];

test("the 1A PDF keeps its B2C amendments apart", () => {
  const r = S.readSalesPdf(oneAPdf);
  assert.equal(r.form, "GSTR1A");
  assert.deepEqual(r.rows.amendments, { taxable: 1100, igst: 54, cgst: 85, sgst: 85, cess: 0 });
  assert.deepEqual(r.rows.amendB2c, { taxable: 100, igst: 54, cgst: -5, sgst: -5, cess: 0 });
});

const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: `${month}-11` });
const sales = (month, form, b2b, amendments, amendB2c) => ({
  ...base(month),
  form,
  source: "PDF",
  rows: { b2b, b2c: Z, amendments, ...(amendB2c && { amendB2c }), creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true,
  hasAmendments: amendments.taxable !== 0,
  unbalanced: false,
});
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-07-30T00:00:00.000Z", read });

function values(oneA) {
  const docs = [doc(sales("2025-06", "GSTR1", h(10000, 900), h(500, 45))), doc(oneA)];
  const periods = W.buildPartyPeriods(docs, "2025-06", "2025-06");
  const y = W.yearReturns(periods, docs);
  return { y, v: W.gstr9Values(y, Z, W.readState({}), null) };
}

test("4A / 4B take GSTR-1A's amendments net; 4K / 4L only GSTR-1's", () => {
  const { v } = values(S.readSalesPdf(oneAPdf));
  // GSTR-1 amendment (500, 45 each) stays in 4K
  assert.deepEqual(v.get("4K").value, { taxable: 500, integrated: 0, central: 45, state: 45, cess: 0 });
  assert.deepEqual(v.get("4L").value, { taxable: 0, integrated: 0, central: 0, state: 0, cess: 0 });
  // 1A: B2C 100 (IGST 54, CGST/SGST -5) in 4A; the rest (1000, 90 each) in 4B
  assert.deepEqual(v.get("4A").value, { taxable: 100, integrated: 54, central: -5, state: -5, cess: 0 });
  assert.deepEqual(v.get("4B").value, { taxable: 11000, integrated: 0, central: 990, state: 990, cess: 0 });
});

test("a 1A PDF read before the split: all of it in 4B, and a check to read again", () => {
  const { y, v } = values(sales("2025-06", "GSTR1A", Z, h(1100, 85)));
  assert.equal(v.get("4B").value.taxable, 11100);
  assert.equal(v.get("4A").value.taxable, 0);
  assert.equal(v.get("4K").value.taxable, 500);
  const checks = W.gstr9Checks(v, y, null, { detail: null, rates: [], state: W.readState({}) });
  assert.ok(checks.some((c) => /GSTR-1A amendments of ₹1,100.00 are counted in 4B/.test(c.text)), checks.map((c) => c.text).join("\n"));
});
