// GST working for a monthly filer (docs/AUDIT_DESK.md "GST"): the GSTR-2B follow-up lists (cleared by themselves when
// a bill is entered or appears in a later 2B), RCM by expense (transport, rent, advocate ...), the 3B working and
// the GSTR-1 working (from Marg when its file is today's, else from Tally), and the filed GSTR-1 JSON against Marg.
// Pure: src/lib/audit/server.ts loads and stores.
import { booksFor, GST_RATES, invKey, lineRate, month, near, partyOf, r2, Tree } from "./books";
import { match2b, type B2bDoc } from "./gstr2b";
import type { SaleDoc } from "./gst-returns";
import type { RegisterBill } from "./registers";
import type { AuditSettings, Books, Finding } from "./types";

const tax = (r: { igst: number; cgst: number; sgst: number }) => r2(r.igst + r.cgst + r.sgst);
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const monthEnd = (ym: string) => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);

// ------------------------------------------------------------------ the 2B follow-up lists

export type TrackSide = "not_in_books" | "not_in_2b";

export interface TrackItem {
  id: string; // stays the same: side + GSTIN + invoice key
  side: TrackSide;
  gstin: string;
  party: string;
  invNo: string;
  date: string;
  taxable: number;
  tax: number;
  period: string; // the 2B month it is about (not_in_books) / the bill's month (not_in_2b)
  since: string; // the day it was first found
  status: "open" | "cleared";
  clearedOn?: string;
  how?: string; // "entered in Tally (voucher 123 of 15-Dec)" / "appeared in the 2B of 2026-12"
  mailed?: string[]; // ISO times it was mailed to the client's staff
}

export const KEEP_CLEARED_DAYS = 61; // cleared items stay on the list two months, with how they were cleared

export function lastPeriodEnd(docs: B2bDoc[]): string | null {
  const ps = docs.map((d) => d.period).filter(Boolean).sort();
  return ps.length ? monthEnd(ps[ps.length - 1]) : null;
}

/**
 * Today's lists from every loaded 2B and the books, merged with yesterday's: what is no longer missing is marked
 * cleared today (with how), new gaps are added, cleared ones older than two months drop off.
 * `bills` should cover the same financial year(s) as the 2Bs.
 */
export function track2b(prev: TrackItem[], bills: RegisterBill[], docs: B2bDoc[], today: string): TrackItem[] {
  const rows = match2b(bills, docs);
  const upTo = lastPeriodEnd(docs);
  const now = new Map<string, TrackItem>();
  for (const r of rows) {
    if (r.status === "2b_only" && r.doc && r.doc.itcAvailable && !r.doc.rcm) {
      const d = r.doc;
      const id = `nb:${d.gstin}:${invKey(d.invNo)}`;
      now.set(id, { id, side: "not_in_books", gstin: d.gstin, party: d.supplier || d.gstin, invNo: d.invNo, date: d.date, taxable: d.taxable, tax: tax(d), period: d.period, since: today, status: "open" });
    }
    // a bill dated after the last 2B loaded cannot be in a 2B yet
    if (r.status === "books_only" && r.bill && r.bill.gstin && upTo && r.bill.date <= upTo) {
      const b = r.bill;
      const id = `n2:${b.gstin}:${invKey(b.ref)}`;
      now.set(id, { id, side: "not_in_2b", gstin: b.gstin, party: b.party, invNo: b.ref, date: b.date, taxable: b.taxable, tax: tax(b), period: month(b.date), since: today, status: "open" });
    }
  }
  const matchedBy = new Map<string, RegisterBill>();
  const matchedDoc = new Map<string, B2bDoc>();
  for (const r of rows) {
    if (r.bill && r.doc) {
      matchedBy.set(`nb:${r.doc.gstin}:${invKey(r.doc.invNo)}`, r.bill);
      matchedDoc.set(`n2:${r.bill.gstin}:${invKey(r.bill.ref)}`, r.doc);
    }
  }
  const out: TrackItem[] = [];
  const seen = new Set<string>();
  for (const p of prev) {
    seen.add(p.id);
    const still = now.get(p.id);
    if (p.status === "open") {
      if (still) out.push({ ...p, taxable: still.taxable, tax: still.tax });
      else {
        const bill = matchedBy.get(p.id), doc = matchedDoc.get(p.id);
        const how = bill ? `entered in Tally: voucher ${bill.number} of ${bill.date}` : doc ? `appeared in the 2B of ${doc.period}` : "no longer in the books or 2B (deleted or changed)";
        out.push({ ...p, status: "cleared", clearedOn: today, how });
      }
    } else if (still) out.push({ ...still, since: p.since, mailed: p.mailed }); // back again
    else if (addDays(p.clearedOn ?? today, KEEP_CLEARED_DAYS) >= today) out.push(p);
  }
  for (const [id, it] of now) if (!seen.has(id)) out.push(it);
  return out.sort((a, b) => a.side.localeCompare(b.side) || a.date.localeCompare(b.date));
}

