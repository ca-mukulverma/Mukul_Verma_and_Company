import { addHeads, Heads, ZERO } from "./types";

// The portal's Table 8A file (GSTR-9 → Table 8A → download, an Excel in a
// ZIP): every 2B document of the year's GSTR-2Bs of April to October next
// year whose date is in the year, with "Actual ITC amount considered for 8A
// summary computation". 8A is the sum of those columns: invoices and debit
// notes added, credit notes taken off. Plain function over the sheets'
// cells (read with ExcelJS in the browser), so it can be tested.

export interface SheetCells {
  name: string;
  // Rows of cells, as ExcelJS gives them (values, rich text, formulas)
  rows: unknown[][];
}

export const TABLE8A_PARTS = ["b2b", "b2ba", "debitNotes", "creditNotes", "notesAmended", "eco", "ecoAmended"] as const;
export type Table8aPart = (typeof TABLE8A_PARTS)[number];

export const TABLE8A_PART_LABELS: Record<Table8aPart, string> = {
  b2b: "B2B invoices",
  b2ba: "B2B invoices amended (B2BA)",
  debitNotes: "Debit notes (CDNR)",
  creditNotes: "Credit notes (CDNR, taken off)",
  notesAmended: "Notes amended (CDNRA)",
  eco: "ECO documents u/s 9(5)",
  ecoAmended: "ECO documents amended",
};

export interface Table8aRead {
  gstin: string | null;
  // "2025-26"
  fy: string | null;
  generatedAt: string | null;
  // 8A: the ITC considered, net (taxable is 0)
  total: Heads;
  // Signed: credit notes negative
  parts: Record<Table8aPart, Heads>;
  documents: number;
  // Documents shown with ITC not available, and why
  notAvailable: { count: number; reasons: string[] };
}

const SHEETS: Record<string, Table8aPart | "notes" | "notesA"> = {
  B2B: "b2b",
  B2BA: "b2ba",
  "B2B-CDNR": "notes",
  "B2B-CDNRA": "notesA",
  ECO: "eco",
  ECOA: "ecoAmended",
};

export function cellText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "object") {
    const o = v as { richText?: { text: string }[]; result?: unknown; text?: unknown };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if ("result" in o) return cellText(o.result);
    if (o.text != null) return String(o.text);
    if (v instanceof Date) return v.toISOString().slice(0, 10);
  }
  return String(v).trim();
}

function amount(v: unknown): number {
  const t = cellText(v).replace(/[,₹\s]/g, "");
  const n = Number(t);
  return t && Number.isFinite(n) ? n : 0;
}

const isAvailability = (t: string) => /^ITC\s+availability$/i.test(t.trim());

export function isTable8a(sheets: SheetCells[]): boolean {
  const names = sheets.map((s) => s.name.trim().toUpperCase());
  return names.includes("B2B") && names.includes("B2B-CDNR") && sheets.some((s) => s.rows.slice(0, 10).some((r) => r.some((c) => /GSTR-8A|table 8A/i.test(cellText(c)))));
}

export function readTable8a(sheets: SheetCells[]): Table8aRead {
  const parts = Object.fromEntries(TABLE8A_PARTS.map((p) => [p, { ...ZERO }])) as Record<Table8aPart, Heads>;
  let documents = 0;
  const notAvailable = { count: 0, reasons: [] as string[] };
  let gstin: string | null = null;
  let fy: string | null = null;
  let generatedAt: string | null = null;

  for (const sheet of sheets) {
    // The Read me sheet carries the year and GSTIN
    for (const row of sheet.rows.slice(0, 12)) {
      const cells = row.map(cellText);
      const value = (label: RegExp) => (cells.some((c) => label.test(c)) ? cells.filter((c) => c && !label.test(c))[0] ?? null : null);
      gstin ??= value(/^GSTIN$/i)?.toUpperCase() ?? null;
      fy ??= value(/^Financial Year$/i);
      generatedAt ??= value(/^Date of generation$/i);
    }
    const kind = SHEETS[sheet.name.trim().toUpperCase()];
    if (!kind) continue;
    // The last heading row with "ITC availability": the four amounts after
    // it are the ITC considered for 8A (integrated, central, state, cess)
    let head = -1;
    for (let i = 0; i < Math.min(sheet.rows.length, 15); i++) if (sheet.rows[i].some((c) => isAvailability(cellText(c)))) head = i;
    if (head < 0) continue;
    const heading = sheet.rows[head].map(cellText);
    const at = heading.findIndex(isAvailability);
    const typeCol = heading.map((h, i) => (/^Note type$/i.test(h) ? i : -1)).filter((i) => i >= 0).pop() ?? -1;
    const reasonCol = heading.findIndex((h) => /^Reason$/i.test(h));
    for (const row of sheet.rows.slice(head + 1)) {
      const avail = cellText(row[at]);
      if (!/^(yes|no)$/i.test(avail)) continue;
      documents++;
      const h: Heads = { taxable: 0, igst: amount(row[at + 1]), cgst: amount(row[at + 2]), sgst: amount(row[at + 3]), cess: amount(row[at + 4]) };
      const credit = typeCol >= 0 && /^C/i.test(cellText(row[typeCol]));
      const signed = credit ? { taxable: 0, igst: -h.igst, cgst: -h.cgst, sgst: -h.sgst, cess: -h.cess } : h;
      const part: Table8aPart = kind === "notes" ? (credit ? "creditNotes" : "debitNotes") : kind === "notesA" ? "notesAmended" : kind;
      parts[part] = addHeads(parts[part], signed);
      if (/^no$/i.test(avail)) {
        notAvailable.count++;
        const reason = reasonCol >= 0 ? cellText(row[reasonCol]) : "";
        if (reason && !notAvailable.reasons.includes(reason)) notAvailable.reasons.push(reason);
      }
    }
  }
  const total = addHeads(...TABLE8A_PARTS.map((p) => parts[p]));
  return { gstin, fy, generatedAt, total: { ...total, taxable: 0 }, parts, documents, notAvailable };
}
