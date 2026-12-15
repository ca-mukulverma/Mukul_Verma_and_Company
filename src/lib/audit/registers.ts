// Sales and purchase registers from Tally (SOP section 5; plan E-1, E-2): tax = taxable x rate, CGST = SGST,
// inter-state only IGST. Also the bill list the 2B match and the GST checks use.
import { booksFor, GST_RATES, inr, lineRate, month, near, partyOf, r2, rateInName, taxHead, Tree } from "./books";
import type { Books, Finding, Voucher } from "./types";

export interface RegisterBill {
  guid: string;
  date: string;
  number: string; // voucher number
  ref: string; // supplier's invoice no. (purchase) / own invoice no. (sales)
  kind: "sales" | "purchase" | "credit_note" | "debit_note";
  party: string;
  gstin: string;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  rcm: number;
  total: number;
  ratesNamed: number[]; // rates written in the tax ledgers' names
  taxByLines: number | null; // the tax the bill should carry when every sales / purchase line's ledger names its rate
  lines: { ledger: string; amount: number }[];
}

function kindOf(v: Voucher): RegisterBill["kind"] | null {
  const b = (v.base || v.type).toLowerCase();
  if (b.includes("credit note")) return "credit_note";
  if (b.includes("debit note")) return "debit_note";
  if (b.includes("sales")) return "sales";
  if (b.includes("purchase")) return "purchase";
  return null;
}

export function registerBills(b: Books, from: string, to: string, tree = new Tree(b.masters)): RegisterBill[] {
  const out: RegisterBill[] = [];
  for (const v of booksFor(b, from, to)) {
    const kind = kindOf(v);
    if (!kind) continue;
    const party = partyOf(tree, v);
    const L = party ? tree.ledger(party) : undefined;
    // Sales / credit notes: income lines are credits; purchases / debit notes: expense lines are debits. Take absolute values.
    let taxable = 0, cgst = 0, sgst = 0, igst = 0, cess = 0, rcm = 0;
    let byLines = 0, allNamed = true;
    const rates: number[] = [];
    // the bill's own direction: a purchase credits the party, so its goods / expense lines are debits and a discount
    // line (a credit) reduces the taxable value; a sale the other way round
    const pAmt = v.lines.find((l) => l.ledger === party)?.amount ?? 0;
    const dir = pAmt < 0 ? 1 : pAmt > 0 ? -1 : 0;
    for (const ln of v.lines) {
      const h = taxHead(tree, ln.ledger);
      const abs = Math.abs(ln.amount);
      if (h === "cgst") cgst += abs;
      else if (h === "sgst") sgst += abs;
      else if (h === "igst") igst += abs;
      else if (h === "cess") cess += abs;
      else if (h === "rcm") rcm += abs;
      else if (h === "tds" || h === "tcs") continue;
      else if (tree.isSales(ln.ledger) || tree.isPurchase(ln.ledger) || ((kind === "purchase" || kind === "debit_note") && tree.nature(ln.ledger) !== "" && !tree.isParty(ln.ledger) && !tree.isBank(ln.ledger) && !tree.isCash(ln.ledger) && !/round/i.test(ln.ledger))) {
        const a = dir ? dir * ln.amount : abs;
        const lr = lineRate(ln.ledger);
        // a scheme / discount line against the bill (a credit on a purchase) is given after tax: it is neither
        // taxable value nor taxed (as suppliers' bills show: tax on the goods' full value)
        if (a < 0 && lr === null) continue;
        taxable += a;
        if (lr !== null) byLines += (a * lr) / 100;
        else allNamed = false;
      }
      if (h && h !== "rcm") {
        const r = rateInName(ln.ledger);
        if (r !== null) rates.push(h === "igst" ? r : r * 2);
      }
    }
    const total = Math.abs(v.lines.find((l) => l.ledger === party)?.amount ?? 0);
    out.push({
      guid: v.guid,
      date: v.date,
      number: v.number,
      ref: (kind === "purchase" || kind === "debit_note" ? v.ref : v.number) || v.number,
      kind,
      party,
      gstin: (L?.gstin ?? "").toUpperCase(),
      taxable: r2(taxable),
      cgst: r2(cgst),
      sgst: r2(sgst),
      igst: r2(igst),
      cess: r2(cess),
      rcm: r2(rcm),
      total: r2(total),
      ratesNamed: [...new Set(rates)],
      taxByLines: taxable > 0 && allNamed ? r2(byLines) : null,
      lines: v.lines,
    });
  }
  return out;
}

/** The GST rate the bill works out to (whole tax / taxable), snapped to a real rate when within 0.1%. */
export function effectiveRate(bl: RegisterBill) {
  if (!bl.taxable) return 0;
  const raw = ((bl.cgst + bl.sgst + bl.igst) / bl.taxable) * 100;
  const snap = GST_RATES.find((r) => Math.abs(r - raw) <= 0.1);
  return snap ?? r2(raw);
}

