"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

interface Person { id: string; name: string | null; email: string; audit: Record<string, string> }

// Admin: who works on which audit client. Staff = visits and marks; Reviewer = judges reasons, pushes, gets the
// 15-day report. Changing the visit staff later goes through Handover on the client's page.
export function AuditAllotment() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [clients, setClients] = useState<{ code: string; name: string }[]>([]);
  useEffect(() => {
    fetch("/api/audit/access")
      .then((r) => r.json())
      .then((d) => { setPeople(d.people ?? []); setClients(d.clients ?? []); })
      .catch(() => setPeople([]));
  }, []);

  async function set(p: Person, code: string, level: string) {
    const r = await fetch("/api/audit/access", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: p.id, code, level }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) return toast.error(d.error ?? "Not saved");
    setPeople(d.people);
    toast.success("Saved – the person sees it within a minute");
  }

  return (
    <Card>
      <CardHeader><CardTitle className="text-base">Who works on which audit client</CardTitle></CardHeader>
      <CardContent>
        {!people ? <Skeleton className="h-24" /> : !clients.length ? <p className="text-sm text-muted-foreground">Set up a client first.</p> : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground"><th className="py-2 pr-4">Person</th>{clients.map((c) => <th key={c.code} className="py-2 pr-4">{c.name}</th>)}</tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className="border-t">
                    <td className="py-2 pr-4">{p.name ?? p.email}</td>
                    {clients.map((c) => (
                      <td key={c.code} className="py-2 pr-4">
                        <select className="rounded border bg-background px-2 py-1" value={p.audit[c.code] ?? "none"} onChange={(e) => set(p, c.code, e.target.value)}>
                          <option value="none">–</option>
                          <option value="staff">Staff</option>
                          <option value="reviewer">Checker (reviewer)</option>
                        </select>
                      </td>
                    ))}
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
