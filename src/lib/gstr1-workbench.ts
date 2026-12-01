import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canWorkOn, ComplianceAccess, partyName } from "@/lib/compliance";
import { dateKey, monthKey, periodLabel } from "@/lib/compliance-periods";
import { deleteObject, deletePrefix, downloadUrl, r2Configured, uploadUrl } from "@/lib/r2";

// The GSTR-1 Workbench inside Compliance (see docs/GSTR1_WORKBENCH.md).
//
// The workbench is the GST desk's own HTML page, served from
// public/gstr1-workbench/<version>.html with a small bridge script. It still
// does all the GST work in the browser; the app only keeps what it needs to
// carry on later: the uploaded files (R2), the staff's choices (state), and
// once processed, the compact final working (R2, working.json.gz) and its
// GSTR-3B figures (summary). Files go between the browser and R2 directly.

// New work opens in this version. Old workings keep the version they were
// made on, so every version ever used must stay in public/gstr1-workbench/.
export const CURRENT_WORKBENCH_VERSION = "v6";
export const WORKBENCH_VERSIONS = ["v6"];

// The page renews the lock every 45 seconds; it lapses 2 minutes after that stops
export const LOCK_MS = 120_000;

// The workbench's upload boxes
export const SLOTS = ["sales", "cn", "dn", "eb2b", "ecdnr", "hsn", "doc", "uni", "hsnB", "docB", "utilA", "utilB"] as const;
// Boxes that hold one file: a new one replaces the old
export const SINGLE_SLOTS = new Set(["uni", "utilA", "utilB"]);

// Biggest file the workbench takes (an Excel register)
export const MAX_FILE_BYTES = 60 * 1024 * 1024;
// Biggest compact working (gzipped)
export const MAX_WORKING_BYTES = 20 * 1024 * 1024;

const prefix = (clientId: string, itemId: string) => `clients/${clientId}/gstr1-workbench/${itemId}/`;
export const rawPrefix = (clientId: string, itemId: string) => `${prefix(clientId, itemId)}raw/`;
export const workingKey = (clientId: string, itemId: string) => `${prefix(clientId, itemId)}working.json.gz`;

const itemSelect = {
  id: true,
  clientId: true,
  workTypeId: true,
  frequency: true,
  periodStart: true,
  periodEnd: true,
  status: true,
  filedAt: true,
  workType: { select: { kind: true, name: true } },
  client: { select: { contactPerson: true, companyName: true, gstin: true } },
} satisfies Prisma.ComplianceItemSelect;

export type WorkbenchItem = Prisma.ComplianceItemGetPayload<{ select: typeof itemSelect }>;

export async function loadWorkbenchItem(itemId: string): Promise<WorkbenchItem | null> {
  const item = await prisma.complianceItem.findUnique({ where: { id: itemId }, select: itemSelect });
  return item && item.workType.kind === "GSTR1" ? item : null;
}

// Filed (or not needed): the work is final and nobody edits it any more
export const isFinal = (item: Pick<WorkbenchItem, "status" | "filedAt">) =>
  item.status === "filed" || item.status === "completed" || item.status === "not_required" || !!item.filedAt;

// Who may change the saved work (anyone who can see compliance may view it)
export function canEditWorkbench(access: ComplianceAccess, item: WorkbenchItem, purged: boolean) {
  return canWorkOn(access, item.workTypeId) && !isFinal(item) && !purged;
}

const lockFresh = () => new Date(Date.now() - LOCK_MS);

// The lock belongs to one browser tab of one person: `token` is made by the
// page and kept for the tab, so a reload of the same tab gets the lock back,
// while the same person's second tab only views.
export type LockKey = { userId: string; token: string };

// Takes or renews the lock; true when this tab holds it afterwards
export async function takeLock(workbenchId: string, { userId, token }: LockKey) {
  const { count } = await prisma.gstr1Workbench.updateMany({
    where: {
      id: workbenchId,
      OR: [{ lockedById: null }, { lockedAt: null }, { lockedAt: { lt: lockFresh() } }, { lockedById: userId, lockToken: token }],
    },
    data: { lockedById: userId, lockToken: token, lockedAt: new Date() },
  });
  return count === 1;
}

