import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { NextResponse } from "next/server";
import { deskRefused, deskUser } from "@/lib/accounts/server";

export const dynamic = "force-dynamic";

// The Advitiya Imaging engine (accounts-engine/mc: the same MVC Desk engine as Mangalnath & Clump, client pack "advitiya") as a zip for the desk window.
// Behind the sign-in, like the other desks.
let cached: { zip: Uint8Array; tag: string } | null = null;

async function build() {
  const base = path.join(process.cwd(), "accounts-engine", "mc");
  const zip = new JSZip();
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (name === "__pycache__") continue;
      if (fs.statSync(full).isDirectory()) walk(full);
      else zip.file(path.relative(base, full).split(path.sep).join("/"), fs.readFileSync(full));
    }
  };
  walk(path.join(base, "mvc"));
  const bytes = await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
  const crypto = await import("crypto");
  return { zip: bytes, tag: crypto.createHash("sha1").update(bytes).digest("hex").slice(0, 16) };
}

export async function GET(request: Request) {
  if (!(await deskUser("advitiya"))) return deskRefused();
  cached ??= await build();
  if (request.headers.get("if-none-match") === `"${cached.tag}"`) return new NextResponse(null, { status: 304 });
  return new NextResponse(cached.zip, {
    headers: { "Content-Type": "application/zip", ETag: `"${cached.tag}"`, "Cache-Control": "private, no-cache" },
  });
}
