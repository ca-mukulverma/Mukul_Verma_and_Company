"use client";

import { useEffect, useState } from "react";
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
