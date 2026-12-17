import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Amendments split by the year of the document amended (amendSplit in
// src/lib/gstr9-working.ts, with the register of src/lib/gst-read/detail.ts):
// this year's go to 4K / 4L; an earlier year's stay out of table 4, as the
// portal fills it. The case is Aarush's May 2025 GSTR-1: two March 2025
// invoices amended (B2BA). Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const S = await jiti.import(path.join(root, "src/lib/gst-read/sales.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const GSTIN = "23DGQPG2869Q1ZK";
const BUYER = "23BPLDO2463G1DH";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0, sgst = cgst) => ({ taxable, igst: 0, cgst, sgst, cess: 0 });
const item = (rt, txval, cgst) => ({ num: 1, itm_det: { rt, txval, iamt: 0, camt: cgst, samt: cgst, csamt: 0 } });
const inv = (inum, idt, txval, cgst, rt = 18) => ({ inum, idt, inv_typ: "R", rchrg: "N", itms: [item(rt, txval, cgst)] });
const amend = (oinum, oidt, txval, cgst, rt) => ({ oinum, oidt, inum: oinum, idt: oidt, inv_typ: "R", rchrg: "N", itms: [item(rt, txval, cgst)] });

// The portal's JSONs
const json = {
  "2025-04": { gstin: GSTIN, fp: "042025", b2b: [{ ctin: BUYER, inv: [inv("A-1", "05-04-2025", 10000, 900)] }] },
  "2025-05": {
    gstin: GSTIN,
    fp: "052025",
    b2b: [{ ctin: BUYER, inv: [inv("A-2", "10-05-2025", 373096.42, 31429.78)] }],
    b2ba: [
      {
        ctin: BUYER,
        inv: [
          // Last year's invoices (March 2025), rate corrected
          amend("435A", "01-03-2025", 8474.58, 820, 18),
          amend("485", "10-03-2025", 47064, 6588.96, 28),
          // This year's April invoice: value raised by 2,000
          amend("A-1", "05-04-2025", 12000, 1080, 18),
        ],
      },
    ],
  },
};
const jsonFile = (m) => ({ fileName: `GSTR1-${m}.json`, createdAt: `${m}-20T00:00:00.000Z`, data: json[m] });

// The GSTR-1 PDF's net differential of May: last year's (-645.42, +2,352.40
// each) and this year's (+2,000, +180 each)
const earlier = h(-645.42, 2352.4);
const mine = h(2000, 180);
const pdfAmend = { taxable: 1354.58, igst: 0, cgst: 2532.4, sgst: 2532.4, cess: 0 };

const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA2305250000001", filedAt: `${month}-11` });
const pdf = (month, b2b, amendments) => ({
  ...base(month),
  form: "GSTR1",
  source: "PDF",
  rows: { b2b, b2c: Z, amendments, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true,
  hasAmendments: amendments.taxable !== 0,
  unbalanced: false,
});
const r3b = (month, outward) => ({
  ...base(month),
  form: "GSTR3B",
  source: "PDF",
  outward,
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: Z,
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z },
  unread: [],
});

let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.source}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read });
const add = (...x) => x.reduce((a, b) => ({ taxable: a.taxable + b.taxable, igst: a.igst + b.igst, cgst: a.cgst + b.cgst, sgst: a.sgst + b.sgst, cess: a.cess + b.cess }), Z);

function returns({ mayPdf = true } = {}) {
  const docs = [
    doc(S.readGstr1Json(json["2025-04"], "GSTR1-2025-04.json")),
    doc(pdf("2025-04", h(10000, 900), Z)),
    doc(r3b("2025-04", h(10000, 900))),
    doc(S.readGstr1Json(json["2025-05"], "GSTR1-2025-05.json")),
    ...(mayPdf ? [doc(pdf("2025-05", h(373096.42, 31429.78), pdfAmend))] : []),
    doc(r3b("2025-05", add(h(373096.42, 31429.78), pdfAmend))),
  ];
  const periods = W.buildPartyPeriods(docs, "2025-04", "2025-05");
  return { periods, y: W.yearReturns(periods, docs) };
}
const round = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Math.round(v * 100) / 100]));

