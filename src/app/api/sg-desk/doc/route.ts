/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readJson, writeJson } from "@/lib/r2";
import { DOCS, DocName, bad, key, run, update } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  return run(async () => {
    const name = req.nextUrl.searchParams.get("name") as DocName;
    if (!DOCS.includes(name)) return bad("Unknown document");
    return NextResponse.json({ data: (await readJson(key(`${name}.json`)))?.data ?? null });
  });
}

const kinds = z.object({ b2b: z.number().optional(), b2c: z.number().optional() });
const code = { hsn: z.string().max(8), desc: z.string().max(200), uqc: z.string().max(10) };
const itemHsn = z.object({ ...code, qty: kinds.optional(), software: z.number().optional(), parts: z.array(z.object({ ...code, value: kinds, qty: kinds })).max(30).optional() });

const body = z.discriminatedUnion("op", [
  // Whole document (settings, pattern, what was read from Tally)
  z.object({ op: z.literal("put"), name: z.enum(["settings", "profile", "profile_learned", "sync_info", "existing"]), data: z.any() }),
  // Remembered choices: party -> ledger, item -> stock item, HSN codes
  z.object({ op: z.literal("remember"), kind: z.enum(["party", "item", "hsn"]), entries: z.record(z.any()) }),
  // Amrapali: a month's HSN per stock item (GST rate -> HSN); null = Clear HSN
  z.object({ op: z.literal("hsn_month"), month: z.string().regex(/^\d{4}-\d{2}$/), rates: z.record(itemHsn).nullable() }),
  // A ledger or stock item created in Tally from SG Desk
  z.object({ op: z.literal("master"), type: z.enum(["ledger", "item"]), row: z.record(z.any()) }),
]);

export async function POST(req: NextRequest) {
  return run(async (user) => {
    const parsed = body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    const input = parsed.data;
    if (input.op === "put") {
      if (input.name === "settings" && !user.isAdmin) {
        // Staff may change the Tally company and the month pack's emails only; firm details are Admin's
        const cur: any = (await readJson(key("settings.json")))?.data ?? {};
        input.data = { ...cur, company: input.data?.company ?? cur.company, learn_days: input.data?.learn_days ?? cur.learn_days, pack: input.data?.pack ?? cur.pack };
      }
      if (JSON.stringify(input.data ?? null).length > 3_000_000) return bad("Too large");
      await writeJson(key(`${input.name}.json`), input.data, undefined);
      return NextResponse.json({ ok: true });
    }
    if (input.op === "remember") {
      await update<any>(key("memory.json"), () => ({ party: {}, item: {}, hsn: {} }), (m) => ({ ...m, [input.kind]: { ...(m[input.kind] ?? {}), ...input.entries } }));
      return NextResponse.json({ ok: true });
    }
    if (input.op === "hsn_month") {
      const saved = { rates: input.rates ?? {}, ...(input.rates ? {} : { cleared: true }), by: user.name, at: Date.now() };
      await update<any>(key("hsn_items.json"), () => ({}), (m) => ({ ...m, [input.month]: saved }));
      return NextResponse.json({ ok: true, saved });
    }
    await update<any>(key("masters_added.json"), () => ({ ledgers: [], items: [] }), (m) => {
      const list = input.type === "ledger" ? "ledgers" : "items";
      return { ...m, [list]: [...(m[list] ?? []).filter((r: any) => r.name !== input.row.name), { ...input.row, added_by: user.name, added_at: Date.now() }] };
    });
    return NextResponse.json({ ok: true });
  });
}
