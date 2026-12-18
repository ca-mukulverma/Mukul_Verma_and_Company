// Marg ERP's sales book against Tally, bill by bill (docs/AUDIT_DESK.md "Marg vs Tally").
//
// The client bills in Marg; the next day the accounts team enters Marg's bills in Tally. Their staff save Marg's
// "SALES-TAX ACCOUNT REGISTER" (Excel .xls, the whole year so far) in the shared folder every day. Marg bills are
// sometimes changed or made later with an earlier date (back-dated), so every day the whole register is compared
// with Tally, not only the last day's bills:
//   - a Marg bill not in Tally (once its day for entry has passed: the day after the bill),
//   - a Tally bill not in Marg (removed or never made in Marg, or entered twice),
//   - the same bill with a different value, taxable value, tax, GSTIN, date or number.
// Each difference is tracked from the day it is first seen until Tally agrees with Marg; it is a query for the
// client's staff all that time (daily follow-up, Queries to Clear), marked back-dated when Marg changed the bill
// after its day or it turned up long after its date. Pure: margtally-desk.ts loads and stores.
import { addDays, GST_RATES, inr, month, near, num, r2 } from "./books";
import type { SaleDoc } from "./gst-returns";
import type { RegisterBill } from "./registers";
import type { Finding } from "./types";

// ------------------------------------------------------------------ reading Marg's register

export interface MargBill {
  no: string; // as printed ("CR-000001", "CN00001"); "" when Marg printed none
  date: string;
  party: string;
  gstin: string;
  kind: "INV" | "CN"; // a negative bill value is a credit note (sales return)
  value: number; // bill value with tax and round off (positive)
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  other: number; // Marg's OTHERS column (round off), signed as printed
  lines: { rate: number; taxable: number; cgst: number; sgst: number; igst: number }[];
}

export interface MargBook {
  bills: MargBill[];
  docs: SaleDoc[]; // one per rate of a bill, as the GST workings use them
  period: { from: string; to: string } | null; // as the register's title says
  company?: string;
  gstin?: string;
}

const text = (v: unknown) => String(v ?? "").trim();
const DMY = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/;
const dmy = (s: string) => {
  const m = DMY.exec(s.trim());
  return m ? `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}` : "";
};

/** Numbers in a cell. Marg sometimes runs two columns together in one cell ("-207392.13-5184.80"). */
function numsIn(v: unknown): number[] | null {
  if (typeof v === "number") return [v];
  const s = text(v);
  if (!s) return null;
  const all = s.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/g);
  if (!all) return null;
  if (all.length === 1) return [num(all[0])];
  // two amounts run together: each has two decimals ("754540.08" + "18863")
  return all.map(Number);
}

interface Group { amount: number; rate: number; inter: boolean; igst?: number; cgst?: number; sgst?: number }

/** True when the rows look like Marg's sales-tax register (a "BILL NO." / "PARTY NAME" / "BILL VALUE" header). */
export function isMargRegister(rows: unknown[][]): boolean {
  return rows.slice(0, 40).some((r) => /^bill\s*no/i.test(text(r?.[0])) && r.some((c) => /party/i.test(text(c))) && r.some((c) => /bill\s*value/i.test(text(c))));
}

