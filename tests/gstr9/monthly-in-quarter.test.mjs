import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// A party quarterly (QRMP) for April – June and monthly from July, with every
// quarter ticked as quarterly by hand, and GSTR-2A JSONs (purchases) saved as
// its April and May GSTR-1s. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const lib = (f) => jiti.import(path.join(root, "src/lib", f));
const [W, R, D] = await Promise.all([lib("gstr9-working.ts"), lib("gst-read/index.ts"), lib("gst-read/detail.ts")]);

const GSTIN = "23AEMPB0748Q1ZA";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, tax = 0) => ({ taxable, igst: 0, cgst: tax, sgst: tax, cess: 0 });
const ALL = ["2025-04", "2025-07", "2025-10", "2026-01"];
const MONTHS = ["2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03"];
let n = 0;
const doc = (read, fileName = `Party - ${read.form} - ${read.month}`) => ({ id: `d${++n}`, fileName, createdAt: `2026-12-${String(n).padStart(2, "0")}T00:00:00.000Z`, read });
const base = (form, source, month) => ({ gstin: GSTIN, month, quarterly: false, arn: null, filedAt: null, form, source });
const g1 = (month, exempt) => ({ ...base("GSTR1", "PDF", month), rows: { b2b: Z, b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: h(exempt), exports: Z, advances: Z }, notesNetted: true, hasAmendments: false, unbalanced: false });
const r3b = (month, exempt, itc, quarterly = false) => ({
  ...base("GSTR3B", "PDF", month), quarterly, outward: Z, zeroRated: Z, nilExempt: h(exempt), rcmInward: Z, nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: h(0, itc), reversedRules: Z, reversedOthers: Z, net: h(0, itc), ineligible: Z },
  unread: [],
});
const r2b = (month, itc) => ({ ...base("GSTR2B", "JSON", month), part: "whole", fileCount: null, partNo: null, available: h(0, itc), rcm: Z, unavailable: Z, rejected: Z });

const party = (more = {}) => ({ ctin: "23ANXPN7495C1ZF", cfs: "Y", inv: [{ inum: "88", idt: "10-04-2025", val: 1180, itms: [{ itm_det: { rt: 18, txval: 1000, camt: 90, samt: 90 } }] }], ...more });
const twoA = { gstin: GSTIN, fp: "042025", b2b: [party({ cfs3b: "Y", fldtr1: "11-May-25", flprdr1: "Apr-25" })] };
// Nothing in it says GSTR-2A
const plain = { gstin: GSTIN, fp: "042025", b2b: [party()] };
const iff = { gstin: GSTIN, fp: "042025", filing_typ: "Q" };

const monthly = MONTHS.flatMap((m) => [doc(g1(m, 1000)), doc(r3b(m, 1000, 10)), doc(r2b(m, 10))]);
const q1 = [doc(g1("2025-06", 3000)), doc(r3b("2025-06", 3000, 30, true)), doc(r2b("2025-06", 30))];

test("a quarter ticked by hand with its monthly GSTR-3Bs saved stays monthly: none is left out", () => {
  const docs = [...q1, ...monthly];
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03", ALL);
  assert.deepEqual(periods.map((p) => p.months.length), [3, ...MONTHS.map(() => 1)]);
  const y = W.yearReturns(periods, docs);
  assert.equal(y.b3.nilExempt.taxable, 12000);
  assert.equal(y.b3.other.cgst, 120);
  assert.equal(y.rows.diff_sales.taxable, 0);
});

test("the quarter's only GSTR-2B, renamed when saved, is the quarter's", () => {
  const docs = [...q1, ...monthly];
  const y = W.yearReturns(W.buildPartyPeriods(docs, "2025-04", "2026-03", ALL), docs);
  assert.deepEqual(y.missing2b, []);
  assert.equal(y.rows.itc_2b.cgst, 120);
  // One month's 2B of a quarter is still not the quarter's when another month has its own
  const two = [...q1, doc(r2b("2025-05", 5))];
  assert.deepEqual(W.yearReturns(W.buildPartyPeriods(two, "2025-04", "2025-06"), two).missing2b, ["2025-04"]);
});

test("a GSTR-2A JSON is not read as a GSTR-1: by its contents or its name", () => {
  assert.equal(R.readGstJson(twoA, "x.json"), null);
  assert.equal(R.readGstJson({ gstin: GSTIN, fp: "042025" }, `returns_22122026_R2A_${GSTIN}_R2A_others_0.json`), null);
  assert.equal(R.readGstJson(plain, `returns_22122026_R1_${GSTIN}_offline_others_0.json`).rows.b2b.taxable, 1000);
  assert.equal(R.readGstJson(iff, "x.json").form, "IFF");
});

test("one saved before: left out by its name, or where the month has its IFF, even when saved later", () => {
  const saved = R.readGstJson(plain, "x.json");
  const b2b = (docs) => W.buildPartyPeriods([...q1, ...docs], "2025-04", "2025-06")[0].rows.g1_b2b.taxable;
  assert.equal(b2b([doc(R.readGstJson(iff, "x.json")), doc(saved)]), 0);
  assert.equal(b2b([doc(saved, `returns_24122026_R2A_${GSTIN}_R2A_others_0.json`)]), 0);
  assert.equal(b2b([doc(saved)]), 1000, "a GSTR-1 on its own still counts");
});

test("rate-wise and bill-wise leave a GSTR-2A out too", () => {
  const f = (data, fileName) => ({ data, fileName, createdAt: "2026-12-22T00:00:00.000Z" });
  assert.equal(D.buildGstr1Detail(2025, [f(twoA, "a.json")]).docs.length, 0);
  assert.equal(D.buildGstr1Detail(2025, [f(plain, "a.json"), f(iff, "b.json")]).docs.length, 0);
  assert.equal(D.buildGstr1Detail(2025, [f(plain, "a.json")]).docs.length, 1);
});
