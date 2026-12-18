// Daily follow-up (docs/AUDIT_DESK.md "Daily follow-up"): every morning the desk lists what in the previous day's
// entries needs correcting (cash, bank, GST on bills ...) for the client's staff, with two sections of their own:
// the entries put to Suspense that day, and every bill where Tally does not agree with Marg yet (back-dated ones
// marked), which comes again every day until Tally is corrected. MVC staff read it first; only then can it be sent,
// by email or WhatsApp, on a click. The next day what was sent and is still not done comes again, marked as not done,
// with how many times it has been asked. Nothing is sent by itself.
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
  backdated?: boolean; // Marg vs Tally: Marg changed or made the bill after its day, or it was found long after
  since?: string; // Marg vs Tally: open since (the day the difference was first found)
}

export interface FollowUp {
  id: string;
  day: string; // the day whose entries were checked (yesterday): vouchers dated, entered or changed that day
  made: string; // ISO
  items: FollowItem[]; // new points of that day
  suspense?: FollowItem[]; // entries put to Suspense that day (dated, entered or changed that day), new
  marg?: FollowItem[]; // every Marg bill Tally does not agree with yet, until corrected (new and asked before)
  pending: FollowItem[]; // sent before and still not done (not the Marg ones: those stay in `marg`)
  done: { title: string; voucher?: string; on: string }[]; // sent before and now corrected
  status: "draft" | "read" | "sent";
  read?: { by: string; at: string };
  sent?: { by: string; at: string; via: ("email" | "whatsapp")[]; to: string[] }[];
}

const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);

const item = (i: Issue, times = 0, firstSent?: string): FollowItem => ({
  id: i.id, kind: categoryOf(i), title: i.title, detail: i.detail, date: i.date, voucher: i.voucher, party: i.party, amount: i.amount, times, firstSent,
});

