import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { FILE_KIND_LABELS, type Gstr9FileKind } from "@/lib/gstr9";
import { logGstr9 } from "@/lib/gstr9-server";
import { deleteObject, downloadUrl, r2Configured } from "@/lib/r2";

type Params = { params: Promise<{ fileId: string }> };

// GET /api/gstr9/files/[fileId] – opens a short-lived download link
export async function GET(_request: NextRequest, { params }: Params) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const file = await prisma.gstr9File.findUnique({ where: { id: (await params).fileId }, select: { storageKey: true, fileName: true } });
  if (!file) return notFound("File not found");
  if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet");
  return NextResponse.redirect(await downloadUrl(file.storageKey, file.fileName));
}

// DELETE /api/gstr9/files/[fileId]
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const file = await prisma.gstr9File.findUnique({
    where: { id: (await params).fileId },
    select: { id: true, jobId: true, kind: true, fileName: true, storageKey: true, job: { select: { billId: true } } },
  });
  if (!file) return notFound("File not found");
  if (file.job.billId) return badRequest("This GSTR-9 is billed: its files can't be removed");
  await prisma.gstr9File.delete({ where: { id: file.id } });
  await logGstr9(prisma, { jobId: file.jobId, action: "file_removed", note: `${FILE_KIND_LABELS[file.kind as Gstr9FileKind] ?? file.kind}: ${file.fileName}`, userId: access.userId });
  const stillUsed = await prisma.gstr9File.count({ where: { storageKey: file.storageKey } });
  if (!stillUsed && r2Configured()) await deleteObject(file.storageKey).catch((e) => console.error("Failed to delete stored file:", e));
  return NextResponse.json({ ok: true });
}
