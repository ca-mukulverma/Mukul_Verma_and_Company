import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { r2Configured, writeJson } from "@/lib/r2";
import { lastSeen } from "@/lib/desk";
import { defaultSettings, SOP_CLIENTS, withDefaults } from "@/lib/audit/settings";
import { accessKey, auditClients, bad, issuesOf, K, settingsOf, syncState, update } from "@/lib/audit/server";
import { onVisitList } from "@/lib/audit/categories";
import { istDay, pulledOn } from "@/lib/audit/sync";

export const dynamic = "force-dynamic";

// GET  /api/audit  the audit clients this person may open, with open issues and the last pull (cards page).
//                  Admin also gets the Control Centre clients of the Audit Agent not set up here yet.
// POST /api/audit  Admin: set up a client on the Audit Desk from its Control Centre client (code).
export async function GET() {
  if (!r2Configured()) return bad("Storage is not set up", 503);
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (!user) return bad("Sign in", 401);
  const desks = (session?.user as { accountsDesks?: Record<string, string> | null } | undefined)?.accountsDesks ?? {};
  const admin = user.role === "ADMIN";
  const all = await auditClients();
  const mine = all.filter((c) => admin || desks[accessKey(c.code)]);
  const seen = await lastSeen(mine.map((c) => c.code));
  const rows = await Promise.all(
    mine.map(async (c) => {
      const [s, st, issues] = await Promise.all([settingsOf(c.code), syncState(c.code), issuesOf(c.code)]);
      const open = issues.filter((i) => i.status !== "closed" && onVisitList(i));
      return {
        code: c.code, name: s?.name ?? c.name, kind: s?.kind, staff: s?.staff?.name ?? null, level: admin ? "admin" : desks[accessKey(c.code)],
        open: open.length, high: open.filter((i) => i.severity === "high").length, awaiting: open.filter((i) => i.status === "not_done" && !i.reasonVerdict).length,
        lastPull: st.lastPull, agentSeen: seen[c.code] ?? null, today: pulledOn(st, istDay(new Date().toISOString())),
      };
    }),
  );
  let notSetUp: { code: string; name: string }[] = [];
  if (admin) {
    const desk = await prisma.deskClient.findMany({ where: { app: "AUDIT_DESK", active: true }, select: { code: true, name: true } });
    notSetUp = desk.filter((d) => !all.some((c) => c.code === d.code));
  }
  return NextResponse.json({ clients: rows, notSetUp, admin });
}

export async function POST(req: NextRequest) {
  if (!r2Configured()) return bad("Storage is not set up", 503);
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (user?.role !== "ADMIN") return bad("Only Admin sets up audit clients", 403);
  const p = z.object({ code: z.string().regex(/^[A-Z0-9_-]{2,30}$/) }).safeParse(await req.json().catch(() => null));
  if (!p.success) return bad("Choose the client");
  const desk = await prisma.deskClient.findUnique({ where: { code: p.data.code }, select: { code: true, name: true, app: true } });
  if (!desk || desk.app !== "AUDIT_DESK") return bad("Add the client in Admin → Control Centre first, with the app Audit Agent");
  if (await settingsOf(desk.code)) return bad("Already set up");
  // the two SOP clients start with what their SOP says (kind, contacts, partner); Admin checks the rest
  const sop = SOP_CLIENTS.find((c) => c.code === desk.code);
  const s = withDefaults({ ...defaultSettings(desk.code, desk.name), ...(sop ?? {}), code: desk.code, name: sop?.name ?? desk.name, tallyCompany: desk.name });
  await writeJson(K.settings(desk.code), s, null);
  await update<{ code: string; name: string }[]>(K.clients, () => [], (list) => [...list.filter((c) => c.code !== desk.code), { code: desk.code, name: s.name }]);
  return NextResponse.json({ settings: s });
}
