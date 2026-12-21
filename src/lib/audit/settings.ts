// Default client settings (plan A-4). Admin changes them per client on the desk's Settings tab.
import { DEFAULT_TDS } from "./tds";
import type { AuditSettings } from "./types";

/** The day the firm's internal audit starts: queries on vouchers / bills dated earlier are not raised or shown. */
export const DEFAULT_AUDIT_FROM = "2026-04-01";

export const CHECK_AREAS = ["cash", "bank", "sales", "purchase", "gst", "rcm", "tds", "ledgers", "intercompany"] as const;

export function defaultSettings(code: string, name: string): AuditSettings {
  return {
    code,
    name,
    kind: "other",
    gstin: "",
    tallyCompany: name,
    software: "tally",
    contacts: [],
    checks: Object.fromEntries(CHECK_AREAS.map((a) => [a, true])),
    cashLimit: 10000,
    cashReceiptLimit: 200000,
    brsAgeDays: 30,
    suspenseAgeDays: 30,
    entryDelayDays: 7,
    bankPairDays: 4,
    stuckDays: 14,
    bigChange: 100000,
    rcmRate: 5,
    margGraceDays: 1,
    auditFrom: DEFAULT_AUDIT_FROM,
    transportLedgers: [],
    declarations: [],
    tds: DEFAULT_TDS.map((t) => ({ ...t, ledgers: [] })),
    staff: null,
    reviewer: null,
  };
}

/** The two first clients, as in their SOP. Admin still checks the GSTIN, the Tally company names and the limits. */
export const SOP_CLIENTS: Partial<AuditSettings>[] = [
  { code: "ADVANTAGE", name: "Advantage Marketing", kind: "proprietorship", software: "tally+marg", partner: "RUDRA", contacts: [{ name: "Manish", phone: "+91 93299 19735", for: "Accounts office" }] },
  { code: "RUDRA", name: "Rudra Herbals Private Limited", kind: "company", software: "tally+marg", partner: "ADVANTAGE", contacts: [{ name: "Rashmi Sahoney", phone: "+91 93299 19735", for: "Accounts office" }] },
];

/** Fill in anything missing in stored settings (older files, new fields). */
export function withDefaults(s: Partial<AuditSettings> & { code: string; name: string }): AuditSettings {
  const d = defaultSettings(s.code, s.name);
  return { ...d, ...s, checks: { ...d.checks, ...(s.checks ?? {}) }, tds: s.tds?.length ? s.tds : d.tds };
}
