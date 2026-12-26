"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { FiledBill } from "@/lib/gst-read/detail";
import { addHeads } from "@/lib/gst-read/types";
import { monthLabel, type PeriodResult } from "@/lib/gst-read/working";
import { billList, type BillSection } from "@/lib/gstr9-bills";
import { GST_STATES } from "@/lib/gst-states";
import { HeadsTd, HeadsTh, money } from "./cells";
import { loadDetailDocs } from "./tally-pull";

// The bills behind a GSTR-1 / 1A figure (lib/gstr9-bills.ts)

// Which job's bills, as read at (null: the JSONs are not read yet)
export interface BillsOf {
  jobId: string;
  builtAt: string | null;
}

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const TYPE: Record<FiledBill["s"], string> = { b2b: "B2B", b2cl: "B2C large", exp: "Export", cdnr: "B2B", cdnur: "Unregistered", b2cs: "B2C (month's total)", nil: "Exempt / nil / non-GST (month's total)" };
const FORM: Record<FiledBill["f"], string> = { "1": "GSTR-1", "1A": "GSTR-1A", IFF: "IFF" };
const SPECIAL: Record<string, string> = { SEWP: "SEZ with tax", SEWOP: "SEZ without tax", DE: "Deemed export" };
const typeOf = (b: FiledBill) => `${SPECIAL[b.typ ?? ""] ?? TYPE[b.s]}${b.rc ? " · RCM" : ""}`;
// Bills shown at first in a section
const FIRST = 200;

// Kept while the page is open: the same file serves every figure
let cache: { key: string; bills: Promise<FiledBill[]> } | null = null;
function loadBills({ jobId, builtAt }: BillsOf): Promise<FiledBill[]> {
  const key = `${jobId}|${builtAt}`;
  if (cache?.key !== key) {
    const bills = loadDetailDocs(jobId).then((d) => {
      if (!d.bills) throw new Error('The JSONs were read before bills were kept return by return: press "Read everything again"');
      return d.bills;
    });
    cache = { key, bills };
    bills.catch(() => {
      if (cache?.bills === bills) cache = null;
    });
  }
  return cache.bills;
}

