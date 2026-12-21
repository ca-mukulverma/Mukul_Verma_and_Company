import { NextResponse } from "next/server";
import { deskBad, deskRefused, deskUser } from "@/lib/accounts/server";
import { ADV_FILES, MAX_BODY, contentType, safePath } from "@/lib/accounts/advitiya/store";
import { listObjects, putObject, r2Configured, readObjectIf } from "@/lib/r2";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// The desk's files (PDFs, reports, statements …) in R2 by their data-folder path.
// GET ?path=… : the file;  GET : every path;  PUT ?path=… : save the body there.
export async function GET(request: Request) {
  if (!(await deskUser("advitiya"))) return deskRefused();
  if (!r2Configured()) return deskBad("Document storage (Cloudflare R2) is not set up", 503);
  const url = new URL(request.url);
  const raw = url.searchParams.get("path");
  if (raw === null) {
    const list = await listObjects(ADV_FILES);
    return NextResponse.json({ files: list.map((o) => ({ path: o.key.slice(ADV_FILES.length), size: o.size, at: o.at })) });
  }
  const path = safePath(raw);
  if (!path) return deskBad("Bad path");
  const got = await readObjectIf(ADV_FILES + path);
  if (got.status !== 200) return new NextResponse(null, { status: 404 });
  const name = path.split("/").pop() ?? "file";
  return new NextResponse(new Uint8Array(got.body!), {
    headers: {
      "Content-Type": contentType(path),
      "Content-Disposition": `${url.searchParams.get("download") ? "attachment" : "inline"}; filename="${name.replace(/["\\\r\n]/g, "")}"`,
      "Cache-Control": "private, max-age=60",
    },
  });
}

export async function PUT(request: Request) {
  if (!(await deskUser("advitiya"))) return deskRefused();
  if (!r2Configured()) return deskBad("Document storage (Cloudflare R2) is not set up", 503);
  const path = safePath(new URL(request.url).searchParams.get("path"));
  if (!path) return deskBad("Bad path");
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY) return deskBad("The file is larger than 4 MB");
  await putObject(ADV_FILES + path, body, contentType(path));
  return NextResponse.json({ ok: true });
}