export function trackFindings(items: TrackItem[], today: string): Finding[] {
  return items
    .filter((i) => i.status === "open")
    .map((i) => {
      const age = Math.round((Date.parse(today) - Date.parse(i.since)) / 864e5);
      return {
        key: `purchase:track:${i.id}`,
        area: "purchase" as const,
        check: i.side === "not_in_books" ? "2b_not_in_books" : "2b_not_in_2b",
        severity: (i.side === "not_in_2b" || age > 30 ? "high" : "medium") as Finding["severity"],
        title: i.side === "not_in_books" ? "In GSTR-2B, bill not entered in Tally" : "In Tally, not in GSTR-2B: ask the supplier to file",
        detail: `${i.party} bill ${i.invNo} of ${i.date}: taxable ${i.taxable}, tax ${i.tax}${i.side === "not_in_books" ? ` (2B of ${i.period})` : ""}. On the list since ${i.since}.`,
        date: i.date,
        party: i.party,
        amount: i.tax,
        period: i.period,
      };
    });
}

// ------------------------------------------------------------------ RCM by expense

export type RcmKind = "transport" | "rent" | "advocate" | "security" | "other";
export interface RcmLedger { ledger: string; kind: RcmKind; rate: number }

export const RCM_DEFAULT_RATE: Record<RcmKind, number> = { transport: 5, rent: 18, advocate: 18, security: 18, other: 18 };

/** Ledgers that look like RCM expenses, for Settings to offer (Admin confirms). */
export function suggestRcmLedgers(b: Books): RcmLedger[] {
  const tree = new Tree(b.masters);
  const out: RcmLedger[] = [];
  for (const l of b.masters.ledgers) {
    if (tree.nature(l.name) !== "expense") continue;
    const n = l.name.toLowerCase();
    const kind: RcmKind | null = /transport|freight|cartage|carriage|gta|courier/.test(n) ? "transport" : /\brent\b|godown|godwon/.test(n) ? "rent" : /advocate|legal|lawyer/.test(n) ? "advocate" : /security guard|security service/.test(n) ? "security" : null;
    if (kind) out.push({ ledger: l.name, kind, rate: RCM_DEFAULT_RATE[kind] });
  }
  return out;
}

export interface RcmLine {
  guid: string;
  date: string;
  month: string;
  voucher: string;
  ledger: string;
  kind: RcmKind;
  party: string;
  gstin: string;
  amount: number;
  rate: number;
  rcm: number; // tax due under RCM (0 when the supplier charged GST itself)
  why: string;
  late?: boolean; // dated in a month already worked: carried to this month
}

/**
 * RCM due on the chosen expense ledgers. Transport: not when the transporter's bill (with GST) is in 2B. Rent: when
 * the landlord has no GSTIN. Advocate: always.
 */
export function rcmLines(b: Books, ledgers: RcmLedger[], from: string, to: string, docs: B2bDoc[]): RcmLine[] {
  const tree = new Tree(b.masters);
  const by = new Map(ledgers.map((l) => [l.ledger, l]));
  const out: RcmLine[] = [];
  for (const v of booksFor(b, from, to)) {
    for (const ln of v.lines) {
      const rule = by.get(ln.ledger);
      if (!rule || ln.amount <= 0) continue;
      const party = partyOf(tree, v) || "";
      const gstin = ((party && tree.ledger(party)?.gstin) || "").toUpperCase();
      let rcm = r2((ln.amount * rule.rate) / 100), why = "";
      if (rule.kind === "transport") {
        const in2b = !!gstin && docs.some((d) => d.gstin === gstin && !d.rcm && (invKey(d.invNo) === invKey(v.ref || v.number) || near(d.taxable, ln.amount, 1)));
        if (in2b) { rcm = 0; why = "transporter charged GST (bill in 2B)"; } else why = "GTA: RCM";
      } else if (rule.kind === "rent") {
        if (gstin) { rcm = 0; why = "landlord registered: charges GST"; } else why = "unregistered landlord: RCM";
      } else why = rule.kind === "advocate" ? "advocate / legal: RCM always" : "RCM";
      out.push({ guid: v.guid, date: v.date, month: month(v.date), voucher: v.number, ledger: ln.ledger, kind: rule.kind, party: party || ln.ledger, gstin, amount: r2(ln.amount), rate: rule.rate, rcm, why });
    }
  }
  return out;
}

/**
 * The month's RCM: its own lines plus any line of an earlier month not taken in that month's working (entered
 * late or changed). `taken` = the GUIDs already taken in a closed month.
 */
export function rcmMonth(all: RcmLine[], ym: string, taken: Set<string>): RcmLine[] {
  return all.filter((l) => l.month === ym || (l.month < ym && !taken.has(l.guid))).map((l) => (l.month < ym ? { ...l, late: true } : l));
}

