"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, Download, ExternalLink, Mail, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { Compare3bRow, G1Totals, Gstr1Working, MargChange, RcmLedger, RcmLine, TrackItem, Working3b } from "@/lib/audit/gst";
import type { Finding } from "@/lib/audit/types";
import type { MargTallyState } from "@/lib/audit/margtally-desk";
import { call, day, inr, todayIst, when } from "./api";
import type { Overview } from "./overview";
import { Hint, ShareBar, SignNote, Stat } from "./ui";
import { T } from "./workings";

type Heads = { taxable?: number; igst: number; cgst: number; sgst: number };
interface Remark { text: string; by: string; at: string }
interface Pr2bRow { status: string; why: string[]; party: string; gstin: string; bill: string; voucher: string; date: string; booksTaxable: number | null; b2bTaxable: number | null; booksTax: number | null; b2bTax: number | null }

interface Gst {
  empty: boolean;
  month: string;
  track: TrackItem[];
  rcm: { ledgers: RcmLedger[]; suggested: RcmLedger[]; lines: RcmLine[]; taken: string[] | null };
  w3b: Working3b;
  filed3b: { at: string; name: string; figures: unknown } | null;
  cmp3b: Compare3bRow[];
  remark3b: Remark | null;
  gstr1: Gstr1Working;
  filed: { at: string; findings: Finding[]; count: number; from: "Compliance" | "Files"; against: string; books: G1Totals; filed: G1Totals } | null;
  remark1: Remark | null;
  pr2b: Pr2bRow[];
  marg: { lastAt: string | null; name: string | null; fresh: boolean; changes: { at: string; changes: MargChange[] }[] };
  has2b: boolean;
  twoB: { month: string; from: "Compliance" | "Files"; at: string }[];
  links: { downloads: string; gst: string };
  mails: { at: string; by: string; to: string[]; subject: string; ids: string[] }[];
  contacts: { name: string; email?: string; phone?: string }[];
  margTally: MargTallyState | null;
  software: "tally" | "tally+marg";
}

