// How an issue moves (docs/INTERNAL_AUDIT_PLAN.md section 3) and the staff handover (section 3A).
// Pure functions over the issue list; src/lib/audit/server.ts loads and saves it.
//
//   found -> OPEN -> staff: Done -> re-checked from the next data pull -> CLOSED (or back to OPEN)
//                 -> staff: Not done + reason -> reviewer: reason OK (stays open) / Not OK (15-day report)
//                 -> open for `stuckDays` -> 15-day report
import { days } from "./books";
import type { Area, Finding, Issue, IssueEvent, Severity } from "./types";

const iso = (d = new Date()) => d.toISOString();
const ev = (by: string, what: string, note?: string, at = iso()): IssueEvent => (note ? { at, by, what, note } : { at, by, what });

export function newId(prefix = "i") {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * A point the audit looks at: one the checks found on a voucher / bill dated on or after `since` (the client's
 * "Audit from" day). Points without a date or month (a ledger in the wrong group …), points added by hand and the
 * opening check (last year's closing = this year's opening) are always in.
 */
export function inFocus(x: { key?: string; date?: string; period?: string; source?: string }, since?: string | null): boolean {
  if (!since) return true;
  if (x.source && x.source !== "check") return true;
  if (x.key?.startsWith("ledgers:opening:")) return true;
  if (x.date) return x.date >= since;
  if (x.period) return x.period.slice(0, 7) >= since.slice(0, 7);
  return true;
}

export interface SyncResult {
  issues: Issue[];
  opened: number;
  reopened: number;
  closed: number;
}

/**
 * Bring the issue list up to date with what the checks found now.
 * Only issues of the areas that ran, and inside the period that was checked, are closed when the checks no longer
 * find them ("cleared in the data"). An issue staff marked Done but still found is opened again.
 */
export function syncFindings(
  issues: Issue[],
  findings: Finding[],
  // keys: only points whose key starts so are this run's (a separate check: the 2B lists, parties); skip: never these
  // since: the client's "Audit from" day: findings dated earlier are not raised, and earlier points are left alone
  run: { areas: Area[]; from: string; to: string; keys?: string[]; skip?: string[]; since?: string | null },
  owner?: { id: string; name: string } | null,
  now = new Date(),
): SyncResult {
  const at = iso(now);
  const byKey = new Map(issues.map((i) => [i.key, i]));
  let opened = 0, reopened = 0, closed = 0;
  const seen = new Set<string>();
  const out = issues.map((i) => ({ ...i, events: [...i.events] }));
  const index = new Map(out.map((i, n) => [i.key, n]));
  for (const f of findings) {
    seen.add(f.key);
    if (!inFocus(f, run.since)) continue;
    const old = byKey.get(f.key);
    if (!old) {
      out.push({
        ...f, id: newId(), source: "check", status: "open", firstFound: at, lastFound: at,
        owner: owner?.id, ownerName: owner?.name, events: [ev("Desk", "found", undefined, at)],
      });
      opened++;
      continue;
    }
    const cur = out[index.get(f.key)!];
    Object.assign(cur, { check: f.check, title: f.title, detail: f.detail, amount: f.amount, severity: f.severity, lastFound: at });
    if (cur.status === "done" || cur.status === "closed") {
      cur.events.push(ev("Desk", "reopened", cur.status === "done" ? "Marked done, but the checks still find it" : "Found again by the checks", at));
      cur.status = "open";
      cur.reasonVerdict = null;
      reopened++;
    }
  }
  const inRun = (i: Issue) =>
    run.areas.includes(i.area) && (!i.period || (i.period >= run.from.slice(0, 7) && i.period <= run.to.slice(0, 7))) &&
    (!run.keys || run.keys.some((k) => i.key.startsWith(k))) && !(run.skip ?? []).some((k) => i.key.startsWith(k));
  for (const i of out) {
    if (i.source !== "check" || seen.has(i.key) || i.status === "closed" || !inRun(i) || !inFocus(i, run.since)) continue;
    i.events.push(ev("Desk", "closed", i.status === "done" ? "Done, and the checks confirm it" : "No longer found: cleared in the data", at));
    i.status = "closed";
    closed++;
  }
  return { issues: out, opened, reopened, closed };
}

export type Action =
  | { kind: "done"; note?: string }
  | { kind: "not_done"; reason: string }
  | { kind: "verdict"; ok: boolean; note?: string }
  | { kind: "push"; note?: string; due?: string }
  | { kind: "unpush" }
  | { kind: "ask"; whom: string; note?: string }
  | { kind: "answer"; text: string }
  | { kind: "note"; text: string }
  | { kind: "close"; note?: string }
  | { kind: "reopen"; note?: string };

export interface Actor { id: string; name: string; role: "admin" | "reviewer" | "staff" | "viewer" }

/** Who may do what: staff mark done / not done, ask, note; the reviewer and Admin also judge reasons, push and close. */
export function allowed(a: Action["kind"], who: Actor) {
  if (who.role === "viewer") return false; // earlier staff after a handover: read only
  if (["verdict", "push", "unpush", "close", "reopen"].includes(a)) return who.role !== "staff";
  return true;
}

export function act(issue: Issue, a: Action, who: Actor, now = new Date()): Issue {
  if (!allowed(a.kind, who)) throw new Error(who.role === "viewer" ? "Only the staff now on this client can change it" : "Only the reviewer or Admin can do this");
  const at = iso(now);
  const i: Issue = { ...issue, events: [...issue.events] };
  switch (a.kind) {
    case "done":
      // A check's issue waits for the next data pull to confirm; a visit / staff issue is closed at once.
      i.status = i.source === "check" ? "done" : "closed";
      i.events.push(ev(who.name, "done", a.note, at));
      i.notDoneSince = undefined;
      break;
    case "not_done":
      if (!a.reason.trim()) throw new Error("Write the reason it is not done");
      i.status = "not_done";
      i.reason = a.reason.trim();
      i.reasonVerdict = null;
      i.notDoneSince = i.notDoneSince ?? at;
      i.events.push(ev(who.name, "not done", i.reason, at));
      break;
    case "verdict":
      i.reasonVerdict = a.ok ? "ok" : "not_ok";
      i.events.push(ev(who.name, a.ok ? "reason OK" : "reason not OK", a.note, at));
      break;
    case "push":
      i.pushed = { at, by: who.name, note: a.note, due: a.due };
      if (i.status === "done" || i.status === "closed") i.status = "open";
      i.events.push(ev(who.name, "pushed", [a.note, a.due ? `by ${a.due}` : ""].filter(Boolean).join(" - ") || undefined, at));
      break;
    case "unpush":
      i.pushed = null;
      i.events.push(ev(who.name, "push removed", undefined, at));
      break;
    case "ask":
      i.asked = [...(i.asked ?? []), { at, whom: a.whom, by: who.name }];
      i.events.push(ev(who.name, `asked ${a.whom}`, a.note, at));
      break;
    case "answer":
      i.answer = { at, text: a.text, by: who.name };
      i.events.push(ev(who.name, "answer", a.text, at));
      break;
    case "note":
      i.events.push(ev(who.name, "note", a.text, at));
      break;
    case "close":
      i.status = "closed";
      i.events.push(ev(who.name, "closed", a.note, at));
      break;
    case "reopen":
      i.status = "open";
      i.reasonVerdict = null;
      i.events.push(ev(who.name, "reopened", a.note, at));
      break;
  }
  return i;
}

/** An issue staff or a visit adds by hand. */
export function manualIssue(p: { area: Area; title: string; detail?: string; severity?: Severity; date?: string; voucher?: string; party?: string; amount?: number }, who: Actor, source: "visit" | "staff" = "visit", now = new Date()): Issue {
  const at = iso(now);
  const id = newId();
  return {
    key: `${source}:${id}`, id, source, area: p.area, check: source, severity: p.severity ?? "medium", title: p.title, detail: p.detail,
    date: p.date, voucher: p.voucher, party: p.party, amount: p.amount, period: p.date?.slice(0, 7),
    status: "open", firstFound: at, lastFound: at, owner: who.role === "staff" ? who.id : undefined, ownerName: who.role === "staff" ? who.name : undefined,
    events: [ev(who.name, "found", undefined, at)],
  };
}

export const isOpen = (i: Issue) => i.status === "open" || i.status === "not_done" || i.status === "done";

/** In the 15-day report: reason judged Not OK, or still not done / open after `stuckDays`. */
export function stuckWhy(i: Issue, stuckDays: number, now = new Date()): string | null {
  if (!isOpen(i) || i.status === "done") return null;
  if (i.reasonVerdict === "not_ok") return "Reason not accepted";
  const since = i.notDoneSince ?? i.firstFound;
  const age = days(since.slice(0, 10), iso(now).slice(0, 10));
  if (age >= stuckDays) return i.status === "not_done" ? `Not done for ${age} days` : `Open for ${age} days`;
  if (i.pushed?.due && i.pushed.due < iso(now).slice(0, 10)) return `Pushed, due ${i.pushed.due}, not done`;
  return null;
}

const SEV: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

/** The weekly visit list: pushed first, then reasons not accepted, then by severity and age. */
export function visitOrder(issues: Issue[]): Issue[] {
  return issues
    .filter(isOpen)
    .sort((a, b) =>
      (b.pushed ? 1 : 0) - (a.pushed ? 1 : 0) ||
      (b.reasonVerdict === "not_ok" ? 1 : 0) - (a.reasonVerdict === "not_ok" ? 1 : 0) ||
      SEV[a.severity] - SEV[b.severity] ||
      a.firstFound.localeCompare(b.firstFound));
}

/** Reviewer's queue: "not done" reasons waiting for a verdict. */
export const awaitingVerdict = (issues: Issue[]) => issues.filter((i) => i.status === "not_done" && !i.reasonVerdict);

// ------------------------------------------------------------------ handover (plan section 3A)

export interface HandoverSheet {
  id: string;
  at: string;
  by: string;
  from: { id: string; name: string } | null;
  to: { id: string; name: string };
  open: { area: Area; count: number; oldest: string; items: { id: string; title: string; since: string; status: string; reason?: string }[] }[];
  pending: string[]; // work not done yet (e.g. TDS months), written by the desk and the old staff member
  contacts: { name: string; phone?: string; for?: string }[];
  lastVisit?: string;
  lastCashCount?: { at: string; total: number; difference: number | null };
  notes: { by: string; at: string; text: string }[];
  readBy?: { name: string; at: string } | null;
  oldAccessUntil: string; // the old staff member keeps read-only access until this day
}

export function handover(
  issues: Issue[],
  from: { id: string; name: string } | null,
  to: { id: string; name: string },
  extra: { by: string; pending: string[]; contacts: HandoverSheet["contacts"]; lastVisit?: string; lastCashCount?: HandoverSheet["lastCashCount"]; since?: string | null },
  now = new Date(),
): { issues: Issue[]; sheet: HandoverSheet } {
  const at = iso(now);
  const moved = issues.map((i) =>
    isOpen(i) ? { ...i, owner: to.id, ownerName: to.name, events: [...i.events, ev(extra.by, `moved to ${to.name}`, from ? `from ${from.name}` : undefined, at)] } : i,
  );
  const groups = new Map<Area, Issue[]>();
  for (const i of moved.filter((x) => isOpen(x) && inFocus(x, extra.since))) groups.set(i.area, [...(groups.get(i.area) ?? []), i]);
  const open = [...groups.entries()].map(([area, list]) => {
    const sorted = [...list].sort((a, b) => a.firstFound.localeCompare(b.firstFound));
    return { area, count: list.length, oldest: sorted[0].firstFound, items: sorted.map((i) => ({ id: i.id, title: i.title, since: i.firstFound, status: i.status, reason: i.reason })) };
  }).sort((a, b) => a.oldest.localeCompare(b.oldest));
  const until = new Date(now.getTime() + 30 * 86400000).toISOString().slice(0, 10);
  return {
    issues: moved,
    sheet: { id: newId("h"), at, by: extra.by, from, to, open, pending: extra.pending, contacts: extra.contacts, lastVisit: extra.lastVisit, lastCashCount: extra.lastCashCount, notes: [], readBy: null, oldAccessUntil: until },
  };
}
