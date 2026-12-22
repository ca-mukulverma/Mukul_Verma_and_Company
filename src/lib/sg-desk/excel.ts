/* eslint-disable @typescript-eslint/no-explicit-any */
// Credit bills from the GSTR-1 Excel of SG's billing software, and the bill
// totals and checks (sg/excel_import.py). Sheet 'gstr1': two heading rows,
// one row per invoice per GST rate; a row with a blank invoice number
// continues the invoice above.
import { gstinValid, stateFromGstin } from "./matcher";
import type { Bill } from "./types";
import { r2 } from "./util";

export type Cell = string | number | boolean | Date | null;
export type Sheets = Record<string, Cell[][]>;

// Header text as compared: lower case, no _ . : # ( ), single spaces
export function _n(v: unknown): string {
  let s = String(v ?? "")
    .toLowerCase()
    .replace(/\n/g, " ");
  s = s.replace(/[_.:#()]+/g, " ");
  return s.split(/\s+/).filter(Boolean).join(" ");
}

export function toNum(v: unknown): number {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = String(v).replace(/,/g, "").replace(/₹/g, "").replace(/Rs\.?/g, "").trim();
  const neg = s.startsWith("(") && s.endsWith(")");
  const m = /-?\d+(\.\d+)?/.exec(s);
  if (!m) return 0;
  const n = Number(m[0]);
  return neg ? -n : n;
}

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : "";
};
const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

export function toDate(v: unknown): string {
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const s = String(v ?? "").trim();
  let m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(\s+\d{1,2}:\d{2}(:\d{2})?)?$/.exec(s);
  if (m) return iso(year(m[3]), Number(m[2]), Number(m[1])) || s;
  m = /^(\d{4})-(\d{2})-(\d{2})([ T]\d{2}:\d{2}(:\d{2})?)?$/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3])) || s;
  m = /^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{2}|\d{4})$/.exec(s);
  if (m && MON[m[2].toLowerCase()]) return iso(year(m[3]), MON[m[2].toLowerCase()], Number(m[1])) || s;
  return s;
}

export function _s(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "number" && Number.isInteger(v)) return String(v);
  return String(v).trim();
}

// ── transport typed on the bill screen ───────────────────────────────────────
// The GSTR-1 Excel's taxable value already includes the transport. The amount
// typed on the screen is taken out of that GST rate's goods value and goes to
// the transport ledger; the bill's tax and total do not change, so the bill
// still matches the Excel and its HSN sheet.

// Rates on the bill (lines with a value), lowest first
export function billRates(b: any): number[] {
  return [...new Set<number>((b.items ?? []).filter((i: any) => i.amount).map((i: any) => Number(i.gst_rate) || 0))].sort((x, y) => x - y);
}

// The GST rate whose value holds the transport: the chosen one if the bill has
// it, else the highest rate on the bill
export function transportRate(b: any): number {
  const rates = billRates(b);
  const r = b.transport_rate;
  if (r !== null && r !== undefined && r !== "" && rates.includes(Number(r))) return Number(r);
  return rates.length ? rates[rates.length - 1] : 0;
}

// Taxable value at a rate on the bill
export function taxableAt(b: any, rate: number): number {
  return r2((b.items ?? []).filter((i: any) => Math.abs((Number(i.gst_rate) || 0) - rate) < 0.001).reduce((a: number, i: any) => a + (Number(i.amount) || 0), 0));
}

// The GST already in the bill on the transport part (shown only)
export function transportTax(b: any, inter?: boolean): Record<string, number> {
  const amt = r2(b.transport);
  const rate = transportRate(b);
  if (amt <= 0 || !rate) return {};
  const isInter = inter ?? ((b.igst || 0) > 0 || (!((b.cgst || 0) || (b.sgst || 0)) && !!b.inter_state));
  const tax = r2((amt * rate) / 100);
  if (isInter) return { igst: tax };
  const half = r2(tax / 2);
  return { cgst: half, sgst: r2(tax - half) };
}

