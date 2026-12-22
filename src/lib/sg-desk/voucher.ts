/* eslint-disable @typescript-eslint/no-explicit-any */
// A checked bill becomes Tally XML following the learned pattern
// (sg/voucher_builder.py): plan() = the exact Dr/Cr lines shown on screen,
// salesXml / receiptXml = the vouchers, ledgerXml / itemXml = new masters.
import { PAY_MODES, activePayments, activeRule, paymentOf, ruleItem } from "./clients";
import { transportRate } from "./excel";
import { isTransportName } from "./learner";
import { stateCode, stateFromGstin } from "./matcher";
import { f2, r2, rkey } from "./util";
import { escapeXml as x } from "./xml";

const qtyText = (q: number) => (q ? q.toFixed(3).replace(/0+$/, "").replace(/\.$/, "") : "0");

export function fill(template: string, bill: any, partyLedger = ""): string {
  let d = String(bill.date ?? "");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (m) d = `${m[3]}-${m[2]}-${m[1]}`;
  let s = template || "";
  const vals: Record<string, string> = {
    "{bill_no}": String(bill.bill_no ?? ""),
    "{party}": String(bill.party?.name || partyLedger),
    "{date}": d,
    "{total}": f2(bill.total || 0),
    "{ledger}": partyLedger,
  };
  for (const [k, v] of Object.entries(vals)) s = s.split(k).join(v);
  return s;
}

export function isInterState(bill: any, profile: any): boolean {
  // Amrapali: the bill's own tick decides (CGST + SGST unless "IGST (outside state)" is ticked)
  if (typeof bill.igst_tick === "boolean") return bill.igst_tick;
  if ((bill.igst || 0) > 0) return true;
  if ((bill.cgst || 0) > 0 || (bill.sgst || 0) > 0) return false;
  const comp = profile.company ?? {};
  const cc = String(comp.gstin ?? "").slice(0, 2) || stateCode(comp.state ?? "");
  const p = bill.party ?? {};
  const pc = String(p.gstin ?? "").slice(0, 2) || stateCode(p.state ?? "");
  return !!(cc && pc && cc !== pc);
}

export function partyLedgerFor(bill: any, profile: any): string {
  const side = profile[bill.kind] ?? {};
  const m = bill.match?.ledger ?? "";
  if (bill.kind === "cash") {
    // each memo to the customer's own ledger (SG): never fall back to Cash
    if (side.match_party_ledger) return m || bill.party_ledger_override || "";
    return bill.party_ledger_override || side.party_ledger || "Cash";
  }
  // a customer without GSTIN not matched to a ledger of its own: the walk-in customers' ledger, when the pattern names one
  if (!m && !String(bill.party?.gstin ?? "").trim() && side.unregistered_ledger) return bill.party_ledger_override || side.unregistered_ledger;
  return m;
}

// 'Transportation Charges 18% SALES' for rate '18'; for no GST (null) a
// transport sales ledger with no rate in its name. Purchase-side never.
export function findTransportLedger(ledgers: Map<string, any>, rk: string | null): string {
  const found: string[] = [];
  const esc = rk ? rk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : "";
  for (const [n, l] of ledgers) {
    if (!isTransportName(n)) continue;
    if (!n.toLowerCase().includes("sale") && !String(l.parent ?? "").toLowerCase().includes("sale")) continue;
    const hasRate = /\d\s*%/.test(n);
    if (rk === null) {
      if (!hasRate) found.push(n);
    } else if (new RegExp(`(?<![\\d.])${esc}\\s*%`).test(n)) found.push(n);
  }
  return found.length ? found.sort()[0] : "";
}

export interface PlanLine {
  ledger: string;
  dr: number;
  cr: number;
  role: string;
}

export interface Plan {
  voucher_type: string;
  number: string;
  date: string;
  party_ledger: string;
  mode: string;
  view: string;
  ledger_tag: string;
  inter_state: boolean;
  narration: string;
  lines: PlanLine[];
  inventory: any[];
  bill_allocation: { name: string; type: string } | null;
  errors: string[];
  notes: string[];
  receipt: any | null;
}

const addTo = (m: Map<string, number>, k: string, v: number) => m.set(k, r2((m.get(k) ?? 0) + v));
const sumMap = (m: Map<string, number>) => [...m.values()].reduce((a, v) => a + v, 0);

