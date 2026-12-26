"use client";

import { Fragment, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight, Info } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { monthLabel, type Bridge2b, type EarlierGroup, type EarlierItems, type EarlierRest, type WorkingState } from "@/lib/gstr9-working";
import { addHeads, isNil, type Heads } from "@/lib/gst-read/types";
import { whySentence, type Why } from "@/lib/gstr9-why";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh, headKeys, money } from "./cells";

// How a figure comes up (lib/gstr9-why.ts), and the earlier years' entries
// in this year's GSTR-1 with the tick that takes them out

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const SEC: Record<string, string> = { b2b: "B2B", b2cl: "B2C large", exp: "Export", cdnr: "Note (B2B)", cdnur: "Note (unregistered)", b2cs: "B2C (month's total)" };

// Ticked: taken out of GSTR-1 (the usual). Unticked: left in, with who did it
export function toggleEarlier(state: WorkingState, id: string, takeOut: boolean, userName: string): WorkingState {
  const next = { ...(state.earlierKeep ?? {}) };
  if (takeOut) delete next[id];
  else next[id] = { by: userName.slice(0, 100), at: new Date().toISOString() };
  return { ...state, earlierKeep: next };
}

// The same for last year's GSTR-9 10 / 11 not found in the returns
export const toggleRest = (state: WorkingState, reduce: boolean, userName: string): WorkingState => ({ ...state, prevKeep: reduce ? null : { by: userName.slice(0, 100), at: new Date().toISOString() } });

export interface EarlierEdit {
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  userName: string;
}

