import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { ACCOUNTS_DESKS } from "@/lib/accounts/desks";
import { ACCESS_KEY, type AccessList } from "@/lib/accounts/server";
import { r2Configured, writeJson } from "@/lib/r2";

export const dynamic = "force-dynamic";

// Admin allots each Accounts desk to MVC staff (docs/ACCOUNTS.md): first switch = may open the desk, second
// switch = Reviewer (may close a month). One person allotted alone is the reviewer anyway. The person sees the
// change within a minute (the session re-reads the user each minute).
async function admin() {
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  return user?.role === "ADMIN" ? user : null;
}

const desksOf = (v: Prisma.JsonValue | null): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {});

async function people() {
  const rows = await prisma.user.findMany({
    where: { isActive: true, role: { not: "ADMIN" } },
    select: { id: true, name: true, email: true, role: true, canUseSgDesk: true, accountsDesks: true },
    orderBy: { name: "asc" },
  });
  return rows.map((p) => {
    const d = desksOf(p.accountsDesks);
    return { id: p.id, name: p.name, email: p.email, role: p.role, desks: { ...d, ...(p.canUseSgDesk ? { sg: "staff" } : {}) } as Record<string, string> };
  });
}

// The list the desk windows read from R2 (no database wake-up when a desk opens)
async function publish(list: Awaited<ReturnType<typeof people>>) {
  if (!r2Configured()) return;
  const out: AccessList = {};
  for (const d of ACCOUNTS_DESKS) {
    out[d.code] = list.filter((p) => p.desks[d.code]).map((p) => ({ id: p.id, name: p.name, level: p.desks[d.code] === "reviewer" ? "reviewer" : "staff" }));
  }
  await writeJson(ACCESS_KEY, out, undefined);
}

export async function GET() {
  if (!(await admin())) return NextResponse.json({ error: "Only Admin allots the Accounts desks" }, { status: 403 });
  return NextResponse.json({ people: await people() });
}

export async function PUT(req: NextRequest) {
  if (!(await admin())) return NextResponse.json({ error: "Only Admin allots the Accounts desks" }, { status: 403 });
  const parsed = z
    .object({ userId: z.string().min(1).max(60), desk: z.enum(["sg", "gudakesa", "mc", "amrapali", "advitiya"]), level: z.enum(["none", "staff", "reviewer"]) })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const { userId, desk, level } = parsed.data;
  if (desk === "sg") {
    await prisma.user.update({ where: { id: userId }, data: { canUseSgDesk: level !== "none" } });
  } else {
    const row = await prisma.user.findUnique({ where: { id: userId }, select: { accountsDesks: true } });
    if (!row) return NextResponse.json({ error: "No such person" }, { status: 404 });
    const d = { ...desksOf(row.accountsDesks) };
    if (level === "none") delete d[desk];
    else d[desk] = level;
    await prisma.user.update({ where: { id: userId }, data: { accountsDesks: Object.keys(d).length ? d : Prisma.DbNull } });
  }
  const list = await people();
  try {
    await publish(list);
  } catch {
    // the switches are saved; the list for the desk windows is written again on the next change
  }
  return NextResponse.json({ ok: true, people: list });
}
