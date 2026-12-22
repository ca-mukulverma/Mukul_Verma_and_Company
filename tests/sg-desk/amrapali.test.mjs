import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Amrapali Desk (docs/AMRAPALI_DESK.md): the Party wise GSTR1 Summary (.xls), the GSTR-1 Excel's rates, the split
// of bills by GST rate, the stock rule in the sales and purchase vouchers, the prompts. Made-up data only
// (tests/sg-desk/files/party-summary.xls: made-up parties and GSTINs).
// Run: node --test tests/sg-desk/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const A = await jiti.import(path.join(root, "src/lib/sg-desk/amrapali.ts"));
const C = await jiti.import(path.join(root, "src/lib/sg-desk/clients.ts"));
const X = await jiti.import(path.join(root, "src/lib/sg-desk/xls.ts"));
const L = await jiti.import(path.join(root, "src/lib/sg-desk/xlsx-lite.ts"));
const V = await jiti.import(path.join(root, "src/lib/sg-desk/voucher.ts"));
const P = await jiti.import(path.join(root, "src/lib/sg-desk/purchase.ts"));
const M = await jiti.import(path.join(root, "src/lib/sg-desk/cashmemo.ts"));
const D = await jiti.import(path.join(root, "src/lib/sg-desk/desk.ts"));
const AX = await jiti.import(path.join(root, "src/lib/audit/xls.ts"));
const E = await jiti.import(path.join(root, "src/lib/sg-desk/excel.ts"));
const r2 = (n) => Math.round(n * 100) / 100;

const xlsBytes = fs.readFileSync(path.join(root, "tests/sg-desk/files/party-summary.xls"));

// The month's GSTR-1 offline-tool Excel for the made-up bills, as rows (b2b, b2cs, exemp, hsn)
function gstr1() {
  const b2bHead = ["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"];
  const b2b = (g, no, rate, tv) => [g, "x", no, "01-Nov-2026", 0, "23-Madhya Pradesh", "N", null, "Regular B2B", null, rate, tv, 0];
  const hsnHead = ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"];
  return {
    "b2b,sez,de": [
      ["Summary For B2B, SEZ, DE (4A, 4B, 6B, 6C)"],
      ["No. of Recipients", "No. of Invoices"],
      [3, 3],
      b2bHead,
      b2b("23AAAAA1111A1Z4", "T001001", 3, 10000),
      b2b("23BBBBB2222B1ZP", "T001002", 3, 4000),
      b2b("23BBBBB2222B1ZP", "T001002", 5, 6000),
      b2b("08CCCCC3333C1Z2", "T001007", 3, 5000),
    ],
    b2cs: [
      ["Summary For B2CS(7)"],
      ["Total Taxable  Value"],
      [0],
      ["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"],
      ["OE", "07-Delhi", null, 5, 12380.92, 0],
      ["OE", "23-Madhya Pradesh", null, 0.25, 10856.25, 0],
      ["OE", "23-Madhya Pradesh", null, 3, 7787.33, 0],
      ["OE", "23-Madhya Pradesh", null, 5, 19000, 0],
    ],
    exemp: [
      ["Summary For Nil rated, exempted and non GST outward supplies (8)"],
      ["Total Nil Rated Supplies"],
      [2187],
      ["Description", "Nil Rated Supplies", "Exempted(other than nil rated/non GST supply)", "Non-GST Supplies"],
      ["Inter-State supplies to registered persons", 0, 0, 0],
      ["Intra-State supplies to unregistered persons", 2187, 0, 0],
    ],
    "hsn(b2b)": [
      ["Summary For HSN(12)"],
      ["No. of HSN", "Total Value", "Total Taxable Value"],
      [2, 0, 25000],
      hsnHead,
      ["7114", "SILVER", "OTH-OTHERS", 10, 0, 3, 19000, 0, 285, 285, 0],
      ["830621", "GIFT ARTICLE", "OTH-OTHERS", 2, 0, 5, 6000, 0, 150, 150, 0],
    ],
    "hsn(b2c)": [
      ["Summary For HSN(12)"],
      ["No. of HSN", "Total Value", "Total Taxable Value"],
      [4, 0, 0],
      hsnHead,
      ["7103", "STONES", "OTH-OTHERS", 1, 0, 0.25, 10856.25, 0, 13.57, 13.57, 0],
      ["7113", "GOLD", "GMS-GRAMMES", 1, 0, 3, 7787.33, 0, 116.81, 116.81, 0],
      ["", "", "OTH-OTHERS", 1, 0, 0, 2187, 0, 0, 0, 0],
      ["830621", "GIFT ARTICLE", "OTH-OTHERS", 3, 0, 5, 31380.92, 619.05, 475, 475, 0],
    ],
    docs: [["Summary of documents issued during the tax period (13)"], ["Total Number"], [7], ["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"], ["Invoices for outward supply", "T001001", "T001007", 7, 0]],
  };
}

