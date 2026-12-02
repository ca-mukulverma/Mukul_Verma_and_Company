import { GstToolKind, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canWorkOn, ComplianceAccess, partyName } from "@/lib/compliance";
import { addMonths, dateKey, monthKey, parseMonthKey, periodLabel, utcDate } from "@/lib/compliance-periods";
import { deleteObject, deletePrefix, downloadUrl, r2Configured, uploadUrl } from "@/lib/r2";
import { workingKey as gstr1WorkingKey } from "@/lib/gstr1-workbench";

// The GSTR-2B reconciliation and GSTR-3B workbench in Compliance, and all
// three GST tools inside training sessions (see docs/GST_CHAIN.md).
//
// Like the GSTR-1 Workbench (lib/gstr1-workbench.ts), each tool is the GST
// desk's own HTML page (public/gst-tools/), doing the work in the browser. A
// GstTool row keeps what is needed to carry on: the staff's choices (state),
// the edit lock, the uploaded files (R2) and, once finalised, the result
// (summary, plus a compact working in R2). The chain:
//   GSTR-1 (filed) → GSTR-2B of each month (finalised) → GSTR-3B
// The 3B page asks /chain for the GSTR-1 working(s) and the 2B results of its
// period, so nothing is downloaded and uploaded again.

// The page each kind opens, by version. Every version ever used must stay in
// public/, because a tool keeps opening in the version it was made on.
export const PAGES: Record<string, string> = {
  "gstr2b-v1": "/gst-tools/gstr2b-v1.html",
  "gstr3b-v2": "/gst-tools/gstr3b-v2.html",
  // GSTR-1 in training: the same page as the real GSTR-1 Workbench
  v6: "/gstr1-workbench/v6.html",
};
export const CURRENT_VERSION: Record<GstToolKind, string> = { GSTR1: "v6", GSTR2B: "gstr2b-v1", GSTR3B: "gstr3b-v2" };

export const pageUrl = (version: string, toolId: string) =>
  `${PAGES[version] ?? PAGES[CURRENT_VERSION.GSTR3B]}?tool=${encodeURIComponent(toolId)}`;

export const LOCK_MS = 120_000;
export const MAX_FILE_BYTES = 60 * 1024 * 1024;
export const MAX_WORKING_BYTES = 20 * 1024 * 1024;
// Upload boxes of the pages: GSTR-1 (training), 2B (books, tbB), 3B (uni, tbA)
export const SLOTS = ["sales", "cn", "dn", "eb2b", "ecdnr", "hsn", "doc", "uni", "hsnB", "docB", "utilA", "utilB", "books", "tbB", "tbA"] as const;
export const SINGLE_SLOTS = new Set(["uni", "utilA", "utilB"]);

const KIND_LABEL: Record<GstToolKind, string> = { GSTR1: "GSTR-1", GSTR2B: "GSTR-2B", GSTR3B: "GSTR-3B" };

// ─── Finding or making a tool ────────────────────────────────────────────────

const monthEnd = (start: Date) => new Date(addMonths(start, 1).getTime() - 86_400_000);
const partyKey = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60) || "party";

export const twoBScope = (clientId: string, month: Date) => `c:${clientId}:2B:${monthKey(month)}`;
const itemScope = (itemId: string) => `i:${itemId}`;
const trainingScope = (sessionId: string, kind: GstToolKind, party: string, start: Date) =>
  `t:${sessionId}:${kind}:${partyKey(party)}:${dateKey(start)}`;

export type OpenInput =
  | { kind: "GSTR2B"; clientId: string; month: string }
  | { kind: "GSTR3B"; itemId: string }
  | { kind: GstToolKind; trainingSessionId: string; party: string; gstin?: string | null; quarterly?: boolean; month: string };

