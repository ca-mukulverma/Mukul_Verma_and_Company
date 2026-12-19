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

export async function recipients(s: AuditSettings) {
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
  // the 2B follow-up lists: a bill entered today clears today
  await import("./gst-desk").then((g) => g.refresh2b(code, to)).catch(() => null);
  // Marg vs Tally: a bill entered or corrected in Tally clears today; new differences become points
  await import("./margtally-desk").then((m) => m.refreshMargTally(code, DESK, to)).catch(() => null);
  const run: AutoRun = { at: start, from, to, ...r.sync, problems: r.run.problems };
  await writeJson(K.auto(code), run, undefined);
  const points = newPoints(await issuesOf(code, { settings: s }), start);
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
 * not run the checks (and notify) every few minutes; after "Check now" (asked) at once. When it is too soon, `pending` tells the agent to ask again
 * later; asking costs one Redis call.
 */
export async function autoCheckSoon(code: string, { asked = false } = {}): Promise<{ checks: string; pending: boolean }> {
  try {
    if (asked) {
      // after "Check now": run at once, but not twice within 2 minutes (two PCs answering the same press) and at most
      // 10 times an hour; the next hourly round catches anything left
      const n = await redis.incr(`audit:askedchecks:${code}`);
      if (n === 1) await redis.expire(`audit:askedchecks:${code}`, 3600);
      if (n > 10 || !(await redis.set(`audit:askedcheck:${code}`, "1", "EX", 120, "NX"))) return { checks: "checked a moment ago", pending: true };
      await redis.set(`audit:autocheck:${code}`, "1", "EX", 3600);
    } else if (!(await redis.set(`audit:autocheck:${code}`, "1", "EX", 3600, "NX"))) return { checks: "checked less than an hour ago", pending: true };
  } catch { /* no Redis: run anyway */ }
  return { checks: await autoCheck(code, { force: asked }), pending: false };
}

/** Daily job step: the 2B lists, the monthly parties review and the reminders, for every client. */
export async function runDailyGst() {
  if (!r2Configured()) return { message: "R2 not set up" };
  const { dailyGst } = await import("./gst-desk");
  const out: string[] = [];
  for (const c of await auditClients()) {
    try { out.push(`${c.code}: ${await dailyGst(c.code)}`); } catch (e) { out.push(`${c.code}: ${(e as Error).message}`); }
  }
  return { message: out.join("; ") || "no audit clients" };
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
