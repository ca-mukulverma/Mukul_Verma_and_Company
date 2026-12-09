"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { ACCOUNTS_DESKS } from "@/lib/accounts/desks";

interface Person {
  id: string;
  name: string;
  email: string;
  role: string;
  desks: Record<string, string>;
}

// Admin: which staff work on which client's desk (docs/ACCOUNTS.md). First switch: may open it. Second switch
// (Gudakesa): Reviewer – may close a month. One person allotted alone is the reviewer anyway.
export function AccountsAllotment({ only }: { only?: string }) {
  const [people, setPeople] = useState<Person[] | null>(null);
  const desks = ACCOUNTS_DESKS.filter((d) => !only || d.code === only);

  useEffect(() => {
    fetch("/api/accounts/access")
      .then((r) => r.json())
      .then((d) => setPeople(d.people ?? []))
      .catch(() => setPeople([]));
  }, []);

  async function set(p: Person, desk: string, level: "none" | "staff" | "reviewer") {
    const r = await fetch("/api/accounts/access", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: p.id, desk, level }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return toast.error(d.error ?? "Not saved");
    setPeople(d.people);
    toast.success("Saved – the person sees it within a minute");
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Who works on {only ? desks[0]?.name : "each desk"}</CardTitle>
        <p className="text-sm text-muted-foreground">
          Admin always has every desk. Reviewer = may close a month (only Admin reopens one). If only one person is allotted a desk, that person is its reviewer.
        </p>
      </CardHeader>
      <CardContent>
        {!people ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left">
                  <th className="py-2 pr-4">Staff</th>
                  {desks.map((d) => (
                    <th key={d.code} className="py-2 pr-4" colSpan={d.hasReviewer ? 2 : 1}>
                      {d.name}
                    </th>
                  ))}
                </tr>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th />
                  {desks.map((d) => [<th key={d.code + "a"} className="py-1 pr-4 font-normal">Allotted</th>, d.hasReviewer ? <th key={d.code + "r"} className="py-1 pr-4 font-normal">Reviewer</th> : null])}
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className="border-b last:border-0">
                    <td className="py-2 pr-4">
                      <div className="font-medium">{p.name}</div>
                      <div className="text-xs text-muted-foreground">{p.email}</div>
                    </td>
                    {desks.map((d) => {
                      const lv = p.desks[d.code];
                      return [
                        <td key={d.code + "a"} className="py-2 pr-4">
                          <Switch checked={!!lv} onCheckedChange={(v) => set(p, d.code, v ? "staff" : "none")} />
                        </td>,
                        d.hasReviewer ? (
                          <td key={d.code + "r"} className="py-2 pr-4">
                            <Switch checked={lv === "reviewer"} disabled={!lv} onCheckedChange={(v) => set(p, d.code, v ? "reviewer" : "staff")} />
                          </td>
                        ) : null,
                      ];
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
