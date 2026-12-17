"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { HandoverSheet } from "@/lib/audit/issues";
import { call, day, when } from "./api";
import type { Overview } from "./overview";

// Staff on a client change every 6–8 months (plan section 3A). Admin hands over: open points move to the new person,
// a handover sheet is made, and the earlier person keeps read-only access for 30 days.
export function HandoverTab({ code, o, reload }: { code: string; o: Overview; reload: () => void }) {
  const [sheets, setSheets] = useState<HandoverSheet[] | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string | null; email: string }[]>([]);
  const [to, setTo] = useState("");
  const [pending, setPending] = useState("");
  const [note, setNote] = useState<Record<string, string>>({});
  const admin = o.who.role === "admin";
  const load = useCallback(() => { call<{ sheets: HandoverSheet[] }>(code, "handover").then((d) => setSheets(d?.sheets ?? [])); }, [code]);
  useEffect(load, [load]);
  useEffect(() => {
    if (admin) fetch("/api/audit/access").then((r) => r.json()).then((d) => setPeople(d.people ?? [])).catch(() => {});
  }, [admin]);

  async function handOver() {
    const p = people.find((x) => x.id === to);
    if (!p) return toast.error("Choose the new staff member");
    if (!confirm(`Hand ${o.settings.name} over to ${p.name ?? p.email}? Open points move to them.`)) return;
    const r = await call<{ sheet: HandoverSheet }>(code, "handover", "POST", { toId: p.id, toName: p.name ?? p.email, pending: pending.split("\n").map((x) => x.trim()).filter(Boolean) });
    if (r) {
      toast.success("Handed over. Allot them as Staff on the Internal Audit page if not done yet.");
      setTo(""); setPending("");
      load(); reload();
    }
  }
  async function patch(id: string, body: { note?: string; read?: boolean }) {
    const r = await call<{ sheet: HandoverSheet }>(code, "handover", "PATCH", { id, ...body });
    if (r) { setSheets((s) => s?.map((x) => (x.id === id ? r.sheet : x)) ?? null); setNote((n) => ({ ...n, [id]: "" })); }
  }

  return (
    <div className="space-y-4">
      {admin && (
        <Card>
          <CardHeader><CardTitle className="text-base">Hand over to new staff</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted-foreground">Now: {o.settings.staff ? `${o.settings.staff.name} since ${day(o.settings.staff.since)}` : "nobody"}.</p>
            <select className="w-full rounded border bg-background px-2 py-2 text-sm" value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">New staff member…</option>
              {people.filter((p) => p.id !== o.settings.staff?.id).map((p) => <option key={p.id} value={p.id}>{p.name ?? p.email}</option>)}
            </select>
            <Textarea rows={3} placeholder="Work not finished yet, one per line (e.g. TDS working for Nov)" value={pending} onChange={(e) => setPending(e.target.value)} />
            <Button onClick={handOver}>Hand over</Button>
          </CardContent>
        </Card>
      )}
      {!sheets ? <Skeleton className="h-32" /> : !sheets.length ? <p className="text-sm text-muted-foreground">No handover yet.</p> : sheets.map((s) => (
        <Card key={s.id}>
          <CardHeader>
            <CardTitle className="text-base">{s.from?.name ?? "Nobody"} → {s.to.name}</CardTitle>
            <p className="text-xs text-muted-foreground">{when(s.at)} by {s.by} · {s.from?.name ?? "earlier staff"} can read until {day(s.oldAccessUntil)}{s.readBy ? ` · read by ${s.readBy.name} ${when(s.readBy.at)}` : ""}</p>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {s.open.map((g) => (
              <details key={g.area}>
                <summary className="cursor-pointer">{o.areas.find((a) => a.id === g.area)?.name ?? g.area}: {g.count} open, oldest {day(g.oldest)}</summary>
                <ul className="ml-4 list-disc text-muted-foreground">{g.items.map((i) => <li key={i.id}>{i.title}{i.reason ? ` – ${i.reason}` : ""}</li>)}</ul>
              </details>
            ))}
            {s.pending.length > 0 && <div><p className="font-medium">Not finished</p><ul className="ml-4 list-disc">{s.pending.map((p, n) => <li key={n}>{p}</li>)}</ul></div>}
            <p className="text-muted-foreground">Contacts: {s.contacts.map((c) => `${c.name}${c.for ? ` (${c.for})` : ""}${c.phone ? ` ${c.phone}` : ""}`).join(" · ") || "–"}</p>
            <p className="text-muted-foreground">Last visit {day(s.lastVisit)}{s.lastCashCount ? ` · last cash count ${when(s.lastCashCount.at)}` : ""}</p>
            {s.notes.map((n, i) => <p key={i} className="rounded bg-muted p-2">{n.text} <span className="text-xs text-muted-foreground">– {n.by}, {when(n.at)}</span></p>)}
            {o.who.role !== "viewer" || o.who.id === s.from?.id ? (
              <div className="space-y-2">
                <Textarea rows={2} placeholder="Add a note for the new staff member" value={note[s.id] ?? ""} onChange={(e) => setNote({ ...note, [s.id]: e.target.value })} />
                <div className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={!note[s.id]} onClick={() => patch(s.id, { note: note[s.id] })}>Add note</Button>
                  {!s.readBy && o.who.id === s.to.id && <Button size="sm" onClick={() => patch(s.id, { read: true })}>I have read it</Button>}
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
