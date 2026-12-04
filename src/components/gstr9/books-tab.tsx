"use client";

import { Fragment } from "react";
import type { Heads } from "@/lib/gst-read/types";
import { monthLabel } from "@/lib/gst-read/working";
import type { BookMonth, BooksYear, Comparison, WorkingState } from "@/lib/gstr9-working";
import { cn } from "@/lib/utils";
import { AmountInput, money } from "./cells";

// Books typed month by month (docs/GSTR9.md §7): the firm's BOOKS sheets.
// Each group is a set of heads; tax-only groups have no taxable value.

type HeadKey = keyof Heads;
interface Group {
  key: Exclude<keyof BookMonth, "exempt">;
  label: string;
  heads: HeadKey[];
}

const GROUPS: Group[] = [
  { key: "sales", label: "Sales (before credit notes)", heads: ["taxable", "igst", "cgst", "sgst", "cess"] },
  { key: "notes", label: "Credit notes less debit notes", heads: ["taxable", "igst", "cgst", "sgst", "cess"] },
  { key: "itc", label: "ITC booked (other than RCM)", heads: ["igst", "cgst", "sgst", "cess"] },
  { key: "rcm", label: "RCM tax paid", heads: ["igst", "cgst", "sgst", "cess"] },
];

const HEAD_LABEL: Record<HeadKey, string> = { taxable: "Taxable", igst: "IGST", cgst: "CGST", sgst: "SGST", cess: "Cess" };
const ZERO: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };

export function BooksTab({
  months,
  state,
  onChange,
  books,
  readOnly,
}: {
  months: string[];
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  books: BooksYear;
  readOnly: boolean;
}) {
  const setHead = (month: string, group: Group["key"], head: HeadKey, n: number | null) => {
    const b: BookMonth = { ...(state.books[month] ?? {}) };
    const h: Heads = { ...(b[group] ?? ZERO), [head]: n ?? 0 };
    if (Object.values(h).every((x) => x === 0)) delete b[group];
    else b[group] = h;
    setMonth(month, b);
  };
  const setExempt = (month: string, n: number | null) => {
    const b: BookMonth = { ...(state.books[month] ?? {}) };
    if (n) b.exempt = n;
    else delete b.exempt;
    setMonth(month, b);
  };
  const setMonth = (month: string, b: BookMonth) => {
    const next = { ...state.books };
    if (Object.keys(b).length) next[month] = b;
    else delete next[month];
    onChange({ ...state, books: next });
  };

  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Type the books month by month (sales and credit notes with their tax, exempt sales, ITC and RCM). Totals and differences with the returns update as you type.
      </p>
      <div className="overflow-x-auto rounded-md border">
        <table className="text-xs">
          <thead>
            <tr className="border-b bg-muted/50">
              <th rowSpan={2} className="sticky left-0 z-10 bg-muted px-2 py-1 text-left">
                Month
              </th>
              {GROUPS.map((g) => (
                <th key={g.key} colSpan={g.heads.length} className="border-l px-2 py-1 text-center">
                  {g.label}
                </th>
              ))}
              <th rowSpan={2} className="border-l px-2 py-1">
                Exempt / nil / non-GST
              </th>
            </tr>
            <tr className="border-b bg-muted/30 text-muted-foreground">
              {GROUPS.map((g) =>
                g.heads.map((h, i) => (
                  <th key={`${g.key}-${h}`} className={cn("px-1 py-1 font-medium", i === 0 && "border-l")}>
                    {HEAD_LABEL[h]}
                  </th>
                ))
              )}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const b = state.books[m];
              return (
                <tr key={m} className="border-b">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-background px-2 py-1 font-medium">{monthLabel(m)}</td>
                  {GROUPS.map((g) =>
                    g.heads.map((h, i) => (
                      <td key={`${g.key}-${h}`} className={cn("px-0.5 py-0.5", i === 0 && "border-l")}>
                        <AmountInput value={b?.[g.key]?.[h] || null} disabled={readOnly} onCommit={(n) => setHead(m, g.key, h, n)} />
                      </td>
                    ))
                  )}
                  <td className="border-l px-0.5 py-0.5">
                    <AmountInput value={b?.exempt || null} disabled={readOnly} onCommit={(n) => setExempt(m, n)} />
                  </td>
                </tr>
              );
            })}
            <tr className="bg-muted/40 font-semibold">
              <td className="sticky left-0 z-10 bg-muted px-2 py-1">Total</td>
              {GROUPS.map((g) =>
                g.heads.map((h, i) => (
                  <td key={`${g.key}-${h}`} className={cn("px-2 py-1 text-right tabular-nums", i === 0 && "border-l")}>
                    {money(books.total[g.key][h])}
                  </td>
                ))
              )}
              <td className="border-l px-2 py-1 text-right tabular-nums">{money(books.total.exempt)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

const COLS: HeadKey[] = ["taxable", "igst", "cgst", "sgst", "cess"];

export function DifferencesTab({ comparisons, periodNames }: { comparisons: Comparison[]; periodNames: string[] }) {
  return (
    <div className="space-y-4">
      {comparisons.map((c) => (
        <div key={c.title} className="overflow-x-auto rounded-md border">
          <div className="border-b bg-muted/50 px-3 py-2">
            <div className="text-sm font-semibold">{c.title}</div>
            <div className="text-xs text-muted-foreground">{c.note}. Blank: the file or the books for that month are not there yet.</div>
          </div>
          <table className="text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="sticky left-0 z-10 min-w-[14rem] bg-background px-2 py-1 text-left font-medium">Line</th>
                <th className="px-2 py-1 text-left font-medium">Head</th>
                {periodNames.map((p) => (
                  <th key={p} className="whitespace-nowrap px-2 py-1 text-right font-medium">
                    {p}
                  </th>
                ))}
                <th className="px-2 py-1 text-right font-medium">Year</th>
              </tr>
            </thead>
            <tbody>
              {c.lines.map((l) => (
                <Fragment key={l.key}>
                  {COLS.filter((h) => h === "taxable" || [l.total, ...l.values].some((v) => v && Math.abs(v[h]) >= 0.01)).map((h, i) => (
                    <tr key={h} className={cn(i === 0 && "border-t", l.difference && "bg-amber-50/60 dark:bg-amber-950/20")}>
                      <td className="sticky left-0 z-10 bg-inherit px-2 py-0.5 font-medium">{i === 0 ? l.label : ""}</td>
                      <td className="px-2 py-0.5 text-muted-foreground">{HEAD_LABEL[h]}</td>
                      {l.values.map((v, n) => (
                        <td key={n} className={cn("px-2 py-0.5 text-right tabular-nums", l.difference && v && Math.abs(v[h]) >= 1 && "font-semibold text-red-700 dark:text-red-400")}>
                          {v ? money(v[h]) : ""}
                        </td>
                      ))}
                      <td className={cn("px-2 py-0.5 text-right font-semibold tabular-nums", l.difference && l.total && Math.abs(l.total[h]) >= 1 && "text-red-700 dark:text-red-400")}>
                        {l.total ? money(l.total[h]) : ""}
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
