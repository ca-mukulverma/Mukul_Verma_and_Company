// Bank (SOP section 4; plan D-1 to D-5): is every statement line in Tally, once, on time; the BRS from the data;
// how old the open BRS items are; and whether suspense is going down or up.
import { balanceOn, booksFor, days, inr, month, monthEnd, monthsBetween, near, normName, r2, sameLedger, toYmd, num, Tree } from "./books";
import type { AuditSettings, Books, Finding, Voucher } from "./types";

export interface StatementLine {
  date: string;
  narration: string;
  ref: string;
  amount: number; // + money in (deposit), - money out (withdrawal)
  balance: number | null;
}

// ------------------------------------------------------------------ reading a statement (Excel / CSV rows)

const HEAD = {
  date: /^(txn |tran(saction)? |value )?date$|^date$|^txn date|^tran date|^transaction date|^posting date/i,
  narration: /narration|description|particulars|remarks|details/i,
  ref: /chq|cheque|ref/i,
  debit: /withdrawal|debit|^dr\b|paid out/i,
  credit: /deposit|credit|^cr\b|paid in/i,
  amount: /^amount|txn amount|transaction amount/i,
  drcr: /^(dr ?\/ ?cr|cr ?\/ ?dr|type)$/i,
  balance: /balance/i,
};

/** Rows of a bank statement sheet (as exceljs / CSV gives them) -> lines. Finds the header row by itself. */
export function readStatement(rows: unknown[][]): { lines: StatementLine[]; problem?: string } {
  const cell = (v: unknown) => String(v ?? "").trim();
  let hi = -1;
  const col: Partial<Record<keyof typeof HEAD, number>> = {};
  for (let i = 0; i < Math.min(rows.length, 40) && hi < 0; i++) {
    const r = rows[i].map(cell);
    const found: typeof col = {};
    r.forEach((c, j) => {
      for (const k of Object.keys(HEAD) as (keyof typeof HEAD)[]) {
        if (found[k] === undefined && c && HEAD[k].test(c)) {
          if (k === "date" && /value/i.test(c) && found.date !== undefined) continue;
          found[k] = j;
          break;
        }
      }
    });
    if (found.date !== undefined && (found.debit !== undefined || found.credit !== undefined || found.amount !== undefined)) {
      hi = i;
      Object.assign(col, found);
    }
  }
  if (hi < 0) return { lines: [], problem: "No header row with Date and Withdrawal/Deposit (or Amount) columns was found." };
  const lines: StatementLine[] = [];
  for (const r of rows.slice(hi + 1)) {
    const date = toYmd(r[col.date!]);
    if (!date) continue;
    let amount = 0;
    if (col.debit !== undefined || col.credit !== undefined) {
      const dr = Math.abs(num(col.debit !== undefined ? r[col.debit] : 0));
      const cr = Math.abs(num(col.credit !== undefined ? r[col.credit] : 0));
      amount = cr - dr;
    } else {
      const a = num(r[col.amount!]);
      const t = col.drcr !== undefined ? cell(r[col.drcr]).toUpperCase() : "";
      amount = t.startsWith("D") ? -Math.abs(a) : t.startsWith("C") ? Math.abs(a) : a;
    }
    if (!amount) continue;
    lines.push({
      date,
      narration: col.narration !== undefined ? cell(r[col.narration]) : "",
      ref: col.ref !== undefined ? cell(r[col.ref]) : "",
      amount: r2(amount),
      balance: col.balance !== undefined && cell(r[col.balance]) ? num(r[col.balance]) : null,
    });
  }
  return { lines };
}

// ------------------------------------------------------------------ statement vs Tally

export interface BookLine {
  guid: string;
  date: string;
  number: string;
  type: string;
  amount: number; // + into the bank, - out
  other: string;
  narration: string;
  firstSeen?: string;
}

