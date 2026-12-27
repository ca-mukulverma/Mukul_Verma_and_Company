import type { Heads } from "@/lib/gst-read/types";
import { rateLabel } from "@/lib/gstr9-rates";
import { ROLE_LABELS, type BooksResult, type ClassifiedVoucher, type Mapping, type TallyBooksFile } from "@/lib/gstr9-books";

// The books bill by bill for the GSTR-9 Excel (docs/GSTR9.md §10): the rows
// "Books by period" adds up, and every voucher behind them as entered in
// Tally, so the file holds the books even when Tally is not at hand.

export interface ExcelBooks {
  sources: { file: TallyBooksFile; mapping: Mapping | null }[];
  result: BooksResult;
}

type Cell = string | number | null;
// The line of "Books by period" a row is part of
export type BookLine = "sales" | "notes" | "exempt" | "itc" | "rcmOut" | "rcmIn";
export interface BookBill {
  line: BookLine;
  m: string;
  // As in the books' line (a credit note is positive in "notes")
  h: Heads;
  reversal?: boolean;
  v: ClassifiedVoucher;
  rates: string;
}

const EXEMPT = new Set(["exempt", "nil", "nongst"]);
const add = (a: Heads, b: Heads): Heads => {
  const r = (n: number) => Math.round(n * 100) / 100;
  return { taxable: r(a.taxable + b.taxable), igst: r(a.igst + b.igst), cgst: r(a.cgst + b.cgst), sgst: r(a.sgst + b.sgst), cess: r(a.cess + b.cess) };
};
const ZERO: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };

// Every bill as workOutBooks counted it in its month
export function bookBills(result: Pick<BooksResult, "vouchers">): BookBill[] {
  const out: BookBill[] = [];
  for (const v of [...result.vouchers].sort((a, b) => a.d.localeCompare(b.d) || a.no.localeCompare(b.no, undefined, { numeric: true }))) {
    const at = { m: v.m, v };
    const taxed = Object.entries(v.rates ?? {}).filter(([k]) => !EXEMPT.has(k));
    const free = Object.entries(v.rates ?? {}).filter(([k]) => EXEMPT.has(k));
    const names = (list: [string, Heads][]) => list.map(([k]) => rateLabel(k)).join(", ");
    if (taxed.length) out.push({ ...at, line: v.kind === "note" ? "notes" : "sales", h: taxed.reduce((a, [, h]) => add(a, h), ZERO), rates: names(taxed) });
    if (free.length) {
      const value = free.reduce((a, [, h]) => add(a, h), ZERO).taxable;
      out.push({ ...at, line: "exempt", h: { ...ZERO, taxable: v.kind === "note" ? -value : value }, rates: names(free) });
    }
    if (v.itc) out.push({ ...at, line: "itc", h: v.itc, reversal: !!v.reversal, rates: "" });
    if (v.rcm) out.push({ ...at, line: "rcmOut", h: v.rcm, rates: "" });
    if (v.rcmIn) out.push({ ...at, line: "rcmIn", h: v.rcmIn, rates: "" });
  }
  return out;
}

export const LINE_NAMES: Record<BookLine, string> = { sales: "Sales", notes: "Credit / debit note", exempt: "Exempt, nil, non-GST", itc: "ITC", rcmOut: "RCM liability", rcmIn: "ITC on RCM" };
export const ITC_TYPE: Record<string, string> = { ip: "Inputs", is: "Input services", cg: "Capital goods", blocked: "Blocked 17(5)" };
const TREATED: Record<ClassifiedVoucher["kind"], string> = {
  sales: "Sales",
  note: "Credit / debit note",
  purchase: "Purchase / ITC",
  rcm: "RCM",
  transfer: "Left out: branch transfer",
  setoff: "Left out: GST set-off / payment",
  notposted: "Left out: not posted to the ledgers in Tally",
  nogst: "Left out: scheme / discount without GST",
  held: "Held: input tax credited by journal, to confirm",
  rcmtwice: "Left out: RCM already in the RCM ledgers",
  left: "Left out by staff",
  other: "Not in any figure",
};
const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

// A number, not "Apr 2025": Excel would read that as a date when matching
export const monthNo = (m: string) => Number(m.replace("-", ""));

// Columns of the bill sheets: 1 line, 2 month, 12 reversal, 14 on the amounts
export const BILL_HEADS = ["Line", "Month (yyyymm)", "Date", "Voucher type", "Voucher no.", "Bill no. / reference", "Party", "GSTIN", "Company", "Rate / type", "To check", "Reversal", "Entry", "Taxable value", "IGST", "CGST", "SGST", "Cess"];
export const BILL_AMOUNT_FROM = 14;
// Notes are shown negative, so a sheet adds up to the net turnover
export const billSign = (line: BookLine): 1 | -1 => (line === "notes" ? -1 : 1);
export const billRow = (b: BookBill, books: ExcelBooks): Cell[] => {
  const s = billSign(b.line);
  const n = (x: number) => (x ? s * x : 0);
  return [
    LINE_NAMES[b.line],
    monthNo(b.m),
    day(b.v.d),
    b.v.vt,
    b.v.no,
    b.v.ref ?? "",
    b.v.party ?? "",
    b.v.gstin ?? "",
    books.sources[b.v.src]?.file.company ?? "",
    b.line === "itc" ? ITC_TYPE[b.v.itcType ?? ""] ?? "" : b.rates,
    b.v.flags.join("; "),
    b.reversal ? "Y" : "",
    "",
    n(b.h.taxable),
    n(b.h.igst),
    n(b.h.cgst),
    n(b.h.sgst),
    n(b.h.cess),
  ];
};

// Every voucher that touches GST ledgers as entered in Tally, ledger by
// ledger with its stock items; at: the row (from 0) each voucher starts on
export const ENTRY_HEADS = ["Date", "Voucher type", "Voucher no.", "Bill no. / reference", "Party", "GSTIN", "Place of supply", "Company", "Treated as", "Ledger / stock item", "Taken as", "Quantity", "Item value", "Debit", "Credit", "Narration"];
export const ENTRY_AMOUNT_FROM = 14;
export function entryRows(books: ExcelBooks, max: number): { rows: Cell[][]; at: Map<string, number>; cut: number } {
  const rows: Cell[][] = [];
  const at = new Map<string, number>();
  const roles = books.sources.map((s) => new Map(Object.entries(s.mapping?.ledgers ?? {}).map(([k, m]) => [k.toLowerCase(), ROLE_LABELS[m.role]])));
  let cut = 0;
  for (const c of [...books.result.vouchers].sort((a, b) => a.d.localeCompare(b.d) || a.src - b.src || a.idx - b.idx)) {
    const v = books.sources[c.src]?.file.vouchers[c.idx];
    if (!v) continue;
    if (rows.length + v.l.length + (v.i?.length ?? 0) > max) {
      cut++;
      continue;
    }
    at.set(`${c.src}|${c.idx}`, rows.length);
    const head = [day(v.d), v.vt, v.no, v.ref ?? "", v.party ?? "", c.gstin ?? "", v.pos ?? "", books.sources[c.src].file.company, TREATED[c.kind]];
    // Tally: a debit is negative
    for (const [ledger, amt] of v.l) rows.push([...head, ledger, roles[c.src].get(ledger.toLowerCase()) ?? "Not mapped", "", "", amt < 0 ? -amt : "", amt > 0 ? amt : "", v.nar ?? ""]);
    for (const [item, amt, qty] of v.i ?? []) rows.push([...head, item, "Stock item", Math.abs(qty), Math.abs(amt), "", "", v.nar ?? ""]);
  }
  return { rows, at, cut };
}
