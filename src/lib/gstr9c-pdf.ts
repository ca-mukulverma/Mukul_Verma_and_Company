import { jsPDF } from "jspdf";
import { fyLabel } from "@/lib/gstr9";
import { indian } from "@/lib/gstr9-pdf";
import { COL9C_LABELS, openDifference, reasonsOf, tables9c, type R9cState, type Result9c } from "@/lib/gstr9c";

// GSTR-9C as a PDF, table by table in the order of the portal, with the
// reasons in the words the portal accepts: staff type the 9C on the portal
// from it. Made in the browser; stamped DRAFT until 9C is marked final.

export interface Gstr9cPdfInput {
  gstin: string;
  fy: number;
  legalName: string;
  tradeName: string | null;
  values: Map<string, Result9c>;
  r9c: R9cState;
  final: boolean;
  // All GSTINs of a firm added up: a working, said so on it
  firm?: string;
  // Who marked it final, and when
  finalBy?: string;
}

// The PDF's built-in font has no ₹ or other non-Latin letters
const latin = (t: string) => t.replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[^\x20-\x7E\xA0-\xFF\n]/g, "?");

export function gstr9cPdf(input: Gstr9cPdfInput): ArrayBuffer {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const W = 210;
  const H = 297;
  const left = 10;
  const right = W - 10;
  const width = right - left;
  const markW = 9;
  let y = 12;

  const stamp = () => {
    if (input.final) return;
    pdf.setTextColor(225, 225, 225);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(70);
    pdf.text("DRAFT", W / 2, H / 2, { align: "center", angle: 45 });
    pdf.setTextColor(0, 0, 0);
  };
  const footer = () => {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7);
    pdf.setTextColor(110, 110, 110);
    pdf.text(`GSTR-9C · ${input.gstin} · FY ${fyLabel(input.fy)}${input.final ? (input.finalBy ? ` · Final: ${latin(input.finalBy)}` : "") : " · DRAFT, not for filing"}`, left, H - 6);
    pdf.text(`Page ${pdf.getNumberOfPages()}`, right, H - 6, { align: "right" });
    pdf.setTextColor(0, 0, 0);
  };
  // true: a new page was started
  const room = (h: number) => {
    if (y + h <= H - 12) return false;
    footer();
    pdf.addPage();
    stamp();
    y = 12;
    return true;
  };
  const band = (text: string, size: number) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(latin(text), width - 2) as string[];
    const h = lines.length * 3.6 + 2;
    pdf.setFillColor(238, 240, 244);
    pdf.rect(left, y, width, h, "FD");
    pdf.text(lines, left + 1, y + 3.7);
    y += h;
  };

  stamp();
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(13);
  pdf.text("FORM GSTR-9C", W / 2, y, { align: "center" });
  y += 5;
  pdf.setFontSize(9);
  pdf.text("[See rule 80(3)]", W / 2, y, { align: "center" });
  y += 5;
  pdf.setFontSize(11);
  pdf.text("Reconciliation Statement", W / 2, y, { align: "center" });
  y += 7;
  pdf.setFontSize(9);
  pdf.text("Pt. I  Basic Details", left, y);
  y += 2;
  const basic: [string, string, string][] = [
    ["1", "Financial Year", fyLabel(input.fy)],
    ["2", "GSTIN", input.firm ? "All GSTINs of the firm (below)" : input.gstin],
    ["3A", "Legal Name", input.legalName],
    ["3B", "Trade Name (if any)", input.tradeName || "-"],
    ["4", "Are you liable to audit under any Act?", input.r9c.act?.trim() || "-"],
  ];
  pdf.setFont("helvetica", "normal");
  for (const [no, label, value] of basic) {
    pdf.rect(left, y, 12, 6);
    pdf.rect(left + 12, y, 60, 6);
    pdf.rect(left + 72, y, width - 72, 6);
    pdf.text(no, left + 1.5, y + 4);
    pdf.text(label, left + 13.5, y + 4);
    pdf.setFont("helvetica", "bold");
    pdf.text(pdf.splitTextToSize(latin(value), width - 75)[0] as string, left + 73.5, y + 4);
    pdf.setFont("helvetica", "normal");
    y += 6;
  }
  y += 3;
  pdf.setFontSize(7.5);
  const guide = pdf.splitTextToSize(
    input.firm ? latin(`${input.firm}. A working to agree with the audited accounts, NOT to be filed: the portal takes one GSTR-9C for each GSTIN, from its own PDF. Tax columns are IGST, CGST, SGST, cess.`) : "To type on the portal: file GSTR-9 first, then open GSTR-9C. Tax columns here are IGST, CGST, SGST, cess; on the portal they are Central, State / UT, Integrated, Cess: go by the heading. A reason is typed exactly as printed.",
    width - 4
  ) as string[];
  pdf.text(guide, left, y + 2);
  y += guide.length * 3.2 + 4;

  for (const t of tables9c(input.r9c)) {
    const labelW = t.cols.length === 1 ? 140 : t.cols.length === 3 ? 88 : 56;
    const colW = (width - markW - labelW) / t.cols.length;
    const font = t.cols.length === 1 ? 8 : 7;
    const line = font * 0.39;
    // A part's title is kept with its first table's first rows, and a short
    // table whole
    room((t.part ? 12 : 0) + (t.rows.length <= 8 ? 14 + t.rows.length * 6.5 : 34));
    if (t.part) {
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(9);
      const part = pdf.splitTextToSize(latin(t.part), width) as string[];
      pdf.text(part, left, y + 3);
      y += part.length * 3.8 + 2;
    }
    const header = (again: boolean) => {
      band(`${t.no === "V" ? "" : `${t.no}  `}${t.title}${again ? " (continued)" : ""}`, 8);
      pdf.setFontSize(font);
      pdf.setFont("helvetica", "bold");
      const heads = t.cols.map((c) => pdf.splitTextToSize(COL9C_LABELS[c], colW - 1.5) as string[]);
      const h = Math.max(...heads.map((x) => x.length)) * line + 2.6;
      pdf.rect(left, y, markW, h);
      pdf.rect(left + markW, y, labelW, h);
      pdf.text("Sl.", left + 1, y + 3.2);
      pdf.text("Description", left + markW + 1, y + 3.2);
      t.cols.forEach((_, i) => {
        const x = left + markW + labelW + i * colW;
        pdf.rect(x, y, colW, h);
        pdf.text(heads[i], x + colW / 2, y + 3.2, { align: "center" });
      });
      y += h;
    };
    header(false);
    for (const r of t.rows) {
      const strong = r.kind === "formula" || r.kind === "linked";
      const label = `${r.label}${r.specify && input.r9c.labels?.[r.code]?.trim() ? `: ${input.r9c.labels[r.code].trim()}` : ""}${r.sign ? ` (${r.sign})` : ""}`;
      pdf.setFontSize(font);
      pdf.setFont("helvetica", strong ? "bold" : "normal");
      const lines = pdf.splitTextToSize(latin(label), labelW - 2) as string[];
      const h = lines.length * line + 2.2;
      if (room(h)) header(true);
      pdf.setFontSize(font);
      pdf.setFont("helvetica", strong ? "bold" : "normal");
      pdf.rect(left, y, markW, h);
      pdf.rect(left + markW, y, labelW, h);
      pdf.text(r.mark, left + 1, y + 3.2);
      pdf.text(lines, left + markW + 1, y + 3.2);
      t.cols.forEach((c, i) => {
        const x = left + markW + labelW + i * colW;
        if (!r.cols.includes(c)) {
          pdf.setFillColor(225, 225, 225);
          pdf.rect(x, y, colW, h, "FD");
          return;
        }
        pdf.rect(x, y, colW, h);
        pdf.text(indian(input.values.get(r.code)?.value[c] ?? 0), x + colW - 0.8, y + 3.2, { align: "right" });
      });
      y += h;
    }
    y += 3;
    // What makes up 5A and 5O: for the file, not asked on the portal
    if (t.no === "5" && input.r9c.income?.length) {
      pdf.setFont("helvetica", "italic");
      pdf.setFontSize(8);
      const text = `Other income in 5A, taken off in 5O (not asked on the portal): ${input.r9c.income.map((x) => `${x.label || "Not named"} Rs. ${indian(x.amount)}`).join("; ")}.`;
      const lines = pdf.splitTextToSize(latin(text), width) as string[];
      room(lines.length * 3.3 + 3);
      pdf.setFont("helvetica", "italic");
      pdf.setFontSize(8);
      pdf.text(lines, left, y + 1);
      y += lines.length * 3.3 + 3;
    }
    if (!t.reasons) continue;

    // The table of reasons that follows
    room(16);
    band(`${t.reasons.no}  ${t.reasons.title}`, 8);
    const list = reasonsOf(input.r9c, t.reasons.no);
    pdf.setFontSize(8);
    for (const [i, text] of (list.length ? list : [openDifference(input.values, t.reasons.row) ? `REASON NOT GIVEN: there is a difference in ${t.reasons.row}` : "Nil"]).entries()) {
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(8);
      const lines = pdf.splitTextToSize(latin(text), width - 32) as string[];
      const h = lines.length * 3.3 + 2.4;
      room(h);
      pdf.rect(left, y, 30, h);
      pdf.rect(left + 30, y, width - 30, h);
      pdf.text(list.length ? `${String.fromCharCode(65 + i)}   Reason ${i + 1}` : "-", left + 1, y + 3.6);
      pdf.text(lines, left + 31, y + 3.6);
      y += h;
    }
    y += 4;
    if (t.no === "12" && !input.r9c.use14) {
      room(8);
      pdf.setFont("helvetica", "italic");
      pdf.setFontSize(8);
      pdf.text("14 and 15  ITC on expenses: optional for this year, not filled (leave blank on the portal).", left, y + 2);
      y += 7;
    }
  }

  room(34);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(8);
  pdf.text("Verification of registered person", left, y + 3);
  pdf.setFont("helvetica", "normal");
  const verify = pdf.splitTextToSize(
    "I hereby solemnly affirm and declare that the information given herein above is true and correct to the best of my knowledge and belief and nothing has been concealed therefrom. I am uploading this self-certified reconciliation statement in FORM GSTR-9C. I am also uploading other statements, as applicable, including financial statement, profit and loss account and balance sheet etc.",
    width
  ) as string[];
  pdf.text(verify, left, y + 8);
  y += 8 + verify.length * 3.4 + 10;
  pdf.text("Signature of Authorised Signatory", right, y, { align: "right" });
  pdf.text("Place:", left, y);
  pdf.text("Date:", left, y + 5);
  pdf.text(latin(input.legalName), right, y + 5, { align: "right" });
  footer();
  return pdf.output("arraybuffer");
}

export const gstr9cPdfName = (name: string, gstin: string, fy: number, final: boolean) => `GSTR-9C ${name} ${gstin} FY ${fyLabel(fy)}${final ? "" : " DRAFT"}.pdf`.replace(/[\\/:*?"<>|]+/g, " ");
