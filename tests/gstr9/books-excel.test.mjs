import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { createJiti } from "jiti";

// The GSTR-9 Excel's sheets of the books from Tally: every bill, linked to
// "Books by period", and every voucher as entered.
// XLSX_OUT=<file> also writes the workbook, to open in Excel / LibreOffice.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const jiti = createJiti(import.meta.url, { alias: { "@": path.join(root, "src") } });
const B = await jiti.import(path.join(root, "src/lib/gstr9-books.ts"));
const W = await jiti.import(path.join(root, "src/lib/gstr9-working.ts"));
const L = await jiti.import(path.join(root, "src/lib/gstr9-linked-excel.ts"));

const GSTIN = "23AAAAA0000A1Z5";
const file = {
  format: "mvc-tally-books", version: 1, company: "Test Co", readAt: "2026-05-01T00:00:00.000Z", from: "2025-04-01", to: "2026-03-31",
  groups: [], ledgers: [], voucherTypes: ["Sales", "Purchase", "Credit Note", "Journal"].map((name) => ({ name, base: name })), stockItems: [],
  vouchers: [
    { id: "1", d: "2025-04-10", vt: "Sales", no: "S1", party: "Buyer", nar: "April sale", l: [["Buyer", -1230], ["Sales", 1000], ["Exempt", 50], ["CGST", 90], ["SGST", 90]], i: [["Widget", 1000, 4]] },
    { id: "2", d: "2025-05-11", vt: "Sales", no: "S2", party: "Buyer", l: [["Buyer", -2360], ["Sales", 2000], ["CGST", 180], ["SGST", 180]] },
    { id: "3", d: "2025-05-12", vt: "Credit Note", no: "C1", party: "Buyer", l: [["Buyer", 118], ["Sales", -100], ["CGST", -9], ["SGST", -9]] },
    { id: "4", d: "2025-04-11", vt: "Purchase", no: "P1", ref: "B77", party: "Supplier", l: [["Supplier", 1180], ["Purchases", -1000], ["Input CGST", -90], ["Input SGST", -90]] },
    { id: "5", d: "2025-05-31", vt: "Journal", no: "J1", l: [["Input CGST", 20], ["Input SGST", 20], ["Office", -40]] },
    { id: "6", d: "2025-05-20", vt: "Journal", no: "J2", l: [["CGST", -50], ["Input CGST", 50]] },
    { id: "7", d: "2025-04-15", vt: "Purchase", no: "P2", party: "Transporter", l: [["Freight", -10000], ["Input CGST", -250], ["Input SGST", -250], ["Transporter", 10000], ["RCM CGST", 250], ["RCM SGST", 250]] },
  ],
};
const role = (r, rate) => ({ role: r, ...(rate && { rate }) });
const mapping = { by: "t", at: "", source: "staff", ledgers: { Sales: role("sales"), Exempt: role("sales_exempt"), CGST: role("out_cgst"), SGST: role("out_sgst"), Purchases: role("purchase_goods"), Freight: role("purchase_services"), "Input CGST": role("in_cgst"), "Input SGST": role("in_sgst"), "RCM CGST": role("rcm_cgst", 5), "RCM SGST": role("rcm_sgst", 5), Office: role("ignore"), Buyer: role("ignore"), Supplier: role("ignore"), Transporter: role("ignore") } };
const result = B.workOutBooks([{ id: "f", file, mapping, filter: { kind: "all" } }], { gstin: GSTIN, fy: 2025 });