const prevYm = (d: string) => { const [y, m] = d.slice(0, 7).split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
const tax = (h: Heads) => Math.round((h.igst + h.cgst + h.sgst) * 100) / 100;
const SECTIONS = [
  { id: "2b", name: "2B follow-up" },
  { id: "pr2b", name: "Purchase register vs 2B" },
  { id: "3b", name: "GSTR-3B" },
  { id: "1", name: "GSTR-1" },
  { id: "rates", name: "Wrong GST rates" },
  { id: "rcm", name: "RCM" },
  { id: "margtally", name: "Marg vs Tally" },
  { id: "marg", name: "Marg changes" },
] as const;
type Section = (typeof SECTIONS)[number]["id"];

// GST for a monthly filer, all in one place (docs/AUDIT_DESK.md "GST"): the 2B follow-up, the purchase register
// against 2B, the 3B working (books + 2B in full) against the filed 3B, GSTR-1 against the filed return with each
// month's reason, bills with a wrong GST rate, RCM and Marg's back-dated changes.
export function GstTab({ code, o }: { code: string; o: Overview }) {
  const [month, setMonth] = useState(prevYm(todayIst()));
  const [g, setG] = useState<Gst | null>(null);
  const [busy, setBusy] = useState(false);
  const [sec, setSec] = useState<Section>("3b");
  const canWrite = o.who.role !== "viewer";
  const senior = o.who.role === "admin" || o.who.role === "reviewer";
  const load = useCallback(() => { setG(null); call<Gst>(code, "gst", "GET", undefined, { month }).then((d) => d && setG(d)); }, [code, month]);
  useEffect(load, [load]);

  async function refresh() {
    setBusy(true);
    const r = await call<{ open: number; counts: { closed: number; opened: number } | null }>(code, "gst", "POST", { action: "refresh", month });
    setBusy(false);
    if (r) { toast.success(r.counts ? `Re-checked: ${r.counts.closed} cleared, ${r.counts.opened} new; ${r.open} open` : "No GSTR-2B loaded yet"); load(); }
  }

  const count = (id: Section) => !g || g.empty ? null
    : id === "2b" ? g.track.filter((i) => i.status === "open").length
    : id === "pr2b" ? g.pr2b.filter((r) => r.status !== "matched").length
    : id === "3b" ? g.cmp3b.filter((r) => r.differs).length
    : id === "1" ? g.filed?.findings.length ?? 0
    : id === "rates" ? g.gstr1.rateIssues.length
    : id === "rcm" ? g.rcm.lines.filter((l) => l.rcm > 0).length
    : id === "margtally" ? g.margTally?.summary.open ?? 0
    : g.marg.changes.reduce((t, c) => t + c.changes.length, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1"><span className="text-xs text-muted-foreground">Return month</span><Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-auto" /></label>
        <Button variant="outline" onClick={load}><RefreshCw className="mr-2 h-4 w-4" />Reload</Button>
        {canWrite && <Button variant="outline" disabled={busy} onClick={refresh}><RefreshCw className="mr-2 h-4 w-4" />{busy ? "Checking…" : "Re-check 2B and rates now"}</Button>}
      </div>
      {!g ? <Skeleton className="h-64" /> : g.empty ? <p className="text-sm text-muted-foreground">No books from Tally yet.</p> : (
        <>
          <div className="flex flex-wrap gap-1.5 rounded-lg border bg-muted/40 p-1">
            {SECTIONS.map((x) => {
              const n = count(x.id);
              return (
                <button key={x.id} onClick={() => setSec(x.id)} className={`rounded-md px-3 py-1.5 text-sm ${sec === x.id ? "bg-background font-medium shadow" : "text-muted-foreground hover:text-foreground"}`}>
                  {x.name}{n ? <span className={`ml-1.5 rounded-full px-1.5 text-[10px] ${sec === x.id ? "bg-primary text-primary-foreground" : "bg-muted-foreground/15"}`}>{n}</span> : null}
                </button>
              );
            })}
          </div>
          {sec === "2b" && <Track g={g} code={code} o={o} canWrite={canWrite} reload={load} />}
          {sec === "pr2b" && <Pr2b g={g} code={code} o={o} />}
          {sec === "3b" && <W3b g={g} code={code} o={o} canWrite={canWrite} reload={load} />}
          {sec === "1" && <Gstr1 g={g} code={code} o={o} canWrite={canWrite} reload={load} />}
          {sec === "rates" && <Rates g={g} code={code} o={o} />}
          {sec === "rcm" && <Rcm g={g} code={code} senior={senior} admin={o.who.role === "admin"} reload={load} />}
          {sec === "margtally" && <MargTally g={g} code={code} o={o} canWrite={canWrite} reload={load} />}
          {sec === "marg" && <Marg g={g} />}
        </>
      )}
    </div>
  );
}

function NotDownloaded({ what, link }: { what: string; link: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
      <span><AlertTriangle className="mr-1.5 inline h-4 w-4" />{what} is not downloaded in Compliance yet.</span>
      <Button asChild size="sm" variant="outline"><Link href={link} target="_blank">Download it in Compliance<ExternalLink className="ml-1.5 h-3.5 w-3.5" /></Link></Button>
    </div>
  );
}

function RemarkBox({ code, month, which, remark, needed, billNos, canWrite, reload }: { code: string; month: string; which: "gstr1" | "gstr3b"; remark: Remark | null; needed: boolean; billNos: string[]; canWrite: boolean; reload: () => void }) {
  const [text, setText] = useState(remark?.text ?? "");
  useEffect(() => setText(remark?.text ?? ""), [remark?.text]);
  const mentions = billNos.filter((b) => b && text.includes(b)).length;
  async function save() {
    if (which === "gstr1" && billNos.length && !mentions && !confirm("The reason does not mention any bill number. Please write the bill-wise differences (bill no., amount, why). Save anyway?")) return;
    const r = await call(code, "gst", "POST", { action: "remark", which, month, text });
    if (r) { toast.success("Reason saved for " + month); reload(); }
  }
  return (
    <div className={`space-y-2 rounded-lg border p-3 ${needed && !remark ? "border-rose-300 bg-rose-50/60 dark:bg-rose-950/20" : "bg-muted/30"}`}>
      <p className="text-sm font-medium">
        Reason for {month}&apos;s differences {needed && !remark && <Badge variant="destructive" className="ml-1">required</Badge>}
        {remark && <span className="ml-2 text-xs font-normal text-muted-foreground">by {remark.by}, {when(remark.at)}</span>}
      </p>
      {which === "gstr1" && <p className="flex items-start gap-1.5 text-xs text-amber-700"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />Write the bill-wise differences: bill no., amount and why it differs (e.g. &quot;S-1024 Rs 12,000 cancelled after filing; S-1031 amended in next month&quot;). A general comment alone is not enough.</p>}
      <Textarea rows={3} disabled={!canWrite} value={text} onChange={(e) => setText(e.target.value)} placeholder={which === "gstr1" ? "Bill no. – amount – reason, one per line" : "Why the filed 3B differs from the working, head by head"} />
      {canWrite && <Button size="sm" disabled={text.trim().length < 5} onClick={save}>Save reason</Button>}
      {which === "gstr1" && billNos.length > 0 && text && <p className="text-xs text-muted-foreground">{mentions} of {billNos.length} differing bill(s) mentioned.</p>}
    </div>
  );
}

function Track({ g, code, o, canWrite, reload }: { g: Gst; code: string; o: Overview; canWrite: boolean; reload: () => void }) {
  const [side, setSide] = useState<"not_in_2b" | "not_in_books" | "cleared">("not_in_2b");
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [to, setTo] = useState<Set<string>>(new Set());
  const [note, setNote] = useState("");
  const list = side === "cleared" ? g.track.filter((i) => i.status === "cleared") : g.track.filter((i) => i.status === "open" && i.side === side);
  const count = (s: string) => g.track.filter((i) => i.status === "open" && i.side === s).length;
  async function send() {
    const r = await call<{ sent: number; items: number }>(code, "gst", "POST", { action: "mail", ids: [...pick], to: [...to], note: note || undefined });
    if (r) { toast.success(`Mailed ${r.items} bill(s) to ${r.sent} person(s) from "Audit-CA Mukul Verma"`); setPick(new Set()); reload(); }
  }
  const doc = () => ({
    title: side === "not_in_2b" ? "Bills in books, not in GSTR-2B" : side === "not_in_books" ? "Bills in GSTR-2B, not in books" : "2B bills cleared",
    subtitle: `${o.settings.name} · ${day(todayIst())}`,
    sections: [{ head: ["Supplier", "GSTIN", "Bill", "Date", "Taxable", "Tax", "Period", side === "cleared" ? "Cleared" : "Since", side === "cleared" ? "How" : "Mailed"], rows: list.map((i) => [i.party, i.gstin, i.invNo, day(i.date), inr(i.taxable), inr(i.tax), i.period, day(side === "cleared" ? i.clearedOn : i.since), side === "cleared" ? i.how ?? "" : i.mailed?.length ? `${i.mailed.length}x` : ""]) }],
  });
  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle className="text-base">GSTR-2B follow-up</CardTitle>
        <Hint>Every 2B (from Compliance, or the Client Documents tab) against the books, re-checked every day and after every pull: a bill entered in Tally clears by itself, with the date and voucher. Cleared bills stay two months. These are worked here by MVC staff and come in the 15-day report; they are not on the visit list.</Hint>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={side === "not_in_2b" ? "default" : "outline"} onClick={() => setSide("not_in_2b")}>In books, not in 2B ({count("not_in_2b")})</Button>
          <Button size="sm" variant={side === "not_in_books" ? "default" : "outline"} onClick={() => setSide("not_in_books")}>In 2B, not in books ({count("not_in_books")})</Button>
          <Button size="sm" variant={side === "cleared" ? "default" : "outline"} onClick={() => setSide("cleared")}>Cleared ({g.track.filter((i) => i.status === "cleared").length})</Button>
          <div className="ml-auto"><ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what="2B bills" /></div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!g.has2b && <NotDownloaded what={`GSTR-2B of ${g.month}`} link={g.links.downloads} />}
        {g.twoB.length > 0 && <p className="text-xs text-muted-foreground">2B in: {g.twoB.map((x) => `${x.month} (${x.from})`).join(", ")}</p>}
        <div className="max-h-96 overflow-auto rounded border">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-muted/90"><tr className="text-left">{side !== "cleared" && <th className="p-1.5" />}<th className="p-1.5">Supplier</th><th className="p-1.5">Bill</th><th className="p-1.5">Date</th><th className="p-1.5 text-right">Taxable</th><th className="p-1.5 text-right">Tax</th><th className="p-1.5">{side === "cleared" ? "Cleared" : "Since"}</th><th className="p-1.5">{side === "cleared" ? "How" : "Mailed"}</th></tr></thead>
            <tbody>
              {list.map((i) => (
                <tr key={i.id} className="border-t">
                  {side !== "cleared" && <td className="p-1.5"><input type="checkbox" checked={pick.has(i.id)} onChange={(e) => { const n = new Set(pick); if (e.target.checked) n.add(i.id); else n.delete(i.id); setPick(n); }} /></td>}
                  <td className="p-1.5">{i.party}<span className="block text-muted-foreground">{i.gstin}</span></td>
                  <td className="p-1.5">{i.invNo}</td><td className="p-1.5">{day(i.date)}</td><td className="p-1.5 text-right tabular-nums">{inr(i.taxable)}</td><td className="p-1.5 text-right tabular-nums">{inr(i.tax)}</td>
                  <td className="p-1.5">{day(side === "cleared" ? i.clearedOn : i.since)}</td>
                  <td className="p-1.5">{side === "cleared" ? i.how : i.mailed?.length ? `${i.mailed.length}× (last ${when(i.mailed[i.mailed.length - 1])})` : "–"}</td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={8} className="p-2 text-muted-foreground">Nothing.</td></tr>}
            </tbody>
          </table>
        </div>
        {canWrite && side !== "cleared" && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={() => setPick(new Set(list.map((i) => i.id)))}>Pick all ({list.length})</Button>
            {pick.size > 0 && <Button size="sm" variant="ghost" onClick={() => setPick(new Set())}>Clear</Button>}
          </div>
        )}
        {canWrite && side !== "cleared" && pick.size > 0 && (
          <div className="space-y-2 rounded border p-3">
            <p className="font-medium">Mail {pick.size} bill(s) to the client&apos;s staff (from &quot;Audit-CA Mukul Verma&quot;)</p>
            {!g.contacts.length && <p className="text-amber-600">No contact has an email: Admin adds it in Client Setup (name | phone | email | for).</p>}
            <div className="flex flex-wrap gap-3">{g.contacts.map((c) => <label key={c.email} className="flex items-center gap-1"><input type="checkbox" checked={to.has(c.email!)} onChange={(e) => { const n = new Set(to); if (e.target.checked) n.add(c.email!); else n.delete(c.email!); setTo(n); }} />{c.name} ({c.email})</label>)}</div>
            <Textarea rows={2} placeholder="A line for the mail (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <Button size="sm" disabled={!to.size} onClick={send}><Mail className="mr-2 h-4 w-4" />Send</Button>
          </div>
        )}
        {g.mails.length > 0 && <p className="text-xs text-muted-foreground">Last mail: {when(g.mails[0].at)} by {g.mails[0].by} to {g.mails[0].to.join(", ")}.</p>}
      </CardContent>
    </Card>
  );
}

