"use client";

// City Motors: the salesmen, a salesman's parties, and a party's ledger. docs/CITY_MOTORS.md
import { useEffect, useState } from "react";
import axios from "axios";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { apiError } from "@/components/compliance/types";
import { cn } from "@/lib/utils";
import type { CmStatus, Entry } from "@/lib/city-motors/shared";
import type { Figures, SalesmanRow, Totals, TrendMonth } from "@/lib/city-motors/report";
import {
  KpiCards,
  PACE_TEXT,
  PaceBar,
  Pct,
  PeriodBar,
  Segmented,
  SortTable,
  TrendChart,
  downloadCsv,
  drcr,
  dt,
  dtShort,
  monthName,
  num,
  periodParams,
  short,
  type Column,
  type Period,
} from "./common";

type Go = (params: Record<string, string>) => void;
type Set = (changes: Record<string, string>) => void;

function useData<T>(url: string, reloadKey: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    axios
      .get<T>(url)
      .then((r) => !cancelled && (setData(r.data), setError(null)))
      .catch((e) => !cancelled && setError(apiError(e, "Could not load the figures")));
    return () => {
      cancelled = true;
    };
  }, [url, reloadKey]);
  return { data, error };
}

function Problems({ status }: { status: CmStatus }) {
  return (
    <>
      {!status.tallyPc.connected && (
        <p className="rounded-md bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-950/50 dark:text-amber-50">
          City Motors&apos; Tally PC is not connected yet, so there are no figures. Open <b>Settings</b> (above) on that PC and download the Tally connector.
        </p>
      )}
      {status.branches
        .filter((b) => b.ok === false)
        .map((b) => (
          <p key={b.id} className="rounded-md bg-red-50 p-3 text-sm text-red-900 dark:bg-red-950/40 dark:text-red-100">
            <b>{b.label}:</b> the last update from Tally failed: {b.error}
            {b.readAt ? ` The figures are as of ${dt(b.readAt.slice(0, 10))}.` : ""}
          </p>
        ))}
      {status.branches
        .filter((b) => b.missingGroups.length)
        .map((b) => (
          <p key={b.id} className="rounded-md bg-amber-100 p-3 text-sm text-amber-950 dark:bg-amber-950/50 dark:text-amber-50">
            <b>{b.label}:</b> these salesman groups were not found in Tally: {b.missingGroups.join(", ")}. Check the names in Settings.
          </p>
        ))}
    </>
  );
}

const basisText = (b: string) => (b === "taxable" ? "taxable value (before GST)" : "bill value with GST");

// ─── All salesmen ───────────────────────────────────────────────────────────

type Overview = { from: string; to: string; timeGone: number; rows: SalesmanRow[]; byBranch: (Totals & { id: string; label: string })[]; total: Totals; trend: TrendMonth[]; status: CmStatus };