export function plan(bill: any, profile: any, ledgers: Map<string, any>, items: Map<string, any>): Plan {
  const kind = bill.kind;
  const side = profile[kind] ?? {};
  const rm: Record<string, any> = side.rate_map ?? {};
  const errors: string[] = [],
    notes: string[] = [];
  const party = partyLedgerFor(bill, profile);
  if (!party) errors.push("Party ledger not selected.");
  else if (!ledgers.has(party)) errors.push(`Ledger '${party}' is not in Tally (read Tally again or create it).`);
  const inter = isInterState(bill, profile);
  const rmap = (r: unknown) => (r !== null && r !== undefined && rkey(r) in rm ? rm[rkey(r)] : rm.default ?? {});

  // sales lines
  let mode = side.mode ?? "item";
  const lines: any[] = bill.items ?? [];
  // the stock rule (Amrapali): item-wise, one stock item per GST rate, value only
  const rule = activeRule(side);
  if (rule) {
    mode = "item";
    notes.push(`Entered item-wise by the stock rule: ${[...new Set(lines.map((it) => `${rkey(it.gst_rate || 0)}% → ${ruleItem(rule, it.gst_rate || 0) || "?"}`))].join(", ")} (value only, no quantity).`);
  } else if (mode === "item" && !(lines.length && lines.every((it) => it.name && it.qty))) {
    mode = "accounting";
    notes.push(
      "No item details on this bill (rate-wise figures only), so it will be entered as an accounting invoice: sales ledger per GST rate. Type item names & quantities on the bill to enter it item-wise instead."
    );
  }
  const byLedger = new Map<string, number>();
  const inventory: any[] = [];
  const taxableByRate = new Map<string, number>();
  lines.forEach((it, idx) => {
    const n = idx + 1;
    const r = it.gst_rate || 0;
    const sl = it.sales_ledger || (inter && rmap(r).sales_igst) || rmap(r).sales || "";
    if (!sl) errors.push(`No sales ledger set for GST ${rkey(r)}% (Tally & Pattern > Ledgers per GST rate).`);
    else if (!ledgers.has(sl)) errors.push(`Sales ledger '${sl}' not found in Tally.`);
    const amt = r2(it.amount || 0);
    addTo(taxableByRate, rkey(r), amt);
    addTo(byLedger, sl, amt);
    if (rule) {
      const tname = ruleItem(rule, r);
      if (!tname) errors.push(`Line ${n}: the stock rule has no stock item for GST ${rkey(r)}% (Tally & Pattern → Stock rule).`);
      else if (!items.has(tname)) errors.push(`Line ${n}: stock item '${tname}' is not in Tally – Tally & Pattern → Stock rule → Create in Tally.`);
      const desc = [it.name, it.qty ? `${it.qty} ${it.unit || ""}`.trim() : ""].filter(Boolean).join(" ");
      inventory.push({ item: tname, qty: 0, unit: items.get(tname)?.unit || rule.unit || "Nos", rate: 0, discount_pct: 0, amount: amt, ledger: sl, godown: bill.godown || side.godown || "", batch: side.batch || "", desc });
    } else if (mode === "item") {
      const im = bill.item_matches?.[String(n - 1)] ?? {};
      const tname = im.item ?? "";
      if (!tname) errors.push(`Line ${n}: Tally stock item not selected for '${it.name}'.`);
      else if (!items.has(tname)) errors.push(`Line ${n}: stock item '${tname}' not in Tally.`);
      const unit = items.get(tname)?.unit || it.unit || "Nos";
      const gross = (it.qty || 0) * (it.rate || 0);
      const discPct = gross && it.discount ? Math.round(((it.discount || 0) / gross) * 100 * 10000) / 10000 : 0;
      const rate = it.rate || (it.qty ? r2(amt / it.qty) : 0);
      inventory.push({ item: tname, qty: it.qty || 0, unit, rate, discount_pct: discPct, amount: amt, ledger: sl, godown: bill.godown || side.godown || "", batch: side.batch || "" });
    }
  });
  if (!lines.length && bill.taxable) {
    addTo(byLedger, rm.default?.sales ?? "", bill.taxable);
    if (mode === "item") errors.push("Bill has no item lines but the pattern is item invoice.");
  }

  // tax lines (the bill's own tax figures, split per rate if ledgers differ)
  const taxLines = new Map<string, number>();
  const taxLedger = (rk: string, kt: string, why = "(Tally & Pattern > Ledgers per GST rate)") => {
    const led = (rm[rk] ?? rm.default ?? {})[kt] ?? "";
    if (!led) errors.push(`No ${kt.toUpperCase()} ledger set for ${rk}% ${why}.`);
    else if (!ledgers.has(led)) errors.push(`${kt.toUpperCase()} ledger '${led}' not found in Tally.`);
    return led;
  };
  for (const kt of inter ? ["igst"] : ["cgst", "sgst"]) {
    const totalT = r2(bill[kt] || 0);
    if (!totalT) continue;
    const lineTax = new Map<string, number>();
    for (const it of lines) addTo(lineTax, rkey(it.gst_rate || 0), it[kt] || 0);
    if (lineTax.size && Math.abs(sumMap(lineTax) - totalT) < 0.01) {
      for (const [rk, amt] of lineTax) {
        if (!amt) continue;
        addTo(taxLines, taxLedger(rk, kt), amt);
      }
      continue;
    }
    const expected = new Map<string, number>();
    for (const [rk, tv] of taxableByRate) expected.set(rk, (tv * Number(rk)) / 100 / (kt === "igst" ? 1 : 2));
    const expSum = sumMap(expected);
    let keys = [...expected.keys()].filter((k) => (expected.get(k) ?? 0) > 0);
    if (!keys.length) keys = expected.size ? [...expected.keys()] : ["default"];
    let run = 0;
    keys.forEach((rk, i) => {
      let amt: number;
      if (i === keys.length - 1) amt = r2(totalT - run);
      else {
        amt = expSum ? r2((totalT * (expected.get(rk) ?? 0)) / expSum) : 0;
        run += amt;
      }
      addTo(taxLines, taxLedger(rk, kt), amt);
    });
  }

  // transport typed on the bill screen: it is inside the Excel's taxable value
  // at its GST rate, so it is taken out of that rate's goods sales ledger and
  // goes to the transport ledger. Tax and total stay as on the bill.
  const transportLines = new Map<string, number>();
  const trAmt = r2(bill.transport || 0);
  if (trAmt) {
    const trRate = transportRate(bill);
    const rk = rkey(trRate);
    const atRate = r2(lines.filter((it) => rkey(it.gst_rate || 0) === rk).reduce((x, it) => x + (Number(it.amount) || 0), 0));
    if (trAmt < 0) errors.push("Transport amount cannot be minus.");
    else if (mode === "item") errors.push("This bill is entered item-wise: type the transport as its own line instead.");
    else if (trAmt > atRate + 0.005) errors.push(`Transport ${f2(trAmt)} is more than the bill's value at GST ${rk}% (${f2(atRate)}).`);
    else {
      let trLed = "";
      if (trRate) {
        trLed = rm[rk]?.transport || findTransportLedger(ledgers, rk);
        if (!trLed) errors.push(`No transport ledger for GST ${rk}% (Tally & Pattern > Ledgers per GST rate, column 'Transport').`);
      } else {
        trLed = side.transport_nogst_ledger || findTransportLedger(ledgers, null);
        if (!trLed) errors.push("No ledger for transport without GST (Tally & Pattern > 'Transport without GST').");
      }
      if (trLed) {
        if (!ledgers.has(trLed)) errors.push(`Transport ledger '${trLed}' not found in Tally.`);
        addTo(transportLines, trLed, trAmt);
        // take it out of the goods sales ledger(s) of that rate, largest first
        const goods = new Map<string, number>();
        for (const it of lines) {
          if (rkey(it.gst_rate || 0) !== rk) continue;
          const sl = it.sales_ledger || (inter && rmap(it.gst_rate || 0).sales_igst) || rmap(it.gst_rate || 0).sales || "";
          addTo(goods, sl, it.amount || 0);
        }
        let left = trAmt;
        for (const [sl, amt] of [...goods].sort((x, y) => y[1] - x[1])) {
          if (left <= 0) break;
          const take = r2(Math.min(left, amt));
          addTo(byLedger, sl, -take);
          if (!byLedger.get(sl)) byLedger.delete(sl);
          left = r2(left - take);
        }
      }
      notes.push(`Transport ${f2(trAmt)} is taken out of the GST ${rk}% value (${f2(atRate)} → goods ${f2(atRate - trAmt)}) and goes to '${trLed || "?"}'. Tax and total stay as in the Excel.`);
    }
  }
  if (inter && ((bill.cgst || 0) || (bill.sgst || 0))) errors.push("Bill has IGST and CGST/SGST together.");

  // charges
  const chargeLines = new Map<string, number>();
  for (const c of bill.charges ?? []) {
    if (!c.amount) continue;
    const led = c.ledger || profile.charges?.[c.key ?? ""] || "";
    if (!led) errors.push(`No ledger chosen for '${c.name}' (${f2(c.amount)}).`);
    else if (!ledgers.has(led)) errors.push(`Ledger '${led}' for ${c.name} not found in Tally.`);
    addTo(chargeLines, led, c.amount);
  }
  const ro = r2(bill.round_off || 0);
  const roLed = side.roundoff_ledger || "";
  if (ro && !roLed) errors.push(`Round-off ${f2(ro)} but no round-off ledger set (Tally & Pattern).`);
  else if (ro && !ledgers.has(roLed)) errors.push(`Round-off ledger '${roLed}' not found in Tally.`);
  if (Math.abs(ro) >= 1) notes.push(`Round-off is ${f2(ro)} (1 rupee or more) — the bill figures may be wrong.`);

  const total = r2(bill.total || 0);
  const crTotal = r2(sumMap(byLedger) + sumMap(transportLines) + sumMap(taxLines) + sumMap(chargeLines) + ro);
  if (Math.abs(crTotal - total) > 0.01) errors.push(`Voucher does not balance: credits ${f2(crTotal)} vs bill total ${f2(total)}.`);
  if (total <= 0) errors.push("Bill total is zero.");

  const out: PlanLine[] = [{ ledger: party, dr: total, cr: 0, role: "party" }];
  for (const [l, a] of byLedger) out.push({ ledger: l, dr: 0, cr: a, role: "sales" });
  for (const [l, a] of transportLines) out.push({ ledger: l, dr: 0, cr: a, role: "transport" });
  for (const [l, a] of taxLines) out.push({ ledger: l, dr: 0, cr: a, role: "tax" });
  for (const [l, a] of chargeLines) out.push({ ledger: l, dr: a >= 0 ? 0 : -a, cr: a >= 0 ? a : 0, role: "charge" });
  if (ro) out.push({ ledger: roLed, dr: ro < 0 ? -ro : 0, cr: ro > 0 ? ro : 0, role: "roundoff" });

  const pl = ledgers.get(party) ?? {};
  const useBills = !!((side.use_bill_allocation ?? true) && pl.billwise);
  const result: Plan = {
    voucher_type: side.voucher_type || "Sales",
    number: String(bill.bill_no ?? ""),
    date: String(bill.date ?? ""),
    party_ledger: party,
    mode,
    view: side.view || "Invoice Voucher View",
    ledger_tag: side.ledger_tag || (mode === "item" ? "LEDGERENTRIES.LIST" : "ALLLEDGERENTRIES.LIST"),
    inter_state: inter,
    narration:
      fill(bill.narration_override || side.narration_template || "", bill, party) + (bill.narration && !bill.narration_override ? ` ${bill.narration}` : ""),
    lines: out,
    inventory,
    bill_allocation: useBills ? { name: String(bill.bill_no ?? ""), type: side.bill_type || "New Ref" } : null,
    errors,
    notes,
    receipt: null,
  };

  // Amrapali's GST tick: say what it means for this bill
  if (typeof bill.igst_tick === "boolean") {
    const ps = stateFromGstin(String(bill.party?.gstin ?? ""));
    if (bill.igst_tick) notes.push("IGST (outside state) is ticked: the tax goes to IGST.");
    else if (bill.extra?.tax_type === "Central") notes.push("The summary says Tax Type Central, but IGST is not ticked: entered as CGST + SGST. Tick 'IGST (outside state)' if the bill charged IGST.");
    else if (ps && bill.extra?.pos && ps !== bill.extra.pos) notes.push(`Customer's GSTIN is of ${ps}; CGST + SGST charged, place of supply ${bill.extra.pos}. Tick 'IGST (outside state)' if the bill charged IGST.`);
  }

  // how the bill was paid (Amrapali): one receipt voucher, each way of payment to its ledger, the party credited
  const pay = activePayments(side);
  if (pay) {
    const { modes, unknown, received } = paymentOf(bill);
    for (const [k, amt] of unknown)
      errors.push(k === "card" ? `Card ${f2(amt)}: choose Credit Card or Debit Card (Payment received).` : `Payment '${k}' ${f2(amt)} is not one of Cash / UPI / Bank Transfer / Credit Card / Debit Card.`);
    if (received > total + 0.005) errors.push(`Payment received ${f2(received)} is more than the bill total ${f2(total)}.`);
    if (!received) notes.push(`No payment entered: a credit bill, ${f2(total)} stays due from '${party || "?"}'.`);
    else if (!unknown.length) {
      const lines: { ledger: string; dr: number; cr: number; mode: string }[] = [];
      for (const [k, amt] of modes) {
        const led = String(pay.ledgers[k] ?? "").trim();
        const label = PAY_MODES.find((m) => m.key === k)!.label;
        if (!led) errors.push(`No ledger set for ${label} (Tally & Pattern → Payment received).`);
        else if (!ledgers.has(led)) errors.push(`${label} ledger '${led}' is not in Tally (create it, or change it in Tally & Pattern → Payment received).`);
        else if (led === party) errors.push(`The party ledger is the ${label} ledger '${led}' itself: choose the customer's or the walk-in customers' ledger.`);
        const same = lines.find((l) => l.ledger === led);
        if (same) same.dr = r2(same.dr + amt);
        else lines.push({ ledger: led, dr: amt, cr: 0, mode: label });
      }
      const due = r2(total - received);
      if (due > 0.005) notes.push(`Received ${f2(received)}; ${f2(due)} stays due from '${party || "?"}' (credit).`);
      result.receipt = {
        voucher_type: pay.voucher_type || "Receipt",
        date: String(bill.date ?? ""),
        cash_ledger: lines[0]?.ledger ?? "",
        party_ledger: party,
        amount: received,
        ledger_tag: "ALLLEDGERENTRIES.LIST",
        narration: fill(pay.narration_template || "", bill, party) + ` (${modes.map(([k, a]) => `${PAY_MODES.find((m) => m.key === k)!.label} ${f2(a)}`).join(", ")})`,
        bill_allocation: useBills ? { name: String(bill.bill_no ?? ""), type: pay.bill_type || "Agst Ref" } : null,
        lines: [...lines, { ledger: party, dr: 0, cr: received, mode: "" }],
        modes: Object.fromEntries(modes),
      };
    }
    return result;
  }

  // cash receipt for cash memos
  if (kind === "cash" && side.post_receipt) {
    const rc = side.receipt ?? {};
    const cashLed = rc.cash_ledger || "Cash";
    if (party && party === cashLed) notes.push("Party ledger is the cash ledger itself, so no separate receipt is needed.");
    else {
      if (!ledgers.has(cashLed)) errors.push(`Cash ledger '${cashLed}' not found in Tally.`);
      result.receipt = {
        voucher_type: rc.voucher_type || "Receipt",
        date: String(bill.date ?? ""),
        cash_ledger: cashLed,
        party_ledger: party,
        amount: total,
        ledger_tag: rc.ledger_tag || "ALLLEDGERENTRIES.LIST",
        narration: fill(rc.narration_template || "", bill, party),
        bill_allocation: useBills ? { name: String(bill.bill_no ?? ""), type: rc.bill_type || "Agst Ref" } : null,
        lines: [
          { ledger: cashLed, dr: total, cr: 0 },
          { ledger: party, dr: 0, cr: total },
        ],
      };
    }
  }
  return result;
}

