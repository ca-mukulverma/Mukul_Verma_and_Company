"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { AuditSettings } from "@/lib/audit/types";
import { call, sha256Hex, todayIst } from "./api";
import type { Overview } from "./overview";

const NUMBERS: [keyof AuditSettings, string][] = [
  ["cashLimit", "Cash payment limit, 40A(3) (₹)"],
  ["cashReceiptLimit", "Cash receipt limit, 269ST (₹)"],
  ["brsAgeDays", "BRS item old after (days)"],
  ["suspenseAgeDays", "Suspense entry old after (days)"],
  ["entryDelayDays", "Bank entry late after (days)"],
  ["bankPairDays", "Statement vs Tally date gap allowed (days)"],
  ["stuckDays", "Not done this long → 15-day report (days)"],
  ["bigChange", "Ledger change worth showing (₹)"],
  ["rcmRate", "RCM rate on transport (%)"],
  ["margGraceDays", "Marg bill to be in Tally within (days after the bill)"],
];

// Client settings (Admin edits; others read) and the Claude ledger review (file exchange, no API: plan section G).
export function SettingsTab({ code, o, reload }: { code: string; o: Overview; reload: () => void }) {
  const admin = o.who.role === "admin";
  const [s, setS] = useState<AuditSettings>(o.settings);
  const [contacts, setContacts] = useState(o.settings.contacts.map((c) => [c.name, c.phone ?? "", c.email ?? "", c.for ?? ""].join(" | ")).join("\n"));
  const [snapDate, setSnapDate] = useState(todayIst());
  const set = <K extends keyof AuditSettings>(k: K, v: AuditSettings[K]) => setS({ ...s, [k]: v });
  const lines = (v: string) => v.split("\n").map((x) => x.trim()).filter(Boolean);

  async function save() {
    const body: Partial<AuditSettings> = {
      ...s,
      // name | phone | email | for (an older 3-part line: name | phone | for)
      contacts: lines(contacts).map((l) => {
        const p = l.split("|").map((x) => x.trim());
        const email = p.find((x) => /@/.test(x));
        const rest = p.filter((x) => x !== email);
        return { name: rest[0], phone: rest[1] || undefined, email: email || undefined, for: rest[2] || undefined };
      }),
    };
    delete body.staff; delete body.former; delete body.reviewer; // changed through allotment and handover only
    const r = await call<{ settings: AuditSettings }>(code, "settings", "PUT", body);
    if (r) { setS(r.settings); toast.success("Saved"); reload(); }
  }
  async function snapshot() {
    const r = await call<{ ledgers: number }>(code, "snapshot", "POST", { date: snapDate });
    if (r) toast.success(`Kept the balances of ${r.ledgers} ledgers on ${snapDate}; the next checks compare with it`);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-base">Client</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Name</span><Input disabled={!admin} value={s.name} onChange={(e) => set("name", e.target.value)} /></label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Company name exactly as in Tally</span><Input disabled={!admin} value={s.tallyCompany} onChange={(e) => set("tallyCompany", e.target.value)} /></label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Audit from: queries are raised and shown only for vouchers / bills dated from this day (the books before it were taken only to learn the software). Points of earlier dates stay stored but unseen; move the day back to see them.</span>
            <Input type="date" disabled={!admin} value={s.auditFrom ?? "2026-04-01"} onChange={(e) => e.target.value && set("auditFrom", e.target.value)} />
          </label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">GSTIN</span><Input disabled={!admin} value={s.gstin} onChange={(e) => set("gstin", e.target.value.toUpperCase())} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1"><span className="text-xs text-muted-foreground">Kind</span>
              <select disabled={!admin} className="w-full rounded border bg-background px-2 py-2" value={s.kind} onChange={(e) => set("kind", e.target.value as AuditSettings["kind"])}>
                <option value="proprietorship">Proprietorship</option><option value="company">Company</option><option value="firm">Firm</option><option value="other">Other</option>
              </select>
            </label>
            <label className="space-y-1"><span className="text-xs text-muted-foreground">Software</span>
              <select disabled={!admin} className="w-full rounded border bg-background px-2 py-2" value={s.software} onChange={(e) => set("software", e.target.value as AuditSettings["software"])}>
                <option value="tally">Tally</option><option value="tally+marg">Tally + Marg</option>
              </select>
            </label>
          </div>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Other company in the group (code, for checks between the two)</span><Input disabled={!admin} value={s.partner ?? ""} onChange={(e) => set("partner", e.target.value.toUpperCase() || undefined)} /></label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Shared documents folder, as the client&apos;s PCs see it (their staff put bank statements, Marg files … here every day)</span>
            <Input disabled={!admin} placeholder={"\\\\ACCOUNTS-PC\\MVC Audit\\" + s.name} value={s.sharedFolder ?? ""} onChange={(e) => set("sharedFolder", e.target.value)} />
          </label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Client&apos;s accounts team (name | phone | email | for), one per line. Mail from &quot;Audit-CA Mukul Verma&quot; goes to those with an email, WhatsApp to those with a phone; only when MVC staff press Send.</span><Textarea disabled={!admin} rows={3} value={contacts} onChange={(e) => setContacts(e.target.value)} /></label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-base">Checks</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="grid grid-cols-2 gap-2">
            {Object.keys(s.checks).map((k) => (
              <label key={k} className="flex items-center gap-2"><Switch disabled={!admin} checked={s.checks[k] !== false} onCheckedChange={(v) => set("checks", { ...s.checks, [k]: v })} />{o.areas.find((a) => a.id === k)?.name ?? k}</label>
            ))}
          </div>
          {NUMBERS.map(([k, label]) => (
            <label key={k} className="flex items-center justify-between gap-2"><span>{label}</span><Input disabled={!admin} type="number" className="w-32" value={String(s[k] ?? "")} onChange={(e) => set(k, Number(e.target.value) as never)} /></label>
          ))}
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Transport ledgers (RCM / 194C), one per line</span><Textarea disabled={!admin} rows={2} value={s.transportLedgers.join("\n")} onChange={(e) => set("transportLedgers", lines(e.target.value))} /></label>
          <label className="block space-y-1"><span className="text-xs text-muted-foreground">Transporters with PAN + 194C(6) declaration on file, one per line</span><Textarea disabled={!admin} rows={2} value={s.declarations.join("\n")} onChange={(e) => set("declarations", lines(e.target.value))} /></label>
          {admin && <Button onClick={save}>Save settings</Button>}
        </CardContent>
      </Card>

      {o.who.role !== "staff" && o.who.role !== "viewer" && (
        <Card>
          <CardHeader><CardTitle className="text-base">Ledger snapshot</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2 text-sm">
            <p className="w-full text-muted-foreground">Keeps every ledger&apos;s name, group and balance on an audit date; the next audit shows what changed since (new ledgers, ledgers moved to another group or deleted, big changes). The checks keep one by themselves when the last is over a month old; keep one here for any other date. New ledgers are also listed, as they come, on the New Ledgers tab.</p>
            <Input type="date" className="w-auto" value={snapDate} onChange={(e) => setSnapDate(e.target.value)} />
            <Button variant="outline" onClick={snapshot}>Keep snapshot</Button>
          </CardContent>
        </Card>
      )}

      <MaterialityCard code={code} admin={admin} />
      <RcmCard code={code} admin={admin} initial={o.settings.rcmLedgers ?? []} />
      <ClaudeReview code={code} canWrite={o.who.role !== "viewer"} />
      {admin && <LoadExport code={code} reload={reload} />}
    </div>
  );
}

