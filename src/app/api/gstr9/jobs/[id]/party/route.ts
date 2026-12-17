import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { partyName } from "@/lib/compliance";
import { gstState } from "@/lib/gst-states";

// GET /api/gstr9/jobs/[id]/party – a regular client's GST registrations (main
// record first), so return files uploaded on its GSTR-9 are saved to its
// Compliance documents by GSTIN and period, as the GST download does
// (/api/compliance/gst-portal/login gives the same, with the login).
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { client: { select: { id: true, parentClientId: true } } } });
  if (!job) return notFound("GSTR-9 not found");
  if (!job.client) return badRequest("An outside party's files are kept on its GSTR-9");
  const mainId = job.client.parentClientId ?? job.client.id;
  const party = await prisma.client.findMany({
    where: { OR: [{ id: mainId }, { parentClientId: mainId }] },
    select: {
      id: true,
      contactPerson: true,
      companyName: true,
      gstin: true,
      tan: true,
      pan: true,
      complianceSubscriptions: { where: { active: true }, select: { workTypeId: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json(
    party
      .sort((a, b) => (a.id === mainId ? -1 : b.id === mainId ? 1 : 0))
      .map((r) => ({ id: r.id, name: partyName(r), gstin: r.gstin, tan: r.tan, pan: r.pan, state: gstState(r.gstin), subscribed: r.complianceSubscriptions.map((s) => s.workTypeId) })),
    { headers: { "Cache-Control": "no-store" } }
  );
}