export function bookLines(b: Books, ledger: string, from: string, to: string): BookLine[] {
  const out: BookLine[] = [];
  for (const v of booksFor(b, from, to)) {
    for (const ln of v.lines) {
      if (!sameLedger(ln.ledger, ledger) || !ln.amount) continue;
      const other = v.lines.filter((o) => o !== ln && Math.sign(o.amount) === -Math.sign(ln.amount)).sort((a, c) => Math.abs(c.amount) - Math.abs(a.amount))[0]?.ledger ?? "";
      out.push({ guid: v.guid, date: v.date, number: v.number, type: v.type, amount: r2(ln.amount), other, narration: v.narration ?? "", firstSeen: v.firstSeen });
    }
  }
  return out;
}

export interface BankMatch {
  paired: { st: StatementLine; bk: BookLine; gap: number }[];
  notInBooks: StatementLine[]; // on the statement, not in Tally
  notInBank: BookLine[]; // in Tally, not on the statement: the BRS items
  twice: { st: StatementLine; bk: BookLine[] }[]; // one statement line, two or more Tally entries
}

/** One-to-one pairing by amount and direction within `window` days, nearest date first. */
export function matchBank(st: StatementLine[], bk: BookLine[], window = 4): BankMatch {
  const left = [...bk];
  const paired: BankMatch["paired"] = [];
  const notInBooks: StatementLine[] = [];
  const order = [...st].sort((a, c) => a.date.localeCompare(c.date));
  for (const s of order) {
    let best = -1, gap = 1e9;
    left.forEach((b, i) => {
      if (!near(b.amount, s.amount, 0.01)) return;
      const g = Math.abs(days(s.date, b.date));
      if (g <= window && g < gap) { best = i; gap = g; }
    });
    if (best < 0) { notInBooks.push(s); continue; }
    paired.push({ st: s, bk: left[best], gap: days(s.date, left[best].date) });
    left.splice(best, 1);
  }
  // left-over Tally lines with the same amount and nearly the same date as a paired one: probably entered twice
  const twice: BankMatch["twice"] = [];
  const notInBank: BookLine[] = [];
  for (const b of left) {
    const p = paired.find((x) => near(x.bk.amount, b.amount, 0.01) && Math.abs(days(x.bk.date, b.date)) <= window && x.bk.guid !== b.guid);
    if (p) {
      const t = twice.find((x) => x.st === p.st);
      if (t) t.bk.push(b); else twice.push({ st: p.st, bk: [p.bk, b] });
    } else notInBank.push(b);
  }
  return { paired, notInBooks, notInBank, twice };
}

export interface Brs {
  ledger: string;
  date: string;
  books: number; // Tally balance (debit + = money in the bank as per books)
  bank: number | null; // statement balance on that day
  issuedNotCleared: BookLine[]; // payments in Tally not yet on the statement
  depositedNotCredited: BookLine[]; // receipts in Tally not yet on the statement
  notInBooks: StatementLine[];
  worked: number | null; // books - issued + deposited ... worked back to the bank balance
  difference: number | null; // worked - bank: should be 0
}

export function brs(b: Books, ledger: string, st: StatementLine[], date: string, m: BankMatch, tree?: Tree): Brs {
  const books = balanceOn(b, ledger, date, tree);
  const onDay = [...st].filter((s) => s.date <= date && s.balance !== null).sort((a, c) => a.date.localeCompare(c.date)).pop();
  const bank = onDay ? onDay.balance! : null;
  const issued = m.notInBank.filter((x) => x.amount < 0 && x.date <= date);
  const deposited = m.notInBank.filter((x) => x.amount > 0 && x.date <= date);
  const nib = m.notInBooks.filter((x) => x.date <= date);
  // Bank = Books - (receipts in books not in bank) + (payments in books not in bank) + (bank lines not in books)
  const worked = r2(books - deposited.reduce((t, x) => t + x.amount, 0) - issued.reduce((t, x) => t + x.amount, 0) + nib.reduce((t, x) => t + x.amount, 0));
  return { ledger, date, books, bank, issuedNotCleared: issued, depositedNotCredited: deposited, notInBooks: nib, worked, difference: bank === null ? null : r2(worked - bank) };
}

