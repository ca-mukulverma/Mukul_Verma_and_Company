"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Download, Loader2, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

// GSTR-2B on the client's page (see docs/GST_CHAIN.md#on-the-clients-page):
// open any month's reconciliation (the same one Compliance's GSTR-3B uses),
// and the client's running bills record: bills to enter in Tally, bills the
// suppliers haven't reported, ITC deferred. Each finalised reconciliation
// adds new bills and closes the ones it now finds; staff can also close them.

interface Month { id: string; month: string; savedAt: string | null; finalisedAt: string | null; finalisedBy: string | null; filesDeleted: boolean }
interface Bill {
  id: string;
  list: "TO_ENTER" | "NOT_IN_2B" | "DEFERRED";
  gstin: string;
  supplier: string | null;
  docNo: string;
  docDate: string | null;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  firstMonth: string;
  lastMonth: string;
  done: boolean;
  doneAt: string | null;
  doneHow: string | null;
  doneBy: string | null;
}

const LISTS = [
  { key: "TO_ENTER", label: "To enter in Tally", hint: "In GSTR-2B, not in the books. Closes by itself when a later reconciliation finds it in the purchase register." },
  { key: "NOT_IN_2B", label: "Not in GSTR-2B yet", hint: "In the books, not reported by the supplier. Closes by itself when a later 2B shows it." },
  { key: "DEFERRED", label: "ITC deferred", hint: "ITC deferred (4B(2)). Closes when a GSTR-3B reclaims it (4D(1))." },
  { key: "DONE", label: "Done (6 months)", hint: "Closed in the last 6 months." },
] as const;

const money = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthName = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
};
const lastMonth = () => {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};

