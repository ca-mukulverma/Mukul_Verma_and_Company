import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// RCM in GSTR-9 / 9C: RCM output (the liability, with its taxable value) and
// RCM input (the ITC on it) kept apart in the books, the returns, the
// differences and the GSTR 9 summary. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0, sgst = cgst, igst = 0) => ({ taxable, igst, cgst, sgst, cess: 0 });
const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA2304250000001", filedAt: `${month}-11` });

const sales = (month) => ({
  ...base(month),
  form: "GSTR1",
  source: "PDF",
  rows: { b2b: h(100000, 9000), b2c: Z, amendments: Z, creditNotes: Z, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true,
  hasAmendments: false,
  unbalanced: false,
});
// Every month: RCM of ₹10,000 at 5% (GTA) in 3.1(d), ITC of it in 4A(3);
// other ITC of 4,000 + 4,000
const r3b = (month) => ({
  ...base(month),
  form: "GSTR3B",
  source: "PDF",
  outward: h(100000, 9000),
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: h(10000, 250),
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: h(0, 250), isd: Z, other: h(0, 4000), reversedRules: Z, reversedOthers: Z, net: h(0, 4250), ineligible: Z },
  unread: [],
});

const months = G.yearMonths(2025);
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read });
const docs = months.flatMap((m) => [doc(sales(m)), doc(r3b(m))]);

