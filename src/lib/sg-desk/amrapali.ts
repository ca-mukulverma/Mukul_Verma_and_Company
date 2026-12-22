/* eslint-disable @typescript-eslint/no-explicit-any */
// Amrapali Jewellers' sales from Excel (docs/AMRAPALI_DESK.md):
//   1. the "Party wise GSTR1 Summary" their billing software gives (.xls):
//      one row per invoice with the party, GSTIN, Tax Type (Local / Central),
//      bill amount, taxable amount and tax amount - but NOT the GST rate;
//   2. optionally the GSTR-1 offline-tool Excel (the "HSN" workbook) of the
//      same month: sheet b2b has each B2B invoice per rate, b2cs the B2C
//      value per rate, exemp the nil-rated value, hsn(b2b) / hsn(b2c) the
//      HSN summary.
// A bill's value is split by GST rate: B2B bills exactly as in the b2b
// sheet; the others from their tax (one rate when the tax is that rate of
// the value, else two rates, 3% + 5% first, as jewellery + gift articles),
// and, when the GSTR-1 Excel is there, the two rates that bring the month's
// per-rate totals to the b2cs and nil figures. Pure: browser and tests.
import { type Cell, type Sheets, _n, _s, finalise, toDate, toNum } from "./excel";
import { readHsn, type HsnRead } from "./hsn";
import { gstinValid, stateFromGstin } from "./matcher";
import { r2, rkey } from "./util";

// The rates a jeweller's bill can carry: 0.25% cut / polished stones, 3% gold / silver / jewellery, 5% and 18%
// gift articles, 0% nil-rated
export const JEWELLER_RATES = [3, 5, 0.25, 18, 0];
// Two rates on one bill, most likely first
export const RATE_PAIRS: [number, number][] = [
  [3, 5],
  [0.25, 3],
  [0, 3],
  [0.25, 5],
  [0, 5],
  [5, 18],
  [3, 18],
  [0.25, 18],
  [0, 18],
  [0, 0.25],
];
// The tax of one line is rounded to paise in CGST and SGST each
const TAX_TOL = 0.06;

export const invKey = (no: unknown) => String(no ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

// ── the Party wise GSTR1 Summary ─────────────────────────────────────────────

export function findPartySummary(sheets: Sheets): { sheet: string; row: number; cols: Record<string, number> } | null {
  for (const [name, rows] of Object.entries(sheets)) {
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const cells = (rows[i] ?? []).map(_n);
      const at = (...names: string[]) => {
        for (const n of names) {
          const j = cells.indexOf(n);
          if (j >= 0) return j;
        }
        return -1;
      };
      const cols: Record<string, number> = {
        no: at("invoice number", "invoice no", "bill no", "bill number"),
        date: at("invoice date", "bill date", "date"),
        party: at("name of party", "party name", "party", "customer name"),
        gstin: at("gstin", "gstin/uin", "gst no"),
        type: at("tax type", "type"),
        total: at("bill amount", "invoice amount", "invoice value", "bill value"),
        taxable: at("taxable amount", "taxable value"),
        tax: at("tax amount", "total tax", "gst amount"),
      };
      if (cols.no >= 0 && cols.taxable >= 0 && cols.tax >= 0 && cols.total >= 0) return { sheet: name, row: i, cols };
    }
  }
  return null;
}

// "from 01/11/2026 To 30/11/2026" above the heading
function periodOf(rows: Cell[][], upto: number): { from: string; to: string } | null {
  for (let i = 0; i < upto; i++) {
    const text = (rows[i] ?? []).map((c) => _s(c)).join(" ");
    const m = /from\s+(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\s+to\s+(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})/i.exec(text);
    if (m) return { from: toDate(m[1]), to: toDate(m[2]) };
  }
  return null;
}

