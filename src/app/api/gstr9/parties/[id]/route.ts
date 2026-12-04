import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { partySchema } from "@/lib/gstr9";
import { logGstr9 } from "@/lib/gstr9-server";
import { seal } from "@/lib/secret-box";

// PATCH /api/gstr9/parties/[id] – an outside party's details and GST login.
// gstPassword left out keeps it; "" removes it. The GSTIN doesn't change: a
// new GSTIN is a new party.
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(partySchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const { gstPassword, ...rest } = body.data;
  const party = await prisma.gstr9Party.findUnique({ where: { id }, select: { id: true } });
  if (!party) return notFound("Party not found");
  await prisma.gstr9Party.update({
    where: { id },
    data: { ...rest, ...(gstPassword != null && { gstPassword: gstPassword ? seal(gstPassword) : null }) },
  });
  if (gstPassword != null) {
    await logGstr9(prisma, { partyId: id, action: gstPassword ? "password_changed" : "password_removed", userId: access.userId });
  }
  await logGstr9(prisma, { partyId: id, action: "party_updated", userId: access.userId });
  return NextResponse.json({ ok: true });
}
