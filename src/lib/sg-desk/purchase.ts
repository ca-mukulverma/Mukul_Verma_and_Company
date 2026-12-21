/* eslint-disable @typescript-eslint/no-explicit-any */
// SG's purchase bills (docs/SG_DESK.md "Purchase bills"): the suppliers'
// scanned bills are read by Claude in claude.ai the same way as the cash
// memos (copy prompt, paste reply), checked here, matched with the GSTR-2B
// MVC already keeps in Compliance, and entered in Tally as purchase vouchers.
// The GSTR-2B vs Tally reconciliation and its running record (what stayed
// open, what was cleared since the last check) are here too. Pure functions:
// used in the browser and in the tests.
import { parseJsonReply } from "./cashmemo";
import { type StockRule, activeRule, ruleItem } from "./clients";
import { type Sheets, toDate, toNum } from "./excel";
import { gstinValid, matchItem, matchParty, norm, stateFromGstin } from "./matcher";
import { taxKind, Tree } from "./tree";
import type { Memory } from "./types";
import { f2, r2, rkey } from "./util";
import type { Voucher } from "./tally";
import { escapeXml as x } from "./xml";

// ── the prompt for claude.ai ────────────────────────────────────────────────

export const PURCHASE_PROMPT = `You are reading scanned PURCHASE BILLS (suppliers' tax invoices / cash-credit memos) received by S.G. INDUSTRIAL TRADERS, Bhopal (GSTIN 23ADWPG3214H1ZP) so that they can be entered in Tally and matched with GSTR-2B.
The attached PDF has many bills from different suppliers. A bill may take one page or several pages; the same bill may be scanned more than once (e.g. "ORIGINAL FOR RECIPIENT" and "DUPLICATE FOR TRANSPORTER").

Read EVERY bill in page order and return ONLY a JSON array (no explanation, no markdown fences), one object per bill, exactly in this shape:

[
  {
    "pages": [1],
    "copies": 1,
    "supplier": { "name": "supplier's name as printed at the top", "gstin": "23AAAAA0000A1Z5", "address": "", "state": "" },
    "buyer_gstin": "23ADWPG3214H1ZP",
    "invoice_no": "INV-885",
    "date": "2026-09-02",
    "irn": "",
    "eway_bill": "",
    "po_no": "",
    "reverse_charge": false,
    "items": [
      { "name": "item description as printed", "hsn": "4011", "qty": 2, "unit": "Nos", "rate": 3750.00, "discount": 0, "amount": 6355.93, "gst_rate": 18, "cgst": 572.03, "sgst": 572.03, "igst": 0 }
    ],
    "charges": [ { "name": "Freight", "amount": 0, "taxable": true } ],
    "taxable": 6355.93,
    "cgst": 572.03,
    "sgst": 572.03,
    "igst": 0,
    "cess": 0,
    "tcs": 0,
    "round_off": 0.01,
    "total": 7500.00,
    "handwritten": false,
    "confidence": "high",
    "unclear": []
  }
]

Rules:
1. "pages" = every PDF page number (1 = first page) the bill is on. A bill that continues on the next page ("Page 1 of 2", "Page 2 of 2", same invoice no.) is ONE bill with both pages.
2. The SAME invoice (same supplier and invoice no.) scanned again as another copy (Original / Duplicate / Triplicate / for Transporter) is ONE bill: list it once, all its pages in "pages", and put the number of copies seen in "copies".
3. "supplier" = the SELLER (name/GSTIN at the top, "GSTIN" of the firm issuing the bill). NEVER use S.G. Industrial Traders (23ADWPG3214H1ZP) as the supplier — that is the buyer. Copy the buyer's GSTIN printed on the bill into "buyer_gstin".
4. Dates as YYYY-MM-DD. Indian bills are day-month-year (02/09/2026 = 2026-09-02, 23/11/26 = 2026-11-23, "20-Nov-26" = 2026-11-20). The invoice date, not the IRN / ack / e-way date.
5. Numbers: plain numbers, no commas, no ₹. Use 0 when absent. Never guess a figure you cannot read — put 0 and name it in "unclear".
6. Item "amount" = the TAXABLE value of the line (after discount, before GST). If the bill shows only GST-inclusive amounts, still give the taxable value if printed; otherwise name it in "unclear".
7. Item tax: copy the line's CGST/SGST/IGST if printed per line; if the tax is printed only at the bottom, put it in the bill-level "cgst"/"sgst"/"igst" and the rate on each item.
8. "charges": freight / cartage / packing / insurance printed as separate amounts. "taxable": true when GST was charged on it (it is added BEFORE the tax lines and is inside the taxable value); false when added after the tax. A freight column inside an item line is already inside that line's amount — do not repeat it.
9. "taxable" = the bill's total taxable value (items + taxable charges) as printed ("Total Net Value", "Subtotal", "Amount Before GST", "Taxable Value").
10. "tcs" = TCS amount if printed (e.g. "TCS @0.1%"). 0 if absent or 0.00.
11. "total" = the final invoice value as printed ("Total Invoice Value", "Grand Total", "Net Payable Amount", "G. TOTAL"). NOT the previous balance, NOT "Net Balance", NOT "On Account". Cross-check the amount in words; if they differ, say so in "unclear".
12. Handwritten bills (cash/credit memos): read the handwriting carefully, set "handwritten": true, and list any doubtful figure in "unclear". A memo pad's printed HSN list on the left is only a list — take the HSN of the line actually written.
13. Ignore stamps, signatures, hand notes such as "8 Box" or "CC ASTOCH", bank details, QR codes, previous balance / bill amount / net balance boxes.
14. "reverse_charge": true only if the bill says reverse charge "Y"/"Yes".
15. "confidence": "high", "medium" or "low" per bill.

Return the JSON array only.
`;

/** The purchase prompt for a client: its name and GSTIN as the buyer (SG's own text for SG). */
export function purchasePrompt(buyer: { code: string; name: string; gstin: string }): string {
  if (buyer.code === "sg") return PURCHASE_PROMPT;
  let s = PURCHASE_PROMPT.replace("S.G. INDUSTRIAL TRADERS, Bhopal (GSTIN 23ADWPG3214H1ZP)", `${buyer.name.toUpperCase()}, Bhopal (GSTIN ${buyer.gstin})`)
    .replace("NEVER use S.G. Industrial Traders (23ADWPG3214H1ZP)", `NEVER use ${buyer.name} (${buyer.gstin})`)
    .split("23ADWPG3214H1ZP")
    .join(buyer.gstin);
  if (buyer.code === "amrapali")
    s = s.replace(
      "\nReturn the JSON array only.",
      `16. Jewellers' bills: the line "amount" is the taxable value of the line INCLUDING making / labour / hallmarking charges printed on that line. Put the weight (grams, or carats for stones) in "qty" with "unit" "g" or "ct". Bullion (gold / silver bars, coins) and jewellery are 3%, cut and polished stones 0.25%, gift / plated / brass articles 5% or 18% – copy the rate printed.
17. Old gold / silver taken against the bill, "less old gold", advance adjusted: not part of the invoice value – leave it out of "total" and name it in "unclear".

Return the JSON array only.`
    );
  return s;
}

// ── a purchase bill ─────────────────────────────────────────────────────────

export interface PLine {
  name: string;
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
  discount: number;
  amount: number;
  gst_rate: number;
  cgst: number;
  sgst: number;
  igst: number;
}

export interface PCharge {
  name: string;
  amount: number;
  taxable: boolean;
  gst_rate?: number;
  ledger?: string;
}

export interface PBill {
  id: string;
  batch_id: string;
  seq: number;
  pages: number[];
  copies: number;
  supplier: { name: string; gstin: string; address: string; state: string };
  buyer_gstin: string;
  invoice_no: string;
  date: string;
  // the date the voucher is entered with in Tally (the invoice date unless changed)
  voucher_date?: string;
  irn: string;
  eway_bill: string;
  po_no: string;
  reverse_charge: boolean;
  items: PLine[];
  charges: PCharge[];
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  tcs: number;
  round_off: number;
  total: number;
  narration?: string;
  ai?: { confidence: string; unclear: string[]; handwritten: boolean; printed_taxable?: number };
  warnings?: string[];
  match?: { ledger: string; status: string; score: number; candidates: any[] };
  match_manual?: boolean;
  item_matches?: Record<string, any>;
  // GSTR-2B: where this bill was found (filled when matched with the 2B)
  twob?: TwoBStatus | null;
  checked?: boolean;
  checked_by?: string;
  checked_at?: number | null;
  posted?: boolean;
  post_result?: Record<string, any>;
  posting?: { by: string; at: number } | null;
  [k: string]: any;
}

export interface PBatch {
  id: string;
  filename: string;
  file: string;
  created_at: number;
  created_by: string;
  info: Record<string, any>;
  bills: PBill[];
  next_seq: number;
}