// The tool for a client's 2B month / a 3B period / a training period; made on first open
export async function findOrCreateTool(input: OpenInput, access: ComplianceAccess): Promise<{ id: string } | string> {
  if ("trainingSessionId" in input) {
    const session = await prisma.trainingSession.findUnique({ where: { id: input.trainingSessionId }, select: { id: true, trainerId: true, topic: true } });
    if (!session) return "This training session has ended";
    if (session.trainerId !== access.userId && !access.isAdmin) return "Only the session's trainer can open its work";
    const first = parseMonthKey(input.month);
    if (!first) return "Choose the month";
    const quarterly = !!input.quarterly && input.kind !== "GSTR2B";
    const qStart = quarterly ? quarterStart(first) : first;
    const end = quarterly ? monthEnd(addMonths(qStart, 2)) : monthEnd(qStart);
    const party = input.party.trim().slice(0, 120);
    if (!party) return "Enter the party name";
    const scope = trainingScope(session.id, input.kind, party, qStart);
    return prisma.gstTool.upsert({
      where: { scope },
      create: {
        kind: input.kind,
        scope,
        trainingSessionId: session.id,
        partyName: party,
        gstin: input.gstin?.trim().toUpperCase().slice(0, 15) || null,
        frequency: quarterly ? "QUARTERLY" : "MONTHLY",
        periodStart: qStart,
        periodEnd: end,
        version: CURRENT_VERSION[input.kind],
      },
      update: {},
      select: { id: true },
    });
  }
  if (input.kind === "GSTR2B") {
    const month = parseMonthKey(input.month);
    if (!month) return "Choose the month";
    const client = await prisma.client.findUnique({ where: { id: input.clientId }, select: { id: true } });
    if (!client) return "Client not found";
    const scope = twoBScope(client.id, month);
    return prisma.gstTool.upsert({
      where: { scope },
      create: { kind: "GSTR2B", scope, clientId: client.id, periodStart: month, periodEnd: monthEnd(month), version: CURRENT_VERSION.GSTR2B },
      update: {},
      select: { id: true },
    });
  }
  const item = await prisma.complianceItem.findUnique({
    where: { id: input.itemId },
    select: { id: true, clientId: true, frequency: true, periodStart: true, periodEnd: true, workType: { select: { kind: true } } },
  });
  if (!item || item.workType.kind !== "GSTR3B") return "This GSTR-3B period was not found";
  const scope = itemScope(item.id);
  return prisma.gstTool.upsert({
    where: { scope },
    create: {
      kind: "GSTR3B",
      scope,
      clientId: item.clientId,
      itemId: item.id,
      frequency: item.frequency,
      periodStart: item.periodStart,
      periodEnd: item.periodEnd,
      version: CURRENT_VERSION.GSTR3B,
    },
    update: {},
    select: { id: true },
  });
}

function quarterStart(d: Date) {
  const m = d.getUTCMonth(); // 0-11; quarters Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar
  const first = [3, 6, 9, 0].find((q) => m >= q && m < q + 3) ?? 0;
  return utcDate(d.getUTCFullYear(), first + 1);
}

// ─── Loading and access ──────────────────────────────────────────────────────

const toolSelect = {
  id: true,
  kind: true,
  scope: true,
  clientId: true,
  itemId: true,
  trainingSessionId: true,
  partyName: true,
  gstin: true,
  frequency: true,
  periodStart: true,
  periodEnd: true,
  version: true,
  finalisedAt: true,
  rawPurgedAt: true,
  client: { select: { contactPerson: true, companyName: true, gstin: true } },
  item: { select: { status: true, filedAt: true, workTypeId: true } },
  trainingSession: { select: { trainerId: true, createdById: true, title: true } },
} satisfies Prisma.GstToolSelect;

export type ToolRow = Prisma.GstToolGetPayload<{ select: typeof toolSelect }>;

export const loadTool = (id: string) => prisma.gstTool.findUnique({ where: { id }, select: toolSelect });

const filedWhere: Prisma.ComplianceItemWhereInput = {
  OR: [{ status: { in: ["filed", "completed", "not_required"] } }, { filedAt: { not: null } }],
};

// The GSTR-3B period that covers a client's month (monthly or quarterly)
export async function covering3B(clientId: string, start: Date, end: Date) {
  return prisma.complianceItem.findFirst({
    where: { clientId, workType: { kind: "GSTR3B" }, periodStart: { lte: start }, periodEnd: { gte: end } },
    select: { id: true, status: true, filedAt: true, workTypeId: true, frequency: true, periodStart: true },
  });
}

