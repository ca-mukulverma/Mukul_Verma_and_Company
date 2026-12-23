import { NextRequest, NextResponse } from "next/server";
import { notFound, requireComplianceAccess } from "@/lib/compliance-api";
import { panTurnoverOf } from "@/lib/gstr9-pan";

type Params = { params: Promise<{ id: string }> };

// GET /api/gstr9/jobs/[id]/pan – the year's turnover of every GSTIN of this
// one's PAN, as saved (decides GSTR-9C)
export async function GET(_request: NextRequest, { params }: Params) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const result = await panTurnoverOf((await params).id);
  if (!result) return notFound("GSTR-9 not found");
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
