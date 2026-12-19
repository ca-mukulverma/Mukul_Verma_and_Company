"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, ClipboardCopy, Plus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { categories, categoryOf } from "@/lib/audit/categories";
import type { Issue, Visit } from "@/lib/audit/types";
import { call, day, inr, todayIst, when } from "./api";
import { FollowUpCard } from "./followup";
import type { Overview } from "./overview";
import { ShareBar, WhatsAppDialog } from "./ui";

type View = "visit" | "open" | "verdict" | "all";
const STATUS: Record<Issue["status"], string> = { open: "Open", not_done: "Not done", done: "Done – checks confirm", closed: "Closed" };

// The weekly visit list: staff mark each point Done or Not done (with the reason). The reviewer judges reasons and
// pushes points back to the staff. Points from the checks close by themselves once the checks no longer find them.
export function IssuesTab({ code, o, reload }: { code: string; o: Overview; reload: () => void }) {
  const role = o.who.role;
  const reviewer = role === "admin" || role === "reviewer";
  const [view, setView] = useState<View>(o.counts.awaitingVerdict && reviewer ? "verdict" : "visit");
  const [area, setArea] = useState("");
  const [kind, setKind] = useState("");
  const [shownCount, setShownCount] = useState(60);
  const [list, setList] = useState<Issue[] | null>(null);
  const [visit, setVisit] = useState<Visit | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const [queryText, setQueryText] = useState<string | null>(null);
  const [wa, setWa] = useState(false);
  const [busy, setBusy] = useState("");
  // The add form and the problem list open right under the buttons; scrolled to so the tap visibly does something
  const panel = useRef<HTMLDivElement>(null);
  const showPanel = () => setTimeout(() => panel.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);

  const load = useCallback(() => {
    call<{ issues: Issue[] }>(code, "issues", "GET", undefined, { view }).then((d) => setList(d?.issues ?? []));
  }, [code, view]);
  useEffect(load, [load]);
  useEffect(() => {
    call<{ visits: Visit[] }>(code, "visit").then((d) => {
      // My visit still open: today's, or an earlier one never finished (so it can still be finished)
      const v = d?.visits.find((x) => !x.finished && x.byId === o.who.id);
      setVisit(v ?? null);
    });
  }, [code, o.who.id]);

  async function act(ids: string[], action: Record<string, unknown>) {
    const r = await call<{ issues: Issue[] }>(code, "issues", "POST", { ids, action, visitId: visit?.id });
    if (!r) return false;
    setList((cur) => cur?.map((i) => r.issues.find((x) => x.id === i.id) ?? i) ?? null);
    reload();
    return true;
  }
  async function startVisit() {
    if (busy) return;
    setBusy("start");
    const r = await call<{ visit: Visit }>(code, "visit", "POST", {});
    setBusy("");
    if (r) { setVisit(r.visit); toast.success("Visit started – mark each point Done or Not done"); }
  }
  async function finishVisit() {
    if (!visit || busy) return;
    // Cancel on the note box keeps the visit on
    const note = prompt("Finish this visit? Anything to note about it (optional):", "");
    if (note === null) return;
    setBusy("finish");
    const r = await call<{ visit: Visit }>(code, "visit", "POST", { id: visit.id, finish: true, note: note.trim() || undefined });
    setBusy("");
    if (r) { setVisit(null); reload(); toast.success(`Visit finished: ${r.visit.checked.length} point(s) marked, ${r.visit.found.length} added`); }
  }
  async function problemList() {
    if (busy) return;
    // Picked points, else what is on screen for a chosen kind, else the chosen area, else every open point
    const onScreen = kind ? shown.filter((i) => i.status !== "closed").map((i) => i.id) : [];
    const body = picked.length ? { ids: picked } : onScreen.length ? { ids: onScreen } : area ? { areas: [area] } : {};
    if (kind && !picked.length && !onScreen.length) return toast.error("No open points of this kind");
    setBusy("query");
    const r = await call<{ text: string; count: number }>(code, "query", "POST", body);
    setBusy("");
    if (r) { setQueryText(r.text); setPicked([]); setAdding(false); load(); reload(); showPanel(); toast.success(`Problem list ready: ${r.count} point(s)`); }
  }

  const inArea = (list ?? []).filter((i) => !area || i.area === area);
  const kinds = categories(inArea);
  const shown = inArea.filter((i) => !kind || categoryOf(i) === kind);
  const canWrite = role !== "viewer";
  const doc = () => ({
    title: kind ? `Queries: ${kind}` : "Queries to clear",
    subtitle: `${o.settings.name} · ${shown.length} quer${shown.length === 1 ? "y" : "ies"} · ${day(new Date().toISOString())}`,
    sections: [{ head: ["#", "Kind", "Query", "Date", "Voucher", "Party", "Amount", "Status"], rows: shown.map((i, n) => [n + 1, categoryOf(i), i.detail ? `${i.title}: ${i.detail}` : i.title, day(i.date), i.voucher ?? "", i.party ?? "", i.amount === undefined ? "" : inr(i.amount), STATUS[i.status] + (i.reason && i.status === "not_done" ? `: ${i.reason}` : "")]) }],
  });
  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 pt-6">
          {canWrite && (visit ? (
            <>
              <Badge>{visit.date === todayIst() ? "Visit on" : "Visit not finished"} since {when(visit.started)}</Badge>
              <Button size="sm" variant="outline" disabled={!!busy} onClick={finishVisit}>{busy === "finish" ? "Finishing…" : "Finish visit"}</Button>
            </>
          ) : <Button size="sm" disabled={!!busy} onClick={startVisit}>{busy === "start" ? "Starting…" : "Start today’s visit"}</Button>)}
          <select className="rounded border bg-background px-2 py-1.5 text-sm" value={view} onChange={(e) => { setView(e.target.value as View); setList(null); setShownCount(60); }}>
            <option value="visit">Visit order</option>
            <option value="open">All open</option>
            {reviewer && <option value="verdict">Reasons to judge</option>}
            <option value="all">All, also closed</option>
          </select>
          <select className="rounded border bg-background px-2 py-1.5 text-sm" value={area} onChange={(e) => { setArea(e.target.value); setKind(""); setPicked([]); setShownCount(60); }}>
            <option value="">Every area</option>
            {o.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          {canWrite && <Button size="sm" variant="outline" onClick={() => { setAdding((x) => { if (!x) showPanel(); return !x; }); }}><Plus className="mr-1 h-4 w-4" />{adding ? "Close the form" : "Add a point"}</Button>}
          {canWrite && <Button size="sm" variant="outline" disabled={!!busy} onClick={problemList}>{busy === "query" ? "Preparing…" : picked.length ? `Problem list (${picked.length})` : kind ? `Problem list: ${kind}` : "Problem list for accounts team"}</Button>}
        </CardContent>
      </Card>

      <div ref={panel} className="scroll-mt-4 space-y-4">
        {adding && <AddIssue code={code} o={o} area={area} visitId={visit?.id} close={() => setAdding(false)} done={() => { setAdding(false); load(); reload(); }} />}

        {queryText && (
          <Card>
            <CardContent className="space-y-2 pt-6">
              <p className="text-sm text-muted-foreground">Copy it, or send it on WhatsApp to {o.settings.contacts[0]?.name ?? "the accounts team"}. Nothing goes to the client unless you send it. The points in it are marked as asked.</p>
              <Textarea value={queryText} readOnly rows={10} className="font-mono text-xs" />
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { navigator.clipboard.writeText(queryText).then(() => toast.success("Copied"), () => toast.error("Could not copy – select the text and copy it")); }}><ClipboardCopy className="mr-1 h-4 w-4" />Copy</Button>
                <Button size="sm" variant="outline" onClick={() => setWa(true)}>WhatsApp</Button>
                <Button size="sm" variant="ghost" onClick={() => setQueryText(null)}>Close</Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>

      <FollowUpCard code={code} o={o} />

      <Card>
        <CardContent className="space-y-3 pt-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium">Kinds of queries <span className="font-normal text-muted-foreground">– pick one to clear its queries together</span></p>
            <ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what={kind || "Queries to clear"} />
          </div>
          <div className="flex max-h-48 flex-wrap gap-1.5 overflow-auto">
            <button onClick={() => { setKind(""); setShownCount(60); }} className={`rounded-full border px-3 py-1 text-xs ${!kind ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"}`}>All kinds <b>{inArea.length}</b></button>
            {kinds.map((k) => (
              <button key={k.name} onClick={() => { setKind(k.name === kind ? "" : k.name); setShownCount(60); }} className={`rounded-full border px-3 py-1 text-xs ${kind === k.name ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted"}`}>
                {k.name} <b>{k.count}</b>{k.high > 0 && <span className={kind === k.name ? "" : "text-rose-600"}> · {k.high} high</span>}
              </button>
            ))}
          </div>
        </CardContent>
      </Card>

      {wa && queryText && <WhatsAppDialog code={code} text={queryText} contacts={o.settings.contacts} what="Problem list" close={() => setWa(false)} />}

      {!list ? <Skeleton className="h-48" /> : !shown.length ? <p className="text-sm text-muted-foreground">Nothing here.</p> : (
        <div className="space-y-3">
          {kind && canWrite && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/40 p-2 text-sm">
              <span><b>{shown.length}</b> quer{shown.length === 1 ? "y" : "ies"} of “{kind}”</span>
              <Button size="sm" variant="outline" onClick={() => setPicked(shown.filter((i) => i.status !== "closed").map((i) => i.id))}>Pick all for the problem list</Button>
              {picked.length > 0 && <Button size="sm" variant="ghost" onClick={() => setPicked([])}>Clear picks ({picked.length})</Button>}
            </div>
          )}
          {shown.slice(0, shownCount).map((i) => (
            <IssueCard key={i.id} i={i} o={o} reviewer={reviewer} canWrite={canWrite} marked={!!visit?.checked.includes(i.id)}
              picked={picked.includes(i.id)} pick={(on) => setPicked((p) => (on ? [...p, i.id] : p.filter((x) => x !== i.id)))}
              act={(a) => act([i.id], a).then((ok) => { if (ok && visit && (a.kind === "done" || a.kind === "not_done")) setVisit({ ...visit, checked: [...new Set([...visit.checked, i.id])] }); return ok; })} />
          ))}
          {shown.length > shownCount && <Button variant="outline" className="w-full" onClick={() => setShownCount((n) => n + 100)}>Show more ({shown.length - shownCount} left)</Button>}
        </div>
      )}
    </div>
  );
}

