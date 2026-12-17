"use client";

import { Fragment, useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { PairEntry, PairRow } from "@/lib/audit/more";
import type { RunResult } from "@/lib/audit/run";
import type { ShareDoc } from "@/lib/audit/share-text";
import { call, day, inr, when } from "./api";
import type { Overview } from "./overview";
import { drcr, Hint, ShareBar, SignNote } from "./ui";

type Run = RunResult & { by: string; problems: string[] };

export function T({ head, rows }: { head: string[]; rows: (string | number | null | undefined)[][] }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">Nothing.</p>;
  return (
    <div className="max-h-96 overflow-auto rounded border">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-muted/90 backdrop-blur"><tr className="text-left">{head.map((h, i) => <th key={i} className="whitespace-nowrap p-1.5 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t hover:bg-muted/30">{r.map((c, j) => <td key={j} className="p-1.5 align-top">{c ?? "–"}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

function Section({ title, hint, share, children, tone }: { title: string; hint: string; share?: React.ReactNode; children: React.ReactNode; tone?: "bad" }) {
  return (
    <Card className={tone === "bad" ? "border-rose-200" : ""}>
      <CardHeader className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className={`text-base ${tone === "bad" ? "text-rose-700" : ""}`}>{title}</CardTitle>
          {share}
        </div>
        <Hint>{hint}</Hint>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">{children}</CardContent>
    </Card>
  );
}

// The last run's workings (docs/AUDIT_DESK.md "Workings"): BRS, suspense, TDS, RCM, the two group companies (ledger by
// ledger, with the entries each side must pass), purchases against sales, and the data check against Tally.
// Purchase register vs GSTR-2B is on the GST tab. Balances are shown Dr / Cr as in Tally.
export function WorkingsTab({ code, o }: { code: string; o: Overview }) {
  const [run, setRun] = useState<Run | null | undefined>(undefined);
  useEffect(() => { call<{ run: Run | null }>(code, "run").then((d) => setRun(d?.run ?? null)); }, [code]);
  if (run === undefined) return <Skeleton className="h-64" />;
  if (!run) return <p className="text-sm text-muted-foreground">Run the checks on the Dashboard first.</p>;
  const w = run.work;
  const contacts = o.settings.contacts;
  const canSend = o.who.role !== "viewer";
  const sub = `${o.settings.name} · ${day(run.from)} – ${day(run.to)}`;
  const share = (d: () => ShareDoc, what: string) => <ShareBar code={code} doc={d} contacts={contacts} canSend={canSend} what={what} size="xs" />;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Run {when(run.at)} by {run.by} for {day(run.from)} – {day(run.to)}. Purchase register vs GSTR-2B is now on the GST tab.</p>

      <Section title="Bank reconciliation (BRS)" hint="Each bank statement uploaded against the bank ledger in Tally: entries matched, entries only on the statement (not yet in Tally), entries only in Tally (cheques not yet cleared), and entries made twice. Balances in Dr / Cr as in the books (Dr = money in the bank)."
        share={share(() => ({ title: "Bank reconciliation", subtitle: sub, sections: w.bank.flatMap((b) => [
          { title: `${b.ledger}: on the statement, not in Tally`, head: ["Date", "Narration", "Amount"], rows: b.match.notInBooks.map((l) => [day(l.date), l.narration, inr(l.amount)]) },
          ...(b.brs ? [{ title: `${b.ledger}: in Tally, not yet in the bank`, head: ["Date", "Vch", "Particulars", "Amount"], rows: [...b.brs.issuedNotCleared, ...b.brs.depositedNotCredited].map((l) => [day(l.date), l.number, l.other || l.narration, inr(l.amount)]) }] : []),
        ]) }), "Bank reconciliation")}>
        {!w.bank.length && <p className="text-muted-foreground">No bank statement uploaded for this period.</p>}
        {w.bank.length > 0 && <SignNote base="Statement amounts:" plus="money received in the bank" minus="money paid out of the bank" />}
        {w.bank.map((b) => (
          <div key={b.ledger} className="space-y-2 rounded-lg border p-3">
            <p className="font-medium">{b.ledger}</p>
            {b.brs && (
              <p>On {day(b.brs.date)}: books {drcr(b.brs.books)} · bank {drcr(b.brs.bank)} · worked {drcr(b.brs.worked)} · <span className={b.brs.difference && Math.abs(b.brs.difference) > 1 ? "font-medium text-rose-600" : "text-emerald-700"}>difference {inr(b.brs.difference)}</span></p>
            )}
            <p className="text-xs text-muted-foreground">{b.match.paired.length} matched · {b.match.notInBooks.length} on the statement only · {b.match.notInBank.length} in Tally only · {b.match.twice.length} entered twice</p>
            {b.match.notInBooks.length > 0 && <T head={["Date", "Statement narration", "Amount"]} rows={b.match.notInBooks.map((l) => [day(l.date), l.narration, inr(l.amount)])} />}
            {b.brs && (b.brs.issuedNotCleared.length + b.brs.depositedNotCredited.length > 0) && (
              <T head={["Date", "Vch", "In Tally, not yet in bank", "Amount"]} rows={[...b.brs.issuedNotCleared, ...b.brs.depositedNotCredited].map((l) => [day(l.date), l.number, l.other || l.narration, inr(l.amount)])} />
            )}
          </div>
        ))}
      </Section>

      <Section title="Suspense" hint="Every suspense ledger month by month, and the entries still open in it with their age. A rising balance means suspense is being used instead of being cleared."
        share={share(() => ({ title: "Suspense entries to clear", subtitle: sub, sections: w.suspense.map((s) => ({ title: s.ledger, note: `Month-end balance: ${s.months.map((m) => `${m.month} ${drcr(m.closing)}`).join(", ")}`, head: ["Date", "Vch", "Age (days)", "Narration", "Amount"], rows: s.open.map((x) => [day(x.date), `${x.type} ${x.number}`, x.age, x.narration, drcr(x.amount)]) })) }), "Suspense")}>
        {!w.suspense.length && <p className="text-muted-foreground">No suspense ledger used.</p>}
        {w.suspense.map((s) => (
          <div key={s.ledger} className="space-y-1">
            <p className="font-medium">{s.ledger}{s.rising && <span className="ml-2 text-rose-600">rising</span>}</p>
            <p className="text-xs text-muted-foreground">Month-end balance: {s.months.map((m) => `${m.month}: ${drcr(m.closing)}`).join(" · ")}</p>
            <T head={["Date", "Vch", "Age (days)", "Narration", "Amount"]} rows={s.open.map((x) => [day(x.date), `${x.type} ${x.number}`, x.age, x.narration, drcr(x.amount)])} />
          </div>
        ))}
      </Section>

      <Section title="TDS" hint="TDS due by bill and deposited by month, as the app works it today. The TDS method is being set up again with the firm; read these figures with care until then."
        share={share(() => ({ title: "TDS working", subtitle: sub, sections: [
          { title: "By month", head: ["Month", "Due", "Deducted", "Paid", "Paid on", "Due date"], rows: w.tdsMonths.map((m) => [m.month, inr(m.due), inr(m.deducted), inr(m.paid), m.paidOn ? day(m.paidOn) : "", day(m.dueDate)]) },
          { title: "By bill", head: ["Date", "Vch", "Party", "PAN", "Sec", "Amount", "Rate", "Due", "Deducted", "Note"], rows: w.tds.filter((r) => r.due > 0 || r.deducted > 0).map((r) => [day(r.date), r.voucher, r.party, r.pan || "none", r.section, inr(r.amount), `${r.rate}%`, inr(r.due), inr(r.deducted), r.reason ?? ""]) },
        ] }), "TDS")}>
        <T head={["Month", "Due", "Deducted", "Paid", "Paid on", "Due date"]} rows={w.tdsMonths.map((m) => [m.month, inr(m.due), inr(m.deducted), inr(m.paid), m.paidOn ? day(m.paidOn) : null, day(m.dueDate)])} />
        <T head={["Date", "Vch", "Party", "PAN", "Sec", "Amount", "Rate", "Due", "Deducted", "Note"]} rows={w.tds.filter((r) => r.due > 0 || r.deducted > 0).map((r) => [day(r.date), r.voucher, r.party, r.pan || "none", r.section, inr(r.amount), `${r.rate}%`, inr(r.due), inr(r.deducted), r.reason])} />
      </Section>

      <Section title="RCM" hint="Reverse charge on the ledgers chosen in Client Setup, bill by bill: whether the transporter's bill is in 2B (then GST is charged by them) and the RCM due. Month by month on the GST tab."
        share={share(() => ({ title: "RCM working", subtitle: sub, sections: [{ head: ["Date", "Vch", "Party", "Bill", "Amount", "In 2B", "RCM due"], rows: w.rcm.map((r) => [day(r.date), r.voucher, r.party, r.billNo, inr(r.amount), r.in2b ? "yes" : "no", inr(r.rcm)]) }] }), "RCM")}>
        <T head={["Date", "Vch", "Transporter", "Bill", "Amount", "In 2B", "RCM due"]} rows={w.rcm.map((r) => [day(r.date), r.voucher, r.party, r.billNo, inr(r.amount), r.in2b ? "yes" : "no", inr(r.rcm)])} />
      </Section>

      {w.interco && (
        <Section title="Between the two companies" hint="Each company's ledger for the other must show the same balance on opposite sides (Dr in one = Cr in the other), and every sale of one must be a purchase of the other.">
          <p>Here: {w.interco.aLedger ?? "no ledger"} {drcr(w.interco.aBalance)} · other company: {w.interco.bLedger ?? "no ledger"} {drcr(w.interco.bBalance)} · <span className={Math.abs(w.interco.difference) > 1 ? "font-medium text-rose-600" : "text-emerald-700"}>difference {inr(w.interco.difference)}</span></p>
          <p className="text-xs text-muted-foreground">In the period: sales {inr(w.interco.aToB.sales)} · purchases {inr(w.interco.aToB.purchases)} · loans {inr(w.interco.aToB.loans)} · other {inr(w.interco.aToB.other)}</p>
          <T head={["Books", "No.", "Date", "Amount"]} rows={w.interco.unmatched.map((u) => [u.side === "A" ? "Here" : "Other company", u.no, day(u.date), inr(u.amount)])} />
        </Section>
      )}

      {!!w.pairs?.length && <Pairs pairs={w.pairs} code={code} o={o} sub={sub} other={o.settings.partner ?? "the other company"} />}

      {w.ratio && (
        <Section title={`Purchases against sales, month by month (usual ${w.ratio.base ?? "–"}%, ${w.ratio.basis})`} hint="Purchases as a share of sales each month against the usual share. Much lower can mean purchase bills not entered yet; much higher, sales not entered or stock built up."
          share={share(() => ({ title: "Purchases against sales", subtitle: sub, sections: [{ head: ["Month", "Sales", "Purchases", "Purchases ÷ sales"], rows: w.ratio!.months.map((m) => [m.month, inr(m.sales), inr(m.purchases), m.ratio === null ? "" : m.ratio + "%"]) }] }), "Purchases against sales")}>
          <T head={["Month", "Sales", "Purchases", "Purchases ÷ sales"]} rows={w.ratio.months.map((m) => [m.month, inr(m.sales), inr(m.purchases), m.ratio === null ? "–" : m.ratio + "%"])} />
        </Section>
      )}

      {!!w.closing?.length && (
        <Section tone="bad" title={`Data check: app vs Tally balances (${w.closing.length} ledger(s))`} hint="An internal check of the app's own data, not a query for the client. The app works out each ledger's closing from the opening plus every entry it received from Tally, and compares it with the closing Tally itself reports. A difference means some entries did not reach the app (a missed pull, entries changed or deleted in Tally after the pull, a changed opening). Until it agrees, the workings on these ledgers are not complete: press Check now on the Dashboard so the agent pulls again."
          share={share(() => ({ title: "Data check: app vs Tally balances", subtitle: sub, sections: [{ note: "Difference = app − Tally.", head: ["Ledger", "Tally's closing", "Worked by the app", "Difference"], rows: w.closing.map((c) => [c.ledger, drcr(c.tally), drcr(c.here), inr(Math.round((c.here - c.tally) * 100) / 100)]) }] }), "Data check")}>
          <SignNote base="Difference = app − Tally." plus="the app has more debit (or less credit) than Tally: entries deleted / changed in Tally after the pull" minus="the app has less debit (or more credit) than Tally: entries not yet received from Tally" />
          <T head={["Ledger", "Tally's closing", "Worked by the app", "Difference"]} rows={w.closing.map((c) => [c.ledger, drcr(c.tally), drcr(c.here), inr(Math.round((c.here - c.tally) * 100) / 100)])} />
        </Section>
      )}
    </div>
  );
}

const E = (e: PairEntry) => [day(e.date), e.type, e.no, e.ref, e.narration, drcr(e.amount)];

// The two companies ledger by ledger: a difference opens the entries each side must pass or remove.
function Pairs({ pairs, code, o, sub, other }: { pairs: PairRow[]; code: string; o: Overview; sub: string; other: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const doc = (p: PairRow): ShareDoc => ({
    title: `Ledger reconciliation: ${p.mine} / ${p.theirs}`,
    subtitle: sub,
    intro: [`Our ledger ${p.mine}: ${drcr(p.mineBal)}. ${other}'s ledger ${p.theirs}: ${drcr(p.theirsBal)}. The two should be equal on opposite sides; difference ${inr(p.difference)}.`],
    sections: p.entries ? [
      { title: `To add in our ledger (in ${other}'s ledger, not in ours) – or ${other} removes them if wrong`, head: ["Date", "Type", "No.", "Ref", "Narration", `Amount in ${other}'s books`], rows: p.entries.theirsOnly.map(E) },
      { title: `To add in ${other}'s ledger (in ours, not in theirs) – or we remove them if wrong`, head: ["Date", "Type", "No.", "Ref", "Narration", "Amount in our books"], rows: p.entries.mineOnly.map(E) },
      { title: "Same entry, different amount: correct the wrong side", head: ["Date", "No.", "Ours", "Theirs"], rows: p.entries.amountDiff.map((d) => [day(d.mine.date), d.mine.no, drcr(d.mine.amount), drcr(d.theirs.amount)]) },
    ] : [{ head: ["Note"], rows: [["The two ledgers agree."]] }],
  });
  return (
    <Section title="The two companies, ledger by ledger" hint={`Each ledger here paired with its ledger in ${other}'s books. Balances should be equal on opposite sides (Dr here = Cr there). Click a pair with a difference to see, entry by entry, what to add or remove in our ledger and in theirs.`}>
      <SignNote base="Difference = our balance + their balance (should be nil)." plus="our side is more on debit (or theirs less on credit)" minus="their side is more on debit (or ours less on credit)" />
      <div className="overflow-auto rounded border">
        <table className="w-full text-xs">
          <thead className="bg-muted/80"><tr className="text-left"><th className="p-1.5" /><th className="p-1.5">Here</th><th className="p-1.5">In the other&apos;s books</th><th className="p-1.5 text-right">Here</th><th className="p-1.5 text-right">There</th><th className="p-1.5 text-right">Difference</th><th className="p-1.5 text-right">Their entries not here</th><th className="p-1.5 text-right">Our entries not there</th></tr></thead>
          <tbody>
            {pairs.map((p) => {
              const off = Math.abs(p.difference) >= 1 || !!p.entries?.theirsOnly.length || !!p.entries?.mineOnly.length;
              const isOpen = open === p.mine;
              return (
                <Fragment key={p.mine}>
                  <tr className={`border-t ${off ? "cursor-pointer hover:bg-muted/40" : ""} ${isOpen ? "bg-muted/40" : ""}`} onClick={() => off && setOpen(isOpen ? null : p.mine)}>
                    <td className="p-1.5">{off ? (isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />) : null}</td>
                    <td className="p-1.5">{p.mine}</td><td className="p-1.5">{p.theirs}</td>
                    <td className="p-1.5 text-right tabular-nums">{drcr(p.mineBal)}</td><td className="p-1.5 text-right tabular-nums">{drcr(p.theirsBal)}</td>
                    <td className={`p-1.5 text-right tabular-nums ${Math.abs(p.difference) >= 1 ? "font-medium text-rose-600" : "text-emerald-700"}`}>{inr(p.difference)}</td>
                    <td className="p-1.5 text-right">{p.entries?.theirsOnly.length ?? p.missing.filter((m) => m.side === "mine").length}</td>
                    <td className="p-1.5 text-right">{p.entries?.mineOnly.length ?? p.missing.filter((m) => m.side === "theirs").length}</td>
                  </tr>
                  {isOpen && (
                    <tr><td colSpan={8} className="bg-background p-3">
                      {!p.entries ? <p className="text-muted-foreground">Run the checks again to see the entries.</p> : (
                        <div className="space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs text-muted-foreground">Opening of the period: ours {drcr(p.entries.mineOpening)}, theirs {drcr(p.entries.theirsOpening)} (difference {inr(Math.round((p.entries.mineOpening + p.entries.theirsOpening) * 100) / 100)}).</p>
                            <ShareBar code={code} doc={() => doc(p)} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} what="Ledger reconciliation" size="xs" />
                          </div>
                          <Block title={`To add in OUR ledger ${p.mine}`} sub={`In ${other}'s ledger, not in ours (or ${other} removes them, if wrong)`} rows={p.entries.theirsOnly} />
                          <Block title={`To add in ${other.toUpperCase()}'S ledger ${p.theirs}`} sub={`In ours, not in theirs (or we remove them from ours, if wrong)`} rows={p.entries.mineOnly} />
                          {p.entries.amountDiff.length > 0 && (
                            <div><p className="font-medium">Same entry, different amount: correct the wrong side</p>
                              <T head={["Date", "No.", "Ours", "Theirs"]} rows={p.entries.amountDiff.map((d) => [day(d.mine.date), d.mine.no, drcr(d.mine.amount), drcr(d.theirs.amount)])} /></div>
                          )}
                        </div>
                      )}
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {pairs.some((p) => !p.entries && Math.abs(p.difference) >= 1) && <Button size="sm" variant="ghost" disabled>Run the checks again (Dashboard) to see the entries for every pair</Button>}
    </Section>
  );
}

function Block({ title, sub, rows }: { title: string; sub: string; rows: PairEntry[] }) {
  return (
    <div className="space-y-1">
      <p className="font-medium">{title} <span className="font-normal text-muted-foreground">({rows.length}) – {sub}</span></p>
      <T head={["Date", "Type", "No.", "Ref", "Narration", "Amount (Dr / Cr)"]} rows={rows.map(E)} />
    </div>
  );
}
