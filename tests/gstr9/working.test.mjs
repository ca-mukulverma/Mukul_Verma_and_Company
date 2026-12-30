import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-9 working (src/lib/gstr9-working.ts, src/lib/gstr9-excel.ts) from
// figures shaped as the GST readers give them. Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const { gstr9Sheets } = await jiti.import(path.join(root, "src/lib/gstr9-excel.ts"));
const G = await jiti.import(path.join(root, "src/lib/gstr9.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const Z = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const h = (taxable, cgst = 0, sgst = cgst, igst = 0) => ({ taxable, igst, cgst, sgst, cess: 0 });
const base = (month) => ({ gstin: GSTIN, month, quarterly: false, arn: "AA2304250000001", filedAt: `${month}-11` });

const sales = (month, b2b, b2c, cn = Z) => ({
  ...base(month),
  form: "GSTR1",
  source: "PDF",
  rows: { b2b, b2c, amendments: Z, creditNotes: cn, debitNotes: Z, taxFree: Z, exports: Z, advances: Z },
  notesNetted: true,
  hasAmendments: false,
  unbalanced: false,
});
const r3b = (month, outward, other, reversed = Z) => ({
  ...base(month),
  form: "GSTR3B",
  source: "PDF",
  outward,
  zeroRated: Z,
  nilExempt: Z,
  rcmInward: Z,
  nonGst: Z,
  itc: { importGoods: Z, importServices: Z, rcm: Z, isd: Z, other, reversedRules: reversed, reversedOthers: Z, net: other, ineligible: Z },
  unread: [],
});
const r2b = (month, available) => ({ ...base(month), form: "GSTR2B", source: "JSON", part: "whole", fileCount: null, partNo: null, available, rcm: Z, unavailable: Z, rejected: Z });

const months = G.yearMonths(2025);
let n = 0;
const doc = (read) => ({ id: `d${++n}`, fileName: `${read.form}-${read.month}`, createdAt: "2026-04-30T00:00:00.000Z", read });
const docs = months.flatMap((m) => [
  doc(sales(m, h(100000, 9000), h(20000, 1800), h(5000, 450))),
  doc(r3b(m, h(115000, 10350), h(0, 4000), m === "2025-04" ? h(0, 100) : Z)),
  doc(r2b(m, h(0, 4200))),
]);

test("months of the year and the 9C rule", () => {
  assert.equal(months.length, 12);
  assert.equal(months[0], "2025-04");
  assert.equal(months[11], "2026-03");
  assert.deepEqual(G.nextYearMonths(2025).slice(-1), ["2026-10"]);
  assert.equal(G.settle9cMode("optional_not_filing", 6_00_00_000), "compulsory");
  assert.equal(G.settle9cMode("compulsory", 4_00_00_000), "optional_filing");
  assert.equal(G.allFiled({ gstr9cMode: "optional_not_filing", gstr9Arn: "AB1", gstr9cArn: null }), true);
  assert.equal(G.allFiled({ gstr9cMode: "compulsory", gstr9Arn: "AB1", gstr9cArn: null }), false);
});

test("a party's periods and the GSTR-9 draft from its returns", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  assert.equal(periods.length, 12);
  const year = W.yearReturns(periods, docs);
  assert.deepEqual(year.missing3b, []);
  const values = W.gstr9Values(year, W.year2b(periods, docs), W.emptyState());
  const get = (code) => values.get(code).value;
  assert.equal(get("4A").taxable, 240000);
  assert.equal(get("4B").taxable, 1200000);
  assert.equal(get("4B").central, 108000);
  // Credit notes are kept as positive figures
  assert.equal(get("4I").taxable, 60000);
  assert.equal(get("6A").central, 48000);
  assert.equal(get("6B-IP").central, 48000);
  assert.equal(get("6J").central, 0);
  assert.equal(get("7H1").central, 100);
  assert.equal(get("7J").central, 47900);
  assert.equal(get("8A").central, 50400);
  assert.equal(get("8D").central, 2400);
  assert.equal(get("9-CGST").payable, 124200);
  // Total turnover with its tax, head by head (5N + 10 - 11)
  assert.equal(get("TT").taxable, get("5N").taxable);
  assert.equal(get("TT").central, get("5N").central);
  assert.ok(get("TT").central > 0);
});

test("typed figures change the worked-out rows", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = { ...W.emptyState(), overrides: { "6B-CG": { central: 8000, state: 8000 }, "7A": { central: 100, state: 100 }, "8C": { central: 2400, state: 2400 } } };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const get = (code) => values.get(code).value;
  assert.equal(get("6B-IP").central, 40000);
  assert.equal(get("6I").central, 48000);
  assert.equal(get("7H1").central, 0);
  assert.equal(get("8D").central, 0);
  assert.deepEqual(values.get("6B-CG").changed, ["central", "state"]);
  // A formula row can't be typed over
  const forced = W.gstr9Values(year, W.year2b(periods, docs), { ...W.emptyState(), overrides: { "6J": { central: 5 } } });
  assert.equal(forced.get("6J").value.central, 0);
});

