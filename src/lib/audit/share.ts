// Mail from the Internal Audit screens (docs/AUDIT_DESK.md "Sending and downloading"): any table, to the client's
// staff or to a party, from the firm's own mailbox under the name "Audit-CA Mukul Verma". Nothing is sent by itself:
// only when staff, the checker or Admin press Send. Every mail is logged with the client (K.mails).
import { composeEmail, emailSubject } from "@/lib/email-layout";
import { sendComplianceEmails } from "@/lib/compliance-email";
import { safeFile, shareExcel, sharePdf, type ShareDoc } from "./export";
import { K, update } from "./server";
import type { Actor } from "./issues";

export interface SentMail { at: string; by: string; to: string[]; subject: string; ids: string[]; what?: string; via?: "email" | "whatsapp" }

export const AUDIT_SENDER = "Audit-CA Mukul Verma";
const BODY_ROWS = 40; // rows shown in the mail itself; the full table is in the attachments

export async function logSent(code: string, m: SentMail) {
  await update<SentMail[]>(K.mails(code), () => [], (list) => [m, ...list].slice(0, 300));
}

export async function mailDoc(
  code: string,
  who: Actor,
  p: { doc: ShareDoc; to: string[]; greeting?: string; note?: string; intro?: string; attach?: ("xlsx" | "pdf")[]; ids?: string[]; what?: string; extraPdf?: { name: string; content: Buffer } },
): Promise<{ sent: number; failed: string[] }> {
  const attach = p.attach ?? ["pdf", "xlsx"];
  const intro = p.intro ?? `Please find below ${p.doc.title.toLowerCase().startsWith("the ") ? p.doc.title : `the ${p.doc.title}`}${p.doc.subtitle ? ` (${p.doc.subtitle})` : ""}. The full list is attached as Excel and PDF.`;
  const content = {
    greetingName: p.greeting,
    paragraphs: [intro, ...(p.note?.trim() ? [p.note.trim()] : [])],
    sections: p.doc.sections.map((s) => ({
      title: (s.title ?? p.doc.title) + (s.rows.length > BODY_ROWS ? ` (first ${BODY_ROWS} of ${s.rows.length}; all in the attachment)` : ""),
      table: { head: s.head, rows: s.rows.slice(0, BODY_ROWS).map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c)))) },
    })),
    after: ["Kindly look into these and let us know once done, or the reason where it cannot be done."],
  };
  const { html, text } = await composeEmail("MVC", content);
  const base = safeFile(`${p.doc.title}${p.doc.subtitle ? " - " + p.doc.subtitle : ""}`);
  const attachments = [
    ...(attach.includes("pdf") ? [{ filename: `${base}.pdf`, content: sharePdf(p.doc), contentType: "application/pdf" }] : []),
    ...(attach.includes("xlsx") ? [{ filename: `${base}.xlsx`, content: await shareExcel(p.doc), contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }] : []),
    ...(p.extraPdf ? [{ filename: p.extraPdf.name, content: p.extraPdf.content, contentType: "application/pdf" }] : []),
  ];
  const subject = emailSubject(p.doc.title, p.doc.subtitle?.split(" · ")[0] ?? null, "MVC");
  const results = await sendComplianceEmails("MVC", "Audit", p.to.map((t) => ({ to: [t], subject, text, html, attachments })));
  const failed = results.map((r, i) => (r ? `${p.to[i]}: ${r}` : null)).filter((x): x is string => !!x);
  const sentTo = p.to.filter((_, i) => !results[i]);
  if (sentTo.length) await logSent(code, { at: new Date().toISOString(), by: who.name, to: sentTo, subject, ids: p.ids ?? [], what: p.what ?? p.doc.title, via: "email" });
  return { sent: sentTo.length, failed };
}