const byNo = (bills) => Object.fromEntries(bills.map((b) => [b.bill_no, b]));
const lines = (b) => b.items.map((l) => `${l.gst_rate}:${l.amount}`).join(" ");

test(".xls reader: the summary as rows, the same as the audit desk's reader gives", () => {
  assert.ok(X.isCompoundFile(new Uint8Array(xlsBytes)));
  const sheets = X.readXls(new Uint8Array(xlsBytes));
  assert.deepEqual(Object.keys(sheets), ["GSTR"]);
  const rows = sheets.GSTR;
  assert.equal(rows[4][6], "Invoice Number");
  assert.equal(rows[5][6], "T001001");
  assert.equal(rows[5][7], 10300);
  assert.equal(rows[8][9], 83.62);
  const audit = AX.readXls(xlsBytes)[0].rows;
  const norm = (rs) => rs.map((r) => JSON.stringify(r.map((v) => v ?? "").join("|").replace(/\|+$/, "")));
  assert.deepEqual(norm(rows), norm(audit).slice(0, rows.length));
  assert.throws(() => X.readXls(new Uint8Array(600)), /not an Excel 97-2003/);
});

test("quick .xlsx reader: values only, sheets picked by name", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const a = wb.addWorksheet("b2cs");
  a.addRow(["Type", "Place Of Supply", "Rate", "Taxable Value"]);
  a.addRow(["OE", "23-Madhya Pradesh", 3, 1234.5]);
  a.getCell("F2").value = { formula: "D2*2", result: 2469 };
  a.getCell("G2").value = "A & B <x>";
  wb.addWorksheet("Help Instruction").addRow(["skip me"]);
  const buf = await wb.xlsx.writeBuffer();
  const s = await L.readXlsxLite(buf, (n) => !/help/i.test(n));
  assert.deepEqual(Object.keys(s), ["b2cs"]);
  assert.deepEqual(s.b2cs[1].slice(0, 4), ["OE", "23-Madhya Pradesh", 3, 1234.5]);
  assert.equal(s.b2cs[1][5], 2469);
  assert.equal(s.b2cs[1][6], "A & B <x>");
  const quick = await L.readExcelQuick(xlsBytes.buffer.slice(xlsBytes.byteOffset, xlsBytes.byteOffset + xlsBytes.length));
  assert.equal(quick.GSTR[6][6], "T001002");
});

