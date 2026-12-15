// Automatic checking (docs/AUDIT_DESK.md "Automatic checks"): the client's staff put documents in the shared folder
// every day; the agent brings them and the Tally changes. After that the desk runs the checks by itself and tells
// the visit staff, the reviewer and Admin what is new. Nothing goes to the client.
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notifications";
import { r2Configured, writeJson } from "@/lib/r2";
import { redis } from "@/lib/redis";
import type { Actor } from "./issues";
import { auditClients, fileIndex, issuesOf, K, read, runFor, settingsOf, syncState } from "./server";
import type { AuditSettings } from "./types";
import { autoFrom, message, newPoints, somethingNew, type AutoRun } from "./auto-rules";

export type { AutoRun };

export const DESK: Actor = { id: "desk", name: "Desk (automatic)", role: "admin" };

const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);

async function recipients(s: AuditSettings) {
  const admins = await prisma.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } });
  const ids = new Set(admins.map((a) => a.id));
  if (s.staff?.id) ids.add(s.staff.id);
  if (s.reviewer?.id) ids.add(s.reviewer.id);
  return { to: [...ids], from: admins[0]?.id ?? [...ids][0] };
}

/** Runs the checks if anything new came in (or `force`) and notifies. Returns what happened, for logs. */
export async function autoCheck(code: string, opts: { force?: boolean; now?: Date } = {}): Promise<string> {
  const s = await settingsOf(code);
  if (!s) return "not set up";
  const [st, files, last] = await Promise.all([syncState(code), fileIndex(code), read<AutoRun | null>(K.auto(code), null)]);
  if (!st.fullDone) return "first pull not finished";
  if (!opts.force && !somethingNew(last, st.lastPull, files.map((f) => f.at))) return "nothing new";
  const start = (opts.now ?? new Date()).toISOString();
  const to = istToday(opts.now), from = autoFrom(to);
  const r = await runFor(code, s, from, to, DESK);
  const run: AutoRun = { at: start, from, to, ...r.sync, problems: r.run.problems };
  await writeJson(K.auto(code), run, undefined);
  const points = newPoints(await issuesOf(code), start);
  const problems = r.run.problems.filter((p) => !(last?.problems ?? []).includes(p)); // each unreadable file once
  if (points.length || problems.length) {
    const m = message(s, points, problems);
    const { to: people, from: sender } = await recipients(s);
    if (sender) for (const id of people) await createNotification({ title: m.title, content: m.content, sentById: sender, sentToId: id });
  }
  return `${points.length} new, ${r.sync.closed} closed`;
}

/**
 * After the agent sent changes or files: run now, at most once an hour per client, so a day of entries in Tally does
 * not run the checks (and notify) every few minutes. When it is too soon, `pending` tells the agent to ask again
 * later; asking costs one Redis call.
 */
export async function autoCheckSoon(code: string): Promise<{ checks: string; pending: boolean }> {
  try {
    if (!(await redis.set(`audit:autocheck:${code}`, "1", "EX", 3600, "NX"))) return { checks: "checked less than an hour ago", pending: true };
  } catch { /* no Redis: run anyway */ }
  return { checks: await autoCheck(code), pending: false };
}

/** Daily job step: catches anything the agent's triggers missed. */
export async function runAutoChecks() {
  if (!r2Configured()) return { message: "R2 not set up" };
  const out: string[] = [];
  for (const c of await auditClients()) {
    try { out.push(`${c.code}: ${await autoCheck(c.code)}`); } catch (e) { out.push(`${c.code}: ${(e as Error).message}`); }
  }
  return { message: out.join("; ") || "no audit clients" };
}