/** Marg's "SALES-TAX ACCOUNT REGISTER" (date rows, then bills; rate groups AMOUNT / IGST or AMOUNT / SGST / CGST). */
export function readMargRegister(rows: unknown[][]): MargBook | null {
  const hi = rows.findIndex((r, i) => i < 60 && /^bill\s*no/i.test(text(r?.[0])) && r.some((c) => /party/i.test(text(c))));
  if (hi < 0) return null;
  const head = rows[hi].map(text), sub = (rows[hi + 1] ?? []).map(text);
  const col = (re: RegExp) => head.findIndex((c) => re.test(c));
  const cParty = col(/party/i), cGstin = col(/gst\s*\.?\s*no|gstin/i), cValue = col(/bill\s*value|net\s*amount|amount/i), cOther = col(/other/i);
  if (cParty < 0 || cValue < 0) return null;
  // the rate groups: each starts at an AMOUNT under the header; its rate and side (CS = central / inter-state) are
  // in the header cells over it (Marg prints the header a little to the right of its columns)
  const starts = sub.map((c, j) => (/^amount$/i.test(c) && j > cValue ? j : -1)).filter((j) => j >= 0);
  const groups: Group[] = starts.map((j, n) => {
    const end = (starts[n + 1] ?? (cOther > j ? cOther : sub.length)) - 1;
    const g: Group = { amount: j, rate: 0, inter: false };
    for (let k = j; k <= end; k++) {
      const h = rows[hi][k];
      if (typeof h === "number" && GST_RATES.includes(h) && !g.rate) g.rate = h;
      const t = text(h);
      const m = /(\d+(?:\.\d+)?)\s*%?\s*-*\]?$/.exec(t);
      if (typeof h !== "number" && m && /gst/i.test(t) && !g.rate) g.rate = Number(m[1]);
      if (/\bCS\b|CS-?GST|IGST|CENTRAL|INTER/i.test(t)) g.inter = true;
      const s = sub[k];
      if (/igst/i.test(s)) { g.igst = k; g.inter = true; }
      if (/cgst/i.test(s)) g.cgst = k;
      if (/sgst|utgst/i.test(s)) g.sgst = k;
    }
    return g;
  });
  if (!groups.length) return null;
  const title = rows.slice(0, hi).map((r) => r.map(text).join(" ")).join(" ");
  const pm = /(\d{1,2}-\d{1,2}-\d{4})\s*-\s*(\d{1,2}-\d{1,2}-\d{4})/.exec(title);
  const out: MargBook = { bills: [], docs: [], period: pm ? { from: dmy(pm[1]), to: dmy(pm[2]) } : null, company: text(rows[0]?.[0]) || undefined };
  // the dealer's own GSTIN: on a "GSTIN : ..." line of a page heading (not a party's in the first bills)
  const gRow = rows.slice(0, 200).find((r) => /^gstin/i.test(text(r?.[0])));
  const gm = gRow ? /\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9])\b/.exec(gRow.map(text).join(" ")) : null;
  if (gm) out.gstin = gm[1];
  let date = "";
  for (let i = hi + 2; i < rows.length; i++) {
    const r = rows[i] ?? [];
    const first = text(r[0]);
    const rest = r.slice(1).map(text);
    if (/^grand\s*total/i.test(first) || (/^sales/i.test(first) && /ledger/i.test(rest[0] ?? ""))) break; // the summary at the end
    const d = dmy(first);
    if (d && rest.every((c) => !c)) { date = d; continue; } // the day's heading
    if (!date) continue;
    // page breaks: the header again, "Dealer Name", "Period", BROUGHT FORWARD / CARRIED OVER / Continued..
    if (/^(bill\s*no|sales-tax|dealer|gstin|period|page)/i.test(first) || rest.some((c) => /^(brought forward|carried over)$/i.test(c) || /^continued/i.test(c)) || /^amount$/i.test(text(r[groups[0].amount]))) continue;
    const party = text(r[cParty]).replace(/\s{2,}/g, " ");
    const value = numsIn(r[cValue])?.[0];
    if (value === undefined || (!party && !first)) continue;
    // the amount columns, with a cell that holds two run-together amounts split into the empty cell before it
    // ("-207392.13-5184.80"), or stored as one number ("419012.9610475": 419012.96 and the start of 10475.32)
    const cells: (number | null)[] = [];
    const partial = new Set<number>(); // cells holding only the start of their amount
    const last = Math.max(cOther, ...groups.map((g) => Math.max(g.amount, g.igst ?? 0, g.cgst ?? 0, g.sgst ?? 0)));
    for (let k = cValue + 1; k <= last; k++) {
      const ns = numsIn(r[k]);
      const before = k - cValue - 2;
      const run = ns?.length === 1 ? /^(-?\d+\.\d{2})(\d+)$/.exec(String(typeof r[k] === "number" ? r[k] : text(r[k]))) : null;
      if (ns && ns.length >= 2 && before >= 0 && cells[before] === null) {
        cells[before] = ns[0];
        cells.push(ns[ns.length - 1]);
      } else if (run && before >= 0 && cells[before] === null) {
        cells[before] = Number(run[1]);
        partial.add(k);
        cells.push(Number(run[2]));
      } else cells.push(ns ? ns[0] : null);
    }
    const at = (k: number | undefined) => (k === undefined || k < 0 ? 0 : cells[k - cValue - 1] ?? 0);
    // a cut-off SGST / CGST is the other half: the two are always equal
    for (const g of groups) {
      if (g.sgst !== undefined && g.cgst !== undefined) {
        if (partial.has(g.sgst)) cells[g.sgst - cValue - 1] = at(g.cgst);
        else if (partial.has(g.cgst)) cells[g.cgst - cValue - 1] = at(g.sgst);
      }
    }
    const kind: MargBill["kind"] = value < 0 || (value === 0 && groups.some((g) => at(g.amount) < 0)) ? "CN" : "INV";
    const no = typeof r[0] === "number" ? String(r[0]) : first;
    const bill: MargBill = { no, date, party, gstin: text(r[cGstin]).toUpperCase(), kind, value: r2(Math.abs(value)), taxable: 0, cgst: 0, sgst: 0, igst: 0, other: r2(at(cOther)), lines: [] };
    for (const g of groups) {
      const line = { rate: g.rate, taxable: r2(Math.abs(at(g.amount))), igst: r2(Math.abs(at(g.igst))), cgst: r2(Math.abs(at(g.cgst))), sgst: r2(Math.abs(at(g.sgst))) };
      if (!line.taxable && !line.igst && !line.cgst && !line.sgst) continue;
      if (!line.rate && line.taxable) {
        const raw = ((line.igst + line.cgst + line.sgst) / line.taxable) * 100;
        line.rate = GST_RATES.find((x) => Math.abs(x - raw) <= 0.2) ?? r2(raw);
      }
      bill.lines.push(line);
      bill.taxable = r2(bill.taxable + line.taxable);
      bill.igst = r2(bill.igst + line.igst);
      bill.cgst = r2(bill.cgst + line.cgst);
      bill.sgst = r2(bill.sgst + line.sgst);
    }
    out.bills.push(bill);
    const lines = bill.lines.length ? bill.lines : [{ rate: 0, taxable: bill.value, igst: 0, cgst: 0, sgst: 0 }];
    for (const l of lines) out.docs.push({ no: bill.no, date, party, gstin: bill.gstin, rate: l.rate, taxable: l.taxable, cgst: l.cgst, sgst: l.sgst, igst: l.igst, kind });
  }
  return out;
}