function make(change = {}, periods = ["2025-04", "2025-05"].map((m) => ({ start: m, months: [m], quarterly: false, rows: {}, files: [] }))) {
  const state = W.readState({ books: result.months, ...change });
  const book = new ExcelJS.Workbook();
  const heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const b = W.booksYear(state, ["2025-04", "2025-05"]).total;
  const terms = ["sales", "notes", "exempt", "itc", "itcReversed", "rcmOut", "rcmIn"];
  const sources = terms.map((k) => ({ id: k, label: k, h: k === "exempt" ? { ...heads, taxable: b.exempt } : b[k], origin: { kind: "books", key: k } }));
  L.buildLinkedWorkbook(book, { name: "P", gstin: GSTIN, fy: 2025, sections: [{ title: "Books", note: "", taxable: true, lines: terms.map((k, i) => ({ key: k, label: k, h: sources[i].h, terms: [{ ref: k, sign: 1 }] })) }], sources, notes: {}, checks: [], periods, state, values: new Map(), tally: { sources: [{ file, mapping }], result } });
  return book;
}
// SUMIFS / "+ n" formulas of "Books by period" worked out from the sheets
function sumifs(book, f) {
  const cells = (ref) => {
    const [, s, c, a, z] = ref.match(/^'(.+)'!\$([A-Z]+)\$(\d+):\$[A-Z]+\$(\d+)$/);
    return Array.from({ length: z - a + 1 }, (_, i) => book.getWorksheet(s).getCell(`${c}${Number(a) + i}`).value);
  };
  const x = f.replace(/SUMIFS\(([^)]*)\)/g, (_, args) => {
    const parts = args.match(/'[^']+'![^,]+|"[^"]*"|[^,]+/g);
    const sum = cells(parts[0]);
    let t = 0;
    sum.forEach((n, i) => {
      for (let k = 1; k < parts.length; k += 2) if (cells(parts[k])[i] !== (parts[k + 1].startsWith('"') ? parts[k + 1].slice(1, -1) : Number(parts[k + 1]))) return;
      t += n ?? 0;
    });
    return `(${t})`;
  });
  return Function(`return (${x})`)();
}
function linkedCells(book) {
  const out = [];
  book.getWorksheet("Books by period").eachRow((row) => row.eachCell((c) => {
    if (c.value?.formula?.includes("SUMIFS")) {
      out.push(c.address);
      assert.ok(Math.abs(sumifs(book, c.value.formula) - (c.value.result ?? 0)) < 0.01, `${c.address} ${c.value.formula} is not ${c.value.result}`);
    }
  }));
  return out;
}
const text = (book, sheet) => JSON.stringify(book.getWorksheet(sheet).getSheetValues());

test("every figure of the books is linked to its bills, and each bill to its voucher", async () => {
  const book = make();
  assert.ok(linkedCells(book).length > 30);
  assert.match(text(book, "Books by period"), /Every figure is linked/);
  const entries = book.getWorksheet("Books entries (Tally)");
  const bills = book.getWorksheet("Books sales bill-wise");
  // S1 (taxable and exempt), C1, S2
  assert.equal(bills.rowCount, 3 + 4);
  for (let r = 4; r <= 7; r++) {
    const to = Number(bills.getCell(r, 13).value.formula.match(/!A(\d+)"/)[1]);
    assert.equal(entries.getCell(to, 3).value, bills.getCell(r, 5).value);
  }
  // Net turnover on top: 1000 + 50 + 2000 - 100
  assert.equal(bills.getCell("N2").value.result, 2950);
  // The set-off left out of the figures is kept too, with narration and stock
  assert.match(text(book, "Books entries (Tally)"), /Left out: GST set-off/);
  assert.match(text(book, "Books entries (Tally)"), /April sale/);
  assert.match(text(book, "Books entries (Tally)"), /Widget/);
  // As entered: debits and credits agree
  assert.equal(entries.getCell("N2").value.result, entries.getCell("O2").value.result);
  if (process.env.XLSX_OUT) await book.xlsx.writeFile(process.env.XLSX_OUT);
});

test("a figure added by hand is added to the link; one typed over is kept and marked", () => {
  const add = { id: "a", key: "2025-04", group: "sales", h: { taxable: 500, igst: 0, cgst: 45, sgst: 45, cess: 0 }, reason: "Scrap", by: "A", at: "2026-05-01" };
  const added = make({ bookAdds: [add] });
  linkedCells(added);
  assert.match(text(added, "Books by period"), /\+500/);
  const typed = make({ books: { ...result.months, "2025-05": { ...result.months["2025-05"], sales: { taxable: 9999, igst: 0, cgst: 180, sgst: 180, cess: 0 } } } });
  linkedCells(typed);
  assert.match(text(typed, "Books by period"), /Not linked: the bills add up to Taxable value 2000\.00/);
});

test("a quarter's books, and books for the year, take all their months", () => {
  const sum = W.sumBooks([result.months["2025-04"], result.months["2025-05"]]);
  const quarter = [{ start: "2025-04", months: ["2025-04", "2025-05", "2025-06"], quarterly: true, rows: {}, files: [] }];
  for (const change of [{ books: { "2025-04": sum } }, { books: {}, booksMode: "yearly", booksYear: sum }]) {
    const book = make(change, quarter);
    assert.ok(linkedCells(book).length > 15);
    assert.doesNotMatch(text(book, "Books by period"), /Not linked/);
  }
});
