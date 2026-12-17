// Daily follow-up (docs/AUDIT_DESK.md "Daily follow-up"): every morning the desk lists what in the previous day's
// entries needs correcting (suspense, cash, bank, GST on bills ...) for the client's staff. MVC staff read it first;
// only then can it be sent, by email or WhatsApp, on a click. The next day what was sent and is still not done
// comes again, marked as not done, with how many times it has been asked. Nothing is sent by itself.
// Pure: server.ts keeps the list in R2.
import { categoryOf, onVisitList } from "./categories";
import { dmy } from "./clientreport";
import type { ShareDoc } from "./share-text";
import { isOpen, newId } from "./issues";
import type { Touched } from "./sync";
import type { AuditSettings, Issue } from "./types";

export interface FollowItem {
  id: string; // the issue's id
  kind: string;
  title: string;
  detail?: string;
  date?: string;
  voucher?: string;
  party?: string;
  amount?: number;
  times: number; // how many sent messages it was in before this one (0 = new)
  firstSent?: string; // the day it was first sent to the client's staff
}

export interface FollowUp {
  id: string;
  day: string; // the day whose entries were checked (yesterday): vouchers dated, entered or changed that day
  made: string; // ISO
  items: FollowItem[]; // new points of that day
  pending: FollowItem[]; // sent before and still not done
  done: { title: string; voucher?: string; on: string }[]; // sent before and now corrected
  status: "draft" | "read" | "sent";
  read?: { by: string; at: string };
  sent?: { by: string; at: string; via: ("email" | "whatsapp")[]; to: string[] }[];
}

const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);

const item = (i: Issue, times = 0, firstSent?: string): FollowItem => ({
  id: i.id, kind: categoryOf(i), title: i.title, detail: i.detail, date: i.date, voucher: i.voucher, party: i.party, amount: i.amount, times, firstSent,
});

/** A point is on one of these vouchers: its key carries the voucher's GUID, or its voucher number and date match. */
export function onVouchers(i: Pick<Issue, "key" | "voucher" | "date">, vs: Touched[]): boolean {
  return vs.some((v) => i.key.includes(v.guid) || (!!i.voucher && i.voucher === v.number && i.date === v.date));
}

/**
 * The follow-up for `day` (made the next morning: on the 17th, the 16th's): only open points on vouchers dated that
 * day, or on vouchers entered or changed in Tally that day whatever their date (`touched`: from the pulls of that
 * day). Without the day list (books from before it was kept) points found that day stand in for the changed ones.
 * Plus what earlier messages asked that is still open (asked once more); what they asked that is corrected now is
 * listed as done. GST follow-up points stay with the GST tab.
 */
export function prepareFollowUp(issues: Issue[], earlier: FollowUp[], day: string, now = new Date(), touched?: Touched[]): FollowUp {
  const open = issues.filter((i) => isOpen(i) && onVisitList(i));
  const byId = new Map(issues.map((i) => [i.id, i]));
  // every point ever sent, with how often and since when
  const sent = new Map<string, { times: number; first: string }>();
  for (const f of [...earlier].filter((x) => x.status === "sent" && x.sent?.length).sort((a, b) => a.day.localeCompare(b.day))) {
    const on = ist(f.sent![0].at);
    for (const it of [...f.items, ...f.pending]) {
      const cur = sent.get(it.id);
      sent.set(it.id, { times: (cur?.times ?? 0) + 1, first: cur?.first ?? on });
    }
  }
  const lastSent = [...earlier].filter((x) => x.status === "sent").sort((a, b) => b.day.localeCompare(a.day))[0];
  const pending: FollowItem[] = [];
  const done: FollowUp["done"] = [];
  for (const [id, s] of sent) {
    const i = byId.get(id);
    if (!i) continue;
    if (isOpen(i)) pending.push(item(i, s.times, s.first));
    else if (lastSent && [...lastSent.items, ...lastSent.pending].some((x) => x.id === id)) {
      const closed = [...i.events].reverse().find((e) => e.what === "closed");
      done.push({ title: i.title, voucher: i.voucher, on: closed ? ist(closed.at) : day });
    }
  }
  const ofDay = (i: Issue) => i.date === day || (touched ? onVouchers(i, touched) : ist(i.firstFound) === day);
  const items = open.filter((i) => !sent.has(i.id) && ofDay(i)).map((i) => item(i));
  const order = (a: FollowItem, b: FollowItem) => a.kind.localeCompare(b.kind) || (a.date ?? "").localeCompare(b.date ?? "");
  return { id: newId("f"), day, made: now.toISOString(), items: items.sort(order), pending: pending.sort((a, b) => b.times - a.times || order(a, b)), done, status: "draft" };
}

