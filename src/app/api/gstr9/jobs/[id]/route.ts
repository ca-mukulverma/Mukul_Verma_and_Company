import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, dateString, forbidden, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { Prisma } from "@prisma/client";
import { GSTR9_STATUSES, R9C_MODES, R9C_LABELS, STATUS_LABELS, quarterLabel, panOf, settle9cMode, rupeeText, yearQuarters } from "@/lib/gstr9";
import { billIfFiled, loadJob, logGstr9 } from "@/lib/gstr9-server";
import { r2Configured, deleteObject } from "@/lib/r2";

type Params = { params: Promise<{ id: string }> };

// GET /api/gstr9/jobs/[id] – the job, its files and the returns of the year
export async function GET(_request: NextRequest, { params }: Params) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const job = await loadJob((await params).id);
  if (!job) return notFound("GSTR-9 not found");
  return NextResponse.json(job, { headers: { "Cache-Control": "no-store" } });
}

const arn = z
  .string()
  .trim()
  .toUpperCase()
  .max(20)
  .refine((v) => v === "" || /^[A-Z0-9]{10,20}$/.test(v), "Enter the ARN as on the portal")
  .transform((v) => v || null);
const amount = z.number().min(0).max(1e13).nullable();

const patchSchema = z.object({
  status: z.enum(GSTR9_STATUSES).optional(),
  assignedToId: z.string().min(1).nullable().optional(),
  panTurnover: amount.optional(),
  prevYearAato: amount.optional(),
  gstr9cMode: z.enum(R9C_MODES).optional(),
  remarks: z.string().trim().max(5000).nullable().optional(),
  removePassword: z.boolean().optional(),
  gstr9Arn: arn.nullable().optional(),
  gstr9FiledOn: dateString.nullable().optional(),
  gstr9cArn: arn.nullable().optional(),
  gstr9cFiledOn: dateString.nullable().optional(),
  // Quarters filed quarterly, set by hand (their first months); null: from the returns
  filingQuarters: z.array(z.string().regex(/^20\d{2}-(01|04|07|10)$/)).max(4).nullable().optional(),
});

const dateOf = (s: string | null | undefined) => (s == null ? s : new Date(`${s}T00:00:00Z`));

