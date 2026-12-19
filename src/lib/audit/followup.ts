// Daily follow-up (docs/AUDIT_DESK.md "Daily follow-up"): the report for the client's staff of one date or a range
// of dates. It holds everything that affects the books of those dates, in one place: every open point on a voucher
// or bill DATED in the range (not the points merely found or checked on those days), in four sections: points to
// correct (cash, bank, tax on bills ...), entries put to Suspense, Marg vs Tally bills, and the GST follow-up (2B,
// filed GSTR-1 / 3B against the books). Points asked before carry how many times; points asked before and now
// corrected are listed as done. Points of other dates still not done are added only when staff ask for them. MVC
// staff read it first; only then can it be sent, by email or WhatsApp, on a click. Nothing is sent by itself.
// Pure: server.ts keeps the list in R2.
import { categoryOf, onVisitList } from "./categories";
import { dmy } from "./clientreport";
import type { ShareDoc } from "./share-text";
import { isOpen, newId } from "./issues";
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
  from?: string; // the dates whose books it covers (vouchers dated from .. to); older ones have only `day`
  to?: string;
  day: string; // = to (kept for sorting and for the follow-ups made before ranges)
  made: string; // ISO
  carry?: boolean; // points of other dates sent before and still not done were added (`pending`)
  items: FollowItem[]; // points to correct on vouchers of those dates
  suspense?: FollowItem[]; // entries of those dates put to Suspense
  marg?: FollowItem[]; // Marg bills of those dates Tally does not agree with
  gst?: FollowItem[]; // GST follow-up of bills of those dates (2B, filed GSTR-1 / 3B against the books)
  pending: FollowItem[]; // only with `carry`: sent before, still not done, of other dates
  done: { title: string; voucher?: string; date?: string; on: string }[]; // sent before and now corrected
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
const all = (f: FollowUp) => [...f.items, ...(f.suspense ?? []), ...(f.marg ?? []), ...(f.gst ?? []), ...f.pending];

/** The dates a follow-up covers (one made before ranges covers its `day`). */
export const rangeOf = (f: Pick<FollowUp, "from" | "to" | "day">) => ({ from: f.from ?? f.day, to: f.to ?? f.day });
/** "16 Dec 2026" or "10 Dec 2026 to 16 Dec 2026". */
export const rangeText = (f: Pick<FollowUp, "from" | "to" | "day">) => { const r = rangeOf(f); return r.from === r.to ? dmy(r.to) : `${dmy(r.from)} to ${dmy(r.to)}`; };
const onText = (f: FollowUp) => { const r = rangeOf(f); return r.from === r.to ? `dated ${dmy(r.to)}` : `dated ${dmy(r.from)} to ${dmy(r.to)}`; };

/**
 * The follow-up for the dates `from` .. `to` (the daily job makes yesterday's: from = to = yesterday). Everything
 * open that affects the books of those dates: every point on a voucher or bill dated in the range, whenever it was
 * found, whatever the check (a back-dated entry made later comes in its own date's report). Points asked before
 * show how many times; points asked before and corrected now are listed as done. With `carry`, points of other
 * dates that were sent before and are still not done are added as NOT DONE YET.
 */