export interface PBatchSummary {
  id: string;
  filename: string;
  created_at: number;
  created_by: string;
  month: string;
  count: number;
  checked: number;
  posted: number;
  total: number;
  // supplier GSTIN|invoice key of every bill, to catch a bill brought in twice
  keys: string[];
  posted_keys: string[];
}

const sum = (list: any[], k: string) => list.reduce((a, i) => a + (Number(i?.[k]) || 0), 0);

/** An invoice number for matching: no spaces or symbols, no leading zeros, upper case (as the audit's 2B match). */
export function invKey(no: unknown): string {
  return String(no ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^0+/, "");
}
/** The last run of digits of an invoice number ("IN0000014770" -> "14770"). */
export const lastNumber = (no: unknown) => (/(\d+)(?!.*\d)/.exec(String(no ?? ""))?.[1] ?? "").replace(/^0+/, "");

export const billKey = (gstin: unknown, no: unknown) => `${String(gstin ?? "").trim().toUpperCase() || "-"}|${invKey(no)}`;

export const tax = (r: { cgst?: number; sgst?: number; igst?: number; cess?: number }) => r2((r.cgst || 0) + (r.sgst || 0) + (r.igst || 0) + (r.cess || 0));

/** Claude's JSON for one bill -> a purchase bill, figures checked. */
export function replyToBill(m: any): Omit<PBill, "id" | "batch_id" | "seq"> {
  const s = typeof m.supplier === "string" ? { name: m.supplier } : (m.supplier ?? {});
  const items: PLine[] = (m.items ?? []).map((i: any) => ({
    name: String(i.name ?? "").trim(),
    hsn: String(i.hsn ?? "").replace(/\s/g, ""),
    qty: toNum(i.qty),
    unit: String(i.unit ?? ""),
    rate: toNum(i.rate),
    discount: toNum(i.discount),
    amount: toNum(i.amount),
    gst_rate: toNum(i.gst_rate),
    cgst: toNum(i.cgst),
    sgst: toNum(i.sgst),
    igst: toNum(i.igst),
  }));
  const pages = (Array.isArray(m.pages) ? m.pages : [m.page ?? 1]).map(Number).filter((n: number) => n > 0);
  const gstin = String(s.gstin ?? "").toUpperCase().replace(/\s/g, "");
  const b: any = {
    pages: pages.length ? pages : [1],
    copies: Number(m.copies) || 1,
    supplier: { name: String(s.name ?? "").trim(), gstin, address: String(s.address ?? ""), state: String(s.state ?? "") || stateFromGstin(gstin) },
    buyer_gstin: String(m.buyer_gstin ?? "").toUpperCase().replace(/\s/g, ""),
    invoice_no: String(m.invoice_no ?? m.bill_no ?? "").trim(),
    date: toDate(m.date),
    irn: String(m.irn ?? ""),
    eway_bill: String(m.eway_bill ?? ""),
    po_no: String(m.po_no ?? ""),
    reverse_charge: !!m.reverse_charge,
    items,
    charges: (m.charges ?? [])
      .filter((c: any) => toNum(c?.amount))
      .map((c: any) => ({ name: String(c.name || "Charges"), amount: toNum(c.amount), taxable: c.taxable !== false })),
    taxable: 0,
    cgst: toNum(m.cgst),
    sgst: toNum(m.sgst),
    igst: toNum(m.igst),
    cess: toNum(m.cess),
    tcs: toNum(m.tcs),
    round_off: toNum(m.round_off),
    total: toNum(m.total),
    narration: "",
    ai: { confidence: String(m.confidence ?? ""), unclear: (m.unclear ?? []).map(String), handwritten: !!m.handwritten, printed_taxable: toNum(m.taxable) },
  };
  // the bill-level tax is the sum of the lines when the lines carry it
  const lineTax = items.some((i) => i.cgst || i.sgst || i.igst);
  if (lineTax && !(b.cgst || b.sgst || b.igst)) {
    b.cgst = r2(sum(items, "cgst"));
    b.sgst = r2(sum(items, "sgst"));
    b.igst = r2(sum(items, "igst"));
  }
  return finishBill(b);
}

/** Taxable value, round off and the checks, after reading or after a change on screen. */
export function finishBill<T extends Record<string, any>>(b: T, sellerGstin = "23ADWPG3214H1ZP", firm = "SG"): T {
  const bb = b as any;
  const items: PLine[] = bb.items ?? [];
  // a line without a GST rate: from its own tax, else from the bill's
  for (const i of items) {
    if (!i.gst_rate && i.amount) {
      const t = (i.cgst || 0) + (i.sgst || 0) + (i.igst || 0);
      if (t) i.gst_rate = snapRate((t / i.amount) * 100);
    }
  }
  const taxedCharges = (bb.charges ?? []).filter((c: PCharge) => c.taxable);
  const goods = r2(sum(items, "amount"));
  bb.taxable = items.length ? r2(goods + sum(taxedCharges, "amount")) : r2(bb.taxable || bb.ai?.printed_taxable || 0);
  const billTax = tax(bb);
  if (items.length && !items.some((i) => i.gst_rate) && bb.taxable && billTax) {
    const r = snapRate(((bb.cgst + bb.sgst + bb.igst) / bb.taxable) * 100);
    for (const i of items) i.gst_rate = r;
  }
  for (const c of taxedCharges) if (c.gst_rate === undefined || c.gst_rate === null) c.gst_rate = topRate(items);
  const otherCharges = sum((bb.charges ?? []).filter((c: PCharge) => !c.taxable), "amount");
  const before = r2(bb.taxable + billTax + (bb.tcs || 0) + otherCharges);
  if (!bb.total) {
    bb.round_off = r2(Math.round(before) - before);
    bb.total = r2(before + bb.round_off);
  } else bb.round_off = r2(bb.total - before);
  bb.warnings = checks(bb, sellerGstin, firm);
  return b;
}

export const GST_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
export function snapRate(r: number): number {
  let best = GST_RATES[0];
  for (const g of GST_RATES) if (Math.abs(g - r) < Math.abs(best - r)) best = g;
  return Math.abs(best - r) <= 0.6 ? best : Math.round(r * 100) / 100;
}
const topRate = (items: PLine[]) => Math.max(0, ...items.map((i) => i.gst_rate || 0));

