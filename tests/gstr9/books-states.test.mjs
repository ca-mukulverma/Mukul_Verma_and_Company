import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// One Tally company for several GSTINs, with one GSTIN on every voucher: the
// books of each GSTIN by state ledgers, and the 9C of the firm added up.
// Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const S = await jiti.import(path.join(root, "src/lib/gstr9-states.ts"));
const F = await jiti.import(path.join(root, "src/lib/gstr9-firm.ts"));

const MP = "23AAAAA0000A1Z5";
const GJ = "24AAAAA0000A1Z3";
const UP = "09AAAAA0000A1ZF";
const roles = {
  "SALE GST@18%": { role: "sales", rate: 18 },
  "SALE GST@18% (U.P)": { role: "sales", rate: 18 },
  "SALES IGST@18% (GJ)": { role: "sales", rate: 18 },
  "PURCHASE GST@18%": { role: "purchase_goods" },
  "PURCHASE GST@18% GJ": { role: "purchase_goods" },
  "PURCHASE INTERNAL": { role: "purchase_goods" },
  "OUTPUT CGST@9%": { role: "out_cgst", rate: 18 },
  "OUTPUT SGST@9%": { role: "out_sgst", rate: 18 },
  "OUTPUT CGST@9% (U.P)": { role: "out_cgst", rate: 18 },
  "OUTPUT SGST@9% (U.P)": { role: "out_sgst", rate: 18 },
  "OUTPUT IGST@18% GJ": { role: "out_igst", rate: 18 },
  "INPUT IGST@18%": { role: "in_igst" },
  "INPUT IGST@18% (U.P)": { role: "in_igst" },
  "INPUT IGST@18% GJ": { role: "in_igst" },
  "Acme Lifts Gujarat": { role: "ignore" },
  "Acme Lifts (UP)": { role: "ignore" },
  Cust: { role: "ignore" },
  Supp: { role: "ignore" },
};
const v = (id, vt, l, more = {}) => ({ id, d: "2025-06-01", vt, no: id, cg: MP, l, ...more });
const file = {
  format: "mvc-tally-books",
  version: 1,
  company: "Acme Lifts - (from 1-Apr-25)",
  readAt: "",
  from: "2025-04-01",
  to: "2026-03-31",
  groups: [],
  ledgers: Object.keys(roles).map((name) => ({ name, group: /^(IN|OUT)PUT/.test(name) ? "Duties & Taxes" : /^SALE/.test(name) ? "Sales Accounts" : /^PURCH/.test(name) ? "Purchase Accounts" : "Sundry Debtors" })),
  voucherTypes: ["Sales", "Purchase", "Journal"].map((name) => ({ name, base: name })),
  stockItems: [],
  vouchers: [
    v("MP1", "Sales", [["Cust", -1180], ["SALE GST@18%", 1000], ["OUTPUT CGST@9%", 90], ["OUTPUT SGST@9%", 90]], { party: "Cust", pos: "Madhya Pradesh" }),
    v("UP1", "Sales", [["Cust", -2360], ["SALE GST@18% (U.P)", 2000], ["OUTPUT CGST@9% (U.P)", 180], ["OUTPUT SGST@9% (U.P)", 180]], { party: "Cust", pos: "Uttar Pradesh" }),
    // Gujarat to the firm's UP branch, in both books
    v("GJ1", "Sales", [["Acme Lifts (UP)", -5900], ["SALES IGST@18% (GJ)", 5000], ["OUTPUT IGST@18% GJ", 900]], { party: "Acme Lifts (UP)", pos: "Uttar Pradesh" }),
    v("P1", "Purchase", [["Acme Lifts Gujarat", 5900], ["PURCHASE INTERNAL", -5000], ["INPUT IGST@18% (U.P)", -900]], { party: "Acme Lifts Gujarat" }),
    v("P2", "Purchase", [["Supp", 118], ["PURCHASE INTERNAL", -100], ["INPUT IGST@18% GJ", -18]], { party: "Supp" }),
    v("P3", "Purchase", [["Supp", 1180], ["PURCHASE GST@18% GJ", -1000], ["INPUT IGST@18%", -180]], { party: "Supp", nar: "2B - GJ" }),
  ],
};
const mapping = { ledgers: roles, by: "", at: "", source: "staff" };
const codes = ["09", "23", "24"];
const split = S.suggestSplit(file, codes, "23", mapping);
const books = (gstin, filter) => B.workOutBooks([{ id: "s", file, mapping, filter }], { gstin, fy: 2025 });
const month = (r) => r.months["2025-06"] ?? {};

