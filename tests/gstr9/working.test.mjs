import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-9 working (src/lib/gstr9-working.ts, src/lib/gstr9-excel.ts) from
// figures shaped as the GST readers give them. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const { gstr9Sheets } = await jiti.import(path.join(root, "src/lib/gstr9-excel.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0, sgst = cgst, igst = 0) => ({ taxable, igst, cgst, sgst, cess: 0 });
const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA2304250000001", filedAt: `${month}-11` });

const sales = (month, b2b, b2c, cn = Z) => ({
  ...base(month),
  form: "GSTR1",
  source: "PDF",
  rows: { b2b, b2c, amendments: Z, creditNotes: cn, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true,
  hasAmendments: false,
  unbalanced: false,
});
const r3b = (month, outward, other, reversed = Z) => ({
  ...base(month),
  form: "GSTR3B",
  source: "PDF",
  outward,
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: Z,
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other, reversedRules: reversed, reversedOthers: Z, net: other, ineligible: Z },
  unread: [],
});
const r2b = (month, available) => ({ ...base(month), form: "GSTR2B", source: "JSON", part: "whole", fileCount: null, partNo: null, available, rcm: Z, unavailable: Z, rejected: Z });

const months = G.yearMonths(2025);
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read });
const docs = months.flatMap((m) => [
  doc(sales(m, h(100000, 9000), h(20000, 1800), h(5000, 450))),
  doc(r3b(m, h(115000, 10350), h(0, 4000), m === "2025-04" ? h(0, 100) : Z)),
  doc(r2b(m, h(0, 4200))),
]);

test("months of the year and the 9C rule", () => {
  assert.equal(months.length, 12);
  assert.equal(months[0], "2025-04");
  assert.equal(months[11], "2026-03");
  assert.deepEqual(G.nextYearMonths(2025).slice(-1), ["2026-10"]);
  assert.equal(G.settle9cMode("optional_not_filing", 6_00_00_000), "compulsory");
  assert.equal(G.settle9cMode("compulsory", 4_00_00_000), "optional_filing");
  assert.equal(G.allFiled({ gstr9cMode: "optional_not_filing", gstr9Arn: "AB1", gstr9cArn: null }), true);
  assert.equal(G.allFiled({ gstr9cMode: "compulsory", gstr9Arn: "AB1", gstr9cArn: null }), false);
});

test("a party's periods and the GSTR-9 draft from its returns", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  assert.equal(periods.length, 12);
  const year = W.yearReturns(periods, docs);
  assert.deepEqual(year.missing3b, []);
  const values = W.gstr9Values(year, W.year2b(periods, docs), W.emptyState());
  const get = (code) => values.get(code).value;
  assert.equal(get("4A").taxable, 240000);
  assert.equal(get("4B").taxable, 1200000);
  assert.equal(get("4B").central, 108000);
  // Credit notes are kept as positive figures
  assert.equal(get("4I").taxable, 60000);
  assert.equal(get("6A").central, 48000);
  assert.equal(get("6B-IP").central, 48000);
  assert.equal(get("6J").central, 0);
  assert.equal(get("7H1").central, 100);
  assert.equal(get("7J").central, 47900);
  assert.equal(get("8A").central, 50400);
  assert.equal(get("8D").central, 2400);
  assert.equal(get("9-CGST").payable, 124200);
});

test("typed figures change the worked-out rows", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = { ...W.emptyState(), overrides: { "6B-CG": { central: 8000, state: 8000 }, "7A": { central: 100, state: 100 }, "8C": { central: 2400, state: 2400 } } };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const get = (code) => values.get(code).value;
  assert.equal(get("6B-IP").central, 40000);
  assert.equal(get("6I").central, 48000);
  assert.equal(get("7H1").central, 0);
  assert.equal(get("8D").central, 0);
  assert.deepEqual(values.get("6B-CG").changed, ["central", "state"]);
  // A formula row can't be typed over
  const forced = W.gstr9Values(year, W.year2b(periods, docs), { ...W.emptyState(), overrides: { "6J": { central: 5 } } });
  assert.equal(forced.get("6J").value.central, 0);
});

test("checks and books", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  state.books["2025-04"] = { sales: h(120000, 10800), notes: h(5000, 450) };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const books = W.booksYear(state, months);
  assert.equal(books.months, 1);
  const checks = W.gstr9Checks(values, year, books);
  assert.ok(checks.some((c) => /split them by rule/.test(c.text)));
  assert.ok(checks.some((c) => /Table 9/.test(c.text)));
  assert.ok(checks.some((c) => /differs from the books/.test(c.text)));
  const cmp = W.comparisons(periods, state);
  const g1Books = cmp[0].lines.find((l) => l.key === "g1_books");
  // April: GSTR-1 net 115000 against books 115000
  assert.equal(g1Books.values[0].taxable, 0);
  assert.equal(g1Books.values[1], null);
});

test("Excel sheets", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const sheets = gstr9Sheets({ name: "Test party", gstin: GSTIN, fy: 2025, periods, state, values, comparisons: W.comparisons(periods, state), checks: W.gstr9Checks(values, year, null) });
  assert.deepEqual(sheets.map((s) => s.name), ["Summary", "GSTR-9", "Returns month-wise", "Books", "Differences"]);
  const r4b = sheets[1].rows.find((r) => r.code === "4B");
  assert.equal(r4b.taxable, 1200000);
  assert.equal(r4b.source, "From returns");
});
