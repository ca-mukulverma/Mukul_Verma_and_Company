import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Filing frequency set by hand on a GSTR-9: a party that was a quarterly
// (QRMP) filer for part of the year and is monthly now. Its quarters are
// quarterly whatever was uploaded, every other month monthly.
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const GSTIN = "23AEMPB0748Q1ZA";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const rows = { b2b: { ...Z, taxable: 100000, cgst: 9000, sgst: 9000 }, b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z };
const g1 = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: null, form: "GSTR1", source: "PDF", rows, notesNetted: true, hasAmendments: false, unbalanced: false });
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-12-15T00:00:00.000Z", read });

// GSTR-1 only in each quarter's last month (a QRMP filer), no 3B read as quarterly
const docs = ["2024-06", "2024-09"].map((m) => doc(g1(m)));

test("from the returns: without a quarterly 3B every month is monthly, and the IFF months are missing", () => {
  const periods = W.buildPartyPeriods(docs, "2024-04", "2025-03");
  assert.equal(periods.length, 12);
  assert.ok(periods.every((p) => !p.quarterly));
  assert.ok(periods[0].issues.some((i) => i.severity === "missing" && /GSTR-1/.test(i.text)), "April's GSTR-1 shown missing");
});

test("set by hand: the chosen quarters are quarterly, the rest monthly", () => {
  const periods = W.buildPartyPeriods(docs, "2024-04", "2025-03", ["2024-04", "2024-07"]);
  assert.deepEqual(
    periods.map((p) => [p.start, p.months.length, p.quarterly]),
    [["2024-04", 3, true], ["2024-07", 3, true], ...["2024-10", "2024-11", "2024-12", "2025-01", "2025-02", "2025-03"].map((m) => [m, 1, false])]
  );
  // April and May are IFF months now: optional, not a missing GSTR-1
  assert.ok(!periods[0].issues.some((i) => i.severity === "missing" && /GSTR-1 for/.test(i.text)));
});

test("set by hand with no quarter: monthly all year, even with a quarterly 3B", () => {
  const r3b = doc({
    gstin: GSTIN, month: "2024-06", quarterly: true, arn: "AA1", filedAt: null, form: "GSTR3B", source: "PDF",
    outward: rows.b2b, zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z,
    itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z },
    unread: [],
  });
  assert.ok(W.buildPartyPeriods([r3b], "2024-04", "2024-06")[0].quarterly, "from the returns: quarterly");
  assert.ok(W.buildPartyPeriods([r3b], "2024-04", "2024-06", []).every((p) => !p.quarterly));
});

test("quarters kept on the job: only this year's quarter starts", () => {
  assert.equal(G.readFilingQuarters(null, 2024), null);
  assert.deepEqual(G.readFilingQuarters(["2025-01", "2024-04", "2023-04", "x"], 2024), ["2024-04", "2025-01"]);
  assert.equal(G.quarterLabel("2025-01"), "Jan – Mar 2025");
  assert.equal(G.quarterLabel("2024-10"), "Oct – Dec 2024");
});
