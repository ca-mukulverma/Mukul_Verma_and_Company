"use client";

import { Fragment, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Heads } from "@/lib/gst-read/types";
import { activeBookAdds, BOOK_ADD_GROUPS, BOOK_ADD_HEADS, BOOK_ADD_LABELS, bookAddsOf, keyLabel, sumBooks, type BookAdd, type BookAddGroup, type BookMonth, type BooksYear, type Comparison, type EarlierItems, type PeriodRates, type WorkingState, type WorkPeriod } from "@/lib/gstr9-working";
import { YEAR_KEY } from "@/lib/gstr9-detail";
import { canExplain, hasBills, whyCompare } from "@/lib/gstr9-why";
import type { PeriodResult } from "@/lib/gst-read/working";
import { NO_TAX_KEYS, rateKey, rateLabel, ROUND_OFF, sortRateKeys, TAX_RATES, type RateCell, type RateTable } from "@/lib/gstr9-rates";
import { diffTone, TONE_NOTE } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";
import { AmountInput, money, toneClass, toneTitle } from "./cells";
import { BillsPanel, type BillsOf } from "./bills";
import { EarlierPanel, WhyDialog, type EarlierEdit } from "./why";

// Books typed month by month, or once for the year (docs/GSTR9.md §7.3):
// the firm's BOOKS sheets. Each group is a set of heads; tax-only groups
// have no taxable value. Then the books by rate: the same as GSTR-1 when
// staff say so, or typed rate by rate.

type HeadKey = keyof Heads;
interface Group {
  key: Exclude<keyof BookMonth, "exempt" | "rcm">;
  label: string;
  heads: HeadKey[];
}

const GROUPS: Group[] = [
  { key: "sales", label: "Sales (before credit notes)", heads: ["taxable", "igst", "cgst", "sgst", "cess"] },
  { key: "notes", label: "Credit notes less debit notes", heads: ["taxable", "igst", "cgst", "sgst", "cess"] },
  { key: "itc", label: "ITC booked (other than RCM)", heads: ["igst", "cgst", "sgst", "cess"] },
  { key: "rcmOut", label: "RCM output: liability on reverse charge", heads: ["taxable", "igst", "cgst", "sgst", "cess"] },
  { key: "rcmIn", label: "RCM input: ITC on RCM", heads: ["igst", "cgst", "sgst", "cess"] },
  { key: "itcReversed", label: "Of the ITC above: reversed by journal", heads: ["igst", "cgst", "sgst", "cess"] },
];

const HEAD_LABEL: Record<HeadKey, string> = { taxable: "Taxable", igst: "IGST", cgst: "CGST", sgst: "SGST", cess: "Cess" };
const ZERO: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
const HEADS: HeadKey[] = ["taxable", "igst", "cgst", "sgst", "cess"];

