"use client";

// City Motors: each salesman's sales and recovery targets, by month (and week). docs/CITY_MOTORS.md
import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Copy, Loader2, Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiError } from "@/components/compliance/types";
import { cn } from "@/lib/utils";
import type { Target } from "@/lib/city-motors/report";
import { dtShort, monthLong, parseAmount, short } from "./common";

type Amounts = { sales?: number; recovery?: number };
type Row = { id: string; branch: string; name: string; month: Amounts; weeks: Record<string, { set: Amounts; proRata: Target }> };
type Answer = { month: string; weeks: string[]; rows: Row[]; salesBasis: string };
const FIELDS = ["sales", "recovery"] as const;

function shiftMonth(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function TargetsView({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({}); // "id|key|field" -> typed text
  const [saving, setSaving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setData(null);
    axios
      .get<Answer>("/api/city-motors/targets", { params: { month } })
      .then(({ data }) => {
        if (cancelled) return;
        setData(data);
        setError(null);
        const v: Record<string, string> = {};
        for (const r of data.rows) {
          for (const f of FIELDS) {
            v[`${r.id}|month:${month}|${f}`] = r.month[f] != null ? String(r.month[f]) : "";
            for (const w of data.weeks) v[`${r.id}|week:${w}|${f}`] = r.weeks[w].set[f] != null ? String(r.weeks[w].set[f]) : "";
          }
        }
        setValues(v);
      })
      .catch((e) => !cancelled && setError(apiError(e, "Could not load the targets")));
    return () => {
      cancelled = true;
    };
  }, [month, reloadKey]);

  const parsed = useMemo(() => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, parseAmount(v)])), [values]);
  const bad = Object.values(parsed).some((n) => Number.isNaN(n));
  const total = (f: string) => (data?.rows ?? []).reduce((s, r) => s + (Number(parsed[`${r.id}|month:${month}|${f}`]) || 0), 0);

  const copyLast = async () => {
    try {
      const { data: prev } = await axios.get<Answer>("/api/city-motors/targets", { params: { month: shiftMonth(month, -1) } });
      setValues((v) => {
        const next = { ...v };
        for (const r of prev.rows) for (const f of FIELDS) if (r.month[f] != null) next[`${r.id}|month:${month}|${f}`] = String(r.month[f]);
        return next;
      });
      toast.success("Copied from last month. Press Save to keep them.");
    } catch (e) {
      toast.error(apiError(e, "Could not read last month's targets"));
    }
  };

  const save = async () => {
    if (bad) return toast.error("Some amounts are not numbers (red boxes)");
    const entries = new Map<string, { id: string; key: string; sales?: number | null; recovery?: number | null }>();
    for (const [k, n] of Object.entries(parsed)) {
      const [id, key, f] = k.split("|");
      const e = entries.get(`${id}|${key}`) ?? { id, key };
      e[f as "sales" | "recovery"] = n;
      entries.set(`${id}|${key}`, e);
    }
    setSaving(true);
    try {
      await axios.post("/api/city-motors/targets", { entries: [...entries.values()] });
      toast.success("Targets saved");
      setReloadKey((k) => k + 1);
    } catch (e) {
      toast.error(apiError(e, "Could not save the targets"));
    } finally {
      setSaving(false);
    }
  };

  const box = (k: string, className: string, placeholder?: string) => (
    <Input
      value={values[k] ?? ""}
      placeholder={placeholder}
      onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
      className={cn("ml-auto text-right tabular-nums", className, Number.isNaN(parsed[k]) && "border-red-500")}
      inputMode="decimal"
    />
  );
  const branches = [...new Set((data?.rows ?? []).map((r) => r.branch))];

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Each salesman&apos;s sales and recovery target for the month. A week, a day or any other period uses these shared out by days, unless a week has its own target
        below. Type amounts as 250000, 2.5L or 1.2Cr.{data && ` Sales targets are on ${data.salesBasis === "taxable" ? "taxable value (before GST)" : "bill value with GST"}, less returns.`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" aria-label="Month before" onClick={() => setMonth(shiftMonth(month, -1))}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <span className="min-w-40 text-center font-semibold">{monthLong(month)}</span>
        <Button variant="outline" size="icon" aria-label="Month after" onClick={() => setMonth(shiftMonth(month, 1))}>
          <ChevronRight className="h-4 w-4" />
        </Button>
        <Button variant="outline" onClick={copyLast} disabled={!data}>
          <Copy className="mr-1 h-4 w-4" /> Copy last month&apos;s targets
        </Button>
        <Button onClick={save} disabled={!data || saving}>
          {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Save targets
        </Button>
      </div>
      {error && <p className="text-destructive">{error}</p>}
      {!data ? (
        !error && <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Month targets</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-2 text-left">Salesman</th>
                    <th className="px-2 py-2 text-right">Sales target</th>
                    <th className="px-2 py-2 text-right">Recovery target</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((b) => [
                    <tr key={b} className="bg-muted/60">
                      <td colSpan={3} className="px-2 py-1.5 font-semibold">
                        {b}
                      </td>
                    </tr>,
                    ...data.rows
                      .filter((r) => r.branch === b)
                      .map((r) => (
                        <tr key={r.id} className="border-b">
                          <td className="px-2 py-2 font-semibold">{r.name}</td>
                          {FIELDS.map((f) => {
                            const k = `${r.id}|month:${month}|${f}`;
                            return (
                              <td key={f} className="px-2 py-2 text-right">
                                {box(k, "w-36")}
                                <span className="text-xs text-muted-foreground">{parsed[k] && !Number.isNaN(parsed[k]) ? short(parsed[k]) : " "}</span>
                              </td>
                            );
                          })}
                        </tr>
                      )),
                  ])}
                </tbody>
                <tfoot className="bg-muted/40 font-semibold">
                  <tr>
                    <td className="px-2 py-2">Total</td>
                    <td className="px-2 py-2 text-right tabular-nums">{short(total("sales"))}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{short(total("recovery"))}</td>
                  </tr>
                </tfoot>
              </table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Week targets (optional)</CardTitle>
              <CardDescription>Weeks run Monday to Sunday. Leave a box empty to use the month target shared out by days (shown in grey).</CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-y bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="px-2 py-2 text-left">Salesman</th>
                    {data.weeks.map((w) => (
                      <th key={w} colSpan={2} className="px-2 py-2 text-center">
                        Week of {dtShort(w)}
                      </th>
                    ))}
                  </tr>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th />
                    {data.weeks.map((w) => [
                      <th key={`${w}s`} className="px-2 py-1 text-right font-normal">
                        Sales
                      </th>,
                      <th key={`${w}r`} className="px-2 py-1 text-right font-normal">
                        Recovery
                      </th>,
                    ])}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.id} className="border-b">
                      <td className="whitespace-nowrap px-2 py-2">
                        <b>{r.name}</b> <span className="text-xs text-muted-foreground">{r.branch}</span>
                      </td>
                      {data.weeks.map((w) =>
                        FIELDS.map((f) => {
                          const pr = r.weeks[w].proRata[f];
                          return (
                            <td key={`${w}${f}`} className="px-1 py-2">
                              {box(`${r.id}|week:${w}|${f}`, "w-24", pr != null ? short(pr).replace("₹", "") : "")}
                            </td>
                          );
                        })
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