const sumBy = (rows: any[], k: string) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);

// Amrapali's GST tick: a bill's tax is CGST + SGST (half each, as the bills are split on import) unless "IGST (outside state)" is
// ticked on it, then all IGST. The total tax and the bill's total do not change. A buyer with another state's
// GSTIN charged CGST + SGST is served at the shop: place of supply the seller's state.
export function setIgst<T extends Partial<Bill>>(b: T, on: boolean, sellerState = "Madhya Pradesh"): T {
  const bb = b as any;
  const split = (o: any) => {
    const t = r2((Number(o.cgst) || 0) + (Number(o.sgst) || 0) + (Number(o.igst) || 0));
    if (on) Object.assign(o, { igst: t, cgst: 0, sgst: 0 });
    else {
      const c = r2(t / 2);
      Object.assign(o, { igst: 0, cgst: c, sgst: r2(t - c) });
    }
  };
  const items: any[] = bb.items ?? [];
  const lineTax = items.some((i) => i.cgst || i.sgst || i.igst);
  if (lineTax) {
    items.forEach(split);
    bb.cgst = r2(sumBy(items, "cgst"));
    bb.sgst = r2(sumBy(items, "sgst"));
    bb.igst = r2(sumBy(items, "igst"));
  } else split(bb);
  bb.igst_tick = on;
  bb.inter_state = on;
  bb.extra = { ...(bb.extra ?? {}) };
  const ps = stateFromGstin(String(bb.party?.gstin ?? ""));
  if (!on && ps && ps !== sellerState) bb.extra.pos = sellerState;
  else delete bb.extra.pos;
  return b;
}

