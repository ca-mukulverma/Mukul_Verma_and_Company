import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, forbidden, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { covering3B, loadTool, toolAccess } from "@/lib/gst-tools";
import { sendComplianceEmails } from "@/lib/compliance-email";
import { clientPhones, whatsappNumber } from "@/lib/client-contacts";
import { logEvent, partyName } from "@/lib/compliance";
import { periodLabel } from "@/lib/compliance-periods";
import { putObject, r2Configured } from "@/lib/r2";
import { fileKeyFor, pushDeskFile } from "@/lib/wa-intake";

// POST /api/gst-tools/[id]/send – a 2B list (bills to be entered, or bills the
// suppliers haven't reported) to our client or to a supplier, by email or
// WhatsApp, or to the client's Desk (as an Excel file in its feed). A
// supplier's number / email is remembered for the client. Nothing is sent
// from a training session.

const MAX_FILE_BASE64 = 4_000_000; // about 3 MB of Excel

const schema = z.object({
  channel: z.enum(["email", "whatsapp", "desk"]),
  to: z.enum(["client", "supplier"]),
  list: z.enum(["TO_ENTER", "NOT_IN_2B"]),
  // The supplier, when sending to one
  gstin: z.string().trim().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "Supplier GSTIN").optional(),
  supplierName: z.string().trim().max(150).optional(),
  phone: z.string().trim().max(20).optional(),
  email: z.string().trim().email("Enter a valid email").max(120).optional().or(z.literal("")),
  subject: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(20_000),
  file: z.object({ name: z.string().trim().min(1).max(150), base64: z.string().max(MAX_FILE_BASE64, "The list is too large to attach") }).optional(),
});

const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const body = parseBody(schema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const input = body.data;
  const tool = await loadTool((await params).id);
  if (!tool) return notFound();
  if (tool.trainingSessionId || !tool.clientId) return badRequest("Training: nothing is sent to anyone");
  const a = await toolAccess(tool, access);
  if (!a.canView) return forbidden(a.why ?? undefined);

  const client = await prisma.client.findUnique({
    where: { id: tool.clientId },
    select: { id: true, contactPerson: true, companyName: true, email: true, phone: true, phones: true, ownerIsResponsible: true, responsibleEmail: true, responsiblePhone: true },
  });
  if (!client) return notFound("Client not found");
  const cover = await covering3B(client.id, tool.periodStart, tool.periodEnd);
  const company = cover ? (await prisma.complianceWorkType.findUnique({ where: { id: cover.workTypeId }, select: { company: true } }))?.company ?? "MVC" : "MVC";
  const what = input.list === "TO_ENTER" ? "bills in GSTR-2B to be entered" : "bills not in GSTR-2B";
  const month = periodLabel("MONTHLY", tool.periodStart);

  // Remember the supplier's contact for next time
  if (input.to === "supplier") {
    if (!input.gstin) return badRequest("Choose the supplier");
    if (input.phone || input.email) {
      await prisma.supplierContact.upsert({
        where: { clientId_gstin: { clientId: client.id, gstin: input.gstin } },
        create: { clientId: client.id, gstin: input.gstin, name: input.supplierName || null, phone: input.phone || null, email: input.email || null },
        update: { ...(input.supplierName && { name: input.supplierName }), ...(input.phone && { phone: input.phone }), ...(input.email && { email: input.email }) },
      });
    }
  }
  const saved = input.to === "supplier" && input.gstin
    ? await prisma.supplierContact.findUnique({ where: { clientId_gstin: { clientId: client.id, gstin: input.gstin } } })
    : null;
  const log = (remark: string) => (cover ? logEvent(prisma, cover.id, "gst_list_sent", access.userId, remark) : Promise.resolve());

  if (input.channel === "whatsapp") {
    const number =
      input.to === "supplier"
        ? whatsappNumber(input.phone || saved?.phone)
        : whatsappNumber(clientPhones(client).find((p) => p.whatsapp)?.number) ??
          (!client.ownerIsResponsible ? whatsappNumber(client.responsiblePhone) : null);
    if (!number) return badRequest(input.to === "supplier" ? "Enter the supplier's WhatsApp number" : "The client has no WhatsApp number in its details");
    await log(`${month}: ${what} on WhatsApp to ${input.to === "supplier" ? input.supplierName || input.gstin : "the client"}`);
    return NextResponse.json({ url: `https://wa.me/${number}?text=${encodeURIComponent(input.text)}` });
  }

  const attachment = input.file ? Buffer.from(input.file.base64, "base64") : null;
  if (input.channel === "email") {
    const to =
      input.to === "supplier"
        ? [input.email || saved?.email].filter((e): e is string => !!e)
        : [client.email, !client.ownerIsResponsible ? client.responsibleEmail : null].filter((e): e is string => !!e);
    if (!to.length) return badRequest(input.to === "supplier" ? "Enter the supplier's email" : "The client has no email in its details");
    const [failed] = await sendComplianceEmails(company, "Document", [
      {
        to,
        subject: input.subject,
        text: input.text,
        ...(attachment && input.file && { attachments: [{ filename: input.file.name, content: attachment, contentType: XLSX_TYPE }] }),
      },
    ]);
    if (failed) return badRequest(`Not sent: ${failed}`);
    await log(`${month}: ${what} emailed to ${to.join(", ")}`);
    return NextResponse.json({ sentTo: to });
  }

  // The client's Desk: the Excel arrives in its feed with the WhatsApp files
  const desk = await prisma.deskClient.findFirst({ where: { clientId: client.id, active: true }, select: { code: true, name: true } });
  if (!desk) return badRequest("This client has no Desk linked (Control Centre → Clients)");
  if (!attachment || !input.file) return badRequest("The list file is missing");
  if (!r2Configured()) return badRequest("File storage (R2) is not set up");
  const fileKey = fileKeyFor(input.file.name);
  await putObject(fileKey, attachment, XLSX_TYPE);
  await pushDeskFile(desk.code, { fileName: input.file.name, fileKey, caption: input.subject, from: `${access.name} (${partyName(client)})` });
  await log(`${month}: ${what} pushed to ${desk.name}`);
  return NextResponse.json({ desk: desk.name });
}
