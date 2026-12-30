"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, RotateCcw, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { COL_LABELS, GSTR9_TABLES, otherPayable9, PAYABLE_9, payable9From4n, type Check, type Col, type RowResult, type Values, type WorkingState } from "@/lib/gstr9-working";
import { AmountInput, money } from "./cells";
import { PortalLine } from "./portal-pdfs";

// GSTR-9 tables 4–16 as on the portal (docs/GSTR9.md §8). Figures from the
// returns can be changed (shown amber, with the returns' figure in the tip
// and a reset); typed rows are typed; sub-totals are worked out.

export function ChecksList({ checks }: { checks: Check[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {checks.map((c, i) => (
        <li key={i} className="flex items-start gap-2">
          {c.level === "ok" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : c.level === "error" ? (
            <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          ) : (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          )}
          <span>{c.text}</span>
        </li>
      ))}
    </ul>
  );
}

export function TablesTab({
  values,
  state,
  onChange,
  checks,
  readOnly,
  rowNotes = {},
  filed9 = false,
}: {
  // What is kept out of a row for earlier years (earlierRowNotes)
  rowNotes?: Record<string, string>;
  // Filed with GSTR-3B's payable in table 9: kept so
  filed9?: boolean;
  values: Map<string, RowResult>;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  checks: Check[];
  readOnly: boolean;
}) {
  // Table 9: payable is 4N's, its boxes open only when ticked
  const [ticked, setTicked] = useState(false);
  const typed9 = otherPayable9(state);
  const other9 = ticked || typed9;
  const tick9 = (on: boolean) => {
    if (!on && typed9) {
      if (!confirm("Go back to the tax of 4N? The tax payable typed in table 9 is removed.")) return;
      onChange(payable9From4n(state));
    }
    setTicked(on);
  };
  const setCell = (code: string, col: Col, n: number | null) => {
    const row: Values = { ...(state.overrides[code] ?? {}) };
    if (n == null) delete row[col];
    else row[col] = n;
    const overrides = { ...state.overrides };
    if (Object.keys(row).length) overrides[code] = row;
    else delete overrides[code];
    onChange({ ...state, overrides });
  };
  const reset = (code: string) => {
    const overrides = { ...state.overrides };
    delete overrides[code];
    onChange({ ...state, overrides });
  };
  const setNote = (code: string, text: string) => {
    const notes = { ...state.notes };
    if (text.trim()) notes[code] = text.slice(0, 1000);
    else delete notes[code];
    onChange({ ...state, notes });
  };

  return (
    <div className="space-y-4">
      <div className="rounded-md border p-3">
        <div className="mb-2 text-sm font-semibold">Checks</div>
        <ChecksList checks={checks} />
      </div>
      <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>
          <Badge variant="outline">Returns</Badge> filled from the returns, can be changed
        </span>
        <span>
          <Badge variant="outline" className="border-amber-400 bg-amber-50 dark:bg-amber-950/40">
            Changed
          </Badge>{" "}
          differs from the returns
        </span>
        <span>
          <Badge variant="secondary">Typed</Badge> typed by you
        </span>
        <span>
          <Badge variant="outline" className="bg-muted">
            Total
          </Badge>{" "}
          worked out
        </span>
      </div>
      {GSTR9_TABLES.map((t) => {
        const cols = [...new Set(t.rows.flatMap((r) => r.cols))];
        return (
          <div key={t.no} className="overflow-x-auto rounded-md border">
            <div className="border-b bg-muted/50 px-3 py-2 text-sm font-semibold">
              {t.no}. {t.title}
              {t.no === "9" && filed9 && <div className="mt-1 text-xs font-normal">Already filed: tax payable is kept as filed, from GSTR-3B and not 4N</div>}
              {t.no === "9" && !filed9 && (
                <label className="mt-1 flex w-fit items-center gap-2 text-xs font-normal">
                  <Checkbox checked={other9} disabled={readOnly} onCheckedChange={(on) => tick9(!!on)} />
                  Use other figures for tax payable (unticked: tax of 4N)
                </label>
              )}
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="w-14 px-2 py-1 text-left font-medium">Row</th>
                  <th className="min-w-[16rem] px-2 py-1 text-left font-medium">Details</th>
                  {cols.map((c) => (
                    <th key={c} className="px-1 py-1 text-right font-medium">
                      {COL_LABELS[c]}
                    </th>
                  ))}
                  <th className="min-w-[10rem] px-2 py-1 text-left font-medium">Note</th>
                </tr>
              </thead>
              <tbody>
                {t.rows.map((r) => {
                  const result = values.get(r.code);
                  const formula = r.kind === "formula";
                  return (
                    <tr key={r.code} className={cn("border-b last:border-0", formula && "bg-muted/40 font-medium")}>
                      <td className="px-2 py-1 align-top font-mono">{r.code}</td>
                      <td className="px-2 py-1 align-top">
                        <div>{r.label}</div>
                        {r.hint && <div className="text-[11px] text-muted-foreground">{r.hint}</div>}
                        {rowNotes[r.code] && <div className="mt-0.5 rounded bg-sky-50 px-1.5 py-0.5 text-[11px] text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">{rowNotes[r.code]}</div>}
                        <PortalLine code={r.code} ours={result?.value ?? {}} portal={state.portal?.system?.rows[r.code]} cols={r.cols} formula={formula} />
                        {r.kind === "auto" && !!result?.changed.length && !readOnly && (
                          <button className="mt-0.5 inline-flex items-center gap-1 text-[11px] text-sky-700 hover:underline dark:text-sky-400" onClick={() => reset(r.code)}>
                            <RotateCcw className="h-3 w-3" /> Back to the returns&apos; figures
                          </button>
                        )}
                      </td>
                      {cols.map((c) => {
                        if (!r.cols.includes(c)) return <td key={c} />;
                        const v = result?.value[c] ?? 0;
                        const locked9 = c === "payable" && (filed9 || !other9) && PAYABLE_9.includes(r.code);
                        if (formula || readOnly || locked9)
                          return (
                            <td key={c} className="px-2 py-1 text-right tabular-nums">
                              {money(v)}
                            </td>
                          );
                        const changed = r.kind === "auto" && !!result?.changed.includes(c);
                        return (
                          <td key={c} className="px-1 py-0.5">
                            <AmountInput
                              value={v}
                              highlight={changed}
                              title={r.kind === "auto" ? `From the returns: ${money(result?.auto[c] ?? 0)}` : undefined}
                              onCommit={(n) => setCell(r.code, c, n)}
                            />
                          </td>
                        );
                      })}
                      <td className="px-1 py-0.5">
                        {!formula && (
                          <input
                            defaultValue={state.notes[r.code] ?? ""}
                            key={state.notes[r.code] ?? ""}
                            disabled={readOnly}
                            onBlur={(e) => e.target.value !== (state.notes[r.code] ?? "") && setNote(r.code, e.target.value)}
                            className="h-7 w-full rounded border border-input bg-background px-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                          />
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}
