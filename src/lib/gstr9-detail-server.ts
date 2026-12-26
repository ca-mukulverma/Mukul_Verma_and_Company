import { gunzipSync, gzipSync } from "zlib";
import JSZip from "jszip";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { utcDate } from "@/lib/compliance-periods";
import { putObject, readObject, downloadUrl } from "@/lib/r2";
import type { GstRead } from "@/lib/gst-read/types";
import { buildGstr1Detail, buildGstr2bDetail, type ReturnFile } from "@/lib/gst-read/detail";
import { nameWithGstin, zippedName } from "@/lib/gst-read/ims";
import type { JobDetail } from "@/lib/gstr9-detail";

// Reads a job's stored GSTR-1 (and 1A) and GSTR-2B JSONs, of the year and
// of April – October next year, invoice by invoice (lib/gst-read/detail.ts),
// and keeps the result on the job. The documents themselves (for matching
// with the books) are kept in storage, as they can be large.

interface Stored {
  storageKey: string;
  gzipped: boolean;
  fileName: string;
  createdAt: Date;
  kind: "sales" | "2b";
}

const docsKey = (jobId: string) => `gstr9/${jobId}/detail-docs.json.gz`;

function kindOf(read: GstRead | null | undefined): Stored["kind"] | null {
  if (!read) return null;
  if (read.form === "GSTR2B") return "2b";
  if ((read.form === "GSTR1" || read.form === "IFF" || read.form === "GSTR1A") && (read.source === "JSON" || read.source === "IMS")) return "sales";
  return null;
}

async function storedFiles(job: { id: string; clientId: string | null; financialYear: number }): Promise<Stored[]> {
  const fy = job.financialYear;
  if (job.clientId) {
    const docs = await prisma.complianceDocument.findMany({
      where: { clientId: job.clientId, gstMonth: { gte: utcDate(fy, 4), lte: utcDate(fy + 1, 10) }, gst: { not: Prisma.DbNull } },
      select: { storageKey: true, gzipped: true, fileName: true, createdAt: true, gst: true },
    });
    return docs.flatMap((d) => {
      const kind = kindOf(d.gst as unknown as GstRead);
      return kind ? [{ storageKey: d.storageKey, gzipped: d.gzipped, fileName: nameWithGstin(d.fileName, (d.gst as unknown as GstRead).gstin), createdAt: d.createdAt, kind }] : [];
    });
  }
  const files = await prisma.gstr9File.findMany({
    where: { jobId: job.id, kind: { in: ["GSTR1_JSON", "GSTR1A_JSON", "GSTR2B_JSON"] } },
    select: { storageKey: true, gzipped: true, fileName: true, createdAt: true, kind: true },
  });
  return files.map((f) => ({ storageKey: f.storageKey, gzipped: f.gzipped, fileName: f.fileName, createdAt: f.createdAt, kind: f.kind === "GSTR2B_JSON" ? "2b" : "sales" }));
}

// The GSTR-1 / 1A / 2B JSON files the detail is read from: how many, and
// when the last was saved (a detail read before that is out of date)
export async function jsonFiles(job: { id: string; clientId: string | null; financialYear: number }) {
  const stored = await storedFiles(job);
  const latest = stored.reduce<Date | null>((a, f) => (!a || f.createdAt > a ? f.createdAt : a), null);
  return { count: stored.length, latestAt: latest ? latest.toISOString() : null };
}

// The IMS outward Excel's GSTR-1A documents, as a GSTR-1A JSON (named so
// the register reads it after its month's GSTR-1)
async function imsJson(fileName: string, bytes: Buffer | ArrayBuffer, createdAt: string): Promise<ReturnFile[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as ArrayBuffer);
  const sheets = wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => {
      rows[n - 1] = (r.values as unknown[]).slice(1);
    });
    return { name: ws.name, rows: Array.from(rows, (r) => r ?? []) };
  });
  const { isImsOutward, readImsOutward, imsAsGstr1Json } = await import("@/lib/gst-read/ims");
  if (!isImsOutward(sheets)) return [];
  const data = imsAsGstr1Json(readImsOutward(sheets, fileName), "GSTR1A");
  return data ? [{ fileName: `IMS_R1A_${fileName}`, createdAt, data }] : [];
}