test("checks and books", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  state.books["2025-04"] = { sales: h(120000, 10800), notes: h(5000, 450) };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const books = W.booksYear(state, months);
  assert.equal(books.months, 1);
  const checks = W.gstr9Checks(values, year, books);
  assert.ok(checks.some((c) => /split them by rule/.test(c.text)));
  assert.ok(checks.some((c) => /GSTR-3B 6\.1 \(tax paid\) not read/.test(c.text)));
  assert.ok(checks.some((c) => /differs from the books/.test(c.text)));
  const cmp = W.comparisons(periods, state);
  const g1Books = cmp[0].lines.find((l) => l.key === "g1_books");
  // April: GSTR-1 net 115000 against books 115000
  assert.equal(g1Books.values[0].taxable, 0);
  // May has no books: nil, so all of its GSTR-1 (where read) differs
  assert.deepEqual(g1Books.values[1], cmp[0].lines.find((l) => l.key === "g1").values[1]);
});

const P3B = await jiti.import(path.join(root, "src/lib/gst-read/gstr3b.ts"));

// Table 6.1 of a filed GSTR-3B PDF, as pdf.js gives its lines
const lines61 = [
  "6.1 Payment of tax",
  "Description Total tax payable Tax paid through ITC Tax paid in cash Interest paid in cash Late fee paid in cash",
  "Integrated tax Central tax State/UT tax Cess",
  "(A) Other than reverse charge",
  "Integrated tax 1,500.00 1,000.00 300.00 200.00 - 0.00 0.00 -",
  "Central tax 10,350.00 2,000.00 4,000.00 - - 4,350.00 50.00 25.00",
  "State/UT tax 10,350.00 1,000.00 - 4,000.00 - 5,350.00 50.00 25.00",
  "Cess 0.00 - - - 0.00 0.00 0.00 -",
  "(B) Reverse charge",
  "Integrated tax 0.00 - - - - 0.00 - -",
  "Central tax 90.00 - - - - 90.00 - -",
  "State/UT tax 90.00 - - - - 90.00 - -",
  "Cess 0.00 - - - - 0.00 - -",
  "Breakup of tax liability declared (for interest computation)",
];

test("GSTR-3B 6.1: tax paid through ITC, in cash, interest and late fee", () => {
  const p = P3B.readPayment(lines61);
  assert.deepEqual(p.igst, { payable: 1500, itcIgst: 1000, itcCgst: 300, itcSgst: 200, itcCess: 0, cash: 0, interest: 0, fee: 0 });
  assert.deepEqual(p.cgst, { payable: 10440, itcIgst: 2000, itcCgst: 4000, itcSgst: 0, itcCess: 0, cash: 4440, interest: 50, fee: 25 });
  assert.equal(p.sgst.itcSgst, 4000);
  assert.equal(p.sgst.cash, 5440);
  assert.equal(P3B.readPayment(["4. Eligible ITC"]), null);
});

