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

test("books typed month by month: a month not typed is nil, so the year's difference is total less total", () => {
  const s = state({ books: { "2025-04": { sales: h(1200, 60), itc: h(0, 100) } } });
  assert.deepEqual(find(s, "itc3b_books").values.map((x) => x?.cgst ?? null), [-10, 50]);
  assert.equal(find(s, "itc3b_books").total.cgst, 40);
  for (const [diff, from] of [["g1_books", "g1"], ["g3_books", "g3"]]) {
    assert.deepEqual(find(s, diff).values.map((x) => x?.taxable ?? null), [-200, 2000]);
    assert.equal(find(s, diff).total.taxable, find(s, from).total.taxable - find(s, "books").total.taxable);
  }
  // An adjustment with no books: its own month only
  const add = { id: "a", key: "2025-04", group: "itc", h: h(0, 10), reason: "x", by: "A", at: "2026-12-26T10:00:00.000Z" };
  assert.deepEqual(find(state({ bookAdds: [add] }), "itc3b_books").values.map((x) => x?.cgst ?? null), [80, null]);
  // No books at all: nothing to compare with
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

test("a company read after the books were filled, one removed, or an entry decided: the books are old", () => {
  const at = "2026-12-27T09:19:00.000Z";
  const co = (id, company, pulledAt = "2026-12-27T09:00:00.000Z", mapAt = pulledAt) => ({ id, company, pulledAt, mapping: mapAt ? { at: mapAt } : null });
  const st = (x = {}) => state({ books: { "2025-04": { exempt: 1 } }, booksSource: { kind: "tally", at, by: "x", companies: ["Gwalior"] }, ...x });
  const g = co("g", "Gwalior");
  assert.equal(W.booksWaiting(st(), [g]), null);
  assert.equal(W.booksWaiting(st(), [g, co("b", "Bhopal")]), "changed");
  assert.deepEqual(W.booksCompanies(st(), [g, co("b", "Bhopal")]), { missing: ["Bhopal"], removed: [] });
  assert.equal(W.booksWaiting(st(), [g, { ...co("b", "Bhopal", "2026-12-27T10:00:00.000Z"), mapping: null }]), "changed", "also before it is mapped");
  assert.deepEqual(W.booksCompanies(st(), [co("b", "Bhopal")]), { missing: ["Bhopal"], removed: ["Gwalior"] });
  const decided = (id, when) => st({ review: { [`${id}|1`]: { treat: "leave", by: "x", at: when } } });
  assert.equal(W.booksWaiting(decided("g", "2026-12-27T09:20:00.000Z"), [g]), "changed");
  assert.equal(W.booksWaiting(decided("g", "2026-12-27T09:18:00.000Z"), [g]), null);
  assert.equal(W.booksWaiting(decided("gone", "2026-12-27T09:20:00.000Z"), [g]), null, "a company no longer here");
});

test("the books in the working against the figures now", () => {
  const h = (cgst) => ({ taxable: 0, igst: 0, cgst, sgst: cgst, cess: 0 });
  const st = state({ books: { "2025-04": { itc: h(90) } } });
  assert.equal(W.booksDiffer(st, { "2025-04": { itc: h(90.4) }, "2025-05": undefined }), false);
  assert.equal(W.booksDiffer(st, { "2025-04": { itc: h(95) } }), true);
  assert.equal(W.booksDiffer(st, { "2025-04": { itc: h(90) }, "2025-05": { sales: h(9) } }), true);
});
