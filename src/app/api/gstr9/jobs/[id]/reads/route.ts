import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { gstReadSchema } from "@/lib/compliance-schemas";
import { logGstr9 } from "@/lib/gstr9-server";

// POST /api/gstr9/jobs/[id]/reads – figures read again in the browser from
// the return files kept on an outside party's GSTR-9 (Read everything): kept
// on each file. A regular client's files are read through
// PATCH /api/compliance/documents/[id], as on the GST working.

const bodySchema = z.object({ items: z.array(z.object({ fileId: z.string().min(1).max(40), gst: gstReadSchema })).min(1).max(100) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(bodySchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { clientId: true, gstin: true } });
  if (!job) return notFound("GSTR-9 not found");
  if (job.clientId) return badRequest("A regular client's files are read on the client's documents");
  const files = await prisma.gstr9File.findMany({ where: { jobId: id, id: { in: body.data.items.map((i) => i.fileId) } }, select: { id: true } });
  const known = new Set(files.map((f) => f.id));
  // Only this job's files, and only returns of its GSTIN
  const updates = body.data.items.filter((i) => known.has(i.fileId) && i.gst.gstin === job.gstin);
  if (!updates.length) return badRequest("None of these files is a return of this GSTR-9");
  await prisma.$transaction(updates.map((u) => prisma.gstr9File.update({ where: { id: u.fileId }, data: { gst: u.gst as object } })));
  await logGstr9(prisma, { jobId: id, action: "files_read", note: `${updates.length} return file(s) read again`, userId: access.userId });
  return NextResponse.json({ saved: updates.length, skipped: body.data.items.length - updates.length });
}
