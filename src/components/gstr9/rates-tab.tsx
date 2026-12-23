"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ClipboardCopy, Loader2, Plus, RotateCcw, Trash2, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { addHeads, Heads, subHeads, totalTax } from "@/lib/gst-read/types";
import { adjustHsn, hsnChecks, hsnCoverage, hsnNeeded, hsnRateKey, hsnShortMonths, hsnToTsv, r9cTable9, rateRows, type Hsn17Line, type JobDetail } from "@/lib/gstr9-detail";
import { netOf, rateLabel, rateTableTotal, ROUND_OFF, sortRateKeys } from "@/lib/gstr9-rates";
import { itcUsed, keyLabel, monthLabel, type OneAEntry, type OneAPeriod, type OneAWorking, type BooksYear, type PeriodRates, type RowResult, type WorkingState, type WorkPeriod } from "@/lib/gstr9-working";
import type { RateTable } from "@/lib/gstr9-rates";
import { diffTone } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";
import { AmountInput, HeadsTd, HeadsTh, money, toneClass, toneTitle } from "./cells";
import { RateEditor } from "./books-tab";
import { ClaudeExchange } from "./claude-exchange";
import { HSN_PROMPT, hsnRequest, readHsnAnswer } from "@/lib/gstr9-claude";

// Rate-wise sales and HSN (docs/GSTR9.md §7.1, §7.4, §8 table 17, §9 table
// 9): GSTR-1 read invoice by invoice against the books and the HSN summary.

const big = (n: number | null | undefined) => n != null && Math.abs(n) > ROUND_OFF;
const HEADS5 = ["taxable", "igst", "cgst", "sgst", "cess"] as const;

// Taxable, IGST, CGST, SGST of one figure (tax never as one total)
// diff: the difference's key, coloured red or green by it (gstr9-tone.ts)
function Pair({ h, diff }: { h: Heads | null | undefined; diff?: string }) {
  if (!h) return <td colSpan={5} className="border-l px-2 py-0.5 text-center text-muted-foreground">—</td>;
  return (
    <>
      {HEADS5.map((k, i) => {
        const tone = diff && big(h[k]) ? diffTone(diff, h[k]) : null;
        return (
          <td key={k} title={toneTitle(tone)} className={cn("px-2 py-0.5 text-right tabular-nums", i === 0 && "border-l", tone && "font-semibold", toneClass(tone))}>
            {money(h[k])}
          </td>
        );
      })}
    </>
  );
}
function PairTh({ n }: { n: number }) {
  return (
    <>
      {Array.from({ length: n }).flatMap((_, i) =>
        ["Taxable", "IGST", "CGST", "SGST", "Cess"].map((x, j) => (
          <th key={`${i}${x}`} className={cn("px-2 py-0.5 text-right font-normal", j === 0 && "border-l")}>
            {x}
          </th>
        ))
      )}
    </>
  );
}

