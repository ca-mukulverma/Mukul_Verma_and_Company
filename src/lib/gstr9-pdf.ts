import { jsPDF } from "jspdf";
import { fyLabel } from "@/lib/gstr9";
import { GSTR9_TABLES, type Col, type RowResult } from "@/lib/gstr9-working";
import type { Hsn17Line } from "@/lib/gstr9-detail";

// GSTR-9 as a PDF, in the form's layout (Part I to Part VI, tables 4–18),
// from the working's figures: what is on the GSTR-9 tab. Made in the
// browser; a working not marked final is stamped DRAFT.

export interface Gstr9PdfInput {
  gstin: string;
  fy: number;
  legalName: string;
  tradeName: string | null;
  values: Map<string, RowResult>;
  hsn: Hsn17Line[];
  final: boolean;
}

// Column headings as in the form
const HEAD: Record<Col, string> = {
  taxable: "Taxable Value",
  central: "Central Tax",
  state: "State Tax / UT Tax",
  integrated: "Integrated Tax",
  cess: "Cess",
  payable: "Tax Payable",
  cash: "Paid through cash",
  itc: "Paid through ITC",
  itcCentral: "ITC: Central Tax",
  itcState: "ITC: State / UT Tax",
  itcIntegrated: "ITC: Integrated Tax",
  itcCess: "ITC: Cess",
  paid: "Paid",
  interest: "Interest",
  penalty: "Penalty",
  fee: "Late fee / Others",
};

const PARTS: Record<string, string> = {
  "4": "Pt. II  Details of Outward and inward supplies made during the financial year",
  "6": "Pt. III  Details of ITC for the financial year",
  "9": "Pt. IV  Details of tax paid as declared in returns filed during the financial year",
  "10–13": "Pt. V  Particulars of the transactions for the FY declared in returns of the next FY till the specified period",
  "15": "Pt. VI  Other Information",
};

// The form's own table numbers where ours differ
const TITLE_NO: Record<string, string> = { "10–13": "10, 11, 12, 13" };

