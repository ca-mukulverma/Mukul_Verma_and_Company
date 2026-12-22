/* eslint-disable @typescript-eslint/no-explicit-any */
// Amrapali's HSN working (docs/AMRAPALI_DESK.md, "HSN by stock item"): one HSN is typed for each stock item (= GST
// rate: Gems, Jewellery, Gift 5%, Gift 18%) of the month; the value and tax come from the bills entered, Excel and
// handwritten, so the working always ties to them. Quantity is typed on each bill, or as one total per stock item.
// The billing software's own total per stock item is compared, never enforced. Pure: browser and tests.
import { type HsnKind, KINDS, type HsnRules, type TieOut, billKind, cleanHsn, returnHsn, toUqc } from "./gstr-hsn";
import { HEADS, type Heads, billTotals, diffs, memoRates, rateKey, share, totals } from "./hsn";
import type { Batch, Bill } from "./types";
import { money, r2, round } from "./util";

type PerKind = Partial<Record<HsnKind, number>>;

// A part of a stock item under another HSN (coins, silver articles ...); the rest stays under the item's own HSN
export interface HsnPart {
  hsn: string;
  desc: string;
  uqc: string;
  // taxable value and quantity of the part
  value: PerKind;
  qty: PerKind;
}

export interface ItemHsn {
  hsn: string;
  desc: string;
  uqc: string;
  // total quantity typed for the month; not typed = the sum of the bills' quantities
  qty?: PerKind;
  // the billing software's taxable total, to compare
  software?: number | null;
  parts?: HsnPart[];
}

export type HsnTable = Record<string, ItemHsn>;
// One month as saved; cleared = "Clear HSN" was pressed, so nothing is suggested from other months
export interface HsnMonth {
  rates: HsnTable;
  cleared?: boolean;
  by?: string;
  at?: number;
}
export type HsnMonths = Record<string, HsnMonth>;

// Carat is not in the GST unit list, so gems go as OTH
const UNIT_OF: Record<string, string> = { "3": "GMS", "0.25": "OTH", "5": "NOS", "18": "NOS" };
// Excel's split by rate is solved from the tax, so a few rupees' difference is usual
export const SOFTWARE_TOL = 5;

export const itemName = (names: Record<string, string>, rate: string) => names[rate]?.trim() || (rate === "0" ? "Nil-rated" : `GST ${rate}%`);

export const blankItem = (rate: string, names: Record<string, string>): ItemHsn => ({ hsn: "", desc: itemName(names, rate), uqc: UNIT_OF[rate] ?? "OTH" });

export const hsnValid = (h: unknown) => /^(\d{4}|\d{6}|\d{8})$/.test(cleanHsn(h));

/** The month's table: as saved; else the HSNs of the latest other month, to be looked at and saved. */
export function monthTable(months: HsnMonths, month: string): { table: HsnTable; saved: boolean; from: string } {
  const own = months[month];
  if (own) return { table: own.rates ?? {}, saved: !own.cleared, from: "" };
  const from = Object.keys(months)
    .filter((m) => !months[m].cleared && Object.keys(months[m].rates ?? {}).length)
    .sort()
    .pop();
  if (!from) return { table: {}, saved: false, from: "" };
  const table = Object.fromEntries(Object.entries(months[from].rates).map(([k, e]) => [k, { hsn: e.hsn, desc: e.desc, uqc: e.uqc }]));
  return { table, saved: false, from };
}

/** Why bills cannot be entered in Tally yet: a stock item on them has no HSN saved for the month ("" = they can). */
export function itemHsnStop(bills: Bill[], months: HsnMonths, month: string, names: Record<string, string>): string {
  const { table, saved } = monthTable(months, month);
  const rates = [...new Set(bills.flatMap((b) => Object.keys(memoRates(b)).filter((k) => memoRates(b)[k])))].sort((a, b) => Number(a) - Number(b));
  const missing = rates.filter((k) => !saved || !hsnValid(table[k]?.hsn));
  if (!missing.length) return "";
  return `HSN is not saved for ${missing.map((k) => itemName(names, k)).join(", ")}. Open 'HSN by stock item', type one HSN for each and Save. Bills are entered in Tally only after that.`;
}

