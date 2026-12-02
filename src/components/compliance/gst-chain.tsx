"use client";

import { useEffect, useState } from "react";
import axios from "axios";
import { CheckCircle2, FileSpreadsheet, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// In a GSTR-3B item's window: each month's GSTR-2B reconciliation and the
// GSTR-3B workbench (see docs/GST_CHAIN.md). In a filed GSTR-1 / GSTR-3B: the
// workbench's figures against the filed return's (read from its PDF), with
// any difference highlighted.

interface Status {
  twoB?: { month: string; id: string | null; savedAt: string | null; finalisedAt: string | null }[];
  threeB?: { id: string; savedAt: string | null; finalisedAt: string | null } | null;
  working?: Record<string, number> | null;
}

const FIELDS: Record<string, { key: string; label: string }[]> = {
  GSTR1: [
    { key: "taxable", label: "Taxable value" },
    { key: "tax", label: "Total tax" },
  ],
  GSTR3B: [
    { key: "taxable", label: "Outward taxable value (3.1a)" },
    { key: "outputTax", label: "Outward tax" },
    { key: "itcClaimed", label: "ITC claimed (4C)" },
    { key: "rcmTax", label: "RCM tax" },
    { key: "cashPaid", label: "Tax paid in cash" },
  ],
};

const monthName = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
};
const amount = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Stage({ savedAt, finalisedAt }: { savedAt: string | null; finalisedAt: string | null }) {
  const [text, cls] = finalisedAt
    ? ["Finalised", "border-emerald-300 bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"]
    : savedAt
      ? ["In progress", "border-amber-300 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"]
      : ["Not started", "text-muted-foreground"];
  return <span className={cn("rounded border px-1.5 py-0.5 text-xs", cls)}>{text}</span>;
}

export function GstChain({
  item,
}: {
  item: { id: string; clientId: string; kind: string; status: string; historical: boolean; figures: Record<string, number> };
}) {
  const [status, setStatus] = useState<Status | null>(null);
  const filed = item.status === "filed" || item.status === "completed";
  const relevant = item.kind === "GSTR3B" || (item.kind === "GSTR1" && filed);

  useEffect(() => {
    if (!relevant) return;
    let live = true;
    axios
      .get("/api/gst-tools/status", { params: { item: item.id } })
      .then(({ data }) => live && setStatus(data))
      .catch(() => live && setStatus({}));
    return () => {
      live = false;
    };
  }, [item.id, item.status, relevant]);

  if (!relevant || item.historical) return null;
  return (
    <div className="space-y-3">
      {item.kind === "GSTR3B" && (
        <div className="space-y-2 rounded-md border p-3 text-sm" data-showme="gst-chain">
          <p className="font-medium">GSTR-2B reconciliation → GSTR-3B</p>
          <p className="text-xs text-muted-foreground">
            Each month&apos;s 2B against the purchase register (ITC and RCM choices, lists to send), then the 3B fills itself from the GSTR-1 working and the finalised 2B.
          </p>
          {(status?.twoB ?? []).map((m) => (
            <div key={m.month} className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                GSTR-2B {monthName(m.month)} <Stage savedAt={m.savedAt} finalisedAt={m.finalisedAt} />
              </span>
              <Button size="sm" variant="outline" asChild>
                <a href={`/api/gst-tools/open?kind=GSTR2B&client=${item.clientId}&month=${m.month}`} target="_blank" rel="noopener">
                  <Scale className="mr-1 h-4 w-4" /> {filed ? "View" : "Open"} 2B reconciliation
                </a>
              </Button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            <span className="flex items-center gap-2">
              GSTR-3B workbench <Stage savedAt={status?.threeB?.savedAt ?? null} finalisedAt={status?.threeB?.finalisedAt ?? null} />
            </span>
            <Button size="sm" variant={filed ? "outline" : "default"} asChild>
              <a href={`/api/gst-tools/open?kind=GSTR3B&item=${item.id}`} target="_blank" rel="noopener">
                <FileSpreadsheet className="mr-1 h-4 w-4" /> {filed ? "View final working" : "Open GSTR-3B Workbench"}
              </a>
            </Button>
          </div>
        </div>
      )}
      {filed && status && <WorkingVsFiled kind={item.kind} working={status.working ?? null} filed={item.figures} />}
    </div>
  );
}

function WorkingVsFiled({ kind, working, filed }: { kind: string; working: Record<string, number> | null; filed: Record<string, number> }) {
  const fields = FIELDS[kind] ?? [];
  const hasFiled = fields.some((f) => typeof filed[f.key] === "number");
  if (!working) {
    return <p className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">No finalised workbench working to check the filed return against.</p>;
  }
  if (!hasFiled) {
    return <p className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">Upload the filed return&apos;s PDF to check it against the workbench working.</p>;
  }
  const rows = fields.map((f) => {
    const w = working[f.key];
    const v = filed[f.key];
    const diff = typeof w === "number" && typeof v === "number" ? Math.round((v - w) * 100) / 100 : null;
    return { ...f, w, v, diff, bad: diff !== null && Math.abs(diff) > 1 };
  });
  const differences = rows.filter((r) => r.bad).length;
  return (
    <div className="rounded-md border p-3 text-sm">
      <p className="mb-2 flex items-center gap-2 font-medium">
        Filed return vs working
        {differences ? (
          <span className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-xs text-red-800 dark:bg-red-950/40 dark:text-red-200">
            {differences} difference{differences > 1 ? "s" : ""}
          </span>
        ) : (
          <span className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-3.5 w-3.5" /> Matches
          </span>
        )}
      </p>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th className="py-1 text-left font-normal"></th>
            <th className="py-1 text-right font-normal">Working</th>
            <th className="py-1 text-right font-normal">Filed</th>
            <th className="py-1 text-right font-normal">Difference</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className={cn("border-t", r.bad && "bg-red-50 font-medium text-red-800 dark:bg-red-950/40 dark:text-red-200")}>
              <td className="py-1">{r.label}</td>
              <td className="py-1 text-right tabular-nums">{amount(r.w)}</td>
              <td className="py-1 text-right tabular-nums">{amount(r.v)}</td>
              <td className="py-1 text-right tabular-nums">{r.diff === null ? "—" : amount(r.diff)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