test("the summary alone: bills, one rate where the tax is one rate, else 3% + 5% first", () => {
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), null);
  assert.deepEqual(r.period, { from: "2026-11-01", to: "2026-11-30" });
  assert.equal(r.bills.length, 7);
  const b = byNo(r.bills);
  assert.equal(lines(b.T001001), "3:10000");
  assert.equal(b.T001001.cgst, 150);
  assert.equal(lines(b.T001003), "3:5000 5:19000");
  assert.equal(lines(b.T001006), "0.25:10856.25");
  // Tax Type Central: still CGST + SGST until 'IGST (outside state)' is ticked on the bill
  assert.equal(b.T001005.igst, 0);
  assert.equal(b.T001005.igst_tick, false);
  assert.equal(r2(b.T001005.cgst + b.T001005.sgst), 619.05);
  assert.ok(b.T001005.warnings.some((w) => /Tax Type Central/.test(w)));
  // ticked: all IGST, the same total tax
  const t5 = E.setIgst(structuredClone(b.T001005), true);
  assert.deepEqual([t5.igst, t5.cgst, t5.sgst, t5.inter_state], [619.05, 0, 0, true]);
  const u5 = E.setIgst(t5, false);
  assert.equal(r2(u5.cgst + u5.sgst), 619.05);
  assert.equal(u5.igst, 0);
  // without the GSTR-1 Excel the B2B mixed bill is worked out too, and said so
  assert.equal(lines(b.T001002), "3:4000 5:6000");
  assert.ok(b.T001002.warnings.some((w) => /split/.test(w)));
  // total kept, tax exact
  for (const x of r.bills) {
    assert.equal(Math.round((x.cgst + x.sgst + x.igst) * 100), Math.round(x.extra.tax * 100), x.bill_no);
    assert.ok(Math.abs(x.round_off) < 1, x.bill_no);
  }
  // a buyer from another state served at the shop: CGST + SGST, place of supply Madhya Pradesh
  assert.equal(b.T001007.extra.pos, "Madhya Pradesh");
  assert.ok(b.T001007.warnings.some((w) => /Rajasthan/.test(w)));
  assert.equal(r.report.check, null);
});

test("with the GSTR-1 Excel: B2B rates from b2b, the nil-rated bill found from the b2cs and nil totals", () => {
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), gstr1());
  const b = byNo(r.bills);
  assert.equal(r.report.b2b_from_template, 3);
  assert.equal(b.T001002.extra.rate_split, "GSTR-1 Excel (b2b)");
  assert.ok(!b.T001002.warnings.some((w) => /split/.test(w)));
  // 0% + 3% (not the 0.25% + 3% the tax alone would suggest), because of the nil-rated 2187
  assert.equal(lines(b.T001004), "0:2186.97 3:2787.33");
  assert.equal(b.T001004.cgst, 41.81);
  for (const row of r.report.check) assert.ok(Math.abs(row.diff) < 0.5, JSON.stringify(row));
  assert.deepEqual(r.report.b2b_check, []);
  assert.equal(r.template.docs.count, 7);
  // the GSTR-1 has IGST on T001005: until it is ticked the HSN gate stops the month, and says to tick it
  const hc0 = D.creditHsnCheck({ id: "x", kind: "credit", bills: r.bills, info: { hsn: r.template.hsn } });
  assert.ok(!hc0.ok);
  assert.match(hc0.message, /tick 'IGST \(outside state\)'.*T001005/);
  // ticked, the HSN sheets of the GSTR-1 Excel match the bills, so they may be entered
  E.setIgst(b.T001005, true);
  const hc = D.creditHsnCheck({ id: "x", kind: "credit", bills: r.bills, info: { hsn: r.template.hsn } });
  assert.ok(hc.ok, hc.message);
});

test("split options and the choice by the month's totals", () => {
  assert.deepEqual(A.splitOptions(100, 3), [[{ rate: 3, taxable: 100 }]]);
  const two = A.splitOptions(24000, 1100);
  assert.deepEqual(two[0], [
    { rate: 3, taxable: 5000 },
    { rate: 5, taxable: 19000 },
  ]);
  // one bill could be either; the totals decide
  const opts = [A.splitOptions(4974.3, 83.62)];
  assert.equal(opts[0][0][0].rate, 0.25);
  const pick = A.chooseSplits(opts, { 0: 2186.97, 3: 2787.33 });
  assert.equal(opts[0][pick[0]][0].rate, 0);
});

// ── the stock rule ──────────────────────────────────────────────────────────

