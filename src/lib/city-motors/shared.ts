// City Motors: what the server and the pages share (no server code here).
// docs/CITY_MOTORS.md

// One line of a party ledger, as read from Tally
export type Entry = {
  d: string; // date, YYYY-MM-DD
  t: string; // voucher type as in Tally
  b: "sales" | "receipt" | "credit note" | "debit note" | "journal" | "payment" | "contra" | "purchase" | "other"; // its base type
  n: string; // voucher number
  p: string; // particulars: the ledger on the other side
  dr: number;
  cr: number;
  tx?: number; // taxable value of a bill
  r?: string; // narration
};

export type Ledger = { name: string; salesman: string; subGroup: string; opening: number; closing: number; entries: Entry[] };

// A branch's party ledgers, as the Tally PC last sent them
export type Snapshot = { readAt: string; from: string; to: string; missingGroups: string[]; ledgers: Ledger[] };

export type Branch = { id: string; label: string; name: string; groups: string[] };

export type Settings = {
  companies: Branch[];
  readFrom: string; // vouchers are read from this day
  syncTimes: string[]; // the Tally PC sends an update at these times (IST)
  hours: { from: string; to: string }; // office hours (IST): "Refresh now" works in them
  salesBasis: "gross" | "taxable"; // bill value with GST, or value before GST
};

// salesman id ("branch:group") -> "month:YYYY-MM" | "week:YYYY-MM-DD" (Monday) -> amounts
export type Targets = Record<string, Record<string, { sales?: number; recovery?: number } | undefined>>;

export type Ctx = { settings: Settings; snapshots: Record<string, Snapshot | null>; targets: Targets };

export const DEFAULT_SETTINGS: Settings = {
  companies: [
    { id: "govindpura", label: "Govindpura", name: "City Motors Govindpura 2023", groups: ["Amar", "Faizal", "Rohit", "Ziyab"] },
    { id: "gwalior", label: "Gwalior", name: "City Motors Gwalior", groups: ["AMIT", "JITENDRA", "MANOJ", "ROHIT"] },
  ],
  readFrom: "2025-04-01",
  syncTimes: ["11:30", "13:00", "16:00", "19:00"],
  hours: { from: "09:30", to: "20:30" },
  salesBasis: "gross",
};

export type BranchStatus = {
  id: string;
  label: string;
  name: string;
  readAt: string | null;
  ok: boolean | null;
  error: string | null;
  failedAt: string | null;
  missingGroups: string[];
};

export type CmStatus = {
  today: string;
  salesBasis: Settings["salesBasis"];
  syncTimes: string[];
  hours: Settings["hours"];
  branches: BranchStatus[];
  tallyPc: { connected: boolean; lastSeen: string | null; version: string | null; refreshRequested: boolean; refreshAskedAt: string | null };
};
