import axios from "axios";
import { GSTR1_AND_1A_NAME, GSTR1_AND_1A_PROBLEM, GSTR2A_PROBLEM } from "@/lib/gst-read/sales";
import type { GstRead } from "@/lib/gst-read/types";
import { canStore, COMPRESSIBLE, CONTENT_TYPES, gzip, sha256Hex } from "@/components/compliance/upload";
import { apiError } from "@/components/compliance/types";
import type { PortalSaved } from "@/components/compliance/portal-files";
import { FILE_KIND_LABELS, isMonthlyKind, type Gstr9FileKind } from "@/lib/gstr9";

// Files of a GSTR-9 job (docs/GSTR9.md §6): uploaded straight to storage as
// Compliance files are. A monthly return is read in the browser first; its
// figures make an outside party's working, and its kind and month come
// from the file itself.

// The kind of a return file, from what was read in it
export function kindOfRead(read: GstRead): Gstr9FileKind {
  if (read.form === "GSTR2B") return "GSTR2B_JSON";
  if (read.form === "GSTR3B") return "GSTR3B_PDF";
  // The IMS outward Excel is the GSTR-1A's document detail, kept as its JSON
  if (read.form === "GSTR1A") return read.source === "PDF" ? "GSTR1A_PDF" : "GSTR1A_JSON";
  return read.source === "JSON" ? "GSTR1_JSON" : "GSTR1_PDF";
}

export async function uploadGstr9File(
  jobId: string,
  file: File,
  // Left out: a return file, its kind read from it
  want?: { kind: Gstr9FileKind; month?: string | null }
): Promise<{ kind: Gstr9FileKind; duplicate: boolean; id: string | null }> {
  if (!canStore(file.name)) throw new Error(`${file.name}: upload a PDF, JSON, Excel, CSV, ZIP or image file`);
  if (GSTR1_AND_1A_NAME.test(file.name)) throw new Error(`${file.name}: ${GSTR1_AND_1A_PROBLEM}`);
  let gst: GstRead | null = null;
  if (!want || isMonthlyKind(want.kind)) {
    const { isGstr2aFile, readGstFile } = await import("@/components/compliance/gst-file");
    gst = await readGstFile(file).catch(() => null);
    if (!gst && (await isGstr2aFile(file))) throw new Error(`${file.name}: ${GSTR2A_PROBLEM}`);
    if (!gst && !want) throw new Error(`${file.name}: not a GST return the app can read (GSTR-1, 1A, 3B PDF or 2B JSON)`);
  }
  const kind = want?.kind ?? kindOfRead(gst!);
  // Which GSTINs it shows: the server refuses another party's file
  const { fileGstins } = await import("@/components/compliance/file-gstins");
  const gstins = kind === "TALLY_BOOKS" ? null : await fileGstins(file, gst);
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const contentType = CONTENT_TYPES[extension] ?? file.type;
  const original = await file.arrayBuffer();
  const sha256 = await sha256Hex(original);
  const canGzip = COMPRESSIBLE.includes(contentType) && typeof CompressionStream !== "undefined";

  const send = async (gzipped: boolean) => {
    const body = gzipped ? await gzip(original) : original;
    const meta = { kind, month: gst?.month ?? want?.month ?? null, fileName: file.name.slice(-150), contentType, size: body.byteLength, sha256, gzipped, gst, gstins };
    const { data: link } = await axios.post(`/api/gstr9/jobs/${jobId}/upload-url`, meta);
    if (!link.alreadyStored) {
      const response = await fetch(link.url, { method: "PUT", body, headers: { "Content-Type": contentType, ...(gzipped && { "Content-Encoding": "gzip" }) } });
      if (!response.ok) throw new Error("The file could not be uploaded to storage. Try again");
    }
    return meta;
  };
  let meta;
  try {
    meta = await send(canGzip);
  } catch (error) {
    // The bucket refused the gzip header (CORS): send it as it is
    if (!canGzip || !(error instanceof TypeError)) throw error;
    meta = await send(false);
  }
  const { data } = await axios.post(`/api/gstr9/jobs/${jobId}/files`, meta);
  return { kind, duplicate: !!data.duplicate, id: data.id ?? null };
}

// Files fetched by the GST extension for an outside party, saved on its job
export async function savePortalFiles(jobId: string, files: File[]): Promise<PortalSaved[]> {
  const out: PortalSaved[] = [];
  for (const file of files) {
    try {
      const { kind, duplicate } = await uploadGstr9File(jobId, file);
      out.push({ name: file.name, ok: true, message: duplicate ? "Already saved" : FILE_KIND_LABELS[kind] });
    } catch (e) {
      out.push({ name: file.name, ok: false, message: e instanceof Error && !axios.isAxiosError(e) ? e.message : apiError(e, "Couldn't save it") });
    }
  }
  return out;
}
