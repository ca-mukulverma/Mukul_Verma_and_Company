import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-1 / 2B read invoice by invoice (src/lib/gst-read/detail.ts), the
// rate-wise and HSN working (src/lib/gstr9-detail.ts) and the books from
// Tally (src/lib/gstr9-books.ts). Run: node --test tests/gstr9/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const D = await jiti.import(path.join(root, "src/lib/gst-read/detail.ts"));
const R = await jiti.import(path.join(root, "src/lib/gstr9-detail.ts"));
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));

const GSTIN = "23AAFFC2640H1ZX";
const BUYER = "27AABCU9603R1ZM";
const item = (rt, txval, igst = 0, cgst = 0) => ({ num: 1, itm_det: { rt, txval, iamt: igst, camt: cgst, samt: cgst, csamt: 0 } });
const r1 = (fp, extra, createdAt = "2026-01-01T00:00:00Z", fileName = "returns_R1.json") => ({ fileName, createdAt, data: { gstin: GSTIN, fp, ...extra } });

test("GSTR-1: rate-wise by invoice month, HSN merged, next year's changes", () => {
  const files = [
    r1("042025", {
      b2b: [{ ctin: BUYER, inv: [{ inum: "INV/001", idt: "05-04-2025", inv_typ: "R", itms: [item(18, 1000, 180), item(5, 200, 10)] }] }],
      b2cs: [{ rt: 18, pos: "23", typ: "OE", txval: 500, camt: 45, samt: 45 }],
      nil: { inv: [{ sply_ty: "INTRB2B", nil_amt: 0, expt_amt: 300, ngsup_amt: 0 }] },
      hsn: { data: [{ hsn_sc: "8471", uqc: "NOS", qty: 2, rt: 18, txval: 1500, iamt: 180, camt: 45, samt: 45 }] },
    }),
    // Re-download of April: replaces, doesn't add
    r1("042025", { b2b: [{ ctin: BUYER, inv: [{ inum: "INV/001", idt: "05-04-2025", inv_typ: "R", itms: [item(18, 1000, 180), item(5, 200, 10)] }] }] }, "2026-02-01T00:00:00Z"),
    r1("032026", {
      cdnr: [{ ctin: BUYER, nt: [{ ntty: "C", nt_num: "CN1", nt_dt: "10-03-2026", itms: [item(18, 100, 18)] }] }],
      // An invoice of the previous year filed late
      b2b: [{ ctin: BUYER, inv: [{ inum: "OLD9", idt: "20-03-2025", inv_typ: "R", itms: [item(18, 50, 9)] }] }],
      hsn: { hsn_b2b: [{ hsn_sc: "8471", uqc: "NOS", qty: 1, rt: 18, txval: 100, iamt: 18 }] },
    }),
    // Next year: amendment of April's invoice, and a March invoice filed late
    r1("062026", {
      b2ba: [{ ctin: BUYER, inv: [{ oinum: "INV/001", oidt: "05-04-2025", inum: "INV/001", idt: "05-04-2025", inv_typ: "R", itms: [item(18, 1100, 198), item(5, 200, 10)] }] }],
      b2b: [{ ctin: BUYER, inv: [{ inum: "INV/099", idt: "31-03-2026", inv_typ: "R", itms: [item(12, 400, 48)] }] }],
    }),
  ];
  const { detail, docs } = D.buildGstr1Detail(2025, files);
  const apr = detail.ratesByMonth["2025-04"];
  assert.equal(apr["18"].sales.taxable, 1600, "1100 amended + 500 B2CS");
  assert.equal(apr["5"].sales.taxable, 200);
  assert.equal(apr.exempt.sales.taxable, 300);
  assert.equal(detail.ratesAsFiled["18"].sales.taxable, 1500, "as filed in the year: 1000 + 500");
  assert.equal(detail.ratesAsFiled["18"].notes.taxable, 100);
  assert.equal(detail.ratesByMonth["2026-03"]["12"].sales.taxable, 400);
  assert.equal(detail.nextYear.added.taxable, 500, "100 increase + 400 late invoice");
  assert.equal(detail.nextYear.added.igst, 66);
  assert.equal(detail.nextYear.reduced.taxable, 0);
  assert.equal(detail.prevYear.lines.length, 1);
  assert.equal(detail.prevYear.total.taxable, 50);
  assert.equal(detail.hsn.length, 1);
  assert.equal(detail.hsn[0].taxable, 1600);
  assert.equal(detail.hsn[0].qty, 3);
  assert.ok(detail.missing.includes("2025-05"));
  const cn = docs.find((d) => d.n === "CN1");
  assert.equal(cn.h.taxable, -100, "credit note signed negative");
});

