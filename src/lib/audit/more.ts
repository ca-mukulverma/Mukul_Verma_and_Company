// Checks added after the first review of real books (docs/AUDIT_DESK.md): loans taken or repaid in cash (269SS /
// 269T), cash payments split across vouchers on one day (40A(3) is per party per day), purchases against sales by
// month, and the two group companies matched ledger pair by ledger pair (KAL_ADVANTAGE in one = RUDRA ... (KERLA) in
// the other).
import { balanceOn, booksFor, fyOf, inr, invKey, month, monthsBetween, near, partyOf, r2, Tree } from "./books";
import type { AuditSettings, Books, Finding, Voucher } from "./types";

const LOANS = ["Loans (Liability)", "Unsecured Loans", "Secured Loans", "Loans & Advances (Asset)"];

/** A loan / deposit taken (cash in) or repaid / given (cash out) in cash, Rs 20,000 or more. */
export function cashLoanFindings(b: Books, from: string, to: string, limit = 20000): Finding[] {
  const tree = new Tree(b.masters);
  const out: Finding[] = [];
  for (const v of booksFor(b, from, to)) {
    const cash = v.lines.filter((l) => tree.isCash(l.ledger));
    if (!cash.length) continue;
    for (const l of v.lines) {
      if (tree.isCash(l.ledger) || tree.isBank(l.ledger)) continue;
      const loan = tree.under(l.ledger, ...LOANS) || /\bloan\b/i.test(l.ledger);
      if (!loan || Math.abs(l.amount) < limit) continue;
      const taken = l.amount < 0; // the loan ledger credited = cash came in
      out.push({
        key: `cash:loan:${v.guid}:${l.ledger}`, area: "cash", check: taken ? "cash_loan_269SS" : "cash_loan_269T", severity: "high",
        title: taken ? "Loan / deposit taken in cash (269SS)" : "Loan repaid or given in cash (269T)",
        detail: `${v.type} ${v.number} of ${v.date}: ${l.ledger} ${inr(Math.abs(l.amount))} in cash. Rs 20,000 or more in cash attracts a penalty equal to the amount; use the bank.${v.narration ? " (" + v.narration + ")" : ""}`,
        date: v.date, voucher: v.number, party: l.ledger, amount: r2(Math.abs(l.amount)), period: month(v.date),
      });
    }
  }
  return out;
}

/** 40A(3) is per person per day: cash payments to one party on one day above the limit, even when each voucher is below it. */
export function cashSplitFindings(b: Books, s: AuditSettings, from: string, to: string): Finding[] {
  const tree = new Tree(b.masters);
  const per = new Map<string, { date: string; party: string; total: number; vouchers: string[] }>();
  for (const v of booksFor(b, from, to)) {
    if (!v.lines.some((l) => tree.isCash(l.ledger) && l.amount < 0)) continue;
    for (const l of v.lines) {
      if (l.amount <= 0 || tree.isCash(l.ledger) || tree.isBank(l.ledger)) continue;
      // per person: only party ledgers (an expense head like "Office Exp." is many payees)
      if (!tree.under(l.ledger, "Sundry Creditors", "Sundry Debtors")) continue;
      const k = `${v.date}|${l.ledger}`;
      const cur = per.get(k) ?? { date: v.date, party: l.ledger, total: 0, vouchers: [] };
      cur.total += l.amount;
      cur.vouchers.push(`${v.number || "(no no.)"}: ${inr(l.amount)}`);
      per.set(k, cur);
    }
  }
  const out: Finding[] = [];
  for (const x of per.values()) {
    if (x.vouchers.length < 2 || x.total <= s.cashLimit) continue;
    out.push({ key: `cash:split:${x.date}:${x.party}`, area: "cash", check: "cash_40A3_day", severity: "medium", title: `Cash paid to one party in a day over ${inr(s.cashLimit)} (40A(3))`, detail: `${x.party} on ${x.date}: ${inr(r2(x.total))} in ${x.vouchers.length} entries (${x.vouchers.slice(0, 5).join("; ")}). The limit is per party per day.`, date: x.date, party: x.party, amount: r2(x.total), period: month(x.date) });
  }
  return out;
}

