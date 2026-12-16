import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readJson } from "@/lib/r2";
import { bad, run } from "@/lib/sg-desk/server";
import type { PBatch } from "@/lib/sg-desk/purchase";
import { POp, deletePBatch, pBatchKey, patchPBatch } from "@/lib/sg-desk/purchase-server";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };
const validId = (id: string) => /^[a-z0-9]{6,30}$/.test(id);

export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return run(async () => {
    if (!validId(id)) return bad("Bad file");
    const got = await readJson<PBatch>(pBatchKey(id));
    if (!got) return bad("This file is no longer there", 404);
    return NextResponse.json({ batch: got.data });
  });
}

const bill = z.record(z.any());
const op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("save"), bills: z.array(bill.and(z.object({ id: z.string() }))).max(2000) }),
  z.object({ op: z.literal("add"), bills: z.array(bill).max(1000) }),
  z.object({ op: z.literal("remove"), ids: z.array(z.string()).max(2000) }),
  z.object({ op: z.literal("info"), info: z.record(z.any()) }),
  z.object({ op: z.literal("claim"), id: z.string() }),
  z.object({ op: z.literal("release"), id: z.string() }),
]);

export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return run(async (user) => {
    if (!validId(id)) return bad("Bad file");
    const parsed = z.object({ ops: z.array(op).min(1).max(20) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    return NextResponse.json(await patchPBatch(user, id, parsed.data.ops as POp[]));
  });
}

export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return run(async () => {
    if (!validId(id)) return bad("Bad file");
    await deletePBatch(id);
    return NextResponse.json({ ok: true });
  });
}