const itemFiled = (i: { status: string; filedAt: Date | null } | null | undefined) =>
  !!i && (i.status === "filed" || i.status === "completed" || i.status === "not_required" || !!i.filedAt);

export interface ToolAccess {
  canView: boolean;
  canEdit: boolean;
  // Filed: shown read-only from its saved result
  final: boolean;
  training: boolean;
  why: string | null;
}

export async function toolAccess(tool: ToolRow, access: ComplianceAccess): Promise<ToolAccess> {
  if (tool.trainingSessionId) {
    const t = tool.trainingSession!;
    const trainer = t.trainerId === access.userId;
    const canView = trainer || access.isAdmin;
    return { canView, canEdit: trainer || access.isAdmin, final: false, training: true, why: canView ? null : "Only the session's trainer can open its work" };
  }
  if (tool.kind === "GSTR3B") {
    const final = itemFiled(tool.item);
    const mayWork = !!tool.item && canWorkOn(access, tool.item.workTypeId);
    return {
      canView: true,
      canEdit: mayWork && !final && !tool.rawPurgedAt,
      final: final || !!tool.rawPurgedAt,
      training: false,
      why: final ? "This GSTR-3B is filed; its working can only be viewed" : mayWork ? null : "You are not on the team for this work",
    };
  }
  // GSTR-2B: final once the 3B covering the month is filed
  const cover = await covering3B(tool.clientId!, tool.periodStart, tool.periodEnd);
  const final = itemFiled(cover) || !!tool.rawPurgedAt;
  let mayWork = access.isManager;
  if (!mayWork) {
    if (cover) mayWork = canWorkOn(access, cover.workTypeId);
    else {
      const types = await prisma.complianceWorkType.findMany({ where: { kind: "GSTR3B", active: true }, select: { id: true } });
      mayWork = types.length === 0 || types.some((t) => canWorkOn(access, t.id));
    }
  }
  return {
    canView: true,
    canEdit: mayWork && !final,
    final,
    training: false,
    why: final ? "The GSTR-3B for this month is filed; the reconciliation can only be viewed" : mayWork ? null : "Only the GSTR-3B team, Admins and Partners can change it",
  };
}

// ─── Lock (one browser tab of one person; see lib/gstr1-workbench.ts) ───────

export type LockKey = { userId: string; token: string };
const lockFresh = () => new Date(Date.now() - LOCK_MS);

export async function takeLock(toolId: string, { userId, token }: LockKey) {
  const { count } = await prisma.gstTool.updateMany({
    where: { id: toolId, OR: [{ lockedById: null }, { lockedAt: null }, { lockedAt: { lt: lockFresh() } }, { lockedById: userId, lockToken: token }] },
    data: { lockedById: userId, lockToken: token, lockedAt: new Date() },
  });
  return count === 1;
}

export async function lockHolder(toolId: string) {
  const row = await prisma.gstTool.findUnique({ where: { id: toolId }, select: { lockedAt: true, lockedById: true, lockedBy: { select: { name: true } } } });
  if (!row?.lockedById || !row.lockedAt || row.lockedAt < lockFresh()) return null;
  return { userId: row.lockedById, name: row.lockedBy?.name ?? "Someone", since: row.lockedAt.toISOString() };
}

export async function releaseLock(toolId: string, { userId, token }: LockKey) {
  await prisma.gstTool.updateMany({ where: { id: toolId, lockedById: userId, lockToken: token }, data: { lockedById: null, lockToken: null, lockedAt: null } });
}

export async function whileLocked(toolId: string, { userId, token }: LockKey, data: Prisma.GstToolUncheckedUpdateManyInput = {}) {
  const { count } = await prisma.gstTool.updateMany({
    where: { id: toolId, lockedById: userId, lockToken: token, lockedAt: { gte: lockFresh() } },
    data: { ...data, lockedAt: new Date() },
  });
  return count === 1;
}

// ─── Storage ─────────────────────────────────────────────────────────────────