/** A bill's value and tax by GST rate; the bill's own tax is shared out, so it adds up to the bill exactly. */
export function billByRate(bill: any): Record<string, Heads> {
  const rates = memoRates(bill);
  const keys = Object.keys(rates);
  const out: Record<string, Heads> = Object.fromEntries(keys.map((k) => [k, { taxable: rates[k], igst: 0, cgst: 0, sgst: 0, cess: 0 }]));
  let taxed = keys.filter((k) => (rates[k] * Number(k)) / 100);
  if (!taxed.length) taxed = keys;
  const weights = taxed.map((k) => (rates[k] * Number(k)) / 100 || rates[k]);
  for (const h of ["igst", "cgst", "sgst", "cess"] as const) {
    const t = r2(bill[h]);
    if (t) share(t, weights).forEach((v, i) => (out[taxed[i]][h] = v));
  }
  return out;
}

/** A bill's quantity at a rate: typed on the bill, else the weights / numbers on its lines when they are in the item's unit. */
export function billQty(bill: any, rate: string, uqc: string): { qty: number | null; typed: boolean } {
  const t = bill.hsn_qty?.[rate];
  if (t !== undefined && t !== null && t !== "") return { qty: Number(t) || 0, typed: true };
  const lines = (bill.items ?? []).filter((l: any) => rateKey(l.gst_rate) === rate && Number(l.amount));
  const unit = toUqc(uqc)[0];
  if (!lines.length || !lines.every((l: any) => Number(l.qty) > 0 && String(l.unit ?? "").trim() && toUqc(l.unit)[0] === unit)) return { qty: null, typed: false };
  return { qty: round(lines.reduce((a: number, l: any) => a + Number(l.qty), 0), 3), typed: false };
}

/** The software's taxable per rate from the HSN sheet loaded with the bills (null: none loaded). */
export function sheetByRate(batches: Batch[]): Record<string, number> | null {
  let sheets = batches.filter((b) => b.kind === "credit" && b.info?.hsn).sort((a, b) => a.created_at - b.created_at);
  if (!sheets.length) return null;
  // the month brought in again: the latest sheet has the whole month
  if (sheets.some((b) => b.info.skipped_totals)) sheets = sheets.slice(-1);
  const out: Record<string, number> = {};
  for (const b of sheets) for (const r of b.info.hsn.rows ?? []) out[rateKey(r.rate)] = r2((out[rateKey(r.rate)] ?? 0) + (Number(r.taxable) || 0));
  return out;
}

export interface ItemBill {
  id: string;
  batch_id: string;
  bill_no: string;
  date: string;
  party: string;
  kind: HsnKind;
  handwritten: boolean;
  taxable: number;
  tax: number;
  qty: number | null;
  typed: boolean;
  // the split by rate was worked out from the tax and nobody has checked the bill yet
  estimated: boolean;
}

export interface ItemSide extends Heads {
  qty: number;
  // the bills' own quantities added up, and how many bills have none
  billQty: number;
  noQty: number;
  bills: number;
}

export interface ItemRow {
  rate: string;
  name: string;
  entry: ItemHsn;
  side: Record<HsnKind, ItemSide>;
  bills: ItemBill[];
  estimated: number;
  // the Excel bills only: the software does not have the handwritten ones
  excel: number;
  software: number | null;
  fromSheet: boolean;
  diff: number | null;
}

