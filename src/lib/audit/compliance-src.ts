// GSTR-2B and filed GSTR-1 JSON files MVC already keeps in Compliance (portal download queue, uploads, extension):
// the Audit Desk uses them directly, so nobody downloads them again for the audit. Found by the client's link in
// Control Centre (Portal client) or by its GSTIN. The list is cached two hours in Redis, so the agent's rounds do
// not keep waking the database.
import { gunzipSync } from "zlib";
import { prisma } from "@/lib/prisma";
import { readObject } from "@/lib/r2";
import { redis } from "@/lib/redis";
import type { Gstr3bRead } from "@/lib/gst-read/types";

export interface CDoc { id: string; kind: "2b" | "gstr1"; month: string; at: string; key: string; gzipped: boolean; name: string }

const TTL = 2 * 3600;
const GSTIN_RE = /^\d{2}[A-Z0-9]{13}$/;

/** fresh: skip the cached list and read the database (a person asked to refresh); the cache is renewed. */
export async function complianceDocs(code: string, gstin: string, fresh = false): Promise<CDoc[]> {
  const g = (gstin || "").toUpperCase();
  const ck = `audit:cdocs:${code}:${g}`;
  if (!fresh) {
    try {
      const hit = await redis.get(ck);
      if (hit) return JSON.parse(hit) as CDoc[];
    } catch { /* no Redis: read the database */ }
  }
  const desk = await prisma.deskClient.findUnique({ where: { code }, select: { clientId: true } }).catch(() => null);
  const or: object[] = [];
  if (desk?.clientId) or.push({ clientId: desk.clientId });
  if (GSTIN_RE.test(g)) or.push({ gst: { path: ["gstin"], equals: g } });
  if (!or.length) return [];
  const rows = await prisma.complianceDocument.findMany({
    where: { kind: { in: ["GSTR2B_JSON", "RETURN_JSON"] }, OR: or },
    orderBy: { createdAt: "desc" },
    take: 400,
    select: { id: true, kind: true, gst: true, gstMonth: true, storageKey: true, gzipped: true, fileName: true, createdAt: true },
  });
  const out: CDoc[] = [];
  for (const r of rows) {
    const info = (r.gst ?? {}) as { form?: string; month?: string; gstin?: string };
    // another registration of the same party: not this one
    if (GSTIN_RE.test(g) && info.gstin && info.gstin.toUpperCase() !== g) continue;
    const kind = r.kind === "GSTR2B_JSON" ? "2b" : info.form === "GSTR1" || info.form === "IFF" ? "gstr1" : null;
    const month = info.month ?? (r.gstMonth ? r.gstMonth.toISOString().slice(0, 7) : "");
    if (!kind || !/^\d{4}-\d{2}$/.test(month)) continue;
    out.push({ id: r.id, kind, month, at: r.createdAt.toISOString(), key: r.storageKey, gzipped: r.gzipped, name: r.fileName });
  }
  try { await redis.set(ck, JSON.stringify(out), "EX", TTL); } catch { /* optional */ }
  return out;
}

/** The newest document of a kind for each month. */
export function newestByMonth(docs: CDoc[], kind: CDoc["kind"]): Map<string, CDoc> {
  const m = new Map<string, CDoc>();
  for (const d of docs.filter((x) => x.kind === kind).sort((a, b) => b.at.localeCompare(a.at))) if (!m.has(d.month)) m.set(d.month, d);
  return m;
}

export async function readCDoc(d: CDoc): Promise<unknown> {
  let b = await readObject(d.key);
  if (d.gzipped || (b[0] === 0x1f && b[1] === 0x8b)) b = gunzipSync(b);
  return JSON.parse(b.toString("utf-8"));
}

/** After a new file is saved in Compliance the cache is dropped (optional: it runs out in two hours anyway). */
export async function forgetComplianceDocs(code: string, gstin: string) {
  try { await redis.del(`audit:cdocs:${code}:${(gstin || "").toUpperCase()}`); } catch { /* optional */ }
}

/**
 * The filed GSTR-3B of a month, as Compliance read it from the 3B PDF when it was saved there (figures only:
 * src/lib/gst-read). Null when no 3B of that month is in Compliance yet. A quarterly 3B is under its last month.
 */
export async function filed3b(code: string, gstin: string, ym: string): Promise<{ at: string; name: string; read: Gstr3bRead } | null> {
  const g = (gstin || "").toUpperCase();
  const desk = await prisma.deskClient.findUnique({ where: { code }, select: { clientId: true } }).catch(() => null);
  const or: object[] = [];
  if (desk?.clientId) or.push({ clientId: desk.clientId });
  if (GSTIN_RE.test(g)) or.push({ gst: { path: ["gstin"], equals: g } });
  if (!or.length) return null;
  const rows = await prisma.complianceDocument.findMany({
    where: { kind: "RETURN_PDF", gst: { path: ["form"], equals: "GSTR3B" }, OR: or },
    orderBy: { createdAt: "desc" },
    take: 60,
    select: { gst: true, gstMonth: true, fileName: true, createdAt: true },
  }).catch(() => []);
  for (const r of rows) {
    const read = r.gst as unknown as Gstr3bRead | null;
    if (!read || read.form !== "GSTR3B") continue;
    if (GSTIN_RE.test(g) && read.gstin && read.gstin.toUpperCase() !== g) continue;
    const month = read.month ?? (r.gstMonth ? r.gstMonth.toISOString().slice(0, 7) : "");
    if (month === ym) return { at: r.createdAt.toISOString(), name: r.fileName, read };
  }
  return null;
}

/** Whether the deskclient is linked to a Compliance client (for the link to download returns there). */
export async function complianceClientId(code: string): Promise<string | null> {
  const desk = await prisma.deskClient.findUnique({ where: { code }, select: { clientId: true } }).catch(() => null);
  return desk?.clientId ?? null;
}
