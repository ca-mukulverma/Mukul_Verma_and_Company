import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// GSTR-1 Table 12 rules for SG's HSN summary and the columnar sales register
// (docs/SG_DESK.md), made-up data only. Run: node --test tests/sg-desk/*.test.mjs
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const G = await jiti.import(path.join(root, "src/lib/sg-desk/gstr-hsn.ts"));
const R = await jiti.import(path.join(root, "src/lib/sg-desk/register.ts"));
const H = await jiti.import(path.join(root, "src/lib/sg-desk/hsn.ts"));

const row = (o) => ({ kind: "b2b", hsn: "7318", desc: "Bolts", uqc: "NOS", qty: 10, rate: 18, taxable: 1000, igst: 0, cgst: 90, sgst: 90, cess: 0, ...o });

test("one line per HSN and rate in each table, whatever the units", () => {
  const r = G.returnHsn([
    row({}),
    row({ uqc: "Kgs", qty: 5, taxable: 200, cgst: 18, sgst: 18 }),
    row({ uqc: "pcs", qty: 3, taxable: 100, cgst: 9, sgst: 9, desc: "" }),
    row({ rate: 12, taxable: 500, cgst: 30, sgst: 30, qty: 2 }),
    row({ kind: "b2c", taxable: 300, cgst: 27, sgst: 27, qty: 4 }),
  ]);
  assert.equal(r.b2b.length, 2); // 7318 @18 and 7318 @12
  assert.equal(r.b2c.length, 1);
  const l = r.b2b.find((x) => x.rate === 18);
  assert.equal(l.taxable, 1300);
  assert.equal(l.cgst, 117);
  assert.equal(l.uqc, "NOS"); // the unit with most value
  assert.equal(l.qty, 10); // only the NOS quantity
  assert.match(l.notes.join(" "), /other units/);
  assert.equal(r.problems.length, 0);
});

test("services take UQC NA and no quantity; units become GST UQC", () => {
  const r = G.returnHsn([row({ hsn: "998719", uqc: "Nos", qty: 3, desc: "Repair" }), row({ hsn: "84819090", uqc: "Mtr", qty: 7 }), row({ hsn: "39174000", uqc: "Coil", qty: 2 })]);
  const by = Object.fromEntries(r.b2b.map((l) => [l.hsn, l]));
  assert.equal(by["998719"].uqc, "NA");
  assert.equal(by["998719"].qty, 0);
  assert.equal(by["84819090"].uqc, "MTR");
  assert.equal(by["39174000"].uqc, "OTH");
  assert.deepEqual(G.toUqc("KGS"), ["KGS", false]);
  assert.deepEqual(G.toUqc("pairs"), ["PRS", false]);
  assert.deepEqual(G.toUqc("NOS-NUMBERS"), ["NOS", false]);
});

test("HSN digits and rates are checked", () => {
  const r4 = G.returnHsn([row({ hsn: "73" }), row({ hsn: "73.18" }), row({ kind: "b2c", hsn: "7318" }), row({ hsn: "", taxable: 50 }), row({ hsn: "7318", rate: 13, cgst: 65, sgst: 65 })], { digits: 4 });
  assert.equal(r4.problems.filter((p) => /4, 6 or 8 digits/.test(p)).length, 1); // "73"
  assert.ok(r4.b2b.some((l) => l.hsn === "7318")); // "73.18" cleaned
  assert.ok(r4.problems.some((p) => /HSN is missing/.test(p)));
  assert.ok(r4.problems.some((p) => /13% is not a GST rate/.test(p)));
  const r6 = G.returnHsn([row({ kind: "b2c", hsn: "7318" })], { digits: 6 });
  assert.ok(r6.problems.some((p) => /at least 6 digits/.test(p)));
  const r4c = G.returnHsn([row({ kind: "b2c", hsn: "7318" })], { digits: 4 });
  assert.equal(r4c.problems.length, 0);
});

