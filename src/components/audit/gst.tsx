"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, Mail, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { Gstr1Working, MargChange, RcmLedger, RcmLine, TrackItem, Working3b } from "@/lib/audit/gst";
import type { Finding } from "@/lib/audit/types";
import { call, day, inr, todayIst, when } from "./api";
import type { Overview } from "./overview";
import { T } from "./workings";

interface Gst {
  empty: boolean;
  month: string;
  track: TrackItem[];
  rcm: { ledgers: RcmLedger[]; suggested: RcmLedger[]; lines: RcmLine[]; taken: string[] | null };
  w3b: Working3b;
  gstr1: Gstr1Working;
  filed: { at: string; findings: Finding[]; count: number; from: "Compliance" | "Files" } | null;
  marg: { lastAt: string | null; name: string | null; fresh: boolean; changes: { at: string; changes: MargChange[] }[] };
  has2b: boolean;
  twoB: { month: string; from: "Compliance" | "Files"; at: string }[];
  mails: { at: string; by: string; to: string[]; subject: string; ids: string[] }[];
  contacts: { name: string; email?: string }[];
}

const prevYm = (d: string) => { const [y, m] = d.slice(0, 7).split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };

function csv(name: string, head: string[], rows: (string | number)[][]) {
  const q = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const blob = new Blob([[head, ...rows].map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}

// GST for a monthly filer: 2B follow-up (cleared by itself every day), 3B working, RCM, GSTR-1 working from the latest
// Marg, the filed GSTR-1 against Marg, and Marg's back-dated changes (docs/AUDIT_DESK.md "GST").
export function GstTab({ code, o }: { code: string; o: Overview }) {
  const [month, setMonth] = useState(prevYm(todayIst()));
  const [g, setG] = useState<Gst | null>(null);
  const [busy, setBusy] = useState(false);
  const canWrite = o.who.role !== "viewer";
  const senior = o.who.role === "admin" || o.who.role === "reviewer";
  const load = useCallback(() => { setG(null); call<Gst>(code, "gst", "GET", undefined, { month }).then((d) => d && setG(d)); }, [code, month]);
  useEffect(load, [load]);

  async function refresh() {
    setBusy(true);
    const r = await call<{ open: number; counts: { closed: number; opened: number } | null }>(code, "gst", "POST", { action: "refresh" });
    setBusy(false);
    if (r) { toast.success(r.counts ? `Re-checked: ${r.counts.closed} cleared, ${r.counts.opened} new; ${r.open} open` : "No GSTR-2B loaded yet (Files tab)"); load(); }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Return month</span><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-auto" /></label>
        <Button variant="outline" onClick={load}><RefreshCw className="mr-2 h-4 w-4" />Reload</Button>
      </div>
      {!g ? <Skeleton className="h-64" /> : g.empty ? <p className="text-sm text-muted-foreground">No books from Tally yet.</p> : (
        <>
          <Track g={g} code={code} canWrite={canWrite} busy={busy} refresh={refresh} reload={load} />
          <W3b g={g} />
          <Rcm g={g} code={code} senior={senior} admin={o.who.role === "admin"} reload={load} />
          <Gstr1 g={g} />
          <Marg g={g} />
        </>
      )}
    </div>
  );
}

function Track({ g, code, canWrite, busy, refresh, reload }: { g: Gst; code: string; canWrite: boolean; busy: boolean; refresh: () => void; reload: () => void }) {
  const [side, setSide] = useState<"not_in_2b" | "not_in_books" | "cleared">("not_in_2b");
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [to, setTo] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const list = side === "cleared" ? g.track.filter((i) => i.status === "cleared") : g.track.filter((i) => i.status === "open" && i.side === side);
  const count = (s: string) => g.track.filter((i) => i.status === "open" && i.side === s).length;
  async function send() {
    const r = await call<{ sent: number; items: number }>(code, "gst", "POST", { action: "mail", ids: [...pick], to: [...to], note: note || undefined });
    if (r) { toast.success(`Mailed ${r.items} bill(s) to ${r.sent} person(s) from "Audit - Mukul Verma"`); setPick(new Set()); reload(); }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">GSTR-2B follow-up</CardTitle>
        <CardDescription>Every 2B (from Compliance, where the return work already keeps it, or the Files tab) against the books, re-checked every day and after every pull: a bill entered in Tally clears by itself, with the date and voucher. Cleared bills stay two months.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={side === "not_in_2b" ? "default" : "outline"} onClick={() => setSide("not_in_2b")}>In books, not in 2B ({count("not_in_2b")})</Button>
          <Button size="sm" variant={side === "not_in_books" ? "default" : "outline"} onClick={() => setSide("not_in_books")}>In 2B, not in books ({count("not_in_books")})</Button>
          <Button size="sm" variant={side === "cleared" ? "default" : "outline"} onClick={() => setSide("cleared")}>Cleared ({g.track.filter((i) => i.status === "cleared").length})</Button>
          {canWrite && <Button size="sm" variant="outline" disabled={busy} onClick={refresh}><RefreshCw className="mr-2 h-4 w-4" />{busy ? "Checking…" : "Re-check now"}</Button>}
          <Button size="sm" variant="ghost" onClick={() => csv(`2b-${side}.csv`, ["Supplier", "GSTIN", "Bill", "Date", "Taxable", "Tax", "Period", "Since", "Cleared", "How"], list.map((i) => [i.party, i.gstin, i.invNo, i.date, i.taxable, i.tax, i.period, i.since, i.clearedOn ?? "", i.how ?? ""]))}><Download className="mr-2 h-4 w-4" />Excel (CSV)</Button>
        </div>
        {!g.has2b && <p className="text-amber-600">No GSTR-2B of {g.month} yet: save it in Compliance as usual (the desk takes it from there), or load it on the Files tab.</p>}
        {g.twoB.length > 0 && <p className="text-xs text-muted-foreground">2B in: {g.twoB.map((x) => `${x.month} (${x.from})`).join(", ")}</p>}
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background"><tr className="text-left text-muted-foreground">{side !== "cleared" && <th />}<th className="py-1 pr-3">Supplier</th><th className="pr-3">Bill</th><th className="pr-3">Date</th><th className="pr-3">Taxable</th><th className="pr-3">Tax</th><th className="pr-3">{side === "cleared" ? "Cleared" : "Since"}</th><th>{side === "cleared" ? "How" : "Mailed"}</th></tr></thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} className="border-t">
                  {side !== "cleared" && <td><input type="checkbox" checked={pick.has(i.id)} onChange={(e) => { const n = new Set(pick); if (e.target.checked) n.add(i.id); else n.delete(i.id); setPick(n); }} /></td>}
                  <td className="py-1 pr-3">{i.party}<span className="block text-muted-foreground">{i.gstin}</span></td>
                  <td className="pr-3">{i.invNo}</td><td className="pr-3">{day(i.date)}</td><td className="pr-3">{inr(i.taxable)}</td><td className="pr-3">{inr(i.tax)}</td>
                  <td className="pr-3">{day(side === "cleared" ? i.clearedOn : i.since)}</td>
                  <td>{side === "cleared" ? i.how : i.mailed?.length ? `${i.mailed.length}× (last ${when(i.mailed[i.mailed.length - 1])})` : "–"}</td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={8} className="py-2 text-muted-foreground">Nothing.</td></tr>}
            </tbody>
          </table>
        </div>
        {canWrite && side !== "cleared" && pick.size > 0 && (
          <div className="space-y-2 rounded border p-3">
            <p className="font-medium">Mail {pick.size} bill(s) to the client&apos;s staff (from &quot;Audit - Mukul Verma&quot;)</p>
            {!g.contacts.length && <p className="text-amber-600">No contact has an email: Admin adds it in Settings (name | phone | email | for).</p>}
            <div className="flex flex-wrap gap-3">{g.contacts.map((c) => <label key={c.email} className="flex items-center gap-1"><input type="checkbox" checked={to.has(c.email!)} onChange={(e) => { const n = new Set(to); if (e.target.checked) n.add(c.email!); else n.delete(c.email!); setTo(n); }} />{c.name} ({c.email})</label>)}</div>
            <Textarea rows={2} placeholder="A line for the mail (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button size="sm" disabled={!to.size} onClick={send}><Mail className="mr-2 h-4 w-4" />Send</Button>
          </div>
        )}
        {g.mails.length > 0 && <p className="text-xs text-muted-foreground">Last mail: {when(g.mails[0].at)} by {g.mails[0].by} to {g.mails[0].to.join(", ")} ({g.mails[0].ids.length} bills).</p>}
      </CardContent>
    </Card>
  );
}

function W3b({ g }: { g: Gst }) {
  const w = g.w3b;
  const row = (name: string, h: { igst: number; cgst: number; sgst: number }, taxable?: number) => [name, taxable === undefined ? "" : inr(taxable), inr(h.igst), inr(h.cgst), inr(h.sgst)];
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">GSTR-3B working – {g.month}</CardTitle><CardDescription>Output from the books; input tax from the month&apos;s 2B for bills in the books, plus earlier 2B bills entered this month; RCM paid in cash and taken back as credit.</CardDescription></CardHeader>
      <CardContent className="space-y-2 text-sm">
        <T head={["", "Taxable", "IGST", "CGST", "SGST"]} rows={[
          row("Outward supplies (sales less credit notes)", w.outward, w.outward.taxable),
          row("RCM liability", w.rcmOut, w.rcmOut.taxable),
          row("Input tax: 2B of the month, bill in books", w.itc2b),
          row("Input tax: earlier 2B bills entered this month", w.itcLate),
          row("Input tax: RCM paid", w.itcRcm),
          row("Held back: in 2B, not in books", w.held),
          row("Payable in cash (after set-off, RCM in cash)", w.payable),
          row("Credit carried forward", w.creditLeft),
        ]} />
        {w.notes.map((n) => <p key={n} className="text-amber-600">{n}</p>)}
      </CardContent>
    </Card>
  );
}

