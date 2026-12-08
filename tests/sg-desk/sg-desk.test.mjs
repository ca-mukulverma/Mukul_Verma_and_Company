import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// SG Desk's logic (src/lib/sg-desk, docs/SG_DESK.md) with made-up data only:
// GSTR-1 Excel, HSN check, learning SG's pattern, the vouchers' XML and
// reading Tally's replies. Run: node --test tests/sg-desk/*.test.mjs

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const X = await jiti.import(path.join(root, "src/lib/sg-desk/excel.ts"));
const H = await jiti.import(path.join(root, "src/lib/sg-desk/hsn.ts"));
const L = await jiti.import(path.join(root, "src/lib/sg-desk/learner.ts"));
const V = await jiti.import(path.join(root, "src/lib/sg-desk/voucher.ts"));
const T = await jiti.import(path.join(root, "src/lib/sg-desk/tally.ts"));
const M = await jiti.import(path.join(root, "src/lib/sg-desk/matcher.ts"));
const D = await jiti.import(path.join(root, "src/lib/sg-desk/desk.ts"));
const C = await jiti.import(path.join(root, "src/lib/sg-desk/cashmemo.ts"));

function gstin(body) {
  const cs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let tot = 0;
  for (let i = 0; i < body.length; i++) {
    const v = cs.indexOf(body[i]) * (i % 2 ? 2 : 1);
    tot += Math.floor(v / 36) + (v % 36);
  }
  return body + cs[(36 - (tot % 36)) % 36];
}
const NEW_GST = gstin("23AABCA1234K1Z");
const TS_GST = gstin("36AAFCC9876L1Z");

const GSTR1 = [
  ["S.G INDUSTRIAL TRADERS"],
  ["GSTR-1 Sales"],
  [],
  ["GSTIN", "Customer Name", "State Code", "State Name", "Invoice Details", "", "", "Total Tax%", "Taxable Value", "Central Tax", "State/UT Tax", "Integrated Tax", "Cess Amt"],
  ["", "", "", "", "Invoice Number", "Invoice date", "Invoice Value", "", "", "Central Tax Amount", "State/UT Tax Amount", "Integrated Tax Amount", ""],
  ["23AAACA1111A1Z0", "ALPHA ENGINEERING BHOPAL PVT LTD", "23", "Madhya Pradesh", "SGIT/2627/844", "05-11-2026", 6300, 5, 6000, 150, 150, 0, 0],
  ["", "GAMMA HYDRO PVT. LTD.", "23", "Madhya Pradesh", "SGIT/2627/845", "06-11-2026", 1705, 18, 1000, 90, 90, 0, 0],
  ["", "", "", "", "", "", "", 5, 500, 12.5, 12.5, 0, 0],
  [NEW_GST, "OMEGA BUILDERS & COLONIZERS CO.", "23", "Madhya Pradesh", "SGIT/2627/846", "07-11-2026", 2360, 18, 2000, 180, 180, 0, 0],
  [TS_GST, "SIGMA ENGINEERING WORKS", "36", "Telangana", "SGIT/2627/847", "08-11-2026", 1050, 5, 1000, 0, 0, 50, 0],
  [TS_GST, "SIGMA ENGINEERING WORKS", "36", "Telangana", "SGIT/2627/848", "09-11-2026", 2100, 5, 2000, 0, 0, 100, 0],
  ["Total", "", "", "", "", "", 13515],
];
const HSN = [
  ["Summary For HSN(12)"],
  ["No. of HSN", "", "", "", "Total Value", "", "Total Taxable Value", "Total Integrated Tax", "Total Central Tax", "Total State/UT Tax", "Total Cess"],
  [3, "", "", "", 13515, "", 12500, 150, 432.5, 432.5, 0],
  ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"],
  ["8424", "FIRE EXTINGUISHER", "NOS-NUMBERS", 10, 2360, 18, 2000, 0, 180, 180, 0],
  ["9020", "BREATHING APPARATUS", "NOS-NUMBERS", 2, 1180, 18, 1000, 0, 90, 90, 0],
  ["6506", "SAFETY HELMET", "NOS-NUMBERS", 150, 9975, 5, 9500, 150, 162.5, 162.5, 0],
];
const SHEETS = { gstr1: GSTR1, hsn: HSN };

