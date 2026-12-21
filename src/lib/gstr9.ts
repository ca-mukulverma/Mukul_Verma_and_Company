import { z } from "zod";
import { GSTIN_PATTERN, panOfGstin } from "@/lib/gst-states";

// GSTR 9 & 9C module (docs/GSTR9.md): what is shared by the API and the
// browser. Plain data and functions only.

// The year the module works on first; 2025 = FY 2025-26
export const GSTR9_YEARS = [2025] as const;
export const DEFAULT_GSTR9_YEAR = 2025;

export const fyLabel = (fy: number) => `${fy}-${String((fy + 1) % 100).padStart(2, "0")}`;
export const fyText = (fy: number) => `FY ${fyLabel(fy)}`;

// GSTR-9 / 9C due date: 31 December after the year
export const dueDate = (fy: number) => `${fy + 1}-12-31`;

// Items of the year declared in the next year's returns count up to 30
// November (tables 8C, 10–14): the last return that counts is October's
// GSTR-3B (due 20 November)
export const specifiedPeriodEnd = (fy: number) => `${fy + 1}-11-30`;

const pad = (n: number) => String(n).padStart(2, "0");

// "2025-04" … "2026-03": the year's months
export function yearMonths(fy: number): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const m = 4 + i;
    return m <= 12 ? `${fy}-${pad(m)}` : `${fy + 1}-${pad(m - 12)}`;
  });
}

// "2026-04" … "2026-10": the next year's months up to the specified period
export function nextYearMonths(fy: number): string[] {
  return Array.from({ length: 7 }, (_, i) => `${fy + 1}-${pad(4 + i)}`);
}

export const allMonths = (fy: number) => [...yearMonths(fy), ...nextYearMonths(fy)];

// ── GSTR-9C ──

// Above ₹5 crore of aggregate (PAN-wide) turnover GSTR-9C must be filed
export const R9C_LIMIT = 5_00_00_000;
export const needs9cByLaw = (panTurnover: number | null | undefined) => panTurnover != null && panTurnover > R9C_LIMIT;

export const R9C_MODES = ["compulsory", "optional_filing", "optional_not_filing"] as const;
export type R9cMode = (typeof R9C_MODES)[number];
export const R9C_LABELS: Record<R9cMode, string> = {
  compulsory: "9C compulsory",
  optional_filing: "9C optional: filing",
  optional_not_filing: "9C not filed",
};

// The mode to keep: compulsory whenever the turnover says so; a job that is
// no longer above the limit falls back to "optional: filing"
export function settle9cMode(mode: R9cMode, panTurnover: number | null | undefined): R9cMode {
  if (needs9cByLaw(panTurnover)) return "compulsory";
  return mode === "compulsory" ? "optional_filing" : mode;
}

export const files9c = (mode: R9cMode) => mode !== "optional_not_filing";

// ── Status ──

export const GSTR9_STATUSES = ["pending", "working", "sent_to_client", "approved"] as const;
export type Gstr9StatusKey = (typeof GSTR9_STATUSES)[number];
export const STATUS_LABELS: Record<Gstr9StatusKey, string> = {
  pending: "Data pending",
  working: "Working",
  sent_to_client: "Sent to client",
  approved: "Approved",
};

// Where the job stands, filing included
export type Stage = Gstr9StatusKey | "gstr9_filed" | "done";
export const STAGE_LABELS: Record<Stage, string> = {
  ...STATUS_LABELS,
  gstr9_filed: "GSTR-9 filed, 9C pending",
  done: "Done",
};

export function stageOf(job: { status: Gstr9StatusKey; gstr9cMode: R9cMode; gstr9Arn: string | null; gstr9cArn: string | null }): Stage {
  if (job.gstr9Arn) {
    if (!files9c(job.gstr9cMode) || job.gstr9cArn) return "done";
    return "gstr9_filed";
  }
  return job.status;
}

// Everything due is filed: the bill is raised
export const allFiled = (job: { gstr9cMode: R9cMode; gstr9Arn: string | null; gstr9cArn: string | null }) =>
  !!job.gstr9Arn && (!files9c(job.gstr9cMode) || !!job.gstr9cArn);

// ── Billing (docs/GSTR9.md §12) ──

export function billDescription(fy: number, with9c: boolean) {
  return `Preparation and filing of GSTR-9${with9c ? " and GSTR-9C" : ""} for FY ${fyLabel(fy)}`;
}

// ── Filing frequency set by hand ──