test("register: each amendment with the original's date and its change where the original is read", () => {
  const { detail } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  const a = detail.amendments;
  assert.equal(a.length, 3);
  const byNo = Object.fromEntries(a.map((l) => [l.orig, l]));
  assert.equal(byNo["435A"].date, "2025-03-01");
  assert.equal(byNo["435A"].change, null, "last year's return isn't read");
  assert.deepEqual(byNo["485"].now, h(47064, 6588.96));
  assert.deepEqual(byNo["A-1"].was, h(10000, 900));
  assert.deepEqual(byNo["A-1"].change, mine);
  // The Next year tab: last year's invoices are marked amended, change unknown
  const prev = detail.prevYear.lines;
  assert.equal(prev.length, 2);
  assert.ok(prev.every((l) => l.amended && l.change === null));
  assert.deepEqual(detail.prevYear.total, Z);
  // A re-download of May doesn't make the amendment of A-1 nil
  const again = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05"), { ...jsonFile("2025-05"), createdAt: "2025-06-01T00:00:00.000Z" }]).detail;
  assert.deepEqual(again.amendments.find((l) => l.orig === "A-1").change, mine);
});

test("GSTR-1 vs 3B still takes every amendment (it matches 3B)", () => {
  const { y } = returns();
  assert.deepEqual(round(y.rows.diff_sales), Z);
});

test("4K / 4L take this year's amendments only; last year's are kept out", () => {
  const { y } = returns();
  const { detail: g1 } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  const detail = { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail };
  const split = W.amendSplit(y, detail);
  assert.deepEqual(round(split.thisYear), mine);
  assert.deepEqual(round(split.earlier), earlier);
  assert.deepEqual(split.earlierLines.map((l) => l.orig), ["435A", "485"]);

  const state = W.readState({});
  const values = W.gstr9Values(y, Z, state, detail);
  assert.deepEqual(values.get("4K").value, { taxable: 2000, central: 180, state: 180, integrated: 0, cess: 0 });
  assert.deepEqual(values.get("4L").value, { taxable: 0, central: 0, state: 0, integrated: 0, cess: 0 });

  // The checks explain table 9's gap and name the invoices
  const checks = W.gstr9Checks(values, y, null, { detail, rates: [], state });
  const c = checks.find((x) => x.text.startsWith("Earlier years' invoices amended"));
  assert.ok(c, checks.map((x) => x.text).join("\n"));
  assert.match(c.text, /435A of 01-03-2025 \(amended in May 2025\)/);
  assert.match(c.text, /CGST ₹2,352\.40, SGST ₹2,352\.40/);

  // The summary shows them under GSTR-1, as a fixed figure
  const { sections, sources } = W.baseWorkingFull(values, y, { months: 0, total: {} }, state, detail);
  const line = sections[0].lines.find((l) => l.key === "o1Amend");
  assert.deepEqual(round(line.h), earlier);
  assert.equal(sources.find((s) => s.id === "amend:earlier").origin.kind, "value");
});

test("without the May PDF: this year's from the JSONs, last year's change not known", () => {
  const { y } = returns({ mayPdf: false });
  const { detail: g1 } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  const split = W.amendSplit(y, { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail });
  assert.deepEqual(round(split.thisYear), mine);
  assert.deepEqual(split.earlier, Z);
  assert.deepEqual(split.noPdf, ["2025-05"]);
});

test("a detail read before amendments were kept: every amendment in 4K / 4L, read again", () => {
  const { y } = returns();
  const { detail: g1 } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  delete g1.amendments;
  const detail = { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail };
  const split = W.amendSplit(y, detail);
  assert.deepEqual(round(split.thisYear), pdfAmend);
  assert.equal(split.readAgain, true);
  const values = W.gstr9Values(y, Z, W.readState({}), detail);
  assert.equal(values.get("4K").value.central, 2532.4);
  assert.equal(values.get("4L").value.taxable, 0);
});