export function registerFindings(bills: RegisterBill[], companyGstin: string): Finding[] {
  const out: Finding[] = [];
  const home = companyGstin.slice(0, 2);
  for (const bl of bills) {
    const area = bl.kind === "sales" || bl.kind === "credit_note" ? "sales" : "purchase";
    const what = `${bl.kind.replace("_", " ")} ${bl.ref || bl.number} (${bl.party || "no party"})`;
    const base = { area, date: bl.date, voucher: bl.number, party: bl.party, period: month(bl.date) } as const;
    const tax = bl.cgst + bl.sgst + bl.igst;
    if (!tax && !bl.rcm) continue; // exempt / nil / unregistered without tax: nothing to check here
    if (Math.abs(bl.cgst - bl.sgst) > 1)
      out.push({ ...base, key: `${area}:cgst_sgst:${bl.guid}`, check: "cgst_ne_sgst", severity: "high", title: "CGST and SGST not equal", detail: `${what}: CGST ${inr(bl.cgst)}, SGST ${inr(bl.sgst)}.`, amount: r2(bl.cgst - bl.sgst) });
    if (bl.igst > 0 && bl.cgst + bl.sgst > 0)
      out.push({ ...base, key: `${area}:mix:${bl.guid}`, check: "igst_mix", severity: "high", title: "IGST and CGST/SGST on the same bill", detail: `${what}: IGST ${inr(bl.igst)} with CGST ${inr(bl.cgst)} / SGST ${inr(bl.sgst)}.`, amount: r2(tax) });
    const otherState = bl.gstin && home && bl.gstin.slice(0, 2) !== home;
    const sameState = bl.gstin && home && bl.gstin.slice(0, 2) === home;
    if (otherState && bl.cgst + bl.sgst > 0 && !bl.igst)
      out.push({ ...base, key: `${area}:inter:${bl.guid}`, check: "inter_cgst", severity: "high", title: "Inter-state bill with CGST/SGST", detail: `${what}: party GSTIN ${bl.gstin} is of another state, so only IGST should be charged.`, amount: r2(bl.cgst + bl.sgst) });
    if (sameState && bl.igst > 0 && !(bl.cgst + bl.sgst))
      out.push({ ...base, key: `${area}:intra:${bl.guid}`, check: "intra_igst", severity: "high", title: "Same-state bill with IGST", detail: `${what}: party GSTIN ${bl.gstin} is of this state, so CGST + SGST should be charged, not IGST.`, amount: r2(bl.igst) });
    if (bl.taxable > 0) {
      const rate = effectiveRate(bl);
      // Each sales / purchase ledger names its rate ("5 GST ... SALE", "12 GST ... SALE"): the tax must be the sum of
      // each line x its rate, also on a bill with items at more than one rate
      if (bl.taxByLines !== null) {
        if (!near(bl.taxByLines, tax, Math.max(1, bl.taxable * 0.0005)))
          out.push({ ...base, key: `${area}:tax:${bl.guid}`, check: "tax_wrong", severity: "high", title: "Tax not equal to taxable value x rate", detail: `${what}: by the rates in the ${area === "sales" ? "sales" : "purchase"} ledgers the tax is ${inr(bl.taxByLines)}, but tax charged is ${inr(tax)}.`, amount: r2(tax - bl.taxByLines) });
      } else if (bl.ratesNamed.length === 1) {
        // With one rate in the tax ledgers' names: tax must be taxable x that rate
        const want = r2((bl.taxable * bl.ratesNamed[0]) / 100);
        if (!near(want, tax, Math.max(1, bl.taxable * 0.0005)))
          out.push({ ...base, key: `${area}:tax:${bl.guid}`, check: "tax_wrong", severity: "high", title: "Tax not equal to taxable value x rate", detail: `${what}: taxable ${inr(bl.taxable)} x ${bl.ratesNamed[0]}% = ${inr(want)}, but tax charged is ${inr(tax)}.`, amount: r2(tax - want) });
      } else if (!GST_RATES.includes(rate) && bl.ratesNamed.length === 0) {
        out.push({ ...base, key: `${area}:rate:${bl.guid}`, check: "rate_odd", severity: "medium", title: `Tax works out to ${rate}%, not a GST rate`, detail: `${what}: taxable ${inr(bl.taxable)}, tax ${inr(tax)}. Either the taxable value or the tax is wrong, or the bill has more than one rate.`, amount: r2(tax) });
      }
    } else {
      out.push({ ...base, key: `${area}:notaxable:${bl.guid}`, check: "no_taxable", severity: "medium", title: "Tax charged but no taxable value found", detail: `${what}: tax ${inr(tax)}; no sales / purchase / expense line found on the voucher.`, amount: r2(tax) });
    }
    if (area === "purchase" && bl.kind === "purchase" && !bl.gstin && tax > 0)
      out.push({ ...base, key: `purchase:nogstin:${bl.guid}`, check: "no_gstin", severity: "medium", title: "Input tax taken on a party without GSTIN", detail: `${what}: the party's ledger has no GSTIN, so this bill cannot appear in GSTR-2B.`, amount: r2(tax) });
  }
  return out;
}
