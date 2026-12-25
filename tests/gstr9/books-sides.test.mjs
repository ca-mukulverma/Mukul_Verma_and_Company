import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Books from Tally: vouchers Tally does not post (delivery notes), IGST on a
// purchase without the supplier's GSTIN, and corrections kept side by side.
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const ledgers = {
  Sales: { role: "sales" },
  Purchase: { role: "purchase_goods" },
  Expense: { role: "purchase_services" },
  "Out CGST": { role: "out_cgst" },
  "Out SGST": { role: "out_sgst" },
  "Out IGST": { role: "out_igst" },
  "In CGST": { role: "in_cgst" },
  "In SGST": { role: "in_sgst" },
  "In IGST": { role: "in_igst" },
  Cust: { role: "ignore" },
  Supp: { role: "ignore" },
  Bank: { role: "ignore" },
};
const run = (v, decided) => {
  const file = {
    format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
    groups: [{ name: "Sundry Debtors", parent: "" }, { name: "Sundry Creditors", parent: "" }],
    ledgers: [{ name: "Cust", group: "Sundry Debtors" }, { name: "Supp", group: "Sundry Creditors" }],
    voucherTypes: ["Sales", "Purchase", "Journal", "Payment", "Credit Note", "Debit Note", "Delivery Note"].map((n) => ({ name: n, base: n })),
    stockItems: [],
    vouchers: [{ id: "1", d: "2025-10-15", no: "V1", pos: "Madhya Pradesh", ...v }],
  };
  const r = B.workOutBooks([{ id: "s", file, mapping: { ledgers }, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 }, decided ? { "s|1": { ...decided, by: "s", at: "" } } : {});
  return { r, m: r.months["2025-10"], v: r.vouchers[0], s: r.suggestions };
};

test("a delivery note with tax is not a sale, unless staff take it", () => {
  const dn = { vt: "Delivery Note", party: "Cust", l: [["Cust", -1180], ["Sales", 1000], ["Out CGST", 90], ["Out SGST", 90]] };
  let x = run(dn);
  assert.equal(x.m, undefined);
  assert.equal(x.r.leftOut.notPosted, 1);
  assert.equal(x.v.kind, "notposted");
  // Without tax: not in the exempt column either; unmapped ledgers in it don't matter
  x = run({ ...dn, l: [["Branch", -1000], ["Sales", 1000]] });
  assert.equal(x.m, undefined);
  assert.equal(x.r.unmapped.length, 0);
  assert.equal(run(dn, { treat: "sales" }).m.sales.cgst, 90);
  assert.equal(run(dn, { treat: "leave" }).r.leftOut.byStaff, 1);
});

test("voucher types by name alone: an order or a delivery note is not a sale", () => {
  assert.equal(B.baseFromName("Sales Order"), "Sales Order");
  assert.equal(B.baseFromName("Delivery Note Branch"), "Delivery Note");
  assert.equal(B.baseFromName("SALES GOODS"), "Sales");
  assert.equal(B.baseFromName("Reversing Journal"), "Reversing Journal");
  assert.equal(B.baseFromName("Journal"), "Journal");
});

test("IGST on bank charges without a GSTIN is left as IGST", () => {
  const pay = { vt: "Payment", party: "Bank", l: [["Expense", -1000], ["In IGST", -180], ["Bank", 1180]] };
  let x = run(pay);
  assert.equal(x.s.length, 0);
  assert.equal(x.m.itc.igst, 180);
  // The wrong correction accepted before is dropped and flagged
  x = run(pay, { fix: { igst: 0, cgst: 90, sgst: 90 } });
  assert.equal(x.m.itc.igst, 180);
  assert.equal(x.m.itc.cgst, 0);
  assert.ok(x.v.flags.some((f) => /no longer used/.test(f)));
  assert.equal(B.isCorrected(x.v.decided), false);
  // With the supplier's GSTIN in this state it is still suggested
  x = run({ ...pay, pg: "23AABCL1234M1ZQ" });
  assert.deepEqual(x.s[0].proposed, { igst: 0, cgst: 90, sgst: 90 });
  // And CGST + SGST from another state's supplier
  x = run({ vt: "Purchase", party: "Supp", pg: "07AABCL1234M1ZQ", l: [["Supp", 1180], ["Purchase", -1000], ["In CGST", -90], ["In SGST", -90]] });
  assert.deepEqual(x.s[0].proposed, { igst: 180, cgst: 0, sgst: 0 });
});

test("SGST of a purchase posted to output tax: one correction, all of it ITC", () => {
  const j = { vt: "Journal", party: "Supp", l: [["Expense", -4000], ["In CGST", -360], ["Out SGST", -360], ["Supp", 4720]] };
  let x = run(j);
  assert.equal(x.s.length, 1);
  assert.equal(x.s[0].side, "itc");
  assert.equal(x.s[0].move, true);
  assert.deepEqual(x.s[0].proposed, { igst: 0, cgst: 360, sgst: 360 });
  const yes = B.acceptSuggestion(undefined, x.s[0], x.s[0].proposed);
  x = run(j, yes);
  assert.equal(x.m.itc.cgst, 360);
  assert.equal(x.m.itc.sgst, 360);
  assert.equal(x.m.notes, undefined);
  assert.equal(x.s.length, 0);
  // Kept as entered: nothing asked again, books as the ledgers say
  x = run(j, B.keepAsEntered(undefined, { side: "itc", move: true }));
  assert.equal(x.s.length, 0);
  assert.equal(x.m.itc.cgst, 360);
  assert.equal(x.m.notes.sgst, 360);
  // The old one-for-both correction (180 + 180 on each side) is asked again
  x = run(j, { fix: { igst: 0, cgst: 180, sgst: 180 } });
  assert.equal(x.m.itc.cgst, 360);
  assert.equal(x.s.length, 1);
  // IGST of a purchase, all in output tax
  x = run({ vt: "Purchase", party: "Supp", pg: "24AABCL1234M1ZQ", l: [["Supp", 1180], ["Purchase", -1000], ["Out IGST", -180]] });
  assert.deepEqual(x.s.map((s) => [s.side, s.proposed]), [["itc", { igst: 180, cgst: 0, sgst: 0 }]]);
});

test("tax of a sale posted to input tax: taken as output tax", () => {
  const sale = { vt: "Sales", party: "Cust", l: [["Cust", -1180], ["Sales", 1000], ["In CGST", 90], ["In SGST", 90]] };
  let x = run(sale);
  assert.deepEqual(x.s.map((s) => [s.side, s.move, s.proposed]), [["sales", true, { igst: 0, cgst: 90, sgst: 90 }]]);
  x = run(sale, B.acceptSuggestion(undefined, x.s[0], x.s[0].proposed));
  assert.equal(x.m.sales.taxable, 1000);
  assert.equal(x.m.sales.cgst, 90);
  assert.equal(x.m.itc, undefined);
  assert.equal(x.r.rates["2025-10"]["18"].sales.sgst, 90);
  // With a round-off on an expense ledger
  assert.equal(run({ ...sale, l: [["Cust", -1180.01], ...sale.l.slice(1), ["Expense", 0.01]] }).s[0].move, true);
  // A sales return: the note's amounts are positive
  const ret = { vt: "Credit Note", party: "Cust", l: [["Cust", 1180], ["Sales", -1000], ["Out CGST", -90], ["In SGST", -90]] };
  x = run(ret);
  assert.deepEqual(x.s.map((s) => s.proposed), [{ igst: 0, cgst: 90, sgst: 90 }]);
  x = run(ret, B.acceptSuggestion(undefined, x.s[0], x.s[0].proposed));
  assert.equal(x.m.notes.cgst, 90);
  assert.equal(x.m.notes.sgst, 90);
  assert.equal(x.m.itc, undefined);
});

test("not a wrong ledger: a customer's scheme credit note, output credited against ITC", () => {
  let x = run({ vt: "Credit Note", party: "Cust", l: [["Cust", 1180], ["Expense", -1000], ["Out CGST", -90], ["Out SGST", -90]] });
  assert.equal(x.s.length, 0);
  assert.equal(x.m.notes.cgst, 90);
  x = run({ vt: "Journal", party: "Supp", l: [["Expense", -1000], ["Supp", 1000], ["In CGST", -90], ["In SGST", -90], ["Out CGST", 90], ["Out SGST", 90]] });
  assert.equal(x.s.length, 0);
});

test("a correction saved earlier on a one-sided voucher still counts", () => {
  const p = { vt: "Purchase", party: "Supp", pg: "23AABCL1234M1ZQ", l: [["Supp", 1180], ["Purchase", -1000], ["In CGST", -20], ["In SGST", -160]] };
  assert.equal(run(p, { fix: { igst: 0, cgst: 90, sgst: 90 } }).m.itc.cgst, 90);
  assert.equal(run(p, { rejected: true }).s.length, 0);
  const x = run(p);
  assert.equal(run(p, B.acceptSuggestion(undefined, x.s[0], x.s[0].proposed)).m.itc.sgst, 90);
});
