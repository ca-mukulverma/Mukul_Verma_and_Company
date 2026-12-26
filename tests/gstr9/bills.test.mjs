import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// The bills behind a GSTR-1 / 1A figure (src/lib/gstr9-bills.ts): split into
// sales, debit notes, credit notes and amendments, always adding up to the
// figure clicked. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const S = await jiti.import(path.join(root, "src/lib/gst-read/sales.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const B = await jiti.import(path.join(root, "src/lib/gstr9-bills.ts"));
const T = await jiti.import(path.join(root, "src/lib/gst-read/types.ts"));
const Y = await jiti.import(path.join(root, "src/lib/gstr9-why.ts"));

const GSTIN = "23DGQPG2869Q1ZK";
const BUYER = "23BPLDO2463G1DH";
const Z = T.ZERO;
const h = (taxable, cgst = 0) => ({ taxable, igst: 0, cgst, sgst: cgst, cess: 0 });
const item = (txval, cgst) => ({ num: 1, itm_det: { rt: 18, txval, iamt: 0, camt: cgst, samt: cgst, csamt: 0 } });
const inv = (inum, idt, txval, cgst, more = {}) => ({ inum, idt, inv_typ: "R", rchrg: "N", itms: [item(txval, cgst)], ...more });
const nt = (nt_num, ntty, txval, cgst) => ({ nt_num, nt_dt: "20-04-2025", ntty, inv_typ: "R", rchrg: "N", itms: [item(txval, cgst)] });

const april = {
  gstin: GSTIN,
  fp: "042025",
  b2b: [{ ctin: BUYER, inv: [inv("A-1", "05-04-2025", 10000, 900), inv("A-2", "06-04-2025", 5000, 0, { inv_typ: "SEWOP" })] }],
  b2cs: [
    { pos: "23", rt: 18, txval: 2000, camt: 180, samt: 180, csamt: 0 },
    { pos: "27", rt: 18, txval: 1000, iamt: 180, csamt: 0 },
  ],
  cdnr: [{ ctin: BUYER, nt: [nt("C-1", "C", 1000, 90), nt("D-1", "D", 500, 45)] }],
  nil: { inv: [{ sply_ty: "INTRAB2B", nil_amt: 0, expt_amt: 300, ngsup_amt: 0 }] },
  at: [{ pos: "23", itms: [{ rt: 18, ad_amt: 100, camt: 9, samt: 9 }] }],
};
const may = { gstin: GSTIN, fp: "052025", b2b: [{ ctin: BUYER, inv: [inv("A-3", "10-05-2025", 4000, 360)] }], b2ba: [{ ctin: BUYER, inv: [inv("A-1", "05-04-2025", 12000, 1080, { oinum: "A-1", oidt: "05-04-2025" })] }] };
const file = (fileName, data, createdAt = "2025-06-20T00:00:00.000Z") => ({ fileName, createdAt, data });
const pdf = (form, month, rows) => ({
  form, source: "PDF", gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: `${month}-28`,
  rows: { b2b: Z, b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z, ...rows },
  notesNetted: true, hasAmendments: !!rows.amendments, unbalanced: false,
});
let n = 0;
const doc = (read, fileName) => ({ id: `d${++n}`, fileName, createdAt: "2026-04-30T00:00:00.000Z", read });
const periodsOf = (docs) => W.buildPartyPeriods(docs, "2025-04", "2025-05");
const jsonDocs = () => [doc(S.readGstr1Json(april, "GSTR1-04.json"), "GSTR1-04.json"), doc(S.readGstr1Json(may, "GSTR1-05.json"), "GSTR1-05.json")];
const files = [file("GSTR1-04.json", april), file("GSTR1-05.json", may)];

const adds = (list) => {
  const all = T.addHeads(...list.sections.map((s) => (s.sign === -1 ? T.subHeads(Z, s.total) : s.total)), ...list.gaps.map((g) => g.h));
  assert.ok(T.isNil(T.subHeads(all, list.net), 0.01), `${JSON.stringify(all)} is not ${JSON.stringify(list.net)}`);
};
const keys = (list) => Object.fromEntries(list.sections.map((s) => [s.key, s.bills.length]));