const GROUPS = [
  { name: "Sundry Debtors", parent: "" },
  { name: "Sales Accounts", parent: "" },
  { name: "Duties & Taxes", parent: "" },
  { name: "Cash-in-hand", parent: "" },
];
const led = (name, parent, head = "", extra = {}) => ({ name, parent, gst_duty_head: head, tax_rate: 0, billwise: true, state: "", aliases: [], gstin: "", ...extra });
const LEDGERS = [
  led("Alpha Engineering Bhopal Pvt Ltd", "Sundry Debtors", "", { gstin: "23AAACA1111A1Z0", state: "Madhya Pradesh" }),
  led("Gamma Hydro Pvt. Ltd.", "Sundry Debtors", "", { state: "Madhya Pradesh" }),
  led("Walk In 1", "Sundry Debtors"),
  led("Gst Sales 18%", "Sales Accounts"),
  led("Gst Sales 5%", "Sales Accounts"),
  led("Transportation Charges 18% SALES", "Sales Accounts"),
  led("OUTPUT CGST 9%", "Duties & Taxes", "Central Tax"),
  led("OUTPUT SGST 9%", "Duties & Taxes", "State Tax"),
  led("OUTPUT CGST 2.5%", "Duties & Taxes", "Central Tax"),
  led("OUTPUT SGST 2.5%", "Duties & Taxes", "State Tax"),
  led("Cash", "Cash-in-hand"),
];
const VTYPES = [
  { name: "Sales", parent: "Sales" },
  { name: "Receipt", parent: "Receipt" },
];
const vch = (no, party, rate = 5) => {
  const lines =
    rate === 5
      ? [[party, -1050, true], ["Gst Sales 5%", 1000, false], ["OUTPUT CGST 2.5%", 25, false], ["OUTPUT SGST 2.5%", 25, false]]
      : [[party, -1180, true], ["Gst Sales 18%", 1000, false], ["OUTPUT CGST 9%", 90, false], ["OUTPUT SGST 9%", 90, false]];
  return {
    date: "2026-10-01",
    voucher_type: "Sales",
    number: no,
    party,
    narration: "",
    view: "Invoice Voucher View",
    is_invoice: true,
    items: [],
    ledgers: lines.map(([ledger, amount, is_party]) => ({ ledger, amount, is_party, bills: [], tag: "LEDGERENTRIES.LIST" })),
  };
};
const learned = () =>
  L.learn(
    GROUPS,
    LEDGERS,
    VTYPES,
    [...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => vch(`SGIT/2627/${i}`, "Alpha Engineering Bhopal Pvt Ltd", i % 2 ? 5 : 18)), ...[1, 2, 3, 4].map((i) => vch(String(i).padStart(2, "0"), "Walk In 1"))],
    { name: "SG", state: "Madhya Pradesh" }
  );
const ledgerMap = () => new Map(LEDGERS.map((l) => [l.name, l]));

test("GSTR-1 Excel: one bill per invoice, continuation rows, totals", () => {
  const g = X.gstr1Bills(SHEETS);
  assert.equal(g.sheet, "gstr1");
  assert.equal(g.bills.length, 5);
  const by = Object.fromEntries(g.bills.map((b) => [b.bill_no, b]));
  assert.equal(by["SGIT/2627/845"].items.length, 2);
  assert.equal(by["SGIT/2627/844"].date, "2026-11-05");
  assert.equal(by["SGIT/2627/847"].inter_state, true);
  assert.equal(Math.round(g.bills.reduce((a, b) => a + b.total, 0) * 100) / 100, 13515);
});

test("HSN sheet read and matched to the bills; transport stays inside them", () => {
  const h = H.readHsn(SHEETS);
  assert.equal(h.rows.length, 3);
  const bills = X.gstr1Bills(SHEETS).bills.map((b, i) => ({ ...b, id: `x.${i}`, batch_id: "x", seq: i }));
  const batch = { id: "x", kind: "credit", filename: "g.xlsx", file: "", created_at: 0, created_by: "t", info: { hsn: h }, bills, next_seq: 5 };
  assert.equal(D.creditHsnCheck(batch).ok, true, D.creditHsnCheck(batch).message);
  // transport typed on 845 is inside the Excel's 18% value: bill and HSN unchanged
  const b = bills[1];
  Object.assign(b, { transport: 200, transport_rate: 18 });
  X.finalise(b);
  assert.equal(b.total, 1705);
  assert.deepEqual(b.warnings.filter((w) => /Transport/.test(w)), []);
  const hc = D.creditHsnCheck(batch);
  assert.equal(hc.ok, true, hc.message);
  assert.equal(hc.hsn.taxable, 12500);
  // more than the value at that rate is flagged
  Object.assign(b, { transport: 1200 });
  X.finalise(b);
  assert.ok(b.warnings.some((w) => /more than the value at GST 18%/.test(w)));
});

