// Reading the client's files on the server: Excel (.xlsx) and CSV into rows, and the GSTR-2B JSON.
// Old .xls files cannot be read: staff save them as .xlsx or .csv from Excel first (the desk says so).
import ExcelJS from "exceljs";

export type Rows = unknown[][];

function csvRows(text: string): Rows {
  const out: Rows = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === "," || c === "\t" || c === ";") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); out.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); out.push(row); }
  return out;
}

const cellValue = (v: ExcelJS.CellValue): unknown => {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v;
  if (typeof v === "object") {
    const o = v as { result?: unknown; text?: string; richText?: { text: string }[] };
    if ("result" in o) return o.result ?? "";
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.text !== undefined) return o.text;
  }
  return v;
};

/** Every sheet's rows (first sheet first). */
export async function readSheets(buf: Buffer, name: string): Promise<{ sheets: { name: string; rows: Rows }[]; problem?: string }> {
  const lower = name.toLowerCase();
  if (lower.endsWith(".csv") || lower.endsWith(".txt")) return { sheets: [{ name, rows: csvRows(buf.toString("utf-8").replace(/^﻿/, "")) }] };
  if (lower.endsWith(".xls")) return { sheets: [], problem: `${name} is an old Excel file (.xls). Open it in Excel and save it as .xlsx, then upload again.` };
  if (!lower.endsWith(".xlsx") && !lower.endsWith(".xlsm")) return { sheets: [], problem: `${name}: only .xlsx, .csv or .json files can be read.` };
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buf as unknown as ArrayBuffer);
  } catch {
    return { sheets: [], problem: `${name} could not be opened as an Excel file.` };
  }
  const sheets = wb.worksheets.map((ws) => {
    const rows: Rows = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => {
      const vals = (r.values as ExcelJS.CellValue[]).slice(1).map(cellValue);
      rows[n - 1] = vals;
    });
    for (let i = 0; i < rows.length; i++) rows[i] ??= [];
    return { name: ws.name, rows };
  });
  return { sheets };
}

export function readJsonFile(buf: Buffer): unknown {
  return JSON.parse(buf.toString("utf-8").replace(/^﻿/, ""));
}
