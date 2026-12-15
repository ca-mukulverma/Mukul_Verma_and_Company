// TDS working (SOP section 8; plan G-2) and RCM on transport (SOP section 7; plan G-1).
// Sections, rates and limits come from the client settings (from FY 2026-27 under the Income-tax Act 2025:
// the old section names are kept next to the new place, because ledgers and staff still use them).
import { booksFor, fyOf, inr, invKey, month, nextMonth, normName, partyOf, r2, sameLedger, taxHead, Tree } from "./books";
import type { B2bDoc } from "./gstr2b";
import type { AuditSettings, Books, Finding, TdsSectionRule, Voucher } from "./types";

export const DEFAULT_TDS: TdsSectionRule[] = [
  { code: "194C", label: "Contractors / transport", newRef: "Income-tax Act 2025, s.393 (payment to contractors)", ledgers: [], rateIndividual: 1, rateOthers: 2, single: 30000, aggregate: 100000 },
  { code: "194J", label: "Professional / technical fees", newRef: "Income-tax Act 2025, s.393 (fees for professional or technical services)", ledgers: [], rateIndividual: 10, rateOthers: 10, single: 50000, aggregate: 50000 },
  { code: "194A", label: "Interest (other than on securities), e.g. NBFC", newRef: "Income-tax Act 2025, s.393 (interest other than on securities)", ledgers: [], rateIndividual: 10, rateOthers: 10, single: 0, aggregate: 10000 },
];

const BY_NAME: Record<TdsSectionRule["code"], RegExp> = {
  "194C": /freight|transport|cartage|carriage|loading|labour contract|job ?work|contract/i,
  "194J": /professional|consult|legal|audit fee|technical|retainer|advocate|ca fee/i,
  "194A": /interest/i,
};

/** The section a ledger falls under, from the settings list, else from its name. */
export function sectionOf(ledger: string, rules: TdsSectionRule[], tree: Tree): TdsSectionRule | null {
  for (const r of rules) if (r.ledgers.some((l) => sameLedger(l, ledger))) return r;
  if (!tree.isExpense(ledger)) return null;
  for (const r of rules) if (!r.ledgers.length && BY_NAME[r.code].test(ledger)) return r;
  return null;
}

export interface TdsRow {
  month: string;
  date: string;
  voucher: string;
  guid: string;
  party: string;
  pan: string;
  section: TdsSectionRule["code"];
  amount: number; // expense amount (GST excluded: only the expense line)
  rate: number;
  due: number; // TDS that should be deducted on this bill
  deducted: number; // TDS found on the voucher (or a journal for the party within the month)
  reason?: string; // why no TDS is due (under the limit, transporter declaration ...)
}

const panKind = (pan: string) => pan.charAt(3).toUpperCase(); // P individual, H HUF, C company, F firm ...

export function tdsWorking(b: Books, s: AuditSettings, from: string, to: string, declarations: Set<string> = new Set()): TdsRow[] {
  const tree = new Tree(b.masters);
  const fy = fyOf(from);
  const rows: TdsRow[] = [];
  const totals = new Map<string, number>(); // section|party -> year to date
  const crossed = new Set<string>();
  const vouchers = booksFor(b, fy.from, to).sort((a, c) => a.date.localeCompare(c.date));
  for (const v of vouchers) {
    const party = partyOf(tree, v);
    const tdsOn = v.lines.filter((l) => taxHead(tree, l.ledger) === "tds" && l.amount < 0).reduce((t, l) => t - l.amount, 0);
    for (const ln of v.lines) {
      if (ln.amount <= 0) continue; // the expense is a debit
      const rule = sectionOf(ln.ledger, s.tds, tree);
      if (!rule) continue;
      const who = party || ln.ledger;
      const L = tree.ledger(who);
      const pan = (L?.pan || (L?.gstin ? L.gstin.slice(2, 12) : "")).toUpperCase();
      const k = rule.code + "|" + normName(who);
      const ytd = (totals.get(k) ?? 0) + ln.amount;
      totals.set(k, ytd);
      if (v.date < from) { if (ytd > rule.aggregate) crossed.add(k); continue; }
      let rate = ["P", "H"].includes(panKind(pan)) ? rule.rateIndividual : rule.rateOthers;
      let reason: string | undefined;
      let base = 0;
      if (rule.code === "194C" && declarations.has(normName(who)) && pan) reason = "Transporter declaration with PAN (194C(6)): no TDS";
      else if (rule.single && ln.amount > rule.single) base = ln.amount;
      else if (ytd > rule.aggregate) base = crossed.has(k) ? ln.amount : ytd; // the bill that crosses the limit takes the year's total so far
      else reason = `Under the limit (bill ${inr(ln.amount)}, year so far ${inr(ytd)})`;
      if (base && ytd > rule.aggregate) crossed.add(k);
      if (base && !pan) {
        rate = Math.max(rate, 20); // 206AA: no PAN
        reason = "No PAN in the ledger: 20% applies (206AA)";
      }
      rows.push({
        month: month(v.date), date: v.date, voucher: v.number, guid: v.guid, party: who, pan, section: rule.code, amount: r2(ln.amount),
        rate, due: r2((base * rate) / 100), deducted: r2(tdsOn), reason,
      });
    }
  }
  return rows;
}