export interface RatioMonth { month: string; sales: number; purchases: number; ratio: number | null }

/** Purchases ÷ sales by month, against last year's whole-year ratio (or this year's to date). */
export function purchaseRatio(b: Books, from: string, to: string): { months: RatioMonth[]; base: number | null; basis: string } {
  const tree = new Tree(b.masters);
  const per = new Map<string, { s: number; p: number }>();
  const all = booksFor(b, fyOf(`${Number(fyOf(from).from.slice(0, 4)) - 1}-06-01`).from, to);
  for (const v of all) for (const l of v.lines) {
    const m = month(v.date);
    const cur = per.get(m) ?? { s: 0, p: 0 };
    if (tree.isSales(l.ledger)) cur.s -= l.amount;
    else if (tree.isPurchase(l.ledger)) cur.p += l.amount;
    else continue;
    per.set(m, cur);
  }
  const lastFy = fyOf(`${Number(fyOf(from).from.slice(0, 4)) - 1}-06-01`);
  let S = 0, P = 0;
  for (const m of monthsBetween(lastFy.from, lastFy.to)) { S += per.get(m)?.s ?? 0; P += per.get(m)?.p ?? 0; }
  let base: number | null = S > 0 ? r2((P / S) * 100) : null, basis = `FY ${lastFy.label}`;
  const months = monthsBetween(from, to).map((m) => { const x = per.get(m) ?? { s: 0, p: 0 }; return { month: m, sales: r2(x.s), purchases: r2(x.p), ratio: x.s > 0 ? r2((x.p / x.s) * 100) : null }; });
  if (base === null) {
    const s = months.reduce((t, m) => t + m.sales, 0), p = months.reduce((t, m) => t + m.purchases, 0);
    base = s > 0 ? r2((p / s) * 100) : null; basis = "this year so far";
  }
  return { months, base, basis };
}

export function ratioFindings(r: ReturnType<typeof purchaseRatio>, today: string, points = 15): Finding[] {
  if (r.base === null) return [];
  const out: Finding[] = [];
  const full = r.months.filter((m) => m.month < today.slice(0, 7) && m.ratio !== null);
  for (const m of full) {
    if (Math.abs(m.ratio! - r.base) <= points) continue;
    out.push({ key: `purchase:ratio:${m.month}`, area: "purchase", check: "purchase_ratio", severity: "medium", title: `Purchases ${m.ratio}% of sales in ${m.month} (usual ${r.base}%)`, detail: `Sales ${inr(m.sales)}, purchases ${inr(m.purchases)}. Against ${r.basis}. ${m.ratio! < r.base ? "Purchase bills may not be entered yet (check 2B and the supplier's statement), or stock ran down." : "Purchases high against sales: stock built up, or sales not entered."}`, amount: r2(m.purchases), period: m.month });
  }
  // the year so far
  const s = full.reduce((t, m) => t + m.sales, 0), p = full.reduce((t, m) => t + m.purchases, 0);
  if (s > 0 && Math.abs((p / s) * 100 - r.base) > points / 2)
    out.push({ key: `purchase:ratio:ytd:${fyOf(today).label}`, area: "purchase", check: "purchase_ratio", severity: "high", title: `Purchases ${r2((p / s) * 100)}% of sales this year (usual ${r.base}%)`, detail: `Sales ${inr(r2(s))}, purchases ${inr(r2(p))} in the months up to last month.`, amount: r2(p), period: today.slice(0, 7) });
  return out;
}

// ------------------------------------------------------------------ the two group companies, ledger pair by ledger pair

export interface LedgerPair { mine: string; theirs: string }
/** One entry on a ledger: amount as in its own books (debit +, credit -). */
export interface PairEntry { date: string; type: string; no: string; ref: string; narration: string; amount: number }
export interface PairEntries {
  // in the other company's ledger, not in ours: add in ours (or the other company removes it, if wrong)
  theirsOnly: PairEntry[];
  // in our ledger, not in the other's: the other company adds it (or we remove it, if wrong)
  mineOnly: PairEntry[];
  // the same entry (bill no. / reference) with a different amount on each side: correct the wrong one
  amountDiff: { mine: PairEntry; theirs: PairEntry }[];
  mineOpening: number;
  theirsOpening: number;
}
export interface PairRow extends LedgerPair { mineBal: number; theirsBal: number; difference: number; missing: { no: string; date: string; amount: number; side: "mine" | "theirs" }[]; entries?: PairEntries }

