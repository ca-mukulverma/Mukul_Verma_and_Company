"use client";

import { useState } from "react";
import { FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BaseLine, BaseSection, BaseSource, Bridge2b, EarlierItems, WorkingState } from "@/lib/gstr9-working";
import type { PeriodResult } from "@/lib/gst-read/working";
import { hasBills, whyBase } from "@/lib/gstr9-why";
import { TONE_NOTE } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh } from "./cells";
import { BillsPanel, type BillsOf } from "./bills";
import { WhyDialog, type EarlierEdit } from "./why";

// GSTR 9 SUMMARY (docs/GSTR9.md §7.2): the firm's summary for the final
// check. Worked out from the other tabs; only the comments are typed here
// (they go in the summary PDF and the Excel too).

// Lines with the invoices behind them
const EARLIER_LINES = new Set(["o1Amend", "oPrevLate", "oPrevAmend", "oPrevFound", "oPrev", "oPrevRest", "oPrevKept"]);

// Lines with 2B bills behind them
const LINES_2B = new Set(["i2bPrev", "i2bNext", "i8a"]);

// A difference worth a comment: one rupee or more in any head
const differs = (l: BaseLine) => !!l.difference && !!l.h && Object.values(l.h).some((n) => Math.abs(n) >= 1);

export function BaseWorkingTab({
  sections,
  sources,
  items,
  edit,
  periodName,
  state,
  onChange,
  readOnly,
  onPdf,
  onExcel,
  billsOf,
  periods,
  bridge,
}: {
  // The bills between the year's GSTR-2Bs and 8A
  bridge: Bridge2b | null;
  billsOf: BillsOf;
  periods: PeriodResult[];
  sections: BaseSection[];
  sources: BaseSource[];
  // Earlier years' entries in this year's GSTR-1
  items: EarlierItems | null;
  edit: EarlierEdit;
  periodName: (start: string) => string;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  onPdf: () => void;
  onExcel: () => void;
}) {
  const notes = state.baseNotes ?? {};
  // The line whose figure is asked about
  const [asked, setAsked] = useState<{ section: string; key: string } | null>(null);
  const section = asked ? sections.find((s) => s.title === asked.section) : undefined;
  const why = asked && section ? whyBase(asked.key, section, sources, items, bridge) : null;
  const setNote = (key: string, text: string) => {
    const next = { ...notes };
    if (text.trim()) next[key] = text.slice(0, 2000);
    else delete next[key];
    onChange({ ...state, baseNotes: next });
  };
  const open = sections.flatMap((s) => s.lines).filter((l) => differs(l) && !notes[l.key]?.trim()).length;

  return (
    <div className="space-y-4">
      <WhyDialog why={why} rest={items?.rest} where="The year" onClose={() => setAsked(null)} edit={edit} periodName={periodName} bills={asked && hasBills(asked.key) && <BillsPanel of={billsOf} periods={periods} />} />
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="max-w-3xl text-sm text-muted-foreground">
          The GSTR 9 summary for the final check: the returns adjusted for last year&apos;s and next year&apos;s items, against the books. Worked out from the other tabs. Write a comment against each difference (why it is there); the comments go in the summary PDF and the Excel. {TONE_NOTE}
          {open > 0 && <span className="text-amber-700 dark:text-amber-400"> {open} difference(s) without a comment.</span>}
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onPdf}>
            <FileText className="mr-1 h-3.5 w-3.5" /> Summary PDF
          </Button>
          <Button size="sm" variant="outline" onClick={onExcel} title="The summary linked by formulas to the returns, books and GSTR-9 sheets, with bill-wise sheets">
            <FileSpreadsheet className="mr-1 h-3.5 w-3.5" /> Excel with bill-wise detail
          </Button>
        </div>
      </div>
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
                <th className="min-w-[220px] px-2 py-1 text-left font-medium">Comment</th>
              </tr>
            </thead>
            <tbody>
              {s.lines.map((l) => (
                <tr key={l.key} className={cn("border-b", l.strong && "bg-muted/40 font-semibold")}>
                  <td className="px-2 py-1">
                    {l.label}
                    {l.h && (l.difference || l.terms.length > 1 || EARLIER_LINES.has(l.key) || hasBills(l.key) || (LINES_2B.has(l.key) && !!bridge)) && (
                      <button type="button" className="ml-1.5 rounded border border-sky-300 bg-sky-50 px-1.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300" onClick={() => setAsked({ section: s.title, key: l.key })}>
                        {(hasBills(l.key) || LINES_2B.has(l.key)) && !l.difference ? "Bills" : "Why?"}
                      </button>
                    )}
                  </td>
                  <HeadsTd h={l.h} taxable={s.taxable} cess diff={l.difference ? l.key : undefined} />
                  <td className="px-1 py-0.5 font-normal">
                    {l.difference || notes[l.key] ? (
                      <textarea
                        defaultValue={notes[l.key] ?? ""}
                        key={notes[l.key] ?? ""}
                        disabled={readOnly}
                        rows={1}
                        placeholder={differs(l) ? "Why is this difference there?" : ""}
                        onBlur={(e) => e.target.value !== (notes[l.key] ?? "") && setNote(l.key, e.target.value)}
                        className={cn(
                          "min-h-7 w-full resize-y rounded border bg-background px-1.5 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring",
                          differs(l) && !notes[l.key]?.trim() ? "border-amber-400" : "border-input"
                        )}
                      />
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
