import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { FILE_KIND_LABELS } from "@/lib/gstr9";
import { gstr9FileProblem, gstr9FileSchema, gstr9StorageKey, logGstr9 } from "@/lib/gstr9-server";
import { objectSize, r2Configured } from "@/lib/r2";

// POST /api/gstr9/jobs/[id]/files – records a file uploaded for the job. A
// monthly return of an outside party is read in the browser first: its
// figures make the party's working. A newer copy of the same return and
// month replaces the older one.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet");
  const { id } = await params;
  const body = parseBody(gstr9FileSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const f = body.data;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { clientId: true, gstin: true, financialYear: true } });
  if (!job) return notFound("GSTR-9 not found");
  const problem = await gstr9FileProblem(job, f);
  if (problem) return badRequest(problem);
  const storageKey = gstr9StorageKey(id, f.sha256, f.gzipped);
  if ((await objectSize(storageKey)) === null) return badRequest("The file didn't reach storage: upload it again");

  const monthKey = f.gst?.month ?? f.month ?? null;
  const month = monthKey ? new Date(`${monthKey}-01T00:00:00Z`) : null;
  const created = await prisma.$transaction(async (tx) => {
    // The same file again: nothing new
    const same = await tx.gstr9File.findFirst({ where: { jobId: id, kind: f.kind, sha256: f.sha256 }, select: { id: true } });
    if (same) return { id: same.id, duplicate: true };
    // One copy of a monthly return per month. A 2B or GSTR-1 / 1A JSON in
    // parts keeps every part (the JSONs are read in order, a later copy of a
    // document replacing the earlier one)
    if (month && !["GSTR2B_JSON", "GSTR2B_OTHER", "GSTR1_JSON", "GSTR1A_JSON"].includes(f.kind)) {
      await tx.gstr9File.deleteMany({ where: { jobId: id, kind: f.kind, month } });
    }
    const file = await tx.gstr9File.create({
      data: {
        jobId: id,
        kind: f.kind,
        month,
        fileName: f.fileName,
        contentType: f.contentType,
        storageKey,
        sha256: f.sha256,
        size: f.size,
        gzipped: f.gzipped,
        gst: f.gst ? (f.gst as Prisma.InputJsonValue) : Prisma.DbNull,
        uploadedById: access.userId,
      },
      select: { id: true },
    });
    await logGstr9(tx, { jobId: id, action: "file_added", note: `${FILE_KIND_LABELS[f.kind]}${monthKey ? ` ${monthKey}` : ""}: ${f.fileName}`, userId: access.userId });
    return { id: file.id, duplicate: false };
  });
  return NextResponse.json(created);
}