export function bankFindings(ledger: string, m: BankMatch, r: Brs | null, s: AuditSettings, today: string, tree: Tree): Finding[] {
  const out: Finding[] = [];
  for (const x of m.notInBooks)
    out.push({ key: `bank:notinbooks:${ledger}:${x.date}:${x.amount}:${x.ref || x.narration.slice(0, 20)}`, area: "bank", check: "bank_not_in_books", severity: "high", title: "Bank entry not in Tally", detail: `${ledger}: ${x.date} ${x.amount > 0 ? "deposit" : "withdrawal"} ${inr(Math.abs(x.amount))} - ${x.narration}`, date: x.date, amount: x.amount, period: month(x.date) });
  for (const t of m.twice)
    out.push({ key: `bank:twice:${ledger}:${t.bk.map((b) => b.guid).sort().join(",")}`, area: "bank", check: "bank_twice", severity: "high", title: "One bank entry is in Tally more than once", detail: `${ledger}: statement ${t.st.date} ${inr(t.st.amount)} - Tally vouchers ${t.bk.map((b) => `${b.type} ${b.number} (${b.date})`).join(", ")}.`, date: t.st.date, voucher: t.bk[1].number, amount: t.st.amount, period: month(t.st.date) });
  for (const p of m.paired) {
    if (tree.isSuspense(p.bk.other))
      out.push({ key: `bank:suspense:${p.bk.guid}`, area: "bank", check: "bank_to_suspense", severity: "medium", title: "Bank entry put to Suspense", detail: `${ledger}: ${p.bk.type} ${p.bk.number} ${p.bk.date} ${inr(p.bk.amount)} - ${p.st.narration}. Ask the accounts team whose it is.`, date: p.bk.date, voucher: p.bk.number, amount: p.bk.amount, period: month(p.bk.date) });
    // entered late: the desk first saw it this many days after the bank date (not known for the first full pull)
    if (p.bk.firstSeen) {
      const late = days(p.st.date, p.bk.firstSeen.slice(0, 10));
      if (late > s.entryDelayDays)
        out.push({ key: `bank:late:${p.bk.guid}`, area: "bank", check: "bank_late", severity: "low", title: `Bank entry made ${late} days late`, detail: `${ledger}: ${p.st.date} ${inr(p.st.amount)} entered in Tally around ${p.bk.firstSeen.slice(0, 10)}.`, date: p.st.date, voucher: p.bk.number, amount: p.st.amount, period: month(p.st.date) });
    }
  }
  if (r) {
    for (const x of [...r.issuedNotCleared, ...r.depositedNotCredited]) {
      const age = days(x.date, today);
      if (age > s.brsAgeDays)
        out.push({ key: `bank:brsold:${x.guid}`, area: "bank", check: "brs_old", severity: age > 3 * s.brsAgeDays ? "high" : "medium", title: `BRS item ${age} days old`, detail: `${ledger}: ${x.amount < 0 ? "cheque issued, not cleared" : "deposit not credited"} - ${x.type} ${x.number} ${x.date} ${inr(Math.abs(x.amount))} ${x.other}. Ask why it is pending.`, date: x.date, voucher: x.number, amount: x.amount, period: month(x.date) });
    }
    if (r.difference !== null && Math.abs(r.difference) > 1)
      out.push({ key: `bank:brsdiff:${ledger}:${r.date}`, area: "bank", check: "brs_difference", severity: "high", title: "BRS does not agree", detail: `${ledger} on ${r.date}: books ${inr(r.books)}, worked to bank ${inr(r.worked!)}, statement ${inr(r.bank!)}: ${inr(r.difference)} unexplained.`, date: r.date, amount: r.difference, period: month(r.date) });
  }
  return out;
}

// ------------------------------------------------------------------ suspense

export interface SuspenseTrend {
  ledger: string;
  months: { month: string; closing: number; entries: number }[];
  open: { date: string; number: string; type: string; amount: number; age: number; narration: string }[]; // still unexplained (oldest first)
  rising: boolean;
}

