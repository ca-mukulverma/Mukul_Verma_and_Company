import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { utcDate } from "@/lib/compliance-periods";

// POST /api/gstr9/jobs/[id]/payments – GSTR-3B table 6.1 (tax paid) read in
// the browser from 3B PDFs saved before 6.1 was read: kept on each file's
// figures, so table 9 of GSTR-9 is filled from them from now on.

const cell = z.number().min(-1e13).max(1e13);
const head = z.object({ payable: cell, itcIgst: cell, itcCgst: cell, itcSgst: cell, itcCess: cell, cash: cell, interest: cell, fee: cell });
const payment = z.object({ igst: head, cgst: head, sgst: head, cess: head });
const bodySchema = z.object({ items: z.array(z.object({ docId: z.string().min(1).max(40), payment })).min(1).max(40) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(bodySchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { clientId: true, financialYear: true, billId: true } });
  if (!job) return notFound("GSTR-9 not found");
  const ids = body.data.items.map((i) => i.docId);
  const fy = job.financialYear;

  // Only this job's GSTR-3Bs (the client's documents of the year, or the
  // files kept on an outside party's job)
  const docs = job.clientId
    ? await prisma.complianceDocument.findMany({
        where: { id: { in: ids }, clientId: job.clientId, gstMonth: { gte: utcDate(fy, 4), lte: utcDate(fy + 1, 3) } },
        select: { id: true, gst: true },
      })
    : await prisma.gstr9File.findMany({ where: { id: { in: ids }, jobId: id }, select: { id: true, gst: true } });
  const known = new Map(docs.map((d) => [d.id, d.gst as Record<string, unknown> | null]));
  const updates = body.data.items.filter((i) => known.get(i.docId)?.form === "GSTR3B");
  if (!updates.length) return badRequest("None of these files is a GSTR-3B of this GSTR-9");

  await prisma.$transaction(
    updates.map((u) => {
      const gst = { ...known.get(u.docId)!, payment: u.payment } as Prisma.InputJsonValue;
      return job.clientId ? prisma.complianceDocument.update({ where: { id: u.docId }, data: { gst } }) : prisma.gstr9File.update({ where: { id: u.docId }, data: { gst } });
    })
  );
  return NextResponse.json({ saved: updates.length });
}
