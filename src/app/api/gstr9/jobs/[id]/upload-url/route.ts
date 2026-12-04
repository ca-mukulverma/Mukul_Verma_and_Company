import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { gstr9FileProblem, gstr9FileSchema, gstr9StorageKey } from "@/lib/gstr9-server";
import { objectSize, r2Configured, uploadUrl } from "@/lib/r2";

// POST /api/gstr9/jobs/[id]/upload-url – where the browser uploads a file of
// the job (as /api/compliance/documents/upload-url). The same file already
// stored needs no upload.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  if (!r2Configured()) return badRequest("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md");
  const { id } = await params;
  const body = parseBody(gstr9FileSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { clientId: true, gstin: true, financialYear: true } });
  if (!job) return notFound("GSTR-9 not found");
  const problem = await gstr9FileProblem(job, body.data);
  if (problem) return badRequest(problem);
  const key = gstr9StorageKey(id, body.data.sha256, body.data.gzipped);
  if ((await objectSize(key)) !== null) return NextResponse.json({ key, alreadyStored: true });
  return NextResponse.json({ key, alreadyStored: false, url: await uploadUrl(key, body.data.contentType, body.data.gzipped) });
}
