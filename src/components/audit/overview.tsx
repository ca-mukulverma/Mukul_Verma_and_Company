"use client";

import { useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Circle, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SOP_CHECKLIST, type AgentHealth, type ChecklistState } from "@/lib/audit/report";
import type { AuditSettings, Visit, CashCount } from "@/lib/audit/types";
import { call, day, todayIst, when } from "./api";

export interface Overview {
  who: { id: string; name: string; role: "admin" | "reviewer" | "staff" | "viewer" };
  settings: AuditSettings;
  state: { lastPull: string | null; lastPullPc?: string; fullDone: boolean; months: Record<string, unknown>; log: { at: string; pc: string; kind: string; count: number; note?: string }[] };
  agent: AgentHealth & { folderWarning?: string | null };
  company: string | null;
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
  updates: { mode: "auto" | "ask"; latest: { version: string; notes: string; mandatory: boolean } | null; approved: string | null };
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
  async function approve() {
    const r = await call<{ message: string }>(code, "update", "POST", {});
    if (r) { toast.success(r.message); reload(); }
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
        <CardHeader><CardTitle className="text-base">Open points</CardTitle></CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant="secondary">{o.counts.open} open</Badge>
            {o.counts.high > 0 && <Badge variant="destructive">{o.counts.high} high</Badge>}
            <Badge variant="outline">{o.counts.notDone} not done</Badge>
            {o.counts.awaitingVerdict > 0 && <Badge>{o.counts.awaitingVerdict} reasons to judge</Badge>}
            {o.counts.pushed > 0 && <Badge variant="outline">{o.counts.pushed} pushed</Badge>}
          </div>
          <p className="text-sm text-muted-foreground">Last visit: {o.lastVisit ? `${day(o.lastVisit.date)} by ${o.lastVisit.by}` : "none yet"} · last cash count: {o.lastCash ? `${when(o.lastCash.at)}${o.lastCash.difference ? ` (difference ₹${o.lastCash.difference})` : ""}` : "none yet"}</p>
          <Button onClick={() => go("issues")} className="w-full sm:w-auto">Open the visit list</Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Agent and Tally</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {stale && <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />The agent has not been heard from for over a day. Ask the staff to check a PC at the client&apos;s office.</p>}
          {o.agent.folderWarning && <p className="text-destructive"><AlertTriangle className="mr-1 inline h-4 w-4" />{o.agent.folderWarning}</p>}
          <p>Last pull: {when(o.state.lastPull)}{o.state.lastPullPc ? ` from ${o.state.lastPullPc}` : ""}{!o.state.fullDone && " · first full pull not finished yet"}</p>
          {o.company && <p className="text-muted-foreground">Tally company: {o.company}</p>}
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
              {o.updates.mode === "ask" && !o.updates.latest?.mandatory && o.updates.approved !== latest ? "This client waits for your OK." : "They install it by themselves within the hour."}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {canWrite && <Button variant="outline" size="sm" disabled={busy} onClick={askPcs}><RefreshCw className="mr-2 h-4 w-4" />Check now</Button>}
            {canWrite && latest && behind.length > 0 && o.updates.mode === "ask" && o.updates.approved !== latest && <Button size="sm" onClick={approve}>Update now to {latest}</Button>}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Run the checks</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1"><span className="text-xs text-muted-foreground">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="space-y-1"><span className="text-xs text-muted-foreground">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <Button onClick={run} disabled={busy || !canWrite}>{busy ? "Checking…" : "Run checks"}</Button>
          </div>
          <p className="text-muted-foreground">
            The desk also checks by itself when new documents or Tally entries come in (at most hourly; at once after &quot;Check now&quot;), and tells the visit staff, the reviewer and Admin what is new.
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
