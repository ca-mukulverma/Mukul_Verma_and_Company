/* eslint-disable @typescript-eslint/no-explicit-any */
// HSN-wise summary for the GST return (GSTR-1 Table 12), as the desktop app
// (sg/hsn.py): the Excel's HSN sheet for credit bills, HSN rows typed on each
// cash memo, transport under the goods' HSN of the same rate. Credit and cash
// are matched separately; the working is saved in the Excel's own layout.
import { _n, Sheets, toNum, transportRate, transportTax } from "./excel";
import { r2, round } from "./util";

export const HEADS = ["taxable", "igst", "cgst", "sgst", "cess"] as const;
export const HEAD_NAMES: Record<string, string> = { taxable: "Taxable value", igst: "IGST", cgst: "CGST", sgst: "SGST", cess: "Cess" };
// rupees per head over a whole file (tax rounded per HSN line vs per invoice)
export const TOL = 1.0;
const STD_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

export const PORTAL_HEAD = ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"];
export const PORTAL_KEYS = ["hsn", "desc", "uqc", "qty", "value", "rate", "taxable", "igst", "cgst", "sgst", "cess"];

export function rateKey(r: unknown): string {
  const n = Number(r ?? 0) || 0;
  return String(round(n, 4));
}

function colKey(h: string): string | null {
  if (!h) return null;
  if (["hsn", "hsn/sac", "hsn code", "hsn/sac code", "hsn sac", "hsn/ sac", "hsn / sac", "hsn sac code"].includes(h)) return "hsn";
  if (h.startsWith("description") || h === "item description" || h === "product description") return "desc";
  if (["uqc", "unit", "uom", "unit of measure", "unit quantity code"].includes(h)) return "uqc";
  if (["total quantity", "quantity", "qty", "total qty"].includes(h)) return "qty";
  if (["total value", "value", "invoice value", "total amount"].includes(h)) return "value";
  if (["rate", "tax rate", "gst rate", "rate %", "rate%", "gst %", "gst%", "total tax%", "total tax %", "tax %"].includes(h)) return "rate";
  if (h.includes("taxable")) return "taxable";
  if (h.includes("integrated") || h === "igst" || h === "igst amount") return "igst";
  if (h.includes("central") || h === "cgst" || h === "cgst amount") return "cgst";
  if (h.includes("state/ut") || h.includes("state tax") || ["sgst", "sgst amount", "utgst", "sgst/utgst"].includes(h)) return "sgst";
  if (h.includes("cess")) return "cess";
  return null;
}

function sheetKind(name: string) {
  const n = name.toLowerCase().replace(/ /g, "");
  return n.includes("b2c") ? "b2c" : n.includes("b2b") ? "b2b" : "all";
}

const isNum = (c: unknown) => typeof c === "number";
const isText = (c: unknown) => typeof c === "string" && c.trim() !== "";

// (first heading row, last heading row, {key: column}) - 0-based - or null
export function findHeader(rows: any[][]): [number, number, Record<string, number>] | null {
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const r = rows[i] ?? [];
    const cells = r.map(_n);
    if (!cells.some((c) => colKey(c) === "hsn") || !cells.some((c) => c.includes("taxable"))) continue;
    const nxt = i + 1 < rows.length ? rows[i + 1] ?? [] : [];
    const two = nxt.length > 0 && !_n(nxt[0]) && nxt.some(isText) && !nxt.some(isNum);
    const cols: Record<string, number> = {};
    for (let j = 0; j < Math.max(r.length, two ? nxt.length : 0); j++) {
      const a = j < cells.length ? cells[j] : "";
      const b = two && j < nxt.length ? _n(nxt[j]) : "";
      const k = colKey(b) || colKey(a);
      if (k && !(k in cols)) cols[k] = j;
    }
    if ("hsn" in cols && "taxable" in cols) return [i, two ? i + 1 : i, cols];
  }
  return null;
}

