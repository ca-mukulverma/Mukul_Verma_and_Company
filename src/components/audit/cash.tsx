"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { CashCount } from "@/lib/audit/types";
import { call, inr, uploadFile, when } from "./api";
import { drcr, ShareBar, SignNote } from "./ui";
import type { Overview } from "./overview";

// Physical cash count at the client's office (SOP section 1), compared with Tally's cash as of the last pull.
// A difference over ₹1 goes on the visit list as a high point.
export function CashTab({ code, o }: { code: string; o: Overview }) {
  const [data, setData] = useState<{ counts: CashCount[]; books: { ledger: string; balance: number }[]; lastPull: string | null } | null>(null);
  const [pieces, setPieces] = useState<Record<string, string>>({});
  const [coins, setCoins] = useState("");
  const [ledger, setLedger] = useState(o.cashLedgers[0] ?? "All");
  const [present, setPresent] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const load = () => call<NonNullable<typeof data>>(code, "cash").then((d) => d && setData(d));
  useEffect(() => { load(); }, [code]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = o.denominations.reduce((t, d) => t + d * (Number(pieces[d]) || 0), 0) + (Number(coins) || 0);
  const booksNow = data ? (ledger === "All" ? data.books.reduce((t, b) => t + b.balance, 0) : data.books.find((b) => b.ledger === ledger)?.balance ?? null) : null;

  async function save() {
    if (!present.trim()) return toast.error("Who from the client's office was present?");
    setBusy(true);
    const counts = Object.fromEntries(o.denominations.map((d) => [String(d), Number(pieces[d]) || 0]).filter(([, n]) => (n as number) > 0));
    const r = await call<{ count: CashCount }>(code, "cash", "POST", { cashLedger: ledger, counts, coins: Number(coins) || 0, present, note: note || undefined, photo });
    setBusy(false);
    if (!r) return;
    const d = r.count.difference;
    if (d !== null && Math.abs(d) > 1) toast.warning(`Saved. Difference ₹${d} – it is on the visit list.`);
    else toast.success("Saved – matches the books");
    setPieces({}); setCoins(""); setNote(""); setPhoto(undefined);
    load();
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {o.who.role !== "viewer" && (
        <Card>
          <CardHeader><CardTitle className="text-base">Count the cash</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {o.cashLedgers.length > 1 && (
              <select className="w-full rounded border bg-background px-2 py-2 text-sm" value={ledger} onChange={(e) => setLedger(e.target.value)}>
                {o.cashLedgers.map((l) => <option key={l}>{l}</option>)}
                <option value="All">All cash ledgers together</option>
              </select>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {o.denominations.map((d) => (
                <label key={d} className="flex items-center gap-2 text-sm">
                  <span className="w-14 text-right font-mono">₹{d} ×</span>
                  <Input type="number" inputMode="numeric" min={0} value={pieces[d] ?? ""} onChange={(e) => setPieces({ ...pieces, [d]: e.target.value })} />
                </label>
              ))}
              <label className="flex items-center gap-2 text-sm">
                <span className="w-14 text-right">Coins ₹</span>
                <Input type="number" inputMode="decimal" min={0} value={coins} onChange={(e) => setCoins(e.target.value)} />
              </label>
            </div>
            <div className="rounded bg-muted p-3 text-sm">
              <p>Counted: <b>{inr(total)}</b></p>
              <p>Books (last pull {when(data?.lastPull)}): {booksNow === null ? "–" : drcr(booksNow)}</p>
              {booksNow !== null && <p className={Math.abs(total - booksNow) > 1 ? "text-destructive" : "text-green-700"}>Difference: {inr(Math.round((total - booksNow) * 100) / 100)}</p>}
              <p className="text-xs text-muted-foreground">Entries made after the last pull are not in the books figure: press Check now on the Overview first (about 3 minutes) if needed.</p>
            </div>
            <Input placeholder="Present from the client's office (name)" value={present} onChange={(e) => setPresent(e.target.value)} />
            <Input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
            <label className="block text-sm text-muted-foreground">
              Photo of the cash book page / count sheet (optional){photo ? " – kept" : ""}
              <input type="file" accept="image/*" capture="environment" className="mt-1 block text-xs" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setPhoto((await uploadFile(code, f, "photo")) ?? undefined); }} />
            </label>
            <Button className="w-full" disabled={busy} onClick={save}>{busy ? "Saving…" : "Save the count"}</Button>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">Earlier counts</CardTitle>
            {data && <ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Cash counts" doc={() => ({ title: "Physical cash counts", subtitle: o.settings.name, sections: [{ note: "Difference = counted − books.", head: ["When", "Cash ledger", "Counted", "Books", "Difference", "By", "Present", "Note"], rows: data.counts.map((c) => [when(c.at), c.cashLedger, inr(c.total), drcr(c.books), inr(c.difference), c.by, c.present, c.note ?? ""]) }] })} size="xs" />}
          </div>
          <SignNote base="Difference = cash counted − cash in the books." plus="more cash in hand than the books show (a receipt not entered, or a payment entered twice)" minus="less cash in hand than the books show (a payment not entered, or cash missing)" />
        </CardHeader>
        <CardContent>
          {!data ? <Skeleton className="h-24" /> : !data.counts.length ? <p className="text-sm text-muted-foreground">None yet.</p> : (
            <ul className="space-y-2 text-sm">
              {data.counts.map((c) => (
                <li key={c.id} className="rounded border p-2">
                  <p>{when(c.at)} · {c.cashLedger} · counted {inr(c.total)} · books {drcr(c.books)}</p>
                  <p className={c.difference && Math.abs(c.difference) > 1 ? "text-destructive" : "text-muted-foreground"}>Difference {inr(c.difference)} · by {c.by}, present {c.present}{c.note ? ` · ${c.note}` : ""}</p>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