test("a month: sales, debit notes and credit notes apart, adding up to the figure", () => {
  const { bills } = D.buildGstr1Detail(2025, files);
  const periods = periodsOf(jsonDocs());
  const list = B.billList(bills, [periods[0]]);
  assert.deepEqual(keys(list), { sale: 5, dn: 1, cn: 1 });
  assert.deepEqual(list.net, periods[0].rows.net_after_1a);
  assert.deepEqual(list.sections.find((s) => s.key === "cn").total, h(1000, 90));
  assert.equal(list.sections[0].bills.find((b) => b.pos === "27").h.igst, 180);
  // A-1 as filed in April, though May amended it
  assert.deepEqual(list.sections[0].bills.find((b) => b.n === "A-1").h, h(10000, 900));
  assert.deepEqual(list.gaps.map((g) => [g.label, g.h.taxable]), [["GSTR-1: advances received less adjusted", 100]]);
  adds(list);
});

test("a return saved twice counts once; the year has every month", () => {
  const { bills } = D.buildGstr1Detail(2025, [...files, file("GSTR1-04-again.json", april, "2025-07-01T00:00:00.000Z")]);
  const list = B.billList(bills, periodsOf(jsonDocs()));
  assert.deepEqual(keys(list), { sale: 6, dn: 1, cn: 1, amend: 1 });
  adds(list);
});

test("amendments show their change; one whose original isn't read is said so", () => {
  const { bills } = D.buildGstr1Detail(2025, files);
  const docs = [...jsonDocs(), doc(pdf("GSTR1", "2025-05", { b2b: h(4000, 360), amendments: h(2000, 180) }), "GSTR1-05.pdf")];
  const list = B.billList(bills, [periodsOf(docs)[1]]);
  assert.deepEqual(list.sections.find((s) => s.key === "amend").total, h(2000, 180));
  assert.deepEqual(list.gaps, []);
  adds(list);
  const alone = B.billList(D.buildGstr1Detail(2025, [files[1]]).bills, [periodsOf(docs)[1]]);
  assert.equal(alone.sections.find((s) => s.key === "amend").bills[0].h, null);
  assert.match(alone.gaps[0].why, /original/);
  adds(alone);
});

test("GSTR-1A: its bills are marked 1A; what only its PDF has is a line of its own", () => {
  const oneA = { gstin: GSTIN, fp: "052025", b2b: [{ ctin: BUYER, inv: [inv("A-9", "12-05-2025", 700, 63)] }], cdnr: [{ ctin: BUYER, nt: [nt("C-9", "C", 200, 18)] }] };
  const docs = [...jsonDocs(), doc(pdf("GSTR1A", "2025-05", { b2b: h(700, 63), b2c: h(50, 4.5), creditNotes: h(200, 18) }), "GSTR1A-05.pdf")];
  const may = periodsOf(docs)[1];
  const list = B.billList(D.buildGstr1Detail(2025, [...files, file("IMS_R1A_05.xlsx", oneA)]).bills, [may]);
  assert.equal(list.sections[0].bills.find((b) => b.n === "A-9").f, "1A");
  assert.equal(list.sections.find((s) => s.key === "cn").bills[0].f, "1A");
  assert.deepEqual(list.gaps.filter((g) => /1A/.test(g.label)).map((g) => [g.label, g.h.taxable]), [["GSTR-1A: sales", 50]]);
  adds(list);
  // Only the PDF: all of it on such lines
  const pdfOnly = B.billList(D.buildGstr1Detail(2025, files).bills, [may]);
  assert.deepEqual(pdfOnly.gaps.filter((g) => /1A/.test(g.label)).map((g) => g.h.taxable), [750, -200]);
  adds(pdfOnly);
});

test("next year's returns are not in the year's figure", () => {
  const { bills } = D.buildGstr1Detail(2025, [...files, file("GSTR1-n.json", { ...may, fp: "052026" })]);
  assert.ok(bills.every((b) => b.m <= "2026-03"));
});

test("GSTR-3B sales can be clicked: GSTR-1 and what 3B has besides", () => {
  const periods = periodsOf(jsonDocs());
  for (const p of periods) p.rows.g3_sales = T.addHeads(p.rows.net_after_1a, h(10, 1));
  const state = W.readState({});
  const c = W.comparisons(periods, state)[0];
  const why = Y.whyCompare("g3", 0, c, periods, state, null);
  assert.deepEqual(why.steps.map((s) => s.key), ["g1", "g1_g3", "answer"]);
  assert.deepEqual(why.steps[1].h, h(10, 1));
  assert.ok(Y.hasBills("g3") && !Y.hasBills("itc3b_2b"));
});
