"use client";

import { cn } from "@/lib/utils";
import { useMemo } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { gstr9PartyTarget, useGstDownloads } from "@/components/compliance/gst-download-queue";
import { addHeads, Heads } from "@/lib/gst-read/types";
import { amendSplit, periodLabel } from "@/lib/gstr9-working";
import { purchaseKey, type ChangeLine, type PurchaseDoc } from "@/lib/gst-read/detail";
import { monthLabel } from "@/lib/gst-read/working";
import { claimedTotal, type JobDetail } from "@/lib/gstr9-detail";
import { nextYearMonths } from "@/lib/gstr9";
import type { WorkingState } from "@/lib/gstr9-working";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { HeadsTd, HeadsTh, money } from "./cells";

// The year's items in the next year's returns, and earlier years' items in
// this year's (docs/GSTR9.md §7.1 "LOB" sheets, tables 6A1, 8C, 10, 11, 13)

const SEC: Record<string, string> = { b2b: "B2B", b2cl: "B2C large", exp: "Export", cdnr: "Note (B2B)", cdnur: "Note (unregistered)", b2cs: "B2C small", nil: "Nil / exempt" };
const DOC: Record<PurchaseDoc["t"], string> = { inv: "Invoice", C: "Credit note", D: "Debit note", isd: "ISD", impg: "Bill of entry" };
const day = (d: string) => (d ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}` : "");

function Changes({ title, note, lines }: { title: string; note: string; lines: ChangeLine[] }) {
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="border-b bg-muted/50 px-3 py-2">
        <div className="text-sm font-semibold">{title}</div>
        <div className="text-xs text-muted-foreground">{note}</div>
      </div>
      {lines.length ? (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                <th colSpan={5} />
                {["Was", "Now", "Change"].map((h) => (
                  <th key={h} colSpan={4} className="border-l px-2 py-0.5 text-center font-medium">
                    {h}
                  </th>
                ))}
              </tr>
              <tr className="border-b text-muted-foreground">
                {["Date", "Type", "GSTIN", "Number", "Return"].map((h) => (
                  <th key={h} className="px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
                <HeadsTh />
                <HeadsTh />
                <HeadsTh />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i} className="border-b">
                  <td className="whitespace-nowrap px-2 py-0.5">{day(l.date)}</td>
                  <td className="px-2 py-0.5">{SEC[l.sec] ?? l.sec}</td>
                  <td className="px-2 py-0.5 font-mono">{l.gstin ?? ""}</td>
                  <td className="px-2 py-0.5">{l.num ?? ""}</td>
                  <td className="whitespace-nowrap px-2 py-0.5">
                    {l.filed ? monthLabel(l.filed) : "removed"}
                    {l.amended ? " (amended)" : ""}
                  </td>
                  <HeadsTd h={l.was} />
                  <HeadsTd h={l.now} />
                  <HeadsTd h={l.change} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">None.</p>
      )}
    </div>
  );
}

function Ticks({
  title,
  note,
  docs,
  ticked,
  onTicks,
  readOnly,
  goesTo,
  adjust,
}: {
  title: string;
  note: string;
  docs: PurchaseDoc[];
  ticked: string[];
  onTicks: (keys: string[]) => void;
  readOnly: boolean;
  goesTo: string;
  // The tick that adjusts the books' ITC by the ticked bills
  adjust: { on: boolean; label: string; note: string; onToggle: (on: boolean) => void };
}) {
  const set = new Set(ticked);
  const total = claimedTotal(docs, ticked);
  const all = addHeads(...docs.filter((d) => d.av).map((d) => d.h));
  const toggle = (k: string, on: boolean) => onTicks(on ? [...ticked, k] : ticked.filter((x) => x !== k));
  return (
    <div className="overflow-x-auto rounded-md border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">{title}</div>
          <div className="text-xs text-muted-foreground">{note}</div>
          <div className="mt-1 text-xs">
            Ticked (goes to {goesTo}): IGST {money(total.igst)} · CGST {money(total.cgst)} · SGST {money(total.sgst)} · Cess {money(total.cess)}
            <span className="text-muted-foreground">
              {" "}
              — ITC available in these documents: IGST {money(all.igst)} · CGST {money(all.cgst)} · SGST {money(all.sgst)}
            </span>
          </div>
          <label className={cn("mt-2 flex items-start gap-2 rounded border px-2 py-1.5 text-xs", adjust.on ? "border-sky-400 bg-sky-50 dark:bg-sky-950/30" : "border-dashed")}>
            <input type="checkbox" className="mt-0.5" disabled={readOnly} checked={adjust.on} onChange={(e) => adjust.onToggle(e.target.checked)} />
            <span>
              <span className="font-medium">{adjust.label}</span>
              {adjust.on && !set.size ? <span className="text-amber-700 dark:text-amber-400"> (no bill ticked yet: nothing adjusted)</span> : null}
              <span className="block text-muted-foreground">{adjust.note}</span>
            </span>
          </label>
        </div>
        {!readOnly && docs.length > 0 && (
          <div className="flex gap-1">
            <Button size="sm" variant="outline" onClick={() => onTicks(docs.filter((d) => d.av).map(purchaseKey))}>
              Tick all with ITC available
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onTicks([])}>
              Clear
            </Button>
          </div>
        )}
      </div>
      {docs.length ? (
        <div className="max-h-[28rem] overflow-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                {["Claimed", "Date", "Document", "Supplier", "GSTIN", "Number", "In 2B of", "ITC available", "IGST", "CGST", "SGST", "Cess"].map((h) => (
                  <th key={h} className="px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {docs.map((d) => {
                const k = purchaseKey(d);
                return (
                  <tr key={`${k}|${d.m}`} className="border-b">
                    <td className="px-2 py-0.5 text-center">
                      <input type="checkbox" disabled={readOnly} checked={set.has(k)} onChange={(e) => toggle(k, e.target.checked)} />
                    </td>
                    <td className="whitespace-nowrap px-2 py-0.5">{day(d.d)}</td>
                    <td className="px-2 py-0.5">
                      {DOC[d.t]}
                      {d.rc ? " (RCM)" : ""}
                    </td>
                    <td className="max-w-[14rem] truncate px-2 py-0.5">{d.nm}</td>
                    <td className="px-2 py-0.5 font-mono">{d.g}</td>
                    <td className="px-2 py-0.5">{d.n}</td>
                    <td className="whitespace-nowrap px-2 py-0.5">{monthLabel(d.m)}</td>
                    <td className="px-2 py-0.5">{d.av ? "Yes" : "No"}</td>
                    {(["igst", "cgst", "sgst", "cess"] as const).map((h) => (
                      <td key={h} className="px-2 py-0.5 text-right tabular-nums">
                        {money(d.h[h])}
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="px-3 py-2 text-xs text-muted-foreground">None.</p>
      )}
    </div>
  );
}

export function NextYearTab({
  job,
  detail,
  state,
  onChange,
  readOnly,
  userName = "",
}: {
  job: Gstr9JobDetail;
  detail: JobDetail | null;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  userName?: string;
}) {
  const queue = useGstDownloads();
  // A quarterly filer files GSTR-1 (and gets a quarterly 2B) for June and
  // September; the other months' IFF is optional
  const quarterly = job.periods.length > 0 && job.periods[job.periods.length - 1].quarterly;
  const next = useMemo(() => {
    const all = nextYearMonths(job.financialYear);
    return quarterly ? all.filter((m) => /-(06|09)$/.test(m)) : all;
  }, [job.financialYear, quarterly]);
  const label = (m: string) => (quarterly ? periodLabel({ start: `${m.slice(0, 5)}${String(Number(m.slice(5)) - 2).padStart(2, "0")}`, months: [0, 1, 2].map((i) => `${m.slice(0, 5)}${String(Number(m.slice(5)) - 2 + i).padStart(2, "0")}`), quarterly: true }) : monthLabel(m));
  const missing = useMemo(() => {
    if (!detail) return { g1: next, b2: next };
    return { g1: next.filter((m) => !detail.gstr1.monthsRead.includes(m)), b2: next.filter((m) => !detail.gstr2b.monthsRead.includes(m)) };
  }, [detail, next]);
  const party = !job.regular;

  const download = () => {
    if (!queue) return;
    const files = [...missing.g1.map((month) => ({ kind: "GSTR1_JSON" as const, month })), ...missing.b2.map((month) => ({ kind: "GSTR2B_JSON" as const, month }))];
    queue.enqueue({
      clientId: party ? `gstr9-${job.partyId}` : job.clientId!,
      clientName: job.name,
      gstin: job.gstin,
      files,
      ...(party && job.partyId && { target: gstr9PartyTarget({ jobId: job.id, partyId: job.partyId }) }),
    });
  };

  const setClaimed = (which: "next" | "prev", keys: string[]) => onChange({ ...state, claimed: { ...state.claimed, [which]: [...new Set(keys)] } });
  const setAdjust = (which: "next" | "prev", on: boolean) => onChange({ ...state, booksAdjust: { ...state.booksAdjust, [which]: on ? { by: userName, at: new Date().toISOString() } : null } });
  const sum = (h: Heads) => `taxable ${money(h.taxable)} · IGST ${money(h.igst)} · CGST ${money(h.cgst)} · SGST ${money(h.sgst)} · cess ${money(h.cess)}`;
  // Earlier years' documents: filed late ones are in tables 4 / 5 as the
  // portal fills them; amended ones are kept out of 4K / 4L (amendSplit)
  const earlierNote = useMemo(() => {
    if (!detail) return "";
    const first = detail.gstr1.prevYear.lines.filter((l) => !l.amended);
    const amended = detail.gstr1.prevYear.lines.filter((l) => l.amended);
    const split = amendSplit(job.year, detail);
    const parts = [`Dated before the year but filed in this year's returns${first.length ? ` (${sum(addHeads(...first.map((l) => l.change)))})` : ""}: in tables 4 / 5 as the portal fills them; decide with the previous year's tables 10 / 11.`];
    if (amended.length)
      parts.push(
        `Amended in this year's returns: kept out of 4K / 4L, as the portal does; they go to the previous year's tables 10 / 11. Their net change as per the GSTR-1 PDF: ${
          split.noPdf.length || split.unsplit.length ? "not known (see the checks on the GSTR-9 tab)" : sum(split.earlier)
        }. "Was" is blank where the earlier year's return isn't read.`
      );
    return parts.join(" ");
  }, [detail, job.year]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border p-3 text-xs">
        <div className="space-y-1">
          <div className="text-sm font-semibold">
            April – October {job.financialYear + 1}
            {quarterly ? " (quarterly returns: April – June and July – September)" : ""}
          </div>
          <div>
            GSTR-1 JSON:{" "}
            {missing.g1.length ? <span className="text-amber-700 dark:text-amber-400">missing for {missing.g1.map(label).join(", ")}</span> : <span className="text-emerald-700 dark:text-emerald-400">every month read</span>}
          </div>
          <div>
            GSTR-2B JSON:{" "}
            {missing.b2.length ? <span className="text-amber-700 dark:text-amber-400">missing for {missing.b2.map(label).join(", ")}</span> : <span className="text-emerald-700 dark:text-emerald-400">every month read</span>}
          </div>
          <p className="text-muted-foreground">
            {party
              ? "An outside party's files are saved on this job. The GSTR-1 JSON is asked for on the portal and collected in about 20 minutes (the bar at the bottom), with the party's login."
              : "The client's files are saved in Compliance. The GSTR-1 JSON is asked for on the portal and collected in about 20 minutes (the bar at the bottom)."}{" "}
            Once saved they are read by themselves.
          </p>
        </div>
        {queue && (missing.b2.length > 0 || missing.g1.length > 0) && (
          <Button onClick={download}>
            <Download className="mr-1 h-4 w-4" /> Download the missing files
          </Button>
        )}
      </div>

      {!detail ? (
        <p className="rounded-md border p-3 text-sm text-muted-foreground">The JSONs are not read yet: they are read by themselves once the GSTR-1 / 2B JSONs are saved (Returns &amp; files).</p>
      ) : (
        <>
          <Changes
            title={`Tables 10 / 11: this year's sales changed in GSTR-1 of April – October ${job.financialYear + 1}`}
            note={`Added or increased → 10: ${sum(detail.gstr1.nextYear.added)}. Reduced (amendments, credit notes) → 11: ${sum(detail.gstr1.nextYear.reduced)}.`}
            lines={detail.gstr1.nextYear.lines}
          />
          <Ticks
            title={`Tables 8C / 13: this year's bills in GSTR-2B of April – October ${job.financialYear + 1}`}
            note="Tick the bills whose ITC was claimed in GSTR-3B of April – October next year (from the books or the 3B). Only ticked bills count."
            docs={detail.gstr2b.nextYear}
            ticked={state.claimed?.next ?? []}
            onTicks={(k) => setClaimed("next", k)}
            readOnly={readOnly}
            goesTo="8C and 13"
            adjust={{
              on: !!state.booksAdjust?.next,
              label: "Add the ITC of the ticked bills to the books' ITC",
              note: "For books typed by hand or taken from the returns: they hold the ITC as claimed in this year's GSTR-3B, so this year's bills claimed next year are missing. Added month by month (bill date), marked as adjusted on the Books tab.",
              onToggle: (on) => setAdjust("next", on),
            }}
          />
          <Ticks
            title="Table 6A1: earlier years' bills in this year's GSTR-2B"
            note="Tick the bills of earlier years whose ITC was claimed in this year's GSTR-3B (it is in 6A, and comes out through 6A1)."
            docs={detail.gstr2b.prevYear}
            ticked={state.claimed?.prev ?? []}
            onTicks={(k) => setClaimed("prev", k)}
            readOnly={readOnly}
            goesTo="6A1"
            adjust={{
              on: !!state.booksAdjust?.prev,
              label: "Take the ITC of the ticked bills out of the books' ITC",
              note: "For books typed by hand or taken from the returns: they hold the ITC as claimed in this year's GSTR-3B, which has these earlier years' bills. Taken out in the month of the 2B, marked as adjusted on the Books tab.",
              onToggle: (on) => setAdjust("prev", on),
            }}
          />
          <Changes
            title="Earlier years' invoices in this year's GSTR-1"
            note={earlierNote}
            lines={detail.gstr1.prevYear.lines}
          />
          {detail.gstr1.later.length > 0 && <Changes title="Documents dated after the year in this year's GSTR-1" note="Their date is wrong, or they belong to the next year: check them." lines={detail.gstr1.later} />}
        </>
      )}
    </div>
  );
}
