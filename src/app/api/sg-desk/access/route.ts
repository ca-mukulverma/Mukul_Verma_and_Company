import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { bad, sgUser } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

// Admin allots SG Desk to one or more MVC staff (docs/SG_DESK.md). The
// person sees it within a minute (the session re-reads the user each minute).
export async function GET() {
  const user = await sgUser();
  if (!user?.isAdmin) return bad("Only Admin allots SG Desk", 403);
  if (user.desk.code !== "sg") return bad(`${user.desk.short} Desk is allotted on Accounts → ${user.desk.name}`, 400);
  const people = await prisma.user.findMany({
    where: { isActive: true, role: { not: "ADMIN" } },
    select: { id: true, name: true, email: true, role: true, canUseSgDesk: true },
    orderBy: { name: "asc" },
  });
  return NextResponse.json({ people });
}

export async function PUT(req: NextRequest) {
  const user = await sgUser();
  if (!user?.isAdmin) return bad("Only Admin allots SG Desk", 403);
  if (user.desk.code !== "sg") return bad(`${user.desk.short} Desk is allotted on Accounts → ${user.desk.name}`, 400);
  const parsed = z.object({ userId: z.string().min(1).max(60), allowed: z.boolean() }).safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad("Bad request");
  await prisma.user.update({ where: { id: parsed.data.userId }, data: { canUseSgDesk: parsed.data.allowed } });
  return NextResponse.json({ ok: true });
}
