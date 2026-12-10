import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { r2Configured } from "@/lib/r2";
import { buildJobDetail, detailDocsUrl } from "@/lib/gstr9-detail-server";
import { logGstr9 } from "@/lib/gstr9-server";

type Params = { params: Promise<{ id: string }> };

// Reading many large JSONs from storage takes a while
export const maxDuration = 60;

// POST /api/gstr9/jobs/[id]/detail – reads the year's GSTR-1 / 1A and 2B
// JSONs (and April – October next year's) invoice by invoice and keeps the
// result on the job: rate-wise sales, HSN, next and previous year's items
export async function POST(_request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  if (!r2Configured()) return badRequest("File storage is not set up");
  const { id } = await params;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { id: true, clientId: true, financialYear: true } });
  if (!job) return notFound("GSTR-9 not found");
  const detail = await buildJobDetail(job, access.name ?? "");
  await logGstr9(prisma, { jobId: id, action: "detail_read", note: `${detail.files.sales} GSTR-1 and ${detail.files.twoB} GSTR-2B JSON files read`, userId: access.userId });
  return NextResponse.json(detail);
}

// GET /api/gstr9/jobs/[id]/detail – a short-lived link to the documents read
// (gzipped JSON: { sales, purchases }) for matching with the books
export async function GET(_request: NextRequest, { params }: Params) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { detailAt: true } });
  if (!job) return notFound("GSTR-9 not found");
  if (!job.detailAt) return badRequest("The JSONs are not read yet: press Read everything again");
  return NextResponse.json({ url: await detailDocsUrl(id) }, { headers: { "Cache-Control": "no-store" } });
}
