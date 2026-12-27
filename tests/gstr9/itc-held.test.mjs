import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Journals crediting input tax: a reversal of ITC only where the entry shows
// why; an old balance or set-off being closed is held for staff

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const roles = {
  "Input IGST": "in_igst", "Input CGST": "in_cgst", "Input SGST": "in_sgst", "Output IGST": "out_igst",
  Cement: "purchase_goods", "GST Matching to Portal": "ignore", "Goods Service Tax": "ignore",
  "ITC Written Off": "ignore", "Sundry Balances W/off": "ignore", "Round Off": "ignore", Supplier: "ignore",
};
const mapping = { by: "t", at: "", source: "staff", ledgers: Object.fromEntries(Object.entries(roles).map(([k, role]) => [k, { role }])) };
const work = (l, treat, vt = "Journal", more) => {
  const file = {
    format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
    groups: [{ name: "Office Exp", parent: "Indirect Expenses" }, { name: "Cement Suppliers", parent: "Sundry Creditors" }],
    ledgers: [
      { name: "GST Matching to Portal", group: "Indirect Expenses" },
      { name: "Goods Service Tax", group: "Duties & Taxes" },
      { name: "Sundry Balances W/off", group: "Office Exp" },
      { name: "Round Off", group: "Indirect Expenses" },
      { name: "Supplier", group: "Cement Suppliers" },
    ],
    voucherTypes: [{ name: "Journal", base: "Journal" }, { name: "Debit Note", base: "Debit Note" }],
    stockItems: [],
    vouchers: [{ id: "1", d: "2026-03-31", vt, no: "828", l }],
  };
  const review = treat || more ? { "f|1": { ...(treat && { treat }), ...more, by: "s", at: "" } } : {};
  const res = B.workOutBooks([{ id: "f", file, mapping, filter: { kind: "all" } }], { gstin: "23AAFFC2640H1ZX", fy: 2025 }, review);
  return { res, v: res.vouchers[0], m: res.months["2026-03"] };
};
const closing = [["Input IGST", 1000], ["GST Matching to Portal", -1000]];

test("input tax closed against a GST matching or tax ledger is held, in no figure", () => {
  for (const l of [closing, [["Input IGST", 1000], ["Goods Service Tax", -1000]], [["Input IGST", 1000], ["Not mapped", -1000]], [["Input IGST", 1000], ["Goods Service Tax", -999], ["Round Off", -1]]]) {
    const { res, v, m } = work(l);
    assert.equal(v.kind, "held");
    assert.equal(v.held.igst, -1000);
    assert.equal(v.itc, undefined);
    assert.equal(m?.itc, undefined);
    assert.equal(m?.itcReversed, undefined);
    assert.equal(res.itcByType.ip.igst, 0);
    assert.equal(res.leftOut.held, 1);
  }
});

test("staff take a held journal as ITC reversed, or leave it out", () => {
  const yes = work(closing, "include");
  assert.equal(yes.m.itc.igst, -1000);
  assert.equal(yes.m.itcReversed.igst, 1000);
  assert.equal(yes.res.leftOut.held, 0);
  const no = work(closing, "leave");
  assert.equal(no.v.kind, "left");
  assert.equal(no.m?.itc, undefined);
});

test("against a supplier, a purchase or an expense it is still a reversal", () => {
  for (const against of ["Supplier", "Cement", "Sundry Balances W/off"]) {
    const { v, m } = work([["Input CGST", 50], ["Input SGST", 50], [against, -100]]);
    assert.equal(v.reversal.cgst, 50, against);
    assert.equal(m.itc.sgst, -50, against);
  }
});

test("set-offs, ITC taken by journal and debit notes are as before", () => {
  assert.equal(work([["Output IGST", -1000], ["Input IGST", 1000]]).v.kind, "setoff");
  assert.equal(work([["Input IGST", -1000], ["Supplier", 1000]]).m.itc.igst, 1000);
  assert.equal(work(closing, undefined, "Debit Note").m.itc.igst, -1000);
});

test("output tax without a sale, or ITC without a purchase or party, is held too", () => {
  const out = work([["GST Matching to Portal", -1000], ["Output IGST", 1000]]);
  assert.equal(out.v.kind, "held");
  assert.equal(out.v.heldAs, "output");
  assert.equal(out.v.held.igst, 1000);
  assert.equal(out.m?.sales, undefined);
  const itc = work([["Input IGST", -1000], ["Goods Service Tax", 1000]]);
  assert.equal(itc.v.heldAs, "itc");
  assert.equal(itc.m?.itc, undefined);
  // Between the tax ledgers alone: RCM, or a wrong entry
  const both = [["Input IGST", -1000], ["Output IGST", 1000]];
  assert.equal(work(both).v.kind, "held");
  assert.equal(work(both, "rcm").m.rcmOut.igst, 1000);
  assert.equal(work(both, "rcm").m.rcmIn.igst, 1000);
  assert.equal(work(both, "rcm").m.sales, undefined);
  assert.equal(work([["Goods Service Tax", -1000], ["Output IGST", 1000]], "include").m.sales.igst, 1000);
});

test("ITC with its expense, asset or supplier in the journal is taken", () => {
  assert.equal(work([["Sundry Balances W/off", -500], ["Input IGST", -90], ["Bank", 590]]).m.itc.igst, 90);
  assert.equal(work([["Cement", -500], ["Input IGST", -90], ["Bank", 590]]).m.itc.igst, 90);
});

test("a reversal posted to CGST alone is suggested half and half, the total kept", () => {
  const l = [["Input CGST", 360], ["Supplier", -360]];
  const { res, m } = work(l);
  assert.equal(m.itcReversed.cgst, 360, "as entered until staff accept");
  assert.equal(res.suggestions.length, 1);
  const [s] = res.suggestions;
  assert.equal(s.side, "itc");
  assert.deepEqual(s.proposed, { igst: 0, cgst: -180, sgst: -180 });
  const yes = work(l, undefined, "Journal", B.acceptSuggestion(undefined, s, s.proposed));
  assert.equal(yes.res.suggestions.length, 0);
  assert.equal(yes.m.itcReversed.cgst, 180);
  assert.equal(yes.m.itcReversed.sgst, 180);
  assert.equal(yes.m.itc.cgst, -180);
  const no = work(l, undefined, "Journal", B.keepAsEntered(undefined, s));
  assert.equal(no.res.suggestions.length, 0);
  assert.equal(no.m.itcReversed.cgst, 360);
  // The same in a debit note; equal heads and IGST are not asked
  assert.equal(work(l, undefined, "Debit Note").res.suggestions.length, 1);
  assert.equal(work([["Input CGST", 50], ["Input SGST", 50], ["Supplier", -100]]).res.suggestions.length, 0);
  assert.equal(work([["Input IGST", 100], ["Supplier", -100]]).res.suggestions.length, 0);
});
