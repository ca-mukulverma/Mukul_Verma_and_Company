"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CalendarClock, CheckCircle2, Eye, Mail, MessageCircle, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { followUpDoc, followUpSummary, rangeOf, type FollowItem, type FollowUp } from "@/lib/audit/followup";
import { call, day, inr, when } from "./api";
import type { Overview } from "./overview";
import { DateRange, Hint, ShareBar, WhatsAppDialog } from "./ui";

// Daily report (docs/AUDIT_DESK.md "Daily follow-up"): for one date or a range of dates, everything open in the books
// of those dates, in one place: the points on vouchers dated then (not what was merely found or checked then), the
// entries put to Suspense, the Marg bills Tally does not agree with, and the GST follow-up of those bills. Staff read
// it first (the Send buttons open only after "I have read it"), then send it by email or WhatsApp. Points asked
// before show how many times; points of other dates still not done are added only when ticked.
export function FollowUpCard({ code, o }: { code: string; o: Overview }) {
  const [list, setList] = useState<FollowUp[] | null>(null);
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [yesterday, setYesterday] = useState("");
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState<Set<string>>(new Set());
  const [other, setOther] = useState("");
  const [wa, setWa] = useState(false);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [carry, setCarry] = useState(false);
  const canWrite = o.who.role !== "viewer";
  const load = useCallback(() => call<{ list: FollowUp[]; texts: Record<string, string>; yesterday: string }>(code, "followup").then((d) => {
    if (!d) return;
    setList(d.list); setTexts(d.texts); setYesterday(d.yesterday);
    setFrom((x) => x || d.yesterday); setUntil((x) => x || d.yesterday);
  }), [code]);
  useEffect(() => { load(); }, [load]);

  const f = list?.[0] ?? null;
  async function make() {
    setBusy(true);
    const a = from || until || yesterday, b = until || from || yesterday;
    const r = await call<{ followup: FollowUp }>(code, "followup", "POST", { action: "make", from: a || undefined, until: b || undefined, carry });
    setBusy(false);
    if (r) { const x = r.followup; toast.success(`Prepared: ${x.items.length} to correct, ${x.suspense?.length ?? 0} suspense, ${x.marg?.length ?? 0} Marg vs Tally, ${x.gst?.length ?? 0} GST${x.pending.length ? `, ${x.pending.length} of other dates not done` : ""}`); setOpen(true); load(); }
  }
  async function read() {
    if (!f) return;
    const r = await call(code, "followup", "POST", { action: "read", id: f.id });
    if (r) { toast.success("Marked as read: you can send it now"); load(); }
  }
  async function sendMail() {
    if (!f) return;
    const all = [...to, ...other.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)];
    if (!all.length) return toast.error("Choose who gets the mail");
    setBusy(true);
    const r = await call<{ failed: string[] }>(code, "followup", "POST", { action: "send", id: f.id, via: "email", to: all });
    setBusy(false);
    if (r) { toast.success(`Sent from "Audit-CA Mukul Verma"${r.failed.length ? `; not sent: ${r.failed.join(", ")}` : ""}`); load(); }
  }
  async function sentOnWhatsApp(num: string) {
    if (!f) return;
    const r = await call(code, "followup", "POST", { action: "send", id: f.id, via: "whatsapp", to: [num] });
    if (r) { toast.success("Noted as sent on WhatsApp"); load(); }
  }

  const susp = f?.suspense ?? [], marg = f?.marg ?? [], gst = f?.gst ?? [];
  const total = f ? f.items.length + f.pending.length + susp.length + marg.length + gst.length : 0;
  const r = f ? rangeOf(f) : null;
  const span = (x: { from: string; to: string }) => (x.from === x.to ? day(x.to) : `${day(x.from)} to ${day(x.to)}`);
  return (
    <Card className="border-sky-200/70">
      <CardHeader className="space-y-1 pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base"><CalendarClock className="h-4 w-4 text-sky-700" />Daily report for the client&apos;s staff</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            {f && <Button size="sm" variant="ghost" onClick={() => setOpen((x) => !x)}>{open ? "Hide" : "Open"}</Button>}
            {canWrite && (
              <>
                <DateRange from={from} to={until} set={(a, b) => { setFrom(a); setUntil(b); }} label="Entries dated" />
                <label className="flex items-center gap-1 text-xs text-muted-foreground" title="Points of other dates sent before and still not done"><input type="checkbox" checked={carry} onChange={(e) => setCarry(e.target.checked)} />add not done of other dates</label>
                <Button size="sm" variant="outline" disabled={busy} onClick={make}><RefreshCw className="mr-1.5 h-4 w-4" />Prepare for {span({ from: from || until || yesterday, to: until || from || yesterday })}</Button>
              </>
            )}
          </div>
        </div>
        <Hint>
          Choose a date or a range of dates (every morning the app prepares yesterday&apos;s by itself). The report holds <b>everything in the books of those dates</b> still to be corrected, in one place: every open point on a voucher or bill <b>dated</b> then, whenever it was found (a back-dated entry made later comes in its own date&apos;s report) – the points to correct (cash, bank, tax on bills …), the <b>entries put to Suspense</b>, the <b>Marg bills Tally does not agree with</b> (back-dated ones marked) and the <b>GST follow-up</b> of those bills (2B, filed returns). Points asked before show how many times; tick &quot;add not done of other dates&quot; to add those of other dates still not done. Read it first; then send it by email or WhatsApp. Nothing is sent by itself.
        </Hint>
        {f && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <Badge variant="outline">Entries dated {span(r!)}</Badge>
            <Badge variant="secondary">{f.items.length} to correct</Badge>
            {susp.length > 0 && <Badge variant="outline" className="border-amber-400 text-amber-800">{susp.length} to Suspense</Badge>}
            {marg.length > 0 && <Badge variant="outline" className="border-rose-300 text-rose-700">{marg.length} Marg vs Tally{marg.some((x) => x.backdated) ? ` (${marg.filter((x) => x.backdated).length} back-dated)` : ""}</Badge>}
            {gst.length > 0 && <Badge variant="outline" className="border-violet-300 text-violet-700">{gst.length} GST</Badge>}
            {f.pending.length > 0 && <Badge variant="destructive">{f.pending.length} other dates not done</Badge>}
            {f.done.length > 0 && <Badge className="bg-emerald-600">{f.done.length} done since last</Badge>}
            <span className="text-muted-foreground">
              {f.status === "draft" ? "Not read yet" : f.status === "read" ? `Read by ${f.read?.by} ${when(f.read?.at)} – not sent` : `Sent ${f.sent?.map((x) => `${x.via.join("/")} by ${x.by} ${when(x.at)}`).join(", ")}`}
            </span>
          </div>
        )}
      </CardHeader>
      {f && open && (
        <CardContent className="space-y-4 text-sm">
          {!total && <p className="text-emerald-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />Nothing to correct in the entries of these dates.</p>}
          {total > 0 && (
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex flex-wrap gap-1.5 text-xs">{followUpSummary(f).map((c) => <span key={c.kind} className="rounded-full border px-2 py-0.5">{c.kind} <b>{c.count}</b>{c.asked ? <span className="text-rose-700"> · {c.asked} asked before</span> : null}</span>)}</div>
              <ShareBar code={code} doc={() => followUpDoc(f, o.settings)} contacts={o.settings.contacts} only={["xlsx", "pdf"]} dates={false} size="xs" />
            </div>
          )}
          {f.items.length > 0 && <Items title={`Points to correct (${f.items.length})`} items={f.items} />}
          {susp.length > 0 && <Items title={`Entries put to Suspense (${susp.length})`} items={susp} />}
          {marg.length > 0 && <Items title={`Marg vs Tally sales – correct Tally as per Marg (${marg.length})`} items={marg} marg />}
          {gst.length > 0 && <Items title={`GST – bills vs GSTR-2B / filed returns (${gst.length})`} items={gst} />}
          {f.pending.length > 0 && <Items title={`NOT DONE YET from other dates – asked again (${f.pending.length})`} items={f.pending} pending />}
          {f.done.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-emerald-700">Done since the last message</p>
              <ul className="list-inside list-disc text-xs text-muted-foreground">{f.done.map((d, n) => <li key={n}>{d.title}{d.date ? `, ${day(d.date)}` : ""}{d.voucher ? ` (Vch ${d.voucher})` : ""} – corrected {day(d.on)}</li>)}</ul>
            </div>
          )}
          {canWrite && (
            <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
              {f.status === "draft" ? (
                <Button onClick={read}><Eye className="mr-2 h-4 w-4" />I have read and checked this list</Button>
              ) : (
                <>
                  <div className="flex flex-wrap gap-3">
                    {o.settings.contacts.filter((c) => c.email).map((c) => (
                      <label key={c.email} className="flex items-center gap-1.5"><input type="checkbox" checked={to.has(c.email!)} onChange={(e) => { const n = new Set(to); if (e.target.checked) n.add(c.email!); else n.delete(c.email!); setTo(n); }} />{c.name} <span className="text-muted-foreground">({c.email})</span></label>
                    ))}
                  </div>
                  <Input placeholder="Other email (optional)" value={other} onChange={(e) => setOther(e.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    <Button disabled={busy || !total} onClick={sendMail}><Mail className="mr-2 h-4 w-4" />Send by email</Button>
                    <Button variant="outline" disabled={!total} onClick={() => setWa(true)}><MessageCircle className="mr-2 h-4 w-4" />Send on WhatsApp</Button>
                  </div>
                </>
              )}
            </div>
          )}
          {wa && <WhatsAppDialog code={code} text={texts[f.id] ?? ""} contacts={o.settings.contacts} what={`Daily report of ${span(r!)}`} close={() => setWa(false)} onSent={sentOnWhatsApp} />}
          {(list?.length ?? 0) > 1 && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Earlier reports ({list!.length - 1})</summary>
              <ul className="mt-1 space-y-0.5">{list!.slice(1).map((x) => <li key={x.id}>{span(rangeOf(x))}: {x.items.length} to correct, {x.suspense?.length ?? 0} suspense, {x.marg?.length ?? 0} Marg vs Tally, {x.gst?.length ?? 0} GST{x.pending.length ? `, ${x.pending.length} other dates` : ""} · {x.status === "sent" ? `sent by ${x.sent?.[0]?.by}` : x.status}</li>)}</ul>
            </details>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function Items({ title, items, pending, marg }: { title: string; items: FollowItem[]; pending?: boolean; marg?: boolean }) {
  return (
    <div>
      <p className={`mb-1 font-medium ${pending ? "text-rose-700" : ""}`}>{pending && <AlertTriangle className="mr-1 inline h-4 w-4" />}{title}</p>
      <ol className="space-y-1">
        {items.map((x, n) => (
          <li key={x.id} className={`rounded border p-2 ${pending ? "border-rose-200 bg-rose-50/60 dark:bg-rose-950/20" : ""}`}>
            <span className="text-xs text-muted-foreground">{n + 1}. {x.kind}</span>
            {marg && x.backdated && <Badge variant="destructive" className="ml-2">Back-dated</Badge>}
            <p className="font-medium">{x.title}</p>
            {x.detail && <p className="text-xs text-muted-foreground">{x.detail}</p>}
            <p className="text-xs text-muted-foreground">{[x.date && day(x.date), x.voucher && `Vch ${x.voucher}`, x.party, x.amount !== undefined && inr(x.amount)].filter(Boolean).join(" · ")}</p>
            {!marg && x.times > 0 && <p className="text-xs font-medium text-rose-700">Not done again: asked {x.times} time(s) since {day(x.firstSent)}</p>}
            {marg && <p className={`text-xs ${x.times ? "font-medium text-rose-700" : "text-muted-foreground"}`}>Open since {day(x.since)}{x.times ? ` · not done again: asked ${x.times} time(s) since ${day(x.firstSent)}` : ""}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
