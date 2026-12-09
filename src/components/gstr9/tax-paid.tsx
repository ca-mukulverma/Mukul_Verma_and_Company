"use client";

import axios from "axios";
import type { Payment3b } from "@/lib/gst-read/types";
import type { PeriodResult } from "@/lib/gst-read/working";

// GSTR-3B table 6.1 (tax paid through ITC and in cash, interest and late
// fee) read from 3B PDFs saved before 6.1 was read. Read in the browser,
// kept on the file's figures on the server: GSTR-9 table 9 comes from them.

export interface TaxPaidResult {
  read: number;
  // Periods whose PDF has no 6.1 the app can make out
  notFound: string[];
}

export async function readTaxPaid(job: { id: string; regular: boolean; periods: PeriodResult[]; year: { missingPaid: string[] } }): Promise<TaxPaidResult> {
  const { pdfLines } = await import("@/components/compliance/gst-file");
  const { readPayment } = await import("@/lib/gst-read/gstr3b");
  const items: { docId: string; payment: Payment3b }[] = [];
  const notFound: string[] = [];
  for (const start of job.year.missingPaid) {
    const p = job.periods.find((x) => x.start === start);
    const docId = p?.files.find((f) => f.kind === "GSTR3B_PDF" && f.docId)?.docId;
    if (!docId) continue;
    try {
      const res = await fetch(job.regular ? `/api/compliance/documents/${docId}` : `/api/gstr9/files/${docId}`);
      if (!res.ok) throw new Error();
      const payment = readPayment(await pdfLines(await res.arrayBuffer()));
      if (payment) items.push({ docId, payment });
      else notFound.push(start);
    } catch {
      notFound.push(start);
    }
  }
  if (items.length) await axios.post(`/api/gstr9/jobs/${job.id}/payments`, { items });
  return { read: items.length, notFound };
}