// ── XML ─────────────────────────────────────────────────────────────────────

function billAlloc(ba: any, amount: number) {
  if (!ba) return "";
  return `<BILLALLOCATIONS.LIST><NAME>${x(ba.name)}</NAME><BILLTYPE>${x(ba.type)}</BILLTYPE><AMOUNT>${f2(amount)}</AMOUNT></BILLALLOCATIONS.LIST>`;
}

// amount: Tally's sign (negative = debit)
function ledgerEntry(tag: string, ledger: string, amount: number, isParty = false, ba: any = null) {
  const deemed = amount < 0 ? "Yes" : "No";
  return (
    `<${tag}><LEDGERNAME>${x(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${deemed}</ISDEEMEDPOSITIVE>` +
    `<ISPARTYLEDGER>${isParty ? "Yes" : "No"}</ISPARTYLEDGER><ISLASTDEEMEDPOSITIVE>${deemed}</ISLASTDEEMEDPOSITIVE>` +
    `<AMOUNT>${f2(amount)}</AMOUNT>${billAlloc(ba, amount)}</${tag}>`
  );
}

// The company's GST registration: TallyPrime with registrations set up
// refuses a sales voucher (exception, no message) without it (1.0.4)
function companyGst(seller: any): string[] {
  const s = seller ?? {};
  const cg = s.gstin || "";
  const cs = s.state || stateFromGstin(cg) || "";
  const reg = s.gst_registration || (cs ? `${cs} Registration` : "");
  const out: string[] = [];
  if (reg) out.push(`<GSTREGISTRATION TAXTYPE="GST" TAXREGISTRATION="${x(cg)}">${x(reg)}</GSTREGISTRATION>`, `<VCHSTATUSTAXUNIT>${x(reg)}</VCHSTATUSTAXUNIT>`);
  if (cg) out.push(`<CMPGSTIN>${x(cg)}</CMPGSTIN>`, "<CMPGSTREGISTRATIONTYPE>Regular</CMPGSTREGISTRATIONTYPE>");
  if (cs) out.push(`<CMPGSTSTATE>${x(cs)}</CMPGSTSTATE>`);
  return out;
}

