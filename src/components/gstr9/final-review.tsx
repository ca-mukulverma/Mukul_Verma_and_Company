"use client";

import { useState } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { REVIEW_PROMPT, readReviewAnswer } from "@/lib/gstr9-claude";
import type { IssueNote, WorkingState } from "@/lib/gstr9-working";
import { ClaudeExchange } from "./claude-exchange";
import { money } from "./cells";

// The last step before filing (docs/GSTR9.md §7.6): the whole working given
// to Claude, and the points Claude finds, each with who has it and done.

export function FinalReview({
  state,
  onChange,
  readOnly,
  userName,
  users,
  fileName,
  makeFile,
}: {
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  userName: string;
  users: { id: string; name: string }[];
  fileName: string;
  makeFile: () => unknown;
}) {
  const [openOnly, setOpenOnly] = useState(false);
  const review = state.claudeReview;
  const issues = state.issues ?? {};
  const setIssue = (key: string, patch: Partial<IssueNote>) => {
    const next: IssueNote = { ...(issues[key] ?? {}), ...patch };
    for (const k of Object.keys(next) as (keyof IssueNote)[]) if (next[k] === undefined || next[k] === "" || next[k] === false) delete next[k];
    const all = { ...issues };
    if (Object.keys(next).length) all[key] = next;
    else delete all[key];
    onChange({ ...state, issues: all });
  };
  const points = (review?.points ?? []).filter((p) => !openOnly || !issues[`claude|${p.id}`]?.done);
  return (
    <div className="space-y-2">
      <ClaudeExchange
        title="Claude's review of the whole working"
        note="After HSN: the complete working (every period's returns by head, the books, the differences, GSTR-9 tables 4–17 with staff's changes and notes, the portal's and last year's GSTR-9, next year's items and the open differences) goes to Claude, who points out everything to fix or explain before filing."
        fileName={fileName}
        prompt={REVIEW_PROMPT}
        disabled={readOnly || !state.final}
        disabledText={readOnly ? "Filed: can't be changed." : "Mark the working final first (above), then do HSN, then this."}
        makeFile={makeFile}
        onAnswer={(text) => {
          const a = readReviewAnswer(text);
          if (review && !confirm(`Replace Claude's earlier review (${review.points.length} points)?`)) return;
          onChange({ ...state, claudeReview: { at: new Date().toISOString(), by: userName, summary: a.summary, points: a.points } });
          toast.success(`${a.points.length} points from Claude: save the working`);
        }}
      />
      {review && (
        <div className="rounded-md border">
          <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
            <div>
              <div className="text-sm font-semibold">
                Claude&apos;s points ({review.points.filter((p) => !issues[`claude|${p.id}`]?.done).length} open of {review.points.length})
              </div>
              <div className="text-xs text-muted-foreground">
                Brought in {new Date(review.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {review.by}
              </div>
              {review.summary && <p className="mt-1 text-xs">{review.summary}</p>}
            </div>
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} /> Open only
            </label>
          </div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                {["", "Area", "Table", "Point", "What to do", "Amount", "Note", "Given to", "Done"].map((h) => (
                  <th key={h} className="px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((p) => {
                const key = `claude|${p.id}`;
                const note = issues[key] ?? {};
                return (
                  <tr key={p.id} className={cn("border-b align-top", note.done && "opacity-60")}>
                    <td className="px-2 py-1">
                      <span className={cn("rounded px-1 text-[10px] font-semibold uppercase", p.level === "error" ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" : p.level === "warn" ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" : "bg-muted text-muted-foreground")}>
                        {p.level === "error" ? "Fix" : p.level === "warn" ? "Check" : "Info"}
                      </span>
                    </td>
                    <td className="px-2 py-1">{p.area}</td>
                    <td className="px-2 py-1">{p.table ?? ""}</td>
                    <td className="max-w-[24rem] px-2 py-1">{p.text}</td>
                    <td className="max-w-[18rem] px-2 py-1 text-muted-foreground">{p.action ?? ""}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{p.amount != null ? money(p.amount) : ""}</td>
                    <td className="px-2 py-1">
                      <input
                        disabled={readOnly}
                        defaultValue={note.note ?? ""}
                        key={`${key}-${note.note ?? ""}`}
                        onBlur={(e) => e.target.value.trim() !== (note.note ?? "") && setIssue(key, { note: e.target.value.trim().slice(0, 500) || undefined })}
                        className="h-7 w-40 rounded border border-input bg-background px-1"
                      />
                    </td>
                    <td className="px-2 py-1">
                      <select disabled={readOnly} value={note.to ?? ""} onChange={(e) => setIssue(key, { to: e.target.value || undefined })} className="h-7 w-28 rounded border border-input bg-background px-1">
                        <option value="">—</option>
                        {users.map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-2 py-1 text-center">
                      <input type="checkbox" disabled={readOnly} checked={!!note.done} onChange={(e) => setIssue(key, { done: e.target.checked })} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
