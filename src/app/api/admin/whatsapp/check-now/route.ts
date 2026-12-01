import { NextResponse } from "next/server";
import { onlyAdmin, requireDeskAdmin } from "@/lib/desk-admin";
import { askListenerToCheck } from "@/lib/wa-intake";

export const dynamic = "force-dynamic";

// POST /api/admin/whatsapp/check-now – Admin only. The office PC's listener
// picks this up within a minute and sends its messages and group list at once.
export async function POST() {
  if (!(await requireDeskAdmin())) return onlyAdmin();
  if (!(await askListenerToCheck())) return NextResponse.json({ error: "Could not reach Redis, try again" }, { status: 503 });
  return NextResponse.json({ ok: true });
}