// ------------------------------------------------------------------ 3B working

export interface Heads { igst: number; cgst: number; sgst: number }
export interface Working3b {
  month: string;
  outward: { taxable: number } & Heads; // sales less credit notes, from the books
  rcmOut: { taxable: number } & Heads; // RCM liability
  itc2b: Heads; // every bill in the month's 2B with input tax available: taken in full, nothing held back
  itcRcm: Heads; // RCM paid is input tax too
  itc: Heads; // total claimed
  payable: Heads; // after set-off, in cash
  creditLeft: Heads;
  // for information: 2B bills not yet in the books (taken in the input tax above: enter them in Tally) and books'
  // bills not in 2B (not claimed: the supplier must file)
  notInBooks: { count: number } & Heads;
  notIn2b: { count: number } & Heads;
  ineligible: Heads; // 2B marks the input tax not available
  notes: string[];
}

const zero = (): Heads => ({ igst: 0, cgst: 0, sgst: 0 });
const add = (a: Heads, b: Heads) => ({ igst: r2(a.igst + b.igst), cgst: r2(a.cgst + b.cgst), sgst: r2(a.sgst + b.sgst) });

/** Set-off in the order the GST rules use: IGST credit first (IGST, then CGST, SGST); CGST credit to CGST then IGST; SGST to SGST then IGST. */
export function setOff(liab: Heads, cr: Heads): { payable: Heads; left: Heads } {
  const L = { ...liab }, C = { ...cr };
  const credit = (from: keyof Heads, to: keyof Heads) => { const x = Math.min(C[from], L[to]); C[from] -= x; L[to] -= x; };
  credit("igst", "igst"); credit("igst", "cgst"); credit("igst", "sgst");
  credit("cgst", "cgst"); credit("cgst", "igst");
  credit("sgst", "sgst"); credit("sgst", "igst");
  const rd = (h: Heads) => ({ igst: r2(h.igst), cgst: r2(h.cgst), sgst: r2(h.sgst) });
  return { payable: rd(L), left: rd(C) };
}

/**
 * The 3B working: outward supplies as per the books (sales less credit notes), RCM on the chosen ledgers, and input
 * tax as per the month's GSTR-2B in full (every bill with input tax available, whether entered in Tally or not:
 * nothing is held back). The filed 3B is then compared with this (compare3b).
 */
export function working3b(ym: string, bills: RegisterBill[], docs: B2bDoc[], rcm: RcmLine[], s: AuditSettings, openingCredit: Heads = zero()): Working3b {
  const notes: string[] = [];
  const out = { taxable: 0, ...zero() };
  for (const b of bills.filter((x) => month(x.date) === ym && (x.kind === "sales" || x.kind === "credit_note"))) {
    const sg = b.kind === "credit_note" ? -1 : 1;
    out.taxable += sg * b.taxable; out.igst += sg * b.igst; out.cgst += sg * b.cgst; out.sgst += sg * b.sgst;
  }
  const home = s.gstin.slice(0, 2);
  const rcmOut = { taxable: 0, ...zero() };
  for (const l of rcm.filter((x) => x.rcm > 0)) {
    rcmOut.taxable += l.amount;
    const inter = l.gstin && home && l.gstin.slice(0, 2) !== home;
    if (inter) rcmOut.igst += l.rcm; else { rcmOut.cgst += l.rcm / 2; rcmOut.sgst += l.rcm / 2; }
  }
  const month2b = docs.filter((d) => d.period === ym);
  let itc2b = zero(), ineligible = zero();
  for (const d of month2b) {
    if (d.rcm) continue; // RCM bills: the tax is paid in cash (RCM working) and taken back from there
    const h = { igst: d.igst, cgst: d.cgst, sgst: d.sgst };
    if (d.itcAvailable) itc2b = add(itc2b, h); else ineligible = add(ineligible, h);
  }
  const rows = match2b(bills, month2b);
  const notInBooks = { count: 0, ...zero() }, notIn2b = { count: 0, ...zero() };
  for (const r of rows) {
    if (r.status === "2b_only" && r.doc && r.doc.itcAvailable && !r.doc.rcm) { notInBooks.count++; notInBooks.igst += r.doc.igst; notInBooks.cgst += r.doc.cgst; notInBooks.sgst += r.doc.sgst; }
    if (r.status === "books_only" && r.bill && month(r.bill.date) === ym) { notIn2b.count++; notIn2b.igst += r.bill.igst; notIn2b.cgst += r.bill.cgst; notIn2b.sgst += r.bill.sgst; }
  }
  const itcRcm = { igst: r2(rcmOut.igst), cgst: r2(rcmOut.cgst), sgst: r2(rcmOut.sgst) };
  const itc = add(add(itc2b, itcRcm), openingCredit);
  // RCM must be paid in cash: set off only the outward tax, then add RCM as cash
  const so = setOff({ igst: out.igst, cgst: out.cgst, sgst: out.sgst }, add(itc2b, openingCredit));
  const payable = add(so.payable, itcRcm);
  if (!month2b.length) notes.push(`No GSTR-2B of ${ym} yet: input tax shows nil until it is saved in Compliance (or loaded on the Client Documents tab).`);
  if (notInBooks.count) notes.push(`${notInBooks.count} bill(s) of the 2B are not yet entered in Tally. Their input tax is taken above as per 2B; get them entered in Tally.`);
  if (notIn2b.count) notes.push(`${notIn2b.count} purchase bill(s) of the month in the books are not in 2B: their input tax is not taken until the supplier files.`);
  const rd = <T extends object>(x: T): T => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, r2(v as number)])) as T;
  return { month: ym, outward: rd(out), rcmOut: rd(rcmOut), itc2b: rd(itc2b), itcRcm, itc: rd(itc), payable: rd(payable), creditLeft: so.left, notInBooks: rd(notInBooks), notIn2b: rd(notIn2b), ineligible: rd(ineligible), notes };
}