test("against the books, GSTR-1 and 3B are taken less earlier years' amendments", () => {
  const { periods, y } = returns();
  const { detail: g1 } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  const detail = { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail };
  // Books: the year's own sales only (May's invoice, April's as amended)
  const state = W.readState({ books: { "2025-04": { sales: h(12000, 1080) }, "2025-05": { sales: h(373096.42, 31429.78) } } });
  const split = W.amendSplit(y, detail);
  assert.deepEqual(Object.keys(split.earlierByPeriod), ["2025-05"]);
  const [sales] = W.comparisons(periods, state, split.earlierByPeriod);
  const byKey = Object.fromEntries(sales.lines.map((l) => [l.key, l]));
  assert.deepEqual(round(byKey.g1_prev_amend.total), earlier);
  // GSTR-1 vs 3B as filed: nil; against the books: nil once taken out
  assert.deepEqual(round(byKey.g1_g3.total), Z);
  assert.deepEqual(round(byKey.g1_books.total), Z);
  assert.deepEqual(round(byKey.g3_books.total), Z);
  // Without the split, the amendment shows as a difference with the books
  const [plain] = W.comparisons(periods, state);
  assert.deepEqual(round(plain.lines.find((l) => l.key === "g1_books").total), earlier);

  // The GSTR 9 working: returns less the earlier years' amendments = books
  const values = W.gstr9Values(y, Z, state, detail);
  const books = W.booksYear(state, ["2025-04", "2025-05"]);
  const { sections } = W.baseWorkingFull(values, y, books, state, detail);
  const out = Object.fromEntries(sections[0].lines.map((l) => [l.key, l]));
  assert.deepEqual(round(out.oPrevAmend.h), earlier);
  assert.deepEqual(round(out.oDiff.h), Z);
});

test("books taken from the returns: they match GSTR-1 and 3B, less earlier years' amendments", () => {
  const { periods, y } = returns();
  const { detail: g1 } = D.buildGstr1Detail(2025, [jsonFile("2025-04"), jsonFile("2025-05")]);
  const detail = { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail };
  const earlierBy = W.amendSplit(y, detail).earlierByPeriod;
  const books = W.booksFromReturns(periods, earlierBy);
  // April: as filed; May: the year's sales with this year's amendment only
  assert.deepEqual(round(books["2025-04"].sales), h(10000, 900));
  assert.deepEqual(round(books["2025-05"].sales), round(add(h(373096.42, 31429.78), mine)));
  const state = W.readState({ books });
  const [sales] = W.comparisons(periods, state, earlierBy);
  const byKey = Object.fromEntries(sales.lines.map((l) => [l.key, l]));
  assert.deepEqual(round(byKey.g1_books.total), Z);
  assert.deepEqual(round(byKey.g3_books.total), Z);
});

test("a nil GSTR-1 (its PDF shows nil) asks for no GSTR-1 JSON", () => {
  const nilPdf = pdf("2025-06", Z, Z);
  const docs = [doc(nilPdf), doc(r3b("2025-06", Z))];
  const periods = W.buildPartyPeriods(docs, "2025-06", "2025-06");
  const y = W.yearReturns(periods, docs);
  assert.deepEqual(y.nilGstr1, ["2025-06"]);
  const { detail: g1 } = D.buildGstr1Detail(2025, []);
  const detail = { gstr1: g1, gstr2b: D.buildGstr2bDetail(2025, []).detail };
  const values = W.gstr9Values(y, Z, W.readState({}), detail);
  const checks = W.gstr9Checks(values, y, null, { detail, rates: [], periods: W.workPeriods([{ start: "2025-06", months: ["2025-06"], quarterly: false }]), state: W.readState({}) });
  assert.ok(!checks.some((c) => /GSTR-1 JSON not saved/.test(c.text)), checks.map((c) => c.text).join("\n"));
});
