// Materiality (docs/AUDIT_DESK.md "Materiality"): suggested from the books every time, Admin can set any figure for
// any area in Settings; a figure Admin set stays, the rest follow the books.
import { booksFor, fyOf, r2, Tree } from "./books";
import type { AuditSettings, Books } from "./types";

export const MAT_AREAS = [
  { id: "single", name: "A single entry worth looking at" },
  { id: "ledger", name: "A ledger's movement worth reviewing" },
  { id: "cash", name: "Cash entries" },
  { id: "bank", name: "Bank entries / BRS items" },
  { id: "expenses", name: "Expense heads (change on last period)" },
  { id: "debtors", name: "Debtor balances to follow up" },
  { id: "creditors", name: "Creditor balances to follow up" },
  { id: "gst", name: "GST differences" },
  { id: "journals", name: "Journal entries" },
  { id: "claude", name: "Entries sent for Claude's review" },
] as const;
export type MatArea = (typeof MAT_AREAS)[number]["id"];

export interface Materiality {
  basis: string; // how turnover was taken
  turnover: number;
  overall: number;
  performance: number;
  trivial: number;
  areas: { id: MatArea; name: string; suggested: number; set: number | null; used: number }[];
}

const round = (x: number, to: number) => Math.max(to, Math.round(x / to) * to);

/** Sales of the last full year in the books, else this year's so far made up to twelve months. */
export function turnoverOf(b: Books, today: string): { turnover: number; basis: string } {
  const tree = new Tree(b.masters);
  const sales = (from: string, to: string) => {
    let t = 0;
    for (const v of booksFor(b, from, to)) for (const l of v.lines) if (tree.isSales(l.ledger)) t -= l.amount;
    return t;
  };
  const fy = fyOf(today);
  const last = fyOf(`${Number(fy.from.slice(0, 4)) - 1}-06-01`);
  const lastSales = sales(last.from, last.to);
  if (lastSales > 0 && b.vouchers.some((v) => v.date <= last.from.replace(/-01$/, "-30"))) return { turnover: r2(lastSales), basis: `sales of FY ${last.label}` };
  const months = Math.max(1, (Number(today.slice(0, 4)) - Number(fy.from.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - 3);
  return { turnover: r2((sales(fy.from, today) * 12) / months), basis: `FY ${fy.label} so far, made up to 12 months` };
}

export function materiality(b: Books, s: AuditSettings, today: string): Materiality {
  const { turnover, basis } = turnoverOf(b, today);
  const overall = round(turnover * 0.005, 1000);
  const performance = round(overall * 0.75, 1000);
  const trivial = round(overall * 0.05, 500);
  const suggested: Record<MatArea, number> = {
    single: trivial,
    ledger: performance,
    cash: Math.min(trivial, s.cashLimit || trivial),
    bank: trivial,
    expenses: round(performance / 2, 1000),
    debtors: trivial,
    creditors: trivial,
    gst: Math.min(round(trivial / 5, 100), 5000),
    journals: trivial,
    claude: trivial,
  };
  const set = s.materiality ?? {};
  return {
    basis, turnover, overall, performance, trivial,
    areas: MAT_AREAS.map((a) => ({ id: a.id, name: a.name, suggested: suggested[a.id], set: set[a.id] ?? null, used: set[a.id] ?? suggested[a.id] })),
  };
}

export const matUsed = (m: Materiality, id: MatArea) => m.areas.find((a) => a.id === id)?.used ?? m.trivial;