test("rate-wise rows and HSN adjustment", () => {
  const { detail } = D.buildGstr1Detail(2025, [
    r1("042025", {
      b2b: [{ ctin: BUYER, inv: [{ inum: "1", idt: "05-04-2025", inv_typ: "R", itms: [item(18, 1000, 180)] }] }],
      hsn: { data: [{ hsn_sc: "8471", uqc: "NOS", qty: 1, rt: 18, txval: 900, iamt: 162 }] },
    }),
  ]);
  const job = { builtAt: "", builtBy: "", files: { sales: 1, twoB: 0 }, errors: [], gstr1: detail, gstr2b: { monthsRead: [], prevYear: [], nextYear: [] }, docs: { sales: 1, purchases: 0 } };
  const rows = R.rateRows(job, null, detail.hsn);
  const r18 = rows.find((r) => r.key === "18");
  assert.equal(r18.hsnDiff.taxable, -100);
  const fixed = R.adjustHsn(detail.hsn, "18", r18.hsnDiff);
  assert.equal(fixed[0].taxable, 1000);
  assert.equal(fixed[0].igst, 180);
  const checks = R.hsnChecks(fixed, 6_00_00_000, R.rateRows(job, null, fixed));
  assert.ok(checks.some((c) => /6 are needed/.test(c.text)), "4-digit HSN above ₹5 crore");
  assert.match(R.hsnToTsv(fixed), /^8471\t\tNOS\t1\t1000\tN\t18\t180\t0\t0\t0$/);
});

test("2B: previous year's and next year's documents", () => {
  const twoB = (rtnprd, b2b) => ({ fileName: "2b.json", createdAt: "2026-01-01T00:00:00Z", data: { data: { gstin: GSTIN, rtnprd, docdata: { b2b } } } });
  const { detail, docs } = D.buildGstr2bDetail(2025, [
    twoB("052025", [{ ctin: BUYER, trdnm: "Supplier", inv: [{ inum: "S-1", dt: "28-02-2025", igst: 90, cgst: 0, sgst: 0, cess: 0, txval: 500, rev: "N", itcavl: "Y" }] }]),
    twoB("052026", [{ ctin: BUYER, trdnm: "Supplier", inv: [{ inum: "S-2", dt: "30-03-2026", igst: 18, cgst: 0, sgst: 0, cess: 0, txval: 100, rev: "N", itcavl: "Y" }] }]),
  ]);
  assert.equal(detail.prevYear.length, 1);
  assert.equal(detail.nextYear.length, 1);
  assert.equal(docs.length, 1, "only the year's 2B documents are kept for matching");
  const total = R.claimedTotal(detail.nextYear, [D.purchaseKey(detail.nextYear[0])]);
  assert.equal(total.igst, 18);
});

