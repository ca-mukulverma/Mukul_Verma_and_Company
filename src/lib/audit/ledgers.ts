// Balance Sheet and P&L ledger review (SOP section 9; plan H-1 to H-3): each ledger in the right group, and what
// changed since the last audit's snapshot. The wrong-group check here is by name only; Claude's review (plan J-3)
// goes deeper from a file staff hand to Claude.
import { inr, normName, r2, Tree } from "./books";
import type { AuditSettings, Finding, Masters } from "./types";

export interface LedgerSnap {
  name: string;
  group: string;
  primary: string;
  nature: string;
  closing: number;
}

export interface Snapshot {
  date: string; // audit date
  at: string;
  ledgers: LedgerSnap[];
}

export function snapshot(m: Masters, date: string, balances?: Map<string, number>): Snapshot {
  const tree = new Tree(m);
  return {
    date,
    at: new Date().toISOString(),
    ledgers: m.ledgers.map((l) => ({
      name: l.name,
      group: l.parent,
      primary: tree.primary(l.name),
      nature: tree.nature(l.name),
      closing: r2(balances?.get(normName(l.name)) ?? l.closing ?? l.opening ?? 0),
    })),
  };
}

export interface SnapDiff {
  added: LedgerSnap[];
  removed: LedgerSnap[];
  moved: { name: string; from: string; to: string; closing: number }[];
  bigChange: { name: string; group: string; before: number; after: number }[];
}

export function diffSnapshots(prev: Snapshot | null, now: Snapshot, bigChange: number): SnapDiff {
  if (!prev) return { added: [], removed: [], moved: [], bigChange: [] };
  const p = new Map(prev.ledgers.map((l) => [normName(l.name), l]));
  const n = new Map(now.ledgers.map((l) => [normName(l.name), l]));
  const d: SnapDiff = { added: [], removed: [], moved: [], bigChange: [] };
  for (const [k, l] of n) {
    const o = p.get(k);
    if (!o) { d.added.push(l); continue; }
    if (normName(o.group) !== normName(l.group)) d.moved.push({ name: l.name, from: o.group, to: l.group, closing: l.closing });
    if (Math.abs(l.closing - o.closing) >= bigChange) d.bigChange.push({ name: l.name, group: l.group, before: o.closing, after: l.closing });
  }
  for (const [k, l] of p) if (!n.has(k)) d.removed.push(l);
  d.bigChange.sort((a, c) => Math.abs(c.after - c.before) - Math.abs(a.after - a.before));
  return d;
}

interface Hint { re: RegExp; bad: (nature: string, group: string) => boolean; why: string; kinds?: AuditSettings["kind"][] }

const HINTS: Hint[] = [
  { re: /deposit|security|earnest|emd\b/i, bad: (n) => n === "expense" || n === "income", why: "a deposit is an asset or liability, not an expense / income" },
  { re: /^(?!.*\b(interest|processing|insurance|charges?)\b).*(\bloan\b|advance to|advance from|\bodcc?\b|term loan)/i, bad: (n) => n === "expense" || n === "income", why: "a loan or advance belongs in the Balance Sheet" },
  { re: /drawing|personal|household|house hold|son|daughter|wife|school fee|lic\b|life insurance|income ?tax\b|advance tax/i, bad: (n) => n === "expense", why: "a personal payment of the proprietor is Drawings, not a business expense", kinds: ["proprietorship"] },
  { re: /income ?tax\b|advance tax|self assessment/i, bad: (n) => n === "expense", why: "income tax is not an expense in the P&L of the company (provision / tax expense below profit)", kinds: ["company"] },
  { re: /machine|vehicle|car\b|scooter|computer|laptop|furniture|building|plant|air ?condition|\bac\b|printer|mobile phone/i, bad: (n) => n === "expense", why: "looks like a fixed asset booked as an expense" },
  { re: /rent received|interest received|commission received|discount received|income/i, bad: (n) => n === "expense", why: "an income booked under expenses" },
  // not "5 IGST MEDICINE PURCHASES" (a purchase ledger by rate) nor "TDS INTEREST" (an expense)
  { re: /^(?!.*\b(interest|late fee|penalty)\b).*(\b(c|s|i)gst\b|\btds\b|\btcs\b|professional tax)/i, bad: (_n, g) => !/duties|tax|current liabilities|loans & advances|current assets|purchase|sales/i.test(g), why: "a tax ledger outside Duties & Taxes" },
  { re: /^(?!.*\b(interest|charges?|commission)\b).*(\bbank\b|a\/c no|\bsb\b|current a\/c)/i, bad: (n) => n === "expense" || n === "income", why: "a bank account outside Bank Accounts" },
  { re: /capital/i, bad: (n) => n === "expense" || n === "income", why: "capital belongs in Capital Account" },
];

export function wrongGroupFindings(m: Masters, s: AuditSettings, balances?: Map<string, number>): Finding[] {
  const tree = new Tree(m);
  const out: Finding[] = [];
  for (const l of m.ledgers) {
    const nature = tree.nature(l.name);
    for (const h of HINTS) {
      if (h.kinds && !h.kinds.includes(s.kind)) continue;
      if (!h.re.test(l.name)) continue;
      if (/charges|commission|fee|expense|exp\b|repair|maintenance|interest paid|interest on|premium|depreciation/i.test(l.name) && !/drawing|personal|household/i.test(l.name)) continue;
      if (!h.bad(nature, l.parent)) continue;
      const bal = balances?.get(normName(l.name)) ?? l.closing ?? 0;
      out.push({ key: `ledgers:group:${normName(l.name)}:${normName(l.parent)}`, area: "ledgers", check: "wrong_group", severity: Math.abs(bal) > 100000 ? "high" : "medium", title: "Ledger may be in the wrong group", detail: `${l.name} is under ${l.parent || "(no group)"}: ${h.why}. Balance ${inr(bal)}.`, party: l.name, amount: r2(bal) });
      break;
    }
  }
  return out;
}

export function diffFindings(d: SnapDiff, since: string): Finding[] {
  const out: Finding[] = [];
  for (const x of d.moved)
    out.push({ key: `ledgers:moved:${normName(x.name)}:${normName(x.to)}`, area: "ledgers", check: "ledger_moved", severity: "high", title: "Ledger moved to another group since the last audit", detail: `${x.name}: ${x.from} → ${x.to} (balance ${inr(x.closing)}). This changes the Balance Sheet / P&L: ask why.`, party: x.name, amount: x.closing });
  for (const x of d.added.filter((a) => Math.abs(a.closing) > 0))
    out.push({ key: `ledgers:new:${normName(x.name)}`, area: "ledgers", check: "ledger_new", severity: "low", title: "New ledger since the last audit", detail: `${x.name} under ${x.group} (balance ${inr(x.closing)}), not in the list of ${since}. Find out what it is for.`, party: x.name, amount: x.closing });
  for (const x of d.removed.filter((a) => Math.abs(a.closing) > 0))
    out.push({ key: `ledgers:removed:${normName(x.name)}`, area: "ledgers", check: "ledger_removed", severity: "medium", title: "Ledger with a balance is gone since the last audit", detail: `${x.name} (${x.group}) had ${inr(x.closing)} on ${since} and is no longer in the books (deleted or renamed).`, party: x.name, amount: x.closing });
  return out;
}