test("learner: cash memos found by number series; plan = Sales + cash Receipt", () => {
  const p = learned();
  assert.equal(p.credit.count, 8);
  assert.equal(p.cash.count, 4);
  assert.equal(p.cash.match_party_ledger, true);
  assert.equal(p.cash.party_ledger, "");
  assert.match(p.credit.narration_template, /\{bill_no\}/);
  const memo = { kind: "cash", bill_no: "05", date: "2026-12-01", party: { name: "Walk In 1" }, match: { ledger: "Walk In 1" }, items: [{ gst_rate: 5, amount: 1000, cgst: 25, sgst: 25 }], cgst: 25, sgst: 25, igst: 0, total: 1050, round_off: 0 };
  const pl = V.plan(memo, p, ledgerMap(), new Map());
  assert.deepEqual(pl.errors, []);
  assert.equal(pl.party_ledger, "Walk In 1");
  assert.deepEqual(pl.receipt.lines, [
    { ledger: "Cash", dr: 1050, cr: 0 },
    { ledger: "Walk In 1", dr: 0, cr: 1050 },
  ]);
  assert.deepEqual(V.plan({ ...memo, match: {} }, p, ledgerMap(), new Map()).errors, ["Party ledger not selected."]);
});

test("credit bill with transport: ledgers, tax and the voucher XML", () => {
  const p = learned();
  const b = X.gstr1Bills(SHEETS).bills.find((x) => x.bill_no === "SGIT/2627/845");
  Object.assign(b, { kind: "credit", match: { ledger: "Gamma Hydro Pvt. Ltd." }, transport: 200, transport_rate: 18 });
  X.finalise(b);
  assert.equal(b.total, 1705);
  const pl = V.plan(b, p, ledgerMap(), new Map());
  assert.deepEqual(pl.errors, []);
  const cr = Object.fromEntries(pl.lines.filter((l) => l.cr).map((l) => [l.ledger, l.cr]));
  // transport comes out of the 18% goods value; tax and total stay as in the Excel
  assert.equal(cr["Transportation Charges 18% SALES"], 200);
  assert.equal(cr["Gst Sales 18%"], 800);
  assert.equal(cr["Gst Sales 5%"], 500);
  assert.equal(cr["OUTPUT CGST 9%"], 90);
  assert.equal(pl.lines.find((l) => l.role === "party").dr, 1705);
  assert.match(V.plan({ ...b, transport: 1500 }, p, ledgerMap(), new Map()).errors.join(), /more than the bill's value at GST 18%/);
  const dr = pl.lines.filter((l) => l.dr).reduce((a, l) => a + l.dr, 0);
  const crs = pl.lines.filter((l) => l.cr).reduce((a, l) => a + l.cr, 0);
  assert.equal(Math.round((dr - crs) * 100), 0);
  const xml = V.salesXml(b, pl, ledgerMap(), { ...D.DEFAULT_SELLER, state: "Madhya Pradesh", gstin: "23ADWPG3214H1ZP" });
  assert.match(xml, /<GSTREGISTRATION[^>]*>Madhya Pradesh Registration<\/GSTREGISTRATION>/);
  assert.match(xml, /<CMPGSTIN>23ADWPG3214H1ZP<\/CMPGSTIN>/);
  assert.match(xml, /<VOUCHERNUMBER>SGIT\/2627\/845<\/VOUCHERNUMBER>/);
  assert.match(xml, /ACTION="Create"/);
  assert.match(V.salesXml(b, pl, ledgerMap(), null, "guid-1"), /ACTION="Alter"[^>]*REMOTEID="guid-1"|REMOTEID="guid-1"[^>]*ACTION="Alter"/);
});

test("Tally replies: undeclared UDF tags, vouchers, import answer", () => {
  const reply = `<ENVELOPE><BODY><DATA><COLLECTION>
    <VOUCHER REMOTEID="g-1" VCHTYPE="Sales"><DATE>20261105</DATE><GUID>g-1</GUID><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>
      <VOUCHERNUMBER>SGIT/2627/844</VOUCHERNUMBER><PARTYLEDGERNAME>Alpha &amp; Co</PARTYLEDGERNAME><UDF:NOTE.LIST>x</UDF:NOTE.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Alpha &amp; Co</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-6300.00</AMOUNT></ALLLEDGERENTRIES.LIST>
      <ALLLEDGERENTRIES.LIST><LEDGERNAME>Gst Sales 5%</LEDGERNAME><AMOUNT>6000.00</AMOUNT></ALLLEDGERENTRIES.LIST>
    </VOUCHER></COLLECTION></DATA></BODY></ENVELOPE>`;
  const root = T.parseReply(reply);
  const vs = [...(function* walk(e) {
    if (e.tag === "VOUCHER") yield e;
    for (const c of e.children) yield* walk(c);
  })(root)].map(T.parseVoucher);
  assert.equal(vs.length, 1);
  assert.equal(vs[0].number, "SGIT/2627/844");
  assert.equal(vs[0].date, "2026-11-05");
  assert.equal(vs[0].guid, "g-1");
  assert.equal(vs[0].party, "Alpha & Co");
  const r = T.parseImportResponse("<RESPONSE><CREATED>1</CREATED><ALTERED>0</ALTERED><ERRORS>0</ERRORS><LASTVCHID>77</LASTVCHID></RESPONSE>");
  assert.equal(r.created, 1);
  assert.equal(r.errors, 0);
});

test("GSTIN check digit, cash memo reply, Excel round trip", async () => {
  assert.equal(M.gstinValid(NEW_GST), true);
  assert.equal(M.gstinValid(NEW_GST.slice(0, 14) + (NEW_GST[14] === "A" ? "B" : "A")), false);
  const memos = C.parseJsonReply('Here:\n```json\n[{"page":1,"bill_no":"07","date":"2026-12-02","party":{"name":"Cash"},"items":[{"name":"Helmet","qty":2,"amount":200,"gst_rate":18}],"cgst":18,"sgst":18,"total":236}]\n```');
  assert.equal(memos.length, 1);
  const bill = C.memoToBill(memos[0]);
  assert.equal(bill.kind, "cash");
  assert.equal(bill.total, 236);

  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  for (const [name, rows] of Object.entries(SHEETS)) {
    const ws = wb.addWorksheet(name);
    for (const r of rows) ws.addRow(r);
  }
  const buf = await wb.xlsx.writeBuffer();
  const sheets = await X.readSheets(buf);
  assert.equal(X.gstr1Bills(sheets).bills.length, 5);
  const h = H.readHsn(sheets);
  assert.equal(h.rows.length, 3);
  const out = await H.saveXlsx(h, buf, H.merge(h.rows));
  const back = await X.readSheets(out);
  assert.deepEqual(Object.keys(back), ["hsn"]);
  assert.equal(H.readHsn(back).rows.length, 3);
});

test("party ledger: name match % and GSTIN check", () => {
  const ctx = D.makeCtx({ profile: null, masters: { groups: GROUPS, ledgers: LEDGERS, items: [], units: [], godowns: [], vtypes: VTYPES }, memory: null, index: [], existing: null, seller: D.DEFAULT_SELLER, company: "" });
  assert.equal(D.nameMatch(ctx, "GAMMA HYDRO PVT. LTD.", "Gamma Hydro Pvt. Ltd."), 100);
  const close = D.nameMatch(ctx, "ALPHA ENGG BHOPAL PVT LTD", "Alpha Engineering Bhopal Pvt Ltd");
  assert.ok(close > 50 && close < 100, String(close));
  assert.ok(D.nameMatch(ctx, "SIGMA WORKS", "Walk In 1") < 50);
  assert.equal(D.gstinCheck("23AAACA1111A1Z0", "23aaaca1111a1z0").code, "same");
  assert.equal(D.gstinCheck("23AAACA1111A1Z0", NEW_GST).code, "differs");
  assert.equal(D.gstinCheck("23AAACA1111A1Z0", "").code, "ledger-none");
  assert.equal(D.gstinCheck("", NEW_GST).code, "bill-none");
});
