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
