import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { monthKey } from "@/lib/compliance-periods";
import { billsOf } from "@/lib/purchase-bills";

// GSTR-2B on the client's page (see docs/GST_CHAIN.md#on-the-clients-page):
// GET  – the client's 2B months and its bills record (?done=1: bills closed in the last 6 months)
// POST – { action: "done" | "undo", ids } marks bills done by hand, or open again

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const client = await prisma.client.findUnique({ where: { id }, select: { id: true } });
  if (!client) return notFound("Client not found");
  const done = request.nextUrl.searchParams.get("done") === "1";
  const [tools, bills] = await Promise.all([
    prisma.gstTool.findMany({
      where: { clientId: id, kind: "GSTR2B", trainingSessionId: null },
      orderBy: { periodStart: "desc" },
      take: 36,
      select: { id: true, periodStart: true, savedAt: true, finalisedAt: true, finalisedBy: { select: { name: true } }, rawPurgedAt: true },
    }),
    billsOf(id, done),
  ]);
  return NextResponse.json({
    months: tools.map((t) => ({
      id: t.id,
      month: monthKey(t.periodStart),
      savedAt: t.savedAt?.toISOString() ?? null,
      finalisedAt: t.finalisedAt?.toISOString() ?? null,
      finalisedBy: t.finalisedBy?.name ?? null,
      filesDeleted: !!t.rawPurgedAt,
    })),
    bills,
  });
}

const schema = z.object({ action: z.enum(["done", "undo"]), ids: z.array(z.string().min(1).max(40)).min(1).max(2000) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(schema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const { action, ids } = body.data;
  const { count } = await prisma.purchaseBill.updateMany({
    where: { clientId: id, id: { in: ids } },
    data:
      action === "done"
        ? { done: true, doneAt: new Date(), doneHow: "by hand", doneById: access.userId }
        : { done: false, doneAt: null, doneHow: null, doneMonth: null, doneById: null },
  });
  return NextResponse.json({ count });
}