/** The bills of the Party wise GSTR1 Summary, not yet split by rate (one line at the bill's own rate when it is one). */
export function partySummaryBills(sheets: Sheets): { sheet: string; header_row: number; period: { from: string; to: string } | null; bills: any[] } | null {
  const found = findPartySummary(sheets);
  if (!found) return null;
  const { sheet, row: hi, cols } = found;
  const rows = sheets[sheet];
  const g = (r: Cell[], k: string): Cell => (cols[k] >= 0 && cols[k] < r.length ? r[cols[k]] ?? null : null);
  const bills: any[] = [];
  for (let ri = hi + 1; ri < rows.length; ri++) {
    const r = rows[ri] ?? [];
    if (!r.some((v) => v !== null && v !== "" && v !== " ")) continue;
    if (r.some((v) => /^(grand\s+)?total$/i.test(_s(v)))) break;
    const no = _s(g(r, "no"));
    if (!no) continue;
    const gstin = _s(g(r, "gstin")).toUpperCase().replace(/\s/g, "");
    const type = _s(g(r, "type")).toLowerCase();
    bills.push({
      kind: "credit",
      bill_no: no,
      date: toDate(g(r, "date")),
      party: { name: _s(g(r, "party")) || "Cash", gstin, address: "", state: gstin ? stateFromGstin(gstin) : "", pincode: "", mobile: "" },
      items: [],
      charges: [],
      cgst: 0,
      sgst: 0,
      igst: 0,
      cess: 0,
      round_off: null,
      total: toNum(g(r, "total")) || null,
      taxable: toNum(g(r, "taxable")),
      narration: "",
      extra: { tax_type: type.startsWith("c") || type.includes("inter") ? "Central" : "Local", tax: r2(toNum(g(r, "tax"))) },
      godown: "",
      // CGST + SGST on every bill; IGST only when "IGST (outside state)" is ticked on the bill (docs/AMRAPALI_DESK.md)
      inter_state: false,
      igst_tick: false,
      source: { rows: [ri + 1], sheet, format: "Party wise GSTR1 Summary" },
    });
  }
  return { sheet, header_row: hi, period: periodOf(rows, hi), bills };
}

// ── the GSTR-1 offline-tool Excel ───────────────────────────────────────────

export interface Gstr1Template {
  // B2B invoices: invoice key -> [{rate, taxable}]
  b2b: Record<string, { rate: number; taxable: number; gstin: string; pos: string }[]>;
  // B2C (small) value per rate, all places of supply together
  b2c: Record<string, number>;
  // B2C value per place of supply and rate
  b2cByPos: { pos: string; rate: number; taxable: number }[];
  // nil-rated / exempt / non-GST outward supplies to unregistered persons
  nil: number;
  hsn: HsnRead | null;
  docs: { from: string; to: string; count: number; cancelled: number } | null;
}

function headerRow(rows: Cell[][], must: string[]): { row: number; cols: Map<string, number> } | null {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = (rows[i] ?? []).map(_n);
    if (must.every((m) => cells.includes(m))) return { row: i, cols: new Map(cells.map((c, j) => [c, j] as [string, number]).reverse()) };
  }
  return null;
}

