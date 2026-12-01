import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, forbidden, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { r2Configured, uploadUrl } from "@/lib/r2";
import {
  canEditWorkbench,
  loadWorkbenchItem,
  MAX_FILE_BYTES,
  MAX_WORKING_BYTES,
  newFile,
  releaseLock,
  removeFiles,
  SINGLE_SLOTS,
  SLOTS,
  takeLock,
  whileLocked,
  workbenchView,
  workingKey,
  lockHolder,
} from "@/lib/gstr1-workbench";

// The GSTR-1 Workbench's saved work for one GSTR-1 period (see
// docs/GSTR1_WORKBENCH.md). The page at public/gstr1-workbench/<version>.html
// calls this through its bridge script.

type Params = { params: Promise<{ itemId: string }> };

// The page's tab token (see LockKey in lib/gstr1-workbench.ts)
const token = z.string().regex(/^[A-Za-z0-9_-]{16,40}$/, "Reload the page");

// GET – everything to open the work; ?token=<tab token> also takes the edit lock if free
export async function GET(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { itemId } = await params;
  const item = await loadWorkbenchItem(itemId);
  if (!item) return notFound("This GSTR-1 period was not found");
  const tab = token.safeParse(new URL(request.url).searchParams.get("token"));
  return NextResponse.json(await workbenchView(item, access, tab.success ? tab.data : null));
}

const MAX_STATE_CHARS = 300_000;

const actionSchema = z.intersection(z.object({ token }), z.discriminatedUnion("action", [
  // Take or renew the lock (the page does this every 45 seconds)
  z.object({ action: z.literal("lock") }),
  z.object({ action: z.literal("release") }),
  // release: the page is closing (sent as a beacon), so the lock goes with the last save
  z.object({ action: z.literal("save"), state: z.record(z.string(), z.unknown()), release: z.boolean().optional() }),
  // A file to upload: its row and the upload link
  z.object({
    action: z.literal("file"),
    slot: z.enum(SLOTS),
    name: z.string().trim().min(1).max(200),
    size: z.number().int().min(0).max(MAX_FILE_BYTES, "Files up to 60 MB can be saved"),
    contentType: z.string().trim().max(120).default("application/octet-stream"),
  }),
  // The browser finished uploading it
  z.object({ action: z.literal("file_done"), id: z.string().min(1) }),
  z.object({ action: z.literal("file_remove"), id: z.string().min(1) }),
  // The compact working: where to upload it, then its figures once uploaded
  // gzip: false when the bucket's CORS policy doesn't allow Content-Encoding
  z.object({ action: z.literal("working_url"), gzip: z.boolean().default(true) }),
  z.object({
    action: z.literal("working"),
    bytes: z.number().int().min(1).max(MAX_WORKING_BYTES),
    summary: z.record(z.string(), z.unknown()),
  }),
]));

const lockLost = async (workbenchId: string) => {
  const holder = await lockHolder(workbenchId);
  return NextResponse.json(
    { error: holder ? `${holder.name} is working on this now. Your changes from here were not saved.` : "This page lost its edit lock. Reload to carry on.", lockLost: true },
    { status: 409 }
  );
};

// POST – changes, only from the page that holds the lock
export async function POST(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { itemId } = await params;
  const body = parseBody(actionSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const input = body.data;
  const key = { userId: access.userId, token: input.token };

  const item = await loadWorkbenchItem(itemId);
  if (!item) return notFound("This GSTR-1 period was not found");
  const wb = await prisma.gstr1Workbench.findUnique({ where: { itemId }, select: { id: true, rawPurgedAt: true } });
  if (!wb) return notFound("Open the workbench first");

  if (input.action === "release") {
    await releaseLock(wb.id, key);
    return NextResponse.json({ ok: true });
  }
  if (!canEditWorkbench(access, item, !!wb.rawPurgedAt)) {
    return forbidden(item.status === "pending" || item.status === "data_received" ? "You are not on the team for this work" : "This GSTR-1 is filed; its working can only be viewed");
  }

  switch (input.action) {
    case "lock": {
      const mine = await takeLock(wb.id, key);
      const holder = mine ? null : await lockHolder(wb.id);
      return NextResponse.json({ mine, lockedBy: holder ? { name: holder.name, since: holder.since } : null });
    }

    case "save": {
      if (JSON.stringify(input.state).length > MAX_STATE_CHARS) return badRequest("The saved choices are too large");
      const savedAt = new Date();
      const ok = await whileLocked(wb.id, key, { state: input.state as object, savedAt, savedById: access.userId });
      if (!ok) return lockLost(wb.id);
      if (input.release) await releaseLock(wb.id, key);
      return NextResponse.json({ savedAt: savedAt.toISOString(), savedBy: access.name });
    }

    case "file": {
      if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md");
      if (!(await whileLocked(wb.id, key))) return lockLost(wb.id);
      return NextResponse.json(await newFile(wb.id, item, input));
    }

    case "file_done": {
      const file = await prisma.gstr1WorkbenchFile.findFirst({ where: { id: input.id, workbenchId: wb.id }, select: { id: true, slot: true } });
      if (!file) return notFound("File not found");
      if (!(await whileLocked(wb.id, key))) return lockLost(wb.id);
      await prisma.gstr1WorkbenchFile.update({ where: { id: file.id }, data: { uploaded: true } });
      // A box that holds one file: the one it replaced goes
      if (SINGLE_SLOTS.has(file.slot)) {
        const old = await prisma.gstr1WorkbenchFile.findMany({
          where: { workbenchId: wb.id, slot: file.slot, id: { not: file.id } },
          select: { id: true, storageKey: true },
        });
        await removeFiles(old);
      }
      return NextResponse.json({ ok: true });
    }

    case "file_remove": {
      const file = await prisma.gstr1WorkbenchFile.findFirst({ where: { id: input.id, workbenchId: wb.id }, select: { id: true, storageKey: true } });
      if (!(await whileLocked(wb.id, key))) return lockLost(wb.id);
      if (file) await removeFiles([file]);
      return NextResponse.json({ ok: true });
    }

    case "working_url": {
      if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md");
      if (!(await whileLocked(wb.id, key))) return lockLost(wb.id);
      return NextResponse.json({ url: await uploadUrl(workingKey(item.clientId, item.id), "application/json", input.gzip) });
    }

    case "working": {
      const workingAt = new Date();
      const ok = await whileLocked(wb.id, key, { workingAt, workingBytes: input.bytes, summary: input.summary as object });
      if (!ok) return lockLost(wb.id);
      return NextResponse.json({ workingAt: workingAt.toISOString() });
    }
  }
}