test("table 9: payable from 4N, paid from GSTR-3B 6.1, and what is left without it", () => {
  const paid = P3B.readPayment(lines61);
  const withPaid = docs.map((d) => (d.read.form === "GSTR3B" ? { ...d, read: { ...d.read, payment: paid } } : d));
  const periods = W.buildPartyPeriods(withPaid, "2025-04", "2026-03");
  const year = W.yearReturns(periods, withPaid);
  assert.deepEqual(year.missingPaid, []);
  const values = W.gstr9Values(year, W.year2b(periods, withPaid), W.emptyState());
  const get = (code) => values.get(code).value;
  assert.deepEqual(get("9-CGST"), { payable: 124200, cash: 53280, itcCentral: 48000, itcState: 0, itcIntegrated: 24000, itcCess: 0 });
  assert.deepEqual(get("9-IGST"), { payable: get("4N").integrated, cash: 0, itcCentral: 3600, itcState: 2400, itcIntegrated: 12000, itcCess: 0 });
  assert.deepEqual(get("9-INT"), { payable: 1200, cash: 1200 });
  assert.deepEqual(get("9-FEE"), { payable: 600, cash: 600 });
  assert.equal(get("9-CGST").payable, get("4N").central);
  // Reverse charge is in it, though not in 5N
  assert.equal(round(get("4N").central - get("5N").central), get("4G").central);
  // Marked final but not filed: 4N's. Filed before that was so: as filed
  const finalState = { ...W.emptyState(), final: { at: "", by: "" } };
  const payableOf = (st, filedOn) => W.gstr9Values(year, W.year2b(periods, withPaid), st, null, filedOn).get("9-CGST").value.payable;
  assert.equal(payableOf(finalState, null), 124200);
  assert.equal(payableOf(finalState, "2026-12-29"), 125280);
  assert.equal(payableOf(W.emptyState(), "2026-12-23"), 125280);
  assert.equal(payableOf(finalState, "2026-12-30"), 124200);
  // No difference from the tax paid is pointed out
  assert.ok(!W.gstr9Checks(values, year, null).some((c) => /6\.1|Table 9/.test(c.text)));
  // Other figures typed, and back to 4N: what else was typed stays
  const typed = { ...W.emptyState(), overrides: { "9-CGST": { payable: 5, cash: 7 }, "9-SGST": { payable: 5 }, "4D": { taxable: 1 } } };
  assert.ok(W.otherPayable9(typed));
  assert.equal(W.gstr9Values(year, W.year2b(periods, withPaid), typed).get("9-CGST").value.payable, 5);
  assert.deepEqual(W.payable9From4n(typed).overrides, { "9-CGST": { cash: 7 }, "4D": { taxable: 1 } });
  assert.ok(!W.otherPayable9(W.payable9From4n(typed)));
  // One 3B without 6.1: its 3.1 counts as payable, the period is listed
  const one = withPaid.map((d) => (d.read.form === "GSTR3B" && d.read.month === "2025-04" ? { ...d, read: { ...d.read, payment: undefined } } : d));
  const y1 = W.yearReturns(W.buildPartyPeriods(one, "2025-04", "2026-03"), one);
  assert.deepEqual(y1.missingPaid, ["2025-04"]);
  assert.equal(y1.paid.cgst.payable, round(125280 - 10440 + 10350));
});

test("6B net of last year's ITC taken this year; last year's reversals out of 7H1", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = { ...W.emptyState(), portal: { prev: { rows: { 13: { central: 1500, state: 1500, integrated: 0, cess: 0 }, 12: { central: 60, state: 60, integrated: 0, cess: 0 } }, fileName: "prev.pdf", at: "", by: "", unread: [] } } };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const get = (code) => values.get(code).value;
  assert.equal(get("6A").central, 48000);
  assert.equal(get("6A1").central, 1500);
  assert.equal(get("6A2").central, 46500);
  assert.equal(get("6B-IP").central, 46500);
  assert.equal(get("6J").central, 0);
  assert.equal(get("7H1").central, 40);
  assert.deepEqual(values.get("6B-IP").changed, []);
});

const round = (n) => Math.round(n * 100) / 100;

