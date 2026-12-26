import type { FiledBill } from "@/lib/gst-read/detail";
import { addHeads, type Heads, isNil, subHeads, ZERO } from "@/lib/gst-read/types";
import type { PeriodResult } from "@/lib/gst-read/working";

// The bills behind a period's (or the year's) GSTR-1 + 1A figure: sales,
// debit notes, credit notes and amendments as filed, with what the saved files
// don't give bill by bill, so the list always adds up to the figure clicked
// (docs/GSTR9.md §7.8)

export interface BillSection {
  key: FiledBill["k"];
  label: string;
  // Credit notes are taken off
  sign: 1 | -1;
  bills: FiledBill[];
  total: Heads;
}
export interface BillGap {
  label: string;
  why: string;
  h: Heads;
}
export interface BillList {
  sections: BillSection[];
  // In the figure but in no bill read (or the other way: negative)
  gaps: BillGap[];
  // The figure itself: net_after_1a
  net: Heads;
}

const SECTIONS: { key: FiledBill["k"]; label: string; sign: 1 | -1 }[] = [
  { key: "sale", label: "Sales", sign: 1 },
  { key: "dn", label: "Debit notes", sign: 1 },
  { key: "cn", label: "Credit notes", sign: -1 },
  { key: "amend", label: "Amendments (change made)", sign: 1 },
];

export function billList(all: FiledBill[], periods: PeriodResult[]): BillList {
  const known = periods.filter((p) => p.rows.net_after_1a);
  const months = new Set(known.flatMap((p) => p.months));
  const bills = all.filter((b) => months.has(b.m)).sort((a, b) => a.m.localeCompare(b.m) || a.d.localeCompare(b.d) || (a.n ?? "").localeCompare(b.n ?? "", undefined, { numeric: true }));
  const sum = (list: FiledBill[]) => addHeads(...list.map((b) => b.h));
  const sections = SECTIONS.map((s) => {
    const list = bills.filter((b) => b.k === s.key);
    return { ...s, bills: list, total: sum(list) };
  }).filter((s) => s.bills.length);

  const gaps: BillGap[] = [];
  for (const form of ["g1", "a"] as const) {
    const name = form === "a" ? "GSTR-1A" : "GSTR-1";
    const own = bills.filter((b) => (b.f === "1A") === (form === "a"));
    const of = (k: FiledBill["k"]) => sum(own.filter((b) => b.k === k));
    const row = (...keys: string[]) => addHeads(...known.flatMap((p) => keys.map((k) => p.rows[`${form}_${k}` as keyof typeof p.rows])));
    const gap = (label: string, h: Heads, none: boolean, why: string) => {
      if (!isNil(h, 0.01)) gaps.push({ label: `${name}: ${label}`, why: none || form === "a" ? why : "The bills read do not add up to the return's figure: press Read everything again, or check that every file of the month is saved", h });
    };
    const pdfOnly = form === "a" ? "Known only from the GSTR-1A PDF, which has totals. The portal's GSTR-1A zip gives its B2B bills and notes, not B2C or exempt: save it if it is not saved" : "Only the PDF is saved, which has totals: save the month's GSTR-1 JSON";
    gap("sales", subHeads(row("b2b", "b2c", "exp", "free"), of("sale")), !own.some((b) => b.k === "sale"), pdfOnly);
    // The PDF nets debit and credit notes, so they are compared together
    gap("debit notes less credit notes", subHeads(subHeads(row("dn"), row("cn")), subHeads(of("dn"), of("cn"))), !own.some((b) => b.k === "cn" || b.k === "dn"), pdfOnly);
    const amended = own.filter((b) => b.k === "amend");
    gap(
      "amendments",
      subHeads(row("amend"), sum(amended)),
      !amended.length || amended.some((b) => !b.h) || isNil(row("amend"), 0.01),
      isNil(row("amend"), 0.01)
        ? `The ${name} PDF, which gives the net change, is not saved or shows none: the change of the amended bills is not in the figure`
        : amended.some((b) => !b.h)
          ? "The original of some amended bills is not in a return read, so their change is known only in total from the PDF"
          : pdfOnly
    );
    gap("advances received less adjusted", row("adv"), true, "Advances are declared in total, not bill by bill");
  }
  return { sections, gaps, net: known.length ? addHeads(...known.map((p) => p.rows.net_after_1a)) : { ...ZERO } };
}
