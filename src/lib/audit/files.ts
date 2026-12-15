// File names and months for the drop folder and uploads (plan B-7). Shared by the agent's routes and the screens.

/** A name safe as a folder / R2 key part: letters, digits, space, dot, dash, underscore, brackets. */
export const safeName = (s: string) => s.replace(/[^A-Za-z0-9 ._()&-]/g, "_").replace(/\s+/g, " ").trim().slice(0, 120);

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * The month a file is for, from its name ("SBI Nov 2026.xlsx", "GSTR2B_112026.json", "sales 2026-11.xlsx",
 * "returns_11_2026") else the month before the file was last changed (a November statement is saved in December).
 */
export function guessMonth(name: string, modified?: string, now = new Date()): string {
  const n = name.toLowerCase();
  let m = /(20\d{2})[-_. ]?(0[1-9]|1[0-2])(?!\d)/.exec(n);
  if (m) return `${m[1]}-${m[2]}`;
  m = /(?<!\d)(0[1-9]|1[0-2])[-_. ]?(20\d{2})/.exec(n);
  if (m) return `${m[2]}-${m[1]}`;
  m = new RegExp(`(${MONTHS.join("|")})[a-z]*[-_. ']*(20\\d{2}|\\d{2})(?!\\d)`).exec(n);
  if (m) {
    const y = m[2].length === 2 ? "20" + m[2] : m[2];
    return `${y}-${String(MONTHS.indexOf(m[1]) + 1).padStart(2, "0")}`;
  }
  const base = modified && !isNaN(Date.parse(modified)) ? new Date(modified) : now;
  const prev = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 0));
  return prev.toISOString().slice(0, 7);
}