test("Table 8A file: the ITC considered for 8A, credit notes taken off, and 8A from it", async () => {
  const T = await jiti.import(path.join(root, "src/lib/gst-read/table8a.ts"));
  const title = ["Goods and Services Tax  - GSTR-8A"];
  const readMe = { name: "Read me", rows: [title, [null, "Financial Year", "Financial Year", "2025-26"], [null, "GSTIN", "GSTIN", GSTIN], [null, "Date of generation", "Date of generation", "09/12/2026 18:45:37"]] };
  const b2bHead = ["GSTIN of supplier", "Trade/Legal name", "Invoice number", "Invoice type", "Invoice Date", "Invoice Value(₹)", "Place of supply", "Supply Attract Reverse Charge", "Taxable value (₹)", "Integrated tax(₹)", "Central tax(₹)", "State/UT tax(₹)", "Cess(₹)", "GSTR-1/IFF/GSTR-1A/GSTR-5 Period", "GSTR-1/IFF/GSTR-1A/GSTR-5 Filing Date", "GSTR-2B Period", "ITC Availability", "Integrated tax(₹)", "Central tax(₹)", "State/UT tax(₹)", "Cess(₹)", "Reason"];
  const b2b = { name: "B2B", rows: [title, title, title, ["Taxable inward supplies"], b2bHead, b2bHead,
    ["23AAAAA0000A1Z5", "A", "1", "R", "28/06/2025", 1180, "MP", "N", 1000, 0, 90, 90, 0, "JUN-25", "11/07/2025", "JUN-25", "Yes", 0, 90, 90, 0],
    ["08AAAAA0000A1Z5", "B", "2", "R", "29/05/2025", 1180, "MP", "N", 1000, 180, 0, 0, 0, "MAY-25", "07/06/2025", "JUN-25", "Yes", 180, 0, 0, 0],
    ["23AAAAA0000A1Z5", "C", "3", "R", "01/05/2025", 1180, "MP", "Y", 1000, 0, 90, 90, 0, "MAY-25", "07/06/2025", "JUN-25", "No", 0, 0, 0, 0, "Rev charge available."]] };
  const noteHead = ["GSTIN of supplier", "Trade/Legal name", "Note number", "Note type", "Note supply type", "Note date", "Note value (₹)", "Place of supply", "Supply attract reverse charge ", "Taxable Value (₹)", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)", "Whether ITC to be reduced (Taxpayer's Input)", "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)", "Period", "Filing Date", "GSTR-2B Period", "ITC Availability", "Integrated tax(₹)", "Central tax(₹)", "State/UT tax(₹)", "Cess(₹)", "Reason"];
  const note = (no, type, igst) => ["08AAAAA0000A1Z5", "B", no, type, "R", "15/05/2025", 100, "MP", "N", 80, igst, 0, 0, 0, null, " ", " ", " ", " ", "MAY-25", "17/06/2025", "JUN-25", "Yes", igst, 0, 0, 0];
  const cdnr = { name: "B2B-CDNR", rows: [title, title, title, ["Debit/Credit notes (Original)"], noteHead, noteHead, note("CN-1", "CN", 20), note("DN-1", "DN", 5)] };
  const sheets = [readMe, b2b, { name: "B2BA", rows: [title] }, cdnr];
  assert.ok(T.isTable8a(sheets));
  const r = T.readTable8a(sheets);
  assert.equal(r.gstin, GSTIN);
  assert.equal(r.fy, "2025-26");
  assert.equal(r.documents, 5);
  assert.deepEqual(r.notAvailable, { count: 1, reasons: ["Rev charge available."] });
  assert.equal(r.parts.creditNotes.igst, -20);
  assert.equal(r.parts.debitNotes.igst, 5);
  assert.deepEqual(r.total, { taxable: 0, igst: 165, cgst: 90, sgst: 90, cess: 0 });

  // 8A is the file's figure, whatever else is read
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = { ...W.emptyState(), table8a: { total: W.toValues(r.total, false), parts: {}, documents: 5, notAvailable: r.notAvailable, gstin: GSTIN, fy: "2025-26", generatedAt: null, fileName: "8a.zip", at: "", by: "" } };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  assert.deepEqual(values.get("8A").value, { central: 90, state: 90, integrated: 165, cess: 0 });
  assert.ok(!W.gstr9Checks(values, year, null, { detail: null, rates: [], state }).some((c) => /Table 8A file/.test(c.text)));
  assert.ok(W.gstr9Checks(values, year, null, { detail: null, rates: [], state: W.emptyState() }).some((c) => /Table 8A file/.test(c.text)));
});

test("8A from the 2B JSONs when read, before the portal's figure and the 2B totals", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const Zh = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const year8a = { total: { ...Zh, cgst: 51000, sgst: 51000 }, invoices: Zh, debitNotes: Zh, creditNotes: Zh, months: ["2025-04", "2026-10"] };
  const detail = { gstr1: { missing: [], later: [], nextYear: { added: Zh, reduced: Zh } }, gstr2b: { prevYear: [], nextYear: [], year8a } };
  const values = W.gstr9Values(year, W.year2b(periods, docs), W.emptyState(), detail);
  assert.equal(values.get("8A").value.central, 51000);
  const checks = W.gstr9Checks(values, year, null, { detail, rates: [], periods: W.workPeriods(periods) });
  assert.ok(checks.some((c) => /8A: GSTR-2B JSON not read for May 2025/.test(c.text)));
  // Not read: the portal's figure when it has one, else the 2B totals
  assert.equal(W.gstr9Values(year, W.year2b(periods, docs), W.emptyState()).get("8A").value.central, 50400);
});

test("GSTR-9 PDF in the form's layout", async () => {
  const P = await jiti.import(path.join(root, "src/lib/gstr9-pdf.ts"));
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const values = W.gstr9Values(year, W.year2b(periods, docs), W.emptyState());
  const data = P.gstr9Pdf({ gstin: GSTIN, fy: 2025, legalName: "C Traders", tradeName: null, values, hsn: [], final: true });
  const text = Buffer.from(data).toString("latin1");
  assert.match(text, /^%PDF-/);
  assert.match(text, /FORM GSTR-9/);
  assert.doesNotMatch(text, /DRAFT/);
  assert.match(Buffer.from(P.gstr9Pdf({ gstin: GSTIN, fy: 2025, legalName: "C", tradeName: null, values, hsn: [], final: false })).toString("latin1"), /DRAFT/);
  assert.equal(P.indian(1234567.5), "12,34,567.50");
  assert.equal(P.gstr9PdfName("C/D", GSTIN, 2025), `GSTR-9 C D ${GSTIN} FY 2025-26.pdf`);
});

test("Excel sheets", () => {
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const sheets = gstr9Sheets({ name: "Test party", gstin: GSTIN, fy: 2025, periods, state, values, comparisons: W.comparisons(periods, state), checks: W.gstr9Checks(values, year, null) });
  assert.deepEqual(sheets.map((s) => s.name), ["Summary", "GSTR-9", "Returns month-wise", "Books", "Differences"]);
  const r4b = sheets[1].rows.find((r) => r.code === "4B");
  assert.equal(r4b.taxable, 1200000);
  assert.equal(r4b.source, "From returns");
});

