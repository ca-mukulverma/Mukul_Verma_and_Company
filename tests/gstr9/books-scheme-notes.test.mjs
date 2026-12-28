import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Books from Tally: scheme / discount / credit note ledgers posted with GST
// in some entries and without in others (docs/GSTR9.md §7.5)
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const base = {
  "SALES@18%": { role: "sales", rate: 18 },
  PURCHASE: { role: "purchase_goods" },
  CGST: { role: "out_cgst", rate: 18 },
  SGST: { role: "out_sgst", rate: 18 },
  "CGST IN": { role: "in_cgst" },
  "SGST IN": { role: "in_sgst" },
  Cust: { role: "ignore" },
  Supp: { role: "ignore" },
  Payable: { role: "ignore" },
  "ROUND OFF": { role: "ignore" },
};
const IF = { role: "sales_if_gst" };
const fileOf = (vouchers) => ({
  format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
  groups: [{ name: "Sundry Debtors", parent: "" }, { name: "Sundry Creditors", parent: "" }, { name: "Indirect Expenses", parent: "" }],
  ledgers: [{ name: "Cust", group: "Sundry Debtors" }, { name: "Supp", group: "Sundry Creditors" }, { name: "SCHEME", group: "Indirect Expenses" }, { name: "RTS Q1", group: "Indirect Expenses" }],
  voucherTypes: ["Sales", "Purchase", "Journal", "Credit Note", "Debit Note"].map((n) => ({ name: n, base: n })),
  stockItems: [],
  vouchers: vouchers.map((v, i) => ({ id: `${i}`, d: "2025-08-15", no: `V${i}`, vt: "Credit Note", party: "Cust", pos: "Madhya Pradesh", ...v })),
});
const run = (vouchers, scheme, review = {}) => B.workOutBooks([{ id: "s", file: fileOf(vouchers), mapping: { ledgers: { ...base, ...scheme } }, filter: { kind: "all" } }], { gstin: "23AAFFC2640H1ZX", fy: 2025 }, review);
const notes = (r) => r.months["2025-08"]?.notes ?? { taxable: 0, cgst: 0, sgst: 0 };

const withGst = { l: [["Cust", 1180], ["SCHEME", -1000], ["CGST", -90], ["SGST", -90]] };
const without = { l: [["Cust", 500], ["SCHEME", -500]] };
const journal = { vt: "Journal", party: undefined, l: [["SCHEME", 300], ["Payable", -300]] };

test("a scheme ledger with GST in some entries: only those are in the notes", () => {
  const r = run([withGst, without, journal], { SCHEME: IF });
  assert.equal(notes(r).taxable, 1000);
  assert.equal(notes(r).cgst, 90);
  assert.ok(!r.months["2025-08"].exempt);
  assert.equal(r.leftOut.noGst, 2);
  assert.deepEqual(r.vouchers.map((v) => v.kind), ["note", "nogst", "nogst"]);
  assert.deepEqual(r.vouchers.map((v) => v.noGst), [undefined, -500, 300]);
  assert.equal(r.partGst.length, 0);
});

test("mapped one way for all, it is found, whichever way", () => {
  for (const was of [{ role: "sales", rate: 18 }, { role: "ignore" }]) {
    const r = run([withGst, without, journal], { SCHEME: was });
    assert.deepEqual(r.partGst.map((p) => [p.ledger, p.role, p.withGst, p.withGstAmount, p.without, p.withoutAmount]), [["SCHEME", was.role, 1, 1000, 2, 800]]);
  }
});

test("lines with and without GST in one voucher: those the tax is on", () => {
  const v = { l: [["Cust", 1930], ["SCHEME", -1000], ["RTS Q1", -750], ["CGST", -90], ["SGST", -90]] };
  const r = run([v], { SCHEME: IF, "RTS Q1": IF });
  assert.equal(notes(r).taxable, 1000);
  assert.equal(r.vouchers[0].noGst, -750);
  // Only the ledger the tax is on is pointed out
  assert.deepEqual(run([v], { SCHEME: { role: "ignore" }, "RTS Q1": { role: "ignore" } }).partGst.map((p) => p.ledger), ["SCHEME"]);
});

test("mapped as sales, with both kinds of lines in one voucher: found", () => {
  const S = { role: "sales", rate: 18 };
  const two = { l: [["Cust", 1930], ["SCHEME", -1000], ["RTS Q1", -750], ["CGST", -90], ["SGST", -90]] };
  assert.deepEqual(run([two], { SCHEME: S, "RTS Q1": S }).partGst.map((p) => p.ledger), ["RTS Q1"]);
  const one = { l: [["Cust", 1680], ["SCHEME", -1500], ["CGST", -90], ["SGST", -90]] };
  assert.deepEqual(run([one], { SCHEME: S }).partGst.map((p) => p.ledger), ["SCHEME"]);
  // After the fix the value is right
  assert.equal(notes(run([two], { SCHEME: S, "RTS Q1": IF })).taxable, 1000);
});

