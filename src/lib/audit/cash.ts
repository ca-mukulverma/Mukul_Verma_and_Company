// Cash book (SOP section 3; plan C-1, C-4, C-5). The vouching itself is done by MVC staff at the client's office;
// the desk makes the list and flags what to look at first.
import { balanceOn, booksFor, fyOf, inr, month, near, partyOf, r2, sameLedger, Tree } from "./books";
import type { AuditSettings, Books, Finding, VouchLine, VouchList, Voucher } from "./types";

export function cashLedgers(b: Books, tree = new Tree(b.masters)) {
  return b.masters.ledgers.filter((l) => tree.isCash(l.name)).map((l) => l.name);
}

interface CashLine {
  v: Voucher;
  ledger: string; // cash ledger
  amount: number; // + received, - paid
  other: string; // the other side (largest line on the other side)
}

function cashLines(b: Books, from: string, to: string, tree: Tree): CashLine[] {
  const out: CashLine[] = [];
  for (const v of booksFor(b, from, to)) {
    for (const ln of v.lines) {
      if (!tree.isCash(ln.ledger) || !ln.amount) continue;
      const others = v.lines.filter((o) => o !== ln && Math.sign(o.amount) === -Math.sign(ln.amount));
      others.sort((a, c) => Math.abs(c.amount) - Math.abs(a.amount));
      out.push({ v, ledger: ln.ledger, amount: ln.amount, other: others[0]?.ledger ?? "" });
    }
  }
  return out;
}