const PR_STATUS: Record<string, string> = { matched: "Matched", different: "Differs", books_only: "In books, not in 2B", "2b_only": "In 2B, not in books", itc_not_available: "2B: ITC not available" };

function Pr2b({ g, code, o }: { g: Gst; code: string; o: Overview }) {
  const [st, setSt] = useState<string>("different");
  const rows = g.pr2b.filter((r) => st === "all" || r.status === st);
  const n = (s: string) => g.pr2b.filter((r) => r.status === s).length;
  const diff = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.round((b - a) * 100) / 100);
  const sum = (k: "booksTaxable" | "b2bTaxable" | "booksTax" | "b2bTax") => Math.round(g.pr2b.reduce((t, r) => t + (r[k] ?? 0), 0) * 100) / 100;
  const doc = () => ({
    title: `Purchase register vs GSTR-2B – ${PR_STATUS[st] ?? "all"}`,
    subtitle: `${o.settings.name} · ${g.month}`,
    sections: [{ note: "Difference = 2B − books.", head: ["Status", "Supplier", "GSTIN", "Bill", "Date", "Taxable (books)", "Taxable (2B)", "Taxable diff.", "Tax (books)", "Tax (2B)", "Tax diff.", "What differs"], rows: rows.map((r) => [PR_STATUS[r.status], r.party, r.gstin, r.bill, day(r.date), inr(r.booksTaxable), inr(r.b2bTaxable), inr(diff(r.booksTaxable, r.b2bTaxable)), inr(r.booksTax), inr(r.b2bTax), inr(diff(r.booksTax, r.b2bTax)), r.why.join("; ")]) }],
  });
  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle className="text-base">Purchase register vs GSTR-2B – {g.month}</CardTitle>
        <Hint>Each purchase bill of the month in Tally against the month&apos;s 2B: matched, different (what differs), only in the books, or only in 2B. Bills are paired by GSTIN and bill no. (also when typed differently), else by value.</Hint>
        <div className="grid gap-2 sm:grid-cols-4">
          <Stat label="Taxable – books" value={inr(sum("booksTaxable"))} />
          <Stat label="Taxable – 2B" value={inr(sum("b2bTaxable"))} />
          <Stat label="Tax – books" value={inr(sum("booksTax"))} />
          <Stat label="Tax – 2B" value={inr(sum("b2bTax"))} tone={Math.abs(sum("b2bTax") - sum("booksTax")) > 1 ? "warn" : "good"} sub={`difference ${inr(Math.round((sum("b2bTax") - sum("booksTax")) * 100) / 100)}`} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {["different", "books_only", "2b_only", "itc_not_available", "matched", "all"].map((s) => <Button key={s} size="sm" variant={st === s ? "default" : "outline"} onClick={() => setSt(s)}>{PR_STATUS[s] ?? "All"} ({s === "all" ? g.pr2b.length : n(s)})</Button>)}
          <div className="ml-auto"><ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Purchase register vs 2B" /></div>
        </div>
        <SignNote base="Difference = 2B − books." plus="2B shows more than the books (bill entered short, or not entered)" minus="the books show more than 2B (supplier filed less, or the bill is entered wrongly)" />
      </CardHeader>
      <CardContent>
        {!g.has2b && <NotDownloaded what={`GSTR-2B of ${g.month}`} link={g.links.downloads} />}
        <T head={["Status", "Supplier", "Bill", "Date", "Taxable books", "Taxable 2B", "Diff.", "Tax books", "Tax 2B", "Diff.", "What differs"]} rows={rows.map((r) => [PR_STATUS[r.status], `${r.party}${r.gstin ? ` (${r.gstin})` : ""}`, r.bill, day(r.date), inr(r.booksTaxable), inr(r.b2bTaxable), inr(diff(r.booksTaxable, r.b2bTaxable)), inr(r.booksTax), inr(r.b2bTax), inr(diff(r.booksTax, r.b2bTax)), r.why.join("; ")])} />
      </CardContent>
    </Card>
  );
}