// ------------------------------------------------------------------ the filed GSTR-3B against the working

/** The filed 3B's figures, as Compliance read them from the 3B PDF (src/lib/gst-read). */
export interface Filed3b {
  outward: { taxable: number } & Heads; // 3.1(a)
  rcmInward: { taxable: number } & Heads; // 3.1(d)
  itcOther: Heads; // 4A(5): all other ITC (the 2B bills)
  itcRcm: Heads; // 4A(3)
  itcNet: Heads; // 4C
}

export interface Compare3bRow { label: string; working: { taxable?: number } & Heads; filed: { taxable?: number } & Heads; difference: { taxable?: number } & Heads; differs: boolean }

/** Head by head: the working (books + 2B) against what was filed. Difference = filed − working. */
export function compare3b(w: Working3b, f: Filed3b): Compare3bRow[] {
  const row = (label: string, a: { taxable?: number } & Heads, b: { taxable?: number } & Heads): Compare3bRow => {
    const difference = { igst: r2(b.igst - a.igst), cgst: r2(b.cgst - a.cgst), sgst: r2(b.sgst - a.sgst), ...(a.taxable !== undefined && b.taxable !== undefined ? { taxable: r2(b.taxable - a.taxable) } : {}) };
    const differs = Object.values(difference).some((v) => Math.abs(v as number) > 1);
    return { label, working: a, filed: b, difference, differs };
  };
  return [
    row("3.1(a) Outward taxable supplies", w.outward, f.outward),
    row("3.1(d) Inward supplies under RCM", w.rcmOut, f.rcmInward),
    row("4A(5) Input tax: all other (as per 2B)", w.itc2b, f.itcOther),
    row("4A(3) Input tax: RCM", w.itcRcm, f.itcRcm),
    row("Total input tax", { ...add(w.itc2b, w.itcRcm) }, f.itcNet),
  ];
}

export function compare3bFindings(rows: Compare3bRow[], ym: string): Finding[] {
  return rows.filter((r) => r.differs).map((r) => ({
    key: `gst:3b:${ym}:${r.label.slice(0, 6)}`,
    area: "gst" as const,
    check: "gstr3b_differs",
    severity: "high" as const,
    title: `GSTR-3B of ${ym}: ${r.label} differs from the books`,
    detail: `Filed − working: ${r.difference.taxable !== undefined ? `taxable ${r.difference.taxable}, ` : ""}IGST ${r.difference.igst}, CGST ${r.difference.cgst}, SGST ${r.difference.sgst}. Find the reason and correct it in the next 3B (or in the books).`,
    amount: r2(r.difference.igst + r.difference.cgst + r.difference.sgst),
    period: ym,
  }));
}

// ------------------------------------------------------------------ GSTR-1 working

export interface RateIssue {
  no: string;
  date: string;
  party: string;
  gstin: string;
  taxable: number;
  tax: number;
  rate: number; // what the bill works out to (tax / taxable)
  expected: number | null; // the tax it should carry, when the rates are known
  why: string;
}

export interface Gstr1Working {
  month: string;
  source: "marg" | "tally";
  b2b: { gstin: string; party: string; no: string; date: string; rate: number; taxable: number; igst: number; cgst: number; sgst: number }[];
  b2cs: { rate: number; inter: boolean; taxable: number; igst: number; cgst: number; sgst: number }[];
  cdnr: { gstin: string; party: string; no: string; date: string; rate: number; taxable: number; igst: number; cgst: number; sgst: number }[];
  cdnurTotal: number;
  docs: { series: string; from: string; to: string; count: number }[];
  totals: { taxable: number } & Heads;
  // bills whose tax is not taxable x a GST rate: wrong tax charged, to be corrected (bill by bill)
  rateIssues: RateIssue[];
  // the documents the working was made from (rate by rate), for the filed GSTR-1 comparison
  all: SaleDoc[];
}

