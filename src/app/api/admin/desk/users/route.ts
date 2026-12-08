import { NextRequest, NextResponse } from "next/server";
import { hash } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { bad, onlyAdmin, requireDeskAdmin } from "@/lib/desk-admin";

export const dynamic = "force-dynamic";

const LOGIN_RE = /^[a-z0-9._-]{3,30}$/;
const ROLES = ["STAFF", "ADMIN"];

// GET /api/admin/desk/users?desk=<id> – sign-in IDs of one Desk client (never the passwords)
export async function GET(request: NextRequest) {
  if (!(await requireDeskAdmin())) return onlyAdmin();
  const desk = request.nextUrl.searchParams.get("desk") ?? "";
  const users = await prisma.deskUser.findMany({
    where: { deskClientId: desk },
    orderBy: { login: "asc" },
    select: { id: true, login: true, name: true, role: true, active: true, lastLoginAt: true, createdBy: true, createdAt: true },
  });
  return NextResponse.json({ users });
}

// POST /api/admin/desk/users – { deskClientId, login, name, password, role }
export async function POST(request: NextRequest) {
  const admin = await requireDeskAdmin();
  if (!admin) return onlyAdmin();
  const b = await request.json().catch(() => ({}));
  const desk = await prisma.deskClient.findUnique({ where: { id: String(b.deskClientId ?? "") } });
  if (!desk) return bad("Choose a client");
  const login = String(b.login ?? "").trim().toLowerCase();
  if (!LOGIN_RE.test(login)) return bad("ID: 3–30 small letters / digits, no spaces, e.g. ramesh");
  const password = String(b.password ?? "");
  if (password.length < 6) return bad("Password: at least 6 characters");
  const role = ROLES.includes(String(b.role)) ? String(b.role) : "STAFF";
  if (await prisma.deskUser.findUnique({ where: { deskClientId_login: { deskClientId: desk.id, login } } }))
    return bad(`ID ${login} already exists for ${desk.name}`);
  const u = await prisma.deskUser.create({
    data: { deskClientId: desk.id, login, name: String(b.name ?? "").trim().slice(0, 60) || login, password: await hash(password, 12),
            role, createdBy: admin.name },
  });
  await prisma.deskEvent.create({ data: { deskClientId: desk.id, kind: "user", detail: `Sign-in ID ${login} (${role.toLowerCase()}) added by ${admin.name}` } });
  return NextResponse.json({ user: { id: u.id, login } }, { status: 201 });
}

// PATCH /api/admin/desk/users – { id, password?, active?, role?, name? }
export async function PATCH(request: NextRequest) {
  const admin = await requireDeskAdmin();
  if (!admin) return onlyAdmin();
  const b = await request.json().catch(() => ({}));
  const cur = await prisma.deskUser.findUnique({ where: { id: String(b.id ?? "") } });
  if (!cur) return bad("Choose an ID");
  const data: Record<string, unknown> = {};
  const what: string[] = [];
  if (typeof b.password === "string") {
    if (b.password.length < 6) return bad("Password: at least 6 characters");
    data.password = await hash(b.password, 12);
    what.push("password changed");
  }
  if (typeof b.active === "boolean") {
    data.active = b.active;
    what.push(b.active ? "switched on" : "switched off");
  }
  if (typeof b.role === "string" && ROLES.includes(b.role)) {
    data.role = b.role;
    what.push(`now ${b.role.toLowerCase()}`);
  }
  if (typeof b.name === "string" && b.name.trim()) data.name = b.name.trim().slice(0, 60);
  await prisma.deskUser.update({ where: { id: cur.id }, data });
  await prisma.deskEvent.create({
    data: { deskClientId: cur.deskClientId, kind: "user", detail: `Sign-in ID ${cur.login}: ${what.join(", ") || "details changed"} by ${admin.name}` },
  });
  return NextResponse.json({ ok: true });
}