// Portal layout: a label row ('No. of HSN', 'Total Taxable Value' ...) and the
// totals row under it, above the heading
export function summaryCells(rows: any[][], first: number): [Record<number, string>, number | null] {
  for (let i = Math.max(0, first - 6); i < first - 1; i++) {
    const labels: Record<number, string> = {};
    (rows[i] ?? []).forEach((c, j) => {
      const h = _n(c);
      if (h.startsWith("no of hsn") || h === "no of records") labels[j] = "count";
      else if (h.startsWith("total ")) {
        const k = colKey(h.slice(6));
        if (k && ["value", "qty", ...HEADS].includes(k)) labels[j] = k;
      }
    });
    if (Object.keys(labels).length >= 2) return [labels, i + 1];
  }
  return [{}, null];
}

export function snapRate(r: number) {
  for (const s of STD_RATES) if (Math.abs(r - s) < 0.3) return s;
  return round(r, 2);
}

export interface HsnSheetInfo {
  sheet: string;
  kind: string;
  cols: Record<string, number>;
  count: number;
}
export interface HsnRead {
  sheets: HsnSheetInfo[];
  rows: any[];
}

// The HSN sheet(s) of an Excel, or null when it has none
export function readHsn(sheets: Sheets): HsnRead | null {
  const out: HsnSheetInfo[] = [];
  const rowsOut: any[] = [];
  for (const [name, rows] of Object.entries(sheets)) {
    if (!name.toLowerCase().includes("hsn")) continue;
    const found = findHeader(rows);
    if (!found) continue;
    const [, hi, cols] = found;
    const kind = sheetKind(name);
    const g = (r: any[], k: string) => (k in cols && cols[k] < r.length ? r[cols[k]] : null);
    let n = 0;
    for (const r of rows.slice(hi + 1)) {
      if (!r || !r.some((c) => c !== null && c !== "" && c !== " ")) continue;
      const first = _n(r[0]);
      if (first === "total" || first === "grand total" || first.startsWith("total ")) break;
      let hsn = String(g(r, "hsn") ?? "").trim();
      if (hsn.endsWith(".0")) hsn = hsn.slice(0, -2);
      const taxable = toNum(g(r, "taxable"));
      if (!hsn && !taxable) continue;
      const row: any = {
        hsn,
        desc: String(g(r, "desc") ?? "").trim(),
        uqc: String(g(r, "uqc") ?? "").trim(),
        qty: toNum(g(r, "qty")),
        value: toNum(g(r, "value")),
        taxable,
        igst: toNum(g(r, "igst")),
        cgst: toNum(g(r, "cgst")),
        sgst: toNum(g(r, "sgst")),
        cess: toNum(g(r, "cess")),
        kind,
        sheet: name,
      };
      const rate = g(r, "rate");
      if (rate !== null && rate !== "") row.rate = toNum(rate);
      else {
        const tx = row.igst + row.cgst + row.sgst;
        row.rate = taxable ? snapRate((tx / taxable) * 100) : 0;
      }
      if (!row.value) row.value = r2(taxable + row.igst + row.cgst + row.sgst + row.cess);
      rowsOut.push(row);
      n++;
    }
    out.push({ sheet: name, kind, cols, count: n });
  }
  return out.length ? { sheets: out, rows: rowsOut } : null;
}

// ── totals and matching ──────────────────────────────────────────────────────

export type Heads = Record<(typeof HEADS)[number], number>;
const zero = (): Heads => ({ taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 });

export function totals(rows: any[]): Heads {
  const t = zero();
  for (const r of rows) for (const k of HEADS) t[k] += Number(r[k]) || 0;
  for (const k of HEADS) t[k] = r2(t[k]);
  return t;
}

// Sales side: taxable (goods + transport) and tax, as entered in Tally
export function billTotals(bills: any[]): Heads {
  const t = zero();
  for (const b of bills) {
    t.taxable += (Number(b.taxable) || 0) + (Number(b.transport) || 0);
    for (const k of ["igst", "cgst", "sgst"] as const) t[k] += Number(b[k]) || 0;
    for (const [k, v] of Object.entries(transportTax(b))) t[k as "cgst"] += v;
    t.cess += Number(b.cess) || 0;
  }
  for (const k of HEADS) t[k] = r2(t[k]);
  return t;
}