/** The GSTR-1 offline-tool workbook (sheets b2b, b2cs, exemp, hsn(b2b), hsn(b2c), docs), or null if it is not one. */
export function readGstr1Template(sheets: Sheets): Gstr1Template | null {
  const t: Gstr1Template = { b2b: {}, b2c: {}, b2cByPos: [], nil: 0, hsn: null, docs: null };
  let found = false;
  for (const [name, rows] of Object.entries(sheets)) {
    const n = name.toLowerCase().replace(/\s/g, "");
    if (n.includes("hsn")) continue;
    if (n.startsWith("b2b") && !n.startsWith("b2ba")) {
      const h = headerRow(rows, ["invoice number", "rate", "taxable value"]);
      if (!h) continue;
      found = true;
      const c = (k: string) => h.cols.get(k) ?? -1;
      for (const r of rows.slice(h.row + 1)) {
        const no = _s(r[c("invoice number")]);
        if (!no) continue;
        const key = invKey(no);
        (t.b2b[key] ??= []).push({ rate: toNum(r[c("rate")]), taxable: r2(toNum(r[c("taxable value")])), gstin: _s(r[c("gstin/uin of recipient")]).toUpperCase(), pos: _s(r[c("place of supply")]) });
      }
    } else if (n === "b2cs") {
      const h = headerRow(rows, ["place of supply", "rate", "taxable value"]);
      if (!h) continue;
      found = true;
      for (const r of rows.slice(h.row + 1)) {
        const tv = toNum(r[h.cols.get("taxable value")!]);
        if (!tv) continue;
        const rate = toNum(r[h.cols.get("rate")!]);
        t.b2c[rkey(rate)] = r2((t.b2c[rkey(rate)] ?? 0) + tv);
        t.b2cByPos.push({ pos: _s(r[h.cols.get("place of supply")!]), rate, taxable: r2(tv) });
      }
    } else if (n === "exemp") {
      const h = headerRow(rows, ["description", "nil rated supplies"]);
      if (!h) continue;
      found = true;
      for (const r of rows.slice(h.row + 1)) {
        const d = _n(r[h.cols.get("description")!]);
        if (d.includes("unregistered")) for (let j = 1; j < r.length; j++) t.nil = r2(t.nil + toNum(r[j]));
      }
    } else if (n === "docs") {
      const h = headerRow(rows, ["nature of document", "total number"]);
      if (!h) continue;
      const r = (rows[h.row + 1] ?? []) as Cell[];
      const c = (k: string) => h.cols.get(k) ?? -1;
      t.docs = { from: _s(r[c("sr no from")]), to: _s(r[c("sr no to")]), count: toNum(r[c("total number")]), cancelled: toNum(r[c("cancelled")]) };
    }
  }
  t.hsn = readHsn(sheets);
  return found || t.hsn ? t : null;
}

// ── splitting a bill's value by GST rate ────────────────────────────────────

export type Split = { rate: number; taxable: number }[];

/** The ways a bill's taxable value and tax can be split by rate: one rate, or two (most likely first). */
export function splitOptions(taxable: number, tax: number): Split[] {
  const T = r2(taxable),
    X = r2(tax);
  if (T <= 0) return [[{ rate: 0, taxable: T }]];
  for (const r of JEWELLER_RATES) if (Math.abs((T * r) / 100 - X) <= TAX_TOL) return [[{ rate: r, taxable: T }]];
  const out: Split[] = [];
  for (const [a, b] of RATE_PAIRS) {
    const tb = r2((X - (a * T) / 100) / ((b - a) / 100));
    const ta = r2(T - tb);
    if (tb > 0.5 && ta > 0.5) out.push([{ rate: a, taxable: ta }, { rate: b, taxable: tb }]);
  }
  return out;
}

const totalsOf = (choices: Split[]) => {
  const t: Record<string, number> = {};
  for (const s of choices) for (const p of s) t[rkey(p.rate)] = r2((t[rkey(p.rate)] ?? 0) + p.taxable);
  return t;
};
const gap = (a: Record<string, number>, b: Record<string, number>) => {
  let e = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) e += Math.abs((a[k] ?? 0) - (b[k] ?? 0));
  return e;
};

/** For each bill one of its options, so that their per-rate totals come as near the target as can be (best single change each round). */
export function chooseSplits(options: Split[][], target: Record<string, number> | null): number[] {
  const pick = options.map(() => 0);
  if (!target) return pick;
  const now = () => totalsOf(options.map((o, i) => o[pick[i]]));
  for (let round = 0; round < 500; round++) {
    const base = gap(now(), target);
    let best: { e: number; i: number; k: number } | null = null;
    options.forEach((o, i) => {
      if (o.length < 2) return;
      const old = pick[i];
      for (let k = 0; k < o.length; k++) {
        if (k === old) continue;
        pick[i] = k;
        const e = gap(now(), target);
        if (e < base - 0.5 && (!best || e < best.e)) best = { e, i, k };
      }
      pick[i] = old;
    });
    if (!best) break;
    const b: { e: number; i: number; k: number } = best;
    pick[b.i] = b.k;
  }
  return pick;
}

