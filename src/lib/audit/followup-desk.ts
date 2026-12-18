// The daily follow-up kept in R2 (audit/<CODE>/followups.json), made each morning by the daily job and on demand,
// read by MVC staff, then sent by them (followup.ts has the rules). Nothing goes to the client by itself.
import { createNotification } from "@/lib/notifications";
import { r2Configured } from "@/lib/r2";
import { recipients } from "./auto";
import { followUpDoc, keepFollowUp, prepareFollowUp, type FollowItem, type FollowUp } from "./followup";
import { actOn, auditClients, issuesOf, K, read, settingsOf, syncState, update } from "./server";
import { logSent, mailDoc } from "./share";
import type { Actor } from "./issues";

const istDay = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
export const yesterday = (now = new Date()) => new Date(Date.parse(istDay(now) + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);

/** Every point a follow-up asks about. */
const ids = (f: FollowUp) => ([...f.items, ...(f.suspense ?? []), ...(f.marg ?? []), ...f.pending] as FollowItem[]).map((x) => x.id);

export async function followUps(code: string) {
  return read<FollowUp[]>(K.followups(code), []);
}

/** Prepare (or prepare again) the follow-up for a day: an unsent one of that day is replaced. */
export async function makeFollowUp(code: string, day = yesterday()): Promise<FollowUp> {
  const [issues, earlier, st] = await Promise.all([issuesOf(code), followUps(code), syncState(code)]);
  // the day list of changed vouchers is kept once the desk has it (a day with no changes then has none)
  const touched = st.touched ? st.touched[day] ?? [] : undefined;
  const f = prepareFollowUp(issues, earlier.filter((x) => x.day < day || x.status === "sent"), day, new Date(), touched);
  await update<FollowUp[]>(K.followups(code), () => [], (list) => keepFollowUp(list, f));
  return f;
}

export async function markRead(code: string, id: string, who: Actor) {
  let out: FollowUp | null = null;
  await update<FollowUp[]>(K.followups(code), () => [], (list) => list.map((f) => (f.id === id && f.status === "draft" ? (out = { ...f, status: "read", read: { by: who.name, at: new Date().toISOString() } }) : f)));
  return out;
}

/** Send a follow-up that staff have read: by email (from "Audit-CA Mukul Verma"), or note that it went on WhatsApp. */
export async function sendFollowUp(code: string, id: string, who: Actor, via: "email" | "whatsapp", to: string[]) {
  const s = await settingsOf(code);
  if (!s) throw new Error("Not set up");
  const f = (await followUps(code)).find((x) => x.id === id);
  if (!f) throw new Error("No such follow-up");
  if (f.status === "draft") throw new Error("Read the list first and press \"I have read it\"");
  if (!to.length) throw new Error("Choose who gets it");
  let failed: string[] = [];
  if (via === "email") {
    const r = await mailDoc(code, who, {
      doc: followUpDoc(f, s), to, ids: ids(f), what: "Daily follow-up", greeting: s.contacts.find((c) => c.email && to.includes(c.email))?.name,
      intro: `Internal audit follow-up of the entries dated or changed on ${f.day}, the entries put to Suspense that day, and every Marg bill not yet agreeing with Tally (back-dated ones marked). Points still not done from our earlier messages are listed as NOT DONE YET.`,
    });
    if (!r.sent) throw new Error(r.failed[0] ?? "Not sent");
    failed = r.failed;
  } else await logSent(code, { at: new Date().toISOString(), by: who.name, to, subject: `Daily follow-up of ${f.day}`, ids: ids(f), what: "Daily follow-up", via: "whatsapp" });
  const at = new Date().toISOString();
  await update<FollowUp[]>(K.followups(code), () => [], (list) => list.map((x) => (x.id === id ? { ...x, status: "sent", sent: [...(x.sent ?? []), { by: who.name, at, via: [via], to }] } : x)));
  // the points are logged as asked (whom and when), as on the problem list
  const asked = ids(f);
  if (asked.length) await actOn(code, asked, { kind: "ask", whom: to.join(", "), note: `Daily follow-up of ${f.day} (${via})` }, who);
  return { failed };
}

/** Daily job step: each client's follow-up of yesterday is prepared and its staff told to read it. */
export async function runFollowUps(now = new Date()) {
  if (!r2Configured()) return { message: "R2 not set up" };
  const day = yesterday(now);
  const out: string[] = [];
  for (const c of await auditClients()) {
    try {
      const s = await settingsOf(c.code);
      if (!s) continue;
      if ((await followUps(c.code)).some((f) => f.day === day && f.status === "sent")) continue;
      const f = await makeFollowUp(c.code, day);
      const susp = f.suspense?.length ?? 0, marg = f.marg?.length ?? 0, bd = f.marg?.filter((x) => x.backdated).length ?? 0;
      out.push(`${c.code}: ${f.items.length} new, ${susp} suspense, ${marg} Marg vs Tally, ${f.pending.length} pending`);
      if (f.items.length || f.pending.length || susp || marg) {
        const { to, from } = await recipients(s);
        const people = s.staff?.id ? [s.staff.id, ...(s.reviewer?.id ? [s.reviewer.id] : [])] : to;
        const parts = [`${f.items.length} new point(s) from the entries dated or changed on ${day}`, susp && `${susp} entr${susp === 1 ? "y" : "ies"} put to Suspense`, marg && `${marg} Marg bill(s) not agreeing with Tally${bd ? ` (${bd} back-dated)` : ""}`, `${f.pending.length} still not done`].filter(Boolean);
        if (from) for (const id of people) await createNotification({ title: `${s.name}: daily follow-up ready to read`, content: `${parts.join(", ")}. Read it, then send it to the client's staff: Internal Audit → Queries to Clear → Daily follow-up.`, sentById: from, sentToId: id });
      }
    } catch (e) { out.push(`${c.code}: ${(e as Error).message}`); }
  }
  return { message: out.join("; ") || "no audit clients" };
}