export function diffs(a: Partial<Heads>, b: Partial<Heads>, tol = TOL): Partial<Heads> {
  const out: Partial<Heads> = {};
  for (const k of HEADS) {
    const d = (a[k] ?? 0) - (b[k] ?? 0);
    if (Math.abs(d) > tol) out[k] = r2(d);
  }
  return out;
}

export function explain(d: Partial<Heads>, left = "bills", right = "HSN"): string {
  return Object.entries(d)
    .map(([k, v]) => `${HEAD_NAMES[k]} ${left} − ${right} = ${v! >= 0 ? "+" : ""}${v!.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
    .join(", ");
}

// ── transport (credit bills) ────────────────────────────────────────────────

export function transportChoices(bill: any, hsnRows: any[]): any[] {
  const rate = transportRate(bill);
  const same = hsnRows.filter((r) => Math.abs((Number(r.rate) || 0) - rate) < 0.01);
  const seen = new Set<string>();
  const out: any[] = [];
  for (const r of same.length ? same : hsnRows) {
    const k = `${r.hsn}|${r.uqc ?? ""}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(r);
    }
  }
  return out;
}

// The HSN line the transport goes under: chosen on the bill, or the only one at that rate
export function transportHsn(bill: any, hsnRows: any[]): any | null {
  if (!((Number(bill.transport) || 0) > 0)) return null;
  const ch = transportChoices(bill, hsnRows);
  const want = String(bill.transport_hsn ?? "").trim();
  if (want) return ch.find((r) => r.hsn === want) ?? hsnRows.find((r) => r.hsn === want) ?? { hsn: want, desc: "", uqc: "" };
  const same = ch.filter((r) => Math.abs((Number(r.rate) || 0) - transportRate(bill)) < 0.01);
  return new Set(same.map((r) => r.hsn)).size === 1 ? same[0] : null;
}

export function kindFor(bill: any, kinds: Set<string>): string {
  if (kinds.has("b2b") || kinds.has("b2c")) return bill.party?.gstin ? "b2b" : "b2c";
  return "all";
}

export function transportRows(bills: any[], hsnRows: any[], kinds: Set<string>): [any[], string[]] {
  const rows: any[] = [],
    problems: string[] = [];
  for (const b of bills) {
    const amt = r2(b.transport);
    if (amt <= 0) continue;
    const h = transportHsn(b, hsnRows);
    if (!h) {
      problems.push(`${b.bill_no}: choose the HSN for the transport`);
      continue;
    }
    const tt = transportTax(b);
    rows.push({
      hsn: h.hsn,
      desc: h.desc ?? "",
      uqc: h.uqc ?? "",
      qty: 0,
      rate: transportRate(b),
      taxable: amt,
      igst: tt.igst ?? 0,
      cgst: tt.cgst ?? 0,
      sgst: tt.sgst ?? 0,
      cess: 0,
      value: r2(amt + Object.values(tt).reduce((a, v) => a + v, 0)),
      kind: kindFor(b, kinds),
      from: `transport ${b.bill_no}`,
    });
  }
  return [rows, problems];
}

// ── cash memos ──────────────────────────────────────────────────────────────

// {rate key: taxable} of a memo
export function memoRates(bill: any): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of bill.items ?? []) {
    const k = rateKey(i.gst_rate);
    out[k] = r2((out[k] ?? 0) + (Number(i.amount) || 0));
  }
  if (!Object.keys(out).length && bill.taxable) out["0"] = r2(bill.taxable);
  return out;
}

// {rate key: taxable still without HSN} (minus = rows are more than the memo)
export function memoLeft(bill: any): Record<string, number> {
  const left = memoRates(bill);
  for (const r of bill.hsn_rows ?? []) {
    const k = rateKey(r.rate);
    left[k] = r2((left[k] ?? 0) - (Number(r.taxable) || 0));
  }
  return Object.fromEntries(Object.entries(left).filter(([, v]) => Math.abs(v) > 0.009));
}

export const NOT_GIVEN = "HSN not given";