export const toolPrefix = (tool: Pick<ToolRow, "id" | "clientId" | "trainingSessionId">) =>
  tool.trainingSessionId ? `training/${tool.trainingSessionId}/${tool.id}/` : `clients/${tool.clientId}/gst-tools/${tool.id}/`;
const rawPrefix = (tool: Pick<ToolRow, "id" | "clientId" | "trainingSessionId">) => `${toolPrefix(tool)}raw/`;
export const workingKey = (tool: Pick<ToolRow, "id" | "clientId" | "trainingSessionId">) => `${toolPrefix(tool)}working.json.gz`;

export async function newFile(tool: ToolRow, input: { slot: string; name: string; size: number; contentType: string }) {
  const file = await prisma.gstToolFile.create({ data: { toolId: tool.id, slot: input.slot, name: input.name, size: input.size, storageKey: "" }, select: { id: true } });
  const key = `${rawPrefix(tool)}${file.id}`;
  await prisma.gstToolFile.update({ where: { id: file.id }, data: { storageKey: key } });
  return { id: file.id, url: await uploadUrl(key, input.contentType, false) };
}

export async function removeFiles(files: { id: string; storageKey: string }[]) {
  if (!files.length) return;
  await Promise.all(files.filter((f) => f.storageKey).map((f) => deleteObject(f.storageKey).catch(() => undefined)));
  await prisma.gstToolFile.deleteMany({ where: { id: { in: files.map((f) => f.id) } } });
}

async function filesOf(toolId: string, slots?: string[]) {
  const files = await prisma.gstToolFile.findMany({
    where: { toolId, uploaded: true, ...(slots && { slot: { in: slots } }) },
    orderBy: { createdAt: "asc" },
    select: { id: true, slot: true, name: true, size: true, storageKey: true },
  });
  if (!r2Configured()) return [];
  return Promise.all(files.map(async (f) => ({ id: f.id, slot: f.slot, name: f.name, size: f.size, url: await downloadUrl(f.storageKey, f.name, 1800) })));
}

// ─── What a page gets when it opens ──────────────────────────────────────────

export async function toolView(tool: ToolRow, access: ComplianceAccess, token: string | null) {
  const a = await toolAccess(tool, access);
  const mine = a.canEdit && token ? await takeLock(tool.id, { userId: access.userId, token }) : false;
  const holder = mine ? null : await lockHolder(tool.id);
  const row = await prisma.gstTool.findUnique({
    where: { id: tool.id },
    select: { state: true, savedAt: true, savedBy: { select: { name: true } }, workingAt: true, workingBytes: true, summary: true, finalisedAt: true, finalisedBy: { select: { name: true } } },
  });
  const name = tool.trainingSessionId ? tool.partyName ?? "Party" : partyName(tool.client!);
  const gstin = tool.trainingSessionId ? tool.gstin : tool.client?.gstin ?? null;
  return {
    tool: {
      id: tool.id,
      kind: tool.kind,
      label: KIND_LABEL[tool.kind],
      version: tool.version,
      frequency: tool.frequency,
      period: periodLabel(tool.frequency, tool.periodStart),
      periodStart: dateKey(tool.periodStart),
      periodEnd: dateKey(tool.periodEnd),
      // The workbenches take a month: a quarter is entered as its last month
      returnMonth: monthKey(tool.periodEnd),
      months: monthsOf(tool.periodStart, tool.periodEnd).map(monthKey),
      final: a.final,
      training: a.training,
      trainingTitle: tool.trainingSession?.title ?? null,
      finalisedAt: row?.finalisedAt?.toISOString() ?? null,
      finalisedBy: row?.finalisedBy?.name ?? null,
      itemStatus: tool.item?.status ?? null,
      filedAt: tool.item?.filedAt ? dateKey(tool.item.filedAt) : null,
    },
    client: { id: tool.clientId, name, gstin },
    mode: mine ? ("edit" as const) : ("view" as const),
    canEdit: a.canEdit,
    why: a.why,
    lockedBy: holder && holder.userId !== access.userId ? { name: holder.name, since: holder.since } : null,
    lockedByMe: !mine && holder?.userId === access.userId,
    state: row?.state ?? null,
    savedAt: row?.savedAt?.toISOString() ?? null,
    savedBy: row?.savedBy?.name ?? null,
    files: a.final ? [] : await filesOf(tool.id),
    working:
      row?.workingAt && r2Configured()
        ? { at: row.workingAt.toISOString(), bytes: row.workingBytes, url: await downloadUrl(workingKey(tool), "working.json", 1800) }
        : null,
    summary: row?.summary ?? null,
    rawPurgedAt: tool.rawPurgedAt?.toISOString() ?? null,
    storageReady: r2Configured(),
    // What the page may send (nothing in training; Desk only when the client has one)
    send: tool.trainingSessionId ? null : await sendOptions(tool.clientId!),
  };
}

