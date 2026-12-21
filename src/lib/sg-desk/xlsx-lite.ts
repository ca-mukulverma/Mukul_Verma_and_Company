// A quick .xlsx reader: values only, straight out of the sheets' XML. The
// GST offline-tool workbook (GSTR-1 template) has ~30 sheets formatted
// down to row 20,000; exceljs takes minutes over it, this takes a second.
// Sheets can be picked by name so the rest are never parsed. Browser and
// tests (jszip).
import type { Cell, Sheets } from "./excel";

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? _;
  });
}

const textOf = (xml: string) => {
  let s = "";
  for (const m of xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) s += m[1];
  return unescapeXml(s);
};

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** The sheets of an .xlsx as rows of cells (as readSheets gives); only the sheets `want` accepts, when given. */
export async function readXlsxLite(buffer: ArrayBuffer | Uint8Array, want?: (name: string) => boolean): Promise<Sheets> {
  const JSZip = (await import("jszip")).default;
  const zip = await JSZip.loadAsync(buffer);
  const file = (p: string) => zip.file(p) ?? zip.file(p.replace(/^\//, "")) ?? null;
  const wb = await file("xl/workbook.xml")?.async("string");
  if (!wb) throw new Error("not an Excel workbook");
  const rels = (await file("xl/_rels/workbook.xml.rels")?.async("string")) ?? "";
  const target = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\s[^>]*>/g)) {
    const id = attr(m[0], "Id");
    const t = attr(m[0], "Target");
    if (id && t) target.set(id, t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  const shared: string[] = [];
  const sst = await file("xl/sharedStrings.xml")?.async("string");
  if (sst) for (const m of sst.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(textOf(m[1]));

  const out: Sheets = {};
  for (const m of wb.matchAll(/<sheet\s[^>]*>/g)) {
    const name = unescapeXml(attr(m[0], "name") ?? "");
    if (want && !want(name)) continue;
    const rid = attr(m[0], "r:id");
    const path = rid ? target.get(rid) : null;
    const xml = path ? await file(path)?.async("string") : null;
    const rows: Cell[][] = [];
    if (xml) {
      for (const c of xml.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const body = c[2];
        if (!body) continue;
        const head = ` ${c[1]}`;
        const ref = attr(head, "r");
        if (!ref) continue;
        const t = attr(head, "t");
        const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
        let value: Cell;
        if (t === "s") value = v === undefined ? null : shared[Number(v)] ?? "";
        else if (t === "inlineStr") value = textOf(body);
        else if (t === "str") value = v === undefined ? null : unescapeXml(v);
        else if (t === "b") value = v === "1";
        else if (t === "e") value = null;
        else if (v === undefined) continue;
        else value = Number(v);
        const r = Number(/\d+/.exec(ref)?.[0] ?? 0) - 1;
        const col = colIndex(ref);
        if (r < 0 || col < 0) continue;
        while (rows.length <= r) rows.push([]);
        const line = rows[r];
        while (line.length <= col) line.push(null);
        line[col] = value;
      }
    }
    out[name] = rows;
  }
  return out;
}

/** An .xls or .xlsx, values only, quickly (the .xls through xls.ts). */
export async function readExcelQuick(buffer: ArrayBuffer, want?: (name: string) => boolean): Promise<Sheets> {
  const { isCompoundFile, readXls } = await import("./xls");
  const head = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 512));
  if (isCompoundFile(head)) {
    const all = readXls(buffer);
    return want ? Object.fromEntries(Object.entries(all).filter(([n]) => want(n))) : all;
  }
  return readXlsxLite(buffer, want);
}