const ledgerNames = ["TEST TRADER TWO", "Cash Sales", "Sales 3%", "Sales 5%", "Sales 0.25%", "Sales Nil", "CGST", "SGST", "IGST", "Round Off", "Purchase 3%", "Input CGST", "Input SGST", "Supplier One"];
const ledgers = new Map(ledgerNames.map((n) => [n, { name: n, billwise: n === "TEST TRADER TWO" || n === "Supplier One" }]));
const items = new Map(["Jewellery", "Gift 5%", "Gift 18%"].map((n) => [n, { name: n, unit: "Nos" }]));
const rm = (s) => ({ sales: s, sales_igst: s, cgst: "CGST", sgst: "SGST", igst: "IGST" });
const profile = {
  company: { gstin: C.AMRAPALI_CLIENT.seller.gstin, state: "Madhya Pradesh" },
  credit: {
    voucher_type: "Sales",
    mode: "accounting",
    rate_map: { 0: rm("Sales Nil"), 0.25: rm("Sales 0.25%"), 3: rm("Sales 3%"), 5: rm("Sales 5%") },
    roundoff_ledger: "Round Off",
    unregistered_ledger: "Cash Sales",
    stock_rule: structuredClone(C.AMRAPALI_STOCK_RULE),
  },
};

test("sales: item-wise by the stock rule, value only, walk-in customers to one ledger", () => {
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), gstr1());
  const b = byNo(r.bills);
  const two = { ...b.T001002, match: { ledger: "TEST TRADER TWO", status: "gstin", score: 1, candidates: [] } };
  const p = V.plan(two, profile, ledgers, items);
  assert.deepEqual(p.errors, []);
  assert.equal(p.mode, "item");
  assert.deepEqual(
    p.inventory.map((i) => [i.item, i.amount, i.ledger, i.qty]),
    [
      ["Jewellery", 4000, "Sales 3%", 0],
      ["Gift 5%", 6000, "Sales 5%", 0],
    ]
  );
  const xml = V.salesXml(two, p, ledgers, C.AMRAPALI_CLIENT.seller);
  assert.match(xml, /<STOCKITEMNAME>Jewellery<\/STOCKITEMNAME>/);
  assert.match(xml, /<STOCKITEMNAME>Gift 5%<\/STOCKITEMNAME>/);
  assert.match(xml, /<VCHENTRYMODE>Item Invoice<\/VCHENTRYMODE>/);
  assert.doesNotMatch(xml, /ACTUALQTY|<RATE>/);
  assert.match(xml, /<CMPGSTIN>23AOLPS5857G2ZH<\/CMPGSTIN>/);

  // a customer without GSTIN: the walk-in ledger; the customer's name stays on the voucher
  const p3 = V.plan(b.T001003, profile, ledgers, items);
  assert.equal(p3.party_ledger, "Cash Sales");
  assert.deepEqual(p3.errors, []);
  assert.match(V.salesXml(b.T001003, p3, ledgers, C.AMRAPALI_CLIENT.seller), /<PARTYNAME>MR\. TEST CUSTOMER<\/PARTYNAME>/);

  // a rate whose stock item is not in Tally yet
  const p6 = V.plan(b.T001006, profile, ledgers, items);
  assert.ok(p6.errors.some((e) => /'Gems' is not in Tally/.test(e)), p6.errors.join("; "));
  // nil-rated value has no item in the rule
  const p4 = V.plan(b.T001004, profile, ledgers, items);
  assert.ok(p4.errors.some((e) => /no stock item for GST 0%/.test(e)), p4.errors.join("; "));

  // place of supply of a buyer from another state served at the shop
  const p7 = V.plan({ ...b.T001007, match: { ledger: "TEST TRADER TWO" } }, profile, ledgers, items);
  const x7 = V.salesXml(b.T001007, p7, ledgers, C.AMRAPALI_CLIENT.seller);
  assert.match(x7, /<STATENAME>Rajasthan<\/STATENAME>/);
  assert.match(x7, /<PLACEOFSUPPLY>Madhya Pradesh<\/PLACEOFSUPPLY>/);
});