/** Bills from rows of any other layout (one line per rate of a bill), as readSales gives them. */
export function billsFromDocs(docs: SaleDoc[]): MargBill[] {
  const m = new Map<string, MargBill>();
  for (const d of docs) {
    const k = `${d.kind}|${billKey(d.no)}|${d.no ? "" : d.date}`;
    const b = m.get(k) ?? { no: d.no, date: d.date, party: d.party, gstin: d.gstin, kind: d.kind, value: 0, taxable: 0, cgst: 0, sgst: 0, igst: 0, other: 0, lines: [] };
    b.lines.push({ rate: d.rate, taxable: d.taxable, cgst: d.cgst, sgst: d.sgst, igst: d.igst });
    b.taxable = r2(b.taxable + d.taxable);
    b.cgst = r2(b.cgst + d.cgst);
    b.sgst = r2(b.sgst + d.sgst);
    b.igst = r2(b.igst + d.igst);
    b.value = Math.round(b.taxable + b.cgst + b.sgst + b.igst);
    m.set(k, b);
  }
  return [...m.values()];
}

// ------------------------------------------------------------------ Marg against Tally

/** A bill number to match on: letters and digits, zeros in front of a number dropped ("CR-000001" = "CR1"). */
export function billKey(no: string | undefined | null): string {
  return String(no ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/(^|[A-Z])0+(?=\d)/g, "$1");
}

