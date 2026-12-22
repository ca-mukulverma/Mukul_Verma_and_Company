"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, FileSpreadsheet, Search, Send, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import * as D from "@/lib/sg-desk/desk";
import * as G from "@/lib/sg-desk/gstr-hsn";
import * as H from "@/lib/sg-desk/hsn";
import type { Batch, Bill } from "@/lib/sg-desk/types";
import { dmy, inr, monthName } from "@/lib/sg-desk/util";
import { cn } from "@/lib/utils";
import { ItemHsnDialog } from "./item-hsn-dialog";
import { BillEditor } from "./bill-editor";
import { attempt, download, useDesk } from "./use-desk";

const MONTH_KEY = "sg-desk-month";
const FILTERS = [
  ["open", "Not in Tally"],
  ["todo", "To check"],
  ["error", "Needs attention"],
  ["checked", "Checked"],
  ["posted", "In Tally"],
  ["all", "All"],
] as const;

export const STATUS_STYLE: Record<D.StatusCode, string> = {
  posted: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  checked: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200",
  error: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  todo: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
};

export function CheckPostTab() {
  const desk = useDesk();
  const months = D.months(desk.index);
  const [month, setMonth] = useState(() => (typeof window !== "undefined" && localStorage.getItem(MONTH_KEY)) || "");
  const m = months.includes(month) ? month : months[0] ?? "";
  const files = D.batchesOfMonth(desk.index, m);
  const [fileId, setFileId] = useState("");
  const fid = files.some((f) => f.id === fileId) ? fileId : files[0]?.id ?? "";
  const [batch, setBatch] = useState<Batch | null>(null);
  const [filter, setFilter] = useState<string>("open");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState("");
  const [busy, setBusy] = useState("");
  const [hsnOpen, setHsnOpen] = useState(false);
  const stop = useRef(false);
  const hsnInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (m) localStorage.setItem(MONTH_KEY, m);
  }, [m]);
  useEffect(() => {
    setBatch(null);
    if (fid) attempt(() => desk.batch(fid, true)).then((b) => setBatch(b ?? null));
  }, [fid, desk]);
  // the engine keeps the file up to date after each change
  const live = (fid && desk.batches.get(fid)) || batch;

  const rows = useMemo(() => {
    if (!live) return [];
    const needle = q.trim().toLowerCase();
    return live.bills
      .map((b) => ({ b, st: desk.status(b) }))
      .filter(({ b, st }) => {
        if (needle && !`${b.bill_no} ${b.party?.name} ${b.total}`.toLowerCase().includes(needle)) return false;
        if (filter === "all") return true;
        if (filter === "open") return st[0] !== "posted";
        return st[0] === filter;
      });
    // desk.version: redraw when bills change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, q, filter, desk, desk.version]);

  const current = live?.bills.find((b) => b.id === sel) ?? null;
  const next = (after: Bill) => {
    const list = live?.bills ?? [];
    const i = list.findIndex((b) => b.id === after.id);
    const n = [...list.slice(i + 1), ...list.slice(0, i)].find((b) => !b.posted && !b.checked);
    setSel(n?.id ?? after.id);
  };

  const hc = live?.kind === "credit" && !desk.client.hsnByItem ? D.creditHsnCheck(live) : null;
  const itemStop = live && desk.client.hsnByItem ? desk.hsnStop(live) : "";
  const counts = live ? live.bills.reduce((a, b) => ((a[desk.status(b)[0]] = (a[desk.status(b)[0]] ?? 0) + 1), a), {} as Record<string, number>) : {};

  const postAll = async () => {
    if (!live) return;
    const n = live.bills.filter((b) => b.checked && !b.posted).length;
    if (!confirm(`Enter ${n} checked bill(s) of '${live.filename}' in Tally now?`)) return;
    stop.current = false;
    setBusy("Starting");
    const out = await attempt(() => desk.postAll(live.id, setBusy, () => stop.current));
    setBusy("");
    if (out) {
      const bad = out.filter(([ok]) => !ok);
      if (bad.length) toast.error(`${out.length - bad.length} entered, ${bad.length} not:\n` + bad.map(([, t]) => t).join("\n"), { duration: 30_000 });
      else toast.success(`${out.length} bill(s) entered in Tally`);
    }
  };
  const checkTally = async () => {
    setBusy("Reading Tally");
    const r = await attempt(() => desk.checkAgainstTally(m, setBusy));
    setBusy("");
    if (r && r.missing.length) toast.warning(r.message, { duration: 20_000 });
    else if (r) toast.success(r.message, { duration: 20_000 });
  };
  const loadHsn = async (f: File | undefined) => {
    if (!f || !live) return;
    setBusy("Reading the HSN sheet");
    const r = await attempt(() => desk.loadHsnSheet(live.id, f));
    setBusy("");
    if (hsnInput.current) hsnInput.current.value = "";
    if (r?.ok) toast.success("HSN sheet loaded and it matches the bills");
    else if (r) toast.warning(r.message, { duration: 20_000 });
  };

  if (!desk.index.length) return <p className="p-4 text-sm text-muted-foreground">No bills yet – bring in the GSTR-1 Excel or the cash memos first.</p>;

  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3 text-sm">
          <span>Month</span>
          <select className="rounded border bg-background px-2 py-1" value={m} onChange={(e) => setMonth(e.target.value)}>
            {months.map((x) => (
              <option key={x} value={x}>
                {monthName(x)}
              </option>
            ))}
          </select>
          <span>File</span>
          <select className="max-w-xs rounded border bg-background px-2 py-1" value={fid} onChange={(e) => setFileId(e.target.value)}>
            {files.map((f) => (
              <option key={f.id} value={f.id}>
                {f.kind === "credit" ? "Credit" : "Cash"}: {f.filename} ({f.count})
              </option>
            ))}
          </select>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" onClick={postAll} disabled={!!busy || !live?.bills.some((b) => b.checked && !b.posted)}>
              <Send className="mr-1 h-4 w-4" /> Enter all checked in Tally
            </Button>
            {busy.startsWith("Entering") && (
              <Button size="sm" variant="outline" onClick={() => (stop.current = true)}>
                Stop
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={!!busy} onClick={checkTally}>
              <ShieldCheck className="mr-1 h-4 w-4" /> Check against Tally
            </Button>
            <Button size="sm" variant="outline" onClick={() => setHsnOpen(true)}>
              <FileSpreadsheet className="mr-1 h-4 w-4" /> {desk.client.hsnByItem ? "HSN by stock item" : "HSN summary (B2B + B2C)"}
            </Button>
            <Button size="sm" variant="outline" disabled={!live} onClick={() => live && attempt(async () => download(await desk.batchXml(live.id), `${desk.client.short}_${live.kind}_${live.id}.xml`))}>
              <Download className="mr-1 h-4 w-4" /> Tally import file
            </Button>
          </div>
          {busy && <div className="w-full text-xs text-muted-foreground">{busy} …</div>}
        </CardContent>
      </Card>

      {hc && (
        <div className={cn("flex flex-wrap items-center gap-2 rounded border p-2 text-sm", hc.ok ? "border-emerald-300" : "border-amber-400 bg-amber-50 dark:bg-amber-950/30")}>
          <span>{hc.ok ? "HSN sheet matches the credit bills." : hc.message}</span>
          <input ref={hsnInput} type="file" accept=".xlsx,.xlsm" className="hidden" onChange={(e) => loadHsn(e.target.files?.[0])} />
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => hsnInput.current?.click()}>
            Load HSN sheet
          </Button>
        </div>
      )}

      {itemStop && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-amber-400 bg-amber-50 p-2 text-sm dark:bg-amber-950/30">
          <span>{itemStop}</span>
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setHsnOpen(true)}>
            HSN by stock item
          </Button>
        </div>
      )}

      <div className="grid gap-3 lg:grid-cols-[minmax(280px,380px)_1fr]">
        <Card className="h-fit">
          <CardContent className="space-y-2 p-2">
            <div className="flex flex-wrap gap-1">
              {FILTERS.map(([k, label]) => (
                <button key={k} onClick={() => setFilter(k)} className={cn("rounded px-2 py-0.5 text-xs", filter === k ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  {label}
                  {k !== "all" && k !== "open" && counts[k] ? ` ${counts[k]}` : ""}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Bill no., party, amount" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!live ? (
              <p className="p-2 text-sm text-muted-foreground">Loading…</p>
            ) : (
              <div className="max-h-[70vh] overflow-auto">
                <table className="w-full text-xs">
                  <tbody>
                    {rows.map(({ b, st }) => (
                      <tr key={b.id} onClick={() => setSel(b.id)} className={cn("cursor-pointer border-t hover:bg-muted/50", b.id === sel && "bg-muted")}>
                        <td className="py-1 pl-1 font-medium">{b.bill_no || "(no no.)"}</td>
                        <td>{b.date ? dmy(b.date) : ""}</td>
                        <td className="max-w-[9rem] truncate" title={b.party?.name}>
                          {b.party?.name}
                        </td>
                        <td className="text-right">{inr(b.total)}</td>
                        <td className="pl-1">
                          <span className={cn("whitespace-nowrap rounded px-1", STATUS_STYLE[st[0]])}>{st[1].replace(/ - .*/, "")}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <p className="p-2 text-sm text-muted-foreground">No bill here.</p>}
              </div>
            )}
          </CardContent>
        </Card>
        <div>
          {current && live ? (
            <BillEditor key={current.id} bill={current} batch={live} onNext={next} />
          ) : (
            <Card>
              <CardContent className="p-6 text-sm text-muted-foreground">Pick a bill on the left to check it against the hard copy.</CardContent>
            </Card>
          )}
        </div>
      </div>
      {desk.client.hsnByItem ? (
        <ItemHsnDialog
          open={hsnOpen}
          onOpenChange={setHsnOpen}
          month={m}
          onBill={(b) => {
            setFileId(b.batch_id);
            setFilter("all");
            setQ("");
            setSel(b.id);
            setHsnOpen(false);
          }}
        />
      ) : (
        <HsnDialog open={hsnOpen} onOpenChange={setHsnOpen} months={months} month={m} />
      )}
    </div>
  );
}

function HsnDialog({ open, onOpenChange, months, month }: { open: boolean; onOpenChange: (v: boolean) => void; months: string[]; month: string }) {
  const desk = useDesk();
  const [mm, setMm] = useState(month);
  const [w, setW] = useState<Awaited<ReturnType<typeof desk.hsnWorking>> | null>(null);
  useEffect(() => {
    if (open) setMm(month);
  }, [open, month]);
  useEffect(() => {
    setW(null);
    if (open && mm) attempt(() => desk.hsnWorking(mm)).then((x) => setW(x ?? null));
  }, [open, mm, desk]);
  const f = (v: number) => inr(v);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl">
        <DialogHeader>
          <DialogTitle>HSN summary for GSTR-1 (Table 12, B2B and B2C)</DialogTitle>
        </DialogHeader>
        <div className="flex items-center gap-2 text-sm">
          Month
          <select className="rounded border bg-background px-2 py-1" value={mm} onChange={(e) => setMm(e.target.value)}>
            {months.map((x) => (
              <option key={x} value={x}>
                {monthName(x)}
              </option>
            ))}
          </select>
          {w && (
            <Badge variant={w.ok ? "default" : "destructive"} className="ml-2">
              {w.ok ? "Bills and HSN match" : "Does not match yet"}
            </Badge>
          )}
          <Button size="sm" className="ml-auto" disabled={!w?.rows.length} onClick={() => attempt(async () => download(await desk.hsnSave(mm), `SG_HSN_B2B_B2C_${mm}.xlsx`), "Saved")}>
            <Download className="mr-1 h-4 w-4" /> Save Excel
          </Button>
        </div>
        {!w ? (
          <p className="text-sm text-muted-foreground">Working…</p>
        ) : (
          <div className="space-y-2 text-sm">
            {[...w.credit.map((c) => ["Credit", c.batch.filename, c.check.message] as const), ...w.cash.map((c) => ["Cash", c.batch.filename, c.check.message] as const)]
              .filter(([, , msg]) => msg)
              .map(([k, name, msg], i) => (
                <div key={i} className="rounded border border-amber-300 p-2 text-amber-700 dark:text-amber-300">
                  {k} – {name}: {msg}
                </div>
              ))}
            {Object.keys(w.diff).length > 0 && <div className="text-destructive">{H.explain(w.diff, "bills", "HSN")}</div>}
            {w.ret.problems.length > 0 && (
              <div className="rounded border border-destructive p-2 text-destructive">
                <div className="font-medium">To correct before filing</div>
                {w.ret.problems.map((p, i) => (
                  <div key={i}>{p}</div>
                ))}
              </div>
            )}
            {[...w.tieNotes, ...w.ret.notes].length > 0 && (
              <details className="rounded border p-2 text-amber-700 dark:text-amber-300">
                <summary>{w.tieNotes.length + w.ret.notes.length} point(s) to look at</summary>
                {[...w.tieNotes, ...w.ret.notes].map((p, i) => (
                  <div key={i}>{p}</div>
                ))}
              </details>
            )}
            <div className="max-h-[55vh] overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-background text-left text-muted-foreground">
                  <tr>
                    <th>HSN</th>
                    <th>Description</th>
                    <th>UQC</th>
                    <th className="text-right">Qty</th>
                    <th className="text-right">Rate</th>
                    <th className="text-right">Taxable</th>
                    <th className="text-right">IGST</th>
                    <th className="text-right">CGST</th>
                    <th className="text-right">SGST</th>
                  </tr>
                </thead>
                {G.KINDS.map((kind) => {
                  const lines = w.ret[kind];
                  const t = G.lineTotals(lines);
                  const b = w.tie.find((x) => x.kind === kind)?.bills ?? {};
                  return (
                    <tbody key={kind}>
                      <tr className="border-t bg-muted/50 font-medium">
                        <td colSpan={9}>
                          {G.KIND_NAMES[kind]} – {lines.length} line(s)
                        </td>
                      </tr>
                      {lines.map((r, i) => (
                        <tr key={i} className={cn("border-t", r.notes.length && "text-amber-700 dark:text-amber-300")} title={r.notes.join("; ")}>
                          <td>{r.hsn || "—"}</td>
                          <td className="max-w-[14rem] truncate">{r.desc}</td>
                          <td>{r.uqc}</td>
                          <td className="text-right">{r.qty}</td>
                          <td className="text-right">{r.rate}%</td>
                          <td className="text-right">{f(r.taxable)}</td>
                          <td className="text-right">{f(r.igst)}</td>
                          <td className="text-right">{f(r.cgst)}</td>
                          <td className="text-right">{f(r.sgst)}</td>
                        </tr>
                      ))}
                      <tr className="border-t font-medium">
                        <td colSpan={5}>Total {kind.toUpperCase()} HSN</td>
                        {(["taxable", "igst", "cgst", "sgst"] as const).map((k) => (
                          <td key={k} className="text-right">
                            {f(t[k])}
                          </td>
                        ))}
                      </tr>
                      <tr className="font-medium text-muted-foreground">
                        <td colSpan={5}>{kind.toUpperCase()} bills</td>
                        {(["taxable", "igst", "cgst", "sgst"] as const).map((k) => (
                          <td key={k} className="text-right">
                            {f(b[k] ?? 0)}
                          </td>
                        ))}
                      </tr>
                    </tbody>
                  );
                })}
              </table>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
