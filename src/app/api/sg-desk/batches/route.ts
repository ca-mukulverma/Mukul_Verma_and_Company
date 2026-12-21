import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prefix, bad, createBatch, readIndex, run } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

export async function GET() {
  return run(async () => NextResponse.json({ index: await readIndex() }));
}

const body = z.object({
  kind: z.enum(["credit", "cash"]),
  filename: z.string().max(200),
  file: z.string().max(300),
  info: z.record(z.any()).default({}),
  bills: z.array(z.record(z.any())).max(5000),
});

// A new file: the credit bills of a GSTR-1 Excel, or a cash memo PDF
export async function POST(req: NextRequest) {
  return run(async (user) => {
    const parsed = body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    if (parsed.data.file && !parsed.data.file.startsWith(`${prefix()}files/`)) return bad("Bad file");
    const batch = await createBatch(user, parsed.data);
    return NextResponse.json({ batch });
  });
}
