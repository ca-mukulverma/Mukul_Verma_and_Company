// GST working for a monthly filer (docs/AUDIT_DESK.md "GST"): the GSTR-2B follow-up lists (cleared by themselves when
// a bill is entered or appears in a later 2B), RCM by expense (transport, rent, advocate ...), the 3B working and
// the GSTR-1 working (from Marg when its file is today's, else from Tally), and the filed GSTR-1 JSON against Marg.
// Pure: src/lib/audit/server.ts loads and stores.
import { booksFor, GST_RATES, invKey, month, near, partyOf, r2, Tree } from "./books";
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
  itc2b: Heads; // 2B of the month, bill in the books
  itcLate: Heads; // earlier 2B bills entered in the books this month (cleared)
  itcRcm: Heads; // RCM paid is input tax too
  held: Heads; // 2B bills not in the books: not claimed
  itc: Heads; // total claimed
  payable: Heads; // after set-off, in cash
  creditLeft: Heads;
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

export function working3b(ym: string, bills: RegisterBill[], docs: B2bDoc[], track: TrackItem[], rcm: RcmLine[], s: AuditSettings, openingCredit: Heads = zero()): Working3b {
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
  const rows = match2b(bills, docs.filter((d) => d.period === ym));
  let itc2b = zero(), held = zero();
  for (const r of rows) {
    if (!r.doc || r.doc.rcm || !r.doc.itcAvailable) continue;
    const h = { igst: r.doc.igst, cgst: r.doc.cgst, sgst: r.doc.sgst };
    if (r.bill) itc2b = add(itc2b, h); else held = add(held, h);
  }
  // earlier 2B bills entered in the books this month: claim now
  let itcLate = zero();
  for (const t of track.filter((x) => x.side === "not_in_books" && x.status === "cleared" && x.period < ym && (x.clearedOn ?? "").slice(0, 7) === ym)) {
    const d = docs.find((x) => `nb:${x.gstin}:${invKey(x.invNo)}` === t.id);
    if (d) itcLate = add(itcLate, { igst: d.igst, cgst: d.cgst, sgst: d.sgst });
  }
  const itcRcm = { igst: r2(rcmOut.igst), cgst: r2(rcmOut.cgst), sgst: r2(rcmOut.sgst) };
  const itc = add(add(add(itc2b, itcLate), itcRcm), openingCredit);
  // RCM must be paid in cash: set off only the outward tax, then add RCM as cash
  const so = setOff({ igst: out.igst, cgst: out.cgst, sgst: out.sgst }, add(add(itc2b, itcLate), openingCredit));
  const payable = add(so.payable, itcRcm);
  if (!docs.some((d) => d.period === ym)) notes.push(`No GSTR-2B of ${ym} loaded: input tax shows nil until it is.`);
  if (held.igst + held.cgst + held.sgst > 0) notes.push("Bills in 2B but not in the books are held back until entered (they come into a later month's working).");
  const rd = <T extends object>(x: T): T => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, r2(v as number)])) as T;
  return { month: ym, outward: rd(out), rcmOut: rd(rcmOut), itc2b: rd(itc2b), itcLate: rd(itcLate), itcRcm, held: rd(held), itc: rd(itc), payable: rd(payable), creditLeft: so.left, notes };
}

// ------------------------------------------------------------------ GSTR-1 working

export interface Gstr1Working {
  month: string;
  source: "marg" | "tally";
  b2b: { gstin: string; party: string; no: string; date: string; rate: number; taxable: number; igst: number; cgst: number; sgst: number }[];
  b2cs: { rate: number; inter: boolean; taxable: number; igst: number; cgst: number; sgst: number }[];
  cdnr: { gstin: string; party: string; no: string; date: string; rate: number; taxable: number; igst: number; cgst: number; sgst: number }[];
  cdnurTotal: number;
  docs: { series: string; from: string; to: string; count: number }[];
  totals: { taxable: number } & Heads;
}