function ClaudeReview({ code, canWrite }: { code: string; canWrite: boolean }) {
  const [date, setDate] = useState(todayIst());
  const [prompt, setPrompt] = useState<string | null>(null);
  const [answer, setAnswer] = useState("");

  async function download() {
    const r = await call<{ prompt: string; file: unknown; fileName: string }>(code, "claude", "GET", undefined, { date });
    if (!r) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(r.file, null, 1)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = r.fileName; a.click();
    URL.revokeObjectURL(url);
    setPrompt(r.prompt);
  }
  async function send() {
    const r = await call<{ opened: number; notes: string[] }>(code, "claude", "POST", { text: answer });
    if (r) { toast.success(`${r.opened} new point(s) on the visit list`); setAnswer(""); }
  }
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Ledger review with Claude</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">1. Download the ledger file. 2. Give it to Claude with the prompt. 3. Paste Claude&apos;s answer here: each point goes on the visit list.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Input type="date" className="w-auto" value={date} onChange={(e) => setDate(e.target.value)} />
          <Button variant="outline" onClick={download}><Download className="mr-2 h-4 w-4" />Ledger file</Button>
          {prompt && <Button variant="ghost" onClick={() => { navigator.clipboard.writeText(prompt); toast.success("Prompt copied"); }}>Copy prompt</Button>}
        </div>
        {canWrite && (
          <>
            <Textarea rows={5} placeholder="Paste Claude's answer (JSON)" value={answer} onChange={(e) => setAnswer(e.target.value)} />
            <label className="block text-xs text-muted-foreground">or choose the answer file <input type="file" accept=".json,.txt" className="mt-1 block" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setAnswer(await f.text()); }} /></label>
            <Button disabled={answer.length < 2} onClick={send}>Add Claude&apos;s points</Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// Testing on a copy (plan L-2): Admin loads a file made by `MVCAuditAgent.exe export` on a PC with the client's
// Tally backup restored. It goes in exactly as the agent would have sent it.
function LoadExport({ code, reload }: { code: string; reload: () => void }) {
  const [busy, setBusy] = useState("");
  async function load(f: File | undefined) {
    if (!f) return;
    if (!confirm(`Load ${f.name} as this client's books? Use it for testing on a copy, before the agent is installed.`)) return;
    setBusy("Reading the file…");
    const buf = await f.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const link = await call<{ url: string; contentType: string }>(code, "import", "POST", { sha256, size: f.size });
    if (!link) return setBusy("");
    setBusy("Uploading…");
    const put = await fetch(link.url, { method: "PUT", headers: { "Content-Type": link.contentType }, body: buf }).catch(() => null);
    if (!put?.ok) { setBusy(""); return toast.error("Upload failed – try again"); }
    setBusy("Storing the books (can take a minute)…");
    const r = await call<{ vouchers: number; ledgers: number; unreadable: number }>(code, "import", "POST", { sha256, size: f.size, go: true });
    setBusy("");
    if (r) { toast.success(`Loaded ${r.ledgers} ledgers and ${r.vouchers} vouchers${r.unreadable ? ` (${r.unreadable} not readable)` : ""}. Run the checks on the Overview.`); reload(); }
  }
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Load a Tally export (testing)</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">On a PC with the client&apos;s Tally backup open, run <code>MVCAuditAgent.exe export</code>. It saves one file per company on the Desktop. Choose it here.</p>
        <input type="file" accept=".gz" disabled={!!busy} onChange={(e) => load(e.target.files?.[0])} />
        {busy && <p className="text-muted-foreground">{busy}</p>}
      </CardContent>
    </Card>
  );
}