/** Everything that does not add up on a bill, in plain words. */
export function checks(b: any, sellerGstin = "23ADWPG3214H1ZP", firm = "SG"): string[] {
  const w: string[] = [];
  const items: PLine[] = b.items ?? [];
  const sg = String(sellerGstin || "").toUpperCase();
  const g = String(b.supplier?.gstin ?? "");
  if (!b.invoice_no) w.push("Invoice number is missing.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.date ?? ""))) w.push("Invoice date is missing or not understood.");
  if (!String(b.supplier?.name ?? "").trim()) w.push("Supplier name is missing.");
  if (g) {
    if (!gstinValid(g)) w.push(`Supplier GSTIN ${g} looks wrong (format / check digit).`);
    if (sg && g === sg) w.push(`The supplier GSTIN is ${firm}'s own GSTIN – the buyer was read as the supplier.`);
  } else if (tax(b) > 0) w.push("Tax is charged but the supplier's GSTIN was not read – input tax needs it.");
  if (b.buyer_gstin && sg && b.buyer_gstin !== sg) w.push(`Buyer GSTIN on the bill is ${b.buyer_gstin}, not ${firm}'s ${sg} – input tax will not show in ${firm}'s 2B.`);
  if (!b.buyer_gstin && tax(b) > 0) w.push(`${firm}'s GSTIN is not printed on the bill (or was not read) – the input tax may not be in ${firm}'s 2B.`);
  // intra / inter state against the supplier's state
  const sc = g.slice(0, 2),
    mc = sg.slice(0, 2);
  if (sc && mc && /^\d\d$/.test(sc)) {
    if (sc === mc && b.igst > 0) w.push(`Supplier is in the same state (${sc}) but IGST is charged – should be CGST + SGST.`);
    if (sc !== mc && (b.cgst > 0 || b.sgst > 0)) w.push(`Supplier is in another state (${sc}) but CGST/SGST is charged – should be IGST.`);
  }
  if (b.igst && (b.cgst || b.sgst)) w.push("Bill has IGST and CGST/SGST together.");
  if (Math.abs((b.cgst || 0) - (b.sgst || 0)) > 0.05) w.push(`CGST ${f2(b.cgst)} and SGST ${f2(b.sgst)} are not equal.`);
  if (b.ai?.printed_taxable && Math.abs(b.ai.printed_taxable - b.taxable) > 1)
    w.push(`Items add up to ${f2(b.taxable)} but the bill prints a taxable value of ${f2(b.ai.printed_taxable)}.`);
  items.forEach((i, n) => {
    if (i.qty && i.rate) {
      const exp = r2(i.qty * i.rate - (i.discount || 0));
      // a % discount is printed as a % – accept either way
      const pct = r2(i.qty * i.rate * (1 - (i.discount || 0) / 100));
      // some bills print the rate with GST in it
      const withTax = r2(i.amount * (1 + (i.gst_rate || 0) / 100));
      if (Math.abs(exp - i.amount) > 1 && Math.abs(pct - i.amount) > 1 && Math.abs(exp - withTax) > 1) w.push(`Line ${n + 1}: qty × rate = ${f2(i.qty * i.rate)} but the amount is ${f2(i.amount)}.`);
    }
    const t = (i.cgst || 0) + (i.sgst || 0) + (i.igst || 0);
    if (t && i.gst_rate && Math.abs(t - (i.amount * i.gst_rate) / 100) > 1) w.push(`Line ${n + 1}: tax ${f2(t)} is not ${rkey(i.gst_rate)}% of ${f2(i.amount)}.`);
    if (!i.hsn && i.amount) w.push(`Line ${n + 1}: no HSN read.`);
  });
  // the bill's tax against its rates
  const expected = r2(items.reduce((a, i) => a + ((i.amount || 0) * (i.gst_rate || 0)) / 100, 0) + (b.charges ?? []).filter((c: PCharge) => c.taxable).reduce((a: number, c: PCharge) => a + (c.amount * (c.gst_rate || 0)) / 100, 0));
  const t = r2((b.cgst || 0) + (b.sgst || 0) + (b.igst || 0));
  if (items.length && Math.abs(expected - t) > Math.max(1, items.length * 0.05)) w.push(`Tax on the bill is ${f2(t)}; the rates on the lines give ${f2(expected)}.`);
  if (Math.abs(b.round_off || 0) >= 1) w.push(`Taxable + tax does not reach the bill total: the difference is ${f2(b.round_off)} – check the figures.`);
  if (!(b.total > 0)) w.push("Bill total is zero.");
  if (b.reverse_charge) w.push(`Reverse charge bill – tax is paid by ${firm}, not charged by the supplier. Enter it by hand.`);
  for (const u of b.ai?.unclear ?? []) if (u) w.push(`Claude could not read clearly: ${u}`);
  if (String(b.ai?.confidence ?? "").toLowerCase() === "low") w.push("Claude marked this bill LOW confidence – check every figure with the paper.");
  if (b.ai?.handwritten) w.push("Handwritten bill – compare each figure with the paper.");
  return w;
}

/** Claude's whole reply -> bills (a JSON array, fences tolerated). */
export function parseReply(text: string) {
  return parseJsonReply(text).map(replyToBill);
}

// ── the purchase pattern: how SG enters purchases in Tally ──────────────────

export interface RateLedgers {
  purchase: string;
  purchase_igst?: string;
  cgst: string;
  sgst: string;
  igst: string;
}

export interface PPattern {
  voucher_type: string;
  mode: "accounting" | "item";
  // the voucher number: the supplier's invoice no., or Tally's own numbering
  number: "invoice" | "auto";
  rates: Record<string, RateLedgers>;
  freight_ledger: string;
  tcs_ledger: string;
  roundoff_ledger: string;
  godown: string;
  narration_template: string;
  // Amrapali: item-wise, one stock item per GST rate, value only (docs/AMRAPALI_DESK.md)
  stock_rule?: StockRule | null;
  learned_from?: number;
  learned_at?: number;
}

export const DEFAULT_PATTERN: PPattern = {
  voucher_type: "Purchase",
  mode: "accounting",
  number: "invoice",
  rates: {},
  freight_ledger: "",
  tcs_ledger: "",
  roundoff_ledger: "",
  godown: "",
  narration_template: "Bill No. {invoice_no} dt. {date} of {supplier}",
};

export function rateInName(name: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(name) ?? /(?:^|\D)(0\.25|0\.1|1\.5|2\.5|5|6|9|12|14|18|28)(?:\D|$)/.exec(name);
  return m ? Number(m[1]) : null;
}

const isPurchaseLedger = (tree: Tree, name: string) => tree.under(name, "Purchase Accounts");

/** Ledgers per GST rate as SG's ledger names suggest them (before any purchase is read). */
export function suggestPattern(ledgers: any[], tree: Tree, base: PPattern = DEFAULT_PATTERN): PPattern {
  const p: PPattern = structuredClone(base);
  const purchases = ledgers.filter((l) => isPurchaseLedger(tree, l.name));
  const taxes = ledgers.filter((l) => tree.isTax(l.name) && !/output|sale/i.test(l.name));
  // a jeweller (stock rule) buys at 0.25 / 3 / 5 / 18%
  for (const r of p.stock_rule ? [0, 0.25, 3, 5, 18] : [0, 5, 12, 18, 28]) {
    const rk = rkey(r);
    const cur = (p.rates[rk] ??= { purchase: "", cgst: "", sgst: "", igst: "" });
    const atRate = (l: any) => rateInName(l.name) === r;
    if (!cur.purchase) cur.purchase = (purchases.find((l) => atRate(l) && !/igst|inter|central/i.test(l.name)) ?? purchases.find(atRate))?.name ?? "";
    if (!cur.purchase_igst) cur.purchase_igst = purchases.find((l) => atRate(l) && /igst|inter|central/i.test(l.name))?.name ?? "";
    if (r) {
      const half = r / 2;
      for (const k of ["cgst", "sgst", "igst"] as const) {
        if (cur[k]) continue;
        const want = k === "igst" ? r : half;
        const pool = taxes.filter((l) => taxKind(l) === k);
        cur[k] = (pool.find((l) => rateInName(l.name) === want && /input/i.test(l.name)) ?? pool.find((l) => rateInName(l.name) === want) ?? pool.find((l) => /input/i.test(l.name) && rateInName(l.name) === null))?.name ?? "";
      }
    }
  }
  if (!p.roundoff_ledger) p.roundoff_ledger = ledgers.find((l) => /round/i.test(l.name))?.name ?? "";
  if (!p.tcs_ledger) p.tcs_ledger = ledgers.find((l) => taxKind(l) === "tcs" && !/payable|output|sale/i.test(l.name))?.name ?? "";
  return p;
}

/** Learn from SG's purchase vouchers in Tally: type, item/accounting, numbering, ledgers per rate. */
export function learnPattern(vouchers: Voucher[], ledgers: any[], tree: Tree, base: PPattern, purchaseTypes: Set<string>): PPattern {
  const p: PPattern = suggestPattern(ledgers, tree, base);
  const purch = vouchers.filter((v) => !v.cancelled && !v.optional && purchaseTypes.has(v.voucher_type.toLowerCase()));
  if (!purch.length) return p;
  const count = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);
  const types = new Map<string, number>();
  let items = 0,
    sameNo = 0;
  const votes: Record<string, Record<string, Map<string, number>>> = {};
  const vote = (rk: string, k: string, ledger: string) => count(((votes[rk] ??= {})[k] ??= new Map()), ledger);
  const ro = new Map<string, number>();
  for (const v of purch) {
    count(types, v.voucher_type);
    if (v.items.length) items++;
    if (v.reference && invKey(v.reference) === invKey(v.number)) sameNo++;
    const lines = v.ledgers.filter((l) => l.ledger !== v.party);
    const goods = [...lines.filter((l) => isPurchaseLedger(tree, l.ledger)), ...v.items.flatMap((i) => i.allocations ?? [])];
    const buys = new Map<string, number>();
    for (const g of goods) buys.set(g.ledger, (buys.get(g.ledger) ?? 0) + Math.abs(g.amount));
    const taxes = lines.filter((l) => ["cgst", "sgst", "igst"].includes(taxKind(ledgers.find((x) => x.name === l.ledger) ?? { name: l.ledger })));
    for (const l of lines) if (/round/i.test(l.ledger)) count(ro, l.ledger);
    const base = [...buys.values()].reduce((a, b) => a + b, 0);
    if (!base) continue;
    const totalTax = taxes.reduce((a, l) => a + Math.abs(l.amount), 0);
    const inter = taxes.some((l) => taxKind(ledgers.find((x) => x.name === l.ledger) ?? { name: l.ledger }) === "igst");
    // one purchase ledger: its rate from the tax; else from the ledger's name
    for (const [led] of buys) {
      const r = buys.size === 1 ? snapRate((totalTax / base) * 100) : rateInName(led);
      if (r === null || !GST_RATES.includes(r)) continue;
      vote(rkey(r), inter ? "purchase_igst" : "purchase", led);
      if (buys.size === 1)
        for (const t of taxes) {
          const k = taxKind(ledgers.find((x) => x.name === t.ledger) ?? { name: t.ledger });
          vote(rkey(r), k, t.ledger);
        }
    }
  }
  const top = (m?: Map<string, number>) => (m && m.size ? [...m].sort((a, b) => b[1] - a[1])[0][0] : "");
  p.voucher_type = top(types) || p.voucher_type;
  p.mode = items > purch.length / 2 ? "item" : "accounting";
  p.number = sameNo > purch.length / 2 ? "invoice" : "auto";
  for (const [rk, kinds] of Object.entries(votes)) {
    const cur = (p.rates[rk] ??= { purchase: "", cgst: "", sgst: "", igst: "" });
    for (const k of ["purchase", "purchase_igst", "cgst", "sgst", "igst"] as const) {
      const t = top(kinds[k]);
      if (t) cur[k] = t;
    }
  }
  p.roundoff_ledger = top(ro) || p.roundoff_ledger;
  p.learned_from = purch.length;
  p.learned_at = Date.now();
  return p;
}

