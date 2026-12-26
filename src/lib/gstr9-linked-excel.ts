import type { Heads } from "@/lib/gst-read/types";
import { monthLabel, type PeriodResult, type RowKey } from "@/lib/gst-read/working";
import type { SalesDoc, PurchaseDoc } from "@/lib/gst-read/detail";
import type { SheetData } from "@/lib/gst-excel";
import { fineSide, TONE_NOTE } from "@/lib/gstr9-tone";
import { fyLabel } from "@/lib/gstr9";
import { COL_LABELS, activeBookAdds, GSTR9_TABLES, withBookAdds, type BaseSection, type BaseSource, type BookMonth, type Check, type Col, type IssueNote, type RowResult, type WorkingState } from "@/lib/gstr9-working";
import type { MatchLine } from "@/lib/gstr9-books";
import { BILL_AMOUNT_FROM, BILL_HEADS, billRow, billSign, bookBills, ENTRY_AMOUNT_FROM, ENTRY_HEADS, entryRows, LINE_NAMES, monthNo, type BookLine, type ExcelBooks } from "@/lib/gstr9-books-excel";
import { purchaseKey, type ChangeLine } from "@/lib/gst-read/detail";
import { YEAR_KEY, type JobDetail } from "@/lib/gstr9-detail";
import { netOf, rateLabel, sortRateKeys } from "@/lib/gstr9-rates";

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
  // The JSONs read (next / previous year's documents, B2C by rate)
  detail?: JobDetail | null;
  // Books against the returns, bill by bill (when the books are from Tally)
  match?: { sales: MatchLine[]; purchases: MatchLine[] } | null;
  // The books bill by bill and as entered (when they are from Tally)
  tally?: ExcelBooks | null;
  // Other sheets of plain rows (rate-wise, HSN, month-wise lines…)
  extra?: SheetData[];
  addPlain?: (book: Book, sheet: SheetData, taken: Set<string>) => void;
}

const HEADS = ["taxable", "igst", "cgst", "sgst", "cess"] as const;
const HEAD_NAMES = ["Taxable value", "IGST", "CGST", "SGST / UTGST", "Cess"];
const AMOUNT = "#,##0.00;[Red]-#,##0.00";
// Without red for a negative: it would win over a difference's own colour
const PLAIN = "#,##0.00;-#,##0.00";
const BLUE = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCE6F1" } } as const;
const GREEN_TEXT = "FF047857";
const RED_TEXT = "FFB91C1C";
const GREY = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF2F2F2" } } as const;

// Column letter of a 1-based column number
export const colLetter = (n: number): string => (n <= 26 ? String.fromCharCode(64 + n) : colLetter(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)));
const quote = (sheet: string) => `'${sheet.replace(/'/g, "''")}'`;

