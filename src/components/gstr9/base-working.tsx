"use client";

import type { BaseSection } from "@/lib/gstr9-working";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh } from "./cells";

// GSTR 9 WORKING (docs/GSTR9.md §7.2): the firm's familiar summary, for the
// final check only; nothing is typed here.

export function BaseWorkingTab({ sections }: { sections: BaseSection[] }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">The firm&apos;s GSTR 9 working summary, for the final check: the returns adjusted for last year&apos;s and next year&apos;s items, against the books. Worked out from the other tabs; nothing is typed here. Also in the Excel.</p>
      {sections.map((s) => (
        <div key={s.title} className="overflow-x-auto rounded-md border">
          <div className="border-b bg-muted/50 px-3 py-2">
            <div className="text-sm font-semibold">{s.title}</div>
            <div className="text-xs text-muted-foreground">{s.note}</div>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Particulars</th>
                <HeadsTh taxable={s.taxable} cess />
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.label} className={cn("border-b", l.strong && "bg-muted/40 font-semibold")}>
                  <td className="px-2 py-1">{l.label}</td>
                  <HeadsTd h={l.h} taxable={s.taxable} cess diff={l.difference} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
