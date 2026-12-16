import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// SG Desk purchase bills and the GSTR-2B reconciliation (src/lib/sg-desk/purchase.ts), made-up data only.
// Run: node --test tests/sg-desk/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const P = await jiti.import(path.join(root, "src/lib/sg-desk/purchase.ts"));
const T = await jiti.import(path.join(root, "src/lib/sg-desk/tally.ts"));
const { Tree } = await jiti.import(path.join(root, "src/lib/sg-desk/tree.ts"));

function gstin(body) {
  const cs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let tot = 0;
  for (let i = 0; i < body.length; i++) {
    const v = cs.indexOf(body[i]) * (i % 2 ? 2 : 1);
    tot += Math.floor(v / 36) + (v % 36);
  }
  return body + cs[(36 - (tot % 36)) % 36];
}
const SG = "23ADWPG3214H1ZP";
const LOCAL = gstin("23AAAAA1111A1Z");
const OUTSIDE = gstin("19BBBBB2222B1Z");

const reply = JSON.stringify([
  {
    pages: [2],
    supplier: { name: "Tyre House", gstin: LOCAL },
    buyer_gstin: SG,
    invoice_no: "INV-885",
    date: "02/09/2026",
    items: [{ name: "155R13 TYRE", hsn: "4011", qty: 2, unit: "Nos", rate: 3177.965, amount: 6355.93, gst_rate: 18, cgst: 572.03, sgst: 572.03 }],
    taxable: 6355.93,
    cgst: 572.03,
    sgst: 572.03,
    round_off: 0.01,
    total: 7500,
    confidence: "high",
  },
  {
    pages: [3, 4],
    copies: 2,
    supplier: { name: "Plastics Pvt Ltd", gstin: OUTSIDE },
    buyer_gstin: SG,
    invoice_no: "IN0000014770",
    date: "2026-11-25",
    items: [{ name: "Gloves", hsn: "61161000", qty: 2520, unit: "PAA", rate: 26.75, amount: 67410, gst_rate: 5, igst: 3370.5 }],
    igst: 3370.5,
    round_off: 0.5,
    total: 70781,
  },
]);

test("Claude's reply becomes purchase bills; figures add up", () => {
  const bills = P.parseReply("```json\n" + reply + "\n```");
  assert.equal(bills.length, 2);
  const [a, b] = bills;
  assert.equal(a.date, "2026-09-02");
  assert.equal(a.taxable, 6355.93);
  assert.equal(a.round_off, 0.01);
  assert.deepEqual(a.warnings, []);
  assert.equal(b.igst, 3370.5);
  assert.equal(b.copies, 2);
  assert.deepEqual(b.pages, [3, 4]);
  assert.equal(b.round_off, 0.5);
  assert.ok(!b.warnings.some((w) => /state/.test(w)), b.warnings.join("|"));
});

