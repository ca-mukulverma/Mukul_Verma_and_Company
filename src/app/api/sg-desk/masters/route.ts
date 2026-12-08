import { NextResponse } from "next/server";
import { uploadUrl, writeJson } from "@/lib/r2";
import { MASTERS, key, run } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

// A link to upload what was read from Tally (groups, ledgers, items ...;
// a few MB, gzipped by the browser), straight to R2
export async function POST() {
  return run(async () => {
    // Ledgers / items created since the last reading are in the new reading
    await writeJson(key("masters_added.json"), { ledgers: [], items: [] }, undefined);
    return NextResponse.json({ url: await uploadUrl(MASTERS, "application/json", true) });
  });
}