/** Today's draft replaces an unsent draft of the same day; sent ones are kept (last 90). */
export function keepFollowUp(list: FollowUp[], f: FollowUp): FollowUp[] {
  return [f, ...list.filter((x) => !(x.day === f.day && x.status !== "sent"))].sort((a, b) => b.day.localeCompare(a.day) || b.made.localeCompare(a.made)).slice(0, 90);
}

const line = (x: FollowItem) => [x.title, x.date && dmy(x.date), x.voucher && `Vch ${x.voucher}`, x.party, x.amount !== undefined && `Rs. ${x.amount.toLocaleString("en-IN")}`].filter(Boolean).join(" · ");

/** The WhatsApp message (plain text). */
export function followUpText(f: FollowUp, s: Pick<AuditSettings, "name" | "contacts">, by: string): string {
  const to = s.contacts[0]?.name ?? "Accounts team";
  const out = [`${to} ji, namaste.`, `${s.name}: internal audit follow-up of the entries dated or changed on ${dmy(f.day)}.`, ""];
  if (f.items.length) {
    out.push(`*Points to correct (${f.items.length})*`);
    f.items.forEach((x, n) => out.push(`${n + 1}. ${line(x)}${x.detail ? `\n   ${x.detail}` : ""}`));
    out.push("");
  }
  if (f.pending.length) {
    out.push(`*NOT DONE YET – asked again (${f.pending.length})*`);
    f.pending.forEach((x, n) => out.push(`${n + 1}. ${line(x)}\n   Not done again: asked ${x.times} time(s) since ${dmy(x.firstSent ?? "")}. Please do it today.`));
    out.push("");
  }
  if (f.done.length) out.push(`Done since our last message, thank you: ${f.done.map((d) => d.voucher ? `${d.title} (Vch ${d.voucher})` : d.title).join("; ")}`, "");
  if (!f.items.length && !f.pending.length) out.push("Nothing to correct from these entries. Thank you.", "");
  out.push("Kindly correct these and reply once done, or tell us the reason where it cannot be done.", "", `Regards,`, `${by}, CA Mukul Verma (Internal Audit)`);
  return out.join("\n");
}

/** The same as a document (mail body table, PDF, Excel). */
export function followUpDoc(f: FollowUp, s: Pick<AuditSettings, "name">): ShareDoc {
  const head = ["#", "Kind", "Point", "Date", "Voucher", "Party", "Amount"];
  const rows = (xs: FollowItem[]) => xs.map((x, n) => [n + 1, x.kind, x.detail ? `${x.title}: ${x.detail}` : x.title, dmy(x.date ?? ""), x.voucher ?? "", x.party ?? "", x.amount === undefined ? "" : `Rs. ${x.amount.toLocaleString("en-IN")}`]);
  return {
    title: "Daily follow-up",
    subtitle: `${s.name} · entries dated or changed on ${dmy(f.day)}`,
    sections: [
      ...(f.items.length ? [{ title: `Points to correct (${f.items.length})`, head, rows: rows(f.items) }] : []),
      ...(f.pending.length ? [{ title: `NOT DONE YET – asked again (${f.pending.length})`, note: "These were sent before and are still not done.", head: [...head, "Asked", "Since"], rows: f.pending.map((x, n) => [n + 1, ...rows([x])[0].slice(1), `${x.times} time(s)`, dmy(x.firstSent ?? "")]) }] : []),
      ...(f.done.length ? [{ title: `Done since our last message (${f.done.length})`, head: ["Point", "Voucher", "Corrected on"], rows: f.done.map((d) => [d.title, d.voucher ?? "", dmy(d.on)]) }] : []),
    ],
  };
}