test("2B: 8A is the year's bills in the 2Bs of April to October next year", () => {
  const inv = (inum, dt, igst, extra = {}) => ({ inum, dt, igst, cgst: 0, sgst: 0, cess: 0, txval: igst * 10, rev: "N", itcavl: "Y", ...extra });
  const file = (rtnprd, docdata) => ({ fileName: "2b.json", createdAt: "2026-01-01T00:00:00Z", data: { data: { gstin: GSTIN, rtnprd, docdata } } });
  const { detail } = D.buildGstr2bDetail(2025, [
    // Last year's bill in this year's 2B: not 8A
    file("042025", { b2b: [{ ctin: BUYER, inv: [inv("P-1", "25-03-2025", 50), inv("A-1", "10-04-2025", 100)] }] }),
    // RCM and ITC not available: not 8A; a credit note is taken off
    file("092025", { b2b: [{ ctin: BUYER, inv: [inv("A-2", "05-09-2025", 200), inv("A-3", "06-09-2025", 70, { rev: "Y" }), inv("A-4", "07-09-2025", 30, { itcavl: "N" })] }], cdnr: [{ ctin: BUYER, nt: [{ ntnum: "CN-1", dt: "20-09-2025", typ: "C", igst: 20, cgst: 0, sgst: 0, cess: 0, txval: 200, rev: "N", itcavl: "Y" }] }] }),
    // The year's bill in next year's 2B (to October): in 8A; November is not
    file("102026", { b2b: [{ ctin: BUYER, inv: [inv("A-5", "31-03-2026", 40), inv("B-1", "01-04-2026", 60)] }] }),
    file("112026", { b2b: [{ ctin: BUYER, inv: [inv("A-6", "15-03-2026", 9)] }] }),
  ]);
  const a = detail.year8a;
  assert.equal(a.invoices.igst, 340);
  assert.equal(a.creditNotes.igst, -20);
  assert.equal(a.total.igst, 320);
  assert.deepEqual(a.months, ["2025-04", "2025-09", "2026-10"]);
});

// ── Tally ──