function IssueCard({ i, o, reviewer, canWrite, marked, picked, pick, act }: { i: Issue; o: Overview; reviewer: boolean; canWrite: boolean; marked: boolean; picked: boolean; pick: (on: boolean) => void; act: (a: Record<string, unknown>) => Promise<boolean> }) {
  const [mode, setMode] = useState<"" | "not_done" | "push" | "note" | "answer">("");
  const [text, setText] = useState("");
  const [due, setDue] = useState("");
  const areaName = o.areas.find((a) => a.id === i.area)?.name ?? i.area;
  async function submit() {
    if (mode === "not_done" && text.trim().length < 3) return toast.error("Write the reason");
    const ok = await act(mode === "not_done" ? { kind: "not_done", reason: text } : mode === "push" ? { kind: "push", note: text || undefined, due: due || undefined } : mode === "answer" ? { kind: "answer", text } : { kind: "note", text });
    if (ok) { setMode(""); setText(""); setDue(""); }
  }
  return (
    <Card className={i.status === "closed" ? "opacity-60" : marked ? "border-green-600/50" : ""}>
      <CardContent className="space-y-2 pt-4">
        <div className="flex items-start gap-2">
          {canWrite && i.status !== "closed" && <input type="checkbox" className="mt-1 h-4 w-4" checked={picked} onChange={(e) => pick(e.target.checked)} aria-label="Pick for the problem list" />}
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <Badge variant={i.severity === "high" ? "destructive" : "outline"}>{i.severity}</Badge>
              <span className="font-medium text-foreground/80">{categoryOf(i)}</span>
              <span className="text-muted-foreground">· {areaName}</span>
              <span className="text-muted-foreground">· {STATUS[i.status]}</span>
              {i.pushed && <Badge>Pushed{i.pushed.due ? ` – by ${day(i.pushed.due)}` : ""}</Badge>}
              {marked && <Badge variant="secondary">Marked this visit</Badge>}
            </div>
            <p className="mt-1 font-medium">{i.title}</p>
            {i.detail && <p className="text-sm text-muted-foreground">{i.detail}</p>}
            <p className="text-xs text-muted-foreground">
              {[i.date && day(i.date), i.voucher && `Vch ${i.voucher}`, i.party, i.amount !== undefined && inr(i.amount), `found ${day(i.firstFound)}`].filter(Boolean).join(" · ")}
            </p>
            {i.reason && i.status === "not_done" && (
              <p className="mt-1 rounded bg-muted p-2 text-sm">Reason: {i.reason}{i.reasonVerdict ? ` – reviewer: ${i.reasonVerdict === "ok" ? "OK" : "not OK"}` : ""}</p>
            )}
            {i.pushed?.note && <p className="text-sm">Reviewer: {i.pushed.note}</p>}
            {i.asked?.length ? <p className="text-xs text-muted-foreground">Asked {i.asked.map((a) => `${a.whom} on ${day(a.at)}`).join(", ")}</p> : null}
            {i.answer && <p className="text-sm">Answer: {i.answer.text} <span className="text-xs text-muted-foreground">({i.answer.by})</span></p>}
          </div>
        </div>
        {canWrite && i.status !== "closed" && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => act({ kind: "done" })}><Check className="mr-1 h-4 w-4" />Done</Button>
            <Button size="sm" variant="outline" onClick={() => setMode(mode === "not_done" ? "" : "not_done")}><X className="mr-1 h-4 w-4" />Not done</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(mode === "answer" ? "" : "answer")}>Client&apos;s answer</Button>
            <Button size="sm" variant="ghost" onClick={() => setMode(mode === "note" ? "" : "note")}>Note</Button>
            {reviewer && i.status === "not_done" && !i.reasonVerdict && (
              <>
                <Button size="sm" variant="secondary" onClick={() => act({ kind: "verdict", ok: true })}>Reason OK</Button>
                <Button size="sm" variant="destructive" onClick={() => act({ kind: "verdict", ok: false })}>Reason not OK</Button>
              </>
            )}
            {reviewer && (i.pushed ? <Button size="sm" variant="ghost" onClick={() => act({ kind: "unpush" })}>Un-push</Button> : <Button size="sm" variant="ghost" onClick={() => setMode(mode === "push" ? "" : "push")}>Push to staff</Button>)}
            {reviewer && <Button size="sm" variant="ghost" onClick={() => { const n = prompt("Why close it?"); if (n) act({ kind: "close", note: n }); }}>Close</Button>}
          </div>
        )}
        {reviewer && i.status === "closed" && <Button size="sm" variant="ghost" onClick={() => act({ kind: "reopen" })}>Reopen</Button>}
        {mode && (
          <div className="space-y-2">
            <Textarea autoFocus rows={2} value={text} onChange={(e) => setText(e.target.value)}
              placeholder={mode === "not_done" ? "Why is it not done? (what the accounts team said)" : mode === "push" ? "What the staff should do (optional)" : mode === "answer" ? "What the client's accounts team answered" : "Note"} />
            {mode === "push" && <label className="flex items-center gap-2 text-sm">By <Input type="date" className="w-auto" value={due} onChange={(e) => setDue(e.target.value)} /></label>}
            <div className="flex gap-2"><Button size="sm" onClick={submit}>Save</Button><Button size="sm" variant="ghost" onClick={() => setMode("")}>Cancel</Button></div>
          </div>
        )}
        {i.events.length > 0 && (
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">History ({i.events.length})</summary>
            <ul className="mt-1 space-y-0.5">{[...i.events].reverse().map((e, n) => <li key={n}>{when(e.at)} · {e.by}: {e.what}{e.note ? ` – ${e.note}` : ""}</li>)}</ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

function AddIssue({ code, o, area, visitId, close, done }: { code: string; o: Overview; area: string; visitId?: string; close: () => void; done: () => void }) {
  const [f, setF] = useState({ area: area || (o.areas.some((a) => a.id === "cash") ? "cash" : o.areas[0]?.id ?? ""), severity: "medium", title: "", detail: "", date: "", voucher: "", party: "", amount: "" });
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((cur) => ({ ...cur, [k]: e.target.value }));
  async function save() {
    if (saving) return;
    if (f.title.trim().length < 3) return toast.error("Write what the problem is");
    const amount = f.amount.trim() ? Number(f.amount) : undefined;
    if (amount !== undefined && !Number.isFinite(amount)) return toast.error("The amount is not a number");
    setSaving(true);
    const r = await call(code, "issues", "PUT", { area: f.area, severity: f.severity, title: f.title.trim(), detail: f.detail.trim() || undefined, date: f.date || undefined, voucher: f.voucher.trim() || undefined, party: f.party.trim() || undefined, amount, visitId });
    setSaving(false);
    if (r) { toast.success(visitId ? "Added to this visit" : "Added"); done(); }
  }
  return (
    <Card>
      <CardContent className="grid gap-2 pt-6 sm:grid-cols-2">
        <select className="rounded border bg-background px-2 py-2 text-sm" value={f.area} onChange={set("area")}>{o.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <select className="rounded border bg-background px-2 py-2 text-sm" value={f.severity} onChange={set("severity")}><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
        <Input className="sm:col-span-2" placeholder="What is the problem?" value={f.title} onChange={set("title")} />
        <Textarea className="sm:col-span-2" rows={2} placeholder="Details (optional)" value={f.detail} onChange={set("detail")} />
        <Input type="date" value={f.date} onChange={set("date")} />
        <Input placeholder="Voucher no." value={f.voucher} onChange={set("voucher")} />
        <Input placeholder="Party" value={f.party} onChange={set("party")} />
        <Input type="number" inputMode="decimal" placeholder="Amount" value={f.amount} onChange={set("amount")} />
        <div className="flex gap-2 sm:col-span-2">
          <Button className="flex-1" disabled={saving} onClick={save}>{saving ? "Adding…" : "Add"}</Button>
          <Button variant="ghost" onClick={close}>Cancel</Button>
        </div>
      </CardContent>
    </Card>
  );
}