function Section({ s, find }: { s: BillSection; find: string }) {
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const q = find.trim().toLowerCase();
  const list = q ? s.bills.filter((b) => [b.n, b.o, b.g, day(b.d), typeOf(b), FORM[b.f]].some((x) => x?.toLowerCase().includes(q))) : s.bills;
  const shown = all ? list : list.slice(0, FIRST);
  const amend = s.key === "amend";
  return (
    <div className="rounded-md border text-xs">
      <button type="button" className="flex w-full items-center gap-1.5 bg-muted/50 px-3 py-2 text-left text-sm font-semibold" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {s.sign === -1 ? "Less: " : ""}
        {s.label} ({q ? `${list.length} of ${s.bills.length}` : s.bills.length})
        <span className="ml-auto tabular-nums">Taxable {money(s.total.taxable)}</span>
      </button>
      {open && (
        <div className="max-h-96 overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                {["Return", "Date", amend ? "Number (original)" : "Number", "GSTIN / place", "Type"].map((x) => (
                  <th key={x} className="px-2 py-1 text-left font-medium">
                    {x}
                  </th>
                ))}
                <HeadsTh cess />
              </tr>
            </thead>
            <tbody>
              {shown.map((b, i) => (
                <tr key={i} className="border-b">
                  <td className="whitespace-nowrap px-2 py-0.5">
                    {FORM[b.f]} {monthLabel(b.m)}
                  </td>
                  <td className="whitespace-nowrap px-2 py-0.5">{b.s === "b2cs" || b.s === "nil" ? monthLabel(b.d.slice(0, 7)) : day(b.d)}</td>
                  <td className="px-2 py-0.5">
                    {b.n ?? ""}
                    {b.o && b.o !== b.n ? ` (${b.o})` : ""}
                  </td>
                  <td className="whitespace-nowrap px-2 py-0.5">{b.g ? <span className="font-mono">{b.g}</span> : b.pos ? (GST_STATES[b.pos] ?? b.pos) : ""}</td>
                  <td className="whitespace-nowrap px-2 py-0.5">{typeOf(b)}</td>
                  {b.h ? (
                    <HeadsTd h={b.h} cess />
                  ) : (
                    <td colSpan={5} className="px-2 py-0.5 text-right text-muted-foreground">
                      now taxable {money(b.now?.taxable)}; its original is not in a return read
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
            <tfoot className="sticky bottom-0 bg-background">
              <tr className="border-t font-semibold">
                <td colSpan={5} className="px-2 py-1">
                  {q ? "Total of the bills found" : "Total"}
                </td>
                <HeadsTd h={q ? addHeads(...list.map((b) => b.h)) : s.total} cess />
              </tr>
            </tfoot>
          </table>
          {shown.length < list.length && (
            <button type="button" className="px-3 py-2 font-medium text-sky-700 hover:underline dark:text-sky-400" onClick={() => setAll(true)}>
              Show all {list.length} bills
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function BillsPanel({ of, periods }: { of: BillsOf; periods: PeriodResult[] }) {
  const { jobId, builtAt } = of;
  const [bills, setBills] = useState<FiledBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [find, setFind] = useState("");
  useEffect(() => {
    let gone = false;
    setBills(null);
    setError(null);
    if (!builtAt) {
      setError("The GSTR-1 JSONs are not read yet: they are read by themselves once saved");
      return;
    }
    loadBills({ jobId, builtAt })
      .then((b) => !gone && setBills(b))
      .catch((e) => !gone && setError(e instanceof Error ? e.message : "The bills could not be loaded"));
    return () => {
      gone = true;
    };
  }, [jobId, builtAt]);
  const list = useMemo(() => (bills ? billList(bills, periods) : null), [bills, periods]);
  const saved = periods.some((p) => p.rows.net_after_1a);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold">Bill-wise: GSTR-1 and GSTR-1A as filed</div>
        {list && list.sections.length > 0 && (
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a bill number, GSTIN or date" aria-label="Find a bill" className="h-8 w-64 rounded border border-input bg-background px-2 text-xs focus:outline-none focus:ring-1 focus:ring-ring" />
        )}
      </div>
      {error && <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">{error}</p>}
      {!error && !list && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading the bills…
        </p>
      )}
      {list && !saved && <p className="text-xs text-muted-foreground">No GSTR-1 or GSTR-1A of this period is saved: upload it on the Returns tab.</p>}
      {list && saved && (
        <>
          {list.sections.map((s) => (
            <Section key={s.key} s={s} find={find} />
          ))}
          {list.sections.some((s) => s.bills.some((b) => b.s === "b2cs")) && <p className="text-xs text-muted-foreground">B2C sales are filed on the portal as the month&apos;s total for each state, without bill numbers, so they are shown that way.</p>}
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="px-2 py-1 text-left font-medium">How the bills add up</th>
                  <HeadsTh cess />
                </tr>
              </thead>
              <tbody>
                {list.sections.map((s) => (
                  <tr key={s.key} className="border-b">
                    <td className="px-2 py-1">
                      {s.sign === -1 ? "Less: " : ""}
                      {s.label}
                    </td>
                    <HeadsTd h={s.total} cess />
                  </tr>
                ))}
                {list.gaps.map((g) => (
                  <tr key={g.label} className="border-b text-amber-800 dark:text-amber-300">
                    <td className="px-2 py-1">
                      Not bill by bill: {g.label}
                      <div className="text-[11px]">{g.why}</div>
                    </td>
                    <HeadsTd h={g.h} cess />
                  </tr>
                ))}
                <tr className="bg-muted/50 font-semibold">
                  <td className="px-2 py-1">Net sales as per GSTR-1 + 1A</td>
                  <HeadsTd h={list.net} cess />
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function BillsDialog({ of, periods, title, onClose }: { of: BillsOf; periods: PeriodResult[] | null; title: string; onClose: () => void }) {
  return (
    <Dialog open={!!periods} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl [&>*]:min-w-0">
        <DialogHeader>
          <DialogTitle>Bills behind this figure</DialogTitle>
          <DialogDescription>{title}</DialogDescription>
        </DialogHeader>
        {periods && <BillsPanel of={of} periods={periods} />}
      </DialogContent>
    </Dialog>
  );
}
