/* eslint-disable @typescript-eslint/no-explicit-any */
// The clients whose sales and purchases go into Tally through the SG Desk
// engine (docs/SG_DESK.md, docs/AMRAPALI_DESK.md). One engine, one set of
// screens; each client has its own data in R2 (its own prefix), its own
// allotment, its own window and these few differences:
//   - how its sales Excel looks (SG: the GSTR-1 Excel of its billing
//     software; Amrapali: the "Party wise GSTR1 Summary" .xls),
//   - how its handwritten bills look (the prompt for claude.ai),
//   - Amrapali's stock rule: every bill entered item-wise with one stock
//     item per GST rate (Jewellery 3%, Gems 0.25%, Gift 5%, Gift 18%).
// Pure data and functions: used in the browser, on the server and in tests.
import type { Seller } from "./types";
import { rkey } from "./util";

export type DeskCode = "sg" | "amrapali";

export interface StockRule {
  // on: every sales / purchase bill is entered item-wise, one stock item per GST rate
  enabled: boolean;
  // GST rate ("3", "0.25", "5", "18") -> stock item name
  items: Record<string, string>;
  // unit for a stock item created from the desk (the bills carry no quantity)
  unit: string;
  // stock group for a stock item created from the desk ("" = Primary)
  group: string;
}

export interface DeskClient {
  code: DeskCode;
  // shown on screens and in messages
  name: string;
  short: string;
  // R2 folder of its data
  prefix: string;
  // the desk window and the old in-app page (SG only)
  window: string;
  pages: string[];
  seller: Seller;
  // "gstr1": SG's GSTR-1 Excel; "party-summary": Amrapali's Party wise GSTR1 Summary (+ the GSTR-1 template)
  salesExcel: "gstr1" | "party-summary";
  // the stock rule a new pattern starts with (null: none)
  stockRule: StockRule | null;
  // what the handwritten bills are called on screen
  memoWord: string;
  // Amrapali: every bill CGST + SGST unless "IGST (outside state)" is ticked on it
  gstTick: boolean;
  // Amrapali: one HSN per stock item for the month, figures from the bills (item-hsn.ts); SG: the HSN sheet and rows per memo
  hsnByItem: boolean;
  // Amrapali: how each bill was paid (cash / UPI / bank transfer / cards) and the receipt entered with it (null: none)
  payments: PaymentSetup | null;
}

// ── how a bill was paid (Amrapali) ───────────────────────────────────────────
// Each bill says what was received in each way; the receipt voucher entered with the sale debits each way's ledger
// (cash to Cash, the rest to its adjustment account) and credits the party. Nothing received: a credit bill.

export type PayMode = "cash" | "upi" | "bank" | "credit_card" | "debit_card";

export const PAY_MODES: { key: PayMode; label: string; ledger: string }[] = [
  { key: "cash", label: "Cash", ledger: "Cash" },
  { key: "upi", label: "UPI", ledger: "UPI Adjustment" },
  { key: "bank", label: "Bank Transfer", ledger: "Bank Transfer Adjustment" },
  { key: "credit_card", label: "Credit Card", ledger: "Credit Card Adjustment" },
  { key: "debit_card", label: "Debit Card", ledger: "Debit Card Adjustment" },
];

export interface PaymentSetup {
  enabled: boolean;
  // the receipt voucher entered with the sale
  voucher_type: string;
  // way of payment -> the ledger debited for it
  ledgers: Record<PayMode, string>;
  narration_template: string;
  // bill-wise reference of the receipt against the sale
  bill_type: string;
}

export const DEFAULT_PAYMENTS: PaymentSetup = {
  enabled: true,
  voucher_type: "Receipt",
  ledgers: Object.fromEntries(PAY_MODES.map((m) => [m.key, m.ledger])) as Record<PayMode, string>,
  narration_template: "Received against bill no. {bill_no}",
  bill_type: "Agst Ref",
};

/** The payment setup of a pattern side, when on. */
export function activePayments(side: any): PaymentSetup | null {
  const p = side?.payments;
  return p && p.enabled ? ({ ...DEFAULT_PAYMENTS, ...p, ledgers: { ...DEFAULT_PAYMENTS.ledgers, ...(p.ledgers ?? {}) } } as PaymentSetup) : null;
}

/** A bill's payment, cleaned: known ways with an amount; anything else (an unsure "card", "cheque") kept to be sorted out. */
export function paymentOf(bill: any): { modes: [PayMode, number][]; unknown: [string, number][]; received: number } {
  const pay = bill?.payment && typeof bill.payment === "object" ? bill.payment : {};
  const modes: [PayMode, number][] = [];
  const unknown: [string, number][] = [];
  for (const [k, v] of Object.entries(pay)) {
    const n = Math.round((Number(v) || 0) * 100) / 100;
    if (!n || k === "balance") continue;
    if (PAY_MODES.some((m) => m.key === k)) modes.push([k as PayMode, n]);
    else unknown.push([k, n]);
  }
  modes.sort((a, b) => PAY_MODES.findIndex((m) => m.key === a[0]) - PAY_MODES.findIndex((m) => m.key === b[0]));
  const received = Math.round([...modes, ...unknown].reduce((a, [, n]) => a + n, 0) * 100) / 100;
  return { modes, unknown, received };
}