const xmlOf = (vouchers) => `<ENVELOPE><BODY><DATA><COLLECTION>${vouchers.join("")}</COLLECTION></DATA></BODY></ENVELOPE>`;
const line = (name, amt) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${name}</LEDGERNAME><AMOUNT>${amt}</AMOUNT><BILLALLOCATIONS.LIST><AMOUNT>999</AMOUNT></BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>`;
const vch = (date, type, no, lines, extra = "") =>
  `<VOUCHER REMOTEID="${type}-${no}" VCHTYPE="${type}"><DATE>${date}</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${no}</VOUCHERNUMBER>${extra}${lines.join("")}</VOUCHER>`;

test("Tally XML: vouchers with item invoices and cancelled ones", () => {
  const xml = xmlOf([
    vch("20250410", "Sales", "1", [line("ABC Traders", -1180), line("Output IGST", 180)], `<PARTYGSTIN>${BUYER}</PARTYGSTIN><PARTYLEDGERNAME>ABC Traders</PARTYLEDGERNAME><ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Laptop</STOCKITEMNAME><AMOUNT>1000</AMOUNT><BILLEDQTY>2 Nos</BILLEDQTY><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales GST</LEDGERNAME><AMOUNT>1000</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`),
    vch("20250411", "Sales", "2", [line("Cash", -100), line("Sales GST", 100)], "<ISCANCELLED>Yes</ISCANCELLED>"),
  ]);
  const v = B.parseVouchers(xml);
  assert.equal(v.length, 1);
  assert.deepEqual(v[0].l, [["ABC Traders", -1180], ["Output IGST", 180], ["Sales GST", 1000]]);
  assert.deepEqual(v[0].i, [["Laptop", 1000, 2]]);
  assert.equal(v[0].pg, BUYER);
});

test("books worked out: one tax ledger, rate-wise ledgers, notes, ITC through expenses, RCM, transfers, branches", () => {
  const file = {
    format: "mvc-tally-books",
    version: 1,
    company: "Client Co",
    readAt: "",
    from: "2025-04-01",
    to: "2026-03-31",
    groups: [],
    ledgers: [{ name: "ABC Traders", group: "Sundry Debtors", gstin: BUYER }],
    voucherTypes: [
      { name: "Sales", base: "Sales" },
      { name: "Credit Note", base: "Credit Note" },
      { name: "Journal", base: "Journal" },
      { name: "Purchase", base: "Purchase" },
    ],
    stockItems: [],
    vouchers: [
      // One CGST / SGST ledger: rate from the tax
      { id: "1", d: "2025-04-10", vt: "Sales", no: "A1", party: "ABC Traders", l: [["ABC Traders", -1180], ["Sales", 1000], ["CGST", 90], ["SGST", 90]] },
      // Two rates in one bill, tax ledgers rate by rate
      { id: "2", d: "2025-04-12", vt: "Sales", no: "A2", l: [["Cash", -1272], ["Sales", 1100], ["CGST 9", 81], ["SGST 9", 81], ["CGST 2.5", 5], ["SGST 2.5", 5]] },
      // Credit note
      { id: "3", d: "2025-05-02", vt: "Credit Note", no: "CN1", party: "ABC Traders", l: [["ABC Traders", 118], ["Sales", -100], ["CGST", -9], ["SGST", -9]] },
      // ITC through an expense entry in a journal
      { id: "4", d: "2025-05-05", vt: "Journal", no: "J1", ref: "BILL-7", party: "Supplier", pg: "27AAACR5055K1Z5", l: [["Repairs", -1000], ["Input IGST", -180], ["Supplier", 1180]] },
      // RCM in a journal
      { id: "5", d: "2025-05-06", vt: "Journal", no: "J2", l: [["Input IGST", -50], ["RCM IGST Payable", 50]] },
      // Exempt
      { id: "6", d: "2025-06-01", vt: "Sales", no: "A3", l: [["Cash", -300], ["Exempt Sales", 300]] },
      // Branch transfer (same GSTIN): left out
      { id: "7", d: "2025-06-02", vt: "Sales", no: "T1", l: [["Branch", -500], ["Branch Transfer", 500]] },
      // Another registration of the company: left out with the GSTIN filter
      { id: "8", d: "2025-06-03", vt: "Sales", no: "X1", cg: "27AAFFC2640H1ZY", l: [["Cash", -118], ["Sales", 100], ["IGST", 18]] },
    ],
  };
  const mapping = {
    by: "t",
    at: "",
    source: "staff",
    ledgers: {
      Sales: { role: "sales" },
      CGST: { role: "out_cgst" },
      SGST: { role: "out_sgst" },
      IGST: { role: "out_igst" },
      "CGST 9": { role: "out_cgst", rate: 18 },
      "SGST 9": { role: "out_sgst", rate: 18 },
      "CGST 2.5": { role: "out_cgst", rate: 5 },
      "SGST 2.5": { role: "out_sgst", rate: 5 },
      "Input IGST": { role: "in_igst" },
      "RCM IGST Payable": { role: "rcm_igst" },
      Repairs: { role: "purchase_services" },
      "Exempt Sales": { role: "sales_exempt" },
      "Branch Transfer": { role: "transfer" },
      Cash: { role: "ignore" },
      "ABC Traders": { role: "ignore" },
      Supplier: { role: "ignore" },
      Branch: { role: "ignore" },
    },
  };
  const res = B.workOutBooks([{ file, mapping, filter: { kind: "gstin" } }], { gstin: GSTIN, fy: 2025 });
  const apr = res.rates["2025-04"];
  assert.equal(apr["18"].sales.taxable, 1000 + 900, "A1 at 18% from the tax, A2's 18% part from its rate-wise ledgers");
  assert.equal(apr["5"].sales.taxable, 200);
  assert.equal(apr["18"].sales.cgst, 90 + 81);
  assert.equal(res.months["2025-05"].notes.taxable, 100);
  assert.equal(res.months["2025-05"].itc.igst, 180, "the RCM journal's input tax is ITC on RCM, not ITC on purchases");
  assert.equal(res.months["2025-05"].rcmOut.igst, 50);
  assert.equal(res.months["2025-05"].rcmIn.igst, 50);
  assert.equal(res.months["2025-05"].rcmOut.taxable, 0, "no expense line and no rate: taxable value not known");
  assert.ok(res.vouchers.find((v) => v.no === "J2").flags.some((f) => f.startsWith("RCM: taxable value not found")));
  assert.equal(res.itcByType.is.igst, 180);
  assert.equal(res.months["2025-06"].exempt, 300);
  assert.equal(res.leftOut.transfers, 1);
  assert.equal(res.leftOut.otherGstin, 1);
  assert.equal(res.unmapped.length, 0);

  // Matching with GSTR-1 and 2B
  const sales = [
    { s: "b2b", g: BUYER, n: "A1", d: "2025-04-10", m: "2025-04", h: { taxable: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0 }, r: {} },
    { s: "b2b", g: BUYER, n: "A9", d: "2025-04-20", m: "2025-04", h: { taxable: 50, igst: 9, cgst: 0, sgst: 0, cess: 0 }, r: {} },
    { s: "cdnr", g: BUYER, n: "CN1", d: "2025-05-02", m: "2025-05", t: "C", h: { taxable: -100, igst: -18, cgst: 0, sgst: 0, cess: 0 }, r: {} },
  ];
  const m = B.matchSales(res, sales);
  assert.equal(m.length, 2);
  assert.ok(m.some((x) => x.no === "A9" && x.side === "returns"));
  assert.ok(m.some((x) => x.no === "CN1" && x.why === "CGST + SGST in the books, IGST in the return"));
  const p = B.matchPurchases(res, [{ t: "inv", g: "27AAACR5055K1Z5", nm: "Supplier", n: "Bill 7", d: "2025-05-04", m: "2025-05", av: true, h: { taxable: 1000, igst: 180, cgst: 0, sgst: 0, cess: 0 } }]);
  assert.equal(p.length, 0, "bill matched by the voucher's reference");
});

test("one CGST / SGST ledger for sales and purchases (Aarush): output tax from sales, ITC from purchases", () => {
  const SUP = "23AAAAA0000A1Z5";
  const sale = (id, d, no, v) => ({ id, d, vt: "Sales", no, party: "Buyer", l: [["Buyer", -(v * 1.18)], ["Sales", v], ["CGST A/C", v * 0.09], ["SGST A/C", v * 0.09]] });
  const buy = (id, d, no, v) => ({ id, d, vt: "Purchase", no, party: "Supplier", pg: SUP, l: [["Supplier", v * 1.18], ["Purchase", -v], ["CGST A/C", -(v * 0.09)], ["SGST A/C", -(v * 0.09)]] });
  const file = {
    format: "mvc-tally-books",
    version: 1,
    company: "Aarush",
    readAt: "",
    from: "2025-04-01",
    to: "2026-03-31",
    groups: [],
    ledgers: [{ name: "CGST A/C", group: "Duties & Taxes" }, { name: "SGST A/C", group: "Duties & Taxes" }, { name: "Sales", group: "Sales Accounts" }, { name: "Purchase", group: "Purchase Accounts" }],
    voucherTypes: [
      { name: "Sales", base: "Sales" },
      { name: "Purchase", base: "Purchase" },
      { name: "Credit Note", base: "Credit Note" },
      { name: "Payment", base: "Payment" },
    ],
    stockItems: [],
    vouchers: [
      sale("1", "2025-04-04", "1", 1000),
      sale("2", "2025-04-06", "2", 2000),
      buy("3", "2025-04-02", "P1", 5000),
      buy("4", "2025-04-03", "P2", 1000),
      // A sales return: reduces the output tax, not ITC
      { id: "5", d: "2025-04-20", vt: "Credit Note", no: "CN1", party: "Buyer", l: [["Buyer", 118], ["Sales", -100], ["CGST A/C", -9], ["SGST A/C", -9]] },
      // Tax paid from the bank: left out as before
      { id: "6", d: "2025-05-20", vt: "Payment", no: "PAY1", l: [["CGST A/C", -50], ["Bank", 50]] },
    ],
  };
  const ignore = { role: "ignore" };
  const wrong = { by: "t", at: "", source: "claude", ledgers: { Sales: { role: "sales" }, Purchase: { role: "purchase_goods" }, "CGST A/C": { role: "out_cgst" }, "SGST A/C": { role: "out_sgst" }, Buyer: ignore, Supplier: ignore, Bank: ignore } };

  // As mapped by Claude before: output CGST goes down by the purchases' tax
  const bad = B.workOutBooks([{ file, mapping: wrong, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });
  assert.equal(bad.bothSides.length, 2, "both ledgers are reported");
  assert.equal(bad.bothSides[0].suggested, "gst_cgst");

  // Mapped as one ledger for both
  const right = { ...wrong, ledgers: { ...wrong.ledgers, "CGST A/C": { role: "gst_cgst" }, "SGST A/C": { role: "gst_sgst" } } };
  const res = B.workOutBooks([{ file, mapping: right, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });
  assert.equal(res.bothSides.length, 0);
  const apr = res.months["2025-04"];
  assert.equal(apr.sales.cgst, 270, "output CGST: 90 + 180");
  assert.equal(apr.sales.taxable, 3000);
  assert.equal(apr.notes.cgst, 9, "the credit note reduces the output tax");
  assert.equal(apr.itc.cgst, 540, "ITC: 450 + 90");
  assert.equal(apr.itc.sgst, 540);
  assert.equal(res.itcByType.ip.cgst, 540);
  assert.equal(res.vouchers.filter((v) => v.kind === "note").length, 1, "purchases are not taken as notes");
  assert.equal(res.leftOut.setoffs, 1, "the tax payment is left out");
  assert.equal(res.vouchers.filter((v) => v.flags.length).length, 0);

  // Claude's answer mapping it one way only is corrected on reading
  const { mapping, warnings } = B.readClaudeAnswer(JSON.stringify({ ledgers: wrong.ledgers }), file, "Staff");
  assert.equal(mapping.ledgers["CGST A/C"].role, "gst_cgst");
  assert.equal(mapping.ledgers["SGST A/C"].role, "gst_sgst");
  assert.ok(warnings.some((w) => /CGST A\/C: Claude said Output CGST/.test(w)));

  // The file for Claude shows the ledger's use on both sides
  const req = B.claudeRequest(file, { name: "Aarush", gstin: GSTIN, fy: "2025-26" }, null);
  const cg = req.ledgers.find((l) => l.name === "CGST A/C");
  assert.equal(cg.bySide.onSalesVouchers.credit, 270);
  assert.equal(cg.bySide.onPurchaseVouchers.debit, 540);
  assert.ok(req.roles.gst_cgst);
});

test("one CGST / SGST ledger: sales returns, purchase returns and notes without a sales or purchase ledger go by the party", () => {
  const vt = ["Sales", "Purchase", "Credit Note", "Debit Note", "Journal"].map((n) => ({ name: n, base: n }));
  const ledgers = { Sales: { role: "sales" }, Purchase: { role: "purchase_goods" }, "Sales Return": { role: "sales" }, "Purchase Return": { role: "purchase_goods" }, "CGST A/C": { role: "gst_cgst" }, "SGST A/C": { role: "gst_sgst" }, Cust: { role: "ignore" }, Supp: { role: "ignore" }, Cash: { role: "ignore" }, "Discount Received": { role: "ignore" }, "Interest Charged": { role: "ignore" } };
  const file = (v) => ({
    format: "mvc-tally-books",
    version: 1,
    company: "C",
    readAt: "",
    from: "",
    to: "",
    groups: [{ name: "Local Debtors", parent: "Sundry Debtors" }, { name: "Sundry Debtors", parent: "Current Assets" }, { name: "Sundry Creditors", parent: "Current Liabilities" }],
    ledgers: [{ name: "Cust", group: "Local Debtors" }, { name: "Supp", group: "Sundry Creditors" }, { name: "Cash", group: "Cash-in-Hand" }],
    voucherTypes: vt,
    stockItems: [],
    vouchers: [{ id: "1", d: "2025-04-10", no: "1", ...v }],
  });
  const run = (v) => {
    const r = B.workOutBooks([{ file: file(v), mapping: { ledgers }, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });
    return { m: r.months["2025-04"] ?? {}, v: r.vouchers[0] };
  };
  // Customer side (CGST 90 + SGST 90 on 1000)
  let x = run({ vt: "Credit Note", party: "Cust", l: [["Cust", 1180], ["Sales Return", -1000], ["CGST A/C", -90], ["SGST A/C", -90]] });
  assert.equal(x.v.kind, "note");
  assert.equal(x.m.notes.cgst, 90, "sales return reduces output tax");
  assert.equal(x.m.itc, undefined);
  x = run({ vt: "Journal", l: [["Cust", 1180], ["Sales", -1000], ["CGST A/C", -90], ["SGST A/C", -90]] });
  assert.equal(x.m.notes.cgst, 90, "sales return as a journal");
  // A debit note to a customer with no sales ledger (interest charged): output tax up, not ITC down
  x = run({ vt: "Debit Note", party: "Cust", l: [["Cust", -1180], ["Interest Charged", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.v.kind, "note");
  assert.equal(x.m.notes.cgst, -90, "a debit note: credit less debit notes goes down, so output tax goes up");
  assert.equal(x.m.itc, undefined);
  // Supplier side
  x = run({ vt: "Debit Note", party: "Supp", l: [["Supp", -1180], ["Purchase Return", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.v.kind, "purchase");
  assert.equal(x.m.itc.cgst, -90, "purchase return reduces ITC");
  assert.equal(x.m.itcReversed, undefined, "not an ITC reversal by journal");
  x = run({ vt: "Credit Note", party: "Supp", l: [["Supp", -1180], ["Purchase", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.m.itc.cgst, -90, "purchase return entered as a credit note");
  assert.equal(x.m.itcReversed, undefined);
  // A supplier's credit note for a discount with no purchase ledger: ITC down, output tax untouched
  x = run({ vt: "Credit Note", party: "Supp", l: [["Supp", -1180], ["Discount Received", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.v.kind, "purchase");
  assert.equal(x.m.itc.cgst, -90);
  assert.equal(x.m.notes, undefined);
  assert.equal(x.m.sales, undefined);
  assert.equal(x.v.flags.length, 0);
  // The same as a journal without a voucher party: the creditor in its lines decides
  x = run({ vt: "Journal", l: [["Supp", -1180], ["Discount Received", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.m.itc.cgst, -90);
  assert.equal(x.m.itcReversed.cgst, 90, "a journal crediting ITC is still shown as reversed by journal");
  // A cash sale (no debtor): the voucher type decides, as before
  x = run({ vt: "Sales", party: "Cash", l: [["Cash", -1180], ["Sales", 1000], ["CGST A/C", 90], ["SGST A/C", 90]] });
  assert.equal(x.m.sales.cgst, 90);
});

test("a purchase return entered in the sales ledgers reduces ITC, not the credit notes", () => {
  const ledgers = { "5 IGST Sale": { role: "sales", rate: 5 }, IGST: { role: "out_igst" }, "One IGST": { role: "gst_igst" }, Cust: { role: "ignore" }, Supp: { role: "ignore" } };
  const cn = { id: "1", d: "2025-11-06", vt: "Credit Note", no: "CN1", party: "Cust", l: [["Cust", 2100], ["5 IGST Sale", -2000], ["IGST", -100]] };
  const run = (vouchers, review) => {
    const file = {
      format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
      groups: [{ name: "Sundry Debtors", parent: "" }, { name: "Sundry Creditors", parent: "" }],
      ledgers: [{ name: "Cust", group: "Sundry Debtors" }, { name: "Supp", group: "Sundry Creditors" }],
      voucherTypes: ["Sales", "Credit Note", "Debit Note"].map((n) => ({ name: n, base: n })),
      stockItems: [], vouchers,
    };
    const r = B.workOutBooks([{ id: "s", file, mapping: { ledgers }, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 }, review);
    return { m: r.months["2025-11"], rt: r.rates["2025-11"], v: r.vouchers.find((x) => x.no === "DN1") };
  };
  const dn = (vt, party, tax = "IGST", l) => ({ id: "2", d: "2025-11-20", vt, no: "DN1", party, l: l ?? [[party ?? "Supp", -10500], ["5 IGST Sale", 10000], [tax, 500]] });
  for (const v of [dn("Debit Note", "Supp"), dn("Credit Note", "Supp"), dn("Debit Note", undefined), dn("Debit Note", "Supp", "One IGST")]) {
    const x = run([cn, v]);
    assert.equal(x.m.notes.igst, 100, "only the credit note, not negative");
    assert.equal(x.m.notes.taxable, 2000);
    assert.equal(x.rt["5"].notes.taxable, 2000);
    assert.equal(x.m.itc.igst, -500, "ITC reduced");
    assert.equal(x.m.itcReversed, undefined);
    assert.equal(x.v.kind, "purchase");
    assert.equal(x.v.viaSales, true);
    assert.equal(x.v.flags.length, 1);
  }
  // Staff take it as the ledgers say
  for (const treat of ["include", "note"]) {
    const x = run([cn, dn("Debit Note", "Supp")], { "s|2": { treat, by: "A", at: "" } });
    assert.equal(x.m.notes.igst, -400);
    assert.equal(x.m.itc, undefined);
    assert.equal(x.v.viaSales, true, "stays in the review list");
  }
  // A debit note to a customer is still one
  let x = run([cn, dn("Debit Note", "Cust")]);
  assert.equal(x.m.notes.igst, -400);
  assert.equal(x.v.viaSales, undefined);
  // unless it says it is a purchase return (a supplier kept under debtors)
  for (const said of [{ no: "PUR RETURN/GWL/1" }, { nar: "Being purchase return of parts" }, { ref: "PURCH.RTN-4" }]) {
    x = run([cn, { ...dn("Debit Note", "Cust"), ...said }]);
    assert.equal(x.m.notes.igst, 100);
    assert.equal(x.m.itc.igst, -500);
  }
  for (const said of [{ nar: "Purpose: return of cheque" }, { nar: "Interest on purchase, returns filed" }]) assert.equal(run([cn, { ...dn("Debit Note", "Cust"), ...said }]).m.notes.igst, -400);
  // A supplier who also buys: a sale, and its return, stay sales
  x = run([dn("Sales", "Supp")]);
  assert.equal(x.m.sales.igst, 500);
  x = run([dn("Credit Note", "Supp", "IGST", [["Supp", 10500], ["5 IGST Sale", -10000], ["IGST", -500]])]);
  assert.equal(x.m.notes.igst, 500);
  assert.equal(x.m.itc, undefined);
});

test("Claude's mapping file is read and checked", () => {
  const file = { format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "", groups: [], ledgers: [{ name: "Sales @18%", group: "Sales Accounts" }, { name: "Cash", group: "Cash-in-Hand" }], voucherTypes: [], stockItems: [], vouchers: [] };
  const req = B.claudeRequest(file, { name: "Client", gstin: GSTIN, fy: "2025-26" }, null);
  assert.equal(req.ledgers.length, 2);
  const answer = "Here it is:\n```json\n" + JSON.stringify({ format: "mvc-gstr9-mapping", version: 1, ledgers: { "sales @18%": { role: "sales", rate: 18 }, Bank: { role: "ignore" } } }) + "\n```";
  const { mapping, warnings } = B.readClaudeAnswer(answer, file, "Staff");
  assert.deepEqual(mapping.ledgers["Sales @18%"], { role: "sales", rate: 18 });
  assert.ok(warnings.some((w) => /Bank/.test(w)));
  assert.ok(warnings.some((w) => /not in Claude's answer/.test(w)));
});

test("books typed for the year, and rate-wise 'same as GSTR-1'", () => {
  const state = W.readState({ booksMode: "yearly", booksYear: { sales: { taxable: 1205, igst: 0, cgst: 0, sgst: 0, cess: 0 } }, bookRates: { year: { same: true } } });
  const { detail } = D.buildGstr1Detail(2025, [r1("042025", { b2b: [{ ctin: BUYER, inv: [{ inum: "1", idt: "05-04-2025", inv_typ: "R", itms: [item(18, 1200, 216)] }] }] })]);
  const job = { gstr1: detail, gstr2b: { monthsRead: [], prevYear: [], nextYear: [] } };
  const months = ["2025-04", "2025-05"];
  const pr = W.periodRates(state, W.workPeriods(months.map((m) => ({ start: m, months: [m], quarterly: false }))), job);
  assert.equal(pr.length, 1);
  assert.equal(pr[0].sameButDiffers, null, "₹5 is within the round off");
  assert.equal(W.booksRatesYear(pr)["18"].sales.taxable, 1200);
  const by = W.booksYear(state, months);
  assert.equal(by.total.sales.taxable, 1205);
});