export function BooksTab({
  periods,
  state,
  onChange,
  books,
  readOnly,
  rates,
  hasDetail,
  fromReturns = {},
  userName = "",
}: {
  // The books as the returns give them, by period (booksFromReturns)
  fromReturns?: Record<string, BookMonth>;
  userName?: string;
  periods: WorkPeriod[];
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  books: BooksYear;
  readOnly: boolean;
  rates: PeriodRates[];
  hasDetail: boolean;
}) {
  const yearly = state.booksMode === "yearly";
  // The books' ITC adjusted by the app for the 2B bills ticked on the Next
  // year tab: marked on their periods, with why on a click
  const autos = activeBookAdds(state).filter((a) => a.auto);
  const [why, setWhy] = useState<string | null>(null);
  // One row per return period: a quarterly filer's books are by quarter
  // (kept on the quarter's first month; months filled one by one are added)
  const rows: WorkPeriod[] = yearly ? [{ key: YEAR_KEY, months: periods.flatMap((p) => p.months), quarterly: false, label: "The year" }] : periods;
  const periodOf = (key: string) => rows.find((r) => r.key === key)!;
  const bookOf = (p: string): BookMonth | undefined => (p === YEAR_KEY ? state.booksYear : sumBooks(periodOf(p).months.map((m) => state.books[m])));

  const setBook = (p: string, b: BookMonth) => {
    if (p === YEAR_KEY) return onChange({ ...state, booksYear: b });
    const next = { ...state.books };
    for (const m of periodOf(p).months) delete next[m];
    if (Object.keys(b).length) next[p] = b;
    onChange({ ...state, books: next });
  };
  const setHead = (p: string, group: Group["key"], head: HeadKey, n: number | null) => {
    const b: BookMonth = { ...(bookOf(p) ?? {}) };
    const h: Heads = { ...(b[group] ?? ZERO), [head]: n ?? 0 };
    if (Object.values(h).every((x) => x === 0)) delete b[group];
    else b[group] = h;
    setBook(p, b);
  };
  const setExempt = (p: string, n: number | null) => {
    const b: BookMonth = { ...(bookOf(p) ?? {}) };
    if (n) b.exempt = n;
    else delete b.exempt;
    setBook(p, b);
  };
  // The returns' figures as the books, when they match: every period (or the
  // year's total, books typed for the year) replaced
  const fillFromReturns = () => {
    const keys = Object.keys(fromReturns);
    if (!keys.length) return;
    const typed = yearly ? (state.booksYear && Object.keys(state.booksYear).length ? 1 : 0) : rows.filter((r) => bookOf(r.key)).length;
    const ask = `Take the books from the returns${yearly ? " (the year's total)" : ""}?\n\nSales, notes and exempt from GSTR-1 + 1A; ITC and ITC reversed from GSTR-3B; RCM output from 3.1(d) and RCM input from 4A(2) + 4A(3). Use this only where the books match the returns.${
      typed ? `\n\nThe books typed${state.booksSource?.kind === "tally" ? " or filled from Tally" : ""} for ${yearly ? "the year" : `${typed} period(s)`} are replaced.` : ""
    }`;
    if (!confirm(ask)) return;
    const source = { kind: "returns" as const, at: new Date().toISOString(), by: userName, companies: [] };
    if (yearly) {
      onChange({ ...state, booksYear: sumBooks(Object.values(fromReturns)) ?? {}, booksSource: source });
      return;
    }
    const next = { ...state.books };
    for (const r of rows) {
      const b = fromReturns[r.key];
      if (!b) continue;
      for (const m of r.months) delete next[m];
      next[r.key] = b;
    }
    onChange({ ...state, books: next, booksSource: source });
  };
  const setMode = (mode: "monthly" | "yearly") => {
    if (mode === state.booksMode) return;
    const other = mode === "yearly" ? "month by month" : "for the year";
    if (!confirm(`Type the books ${mode === "yearly" ? "once for the year" : "month by month"}? What is typed ${other} is kept and comes back if you switch again.`)) return;
    onChange({ ...state, booksMode: mode });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">Books typed</span>
        <div className="inline-flex rounded-md border p-0.5">
          {(["monthly", "yearly"] as const).map((m) => (
            <button
              key={m}
              disabled={readOnly}
              onClick={() => setMode(m)}
              className={cn("rounded px-3 py-1 text-xs", (state.booksMode ?? "monthly") === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}
            >
              {m === "monthly" ? "Month by month" : "Once for the year"}
            </button>
          ))}
        </div>
        {!readOnly && (
          <Button size="sm" variant="outline" onClick={fillFromReturns} disabled={!Object.keys(fromReturns).length} title="Sales from GSTR-1 + 1A; ITC, RCM output and RCM input from GSTR-3B">
            <Copy className="mr-1 h-3.5 w-3.5" /> Take the books from the returns
          </Button>
        )}
        {state.booksSource?.kind === "returns" && (
          <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            Taken from the returns on {new Date(state.booksSource.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
            {state.booksSource.by ? ` by ${state.booksSource.by}` : ""} (sales, notes, exempt, ITC, RCM output and RCM input; advances are not taken); changes typed since are yours
          </span>
        )}
        {state.booksSource?.kind === "tally" && (
          <span className="rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-xs text-sky-800 dark:bg-sky-950/30 dark:text-sky-300">
            Filled from Tally ({state.booksSource.companies.join(", ")}) on {new Date(state.booksSource.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {state.booksSource.by}; changes typed since are yours
          </span>
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        {yearly ? "Type the year's totals from the books (sales and credit notes with their tax, exempt sales, ITC other than RCM, RCM output with its taxable value and RCM input). The differences with the returns are then for the year only." : "Type the books month by month (sales and credit notes with their tax, exempt sales, ITC other than RCM, RCM output with its taxable value and RCM input). Totals and differences with the returns update as you type."}
      </p>
      {autos.length > 0 && (
        <div className="rounded-md border border-sky-300 bg-sky-50 px-3 py-2 text-xs text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
          <span className="font-semibold">The books&apos; ITC is adjusted</span>
          {(["prev", "next"] as const).map((k) => {
            const list = autos.filter((a) => a.auto === k);
            if (!list.length) return null;
            const t = list.reduce((n, a) => n + a.h.igst + a.h.cgst + a.h.sgst + a.h.cess, 0);
            return (
              <span key={k}>
                {" · "}
                {k === "prev" ? "earlier years' ITC claimed this year (6A1) taken out" : "this year's ITC claimed next year (8C / 13) added"}: {money(t)}
              </span>
            );
          })}
          {" · "}
          <button className="font-medium underline" onClick={() => setWhy(why === "all" ? null : "all")}>
            {why === "all" ? "Hide why" : "Why?"}
          </button>
          {why === "all" && <AdjustWhy list={autos} rows={rows} />}
        </div>
      )}
      <div className="overflow-x-auto rounded-md border">
        <table className="text-xs">
          <thead>
            <tr className="border-b bg-muted/50">
              <th rowSpan={2} className="sticky left-0 z-10 bg-muted px-2 py-1 text-left">
                {yearly ? "Period" : "Month"}
              </th>
              {GROUPS.map((g) => (
                <th key={g.key} colSpan={g.heads.length} className="border-l px-2 py-1 text-center">
                  {g.label}
                </th>
              ))}
              <th rowSpan={2} className="border-l px-2 py-1">
                Exempt / nil / non-GST
              </th>
            </tr>
            <tr className="border-b bg-muted/30 text-muted-foreground">
              {GROUPS.map((g) =>
                g.heads.map((h, i) => (
                  <th key={`${g.key}-${h}`} className={cn("px-1 py-1 font-medium", i === 0 && "border-l")}>
                    {HEAD_LABEL[h]}
                  </th>
                ))
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key: m, label }) => {
              const b = bookOf(m);
              const mine = autos.filter((a) => a.key === m);
              return (
                <Fragment key={m}>
                <tr className="border-b">
                  <td className="sticky left-0 z-10 whitespace-nowrap bg-background px-2 py-1 font-medium">
                    {label}
                    {mine.length > 0 && (
                      <button
                        className="ml-1 rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-800 hover:underline dark:bg-sky-950 dark:text-sky-300"
                        title="The books' ITC of this period is adjusted by the app: click for why"
                        onClick={() => setWhy(why === m ? null : m)}
                      >
                        ITC adjusted {money(mine.reduce((n, a) => n + a.h.igst + a.h.cgst + a.h.sgst + a.h.cess, 0))}
                      </button>
                    )}
                  </td>
                  {GROUPS.map((g) =>
                    g.heads.map((h, i) => (
                      <td key={`${g.key}-${h}`} className={cn("px-0.5 py-0.5", i === 0 && "border-l")}>
                        <AmountInput value={b?.[g.key]?.[h] || null} disabled={readOnly} onCommit={(n) => setHead(m, g.key, h, n)} />
                      </td>
                    ))
                  )}
                  <td className="border-l px-0.5 py-0.5">
                    <AmountInput value={b?.exempt || null} disabled={readOnly} onCommit={(n) => setExempt(m, n)} />
                  </td>
                </tr>
                {why === m && (
                  <tr className="border-b bg-sky-50/60 dark:bg-sky-950/20">
                    <td colSpan={2 + GROUPS.reduce((n, g) => n + g.heads.length, 0)} className="px-3 py-2 text-xs">
                      <AdjustWhy list={mine} rows={rows} />
                    </td>
                  </tr>
                )}
                </Fragment>
              );
            })}
            {activeBookAdds(state).length > 0 && (
              <tr className="border-b bg-sky-50/60 text-sky-900 dark:bg-sky-950/30 dark:text-sky-200">
                <td className="sticky left-0 z-10 whitespace-nowrap bg-inherit px-2 py-1 font-medium" title="Figures added to the books separately, with their reasons: see below">
                  {autos.length ? "Added / adjusted separately" : "Added separately"}
                </td>
                {GROUPS.map((g) => {
                  const a = bookAddsOf(state, [g.key as BookAddGroup]);
                  return g.heads.map((h, i) => (
                    <td key={`${g.key}-${h}`} className={cn("px-2 py-1 text-right tabular-nums", i === 0 && "border-l")}>
                      {a && a.h[h] ? money(a.h[h]) : ""}
                    </td>
                  ));
                })}
                <td className="border-l px-2 py-1 text-right tabular-nums">{(() => {
                  const a = bookAddsOf(state, ["exempt"]);
                  return a && a.h.taxable ? money(a.h.taxable) : "";
                })()}</td>
              </tr>
            )}
            {(!yearly || activeBookAdds(state).length > 0) && (
              <tr className="bg-muted/40 font-semibold">
                <td className="sticky left-0 z-10 bg-muted px-2 py-1">{activeBookAdds(state).length ? "Total with the additions" : "Total"}</td>
                {GROUPS.map((g) =>
                  g.heads.map((h, i) => (
                    <td key={`${g.key}-${h}`} className={cn("px-2 py-1 text-right tabular-nums", i === 0 && "border-l")}>
                      {money(books.total[g.key][h])}
                    </td>
                  ))
                )}
                <td className="border-l px-2 py-1 text-right tabular-nums">{money(books.total.exempt)}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <BookAdditions state={state} onChange={onChange} rows={rows} readOnly={readOnly} userName={userName} />

      <BooksByRate state={state} onChange={onChange} rates={rates} periods={periods} readOnly={readOnly} hasDetail={hasDetail} />
    </div>
  );
}

// ── Figures added to the books separately, each with its reason ──

function BookAdditions({ state, onChange, rows, readOnly, userName }: { state: WorkingState; onChange: (next: WorkingState) => void; rows: WorkPeriod[]; readOnly: boolean; userName: string }) {
  const [picked, setKey] = useState(rows[0]?.key ?? "");
  // The period picked, or the first one when the books are now typed the other way
  const key = rows.some((r) => r.key === picked) ? picked : (rows[0]?.key ?? "");
  const [group, setGroup] = useState<BookAddGroup>("sales");
  const [h, setH] = useState<Heads>({ ...ZERO });
  const [reason, setReason] = useState("");
  const all = state.bookAdds ?? [];
  const autos = (state.autoBookAdds ?? []).filter((a) => activeBookAdds(state).some((x) => x.id === a.id));
  const shown = [...autos, ...all];
  const [why, setWhy] = useState<string | null>(null);
  const active = new Set(activeBookAdds(state).map((a) => a.id));
  const periodText = (k: string) => keyLabel(k, rows);
  const heads = BOOK_ADD_HEADS[group];
  const filled = heads.some((x) => Math.abs(h[x]) >= 0.01);
  const add = () => {
    if (!filled || reason.trim().length < 3 || !rows.some((r) => r.key === key)) return;
    const clean: Heads = { ...ZERO };
    for (const x of heads) clean[x] = h[x];
    const a: BookAdd = { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, key, group, h: clean, reason: reason.trim(), by: userName, at: new Date().toISOString() };
    onChange({ ...state, bookAdds: [...all, a] });
    setH({ ...ZERO });
    setReason("");
  };
  const remove = (a: BookAdd) => {
    if (!confirm(`Take out ${BOOK_ADD_LABELS[a.group]} added for ${periodText(a.key)} (${a.reason})?`)) return;
    onChange({ ...state, bookAdds: all.filter((x) => x.id !== a.id) });
  };

  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="border-b bg-muted/50 px-3 py-2">
        <div className="text-sm font-semibold">Added to the books separately</div>
        <div className="text-xs text-muted-foreground">
          A figure the books have beyond what is typed above or taken from the returns (a sale or credit note entered later, an expense&apos;s ITC, RCM not in the return…). Each is added on top of its period&apos;s books, kept as its own line with the reason, and shown in the differences, the GSTR 9 summary and the Excel (sheet &quot;Added to books&quot;). Use a minus figure to reduce.
        </div>
      </div>
      {shown.length > 0 && (
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="px-2 py-1 text-left font-medium">Period</th>
              <th className="px-2 py-1 text-left font-medium">Line</th>
              {HEADS.map((x) => (
                <th key={x} className="px-2 py-1 text-right font-medium">
                  {HEAD_LABEL[x]}
                </th>
              ))}
              <th className="px-2 py-1 text-left font-medium">Why added separately</th>
              <th className="px-2 py-1 text-left font-medium">By</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <Fragment key={a.id}>
              <tr className={cn("border-b align-top", !active.has(a.id) && "text-muted-foreground line-through", a.auto && "bg-sky-50/60 dark:bg-sky-950/20")} title={active.has(a.id) ? undefined : "Not counted: the books are now typed the other way (month by month / for the year)"}>
                <td className="whitespace-nowrap px-2 py-0.5">{a.key === YEAR_KEY ? "The year" : periodText(a.key)}</td>
                <td className="whitespace-nowrap px-2 py-0.5">{BOOK_ADD_LABELS[a.group]}</td>
                {HEADS.map((x) => (
                  <td key={x} className="px-2 py-0.5 text-right tabular-nums">
                    {BOOK_ADD_HEADS[a.group].includes(x) ? money(a.h[x]) : ""}
                  </td>
                ))}
                <td className="max-w-[22rem] whitespace-pre-wrap px-2 py-0.5">
                  {a.auto && <span className="mr-1 rounded bg-sky-100 px-1 text-[10px] font-medium text-sky-800 dark:bg-sky-950 dark:text-sky-300">adjusted by the app</span>}
                  {a.reason}
                  {a.auto && (
                    <button className="ml-1 text-sky-700 hover:underline dark:text-sky-400" onClick={() => setWhy(why === a.id ? null : a.id)}>
                      {why === a.id ? "Hide bills" : "Why? (bills)"}
                    </button>
                  )}
                </td>
                <td className="whitespace-nowrap px-2 py-0.5 text-muted-foreground">
                  {a.by} · {new Date(a.at).toLocaleDateString("en-IN")}
                </td>
                <td className="px-2 py-0.5 text-right">
                  {!readOnly && !a.auto && (
                    <button className="text-red-700 hover:underline dark:text-red-400" onClick={() => remove(a)} title="Take it out">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </td>
              </tr>
              {why === a.id && (
                <tr className="border-b">
                  <td colSpan={HEADS.length + 5} className="bg-sky-50/40 px-3 py-2 dark:bg-sky-950/10">
                    <AdjustWhy list={[a]} rows={rows} />
                  </td>
                </tr>
              )}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
      {!shown.length && <p className="px-3 py-2 text-xs text-muted-foreground">Nothing added.</p>}
      {!readOnly && (
        <div className="flex flex-wrap items-end gap-2 border-t px-3 py-2 text-xs">
          <label className="space-y-0.5">
            <div className="text-muted-foreground">Period</div>
            <select value={key} onChange={(e) => setKey(e.target.value)} className="h-8 rounded border border-input bg-background px-1">
              {rows.map((r) => (
                <option key={r.key} value={r.key}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-0.5">
            <div className="text-muted-foreground">Line</div>
            <select value={group} onChange={(e) => setGroup(e.target.value as BookAddGroup)} className="h-8 rounded border border-input bg-background px-1">
              {BOOK_ADD_GROUPS.map((g) => (
                <option key={g} value={g}>
                  {BOOK_ADD_LABELS[g]}
                </option>
              ))}
            </select>
          </label>
          {heads.map((x) => (
            <label key={x} className="w-28 space-y-0.5">
              <div className="text-muted-foreground">{HEAD_LABEL[x]}</div>
              <AmountInput value={h[x] || null} onCommit={(n) => setH((was) => ({ ...was, [x]: n ?? 0 }))} />
            </label>
          ))}
          <label className="min-w-[16rem] flex-1 space-y-0.5">
            <div className="text-muted-foreground">Why it is added separately (required)</div>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Sale bill 145 of 28-03 entered in the books after GSTR-1 was filed" className="h-8 w-full rounded border border-input bg-background px-2" />
          </label>
          <Button size="sm" onClick={add} disabled={!filled || reason.trim().length < 3} title={!filled ? "Type the figure" : reason.trim().length < 3 ? "Give the reason" : undefined}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Add to the books
          </Button>
        </div>
      )}
    </div>
  );
}

// ── Books by rate ──

function BooksByRate({
  state,
  onChange,
  rates,
  periods,
  readOnly,
  hasDetail,
}: {
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  rates: PeriodRates[];
  periods: WorkPeriod[];
  readOnly: boolean;
  hasDetail: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const periodText = (p: string) => keyLabel(p, periods);
  const setEntry = (period: string, entry: { same?: boolean; rates?: RateTable } | null) => {
    const next = { ...(state.bookRates ?? {}) };
    // A quarter's months typed one by one are replaced by the quarter
    for (const m of periods.find((p) => p.key === period)?.months ?? []) delete next[m];
    if (entry && (entry.same || (entry.rates && Object.keys(entry.rates).length))) next[period] = entry;
    else delete next[period];
    onChange({ ...state, bookRates: next });
  };
  const sameForAll = () => {
    const next = { ...(state.bookRates ?? {}) };
    for (const p of rates) if (!next[p.period]?.rates || confirm(`${periodText(p.period)} is typed by rate: take GSTR-1 instead?`)) next[p.period] = { same: true };
    onChange({ ...state, bookRates: next });
  };

  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">Books by rate (for the rate-wise working and GSTR-9C table 9)</div>
          <div className="text-xs text-muted-foreground">
            Where the books agree with GSTR-1 (with GSTR-1A), tick &quot;Same as GSTR-1&quot; and nothing more is typed: GSTR-1&apos;s rate-wise figures (with next year&apos;s corrections) are taken, with the period&apos;s GSTR-1A at its rate (Rate-wise tab). Allowed difference: ₹{ROUND_OFF}. Otherwise type the period by rate.
          </div>
        </div>
        {!readOnly && hasDetail && (
          <Button size="sm" variant="outline" onClick={sameForAll}>
            Same as GSTR-1 for every period
          </Button>
        )}
      </div>
      {!hasDetail && <p className="px-3 py-2 text-xs text-amber-700 dark:text-amber-400">The JSONs are not read yet (read by themselves once saved): GSTR-1&apos;s rate-wise figures come from there.</p>}
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="px-2 py-1 text-left font-medium">Period</th>
            <th className="px-2 py-1 text-right font-medium">Books net taxable</th>
            <th className="px-2 py-1 text-right font-medium">GSTR-1 + 1A net taxable</th>
            <th className="px-2 py-1 text-center font-medium">Same as GSTR-1</th>
            <th className="px-2 py-1 text-left font-medium">By rate</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rates.map((p) => {
            const g1Net = p.g1Net;
            const with1A = p.oneA ? " + 1A" : "";
            const typed = !!p.rates && !p.same;
            const status: { text: string; bad: boolean; warn?: boolean } = p.same
              ? p.sameButDiffers !== null
                ? { text: `Books differ from GSTR-1${with1A} by ${money(p.sameButDiffers)}: type this period by rate`, bad: true }
                : p.oneANoRate
                  ? { text: `Taken from GSTR-1 + 1A; GSTR-1A of ${money(p.oneA!.taxable)} is not by rate yet: type it on the Rate-wise tab`, bad: true, warn: true }
                  : { text: `Taken from GSTR-1${with1A}`, bad: false }
              : typed
                ? p.ratesDontAdd !== null
                  ? { text: `Typed; doesn't add up to the books' total by ${money(p.ratesDontAdd)}`, bad: true }
                  : { text: "Typed", bad: false }
                : { text: "Not given", bad: false };
            return (
              <Fragment key={p.period}>
                <tr className="border-b">
                  <td className="whitespace-nowrap px-2 py-0.5 font-medium">{periodText(p.period)}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{p.booksNet ? money(p.booksNet.taxable) : ""}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{g1Net == null ? "" : money(g1Net)}</td>
                  <td className="px-2 py-0.5 text-center">
                    <input type="checkbox" disabled={readOnly || !hasDetail} checked={p.same} onChange={(e) => setEntry(p.period, e.target.checked ? { same: true } : { rates: p.same ? undefined : (p.rates ?? undefined) })} />
                  </td>
                  <td className={cn("px-2 py-0.5", status.warn ? "font-medium text-amber-700 dark:text-amber-400" : status.bad ? "font-medium text-red-700 dark:text-red-400" : "text-muted-foreground")}>{status.text}</td>
                  <td className="px-2 py-0.5 text-right">
                    {!p.same && (
                      <button className="inline-flex items-center gap-0.5 text-sky-700 hover:underline dark:text-sky-400" onClick={() => setOpen(open === p.period ? null : p.period)}>
                        {open === p.period ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        {readOnly ? "See by rate" : "Type by rate"}
                      </button>
                    )}
                  </td>
                </tr>
                {open === p.period && !p.same && (
                  <tr className="border-b bg-muted/20">
                    <td colSpan={6} className="p-2">
                      <RateEditor rates={p.same ? {} : (p.rates ?? {})} gstr1={p.gstr1} readOnly={readOnly} onChange={(r) => setEntry(p.period, { rates: r })} />
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// gstr1: the figures to start from and compare with (refLabel names them)
export function RateEditor({ rates, gstr1, onChange, readOnly, refLabel = "GSTR-1" }: { rates: RateTable; gstr1: RateTable | null; onChange: (r: RateTable) => void; readOnly: boolean; refLabel?: string }) {
  const [extra, setExtra] = useState<string[]>([]);
  const keys = sortRateKeys([...Object.keys(rates), ...Object.keys(gstr1 ?? {}), ...extra]);
  const all = sortRateKeys([...TAX_RATES.map(rateKey), ...NO_TAX_KEYS]).filter((k) => !keys.includes(k));
  const set = (key: string, side: keyof RateCell, head: HeadKey, n: number | null) => {
    const cell: RateCell = { sales: { ...ZERO, ...rates[key]?.sales }, notes: { ...ZERO, ...rates[key]?.notes } };
    cell[side] = { ...cell[side], [head]: n ?? 0 };
    const next = { ...rates, [key]: cell };
    if (Object.values(cell.sales).every((x) => !x) && Object.values(cell.notes).every((x) => !x)) delete next[key];
    onChange(next);
  };
  return (
    <div className="space-y-2">
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          {gstr1 && (
            <Button size="sm" variant="outline" onClick={() => onChange(JSON.parse(JSON.stringify(gstr1)))}>
              <Copy className="mr-1 h-3.5 w-3.5" /> Start from {refLabel}&apos;s figures
            </Button>
          )}
          {all.length > 0 && (
            <Select value="" onValueChange={(k) => setExtra([...extra, k])}>
              <SelectTrigger className="h-8 w-48 text-xs">
                <SelectValue placeholder="Add a rate" />
              </SelectTrigger>
              <SelectContent>
                {all.map((k) => (
                  <SelectItem key={k} value={k}>
                    {rateLabel(k)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}
      <table className="text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th rowSpan={2} className="px-2 text-left font-medium">
              Rate
            </th>
            <th colSpan={5} className="border-l px-2 text-center font-medium">
              Sales
            </th>
            <th colSpan={5} className="border-l px-2 text-center font-medium">
              Credit notes less debit notes
            </th>
            {gstr1 && (
              <th rowSpan={2} className="border-l px-2 text-right font-medium">
                {refLabel} net taxable
              </th>
            )}
          </tr>
          <tr className="text-muted-foreground">
            {(["sales", "notes"] as const).flatMap((side) =>
              HEADS.map((h, i) => (
                <th key={`${side}-${h}`} className={cn("px-1 font-normal", i === 0 && "border-l")}>
                  {HEAD_LABEL[h]}
                </th>
              ))
            )}
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => (
            <tr key={k}>
              <td className="whitespace-nowrap px-2 font-medium">{rateLabel(k)}</td>
              {(["sales", "notes"] as const).flatMap((side) =>
                HEADS.map((h, i) => (
                  <td key={`${side}-${h}`} className={cn("px-0.5 py-0.5", i === 0 && "border-l")}>
                    <AmountInput value={rates[k]?.[side]?.[h] || null} disabled={readOnly} onCommit={(n) => set(k, side, h, n)} className="min-w-[5.5rem]" />
                  </td>
                ))
              )}
              {gstr1 && <td className="border-l px-2 text-right tabular-nums text-muted-foreground">{gstr1[k] ? money(gstr1[k].sales.taxable - gstr1[k].notes.taxable) : ""}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const COLS: HeadKey[] = ["taxable", "igst", "cgst", "sgst", "cess"];

export function DifferencesTab({
  comparisons,
  periodNames,
  periods,
  items,
  work,
  edit,
  billsOf,
}: {
  billsOf: BillsOf;
  comparisons: Comparison[];
  periodNames: string[];
  periods: PeriodResult[];
  // Earlier years' entries in this year's GSTR-1
  items: EarlierItems | null;
  // The working with the books' adjustments in
  work: WorkingState;
  edit: EarlierEdit;
}) {
  // The figure clicked: its line and period (null: the year)
  const [asked, setAsked] = useState<{ title: string; key: string; index: number | null } | null>(null);
  const comparison = asked ? comparisons.find((c) => c.title === asked.title) : undefined;
  const why = asked && comparison ? whyCompare(asked.key, asked.index, comparison, periods, work, items) : null;
  const billed = useMemo(() => (asked && hasBills(asked.key) ? (asked.index === null ? periods : [periods[asked.index]]) : null), [asked, periods]);
  const periodName = (start: string) => periodNames[periods.findIndex((p) => p.start === start)] ?? start;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Click any underlined figure to see how it comes up: what it starts from, what is taken off or added, and the GSTR-1 / 1A bills behind it (sales, debit notes, credit notes, amendments). {TONE_NOTE}</p>
      <EarlierPanel items={items} edit={edit} periodName={periodName} />
      <WhyDialog why={why} rest={items?.rest} where={asked?.index != null ? periodNames[asked.index] : "The year"} onClose={() => setAsked(null)} edit={edit} periodName={periodName} bills={billed && <BillsPanel of={billsOf} periods={billed} />} />
      {comparisons.map((c) => (
        <div key={c.title} className="overflow-x-auto rounded-md border">
          <div className="border-b bg-muted/50 px-3 py-2">
            <div className="text-sm font-semibold">{c.title}</div>
            <div className="text-xs text-muted-foreground">{c.note}. Blank: the file for that month, or the books of the whole year, are not there yet. Once any month has books, a month without them is taken as nil.</div>
          </div>
          <table className="text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="sticky left-0 z-10 min-w-[14rem] bg-background px-2 py-1 text-left font-medium">Line</th>
                <th className="px-2 py-1 text-left font-medium">Head</th>
                {periodNames.map((p) => (
                  <th key={p} className="whitespace-nowrap px-2 py-1 text-right font-medium">
                    {p}
                  </th>
                ))}
                <th className="px-2 py-1 text-right font-medium">Year</th>
              </tr>
            </thead>
            <tbody>
              {c.lines.map((l) => (
                <Fragment key={l.key}>
                  {COLS.filter((h) => (h === "taxable" ? c.taxable !== false : [l.total, ...l.values].some((v) => v && Math.abs(v[h]) >= 0.01))).map((h, i) => (
                    <tr key={h} className={cn(i === 0 && "border-t", l.difference && "bg-muted/40")}>
                      <td className="sticky left-0 z-10 bg-inherit px-2 py-0.5 font-medium">
                        {i === 0 ? l.label : ""}
                        {i === 0 && l.difference && l.total && canExplain(l.key) && (
                          <button type="button" className="ml-1.5 rounded border border-sky-300 bg-sky-50 px-1.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300" onClick={() => setAsked({ title: c.title, key: l.key, index: null })}>
                            Why?
                          </button>
                        )}
                      </td>
                      <td className="px-2 py-0.5 text-muted-foreground">{HEAD_LABEL[h]}</td>
                      {l.values.map((v, n) => {
                        const tone = l.difference ? diffTone(l.key, v?.[h]) : null;
                        return (
                          <td key={n} title={toneTitle(tone)} className={cn("px-2 py-0.5 text-right tabular-nums", tone && "font-semibold", toneClass(tone))}>
                            {v ? <Figure n={v[h]} onClick={canExplain(l.key) ? () => setAsked({ title: c.title, key: l.key, index: n }) : undefined} /> : ""}
                          </td>
                        );
                      })}
                      <td title={l.difference ? toneTitle(diffTone(l.key, l.total?.[h])) : undefined} className={cn("px-2 py-0.5 text-right font-semibold tabular-nums", l.difference && toneClass(diffTone(l.key, l.total?.[h])))}>
                        {l.total ? <Figure n={l.total[h]} onClick={canExplain(l.key) ? () => setAsked({ title: c.title, key: l.key, index: null }) : undefined} /> : ""}
                      </td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

// A figure that says how it comes up when clicked
function Figure({ n, onClick }: { n: number; onClick?: () => void }) {
  if (!onClick) return <>{money(n)}</>;
  return (
    <button type="button" title="How does this figure come up?" className="underline decoration-dotted underline-offset-2 hover:decoration-solid" onClick={onClick}>
      {money(n)}
    </button>
  );
}

// Why the books' ITC is adjusted by the app: the reason and the bills
function AdjustWhy({ list, rows }: { list: BookAdd[]; rows: WorkPeriod[] }) {
  const day = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : d);
  return (
    <div className="mt-1 space-y-2 text-xs text-foreground">
      {list.map((a) => (
        <div key={a.id} className="space-y-1">
          <div>
            <span className="font-medium">{a.key === YEAR_KEY ? "The year" : keyLabel(a.key, rows)}:</span> {a.reason}. {a.auto === "prev" ? "Taken out" : "Added"}: IGST {money(Math.abs(a.h.igst))} · CGST {money(Math.abs(a.h.cgst))} · SGST {money(Math.abs(a.h.sgst))} · Cess {money(Math.abs(a.h.cess))}. To undo, untick it on the Next year tab.
          </div>
          {a.bills?.length ? (
            <table className="text-xs">
              <thead>
                <tr className="border-b text-muted-foreground">
                  {["Bill date", "Supplier", "GSTIN", "Number", "In 2B of", "IGST", "CGST", "SGST", "Cess"].map((x) => (
                    <th key={x} className="px-2 py-0.5 text-left font-medium">
                      {x}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {a.bills.map((b, i) => (
                  <tr key={i} className="border-b">
                    <td className="whitespace-nowrap px-2 py-0.5">{day(b.d)}</td>
                    <td className="max-w-[14rem] truncate px-2 py-0.5">{b.nm}</td>
                    <td className="px-2 py-0.5 font-mono">{b.g}</td>
                    <td className="px-2 py-0.5">{b.n}</td>
                    <td className="whitespace-nowrap px-2 py-0.5">{keyLabel(b.m, [])}</td>
                    {(["igst", "cgst", "sgst", "cess"] as const).map((h) => (
                      <td key={h} className="px-2 py-0.5 text-right tabular-nums">
                        {money(b.h[h])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      ))}
    </div>
  );
}
