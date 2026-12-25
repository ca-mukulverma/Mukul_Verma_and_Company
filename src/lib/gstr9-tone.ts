import type { Heads } from "@/lib/gst-read/types";

// Red or green for a difference, from the department's eye (docs/GSTR9.md
// §7.2): green where more tax is paid / more sales declared, or less ITC is
// taken; red where less tax is paid, or more ITC is taken.

export type Tone = "good" | "bad";

// The side of each difference that is fine for the department: 1 when it is
// positive, -1 when negative. A key not here is red either way.
const FINE: Record<string, 1 | -1> = {
  // Differences tab: sales. GSTR-3B less than GSTR-1: tax short paid
  g1_g3: -1,
  g1_books: 1,
  g3_books: 1,
  // ITC taken: less than the 2B / books is fine; reversed: more is fine
  itc3b_2b: -1,
  itc3b_books: -1,
  itcFiled_2b: -1,
  itcFiled_books: -1,
  rev_diff: 1,
  // RCM: more tax paid is fine, more ITC on it is not
  rcm_diff: 1,
  rcmIn_diff: -1,
  rcm_gap3b: 1,
  rcm_gapBooks: 1,
  // GSTR 9 summary (oPrevGap is not here: last year's GSTR-9 and this
  // year's GSTR-1 should agree, neither side is better)
  o3b1: 1,
  oDiff: 1,
  o9Diff: 1,
  iDiff: -1,
  iDiffOwn: -1,
  i6bDiff: -1,
  i6bFiled: -1,
  i8d: 1,
  rDiff: 1,
  r4gDiff: 1,
  riDiff: -1,
  ri9Diff: -1,
  riGap: 1,
  // Rate-wise tab: books – GSTR-1, tax at the rate – tax charged
  rate_books: -1,
  rate_tax: -1,
  // GSTR-9C, GSTR-9 less the books: turnover and tax more is fine, ITC less
  r9c_5R: 1,
  r9c_7G: 1,
  r9c_9R: 1,
  r9c_12F: -1,
  r9c_14T: -1,
  // Bill by bill, books – return
  match_sales: -1,
  match_purchases: -1,
};

// Our GSTR-9 figure less the portal's, row by row. Rows not here (exempt
// turnover, 8, 9, 10 onwards) are red whichever way they differ
const PORTAL_FINE: Record<string, 1 | -1> = Object.fromEntries([
  ...["4A", "4B", "4C", "4D", "4E", "4F", "4G", "4G1", "4H", "4J", "4K", "4M", "4N"].map((c) => [c, 1]),
  ...["4I", "4L"].map((c) => [c, -1]),
  ...["6A", "6A2", "6B-IP", "6B-CG", "6B-IS", "6C", "6D", "6E-IP", "6E-CG", "6F", "6G", "6H", "6I", "6K", "6L", "6M", "6N", "6O", "7J"].map((c) => [c, -1]),
  ...["6A1", "7A", "7A1", "7A2", "7B", "7C", "7D", "7E", "7F", "7G", "7H1", "7I"].map((c) => [c, 1]),
]);

const toneOf = (fine: 1 | -1 | undefined, n: number | null | undefined, least: number): Tone | null =>
  n == null || Math.abs(n) < least ? null : fine !== undefined && Math.sign(n) === fine ? "good" : "bad";

// null: no difference worth a colour (under ₹1, or the limit given)
export const diffTone = (key: string, n: number | null | undefined, least = 1): Tone | null => toneOf(FINE[key], n, least);
export const portalTone = (code: string, ours: number, portal: number): Tone | null => toneOf(PORTAL_FINE[code], ours - portal, 1);
// Which side is fine (for the Excel's own colouring): null, neither
export const fineSide = (key: string): 1 | -1 | null => FINE[key] ?? null;

// Several figures as one: red if any of them is
export const worst = (tones: (Tone | null)[]): Tone | null => (tones.includes("bad") ? "bad" : tones.includes("good") ? "good" : null);

// One bill's words: by its tax together, or its taxable value where no tax
export function billTone(key: string, h: Heads | null): Tone | null {
  if (!h) return null;
  return diffTone(key, h.igst + h.cgst + h.sgst + h.cess) ?? diffTone(key, h.taxable);
}

export const TONE_NOTE = "Green: fine for the department (more tax paid or sales declared, or less ITC taken). Red: tax short, ITC excess, or figures that should agree.";
