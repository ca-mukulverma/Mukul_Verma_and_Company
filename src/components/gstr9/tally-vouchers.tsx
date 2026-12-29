"use client";

import { Fragment, useDeferredValue, useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { addHeads, type Heads } from "@/lib/gst-read/types";
import { isCorrected, type BooksSource, type ClassifiedVoucher, type TallyBooksFile } from "@/lib/gstr9-books";
import { ITC_TYPE, LINE_NAMES } from "@/lib/gstr9-books-excel";
import { rateLabel } from "@/lib/gstr9-rates";
import { canLeave, indexVoucher, lineTotals, sidesOf, voucherSearch, type VoucherSide } from "@/lib/gstr9-voucher-list";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh, money } from "./cells";

// The books bill by bill, for a period or the year: sales, credit /
// debit notes and purchases apart, with a search; each voucher opens to its ledger lines

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
export const KIND_LABELS: Record<ClassifiedVoucher["kind"], string> = { sales: "Sale", note: "Note", purchase: "ITC", rcm: "RCM", transfer: "Transfer", setoff: "Set-off / tax paid", notposted: "Not posted in Tally", nogst: "Without GST, left out", held: "Held: to confirm", rcmtwice: "Left out: RCM booked twice", left: "Left out by staff", other: "Other" };
const SIDE_LABELS: Record<VoucherSide, string> = { sales: "Sales", notes: "Credit / debit notes", purchases: "Purchases", other: "Not in the figures" };
const SIDES: VoucherSide[] = ["sales", "notes", "purchases", "other"];
const SHOWN = 2000;
const badge = "mr-1 rounded px-1 text-[10px]";

const taxOf = (h: Heads) => h.igst + h.cgst + h.sgst + h.cess;

// What the voucher is on this side, and its amounts there
function onSide(v: ClassifiedVoucher, side: VoucherSide): { what: string; h: Heads | null; taxable: boolean } {
  if (side === "sales" || side === "notes") {
    const h = v.rates ? addHeads(...Object.values(v.rates)) : null;
    // In the notes a credit note is positive, so a debit note is negative
    const name = side === "sales" ? KIND_LABELS[v.kind] : h && (h.taxable || taxOf(h)) < 0 ? "Debit note" : "Credit note";
    return { what: [name, Object.keys(v.rates ?? {}).map(rateLabel).join(", ")].filter(Boolean).join(" · "), h, taxable: true };
  }
  if (side === "purchases") {
    if (v.rcm) return { what: `RCM liability${v.rcmIn ? `, ITC on RCM ${money(taxOf(v.rcmIn))}` : ""}`, h: v.rcm, taxable: true };
    if (v.rcmIn) return { what: "ITC on RCM", h: v.rcmIn, taxable: false };
    return { what: `ITC${v.reversal ? " reversed" : ""}${v.itcType ? ` · ${ITC_TYPE[v.itcType]}` : ""}`, h: v.itc ?? null, taxable: false };
  }
  return { what: KIND_LABELS[v.kind], h: v.held ?? v.twice ?? null, taxable: false };
}

