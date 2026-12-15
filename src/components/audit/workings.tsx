"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { RunResult } from "@/lib/audit/run";
import { call, day, inr, when } from "./api";

type Run = RunResult & { by: string; problems: string[] };

export function T({ head, rows }: { head: string[]; rows: (string | number | null | undefined)[][] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing.</p>;
  return (
    <div className="max-h-96 overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-background"><tr className="text-left text-muted-foreground">{head.map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t">{r.map((c, j) => <td key={j} className="py-1 pr-3 align-top">{c ?? "–"}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

// The last run's workings: BRS, suspense, GSTR-2B match, TDS, RCM and the two companies' accounts (docs/AUDIT_DESK.md).
export function WorkingsTab({ code }: { code: string }) {
  const [run, setRun] = useState<Run | null | undefined>(undefined);
  useEffect(() => { call<{ run: Run | null }>(code, "run").then((d) => setRun(d?.run ?? null)); }, [code]);
  if (run === undefined) return <Skeleton className="h-64" />;
  if (!run) return <p className="text-sm text-muted-foreground">Run the checks on the Overview first.</p>;
  const w = run.work;
  const b2bOff = w.b2b.filter((r) => r.status !== "matched");
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Run {when(run.at)} by {run.by} for {day(run.from)} – {day(run.to)}.</p>

      <Card>
        <CardHeader><CardTitle className="text-base">Bank reconciliation</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {!w.bank.length && <p className="text-sm text-muted-foreground">No bank statement uploaded for this period.</p>}
          {w.bank.map((b) => (
            <div key={b.ledger} className="space-y-2">
              <p className="font-medium">{b.ledger}</p>
              {b.brs && (
                <p className="text-sm">On {day(b.brs.date)}: books {inr(b.brs.books)} · bank {inr(b.brs.bank)} · worked {inr(b.brs.worked)} · <span className={b.brs.difference && Math.abs(b.brs.difference) > 1 ? "text-destructive" : ""}>difference {inr(b.brs.difference)}</span></p>
              )}
              <p className="text-xs text-muted-foreground">{b.match.paired.length} matched · {b.match.notInBooks.length} on the statement only · {b.match.notInBank.length} in Tally only · {b.match.twice.length} entered twice</p>
              {b.match.notInBooks.length > 0 && <T head={["Date", "Statement narration", "Amount"]} rows={b.match.notInBooks.map((l) => [day(l.date), l.narration, inr(l.amount)])} />}
              {b.brs && (b.brs.issuedNotCleared.length + b.brs.depositedNotCredited.length > 0) && (
                <T head={["Date", "Vch", "In Tally, not yet in bank", "Amount"]} rows={[...b.brs.issuedNotCleared, ...b.brs.depositedNotCredited].map((l) => [day(l.date), l.number, l.other || l.narration, inr(l.amount)])} />
              )}
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Suspense</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          {!w.suspense.length && <p className="text-sm text-muted-foreground">No suspense ledger used.</p>}
          {w.suspense.map((s) => (
            <div key={s.ledger} className="space-y-1">
              <p className="font-medium">{s.ledger}{s.rising && <span className="ml-2 text-destructive">rising</span>}</p>
              <p className="text-xs text-muted-foreground">{s.months.map((m) => `${m.month}: ${inr(m.closing)}`).join(" · ")}</p>
              <T head={["Date", "Vch", "Age (days)", "Narration", "Amount"]} rows={s.open.map((x) => [day(x.date), `${x.type} ${x.number}`, x.age, x.narration, inr(x.amount)])} />
            </div>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Purchase register vs GSTR-2B</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground">{w.b2b.length - b2bOff.length} matched · {b2bOff.length} to look at</p>
          <T head={["Status", "Supplier", "Bill / 2B no.", "Date", "Taxable (books / 2B)", "What differs"]} rows={b2bOff.map((r) => [
            r.status.replace(/_/g, " "), r.bill?.party ?? r.doc?.supplier, r.bill?.ref || r.doc?.invNo, day(r.bill?.date ?? r.doc?.date),
            `${r.bill ? inr(r.bill.taxable) : "–"} / ${r.doc ? inr(r.doc.taxable) : "–"}`, r.why.join(", "),
          ])} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">TDS</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <T head={["Month", "Section", "Due", "Deducted", "Paid", "Paid on", "Due date"]} rows={w.tdsMonths.map((m) => [m.month, m.section, inr(m.due), inr(m.deducted), inr(m.paid), m.paidOn ? day(m.paidOn) : null, day(m.dueDate)])} />
          <T head={["Date", "Vch", "Party", "PAN", "Sec", "Amount", "Rate", "Due", "Deducted", "Note"]} rows={w.tds.filter((r) => r.due > 0 || r.deducted > 0).map((r) => [day(r.date), r.voucher, r.party, r.pan || "none", r.section, inr(r.amount), `${r.rate}%`, inr(r.due), inr(r.deducted), r.reason])} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">RCM (ledgers chosen in Settings; month by month on the GST tab)</CardTitle></CardHeader>
        <CardContent>
          <T head={["Date", "Vch", "Transporter", "Bill", "Amount", "In 2B", "RCM due"]} rows={w.rcm.map((r) => [day(r.date), r.voucher, r.party, r.billNo, inr(r.amount), r.in2b ? "yes" : "no", inr(r.rcm)])} />
        </CardContent>
      </Card>

      {w.interco && (
        <Card>
          <CardHeader><CardTitle className="text-base">Between the two companies</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p>Here: {w.interco.aLedger ?? "no ledger"} {inr(w.interco.aBalance)} · other company: {w.interco.bLedger ?? "no ledger"} {inr(w.interco.bBalance)} · <span className={Math.abs(w.interco.difference) > 1 ? "text-destructive" : ""}>difference {inr(w.interco.difference)}</span></p>
            <p className="text-xs text-muted-foreground">Sales {inr(w.interco.aToB.sales)} · purchases {inr(w.interco.aToB.purchases)} · loans {inr(w.interco.aToB.loans)} · other {inr(w.interco.aToB.other)}</p>
            <T head={["Books", "No.", "Date", "Amount"]} rows={w.interco.unmatched.map((u) => [u.side === "A" ? "Here" : "Other company", u.no, day(u.date), inr(u.amount)])} />
          </CardContent>
        </Card>
      )}

      {!!w.pairs?.length && (
        <Card>
          <CardHeader><CardTitle className="text-base">The two companies, ledger by ledger</CardTitle></CardHeader>
          <CardContent>
            <T head={["Here", "In the other's books", "Here", "There", "Difference", "Their bills not here", "Our bills not there"]} rows={w.pairs.map((p) => [p.mine, p.theirs, inr(p.mineBal), inr(p.theirsBal), inr(p.difference), p.missing.filter((m) => m.side === "mine").length, p.missing.filter((m) => m.side === "theirs").length])} />
          </CardContent>
        </Card>
      )}

      {!!w.closing?.length && (
        <Card>
          <CardHeader><CardTitle className="text-base text-destructive">Ledgers that do not agree with Tally ({w.closing.length})</CardTitle></CardHeader>
          <CardContent>
            <T head={["Ledger", "Tally's closing", "Here", "Difference"]} rows={w.closing.map((c) => [c.ledger, inr(c.tally), inr(c.here), inr(Math.round((c.here - c.tally) * 100) / 100)])} />
          </CardContent>
        </Card>
      )}

      {w.ratio && (
        <Card>
          <CardHeader><CardTitle className="text-base">Purchases against sales, month by month (usual {w.ratio.base ?? "–"}%, {w.ratio.basis})</CardTitle></CardHeader>
          <CardContent>
            <T head={["Month", "Sales", "Purchases", "Purchases ÷ sales"]} rows={w.ratio.months.map((m) => [m.month, inr(m.sales), inr(m.purchases), m.ratio === null ? "–" : m.ratio + "%"])} />
          </CardContent>
        </Card>
      )}
    </div>
  );
}
