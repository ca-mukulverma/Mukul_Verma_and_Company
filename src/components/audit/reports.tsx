"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { Report15 } from "@/lib/audit/report";
import { call, day, inr, when } from "./api";
import type { Overview } from "./overview";

// The 15-day report: made by the daily job for each half-month and sent to Admin and the reviewer. The reviewer or
// Admin can make one now and send it (docs/AUDIT_DESK.md).
export function ReportsTab({ code, o }: { code: string; o: Overview }) {
  const [list, setList] = useState<{ to: string }[] | null>(null);
  const [r, setR] = useState<Report15 | null>(null);
  const reviewer = o.who.role === "admin" || o.who.role === "reviewer";
  const load = useCallback(() => { call<{ reports: { to: string }[] }>(code, "reports").then((d) => setList(d?.reports ?? [])); }, [code]);
  useEffect(load, [load]);

  async function show(to: string) {
    const d = await call<{ report: Report15 | null }>(code, "reports", "GET", undefined, { to });
    setR(d?.report ?? null);
  }
  async function make(send: boolean) {
    const d = await call<{ report: Report15; sent: number }>(code, "reports", "POST", { send });
    if (!d) return;
    setR(d.report);
    toast.success(send ? `Made and sent to ${d.sent} person(s)` : "Made");
    load();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
      <div className="space-y-2">
        {reviewer && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => make(false)}>Make for the last half-month</Button>
            <Button size="sm" variant="outline" onClick={() => make(true)}>Make and send</Button>
          </div>
        )}
        {!list ? <Skeleton className="h-24" /> : !list.length ? <p className="text-sm text-muted-foreground">No report yet.</p> : list.map((x) => (
          <button key={x.to} className={`block w-full rounded border p-2 text-left text-sm hover:bg-muted ${r?.to === x.to ? "border-primary" : ""}`} onClick={() => show(x.to)}>Up to {day(x.to)}</button>
        ))}
      </div>
      {r && <ReportView r={r} o={o} />}
    </div>
  );
}

export function ReportView({ r, o }: { r: Report15; o: Overview }) {
  const name = (a: string) => o.areas.find((x) => x.id === a)?.name ?? a;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{r.name}: {day(r.from)} – {day(r.to)}</CardTitle>
        <p className="text-xs text-muted-foreground">Made {when(r.made)} · visit staff {r.staff ?? "not allotted"}</p>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge variant="secondary">{r.counts.open} open</Badge>
          <Badge variant="outline">{r.counts.opened} new</Badge>
          <Badge variant="outline">{r.counts.closed} closed</Badge>
          <Badge variant="outline">{r.counts.notDone} not done</Badge>
          {r.counts.awaitingVerdict > 0 && <Badge>{r.counts.awaitingVerdict} reasons not judged</Badge>}
        </div>
        {r.agent.alert && <p className="text-destructive">{r.agent.alert}</p>}
        <section>
          <h3 className="font-medium">Needs attention ({r.stuck.length})</h3>
          {!r.stuck.length ? <p className="text-muted-foreground">Nothing stuck.</p> : (
            <ul className="mt-1 space-y-1">
              {r.stuck.map((s) => <li key={s.id} className="rounded border p-2"><span className="text-xs text-muted-foreground">{name(s.area)} · {s.why}{s.pushed ? " · pushed" : ""}</span><br />{s.title}{s.reason ? <span className="block text-muted-foreground">Reason given: {s.reason}</span> : null}</li>)}
            </ul>
          )}
        </section>
        <section>
          <h3 className="font-medium">Open by area</h3>
          <p className="text-muted-foreground">{r.byArea.filter((a) => a.open).map((a) => `${name(a.area)} ${a.open}${a.high ? ` (${a.high} high)` : ""}`).join(" · ") || "None"}</p>
        </section>
        <section>
          <h3 className="font-medium">Visits</h3>
          <p className="text-muted-foreground">{r.visits.map((v) => `${day(v.date)} ${v.by}: ${v.checked} marked, ${v.found} found`).join(" · ") || "No visit in this period"}</p>
          <p className="text-muted-foreground">Cash count: {r.cash ? `${when(r.cash.at)} ${inr(r.cash.total)}${r.cash.difference ? `, difference ${inr(r.cash.difference)}` : ""}` : "none"}</p>
        </section>
        {r.suspense.length > 0 && (
          <section>
            <h3 className="font-medium">Suspense</h3>
            {r.suspense.map((s) => <p key={s.ledger} className={s.rising ? "text-destructive" : "text-muted-foreground"}>{s.ledger}: {s.months.map((m) => `${m.month} ${inr(m.closing)}`).join(" · ")}</p>)}
          </section>
        )}
        {r.brsOld > 0 && <p>BRS items older than the limit: {r.brsOld}</p>}
        {r.missingFiles.length > 0 && <section><h3 className="font-medium">Files not received</h3>{r.missingFiles.map((m) => <p key={m.month} className="text-muted-foreground">{m.month}: {m.files.join(", ")}</p>)}</section>}
        {r.pushedDone.length > 0 && <section><h3 className="font-medium">Pushed points</h3>{r.pushedDone.map((p) => <p key={p.id} className="text-muted-foreground">{p.title} – {p.status}</p>)}</section>}
      </CardContent>
    </Card>
  );
}