const taxOf = (b: { cgst: number; sgst: number; igst: number }) => r2(b.cgst + b.sgst + b.igst);

export type MtType = "not_in_tally" | "not_in_marg" | "differs" | "day";

export interface MtSide { no: string; date: string; party: string; gstin: string; value: number; taxable: number; tax: number; guid?: string }

export interface MtRow {
  id: string; // stays the same for the same bill: type + kind + bill no. (or date and value without a number)
  type: MtType;
  kind: "INV" | "CN";
  no: string;
  date: string;
  party: string;
  marg?: MtSide;
  tally?: MtSide;
  what: string[]; // "value Rs 3,140 in Marg, Rs 3,100 in Tally" ...
  due: boolean; // a bill not in Tally yet is due once its day for entry has passed (false: still in time)
}

export interface MtDay { date: string; margBills: number; tallyBills: number; marg: { value: number; tax: number }; tally: { value: number; tax: number }; consolidated: boolean }

export interface MtCompare { from: string; to: string; rows: MtRow[]; days: MtDay[]; matched: number; margBills: number; tallyBills: number }

const fromMarg = (b: MargBill): MtSide => ({ no: b.no, date: b.date, party: b.party, gstin: b.gstin, value: b.value, taxable: b.taxable, tax: taxOf(b) });
const fromTally = (b: RegisterBill): MtSide => ({ no: b.number, date: b.date, party: b.party, gstin: (b.gstin || "").toUpperCase(), value: r2(b.total), taxable: r2(b.taxable), tax: taxOf(b), guid: b.guid });
const kindOfTally = (b: RegisterBill): "INV" | "CN" => (b.kind === "credit_note" ? "CN" : "INV");
const sign = (k: "INV" | "CN") => (k === "CN" ? -1 : 1);

/**
 * Marg's bills from `from` to `to` against Tally's sales and credit notes of those days. Matched by bill number
 * (and kind); a bill whose number differs is still matched by its date and value. A day Tally has in one or two
 * entries for many Marg bills (a day's sales entered together) is compared as a day total, not bill by bill.
 * `graceDays`: a bill may be entered in Tally up to this many days after its date before it is "not in Tally".
 */
