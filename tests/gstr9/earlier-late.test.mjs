import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Earlier years' invoices declared for the first time in this year's GSTR-1
// (in its ordinary B2B table, not as amendments), with an earlier year's B2C
// amendment: taken out of GSTR-9 table 4 and of the differences with the
// books, unless staff leave them in; and the figure explained step by step
// (earlierItems, lib/gstr9-why.ts). Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const S = await jiti.import(path.join(root, "src/lib/gst-read/sales.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const Y = await jiti.import(path.join(root, "src/lib/gstr9-why.ts"));

const GSTIN = "23AAAAA0000A1Z5";
const BUYER = "23BBBBB0000B1Z5";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, tax = 0) => ({ taxable, igst: 0, cgst: tax, sgst: tax, cess: 0 });
const itms = (txval, t) => [{ num: 1, itm_det: { rt: 12, txval, iamt: 0, camt: t, samt: t, csamt: 0 } }];
const inv = (inum, idt, txval, t) => ({ inum, idt, inv_typ: "R", rchrg: "N", itms: itms(txval, t) });
const amended = (n, idt, txval, t) => ({ ...inv(n, idt, txval, t), oinum: n, oidt: idt });
const cn = (nt_num, nt_dt, txval, t) => ({ nt_num, nt_dt, ntty: "C", inv_typ: "R", itms: itms(txval, t) });
const round = (x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Math.round(v * 100) / 100 + 0]));

const json = {
  // May 2024's B2C sales amended (to 600)
  "2025-05": { gstin: GSTIN, fp: "052025", b2b: [{ ctin: BUYER, inv: [inv("M1", "05-05-2025", 10000, 600)] }], b2csa: [{ omon: "052024", pos: "23", sply_ty: "INTRA", itms: [{ rt: 12, txval: 600, camt: 36, samt: 36 }] }] },
  // Two February 2025 invoices and a March 2025 credit note declared late;
  // this year's own, one raised and one cancelled through amendments
  "2025-10": {
    gstin: GSTIN,
    fp: "102025",
    b2b: [{ ctin: BUYER, inv: [inv("F1", "20-02-2025", 3000, 180), inv("F2", "28-02-2025", 1000, 60), inv("O1", "10-10-2025", 20000, 1200), inv("O2", "11-10-2025", 5000, 300)] }],
    cdnr: [{ ctin: BUYER, nt: [cn("C1", "15-03-2025", 500, 30), cn("C2", "15-10-2025", 200, 12)] }],
  },
  "2025-11": { gstin: GSTIN, fp: "112025", b2ba: [{ ctin: BUYER, inv: [amended("O1", "10-10-2025", 21000, 1260), amended("O2", "11-10-2025", 0, 0), amended("F2", "28-02-2025", 1100, 66)] }] },
};
const amend = { "2025-05": h(-400, -24), "2025-10": Z, "2025-11": h(1000 - 5000 + 100, 60 - 300 + 6) };
const months = Object.keys(json);
const netOf = { "2025-05": h(9600, 576), "2025-10": h(28300, 1698), "2025-11": h(-3900, -234) };

let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: "f", createdAt: "2026-04-30T00:00:00.000Z", read });
function setup() {
  const docs = months.flatMap((m) => {
    const j = S.readGstr1Json(json[m], `GSTR1-${m}.json`);
    const base = { gstin: GSTIN, month: m, quarterly: false, arn: null, filedAt: null };
    const itc = { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z };
    return [
      doc(j),
      doc({ ...j, source: "PDF", rows: { ...j.rows, amendments: amend[m] } }),
      doc({ ...base, form: "GSTR3B", source: "PDF", outward: netOf[m], zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z, itc, unread: [] }),
    ];
  });
  const periods = months.flatMap((m) => W.buildPartyPeriods(docs, m, m));
  const y = W.yearReturns(periods, docs);
  const gstr1 = D.buildGstr1Detail(2025, months.map((m) => ({ fileName: `GSTR1-${m}.json`, createdAt: `${m}-20`, data: json[m] }))).detail;
  return { periods, y, detail: { gstr1, gstr2b: D.buildGstr2bDetail(2025, []).detail } };
}
const own = { "2025-05": { sales: h(10000, 600) }, "2025-10": { sales: h(25000, 1500), notes: h(200, 12) }, "2025-11": { sales: h(-4000, -240) } };

test("late invoices, notes and amendments of earlier years are found, each in its return", () => {
  const { y, detail } = setup();
  const e = W.earlierItems(y, detail, {});
  assert.deepEqual(e.groups.map((g) => [g.id, g.lines.length, g.h.taxable, g.h.cgst]), [["amend|2025-05", 1, -400, -24], ["late|2025-10", 3, 3500, 210], ["amend|2025-11", 1, 100, 6]]);
  assert.equal(e.complete, true);
});

