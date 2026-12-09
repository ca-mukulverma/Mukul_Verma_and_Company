import { NextResponse } from "next/server";
import { deskBad, deskRefused, deskUser } from "@/lib/accounts/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// A WhatsApp file the website gave the desk as a signed R2 link: fetched here when the browser may not read
// R2 directly. Only R2 links of this website's storage.
export async function GET(request: Request) {
  if (!(await deskUser("gudakesa"))) return deskRefused();
  const u = new URL(request.url).searchParams.get("u") ?? "";
  let target: URL;
  try {
    target = new URL(u);
  } catch {
    return deskBad("Bad link");
  }
  const account = process.env.R2_ACCOUNT_ID;
  if (target.protocol !== "https:" || !account || target.hostname !== `${account}.r2.cloudflarestorage.com`) return deskBad("Not a storage link");
  const r = await fetch(target, { cache: "no-store" });
  return new NextResponse(r.body, { status: r.status, headers: { "Content-Type": r.headers.get("content-type") ?? "application/octet-stream" } });
}
