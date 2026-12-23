import { jsPDF } from "jspdf";
import { fyLabel } from "@/lib/gstr9";
import type { BaseSection, Check } from "@/lib/gstr9-working";
import { diffTone } from "@/lib/gstr9-tone";
import { indian } from "@/lib/gstr9-pdf";

// The GSTR 9 summary as a PDF (landscape A4): each section's lines by head,
// with the comments written against the differences, and the open checks.
// Made in the browser from what is on the summary tab.

export interface SummaryPdfInput {
  name: string;
  gstin: string;
  fy: number;
  sections: BaseSection[];
  notes: Record<string, string>;
  checks?: Check[];
  final: boolean;
  by?: string;
}

// The PDF's built-in font has no ₹ or other non-Latin letters
const latin = (t: string) => t.replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "?");

export function gstr9SummaryPdf(input: SummaryPdfInput): ArrayBuffer {
  const pdf = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const W = 297;
  const H = 210;
  const left = 10;
  const right = W - 10;
  // Particulars, five heads, comment
  const labelW = 92;
  const numW = 25;
  const commentW = right - left - labelW - numW * 5;
  const colX = (i: number) => left + labelW + numW * i;
  const heads = ["Taxable value", "IGST", "CGST", "SGST / UTGST", "Cess"] as const;
  const keys = ["taxable", "igst", "cgst", "sgst", "cess"] as const;
  let y = 12;
  let page = 1;

  const footer = () => {
    pdf.setFontSize(7);
    pdf.setTextColor(120);
    pdf.text(`GSTR 9 summary · ${input.name} · ${input.gstin} · FY ${fyLabel(input.fy)}${input.final ? "" : " · DRAFT"}`, left, H - 6);
    pdf.text(`Page ${page}`, right, H - 6, { align: "right" });
    pdf.setTextColor(0);
  };
  const newPage = () => {
    footer();
    pdf.addPage();
    page++;
    y = 12;
  };
  const need = (h: number) => {
    if (y + h > H - 12) newPage();
  };

  // Heading
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(14);
  pdf.text("GSTR 9 SUMMARY", left, y);
  pdf.setFontSize(9);
  pdf.setFont("helvetica", "normal");
  pdf.text(latin(`${input.name}  ·  GSTIN ${input.gstin}  ·  FY ${fyLabel(input.fy)}`), left, y + 6);
  pdf.text(`Made ${new Date().toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${input.by ? ` by ${input.by}` : ""}${input.final ? "" : "  ·  working not marked final (DRAFT)"}`, left, y + 11);
  y += 18;

  const headRow = (taxable: boolean) => {
    pdf.setFillColor(220, 230, 241);
    pdf.rect(left, y - 4, right - left, 6, "F");
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(7.5);
    pdf.text("Particulars", left + 1, y);
    heads.forEach((h, i) => (i > 0 || taxable) && pdf.text(h, colX(i) + numW - 1, y, { align: "right" }));
    pdf.text("Comment", colX(5) + 2, y);
    pdf.setFont("helvetica", "normal");
    y += 5.5;
  };

  for (const s of input.sections) {
    need(20);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9.5);
    pdf.text(latin(s.title), left, y);
    y += 4;
    pdf.setFont("helvetica", "italic");
    pdf.setFontSize(7);
    const note = pdf.splitTextToSize(latin(s.note), right - left);
    pdf.text(note, left, y);
    y += note.length * 3 + 3;
    headRow(s.taxable);
    for (const l of s.lines) {
      pdf.setFontSize(7.5);
      const label = pdf.splitTextToSize(latin(l.label), labelW - 2);
      const comment = input.notes[l.key]?.trim() ? pdf.splitTextToSize(latin(input.notes[l.key].trim()), commentW - 3) : [];
      const h = Math.max(label.length, comment.length, 1) * 3.2 + 1.6;
      if (y + h > H - 12) {
        newPage();
        headRow(s.taxable);
      }
      if (l.strong) {
        pdf.setFillColor(242, 242, 242);
        pdf.rect(left, y - 3, right - left, h, "F");
      }
      pdf.setFont("helvetica", l.strong ? "bold" : "normal");
      pdf.text(label, left + 1, y);
      if (l.h)
        keys.forEach((k, i) => {
          if (i === 0 && !s.taxable) return;
          const n = l.h![k];
          const tone = l.difference ? diffTone(l.key, n) : null;
          if (tone === "good") pdf.setTextColor(4, 120, 87);
          else if (tone === "bad") pdf.setTextColor(185, 28, 28);
          pdf.text(indian(n), colX(i) + numW - 1, y, { align: "right" });
          pdf.setTextColor(0);
        });
      else pdf.text("not known", colX(s.taxable ? 0 : 1) + numW - 1, y, { align: "right" });
      if (comment.length) {
        pdf.setFont("helvetica", "italic");
        pdf.text(comment, colX(5) + 2, y);
      }
      pdf.setDrawColor(225);
      pdf.line(left, y - 3 + h, right, y - 3 + h);
      y += h;
    }
    y += 6;
  }

  const open = (input.checks ?? []).filter((c) => c.level !== "ok");
  if (open.length) {
    need(14);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9.5);
    pdf.text("Points still open", left, y);
    y += 5;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7.5);
    for (const c of open) {
      const lines = pdf.splitTextToSize(latin(`${c.level === "error" ? "Problem" : "To look at"}: ${c.text}`), right - left - 4);
      need(lines.length * 3.2 + 1);
      pdf.text(lines, left + 2, y);
      y += lines.length * 3.2 + 1;
    }
  }
  footer();
  return pdf.output("arraybuffer");
}

export const gstr9SummaryPdfName = (name: string, gstin: string, fy: number) => `GSTR-9 summary ${name} ${gstin} FY ${fyLabel(fy)}.pdf`.replace(/[\\/:*?"<>|]+/g, " ");
