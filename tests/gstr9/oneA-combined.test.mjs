import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The portal's combined GSTR-1 + 1A PDF (GSTR1and1A_…) has the whole GSTR-1 in
// it: never counted as the GSTR-1A. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const S = await jiti.import(path.join(root, "src/lib/gst-read/sales.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, tax = 0) => ({ taxable, igst: 0, cgst: tax, sgst: tax, cess: 0 });
const read = (form, b2b, b2c, amendB2c = Z) => ({
  form, source: "PDF", gstin: "23AAAAA0000A1Z5", month: "2025-06", quarterly: false, arn: null, filedAt: "2025-07-19",
  rows: { b2b, b2c, amendments: amendB2c, amendB2c, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true, hasAmendments: false, unbalanced: false,
});
let n = 0;
const doc = (fileName, r) => ({ id: `d${++n}`, fileName, createdAt: `2026-12-2${n % 10}T00:00:00.000Z`, read: r });
const g1 = () => doc("GSTR1_X_062025.pdf", read("GSTR1", h(1000, 90), h(50000, 4500)));
const oneA = () => doc("GSTR1A_X_062025.pdf", read("GSTR1A", Z, Z, h(-12000, -1080)));
const both = (name = "GSTR1and1A_X_062025.pdf") => doc(name, read("GSTR1A", h(1000, 90), h(50000, 4500)));

function work(docs) {
  const y = W.yearReturns(W.buildPartyPeriods(docs, "2025-06", "2025-06"), docs);
  const v = W.gstr9Values(y, Z, W.readState({}), null);
  return { a: v.get("4A").value.taxable, b: v.get("4B").value.taxable, y, flagged: W.gstr9Checks(v, y, null).some((c) => c.level === "error" && /combined GSTR-1 and 1A/.test(c.text)) };
}

test("the combined PDF's name", () => {
  for (const x of ["GSTR1and1A_23AAAAA0000A1Z5_062025.pdf", "GSTR-1 and GSTR-1A.pdf"]) assert.ok(S.GSTR1_AND_1A_NAME.test(x), x);
  for (const x of ["GSTR1A_23AAAAA0000A1Z5_062025.pdf", "GSTR1_23AAAAA0000A1Z5_062025.pdf", "Anand - GSTR-1A - Jun 2026.pdf"]) assert.ok(!S.GSTR1_AND_1A_NAME.test(x), x);
});

test("combined PDF only: the month is not counted twice, and it is flagged, also when renamed", () => {
  for (const name of [undefined, "Party - GSTR-1A - Jun 2025.pdf"]) {
    const r = work([g1(), both(name)]);
    assert.deepEqual([r.a, r.b, r.flagged], [50000, 1000, true]);
    assert.equal(r.y.oneAPdf[0].noPdf, true);
  }
});

test("the GSTR-1A alone is used whichever was saved last, and nothing is flagged", () => {
  for (const docs of [[g1(), both(), oneA()], [g1(), oneA(), both()]]) {
    const r = work(docs);
    assert.deepEqual([r.a, r.b, r.flagged], [38000, 1000, false]);
  }
});