test("table 4 has this year's supplies only; 4K / 4L document by document", () => {
  const { y, detail } = setup();
  const values = W.gstr9Values(y, Z, W.readState({}), detail);
  const t = (c) => [values.get(c).value.taxable, values.get(c).value.central];
  assert.deepEqual(t("4A"), [0, 0]);
  assert.deepEqual(t("4B"), [35000, 2100]);
  assert.deepEqual(t("4I"), [200, 12]);
  assert.deepEqual(t("4K"), [1000, 60]);
  assert.deepEqual(t("4L"), [5000, 300]);
  assert.equal(values.get("5N").value.taxable, 30800);
});

test("differences and the summary agree with the year's own books; last year's 10 – 11 isn't taken out twice", () => {
  const { periods, y, detail } = setup();
  const state = W.readState({ books: own, portal: { prev: { rows: { 10: { taxable: 4100, central: 246, state: 246 }, 11: { taxable: 900, central: 54, state: 54 } }, fileName: "p", at: "", by: "", unread: [] } } });
  const e = W.earlierItems(y, detail, state);
  const [sales] = W.comparisons(periods, state, {}, e);
  const by = Object.fromEntries(sales.lines.map((l) => [l.key, l]));
  for (const k of ["g1_g3", "g1_books", "g3_books"]) assert.deepEqual(round(by[k].total), Z, k);
  assert.equal(by.g1_prev_late.total.taxable, 3500);
  assert.equal(by.g1_prev_amend.total.taxable, -300);
  const values = W.gstr9Values(y, Z, state, detail);
  const full = W.baseWorkingFull(values, y, W.booksYear(state, months), state, detail);
  const out = Object.fromEntries(full.sections[0].lines.map((l) => [l.key, l]));
  for (const k of ["oDiff", "o9Diff", "oPrevGap"]) assert.deepEqual(round(out[k].h), Z, k);
  // The books taken from the returns are the same
  const b = W.booksFromReturns(periods, e.outByPeriod, e.outNotesByPeriod);
  assert.deepEqual(round(b["2025-10"].sales), h(25000, 1500));
  assert.deepEqual(round(b["2025-10"].notes), h(200, 12));
  // Every summary figure's steps add up to it
  for (const s of full.sections) for (const l of s.lines.filter((x) => x.h)) adds(Y.whyBase(l.key, s, full.sources, e), l.h);
});

function adds(why, answer) {
  const sum = why.steps.filter((s) => s.sign).reduce((a, s) => a + s.sign * (s.h?.cgst ?? 0), 0);
  assert.equal(Math.round(sum * 100), Math.round(answer.cgst * 100), why.title);
}

test("left in by staff: back in GSTR-1, 4A / 4B and the differences", () => {
  const { periods, y, detail } = setup();
  const keep = { by: "A", at: "2026-12-22T00:00:00.000Z" };
  const state = W.readState({ books: own, earlierKeep: { "amend|2025-05": keep, "late|2025-10": keep } });
  const values = W.gstr9Values(y, Z, state, detail);
  assert.equal(values.get("4A").value.taxable, -400);
  assert.equal(values.get("4B").value.taxable, 39000);
  assert.equal(values.get("4I").value.taxable, 700);
  const [sales] = W.comparisons(periods, state, {}, W.earlierItems(y, detail, state));
  assert.equal(sales.lines.find((l) => l.key === "g1_books").total.taxable, 3100);
});

