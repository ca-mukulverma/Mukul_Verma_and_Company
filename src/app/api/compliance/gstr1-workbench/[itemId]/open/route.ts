import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { CURRENT_WORKBENCH_VERSION, loadWorkbenchItem, WORKBENCH_VERSIONS } from "@/lib/gstr1-workbench";

// GET /api/compliance/gstr1-workbench/[itemId]/open – opens the workbench page
// of the version the period's work was made on (a new period: the current one)
export async function GET(request: NextRequest, { params }: { params: Promise<{ itemId: string }> }) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { itemId } = await params;
  const item = await loadWorkbenchItem(itemId);
  if (!item) return notFound("This GSTR-1 period was not found");
  const wb = await prisma.gstr1Workbench.findUnique({ where: { itemId }, select: { version: true } });
  const version = wb && WORKBENCH_VERSIONS.includes(wb.version) ? wb.version : CURRENT_WORKBENCH_VERSION;
  return NextResponse.redirect(new URL(`/gstr1-workbench/${version}.html?item=${encodeURIComponent(itemId)}`, request.url));
}
