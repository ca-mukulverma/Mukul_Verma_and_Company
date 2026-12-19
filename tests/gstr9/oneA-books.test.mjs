import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Books "same as GSTR-1" are compared with GSTR-1 + the period's GSTR-1A
// (books taken from the returns have the 1A in them). Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });

test("a GSTR-1A amendment of March is taken with GSTR-1 before the books are called different", () => {
  const periods = [{ key: "2026-03", months: ["2026-03"], quarterly: false, label: "Mar 2026" }];
  const detail = { gstr1: { ratesByMonth: { "2026-03": { 18: { sales: h(2120502, 190845.18), notes: Z } } }, oneAMonths: [], oneAIms: {} } };
  // GSTR-1A PDF of March: an amendment of -99,862
  const amend = h(-99862, -8987.58);
  const y = { oneAPdf: [{ start: "2026-03", months: ["2026-03"], net: amend, amend, b2b: Z, notes: Z }] };
  const state = W.emptyState();
  state.books["2026-03"] = { sales: h(2020640, 181857.6) };
  state.bookRates = { "2026-03": { same: true } };

  // Before: GSTR-1 alone, a difference of -99,862
  const without = W.periodRates(state, periods, detail);
  assert.equal(without[0].sameButDiffers, -99862);

  // With the 1A, no rate chosen: totals agree; the rate is asked for
  const noRate = W.periodRates(state, periods, detail, y);
  assert.equal(noRate[0].sameButDiffers, null);
  assert.equal(noRate[0].g1Net, 2020640);
  assert.equal(noRate[0].oneANoRate, true);
  const checks = W.gstr9Checks(new Map(), { rows: {}, b3: {}, paid: {}, missingPaid: [], missing3b: [], missing2b: [], ...y }, null, { detail: null, rates: noRate, periods, state });
  assert.ok(checks.some((c) => /include GSTR-1A, which has no rate yet/.test(c.text)));
  assert.ok(!checks.some((c) => /Books "same as GSTR-1" but the totals differ/.test(c.text)));

  // Rate chosen: the books by rate take GSTR-1 + 1A at 18%
  const withRate = W.periodRates({ ...state, oneARate: "18" }, periods, detail, y);
  assert.equal(withRate[0].sameButDiffers, null);
  assert.equal(withRate[0].oneANoRate, false);
  assert.equal(withRate[0].rates["18"].sales.taxable, 2020640);
});
