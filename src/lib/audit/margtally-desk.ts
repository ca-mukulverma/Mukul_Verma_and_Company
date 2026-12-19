// Marg vs Tally on the desk (docs/AUDIT_DESK.md "Marg vs Tally"): the newest Marg sales book against Tally's sales
// bill by bill, kept in R2 (audit/<CODE>/gst/marg-tally.json) with each difference from the day it was first seen
// until Tally agrees. Runs by itself when a Marg file comes in, after every Tally pull that ran the checks and in
// the daily job; "Check Marg vs Tally now" on the GST tab runs it on one click. Its open differences are queries
// (keys "marg:tally:") for the daily follow-up; Marg's own back-dated change points ("gst:marg:") close by
// themselves once Tally agrees with Marg for that bill.
import { readObject } from "@/lib/r2";
import { fyOf } from "./books";
import { readSales } from "./gst-returns";
import type { MargChange } from "./gst";
import { act, isOpen, syncFindings, type Actor } from "./issues";
import { billKey, billsFromDocs, compareMargTally, margTallyFindings, readSalesSheet, trackMargTally, type MargBill, type MargChangeNote, type MtCompare, type MtItem } from "./marg";
import { registerBills } from "./registers";
import type { FileEntry } from "./report";
import { auditFrom, fileIndex, K, loadBooks, read, settingsOf, syncState, update } from "./server";
import { readSheets } from "./sheets";
import type { Issue } from "./types";

const DESK: Actor = { id: "desk", name: "Desk (automatic)", role: "admin" };
export const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);

export interface MargTallyState {
  at: string; // when it was last compared
  by: string;
  file: { name: string; at: string; key: string } | null;
  period: { from: string; to: string } | null; // the days compared (Marg's register period)
  lastPull: string | null; // Tally's last pull at that time
  graceDays: number;
  summary: { margBills: number; tallyBills: number; matched: number; open: number; backdated: number; waiting: number; cleared: number };
  waiting: MtCompare["rows"]; // bills not in Tally yet but still in time (made yesterday / today)
  days: MtCompare["days"]; // day totals with a difference
  items: MtItem[]; // tracked: open first, cleared kept 30 days
  problem?: string;
}

/** A Marg file read as bills (Marg's register, else the usual column-finding reader). */
export async function readMargBills(f: FileEntry): Promise<{ bills: MargBill[]; period: { from: string; to: string } | null; problem?: string }> {
  const r = await readSheets(await readObject(f.key), f.name);
  if (r.problem) return { bills: [], period: null, problem: r.problem };
  for (const sh of r.sheets) {
    const x = readSalesSheet(sh.rows, sh.name, readSales);
    if (x.book?.bills.length) return { bills: x.book.bills, period: x.book.period };
    if (!x.problem && x.docs.length) {
      const bills = billsFromDocs(x.docs);
      const ds = bills.map((b) => b.date).filter(Boolean).sort();
      return { bills, period: ds.length ? { from: ds[0], to: ds[ds.length - 1] } : null };
    }
  }
  return { bills: [], period: null, problem: `${f.name}: no Marg sales register or sales sheet found` };
}

export async function margTallyOf(code: string) {
  return read<MargTallyState | null>(K.margTally(code), null);
}

/** For the screens: only the bills dated from the client's "Audit from" day (earlier ones are not queries). */
export function margTallyFrom(st: MargTallyState | null, since: string): MargTallyState | null {
  if (!st) return st;
  const items = st.items.filter((i) => i.date >= since);
  const open = items.filter((i) => i.status === "open");
  return {
    ...st, items, waiting: st.waiting.filter((r) => r.date >= since), days: st.days.filter((d) => d.date >= since),
    summary: { ...st.summary, open: open.length, backdated: open.filter((i) => i.backdated).length },
  };
}

/** Marg's own back-dated changes by bill (kind|billKey), the latest of each, from the Marg files compared so far. */
async function changeNotes(code: string): Promise<Map<string, MargChangeNote>> {
  const list = await read<{ at: string; changes: MargChange[] }[]>(K.margChanges(code), []);
  const m = new Map<string, MargChangeNote>();
  for (const c of [...list].sort((a, b) => a.at.localeCompare(b.at)))
    for (const x of c.changes) {
      const d = x.after ?? x.before!;
      const note = x.what === "changed" ? `taxable ${x.before!.taxable} → ${x.after!.taxable}` : x.what;
      m.set(`${d.kind}|${billKey(x.no)}`, { what: x.what, seen: ist(c.at), note });
    }
  return m;
}

