import { COL9C_LABELS, COLS9C, reasonsOf, tables9c, type R9cState, type Result9c } from "@/lib/gstr9c";
import type { Heads } from "@/lib/gst-read/types";
import { monthLabel, type PeriodResult, type RowKey } from "@/lib/gst-read/working";
import type { Column, SheetData } from "@/lib/gst-excel";
import { fyLabel } from "@/lib/gstr9";
import { activeBookAdds, BOOK_ADD_LABELS, COL_LABELS, GSTR9_TABLES, keyLabel, withBookAdds, workPeriods, type BaseSection, type BookMonth, type Check, type Comparison, type RowResult, type WorkingState } from "@/lib/gstr9-working";
import type { Hsn17Line, RateRow } from "@/lib/gstr9-detail";
import { rateLabel } from "@/lib/gstr9-rates";

// The GSTR-9 working as an Excel workbook (docs/GSTR9.md §10): the firm's
// working sheets (returns month-wise, books, differences) and GSTR-9 in the
// portal's layout, table by table. Laid out here, written in the browser.

type Cell = string | number | null;

const HEAD_COLS: Column[] = [
  { header: "Taxable value", key: "taxable", type: "amount" },
  { header: "IGST", key: "igst", type: "amount" },
  { header: "CGST", key: "cgst", type: "amount" },
  { header: "SGST", key: "sgst", type: "amount" },
  { header: "Cess", key: "cess", type: "amount" },
];

const headCells = (h: Heads | null | undefined): Record<string, Cell> =>
  h ? { taxable: h.taxable, igst: h.igst, cgst: h.cgst, sgst: h.sgst, cess: h.cess } : {};

const periodName = (p: Pick<PeriodResult, "start" | "months" | "quarterly">) =>
  p.quarterly ? `${monthLabel(p.months[0])} – ${monthLabel(p.months[p.months.length - 1])}` : monthLabel(p.start);

const RETURN_LINES: [RowKey, string][] = [
  ["g1_b2b", "GSTR-1 B2B"],
  ["g1_b2c", "GSTR-1 B2C"],
  ["g1_exp", "GSTR-1 exports / SEZ"],
  ["g1_free", "GSTR-1 nil / exempt / non-GST"],
  ["g1_cn", "GSTR-1 credit notes"],
  ["g1_dn", "GSTR-1 debit notes"],
  ["g1_amend", "GSTR-1 amendments (net)"],
  ["g1_adv", "GSTR-1 advances (net)"],
  ["a_net", "GSTR-1A (net)"],
  ["net_after_1a", "Sales as per GSTR-1 + 1A"],
  ["g3_sales", "Sales as per GSTR-3B"],
  ["diff_sales", "Difference GSTR-1 – GSTR-3B"],
  ["rcm_out", "RCM output: liability (3B 3.1 d)"],
  ["rcm_in", "RCM input: ITC on RCM (3B 4A 2 + 4A 3)"],
  ["rcm_diff", "RCM output tax – RCM input"],
  ["itc_in", "ITC availed (3B 4A, other than RCM)"],
  ["itc_recl", "of which ITC reclaimed, reversed earlier (3B 4D(1))"],
  ["itc_rev", "ITC reversed (3B 4B)"],
  ["itc_net", "Net ITC (3B)"],
  ["itc_2b", "ITC as per GSTR-2B"],
];

export interface Gstr9ExcelInput {
  name: string;
  gstin: string;
  fy: number;
  periods: PeriodResult[];
  state: WorkingState;
  values: Map<string, RowResult>;
  comparisons: Comparison[];
  checks: Check[];
  // GSTR 9 WORKING, rate-wise and table 17 (when worked out)
  base?: BaseSection[];
  rates?: RateRow[];
  hsn?: Hsn17Line[];
  // GSTR-9C, when it is filed
  r9c?: { values: Map<string, Result9c>; state: R9cState } | null;
}

