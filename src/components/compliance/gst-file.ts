import JSZip from "jszip";
import { GstRead, isGstr2aJson, pageLines, readGstJson, readGstPdf, TextPiece } from "@/lib/gst-read";
import { zippedName } from "@/lib/gst-read/ims";
import type { SheetCells } from "@/lib/gst-read/table8a";

// Reads the figures of a GST return file in the browser (see lib/gst-read):
// JSON files are parsed, PDFs are read as text lines with pdf.js.

export async function pdfLines(data: ArrayBuffer | Uint8Array, maxPages = 30): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
  const doc = await pdfjs.getDocument({ data: data instanceof Uint8Array ? data : new Uint8Array(data) }).promise;
  const lines: string[] = [];
  try {
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const content = await (await doc.getPage(n)).getTextContent();
      lines.push(...pageLines(content.items.filter((i): i is TextPiece & typeof i => "str" in i)));
    }
  } finally {
    await doc.destroy();
  }
  return lines;
}

// An Excel's sheets as cells (ExcelJS), for the portal's Excel downloads
export async function xlsxSheets(data: ArrayBuffer): Promise<SheetCells[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data);
  return wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => {
      rows[n - 1] = (r.values as unknown[]).slice(1);
    });
    return { name: ws.name, rows: Array.from(rows, (r) => r ?? []) };
  });
}

export async function readGstBytes(name: string, data: ArrayBuffer): Promise<GstRead | null> {
  const lower = name.toLowerCase();
  try {
    if (lower.endsWith(".json")) return readGstJson(JSON.parse(new TextDecoder().decode(data)), name);
    if (lower.endsWith(".pdf")) return readGstPdf(await pdfLines(data));
    // The IMS outward supplies Excel: a GSTR-1A's B2B documents
    if (lower.endsWith(".xlsx")) {
      const sheets = await xlsxSheets(data);
      const { isImsOutward, readImsOutward, imsSalesRead } = await import("@/lib/gst-read/ims");
      return isImsOutward(sheets) ? imsSalesRead(readImsOutward(sheets, name)) : null;
    }
    if (lower.endsWith(".zip")) {
      // A portal ZIP holds one return file
      const zip = await JSZip.loadAsync(data);
      const inner = Object.values(zip.files).filter((f) => !f.dir && /\.(json|pdf|xlsx)$/i.test(f.name));
      if (inner.length !== 1) return null;
      return readGstBytes(zippedName(name, inner[0].name), await inner[0].async("arraybuffer"));
    }
  } catch {
    // Not a return this app reads (damaged, protected or another kind of file)
  }
  return null;
}

export async function readGstFile(file: File): Promise<GstRead | null> {
  if (!/\.(json|pdf|zip|xlsx)$/i.test(file.name)) return null;
  return readGstBytes(file.name, await file.arrayBuffer());
}

// A GSTR-2A JSON (or its ZIP): it looks like a GSTR-1 but holds purchases, so
// it must not be saved as a return
export async function isGstr2aFile(file: File): Promise<boolean> {
  try {
    if (/\.json$/i.test(file.name)) return isGstr2aJson(JSON.parse(await file.text()), file.name);
    if (/\.zip$/i.test(file.name)) {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      const inner = Object.values(zip.files).filter((f) => !f.dir && /\.json$/i.test(f.name));
      if (inner.length !== 1) return false;
      return isGstr2aJson(JSON.parse(await inner[0].async("string")), `${file.name} ${inner[0].name}`);
    }
  } catch {
    // Not a JSON or ZIP that opens
  }
  return false;
}
