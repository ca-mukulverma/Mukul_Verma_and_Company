import { GSTR1_AND_1A_NAME, GSTR1_AND_1A_PROBLEM, GSTR2A_PROBLEM } from "@/lib/gst-read/sales";
import type { GstRead } from "@/lib/gst-read/types";
import { FORM_LABELS } from "@/lib/gst-read/types";
import { monthLabel } from "@/lib/gst-read/working";
import { allMonths, FILE_KIND_LABELS, fyLabel, type Gstr9FileKind } from "@/lib/gstr9";
import { isImsOutward, readImsOutward, zippedName } from "@/lib/gst-read/ims";
import type { SheetCells } from "@/lib/gst-read/table8a";
import { kindOfRead } from "./upload";

// Any file uploaded on a GSTR-9 (docs/GSTR9.md §6), read in the browser to
// find what it is: a month's return (GSTR-1 / IFF / 1A JSON or PDF, GSTR-3B
// PDF, GSTR-2B JSON), the portal's GSTR-9 PDFs (system-computed, or filed:
// this year's or last year's, and 9C), or the Table 8A Excel. Each is checked
// against the GSTR-9's GSTIN and year before it is kept. A portal ZIP is
// opened and each return file in it taken on its own.

export interface JobRef {
  gstin: string;
  financialYear: number;
}

export type Identified =
  | {
      ok: true;
      file: File;
      kind: Gstr9FileKind;
      // A month's return: its month and what was read
      month: string | null;
      gst: GstRead | null;
      // "GSTR-1 JSON · Apr 2025"
      what: string;
    }
  // returnFile: a GST return (read, or named as one) that doesn't belong here
  | { ok: false; file: File; why: string; returnFile?: boolean };

// A monthly return by its name, as the portal names them (GSTR1A_<GSTIN>_<MMYYYY>.pdf,
// returns_…_R1_….json, IMS_OS_all_R1A_….zip): a PDF, JSON or ZIP like this
// that wasn't read must not be kept as a year file. (An Excel named "GSTR-1
// reco" is a working, and may be.)
export const looksLikeMonthlyReturn = (name: string) =>
  /IMS_OS_/i.test(name) || (/\.(pdf|json|zip)$/i.test(name) && /GSTR\s*-?\s*(1A?|3B|2B)(?![0-9])|_R1A?_|_R3B_|_R2B_|\bIFF\b/i.test(name));

const RETURN_FILE = /\.(json|pdf|xlsx)$/i;

// "2025-26" / "2025-2026" → 2025
const fyStart = (text: string | null | undefined) => {
  const m = /(20\d{2})\s*-\s*\d{2,4}/.exec(text ?? "");
  return m ? Number(m[1]) : null;
};

// The files in a ZIP (a portal ZIP may hold several JSON parts); other files as they are
async function expand(file: File): Promise<File[]> {
  if (!/\.zip$/i.test(file.name)) return [file];
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const inner = Object.values(zip.files).filter((f) => !f.dir && RETURN_FILE.test(f.name));
  if (!inner.length) return [file];
  return Promise.all(
    inner.map(async (f) => {
      const name = zippedName(file.name, f.name);
      const type = /\.json$/i.test(name) ? "application/json" : /\.pdf$/i.test(name) ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      return new File([await f.async("arraybuffer")], name, { type });
    })
  );
}

async function sheetsOf(bytes: ArrayBuffer): Promise<SheetCells[]> {
  const { xlsxSheets } = await import("@/components/compliance/gst-file");
  return xlsxSheets(bytes);
}