export interface TdsMonth {
  month: string;
  section: string;
  due: number;
  deducted: number;
  paid: number;
  paidOn: string | null;
  dueDate: string;
}

/** Deducted per month vs paid by the 7th of the next month (30 April for March). Payment = TDS ledger debited by bank / cash. */
export function tdsDeposits(b: Books, rows: TdsRow[], to: string): TdsMonth[] {
  const tree = new Tree(b.masters);
  const pays: { date: string; amount: number }[] = [];
  for (const v of b.vouchers) {
    if (v.cancelled || v.optional) continue;
    const bankOut = v.lines.some((l) => (tree.isBank(l.ledger) || tree.isCash(l.ledger)) && l.amount < 0);
    if (!bankOut) continue;
    for (const l of v.lines) if (l.amount > 0 && taxHead(tree, l.ledger) === "tds") pays.push({ date: v.date, amount: l.amount });
  }
  pays.sort((a, c) => a.date.localeCompare(c.date));
  const byMonth = new Map<string, TdsMonth>();
  for (const r of rows) {
    const m = byMonth.get(r.month) ?? { month: r.month, section: "", due: 0, deducted: 0, paid: 0, paidOn: null, dueDate: r.month.endsWith("-03") ? `${r.month.slice(0, 4)}-04-30` : `${nextMonth(r.month)}-07` };
    m.due = r2(m.due + r.due);
    byMonth.set(r.month, m);
  }
  // deducted per month: every TDS credit (from the vouchers of that month)
  for (const v of b.vouchers) {
    if (v.cancelled || v.optional) continue;
    const m = byMonth.get(month(v.date));
    if (!m) continue;
    for (const l of v.lines) if (l.amount < 0 && taxHead(tree, l.ledger) === "tds") m.deducted = r2(m.deducted - l.amount);
  }
  // payments: first in, first out against the months in order
  const months = [...byMonth.values()].sort((a, c) => a.month.localeCompare(c.month));
  let pi = 0, carry = 0;
  for (const m of months) {
    let need = m.deducted;
    while (need > 0.5 && pi < pays.length) {
      const p = pays[pi];
      if (p.date < `${m.month}-01`) { pi++; continue; }
      const avail = p.amount - carry;
      const use = Math.min(avail, need);
      need -= use;
      m.paid = r2(m.paid + use);
      m.paidOn = p.date;
      if (use >= avail - 0.005) { pi++; carry = 0; } else carry += use;
    }
    if (m.dueDate > to && !m.paid) m.paidOn = null;
  }
  return months;
}

