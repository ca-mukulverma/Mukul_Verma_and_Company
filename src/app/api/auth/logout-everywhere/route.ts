import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { logActivity } from "@/lib/activity-logger";

// "Log out of all devices": raises the user's sessionVersion, so every session
// signed in before now is logged out within a minute by the JWT check in
// lib/auth.ts (see lib/session-version.ts). Nothing is re-issued: the device
// that asked signs itself out right after (Settings page).
//
// Anyone can do it for their own account. Admin can also do it for another user
// (body { userId }), e.g. for a lost phone; that user's password stays the same.
export async function POST(req: NextRequest) {
  const me = getSessionUser(await getServerSession(authOptions));
  if (!me) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => ({}));
  const requested = typeof body?.userId === "string" && body.userId ? body.userId : me.id;

  if (requested !== me.id && me.role !== "ADMIN") {
    return NextResponse.json(
      { error: "Only Admin can log out another user" },
      { status: 403 }
    );
  }

  const target = await prisma.user.findUnique({
    where: { id: requested },
    select: { id: true, name: true },
  });
  if (!target) {
    return NextResponse.json({ error: "User not found" }, { status: 404 });
  }

  await prisma.user.update({
    where: { id: target.id },
    data: { sessionVersion: { increment: 1 } },
  });

  try {
    await logActivity("user", "logged_out_everywhere", target.name, me.id, {
      userId: target.id,
      relatedUserIds: [target.id],
    });
  } catch (error) {
    console.error("Failed to log logout-everywhere activity:", error);
  }

  return NextResponse.json({ ok: true, self: target.id === me.id });
}