/** The month's working from its files and the table (as saved, or as being typed). */
export function itemWorking(batches: Batch[], table: HsnTable, names: Record<string, string>, rules: HsnRules = {}) {
  const all = batches.flatMap((b) => b.bills);
  const items = new Map<string, ItemRow>();
  const side = (): ItemSide => ({ taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, qty: 0, billQty: 0, noQty: 0, bills: 0 });
  const row = (rate: string) => {
    if (!items.has(rate)) {
      items.set(rate, { rate, name: itemName(names, rate), entry: { ...blankItem(rate, names), ...(table[rate] ?? {}) }, side: { b2b: side(), b2c: side() }, bills: [], estimated: 0, excel: 0, software: null, fromSheet: false, diff: null });
    }
    return items.get(rate)!;
  };
  for (const k of Object.keys(names)) row(rateKey(k));
  const sheet = sheetByRate(batches);
  for (const [k, v] of Object.entries(sheet ?? {})) if (v) row(k);

  for (const b of all) {
    const kind = billKind(b);
    for (const [rate, h] of Object.entries(billByRate(b))) {
      const tax = r2(h.igst + h.cgst + h.sgst + h.cess);
      if (!h.taxable && !tax) continue;
      const it = row(rate);
      const s = it.side[kind];
      for (const k of HEADS) s[k] = r2(s[k] + h[k]);
      const q = billQty(b, rate, it.entry.uqc);
      s.bills++;
      if (q.qty === null) s.noQty++;
      else s.billQty = round(s.billQty + q.qty, 3);
      const estimated = b.extra?.rate_split === "worked out" && !b.checked && !b.posted;
      if (estimated) it.estimated++;
      if (b.kind === "credit") it.excel = r2(it.excel + h.taxable);
      it.bills.push({ id: b.id, batch_id: b.batch_id, bill_no: b.bill_no, date: b.date, party: b.party?.name ?? "", kind, handwritten: b.kind === "cash", taxable: h.taxable, tax, qty: q.qty, typed: q.typed, estimated });
    }
  }

  const problems: string[] = [];
  const notes: string[] = [];
  const rows: any[] = [];
  const list = [...items.values()].sort((a, b) => Number(a.rate) - Number(b.rate));
  for (const it of list) {
    const e = it.entry;
    const typed = e.software !== undefined && e.software !== null;
    it.software = typed ? r2(e.software) : sheet ? sheet[it.rate] ?? 0 : null;
    it.fromSheet = !typed && !!sheet;
    it.diff = it.software === null ? null : r2(it.excel - it.software);
    if (it.diff !== null && Math.abs(it.diff) > SOFTWARE_TOL) notes.push(`${it.name}: the Excel bills have ${money(it.excel)}, the software ${money(it.software)} (difference ${money(it.diff)}).`);
    if (it.estimated) notes.push(`${it.name}: ${it.estimated} bill(s) not checked yet have two GST rates worked out from the tax. Check them with the bill.`);
    for (const kind of KINDS) {
      const s = it.side[kind];
      const K = kind.toUpperCase();
      const own = e.qty?.[kind];
      s.qty = own ? Number(own) : s.billQty;
      const parts = (e.parts ?? []).filter((p) => Number(p.value?.[kind]) || Number(p.qty?.[kind]));
      if (!s.bills && !parts.length) continue;
      if (!own && s.noQty) notes.push(`${it.name}, ${K}: quantity missing on ${s.noQty} of ${s.bills} bill(s).`);
      const partValue = r2(parts.reduce((a, p) => a + (Number(p.value?.[kind]) || 0), 0));
      const partQty = round(parts.reduce((a, p) => a + (Number(p.qty?.[kind]) || 0), 0), 3);
      if (partValue > s.taxable + 0.005) {
        problems.push(`${it.name}, ${K}: the other HSNs add up to ${money(partValue)}, more than the stock item's ${money(s.taxable)}.`);
        parts.length = 0;
      } else if (partQty > s.qty + 0.0005) notes.push(`${it.name}, ${K}: the other HSNs' quantity ${partQty} is more than the total ${s.qty}.`);
      const lines = [
        { hsn: e.hsn, desc: e.desc, uqc: e.uqc, taxable: parts.length ? r2(s.taxable - partValue) : s.taxable, qty: parts.length ? Math.max(0, round(s.qty - partQty, 3)) : s.qty },
        ...parts.map((p) => ({ hsn: p.hsn, desc: p.desc, uqc: p.uqc || e.uqc, taxable: r2(p.value?.[kind]), qty: Number(p.qty?.[kind]) || 0 })),
      ].filter((l, i) => l.taxable || (i === 0 && !parts.length)) as any[];
      for (const h of ["igst", "cgst", "sgst", "cess"] as const) share(s[h], lines.map((l) => l.taxable)).forEach((v, i) => (lines[i][h] = v));
      for (const l of lines) rows.push({ ...l, kind, rate: Number(it.rate), value: r2(l.taxable + l.igst + l.cgst + l.sgst + l.cess) });
    }
  }

  const ret = returnHsn(rows, rules);
  ret.problems.unshift(...problems);
  ret.notes.unshift(...notes);
  const tie: TieOut[] = KINDS.map((kind) => ({ kind, bills: billTotals(all.filter((b) => billKind(b) === kind)) as any, hsn: totals(ret[kind]) as any }));
  const ties = tie.every((t) => !Object.keys(diffs(t.bills, t.hsn, 0.01)).length);
  return { items: list, ret, tie, ok: ties && !ret.problems.length, bills: all.length, hasSheet: !!sheet };
}
export type ItemWorking = ReturnType<typeof itemWorking>;

