// Debtors and creditors (docs/AUDIT_DESK.md "Parties"): which parties carry only an opening balance, which only move
// money with no billing, who has not paid, balances on the wrong side, old dues bill by bill (oldest settled first),
// the same party in several ledgers, loans kept among parties. For Admin and the checker to decide on each.
import { allBalances, booksFor, fyOf, inr, normName, r2, Tree } from "./books";
import type { Books, Finding } from "./types";

export type PartyFlag = "opening_only" | "no_billing" | "no_receipt" | "dead" | "wrong_side" | "old_dues" | "big" | "duplicate" | "loan";

export interface PartyRow {
  ledger: string;
  side: "debtor" | "creditor";
  group: string;
  gstin: string;
  opening: number; // at the start of the year (debit +)
  closing: number;
  bills: number; // count in the year
  billed: number; // value billed in the year
  money: number; // receipts / payments count
  journals: number;
  lastBill: string | null;
  lastMoney: string | null;
  age: { d90: number; d180: number; d365: number; over: number }; // what is still due by age (FIFO), in the party's direction
  flags: PartyFlag[];
  note: string; // the flags in words
  sameAs?: string[]; // other ledgers of the same party
}

const kind = (base: string) => {
  const b = base.toLowerCase();
  if (/sales|purchase|credit note|debit note/.test(b)) return "bill";
  if (/receipt|payment|contra/.test(b)) return "money";
  return "journal";
};

