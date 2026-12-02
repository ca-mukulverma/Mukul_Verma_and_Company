import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { forbidden, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { dateKey, monthKey, periodLabel } from "@/lib/compliance-periods";

// Training sessions (see docs/GST_CHAIN.md#training)
// GET  – the sessions this person may see: Admin all, a trainer their own; Admin also gets the staff list
// POST – Admin creates one { title, topic, trainerId, notes }

const TOPICS = ["ALL", "GSTR1", "GSTR2B", "GSTR3B"] as const;

export async function GET() {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const sessions = await prisma.trainingSession.findMany({
    where: access.isAdmin ? {} : { trainerId: access.userId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      title: true,
      topic: true,
      notes: true,
      createdAt: true,
      trainer: { select: { id: true, name: true } },
      createdBy: { select: { name: true } },
      tools: {
        orderBy: [{ partyName: "asc" }, { periodStart: "asc" }, { kind: "asc" }],
        select: { id: true, kind: true, partyName: true, gstin: true, frequency: true, periodStart: true, savedAt: true, finalisedAt: true },
      },
    },
  });
  const staff = access.isAdmin
    ? await prisma.user.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, role: true } })
    : null;
  return NextResponse.json({
    isAdmin: access.isAdmin,
    me: access.userId,
    staff,
    sessions: sessions.map((s) => ({
      ...s,
      createdAt: s.createdAt.toISOString(),
      createdBy: s.createdBy?.name ?? null,
      tools: s.tools.map((t) => ({
        id: t.id,
        kind: t.kind,
        party: t.partyName,
        gstin: t.gstin,
        quarterly: t.frequency === "QUARTERLY",
        month: monthKey(t.periodStart),
        period: periodLabel(t.frequency, t.periodStart),
        periodStart: dateKey(t.periodStart),
        savedAt: t.savedAt?.toISOString() ?? null,
        finalisedAt: t.finalisedAt?.toISOString() ?? null,
      })),
    })),
  });
}

const schema = z.object({
  title: z.string().trim().min(3, "Give the session a title").max(120),
  topic: z.enum(TOPICS),
  trainerId: z.string().min(1, "Choose the trainer"),
  notes: z.string().trim().max(2000).optional(),
});

export async function POST(request: NextRequest) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  if (!access.isAdmin) return forbidden("Only Admin creates training sessions");
  const body = parseBody(schema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const trainer = await prisma.user.findFirst({ where: { id: body.data.trainerId, isActive: true }, select: { id: true } });
  if (!trainer) return forbidden("Choose an active user as the trainer");
  const session = await prisma.trainingSession.create({
    data: { title: body.data.title, topic: body.data.topic, trainerId: trainer.id, createdById: access.userId, notes: body.data.notes || null },
    select: { id: true },
  });
  return NextResponse.json(session);
}