export function compareMargTally(marg: MargBill[], tallyAll: RegisterBill[], o: { from: string; to: string; today: string; graceDays?: number }): MtCompare {
  const grace = o.graceDays ?? 1;
  const dueBy = addDays(o.today, -(grace + 1)); // bills dated up to this day must be in Tally
  const M = marg.filter((b) => b.date >= o.from && b.date <= o.to);
  const T = tallyAll.filter((b) => (b.kind === "sales" || b.kind === "credit_note") && b.date >= o.from && b.date <= o.to);
  const used = new Set<number>();
  const byKey = new Map<string, number[]>();
  T.forEach((b, n) => {
    const k = kindOfTally(b) + "|" + billKey(b.number);
    byKey.set(k, [...(byKey.get(k) ?? []), n]);
  });
  const pairs: { m: MargBill; t: RegisterBill; byValue: boolean }[] = [];
  const unmatched: MargBill[] = [];
  // 1. the same bill number: the one of the same date first
  for (const m of M) {
    const c = m.no ? (byKey.get(m.kind + "|" + billKey(m.no)) ?? []).filter((n) => !used.has(n)) : [];
    const n = c.find((x) => T[x].date === m.date) ?? c[0];
    if (n === undefined) { unmatched.push(m); continue; }
    used.add(n);
    pairs.push({ m, t: T[n], byValue: false });
  }
  // 2. a number that differs: the same kind, date and value
  const still: MargBill[] = [];
  const byDay = new Map<string, number[]>();
  T.forEach((t, n) => { if (!used.has(n)) byDay.set(kindOfTally(t) + "|" + t.date, [...(byDay.get(kindOfTally(t) + "|" + t.date) ?? []), n]); });
  for (const m of unmatched) {
    const n = (byDay.get(m.kind + "|" + m.date) ?? []).find((x) => !used.has(x) && near(T[x].total, m.value, 1));
    if (n === undefined) { still.push(m); continue; }
    used.add(n);
    pairs.push({ m, t: T[n], byValue: true });
  }
  const extraT = T.filter((_, n) => !used.has(n));
  // days entered in Tally as one entry (or two) for many Marg bills: compared as day totals
  const dates = [...new Set([...M.map((b) => b.date), ...T.map((b) => b.date)])].sort();
  const days: MtDay[] = dates.map((d) => {
    const mb = M.filter((b) => b.date === d), tb = T.filter((b) => b.date === d);
    const paired = pairs.filter((p) => p.m.date === d).length;
    const sum = (xs: { value: number; tax: number; kind: "INV" | "CN" }[]) => xs.reduce((a, x) => ({ value: r2(a.value + sign(x.kind) * x.value), tax: r2(a.tax + sign(x.kind) * x.tax) }), { value: 0, tax: 0 });
    return {
      date: d, margBills: mb.length, tallyBills: tb.length,
      marg: sum(mb.map((b) => ({ value: b.value, tax: taxOf(b), kind: b.kind }))),
      tally: sum(tb.map((b) => ({ value: b.total, tax: taxOf(b), kind: kindOfTally(b) }))),
      consolidated: mb.length >= 3 && paired === 0 && tb.length >= 1 && tb.length * 2 < mb.length,
    };
  });
  const whole = new Set(days.filter((d) => d.consolidated).map((d) => d.date));
  const rows: MtRow[] = [];
  const idOf = (type: MtType, kind: string, no: string, date: string, value: number) => `${type}:${kind}:${no ? billKey(no) : `${date}:${Math.round(value)}`}`;
  for (const { m, t, byValue } of pairs) {
    const a = fromMarg(m), b = fromTally(t);
    const what: string[] = [];
    if (!near(a.value, b.value, 1)) what.push(`bill value ${inr(a.value)} in Marg, ${inr(b.value)} in Tally`);
    if (!near(a.taxable, b.taxable, 1)) what.push(`taxable ${inr(a.taxable)} in Marg, ${inr(b.taxable)} in Tally`);
    if (!near(a.tax, b.tax, 1)) what.push(`GST ${inr(a.tax)} in Marg, ${inr(b.tax)} in Tally`);
    if (a.gstin !== b.gstin && (a.gstin || b.gstin)) what.push(a.gstin && b.gstin ? `GSTIN ${a.gstin} in Marg, ${b.gstin} in Tally` : a.gstin ? `GSTIN ${a.gstin} in Marg, none in Tally` : `no GSTIN in Marg, ${b.gstin} in Tally`);
    if (a.date !== b.date) what.push(`date ${a.date} in Marg, ${b.date} in Tally`);
    if (byValue && billKey(a.no) !== billKey(b.no)) what.push(`bill no. ${a.no || "(none)"} in Marg, ${b.no} in Tally`);
    if (what.length) rows.push({ id: idOf("differs", m.kind, m.no, m.date, m.value), type: "differs", kind: m.kind, no: m.no || b.no, date: m.date, party: m.party || b.party, marg: a, tally: b, what, due: true });
  }
  for (const m of still) {
    if (whole.has(m.date)) continue;
    rows.push({ id: idOf("not_in_tally", m.kind, m.no, m.date, m.value), type: "not_in_tally", kind: m.kind, no: m.no, date: m.date, party: m.party, marg: fromMarg(m), what: [`${m.kind === "CN" ? "credit note" : "bill"} of ${inr(m.value)} in Marg is not entered in Tally`], due: m.date <= dueBy });
  }
  for (const t of extraT) {
    if (whole.has(t.date)) continue;
    const k = kindOfTally(t);
    // its number is a Marg bill already matched with another Tally entry
    const twice = !!billKey(t.number) && M.some((m) => m.kind === k && billKey(m.no) === billKey(t.number));
    rows.push({ id: idOf("not_in_marg", k, t.number, t.date, t.total) + (twice ? `:${t.guid.slice(-12)}` : ""), type: "not_in_marg", kind: k, no: t.number, date: t.date, party: t.party, tally: fromTally(t), what: [twice ? `entered twice in Tally? Marg has this ${k === "CN" ? "credit note" : "bill"} once` : `${k === "CN" ? "credit note" : "bill"} of ${inr(t.total)} in Tally is not in Marg (removed in Marg, or not made there)`], due: true });
  }
  for (const d of days.filter((x) => x.consolidated && (!near(x.marg.value, x.tally.value, 2) || !near(x.marg.tax, x.tally.tax, 2))))
    rows.push({ id: `day:INV:${d.date}`, type: "day", kind: "INV", no: "", date: d.date, party: "", what: [`day's sales ${inr(d.marg.value)} (GST ${inr(d.marg.tax)}) in Marg's ${d.margBills} bills, ${inr(d.tally.value)} (GST ${inr(d.tally.tax)}) in Tally's ${d.tallyBills} entr${d.tallyBills === 1 ? "y" : "ies"}`], due: d.date <= dueBy });
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
  // Marg can give two bills one number (two credit notes CN00053 on one day): each keeps its own id
  const ids = new Map<string, number>();
  for (const r of rows) {
    const n = ids.get(r.id) ?? 0;
    ids.set(r.id, n + 1);
    if (n) r.id += `:${r.date}:${Math.round((r.marg ?? r.tally)?.value ?? 0)}`;
  }
  return { from: o.from, to: o.to, rows, days, matched: pairs.length, margBills: M.length, tallyBills: T.length };
}