/**
 * Entry by entry, the two sides of a ledger pair for the period: each entry here is matched with an entry there of
 * the opposite amount (by bill no. / reference, else the amount within 10 days). What is left on each side is what
 * one of the two companies must enter (or remove).
 */
export function pairEntries(a: Books, b: Books, p: LedgerPair, from: string, to: string): PairEntries {
  const list = (bk: Books, ledger: string): PairEntry[] =>
    booksFor(bk, from, to).flatMap((v) => {
      const amt = r2(v.lines.filter((l) => l.ledger === ledger).reduce((t, l) => t + l.amount, 0));
      return amt ? [{ date: v.date, type: v.type, no: v.number, ref: v.ref || "", narration: (v.narration ?? "").slice(0, 140), amount: amt }] : [];
    });
  const A = list(a, p.mine), B = list(b, p.theirs);
  const usedB = new Set<number>();
  const mineOnly: PairEntry[] = [], amountDiff: PairEntries["amountDiff"] = [];
  const keyOf = (e: PairEntry) => [invKey(e.ref), invKey(e.no)].filter((k) => k && k.length >= 2);
  for (const x of A) {
    let j = B.findIndex((y, i) => !usedB.has(i) && near(x.amount + y.amount, 0, 1) && keyOf(x).some((k) => keyOf(y).includes(k)));
    if (j < 0) j = B.findIndex((y, i) => !usedB.has(i) && near(x.amount + y.amount, 0, 1) && Math.abs(Date.parse(x.date) - Date.parse(y.date)) <= 10 * 864e5);
    if (j >= 0) { usedB.add(j); continue; }
    const k = B.findIndex((y, i) => !usedB.has(i) && Math.sign(x.amount) === -Math.sign(y.amount) && keyOf(x).some((kk) => keyOf(y).includes(kk)));
    if (k >= 0) { usedB.add(k); amountDiff.push({ mine: x, theirs: B[k] }); continue; }
    mineOnly.push(x);
  }
  const theirsOnly = B.filter((_, i) => !usedB.has(i));
  const day = new Date(Date.parse(from + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
  return { theirsOnly, mineOnly, amountDiff, mineOpening: balanceOn(a, p.mine, day), theirsOpening: balanceOn(b, p.theirs, day) };
}

const words = (s: string) => s.toUpperCase().replace(/[\r\n]+/g, " ").replace(/[^A-Z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length > 1);

/**
 * Ledgers in each company that are the other one (name has the other's name / its first word, e.g. RUDRA / ADVANTAGE),
 * paired by equal-and-opposite opening balance, then by shared brand words (KERLA/KAL, SANDU, MW ...).
 */
export function suggestPairs(a: Books, aS: AuditSettings, b: Books, bS: AuditSettings): LedgerPair[] {
  const ta = new Tree(a.masters), tb = new Tree(b.masters);
  const key = (s: AuditSettings) => words(s.name)[0] ?? "";
  const ka = key(bS), kb = key(aS); // in A look for B's name, and the other way
  const isRel = (t: Tree, n: string) => t.isParty(n) || t.under(n, ...LOANS) || /loan|cash/i.test(n);
  const A = a.masters.ledgers.filter((l) => ka && words(l.name).some((w) => w.startsWith(ka)) && isRel(ta, l.name));
  const B = b.masters.ledgers.filter((l) => kb && words(l.name).some((w) => w.startsWith(kb)) && isRel(tb, l.name));
  const pairs: LedgerPair[] = [];
  const usedB = new Set<string>();
  for (const l of A) {
    const hit = B.find((x) => !usedB.has(x.name) && Math.abs(l.opening ?? 0) >= 1 && near((l.opening ?? 0) + (x.opening ?? 0), 0, 1));
    if (hit) { usedB.add(hit.name); pairs.push({ mine: l.name, theirs: hit.name }); }
  }
  for (const l of A.filter((x) => !pairs.some((p) => p.mine === x.name))) {
    const wa = new Set(words(l.name).filter((w) => !w.startsWith(ka)));
    let best: { n: string; score: number } | null = null;
    for (const x of B.filter((y) => !usedB.has(y.name))) {
      const score = words(x.name).filter((w) => !w.startsWith(kb) && [...wa].some((v) => v.startsWith(w.slice(0, 3)) || w.startsWith(v.slice(0, 3)))).length;
      if (score && (!best || score > best.score)) best = { n: x.name, score };
    }
    if (best) { usedB.add(best.n); pairs.push({ mine: l.name, theirs: best.n }); }
  }
  return pairs;
}

/** Each pair: balances must cancel out; the other's bills on the pair must be in these books (by bill no. or amount within 10 days). */
export function pairReview(a: Books, b: Books, pairs: LedgerPair[], from: string, to: string): PairRow[] {
  const ta = new Tree(a.masters), tb = new Tree(b.masters);
  const bills = (bk: Books, t: Tree, ledger: string) => booksFor(bk, from, to).filter((v: Voucher) => /sales|purchase|credit note|debit note/i.test(v.base || v.type) && (partyOf(t, v) === ledger || v.lines.some((l) => l.ledger === ledger)));
  return pairs.map((p) => {
    const mineBal = balanceOn(a, p.mine, to, ta), theirsBal = balanceOn(b, p.theirs, to, tb);
    const missing: PairRow["missing"] = [];
    const amt = (v: Voucher, l: string) => Math.abs(v.lines.find((x) => x.ledger === l)?.amount ?? 0);
    const A = bills(a, ta, p.mine), B = bills(b, tb, p.theirs);
    const find = (list: Voucher[], led: string, v: Voucher, vl: string) => list.some((x) => invKey(x.ref || x.number) === invKey(v.ref || v.number) || (near(amt(x, led), amt(v, vl), 1) && Math.abs(Date.parse(x.date) - Date.parse(v.date)) <= 10 * 864e5));
    for (const v of B) if (!find(A, p.mine, v, p.theirs)) missing.push({ no: v.number, date: v.date, amount: r2(amt(v, p.theirs)), side: "mine" });
    for (const v of A) if (!find(B, p.theirs, v, p.mine)) missing.push({ no: v.ref || v.number, date: v.date, amount: r2(amt(v, p.mine)), side: "theirs" });
    return { ...p, mineBal, theirsBal, difference: r2(mineBal + theirsBal), missing, entries: Math.abs(mineBal + theirsBal) >= 1 || missing.length ? pairEntries(a, b, p, from, to) : undefined };
  });
}

export function pairFindings(rows: PairRow[], other: string, to: string): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) {
    if (Math.abs(r.difference) >= 1)
      out.push({ key: `intercompany:pair:${r.mine}`, area: "intercompany", check: "pair_balance", severity: "high", title: `Balance with ${other} does not agree`, detail: `${r.mine} here ${inr(r.mineBal)}; ${r.theirs} in ${other}'s books ${inr(r.theirsBal)}: difference ${inr(r.difference)} on ${to}.`, party: r.mine, amount: r.difference, date: to, period: to.slice(0, 7) });
    const mine = r.missing.filter((m) => m.side === "mine");
    if (mine.length)
      out.push({ key: `intercompany:pairbills:${r.mine}:${to.slice(0, 7)}`, area: "intercompany", check: "pair_bills_missing", severity: "high", title: `${mine.length} bill(s) of ${other} not entered here`, detail: `${other} billed on ${r.theirs}, not found on ${r.mine}: ${mine.slice(0, 8).map((m) => `${m.no} of ${m.date} ${inr(m.amount)}`).join("; ")}${mine.length > 8 ? " …" : ""}. Total ${inr(r2(mine.reduce((t, m) => t + m.amount, 0)))}.`, party: r.mine, amount: r2(mine.reduce((t, m) => t + m.amount, 0)), date: to, period: to.slice(0, 7) });
  }
  return out;
}
