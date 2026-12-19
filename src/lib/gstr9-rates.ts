import { addHeads, Heads, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";

// Tax rates of FY 2025-26 (docs/GSTR9.md §7.4): the 9C tool's list, with
// the 40% rate from 22 September 2025. Sales are kept by "rate key": the
// rate as text ("18", "0.25") or one of the buckets without tax.

export const TAX_RATES = [5, 6, 12, 18, 28, 40, 3, 1.5, 1, 0.25, 0.1] as const;

// Sales without tax, each its own line (GSTR-9 5A/5B, 5D, 5E, 5F)
export const NO_TAX_KEYS = ["zero", "exempt", "nil", "nongst"] as const;
export type NoTaxKey = (typeof NO_TAX_KEYS)[number];

export const NO_TAX_LABELS: Record<NoTaxKey, string> = {
  zero: "Exports / SEZ without tax (0%)",
  exempt: "Exempt",
  nil: "Nil rated",
  nongst: "Non-GST",
};

// "18" for 18%, "0.25" for 0.25%; an unusual rate keeps its own key
export const rateKey = (rate: number) => String(round2(rate));

export function rateLabel(key: string) {
  if ((NO_TAX_KEYS as readonly string[]).includes(key)) return NO_TAX_LABELS[key as NoTaxKey];
  if (key === "odd") return "Rate not clear";
  return `${key}%`;
}

export const isTaxedKey = (key: string) => Number.isFinite(Number(key)) && Number(key) > 0;

// Rates first (in the 9C order), then the buckets without tax, then the rest
export function sortRateKeys(keys: Iterable<string>): string[] {
  const order = (k: string) => {
    const known = TAX_RATES.indexOf(Number(k) as (typeof TAX_RATES)[number]);
    if (isTaxedKey(k)) return known >= 0 ? known : 50 + Number(k) / 100;
    const nt = (NO_TAX_KEYS as readonly string[]).indexOf(k);
    if (nt >= 0) return 100 + nt;
    return 200;
  };
  return [...new Set(keys)].sort((a, b) => order(a) - order(b));
}

// The rate a taxable value and its tax work out to, snapped to a known rate
// when within the tolerance (rounding of tax per invoice); null: no tax.
// "odd": tax that matches no rate.
export function rateOf(taxable: number, tax: number, tolerancePct = 0.05): string | null {
  if (Math.abs(taxable) < 0.5) return Math.abs(tax) >= 0.5 ? "odd" : null;
  if (Math.abs(tax) < 0.5) return null;
  const pct = (tax / taxable) * 100;
  let best: number | null = null;
  for (const r of TAX_RATES) if (best === null || Math.abs(pct - r) < Math.abs(pct - best)) best = r;
  if (best !== null && Math.abs(pct - best) <= Math.max(tolerancePct, best * 0.005)) return rateKey(best);
  return "odd";
}

// Tax at the rate on the taxable value, split as the heads already are
// (IGST, or CGST + SGST), to check the tax charged
export function taxAtRate(key: string, h: Heads): number | null {
  if (!isTaxedKey(key)) return null;
  return round2((h.taxable * Number(key)) / 100);
}

// Sales and notes of one rate: notes are credit notes less debit notes
export interface RateCell {
  sales: Heads;
  notes: Heads;
}
export type RateTable = Record<string, RateCell>;

export const netOf = (c: RateCell | undefined): Heads => (c ? subHeads(c.sales, c.notes) : { ...ZERO });

// a – b, rate by rate
export function subRateTables(a: RateTable, b: RateTable | null | undefined): RateTable {
  if (!b) return a;
  const neg: RateTable = Object.fromEntries(Object.entries(b).map(([k, c]) => [k, { sales: subHeads(ZERO, c.sales), notes: subHeads(ZERO, c.notes) }]));
  return addRateTables(a, neg);
}

export function addRateTables(...list: (RateTable | null | undefined)[]): RateTable {
  const out: RateTable = {};
  for (const t of list) {
    if (!t) continue;
    for (const [k, c] of Object.entries(t)) {
      const was = out[k] ?? { sales: { ...ZERO }, notes: { ...ZERO } };
      out[k] = { sales: addHeads(was.sales, c.sales), notes: addHeads(was.notes, c.notes) };
    }
  }
  return out;
}

export function rateTableTotal(t: RateTable | null | undefined): Heads {
  return addHeads(...Object.values(t ?? {}).map(netOf));
}

// Differences under this many rupees are rounding (the books are taken as
// equal to GSTR-1 when "same as GSTR-1" is chosen)
export const ROUND_OFF = 10;

export const headsTax = totalTax;
