// The Internal Audit report to the client (docs/AUDIT_DESK.md "Reports"): a letter-style report for a period with
// every query identified, grouped by kind, and where each stands on the report date. A query corrected by then is
// marked "Corrected on <date>". Downloaded as PDF / Excel, or mailed from "Audit-CA Mukul Verma" when staff press
// Send. Pure: the screens and the server use it.
import { categoryOf } from "./categories";
import type { ShareDoc } from "./share-text";
import type { AuditSettings, Issue } from "./types";

export interface ClientReportRow {
  n: number;
  kind: string;
  date: string;
  voucher: string;
  party: string;
  amount: number | null;
  query: string;
  found: string; // yyyy-mm-dd
  status: string; // "Corrected on 12 Dec 2026" / "Pending" / "Pending: <reason given>"
  corrected: boolean;
}

export interface ClientReport {
  code: string;
  name: string;
  from: string;
  to: string;
  made: string;
  by: string;
  rows: ClientReportRow[];
  summary: { kind: string; found: number; corrected: number; pending: number }[];
  totals: { found: number; corrected: number; pending: number };
}

const ist = (iso: string) => new Date(Date.parse(iso) + 330 * 60000).toISOString().slice(0, 10);
export const dmy = (d: string) => (d ? new Date(d.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "");

/** Where a query stood at the end of the report date: corrected (and when), or pending. */
export function statusOn(i: Issue, day: string): { corrected: boolean; on?: string; text: string } {
  const evs = i.events.filter((e) => ist(e.at) <= day);
  const last = [...evs].reverse().find((e) => ["closed", "reopened", "found"].includes(e.what));
  if (last?.what === "closed") {
    const on = ist(last.at);
    const byChecks = last.by === "Desk" || /cleared|confirm/i.test(last.note ?? "");
    return { corrected: true, on, text: byChecks ? `Corrected on ${dmy(on)}` : `Closed on ${dmy(on)}${last.note ? ` (${last.note})` : ""}` };
  }
  const reason = [...evs].reverse().find((e) => e.what.startsWith("not done"));
  const doneMark = [...evs].reverse().find((e) => e.what === "done");
  if (doneMark && (!reason || doneMark.at > reason.at)) return { corrected: false, text: `Done on ${dmy(ist(doneMark.at))}, being confirmed from the books` };
  return { corrected: false, text: reason ? `Pending: ${reason.note ?? reason.what.replace(/^not done:?\s*/, "")}` : "Pending" };
}

/** Every query found up to the report date that was still open at the start of the period or found within it. */
export function clientReport(issues: Issue[], s: Pick<AuditSettings, "code" | "name">, from: string, to: string, by: string, now = new Date()): ClientReport {
  const before = new Date(Date.parse(from + "T00:00:00Z") - 864e5).toISOString().slice(0, 10);
  // found by the report date, and not already corrected before the period began
  const rel = issues.filter((i) => ist(i.firstFound) <= to && !statusOn(i, before).corrected);
  const rows = rel
    .map((i) => ({ i, kind: categoryOf(i), st: statusOn(i, to) }))
    .sort((a, b) => Number(a.st.corrected) - Number(b.st.corrected) || a.kind.localeCompare(b.kind) || (a.i.date ?? "").localeCompare(b.i.date ?? ""))
    .map(({ i, kind, st }, n) => ({
      n: n + 1, kind, date: i.date ?? "", voucher: i.voucher ?? "", party: i.party ?? "", amount: i.amount ?? null,
      query: i.detail ? `${i.title}: ${i.detail}` : i.title, found: ist(i.firstFound), status: st.text, corrected: st.corrected,
    }));
  const kinds = new Map<string, { kind: string; found: number; corrected: number; pending: number }>();
  for (const r of rows) {
    const x = kinds.get(r.kind) ?? { kind: r.kind, found: 0, corrected: 0, pending: 0 };
    x.found++;
    if (r.corrected) x.corrected++; else x.pending++;
    kinds.set(r.kind, x);
  }
  const summary = [...kinds.values()].sort((a, b) => b.pending - a.pending || b.found - a.found);
  return {
    code: s.code, name: s.name, from, to, made: now.toISOString(), by, rows, summary,
    totals: { found: rows.length, corrected: rows.filter((r) => r.corrected).length, pending: rows.filter((r) => !r.corrected).length },
  };
}

const money = (n: number | null) => (n === null ? "" : `Rs. ${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);

/** The report as a document for the PDF / Excel / mail. */
export function clientReportDoc(r: ClientReport): ShareDoc {
  return {
    title: "Internal Audit Report",
    subtitle: `${r.name} · ${dmy(r.from)} to ${dmy(r.to)}`,
    intro: [
      `To: The Management, ${r.name}`,
      `Subject: Internal audit queries for the period ${dmy(r.from)} to ${dmy(r.to)}`,
      `During our internal audit of your books for this period we identified ${r.totals.found} point(s). As on ${dmy(r.to)}, ${r.totals.corrected} have been corrected and ${r.totals.pending} are pending. The pending points are listed first; kindly get them corrected at the earliest and let us know the reason wherever a point cannot be corrected.`,
    ],
    sections: [
      { title: "Summary by kind of query", head: ["Kind of query", "Found", "Corrected", "Pending"], rows: [...r.summary.map((x) => [x.kind, x.found, x.corrected, x.pending]), ["Total", r.totals.found, r.totals.corrected, r.totals.pending]] },
      { title: "Queries and their status", note: "Status as on the report date. 'Corrected on' = the books no longer show the problem from that date.", head: ["#", "Kind", "Date", "Voucher", "Party", "Amount", "Query", "Status"], rows: r.rows.map((x) => [x.n, x.kind, dmy(x.date), x.voucher, x.party, money(x.amount), x.query, x.status]) },
    ],
  };
}
