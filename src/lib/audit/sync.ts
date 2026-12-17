// Putting the agent's pulls into the stored books (plan B-2b, B-3). Pure; server.ts reads and writes R2.
//
// The agent sends, per company:
//   masters  - groups, ledgers, company details (every pull: small)
//   vouchers - every voucher changed since the last AlterID (the first pull: all, month by month)
//   sweep    - all voucher GUIDs of a month, so vouchers deleted in Tally are dropped here too
// Vouchers are kept one file per month. A voucher is stored by its GUID, so the same voucher pulled from two PCs is
// kept once, and an edited voucher replaces the old copy.
import type { Voucher } from "./types";

export interface SyncState {
  lastAlterId: number; // highest voucher AlterID stored
  altVchId?: number; // company's voucher AlterID at the last pull (nothing changed when equal)
  altMstId?: number;
  fullDone: boolean; // the first full pull has finished
  lastPull: string | null;
  lastPullPc?: string;
  months: Record<string, number>; // yyyy-mm -> vouchers stored
  log: { at: string; pc: string; kind: string; count: number; note?: string }[]; // last 100
  // vouchers pulled per day (IST), the last 14 days: shows whether today's data has come in
  days?: Record<string, { vouchers: number; pulls: number; last: string }>;
  // vouchers entered or changed in Tally per day (IST, by the pull that brought them), the last 14 days: the daily
  // follow-up of a day takes the points on these (back-dated entries and edits of old vouchers included)
  touched?: Record<string, Touched[]>;
}

export interface Touched {
  guid: string;
  number: string;
  date: string; // the voucher's own date
}

export const emptyState = (): SyncState => ({ lastAlterId: 0, fullDone: false, lastPull: null, months: {}, log: [] });

export type GuidIndex = Record<string, string>; // guid -> yyyy-mm

/** Which month files change: incoming vouchers by month, and GUIDs to take out of the month they were in before. */
export function planMerge(index: GuidIndex, incoming: Voucher[]) {
  const add = new Map<string, Voucher[]>();
  const remove = new Map<string, Set<string>>();
  for (const v of incoming) {
    const m = v.date.slice(0, 7);
    add.set(m, [...(add.get(m) ?? []), v]);
    const was = index[v.guid];
    if (was && was !== m) remove.set(was, new Set([...(remove.get(was) ?? []), v.guid]));
  }
  return { add, remove };
}

/** One month's vouchers with the incoming ones put in (newer AlterID wins); `firstSeen` is set for new ones after the first pull. */
export function mergeMonth(existing: Voucher[], incoming: Voucher[], removeGuids: Set<string> | undefined, now: string, fullDone: boolean, changed?: Voucher[]): Voucher[] {
  const byGuid = new Map(existing.filter((v) => !removeGuids?.has(v.guid)).map((v) => [v.guid, v]));
  // a voucher moved from another month is in removeGuids there, not here: it counts as changed (its date changed)
  for (const v of incoming) {
    const old = byGuid.get(v.guid);
    if (old && old.alterId > v.alterId) continue; // an older copy (pulled earlier on another PC) never replaces a newer one
    if (fullDone && changed && (!old || old.alterId < v.alterId)) changed.push(v); // new, or edited since the last copy
    byGuid.set(v.guid, { ...v, firstSeen: old?.firstSeen ?? (fullDone ? now : undefined) });
  }
  return [...byGuid.values()].sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number, undefined, { numeric: true }));
}

/** A month after a sweep: what Tally no longer has is dropped (returned so it can be logged). */
export function sweepMonth(existing: Voucher[], guids: string[]) {
  const keep = new Set(guids);
  return { kept: existing.filter((v) => keep.has(v.guid)), dropped: existing.filter((v) => !keep.has(v.guid)) };
}

export const istDay = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);

export function logPull(st: SyncState, e: SyncState["log"][number]): SyncState {
  let days = st.days;
  if (e.kind === "full" || e.kind === "changes") {
    const d = istDay(e.at);
    const cur = st.days?.[d] ?? { vouchers: 0, pulls: 0, last: e.at };
    days = Object.fromEntries(Object.entries({ ...(st.days ?? {}), [d]: { vouchers: cur.vouchers + e.count, pulls: cur.pulls + 1, last: e.at } }).sort(([a], [b]) => b.localeCompare(a)).slice(0, 14));
  }
  return { ...st, log: [e, ...st.log].slice(0, 100), ...(days ? { days } : {}) };
}

/** Vouchers entered or changed on `day` (IST) put in the state's day list (one entry per voucher; last 14 days). */
export function noteTouched(st: SyncState, day: string, vs: Pick<Voucher, "guid" | "number" | "date">[]): SyncState {
  const cur = st.touched?.[day] ?? [];
  const seen = new Set(cur.map((t) => t.guid));
  const add = vs.filter((v) => !seen.has(v.guid) && seen.add(v.guid)).map((v) => ({ guid: v.guid, number: v.number, date: v.date }));
  const touched = Object.fromEntries(Object.entries({ ...(st.touched ?? {}), [day]: [...cur, ...add].slice(-5000) }).sort(([a], [b]) => b.localeCompare(a)).slice(0, 14));
  return { ...st, touched };
}

/** Vouchers pulled on a day (IST): from the day counts, else (older state) from the pull log. */
export function pulledOn(st: Pick<SyncState, "days" | "log">, day: string): { vouchers: number; pulls: number; last: string | null } {
  const d = st.days?.[day];
  if (d) return d;
  const xs = (st.log ?? []).filter((e) => (e.kind === "full" || e.kind === "changes") && istDay(e.at) === day);
  return { vouchers: xs.reduce((t, e) => t + e.count, 0), pulls: xs.length, last: xs[0]?.at ?? null };
}

/** Light checks on an upload before it is stored. */
export function validVoucher(v: unknown): v is Voucher {
  const x = v as Voucher;
  return !!x && typeof x.guid === "string" && x.guid.length > 0 && x.guid.length < 120 && /^\d{4}-\d{2}-\d{2}$/.test(x.date ?? "") &&
    Array.isArray(x.lines) && x.lines.every((l) => typeof l.ledger === "string" && typeof l.amount === "number" && isFinite(l.amount));
}
