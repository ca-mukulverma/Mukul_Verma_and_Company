// Internal Audit Desk (docs/AUDIT_DESK.md, plan: docs/INTERNAL_AUDIT_PLAN.md).
// The shapes shared by the Windows agent's uploads, the checks, the issues and the screens.
// Nothing here touches the database or R2, so the browser and the tests can use it too.

// ------------------------------------------------------------------ books, as the agent sends them from Tally

export interface TallyGroup {
  name: string;
  parent: string; // "" for a primary group
}

export interface TallyLedger {
  name: string;
  parent: string; // its group
  opening: number; // debit +, credit -  (books' opening for the financial year)
  closing?: number; // debit +, credit -  (as Tally shows it on the day of the pull)
  gstin?: string;
  pan?: string;
  state?: string;
}

export interface VoucherLine {
  ledger: string;
  amount: number; // debit +, credit -
}

export interface Voucher {
  guid: string; // Tally's own id: the same voucher pulled from any PC is stored once
  alterId: number;
  date: string; // yyyy-mm-dd
  type: string; // voucher type name as in Tally ("Payment", "Cash Payment", "Sales GST" ...)
  base: string; // the built-in type it comes from: Receipt / Payment / Contra / Journal / Sales / Purchase / Credit Note / Debit Note
  number: string;
  party?: string;
  narration?: string;
  ref?: string; // supplier's invoice number (purchase) / reference
  refDate?: string;
  lines: VoucherLine[];
  cancelled?: boolean;
  optional?: boolean;
  firstSeen?: string; // ISO time the desk first saw it (not set for the first full pull)
}

export interface Masters {
  company: { name: string; gstin?: string; state?: string; booksFrom?: string; dataPath?: string };
  groups: TallyGroup[];
  ledgers: TallyLedger[];
  at: string; // ISO time of the pull
}

/** The books for a period, as the checks use them. */
export interface Books {
  masters: Masters;
  vouchers: Voucher[]; // not cancelled, not optional
}

// ------------------------------------------------------------------ client settings (A-4)

export interface TdsSectionRule {
  code: "194C" | "194J" | "194A";
  label: string;
  newRef: string; // where it sits in the Income-tax Act 2025
  ledgers: string[]; // expense / interest ledgers that fall under it (empty = found by name)
  rateIndividual: number; // %
  rateOthers: number; // %
  single: number; // one bill above this -> TDS (0 = none)
  aggregate: number; // a year's total above this -> TDS
}

export interface AuditSettings {
  code: string; // the Desk client code, e.g. ADVANTAGE
  name: string;
  kind: "proprietorship" | "company" | "firm" | "other";
  gstin: string;
  tallyCompany: string; // the company name exactly as in Tally
  software: "tally" | "tally+marg";
  contacts: { name: string; phone?: string; email?: string; for?: string }[]; // the client's staff (mail goes to those with an email)
  partner?: string; // the other audit client in the same group (inter-company checks)
  checks: Record<string, boolean>; // area -> on/off ("cash", "bank", "sales", "purchase", "gst", "rcm", "tds", "ledgers", "intercompany")
  cashLimit: number; // 40A(3)
  cashReceiptLimit: number; // 269ST
  brsAgeDays: number;
  suspenseAgeDays: number;
  entryDelayDays: number;
  bankPairDays: number; // statement line vs Tally entry: within these days
  stuckDays: number; // "not done" this long -> 15-day report
  bigChange: number; // ledger balance change worth showing (Rs)
  rcmRate: number; // % on transport (GTA)
  transportLedgers: string[];
  declarations: string[]; // transporters with PAN + 194C(6) declaration on file (ledger names)
  tds: TdsSectionRule[];
  lastAuditCash?: { date: string; amount: number };
  staff?: { id: string; name: string; since: string } | null; // who visits (handover, section 3A)
  former?: { id: string; name: string; until: string }[]; // earlier staff: read-only until this day
  reviewer?: { id: string; name: string } | null;
  // The folder on the client's shared drive where their staff put the documents every day (bank statements, Marg
  // files ...), as the PCs see it, e.g. \\ACCOUNTS-PC\MVC Audit\Advantage. The agent reads it; nothing is set on the PCs.
  sharedFolder?: string;
  // Admin's own materiality figures by area (src/lib/audit/materiality.ts); the rest follow the books
  materiality?: Partial<Record<string, number>>;
  // expense ledgers under RCM (transport / rent / advocate ...) with the rate (src/lib/audit/gst.ts)
  rcmLedgers?: { ledger: string; kind: "transport" | "rent" | "advocate" | "security" | "other"; rate: number }[];
  // this company's ledger = the partner company's ledger (src/lib/audit/more.ts); empty = found by name and opening
  pairs?: { mine: string; theirs: string }[];
  // Marg vs Tally (src/lib/audit/marg.ts): a Marg bill may be entered in Tally up to this many days after its date
  // before it is a query (default 1: the accounts team enters the day's bills the next day)
  margGraceDays?: number;
  // Queries are kept only for vouchers / bills dated on or after this day (yyyy-mm-dd). The books before it were
  // pulled only to learn the software (and for balances): no queries are raised, shown, sent or reported for them.
  auditFrom?: string;
}