export function SalesmenView({ per, today, branch, set, go, reloadKey }: { per: Period; today: string; branch: string; set: Set; go: Go; reloadKey: number }) {
  const { data: d, error } = useData<Overview>(`/api/city-motors/overview?from=${per.from}&to=${per.to}&branch=${encodeURIComponent(branch)}`, reloadKey);
  const tg = d?.timeGone ?? 100;
  const branches = d?.status.branches ?? [];
  const columns: Column<SalesmanRow>[] = [
    { key: "name", label: "Salesman", left: true, cell: (r) => <b>{r.name}</b> },
    { key: "tSales", label: "Sales target", val: (r) => r.target.sales, cell: (r) => (r.target.sales != null ? short(r.target.sales) : <span className="text-muted-foreground">not set</span>) },
    { key: "netSales", label: "Net sales", cell: (r) => short(r.netSales) },
    { key: "salesPct", label: "Sales %", cell: (r) => <PctCell pct={r.salesPct} tg={tg} /> },
    { key: "tRec", label: "Recovery target", val: (r) => r.target.recovery, cell: (r) => (r.target.recovery != null ? short(r.target.recovery) : <span className="text-muted-foreground">not set</span>) },
    { key: "receipts", label: "Recovered", cell: (r) => short(r.receipts) },
    { key: "recoveryPct", label: "Recovery %", cell: (r) => <PctCell pct={r.recoveryPct} tg={tg} /> },
    { key: "closing", label: "Outstanding", cell: (r) => short(r.closing) },
    { key: "d90", label: "Over 90 days", val: (r) => r.age.d90, cell: (r) => <span className={r.age.d90 > 0 ? PACE_TEXT.bad : "text-muted-foreground"}>{short(r.age.d90)}</span> },
    { key: "bills", label: "Bills", cell: (r) => num(r.bills) },
    { key: "partiesBilled", label: "Parties billed", cell: (r) => `${num(r.partiesBilled)} / ${num(r.parties)}` },
  ];
  const t = d?.total;
  return (
    <div className="space-y-4">
      <PeriodBar per={per} today={today} set={set}>
        <Segmented label="Branch" value={branch} options={[["", "All branches"], ...branches.map((b) => [b.id, b.label] as const)]} onChange={(b) => set({ b })} />
      </PeriodBar>
      {error && <p className="text-destructive">{error}</p>}
      {!d || !t ? (
        !error && <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <Problems status={d.status} />
          <p className="text-sm text-muted-foreground">
            {per.label} · sales are {basisText(d.status.salesBasis)}, less returns · recovery is receipts. The dark mark on each bar is how much of the period has gone by.
          </p>
          <KpiCards row={t} timeGone={tg} />
          {d.byBranch.length > 1 && (
            <div className="grid gap-3 lg:grid-cols-2">
              {d.byBranch.map((b) => (
                <Card key={b.id}>
                  <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-base">{b.label}</CardTitle>
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => set({ b: b.id })}>
                      Only {b.label} →
                    </Button>
                  </CardHeader>
                  <CardContent className="grid grid-cols-3 gap-3 text-sm">
                    <div>
                      <p className="text-muted-foreground">Sales</p>
                      <b className="tabular-nums">{short(b.netSales)}</b> <Pct pct={b.salesPct} timeGone={tg} />
                      <PaceBar pct={b.salesPct} timeGone={tg} />
                    </div>
                    <div>
                      <p className="text-muted-foreground">Recovery</p>
                      <b className="tabular-nums">{short(b.receipts)}</b> <Pct pct={b.recoveryPct} timeGone={tg} />
                      <PaceBar pct={b.recoveryPct} timeGone={tg} />
                    </div>
                    <div>
                      <p className="text-muted-foreground">Outstanding</p>
                      <b className="tabular-nums">{short(b.closing)}</b>
                      <p className="text-xs text-muted-foreground">over 90 days {short(b.age.d90)}</p>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Salesmen</CardTitle>
              <CardDescription>Click a salesman to see their parties.</CardDescription>
            </CardHeader>
            <CardContent>
              <SortTable
                rows={d.rows}
                columns={columns}
                initial={{ key: "branchOrder", dir: "asc" }}
                group={(r) => r.branch}
                rowKey={(r) => r.id}
                onRow={(r) => go({ view: "salesman", id: r.id, ...periodParams(per) })}
                foot={
                  <tr>
                    <td>Total</td>
                    <td>{short(t.target.sales)}</td>
                    <td>{short(t.netSales)}</td>
                    <td>
                      <Pct pct={t.salesPct} timeGone={tg} />
                    </td>
                    <td>{short(t.target.recovery)}</td>
                    <td>{short(t.receipts)}</td>
                    <td>
                      <Pct pct={t.recoveryPct} timeGone={tg} />
                    </td>
                    <td>{short(t.closing)}</td>
                    <td>{short(t.age.d90)}</td>
                    <td>{num(t.bills)}</td>
                    <td>
                      {num(t.partiesBilled)} / {num(t.parties)}
                    </td>
                  </tr>
                }
              />
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Last 12 months{branch ? ` · ${branches.find((b) => b.id === branch)?.label ?? ""}` : " · all branches"}</CardTitle>
            </CardHeader>
            <CardContent>
              <TrendChart trend={d.trend} />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function PctCell({ pct, tg }: { pct: number | null; tg: number }) {
  return (
    <div className="ml-auto w-24">
      <Pct pct={pct} timeGone={tg} />
      <PaceBar pct={pct} timeGone={tg} className="mt-1 h-1.5" />
    </div>
  );
}

// ─── One salesman ───────────────────────────────────────────────────────────

type Party = Figures & { name: string; subGroup: string };
type Voucher = Entry & { party: string };
type SalesmanAnswer = { from: string; to: string; timeGone: number; row: SalesmanRow; parties: Party[]; vouchers: Voucher[]; trend: TrendMonth[]; status: CmStatus };

export function SalesmanView({ per, today, id, set, go, reloadKey }: { per: Period; today: string; id: string; set: Set; go: Go; reloadKey: number }) {
  const { data: d, error } = useData<SalesmanAnswer>(`/api/city-motors/salesman?id=${encodeURIComponent(id)}&from=${per.from}&to=${per.to}`, reloadKey);
  const [tab, setTab] = useState<"parties" | "vouchers" | "months">("parties");
  const [search, setSearch] = useState("");
  const [onlyDue, setOnlyDue] = useState(false);
  const [kind, setKind] = useState<"" | "sales" | "receipt" | "other">("");
  const r = d?.row;
  return (
    <div className="space-y-4">
      <div>
        <button type="button" className="text-sm text-primary hover:underline" onClick={() => go({ ...periodParams(per), ...(r ? { b: r.companyId } : {}) })}>
          ← All salesmen{r ? ` · ${r.branch}` : ""}
        </button>
        <h2 className="text-xl font-bold">{r ? r.name : " "}</h2>
        {r && (
          <p className="text-sm text-muted-foreground">
            {r.branch} · {num(r.parties)} parties in the {r.name} group in Tally
          </p>
        )}
      </div>
      <PeriodBar per={per} today={today} set={set} />
      {error && <p className="text-destructive">{error}</p>}
      {!d || !r ? (
        !error && <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <KpiCards
            row={r}
            timeGone={d.timeGone}
            extra={
              <button type="button" className="text-primary hover:underline" onClick={() => go({ view: "targets", month: per.from.slice(0, 7) })}>
                Set targets →
              </button>
            }
          />
          <Card>
            <CardContent className="space-y-3 pt-4">
              <Segmented
                label="Show"
                value={tab}
                onChange={setTab}
                options={[
                  ["parties", `Parties (${d.parties.length})`],
                  ["vouchers", `Bills and receipts (${d.vouchers.length})`],
                  ["months", "Month by month"],
                ]}
              />
              {tab === "parties" && (
                <PartiesTable
                  parties={d.parties.filter((p) => (!search || p.name.toLowerCase().includes(search.toLowerCase())) && (!onlyDue || p.age.d90 > 0))}
                  toolbar={
                    <div className="flex flex-wrap items-center gap-3">
                      <Input placeholder="Search party…" className="w-64" value={search} onChange={(e) => setSearch(e.target.value)} />
                      <label className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={onlyDue} onChange={(e) => setOnlyDue(e.target.checked)} /> Only parties with dues over 90 days
                      </label>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          downloadCsv(`${r.branch} ${r.name} parties ${per.from} to ${per.to}.csv`, [
                            ["Party", "Opening", "Sales", "Received", "Other credits", "Outstanding", "0-30", "31-60", "61-90", "90+", "Last receipt", "Last bill"],
                            ...d.parties.map((p) => [p.name, p.opening, p.netSales, p.receipts, p.otherCr + p.returns - p.otherDr, p.closing, p.age.d0_30, p.age.d31_60, p.age.d61_90, p.age.d90, p.lastReceipt ?? "", p.lastSale ?? ""]),
                          ])
                        }
                      >
                        <Download className="mr-1 h-4 w-4" /> Excel (CSV)
                      </Button>
                    </div>
                  }
                  onRow={(p) => go({ view: "party", s: id, name: p.name, ...periodParams(per) })}
                />
              )}
              {tab === "vouchers" && (
                <>
                  <Segmented
                    label="Kind"
                    value={kind}
                    onChange={setKind}
                    options={[
                      ["", "All"],
                      ["sales", "Bills"],
                      ["receipt", "Receipts"],
                      ["other", "Others"],
                    ]}
                  />
                  <SortTable
                    rows={d.vouchers.filter((v) => !kind || (kind === "other" ? v.b !== "sales" && v.b !== "receipt" : v.b === kind))}
                    rowKey={(v) => `${v.d}|${v.t}|${v.n}|${v.party}|${v.dr}|${v.cr}`}
                    initial={{ key: "d", dir: "desc" }}
                    onRow={(v) => go({ view: "party", s: id, name: v.party, ...periodParams(per) })}
                    columns={[
                      { key: "d", label: "Date", left: true, cell: (v) => dt(v.d) },
                      { key: "party", label: "Party", left: true },
                      { key: "t", label: "Vch type", left: true },
                      { key: "n", label: "Vch no.", left: true },
                      { key: "dr", label: "Debit", cell: (v) => (v.dr ? num(v.dr) : "") },
                      { key: "cr", label: "Credit", cell: (v) => (v.cr ? num(v.cr) : "") },
                      { key: "r", label: "Narration", left: true, nosort: true, className: "max-w-xs whitespace-normal text-xs text-muted-foreground", cell: (v) => v.r ?? "" },
                    ]}
                  />
                </>
              )}
              {tab === "months" && (
                <>
                  <TrendChart trend={d.trend} />
                  <MonthsTable trend={d.trend} />
                </>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function PartiesTable({ parties, toolbar, onRow }: { parties: Party[]; toolbar: React.ReactNode; onRow: (p: Party) => void }) {
  const sum = (f: (p: Party) => number) => parties.reduce((a, p) => a + f(p), 0);
  return (
    <div className="space-y-2">
      {toolbar}
      <SortTable
        rows={parties}
        rowKey={(p) => p.name}
        initial={{ key: "closing", dir: "desc" }}
        onRow={onRow}
        columns={[
          {
            key: "name",
            label: "Party",
            left: true,
            cell: (p) => (
              <>
                {p.name}
                {p.subGroup && <span className="ml-1 rounded bg-muted px-1 text-xs text-muted-foreground">{p.subGroup}</span>}
                {p.age.d90 > 0 && (p.dueDays == null || p.dueDays > 60) && <span className="ml-1 rounded bg-red-100 px-1 text-xs text-red-800 dark:bg-red-950 dark:text-red-200">chase</span>}
              </>
            ),
          },
          { key: "opening", label: "Opening", cell: (p) => num(p.opening) },
          { key: "netSales", label: "Sales", cell: (p) => num(p.netSales) },
          { key: "receipts", label: "Received", cell: (p) => num(p.receipts) },
          { key: "other", label: "Other credits", title: "Credit notes, discounts, journals", val: (p) => p.otherCr + p.returns - p.otherDr, cell: (p) => num(p.otherCr + p.returns - p.otherDr) },
          { key: "closing", label: "Outstanding", cell: (p) => <b>{num(p.closing)}</b> },
          { key: "a1", label: "0–30", val: (p) => p.age.d0_30, cell: (p) => num(p.age.d0_30) },
          { key: "a2", label: "31–60", val: (p) => p.age.d31_60, cell: (p) => num(p.age.d31_60) },
          { key: "a3", label: "61–90", val: (p) => p.age.d61_90, cell: (p) => <span className={p.age.d61_90 ? PACE_TEXT.warn : ""}>{num(p.age.d61_90)}</span> },
          { key: "a4", label: "90+", val: (p) => p.age.d90, cell: (p) => <span className={p.age.d90 ? PACE_TEXT.bad : ""}>{num(p.age.d90)}</span> },
          {
            key: "lastReceipt",
            label: "Last receipt",
            val: (p) => p.lastReceipt ?? "",
            cell: (p) =>
              p.lastReceipt ? (
                <>
                  {dtShort(p.lastReceipt)} <span className="text-muted-foreground">({p.dueDays}d)</span>
                </>
              ) : (
                <span className="text-muted-foreground">none</span>
              ),
          },
          { key: "lastSale", label: "Last bill", val: (p) => p.lastSale ?? "", cell: (p) => dtShort(p.lastSale) },
        ]}
        foot={
          <tr>
            <td>Total ({parties.length})</td>
            <td>{num(sum((p) => p.opening))}</td>
            <td>{num(sum((p) => p.netSales))}</td>
            <td>{num(sum((p) => p.receipts))}</td>
            <td>{num(sum((p) => p.otherCr + p.returns - p.otherDr))}</td>
            <td>{num(sum((p) => p.closing))}</td>
            <td>{num(sum((p) => p.age.d0_30))}</td>
            <td>{num(sum((p) => p.age.d31_60))}</td>
            <td>{num(sum((p) => p.age.d61_90))}</td>
            <td>{num(sum((p) => p.age.d90))}</td>
            <td />
            <td />
          </tr>
        }
      />
    </div>
  );
}

function MonthsTable({ trend }: { trend: TrendMonth[] }) {
  const pctOf = (a: number, t: number | null) => (t ? (a / t) * 100 : null);
  return (
    <SortTable
      rows={trend}
      rowKey={(m) => m.month}
      initial={{ key: "month", dir: "desc" }}
      columns={[
        { key: "month", label: "Month", left: true, cell: (m) => monthName(m.month) },
        { key: "salesTarget", label: "Sales target", cell: (m) => short(m.salesTarget) },
        { key: "sales", label: "Net sales", cell: (m) => short(m.sales) },
        { key: "sp", label: "Sales %", val: (m) => pctOf(m.sales, m.salesTarget), cell: (m) => <Pct pct={pctOf(m.sales, m.salesTarget)} timeGone={100} /> },
        { key: "recoveryTarget", label: "Recovery target", cell: (m) => short(m.recoveryTarget) },
        { key: "recovery", label: "Recovered", cell: (m) => short(m.recovery) },
        { key: "rp", label: "Recovery %", val: (m) => pctOf(m.recovery, m.recoveryTarget), cell: (m) => <Pct pct={pctOf(m.recovery, m.recoveryTarget)} timeGone={100} /> },
      ]}
    />
  );
}

// ─── One party's ledger ─────────────────────────────────────────────────────

type PartyAnswer = Figures & {
  from: string;
  to: string;
  salesman: { id: string; companyId: string; branch: string; name: string };
  name: string;
  subGroup: string;
  entries: (Entry & { bal: number })[];
  months: { month: string; sales: number; recovery: number; closing: number }[];
};

export function PartyView({ per, today, sid, name, set, go, reloadKey }: { per: Period; today: string; sid: string; name: string; set: Set; go: Go; reloadKey: number }) {
  const { data: d, error } = useData<PartyAnswer>(`/api/city-motors/party?salesman=${encodeURIComponent(sid)}&name=${encodeURIComponent(name)}&from=${per.from}&to=${per.to}`, reloadKey);
  const [narration, setNarration] = useState(false);
  const a = d?.age;
  const totDr = d?.entries.reduce((x, e) => x + e.dr, 0) ?? 0;
  const totCr = d?.entries.reduce((x, e) => x + e.cr, 0) ?? 0;
  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm">
          <button type="button" className="text-primary hover:underline" onClick={() => go({ ...periodParams(per), ...(d ? { b: d.salesman.companyId } : {}) })}>
            All salesmen
          </button>
          {" › "}
          <button type="button" className="text-primary hover:underline" onClick={() => go({ view: "salesman", id: sid, ...periodParams(per) })}>
            {d?.salesman.name ?? "Salesman"}
          </button>
        </p>
        <h2 className="text-xl font-bold">{name}</h2>
        {d && (
          <p className="text-sm text-muted-foreground">
            Ledger in {d.salesman.branch} under {d.salesman.name}
            {d.subGroup ? ` › ${d.subGroup}` : ""}
          </p>
        )}
      </div>
      <PeriodBar per={per} today={today} set={set}>
        <Button variant="outline" size="sm" onClick={() => window.print()}>
          <Printer className="mr-1 h-4 w-4" /> Print
        </Button>
        {d && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              downloadCsv(`${d.name} ledger ${per.from} to ${per.to}.csv`, [
                ["Date", "Particulars", "Vch type", "Vch no.", "Debit", "Credit", "Balance", "Narration"],
                [per.from, "Opening balance", "", "", d.opening > 0 ? d.opening : "", d.opening < 0 ? -d.opening : "", d.opening, ""],
                ...d.entries.map((e) => [e.d, e.p, e.t, e.n, e.dr || "", e.cr || "", e.bal, e.r ?? ""]),
                ["", "Closing balance", "", "", "", "", d.closing, ""],
              ])
            }
          >
            <Download className="mr-1 h-4 w-4" /> Excel (CSV)
          </Button>
        )}
      </PeriodBar>
      {error && <p className="text-destructive">{error}</p>}
      {!d || !a ? (
        !error && <Skeleton className="h-96 w-full" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Box title="Opening" value={drcr(d.opening)} note={`on ${dt(per.from)}`} />
            <Box title="Sales" value={short(d.netSales)} note={`${num(d.bills)} bills · last bill ${dt(d.lastSale)}`} />
            <Box title="Received" value={short(d.receipts)} note={`last receipt ${dt(d.lastReceipt)}${d.dueDays != null ? ` (${d.dueDays} days)` : ""}`} />
            <Box
              title="Closing"
              value={drcr(d.closing)}
              note={
                <>
                  0–30 <b>{num(a.d0_30)}</b> · 31–60 <b>{num(a.d31_60)}</b> · 61–90 <b className={a.d61_90 ? PACE_TEXT.warn : ""}>{num(a.d61_90)}</b> · 90+ <b className={a.d90 ? PACE_TEXT.bad : ""}>{num(a.d90)}</b>
                  <br />
                  Ageing takes payments against the oldest bills first
                </>
              }
            />
          </div>
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
              <div>
                <CardTitle className="text-base">Ledger vouchers</CardTitle>
                <CardDescription>As in Tally (Display › Account Books › Ledger)</CardDescription>
              </div>
              <label className="flex items-center gap-2 text-sm print:hidden">
                <input type="checkbox" checked={narration} onChange={(e) => setNarration(e.target.checked)} /> Narration
              </label>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-sm [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-2">
                <thead>
                  <tr className="border-y bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="text-left">Date</th>
                    <th className="text-left">Particulars</th>
                    <th className="text-left">Vch type</th>
                    <th className="text-left">Vch no.</th>
                    <th className="text-right">Debit</th>
                    <th className="text-right">Credit</th>
                    <th className="text-right">Balance</th>
                  </tr>
                </thead>
                <tbody className="tabular-nums [&_td:nth-child(n+5)]:text-right">
                  <tr className="border-b">
                    <td className="whitespace-nowrap">{dt(per.from)}</td>
                    <td className="italic">Opening balance</td>
                    <td />
                    <td />
                    <td>{d.opening > 0 ? num(d.opening) : ""}</td>
                    <td>{d.opening < 0 ? num(-d.opening) : ""}</td>
                    <td className="whitespace-nowrap">{drcr(d.opening)}</td>
                  </tr>
                  {d.entries.map((e, i) => (
                    <tr key={i} className="border-b">
                      <td className="whitespace-nowrap">{dt(e.d)}</td>
                      <td>
                        {e.p}
                        {narration && e.r && <div className="text-xs text-muted-foreground">{e.r}</div>}
                      </td>
                      <td className="whitespace-nowrap">{e.t}</td>
                      <td className="whitespace-nowrap">{e.n}</td>
                      <td>{e.dr ? num(e.dr) : ""}</td>
                      <td>{e.cr ? num(e.cr) : ""}</td>
                      <td className="whitespace-nowrap">{drcr(e.bal)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-muted/40 font-semibold tabular-nums [&_td:nth-child(n+5)]:text-right">
                  <tr>
                    <td />
                    <td>Current total</td>
                    <td />
                    <td />
                    <td>{num(totDr)}</td>
                    <td>{num(totCr)}</td>
                    <td />
                  </tr>
                  <tr>
                    <td />
                    <td>Closing balance</td>
                    <td />
                    <td />
                    <td />
                    <td />
                    <td className="whitespace-nowrap">{drcr(d.closing)}</td>
                  </tr>
                </tfoot>
              </table>
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Month by month</CardTitle>
            </CardHeader>
            <CardContent>
              <SortTable
                rows={d.months}
                rowKey={(m) => m.month}
                initial={{ key: "month", dir: "desc" }}
                columns={[
                  { key: "month", label: "Month", left: true, cell: (m) => monthName(m.month) },
                  { key: "sales", label: "Sales", cell: (m) => num(m.sales) },
                  { key: "recovery", label: "Received", cell: (m) => num(m.recovery) },
                  { key: "closing", label: "Closing", cell: (m) => drcr(m.closing) },
                ]}
              />
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function Box({ title, value, note }: { title: string; value: React.ReactNode; note: React.ReactNode }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <p className="my-1 text-2xl font-bold tabular-nums">{value}</p>
      <p className={cn("text-sm text-muted-foreground [&_b]:text-foreground")}>{note}</p>
    </div>
  );
}
