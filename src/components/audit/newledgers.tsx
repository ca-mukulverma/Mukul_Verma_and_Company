"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { Mark, NewLedgerRow } from "@/lib/audit/newledgers";
import { call, day, when } from "./api";
import type { Overview } from "./overview";
import { drcr, Hint, ShareBar, Stat } from "./ui";

const TDS = ["", "no", "194C", "194J", "194I", "194H", "194A", "194Q", "192", "other"];
const markName: Record<string, string> = { yes: "Applies", no: "Does not apply", check: "To check", "": "Not marked" };

// New Ledgers (docs/AUDIT_DESK.md): ledgers created in the client's Tally since the desk began watching. For each,
// staff mark whether GST, RCM and TDS apply; the hints come from the name and group, the decision is theirs.
export function NewLedgersTab({ code, o }: { code: string; o: Overview }) {
  const [rows, setRows] = useState<NewLedgerRow[] | null>(null);
  const [since, setSince] = useState<string | null>(null);
  const [show, setShow] = useState<"todo" | "all">("todo");
  const [q, setQ] = useState("");
  const canWrite = o.who.role !== "viewer";
  const load = useCallback(() => call<{ rows: NewLedgerRow[]; since: string | null }>(code, "ledgers-new").then((d) => { setRows(d?.rows ?? []); setSince(d?.since ?? null); }), [code]);
  useEffect(() => { load(); }, [load]);

  async function save(r: NewLedgerRow, patch: Partial<Pick<NewLedgerRow, "gst" | "rcm" | "tds" | "note">>) {
    setRows((cur) => cur?.map((x) => (x.name === r.name ? { ...x, ...patch } : x)) ?? null);
    const ok = await call(code, "ledgers-new", "PUT", { name: r.name, ...patch });
    if (!ok) load();
  }

  if (!rows) return <Skeleton className="h-64" />;
  const done = (r: NewLedgerRow) => !!r.gst && !!r.rcm && !!r.tds;
  const list = rows.filter((r) => (show === "all" || !done(r)) && (!q || r.name.toLowerCase().includes(q.toLowerCase()) || r.group.toLowerCase().includes(q.toLowerCase())));
  const doc = () => ({
    title: "New ledgers created in Tally",
    subtitle: `${o.settings.name} · since ${day(since)}`,
    sections: [{ head: ["Ledger", "Group", "GSTIN", "PAN", "Closing", "First seen", "GST", "RCM", "TDS", "Note"], rows: list.map((r) => [r.name, r.group, r.gstin, r.pan, drcr(r.closing), day(r.first), markName[r.gst ?? ""], markName[r.rcm ?? ""], r.tds || "Not marked", r.note ?? ""]) }],
  });
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="New ledgers" value={rows.length} sub={since ? `since ${day(since)}` : "watching starts with the next pull"} />
        <Stat label="To decide" value={rows.filter((r) => !done(r)).length} tone={rows.some((r) => !done(r)) ? "warn" : "good"} sub="GST, RCM or TDS not marked yet" />
        <Stat label="Decided" value={rows.filter(done).length} tone="good" />
      </div>
      <Card>
        <CardHeader className="space-y-2">
          <CardTitle className="text-base">Ledgers created in Tally</CardTitle>
          <Hint>
            A ledger is new when it was not in Tally when the desk began watching (or in the last ledger snapshot). Mark for each whether GST, RCM and TDS apply; the grey line under the name is only a suggestion from its name and group. Closing balance in Dr / Cr as in Tally.
          </Hint>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant={show === "todo" ? "default" : "outline"} onClick={() => setShow("todo")}>To decide ({rows.filter((r) => !done(r)).length})</Button>
            <Button size="sm" variant={show === "all" ? "default" : "outline"} onClick={() => setShow("all")}>All ({rows.length})</Button>
            <Input className="h-8 w-48" placeholder="Search ledger / group" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="ml-auto"><ShareBar code={code} doc={doc} contacts={o.settings.contacts} canSend={canWrite} what="New ledgers" /></div>
          </div>
        </CardHeader>
        <CardContent>
          {!list.length ? <p className="text-sm text-muted-foreground">{rows.length ? "Every new ledger is decided." : "No new ledger since the desk began watching."}</p> : (
            <div className="max-h-[36rem] overflow-auto rounded border">
              <table className="w-full text-xs">
                <thead className="sticky top-0 z-10 bg-muted/90 backdrop-blur"><tr className="text-left"><th className="p-2">Ledger</th><th className="p-2">Group</th><th className="p-2 text-right">Closing</th><th className="p-2">GST</th><th className="p-2">RCM</th><th className="p-2">TDS</th><th className="p-2">Note</th></tr></thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.name} className="border-t align-top hover:bg-muted/30">
                      <td className="max-w-[16rem] p-2">
                        <span className="font-medium">{r.name}</span> {r.gone && <Badge variant="destructive" className="ml-1">not in Tally now</Badge>}
                        <span className="block text-muted-foreground">first seen {when(r.first)}{r.gstin ? ` · ${r.gstin}` : r.pan ? ` · PAN ${r.pan}` : ""}</span>
                        {(r.hint.gst || r.hint.rcm || r.hint.tds) && <span className="mt-0.5 block text-[11px] text-muted-foreground/80">{[r.hint.gst, r.hint.rcm, r.hint.tds && `TDS ${r.hint.tds}`].filter(Boolean).join(" · ")}</span>}
                      </td>
                      <td className="p-2">{r.group}<span className="block text-muted-foreground">{r.primary}</span></td>
                      <td className="whitespace-nowrap p-2 text-right tabular-nums">{drcr(r.closing)}</td>
                      <td className="p-2"><Pick value={r.gst ?? ""} disabled={!canWrite} onChange={(v) => save(r, { gst: v })} /></td>
                      <td className="p-2"><Pick value={r.rcm ?? ""} disabled={!canWrite} onChange={(v) => save(r, { rcm: v })} /></td>
                      <td className="p-2">
                        <select disabled={!canWrite} className="rounded border bg-background px-1.5 py-1" value={r.tds ?? ""} onChange={(e) => save(r, { tds: e.target.value })}>
                          {TDS.map((t) => <option key={t} value={t}>{t === "" ? "Not marked" : t === "no" ? "No TDS" : t === "other" ? "Other" : t}</option>)}
                        </select>
                      </td>
                      <td className="p-2"><Input disabled={!canWrite} className="h-7 w-40 text-xs" defaultValue={r.note ?? ""} onBlur={(e) => e.target.value !== (r.note ?? "") && save(r, { note: e.target.value }).then(() => toast.success("Saved"))} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function Pick({ value, onChange, disabled }: { value: Mark; onChange: (v: Mark) => void; disabled?: boolean }) {
  return (
    <select disabled={disabled} className={`rounded border px-1.5 py-1 ${value === "yes" ? "border-emerald-300 bg-emerald-50 text-emerald-800" : value === "no" ? "bg-muted" : value === "check" ? "border-amber-300 bg-amber-50 text-amber-800" : "bg-background"}`} value={value} onChange={(e) => onChange(e.target.value as Mark)}>
      <option value="">Not marked</option><option value="yes">Applies</option><option value="no">Does not apply</option><option value="check">To check</option>
    </select>
  );
}