/**
 * Compare the newest Marg sales book with Tally now and keep the result. Returns null when the client has no Marg
 * (software "tally") or no Marg file / no Tally books yet (then the state says why).
 */
export async function refreshMargTally(code: string, who: { name: string } = DESK, today = istToday()): Promise<MargTallyState | null> {
  const s = await settingsOf(code);
  if (!s || s.software !== "tally+marg") return null;
  const files = (await fileIndex(code)).filter((f) => f.kind === "marg").sort((a, b) => b.at.localeCompare(a.at));
  const prev = await margTallyOf(code);
  const graceDays = s.margGraceDays ?? 1;
  const base = (problem: string): MargTallyState => ({ ...(prev ?? { items: [], days: [], waiting: [], summary: { margBills: 0, tallyBills: 0, matched: 0, open: 0, backdated: 0, waiting: 0, cleared: 0 } }), at: new Date().toISOString(), by: who.name, file: prev?.file ?? null, period: prev?.period ?? null, lastPull: prev?.lastPull ?? null, graceDays, problem });
  if (!files.length) return base("No Marg sales book yet: the client's staff save Marg's Sales-Tax Account Register in the shared folder (Marg Sales) every day.");
  // the newest upload; an older register sent late (it ends on an earlier day) gives way to the one before it
  let f = files[0];
  let m = await readMargBills(f);
  if (files[1] && prev?.period && m.period && m.period.to < prev.period.to && prev.file && prev.file.key !== f.key) {
    const keep = files.find((x) => x.key === prev.file!.key);
    if (keep) { f = keep; m = await readMargBills(keep); }
  }
  if (!m.bills.length) return base(m.problem ?? `${f.name}: no bills read`);
  const ds = m.bills.map((b) => b.date).sort();
  const period = m.period ?? { from: ds[0], to: ds[ds.length - 1] };
  const books = await loadBooks(code, fyOf(period.from).from, period.to);
  if (!books) return base("No books from Tally yet.");
  const st = await syncState(code);
  const tally = registerBills(books, period.from, period.to);
  const cmp = compareMargTally(m.bills, tally, { from: period.from, to: period.to, today, graceDays });
  const notes = await changeNotes(code);
  let state: MargTallyState | null = null;
  await update<MargTallyState | null>(K.margTally(code), () => null, (cur) => {
    const items = trackMargTally(cur?.items ?? [], cmp, today, notes);
    const open = items.filter((i) => i.status === "open");
    state = {
      at: new Date().toISOString(), by: who.name, file: { name: f.name, at: f.at, key: f.key }, period, lastPull: st.lastPull, graceDays,
      summary: { margBills: cmp.margBills, tallyBills: cmp.tallyBills, matched: cmp.matched, open: open.length, backdated: open.filter((i) => i.backdated).length, waiting: cmp.rows.filter((r) => !r.due).length, cleared: items.filter((i) => i.status === "cleared" && i.clearedOn === today).length },
      waiting: cmp.rows.filter((r) => !r.due),
      days: cmp.days.filter((d) => Math.abs(d.marg.value - d.tally.value) > 2 || Math.abs(d.marg.tax - d.tally.tax) > 2),
      items,
    };
    return state;
  });
  const done = state as MargTallyState | null;
  if (!done) return null;
  // the differences onto the query list (opened, kept, or closed once Tally agrees)
  const openBills = new Set(done.items.filter((i) => i.status === "open").map((i) => `${i.kind}|${billKey(i.no)}`));
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    const r = syncFindings(issues, margTallyFindings(done.items), { areas: ["sales"], from: "2000-01-01", to: "2999-12-31", keys: ["marg:tally:"], since: auditFrom(s) }, s.staff ? { id: s.staff.id, name: s.staff.name } : null);
    // Marg's back-dated change points of the days compared: closed once Tally agrees with Marg for that bill
    return r.issues.map((i) => {
      if (!i.key.startsWith("gst:marg:") || !isOpen(i) || !i.date || i.date < period.from || i.date > period.to) return i;
      const kind = i.key.split(":").pop() === "CN" ? "CN" : "INV";
      return openBills.has(`${kind}|${billKey(i.voucher)}`) ? i : act(i, { kind: "close", note: "Tally agrees with Marg for this bill now" }, DESK);
    });
  });
  return done;
}
