import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// A quarterly filer with IFF: the quarter's GSTR-1 JSON holds only its own
// return's invoices, so each IFF month with invoices needs its own JSON for
// rate-wise. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const GSTIN = "23AEMPB0748Q1ZA";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });
const rows = (b2b) => ({ b2b, b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z });
const g1 = (month, form, b2b) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: null, form, source: "PDF", rows: rows(b2b), notesNetted: true, hasAmendments: false, unbalanced: false });
const r3b = (month, outward) => ({
  gstin: GSTIN,
  month,
  quarterly: true,
  arn: "AA1",
  filedAt: null,
  form: "GSTR3B",
  source: "PDF",
  outward,
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: Z,
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z },
  unread: [],
});

let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-12-15T00:00:00.000Z", read });
// Q1: IFF in April (with invoices) and May (nil); the quarter's GSTR-1 in June
const docs = [
  doc(g1("2025-04", "IFF", h(4475200, 67128.01))),
  doc(g1("2025-05", "IFF", Z)),
  doc(g1("2025-06", "GSTR1", h(1418832, 21282.48))),
  doc(r3b("2025-06", h(5894032, 88410.49))),
];

test("IFF months with invoices and no JSON are flagged with the amount rate-wise is short by", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2025-06");
  assert.equal(periods.length, 1);
  assert.ok(periods[0].quarterly);
  const year = W.yearReturns(periods, docs);
  assert.deepEqual(
    year.iff.map((x) => x.month),
    ["2025-04"],
    "a nil IFF needs no JSON"
  );
  assert.equal(year.iff[0].h.taxable, 4475200);

  const detail = {
    gstr1: { monthsRead: ["2025-06"], missing: ["2025-04", "2025-05"], later: [], amendments: [], nextYear: { lines: [], added: Z, reduced: Z } },
    gstr2b: { prevYear: [], nextYear: [] },
  };
  const values = W.gstr9Values(year, Z, W.emptyState(), detail);
  const wp = W.workPeriods(periods);
  const checks = W.gstr9Checks(values, year, null, { detail, rates: [], periods: wp, state: W.emptyState() });
  const iff = checks.find((c) => c.text.startsWith("IFF JSON not saved"));
  assert.ok(iff, "flagged");
  assert.match(iff.text, /Apr 2025/);
  assert.match(iff.text, /rate-wise is short by ₹44,75,200\.00/);
  assert.ok(!checks.some((c) => c.text.startsWith("GSTR-1 JSON not saved")), "the quarter's own JSON is there");

  // Once the April IFF JSON is read, no flag
  const read = { ...detail, gstr1: { ...detail.gstr1, monthsRead: ["2025-04", "2025-06"] } };
  const after = W.gstr9Checks(values, year, null, { detail: read, rates: [], periods: wp, state: W.emptyState() });
  assert.ok(!after.some((c) => c.text.startsWith("IFF JSON not saved")));
});
