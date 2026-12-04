import type { Stage } from "@/lib/gstr9";

export const STAGE_STYLE: Record<Stage, string> = {
  pending: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  working: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  sent_to_client: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300",
  approved: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
  gstr9_filed: "bg-orange-100 text-orange-900 dark:bg-orange-950 dark:text-orange-300",
  done: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
};