/** The table ready to save: codes cleaned, empty lines and zeros left out. */
export function cleanTable(table: HsnTable): HsnTable {
  const per = (p?: PerKind): PerKind => Object.fromEntries(KINDS.filter((k) => Number(p?.[k])).map((k) => [k, Number(p![k])]));
  const out: HsnTable = {};
  for (const [rate, e] of Object.entries(table)) {
    const parts = (e.parts ?? [])
      .map((p) => ({ hsn: cleanHsn(p.hsn), desc: String(p.desc ?? "").trim(), uqc: p.uqc || e.uqc, value: per(p.value), qty: per(p.qty) }))
      .filter((p) => p.hsn || Object.keys(p.value).length || Object.keys(p.qty).length);
    out[rate] = {
      hsn: cleanHsn(e.hsn),
      desc: String(e.desc ?? "").trim(),
      uqc: e.uqc,
      ...(Object.keys(per(e.qty)).length ? { qty: per(e.qty) } : {}),
      ...(e.software !== undefined && e.software !== null ? { software: r2(e.software) } : {}),
      ...(parts.length ? { parts } : {}),
    };
  }
  return out;
}

/** Two more sheets for the HSN Excel: each stock item's totals, and its bills. */
export function detailSheets(w: ItemWorking): { name: string; rows: (string | number | null)[][] }[] {
  const items: (string | number | null)[][] = [["Stock item", "GST %", "HSN", "Table", "Bills", "Quantity", "Unit", "Taxable value", "IGST", "CGST", "SGST", "Cess"]];
  const bills: (string | number | null)[][] = [["Stock item", "GST %", "Bill no.", "Date", "Party", "Table", "Quantity", "Taxable value", "Tax"]];
  for (const it of w.items) {
    for (const k of KINDS) {
      const s = it.side[k];
      if (s.bills) items.push([it.name, Number(it.rate), [it.entry.hsn, ...(it.entry.parts ?? []).map((p) => p.hsn)].filter(Boolean).join(", "), k.toUpperCase(), s.bills, s.qty, it.entry.uqc, s.taxable, s.igst, s.cgst, s.sgst, s.cess]);
    }
    for (const b of it.bills) bills.push([it.name, Number(it.rate), b.bill_no, b.date.split("-").reverse().join("-"), b.party, b.kind.toUpperCase(), b.qty, b.taxable, b.tax]);
  }
  return [
    { name: "Stock items", rows: items },
    { name: "Bills by stock item", rows: bills },
  ];
}
