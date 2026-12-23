import { z } from "zod";
import type { Heads } from "@/lib/gst-read/types";
import { HSN_DESC_MAX, hsnRateKey, type Hsn17Line, type HsnMonth, type RateRow } from "@/lib/gstr9-detail";
import type { ReviewPoint, Values } from "@/lib/gstr9-working";

// Claude's two jobs at the end of a GSTR-9 (docs/GSTR9.md §7.6), without an
// API: the app makes a file, staff give it to Claude with the prompt shown,
// and bring Claude's answer file back. Same way as the ledger mapping.
// 1. HSN (table 17), once everything else is final: matched to the final
//    figures; nothing else is changed for HSN.
// 2. A review of the whole working: the points to look at before filing.

const unfence = (text: string) => text.trim().replace(/^```[a-z]*\s*/i, "").replace(/```\s*$/, "");

// ── 1. HSN ──

export const HSN_PROMPT = `You are helping a firm of Chartered Accountants in India finish GSTR-9 table 17 (HSN-wise summary of outward supplies) for a client.

The attached JSON file (format "mvc-gstr9-hsn-request") has the client's GSTR-9 working, already final for everything other than HSN:
- "gstr9": the final GSTR-9 tables 4, 5, 10 and 11 (taxable value and tax by head).
- "target": the final outward supplies by rate (taxable value, IGST, CGST, SGST, cess) that table 17 must add up to, rate by rate. It is the books by rate where the books were given by rate, else GSTR-1 as corrected.
- "gstr1Hsn": the HSN summaries (table 12) the client filed in the year's GSTR-1 / 1A, merged.
- "hsnByMonth": for each month, the sales (GSTR-1, all rates) and the taxable value in that month's HSN summary as read. "hsnCoverage" sums it up, with the months whose HSN is short.
- "booksHsn": HSN of the stock items sold, from the books (when the books keep stock).
- "table17Now": table 17 as it stands in the working (the starting point).
- "rules": the minimum number of HSN digits for this client and other rules.

Make table 17 so that:
1. For each rate (nil, exempt and non-GST included), the taxable value, each tax head and cess add up to "target" for that rate (within one rupee).
2. Every HSN code is one the client actually used (gstr1Hsn, booksHsn or table17Now). Do not invent codes. "hsnDigits" is a minimum: keep every code exactly as filed with all its digits (07149090 stays 07149090, never cut to 0714). Lengthen a code shorter than the minimum only from the same evidence. The same HSN at two rates stays as two lines.
3. Services use SAC (starting 99) with UQC "NA" and quantity 0. Goods keep their UQC (a valid GST UQC code) and quantity.
4. Tax heads follow the supply: IGST for inter-state, CGST = SGST within the state. Keep the split each HSN already has unless the totals need a change.
5. Put small differences (rounding, a few invoices) into the HSN line that most likely carries them (the largest line of that rate, or the code the books show), not spread across every line.
   But if "hsnCoverage" shows months with sales and no (or short) HSN, the HSN read is incomplete: do NOT load those months' sales onto the codes of other months. Scale a code up only where gstr1Hsn / booksHsn show that code at that rate.
   An amount you cannot put on a code from the evidence (a rate with no HSN at all, such as a new rate, or nil-rated supplies; or months whose HSN is missing) still goes into table 17, on its own line with "hsn": "" and "desc": "HSN to be entered: <rate>, <months>", with the amounts (taxable, each tax head and cess) for that rate. Staff are asked to type the code for every such line. Say in "notes" which lines these are.
   Cess goes only on lines of goods that attract compensation cess (by the evidence: a code that already carries cess). Never put cess on a code that carries none.
6. Change nothing outside table 17. Never guess a code: a line to be entered by staff (rule 5) instead. The notes come first in what staff read: put the gaps there plainly (rate, amount, months).
7. Nil-rated, exempt and non-GST supplies are part of table 17 too: every such amount in "target" gets lines at the same rate key ("nil", "exempt", "nongst"), with its HSN from the evidence, else a line to be entered by staff (rule 5). No tax on these lines.
8. Cess is part of table 17: for each rate the cess adds up to "target" too, on the lines of the goods that bear it.

Reply with one JSON file named hsn.json, and nothing else, in exactly this shape:
{
  "format": "mvc-gstr9-hsn",
  "lines": [ { "hsn": "8424", "desc": "Drip irrigation", "uqc": "NOS", "qty": 12, "rate": "18", "taxable": 100000, "igst": 0, "cgst": 9000, "sgst": 9000, "cess": 0 } ],
  "changes": [ { "hsn": "8424", "rate": "18", "what": "taxable +2,000", "why": "books by rate higher than GSTR-1 HSN" } ],
  "notes": "anything staff must look at"
}
"rate" is the GST rate as text ("18", "12", "5", "0.25", "40"), or "nil", "exempt", "nongst" as in "target".`;

