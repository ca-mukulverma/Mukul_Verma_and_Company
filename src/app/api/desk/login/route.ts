import { NextResponse } from "next/server";
import { compare } from "bcryptjs";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import { deskFromRequest } from "@/lib/desk";

export const dynamic = "force-dynamic";

const FAILS = "desk:loginfail:"; // + code + ":" + login -> wrong tries in the last 15 minutes
const MAX_FAILS = 8;

async function fails(k: string): Promise<number> {
  try {
    return Number((await redis.get(k)) ?? 0);
  } catch {
    return 0;
  }
}

async function failed(k: string) {
  try {
    await redis.incr(k);
    await redis.expire(k, 15 * 60);
  } catch {
    /* optional */
  }
}

// POST /api/desk/login { login, password } – a person signs in to the desktop software (SG Desk).
// Key in "Authorization: Bearer mvcd_…". Two kinds of ID:
//   • an ID made for this client under Control Centre → Clients → Sign-in IDs (role staff / admin)
//   • an MVC Admin of this website, with their own email and password (always admin)
// Wrong ID / password: 200 { ok: false, error } (401 stays "key not accepted").
export async function POST(request: Request) {
  const who = await deskFromRequest(request);
  if (!who) return NextResponse.json({ error: "Key not accepted" }, { status: 401 });
  const b = await request.json().catch(() => ({}));
  const login = String(b.login ?? "").trim().toLowerCase().slice(0, 75);
  const password = String(b.password ?? "");
  if (!login || !password) return NextResponse.json({ ok: false, error: "Enter your ID and password" });
  const fk = `${FAILS}${who.code}:${login}`;
  if ((await fails(fk)) >= MAX_FAILS)
    return NextResponse.json({ ok: false, error: "Too many wrong tries. Wait 15 minutes or ask MVC." });
  const wrong = async () => {
    await failed(fk);
    return NextResponse.json({ ok: false, error: "Wrong ID or password" });
  };

  if (login.includes("@")) {
    const u = await prisma.user.findUnique({
      where: { email: login },
      select: { id: true, name: true, password: true, role: true, isActive: true },
    });
    if (!u || !u.isActive || u.role !== "ADMIN" || !u.password || !(await compare(password, u.password))) return wrong();
    await prisma.deskEvent.create({ data: { deskClientId: who.id, kind: "login", detail: `MVC admin ${u.name} signed in` } });
    return NextResponse.json({ ok: true, login, name: u.name, role: "admin", mvc: true });
  }

  const u = await prisma.deskUser.findUnique({ where: { deskClientId_login: { deskClientId: who.id, login } } });
  if (!u || !u.active || !(await compare(password, u.password))) return wrong();
  await prisma.deskUser.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
  return NextResponse.json({ ok: true, login: u.login, name: u.name, role: u.role === "ADMIN" ? "admin" : "staff" });
}