// ------------------------------------------------------------------ tracked from first seen until Tally agrees

export interface MargChangeNote { what: "added" | "changed" | "removed"; seen: string; note: string }

export interface MtItem extends MtRow {
  since: string; // the day it was first found
  lastSeen: string;
  status: "open" | "cleared";
  clearedOn?: string;
  how?: string;
  backdated: boolean;
  change?: MargChangeNote; // Marg changed or made the bill after its day (from the Marg file before)
}

export const KEEP_CLEARED_MT_DAYS = 30;
export const BACKDATED_AFTER_DAYS = 7; // a difference first seen this long after the bill's date is back-dated

/**
 * Today's differences into the tracked list: new ones from today, the same ones kept with their first day, those
 * no longer found (inside the compared days) cleared today, cleared ones kept a month. `changes`: Marg's own
 * back-dated changes by bill (kind|billKey). The first list ever made is the baseline: nothing in it is back-dated.
 */
export function trackMargTally(prev: MtItem[], cmp: MtCompare, today: string, changes: Map<string, MargChangeNote> = new Map()): MtItem[] {
  const first = prev.length === 0;
  const old = new Map(prev.map((i) => [i.id, i]));
  const now = new Set<string>();
  const out: MtItem[] = [];
  for (const r of cmp.rows.filter((x) => x.due)) {
    now.add(r.id);
    const o = old.get(r.id);
    const change = changes.get(`${r.kind}|${billKey(r.no)}`) ?? o?.change;
    const since = o && o.status === "open" ? o.since : today;
    out.push({ ...r, since, lastSeen: today, status: "open", change, backdated: !!change || (o?.backdated ?? (!first && r.date < addDays(since, -BACKDATED_AFTER_DAYS))) });
  }
  const cutoff = addDays(today, -KEEP_CLEARED_MT_DAYS);
  for (const o of prev) {
    if (now.has(o.id)) continue;
    if (o.status === "open") {
      if (o.date < cmp.from || o.date > cmp.to) { out.push(o); continue; } // not compared this time: as it was
      const how = o.type === "not_in_tally" ? "entered in Tally" : o.type === "not_in_marg" ? "Tally and Marg agree now (removed from Tally, or made in Marg)" : "Tally corrected: agrees with Marg";
      out.push({ ...o, status: "cleared", clearedOn: today, how });
    } else if ((o.clearedOn ?? "") >= cutoff) out.push(o);
  }
  return out.sort((a, b) => (a.status === b.status ? 0 : a.status === "open" ? -1 : 1) || a.date.localeCompare(b.date) || a.no.localeCompare(b.no));
}

