/* eslint-disable @typescript-eslint/no-explicit-any */
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { complianceDocs, newestByMonth, readCDoc } from "@/lib/audit/compliance-src";
import { parse2b } from "@/lib/audit/gstr2b";
import { listObjects, readJson, writeJson } from "@/lib/r2";
import { bad, key, run } from "@/lib/sg-desk/server";
import { DEFAULT_SELLER } from "@/lib/sg-desk/desk";
import { P, twoBKey } from "@/lib/sg-desk/purchase-server";

export const dynamic = "force-dynamic";

interface Saved {
  month: string;
  source: string;
  doc_id: string;
  at: number;
  docs: ReturnType<typeof parse2b>;
}

async function sgGstin(): Promise<string> {
  const s: any = (await readJson(key("settings.json")))?.data ?? {};
  return String(s?.seller?.gstin || DEFAULT_SELLER.gstin).toUpperCase();
}

// ?list=1: the GSTR-2B months MVC keeps in Compliance for SG, and the ones already copied here
// (the list is cached two hours; &fresh=1 reads the database now, when a person presses refresh).
// ?month=yyyy-mm: that month's 2B bills (copied from Compliance once, then read from SG Desk's own copy;
// &fresh=1 copies again, e.g. after a newer 2B was downloaded).
export async function GET(req: NextRequest) {
  return run(async () => {
    const sp = req.nextUrl.searchParams;
    const gstin = await sgGstin();
    const fresh = !!sp.get("fresh");
    if (sp.get("list")) {
      const inCompliance = [...newestByMonth(await complianceDocs("", gstin, fresh), "2b").values()].map((d) => ({ month: d.month, at: d.at, name: d.name, id: d.id }));
      const here = (await listObjects(P("gstr2b/"))).map((o) => o.key.replace(/^.*\//, "").replace(/\.json$/, ""));
      return NextResponse.json({ gstin, compliance: inCompliance.sort((a, b) => b.month.localeCompare(a.month)), saved: here.sort().reverse() });
    }
    const month = sp.get("month") ?? "";
    if (!/^\d{4}-\d{2}$/.test(month)) return bad("Bad month");
    const cur = await readJson<Saved>(twoBKey(month));
    const doc = newestByMonth(await complianceDocs("", gstin, fresh), "2b").get(month);
    if (cur && !fresh && (!doc || cur.data.doc_id === doc.id || cur.data.source === "upload")) return NextResponse.json(cur.data);
    if (!doc) return cur ? NextResponse.json(cur.data) : bad(`No GSTR-2B of ${month} for ${gstin} in Compliance. Download it there, or upload the 2B JSON here.`, 404);
    const docs = parse2b(await readCDoc(doc)).map((d) => ({ ...d, period: d.period || month }));
    const saved: Saved = { month, source: "compliance", doc_id: doc.id, at: Date.now(), docs };
    await writeJson(twoBKey(month), saved, undefined);
    return NextResponse.json(saved);
  });
}

// A GSTR-2B JSON downloaded from the portal by hand, when Compliance does not have it
export async function POST(req: NextRequest) {
  return run(async () => {
    const parsed = z.object({ json: z.any() }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    const raw: any = parsed.data.json ?? {};
    const data = raw.data ?? raw;
    const rtn = String(data.rtnprd ?? "");
    if (!/^\d{6}$/.test(rtn)) return bad("This is not a GSTR-2B JSON (no return period in it).");
    const g = String(data.gstin ?? "").toUpperCase();
    const gstin = await sgGstin();
    if (g && g !== gstin) return bad(`This GSTR-2B is of ${g}, not of SG (${gstin}).`);
    const month = `${rtn.slice(2)}-${rtn.slice(0, 2)}`;
    const docs = parse2b(raw);
    const saved: Saved = { month, source: "upload", doc_id: "", at: Date.now(), docs };
    await writeJson(twoBKey(month), saved, undefined);
    return NextResponse.json(saved);
  });
}