/** Bills of the month into GSTR-1 tables. Marg's docs when given (the latest file), else the Tally register. */
export function gstr1Working(ym: string, home: string, marg: SaleDoc[] | null, bills: RegisterBill[]): Gstr1Working {
  const docs: SaleDoc[] = marg?.length
    ? marg.filter((d) => month(d.date) === ym)
    : bills.filter((b) => month(b.date) === ym && (b.kind === "sales" || b.kind === "credit_note")).map((b) => ({
        no: b.number, date: b.date, party: b.party, gstin: b.gstin, rate: rateOf(b), taxable: b.taxable, cgst: b.cgst, sgst: b.sgst, igst: b.igst, kind: b.kind === "credit_note" ? "CN" : "INV",
      }));
  const w: Gstr1Working = { month: ym, source: marg?.length ? "marg" : "tally", b2b: [], b2cs: [], cdnr: [], cdnurTotal: 0, docs: [], totals: { taxable: 0, ...zero() } };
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
  const series = new Map<string, string[]>();
  for (const d of docs.filter((x) => x.kind === "INV")) {
    const s = d.no.replace(/\d+$/, "") || "(no prefix)";
    series.set(s, [...(series.get(s) ?? []), d.no]);
  }
  for (const [s, nos] of series) {
    const sorted = nos.sort((a, b) => (Number(a.match(/\d+$/)?.[0]) || 0) - (Number(b.match(/\d+$/)?.[0]) || 0));
    w.docs.push({ series: s, from: sorted[0], to: sorted[sorted.length - 1], count: nos.length });
  }
  w.totals = { taxable: r2(w.totals.taxable), igst: r2(w.totals.igst), cgst: r2(w.totals.cgst), sgst: r2(w.totals.sgst) };
  w.cdnurTotal = r2(w.cdnurTotal);
  void home;
  return w;
}

function rateOf(b: RegisterBill): number {
  if (!b.taxable) return 0;
  const raw = ((b.igst + b.cgst + b.sgst) / b.taxable) * 100;
  return GST_RATES.find((r) => Math.abs(r - raw) <= 0.2) ?? r2(raw);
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

/** Filed GSTR-1 against the latest Marg (bill by bill for B2B and credit notes; totals for B2C). */
export function compareFiled(filed: SaleDoc[], marg: SaleDoc[], period: string): Finding[] {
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
    if (!f) out.push({ key: `gst:filed:missing:${k}`, area: "gst", check: "gstr1_missing", severity: "high", title: "Bill in Marg, not in the filed GSTR-1", detail: `${m.kind === "CN" ? "Credit note" : "Bill"} ${m.no} of ${m.date} to ${m.gstin}: taxable ${m.taxable}, tax ${tax(m)}. Show it in the next GSTR-1 (or amend).`, date: m.date, voucher: m.no, amount: tax(m), period });
    else {
      const why: string[] = [];
      if (f.gstin !== m.gstin) why.push(`GSTIN (Marg ${m.gstin}, filed ${f.gstin})`);
      if (!near(f.taxable, m.taxable, 1)) why.push(`taxable (Marg ${r2(m.taxable)}, filed ${r2(f.taxable)})`);
      if (!near(tax(f), tax(m), 1)) why.push(`tax (Marg ${tax(m)}, filed ${tax(f)})`);
      if (why.length) out.push({ key: `gst:filed:diff:${k}`, area: "gst", check: "gstr1_differs", severity: "high", title: "Filed GSTR-1 differs from Marg", detail: `${m.no} of ${m.date}: ${why.join("; ")}. Amend in the next GSTR-1.`, date: m.date, voucher: m.no, amount: r2(tax(f) - tax(m)), period });
    }
  }
  for (const [k, f] of F) if (!M.has(k)) out.push({ key: `gst:filed:extra:${k}`, area: "gst", check: "gstr1_extra", severity: "high", title: "In the filed GSTR-1, not in Marg", detail: `${f.no} of ${f.date} to ${f.gstin}: taxable ${f.taxable}. Cancelled in Marg after filing?`, date: f.date, voucher: f.no, amount: tax(f), period });
  const b2cF = filed.filter((d) => !d.gstin), b2cM = marg.filter((d) => !d.gstin && month(d.date) === period);
  const sum = (xs: SaleDoc[]) => r2(xs.reduce((t, d) => t + (d.kind === "CN" ? -1 : 1) * d.taxable, 0));
  if (b2cM.length && !near(sum(b2cF), sum(b2cM), 10))
    out.push({ key: `gst:filed:b2c:${period}`, area: "gst", check: "gstr1_b2c", severity: "medium", title: "B2C sales in the filed GSTR-1 differ from Marg", detail: `Filed ${sum(b2cF)}, Marg ${sum(b2cM)}.`, amount: r2(sum(b2cF) - sum(b2cM)), period });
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