test("Tally: an RCM voucher's liability takes its taxable value; its input tax is ITC on RCM, not ITC", () => {
  const file = {
    format: "mvc-tally-books",
    version: 1,
    company: "Client Co",
    readAt: "",
    from: "2025-04-01",
    to: "2026-03-31",
    groups: [],
    ledgers: [],
    voucherTypes: [
      { name: "Journal", base: "Journal" },
      { name: "Purchase", base: "Purchase" },
    ],
    stockItems: [],
    vouchers: [
      // Freight with RCM in the same voucher
      { id: "1", d: "2025-04-10", vt: "Purchase", no: "P1", party: "Transporter", l: [["Freight", -10000], ["Input CGST", -250], ["Input SGST", -250], ["Transporter", 10000], ["RCM CGST Payable", 250], ["RCM SGST Payable", 250]] },
      // A regular purchase
      { id: "2", d: "2025-04-11", vt: "Purchase", no: "P2", party: "Supplier", l: [["Purchases", -1000], ["Input CGST", -90], ["Input SGST", -90], ["Supplier", 1180]] },
    ],
  };
  const mapping = {
    by: "t",
    at: "",
    source: "staff",
    ledgers: {
      Freight: { role: "purchase_services" },
      Purchases: { role: "purchase_goods" },
      "Input CGST": { role: "in_cgst" },
      "Input SGST": { role: "in_sgst" },
      "RCM CGST Payable": { role: "rcm_cgst", rate: 5 },
      "RCM SGST Payable": { role: "rcm_sgst", rate: 5 },
      Transporter: { role: "ignore" },
      Supplier: { role: "ignore" },
    },
  };
  const res = B.workOutBooks([{ file, mapping, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });
  const apr = res.months["2025-04"];
  assert.deepEqual(apr.rcmOut, { taxable: 10000, igst: 0, cgst: 250, sgst: 250, cess: 0 }, "taxable value from the expense line");
  assert.deepEqual(apr.rcmIn, { taxable: 0, igst: 0, cgst: 250, sgst: 250, cess: 0 });
  assert.equal(apr.itc.cgst, 90, "only the regular purchase's ITC");
  assert.equal(res.itcByType.is.cgst, 0, "ITC on RCM is not 6B input services");
  const p1 = res.vouchers.find((v) => v.no === "P1");
  assert.equal(p1.kind, "rcm");
  assert.equal(p1.itc, undefined);
  assert.equal(p1.rcm.taxable, 10000);
  assert.deepEqual(p1.flags, []);
});

test("RCM output and input apart: books from the returns, differences, GSTR 9 summary and checks", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);

  // Books from the returns: RCM output with its taxable value, RCM input apart
  const fromReturns = W.booksFromReturns(periods);
  assert.deepEqual(fromReturns["2025-04"].rcmOut, h(10000, 250));
  assert.deepEqual(fromReturns["2025-04"].rcmIn, h(0, 250));
  assert.equal(fromReturns["2025-04"].itc.cgst, 4000, "ITC other than RCM");

  // Books: April has RCM of 8,000 only, its ITC 200
  const state = W.emptyState();
  for (const m of months) state.books[m] = { ...fromReturns[m] };
  state.books["2025-04"] = { ...fromReturns["2025-04"], rcmOut: h(8000, 200), rcmIn: h(0, 200) };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const get = (code) => values.get(code).value;
  assert.equal(get("4G").taxable, 120000);
  assert.equal(get("4G").central, 3000);
  assert.equal(get("6D").central, 3000);

  const books = W.booksYear(state, months);
  assert.equal(books.total.rcmOut.taxable, 118000);
  assert.equal(books.total.rcmIn.cgst, 2950);
  assert.equal(books.total.itc.cgst, 48000);

  // Month-wise differences: two RCM sections; input without taxable value
  const cmp = W.comparisons(periods, state);
  const out = cmp.find((c) => c.title.startsWith("RCM output"));
  const inp = cmp.find((c) => c.title.startsWith("RCM input"));
  assert.ok(out && inp);
  assert.notEqual(out.taxable, false);
  assert.equal(inp.taxable, false);
  const outDiff = out.lines.find((l) => l.key === "rcm_diff");
  assert.equal(outDiff.values[0].taxable, 2000);
  assert.equal(outDiff.values[0].cgst, 50);
  assert.equal(outDiff.total.taxable, 2000);
  const inDiff = inp.lines.find((l) => l.key === "rcmIn_diff");
  assert.equal(inDiff.values[0].cgst, 50);
  assert.equal(inp.lines.find((l) => l.key === "rcm_gap3b").total.cgst, 0, "3B: RCM paid = ITC on RCM");
  // ITC other than RCM matches: RCM input is not in it
  const itcDiff = cmp.find((c) => c.title.startsWith("ITC other than RCM")).lines.find((l) => l.key === "itc3b_books");
  assert.equal(itcDiff.total.cgst, 0);

  // GSTR 9 summary: input other than RCM; RCM output with taxable value; RCM input
  const sections = W.baseWorking(values, year, books, state);
  const line = (key) => sections.flatMap((s) => s.lines).find((l) => l.key === key);
  assert.equal(line("iRcm").h.cgst, 3000);
  assert.equal(line("iDiff").h.cgst, 0, "ITC other than RCM: returns = books");
  const rcmOut = sections.find((s) => s.title.startsWith("RCM output"));
  const rcmIn = sections.find((s) => s.title.startsWith("RCM input"));
  assert.equal(rcmOut.taxable, true);
  assert.equal(rcmIn.taxable, false);
  assert.equal(line("r3b").h.taxable, 120000);
  assert.equal(line("rDiff").h.taxable, 2000);
  assert.equal(line("rDiff").h.cgst, 50);
  assert.equal(line("r4gDiff").h.taxable, 2000);
  assert.equal(line("ri3b").h.cgst, 3000);
  assert.equal(line("rItc").h.cgst, 3000);
  assert.equal(line("riDiff").h.cgst, 50);
  assert.equal(line("riGap").h.cgst, 0);

  const checks = W.gstr9Checks(values, year, books);
  assert.ok(checks.some((c) => /^RCM output: GSTR-3B 3\.1\(d\) has taxable value ₹1,20,000\.00/.test(c.text)));
  assert.ok(checks.some((c) => /^RCM input: GSTR-3B 4A\(2\) \+ 4A\(3\)/.test(c.text)));
  assert.ok(!checks.some((c) => /ITC on RCM \(6C \+ 6D \+ 6F\)/.test(c.text)), "4G tax = 6C + 6D + 6F");
});

test("books saved before the split: their RCM is read as RCM output", () => {
  const state = W.readState({ books: { "2025-04": { rcm: h(0, 250), itc: h(0, 4000) } }, booksYear: { rcm: h(0, 9) }, overrides: {}, notes: {} });
  assert.deepEqual(state.books["2025-04"].rcmOut, h(0, 250));
  assert.equal(state.books["2025-04"].rcm, undefined);
  assert.equal(state.books["2025-04"].rcmIn, undefined);
  assert.deepEqual(state.booksYear.rcmOut, h(0, 9));
});