function W3b({ g, code, o, canWrite, reload }: { g: Gst; code: string; o: Overview; canWrite: boolean; reload: () => void }) {
  const w = g.w3b;
  const row = (name: string, h: Heads, taxable?: number) => [name, taxable === undefined ? "" : inr(taxable), inr(h.igst), inr(h.cgst), inr(h.sgst), inr(tax(h))];
  const working = [
    row("3.1(a) Outward supplies (sales less credit notes, books)", w.outward, w.outward.taxable),
    row("3.1(d) Inward supplies under RCM", w.rcmOut, w.rcmOut.taxable),
    row("4A(5) Input tax as per GSTR-2B (in full)", w.itc2b),
    row("4A(3) Input tax on RCM paid", w.itcRcm),
    row("Total input tax", w.itc),
    row("Payable in cash (after set-off; RCM in cash)", w.payable),
    row("Credit carried forward", w.creditLeft),
  ];
  const differs = g.cmp3b.some((r) => r.differs);
  const doc = () => ({
    title: `GSTR-3B working – ${g.month}`,
    subtitle: o.settings.name,
    sections: [
      { title: "Working (books + 2B)", head: ["", "Taxable", "IGST", "CGST", "SGST", "Total tax"], rows: working },
      ...(g.cmp3b.length ? [{ title: "Filed 3B against the working", note: "Difference = filed − working. Plus: more filed than the working; minus: less filed.", head: ["", "Working", "Filed", "Difference (IGST / CGST / SGST)"], rows: g.cmp3b.map((r) => [r.label, inr(tax(r.working)), inr(tax(r.filed)), `${inr(r.difference.igst)} / ${inr(r.difference.cgst)} / ${inr(r.difference.sgst)}`]) }] : []),
    ],
  });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">GSTR-3B working – {g.month}</CardTitle>
            <ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what="GSTR-3B working" />
          </div>
          <Hint>Outward supplies from the books (sales, taxable value and tax). Input tax as per the month&apos;s GSTR-2B in full: every bill in 2B with input tax available is taken, whether or not it is entered in Tally yet; nothing is held back. RCM is paid in cash and taken back as input tax. Then the filed 3B is compared below.</Hint>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <T head={["", "Taxable", "IGST", "CGST", "SGST", "Total tax"]} rows={working} />
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded border p-2 text-xs"><b>{w.notInBooks.count}</b> bill(s) of 2B not in Tally yet: tax {inr(tax(w.notInBooks))} (taken above; get them entered)</div>
            <div className="rounded border p-2 text-xs"><b>{w.notIn2b.count}</b> bill(s) in the books not in 2B: tax {inr(tax(w.notIn2b))} (not taken)</div>
            <div className="rounded border p-2 text-xs">2B says not available: tax {inr(tax(w.ineligible))} (not taken)</div>
          </div>
          {w.notes.map((n) => <p key={n} className="text-amber-600">{n}</p>)}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="space-y-2">
          <CardTitle className="text-base">Filed GSTR-3B against the working</CardTitle>
          <Hint>The 3B as filed (read from the 3B saved in Compliance) head by head against the working above. Every difference needs a reason; correct it in the next 3B or in the books.</Hint>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!g.filed3b ? <NotDownloaded what={`The filed GSTR-3B of ${g.month}`} link={g.links.downloads} /> : (
            <>
              <p className="text-xs text-muted-foreground">Filed 3B: {g.filed3b.name}, saved {when(g.filed3b.at)}.</p>
              <SignNote base="Difference = filed − working." plus="more was filed than the working shows" minus="less was filed than the working shows" />
              <div className="overflow-auto rounded border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/80"><tr className="text-left"><th className="p-1.5" /><th className="p-1.5 text-right">Working tax</th><th className="p-1.5 text-right">Filed tax</th><th className="p-1.5 text-right">IGST diff.</th><th className="p-1.5 text-right">CGST diff.</th><th className="p-1.5 text-right">SGST diff.</th><th className="p-1.5 text-right">Taxable diff.</th></tr></thead>
                  <tbody>{g.cmp3b.map((r) => (
                    <tr key={r.label} className={`border-t ${r.differs ? "bg-rose-50/70 dark:bg-rose-950/20" : ""}`}>
                      <td className="p-1.5">{r.differs ? <AlertTriangle className="mr-1 inline h-3.5 w-3.5 text-rose-600" /> : <CheckCircle2 className="mr-1 inline h-3.5 w-3.5 text-emerald-600" />}{r.label}</td>
                      <td className="p-1.5 text-right tabular-nums">{inr(tax(r.working))}</td><td className="p-1.5 text-right tabular-nums">{inr(tax(r.filed))}</td>
                      <td className="p-1.5 text-right tabular-nums">{inr(r.difference.igst)}</td><td className="p-1.5 text-right tabular-nums">{inr(r.difference.cgst)}</td><td className="p-1.5 text-right tabular-nums">{inr(r.difference.sgst)}</td>
                      <td className="p-1.5 text-right tabular-nums">{r.difference.taxable === undefined ? "–" : inr(r.difference.taxable)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {!differs && <p className="text-emerald-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />The filed 3B agrees with the working.</p>}
              {(differs || g.remark3b) && <RemarkBox code={code} month={g.month} which="gstr3b" remark={g.remark3b} needed={differs} billNos={[]} canWrite={canWrite} reload={reload} />}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Gstr1({ g, code, o, canWrite, reload }: { g: Gst; code: string; o: Overview; canWrite: boolean; reload: () => void }) {
  const w = g.gstr1;
  const f = g.filed;
  const billNos = [...new Set((f?.findings ?? []).map((x) => x.voucher).filter((v): v is string => !!v))];
  const needed = !!f && f.findings.length > 0;
  const rowT = (name: string, b: { taxable: number; tax: number }, fl: { taxable: number; tax: number } | null) => [name, inr(b.taxable), fl ? inr(fl.taxable) : "–", fl ? inr(Math.round((fl.taxable - b.taxable) * 100) / 100) : "–", inr(b.tax), fl ? inr(fl.tax) : "–", fl ? inr(Math.round((fl.tax - b.tax) * 100) / 100) : "–"];
  const summary = f ? [rowT("B2B invoices", f.books.b2b, f.filed.b2b), rowT("B2C", f.books.b2c, f.filed.b2c), rowT("Credit notes", f.books.notes, f.filed.notes), rowT("Net total", f.books.total, f.filed.total)] : [];
  const doc = () => ({
    title: `GSTR-1 – ${g.month}: books against the filed return`,
    subtitle: o.settings.name,
    sections: [
      ...(f ? [{ title: "Summary", note: `Books = ${f.against}. Difference = filed − books.`, head: ["", "Taxable books", "Taxable filed", "Diff.", "Tax books", "Tax filed", "Diff."], rows: summary }] : []),
      ...(f?.findings.length ? [{ title: "Bill-wise differences", head: ["Bill", "Date", "What", "Detail"], rows: f.findings.map((x) => [x.voucher ?? "", day(x.date), x.title, x.detail ?? ""]) }] : []),
      ...(g.remark1 ? [{ title: "Reason", head: ["Reason", "By", "On"], rows: [[g.remark1.text, g.remark1.by, when(g.remark1.at)]] }] : []),
    ],
  });
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">GSTR-1 working – {g.month} <Badge variant={w.source === "marg" ? "secondary" : "outline"}>{w.source === "marg" ? "from today's Marg" : "from Tally"}</Badge></CardTitle>
          </div>
          <Hint>{g.marg.fresh ? `Made from the Marg file ${g.marg.name} of ${when(g.marg.lastAt)}.` : "Made from Tally (no Marg sales book of today or yesterday)."} A bill with items at more than one rate is split rate by rate, so B2C small shows only real GST rates; bills whose tax does not match a GST rate are listed under &quot;Wrong GST rates&quot;.</Hint>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid gap-2 sm:grid-cols-4">
            <Stat label="Taxable value" value={inr(w.totals.taxable)} />
            <Stat label="Tax" value={inr(tax(w.totals))} sub={`IGST ${inr(w.totals.igst)} · CGST ${inr(w.totals.cgst)} · SGST ${inr(w.totals.sgst)}`} />
            <Stat label="B2B / credit notes" value={`${w.b2b.length} / ${w.cdnr.length}`} sub={`B2C credit notes ${inr(w.cdnurTotal)}`} />
            <Stat label="Wrong-rate bills" value={w.rateIssues.length} tone={w.rateIssues.length ? "bad" : "good"} />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => csv(`gstr1-b2b-${g.month}.csv`, ["GSTIN", "Party", "Invoice", "Date", "Rate", "Taxable", "IGST", "CGST", "SGST"], w.b2b.map((x) => [x.gstin, x.party, x.no, x.date, x.rate, x.taxable, x.igst, x.cgst, x.sgst]))}><Download className="mr-2 h-4 w-4" />B2B ({w.b2b.length})</Button>
            <Button size="sm" variant="outline" onClick={() => csv(`gstr1-cdnr-${g.month}.csv`, ["GSTIN", "Party", "Note", "Date", "Rate", "Taxable", "IGST", "CGST", "SGST"], w.cdnr.map((x) => [x.gstin, x.party, x.no, x.date, x.rate, x.taxable, x.igst, x.cgst, x.sgst]))}><Download className="mr-2 h-4 w-4" />Credit notes ({w.cdnr.length})</Button>
          </div>
          <T head={["B2C small: rate", "Inter-state", "Taxable", "IGST", "CGST", "SGST"]} rows={w.b2cs.map((x) => [x.rate + "%", x.inter ? "yes" : "no", inr(x.taxable), inr(x.igst), inr(x.cgst), inr(x.sgst)])} />
          <T head={["Series", "From", "To", "Count"]} rows={w.docs.map((d) => [d.series, d.from, d.to, d.count])} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Books against the filed GSTR-1 – {g.month}</CardTitle>
            {f && <ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what="GSTR-1 differences" />}
          </div>
          <Hint>The GSTR-1 as filed (the JSON saved in Compliance) against the books, section by section and bill by bill. For every month with a difference, find the reason with the client and write it below, bill by bill.</Hint>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {!f ? <NotDownloaded what={`The filed GSTR-1 of ${g.month}`} link={g.links.downloads} /> : f.count < 0 ? <p className="text-destructive">The filed file is not a GSTR-1 JSON.</p> : (
            <>
              <p className="text-xs text-muted-foreground">Filed GSTR-1 from {f.from}, {when(f.at)} · books = {f.against}.</p>
              <SignNote base="Difference = filed − books." plus="more filed than in the books" minus="less filed than in the books (a bill left out)" />
              <T head={["", "Taxable books", "Taxable filed", "Diff.", "Tax books", "Tax filed", "Diff."]} rows={summary} />
              {!f.findings.length ? <p className="text-emerald-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />Filed GSTR-1 agrees with the books bill by bill.</p>
                : <><p className="font-medium">Bill-wise differences ({f.findings.length})</p><T head={["Bill", "Date", "What", "Detail"]} rows={f.findings.map((x) => [x.voucher, day(x.date), x.title, x.detail])} /></>}
              {(needed || g.remark1) && <RemarkBox code={code} month={g.month} which="gstr1" remark={g.remark1} needed={needed} billNos={billNos} canWrite={canWrite} reload={reload} />}
            </>
          )}
        </CardContent>
      </Card>
      <Gstr1Year code={code} month={g.month} />
    </div>
  );
}

function Gstr1Year({ code, month }: { code: string; month: string }) {
  const fy = `${Number(month.slice(5, 7)) >= 4 ? month.slice(0, 4) : Number(month.slice(0, 4)) - 1}-04-01`;
  const [rows, setRows] = useState<{ month: string; books: G1Totals; filed: G1Totals | null; difference: number | null; remark: Remark | null }[] | null>(null);
  const [show, setShow] = useState(false);
  useEffect(() => { if (show) { setRows(null); call<{ months: NonNullable<typeof rows> }>(code, "gst-year", "GET", undefined, { fy }).then((d) => setRows(d?.months ?? [])); } }, [code, fy, show]);
  return (
    <Card>
      <CardHeader className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base">GSTR-1 month by month – FY {fy.slice(0, 4)}-{String(Number(fy.slice(2, 4)) + 1)}</CardTitle>
          <Button size="sm" variant="outline" onClick={() => setShow((x) => !x)}>{show ? "Hide" : "Show the year"}</Button>
        </div>
        <Hint>Tax in the books (Tally) against the filed return for every month, and whether the month&apos;s reason is written. Difference = filed − books.</Hint>
      </CardHeader>
      {show && (
        <CardContent>
          {!rows ? <Skeleton className="h-32" /> : <T head={["Month", "Tax books", "Tax filed", "Difference", "Reason"]} rows={rows.map((r) => [r.month, inr(r.books.total.tax), r.filed ? inr(r.filed.total.tax) : "not downloaded", r.difference === null ? "–" : inr(r.difference), r.remark ? `${r.remark.text.slice(0, 80)} (${r.remark.by})` : r.difference !== null && Math.abs(r.difference) > 1 ? "REASON NOT WRITTEN" : "–"])} />}
        </CardContent>
      )}
    </Card>
  );
}

function Rates({ g, code, o }: { g: Gst; code: string; o: Overview }) {
  const list = g.gstr1.rateIssues;
  const doc = () => ({
    title: `Bills with a wrong GST rate / tax – ${g.month}`,
    subtitle: o.settings.name,
    sections: [{ note: "These rates are not valid GST rates, or the tax is not the taxable value x the rate. Please correct the bills (and GSTR-1 if already filed).", head: ["Bill", "Date", "Party", "GSTIN", "Taxable", "Tax charged", "Works out to", "Tax should be", "Why"], rows: list.map((x) => [x.no, day(x.date), x.party, x.gstin, inr(x.taxable), inr(x.tax), `${x.rate}%`, x.expected === null ? "–" : inr(x.expected), x.why]) }],
  });
  return (
    <Card>
      <CardHeader className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Wrong GST rates on sales bills – {g.month}</CardTitle>
          <ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Wrong GST rates" />
        </div>
        <Hint>Each sales bill of the month whose tax is not the taxable value x a valid GST rate (0.1, 0.25, 1.5, 3, 5, 12, 18, 28, 40%). A bill with items at two rates is not wrong: it is split rate by rate. Send this list to the client&apos;s staff so the bills (and GSTR-1, if filed) are corrected. They are also on the query list.</Hint>
      </CardHeader>
      <CardContent>
        {!list.length ? <p className="text-sm text-emerald-700"><CheckCircle2 className="mr-1 inline h-4 w-4" />Every sales bill of {g.month} is at a valid GST rate.</p>
          : <T head={["Bill", "Date", "Party", "Taxable", "Tax charged", "Works out to", "Tax should be", "Why"]} rows={list.map((x) => [x.no, day(x.date), x.party, inr(x.taxable), inr(x.tax), `${x.rate}%`, x.expected === null ? "–" : inr(x.expected), x.why])} />}
      </CardContent>
    </Card>
  );
}

function Rcm({ g, code, senior, admin, reload }: { g: Gst; code: string; senior: boolean; admin: boolean; reload: () => void }) {
  const r = g.rcm;
  async function useSuggested() {
    const res = await call(code, "settings", "PUT", { rcmLedgers: r.suggested });
    if (res) { toast.success("RCM ledgers saved (change them in Client Setup)"); reload(); }
  }
  async function close() {
    const res = await call(code, "gst", "POST", { action: "rcm-close", month: g.month, guids: r.lines.map((l) => l.guid) });
    if (res) { toast.success(`RCM of ${g.month} closed: anything of it entered later comes in the next month`); reload(); }
  }
  const due = r.lines.reduce((t, l) => t + l.rcm, 0);
  return (
    <Card>
      <CardHeader className="space-y-2"><CardTitle className="text-base">RCM – {g.month}</CardTitle><Hint>On the ledgers chosen in Client Setup (transport, rent, advocate …). Entries of earlier months entered or changed after their month was closed come here as late.</Hint></CardHeader>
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

// Marg's sales book against Tally bill by bill (marg.ts): every difference from the day it is first seen until Tally
// agrees with Marg; back-dated ones marked. Runs by itself (Marg file, Tally pull, daily); the button runs it now.
function MargTally({ g, code, o, canWrite, reload }: { g: Gst; code: string; o: Overview; canWrite: boolean; reload: () => void }) {
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"open" | "backdated" | "waiting" | "days" | "cleared">("open");
  const m = g.margTally;
  async function check() {
    setBusy(true);
    const r = await call<{ state: MargTallyState }>(code, "gst", "POST", { action: "marg-tally" });
    setBusy(false);
    if (!r) return;
    const x = r.state;
    if (x.problem) toast.warning(x.problem);
    else toast.success(`Marg vs Tally: ${x.summary.matched} of ${x.summary.margBills} Marg bills agree or match; ${x.summary.open} to correct (${x.summary.backdated} back-dated), ${x.summary.cleared} cleared today`);
    reload();
  }
  if (g.software !== "tally+marg") return <Card><CardContent className="p-4 text-sm text-muted-foreground">This client bills in Tally only (Client Setup → software). Marg vs Tally is for clients who bill in Marg.</CardContent></Card>;
  const items = m?.items ?? [];
  const open = items.filter((i) => i.status === "open");
  const list = view === "open" ? open : view === "backdated" ? open.filter((i) => i.backdated) : view === "cleared" ? items.filter((i) => i.status === "cleared") : [];
  const TYPE: Record<string, string> = { not_in_tally: "Not in Tally", not_in_marg: "In Tally, not in Marg", differs: "Differs", day: "Day total differs" };
  const doc = () => ({
    title: view === "cleared" ? "Marg vs Tally: corrected" : view === "waiting" ? "Marg bills waiting to be entered in Tally" : view === "days" ? "Marg vs Tally: day totals that differ" : `Marg vs Tally sales: correct Tally as per Marg${view === "backdated" ? " (back-dated)" : ""}`,
    subtitle: `${o.settings.name} · Marg file ${m?.file?.name ?? "–"} (${m?.period ? `${day(m.period.from)} to ${day(m.period.to)}` : "–"}) · compared ${when(m?.at)}`,
    sections: view === "waiting"
      ? [{ head: ["Bill", "Date", "Party", "Bill value"], rows: (m?.waiting ?? []).map((r) => [r.no, day(r.date), r.party, inr(r.marg?.value)]) }]
      : view === "days"
        ? [{ head: ["Date", "Marg bills", "Marg value", "Marg GST", "Tally entries", "Tally value", "Tally GST", "Difference (Marg − Tally)"], rows: (m?.days ?? []).map((d) => [day(d.date), d.margBills, inr(d.marg.value), inr(d.marg.tax), d.tallyBills, inr(d.tally.value), inr(d.tally.tax), inr(Math.round((d.marg.value - d.tally.value) * 100) / 100)]) }]
        : [{ head: ["Back-dated", "What", "Bill", "Date", "Party", "Marg value", "Tally value", "Difference", view === "cleared" ? "Cleared" : "Open since"], rows: list.map((i) => [i.backdated ? (i.change ? `Yes: Marg ${i.change.what} (${day(i.change.seen)})` : "Yes") : "", `${TYPE[i.type]}: ${i.what.join("; ")}`, i.no, day(i.date), i.party, inr(i.marg?.value), inr(i.tally?.value), i.marg && i.tally ? inr(Math.round((i.marg.value - i.tally.value) * 100) / 100) : "", day(view === "cleared" ? i.clearedOn : i.since)]) }],
  });
  return (
    <Card>
      <CardHeader className="space-y-2">
        <CardTitle className="text-base">Marg vs Tally sales, bill by bill</CardTitle>
        <Hint>The newest Marg sales book (Marg&apos;s Sales-Tax Account Register, the whole year so far, as the client&apos;s staff save it every day) against Tally&apos;s sales and credit notes, bill by bill: bills not in Tally, bills in Tally not in Marg, and bills whose value, taxable value, GST, GSTIN or date differ. Because the whole year is compared every time, a bill Marg changed or made later with an old date (back-dated) is caught too. Each difference stays open until Tally agrees with Marg, and is in the daily follow-up for the client&apos;s staff every day till then. It runs by itself when a Marg file comes in, after every Tally pull and every morning. A bill of yesterday or today not in Tally yet is only &quot;waiting&quot; ({m?.graceDays ?? 1} day(s) to enter it).</Hint>
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && <Button size="sm" disabled={busy} onClick={check}><RefreshCw className={`mr-2 h-4 w-4 ${busy ? "animate-spin" : ""}`} />{busy ? "Checking…" : "Check Marg vs Tally now"}</Button>}
          <span className="text-xs text-muted-foreground">Last compared {when(m?.at)}{m?.by ? ` by ${m.by}` : ""} · Marg file {m?.file ? `${m.file.name} (${when(m.file.at)})` : "none yet"} · Tally pulled {when(m?.lastPull)}</span>
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {m?.problem && <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><AlertTriangle className="mr-1.5 inline h-4 w-4" />{m.problem}</p>}
        {m && (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Marg bills" value={m.summary.margBills} sub={m.period ? `${day(m.period.from)} – ${day(m.period.to)}` : undefined} />
            <Stat label="Tally bills" value={m.summary.tallyBills} sub="sales + credit notes" />
            <Stat label="Matched" value={m.summary.matched} tone="good" />
            <Stat label="To correct" value={m.summary.open} tone={m.summary.open ? "bad" : "good"} />
            <Stat label="Back-dated" value={m.summary.backdated} tone={m.summary.backdated ? "warn" : "default"} />
            <Stat label="Waiting" value={m.summary.waiting} sub="still in time" />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={view === "open" ? "default" : "outline"} onClick={() => setView("open")}>To correct ({open.length})</Button>
          <Button size="sm" variant={view === "backdated" ? "default" : "outline"} onClick={() => setView("backdated")}>Back-dated ({open.filter((i) => i.backdated).length})</Button>
          <Button size="sm" variant={view === "waiting" ? "default" : "outline"} onClick={() => setView("waiting")}>Waiting ({m?.waiting.length ?? 0})</Button>
          <Button size="sm" variant={view === "days" ? "default" : "outline"} onClick={() => setView("days")}>Day totals ({m?.days.length ?? 0})</Button>
          <Button size="sm" variant={view === "cleared" ? "default" : "outline"} onClick={() => setView("cleared")}>Corrected ({items.filter((i) => i.status === "cleared").length})</Button>
          <div className="ml-auto"><ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what="Marg vs Tally" /></div>
        </div>
        {view === "waiting" ? (
          <T head={["Bill", "Date", "Party", "Bill value"]} rows={(m?.waiting ?? []).map((r) => [r.no, day(r.date), r.party, inr(r.marg?.value)])} />
        ) : view === "days" ? (
          <>
            <SignNote plus="Marg is more than Tally" minus="Tally is more than Marg" base="Difference = Marg − Tally (sales less credit notes of the day)." />
            <T head={["Date", "Marg bills", "Marg value", "Marg GST", "Tally entries", "Tally value", "Tally GST", "Difference"]} rows={(m?.days ?? []).map((d) => [day(d.date), d.margBills, inr(d.marg.value), inr(d.marg.tax), d.tallyBills, inr(d.tally.value), inr(d.tally.tax), inr(Math.round((d.marg.value - d.tally.value) * 100) / 100)])} />
          </>
        ) : (
          <div className="max-h-[28rem] overflow-auto rounded border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-muted/90"><tr className="text-left"><th className="p-1.5">Bill</th><th className="p-1.5">Date</th><th className="p-1.5">Party</th><th className="p-1.5">Difference</th><th className="p-1.5 text-right">Marg</th><th className="p-1.5 text-right">Tally</th><th className="p-1.5">{view === "cleared" ? "Cleared" : "Open since"}</th></tr></thead>
              <tbody>
                {list.map((i) => (
                  <tr key={i.id} className="border-t align-top">
                    <td className="p-1.5 whitespace-nowrap">{i.no || "–"}{i.kind === "CN" && <Badge variant="outline" className="ml-1">CN</Badge>}</td>
                    <td className="p-1.5 whitespace-nowrap">{day(i.date)}</td>
                    <td className="p-1.5">{i.party}</td>
                    <td className="p-1.5">
                      {i.backdated && <Badge variant="destructive" className="mr-1">Back-dated</Badge>}
                      <b>{TYPE[i.type]}</b>: {i.what.join("; ")}
                      {i.change && <span className="block text-muted-foreground">Marg {i.change.what} this bill after its day ({i.change.note}), seen {day(i.change.seen)}</span>}
                      {view === "cleared" && i.how && <span className="block text-emerald-700">{i.how}</span>}
                    </td>
                    <td className="p-1.5 text-right tabular-nums">{inr(i.marg?.value)}</td>
                    <td className="p-1.5 text-right tabular-nums">{inr(i.tally?.value)}</td>
                    <td className="p-1.5 whitespace-nowrap">{day(view === "cleared" ? i.clearedOn : i.since)}</td>
                  </tr>
                ))}
                {!list.length && <tr><td colSpan={7} className="p-2 text-muted-foreground">{m ? (view === "cleared" ? "Nothing corrected in the last 30 days." : "Nothing: Tally agrees with Marg.") : "Not compared yet: press Check Marg vs Tally now."}</td></tr>}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-muted-foreground">To correct = queries for the client&apos;s staff (Queries to Clear, and the daily follow-up every day until Tally is corrected). Corrected ones stay here 30 days.</p>
      </CardContent>
    </Card>
  );
}

function Marg({ g }: { g: Gst }) {
  const all = g.marg.changes.flatMap((c) => c.changes.map((x) => ({ ...x, seen: c.at })));
  return (
    <Card>
      <CardHeader className="space-y-2"><CardTitle className="text-base">Marg: bills changed after their day</CardTitle><Hint>Each Marg sales book is compared with the one before: bills of earlier dates added, changed or removed. They go on the query list for the client&apos;s staff to correct Tally (and GSTR-1 if already filed).</Hint></CardHeader>
      <CardContent className="text-sm">
        <p className="mb-2">Last Marg file: {g.marg.lastAt ? `${g.marg.name}, ${when(g.marg.lastAt)}` : "none yet"} {g.marg.lastAt && <Badge variant={g.marg.fresh ? "secondary" : "destructive"}>{g.marg.fresh ? "latest" : "not latest"}</Badge>}</p>
        <T head={["Seen", "Bill", "Date", "What", "Taxable before → after"]} rows={all.map((x) => [when(x.seen), x.no, day(x.date), x.what, `${x.before ? inr(x.before.taxable) : "–"} → ${x.after ? inr(x.after.taxable) : "–"}`])} />
      </CardContent>
    </Card>
  );
}

function csv(name: string, head: string[], rows: (string | number)[][]) {
  const q = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const blob = new Blob([[head, ...rows].map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}
