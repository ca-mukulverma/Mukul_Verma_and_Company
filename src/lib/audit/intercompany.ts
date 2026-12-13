// Between the two companies (plan section I): Advantage Marketing (proprietorship of Vijay Deshmukh) and Rudra Herbals
// Pvt Ltd (he is a director / shareholder). Each side's ledger for the other must agree, sales on one side must be
// purchases on the other, and related-party points are flagged (s.188 / s.185 for the company, 40A(2)(b) for the
// proprietorship).
import { balanceOn, booksFor, inr, invKey, month, near, normName, r2, Tree } from "./books";
import { registerBills } from "./registers";
import type { AuditSettings, Books, Finding } from "./types";

/** The ledger in `b` that stands for the other company: same GSTIN, else the name. */
export function partnerLedger(b: Books, other: AuditSettings): string | null {
  const byGstin = other.gstin && b.masters.ledgers.find((l) => (l.gstin ?? "").toUpperCase() === other.gstin.toUpperCase());
  if (byGstin) return byGstin.name;
  const want = normName(other.name).replace(/\b(pvt|private|ltd|limited|m\/s|the)\b/g, "").replace(/\s+/g, " ").trim();
  const hit = b.masters.ledgers.find((l) => {
    const n = normName(l.name).replace(/\b(pvt|private|ltd|limited|m\/s|the)\b/g, "").replace(/\s+/g, " ").trim();
    return n && (n === want || n.startsWith(want) || want.startsWith(n));
  });
  return hit?.name ?? null;
}

export interface InterCo {
  aLedger: string | null;
  bLedger: string | null;
  aBalance: number; // in A's books (debit + = B owes A)
  bBalance: number; // in B's books (debit + = A owes B)
  difference: number; // should be 0: aBalance + bBalance
  aToB: { sales: number; purchases: number; loans: number; other: number };
  unmatched: { side: "A" | "B"; no: string; date: string; amount: number }[];
}

export function interCompany(a: Books, aS: AuditSettings, b: Books, bS: AuditSettings, from: string, to: string): InterCo {
  const aL = partnerLedger(a, bS), bL = partnerLedger(b, aS);
  const ta = new Tree(a.masters), tb = new Tree(b.masters);
  const aBalance = aL ? balanceOn(a, aL, to, ta) : 0;
  const bBalance = bL ? balanceOn(b, bL, to, tb) : 0;
  const aBills = registerBills(a, from, to, ta).filter((x) => aL && normName(x.party) === normName(aL));
  const bBills = registerBills(b, from, to, tb).filter((x) => bL && normName(x.party) === normName(bL));
  // A's sales must be B's purchases (by A's invoice no. = B's supplier ref) and the other way round
  const unmatched: InterCo["unmatched"] = [];
  const pairs = (sell: typeof aBills, buy: typeof bBills, side: "A" | "B") => {
    for (const s of sell.filter((x) => x.kind === "sales")) {
      const hit = buy.find((p) => p.kind === "purchase" && (invKey(p.ref) === invKey(s.number) || (near(p.total, s.total, 1) && p.date === s.date)));
      if (!hit) unmatched.push({ side, no: s.number, date: s.date, amount: s.total });
    }
  };
  pairs(aBills, bBills, "A");
  pairs(bBills, aBills, "B");
  // what flowed from A to B in the period, by kind
  const aToB = { sales: 0, purchases: 0, loans: 0, other: 0 };
  if (aL) {
    for (const v of booksFor(a, from, to)) {
      const ln = v.lines.find((l) => normName(l.ledger) === normName(aL));
      if (!ln) continue;
      const base = v.base.toLowerCase();
      if (base.includes("sales")) aToB.sales += Math.abs(ln.amount);
      else if (base.includes("purchase")) aToB.purchases += Math.abs(ln.amount);
      else if (ta.under(aL, "Loans & Advances (Asset)", "Loans (Liability)", "Unsecured Loans", "Secured Loans")) aToB.loans += ln.amount;
      else aToB.other += ln.amount;
    }
  }
  return { aLedger: aL, bLedger: bL, aBalance, bBalance, difference: r2(aBalance + bBalance), aToB: { sales: r2(aToB.sales), purchases: r2(aToB.purchases), loans: r2(aToB.loans), other: r2(aToB.other) }, unmatched };
}

/** Findings for one side (the client whose issue list they go into). */
export function interCoFindings(x: InterCo, me: AuditSettings, other: AuditSettings, to: string, mineIsA: boolean): Finding[] {
  const out: Finding[] = [];
  const myLedger = mineIsA ? x.aLedger : x.bLedger;
  const theirLedger = mineIsA ? x.bLedger : x.aLedger;
  if (!myLedger)
    out.push({ key: `intercompany:noledger:${other.code}`, area: "intercompany", check: "ic_no_ledger", severity: "low", title: `No ledger for ${other.name} found`, detail: `No ledger with ${other.name}'s GSTIN or name in ${me.name}'s books. If they deal with each other, set the ledger in the client settings.` });
  if (x.aLedger && x.bLedger && Math.abs(x.difference) > 1)
    out.push({ key: `intercompany:balance:${to}`, area: "intercompany", check: "ic_balance", severity: "high", title: "Balances between the two companies do not agree", detail: `On ${to}: ${me.name}'s books show ${inr(mineIsA ? x.aBalance : x.bBalance)} on ${myLedger}; ${other.name}'s books show ${inr(mineIsA ? x.bBalance : x.aBalance)} on ${theirLedger}. Difference ${inr(x.difference)}.`, amount: x.difference, period: month(to) });
  for (const u of x.unmatched.filter((u) => (u.side === "A") === mineIsA))
    out.push({ key: `intercompany:sale:${u.no}`, area: "intercompany", check: "ic_sale_unmatched", severity: "medium", title: `Sale to ${other.name} not in its purchases`, detail: `Invoice ${u.no} of ${u.date} for ${inr(u.amount)} is not found as a purchase in ${other.name}'s books.`, date: u.date, voucher: u.no, amount: u.amount, period: month(u.date) });
  // related party points
  const flows = mineIsA ? x.aToB : { sales: x.aToB.purchases, purchases: x.aToB.sales, loans: -x.aToB.loans, other: -x.aToB.other };
  if (me.kind === "company" && (flows.sales || flows.purchases))
    out.push({ key: `intercompany:s188:${to.slice(0, 7)}`, area: "intercompany", check: "ic_188", severity: "low", title: "Related party transactions (s.188, disclosure)", detail: `With ${other.name} in the period: sales ${inr(flows.sales)}, purchases ${inr(flows.purchases)}. Check board / shareholder approval under s.188 and the related-party note.`, period: month(to) });
  if (me.kind === "company" && flows.loans > 0)
    out.push({ key: `intercompany:s185:${to.slice(0, 7)}`, area: "intercompany", check: "ic_185", severity: "high", title: "Loan / advance given to the director's concern (s.185)", detail: `${inr(flows.loans)} given to ${other.name} in the period. A loan to a director's concern is restricted under s.185.`, amount: flows.loans, period: month(to) });
  if (me.kind === "proprietorship" && flows.purchases)
    out.push({ key: `intercompany:40A2b:${to.slice(0, 7)}`, area: "intercompany", check: "ic_40A2b", severity: "low", title: "Payments to a related company (40A(2)(b))", detail: `Purchases / expenses from ${other.name}: ${inr(flows.purchases)}. Keep evidence that prices are at market rate.`, period: month(to) });
  return out;
}
