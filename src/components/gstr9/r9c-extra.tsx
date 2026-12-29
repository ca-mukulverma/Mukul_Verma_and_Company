"use client";

import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { addHeads, round2, totalTax, ZERO, type Heads } from "@/lib/gst-read/types";
import { cleanReason, COL9C_LABELS, INCOME_MAX, incomeTotal, RCM_ROWS, rcmFrom3b, type OtherIncome, type R9cInput, type R9cState, type R9cWorking, type Values9c } from "@/lib/gstr9c";
import { AmountInput, money } from "./cells";

// Boxes above tables 5, 9 and 12 of GSTR-9C (docs/GSTR9.md §9): what the
// books lack. They change the GSTR-9C only, never the books of the working.

interface BoxProps {
  r9c: R9cState;
  locked: boolean;
  set: (next: Partial<R9cState>) => void;
}
type RcmProps = BoxProps & { input: R9cInput; working: R9cWorking };

const TAXES = ["igst", "cgst", "sgst", "cess"] as const;
const TV = ["taxable", ...TAXES] as const;

const INCOMES = ["Interest on fixed deposits", "Interest on income tax refund", "Dividend", "Discount received", "Profit on sale of fixed assets", "Profit on sale of investments", "Balances written back", "Subsidy received", "Foreign exchange gain"];

// Other income of the profit & loss account: in 5A, and off again in 5O
export function IncomeBox({ r9c, locked, set }: BoxProps) {
  const list = r9c.income ?? [];
  const change = (i: number, next: Partial<OtherIncome>) => set({ income: list.map((x, k) => (k === i ? { ...x, ...next } : x)) });
  return (
    <div className="rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">Other income as per the profit &amp; loss account</div>
          <div className="text-xs text-muted-foreground">Only income that is not in GSTR-9. It is added to the turnover in 5A and taken off in 5O, so the net turnover in 5P can be matched with GSTR-9.</div>
        </div>
        {!locked && list.length < INCOME_MAX && (
          <Button size="sm" variant="outline" onClick={() => set({ income: [...list, { label: "", amount: 0 }] })}>
            <Plus className="mr-1 h-3.5 w-3.5" /> Add income
          </Button>
        )}
      </div>
      {list.length > 0 && (
        <div className="space-y-1.5 p-2 text-xs">
          <datalist id="r9c-incomes">
            {INCOMES.map((x) => (
              <option key={x} value={x} />
            ))}
          </datalist>
          {list.map((x, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                key={x.label}
                list="r9c-incomes"
                aria-label={`Nature of income ${i + 1}`}
                defaultValue={x.label}
                disabled={locked}
                maxLength={100}
                placeholder="Nature of the income"
                onBlur={(e) => {
                  const label = cleanReason(e.target.value).slice(0, 100).trim();
                  e.target.value = label;
                  if (label !== x.label) change(i, { label });
                }}
                className="h-7 w-full max-w-md rounded border border-input bg-background px-1.5 disabled:bg-muted/40"
              />
              <AmountInput value={x.amount || null} onCommit={(n) => change(i, { amount: n ?? 0 })} disabled={locked} className="w-40" title="Amount" />
              {!locked && (
                <button type="button" title="Remove this income" onClick={() => set({ income: list.filter((_, k) => k !== i) })}>
                  <X className="h-3.5 w-3.5 text-muted-foreground" />
                </button>
              )}
            </div>
          ))}
          <div className="font-semibold tabular-nums">
            Total {money(incomeTotal(r9c))}: added in 5A, taken off in 5O
          </div>
        </div>
      )}
    </div>
  );
}

const some = (h: Heads) => TV.some((c) => Math.abs(h[c]) >= 0.01);

