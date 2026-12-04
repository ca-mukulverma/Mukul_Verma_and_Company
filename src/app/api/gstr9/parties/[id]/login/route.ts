import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { activePortalSettings } from "@/lib/gst-portal-settings";
import { logGstr9 } from "@/lib/gstr9-server";
import { unseal } from "@/lib/secret-box";

// POST /api/gstr9/parties/[id]/login – what the GST extension needs to open
// the portal for an outside party (as /api/compliance/gst-portal/login for a
// client): passed straight to the extension, which fills the fields and
// keeps nothing. Staff type the captcha and OTP. Logged.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const party = await prisma.gstr9Party.findUnique({ where: { id }, select: { gstUsername: true, gstPassword: true } });
  if (!party) return notFound("Party not found");
  await logGstr9(prisma, { partyId: id, action: "portal_login", userId: access.userId });
  return NextResponse.json(
    {
      settings: activePortalSettings(),
      login: party.gstUsername && party.gstPassword ? { username: party.gstUsername, password: unseal(party.gstPassword) } : null,
      party: [],
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
