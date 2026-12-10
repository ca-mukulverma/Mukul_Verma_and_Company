import type { Heads } from "@/lib/gst-read/types";
import { monthLabel, type PeriodResult, type RowKey } from "@/lib/gst-read/working";
import type { SalesDoc, PurchaseDoc } from "@/lib/gst-read/detail";
import type { SheetData } from "@/lib/gst-excel";
import { fyLabel } from "@/lib/gstr9";
import { COL_LABELS, GSTR9_TABLES, type BaseSection, type BaseSource, type BookMonth, type Check, type Col, type IssueNote, type RowResult, type WorkingState } from "@/lib/gstr9-working";
import type { MatchLine } from "@/lib/gstr9-books";

// The GSTR-9 working as an Excel to keep or send to the client
// (docs/GSTR9.md §10): the GSTR 9 SUMMARY sheet is made of formulas linked
// to the sheets its figures come from (returns and books period by period,
// GSTR-9 table by table, last year's GSTR-9), with the comments; then the
// documents bill by bill (GSTR-1, GSTR-2B, books against the returns) and
// the working's other sheets. Laid out on an ExcelJS workbook passed in.

/* eslint-disable @typescript-eslint/no-explicit-any */
type Book = any;
type Sheet = any;

export interface LinkedExcelInput {
  name: string;
  gstin: string;
  fy: number;
  by?: string;
  sections: BaseSection[];
  sources: BaseSource[];
  notes: Record<string, string>;
  checks: Check[];
  periods: PeriodResult[];
  state: WorkingState;
  values: Map<string, RowResult>;
  // The returns' documents (when the JSONs are read)
  docs?: { sales: SalesDoc[]; purchases: PurchaseDoc[] } | null;
  // Books against the returns, bill by bill (when the books are from Tally)
  match?: { sales: MatchLine[]; purchases: MatchLine[] } | null;
  // Other sheets of plain rows (rate-wise, HSN, month-wise lines…)
  extra?: SheetData[];
  addPlain?: (book: Book, sheet: SheetData, taken: Set<string>) => void;
}

const HEADS = ["taxable", "igst", "cgst", "sgst", "cess"] as const;
const HEAD_NAMES = ["Taxable value", "IGST", "CGST", "SGST / UTGST", "Cess"];
const AMOUNT = "#,##0.00;[Red]-#,##0.00";
const BLUE = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCE6F1" } } as const;
const GREY = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F2F2" } } as const;

