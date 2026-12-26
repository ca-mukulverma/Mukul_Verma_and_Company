import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// From the year's GSTR-2Bs to 8A, bill by bill (bridge2b), and last year's 8C
// in its filed GSTR-9. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const Y = await jiti.import(path.join(root, "src/lib/gstr9-why.ts"));
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const P = await jiti.import(path.join(root, "src/lib/gst-read/gstr9.ts"));
const T = await jiti.import(path.join(root, "src/lib/gst-read/types.ts"));

const Z = T.ZERO;
const h = (igst, cgst) => ({ taxable: 0, igst, cgst, sgst: cgst, cess: 0 });
const GSTIN = "23DGQPG2869Q1ZK";
const both = h(454858.46, 443981.9);
const read = (form, more) => ({ form, source: form === "GSTR2B" ? "JSON" : "PDF", gstin: GSTIN, month: "2025-04", quarterly: false, arn: "A", filedAt: "2025-05-20", ...more });
const itc = { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: both, reversedRules: Z, reversedOthers: Z, net: both, ineligible: Z, reclaimed: Z };
const docs = [
  read("GSTR3B", { outward: Z, zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z, itc, unread: [] }),
  read("GSTR2B", { part: "whole", fileCount: null, partNo: null, available: both, rcm: Z, unavailable: Z, rejected: Z }),
].map((r, i) => ({ id: `d${i}`, fileName: r.form, createdAt: "2026-01-01", read: r }));
const y = W.yearReturns(W.buildPartyPeriods(docs, "2025-04", "2025-04"), docs);
const bill = (n, d, m, igst, cgst, more = {}) => ({ t: "inv", g: "23BPLDO2463G1DH", nm: "S", n, d, m, av: true, h: h(igst, cgst), ...more });
const prevYear = [bill("1", "2025-01-23", "2025-05", 0, 4473.09), bill("2", "2025-03-06", "2025-04", 0, 76.27), bill("3", "2025-03-08", "2025-04", 0, 2759.7), bill("R", "2025-03-08", "2025-04", 0, 99, { rc: true })];
const nextYear = [bill("4", "2025-12-02", "2026-08", 0, 1386), bill("5", "2026-01-08", "2026-05", 1555.2, 0), bill("6", "2026-03-10", "2026-04", 0, 1327.48), bill("N", "2026-03-10", "2026-04", 0, 50, { av: false })];
const detail = { gstr1: { nextYear: { lines: [], added: Z, reduced: Z }, prevYear: { lines: [], total: Z }, hsn: [] }, gstr2b: { prevYear, nextYear } };
const run = (claimed, a8 = 439386.32) => {
  const state = W.readState({ claimed, table8a: { total: { integrated: 456413.66, central: a8, state: a8, cess: 0 } } });
  const values = W.gstr9Values(y, Z, state, detail);
  const full = W.baseWorkingFull(values, y, { months: 0, total: {} }, state, detail);
  const inp = full.sections[1];
  return { values, inp, line: (k) => inp.lines.find((l) => l.key === k), why: (k) => Y.whyBase(k, inp, full.sources, null, W.bridge2b(detail, state)) };
};
const adds = (why) => {
  const got = why.steps.filter((s) => s.sign).reduce((a, s) => (s.sign === 1 ? T.addHeads(a, s.h) : T.subHeads(a, s.h)), Z);
  assert.ok(T.isNil(T.subHeads(got, why.steps.at(-1).h), 0.01), JSON.stringify(got));
};

test("the summary goes from the monthly 2Bs to 8A; only bills 8A counts", () => {
  const r = run({});
  assert.deepEqual(r.line("i2b").h, both);
  assert.equal(r.line("i2bPrev").h.cgst, 7309.06);
  assert.deepEqual(r.line("i2bNext").h, h(1555.2, 2713.48));
  assert.equal(r.line("i2bOther"), undefined);
  assert.deepEqual(r.line("i8d").h, h(1555.2, -4595.58));
  for (const k of ["i8a", "i8d", "i2bPrev", "i2bNext"]) adds(r.why(k));
  const why = r.why("i8d");
  assert.equal(why.bills2b.prev.length, 3);
  assert.equal(why.bills2b.next.length, 3);
  assert.match(why.notes.at(-1), /8D would be IGST ₹0\.00, CGST ₹0\.00/);
});

test("all ticked: 8D nil and nothing left to say", () => {
  const r = run({ prev: prevYear.slice(0, 3).map(D.purchaseKey), next: nextYear.slice(0, 3).map(D.purchaseKey) });
  assert.ok(T.isNil(r.line("i8d").h, 0.01));
  assert.deepEqual(r.why("i8d").notes, []);
  assert.equal(Math.abs(r.values.get("8D").value.central), 0);
});

test("a rest of 8A has its own line", () => {
  const r = run({}, 439396.32);
  assert.equal(r.line("i2bOther").h.cgst, 10);
  adds(r.why("i8a"));
});

const head = `FORM GSTR-9
Financial Year 2024-25
GSTIN ${GSTIN}
8 Other ITC related information
A ITC as per GSTR-2B [Table 3(I) thereof] 507407.79 507407.79 290723.62 0.00
B ITC as per sum total of 6(B) above 500291.23 500291.23 290788.62 0.00
`;
const tail = `D Difference [A-(B+C)] 4280.59 4280.59 -65.00 0.00
Pt. V Particulars of the transactions for the previous FY
10 Supplies / tax declared through Invoices 0.00 0.00 0.00 0.00 0.00
11 Supplies / tax reduced through Amendments 0.00 0.00 0.00 0.00 0.00
12 ITC of the financial year reversed in the next
financial year 10.00 10.00 0.00 0.00
13 ITC of the financial year availed in the next
financial year 2835.97 2835.97 0.00 0.00`;
const right = { central: 2835.97, state: 2835.97, integrated: 0, cess: 0 };

test("last year's 8C: its figures above the end of a wrapped label; 12 and 13 wrapped too", () => {
  const r = P.readGstr9Pdf(`${head}C ITC on inward supplies received during the financial
year 2835.97 2835.97 0.00 0.00
but availed in the next financial year upto specified period
${tail}`.split("\n"));
  assert.deepEqual(r.rows["8C"], right);
  assert.equal(r.rows["12"].central, 10);
  assert.deepEqual(r.rows["13"], right);
  // Older words
  const old = P.readGstr9Pdf(`${head}${tail.split("12 ITC")[0]}12 Reversal of ITC availed during previous financial year 5.00 5.00 0.00 0.00
13 ITC availed for the previous financial year 7.00 7.00 0.00 0.00`.split("\n"));
  assert.equal(old.rows["12"].central, 5);
  assert.equal(old.rows["13"].central, 7);
  assert.deepEqual(old.rows["8C"], right, "8C not found: from the other rows");
});

test("a working saved with 8D's figure as 8C is put right; a typed one stays", () => {
  const v = (c, i = 0) => ({ central: c, state: c, integrated: i, cess: 0 });
  const rows = { "8A": v(507407.79, 290723.62), "8B": v(500291.23, 290788.62), "8C": v(4280.59, -65), "8D": v(4280.59, -65) };
  const of = (rows) => W.readState({ portal: { prev: { rows, fileName: "", at: "", by: "", unread: [] } } }).portal.prev.rows["8C"];
  assert.deepEqual(of(rows), right);
  assert.deepEqual(of({ ...rows, "8C": v(1) }), v(1));
});