export function memoProblems(bill: any): string[] {
  const rows: any[] = bill.hsn_rows ?? [];
  if (!rows.length) return [`${NOT_GIVEN}: add the HSN, quantity and value of this memo (HSN for GST return).`];
  const p: string[] = [];
  rows.forEach((r, i) => {
    const n = i + 1;
    if (!String(r.hsn ?? "").trim()) p.push(`HSN row ${n}: choose the HSN.`);
    if (!((Number(r.qty) || 0) > 0)) p.push(`HSN row ${n}: quantity is missing.`);
    if (!((Number(r.taxable) || 0) > 0)) p.push(`HSN row ${n}: value is missing.`);
  });
  const rates = memoRates(bill);
  const fmt = (v: number) => v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const [k, v] of Object.entries(memoLeft(bill))) {
    if (!(k in rates)) p.push(`HSN rows at GST ${k}% but the memo has nothing at ${k}%.`);
    else if (v > 0) p.push(`HSN rows are ${fmt(v)} short of the memo's value at GST ${k}%.`);
    else p.push(`HSN rows are ${fmt(-v)} more than the memo's value at GST ${k}%.`);
  }
  return p;
}

// Split total over weights in paise; the last share takes the rounding
export function share(total: number, weights: number[]): number[] {
  const s = weights.reduce((a, w) => a + w, 0);
  const out: number[] = [];
  let run = 0;
  weights.forEach((w, i) => {
    if (i === weights.length - 1) out.push(r2(total - run));
    else {
      const v = s ? r2((total * w) / s) : 0;
      out.push(v);
      run += v;
    }
  });
  return out;
}

// The memo's HSN rows with its own tax shared over them
export function memoRows(bill: any, kinds: Set<string> = new Set(["all"])): any[] {
  const rows = (bill.hsn_rows ?? []).filter((r: any) => Number(r.taxable) || 0).map((r: any) => ({ ...r }));
  if (!rows.length) return [];
  const rates = memoRates(bill);
  const exp: Record<string, number> = Object.fromEntries(Object.entries(rates).map(([k, v]) => [k, (v * Number(k)) / 100]));
  for (const head of ["igst", "cgst", "sgst", "cess"]) {
    const total = r2(bill[head]);
    let keys = Object.keys(rates).filter((k) => exp[k]);
    if (!keys.length) keys = Object.keys(rates);
    const perRate: Record<string, number> = {};
    if (total) {
      const shares = share(
        total,
        keys.map((k) => exp[k] || rates[k])
      );
      keys.forEach((k, i) => (perRate[k] = shares[i]));
    }
    for (const k of Object.keys(rates)) {
      const grp = rows.filter((r: any) => rateKey(r.rate) === k);
      if (!grp.length) continue;
      const sh = share(
        perRate[k] ?? 0,
        grp.map((r: any) => Number(r.taxable))
      );
      grp.forEach((r: any, i: number) => (r[head] = sh[i]));
    }
  }
  const kind = kindFor(bill, kinds);
  for (const r of rows) {
    for (const h of ["igst", "cgst", "sgst", "cess"]) r[h] = r[h] ?? 0;
    r.taxable = r2(r.taxable);
    r.value = r2(r.taxable + r.igst + r.cgst + r.sgst + r.cess);
    r.kind = kind;
    r.from = `memo ${bill.bill_no}`;
  }
  return rows;
}

// ── the working ─────────────────────────────────────────────────────────────

// One line per sheet kind + HSN + UQC + rate (as the portal wants it)
export function merge(rows: any[]): any[] {
  const out: any[] = [];
  const idx = new Map<string, any>();
  for (const r of rows) {
    const k = [r.kind ?? "all", String(r.hsn ?? "").trim(), String(r.uqc ?? "").trim().toUpperCase(), rateKey(r.rate)];
    const key = k.join("|");
    if (!idx.has(key)) {
      const m = { kind: k[0], hsn: k[1], desc: r.desc ?? "", uqc: r.uqc ?? "", rate: Number(r.rate) || 0, qty: 0, value: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
      idx.set(key, m);
      out.push(m);
    }
    const m = idx.get(key);
    if (!m.desc && r.desc) m.desc = r.desc;
    for (const h of ["qty", "value", ...HEADS]) m[h] = round(m[h] + (Number(r[h]) || 0), h === "qty" ? 3 : 2);
  }
  out.sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.hsn < b.hsn ? -1 : a.hsn > b.hsn ? 1 : a.rate - b.rate));
  return out;
}

