import { NextResponse } from "next/server";
import { forbidden, notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { chainFor, loadTool, toolAccess } from "@/lib/gst-tools";

// GET /api/gst-tools/[id]/chain – what a GSTR-3B takes from the earlier steps:
// the GSTR-1 working(s) and GSTR-1A of its period, each month's finalised 2B
// result and files, deferred ITC to reclaim, the previous 3B's closing balances
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const tool = await loadTool((await params).id);
  if (!tool) return notFound();
  const a = await toolAccess(tool, access);
  if (!a.canView) return forbidden(a.why ?? undefined);
  return NextResponse.json(await chainFor(tool));
}
