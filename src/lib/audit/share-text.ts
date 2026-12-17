// The shape of any table the Internal Audit screens download or send (export.ts makes the Excel / PDF on the
// server), and its WhatsApp text. Pure, so the browser can use it without the Excel / PDF libraries.

export interface ShareSection {
  title?: string;
  note?: string; // a line under the section's title (what plus / minus mean ...)
  head: string[];
  rows: (string | number | null | undefined)[][];
}

export interface ShareDoc {
  title: string; // "Debtors and creditors – only opening"
  subtitle?: string; // "Advantage Marketing · as on 17 Dec 2026"
  intro?: string[]; // paragraphs before the tables (the report's letter part)
  sections: ShareSection[];
}

const cell = (v: string | number | null | undefined) => (v === null || v === undefined ? "" : v);

/** The table as plain lines for a WhatsApp message (first rows only; WhatsApp links are limited in length). */
export function shareText(doc: ShareDoc, max = 25): string {
  const out = [doc.title, ...(doc.subtitle ? [doc.subtitle] : []), ""];
  for (const s of doc.sections) {
    if (s.title) out.push(`*${s.title}*`);
    s.rows.slice(0, max).forEach((r, i) => out.push(`${i + 1}. ${r.map(cell).filter((x) => x !== "").join(" | ")}`));
    if (s.rows.length > max) out.push(`… and ${s.rows.length - max} more (full list by mail / Excel)`);
    out.push("");
  }
  return out.join("\n").trim();
}
