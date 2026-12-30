import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-9C (src/lib/gstr9c.ts): the books against GSTR-9, in the portal's
// tables. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const lib = (f) => jiti.import(path.join(root, "src/lib", f));
const [W, C, T, X, P] = await Promise.all([lib("gstr9-working.ts"), lib("gstr9c.ts"), lib("gstr9-tone.ts"), lib("gstr9-excel.ts"), lib("gstr9c-pdf.ts")]);

const h = (taxable, cgst = 0, igst = 0) => ({ taxable, igst, cgst, sgst: cgst, cess: 0 });
const periods = ["2025-04", "2025-05"].map((m) => ({ key: m, months: [m], quarterly: false, label: m }));
const year = () => {
  const y = W.yearReturns([], []);
  for (const k of ["cgst", "sgst"]) Object.assign(y.paid[k], { payable: 12000, interest: 50, fee: 25 });
  y.b3.rcmInward = h(20000, 1000);
  y.b3.rcm = h(0, 1000);
  y.b3.other = h(0, 5000);
  return y;
};
// Sales 1,00,000 at 18% and 40,000 at 5%, exempt 10,000, exports 5,000
const base = (more = {}) => ({
  ...W.emptyState(),
  books: {
    "2025-04": { sales: h(105000, 9000), exempt: 10000, itc: h(0, 4000), rcmOut: h(10000, 250), rcmIn: h(0, 250) },
    "2025-05": { sales: h(42000, 1050), notes: h(2000, 50), itc: h(0, 1000), rcmOut: h(10000, 575), rcmIn: h(0, 575) },
  },
  bookRates: {
    "2025-04": { rates: { 18: { sales: h(100000, 9000), notes: h(0) }, zero: { sales: h(5000), notes: h(0) }, exempt: { sales: h(10000), notes: h(0) } } },
    "2025-05": { rates: { 5: { sales: h(42000, 1050), notes: h(2000, 50) } } },
  },
  overrides: { "4B": { taxable: 140000, central: 10000, state: 10000 }, "5A": { taxable: 5000 }, "5D": { taxable: 10000 } },
  ...more,
});
const work = (state, y = year()) => {
  const values = W.gstr9Values(y, h(0), state);
  const rates = W.periodRates(state, periods, null, y);
  const input = { fy: 2025, values, year: y, books: W.booksYear(state, ["2025-04", "2025-05"]), booksRates: W.booksRatesYear(rates), state, periods };
  const working = C.r9cWorking(input);
  return { input, working, v: (code, col = "amount") => working.values.get(code).value[col], checks: C.r9cChecks(input, working) };
};
const errors = (w) => w.checks.filter((c) => c.level === "error").map((c) => c.text);

test("turnover: books to GSTR-9 with the tool's signs", () => {
  const a = work(base());
  assert.equal(a.v("5A"), 155000);
  assert.equal(a.v("5Q"), 155000);
  assert.equal(a.v("5R"), 0);
  // Exempt and exports without tax off: only taxable left
  assert.deepEqual(["7B", "7C", "7E", "7F", "7G"].map((c) => a.v(c)), [10000, 5000, 140000, 140000, 0]);
  // P = A+B+C+D-E+F-G-H-I+J-K-L+M+N+O
  const rows = Object.fromEntries([..."BCDEFHIJKLMNO"].map((x, i) => [`5${x}`, { amount: 2 ** i }]));
  const p = 155000 + 1 + 2 + 4 - 8 + 16 - 32 - 64 + 128 - 256 - 512 + 1024 + 2048 + 4096;
  const b = work(base({ r9c: { rows } }));
  assert.equal(b.v("5P"), p);
  assert.equal(b.v("5R"), 155000 - p);
  assert.equal(b.v("7A"), p);
  // GSTR-9's own figures and the totals can't be typed over
  assert.equal(work(base({ r9c: { rows: { "5Q": { amount: 1 }, "5P": { amount: 1 }, "5G": { amount: 9 } } } })).v("5R"), 0);
});