// Fill gaps (tax from rate etc.), work out the totals and the warnings
export function finalise<T extends Partial<Bill>>(b: T): T {
  const w: string[] = [];
  const bb = b as any;
  const items: any[] = bb.items ?? [];
  const hasLineTax = items.some((i) => i.cgst || i.sgst || i.igst);
  const billTax = (bb.cgst || 0) + (bb.sgst || 0) + (bb.igst || 0);
  if (hasLineTax) {
    bb.cgst = r2(sumBy(items, "cgst"));
    bb.sgst = r2(sumBy(items, "sgst"));
    bb.igst = r2(sumBy(items, "igst"));
  }
  for (const i of items) {
    if (!i.gst_rate && i.amount) {
      const tx = (i.cgst || 0) + (i.sgst || 0) + (i.igst || 0);
      if (tx) i.gst_rate = Math.round((tx / i.amount) * 100);
    }
  }
  const taxable = items.length ? r2(sumBy(items, "amount")) : r2(bb.taxable || 0);
  bb.taxable = taxable;
  if (!billTax && !hasLineTax && items.length) {
    const inter = !!bb.inter_state;
    for (const i of items) {
      const tax = r2(((i.amount || 0) * (i.gst_rate || 0)) / 100);
      if (inter) i.igst = tax;
      else {
        i.cgst = r2(tax / 2);
        i.sgst = r2(tax / 2);
      }
    }
    bb.cgst = r2(sumBy(items, "cgst"));
    bb.sgst = r2(sumBy(items, "sgst"));
    bb.igst = r2(sumBy(items, "igst"));
    bb.tax_computed = true;
  }
  bb.cgst = bb.cgst || 0;
  bb.sgst = bb.sgst || 0;
  bb.igst = bb.igst || 0;
  if (items.length && !items.some((i) => i.gst_rate) && taxable) {
    const tax = bb.cgst + bb.sgst + bb.igst;
    if (tax) {
      const r = Math.round((tax / taxable) * 100);
      for (const i of items) i.gst_rate = r;
    }
  }
  const charges = r2(sumBy(bb.charges ?? [], "amount"));
  const transport = r2(bb.transport || 0);
  bb.transport_tax = transportTax(bb);
  const subtotal = r2(taxable + bb.cgst + bb.sgst + bb.igst + (bb.cess || 0) + charges);
  if (bb.total === null || bb.total === undefined || bb.total === 0) {
    let ro = bb.round_off;
    if (ro === null || ro === undefined) {
      ro = r2(Math.round(subtotal) - subtotal);
      bb.round_off = ro;
    }
    bb.total = r2(subtotal + ro);
  } else {
    bb.round_off = r2(bb.total - subtotal);
  }
  bb.subtotal = subtotal;
  // checks
  if (Math.abs(bb.round_off) >= 1) w.push(`Bill total differs from items + tax by ${bb.round_off.toFixed(2)} — check amounts.`);
  items.forEach((i, idx) => {
    const n = idx + 1;
    if (i.qty && i.rate) {
      const exp = r2(i.qty * i.rate - (i.discount || 0));
      if (Math.abs(exp - (i.amount || 0)) > 1) w.push(`Line ${n}: qty × rate − discount = ${exp.toFixed(2)} but amount is ${(i.amount || 0).toFixed(2)}.`);
    }
    if (i.gst_rate && i.amount) {
      const tx = (i.cgst || 0) + (i.sgst || 0) + (i.igst || 0);
      if (tx && Math.abs(tx - (i.amount * i.gst_rate) / 100) > 1) w.push(`Line ${n}: tax ${tx.toFixed(2)} does not match ${i.gst_rate}% of ${i.amount.toFixed(2)}.`);
    }
  });
  const g = String(bb.party?.gstin ?? "").trim();
  if (g) {
    if (!gstinValid(g)) w.push(`GSTIN ${g} looks invalid (format/check digit).`);
    else if (!bb.party.state) bb.party.state = stateFromGstin(g);
  }
  if (transport > 0) {
    const tr = transportRate(bb);
    const at = taxableAt(bb, tr);
    if (transport > at + 0.005) w.push(`Transport ${transport.toFixed(2)} is more than the value at GST ${tr}% (${at.toFixed(2)}).`);
  }
  if (bb.cgst && bb.igst) w.push("Bill has both CGST/SGST and IGST.");
  if (Math.abs(bb.cgst - bb.sgst) > 0.05) w.push(`CGST ${bb.cgst.toFixed(2)} and SGST ${bb.sgst.toFixed(2)} are not equal.`);
  if (!bb.bill_no) w.push("Bill number is missing.");
  if (!bb.date || !/^\d{4}-\d{2}-\d{2}$/.test(bb.date)) w.push("Bill date is missing or not understood.");
  bb.warnings = w;
  return b;
}

// ── the GSTR-1 export ───────────────────────────────────────────────────────

export function findGstr1(sheets: Sheets): { sheet: string; row: number } | null {
  for (const [name, rows] of Object.entries(sheets)) {
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const cells = (rows[i] ?? []).map(_n);
      if (cells.includes("invoice number") && (cells.includes("invoice value") || cells.includes("invoice date"))) {
        const top = i ? (rows[i - 1] ?? []).map(_n) : [];
        if (top.includes("gstin") || top.includes("customer name") || cells.includes("gstin")) return { sheet: name, row: i };
      }
    }
  }
  return null;
}