// alterGuid: change the voucher SG Desk entered earlier in place
function head(vtype: string, view: string, alterGuid = "") {
  if (alterGuid) return `<VOUCHER REMOTEID="${x(alterGuid)}" VCHTYPE="${x(vtype)}" ACTION="Alter" OBJVIEW="${x(view)}">`;
  return `<VOUCHER VCHTYPE="${x(vtype)}" ACTION="Create" OBJVIEW="${x(view)}">`;
}

export function salesXml(bill: any, p: Plan, ledgers: Map<string, any>, seller: any = null, alterGuid = ""): string {
  const party = bill.party ?? {};
  const pl = ledgers.get(p.party_ledger) ?? {};
  const d = p.date.replace(/-/g, "");
  const isCash = bill.kind === "cash";
  const buyer = party.name || p.party_ledger;
  const gstin = party.gstin || (isCash ? "" : pl.gstin || "");
  const state = party.state || stateFromGstin(gstin) || pl.state || "";
  let addr: string[] = String(party.address ?? "")
    .split("\n")
    .filter((a) => a.trim());
  if (!addr.length) addr = pl.address ?? [];
  const reg = gstin ? "Regular" : isCash ? "Unregistered/Consumer" : pl.reg_type || "Unregistered/Consumer";
  const itemMode = p.mode === "item";
  const view = itemMode ? p.view : p.view || "Accounting Voucher View";
  const xml: string[] = [head(p.voucher_type, view, alterGuid)];
  if (addr.length) {
    xml.push(`<ADDRESS.LIST TYPE="String">${addr.slice(0, 5).map((a) => `<ADDRESS>${x(a)}</ADDRESS>`).join("")}</ADDRESS.LIST>`);
    xml.push(`<BASICBUYERADDRESS.LIST TYPE="String">${addr.slice(0, 5).map((a) => `<BASICBUYERADDRESS>${x(a)}</BASICBUYERADDRESS>`).join("")}</BASICBUYERADDRESS.LIST>`);
  }
  xml.push(
    `<DATE>${d}</DATE>`,
    `<EFFECTIVEDATE>${d}</EFFECTIVEDATE>`,
    `<VOUCHERTYPENAME>${x(p.voucher_type)}</VOUCHERTYPENAME>`,
    `<VOUCHERNUMBER>${x(p.number)}</VOUCHERNUMBER>`,
    `<REFERENCE>${x(p.number)}</REFERENCE>`,
    `<PARTYLEDGERNAME>${x(p.party_ledger)}</PARTYLEDGERNAME>`,
    `<PARTYNAME>${x(buyer)}</PARTYNAME>`,
    `<BASICBUYERNAME>${x(buyer)}</BASICBUYERNAME>`,
    `<PARTYMAILINGNAME>${x(buyer)}</PARTYMAILINGNAME>`,
    `<GSTREGISTRATIONTYPE>${x(reg)}</GSTREGISTRATIONTYPE>`,
    "<COUNTRYOFRESIDENCE>India</COUNTRYOFRESIDENCE>"
  );
  xml.push(...companyGst(seller));
  if (gstin) xml.push(`<PARTYGSTIN>${x(gstin)}</PARTYGSTIN>`, `<CONSIGNEEGSTIN>${x(gstin)}</CONSIGNEEGSTIN>`);
  // place of supply: the buyer's state, unless the bill names another (a buyer from another state served at the shop)
  const pos = String(bill.extra?.pos || state);
  if (state) xml.push(`<STATENAME>${x(state)}</STATENAME>`, `<CONSIGNEESTATENAME>${x(state)}</CONSIGNEESTATENAME>`);
  if (pos) xml.push(`<PLACEOFSUPPLY>${x(pos)}</PLACEOFSUPPLY>`);
  if (party.pincode) xml.push(`<PARTYPINCODE>${x(party.pincode)}</PARTYPINCODE>`);
  const ex = bill.extra ?? {};
  if (ex.vehicle) xml.push(`<BASICSHIPVESSELNO>${x(ex.vehicle)}</BASICSHIPVESSELNO>`);
  if (ex.eway) xml.push(`<EWAYBILLDETAILS.LIST><BILLNUMBER>${x(ex.eway)}</BILLNUMBER></EWAYBILLDETAILS.LIST>`);
  xml.push(`<NARRATION>${x(p.narration)}</NARRATION>`, `<PERSISTEDVIEW>${x(view)}</PERSISTEDVIEW>`, "<ISINVOICE>Yes</ISINVOICE>");
  if (itemMode) {
    xml.push("<VCHENTRYMODE>Item Invoice</VCHENTRYMODE>");
    for (const inv of p.inventory) {
      const q = ` ${qtyText(inv.qty)} ${inv.unit}`;
      // value only (stock rule): no rate or quantity
      const qtyXml = inv.qty ? `<ACTUALQTY>${x(q)}</ACTUALQTY><BILLEDQTY>${x(q)}</BILLEDQTY>` : "";
      const rateXml = inv.qty ? `<RATE>${f2(inv.rate)}/${x(inv.unit)}</RATE>` : "";
      const descXml = inv.desc ? `<BASICUSERDESCRIPTION.LIST TYPE="String"><BASICUSERDESCRIPTION>${x(String(inv.desc).slice(0, 200))}</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>` : "";
      const disc = inv.discount_pct ? `<DISCOUNT>${inv.discount_pct}</DISCOUNT>` : "";
      const batch =
        inv.godown || inv.batch
          ? `<BATCHALLOCATIONS.LIST><GODOWNNAME>${x(inv.godown || "Main Location")}</GODOWNNAME><BATCHNAME>${x(inv.batch || "Primary Batch")}</BATCHNAME>` +
            `<AMOUNT>${f2(inv.amount)}</AMOUNT>${qtyXml}${disc}</BATCHALLOCATIONS.LIST>`
          : "";
      xml.push(
        `<ALLINVENTORYENTRIES.LIST>${descXml}<STOCKITEMNAME>${x(inv.item)}</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISLASTDEEMEDPOSITIVE>No</ISLASTDEEMEDPOSITIVE>` +
          `${rateXml}${disc}<AMOUNT>${f2(inv.amount)}</AMOUNT>${qtyXml}` +
          `${batch}<ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>${x(inv.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISLASTDEEMEDPOSITIVE>No</ISLASTDEEMEDPOSITIVE>` +
          `<AMOUNT>${f2(inv.amount)}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
      );
    }
  } else xml.push("<VCHENTRYMODE>Accounting Invoice</VCHENTRYMODE>");
  const tag = (view || "").toLowerCase().includes("invoice") ? "LEDGERENTRIES.LIST" : p.ledger_tag;
  for (const ln of p.lines) {
    if (ln.role === "sales" && itemMode) continue; // inside the inventory allocations
    const amt = ln.dr ? -ln.dr : ln.cr;
    const isParty = ln.role === "party";
    xml.push(ledgerEntry(tag, ln.ledger, amt, isParty, isParty ? p.bill_allocation : null));
  }
  xml.push("</VOUCHER>");
  return xml.join("");
}

// The party credited with what was received; debited: the cash ledger, or (Amrapali) each way of payment's ledger
export function receiptXml(r: any, alterGuid = ""): string {
  const d = String(r.date).replace(/-/g, "");
  const tag = r.ledger_tag;
  const debits: { ledger: string; dr: number }[] = (r.lines ?? []).filter((l: any) => l.dr > 0 && l.ledger !== r.party_ledger);
  if (!debits.length) debits.push({ ledger: r.cash_ledger, dr: r.amount });
  return (
    head(r.voucher_type, "Accounting Voucher View", alterGuid) +
    `<DATE>${d}</DATE><EFFECTIVEDATE>${d}</EFFECTIVEDATE><VOUCHERTYPENAME>${x(r.voucher_type)}</VOUCHERTYPENAME>` +
    `<PARTYLEDGERNAME>${x(r.party_ledger)}</PARTYLEDGERNAME><NARRATION>${x(r.narration)}</NARRATION>` +
    "<PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>" +
    ledgerEntry(tag, r.party_ledger, r.amount, true, r.bill_allocation) +
    debits.map((l) => ledgerEntry(tag, l.ledger, -l.dr, false)).join("") +
    "</VOUCHER>"
  );
}

export function ledgerXml(info: any, newFormat = true): string {
  const name = String(info.name).trim();
  const gstin = String(info.gstin ?? "").trim().toUpperCase();
  const state = info.state || stateFromGstin(gstin);
  const reg = gstin ? "Regular" : "Unregistered/Consumer";
  const addr = String(info.address ?? "")
    .replace(/,\n/g, "\n")
    .split("\n")
    .map((a) => a.trim())
    .filter(Boolean);
  const addrXml = addr.length ? `<ADDRESS.LIST TYPE="String">${addr.slice(0, 5).map((a) => `<ADDRESS>${x(a)}</ADDRESS>`).join("")}</ADDRESS.LIST>` : "";
  const applicable = "20170701";
  const parts = [
    `<LEDGER NAME="${x(name)}" ACTION="Create">`,
    `<NAME.LIST TYPE="String"><NAME>${x(name)}</NAME></NAME.LIST>`,
    `<PARENT>${x(info.parent || "Sundry Debtors")}</PARENT>`,
    `<ISBILLWISEON>${info.billwise === false ? "No" : "Yes"}</ISBILLWISEON>`,
    "<AFFECTSSTOCK>No</AFFECTSSTOCK>",
    "<COUNTRYNAME>India</COUNTRYNAME>",
    `<MAILINGNAME>${x(info.mailing_name || name)}</MAILINGNAME>`,
  ];
  if (info.mobile) parts.push(`<LEDGERMOBILE>${x(info.mobile)}</LEDGERMOBILE>`);
  if (info.email) parts.push(`<EMAIL>${x(info.email)}</EMAIL>`);
  if (gstin && gstin.length >= 12) parts.push(`<INCOMETAXNUMBER>${x(gstin.slice(2, 12))}</INCOMETAXNUMBER>`);
  parts.push(addrXml, `<LEDSTATENAME>${x(state)}</LEDSTATENAME>`, `<GSTREGISTRATIONTYPE>${x(reg)}</GSTREGISTRATIONTYPE>`, `<PINCODE>${x(info.pincode ?? "")}</PINCODE>`);
  if (gstin) parts.push(`<PARTYGSTIN>${x(gstin)}</PARTYGSTIN>`);
  if (newFormat) {
    parts.push(
      `<LEDGSTREGDETAILS.LIST><APPLICABLEFROM>${applicable}</APPLICABLEFROM><GSTREGISTRATIONTYPE>${x(reg)}</GSTREGISTRATIONTYPE><PLACEOFSUPPLY>${x(state)}</PLACEOFSUPPLY>` +
        (gstin ? `<GSTIN>${x(gstin)}</GSTIN>` : "") +
        "</LEDGSTREGDETAILS.LIST>"
    );
    parts.push(
      `<LEDMAILINGDETAILS.LIST>${addrXml}<APPLICABLEFROM>${applicable}</APPLICABLEFROM><PINCODE>${x(info.pincode ?? "")}</PINCODE>` +
        `<MAILINGNAME>${x(info.mailing_name || name)}</MAILINGNAME><STATE>${x(state)}</STATE><COUNTRY>India</COUNTRY></LEDMAILINGDETAILS.LIST>`
    );
  }
  parts.push("</LEDGER>");
  return parts.join("");
}

export function itemXml(info: any): string {
  const name = String(info.name).trim();
  return (
    `<STOCKITEM NAME="${x(name)}" ACTION="Create"><NAME.LIST TYPE="String"><NAME>${x(name)}</NAME></NAME.LIST>` +
    `<PARENT>${x(info.parent ?? "")}</PARENT><BASEUNITS>${x(info.unit || "Nos")}</BASEUNITS>` +
    (info.hsn ? `<HSNCODE>${x(info.hsn)}</HSNCODE>` : "") +
    "</STOCKITEM>"
  );
}

// An import request; body = TALLYMESSAGE elements (or one object, wrapped)
export function envelope(report: string, body: string, company: string | null = null): string {
  const comp = company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${x(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : "";
  return (
    `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>${report}</REPORTNAME>${comp}</REQUESTDESC>` +
    `<REQUESTDATA>${body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`
  );
}

export const message = (obj: string) => `<TALLYMESSAGE xmlns:UDF="TallyUDF">${obj}</TALLYMESSAGE>`;

export function importRequest(report: string, obj: string, company: string | null) {
  return envelope(report, message(obj), company);
}
