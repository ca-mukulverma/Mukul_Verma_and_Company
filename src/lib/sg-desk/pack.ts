// The month's pack for S.G Industrial Traders (docs/SG_DESK.md, "Month pack
// to the client"): the HSN summary (B2B + B2C, one file), the columnar sales
// register and the Tally data (zip). Kept in R2 under sg-desk/pack/, so it
// can be downloaded or mailed from any computer once made on the Tally PC.

export const PACK_SLOTS = ["hsn", "register", "tally"] as const;
export type PackSlot = (typeof PACK_SLOTS)[number];

export const SLOT_NAMES: Record<PackSlot, string> = {
  hsn: "HSN summary (B2B + B2C)",
  register: "Columnar sales register",
  tally: "Tally data (zip)",
};

export interface PackFile {
  key: string;
  name: string;
  size: number;
  at: number;
  by: string;
}

export interface PackMail {
  at: number;
  by: string;
  to: string[];
  cc: string[];
  ok: boolean;
  error?: string;
  attached: string[];
  linked: string[];
}

export interface Pack {
  month: string;
  files: Partial<Record<PackSlot, PackFile>>;
  mails: PackMail[];
}

export interface PackSettings {
  to: string;
  cc: string;
  // HSN digits needed: 4 (turnover up to 5 crore) or 6 (above)
  hsn_digits: 4 | 6;
}

export const DEFAULT_PACK: PackSettings = { to: "", cc: "", hsn_digits: 4 };

export const emptyPack = (month: string): Pack => ({ month, files: {}, mails: [] });

export function emails(s: string | string[] | undefined): string[] {
  const list = Array.isArray(s) ? s : String(s ?? "").split(/[,;\s]+/);
  return [...new Set(list.map((x) => x.trim()).filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x)))];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthLong = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? ""} ${m.slice(0, 4)}`;

export function defaultMail(month: string, firm = "S.G Industrial Traders") {
  const mon = monthLong(month);
  return {
    subject: `${firm} – sales data for ${mon}`,
    text:
      `Dear Sir,\n\nThe sales data of ${firm} for ${mon} is complete from our side. Please find:\n\n` +
      `1. HSN summary for GSTR-1 (B2B and B2C in one file)\n2. Columnar sales register for the month\n3. Tally data (zip)\n\n` +
      `Please let us know if anything needs to be changed.\n\nThanking you,\nCA Mukul Verma`,
  };
}
