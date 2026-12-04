import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { logGstr9 } from "@/lib/gstr9-server";
import { unseal } from "@/lib/secret-box";

// POST /api/gstr9/parties/[id]/password – shows an outside party's GST
// password to whoever asks; every time is logged with the name
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const party = await prisma.gstr9Party.findUnique({ where: { id }, select: { gstUsername: true, gstPassword: true } });
  if (!party) return notFound("Party not found");
  await logGstr9(prisma, { partyId: id, action: "password_viewed", userId: access.userId });
  return NextResponse.json({ username: party.gstUsername, password: unseal(party.gstPassword) }, { headers: { "Cache-Control": "no-store" } });
}