const TITLE: Record<MtType, string> = {
  not_in_tally: "Marg bill not entered in Tally",
  not_in_marg: "Bill in Tally, not in Marg",
  differs: "Marg and Tally bill differ",
  day: "Marg and Tally day's sales differ",
};

/** The open differences as queries for the client's staff (correct Tally to Marg). */
export function margTallyFindings(items: MtItem[]): Finding[] {
  return items.filter((i) => i.status === "open").map((i) => {
    const bd = i.backdated ? (i.change ? `Back-dated: Marg ${i.change.what} this ${i.kind === "CN" ? "credit note" : "bill"} after its day (seen ${i.change.seen}). ` : "Back-dated: found long after the bill's date. ") : "";
    const side = i.marg ?? i.tally;
    return {
      key: `marg:tally:${i.id}`,
      area: "sales" as const,
      check: `marg_${i.type}`,
      severity: "high" as const,
      title: (i.backdated ? "Back-dated – " : "") + TITLE[i.type],
      detail: `${bd}${i.kind === "CN" ? "Credit note" : "Bill"} ${i.no || "(no number)"} of ${i.date}${i.party ? ` (${i.party})` : ""}: ${i.what.join("; ")}. ${i.type === "not_in_marg" ? "Check with Marg and correct Tally." : "Correct Tally as per Marg"}${i.backdated ? " (and the GSTR-1 if that month is filed)" : ""}. Open since ${i.since}.`,
      date: i.date,
      voucher: i.no || undefined,
      party: i.party || undefined,
      amount: side ? r2(i.marg && i.tally ? i.marg.value - i.tally.value : side.value) : undefined,
      period: month(i.date),
    };
  });
}

/** The day's Marg bills / all bills as one-line text (for the share bar). */
export const mtLine = (i: MtItem) => `${i.backdated ? "[BACK-DATED] " : ""}${TITLE[i.type]}: ${i.kind === "CN" ? "CN" : "Bill"} ${i.no || "-"} of ${i.date}${i.party ? `, ${i.party}` : ""} – ${i.what.join("; ")}`;


/** Any sales sheet: Marg's register when it is one (bills, rate lines, period), else the column-finding reader. */
export function readSalesSheet(rows: unknown[][], sheetName: string, readOther: (rows: unknown[][], kind: "INV" | "CN" | "auto") => { docs: SaleDoc[]; problem?: string }): { docs: SaleDoc[]; book?: MargBook; problem?: string } {
  if (isMargRegister(rows)) {
    const book = readMargRegister(rows);
    if (book?.bills.length) return { docs: book.docs, book };
  }
  return readOther(rows, /cdn|credit/i.test(sheetName) ? "CN" : "auto");
}