async function identifyOne(file: File, job: JobRef): Promise<Identified> {
  const no = (why: string, returnFile = false): Identified => ({ ok: false, file, why: `${file.name}: ${why}`, ...(returnFile && { returnFile }) });
  const yes = (kind: Gstr9FileKind, month: string | null = null, gst: GstRead | null = null, what = FILE_KIND_LABELS[kind]): Identified => ({ ok: true, file, kind, month, gst, what });
  const fy = job.financialYear;
  const bytes = await file.arrayBuffer();

  // A month's return (an Excel: the IMS outward file, a GSTR-1A's B2B documents)
  if (GSTR1_AND_1A_NAME.test(file.name)) return no(GSTR1_AND_1A_PROBLEM, true);
  if (/\.(json|pdf|xlsx)$/i.test(file.name)) {
    const { isGstr2aFile, readGstBytes } = await import("@/components/compliance/gst-file");
    const gst = await readGstBytes(file.name, bytes);
    if (!gst && (await isGstr2aFile(file))) return no(GSTR2A_PROBLEM, true);
    if (gst) {
      const what = `${FORM_LABELS[gst.form]} ${gst.source} · ${monthLabel(gst.month)}${gst.quarterly ? " (quarter)" : ""}`;
      if (gst.gstin !== job.gstin) return no(`${what} of GSTIN ${gst.gstin}, not this GSTR-9's ${job.gstin}`, true);
      if (!allMonths(fy).includes(gst.month)) return no(`${what}: outside FY ${fyLabel(fy)} and April – October ${fy + 1}`, true);
      return yes(kindOfRead(gst), gst.month, gst, what);
    }
  }

  // The portal's GSTR-9 / 9C PDFs
  if (/\.pdf$/i.test(file.name)) {
    const { pdfLines } = await import("@/components/compliance/gst-file");
    const lines = await pdfLines(bytes, 40).catch(() => null);
    if (!lines) return no("the PDF couldn't be read (damaged or protected)");
    const head = lines.slice(0, 25).join("\n");
    const gstin = head.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9])\b/)?.[1] ?? null;
    if (gstin && gstin !== job.gstin) return no(`a GSTR-9 / 9C of GSTIN ${gstin}, not this GSTR-9's ${job.gstin}`);
    const year = fyStart(head);
    const nineC = lines.slice(0, 15).some((l) => /GSTR-?\s*9C\b|Reconciliation\s+Statement/i.test(l));
    const { isGstr9Pdf, readGstr9Pdf } = await import("@/lib/gst-read/gstr9");
    if (nineC || isGstr9Pdf(lines)) {
      if (year === null) return no("a GSTR-9 / 9C PDF, but its financial year wasn't found: upload it under Files for the year with its kind");
      const form = nineC ? "GSTR-9C" : "GSTR-9";
      const system = !nineC && readGstr9Pdf(lines).kind === "system";
      if (system) return year === fy ? yes("R9_SYSTEM_PDF") : no(`the system-computed GSTR-9 of FY ${fyLabel(year)}, not FY ${fyLabel(fy)}`);
      if (year === fy - 1) return yes(nineC ? "PREV_R9C_PDF" : "PREV_R9_PDF");
      if (year === fy) return yes(nineC ? "FILED_R9C_PDF" : "FILED_R9_PDF");
      return no(`a filed ${form} of FY ${fyLabel(year)}: this GSTR-9 is FY ${fyLabel(fy)}`);
    }
  }

  // The Table 8A Excel
  if (/\.xlsx$/i.test(file.name)) {
    const sheets = await sheetsOf(bytes).catch(() => null);
    if (!sheets) return no("the Excel couldn't be opened");
    // The IMS outward file, not read as a GSTR-1A above: why
    if (isImsOutward(sheets)) {
      const ims = readImsOutward(sheets, file.name);
      if (!ims.gstin) return no("the portal's IMS outward file, but the GSTIN is not in its name (it is nowhere else in the file): upload it with the name the portal gave it", true);
      return no("the portal's IMS outward file, but no document in it is reported in GSTR-1A: on the portal choose the return period and GSTR-1A, then download again", true);
    }
    const { isTable8a, readTable8a } = await import("@/lib/gst-read/table8a");
    if (isTable8a(sheets)) {
      const r = readTable8a(sheets);
      if (r.gstin && r.gstin !== job.gstin) return no(`Table 8A of GSTIN ${r.gstin}, not this GSTR-9's ${job.gstin}`);
      const year = fyStart(r.fy);
      if (year !== null && year !== fy) return no(`Table 8A of FY ${fyLabel(year)}, not FY ${fyLabel(fy)}`);
      return yes("TABLE_8A");
    }
  }

  if (looksLikeMonthlyReturn(file.name)) return no("named as a monthly return, but the app couldn't read it (damaged, protected, or a layout it doesn't know): it can't be used as it is", true);
  return no("not a return the app recognises: upload it under Files for the year with its kind");
}

export async function identifyFiles(files: File[], job: JobRef): Promise<Identified[]> {
  const out: Identified[] = [];
  for (const file of files) {
    let parts: File[];
    try {
      parts = await expand(file);
    } catch {
      out.push({ ok: false, file, why: `${file.name}: the ZIP couldn't be opened` });
      continue;
    }
    for (const part of parts) {
      try {
        out.push(await identifyOne(part, job));
      } catch {
        out.push({ ok: false, file: part, why: `${part.name}: couldn't be read`, ...(looksLikeMonthlyReturn(part.name) && { returnFile: true }) });
      }
    }
  }
  return out;
}
