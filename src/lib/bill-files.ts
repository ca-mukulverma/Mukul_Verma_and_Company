import JSZip from "jszip";
import { NextResponse } from "next/server";
import { BillDocument, billFileName } from "@/lib/bill-document";
import { renderBillsDocx } from "@/lib/bill-docx";
import { renderBillsPdf } from "@/lib/bill-pdf";
import { BILLS_BEFORE_ZIP } from "@/lib/billing-constants";

export type BillFileFormat = "pdf" | "docx";

const CONTENT_TYPES: Record<BillFileFormat | "zip" | "xml" | "xlsx", string> = {
  xml: "application/xml; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  zip: "application/zip",
};

export function fileResponse(body: Buffer | Uint8Array, kind: BillFileFormat | "zip" | "xml" | "xlsx", fileName: string) {
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": CONTENT_TYPES[kind],
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}

export async function renderBill(doc: BillDocument, format: BillFileFormat) {
  return format === "pdf" ? renderBillsPdf([doc]) : renderBillsDocx([doc]);
}

// One file per bill in a ZIP. B Edge numbers repeat across financial years,
// so clashing names get a suffix.
export async function renderBillsZip(docs: BillDocument[], format: BillFileFormat) {
  const zip = new JSZip();
  const used = new Set<string>();
  for (const doc of docs) {
    let name = billFileName(doc, format);
    for (let n = 2; used.has(name); n++) name = billFileName(doc, `${n}.${format}`);
    used.add(name);
    zip.file(name, await renderBill(doc, format));
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

// Attachments must stay under this, raw, to fit Gmail's 25 MB once encoded
export const MAX_EMAIL_ATTACHMENT_BYTES = 18 * 1024 * 1024;

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

// The bills to attach to an email: one PDF each up to BILLS_BEFORE_ZIP bills,
// more in one ZIP of PDFs named after the party ("Bills-CITY-MOTORS-45.zip")
export async function billEmailAttachments(docs: BillDocument[], partyName: string): Promise<{ attachments: EmailAttachment[]; zipName: string | null }> {
  if (docs.length <= BILLS_BEFORE_ZIP) {
    const used = new Set<string>();
    const attachments = docs.map((doc) => {
      let filename = billFileName(doc, "pdf");
      for (let n = 2; used.has(filename); n++) filename = billFileName(doc, `${n}.pdf`);
      used.add(filename);
      return { filename, content: renderBillsPdf([doc]), contentType: "application/pdf" };
    });
    return { attachments, zipName: null };
  }
  const party = partyName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "Party";
  const zipName = `Bills-${party}-${docs.length}.zip`;
  return { attachments: [{ filename: zipName, content: Buffer.from(await renderBillsZip(docs, "pdf")), contentType: "application/zip" }], zipName };
}

export const attachmentBytes = (attachments: EmailAttachment[]) => attachments.reduce((sum, a) => sum + a.content.length, 0);
