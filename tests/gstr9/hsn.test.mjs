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

const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const cell = (taxable, cgst = 0, cess = 0) => ({ sales: { taxable, igst: 0, cgst, sgst: cgst, cess }, notes: Z });
// Mahaveer's year in short: 5%, 18% with cess, 40% with no HSN, nil-rated
const asFiled = { 5: cell(1000, 25), 18: cell(500, 45, 165), 40: cell(200, 40), nil: cell(300) };
const detailOf = () => ({ gstr1: { ratesAsFiled: asFiled, ratesByMonth: { "2025-06": asFiled }, hsn: [] } });
const line = (hsn, rate, taxable, cgst = 0, cess = 0) => ({ hsn, desc: "", uqc: "PAC", qty: 1, rate, taxable, igst: 0, cgst, sgst: cgst, cess });

test("rate-wise HSN: cess and nil-rated are compared, a rate with no HSN asks for it by hand", () => {
  const hsn = [line("0714", "5", 1000, 25), line("09042211", "18", 500, 45, 0)];
  const rows = G.rateRows(detailOf(), null, hsn, null);
  const at = (k) => rows.find((r) => r.key === k);
  assert.equal(at("18").hsnDiff.cess, -165, "cess short at 18% shows");
  assert.ok(at("nil").hsnDiff, "nil-rated is compared with table 17");
  assert.equal(at("nil").hsnDiff.taxable, -300);

  const need = G.hsnNeeded(hsn, rows);
  assert.deepEqual(need.rates.map((r) => r.key), ["40", "nil"]);
  assert.deepEqual(need.blank, []);

  // Adding the 40% and nil lines: blank HSN, the full amounts, to be typed in
  let next = G.adjustHsn(hsn, "40", at("40").hsnDiff);
  next = G.adjustHsn(next, "nil", at("nil").hsnDiff);
  const rows2 = G.rateRows(detailOf(), null, next, null);
  const need2 = G.hsnNeeded(next, rows2);
  assert.deepEqual(need2.rates, []);
  assert.deepEqual(need2.blank, [2, 3]);
  assert.deepEqual([next[2].rate, next[2].taxable, next[2].cgst], ["40", 200, 40]);
  assert.deepEqual([next[3].rate, next[3].taxable], ["nil", 300]);
  assert.ok(G.hsnChecks(next, null, rows2).some((c) => c.level === "error" && c.index === 3 && /HSN to be entered/.test(c.text)));
  assert.match(G.hsnToTsv([next[3]]), /^\t[^\t]*\tNA\t0\t300\tN\t0\t/);

  // A line typed at "0" counts as nil
  const rows3 = G.rateRows(detailOf(), null, [...hsn, line("0713", "0", 300)], null);
  assert.equal(rows3.find((r) => r.key === "nil").hsnDiff.taxable, 0);
  assert.equal(rows3.some((r) => r.key === "0"), false);
});

test("the prompt asks for nil, cess and lines to be entered by staff", () => {
  assert.match(C.HSN_PROMPT, /"hsn": "" and "desc": "HSN to be entered/);
  assert.match(C.HSN_PROMPT, /Nil-rated, exempt and non-GST supplies are part of table 17/);
  assert.match(C.HSN_PROMPT, /Cess is part of table 17/);
});

// Urban Dental, FY 2025-26: GSTR-1's own description of 9022 is over 300
// letters, and Claude's whole file was refused for it
const DESC_9022 =
  "APPARATUS BASED ON THE USE OF X-RAYS OR OF ALPHA, BETA GAMMA OR OTHER IONISING RADIATIONS, WHETHER OR NOT FOR MEDICAL, SURGICAL, DENTAL OR VETERINARY USES, INCLUDING RADIOGRAPHY OR RADIOTHERAPY APPARATUS, X-RAY TUBES AND OTHER X-RAY GENERATORS, HIGH TENSION GENERATORS, CONTROL PANELS AND DESKS, SCREENS, EXAMINATION OR TREATMENT TABLES, CHAIRS AND THE LIKE";

test("Claude's file with long descriptions, long notes and blank text is read, not refused", () => {
  assert.ok(DESC_9022.length > 300);
  const l = { ...line("9022", "12", 1395679.42, 84112.29), desc: DESC_9022 };
  const a = C.readHsnAnswer(
    JSON.stringify({ format: "mvc-gstr9-hsn", lines: [l, { ...l, desc: "x".repeat(3000), uqc: "nos-NUMBERS" }, { ...l, hsn: null, desc: null, uqc: null }], notes: "n".repeat(9000) })
  );
  assert.equal(a.lines[0].desc, DESC_9022, "the official description is kept whole");
  assert.deepEqual([a.lines[0].taxable, a.lines[0].cgst], [1395679.42, 84112.29]);
  assert.equal(a.lines[1].desc.length, G.HSN_DESC_MAX);
  assert.equal(a.lines[1].uqc, "NOS");
  assert.deepEqual([a.lines[2].hsn, a.lines[2].desc, a.lines[2].uqc], ["", "", "NA"], "left for staff to enter");
  assert.equal(a.notes.length, 5000);
  assert.throws(() => C.readHsnAnswer(JSON.stringify({ format: "mvc-gstr9-hsn", lines: [{ ...l, taxable: "abc" }] })), /lines\.0\.taxable/, "a wrong amount is still refused");
});