// ------------------------------------------------------------------ findings and issues

export type Area = "cash" | "bank" | "sales" | "purchase" | "gst" | "rcm" | "tds" | "ledgers" | "intercompany" | "parties" | "files" | "other";

export const AREAS: { id: Area; name: string }[] = [
  { id: "cash", name: "Cash book" },
  { id: "bank", name: "Bank" },
  { id: "sales", name: "Sales register" },
  { id: "purchase", name: "Purchase register & 2B" },
  { id: "gst", name: "GST (GSTR-1 / HSN / Marg)" },
  { id: "rcm", name: "RCM" },
  { id: "tds", name: "TDS" },
  { id: "ledgers", name: "BS / P&L ledgers" },
  { id: "intercompany", name: "Between the two companies" },
  { id: "parties", name: "Debtors & creditors" },
  { id: "files", name: "Files" },
  { id: "other", name: "Other" },
];

export type Severity = "high" | "medium" | "low";

/** One thing a check found. `key` stays the same every time the same problem is found again. */
export interface Finding {
  key: string;
  area: Area;
  check: string;
  severity: Severity;
  title: string;
  detail?: string;
  date?: string;
  voucher?: string;
  party?: string;
  amount?: number;
  period?: string; // yyyy-mm
}

export type IssueStatus = "open" | "not_done" | "done" | "closed";

export interface IssueEvent {
  at: string;
  by: string; // person's name, or "Desk" for the checks
  what: string; // "found", "done", "not done: <reason>", "reason OK", "reason not OK", "pushed", "reopened", "closed", "asked", "answer", "note", "moved to <name>"
  note?: string;
}

export interface Issue extends Finding {
  id: string;
  source: "check" | "visit" | "staff";
  status: IssueStatus;
  firstFound: string; // ISO
  lastFound: string; // ISO: last time a check still found it
  owner?: string; // staff member's id
  ownerName?: string;
  reason?: string; // the latest "not done" reason
  reasonVerdict?: "ok" | "not_ok" | null;
  notDoneSince?: string; // ISO
  pushed?: { at: string; by: string; note?: string; due?: string } | null;
  asked?: { at: string; whom: string; by: string }[]; // follow-up log (SOP: kisse kya puchha, kab puchha)
  answer?: { at: string; text: string; by: string } | null;
  events: IssueEvent[];
}

// ------------------------------------------------------------------ visits

export type VouchMark = "ok" | "problem";
export const VOUCH_PROBLEMS = [
  "No voucher",
  "Amount differs",
  "No signature / authorisation",
  "Wrong party",
  "Wrong expense / ledger",
  "Date differs",
  "Duplicate",
  "Other",
] as const;

export interface VouchLine {
  guid: string;
  date: string;
  number: string;
  type: string;
  side: "receipt" | "payment";
  party: string;
  ledger: string; // the other side
  amount: number;
  narration: string;
  flags: string[]; // checked first: "Cash over limit", "Duplicate?", ...
  mark?: VouchMark;
  problem?: string;
  note?: string;
  photo?: string; // R2 key
  by?: string;
  at?: string;
}

export interface VouchList {
  period: { from: string; to: string };
  cashLedger: string;
  made: string;
  lines: VouchLine[];
}

export const DENOMINATIONS = [2000, 500, 200, 100, 50, 20, 10, 5, 2, 1] as const;

export interface CashCount {
  id: string;
  at: string; // when counted
  cashLedger: string;
  counts: Record<string, number>; // denomination -> pieces ("coins" = loose coins in Rs)
  coins: number;
  total: number;
  books: number | null; // Tally's balance at that moment (null = not pulled yet)
  difference: number | null;
  present: string; // client staff present
  by: string;
  note?: string;
  photo?: string;
}

export interface Visit {
  id: string;
  date: string;
  by: string;
  byId: string;
  started: string;
  finished?: string;
  checked: string[]; // issue ids marked during the visit
  found: string[]; // issue ids added during the visit
  note?: string;
}
