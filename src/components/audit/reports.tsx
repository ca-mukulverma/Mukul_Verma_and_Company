"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { FileSpreadsheet, FileText, Mail } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { ClientReport } from "@/lib/audit/clientreport";
import type { Report15 } from "@/lib/audit/report";
import { call, day, inr, todayIst, when } from "./api";
import type { Overview } from "./overview";
import { Hint, Stat } from "./ui";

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
    <div className="space-y-6">
    <ClientReportCard code={code} o={o} />
    <div>
      <h3 className="mb-1 text-base font-semibold">15-day report (internal: Admin and the checker)</h3>
      <Hint>Made by itself for each half-month and sent to Admin and the checker as a notification: what is stuck, reasons not judged, visits, cash count, suspense and missing files.</Hint>
    </div>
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
    </div>
  );
}

const fyStart = (d: string) => (Number(d.slice(5, 7)) >= 4 ? d.slice(0, 4) : String(Number(d.slice(0, 4)) - 1)) + "-04-01";

// The report for the client (docs/AUDIT_DESK.md "Reports"): every query of the period and where it stands on the
// report date ("Corrected on …" / pending). Download as PDF / Excel, or mail it to the client from
// "Audit-CA Mukul Verma" (only on Send).
function ClientReportCard({ code, o }: { code: string; o: Overview }) {
  const t = todayIst();
  const [from, setFrom] = useState(t.slice(0, 8) + "01");
  const [to, setTo] = useState(t);
  const [r, setR] = useState<ClientReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [mailTo, setMailTo] = useState<Set<string>>(new Set());
  const [other, setOther] = useState("");
  const [note, setNote] = useState("");
  const canSend = o.who.role !== "viewer";
  async function make() {
    setBusy(true);
    const d = await call<{ report: ClientReport }>(code, "client-report", "GET", undefined, { from, to });
    setBusy(false);
    if (d) setR(d.report);
  }
  async function file(format: "pdf" | "xlsx") {
    const res = await fetch(`/api/audit/${code}/client-report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to, format }) });
    if (!res.ok) return toast.error((await res.json().catch(() => ({}))).error ?? "Not made");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(await res.blob());
    a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `report.${format}`;
    a.click();
  }
  async function send() {
    const all = [...mailTo, ...other.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)];
    if (!all.length) return toast.error("Choose who gets the report");
    setBusy(true);
    const d = await call<{ sent: number; failed: string[] }>(code, "client-report", "POST", { from, to, mail: { to: all, note: note || undefined } });
    setBusy(false);
    if (d) toast.success(`Report mailed to ${d.sent} from "Audit-CA Mukul Verma"${d.failed.length ? `; not sent: ${d.failed.join(", ")}` : ""}`);
  }
  return (
    <Card className="border-primary/20">
      <CardHeader className="space-y-2">
        <CardTitle className="text-base">Internal audit report for the client</CardTitle>
        <Hint>A professional report on the firm&apos;s format: a covering letter, a summary by kind of query, then every query with its status on the report date. A query corrected by then is marked &quot;Corrected on &lt;date&gt;&quot;; the rest are pending (with the reason given, if any).</Hint>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1"><span className="text-xs text-muted-foreground">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="space-y-1"><span className="text-xs text-muted-foreground">Report date</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          <Button size="sm" variant="ghost" onClick={() => { setFrom(fyStart(t)); setTo(t); }}>This year</Button>
          <Button disabled={busy} onClick={make}>{busy ? "Making…" : "Make the report"}</Button>
        </div>
      </CardHeader>
      {r && (
        <CardContent className="space-y-4 text-sm">
          <div className="grid gap-2 sm:grid-cols-3">
            <Stat label="Queries identified" value={r.totals.found} />
            <Stat label="Corrected" value={r.totals.corrected} tone="good" />
            <Stat label="Pending" value={r.totals.pending} tone={r.totals.pending ? "bad" : "good"} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => file("pdf")}><FileText className="mr-1.5 h-4 w-4 text-rose-700" />PDF</Button>
            <Button size="sm" variant="outline" onClick={() => file("xlsx")}><FileSpreadsheet className="mr-1.5 h-4 w-4 text-emerald-700" />Excel</Button>
          </div>
          <div className="max-h-56 overflow-auto rounded border">
            <table className="w-full text-xs"><thead className="sticky top-0 bg-muted/90"><tr className="text-left"><th className="p-1.5">Kind of query</th><th className="p-1.5 text-right">Found</th><th className="p-1.5 text-right">Corrected</th><th className="p-1.5 text-right">Pending</th></tr></thead>
              <tbody>{r.summary.map((x) => <tr key={x.kind} className="border-t"><td className="p-1.5">{x.kind}</td><td className="p-1.5 text-right">{x.found}</td><td className="p-1.5 text-right text-emerald-700">{x.corrected}</td><td className="p-1.5 text-right text-rose-600">{x.pending}</td></tr>)}</tbody></table>
          </div>
          <div className="max-h-96 overflow-auto rounded border">
            <table className="w-full text-xs"><thead className="sticky top-0 bg-muted/90"><tr className="text-left"><th className="p-1.5">#</th><th className="p-1.5">Query</th><th className="p-1.5">Date</th><th className="p-1.5">Vch</th><th className="p-1.5 text-right">Amount</th><th className="p-1.5">Status</th></tr></thead>
              <tbody>{r.rows.slice(0, 300).map((x) => <tr key={x.n} className="border-t align-top"><td className="p-1.5">{x.n}</td><td className="p-1.5"><span className="text-muted-foreground">{x.kind}</span><br />{x.query}</td><td className="p-1.5">{day(x.date)}</td><td className="p-1.5">{x.voucher}</td><td className="p-1.5 text-right">{x.amount === null ? "" : inr(x.amount)}</td><td className={`p-1.5 ${x.corrected ? "text-emerald-700" : "text-rose-600"}`}>{x.status}</td></tr>)}</tbody></table>
            {r.rows.length > 300 && <p className="p-2 text-xs text-muted-foreground">First 300 shown here; the PDF and Excel have all {r.rows.length}.</p>}
          </div>
          {canSend && (
            <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
              <p className="font-medium">Mail the report to the client (PDF and Excel attached, from &quot;Audit-CA Mukul Verma&quot;)</p>
              <div className="flex flex-wrap gap-3">{o.settings.contacts.filter((c) => c.email).map((c) => <label key={c.email} className="flex items-center gap-1.5"><input type="checkbox" checked={mailTo.has(c.email!)} onChange={(e) => { const n = new Set(mailTo); if (e.target.checked) n.add(c.email!); else n.delete(c.email!); setMailTo(n); }} />{c.name} <span className="text-muted-foreground">({c.email})</span></label>)}</div>
              <Input placeholder="Other email (optional)" value={other} onChange={(e) => setOther(e.target.value)} />
              <Textarea rows={2} placeholder="A line for the mail (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              <Button disabled={busy} onClick={send}><Mail className="mr-2 h-4 w-4" />Send the report</Button>
            </div>
          )}
        </CardContent>
      )}
    </Card>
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
