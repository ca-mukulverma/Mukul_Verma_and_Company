import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { createJiti } from "jiti";

// Differences red or green from the department's eye (lib/gstr9-tone.ts).
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const T = await jiti.import(path.join(root, "src/lib/gstr9-tone.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const X = await jiti.import(path.join(root, "src/lib/gstr9-linked-excel.ts"));

const h = (taxable, igst = 0) => ({ taxable, igst, cgst: 0, sgst: 0, cess: 0 });
const period = (rows) => ({ start: "2025-04", months: ["2025-04"], rows });
const state = (books) => ({ ...W.emptyState(), booksMode: "monthly", books: { "2025-04": books } });
const tones = (rows, books) =>
  Object.fromEntries(W.comparisons([period(rows)], state(books)).flatMap((c) => c.lines).filter((l) => l.difference).map((l) => [l.key, T.diffTone(l.key, l.total?.igst)]));

test("more tax paid and less ITC taken are green", () => {
  const t = tones(
    { net_after_1a: h(1000, 180), g3_sales: h(1100, 198), itc_net: h(0, 50), itc_2b: h(0, 60), itc_rev: h(0, 9), rcm_out: h(100, 18), rcm_in: h(0, 10) },
    { sales: h(900, 162), itc: h(0, 55), itcReversed: h(0, 5), rcmOut: h(50, 9), rcmIn: h(0, 12) }
  );
  // Books: RCM ITC 12 is more than the RCM tax 9
  assert.deepEqual(t, { g1_g3: "good", g1_books: "good", g3_books: "good", itc3b_2b: "good", itc3b_books: "good", rev_diff: "good", rcm_diff: "good", rcmIn_diff: "good", rcm_gap3b: "good", rcm_gapBooks: "bad" });
});

test("less tax paid and more ITC taken are red", () => {
  const t = tones(
    { net_after_1a: h(1000, 180), g3_sales: h(900, 162), itc_net: h(0, 70), itc_2b: h(0, 60), itc_rev: h(0, 1), rcm_out: h(100, 18), rcm_in: h(0, 30) },
    { sales: h(1200, 216), itc: h(0, 55), itcReversed: h(0, 5), rcmOut: h(150, 27), rcmIn: h(0, 12) }
  );
  assert.deepEqual(t, { g1_g3: "bad", g1_books: "bad", g3_books: "bad", itc3b_2b: "bad", itc3b_books: "bad", rev_diff: "bad", rcm_diff: "bad", rcmIn_diff: "bad", rcm_gap3b: "bad", rcm_gapBooks: "good" });
});

test("no colour under a rupee; red either way where the two should agree", () => {
  assert.equal(T.diffTone("o3b1", 0.99), null);
  assert.equal(T.diffTone("o3b1", null), null);
  for (const n of [5, -5]) for (const k of ["oPrevGap", "rate_hsn"]) assert.equal(T.diffTone(k, n), "bad");
});

test("the portal's row and one bill", () => {
  assert.equal(T.portalTone("4B", 110, 100), "good");
  assert.equal(T.portalTone("4I", 110, 100), "bad");
  assert.equal(T.portalTone("6B-IP", 90, 100), "good");
  assert.equal(T.portalTone("8A", 90, 100), "bad");
  assert.equal(T.worst(["good", "bad", null]), "bad");
  assert.equal(T.worst(["good", null]), "good");
  assert.equal(T.worst([null]), null);
  // In GSTR-1, not in the books; in the books, not in GSTR-1
  assert.equal(T.billTone("match_sales", h(-100, -18)), "good");
  assert.equal(T.billTone("match_sales", h(100, 18)), "bad");
  assert.equal(T.billTone("match_purchases", h(0, -18)), "good");
  assert.equal(T.billTone("match_purchases", h(0, 18)), "bad");
});

test("every difference of the summary has its side, and the Excel colours by it", async () => {
  const y = W.yearReturns([], []);
  const books = { months: 1, total: { sales: h(100, 18), notes: h(0), exempt: 0, itc: h(0, 5), rcmOut: h(0), rcmIn: h(0), itcReversed: h(0) } };
  const st = state({});
  const { sections, sources } = W.baseWorkingFull(new Map(), y, books, st);
  const diffs = sections.flatMap((s) => s.lines).filter((l) => l.difference).map((l) => l.key);
  assert.ok(diffs.length >= 11);
  for (const k of diffs) assert.ok(T.fineSide(k), k);
  const bill = { key: "s|1", side: "returns", gstin: "G", name: "", no: "1", date: "2025-04-01", books: null, returns: h(100, 18), diff: h(-100, -18), why: "" };
  const book = X.buildLinkedWorkbook(new ExcelJS.Workbook(), { name: "A", gstin: "G", fy: 2025, sections, sources, notes: {}, periods: [], state: st, values: new Map(), checks: [], match: { sales: [bill], purchases: [bill] } });
  const again = new ExcelJS.Workbook();
  await again.xlsx.load(await book.xlsx.writeBuffer());
  const rules = again.worksheets[0].conditionalFormattings;
  assert.equal(rules.length, diffs.length);
  const row = (label) => {
    let at = 0;
    again.worksheets[0].eachRow((r, n) => { if (!at && r.getCell(1).value === label) at = n; });
    return rules.find((x) => x.ref === `B${at}:F${at}`).rules.map((r) => [r.operator, r.style.font.color.argb]);
  };
  assert.deepEqual(row("Difference GSTR-3B – GSTR-1"), [["greaterThan", "FF047857"], ["lessThan", "FFB91C1C"]]);
  assert.deepEqual(row("Difference 6B of the year – books"), [["greaterThan", "FFB91C1C"], ["lessThan", "FF047857"]]);
  // Negatives not red by their number format, which would win over the colour
  assert.ok(!again.worksheets[0].getCell(rules[0].ref.split(":")[0]).numFmt.includes("Red"));
  const bills = again.getWorksheet("Books vs GSTR-1 bill-wise");
  assert.equal(bills.getCell("J4").value, -100);
  assert.ok(!bills.getCell("J4").numFmt.includes("Red"));
  assert.deepEqual(bills.conditionalFormattings.map((x) => x.ref), ["J2:N2", "J4:N4"]);
  assert.equal(bills.conditionalFormattings[1].rules.find((x) => x.operator === "lessThan").style.font.color.argb, "FF047857");
});