/** Flags for one cash line, used on the vouching list and as findings. */
function flagsFor(c: CashLine, all: CashLine[], s: AuditSettings, tree: Tree): string[] {
  const f: string[] = [];
  const amt = Math.abs(c.amount);
  const contra = c.v.base === "Contra" || tree.isBank(c.other) || tree.isCash(c.other);
  // not deposits, investments or loans (269T covers loans; money into an RD / FD is not an expense)
  const notSpend = tree.under(c.other, "Deposits (Asset)", "Investments", "Loans (Liability)", "Unsecured Loans", "Secured Loans", "Loans & Advances (Asset)", "Capital Account") || /\b(rd|fd|loan)\b|deposit|bank/i.test(c.other);
  if (c.amount < 0 && !contra && !notSpend && amt > s.cashLimit && (tree.isExpense(c.other) || tree.under(c.other, "Sundry Creditors") || tree.nature(c.other) === "asset"))
    f.push(`Cash payment over ${inr(s.cashLimit)} (40A(3))`);
  if (c.amount > 0 && !contra && amt >= s.cashReceiptLimit) f.push(`Cash receipt of ${inr(s.cashReceiptLimit)} or more (269ST)`);
  const said = (x: CashLine) => (x.v.narration ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const num = (x: CashLine) => (x.v.number ?? "").trim();
  const twin = all.find(
    (o) =>
      o !== c &&
      o.v.guid !== c.v.guid &&
      // two entries whose narrations differ ("goods to Indore" / "goods received") are two payments
      !(said(o) && said(c) && !said(o).includes(said(c)) && !said(c).includes(said(o))) &&
      // the same number on the same day for the same party or amount (many offices restart numbering every day or
      // reuse a number for several parties: that alone is not a duplicate)
      ((num(o) && num(o) === num(c) && o.v.type === c.v.type && o.v.date === c.v.date && (o.other === c.other || near(o.amount, c.amount, 0.01))) ||
        (o.v.date === c.v.date && near(o.amount, c.amount, 0.01) && o.other === c.other)),
  );
  if (twin) f.push(`Duplicate? Same ${num(twin) && num(twin) === num(c) ? "voucher no." : "date, amount and ledger"} as ${twin.v.type} ${twin.v.number} of ${twin.v.date}`);
  if (!c.v.narration?.trim()) f.push("No narration");
  if (Number.isInteger(amt) && amt >= 10000 && amt % 1000 === 0 && c.amount < 0 && !contra) f.push("Round amount");
  return f;
}

export function vouchingList(b: Books, s: AuditSettings, from: string, to: string, ledger?: string): VouchList {
  const tree = new Tree(b.masters);
  const all = cashLines(b, from, to, tree).filter((c) => !ledger || sameLedger(c.ledger, ledger));
  const lines: VouchLine[] = all
    .filter((c) => !(c.v.base === "Contra" && tree.isCash(c.other))) // cash to cash moves are not vouched
    .map((c) => ({
      guid: c.v.guid,
      date: c.v.date,
      number: c.v.number,
      type: c.v.type,
      side: c.amount > 0 ? "receipt" : "payment",
      party: partyOf(tree, c.v) || c.other,
      ledger: c.other,
      amount: r2(Math.abs(c.amount)),
      narration: c.v.narration ?? "",
      flags: flagsFor(c, all, s, tree),
    }));
  // the flagged ones first within each side, then by date
  lines.sort((a, c) => (a.side === c.side ? (c.flags.length ? 1 : 0) - (a.flags.length ? 1 : 0) || a.date.localeCompare(c.date) : a.side === "receipt" ? -1 : 1));
  return { period: { from, to }, cashLedger: ledger ?? "All cash ledgers", made: new Date().toISOString(), lines };
}

/** Keep the marks staff already made when the list is made again (new vouchers added, deleted ones dropped). */
export function mergeVouching(old: VouchList | null, fresh: VouchList): VouchList {
  if (!old) return fresh;
  const marks = new Map(old.lines.map((l) => [l.guid + "|" + l.side, l]));
  return {
    ...fresh,
    lines: fresh.lines.map((l) => {
      const m = marks.get(l.guid + "|" + l.side);
      return m && m.mark ? { ...l, mark: m.mark, problem: m.problem, note: m.note, photo: m.photo, by: m.by, at: m.at } : l;
    }),
  };
}

export function cashFindings(b: Books, s: AuditSettings, from: string, to: string): Finding[] {
  const tree = new Tree(b.masters);
  const out: Finding[] = [];
  const all = cashLines(b, from, to, tree);
  for (const c of all) {
    for (const f of flagsFor(c, all, s, tree)) {
      if (f === "No narration" || f === "Round amount") continue; // shown on the vouching list only
      out.push({
        key: `cash:${f.slice(0, 12)}:${c.v.guid}`,
        area: "cash",
        check: f.startsWith("Duplicate") ? "cash_duplicate" : f.includes("40A") ? "cash_40A3" : "cash_269ST",
        severity: f.startsWith("Duplicate") || f.includes("269ST") ? "high" : "medium",
        title: f.replace(/^Duplicate\?.*/, "Possible duplicate cash entry"),
        detail: `${c.v.type} ${c.v.number}: ${c.other}${c.v.narration ? " - " + c.v.narration : ""}${f.startsWith("Duplicate") ? ". " + f : ""}`,
        date: c.v.date,
        voucher: c.v.number,
        party: c.other,
        amount: r2(Math.abs(c.amount)),
        period: month(c.v.date),
      });
    }
  }
  // negative cash on any day, per cash ledger
  for (const led of cashLedgers(b, tree)) {
    const daysWith = [...new Set(all.filter((c) => sameLedger(c.ledger, led)).map((c) => c.v.date))].sort();
    let reported = 0;
    for (const d of daysWith) {
      const bal = balanceOn(b, led, d, tree);
      if (bal < -0.5 && reported < 5) {
        reported++;
        out.push({
          key: `cash:negative:${led}:${d}`,
          area: "cash",
          check: "cash_negative",
          severity: "high",
          title: `Cash balance negative on ${d}`,
          detail: `${led}: ${inr(bal)} at the end of the day. Cash cannot go below zero: an entry is missing or wrongly dated.`,
          date: d,
          amount: bal,
          period: month(d),
        });
      }
    }
  }
  // opening vs the last audit's closing (SOP 3, step 1)
  if (s.lastAuditCash && s.lastAuditCash.date < from) {
    const books = cashLedgers(b, tree).reduce((t, l) => t + balanceOn(b, l, s.lastAuditCash!.date, tree), 0);
    if (!near(books, s.lastAuditCash.amount, 1) && fyOf(s.lastAuditCash.date).from === fyOf(from).from) {
      out.push({
        key: `cash:opening:${s.lastAuditCash.date}`,
        area: "cash",
        check: "cash_opening",
        severity: "high",
        title: "Cash on the last audit day has changed in the books",
        detail: `Counted at the last audit (${s.lastAuditCash.date}): ${inr(s.lastAuditCash.amount)}. Books now show ${inr(books)} for that day: entries were added or changed in the audited period.`,
        date: s.lastAuditCash.date,
        amount: r2(books - s.lastAuditCash.amount),
        period: month(s.lastAuditCash.date),
      });
    }
  }
  return out;
}

/** Cash count vs books at the moment of counting (C-5). Positive difference = more cash than the books. */
export function cashCountDifference(counted: number, books: number | null) {
  return books === null ? null : r2(counted - books);
}
