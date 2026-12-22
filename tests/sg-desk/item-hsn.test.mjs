import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Amrapali: HSN by stock item (docs/AMRAPALI_DESK.md). Made-up data only.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const I = await jiti.import(path.join(root, "src/lib/sg-desk/item-hsn.ts"));
const C = await jiti.import(path.join(root, "src/lib/sg-desk/clients.ts"));
const D = await jiti.import(path.join(root, "src/lib/sg-desk/desk.ts"));
const G = await jiti.import(path.join(root, "src/lib/sg-desk/gstr-hsn.ts"));

const names = C.AMRAPALI_CLIENT.stockRule.items;
const line = (gst_rate, amount, x = {}) => ({ name: "", hsn: "", qty: 0, unit: "", rate: 0, discount: 0, amount, gst_rate, cgst: 0, sgst: 0, igst: 0, ...x });
const bill = (id, kind, items, tax, x = {}) => ({ id, batch_id: id.split(".")[0], kind, bill_no: id, date: "2026-11-05", party: { name: "P", gstin: "" }, items, taxable: items.reduce((a, l) => a + l.amount, 0), cgst: 0, sgst: 0, igst: 0, cess: 0, ...tax, extra: {}, ...x });
const files = (info = {}) => [
  {
    id: "x", kind: "credit", created_at: 1, info,
    bills: [
      bill("x.0", "credit", [line(3, 10000)], { cgst: 150, sgst: 150 }, { party: { name: "R", gstin: "23AAAAA1111A1Z4" }, hsn_qty: { 3: 12.5 } }),
      bill("x.1", "credit", [line(3, 4000.33), line(5, 6000)], { cgst: 210.01, sgst: 210 }, { extra: { rate_split: "worked out" } }),
      bill("x.2", "credit", [line(0.25, 8000)], { igst: 20 }),
      bill("x.3", "credit", [line(0, 2187), line(18, 1000)], { cgst: 90, sgst: 90 }, { hsn_qty: { 18: 2, 0: 1 } }),
    ],
  },
  { id: "h", kind: "cash", created_at: 2, info: {}, bills: [bill("h.0", "cash", [line(3, 5000, { name: "Ring", qty: 4.2, unit: "g" }), line(0.25, 900, { name: "Ruby", qty: 1.5, unit: "ct" })], { cgst: 76.13, sgst: 76.12 })] },
];
const table = {
  "0.25": { hsn: "7103", desc: "Gems", uqc: "OTH" },
  3: { hsn: "7113", desc: "Jewellery", uqc: "GMS" },
  5: { hsn: "8306", desc: "Gift", uqc: "NOS" },
  18: { hsn: "3926", desc: "Gift", uqc: "NOS" },
  0: { hsn: "7117", desc: "Nil", uqc: "OTH" },
};
const item = (w, r) => w.items.find((i) => i.rate === r);

test("one HSN per stock item: the working ties to all the bills, Excel and handwritten, to the paisa", () => {
  const w = I.itemWorking(files(), table, names);
  assert.equal(w.ok, true, JSON.stringify(w.ret.problems));
  for (const t of w.tie) for (const h of ["taxable", "igst", "cgst", "sgst"]) assert.equal(t.bills[h], t.hsn[h], `${t.kind} ${h}`);
  assert.equal(item(w, "3").side.b2b.taxable, 10000);
  assert.equal(item(w, "3").side.b2c.taxable, 9000.33);
  assert.equal(item(w, "3").bills.length, 3);
  assert.equal(item(w, "0").name, "Nil-rated");
  assert.equal(item(w, "0").side.b2c.cgst, 0);
  assert.deepEqual(w.ret.b2c.map((l) => l.hsn), ["3926", "7103", "7113", "7117", "8306"]);
});

test("quantity: typed on the bill, else a handwritten line's weight in the item's unit, else missing; a typed total wins", () => {
  let w = I.itemWorking(files(), table, names);
  const j = item(w, "3");
  assert.equal(j.side.b2b.qty, 12.5);
  assert.equal(j.side.b2c.qty, 4.2);
  assert.equal(j.side.b2c.noQty, 1);
  assert.equal(item(w, "0.25").side.b2c.qty, 1.5);
  assert.ok(w.ret.notes.some((n) => /Jewellery, B2C: quantity missing on 1 of 2/.test(n)));
  w = I.itemWorking(files(), { ...table, 3: { ...table[3], qty: { b2c: 30 } } }, names);
  assert.equal(item(w, "3").side.b2c.qty, 30);
  assert.ok(!w.ret.notes.some((n) => /Jewellery, B2C: quantity missing/.test(n)));
  // grams are not numbers
  assert.equal(I.billQty(files()[1].bills[0], "3", "NOS").qty, null);
  assert.deepEqual(I.billQty({ ...files()[1].bills[0], hsn_qty: { 3: 0 } }, "3", "GMS"), { qty: 0, typed: true });
});

