import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getBillingAccess } from "@/lib/billing";
import { MAX_BILLS_PER_EMAIL } from "@/lib/billing-constants";
import {
  BILLING_MAILBOXES,
  billingEmailConfigured,
  mailboxLabel,
  getBillEmailSettings,
  loadBillEmailGroups,
  parseEmailList,
  sendBillEmails,
} from "@/lib/bill-email";

// Emails are sent one after another within the request, so the number of
// emails (parties) and bills at once is kept well inside the time a request
// may take. A party with more than 30 bills gets them in one ZIP file.
const MAX_BILLS = MAX_BILLS_PER_EMAIL;
const MAX_PARTIES = 30;

const requestSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("preview"), ids: z.array(z.string().min(1)).min(1).max(MAX_BILLS) }),
  z.object({
    mode: z.literal("send"),
    ids: z.array(z.string().min(1)).min(1).max(MAX_BILLS),
    // Party key → "a@b.com, c@d.com"
    recipients: z.record(z.string().max(400)),
    // Parties whose address should also be saved on the client
    saveToClient: z.array(z.string()).max(MAX_BILLS).default([]),
    note: z.string().trim().max(2000).optional().nullable(),
  }),
]);

// POST /api/bills/email – email approved bills to their parties: one email per
// party with its bills attached. Billing managers, Admin and partners allowed
// to see the Billing List.
//   preview – who would get which bills, with the saved addresses
//   send    – send them to the addresses given
export async function POST(request: NextRequest) {
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const access = await getBillingAccess(user.id);
  if (!access || access.listCompanies.length === 0) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const parsed = requestSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json({ error: `Select up to ${MAX_BILLS} bills to email at a time` }, { status: 400 });
  }
  const input = parsed.data;
  const ids = [...new Set(input.ids)];
  const groups = await loadBillEmailGroups(ids, access);
  const billCount = groups.reduce((sum, g) => sum + g.docs.length, 0);
  // MVC and B Edge bills go out from their own mailboxes
  const companies = [...new Set(groups.map((g) => g.company))];
  const unconfigured = companies.filter((c) => !billingEmailConfigured(c));

  if (input.mode === "preview") {
    const settings = await getBillEmailSettings();
    return NextResponse.json({
      configured: unconfigured.length === 0,
      maxParties: MAX_PARTIES,
      sender: companies.map((c) => mailboxLabel(BILLING_MAILBOXES[c])).join(" and "),
      allowReplies: settings.allowReplies,
      // Cancelled bills, and bills not found, are not emailed
      skipped: ids.length - billCount,
      groups: groups.map((g) => ({
        key: g.key,
        partyName: g.partyName,
        savedEmail: g.savedEmail,
        isClient: !!g.clientId,
        connector: g.connector,
        bills: g.docs.map((d) => ({ id: d.id, billNumber: d.billNumber, total: d.total })),
      })),
    });
  }

  if (groups.length > MAX_PARTIES) {
    return NextResponse.json({ error: `The bills are for ${groups.length} parties. Email up to ${MAX_PARTIES} parties at a time` }, { status: 400 });
  }
  if (groups.length === 0) {
    return NextResponse.json({ error: "None of the selected bills can be emailed (only approved bills can)" }, { status: 400 });
  }
  if (unconfigured.length > 0) {
    const mailbox = BILLING_MAILBOXES[unconfigured[0]];
    return NextResponse.json(
      { error: `Bill emails are not set up yet: the password of ${mailbox.address} (${mailbox.passwordVariable}) is missing` },
      { status: 503 }
    );
  }

  const sends: { group: (typeof groups)[number]; to: string[] }[] = [];
  for (const group of groups) {
    const to = parseEmailList(input.recipients[group.key] ?? "");
    if (!to) {
      return NextResponse.json({ error: `Enter a valid email address for ${group.partyName}` }, { status: 400 });
    }
    sends.push({ group, to });
  }

  const results = await sendBillEmails(sends, { note: input.note, userId: user.id });

  // Save the address on clients that had none, when asked to
  for (const { group, to } of sends) {
    const sent = results.some((r) => r.key === group.key && r.ok);
    if (sent && group.clientId && !group.savedEmail && input.saveToClient.includes(group.key)) {
      await prisma.client.updateMany({
        where: { id: group.clientId, OR: [{ email: null }, { email: "" }] },
        data: { email: to[0] },
      });
    }
  }

  return NextResponse.json({ results });
}
