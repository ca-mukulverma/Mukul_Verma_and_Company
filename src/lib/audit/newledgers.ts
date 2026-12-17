// New Ledgers (docs/AUDIT_DESK.md "New Ledgers"): every ledger created in the client's Tally since the desk started
// watching (or since the last ledger snapshot), under any group, so staff decide for each whether GST, RCM and TDS
// apply. The register keeps when each ledger was first seen and staff's marks. Pure: server.ts loads and saves it.
import { normName, Tree } from "./books";
import type { Masters } from "./types";

export type Mark = "yes" | "no" | "check" | "";

export interface KnownLedger {
  name: string;
  group: string;
  first: string; // ISO time first seen; "baseline" = already there when the register began
  gst?: Mark;
  rcm?: Mark;
  tds?: string; // "" / "no" / a section (194C, 194J, 194I, 194H, 194A, 194Q, other)
  note?: string;
  by?: string;
  at?: string;
}

export interface LedgerRegister { since: string; ledgers: Record<string, KnownLedger> }

/**
 * Bring the register up to date with the masters just pulled. The first time, the ledgers of the last snapshot (or,
 * with none, every ledger there now) are the baseline; any ledger in Tally but not in that snapshot is new.
 */
export function updateRegister(reg: LedgerRegister | null, m: Masters, baseline: string[] | null, now = new Date().toISOString()): LedgerRegister {
  if (!reg) {
    const base = new Set((baseline ?? m.ledgers.map((l) => l.name)).map(normName));
    const ledgers: Record<string, KnownLedger> = {};
    for (const l of m.ledgers) ledgers[normName(l.name)] = { name: l.name, group: l.parent, first: base.has(normName(l.name)) ? "baseline" : now };
    return { since: now, ledgers };
  }
  const next: LedgerRegister = { since: reg.since, ledgers: { ...reg.ledgers } };
  for (const l of m.ledgers) {
    const k = normName(l.name);
    const cur = next.ledgers[k];
    next.ledgers[k] = cur ? { ...cur, name: l.name, group: l.parent } : { name: l.name, group: l.parent, first: now };
  }
  return next;
}

export interface NewLedgerRow extends KnownLedger {
  primary: string;
  nature: string;
  gstin: string;
  pan: string;
  closing: number; // debit +, credit -
  hint: { gst: string; rcm: string; tds: string };
  gone: boolean; // no longer in Tally (deleted or renamed)
}

const TDS_HINT: [RegExp, string][] = [
  [/\brent\b|godown|premises/i, "194I (rent)"],
  [/commission|brokerage/i, "194H (commission)"],
  [/professional|consult|legal|advocate|audit fee|technical|retainer|ca fee/i, "194J (professional / technical)"],
  [/freight|transport|cartage|carriage|contract|job ?work|labour/i, "194C (contractor)"],
  [/interest/i, "194A (interest)"],
  [/salary|wages|bonus/i, "192 (salary)"],
];

/** What the ledger's name and group suggest; staff decide. */
export function hints(tree: Tree, name: string, gstin: string): NewLedgerRow["hint"] {
  const nature = tree.nature(name);
  const party = tree.isParty(name);
  const gst = tree.isSales(name) || tree.isPurchase(name)
    ? "Sales / purchase ledger: set its GST rate and type in Tally"
    : party ? (gstin ? `Registered party (${gstin})` : "Party without GSTIN: unregistered, or GSTIN missing in Tally")
    : nature === "expense" ? "Expense: input tax if the supplier charges GST" : nature === "income" ? "Income: GST on it?" : "";
  const n = name.toLowerCase();
  const rcm = nature !== "expense" ? "" : /transport|freight|cartage|carriage|gta|courier/.test(n) ? "Transport (GTA): RCM 5% unless the transporter charges GST" : /\brent\b|godown/.test(n) ? "Rent: RCM 18% if the landlord is unregistered" : /advocate|legal|lawyer/.test(n) ? "Advocate / legal: RCM 18%" : /security guard|security service/.test(n) ? "Security services: RCM 18%" : "";
  const tds = nature === "expense" || nature === "" ? TDS_HINT.find(([re]) => re.test(name))?.[1] ?? "" : "";
  return { gst, rcm, tds };
}

export function newLedgerRows(reg: LedgerRegister, m: Masters, balances?: Map<string, number>): NewLedgerRow[] {
  const tree = new Tree(m);
  const live = new Map(m.ledgers.map((l) => [normName(l.name), l]));
  const out: NewLedgerRow[] = [];
  for (const [k, x] of Object.entries(reg.ledgers)) {
    if (x.first === "baseline") continue;
    const l = live.get(k);
    const gstin = (l?.gstin ?? "").toUpperCase();
    out.push({
      ...x,
      primary: l ? tree.primary(l.name) : "",
      nature: l ? tree.nature(l.name) : "",
      gstin,
      pan: (l?.pan || (gstin ? gstin.slice(2, 12) : "")).toUpperCase(),
      closing: Math.round((balances?.get(k) ?? l?.closing ?? l?.opening ?? 0) * 100) / 100,
      hint: l ? hints(tree, l.name, gstin) : { gst: "", rcm: "", tds: "" },
      gone: !l,
    });
  }
  return out.sort((a, b) => b.first.localeCompare(a.first) || a.name.localeCompare(b.name));
}