export function prepareFollowUp(issues: Issue[], earlier: FollowUp[], from: string, to = from, now = new Date(), opts: { carry?: boolean } = {}): FollowUp {
  if (from > to) [from, to] = [to, from];
  const inRange = (i: Pick<Issue, "date">) => !!i.date && i.date >= from && i.date <= to;
  const open = issues.filter(isOpen);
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
  const asked = (i: Issue) => { const s = sent.get(i.id); return item(i, s?.times ?? 0, s?.first); };
  const lastSent = [...earlier].filter((x) => x.status === "sent").sort((a, b) => b.day.localeCompare(a.day))[0];
  const pending: FollowItem[] = [];
  const done: FollowUp["done"] = [];
  for (const [id, s] of sent) {
    const i = byId.get(id);
    if (!i) continue;
    if (isOpen(i)) { if (opts.carry && !inRange(i)) pending.push(item(i, s.times, s.first)); }
    else if (inRange(i) || (opts.carry && lastSent && all(lastSent).some((x) => x.id === id))) {
      const closed = [...i.events].reverse().find((e) => e.what === "closed");
      done.push({ title: i.title, voucher: i.voucher, date: i.date, on: closed ? ist(closed.at) : to });
    }
  }
  const mine = open.filter(inRange);
  const gst = mine.filter((i) => !onVisitList(i) && !isMargTally(i)).map(asked);
  const visit = mine.filter(onVisitList);
  const items = visit.filter((i) => !isSuspense(i) && !isMargTally(i)).map(asked);
  // the Suspense entries, once each (the same voucher can be found from the books and from the bank statement)
  const seenV = new Set<string>();
  const suspense = visit.filter(isSuspense).filter((i) => {
    const k = `${i.voucher ?? i.id}|${i.date ?? ""}`;
    return seenV.has(k) ? false : (seenV.add(k), true);
  }).map(asked);
  // Marg vs Tally bills of those dates; Marg's own change point of a bill that is on the list already not twice
  const mt = visit.filter((i) => i.key.startsWith("marg:tally:"));
  const onList = new Set(mt.map((i) => (i.voucher ?? "").toUpperCase()).filter(Boolean));
  const marg = [...mt, ...visit.filter((i) => i.key.startsWith("gst:marg:") && !onList.has((i.voucher ?? "").toUpperCase()))].map((i) => {
    const since = /Open since (\d{4}-\d{2}-\d{2})/.exec(i.detail ?? "")?.[1] ?? ist(i.firstFound);
    return { ...asked(i), backdated: i.key.startsWith("gst:marg:") || /^Back-dated/.test(i.title), since };
  });
  const order = (a: FollowItem, b: FollowItem) => (a.date ?? "").localeCompare(b.date ?? "") || a.kind.localeCompare(b.kind);
  return {
    id: newId("f"), from, to, day: to, made: now.toISOString(), carry: !!opts.carry || undefined,
    items: items.sort(order),
    suspense: suspense.sort(order),
    marg: marg.sort((a, b) => Number(!!b.backdated) - Number(!!a.backdated) || (a.date ?? "").localeCompare(b.date ?? "")),
    gst: gst.sort(order),
    pending: pending.sort((a, b) => b.times - a.times || order(a, b)), done: done.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "")), status: "draft",
  };
}