const near1 = (a: number, b: number, taxable: number) => Math.abs(a - b) <= Math.max(1, Math.abs(taxable) * 0.0005);

/**
 * A Tally bill into GSTR-1 lines rate by rate. A bill with items at more than one rate (each sales ledger names its
 * rate: "5 GST ... SALE", "12 GST ... SALE") is split by its lines, so B2C small never shows a blended 5.22% or
 * 10.63%. Returns the lines and, when the tax is not what the rates give, why.
 */
export function splitBill(b: RegisterBill): { docs: SaleDoc[]; issue: RateIssue | null } {
  const kind: SaleDoc["kind"] = b.kind === "credit_note" ? "CN" : "INV";
  const tax = r2(b.igst + b.cgst + b.sgst);
  const inter = b.igst > 0;
  const one = (rate: number, taxable: number, t: number): SaleDoc => ({
    no: b.number, date: b.date, party: b.party, gstin: b.gstin, rate, taxable: r2(taxable), kind,
    igst: inter ? r2(t) : 0, cgst: inter ? 0 : r2(t / 2), sgst: inter ? 0 : r2(t / 2),
  });
  const raw = b.taxable ? (tax / b.taxable) * 100 : 0;
  const issue = (expected: number | null, why: string): RateIssue => ({ no: b.number, date: b.date, party: b.party, gstin: b.gstin, taxable: b.taxable, tax, rate: r2(raw), expected, why });
  // the sales lines with their rates (from the ledger names)
  const parts = new Map<number, number>();
  for (const l of b.lines) {
    if (!(l.amount < 0 ? kind === "INV" : kind === "CN")) continue;
    if (l.ledger === b.party) continue;
    // the tax ledgers ("Output IGST 18%") are not items; a sales ledger may carry GST in its name ("5 IGST SALES")
    if (!/sale/i.test(l.ledger) && /\b(c|s|i|ut)gst\b|\btax\b|output|cess|round/i.test(l.ledger)) continue;
    const r = lineRate(l.ledger);
    if (r === null) continue;
    parts.set(r, (parts.get(r) ?? 0) + Math.abs(l.amount));
  }
  if (!b.taxable) return { docs: [one(0, 0, tax)], issue: tax ? issue(null, "tax charged but no taxable value") : null };
  const partTotal = [...parts.values()].reduce((t, x) => t + x, 0);
  if (parts.size > 0 && near1(partTotal, b.taxable, b.taxable)) {
    const expected = r2([...parts].reduce((t, [r, v]) => t + (v * r) / 100, 0));
    const docs = [...parts].map(([r, v]) => one(r, v, (v * r) / 100));
    if (parts.size > 1 || !near1(expected, tax, b.taxable)) {
      // the actual tax spread over the rates in proportion, so the totals stay as in the books
      const k = expected ? tax / expected : 0;
      docs.forEach((d) => { d.igst = r2(d.igst * k); d.cgst = r2(d.cgst * k); d.sgst = r2(d.sgst * k); });
    }
    if (!near1(expected, tax, b.taxable)) return { docs, issue: issue(expected, `tax by the rates of the items is ${expected}, but ${tax} is charged`) };
    return { docs, issue: null };
  }
  const snap = GST_RATES.find((r) => Math.abs(r - raw) <= 0.1);
  if (snap !== undefined) return { docs: [one(snap, b.taxable, tax)], issue: null };
  return { docs: [one(r2(raw), b.taxable, tax)], issue: issue(null, parts.size > 1 ? "items at more than one rate, but the item values do not add up to the taxable value" : "tax is not taxable value x any GST rate: wrong rate or wrong tax on the bill") };
}

/** A Marg line (one rate of a bill): the tax must be its taxable value x its rate. */
function margIssue(d: SaleDoc): RateIssue | null {
  const tax = r2(d.igst + d.cgst + d.sgst);
  const raw = d.taxable ? (tax / d.taxable) * 100 : 0;
  if (!d.taxable) return null;
  const validRate = GST_RATES.includes(d.rate);
  const expected = validRate ? r2((d.taxable * d.rate) / 100) : null;
  if (validRate && near1(expected!, tax, d.taxable)) return null;
  return { no: d.no, date: d.date, party: d.party, gstin: d.gstin, taxable: d.taxable, tax, rate: r2(raw), expected, why: validRate ? `rate ${d.rate}% gives tax ${expected}, but ${tax} is charged` : `rate ${d.rate}% is not a GST rate` };
}

