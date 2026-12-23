import type { GstRead } from "@/lib/gst-read/types";
import { isImsOutward, readImsOutward, zippedName } from "@/lib/gst-read/ims";
import { isTable8a, readTable8a } from "@/lib/gst-read/table8a";
import { gstinsIn, type FileGstins } from "@/lib/gstin-check";
import { pdfLines, xlsxSheets } from "./gst-file";

// Which GSTINs a file shows, read in the browser before it is uploaded (the
// check itself: lib/gstin-check.ts). A ZIP is opened: each file in it counts.

const MAX = 50;

async function one(name: string, data: ArrayBuffer): Promise<FileGstins> {
  const lower = name.toLowerCase();
  let owner: string | null = null;
  let gstins: string[] = [];
  const list = !lower.endsWith(".pdf");
  try {
    if (lower.endsWith(".pdf")) {
      const lines = await pdfLines(data);
      gstins = gstinsIn(lines.join("\n"));
      // A GST return names its form and its GSTIN at the top
      const head = lines.slice(0, 25).join("\n");
      if (/GSTR\s*-?\s*[1-9]/i.test(head)) owner = gstinsIn(head)[0] ?? null;
    } else if (lower.endsWith(".json")) {
      const text = new TextDecoder().decode(data);
      const json = JSON.parse(text);
      const own = json?.gstin ?? json?.data?.gstin;
      owner = typeof own === "string" ? (gstinsIn(own)[0] ?? null) : null;
      gstins = gstinsIn(text);
    } else if (lower.endsWith(".xlsx")) {
      const sheets = await xlsxSheets(data);
      if (isImsOutward(sheets)) owner = readImsOutward(sheets, name).gstin;
      else if (isTable8a(sheets)) owner = readTable8a(sheets).gstin?.toUpperCase() ?? null;
      gstins = gstinsIn(JSON.stringify(sheets.map((s) => s.rows)));
      // Its cells name only the recipients: without its GSTIN it can't be checked
      if (!owner && isImsOutward(sheets)) gstins = [];
    } else if (lower.endsWith(".csv")) gstins = gstinsIn(new TextDecoder().decode(data));
  } catch {
    // Scanned, protected or damaged: only its name is left
  }
  if (!owner && !gstins.length) gstins = gstinsIn(name);
  return { name: name.slice(-150), owner, gstins: gstins.slice(0, MAX), list };
}

export async function fileGstins(file: File, gst?: GstRead | null): Promise<FileGstins[]> {
  // Read already as a return
  if (gst) return [{ name: file.name.slice(-150), owner: gst.gstin, gstins: [gst.gstin], list: false }];
  const data = await file.arrayBuffer();
  if (!/\.zip$/i.test(file.name)) return [await one(file.name, data)];
  const out: FileGstins[] = [];
  const open = async (zipName: string, bytes: ArrayBuffer, depth: number): Promise<void> => {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(bytes);
    for (const f of Object.values(zip.files)) {
      const base = f.name.split("/").pop() ?? f.name;
      if (f.dir || f.name.startsWith("__MACOSX/") || base.startsWith(".")) continue;
      const inner = await f.async("arraybuffer");
      if (/\.zip$/i.test(base) && depth < 2) await open(base, inner, depth + 1);
      else out.push(await one(zippedName(zipName, f.name), inner));
    }
  };
  try {
    await open(file.name, data, 0);
  } catch {
    // Password-protected or damaged
    return [{ name: file.name.slice(-150), owner: null, gstins: gstinsIn(file.name), list: true }];
  }
  return out.length ? out : [{ name: file.name.slice(-150), owner: null, gstins: gstinsIn(file.name), list: true }];
}

// Several files uploaded one by one: each refused one is told with its
// reason, and the others still go in
export async function uploadEach(files: File[], upload: (file: File) => Promise<unknown>, reason: (error: unknown) => string) {
  let added = 0;
  const problems: string[] = [];
  for (const file of files) {
    try {
      await upload(file);
      added++;
    } catch (error) {
      problems.push(`${file.name}: ${reason(error)}`);
    }
  }
  return { added, problems };
}
