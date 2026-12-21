"use client";

import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { extensionCanSg, sgExtensionVersionNeeded, tallyExtensionVersion } from "@/components/billing/tally-extension";
import { inr, monthName } from "@/lib/sg-desk/util";
import { useDesk } from "./use-desk";

export function HomeTab({ go }: { go: (tab: string) => void }) {
  const desk = useDesk();
  const [ext, setExt] = useState<string | null>(null);
  useEffect(() => {
    setExt(tallyExtensionVersion());
    const t = setTimeout(() => setExt(tallyExtensionVersion()), 800);
    return () => clearTimeout(t);
  }, []);
  const info = desk.syncInfo;
  const byMonth = new Map<string, { count: number; checked: number; posted: number; total: number }>();
  for (const b of desk.index) {
    const m = byMonth.get(b.month) ?? { count: 0, checked: 0, posted: 0, total: 0 };
    m.count += b.count;
    m.checked += b.checked;
    m.posted += b.posted;
    m.total += b.total;
    byMonth.set(b.month, m);
  }
  const steps: [boolean, string, string][] = [
    [extensionCanSg(ext), `MV Company Tally extension ${sgExtensionVersionNeeded()} on this computer (the PC where TallyPrime runs)`, "tally"],
    [!!info?.at, `Read everything from Tally (ledgers, items and how ${desk.client.short} enters sales)`, "tally"],
    [desk.index.length > 0, "Bring in bills: the GSTR-1 Excel (credit bills) and the cash memo scan", "bring"],
    [desk.index.some((b) => b.checked > 0), "Check each bill against the hard copy and mark it checked", "check"],
    [desk.index.some((b) => b.posted > 0), "Enter checked bills in Tally", "check"],
  ];
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Steps</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {steps.map(([ok, text, tab], i) => (
            <div key={i} className="flex items-start gap-2">
              <Badge variant={ok ? "default" : "outline"} className="mt-0.5 w-12 justify-center">
                {ok ? "Done" : i + 1}
              </Badge>
              <button className="text-left hover:underline" onClick={() => go(tab)}>
                {text}
              </button>
            </div>
          ))}
          <p className="pt-2 text-xs text-muted-foreground">
            Signed in as {desk.me.name}
            {desk.me.isAdmin ? " (Admin)" : ""}. Nothing goes into Tally until you click.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Tally</CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 text-sm">
          {info?.at ? (
            <>
              <div>
                Company: <b>{info.company || desk.settings.company || "-"}</b>
              </div>
              <div>
                Last read {new Date(info.at).toLocaleString("en-IN")} by {info.by || "-"}: {info.ledgers} ledgers, {info.items} items, {info.sales} sales vouchers
              </div>
              {info.problem && <div className="text-amber-600">{info.problem}</div>}
            </>
          ) : (
            <div className="text-muted-foreground">Not read yet.</div>
          )}
          <Button size="sm" variant="outline" className="mt-2" onClick={() => go("tally")}>
            Tally &amp; Pattern
          </Button>
        </CardContent>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Bills by month</CardTitle>
        </CardHeader>
        <CardContent>
          {!byMonth.size ? (
            <p className="text-sm text-muted-foreground">No bills brought in yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1">Month</th>
                  <th className="text-right">Bills</th>
                  <th className="text-right">Checked</th>
                  <th className="text-right">In Tally</th>
                  <th className="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {[...byMonth.entries()]
                  .sort((a, b) => (a[0] < b[0] ? 1 : -1))
                  .map(([m, v]) => (
                    <tr key={m} className="border-t">
                      <td className="py-1">{m ? monthName(m) : "No date"}</td>
                      <td className="text-right">{v.count}</td>
                      <td className="text-right">{v.checked}</td>
                      <td className="text-right">{v.posted}</td>
                      <td className="text-right">{inr(v.total)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
