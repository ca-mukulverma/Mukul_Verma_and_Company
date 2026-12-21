import { NextResponse } from "next/server";
import { deskBad, deskRefused, deskUser } from "@/lib/accounts/server";
import { ADV_BACKUPS, ADV_DB, MAX_BODY } from "@/lib/accounts/advitiya/store";
import { R2Conflict, deleteOlderThan, objectSize, putObject, putObjectIf, r2Configured, readObjectIf } from "@/lib/r2";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The desk's database (gzipped SQLite). GET: the copy and its ETag ("X-Have-Etag": 304 if unchanged).
// PUT: save only if the stored copy is still "X-Base-Etag" ("none" = first save); else 409 and the window
// takes the newer copy and puts its own changes on top (accounts-engine/mc/mvc/web.py).
export async function GET(request: Request) {
  if (!(await deskUser("advitiya"))) return deskRefused();
  if (!r2Configured()) return deskBad("Document storage (Cloudflare R2) is not set up", 503);
  const have = request.headers.get("x-have-etag");
  const got = await readObjectIf(ADV_DB, have);
  if (got.status === 404) return new NextResponse(null, { status: 404 });
  if (got.status === 304) return new NextResponse(null, { status: 304, headers: { "X-Etag": got.etag ?? "" } });
  return new NextResponse(new Uint8Array(got.body!), {
    headers: { "Content-Type": "application/gzip", "X-Etag": got.etag ?? "", "Cache-Control": "no-store" },
  });
}

export async function PUT(request: Request) {
  const me = await deskUser("advitiya");
  if (!me) return deskRefused();
  if (!r2Configured()) return deskBad("Document storage (Cloudflare R2) is not set up", 503);
  const base = request.headers.get("x-base-etag");
  const body = Buffer.from(await request.arrayBuffer());
  if (!body.length || body.length > MAX_BODY) return deskBad("The database is too large to save in one go – tell MVC");
  if (!(body[0] === 0x1f && body[1] === 0x8b)) return deskBad("Not a gzipped database");
  let etag: string;
  try {
    etag = await putObjectIf(ADV_DB, body, "application/gzip", !base || base === "none" ? null : base);
  } catch (error) {
    if (error instanceof R2Conflict) return NextResponse.json({ conflict: true }, { status: 409 });
    throw error;
  }
  // one copy a day, kept 60 days
  const ist = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10).replaceAll("-", "");
  const backup = `${ADV_BACKUPS}${ist}.db.gz`;
  try {
    if ((await objectSize(backup)) === null) {
      await putObject(backup, body, "application/gzip");
      await deleteOlderThan(ADV_BACKUPS, new Date(Date.now() - 60 * 86400_000));
    }
  } catch {
    // the save itself worked; the daily copy is tried again on the next save
  }
  return NextResponse.json({ ok: true, etag });
}