test("sales: without the rule (SG) nothing changes", () => {
  const sg = structuredClone(profile);
  delete sg.credit.stock_rule;
  delete sg.credit.unregistered_ledger;
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), null);
  const b = byNo(r.bills);
  const p = V.plan({ ...b.T001002, match: { ledger: "TEST TRADER TWO" } }, sg, ledgers, items);
  assert.equal(p.mode, "accounting");
  assert.equal(p.inventory.length, 0);
  assert.equal(V.partyLedgerFor(b.T001003, sg), "");
});

test("handwritten bill: weight and description go on the line, exchange of old gold is not part of the sale", () => {
  const bill = M.memoToBill({
    page: 2,
    bill_no: "1120",
    date: "2026-11-06",
    party: { name: "Mr Test Person" },
    items: [
      { name: "Gold ornament", qty: 1.5, unit: "g", amount: 25384, gst_rate: 3, cgst: 380.76, sgst: 380.76 },
      { name: "Gold ornament", qty: 2.17, unit: "g", amount: 29077, gst_rate: 3, cgst: 436.16, sgst: 436.16 },
    ],
    total: 56094,
    exchange: { what: "old gold 2.170 g", amount: 25284 },
    payment: { cash: 18609 },
  });
  assert.equal(bill.kind, "cash");
  assert.equal(bill.exchange.amount, 25284);
  assert.deepEqual(bill.payment, { cash: 18609 });
  assert.ok(bill.warnings.some((w) => /exchange/.test(w)));
  const cash = { ...profile, cash: { ...profile.credit, party_ledger: "Cash Sales" } };
  const p = V.plan(bill, cash, ledgers, items);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(
    p.inventory.map((i) => [i.item, i.amount, i.desc]),
    [
      ["Jewellery", 25384, "Gold ornament 1.5 g"],
      ["Jewellery", 29077, "Gold ornament 2.17 g"],
    ]
  );
  assert.match(V.salesXml(bill, p, ledgers, C.AMRAPALI_CLIENT.seller), /<BASICUSERDESCRIPTION>Gold ornament 1\.5 g<\/BASICUSERDESCRIPTION>/);
});

