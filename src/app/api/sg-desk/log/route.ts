import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { appendLog, bad, readLog, run } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return run(async () => {
    const month = req.nextUrl.searchParams.get("month") ?? "";
    if (!/^\d{4}-\d{2}$/.test(month)) return bad("Choose a month");
    return NextResponse.json({ log: await readLog(month) });
  });
}

const entry = z.object({
  bill_id: z.string().nullable(),
  bill_no: z.string().max(100).optional(),
  action: z.string().max(400),
  ok: z.boolean(),
  message: z.string().max(5000).default(""),
  response: z.string().max(20000).optional(),
});

// What was sent to Tally and Tally's answer
export async function POST(req: NextRequest) {
  return run(async (user) => {
    const parsed = z.object({ entries: z.array(entry).min(1).max(50) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    await appendLog(user, parsed.data.entries);
    return NextResponse.json({ ok: true });
  });
}
