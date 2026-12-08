/* eslint-disable @typescript-eslint/no-explicit-any */
// Learns HOW SG's sales (and cash receipts) are entered in Tally from the
// vouchers already there: voucher types, ledgers per GST rate, round off,
// narration, bill-wise, cash memo party, cash receipt (sg/learner.py)
import { Tree, taxKind } from "./tree";
import { Counter, Counters, round } from "./util";

export const STD_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 9, 12, 14, 18, 28, 40];
// Columns of the 'Ledgers per GST rate' table; transport = transport billed
// to the customer at that rate
export const RATE_MAP_KEYS = ["sales", "sales_igst", "cgst", "sgst", "igst", "transport"] as const;

export function rateInName(name: unknown): number | null {
  const s = String(name ?? "");
  let m = /(\d+(?:\.\d+)?)\s*%/.exec(s);
  if (m) return Number(m[1]);
  m = /@\s*(\d+(?:\.\d+)?)/.exec(s);
  return m ? Number(m[1]) : null;
}

export function snapRate(r: number): number {
  let best = STD_RATES[0];
  for (const s of STD_RATES) if (Math.abs(s - r) < Math.abs(best - r)) best = s;
  return Math.abs(best - r) <= 0.6 ? best : round(r, 2);
}

export function rkey(r: unknown): string {
  const n = Number(r ?? 0) || 0;
  return Number.isInteger(n) ? String(n) : String(n);
}

export const isRoundoff = (name: unknown) => /round/i.test(String(name ?? ""));
export const isTransportName = (name: unknown) => /transport|freight|cartage|carriage/i.test(String(name ?? ""));

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function analyseVoucher(v: any, tree: Tree) {
  let party: string = v.party || (v.ledgers.find((le: any) => le.is_party)?.ledger ?? "");
  if (!party && v.ledgers.length) {
    const dr = v.ledgers.filter((le: any) => le.amount < 0);
    party = dr.length ? dr[0].ledger : "";
  }
  const sales = new Map<string, number>();
  const transport = new Map<string, number>();
  const taxes: any[] = [],
    rnd: any[] = [],
    other: any[] = [];
  const addTo = (m: Map<string, number>, k: string, a: number) => m.set(k, (m.get(k) ?? 0) + a);
  for (const it of v.items) for (const a of it.allocations) addTo(sales, a.ledger, Math.abs(a.amount));
  for (const le of v.ledgers) {
    const n = le.ledger;
    if (n === party) continue;
    if (isRoundoff(n)) rnd.push(le);
    // transport billed to the customer (SG: 'Transportation Charges 5% SALES') is kept apart
    else if (tree.isSales(n) && isTransportName(n)) addTo(transport, n, Math.abs(le.amount));
    else if (tree.isSales(n) && !v.items.length) addTo(sales, n, Math.abs(le.amount));
    else if (tree.isTax(n)) taxes.push(le);
    else if (tree.isSales(n)) addTo(sales, n, Math.abs(le.amount));
    else other.push(le);
  }
  return { party, sales, taxes, rnd, other, transport };
}

function template(text: string, number: string, party: string, buyer: string) {
  let s = text || "";
  if (!s) return "";
  if (number) s = s.replace(new RegExp(`(?<![\\w])${escRe(String(number))}(?![\\w])`, "g"), "{bill_no}");
  for (const p of [party, buyer]) if (p && p.length > 2) s = s.replace(new RegExp(escRe(p), "gi"), "{party}");
  s = s.replace(/\b\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, "{date}");
  s = s.replace(/\b\d{1,2}-[A-Za-z]{3}-\d{2,4}\b/g, "{date}");
  return s;
}

function numbering(numbers: string[]) {
  const nums = numbers.filter(Boolean).map(String);
  if (!nums.length) return {};
  const pats = new Counter<string>();
  for (const n of nums) {
    const m = /^(.*?)(\d+)(\D*)$/.exec(n);
    if (m) pats.add(JSON.stringify([m[1], m[3], m[2].startsWith("0") ? m[2].length : 0]));
  }
  if (!pats.size) return { examples: nums.slice(-5) };
  const [pre, suf, width] = JSON.parse(pats.mostCommon(1)[0][0]);
  return { prefix: pre, suffix: suf, width, examples: nums.slice(-5) };
}