test("part of a stock item under another HSN: the rest stays, tax is shared, too much is refused", () => {
  const part = (b2c) => ({ ...table, 3: { ...table[3], qty: { b2c: 10 }, parts: [{ hsn: "7118", desc: "Coins", uqc: "GMS", value: { b2c }, qty: { b2c: 4 } }] } });
  let w = I.itemWorking(files(), part(3000), names);
  assert.equal(w.ok, true);
  const l = (h) => w.ret.b2c.find((x) => x.hsn === h);
  assert.equal(l("7118").taxable, 3000);
  assert.equal(l("7113").taxable, 6000.33);
  assert.equal(l("7113").qty, 6);
  assert.equal(w.ret.b2b.find((x) => x.hsn === "7118"), undefined);
  w = I.itemWorking(files(), part(99999), names);
  assert.equal(w.ok, false);
  assert.match(w.ret.problems[0], /more than the stock item's/);
});

test("the software's total: compared with the Excel bills only, from the sheet or typed; it does not stop anything", () => {
  const sheet = { hsn: { sheets: [], rows: [{ rate: 3, taxable: 14000 }, { rate: 5, taxable: 6500 }] } };
  let w = I.itemWorking(files(sheet), table, names);
  assert.equal(item(w, "3").diff, 0.33);
  assert.equal(item(w, "5").diff, -500);
  assert.ok(w.ret.notes.some((n) => /Gift 5%: the Excel bills have/.test(n)));
  assert.equal(w.ok, true);
  w = I.itemWorking(files(sheet), { ...table, 5: { ...table[5], software: 6000 } }, names);
  assert.equal(item(w, "5").diff, 0);
  // Clear HSN: the sheet is null
  assert.equal(item(I.itemWorking(files({ hsn: null }), table, names), "3").diff, null);
});

test("bills whose two rates were worked out are flagged until checked", () => {
  const f = files();
  assert.equal(item(I.itemWorking(f, table, names), "5").estimated, 1);
  f[0].bills[1].checked = true;
  assert.equal(item(I.itemWorking(f, table, names), "5").estimated, 0);
});

test("entering in Tally waits for the month's saved HSNs, not for quantity; Clear stops it again", () => {
  const bills = files().flatMap((f) => f.bills);
  assert.match(I.itemHsnStop(bills, {}, "2026-11", names), /Nil-rated, Gems, Jewellery, Gift 5%, Gift 18%/);
  const months = { "2026-10": { rates: table } };
  // last month's HSNs are only suggested
  assert.equal(I.monthTable(months, "2026-11").from, "2026-10");
  assert.equal(I.monthTable(months, "2026-11").table[3].hsn, "7113");
  assert.notEqual(I.itemHsnStop(bills, months, "2026-11", names), "");
  months["2026-11"] = { rates: table };
  assert.equal(I.itemHsnStop(bills, months, "2026-11", names), "");
  months["2026-11"] = { rates: { 3: table[3] } };
  assert.equal(I.itemHsnStop([bills[0]], months, "2026-11", names), "");
  assert.match(I.itemHsnStop(bills, months, "2026-11", names), /Gift 5%/);
  months["2026-11"] = { rates: {}, cleared: true };
  assert.deepEqual(I.monthTable(months, "2026-11"), { table: {}, saved: false, from: "" });
  assert.notEqual(I.itemHsnStop(bills, months, "2026-11", names), "");
});

test("handwritten bills need no HSN rows of their own for Amrapali; SG's memos still do", () => {
  const memo = files()[1].bills[0];
  const ctx = (hsnByItem) => D.makeCtx({ profile: null, masters: null, memory: null, index: [], existing: null, seller: C.AMRAPALI_CLIENT.seller, company: "", hsnByItem });
  assert.ok(D.view(ctx(false), memo).plan.errors.some((e) => /HSN not given/.test(e)));
  assert.ok(!D.view(ctx(true), memo).plan.errors.some((e) => /HSN/.test(e)));
  assert.equal(C.SG_CLIENT.hsnByItem, false);
});

test("the table is cleaned for saving; the Excel has the stock items and their bills", async () => {
  const t = I.cleanTable({ 3: { hsn: " 7113 ", desc: "J ", uqc: "GMS", qty: { b2b: undefined, b2c: 0 }, software: null, parts: [{ hsn: "", desc: "", uqc: "GMS", value: {}, qty: {} }] } });
  assert.deepEqual(t, { 3: { hsn: "7113", desc: "J", uqc: "GMS" } });
  const w = I.itemWorking(files(), table, names);
  const out = await G.returnXlsx(w.ret, { firm: "F", period: "November 2026", tie: w.tie, sheets: I.detailSheets(w) });
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(out);
  assert.deepEqual(wb.worksheets.map((s) => s.name), ["hsn(b2b)", "hsn(b2c)", "Check", "Stock items", "Bills by stock item"]);
  assert.equal(wb.getWorksheet("Bills by stock item").rowCount, 9);
});
