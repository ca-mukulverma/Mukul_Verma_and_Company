"use client";

import { useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { FileText, Lightbulb, Loader2, Lock, Plus, RefreshCw, RotateCcw, Unlock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { apiError } from "@/components/compliance/types";
import { files9c, needs9cByLaw, R9C_LIMIT, croreText } from "@/lib/gstr9";
import { cleanReason, COL9C_LABELS, EXTRA14_MAX, openDifference, r9cFinal, r9cPrint, REASON_LENGTH, REASONS_MAX, suggestReasons, tables9c, type Col9c, type R9cInput, type R9cState, type R9cWorking, type ReasonTable, type Row9c, type Table9c } from "@/lib/gstr9c";
import { diffTone, TONE_NOTE } from "@/lib/gstr9-tone";
import type { Check, WorkingState } from "@/lib/gstr9-working";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import type { PanTurnover } from "@/lib/gstr9-pan";
import { cn } from "@/lib/utils";
import { AmountInput, money, toneClass, toneTitle } from "./cells";
import { ChecksList } from "./tables-tab";
import { FirmBox } from "./firm-9c";
import { Table14Fill, useTable14 } from "./r9c-table14";
import { IncomeBox, RcmItcBox, RcmOutBox } from "./r9c-extra";

// GSTR-9C (docs/GSTR9.md §9): the books reconciled with this GSTR-9, in the
// portal's tables. Figures fill themselves; staff write the reasons, mark it
// final after GSTR-9, and type it on the portal from the PDF.

export function R9cTab({
  job,
  input,
  working,
  checks,
  state,
  onChange,
  readOnly,
  userName,
  onPdf,
  onJob,
  toSummary,
  pan,
  onPan,
}: {
  job: Gstr9JobDetail;
  // The firm's turnover (null: being worked out)
  pan: PanTurnover | null | "failed";
  onPan: () => void;
  input: R9cInput;
  working: R9cWorking;
  checks: Check[];
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  userName: string;
  onPdf: () => void;
  onJob: (job: Gstr9JobDetail) => void;
  toSummary: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const r9c = state.r9c ?? {};
  const status = r9cFinal(state, working);
  const locked = readOnly || status === "final";
  const set = (next: Partial<R9cState>) => onChange({ ...state, r9c: { ...r9c, ...next } });

  const fill14 = useTable14({ job, input, working, r9c, locked, set });

  const patch = async (body: Record<string, unknown>) => {
    setBusy(true);
    try {
      const { data } = await axios.patch(`/api/gstr9/jobs/${job.id}`, body);
      onJob(data.job);
      toast.success("Saved");
    } catch (e) {
      toast.error(apiError(e, "Could not save"));
    } finally {
      setBusy(false);
    }
  };

  const firmBox = pan && pan !== "failed" && (
    <FirmBox pan={pan} name={job.name} fy={job.financialYear} audited={r9c.audited ?? null} readOnly={readOnly} onAudited={(n) => set({ audited: n })} />
  );

  if (!files9c(job.gstr9cMode)) {
    return (
      <div className="space-y-4">
        <PanBox job={job} pan={pan} onLoad={onPan} onUse={(n) => patch({ panTurnover: n })} busy={busy} readOnly={readOnly} />
        <div className="space-y-2 rounded-md border p-4 text-sm">
          <div className="font-semibold">GSTR-9C is not being filed for this GSTIN</div>
          <p className="text-muted-foreground">It is compulsory when the firm&apos;s turnover, all GSTINs together, is above {croreText(R9C_LIMIT)}. Below that it can still be filed if the client wants it.</p>
          {!readOnly && (
            <Button size="sm" onClick={() => patch({ gstr9cMode: "optional_filing" })} disabled={busy}>
              {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Prepare GSTR-9C too (optional)
            </Button>
          )}
        </div>
        {firmBox}
      </div>
    );
  }

  const setCell = (code: string, col: Col9c, n: number | null) => {
    const rows = { ...(r9c.rows ?? {}) };
    const now = { ...(rows[code] ?? {}) };
    // Cleared, or typed the same as worked out: back to the figure worked out
    if (n == null || n === (working.values.get(code)?.auto[col] ?? 0)) delete now[col];
    else now[col] = n;
    if (Object.keys(now).length) rows[code] = now;
    else delete rows[code];
    set({ rows });
  };
  const resetRow = (code: string) => {
    const rows = { ...(r9c.rows ?? {}) };
    delete rows[code];
    set({ rows });
  };
  const setLabel = (code: string, text: string) => {
    const labels = { ...(r9c.labels ?? {}) };
    const t = cleanReason(text).slice(0, 100).trim();
    if (t) labels[code] = t;
    else delete labels[code];
    set({ labels });
  };
  const setReasons = (no: ReasonTable, list: string[]) => set({ reasons: { ...r9c.reasons, [no]: list } });

  const errors = checks.filter((c) => c.level === "error").length;
  const markFinal = () => {
    if (!state.final) return;
    if (errors && !confirm(`${errors} point(s) below still have to be set right for GSTR-9C. Mark it final anyway?`)) return;
    set({ final: { at: new Date().toISOString(), by: userName, print: r9cPrint(working, r9c) } });
  };

  return (
    <div className="space-y-4">
      <PanBox job={job} pan={pan} onLoad={onPan} onUse={(n) => patch({ panTurnover: n })} busy={busy} readOnly={readOnly} />
      {firmBox}

      <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm", status === "final" ? "border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20" : status === "changed" ? "border-red-300 bg-red-50/60 dark:bg-red-950/20" : "")}>
        <div>
          <div className="font-semibold">
            {status === "final" && r9c.final
              ? `GSTR-9C is final (${r9c.final.by}, ${new Date(r9c.final.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })})`
              : status === "changed"
                ? "Changed after GSTR-9C was marked final: look at it and mark it final again"
                : "GSTR-9C is not final yet"}
          </div>
          <div className="text-xs text-muted-foreground">Order: GSTR-9 final (step 7) → reasons here → GSTR-9C final → type both on the portal from their PDFs, GSTR-9 first.</div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onPdf} title={status === "final" ? "To type on the portal from" : "Stamped DRAFT until GSTR-9C is final"}>
            <FileText className="mr-1 h-3.5 w-3.5" /> GSTR-9C PDF
          </Button>
          {!readOnly &&
            (status === "final" ? (
              <Button size="sm" variant="outline" onClick={() => set({ final: null })}>
                <Unlock className="mr-1 h-3.5 w-3.5" /> Not final
              </Button>
            ) : state.final ? (
              <Button size="sm" onClick={markFinal}>
                <Lock className="mr-1 h-3.5 w-3.5" /> Mark GSTR-9C final
              </Button>
            ) : (
              <Button size="sm" onClick={toSummary} title="GSTR-9 is marked final on tab 7">
                Mark GSTR-9 final first
              </Button>
            ))}
        </div>
      </div>

      <div className="rounded-md border p-3">
        <ChecksList checks={checks} />
      </div>

      <p className="max-w-4xl text-xs text-muted-foreground">
        The books side comes from the books of this working, the GSTR-9 side from the GSTR-9 tables. A figure can be typed over (amber); clear the box to go back. {TONE_NOTE}
      </p>
      <label className="flex flex-wrap items-center gap-2 text-sm">
        Name of the Act, if liable to audit under any Act
        <input
          key={r9c.act ?? ""}
          defaultValue={r9c.act ?? ""}
          disabled={locked}
          maxLength={100}
          placeholder="Income-tax Act / Companies Act"
          onBlur={(e) => {
            const act = cleanReason(e.target.value).slice(0, 100).trim();
            if (act !== (r9c.act ?? "")) set({ act });
            else e.target.value = act;
          }}
          className="h-8 w-72 rounded border border-input bg-background px-2 text-sm disabled:bg-muted/40"
        />
      </label>

      {tables9c(r9c).map((t) => (
        <div key={t.no} className="space-y-3">
          {t.part && <h3 className="pt-2 text-sm font-bold">{t.part}</h3>}
          {t.no === "5" && <IncomeBox r9c={r9c} locked={locked} set={set} />}
          {t.no === "9" && <RcmOutBox input={input} working={working} r9c={r9c} locked={locked} set={set} />}
          {t.no === "12" && <RcmItcBox input={input} working={working} r9c={r9c} locked={locked} set={set} />}
          {t.no === "14" ? (
            <Table14Fill fill={fill14} locked={locked}>
              <TableBox t={t} working={working} r9c={r9c} locked={locked} setCell={setCell} resetRow={resetRow} setLabel={setLabel} />
            </Table14Fill>
          ) : (
            <TableBox t={t} working={working} r9c={r9c} locked={locked} setCell={setCell} resetRow={resetRow} setLabel={setLabel} />
          )}
          {t.reasons && (
            <Reasons
              no={t.reasons.no}
              title={t.reasons.title}
              row={t.reasons.row}
              needed={openDifference(working.values, t.reasons.row)}
              list={r9c.reasons?.[t.reasons.no] ?? []}
              locked={locked}
              onChange={(list) => setReasons(t.reasons!.no, list)}
              suggest={() => suggestReasons(t.reasons!.no, input, working)}
            />
          )}
          {t.no === "12" && (
            <div className="flex flex-wrap items-center gap-3 rounded-md border p-3 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={!!r9c.use14} disabled={locked || fill14.busy} onCheckedChange={(v) => (v ? fill14.open() : set({ use14: false }))} />
                Table 14 (ITC expense by expense) and 15: click to fill it from the books
                {fill14.busy && <Loader2 className="h-4 w-4 animate-spin" />}
              </label>
              {r9c.use14 && (r9c.extra14 ?? 0) < EXTRA14_MAX && !locked && (
                <Button size="sm" variant="outline" onClick={() => set({ extra14: (r9c.extra14 ?? 0) + 1 })}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> One more expense row
                </Button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function TableBox({
  t,
  working,
  r9c,
  locked,
  setCell,
  resetRow,
  setLabel,
}: {
  t: Table9c;
  working: R9cWorking;
  r9c: R9cState;
  locked: boolean;
  setCell: (code: string, col: Col9c, n: number | null) => void;
  resetRow: (code: string) => void;
  setLabel: (code: string, text: string) => void;
}) {
  const cell = (r: Row9c, c: Col9c) => {
    if (!r.cols.includes(c)) return <td key={c} className="bg-muted/60" />;
    const res = working.values.get(r.code);
    const n = res?.value[c] ?? 0;
    if (r.kind === "formula" || r.kind === "linked") {
      const tone = t.reasons?.row === r.code ? diffTone(`r9c_${r.code}`, n) : null;
      return (
        <td key={c} title={toneTitle(tone)} className={cn("whitespace-nowrap px-2 py-1 text-right tabular-nums", toneClass(tone))}>
          {money(n)}
        </td>
      );
    }
    const changed = r.kind === "auto" && !!res?.changed.includes(c);
    return (
      <td key={c} className="px-1 py-0.5">
        <AmountInput value={n === 0 && !changed ? null : n} onCommit={(x) => setCell(r.code, c, x)} disabled={locked} highlight={changed} title={changed ? `Worked out: ${money(res?.auto[c] ?? 0)}` : undefined} />
      </td>
    );
  };
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="border-b bg-muted/50 px-3 py-2">
        <div className="text-sm font-semibold">
          {t.no === "V" ? "" : `${t.no}. `}
          {t.title}
        </div>
        {t.note && <div className="text-xs text-muted-foreground">{t.note}</div>}
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="w-10 px-2 py-1 text-left font-medium" />
            <th className="px-2 py-1 text-left font-medium">Description</th>
            {t.cols.map((c) => (
              <th key={c} className={cn("px-2 py-1 text-right font-medium", t.cols.length === 1 ? "w-48" : "w-32")}>
                {COL9C_LABELS[c]}
              </th>
            ))}
            <th className="w-7" />
          </tr>
        </thead>
        <tbody>
          {t.rows.map((r) => {
            const strong = r.kind === "formula" || r.kind === "linked";
            return (
              <tr key={r.code} className={cn("border-b align-top", strong && "bg-muted/40 font-semibold")}>
                <td className="px-2 py-1 text-muted-foreground">{r.mark}</td>
                <td className="min-w-[220px] px-2 py-1">
                  {r.label}
                  {r.sign && <span className="ml-1 font-semibold text-muted-foreground">({r.sign})</span>}
                  {r.hint && <div className="font-normal text-[11px] text-muted-foreground">{r.hint}</div>}
                  {r.specify && (
                    <input
                      key={r9c.labels?.[r.code] ?? ""}
                      defaultValue={r9c.labels?.[r.code] ?? ""}
                      disabled={locked}
                      maxLength={100}
                      placeholder="What it is"
                      onBlur={(e) => e.target.value !== (r9c.labels?.[r.code] ?? "") && setLabel(r.code, e.target.value)}
                      className="mt-0.5 block h-7 w-64 rounded border border-input bg-background px-1.5 text-xs disabled:bg-muted/40"
                    />
                  )}
                </td>
                {t.cols.map((c) => cell(r, c))}
                <td className="py-1">
                  {!locked && r.kind === "auto" && !!working.values.get(r.code)?.changed.length && (
                    <button type="button" title="Back to the figure worked out" onClick={() => resetRow(r.code)}>
                      <RotateCcw className="h-3.5 w-3.5 text-amber-600" />
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Tables 6, 8, 10, 13 and 15: up to ten reasons, in the portal's letters
function Reasons({
  no,
  title,
  row,
  needed,
  list,
  locked,
  onChange,
  suggest,
}: {
  no: ReasonTable;
  title: string;
  row: string;
  needed: boolean;
  list: string[];
  locked: boolean;
  onChange: (list: string[]) => void;
  suggest: () => string[];
}) {
  const given = list.filter((x) => x.trim()).length;
  // One box is always there to write in
  const shown = list.length ? list : [""];
  const write = (i: number, box: HTMLTextAreaElement) => {
    const clean = cleanReason(box.value);
    if (clean !== box.value.trim()) toast.info("Signs the portal refuses (₹, %, quotes…) are written in words");
    box.value = clean;
    if (clean !== shown[i]) onChange(shown.map((x, k) => (k === i ? clean : x)).filter(Boolean));
  };
  const fill = () => {
    const found = suggest().filter((x) => !list.includes(x));
    if (!found.length) return void toast.info("Nothing in the working explains this difference: write the reason");
    onChange([...list.filter((x) => x.trim()), ...found].slice(0, REASONS_MAX));
  };
  return (
    <div className={cn("rounded-md border", needed && !given && "border-amber-400")}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">
            {no}. {title}
          </div>
          <div className={cn("text-xs", needed && !given ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
            {needed ? (given ? `${given} reason(s) for the difference in ${row}` : `There is a difference in ${row}: write why`) : `No difference in ${row}: no reason needed`}
          </div>
        </div>
        {!locked && (
          <div className="flex gap-2">
            {needed && (
              <Button size="sm" variant="outline" onClick={fill} title="From next year's items and the comments on the GSTR 9 summary: read them before keeping">
                <Lightbulb className="mr-1 h-3.5 w-3.5" /> Suggest
              </Button>
            )}
            {given > 0 && list.length < REASONS_MAX && (
              <Button size="sm" variant="outline" onClick={() => onChange([...list, ""])}>
                <Plus className="mr-1 h-3.5 w-3.5" /> Reason
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="space-y-1.5 p-2">
        {shown.map((text, i) => (
          <div key={`${i}|${text}`} className="flex items-start gap-2 text-xs">
            <span className="w-16 shrink-0 pt-1.5 text-muted-foreground">Reason {i + 1}</span>
            <textarea
              defaultValue={text}
              disabled={locked}
              maxLength={REASON_LENGTH}
              rows={Math.min(4, Math.max(1, Math.ceil(text.length / 130)))}
              placeholder={needed && i === 0 ? `Why is ${row} there?` : ""}
              onBlur={(e) => e.target.value !== text && write(i, e.target)}
              className="min-h-7 w-full resize-y rounded border border-input bg-background px-1.5 py-1 focus:outline-none focus:ring-1 focus:ring-ring disabled:bg-muted/40"
            />
            {!locked && list.length > 0 && (
              <button type="button" title="Remove this reason" className="pt-1.5" onClick={() => onChange(list.filter((_, x) => x !== i))}>
                <X className="h-3.5 w-3.5 text-muted-foreground" />
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// Turnover of the whole firm, GSTIN by GSTIN: what decides GSTR-9C
function PanBox({ job, pan: data, onLoad, onUse, busy, readOnly }: { job: Gstr9JobDetail; pan: PanTurnover | null | "failed"; onLoad: () => void; onUse: (n: number) => void; busy: boolean; readOnly: boolean }) {
  if (!data || data === "failed") {
    return (
      <div className="flex items-center gap-2 rounded-md border p-3 text-xs text-muted-foreground">
        {data ? "Could not work out the firm's turnover." : "Working out the firm's turnover…"}
        {data && (
          <Button size="sm" variant="outline" onClick={onLoad}>
            Try again
          </Button>
        )}
      </div>
    );
  }
  const law = needs9cByLaw(job.panTurnover);
  const above = needs9cByLaw(data.total);
  const same = job.panTurnover != null && Math.abs(job.panTurnover - data.total) < 1;
  const short = data.list.filter((x) => x.turnover == null || x.missing > 0);
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">Is GSTR-9C needed? Turnover of the firm, all its GSTINs</div>
          <div className="text-xs text-muted-foreground">Above {croreText(R9C_LIMIT)} for the whole PAN: compulsory for every GSTIN of it. Otherwise optional.</div>
        </div>
        <Button size="sm" variant="ghost" onClick={onLoad} title="Work it out again (as saved)">
          <RefreshCw className="h-3.5 w-3.5" />
        </Button>
      </div>
        <table className="w-full max-w-3xl text-xs">
          <tbody>
            {data.list.map((x) => (
              <tr key={x.gstin} className="border-b">
                <td className="px-2 py-1 font-mono">{x.gstin}</td>
                <td className="px-2 py-1">
                  {x.name}
                  {x.this ? " (this one)" : ""}
                </td>
                <td className="px-2 py-1 text-amber-700 dark:text-amber-400">
                  {x.turnover == null ? "No returns saved: not counted" : x.missing ? `GSTR-3B of ${x.missing} period(s) not saved: may be short` : ""}
                  {!x.jobId && x.turnover != null ? <span className="text-muted-foreground"> GSTR-9 not started: from its returns</span> : null}
                </td>
                <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{x.turnover == null ? "—" : money(x.turnover)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className="px-2 py-1" colSpan={3}>
                Total of PAN {data.pan}
              </td>
              <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">{money(data.total)}</td>
            </tr>
          </tbody>
        </table>
        <div className="flex flex-wrap items-center gap-3 border-t px-3 py-2 text-xs">
          <span className={cn("font-medium", above && !law ? "text-red-700 dark:text-red-400" : "")}>
            {job.panTurnover == null ? "Turnover not confirmed yet." : `Confirmed turnover ₹${money(job.panTurnover)}: ${law ? "GSTR-9C is compulsory" : "GSTR-9C is optional"}.`}
            {above && !law ? " The total here is above ₹5 crore: GSTR-9C has to be filed." : ""}
          </span>
          {!same && !readOnly && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => (!short.length || needs9cByLaw(data.total) || confirm(`${short.length} GSTIN(s) have returns missing, so the total may be short. Use it anyway?`)) && onUse(data.total)}>
              Use this total
            </Button>
          )}
          <span className="text-muted-foreground">A GSTIN of the firm that isn&apos;t with us is not in this list: then type the full turnover on the Filing tab.</span>
        </div>
    </div>
  );
}
