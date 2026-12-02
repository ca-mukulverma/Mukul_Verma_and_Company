import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, forbidden, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { r2Configured, uploadUrl } from "@/lib/r2";
import {
  loadTool,
  lockHolder,
  MAX_FILE_BYTES,
  MAX_WORKING_BYTES,
  newFile,
  releaseLock,
  removeFiles,
  SINGLE_SLOTS,
  SLOTS,
  takeLock,
  toolAccess,
  toolView,
  whileLocked,
  workingKey,
} from "@/lib/gst-tools";
import { applyReconciliation, markReclaimed, trackSchema } from "@/lib/purchase-bills";
import { logEvent } from "@/lib/compliance";

// A GSTR-2B / GSTR-3B tool (or a training tool): see docs/GST_CHAIN.md. The
// pages in public/gst-tools/ (and the GSTR-1 page in training) call this.

type Params = { params: Promise<{ id: string }> };
const token = z.string().regex(/^[A-Za-z0-9_-]{16,40}$/, "Reload the page");

// GET – everything to open it; ?token=<tab token> also takes the edit lock if free
export async function GET(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const tool = await loadTool((await params).id);
  if (!tool) return notFound("Not found (a training session may have ended)");
  const a = await toolAccess(tool, access);
  if (!a.canView) return forbidden(a.why ?? undefined);
  const tab = token.safeParse(new URL(request.url).searchParams.get("token"));
  return NextResponse.json(await toolView(tool, access, tab.success ? tab.data : null));
}

const MAX_STATE_CHARS = 1_500_000;

const actionSchema = z.intersection(
  z.object({ token }),
  z.discriminatedUnion("action", [
    z.object({ action: z.literal("lock") }),
    z.object({ action: z.literal("release") }),
    z.object({ action: z.literal("save"), state: z.record(z.string(), z.unknown()), release: z.boolean().optional() }),
    z.object({
      action: z.literal("file"),
      slot: z.enum(SLOTS),
      name: z.string().trim().min(1).max(200),
      size: z.number().int().min(0).max(MAX_FILE_BYTES, "Files up to 60 MB can be saved"),
      contentType: z.string().trim().max(120).default("application/octet-stream"),
    }),
    z.object({ action: z.literal("file_done"), id: z.string().min(1) }),
    z.object({ action: z.literal("file_remove"), id: z.string().min(1) }),
    z.object({ action: z.literal("working_url"), gzip: z.boolean().default(true) }),
    z.object({ action: z.literal("working"), bytes: z.number().int().min(1).max(MAX_WORKING_BYTES), summary: z.record(z.string(), z.unknown()) }),
    // The result goes to the next step: 2B → 3B (and the bills record); 3B: ready to file
    z.object({
      action: z.literal("finalise"),
      summary: z.record(z.string(), z.unknown()),
      track: trackSchema.optional(),
      // 3B: deferred bills (DEFERRED on the record) reclaimed in this return
      reclaimed: z.array(z.string().max(40)).max(5000).optional(),
    }),
    z.object({ action: z.literal("unfinalise") }),
  ])
);

const lockLost = async (toolId: string) => {
  const holder = await lockHolder(toolId);
  return NextResponse.json(
    { error: holder ? `${holder.name} is working on this now. Your changes from here were not saved.` : "This page lost its edit lock. Reload to carry on.", lockLost: true },
    { status: 409 }
  );
};

export async function POST(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const body = parseBody(actionSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const input = body.data;
  const tool = await loadTool((await params).id);
  if (!tool) return notFound("Not found (a training session may have ended)");
  const key = { userId: access.userId, token: input.token };

  if (input.action === "release") {
    await releaseLock(tool.id, key);
    return NextResponse.json({ ok: true });
  }
  const a = await toolAccess(tool, access);
  if (!a.canEdit) return forbidden(a.why ?? "This can only be viewed");

  switch (input.action) {
    case "lock": {
      const mine = await takeLock(tool.id, key);
      const holder = mine ? null : await lockHolder(tool.id);
      return NextResponse.json({ mine, lockedBy: holder ? { name: holder.name, since: holder.since } : null });
    }
    case "save": {
      if (JSON.stringify(input.state).length > MAX_STATE_CHARS) return badRequest("The saved choices are too large");
      const savedAt = new Date();
      if (!(await whileLocked(tool.id, key, { state: input.state as object, savedAt, savedById: access.userId }))) return lockLost(tool.id);
      if (input.release) await releaseLock(tool.id, key);
      return NextResponse.json({ savedAt: savedAt.toISOString(), savedBy: access.name });
    }
    case "file": {
      if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md");
      if (!(await whileLocked(tool.id, key))) return lockLost(tool.id);
      return NextResponse.json(await newFile(tool, input));
    }
    case "file_done": {
      const file = await prisma.gstToolFile.findFirst({ where: { id: input.id, toolId: tool.id }, select: { id: true, slot: true } });
      if (!file) return notFound("File not found");
      if (!(await whileLocked(tool.id, key))) return lockLost(tool.id);
      await prisma.gstToolFile.update({ where: { id: file.id }, data: { uploaded: true } });
      if (SINGLE_SLOTS.has(file.slot)) {
        await removeFiles(await prisma.gstToolFile.findMany({ where: { toolId: tool.id, slot: file.slot, id: { not: file.id } }, select: { id: true, storageKey: true } }));
      }
      return NextResponse.json({ ok: true });
    }
    case "file_remove": {
      const file = await prisma.gstToolFile.findFirst({ where: { id: input.id, toolId: tool.id }, select: { id: true, storageKey: true } });
      if (!(await whileLocked(tool.id, key))) return lockLost(tool.id);
      if (file) await removeFiles([file]);
      return NextResponse.json({ ok: true });
    }
    case "working_url": {
      if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md");
      if (!(await whileLocked(tool.id, key))) return lockLost(tool.id);
      return NextResponse.json({ url: await uploadUrl(workingKey(tool), "application/json", input.gzip) });
    }
    case "working": {
      const workingAt = new Date();
      if (!(await whileLocked(tool.id, key, { workingAt, workingBytes: input.bytes, summary: input.summary as object }))) return lockLost(tool.id);
      return NextResponse.json({ workingAt: workingAt.toISOString() });
    }
    case "finalise": {
      const finalisedAt = new Date();
      if (!(await whileLocked(tool.id, key, { finalisedAt, finalisedById: access.userId, summary: input.summary as object }))) return lockLost(tool.id);
      let record: unknown = null;
      // The bills record and the deferred ITC are real clients' only
      if (!tool.trainingSessionId && tool.clientId) {
        if (tool.kind === "GSTR2B" && input.track) record = await applyReconciliation(tool.clientId, tool.periodStart, input.track, access.userId);
        if (tool.kind === "GSTR3B" && input.reclaimed?.length) record = { reclaimed: await markReclaimed(tool.clientId, input.reclaimed, tool.periodStart, access.userId) };
        if (tool.itemId) await logEvent(prisma, tool.itemId, "gst_tool_finalised", access.userId, "GSTR-3B working finalised in the workbench");
      }
      return NextResponse.json({ finalisedAt: finalisedAt.toISOString(), finalisedBy: access.name, record });
    }
    case "unfinalise": {
      if (!(await whileLocked(tool.id, key, { finalisedAt: null, finalisedById: null }))) return lockLost(tool.id);
      return NextResponse.json({ ok: true });
    }
  }
}
