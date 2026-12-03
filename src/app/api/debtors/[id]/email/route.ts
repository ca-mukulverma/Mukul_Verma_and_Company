import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { randomUUID } from "crypto";
import { BILLING_MAILBOXES, getBillEmailSettings, newBillEmailMessageId, parseEmailList, recordBillEmail } from "@/lib/bill-email";
import { attachmentBytes, billEmailAttachments, MAX_EMAIL_ATTACHMENT_BYTES } from "@/lib/bill-files";
import { getBillingAccess } from "@/lib/billing";
import { formatIndianDate, formatRupees } from "@/lib/billing-constants";
import { ledgerBillDocuments, MAX_LEDGER_BILLS } from "@/lib/ledger-bills";
import { sendComplianceEmails } from "@/lib/compliance-email";
import { composeEmail, emailSubject } from "@/lib/email-layout";
import { debtorsUser, loadLedger, nameKey, notAllowed, partiesForLedgers } from "@/lib/tally-debtors";
import { amount, asOfText, balance, DAY_RE, ledgerFileName, longDate, statement } from "@/lib/tally-debtors-shared";
import { ledgerExcel, ledgerPdf } from "@/lib/tally-ledger-files";

export const dynamic = "force-dynamic";

const schema = z.object({
  from: z.string().regex(DAY_RE),
  to: z.string().regex(DAY_RE),
  narration: z.boolean().default(false),
  // "a@b.com, c@d.com" (up to 5)
  recipients: z.string().trim().min(3).max(400),
  note: z.string().trim().max(2000).optional().nullable(),
  excel: z.boolean().default(false),
  // Bills from the Billing List to attach (GET /api/debtors/[id]/bills)
  billIds: z.array(z.string().uuid()).max(MAX_LEDGER_BILLS).default([]),
});

