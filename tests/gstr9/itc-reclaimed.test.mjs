// ITC reversed in one GSTR-3B and taken back in a later one (4D(1)): 6H,
// the differences and the summary
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "jiti";

const root = path.resolve(import.meta.dirname, "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const Y = await jiti.import(path.join(root, "src/lib/gstr9-why.ts"));
const { readGstr3bPdf } = await jiti.import(path.join(root, "src/lib/gst-read/gstr3b.ts"));

const GSTIN = "23AAAAA0000A1Z5";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (tax) => ({ ...Z, cgst: tax, sgst: tax });
const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA1", filedAt: `${month}-20` });
const r3b = (month, other, rev = 0, reclaimed) => ({
  ...base(month), form: "GSTR3B", source: "PDF", outward: Z, zeroRated: Z, nilExempt: Z, rcmInward: Z, nonGst: Z, unread: [],
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other: h(other), reversedRules: Z, reversedOthers: h(rev), net: h(other - rev), ineligible: Z, ...(reclaimed !== undefined && { reclaimed: reclaimed === null ? null : h(reclaimed) }) },
});
const r2b = (month, tax) => ({ ...base(month), form: "GSTR2B", source: "JSON", part: "whole", fileCount: null, partNo: null, available: h(tax), rcm: Z, unavailable: Z, rejected: Z });

// April to July of a party: May's reversal is taken back in July
const working = (july, twoB = true) => {
  let n = 0;
  const reads = G.yearMonths(2025).flatMap((m) => {
    const [itc, rev, b2, back] = { "2025-04": [1239672, 0, 398881.27], "2025-05": [1119097.32, 986643, 1119097.32], "2025-07": july }[m] ?? [1000, 0, 1000];
    return [r3b(m, itc, rev, back), ...(m === "2025-07" && !twoB ? [] : [r2b(m, b2)])];
  });
  const docs = reads.map((read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read }));
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const itc2b = W.year2b(periods, docs);
  const values = W.gstr9Values(year, itc2b, state);
  return { periods, year, state, values, get: (c) => values.get(c).value };
};
const JULY = [1659584.99, 0, 672941.99];

test("4D(1) as read goes in 6H, out of 6B; 6J nil and net ITC unchanged", () => {
  const { get, year, periods } = working([...JULY, 986643]);
  assert.deepEqual(year.reclaims.map((r) => [r.start, r.h.cgst, r.workedOut]), [["2025-07", 986643, false]]);
  const all = 1239672 + 1119097.32 + 1659584.99 + 9000;
  assert.equal(get("6H").central, 986643);
  assert.equal(get("6B-IP").central, Math.round((all - 986643) * 100) / 100);
  assert.equal(get("6J").central, 0);
  assert.equal(get("7H1").central, 986643);
  assert.equal(get("7J").central, Math.round((all - 986643) * 100) / 100);
  assert.equal(periods[3].rows.itc_net.cgst, 1659584.99);
});

test("4D(1) nil or not read: worked out from the 2B and the earlier reversal", () => {
  for (const back of [undefined, null, 0]) {
    const { year, get, values } = working([...JULY, back]);
    assert.deepEqual(year.reclaims.map((r) => [r.start, r.h.cgst, r.workedOut]), [["2025-07", 986643, true]]);
    assert.equal(get("6H").state, 986643);
    const texts = W.gstr9Checks(values, year, null).map((c) => c.text).join("\n");
    assert.match(texts, /Jul 2025: ITC reversed in an earlier GSTR-3B is taken back/);
    assert.match(texts, /more than the GSTR-2Bs of the year by CGST ₹8,40,790\.73/);
  }
  // No 2B that month and nothing but the reversal claimed
  assert.equal(working([986643, 0, 0], false).get("6H").central, 986643);
});

test("ITC above the 2B that is not the reversal is not a reclaim", () => {
  for (const july of [[1659000, 0, 672941.99], [672941.99, 0, 672941.99]]) {
    const { get, year, periods, state, values } = working(july);
    assert.equal(year.reclaims.length, 0);
    assert.equal(get("6H").central, 0);
    assert.ok(!W.comparisons(periods, state).flatMap((c) => c.lines).some((l) => /recl|revNet/i.test(l.key)));
    assert.ok(!W.baseWorking(values, year, W.booksYear(state, []), state).flatMap((s) => s.lines).some((l) => l.key === "iReclaimed"));
  }
  // Without its 2B the month's ITC can't be told apart
  assert.equal(working(JULY, false).year.reclaims.length, 0);
});

test("a reversal is taken back once", () => {
  const { periods } = working([...JULY, 986643]);
  assert.deepEqual(periods.filter((p) => p.rows.itc_recl).map((p) => p.start), ["2025-07"]);
});