// The lock if it is still held by someone
export async function lockHolder(workbenchId: string) {
  const row = await prisma.gstr1Workbench.findUnique({
    where: { id: workbenchId },
    select: { lockedAt: true, lockedById: true, lockedBy: { select: { name: true } } },
  });
  if (!row?.lockedById || !row.lockedAt || row.lockedAt < lockFresh()) return null;
  return { userId: row.lockedById, name: row.lockedBy?.name ?? "Someone", since: row.lockedAt.toISOString() };
}

export async function releaseLock(workbenchId: string, { userId, token }: LockKey) {
  await prisma.gstr1Workbench.updateMany({
    where: { id: workbenchId, lockedById: userId, lockToken: token },
    data: { lockedById: null, lockToken: null, lockedAt: null },
  });
}

// Runs a change only while this tab holds the lock (and renews it); false if it doesn't
export async function whileLocked(workbenchId: string, { userId, token }: LockKey, data: Prisma.Gstr1WorkbenchUncheckedUpdateManyInput = {}) {
  const { count } = await prisma.gstr1Workbench.updateMany({
    where: { id: workbenchId, lockedById: userId, lockToken: token, lockedAt: { gte: lockFresh() } },
    data: { ...data, lockedAt: new Date() },
  });
  return count === 1;
}

// Everything the page needs to open the work
// token: the tab asking for the edit lock (none: only view)
export async function workbenchView(item: WorkbenchItem, access: ComplianceAccess, token: string | null) {
  const final = isFinal(item);
  let row = await prisma.gstr1Workbench.findUnique({ where: { itemId: item.id }, select: { id: true, rawPurgedAt: true } });
  const mayEdit = canEditWorkbench(access, item, !!row?.rawPurgedAt);
  // A row is made the first time someone who may edit opens the period
  if (!row && mayEdit) {
    row = await prisma.gstr1Workbench.upsert({
      where: { itemId: item.id },
      create: { itemId: item.id, version: CURRENT_WORKBENCH_VERSION },
      update: {},
      select: { id: true, rawPurgedAt: true },
    });
  }
  const mine = row && mayEdit && token ? await takeLock(row.id, { userId: access.userId, token }) : false;
  const holder = row && !mine ? await lockHolder(row.id) : null;

  const wb = row
    ? await prisma.gstr1Workbench.findUnique({
        where: { id: row.id },
        select: {
          version: true,
          state: true,
          savedAt: true,
          savedBy: { select: { name: true } },
          workingAt: true,
          workingBytes: true,
          summary: true,
          rawPurgedAt: true,
          files: { where: { uploaded: true }, orderBy: { createdAt: "asc" }, select: { id: true, slot: true, name: true, size: true, storageKey: true } },
        },
      })
    : null;

  // Final work is shown from the compact working, so the files aren't needed then
  const files =
    wb && !final && r2Configured()
      ? await Promise.all(
          wb.files.map(async (f) => ({ id: f.id, slot: f.slot, name: f.name, size: f.size, url: await downloadUrl(f.storageKey, f.name, 1800) }))
        )
      : [];
  const working =
    wb?.workingAt && r2Configured()
      ? { at: wb.workingAt.toISOString(), bytes: wb.workingBytes, url: await downloadUrl(workingKey(item.clientId, item.id), "working.json", 1800) }
      : null;

  return {
    item: {
      id: item.id,
      workType: item.workType.name,
      frequency: item.frequency,
      period: periodLabel(item.frequency, item.periodStart),
      periodStart: dateKey(item.periodStart),
      // The workbench takes a month: a quarter's GSTR-1 is entered as its last month
      returnMonth: monthKey(item.periodEnd),
      status: item.status,
      filedAt: item.filedAt ? dateKey(item.filedAt) : null,
      final,
    },
    client: { id: item.clientId, name: partyName(item.client), gstin: item.client.gstin },
    version: wb?.version ?? CURRENT_WORKBENCH_VERSION,
    // edit: this page may change it; view: someone else holds it, or it's final / not yours
    mode: mine ? ("edit" as const) : ("view" as const),
    canEdit: mayEdit,
    lockedBy: holder && holder.userId !== access.userId ? { name: holder.name, since: holder.since } : null,
    // The same person in another tab or browser
    lockedByMe: !mine && holder?.userId === access.userId,
    state: wb?.state ?? null,
    savedAt: wb?.savedAt?.toISOString() ?? null,
    savedBy: wb?.savedBy?.name ?? null,
    files,
    working,
    summary: wb?.summary ?? null,
    rawPurgedAt: wb?.rawPurgedAt?.toISOString() ?? null,
    storageReady: r2Configured(),
  };
}