test("every difference is explained: the steps add up, with the invoices behind them", () => {
  const { periods, y, detail } = setup();
  // May's books hold the amendment already
  const state = W.readState({ books: { ...own, "2025-05": { sales: h(9600, 576) } } });
  const e = W.earlierItems(y, detail, state);
  const cmp = W.comparisons(periods, state, {}, e);
  for (const c of cmp)
    for (const l of c.lines.filter((x) => x.difference))
      for (const i of [null, 0, 1, 2]) {
        const answer = i === null ? l.total : l.values[i];
        const why = Y.whyCompare(l.key, i, c, periods, state, e);
        if (!answer) assert.equal(why, null);
        else adds(why, answer);
      }
  const oct = Y.whyCompare("g1_books", 1, cmp[0], periods, state, e);
  assert.deepEqual(oct.steps.map((s) => s.key), ["g1", "late", "own", "books", "answer"]);
  assert.equal(oct.steps[1].groups[0].lines.length, 3);
  const may = Y.whyCompare("g1_books", 0, cmp[0], periods, state, e);
  assert.match(may.notes.join(), /books seem to hold the earlier years' entry/);
  assert.match(Y.whySentence(may), /plus Amendments related to earlier years \(they had reduced it\) ₹400\.00/);
  // Books typed once for the year
  const yearly = W.readState({ booksMode: "yearly", booksYear: { sales: h(31000, 1860), notes: h(200, 12) } });
  const c = W.comparisons(periods, yearly, {}, e);
  adds(Y.whyCompare("g1_books", null, c[0], periods, yearly, e), c[0].lines.find((l) => l.key === "g1_books").total);
});

// ── Last year's GSTR-9 10 / 11 with nothing in this year's returns to show it ──

const prevR9 = (t10, x10, t11 = 0, x11 = 0) => ({ prev: { rows: { 10: { taxable: t10, central: x10, state: x10 }, 11: { taxable: t11, central: x11, state: x11 } }, fileName: "p", at: "", by: "", unread: [] } });
// One month: B2C 50,000 and B2B 1,000, no amendment, nothing dated earlier
function plain() {
  const m = "2025-04";
  const j = S.readGstr1Json({ gstin: GSTIN, fp: "042025", b2b: [{ ctin: BUYER, inv: [inv("P1", "05-04-2025", 1000, 60)] }], b2cs: [{ sply_ty: "INTRA", pos: "23", typ: "OE", rt: 12, txval: 50000, camt: 3000, samt: 3000 }] }, "GSTR1.json");
  const itc = { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: Z, reversedRules: Z, reversedOthers: Z, net: Z, ineligible: Z };
  const docs = [doc(j), doc({ form: "GSTR3B", source: "PDF", gstin: GSTIN, month: m, quarterly: false, arn: null, filedAt: null, outward: h(51000, 3060), zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z, itc, unread: [] })];
  const periods = W.buildPartyPeriods(docs, m, m);
  return { periods, y: W.yearReturns(periods, docs) };
}
function run({ periods, y, detail = null }, state) {
  const items = W.earlierItems(y, detail, state);
  const values = W.gstr9Values(y, Z, state, detail);
  const [sales] = W.comparisons(periods, state, {}, items);
  const full = W.baseWorkingFull(values, y, W.booksYear(state, periods.map((p) => p.start)), state, detail);
  for (const l of sales.lines.filter((x) => x.difference)) adds(Y.whyCompare(l.key, null, { ...sales }, periods, state, items), l.total);
  for (const l of full.sections[0].lines.filter((x) => x.h)) adds(Y.whyBase(l.key, full.sections[0], full.sources, items), l.h);
  return { items, values, cmp: Object.fromEntries(sales.lines.map((l) => [l.key, l])), out: Object.fromEntries(full.sections[0].lines.map((l) => [l.key, l])), sales };
}

test("last year's 10 less 11 with no trace in the returns: reduced from GSTR-1, 3B, table 4A and the summary by default", () => {
  const r = run(plain(), W.readState({ books: { "2025-04": { sales: h(47000, 2820) } }, portal: prevR9(5000, 300, 1000, 60) }));
  assert.equal(r.items.rest.row, "4A");
  for (const k of ["g1_g3", "g1_books", "g3_books"]) assert.deepEqual(round(r.cmp[k].total), Z, k);
  // Its month isn't known
  assert.equal(r.cmp.g1_books.values[0].taxable, 4000);
  assert.equal(r.values.get("4A").value.taxable, 46000);
  for (const k of ["oDiff", "o9Diff"]) assert.deepEqual(round(r.out[k].h), Z, k);
});

test("unticked: not reduced anywhere; ticked with books that have it, it says so", () => {
  const books = { "2025-04": { sales: h(51000, 3060) } };
  const portal = prevR9(4000, 240);
  const ticked = run(plain(), W.readState({ books, portal }));
  assert.equal(ticked.cmp.g1_books.total.taxable, -4000);
  const { periods } = plain();
  assert.match(Y.whyCompare("g1_books", null, ticked.sales, periods, W.readState({ books, portal }), ticked.items).notes.join(), /seem to have these supplies/);
  const r = run(plain(), W.readState({ books, portal, prevKeep: { by: "A", at: "2026-12-23T00:00:00.000Z" } }));
  for (const k of ["g1_books", "g3_books"]) assert.deepEqual(round(r.cmp[k].total), Z, k);
  for (const k of ["oDiff", "o9Diff"]) assert.deepEqual(round(r.out[k].h), Z, k);
  assert.equal(r.values.get("4A").value.taxable, 50000);
  assert.equal(r.out.oPrevKept.h.taxable, 4000);
});

test("table 11 more than table 10: added back", () => {
  const r = run(plain(), W.readState({ books: { "2025-04": { sales: h(53000, 3180) } }, portal: prevR9(0, 0, 2000, 120) }));
  for (const k of ["g1_books", "g3_books"]) assert.deepEqual(round(r.cmp[k].total), Z, k);
  assert.equal(r.values.get("4A").value.taxable, 52000);
});

test("some of it found by document: only the rest is reduced, never twice", () => {
  const s = setup();
  // Found: 3,500 late and -300 amended = 3,200; last year's GSTR-9 says 4,200
  const state = W.readState({ books: own, portal: prevR9(4200, 252) });
  const r = run(s, state);
  assert.deepEqual(round(r.items.rest.h), h(1000, 60));
  assert.equal(r.items.rest.row, "4B");
  assert.equal(r.cmp.g1_books.total.taxable, -1000);
  assert.equal(r.out.oPrevRest.h.taxable, 1000);
  // More found than last year's GSTR-9 says: nothing more to reduce
  assert.equal(W.earlierItems(s.y, s.detail, W.readState({ portal: prevR9(2000, 120) })).rest, null);
});