// Reverse charge payable, by rate, taken as the books' own
export function RcmOutBox({ input, working, r9c, locked, set }: RcmProps) {
  const ret = rcmFrom3b(input);
  const own = input.books.total.rcmOut;
  const now = (code: string): Heads => ({ ...ZERO, ...working.values.get(code)?.value });
  const total = addHeads(...RCM_ROWS.map((r) => now(r.code)));
  const entered = !!r9c.rcm?.out;
  // The same rows typed over in table 9 give way to what is entered here
  const save = (out: Record<string, Values9c> | null) => {
    const rows = Object.fromEntries(Object.entries(r9c.rows ?? {}).filter(([code]) => !RCM_ROWS.some((r) => r.code === code)));
    set({ rows, rcm: { ...r9c.rcm, out } });
  };
  const setCell = (code: string, c: (typeof TV)[number], n: number | null) =>
    save(Object.fromEntries(RCM_ROWS.map((r) => [r.code, { ...now(r.code), ...(r.code === code && { [c]: n ?? 0 }) }])));
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">Reverse charge (RCM) output, rate wise, as per the books</div>
          <div className="text-xs text-muted-foreground">
            {entered
              ? `Entered here and taken as the books' figures in the (RC) rows of table 9${some(own) ? `, in place of the books' own RCM (tax ${money(totalTax(own))})` : ""}.`
              : some(own)
                ? "From the books. A figure changed here is taken in place of the books' RCM."
                : "The books have no RCM entries: enter them here by rate. They go into the (RC) rows of table 9."}{" "}
            The small figures are what GSTR-3B 3.1(d) suggests.
          </div>
        </div>
        {!locked && (
          <div className="flex gap-2">
            {Object.keys(ret.rows).length > 0 && (
              <Button size="sm" variant="outline" onClick={() => save(ret.rows)}>
                Use GSTR-3B figures
              </Button>
            )}
            {entered && (
              <Button size="sm" variant="outline" onClick={() => save(null)}>
                Back to the books
              </Button>
            )}
          </div>
        )}
      </div>
      <table className="w-full text-xs">
        <thead>
          <tr className="border-b text-muted-foreground">
            <th className="px-2 py-1 text-left font-medium">Rate</th>
            {TV.map((c) => (
              <th key={c} className="w-32 px-2 py-1 text-right font-medium">
                {COL9C_LABELS[c]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {RCM_ROWS.map((r) => (
            <tr key={r.code} className="border-b align-top">
              <td className="px-2 py-1">{r.rate} (RC)</td>
              {TV.map((c) => (
                <td key={c} className="px-1 py-0.5 text-right">
                  <AmountInput value={now(r.code)[c] || null} onCommit={(n) => setCell(r.code, c, n)} disabled={locked} highlight={entered && !!now(r.code)[c]} />
                  {!!ret.rows[r.code]?.[c] && <div className="px-1.5 text-[11px] tabular-nums text-muted-foreground">3B: {money(ret.rows[r.code][c])}</div>}
                </td>
              ))}
            </tr>
          ))}
          {(
            [
              ["Total", total],
              ["GSTR-3B 3.1(d)", ret.total],
              ["Difference (GSTR-3B - total)", Object.fromEntries(TV.map((c) => [c, round2(ret.total[c] - total[c])])) as unknown as Heads],
            ] as const
          ).map(([label, h]) => (
            <tr key={label} className="border-b bg-muted/40 font-semibold">
              <td className="px-2 py-1">{label}</td>
              {TV.map((c) => (
                <td key={c} className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                  {money(h[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {(ret.mixed.length > 0 || ret.unplaced) && (
        <div className="space-y-0.5 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
          {ret.mixed.length > 0 && <div>GSTR-3B has no rates. {ret.mixed.join(", ")}: more than one rate, split between 5% and 18% so that the tax agrees. Check with the vouchers.</div>}
          {ret.unplaced && (
            <div>
              {ret.odd.join(", ")}: taxable value {money(ret.unplaced.taxable)} with tax {money(totalTax(ret.unplaced))} matches no rate, so it is not suggested above. Enter it at its rate.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ITC on reverse charge, added to the books' ITC in 12A when ticked
export function RcmItcBox({ input, working, r9c, locked, set }: RcmProps) {
  const itc3b = rcmFrom3b(input).itc;
  const own = input.books.total.rcmIn;
  const now = r9c.rcm?.in;
  const save = (v: Values9c | null) => set({ rcm: { ...r9c.rcm, in: v } });
  const suggested = Object.fromEntries(TAXES.map((c) => [c, itc3b[c]])) as Values9c;
  const differs = !!now && TAXES.some((c) => Math.abs((now[c] ?? 0) - itc3b[c]) >= 0.01);
  const used = now ? round2(TAXES.reduce((s, c) => s + (now[c] ?? 0), 0)) : totalTax(own);
  const typedOver = r9c.rows?.["12A"]?.amount != null;
  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <label className="flex items-center gap-2 font-semibold">
        <Checkbox checked={!!now} disabled={locked} onCheckedChange={(v) => save(v ? suggested : null)} />
        Add the ITC on reverse charge (RCM) to the total ITC in 12A
      </label>
      <div className="text-xs text-muted-foreground">
        For books with no entries of RCM. Don&apos;t tick it if the books&apos; ITC already has it.
        {some(own) && ` The books show ITC on RCM of ${money(totalTax(own))}: ${now ? "the figures here are taken in its place" : "it is in 12A already"}.`}
      </div>
      <div className="grid max-w-3xl grid-cols-2 gap-2 text-xs sm:grid-cols-4">
        {TAXES.map((c) => (
          <div key={c}>
            <div className="text-muted-foreground">{COL9C_LABELS[c]}</div>
            {now && <AmountInput value={now[c] || null} onCommit={(n) => save({ ...now, [c]: n ?? 0 })} disabled={locked} highlight={!!now[c]} />}
            <div className="tabular-nums text-muted-foreground">3B 4A(2) + 4A(3): {money(itc3b[c])}</div>
          </div>
        ))}
      </div>
      {differs && !locked && (
        <Button size="sm" variant="outline" onClick={() => save(suggested)}>
          Use GSTR-3B figures
        </Button>
      )}
      <div className="text-xs tabular-nums">
        ITC other than RCM {money(totalTax(input.books.total.itc))} + ITC on RCM {money(used)} = {money(round2(totalTax(input.books.total.itc) + used))}
        {typedOver && <span className="text-amber-700 dark:text-amber-400"> · 12A is typed over ({money(working.values.get("12A")?.value.amount)}): clear it to use this total</span>}
      </div>
    </div>
  );
}
