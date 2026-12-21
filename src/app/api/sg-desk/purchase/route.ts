import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/r2";
import { prefix, bad, run } from "@/lib/sg-desk/server";
import { createPBatch, patternKey, readPIndex, readRecord } from "@/lib/sg-desk/purchase-server";

export const dynamic = "force-dynamic";

// The purchase side of SG Desk at the start: the files, the pattern, the 2B record
export async function GET() {
  return run(async () =>
    NextResponse.json({ index: await readPIndex(), pattern: (await readJson(patternKey()))?.data ?? null, record: await readRecord() })
  );
}

const body = z.object({ filename: z.string().max(200), file: z.string().max(300), info: z.record(z.any()).default({}) });

// A new scan of purchase bills (the PDF is already uploaded through /api/sg-desk/files)
export async function POST(req: NextRequest) {
  return run(async (user) => {
    const parsed = body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    if (!parsed.data.file.startsWith(`${prefix()}files/`)) return bad("Bad file");
    return NextResponse.json({ batch: await createPBatch(user, parsed.data) });
  });
}
