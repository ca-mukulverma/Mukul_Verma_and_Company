import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { writeJson } from "@/lib/r2";
import { bad, run, update } from "@/lib/sg-desk/server";
import { type PBill, type RecoRecord, clearEntered, emptyRecord } from "@/lib/sg-desk/purchase";
import { patternKey, recordKey } from "@/lib/sg-desk/purchase-server";

export const dynamic = "force-dynamic";

const body = z.discriminatedUnion("op", [
  // How SG enters purchases in Tally (voucher type, ledgers per GST rate)
  z.object({ op: z.literal("pattern"), data: z.record(z.any()) }),
  // The GSTR-2B record after a check; refused if someone saved a newer check meanwhile
  z.object({ op: z.literal("record"), data: z.record(z.any()), base: z.number() }),
  // A bill just entered in Tally from SG Desk clears its "in 2B, not in Tally" line
  z.object({ op: z.literal("entered"), bill: z.record(z.any()), how: z.string().max(300) }),
]);

export async function POST(req: NextRequest) {
  return run(async () => {
    const parsed = body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    const input = parsed.data;
    if (JSON.stringify(input).length > 5_000_000) return bad("Too large");
    if (input.op === "pattern") {
      await writeJson(patternKey(), input.data, undefined);
      return NextResponse.json({ ok: true });
    }
    if (input.op === "record") {
      const { data } = await update<RecoRecord>(recordKey(), emptyRecord, (cur) => {
        if (cur.at && cur.at !== input.base) {
          // a check saved by someone else meanwhile: keep both runs' clearances
          const mine = input.data as unknown as RecoRecord;
          for (const [k, it] of Object.entries(cur.items)) if (!mine.items[k]) mine.items[k] = it;
          return mine;
        }
        return input.data as unknown as RecoRecord;
      });
      return NextResponse.json({ record: data });
    }
    const { data } = await update<RecoRecord>(recordKey(), emptyRecord, (cur) => {
      clearEntered(cur, input.bill as unknown as PBill, input.how);
      return cur;
    });
    return NextResponse.json({ record: data });
  });
}