test("one line for both parts: the value from the tax, flagged", () => {
  const r = run([{ l: [["Cust", 1680], ["SCHEME", -1500], ["CGST", -90], ["SGST", -90]] }], { SCHEME: IF });
  assert.equal(notes(r).taxable, 1000);
  assert.equal(r.vouchers[0].noGst, -500);
  assert.match(r.vouchers[0].flags.join(), /GST is on 1000.00 only/);
});

test("a discount on a sales bill: in the value only when tax was reduced", () => {
  const after = { vt: "Sales", l: [["Cust", -1062], ["SALES@18%", 1000], ["SCHEME", -100], ["CGST", 81], ["SGST", 81]] };
  const later = { vt: "Sales", l: [["Cust", -1080], ["SALES@18%", 1000], ["SCHEME", -100], ["CGST", 90], ["SGST", 90]] };
  assert.equal(run([after], { SCHEME: IF }).months["2025-08"].sales.taxable, 900);
  assert.equal(run([later], { SCHEME: IF }).months["2025-08"].sales.taxable, 1000);
});

test("CGST and SGST unequal: the whole value is kept", () => {
  const r = run([{ l: [["Cust", 1180], ["SCHEME", -1000], ["CGST", -180]] }], { SCHEME: IF });
  assert.equal(notes(r).taxable, 1000);
  assert.equal(r.suggestions.length, 1);
});

test("on a purchase it does not make a sale, and ITC is untouched", () => {
  const r = run([{ vt: "Purchase", party: "Supp", l: [["Supp", 1080], ["PURCHASE", -1000], ["SCHEME", 100], ["CGST IN", -90], ["SGST IN", -90]] }], { SCHEME: IF });
  assert.equal(r.months["2025-08"].itc.cgst, 90);
  assert.ok(!r.months["2025-08"].sales);
  assert.equal(r.vouchers[0].kind, "purchase");
});

test("staff can take an entry without GST", () => {
  const r = run([without], { SCHEME: IF }, { "s|0": { treat: "note", by: "s", at: "" } });
  assert.equal(r.months["2025-08"].exempt, -500);
  assert.equal(r.leftOut.noGst, 0);
});

test("ordinary sales, parties and round off are not pointed out", () => {
  const sale = { vt: "Sales", l: [["Cust", -1180.4], ["SALES@18%", 1000], ["CGST", 90], ["SGST", 90], ["ROUND OFF", 0.4]] };
  const untaxed = { vt: "Sales", l: [["Cust", -200], ["SALES@18%", 200]] };
  assert.deepEqual(run([sale, untaxed], {}).partGst, []);
});

test("Claude's answer is corrected on reading", () => {
  const { mapping, warnings } = B.readClaudeAnswer(JSON.stringify({ ledgers: { ...base, SCHEME: { role: "ignore" }, "RTS Q1": { role: "ignore" } } }), fileOf([withGst, without]), "x");
  assert.equal(mapping.ledgers.SCHEME.role, "sales_if_gst");
  assert.equal(mapping.ledgers["RTS Q1"].role, "ignore");
  assert.match(warnings.join(), /SCHEME: Claude said Not for GST/);
});

test("long notes from Claude are kept, and cut only when very long", () => {
  const read = (n) => B.readClaudeAnswer(JSON.stringify({ ledgers: base, notes: "x".repeat(n) }), fileOf([withGst]), "x").mapping.notes.length;
  assert.equal(read(9000), 9000);
  assert.equal(read(50000), B.MAX_MAPPING_NOTES);
});

test("a journal debiting the scheme and crediting output tax increases the output tax", () => {
  const up = { vt: "Journal", party: "Cust", l: [["SCHEME", -11000], ["Cust", 9020], ["CGST", 990], ["SGST", 990]] };
  const down = { ...up, l: up.l.map(([n, a]) => [n, -a]) };
  const noRates = { CGST: { role: "out_cgst" }, SGST: { role: "out_sgst" } };
  for (const map of [{ SCHEME: IF }, { SCHEME: { role: "sales" } }, { SCHEME: { role: "sales", rate: 18 } }, { SCHEME: IF, ...noRates }]) {
    let r = run([up], map);
    const m = r.months["2025-08"];
    assert.equal(r.vouchers[0].kind, "sales");
    assert.deepEqual([m.sales.taxable, m.sales.cgst, m.sales.sgst], [11000, 990, 990]);
    assert.equal(m.notes, undefined);
    assert.equal(r.rates["2025-08"]["18"].sales.cgst, 990);
    assert.equal(r.vouchers[0].flags.length, 1);
    assert.equal(r.suggestions.length, 0);
    r = run([down], map);
    assert.deepEqual([notes(r).taxable, notes(r).cgst], [11000, 990]);
  }
  // Staff can still take it as a note, as its ledgers say
  assert.equal(notes(run([up], { SCHEME: IF }, { "s|0": { treat: "note", by: "s", at: "" } })).cgst, -990);
  // An ordinary GST credit note passed by journal is one
  const usual = run([{ ...withGst, vt: "Journal" }], { SCHEME: IF });
  assert.deepEqual([usual.vouchers[0].kind, notes(usual).taxable, notes(usual).cgst], ["note", 1000, 90]);
});
