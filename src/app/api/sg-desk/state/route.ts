import { NextResponse } from "next/server";
import { objectSize, readJson, viewUrl } from "@/lib/r2";
import { DOCS, key, mastersKey, readIndex, run } from "@/lib/sg-desk/server";

export const dynamic = "force-dynamic";

// Everything a SG Desk page needs at the start, in one request; the Tally
// masters (large) come straight from R2 with a short-lived link
export async function GET() {
  return run(async (user) => {
    const docs = await Promise.all(DOCS.filter((d) => d !== "profile_learned").map(async (d) => [d, (await readJson(key(`${d}.json`)))?.data ?? null] as const));
    const masters = (await objectSize(mastersKey())) !== null;
    return NextResponse.json({
      me: { name: user.name, isAdmin: user.isAdmin },
      ...Object.fromEntries(docs),
      index: await readIndex(),
      mastersUrl: masters ? await viewUrl(mastersKey(), "application/json") : null,
    });
  });
}
