import { addHeads, emptySales, Heads, round2, SalesRead } from "./types";
import { cellText, type SheetCells } from "./table8a";

// The GST portal's IMS outward supplies file (Invoice Management System →
// Outward supplies → download, an Excel in a ZIP named like
// IMS_OS_all_R1A_<GSTIN>_<date>): every B2B document of one return period
// reported in GSTR-1 / 1A / IFF, as the recipients see it, with what each
// recipient did with it (accepted, rejected, pending, no action). Filtered
// to GSTR-1A ("R1A") it is the GSTR-1A's B2B detail: invoices (table 4 /
// 6B / 6C), amended invoices (9A), credit / debit notes (9B) and amended
// notes (9C). It has no B2C, exempt, export or advance figures (those are
// only in the GSTR-1A PDF) and no tax rate (worked out from tax ÷ value).
// Plain functions over the sheets' cells, read with ExcelJS in the browser
// (figures) and on the server (documents for the GSTR-9 register).

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ImsTable = "4" | "9A" | "9B" | "9C" | "15" | "15A";

export interface ImsDoc {
  table: ImsTable;
  // The recipient's GSTIN (table 15: the recipient's too)
  gstin: string;
  name: string;
  num: string;
  // ISO date
  date: string | null;
  // Amendments: the document amended
  orig?: string;
  origDate?: string | null;
  // Invoice type as the portal words it (Regular, SEZ supplies with payment…)
  type: string;
  // Notes: credit or debit
  note?: "C" | "D";
  h: Heads;
  // "2026-11"
  period: string | null;
  // GSTR1, GSTR1A or IFF
  form: "GSTR1" | "GSTR1A" | "IFF" | null;
  // Accepted, Rejected, Pending, No Action
  status: string;
  remarks: string;
}

export interface ImsRead {
  // The supplier's GSTIN: from the file name (the sheets name only recipients)
  gstin: string | null;
  // "2026-11": the return period the file was downloaded for
  month: string | null;
  docs: ImsDoc[];
}

const SHEET_TABLE: [RegExp, ImsTable][] = [
  [/^table\s*4/i, "4"],
  [/^table\s*9a/i, "9A"],
  [/^table\s*9b/i, "9B"],
  [/^table\s*9c/i, "9C"],
  [/^table\s*15a/i, "15A"],
  [/^table\s*15(?!a)/i, "15"],
];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");

export function isImsOutward(sheets: SheetCells[]): boolean {
  return sheets.some((s) => s.rows.slice(0, 5).some((r) => r.some((c) => /Invoice Management System\s*-\s*Outward/i.test(cellText(c)))));
}

// "November - 26" → "2026-11"
function periodOf(text: string): string | null {
  const m = /^([A-Za-z]+)\s*-\s*(\d{2,4})$/.exec(text.trim());
  if (!m) return null;
  const i = MONTHS.findIndex((x) => x.startsWith(m[1].toLowerCase().slice(0, 3)));
  if (i < 0) return null;
  const year = m[2].length === 2 ? 2000 + Number(m[2]) : Number(m[2]);
  return `${year}-${pad(i + 1)}`;
}

// "01-11-2026" → "2026-11-01" (a date cell too)
function dateOf(v: unknown): string | null {
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(cellText(v));
  return m ? `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}` : null;
}

function amount(v: unknown): number {
  const t = cellText(v).replace(/[,₹\s]/g, "");
  const n = Number(t);
  return t && Number.isFinite(n) ? n : 0;
}

const norm = (t: string) => t.toLowerCase().replace(/\(₹\)|₹/g, "").replace(/[^a-z0-9]+/g, " ").trim();

function formOf(t: string): ImsDoc["form"] {
  const x = t.replace(/\s+/g, "").toUpperCase();
  if (x === "GSTR-1A" || x === "GSTR1A") return "GSTR1A";
  if (x === "GSTR-1" || x === "GSTR1") return "GSTR1";
  if (x === "IFF") return "IFF";
  return null;
}

// The Excel in a ZIP, named with the ZIP's name where only that has the GSTIN
// (the file's own cells name only the recipients)
const GSTIN_IN_NAME = /(?<![0-9A-Z])\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z](?![0-9A-Z])/;
export const zippedName = (zip: string, inner: string) => {
  const name = inner.split("/").pop() ?? inner;
  return /\.xlsx$/i.test(name) && !GSTIN_IN_NAME.test(name.toUpperCase()) && GSTIN_IN_NAME.test(zip.toUpperCase()) ? `${zip.replace(/\.zip$/i, "")}_${name}` : name;
};