test("7F leaves reverse charge out and takes in tables 10 and 11", () => {
  const st = base();
  st.overrides["10"] = { taxable: 700 };
  st.overrides["11"] = { taxable: 200 };
  const a = work(st);
  assert.equal(a.input.values.get("4G").value.taxable, 20000);
  assert.equal(a.v("7F"), 140500);
  assert.equal(a.v("5Q"), 155500);
  assert.match(C.suggestReasons("6", a.input, a.working).join("|"), /table 10 of GSTR-9.*table 11 of GSTR-9/);
});

test("table 9: the books by rate, reverse charge at the rate its tax gives", () => {
  const a = work(base());
  const row = (c) => ["taxable", "igst", "cgst", "sgst"].map((k) => a.v(c, k));
  assert.deepEqual(row("9E"), [100000, 0, 9000, 9000]);
  assert.deepEqual(row("9A"), [40000, 0, 1000, 1000]);
  // April's RCM is all 5%; May's 10,000 with tax 1,150 is half 5%, half 18%
  assert.deepEqual(row("9B"), [15000, 0, 375, 375]);
  assert.deepEqual(row("9F"), [5000, 0, 450, 450]);
  assert.deepEqual(a.working.rcmMixed, ["2025-05"]);
  assert.ok(a.checks.some((c) => c.level === "warn" && /split between 5% and 18%/.test(c.text)));
  // Interest and late fee are on both sides
  assert.equal(a.v("9P", "cgst"), 10000 + 825 + 75);
  assert.equal(a.v("9Q", "cgst"), 11000 + 75);
  assert.equal(a.v("9R", "cgst"), 175);
  assert.equal(T.diffTone("r9c_9R", 1175), "good");
  assert.equal(T.diffTone("r9c_12F", 1175), "bad");
  // An unusual rate goes to Others%
  const st = base();
  st.bookRates["2025-05"].rates["1.5"] = { sales: h(1000, 7.5), notes: h(0) };
  assert.equal(work(st).v("9K1", "taxable"), 1000);
});

test("ITC: 12F, and next year's ITC only where the books have it", () => {
  const st = base();
  st.overrides["13"] = { central: 300, state: 300 };
  const a = work(st);
  assert.equal(a.v("12A"), 2 * (5000 + 825));
  assert.equal(a.v("12C"), 600);
  assert.equal(a.v("12E"), 12000);
  assert.equal(a.v("12F"), 12000 - (11650 - 600));
  const same = work({ ...st, booksSource: { kind: "returns", at: "", by: "", companies: [] } });
  assert.equal(same.v("12C"), 0);
  // 12B is not in 7J: the suggested reason says so
  const b = work({ ...st, r9c: { rows: { "12B": { amount: 400 } } } });
  assert.match(C.suggestReasons("13", b.input, b.working)[0], /6A1/);
});

test("Part V follows tables 11 and 16", () => {
  const a = work(base({ r9c: { rows: { "11C": { taxable: 1000, cgst: 90, sgst: 90 }, "11H": { cgst: 5 }, "16A": { amount: 40 }, "16C": { amount: 10 }, "16E": { amount: 3 } } } }));
  assert.deepEqual(a.working.values.get("VC").value, { taxable: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0 });
  assert.equal(a.v("VI", "cgst"), 5);
  assert.deepEqual([a.v("VH", "cgst"), a.v("VH", "igst")], [40, 10]);
  assert.ok(a.checks.some((c) => /16E has no tax head/.test(c.text)));
});

test("table 14 closed until clicked, and asked for till it is filled", () => {
  assert.ok(!C.tables9c({}).some((t) => t.no === "14"));
  assert.ok(errors(work(base({ r9c: { use14: true } }))).some((t) => /^Table 14 .*not filled/.test(t)));
  assert.ok(errors(work(base())).some((t) => /^Table 14 .*not filled/.test(t)));
  const a = work(base({ r9c: { use14: true, extra14: 1, rows: { "14A": { eligible: 11000 }, "14Q1": { eligible: 500 } } } }));
  assert.equal(a.v("14R", "eligible"), 11500);
  assert.equal(a.v("14T", "eligible"), 500);
  assert.ok(errors(a).some((t) => /^Table 15/.test(t)));
});