interface Mat { basis: string; turnover: number; overall: number; performance: number; trivial: number; areas: { id: string; name: string; suggested: number; set: number | null; used: number }[] }

// Materiality: suggested from the books (0.5% of turnover; working level 75%; a single entry 5%), Admin can set any area.
function MaterialityCard({ code, admin }: { code: string; admin: boolean }) {
  const [m, setM] = useState<Mat | null | undefined>(undefined);
  const [set, setSet] = useState<Record<string, string>>({});
  useEffect(() => {
    call<{ materiality: Mat | null }>(code, "settings").then((d) => {
      setM(d?.materiality ?? null);
      setSet(Object.fromEntries((d?.materiality?.areas ?? []).filter((a) => a.set !== null).map((a) => [a.id, String(a.set)])));
    });
  }, [code]);
  async function save() {
    const materiality = Object.fromEntries(Object.entries(set).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)]));
    const r = await call(code, "settings", "PUT", { materiality });
    if (r) toast.success("Materiality saved: blank areas follow the books");
  }
  const f = (n: number) => "₹" + n.toLocaleString("en-IN");
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Materiality</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        {m === undefined ? <p className="text-muted-foreground">Working it out from the books…</p> : !m ? <p className="text-muted-foreground">No books from Tally yet.</p> : (
          <>
            <p className="text-muted-foreground">Turnover {f(m.turnover)} ({m.basis}) → overall {f(m.overall)}, working level {f(m.performance)}, a single entry {f(m.trivial)}. Leave an area blank to follow the books.</p>
            {m.areas.map((a) => (
              <label key={a.id} className="flex items-center justify-between gap-2">
                <span>{a.name}<span className="block text-xs text-muted-foreground">from the books {f(a.suggested)}</span></span>
                <Input disabled={!admin} type="number" className="w-32" placeholder={String(a.suggested)} value={set[a.id] ?? ""} onChange={(e) => setSet({ ...set, [a.id]: e.target.value })} />
              </label>
            ))}
            {admin && <Button onClick={save}>Save materiality</Button>}
          </>
        )}
      </CardContent>
    </Card>
  );
}