// onLeave: sales and credit / debit notes ticked are kept out of GST (true), or taken back
export function VoucherList({ list, sources, onLeave }: { list: ClassifiedVoucher[]; sources: { s: BooksSource; file: TallyBooksFile }[]; onLeave?: (keys: string[], out: boolean) => void }) {
  const [side, setSide] = useState<VoucherSide>("sales");
  const [query, setQuery] = useState("");
  const [voucher, setVoucher] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const search = useDeferredValue(query.trim());

  const indexed = useMemo(() => list.map((v) => ({ v, sides: sidesOf(v), x: indexVoucher(v, sources[v.src]?.file.vouchers[v.idx]) })), [list, sources]);
  const found = useMemo(() => {
    const hit = voucherSearch(search);
    const matching = search ? indexed.filter((i) => hit(i.x)) : indexed;
    const of = (from: typeof indexed, s: VoucherSide) => from.filter((i) => i.sides.includes(s)).map((i) => i.v);
    return Object.fromEntries(SIDES.map((s) => [s, { rows: of(matching, s), all: of(indexed, s).length }])) as Record<VoucherSide, { rows: ClassifiedVoucher[]; all: number }>;
  }, [indexed, search]);
  const rows = found[side].rows;
  const totals = useMemo(() => lineTotals(rows, side), [rows, side]);
  // Sales and notes can be left out; on the last list, those staff left out taken back
  const leaving = side === "sales" || side === "notes";
  const canTick = (v: ClassifiedVoucher) => !!onLeave && canLeave(v, side);
  const tickable = rows.slice(0, SHOWN).filter(canTick);
  const chosen = list.filter((v) => ticked.has(v.key) && canTick(v) && sidesOf(v).includes(side));
  const allTicked = tickable.length > 0 && tickable.every((v) => ticked.has(v.key));
  const tick = (keys: string[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const k of keys) if (on) next.add(k);
      else next.delete(k);
      return next;
    });
  const openSide = (s: VoucherSide) => {
    setSide(s);
    setTicked(new Set());
  };
  const leaveChosen = () => {
    const out = leaving;
    // A sale kept out lowers the turnover and the output tax
    if (side === "sales" && !confirm(`Keep ${chosen.length} ${chosen.length === 1 ? "sale" : "sales"} out of GST: taxable ${money(chosenTotal.taxable)}, tax ${money(taxOf(chosenTotal))}?\n\nOnly for entries that are not in GSTR-1 and need not be.`)) return;
    onLeave?.(chosen.map((v) => v.key), out);
    setTicked(new Set());
    toast.success(`${chosen.length} ${chosen.length === 1 ? "entry" : "entries"} ${out ? "kept out of GST" : "taken back"}: fill the Books tab again`);
  };
  const chosenTotal = addHeads(...chosen.flatMap((v) => Object.values(v.rates ?? {})));
  const elsewhere = SIDES.filter((s) => s !== side && found[s].rows.length > 0);

  if (!list.length) return <p className="text-xs text-muted-foreground">No GST vouchers in this period.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <div className="inline-flex rounded-md border bg-background p-0.5">
          {SIDES.filter((s) => s !== "other" || found.other.all > 0).map((s) => (
            <button key={s} type="button" aria-pressed={side === s} onClick={() => openSide(s)} className={cn("rounded px-3 py-1", side === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              {SIDE_LABELS[s]} ({search ? `${found[s].rows.length} of ${found[s].all}` : found[s].all})
            </button>
          ))}
        </div>
        <div className="relative w-full max-w-md">
          <Search className="pointer-events-none absolute left-2 top-2 h-4 w-4 text-muted-foreground" />
          <Input value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the bills" placeholder="Bill no., party, GSTIN, amount, date, ledger, narration…" className="h-8 bg-background pl-8 pr-8 text-xs" />
          {query && (
            <button type="button" aria-label="Clear the search" title="Clear the search" onClick={() => setQuery("")} className="absolute right-2 top-2 text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      {totals.length > 0 && (
        <table className="text-xs">
          <thead>
            <tr className="text-muted-foreground">
              <th className="px-2 py-0.5 text-left font-medium">{search ? "Total of the bills found" : "Total"}</th>
              <HeadsTh cess />
              <th className="px-2 py-0.5 text-right font-medium">Bills</th>
            </tr>
          </thead>
          <tbody>
            {totals.map((t) => (
              <tr key={t.line} className="font-medium">
                <td className="px-2 py-0.5">{LINE_NAMES[t.line]}</td>
                <TaxableTd n={t.line === "itc" || t.line === "rcmIn" ? null : t.h.taxable} />
                <HeadsTd h={t.h} taxable={false} cess />
                <td className="px-2 py-0.5 text-right tabular-nums">{t.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {side === "notes" && rows.length > 0 && <p className="text-xs text-muted-foreground">Credit notes (taken off sales) are shown plus, debit notes (added to sales) minus.</p>}
      {onLeave && tickable.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={!chosen.length} onClick={leaveChosen}>
            {leaving ? "Keep out of GST" : "Take back into the books"}
            {chosen.length ? ` (${chosen.length})` : ""}
          </Button>
          <span className="text-muted-foreground">
            {leaving
              ? chosen.length
                ? `Ticked: taxable ${money(chosenTotal.taxable)}, tax ${money(taxOf(chosenTotal))}`
                : side === "sales"
                  ? "Tick an entry that is not for GST: its value and its output tax both go out of the figures. It moves to “Not in the figures”."
                  : "Tick the notes not given in GST: they are then neither taken off sales nor added to them, with their tax. They move to “Not in the figures”."
              : "Entries left out by staff can be ticked and taken back."}
          </span>
        </div>
      )}
      {rows.length ? (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                {tickable.length > 0 && (
                  <th className="px-2 py-0.5">
                    <input type="checkbox" aria-label="Tick all shown" checked={allTicked} onChange={(e) => tick(tickable.map((v) => v.key), e.target.checked)} />
                  </th>
                )}
                {["Date", "Type", side === "purchases" ? "No. (supplier's bill)" : "No.", "Party", "GSTIN", "Is"].map((h) => (
                  <th key={h} className="px-2 py-0.5 text-left font-medium">
                    {h}
                  </th>
                ))}
                <HeadsTh cess />
                <th className="px-2 py-0.5 text-left font-medium">Flags</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, SHOWN).map((v) => {
                const key = `${v.src}-${v.idx}`;
                const { what, h, taxable } = onSide(v, side);
                return (
                  <Fragment key={key}>
                    <tr className={cn("cursor-pointer border-b hover:bg-muted/40", v.flags.length && "bg-red-50 dark:bg-red-950/30")} onClick={() => setVoucher(voucher === key ? null : key)}>
                      {tickable.length > 0 && (
                        <td className="px-2 py-0.5 text-center" onClick={(e) => e.stopPropagation()}>
                          {canTick(v) && <input type="checkbox" aria-label={`Tick ${v.no}`} checked={ticked.has(v.key)} onChange={(e) => tick([v.key], e.target.checked)} />}
                        </td>
                      )}
                      <td className="whitespace-nowrap px-2 py-0.5">{day(v.d)}</td>
                      <td className="px-2 py-0.5">{v.vt}</td>
                      <td className="px-2 py-0.5">
                        {v.no}
                        {v.ref ? ` (${v.ref})` : ""}
                      </td>
                      <td className="max-w-[14rem] truncate px-2 py-0.5" title={v.party}>
                        {v.party}
                      </td>
                      <td className="px-2 py-0.5 font-mono">{v.gstin}</td>
                      <td className="px-2 py-0.5">
                        {v.journal && <span className={cn(badge, "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300")}>journal</span>}
                        {isCorrected(v.decided) && <span className={cn(badge, "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300")}>corrected</span>}
                        {what}
                      </td>
                      <TaxableTd n={h && taxable ? h.taxable : null} />
                      <HeadsTd h={h} taxable={false} cess />
                      <td className="px-2 py-0.5 text-red-700 dark:text-red-400">{v.flags.join("; ")}</td>
                    </tr>
                    {voucher === key && <VoucherLines v={v} source={sources[v.src]} />}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
          {rows.length > SHOWN && (
            <p className="px-2 py-1 text-xs text-muted-foreground">
              The first {SHOWN.toLocaleString("en-IN")} of {rows.length.toLocaleString("en-IN")} are shown: search to find any other.
            </p>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {search ? `Nothing found in ${SIDE_LABELS[side].toLowerCase()} for “${search}”.` : `No ${SIDE_LABELS[side].toLowerCase()} in this period.`}
          {search && elsewhere.map((s) => (
            <button key={s} type="button" className="ml-1 text-sky-700 hover:underline dark:text-sky-400" onClick={() => openSide(s)}>
              {found[s].rows.length} in {SIDE_LABELS[s].toLowerCase()}
            </button>
          ))}
        </p>
      )}
    </div>
  );
}

// ITC has no taxable value worked out: a dash, not nil
function TaxableTd({ n }: { n: number | null }) {
  return <td className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">{n == null ? "—" : money(n)}</td>;
}

// The voucher as entered in Tally: narration, ledger lines, stock items
function VoucherLines({ v, source }: { v: ClassifiedVoucher; source?: { s: BooksSource; file: TallyBooksFile } }) {
  const raw = source?.file.vouchers[v.idx];
  if (!raw) return null;
  const map = new Map(Object.entries(source.s.mapping?.ledgers ?? {}).map(([k, m]) => [k.toLowerCase(), m]));
  const roleOf = (name: string) => {
    const m = map.get(name.toLowerCase());
    return m ? `${m.role}${m.rate ? ` ${m.rate}%` : ""}` : "not mapped";
  };
  return (
    <tr>
      <td colSpan={13} className="bg-background px-6 py-1">
        {raw.nar && <div className="mb-1 italic text-muted-foreground">{raw.nar}</div>}
        <table className="text-xs">
          <tbody>
            {raw.l.map(([name, amt], i) => (
              <tr key={i}>
                <td className="pr-4">{name}</td>
                <td className="pr-4 text-muted-foreground">{roleOf(name)}</td>
                <td className="pr-2 text-right tabular-nums">{amt < 0 ? money(-amt) : ""}</td>
                <td className="text-right tabular-nums">{amt > 0 ? money(amt) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {raw.i?.length ? <div className="mt-1 text-muted-foreground">Items: {raw.i.map(([n, a, q]) => `${n} × ${q} = ${money(Math.abs(a))}`).join("; ")}</div> : null}
      </td>
    </tr>
  );
}