export function gstr9Sheets(input: Gstr9ExcelInput): SheetData[] {
  const { periods, values } = input;
  // The books with the figures added by hand in
  const state = withBookAdds(input.state);

  const summary: SheetData = {
    name: "Summary",
    columns: [
      { header: "Item", key: "item" },
      { header: "Value", key: "value" },
    ],
    rows: [
      { item: "Party", value: input.name },
      { item: "GSTIN", value: input.gstin },
      { item: "Financial year", value: fyLabel(input.fy) },
      { item: "Total turnover (5N)", value: values.get("5N")?.value.taxable ?? 0 },
      { item: "Total turnover with 10 and 11", value: values.get("TT")?.value.taxable ?? 0 },
      ...input.checks.map((c) => ({ item: c.level === "ok" ? "Check" : c.level === "error" ? "Problem" : "To look at", value: c.text })),
    ],
  };

  // Returns month-wise: one row per period and line
  const returns: SheetData = {
    name: "Returns month-wise",
    columns: [{ header: "Period", key: "period" }, { header: "Line", key: "line" }, ...HEAD_COLS],
    rows: periods.flatMap((p) =>
      RETURN_LINES.filter(([key]) => p.rows[key]).map(([key, label]) => ({ period: periodName(p), line: label, ...headCells(p.rows[key]) }))
    ),
  };

  const bookLines: [keyof BookMonth, string][] = [
    ["sales", "Sales"],
    ["notes", "Credit notes less debit notes"],
    ["itc", "ITC (other than RCM)"],
    ["rcmOut", "RCM output: liability (taxable value and tax)"],
    ["rcmIn", "RCM input: ITC on RCM"],
    ["itcReversed", "Of the ITC: reversed by journal"],
  ];
  const months = periods.flatMap((p) => p.months);
  const books: SheetData = {
    name: "Books",
    columns: [{ header: "Month", key: "month" }, { header: "Line", key: "line" }, ...HEAD_COLS],
    rows: months.flatMap((m) => {
      const b = state.books[m];
      if (!b) return [];
      const rows: Record<string, Cell>[] = bookLines
        .filter(([key]) => b[key])
        .map(([key, label]) => ({ month: monthLabel(m), line: label, ...headCells(b[key] as Heads) }));
      if (b.exempt) rows.push({ month: monthLabel(m), line: "Exempt, nil-rated and non-GST", taxable: b.exempt });
      return rows;
    }),
  };

  // The figures added to the books by hand, each with its reason
  const adds = activeBookAdds(state);
  const wp = workPeriods(periods);
  const added: SheetData | null = adds.length
    ? {
        name: "Added to books",
        columns: [{ header: "Period", key: "period" }, { header: "Line", key: "line" }, ...HEAD_COLS, { header: "Why added separately", key: "reason" }, { header: "Added by", key: "by" }],
        rows: adds.map((a) => ({ period: keyLabel(a.key, wp), line: BOOK_ADD_LABELS[a.group], ...headCells(a.h), reason: a.reason, by: `${a.by}, ${a.at.slice(0, 10)}` })),
      }
    : null;

  // Differences: each comparison, per period
  const differences: SheetData = {
    name: "Differences",
    columns: [{ header: "Comparison", key: "comparison" }, { header: "Line", key: "line" }, { header: "Period", key: "period" }, ...HEAD_COLS],
    rows: input.comparisons.flatMap((c) =>
      c.lines.flatMap((l) => [
        ...l.values.map((v, i) => (v ? { comparison: c.title, line: l.label, period: periodName(periods[i]), ...headCells(v) } : null)).filter((r): r is NonNullable<typeof r> => r !== null),
        ...(l.total ? [{ comparison: c.title, line: l.label, period: "Year", ...headCells(l.total) }] : []),
      ])
    ),
  };

  // GSTR-9 as on the portal: every column any table uses
  const cols = [...new Set(GSTR9_TABLES.flatMap((t) => t.rows.flatMap((r) => r.cols)))];
  const gstr9: SheetData = {
    name: "GSTR-9",
    columns: [
      { header: "Table", key: "table" },
      { header: "Row", key: "code" },
      { header: "Details", key: "label" },
      ...cols.map((c) => ({ header: COL_LABELS[c], key: c, type: "amount" as const })),
      { header: "Source", key: "source" },
      { header: "Note", key: "note" },
    ],
    rows: GSTR9_TABLES.flatMap((t) => [
      { table: t.no, label: t.title },
      ...t.rows.map((r) => {
        const result = values.get(r.code);
        const row: Record<string, Cell> = {
          table: t.no,
          code: r.code,
          label: r.label,
          source: r.kind === "formula" ? "Worked out" : r.kind === "typed" ? "Typed" : result?.changed.length ? "From returns, changed" : "From returns",
          note: state.notes[r.code] ?? null,
        };
        for (const c of r.cols) row[c] = result?.value[c] ?? 0;
        return row;
      }),
    ]),
  };

  // GSTR 9 WORKING: the firm's summary for the final check
  const base: SheetData | null = input.base
    ? {
        name: "GSTR 9 WORKING",
        columns: [{ header: "Particulars", key: "line" }, ...HEAD_COLS],
        rows: input.base.flatMap((s) => [{ line: s.title.toUpperCase() }, ...s.lines.map((l) => ({ line: l.label, ...(l.h ? headCells(l.h) : {}) })), { line: "" }]),
      }
    : null;

  const rateCols = (prefix: string, label: string): Column[] => [
    { header: `${label} taxable`, key: `${prefix}t`, type: "amount" },
    { header: `${label} IGST`, key: `${prefix}i`, type: "amount" },
    { header: `${label} CGST`, key: `${prefix}c`, type: "amount" },
    { header: `${label} SGST`, key: `${prefix}s`, type: "amount" },
    { header: `${label} cess`, key: `${prefix}x`, type: "amount" },
  ];
  const rc = (prefix: string, h: Heads | null) => (h ? { [`${prefix}t`]: h.taxable, [`${prefix}i`]: h.igst, [`${prefix}c`]: h.cgst, [`${prefix}s`]: h.sgst, [`${prefix}x`]: h.cess } : {});
  const rateSheet: SheetData | null = input.rates?.length
    ? {
        name: "RATE WISE DETAILS OF SALES",
        columns: [{ header: "Rate", key: "rate" }, ...rateCols("f", "GSTR-1 as filed"), ...rateCols("g", "GSTR-1 with next year"), ...rateCols("b", "Books"), ...rateCols("d", "Books – GSTR-1"), ...rateCols("h", "HSN")],
        rows: input.rates.map((r) => ({ rate: rateLabel(r.key), ...rc("f", r.asFiled), ...rc("g", r.corrected), ...rc("b", r.books), ...rc("d", r.booksDiff), ...rc("h", r.hsn) })),
      }
    : null;
  const hsnSheet: SheetData | null = input.hsn?.length
    ? {
        name: "HSN CODE SHEET",
        columns: [
          { header: "HSN", key: "hsn" },
          { header: "Description", key: "desc" },
          { header: "UQC", key: "uqc" },
          { header: "Quantity", key: "qty", type: "amount" },
          { header: "Rate %", key: "rate" },
          ...HEAD_COLS,
        ],
        rows: input.hsn.map((l) => ({ hsn: l.hsn, desc: l.desc, uqc: l.uqc, qty: l.qty, rate: l.rate, taxable: l.taxable, igst: l.igst, cgst: l.cgst, sgst: l.sgst, cess: l.cess })),
      }
    : null;

  // GSTR-9C as on the portal, each difference followed by its reasons
  const r9c = input.r9c;
  const gstr9c: SheetData | null = r9c
    ? {
        name: "GSTR-9C",
        columns: [
          { header: "Table", key: "table" },
          { header: "Row", key: "code" },
          { header: "Details", key: "label" },
          ...COLS9C.map((c) => ({ header: COL9C_LABELS[c], key: c, type: "amount" as const })),
          { header: "Source", key: "source" },
        ],
        rows: tables9c(r9c.state).flatMap((t) => [
          { table: t.no, label: t.title },
          ...t.rows.map((r) => {
            const result = r9c.values.get(r.code);
            const what = r.specify && r9c.state.labels?.[r.code];
            const row: Record<string, Cell> = {
              table: t.no,
              code: r.mark,
              label: what ? `${r.label}: ${what}` : r.label,
              source: r.kind === "formula" ? "Worked out" : r.kind === "linked" ? "From GSTR-9" : r.kind === "typed" ? "Typed" : result?.changed.length ? "Filled, changed" : "Filled",
            };
            for (const c of r.cols) row[c] = result?.value[c] ?? 0;
            return row;
          }),
          ...(t.no === "5" ? (r9c.state.income ?? []).map((x) => ({ table: "5", label: `Other income in 5A, taken off in 5O: ${x.label}`, amount: x.amount, source: "Typed" })) : []),
          ...(t.reasons ? [{ table: t.reasons.no, label: t.reasons.title }, ...reasonsOf(r9c.state, t.reasons.no).map((x, i) => ({ table: t.reasons!.no, code: String(i + 1), label: x }))] : []),
        ]),
      }
    : null;

  return [summary, ...(base ? [base] : []), gstr9, ...(gstr9c ? [gstr9c] : []), returns, books, ...(added ? [added] : []), differences, ...(rateSheet ? [rateSheet] : []), ...(hsnSheet ? [hsnSheet] : [])];
}

export const gstr9ExcelName = (name: string, gstin: string, fy: number) => `GSTR-9 ${fyLabel(fy)} ${name} ${gstin}.xlsx`;
