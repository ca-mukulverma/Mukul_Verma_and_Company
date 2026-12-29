import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

// Books from Tally: credit notes with tax that staff keep out of GST
// (docs/GSTR9.md §7.5)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));

const ledgers = {
  "SALES@18%": { role: "sales", rate: 18 },
  SCHEME: { role: "sales_if_gst" },
  "RATE DIFF": { role: "sales" },
  CGST: { role: "out_cgst", rate: 18 },
  SGST: { role: "out_sgst", rate: 18 },
  Cust: { role: "ignore" },
  "ROUND OFF": { role: "ignore" },
};
const file = {
  format: "mvc-tally-books", version: 1, company: "C", readAt: "", from: "", to: "",
  groups: [{ name: "Sundry Debtors", parent: "" }],
  ledgers: [{ name: "Cust", group: "Sundry Debtors" }],
  voucherTypes: ["Sales", "Credit Note"].map((n) => ({ name: n, base: n })),
  stockItems: [],
  vouchers: [
    { id: "sale", vt: "Sales", l: [["Cust", -11800], ["SALES@18%", 10000], ["CGST", 900], ["SGST", 900]] },
    { id: "scheme", vt: "Credit Note", l: [["Cust", 2250], ["SCHEME", -1906.78], ["CGST", -171.61], ["SGST", -171.61]] },
    { id: "rate", vt: "Credit Note", l: [["Cust", 2000], ["RATE DIFF", -1694.91], ["CGST", -152.54], ["SGST", -152.54], ["ROUND OFF", -0.01]] },
    { id: "given", vt: "Credit Note", l: [["Cust", 1180], ["SCHEME", -1000], ["CGST", -90], ["SGST", -90]] },
  ].map((v) => ({ d: "2025-08-26", no: v.id, party: "Cust", pos: "Madhya Pradesh", ...v })),
};
const run = (review) => B.workOutBooks([{ id: "s", file, mapping: { ledgers }, filter: { kind: "all" } }], { gstin: "23AAFFC2640H1ZX", fy: 2025 }, review);

test("notes kept out of GST: in no figure, value or tax; the others stay", () => {
  const before = run({}).months["2025-08"];
  assert.equal(before.notes.taxable, 4601.69);
  const review = B.leaveOut({}, ["s|scheme", "s|rate"], true, "A", "2026-12-28T00:00:00Z");
  const r = run(review);
  const m = r.months["2025-08"];
  assert.deepEqual([m.notes.taxable, m.notes.cgst, m.notes.sgst], [1000, 90, 90]);
  assert.deepEqual(m.sales, before.sales);
  assert.equal(r.rates["2025-08"]["18"].notes.taxable, 1000);
  assert.equal(r.leftOut.byStaff, 2);
  assert.deepEqual(r.vouchers.map((v) => v.kind), ["sales", "left", "left", "note"]);
  // Taken back: as before
  assert.deepEqual(run(B.leaveOut(review, ["s|scheme", "s|rate"], false, "A", "x")).months["2025-08"], before);
});

test("a tax correction decided before stays through leaving out and taking back", () => {
  const was = { "s|rate": { sides: { sales: "keep" }, by: "A", at: "1" } };
  const out = B.leaveOut(was, ["s|rate"], true, "B", "2");
  assert.deepEqual(out["s|rate"], { sides: { sales: "keep" }, treat: "leave", by: "B", at: "2" });
  const back = B.leaveOut(out, ["s|rate"], false, "B", "3");
  assert.deepEqual(back["s|rate"], { sides: { sales: "keep" }, by: "B", at: "3" });
});

test("a sale kept out of GST: its value and its output tax both go; its ledger mapped not for GST leaves the tax", async () => {
  const L = await jiti.import(path.join(root, "src/lib/gstr9-voucher-list.ts"));
  const up = { id: "up", d: "2025-10-11", vt: "Journal", no: "1475", party: "Cust", pos: "Madhya Pradesh", l: [["SCHEME", -11000], ["Cust", 9020], ["CGST", 990], ["SGST", 990]] };
  const f = { ...file, voucherTypes: [...file.voucherTypes, { name: "Journal", base: "Journal" }], vouchers: [{ ...file.vouchers[0], d: up.d }, up] };
  const go = (role, review) => B.workOutBooks([{ id: "s", file: f, mapping: { ledgers: { ...ledgers, SCHEME: { role } } }, filter: { kind: "all" } }], { gstin: "23AAFFC2640H1ZX", fy: 2025 }, review);
  const sales = (r) => [r.months["2025-10"].sales.taxable, r.months["2025-10"].sales.cgst, r.months["2025-10"].sales.sgst];
  const find = (r) => r.vouchers.find((v) => v.no === "1475");
  assert.deepEqual(sales(go("sales_if_gst")), [21000, 1890, 1890]);
  // The ledger taken out: the value goes, the tax stays
  assert.deepEqual(sales(go("ignore")), [10000, 1890, 1890]);
  for (const role of ["sales_if_gst", "ignore"]) {
    const v = find(go(role));
    assert.deepEqual(L.sidesOf(v), ["sales"]);
    assert.ok(L.canLeave(v, "sales"));
    const review = B.leaveOut({}, [v.key], true, "A", "1");
    const r = go(role, review);
    assert.deepEqual(sales(r), [10000, 900, 900]);
    assert.deepEqual(L.sidesOf(find(r)), ["other"]);
    assert.ok(L.canLeave(find(r), "other"));
  }
  assert.ok(!L.canLeave({ ...find(go("ignore")), itc: { taxable: 0, igst: 0, cgst: 1, sgst: 1, cess: 0 } }, "sales"));
});