/** How many points of each kind it holds (the summary at the top). */
export function followUpSummary(f: FollowUp): { kind: string; count: number; asked: number }[] {
  const m = new Map<string, { kind: string; count: number; asked: number }>();
  for (const x of [...f.items, ...(f.suspense ?? []), ...(f.marg ?? []), ...(f.gst ?? [])]) {
    const c = m.get(x.kind) ?? { kind: x.kind, count: 0, asked: 0 };
    c.count++;
    if (x.times) c.asked++;
    m.set(x.kind, c);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
}

/** A new draft replaces an unsent draft of the same dates; sent ones are kept (last 90). */
export function keepFollowUp(list: FollowUp[], f: FollowUp): FollowUp[] {
  const r = rangeOf(f);
  return [f, ...list.filter((x) => { const q = rangeOf(x); return !(q.from === r.from && q.to === r.to && x.status !== "sent"); })].sort((a, b) => b.day.localeCompare(a.day) || b.made.localeCompare(a.made)).slice(0, 90);
}

const line = (x: FollowItem) => [x.title, x.date && dmy(x.date), x.voucher && `Vch ${x.voucher}`, x.party, x.amount !== undefined && `Rs. ${x.amount.toLocaleString("en-IN")}`].filter(Boolean).join(" · ");
const askedLine = (x: FollowItem) => (x.times ? `\n   Not done again: asked ${x.times} time(s) since ${dmy(x.firstSent ?? "")}.` : "");

/** The WhatsApp message (plain text). */
export function followUpText(f: FollowUp, s: Pick<AuditSettings, "name" | "contacts">, by: string): string {
  const to = s.contacts[0]?.name ?? "Accounts team";
  const susp = f.suspense ?? [], marg = f.marg ?? [], gst = f.gst ?? [];
  const n = f.items.length + susp.length + marg.length + gst.length;
  const out = [`${to} ji, namaste.`, `${s.name}: internal audit report of the entries ${onText(f)} – everything in the books of ${rangeOf(f).from === rangeOf(f).to ? "that date" : "those dates"} still to be corrected, in one place.`, ""];
  if (n) out.push(`Summary: ${followUpSummary(f).map((c) => `${c.kind} ${c.count}`).join("; ")}.`, "");
  const block = (title: string, xs: FollowItem[], after?: string, pre?: (x: FollowItem) => string) => {
    if (!xs.length) return;
    out.push(`*${title} (${xs.length})*`);
    xs.forEach((x, k) => out.push(`${k + 1}. ${pre?.(x) ?? ""}${line(x)}${x.detail ? `\n   ${x.detail}` : ""}${askedLine(x)}`));
    if (after) out.push(after);
    out.push("");
  };
  block("Points to correct", f.items);
  block("Entries put to Suspense", susp, "Please tell us whose entries these are and pass them to the right ledger.");
  const bd = marg.filter((x) => x.backdated).length;
  if (marg.length) block(`Marg vs Tally sales – please correct Tally as per Marg${bd ? `, ${bd} back-dated` : ""}`, marg, undefined, (x) => (x.backdated ? "[BACK-DATED] " : ""));
  block("GST – bills vs GSTR-2B / filed returns", gst);
  if (f.pending.length) {
    out.push(`*NOT DONE YET from other dates – asked again (${f.pending.length})*`);
    f.pending.forEach((x, k) => out.push(`${k + 1}. ${line(x)}\n   Not done again: asked ${x.times} time(s) since ${dmy(x.firstSent ?? "")}. Please do it today.`));
    out.push("");
  }
  if (f.done.length) out.push(`Done since our last message, thank you: ${f.done.map((d) => d.voucher ? `${d.title} (Vch ${d.voucher})` : d.title).join("; ")}`, "");
  if (!n && !f.pending.length) out.push(`Nothing to correct in the entries ${onText(f)}. Thank you.`, "");
  out.push("Kindly correct these and reply once done, or tell us the reason where it cannot be done.", "", `Regards,`, `${by}, CA Mukul Verma (Internal Audit)`);
  return out.join("\n");
}

/** The same as a document (mail body table, PDF, Excel). */
export function followUpDoc(f: FollowUp, s: Pick<AuditSettings, "name">): ShareDoc {
  const head = ["#", "Kind", "Point", "Date", "Voucher", "Party", "Amount", "Asked"];
  const rs = (x: FollowItem) => (x.amount === undefined ? "" : `Rs. ${x.amount.toLocaleString("en-IN")}`);
  const askedCell = (x: FollowItem) => (x.times ? `${x.times} time(s) since ${dmy(x.firstSent ?? "")}` : "new");
  const rows = (xs: FollowItem[]) => xs.map((x, n) => [n + 1, x.kind, x.detail ? `${x.title}: ${x.detail}` : x.title, dmy(x.date ?? ""), x.voucher ?? "", x.party ?? "", rs(x), askedCell(x)]);
  const sum = followUpSummary(f);
  const marg = f.marg ?? [];
  return {
    title: "Daily internal audit report",
    subtitle: `${s.name} · entries ${onText(f)}`,
    sections: [
      ...(sum.length ? [{ title: `Summary of the entries ${onText(f)}`, note: "Everything open in the books of these dates, whenever it was found.", head: ["Kind of point", "Points", "Asked before"], rows: [...sum.map((c) => [c.kind, c.count, c.asked || ""]), ["Total", sum.reduce((t, c) => t + c.count, 0), sum.reduce((t, c) => t + c.asked, 0) || ""]] }] : []),
      ...(f.items.length ? [{ title: `Points to correct (${f.items.length})`, head, rows: rows(f.items) }] : []),
      ...(f.suspense?.length ? [{ title: `Entries put to Suspense (${f.suspense.length})`, note: "Tell us whose entries these are and pass them to the right ledger.", head, rows: rows(f.suspense) }] : []),
      ...(marg.length ? [{
        title: `Marg vs Tally sales – correct Tally as per Marg (${marg.length}${marg.some((x) => x.backdated) ? `, ${marg.filter((x) => x.backdated).length} back-dated` : ""})`,
        note: "Bills of these dates where Tally does not agree with Marg.",
        head: ["#", "Back-dated", "Bill / difference", "Bill date", "Bill no.", "Party", "Amount", "Open since", "Asked"],
        rows: marg.map((x, n) => [n + 1, x.backdated ? "BACK-DATED" : "", x.detail ? `${x.title}: ${x.detail}` : x.title, dmy(x.date ?? ""), x.voucher ?? "", x.party ?? "", rs(x), dmy(x.since ?? ""), askedCell(x)]),
      }] : []),
      ...(f.gst?.length ? [{ title: `GST – bills vs GSTR-2B / filed returns (${f.gst.length})`, note: "Bills of these dates not agreeing with GSTR-2B or with the filed GSTR-1 / GSTR-3B.", head, rows: rows(f.gst) }] : []),
      ...(f.pending.length ? [{ title: `NOT DONE YET from other dates – asked again (${f.pending.length})`, note: "Sent before and still not done.", head: [...head.slice(0, -1), "Asked", "Since"], rows: f.pending.map((x, n) => [...rows([x])[0].slice(0, -1), `${x.times} time(s)`, dmy(x.firstSent ?? "")].map((c, k) => (k === 0 ? n + 1 : c))) }] : []),
      ...(f.done.length ? [{ title: `Done since our last message (${f.done.length})`, head: ["Point", "Date", "Voucher", "Corrected on"], rows: f.done.map((d) => [d.title, dmy(d.date ?? ""), d.voucher ?? "", dmy(d.on)]) }] : []),
    ],
  };
}
