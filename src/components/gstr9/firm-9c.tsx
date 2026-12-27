"use client";

import { useMemo } from "react";
import Link from "next/link";
import { FileText } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { firmReasons, firmStatement } from "@/lib/gstr9-firm";
import { COL9C_LABELS } from "@/lib/gstr9c";
import type { PanTurnover } from "@/lib/gstr9-pan";
import { cn } from "@/lib/utils";
import { AmountInput, money } from "./cells";

// GSTR-9C of the whole firm (docs/GSTR9.md §9): every GSTIN of the PAN side
// by side, the total, and the total tied to the audited accounts. For
// working: the portal takes a GSTR-9C for each GSTIN.

export function FirmBox({ pan, name, fy, audited, readOnly, onAudited }: { pan: PanTurnover; name: string; fy: number; audited: number | null; readOnly: boolean; onAudited: (n: number | null) => void }) {
  const s = useMemo(() => firmStatement(pan), [pan]);
  if (pan.list.length < 2) return null;
  const typed = audited ?? s.audited;
  const difference = typed == null ? null : typed - s.outside;
  const pdf = async () => {
    try {
      const { gstr9cPdf } = await import("@/lib/gstr9c-pdf");
      const data = gstr9cPdf({
        gstin: s.members.map((m) => m.gstin).join(", "),
        fy,
        legalName: name,
        tradeName: null,
        values: s.total,
        r9c: firmReasons(s),
        final: false,
        firm: `All GSTINs of PAN ${pan.pan} together: ${s.members.map((m) => `${m.gstin} (${m.state})`).join(", ")}`,
      });
      const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `GSTR-9C all GSTINs ${name} ${pan.pan}.pdf`.replace(/[\\/:*?"<>|]+/g, " ");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the PDF");
    }
  };
  const tie: [string, number | null, string?][] = [
    ["Turnover in the books of all GSTINs (5A)", s.turnover],
    ["Less: supplies from one GSTIN of the firm to another", s.branchSales, "In each GSTIN's GSTR-1 and turnover, but not sales in the audited accounts"],
    ["Turnover of the firm outside itself", s.outside],
  ];
  return (
    <details className="rounded-md border" open>
      <summary className="cursor-pointer border-b bg-muted/50 px-3 py-2">
        <span className="text-sm font-semibold">GSTR-9C of the whole firm: all GSTINs together</span>
        <span className="block text-xs text-muted-foreground">
          To agree the GSTINs with the one set of audited accounts. The portal takes no combined GSTR-9C: one is filed for each GSTIN, with its own turnover and ITC. As last saved on each GSTR-9.
        </span>
      </summary>
      <div className="space-y-3 p-3">
        {s.problems.length > 0 && (
          <ul className="list-disc pl-4 text-xs text-amber-700 dark:text-amber-400">
            {s.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        <table className="w-full max-w-3xl text-xs">
          <tbody>
            {tie.map(([l, n, hint]) => (
              <tr key={l} className="border-b">
                <td className="px-2 py-1">
                  {l}
                  {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
                </td>
                <td className="w-48 px-2 py-1 text-right tabular-nums">{money(n ?? 0)}</td>
              </tr>
            ))}
            <tr className="border-b">
              <td className="px-2 py-1">Turnover as per the audited accounts of the firm (type it)</td>
              <td className="px-1 py-0.5">
                <AmountInput value={typed} onCommit={onAudited} disabled={readOnly} />
              </td>
            </tr>
            <tr className="border-b font-semibold">
              <td className="px-2 py-1">Difference: audited less the books above, to be put in 5B to 5O of its GSTIN</td>
              <td className={cn("px-2 py-1 text-right tabular-nums", difference != null && Math.abs(difference) >= 1 && "text-red-700 dark:text-red-400")}>{difference == null ? "—" : money(difference)}</td>
            </tr>
            <tr className="border-b">
              <td className="px-2 py-1">Tax charged between the GSTINs / ITC taken of it</td>
              <td className="px-2 py-1 text-right tabular-nums">
                {money(s.branchTax)} / {money(s.branchItc)}
              </td>
            </tr>
          </tbody>
        </table>
        <Button size="sm" variant="outline" onClick={pdf} disabled={!s.members.length}>
          <FileText className="mr-1 h-3.5 w-3.5" /> PDF, all GSTINs together
        </Button>
        {s.tables
          .filter((t) => ["5", "7", "9", "12", "16"].includes(t.no))
          .map((t) => {
            const total = (code: string) => s.total.get(code)?.value ?? {};
            const rows = t.rows.filter((r) => r.kind === "formula" || r.kind === "linked" || r.cols.some((c) => total(r.code)[c] || s.members.some((m) => m.firm.values[r.code]?.[c])));
            // The tax heads added up for each GSTIN: the heads are in the total
            const wide = t.cols.length > 1;
            const cell = (v: Partial<Record<string, number>>) => (wide ? (["igst", "cgst", "sgst", "cess"] as const).reduce((x, c) => x + (v[c] ?? 0), 0) : v.amount ?? 0);
            return (
              <div key={t.no} className="overflow-x-auto rounded-md border">
                <div className="border-b bg-muted/50 px-3 py-1.5 text-xs font-semibold">
                  {t.no}. {t.title}
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b text-muted-foreground">
                      <th className="px-2 py-1 text-left font-medium">Description</th>
                      {s.members.map((m) => (
                        <th key={m.gstin} className="px-2 py-1 text-right font-medium">
                          <Link href={`/dashboard/gstr9/${m.jobId}`} className="hover:underline">
                            {m.state}
                          </Link>
                          <div className="font-mono text-[10px]">{m.gstin}</div>
                          {wide && <div className="text-[10px]">Tax</div>}
                        </th>
                      ))}
                      <th className="border-l px-2 py-1 text-right font-medium">All GSTINs{wide ? ": tax" : ""}</th>
                      {wide &&
                        t.cols.map((c) => (
                          <th key={c} className="px-2 py-1 text-right font-medium">
                            {COL9C_LABELS[c]}
                          </th>
                        ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.code} className={cn("border-b", (r.kind === "formula" || r.kind === "linked") && "bg-muted/40 font-semibold")}>
                        <td className="min-w-[240px] px-2 py-1">
                          {r.mark} · {r.label}
                          {r.sign && ` (${r.sign})`}
                        </td>
                        {s.members.map((m) => (
                          <td key={m.gstin} className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                            {money(cell(m.firm.values[r.code] ?? {}))}
                          </td>
                        ))}
                        <td className="whitespace-nowrap border-l px-2 py-1 text-right font-semibold tabular-nums">{money(cell(total(r.code)))}</td>
                        {wide &&
                          t.cols.map((c) => (
                            <td key={c} className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                              {r.cols.includes(c) ? money(total(r.code)[c] ?? 0) : ""}
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
      </div>
    </details>
  );
}