test("differences and summary show the reclaim", () => {
  const { periods, state, year, values } = working(JULY);
  state.books = { "2025-05": { itc: h(132454.32) }, "2025-07": { itc: h(672941.99) } };
  const cmp = W.comparisons(periods, state);
  const rev = cmp.find((c) => c.title.startsWith("ITC reversed"));
  const line = (k) => rev.lines.find((l) => l.key === k);
  assert.equal(line("rev3b").total.cgst, 986643);
  assert.equal(line("recl3b").values[3].cgst, 986643);
  assert.equal(line("revNet3b").values[1].cgst, 986643);
  assert.equal(line("revNet3b").values[3].cgst, -986643);
  assert.equal(line("revNet3b").total.cgst, 0);
  const itc = cmp.find((c) => c.title.startsWith("ITC other"));
  assert.equal(itc.lines.find((l) => l.key === "itcReclIn").total.cgst, 986643);
  const of = (k) => itc.lines.find((l) => l.key === k);
  // The reversal and the reclaim are off before comparing; as filed below
  assert.equal(of("itc3b_2b").values[3].cgst, 0);
  assert.equal(of("itc3b_books").values[1].cgst, 0);
  assert.equal(of("itc3b_books").values[3].cgst, 0);
  assert.equal(of("itcFiled_2b").values[3].cgst, 986643);
  assert.equal(of("itcFiled_2b").total.cgst, 840790.73);
  assert.equal(of("itc3b_2b").total.cgst, -145852.27);
  const own = Y.whyCompare("itc3b_2b", 3, itc, periods, state, null);
  assert.equal(own.steps[0].key, "itcOwn3b");
  assert.equal(own.steps[0].parts.at(-1).h.cgst, 986643);
  assert.equal(Y.whyCompare("itcFiled_2b", 3, itc, periods, state, null).steps[0].key, "itc3b");
  const notes = W.itcRowNotes(periods, state);
  assert.match(notes["7H1"], /May 2025 CGST ₹9,86,643\.00/);
  assert.match(notes["6H"], /Jul 2025 CGST ₹9,86,643\.00/);
  const why = Y.whyCompare("rev_diff", null, rev, periods, state, null);
  if (why) assert.equal(why.steps[0].key, "revNet3b");
  assert.match(Y.whyCompare("itc3b_books", 3, itc, periods, state, null).notes.join(), /Jul 2025's GSTR-3B takes back/);
  const sum = W.baseWorking(values, year, W.booksYear(state, G.yearMonths(2025)), state).flatMap((s) => s.lines);
  const at = (k) => sum.find((l) => l.key === k).h.cgst;
  assert.equal(at("iReclaimed"), 986643);
  assert.equal(at("i4b"), 986643);
  assert.equal(at("iRevNet"), 0);
  // The books compare the same through 3B's net ITC and through 6B
  assert.equal(at("i6bDiff"), at("iDiffOwn"));
  assert.equal(at("i6bFiled"), at("iDiff"));
});

test("books taken from the returns have the reversal net of the reclaim", () => {
  const b = W.booksFromReturns(working(JULY).periods);
  assert.equal(b["2025-05"].itcReversed.cgst, 986643);
  assert.equal(b["2025-07"].itcReversed.cgst, -986643);
});

const pdf = (d1) => [
  "Form GSTR-3B", "Year 2025-26", "Period July", `1. GSTIN of the supplier ${GSTIN}`,
  ...["(a) Outward taxable supplies (other than zero rated, nil rated and exempted)", "(b) Outward taxable supplies (zero rated)", "(c ) Other outward supplies", "(d) Inward supplies (liable to reverse charge)", "(e) Non-GST outward supplies"].map((l) => `${l} 0.00 0.00 0.00 0.00 0.00`),
  "4. Eligible ITC",
  ...["(1) Import of goods", "(2) Import of services", "(3) Inward supplies liable to reverse charge", "(4) Inward supplies from ISD"].map((l) => `${l} 0.00 0.00 0.00 0.00`),
  "(5) All other ITC 0.00 1659584.99 1659584.99 0.00",
  "(1) As per rules 38,42 & 43 of CGST Rules 0.00 0.00 0.00 0.00", "(2) Others 0.00 0.00 0.00 0.00",
  "C. Net ITC available (A-B) 0.00 1659584.99 1659584.99 0.00", "(D) Other Details 0.00 986643.00 986643.00 0.00",
  ...d1,
  "(2) Ineligible ITC under section 16(4) & ITC restricted due to PoS rules 0.00 5.00 5.00 0.00",
];
test("4D(1) is read from the GSTR-3B PDF", () => {
  const one = readGstr3bPdf(pdf(["(1) ITC reclaimed which was reversed under Table 4(B)(2) in earlier tax period 0.00 986643.00 986643.00 0.00"]));
  assert.equal(one.itc.reclaimed.cgst, 986643);
  assert.equal(one.itc.ineligible.cgst, 5);
  assert.deepEqual(one.unread, []);
  const wrapped = readGstr3bPdf(pdf(["(1) ITC reclaimed which was reversed under Table 4(B)(2) in", "0.00 986643.00 986643.00 0.00", "earlier tax period"]));
  assert.equal(wrapped.itc.reclaimed.cgst, 986643);
  // No figures of its own: not the next row's
  assert.equal(readGstr3bPdf(pdf(["(1) ITC reclaimed which was reversed"])).itc.reclaimed, null);
  assert.equal(readGstr3bPdf(pdf([])).itc.reclaimed, null);
});