// POST /api/debtors/[id]/email – emails the ledger for the period to the party
// as a PDF (and Excel if asked), from the firm's Gmail (MVC's ledgers from the
// MVC mailbox, B Edge's from B Edge's), and records the send. Bills chosen
// from the Billing List go in the same email, one PDF each, and are recorded
// on the bills as emailed, as from the Billing List.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await debtorsUser();
  if (!user) return notAllowed();
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success || parsed.data.from > parsed.data.to) return NextResponse.json({ error: "Choose a period and an email address" }, { status: 400 });
  const { from, to, narration, note, excel } = parsed.data;
  const billIds = [...new Set(parsed.data.billIds)];
  const recipients = parseEmailList(parsed.data.recipients);
  if (!recipients) return NextResponse.json({ error: "Enter up to 5 valid email addresses, separated by commas" }, { status: 400 });

  const { id } = await params;
  const ledger = await loadLedger(id);
  if (!ledger) return NextResponse.json({ error: "This ledger is no longer in the Tally data" }, { status: 404 });
  if (from < ledger.periodFrom) return NextResponse.json({ error: `Entries are kept from ${ledger.periodFrom}` }, { status: 400 });

  let bills: Awaited<ReturnType<typeof ledgerBillDocuments>> = [];
  if (billIds.length > 0) {
    const access = await getBillingAccess(user.id);
    bills = access ? await ledgerBillDocuments(ledger.entity, ledger.name, billIds, access) : null;
    if (!bills) return NextResponse.json({ error: "Some of the chosen bills can't be sent with this ledger. Open the dialog again" }, { status: 400 });
  }

  const party = (await partiesForLedgers([nameKey(ledger.name)])).get(nameKey(ledger.name)) ?? null;
  const st = statement(ledger, from, to);
  const input = { company: ledger.company, ledger: ledger.name, statement: st, narration, readAt: ledger.readAt };
  const fileName = ledgerFileName(ledger.name, from, to);
  const attachments = [{ filename: `${fileName}.pdf`, content: ledgerPdf(input), contentType: "application/pdf" }];
  if (excel) {
    attachments.push({ filename: `${fileName}.xlsx`, content: await ledgerExcel(input), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  }
  // Up to 30 bills one PDF each, more in one ZIP file
  const billFiles = await billEmailAttachments(bills, ledger.name);
  attachments.push(...billFiles.attachments);
  if (attachmentBytes(attachments) > MAX_EMAIL_ATTACHMENT_BYTES) {
    return NextResponse.json({ error: "The ledger and bills are too large for one email. Attach fewer bills" }, { status: 400 });
  }
  const billsTotal = Math.round(bills.reduce((sum, d) => sum + d.total, 0) * 100) / 100;
  const billsText =
    bills.length === 0
      ? ""
      : bills.length === 1
        ? ", with our bill no. " + bills[0].billNumber
        : `, with ${bills.length} of our bills${billFiles.zipName ? ` (together in the ZIP file ${billFiles.zipName})` : ""}`;

  const period = `${longDate(from)} to ${longDate(to)}`;
  const { html, text } = await composeEmail(ledger.entity, {
    greetingName: party?.name ?? null,
    paragraphs: [`Please find attached your ledger account with ${ledger.company} for ${period}${excel ? ", in PDF and Excel" : ""}${billsText}.`],
    sections: [
      {
        title: "Summary",
        table: {
          head: ["Particulars", "Amount (Rs.)"],
          rows: [
            ["Opening balance", balance(st.opening)],
            ["Debits in the period", amount(st.totalDr) || "0.00"],
            ["Credits in the period", amount(st.totalCr) || "0.00"],
          ],
          right: [1],
          total: ["Closing balance", balance(st.closing)],
        },
      },
      ...(bills.length > 0
        ? [
            {
              title: bills.length === 1 ? "Bill attached" : "Bills attached",
              table: {
                head: ["Bill no.", "Date", "Particulars", "Amount"],
                rows: bills.map((d) => [d.billNumber, formatIndianDate(d.billDate, "medium"), d.description.split("\n")[0].trim(), formatRupees(d.total)]),
                right: [3],
                ...(bills.length > 1 && { total: ["Total", "", "", formatRupees(billsTotal)] }),
              },
            },
          ]
        : []),
    ],
    after: [
      note ?? "",
      ledger.readAt ? `The balance is as per our books as on ${asOfText(ledger.readAt)}.` : "",
      st.closing > 0
        ? "Kindly arrange the payment of the balance due. If you have already paid, please share the payment details so that we can update our records."
        : "Please let us know if any entry needs a correction.",
    ],
  });

  // An email carrying bills gets a Message-ID (so a bounce is shown on the
  // bills) and the bill emails' hidden copy
  const messageId = bills.length > 0 ? newBillEmailMessageId(randomUUID(), BILLING_MAILBOXES[ledger.entity]) : undefined;
  const bcc = bills.length > 0 ? (await getBillEmailSettings()).copyTo || undefined : undefined;
  const subject = `Ledger account for ${period}${bills.length === 1 ? " and bill no. " + bills[0].billNumber : bills.length > 1 ? ` and ${bills.length} bills` : ""}`;
  const [failure] = await sendComplianceEmails(ledger.entity, "Billing", [
    { to: recipients, subject: emailSubject(subject, ledger.name, ledger.entity), text, html, attachments, messageId, bcc },
  ]);
  await recordBillEmail(bills, { to: recipients, userId: user.id, messageId, failure: failure ?? undefined, remark: "with the ledger, from Debtors" });
  if (failure) return NextResponse.json({ error: `The email was not sent: ${failure}` }, { status: 400 });

  await prisma.tallyLedgerEvent.create({
    data: {
      entity: ledger.entity,
      ledgerName: ledger.name,
      kind: "email",
      periodFrom: new Date(`${from}T00:00:00Z`),
      periodTo: new Date(`${to}T00:00:00Z`),
      dataAsOf: ledger.readAt ? new Date(ledger.readAt) : null,
      recipient: recipients.join(", "),
      userId: user.id,
    },
  });
  return NextResponse.json({ ok: true, to: recipients, bills: bills.length });
}
