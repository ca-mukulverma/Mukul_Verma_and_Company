"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { PartyFlag, PartyRow } from "@/lib/audit/parties";
import { call, day, inr, when } from "./api";
import type { Overview } from "./overview";
import { drcr, Hint, ShareBar } from "./ui";

const FLAGS: { id: PartyFlag; name: string }[] = [
  { id: "opening_only", name: "Only opening" },
  { id: "no_billing", name: "No billing" },
  { id: "no_receipt", name: "Not paid 90+ days" },
  { id: "old_dues", name: "Dues 180+ days" },
  { id: "wrong_side", name: "Wrong-side balance" },
  { id: "big", name: "Above materiality" },
  { id: "loan", name: "Loan among parties" },
  { id: "duplicate", name: "Same party, many ledgers" },
  { id: "dead", name: "Dead ledgers" },
];

interface Run { at: string; from: string; to: string; by: string; rows: PartyRow[]; counts: { opened: number; closed: number } }

// Debtors and creditors for Admin and the checker to decide on: who carries only an opening, who moves money without
// billing, who has not paid, the same party in many ledgers (docs/AUDIT_DESK.md "Parties").
export function PartiesTab({ code, o }: { code: string; o: Overview }) {
  const [run, setRun] = useState<Run | null | undefined>(undefined);
  const [flag, setFlag] = useState<PartyFlag>("opening_only");
  const [side, setSide] = useState<"all" | "debtor" | "creditor">("all");
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => call<{ run: Run | null }>(code, "parties").then((d) => setRun(d?.run ?? null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [code]);
  async function check() {
    setBusy(true);
    const r = await call<{ counts: { opened: number; closed: number }; rows: number }>(code, "parties", "POST", {});
    setBusy(false);
    if (r) { toast.success(`Checked ${r.rows} parties: ${r.counts.opened} new point(s), ${r.counts.closed} cleared`); load(); }
  }
  if (run === undefined) return <Skeleton className="h-64" />;
  const rows = (run?.rows ?? []).filter((r) => r.flags.includes(flag) && (side === "all" || r.side === side) && (!q || r.ledger.toLowerCase().includes(q.toLowerCase())));
  const n = (f: PartyFlag) => (run?.rows ?? []).filter((r) => r.flags.includes(f) && (side === "all" || r.side === side)).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Debtors and creditors</CardTitle>
        <CardDescription>{run ? `Checked ${when(run.at)} by ${run.by}, for ${day(run.from)} – ${day(run.to)}. Runs by itself on the 1st of every month.` : "Not checked yet."} The points (except dead ledgers and duplicates) go on the query list.</CardDescription>
        <Hint>Balances are Dr / Cr as in Tally: a debtor normally Dr (owes the client), a creditor normally Cr (the client owes them). Use Email / WhatsApp on a row to send that party its balance and dues for confirmation, or the bar above the list to send the whole list.</Hint>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          {o.who.role !== "viewer" && <Button size="sm" disabled={busy} onClick={check}><RefreshCw className="mr-2 h-4 w-4" />{busy ? "Checking…" : "Check now"}</Button>}
          <select className="rounded border bg-background px-2 py-1" value={side} onChange={(e) => setSide(e.target.value as typeof side)}><option value="all">Debtors and creditors</option><option value="debtor">Debtors</option><option value="creditor">Creditors</option></select>
          <Input className="w-48" placeholder="Search a party" value={q} onChange={(e) => setQ(e.target.value)} />
          <Button size="sm" variant="ghost" onClick={() => {
            const head = ["Ledger", "Side", "Group", "GSTIN", "Opening", "Closing", "Bills", "Billed", "Receipts/payments", "Last bill", "Last money", "Due 0-90", "91-180", "181-365", "Over 365", "Points"];
            const all = (run?.rows ?? []).filter((r) => r.flags.length && (side === "all" || r.side === side));
            const qv = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
            const blob = new Blob([[head, ...all.map((r) => [r.ledger, r.side, r.group, r.gstin, r.opening, r.closing, r.bills, r.billed, r.money, r.lastBill ?? "", r.lastMoney ?? "", r.age.d90, r.age.d180, r.age.d365, r.age.over, r.note])].map((x) => x.map(qv).join(",")).join("\n")], { type: "text/csv" });
            const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `${code}-parties.csv`; a.click();
          }}><Download className="mr-2 h-4 w-4" />All points (CSV)</Button>
          <div className="ml-auto"><ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what={FLAGS.find((f) => f.id === flag)?.name ?? "Parties"} size="xs" doc={() => ({
            title: `Debtors and creditors – ${FLAGS.find((f) => f.id === flag)?.name}`,
            subtitle: `${o.settings.name} · as on ${day(run?.to ?? null)}`,
            sections: [{ head: ["Ledger", "Side", "Group", "Opening", "Closing", "Bills", "Last bill", "Last money", "Due 180+", "What"], rows: rows.map((r) => [r.ledger, r.side, r.group, drcr(r.opening), drcr(r.closing), r.bills, day(r.lastBill), day(r.lastMoney), inr(Math.round((r.age.d365 + r.age.over) * 100) / 100), r.note]) }],
          })} /></div>
        </div>
        <div className="flex flex-wrap gap-2">{FLAGS.map((f) => <Button key={f.id} size="sm" variant={flag === f.id ? "default" : "outline"} onClick={() => setFlag(f.id)}>{f.name} ({n(f.id)})</Button>)}</div>
        <div className="max-h-[32rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background"><tr className="text-left text-muted-foreground"><th className="py-1 pr-3">Ledger</th><th className="pr-3">Opening</th><th className="pr-3">Closing</th><th className="pr-3">Bills</th><th className="pr-3">Last bill</th><th className="pr-3">Last money</th><th className="pr-3">Due 180+</th><th className="pr-3">What</th><th>Send to the party</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.ledger} className="border-t align-top">
                  <td className="py-1 pr-3">{r.ledger}<span className="block text-muted-foreground">{r.side} · {r.group}</span></td>
                  <td className="whitespace-nowrap pr-3">{drcr(r.opening)}</td><td className="whitespace-nowrap pr-3">{drcr(r.closing)}</td><td className="pr-3">{r.bills}</td>
                  <td className="pr-3">{day(r.lastBill)}</td><td className="pr-3">{day(r.lastMoney)}</td><td className="pr-3">{inr(Math.round((r.age.d365 + r.age.over) * 100) / 100)}</td>
                  <td className="pr-3">{r.note}</td>
                  <td><ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} only={["mail", "wa"]} size="xs" what={`Balance of ${r.ledger}`} doc={() => ({
                    title: `Balance confirmation – ${r.ledger}`,
                    subtitle: `${o.settings.name} · as on ${day(run?.to ?? null)}`,
                    sections: [{ head: ["Particulars", "Amount"], rows: [["Opening balance", drcr(r.opening)], ["Closing balance", drcr(r.closing)], ["Bills in the year", String(r.bills)], ["Last bill", day(r.lastBill)], ["Last payment / receipt", day(r.lastMoney)], ["Due 0-90 days", inr(r.age.d90)], ["Due 91-180 days", inr(r.age.d180)], ["Due 181-365 days", inr(r.age.d365)], ["Due over 365 days", inr(r.age.over)]] }],
                  })} /></td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={9} className="py-2 text-muted-foreground">{run ? "Nothing." : "Press Check now."}</td></tr>}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
