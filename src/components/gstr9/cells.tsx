"use client";

import { useEffect, useState } from "react";
import { diffTone, type Tone } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";

// Amounts on the GSTR-9 screens: two decimals, Indian grouping
export const money = (n: number | null | undefined) =>
  n == null ? "" : n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Typed amount: "1,23,456.50" or "-500" → number; blank → null
export function parseAmount(text: string): number | null | "bad" {
  const t = text.replace(/[,₹\s]/g, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : "bad";
}

// A number box that keeps what is typed until it loses focus
export function AmountInput({
  value,
  onCommit,
  className,
  disabled,
  highlight,
  title,
}: {
  value: number | null | undefined;
  onCommit: (value: number | null) => void;
  className?: string;
  disabled?: boolean;
  highlight?: boolean;
  title?: string;
}) {
  const [text, setText] = useState(value == null ? "" : String(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(value == null ? "" : String(value));
  }, [value, focused]);
  const bad = parseAmount(text) === "bad";
  return (
    <input
      inputMode="decimal"
      title={title}
      disabled={disabled}
      value={focused ? text : value == null ? "" : money(value)}
      onFocus={() => {
        setFocused(true);
        setText(value == null ? "" : String(value));
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        setFocused(false);
        const n = parseAmount(text);
        if (n !== "bad" && n !== (value ?? null)) onCommit(n);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      className={cn(
        "h-7 w-full min-w-[6.5rem] rounded border border-input bg-background px-1.5 text-right text-xs tabular-nums focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:bg-muted/40",
        highlight && "border-amber-400 bg-amber-50 dark:bg-amber-950/40",
        bad && "border-red-500",
        className
      )}
    />
  );
}

// A difference's colour (lib/gstr9-tone.ts), with what it means in the tip
const TONE_CLASS: Record<Tone, string> = { good: "text-emerald-700 dark:text-emerald-400", bad: "text-red-700 dark:text-red-400" };
const TONE_TITLE: Record<Tone, string> = { good: "Fine for the department", bad: "To look at: the department can question it" };
export const toneClass = (t: Tone | null) => (t ? TONE_CLASS[t] : "");
export const toneTitle = (t: Tone | null) => (t ? TONE_TITLE[t] : undefined);

// Tax by head, never one total (docs/GSTR9.md §7): the header cells and the
// value cells of Taxable / IGST / CGST / SGST (and Cess when asked for)
type HeadsLike = { taxable: number; igst: number; cgst: number; sgst: number; cess: number };
export const HEAD_NAMES = { taxable: "Taxable", igst: "IGST", cgst: "CGST", sgst: "SGST", cess: "Cess" } as const;
export const headKeys = (taxable = true, cess = false) =>
  (["taxable", "igst", "cgst", "sgst", "cess"] as const).filter((k) => (k !== "taxable" || taxable) && (k !== "cess" || cess));

export function HeadsTh({ taxable = true, cess = false, prefix = "", className }: { taxable?: boolean; cess?: boolean; prefix?: string; className?: string }) {
  return (
    <>
      {headKeys(taxable, cess).map((k) => (
        <th key={k} className={cn("px-2 py-1 text-right font-medium", className)}>
          {prefix}
          {HEAD_NAMES[k]}
        </th>
      ))}
    </>
  );
}

// diff: the difference's key (gstr9-tone.ts), coloured red or green by it
export function HeadsTd({ h, taxable = true, cess = false, diff, className, onClick }: { h: HeadsLike | null | undefined; taxable?: boolean; cess?: boolean; diff?: string; className?: string; onClick?: () => void }) {
  return (
    <>
      {headKeys(taxable, cess).map((k) => {
        const n = h ? h[k] : null;
        const tone = diff ? diffTone(diff, n) : null;
        return (
          <td key={k} title={toneTitle(tone)} className={cn("whitespace-nowrap px-2 py-0.5 text-right tabular-nums", tone && "font-semibold", toneClass(tone), className)}>
            {n == null ? (
              "—"
            ) : onClick ? (
              <button type="button" title="See the bills behind this figure" className="underline decoration-dotted underline-offset-2 hover:decoration-solid" onClick={onClick}>
                {money(n)}
              </button>
            ) : (
              money(n)
            )}
          </td>
        );
      })}
    </>
  );
}