// A saved file's name with its GSTIN: a client's files are renamed when saved,
// and the IMS Excel has its GSTIN nowhere but in its name
export const nameWithGstin = (fileName: string, gstin: string | null | undefined) => (gstin && !GSTIN_IN_NAME.test(fileName.toUpperCase()) ? `${gstin}_${fileName}` : fileName);

export function readImsOutward(sheets: SheetCells[], fileName = ""): ImsRead {
  const gstin = fileName.toUpperCase().match(GSTIN_IN_NAME)?.[0] ?? null;
  // The summary's "Financial Year - 2026-27" and "Return Period - November"
  let month: string | null = null;
  for (const s of sheets) {
    const texts = s.rows.slice(0, 8).flat().map(cellText);
    const fy = texts.map((t) => /Financial Year\s*-\s*(20\d{2})/i.exec(t)?.[1]).find(Boolean);
    const rp = texts.map((t) => /Return Period\s*-\s*([A-Za-z]+)/i.exec(t)?.[1]).find(Boolean);
    if (fy && rp) {
      const i = MONTHS.findIndex((x) => x.startsWith(rp.toLowerCase().slice(0, 3)));
      if (i >= 0) month = `${i + 1 >= 4 ? Number(fy) : Number(fy) + 1}-${pad(i + 1)}`;
      break;
    }
  }

  const docs: ImsDoc[] = [];
  for (const s of sheets) {
    const table = SHEET_TABLE.find(([re]) => re.test(s.name.trim()))?.[1];
    if (!table) continue;
    // The header row: the one naming the GSTIN column
    const at = s.rows.findIndex((r) => r.some((c) => /^(recipient|supplier)\s+gstin$/i.test(cellText(c))));
    if (at < 0) continue;
    const head = s.rows[at].map((c) => norm(cellText(c)));
    const col = (...names: string[]) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
    const c = {
      gstin: table === "15" || table === "15A" ? col("recipient gstin") : col("recipient gstin"),
      name: col("trade legal name", "recipient name"),
      num: table === "9A" ? col("revised invoice number") : table === "9C" ? col("revised note number") : table === "15A" ? col("revised document number") : col("invoice number", "note number", "document number"),
      date: table === "9A" ? col("revised invoice date") : table === "9C" ? col("revised note date") : table === "15A" ? col("revised document date") : col("invoice date", "note date", "document date"),
      orig: table === "9A" ? col("original invoice number") : table === "9C" ? col("original note number") : table === "15A" ? col("document number") : -1,
      origDate: table === "9A" ? col("original invoice date") : table === "9C" ? col("original note date") : table === "15A" ? col("document date") : -1,
      type: col("revised invoice type", "invoice type", "revised note supply type", "note supply type"),
      note: col("note type"),
      taxable: col("total taxable value", "revised taxable value", "revised total taxable value", "taxable value"),
      igst: col("integrated tax"),
      cgst: col("central tax"),
      sgst: col("state ut tax"),
      cess: col("cess"),
      period: col("return period"),
      form: col("reported in form"),
      status: col("status"),
      remarks: col("remarks by recipient"),
    };
    const get = (r: unknown[], i: number) => (i >= 0 ? r[i] : undefined);
    for (const r of s.rows.slice(at + 1)) {
      const g = cellText(get(r, c.gstin)).toUpperCase();
      // The header repeats under itself; data rows start with a GSTIN
      if (!/^\d{2}[A-Z0-9]{13}$/.test(g)) continue;
      const noteType = cellText(get(r, c.note)).toLowerCase();
      docs.push({
        table,
        gstin: g,
        name: cellText(get(r, c.name)),
        num: cellText(get(r, c.num)),
        date: dateOf(get(r, c.date)),
        ...(c.orig >= 0 && { orig: cellText(get(r, c.orig)), origDate: dateOf(get(r, c.origDate)) }),
        type: cellText(get(r, c.type)),
        ...(c.note >= 0 && noteType && { note: noteType.startsWith("d") ? ("D" as const) : ("C" as const) }),
        h: { taxable: amount(get(r, c.taxable)), igst: amount(get(r, c.igst)), cgst: amount(get(r, c.cgst)), sgst: amount(get(r, c.sgst)), cess: amount(get(r, c.cess)) },
        period: periodOf(cellText(get(r, c.period))),
        form: formOf(cellText(get(r, c.form))),
        status: cellText(get(r, c.status)),
        remarks: cellText(get(r, c.remarks)),
      });
    }
  }
  if (!month) month = docs.find((d) => d.period)?.period ?? null;
  return { gstin, month, docs };
}

// The portal's invoice types (as worded in the IMS file) → GSTR-1 JSON's
const INV_TYPE: [RegExp, string][] = [
  [/sez.*with\s*payment/i, "SEWP"],
  [/sez.*without\s*payment/i, "SEWOP"],
  [/deemed/i, "DE"],
  [/intra.*igst|cbw/i, "CBW"],
];
const invType = (t: string) => INV_TYPE.find(([re]) => re.test(t))?.[1] ?? "R";
const EXPORT_TYPES = new Set(["SEWP", "SEWOP", "DE"]);