const dayBefore = (d: string) => new Date(Date.parse(d + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** A name without branch / book suffixes and brand prefixes: "KAL_ADVANTAGE MARKETING" and "ADVANTAGE MARKETING HO" meet. */
export function partyKey(name: string): string {
  let n = name.toUpperCase().replace(/[\r\n]+/g, " ");
  n = n.replace(/^[A-Z]{1,4}_/, ""); // brand prefix KAL_, SW_ ...
  n = n.replace(/\([^)]*\)/g, " ").replace(/[_\-.,/&']/g, " ");
  const drop = new Set(["HO", "BR", "BRANCH", "TCPL", "PJALI", "P", "JALI", "PUR", "PURCHASE", "PURCHASES", "SALE", "SALES", "NEW", "OLD", "M", "S", "MS", "THE", "A", "C", "AC"]);
  return n.split(/\s+/).filter((w) => w && !drop.has(w)).join(" ");
}

export function partyReview(b: Books, from: string, to: string, mat: { debtors: number; creditors: number; overall: number }): PartyRow[] {
  const tree = new Tree(b.masters);
  const fyStart = fyOf(from).from;
  const rows: PartyRow[] = [];
  const vs = booksFor(b, fyStart, to);
  const byLedger = new Map<string, { date: string; amount: number; k: string }[]>();
  for (const v of vs) for (const l of v.lines) if (tree.isParty(l.ledger)) {
    const arr = byLedger.get(l.ledger) ?? [];
    arr.push({ date: v.date, amount: l.amount, k: kind(v.base || v.type) });
    byLedger.set(l.ledger, arr);
  }
  const openAll = allBalances(b, dayBefore(fyStart)), closeAll = allBalances(b, to);
  for (const L of b.masters.ledgers) {
    if (!tree.isParty(L.name)) continue;
    const side = tree.under(L.name, "Sundry Debtors") ? "debtor" : "creditor";
    const opening = openAll.get(normName(L.name)) ?? 0;
    const closing = closeAll.get(normName(L.name)) ?? 0;
    const lines = (byLedger.get(L.name) ?? []).sort((x, y) => x.date.localeCompare(y.date));
    const billsL = lines.filter((x) => x.k === "bill");
    const moneyL = lines.filter((x) => x.k === "money");
    const dir = side === "debtor" ? 1 : -1; // a debtor owes on debit; a creditor is owed on credit
    // FIFO: what is due in the party's direction, oldest first
    const queue: { date: string; amount: number }[] = [];
    if (opening * dir > 0) queue.push({ date: dayBefore(fyStart), amount: opening * dir });
    let credit = opening * dir < 0 ? -opening * dir : 0;
    for (const x of lines) {
      const a = x.amount * dir;
      if (a > 0) {
        let rest = a;
        const take = Math.min(credit, rest); credit -= take; rest -= take;
        if (rest > 0) queue.push({ date: x.date, amount: rest });
      } else {
        let pay = -a;
        while (pay > 0 && queue.length) { const q = queue[0]; const u = Math.min(q.amount, pay); q.amount -= u; pay -= u; if (q.amount <= 0.005) queue.shift(); }
        credit += pay;
      }
    }
    const age = { d90: 0, d180: 0, d365: 0, over: 0 };
    for (const q of queue) {
      const d = daysBetween(q.date, to);
      if (d <= 90) age.d90 += q.amount; else if (d <= 180) age.d180 += q.amount; else if (d <= 365) age.d365 += q.amount; else age.over += q.amount;
    }
    const lim = side === "debtor" ? mat.debtors : mat.creditors;
    const flags: PartyFlag[] = [];
    const words: string[] = [];
    if (!lines.length && Math.abs(opening) >= 1) { flags.push("opening_only"); words.push(`only the opening balance ${inr(opening)}: no billing, no ${side === "debtor" ? "receipt" : "payment"} this year`); }
    else if (lines.length && !billsL.length && Math.abs(closing) >= 1) { flags.push("no_billing"); words.push(`${moneyL.length} ${side === "debtor" ? "receipt(s)" : "payment(s)"} / ${lines.length - moneyL.length} journal(s) but no billing this year`); }
    if (!lines.length && Math.abs(opening) < 1 && Math.abs(closing) < 1) { flags.push("dead"); words.push("no balance and no entry this year: close or merge the ledger"); }
    const lastBill = billsL.length ? billsL[billsL.length - 1].date : null;
    const lastMoney = moneyL.length ? moneyL[moneyL.length - 1].date : null;
    if (billsL.length && closing * dir >= lim && (!lastMoney || daysBetween(lastMoney, to) > 90)) { flags.push("no_receipt"); words.push(`billed but no ${side === "debtor" ? "receipt" : "payment"} for ${lastMoney ? daysBetween(lastMoney, to) + " days" : "the whole year"}`); }
    if (closing * dir <= -lim) { flags.push("wrong_side"); words.push(side === "debtor" ? `credit balance ${inr(-closing)} (advance / unadjusted receipt?)` : `debit balance ${inr(closing)} (advance to supplier / wrong posting?)`); }
    if (age.d365 + age.over >= lim) { flags.push("old_dues"); words.push(`${inr(r2(age.d365 + age.over))} due for over 180 days`); }
    if (Math.abs(closing) >= mat.overall) { flags.push("big"); words.push(`balance ${inr(closing)} is above overall materiality: get a confirmation`); }
    if (/\bloan\b|advance|unsecured/i.test(L.name)) { flags.push("loan"); words.push("a loan / advance kept among parties: move it to Loans"); }
    rows.push({
      ledger: L.name, side, group: L.parent, gstin: (L.gstin ?? "").toUpperCase(), opening: r2(opening), closing: r2(closing),
      bills: billsL.length, billed: r2(billsL.reduce((t, x) => t + Math.abs(x.amount), 0)), money: moneyL.length, journals: lines.length - billsL.length - moneyL.length,
      lastBill, lastMoney, age: { d90: r2(age.d90), d180: r2(age.d180), d365: r2(age.d365), over: r2(age.over) }, flags, note: words.join("; "),
    });
  }
  // the same party in several ledgers: same GSTIN or the same name without suffixes
  const groups = new Map<string, PartyRow[]>();
  for (const r of rows) {
    for (const k of [r.gstin ? `g:${r.gstin}` : "", `n:${partyKey(r.ledger)}`]) if (k && k !== "n:") groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  for (const [, g] of groups) {
    if (g.length < 2 || g.every((r) => r.flags.includes("dead"))) continue;
    for (const r of g) {
      const others = g.filter((o) => o !== r).map((o) => o.ledger);
      r.sameAs = [...new Set([...(r.sameAs ?? []), ...others])];
      if (!r.flags.includes("duplicate")) { r.flags.push("duplicate"); r.note = [r.note, `same party as ${others.slice(0, 3).join(", ")}${others.length > 3 ? " …" : ""}`].filter(Boolean).join("; "); }
    }
  }
  return rows;
}

const SEV: Record<PartyFlag, Finding["severity"]> = { opening_only: "medium", no_billing: "medium", no_receipt: "high", dead: "low", wrong_side: "medium", old_dues: "high", big: "medium", duplicate: "low", loan: "medium" };
const TITLE: Record<PartyFlag, string> = {
  opening_only: "Only the opening balance runs: no billing, no money this year",
  no_billing: "Money moves but no billing this year",
  no_receipt: "Billed but not paid for over 90 days",
  dead: "Ledger with no balance and no entry",
  wrong_side: "Balance on the wrong side",
  old_dues: "Dues older than 180 days",
  big: "Balance above materiality: confirmation needed",
  duplicate: "Same party in more than one ledger",
  loan: "Loan or advance kept among parties",
};

/** Points for the visit list; "dead" and "duplicate" stay on the Parties tab only (housekeeping). */
export function partyFindings(rows: PartyRow[], to: string): Finding[] {
  const out: Finding[] = [];
  for (const r of rows) for (const f of r.flags) {
    if (f === "dead" || f === "duplicate") continue;
    out.push({ key: `parties:${f}:${r.ledger}`, area: "parties", check: `party_${f}`, severity: SEV[f], title: TITLE[f], detail: `${r.ledger} (${r.side}): ${r.note}.`, party: r.ledger, amount: r.closing, date: to, period: to.slice(0, 7) });
  }
  return out;
}

export const PARTY_FLAGS = (Object.keys(TITLE) as PartyFlag[]).map((id) => ({ id, name: TITLE[id] }));
