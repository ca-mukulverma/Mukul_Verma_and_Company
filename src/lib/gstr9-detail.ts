import { addHeads, Heads, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";
import type { Gstr1Detail, Gstr2bDetail, HsnLine, PurchaseDoc } from "@/lib/gst-read/detail";
import { purchaseKey } from "@/lib/gst-read/detail";
import { addRateTables, isTaxedKey, netOf, RateTable, rateLabel, rateTableTotal, ROUND_OFF, sortRateKeys, subRateTables, taxAtRate } from "@/lib/gstr9-rates";

// The rate-wise working, HSN (table 17) and the year's items in the next
// year's returns (docs/GSTR9.md §7–§9), from the returns read invoice by
// invoice (lib/gst-read/detail.ts) and the books (typed, or from Tally).
// Plain functions: the same figures on screen and in the Excel.

export interface JobDetail {
  builtAt: string;
  builtBy: string;
  files: { sales: number; twoB: number };
  errors: string[];
  // Read with each file's GSTIN checked; missing in an older one, read again
  gstinChecked?: boolean;
  gstr1: Gstr1Detail;
  gstr2b: Gstr2bDetail;
  docs: { sales: number; purchases: number };
}

export const readDetail = (raw: unknown): JobDetail | null => {
  const d = raw as JobDetail | null;
  return d && typeof d === "object" && d.gstr1 && d.gstr2b ? d : null;
};

// ── Books by rate ──

// One period's books by rate (a month, or "year" when the books are typed
// for the whole year): the same as GSTR-1, or typed (or from Tally)
export interface BookRates {
  same?: boolean;
  rates?: RateTable;
}

export const YEAR_KEY = "year";

// GSTR-1 (as corrected) by rate for a period: a month, or the year
// (months: the period's months, or every month for the year)
export function gstr1Rates(detail: JobDetail | null, period: string, months: string[]): RateTable | null {
  if (!detail) return null;
  if (period !== YEAR_KEY && months.length <= 1) return detail.gstr1.ratesByMonth[period] ?? null;
  const list = months.map((m) => detail.gstr1.ratesByMonth[m]).filter(Boolean);
  return list.length ? addRateTables(...list) : null;
}

// The books' rate-wise figures of a period, as chosen
export function bookRatesOf(entry: BookRates | undefined, g1: RateTable | null): RateTable | null {
  if (!entry) return null;
  if (entry.same) return g1;
  return entry.rates && Object.keys(entry.rates).length ? entry.rates : null;
}

// ── Rate-wise comparison (RATE WISE DETAILS OF SALES) ──

export interface RateRow {
  key: string;
  asFiled: Heads;
  corrected: Heads;
  books: Heads | null;
  hsn: Heads | null;
  // Books less GSTR-1 as corrected; HSN less GSTR-1 as filed
  booksDiff: Heads | null;
  hsnDiff: Heads | null;
  // Tax at the rate less tax charged (GSTR-1 as corrected)
  taxCheck: number | null;
}

// The longest HSN description kept in the working (the official one of 9022
// is 357 letters); longer ones are cut, not refused
export const HSN_DESC_MAX = 1000;

// A table 17 line's rate as the working's key: "18%" → "18"; "0" (as the
// offline tool and Claude write nil / exempt) → "nil"
export function hsnRateKey(rate: string): string {
  const r = String(rate ?? "").trim().replace(/%$/, "").toLowerCase();
  if ((["nil", "exempt", "nongst", "zero"] as string[]).includes(r)) return r;
  const n = Number(r);
  if (r === "" || !Number.isFinite(n)) return r;
  return n === 0 ? "nil" : String(round2(n));
}

// The rates table 17 is compared at: every taxed rate, and nil-rated,
// exempt and non-GST supplies (table 17 holds their HSN too)
const hsnCompared = (key: string) => isTaxedKey(key) || key === "nil" || key === "exempt" || key === "nongst";

export function hsnByRate(lines: HsnLine[]): Record<string, Heads> {
  const out: Record<string, Heads> = {};
  for (const l of lines) {
    const k = hsnRateKey(l.rate);
    out[k] = addHeads(out[k], { taxable: l.taxable, igst: l.igst, cgst: l.cgst, sgst: l.sgst, cess: l.cess });
  }
  return out;
}

// oneA: GSTR-1A for the rate-wise working (oneAWorking): extra is added
// (the PDF's remainder at the rate staff chose, or 1A typed by rate); less
// is taken out of the figures read (the zip's documents, when 1A is typed)
export function rateRows(detail: JobDetail | null, books: RateTable | null, hsn: HsnLine[] | null, oneA?: { extra: RateTable | null; less: RateTable | null } | null): RateRow[] {
  const extra = oneA?.extra ?? null;
  const asFiled = subRateTables(addRateTables(detail?.gstr1.ratesAsFiled ?? {}, extra), oneA?.less);
  const corrected = subRateTables(addRateTables(...Object.values(detail?.gstr1.ratesByMonth ?? {}), extra), oneA?.less);
  const byHsn = hsn ? hsnByRate(hsn) : null;
  const keys = sortRateKeys([...Object.keys(asFiled), ...Object.keys(corrected), ...Object.keys(books ?? {}), ...Object.keys(byHsn ?? {})]);
  return keys.map((key) => {
    const c = netOf(corrected[key]);
    const f = netOf(asFiled[key]);
    const b = books ? netOf(books[key]) : null;
    const h = byHsn ? byHsn[key] ?? { ...ZERO } : null;
    const at = taxAtRate(key, c);
    return {
      key,
      asFiled: f,
      corrected: c,
      books: b,
      hsn: h,
      booksDiff: b ? subHeads(b, c) : null,
      hsnDiff: h && hsnCompared(key) ? subHeads(h, f) : null,
      taxCheck: at === null ? null : round2(at - totalTax({ ...c, cess: 0 })),
    };
  });
}

// ── HSN (table 17) ──

export interface HsnMonth {
  month: string;
  // Sales of the month (GSTR-1 as corrected, net of notes), all rates
  sales: number;
  // Taxable value in the month's HSN summary as read; null: not known (a
  // detail read before HSN was kept by month)
  hsn: number | null;
}

// Month by month: the sales against the HSN summary read from GSTR-1, so a
// month whose HSN wasn't read (or wasn't filed) shows before table 17 is made
export function hsnCoverage(detail: JobDetail | null): HsnMonth[] {
  if (!detail) return [];
  const known = detail.gstr1.hsnMonths;
  return Object.keys(detail.gstr1.ratesByMonth)
    .sort()
    .map((month) => ({ month, sales: round2(rateTableTotal(detail.gstr1.ratesByMonth[month]).taxable), hsn: known ? (known[month] ?? 0) : null }));
}

// Months whose HSN falls short of the sales by more than 1% (and ₹1,000)
export const hsnShortMonths = (list: HsnMonth[]) => list.filter((m) => m.hsn !== null && m.sales - m.hsn > Math.max(1000, Math.abs(m.sales) * 0.01));

export interface Hsn17Line extends HsnLine {
  // Concessional rate (Y/N in the offline tool)
  conc?: boolean;
}

export interface HsnCheck {
  level: "warn" | "error";
  text: string;
  index?: number;
}

const rupees = (n: number) => `₹${round2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// aato: the previous year's AATO (6-digit HSN above ₹5 crore, else 4)
export function hsnChecks(lines: Hsn17Line[], aato: number | null, rows: RateRow[]): HsnCheck[] {
  const out: HsnCheck[] = [];
  const digits = aato != null && aato > 5_00_00_000 ? 6 : 4;
  lines.forEach((l, index) => {
    const code = l.hsn.replace(/\s/g, "");
    if (!code) out.push({ level: "error", index, text: `Line ${index + 1}: HSN to be entered (${rateLabel(hsnRateKey(l.rate))}, taxable ${rupees(l.taxable)}): type the code from the books or the invoices` });
    else if (!/^\d+$/.test(code)) out.push({ level: "error", index, text: `Line ${index + 1}: HSN "${l.hsn}" is not a number` });
    else if (code.length < digits) out.push({ level: "error", index, text: `Line ${index + 1}: HSN ${code} has ${code.length} digits; at least ${digits} are needed (AATO ${aato != null && aato > 5_00_00_000 ? "above" : "up to"} ₹5 crore)` });
    if (code.startsWith("99") && (l.uqc !== "NA" || l.qty !== 0)) out.push({ level: "warn", index, text: `Line ${index + 1}: SAC ${code} is a service: UQC should be NA and quantity 0` });
    if (code && !code.startsWith("99") && (!l.uqc || l.uqc === "NA") && l.taxable) out.push({ level: "warn", index, text: `Line ${index + 1}: HSN ${code} is goods: give the UQC and quantity` });
    const at = taxAtRate(l.rate, { taxable: l.taxable, igst: 0, cgst: 0, sgst: 0, cess: 0 });
    const tax = round2(l.igst + l.cgst + l.sgst);
    if (at !== null && Math.abs(at - tax) > Math.max(1, Math.abs(at) * 0.001)) {
      out.push({ level: "warn", index, text: `Line ${index + 1}: tax ${rupees(tax)} is not ${l.rate}% of ${rupees(l.taxable)} (${rupees(at)})` });
    }
    if (Math.abs(l.cgst - l.sgst) >= 1) out.push({ level: "error", index, text: `Line ${index + 1}: Central and State tax differ` });
  });
  for (const r of rows) {
    if (!r.hsnDiff) continue;
    const gap = r.hsnDiff;
    if (Math.abs(gap.taxable) >= 1 || Math.abs(totalTax(gap)) >= 1) {
      out.push({ level: "warn", text: `${r.key}%: HSN differs from GSTR-1 by taxable ${rupees(gap.taxable)}, tax ${rupees(totalTax(gap))} — use "Adjust" to put the difference in the largest HSN of that rate` });
    }
  }
  return out;
}

// What staff must enter by hand: lines without an HSN code (a difference
// put on a new line, or Claude's amount with no code to go on), and rates
// with sales but no table 17 line at all
export function hsnNeeded(lines: Hsn17Line[], rows: RateRow[]): { blank: number[]; rates: RateRow[] } {
  const blank = lines.flatMap((l, i) => (l.hsn.trim() ? [] : [i]));
  const has = new Set(lines.map((l) => hsnRateKey(l.rate)));
  const rates = rows.filter((r) => r.hsnDiff && !has.has(r.key) && (Math.abs(r.hsnDiff.taxable) >= 1 || Math.abs(totalTax(r.hsnDiff)) >= 1));
  return { blank, rates };
}

// Puts GSTR-1's difference at a rate into the largest HSN line of that rate
// (a new line without HSN when there is none)
export function adjustHsn(lines: Hsn17Line[], rate: string, gap: Heads): Hsn17Line[] {
  const next = lines.map((l) => ({ ...l }));
  let target = -1;
  next.forEach((l, i) => {
    if (hsnRateKey(l.rate) === rate && (target < 0 || Math.abs(l.taxable) > Math.abs(next[target].taxable))) target = i;
  });
  if (target < 0) {
    next.push({ hsn: "", desc: `HSN to be entered: ${rateLabel(rate)}`, uqc: "NA", qty: 0, rate, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 });
    target = next.length - 1;
  }
  const t = next[target];
  // gap is HSN less GSTR-1: take it off
  t.taxable = round2(t.taxable - gap.taxable);
  t.igst = round2(t.igst - gap.igst);
  t.cgst = round2(t.cgst - gap.cgst);
  t.sgst = round2(t.sgst - gap.sgst);
  t.cess = round2(t.cess - gap.cess);
  return next;
}

// Table 17 for pasting into the offline tool: HSN, description, UQC,
// quantity, taxable value, concessional (Y/N), rate, IGST, CGST, SGST, cess
export function hsnToTsv(lines: Hsn17Line[]): string {
  return lines
    .map((l) => [l.hsn, l.desc, l.uqc, l.qty, l.taxable, l.conc ? "Y" : "N", isTaxedKey(l.rate) ? l.rate : "0", l.igst, l.cgst, l.sgst, l.cess].join("\t"))
    .join("\n");
}

// ── 2B documents ticked as claimed (8C / 13, 6A1) ──

export const claimedTotal = (list: PurchaseDoc[], ticked: string[] | undefined): Heads => {
  const set = new Set(ticked ?? []);
  return addHeads(...list.filter((p) => set.has(purchaseKey(p))).map((p) => p.h));
};

// ── GSTR-9C table 9: tax payable rate-wise per books ──

export interface R9cRow {
  label: string;
  key: string;
  books: Heads;
}

// rcm: the books' RCM output (liability), with its taxable value
export function r9cTable9(books: RateTable | null, rcm: Heads): R9cRow[] {
  const rows: R9cRow[] = [];
  for (const key of sortRateKeys(Object.keys(books ?? {}))) {
    if (!isTaxedKey(key)) continue;
    rows.push({ key, label: `${key}%`, books: netOf(books![key]) });
  }
  rows.push({ key: "rcm", label: "Reverse charge: RCM output (tax payable by the firm as recipient)", books: { ...rcm } });
  return rows;
}

export { rateTableTotal, ROUND_OFF };