export function gstr1Bills(sheets: Sheets): { sheet: string; header_row: number; bills: any[] } | null {
  const found = findGstr1(sheets);
  if (!found) return null;
  const { sheet, row: hi } = found;
  const rows = sheets[sheet];
  const h1 = (hi ? rows[hi - 1] ?? [] : []).map(_n);
  const h2 = (rows[hi] ?? []).map(_n);
  const head = h2.map((b, j) => b || (h1[j] ?? ""));
  const col = (...names: string[]): number | null => {
    for (const n of names) {
      const j = head.indexOf(n);
      if (j >= 0) return j;
      const k = h1.indexOf(n);
      if (k >= 0) return k;
    }
    return null;
  };
  const c: Record<string, number | null> = {
    gstin: col("gstin"),
    party: col("customer name", "receiver name"),
    scode: col("state code"),
    state: col("state name", "place of supply"),
    no: col("invoice number"),
    date: col("invoice date"),
    value: col("invoice value"),
    rate: col("total tax%", "rate"),
    taxable: col("taxable value"),
    cgst: col("central tax amount"),
    sgst: col("state/ut tax amount"),
    igst: col("integrated tax amount"),
    cess: col("cess amt", "cess amount"),
  };
  const g = (r: Cell[], k: string): Cell => {
    const j = c[k];
    return j !== null && j < r.length ? r[j] ?? null : null;
  };
  const bills: any[] = [];
  let cur: any = null;
  for (let ri = hi + 1; ri < rows.length; ri++) {
    const r = rows[ri] ?? [];
    const first = _s(r.length ? r[0] : "").toLowerCase();
    if (first === "total" || first === "sales return" || first === "purchase return") break;
    if (!r.some((v) => v !== null && v !== "" && v !== " ")) continue;
    const no = _s(g(r, "no"));
    if (no) {
      cur = {
        kind: "credit",
        bill_no: no,
        date: toDate(g(r, "date")),
        party: { name: _s(g(r, "party")), gstin: _s(g(r, "gstin")).toUpperCase().replace(/ /g, ""), address: "", state: _s(g(r, "state")), pincode: "", mobile: "" },
        items: [],
        charges: [],
        cgst: 0,
        sgst: 0,
        igst: 0,
        cess: 0,
        round_off: null,
        total: toNum(g(r, "value")) || null,
        narration: "",
        extra: { state_code: _s(g(r, "scode")) },
        godown: "",
        source: { rows: [ri + 1], sheet, format: "GSTR-1" },
      };
      bills.push(cur);
    } else if (!cur) continue;
    else cur.source.rows.push(ri + 1);
    cur.items.push({
      name: "",
      rate_line: true,
      hsn: "",
      qty: 0,
      unit: "",
      rate: 0,
      discount: 0,
      amount: toNum(g(r, "taxable")),
      gst_rate: toNum(g(r, "rate")),
      cgst: toNum(g(r, "cgst")),
      sgst: toNum(g(r, "sgst")),
      igst: toNum(g(r, "igst")),
    });
    cur.cess = r2(cur.cess + toNum(g(r, "cess")));
  }
  for (const b of bills) {
    b.inter_state = b.items.some((i: any) => i.igst);
    finalise(b);
  }
  return { sheet, header_row: hi, bills };
}

// ── reading an .xlsx in the browser (exceljs) ───────────────────────────────

export function cellValue(v: any): Cell {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    if ("richText" in v) return v.richText.map((x: any) => x.text).join("");
    if ("result" in v) return cellValue(v.result);
    if ("text" in v && typeof v.text === "string") return v.text;
    if ("error" in v) return null;
  }
  return String(v);
}

export class ExcelError extends Error {}

export async function readSheets(buffer: ArrayBuffer): Promise<Sheets> {
  // an old .xls (Excel 97-2003), as some billing software gives it
  const { isCompoundFile, readXls } = await import("./xls");
  if (isCompoundFile(new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512)))) {
    try {
      return readXls(buffer);
    } catch (e) {
      throw new ExcelError(`This .xls file could not be read (${(e as Error).message}). Open it in Excel and save it as .xlsx.`);
    }
  }
  const ExcelJS = (await import("exceljs")).default;
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(buffer);
  } catch {
    throw new ExcelError("This file could not be read. It must be an Excel file (.xlsx or .xls).");
  }
  const out: Sheets = {};
  for (const ws of book.worksheets) {
    const rows: Cell[][] = [];
    for (let r = 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const vals: Cell[] = [];
      const n = Math.max(row.cellCount, 0);
      for (let c = 1; c <= n; c++) vals.push(cellValue(row.getCell(c).value));
      rows.push(vals);
    }
    out[ws.name] = rows;
  }
  return out;
}