function monthsOf(start: Date, end: Date) {
  const out: Date[] = [];
  for (let m = start; m <= end; m = addMonths(m, 1)) out.push(m);
  return out;
}

async function sendOptions(clientId: string) {
  const [client, desk] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { email: true, phone: true, phones: true, responsibleEmail: true, ownerIsResponsible: true } }),
    prisma.deskClient.findFirst({ where: { clientId, active: true }, select: { name: true } }),
  ]);
  const suppliers = await prisma.supplierContact.findMany({ where: { clientId }, select: { gstin: true, name: true, phone: true, email: true } });
  return { clientEmail: !!(client?.email || (!client?.ownerIsResponsible && client?.responsibleEmail)), desk: desk?.name ?? null, suppliers };
}

// ─── The chain: what GSTR-3B takes from GSTR-1 and the 2B months ─────────────

export async function chainFor(tool: ToolRow) {
  if (tool.kind !== "GSTR3B") return null;
  const months = monthsOf(tool.periodStart, tool.periodEnd);
  const sameTraining = tool.trainingSessionId
    ? { trainingSessionId: tool.trainingSessionId, partyName: tool.partyName }
    : null;

  // GSTR-1 working(s) of the period: one for a monthly or quarterly GSTR-1,
  // or one per month (IFF) inside a quarter
  const gstr1: { period: string; version: string; url: string; summary: unknown; status: string | null }[] = [];
  let gstr1a = null as { taxable: number; tax: number } | null;
  if (sameTraining) {
    const tools = await prisma.gstTool.findMany({
      where: { ...sameTraining, kind: "GSTR1", periodStart: { gte: tool.periodStart }, periodEnd: { lte: tool.periodEnd }, workingAt: { not: null } },
      orderBy: { periodStart: "asc" },
    });
    for (const t of tools) gstr1.push({ period: periodLabel(t.frequency, t.periodStart), version: t.version, url: await downloadUrl(workingKey(t), "working.json", 1800), summary: t.summary, status: null });
  } else {
    const items = await prisma.complianceItem.findMany({
      where: { clientId: tool.clientId!, workType: { kind: "GSTR1" }, periodStart: { gte: tool.periodStart }, periodEnd: { lte: tool.periodEnd } },
      orderBy: { periodStart: "asc" },
      select: { id: true, frequency: true, periodStart: true, status: true, figures: true, gstr1aFiled: true, gstr1Workbench: { select: { version: true, workingAt: true, summary: true } } },
    });
    for (const i of items) {
      const wb = i.gstr1Workbench;
      if (wb?.workingAt && r2Configured()) {
        gstr1.push({
          period: periodLabel(i.frequency, i.periodStart),
          version: wb.version,
          url: await downloadUrl(gstr1WorkingKey(tool.clientId!, i.id), "working.json", 1800),
          summary: wb.summary,
          status: i.status,
        });
      } else {
        gstr1.push({ period: periodLabel(i.frequency, i.periodStart), version: "", url: "", summary: null, status: i.status });
      }
      const f = (i.figures ?? {}) as Record<string, number>;
      if (i.gstr1aFiled || f.taxable1A || f.tax1A) {
        gstr1a = { taxable: (gstr1a?.taxable ?? 0) + (f.taxable1A ?? 0), tax: (gstr1a?.tax ?? 0) + (f.tax1A ?? 0) };
      }
    }
  }

  // The 2B reconciliation of each month
  const twoB: { month: string; id: string | null; finalised: boolean; summary: unknown; files: { id: string; name: string; url: string }[] }[] = [];
  for (const m of months) {
    const t = sameTraining
      ? await prisma.gstTool.findFirst({ where: { ...sameTraining, kind: "GSTR2B", periodStart: m }, select: { id: true, finalisedAt: true, summary: true } })
      : await prisma.gstTool.findUnique({ where: { scope: twoBScope(tool.clientId!, m) }, select: { id: true, finalisedAt: true, summary: true } });
    twoB.push({
      month: monthKey(m),
      id: t?.id ?? null,
      finalised: !!t?.finalisedAt,
      summary: t?.finalisedAt ? t.summary : null,
      // The 2B files themselves, so the 3B page doesn't need them again
      files: t ? (await filesOf(t.id, ["tbB"])).map((f) => ({ id: f.id, name: f.name, url: f.url })) : [],
    });
  }

  // ITC deferred in earlier months that can be reclaimed now (4D(1))
  const deferred = sameTraining
    ? []
    : (
        await prisma.purchaseBill.findMany({
          where: { clientId: tool.clientId!, list: "DEFERRED", done: false, firstMonth: { lt: tool.periodStart } },
          orderBy: [{ firstMonth: "asc" }, { supplier: "asc" }],
          take: 500,
        })
      ).map((b) => ({
        id: b.id,
        month: monthKey(b.firstMonth),
        gstin: b.gstin,
        supplier: b.supplier,
        docNo: b.docNo,
        I: Number(b.igst),
        C: Number(b.cgst),
        S: Number(b.sgst),
        X: Number(b.cess),
      }));

  // The previous GSTR-3B's closing balances, for this one's opening
  const prev = await prisma.gstTool.findFirst({
    where: sameTraining
      ? { ...sameTraining, kind: "GSTR3B", periodEnd: { lt: tool.periodStart }, finalisedAt: { not: null } }
      : { clientId: tool.clientId!, kind: "GSTR3B", trainingSessionId: null, periodEnd: { lt: tool.periodStart }, finalisedAt: { not: null } },
    orderBy: { periodEnd: "desc" },
    select: { periodStart: true, frequency: true, summary: true },
  });
  const prevSummary = (prev?.summary ?? null) as { closing?: unknown } | null;

  return {
    gstr1,
    gstr1a,
    twoB,
    deferred,
    previous: prev && prevSummary?.closing ? { period: periodLabel(prev.frequency, prev.periodStart), closing: prevSummary.closing } : null,
  };
}