/** Month-end balances and the entries still open (first in, first out against the opposite side). */
export function suspense(b: Books, from: string, to: string, today: string, tree = new Tree(b.masters)): SuspenseTrend[] {
  const out: SuspenseTrend[] = [];
  for (const L of b.masters.ledgers.filter((l) => tree.isSuspense(l.name))) {
    const vs: { v: Voucher; amount: number }[] = [];
    for (const v of booksFor(b, from, to)) for (const ln of v.lines) if (sameLedger(ln.ledger, L.name) && ln.amount) vs.push({ v, amount: ln.amount });
    vs.sort((a, c) => a.v.date.localeCompare(c.v.date));
    const months = monthsBetween(from, to).map((m) => ({
      month: m,
      closing: balanceOn(b, L.name, monthEnd(m) < to ? monthEnd(m) : to, tree),
      entries: vs.filter((x) => month(x.v.date) === m).length,
    }));
    // FIFO: each entry is cleared by later entries of the opposite sign
    const queue: { date: string; number: string; type: string; amount: number; narration: string }[] = [];
    const opening = balanceOn(b, L.name, new Date(Date.parse(from + "T00:00:00Z") - 864e5).toISOString().slice(0, 10), tree);
    if (opening) queue.push({ date: from, number: "Opening", type: "", amount: opening, narration: "Opening balance" });
    for (const { v, amount } of vs) {
      let a = amount;
      while (a && queue.length && Math.sign(queue[0].amount) !== Math.sign(a)) {
        const q = queue[0];
        const use = Math.min(Math.abs(q.amount), Math.abs(a));
        q.amount = r2(q.amount - Math.sign(q.amount) * use);
        a = r2(a - Math.sign(a) * use);
        if (!q.amount) queue.shift();
      }
      if (a) queue.push({ date: v.date, number: v.number, type: v.type, amount: a, narration: v.narration ?? "" });
    }
    const last3 = months.slice(-3).map((m) => Math.abs(m.closing));
    const rising = last3.length >= 2 && last3.every((x, i) => i === 0 || x > last3[i - 1] + 1);
    out.push({ ledger: L.name, months, open: queue.map((q) => ({ ...q, age: days(q.date, today) })), rising });
  }
  return out;
}

export function suspenseFindings(trends: SuspenseTrend[], s: AuditSettings): Finding[] {
  const out: Finding[] = [];
  for (const t of trends) {
    if (t.rising) {
      const m = t.months.slice(-3);
      out.push({ key: `bank:suspense_rising:${normName(t.ledger)}:${m[m.length - 1].month}`, area: "bank", check: "suspense_rising", severity: "high", title: "Suspense is going up, not being cleared", detail: `${t.ledger}: ${m.map((x) => `${x.month} ${inr(x.closing)}`).join(" → ")}. Report to MV.`, amount: m[m.length - 1].closing, period: m[m.length - 1].month });
    }
    // every entry still in Suspense is a query from its day (the daily follow-up asks for it the next morning); once
    // older than the limit it is an old Suspense entry (the same query: its key does not change as it ages)
    for (const o of t.open) {
      const old = o.age > s.suspenseAgeDays;
      out.push({
        key: `bank:suspense_old:${normName(t.ledger)}:${o.date}:${o.number}`, area: "bank",
        check: old ? "suspense_old" : "suspense_entry",
        severity: !old ? "low" : o.age > 3 * s.suspenseAgeDays ? "high" : "medium",
        title: old ? `Suspense entry ${o.age} days old` : "Entry put to Suspense",
        detail: `${t.ledger}: ${o.type} ${o.number} ${o.date} ${inr(o.amount)} - ${o.narration}${old ? "" : ". Ask the accounts team whose it is and pass it to the right ledger."}`,
        date: o.date, voucher: o.number, amount: o.amount, period: month(o.date),
      });
    }
  }
  return out;
}

export const statementPeriod = (st: StatementLine[]) => {
  const ds = st.map((s) => s.date).sort();
  return ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null;
};

