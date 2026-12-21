import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { billingEmailConfigured } from "@/lib/bill-email";
import { MAX_EMAIL_ATTACHMENT_BYTES } from "@/lib/bill-files";
import { sendComplianceEmails } from "@/lib/compliance-email";
import { deleteObject, downloadUrl, objectSize, readJson, readObject, uploadUrl } from "@/lib/r2";
import { PACK_SLOTS, Pack, PackFile, SLOT_NAMES, emails, emptyPack } from "@/lib/sg-desk/pack";
import { prefix, Refused, bad, run, update } from "@/lib/sg-desk/server";
import { newId } from "@/lib/sg-desk/util";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH = /^\d{4}-\d{2}$/;
const packKey = (month: string) => `${prefix()}pack/${month}.json`;
const TYPES: Record<string, string> = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  zip: "application/zip",
};
const contentType = (name: string) => TYPES[name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
const safeName = (name: string) => name.replace(/[^\w.\- ()]/g, "_").slice(0, 120) || "file";

async function readPack(month: string): Promise<Pack> {
  return (await readJson<Pack>(packKey(month)))?.data ?? emptyPack(month);
}

// The month's pack, with download links (valid 15 minutes)
export async function GET(req: NextRequest) {
  return run(async () => {
    const month = req.nextUrl.searchParams.get("month") ?? "";
    if (!MONTH.test(month)) return bad("Bad month");
    const pack = await readPack(month);
    const links: Record<string, string> = {};
    for (const [slot, f] of Object.entries(pack.files)) if (f) links[slot] = await downloadUrl(f.key, f.name, 900);
    return NextResponse.json({ pack, links, mailReady: billingEmailConfigured("MVC") });
  });
}

const slot = z.enum(PACK_SLOTS);
const body = z.discriminatedUnion("op", [
  // A link to upload one file of the pack straight to R2
  z.object({ op: z.literal("upload"), month: z.string().regex(MONTH), slot, name: z.string().min(1).max(200) }),
  // The upload finished: the file becomes the month's file for that slot
  z.object({ op: z.literal("done"), month: z.string().regex(MONTH), slot, key: z.string(), name: z.string().min(1).max(200) }),
  z.object({ op: z.literal("remove"), month: z.string().regex(MONTH), slot }),
  // Mail the pack to the client
  z.object({
    op: z.literal("mail"),
    month: z.string().regex(MONTH),
    to: z.array(z.string()).max(10),
    cc: z.array(z.string()).max(10).default([]),
    subject: z.string().min(1).max(300),
    text: z.string().min(1).max(10_000),
  }),
]);

export async function POST(req: NextRequest) {
  return run(async (user) => {
    const parsed = body.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return bad("Bad request");
    const input = parsed.data;
    const folder = `${prefix()}pack/${input.month}/`;

    if (input.op === "upload") {
      const name = safeName(input.name);
      const key = `${folder}${input.slot}-${newId()}-${name}`;
      const type = contentType(name);
      return NextResponse.json({ key, contentType: type, url: await uploadUrl(key, type, false) });
    }

    if (input.op === "done") {
      if (!input.key.startsWith(`${folder}${input.slot}-`) || input.key.includes("..")) return bad("Bad file");
      const size = await objectSize(input.key);
      if (size === null) return bad("The file did not reach the storage. Try again.");
      let old: PackFile | undefined;
      const { data } = await update<Pack>(packKey(input.month), () => emptyPack(input.month), (p) => {
        old = p.files[input.slot];
        return { ...p, files: { ...p.files, [input.slot]: { key: input.key, name: safeName(input.name), size, at: Date.now(), by: user.name } } };
      });
      if (old && old.key !== input.key) await deleteObject(old.key).catch(() => undefined);
      return NextResponse.json({ pack: data });
    }

    if (input.op === "remove") {
      let old: PackFile | undefined;
      const { data } = await update<Pack>(packKey(input.month), () => emptyPack(input.month), (p) => {
        old = p.files[input.slot];
        const files = { ...p.files };
        delete files[input.slot];
        return { ...p, files };
      });
      if (old) await deleteObject(old.key).catch(() => undefined);
      return NextResponse.json({ pack: data });
    }

    // mail
    const to = emails(input.to);
    const cc = emails(input.cc);
    if (!to.length) return bad("Give the client's email address.");
    if (!billingEmailConfigured("MVC")) return bad("The MVC mailbox is not set up (BILLING_EMAIL_PASSWORD), so mail cannot be sent. Download the pack and send it yourself.");
    const pack = await readPack(input.month);
    const files = PACK_SLOTS.map((s) => [s, pack.files[s]] as const).filter((x): x is [typeof x[0], PackFile] => !!x[1]);
    if (!files.length) throw new Refused("Nothing to send: make the files first.");
    // Smallest first as attachments while they fit; the rest as 7-day links
    const attachments: { filename: string; content: Buffer; contentType: string }[] = [];
    const attached: string[] = [];
    const linked: string[] = [];
    const links: string[] = [];
    let bytes = 0;
    for (const [s, f] of [...files].sort((a, b) => a[1].size - b[1].size)) {
      if (bytes + f.size <= MAX_EMAIL_ATTACHMENT_BYTES) {
        attachments.push({ filename: f.name, content: await readObject(f.key), contentType: contentType(f.name) });
        bytes += f.size;
        attached.push(s);
      } else {
        linked.push(s);
        links.push(`${SLOT_NAMES[s]} (${(f.size / 1024 / 1024).toFixed(1)} MB, too large to attach): ${await downloadUrl(f.key, f.name, 7 * 24 * 3600)}`);
      }
    }
    const text = links.length ? `${input.text}\n\nDownload (link works for 7 days):\n${links.join("\n")}` : input.text;
    const [error] = await sendComplianceEmails("MVC", "Document", [{ to, ...(cc.length && { cc }), subject: input.subject, text, attachments }]);
    const mail = { at: Date.now(), by: user.name, to, cc, ok: !error, ...(error && { error }), attached, linked };
    const { data } = await update<Pack>(packKey(input.month), () => emptyPack(input.month), (p) => ({ ...p, mails: [...(p.mails ?? []), mail] }));
    if (error) return NextResponse.json({ error, pack: data }, { status: 502 });
    return NextResponse.json({ ok: true, pack: data, attached, linked });
  });
}
