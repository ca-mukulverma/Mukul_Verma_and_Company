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

// ---- Dates (docs/AUDIT_DESK.md "Choosing dates"): every list can be cut to one date or a range before it is
// downloaded or sent. A section's date column is found by its heading; its cells are read in any of the ways the
// screens write a date ("16 Dec 2026", "2026-12-16", "16-12-2026", "16/12/26", "16-Dec-26", "16 Dec, 10:30 am").

const MON: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");
const yr = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** A cell as yyyy-mm-dd, or null when it holds no date. A date without a year is taken in the year to `today`. */
export function cellDay(v: unknown, today = new Date().toISOString().slice(0, 10)): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(s);
  if (m) return `${yr(m[3])}-${pad(+m[2])}-${pad(+m[1])}`;
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*,?[\s-](\d{4}|\d{2})(?![\d:])/.exec(s);
  if (m && MON[m[2].toLowerCase()]) return `${yr(m[3])}-${pad(MON[m[2].toLowerCase()])}-${pad(+m[1])}`;
  m = /^(\d{1,2})[\s-]([A-Za-z]{3,4})[a-z]*\b/.exec(s); // "16 Dec, 10:30 am": no year
  if (m && MON[m[2].toLowerCase()]) {
    const y = Number(today.slice(0, 4));
    const d = `${y}-${pad(MON[m[2].toLowerCase()])}-${pad(+m[1])}`;
    return d > today ? `${y - 1}${d.slice(4)}` : d;
  }
  return null;
}

/** A month cell ("2026-04", "Apr 2026", "Apr-26") as its first and last day, or null. */
export function cellMonth(v: unknown): { from: string; to: string } | null {
  const s = String(v ?? "").trim();
  let y = 0, mo = 0;
  let m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) { y = +m[1]; mo = +m[2]; }
  else if ((m = /^([A-Za-z]{3,4})[a-z]*[\s-'’]+(\d{4}|\d{2})$/.exec(s)) && MON[m[1].toLowerCase()]) { y = yr(m[2]); mo = MON[m[1].toLowerCase()]; }
  if (!y || !mo) return null;
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${y}-${pad(mo)}-01`, to: `${y}-${pad(mo)}-${pad(last)}` };
}

/** Which column of a table holds its date: "Date" first, then "Bill date" / "Voucher date", "When", "Day", "Month". */
export function dateColumn(head: string[]): { col: number; month: boolean } | null {
  const h = head.map((x) => x.trim().toLowerCase());
  const pick = (f: (x: string) => boolean) => h.findIndex(f);
  for (const f of [(x: string) => x === "date", (x: string) => /^(bill|voucher|vch|entry|invoice) date$/.test(x), (x: string) => x === "when" || x === "day" || x === "on" || x === "first seen", (x: string) => /\bdate\b/.test(x) && !/due/.test(x)]) {
    const i = pick(f);
    if (i >= 0) return { col: i, month: false };
  }
  const i = pick((x) => x === "month" || x === "return month" || x === "period");
  return i >= 0 ? { col: i, month: true } : null;
}

export const dmyShort = (d: string) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : "");
export const datesLabel = (from?: string, to?: string) => (!from && !to ? "" : from && to && from === to ? `date ${dmyShort(from)}` : `dates ${from ? dmyShort(from) : "start"} to ${to ? dmyShort(to) : "today"}`);

/**
 * The list cut to the dates chosen (either end may be open): in each table with a date column only the rows of
 * those dates are kept (a month row when the month falls within them in part); a table with no date column is kept
 * as it is, with a note saying so. The serial number (#) is counted again.
 */
export function docInDates(doc: ShareDoc, from?: string, to?: string, today?: string): ShareDoc {
  if (!from && !to) return doc;
  const lo = from || "0000-01-01", hi = to || "9999-12-31";
  const label = datesLabel(from, to);
  return {
    ...doc,
    subtitle: [doc.subtitle, label].filter(Boolean).join(" · "),
    sections: doc.sections.map((s) => {
      const c = dateColumn(s.head);
      if (!c) return { ...s, note: [s.note, `Not cut by date (this table has no date column).`].filter(Boolean).join(" ") };
      const rows = s.rows.filter((r) => {
        if (c.month) { const m = cellMonth(r[c.col]); return !!m && m.to >= lo && m.from <= hi; }
        const d = cellDay(r[c.col], today);
        return !!d && d >= lo && d <= hi;
      });
      const serial = s.head[0]?.trim() === "#";
      return { ...s, title: s.title?.replace(/\(\d+(?=[,)])/, `(${rows.length}`), rows: serial ? rows.map((r, n) => [n + 1, ...r.slice(1)]) : rows };
    }),
  };
}

/** How many rows a list has, and how many of them fall in the dates chosen. */
export function rowsInDates(doc: ShareDoc, from?: string, to?: string, today?: string) {
  const all = doc.sections.reduce((t, s) => t + s.rows.length, 0);
  const cut = docInDates(doc, from, to, today);
  return { all, kept: cut.sections.reduce((t, s) => t + s.rows.length, 0), undated: cut.sections.filter((s, i) => !dateColumn(doc.sections[i].head) && s.rows.length).length };
}
