"use client";

import { useEffect, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import type { LogEntry } from "@/lib/sg-desk/types";
import { monthName, todayIso } from "@/lib/sg-desk/util";
import { cn } from "@/lib/utils";
import { attempt, useDesk } from "./use-desk";

// What was sent to Tally, by whom, and Tally's answer
export function LogTab() {
  const desk = useDesk();
  const [month, setMonth] = useState(todayIso().slice(0, 7));
  const [log, setLog] = useState<LogEntry[] | null>(null);
  useEffect(() => {
    setLog(null);
    attempt(() => desk.readLog(month)).then((l) => setLog(l ?? []));
  }, [month, desk]);
  const months = Array.from({ length: 12 }, (_, i) => {
    const d = new Date(`${todayIso().slice(0, 7)}-01T00:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - i);
    return d.toISOString().slice(0, 7);
  });
  return (
    <Card>
      <CardContent className="space-y-2 p-3 text-sm">
        <select className="rounded border bg-background px-2 py-1" value={month} onChange={(e) => setMonth(e.target.value)}>
          {months.map((m) => (
            <option key={m} value={m}>
              {monthName(m)}
            </option>
          ))}
        </select>
        {!log ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : !log.length ? (
          <p className="text-muted-foreground">Nothing was sent to Tally this month.</p>
        ) : (
          <table className="w-full text-xs">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="py-1">When</th>
                <th>Who</th>
                <th>What</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {[...log].reverse().map((e, i) => (
                <tr key={i} className="border-t align-top">
                  <td className="whitespace-nowrap py-1 pr-2">{new Date(e.ts).toLocaleString("en-IN")}</td>
                  <td className="pr-2">{e.by}</td>
                  <td className="pr-2">{e.action}</td>
                  <td className={cn(e.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-600")}>
                    {e.ok ? "Done" : "Refused"}
                    {e.message ? ` – ${e.message}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}
