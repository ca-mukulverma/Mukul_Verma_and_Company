// Excel and PDF of any table on the Internal Audit screens (docs/AUDIT_DESK.md "Sending and downloading"), and the
// same files attached to the mail staff send. One shape for every tab: a title, a line under it, and sections that
// are each a table. Made on the server (the export / share requests), so the browser only downloads.
import ExcelJS from "exceljs";
import { jsPDF } from "jspdf";

import type { ShareDoc } from "./share-text";

export type { ShareDoc, ShareSection } from "./share-text";

export const FIRM = "CA Mukul Verma";

const cell = (v: string | number | null | undefined): string | number => (v === null || v === undefined ? "" : v);
export const safeFile = (s: string) => s.replace(/[^A-Za-z0-9 _.-]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "audit";

export async function shareExcel(doc: ShareDoc): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = FIRM;
  const ws = wb.addWorksheet(safeFile(doc.title).slice(0, 31) || "Sheet1");
  ws.addRow([doc.title]).font = { bold: true, size: 13 };
  if (doc.subtitle) ws.addRow([doc.subtitle]).font = { italic: true, color: { argb: "FF555555" } };
  ws.addRow([`${FIRM} · Internal Audit`]).font = { size: 9, color: { argb: "FF777777" } };
  for (const p of doc.intro ?? []) ws.addRow([p]);
  const widths: number[] = [];
  for (const s of doc.sections) {
    ws.addRow([]);
    if (s.title) ws.addRow([s.title]).font = { bold: true, size: 11 };
    if (s.note) ws.addRow([s.note]).font = { italic: true, size: 9, color: { argb: "FF555555" } };
    const h = ws.addRow(s.head);
    h.font = { bold: true };
    h.eachCell((c) => {
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDCE6F1" } };
      c.border = { bottom: { style: "thin" } };
    });
    for (const r of s.rows) ws.addRow(r.map(cell));
    s.head.forEach((x, i) => {
      const longest = Math.max(x.length, ...s.rows.slice(0, 500).map((r) => String(cell(r[i])).length));
      widths[i] = Math.min(60, Math.max(widths[i] ?? 8, longest + 2));
    });
  }
  widths.forEach((w, i) => (ws.getColumn(i + 1).width = w));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// The PDF's built-in font has no ₹ and no non-Latin letters
const latin = (t: string) => t.replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[✓✔]/g, "OK").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "");

/** A landscape A4 PDF: the firm's heading, the title, then each section as a table with wrapped cells. */
export function sharePdf(doc: ShareDoc): Buffer {
  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const W = 297, H = 210, left = 10, right = W - 10;
  let y = 12, page = 1;
  const footer = () => {
    pdf.setFontSize(7);
    pdf.setTextColor(120);
    pdf.text(latin(`${FIRM} · Internal Audit · ${doc.title}`), left, H - 6);
    pdf.text(`Page ${page}`, right, H - 6, { align: "right" });
    pdf.setTextColor(0);
  };
  const newPage = () => { footer(); pdf.addPage(); page++; y = 12; };
  const need = (h: number) => { if (y + h > H - 12) newPage(); };

  pdf.setFillColor(31, 58, 95);
  pdf.rect(0, 0, W, 4, "F");
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(9);
  pdf.setTextColor(31, 58, 95);
  pdf.text(`${FIRM.toUpperCase()} · CHARTERED ACCOUNTANTS · INTERNAL AUDIT`, left, y);
  pdf.setTextColor(0);
  y += 7;
  pdf.setFontSize(14);
  pdf.text(latin(doc.title), left, y);
  y += 6;
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  if (doc.subtitle) { pdf.text(latin(doc.subtitle), left, y); y += 5; }
  pdf.setTextColor(110);
  pdf.text(`Made ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })}`, left, y);
  pdf.setTextColor(0);
  y += 6;
  if (doc.intro?.length) {
    pdf.setFontSize(9.5);
    for (const p of doc.intro) {
      for (const l of pdf.splitTextToSize(latin(p), right - left)) { need(5); pdf.text(l, left, y); y += 4.4; }
      y += 2;
    }
    y += 2;
  }

  for (const s of doc.sections) {
    need(18);
    if (s.title) { pdf.setFont("helvetica", "bold"); pdf.setFontSize(10.5); pdf.text(latin(s.title), left, y); y += 5; }
    if (s.note) { pdf.setFont("helvetica", "italic"); pdf.setFontSize(8); for (const l of pdf.splitTextToSize(latin(s.note), right - left)) { pdf.text(l, left, y); y += 3.6; } y += 1; }
    if (!s.rows.length) { pdf.setFont("helvetica", "normal"); pdf.setFontSize(8.5); pdf.text("Nothing.", left, y); y += 7; continue; }
    // column widths by content, within the page
    const n = s.head.length;
    const want = s.head.map((h, i) => Math.min(70, Math.max(h.length, ...s.rows.slice(0, 300).map((r) => String(cell(r[i])).length)) + 2));
    const total = want.reduce((a, b) => a + b, 0);
    const widths = want.map((w) => ((right - left) * w) / total);
    const xs = widths.map((_, i) => left + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const numeric = s.head.map((_, i) => s.rows.slice(0, 50).every((r) => r[i] === null || r[i] === undefined || r[i] === "" || typeof r[i] === "number" || /^[-−]?(Rs\.|₹)?\s?[\d,]+(\.\d+)?( Dr| Cr)?%?$/.test(String(r[i]))));
    const headRow = () => {
      pdf.setFillColor(220, 230, 241);
      pdf.rect(left, y - 3.8, right - left, 5.6, "F");
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(7.5);
      s.head.forEach((h, i) => numeric[i] ? pdf.text(latin(h), xs[i] + widths[i] - 1, y, { align: "right" }) : pdf.text(latin(h).slice(0, 60), xs[i] + 1, y));
      pdf.setFont("helvetica", "normal");
      y += 5;
    };
    headRow();
    pdf.setFontSize(7.5);
    for (const r of s.rows) {
      const wrapped = r.slice(0, n).map((v, i) => pdf.splitTextToSize(latin(String(cell(v))), Math.max(4, widths[i] - 2)) as string[]);
      const h = Math.max(1, ...wrapped.map((w) => w.length)) * 3.4 + 1.2;
      if (y + h > H - 12) { newPage(); headRow(); pdf.setFontSize(7.5); }
      wrapped.forEach((lines, i) => lines.forEach((l, k) => (numeric[i] ? pdf.text(l, xs[i] + widths[i] - 1, y + k * 3.4, { align: "right" }) : pdf.text(l, xs[i] + 1, y + k * 3.4))));
      pdf.setDrawColor(225);
      pdf.line(left, y + h - 3.2, right, y + h - 3.2);
      y += h;
    }
    y += 5;
  }
  footer();
  return Buffer.from(pdf.output("arraybuffer"));
}