export function EarlierGroupBox({ g, edit, periodName, open: openFirst = false }: { g: EarlierGroup; edit?: EarlierEdit; periodName: (start: string) => string; open?: boolean }) {
  const [open, setOpen] = useState(openFirst);
  // As on the tick now (the dialog's own copy may be a step behind)
  const out = !(edit ? edit.state.earlierKeep?.[g.id] : g.keep);
  const by = edit ? edit.state.earlierKeep?.[g.id] : g.keep;
  const n = g.lines.length;
  return (
    <div className={cn("rounded-md border text-xs", out ? "border-sky-300 dark:border-sky-800" : "border-amber-400")}>
      <div className={cn("flex flex-wrap items-start justify-between gap-2 px-3 py-2", out ? "bg-sky-50 dark:bg-sky-950/30" : "bg-amber-50 dark:bg-amber-950/30")}>
        <div className="space-y-0.5">
          <div className="font-semibold">
            GSTR-1 of {periodName(g.start)}: {g.kind === "late" ? `${n} earlier years' document${n === 1 ? "" : "s"} declared for the first time` : `amendment of ${n} earlier years' entr${n === 1 ? "y" : "ies"}`}
          </div>
          <div className="tabular-nums">
            Taxable {money(g.h.taxable)} · IGST {money(g.h.igst)} · CGST {money(g.h.cgst)} · SGST {money(g.h.sgst)}
            {g.h.cess ? ` · Cess ${money(g.h.cess)}` : ""}
          </div>
          {edit && (
            <label className="flex items-center gap-2 pt-1 font-medium">
              <input type="checkbox" checked={out} disabled={edit.readOnly} onChange={(e) => edit.onChange(toggleEarlier(edit.state, g.id, e.target.checked, edit.userName))} />
              Take out of GSTR-1 (differences and GSTR-9 table 4 / 5)
            </label>
          )}
          {!out && by && (
            <div className="text-amber-800 dark:text-amber-300">
              Left in GSTR-1{by.by ? ` by ${by.by}` : ""} on {new Date(by.at).toLocaleDateString("en-IN")}
            </div>
          )}
        </div>
        <button type="button" className="inline-flex items-center gap-1 font-medium text-sky-700 hover:underline dark:text-sky-400" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />} {open ? "Hide" : "Show"} the {n === 1 ? "entry" : `${n} entries`}
        </button>
      </div>
      {open && (
        <div className="max-h-72 overflow-auto">
          <table className="w-full">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                {["Date", "Type", "GSTIN", "Number", "In GSTR-1 of"].map((x) => (
                  <th key={x} className="px-2 py-1 text-left font-medium">
                    {x}
                  </th>
                ))}
                <HeadsTh />
              </tr>
            </thead>
            <tbody>
              {g.lines.map((l, i) => (
                <tr key={i} className="border-b last:border-0">
                  <td className="whitespace-nowrap px-2 py-0.5">{l.sec === "b2cs" ? monthLabel(l.date.slice(0, 7)) : day(l.date)}</td>
                  <td className="whitespace-nowrap px-2 py-0.5">{SEC[l.sec] ?? l.sec}</td>
                  <td className="px-2 py-0.5 font-mono">{l.gstin ?? ""}</td>
                  <td className="px-2 py-0.5">{l.num ?? ""}</td>
                  <td className="whitespace-nowrap px-2 py-0.5">{monthLabel(l.filed)}</td>
                  {l.h ? (
                    <HeadsTd h={l.h} />
                  ) : (
                    <td colSpan={4} className="px-2 py-0.5 text-muted-foreground">
                      {l.now ? `now taxable ${money(l.now.taxable)}, CGST ${money(l.now.cgst)}, SGST ${money(l.now.sgst)}, IGST ${money(l.now.igst)}; ` : ""}
                      {n === 1 ? `was taxable ${money((l.now?.taxable ?? 0) - g.h.taxable)} (from the GSTR-1 PDF's net change)` : "the change is in the period's total above (GSTR-1 PDF)"}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// Last year's GSTR-9 tables 10 / 11 with nothing in this year's returns to
// show them: ticked, reduced from GSTR-1 and GSTR-3B (and table 4 / 5)
export function EarlierRestBox({ rest, edit }: { rest: EarlierRest; edit: EarlierEdit }) {
  // As on the tick now (the dialog's own copy may be a step behind)
  const keep = edit.state.prevKeep;
  const amounts = (h: Heads) => `Taxable ${money(h.taxable)} · IGST ${money(h.igst)} · CGST ${money(h.cgst)} · SGST ${money(h.sgst)}${h.cess ? ` · Cess ${money(h.cess)}` : ""}`;
  return (
    <div className={cn("space-y-0.5 rounded-md border px-3 py-2 text-xs", keep ? "border-amber-400 bg-amber-50 dark:bg-amber-950/30" : "border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/30")}>
      <div className="font-semibold">Last year&apos;s GSTR-9 tables 10 less 11, not found in this year&apos;s GSTR-1</div>
      <div className="tabular-nums">{amounts(rest.h)}</div>
      {!isNil(rest.found, 0.01) && (
        <div className="tabular-nums text-muted-foreground">
          As filed last year: {amounts(rest.said)}. The entries found in GSTR-1 are ticked on their own.
        </div>
      )}
      <p className="text-muted-foreground">
        No invoice date or amendment in this year&apos;s returns shows these, so the month is not known: they come out of the year&apos;s total{rest.row ? `, and out of GSTR-9 table ${rest.row}` : " only; no row of GSTR-9 table 4 / 5 is sure to hold them, so change the row yourself"}.
        {rest.h.taxable < 0 ? " Table 11 is more than table 10, so reducing them adds the amount back." : ""}
      </p>
      <label className="flex items-center gap-2 pt-1 font-medium">
        <input type="checkbox" checked={!keep} disabled={edit.readOnly} onChange={(e) => edit.onChange(toggleRest(edit.state, e.target.checked, edit.userName))} />
        Reduce from GSTR-1 and GSTR-3B (differences, summary and GSTR-9 tables)
      </label>
      {keep && (
        <div className="text-amber-800 dark:text-amber-300">
          Not reduced{keep.by ? `: unticked by ${keep.by}` : ""} on {new Date(keep.at).toLocaleDateString("en-IN")}
        </div>
      )}
    </div>
  );
}

// Every earlier years' entry found, on top of the Differences tab and on the
// Next year tab
export function EarlierPanel({ items, edit, periodName }: { items: EarlierItems | null; edit: EarlierEdit; periodName: (start: string) => string }) {
  if (!items?.groups.length && !items?.rest) return null;
  return (
    <div className="space-y-2 rounded-md border p-3">
      <div>
        <div className="text-sm font-semibold">Earlier years&apos; invoices and amendments in this year&apos;s GSTR-1</div>
        <p className="text-xs text-muted-foreground">
          These are in GSTR-1 and GSTR-3B of this year but are not this year&apos;s sales: they belong to last year&apos;s GSTR-9 tables 10 / 11. Ticked ones are taken out of GSTR-1 and GSTR-3B before they are compared with the books, and out of GSTR-9 table 4 / 5. Untick one only if this year&apos;s books have it.
        </p>
      </div>
      {items.groups.map((g) => (
        <EarlierGroupBox key={g.id} g={g} edit={edit} periodName={periodName} />
      ))}
      {items.rest && <EarlierRestBox rest={items.rest} edit={edit} />}
    </div>
  );
}

// Purchase bills between the year's GSTR-2Bs and 8A, with their tick
function Bills2b({ title, where, list }: { title: string; where: string; list: Bridge2b["prev"] }) {
  if (!list.length) return null;
  return (
    <div className="rounded-md border text-xs">
      <div className="bg-muted/50 px-3 py-2 text-sm font-semibold">
        {title}: {list.length}
      </div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background">
            <tr className="border-b text-muted-foreground">
              {["Date", "Supplier", "GSTIN", "Number", "In 2B of", where].map((x) => (
                <th key={x} className="px-2 py-1 text-left font-medium">
                  {x}
                </th>
              ))}
              <HeadsTh cess />
            </tr>
          </thead>
          <tbody>
            {list.map((b, i) => (
              <tr key={i} className="border-b">
                <td className="whitespace-nowrap px-2 py-0.5">{day(b.d)}</td>
                <td className="max-w-[14rem] truncate px-2 py-0.5" title={b.nm}>
                  {b.nm}
                </td>
                <td className="px-2 py-0.5 font-mono">{b.g}</td>
                <td className="px-2 py-0.5">
                  {b.n}
                  {b.t === "C" ? " (credit note)" : b.t === "D" ? " (debit note)" : ""}
                </td>
                <td className="whitespace-nowrap px-2 py-0.5">{monthLabel(b.m)}</td>
                <td className={cn("whitespace-nowrap px-2 py-0.5", !b.ticked && "font-medium text-amber-700 dark:text-amber-400")}>{b.ticked ? "Ticked" : "Not ticked"}</td>
                <HeadsTd h={b.h} cess />
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="font-semibold">
              <td colSpan={6} className="px-2 py-1">
                Total
              </td>
              <HeadsTd h={addHeads(...list.map((b) => b.h))} cess />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

export function WhyDialog({ why, where, onClose, edit, periodName, rest, bills }: { bills?: ReactNode; rest?: EarlierRest | null; why: Why | null; where: string; onClose: () => void; edit?: EarlierEdit; periodName: (start: string) => string }) {
  return (
    <Dialog open={!!why} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-5xl [&>*]:min-w-0">
        {why && (
          <>
            <DialogHeader>
              <DialogTitle>How this figure comes up</DialogTitle>
              <DialogDescription>
                {why.title} · {where}
              </DialogDescription>
            </DialogHeader>
            {whySentence(why) && <p className="rounded-md bg-muted px-3 py-2 text-sm">{whySentence(why)}</p>}
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-xs text-muted-foreground">
                    <th className="px-2 py-1 text-left font-medium">Step</th>
                    <HeadsTh taxable={why.taxable} cess />
                  </tr>
                </thead>
                <tbody>
                  {why.steps.map((s, i) => {
                    const answer = s.key === "answer";
                    return (
                      <Fragment key={i}>
                        <tr className={cn("border-b", s.sign === null && "bg-muted/50 font-semibold", s.groups?.length && s.sign !== null && "bg-sky-50 dark:bg-sky-950/30")}>
                          <td className="relative py-1.5 pl-12 pr-2">
                            <span className="absolute left-2 font-normal text-muted-foreground">{s.sign === null ? "=" : i === 0 && s.sign === 1 ? "" : s.sign === 1 ? "Add" : "Less"}</span>
                            {s.label}
                          </td>
                          <HeadsTd h={s.h} taxable={why.taxable} cess diff={answer && why.diff ? why.diff : undefined} />
                        </tr>
                        {s.parts?.map((p, j) => (
                          <tr key={j} className="border-b text-xs text-muted-foreground">
                            <td className="py-0.5 pl-14 pr-2">
                              {p.sign === -1 ? "less " : ""}
                              {p.label}
                            </td>
                            {headKeys(why.taxable, true).map((k) => (
                              <td key={k} className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">
                                {money(p.h[k])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {why.notes.map((n, i) => (
              <p key={i} className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {n}
              </p>
            ))}
            {why.bills2b && <Bills2b title="Last year's bills in this year's GSTR-2B (in the monthly 2Bs, not in 8A)" where="Taken this year (6A1)" list={why.bills2b.prev} />}
            {why.bills2b && <Bills2b title="This year's bills in next year's GSTR-2B (in 8A, not in the year's 2Bs)" where="Taken next year (8C)" list={why.bills2b.next} />}
            {bills}
            {why.steps.flatMap((s) => s.groups ?? []).map((g) => (
              <EarlierGroupBox key={g.id} g={g} edit={edit} periodName={periodName} open={g.lines.length <= 5} />
            ))}
            {rest && edit && (why.steps.some((s) => s.rest) || (rest.keep && why.diff && ["g1_books", "g3_books"].includes(why.diff))) && <EarlierRestBox rest={rest} edit={edit} />}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