test("checks: wrong tax head, SG read as supplier, figures not adding up", () => {
  const [bill] = P.parseReply(JSON.stringify([{ supplier: { name: "X", gstin: OUTSIDE }, buyer_gstin: SG, invoice_no: "7", date: "2026-11-01", items: [{ name: "a", hsn: "1", amount: 100, gst_rate: 18, cgst: 9, sgst: 9 }], total: 150 }]));
  assert.ok(bill.warnings.some((w) => /another state/.test(w)));
  assert.ok(bill.warnings.some((w) => /does not reach the bill total/.test(w)));
  const [own] = P.parseReply(JSON.stringify([{ supplier: { name: "SG", gstin: SG }, invoice_no: "1", date: "2026-11-01", items: [], total: 10 }]));
  assert.ok(own.warnings.some((w) => /SG's own GSTIN/.test(w)));
});

const groups = [
  { name: "Purchase Accounts", parent: "" },
  { name: "Duties & Taxes", parent: "" },
  { name: "Sundry Creditors", parent: "" },
  { name: "Indirect Expenses", parent: "" },
];
const ledgers = [
  { name: "Purchase 18%", parent: "Purchase Accounts" },
  { name: "Purchase 5%", parent: "Purchase Accounts" },
  { name: "Purchase IGST 5%", parent: "Purchase Accounts" },
  { name: "Input CGST 9%", parent: "Duties & Taxes", gst_duty_head: "Central Tax" },
  { name: "Input SGST 9%", parent: "Duties & Taxes", gst_duty_head: "State Tax" },
  { name: "Input IGST 5%", parent: "Duties & Taxes", gst_duty_head: "Integrated Tax" },
  { name: "Input CGST 2.5%", parent: "Duties & Taxes", gst_duty_head: "Central Tax" },
  { name: "Input SGST 2.5%", parent: "Duties & Taxes", gst_duty_head: "State Tax" },
  { name: "Round Off", parent: "Indirect Expenses" },
  { name: "Tyre House", parent: "Sundry Creditors", gstin: LOCAL, billwise: true },
  { name: "Plastics Pvt Ltd", parent: "Sundry Creditors", gstin: OUTSIDE, billwise: true },
];
const tree = new Tree(groups, ledgers);
const lmap = new Map(ledgers.map((l) => [l.name, l]));

test("pattern from ledger names, plan balances, XML is a purchase with the supplier's invoice", () => {
  const pat = P.suggestPattern(ledgers, tree);
  assert.equal(pat.rates["18"].purchase, "Purchase 18%");
  assert.equal(pat.rates["18"].cgst, "Input CGST 9%");
  assert.equal(pat.rates["5"].purchase_igst, "Purchase IGST 5%");
  assert.equal(pat.rates["5"].igst, "Input IGST 5%");
  assert.equal(pat.roundoff_ledger, "Round Off");
  const [a, b] = P.parseReply(reply);
  for (const x of [a, b]) P.rematch(x, ledgers, tree, { party: {}, item: {}, hsn: {} }, []);
  assert.equal(a.match.ledger, "Tyre House");
  const pa = P.plan(a, pat, lmap, new Map(), SG);
  assert.deepEqual(pa.errors, []);
  assert.deepEqual(pa.lines.map((l) => [l.ledger, l.dr, l.cr]), [
    ["Tyre House", 0, 7500],
    ["Purchase 18%", 6355.93, 0],
    ["Input CGST 9%", 572.03, 0],
    ["Input SGST 9%", 572.03, 0],
    ["Round Off", 0.01, 0],
  ]);
  const pb = P.plan(b, pat, lmap, new Map(), SG);
  assert.deepEqual(pb.errors, []);
  assert.ok(pb.inter_state);
  assert.equal(pb.lines[1].ledger, "Purchase IGST 5%");
  const xml = P.purchaseXml(a, pa, lmap, { gstin: SG, state: "Madhya Pradesh" });
  assert.match(xml, /<VOUCHER VCHTYPE="Purchase" ACTION="Create"/);
  assert.match(xml, /<REFERENCE>INV-885<\/REFERENCE><REFERENCEDATE>20260902<\/REFERENCEDATE>/);
  assert.match(xml, /<LEDGERNAME>Tyre House<\/LEDGERNAME><ISDEEMEDPOSITIVE>No<\/ISDEEMEDPOSITIVE>.*<AMOUNT>7500.00<\/AMOUNT><BILLALLOCATIONS.LIST><NAME>INV-885<\/NAME><BILLTYPE>New Ref<\/BILLTYPE>/);
  assert.match(xml, /<LEDGERNAME>Purchase 18%<\/LEDGERNAME><ISDEEMEDPOSITIVE>Yes<\/ISDEEMEDPOSITIVE>.*<AMOUNT>-6355.93<\/AMOUNT>/);
  assert.equal((xml.match(/<VOUCHER /g) ?? []).length, 1);
});

const doc = (o) => ({ supplier: "", taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, itcAvailable: true, rcm: false, kind: "B2B", ...o });
const row = (o) => ({ guid: o.number, voucher_type: "Purchase", party: "", taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, note: false, ...o });

test("2B status of a bill before entering it", () => {
  const [a] = P.parseReply(reply);
  const docs = [doc({ gstin: LOCAL, invNo: "INV/885", date: "2026-09-02", taxable: 6355.93, cgst: 572.03, sgst: 572.03, period: "2026-09" })];
  const s = P.twoBStatus(a, docs, ["2026-09"]);
  assert.equal(s.status, "in_2b");
  assert.equal(s.period, "2026-09");
  assert.equal(P.twoBStatus(a, [], ["2026-10"]).status, "not_in_2b");
  const off = P.twoBStatus(a, [{ ...docs[0], taxable: 6000 }], ["2026-09"]);
  assert.equal(off.status, "differs");
});

test("reconciliation, then the record: cleared when entered / when reported", () => {
  const docs = [
    doc({ gstin: LOCAL, invNo: "A-1", date: "2026-09-03", taxable: 100, cgst: 9, sgst: 9, period: "2026-09" }),
    doc({ gstin: LOCAL, invNo: "A-2", date: "2026-08-28", taxable: 200, cgst: 18, sgst: 18, period: "2026-09" }), // late bill of August
    doc({ gstin: OUTSIDE, invNo: "B-9", date: "2026-09-10", taxable: 50, igst: 2.5, period: "2026-09" }),
  ];
  const rows = [
    row({ number: "1", ref: "A1", date: "2026-09-04", gstin: LOCAL, taxable: 100, cgst: 9, sgst: 9 }),
    row({ number: "2", ref: "A-2", date: "2026-08-30", gstin: LOCAL, taxable: 200, cgst: 18, sgst: 18 }),
    row({ number: "3", ref: "C-5", date: "2026-09-20", gstin: OUTSIDE, taxable: 80, igst: 4 }),
    row({ number: "4", ref: "C-6", date: "2026-10-02", gstin: OUTSIDE, taxable: 10, igst: 0.5 }), // October: its 2B not loaded
  ];
  const r1 = P.reconcile(docs, rows, ["2026-09"]);
  const st = (s) => r1.filter((r) => r.status === s);
  assert.equal(st("matched").length, 2);
  assert.ok(st("matched").find((r) => r.doc.invNo === "A-2").other_month === false);
  assert.deepEqual(st("2b_only").map((r) => r.doc.invNo), ["B-9"]);
  assert.deepEqual(st("tally_only").map((r) => r.tally.ref), ["C-5"]);
  const { record } = P.updateRecord(null, r1, { by: "me", months: ["2026-09"], from: "2026-08-01", to: "2026-12-16", now: 1 });
  assert.equal(Object.values(record.items).filter((i) => i.open).length, 2);

  // next check: B-9 entered in Tally (in October), C-5 now in the October 2B
  const docs2 = [...docs, doc({ gstin: OUTSIDE, invNo: "C-5", date: "2026-09-20", taxable: 80, igst: 4, period: "2026-10" })];
  const rows2 = [...rows, row({ number: "7", ref: "B9", date: "2026-10-05", gstin: OUTSIDE, taxable: 50, igst: 2.5 })];
  const r2 = P.reconcile(docs2, rows2, ["2026-09", "2026-10"]);
  assert.ok(r2.find((r) => r.doc?.invNo === "B-9").other_month);
  const u = P.updateRecord(record, r2, { by: "me", months: ["2026-09", "2026-10"], from: "2026-08-01", to: "2026-12-16", now: 2 });
  assert.equal(u.cleared.length, 2);
  const how = Object.fromEntries(u.cleared.map((i) => [i.no, i.cleared_how]));
  assert.match(how["B-9"], /entered in Tally: Purchase 7 dated 2026-10-05/);
  assert.match(how["C-5"], /now in GSTR-2B of 2026-10/);
  // C-6 (October) is now checked against the October 2B and is missing there
  assert.ok(Object.values(u.record.items).some((i) => i.open && i.no === "C-6"));
  assert.equal(u.record.runs.length, 2);
});

test("an entered bill clears its 2B line at once", () => {
  const rec = P.emptyRecord();
  rec.items["2b_only:" + P.billKey(LOCAL, "INV-885")] = { key: "x", side: "2b_only", open: true };
  const [a] = P.parseReply(reply);
  assert.ok(P.clearEntered(rec, a, "entered from SG Desk"));
  assert.equal(Object.values(rec.items)[0].open, false);
});

test("Tally purchase voucher -> reconciliation row (supplier invoice from REFERENCE)", () => {
  const v = T.parseVoucher(
    T.parseReply(
      `<VOUCHER><DATE>20260904</DATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME><VOUCHERNUMBER>12</VOUCHERNUMBER><REFERENCE>A/1</REFERENCE><PARTYLEDGERNAME>Tyre House</PARTYLEDGERNAME>` +
        `<ALLLEDGERENTRIES.LIST><LEDGERNAME>Tyre House</LEDGERNAME><AMOUNT>118.00</AMOUNT></ALLLEDGERENTRIES.LIST>` +
        `<ALLLEDGERENTRIES.LIST><LEDGERNAME>Purchase 18%</LEDGERNAME><AMOUNT>-100.00</AMOUNT></ALLLEDGERENTRIES.LIST>` +
        `<ALLLEDGERENTRIES.LIST><LEDGERNAME>Input CGST 9%</LEDGERNAME><AMOUNT>-9.00</AMOUNT></ALLLEDGERENTRIES.LIST>` +
        `<ALLLEDGERENTRIES.LIST><LEDGERNAME>Input SGST 9%</LEDGERNAME><AMOUNT>-9.00</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER>`
    )
  );
  const r = P.tallyRow(v, lmap, tree);
  assert.equal(r.ref, "A/1");
  assert.equal(r.gstin, LOCAL);
  assert.equal(r.taxable, 100);
  assert.equal(r.cgst, 9);
  // learned pattern from it
  const pat = P.learnPattern([v], ledgers, tree, P.DEFAULT_PATTERN, new Set(["purchase"]));
  assert.equal(pat.rates["18"].purchase, "Purchase 18%");
  assert.equal(pat.learned_from, 1);
  assert.equal(pat.number, "auto");
});

test("GSTR-2B Excel from the portal (as a party gives it): month from 'Read me', B2B and CDNR sheets", () => {
  const sheets = {
    "Read me": [["Goods and Services Tax - GSTR-2B"], [], ["Financial Year", "2026-27"], ["Tax Period", "November"], ["GSTIN", SG]],
    "ITC Available": [["summary"]],
    B2B: [
      ["Goods and Services Tax - GSTR 2B"],
      ["Taxable inward supplies received from registered persons"],
      ["GSTIN of supplier", "Trade/Legal name", "Invoice Details", null, null, null, null, null, "Taxable Value (₹)", "Tax Amount", null, null, null, "GSTR-1/IFF/GSTR-5 Period", "GSTR-1/IFF/GSTR-5 Filing Date", "ITC Availability"],
      [null, null, "Invoice number", "Invoice type", "Invoice Date", "Invoice Value(₹)", "Place of supply", "Supply Attract Reverse Charge", null, "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)", null, null, null],
      [LOCAL, "Tyre House", "INV-885", "Regular", "02/09/2026", 7500, "Madhya Pradesh", "No", 6355.93, 0, 572.03, 572.03, 0, "Nov'26", "11/12/2026", "Yes"],
      [OUTSIDE, "Plastics", "IN0000014770", "Regular", "25/11/2026", "70,781.00", "Madhya Pradesh", "No", "67,410.00", "3,370.50", 0, 0, 0, "Nov'26", "11/12/2026", "Yes"],
    ],
    "B2B-CDNR": [
      ["GSTIN of supplier", "Trade/Legal name", "Credit note/Debit note details", null, null, null, null, null, null, "Taxable Value (₹)", "Tax Amount"],
      [null, null, "Note number", "Note type", "Note Supply type", "Note date", "Note Value (₹)", "Place of supply", "Supply Attract Reverse Charge", null, "Integrated Tax(₹)", "Central Tax(₹)", "State/UT Tax(₹)", "Cess(₹)"],
      [LOCAL, "Tyre House", "CN-4", "Credit Note", "Regular", "20/11/2026", 118, "Madhya Pradesh", "No", 100, 0, 9, 9, 0],
    ],
  };
  const r = P.twoBFromExcel(sheets);
  assert.equal(r.month, "2026-11");
  assert.equal(r.gstin, SG);
  assert.deepEqual(r.sheets, ["B2B", "B2B-CDNR"]);
  assert.equal(r.docs.length, 3);
  const [a, b, c] = r.docs;
  assert.deepEqual([a.invNo, a.date, a.taxable, a.cgst, a.igst], ["INV-885", "2026-09-02", 6355.93, 572.03, 0]);
  assert.deepEqual([b.taxable, b.igst], [67410, 3370.5]);
  assert.deepEqual([c.kind, c.taxable, c.cgst], ["CDNR", -100, -9]);
  // and it matches like the JSON does
  const [bill] = P.parseReply(reply);
  assert.equal(P.twoBStatus(bill, r.docs, [r.month]).status, "in_2b");
  // no "Read me": month left to the person
  assert.equal(P.twoBFromExcel({ B2B: sheets.B2B }).month, "");
});