type RcmL = NonNullable<AuditSettings["rcmLedgers"]>[number];

// RCM ledgers: which expense ledgers carry RCM and at what rate (transport 5%, rent / advocate 18%).
function RcmCard({ code, admin, initial }: { code: string; admin: boolean; initial: RcmL[] }) {
  const [rows, setRows] = useState<RcmL[]>(initial);
  const put = (i: number, r: Partial<RcmL>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...r } : x)));
  async function save() {
    const r = await call(code, "settings", "PUT", { rcmLedgers: rows.filter((x) => x.ledger.trim()) });
    if (r) toast.success("RCM ledgers saved");
  }
  return (
    <Card>
      <CardHeader><CardTitle className="text-base">RCM ledgers</CardTitle></CardHeader>
      <CardContent className="space-y-2 text-sm">
        <p className="text-muted-foreground">Transport: RCM unless the transporter&apos;s bill is in 2B. Rent: when the landlord has no GSTIN. Advocate: always. The GST tab can fill these in from the books.</p>
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap gap-2">
            <Input disabled={!admin} className="min-w-48 flex-1" placeholder="Ledger name as in Tally" value={r.ledger} onChange={(e) => put(i, { ledger: e.target.value })} />
            <select disabled={!admin} className="rounded border bg-background px-2" value={r.kind} onChange={(e) => put(i, { kind: e.target.value as RcmL["kind"], rate: e.target.value === "transport" ? 5 : 18 })}>
              <option value="transport">Transport (GTA)</option><option value="rent">Rent</option><option value="advocate">Advocate / legal</option><option value="security">Security</option><option value="other">Other</option>
            </select>
            <Input disabled={!admin} type="number" className="w-20" value={r.rate} onChange={(e) => put(i, { rate: Number(e.target.value) })} />
            {admin && <Button variant="ghost" size="sm" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Remove</Button>}
          </div>
        ))}
        {admin && <div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => setRows([...rows, { ledger: "", kind: "transport", rate: 5 }])}>Add a ledger</Button><Button size="sm" onClick={save}>Save RCM ledgers</Button></div>}
      </CardContent>
    </Card>
  );
}
