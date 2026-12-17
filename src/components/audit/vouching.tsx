"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Camera, Check, CloudOff, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { VouchLine, VouchList } from "@/lib/audit/types";
import { call, day, inr, todayIst, uploadFile } from "./api";
import type { Overview } from "./overview";
import { ShareBar } from "./ui";

type Mark = { guid: string; side: string; mark: "ok" | "problem" | null; problem?: string; note?: string; photo?: string };
const lineKey = (l: { guid: string; side: string }) => `${l.guid}|${l.side}`;

// Cash vouching at the client's office (SOP section 1): the staff tick each cash receipt / payment against the
// voucher, or mark the problem. Marks are kept on the phone first and sent in batches, so a weak signal loses nothing.
export function VouchingTab({ code, o }: { code: string; o: Overview }) {
  const [lists, setLists] = useState<{ from: string; to: string; at: string }[] | null>(null);
  const [open, setOpen] = useState<{ from: string; to: string } | null>(null);
  const firstOfMonth = (() => { const d = new Date(todayIst()); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 8) + "01"; })();
  const [from, setFrom] = useState(firstOfMonth);
  const [to, setTo] = useState(() => { const d = new Date(firstOfMonth); d.setMonth(d.getMonth() + 1); d.setDate(0); return d.toISOString().slice(0, 10); });

  const load = useCallback(() => {
    call<{ lists: { from: string; to: string; at: string }[] }>(code, "vouching").then((d) => setLists((d?.lists ?? []).sort((a, b) => b.from.localeCompare(a.from))));
  }, [code]);
  useEffect(load, [load]);

  async function make() {
    const r = await call<{ list: VouchList }>(code, "vouching", "POST", { from, to });
    if (r) { toast.success(`List made: ${r.list.lines.length} cash entries (earlier marks kept)`); load(); setOpen({ from, to }); }
  }

  if (open) return <VouchListView code={code} o={o} from={open.from} to={open.to} back={() => { setOpen(null); load(); }} />;
  return (
    <div className="space-y-4">
      {o.who.role !== "viewer" && (
        <Card>
          <CardHeader><CardTitle className="text-base">Make a vouching list</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <label className="space-y-1"><span className="text-xs text-muted-foreground">From</span><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label className="space-y-1"><span className="text-xs text-muted-foreground">To</span><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
            <Button onClick={make}>Make / refresh list</Button>
            <p className="w-full text-xs text-muted-foreground">Made from the cash entries in Tally as of the last pull. Making it again adds new entries and keeps your marks.</p>
          </CardContent>
        </Card>
      )}
      {!lists ? <Skeleton className="h-24" /> : !lists.length ? <p className="text-sm text-muted-foreground">No list yet.</p> : (
        <div className="space-y-2">
          {lists.map((l) => (
            <button key={l.from + l.to} className="flex w-full items-center justify-between rounded border p-3 text-left text-sm hover:bg-muted" onClick={() => setOpen(l)}>
              <span>{day(l.from)} – {day(l.to)}</span><span className="text-xs text-muted-foreground">open</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function VouchListView({ code, o, from, to, back }: { code: string; o: Overview; from: string; to: string; back: () => void }) {
  const store = `audit-vouch-${code}-${from}_${to}`;
  const [list, setList] = useState<VouchList | null>(null);
  const [pending, setPending] = useState<Record<string, Mark>>(() => {
    try { return JSON.parse(localStorage.getItem(store) ?? "{}"); } catch { return {}; }
  });
  const [filter, setFilter] = useState<"todo" | "flagged" | "problem" | "all">("todo");
  const [side, setSide] = useState<"" | "receipt" | "payment">("");
  const sending = useRef(false);
  const canWrite = o.who.role !== "viewer";

  useEffect(() => {
    call<{ list: VouchList | null }>(code, "vouching", "GET", undefined, { from, to }).then((d) => setList(d?.list ?? null));
  }, [code, from, to]);
  useEffect(() => { localStorage.setItem(store, JSON.stringify(pending)); }, [pending, store]);

  const flush = useCallback(async () => {
    const marks = Object.values(pending);
    if (!marks.length || sending.current) return;
    sending.current = true;
    try {
      const r = await fetch(`/api/audit/${code}/vouching`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ from, to, marks: marks.slice(0, 500) }) });
      if (r.ok) {
        const sent = new Set(marks.slice(0, 500).map(lineKey));
        setPending((p) => Object.fromEntries(Object.entries(p).filter(([k, v]) => !sent.has(k) || v !== marks.find((m) => lineKey(m) === k))));
      } else if (r.status < 500) {
        const d = await r.json().catch(() => ({}));
        toast.error(d.error ?? "Marks not saved");
      }
    } catch { /* offline: kept on the phone, sent later */ } finally { sending.current = false; }
  }, [pending, code, from, to]);
  useEffect(() => {
    const t = setTimeout(flush, 1500);
    window.addEventListener("online", flush);
    return () => { clearTimeout(t); window.removeEventListener("online", flush); };
  }, [flush]);

  if (!list) return <Skeleton className="h-64" />;
  const merged = list.lines.map((l) => { const p = pending[lineKey(l)]; return p ? { ...l, mark: p.mark ?? undefined, problem: p.problem, note: p.note, photo: p.photo ?? l.photo } : l; });
  const marked = merged.filter((l) => l.mark).length;
  const shown = merged.filter((l) => (!side || l.side === side) && (filter === "all" || (filter === "todo" && !l.mark) || (filter === "flagged" && l.flags.length > 0) || (filter === "problem" && l.mark === "problem")));
  const mark = (l: VouchLine, m: Partial<Mark>) => setPending((p) => {
    const k = lineKey(l);
    const base: Mark = p[k] ?? { guid: l.guid, side: l.side, mark: l.mark ?? null, problem: l.problem, note: l.note, photo: l.photo };
    return { ...p, [k]: { ...base, ...m } };
  });
  const nPending = Object.keys(pending).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={back}>← Lists</Button>
        <span className="text-sm font-medium">{day(from)} – {day(to)} · {list.cashLedger}</span>
        <Badge variant="secondary">{marked} of {merged.length} marked</Badge>
        {nPending > 0 && <Badge variant="outline"><CloudOff className="mr-1 h-3 w-3" />{nPending} waiting to send</Badge>}
      </div>
      <div className="flex flex-wrap gap-2">
        <select className="rounded border bg-background px-2 py-1.5 text-sm" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="todo">Not marked</option><option value="flagged">Flagged first (limits, duplicates)</option><option value="problem">Problems</option><option value="all">All</option>
        </select>
        <select className="rounded border bg-background px-2 py-1.5 text-sm" value={side} onChange={(e) => setSide(e.target.value as typeof side)}>
          <option value="">Receipts and payments</option><option value="receipt">Receipts</option><option value="payment">Payments</option>
        </select>
        <div className="ml-auto">
          <ShareBar code={code} contacts={o.settings.contacts} canSend={canWrite} what="Cash bill checking" size="xs" doc={() => ({
            title: filter === "problem" ? "Cash bills: problems found" : "Cash bill checking",
            subtitle: `${o.settings.name} · ${day(from)} – ${day(to)} · ${list.cashLedger}`,
            sections: [{ head: ["Date", "Type / No.", "Receipt / payment", "Party", "Ledger", "Amount", "Narration", "Checks", "Mark", "Problem / note"], rows: shown.map((l) => [day(l.date), `${l.type} ${l.number}`, l.side === "receipt" ? "Receipt" : "Payment", l.party, l.ledger, inr(l.amount), l.narration, l.flags.join("; "), l.mark === "ok" ? "Seen" : l.mark === "problem" ? "Problem" : "Not marked", [l.problem, l.note].filter(Boolean).join(": ")]) }],
          })} />
        </div>
      </div>
      <div className="space-y-2">
        {shown.map((l) => (
          <Card key={lineKey(l)} className={l.mark === "ok" ? "border-green-600/50" : l.mark === "problem" ? "border-destructive/60" : ""}>
            <CardContent className="space-y-2 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{l.party || l.ledger}</p>
                  <p className="text-xs text-muted-foreground">{day(l.date)} · {l.type} {l.number} · {l.side === "receipt" ? "Receipt" : "Payment"}{l.party && l.ledger !== l.party ? ` · ${l.ledger}` : ""}</p>
                  {l.narration && <p className="text-xs text-muted-foreground">{l.narration}</p>}
                  {l.flags.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{l.flags.map((f) => <Badge key={f} variant="destructive" className="text-[10px]">{f}</Badge>)}</div>}
                </div>
                <span className="shrink-0 font-mono text-sm">{inr(l.amount)}</span>
              </div>
              {canWrite && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant={l.mark === "ok" ? "default" : "outline"} onClick={() => mark(l, { mark: l.mark === "ok" ? null : "ok", problem: undefined })}><Check className="mr-1 h-4 w-4" />Seen</Button>
                  <Button size="sm" variant={l.mark === "problem" ? "destructive" : "outline"} onClick={() => mark(l, { mark: "problem", problem: l.problem ?? o.problems[0] })}><X className="mr-1 h-4 w-4" />Problem</Button>
                  <label className="inline-flex cursor-pointer items-center text-xs text-muted-foreground">
                    <Camera className="mr-1 h-4 w-4" />{l.photo ? "Photo kept" : "Photo"}
                    <input type="file" accept="image/*" capture="environment" className="hidden" onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      const key = await uploadFile(code, f, "photo");
                      if (key) mark(l, { photo: key });
                    }} />
                  </label>
                </div>
              )}
              {l.mark === "problem" && canWrite && (
                <div className="grid gap-2 sm:grid-cols-2">
                  <select className="rounded border bg-background px-2 py-1.5 text-sm" value={l.problem ?? ""} onChange={(e) => mark(l, { problem: e.target.value })}>
                    {o.problems.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                  <Input placeholder="What is wrong (for the accounts team)" defaultValue={l.note ?? ""} onBlur={(e) => e.target.value !== (l.note ?? "") && mark(l, { note: e.target.value })} />
                </div>
              )}
              {l.mark === "problem" && !canWrite && <p className="text-sm text-destructive">{l.problem}{l.note ? `: ${l.note}` : ""}</p>}
            </CardContent>
          </Card>
        ))}
        {!shown.length && <p className="text-sm text-muted-foreground">Nothing here.</p>}
      </div>
      <p className="text-xs text-muted-foreground">A problem marked here goes on the visit list (once sent), so the accounts team hears of it through the problem list. Marking the line Seen later closes it.</p>
    </div>
  );
}
