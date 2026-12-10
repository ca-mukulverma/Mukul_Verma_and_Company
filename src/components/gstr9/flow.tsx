"use client";

import { CheckCircle2, Circle, CircleDot } from "lucide-react";
import { cn } from "@/lib/utils";

// The order of work on a GSTR-9 (docs/GSTR9.md §2): eight steps, each a tab,
// each done or still open. Staff go left to right; a step's tick is worked
// out from the working, nothing is ticked by hand.

export interface FlowStep {
  tab: string;
  no: number;
  title: string;
  // What is still to do, or what was done
  hint: string;
  done: boolean;
}

export function FlowBar({ steps, current, onGo }: { steps: FlowStep[]; current: string; onGo: (tab: string) => void }) {
  // The step to work on: the first not done
  const next = steps.find((s) => !s.done)?.tab;
  return (
    <ol className="grid gap-1.5 sm:grid-cols-4 xl:grid-cols-8">
      {steps.map((s) => {
        const active = s.tab === current;
        return (
          <li key={s.tab}>
            <button
              type="button"
              onClick={() => onGo(s.tab)}
              className={cn(
                "flex h-full w-full flex-col items-start gap-0.5 rounded-md border px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/60",
                active && "border-primary ring-1 ring-primary",
                s.done ? "border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20" : s.tab === next ? "border-amber-300 bg-amber-50/60 dark:bg-amber-950/20" : ""
              )}
            >
              <span className="flex items-center gap-1.5 text-sm font-semibold">
                {s.done ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : s.tab === next ? <CircleDot className="h-4 w-4 text-amber-600" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                {s.no}. {s.title}
              </span>
              <span className="text-muted-foreground">{s.hint}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