// ── the voucher ─────────────────────────────────────────────────────────────

export interface PPlanLine {
  ledger: string;
  dr: number;
  cr: number;
  role: "party" | "purchase" | "freight" | "tax" | "tcs" | "charge" | "roundoff";
}

export interface PPlan {
  voucher_type: string;
  number: string;
  date: string;
  party_ledger: string;
  mode: "accounting" | "item";
  inter_state: boolean;
  narration: string;
  lines: PPlanLine[];
  inventory: { item: string; qty: number; unit: string; rate: number; amount: number; ledger: string; godown: string; desc?: string }[];
  billwise: boolean;
  errors: string[];
  notes: string[];
}

export function isInter(b: PBill, sellerGstin: string): boolean {
  if (b.igst > 0) return true;
  if (b.cgst > 0 || b.sgst > 0) return false;
  const s = String(b.supplier?.gstin ?? "").slice(0, 2),
    m = String(sellerGstin ?? "").slice(0, 2);
  return !!(s && m && s !== m);
}

export function fillNarration(t: string, b: PBill, ledger = ""): string {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b.date ?? "");
  const vals: Record<string, string> = {
    "{invoice_no}": b.invoice_no ?? "",
    "{bill_no}": b.invoice_no ?? "",
    "{date}": d ? `${d[3]}-${d[2]}-${d[1]}` : b.date ?? "",
    "{supplier}": b.supplier?.name || ledger,
    "{ledger}": ledger,
    "{total}": f2(b.total),
  };
  let s = t || "";
  for (const [k, v] of Object.entries(vals)) s = s.split(k).join(v);
  return s;
}

export function partyLedger(b: PBill): string {
  return b.match?.ledger ?? "";
}

const addTo = (m: Map<string, number>, k: string, v: number) => m.set(k, r2((m.get(k) ?? 0) + v));
const total = (m: Map<string, number>) => r2([...m.values()].reduce((a, v) => a + v, 0));

export function plan(b: PBill, pat: PPattern, ledgers: Map<string, any>, items: Map<string, any>, sellerGstin: string): PPlan {
  const errors: string[] = [],
    notes: string[] = [];
  const party = partyLedger(b);
  if (!party) errors.push("Supplier ledger not selected.");
  else if (!ledgers.has(party)) errors.push(`Ledger '${party}' is not in Tally (read Tally again or create it).`);
  const inter = isInter(b, sellerGstin);
  const rl = (r: number): RateLedgers => pat.rates[rkey(r)] ?? { purchase: "", cgst: "", sgst: "", igst: "" };
  const need = (what: string, led: string) => {
    if (!led) errors.push(`No ${what} set (Purchase bills → Pattern).`);
    else if (!ledgers.has(led)) errors.push(`${what} '${led}' is not in Tally.`);
    return led;
  };
  let mode = pat.mode;
  const rule = activeRule(pat);
  if (rule) {
    mode = "item";
    notes.push(`Entered item-wise by the stock rule: ${[...new Set(b.items.map((i) => `${rkey(i.gst_rate || 0)}% → ${ruleItem(rule, i.gst_rate || 0) || "?"}`))].join(", ")} (value only, no quantity).`);
  } else if (mode === "item" && !(b.items.length && b.items.every((i) => i.name && i.qty))) {
    mode = "accounting";
    notes.push("No item quantities on this bill, so it goes as an accounting invoice (purchase ledger per GST rate).");
  }
  const buy = new Map<string, number>();
  const inventory: PPlan["inventory"] = [];
  const byRate = new Map<string, number>();
  b.items.forEach((it, n) => {
    const r = it.gst_rate || 0;
    const led = need(`purchase ledger for GST ${rkey(r)}%`, (inter && rl(r).purchase_igst) || rl(r).purchase);
    addTo(buy, led, it.amount || 0);
    addTo(byRate, rkey(r), it.amount || 0);
    if (rule) {
      const name = ruleItem(rule, r);
      if (!name) errors.push(`Line ${n + 1}: the stock rule has no stock item for GST ${rkey(r)}% (Pattern → Stock rule).`);
      else if (!items.has(name)) errors.push(`Line ${n + 1}: stock item '${name}' is not in Tally – Tally & Pattern → Stock rule → Create in Tally.`);
      const desc = [it.name, it.qty ? `${it.qty} ${it.unit || ""}`.trim() : ""].filter(Boolean).join(" ");
      inventory.push({ item: name, qty: 0, unit: items.get(name)?.unit || rule.unit || "Nos", rate: 0, amount: r2(it.amount), ledger: led, godown: pat.godown, desc });
    } else if (mode === "item") {
      const im = b.item_matches?.[String(n)] ?? {};
      const name = im.item ?? "";
      if (!name) errors.push(`Line ${n + 1}: Tally stock item not chosen for '${it.name}'.`);
      else if (!items.has(name)) errors.push(`Line ${n + 1}: stock item '${name}' is not in Tally.`);
      const unit = items.get(name)?.unit || it.unit || "Nos";
      inventory.push({ item: name, qty: it.qty, unit, rate: it.qty ? r2(it.amount / it.qty) : it.rate, amount: r2(it.amount), ledger: led, godown: pat.godown });
    }
  });
  if (!b.items.length && b.taxable) {
    const r = b.taxable ? snapRate((tax(b) / b.taxable) * 100) : 0;
    const led = need(`purchase ledger for GST ${rkey(r)}%`, (inter && rl(r).purchase_igst) || rl(r).purchase);
    addTo(buy, led, b.taxable);
    addTo(byRate, rkey(r), b.taxable);
    if (rule) {
      const name = ruleItem(rule, r);
      if (!name) errors.push(`The stock rule has no stock item for GST ${rkey(r)}%.`);
      else if (!items.has(name)) errors.push(`Stock item '${name}' is not in Tally – Tally & Pattern → Stock rule → Create in Tally.`);
      inventory.push({ item: name, qty: 0, unit: items.get(name)?.unit || rule.unit || "Nos", rate: 0, amount: r2(b.taxable), ledger: led, godown: pat.godown });
    } else if (mode === "item") errors.push("No item lines on this bill but purchases are entered item-wise.");
  }
  // freight and other charges taxed with the goods
  const freight = new Map<string, number>();
  for (const c of b.charges.filter((c) => c.taxable)) {
    const r = c.gst_rate || 0;
    addTo(byRate, rkey(r), c.amount);
    const led = c.ledger || pat.freight_ledger;
    if (led) {
      if (!ledgers.has(led)) errors.push(`Ledger '${led}' for ${c.name} is not in Tally.`);
      addTo(freight, led, c.amount);
    } else {
      const pl = (inter && rl(r).purchase_igst) || rl(r).purchase;
      addTo(buy, pl, c.amount);
      notes.push(`${c.name} ${f2(c.amount)} goes into '${pl || "?"}' (no freight ledger in the pattern).`);
    }
  }
  // tax: per rate from the lines when they add up, else shared by value
  const taxLines = new Map<string, number>();
  for (const k of inter ? (["igst"] as const) : (["cgst", "sgst"] as const)) {
    const want = r2(b[k] || 0);
    if (!want) continue;
    const perLine = new Map<string, number>();
    for (const it of b.items) addTo(perLine, rkey(it.gst_rate || 0), it[k] || 0);
    let split: [string, number][];
    if (perLine.size && Math.abs(total(perLine) - want) < 0.02 && !b.charges.some((c) => c.taxable)) split = [...perLine].filter(([, a]) => a);
    else {
      const exp = [...byRate].map(([rk, v]) => [rk, (v * Number(rk)) / 100] as [string, number]).filter(([, e]) => e > 0);
      const es = exp.reduce((a, [, e]) => a + e, 0);
      let run = 0;
      split = exp.length
        ? exp.map(([rk, e], i) => {
            const a = i === exp.length - 1 ? r2(want - run) : r2((want * e) / es);
            run += a;
            return [rk, a];
          })
        : [[rkey(snapRate(b.taxable ? (tax(b) / b.taxable) * 100 : 0)), want]];
    }
    for (const [rk, a] of split) addTo(taxLines, need(`${k.toUpperCase()} ledger for ${rk}%`, rl(Number(rk))[k]), a);
  }
  if (b.cess) errors.push("The bill has cess – enter it by hand in Tally.");
  const other = new Map<string, number>();
  if (b.tcs) addTo(other, need("TCS ledger", pat.tcs_ledger), b.tcs);
  for (const c of b.charges.filter((c) => !c.taxable)) {
    const led = c.ledger || pat.freight_ledger;
    if (!led) errors.push(`No ledger for '${c.name}' (${f2(c.amount)}).`);
    else if (!ledgers.has(led)) errors.push(`Ledger '${led}' is not in Tally.`);
    addTo(other, led, c.amount);
  }
  const ro = r2(b.round_off || 0);
  if (ro) need("round-off ledger", pat.roundoff_ledger);
  const dr = r2(total(buy) + total(freight) + total(taxLines) + total(other) + ro);
  if (Math.abs(dr - b.total) > 0.01) errors.push(`Voucher does not balance: debits ${f2(dr)} vs bill total ${f2(b.total)}.`);
  if (!(b.total > 0)) errors.push("Bill total is zero.");
  if (b.reverse_charge) errors.push("Reverse charge bill: enter it by hand in Tally.");
  if (!b.invoice_no) errors.push("Supplier's invoice number is missing.");
  const out: PPlanLine[] = [{ ledger: party, dr: 0, cr: r2(b.total), role: "party" }];
  for (const [l, a] of buy) out.push({ ledger: l, dr: a, cr: 0, role: "purchase" });
  for (const [l, a] of freight) out.push({ ledger: l, dr: a, cr: 0, role: "freight" });
  for (const [l, a] of taxLines) out.push({ ledger: l, dr: a, cr: 0, role: "tax" });
  for (const [l, a] of other) out.push({ ledger: l, dr: a > 0 ? a : 0, cr: a < 0 ? -a : 0, role: l === pat.tcs_ledger ? "tcs" : "charge" });
  if (ro) out.push({ ledger: pat.roundoff_ledger, dr: ro > 0 ? ro : 0, cr: ro < 0 ? -ro : 0, role: "roundoff" });
  return {
    voucher_type: pat.voucher_type || "Purchase",
    number: pat.number === "invoice" ? b.invoice_no : "",
    date: b.voucher_date || b.date,
    party_ledger: party,
    mode,
    inter_state: inter,
    narration: (b.narration || "").trim() || fillNarration(pat.narration_template, b, party),
    lines: out,
    inventory,
    billwise: !!ledgers.get(party)?.billwise,
    errors,
    notes,
  };
}