/** The payment boxes read from a handwritten bill (CASH / CARD / UPI / CHEQUE / BALANCE) in the desk's ways. */
export function paymentFromMemo(raw: Record<string, number>): { payment: Record<string, number>; notes: string[] } {
  const out: Record<string, number> = {};
  const notes: string[] = [];
  const add = (k: string, v: number) => (out[k] = Math.round(((out[k] ?? 0) + v) * 100) / 100);
  for (const [k0, v] of Object.entries(raw ?? {})) {
    const n = Number(v) || 0;
    if (!n) continue;
    const k = k0.toLowerCase().replace(/[\s-]+/g, "_");
    if (k === "balance") continue;
    if (k === "cash" || k === "upi") add(k, n);
    else if (k === "bank" || k === "bank_transfer" || k === "neft" || k === "rtgs" || k === "imps") add("bank", n);
    else if (k === "credit_card" || k === "debit_card") add(k, n);
    else if (k === "cheque" || k === "chq") {
      add("bank", n);
      notes.push(`Cheque ${n.toFixed(2)} is put under Bank Transfer: check it.`);
    } else add(k, n); // "card": credit or debit is chosen on the bill
  }
  return { payment: out, notes };
}

// Amrapali (from the client, 21-Dec-2026): until they stop keeping stock in Tally, every bill goes item-wise with
// one stock item per GST rate. 3% = jewellery, 0.25% = gems (cut / polished stones), 5% and 18% = gift articles.
export const AMRAPALI_STOCK_RULE: StockRule = {
  enabled: true,
  items: { "3": "Jewellery", "0.25": "Gems", "5": "Gift 5%", "18": "Gift 18%" },
  unit: "Nos",
  group: "",
};

export const SG_CLIENT: DeskClient = {
  code: "sg",
  name: "S.G Industrial Traders",
  short: "SG",
  prefix: "sg-desk/",
  window: "/accounts/sg",
  pages: ["/dashboard/sg-desk", "/accounts/sg"],
  seller: {
    name: "S.G INDUSTRIAL TRADERS",
    tagline: "A COMPLETE FIRE AND SAFETY PROFESSIONAL",
    address: "FIRE & SAFETY-ROAD SAFETY-MATERIAL HANDLING, M-13 RADHA KRISHNA COMPLEX, BEHIND SARGAM CINEMA, ZONE-2, M.P NAGAR, BHOPAL-462011, Madhya Pradesh",
    gstin: "23ADWPG3214H1ZP",
    phone: "",
    email: "",
    state: "Madhya Pradesh",
    bank: "",
  },
  salesExcel: "gstr1",
  stockRule: null,
  memoWord: "cash memos",
  gstTick: false,
  hsnByItem: false,
  payments: null,
};

export const AMRAPALI_CLIENT: DeskClient = {
  code: "amrapali",
  name: "Amrapali Jewellers Ratna Showroom",
  short: "Amrapali",
  prefix: "amrapali-desk/",
  window: "/accounts/amrapali",
  pages: ["/accounts/amrapali"],
  seller: {
    name: "AMRAPALI JEWELLERS RATNA SHOWROOM",
    tagline: "A Certified Gemstone & Jewellery Showroom",
    address: "Shop No 10,11,12 Ground Floor, Galaxy Apartment E-3 Arera Colony Bhopal-462016, Madhya Pradesh",
    gstin: "23AOLPS5857G2ZH",
    phone: "",
    email: "",
    state: "Madhya Pradesh",
    bank: "",
  },
  salesExcel: "party-summary",
  stockRule: AMRAPALI_STOCK_RULE,
  memoWord: "handwritten bills",
  gstTick: true,
  hsnByItem: true,
  payments: DEFAULT_PAYMENTS,
};

export const DESK_CLIENTS: Record<DeskCode, DeskClient> = { sg: SG_CLIENT, amrapali: AMRAPALI_CLIENT };

export const isDeskCode = (v: unknown): v is DeskCode => v === "sg" || v === "amrapali";
export const deskClient = (code: unknown): DeskClient => (isDeskCode(code) ? DESK_CLIENTS[code] : SG_CLIENT);

// The header every desk request carries (the server picks the client's data by it)
export const DESK_HEADER = "x-desk";

// ── the stock rule ───────────────────────────────────────────────────────────

/** The stock rule of a pattern side (profile.credit / profile.cash, or the purchase pattern), when on. */
export function activeRule(side: any): StockRule | null {
  const r = side?.stock_rule;
  return r && r.enabled && r.items && typeof r.items === "object" ? (r as StockRule) : null;
}

/** The stock item the rule gives a GST rate ("" when the rule has none for it). */
export function ruleItem(rule: StockRule | null, rate: unknown): string {
  if (!rule) return "";
  return String(rule.items[rkey(rate)] ?? "").trim();
}

/** The rates the rule names, lowest first, with their items. */
export function ruleRows(rule: StockRule | null): [string, string][] {
  if (!rule) return [];
  return Object.entries(rule.items).sort((a, b) => Number(a[0]) - Number(b[0]));
}