const SUSPENSE = ["suspense_entry", "suspense_old", "bank_to_suspense"];
/** An entry put to a Suspense ledger (from the books, or a bank line booked to Suspense). */
export const isSuspense = (i: Pick<Issue, "check">) => SUSPENSE.includes(i.check);
/** Marg vs Tally: a bill Tally does not agree with yet, or Marg's own change of a bill after its day. */
export const isMargTally = (i: Pick<Issue, "key">) => i.key.startsWith("marg:tally:") || i.key.startsWith("gst:marg:");
const all = (f: FollowUp) => [...f.items, ...(f.suspense ?? []), ...(f.marg ?? []), ...f.pending];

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
    for (const it of all(f)) {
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
    if (isOpen(i)) { if (!isMargTally(i)) pending.push(item(i, s.times, s.first)); }
    else if (lastSent && all(lastSent).some((x) => x.id === id)) {
      const closed = [...i.events].reverse().find((e) => e.what === "closed");
      done.push({ title: i.title, voucher: i.voucher, on: closed ? ist(closed.at) : day });
    }
  }
  const ofDay = (i: Issue) => i.date === day || (touched ? onVouchers(i, touched) : ist(i.firstFound) === day);
  const items = open.filter((i) => !sent.has(i.id) && ofDay(i) && !isSuspense(i) && !isMargTally(i)).map((i) => item(i));
  // the day's Suspense entries, once each (the same voucher can be found from the books and from the bank statement)
  const seenV = new Set<string>();
  const suspense = open.filter((i) => !sent.has(i.id) && ofDay(i) && isSuspense(i)).filter((i) => {
    const k = `${i.voucher ?? i.id}|${i.date ?? ""}`;
    return seenV.has(k) ? false : (seenV.add(k), true);
  }).map((i) => item(i));
  // Marg vs Tally: every bill still not agreeing, whatever its date, until Tally is corrected; Marg's own change
  // point of a bill that is on the list already is not listed twice
  const mt = open.filter((i) => i.key.startsWith("marg:tally:"));
  const onList = new Set(mt.map((i) => (i.voucher ?? "").toUpperCase()).filter(Boolean));
  const marg = [...mt, ...open.filter((i) => i.key.startsWith("gst:marg:") && !onList.has((i.voucher ?? "").toUpperCase()))].map((i) => {
    const s = sent.get(i.id);
    const since = /Open since (\d{4}-\d{2}-\d{2})/.exec(i.detail ?? "")?.[1] ?? ist(i.firstFound);
    return { ...item(i, s?.times ?? 0, s?.first), backdated: i.key.startsWith("gst:marg:") || /^Back-dated/.test(i.title), since };
  });
  const order = (a: FollowItem, b: FollowItem) => a.kind.localeCompare(b.kind) || (a.date ?? "").localeCompare(b.date ?? "");
  return {
    id: newId("f"), day, made: now.toISOString(), items: items.sort(order),
    suspense: suspense.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")),
    marg: marg.sort((a, b) => Number(!!b.backdated) - Number(!!a.backdated) || (a.date ?? "").localeCompare(b.date ?? "")),
    pending: pending.sort((a, b) => b.times - a.times || order(a, b)), done, status: "draft",
  };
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
  const susp = f.suspense ?? [], marg = f.marg ?? [];
  if (susp.length) {
    out.push(`*Entries put to Suspense on ${dmy(f.day)} (${susp.length})*`);
    susp.forEach((x, n) => out.push(`${n + 1}. ${line(x)}${x.detail ? `\n   ${x.detail}` : ""}`));
    out.push("Please tell us whose entries these are and pass them to the right ledger.", "");
  }
  if (marg.length) {
    const bd = marg.filter((x) => x.backdated).length;
    out.push(`*Marg vs Tally sales – please correct Tally as per Marg (${marg.length}${bd ? `, ${bd} back-dated` : ""})*`);
    marg.forEach((x, n) => out.push(`${n + 1}. ${x.backdated ? "[BACK-DATED] " : ""}${line(x)}${x.detail ? `\n   ${x.detail}` : ""}${x.times ? `\n   Not done again: asked ${x.times} time(s) since ${dmy(x.firstSent ?? "")}.` : ""}`));
    out.push("These come every day until Tally agrees with Marg.", "");
  }
  if (f.pending.length) {
    out.push(`*NOT DONE YET – asked again (${f.pending.length})*`);
    f.pending.forEach((x, n) => out.push(`${n + 1}. ${line(x)}\n   Not done again: asked ${x.times} time(s) since ${dmy(x.firstSent ?? "")}. Please do it today.`));
    out.push("");
  }
  if (f.done.length) out.push(`Done since our last message, thank you: ${f.done.map((d) => d.voucher ? `${d.title} (Vch ${d.voucher})` : d.title).join("; ")}`, "");
  if (!f.items.length && !f.pending.length && !susp.length && !marg.length) out.push("Nothing to correct from these entries. Thank you.", "");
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
      ...(f.suspense?.length ? [{ title: `Entries put to Suspense on ${dmy(f.day)} (${f.suspense.length})`, note: "Tell us whose entries these are and pass them to the right ledger.", head, rows: rows(f.suspense) }] : []),
      ...(f.marg?.length ? [{
        title: `Marg vs Tally sales – correct Tally as per Marg (${f.marg.length}${f.marg.some((x) => x.backdated) ? `, ${f.marg.filter((x) => x.backdated).length} back-dated` : ""})`,
        note: "Every bill where Tally does not agree with Marg yet, whatever its date. Each comes every day until Tally is corrected.",
        head: ["#", "Back-dated", "Bill / difference", "Bill date", "Bill no.", "Party", "Amount", "Open since", "Asked"],
        rows: f.marg.map((x, n) => [n + 1, x.backdated ? "BACK-DATED" : "", x.detail ? `${x.title}: ${x.detail}` : x.title, dmy(x.date ?? ""), x.voucher ?? "", x.party ?? "", x.amount === undefined ? "" : `Rs. ${x.amount.toLocaleString("en-IN")}`, dmy(x.since ?? ""), x.times ? `${x.times} time(s) since ${dmy(x.firstSent ?? "")}` : "new"]),
      }] : []),
      ...(f.pending.length ? [{ title: `NOT DONE YET – asked again (${f.pending.length})`, note: "These were sent before and are still not done.", head: [...head, "Asked", "Since"], rows: f.pending.map((x, n) => [n + 1, ...rows([x])[0].slice(1), `${x.times} time(s)`, dmy(x.firstSent ?? "")]) }] : []),
      ...(f.done.length ? [{ title: `Done since our last message (${f.done.length})`, head: ["Point", "Voucher", "Corrected on"], rows: f.done.map((d) => [d.title, d.voucher ?? "", dmy(d.on)]) }] : []),
    ],
  };
}