// Column letter of a 1-based column number
export const colLetter = (n: number): string => (n <= 26 ? String.fromCharCode(64 + n) : colLetter(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const quote = (sheet: string) => `'${sheet.replace(/'/g, "''")}'`;

const RETURN_KEYS: Record<string, { label: string; row: RowKey }> = {
  "3bSales": { label: "Sales as per GSTR-3B (3.1 a, b, c, e)", row: "g3_sales" },
  g1: { label: "Sales as per GSTR-1 + 1A (net)", row: "net_after_1a" },
  "3bReversed": { label: "ITC reversed in GSTR-3B (4B)", row: "itc_rev" },
  "3bRcm": { label: "RCM tax as per GSTR-3B 3.1(d)", row: "rcm_out" },
};
const BOOK_KEYS: Record<string, string> = {
  sales: "Sales",
  notes: "Credit notes less debit notes",
  exempt: "Exempt, nil-rated and non-GST (taxable value)",
  itc: "ITC (net of reversals)",
  itcReversed: "ITC reversed by journal",
  rcm: "RCM paid",
};

const periodName = (p: Pick<PeriodResult, "start" | "months" | "quarterly">) => (p.quarterly ? `${monthLabel(p.months[0])} – ${monthLabel(p.months[p.months.length - 1])}` : monthLabel(p.start));
const day = (d: string) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : d);

function headerRow(ws: Sheet, row: number, names: string[]) {
  names.forEach((n, i) => {
    const c = ws.getCell(row, i + 1);
    c.value = n;
    c.font = { bold: true };
    c.fill = BLUE;
    c.alignment = { vertical: "middle", wrapText: true };
  });
}

function amountCell(ws: Sheet, row: number, col: number, value: number | { formula: string; result: number } | null) {
  if (value === null) return;
  const c = ws.getCell(row, col);
  c.value = value;
  c.numFmt = AMOUNT;
}

// Blocks of heads, one row per period (or month) and a total row; answers
// the total row of each block
function blocks(ws: Sheet, start: number, list: { key: string; label: string; rows: { name: string; h: Heads | null; taxableOnly?: boolean }[] }[]) {
  const totals = new Map<string, number>();
  let r = start;
  for (const b of list) {
    ws.getCell(r, 1).value = b.label;
    ws.getCell(r, 1).font = { bold: true };
    r++;
    headerRow(ws, r, ["Period", ...HEAD_NAMES]);
    r++;
    const first = r;
    for (const row of b.rows) {
      ws.getCell(r, 1).value = row.name;
      HEADS.forEach((k, i) => (!row.taxableOnly || k === "taxable") && amountCell(ws, r, i + 2, row.h ? row.h[k] : 0));
      r++;
    }
    ws.getCell(r, 1).value = "Total";
    ws.getRow(r).font = { bold: true };
    HEADS.forEach((k, i) => {
      const L = colLetter(i + 2);
      const sum = b.rows.reduce((a, x) => a + (x.h ? x.h[k] : 0), 0);
      amountCell(ws, r, i + 2, b.rows.length ? { formula: `SUM(${L}${first}:${L}${r - 1})`, result: Math.round(sum * 100) / 100 } : 0);
      ws.getCell(r, i + 2).fill = GREY;
    });
    totals.set(b.key, r);
    r += 2;
  }
  ws.getColumn(1).width = 34;
  for (let i = 2; i <= 6; i++) ws.getColumn(i).width = 16;
  return totals;
}

export function buildLinkedWorkbook(book: Book, input: LinkedExcelInput) {
  const { state, values, periods } = input;
  // Excel works the formulas out again on opening
  book.calcProperties = { ...(book.calcProperties ?? {}), fullCalcOnLoad: true };
  const taken = new Set<string>();
  const add = (name: string) => {
    taken.add(name.toLowerCase());
    return book.addWorksheet(name);
  };

  const SUMMARY = "GSTR 9 Summary";
  const RETURNS = "Returns by period";
  const BOOKS = "Books by period";
  const R9 = "GSTR-9";
  const PREV = "Last year GSTR-9";
  const summary = add(SUMMARY);

  // ── Returns period by period ──
  const returnsWs = add(RETURNS);
  returnsWs.getCell(1, 1).value = "The returns period by period: the GSTR 9 Summary links to the totals";
  returnsWs.getCell(1, 1).font = { bold: true };
  const returnTotals = blocks(
    returnsWs,
    3,
    Object.entries(RETURN_KEYS).map(([key, r]) => ({ key, label: r.label, rows: periods.map((p) => ({ name: periodName(p), h: p.rows[r.row] ?? null })) }))
  );

  // ── Books period by period ──
  const booksWs = add(BOOKS);
  booksWs.getCell(1, 1).value = "The books period by period (as on the Books tab): the GSTR 9 Summary links to the totals";
  booksWs.getCell(1, 1).font = { bold: true };
  const yearly = state.booksMode === "yearly";
  const bookRows: { name: string; b: BookMonth }[] = yearly
    ? state.booksYear
      ? [{ name: "Year", b: state.booksYear }]
      : []
    : periods.flatMap((p) => p.months.filter((m) => state.books[m]).map((m) => ({ name: monthLabel(m), b: state.books[m] })));
  const ZERO: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const bookTotals = blocks(
    booksWs,
    3,
    Object.entries(BOOK_KEYS).map(([key, label]) => ({
      key,
      label,
      rows: bookRows.map(({ name, b }) => (key === "exempt" ? { name, h: { ...ZERO, taxable: b.exempt ?? 0 }, taxableOnly: true } : { name, h: (b[key as keyof BookMonth] as Heads | undefined) ?? null })),
    }))
  );

  // ── GSTR-9 as on the GSTR-9 tab ──
  const r9Ws = add(R9);
  const cols = [...new Set(GSTR9_TABLES.flatMap((t) => t.rows.flatMap((r) => r.cols)))] as Col[];
  const colOf = new Map<Col, number>(cols.map((c, i) => [c, i + 4]));
  headerRow(r9Ws, 1, ["Table", "Row", "Details", ...cols.map((c) => COL_LABELS[c]), "Source", "Note"]);
  const r9Row = new Map<string, number>();
  let r = 2;
  for (const t of GSTR9_TABLES) {
    r9Ws.getCell(r, 1).value = t.no;
    r9Ws.getCell(r, 3).value = t.title;
    r9Ws.getRow(r).font = { bold: true };
    r++;
    for (const row of t.rows) {
      const res = values.get(row.code);
      r9Ws.getCell(r, 1).value = t.no;
      r9Ws.getCell(r, 2).value = row.code;
      r9Ws.getCell(r, 3).value = row.label;
      for (const c of row.cols) amountCell(r9Ws, r, colOf.get(c)!, res?.value[c] ?? 0);
      r9Ws.getCell(r, cols.length + 4).value = row.kind === "formula" ? "Worked out" : row.kind === "typed" ? "Typed" : res?.changed.length ? "From returns, changed" : "From returns";
      if (state.notes[row.code]) r9Ws.getCell(r, cols.length + 5).value = state.notes[row.code];
      r9Row.set(row.code, r);
      r++;
    }
  }
  r9Ws.getColumn(3).width = 60;
  cols.forEach((c) => (r9Ws.getColumn(colOf.get(c)!).width = 15));
  r9Ws.views = [{ state: "frozen", ySplit: 1 }];

  // ── Last year's GSTR-9 (tables 8C, 10–13) ──
  const prevRows = state.portal?.prev?.rows ?? null;
  const prevRow = new Map<string, number>();
  const PREV_COLS: Col[] = ["taxable", "central", "state", "integrated", "cess"];
  if (prevRows) {
    const ws = add(PREV);
    ws.getCell(1, 1).value = `Last year's GSTR-9 as filed (read from ${state.portal?.prev?.fileName ?? "the PDF"} or typed)`;
    ws.getCell(1, 1).font = { bold: true };
    headerRow(ws, 2, ["Row", ...PREV_COLS.map((c) => COL_LABELS[c])]);
    ["8C", "10", "11", "12", "13"].forEach((code, i) => {
      ws.getCell(3 + i, 1).value = code;
      PREV_COLS.forEach((c, j) => amountCell(ws, 3 + i, j + 2, prevRows[code]?.[c] ?? 0));
      prevRow.set(code, 3 + i);
    });
    ws.getColumn(1).width = 10;
    for (let i = 2; i <= 6; i++) ws.getColumn(i).width = 16;
  }

  // ── The summary: formulas ──
  const sourceRef = (s: BaseSource, head: (typeof HEADS)[number]): string | null => {
    if (!s.h) return null;
    const hi = HEADS.indexOf(head) + 2;
    if (s.origin.kind === "returns") return `${quote(RETURNS)}!${colLetter(hi)}${returnTotals.get(s.origin.key)}`;
    if (s.origin.kind === "books") return s.origin.key === "exempt" && head !== "taxable" ? null : `${quote(BOOKS)}!${colLetter(hi)}${bookTotals.get(s.origin.key)}`;
    if (s.origin.kind !== "r9" && s.origin.kind !== "prev") return null;
    const cells = s.origin.cells[head] ?? [];
    if (s.origin.kind === "prev") {
      const parts = cells.map((x) => (prevRow.has(x.code) ? `${quote(PREV)}!${colLetter(PREV_COLS.indexOf(x.col) + 2)}${prevRow.get(x.code)}` : null)).filter(Boolean);
      return parts.length ? parts.join("+") : null;
    }
    const parts = cells.map((x) => (r9Row.has(x.code) && colOf.has(x.col) ? `${quote(R9)}!${colLetter(colOf.get(x.col)!)}${r9Row.get(x.code)}` : null)).filter(Boolean);
    return parts.length ? parts.join("+") : null;
  };
  const sources = new Map(input.sources.map((s) => [s.id, s]));
  const lineRow = new Map<string, number>();

  summary.getCell(1, 1).value = "GSTR 9 SUMMARY";
  summary.getCell(1, 1).font = { bold: true, size: 14 };
  summary.getCell(2, 1).value = `${input.name} · GSTIN ${input.gstin} · FY ${fyLabel(input.fy)}`;
  summary.getCell(3, 1).value = `Made ${new Date().toLocaleString("en-IN")}${input.by ? ` by ${input.by}` : ""}. Every figure is a formula linked to the sheets after this one.`;
  summary.getCell(3, 1).font = { italic: true, color: { argb: "FF666666" } };
  r = 5;
  for (const s of input.sections) {
    summary.getCell(r, 1).value = s.title;
    summary.getCell(r, 1).font = { bold: true, size: 11 };
    r++;
    summary.getCell(r, 1).value = s.note;
    summary.getCell(r, 1).font = { italic: true, size: 9, color: { argb: "FF666666" } };
    r++;
    headerRow(summary, r, ["Particulars", ...HEAD_NAMES, "Comment"]);
    r++;
    for (const l of s.lines) {
      summary.getCell(r, 1).value = l.label;
      if (l.h)
        HEADS.forEach((k, i) => {
          if (k === "taxable" && !s.taxable) return;
          const parts: string[] = [];
          for (const t of l.terms) {
            let ref: string | null = null;
            if (t.ref.startsWith("line:")) {
              const lr = lineRow.get(t.ref.slice(5));
              ref = lr ? `${colLetter(i + 2)}${lr}` : null;
            } else {
              const src = sources.get(t.ref);
              ref = src ? sourceRef(src, k) : null;
            }
            if (ref) parts.push(`${t.sign === 1 ? "+" : "-"}(${ref})`);
          }
          const formula = parts.length ? parts.join("").replace(/^\+/, "") : "0";
          amountCell(summary, r, i + 2, { formula, result: l.h![k] });
        });
      const note = input.notes[l.key]?.trim();
      if (note) {
        summary.getCell(r, 7).value = note;
        summary.getCell(r, 7).alignment = { wrapText: true, vertical: "top" };
      }
      if (l.strong) {
        summary.getRow(r).font = { bold: true };
        for (let c = 1; c <= 6; c++) summary.getCell(r, c).fill = GREY;
      }
      if (l.difference) for (let c = 2; c <= 6; c++) summary.getCell(r, c).font = { bold: !!l.strong, color: { argb: "FFB91C1C" } };
      lineRow.set(l.key, r);
      r++;
    }
    r++;
  }
  const open = input.checks.filter((c) => c.level !== "ok");
  if (open.length) {
    summary.getCell(r, 1).value = "Points still open";
    summary.getCell(r, 1).font = { bold: true, size: 11 };
    r++;
    for (const c of open) {
      summary.getCell(r, 1).value = `${c.level === "error" ? "Problem" : "To look at"}: ${c.text}`;
      r++;
    }
  }
  summary.getColumn(1).width = 70;
  for (let i = 2; i <= 6; i++) summary.getColumn(i).width = 16;
  summary.getColumn(7).width = 60;

  // ── Bill-wise ──
  const billSheet = (name: string, title: string, heads: string[], amountFrom: number, rows: (string | number | null)[][]) => {
    const ws = add(name);
    ws.getCell(1, 1).value = title;
    ws.getCell(1, 1).font = { bold: true };
    // Totals of what is shown (filters respected)
    const first = 4;
    const last = first + rows.length - 1;
    ws.getCell(2, 1).value = "Total of the rows shown";
    ws.getRow(2).font = { bold: true };
    headerRow(ws, 3, heads);
    rows.forEach((row, i) =>
      row.forEach((v, j) => {
        if (v === null || v === "") return;
        const c = ws.getCell(first + i, j + 1);
        c.value = v;
        if (typeof v === "number" && j + 1 >= amountFrom) c.numFmt = AMOUNT;
      })
    );
    for (let j = amountFrom; j < amountFrom + 5 && rows.length; j++) {
      const L = colLetter(j);
      const sum = rows.reduce((a, x) => a + (typeof x[j - 1] === "number" ? (x[j - 1] as number) : 0), 0);
      amountCell(ws, 2, j, { formula: `SUBTOTAL(9,${L}${first}:${L}${last})`, result: Math.round(sum * 100) / 100 });
    }
    heads.forEach((h, j) => (ws.getColumn(j + 1).width = j + 1 >= amountFrom && j + 1 < amountFrom + 5 ? 15 : Math.min(40, Math.max(10, h.length + 2))));
    ws.views = [{ state: "frozen", ySplit: 3 }];
    if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: heads.length } };
  };
  const SEC: Record<string, string> = { b2b: "B2B", b2cl: "B2C large", exp: "Export", cdnr: "Credit / debit note (registered)", cdnur: "Credit / debit note (unregistered)" };
  const fyStart = `${input.fy}-04-01`;
  const fyEnd = `${input.fy + 1}-03-31`;
  if (input.docs?.sales.length)
    billSheet(
      "Sales bill-wise (GSTR-1)",
      "GSTR-1 / 1A invoices and notes as last filed (credit notes negative). B2C small and nil-rated are in GSTR-1 by month and place, not bill-wise.",
      ["Section", "GSTIN", "Number", "Date", "Return month", "Note", "Invoice type", "Reverse charge", "Taxable value", "IGST", "CGST", "SGST", "Cess", "Rates"],
      9,
      [...input.docs.sales]
        .sort((a, b) => a.d.localeCompare(b.d) || a.n.localeCompare(b.n))
        .map((d) => [SEC[d.s] ?? d.s, d.g ?? "", d.n, day(d.d), monthLabel(d.m), d.t === "C" ? "Credit note" : d.t === "D" ? "Debit note" : "", d.typ ?? "", d.rc ? "Y" : "", d.h.taxable, d.h.igst, d.h.cgst, d.h.sgst, d.h.cess, Object.keys(d.r).join(", ")])
    );
  const TYPE: Record<string, string> = { inv: "Invoice", C: "Credit note", D: "Debit note", isd: "ISD", impg: "Import (bill of entry)" };
  if (input.docs?.purchases.length)
    billSheet(
      "Purchases bill-wise (GSTR-2B)",
      `GSTR-2B documents of April ${input.fy} to October ${input.fy + 1} (credit notes negative). "In 8A" marks what goes into 8A as worked out from the 2Bs.`,
      ["Type", "GSTIN", "Supplier", "Number", "Date", "2B month", "Bill of", "Reverse charge", "ITC available", "In 8A", "Taxable value", "IGST", "CGST", "SGST", "Cess"],
      11,
      [...input.docs.purchases]
        .sort((a, b) => a.d.localeCompare(b.d) || a.n.localeCompare(b.n))
        .map((d) => {
          const of = d.d < fyStart ? "Earlier year" : d.d > fyEnd ? "Next year" : "This year";
          const in8a = of === "This year" && d.av && !d.rc && (d.t === "inv" || d.t === "C" || d.t === "D");
          return [TYPE[d.t] ?? d.t, d.g, d.nm, d.n, day(d.d), monthLabel(d.m), of, d.rc ? "Y" : "", d.av ? "Y" : "N", in8a ? "Y" : "", d.h.taxable, d.h.igst, d.h.cgst, d.h.sgst, d.h.cess];
        })
    );
  const issues = state.issues ?? {};
  const matchRows = (list: MatchLine[]) =>
    list.map((l) => {
      const n: IssueNote = issues[l.key] ?? {};
      const h = l.diff ?? ZERO;
      return [l.side === "books" ? "Only in the books" : l.side === "returns" ? "Only in the return" : "In both, amounts differ", l.gstin, l.name, l.no, day(l.date), l.why, n.reason ?? "", n.note ?? "", n.done ? "Done" : "Open", h.taxable, h.igst, h.cgst, h.sgst, h.cess];
    });
  const MATCH_HEADS = ["Where", "GSTIN", "Party", "Number", "Date", "Difference", "Reason", "Note", "Status", "Taxable (books – return)", "IGST", "CGST", "SGST", "Cess"];
  if (input.match?.sales.length) billSheet("Books vs GSTR-1 bill-wise", "Sales in the books against GSTR-1, bill by bill: the differences, with the reason and note written for each", MATCH_HEADS, 10, matchRows(input.match.sales));
  if (input.match?.purchases.length) billSheet("Books vs GSTR-2B bill-wise", "ITC in the books against GSTR-2B, bill by bill: the differences, with the reason and note written for each", MATCH_HEADS, 10, matchRows(input.match.purchases));

  // ── The working's other sheets ──
  for (const sheet of input.extra ?? []) input.addPlain?.(book, sheet, taken);
  return book;
}

export const linkedExcelName = (name: string, gstin: string, fy: number) => `GSTR-9 ${fyLabel(fy)} ${name} ${gstin}.xlsx`.replace(/[\\/:*?"<>|]+/g, " ");