export function learn(groups: any[], ledgers: any[], vtypes: any[], vouchers: any[], company: any = null) {
  const tree = new Tree(groups, ledgers);
  const vtParent = new Map<string, string>(vtypes.map((v) => [v.name, v.parent]));
  const rootType = (name: string) => {
    const seen = new Set<string>();
    let cur = name;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const p = vtParent.get(cur) ?? "";
      if (!p || p === cur) return cur;
      cur = p;
    }
    return cur;
  };
  const salesVts = vtypes.filter((v) => rootType(v.name).toLowerCase() === "sales");
  const receiptVts = vtypes.filter((v) => rootType(v.name).toLowerCase() === "receipt");
  const salesNames = new Set(salesVts.map((v) => v.name.toLowerCase()));
  const receiptNames = new Set(receiptVts.map((v) => v.name.toLowerCase()));
  const salesV = vouchers.filter((v) => salesNames.has(String(v.voucher_type).toLowerCase()));
  const receipts = vouchers.filter((v) => receiptNames.has(String(v.voucher_type).toLowerCase()));

  const cls = { credit: new Counters(), cash: new Counters() } as Record<string, Counters>;
  const rateVotes = { credit: new Counters(), cash: new Counters() } as Record<string, Counters>; // "kind|rate" -> ledger
  const genericTax = { credit: new Counters(), cash: new Counters() } as Record<string, Counters>;
  const narr = { credit: new Counter(), cash: new Counter() } as Record<string, Counter>;
  const narrBlank: Record<string, number> = { credit: 0, cash: 0 };
  const numbers: Record<string, Map<string, string[]>> = { credit: new Map(), cash: new Map() };
  const samples: any[] = [];
  const cashSalesIndex = new Map<string, [any, string, string][]>();
  const stateVotes = new Counter();
  const cmpGstin = new Counter();
  const kindOf = (name: string) => taxKind(tree.ledgers.get(name) ?? { name });

  const cashParty = (p: string) => !!(p && (tree.isCash(p) || /\bcash\b/i.test(p)));
  // SG enters cash memos like credit bills (Sales to the customer's own
  // ledger); only the number series tells them apart: credit 'SGIT/2627/12',
  // cash memos '12'
  const series = (n: unknown): string => {
    const m = /^(.*?)\d+(\D*)$/.exec(String(n ?? "").trim());
    return m ? JSON.stringify([m[1], m[2]]) : JSON.stringify([String(n ?? ""), ""]);
  };
  const PLAIN = JSON.stringify(["", ""]);
  let memoSeries: string | null = null;
  if (!salesV.some((v) => cashParty(analyseVoucher(v, tree).party))) {
    const sc = new Counter();
    for (const v of salesV) if (v.number) sc.add(series(v.number));
    const main = sc.size ? sc.mostCommon(1)[0][0] : null;
    if (main && main !== PLAIN && sc.get(PLAIN) >= 3) memoSeries = PLAIN;
  }

  for (const v of salesV) {
    const { party, sales, taxes, rnd, other, transport } = analyseVoucher(v, tree);
    const c = cashParty(party) || (memoSeries && series(v.number) === memoSeries) ? "cash" : "credit";
    const st = cls[c];
    st.of("voucher_type").add(v.voucher_type);
    st.of("mode").add(v.items.length ? "item" : "accounting");
    st.of("view").add(v.view || (v.is_invoice ? "Invoice Voucher View" : "Accounting Voucher View"));
    st.of("ledger_tag").add(v.ledgers.length ? v.ledgers[0].tag : "");
    if (party) {
      st.of("party").add(party);
      const ch = tree.chain(party);
      if (ch.length) st.of("party_group").add(ch[0]);
    }
    const pe = v.ledgers.find((le: any) => le.ledger === party);
    if (pe) {
      st.of("billalloc").add(pe.bills.length ? "yes" : "no");
      for (const b of pe.bills) {
        st.of("bill_type").add(b.type);
        st.of("bill_name_is_number").add(b.name === v.number ? "yes" : "no");
      }
    }
    for (const r of rnd) st.of("roundoff").add(r.ledger);
    for (const o of other) st.of("other").add(o.ledger);
    for (const it of v.items) {
      for (const g of it.godowns) st.of("godown").add(g);
      for (const b of it.batches) st.of("batch").add(b);
    }
    st.of("buyer_name").add(v.buyer_name ? "yes" : "no");
    if (v.company_gstin) cmpGstin.add(v.company_gstin);
    if (taxes.some((tx) => kindOf(tx.ledger) === "cgst")) {
      const pl = tree.ledgers.get(party);
      if (pl?.state) stateVotes.add(pl.state);
    }
    const tmpl = template(v.narration, v.number, party, v.buyer_name);
    if (tmpl) narr[c].add(tmpl);
    else narrBlank[c] += 1;
    const nl = numbers[c].get(v.voucher_type) ?? [];
    nl.push(v.number);
    numbers[c].set(v.voucher_type, nl);

    // transport ledger per GST rate: the rate in its name, else the highest goods rate
    const goodsRates = [...sales.keys()].map(rateInName).filter((r): r is number => r !== null);
    for (const tl of transport.keys()) {
      let r = rateInName(tl);
      if (r === null && goodsRates.length) r = Math.max(...goodsRates);
      if (r !== null) rateVotes[c].of(`transport|${rkey(snapRate(r))}`).add(tl);
      st.of("transport").add(tl);
    }
    // rates (transport is taxed at the same rate, so it counts in the taxable value)
    const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
    const taxable = sum(sales) + sum(transport);
    const taxTotal = taxes.filter((tx) => ["cgst", "sgst", "igst"].includes(kindOf(tx.ledger))).reduce((a, tx) => a + Math.abs(tx.amount), 0);
    const isIgst = taxes.some((tx) => kindOf(tx.ledger) === "igst");
    for (const sl of sales.keys()) {
      let r = rateInName(sl);
      if (r === null && sales.size === 1 && taxable) r = snapRate((taxTotal / taxable) * 100);
      if (r !== null) rateVotes[c].of(`${isIgst ? "sales_igst" : "sales"}|${rkey(r)}`).add(sl);
    }
    const singleRate = sales.size === 1 && taxable ? snapRate((taxTotal / taxable) * 100) : null;
    for (const tx of taxes) {
      const led = tree.ledgers.get(tx.ledger) ?? { name: tx.ledger };
      const k = taxKind(led);
      if (!["cgst", "sgst", "igst"].includes(k)) {
        if (k) st.of("other").add(tx.ledger);
        continue;
      }
      const r = rateInName(tx.ledger) || led.tax_rate || null;
      if (r) {
        const full = k === "cgst" || k === "sgst" ? r * 2 : r;
        rateVotes[c].of(`${k}|${rkey(snapRate(full))}`).add(tx.ledger);
      } else {
        genericTax[c].of(k).add(tx.ledger);
        if (singleRate !== null) rateVotes[c].of(`${k}|${rkey(singleRate)}`).add(tx.ledger);
      }
    }
    const total = pe ? Math.abs(pe.amount) : 0;
    if (party) {
      const key = `${v.date}|${round(total, 2)}`;
      const l = cashSalesIndex.get(key) ?? [];
      l.push([v, party, c]);
      cashSalesIndex.set(key, l);
    }
    samples.push({
      date: v.date,
      type: v.voucher_type,
      number: v.number,
      party,
      class: c,
      mode: v.items.length ? "item" : "accounting",
      total,
      narration: v.narration,
      lines: v.ledgers.map((le: any) => ({ ledger: le.ledger, dr: le.amount < 0 ? -le.amount : 0, cr: le.amount > 0 ? le.amount : 0 })),
      items: v.items.map((i: any) => ({ item: i.item, qty: i.qty, unit: i.unit, rate: i.rate, amount: i.amount, ledger: i.allocations[0]?.ledger ?? "" })),
    });
  }

  // receipts: how cash is received against sales
  const rc = new Counters();
  const receiptSamples: any[] = [];
  let linked = 0;
  for (const r of receipts) {
    const dr = r.ledgers.filter((le: any) => le.amount < 0);
    const cr = r.ledgers.filter((le: any) => le.amount > 0);
    const cashDr = dr.filter((le: any) => tree.isCash(le.ledger) || /\bcash\b/i.test(le.ledger));
    if (!cashDr.length) continue;
    rc.of("voucher_type").add(r.voucher_type);
    rc.of("cash_ledger").add(cashDr[0].ledger);
    rc.of("ledger_tag").add(r.ledgers[0].tag);
    for (const le of cr) {
      rc.of("credit_ledger").add(le.ledger);
      for (const b of le.bills) rc.of("bill_type").add(b.type);
    }
    const total = dr.reduce((a: number, le: any) => a - le.amount, 0);
    const tmpl = template(r.narration, cr.length && cr[0].bills.length ? cr[0].bills[0].name : "", cr.length ? cr[0].ledger : "", "");
    if (tmpl) rc.of("narration").add(tmpl);
    const match = cashSalesIndex.get(`${r.date}|${round(total, 2)}`);
    if (match && cr.length && match.some((m) => m[1] === cr[0].ledger)) {
      linked += 1;
      const sv = match.find((m) => m[1] === cr[0].ledger)!;
      rc.of("linked_party").add(cr[0].ledger);
      rc.of("linked_sales_type").add(sv[0].voucher_type);
    }
    if (receiptSamples.length < 100) {
      receiptSamples.push({
        date: r.date,
        type: r.voucher_type,
        number: r.number,
        narration: r.narration,
        total,
        lines: r.ledgers.map((le: any) => ({ ledger: le.ledger, dr: le.amount < 0 ? -le.amount : 0, cr: le.amount > 0 ? le.amount : 0, bills: le.bills })),
      });
    }
  }

  const top = (c: Counter | undefined, dflt = "") => (c && c.size ? c.mostCommon(1)[0][0] : dflt);

  const buildRateMap = (c: string) => {
    const rm: Record<string, Record<string, string>> = {};
    const votes = rateVotes[c];
    const rates = [...new Set(votes.keys().map((k) => k.split("|")[1]))].sort((a, b) => Number(a) - Number(b));
    for (const r of rates) {
      rm[r] = {};
      for (const k of RATE_MAP_KEYS) rm[r][k] = votes.has(`${k}|${r}`) ? top(votes.of(`${k}|${r}`)) : "";
    }
    const gen: Record<string, string> = {};
    for (const k of ["cgst", "sgst", "igst"]) gen[k] = genericTax[c].has(k) ? top(genericTax[c].of(k)) : "";
    const allSales = new Counter(),
      allTransport = new Counter();
    for (const key of votes.keys()) {
      const k = key.split("|")[0];
      if (k === "sales") allSales.update(votes.of(key));
      else if (k === "transport") allTransport.update(votes.of(key));
    }
    rm.default = { sales: top(allSales), sales_igst: "", ...gen, transport: top(allTransport) };
    for (const row of Object.values(rm)) {
      for (const k of ["cgst", "sgst", "igst"]) if (!row[k]) row[k] = rm.default[k] ?? "";
      if (!row.sales) row.sales = rm.default.sales;
    }
    return rm;
  };

  const debtorGroups = new Counter(),
    debtorBillwise = new Counter();
  for (const l of ledgers) {
    if (tree.under(l.name, "Sundry Debtors")) {
      debtorGroups.add(l.parent);
      debtorBillwise.add(l.billwise ? "yes" : "no");
    }
  }
  const cashLedgers = ledgers.filter((l) => tree.isCash(l.name)).map((l) => l.name);
  const get = (st: Counters, k: string) => (st.has(k) ? st.of(k) : undefined);

  const side = (c: string): Record<string, any> => {
    const st = cls[c];
    const vt = top(get(st, "voucher_type"), salesVts[0]?.name ?? "Sales");
    let nar = top(narr[c]);
    const nSeen = get(st, "voucher_type")?.total() ?? 0;
    // most bills have no narration (SG: 897 of 898): use the standard wording
    if (nSeen && narrBlank[c] * 2 > nSeen) nar = "";
    const num: Record<string, any> = {};
    for (const [k, v] of numbers[c]) num[k] = numbering(v);
    return {
      voucher_type: vt,
      mode: top(get(st, "mode"), "item"),
      view: top(get(st, "view"), "Invoice Voucher View"),
      ledger_tag: top(get(st, "ledger_tag"), "LEDGERENTRIES.LIST"),
      use_bill_allocation: top(get(st, "billalloc"), "yes") === "yes",
      bill_type: top(get(st, "bill_type"), "New Ref"),
      roundoff_ledger: top(get(st, "roundoff")),
      godown: top(get(st, "godown")),
      batch: top(get(st, "batch")),
      fill_buyer_name: top(get(st, "buyer_name"), "yes") === "yes",
      narration_template: nar || (c === "credit" ? "Being goods sold vide Bill No. {bill_no}" : "Being goods sold vide Cash Memo No. {bill_no} - {party}"),
      transport_ledgers: get(st, "transport")?.mostCommon(10) ?? [],
      rate_map: buildRateMap(c),
      numbering: num,
      count: nSeen,
      top_parties: get(st, "party")?.mostCommon(10) ?? [],
      other_ledgers: get(st, "other")?.mostCommon(15) ?? [],
    };
  };

  const credit = side("credit");
  credit.party_group = top(get(cls.credit, "party_group"), top(debtorGroups, "Sundry Debtors"));
  credit.new_ledger_billwise = top(debtorBillwise, "yes") === "yes";

  const cash = side("cash");
  const cashParties = get(cls.cash, "party");
  const ownLedgers = memoSeries !== null || (!!cashParties?.size && !cashParties.keys().some((p) => cashParty(p)));
  if (ownLedgers) {
    cash.party_ledger = "";
    cash.party_is_cash_ledger = false;
    // Sales to the customer's own ledger, then the Receipt closes that ledger
    cash.match_party_ledger = true;
    cash.told_apart_by = memoSeries !== null ? "number series" : "party ledger";
  } else {
    const cp = top(cashParties) || top(get(rc, "linked_party")) || (cashLedgers[0] ?? "Cash");
    cash.party_ledger = cp;
    cash.party_is_cash_ledger = !!(cp && tree.isCash(cp));
    cash.match_party_ledger = false;
  }
  cash.post_receipt = true;
  cash.receipt = {
    voucher_type: top(get(rc, "voucher_type"), receiptVts[0]?.name ?? "Receipt"),
    cash_ledger: top(get(rc, "cash_ledger"), cashLedgers[0] ?? "Cash"),
    ledger_tag: top(get(rc, "ledger_tag"), "ALLLEDGERENTRIES.LIST"),
    bill_type: top(get(rc, "bill_type"), "Agst Ref"),
    narration_template: top(get(rc, "narration"), "Cash received against Cash Memo No. {bill_no}"),
    linked_examples: linked,
    learned_from: get(rc, "voucher_type")?.total() ?? 0,
  };
  if (cash.party_is_cash_ledger) {
    cash.receipt.note =
      "In your Tally, cash memos are debited directly to a Cash ledger, so a separate receipt is not normally needed. Pick a customer / 'Cash Sales' party ledger above if you want Sales + Receipt pairs.";
  }
  // each side borrows what it has not seen from the other side
  for (const [a, b] of [
    [credit, cash],
    [cash, credit],
  ]) {
    for (const [rk, row] of Object.entries(b.rate_map as Record<string, Record<string, string>>)) {
      if (!(rk in a.rate_map)) a.rate_map[rk] = { ...row };
      else for (const [k, v] of Object.entries(row)) if (!a.rate_map[rk][k] && v) a.rate_map[rk][k] = v;
    }
    if (!a.roundoff_ledger) a.roundoff_ledger = b.roundoff_ledger;
  }
  const comp = { ...(company ?? {}) };
  if (!comp.gstin && cmpGstin.size) comp.gstin = top(cmpGstin);
  if (!comp.state && stateVotes.size) comp.state = top(stateVotes);
  samples.sort((p, q) => (q.date > p.date ? 1 : q.date < p.date ? -1 : 0));
  receiptSamples.sort((p, q) => (q.date > p.date ? 1 : q.date < p.date ? -1 : 0));
  return {
    company: comp,
    sales_voucher_types: salesVts.map((v) => v.name),
    receipt_voucher_types: receiptVts.map((v) => v.name),
    numbering_methods: Object.fromEntries([...salesVts, ...receiptVts].map((v) => [v.name, v.numbering ?? ""])),
    learned_from: { sales: salesV.length, receipts: receipts.length },
    credit,
    cash,
    charges: { freight: "", packing: "", discount: "", other: "", tcs: "" },
    samples: samples.slice(0, 60),
    receipt_samples: receiptSamples.slice(0, 30),
    learned_at: Date.now(),
  };
}