// Tax ÷ value → the nearest GST rate
function rateOf(h: Heads): number {
  if (Math.abs(h.taxable) < 0.01) return 0;
  const r = ((h.igst + h.cgst + h.sgst) / h.taxable) * 100;
  const rates = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
  return rates.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a), 0);
}

const forForm = (read: ImsRead, form: "GSTR1A" | "GSTR1") => read.docs.filter((d) => (form === "GSTR1" ? d.form === "GSTR1" || d.form === "IFF" : d.form === form));

// The GSTR-1A's figures from the file, in the working's rows: B2B (SEZ and
// deemed exports as exports), credit and debit notes. Amendments (9A / 9C)
// give the amended documents only, not their difference: flagged, their
// difference being in the GSTR-1A PDF. null: no GSTR-1A document in it.
export function imsSalesRead(read: ImsRead): SalesRead | null {
  const docs = forForm(read, "GSTR1A").filter((d) => d.table !== "15" && d.table !== "15A");
  const month = read.month ?? docs.find((d) => d.period)?.period ?? null;
  if (!docs.length || !read.gstin || !month) return null;
  const rows = emptySales();
  for (const d of docs) {
    if (d.table === "4") {
      if (EXPORT_TYPES.has(invType(d.type))) rows.exports = addHeads(rows.exports, d.h);
      else rows.b2b = addHeads(rows.b2b, d.h);
    } else if (d.table === "9B") {
      if (d.note === "D") rows.debitNotes = addHeads(rows.debitNotes, d.h);
      else rows.creditNotes = addHeads(rows.creditNotes, d.h);
    }
  }
  const rejected = docs.filter((d) => /reject/i.test(d.status));
  return {
    form: "GSTR1A",
    source: "IMS",
    gstin: read.gstin,
    month,
    quarterly: false,
    arn: null,
    filedAt: null,
    rows,
    notesNetted: false,
    hasAmendments: docs.some((d) => d.table === "9A" || d.table === "9C"),
    unbalanced: false,
    ims: {
      documents: docs.length,
      rejected: rejected.slice(0, 20).map((d) => ({ gstin: d.gstin, num: d.num, date: d.date, taxable: round2(d.h.taxable) })),
      rejectedCount: rejected.length,
    },
  };
}

// The file's documents of one form as a GSTR-1 JSON (b2b, b2ba, cdnr,
// cdnra), so the GSTR-9 register reads them as it reads the portal's JSON
export function imsAsGstr1Json(read: ImsRead, form: "GSTR1A" | "GSTR1" = "GSTR1A"): any | null {
  const docs = forForm(read, form);
  const month = read.month ?? docs.find((d) => d.period)?.period;
  if (!docs.length || !read.gstin || !month) return null;
  const ddmmyyyy = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : undefined);
  const item = (h: Heads) => [{ num: 1, itm_det: { rt: rateOf(h), txval: h.taxable, iamt: h.igst, camt: h.cgst, samt: h.sgst, csamt: h.cess } }];
  const byParty = (list: ImsDoc[], make: (d: ImsDoc) => any, key: "inv" | "nt") => {
    const out = new Map<string, any[]>();
    for (const d of list) out.set(d.gstin, [...(out.get(d.gstin) ?? []), make(d)]);
    return [...out.entries()].map(([ctin, docs]) => ({ ctin, [key]: docs }));
  };
  const inv = (d: ImsDoc) => ({ inum: d.num, idt: ddmmyyyy(d.date), inv_typ: invType(d.type), rchrg: "N", itms: item(d.h), ...(d.orig !== undefined && { oinum: d.orig, oidt: ddmmyyyy(d.origDate) }) });
  const nt = (d: ImsDoc) => ({ nt_num: d.num, nt_dt: ddmmyyyy(d.date), ntty: d.note ?? "C", inv_typ: invType(d.type), rchrg: "N", itms: item(d.h), ...(d.orig !== undefined && { ont_num: d.orig, ont_dt: ddmmyyyy(d.origDate) }) });
  return {
    gstin: read.gstin,
    fp: `${month.slice(5, 7)}${month.slice(0, 4)}`,
    b2b: byParty(docs.filter((d) => d.table === "4"), inv, "inv"),
    b2ba: byParty(docs.filter((d) => d.table === "9A"), inv, "inv"),
    cdnr: byParty(docs.filter((d) => d.table === "9B"), nt, "nt"),
    cdnra: byParty(docs.filter((d) => d.table === "9C"), nt, "nt"),
  };
}
