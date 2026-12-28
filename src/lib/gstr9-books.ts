import { z } from "zod";
import { addHeads, Heads, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";
import { docNo, purchaseKey, type PurchaseDoc, type SalesDoc } from "@/lib/gst-read/detail";
import { isTaxedKey, RateTable, rateKey, rateOf, TAX_RATES } from "@/lib/gstr9-rates";
import { amount, attr, blocks, field, objects, tallyDate, withoutLists } from "@/lib/tally-xml";
import type { BookMonth, TaxHeadsFix, VoucherReview } from "@/lib/gstr9-working";
import { GST_STATES } from "@/lib/gst-states";
import { ignoredLedgers, notPlaced, placedLedgers, stateOfVoucher, type StateSplit } from "@/lib/gstr9-states";

// Books from Tally for GSTR-9 (docs/GSTR9.md §7.5): every voucher of the
// year read from TallyPrime (the Tally extension, or a Day Book exported
// as XML), the ledgers mapped once per company to what they are for GST
// (by Claude from a file the app makes, or by staff), and the books worked
// out from them month by month and by rate. Each client keeps its books
// its own way (one CGST ledger or one per rate, ITC through expenses,
// branches), so nothing is assumed from names: only the mapping counts.

// ── The books file (stored on the job, one per Tally company) ──

// One voucher: lines [ledger, amount] (negative is debit, as in Tally),
// stock lines [item, amount, quantity]
export interface TallyVoucher {
  id: string;
  d: string;
  vt: string;
  no: string;
  ref?: string;
  party?: string;
  pg?: string;
  pos?: string;
  // The company's GSTIN on the voucher (a company with several registrations)
  cg?: string;
  nar?: string;
  l: [string, number][];
  i?: [string, number, number][];
}

export interface TallyLedger {
  name: string;
  group: string;
  gstin?: string;
  // GST details as Tally has them (tax type, duty head, rate, type of supply)
  gst?: Record<string, string>;
}

export interface TallyBooksFile {
  format: "mvc-tally-books";
  version: 1;
  company: string;
  readAt: string;
  from: string;
  to: string;
  groups: { name: string; parent: string }[];
  ledgers: TallyLedger[];
  voucherTypes: { name: string; base: string }[];
  stockItems: { name: string; hsn?: string; rate?: number }[];
  vouchers: TallyVoucher[];
}

// ── Reading Tally's XML ──

const BASE_TYPES = ["Sales", "Purchase", "Credit Note", "Debit Note", "Journal", "Payment", "Receipt", "Contra", "Delivery Note", "Receipt Note", "Rejections In", "Rejections Out", "Stock Journal", "Physical Stock", "Memorandum", "Reversing Journal", "Payroll", "Attendance", "Material In", "Material Out", "Job Work In Order", "Job Work Out Order", "Sales Order", "Purchase Order"];

// Voucher types Tally never posts to the ledgers: stock movements, orders and
// provisional entries. Their amounts are not in the books, even when a sales
// and a tax ledger are chosen in them (a delivery note to a branch)
const NOT_POSTED = new Set(["Delivery Note", "Receipt Note", "Rejections In", "Rejections Out", "Stock Journal", "Physical Stock", "Memorandum", "Reversing Journal", "Attendance", "Material In", "Material Out", "Job Work In Order", "Job Work Out Order", "Sales Order", "Purchase Order"]);

// The built-in type of a voucher type from its name alone (a Day Book XML
// without the masters). "Sales Order" is an order, not a sale
export function baseFromName(name: string): string {
  const own = BASE_TYPES.filter((b) => NOT_POSTED.has(b)).find((b) => name.toLowerCase().includes(b.toLowerCase()));
  if (own) return own;
  return /credit note/i.test(name) ? "Credit Note" : /debit note/i.test(name) ? "Debit Note" : /sale/i.test(name) ? "Sales" : /purchase/i.test(name) ? "Purchase" : /journal/i.test(name) ? "Journal" : "";
}

export function parseGroups(xml: string) {
  return objects(xml, "GROUP")
    .map((g) => ({ name: g.name, parent: field(g.own, "PARENT") }))
    .filter((g) => g.name);
}

export function parseLedgers(xml: string): TallyLedger[] {
  return objects(xml, "LEDGER")
    .filter((l) => l.name)
    .map((l) => {
      const gst: Record<string, string> = {};
      for (const tag of ["TAXTYPE", "GSTDUTYHEAD", "RATEOFTAXCALCULATION", "GSTTYPEOFSUPPLY", "GSTAPPLICABLE", "TYPEOFTAXATION", "GSTRATE", "ISREVCHARGEAPPLICABLE", "GSTREGISTRATIONTYPE", "LEDGERSTATENAME", "PRIORSTATENAME"]) {
        // Some are nested in lists in newer releases: search the whole body
        const v = field(l.body, tag);
        if (v && !/^not applicable$/i.test(v)) gst[tag.toLowerCase()] = v.slice(0, 60);
      }
      const gstin = field(l.own, "PARTYGSTIN") || field(l.body, "GSTIN");
      return { name: l.name.slice(0, 150), group: field(l.own, "PARENT").slice(0, 150), ...(gstin && { gstin: gstin.toUpperCase().slice(0, 15) }), ...(Object.keys(gst).length && { gst }) };
    });
}

export function parseVoucherTypes(xml: string) {
  const list = objects(xml, "VOUCHERTYPE").map((v) => ({ name: v.name, parent: field(v.own, "PARENT"), reserved: attr(v.attrs, "RESERVEDNAME") || field(v.own, "RESERVEDNAME") }));
  const byName = new Map(list.map((v) => [v.name.toLowerCase(), v]));
  const baseOf = (name: string): string => {
    let cur = byName.get(name.toLowerCase());
    for (let i = 0; cur && i < 10; i++) {
      if (cur.reserved) return cur.reserved;
      if (BASE_TYPES.some((b) => b.toLowerCase() === cur!.name.toLowerCase())) return cur.name;
      cur = byName.get(cur.parent.toLowerCase());
    }
    return BASE_TYPES.find((b) => b.toLowerCase() === name.toLowerCase()) ?? "";
  };
  return list.filter((v) => v.name).map((v) => ({ name: v.name, base: baseOf(v.name) }));
}

export function parseStockItems(xml: string) {
  return objects(xml, "STOCKITEM")
    .filter((s) => s.name)
    .map((s) => {
      const hsn = field(s.body, "HSNCODE") || field(s.body, "HSN");
      const rate = Number(field(s.body, "GSTRATE")) || undefined;
      return { name: s.name.slice(0, 150), ...(hsn && { hsn: hsn.slice(0, 12) }), ...(rate && { rate }) };
    });
}

const qtyOf = (text: string) => {
  const n = parseFloat(String(text).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

// Vouchers of an Export answer or a Day Book XML; cancelled, optional and
// deleted ones are left out
export function parseVouchers(xml: string): TallyVoucher[] {
  const out: TallyVoucher[] = [];
  for (const v of objects(xml, "VOUCHER")) {
    const own = v.own;
    const date = tallyDate(field(own, "DATE"));
    if (!date) continue;
    if (/^yes$/i.test(field(own, "ISCANCELLED")) || /^yes$/i.test(field(own, "ISOPTIONAL")) || /^yes$/i.test(field(own, "ISDELETED"))) continue;
    const lines: [string, number][] = [];
    const ledgerLine = (b: string) => {
      const o = withoutLists(b);
      const name = field(o, "LEDGERNAME");
      if (name) lines.push([name, amount(field(o, "AMOUNT"))]);
    };
    for (const tag of ["ALLLEDGERENTRIES\\.LIST", "LEDGERENTRIES\\.LIST"]) {
      const found = blocks(v.body, tag);
      if (found.length) {
        found.forEach(ledgerLine);
        break;
      }
    }
    const items: [string, number, number][] = [];
    // The sales / purchase ledger of an item invoice is in its stock lines'
    // accounting allocations; taken unless the voucher's own lines already
    // carry that ledger for the same amount (a release that lists both)
    const allocations: [string, number][] = [];
    for (const tag of ["ALLINVENTORYENTRIES\\.LIST", "INVENTORYENTRIES\\.LIST", "INVENTORYENTRIESIN\\.LIST", "INVENTORYENTRIESOUT\\.LIST"]) {
      for (const b of blocks(v.body, tag)) {
        const o = withoutLists(b);
        const item = field(o, "STOCKITEMNAME");
        if (item) items.push([item, amount(field(o, "AMOUNT")), qtyOf(field(o, "BILLEDQTY") || field(o, "ACTUALQTY"))]);
        for (const a of blocks(b, "ACCOUNTINGALLOCATIONS\\.LIST")) {
          const ao = withoutLists(a);
          const name = field(ao, "LEDGERNAME");
          if (name) allocations.push([name, amount(field(ao, "AMOUNT"))]);
        }
      }
    }
    const sumBy = (list: [string, number][]) => {
      const m = new Map<string, number>();
      for (const [n, a] of list) m.set(n.toLowerCase(), Math.round(((m.get(n.toLowerCase()) ?? 0) + a) * 100) / 100);
      return m;
    };
    const ownSum = sumBy(lines);
    const alloc = sumBy(allocations);
    for (const [n, a] of allocations) {
      const k = n.toLowerCase();
      if (ownSum.has(k) && Math.abs((ownSum.get(k) ?? 0) - (alloc.get(k) ?? 0)) < 0.01) continue;
      lines.push([n, a]);
    }
    if (!lines.length) continue;
    const type = field(own, "VOUCHERTYPENAME") || attr(v.attrs, "VCHTYPE");
    const no = field(own, "VOUCHERNUMBER");
    const id = field(own, "GUID") || field(own, "MASTERID") || attr(v.attrs, "REMOTEID") || attr(v.attrs, "VCHKEY") || `${date}|${type}|${no}|${lines.map((e) => e.join(":")).join(",")}`;
    const t = (s: string, n: number) => s.slice(0, n) || undefined;
    out.push({
      id: id.slice(0, 120),
      d: date,
      vt: type.slice(0, 60),
      no: no.slice(0, 60),
      ref: t(field(own, "REFERENCE"), 60),
      party: t(field(own, "PARTYLEDGERNAME") || field(own, "PARTYNAME"), 150),
      pg: t(field(own, "PARTYGSTIN").toUpperCase(), 15),
      pos: t(field(own, "PLACEOFSUPPLY") || field(own, "STATENAME"), 40),
      cg: t((field(own, "CMPGSTIN") || field(own, "CMPGSTREGISTRATIONNUMBER")).toUpperCase(), 15),
      nar: t(field(own, "NARRATION").replace(/\s+/g, " "), 200),
      l: lines,
      ...(items.length && { i: items }),
    });
  }
  return out;
}

// Ledgers seen in vouchers but not in the masters (a Day Book alone)
export function ledgersFromVouchers(file: TallyBooksFile): TallyLedger[] {
  const known = new Set(file.ledgers.map((l) => l.name.toLowerCase()));
  const extra = new Map<string, TallyLedger>();
  for (const v of file.vouchers) for (const [name] of v.l) if (!known.has(name.toLowerCase()) && !extra.has(name.toLowerCase())) extra.set(name.toLowerCase(), { name, group: "" });
  return [...extra.values()];
}

// ── The mapping: what each ledger is for GST ──

export const ROLES = {
  sales: "Sales / income on which GST is charged. Give the rate when the ledger is for one rate only (e.g. Sales @ 18%)",
  sales_export: "Exports and supplies to SEZ (with tax, or without tax under LUT)",
  sales_exempt: "Exempt sales",
  sales_nil: "Nil-rated sales",
  sales_nongst: "Non-GST supplies (petrol, liquor, sale of land, 'no supply')",
  sales_if_gst: "Scheme, discount, incentive, coupon, rate-difference and credit note ledgers posted SOMETIMES with GST and sometimes without. The app decides entry by entry: with output tax on it, it is part of the taxable value (a GST credit note); without, it is a financial credit note and left out",
  out_igst: "Output IGST (tax charged on sales). Give the rate when the ledger is for one rate only",
  out_cgst: "Output CGST. Give the full GST rate (18 for a 'CGST 9%' ledger) when for one rate only",
  out_sgst: "Output SGST / UTGST. Give the full GST rate (18 for an 'SGST 9%' ledger) when for one rate only",
  out_local: "Output tax kept in ONE ledger for CGST and SGST together (e.g. 'GST 12% OUTPUT' with the whole 12%). Give the full GST rate when for one rate only",
  out_cess: "Output cess",
  in_igst: "Input IGST (ITC)",
  in_cgst: "Input CGST (ITC)",
  in_sgst: "Input SGST / UTGST (ITC)",
  in_local: "Input tax (ITC) kept in ONE ledger for CGST and SGST together (e.g. 'GST 12% INPUT')",
  in_cess: "Input cess (ITC)",
  gst_igst: "ONE IGST ledger for both output tax and ITC (credited on sales, debited on purchases / expenses). Give the rate when the ledger is for one rate only",
  gst_cgst: "ONE CGST ledger for both output tax and ITC (credited on sales, debited on purchases / expenses). Give the full GST rate (18 for 'CGST 9%') when for one rate only",
  gst_sgst: "ONE SGST / UTGST ledger for both output tax and ITC (credited on sales, debited on purchases / expenses). Give the full GST rate when for one rate only",
  gst_local: "ONE ledger for CGST and SGST together AND for both output tax and ITC (credited on sales, debited on purchases / expenses). Give the full GST rate when for one rate only",
  gst_cess: "ONE cess ledger for both output cess and input cess",
  rcm_igst: "IGST payable on reverse charge (liability). Give the rate when the ledger is for one rate only",
  rcm_cgst: "CGST payable on reverse charge (liability). Give the full GST rate (5 for 'RCM CGST 2.5%') when for one rate only",
  rcm_sgst: "SGST payable on reverse charge (liability). Give the full GST rate when for one rate only",
  rcm_local: "CGST and SGST payable on reverse charge kept in ONE ledger (liability). Give the full GST rate when for one rate only",
  rcm_cess: "Cess payable on reverse charge (liability)",
  purchase_goods: "Purchases of goods / inputs",
  purchase_services: "Expenses and services on which ITC is taken (input services)",
  capital_goods: "Fixed assets bought (capital goods)",
  blocked: "Expenses whose ITC is blocked under section 17(5) (motor car, food, club, personal use…)",
  transfer: "Transfers between branches of the SAME GSTIN (not a supply: left out)",
  ignore: "Everything else: parties, bank, cash, capital, loans, salary, TDS, round off, …",
} as const;
export type Role = keyof typeof ROLES;
export const ROLE_KEYS = Object.keys(ROLES) as Role[];

export const ROLE_LABELS: Record<Role, string> = {
  sales: "Sales (taxable)",
  sales_export: "Exports / SEZ",
  sales_exempt: "Exempt sales",
  sales_nil: "Nil-rated sales",
  sales_nongst: "Non-GST sales",
  sales_if_gst: "Scheme / discount / credit note (GST entry by entry)",
  out_igst: "Output IGST",
  out_cgst: "Output CGST",
  out_sgst: "Output SGST",
  out_local: "Output CGST + SGST (one ledger)",
  out_cess: "Output cess",
  in_igst: "Input IGST",
  in_cgst: "Input CGST",
  in_sgst: "Input SGST",
  in_local: "Input CGST + SGST (one ledger)",
  in_cess: "Input cess",
  gst_igst: "IGST (output and ITC)",
  gst_cgst: "CGST (output and ITC)",
  gst_sgst: "SGST (output and ITC)",
  gst_local: "CGST + SGST (one ledger, output and ITC)",
  gst_cess: "Cess (output and ITC)",
  rcm_igst: "RCM IGST payable",
  rcm_cgst: "RCM CGST payable",
  rcm_sgst: "RCM SGST payable",
  rcm_local: "RCM CGST + SGST payable (one ledger)",
  rcm_cess: "RCM cess payable",
  purchase_goods: "Purchases (goods)",
  purchase_services: "Expenses (services, ITC)",
  capital_goods: "Capital goods",
  blocked: "Blocked 17(5)",
  transfer: "Branch transfer (same GSTIN)",
  ignore: "Not for GST",
};

export interface LedgerMap {
  role: Role;
  // Sales and output tax ledgers kept rate by rate. For CGST / SGST: the
  // whole GST rate (18 for a "CGST 9%" ledger) once read
  rate?: number;
}

// ── Tax ledgers kept for both sides ──
// Many clients keep one CGST (SGST, IGST) ledger for output tax and ITC:
// credited on sales, debited on purchases. Mapped as output tax, every
// purchase's debit cuts the output tax (it can go negative) and the ITC is
// lost. Such a ledger is mapped gst_* and split voucher by voucher.

const TAX_ROLE = /^(out|in|gst)_(igst|cgst|sgst|local|cess)$/;
const PURCHASE_ROLES = new Set<string>(["purchase_goods", "purchase_services", "capital_goods", "blocked"]);
const SALES_BASES = new Set(["Sales", "Credit Note"]);
const PURCHASE_BASES = new Set(["Purchase", "Debit Note"]);
export type VoucherSide = "sales" | "purchase" | null;

// Parties by their group: under Sundry Debtors a customer (sales side),
// under Sundry Creditors a supplier (purchase side), however deep the group
export function partySides(file: Pick<TallyBooksFile, "groups" | "ledgers">): Map<string, "sales" | "purchase"> {
  const parent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
  const sideOfGroup = (group: string): VoucherSide => {
    let g = group;
    for (let i = 0; g && i < 15; i++) {
      if (/^sundry debtors$/i.test(g)) return "sales";
      if (/^sundry creditors$/i.test(g)) return "purchase";
      g = parent.get(g.toLowerCase()) ?? "";
    }
    return null;
  };
  const out = new Map<string, "sales" | "purchase">();
  for (const l of file.ledgers) {
    const side = l.group ? sideOfGroup(l.group) : null;
    if (side) out.set(l.name.toLowerCase(), side);
  }
  return out;
}

// A journal that passes RCM through a clearing ledger ("GST Payable on RCM",
// not mapped for GST) and the ordinary output or input tax ledgers: its output
// tax is no sale's and its input tax no purchase's
const RCM_NAME = /\brcm\b|reverse\s*charge/i;
function throughRcmClearing(lines: [string, number][], tax: number, map: Map<string, LedgerMap>): boolean {
  let against = 0;
  for (const [name, amt] of lines) {
    const role = map.get(name.toLowerCase())?.role;
    if ((!role || role === "ignore") && RCM_NAME.test(name)) against += Math.abs(amt);
  }
  return against > 0 && against >= Math.abs(tax) / 2;
}

// Whether a journal with GST shows what the tax is on: at least half of it is
// against a supplier or customer, a sales, purchase or expense ledger, or a
// ledger under the income, expense or fixed asset groups. For ITC reversed
// (tax negative) only the debits count; output tax or ITC added can have its
// value on either side (a payment debits the expense with its ITC). Against anything else
// (a GST matching ledger, duties and taxes, suspense) it is more likely an old
// balance or a set-off being closed. An expense ledger not mapped for GST and
// named after GST ("GST Matching to Portal") tells nothing either
const EXPENSE_GROUP = /^(sales accounts|purchase accounts|fixed assets|(direct|indirect) (expenses|incomes?)|(expenses|income) \((direct|indirect)\))$/i;
const GST_NAME = /\b(gst|[cisu]gst|utgst|itc)\b|goods\s*(and|&)?\s*services?\s*tax/i;
export function taxExplained(lines: [string, number][], tax: number, map: Map<string, LedgerMap>, parties: Map<string, "sales" | "purchase">, file: Pick<TallyBooksFile, "groups" | "ledgers">): boolean {
  const parent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
  const isExpense = (name: string) => {
    let g = file.ledgers.find((l) => l.name.toLowerCase() === name.toLowerCase())?.group ?? "";
    for (let i = 0; g && i < 15; i++) {
      if (EXPENSE_GROUP.test(g)) return true;
      g = parent.get(g.toLowerCase()) ?? "";
    }
    return false;
  };
  let against = 0;
  for (const [name, amt] of lines) {
    const role = map.get(name.toLowerCase())?.role;
    if (role && (TAX_ROLE.test(role) || role.startsWith("rcm_"))) continue;
    const told = (role && role !== "ignore") || parties.has(name.toLowerCase()) || (!GST_NAME.test(name) && isExpense(name));
    if (told && (amt < 0 || tax > 0)) against += Math.abs(amt);
  }
  return against >= Math.abs(tax) / 2;
}

// Which side a voucher is on: from its lines' mapping (a sales ledger, a
// purchase / expense ledger); else from its party (a customer under Sundry
// Debtors, a supplier under Sundry Creditors: a supplier's credit note for a
// discount has neither ledger); else from its voucher type
export function voucherSide(lines: [string, number][], base: string, map?: Map<string, LedgerMap>, parties?: Map<string, "sales" | "purchase">, party?: string): VoucherSide {
  if (map) {
    let purchase = false;
    for (const [name] of lines) {
      const r = map.get(name.toLowerCase())?.role;
      // A scheme or discount ledger is also used with suppliers: it doesn't
      // tell the side
      if (r === "sales_if_gst") continue;
      if (r?.startsWith("sales")) return "sales";
      if (r && PURCHASE_ROLES.has(r)) purchase = true;
    }
    if (purchase) return "purchase";
  }
  if (parties?.size) {
    const own = party ? parties.get(party.toLowerCase()) : undefined;
    if (own) return own;
    // No party on the voucher (a journal): the debtor or creditor in its
    // lines, when there is only one kind
    const found = new Set(lines.map(([name]) => parties.get(name.toLowerCase())).filter(Boolean));
    if (found.size === 1) return [...found][0]!;
  }
  if (SALES_BASES.has(base)) return "sales";
  if (PURCHASE_BASES.has(base)) return "purchase";
  return null;
}

// What a gst_* line is in one voucher: ITC on the purchase side, else output
// tax (a payment or set-off against bank is then left out as before)
export function sideRole(role: Role, side: VoucherSide): Role {
  const m = role.match(/^gst_(igst|cgst|sgst|local|cess)$/);
  if (!m) return role;
  return `${side === "purchase" ? "in" : "out"}_${m[1]}` as Role;
}

// A purchase return entered in the sales ledgers: a debit (or credit) note
// that debits a supplier under Sundry Creditors, with sales and output tax
// ledgers credited. Goods going back to a supplier reduce ITC; taken as the
// ledgers say it would be a debit note to a customer, and cut the month's
// credit notes (they can go negative). A note that credits the supplier (a
// supplier who also buys, returning goods) is a sales return as usual.
// A dealer often buys from a party kept under Sundry Debtors: a note that says
// it is a purchase return (its number, type, reference, narration or the
// ledger credited: "PUR RETURN/GWL/1") is one whatever the party's group, also
// through a scheme ledger.
const PURCHASE_RETURN = /(^|[^a-z])pur(ch|chase|chases)?[\s._/-]*(ret|rtn|retn|return|returns|returned)(?![a-z])/i;
export function supplierReturn(v: Pick<TallyVoucher, "l" | "vt" | "no" | "ref" | "nar" | "party">, base: string, map: Map<string, LedgerMap>, parties: Map<string, "sales" | "purchase">): boolean {
  if (base !== "Debit Note" && base !== "Credit Note") return false;
  const { l: lines, party } = v;
  const roleOf = (name: string) => map.get(name.toLowerCase())?.role;
  const named = [v.vt, v.no, v.ref, v.nar, ...lines.filter(([n, a]) => a > 0 && roleOf(n)?.startsWith("sales")).map(([n]) => n)].some((t) => !!t && PURCHASE_RETURN.test(t));
  if (!named) {
    const own = party ? parties.get(party.toLowerCase()) : undefined;
    const found = new Set(own ? [own] : lines.map(([name]) => parties.get(name.toLowerCase())).filter(Boolean));
    if (found.size !== 1 || !found.has("purchase")) return false;
  }
  let sales = 0;
  let tax = 0;
  for (const [name, amt] of lines) {
    const r = roleOf(name);
    if (r === "sales_if_gst" && !named) continue;
    if (r?.startsWith("sales")) sales += amt;
    else if (r && /^(out|gst)_/.test(r)) tax += amt;
  }
  return sales >= 0.01 && tax >= 0.01;
}

// The role of a line in such a voucher: the purchase side of its ledger
const returnRole = (r: Role): Role => (r.startsWith("sales") ? "purchase_goods" : (r.replace(/^(out|gst)_/, "in_") as Role));

export interface LedgerSides {
  ledger: string;
  role?: Role;
  // Credits on sales-side vouchers (output tax) and debits on purchase-side
  // ones (ITC), with the number of vouchers; and the other way round
  salesCr: number;
  salesCrN: number;
  salesDr: number;
  purchaseDr: number;
  purchaseDrN: number;
  purchaseCr: number;
}

// Debits and credits of each tax ledger on the sales and purchase side.
// With a mapping, only the tax ledgers of the mapping; without, every ledger
// (voucher side from the voucher type only)
export function ledgerSides(file: TallyBooksFile, mapping?: Pick<Mapping, "ledgers"> | null): Map<string, LedgerSides> {
  const map = mapping ? new Map(Object.entries(mapping.ledgers).map(([k, v]) => [k.toLowerCase(), v])) : undefined;
  const baseOf = new Map(file.voucherTypes.map((t) => [t.name.toLowerCase(), t.base]));
  const parties = partySides(file);
  const out = new Map<string, LedgerSides>();
  for (const v of file.vouchers) {
    const base = baseOf.get(v.vt.toLowerCase()) ?? "";
    if (NOT_POSTED.has(base)) continue;
    const side = voucherSide(v.l, base, map, parties, v.party);
    if (!side) continue;
    const seen = new Set<string>();
    for (const [name, amt] of v.l) {
      const k = name.toLowerCase();
      const role = map?.get(k)?.role;
      if (map && (!role || !TAX_ROLE.test(role))) continue;
      const s = out.get(k) ?? { ledger: name, ...(role && { role }), salesCr: 0, salesCrN: 0, salesDr: 0, purchaseDr: 0, purchaseDrN: 0, purchaseCr: 0 };
      const first = !seen.has(k);
      seen.add(k);
      if (side === "sales") {
        if (amt > 0) {
          s.salesCr = round2(s.salesCr + amt);
          if (first) s.salesCrN++;
        } else s.salesDr = round2(s.salesDr - amt);
      } else if (amt < 0) {
        s.purchaseDr = round2(s.purchaseDr - amt);
        if (first) s.purchaseDrN++;
      } else s.purchaseCr = round2(s.purchaseCr + amt);
      out.set(k, s);
    }
  }
  return out;
}

// Both sides in earnest: output tax on sales and ITC on purchases
const usedBothWays = (s: LedgerSides) => s.salesCrN >= 2 && s.purchaseDrN >= 2 && s.salesCr >= 1 && s.purchaseDr >= 1;

// Tax ledgers mapped as output only or input only that carry both: to be
// mapped gst_* (one ledger for both)
export function oneLedgerForBoth(file: TallyBooksFile, mapping: Pick<Mapping, "ledgers"> | null): (LedgerSides & { role: Role; suggested: Role })[] {
  if (!mapping) return [];
  return [...ledgerSides(file, mapping).values()]
    .filter((s) => s.role && /^(out|in)_/.test(s.role) && usedBothWays(s))
    .map((s) => ({ ...s, role: s.role!, suggested: `gst_${s.role!.split("_")[1]}` as Role }));
}

// ── CGST and SGST in one ledger ──
// Some clients keep one ledger for the whole local tax ("GST 12% OUTPUT", "GST
// 12% INPUT"): a sale of 900 credits 108, not CGST 54 and SGST 54. Mapped as
// CGST, all the tax shows as CGST with no SGST. Mapped *_local, each line is
// halved between the two.

const HEADS_OF: Record<string, keyof Heads> = { igst: "igst", cgst: "cgst", sgst: "sgst", cess: "cess" };

// Adds a tax line to the heads its ledger is for ("cgst", "local", …). An odd
// paisa goes to CGST and SGST by turns of the amount, so that it does not add
// up on one of them over the year
function addTax(h: Heads, head: string, amt: number) {
  if (head !== "local") {
    const k = HEADS_OF[head];
    h[k] = round2(h[k] + amt);
    return;
  }
  const paise = Math.round(Math.abs(amt) * 100);
  const low = Math.floor(paise / 2);
  const cgst = (Math.sign(amt) * (low + (paise % 2 && low % 2 === 0 ? 1 : 0))) / 100;
  h.cgst = round2(h.cgst + cgst);
  h.sgst = round2(h.sgst + amt - cgst);
}

export interface LocalInOne {
  ledger: string;
  role: Role;
  suggested: Role;
  // Vouchers with the ledger, and those of them with no ledger of the other
  // head (SGST for one mapped CGST)
  vouchers: number;
  alone: number;
  amount: number;
}

// A name that is for one head only (CGST, C-GST, Central Tax, IGST), unless it
// has both CGST and SGST in it
const oneHeadName = (name: string) => {
  const c = /c[.\s-]?gst|central/i.test(name);
  const s = /(s|ut)[.\s-]?gst|state\s*tax/i.test(name);
  return /i[.\s-]?gst|integrated/i.test(name) || c !== s;
};

// Ledgers mapped as CGST (or SGST) alone that hold both: the name is for
// neither head alone, and their vouchers have no ledger of the other head
export function localInOneLedger(file: TallyBooksFile, mapping: Pick<Mapping, "ledgers"> | null): LocalInOne[] {
  if (!mapping) return [];
  const map = new Map(Object.entries(mapping.ledgers).map(([k, v]) => [k.toLowerCase(), v]));
  const baseOf = new Map(file.voucherTypes.map((t) => [t.name.toLowerCase(), t.base]));
  const headOf = (name: string) => map.get(name.toLowerCase())?.role.match(/^(?:out|in|gst|rcm)_(cgst|sgst)$/)?.[1];
  const found = new Map<string, LocalInOne>();
  for (const v of file.vouchers) {
    if (NOT_POSTED.has(baseOf.get(v.vt.toLowerCase()) ?? "")) continue;
    const heads = new Set(v.l.map(([n]) => headOf(n)));
    const seen = new Set<string>();
    for (const [name, amt] of v.l) {
      const k = name.toLowerCase();
      const head = headOf(name);
      if (!head || oneHeadName(name)) continue;
      const role = map.get(k)!.role;
      const x = found.get(k) ?? { ledger: name, role, suggested: `${role.split("_")[0]}_local` as Role, vouchers: 0, alone: 0, amount: 0 };
      x.amount = round2(x.amount + Math.abs(amt));
      if (!seen.has(k)) {
        x.vouchers++;
        if (!heads.has(head === "cgst" ? "sgst" : "cgst")) x.alone++;
      }
      seen.add(k);
      found.set(k, x);
    }
  }
  return [...found.values()].filter((x) => x.amount >= 1 && x.alone >= x.vouchers * 0.9).sort((a, b) => b.amount - a.amount);
}

// ── Scheme, discount and credit note ledgers: GST entry by entry ──
// One ledger (Credit Note Scheme, RTS Qtr-1, Rate Diff.) is often debited in
// GST credit notes and also in entries without GST (a financial credit note,
// a provision). Mapped as sales, the entries without GST are taken too;
// mapped as not for GST, the GST credit notes have tax and no taxable value.
// Mapped sales_if_gst, the tax in each voucher decides.

interface ValueFit {
  // Indexes of the lines that make up the taxable value with the tax
  take: number[];
  // The value the tax ledgers' rates give, when they have rates
  implied: number | null;
}

// The lines the output tax of a voucher is on. fixed: its other taxable
// sales lines. Null: no choice of lines agrees with the tax
function linesTaxed(fixed: number, amts: number[], tax: Heads, taxRates: Map<number, number>, fewest = false): ValueFit | null {
  const gst = round2(tax.igst + tax.cgst + tax.sgst);
  const rated = round2([...taxRates.values()].reduce((s, t) => s + t, 0));
  const implied = impliedValue(tax, taxRates);
  // How far a value is from the tax; Infinity when it doesn't agree. Tax may
  // be rounded to the rupee
  const off = (value: number) => {
    if (implied !== null && Math.abs(rated - gst) < 0.01) {
      const d = Math.abs(value - implied);
      return d <= Math.max(6, Math.abs(implied) * 0.005) ? d : Infinity;
    }
    const k = value * gst > 0 ? rateOf(value, gst) : null;
    return k && k !== "odd" ? Math.abs((value * Number(k)) / 100 - gst) : Infinity;
  };
  const all = amts.map((_, i) => i);
  const whole = off(fixed + amts.reduce((s, a) => s + a, 0));
  const none = off(fixed);
  if (!fewest && whole <= none && whole < Infinity) return { take: all, implied };
  if (none < Infinity) return { take: [], implied };
  let best: { take: number[]; d: number } | null = null;
  // Every choice of lines when the value is known; one line alone when only
  // a rate can tell (too many choices would agree with some rate)
  const choices = implied !== null && amts.length <= 12 ? Array.from({ length: (1 << amts.length) - 1 }, (_, i) => all.filter((x) => (i + 1) & (1 << x))) : all.map((i) => [i]);
  for (const take of choices) {
    const d = off(fixed + take.reduce((s, i) => s + amts[i], 0));
    if (d < Infinity && (!best || (d <= 1 ? 0 : d) < (best.d <= 1 ? 0 : best.d) || ((d <= 1 ? 0 : d) === (best.d <= 1 ? 0 : best.d) && take.length < best.take.length))) best = { take, d };
  }
  if (best) return { take: best.take, implied };
  return whole < Infinity ? { take: all, implied } : null;
}

// The taxable value the rates of the tax ledgers give. Not when CGST and
// SGST differ (a line in the wrong ledger): half the value would be missed
function impliedValue(tax: Heads, taxRates: Map<number, number>): number | null {
  if (!taxRates.size || Math.abs(tax.cgst - tax.sgst) >= 1) return null;
  return round2([...taxRates].reduce((s, [r, t]) => s + (t * 100) / r, 0));
}

export interface PartGst {
  ledger: string;
  role?: Role;
  // Vouchers with GST on this ledger, and without, with their amounts
  withGst: number;
  withGstAmount: number;
  without: number;
  withoutAmount: number;
}

const NOT_VALUE_GROUPS = /^(sundry debtors|sundry creditors|bank accounts|bank od a\/c|bank occ a\/c|cash-in-hand|duties & taxes)$/i;

// Ledgers to be mapped sales_if_gst: mapped as sales but debited (as a
// discount or scheme is) in entries without tax; or not for GST / not mapped,
// but the taxable value of vouchers with output tax
export function partGstLedgers(file: TallyBooksFile, mapping: Pick<Mapping, "ledgers"> | null): PartGst[] {
  if (!mapping) return [];
  const map = new Map(Object.entries(mapping.ledgers).map(([k, v]) => [k.toLowerCase(), v]));
  const baseOf = new Map(file.voucherTypes.map((t) => [t.name.toLowerCase(), t.base]));
  const parties = partySides(file);
  const parent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
  // Parties, banks, cash and tax ledgers are never a taxable value
  const notValue = new Set<string>();
  for (const l of file.ledgers) {
    let g = l.group;
    for (let i = 0; g && i < 15; i++) {
      if (NOT_VALUE_GROUPS.test(g)) {
        notValue.add(l.name.toLowerCase());
        break;
      }
      g = parent.get(g.toLowerCase()) ?? "";
    }
  }
  type Use = PartGst & { dr: number; saleCr: number };
  const uses = new Map<string, Use>();
  const usageOf = (name: string) => {
    const k = name.toLowerCase();
    const role = map.get(k)?.role;
    const u = uses.get(k) ?? { ledger: name, ...(role && { role }), withGst: 0, withGstAmount: 0, without: 0, withoutAmount: 0, dr: 0, saleCr: 0 };
    uses.set(k, u);
    return u;
  };
  for (const v of file.vouchers) {
    const base = baseOf.get(v.vt.toLowerCase()) ?? "";
    if (NOT_POSTED.has(base)) continue;
    const side = voucherSide(v.l, base, map, parties, v.party);
    const tax = { ...ZERO };
    const taxRates = new Map<number, number>();
    let fixed = 0;
    let skip = supplierReturn(v, base, map, parties);
    const known: number[] = [];
    const sales: [string, number][] = [];
    const open: [string, number][] = [];
    // One entry per ledger: its lines in the voucher added up
    const byLedger = new Map<string, [string, number]>();
    for (const [name, amt] of v.l) {
      const k = name.toLowerCase();
      const m = map.get(k);
      const r = m ? sideRole(m.role, side) : undefined;
      if (r?.startsWith("rcm_") || r === "transfer") skip = true;
      else if (r?.startsWith("out_")) {
        const h = r.slice(4);
        addTax(tax, h, amt);
        if (m!.rate && h !== "cess") taxRates.set(m!.rate, round2((taxRates.get(m!.rate) ?? 0) + amt));
      } else if (r === "sales" || r === "sales_export") {
        fixed = round2(fixed + amt);
        sales.push([k, amt]);
      }
      else if (r === "sales_if_gst") known.push(amt);
      else if ((!r || r === "ignore") && !notValue.has(k) && k !== v.party?.toLowerCase() && Math.abs(amt) >= 1) open.push([name, amt]);
      if (!r || r === "ignore" || r === "sales") byLedger.set(k, [name, round2((byLedger.get(k)?.[1] ?? 0) + amt)]);
    }
    if (skip) continue;
    const taxed = Math.abs(tax.igst + tax.cgst + tax.sgst) >= 0.5;
    let on = new Set<string>();
    // Mapped as sales, but in a voucher whose tax is on less than its lines
    let beyond = new Set<string>();
    if (taxed) {
      const already = linesTaxed(fixed, known, tax, taxRates);
      if (!already && open.length) {
        const amts = [...known, ...open.map(([, a]) => a)];
        const fit = linesTaxed(fixed, amts, tax, taxRates, true);
        on = new Set((fit?.take ?? []).filter((i) => i >= known.length).map((i) => open[i - known.length][0].toLowerCase()));
      }
      if (!already && !on.size && sales.length) {
        const fit = linesTaxed(0, [...sales.map(([, a]) => a), ...known], tax, taxRates, true);
        const implied = impliedValue(tax, taxRates);
        if (fit) beyond = new Set(sales.filter((_, i) => !fit.take.includes(i)).map(([k]) => k));
        else if (implied !== null && implied * fixed > 0 && Math.abs(implied) < Math.abs(fixed)) beyond = new Set(sales.map(([k]) => k));
      }
    }
    for (const [k, [name, amt]] of byLedger) {
      const u = usageOf(name);
      if (amt < 0) u.dr = round2(u.dr - amt);
      else if (base === "Sales") u.saleCr = round2(u.saleCr + amt);
      if (u.role === "sales" ? taxed && !beyond.has(k) : on.has(k)) {
        u.withGst++;
        u.withGstAmount = round2(u.withGstAmount + Math.abs(amt));
      } else {
        u.without++;
        u.withoutAmount = round2(u.withoutAmount + Math.abs(amt));
      }
    }
  }
  return [...uses.values()]
    .filter((u) => (u.role === "sales" ? u.without > 0 && u.dr > u.saleCr : u.withGst > 0))
    .sort((a, b) => b.withGstAmount - a.withGstAmount || a.ledger.localeCompare(b.ledger))
    .map(({ ledger, role, withGst, withGstAmount, without, withoutAmount }) => ({ ledger, ...(role && { role }), withGst, withGstAmount, without, withoutAmount }));
}

// Which vouchers of a company belong to this GSTIN (a company with several
// registrations, or one used for several GSTINs)
// states: the company is kept for several GSTINs by state ledgers
// (lib/gstr9-states.ts)
export type VoucherFilter = { kind: "all" } | { kind: "gstin" } | { kind: "voucherTypes"; list: string[] } | StateSplit;

export interface Mapping {
  ledgers: Record<string, LedgerMap>;
  by: string;
  at: string;
  // "claude": from Claude's file (then checked by staff), "staff"
  source: "claude" | "staff";
  notes?: string;
}

// The books part of a job (Gstr9Job.books)
export interface BooksSource {
  id: string;
  company: string;
  fileId: string;
  from: string;
  to: string;
  vouchers: number;
  readAt: string;
  pulledBy: string;
  pulledAt: string;
  // "tally": read by the extension, "xml": an XML exported from Tally
  how: "tally" | "xml";
  filter: VoucherFilter;
  // When the filter was last changed
  filterAt?: string;
  mapping: Mapping | null;
}
export interface JobBooks {
  sources: BooksSource[];
}
export const readJobBooks = (raw: unknown): JobBooks => {
  const b = raw as JobBooks | null;
  return { sources: Array.isArray(b?.sources) ? b!.sources : [] };
};

// The split by state of a Tally company in the firm's other GSTR-9s (the one
// saved last): the company is one, so it holds for each of its GSTINs
export function firmSplit(others: BooksSource[], company: string): StateSplit | null {
  const same = others.filter((s) => s.filter.kind === "states" && s.company.toLowerCase() === company.toLowerCase());
  same.sort((a, b) => (b.filterAt ?? "").localeCompare(a.filterAt ?? ""));
  return (same[0]?.filter as StateSplit | undefined) ?? null;
}

// ── Asking Claude for the mapping ──

export const CLAUDE_PROMPT = `You are helping a firm of Chartered Accountants in India prepare the GST annual return (GSTR-9 / 9C) from a client's Tally books.

The attached JSON file (format "mvc-gstr9-claude-request") lists every ledger of one Tally company with its group, the GST details Tally holds, how many vouchers touch it, its total debits and credits for the year, and up to three example vouchers each. Clients keep their books differently: one CGST/SGST/IGST ledger or one per rate; ITC booked through expense entries or journals; RCM through journals; exports; several branches. Work from the evidence in the file, not from the names alone.

For EVERY ledger in the file decide its "role" from the list in the file's "roles" (sales, sales_export, sales_exempt, sales_nil, sales_nongst, sales_if_gst, out_igst, out_cgst, out_sgst, out_cess, in_igst, in_cgst, in_sgst, in_cess, gst_igst, gst_cgst, gst_sgst, gst_cess, out_local, in_local, gst_local, rcm_igst, rcm_cgst, rcm_sgst, rcm_local, rcm_cess, purchase_goods, purchase_services, capital_goods, blocked, transfer, ignore). Rules:
- Party ledgers (debtors, creditors), bank, cash, capital, loans, salary, TDS, round off and the like are "ignore".
- Give "rate" (the full GST rate, e.g. 18) only for a sales, output-tax, gst_* or rcm_* ledger that is clearly for one rate (its name, Tally's GST rate, or the examples show it). For a CGST or SGST ledger of 9% the rate is 18; for "RCM CGST 2.5%" (GTA) it is 5. The rate of an RCM ledger gives the taxable value of RCM journals that have no expense line.
- A tax ledger under Duties & Taxes that is credited on sales is output tax; one debited on purchases or expenses is input tax (ITC).
- Many clients keep ONE ledger per head (e.g. "CGST A/c") for both: credited on sales AND debited on purchases. Look at each tax ledger's "bySide" (its debits and credits on sales-side and purchase-side vouchers). When a ledger has real amounts on both sides, its role is gst_igst / gst_cgst / gst_sgst / gst_cess, NEVER out_* or in_*: mapped as output tax, its purchase debits would wrongly reduce the output tax (even make it negative) and the ITC would be lost. The app then takes its credits on sales as output tax and its debits on purchases as ITC, voucher by voucher (sales side: a sales ledger in the voucher, else a party under Sundry Debtors, else a Sales / Credit Note type; purchase side likewise with purchase / expense ledgers and Sundry Creditors).
- Some clients keep CGST and SGST together in ONE ledger (e.g. "GST 12% OUTPUT", "GST 12% INPUT", "GST RCM PAYABLE"): on a local sale of 900 at 12% it has the whole 108, and the voucher has no other tax ledger. Its role is out_local (output), in_local (ITC), gst_local (one ledger for both output tax and ITC) or rcm_local (RCM payable), NEVER *_cgst or *_sgst: the app halves each entry between CGST and SGST. Check the tax against the value in the examples.
- Sales return and purchase return ledgers, and discount / rate-difference ledgers that carry GST in credit or debit notes, are sales-side or purchase-side ledgers (sales; purchase_goods or purchase_services), not "ignore".
- Scheme, incentive, coupon, quarterly payout, discount, rate-difference and credit note ledgers given to CUSTOMERS are often posted with GST in some entries (GST credit notes) and without GST in others (financial credit notes, provisions, journals). Such a ledger is sales_if_gst, NEVER sales or ignore: the app then takes it entry by entry, by whether output tax is in the voucher. Use it also when only some examples show output tax, and for the sister ledgers of the same kind (each quarter's, each salesman's). Give no rate.
- A tax ledger credited in journals together with an input ledger debited for the same amount, for services from unregistered persons, imports of services, legal fees, GTA and the like, is RCM payable (rcm_*). The input ledger debited in such an entry stays input tax (in_* or gst_*): the app takes it as ITC on RCM, apart from other ITC.
- "transfer" only for stock or branch transfers between units of the same GSTIN. Transfers to another GSTIN are sales.
- One Tally company may hold several GST registrations of the client, with ledgers per state (OUTPUT CGST@9%, OUTPUT CGST@9% GJ, OUTPUT CGST@9% (U.P)). Map the ledgers of EVERY state by what they are, also those of states other than the "gstin" of the file; NEVER "ignore" one for being another state's. The app keeps the states apart itself, and uses the one mapping for all the GSTINs.
- When unsure, choose the most likely role and say why in "notes".

Answer with ONE JSON file named mapping.json and nothing else, exactly in this format:
{"format":"mvc-gstr9-mapping","version":1,"company":"<company from the file>","gstin":"<gstin from the file>","ledgers":{"<exact ledger name>":{"role":"<role>","rate":18},"<exact ledger name>":{"role":"ignore"}},"notes":"<what staff should check, in plain English>"}
Use the ledger names exactly as in the file (same spelling and case). Every ledger must be in "ledgers".`;

const fmt = (n: number) => `${n < 0 ? "Dr" : "Cr"} ${Math.abs(n).toFixed(2)}`;

export function claudeRequest(file: TallyBooksFile, job: { name: string; gstin: string; fy: string }, current: Mapping | null) {
  const ledgers = [...file.ledgers, ...ledgersFromVouchers(file)];
  const groupParent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
  const path = (group: string) => {
    const out: string[] = [];
    let g = group;
    for (let i = 0; g && i < 12; i++) {
      out.push(g);
      g = groupParent.get(g.toLowerCase()) ?? "";
      if (/^primary$/i.test(g)) break;
    }
    return out.join(" < ");
  };
  const stats = new Map<string, { n: number; dr: number; cr: number; ex: string[] }>();
  const typeCount = new Map<string, number>();
  for (const v of file.vouchers) {
    typeCount.set(v.vt, (typeCount.get(v.vt) ?? 0) + 1);
    const seen = new Set<string>();
    for (const [name, amt] of v.l) {
      const k = name.toLowerCase();
      const s = stats.get(k) ?? { n: 0, dr: 0, cr: 0, ex: [] };
      if (amt < 0) s.dr = round2(s.dr - amt);
      else s.cr = round2(s.cr + amt);
      if (!seen.has(k)) {
        s.n++;
        seen.add(k);
        if (s.ex.length < 3) s.ex.push(`${v.d} ${v.vt} ${v.no}${v.pg ? ` (party GSTIN ${v.pg})` : ""}: ${v.l.map(([l, a]) => `${l} ${fmt(a)}`).join("; ")}`.slice(0, 600));
      }
      stats.set(k, s);
    }
  }
  const sides = ledgerSides(file);
  return {
    format: "mvc-gstr9-claude-request",
    version: 1,
    instructions: CLAUDE_PROMPT,
    client: job.name,
    gstin: job.gstin,
    financialYear: job.fy,
    company: file.company,
    period: { from: file.from, to: file.to },
    roles: ROLES,
    voucherTypes: file.voucherTypes.filter((t) => typeCount.has(t.name)).map((t) => ({ name: t.name, base: t.base, vouchers: typeCount.get(t.name) ?? 0 })),
    ledgers: ledgers.map((l) => {
      const s = stats.get(l.name.toLowerCase());
      return {
        name: l.name,
        group: path(l.group),
        ...(l.gstin && { gstin: l.gstin }),
        ...(l.gst && { tallyGst: l.gst }),
        vouchers: s?.n ?? 0,
        totalDebit: s?.dr ?? 0,
        totalCredit: s?.cr ?? 0,
        examples: s?.ex ?? [],
        ...(sideInfo(sides.get(l.name.toLowerCase())) && { bySide: sideInfo(sides.get(l.name.toLowerCase())) }),
        ...(current?.ledgers[l.name] && { currentRole: current.ledgers[l.name] }),
      };
    }),
  };
}

// A ledger's use on sales-type and purchase-type vouchers, for Claude (only
// when it has both, as tax ledgers kept for both sides do)
function sideInfo(s?: LedgerSides) {
  if (!s || !(s.salesCr || s.salesDr) || !(s.purchaseDr || s.purchaseCr)) return undefined;
  return {
    onSalesVouchers: { credit: s.salesCr, debit: s.salesDr },
    onPurchaseVouchers: { debit: s.purchaseDr, credit: s.purchaseCr },
  };
}

// Claude's notes run long for a company with many ledgers; beyond this they
// are cut, never a reason to refuse the mapping
export const MAX_MAPPING_NOTES = 20000;
export const cutNotes = (notes: string) => (notes.length > MAX_MAPPING_NOTES ? `${notes.slice(0, MAX_MAPPING_NOTES - 1)}…` : notes);

const answerSchema = z.object({
  format: z.literal("mvc-gstr9-mapping").optional(),
  gstin: z.string().optional().nullable(),
  ledgers: z.record(z.string(), z.object({ role: z.string(), rate: z.union([z.number(), z.string()]).optional().nullable() })),
  notes: z.string().optional().nullable(),
});

// Claude's answer (a file, or text pasted with or without ``` fences) →
// a mapping for the ledgers of this company, and what didn't fit
export function readClaudeAnswer(text: string, file: TallyBooksFile, by: string, gstin?: string): { mapping: Mapping; warnings: string[] } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("No JSON found in Claude's answer");
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch {
    throw new Error("Claude's answer is not valid JSON: ask Claude to send the mapping.json file only");
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Claude's answer is not in the mapping format: ask again with the prompt");
  const names = new Map([...file.ledgers, ...ledgersFromVouchers(file)].map((l) => [l.name.toLowerCase(), l.name]));
  const warnings: string[] = [];
  const theirs = parsed.data.gstin?.trim().toUpperCase();
  if (gstin && theirs && theirs !== gstin) warnings.push(`This answer was made for ${theirs}, not ${gstin}: this GSTIN's tax and sales ledgers may be left out in it. Check them before saving`);
  const ledgers: Record<string, LedgerMap> = {};
  for (const [name, m] of Object.entries(parsed.data.ledgers)) {
    const real = names.get(name.trim().toLowerCase());
    if (!real) {
      warnings.push(`"${name}" is not a ledger of ${file.company}: left out`);
      continue;
    }
    if (!(ROLE_KEYS as string[]).includes(m.role)) {
      warnings.push(`${real}: role "${m.role}" is not known: left unmapped`);
      continue;
    }
    const rate = m.rate == null || m.rate === "" ? undefined : Number(m.rate);
    ledgers[real] = { role: m.role as Role, ...(rate && Number.isFinite(rate) && rate > 0 && { rate: round2(rate) }) };
  }
  // A tax ledger Claude made output (or input) only that the vouchers show
  // carries both: taken as one ledger for both
  for (const w of oneLedgerForBoth(file, { ledgers })) {
    ledgers[w.ledger] = { role: w.suggested, ...(ledgers[w.ledger].rate && { rate: ledgers[w.ledger].rate }) };
    warnings.push(`${w.ledger}: Claude said ${ROLE_LABELS[w.role]}, but it is credited on ${w.salesCrN} sales (${w.salesCr.toFixed(2)}) and debited on ${w.purchaseDrN} purchases (${w.purchaseDr.toFixed(2)}): taken as ${ROLE_LABELS[w.suggested]}`);
  }
  // CGST and SGST in one ledger, given as CGST alone
  for (const w of localInOneLedger(file, { ledgers })) {
    ledgers[w.ledger] = { ...ledgers[w.ledger], role: w.suggested };
    warnings.push(`${w.ledger}: Claude said ${ROLE_LABELS[w.role]}, but ${w.alone} of its ${w.vouchers} entries have no ledger for the other half of the tax: taken as ${ROLE_LABELS[w.suggested]}`);
  }
  // A scheme or discount ledger posted with and without GST: entry by entry
  for (const p of partGstLedgers(file, { ledgers })) {
    ledgers[p.ledger] = { role: "sales_if_gst" };
    warnings.push(`${p.ledger}: Claude said ${p.role ? ROLE_LABELS[p.role] : "nothing"}, but it is in ${p.withGst} entries with GST (${p.withGstAmount.toFixed(2)}) and ${p.without} without (${p.withoutAmount.toFixed(2)}): taken as ${ROLE_LABELS.sales_if_gst}`);
  }
  const missing = [...names.values()].filter((n) => !ledgers[n]);
  if (missing.length) warnings.push(`${missing.length} ledger(s) not in Claude's answer, left unmapped: ${missing.slice(0, 10).join(", ")}${missing.length > 10 ? "…" : ""}`);
  return { mapping: { ledgers, by, at: new Date().toISOString(), source: "claude", notes: parsed.data.notes ? cutNotes(parsed.data.notes) : undefined }, warnings };
}

// ── Working out the books ──

export type VoucherKind = "sales" | "note" | "purchase" | "rcm" | "transfer" | "setoff" | "notposted" | "nogst" | "held" | "rcmtwice" | "left" | "other";

export interface ClassifiedVoucher {
  // Which source (company) and which voucher in its file
  src: number;
  idx: number;
  d: string;
  m: string;
  vt: string;
  base: string;
  no: string;
  ref?: string;
  party?: string;
  gstin?: string;
  kind: VoucherKind;
  // Sales or notes by rate (a credit note is positive here)
  rates?: Record<string, Heads>;
  itc?: Heads;
  itcType?: "ip" | "is" | "cg" | "blocked";
  // ITC reversed by this voucher (a journal crediting input tax ledgers)
  reversal?: Heads;
  // Output tax or ITC of a journal that doesn't show what it is on (kind
  // "held"): in no figure until staff decide. ITC credited is negative
  held?: Heads;
  heldAs?: "output" | "itc" | "reversal";
  // RCM passed through a clearing ledger and the ordinary tax ledgers: taken as
  // RCM, or left out (kind "rcmtwice", the tax here) where the RCM ledgers have
  // it already
  viaRcm?: boolean;
  twice?: Heads;
  // RCM output: the tax payable on reverse charge, with the taxable value
  // (the voucher's purchase / expense lines, else worked out from the RCM
  // ledgers' rate)
  rcm?: Heads;
  // RCM input: the ITC taken on it in the same voucher (not in itc)
  rcmIn?: Heads;
  flags: string[];
  // Staff's decision key (company source | voucher id)
  key: string;
  // A journal or other non-invoice voucher that touches GST ledgers
  journal?: boolean;
  // Value of sales_if_gst ledgers in it that has no GST: in no figure
  // (signed as in Tally: a debit is negative)
  noGst?: number;
  // A purchase return entered in the sales ledgers (supplierReturn): shown to
  // staff, also after they decide on it
  viaSales?: boolean;
  // What staff decided, if anything
  decided?: VoucherReview;
}

// A correction of a voucher's CGST / SGST / IGST, for staff to accept
export interface Suggestion {
  key: string;
  src: number;
  idx: number;
  d: string;
  vt: string;
  no: string;
  party?: string;
  gstin?: string;
  side: "sales" | "itc";
  issue: string;
  now: TaxHeadsFix;
  proposed: TaxHeadsFix;
  // Tax posted to the other side's ledger: accepting takes all of it here
  move?: boolean;
}

// What staff's yes to a suggestion saves, beside what was decided before
export function acceptSuggestion(was: VoucherReview | undefined, s: Pick<Suggestion, "side" | "move">, fix: TaxHeadsFix): Omit<VoucherReview, "by" | "at"> {
  const rest: Partial<VoucherReview> = { ...was, fix: undefined, rejected: undefined };
  if (s.move) return { ...rest, move: s.side, sides: { [s.side]: fix } };
  return { ...rest, sides: { ...rest.sides, [s.side]: fix } };
}

// Their no: the entry stays as it is on that side (both, for a wrong ledger)
export function keepAsEntered(was: VoucherReview | undefined, s: Pick<Suggestion, "side" | "move">): Omit<VoucherReview, "by" | "at"> {
  const rest: Partial<VoucherReview> = { ...was, fix: undefined, rejected: undefined };
  if (s.move) return { ...rest, move: undefined, sides: { sales: "keep", itc: "keep" } };
  return { ...rest, sides: { ...rest.sides, [s.side]: "keep" } };
}

// Entries staff keep out of GST (a credit note not given in the returns): in no
// figure, neither added to sales nor taken off; or taken back as worked out.
// A tax correction decided before stays
export function leaveOut(review: Record<string, VoucherReview>, keys: string[], out: boolean, by: string, at: string): Record<string, VoucherReview> {
  const next = { ...review };
  for (const key of keys) {
    const rest = { ...next[key] };
    delete rest.treat;
    if (out) next[key] = { ...rest, treat: "leave", by, at };
    else if (rest.sides || rest.move || rest.fix || rest.rejected) next[key] = { ...rest, by, at };
    else delete next[key];
  }
  return next;
}

// Whether staff corrected the tax of a voucher
export const isCorrected = (d?: VoucherReview) => !!d && (!!d.fix || !!d.move || [d.sides?.sales, d.sides?.itc].some((x) => x && x !== "keep"));

export interface BooksResult {
  vouchers: ClassifiedVoucher[];
  months: Record<string, BookMonth>;
  rates: Record<string, RateTable>;
  // ITC by type for the year (6B inputs / input services / capital goods)
  itcByType: Record<"ip" | "is" | "cg" | "blocked", Heads>;
  unmapped: { ledger: string; vouchers: number; amount: number }[];
  // Vouchers left out: another GSTIN, outside the year, transfers, GST
  // set-off / tax payment entries, vouchers Tally does not post to the ledgers
  // (delivery notes, orders), journals held for staff,
  // RCM booked a second time through the ordinary tax ledgers, and those staff
  // left out
  leftOut: { otherGstin: number; outsideYear: number; transfers: number; setoffs: number; notPosted: number; byStaff: number; noGst: number; held: number; rcmTwice: number };
  // CGST / SGST / IGST corrections to accept (open: not decided yet)
  suggestions: Suggestion[];
  // HSN from the stock items sold (when the books keep stock)
  hsn: { hsn: string; rate: string; taxable: number; qty: number }[];
  // Tax ledgers mapped output only (or input only) that are used on both
  // sides: the output tax and ITC are wrong until mapped as one for both
  bothSides: { src: number; company: string; ledger: string; role: Role; suggested: Role; salesCr: number; purchaseDr: number; salesN: number; purchaseN: number }[];
  // Ledgers with CGST and SGST together, mapped as one of them: the whole tax
  // shows under that head until mapped *_local
  localInOne: (LocalInOne & { src: number; company: string })[];
  // Scheme, discount and credit note ledgers with GST in some entries only,
  // mapped one way for all: the taxable value of notes is wrong until mapped
  // sales_if_gst
  partGst: (PartGst & { src: number; company: string })[];
  // A company split by state ledgers: the vouchers whose state is in doubt
  // (open until staff give it), wherever they were put, and GST ledgers with
  // no state
  stateDoubts: { src: number; idx: number; id: string; code: string | null; why: string }[];
  notPlaced: { src: number; ledgers: string[] }[];
  // and GST and sales ledgers mapped "not for GST", as in a mapping made for
  // another GSTIN of the firm
  ignored: { src: number; list: ReturnType<typeof ignoredLedgers> }[];
  // Supplies between the firm's own GSTINs: in this GSTIN's sales (net of
  // notes) and ITC, but not in the firm's audited turnover
  branch: { sales: Heads; itc: Heads };
}

const scale = (h: Heads, f: number): Heads => ({ taxable: round2(h.taxable * f), igst: round2(h.igst * f), cgst: round2(h.cgst * f), sgst: round2(h.sgst * f), cess: round2(h.cess * f) });
const neg = (h: Heads) => subHeads(ZERO, h);

function inFilter(v: TallyVoucher, filter: VoucherFilter, gstin: string) {
  if (filter.kind === "gstin") return !v.cg || v.cg === gstin;
  if (filter.kind === "voucherTypes") return filter.list.some((t) => t.toLowerCase() === v.vt.toLowerCase());
  return true;
}

// Sales lines of one voucher split by rate, with the tax
function splitByRate(lines: { role: Role; rate?: number; amt: number }[], tax: Heads, taxRates: Map<number, number>): { rates: Record<string, Heads>; flags: string[] } {
  const flags: string[] = [];
  const rates: Record<string, Heads> = {};
  const add = (key: string, h: Heads) => (rates[key] = addHeads(rates[key], h));
  const plain: { rate?: number; amt: number }[] = [];
  for (const l of lines) {
    if (l.role === "sales_exempt") add("exempt", { ...ZERO, taxable: l.amt });
    else if (l.role === "sales_nil") add("nil", { ...ZERO, taxable: l.amt });
    else if (l.role === "sales_nongst") add("nongst", { ...ZERO, taxable: l.amt });
    else plain.push({ rate: l.rate, amt: l.amt });
  }
  const taxable = round2(plain.reduce((s, l) => s + l.amt, 0));
  const gst = round2(tax.igst + tax.cgst + tax.sgst);
  if (!plain.length) {
    if (Math.abs(gst) >= 0.5) {
      add("odd", { ...tax, taxable: 0 });
      flags.push("Tax without a sales value");
    }
    return { rates, flags };
  }
  const exportOnly = lines.every((l) => l.role === "sales_export" || l.role === "sales_exempt" || l.role === "sales_nil" || l.role === "sales_nongst");
  if (Math.abs(gst) < 0.5) {
    add(exportOnly ? "zero" : "nil", { ...ZERO, taxable });
    if (!exportOnly) flags.push("Taxable sales with no tax");
    return { rates, flags };
  }
  // Every sales line has its rate: the tax goes with each line
  if (plain.every((l) => l.rate)) {
    const weight = plain.reduce((s, l) => s + l.amt * l.rate!, 0);
    const expected = round2(weight / 100);
    if (Math.abs(expected - gst) > Math.max(1, Math.abs(gst) * 0.01)) flags.push(`Tax ${gst.toFixed(2)} is not as per the ledgers' rates (${expected.toFixed(2)})`);
    for (const l of plain) add(rateKey(l.rate!), { ...scale(tax, weight ? (l.amt * l.rate!) / weight : 0), taxable: l.amt });
    return { rates, flags };
  }
  // The tax ledgers are rate by rate: each rate's taxable value from its tax
  if (taxRates.size) {
    const implied = [...taxRates.entries()].map(([r, t]) => ({ r, t, base: (t * 100) / r }));
    const sum = implied.reduce((s, x) => s + x.base, 0);
    if (Math.abs(sum - taxable) <= Math.max(5, Math.abs(taxable) * 0.01)) {
      let left = taxable;
      implied.forEach((x, i) => {
        const base = i === implied.length - 1 ? round2(left) : round2(x.base);
        left -= base;
        add(rateKey(x.r), { ...scale(tax, gst ? x.t / gst : 0), taxable: base });
      });
      return { rates, flags };
    }
  }
  // Else the rate the tax works out to
  const key = rateOf(taxable, gst) ?? "nil";
  if (key === "odd") flags.push(`Tax ${gst.toFixed(2)} on ${taxable.toFixed(2)} matches no GST rate`);
  add(key, { ...tax, taxable });
  return { rates, flags };
}

// The state code of a place of supply as Tally writes it ("Madhya Pradesh",
// "23-Madhya Pradesh")
const STATE_BY_NAME = new Map(Object.entries(GST_STATES).map(([code, name]) => [name.toLowerCase().replace(/[^a-z]/g, ""), code]));
function stateCode(pos?: string, gstin?: string): string | null {
  if (gstin && /^\d{2}/.test(gstin)) return gstin.slice(0, 2);
  if (!pos) return null;
  const lead = pos.match(/^(\d{2})\b/);
  if (lead) return lead[1];
  return STATE_BY_NAME.get(pos.toLowerCase().replace(/[^a-z]/g, "")) ?? null;
}

// CGST / SGST / IGST as they should be: CGST = SGST within the state, IGST
// across states. Null when the voucher is right (or can't be told)
function headsFix(tax: TaxHeadsFix, intra: boolean | null): { issue: string; proposed: TaxHeadsFix } | null {
  const half = (n: number) => round2(n / 2);
  const local = round2(tax.cgst + tax.sgst);
  if (intra === false && Math.abs(local) >= 1) return { issue: "CGST + SGST charged on an inter-state supply: should be IGST", proposed: { igst: round2(tax.igst + local), cgst: 0, sgst: 0 } };
  if (intra === true && Math.abs(tax.igst) >= 1) {
    const all = round2(tax.igst + local);
    return { issue: "IGST charged within the state: should be CGST + SGST", proposed: { igst: 0, cgst: half(all), sgst: round2(all - half(all)) } };
  }
  if (Math.abs(tax.cgst - tax.sgst) >= 1) return { issue: `CGST ${tax.cgst.toFixed(2)} and SGST ${tax.sgst.toFixed(2)} are not equal`, proposed: { igst: tax.igst, cgst: half(local), sgst: round2(local - half(local)) } };
  return null;
}

const headsOf = (h: Heads): TaxHeadsFix => ({ igst: h.igst, cgst: h.cgst, sgst: h.sgst });
const hasTax = (h: Heads) => Math.abs(h.igst) >= 0.01 || Math.abs(h.cgst) >= 0.01 || Math.abs(h.sgst) >= 0.01;

const INVOICE_BASES = new Set(["Sales", "Purchase", "Credit Note", "Debit Note"]);

export function workOutBooks(
  sources: { id?: string; file: TallyBooksFile; mapping: Mapping | null; filter: VoucherFilter }[],
  job: { gstin: string; fy: number },
  review: Record<string, VoucherReview> = {}
): BooksResult {
  const vouchers: ClassifiedVoucher[] = [];
  const months: Record<string, BookMonth> = {};
  const rates: Record<string, RateTable> = {};
  const itcByType = { ip: { ...ZERO }, is: { ...ZERO }, cg: { ...ZERO }, blocked: { ...ZERO } };
  const unmapped = new Map<string, { ledger: string; vouchers: number; amount: number }>();
  const leftOut = { otherGstin: 0, outsideYear: 0, transfers: 0, setoffs: 0, notPosted: 0, byStaff: 0, noGst: 0, held: 0, rcmTwice: 0 };
  const suggestions: Suggestion[] = [];
  const ownState = job.gstin.slice(0, 2);
  const hsnMap = new Map<string, { hsn: string; rate: string; taxable: number; qty: number }>();
  const bothSides: BooksResult["bothSides"] = [];
  const localInOne: BooksResult["localInOne"] = [];
  const partGst: BooksResult["partGst"] = [];
  const stateDoubts: BooksResult["stateDoubts"] = [];
  const unplaced: BooksResult["notPlaced"] = [];
  const ignored: BooksResult["ignored"] = [];
  const branch = { sales: { ...ZERO }, itc: { ...ZERO } };
  const from = `${job.fy}-04-01`;
  const to = `${job.fy + 1}-03-31`;

  sources.forEach(({ id: sourceId, file, mapping, filter }, src) => {
    const map = new Map(Object.entries(mapping?.ledgers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const baseOf = new Map(file.voucherTypes.map((t) => [t.name.toLowerCase(), t.base]));
    const ledgerGstin = new Map(file.ledgers.filter((l) => l.gstin).map((l) => [l.name.toLowerCase(), l.gstin!]));
    const stock = new Map(file.stockItems.map((s) => [s.name.toLowerCase(), s]));
    const parties = partySides(file);
    for (const w of oneLedgerForBoth(file, mapping)) bothSides.push({ src, company: file.company, ledger: w.ledger, role: w.role, suggested: w.suggested, salesCr: w.salesCr, purchaseDr: w.purchaseDr, salesN: w.salesCrN, purchaseN: w.purchaseDrN });
    for (const w of localInOneLedger(file, mapping)) localInOne.push({ ...w, src, company: file.company });
    for (const p of partGstLedgers(file, mapping)) partGst.push({ ...p, src, company: file.company });
    const split = filter.kind === "states" ? filter : null;
    const placed = split && placedLedgers(split);
    const branches = new Set((split?.branches ?? []).map((b) => b.toLowerCase()));
    if (split) {
      const ledgers = notPlaced(file, split, map);
      if (ledgers.length) unplaced.push({ src, ledgers });
      const left = ignoredLedgers(file, split, map);
      if (left.length) ignored.push({ src, list: left });
    }
    // Whether the RCM ledgers have this year's RCM: the liability, and the ITC
    // on it in the same vouchers
    let rcmBooked = false;
    let rcmItcBooked = false;
    for (const v of file.vouchers) {
      if (v.d < from || v.d > to || !inFilter(v, filter, job.gstin) || NOT_POSTED.has(baseOf.get(v.vt.toLowerCase()) ?? "") || review[`${sourceId ?? src}|${v.id}`]?.treat === "leave") continue;
      const roleOf = (n: string) => map.get(n.toLowerCase())?.role ?? "";
      if (!v.l.some(([n, a]) => a > 0 && roleOf(n).startsWith("rcm_"))) continue;
      if (split && stateOfVoucher(v, split, map, placed!)?.code !== ownState) continue;
      rcmBooked = true;
      if (v.l.some(([n, a]) => a < 0 && roleOf(n).startsWith("in_"))) rcmItcBooked = true;
    }
    file.vouchers.forEach((v, idx) => {
      if (v.d < from || v.d > to) {
        leftOut.outsideYear++;
        return;
      }
      if (!inFilter(v, filter, job.gstin)) {
        leftOut.otherGstin++;
        return;
      }
      let doubt: string | undefined;
      if (split) {
        const st = stateOfVoucher(v, split, map, placed!);
        if (st?.why && !NOT_POSTED.has(baseOf.get(v.vt.toLowerCase()) ?? "")) {
          doubt = st.why;
          stateDoubts.push({ src, idx, id: v.id, code: st.code, why: st.why });
        }
        if (st && st.code !== ownState) {
          leftOut.otherGstin++;
          return;
        }
      }
      const base = baseOf.get(v.vt.toLowerCase()) ?? "";
      const key = `${sourceId ?? src}|${v.id}`;
      const decided = review[key];
      // Not in the ledgers of Tally: left out unless staff take it
      const notPosted = NOT_POSTED.has(base) && !(decided?.treat && decided.treat !== "leave");
      const flags: string[] = doubt ? [`${doubt}: taken here, check the state`] : [];
      const salesLines: { role: Role; rate?: number; amt: number }[] = [];
      // Lines of scheme / discount ledgers: taken only as far as GST is on them
      const ifGst: number[] = [];
      const tax = { ...ZERO };
      const taxRates = new Map<number, number>();
      const itc = { ...ZERO };
      const rcm = { ...ZERO };
      // RCM tax by the rate of its ledger (when given), and the purchase /
      // expense lines (debits) the RCM is on
      const rcmRates = new Map<number, number>();
      let rcmNoRate = false;
      let purchaseValue = 0;
      let transfer = false;
      let cg = false;
      let services = false;
      let blocked = false;
      let anyGst = false;
      // Lines other than GST ledgers (set-off / payment entries have none
      // that are sales, purchases or expenses)
      let businessLines = 0;
      // A tax ledger kept for both sides is output tax or ITC by the side
      // the voucher is on
      const side = voucherSide(v.l, base, map, parties, v.party);
      // A purchase return entered in the sales ledgers reduces ITC, unless
      // staff take it as the ledgers say
      const viaSales = supplierReturn(v, base, map, parties);
      const asReturn = viaSales && !decided?.treat;
      if (asReturn) flags.push("Purchase return entered in sales ledgers: taken off ITC, not as a sales debit note (correct the ledgers in Tally)");
      for (const [name, amt] of v.l) {
        const m = map.get(name.toLowerCase());
        if (!m && notPosted) continue;
        if (!m) {
          const u = unmapped.get(name.toLowerCase()) ?? { ledger: name, vouchers: 0, amount: 0 };
          u.vouchers++;
          u.amount = round2(u.amount + Math.abs(amt));
          unmapped.set(name.toLowerCase(), u);
          continue;
        }
        const r = asReturn ? returnRole(m.role) : sideRole(m.role, side);
        if (r !== "ignore" && !r.startsWith("out_") && !r.startsWith("in_") && !r.startsWith("rcm_")) businessLines++;
        if (r === "sales_if_gst") ifGst.push(amt);
        else if (r.startsWith("sales")) salesLines.push({ role: r, rate: m.rate, amt });
        else if (r.startsWith("out_")) {
          const h = r.slice(4);
          addTax(tax, h, amt);
          if (m.rate && h !== "cess") taxRates.set(m.rate, round2((taxRates.get(m.rate) ?? 0) + amt));
        } else if (r.startsWith("in_")) {
          addTax(itc, r.slice(3), -amt);
          anyGst = true;
        } else if (r.startsWith("rcm_")) {
          const h = r.slice(4);
          addTax(rcm, h, amt);
          if (h !== "cess") {
            if (m.rate) rcmRates.set(m.rate, round2((rcmRates.get(m.rate) ?? 0) + amt));
            else if (Math.abs(amt) >= 0.01) rcmNoRate = true;
          }
          anyGst = true;
        } else if (r === "transfer") transfer = true;
        else if (r === "capital_goods") cg = true;
        else if (r === "purchase_services") services = true;
        else if (r === "blocked") blocked = true;
        if (r === "purchase_goods" || r === "purchase_services" || r === "capital_goods" || r === "blocked") purchaseValue = round2(purchaseValue - amt);
      }
      let noGst = 0;
      // A journal that debits a scheme or sales ledger and CREDITS output tax
      // at the rate on it (Dr Credit Note Scheme 11,000, Cr party 9,020, Cr
      // output tax 1,980): the output tax goes up, so it is no credit note.
      // The value the tax is on goes with the tax, as a supply. The other way
      // round (output tax debited, the ledger credited) it goes down
      if (!INVOICE_BASES.has(base) && decided?.treat !== "note" && !purchaseValue && !hasTax(itc) && !hasTax(rcm)) {
        const gst = round2(tax.igst + tax.cgst + tax.sgst);
        const own = salesLines.filter((l) => l.role === "sales" || l.role === "sales_export");
        const against = [...own.map((l) => l.amt), ...ifGst];
        if (Math.abs(gst) >= 0.5 && against.length && own.length === salesLines.length && against.every((a) => a * gst < 0)) {
          const fixed = round2(own.reduce((s, l) => s - l.amt, 0));
          const fit = linesTaxed(fixed, ifGst.map((a) => -a), tax, taxRates);
          const value = fit && round2(fixed - fit.take.reduce((s, i) => s + ifGst[i], 0));
          if (value) {
            noGst = round2(ifGst.reduce((s, a, i) => s + (fit.take.includes(i) ? 0 : a), 0));
            const only = taxRates.size === 1 ? [...taxRates.keys()][0] : undefined;
            salesLines.splice(0, salesLines.length, ...own.map((l) => ({ ...l, amt: -l.amt })));
            if (Math.abs(value - fixed) >= 0.01) salesLines.push({ role: "sales", rate: only, amt: round2(value - fixed) });
            ifGst.length = 0;
            flags.push(`Output tax ${gst > 0 ? "credited" : "debited"} against a ledger ${gst > 0 ? "debited" : "credited"} for its value: taken as output tax ${gst > 0 ? "increased" : "reduced"}, on ${Math.abs(value).toFixed(2)} (check that GSTR-1 has it)`);
          }
        }
      }
      if (ifGst.length) {
        const sum = round2(ifGst.reduce((s, a) => s + a, 0));
        // Tax of a sale posted to an input ledger counts too (asked below)
        const stray = side === "sales" && !purchaseValue && !hasTax(rcm) && hasTax(itc);
        const on = stray ? subHeads(tax, itc) : tax;
        const onRates = stray ? new Map<number, number>() : taxRates;
        const gst = round2(on.igst + on.cgst + on.sgst);
        const fixed = round2(salesLines.filter((l) => l.role === "sales" || l.role === "sales_export").reduce((s, l) => s + l.amt, 0));
        let taken = 0;
        if (Math.abs(gst) < 0.5) taken = decided?.treat && decided.treat !== "leave" ? sum : 0;
        else {
          const fit = linesTaxed(fixed, ifGst, on, onRates);
          const implied = impliedValue(on, onRates);
          const rest = implied === null ? 0 : round2(implied - fixed);
          if (fit) taken = round2(fit.take.reduce((s, i) => s + ifGst[i], 0));
          // One line for both parts: the value the tax is on, from its rate
          else if (rest * sum > 0 && Math.abs(rest) < Math.abs(sum)) {
            taken = rest;
            flags.push(`Scheme / discount of ${Math.abs(sum).toFixed(2)}: GST is on ${Math.abs(rest).toFixed(2)} only (worked out from the tax)`);
          } else taken = sum;
        }
        noGst = round2(sum - taken);
        const only = onRates.size === 1 ? [...onRates.keys()][0] : undefined;
        if (Math.abs(taken) >= 0.01) salesLines.push({ role: "sales", rate: only, amt: taken });
      }
      const gstin = v.pg || (v.party ? ledgerGstin.get(v.party.toLowerCase()) : undefined);
      const journal = !INVOICE_BASES.has(base) && (anyGst || Math.abs(totalTax(tax)) >= 0.01);
      const out: ClassifiedVoucher = { src, idx, d: v.d, m: v.d.slice(0, 7), vt: v.vt, base, no: v.no, ref: v.ref, party: v.party, gstin, kind: "other", flags, key, journal, ...(viaSales && { viaSales }), ...(Math.abs(noGst) >= 0.01 && { noGst }), decided };
      if (notPosted && decided?.treat !== "leave") {
        leftOut.notPosted++;
        out.kind = "notposted";
        if (salesLines.length || hasTax(tax) || hasTax(itc) || hasTax(rcm)) vouchers.push(out);
        return;
      }
      if (transfer && decided?.treat !== "include") {
        leftOut.transfers++;
        out.kind = "transfer";
        vouchers.push(out);
        return;
      }
      // Only GST ledgers against each other, or against bank / cash (all
      // other lines not for GST): a set-off or a payment of tax, not a supply
      // or a credit. Left out unless staff take it.
      const gstLines = Math.abs(totalTax(tax)) >= 0.01 || Math.abs(totalTax(itc)) >= 0.01 || Math.abs(totalTax(rcm)) >= 0.01;
      const setoff = !salesLines.length && businessLines === 0 && gstLines && !INVOICE_BASES.has(base) && (totalTax(tax) < 0 || totalTax(rcm) < 0 || (totalTax(itc) < 0 && Math.abs(totalTax(tax)) >= 0.01));
      if (decided?.treat === "leave" || (setoff && decided?.treat !== "include" && decided?.treat !== "sales" && decided?.treat !== "note")) {
        if (decided?.treat === "leave") leftOut.byStaff++;
        else leftOut.setoffs++;
        out.kind = decided?.treat === "leave" ? "left" : "setoff";
        vouchers.push(out);
        return;
      }
      // RCM through a clearing ledger and the ordinary tax ledgers. Where the
      // RCM ledgers have it too, it would be counted twice (once in the output
      // tax and ITC, once as RCM): left out. Else it is the RCM itself
      const outTax = totalTax(tax);
      const inTax = totalTax(itc);
      if (!INVOICE_BASES.has(base) && !salesLines.length && businessLines === 0 && !hasTax(rcm) && outTax >= 0 && inTax >= 0 && outTax + inTax >= 0.01 && (decided?.treat === "rcm" || throughRcmClearing(v.l, outTax + inTax, map))) {
        out.viaRcm = true;
        if (!decided?.treat || decided.treat === "rcm") {
          const takeOut = outTax >= 0.01 && (decided?.treat === "rcm" || !rcmBooked);
          const takeIn = inTax >= 0.01 && (decided?.treat === "rcm" || !rcmItcBooked);
          const month = takeOut || takeIn ? (months[out.m] ??= {}) : {};
          if (takeOut) {
            out.rcm = { ...tax };
            month.rcmOut = addHeads(month.rcmOut, out.rcm);
            flags.push("RCM in the ordinary output tax ledgers: taken as RCM. Taxable value not found");
          }
          if (takeIn) {
            out.rcmIn = { ...itc };
            month.rcmIn = addHeads(month.rcmIn, out.rcmIn);
          }
          if (Math.abs(tax.cgst - tax.sgst) >= 1 || Math.abs(itc.cgst - itc.sgst) >= 1) flags.push("CGST and SGST are not equal: check the entry");
          if (takeOut || takeIn) out.kind = "rcm";
          else {
            out.kind = "rcmtwice";
            out.twice = outTax >= 0.01 ? { ...tax } : { ...itc };
            leftOut.rcmTwice++;
          }
          vouchers.push(out);
          return;
        }
      }
      // A journal with output tax but no sale, or input tax with no purchase,
      // expense or party: an old balance or set-off being closed, a matching
      // entry, RCM between the tax ledgers. Held until staff take it or leave
      // it out
      if (!decided?.treat && !INVOICE_BASES.has(base) && !salesLines.length && !hasTax(rcm) && gstLines && !taxExplained(v.l, inTax < 0 ? inTax : Math.max(outTax, inTax), map, parties, file)) {
        leftOut.held++;
        out.kind = "held";
        out.held = Math.abs(outTax) >= 0.01 ? { ...tax } : { ...itc };
        out.heldAs = Math.abs(outTax) >= 0.01 ? "output" : inTax < 0 ? "reversal" : "itc";
        vouchers.push(out);
        return;
      }
      const other = stateCode(v.pos, gstin);
      const intra = other ? other === ownState : null;
      // A purchase: only the supplier's GSTIN tells the supplier's state. The
      // voucher's place of supply is the buyer's own (IGST on a bank's charges)
      const supplier = stateCode(undefined, gstin);
      const intraItc = supplier ? supplier === ownState : null;
      // Tax posted to the other side's ledger: SGST of a purchase debited to
      // Output SGST, CGST of a sale credited to Input CGST. The line goes the
      // same way as the purchase (or the sale). Not for customers' credit notes
      // on an expense ledger, nor output tax credited against ITC (RCM)
      const salesValue = round2(salesLines.reduce((s, l) => s + l.amt, 0));
      const customer = !!v.party && parties.get(v.party.toLowerCase()) === "sales";
      const sameWay = (value: number, h: Heads, sign: 1 | -1) => hasTax(h) && [h.igst, h.cgst, h.sgst].every((x) => x * value * sign >= 0);
      let wrongSide: "sales" | "itc" | null = null;
      if (!hasTax(rcm) && !asReturn && !decided?.treat) {
        // A round-off mapped as an expense doesn't make a sale a purchase
        if (salesLines.length && Math.abs(purchaseValue) <= Math.max(1, Math.abs(salesValue) * 0.01) && Math.abs(salesValue) >= 0.01 && sameWay(salesValue, itc, -1)) wrongSide = "sales";
        else if (!salesLines.length && !customer && base !== "Credit Note" && Math.abs(purchaseValue) >= 0.01 && sameWay(purchaseValue, tax, -1)) wrongSide = "itc";
      }
      const moved = decided?.move && !hasTax(rcm) ? decided.move : null;
      const merged = (to: "sales" | "itc"): Heads => (to === "sales" ? subHeads(tax, itc) : subHeads(itc, tax));
      if (moved === "sales") {
        Object.assign(tax, merged("sales"));
        Object.assign(itc, ZERO);
        taxRates.clear();
      } else if (moved === "itc") {
        Object.assign(itc, merged("itc"));
        Object.assign(tax, ZERO);
        taxRates.clear();
      }
      // A correction saved before the sides were kept apart is used where the
      // voucher has tax on one side only. Not used, and asked again: on both
      // sides (it went to both), and IGST made CGST + SGST on a purchase whose
      // supplier's state isn't known
      const old = decided?.fix && !decided.sides && !moved ? decided.fix : undefined;
      const oldUnsure = !!old && (!!wrongSide || (hasTax(tax) && hasTax(itc)) || (hasTax(itc) && intraItc === null && Math.abs(itc.igst) >= 1 && Math.abs(itc.cgst) < 0.01 && Math.abs(itc.sgst) < 0.01 && !old.igst));
      if (oldUnsure) out.decided = { ...decided!, fix: undefined };
      if (oldUnsure) flags.push("The correction accepted earlier is no longer used (it was wrong for this kind of entry): check the tax");
      const fixOf = (s: "sales" | "itc"): TaxHeadsFix | "keep" | undefined => decided?.sides?.[s] ?? (old && !oldUnsure ? old : decided?.rejected ? "keep" : undefined);
      const askMove = wrongSide && !moved && !fixOf("sales") && !fixOf("itc") ? wrongSide : null;
      const suggest = (s: "sales" | "itc", issue: string, now: TaxHeadsFix, proposed: TaxHeadsFix, move?: boolean) => suggestions.push({ key, src, idx, d: v.d, vt: v.vt, no: v.no, party: v.party, gstin, side: s, issue, now, proposed, ...(move && { move }) });
      if (askMove) {
        // Shown as the note's own (positive) amounts for a note
        const note = askMove === "sales" && (base === "Credit Note" || base === "Debit Note" || salesValue < 0);
        const whole = merged(askMove);
        const all = headsOf(note ? neg(whole) : whole);
        const wrong = askMove === "sales" ? itc : tax;
        const heads = (["igst", "cgst", "sgst"] as const).filter((h) => Math.abs(wrong[h]) >= 0.01).map((h) => h.toUpperCase()).join(" and ");
        const more = headsFix(all, askMove === "sales" ? intra : intraItc);
        const now = askMove === "sales" ? (note ? neg(tax) : tax) : itc;
        suggest(askMove, `${heads} posted to the ${askMove === "sales" ? "input tax ledger on a sale: should be output tax" : "output tax ledger on a purchase: should be ITC"}${more ? `; ${more.issue}` : ""}`, headsOf(now), more?.proposed ?? all, true);
      }
      const month = (months[out.m] ??= {});
      const rt = (rates[out.m] ??= {});
      const hasSales = salesLines.length > 0 || Math.abs(totalTax(tax)) >= 0.5;
      if (hasSales) {
        const total = salesValue;
        const isNote = decided?.treat === "note" ? true : decided?.treat === "sales" ? false : base === "Credit Note" || base === "Debit Note" || total < 0 || (total === 0 && totalTax(tax) < 0);
        const signLines = isNote ? salesLines.map((l) => ({ ...l, amt: -l.amt })) : salesLines;
        let signedTax = isNote ? neg(tax) : tax;
        // CGST / SGST / IGST: a correction staff accepted, else a suggestion
        const exportOnly = salesLines.length > 0 && salesLines.every((l) => l.role === "sales_export");
        const mine = fixOf("sales");
        const corrected = !!mine && mine !== "keep";
        if (corrected) signedTax = { ...signedTax, ...mine };
        else if (!exportOnly && !mine && !askMove) {
          const fix = headsFix(signedTax, intra);
          if (fix) suggest("sales", fix.issue, headsOf(signedTax), fix.proposed);
        }
        const fixedRates = corrected ? new Map<number, number>() : new Map([...taxRates].map(([r, t]) => [r, isNote ? -t : t]));
        const { rates: split, flags: f } = splitByRate(signLines, signedTax, fixedRates);
        flags.push(...f);
        out.kind = isNote ? "note" : "sales";
        out.rates = split;
        for (const [rk, h] of Object.entries(split)) {
          const cell = rt[rk] ?? { sales: { ...ZERO }, notes: { ...ZERO } };
          if (isNote) cell.notes = addHeads(cell.notes, h);
          else cell.sales = addHeads(cell.sales, h);
          rt[rk] = cell;
          const exemptLike = rk === "exempt" || rk === "nil" || rk === "nongst";
          if (exemptLike) month.exempt = round2((month.exempt ?? 0) + (isNote ? -h.taxable : h.taxable));
          else if (isNote) month.notes = addHeads(month.notes, h);
          else month.sales = addHeads(month.sales, h);
        }
        // HSN from stock items sold
        if (!isNote && v.i?.length) {
          for (const [item, amt, qty] of v.i) {
            const st = stock.get(item.toLowerCase());
            if (!st?.hsn) continue;
            const hk = `${st.hsn}|${st.rate ? rateKey(st.rate) : "?"}`;
            const was = hsnMap.get(hk) ?? { hsn: st.hsn, rate: st.rate ? rateKey(st.rate) : "?", taxable: 0, qty: 0 };
            was.taxable = round2(was.taxable + Math.abs(amt));
            was.qty = round2(was.qty + Math.abs(qty));
            hsnMap.set(hk, was);
          }
        }
      }
      // RCM output (the liability, with its taxable value) and RCM input
      // (the ITC on it) apart: an RCM voucher often books the input tax in
      // the same voucher; that is ITC on RCM, not ITC on purchases
      const isRcm = Math.abs(totalTax(rcm)) >= 0.01;
      if (isRcm) {
        let taxable = 0;
        if (Math.abs(purchaseValue) >= 0.01) taxable = purchaseValue;
        else if (rcmRates.size && !rcmNoRate) taxable = round2([...rcmRates].reduce((s, [r, t]) => s + (t * 100) / r, 0));
        else flags.push("RCM: taxable value not found (no purchase / expense line in the voucher, and no rate on the RCM ledgers)");
        out.rcm = { ...rcm, taxable };
        month.rcmOut = addHeads(month.rcmOut, out.rcm);
        if (!hasSales) out.kind = "rcm";
        if (Math.abs(totalTax(itc)) >= 0.01) {
          out.rcmIn = { ...itc, taxable: 0 };
          month.rcmIn = addHeads(month.rcmIn, out.rcmIn);
        }
      }
      if (!isRcm && Math.abs(totalTax(itc)) >= 0.01) {
        let itcNow = itc;
        const mine = fixOf("itc");
        if (mine && mine !== "keep") itcNow = { ...itc, ...mine };
        else if (!mine && !askMove) {
          // ITC reversed or reduced: only CGST and SGST not being equal is
          // asked (a reversal posted to CGST alone); it follows the ITC it
          // reverses, so IGST or CGST + SGST is not told by the party
          const less = totalTax(itc) < 0;
          const fix = headsFix(itc, less ? null : intraItc);
          if (fix) suggest("itc", `${less ? "ITC reversed / reduced: " : ""}${fix.issue}`, headsOf(itc), fix.proposed);
        }
        out.itc = itcNow;
        out.itcType = blocked ? "blocked" : cg ? "cg" : services ? "is" : "ip";
        if (blocked) flags.push("ITC booked on an expense blocked under 17(5)");
        month.itc = addHeads(month.itc, itcNow);
        itcByType[out.itcType] = addHeads(itcByType[out.itcType], itcNow);
        // A credit to input tax in a journal or other voucher: ITC reversed.
        // In a purchase, debit or credit note (a purchase return, a
        // supplier's credit note) it is the ITC reduced, not a reversal
        if (totalTax(itcNow) < 0 && !INVOICE_BASES.has(base)) {
          out.reversal = neg(itcNow);
          month.itcReversed = addHeads(month.itcReversed, out.reversal);
        }
        if (!hasSales && out.kind === "other") out.kind = "purchase";
      }
      // Party of the firm's own PAN: a branch in another state. This very GSTIN
      // on a sale is a wrong entry (it would go to GSTR-1 as B2B to itself)
      const samePan = !!gstin && gstin.slice(2, 12) === job.gstin.slice(2, 12);
      if (samePan && gstin === job.gstin && out.rates) flags.push("The party's GSTIN is this firm's own GSTIN: correct the party in Tally (and GSTR-1)");
      if ((samePan && gstin !== job.gstin) || (v.party && branches.has(v.party.toLowerCase()))) {
        if (out.rates) branch.sales = addHeads(branch.sales, ...Object.values(out.rates).map((h) => (out.kind === "note" ? neg(h) : h)));
        if (out.itc) branch.itc = addHeads(branch.itc, out.itc);
      }
      if (out.noGst) {
        leftOut.noGst++;
        if (out.kind === "other") out.kind = "nogst";
      }
      if (out.kind !== "other" || anyGst || flags.length) vouchers.push(out);
    });
  });

  return {
    vouchers,
    months,
    rates,
    itcByType,
    unmapped: [...unmapped.values()].sort((a, b) => b.amount - a.amount),
    leftOut,
    suggestions,
    hsn: [...hsnMap.values()].sort((a, b) => a.hsn.localeCompare(b.hsn)),
    bothSides,
    localInOne,
    partGst,
    stateDoubts,
    notPlaced: unplaced,
    ignored,
    branch,
  };
}

// ── Books against the returns, invoice by invoice ──

export interface MatchLine {
  key: string;
  side: "books" | "returns" | "both";
  gstin: string;
  name: string;
  no: string;
  date: string;
  books: Heads | null;
  returns: Heads | null;
  diff: Heads | null;
  why: string;
}

const signedBooks = (v: ClassifiedVoucher): Heads => {
  const h = addHeads(...Object.values(v.rates ?? {}));
  return v.kind === "note" ? neg(h) : h;
};
const near = (a: Heads, b: Heads, withTaxable = true) => (!withTaxable || Math.abs(a.taxable - b.taxable) < 1.5) && Math.abs(a.igst - b.igst) < 1.5 && Math.abs(a.cgst - b.cgst) < 1.5 && Math.abs(a.sgst - b.sgst) < 1.5 && Math.abs(a.cess - b.cess) < 1.5;

function whyDiffers(b: Heads, r: Heads) {
  if (Math.abs(b.igst) >= 1 && Math.abs(r.igst) < 1 && Math.abs(r.cgst) >= 1) return "IGST in the books, CGST + SGST in the return";
  if (Math.abs(r.igst) >= 1 && Math.abs(b.igst) < 1 && Math.abs(b.cgst) >= 1) return "CGST + SGST in the books, IGST in the return";
  if (Math.abs(b.taxable - r.taxable) >= 1.5 && Math.abs(totalTax(b) - totalTax(r)) < 1.5) return "Taxable value differs";
  return "Amounts differ";
}

// B2B sales and notes of the books with GSTR-1 (as corrected)
export function matchSales(books: BooksResult, docs: SalesDoc[]): MatchLine[] {
  const returns = new Map<string, SalesDoc>();
  for (const d of docs) if (d.g && (d.s === "b2b" || d.s === "cdnr")) returns.set(`${d.g}|${docNo(d.n)}`, d);
  const used = new Set<string>();
  const out: MatchLine[] = [];
  for (const v of books.vouchers) {
    if ((v.kind !== "sales" && v.kind !== "note") || !v.gstin) continue;
    const keys = [`${v.gstin}|${docNo(v.no)}`, v.ref ? `${v.gstin}|${docNo(v.ref)}` : null].filter((k): k is string => !!k);
    const key = keys.find((k) => returns.has(k) && !used.has(k));
    const b = signedBooks(v);
    if (!key) {
      out.push({ key: `s|${keys[0]}`, side: "books", gstin: v.gstin, name: v.party ?? "", no: v.no, date: v.d, books: b, returns: null, diff: b, why: "In the books, not in GSTR-1" });
      continue;
    }
    used.add(key);
    const r = returns.get(key)!;
    if (!near(b, r.h)) out.push({ key: `s|${key}`, side: "both", gstin: v.gstin, name: v.party ?? "", no: v.no, date: v.d, books: b, returns: r.h, diff: subHeads(b, r.h), why: whyDiffers(b, r.h) });
  }
  for (const [key, r] of returns) {
    if (used.has(key)) continue;
    out.push({ key: `s|${key}`, side: "returns", gstin: r.g!, name: "", no: r.n, date: r.d, books: null, returns: r.h, diff: neg(r.h), why: r.t ? "Note in GSTR-1, not in the books" : "In GSTR-1, not in the books" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// ITC of the books (other than RCM) with the year's GSTR-2B, bill by bill
// (the supplier's bill number is the voucher's reference, or its number)
export function matchPurchases(books: BooksResult, docs: PurchaseDoc[]): MatchLine[] {
  const twoB = new Map<string, PurchaseDoc>();
  for (const d of docs) if (d.t !== "impg" && d.t !== "isd" && !d.rc) twoB.set(`${d.g}|${docNo(d.n)}`, d);
  const used = new Set<string>();
  const out: MatchLine[] = [];
  for (const v of books.vouchers) {
    if (!v.itc || !v.gstin) continue;
    const keys = [v.ref ? `${v.gstin}|${docNo(v.ref)}` : null, `${v.gstin}|${docNo(v.no)}`].filter((k): k is string => !!k);
    const key = keys.find((k) => twoB.has(k) && !used.has(k));
    if (!key) {
      out.push({ key: `p|${keys[0]}`, side: "books", gstin: v.gstin, name: v.party ?? "", no: v.ref || v.no, date: v.d, books: v.itc, returns: null, diff: v.itc, why: "ITC in the books, bill not in GSTR-2B" });
      continue;
    }
    used.add(key);
    const r = twoB.get(key)!;
    const rItc = { ...r.h, taxable: 0 };
    if (!near({ ...v.itc, taxable: 0 }, rItc, false)) out.push({ key: `p|${key}`, side: "both", gstin: v.gstin, name: v.party || r.nm, no: r.n, date: v.d, books: v.itc, returns: rItc, diff: subHeads({ ...v.itc, taxable: 0 }, rItc), why: whyDiffers(v.itc, rItc) });
  }
  for (const [key, r] of twoB) {
    if (used.has(key) || !r.av) continue;
    out.push({ key: `p|${key}`, side: "returns", gstin: r.g, name: r.nm, no: r.n, date: r.d, books: null, returns: { ...r.h, taxable: 0 }, diff: neg({ ...r.h, taxable: 0 }), why: "In GSTR-2B, ITC not in the books" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// GSTR-9 6B split (docs/GSTR9.md §8): the books' capital goods and input
// services ITC, taken only for bills found in the year's GSTR-2B (April to
// March, not reverse charge, imports or ISD); 6B inputs is the balance of
// the ITC availed. Bills not in those 2Bs are kept apart for staff to see.
// A capital-goods or input-services bill of the books, and where it is in
// the 2Bs: this year's (April to March: goes to 6B), next year's (April to
// October next year: 8C / 13 through the Next year tab ticks), or none
export interface Bill6b {
  k: string;
  no: string;
  party?: string;
  g?: string;
  d: string;
  t: "cg" | "is";
  h: Heads;
  in2b: "year" | "next" | "none";
  // The 2B month it is in, and its key in that 2B (for the Next year ticks)
  m?: string;
  nk?: string;
}
export interface Itc6bSplit {
  cg: Heads;
  is: Heads;
  bills: { cg: number; is: number };
  notIn2b: { cg: Heads; is: Heads; count: number };
  list: Bill6b[];
}
export function itc6bSplit(books: BooksResult, docs: PurchaseDoc[], fy: number): Itc6bSplit {
  const yearFrom = `${fy}-04`;
  const yearTo = `${fy + 1}-03`;
  const nextTo = `${fy + 1}-10`;
  const year = new Map<string, PurchaseDoc>();
  const next = new Map<string, PurchaseDoc>();
  for (const d of docs) {
    if (d.t === "impg" || d.t === "isd" || d.rc) continue;
    const key = `${d.g}|${docNo(d.n)}`;
    if (d.m >= yearFrom && d.m <= yearTo) year.set(key, d);
    else if (d.m > yearTo && d.m <= nextTo && !next.has(key)) next.set(key, d);
  }
  const out: Itc6bSplit = { cg: { ...ZERO }, is: { ...ZERO }, bills: { cg: 0, is: 0 }, notIn2b: { cg: { ...ZERO }, is: { ...ZERO }, count: 0 }, list: [] };
  for (const v of books.vouchers) {
    if (!v.itc || (v.itcType !== "cg" && v.itcType !== "is")) continue;
    const keys = v.gstin ? [v.ref ? `${v.gstin}|${docNo(v.ref)}` : null, `${v.gstin}|${docNo(v.no)}`].filter((k): k is string => !!k) : [];
    const itc = { ...v.itc, taxable: 0 };
    const inYear = keys.map((k) => year.get(k)).find(Boolean);
    const inNext = inYear ? undefined : keys.map((k) => next.get(k)).find(Boolean);
    const bill: Bill6b = { k: v.key, no: v.ref || v.no, party: v.party, g: v.gstin, d: v.d, t: v.itcType, h: itc, in2b: inYear ? "year" : inNext ? "next" : "none" };
    const doc = inYear ?? inNext;
    if (doc) {
      bill.m = doc.m;
      bill.nk = purchaseKey(doc);
    }
    out.list.push(bill);
    if (inYear) {
      out[v.itcType] = addHeads(out[v.itcType], itc);
      out.bills[v.itcType]++;
    } else {
      out.notIn2b[v.itcType] = addHeads(out.notIn2b[v.itcType], itc);
      out.notIn2b.count++;
    }
  }
  out.list.sort((x, y) => x.d.localeCompare(y.d) || x.no.localeCompare(y.no));
  return out;
}

export const ISSUE_REASONS = [
  "Timing: in next year's return",
  "Timing: in previous year's return",
  "Not entered in the books",
  "Not in the return",
  "Wrong GSTIN",
  "Wrong rate / tax head",
  "Wrong invoice number or date",
  "Amended later",
  "Ineligible / blocked ITC",
  "Accepted as it is",
  "Other",
];

export { isTaxedKey, TAX_RATES };