test("states are read from ledger names; a ledger of several states is shared", () => {
  assert.deepEqual(S.statesInTaxLedgers(file, "23"), ["09", "24"]);
  assert.equal(split.ledgers["OUTPUT CGST@9%"], "23");
  assert.equal(split.ledgers["OUTPUT CGST@9% (U.P)"], "09");
  assert.equal(split.ledgers["OUTPUT IGST@18% GJ"], "24");
  assert.equal(split.ledgers["PURCHASE INTERNAL"], S.SHARED);
  assert.deepEqual(split.branches, ["Acme Lifts Gujarat", "Acme Lifts (UP)"]);
});

test("ledgers with no state are Madhya Pradesh's, whichever GSTIN is open", () => {
  for (const own of codes) assert.equal(S.homeState(file, codes, own), "23");
  // Not registered there: the GSTIN on the vouchers, else the one open
  const gj = { vouchers: [{ cg: GJ }, { cg: GJ }, { cg: UP }] };
  assert.equal(S.homeState(gj, ["09", "24"], "09"), "24");
  assert.equal(S.homeState({ vouchers: [{}] }, ["09", "24"], "09"), "09");
});

test("a split saved with the wrong state is put right by changing it", () => {
  const wrong = S.suggestSplit(file, codes, "09", mapping);
  assert.equal(month(books(UP, wrong)).sales.taxable, 3000);
  const byHand = { ...wrong, ledgers: { ...wrong.ledgers, "INPUT IGST@18%": "24" }, vouchers: { P3: "24" } };
  const right = S.changeHome(byHand, wrong, split);
  assert.equal(right.home, "23");
  assert.equal(right.ledgers["OUTPUT CGST@9%"], "23");
  assert.equal(right.ledgers["OUTPUT CGST@9% (U.P)"], "09");
  assert.equal(right.ledgers["INPUT IGST@18%"], "24");
  assert.deepEqual(right.vouchers, { P3: "24" });
  assert.equal(month(books(UP, right)).sales.taxable, 2000);
  assert.equal(month(books(MP, right)).sales.taxable, 1000);
});

test("each GSTIN has its own state's vouchers, and together they are the whole", () => {
  const [mp, up, gj] = [MP, UP, GJ].map((g) => books(g, split));
  assert.equal(month(mp).sales.taxable, 1000);
  assert.equal(month(up).sales.cgst, 180);
  assert.equal(month(gj).sales.igst, 900);
  assert.equal(month(up).itc.igst, 900);
  const whole = books(MP, { kind: "all" });
  assert.equal(month(mp).sales.taxable + month(up).sales.taxable + month(gj).sales.taxable, month(whole).sales.taxable);
  // Within the state's own GSTIN there is no wrong IGST / CGST suggestion
  assert.equal(up.suggestions.length, 0);
  assert.ok(whole.suggestions.length > 0);
});

test("supplies between the firm's GSTINs are kept apart", () => {
  assert.equal(books(GJ, split).branch.sales.taxable, 5000);
  assert.equal(books(UP, split).branch.itc.igst, 900);
  assert.equal(books(MP, split).branch.sales.taxable, 0);
});

test("a voucher with ledgers of two states goes with its tax until staff say", () => {
  const mp = books(MP, split);
  assert.equal(month(mp).itc.igst, 180);
  assert.deepEqual(mp.stateDoubts.map((d) => d.id), ["P3"]);
  const decided = { ...split, vouchers: { P3: "24" } };
  assert.equal(month(books(MP, decided)).itc, undefined);
  assert.equal(month(books(GJ, decided)).itc.igst, 198);
  assert.equal(books(GJ, decided).stateDoubts.length, 0);
});

test("a tax ledger with no state is told, and its vouchers are in no GSTIN", () => {
  const { "OUTPUT IGST@18% GJ": _tax, "SALES IGST@18% (GJ)": _sales, ...ledgers } = split.ledgers;
  const gj = books(GJ, { ...split, ledgers });
  assert.equal(month(gj).sales, undefined);
  assert.equal(gj.notPlaced[0].ledgers.length, 2);
  assert.ok(gj.stateDoubts.some((d) => d.id === "GJ1" && d.code === null));
});

