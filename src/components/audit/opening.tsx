"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import type { OpeningResult } from "@/lib/audit/opening-desk";
import type { Entry } from "@/lib/audit/opening";
import { call, day, inr, sha256Hex, when } from "./api";
import type { Overview } from "./overview";
import { drcr, ShareBar, SignNote } from "./ui";
import { T } from "./workings";

function csv(name: string, head: string[], rows: (string | number)[][]) {
  const q = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const blob = new Blob([[head, ...rows].map((r) => r.map(q).join(",")).join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
}
const lines = (e: Entry) => e.lines.map((l) => `${l.ledger} ${l.amount > 0 ? "Dr" : "Cr"} ${Math.abs(l.amount)}`).join("; ");

// Opening check (docs/AUDIT_DESK.md): last year's books as MVC finalised them in the audit against the client's Tally
// now: the entries the client's staff must add, delete or change so that the closing (= this year's opening) agrees;
// then the finalised trial balance / balance sheet against the client's Tally. Re-checked every day until it agrees.
export function OpeningTab({ code, o }: { code: string; o: Overview }) {
  const [r, setR] = useState<OpeningResult | null | undefined>(undefined);
  const [busy, setBusy] = useState("");
  const [list, setList] = useState<"add" | "remove" | "change">("add");
  const [answer, setAnswer] = useState("");
  const senior = o.who.role === "admin" || o.who.role === "reviewer";
  const load = () => call<{ result: OpeningResult | null }>(code, "opening").then((d) => setR(d?.result ?? null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [code]);

  async function upload(f: File | undefined, what: "audited" | "tb") {
    if (!f) return;
    setBusy("Reading the file…");
    const buf = await f.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const link = await call<{ url: string; contentType: string }>(code, "opening", "POST", { action: "upload", what, sha256, size: f.size, name: f.name });
    if (!link) return setBusy("");
    setBusy("Uploading…");
    const put = await fetch(link.url, { method: "PUT", headers: { "Content-Type": link.contentType }, body: buf }).catch(() => null);
    if (!put?.ok) { setBusy(""); return toast.error("Upload failed – try again"); }
    setBusy(what === "audited" ? "Comparing every entry of the year (up to a minute)…" : "Comparing with the client's Tally…");
    const res = what === "audited"
      ? await call<{ company: string; sameName: boolean; counts: OpeningResult["counts"] }>(code, "opening", "POST", { action: "load", sha256, name: f.name })
      : await call<{ rows: number; matched: number; differ: number }>(code, "opening", "POST", { action: "tb", sha256, name: f.name });
    setBusy("");
    if (!res) return;
    if ("counts" in res) {
      if (!res.sameName) toast.warning(`The finalised company is "${res.company}", not "${o.settings.tallyCompany}": fine if it is the same client's finalised copy.`);
      toast.success(`Compared: ${res.counts.add} to add, ${res.counts.remove} to delete, ${res.counts.change} to change; ${res.counts.ledgers} ledger(s) differ`);
    } else toast.success(`Read ${res.rows} rows: ${res.matched} agree, ${res.differ} differ`);
    load();
  }
  async function recheck() {
    setBusy("Comparing with the client's Tally as pulled now…");
    const res = await call<{ counts: OpeningResult["counts"] }>(code, "opening", "POST", { action: "check" });
    setBusy("");
    if (res) { toast.success(`${res.counts.add} to add, ${res.counts.remove} to delete, ${res.counts.change} to change; ${res.counts.ledgers} ledger(s) differ`); load(); }
  }
  async function claudeDownload() {
    const f = await call<{ name: string; text: string; prompt: string }>(code, "opening", "GET", undefined, { claude: "1" });
    if (!f) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([f.text], { type: "text/plain" }));
    a.download = f.name;
    a.click();
    await navigator.clipboard.writeText(f.prompt).catch(() => null);
    toast.success("File downloaded and the prompt copied: give both to Claude");
  }
  async function saveAnswer() {
    const res = await call(code, "opening", "POST", { action: "claude", text: answer });
    if (res) { toast.success("Claude's answer kept with the opening check"); setAnswer(""); load(); }
  }

  if (r === undefined) return <Skeleton className="h-64" />;
  const has = !!r?.counts;
  const entries = !r ? [] : list === "add" ? r.add : list === "remove" ? r.remove : [];
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 1 – finalised data against the client&apos;s Tally</CardTitle>
          <CardDescription>
            At MVC&apos;s office: restore the finalised backup in Tally, open the company and run{" "}
            <code>MVCAuditAgent.exe export &quot;Company name&quot; -from 2025-04-01</code>. Load the file it saves here. Every entry of the year is compared with the
            client&apos;s Tally (as the agent pulls it), and the closing of each ledger. The client&apos;s staff then make the entries; the desk re-checks every day and on
            Re-check until everything agrees.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {senior && <label className="block space-y-1"><span className="text-xs text-muted-foreground">Finalised data (.json.gz from MVCAuditAgent.exe export)</span><input type="file" accept=".gz" disabled={!!busy} onChange={(e) => upload(e.target.files?.[0], "audited")} /></label>}
          {busy && <p className="text-muted-foreground">{busy}</p>}
          {has && r && (
            <>
              <p>
                Finalised data: <b>{r.audited.company}</b> ({r.audited.name}, {r.audited.vouchers.toLocaleString("en-IN")} entries, loaded {when(r.audited.at)}). Year {day(r.from)} – {day(r.to)}.
                Checked {when(r.at)} by {r.by}.
              </p>
              <div className="flex flex-wrap gap-2">
                <span className="rounded border px-2 py-1">Agree: {r.counts.same.toLocaleString("en-IN")}</span>
                <span className="rounded border px-2 py-1">To add: <b>{r.counts.add}</b></span>
                <span className="rounded border px-2 py-1">To delete: <b>{r.counts.remove}</b></span>
                <span className="rounded border px-2 py-1">To change: <b>{r.counts.change}</b></span>
                <span className={`rounded border px-2 py-1 ${r.counts.ledgers ? "text-destructive" : "text-green-700"}`}>Ledgers that differ: <b>{r.counts.ledgers}</b></span>
                {o.who.role !== "viewer" && <Button size="sm" variant="outline" disabled={!!busy} onClick={recheck}><RefreshCw className="mr-2 h-4 w-4" />Re-check now</Button>}
              </div>
              {!r.counts.add && !r.counts.remove && !r.counts.change && !r.counts.ledgers && <p className="text-green-700">Everything agrees: the client&apos;s closing on {day(r.to)} is the audited one.</p>}
              {r.history.length > 1 && <p className="text-xs text-muted-foreground">Progress: {r.history.slice(0, 6).map((h) => `${when(h.at)}: ${h.ledgers} ledger(s)`).join(" · ")}</p>}
            </>
          )}
        </CardContent>
      </Card>

      {has && r && (
        <>
          <Card>
            <CardHeader><CardTitle className="text-base">Ledgers whose closing differs on {day(r.to)}</CardTitle><CardDescription>Balance-sheet ledgers: the closing (these go on the visit list and close by themselves when they agree). Income / expense ledgers: the year&apos;s total.</CardDescription></CardHeader>
            <CardContent className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => csv(`${code}-opening-ledgers.csv`, ["Ledger", "Group", "Audited", "Client's Tally", "Difference", "Note"], r.ledgers.map((l) => [l.ledger, l.group, l.audited, l.live, l.difference, (l.yearTotal ? "year total" : "closing") + (l.only ? `; only in ${l.only}` : "")]))}><Download className="mr-2 h-4 w-4" />CSV</Button>
                <ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Opening differences" size="xs" doc={() => ({ title: "Opening balances: ledgers that differ from the audited closing", subtitle: `${o.settings.name} · ${day(r.to)}`, sections: [{ note: "Difference = client's Tally − audited.", head: ["Ledger", "Group", "Audited", "Client's Tally", "Difference", "Note"], rows: r.ledgers.map((l) => [l.ledger, l.group, drcr(l.audited), drcr(l.live), inr(l.difference), (l.yearTotal ? "year total" : "closing") + (l.only === "audited" ? "; not in client's Tally" : l.only === "live" ? "; not in audited" : "")]) }] })} />
              </div>
              <SignNote base="Balances Dr / Cr as in Tally. Difference = client's Tally − audited." plus="the client's Tally shows more debit (or less credit) than the audited figure" minus="the client's Tally shows less debit (or more credit) than the audited figure" />
              <T head={["Ledger", "Group", "Audited", "Client's Tally", "Difference", ""]} rows={r.ledgers.map((l) => [l.ledger, l.group, drcr(l.audited), drcr(l.live), inr(l.difference), (l.yearTotal ? "year total" : "") + (l.only === "audited" ? " not in client's Tally" : l.only === "live" ? " not in audited" : "")])} />
              {(r.masters.create.length > 0 || r.masters.move.length > 0) && (
                <div className="text-sm">
                  {r.masters.create.length > 0 && <p><b>Create in the client&apos;s Tally first:</b> {r.masters.create.slice(0, 40).map((x) => `${x.ledger} (under ${x.group})`).join("; ")}{r.masters.create.length > 40 ? " …" : ""}</p>}
                  {r.masters.move.length > 0 && <p><b>Move to the audited group:</b> {r.masters.move.slice(0, 40).map((x) => `${x.ledger}: ${x.from} → ${x.to}`).join("; ")}</p>}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Entries for the client&apos;s staff</CardTitle><CardDescription>Download the list and hand it over (or mail it); the agent brings their corrections and the counts come down.</CardDescription></CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant={list === "add" ? "default" : "outline"} onClick={() => setList("add")}>To add ({r.counts.add})</Button>
                <Button size="sm" variant={list === "remove" ? "default" : "outline"} onClick={() => setList("remove")}>To delete ({r.counts.remove})</Button>
                <Button size="sm" variant={list === "change" ? "default" : "outline"} onClick={() => setList("change")}>To change ({r.counts.change})</Button>
                <Button size="sm" variant="ghost" onClick={() => csv(`${code}-opening-entries.csv`, ["Do", "Date", "Type", "No.", "Party", "Lines (Dr +)", "What to change", "Narration"], [
                  ...r.add.map((e) => ["Add", e.date, e.type, e.number, e.party ?? "", lines(e), "", e.narration ?? ""]),
                  ...r.remove.map((e) => ["Delete", e.date, e.type, e.number, e.party ?? "", lines(e), "", e.narration ?? ""]),
                  ...r.change.map((c) => ["Change", c.audited.date, c.audited.type, c.audited.number, c.audited.party ?? "", lines(c.audited), c.what.join("; "), c.audited.narration ?? ""]),
                ])}><Download className="mr-2 h-4 w-4" />All entries (CSV)</Button>
                <ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Opening entries" size="xs" doc={() => ({ title: "Entries to pass for the opening balances", subtitle: `${o.settings.name} · year ${day(r.from)} – ${day(r.to)}`, sections: [
                  { title: `To add (${r.add.length})`, head: ["Date", "Type", "No.", "Party", "Lines", "Narration"], rows: r.add.map((e) => [day(e.date), e.type, e.number, e.party ?? "", lines(e), e.narration ?? ""]) },
                  { title: `To delete (${r.remove.length})`, head: ["Date", "Type", "No.", "Party", "Lines", "Narration"], rows: r.remove.map((e) => [day(e.date), e.type, e.number, e.party ?? "", lines(e), e.narration ?? ""]) },
                  { title: `To change (${r.change.length})`, head: ["Date", "Type", "No.", "What to change (client's → audited)"], rows: r.change.map((c) => [day(c.audited.date), c.audited.type, c.audited.number, c.what.join("; ")]) },
                ] })} />
              </div>
              {list === "change"
                ? <T head={["Date", "Type", "No.", "What to change (client's → audited)"]} rows={r.change.map((c) => [day(c.audited.date), c.audited.type, c.audited.number, c.what.join("; ")])} />
                : <T head={["Date", "Type", "No.", "Lines", "Narration"]} rows={entries.map((e) => [day(e.date), e.type, e.number, lines(e), e.narration ?? ""])} />}
              {(r.counts.add > r.add.length || r.counts.remove > r.remove.length) && <p className="text-amber-600">Very many entries: the lists show the first 3,000 each.</p>}
            </CardContent>
          </Card>
        </>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Step 2 – finalised trial balance / balance sheet against the client&apos;s Tally</CardTitle>
          <CardDescription>After the client&apos;s staff made the entries: load the finalised trial balance or balance sheet (Excel, ledger-wise or group-wise). Each row is compared with the client&apos;s Tally on {day(r?.to ?? null)}; ledgers with a balance that the sheet does not show come at the end.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {senior && <input type="file" accept=".xlsx,.xls,.csv" disabled={!!busy} onChange={(e) => upload(e.target.files?.[0], "tb")} />}
          {r?.tb && (
            <>
              <p>{r.tb.name}: {r.tb.rows} rows, <span className="text-green-700">{r.tb.matched} agree</span>, <span className={r.tb.diffs.length ? "text-destructive" : ""}>{r.tb.diffs.length} differ</span> · {when(r.tb.at)} by {r.tb.by}</p>
              <SignNote base="Difference = client's Tally − sheet." plus="Tally shows more debit (or less credit) than the finalised sheet" minus="Tally shows less debit (or more credit) than the finalised sheet" />
              <T head={["Row", "Is a", "Sheet", "Client's Tally", "Difference"]} rows={r.tb.diffs.map((d) => [d.name, d.kind === "unknown" ? "not found in Tally" : d.kind, inr(d.sheet), drcr(d.tally), inr(d.difference)])} />
            </>
          )}
        </CardContent>
      </Card>

      {has && (
        <Card>
          <CardHeader><CardTitle className="text-base">Claude: the entries in plain words</CardTitle><CardDescription>Download the file (the prompt is copied too) and give both to Claude: it groups the differences into the entries to pass, explains what still differs, and writes it in Hinglish for the client&apos;s staff. Paste its answer back to keep it here. No data goes to Claude by itself.</CardDescription></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <Button size="sm" variant="outline" onClick={claudeDownload}><Copy className="mr-2 h-4 w-4" />File + prompt for Claude</Button>
            {o.who.role !== "viewer" && (
              <>
                <Textarea rows={4} placeholder="Paste Claude's answer here" value={answer} onChange={(e) => setAnswer(e.target.value)} />
                <Button size="sm" disabled={answer.trim().length < 2} onClick={saveAnswer}>Keep Claude&apos;s answer</Button>
              </>
            )}
            {r?.claude && <div className="rounded border p-2"><p className="text-xs text-muted-foreground">Claude&apos;s answer, kept {when(r.claude.at)} by {r.claude.by}:</p><pre className="whitespace-pre-wrap text-xs">{r.claude.text}</pre></div>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
