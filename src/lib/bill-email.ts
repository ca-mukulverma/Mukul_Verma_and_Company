import nodemailer from "nodemailer";
import { randomUUID } from "crypto";
import { Company, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { BillingAccess } from "@/lib/billing";
import { BillDocument, loadBillDocuments } from "@/lib/bill-document";
import { attachmentBytes, billEmailAttachments, MAX_EMAIL_ATTACHMENT_BYTES } from "@/lib/bill-files";
import { BILLS_BEFORE_ZIP, formatIndianDate, formatRupees } from "@/lib/billing-constants";
import { FirmSignature, firmSignature, renderEmail } from "@/lib/email-layout";

// Approved bills are emailed to the party from the company's billing mailbox,
// a Gmail account signed in with an App Password (see docs/BILLING.md): MVC
// bills from one mailbox, B Edge bills from another. Each party gets one email
// with all of its selected bills attached as PDFs (in one ZIP over
// BILLS_BEFORE_ZIP bills).

export interface BillingMailbox {
  company: Company;
  // The name bill emails show as "From"; reminders and documents use
  // senderName() with the same brand
  name: string;
  brand: string;
  address: string;
  password: string | undefined;
  // The server setting that holds the password
  passwordVariable: string;
  // Where clients should write instead of the billing mailbox (named in the
  // email's body); null when clients can reply to the mailbox itself
  contactAddress: string | null;
  // Who signs the email
  signature: string;
}

export const BILLING_MAILBOXES: Record<Company, BillingMailbox> = {
  MVC: {
    company: "MVC",
    name: "Billing-CA Mukul Verma",
    brand: "CA Mukul Verma",
    // The firm's own, long-used mailbox: mail from an established address is
    // far less likely to be filed as spam than mail from a new one
    address: process.env.BILLING_EMAIL_USER || "camukulverma.bhopal@gmail.com",
    password: process.env.BILLING_EMAIL_PASSWORD,
    passwordVariable: "BILLING_EMAIL_PASSWORD",
    contactAddress: null,
    signature: "CA Mukul Verma",
  },
  BEDGE: {
    company: "BEDGE",
    name: "Billing-B Edge",
    brand: "B Edge",
    // B Edge's own mailbox, which clients can reply to
    address: process.env.BEDGE_BILLING_EMAIL_USER || "bedgebusinessconsultants@gmail.com",
    password: process.env.BEDGE_BILLING_EMAIL_PASSWORD,
    passwordVariable: "BEDGE_BILLING_EMAIL_PASSWORD",
    contactAddress: null,
    signature: "B Edge Business Consultants",
  },
};

export const BILLING_COMPANIES: Company[] = ["MVC", "BEDGE"];

// What each kind of email shows as "From", all from the same mailbox:
// "Billing-CA Mukul Verma", "Reminder-CA Mukul Verma", "Document-B Edge",
// "Audit-CA Mukul Verma" (Internal Audit: sent only when staff press Send)
export type EmailPurpose = "Billing" | "Reminder" | "Document" | "Audit";
export const senderName = (mailbox: BillingMailbox, purpose: EmailPurpose) => `${purpose}-${mailbox.brand}`;

// "Billing-CA Mukul Verma <camukulverma.bhopal@gmail.com>"
export const mailboxLabel = (mailbox: BillingMailbox) => `${mailbox.name} <${mailbox.address}>`;

export function billingEmailConfigured(company: Company) {
  return !!BILLING_MAILBOXES[company].password;
}

// Every bill email gets a Message-ID of this form, so a bounce can be matched
// to it: "<uuid>.bills@gmail.com"
export function newBillEmailMessageId(uuid: string, mailbox: BillingMailbox) {
  return `${uuid}.bills@${mailbox.address.split("@")[1]}`;
}
// Reason for an email Gmail did not accept at all while sending
export function sendFailureReason(error: unknown): string {
  const e = error as { code?: string; responseCode?: number; response?: string; message?: string };
  const response = e.response || e.message || "";
  if (e.code === "EAUTH") return "Gmail refused the billing mailbox's login (check the app password)";
  if (/daily.*limit|5\.4\.5/i.test(response)) return "Gmail's daily sending limit has been reached. Try again tomorrow";
  if (e.code === "EENVELOPE" || e.responseCode === 553 || e.responseCode === 550) {
    return `Gmail refused the address${response ? `: ${response.slice(0, 200)}` : ""}`;
  }
  if (["ECONNECTION", "ETIMEDOUT", "ESOCKET", "EDNS"].includes(e.code ?? "")) return "Could not connect to Gmail. Try again in a while";
  return `The email could not be sent${response ? `: ${response.slice(0, 200)}` : ""}`;
}

export async function getBillEmailSettings() {
  return prisma.billingEmailSetting.upsert({ where: { id: 1 }, update: {}, create: { id: 1 } });
}

// "a@b.com, c@d.com" → ["a@b.com", "c@d.com"]; null if any address is invalid
export function parseEmailList(input: string): string[] | null {
  const addresses = [...new Set(input.split(/[\s,;]+/).map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (addresses.length === 0 || addresses.length > 5) return null;
  return addresses.every((a) => z.string().email().max(75).safeParse(a).success) ? addresses : null;
}

export interface BillEmailGroup {
  // Same key for the same party, so the browser can give one address per party
  key: string;
  company: Company;
  partyName: string;
  contactPerson: string | null;
  clientId: string | null;
  // The client's saved email, if any
  savedEmail: string | null;
  // A connector's client: the bill goes to the connector by default
  connector: { name: string; email: string | null } | null;
  docs: BillDocument[];
}

// The approved bills among `ids` that the user may email, one group per party
// (and company: MVC and B Edge bills never share an email)
export async function loadBillEmailGroups(ids: string[], access: BillingAccess) {
  const [bills, docs] = await Promise.all([
    prisma.bill.findMany({
      where: { id: { in: ids }, status: "approved", type: { in: access.listTypes } },
      select: {
        id: true,
        company: true,
        clientId: true,
        billToName: true,
        billToGstin: true,
        client: { select: { contactPerson: true, companyName: true, email: true } },
        connector: { select: { name: true, email: true } },
      },
    }),
    loadBillDocuments(ids, access),
  ]);

  const groups = new Map<string, BillEmailGroup>();
  const sorted = docs
    .filter((doc) => !doc.cancelled)
    .sort((a, b) => a.billDate.getTime() - b.billDate.getTime() || a.billNumber.localeCompare(b.billNumber));
  for (const doc of sorted) {
    const bill = bills.find((b) => b.id === doc.id);
    if (!bill) continue;
    const party = bill.clientId
      ? `client:${bill.clientId}`
      : `other:${(bill.billToName || "").trim().toLowerCase()}:${bill.billToGstin || ""}`;
    // A connector's bills are emailed separately from the client's own
    const key = `${bill.company}:${party}${bill.connector ? ":connector" : ""}`;
    const group = groups.get(key) ?? {
      key,
      company: bill.company,
      partyName: doc.client.name,
      contactPerson: bill.client?.contactPerson || null,
      clientId: bill.clientId,
      savedEmail: bill.client?.email?.trim() || null,
      connector: bill.connector ? { name: bill.connector.name, email: bill.connector.email?.trim() || null } : null,
      docs: [],
    };
    group.docs.push(doc);
    groups.set(key, group);
  }
  return [...groups.values()];
}

// e.g. "20 Oct 2026"
const billDateText = (date: Date) => formatIndianDate(date, "medium");

function numberList(docs: BillDocument[]) {
  const numbers = docs.map((d) => d.billNumber);
  return numbers.length <= 4 ? numbers.join(", ") : `${numbers.slice(0, 3).join(", ")} and ${numbers.length - 3} more`;
}

export interface BillEmailContent {
  subject: string;
  html: string;
  text: string;
}

// The email for one party: a short note with a table of the attached bills,
// in the same plain, professional layout as every client email
// (src/lib/email-layout.ts). No bank details or invoice-style letterhead in the
// body: that is what fake invoice spam looks like, and Gmail files emails
// similar to spam as spam. The bank details are on the bills.
export function buildBillEmail(
  group: BillEmailGroup,
  options: { allowReplies: boolean; note?: string | null },
  signature: FirmSignature
): BillEmailContent {
  const { docs } = group;
  const mailbox = BILLING_MAILBOXES[group.company];
  const total = Math.round(docs.reduce((sum, d) => sum + d.total, 0) * 100) / 100;
  const single = docs.length === 1;
  const first = docs[0];

  // Kept as tested for spam filters (docs/BILLING.md)
  const subject = single
    ? `Billing – Bill no. ${first.billNumber} for ${group.partyName}`
    : `Billing – ${docs.length} bills for ${group.partyName} (Nos. ${numberList(docs)})`;
  const zipped = docs.length > BILLS_BEFORE_ZIP;
  const intro = single
    ? `Please find attached our bill for ${group.partyName}. Its details are given below.`
    : `Please find attached our ${docs.length} bills for ${group.partyName}${zipped ? ", together in one ZIP file" : ""}. Their details are given below.`;
  const paymentLine = `The bank details for payment are given on the ${single ? "bill" : "bills"}. Kindly mention the bill ${single ? "number" : "numbers"} while making the payment.`;
  // Replies reach the mailbox when it takes them, or when Admin allows them
  const replyLine =
    !mailbox.contactAddress || options.allowReplies
      ? `For any query about ${single ? "this bill" : "these bills"}, please reply to this email.`
      : `Please do not send any email to this ID (${mailbox.address}), as it is used only for sending bills. In case of any query, you may write to ${mailbox.contactAddress}.`;

  const { html, text } = renderEmail(
    {
      greetingName: group.connector?.name || group.contactPerson,
      paragraphs: [intro],
      sections: [
        {
          title: single ? "Bill details" : "Bills attached",
          table: {
            head: ["Bill no.", "Date", "Particulars", "Amount"],
            rows: docs.map((d) => [d.billNumber, billDateText(d.billDate), d.description.split("\n")[0].trim(), formatRupees(d.total)]),
            right: [3],
            total: ["Total", "", "", formatRupees(total)],
          },
        },
      ],
      after: [options.note?.trim() ?? "", paymentLine, replyLine],
    },
    signature
  );
  return { subject, html, text };
}

// Records an email of bills on each bill: the Billing List's Emailed column,
// the bill's history, and (with messageId) a later bounce matched to it.
// `failure`: Gmail did not accept the email at all. `remark` says how it was
// sent when not from the Billing List (e.g. with a ledger from Debtors).
export async function recordBillEmail(
  docs: Pick<BillDocument, "id" | "billNumber">[],
  sent: { to: string[]; userId: string; messageId?: string; failure?: string; remark?: string }
) {
  if (docs.length === 0) return;
  const billIds = docs.map((d) => d.id);
  const emailedTo = sent.to.join(", ").slice(0, 400);
  const now = new Date();
  const how = sent.remark ? ` (${sent.remark})` : "";
  if (sent.failure) {
    await prisma.$transaction([
      prisma.bill.updateMany({
        where: { id: { in: billIds } },
        data: { emailedAt: now, emailedTo, emailStatus: "failed", emailError: sent.failure, emailStatusAt: now, emailMessageId: null },
      }),
      prisma.billEvent.createMany({
        data: billIds.map((billId) => ({ billId, action: "email_failed", userId: sent.userId, remark: `${sent.failure} – ${emailedTo}${how}` })),
      }),
    ]);
    return;
  }
  await prisma.$transaction([
    prisma.bill.updateMany({
      where: { id: { in: billIds } },
      data: { emailedAt: now, emailedTo, emailStatus: "sent", emailError: null, emailStatusAt: now, emailMessageId: sent.messageId ?? null },
    }),
    prisma.billEvent.createMany({
      data: billIds.map((billId) => ({
        billId,
        action: "emailed",
        userId: sent.userId,
        remark: `Emailed to ${emailedTo}${how}`,
        // messageId lets a later bounce notice be matched to this email
        details: { to: sent.to, messageId: sent.messageId ?? null, billNumbers: docs.map((d) => d.billNumber) } as Prisma.InputJsonValue,
      })),
    }),
  ]);
}

export interface BillEmailResult {
  key: string;
  partyName: string;
  to: string[];
  ok: boolean;
  error?: string;
}

// Sends one email per group and records it on each bill. Never throws for a
// failed email; the result says which parties were not sent.
export async function sendBillEmails(
  sends: { group: BillEmailGroup; to: string[] }[],
  options: { note?: string | null; userId: string }
): Promise<BillEmailResult[]> {
  const settings = await getBillEmailSettings();
  // One connection per company's mailbox, opened when first needed
  const transporters = new Map<Company, ReturnType<typeof nodemailer.createTransport>>();
  const transporterFor = (mailbox: BillingMailbox) => {
    let transporter = transporters.get(mailbox.company);
    if (!transporter) {
      transporter = nodemailer.createTransport({
        service: "gmail",
        pool: true,
        auth: { user: mailbox.address, pass: mailbox.password },
      });
      transporters.set(mailbox.company, transporter);
    }
    return transporter;
  };

  const results: BillEmailResult[] = [];
  const signatures: Partial<Record<Company, FirmSignature>> = {};
  try {
    for (const { group, to } of sends) {
      const mailbox = BILLING_MAILBOXES[group.company];
      signatures[group.company] ??= await firmSignature(group.company);
      const content = buildBillEmail(group, { allowReplies: settings.allowReplies, note: options.note }, signatures[group.company]!);
      const messageId = newBillEmailMessageId(randomUUID(), mailbox);
      const { attachments } = await billEmailAttachments(group.docs, group.partyName);
      if (attachmentBytes(attachments) > MAX_EMAIL_ATTACHMENT_BYTES) {
        const reason = "The bills are too large for one email. Send fewer at a time";
        results.push({ key: group.key, partyName: group.partyName, to, ok: false, error: reason });
        continue;
      }
      try {
        await transporterFor(mailbox).sendMail({
          messageId: `<${messageId}>`,
          from: { name: mailbox.name, address: mailbox.address },
          to,
          ...(settings.copyTo && { bcc: settings.copyTo }),
          // Replies go to the sending mailbox unless Admin set a reply address for a
          // mailbox clients are asked not to write to. No Reply-To otherwise: a
          // Reply-To at a different free-mail address than the From is a spam
          // signal (SpamAssassin FREEMAIL_REPLYTO)
          ...(mailbox.contactAddress && settings.allowReplies && settings.replyTo && { replyTo: settings.replyTo }),
          subject: content.subject,
          html: content.html,
          text: content.text,
          attachments,
        });
      } catch (error) {
        // Not accepted by Gmail at all: recorded on the bills with the reason
        console.error(`Failed to email bills to ${to.join(", ")}:`, error);
        const reason = sendFailureReason(error);
        await recordBillEmail(group.docs, { to, userId: options.userId, failure: reason });
        results.push({ key: group.key, partyName: group.partyName, to, ok: false, error: reason });
        continue;
      }

      await recordBillEmail(group.docs, { to, userId: options.userId, messageId });
      results.push({ key: group.key, partyName: group.partyName, to, ok: true });
    }
  } finally {
    for (const transporter of transporters.values()) transporter.close();
  }
  return results;
}