function Rcm({ g, code, senior, admin, reload }: { g: Gst; code: string; senior: boolean; admin: boolean; reload: () => void }) {
  const r = g.rcm;
  async function useSuggested() {
    const res = await call(code, "settings", "PUT", { rcmLedgers: r.suggested });
    if (res) { toast.success("RCM ledgers saved (change them in Settings)"); reload(); }
  }
  async function close() {
    const res = await call(code, "gst", "POST", { action: "rcm-close", month: g.month, guids: r.lines.map((l) => l.guid) });
    if (res) { toast.success(`RCM of ${g.month} closed: anything of it entered later comes in the next month`); reload(); }
  }
  const due = r.lines.reduce((t, l) => t + l.rcm, 0);
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">RCM – {g.month}</CardTitle><CardDescription>On the ledgers chosen in Settings (transport, rent, advocate …). Entries of earlier months entered or changed after their month was closed come here as late.</CardDescription></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {!r.ledgers.length ? (
          <div className="space-y-2">
            <p className="text-amber-600">No RCM ledgers chosen yet.</p>
            {r.suggested.length > 0 && <p>Suggested from the books: {r.suggested.map((x) => `${x.ledger} (${x.kind}, ${x.rate}%)`).join("; ")}</p>}
            {admin && r.suggested.length > 0 && <Button size="sm" onClick={useSuggested}>Use these</Button>}
          </div>
        ) : (
          <>
            <T head={["Date", "Vch", "Ledger", "Party", "Amount", "Rate", "RCM", "Why"]} rows={r.lines.map((l) => [day(l.date) + (l.late ? " (late)" : ""), l.voucher, l.ledger, l.party, inr(l.amount), l.rate + "%", inr(l.rcm), l.why])} />
            <p>RCM due: <b>{inr(Math.round(due * 100) / 100)}</b>{r.taken ? ` · closed (${r.taken.length} entries taken)` : ""}</p>
            {senior && !r.taken && r.lines.length > 0 && <Button size="sm" variant="outline" onClick={close}>3B filed: close {g.month}</Button>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Gstr1({ g }: { g: Gst }) {
  const w = g.gstr1;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">GSTR-1 working – {g.month} <Badge variant={w.source === "marg" ? "secondary" : "outline"}>{w.source === "marg" ? "from today's Marg" : "from Tally"}</Badge></CardTitle>
        <CardDescription>{g.marg.fresh ? `Marg file ${g.marg.name} of ${when(g.marg.lastAt)}.` : "Marg is not latest: ask the client's staff for today's Marg sales book (shared folder → Marg Sales). Until then this is from Tally."}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>Total taxable {inr(w.totals.taxable)} · IGST {inr(w.totals.igst)} · CGST {inr(w.totals.cgst)} · SGST {inr(w.totals.sgst)} · B2C credit notes {inr(w.cdnurTotal)}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => csv(`gstr1-b2b-${g.month}.csv`, ["GSTIN", "Party", "Invoice", "Date", "Rate", "Taxable", "IGST", "CGST", "SGST"], w.b2b.map((x) => [x.gstin, x.party, x.no, x.date, x.rate, x.taxable, x.igst, x.cgst, x.sgst]))}><Download className="mr-2 h-4 w-4" />B2B ({w.b2b.length})</Button>
          <Button size="sm" variant="outline" onClick={() => csv(`gstr1-cdnr-${g.month}.csv`, ["GSTIN", "Party", "Note", "Date", "Rate", "Taxable", "IGST", "CGST", "SGST"], w.cdnr.map((x) => [x.gstin, x.party, x.no, x.date, x.rate, x.taxable, x.igst, x.cgst, x.sgst]))}><Download className="mr-2 h-4 w-4" />Credit notes ({w.cdnr.length})</Button>
        </div>
        <T head={["B2C small: rate", "Inter-state", "Taxable", "IGST", "CGST", "SGST"]} rows={w.b2cs.map((x) => [x.rate + "%", x.inter ? "yes" : "no", inr(x.taxable), inr(x.igst), inr(x.cgst), inr(x.sgst)])} />
        <T head={["Series", "From", "To", "Count"]} rows={w.docs.map((d) => [d.series, d.from, d.to, d.count])} />
        <div className="rounded border p-2">
          <p className="font-medium">Filed GSTR-1 against Marg</p>
          {!g.filed ? <p className="text-muted-foreground">After filing, the GSTR-1 JSON saved in Compliance is used by itself (or load it on the Files tab: GSTR-1 filed (JSON), month {g.month}).</p>
            : g.filed.count < 0 ? <p className="text-destructive">The loaded file is not a GSTR-1 JSON.</p>
            : !g.filed.findings.length ? <p className="text-green-700">Filed ({g.filed.count} lines, from {g.filed.from}) agrees with Marg.</p>
            : <T head={["", "Bill", "What"]} rows={g.filed.findings.map((f) => [f.title, f.voucher, f.detail])} />}
        </div>
      </CardContent>
    </Card>
  );
}

function Marg({ g }: { g: Gst }) {
  const all = g.marg.changes.flatMap((c) => c.changes.map((x) => ({ ...x, seen: c.at })));
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Marg: bills changed after their day</CardTitle><CardDescription>Each Marg sales book is compared with the one before: bills of earlier dates added, changed or removed. They go on the visit list for the client&apos;s staff to correct Tally (and GSTR-1 if already filed).</CardDescription></CardHeader>
      <CardContent className="text-sm">
        <p className="mb-2">Last Marg file: {g.marg.lastAt ? `${g.marg.name}, ${when(g.marg.lastAt)}` : "none yet"} {g.marg.lastAt && <Badge variant={g.marg.fresh ? "secondary" : "destructive"}>{g.marg.fresh ? "latest" : "not latest"}</Badge>}</p>
        <T head={["Seen", "Bill", "Date", "What", "Taxable before → after"]} rows={all.map((x) => [when(x.seen), x.no, day(x.date), x.what, `${x.before ? inr(x.before.taxable) : "–"} → ${x.after ? inr(x.after.taxable) : "–"}`])} />
      </CardContent>
    </Card>
  );
}
