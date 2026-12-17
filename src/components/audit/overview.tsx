"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Circle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SOP_CHECKLIST, type AgentHealth, type ChecklistState } from "@/lib/audit/report";
import type { AuditSettings, Visit, CashCount } from "@/lib/audit/types";
import { call, day, todayIst, when } from "./api";
import { Stat } from "./ui";

export interface Overview {
  who: { id: string; name: string; role: "admin" | "reviewer" | "staff" | "viewer" };
  settings: AuditSettings;
  state: { lastPull: string | null; lastPullPc?: string; fullDone: boolean; months: Record<string, unknown>; log: { at: string; pc: string; kind: string; count: number; note?: string }[]; today?: { vouchers: number; pulls: number; last: string | null }; days?: Record<string, { vouchers: number; pulls: number; last: string }> };
  agent: AgentHealth & { folderWarning?: string | null };
  company: { name: string } | string | null;
  ledgerCount?: number;
  mastersAt?: string | null;
  banks: string[];
  cashLedgers: string[];
  counts: { open: number; high: number; notDone: number; awaitingVerdict: number; pushed: number };
  missing: string[];
  month: string;
  checklist: ChecklistState[];
  lastRun: { at: string; from: string; to: string; by: string; findings: number; skipped: { area: string; why: string }[]; problems: string[] } | null;
  lastVisit: Visit | null;
  lastCash: CashCount | null;
  areas: { id: string; name: string }[];
  problems: string[];
  denominations: number[];
  fileKinds: { id: string; name: string }[];
  updates: { latest: { version: string; notes: string; mandatory: boolean } | null };
  auto: { at: string; from: string; to: string; opened: number; reopened: number; closed: number; problems: string[] } | null;
  ask: { at: string; by: string; why: "check" | "update" } | null;
}

const fyStart = (d: string) => (Number(d.slice(5, 7)) >= 4 ? d.slice(0, 4) : String(Number(d.slice(0, 4)) - 1)) + "-04-01";