export function indian(n: number): string {
  const negative = n < 0;
  const [whole, paise] = Math.abs(n).toFixed(2).split(".");
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${rest ? `${rest},` : ""}${last3}.${paise}`;
}

// The row's letter as the form prints it ("6B-IP" → "B", "9-CGST" → "")
function rowMark(code: string): string {
  if (code.startsWith("9-") || code === "TT") return "";
  if (/^\d+$/.test(code)) return code;
  const m = code.match(/^\d+([A-Z]\d?)/);
  if (!m) return code;
  return code.includes("-") && !code.endsWith("-IP") ? "" : m[1];
}

export function gstr9Pdf(input: Gstr9PdfInput): ArrayBuffer {
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const W = 210;
  const H = 297;
  const left = 10;
  const right = W - 10;
  const width = right - left;
  let y = 12;

  const stamp = () => {
    if (input.final) return;
    pdf.saveGraphicsState();
    pdf.setTextColor(225, 225, 225);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(70);
    pdf.text("DRAFT", W / 2, H / 2, { align: "center", angle: 45 });
    pdf.restoreGraphicsState();
    pdf.setTextColor(0, 0, 0);
  };
  const footer = () => {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7);
    pdf.setTextColor(110, 110, 110);
    pdf.text(`GSTR-9 · ${input.gstin} · FY ${fyLabel(input.fy)}`, left, H - 6);
    pdf.text(`Page ${pdf.getNumberOfPages()}`, right, H - 6, { align: "right" });
    pdf.setTextColor(0, 0, 0);
  };
  const newPage = () => {
    footer();
    pdf.addPage();
    stamp();
    y = 12;
  };
  const room = (h: number) => {
    if (y + h > H - 12) newPage();
  };

  stamp();
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(13);
  pdf.text("FORM GSTR-9", W / 2, y, { align: "center" });
  y += 5;
  pdf.setFontSize(9);
  pdf.text("[See rule 80]", W / 2, y, { align: "center" });
  y += 5;
  pdf.setFontSize(11);
  pdf.text("Annual Return", W / 2, y, { align: "center" });
  y += 7;

  // Part I: basic details
  pdf.setFontSize(9);
  pdf.text("Pt. I  Basic Details", left, y);
  y += 2;
  const basic: [string, string, string][] = [
    ["1", "Financial Year", fyLabel(input.fy)],
    ["2", "GSTIN", input.gstin],
    ["3A", "Legal Name", input.legalName],
    ["3B", "Trade Name (if any)", input.tradeName || "-"],
  ];
  pdf.setFont("helvetica", "normal");
  for (const [no, label, value] of basic) {
    pdf.rect(left, y, 12, 6);
    pdf.rect(left + 12, y, 60, 6);
    pdf.rect(left + 72, y, width - 72, 6);
    pdf.text(no, left + 1.5, y + 4);
    pdf.text(label, left + 13.5, y + 4);
    pdf.setFont("helvetica", "bold");
    pdf.text(pdf.splitTextToSize(value, width - 75)[0] as string, left + 73.5, y + 4);
    pdf.setFont("helvetica", "normal");
    y += 6;
  }
  y += 5;

  const markWidth = 9;
  for (const t of GSTR9_TABLES) {
    const cols = [...new Set(t.rows.flatMap((r) => r.cols))];
    const labelWidth = cols.length > 5 ? 52 : 70;
    const colWidth = (width - markWidth - labelWidth) / cols.length;
    const font = cols.length > 5 ? 6 : 7;

    if (PARTS[t.no]) {
      room(24);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(9);
      pdf.text(PARTS[t.no], left, y + 3);
      y += 6;
    }
    // Table title and column headings
    pdf.setFontSize(font + 1);
    const title = pdf.splitTextToSize(`${TITLE_NO[t.no] ?? t.no}  ${t.title}`, width - 2) as string[];
    room(title.length * 3.4 + 18);
    pdf.setFont("helvetica", "bold");
    pdf.setFillColor(238, 240, 244);
    pdf.rect(left, y, width, title.length * 3.4 + 2, "FD");
    pdf.text(title, left + 1, y + 3.4);
    y += title.length * 3.4 + 2;
    pdf.setFontSize(font);
    const heads = cols.map((c) => pdf.splitTextToSize(HEAD[c], colWidth - 1.5) as string[]);
    const headH = Math.max(...heads.map((h) => h.length)) * 2.6 + 2.5;
    pdf.rect(left, y, markWidth + labelWidth, headH);
    pdf.text("Nature of Supplies / Details", left + 1, y + 3.2);
    cols.forEach((c, i) => {
      const x = left + markWidth + labelWidth + i * colWidth;
      pdf.rect(x, y, colWidth, headH);
      pdf.text(heads[i], x + colWidth / 2, y + 3.2, { align: "center" });
    });
    y += headH;

    for (const r of t.rows) {
      const res = input.values.get(r.code);
      const strong = r.kind === "formula";
      pdf.setFont("helvetica", strong ? "bold" : "normal");
      const label = pdf.splitTextToSize(r.label.replace(/^6[BE]\s+/, ""), labelWidth - 2) as string[];
      const h = label.length * 2.7 + 2;
      room(h);
      pdf.rect(left, y, markWidth, h);
      pdf.rect(left + markWidth, y, labelWidth, h);
      pdf.text(rowMark(r.code), left + 1, y + 3);
      pdf.text(label, left + markWidth + 1, y + 3);
      cols.forEach((c, i) => {
        const x = left + markWidth + labelWidth + i * colWidth;
        pdf.rect(x, y, colWidth, h);
        if (!r.cols.includes(c)) {
          pdf.setFillColor(225, 225, 225);
          pdf.rect(x, y, colWidth, h, "F");
          pdf.rect(x, y, colWidth, h);
          return;
        }
        pdf.text(indian(res?.value[c] ?? 0), x + colWidth - 0.8, y + 3, { align: "right" });
      });
      y += h;
    }
    y += 4;
  }

  // Table 17: HSN-wise summary of outward supplies
  const hsnCols: { head: string; w: number; get: (l: Hsn17Line) => string; right?: boolean }[] = [
    { head: "HSN Code", w: 18, get: (l) => l.hsn },
    { head: "UQC", w: 11, get: (l) => l.uqc || "NA" },
    { head: "Total Quantity", w: 18, get: (l) => String(l.qty ?? 0), right: true },
    { head: "Taxable Value", w: 29, get: (l) => indian(l.taxable), right: true },
    { head: "Rate of Tax", w: 12, get: (l) => `${l.rate}`, right: true },
    { head: "Central Tax", w: 25, get: (l) => indian(l.cgst), right: true },
    { head: "State Tax / UT Tax", w: 25, get: (l) => indian(l.sgst), right: true },
    { head: "Integrated Tax", w: 25, get: (l) => indian(l.igst), right: true },
    { head: "Cess", w: 27, get: (l) => indian(l.cess), right: true },
  ];
  const hsnTable = (title: string, lines: Hsn17Line[]) => {
    room(20);
    pdf.setFontSize(8);
    pdf.setFont("helvetica", "bold");
    pdf.setFillColor(238, 240, 244);
    pdf.rect(left, y, width, 5.4, "FD");
    pdf.text(title, left + 1, y + 3.6);
    y += 5.4;
    pdf.setFontSize(6.5);
    let x = left;
    for (const c of hsnCols) {
      pdf.rect(x, y, c.w, 6);
      pdf.text(pdf.splitTextToSize(c.head, c.w - 1) as string[], x + c.w / 2, y + 2.6, { align: "center" });
      x += c.w;
    }
    y += 6;
    pdf.setFont("helvetica", "normal");
    if (!lines.length) {
      pdf.rect(left, y, width, 5);
      pdf.text("Nil", left + 1, y + 3.4);
      y += 5;
    }
    for (const l of lines) {
      room(4.6);
      x = left;
      for (const c of hsnCols) {
        pdf.rect(x, y, c.w, 4.6);
        const text = c.get(l);
        if (c.right) pdf.text(text, x + c.w - 0.8, y + 3.2, { align: "right" });
        else pdf.text(text, x + 0.8, y + 3.2);
        x += c.w;
      }
      y += 4.6;
    }
    y += 4;
  };
  hsnTable("17  HSN Wise Summary of outward supplies", input.hsn);
  hsnTable("18  HSN Wise Summary of Inward supplies (optional)", []);

  // Verification
  room(30);
  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(8);
  pdf.text("Verification", left, y + 3);
  pdf.setFont("helvetica", "normal");
  const verify = pdf.splitTextToSize(
    "I hereby solemnly affirm and declare that the information given herein above is true and correct to the best of my knowledge and belief and nothing has been concealed therefrom and in case of any reduction in output tax liability the benefit thereof has been/will be passed on to the recipient of supply.",
    width
  ) as string[];
  pdf.text(verify, left, y + 8);
  y += 8 + verify.length * 3.4 + 10;
  pdf.text("Signature of Authorised Signatory", right, y, { align: "right" });
  pdf.text(`Place:`, left, y);
  pdf.text(`Date:`, left, y + 5);
  pdf.text(input.legalName, right, y + 5, { align: "right" });
  footer();
  return pdf.output("arraybuffer");
}

export const gstr9PdfName = (name: string, gstin: string, fy: number) => `GSTR-9 ${name} ${gstin} FY ${fyLabel(fy)}.pdf`.replace(/[\\/:*?"<>|]+/g, " ");
