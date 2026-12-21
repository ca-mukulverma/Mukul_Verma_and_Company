// The 15-day report (plan K-1) and pushing items to the staff member (K-1a). Notifications use the app's own
// notification list and phone push. Nothing ever goes to the client: everything is internal to MVC (decision 16).
import { prisma } from "@/lib/prisma";
import { createNotification } from "@/lib/notifications";
import { readJson, r2Configured, writeJson } from "@/lib/r2";
import { health } from "./agent";
import { Tree } from "./books";
import { missingFiles, report15, type Report15 } from "./report";
import { auditClients, cashCounts, fileIndex, issuesOf, K, settingsOf, suspenseFromLastRun, syncState, visitsOf, read } from "./server";
import type { AuditSettings, Masters } from "./types";

/** The last finished half-month on `today`: 1st-15th once the 16th comes, 16th-end once the next month comes. */
export function lastWindow(today: string): { from: string; to: string } {
  const d = Number(today.slice(8, 10));
  if (d >= 16) return { from: today.slice(0, 8) + "01", to: today.slice(0, 8) + "15" };
  const prevEnd = new Date(Date.parse(today.slice(0, 8) + "01T00:00:00Z") - 86400000).toISOString().slice(0, 10);
  return { from: prevEnd.slice(0, 8) + "16", to: prevEnd };
}

export async function makeReport(s: AuditSettings, from: string, to: string): Promise<Report15> {
  const [issues, visits, cash, st, files, masters] = await Promise.all([
    issuesOf(s.code, { settings: s }), visitsOf(s.code), cashCounts(s.code), syncState(s.code), fileIndex(s.code), read<Masters | null>(K.masters(s.code), null),
  ]);
  const banks = masters ? (() => { const t = new Tree(masters); return masters.ledgers.filter((l) => t.isBank(l.name)).map((l) => l.name); })() : [];
  const months = [...new Set([from.slice(0, 7), to.slice(0, 7)])];
  // the month before the report's last month: its files should all be in by now
  const due = new Date(Date.parse(to.slice(0, 8) + "01T00:00:00Z") - 86400000).toISOString().slice(0, 7);
  const ag = await health(s.code, st.lastPull, st.lastPullPc);
  return report15({
    settings: s, issues, from, to, visits, cashCounts: cash,
    suspense: await suspenseFromLastRun(s.code),
    agent: ag,
    missing: [...new Set([due, ...months])].sort().map((m) => ({ month: m, files: missingFiles(files, s, m, banks) })),
  });
}

async function admins() {
  return prisma.user.findMany({ where: { role: "ADMIN", isActive: true }, select: { id: true } });
}

/** People who get the 15-day report: Admin and the client's reviewer (decision 15). */
export async function reportRecipients(s: AuditSettings) {
  const ids = new Set((await admins()).map((a) => a.id));
  if (s.reviewer?.id) ids.add(s.reviewer.id);
  return [...ids];
}

export async function sendReport(r: Report15, s: AuditSettings, sentById?: string) {
  const to = await reportRecipients(s);
  const from = sentById ?? to[0];
  if (!from) return 0;
  const head = `${r.counts.open} open, ${r.stuck.length} need attention (reason not OK / stuck), ${r.counts.closed} closed in ${r.from}..${r.to}.`;
  const extra = [r.agent.alert, r.missingFiles.length ? `${r.missingFiles.reduce((t, m) => t + m.files.length, 0)} files missing` : null].filter(Boolean).join(" ");
  for (const id of to) {
    await createNotification({
      title: `Internal Audit 15-day report: ${s.name}`,
      content: `${head}${extra ? " " + extra : ""} Open: /dashboard/audit/${s.code}?tab=reports&r=${r.to}`,
      sentById: from,
      sentToId: id,
    });
  }
  return to.length;
}

/** Daily job step: makes and sends each client's report for the last half-month once (catches up if a day was missed). */
export async function runAuditReports(now = new Date()) {
  if (!r2Configured()) return { message: "R2 not set up" };
  const today = new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
  const w = lastWindow(today);
  let made = 0;
  for (const c of await auditClients()) {
    const s = await settingsOf(c.code);
    if (!s) continue;
    if (await readJson(K.report(c.code, w.to))) continue;
    const r = await makeReport(s, w.from, w.to);
    await writeJson(K.report(c.code, w.to), r, undefined);
    await sendReport(r, s);
    made++;
  }
  return { message: `${made} audit report(s) made for ${w.from}..${w.to}` };
}

/** Admin / reviewer pushed items to the staff member: one notification listing them. */
export async function notifyPush(s: AuditSettings, titles: string[], byId: string, byName: string, note?: string, due?: string) {
  if (!s.staff?.id || !titles.length) return false;
  await createNotification({
    title: `Internal Audit: ${titles.length} item(s) pushed to you - ${s.name}`,
    content: `${byName}: ${note ? note + " - " : ""}${titles.slice(0, 5).join("; ")}${titles.length > 5 ? ` and ${titles.length - 5} more` : ""}${due ? `. By ${due}.` : ""} They are at the top of your next visit list: /dashboard/audit/${s.code}`,
    sentById: byId,
    sentToId: s.staff.id,
  });
  return true;
}