export function RatesTab({
  detail,
  periods,
  periodRates,
  oneA,
  toReturns,
  userName,
  client,
  state,
  onChange,
  booksRates,
  books,
  values,
  aato,
  readOnly,
  reading,
  nilMonths = [],
  iff = [],
}: {
  // Months whose GSTR-1 is nil: no JSON exists for them
  nilMonths?: string[];
  // IFF months whose PDF shows invoices (their JSON is needed for rate-wise)
  iff?: { month: string; h: Heads }[];
  detail: JobDetail | null;
  periods: WorkPeriod[];
  periodRates: PeriodRates[];
  // GSTR-1A in rate-wise (oneAWorking)
  oneA: OneAWorking | null;
  // Opens the Returns tab (to upload a GSTR-1A)
  toReturns: () => void;
  userName: string;
  client: { name: string; gstin: string; fy: string };
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  booksRates: RateTable | null;
  books: BooksYear;
  values: Map<string, RowResult>;
  aato: number | null;
  readOnly: boolean;
  reading: boolean;
}) {
  const hsnLines: Hsn17Line[] = useMemo(() => state.hsn ?? detail?.gstr1.hsn ?? [], [state.hsn, detail]);
  const rows = useMemo(() => rateRows(detail, booksRates, hsnLines, oneA), [detail, booksRates, hsnLines, oneA]);
  const checks = useMemo(() => hsnChecks(hsnLines, aato, rows), [hsnLines, aato, rows]);
  const hsnMonths = useMemo(() => hsnCoverage(detail), [detail]);
  const hsnShort = useMemo(() => hsnShortMonths(hsnMonths), [hsnMonths]);
  const needed = useMemo(() => hsnNeeded(hsnLines, rows), [hsnLines, rows]);
  const [rate, setRate] = useState<string>("");
  const monthKeys = sortRateKeys(periodRates.flatMap((p) => Object.keys(p.gstr1 ?? {})));
  const shownRate = rate || monthKeys[0] || "";

  const setHsn = (next: Hsn17Line[] | null) => onChange({ ...state, hsn: next });
  const editLine = (i: number, patch: Partial<Hsn17Line>) => setHsn(hsnLines.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(hsnToTsv(hsnLines));
      toast.success("Table 17 copied: paste it into the offline tool's HSN sheet (first cell of the first row)");
    } catch {
      toast.error("The browser didn't allow copying");
    }
  };

  const totalRow = (pick: (r: (typeof rows)[number]) => Heads | null) => {
    const list = rows.map(pick);
    return list.every((x) => x === null) ? null : addHeads(...list);
  };

  const t9 = r9cTable9(booksRates, books.total.rcmOut);
  const p = addHeads(...t9.map((r) => r.books));
  const paid = (code: string) => {
    const v = values.get(code)?.value ?? {};
    const sum = (v.cash ?? 0) + itcUsed(v);
    return sum || v.payable || 0;
  };
  const q: Heads = { taxable: 0, igst: paid("9-IGST"), cgst: paid("9-CGST"), sgst: paid("9-SGST"), cess: paid("9-CESS") };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3">
        <div className="space-y-1 text-sm">
          <div className="font-semibold">GSTR-1 and GSTR-2B read invoice by invoice</div>
          {detail ? (
            <div className="space-y-0.5 text-xs text-muted-foreground">
              <div>
                Read {new Date(detail.builtAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {detail.builtBy}: {detail.files.sales} GSTR-1 / 1A and {detail.files.twoB} GSTR-2B JSON files (the year and April – October next year).
              </div>
              {(() => {
                const miss = periods.filter((p) => detail.gstr1.missing.includes(p.months[p.months.length - 1]) && !nilMonths.includes(p.months[p.months.length - 1])).map((p) => p.label);
                return miss.length > 0 && <div className="text-amber-700 dark:text-amber-400">No GSTR-1 JSON for {miss.join(", ")}: download them (Returns tab): they are read by themselves once saved.</div>;
              })()}
              {(() => {
                const open = iff.filter((x) => !detail.gstr1.monthsRead.includes(x.month));
                if (!open.length) return null;
                const short = open.reduce((t, x) => t + x.h.taxable, 0);
                return (
                  <div className="font-medium text-red-700 dark:text-red-400">
                    No IFF JSON for {open.map((x) => `${monthLabel(x.month)} (${money(x.h.taxable)})`).join(", ")}: the quarter&apos;s GSTR-1 JSON doesn&apos;t hold the invoices filed by IFF, so rate-wise is short by {money(short)}. Download each IFF month&apos;s JSON from the portal and upload it against its month (Returns tab).
                  </div>
                );
              })()}
              {detail.errors.map((e) => (
                <div key={e} className="text-red-700 dark:text-red-400">
                  {e}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Not read yet (read by themselves once saved). Every GSTR-1 / 1A and 2B JSON saved for the year and April – October next year is read: rate-wise sales, HSN, and the next year&apos;s items (tables 10, 11, 8C).</p>
          )}
        </div>
        {reading && (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Reading…
          </span>
        )}
      </div>

      {/* Rate-wise (RATE WISE DETAILS OF SALES) */}
      <div className="overflow-x-auto rounded-md border">
        <div className="border-b bg-muted/50 px-3 py-2">
          <div className="text-sm font-semibold">Sales by rate: GSTR-1, books and HSN</div>
          <div className="text-xs text-muted-foreground">
            Net of credit and debit notes. GSTR-1 with next year: invoices of the year as corrected in April – October next year (compare with the books). HSN is compared with GSTR-1 as filed in the year. Coloured: more than ₹{ROUND_OFF} apart. Green where GSTR-1 has more than the books, or more tax is charged than the rate gives; red otherwise. HSN must agree with GSTR-1, so it is red either way.
          </div>
        </div>
        <table className="text-xs">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th rowSpan={2} className="px-2 py-1 text-left font-medium">Rate</th>
              {["GSTR-1 as filed", "GSTR-1 with next year", "Books", "Books – GSTR-1", "HSN (table 17)", "HSN – GSTR-1 as filed"].map((h) => (
                <th key={h} colSpan={5} className="border-l px-2 py-1 text-center font-medium">
                  {h}
                </th>
              ))}
              <th rowSpan={2} className="border-l px-2 py-1 text-right font-medium" title="Tax at the rate on GSTR-1's taxable value, less the tax charged">
                Tax at rate – charged
              </th>
              {!readOnly && <th rowSpan={2} />}
            </tr>
            <tr className="border-b text-muted-foreground">
              <PairTh n={6} />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b">
                <td className="whitespace-nowrap px-2 py-0.5 font-medium">{rateLabel(r.key)}</td>
                <Pair h={r.asFiled} />
                <Pair h={r.corrected} />
                <Pair h={r.books} />
                <Pair h={r.booksDiff} diff="rate_books" />
                <Pair h={r.hsn} />
                <Pair h={r.hsnDiff} diff="rate_hsn" />
                <td className={cn("border-l px-2 py-0.5 text-right tabular-nums", big(r.taxCheck) && cn("font-semibold", toneClass(diffTone("rate_tax", r.taxCheck))))}>{r.taxCheck == null ? "" : money(r.taxCheck)}</td>
                {!readOnly && (
                  <td className="px-1">
                    {r.hsnDiff && (Math.abs(r.hsnDiff.taxable) >= 1 || Math.abs(totalTax(r.hsnDiff)) >= 1) && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setHsn(adjustHsn(hsnLines, r.key, r.hsnDiff!))} title="Put the difference into the largest HSN of this rate">
                        <Wand2 className="mr-1 h-3 w-3" /> Adjust HSN
                      </Button>
                    )}
                  </td>
                )}
              </tr>
            ))}
            <tr className="bg-muted/40 font-semibold">
              <td className="px-2 py-1">Total</td>
              <Pair h={totalRow((r) => r.asFiled)} />
              <Pair h={totalRow((r) => r.corrected)} />
              <Pair h={totalRow((r) => r.books)} />
              <Pair h={totalRow((r) => r.booksDiff)} diff="rate_books" />
              <Pair h={totalRow((r) => r.hsn)} />
              <Pair h={totalRow((r) => r.hsnDiff)} diff="rate_hsn" />
              <td className="border-l" />
              {!readOnly && <td />}
            </tr>
          </tbody>
        </table>
        {oneA && <OneABox oneA={oneA} state={state} onChange={onChange} readOnly={readOnly} periods={periods} toReturns={toReturns} />}
        {!booksRates && <p className="px-3 py-2 text-xs text-muted-foreground">Books by rate are not given yet: Books tab → &quot;By rate&quot; (same as GSTR-1, or typed), or the books from Tally.</p>}
      </div>

      {/* One rate, month by month */}
      {detail && monthKeys.length > 0 && (
        <div className="overflow-x-auto rounded-md border">
          <div className="flex flex-wrap items-center gap-2 border-b bg-muted/50 px-3 py-2">
            <span className="text-sm font-semibold">Period by period at</span>
            <Select value={shownRate} onValueChange={setRate}>
              <SelectTrigger className="h-7 w-56 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {monthKeys.map((k) => (
                  <SelectItem key={k} value={k}>
                    {rateLabel(k)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground">by the date of the invoice (a quarter for quarterly returns); books where given by period</span>
          </div>
          <table className="text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th rowSpan={2} className="px-2 py-1 text-left font-medium">
                  Period
                </th>
                {["GSTR-1 with next year", "Books", "Books – GSTR-1"].map((h) => (
                  <th key={h} colSpan={5} className="border-l px-2 py-1 text-center font-medium">
                    {h}
                  </th>
                ))}
              </tr>
              <tr className="border-b text-muted-foreground">
                <PairTh n={3} />
              </tr>
            </thead>
            <tbody>
              {periodRates.map((pr) => {
                const m = pr.period;
                const g = netOf(pr.gstr1?.[shownRate]);
                const b = pr.rates ? netOf(pr.rates[shownRate]) : null;
                return (
                  <tr key={m} className="border-b">
                    <td className="whitespace-nowrap px-2 py-0.5 font-medium">{keyLabel(m, periods)}</td>
                    <Pair h={g} />
                    <Pair h={b} />
                    <Pair h={b ? { taxable: b.taxable - g.taxable, igst: b.igst - g.igst, cgst: b.cgst - g.cgst, sgst: b.sgst - g.sgst, cess: b.cess - g.cess } : null} diff="rate_books" />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* HSN read month by month: a gap here makes table 17 (and Claude's) wrong */}
      {hsnShort.length > 0 && (
        <div className="rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          <div className="font-semibold">HSN summary missing or short in GSTR-1 for {hsnShort.length} month(s)</div>
          <div className="mt-1">
            {hsnShort.map((m) => `${monthLabel(m.month)}: sales ${money(m.sales)}, HSN ${money(m.hsn ?? 0)}`).join(" · ")}
          </div>
          <div className="mt-1">
            Table 17 can&apos;t be right until this is filled: check the month&apos;s GSTR-1 (table 12) on the portal, download its JSON again and upload it (Returns tab), or bring HSN from the books (Tally stock items). Claude is told about these months and won&apos;t load their sales onto other codes.
          </div>
        </div>
      )}

      {/* Table 17 by Claude, at the very end */}
      <ClaudeExchange
        title="HSN (table 17) checked by Claude: the last step"
        note="Once everything other than HSN is final (GSTR-9 tab → Mark final), Claude matches table 17 to the final figures by rate, using every HSN the client used (GSTR-1, books, table 17 now). Only table 17 is changed; nothing else is adjusted for HSN. Claude's table replaces the one below (you can still change it)."
        fileName={`gstr9-hsn-${client.gstin}-${client.fy}.json`}
        prompt={HSN_PROMPT}
        disabled={!state.final || readOnly}
        disabledText={readOnly ? "Filed: can't be changed." : "Mark the working final first (GSTR-9 tab): HSN is done after everything else."}
        makeFile={() => {
          const gstr9: Record<string, Record<string, number | undefined>> = {};
          for (const code of ["4A", "4B", "4C", "4D", "4E", "4F", "4G", "4H", "4I", "4J", "4K", "4L", "4M", "4N", "5A", "5B", "5C", "5D", "5E", "5F", "5G", "5M", "5N", "10", "11"]) gstr9[code] = values.get(code)?.value ?? {};
          const target: Record<string, Heads> = {};
          for (const row of rows) target[row.key] = row.books ?? row.corrected;
          return hsnRequest({ client, aato, final: state.final ?? null, gstr9, target, rates: rows, gstr1Hsn: detail?.gstr1.hsn ?? [], booksHsn: state.booksHsn ?? null, table17Now: hsnLines, hsnByMonth: hsnMonths });
        }}
        onAnswer={(text) => {
          const a = readHsnAnswer(text);
          if (state.hsn && !confirm(`Replace table 17 (${hsnLines.length} lines) with Claude's (${a.lines.length} lines)?`)) return;
          const notes = [a.notes, ...a.changes.map((c) => `${c.hsn}${c.rate ? ` @${c.rate}%` : ""}: ${c.what}${c.why ? ` (${c.why})` : ""}`)].filter(Boolean).join("\n").slice(0, 5000);
          onChange({ ...state, hsn: a.lines, hsnClaude: { at: new Date().toISOString(), by: userName, notes } });
          toast.success(`Table 17 from Claude: ${a.lines.length} lines. Check the rate-wise HSN columns above, then save the working`);
        }}
      />
      {state.hsnClaude && (
        <div className="rounded-md border border-violet-200 bg-violet-50/50 p-2 text-xs dark:border-violet-900 dark:bg-violet-950/20">
          <div className="font-medium">
            Table 17 from Claude, brought in {new Date(state.hsnClaude.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {state.hsnClaude.by}
          </div>
          {state.hsnClaude.notes && <pre className="mt-1 whitespace-pre-wrap font-sans text-muted-foreground">{state.hsnClaude.notes}</pre>}
        </div>
      )}

      {/* Table 17 */}
      <div className="space-y-2 rounded-md border">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/50 px-3 py-2">
          <div>
            <div className="text-sm font-semibold">GSTR-9 table 17: HSN summary of outward supplies</div>
            <div className="text-xs text-muted-foreground">
              {state.hsn ? "Corrected by staff (the GSTR-1 HSN summary was the start)." : "GSTR-1 table 12 of the year (with 1A), merged by HSN, rate and UQC."} {hsnLines.length} line{hsnLines.length === 1 ? "" : "s"}.
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={copy} disabled={!hsnLines.length}>
              <ClipboardCopy className="mr-1 h-3.5 w-3.5" /> Copy for the offline tool
            </Button>
            {!readOnly && (
              <>
                <Button size="sm" variant="outline" onClick={() => setHsn([...hsnLines, { hsn: "", desc: "", uqc: "NA", qty: 0, rate: "18", taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 }])}>
                  <Plus className="mr-1 h-3.5 w-3.5" /> Line
                </Button>
                {state.hsn && (
                  <Button size="sm" variant="ghost" onClick={() => confirm("Go back to GSTR-1's HSN summary? The corrections are lost.") && setHsn(null)}>
                    <RotateCcw className="mr-1 h-3.5 w-3.5" /> GSTR-1&apos;s
                  </Button>
                )}
              </>
            )}
          </div>
        </div>
        {(needed.blank.length > 0 || needed.rates.length > 0) && (
          <div className="m-3 rounded-md border border-red-300 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <div className="font-semibold">HSN not available: enter it by hand</div>
            <p className="mt-0.5">
              These amounts have no HSN code in GSTR-1, the books or Claude&apos;s answer. Type the code from the books or the sales invoices (with the description, UQC and quantity for goods). Nil-rated, exempt and non-GST supplies are reported in table 17 too.
            </p>
            {needed.rates.length > 0 && (
              <div className="mt-2 space-y-1">
                {needed.rates.map((r) => (
                  <div key={r.key} className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{rateLabel(r.key)}</span>
                    <span>
                      no HSN line: taxable {money(-r.hsnDiff!.taxable)}
                      {totalTax(r.hsnDiff!) ? `, tax ${money(-totalTax({ ...r.hsnDiff!, cess: 0 }))}` : ""}
                      {r.hsnDiff!.cess ? `, cess ${money(-r.hsnDiff!.cess)}` : ""}
                    </span>
                    {!readOnly && (
                      <Button size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => setHsn(adjustHsn(hsnLines, r.key, r.hsnDiff!))}>
                        <Plus className="mr-1 h-3 w-3" /> Add the line to enter its HSN
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
            {needed.blank.length > 0 && (
              <table className="mt-2">
                <thead>
                  <tr className="text-left">
                    {["Rate", "Taxable value", "Tax", "Cess", "HSN", "Description", "UQC", "Quantity"].map((h) => (
                      <th key={h} className="px-1 py-0.5 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {needed.blank.map((i) => {
                    const l = hsnLines[i];
                    const field = (k: "hsn" | "desc" | "uqc", w: string, placeholder: string) => (
                      <input
                        disabled={readOnly}
                        defaultValue={k === "desc" && /^(HSN to be entered|Difference with GSTR-1)/.test(l.desc) ? "" : l[k]}
                        key={`need-${k}-${i}-${l[k]}`}
                        placeholder={placeholder}
                        onBlur={(e) => {
                          const v = e.target.value.trim();
                          if (!v || v === l[k]) return;
                          editLine(i, { [k]: k === "uqc" ? v.toUpperCase() : v });
                        }}
                        className={cn("h-7 rounded border border-red-300 bg-background px-1.5 text-xs text-foreground", w)}
                      />
                    );
                    return (
                      <tr key={i}>
                        <td className="px-1 py-0.5 font-medium">{rateLabel(hsnRateKey(l.rate))}</td>
                        <td className="px-1 py-0.5 text-right tabular-nums">{money(l.taxable)}</td>
                        <td className="px-1 py-0.5 text-right tabular-nums">{money(l.igst + l.cgst + l.sgst)}</td>
                        <td className="px-1 py-0.5 text-right tabular-nums">{money(l.cess)}</td>
                        <td className="px-1 py-0.5">{field("hsn", "w-24", "HSN")}</td>
                        <td className="px-1 py-0.5">{field("desc", "w-48", "Description")}</td>
                        <td className="px-1 py-0.5">{field("uqc", "w-16", "UQC")}</td>
                        <td className="px-1 py-0.5">
                          <AmountInput value={l.qty} disabled={readOnly} onCommit={(n) => editLine(i, { qty: n ?? 0 })} className="min-w-[6rem]" />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}
        {checks.length > 0 && (
          <ul className="space-y-0.5 px-3 text-xs">
            {checks.slice(0, 30).map((c, i) => (
              <li key={i} className={c.level === "error" ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}>
                {c.text}
              </li>
            ))}
            {checks.length > 30 && <li className="text-muted-foreground">…and {checks.length - 30} more</li>}
          </ul>
        )}
        <div className="max-h-[32rem] overflow-auto">
          <table className="text-xs">
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b text-muted-foreground">
                {["HSN", "Description", "UQC", "Quantity", "Taxable value", "Conc.", "Rate %", "IGST", "CGST", "SGST", "Cess", ""].map((h) => (
                  <th key={h} className="px-1 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hsnLines.map((l, i) => {
                const flagged = checks.some((c) => c.index === i);
                const text = (k: "hsn" | "desc" | "uqc" | "rate", w: string) => (
                  <input
                    disabled={readOnly}
                    defaultValue={l[k]}
                    key={`${k}-${i}-${l[k]}`}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v === l[k]) return;
                      editLine(i, { [k]: k === "uqc" ? v.toUpperCase() : k === "rate" ? hsnRateKey(v) : v });
                    }}
                    className={cn("h-7 rounded border border-input bg-background px-1.5 text-xs", w)}
                  />
                );
                const amt = (k: "qty" | "taxable" | "igst" | "cgst" | "sgst" | "cess") => (
                  <AmountInput value={l[k]} disabled={readOnly} onCommit={(n) => editLine(i, { [k]: n ?? 0 })} className="min-w-[6rem]" />
                );
                return (
                  <tr key={i} className={cn("border-b", flagged && "bg-amber-50/60 dark:bg-amber-950/20")}>
                    <td className="px-1 py-0.5">{text("hsn", "w-24")}</td>
                    <td className="px-1 py-0.5">{text("desc", "w-48")}</td>
                    <td className="px-1 py-0.5">{text("uqc", "w-16")}</td>
                    <td className="px-1 py-0.5">{amt("qty")}</td>
                    <td className="px-1 py-0.5">{amt("taxable")}</td>
                    <td className="px-1 py-0.5 text-center">
                      <input type="checkbox" disabled={readOnly} checked={!!l.conc} onChange={(e) => editLine(i, { conc: e.target.checked })} />
                    </td>
                    <td className="px-1 py-0.5">{text("rate", "w-14")}</td>
                    <td className="px-1 py-0.5">{amt("igst")}</td>
                    <td className="px-1 py-0.5">{amt("cgst")}</td>
                    <td className="px-1 py-0.5">{amt("sgst")}</td>
                    <td className="px-1 py-0.5">{amt("cess")}</td>
                    <td className="px-1">
                      {!readOnly && (
                        <button className="text-muted-foreground hover:text-red-600" onClick={() => setHsn(hsnLines.filter((_, n) => n !== i))} title="Remove the line">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
              {hsnLines.length > 0 && (
                <tr className="bg-muted/40 font-semibold">
                  <td colSpan={4} className="px-2 py-1">
                    Total
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(hsnLines.reduce((s, l) => s + l.taxable, 0))}</td>
                  <td colSpan={2} />
                  <td className="px-2 py-1 text-right tabular-nums">{money(hsnLines.reduce((s, l) => s + l.igst, 0))}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(hsnLines.reduce((s, l) => s + l.cgst, 0))}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(hsnLines.reduce((s, l) => s + l.sgst, 0))}</td>
                  <td className="px-2 py-1 text-right tabular-nums">{money(hsnLines.reduce((s, l) => s + l.cess, 0))}</td>
                  <td />
                </tr>
              )}
            </tbody>
          </table>
          {!hsnLines.length && <p className="px-3 py-3 text-xs text-muted-foreground">No HSN yet: read the JSONs, or add the lines.</p>}
        </div>
      </div>

      {/* 9C table 9 */}
      <div className="overflow-x-auto rounded-md border">
        <div className="border-b bg-muted/50 px-3 py-2">
          <div className="text-sm font-semibold">GSTR-9C table 9: tax payable rate-wise as per the books</div>
          <div className="text-xs text-muted-foreground">From the books by rate (net of notes). Q is the tax paid as declared in GSTR-9 table 9 (cash + ITC, or payable where not typed). R = P – Q goes to table 10 / 11 with its reasons: green where more is paid than payable, red where short.</div>
        </div>
        <table className="text-xs">
          <thead>
            <tr className="border-b text-muted-foreground">
              {["", "Rate", "Taxable value", "Integrated tax", "Central tax", "State / UT tax", "Cess"].map((h) => (
                <th key={h} className="px-2 py-1 text-right font-medium first:text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {t9.map((r, i) => (
              <tr key={r.key} className="border-b">
                <td className="px-2 py-0.5 text-muted-foreground">{String.fromCharCode(65 + i)}</td>
                <td className="px-2 py-0.5 text-right font-medium">{r.label}</td>
                <td className="px-2 py-0.5 text-right tabular-nums">{money(r.books.taxable)}</td>
                <td className="px-2 py-0.5 text-right tabular-nums">{money(r.books.igst)}</td>
                <td className="px-2 py-0.5 text-right tabular-nums">{money(r.books.cgst)}</td>
                <td className="px-2 py-0.5 text-right tabular-nums">{money(r.books.sgst)}</td>
                <td className="px-2 py-0.5 text-right tabular-nums">{money(r.books.cess)}</td>
              </tr>
            ))}
            {[
              ["P", "Total tax payable as per books", p],
              ["Q", "Tax paid as declared in GSTR-9", q],
              ["R", "Unreconciled payment of tax (P – Q)", { taxable: 0, igst: p.igst - q.igst, cgst: p.cgst - q.cgst, sgst: p.sgst - q.sgst, cess: p.cess - q.cess }],
            ].map(([code, label, h]) => {
              const x = h as Heads;
              const diff = code === "R";
              return (
                <tr key={code as string} className={cn("border-b font-semibold", diff && "bg-muted/40")}>
                  <td className="px-2 py-0.5">{code as string}</td>
                  <td className="px-2 py-0.5 text-right">{label as string}</td>
                  <td />
                  {(["igst", "cgst", "sgst", "cess"] as const).map((k) => (
                    <td key={k} className={cn("px-2 py-0.5 text-right tabular-nums", diff && toneClass(diffTone("r9c_R", x[k])))}>
                      {money(x[k])}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!booksRates && <p className="px-3 py-2 text-xs text-muted-foreground">Give the books by rate to fill this table.</p>}
      </div>
    </div>
  );
}

// GSTR-1A in the rate-wise working, month by month for the months a 1A was
// filed: B2B by itself from the 1A zip / Excel (or typed), B2C typed by rate
// against the 1A PDF
function OneABox({ oneA, state, onChange, readOnly, periods, toReturns }: { oneA: OneAWorking; state: WorkingState; onChange: (next: WorkingState) => void; readOnly: boolean; periods: WorkPeriod[]; toReturns: () => void }) {
  if (!oneA.periods.length && !oneA.typed && !oneA.readAgain) return null;
  const setMonth = (start: string, side: "b2b" | "b2c", rates: RateTable | null) => {
    const entry: OneAEntry = { ...state.oneAMonths?.[start] };
    if (rates && Object.keys(rates).length) entry[side] = rates;
    else delete entry[side];
    const next = { ...state.oneAMonths };
    if (Object.keys(entry).length) next[start] = entry;
    else delete next[start];
    onChange({ ...state, oneAMonths: next });
  };
  const byMonth = () => {
    if (confirm("Enter GSTR-1A month by month? The figures typed by rate for the whole year are taken out.")) onChange({ ...state, oneAByRate: null });
  };
  return (
    <div className="space-y-3 border-t px-3 py-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">GSTR-1A in the rate-wise working, month by month</div>
          <p className="text-muted-foreground">
            For each month a GSTR-1A was filed. B2B comes by itself from the GSTR-1A zip or Excel (IMS outward supplies file), amended invoices too. B2C and the rest are only in the 1A PDF, without rates: type them by rate. Tables 4 / 5 come from the PDF.
          </p>
        </div>
        {!readOnly && (
          <Button size="sm" variant="outline" onClick={toReturns}>
            Upload GSTR-1A zip / Excel / PDF (Returns tab)
          </Button>
        )}
      </div>
      {oneA.readAgain && <div className="text-amber-700 dark:text-amber-400">The GSTR-1A zip was read before its amended invoices were counted: press &quot;Read everything again&quot;.</div>}
      {oneA.typed && (
        <div className="space-y-2 rounded-md border border-amber-300 p-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">GSTR-1A is typed by rate for the whole year: these figures are used, not the months below.</span>
            {!readOnly && (
              <Button size="sm" variant="outline" onClick={byMonth}>
                Enter it month by month
              </Button>
            )}
          </div>
          <RateEditor rates={oneA.typed} gstr1={null} readOnly={readOnly} onChange={(r) => onChange({ ...state, oneAByRate: Object.keys(r).length ? r : null })} />
        </div>
      )}
      {!oneA.typed && state.oneARate && oneA.rest && (
        <div className="flex flex-wrap items-center gap-2 text-amber-700 dark:text-amber-400">
          What is not typed below goes at {rateLabel(state.oneARate)} (chosen earlier for the whole year).
          {!readOnly && (
            <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={() => onChange({ ...state, oneARate: null })}>
              Take that out
            </button>
          )}
        </div>
      )}
      {!oneA.typed && oneA.periods.map((p) => <OneAMonth key={p.start} p={p} name={keyLabel(p.start, periods)} readOnly={readOnly} set={(side, r) => setMonth(p.start, side, r)} />)}
    </div>
  );
}

// Any rate can be chosen for a figure of the PDF
const PUT_RATES = ["5", "12", "18", "28", "40", "3", "exempt", "nil", "nongst", "zero"];
const nilHeads = (h: Heads) => (["taxable", "igst", "cgst", "sgst", "cess"] as const).every((k) => Math.abs(h[k]) < 1);

function OneAMonth({ p, name, readOnly, set }: { p: OneAPeriod; name: string; readOnly: boolean; set: (side: "b2b" | "b2c", r: RateTable | null) => void }) {
  const [open, setOpen] = useState<{ b2b: boolean; b2c: boolean }>({ b2b: false, b2c: false });
  const z = p.zip;
  const row = (label: string, h: Heads | null, opts: { diff?: boolean; strong?: boolean } = {}) => (
    <tr className={cn("border-b", opts.strong && "bg-muted/40 font-semibold")}>
      <td className="px-2 py-0.5">{label}</td>
      <HeadsTd h={h} cess diff={opts.diff ? "oneA_pdf" : undefined} />
    </tr>
  );
  const head = (
    <thead>
      <tr className="border-b text-muted-foreground">
        <th className="min-w-[14rem] px-2 py-1 text-left font-medium" />
        <HeadsTh cess />
      </tr>
    </thead>
  );
  // One side typed: against the PDF, with its editor
  const typing = (side: "b2b" | "b2c", target: Heads, from: RateTable | null) => {
    const typed = p[side];
    const diff = side === "b2b" ? p.b2bDiff : p.b2cDiff;
    return (
      <div className="space-y-2">
        {!readOnly && !p.noPdf && !nilHeads(target) && (
          <label className="flex flex-wrap items-center gap-2">
            All of the PDF&apos;s figure at one rate:
            <select
              value=""
              onChange={(e) => {
                if (!e.target.value || (typed && !confirm(`Replace what is typed for ${name}?`))) return;
                set(side, { [e.target.value]: { sales: { ...target }, notes: { ...ZERO_H } } });
                setOpen((o) => ({ ...o, [side]: true }));
              }}
              className="h-7 rounded border bg-background px-1"
            >
              <option value="">choose</option>
              {PUT_RATES.map((k) => (
                <option key={k} value={k}>
                  {rateLabel(k)}
                </option>
              ))}
            </select>
            or type it rate by rate.
          </label>
        )}
        <RateEditor rates={typed ?? {}} gstr1={from && Object.keys(from).length ? from : null} refLabel="the zip" readOnly={readOnly} onChange={(r) => set(side, r)} />
        {typed && (
          <table>
            {head}
            <tbody>
              {row("Typed, net of notes", rateTableTotal(typed))}
              {!p.noPdf && row("As per the 1A PDF", target)}
              {diff && row("Typed – PDF", diff, { diff: true, strong: true })}
            </tbody>
          </table>
        )}
      </div>
    );
  };
  const showB2b = !!p.b2b || open.b2b || (p.source === "none" && !nilHeads(p.pdfB2b));
  const showB2c = !!p.b2c || open.b2c || !nilHeads(p.pdfB2c);
  const link = (text: string, onClick: () => void) => (
    <button className="text-sky-700 hover:underline dark:text-sky-400" onClick={onClick}>
      {text}
    </button>
  );
  return (
    <div className="space-y-3 overflow-x-auto rounded-md border p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold">{name}</span>
        <span className={p.source === "none" ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"}>{p.source === "json" ? "GSTR-1A JSON read" : p.source === "zip" ? "GSTR-1A zip / Excel read" : "No GSTR-1A zip / Excel read"}</span>
        <span className={p.noPdf ? "text-amber-700 dark:text-amber-400" : "text-emerald-700 dark:text-emerald-400"}>{p.noPdf ? "No 1A PDF: upload it to compare, and for the B2C" : "1A PDF read"}</span>
      </div>
      {p.source === "json" ? (
        <p className="text-muted-foreground">The full GSTR-1A JSON has every figure by rate, B2B and B2C: nothing to type.</p>
      ) : (
        <>
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">B2B (registered)</span>
              <span className="text-muted-foreground">{p.b2b ? (p.source === "zip" ? "typed by rate: used in place of the zip" : "typed by rate") : p.source === "zip" ? "worked out from the zip / Excel" : "upload the GSTR-1A zip / Excel, or type it by rate"}</span>
              {!readOnly && !showB2b && link("Type it by rate instead", () => setOpen((o) => ({ ...o, b2b: true })))}
              {!readOnly && p.source === "zip" &&
                showB2b &&
                link("Back to the zip's figures", () => {
                  if (p.b2b && !confirm(`Take out the B2B typed for ${name}?`)) return;
                  if (p.b2b) set("b2b", null);
                  setOpen((o) => ({ ...o, b2b: false }));
                })}
            </div>
            {z && (
              <table>
                {head}
                <tbody>
                  {row("New invoices: zip", z.zip.b2b)}
                  {row("Credit less debit notes: zip", z.zip.notes)}
                  {row(`Amended invoices and notes (${z.amended}), change: zip`, z.zip.amend)}
                  {row("Net B2B: zip", addHeads(subHeads(z.zip.b2b, z.zip.notes), z.zip.amend), { strong: true })}
                  {!p.noPdf && row("Net B2B: 1A PDF", p.pdfB2b, { strong: true })}
                  {z.differs && row("New invoices: zip – PDF", z.diff.b2b, { diff: true })}
                  {z.differs && row("Notes: zip – PDF", z.diff.notes, { diff: true })}
                  {z.differs && row("Amended: zip – PDF", z.diff.amend, { diff: true })}
                </tbody>
              </table>
            )}
            {z && z.amendUnread > 0 && (
              <p className="text-amber-700 dark:text-amber-400">
                {z.amendUnread} amended document(s) whose original is not in any GSTR-1 JSON read (an earlier year&apos;s, or a month whose JSON is not saved): their change is not in the zip&apos;s figures above, only in the PDF&apos;s.
              </p>
            )}
            {!showB2b && p.zipRates && Object.keys(p.zipRates).length > 0 && (
              <table>
                <thead>
                  <tr className="border-b text-muted-foreground">
                    <th className="min-w-[14rem] px-2 py-1 text-left font-medium">Zip by rate, net (in the rate-wise figures above)</th>
                    <HeadsTh cess />
                  </tr>
                </thead>
                <tbody>
                  {sortRateKeys(Object.keys(p.zipRates)).map((k) => (
                    <tr key={k} className="border-b">
                      <td className="px-2 py-0.5 font-medium">{rateLabel(k)}</td>
                      <HeadsTd h={netOf(p.zipRates![k])} cess />
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {showB2b && typing("b2b", p.pdfB2b, p.zipRates)}
          </div>
          <div className="space-y-2 border-t pt-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">B2C and the rest (unregistered, exempt, exports)</span>
              {!p.noPdf && (
                <span className="text-muted-foreground">
                  As per the 1A PDF: taxable {money(p.pdfB2c.taxable)} · IGST {money(p.pdfB2c.igst)} · CGST {money(p.pdfB2c.cgst)} · SGST {money(p.pdfB2c.sgst)}
                </span>
              )}
              {!readOnly && !showB2c && link("Type it by rate", () => setOpen((o) => ({ ...o, b2c: true })))}
            </div>
            {showB2c && typing("b2c", p.pdfB2c, null)}
          </div>
        </>
      )}
    </div>
  );
}

const ZERO_H: Heads = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