// The JSON(s) in a stored file: a JSON, a portal ZIP holding JSONs, or the
// IMS outward Excel (in its ZIP or not)
async function jsonsOf(f: Stored): Promise<ReturnFile[]> {
  let bytes = await readObject(f.storageKey);
  if (f.gzipped) bytes = gunzipSync(bytes);
  const createdAt = f.createdAt.toISOString();
  if (/\.xlsx$/i.test(f.fileName)) return imsJson(f.fileName, bytes, createdAt);
  if (/\.zip$/i.test(f.fileName)) {
    const zip = await JSZip.loadAsync(bytes);
    const out: ReturnFile[] = [];
    for (const inner of Object.values(zip.files)) {
      if (inner.dir) continue;
      if (/\.xlsx$/i.test(inner.name)) out.push(...(await imsJson(zippedName(f.fileName, inner.name), await inner.async("nodebuffer"), createdAt)));
      if (!/\.json$/i.test(inner.name)) continue;
      out.push({ fileName: inner.name, createdAt, data: JSON.parse(await inner.async("string")) });
    }
    return out;
  }
  return [{ fileName: f.fileName, createdAt, data: JSON.parse(bytes.toString("utf8")) }];
}

async function inBatches<T, R>(list: T[], size: number, run: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < list.length; i += size) out.push(...(await Promise.all(list.slice(i, i + size).map(run))));
  return out;
}

export async function buildJobDetail(job: { id: string; clientId: string | null; financialYear: number }, userName: string): Promise<JobDetail> {
  const stored = await storedFiles(job);
  const errors: string[] = [];
  const gstinOfJob = (await prisma.gstr9Job.findUniqueOrThrow({ where: { id: job.id }, select: { gstin: true } })).gstin.toUpperCase();
  const read = await inBatches(stored, 6, async (f) => {
    try {
      // Another party's file saved before uploads were checked: left out
      const files = await jsonsOf(f);
      const own = files.filter((x) => {
        const gstin = String(x.data?.gstin ?? x.data?.data?.gstin ?? "").toUpperCase();
        if (!gstin || gstin === gstinOfJob) return true;
        errors.push(`${f.fileName}: of GSTIN ${gstin}, not ${gstinOfJob}. It is left out: remove it from the saved files`);
        return false;
      });
      return { kind: f.kind, files: own };
    } catch (e) {
      errors.push(`${f.fileName}: ${e instanceof Error ? e.message : "could not be read"}`);
      return { kind: f.kind, files: [] as ReturnFile[] };
    }
  });
  const sales = read.filter((r) => r.kind === "sales").flatMap((r) => r.files);
  const twoB = read.filter((r) => r.kind === "2b").flatMap((r) => r.files);
  const g1 = buildGstr1Detail(job.financialYear, sales);
  const g2 = buildGstr2bDetail(job.financialYear, twoB);
  await putObject(docsKey(job.id), gzipSync(Buffer.from(JSON.stringify({ sales: g1.docs, purchases: g2.docs, bills: g1.bills }))), "application/gzip");
  const detail: JobDetail = {
    builtAt: new Date().toISOString(),
    builtBy: userName,
    files: { sales: sales.length, twoB: twoB.length },
    errors,
    gstinChecked: true,
    no2a: true,
    bills: true,
    gstr1: g1.detail,
    gstr2b: g2.detail,
    docs: { sales: g1.docs.length, purchases: g2.docs.length },
  };
  await prisma.gstr9Job.update({ where: { id: job.id }, data: { detail: detail as unknown as Prisma.InputJsonValue, detailAt: new Date() } });
  return detail;
}

// A short-lived link to the documents (gzipped JSON) for the browser
export const detailDocsUrl = (jobId: string) => downloadUrl(docsKey(jobId), "detail-docs.json.gz", 1800);