function ledgerEntry(tag: string, ledger: string, amount: number, isParty: boolean, billRef = "") {
  const deemed = amount < 0 ? "Yes" : "No";
  const alloc = billRef ? `<BILLALLOCATIONS.LIST><NAME>${x(billRef)}</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>${f2(amount)}</AMOUNT></BILLALLOCATIONS.LIST>` : "";
  return (
    `<${tag}><LEDGERNAME>${x(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${deemed}</ISDEEMEDPOSITIVE><ISPARTYLEDGER>${isParty ? "Yes" : "No"}</ISPARTYLEDGER>` +
    `<ISLASTDEEMEDPOSITIVE>${deemed}</ISLASTDEEMEDPOSITIVE><AMOUNT>${f2(amount)}</AMOUNT>${alloc}</${tag}>`
  );
}

const qtyText = (q: number) => (q ? q.toFixed(3).replace(/0+$/, "").replace(/\.$/, "") : "0");

/** The purchase voucher (Tally's sign: debit negative). The supplier's invoice no. and date go in Supplier Invoice No. / Date. */
export function purchaseXml(b: PBill, p: PPlan, ledgers: Map<string, any>, seller: { gstin: string; state: string; gst_registration?: string }): string {
  const d = p.date.replace(/-/g, "");
  const pl = ledgers.get(p.party_ledger) ?? {};
  const gstin = b.supplier.gstin || pl.gstin || "";
  const state = stateFromGstin(gstin) || b.supplier.state || pl.state || "";
  const sgState = seller.state || stateFromGstin(seller.gstin) || "";
  const reg = seller.gst_registration || (sgState ? `${sgState} Registration` : "");
  const item = p.mode === "item";
  const view = item ? "Invoice Voucher View" : "Accounting Voucher View";
  const xml: string[] = [`<VOUCHER VCHTYPE="${x(p.voucher_type)}" ACTION="Create" OBJVIEW="${x(view)}">`];
  xml.push(
    `<DATE>${d}</DATE>`,
    `<EFFECTIVEDATE>${d}</EFFECTIVEDATE>`,
    `<VOUCHERTYPENAME>${x(p.voucher_type)}</VOUCHERTYPENAME>`,
    ...(p.number ? [`<VOUCHERNUMBER>${x(p.number)}</VOUCHERNUMBER>`] : []),
    `<REFERENCE>${x(b.invoice_no)}</REFERENCE>`,
    `<REFERENCEDATE>${x(b.date.replace(/-/g, ""))}</REFERENCEDATE>`,
    `<PARTYLEDGERNAME>${x(p.party_ledger)}</PARTYLEDGERNAME>`,
    `<PARTYNAME>${x(b.supplier.name || p.party_ledger)}</PARTYNAME>`,
    `<PARTYMAILINGNAME>${x(b.supplier.name || p.party_ledger)}</PARTYMAILINGNAME>`,
    `<GSTREGISTRATIONTYPE>${gstin ? "Regular" : "Unregistered/Consumer"}</GSTREGISTRATIONTYPE>`,
    "<COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>"
  );
  if (reg) xml.push(`<GSTREGISTRATION TAXTYPE="GST" TAXREGISTRATION="${x(seller.gstin)}">${x(reg)}</GSTREGISTRATION>`, `<VCHSTATUSTAXUNIT>${x(reg)}</VCHSTATUSTAXUNIT>`);
  if (seller.gstin) xml.push(`<CMPGSTIN>${x(seller.gstin)}</CMPGSTIN>`, "<CMPGSTREGISTRATIONTYPE>Regular</CMPGSTREGISTRATIONTYPE>");
  if (sgState) xml.push(`<CMPGSTSTATE>${x(sgState)}</CMPGSTSTATE>`, `<PLACEOFSUPPLY>${x(sgState)}</PLACEOFSUPPLY>`);
  if (gstin) xml.push(`<PARTYGSTIN>${x(gstin)}</PARTYGSTIN>`);
  if (state) xml.push(`<STATENAME>${x(state)}</STATENAME>`);
  if (b.eway_bill) xml.push(`<EWAYBILLDETAILS.LIST><BILLNUMBER>${x(b.eway_bill)}</BILLNUMBER></EWAYBILLDETAILS.LIST>`);
  xml.push(`<NARRATION>${x(p.narration)}</NARRATION>`, `<PERSISTEDVIEW>${x(view)}</PERSISTEDVIEW>`, "<ISINVOICE>Yes</ISINVOICE>");
  xml.push(`<VCHENTRYMODE>${item ? "Item Invoice" : "Accounting Invoice"}</VCHENTRYMODE>`);
  if (item) {
    for (const inv of p.inventory) {
      const q = ` ${qtyText(inv.qty)} ${inv.unit}`;
      // value only (stock rule): no rate or quantity
      const qtyXml = inv.qty ? `<ACTUALQTY>${x(q)}</ACTUALQTY><BILLEDQTY>${x(q)}</BILLEDQTY>` : "";
      const descXml = inv.desc ? `<BASICUSERDESCRIPTION.LIST TYPE="String"><BASICUSERDESCRIPTION>${x(String(inv.desc).slice(0, 200))}</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>` : "";
      const batch = inv.godown
        ? `<BATCHALLOCATIONS.LIST><GODOWNNAME>${x(inv.godown)}</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME><AMOUNT>${f2(-inv.amount)}</AMOUNT>${qtyXml}</BATCHALLOCATIONS.LIST>`
        : "";
      xml.push(
        `<ALLINVENTORYENTRIES.LIST>${descXml}<STOCKITEMNAME>${x(inv.item)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>` +
          `${inv.qty ? `<RATE>${f2(inv.rate)}/${x(inv.unit)}</RATE>` : ""}<AMOUNT>${f2(-inv.amount)}</AMOUNT>${qtyXml}${batch}` +
          `<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${x(inv.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>` +
          `<AMOUNT>${f2(-inv.amount)}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
      );
    }
  }
  const tag = item ? "LEDGERENTRIES.LIST" : "ALLLEDGERENTRIES.LIST";
  for (const l of p.lines) {
    if (item && l.role === "purchase") continue; // inside the inventory entries
    const amt = l.dr ? -l.dr : l.cr;
    xml.push(ledgerEntry(tag, l.ledger, amt, l.role === "party", l.role === "party" && p.billwise ? b.invoice_no : ""));
  }
  xml.push("</VOUCHER>");
  return xml.join("");
}

/** Supplier ledger and stock items for a bill (memory first, then GSTIN, then name). */
export function rematch(b: PBill, mastersLedgers: any[], tree: Tree, memory: Memory, mastersItems: any[], keepManual = true): PBill {
  if (!(keepManual && b.match_manual) && mastersLedgers.length) b.match = matchParty(b.supplier, mastersLedgers, tree, memory);
  const im = b.item_matches ?? {};
  b.items.forEach((line, i) => {
    if (im[String(i)]?.manual) return;
    if (mastersItems.length && line.name) im[String(i)] = matchItem(line, mastersItems, memory);
  });
  b.item_matches = im;
  return b;
}

// ── GSTR-2B ─────────────────────────────────────────────────────────────────

export interface TwoBDoc {
  gstin: string;
  supplier: string;
  invNo: string;
  date: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  itcAvailable: boolean;
  rcm: boolean;
  kind: string;
  period: string;
}

export interface TwoBStatus {
  status: "in_2b" | "differs" | "not_in_2b" | "no_2b";
  period?: string;
  why: string[];
  at: number;
  months: string[];
}

const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;

function findDoc(gstin: string, no: string, taxable: number, t: number, docs: TwoBDoc[]): { d: TwoBDoc; why: string[] } | null {
  const g = gstin.toUpperCase();
  let d = docs.find((x) => x.gstin === g && invKey(x.invNo) === invKey(no));
  if (d) return { d, why: [] };
  const ln = lastNumber(no);
  d = ln ? docs.find((x) => x.gstin === g && lastNumber(x.invNo) === ln) : undefined;
  if (d) return { d, why: [`invoice no. written differently (bill "${no}", 2B "${d.invNo}")`] };
  d = docs.find((x) => x.gstin === g && near(x.taxable, taxable, 1) && near(tax(x), t, 1));
  if (d) return { d, why: [`invoice no. differs (bill "${no}", 2B "${d.invNo}")`] };
  if (no) {
    d = docs.find((x) => invKey(x.invNo) === invKey(no) && near(tax(x), t, 1));
    if (d) return { d, why: [`GSTIN differs (bill ${g || "none"}, 2B ${d.gstin})`] };
  }
  return null;
}

function differences(d: TwoBDoc, r: { taxable: number; cgst: number; sgst: number; igst: number; date?: string }, label = "bill"): string[] {
  const why: string[] = [];
  if (!near(d.taxable, r.taxable, Math.max(1, 0.005 * Math.abs(r.taxable)))) why.push(`taxable (${label} ${f2(r.taxable)}, 2B ${f2(d.taxable)})`);
  if (!near(tax(d), tax(r), 1)) why.push(`tax (${label} ${f2(tax(r))}, 2B ${f2(tax(d))})`);
  if (d.igst > 0 !== r.igst > 0 && tax(d) && tax(r)) why.push(d.igst > 0 ? `2B has IGST, ${label} CGST/SGST` : `2B has CGST/SGST, ${label} IGST`);
  if (!d.itcAvailable) why.push("2B says input tax NOT available");
  if (d.rcm) why.push("2B shows it under reverse charge");
  return why;
}

/** Where a bill stands in the GSTR-2B months loaded. */
export function twoBStatus(b: PBill, docs: TwoBDoc[], months: string[]): TwoBStatus {
  if (!months.length) return { status: "no_2b", why: ["no GSTR-2B loaded"], at: Date.now(), months };
  const f = findDoc(b.supplier.gstin, b.invoice_no, b.taxable, tax(b), docs);
  if (!f) return { status: "not_in_2b", why: [`not in GSTR-2B of ${months.join(", ")}`], at: Date.now(), months };
  const why = [...f.why, ...differences(f.d, b)];
  if (f.d.date && b.date && f.d.date !== b.date) why.push(`date (bill ${b.date}, 2B ${f.d.date})`);
  const hard = why.some((w) => /^(taxable|tax|2B|GSTIN)/.test(w));
  return { status: hard ? "differs" : "in_2b", period: f.d.period, why, at: Date.now(), months };
}

// ── GSTR-2B Excel (when the party gives the portal's Excel, not the JSON) ───

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/;
const cellText = (v: unknown) => (v === null || v === undefined ? "" : v instanceof Date ? v.toISOString().slice(0, 10) : String(v)).replace(/\s+/g, " ").trim();
const low = (v: unknown) => cellText(v).toLowerCase();

/** The 2B month and GSTIN from the Excel's "Read me" sheet (Financial Year 2026-27, Tax Period November). */
function twoBPeriod(sheets: Sheets): { month: string; gstin: string } {
  let fy = "",
    mon = -1,
    gstin = "",
    month = "";
  for (const [name, rows] of Object.entries(sheets)) {
    if (!/read|summary|itc/i.test(name)) continue;
    for (const row of rows.slice(0, 40)) {
      const cells = row.map(cellText);
      cells.forEach((c, i) => {
        const next = cells.slice(i + 1).find((x) => x) ?? "";
        const l = c.toLowerCase();
        if (/financial year/.test(l) && !fy) fy = /(\d{4})/.exec(next)?.[1] ?? /(\d{4})/.exec(c)?.[1] ?? "";
        if (/tax period|return period/.test(l) && mon < 0) {
          const t = (next || c.replace(/.*period/i, "")).toLowerCase();
          const m6 = /^(\d{2})(\d{4})$/.exec(t.trim());
          if (m6) month = `${m6[2]}-${m6[1]}`;
          else mon = MONTHS.findIndex((m) => t.includes(m));
          const y = /(\d{4})/.exec(t)?.[1];
          if (mon >= 0 && y) month = `${y}-${String(mon + 1).padStart(2, "0")}`;
        }
        if (/^gstin/.test(l) && !gstin && GSTIN_RE.test(next.toUpperCase())) gstin = next.toUpperCase();
      });
    }
  }
  if (!month && mon >= 0 && /^\d{4}$/.test(fy)) month = `${mon >= 3 ? fy : Number(fy) + 1}-${String(mon + 1).padStart(2, "0")}`;
  return { month, gstin };
}

/**
 * The bills in the GSTR-2B Excel downloaded from the portal (sheets B2B, B2BA, B2B-CDNR, B2B-CDNRA): the heading row with
 * "GSTIN of supplier" and the row of sub-headings under it are found on each sheet, so a sheet the party re-saved or
 * trimmed is read too. Credit notes are minus. month: the 2B month if the "Read me" sheet says it ("" if not).
 */
export function twoBFromExcel(sheets: Sheets): { month: string; gstin: string; docs: TwoBDoc[]; sheets: string[] } {
  const { month, gstin } = twoBPeriod(sheets);
  const docs: TwoBDoc[] = [];
  const used: string[] = [];
  for (const [name, rows] of Object.entries(sheets)) {
    const n = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    // rejected documents (IMS) are not SG's input tax
    if (!/^b2b/.test(n) || /isd|impg|summ|reject/.test(n)) continue;
    const h = rows.findIndex((r) => r.some((c) => /gstin of (the )?supplier/.test(low(c))));
    if (h < 0) continue;
    const width = Math.max(...rows.slice(h, h + 3).map((r) => r.length));
    // heading = the top cell (carried over merged cells) + the sub-heading under it
    const top: string[] = [];
    let carry = "";
    for (let c = 0; c < width; c++) {
      const t = low(rows[h][c]);
      if (t) carry = t;
      top.push(t || carry);
    }
    const sub = rows[h + 1] ?? [];
    const subIsHead = !sub.some((c) => GSTIN_RE.test(cellText(c).toUpperCase()));
    const head = top.map((t, c) => `${t} ${subIsHead ? low(sub[c]) : ""}`.trim());
    const amended = /^b2ba|cdnra/.test(n);
    const col = (re: RegExp, not?: RegExp) => {
      const hits = head.map((t, i) => (re.test(t) && !(not && not.test(t)) ? i : -1)).filter((i) => i >= 0);
      return hits.length ? (amended ? hits[hits.length - 1] : hits[0]) : -1;
    };
    const ci = {
      gstin: col(/gstin/),
      name: col(/trade|legal name/),
      no: col(/(invoice|note|document) (number|no)/, /original/),
      type: col(/note type|document type/),
      date: col(/(invoice|note|document) date/, /filing|irn|original/),
      taxable: col(/taxable value/),
      igst: col(/integrated/),
      cgst: col(/central/),
      sgst: col(/state ?\/ ?ut|state tax|state\/ut/),
      cess: col(/cess/),
      rc: col(/reverse charge/),
      itc: col(/itc availab/),
    };
    if (ci.gstin < 0 || ci.no < 0 || ci.taxable < 0) continue;
    const cdn = /cdn/.test(n);
    let found = 0;
    for (const r of rows.slice(h + (subIsHead ? 2 : 1))) {
      const g = cellText(r[ci.gstin]).toUpperCase();
      if (!GSTIN_RE.test(g)) continue;
      const credit = cdn && !/debit/i.test(cellText(r[ci.type]));
      const sign = credit ? -1 : 1;
      const v = (i: number) => (i < 0 ? 0 : r2(sign * Math.abs(toNum(r[i]))));
      docs.push({
        gstin: g,
        supplier: cellText(r[ci.name]),
        invNo: cellText(r[ci.no]),
        date: ci.date >= 0 ? toDate(r[ci.date] instanceof Date ? r[ci.date] : cellText(r[ci.date])) : "",
        taxable: v(ci.taxable),
        igst: v(ci.igst),
        cgst: v(ci.cgst),
        sgst: v(ci.sgst),
        cess: v(ci.cess),
        itcAvailable: ci.itc < 0 || !/^no$|^n$/i.test(cellText(r[ci.itc])),
        rcm: ci.rc >= 0 && /^(yes|y)$/i.test(cellText(r[ci.rc])),
        kind: cdn ? (amended ? "CDNRA" : "CDNR") : amended ? "B2BA" : "B2B",
        period: month,
      });
      found++;
    }
    if (found) used.push(name);
  }
  return { month, gstin, docs, sheets: used };
}

// ── Tally's purchase vouchers, for the reconciliation ───────────────────────

export interface TallyRow {
  guid: string;
  date: string;
  voucher_type: string;
  number: string;
  ref: string;
  party: string;
  gstin: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  note: boolean;
}

/** One purchase / debit note voucher of Tally -> the figures the 2B is compared with. */
export function tallyRow(v: Voucher, ledgers: Map<string, any>, tree: Tree): TallyRow | null {
  if (v.cancelled || v.optional) return null;
  const note = /debit|return/i.test(v.voucher_type);
  const sign = note ? -1 : 1;
  const row: TallyRow = {
    guid: v.guid,
    date: v.date,
    voucher_type: v.voucher_type,
    number: v.number,
    ref: v.reference || v.number,
    party: v.party,
    gstin: String(v.party_gstin || ledgers.get(v.party)?.gstin || "").toUpperCase(),
    taxable: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
    note,
  };
  for (const l of v.ledgers) {
    if (l.ledger === v.party) continue;
    const k = taxKind(ledgers.get(l.ledger) ?? { name: l.ledger });
    const a = Math.abs(l.amount);
    if (k === "cgst" || k === "sgst" || k === "igst" || k === "cess") row[k] = r2(row[k] + sign * a);
    else if (k === "tcs" || tree.isTax(l.ledger) || /round/i.test(l.ledger)) continue;
    else if (!tree.isDebtor(l.ledger) && !tree.isCash(l.ledger) && !tree.isBank(l.ledger)) row.taxable = r2(row.taxable + sign * a);
  }
  for (const i of v.items) row.taxable = r2(row.taxable + sign * Math.abs(i.amount));
  return row;
}

// ── the reconciliation and its running record ───────────────────────────────

export type RecoStatus = "matched" | "differs" | "2b_only" | "tally_only";

export interface RecoRow {
  key: string;
  status: RecoStatus;
  doc?: TwoBDoc;
  tally?: TallyRow;
  why: string[];
  // entered in Tally in another month than the invoice date
  other_month?: boolean;
}

export interface RecoItem {
  key: string;
  side: "2b_only" | "tally_only";
  gstin: string;
  supplier: string;
  no: string;
  date: string;
  taxable: number;
  tax: number;
  period: string; // 2B month (2b_only) or Tally month (tally_only)
  first_seen: number;
  last_seen: number;
  open: boolean;
  cleared_at?: number;
  cleared_how?: string;
  reopened?: number;
}

export interface RecoRecord {
  at: number;
  by: string;
  months: string[];
  from: string;
  to: string;
  items: Record<string, RecoItem>;
  runs: { at: number; by: string; months: string[]; matched: number; differs: number; twob_only: number; tally_only: number; cleared: number; new: number }[];
}

export const emptyRecord = (): RecoRecord => ({ at: 0, by: "", months: [], from: "", to: "", items: {}, runs: [] });

const keyOf = (side: string, gstin: string, no: string) => `${side}:${billKey(gstin, no)}`;

/**
 * GSTR-2B (all months loaded) against Tally's purchases. A 2B bill is looked for in all of Tally's purchases read (it may
 * have been entered in an earlier or later month); a Tally purchase is reported missing from the 2B only when its month's
 * 2B is loaded.
 */
export function reconcile(docs: TwoBDoc[], rows: TallyRow[], months: string[]): RecoRow[] {
  const out: RecoRow[] = [];
  const left = rows.filter((r) => !r.note || r.gstin);
  const used = new Set<TallyRow>();
  for (const d of [...docs].sort((a, b) => a.period.localeCompare(b.period) || a.date.localeCompare(b.date))) {
    const cand = left.filter((r) => !used.has(r));
    let t = cand.find((r) => r.gstin === d.gstin && invKey(r.ref) === invKey(d.invNo));
    const why: string[] = [];
    if (!t) {
      const ln = lastNumber(d.invNo);
      t = ln ? cand.find((r) => r.gstin === d.gstin && lastNumber(r.ref) === ln) : undefined;
      if (t) why.push(`invoice no. written differently (Tally "${t.ref}", 2B "${d.invNo}")`);
    }
    if (!t) {
      t = cand.find((r) => r.gstin === d.gstin && near(r.taxable, d.taxable, 1) && near(tax(r), tax(d), 1));
      if (t) why.push(`invoice no. differs (Tally "${t.ref}", 2B "${d.invNo}")`);
    }
    if (!t) {
      t = cand.find((r) => invKey(r.ref) === invKey(d.invNo) && near(tax(r), tax(d), 1));
      if (t) why.push(`GSTIN differs (Tally ${t.gstin || "none"}, 2B ${d.gstin})`);
    }
    if (!t) {
      out.push({ key: keyOf("2b_only", d.gstin, d.invNo), status: "2b_only", doc: d, why: ["bill not entered in Tally"] });
      continue;
    }
    used.add(t);
    why.push(...differences(d, t, "Tally"));
    const other = !!(d.date && t.date && d.date.slice(0, 7) !== t.date.slice(0, 7));
    if (other) why.push(`entered in Tally in ${t.date.slice(0, 7)}, invoice of ${d.date.slice(0, 7)}`);
    const hard = why.some((w) => /^(taxable|tax|2B|GSTIN)/.test(w));
    out.push({ key: keyOf(hard ? "differs" : "matched", d.gstin, d.invNo), status: hard ? "differs" : "matched", doc: d, tally: t, why, other_month: other });
  }
  const inScope = new Set(months);
  for (const r of left) {
    if (used.has(r) || !inScope.has(r.date.slice(0, 7))) continue;
    if (!(tax(r) > 0)) continue; // no input tax claimed: nothing to find in the 2B
    out.push({ key: keyOf("tally_only", r.gstin, r.ref), status: "tally_only", tally: r, why: [r.gstin ? "not in GSTR-2B – input tax at risk" : "supplier ledger has no GSTIN in Tally"] });
  }
  return out;
}

/**
 * The running record after a check: bills still open stay with the date first seen; bills open last time and now matched are
 * cleared (how: entered in Tally / now in the 2B); bills no longer in the months checked stay as they were.
 */
export function updateRecord(prev: RecoRecord | null, rows: RecoRow[], meta: { by: string; months: string[]; from: string; to: string; now?: number }) {
  const now = meta.now ?? Date.now();
  const rec: RecoRecord = structuredClone(prev ?? emptyRecord());
  const openNow = new Map<string, RecoRow>();
  for (const r of rows) if (r.status === "2b_only" || r.status === "tally_only") openNow.set(r.key, r);
  // matched rows, by both sides' keys, to say how an open bill was cleared
  const found = new Map<string, RecoRow>();
  for (const r of rows) {
    if (r.status !== "matched" && r.status !== "differs") continue;
    if (r.doc) found.set(keyOf("2b_only", r.doc.gstin, r.doc.invNo), r);
    if (r.tally) found.set(keyOf("tally_only", r.tally.gstin, r.tally.ref), r);
  }
  let cleared = 0,
    added = 0;
  const clearedNow: RecoItem[] = [];
  for (const it of Object.values(rec.items)) {
    if (!it.open || openNow.has(it.key)) continue;
    const f = found.get(it.key);
    if (!f) continue; // not in the months checked this time: left as it was
    it.open = false;
    it.cleared_at = now;
    it.cleared_how =
      it.side === "2b_only"
        ? `entered in Tally: ${f.tally!.voucher_type} ${f.tally!.number || ""} dated ${f.tally!.date}`.replace(/\s+/g, " ")
        : `now in GSTR-2B of ${f.doc!.period || "?"}`;
    cleared++;
    clearedNow.push(it);
  }
  for (const [k, r] of openNow) {
    const d = r.doc,
      t = r.tally;
    const cur = rec.items[k];
    if (cur) {
      cur.last_seen = now;
      if (!cur.open) {
        cur.open = true;
        cur.reopened = now;
        cur.cleared_how = `${cur.cleared_how ?? ""} – open again`;
      }
      continue;
    }
    added++;
    rec.items[k] = {
      key: k,
      side: r.status as "2b_only" | "tally_only",
      gstin: d?.gstin ?? t?.gstin ?? "",
      supplier: d?.supplier || t?.party || "",
      no: d?.invNo ?? t?.ref ?? "",
      date: d?.date ?? t?.date ?? "",
      taxable: d?.taxable ?? t?.taxable ?? 0,
      tax: d ? tax(d) : t ? tax(t) : 0,
      period: d?.period || t?.date.slice(0, 7) || "",
      first_seen: now,
      last_seen: now,
      open: true,
    };
  }
  const count = (s: RecoStatus) => rows.filter((r) => r.status === s).length;
  rec.at = now;
  rec.by = meta.by;
  rec.months = meta.months;
  rec.from = meta.from;
  rec.to = meta.to;
  rec.runs = [
    { at: now, by: meta.by, months: meta.months, matched: count("matched"), differs: count("differs"), twob_only: count("2b_only"), tally_only: count("tally_only"), cleared, new: added },
    ...rec.runs,
  ].slice(0, 50);
  return { record: rec, cleared: clearedNow, added };
}

/** A bill entered from SG Desk clears its "in 2B, not in Tally" line at once (the next check confirms it from Tally). */
export function clearEntered(rec: RecoRecord, b: PBill, how: string, now = Date.now()): boolean {
  const it = rec.items[keyOf("2b_only", b.supplier.gstin, b.invoice_no)];
  if (!it || !it.open) return false;
  it.open = false;
  it.cleared_at = now;
  it.cleared_how = how;
  return true;
}

// ── the reconciliation as Excel ─────────────────────────────────────────────

export async function recoXlsx(rows: RecoRow[], rec: RecoRecord, meta: { firm: string; gstin: string }): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const money = "#,##0.00";
  const sheet = (name: string, head: string[], data: (string | number | null)[][], widths: number[]) => {
    const ws = wb.addWorksheet(name);
    ws.addRow([`${meta.firm} (${meta.gstin}) – ${name}`]).font = { bold: true };
    ws.addRow([`GSTR-2B months: ${rec.months.join(", ")}; Tally read ${rec.from} to ${rec.to}`]);
    ws.addRow([]);
    const h = ws.addRow(head);
    h.font = { bold: true };
    h.eachCell((c) => (c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEBF7" } }));
    for (const r of data) ws.addRow(r);
    widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
    head.forEach((t, i) => {
      if (/taxable|tax|igst|cgst|sgst|value/i.test(t)) ws.getColumn(i + 1).numFmt = money;
    });
    ws.views = [{ state: "frozen", ySplit: 4 }];
  };
  const dt = (ms?: number) => (ms ? new Date(ms + 330 * 60_000).toISOString().slice(0, 10) : "");
  const by = (s: RecoStatus) => rows.filter((r) => r.status === s);
  const counts = { matched: by("matched").length, differs: by("differs").length, b: by("2b_only").length, t: by("tally_only").length };
  const items = Object.values(rec.items);
  sheet(
    "Summary",
    ["What", "Bills", "Taxable", "Tax"],
    [
      ["Matched", counts.matched, r2(by("matched").reduce((a, r) => a + r.doc!.taxable, 0)), r2(by("matched").reduce((a, r) => a + tax(r.doc!), 0))],
      ["In both, figures differ", counts.differs, r2(by("differs").reduce((a, r) => a + r.doc!.taxable, 0)), r2(by("differs").reduce((a, r) => a + tax(r.doc!), 0))],
      ["In GSTR-2B, not in Tally", counts.b, r2(by("2b_only").reduce((a, r) => a + r.doc!.taxable, 0)), r2(by("2b_only").reduce((a, r) => a + tax(r.doc!), 0))],
      ["In Tally, not in GSTR-2B", counts.t, r2(by("tally_only").reduce((a, r) => a + r.tally!.taxable, 0)), r2(by("tally_only").reduce((a, r) => a + tax(r.tally!), 0))],
      ["Cleared since earlier checks", items.filter((i) => !i.open).length, null, null],
    ],
    [34, 10, 16, 16]
  );
  sheet(
    "In 2B not in Tally",
    ["2B month", "Supplier", "GSTIN", "Invoice no.", "Invoice date", "Taxable", "IGST", "CGST", "SGST", "Open since"],
    by("2b_only").map((r) => {
      const d = r.doc!;
      return [d.period, d.supplier, d.gstin, d.invNo, d.date, d.taxable, d.igst, d.cgst, d.sgst, dt(rec.items[r.key]?.first_seen)];
    }),
    [10, 34, 17, 18, 12, 14, 12, 12, 12, 12]
  );
  sheet(
    "In Tally not in 2B",
    ["Tally date", "Party ledger", "GSTIN", "Supplier inv. no.", "Voucher", "Taxable", "IGST", "CGST", "SGST", "Open since", "Why"],
    by("tally_only").map((r) => {
      const t = r.tally!;
      return [t.date, t.party, t.gstin, t.ref, `${t.voucher_type} ${t.number}`, t.taxable, t.igst, t.cgst, t.sgst, dt(rec.items[r.key]?.first_seen), r.why.join("; ")];
    }),
    [12, 34, 17, 18, 18, 14, 12, 12, 12, 12, 40]
  );
  sheet(
    "Differences",
    ["2B month", "Supplier", "GSTIN", "Invoice no.", "2B taxable", "Tally taxable", "2B tax", "Tally tax", "Tally date", "What differs"],
    rows
      .filter((r) => r.status === "differs" || (r.status === "matched" && r.why.length))
      .map((r) => [r.doc!.period, r.doc!.supplier, r.doc!.gstin, r.doc!.invNo, r.doc!.taxable, r.tally!.taxable, tax(r.doc!), tax(r.tally!), r.tally!.date, r.why.join("; ")]),
    [10, 34, 17, 18, 14, 14, 12, 12, 12, 50]
  );
  sheet(
    "Matched",
    ["2B month", "Supplier", "GSTIN", "Invoice no.", "Invoice date", "Taxable", "Tax", "Tally date", "Tally voucher"],
    by("matched").map((r) => [r.doc!.period, r.doc!.supplier, r.doc!.gstin, r.doc!.invNo, r.doc!.date, r.doc!.taxable, tax(r.doc!), r.tally!.date, `${r.tally!.voucher_type} ${r.tally!.number}`]),
    [10, 34, 17, 18, 12, 14, 12, 12, 20]
  );
  sheet(
    "Cleared",
    ["Was", "Supplier", "GSTIN", "Invoice no.", "Date", "Taxable", "Tax", "Open since", "Cleared on", "How"],
    items
      .filter((i) => !i.open)
      .sort((a, b) => (b.cleared_at ?? 0) - (a.cleared_at ?? 0))
      .map((i) => [i.side === "2b_only" ? "In 2B, not in Tally" : "In Tally, not in 2B", i.supplier, i.gstin, i.no, i.date, i.taxable, i.tax, dt(i.first_seen), dt(i.cleared_at), i.cleared_how ?? ""]),
    [20, 34, 17, 18, 12, 14, 12, 12, 12, 50]
  );
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}

/** Tally's voucher types that are purchases (by their built-in parent), and debit notes. */
export function purchaseTypes(vtypes: { name: string; parent: string }[], withNotes = false): Set<string> {
  const parent = new Map(vtypes.map((v) => [v.name.toLowerCase(), (v.parent || "").toLowerCase()]));
  const root = (n: string) => {
    let cur = n.toLowerCase();
    const seen = new Set<string>();
    while (parent.get(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = parent.get(cur)!;
    }
    return cur;
  };
  const out = new Set<string>();
  for (const v of vtypes) {
    const r = root(v.name);
    if (r === "purchase" || (withNotes && r === "debit note")) out.add(v.name.toLowerCase());
  }
  out.add("purchase");
  if (withNotes) out.add("debit note");
  return out;
}

// ── the list of files ───────────────────────────────────────────────────────

export function summarizePurchase(b: PBatch): PBatchSummary {
  const months = new Map<string, number>();
  for (const x of b.bills) if (x.date) months.set(x.date.slice(0, 7), (months.get(x.date.slice(0, 7)) ?? 0) + 1);
  return {
    id: b.id,
    filename: b.filename,
    created_at: b.created_at,
    created_by: b.created_by,
    month: [...months].sort((p, q) => q[1] - p[1])[0]?.[0] ?? "",
    count: b.bills.length,
    checked: b.bills.filter((x) => x.checked).length,
    posted: b.bills.filter((x) => x.posted).length,
    total: r2(sum(b.bills, "total")),
    keys: b.bills.map((x) => billKey(x.supplier?.gstin, x.invoice_no)),
    posted_keys: b.bills.filter((x) => x.posted).map((x) => billKey(x.supplier?.gstin, x.invoice_no)),
  };
}

export type PStatus = "posted" | "checked" | "error" | "todo";

export function pstatus(b: PBill, p: PPlan | null, dupe: boolean): [PStatus, string] {
  if (b.posted) return ["posted", "Entered in Tally"];
  if (b.checked) return ["checked", "Checked"];
  if (dupe) return ["error", "Already in Tally / brought in before"];
  if (p?.errors.length) return ["error", "Needs attention"];
  return ["todo", "To check"];
}

export { norm };