test("a single HSN sheet is shared B2B / B2C by the bills, totals kept", () => {
  const bills = [
    { party: { gstin: "23AAACA1111A1Z0" }, taxable: 750, items: [{ hsn: "7318", gst_rate: 18, amount: 750 }] },
    { party: { gstin: "" }, taxable: 250, items: [{ hsn: "7318", gst_rate: 18, amount: 250 }] },
    { party: { gstin: "23AAACA1111A1Z0" }, taxable: 500, items: [{ hsn: "8481", gst_rate: 18, amount: 500 }] },
  ];
  const out = G.splitByBills([row({ kind: "all", qty: 8 }), row({ kind: "all", hsn: "8481", taxable: 500, cgst: 45, sgst: 45 })], bills);
  const b2b = out.filter((r) => r.kind === "b2b");
  const b2c = out.filter((r) => r.kind === "b2c");
  assert.equal(b2b.find((r) => r.hsn === "7318").taxable, 750);
  assert.equal(b2c.find((r) => r.hsn === "7318").taxable, 250);
  assert.equal(b2b.find((r) => r.hsn === "7318").qty + b2c.find((r) => r.hsn === "7318").qty, 8);
  assert.equal(b2b.find((r) => r.hsn === "8481").taxable, 500);
  assert.equal(b2c.filter((r) => r.hsn === "8481").length, 0);
  // cash memos go by GSTIN now
  assert.equal(H.kindFor({ party: { gstin: "" } }), "b2c");
  assert.equal(H.kindFor({ party: { gstin: "23AAACA1111A1Z0" } }), "b2b");
});

test("the return's Excel has hsn(b2b), hsn(b2c) and Check", async () => {
  const ExcelJS = (await import("exceljs")).default;
  const r = G.returnHsn([row({}), row({ kind: "b2c", hsn: "8481", taxable: 400, cgst: 36, sgst: 36 })]);
  const buf = await G.returnXlsx(r, { firm: "Test Firm", period: "November 2026" });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  assert.deepEqual(wb.worksheets.map((w) => w.name), ["hsn(b2b)", "hsn(b2c)", "Check"]);
  const b2c = wb.getWorksheet("hsn(b2c)");
  assert.equal(b2c.getRow(4).getCell(1).value, "HSN");
  assert.equal(b2c.getRow(5).getCell(1).value, "8481");
  assert.equal(b2c.getRow(5).getCell(7).value, 400);
  assert.equal(b2c.getRow(3).getCell(7).value, 400); // total taxable
});

test("columnar sales register from Tally vouchers", async () => {
  assert.deepEqual([...R.salesOnlyTypes([
    { name: "Sales", parent: "Sales" },
    { name: "GST Sales", parent: "Sales" },
    { name: "Cash Memo", parent: "Sales" },
    { name: "Receipt", parent: "Receipt" },
    { name: "Sales Order", parent: "Sales Order" },
  ])].sort(), ["cash memo", "gst sales", "sales"]);
  const masters = {
    groups: [{ name: "Sales Accounts", parent: "" }, { name: "Duties & Taxes", parent: "" }, { name: "Sundry Debtors", parent: "Current Assets" }],
    ledgers: [
      { name: "Sales GST 18%", parent: "Sales Accounts" },
      { name: "CGST", parent: "Duties & Taxes" },
      { name: "SGST", parent: "Duties & Taxes" },
      { name: "Round Off", parent: "Indirect Expenses" },
      { name: "Alpha Ltd", parent: "Sundry Debtors", gstin: "23AAACA1111A1Z0" },
    ],
  };
  const v = (no, date, extra = {}) => ({
    date, voucher_type: "GST Sales", number: no, party: "Alpha Ltd", buyer_name: "", cancelled: false, optional: false,
    ledgers: [
      { ledger: "Alpha Ltd", amount: -1180, is_party: true },
      { ledger: "CGST", amount: 90 },
      { ledger: "SGST", amount: 90 },
    ],
    items: [{ item: "Bolt", qty: 10, amount: 1000, allocations: [{ ledger: "Sales GST 18%", amount: 1000 }] }],
    ...extra,
  });
  const reg = R.buildRegister([v("2", "2026-11-05"), v("1", "2026-11-02"), v("3", "2026-11-03", { cancelled: true })], masters);
  assert.equal(reg.rows.length, 2);
  assert.equal(reg.rows[0].number, "1");
  assert.deepEqual(reg.columns, ["Sales GST 18%", "CGST", "SGST"]);
  assert.equal(reg.rows[0].gross, 1180);
  assert.equal(reg.rows[0].gstin, "23AAACA1111A1Z0");
  assert.equal(reg.totals.cols["Sales GST 18%"], 2000);
  assert.equal(reg.totals.gross, 2360);
  const buf = await R.registerXlsx(reg, { company: "SG", from: "2026-11-01", to: "2026-11-30" });
  assert.ok(buf.byteLength > 1000);
});
