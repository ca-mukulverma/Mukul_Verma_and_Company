/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { RefreshCw, RotateCcw, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { TallyExtensionCard } from "@/components/billing/tally-extension-card";
import { extensionCanSg, sgExtensionVersionNeeded, saveTallyPort, tallyExtensionVersion, tallyPort } from "@/components/billing/tally-extension";
import { DEFAULT_PAYMENTS, PAY_MODES } from "@/lib/sg-desk/clients";
import { RATE_MAP_KEYS } from "@/lib/sg-desk/learner";
import { dmy, inr } from "@/lib/sg-desk/util";
import { attempt, useDesk } from "./use-desk";
import { StockRuleEditor } from "./stock-rule";

export function TallyTab() {
  const desk = useDesk();
  const [ext, setExt] = useState<string | null>(null);
  const [port, setPort] = useState(9000);
  const [companies, setCompanies] = useState<string[]>([]);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [progress, setProgress] = useState("");
  useEffect(() => {
    setPort(tallyPort());
    setExt(tallyExtensionVersion());
    const t = setTimeout(() => setExt(tallyExtensionVersion()), 800);
    return () => clearTimeout(t);
  }, []);
  const info = desk.syncInfo;

  const find = async () => {
    const c = await attempt(() => desk.tallyCompanies());
    if (c) {
      setCompanies(c.map((x) => x.name));
      if (!desk.settings.company && c[0]) await attempt(() => desk.saveSettings({ company: c[0].name }));
      toast.success(`Tally answered: ${c.length} company(ies) open`);
    }
  };
  const read = async () => {
    setProgress("Starting");
    const r = await attempt(() => desk.readEverything(from || null, to || null, setProgress));
    setProgress("");
    if (r?.problem) toast.warning(r.problem, { duration: 30_000 });
    else if (r) toast.success(`Read: ${r.ledgers} ledgers, ${r.items} items, ${r.sales} sales vouchers. Pattern learned.`);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{desk.client.short}&apos;s TallyPrime</CardTitle>
            <CardDescription>
              Work on the PC where TallyPrime runs, in Chrome with the MV Company Tally extension {sgExtensionVersionNeeded()} or later. On this computer:{" "}
              {ext ? `version ${ext}${extensionCanSg(ext) ? "" : " – please update"}` : "not installed"}.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              Tally port
              <Input className="w-24" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} onBlur={() => saveTallyPort(port)} />
              <Button size="sm" variant="outline" onClick={find} disabled={!!progress}>
                Look for companies
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              Company
              {companies.length ? (
                <select className="rounded border bg-background px-2 py-1" value={desk.settings.company} onChange={(e) => attempt(() => desk.saveSettings({ company: e.target.value }), "Company saved")}>
                  {!companies.includes(desk.settings.company) && <option value={desk.settings.company}>{desk.settings.company || "(choose)"}</option>}
                  {companies.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              ) : (
                <b>{desk.settings.company || "(not chosen – press Look for companies)"}</b>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 border-t pt-3">
              Sales from
              <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
              to
              <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
              <span className="text-xs text-muted-foreground">(blank = last {desk.settings.learn_days} days)</span>
            </div>
            <Button onClick={read} disabled={!!progress}>
              <RefreshCw className={`mr-1 h-4 w-4 ${progress ? "animate-spin" : ""}`} /> Read everything from Tally
            </Button>
            {progress && <div className="text-xs text-muted-foreground">{progress} …</div>}
            <p className="text-xs text-muted-foreground">Reading only reads – nothing is changed in Tally.</p>
          </CardContent>
        </Card>
        <TallyExtensionCard />
      </div>

      {info?.at && (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Last read</CardTitle>
            <CardDescription>
              {new Date(info.at).toLocaleString("en-IN")} by {info.by} – {info.company}: {info.groups} groups, {info.ledgers} ledgers, {info.items} items, {info.voucher_types} voucher types;
              sales {dmy(info.from)} to {dmy(info.to)}: {info.sales} sales, {info.receipts} receipts
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {info.note && <div className="text-amber-600">{info.note}</div>}
            {info.problem && <div className="whitespace-pre-line text-red-600">{info.problem}</div>}
            {Object.keys(info.seen_types ?? {}).length > 0 && (
              <div className="text-xs">
                Voucher types Tally sent:{" "}
                {Object.entries(info.seen_types)
                  .map(([k, n]) => `${k} ${n}`)
                  .join(" · ")}
              </div>
            )}
            {(info.problems ?? []).length > 0 && (
              <details className="text-xs">
                <summary>Problems while reading ({info.problems.length})</summary>
                {info.problems.map((p: string, i: number) => (
                  <div key={i}>{p}</div>
                ))}
              </details>
            )}
            {(info.months ?? []).length > 0 && (
              <details className="text-xs">
                <summary>Month by month</summary>
                <table>
                  <tbody>
                    {info.months.map((m: any, i: number) => (
                      <tr key={i}>
                        <td className="pr-3">
                          {dmy(m.from)} – {dmy(m.to)}
                        </td>
                        <td className="pr-3">{m.method}</td>
                        <td className="pr-3">{m.vouchers} sent</td>
                        <td>{m.kept} kept</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
          </CardContent>
        </Card>
      )}

      {desk.profile ? <PatternEditor /> : <p className="text-sm text-muted-foreground">The pattern appears here after the first &apos;Read everything from Tally&apos;.</p>}
    </div>
  );
}

function PatternEditor() {
  const desk = useDesk();
  const [p, setP] = useState<any>(() => structuredClone(desk.profile));
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    setP(structuredClone(desk.profile));
    setDirty(false);
  }, [desk.profile]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- desk.ctx: new Tally data
  const all = useMemo(() => desk.ledgerNames(), [desk, desk.ctx]);
  const set = (path: string[], val: any) => {
    const n = structuredClone(p);
    let o = n;
    for (const k of path.slice(0, -1)) o = o[k] ??= {};
    o[path.at(-1)!] = val;
    setP(n);
    setDirty(true);
  };
  const vts = [...(p.sales_voucher_types ?? []), ...(p.receipt_voucher_types ?? [])];
  const party = desk.client.salesExcel === "party-summary";
  const save = () => attempt(() => desk.saveProfile(p), "Pattern saved");

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
        <div>
          <CardTitle className="text-base">How {desk.client.short} enters sales (learned from Tally – change if needed)</CardTitle>
          <CardDescription>
            Learned from {p.learned_from?.sales ?? 0} sales and {p.learned_from?.receipts ?? 0} receipts
          </CardDescription>
        </div>
        <div className="ml-auto flex gap-2">
          <Button size="sm" disabled={!dirty} onClick={save}>
            <Save className="mr-1 h-4 w-4" /> Save pattern
          </Button>
          <Button size="sm" variant="outline" onClick={() => confirm("Go back to the pattern as learned from Tally? Your changes to it are lost.") && attempt(() => desk.resetProfile(), "Pattern reset")}>
            <RotateCcw className="mr-1 h-4 w-4" /> As learned
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-6 text-sm">
        <datalist id="sg-all-ledgers">
          {all.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <datalist id="sg-vtypes">
          {vts.map((n: string) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        {(["credit", "cash"] as const).map((side) => {
          const s = p[side] ?? {};
          const row = (label: string, path: string[], kind: "text" | "ledger" | "vt" | "bool" = "text") => {
            let o = s;
            for (const k of path.slice(0, -1)) o = o?.[k];
            const val = o?.[path.at(-1)!];
            return (
              <label className="grid grid-cols-[12rem_1fr] items-center gap-2">
                <span className="text-xs text-muted-foreground">{label}</span>
                {kind === "bool" ? (
                  <Checkbox checked={!!val} onCheckedChange={(c) => set([side, ...path], !!c)} />
                ) : (
                  <Input list={kind === "ledger" ? "sg-all-ledgers" : kind === "vt" ? "sg-vtypes" : undefined} className="h-8" value={val ?? ""} onChange={(e) => set([side, ...path], e.target.value)} />
                )}
              </label>
            );
          };
          const rates = Object.keys(s.rate_map ?? {}).sort((a, b) => (a === "default" ? 1 : b === "default" ? -1 : Number(a) - Number(b)));
          return (
            <div key={side} className="space-y-2">
              <h3 className="font-semibold">{side === "credit" ? (party ? "Sales bills (Excel)" : "Credit bills") : party ? "Handwritten bills" : "Cash memos"}</h3>
              {(s.stock_rule || desk.client.stockRule) && <StockRuleEditor rule={s.stock_rule} onChange={(r) => set([side, "stock_rule"], r)} />}
              <div className="grid gap-2 lg:grid-cols-2">
                {row("Voucher type", ["voucher_type"], "vt")}
                <label className="grid grid-cols-[12rem_1fr] items-center gap-2">
                  <span className="text-xs text-muted-foreground">Entered as</span>
                  <select className="h-8 rounded border bg-background px-2" value={s.mode ?? "accounting"} onChange={(e) => set([side, "mode"], e.target.value)}>
                    <option value="accounting">Accounting invoice (a sales ledger per GST rate)</option>
                    <option value="item">Item invoice (stock items)</option>
                  </select>
                </label>
                {row("Narration", ["narration_template"])}
                {row("Round off ledger", ["roundoff_ledger"], "ledger")}
                {row("Bill-wise (bill reference)", ["use_bill_allocation"], "bool")}
                {row("Bill reference type", ["bill_type"])}
                {row("Transport without GST", ["transport_nogst_ledger"], "ledger")}
                {side === "credit" && row("New party ledgers under", ["party_group"])}
                {side === "credit" && row("Customers without GSTIN (no ledger of their own) to", ["unregistered_ledger"], "ledger")}
                {side === "cash" && row("Each customer's own ledger", ["match_party_ledger"], "bool")}
                {side === "cash" && !s.match_party_ledger && row("Party ledger for all memos", ["party_ledger"], "ledger")}
                {side === "cash" && !s.payments?.enabled && row("Cash receipt with each memo", ["post_receipt"], "bool")}
                {side === "cash" && !s.payments?.enabled && s.post_receipt && row("Receipt voucher type", ["receipt", "voucher_type"], "vt")}
                {side === "cash" && !s.payments?.enabled && s.post_receipt && row("Cash ledger", ["receipt", "cash_ledger"], "ledger")}
                {side === "cash" && !s.payments?.enabled && s.post_receipt && row("Receipt narration", ["receipt", "narration_template"])}
                {side === "cash" && !s.payments?.enabled && s.post_receipt && row("Receipt bill reference", ["receipt", "bill_type"])}
              </div>
              {(s.payments || desk.client.payments) && (
                <div className="space-y-2 rounded border p-2">
                  <label className="flex items-center gap-2">
                    <Checkbox checked={!!s.payments?.enabled} onCheckedChange={(c) => set([side, "payments"], { ...structuredClone(DEFAULT_PAYMENTS), ...(s.payments ?? {}), enabled: !!c })} />
                    <span className="font-medium">Payment received: a receipt with each bill</span>
                  </label>
                  <div className="text-xs text-muted-foreground">
                    Each bill says what was received by Cash / UPI / Bank Transfer / Credit Card / Debit Card (any mix). The receipt debits each way&apos;s ledger below and credits the party; what is not received stays due. Nothing received = a credit bill, no receipt.
                  </div>
                  {s.payments?.enabled && (
                    <div className="grid gap-2 lg:grid-cols-2">
                      {row("Receipt voucher type", ["payments", "voucher_type"], "vt")}
                      {PAY_MODES.map((m) => (
                        <div key={m.key}>
                          {row(`${m.label} ledger`, ["payments", "ledgers", m.key], "ledger")}
                          {s.payments.ledgers?.[m.key] && !desk.ctx.ledgers.has(s.payments.ledgers[m.key]) && desk.ctx.ledgers.size > 0 && (
                            <div className="pl-[12.5rem] text-xs text-red-600">&apos;{s.payments.ledgers[m.key]}&apos; is not in Tally: create it there (e.g. under Current Assets), then Read everything from Tally.</div>
                          )}
                        </div>
                      ))}
                      {row("Receipt narration", ["payments", "narration_template"])}
                      {row("Receipt bill reference", ["payments", "bill_type"])}
                    </div>
                  )}
                </div>
              )}
              {s.receipt?.note && side === "cash" && <div className="text-xs text-amber-600">{s.receipt.note}</div>}
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-left text-muted-foreground">
                    <tr>
                      <th className="w-16">GST %</th>
                      {RATE_MAP_KEYS.map((k) => (
                        <th key={k}>{{ sales: "Sales ledger", sales_igst: "Sales (other state)", cgst: "CGST", sgst: "SGST", igst: "IGST", transport: "Transport" }[k]}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rates.map((r) => (
                      <tr key={r}>
                        <td>{r === "default" ? "Other" : `${r}%`}</td>
                        {RATE_MAP_KEYS.map((k) => (
                          <td key={k} className="pr-1">
                            <Input list="sg-all-ledgers" className="h-7 px-1 text-xs" value={s.rate_map[r]?.[k] ?? ""} onChange={(e) => set([side, "rate_map", r, k], e.target.value)} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    const r = prompt("GST rate to add (e.g. 12)");
                    if (r && Number(r) >= 0) set([side, "rate_map", String(Number(r))], { sales: "", sales_igst: "", cgst: "", sgst: "", igst: "", transport: "" });
                  }}
                >
                  + GST rate
                </Button>
              </div>
            </div>
          );
        })}
        {(p.samples ?? []).length > 0 && (
          <details>
            <summary className="cursor-pointer">Examples read from Tally ({p.samples.length})</summary>
            <div className="mt-2 max-h-80 space-y-2 overflow-auto text-xs">
              {p.samples.slice(0, 30).map((v: any, i: number) => (
                <div key={i} className="rounded border p-2">
                  <b>
                    {v.voucher_type} {v.number}
                  </b>{" "}
                  {dmy(v.date)} – {v.party} {v.class ? `(${v.class})` : ""}
                  {(v.ledgers ?? []).map((l: any, j: number) => (
                    <div key={j} className="pl-3">
                      {l.ledger} {inr(l.amount)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