test("GSTR 9 summary: 6B of the year, linked Excel and summary PDF", async () => {
  const L = await jiti.import(path.join(root, "src/lib/gstr9-linked-excel.ts"));
  const S = await jiti.import(path.join(root, "src/lib/gstr9-summary-pdf.ts"));
  const ExcelJS = (await import("exceljs")).default;
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  state.books["2025-04"] = { sales: h(120000, 10800), notes: h(5000, 450), itc: h(0, 4000) };
  state.overrides["12"] = { central: 300, state: 300 };
  state.overrides["13"] = { central: 500, state: 500 };
  state.portal = { prev: { rows: { 10: { taxable: 1000, central: 90, state: 90 } }, fileName: "prev.pdf", at: "2026-05-01T00:00:00.000Z", by: "A", unread: [] } };
  state.baseNotes = { i6bDiff: "Bills of March booked in April" };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  const books = W.booksYear(state, months);
  const full = W.baseWorkingFull(values, year, books, state);
  const line = (k) => full.sections.flatMap((s) => s.lines).find((l) => l.key === k);
  // 6B (48000) – 12 (300) + 13 (500)
  assert.equal(line("i6b").h.cgst, 48000);
  assert.equal(line("i6bAdj").h.cgst, 48200);
  assert.equal(line("i6bDiff").h.cgst, 44200);
  // Last year's 10 taken off the turnover
  assert.equal(line("oPrev").h.taxable, 1000);

  const book = new ExcelJS.Workbook();
  L.buildLinkedWorkbook(book, { name: "P", gstin: GSTIN, fy: 2025, sections: full.sections, sources: full.sources, notes: state.baseNotes, checks: [], periods, state, values, docs: { sales: [{ s: "b2b", g: GSTIN, n: "1", d: "2025-04-02", m: "2025-04", h: h(100, 9), r: { 18: h(100, 9) } }], purchases: [] } });
  // Every summary figure is a formula giving the app's figure
  const cellValue = (sheet, addr) => {
    const v = book.getWorksheet(sheet).getCell(addr).value;
    if (v && typeof v === "object" && "formula" in v) return evaluate(sheet, v.formula);
    return typeof v === "number" ? v : 0;
  };
  const range = (sheet, a, b) => {
    const [, c, r1] = a.match(/([A-Z]+)(\d+)/);
    const r2 = Number(b.match(/(\d+)/)[1]);
    let t = 0;
    for (let r = Number(r1); r <= r2; r++) t += cellValue(sheet, `${c}${r}`);
    return t;
  };
  function evaluate(sheet, f) {
    let x = f.replace(/(?:SUM|SUBTOTAL\(9,)\(?((?:'[^']+'!)?)([A-Z]+\d+):([A-Z]+\d+)\)/g, (_, s, a, b) => String(range(s ? s.slice(1, -2) : sheet, a, b)));
    x = x.replace(/(?:'([^']+)'!)?([A-Z]+\d+)/g, (_, s, a) => `(${cellValue(s ?? sheet, a)})`);
    return Function(`return (${x})`)();
  }
  const ws = book.getWorksheet("GSTR 9 Summary");
  let formulas = 0;
  ws.eachRow((row) =>
    row.eachCell((c) => {
      if (c.value && typeof c.value === "object" && "formula" in c.value) {
        formulas++;
        assert.ok(Math.abs(evaluate("GSTR 9 Summary", c.value.formula) - (c.value.result ?? 0)) < 0.01, `${c.address}: ${c.value.formula} = ${evaluate("GSTR 9 Summary", c.value.formula)} not ${c.value.result}`);
      }
    })
  );
  assert.ok(formulas > 60);
  let commented = false;
  ws.eachRow((row) => row.eachCell((c) => (commented ||= c.value === "Bills of March booked in April")));
  assert.ok(commented);
  assert.ok(book.getWorksheet("B2B invoices (GSTR-1)"));
  assert.ok(book.getWorksheet("Last year GSTR-9"));
  const back = new ExcelJS.Workbook();
  await back.xlsx.load(await book.xlsx.writeBuffer());
  assert.equal(back.worksheets[0].name, "GSTR 9 Summary");

  const pdf = Buffer.from(S.gstr9SummaryPdf({ name: "P", gstin: GSTIN, fy: 2025, sections: full.sections, notes: state.baseNotes, checks: [], final: false })).toString("latin1");
  assert.match(pdf, /^%PDF-/);
  assert.match(pdf, /GSTR 9 SUMMARY/);
  assert.match(pdf, /Bills of March booked in April/);
});

test("an all-nil 6.1 on a 3B with tax is not trusted", async () => {
  const T = await jiti.import(path.join(root, "src/lib/gst-read/types.ts"));
  const zero = { payable: 0, itcIgst: 0, itcCgst: 0, itcSgst: 0, itcCess: 0, cash: 0, interest: 0, fee: 0 };
  const nil = { igst: zero, cgst: zero, sgst: zero, cess: zero };
  assert.equal(T.paymentUsable({ payment: nil, outward: h(100000, 9000), zeroRated: Z, rcmInward: Z }), false);
  assert.equal(T.paymentUsable({ payment: nil, outward: Z, zeroRated: Z, rcmInward: Z }), true);
  const withNil = docs.map((d) => (d.read.form === "GSTR3B" ? { ...d, read: { ...d.read, payment: nil } } : d));
  const periods = W.buildPartyPeriods(withNil, "2025-04", "2026-03");
  const year = W.yearReturns(periods, withNil);
  assert.equal(year.missingPaid.length, 12);
  // Payable from 3.1 instead
  assert.equal(year.paid.cgst.payable, 124200);
});

test("GSTR-3B 6.1 as the portal prints it now: ten cells, wrapped names and amounts", () => {
  // Made-up figures in the real layout
  const lines = [
    "6.1 Payment of tax",
    "Descripti Tax Adjustment Net Tax Tax paid through ITC Tax paid Interest Late fee",
    "on payable of Payable in cash paid in paid in",
    "Integrated Central State/UT Cess",
    "negative cash cash",
    "tax tax tax",
    "(A) Other than reverse charge",
    "Integrated 1200.00 0.00 1200.00 1000.00 0.00 0.00 - 200.00 0.00 -",
    "tax",
    "Central 512345.6 100.00 512245.6 400000.0 12245.60 - - 100000.0 15.00 50.00",
    "tax 0 0 0 0",
    "State/UT 512345.6 0.00 512345.6 400000.0 - 12345.60 - 100000.0 0.00 50.00",
    "tax 0 0 0 0",
    "Cess 0.00 0.00 0.00 - - - 0.00 0.00 0.00 -",
    "(B) Reverse charge and supplies made u/s 9(5)",
    "Integrated 37.00 0.00 37.00 - - - - 37.00 - -",
    "tax",
    "Central 10.00 0.00 10.00 - - - - 10.00 - -",
    "tax",
    "State/UT 10.00 0.00 10.00 - - - - 10.00 - -",
    "tax",
    "Cess 0.00 0.00 0.00 - - - - 0.00 - -",
    "Breakup of tax liability declared (for interest computation)",
  ];
  const p = P3B.readPayment(lines);
  assert.deepEqual(p.igst, { payable: 1237, itcIgst: 1000, itcCgst: 0, itcSgst: 0, itcCess: 0, cash: 237, interest: 0, fee: 0 });
  // Net payable (after the negative liability adjusted)
  assert.equal(p.cgst.payable, 512255.6);
  assert.equal(p.cgst.itcIgst, 400000);
  assert.equal(p.cgst.itcCgst, 12245.6);
  assert.equal(p.cgst.cash, 100010);
  assert.equal(p.cgst.interest, 15);
  assert.equal(p.cgst.fee, 50);
  assert.equal(p.sgst.itcSgst, 12345.6);
  assert.equal(p.sgst.payable, 512355.6);
});

test("6B capital goods and input services from the books, only bills in the year's GSTR-2B; inputs the balance", async () => {
  const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
  const SUP = "27AABCU9603R1ZM";
  const v = (no, itcType, cgst, extra = {}) => ({ src: 0, idx: 0, d: "2025-05-02", m: "2025-05", vt: "Purchase", base: "Purchase", no, gstin: SUP, kind: "purchase", itc: h(0, cgst), itcType, flags: [], key: no, ...extra });
  const result = {
    vouchers: [
      v("CG/1", "cg", 9000),
      // the supplier's bill number is the reference
      v("P-7", "is", 1800, { ref: "INV/45" }),
      // not in any 2B of the year: stays in inputs
      v("IS/9", "is", 500),
      // in the 2B of April 2026, outside the year
      v("CG/2", "cg", 700),
      v("IP/1", "ip", 3000),
    ],
  };
  const doc = (n, m, extra = {}) => ({ t: "inv", g: SUP, nm: "S", n, d: "2025-05-01", m, av: true, h: h(0, 1), ...extra });
  const twoB = [doc("CG/1", "2025-05"), doc("INV-45", "2025-06"), doc("CG/2", "2026-04"), doc("IP/1", "2025-05"), doc("IS/9", "2025-05", { rc: true })];
  const split = B.itc6bSplit(result, twoB, 2025);
  assert.equal(split.cg.cgst, 9000);
  assert.equal(split.is.cgst, 1800);
  assert.deepEqual(split.bills, { cg: 1, is: 1 });
  assert.equal(split.notIn2b.count, 2);
  assert.equal(split.notIn2b.cg.cgst + split.notIn2b.is.cgst, 1200);

  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const tax = (x) => ({ integrated: x.igst, central: x.cgst, state: x.sgst, cess: x.cess });
  state.itc6b = { cg: tax(split.cg), is: tax(split.is), bills: split.bills, notIn2b: { cg: tax(split.notIn2b.cg), is: tax(split.notIn2b.is), count: 2 }, at: "2026-05-01T00:00:00.000Z", by: "A" };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state);
  assert.equal(values.get("6B-CG").value.central, 9000);
  assert.equal(values.get("6B-IS").value.central, 1800);
  // inputs = 3B ITC less capital goods and input services
  const none = W.gstr9Values(year, W.year2b(periods, docs), W.emptyState());
  assert.equal(values.get("6B-IP").value.central, none.get("6B-IP").value.central - 10800);

  // Where each bill is: this year's 2B, next year's 2B (April – October), none
  const where = Object.fromEntries(split.list.map((b) => [b.no, b.in2b]));
  assert.deepEqual(where, { "CG/1": "year", "INV/45": "year", "IS/9": "none", "CG/2": "next" });
  // its key is the Next year tab's tick for that 2B document
  assert.ok(split.list.find((b) => b.no === "CG/2").nk.startsWith(`inv|${SUP}|`));
  state.itc6b.list = split.list.map((b) => ({ k: b.k, no: b.no, d: b.d, t: b.t, v: tax(b.h), in2b: b.in2b, m: b.m, nk: b.nk }));

  // A bill of this year's 2B claimed in next year's 3B: out of 6B, into 8C / 13
  state.itc6b.late = ["CG/1"];
  const late = W.gstr9Values(year, W.year2b(periods, docs), state);
  assert.equal(late.get("6B-CG").value.central ?? 0, 0);
  assert.equal(late.get("8C").value.central, none.get("8C").value.central + 9000);
  assert.equal(late.get("13").value.central, late.get("8C").value.central);
  // the 6B total stays the 3B's
  const total = (v) => ["6B-IP", "6B-CG", "6B-IS"].reduce((n, c) => n + (v.get(c).value.central ?? 0), 0);
  assert.equal(total(late), total(none));

  // More than the 3B ITC: scaled down to fit, inputs nil, and a check
  state.itc6b.late = [];
  const avail = none.get("6B-IP").value.central;
  state.itc6b.list[0].v = { central: avail * 2, state: 0, integrated: 0, cess: 0 };
  const over = W.gstr9Values(year, W.year2b(periods, docs), state);
  assert.equal(over.get("6B-IP").value.central, 0);
  assert.equal(total(over), total(none));
  const checks = W.gstr9Checks(over, year, null, { detail: null, rates: [], periods, state });
  assert.ok(checks.some((c) => c.text.startsWith("6B: capital goods and input services in the books")));
  assert.ok(checks.some((c) => c.text.includes("only in next year's 2B")));
});

test("Excel bill-wise: B2B, notes, B2C, ITC, previous year's ITC and ITC taken next year, linked to GSTR-9", async () => {
  const L = await jiti.import(path.join(root, "src/lib/gstr9-linked-excel.ts"));
  const ExcelJS = (await import("exceljs")).default;
  const SUP = "27AABCU9603R1ZM";
  const pd = (n, d, m, cgst, extra = {}) => ({ t: "inv", g: SUP, nm: "S", n, d, m, av: true, h: h(cgst * 10, cgst), ...extra });
  const prev2b = [pd("P1", "2025-02-10", "2025-04", 100), pd("P2", "2025-03-10", "2025-05", 40)];
  const next2b = [pd("N1", "2026-03-20", "2026-04", 70), pd("N2", "2026-03-25", "2026-05", 30)];
  const change = (num, c) => ({ sec: "b2b", gstin: SUP, num, date: "2025-06-01", filed: "2026-05", was: null, now: c, change: c });
  const lines = [change("S1", h(1000, 90)), change("S2", h(-400, -36))];
  const detail = {
    builtAt: "", builtBy: "", files: { sales: 1, twoB: 1 }, errors: [], docs: { sales: 0, purchases: 0 },
    gstr1: { monthsRead: [], missing: [], ratesByMonth: {}, ratesByType: { b2c: { 18: { sales: h(5000, 450), notes: h(0) } } }, ratesAsFiled: {}, hsn: [], nextYear: { lines, added: h(1000, 90), reduced: h(400, 36) }, prevYear: { lines: [], total: h(0) }, later: [] },
    gstr2b: { monthsRead: [], prevYear: prev2b, nextYear: next2b },
  };
  const periods = W.buildPartyPeriods(docs, "2025-04", "2026-03");
  const year = W.yearReturns(periods, docs);
  const state = W.emptyState();
  const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
  state.claimed = { prev: [D.purchaseKey(prev2b[0])], next: [D.purchaseKey(next2b[0]), D.purchaseKey(next2b[1])] };
  state.itc6b = { cg: {}, is: {}, bills: { cg: 1, is: 0 }, notIn2b: { cg: {}, is: {}, count: 0 }, list: [{ k: "v1", no: "CG/1", d: "2025-05-02", t: "cg", v: { central: 500, state: 500 }, in2b: "year", m: "2025-05" }, { k: "v2", no: "CG/2", d: "2025-06-02", t: "cg", v: { central: 200, state: 200 }, in2b: "year", m: "2025-06" }], late: ["v2"], at: "2026-05-01T00:00:00.000Z", by: "A" };
  const values = W.gstr9Values(year, W.year2b(periods, docs), state, detail);
  assert.equal(values.get("6A1").value.central, 100);
  assert.equal(values.get("8C").value.central, 300);
  const full = W.baseWorkingFull(values, year, W.booksYear(state, months), state);
  const sales = [
    { s: "b2b", g: SUP, n: "1", d: "2025-04-02", m: "2025-04", h: h(100, 9), r: { 18: h(100, 9) } },
    { s: "cdnr", g: SUP, n: "CN1", d: "2025-05-02", m: "2025-05", t: "C", h: h(-50, -4.5), r: { 18: h(-50, -4.5) } },
    { s: "b2cl", n: "L1", d: "2025-05-03", m: "2025-05", h: h(300000, 0, 0, 54000), r: { 18: h(300000, 0, 0, 54000) } },
  ];
  const book = new ExcelJS.Workbook();
  L.buildLinkedWorkbook(book, { name: "P", gstin: GSTIN, fy: 2025, sections: full.sections, sources: full.sources, notes: {}, checks: [], periods, state, values, detail, docs: { sales, purchases: [...prev2b, ...next2b] } });
  for (const name of ["B2B invoices (GSTR-1)", "Credit-debit notes (GSTR-1)", "B2C large (GSTR-1)", "B2C rate-wise (GSTR-1)", "Sales changed next yr (10-11)", "ITC bills (GSTR-2B)", "Prev yr ITC taken (6A1)", "ITC taken next yr (8C-13)", "6B CG & IS (books)"])
    assert.ok(book.getWorksheet(name), name);

  // A GSTR-9 cell linked by SUMIF(S) to its bill-wise sheet gives the app's figure
  const r9 = book.getWorksheet("GSTR-9");
  const rowOf = (code) => { let n = 0; r9.eachRow((row, i) => { if (row.getCell(2).value === code) n = i; }); return n; };
  const colOf = (label) => { let n = 0; r9.getRow(1).eachCell((c, i) => { if (c.value === label) n = i; }); return n; };
  const cell = (sheet, ref) => { const v = book.getWorksheet(sheet).getCell(ref).value; return v && typeof v === "object" ? v.result ?? v : v; };
  const colRange = (r) => { const [, sh, c, a, b] = r.match(/^'([^']+)'!\$([A-Z]+)\$(\d+):\$[A-Z]+\$(\d+)$/); return Array.from({ length: b - a + 1 }, (_, i) => cell(sh, `${c}${Number(a) + i}`)); };
  const evalSum = (f) => {
    let m = f.match(/^(-?)SUMIF\(([^,]+),"([<>]0)"\)$/);
    if (m) return (m[1] ? -1 : 1) * colRange(m[2]).filter((x) => (m[3] === ">0" ? x > 0 : x < 0)).reduce((a, x) => a + x, 0);
    m = f.match(/^SUMIFS\((.+)\)$/);
    const parts = m[1].split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    const sum = colRange(parts[0]);
    const conds = [];
    for (let i = 1; i < parts.length; i += 2) conds.push([colRange(parts[i]), parts[i + 1].replace(/"/g, "")]);
    return sum.reduce((a, x, i) => (conds.every(([r, v]) => r[i] === v) ? a + (x ?? 0) : a), 0);
  };
  const check = (code, label, want) => {
    const v = r9.getCell(rowOf(code), colOf(label)).value;
    assert.ok(v && typeof v === "object" && "formula" in v, `${code} ${label} is linked`);
    assert.equal(Math.round(evalSum(v.formula) * 100) / 100, want, `${code} ${label}: ${v.formula}`);
    assert.equal(v.result, want);
  };
  check("6A1", "Central tax", 100);
  check("8C", "Central tax", 300);
  check("13", "Central tax", 300);
  check("10", "Taxable value", 1000);
  check("11", "Taxable value", 400);
  check("11", "Central tax", 36);
});