// A new uploaded file: its row and the link the browser PUTs it to
export async function newFile(workbenchId: string, item: WorkbenchItem, input: { slot: string; name: string; size: number; contentType: string }) {
  const file = await prisma.gstr1WorkbenchFile.create({
    data: { workbenchId, slot: input.slot, name: input.name, size: input.size, storageKey: "" },
    select: { id: true },
  });
  const key = `${rawPrefix(item.clientId, item.id)}${file.id}`;
  await prisma.gstr1WorkbenchFile.update({ where: { id: file.id }, data: { storageKey: key } });
  return { id: file.id, url: await uploadUrl(key, input.contentType, false) };
}

// Deletes files (rows and stored objects)
export async function removeFiles(files: { id: string; storageKey: string }[]) {
  if (!files.length) return;
  await Promise.all(files.filter((f) => f.storageKey).map((f) => deleteObject(f.storageKey).catch(() => undefined)));
  await prisma.gstr1WorkbenchFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
}

// ─── Clean-up after the GSTR-3B is filed ─────────────────────────────────────

const DONE: Prisma.ComplianceItemWhereInput = {
  OR: [{ status: { in: ["filed", "completed", "not_required"] } }, { filedAt: { not: null } }],
};

// The uploaded files of each GSTR-1 period are deleted once the GSTR-1 is
// filed and the GSTR-3B covering it is filed too (monthly 3B for that month,
// or the quarterly 3B for QRMP clients). The compact working and the summary
// stay. A client without any GSTR-3B work in the app keeps the files until
// 60 days after the GSTR-1 was filed. Run by the daily job.
export async function purgeFiledWorkbenchFiles(now = new Date()) {
  if (!r2Configured()) return { purged: 0, skipped: "R2 not set up" };
  const candidates = await prisma.gstr1Workbench.findMany({
    where: { rawPurgedAt: null, item: DONE },
    select: {
      id: true,
      itemId: true,
      item: { select: { clientId: true, periodStart: true, periodEnd: true, filedAt: true, updatedAt: true } },
    },
    take: 500,
  });
  if (!candidates.length) return { purged: 0 };

  const clientIds = [...new Set(candidates.map((c) => c.item.clientId))];
  const threeB = await prisma.complianceItem.findMany({
    where: { clientId: { in: clientIds }, workType: { kind: "GSTR3B" } },
    select: { clientId: true, periodStart: true, periodEnd: true, status: true, filedAt: true },
  });
  const done3B = (i: (typeof threeB)[number]) => i.status === "filed" || i.status === "completed" || i.status === "not_required" || !!i.filedAt;
  const graceMs = 60 * 86_400_000;

  let purged = 0;
  for (const c of candidates) {
    const own = threeB.filter((t) => t.clientId === c.item.clientId);
    // The 3B period that covers the GSTR-1 period
    const covering = own.filter((t) => t.periodStart <= c.item.periodStart && t.periodEnd >= c.item.periodEnd);
    const ready = own.length === 0
      ? now.getTime() - (c.item.filedAt ?? c.item.updatedAt).getTime() > graceMs
      : covering.length > 0 && covering.every(done3B);
    if (!ready) continue;
    await deletePrefix(rawPrefix(c.item.clientId, c.itemId));
    await prisma.$transaction([
      prisma.gstr1WorkbenchFile.deleteMany({ where: { workbenchId: c.id } }),
      prisma.gstr1Workbench.update({ where: { id: c.id }, data: { rawPurgedAt: now, lockedById: null, lockToken: null, lockedAt: null } }),
    ]);
    purged++;
  }
  return { purged };
}