export interface HsnRequestInput {
  client: { name: string; gstin: string; fy: string };
  aato: number | null;
  final: { at: string; by: string } | null;
  gstr9: Record<string, Values>;
  target: Record<string, Heads>;
  rates: RateRow[];
  gstr1Hsn: Hsn17Line[];
  booksHsn: { hsn: string; rate: string; taxable: number; qty: number }[] | null;
  table17Now: Hsn17Line[];
  hsnByMonth: HsnMonth[];
}

function coverageOf(list: HsnMonth[]) {
  const sales = list.reduce((t, m) => t + m.sales, 0);
  const known = list.every((m) => m.hsn !== null);
  const hsn = list.reduce((t, m) => t + (m.hsn ?? 0), 0);
  const short = list.filter((m) => m.hsn !== null && m.sales - m.hsn > Math.max(1000, Math.abs(m.sales) * 0.01)).map((m) => m.month);
  return known
    ? { sales: Math.round(sales * 100) / 100, hsn: Math.round(hsn * 100) / 100, complete: short.length === 0, monthsShort: short }
    : { sales: Math.round(sales * 100) / 100, hsn: null, complete: null, monthsShort: [], why: "HSN by month not known: read the JSONs again" };
}

export function hsnRequest(i: HsnRequestInput) {
  const digits = i.aato !== null && i.aato > 5_00_00_000 ? 6 : 4;
  return {
    format: "mvc-gstr9-hsn-request",
    version: 1,
    client: i.client,
    final: i.final,
    rules: {
      hsnDigits: digits,
      why: `Aggregate turnover of the previous year ${i.aato === null ? "not known (taken as up to ₹5 crore)" : `₹${i.aato.toLocaleString("en-IN")}`}: ${digits} digits`,
      tolerance: 1,
    },
    gstr9: i.gstr9,
    target: i.target,
    rateWise: i.rates.map((r) => ({ rate: r.key, gstr1AsFiled: r.asFiled, gstr1Corrected: r.corrected, books: r.books, hsnNow: r.hsn })),
    hsnByMonth: i.hsnByMonth,
    hsnCoverage: coverageOf(i.hsnByMonth),
    gstr1Hsn: i.gstr1Hsn,
    booksHsn: i.booksHsn ?? [],
    table17Now: i.table17Now,
  };
}

const num = z.coerce.number().finite();
// Text is cut to the length kept, never a reason to refuse the whole file:
// the official descriptions of some HSN codes (9022, 3407) pass 300 letters
const textUpTo = (max: number) => z.preprocess((v) => v ?? "", z.coerce.string().transform((s) => s.trim().slice(0, max)));
// "NOS-NUMBERS" (as the portal lists it) → "NOS"
const uqcCode = z.preprocess((v) => v ?? "", z.coerce.string().transform((s) => s.split("-")[0].trim().toUpperCase() || "NA").pipe(z.string().max(10)));
const hsnAnswer = z.object({
  format: z.literal("mvc-gstr9-hsn"),
  lines: z
    .array(
      z.object({
        hsn: z.preprocess((v) => v ?? "", z.coerce.string().max(20)),
        desc: textUpTo(HSN_DESC_MAX),
        uqc: uqcCode,
        qty: num.default(0),
        rate: z.coerce.string().max(10),
        taxable: num,
        igst: num.default(0),
        cgst: num.default(0),
        sgst: num.default(0),
        cess: num.default(0),
        conc: z.boolean().optional(),
      })
    )
    .max(5000),
  changes: z.array(z.object({ hsn: z.coerce.string(), rate: z.coerce.string().optional(), what: z.coerce.string(), why: z.coerce.string().optional() })).max(2000).optional(),
  notes: z.preprocess((v) => (Array.isArray(v) ? v.join("\n") : v), textUpTo(5000)),
});