// The bill's lines for a split: tax per line at its rate, the last line taking the paise so the bill's tax stays exact
function linesFor(split: Split, tax: number, inter: boolean): any[] {
  const lines = split.filter((p) => p.taxable).map((p) => ({ name: "", rate_line: true, hsn: "", qty: 0, unit: "", rate: 0, discount: 0, amount: r2(p.taxable), gst_rate: p.rate, cgst: 0, sgst: 0, igst: 0 }));
  let left = r2(tax);
  const taxed = lines.filter((l) => l.gst_rate);
  taxed.forEach((l, i) => {
    const t = i === taxed.length - 1 ? left : r2((l.amount * l.gst_rate) / 100);
    left = r2(left - t);
    if (inter) l.igst = t;
    else {
      l.cgst = r2(t / 2);
      l.sgst = r2(t - l.cgst);
    }
  });
  return lines;
}

export interface SplitReport {
  b2b_from_template: number;
  single_rate: number;
  worked_out: number;
  // per rate: our B2C bills against the GSTR-1 Excel's b2cs + nil
  check: { rate: string; bills: number; gstr1: number; diff: number }[] | null;
  b2b_check: { bill_no: string; problem: string }[];
}

/** Split every bill's value by GST rate (see the top of this file) and finish it. */
export function splitBills(bills: any[], template: Gstr1Template | null, sellerState = "Madhya Pradesh"): SplitReport {
  const report: SplitReport = { b2b_from_template: 0, single_rate: 0, worked_out: 0, check: null, b2b_check: [] };
  const rest: { bill: any; options: Split[] }[] = [];
  for (const b of bills) {
    const tax = r2(b.extra?.tax ?? 0);
    const rows = template?.b2b[invKey(b.bill_no)];
    let split: Split | null = null;
    if (rows?.length && b.party?.gstin) {
      split = rows.map((r) => ({ rate: r.rate, taxable: r.taxable }));
      const sum = r2(split.reduce((a, p) => a + p.taxable, 0));
      const expTax = r2(split.reduce((a, p) => a + (p.taxable * p.rate) / 100, 0));
      if (Math.abs(sum - r2(b.taxable)) > 1) report.b2b_check.push({ bill_no: b.bill_no, problem: `taxable ${sum.toFixed(2)} in the GSTR-1 Excel, ${r2(b.taxable).toFixed(2)} in the summary` });
      else if (Math.abs(expTax - tax) > 1) report.b2b_check.push({ bill_no: b.bill_no, problem: `the rates in the GSTR-1 Excel give tax ${expTax.toFixed(2)}, the summary has ${tax.toFixed(2)}` });
      else if (rows[0].gstin && rows[0].gstin !== b.party.gstin) report.b2b_check.push({ bill_no: b.bill_no, problem: `GSTIN ${rows[0].gstin} in the GSTR-1 Excel, ${b.party.gstin} in the summary` });
      b.extra.rate_split = "GSTR-1 Excel (b2b)";
      report.b2b_from_template++;
    } else {
      const options = splitOptions(b.taxable, tax);
      if (options.length === 1) {
        split = options[0];
        b.extra.rate_split = split.length === 1 ? "one rate" : "worked out";
        if (split.length === 1) report.single_rate++;
        else report.worked_out++;
      } else if (options.length) {
        rest.push({ bill: b, options });
        report.worked_out++;
      } else {
        split = [{ rate: b.taxable ? Math.round(((tax / b.taxable) * 100) * 100) / 100 : 0, taxable: b.taxable }];
        b.extra.rate_split = "not found";
      }
    }
    if (split) b.items = linesFor(split, tax, !!b.inter_state);
  }

  // two-rate bills: the month's B2C per-rate totals of the GSTR-1 Excel decide between the possible pairs
  const unreg = bills.filter((b) => !b.party?.gstin || !template?.b2b[invKey(b.bill_no)]?.length);
  let target: Record<string, number> | null = null;
  if (template && (Object.keys(template.b2c).length || template.nil)) {
    target = { ...template.b2c };
    if (template.nil) target["0"] = r2((target["0"] ?? 0) + template.nil);
    // the fixed part (bills of one rate) is part of the month too
    const fixed = totalsOf(unreg.filter((b) => !rest.some((r) => r.bill === b)).map((b) => (b.items ?? []).map((l: any) => ({ rate: l.gst_rate, taxable: l.amount }))));
    const want: Record<string, number> = {};
    for (const k of new Set([...Object.keys(target), ...Object.keys(fixed)])) want[k] = r2((target[k] ?? 0) - (fixed[k] ?? 0));
    const pick = chooseSplits(
      rest.map((r) => r.options),
      want
    );
    rest.forEach((r, i) => (r.bill.items = linesFor(r.options[pick[i]], r2(r.bill.extra.tax), !!r.bill.inter_state)));
  } else rest.forEach((r) => (r.bill.items = linesFor(r.options[0], r2(r.bill.extra.tax), !!r.bill.inter_state)));
  for (const r of rest) {
    r.bill.extra.rate_split = "worked out";
    r.bill.extra.split_choices = r.options.length;
  }

  for (const b of bills) {
    if (!b.inter_state && b.party?.gstin && stateFromGstin(b.party.gstin) && stateFromGstin(b.party.gstin) !== sellerState) b.extra.pos = sellerState;
    finalise(b);
    const w: string[] = b.warnings;
    const how = b.extra.rate_split;
    if (how === "worked out")
      w.unshift(
        `The summary gives no GST rate: the value is split ${b.items.map((l: any) => `${rkey(l.gst_rate)}% ${l.amount.toFixed(2)}`).join(" + ")} from the tax${
          template ? " and the month's GSTR-1 rate totals" : ""
        }. Check it with the bill.`
      );
    if (how === "not found") w.unshift(`The tax ${r2(b.extra.tax).toFixed(2)} is not a GST rate of the value (${r2(b.taxable).toFixed(2)}), nor two of 0.25 / 3 / 5 / 18%. Type the lines from the bill.`);
    if (b.extra.pos) w.push(`GSTIN is of ${stateFromGstin(b.party.gstin)} but the bill charges CGST + SGST: place of supply ${sellerState} (the goods were delivered at the shop).`);
    if (b.party?.gstin && !gstinValid(b.party.gstin)) {
      // finalise already says so
    }
    if (b.extra.tax_type === "Central") w.push("The summary says Tax Type Central (IGST); it is entered as CGST + SGST. Tick 'IGST (outside state)' on the bill if the bill charged IGST.");
  }

  if (target) {
    const ours = totalsOf(unreg.map((b) => (b.items ?? []).map((l: any) => ({ rate: l.gst_rate, taxable: l.amount }))));
    report.check = [...new Set([...Object.keys(target), ...Object.keys(ours)])]
      .sort((a, b) => Number(a) - Number(b))
      .map((rate) => ({ rate, bills: r2(ours[rate] ?? 0), gstr1: r2(target![rate] ?? 0), diff: r2((ours[rate] ?? 0) - (target![rate] ?? 0)) }));
  }
  return report;
}

/** Read both files: the summary (required) and the GSTR-1 Excel (optional). */
export function amrapaliSales(summary: Sheets, gstr1: Sheets | null, sellerState = "Madhya Pradesh") {
  const s = partySummaryBills(summary);
  if (!s) return null;
  const template = gstr1 ? readGstr1Template(gstr1) : null;
  const report = splitBills(s.bills, template, sellerState);
  return { ...s, template, report };
}
