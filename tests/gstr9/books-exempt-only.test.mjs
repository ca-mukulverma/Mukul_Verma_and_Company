import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Books with exempt sales only (no ITC taken, no GST charged): what they don't
// have is nil in the differences, not blank. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const h = (taxable, tax = 0) => ({ taxable, igst: 0, cgst: tax, sgst: tax, cess: 0 });
const period = (m, sales, itc) => ({ start: m, months: [m], quarterly: false, files: [], issues: [], rows: { net_after_1a: h(sales), g3_sales: h(sales), itc_net: h(0, itc), itc_2b: h(0, itc), itc_rev: h(0), rcm_out: h(0), rcm_in: h(0) } });
const periods = [period("2025-04", 1000, 90), period("2025-05", 2000, 50)];
const tally = { kind: "tally", at: "2026-12-26T10:00:00.000Z", by: "A", companies: ["X"] };
const state = (more) => ({ ...W.emptyState(), ...more });
const find = (s, key) => W.comparisons(periods, s).flatMap((c) => c.lines).find((l) => l.key === key);

test("books with exempt sales only: ITC and sales differences are worked out", () => {
  const s = state({ books: { "2025-04": { exempt: 1200 } }, booksSource: tally });
  // May has no voucher in Tally: nil, so its whole sales and ITC differ
  assert.deepEqual(find(s, "g3_books").values.map((x) => x.taxable), [-200, 2000]);
  assert.equal(find(s, "g1_books").total.taxable, 1800);
  assert.equal(find(s, "itcBooks").total.cgst, 0);
  assert.equal(find(s, "itc3b_books").total.cgst, 140);
});

test("books typed month by month: a month not typed yet stays blank", () => {
  const s = state({ books: { "2025-04": { exempt: 1200 } } });
  assert.deepEqual(find(s, "itc3b_books").values.map((x) => x?.cgst ?? null), [90, null]);
  assert.equal(find(state({}), "itc3b_books").total, null);
});

test("books typed for the year with exempt only", () => {
  const s = state({ booksMode: "yearly", booksYear: { exempt: 2500 } });
  assert.equal(find(s, "itc3b_books").total.cgst, 140);
  assert.equal(find(s, "g3_books").total.taxable, 500);
});

test("Tally books mapped but not in the working are flagged", () => {
  const src = [{ pulledAt: "2026-12-26T09:00:00.000Z", mapping: { at: "2026-12-26T09:30:00.000Z" } }];
  assert.equal(W.booksWaiting(state({ booksYear: {} }), src), "empty");
  assert.equal(W.booksWaiting(state({}), [{ ...src[0], mapping: null }]), null);
  assert.equal(W.booksWaiting(state({ books: { "2025-04": { exempt: 1 } }, booksSource: tally }), src), null);
  assert.equal(W.booksWaiting(state({ books: { "2025-04": { exempt: 1 } }, booksSource: { ...tally, at: "2026-12-26T09:10:00.000Z" } }), src), "changed");
  assert.equal(W.booksWaiting(state({ books: { "2025-04": { exempt: 1 } } }), src), null, "typed books are left alone");
});
