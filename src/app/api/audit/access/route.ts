import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { accessKey, auditClients, bad, K, settingsOf, update } from "@/lib/audit/server";
import type { AuditSettings } from "@/lib/audit/types";

export const dynamic = "force-dynamic";

// Admin allots each audit client to MVC staff: Staff (visits, marks) or Reviewer (judges reasons, pushes, gets the
// 15-day report). Kept in User.accountsDesks as "audit:<CODE>" (no new table); the person sees it within a minute.
// The first staff member allotted to a client becomes its visit staff; later changes go through Handover.
async function admin() {
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  return user?.role === "ADMIN" ? user : null;
}

const desksOf = (v: Prisma.JsonValue | null): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {});

async function people() {
  const rows = await prisma.user.findMany({ where: { isActive: true, role: { not: "ADMIN" } }, select: { id: true, name: true, email: true, accountsDesks: true }, orderBy: { name: "asc" } });
  return rows.map((p) => ({ id: p.id, name: p.name, email: p.email, audit: Object.fromEntries(Object.entries(desksOf(p.accountsDesks)).filter(([k]) => k.startsWith("audit:")).map(([k, v]) => [k.slice(6), v])) }));
}

export async function GET() {
  if (!(await admin())) return bad("Only Admin allots audit clients", 403);
  return NextResponse.json({ people: await people(), clients: await auditClients() });
}

export async function PUT(req: NextRequest) {
  if (!(await admin())) return bad("Only Admin allots audit clients", 403);
  const p = z.object({ userId: z.string().min(1).max(60), code: z.string().regex(/^[A-Z0-9_-]{2,30}$/), level: z.enum(["none", "staff", "reviewer"]) }).safeParse(await req.json().catch(() => null));
  if (!p.success) return bad("Bad request");
  const { userId, code, level } = p.data;
  const s = await settingsOf(code);
  if (!s) return bad("Set up the client first");
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, accountsDesks: true } });
  if (!row) return bad("No such person", 404);
  const d = { ...desksOf(row.accountsDesks) };
  if (level === "none") delete d[accessKey(code)];
  else d[accessKey(code)] = level;
  await prisma.user.update({ where: { id: userId }, data: { accountsDesks: Object.keys(d).length ? d : Prisma.DbNull } });
  const name = row.name ?? "Staff";
  await update<AuditSettings>(K.settings(code), () => s, (cur) => ({
    ...cur,
    reviewer: level === "reviewer" ? { id: userId, name } : cur.reviewer?.id === userId ? null : cur.reviewer,
    staff: level === "staff" && !cur.staff ? { id: userId, name, since: new Date().toISOString().slice(0, 10) } : level === "none" && cur.staff?.id === userId ? null : cur.staff,
  }));
  return NextResponse.json({ ok: true, people: await people() });
}