test("reasons as the portal takes them", () => {
  const allowed = /^[a-zA-Z0-9(),'.+-_&/ ]*$/;
  const messy = "₹1,00,000 – 18% “late”\nbills* #5 é";
  const clean = C.cleanReason(messy);
  assert.equal(clean, "Rs. 1,00,000 - 18 percent 'late' bills x No. 5");
  assert.match(clean, allowed);
  assert.equal(C.cleanReason(clean), clean);
  assert.equal(C.cleanReason("a".repeat(1500)).length, 1000);
  for (const no of C.REASON_TABLES) for (const r of C.suggestReasons(no, work(base()).input, work(base()).working)) assert.match(r, allowed);
});

test("checks: no books, tax without value, differences without a reason", () => {
  assert.ok(errors(work(W.emptyState())).some((t) => /books are not in yet/.test(t)));
  const a = work(base({ r9c: { rows: { "11A": { cgst: 5 } } } }));
  assert.ok(errors(a).some((t) => /Table 11 A .*without a taxable value/.test(t)));
  assert.ok(errors(a).some((t) => /^Table 10: no reason/.test(t)));
  assert.ok(errors(a).some((t) => /^Table 13: no reason/.test(t)));
  assert.ok(!errors(a).some((t) => /^Table 6:/.test(t)));
  const b = work(base({ r9c: { use14: true, rows: { "14A": { value: 60000, itc: 11650, eligible: 12000 } }, reasons: { 10: ["Paid extra"], 13: ["Timing"] } } }));
  assert.deepEqual(errors(b), []);
});

test("final only with GSTR-9 final, and undone by any change", () => {
  const st = base({ r9c: { reasons: { 10: ["Paid extra"] } } });
  const a = work(st);
  assert.equal(C.r9cFinal(st, a.working), "open");
  const marked = { ...st, final: { at: "", by: "", table9: "4N" }, r9c: { ...st.r9c, final: { at: "", by: "A", print: C.r9cPrint(a.working, st.r9c) } } };
  assert.equal(C.r9cFinal(marked, a.working), "final");
  // Saved and read back: still final
  const again = W.readState(JSON.parse(JSON.stringify(marked)));
  assert.equal(C.r9cFinal(again, work(again).working), "final");
  assert.equal(C.r9cFinal({ ...marked, final: null }, a.working), "changed");
  const moved = { ...marked, overrides: { ...marked.overrides, "4B": { taxable: 150000, central: 10000, state: 10000 } } };
  assert.equal(C.r9cFinal(moved, work(moved).working), "changed");
  const said = { ...marked, r9c: { ...marked.r9c, reasons: { 10: ["Other"] } } };
  assert.equal(C.r9cFinal(said, a.working), "changed");
});

test("PDF and Excel have every table", async () => {
  const st = base({ r9c: { use14: true, act: "Income-tax Act", reasons: { 10: ["Paid extra"] } } });
  const a = work(st);
  const pdf = Buffer.from(P.gstr9cPdf({ gstin: "23AAAAA0000A1Z5", fy: 2025, legalName: "Test", tradeName: null, values: a.working.values, r9c: st.r9c, final: false })).toString("latin1");
  for (const text of ["DRAFT", "FORM GSTR-9C", "Paid extra", "Income-tax Act", "Pt. V"]) assert.ok(pdf.includes(text), text);
  const sheets = X.gstr9Sheets({ name: "Test", gstin: "23AAAAA0000A1Z5", fy: 2025, periods: [], state: st, values: a.input.values, comparisons: [], checks: [], r9c: { values: a.working.values, state: st.r9c } });
  const rows = sheets.find((s) => s.name === "GSTR-9C").rows;
  assert.equal(rows.find((r) => r.table === "9" && r.code === "R").cgst, 175);
  assert.equal(rows.find((r) => r.table === "10" && r.code === "1").label, "Paid extra");
});

test("other income goes into 5A and off in 5O", () => {
  const a = work(base({ r9c: { income: [{ label: "FD interest", amount: 7000 }, { label: "", amount: 500.5 }] } }));
  assert.deepEqual(["5A", "5O", "5P", "5R", "7E"].map((c) => a.v(c)), [162500.5, -7500.5, 155000, 0, 140000]);
  assert.ok(a.checks.some((c) => /write what each amount is/.test(c.text)));
  const typed = work(base({ r9c: { income: [{ label: "FD interest", amount: 7000 }], rows: { "5O": { amount: -10 } } } }));
  assert.ok(typed.checks.some((c) => /5O is typed over/.test(c.text)));
  // A final mark is undone when only the description changes
  const say = (label) => C.r9cPrint(a.working, { income: [{ label, amount: 7000 }] });
  assert.notEqual(say("FD interest"), say("Rent"));
  assert.equal(C.r9cPrint(a.working, {}), C.r9cPrint(a.working, { income: [] }));
});

test("RCM not in the books: suggested from GSTR-3B, taken as the books'", () => {
  const y = year();
  y.rcmPeriods = [
    { start: "2025-04", h: h(10000, 250) },
    { start: "2025-05", h: h(4000, 360) },
    { start: "2025-06", h: h(6000, 390) },
  ];
  y.b3.importServices = h(0, 0, 100);
  const st = base();
  for (const m of Object.values(st.books)) (delete m.rcmOut, delete m.rcmIn);
  const none = work(st, y);
  assert.equal(none.v("9B", "taxable"), 0);
  assert.ok(none.checks.some((c) => /enter it by rate above table 9/.test(c.text)));
  assert.ok(none.checks.some((c) => /tick it above table 12/.test(c.text)));
  const s = C.rcmFrom3b(none.input);
  // June's 13% is no rate: split between 5% and 18%, nothing lost
  assert.deepEqual([s.rows["9B"].taxable + s.rows["9F"].taxable, s.rows["9B"].cgst + s.rows["9F"].cgst], [20000, 1000]);
  assert.equal(s.mixed.length, 1);
  assert.equal(s.itc.igst + s.itc.cgst + s.itc.sgst, 2100);
  const used = work({ ...st, r9c: { rcm: { out: s.rows, in: s.itc } } }, y);
  assert.equal(used.v("9B", "taxable") + used.v("9F", "taxable"), 20000);
  assert.equal(used.v("9P", "cgst"), none.v("9P", "cgst") + 1000);
  assert.equal(used.v("12A"), none.v("12A") + 2100);
  assert.ok(!used.checks.some((c) => /above table (9|12)/.test(c.text)));
  // In place of the books' own RCM, never on top of it
  const both = work(base({ r9c: { rcm: { out: { "9F": h(1000, 90) }, in: { cgst: 90, sgst: 90 } } } }));
  assert.deepEqual([both.v("9B", "taxable"), both.v("9F", "taxable"), both.v("12A")], [0, 1000, 10180]);
  // Tax above every rate can't be placed: said apart
  y.rcmPeriods = [{ start: "2025-04", h: h(100, 1000) }];
  assert.equal(C.rcmFrom3b(none.input).unplaced.taxable, 100);
});

test("other income is listed in the PDF and the Excel", () => {
  const st = base({ r9c: { income: [{ label: "FD interest", amount: 7000 }] } });
  const a = work(st);
  const pdf = Buffer.from(P.gstr9cPdf({ gstin: "23AAAAA0000A1Z5", fy: 2025, legalName: "Test", tradeName: null, values: a.working.values, r9c: st.r9c, final: false })).toString("latin1");
  assert.ok(pdf.includes("FD interest Rs. 7,000.00"));
  const sheets = X.gstr9Sheets({ name: "Test", gstin: "23AAAAA0000A1Z5", fy: 2025, periods: [], state: st, values: a.input.values, comparisons: [], checks: [], r9c: { values: a.working.values, state: st.r9c } });
  assert.equal(sheets.find((s) => s.name === "GSTR-9C").rows.find((r) => /FD interest/.test(r.label)).amount, 7000);
});