test("the firm's statement adds the GSTINs up and leaves out branch supplies", () => {
  const firm = (amount, sales, itc, more = {}) => ({ booksIn: true, final: false, final9c: false, values: { "5A": { amount } }, reasons: {}, labels: {}, act: null, audited: null, branch: { sales: { taxable: sales, igst: sales * 0.18, cgst: 0, sgst: 0, cess: 0 }, itc: { taxable: 0, igst: itc, cgst: 0, sgst: 0, cess: 0 } }, ...more });
  const list = [
    { gstin: MP, jobId: "a", firm: firm(1000, 0, 0, { audited: 3100, reasons: { 6: ["Rent"] } }) },
    { gstin: UP, jobId: "b", firm: firm(2000, 0, 900) },
    { gstin: GJ, jobId: "c", firm: firm(5000, 5000, 0) },
  ];
  const s = F.firmStatement({ list });
  assert.equal(s.total.get("5A").value.amount, 8000);
  assert.equal(s.outside, 3000);
  assert.equal(s.difference, 100);
  assert.deepEqual(s.problems, []);
  assert.deepEqual(F.firmReasons(s).reasons["6"], ["Madhya Pradesh: Rent"]);
  assert.equal(F.firmStatement({ list: [...list, { gstin: "27AAAAA0000A1Z0", jobId: null }] }).problems.length, 1);
});

test("a mapping made for another GSTIN: its ignored ledgers are found and mapped", () => {
  const upOnly = { ...mapping, ledgers: Object.fromEntries(Object.entries(roles).map(([k, m]) => [k, /U\.P|PURCH/.test(k) ? m : { role: "ignore" }])) };
  const work = (m) => B.workOutBooks([{ id: "s", file, mapping: m, filter: split }], { gstin: GJ, fy: 2025 });
  const empty = work(upOnly);
  assert.equal(month(empty).sales, undefined);
  const { list } = empty.ignored[0];
  const get = (n) => list.find((l) => l.ledger === n);
  assert.deepEqual(get("OUTPUT IGST@18% GJ"), { ledger: "OUTPUT IGST@18% GJ", code: "24", suggested: { role: "out_igst", rate: 18 } });
  assert.deepEqual(get("INPUT IGST@18% GJ").suggested, { role: "in_igst" });
  // As the same ledger of UP is mapped
  assert.deepEqual(get("SALE GST@18%"), { ledger: "SALE GST@18%", code: "23", suggested: { role: "sales", rate: 18 } });
  assert.equal(get("Cust"), undefined);
  const fixed = work({ ...upOnly, ledgers: { ...upOnly.ledgers, ...Object.fromEntries(list.map((l) => [l.ledger, l.suggested])) } });
  assert.deepEqual(fixed.months, books(GJ, split).months);
  assert.equal(fixed.ignored.length, 0);
  assert.equal(books(GJ, split).ignored.length, 0);
});

test("Tally names of GST ledgers are told by name; payment ledgers stay out", () => {
  const names = { "INPUT CGST (RCM) GJ": { role: "in_cgst" }, "IGST (RCM) PAYABLE GJ": { role: "rcm_igst" }, "OUTPUT CGST @2.5% GJ": { role: "out_cgst", rate: 5 }, "Other Input SGST @9% GJ": { role: "in_sgst" }, "GST Payable GJ": null, "CGST RCM PAYMENT (GJ)": null, "TDS ON SALES  @ 2%": null };
  const f = { ...file, ledgers: Object.keys(names).map((name) => ({ name, group: "Duties & Taxes" })), vouchers: [v("1", "Journal", Object.keys(names).map((n) => [n, 1]))] };
  const got = S.ignoredLedgers(f, split, new Map(Object.keys(names).map((n) => [n.toLowerCase(), { role: "ignore" }])));
  for (const [n, want] of Object.entries(names)) assert.deepEqual(got.find((l) => l.ledger === n)?.suggested ?? null, want, n);
});

test("an answer of Claude for another GSTIN is warned of", () => {
  const answer = (gstin) => JSON.stringify({ gstin, ledgers: roles });
  assert.match(B.readClaudeAnswer(answer(UP), file, "", GJ).warnings.join(), /made for 09/);
  assert.doesNotMatch(B.readClaudeAnswer(answer(GJ), file, "", GJ).warnings.join(), /made for/);
});

test("a company read again takes the split of the firm's other GSTR-9s", () => {
  const src = (company, filter, filterAt) => ({ company, filter, filterAt });
  const later = { ...split, home: "09" };
  const others = [src(file.company, split, "2026-01-01"), src(file.company.toUpperCase(), later, "2026-01-02"), src("Other", { ...split, home: "24" }, "2026-01-03"), src(file.company, { kind: "all" }, "2026-01-04")];
  assert.equal(B.firmSplit(others, file.company), later);
  assert.equal(B.firmSplit([src(file.company, { kind: "gstin" })], file.company), null);
});
