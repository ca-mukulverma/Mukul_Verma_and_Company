"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import axios from "axios";
import { toast } from "sonner";
import { Loader2, Plus, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiError } from "@/components/compliance/types";
import { NewJobDialog, type PartyOption } from "@/components/gstr9/new-job-dialog";
import { STAGE_LABELS, R9C_LABELS, croreText, dueDate, fyText, type Stage } from "@/lib/gstr9";
import type { Gstr9JobRow } from "@/lib/gstr9-server";
import { cn } from "@/lib/utils";
import { STAGE_STYLE } from "@/components/gstr9/stage";

// GSTR 9 & 9C (docs/GSTR9.md): one row per GSTIN for the year, regular
// clients and outside parties together. Everyone works on them.

interface ListData {
  fy: number;
  years: number[];
  jobs: Gstr9JobRow[];
  parties: PartyOption[];
  users: { id: string; name: string }[];
  connectors: { id: string; name: string }[];
}

export default function Gstr9Page() {
  const router = useRouter();
  const [fy, setFy] = useState<number | null>(null);
  const [data, setData] = useState<ListData | null>(null);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState<"all" | Stage>("all");
  const [adding, setAdding] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await axios.get<ListData>("/api/gstr9/jobs", { params: fy ? { fy } : {} });
      setData(data);
    } catch (e) {
      toast.error(apiError(e, "Could not load GSTR-9"));
    }
  }, [fy]);
  useEffect(() => {
    load();
  }, [load]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.jobs ?? []).filter((j) => (stage === "all" || j.stage === stage) && (!q || j.name.toLowerCase().includes(q) || j.gstin.toLowerCase().includes(q)));
  }, [data, search, stage]);

  const counts = useMemo(() => {
    const c: Partial<Record<Stage, number>> = {};
    for (const j of data?.jobs ?? []) c[j.stage] = (c[j.stage] ?? 0) + 1;
    return c;
  }, [data]);

  return (
    <div className="space-y-4 p-1 md:p-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">GSTR 9 &amp; 9C</h1>
          <p className="text-sm text-muted-foreground">
            Annual returns for regular clients and outside parties. Due {data ? new Date(dueDate(data.fy)).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }) : "…"}.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && data.years.length > 1 && (
            <Select value={String(data.fy)} onValueChange={(v) => setFy(Number(v))}>
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.years.map((y) => (
                  <SelectItem key={y} value={String(y)}>
                    {fyText(y)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {data && data.years.length === 1 && <Badge variant="outline">{fyText(data.fy)}</Badge>}
          <Button onClick={() => setAdding(true)} disabled={!data}>
            <Plus className="mr-1 h-4 w-4" />
            New GSTR-9
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search name or GSTIN" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {(["all", ...Object.keys(STAGE_LABELS)] as ("all" | Stage)[]).map((s) => (
          <Button key={s} size="sm" variant={stage === s ? "default" : "outline"} onClick={() => setStage(s)}>
            {s === "all" ? `All (${data?.jobs.length ?? 0})` : `${STAGE_LABELS[s]} (${counts[s] ?? 0})`}
          </Button>
        ))}
      </div>

      <Card>
        <CardContent className="p-0">
          {!data ? (
            <Loader2 className="mx-auto my-10 h-6 w-6 animate-spin" />
          ) : rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-muted-foreground">
              {data.jobs.length ? "Nothing matches." : "No GSTR-9 started yet for this year. Click New GSTR-9 to pick a client or add an outside party."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Party</TableHead>
                  <TableHead>GSTIN</TableHead>
                  <TableHead>Stage</TableHead>
                  <TableHead>9C</TableHead>
                  <TableHead>Turnover (PAN)</TableHead>
                  <TableHead>Working on it</TableHead>
                  <TableHead>Bill</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((j) => (
                  <TableRow key={j.id} className="cursor-pointer" onClick={() => router.push(`/dashboard/gstr9/${j.id}`)}>
                    <TableCell>
                      <Link href={`/dashboard/gstr9/${j.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>
                        {j.name}
                      </Link>
                      <div className="text-xs text-muted-foreground">{j.regular ? "Regular client" : "Outside party"}</div>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{j.gstin}</TableCell>
                    <TableCell>
                      <span className={cn("rounded px-2 py-0.5 text-xs font-medium", STAGE_STYLE[j.stage])}>{STAGE_LABELS[j.stage]}</span>
                    </TableCell>
                    <TableCell className="text-xs">{R9C_LABELS[j.gstr9cMode]}</TableCell>
                    <TableCell className="text-xs">{j.panTurnover == null ? "—" : croreText(j.panTurnover)}</TableCell>
                    <TableCell className="text-xs">{j.assignedTo?.name ?? "—"}</TableCell>
                    <TableCell className="text-xs">{j.bill ? j.bill.billNumber ?? "Draft" : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {data && (
        <NewJobDialog
          open={adding}
          onOpenChange={setAdding}
          fy={data.fy}
          parties={data.parties}
          users={data.users}
          connectors={data.connectors}
          onCreated={(id) => router.push(`/dashboard/gstr9/${id}`)}
        />
      )}
    </div>
  );
}
