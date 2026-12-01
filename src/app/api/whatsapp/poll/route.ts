import { NextResponse } from "next/server";
import { listenerFromRequest, takeCheckRequest } from "@/lib/wa-intake";

export const dynamic = "force-dynamic";

// GET /api/whatsapp/poll – the listener asks every minute whether Admin pressed
// "Check now" (docs/WHATSAPP_INTAKE.md). Redis only: never wakes the database.
export async function GET(request: Request) {
  if (!(await listenerFromRequest(request))) return NextResponse.json({ error: "Key not accepted" }, { status: 401 });
  return NextResponse.json({ checkNow: await takeCheckRequest() });
}
