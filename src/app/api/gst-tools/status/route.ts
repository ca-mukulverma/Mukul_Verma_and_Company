import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { addMonths, monthKey } from "@/lib/compliance-periods";
import { twoBScope } from "@/lib/gst-tools";

// GET /api/gst-tools/status?item=<id> – for a compliance item's window:
//   GSTR-3B: each month's 2B reconciliation and the 3B workbench (saved / finalised),
//            and the finalised 3B's figures, to check the filed return against
//   GSTR-1:  the GSTR-1 workbench's figures, to check the filed return against
export async function GET(request: NextRequest) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const id = request.nextUrl.searchParams.get("item");
  if (!id) return badRequest("Which item?");
  const item = await prisma.complianceItem.findUnique({
    where: { id },
    select: { id: true, clientId: true, periodStart: true, periodEnd: true, workType: { select: { kind: true } }, gstr1Workbench: { select: { summary: true, workingAt: true } } },
  });
  if (!item) return notFound("Item not found");

  if (item.workType.kind === "GSTR1") {
    const s = (item.gstr1Workbench?.summary ?? null) as { table31?: { net?: { taxable: number; igst: number; cgst: number; sgst: number } } } | null;
    const net = s?.table31?.net;
    return NextResponse.json({
      working: net ? { taxable: round(net.taxable), tax: round(net.igst + net.cgst + net.sgst) } : null,
    });
  }
  if (item.workType.kind !== "GSTR3B") return NextResponse.json({});

  const months: Date[] = [];
  for (let m = item.periodStart; m <= item.periodEnd; m = addMonths(m, 1)) months.push(m);
  const [twoB, threeB] = await Promise.all([
    prisma.gstTool.findMany({
      where: { scope: { in: months.map((m) => twoBScope(item.clientId, m)) } },
      select: { id: true, periodStart: true, savedAt: true, finalisedAt: true },
    }),
    prisma.gstTool.findFirst({ where: { itemId: item.id, kind: "GSTR3B" }, select: { id: true, savedAt: true, finalisedAt: true, summary: true } }),
  ]);
  const byMonth = new Map(twoB.map((t) => [monthKey(t.periodStart), t]));
  const summary = (threeB?.summary ?? null) as { figures?: Record<string, number> } | null;
  return NextResponse.json({
    twoB: months.map((m) => {
      const t = byMonth.get(monthKey(m));
      return { month: monthKey(m), id: t?.id ?? null, savedAt: t?.savedAt?.toISOString() ?? null, finalisedAt: t?.finalisedAt?.toISOString() ?? null };
    }),
    threeB: threeB ? { id: threeB.id, savedAt: threeB.savedAt?.toISOString() ?? null, finalisedAt: threeB.finalisedAt?.toISOString() ?? null } : null,
    working: threeB?.finalisedAt && summary?.figures ? summary.figures : null,
  });
}

const round = (n: number) => Math.round(n * 100) / 100;