export function tdsFindings(rows: TdsRow[], months: TdsMonth[], today: string): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) {
    if (r.due > 1 && r.deducted < r.due - 1)
      out.push({ key: `tds:short:${r.guid}:${r.section}`, area: "tds", check: "tds_short", severity: "high", title: r.deducted ? `TDS short deducted (${r.section})` : `TDS not deducted (${r.section})`, detail: `${r.party}${r.pan ? " (" + r.pan + ")" : ""}: ${inr(r.amount)} on ${r.date}, voucher ${r.voucher}. Due ${inr(r.due)} at ${r.rate}%, deducted ${inr(r.deducted)}.`, date: r.date, voucher: r.voucher, party: r.party, amount: r2(r.due - r.deducted), period: r.month });
    if (r.reason?.startsWith("No PAN") && r.due > 0)
      out.push({ key: `tds:nopan:${normName(r.party)}`, area: "tds", check: "tds_no_pan", severity: "medium", title: "PAN missing for a party liable to TDS", detail: `${r.party}: add the PAN in the Tally ledger. Without PAN, TDS is 20%.`, party: r.party, period: r.month });
  }
  for (const m of months) {
    if (m.deducted > 1 && m.paid < m.deducted - 1 && m.dueDate < today)
      out.push({ key: `tds:unpaid:${m.month}`, area: "tds", check: "tds_unpaid", severity: "high", title: `TDS of ${m.month} not fully deposited`, detail: `Deducted ${inr(m.deducted)}, deposited ${inr(m.paid)}. Due by ${m.dueDate}.`, amount: r2(m.deducted - m.paid), period: m.month });
    else if (m.paidOn && m.paidOn > m.dueDate)
      out.push({ key: `tds:late:${m.month}`, area: "tds", check: "tds_late", severity: "medium", title: `TDS of ${m.month} deposited late`, detail: `Due ${m.dueDate}, deposited ${m.paidOn}: interest under the Act is payable.`, amount: m.paid, period: m.month });
  }
  return out;
}

// ------------------------------------------------------------------ RCM on transport

export interface RcmRow {
  month: string;
  date: string;
  voucher: string;
  guid: string;
  party: string;
  gstin: string;
  billNo: string;
  amount: number;
  in2b: boolean; // forward charge bill in 2B: already paid, only noted
  rcm: number; // RCM due when not in 2B
}

export function isTransport(ledger: string, s: AuditSettings, tree: Tree) {
  if (s.transportLedgers.length) return s.transportLedgers.some((l) => sameLedger(l, ledger));
  return tree.isExpense(ledger) && /freight|transport|cartage|carriage/i.test(ledger);
}

export function rcmWorking(b: Books, s: AuditSettings, from: string, to: string, docs: B2bDoc[]): RcmRow[] {
  const tree = new Tree(b.masters);
  const rows: RcmRow[] = [];
  for (const v of booksFor(b, from, to)) {
    const lines = v.lines.filter((l) => l.amount > 0 && isTransport(l.ledger, s, tree));
    if (!lines.length) continue;
    const party = partyOf(tree, v);
    const L = party ? tree.ledger(party) : undefined;
    const gstin = (L?.gstin ?? "").toUpperCase();
    const amount = lines.reduce((t, l) => t + l.amount, 0);
    const billNo = v.ref || v.number;
    const in2b = !!gstin && docs.some((d) => d.gstin === gstin && !d.rcm && (invKey(d.invNo) === invKey(billNo) || Math.abs(d.taxable - amount) <= 1));
    rows.push({ month: month(v.date), date: v.date, voucher: v.number, guid: v.guid, party: party || lines[0].ledger, gstin, billNo, amount: r2(amount), in2b, rcm: in2b ? 0 : r2((amount * s.rcmRate) / 100) });
  }
  return rows;
}

/** RCM booked per month: credits to ledgers named RCM / reverse charge. */
export function rcmBooked(b: Books, ym: string, tree = new Tree(b.masters)) {
  let t = 0;
  for (const v of b.vouchers as Voucher[]) {
    if (v.cancelled || v.optional || month(v.date) !== ym) continue;
    for (const l of v.lines) if (l.amount < 0 && taxHead(tree, l.ledger) === "rcm") t -= l.amount;
  }
  return r2(t);
}

export function rcmFindings(b: Books, rows: RcmRow[]): Finding[] {
  const out: Finding[] = [];
  const tree = new Tree(b.masters);
  const months = [...new Set(rows.map((r) => r.month))].sort();
  for (const m of months) {
    const due = r2(rows.filter((r) => r.month === m).reduce((t, r) => t + r.rcm, 0));
    const booked = rcmBooked(b, m, tree);
    if (due > 1 && booked < due - 1)
      out.push({ key: `rcm:short:${m}`, area: "rcm", check: "rcm_short", severity: "high", title: `RCM on transport of ${m} not booked in full`, detail: `RCM worked ${inr(due)} on ${rows.filter((r) => r.month === m && r.rcm).length} bills not in 2B; booked in Tally ${inr(booked)}.`, amount: r2(due - booked), period: m });
  }
  return out;
}
