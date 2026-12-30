"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { BookOpen, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { has14, type R9cInput, type R9cState, type R9cWorking } from "@/lib/gstr9c";
import { expenseLabel, expenses14Tally, expenses14Types, fill14, total12A, type Expenses14 } from "@/lib/gstr9c-expenses";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { money } from "./cells";

// Table 14 of GSTR-9C: closed until clicked, and the click fills it with the
// books' ITC: purchases in A, all else in P as Others

export function useTable14({ job, input, working, r9c, locked, set }: { job: Gstr9JobDetail; input: R9cInput; working: R9cWorking; r9c: R9cState; locked: boolean; set: (next: Partial<R9cState>) => void }) {
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Expenses14 | null>(null);
  // What was typed elsewhere on the tab while the books load is kept: the
  // figures are put into the state as it is then (null: the tab was left)
  const now = useRef<{ r9c: R9cState; locked: boolean; set: typeof set } | null>(null);
  useEffect(() => {
    now.current = { r9c, locked, set };
    return () => {
      now.current = null;
    };
  });
  const total = total12A(working);

  const work = async (): Promise<Expenses14> => {
    const { state } = input;
    const sources = state.booksSource?.kind === "tally" ? job.books.sources.filter((s) => s.mapping) : [];
    if (!sources.length) return expenses14Types(input, total);
    const [{ loadBooksFile }, { workOutBooks }] = await Promise.all([import("./tally-pull"), import("@/lib/gstr9-books")]);
    const loaded = await Promise.all(sources.map(async (s) => ({ id: s.id, file: await loadBooksFile(s.fileId), mapping: s.mapping, filter: s.filter })));
    return expenses14Tally(loaded, workOutBooks(loaded, { gstin: job.gstin, fy: job.financialYear }, state.review ?? {}), total);
  };

  const take = async () => {
    if (busy || locked) return;
    if (!input.books.months || Math.abs(total) < 0.01) {
      set({ use14: true });
      return void toast.error("The books have no ITC yet: fill the books first (step 4)");
    }
    if (has14(r9c) && !confirm("Replace everything entered in table 14 with the ITC from the books?")) return;
    setBusy(true);
    try {
      const x = await work();
      const at = now.current;
      if (!at || at.locked) return;
      at.set(fill14(at.r9c, x));
      setFound(x);
      toast.success(x.from === "tally" ? "Table 14 is filled from the books: check the rows, then save" : "Table 14 has the books' ITC, split as in GSTR-9: these books have no expense ledgers. Check the split and type the values");
    } catch (e) {
      // Opened all the same, to type it
      now.current?.set({ use14: true });
      toast.error(e instanceof Error ? e.message : "The books could not be read");
    } finally {
      setBusy(false);
    }
  };

  // Closed and opened again, it has what it had
  const open = () => (has14(r9c) ? set({ use14: true }) : void take());

  return { busy, found, take, open };
}

export function Table14Fill({ fill, locked, children }: { fill: ReturnType<typeof useTable14>; locked: boolean; children: ReactNode }) {
  const { busy, found, take } = fill;
  return (
    <div className="space-y-2">
      {!locked && (
        <Button size="sm" onClick={take} disabled={busy}>
          {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <BookOpen className="mr-1 h-3.5 w-3.5" />} Take ITC from the books again
        </Button>
      )}
      {/* While filling, no box can be typed in: it would be written over */}
      <div
        inert={busy}
        className={busy ? "opacity-60" : undefined}
      >
        {children}
      </div>
      {found?.from === "tally" && (
        <details className="rounded-md border p-3 text-xs" open>
          <summary className="cursor-pointer font-semibold">Ledgers behind table 14, as just taken from Tally</summary>
          <p className="py-1 text-muted-foreground">Goods bought are in row A (Purchases); every other ledger, capital goods and freight included, is in row P as Others. If one belongs in the other row, change both rows above.</p>
          {found.blocked > 0 && (
            <p className="py-1 text-amber-700 dark:text-amber-400">
              ITC of ₹{money(found.blocked)} is on ledgers blocked under 17(5): in the total ITC, not in the eligible.
              {found.reversed > 0 ? ` The books also reverse ITC of ₹${money(found.reversed)} by journal: if that is the same ITC, add it back to the eligible, or it is taken off twice.` : ""}
            </p>
          )}
          {found.rest !== 0 && <p className="py-1 text-amber-700 dark:text-amber-400">ITC of ₹{money(found.rest)} in 12A is in no Tally voucher (added by hand, or reverse charge ticked): it is in row P.</p>}
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b text-muted-foreground">
                  <th className="px-2 py-1 text-left font-medium">Row</th>
                  <th className="px-2 py-1 text-left font-medium">Ledger</th>
                  <th className="px-2 py-1 text-right font-medium">Value</th>
                  <th className="px-2 py-1 text-right font-medium">ITC</th>
                </tr>
              </thead>
              <tbody>
                {found.ledgers.map((x) => (
                  <tr key={`${x.code}|${x.ledger}`} className="border-b">
                    <td className="px-2 py-0.5">
                      {x.code.slice(2)}. {expenseLabel(x.code)}
                    </td>
                    <td className="px-2 py-0.5">
                      {x.ledger}
                      {x.blocked > 0 ? " (blocked 17(5))" : ""}
                    </td>
                    <td className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">{money(x.value)}</td>
                    <td className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">{money(x.itc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