function target(rows: any[], sheets: HsnSheetInfo[]): Record<string, any[]> {
  const by: Record<string, string> = {};
  for (const s of [...sheets].reverse()) by[s.kind] = s.sheet;
  const out: Record<string, any[]> = Object.fromEntries(sheets.map((s) => [s.sheet, [] as any[]]));
  for (const r of rows) out[by[r.kind] ?? sheets[0].sheet].push(r);
  return out;
}

// The working in the Excel's own HSN sheet layout: a copy of the Excel with
// only its HSN sheet(s), data rows replaced (styles kept), the portal's
// totals row filled. Without the Excel: the GST portal layout.
export async function saveXlsx(layout: HsnRead | null, src: ArrayBuffer | null, rows: any[]): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const sheets = layout?.sheets ?? [];
  if (src && sheets.length) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(src);
    const keep = new Set(sheets.map((s) => s.sheet));
    for (const ws of [...wb.worksheets]) if (!keep.has(ws.name)) wb.removeWorksheet(ws.id);
    for (const [name, mine] of Object.entries(target(rows, sheets))) {
      const ws = wb.getWorksheet(name);
      if (!ws) continue;
      const grid: any[][] = [];
      for (let r = 1; r <= ws.rowCount; r++) {
        const row = ws.getRow(r);
        const vals: any[] = [];
        for (let c = 1; c <= row.cellCount; c++) {
          const v: any = row.getCell(c).value;
          vals.push(v && typeof v === "object" && !(v instanceof Date) ? v.result ?? v.text ?? (v.richText ? v.richText.map((x: any) => x.text).join("") : null) : v);
        }
        grid.push(vals);
      }
      const found = findHeader(grid);
      if (!found) continue;
      const [first, hi, cols] = found;
      const fr = hi + 2; // first data row, 1-based
      const style: Record<number, any> = {};
      if (ws.rowCount >= fr) {
        ws.getRow(fr).eachCell({ includeEmpty: true }, (cell, colNumber) => {
          style[colNumber] = JSON.parse(JSON.stringify(cell.style ?? {}));
        });
        ws.spliceRows(fr, ws.rowCount - fr + 1);
      }
      mine.forEach((r, n) => {
        for (const [k, ci] of Object.entries(cols)) {
          let v = r[k];
          if (k === "qty") v = round(Number(v) || 0, 3);
          const cell = ws.getCell(fr + n, ci + 1);
          cell.value = v ?? null;
          if (style[ci + 1]) cell.style = style[ci + 1];
        }
      });
      const [labels, srow] = summaryCells(grid, first);
      if (srow !== null) {
        const t: Record<string, number> = { ...totals(mine) };
        t.value = r2(mine.reduce((a, r) => a + (Number(r.value) || 0), 0));
        t.qty = round(
          mine.reduce((a, r) => a + (Number(r.qty) || 0), 0),
          3
        );
        t.count = new Set(mine.map((r) => r.hsn)).size;
        for (const [ci, key] of Object.entries(labels)) ws.getCell(srow + 1, Number(ci) + 1).value = t[key] ?? null;
      }
    }
    return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
  }
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("hsn");
  const t = totals(rows);
  ws.addRow(["Summary For HSN(12)"]);
  ws.addRow(["No. of HSN", "", "", "", "Total Value", "", "Total Taxable Value", "Total Integrated Tax", "Total Central Tax", "Total State/UT Tax", "Total Cess"]);
  ws.addRow([new Set(rows.map((r) => r.hsn)).size, "", "", "", r2(rows.reduce((a, r) => a + (Number(r.value) || 0), 0)), "", t.taxable, t.igst, t.cgst, t.sgst, t.cess]);
  ws.addRow(PORTAL_HEAD);
  for (const r of rows) ws.addRow(PORTAL_KEYS.map((k) => r[k] ?? null));
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
