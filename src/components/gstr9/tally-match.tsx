"use client";

import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Loader2, Scale } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ISSUE_REASONS, matchPurchases, matchSales, type BooksResult, type MatchLine } from "@/lib/gstr9-books";
import type { IssueNote, WorkingState } from "@/lib/gstr9-working";
import { billTone, TONE_NOTE } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh, toneClass } from "./cells";
import { loadDetailDocs } from "./tally-pull";

// Books against GSTR-1 and GSTR-2B invoice by invoice (docs/GSTR9.md §7.5):
// every difference listed for staff, each with a reason, a note, the person
// it is given to and done / open. Kept with the working.

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

export function MatchPanel({
  jobId,
  books,
  state,
  onChange,
  users,
  readOnly,
  hasDetail,
}: {
  jobId: string;
  books: BooksResult;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  users: { id: string; name: string }[];
  readOnly: boolean;
  hasDetail: boolean;
}) {
  const [lines, setLines] = useState<{ sales: MatchLine[]; purchases: MatchLine[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [which, setWhich] = useState<"sales" | "purchases">("sales");
  const [openOnly, setOpenOnly] = useState(true);
  const [mine, setMine] = useState<string>("");

  const run = async () => {
    setBusy(true);
    try {
      const docs = await loadDetailDocs(jobId);
      setLines({ sales: matchSales(books, docs.sales), purchases: matchPurchases(books, docs.purchases) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't match");
    } finally {
      setBusy(false);
    }
  };

  const issues = useMemo(() => state.issues ?? {}, [state.issues]);
  const setIssue = (key: string, patch: Partial<IssueNote>) => {
    const was = issues[key] ?? {};
    const next: IssueNote = { ...was, ...patch };
    for (const k of Object.keys(next) as (keyof IssueNote)[]) if (next[k] === undefined || next[k] === "" || next[k] === false) delete next[k];
    const all = { ...issues };
    if (Object.keys(next).length) all[key] = next;
    else delete all[key];
    onChange({ ...state, issues: all });
  };

  const list = useMemo(() => {
    const l = lines?.[which] ?? [];
    return l.filter((x) => (!openOnly || !issues[x.key]?.done) && (!mine || issues[x.key]?.to === mine));
  }, [lines, which, openOnly, mine, issues]);

  const count = (l: MatchLine[]) => ({ all: l.length, open: l.filter((x) => !issues[x.key]?.done).length });

  return (
    <div className="space-y-2 rounded-md border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">Books against the returns, invoice by invoice</div>
          <div className="text-xs text-muted-foreground">
            B2B sales and notes (party GSTIN in the books) with GSTR-1 as corrected; ITC (other than RCM) with the year&apos;s GSTR-2B, by the supplier&apos;s bill number (the voucher&apos;s reference, else its number). Give each difference a reason and a person; it is kept with the working.
          </div>
        </div>
        <Button size="sm" onClick={run} disabled={busy || !hasDetail} title={hasDetail ? undefined : "The JSONs are not read yet (read by themselves once saved)"}>
          {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Scale className="mr-1 h-3.5 w-3.5" />}
          {lines ? "Match again" : "Match"}
        </Button>
      </div>
      {lines && (
        <div className="space-y-2 px-3 pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex rounded-md border p-0.5">
              {(["sales", "purchases"] as const).map((k) => {
                const c = count(lines[k]);
                return (
                  <button key={k} onClick={() => setWhich(k)} className={cn("rounded px-2 py-1", which === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
                    {k === "sales" ? "Sales vs GSTR-1" : "ITC vs GSTR-2B"} ({c.open} open of {c.all})
                  </button>
                );
              })}
            </div>
            <label className="flex items-center gap-1">
              <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Open only
            </label>
            <select value={mine} onChange={(e) => setMine(e.target.value)} className="h-7 rounded border border-input bg-background px-1">
              <option value="">Everyone</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  Given to {u.name}
                </option>
              ))}
            </select>
          </div>
          <div className="max-h-[36rem] overflow-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="sticky top-0 z-10 bg-background">
                <tr className="border-b text-muted-foreground">
                  <th colSpan={5} />
                  <th colSpan={4} className="border-l px-2 py-0.5 text-center font-medium">
                    Books
                  </th>
                  <th colSpan={4} className="border-l px-2 py-0.5 text-center font-medium">
                    {which === "sales" ? "GSTR-1" : "GSTR-2B"}
                  </th>
                  <th colSpan={4} className="border-l px-2 py-0.5 text-center font-medium">
                    Difference (books – return)
                  </th>
                  <th colSpan={4} />
                </tr>
                <tr className="border-b text-muted-foreground">
                  {["Date", "Party", "GSTIN", "Number", "What"].map((h) => (
                    <th key={h} className="px-2 py-1 text-left font-medium">
                      {h}
                    </th>
                  ))}
                  <HeadsTh />
                  <HeadsTh />
                  <HeadsTh />
                  {["Reason", "Note", "Given to", "Done"].map((h) => (
                    <th key={h} className="px-2 py-1 text-left font-medium">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 1000).map((l) => {
                  const note = issues[l.key] ?? {};
                  return (
                    <tr key={l.key} className={cn("border-b align-top", note.done && "opacity-60")}>
                      <td className="whitespace-nowrap px-2 py-0.5">{day(l.date)}</td>
                      <td className="max-w-[12rem] truncate px-2 py-0.5">{l.name}</td>
                      <td className="px-2 py-0.5 font-mono">{l.gstin}</td>
                      <td className="px-2 py-0.5">{l.no}</td>
                      <td className={cn("px-2 py-0.5", l.side !== "both" && cn("font-medium", toneClass(billTone(`match_${which}`, l.diff))))}>{l.why}</td>
                      <HeadsTd h={l.books} />
                      <HeadsTd h={l.returns} />
                      <HeadsTd h={l.diff} diff={`match_${which}`} />
                      <td className="px-2 py-0.5">
                        <select disabled={readOnly} value={note.reason ?? ""} onChange={(e) => setIssue(l.key, { reason: e.target.value || undefined })} className="h-7 w-40 rounded border border-input bg-background px-1">
                          <option value="">—</option>
                          {ISSUE_REASONS.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-0.5">
                        <input
                          disabled={readOnly}
                          defaultValue={note.note ?? ""}
                          key={`${l.key}-${note.note ?? ""}`}
                          onBlur={(e) => e.target.value.trim() !== (note.note ?? "") && setIssue(l.key, { note: e.target.value.trim().slice(0, 500) || undefined })}
                          className="h-7 w-44 rounded border border-input bg-background px-1"
                        />
                      </td>
                      <td className="px-2 py-0.5">
                        <select disabled={readOnly} value={note.to ?? ""} onChange={(e) => setIssue(l.key, { to: e.target.value || undefined })} className="h-7 w-32 rounded border border-input bg-background px-1">
                          <option value="">—</option>
                          {users.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-2 py-0.5 text-center">
                        <input type="checkbox" disabled={readOnly} checked={!!note.done} onChange={(e) => setIssue(l.key, { done: e.target.checked })} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {list.length > 1000 && <p className="px-3 py-2 text-xs text-muted-foreground">The first 1,000 of {list.length} are shown: work through these first.</p>}
            {!list.length && <p className="px-3 py-3 text-xs text-muted-foreground">Nothing to show.</p>}
          </div>
          <p className="text-xs text-muted-foreground">Reasons, notes and who has each are saved with the working (Save working). {TONE_NOTE}</p>
        </div>
      )}
    </div>
  );
}
