import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Figures added to the books by hand, apart from the books typed or taken
// from the returns, each with its reason. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const { gstr9Sheets } = await jiti.import(path.join(root, "src/lib/gstr9-excel.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });
const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: null });
const sales = (month) => ({ ...base(month), form: "GSTR1", source: "PDF", rows: { b2b: h(100000, 9000), b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z }, notesNetted: true, hasAmendments: false, unbalanced: false });
const r3b = (month) => ({
  ...base(month),
  form: "GSTR3B",
  source: "PDF",
  outward: h(100000, 9000),
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: Z,
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: h(0, 4000), reversedRules: Z, reversedOthers: Z, net: h(0, 4000), ineligible: Z },
  unread: [],
});
const months = G.yearMonths(2025);
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read });
const docs = months.flatMap((m) => [doc(sales(m)), doc(r3b(m))]);

test("figures added to the books by hand count everywhere, with their reasons", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const fromReturns = W.booksFromReturns(periods);
  for (const m of months) state.books[m] = { ...fromReturns[m] };
  state.bookAdds = [
    { id: "a1", key: "2026-03", group: "sales", h: h(50000, 4500), reason: "Bill 145 of 28-03 entered after GSTR-1", by: "s", at: "2026-12-19T00:00:00.000Z" },
    { id: "a2", key: "2025-04", group: "itc", h: h(0, 300), reason: "Freight ITC booked late", by: "s", at: "2026-12-19T00:00:00.000Z" },
    { id: "a3", key: "year", group: "sales", h: h(999), reason: "For the year only", by: "s", at: "2026-12-19T00:00:00.000Z" },
  ];

  // The typed books are left as they are; the additions come on top
  const eff = W.withBookAdds(state);
  assert.equal(state.books["2026-03"].sales.taxable, 100000);
  assert.equal(eff.books["2026-03"].sales.taxable, 150000);
  assert.equal(W.withBookAdds(eff), eff, "applied once");

  const books = W.booksYear(state, months);
  assert.equal(books.total.sales.taxable, 1250000, "the year's addition doesn't count while the books are by month");
  assert.equal(books.total.itc.cgst, 48300);

  const cmp = W.comparisons(periods, state);
  const diff = cmp[0].lines.find((l) => l.key === "g1_books");
  assert.equal(diff.values[11].taxable, -50000);
  assert.equal(diff.values[0].taxable, 0);

  const values = W.gstr9Values(year, Z, state);
  const sections = W.baseWorking(values, year, books, state);
  const line = (key) => sections.flatMap((s) => s.lines).find((l) => l.key === key);
  assert.equal(line("oBooks").h.taxable, 1250000);
  assert.equal(line("oBooksAdd").h.taxable, 50000);
  assert.match(line("oBooksAdd").label, /Bill 145 of 28-03 entered after GSTR-1/);
  assert.equal(line("iBooksAdd").h.cgst, 300);
  assert.equal(line("rBooksAdd"), undefined);

  const sheets = gstr9Sheets({ name: "X", gstin: GSTIN, fy: 2025, periods, state, values, comparisons: cmp, checks: [] });
  const added = sheets.find((s) => s.name === "Added to books");
  assert.equal(added.rows.length, 2);
  assert.equal(added.rows[0].reason, "Bill 145 of 28-03 entered after GSTR-1");
  const bookSheet = sheets.find((s) => s.name === "Books");
  assert.ok(bookSheet.rows.some((r) => r.month === "Mar 2026" && r.taxable === 150000));

  // Books typed for the year: only the year's addition counts
  const yearly = { ...state, booksMode: "yearly", booksYear: { sales: h(1200000, 108000) } };
  assert.equal(W.booksYear(yearly, months).total.sales.taxable, 1200999);

  // Saved and read back
  assert.equal(W.readState(JSON.parse(JSON.stringify(state))).bookAdds.length, 3);
});
