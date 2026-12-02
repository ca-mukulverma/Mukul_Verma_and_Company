"use client";

// City Motors: pieces shared by its screens. docs/CITY_MOTORS.md
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiError } from "@/components/compliance/types";
import { cn } from "@/lib/utils";
import type { CmStatus } from "@/lib/city-motors/shared";
import type { Totals, TrendMonth } from "@/lib/city-motors/report";

// ─── Numbers and dates ──────────────────────────────────────────────────────

const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
export const num = (n: number | null | undefined) => (n == null ? "—" : INR.format(Math.round(n)));
export const inr = (n: number | null | undefined) => (n == null ? "—" : `${n < 0 ? "−" : ""}₹${INR.format(Math.abs(Math.round(n)))}`);
export function short(n: number | null | undefined) {
  if (n == null) return "—";
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(2)} Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(2)} L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(1)} K`;
  return `${sign}₹${Math.round(a)}`;
}
export const drcr = (n: number) => (Math.abs(n) < 0.5 ? "0" : `${num(Math.abs(n))} ${n > 0 ? "Dr" : "Cr"}`);
export const pctTxt = (p: number | null | undefined) => (p == null ? "—" : `${p.toFixed(1)}%`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const dt = (iso: string | null | undefined) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : "—");
export const dtShort = (iso: string | null | undefined) => (iso ? `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]}` : "—");
export const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(2, 4)}`;
export const monthLong = (ym: string) => `${MONTHS_LONG[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const DAY = 86_400_000;
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export const istToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
export function ago(isoTime: string | null | undefined) {
  if (!isoTime) return "never";
  const mins = Math.round((Date.now() - Date.parse(isoTime)) / 60000);
  const t = new Date(isoTime).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });
  if (mins < 1) return `${t} (just now)`;
  if (mins < 60) return `${t} (${mins} min ago)`;
  return t;
}

// "24.5L", "1.2cr", "250000", "2,50,000" -> number (null if empty, NaN if not a number)
export function parseAmount(text: string) {
  const t = String(text).trim().toLowerCase().replace(/[,₹\s]/g, "");
  if (!t) return null;
  const m = /^(\d+(?:\.\d+)?)(l|lac|lakh|lakhs|cr|crore|k)?$/.exec(t);
  if (!m) return NaN;
  const mult = ({ l: 1e5, lac: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7, k: 1e3 } as Record<string, number>)[m[2] ?? ""] ?? 1;
  return Math.round(Number(m[1]) * mult);
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  const text = rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ─── Against the targets ────────────────────────────────────────────────────

// Achievement against how much of the period has gone by
export function pace(pct: number | null | undefined, timeGone: number): "good" | "warn" | "bad" | "none" {
  if (pct == null) return "none";
  const need = Math.max(timeGone, 1);
  return pct >= need ? "good" : pct >= need * 0.85 ? "warn" : "bad";
}
export const PACE_TEXT = { good: "text-emerald-700 dark:text-emerald-400", warn: "text-amber-600 dark:text-amber-400", bad: "text-red-700 dark:text-red-400", none: "text-muted-foreground" };
const PACE_BAR = { good: "bg-emerald-600", warn: "bg-amber-500", bad: "bg-red-600", none: "bg-muted-foreground" };

export function Pct({ pct, timeGone, className }: { pct: number | null | undefined; timeGone: number; className?: string }) {
  return <span className={cn("font-semibold tabular-nums", PACE_TEXT[pace(pct, timeGone)], className)}>{pctTxt(pct)}</span>;
}

// A bar to 100% of the target, with a mark for how much of the period has gone by
export function PaceBar({ pct, timeGone, className }: { pct: number | null | undefined; timeGone: number; className?: string }) {
  if (pct == null) return null;
  return (
    <div className={cn("relative mt-1.5 h-2 rounded bg-muted", className)}>
      <div className={cn("absolute inset-y-0 left-0 rounded", PACE_BAR[pace(pct, timeGone)])} style={{ width: `${Math.min(100, pct)}%` }} />
      {timeGone < 100 && <div className="absolute -inset-y-1 w-0.5 bg-foreground/60" style={{ left: `${timeGone}%` }} title={`${timeGone}% of the period gone`} />}
    </div>
  );
}

export function KpiCards({ row, timeGone, extra }: { row: Totals; timeGone: number; extra?: React.ReactNode }) {
  const t = row.target;
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Kpi title="Net sales" value={short(row.netSales)}>
        <p>
          Target <b>{t.sales != null ? short(t.sales) : "not set"}</b>
          {t.salesBasis === "pro-rata" && <ProRata />} · <Pct pct={row.salesPct} timeGone={timeGone} />
        </p>
        <PaceBar pct={row.salesPct} timeGone={timeGone} />
        <p className="mt-1.5">
          {num(row.bills)} bills{row.returns ? ` · returns ${short(row.returns)}` : ""}
        </p>
      </Kpi>
      <Kpi title="Recovery" value={short(row.receipts)}>
        <p>
          Target <b>{t.recovery != null ? short(t.recovery) : "not set"}</b>
          {t.recoveryBasis === "pro-rata" && <ProRata />} · <Pct pct={row.recoveryPct} timeGone={timeGone} />
        </p>
        <PaceBar pct={row.recoveryPct} timeGone={timeGone} />
        <p className="mt-1.5">
          {num(row.partiesPaid)} parties paid{row.otherCr ? ` · other credits ${short(row.otherCr)}` : ""}
        </p>
      </Kpi>
      <Kpi title="Outstanding" value={short(row.closing)}>
        <p>
          At the start <b>{short(row.opening)}</b>
        </p>
        <p>
          Over 90 days <b className={row.age.d90 > 0 ? PACE_TEXT.bad : ""}>{short(row.age.d90)}</b> · 61–90 <b>{short(row.age.d61_90)}</b>
        </p>
      </Kpi>
      <Kpi
        title="Parties"
        value={
          <>
            {num(row.partiesBilled)} <span className="text-sm font-normal text-muted-foreground">of {num(row.parties)} billed</span>
          </>
        }
      >
        <p>
          Last bill <b>{dt(row.lastSale)}</b>
        </p>
        <p>{timeGone < 100 ? `${timeGone}% of the period gone` : "Period complete"}</p>
        {extra}
      </Kpi>
    </div>
  );
}
const ProRata = () => (
  <span className="ml-1 rounded bg-muted px-1 text-xs" title="Shared out from the month targets by days">
    pro-rata
  </span>
);
function Kpi({ title, value, children }: { title: string; value: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <p className="my-1 text-2xl font-bold tabular-nums">{value}</p>
      <div className="space-y-0.5 text-sm text-muted-foreground [&_b]:text-foreground">{children}</div>
    </div>
  );
}

// ─── Periods ────────────────────────────────────────────────────────────────

export const PERIODS = [
  ["day", "Day"],
  ["week", "Week"],
  ["month", "Month"],
  ["quarter", "Quarter"],
  ["fy", "Year (FY)"],
  ["custom", "Dates"],
] as const;
export type PeriodKind = (typeof PERIODS)[number][0];
export type Period = { p: PeriodKind; d: string; from: string; to: string; label: string };

export function periodOf(search: URLSearchParams, today: string): Period {
  const p = (PERIODS.find(([k]) => k === search.get("p"))?.[0] ?? "month") as PeriodKind;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(search.get("d") ?? "") ? search.get("d")! : today;
  const [y, m] = d.split("-").map(Number);
  if (p === "day") return { p, d, from: d, to: d, label: `${DAYS[new Date(d).getUTCDay()]}, ${dt(d)}` };
  if (p === "week") {
    const from = addDays(d, -((new Date(d).getUTCDay() + 6) % 7));
    return { p, d, from, to: addDays(from, 6), label: `${dtShort(from)} – ${dt(addDays(from, 6))}` };
  }
  if (p === "month") return { p, d, from: ymd(y, m, 1), to: ymd(y, m, lastDay(y, m)), label: monthLong(d.slice(0, 7)) };
  if (p === "quarter") {
    const qm = Math.floor((m - 1) / 3) * 3 + 1;
    return { p, d, from: ymd(y, qm, 1), to: ymd(y, qm + 2, lastDay(y, qm + 2)), label: `${MONTHS[qm - 1]}–${MONTHS[qm + 1]} ${y}` };
  }
  if (p === "fy") {
    const fy = m >= 4 ? y : y - 1;
    return { p, d, from: ymd(fy, 4, 1), to: ymd(fy + 1, 3, 31), label: `FY ${fy}-${String(fy + 1).slice(2)}` };
  }
  const from = /^\d{4}-\d{2}-\d{2}$/.test(search.get("from") ?? "") ? search.get("from")! : ymd(y, m, 1);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(search.get("to") ?? "") ? search.get("to")! : today;
  return { p, d, from, to, label: `${dt(from)} – ${dt(to)}` };
}

function stepDate(per: Period, dir: 1 | -1) {
  const [y, m, dd] = per.d.split("-").map(Number);
  if (per.p === "day") return addDays(per.d, dir);
  if (per.p === "week") return addDays(per.d, 7 * dir);
  const months = per.p === "month" ? 1 : per.p === "quarter" ? 3 : 12;
  let mm = m - 1 + dir * months;
  const yy = y + Math.floor(mm / 12);
  mm = ((mm % 12) + 12) % 12;
  return ymd(yy, mm + 1, Math.min(dd, lastDay(yy, mm + 1)));
}

export const periodParams = (per: Period): Record<string, string> => (per.p === "custom" ? { p: "custom", from: per.from, to: per.to } : { p: per.p, d: per.d });

export function PeriodBar({ per, today, set, children }: { per: Period; today: string; set: (changes: Record<string, string>) => void; children?: React.ReactNode }) {
  const [from, setFrom] = useState(per.from);
  const [to, setTo] = useState(per.to);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Segmented value={per.p} options={PERIODS} onChange={(p) => set(p === "custom" ? { p, from: per.from, to: per.to } : { p })} label="Period" />
      {per.p === "custom" ? (
        <div className="flex items-center gap-1">
          <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          <Button variant="outline" onClick={() => from && to && set({ from, to })}>
            Show
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon" aria-label="The period before" onClick={() => set({ d: stepDate(per, -1) })}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-44 text-center font-semibold">{per.label}</span>
          <Button variant="outline" size="icon" aria-label="The period after" onClick={() => set({ d: stepDate(per, 1) })}>
            <ChevronRight className="h-4 w-4" />
          </Button>
          {!(per.from <= today && today <= per.to) && (
            <Button variant="ghost" size="sm" onClick={() => set({ d: today })}>
              Today
            </Button>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1 rounded-lg border p-1" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn("rounded-md px-3 py-1.5 text-sm font-medium", value === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// ─── Sortable table ─────────────────────────────────────────────────────────

export type Column<R> = { key: string; label: string; left?: boolean; nosort?: boolean; title?: string; val?: (r: R) => string | number | null; cell?: (r: R) => React.ReactNode; className?: string };

export function SortTable<R>({
  rows,
  columns,
  initial,
  onRow,
  foot,
  group,
  empty = "Nothing here for this period",
  rowKey,
}: {
  rows: R[];
  columns: Column<R>[];
  initial: { key: string; dir: "asc" | "desc" };
  onRow?: (r: R) => void;
  foot?: React.ReactNode;
  group?: (r: R) => string; // headings while sorted as at first
  empty?: string;
  rowKey: (r: R) => string;
}) {
  const [sort, setSort] = useState(initial);
  const sorted = useMemo(() => {
    const col = columns.find((c) => c.key === sort.key);
    if (!col) return rows;
    const v = col.val ?? ((r: R) => (r as Record<string, unknown>)[col.key] as string | number | null);
    return [...rows].sort((a, b) => {
      const x = v(a);
      const y = v(b);
      const c = typeof x === "string" || typeof y === "string" ? String(x ?? "").localeCompare(String(y ?? "")) : (x ?? -Infinity) - (y ?? -Infinity);
      return sort.dir === "asc" ? c : -c;
    });
  }, [rows, columns, sort]);
  const grouped = group && sort.key === initial.key && sort.dir === initial.dir;
  let lastGroup: string | null = null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-y bg-muted/40">
            {columns.map((c) => (
              <th
                key={c.key}
                title={c.title}
                onClick={() => !c.nosort && setSort((s) => ({ key: c.key, dir: s.key === c.key && s.dir === "desc" ? "asc" : c.left ? "asc" : "desc" }))}
                className={cn("whitespace-nowrap px-2 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground", c.left ? "text-left" : "text-right", !c.nosort && "cursor-pointer select-none")}
              >
                {c.label}
                {sort.key === c.key ? (sort.dir === "asc" ? " ▲" : " ▼") : ""}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.length === 0 && (
            <tr>
              <td colSpan={columns.length} className="px-2 py-8 text-center text-muted-foreground">
                {empty}
              </td>
            </tr>
          )}
          {sorted.map((r) => {
            const g = grouped ? group!(r) : null;
            const heading = g !== null && g !== lastGroup;
            lastGroup = g;
            return (
              <Fragmentish key={rowKey(r)}>
                {heading && (
                  <tr className="bg-muted/60">
                    <td colSpan={columns.length} className="px-2 py-1.5 font-semibold">
                      {g}
                    </td>
                  </tr>
                )}
                <tr className={cn("border-b", onRow && "cursor-pointer hover:bg-muted/50")} onClick={onRow ? () => onRow(r) : undefined}>
                  {columns.map((c) => (
                    <td key={c.key} className={cn("whitespace-nowrap px-2 py-2 tabular-nums", c.left ? "text-left" : "text-right", c.className)}>
                      {c.cell ? c.cell(r) : String((r as Record<string, unknown>)[c.key] ?? "")}
                    </td>
                  ))}
                </tr>
              </Fragmentish>
            );
          })}
        </tbody>
        {foot && <tfoot className="bg-muted/40 font-semibold [&_td]:whitespace-nowrap [&_td]:px-2 [&_td]:py-2 [&_td]:text-right [&_td]:tabular-nums [&_td:first-child]:text-left">{foot}</tfoot>}
      </table>
    </div>
  );
}
const Fragmentish = ({ children }: { children: React.ReactNode }) => <>{children}</>;

// ─── Chart: sales and recovery by month, with the targets ───────────────────

export function TrendChart({ trend }: { trend: TrendMonth[] }) {
  const W = 900;
  const H = 250;
  const L = 64;
  const B = 28;
  const T = 12;
  const top = Math.max(1, ...trend.flatMap((t) => [t.sales, t.recovery, t.salesTarget ?? 0, t.recoveryTarget ?? 0]));
  const raw = top / 4;
  const p10 = 10 ** Math.floor(Math.log10(raw));
  const tickStep = [1, 2, 2.5, 5, 10].map((m) => m * p10).find((s) => s >= raw)!;
  const max = tickStep * Math.ceil(top / tickStep);
  const scale = (v: number) => ((H - B - T) * v) / max;
  const step = (W - L - 10) / trend.length;
  const bw = Math.min(26, step / 2.8);
  const ticks = Math.round(max / tickStep);
  const tick = (v: number) => short(v).replace("₹", "").replace(/\.0+ /, " ").replace(/(\.\d)0 /, "$1 ");
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Net sales and recovery by month, with the targets">
        {Array.from({ length: ticks + 1 }, (_, i) => {
          const v = tickStep * i;
          const y = H - B - scale(v);
          return (
            <g key={i}>
              <line x1={L} x2={W - 6} y1={y} y2={y} className="stroke-border" />
              <text x={L - 6} y={y + 4} textAnchor="end" fontSize="11" className="fill-muted-foreground">
                {tick(v)}
              </text>
            </g>
          );
        })}
        {trend.map((t, i) => {
          const x = L + i * step + step / 2;
          const sx = x - bw - 1;
          const rx = x + 1;
          return (
            <g key={t.month}>
              <rect x={sx} y={H - B - scale(t.sales)} width={bw} height={scale(t.sales)} rx={2} className="fill-blue-600">
                <title>{`${monthName(t.month)}: net sales ${inr(t.sales)}${t.salesTarget ? ` (target ${inr(t.salesTarget)})` : ""}`}</title>
              </rect>
              <rect x={rx} y={H - B - scale(t.recovery)} width={bw} height={scale(t.recovery)} rx={2} className="fill-emerald-600">
                <title>{`${monthName(t.month)}: recovery ${inr(t.recovery)}${t.recoveryTarget ? ` (target ${inr(t.recoveryTarget)})` : ""}`}</title>
              </rect>
              {t.salesTarget ? <line x1={sx - 2} x2={sx + bw + 2} y1={H - B - scale(t.salesTarget)} y2={H - B - scale(t.salesTarget)} strokeWidth={2.5} className="stroke-foreground" /> : null}
              {t.recoveryTarget ? (
                <line x1={rx - 2} x2={rx + bw + 2} y1={H - B - scale(t.recoveryTarget)} y2={H - B - scale(t.recoveryTarget)} strokeWidth={2.5} strokeDasharray="3 2" className="stroke-foreground" />
              ) : null}
              <text x={x} y={H - 9} textAnchor="middle" fontSize="11" className="fill-muted-foreground">
                {monthName(t.month)}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="mt-1 flex flex-wrap gap-4 text-xs text-muted-foreground">
        <span>
          <i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-blue-600 align-[-1px]" />
          Net sales
        </span>
        <span>
          <i className="mr-1 inline-block h-2.5 w-2.5 rounded-sm bg-emerald-600 align-[-1px]" />
          Recovery
        </span>
        <span>▬ sales target</span>
        <span>┅ recovery target</span>
      </div>
    </div>
  );
}

// ─── Tally update status and "Refresh now" ──────────────────────────────────

export function useCmStatus(onNewData: () => void) {
  const [status, setStatus] = useState<CmStatus | null>(null);
  const [waitingSince, setWaitingSince] = useState(0);
  const before = useRef("");
  const stamp = (s: CmStatus) => s.branches.map((b) => `${b.readAt}${b.failedAt}`).join();
  const load = useCallback(async () => {
    const { data } = await axios.get<CmStatus>("/api/city-motors/status");
    setStatus(data);
    return data;
  }, []);
  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);
  // While an update is awaited (up to 20 minutes), look every 30 seconds; redraw when it comes
  useEffect(() => {
    if (!waitingSince) return;
    const timer = setInterval(async () => {
      if (Date.now() - waitingSince > 20 * 60_000) return setWaitingSince(0);
      const s = await load().catch(() => null);
      if (s && stamp(s) !== before.current) {
        setWaitingSince(0);
        onNewData();
      }
    }, 30_000);
    return () => clearInterval(timer);
  }, [waitingSince, load, onNewData]);
  const refresh = async () => {
    try {
      const { data } = await axios.post<{ message: string }>("/api/city-motors/sync");
      toast.success(data.message);
      const s = await load();
      before.current = stamp(s);
      setWaitingSince(Date.now());
    } catch (e) {
      toast.error(apiError(e, "Could not ask the Tally PC"));
    }
  };
  return { status, refresh, waiting: Boolean(waitingSince) || Boolean(status?.tallyPc.refreshRequested), reload: load };
}

export function StatusLine({ status, refresh, waiting }: { status: CmStatus | null; refresh: () => void; waiting: boolean }) {
  if (!status) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {status.branches.map((b) => (
        <span
          key={b.id}
          title={b.error ?? `Tally data of ${b.name}`}
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full border px-3 py-1",
            b.ok === false ? "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200" : b.readAt ? "bg-muted/40" : "text-muted-foreground"
          )}
        >
          <span className={cn("h-2 w-2 rounded-full", b.ok === false ? "bg-red-600" : b.readAt ? "bg-emerald-600" : "bg-muted-foreground")} />
          {b.label}: {b.ok === false ? "update failed" : b.readAt ? `Tally data as of ${ago(b.readAt)}` : "no data yet"}
        </span>
      ))}
      <Button variant="outline" size="sm" onClick={refresh} disabled={waiting || !status.tallyPc.connected} title={status.tallyPc.connected ? "Ask City Motors' Tally PC for an update now" : "Connect the Tally PC first (Settings)"}>
        {waiting ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />}
        {waiting ? "Update asked…" : "Refresh now"}
      </Button>
    </div>
  );
}