// PATCH /api/gstr9/jobs/[id] – status, who works on it, turnover and 9C, filing
export async function PATCH(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(patchSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const d = body.data;
  const job = await prisma.gstr9Job.findUnique({
    where: { id },
    select: { id: true, gstin: true, financialYear: true, status: true, panTurnover: true, gstr9cMode: true, gstr9Arn: true, gstr9cArn: true, billId: true },
  });
  if (!job) return notFound("GSTR-9 not found");
  if (job.billId && (d.gstr9Arn !== undefined || d.gstr9cArn !== undefined || d.gstr9cMode !== undefined)) {
    return badRequest("The bill is raised: filing details and 9C can't be changed now");
  }
  // Sent together from the filing box
  if ((d.gstr9Arn && !d.gstr9FiledOn) || (d.gstr9cArn && !d.gstr9cFiledOn)) {
    return badRequest("Enter the date of filing with the ARN");
  }

  // The portal takes GSTR-9C only after GSTR-9 is filed
  if (d.gstr9cArn && !(d.gstr9Arn !== undefined ? d.gstr9Arn : job.gstr9Arn)) return badRequest("GSTR-9 is filed first: enter its ARN too");

  const quarters = d.filingQuarters ? yearQuarters(job.financialYear).filter((q) => d.filingQuarters!.includes(q)) : d.filingQuarters;
  if (d.filingQuarters && quarters!.length !== new Set(d.filingQuarters).size) return badRequest("Choose quarters of this GSTR-9's year");

  const panTurnover = d.panTurnover !== undefined ? d.panTurnover : job.panTurnover == null ? null : Number(job.panTurnover);
  const mode = settle9cMode(d.gstr9cMode ?? job.gstr9cMode, panTurnover);
  if (d.gstr9cMode && d.gstr9cMode !== mode && d.gstr9cMode !== "compulsory") {
    return badRequest(`Aggregate turnover is above ₹5 crore: GSTR-9C must be filed`);
  }

  const notes: string[] = [];
  if (d.status && d.status !== job.status) notes.push(`Status: ${STATUS_LABELS[d.status]}`);
  if (d.panTurnover !== undefined) notes.push(`Aggregate turnover ${rupeeText(d.panTurnover)}`);
  if (mode !== job.gstr9cMode) notes.push(R9C_LABELS[mode]);
  if (quarters !== undefined) {
    notes.push(quarters === null ? "Filing frequency: from the returns" : quarters.length ? `Quarterly (QRMP): ${quarters.map(quarterLabel).join(", ")}; monthly otherwise` : "Filing frequency: monthly all year");
  }
  if (d.gstr9Arn !== undefined && d.gstr9Arn !== job.gstr9Arn) notes.push(d.gstr9Arn ? `GSTR-9 filed: ${d.gstr9Arn}` : "GSTR-9 ARN removed");
  if (d.gstr9cArn !== undefined && d.gstr9cArn !== job.gstr9cArn) notes.push(d.gstr9cArn ? `GSTR-9C filed: ${d.gstr9cArn}` : "GSTR-9C ARN removed");

  await prisma.gstr9Job.update({
    where: { id },
    data: {
      ...(d.status && { status: d.status }),
      ...(d.assignedToId !== undefined && { assignedToId: d.assignedToId }),
      ...(d.panTurnover !== undefined && { panTurnover: d.panTurnover }),
      ...(d.prevYearAato !== undefined && { prevYearAato: d.prevYearAato }),
      ...(quarters !== undefined && { filingQuarters: quarters === null ? Prisma.DbNull : quarters }),
      gstr9cMode: mode,
      ...(d.remarks !== undefined && { remarks: d.remarks || null }),
      ...(d.removePassword !== undefined && { removePassword: d.removePassword }),
      ...(d.gstr9Arn !== undefined && { gstr9Arn: d.gstr9Arn, ...(d.gstr9Arn === null && { gstr9FiledOn: null }) }),
      ...(d.gstr9FiledOn !== undefined && d.gstr9Arn !== null && { gstr9FiledOn: dateOf(d.gstr9FiledOn) }),
      ...(d.gstr9cArn !== undefined && { gstr9cArn: d.gstr9cArn, ...(d.gstr9cArn === null && { gstr9cFiledOn: null }) }),
      ...(d.gstr9cFiledOn !== undefined && d.gstr9cArn !== null && { gstr9cFiledOn: dateOf(d.gstr9cFiledOn) }),
    },
  });
  if (notes.length) await logGstr9(prisma, { jobId: id, action: "updated", note: notes.join(" · "), userId: access.userId });

  // The turnover is the whole firm's: kept the same on its other GSTINs of
  // the year (not those already billed)
  const pan = panOf(job.gstin);
  if (d.panTurnover != null && pan) {
    const others = await prisma.gstr9Job.findMany({
      where: { id: { not: id }, financialYear: job.financialYear, gstin: { contains: pan }, billId: null },
      select: { id: true, gstin: true, gstr9cMode: true, panTurnover: true },
    });
    for (const o of others) {
      if (panOf(o.gstin) !== pan || (o.panTurnover != null && Number(o.panTurnover) === d.panTurnover)) continue;
      const otherMode = settle9cMode(o.gstr9cMode, d.panTurnover);
      await prisma.gstr9Job.update({ where: { id: o.id }, data: { panTurnover: d.panTurnover, gstr9cMode: otherMode } });
      const note = `Aggregate turnover ${rupeeText(d.panTurnover)} (from ${job.gstin}, same PAN)${otherMode !== o.gstr9cMode ? ` · ${R9C_LABELS[otherMode]}` : ""}`;
      await logGstr9(prisma, { jobId: o.id, action: "updated", note, userId: access.userId });
    }
  }
  const billed = await billIfFiled(id, access.userId);
  return NextResponse.json({ job: await loadJob(id), billed: !!billed });
}

// DELETE /api/gstr9/jobs/[id] – Admins and Partners, before it is billed. An
// outside party stays saved for another year.
export async function DELETE(_request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  if (!access.isManager) return forbidden("Only Admins and Partners can remove a GSTR-9");
  const { id } = await params;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { billId: true, files: { select: { storageKey: true } } } });
  if (!job) return notFound("GSTR-9 not found");
  if (job.billId) return badRequest("This GSTR-9 is billed: it can't be removed");
  await prisma.gstr9Job.delete({ where: { id } });
  if (r2Configured()) {
    for (const key of new Set(job.files.map((f) => f.storageKey))) {
      const used = await prisma.gstr9File.count({ where: { storageKey: key } });
      if (!used) await deleteObject(key).catch((e) => console.error("Failed to delete stored file:", e));
    }
  }
  return NextResponse.json({ ok: true });
}
