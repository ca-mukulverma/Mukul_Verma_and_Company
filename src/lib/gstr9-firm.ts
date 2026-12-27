import { round2, totalTax, type Heads } from "@/lib/gst-read/types";
import { gstState } from "@/lib/gst-states";
import type { PanTurnover } from "@/lib/gstr9-pan";
import { REASON_TABLES, tables9c, type Col9c, type R9cState, type ReasonTable, type Result9c, type Table9c, type Values9c } from "@/lib/gstr9c";

// GSTR-9C of the whole firm (docs/GSTR9.md §9): the 9C figures of each GSTIN
// of the PAN side by side with their total, and the total tied to the
// audited accounts, which are one for the firm. A working: the portal takes
// one GSTR-9C for each GSTIN, its turnover derived from those accounts.

export interface FirmGstin {
  booksIn: boolean;
  final: boolean;
  final9c: boolean;
  values: Record<string, Values9c>;
  reasons: NonNullable<R9cState["reasons"]>;
  labels: Record<string, string>;
  act: string | null;
  audited: number | null;
  // Supplies to and from the firm's other GSTINs in its books (null: not
  // known, the books are not filled from Tally since this was added)
  branch: { sales: Heads; itc: Heads } | null;
}

export interface FirmMember {
  gstin: string;
  state: string;
  jobId: string;
  firm: FirmGstin;
}

export interface FirmStatement {
  members: FirmMember[];
  // GSTINs of the firm with no GSTR-9 here: not in the totals
  notStarted: string[];
  tables: Table9c[];
  total: Map<string, Result9c>;
  // The books' turnover of all GSTINs, less supplies between them, is the
  // firm's turnover as its audited accounts have it
  turnover: number;
  branchSales: number;
  outside: number;
  audited: number | null;
  difference: number | null;
  // Tax charged between the GSTINs, and the ITC the others took of it
  branchTax: number;
  branchItc: number;
  problems: string[];
}

export function firmStatement(pan: Pick<PanTurnover, "list">): FirmStatement {
  const members = pan.list
    .filter((x) => x.firm && x.jobId)
    .map((x) => ({ gstin: x.gstin, state: gstState(x.gstin) ?? x.gstin, jobId: x.jobId!, firm: x.firm! }))
    .sort((a, b) => a.gstin.localeCompare(b.gstin));
  const notStarted = pan.list.filter((x) => !x.firm).map((x) => x.gstin);
  const tables = tables9c();
  const total = new Map<string, Result9c>();
  for (const r of tables.flatMap((t) => t.rows)) {
    const value: Values9c = {};
    for (const c of r.cols as Col9c[]) value[c] = round2(members.reduce((s, m) => s + (m.firm.values[r.code]?.[c] ?? 0), 0));
    total.set(r.code, { auto: value, value, changed: [] });
  }
  const sum = (pick: (f: FirmGstin) => number) => round2(members.reduce((s, m) => s + pick(m.firm), 0));
  const turnover = total.get("5A")?.value.amount ?? 0;
  const branchSales = sum((f) => f.branch?.sales.taxable ?? 0);
  const outside = round2(turnover - branchSales);
  const audited = members.find((m) => m.firm.audited != null)?.firm.audited ?? null;
  const branchTax = sum((f) => (f.branch ? totalTax(f.branch.sales) : 0));
  const branchItc = sum((f) => (f.branch ? totalTax(f.branch.itc) : 0));
  const problems: string[] = [];
  const list = (x: FirmMember[]) => x.map((m) => m.state).join(", ");
  const noBooks = members.filter((m) => !m.firm.booksIn);
  const noBranch = members.filter((m) => m.firm.booksIn && !m.firm.branch);
  if (notStarted.length) problems.push(`No GSTR-9 started for ${notStarted.join(", ")}: not in these totals`);
  if (noBooks.length) problems.push(`The books are not in yet for ${list(noBooks)}`);
  if (noBranch.length) problems.push(`Supplies between the firm's GSTINs are not known for ${list(noBranch)}: fill its books from Tally (again)`);
  if (members.length > 1 && !noBooks.length && !noBranch.length && Math.abs(branchTax - branchItc) >= 1) {
    problems.push(`Tax charged between the GSTINs and the ITC taken of it differ by Rs. ${Math.abs(round2(branchTax - branchItc)).toFixed(2)} (${branchTax > branchItc ? "ITC is less" : "ITC is more"}): a branch bill is entered on one side only, or in another year`);
  }
  return { members, notStarted, tables, total, turnover, branchSales, outside, audited, difference: audited == null ? null : round2(audited - outside), branchTax, branchItc, problems };
}

// The reasons of every GSTIN, each with its state, for the firm's PDF
export function firmReasons(s: FirmStatement): R9cState {
  const reasons: Partial<Record<ReasonTable, string[]>> = {};
  for (const no of REASON_TABLES) reasons[no] = s.members.flatMap((m) => (m.firm.reasons[no] ?? []).filter((x) => x.trim()).map((x) => `${m.state}: ${x}`));
  const labels: Record<string, string> = {};
  for (const m of s.members) for (const [code, text] of Object.entries(m.firm.labels)) if (text.trim()) labels[code] = labels[code] ? `${labels[code]}; ${m.state}: ${text}` : `${m.state}: ${text}`;
  return { reasons, labels, act: s.members.find((m) => m.firm.act)?.firm.act ?? undefined };
}
