"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { AlertTriangle, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AuditAllotment } from "@/components/audit/allotment";
import { when } from "@/components/audit/api";

interface Row {
  code: string;
  name: string;
  kind?: string;
  staff: string | null;
  level: string;
  open: number;
  high: number;
  awaiting: number;
  lastPull: string | null;
  agentSeen: string | null;
  today?: { vouchers: number; pulls: number; last: string | null };
}

// Internal Audit: internal-audit clients (docs/AUDIT_DESK.md). Only MVC staff see it; the client sees nothing here.
export default function AuditPage() {
  const [data, setData] = useState<{ clients: Row[]; notSetUp: { code: string; name: string }[]; admin: boolean } | null>(null);
  const load = useCallback(() => {
    fetch("/api/audit")
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok) toast.error(d.error ?? "Could not load");
        setData(r.ok ? d : { clients: [], notSetUp: [], admin: false });
      })
      .catch(() => setData({ clients: [], notSetUp: [], admin: false }));
  }, []);
  useEffect(load, [load]);

  async function setUp(code: string) {
    const r = await fetch("/api/audit", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return toast.error(d.error ?? "Not set up");
    toast.success("Set up – check its settings, then allot staff below");
    load();
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <ShieldCheck className="h-6 w-6" />
        <div>
          <h1 className="text-2xl font-semibold">Internal Audit</h1>
          <p className="text-sm text-muted-foreground">Internal audit of clients: queries to clear, cash bill checking, GST reconciliation and checks on the books the agent brings from Tally. Nothing goes to the client unless staff press Send.</p>
        </div>
      </div>
      {!data ? (
        <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {data.clients.map((c) => {
            const stale = !c.agentSeen || Date.now() - new Date(c.agentSeen).getTime() > 26 * 3600e3;
            return (
              <Card key={c.code}>
                <CardHeader className="space-y-1">
                  <CardTitle className="text-lg">{c.name}</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    {c.kind === "company" ? "Company" : c.kind === "proprietorship" ? "Proprietorship" : c.kind ?? ""} · {c.level === "admin" ? "Admin" : c.level === "reviewer" ? "Reviewer" : "Staff"} · Visit staff: {c.staff ?? "not allotted"}
                  </p>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap gap-2 text-sm">
                    <Badge variant={c.open ? "secondary" : "outline"}>{c.open} open</Badge>
                    {c.high > 0 && <Badge variant="destructive">{c.high} high</Badge>}
                    {c.awaiting > 0 && <Badge>{c.awaiting} reasons to judge</Badge>}
                  </div>
                  <TodayPull t={c.today} />
                  <p className={`text-xs ${stale ? "text-destructive" : "text-muted-foreground"}`}>
                    {stale && <AlertTriangle className="mr-1 inline h-3 w-3" />}
                    Agent last seen {when(c.agentSeen)} · last pull {when(c.lastPull)}
                  </p>
                  <Button asChild className="w-full sm:w-auto">
                    <Link href={`/dashboard/audit/${c.code}`}>Open</Link>
                  </Button>
                </CardContent>
              </Card>
            );
          })}
          {!data.clients.length && <p className="text-sm text-muted-foreground">No audit client is allotted to you. Ask Admin.</p>}
        </div>
      )}
      {data?.admin && data.notSetUp.length > 0 && (
        <Card>
          <CardHeader><CardTitle className="text-base">Not set up yet</CardTitle></CardHeader>
          <CardContent className="space-y-2">
            <p className="text-sm text-muted-foreground">Clients added in Control Centre with the app &quot;Audit Agent&quot;.</p>
            {data.notSetUp.map((c) => (
              <div key={c.code} className="flex items-center justify-between gap-2 rounded border p-2">
                <span className="text-sm">{c.name} <span className="text-muted-foreground">({c.code})</span></span>
                <Button size="sm" onClick={() => setUp(c.code)}>Set up</Button>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {data?.admin && <AuditAllotment />}
    </div>
  );
}

// Whether today's data has come in from the client's Tally: vouchers pulled today (IST)
function TodayPull({ t }: { t?: { vouchers: number; pulls: number; last: string | null } }) {
  const none = !t || t.pulls === 0;
  return (
    <div className={`rounded-md border px-3 py-2 text-sm ${none ? "border-rose-200 bg-rose-50 text-rose-700 dark:bg-rose-950/30" : "border-emerald-200 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"}`}>
      {none ? "No data pulled today" : <><b>{t!.vouchers.toLocaleString("en-IN")}</b> voucher(s) pulled today · {t!.pulls} pull(s), last {when(t!.last)}</>}
    </div>
  );
}