export function OverviewTab({ code, o, reload, go }: { code: string; o: Overview; reload: () => void; go: (t: string) => void }) {
  const t = todayIst();
  const [from, setFrom] = useState(fyStart(t));
  const [to, setTo] = useState(t);
  const [busy, setBusy] = useState(false);
  const canWrite = o.who.role !== "viewer";

  async function run() {
    setBusy(true);
    const r = await call<{ findings: number; opened: number; reopened: number; closed: number; skipped: { area: string; why: string }[] }>(code, "run", "POST", { from, to });
    setBusy(false);
    if (!r) return;
    toast.success(`Checks done: ${r.findings} point(s); ${r.opened} new, ${r.reopened} back again, ${r.closed} closed`);
    reload();
  }
  async function checkNow() {
    setBusy(true);
    const r = await call<{ message: string }>(code, "check", "POST", {});
    setBusy(false);
    if (r) { toast.success(`Checked: ${r.message}`); reload(); }
  }
  async function askPcs() {
    setBusy(true);
    const r = await call<{ message: string }>(code, "pull", "POST", {});
    setBusy(false);
    if (r) { toast.success(r.message); reload(); }
  }

  const seen = o.agent.pcs.length ? o.agent.pcs.map((p) => p.seen).sort().pop()! : null;
  const latest = o.updates.latest?.version ?? null;
  const behind = latest ? o.agent.pcs.filter((p) => p.version && p.version !== latest) : [];
  const recent = o.agent.pcs.filter((p) => Date.now() - new Date(p.seen).getTime() < 26 * 3600e3);
  const folderSet = !!o.settings.sharedFolder;
  const folderOk = recent.some((p) => p.folder?.ok);
  const stale = !seen || Date.now() - new Date(seen).getTime() > 26 * 3600e3;
  // the last "Check now": which PCs have come since (they read it within about 3 minutes)
  const ask = o.ask && Date.now() - new Date(o.ask.at).getTime() < 3 * 3600e3 ? o.ask : null;
  const answered = ask ? o.agent.pcs.filter((p) => p.seen >= ask.at) : [];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">Open queries</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Open" value={o.counts.open} />
            <Stat label="High" value={o.counts.high} tone={o.counts.high ? "bad" : "good"} />
            <Stat label="Not done" value={o.counts.notDone} tone={o.counts.notDone ? "warn" : "default"} />
            <Stat label="Reasons to judge" value={o.counts.awaitingVerdict} sub={o.counts.pushed ? `${o.counts.pushed} pushed to staff` : undefined} />
          </div>
          <p className="text-sm text-muted-foreground">Last visit: {o.lastVisit ? `${day(o.lastVisit.date)} by ${o.lastVisit.by}` : "none yet"} · last cash count: {o.lastCash ? `${when(o.lastCash.at)}${o.lastCash.difference ? ` (difference ₹${o.lastCash.difference})` : ""}` : "none yet"}</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => go("issues")}>Open Queries to Clear</Button>
            <Button variant="outline" onClick={() => go("gst")}>GST</Button>
            <Button variant="outline" onClick={() => go("reports")}>Report for the client</Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Agent and Tally</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {stale && <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />The agent has not been heard from for over a day. Ask the staff to check a PC at the client&apos;s office.</p>}
          {o.agent.folderWarning && <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />{o.agent.folderWarning}</p>}
          <p>Last pull: {when(o.state.lastPull)}{o.state.lastPullPc ? ` from ${o.state.lastPullPc}` : ""}{!o.state.fullDone && " · first full pull not finished yet"}</p>
          {o.company && <p className="text-muted-foreground">Tally company: {typeof o.company === "string" ? o.company : o.company.name}</p>}
          <ul className="space-y-1">
            {o.agent.pcs.map((p) => (
              <li key={p.pc} className="rounded border p-2">
                <span className="font-medium">{p.pc}</span> · seen {when(p.seen)} · Tally {p.tally ? "open" : "closed"}
                {p.version && <span className={latest && p.version !== latest ? " text-amber-600" : ""}> · v{p.version}{latest && p.version !== latest ? ` (latest ${latest})` : ""}</span>}
                {p.lastUpdate?.error && p.version !== p.lastUpdate.to && <span className="block text-destructive">Update to {p.lastUpdate.to} failed: {p.lastUpdate.error} (tries again every hour)</span>}
                {p.folder && <span className={`block text-xs ${p.folder.ok ? "text-muted-foreground" : "text-destructive"}`}>Documents folder: {p.folder.ok ? "opens" : `cannot open (${p.folder.error ?? "no access"})`}</span>}
                {p.error && <span className="block text-destructive">{p.error}</span>}
              </li>
            ))}
            {!o.agent.pcs.length && <li className="text-muted-foreground">No PC has the agent yet (Control Centre → client key → MVCAuditAgent.exe setup).</li>}
          </ul>
          <p className="text-muted-foreground">
            The PCs report once an hour by themselves: Tally entries, the documents folder and updates. &quot;Check now&quot; makes them do it within about 3 minutes.
            {ask && ` Asked ${when(ask.at)} by ${ask.by}: ${answered.length ? `${answered.map((p) => p.pc).join(", ")} answered` : "waiting for the PCs"}.`}
          </p>
          {!folderSet && <p className="text-amber-600">The shared documents folder is not set yet (Settings).</p>}
          {folderSet && recent.length > 0 && !folderOk && <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />No PC can open the documents folder {o.settings.sharedFolder}: files the client puts there are not coming in.</p>}
          {latest && behind.length > 0 && (
            <p className="text-amber-600">
              Version {latest} is published; {behind.length} PC(s) not on it yet.{" "}
They install it by themselves within the hour.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canWrite && <Button variant="outline" size="sm" disabled={busy} onClick={askPcs}><RefreshCw className="mr-2 h-4 w-4" />Check now</Button>}
          </div>
        </CardContent>
      </Card>

      <DataReceived o={o} />

      <Card>
        <CardHeader><CardTitle className="text-base">Run the checks</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1"><span className="text-xs text-muted-foreground">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="space-y-1"><span className="text-xs text-muted-foreground">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <Button onClick={run} disabled={busy || !canWrite}>{busy ? "Checking…" : "Run checks"}</Button>
          </div>
          <p className="text-muted-foreground">
            The desk also checks by itself when new documents or Tally entries come in (at most hourly; at once after &quot;Check now&quot;), and tells the visit staff, the checker and Admin what is new.
            {o.auto ? ` Last automatic check ${when(o.auto.at)}: ${o.auto.opened} new, ${o.auto.reopened} back, ${o.auto.closed} closed.` : " No automatic check yet."}
            {canWrite && <Button variant="link" size="sm" className="h-auto p-0 pl-1" disabled={busy} onClick={checkNow}>Re-check the data already here</Button>}
          </p>
          {o.lastRun ? (
            <div className="space-y-1">
              <p className="text-muted-foreground">Last run {when(o.lastRun.at)} by {o.lastRun.by} for {day(o.lastRun.from)} – {day(o.lastRun.to)}: {o.lastRun.findings} point(s).</p>
              {o.lastRun.skipped.map((s, i) => <p key={i} className="text-amber-600">Not checked ({s.area}): {s.why}</p>)}
              {o.lastRun.problems.map((s, i) => <p key={i} className="text-destructive">{s}</p>)}
            </div>
          ) : <p className="text-muted-foreground">Not run yet.</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Checklist for {o.month}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {o.missing.length > 0 && <p className="text-amber-600">Files still needed: {o.missing.join(", ")}</p>}
          <ul className="space-y-1">
            {o.checklist.map((c) => (
              <li key={c.id} className="flex gap-2">
                {c.done ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-600" /> : <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />}
                <span>{SOP_CHECKLIST.find((x) => x.id === c.id)?.text ?? c.id}<span className="block text-xs text-muted-foreground">{c.how}</span></span>
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>
    </div>
  );
}

const norm = (x: string) => x.toLowerCase().replace(/\s+/g, " ").trim();
const kindName: Record<string, string> = { full: "first pull", changes: "changes", "full done": "first pull finished", sweep: "deleted-voucher check", masters: "ledgers" };

// What has reached the desk from Tally: vouchers by month (the first pull fills in month by month), the last
// pulls, and which companies each PC sees in Tally against the name in Settings.
function DataReceived({ o }: { o: Overview }) {
  const months = Object.entries(o.state.months ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const total = months.reduce((t, [, n]) => t + (n as number), 0);
  const want = norm(o.settings.tallyCompany ?? "");
  const pcsWithCompany = o.agent.pcs.filter((p) => p.companies?.some((c) => norm(c) === want));
  const anyTally = o.agent.pcs.some((p) => p.tally);
  const max = Math.max(1, ...months.map(([, n]) => n as number));
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Data received from Tally</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          <b>{total.toLocaleString("en-IN")}</b> vouchers in {months.length} month(s) · {o.ledgerCount ?? 0} ledgers{o.mastersAt ? ` (ledgers last read ${when(o.mastersAt)})` : ""} ·{" "}
          {o.state.fullDone ? <span className="text-green-700">first full pull done</span> : total ? <span className="text-amber-600">first full pull going on</span> : <span className="text-muted-foreground">nothing yet</span>}
        </p>
        <div className={`rounded-lg border p-3 ${o.state.today?.pulls ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200" : "border-rose-200 bg-rose-50 text-rose-700 dark:bg-rose-950/30"}`}>
          <p className="text-xs font-medium uppercase tracking-wide opacity-80">Pulled today</p>
          {o.state.today?.pulls
            ? <p><b className="text-xl">{o.state.today.vouchers.toLocaleString("en-IN")}</b> voucher(s) in {o.state.today.pulls} pull(s), last at {when(o.state.today.last)}</p>
            : <p className="font-medium">No data pulled from Tally today yet.</p>}
          {o.state.days && Object.keys(o.state.days).length > 1 && (
            <p className="mt-1 text-xs opacity-80">Earlier days: {Object.entries(o.state.days).filter(([d]) => d !== todayIst()).slice(0, 6).map(([d, x]) => `${day(d)}: ${x.vouchers.toLocaleString("en-IN")}`).join(" · ")}</p>
          )}
        </div>
        {anyTally && !pcsWithCompany.length && (
          <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />Tally is open, but no PC has &quot;{o.settings.tallyCompany}&quot; loaded. Open that company in Tally, or correct the name in Settings to match one below exactly.</p>
        )}
        <ul className="space-y-1">
          {o.agent.pcs.map((p) => (
            <li key={p.pc} className="text-xs">
              <span className="font-medium">{p.pc}</span>:{" "}
              {!p.tally ? <span className="text-muted-foreground">Tally not open</span> : !p.companies?.length ? "Tally open, no company loaded" : p.companies.map((c) => (
                <span key={c} className={norm(c) === want ? "font-medium text-green-700" : "text-muted-foreground"}>{c}{norm(c) === want ? " ✓ pulled from here" : ""}; </span>
              ))}
            </li>
          ))}
        </ul>
        {months.length > 0 && (
          <div className="space-y-0.5">
            {months.map(([m, n]) => (
              <div key={m} className="flex items-center gap-2 text-xs">
                <span className="w-16 shrink-0 text-muted-foreground">{m}</span>
                <div className="h-2 rounded bg-primary/70" style={{ width: `${Math.max(2, ((n as number) / max) * 100)}%`, maxWidth: "70%" }} />
                <span>{(n as number).toLocaleString("en-IN")}</span>
              </div>
            ))}
          </div>
        )}
        {o.state.log.length > 0 && (
          <div>
            <p className="text-xs font-medium">Last pulls</p>
            <ul className="text-xs text-muted-foreground">
              {o.state.log.slice(0, 8).map((l, i) => <li key={i}>{when(l.at)} · {l.pc} · {kindName[l.kind] ?? l.kind}{l.count ? ` · ${l.count.toLocaleString("en-IN")} voucher(s)` : ""}{l.note ? ` · ${l.note}` : ""}</li>)}
            </ul>
          </div>
        )}
        <p className="text-xs text-muted-foreground">Refresh the page to see it move. The first pull goes week by week from last April, so months fill in from the oldest.</p>
      </CardContent>
    </Card>
  );
}
