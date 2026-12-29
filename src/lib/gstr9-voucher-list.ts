import type { ClassifiedVoucher, TallyVoucher } from "@/lib/gstr9-books";
import { bookBills, type BookLine } from "@/lib/gstr9-books-excel";
import { addHeads, type Heads } from "@/lib/gst-read/types";

// The books bill by bill on the Books from Tally tab (docs/GSTR9.md §7.5):
// sales, credit / debit notes and purchases apart, and the search over them.

export type VoucherSide = "sales" | "notes" | "purchases" | "other";

// A voucher with both a sale and ITC or RCM is on both sides, each with its
// own amounts; set-offs and entries in no figure are on neither ("other")
export function sidesOf(v: ClassifiedVoucher): VoucherSide[] {
  const out: VoucherSide[] = [];
  if (v.kind === "note") out.push("notes");
  else if (v.rates || v.kind === "sales") out.push("sales");
  if (v.itc || v.rcm || v.rcmIn) out.push("purchases");
  return out.length ? out : ["other"];
}

// Whether a voucher can be ticked on a side: a sale or a note, to keep it out
// of GST; on the last list, one staff left out, to take it back. Not one that
// has ITC or RCM too: leaving it out would take those away with the sale
export function canLeave(v: ClassifiedVoucher, side: VoucherSide): boolean {
  if (side === "notes") return true;
  if (side === "sales") return !v.itc && !v.rcm && !v.rcmIn;
  return side === "other" && v.kind === "left";
}

export const SIDE_LINES: Record<VoucherSide, BookLine[]> = { sales: ["sales", "exempt"], notes: ["notes", "exempt"], purchases: ["itc", "rcmOut", "rcmIn"], other: [] };

// The vouchers' totals by line, as the period's row adds them up
export function lineTotals(vouchers: ClassifiedVoucher[], side: VoucherSide): { line: BookLine; h: Heads; count: number }[] {
  const bills = bookBills({ vouchers });
  return SIDE_LINES[side]
    .map((line) => {
      const list = bills.filter((b) => b.line === line);
      return { line, h: addHeads(...list.map((b) => b.h)), count: list.length };
    })
    .filter((t) => t.count > 0);
}

export interface VoucherIndex {
  text: string;
  // Every amount in the voucher, without its sign
  amounts: number[];
}

// What a voucher is found by: its number, bill number, party, GSTIN, type,
// date, narration, ledgers, stock items and amounts
export function indexVoucher(v: ClassifiedVoucher, raw?: TallyVoucher): VoucherIndex {
  const [y, m, d] = v.d.split("-");
  const heads = [...Object.values(v.rates ?? {}), v.itc, v.rcm, v.rcmIn].filter((h): h is Heads => !!h);
  if (v.rates) heads.push(addHeads(...Object.values(v.rates)));
  return {
    text: [v.no, v.ref, v.party, v.gstin, v.vt, `${d}-${m}-${y}`, `${d}/${m}/${y}`, raw?.nar, ...(raw?.l ?? []).map(([n]) => n), ...(raw?.i ?? []).map(([n]) => n), ...v.flags]
      .filter(Boolean)
      .join("\n")
      .toLowerCase(),
    amounts: [...heads.flatMap((h) => Object.values(h)), ...(raw?.l ?? []).map(([, a]) => a), ...(raw?.i ?? []).map(([, a]) => a)].map(Math.abs).filter((n) => n >= 0.01),
  };
}

// Every word must be found. A number is also looked for in the amounts:
// "1,18,000" finds 1,18,000.00 to 1,18,000.99, "1180.50" that amount only
export function voucherSearch(query: string): (x: VoucherIndex) => boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const tests = words.map((word) => {
    const plain = word.replace(/^₹/, "").replace(/,/g, "");
    const amount = /^\d+(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
    const whole = !plain.includes(".");
    return (x: VoucherIndex) => x.text.includes(word) || (amount !== null && x.amounts.some((n) => (whole ? Math.floor(n + 0.001) === amount : Math.abs(n - amount) < 0.005)));
  });
  return (x) => tests.every((t) => t(x));
}