/** Bills of the month into GSTR-1 tables. Marg's docs when given (the latest file), else the Tally register. */
export function gstr1Working(ym: string, home: string, marg: SaleDoc[] | null, bills: RegisterBill[]): Gstr1Working {
  const rateIssues: RateIssue[] = [];
  let docs: SaleDoc[];
  if (marg?.length) {
    docs = marg.filter((d) => month(d.date) === ym);
    for (const d of docs) { const x = margIssue(d); if (x) rateIssues.push(x); }
  } else {
    docs = [];
    for (const b of bills.filter((x) => month(x.date) === ym && (x.kind === "sales" || x.kind === "credit_note"))) {
      const sp = splitBill(b);
      docs.push(...sp.docs);
      if (sp.issue) rateIssues.push(sp.issue);
    }
  }
  const w: Gstr1Working = { month: ym, source: marg?.length ? "marg" : "tally", b2b: [], b2cs: [], cdnr: [], cdnurTotal: 0, docs: [], totals: { taxable: 0, ...zero() }, rateIssues, all: docs };
  const b2cs = new Map<string, Gstr1Working["b2cs"][number]>();
  for (const d of docs) {
    const row = { gstin: d.gstin, party: d.party, no: d.no, date: d.date, rate: d.rate, taxable: d.taxable, igst: d.igst, cgst: d.cgst, sgst: d.sgst };
    const sg = d.kind === "CN" ? -1 : 1;
    w.totals.taxable += sg * d.taxable; w.totals.igst += sg * d.igst; w.totals.cgst += sg * d.cgst; w.totals.sgst += sg * d.sgst;
    if (d.kind === "CN") { if (d.gstin) w.cdnr.push(row); else w.cdnurTotal += d.taxable; continue; }
    if (d.gstin) { w.b2b.push(row); continue; }
    const inter = d.igst > 0;
    const k = `${d.rate}|${inter}`;
    const cur = b2cs.get(k) ?? { rate: d.rate, inter, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
    cur.taxable += d.taxable; cur.igst += d.igst; cur.cgst += d.cgst; cur.sgst += d.sgst;
    b2cs.set(k, cur);
  }
  w.b2cs = [...b2cs.values()].map((x) => ({ ...x, taxable: r2(x.taxable), igst: r2(x.igst), cgst: r2(x.cgst), sgst: r2(x.sgst) })).sort((a, b) => a.rate - b.rate);
  // document summary: number series = the invoice no. without its last number
  const series = new Map<string, Set<string>>();
  for (const d of docs.filter((x) => x.kind === "INV")) {
    const s = d.no.replace(/\d+$/, "") || "(no prefix)";
    series.set(s, (series.get(s) ?? new Set()).add(d.no));
  }
  for (const [s, set] of series) {
    const sorted = [...set].sort((a, b) => (Number(a.match(/\d+$/)?.[0]) || 0) - (Number(b.match(/\d+$/)?.[0]) || 0));
    w.docs.push({ series: s, from: sorted[0], to: sorted[sorted.length - 1], count: set.size });
  }
  w.totals = { taxable: r2(w.totals.taxable), igst: r2(w.totals.igst), cgst: r2(w.totals.cgst), sgst: r2(w.totals.sgst) };
  w.cdnurTotal = r2(w.cdnurTotal);
  void home;
  return w;
}

export function rateIssueFindings(list: RateIssue[], ym: string): Finding[] {
  return list.map((x) => ({
    key: `sales:gstrate:${invKey(x.no)}:${x.date}`,
    area: "sales" as const,
    check: "gst_rate_wrong",
    severity: "high" as const,
    title: "Wrong GST rate / tax on a sales bill",
    detail: `Bill ${x.no} of ${x.date}${x.party ? ` (${x.party})` : ""}: taxable ${x.taxable}, tax ${x.tax} (works out to ${x.rate}%). ${x.why}. Correct the bill${ym ? ` (and GSTR-1 of ${ym} if already filed)` : ""}.`,
    date: x.date,
    voucher: x.no,
    party: x.party,
    amount: x.expected === null ? x.tax : r2(x.tax - x.expected),
    period: ym,
  }));
}

// ------------------------------------------------------------------ GSTR-1: books against the filed return

export interface G1Totals { b2b: { taxable: number; tax: number; count: number }; b2c: { taxable: number; tax: number }; notes: { taxable: number; tax: number; count: number }; total: { taxable: number; tax: number } }

export function g1Totals(docs: SaleDoc[]): G1Totals {
  const t: G1Totals = { b2b: { taxable: 0, tax: 0, count: 0 }, b2c: { taxable: 0, tax: 0 }, notes: { taxable: 0, tax: 0, count: 0 }, total: { taxable: 0, tax: 0 } };
  const bills = new Set<string>(), notes = new Set<string>();
  for (const d of docs) {
    const x = tax(d), sg = d.kind === "CN" ? -1 : 1;
    if (d.kind === "CN") { t.notes.taxable += d.taxable; t.notes.tax += x; notes.add(invKey(d.no)); }
    else if (d.gstin) { t.b2b.taxable += d.taxable; t.b2b.tax += x; bills.add(invKey(d.no)); }
    else { t.b2c.taxable += d.taxable; t.b2c.tax += x; }
    t.total.taxable += sg * d.taxable; t.total.tax += sg * x;
  }
  t.b2b.count = bills.size; t.notes.count = notes.size;
  for (const k of ["b2b", "b2c", "notes", "total"] as const) { t[k].taxable = r2(t[k].taxable); t[k].tax = r2(t[k].tax); }
  return t;
}

/** A filed GSTR-1 JSON (as downloaded from the portal) into documents; B2C small comes as one line per rate. */
export function parseGstr1(json: unknown): { docs: SaleDoc[]; period: string } {
  const root = (json ?? {}) as Record<string, unknown>;
  const fp = String(root.fp ?? root.ret_period ?? "");
  const period = /^\d{6}$/.test(fp) ? `${fp.slice(2)}-${fp.slice(0, 2)}` : "";
  const n = (v: unknown) => Number(v) || 0;
  const toDate = (s: unknown) => { const m = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(s ?? "")); return m ? `${m[3]}-${m[2]}-${m[1]}` : String(s ?? ""); };
  const out: SaleDoc[] = [];
  const items = (inv: Record<string, unknown>) => ((inv.itms ?? []) as Record<string, unknown>[]).map((i) => (i.itm_det ?? i) as Record<string, unknown>);
  for (const sup of (root.b2b ?? []) as Record<string, unknown>[]) {
    for (const inv of (sup.inv ?? []) as Record<string, unknown>[]) {
      for (const it of items(inv)) out.push({ no: String(inv.inum ?? ""), date: toDate(inv.idt), party: "", gstin: String(sup.ctin ?? "").toUpperCase(), rate: n(it.rt), taxable: n(it.txval), igst: n(it.iamt), cgst: n(it.camt), sgst: n(it.samt), kind: "INV" });
    }
  }
  for (const sup of (root.cdnr ?? []) as Record<string, unknown>[]) {
    for (const nt of (sup.nt ?? []) as Record<string, unknown>[]) {
      for (const it of items(nt)) out.push({ no: String(nt.nt_num ?? ""), date: toDate(nt.nt_dt), party: "", gstin: String(sup.ctin ?? "").toUpperCase(), rate: n(it.rt), taxable: n(it.txval), igst: n(it.iamt), cgst: n(it.camt), sgst: n(it.samt), kind: String(nt.ntty ?? "C") === "D" ? "INV" : "CN" });
    }
  }
  for (const r of (root.b2cs ?? []) as Record<string, unknown>[]) out.push({ no: `B2CS ${r.rt}% ${r.pos ?? ""}`, date: period ? `${period}-01` : "", party: "B2C", gstin: "", rate: n(r.rt), taxable: n(r.txval), igst: n(r.iamt), cgst: n(r.camt), sgst: n(r.samt), kind: "INV" });
  return { docs: out, period };
}