export function ClientGst2bTab({ clientId }: { clientId: string }) {
  const [month, setMonth] = useState(lastMonth());
  const [months, setMonths] = useState<Month[] | null>(null);
  const [bills, setBills] = useState<Bill[]>([]);
  const [list, setList] = useState<(typeof LISTS)[number]["key"]>("TO_ENTER");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await axios.get(`/api/clients/${clientId}/gst2b`, { params: list === "DONE" ? { done: 1 } : {} });
      setMonths(data.months);
      setBills(data.bills);
      setPicked(new Set());
    } catch {
      toast.error("Could not load the GSTR-2B record");
      setMonths([]);
    }
  }, [clientId, list]);
  useEffect(() => {
    load();
  }, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return bills
      .filter((b) => (list === "DONE" ? b.done : b.list === list && !b.done))
      .filter((b) => !s || [b.supplier, b.gstin, b.docNo].some((x) => (x ?? "").toLowerCase().includes(s)));
  }, [bills, list, q]);
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    bills.filter((b) => !b.done).forEach((b) => (c[b.list] = (c[b.list] ?? 0) + 1));
    return c;
  }, [bills]);
  const tax = (b: Bill) => b.igst + b.cgst + b.sgst;

  const mark = async (action: "done" | "undo") => {
    if (!picked.size) return;
    setBusy(true);
    try {
      await axios.post(`/api/clients/${clientId}/gst2b`, { action, ids: [...picked] });
      toast.success(action === "done" ? "Marked done" : "Opened again");
      await load();
    } catch {
      toast.error("Not saved");
    } finally {
      setBusy(false);
    }
  };

  const download = () => {
    const head = ["Supplier", "GSTIN", "Invoice no.", "Date", "Taxable", "IGST", "CGST", "SGST", "Total tax", "First seen (2B month)", list === "DONE" ? "Closed" : "Last seen"];
    const rows = shown.map((b) => [b.supplier ?? "", b.gstin, b.docNo, b.docDate ?? "", b.taxable, b.igst, b.cgst, b.sgst, tax(b), b.firstMonth, list === "DONE" ? `${b.doneHow ?? ""} ${b.doneAt?.slice(0, 10) ?? ""}` : b.lastMonth]);
    const csv = [head, ...rows].map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${LISTS.find((l) => l.key === list)!.label}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  if (!months) return <Loader2 className="mx-auto mt-6 h-5 w-5 animate-spin" />;
  const hint = LISTS.find((l) => l.key === list)!.hint;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
        <div>
          <p className="text-sm font-medium">GSTR-2B reconciliation</p>
          <p className="text-xs text-muted-foreground">The same month&apos;s reconciliation as in Compliance (GSTR-3B).</p>
        </div>
        <div className="ml-auto flex items-end gap-2">
          <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-40" aria-label="2B month" />
          <Button asChild disabled={!month}>
            <a href={`/api/gst-tools/open?kind=GSTR2B&client=${clientId}&month=${month}`} target="_blank" rel="noopener">
              <Scale className="mr-1 h-4 w-4" /> Open 2B
            </a>
          </Button>
        </div>
        {months.length > 0 && (
          <div className="flex w-full flex-wrap gap-1.5 pt-1">
            {months.map((m) => (
              <a
                key={m.id}
                href={`/api/gst-tools/open?kind=GSTR2B&client=${clientId}&month=${m.month}`}
                target="_blank"
                rel="noopener"
                className={cn(
                  "rounded border px-2 py-0.5 text-xs hover:bg-muted",
                  m.finalisedAt ? "border-emerald-300 text-emerald-800 dark:text-emerald-300" : "border-amber-300 text-amber-800 dark:text-amber-300"
                )}
                title={m.finalisedAt ? `Finalised${m.finalisedBy ? ` by ${m.finalisedBy}` : ""}` : "In progress"}
              >
                {monthName(m.month)} {m.finalisedAt ? "✓" : "…"}
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {LISTS.map((l) => (
            <Button key={l.key} size="sm" variant={list === l.key ? "default" : "outline"} onClick={() => setList(l.key)}>
              {l.label}
              {l.key !== "DONE" && counts[l.key] ? <span className="ml-1 rounded bg-background/20 px-1 text-xs">{counts[l.key]}</span> : null}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{hint}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Input placeholder="Supplier, GSTIN or invoice" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
          <Button size="sm" variant="outline" onClick={download} disabled={!shown.length}>
            <Download className="mr-1 h-4 w-4" /> Download
          </Button>
          {list !== "DONE" ? (
            <Button size="sm" onClick={() => mark("done")} disabled={!picked.size || busy}>Mark done ({picked.size})</Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => mark("undo")} disabled={!picked.size || busy}>Open again ({picked.size})</Button>
          )}
          <span className="text-xs text-muted-foreground">
            {shown.length} bill(s) · tax {money(shown.reduce((a, b) => a + tax(b), 0))}
          </span>
        </div>
        <div className="max-h-[480px] overflow-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-muted text-xs">
              <tr>
                <th className="w-8 p-2">
                  <Checkbox
                    checked={shown.length > 0 && shown.every((b) => picked.has(b.id))}
                    onCheckedChange={(v) => setPicked(v ? new Set(shown.map((b) => b.id)) : new Set())}
                    aria-label="Select all"
                  />
                </th>
                <th className="p-2 text-left">Supplier</th>
                <th className="p-2 text-left">Invoice</th>
                <th className="p-2 text-right">Taxable</th>
                <th className="p-2 text-right">Tax</th>
                <th className="p-2 text-left">{list === "DONE" ? "Closed" : "2B month"}</th>
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 1000).map((b) => (
                <tr key={b.id} className="border-t">
                  <td className="p-2">
                    <Checkbox
                      checked={picked.has(b.id)}
                      onCheckedChange={(v) => setPicked((p) => { const n = new Set(p); if (v) n.add(b.id); else n.delete(b.id); return n; })}
                      aria-label={`Select ${b.docNo}`}
                    />
                  </td>
                  <td className="p-2">{b.supplier ?? "—"}<div className="text-xs text-muted-foreground">{b.gstin}</div></td>
                  <td className="p-2">{b.docNo}<div className="text-xs text-muted-foreground">{b.docDate ?? ""}</div></td>
                  <td className="p-2 text-right tabular-nums">{money(b.taxable)}</td>
                  <td className="p-2 text-right tabular-nums">{money(tax(b))}</td>
                  <td className="p-2 text-xs">
                    {list === "DONE"
                      ? `${b.list === "TO_ENTER" ? "Entered" : b.list === "NOT_IN_2B" ? "Reported" : "Reclaimed"} · ${b.doneHow ?? ""}${b.doneBy ? ` · ${b.doneBy}` : ""} · ${b.doneAt?.slice(0, 10) ?? ""}`
                      : `${monthName(b.firstMonth)}${b.lastMonth !== b.firstMonth ? ` → ${monthName(b.lastMonth)}` : ""}`}
                  </td>
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-sm text-muted-foreground">Nothing here.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
