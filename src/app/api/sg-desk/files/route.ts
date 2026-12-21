import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { readObject, uploadUrl, viewUrl } from "@/lib/r2";
import { prefix, bad, run } from "@/lib/sg-desk/server";
import { newId } from "@/lib/sg-desk/util";

export const dynamic = "force-dynamic";

const TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xls: "application/vnd.ms-excel",
  pdf: "application/pdf",
} as const;

// A link to upload a GSTR-1 Excel or a cash memo PDF straight to R2
export async function POST(req: NextRequest) {
  return run(async () => {
    const parsed = z.object({ type: z.enum(["xlsx", "xls", "pdf"]) }).safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    const k = `${prefix()}files/${newId()}.${parsed.data.type}`;
    return NextResponse.json({ key: k, contentType: TYPES[parsed.data.type], url: await uploadUrl(k, TYPES[parsed.data.type], false) });
  });
}

// ?key=...&as=view: a link to show the file (the PDF beside the memo);
// ?key=...&as=bytes: the Excel itself (for the HSN working)
export async function GET(req: NextRequest) {
  return run(async () => {
    const k = req.nextUrl.searchParams.get("key") ?? "";
    if (!k.startsWith(`${prefix()}files/`) || k.includes("..")) return bad("Bad file");
    if (req.nextUrl.searchParams.get("as") === "bytes") {
      const bytes = await readObject(k);
      return new NextResponse(new Uint8Array(bytes), { headers: { "Content-Type": "application/octet-stream" } });
    }
    return NextResponse.json({ url: await viewUrl(k, k.endsWith(".pdf") ? TYPES.pdf : undefined) });
  });
}