// The year's quarters by their first month: FY 2025 → 2025-04, 2025-07,
// 2025-10, 2026-01
export const yearQuarters = (fy: number) => [`${fy}-04`, `${fy}-07`, `${fy}-10`, `${fy + 1}-01`];

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2025-04" → "Apr – Jun 2025"
export function quarterLabel(start: string) {
  const [y, m] = start.split("-").map(Number);
  return `${SHORT[m - 1]} – ${SHORT[m + 1]} ${y}`;
}

// The quarters filed quarterly, as kept on the job (a list of the year's
// quarter starts); null: not set, the frequency comes from the returns
export function readFilingQuarters(value: unknown, fy: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const year = yearQuarters(fy);
  return year.filter((q) => value.includes(q));
}

// ── Files kept on a job ──

// Monthly return files: the ones the GST portal extension fetches, and
// those only uploaded for now (docs/GSTR9.md §6.2)
export const MONTHLY_KINDS = ["GSTR1_JSON", "GSTR1_PDF", "GSTR1A_PDF", "GSTR1A_JSON", "GSTR3B_PDF", "GSTR3B_JSON", "GSTR2B_JSON", "GSTR2B_OTHER"] as const;
// Files for the year (§6.5)
export const ANNUAL_KINDS = ["R9_PORTAL_JSON", "R9_SYSTEM_PDF", "TABLE_8A", "PREV_R9_PDF", "PREV_R9C_PDF", "FILED_R9_PDF", "FILED_R9C_PDF", "OTHER"] as const;
// The books read from a Tally company (lib/gstr9-books.ts), one file each
export const BOOKS_KIND = "TALLY_BOOKS" as const;
export const FILE_KINDS = [...MONTHLY_KINDS, ...ANNUAL_KINDS, BOOKS_KIND] as const;
export type Gstr9FileKind = (typeof FILE_KINDS)[number];

export const FILE_KIND_LABELS: Record<Gstr9FileKind, string> = {
  GSTR1_JSON: "GSTR-1 JSON",
  GSTR1_PDF: "GSTR-1 PDF",
  GSTR1A_PDF: "GSTR-1A PDF",
  GSTR1A_JSON: "GSTR-1A JSON / IMS file",
  GSTR3B_PDF: "GSTR-3B PDF",
  GSTR3B_JSON: "GSTR-3B JSON",
  GSTR2B_JSON: "GSTR-2B JSON",
  GSTR2B_OTHER: "GSTR-2B PDF / Excel",
  R9_PORTAL_JSON: "GSTR-9 JSON from the portal (auto-drafted)",
  R9_SYSTEM_PDF: "GSTR-9 system-computed PDF",
  TABLE_8A: "Table 8A Excel",
  PREV_R9_PDF: "Previous year's filed GSTR-9",
  PREV_R9C_PDF: "Previous year's filed GSTR-9C",
  FILED_R9_PDF: "Filed GSTR-9 (this year)",
  FILED_R9C_PDF: "Filed GSTR-9C (this year)",
  OTHER: "Other file",
  TALLY_BOOKS: "Books from Tally",
};

export const isMonthlyKind = (kind: string) => (MONTHLY_KINDS as readonly string[]).includes(kind);

// ── Outside parties ──

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => v || null);

export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .transform((v) => v.replace(/\s/g, ""))
  .refine((v) => GSTIN_PATTERN.test(v), "Enter a valid 15-character GSTIN");

export const partySchema = z.object({
  legalName: z.string().trim().min(2, "Enter the party's legal name").max(150),
  tradeName: optionalText(150),
  address: optionalText(500),
  contactPerson: optionalText(75),
  phone: optionalText(15),
  email: z
    .string()
    .trim()
    .max(75)
    .email("Enter a valid email")
    .optional()
    .nullable()
    .or(z.literal(""))
    .transform((v) => v || null),
  connectorId: optionalText(36),
  tallyLedgerName: optionalText(100),
  gstUsername: optionalText(75),
  // Not sent: unchanged; "" removes it
  gstPassword: z.string().max(100).optional().nullable(),
});
export type PartyInput = z.infer<typeof partySchema>;

export const newPartySchema = partySchema.extend({ gstin: gstinSchema });

export const panOf = (gstin: string) => panOfGstin(gstin);

// ── Money typed by staff ──

export const amountSchema = z.number().min(-1e13).max(1e13).nullable();

export const rupeeText = (n: number | null | undefined) =>
  n == null ? "—" : `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;

// ₹5,00,00,000 → "5 crore"
export const croreText = (n: number) => `₹${(n / 1_00_00_000).toLocaleString("en-IN", { maximumFractionDigits: 2 })} crore`;