test("purchases: the stock rule picks the item by rate; checks name the client", () => {
  const G = "23DDDDD4444D1Z";
  const cs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let tot = 0;
  for (let i = 0; i < G.length; i++) {
    const v = cs.indexOf(G[i]) * (i % 2 ? 2 : 1);
    tot += Math.floor(v / 36) + (v % 36);
  }
  const supplier = G + cs[(36 - (tot % 36)) % 36];
  const [b] = P.parseReply(
    JSON.stringify([{ pages: [1], supplier: { name: "Supplier One", gstin: supplier }, buyer_gstin: "", invoice_no: "S-1", date: "2026-11-02", items: [{ name: "Gold chain", hsn: "7113", qty: 10, unit: "g", amount: 60000, gst_rate: 3, cgst: 900, sgst: 900 }], total: 61800 }])
  );
  P.finishBill(b, C.AMRAPALI_CLIENT.seller.gstin, "Amrapali");
  assert.ok(b.warnings.some((w) => /Amrapali's GSTIN is not printed/.test(w)), b.warnings.join("; "));
  b.match = { ledger: "Supplier One" };
  const pat = { ...P.DEFAULT_PATTERN, rates: { 3: { purchase: "Purchase 3%", cgst: "Input CGST", sgst: "Input SGST", igst: "" } }, stock_rule: structuredClone(C.AMRAPALI_STOCK_RULE) };
  const p = P.plan(b, pat, ledgers, items, C.AMRAPALI_CLIENT.seller.gstin);
  assert.deepEqual(p.errors, []);
  assert.equal(p.mode, "item");
  assert.deepEqual(
    p.inventory.map((i) => [i.item, i.amount, i.qty]),
    [["Jewellery", 60000, 0]]
  );
  const xml = P.purchaseXml(b, p, ledgers, C.AMRAPALI_CLIENT.seller);
  assert.match(xml, /<STOCKITEMNAME>Jewellery<\/STOCKITEMNAME>/);
  assert.doesNotMatch(xml, /ACTUALQTY|<RATE>/);
  assert.match(xml, /<BASICUSERDESCRIPTION>Gold chain 10 g<\/BASICUSERDESCRIPTION>/);
});

test("prompts and the client's details", () => {
  const memo = M.memoPrompt("amrapali");
  assert.match(memo, /Amrapali Jewellers Ratna Showroom/);
  assert.match(memo, /Sr\.No\./);
  assert.doesNotMatch(memo, /S\.G\. Industrial/);
  assert.equal(M.memoPrompt("sg"), M.CASH_MEMO_PROMPT);
  const buy = P.purchasePrompt({ code: "amrapali", name: C.AMRAPALI_CLIENT.name, gstin: C.AMRAPALI_CLIENT.seller.gstin });
  assert.doesNotMatch(buy, /23ADWPG3214H1ZP|S\.G\. INDUSTRIAL/i);
  assert.match(buy, /23AOLPS5857G2ZH/);
  assert.match(buy, /16\. Jewellers' bills/);
  assert.match(buy, /Return the JSON array only\.\n$/);
  assert.equal(P.purchasePrompt({ code: "sg", name: "x", gstin: "y" }), P.PURCHASE_PROMPT);
  assert.equal(C.deskClient("amrapali").prefix, "amrapali-desk/");
  assert.equal(C.deskClient("nonsense").code, "sg");
  assert.equal(C.ruleItem(C.AMRAPALI_STOCK_RULE, 0.25), "Gems");
  assert.equal(C.ruleItem(C.AMRAPALI_STOCK_RULE, 18), "Gift 18%");
});

// ── how the bill was paid: the receipt entered with the sale ────────────────

test("payment received: one receipt, each way to its ledger; nothing received is a credit bill", () => {
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), gstr1());
  const b = byNo(r.bills);
  const payLedgers = C.PAY_MODES.map((m) => m.ledger);
  const led = new Map([...ledgers, ...payLedgers.map((n) => [n, { name: n }])]);
  const prof = structuredClone(profile);
  prof.credit.payments = structuredClone(C.DEFAULT_PAYMENTS);
  const two = { ...b.T001002, match: { ledger: "TEST TRADER TWO", status: "gstin", score: 1, candidates: [] } };
  const total = two.total;

  // credit bill: no receipt
  const p0 = V.plan(two, prof, led, items);
  assert.deepEqual(p0.errors, []);
  assert.equal(p0.receipt, null);
  assert.ok(p0.notes.some((n) => /credit bill/.test(n)));

  // cash + UPI + debit card, part of the bill: Dr each, Cr the party with what was received, against the bill
  const paid = { ...two, payment: { cash: 1000, upi: 2500.5, debit_card: 3000 } };
  const p1 = V.plan(paid, prof, led, items);
  assert.deepEqual(p1.errors, []);
  assert.equal(p1.receipt.amount, 6500.5);
  assert.deepEqual(
    p1.receipt.lines.map((l) => [l.ledger, l.dr, l.cr]),
    [
      ["Cash", 1000, 0],
      ["UPI Adjustment", 2500.5, 0],
      ["Debit Card Adjustment", 3000, 0],
      ["TEST TRADER TWO", 0, 6500.5],
    ]
  );
  assert.ok(p1.notes.some((n) => /stays due/.test(n)));
  const rx = V.receiptXml(p1.receipt);
  assert.match(rx, /<LEDGERNAME>TEST TRADER TWO<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes<\/ISPARTYLEDGER><ISLASTDEEMEDPOSITIVE>No<\/ISLASTDEEMEDPOSITIVE><AMOUNT>6500\.50<\/AMOUNT><BILLALLOCATIONS\.LIST><NAME>T001002<\/NAME><BILLTYPE>Agst Ref<\/BILLTYPE>/);
  assert.match(rx, /<LEDGERNAME>Cash<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>.*<AMOUNT>-1000\.00<\/AMOUNT>/);
  assert.match(rx, /<LEDGERNAME>UPI Adjustment<\/LEDGERNAME>.*<AMOUNT>-2500\.50<\/AMOUNT>/);
  assert.match(rx, /<LEDGERNAME>Debit Card Adjustment<\/LEDGERNAME>.*<AMOUNT>-3000\.00<\/AMOUNT>/);
  assert.match(p1.receipt.narration, /T001002.*Cash 1000\.00, UPI 2500\.50, Debit Card 3000\.00/);

  // bank transfer + credit card, the whole bill
  const p2 = V.plan({ ...two, payment: { bank: total - 100, credit_card: 100 } }, prof, led, items);
  assert.deepEqual(p2.errors, []);
  assert.deepEqual(p2.receipt.lines.slice(0, 2).map((l) => l.ledger), ["Bank Transfer Adjustment", "Credit Card Adjustment"]);
  assert.ok(!p2.notes.some((n) => /due/.test(n)));

  // more than the bill, a card not said which, a ledger not in Tally
  assert.ok(V.plan({ ...two, payment: { cash: total + 1 } }, prof, led, items).errors.some((e) => /more than the bill total/.test(e)));
  assert.ok(V.plan({ ...two, payment: { card: 500 } }, prof, led, items).errors.some((e) => /choose Credit Card or Debit Card/.test(e)));
  assert.ok(V.plan({ ...two, payment: { upi: 500 } }, prof, ledgers, items).errors.some((e) => /'UPI Adjustment' is not in Tally/.test(e)));

  // a handwritten bill's payment boxes in the desk's ways
  const m = C.paymentFromMemo({ cash: 100, upi: 50, cheque: 20, card: 30, balance: 999 });
  assert.deepEqual(m.payment, { cash: 100, upi: 50, bank: 20, card: 30 });
  assert.ok(m.notes.some((n) => /Cheque/.test(n)));

  // SG (no payment setup): nothing changes
  assert.equal(V.plan(paid, profile, led, items).receipt, null);
});

test("the IGST tick through a bill edit: tax moves between the heads, the voucher follows it", () => {
  const r = A.amrapaliSales(X.readXls(new Uint8Array(xlsBytes)), gstr1());
  const b = byNo(r.bills);
  const ctx = D.makeCtx({ profile, masters: null, memory: null, index: [], existing: null, seller: C.AMRAPALI_CLIENT.seller, company: "" });
  const bill = { ...b.T001007, id: "b7", batch_id: "x", match: { ledger: "TEST TRADER TWO" } };
  assert.equal(V.isInterState(bill, profile), false);
  const t = D.applyChanges(ctx, bill, { igst_tick: true });
  assert.equal(t.igst_tick, true);
  assert.equal(V.isInterState(t, profile), true);
  assert.equal(r2(t.igst), r2(bill.cgst + bill.sgst));
  assert.equal(t.extra.pos, undefined);
  const p = V.plan(t, profile, ledgers, items);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.lines.filter((l) => l.role === "tax").map((l) => l.ledger), ["IGST"]);
  assert.match(V.salesXml(t, p, ledgers, C.AMRAPALI_CLIENT.seller), /<PLACEOFSUPPLY>Rajasthan<\/PLACEOFSUPPLY>/);
  const u = D.applyChanges(ctx, t, { igst_tick: false });
  assert.equal(u.igst, 0);
  assert.equal(u.extra.pos, "Madhya Pradesh");
  assert.deepEqual(V.plan(u, profile, ledgers, items).lines.filter((l) => l.role === "tax").map((l) => l.ledger), ["CGST", "SGST"]);
});