const RETURN_KEYS: Record<string, { label: string; row: RowKey }> = {
  "3bSales": { label: "Sales as per GSTR-3B (3.1 a, b, c, e)", row: "g3_sales" },
  g1: { label: "Sales as per GSTR-1 + 1A (net)", row: "net_after_1a" },
  "3bReversed": { label: "ITC reversed in GSTR-3B (4B)", row: "itc_rev" },
  "3bReclaimed": { label: "ITC reclaimed in GSTR-3B, reversed earlier (4D(1), in 4A)", row: "itc_recl" },
  "2b": { label: "ITC as per GSTR-2B (other than RCM)", row: "itc_2b" },
  "3bRcm": { label: "RCM output: liability as per GSTR-3B 3.1(d)", row: "rcm_out" },
  "3bRcmItc": { label: "RCM input: ITC on RCM as per GSTR-3B 4A(2) + 4A(3)", row: "rcm_in" },
};
const BOOK_KEYS: Record<string, string> = {
  sales: "Sales",
  notes: "Credit notes less debit notes",
  exempt: "Exempt, nil-rated and non-GST (taxable value)",
  itc: "ITC other than RCM (net of reversals)",
  itcReversed: "ITC reversed by journal",
  rcmOut: "RCM output: liability (taxable value and tax)",
  rcmIn: "RCM input: ITC on RCM",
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
  const firsts = new Map<string, number>();
  let r = start;
  for (const b of list) {
    ws.getCell(r, 1).value = b.label;
    ws.getCell(r, 1).font = { bold: true };
    r++;
    headerRow(ws, r, ["Period", ...HEAD_NAMES]);
    r++;
    const first = r;
    firsts.set(b.key, first);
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
  return { totals, firsts };
}

// Differences by the figure as it stands (the cells may be formulas): green
// where fine for the department, red where not
function colourDifferences(ws: Sheet, ref: string, key: string) {
  const fine = fineSide(key);
  const font = (good: boolean) => ({ font: { color: { argb: good ? GREEN_TEXT : RED_TEXT } } });
  ws.addConditionalFormatting({
    ref,
    rules: [
      { type: "cellIs", operator: "greaterThan", formulae: [0.995], priority: 1, style: font(fine === 1) },
      { type: "cellIs", operator: "lessThan", formulae: [-0.995], priority: 2, style: font(fine === -1) },
    ],
  });
}

export function buildLinkedWorkbook(book: Book, input: LinkedExcelInput) {
  const { values, periods } = input;
  // The books with the figures added by hand in (listed with their reasons
  // on the "Added to books" sheet)
  const state = withBookAdds(input.state);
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
  const { totals: returnTotals } = blocks(
    returnsWs,
    3,
    Object.entries(RETURN_KEYS).map(([key, r]) => ({ key, label: r.label, rows: periods.map((p) => ({ name: periodName(p), h: p.rows[r.row] ?? null })) }))
  );

  // ── Books period by period ──
  const booksWs = add(BOOKS);
  booksWs.getCell(1, 1).value = "The books period by period (as on the Books tab): the GSTR 9 Summary links to the totals";
  booksWs.getCell(1, 1).font = { bold: true };
  const yearly = state.booksMode === "yearly";
  const bookRows: { name: string; key: string; months: string[]; b: BookMonth }[] = yearly
    ? state.booksYear
      ? [{ name: "Year", key: YEAR_KEY, months: periods.flatMap((p) => p.months), b: state.booksYear }]
      : []
    : periods.flatMap((p) => p.months.filter((m) => state.books[m]).map((m) => ({ name: monthLabel(m), key: m, months: p.quarterly && m === p.months[0] ? p.months : [m], b: state.books[m] })));
  const ZERO: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  const { totals: bookTotals, firsts: bookFirst } = blocks(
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
  const PREV_COLS: Col[] = ["taxable", "integrated", "central", "state", "cess"];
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
    if (s.origin.kind === "value") return String(s.h[head]);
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
  summary.getCell(3, 1).value = `Made ${new Date().toLocaleString("en-IN")}${input.by ? ` by ${input.by}` : ""}. Every figure is a formula linked to the sheets after this one. ${TONE_NOTE}`;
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
      if (l.difference) {
        for (let c = 2; c <= 6; c++) summary.getCell(r, c).numFmt = PLAIN;
        colourDifferences(summary, `B${r}:F${r}`, l.key);
      }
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
  // A sheet of documents with a total row (SUBTOTAL: respects filters) and,
  // per amount column, its letter and the rows, for linking
  const billSheet = (name: string, title: string, heads: string[], amountFrom: number, rows: (string | number | null)[][], tone?: string, amounts = 5) => {
    const ws = add(name);
    ws.getCell(1, 1).value = title;
    ws.getCell(1, 1).font = { bold: true };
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
        if (typeof v === "number" && j + 1 >= amountFrom) c.numFmt = tone ? PLAIN : AMOUNT;
      })
    );
    for (let j = amountFrom; j < amountFrom + amounts && rows.length; j++) {
      const L = colLetter(j);
      const sum = rows.reduce((a, x) => a + (typeof x[j - 1] === "number" ? (x[j - 1] as number) : 0), 0);
      amountCell(ws, 2, j, { formula: `SUBTOTAL(9,${L}${first}:${L}${last})`, result: Math.round(sum * 100) / 100 });
      if (tone) ws.getCell(2, j).numFmt = PLAIN;
    }
    if (tone && rows.length) for (const at of [`2:${colLetter(amountFrom + 4)}2`, `${first}:${colLetter(amountFrom + 4)}${last}`]) colourDifferences(ws, `${colLetter(amountFrom)}${at}`, tone);
    heads.forEach((h, j) => (ws.getColumn(j + 1).width = j + 1 >= amountFrom && j + 1 < amountFrom + amounts ? 15 : Math.min(40, Math.max(10, h.length + 2))));
    ws.views = [{ state: "frozen", ySplit: 3 }];
    if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: heads.length } };
    // A column's range on this sheet, for SUMIF formulas
    const range = (col: number) => `${quote(name)}!$${colLetter(col)}$${first}:$${colLetter(col)}$${Math.max(last, first)}`;
    return { name, rows, amountFrom, range };
  };
  type Bills = ReturnType<typeof billSheet>;
  // GSTR-9 cells linked to a bill-wise sheet: only where the app's figure is
  // what the sheet adds up to (else the figure stays, with a note)
  const HEAD_OF: Partial<Record<Col, (typeof HEADS)[number]>> = { taxable: "taxable", integrated: "igst", central: "cgst", state: "sgst", cess: "cess" };
  const linked: string[] = [];
  const link = (code: string, sheet: Bills, cond: { col: number; is: string }[] | ">0" | "<0", why: string) => {
    const row = r9Row.get(code);
    const res = values.get(code);
    if (!row || !res || !sheet.rows.length) return;
    const tableRow = GSTR9_TABLES.flatMap((t) => t.rows).find((x) => x.code === code);
    let all = true;
    for (const c of tableRow?.cols ?? []) {
      const head = HEAD_OF[c];
      if (!head) continue;
      const j = sheet.amountFrom + HEADS.indexOf(head);
      const ok = (x: (string | number | null)[]) => (Array.isArray(cond) ? cond.every((k) => x[k.col - 1] === k.is) : true);
      const sum = sheet.rows.reduce((a, x) => {
        const n = typeof x[j - 1] === "number" ? (x[j - 1] as number) : 0;
        if (cond === ">0") return a + Math.max(n, 0);
        if (cond === "<0") return a + Math.max(-n, 0);
        return ok(x) ? a + n : a;
      }, 0);
      const want = res.value[c] ?? 0;
      if (Math.abs(sum - want) >= 0.5) {
        all = false;
        continue;
      }
      const formula =
        cond === ">0" ? `SUMIF(${sheet.range(j)},">0")` : cond === "<0" ? `-SUMIF(${sheet.range(j)},"<0")` : `SUMIFS(${sheet.range(j)},${cond.map((k) => `${sheet.range(k.col)},"${k.is}"`).join(",")})`;
      amountCell(r9Ws, row, colOf.get(c)!, { formula, result: want });
    }
    r9Ws.getCell(row, cols.length + 4).value = all ? `Linked: ${sheet.name} (${why})` : `${r9Ws.getCell(row, cols.length + 4).value ?? ""}; differs from ${sheet.name} (${why}): figure kept`;
    if (all) linked.push(code);
  };

  const SEC: Record<string, string> = { b2b: "B2B", b2cl: "B2C large", exp: "Export", cdnr: "Credit / debit note (registered)", cdnur: "Credit / debit note (unregistered)" };
  const fyStart = `${input.fy}-04-01`;
  const fyEnd = `${input.fy + 1}-03-31`;
  const SALES_HEADS = ["Section", "GSTIN", "Number", "Date", "Return month", "Note", "Invoice type", "Reverse charge", "Taxable value", "IGST", "CGST", "SGST", "Cess", "Rates"];
  const salesRows = (list: SalesDoc[]) =>
    [...list]
      .sort((a, b) => a.d.localeCompare(b.d) || a.n.localeCompare(b.n))
      .map((d) => [SEC[d.s] ?? d.s, d.g ?? "", d.n, day(d.d), monthLabel(d.m), d.t === "C" ? "Credit note" : d.t === "D" ? "Debit note" : "", d.typ ?? "", d.rc ? "Y" : "", d.h.taxable, d.h.igst, d.h.cgst, d.h.sgst, d.h.cess, Object.keys(d.r).join(", ")]);
  const sales = input.docs?.sales ?? [];
  const asCorrected = "the year's documents as last filed, with next year's changes";
  const b2b = sales.filter((d) => d.s === "b2b");
  if (b2b.length) billSheet("B2B invoices (GSTR-1)", `B2B invoices of the year in GSTR-1 / 1A (${asCorrected}). SEZ and deemed exports are B2B with their invoice type.`, SALES_HEADS, 9, salesRows(b2b));
  const notes = sales.filter((d) => d.s === "cdnr" || d.s === "cdnur");
  if (notes.length) billSheet("Credit-debit notes (GSTR-1)", `Credit notes (negative) and debit notes of the year in GSTR-1 / 1A, registered and unregistered (${asCorrected})`, SALES_HEADS, 9, salesRows(notes));
  const b2cl = sales.filter((d) => d.s === "b2cl");
  if (b2cl.length) billSheet("B2C large (GSTR-1)", `B2C large invoices of the year in GSTR-1 / 1A (${asCorrected})`, SALES_HEADS, 9, salesRows(b2cl));
  const exp = sales.filter((d) => d.s === "exp");
  if (exp.length) billSheet("Exports (GSTR-1)", `Export invoices of the year in GSTR-1 / 1A (${asCorrected})`, SALES_HEADS, 9, salesRows(exp));
  const b2c = input.detail?.gstr1.ratesByType.b2c;
  if (b2c && Object.keys(b2c).length)
    billSheet(
      "B2C rate-wise (GSTR-1)",
      "B2C supplies of the year by rate: B2C small (GSTR-1 gives them by month, place and rate, not bill by bill), B2C large and notes to unregistered persons",
      ["Rate", "Sales: taxable", "Credit less debit notes: taxable", "", "", "", "", "", "Net: taxable value", "IGST", "CGST", "SGST", "Cess"],
      9,
      sortRateKeys(Object.keys(b2c)).map((k) => {
        const n = netOf(b2c[k]);
        return [rateLabel(k), b2c[k].sales.taxable, b2c[k].notes.taxable, "", "", "", "", "", n.taxable, n.igst, n.cgst, n.sgst, n.cess];
      })
    );

  // Sales of the year changed in next year's returns (tables 10 / 11)
  const CHANGE_HEADS = ["Section", "GSTIN", "Number", "Date", "Changed in return of", "Was: taxable", "Was: tax", "Now: taxable", "Change: taxable", "IGST", "CGST", "SGST", "Cess"];
  const changeRows = (list: ChangeLine[]) =>
    list.map((l) => {
      const tax = (h: Heads | null) => (h ? h.igst + h.cgst + h.sgst + h.cess : 0);
      // An amendment of a document whose return isn't read: its change is
      // only in the GSTR-1 PDF (left blank here)
      const change = l.change ? [l.change.taxable, l.change.igst, l.change.cgst, l.change.sgst, l.change.cess] : ["", "", "", "", ""];
      const filed = l.filed ? `${monthLabel(l.filed)}${l.amended ? " (amended)" : ""}` : "removed";
      return [SEC[l.sec] ?? l.sec, l.gstin ?? "", l.num ?? "", day(l.date), filed, l.was?.taxable ?? 0, tax(l.was), l.now?.taxable ?? 0, ...change];
    });
  const next1 = input.detail?.gstr1.nextYear.lines ?? [];
  if (next1.length) {
    const sh = billSheet(
      "Sales changed next yr (10-11)",
      `This year's documents added, amended or removed in GSTR-1 / 1A of April – October ${input.fy + 1}: increases go to table 10, decreases to table 11 (per head)`,
      CHANGE_HEADS,
      9,
      changeRows(next1)
    );
    link("10", sh, ">0", "increases");
    link("11", sh, "<0", "decreases");
  }
  const prev1 = input.detail?.gstr1.prevYear.lines ?? [];
  if (prev1.length) billSheet("Earlier yrs sales in GSTR-1", `Documents of earlier years filed or amended in this year's GSTR-1 / 1A (last year's GSTR-9 tables 10 / 11)`, CHANGE_HEADS, 9, changeRows(prev1));

  // ── ITC ──
  const TYPE: Record<string, string> = { inv: "Invoice", C: "Credit note", D: "Debit note", isd: "ISD", impg: "Import (bill of entry)" };
  if (input.docs?.purchases.length) {
    const sh = billSheet(
      "ITC bills (GSTR-2B)",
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
    if (!state.table8a) link("8A", sh, [{ col: 10, is: "Y" }], "In 8A = Y");
  }
  const CLAIM_HEADS = ["Claimed", "Type", "GSTIN", "Supplier", "Number", "Date", "2B month", "ITC available", "From", "", "Taxable value", "IGST", "CGST", "SGST", "Cess"];
  const claimRows = (list: PurchaseDoc[], ticked: string[] | undefined) => {
    const set = new Set(ticked ?? []);
    return list.map((d) => [set.has(purchaseKey(d)) ? "Y" : "N", TYPE[d.t] ?? d.t, d.g, d.nm, d.n, day(d.d), monthLabel(d.m), d.av ? "Y" : "N", "GSTR-2B", "", d.h.taxable, d.h.igst, d.h.cgst, d.h.sgst, d.h.cess] as (string | number | null)[]);
  };
  const prev2b = input.detail?.gstr2b.prevYear ?? [];
  if (prev2b.length) {
    const sh = billSheet(
      "Prev yr ITC taken (6A1)",
      `Bills of earlier years in this year's GSTR-2B. "Claimed" Y: ticked as claimed in this year's 3B (Next year tab): 6A1, the previous year's ITC taken this year`,
      CLAIM_HEADS,
      11,
      claimRows(prev2b, state.claimed?.prev)
    );
    link("6A1", sh, [{ col: 1, is: "Y" }], "Claimed = Y");
  }
  const late = new Set(state.itc6b?.late ?? []);
  const lateBills = (state.itc6b?.list ?? []).filter((b) => b.in2b === "year" && late.has(b.k));
  const next2b = input.detail?.gstr2b.nextYear ?? [];
  if (next2b.length || lateBills.length) {
    const rows = [
      ...claimRows(next2b, state.claimed?.next),
      ...lateBills.map((b) => ["Y", b.t === "cg" ? "Capital goods" : "Input services", b.g ?? "", b.party ?? "", b.no, day(b.d), b.m ? monthLabel(b.m) : "", "Y", "Books: this year's 2B, claimed next year", "", 0, b.v.integrated ?? 0, b.v.central ?? 0, b.v.state ?? 0, b.v.cess ?? 0] as (string | number | null)[]),
    ];
    const sh = billSheet(
      "ITC taken next yr (8C-13)",
      `This year's bills in the GSTR-2B of April – October ${input.fy + 1}, and capital goods / input services bills of this year's 2B claimed in next year's 3B. "Claimed" Y: 8C, and 13`,
      CLAIM_HEADS,
      11,
      rows
    );
    link("8C", sh, [{ col: 1, is: "Y" }], "Claimed = Y");
    link("13", sh, [{ col: 1, is: "Y" }], "Claimed = Y");
  }
  const bills6b = state.itc6b?.list ?? [];
  if (bills6b.length) {
    const status = (b: (typeof bills6b)[number]) => (b.in2b === "year" ? (late.has(b.k) ? "8C / 13: claimed next year" : "6B") : b.in2b === "next" ? "Next year's 2B (Next year tab)" : "No 2B: in 6B inputs");
    const sh = billSheet(
      "6B CG & IS (books)",
      "Capital goods and input services ITC in the books (Tally), bill by bill, and where each is in the 2Bs. 6B's total is the GSTR-3B's; inputs is the balance",
      ["Type", "Goes to", "GSTIN", "Party", "Bill", "Date", "2B month", "", "", "", "Taxable value", "IGST", "CGST", "SGST", "Cess"],
      11,
      bills6b.map((b) => [b.t === "cg" ? "Capital goods" : "Input services", status(b), b.g ?? "", b.party ?? "", b.no, day(b.d), b.m ? monthLabel(b.m) : "", "", "", "", 0, b.v.integrated ?? 0, b.v.central ?? 0, b.v.state ?? 0, b.v.cess ?? 0])
    );
    link("6B-CG", sh, [{ col: 1, is: "Capital goods" }, { col: 2, is: "6B" }], "capital goods to 6B");
    link("6B-IS", sh, [{ col: 1, is: "Input services" }, { col: 2, is: "6B" }], "input services to 6B");
  }
  if (input.tally) booksBillWise(input.tally);
  const issues = state.issues ?? {};
  const matchRows = (list: MatchLine[]) =>
    list.map((l) => {
      const n: IssueNote = issues[l.key] ?? {};
      const h = l.diff ?? ZERO;
      return [l.side === "books" ? "Only in the books" : l.side === "returns" ? "Only in the return" : "In both, amounts differ", l.gstin, l.name, l.no, day(l.date), l.why, n.reason ?? "", n.note ?? "", n.done ? "Done" : "Open", h.taxable, h.igst, h.cgst, h.sgst, h.cess];
    });
  const MATCH_HEADS = ["Where", "GSTIN", "Party", "Number", "Date", "Difference", "Reason", "Note", "Status", "Taxable (books – return)", "IGST", "CGST", "SGST", "Cess"];
  if (input.match?.sales.length) billSheet("Books vs GSTR-1 bill-wise", "Sales in the books against GSTR-1, bill by bill: the differences, with the reason and note written for each", MATCH_HEADS, 10, matchRows(input.match.sales), "match_sales");
  if (input.match?.purchases.length) billSheet("Books vs GSTR-2B bill-wise", "ITC in the books against GSTR-2B, bill by bill: the differences, with the reason and note written for each", MATCH_HEADS, 10, matchRows(input.match.purchases), "match_purchases");

  // The books bill by bill: "Books by period" is linked to these sheets, and
  // each bill to its entry
  function booksBillWise(tally: ExcelBooks) {
    const ENTRIES = "Books entries (Tally)";
    const entries = entryRows(tally, 1_000_000);
    const bills = bookBills(tally.result);
    const sheets = new Map<BookLine, { ws: Sheet; bills: Bills }>();
    const sheet = (name: string, title: string, lines: BookLine[]) => {
      const list = bills.filter((b) => lines.includes(b.line));
      if (!list.length) return;
      const made = billSheet(name, title, BILL_HEADS, BILL_AMOUNT_FROM, list.map((b) => billRow(b, tally)));
      const ws = book.getWorksheet(name);
      list.forEach((b, i) => {
        const to = entries.at.get(`${b.v.src}|${b.v.idx}`);
        if (to === undefined) return;
        const c = ws.getCell(4 + i, 13);
        c.value = { formula: `HYPERLINK("#${quote(ENTRIES)}!A${4 + to}","Entry")`, result: "Entry" };
        c.font = { color: { argb: "FF0563C1" }, underline: true };
      });
      for (const l of lines) sheets.set(l, { ws, bills: made });
    };
    sheet("Books sales bill-wise", "Sales, credit / debit notes and exempt sales in the books (Tally), bill by bill. Credit notes are negative here, so the total is the net turnover. \"Entry\" opens the voucher", ["sales", "notes", "exempt"]);
    sheet("Books ITC bill-wise", "ITC other than RCM in the books (Tally), bill by bill, net of reversals (Reversal Y: reversed by journal). \"Entry\" opens the voucher", ["itc"]);
    sheet("Books RCM bill-wise", "RCM liability and the ITC on it in the books (Tally), bill by bill. \"Entry\" opens the voucher", ["rcmOut", "rcmIn"]);
    if (entries.rows.length)
      billSheet(
        ENTRIES,
        `Every voucher of the year that touches GST ledgers, as entered in Tally (those left out of the figures too): ${tally.sources.map((s) => `${s.file.company}, read ${day(s.file.readAt)}`).join("; ")}${entries.cut ? `. ${entries.cut} vouchers did not fit in this sheet` : ""}`,
        ENTRY_HEADS,
        ENTRY_AMOUNT_FROM,
        entries.rows,
        undefined,
        2
      );

    // "Books by period": each figure from its bills, where they add up to it
    // (with what staff added by hand); else the figure stays, and says so
    const adds = activeBookAdds(state);
    const kept: string[] = [];
    const lineOf = (key: string): BookLine => (key === "itcReversed" ? "itc" : (key as BookLine));
    for (const key of Object.keys(BOOK_KEYS)) {
      const line = lineOf(key);
      const from = sheets.get(line)?.bills;
      const first = bookFirst.get(key);
      if (first === undefined) continue;
      const rev = key === "itcReversed";
      const sign = rev ? -1 : billSign(line);
      const mine = bills.filter((b) => b.line === line && (!rev || b.reversal));
      bookRows.forEach((row, i) => {
        const list = mine.filter((b) => yearly || row.months.includes(b.m));
        const months = yearly ? [null] : row.months.filter((m) => list.some((b) => b.m === m));
        const differs: string[] = [];
        HEADS.forEach((head, j) => {
          if (key === "exempt" && head !== "taxable") return;
          const want = key === "exempt" ? (row.b.exempt ?? 0) : ((row.b[key as keyof BookMonth] as Heads | undefined)?.[head] ?? 0);
          const sum = Math.round(list.reduce((a, b) => a + (rev ? -1 : 1) * b.h[head], 0) * 100) / 100;
          const extra = Math.round(adds.filter((a) => a.key === row.key && a.group === key).reduce((a, x) => a + x.h[head], 0) * 100) / 100;
          if (Math.abs(sum + extra - want) >= 0.02) {
            differs.push(`${HEAD_NAMES[j]} ${sum.toFixed(2)}`);
            return;
          }
          if (!from || !list.length) return;
          const where: { col: number; is: string | number }[] = [{ col: 1, is: LINE_NAMES[line] }, ...(rev ? [{ col: 12, is: "Y" }] : [])];
          const one = (m: string | null) =>
            `${sign === -1 ? "-" : ""}SUMIFS(${from.range(BILL_AMOUNT_FROM + j)},${[...where, ...(m ? [{ col: 2, is: monthNo(m) }] : [])].map((k) => `${from.range(k.col)},${typeof k.is === "number" ? k.is : `"${k.is}"`}`).join(",")})`;
          const formula = months.map(one).join(sign === -1 ? "" : "+");
          amountCell(booksWs, first + i, j + 2, { formula: `${formula}${extra ? `${extra > 0 ? "+" : "-"}${Math.abs(extra)}` : ""}`, result: want });
        });
        if (differs.length) {
          booksWs.getCell(first + i, 7).value = `Not linked: the bills add up to ${differs.join(", ")}. The figure on the Books tab is kept`;
          booksWs.getCell(first + i, 7).font = { color: { argb: RED_TEXT } };
          kept.push(`${BOOK_KEYS[key]}, ${row.name}`);
        }
      });
    }
    booksWs.getColumn(7).width = 60;
    booksWs.getCell(2, 1).value = kept.length
      ? `Linked to the bill-wise sheets of the books, except ${kept.length} figure(s) marked in column G (typed or changed after they came from Tally)`
      : "Every figure is linked to the bill-wise sheets of the books";
  }

  // ── The working's other sheets ──
  for (const sheet of input.extra ?? []) input.addPlain?.(book, sheet, taken);
  return book;
}

export const linkedExcelName = (name: string, gstin: string, fy: number) => `GSTR-9 ${fyLabel(fy)} ${name} ${gstin}.xlsx`.replace(/[\\/:*?"<>|]+/g, " ");