// ─── Clean-up ────────────────────────────────────────────────────────────────

// Uploaded files of 2B months and 3B periods whose GSTR-3B is filed are
// deleted (the finalised result stays). Run by the daily job.
export async function purgeFiledToolFiles(now = new Date()) {
  if (!r2Configured()) return { purged: 0, skipped: "R2 not set up" };
  const tools = await prisma.gstTool.findMany({
    where: { trainingSessionId: null, rawPurgedAt: null, files: { some: {} } },
    select: { id: true, kind: true, clientId: true, trainingSessionId: true, periodStart: true, periodEnd: true, item: { select: { status: true, filedAt: true } } },
    take: 500,
  });
  let purged = 0;
  for (const t of tools) {
    const filed = t.kind === "GSTR3B" ? itemFiled(t.item) : itemFiled(await covering3B(t.clientId!, t.periodStart, t.periodEnd));
    if (!filed) continue;
    await deletePrefix(rawPrefix(t));
    await prisma.$transaction([
      prisma.gstToolFile.deleteMany({ where: { toolId: t.id } }),
      prisma.gstTool.update({ where: { id: t.id }, data: { rawPurgedAt: now, lockedById: null, lockToken: null, lockedAt: null } }),
    ]);
    purged++;
  }
  return { purged };
}

// A training session's work and files go when it is completed
export async function deleteTrainingSession(sessionId: string) {
  if (r2Configured()) await deletePrefix(`training/${sessionId}/`);
  await prisma.trainingSession.delete({ where: { id: sessionId } });
}

export const isFiled = itemFiled;
export const filedItemWhere = filedWhere;