export function readHsnAnswer(text: string): { lines: Hsn17Line[]; notes: string; changes: { hsn: string; rate?: string; what: string; why?: string }[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(unfence(text));
  } catch {
    throw new Error("That isn't Claude's JSON answer (hsn.json)");
  }
  const parsed = hsnAnswer.safeParse(raw);
  if (!parsed.success) throw new Error(`Claude's file isn't in the expected shape: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    lines: parsed.data.lines.map((l) => ({ ...l, rate: hsnRateKey(l.rate), qty: r2(l.qty), taxable: r2(l.taxable), igst: r2(l.igst), cgst: r2(l.cgst), sgst: r2(l.sgst), cess: r2(l.cess) })),
    notes: parsed.data.notes ?? "",
    changes: parsed.data.changes ?? [],
  };
}

// ── 2. Review of the whole working ──

export const REVIEW_PROMPT = `You are reviewing a client's GST annual return (GSTR-9, and GSTR-9C where applicable) for a firm of Chartered Accountants in India, before it is filed.

The attached JSON file (format "mvc-gstr9-review-request") holds the complete working: the client and the financial year; every return period's figures from GSTR-1 / 1A / 3B / 2B (taxable value and IGST, CGST, SGST, cess separately); the books (from Tally or typed) by period and by rate; the comparisons of returns with the books; GSTR-9 tables 4 to 17 as they will be filed (with what staff changed and their notes); the portal's system-computed GSTR-9 and last year's filed GSTR-9 where read; the year's items in next year's returns and last year's items in this year's; HSN (table 17); the checks the app already runs; and the invoice-level differences still open.

Check everything needed for a correct GSTR-9, for example:
- Tables 4 and 5 against GSTR-1 / 1A, GSTR-3B and the books; turnover (5N) against the books, after last year's and next year's items (tables 10, 11 of both years).
- Table 6: 6A against the system-computed figure, the split 6B to 6H, 6J nil, 6A1 against last year's table 13; ITC by type against the books.
- Table 7 reversals against GSTR-3B 4B and the ITC reversed in the books (journals); rules 37, 37A, 38, 39, 42, 43, 17(5).
- Table 8: 8A from the portal, 8C / 13 from next year's 2B, 8D explained by 8E / 8F; import IGST (8G – 8J).
- Table 9: tax payable and paid against GSTR-3B; interest and late fee.
- Tables 10 to 14: next year's amendments, credit notes, ITC reversed or taken next year, and differential tax.
- Table 17: HSN totals by rate against tables 4 / 5, digits for the turnover, UQC.
- GSTR-9C (gstr9c, when filed): books against GSTR-9 in tables 5, 7, 9 and 12, each difference (5R, 7G, 9R, 12F) explained by its reasons in 6, 8, 10 and 13 with amounts that add up to it, and what is still payable in 11, 16 and Part V.
- CGST equal to SGST; IGST only on inter-state supplies; rates that look wrong; anything that would draw a notice (ITC more than 2B, turnover gaps, blocked credits, RCM).
Use the figures in the file only; say what to check when the file can't tell.

Reply with one JSON file named review.json, and nothing else, in exactly this shape:
{
  "format": "mvc-gstr9-review",
  "summary": "two or three sentences: is it ready to file, and what matters most",
  "points": [ { "level": "error", "area": "ITC", "table": "6", "text": "what is wrong or to check, with the amounts", "action": "what staff should do", "amount": 12345.67 } ]
}
"level" is "error" (must fix before filing), "warn" (check and explain) or "info". Order the points by importance.`;

const reviewAnswer = z.object({
  format: z.literal("mvc-gstr9-review"),
  summary: z.string().max(5000).optional().nullable(),
  points: z
    .array(
      z.object({
        level: z.enum(["error", "warn", "info"]).catch("warn"),
        area: z.coerce.string().max(60).default(""),
        table: z.coerce.string().max(20).optional().nullable(),
        text: z.coerce.string().max(3000),
        action: z.coerce.string().max(2000).optional().nullable(),
        amount: z.coerce.number().finite().optional().nullable(),
      })
    )
    .max(500),
});

export function readReviewAnswer(text: string): { summary: string; points: ReviewPoint[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(unfence(text));
  } catch {
    throw new Error("That isn't Claude's JSON answer (review.json)");
  }
  const parsed = reviewAnswer.safeParse(raw);
  if (!parsed.success) throw new Error(`Claude's file isn't in the expected shape: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  return {
    summary: parsed.data.summary ?? "",
    points: parsed.data.points.map((p, i) => ({
      id: `c${i + 1}`,
      level: p.level,
      area: p.area,
      ...(p.table && { table: p.table }),
      text: p.text,
      ...(p.action && { action: p.action }),
      ...(p.amount != null && { amount: p.amount }),
    })),
  };
}

export interface ReviewRequestInput {
  client: { name: string; gstin: string; fy: string; regular: boolean; gstr9c: string; aato: number | null; turnover: number | null };
  periods: { label: string; quarterly: boolean; rows: Record<string, Heads | undefined>; issues: string[] }[];
  books: { period: string; book: unknown }[];
  booksSource: unknown;
  // Figures added to the books by hand, each with its reason
  booksAddedByHand?: unknown;
  rates: RateRow[];
  hsn: Hsn17Line[];
  gstr9: { code: string; label: string; value: Values; fromReturns: Values; changedByStaff: string[]; note?: string }[];
  checks: { level: string; text: string }[];
  comparisons: unknown;
  gstr9Working: unknown;
  portal: unknown;
  nextYear: unknown;
  openDifferences: { sales: number; purchases: number; byReason: Record<string, number> } | null;
  tallyDecisions: number;
  hsnByClaude: unknown;
  gstr9c?: unknown;
}

export function reviewRequest(i: ReviewRequestInput) {
  return { format: "mvc-gstr9-review-request", version: 1, madeAt: new Date().toISOString(), ...i };
}
