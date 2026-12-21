import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// HSN (table 17): every HSN list of a GSTR-1 JSON is read (a split B2B / B2C
// file can still carry an empty "data"), kept month by month so a month with
// sales and no HSN shows, and Claude's answer comes back with the working's
// rate keys. The case is a B2C trader (Mahaveer Traders, FY 2025-26) whose
// table 17 had only May's HSN. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9-detail.ts"));
const C = await jiti.import(path.join(root, "src/lib/gstr9-claude.ts"));

const GSTIN = "23AENPJ9958H1ZY";
const b2cs = (rt, txval) => ({ sply_ty: "INTRA", pos: "23", typ: "OE", rt, txval, iamt: 0, camt: (txval * rt) / 200, samt: (txval * rt) / 200, csamt: 0 });
const row = (hsn_sc, rt, txval, qty = 10) => ({ num: 1, hsn_sc, desc: "", uqc: "PAC", qty, rt, txval, iamt: 0, camt: (txval * rt) / 200, samt: (txval * rt) / 200, csamt: 0 });
const file = (fp, data) => ({ fileName: `R1-${fp}.json`, createdAt: "2026-12-18T00:00:00.000Z", data: { gstin: GSTIN, fp, ...data } });

test("HSN from the old list, the B2B / B2C split, and a split file with an empty data list", () => {
  const files = [
    file("042025", { b2cs: [b2cs(5, 1000)], hsn: { data: [row("0714", 5, 1000)] } }),
    file("052025", { b2cs: [b2cs(5, 2000)], hsn: { hsn_b2c: [row("0714", 5, 2000)] } }),
    // The case that was lost: data: [] beside the B2C list
    file("062025", { b2cs: [b2cs(5, 3000), b2cs(18, 500)], hsn: { data: [], hsn_b2b: [], hsn_b2c: [row("0714", 5, 3000), row("09042211", 18, 500)] } }),
    // No HSN at all
    file("072025", { b2cs: [b2cs(5, 4000)] }),
  ];
  const { detail } = D.buildGstr1Detail(2025, files);
  const at5 = detail.hsn.find((l) => l.hsn === "0714" && l.rate === "5");
  assert.equal(at5.taxable, 6000);
  assert.equal(at5.qty, 30);
  assert.ok(detail.hsn.some((l) => l.hsn === "09042211" && l.rate === "18" && l.taxable === 500), "the 8-digit code is kept as filed");
  assert.deepEqual(detail.hsnMonths, { "2025-04": 1000, "2025-05": 2000, "2025-06": 3500 });

  const cover = G.hsnCoverage({ gstr1: detail });
  assert.deepEqual(
    cover.map((m) => [m.month, m.sales, m.hsn]),
    [
      ["2025-04", 1000, 1000],
      ["2025-05", 2000, 2000],
      ["2025-06", 3500, 3500],
      ["2025-07", 4000, 0],
    ]
  );
  assert.deepEqual(G.hsnShortMonths(cover).map((m) => m.month), ["2025-07"]);

  const req = C.hsnRequest({ client: { name: "X", gstin: GSTIN, fy: "2025-26" }, aato: null, final: null, gstr9: {}, target: {}, rates: [], gstr1Hsn: detail.hsn, booksHsn: null, table17Now: detail.hsn, hsnByMonth: cover });
  assert.equal(req.hsnCoverage.complete, false);
  assert.deepEqual(req.hsnCoverage.monthsShort, ["2025-07"]);
});

test("a detail read before HSN was kept by month: coverage not known", () => {
  const cover = G.hsnCoverage({ gstr1: { ratesByMonth: { "2025-04": { 5: { sales: { taxable: 100, igst: 0, cgst: 2.5, sgst: 2.5, cess: 0 }, notes: { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 } } } } } });
  assert.equal(cover[0].hsn, null);
  assert.deepEqual(G.hsnShortMonths(cover), []);
});

test("Claude's rates come back as the working's keys", () => {
  const line = (rate) => ({ hsn: "0714", desc: "", uqc: "PAC", qty: 1, rate, taxable: 100, igst: 0, cgst: 0, sgst: 0, cess: 0 });
  const a = C.readHsnAnswer(JSON.stringify({ format: "mvc-gstr9-hsn", lines: [line("18%"), line("0"), line("0.0"), line("exempt"), line("5.00")] }));
  assert.deepEqual(a.lines.map((l) => l.rate), ["18", "nil", "nil", "exempt", "5"]);
});

test("the prompt keeps codes whole and does not load missing months onto other codes", () => {
  assert.match(C.HSN_PROMPT, /never cut to 0714/);
  assert.match(C.HSN_PROMPT, /do NOT load those months' sales onto the codes of other months/);
  assert.match(C.HSN_PROMPT, /Never put cess on a code that carries none/);
});