/** Filed GSTR-1 against the books (the latest Marg, else Tally): bill by bill for B2B and credit notes; totals for B2C. */
export function compareFiled(filed: SaleDoc[], marg: SaleDoc[], period: string, src = "Marg"): Finding[] {
  const out: Finding[] = [];
  const byNo = (xs: SaleDoc[]) => {
    const m = new Map<string, SaleDoc>();
    for (const d of xs) {
      const k = `${d.kind}|${invKey(d.no)}`;
      const c = m.get(k);
      m.set(k, c ? { ...c, taxable: c.taxable + d.taxable, igst: c.igst + d.igst, cgst: c.cgst + d.cgst, sgst: c.sgst + d.sgst } : { ...d });
    }
    return m;
  };
  const F = byNo(filed.filter((d) => d.gstin)), M = byNo(marg.filter((d) => d.gstin && month(d.date) === period));
  for (const [k, m] of M) {
    const f = F.get(k);
    if (!f) out.push({ key: `gst:filed:missing:${k}`, area: "gst", check: "gstr1_missing", severity: "high", title: `Bill in ${src}, not in the filed GSTR-1`, detail: `${m.kind === "CN" ? "Credit note" : "Bill"} ${m.no} of ${m.date} to ${m.gstin}: taxable ${m.taxable}, tax ${tax(m)}. Show it in the next GSTR-1 (or amend).`, date: m.date, voucher: m.no, amount: tax(m), period });
    else {
      const why: string[] = [];
      if (f.gstin !== m.gstin) why.push(`GSTIN (${src} ${m.gstin}, filed ${f.gstin})`);
      if (!near(f.taxable, m.taxable, 1)) why.push(`taxable (${src} ${r2(m.taxable)}, filed ${r2(f.taxable)})`);
      if (!near(tax(f), tax(m), 1)) why.push(`tax (${src} ${tax(m)}, filed ${tax(f)})`);
      if (why.length) out.push({ key: `gst:filed:diff:${k}`, area: "gst", check: "gstr1_differs", severity: "high", title: `Filed GSTR-1 differs from ${src}`, detail: `${m.no} of ${m.date}: ${why.join("; ")}. Amend in the next GSTR-1.`, date: m.date, voucher: m.no, amount: r2(tax(f) - tax(m)), period });
    }
  }
  for (const [k, f] of F) if (!M.has(k)) out.push({ key: `gst:filed:extra:${k}`, area: "gst", check: "gstr1_extra", severity: "high", title: `In the filed GSTR-1, not in ${src}`, detail: `${f.no} of ${f.date} to ${f.gstin}: taxable ${f.taxable}. Cancelled or changed in the books after filing?`, date: f.date, voucher: f.no, amount: tax(f), period });
  const b2cF = filed.filter((d) => !d.gstin), b2cM = marg.filter((d) => !d.gstin && month(d.date) === period);
  const sum = (xs: SaleDoc[]) => r2(xs.reduce((t, d) => t + (d.kind === "CN" ? -1 : 1) * d.taxable, 0));
  if (b2cM.length && !near(sum(b2cF), sum(b2cM), 10))
    out.push({ key: `gst:filed:b2c:${period}`, area: "gst", check: "gstr1_b2c", severity: "medium", title: `B2C sales in the filed GSTR-1 differ from ${src}`, detail: `Filed ${sum(b2cF)}, ${src} ${sum(b2cM)}.`, amount: r2(sum(b2cF) - sum(b2cM)), period });
  return out;
}

// ------------------------------------------------------------------ Marg: bills changed after the day they were made

export interface MargChange { no: string; date: string; what: "added" | "changed" | "removed"; before?: SaleDoc; after?: SaleDoc }

/** Yesterday's Marg sales book against today's: bills of earlier dates added, changed or removed. */
export function margChanges(before: SaleDoc[], after: SaleDoc[], firstNewDate: string): MargChange[] {
  const key = (d: SaleDoc) => `${d.kind}|${invKey(d.no)}`;
  const sumUp = (xs: SaleDoc[]) => {
    const m = new Map<string, SaleDoc>();
    for (const d of xs) {
      const c = m.get(key(d));
      m.set(key(d), c ? { ...c, taxable: r2(c.taxable + d.taxable), igst: r2(c.igst + d.igst), cgst: r2(c.cgst + d.cgst), sgst: r2(c.sgst + d.sgst) } : { ...d });
    }
    return m;
  };
  const A = sumUp(before), B = sumUp(after);
  const out: MargChange[] = [];
  for (const [k, b] of B) {
    const a = A.get(k);
    if (!a) { if (b.date < firstNewDate) out.push({ no: b.no, date: b.date, what: "added", after: b }); continue; }
    if (a.date !== b.date || a.gstin !== b.gstin || !near(a.taxable, b.taxable, 0.5) || !near(tax(a), tax(b), 0.5) || a.party !== b.party) out.push({ no: b.no, date: b.date, what: "changed", before: a, after: b });
  }
  const lastBefore = [...A.values()].map((d) => d.date).sort().pop() ?? "";
  for (const [k, a] of A) if (!B.has(k) && a.date <= lastBefore) out.push({ no: a.no, date: a.date, what: "removed", before: a });
  return out;
}

export function margChangeFindings(ch: MargChange[], at: string): Finding[] {
  return ch.map((c) => ({
    key: `gst:marg:${c.what}:${invKey(c.no)}:${(c.after ?? c.before)!.kind}`,
    area: "gst" as const,
    check: "marg_changed",
    severity: "high" as const,
    title: c.what === "added" ? "Back-dated bill added in Marg" : c.what === "removed" ? "Bill removed from Marg" : "Bill changed in Marg after it was made",
    detail:
      c.what === "changed"
        ? `${c.no} of ${c.date}: taxable ${c.before!.taxable} → ${c.after!.taxable}, tax ${tax(c.before!)} → ${tax(c.after!)}${c.before!.party !== c.after!.party ? `, party ${c.before!.party} → ${c.after!.party}` : ""}. Seen ${at.slice(0, 10)}. Update Tally (and GSTR-1 if filed).`
        : `${c.no} of ${c.date}: taxable ${(c.after ?? c.before)!.taxable}. Seen ${at.slice(0, 10)}. ${c.what === "added" ? "Enter it in Tally" : "Remove or cancel it in Tally"} (and GSTR-1 if filed).`,
    date: c.date,
    voucher: c.no,
    amount: tax((c.after ?? c.before)!),
    period: month(c.date),
  }));
}

/** Marg is "latest" only when its newest file came in today or yesterday (IST date). */
export function margFresh(lastAt: string | null, today: string): boolean {
  if (!lastAt) return false;
  const d = new Date(Date.parse(lastAt) + 330 * 60000).toISOString().slice(0, 10);
  return d >= addDays(today, -1);
}
