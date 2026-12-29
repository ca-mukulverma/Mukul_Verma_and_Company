"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, FileUp, Loader2, Plug, RefreshCw, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiError } from "@/components/compliance/types";
import { downloadTallyExtension, extensionCanReadBooks, tallyExtensionVersion, BOOKS_EXTENSION_VERSION } from "@/components/billing/tally-extension";
import { addHeads, ZERO, type Heads } from "@/lib/gst-read/types";
import { monthLabel } from "@/lib/gst-read/working";
import { rateLabel, sortRateKeys } from "@/lib/gstr9-rates";
import { acceptSuggestion, isCorrected, itc6bSplit, keepAsEntered, leaveOut, ROLE_LABELS, workOutBooks, type BooksResult, type BooksSource, type JobBooks, type Mapping, type Suggestion, type TallyBooksFile, type VoucherFilter } from "@/lib/gstr9-books";
import { booksDiffer, booksWaiting, sumBooks, type BookMonth, type Itc6bBill, type Values, type VoucherReview, type WorkingState, type WorkPeriod } from "@/lib/gstr9-working";
import { addRateTables } from "@/lib/gstr9-rates";
import { cn } from "@/lib/utils";
import { AmountInput, HeadsTd, HeadsTh, money } from "./cells";
import { MappingPanel } from "./tally-mapping";
import { MatchPanel } from "./tally-match";
import { KIND_LABELS, VoucherList } from "./tally-vouchers";
import { StateSplitPanel, TakeFromFirm } from "./tally-states";
import { statesInTaxLedgers, stateName } from "@/lib/gstr9-states";
import type { PanGstin } from "@/lib/gstr9-pan";
import { loadBooksFile, loadDetailDocs, readFromTally, readTallyXmlFiles, saveBooksFile, tallyCompanies } from "./tally-pull";

// Books from Tally (docs/GSTR9.md §7.5): each Tally company of the GSTIN read
// (by the extension on the PC with TallyPrime, or an XML exported by hand),
// its ledgers mapped (Claude's file, checked by staff), the books worked out
// month by month with every voucher behind each figure, matched with the
// returns, and then put into the Books tab.

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

interface Job {
  id: string;
  name: string;
  gstin: string;
  financialYear: number;
  fy: string;
}

export function TallyTab({
  job,
  periods,
  books: initial,
  state,
  onChange,
  users,
  readOnly,
  hasDetail,
  userName,
  reading,
  pan,
  onBooks,
  onAutoFilled,
  fillNow = false,
  onFillNow,
}: {
  job: Job;
  periods: WorkPeriod[];
  books: JobBooks;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  users: { id: string; name: string }[];
  readOnly: boolean;
  hasDetail: boolean;
  userName: string;
  // The page is reading files into the working: nothing is filled meanwhile
  reading: boolean;
  // The GSTINs of the firm (empty: not known yet)
  pan: PanGstin[];
  // The companies or a mapping changed (kept when the tab is opened again)
  onBooks: (books: JobBooks) => void;
  // The books went into the working by themselves
  onAutoFilled: () => void;
  // Asked from the summary or differences: fill once every company is loaded,
  // then say whether it was done
  fillNow?: boolean;
  onFillNow?: (done: boolean) => void;
}) {
  const [books, setBooks] = useState<JobBooks>(initial);
  const [files, setFiles] = useState<Record<string, TallyBooksFile | "loading" | { error: string }>>({});
  const [adding, setAdding] = useState(!initial.sources.length);
  const [mappingOf, setMappingOf] = useState<string | null>(null);
  const [splitOf, setSplitOf] = useState<string | null>(null);
  const own = job.gstin.slice(0, 2);

  // The books files, loaded once each
  useEffect(() => {
    for (const s of books.sources) {
      if (files[s.fileId]) continue;
      setFiles((f) => ({ ...f, [s.fileId]: "loading" }));
      loadBooksFile(s.fileId)
        .then((file) => setFiles((f) => ({ ...f, [s.fileId]: file })))
        .catch((e) => setFiles((f) => ({ ...f, [s.fileId]: { error: e instanceof Error ? e.message : "Couldn't load" } })));
    }
  }, [books.sources, files]);

  const put = async (body: Record<string, unknown>) => {
    try {
      const { data } = await axios.put<JobBooks>(`/api/gstr9/jobs/${job.id}/books`, body);
      setBooks(data);
      onBooks(data);
      return data;
    } catch (e) {
      toast.error(apiError(e, "Couldn't save"));
      throw e;
    }
  };

  const loaded = books.sources.map((s) => ({ s, file: files[s.fileId] })).filter((x): x is { s: BooksSource; file: TallyBooksFile } => !!x.file && x.file !== "loading" && !("error" in x.file));
  const result = useMemo<BooksResult | null>(
    () => (loaded.length ? workOutBooks(loaded.map(({ s, file }) => ({ id: s.id, file, mapping: s.mapping, filter: s.filter })), { gstin: job.gstin, fy: job.financialYear }, state.review ?? {}) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [books, files, job.gstin, job.financialYear, state.review]
  );
  // One Tally company for several GSTINs, taken whole or not wholly split:
  // another state's supplies would be in this GSTIN's books
  const whole = loaded.filter(({ s }) => s.filter.kind === "all").map(({ s, file }) => ({ s, states: statesInTaxLedgers(file, own) })).filter((x) => x.states.length);
  const stateOpen = whole.length > 0 || !!result?.stateDoubts.length || !!result?.notPlaced.length;
  // A mapping made for another GSTIN: this one's ledgers are not for GST in it
  const ownIgnored = (result?.ignored ?? []).flatMap((x) => x.list.filter((l) => l.code === own));
  const allMapped = books.sources.length > 0 && books.sources.every((s) => s.mapping);

  // Every company's file is in: before that the figures are only a part
  const allLoaded = loaded.length === books.sources.length;
  const failed = books.sources.some((s) => typeof files[s.fileId] === "object" && "error" in (files[s.fileId] as object));

  // true: filled (not when staff say no to a question)
  const fill = async (): Promise<boolean> => {
    if (!result) return false;
    if (!allLoaded) {
      toast.error(`${books.sources.filter((s) => !loaded.some((l) => l.s.id === s.id)).map((s) => s.company).join(", ")}: the books are not loaded yet. Wait for them, or the figures would be without them`);
      return false;
    }
    const typed = Object.values(state.books ?? {}).some((m) => m && Object.keys(m).length) || Object.keys(state.booksYear ?? {}).length > 0;
    if (whole.length && !confirm(`${whole.map((w) => w.s.company).join(", ")} also has tax ledgers of ${[...new Set(whole.flatMap((w) => w.states))].map(stateName).join(", ")}, and all its vouchers are taken: the books of this GSTIN would have the other states' too. Fill anyway?`)) return false;
    if (result.notPlaced.length && !confirm(`${result.notPlaced.flatMap((n) => n.ledgers).length} GST ledger(s) are not given to a state. Fill anyway?`)) return false;
    if (ownIgnored.length && !confirm(`${ownIgnored.length} tax / sales ledger(s) of ${stateName(own)} are mapped "not for GST": their figures are left out. Fill anyway?`)) return false;
    if (result.stateDoubts.length && !confirm(`The state of ${result.stateDoubts.length} voucher(s) is in doubt: they go with their tax ledger. Fill anyway?`)) return false;
    if (typed && !confirm("Replace the books typed in the Books tab (and their rates) with these figures from Tally?")) return false;
    if (result.localInOne.length && !confirm(`${result.localInOne.map((b) => b.ledger).join(", ")} hold CGST and SGST together but are mapped as one of them: CGST and SGST are wrong. Fill anyway?`)) return false;
    if (result.bothSides.length && !confirm(`${result.bothSides.map((b) => b.ledger).join(", ")} carry both output tax and ITC but are mapped one way only: the output tax and ITC are wrong. Fill anyway?`)) return false;
    if (result.partGst.length && !confirm(`${result.partGst.length} scheme / discount / credit note ledger(s) have GST in some entries only but are mapped one way for all: the taxable value of credit notes is wrong. Fill anyway?`)) return false;
    if (result.unmapped.length && !confirm(`${result.unmapped.length} ledger(s) are not mapped and are left out. Fill anyway?`)) return false;
    const adds = state.bookAdds ?? [];
    const keepAdds = !adds.length || confirm(`${adds.length} figure(s) were added to the books separately, with reasons (Books tab). Keep them on top of the books from Tally?\n\nOK: keep them · Cancel: take them out`);
    if (result.suggestions.length && !confirm(`${result.suggestions.length} CGST / SGST / IGST correction(s) are not decided yet: the books go in as entered in Tally for those. Fill anyway?`)) return false;
    if (result.leftOut.held && !confirm(`${result.leftOut.held} journal(s) have output tax or ITC without a sale, purchase, expense or party, and are left out until you decide them ("Entries to check"). Fill anyway, without them?`)) return false;
    // A quarter's figures go on its first month (the return period)
    const nextBooks: WorkingState["books"] = {};
    const nextRates: NonNullable<WorkingState["bookRates"]> = {};
    for (const p of periods) {
      const b = sumBooks(p.months.map((m) => result.months[m]));
      if (b) nextBooks[p.key] = { ...b };
      const list = p.months.map((m) => result.rates[m]).filter(Boolean);
      if (list.length) nextRates[p.key] = { rates: addRateTables(...list) };
    }
    // 6B: capital goods and input services of bills found in the year's 2B
    let itc6b: WorkingState["itc6b"] = null;
    if (hasDetail) {
      try {
        const docs = await loadDetailDocs(job.id);
        const split = itc6bSplit(result, docs.purchases, job.financialYear);
        const tax = (h: { igst: number; cgst: number; sgst: number; cess: number }) => ({ integrated: h.igst, central: h.cgst, state: h.sgst, cess: h.cess });
        const list = split.list.map((b) => ({ k: b.k, no: b.no, party: b.party, g: b.g, d: b.d, t: b.t, v: tax(b.h), in2b: b.in2b, m: b.m, nk: b.nk }));
        // Bills ticked as claimed next year stay ticked when filled again
        const late = (state.itc6b?.late ?? []).filter((k) => list.some((b) => b.k === k && b.in2b === "year"));
        itc6b = {
          cg: tax(split.cg),
          is: tax(split.is),
          bills: split.bills,
          notIn2b: { cg: tax(split.notIn2b.cg), is: tax(split.notIn2b.is), count: split.notIn2b.count },
          list,
          late,
          at: new Date().toISOString(),
          by: userName,
        };
      } catch {
        toast.warning("The GSTR-2B bills couldn't be loaded: 6B capital goods / input services not filled");
      }
    }
    onChange({
      ...state,
      books: nextBooks,
      booksMode: "monthly",
      booksYear: undefined,
      bookRates: nextRates,
      booksHsn: result.hsn.length ? result.hsn : null,
      booksSource: { kind: "tally", at: new Date().toISOString(), by: userName, companies: books.sources.map((s) => s.company), branch: result.branch },
      itc6b,
      bookAdds: keepAdds ? adds : [],
    });
    toast.success(
      `The Books tab is filled from Tally${itc6b ? `; 6B capital goods and input services from ${itc6b.bills.cg + itc6b.bills.is} bill(s) found in GSTR-2B${itc6b.notIn2b.count ? ` (${itc6b.notIn2b.count} not in GSTR-2B, left in inputs)` : ""}` : "; 6B split waits for the JSONs to be read"}: save the working`,
      { duration: 10_000 }
    );
    return true;
  };

  // Mapped, nothing to decide and no books in the working yet: put in by
  // itself, once, so the differences and summary have them
  const differs = useMemo(() => !!result && allLoaded && allMapped && state.booksSource?.kind === "tally" && booksDiffer(state, Object.fromEntries(periods.map((p) => [p.key, sumBooks(p.months.map((m) => result.months[m]))]))), [result, allLoaded, allMapped, state, periods]);
  const waiting = booksWaiting(state, books.sources) ?? (differs ? "changed" : null);
  const clean = !!result && allLoaded && !result.bothSides.length && !result.localInOne.length && !result.partGst.length && !result.unmapped.length && !result.suggestions.length && !result.leftOut.held && !stateOpen && !ownIgnored.length;
  const autoFill = waiting === "empty" && clean && hasDetail && !reading && !readOnly && !state.final && !(state.bookAdds ?? []).length && state.booksMode !== "yearly";
  const autoFilled = useRef(false);
  useEffect(() => {
    if (!autoFill || autoFilled.current) return;
    autoFilled.current = true;
    fill().then((done) => done && onAutoFilled());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFill]);

  const asked = useRef(false);
  useEffect(() => {
    if (!fillNow) {
      asked.current = false;
      return;
    }
    if (asked.current || reading) return;
    if (readOnly || !allMapped || failed) {
      asked.current = true;
      if (!readOnly) toast.error(failed ? "A company's books couldn't be loaded: read it again, then fill" : "Map every company first, then fill the books");
      onFillNow?.(false);
      return;
    }
    if (!allLoaded || !result) return;
    asked.current = true;
    fill().then((done) => onFillNow?.(done));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillNow, reading, readOnly, allMapped, allLoaded, failed, result]);

  return (
    <div className="space-y-3">
      <div className="rounded-md border p-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold">Tally companies of this GSTIN</div>
            <p className="text-xs text-muted-foreground">
              One line per Tally company (a branch kept in its own Tally is a company here). A company with several GSTINs: take only this GSTIN&apos;s vouchers, by the GSTIN on the voucher or, when Tally has one GSTIN for all, by state ledgers. Transfers between branches of this GSTIN are mapped as &quot;Branch transfer&quot; and left out.
            </p>
          </div>
          {!readOnly && !adding && (
            <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
              <Plug className="mr-1 h-3.5 w-3.5" /> Add a company
            </Button>
          )}
        </div>
        {books.sources.length > 0 && (
          <table className="mt-2 w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                {["Company", "Period", "Vouchers", "Read", "Vouchers taken", "Mapping", ""].map((h) => (
                  <th key={h} className="px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {books.sources.map((s) => {
                const f = files[s.fileId];
                return (
                  <tr key={s.id} className="border-b align-top">
                    <td className="px-2 py-1 font-medium">
                      {s.company}
                      {f && f !== "loading" && "error" in f && <div className="text-red-600">{f.error}</div>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-1">
                      {day(s.from)} to {day(s.to)}
                    </td>
                    <td className="px-2 py-1 tabular-nums">{s.vouchers}</td>
                    <td className="px-2 py-1 text-muted-foreground">
                      {s.how === "tally" ? "From Tally" : "XML"} · {new Date(s.pulledAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                      {s.pulledBy ? ` · ${s.pulledBy}` : ""}
                    </td>
                    <td className="px-2 py-1">
                      <FilterPicker source={s} file={f && f !== "loading" && !("error" in f) ? f : null} readOnly={readOnly} onSave={(filter) => put({ action: "filter", sourceId: s.id, filter })} onStates={() => setSplitOf(splitOf === s.id ? null : s.id)} />
                    </td>
                    <td className="px-2 py-1">
                      <button className={cn("underline-offset-2 hover:underline", s.mapping ? "text-emerald-700 dark:text-emerald-400" : "font-medium text-amber-700 dark:text-amber-400")} onClick={() => setMappingOf(mappingOf === s.id ? null : s.id)}>
                        {s.mapping ? `${Object.keys(s.mapping.ledgers).length} ledgers (${s.mapping.source === "claude" ? "Claude" : "staff"}, ${s.mapping.by})` : "Not mapped yet: map"}
                      </button>
                    </td>
                    <td className="whitespace-nowrap px-2 py-1 text-right">
                      {!readOnly && (
                        <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          title="Remove this company"
                          onClick={() => confirm(`Remove ${s.company} and its books file? Its mapping goes too.`) && put({ action: "remove", sourceId: s.id }).catch(() => undefined)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {adding && !readOnly && (
        <AddCompany
          job={job}
          sources={books.sources}
          onCancel={books.sources.length ? () => setAdding(false) : undefined}
          onAdded={async (file, fileId, how, replaces) => {
            await put({ action: "add", company: file.company, fileId, from: file.from, to: file.to, vouchers: file.vouchers.length, readAt: file.readAt, how, replaces });
            setFiles((x) => ({ ...x, [fileId]: file }));
            setAdding(false);
          }}
        />
      )}

      {!readOnly && (
        <TakeFromFirm
          others={pan.filter((x) => x.jobId && x.jobId !== job.id)}
          mine={books.sources}
          onTake={async (fromJob, source) => {
            await put({ action: "take", fromJob, sourceId: source.id });
            setAdding(false);
            toast.success(source.filter.kind === "states" ? `Taken: only ${stateName(own)}'s vouchers go in here` : "Taken: choose which vouchers are this GSTIN's");
          }}
        />
      )}

      {whole.map(({ s, states }) => (
        <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-xs dark:bg-red-950/30">
          <span>
            <b>{s.company}</b> has tax ledgers of {states.map(stateName).join(", ")} too, but all its vouchers are taken here. GSTR-9 is for this GSTIN only: split it by state.
          </span>
          {!readOnly && (
            <Button size="sm" onClick={() => setSplitOf(s.id)}>
              Split by state ledgers
            </Button>
          )}
        </div>
      ))}
      {result && (result.stateDoubts.length > 0 || result.notPlaced.length > 0) && (
        <div className="rounded-md border border-amber-400 p-3 text-xs">
          {result.notPlaced.length > 0 && <div>{result.notPlaced.flatMap((n) => n.ledgers).length} GST ledger(s) are not given to a state: {result.notPlaced.flatMap((n) => n.ledgers).slice(0, 8).join(", ")}.</div>}
          {result.stateDoubts.length > 0 && <div>The state of {result.stateDoubts.length} voucher(s) is in doubt: decide them in the split.</div>}
          <Button size="sm" variant="outline" className="mt-1 h-7" onClick={() => setSplitOf(loaded[result.stateDoubts[0]?.src ?? result.notPlaced[0]?.src]?.s.id ?? null)}>
            Open the split
          </Button>
        </div>
      )}
      {loaded.map(({ s, file }, src) =>
        splitOf === s.id ? (
          <StateSplitPanel
            key={s.id}
            source={s}
            file={file}
            own={own}
            codes={[...new Set([own, ...pan.map((x) => x.gstin.slice(0, 2)), ...statesInTaxLedgers(file, own)])].sort()}
            doubts={(result?.stateDoubts ?? []).filter((d) => d.src === src)}
            missing={result?.notPlaced.find((n) => n.src === src)?.ledgers ?? []}
            readOnly={readOnly}
            onClose={() => setSplitOf(null)}
            onSave={async (filter) => {
              await put({ action: "filter", sourceId: s.id, filter });
              toast.success(`Saved: only ${stateName(own)}'s vouchers of ${s.company} are taken here`);
            }}
          />
        ) : null
      )}

      {books.sources.map((s) => {
        const f = files[s.fileId];
        if (mappingOf !== s.id) return null;
        if (!f || f === "loading") return <Loader2 key={s.id} className="h-4 w-4 animate-spin" />;
        if ("error" in f) return null;
        return (
          <MappingPanel
            key={s.id}
            source={s}
            file={f}
            job={{ name: job.name, gstin: job.gstin, fy: job.fy }}
            readOnly={readOnly}
            onSave={async (mapping: Pick<Mapping, "ledgers" | "source" | "notes"> | null) => {
              await put({ action: "mapping", sourceId: s.id, mapping });
              toast.success("Mapping saved");
            }}
          />
        );
      })}

      {result && ownIgnored.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-3 text-xs dark:bg-red-950/30">
          <div className="text-sm font-semibold text-red-700 dark:text-red-400">
            {ownIgnored.length} tax / sales ledger(s) of {stateName(own)} are mapped &quot;not for GST&quot;: their figures are missing below
          </div>
          <p>The mapping was probably made for another GSTIN of the firm. The split keeps the states apart, so the ledgers of every state can be mapped alike and one mapping serves all the GSTINs.</p>
          <ul className="max-h-60 list-disc overflow-auto pl-4">
            {ownIgnored.map((l) => (
              <li key={l.ledger}>
                <b>{l.ledger}</b> → {ROLE_LABELS[l.suggested.role]}
                {l.suggested.rate ? ` ${l.suggested.rate}%` : ""}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <Button
              size="sm"
              onClick={async () => {
                try {
                  for (const { src, list } of result.ignored) {
                    const s = loaded[src]?.s;
                    if (!s?.mapping) continue;
                    const ledgers = { ...s.mapping.ledgers, ...Object.fromEntries(list.map((l) => [l.ledger, l.suggested])) };
                    await put({ action: "mapping", sourceId: s.id, mapping: { ledgers, source: "staff", notes: s.mapping.notes } });
                  }
                  toast.success("Ledgers mapped: check the figures, then fill the Books tab");
                } catch {
                  // The error is shown by the tab
                }
              }}
            >
              Map them so (and the other states&apos; alike) and save
            </Button>
          )}
        </div>
      )}

      {result && result.bothSides.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-3 text-xs dark:bg-red-950/30">
          <div className="text-sm font-semibold text-red-700 dark:text-red-400">One tax ledger for sales and purchases, mapped one way only: the output tax and ITC below are wrong</div>
          <p>
            These ledgers are credited on sales (output tax) and debited on purchases (ITC). Mapped as output tax, each purchase&apos;s tax cuts the output tax (it can go negative) and the ITC is lost. Map them as one ledger for both: the app then takes the credits on sales as output tax and the debits on purchases as ITC, voucher by voucher.
          </p>
          <ul className="list-disc pl-4">
            {result.bothSides.map((b) => (
              <li key={`${b.src}-${b.ledger}`}>
                <b>{b.ledger}</b> ({b.company}): mapped {ROLE_LABELS[b.role]} · credited on {b.salesN} sales {money(b.salesCr)} · debited on {b.purchaseN} purchases {money(b.purchaseDr)} → {ROLE_LABELS[b.suggested]}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <Button
              size="sm"
              onClick={async () => {
                for (const { s } of loaded) {
                  const fix = result.bothSides.filter((b) => b.company === s.company && loaded[b.src]?.s.id === s.id);
                  if (!fix.length || !s.mapping) continue;
                  const ledgers = { ...s.mapping.ledgers };
                  for (const b of fix) ledgers[b.ledger] = { role: b.suggested, ...(ledgers[b.ledger]?.rate && { rate: ledgers[b.ledger].rate }) };
                  await put({ action: "mapping", sourceId: s.id, mapping: { ledgers, source: "staff", notes: s.mapping.notes } }).catch(() => undefined);
                }
                toast.success("Mapped as one ledger for both: the books are worked out again");
              }}
            >
              Map {result.bothSides.length === 1 ? "it" : "them"} as one ledger for both and save
            </Button>
          )}
        </div>
      )}

      {result && result.localInOne.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-3 text-xs dark:bg-red-950/30">
          <div className="text-sm font-semibold text-red-700 dark:text-red-400">CGST and SGST in one ledger, mapped as only one of them: the CGST and SGST below are wrong</div>
          <p>These ledgers hold the whole local tax (their entries have no other ledger for the other half). Mapped as CGST + SGST in one ledger, each entry is halved between CGST and SGST.</p>
          <ul className="list-disc pl-4">
            {result.localInOne.map((b) => (
              <li key={`${b.src}-${b.ledger}`}>
                <b>{b.ledger}</b> ({b.company}): mapped {ROLE_LABELS[b.role]} · {b.vouchers} entries {money(b.amount)} → {ROLE_LABELS[b.suggested]}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <Button
              size="sm"
              onClick={async () => {
                try {
                  for (const [src, { s }] of loaded.entries()) {
                    const fix = result.localInOne.filter((b) => b.src === src);
                    if (!fix.length || !s.mapping) continue;
                    const ledgers = { ...s.mapping.ledgers };
                    for (const b of fix) ledgers[b.ledger] = { ...ledgers[b.ledger], role: b.suggested };
                    await put({ action: "mapping", sourceId: s.id, mapping: { ledgers, source: "staff", notes: s.mapping.notes } });
                  }
                  toast.success("CGST and SGST are now halved: check the figures, then fill the Books tab");
                } catch {
                  // put has shown the error
                }
              }}
            >
              Split {result.localInOne.length === 1 ? "it" : `all ${result.localInOne.length}`} into CGST and SGST and save
            </Button>
          )}
        </div>
      )}

      {result && result.partGst.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-3 text-xs dark:bg-red-950/30">
          <div className="text-sm font-semibold text-red-700 dark:text-red-400">Scheme, discount and credit note ledgers with GST in some entries only: the taxable value of credit notes below is wrong</div>
          <p>
            Mapped as sales, their entries without GST are taken too; mapped as not for GST, their GST credit notes have tax but no taxable value. Taken entry by entry, those with output tax go in the taxable value and the others (financial credit notes, provisions) are left out and listed below to check.
          </p>
          <ul className="max-h-60 list-disc overflow-auto pl-4">
            {result.partGst.map((p) => (
              <li key={`${p.src}-${p.ledger}`}>
                <b>{p.ledger}</b> ({p.company}): mapped {p.role ? ROLE_LABELS[p.role] : "nothing"} · {p.withGst} entries with GST {money(p.withGstAmount)} · {p.without} without {money(p.withoutAmount)}
              </li>
            ))}
          </ul>
          {!readOnly && (
            <Button
              size="sm"
              onClick={async () => {
                try {
                  for (const [src, { s }] of loaded.entries()) {
                    const fix = result.partGst.filter((p) => p.src === src);
                    if (!fix.length || !s.mapping) continue;
                    const ledgers = { ...s.mapping.ledgers };
                    for (const p of fix) ledgers[p.ledger] = { role: "sales_if_gst" };
                    await put({ action: "mapping", sourceId: s.id, mapping: { ledgers, source: "staff", notes: s.mapping.notes } });
                  }
                  toast.success("Taken entry by entry: the books are worked out again");
                } catch {
                  // put has shown the error
                }
              }}
            >
              Take {result.partGst.length === 1 ? "it" : `all ${result.partGst.length}`} entry by entry and save
            </Button>
          )}
        </div>
      )}

      {result && (
        <>
          <ReviewPanel result={result} sources={loaded} state={state} onChange={onChange} readOnly={readOnly} userName={userName} />
          <Summary result={result} periods={periods} sources={loaded} allMapped={allMapped} allLoaded={allLoaded} readOnly={readOnly} onFill={fill} userName={userName} waiting={waiting} filledAt={state.booksSource?.kind === "tally" ? state.booksSource.at : null} state={state} onChange={onChange} />
        </>
      )}

      {result && allMapped && <MatchPanel jobId={job.id} books={result} state={state} onChange={onChange} users={users} readOnly={readOnly} hasDetail={hasDetail} />}
    </div>
  );
}

function FilterPicker({ source, file, readOnly, onSave, onStates }: { onStates: () => void; source: BooksSource; file: TallyBooksFile | null; readOnly: boolean; onSave: (filter: VoucherFilter) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<string[]>(source.filter.kind === "voucherTypes" ? source.filter.list : []);
  const gstins = useMemo(() => [...new Set((file?.vouchers ?? []).map((v) => v.cg).filter(Boolean))] as string[], [file]);
  const types = useMemo(() => {
    const n = new Map<string, number>();
    for (const v of file?.vouchers ?? []) n.set(v.vt, (n.get(v.vt) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [file]);
  const text = source.filter.kind === "all" ? "All" : source.filter.kind === "gstin" ? "This GSTIN's only" : source.filter.kind === "states" ? "By state ledgers" : `${source.filter.list.length} voucher type(s)`;
  if (readOnly) return <span>{text}</span>;
  return (
    <div>
      <select
        value={open ? "voucherTypes" : source.filter.kind}
        onChange={(e) => {
          const k = e.target.value;
          if (k === "voucherTypes") setOpen(true);
          else if (k === "states") onStates();
          else {
            setOpen(false);
            onSave({ kind: k as "all" | "gstin" }).catch(() => undefined);
          }
        }}
        className="h-7 rounded border border-input bg-background px-1"
      >
        <option value="all">All vouchers</option>
        <option value="gstin">Only this GSTIN&apos;s{gstins.length > 1 ? ` (${gstins.length} GSTINs in the company)` : ""}</option>
        <option value="states">By state ledgers (one Tally for several GSTINs)…</option>
        <option value="voucherTypes">Chosen voucher types…</option>
      </select>
      {!open && source.filter.kind === "states" && (
        <button className="mt-1 block underline-offset-2 hover:underline" onClick={onStates}>
          Look at the split
        </button>
      )}
      {(open || source.filter.kind === "voucherTypes") && (
        <div className="mt-1 max-h-48 space-y-0.5 overflow-auto rounded border p-1">
          {types.map(([t, n]) => (
            <label key={t} className="flex items-center gap-1">
              <input type="checkbox" checked={list.includes(t)} onChange={(e) => setList(e.target.checked ? [...list, t] : list.filter((x) => x !== t))} />
              {t} <span className="text-muted-foreground">({n})</span>
            </label>
          ))}
          <Button size="sm" className="h-6 text-xs" disabled={!list.length} onClick={() => onSave({ kind: "voucherTypes", list }).then(() => setOpen(false)).catch(() => undefined)}>
            Take these
          </Button>
        </div>
      )}
    </div>
  );
}

function AddCompany({
  job,
  sources,
  onCancel,
  onAdded,
}: {
  job: Job;
  sources: BooksSource[];
  onCancel?: () => void;
  onAdded: (file: TallyBooksFile, fileId: string, how: "tally" | "xml", replaces?: string) => Promise<void>;
}) {
  const [from, setFrom] = useState(`${job.financialYear}-04-01`);
  const [to, setTo] = useState(`${job.financialYear + 1}-03-31`);
  const [companies, setCompanies] = useState<string[] | null>(null);
  const [company, setCompany] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [version, setVersion] = useState<string | null>(null);
  const stop = useRef(false);
  const xmlInput = useRef<HTMLInputElement>(null);

  useEffect(() => setVersion(tallyExtensionVersion()), []);
  const canRead = extensionCanReadBooks(version);

  const ask = useCallback(async () => {
    setBusy(true);
    setProgress("Asking Tally for its companies…");
    try {
      const list = await tallyCompanies();
      setCompanies(list);
      if (list.length === 1) setCompany(list[0]);
      if (!list.length) toast.error("Tally has no company open: open the client's company in TallyPrime");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Tally didn't answer");
    } finally {
      setBusy(false);
      setProgress("");
    }
  }, []);

  const finish = async (file: TallyBooksFile, how: "tally" | "xml") => {
    setProgress(`Saving ${file.vouchers.length} vouchers…`);
    const fileId = await saveBooksFile(job.id, file);
    const was = sources.find((s) => s.company.toLowerCase() === file.company.toLowerCase());
    await onAdded(file, fileId, how, was?.id);
    toast.success(`${file.company}: ${file.vouchers.length} vouchers read${was?.mapping ? " (its mapping is kept)" : ""}`);
  };

  const readTally = async () => {
    if (!company) return;
    stop.current = false;
    setBusy(true);
    try {
      const file = await readFromTally(company, from, to, setProgress, () => stop.current);
      if (!file.vouchers.length && !confirm("Tally gave no vouchers for this period. Save it anyway?")) return;
      await finish(file, "tally");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read from Tally", { duration: 10_000 });
    } finally {
      setBusy(false);
      setProgress("");
    }
  };

  const readXml = async (list: FileList | null) => {
    if (!list?.length) return;
    const name = company.trim() || prompt("The Tally company's name (as in Tally)")?.trim();
    if (!name) return;
    setBusy(true);
    try {
      setProgress("Reading the XML…");
      await finish(await readTallyXmlFiles([...list], name, from, to), "xml");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read the XML", { duration: 10_000 });
    } finally {
      setBusy(false);
      setProgress("");
      if (xmlInput.current) xmlInput.current.value = "";
    }
  };

  return (
    <div className="space-y-3 rounded-md border border-primary/40 p-3 text-sm">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold">Read a Tally company</div>
          <p className="text-xs text-muted-foreground">On the PC where TallyPrime has the client&apos;s company open (Tally&apos;s port on, the Tally extension in the browser). Reading again replaces the company&apos;s earlier read and keeps its mapping.</p>
        </div>
        {onCancel && (
          <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
            Close
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs">
          From
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-8 w-40" disabled={busy} />
        </label>
        <label className="text-xs">
          To
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="h-8 w-40" disabled={busy} />
        </label>
        <label className="text-xs">
          Company
          {companies?.length ? (
            <select value={company} onChange={(e) => setCompany(e.target.value)} className="block h-8 w-72 rounded border border-input bg-background px-1" disabled={busy}>
              <option value="">Choose…</option>
              {companies.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          ) : (
            <Input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="For an XML: the company's name" className="h-8 w-72" disabled={busy} />
          )}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canRead ? (
          <>
            <Button size="sm" variant="outline" onClick={ask} disabled={busy}>
              <RefreshCw className="mr-1 h-3.5 w-3.5" /> Companies open in Tally
            </Button>
            <Button size="sm" onClick={readTally} disabled={busy || !company || !companies?.includes(company)}>
              {busy ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Plug className="mr-1 h-3.5 w-3.5" />} Read from Tally
            </Button>
          </>
        ) : (
          <span className="flex flex-wrap items-center gap-2 text-xs text-amber-700 dark:text-amber-400">
            {version ? `The Tally extension here is ${version}: books need ${BOOKS_EXTENSION_VERSION} or later.` : "No Tally extension in this browser."}
            <Button size="sm" variant="outline" onClick={() => downloadTallyExtension().catch(() => toast.error("Couldn't download it"))}>
              <Download className="mr-1 h-3.5 w-3.5" /> Download the extension
            </Button>
            (unzip, then chrome://extensions → Load unpacked / Reload, and reload this page)
          </span>
        )}
        <span className="text-xs text-muted-foreground">or</span>
        <input ref={xmlInput} type="file" accept=".xml" multiple hidden onChange={(e) => readXml(e.target.files)} />
        <Button size="sm" variant="outline" onClick={() => xmlInput.current?.click()} disabled={busy}>
          <FileUp className="mr-1 h-3.5 w-3.5" /> XML exported from Tally
        </Button>
        {busy && progress.startsWith("Reading the vouchers") && (
          <Button size="sm" variant="ghost" onClick={() => (stop.current = true)}>
            <Square className="mr-1 h-3.5 w-3.5" /> Stop
          </Button>
        )}
      </div>
      {progress && (
        <p className="flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" /> {progress}
        </p>
      )}
      <p className="text-xs text-muted-foreground">XML by hand: in TallyPrime, Day Book for the year → Alt+E Export → XML (and the masters: Alt+E → Export → Masters, All Masters, XML); choose both files here.</p>
    </div>
  );
}

function Summary({
  result,
  periods,
  sources,
  allMapped,
  allLoaded,
  readOnly,
  userName,
  onFill,
  waiting,
  filledAt,
  state,
  onChange,
}: {
  result: BooksResult;
  periods: WorkPeriod[];
  sources: { s: BooksSource; file: TallyBooksFile }[];
  allMapped: boolean;
  allLoaded: boolean;
  readOnly: boolean;
  userName: string;
  onFill: () => void;
  waiting: "empty" | "changed" | null;
  filledAt: string | null;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // The vouchers of the period opened ("year": of every period)
  const opened = useMemo(() => {
    const months = new Set(periods.filter((p) => open === "year" || p.key === open).flatMap((p) => p.months));
    return result.vouchers.filter((v) => months.has(v.m) && v.kind !== "transfer").sort((a, b) => a.d.localeCompare(b.d) || a.no.localeCompare(b.no, undefined, { numeric: true }));
  }, [result, periods, open]);
  const onLeave = readOnly ? undefined : (keys: string[], out: boolean) => onChange({ ...state, review: leaveOut(state.review ?? {}, keys, out, userName, new Date().toISOString()) });
  const flagged = result.vouchers.filter((v) => v.flags.length);
  const ofPeriod = (p: WorkPeriod) => sumBooks(p.months.map((m) => result.months[m]));
  const yearBook = sumBooks(periods.map(ofPeriod));
  const groups: { label: string; pick: (b?: BookMonth) => Heads | undefined; taxable: boolean }[] = [
    { label: "Sales", pick: (b) => b?.sales, taxable: true },
    { label: "Credit less debit notes", pick: (b) => b?.notes, taxable: true },
    { label: "ITC (net of reversals)", pick: (b) => b?.itc, taxable: false },
    { label: "of which ITC reversed by journal", pick: (b) => b?.itcReversed, taxable: false },
    { label: "RCM output (liability)", pick: (b) => b?.rcmOut, taxable: true },
    { label: "RCM input (ITC on RCM)", pick: (b) => b?.rcmIn, taxable: false },
  ];
  const rateKeys = sortRateKeys([...new Set(Object.values(result.rates).flatMap((r) => Object.keys(r)))]);
  const width = 2 + groups.reduce((n, g) => n + (g.taxable ? 4 : 3), 0);

  return (
    <div className="space-y-2 rounded-md border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">The books worked out</div>
          <div className="text-xs text-muted-foreground">
            Every voucher that touches a GST ledger is taken, whatever its type (journals too). {result.vouchers.length} vouchers for GST · left out: {result.leftOut.otherGstin} of other GSTINs / types, {result.leftOut.outsideYear} outside the year,{" "}
            {result.leftOut.transfers} branch transfers, {result.leftOut.setoffs} GST set-off / tax payment entries, {result.leftOut.notPosted} not posted to the ledgers in Tally (delivery notes, orders), {result.leftOut.noGst} with a scheme / discount without GST, {result.leftOut.held} journals with GST held to confirm, {result.leftOut.rcmTwice} RCM entries booked twice, {result.leftOut.byStaff} left out by staff. Click a period, or the year, for its bills: sales and purchases apart, with a search. A sale or credit note not for GST: open its period, tick it under Sales or Credit / debit notes and keep it out, with its tax (marking its ledger not for GST leaves the tax in).
          </div>
        </div>
        {!readOnly && (
          <div className="text-right">
            <Button size="sm" onClick={onFill} disabled={!allMapped || !allLoaded} title={!allMapped ? "Map every company first" : !allLoaded ? "Wait: a company's books are not loaded yet" : undefined}>
              Fill the Books tab with these
            </Button>
            {filledAt && <div className="mt-0.5 text-[11px] text-muted-foreground">Last filled {new Date(filledAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</div>}
          </div>
        )}
      </div>
      <div className="space-y-1 px-3">
        {waiting && !readOnly && (
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            {waiting === "empty" ? "These figures are not in the working yet: the differences, summary and GSTR-9C don't have them." : "These are not the figures in the working (a company, a mapping, a decision or the way an entry is taken changed after the books were filled, or they were changed by hand): the differences, summary and GSTR-9C have the old figures."} Press &quot;Fill the Books tab with these&quot;.
          </p>
        )}
        {!allLoaded && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Not every company&apos;s books are loaded: these figures are incomplete.</p>}
        {!allMapped && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Not every company is mapped: these figures are incomplete.</p>}
        {result.unmapped.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer font-medium text-amber-700 dark:text-amber-400">
              {result.unmapped.length} ledger(s) used in the year but not mapped (left out of the figures)
            </summary>
            <div className="mt-1 max-h-48 overflow-auto">
              {result.unmapped.slice(0, 300).map((u) => (
                <div key={u.ledger}>
                  {u.ledger} · {u.vouchers} vouchers · {money(u.amount)}
                </div>
              ))}
            </div>
          </details>
        )}
        {flagged.length > 0 && (
          <details className="text-xs">
            <summary className="cursor-pointer font-medium text-red-700 dark:text-red-400">{flagged.length} voucher(s) to look at</summary>
            <div className="mt-1 max-h-60 overflow-auto">
              {flagged.slice(0, 500).map((v) => (
                <div key={`${v.src}-${v.idx}`}>
                  {day(v.d)} · {v.vt} {v.no} · {v.party ?? ""} — {v.flags.join("; ")}
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
      <div className="overflow-auto px-3 pb-3">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th rowSpan={2} className="px-2 py-1 text-left font-medium">
                Period
              </th>
              {groups.map((g) => (
                <th key={g.label} colSpan={g.taxable ? 4 : 3} className="border-l px-2 py-1 text-center font-medium">
                  {g.label}
                </th>
              ))}
              <th rowSpan={2} className="border-l px-2 py-1 text-right font-medium">
                Exempt / nil / non-GST
              </th>
            </tr>
            <tr className="border-b text-muted-foreground">
              {groups.map((g) => (
                <HeadsTh key={g.label} taxable={g.taxable} />
              ))}
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => {
              const b = ofPeriod(p);
              return (
                <Fragment key={p.key}>
                  <tr className="cursor-pointer border-b hover:bg-muted/40" onClick={() => setOpen(open === p.key ? null : p.key)}>
                    <td className="flex items-center gap-1 whitespace-nowrap px-2 py-1">
                      {open === p.key ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      {p.label}
                    </td>
                    {groups.map((g) => (
                      <HeadsTd key={g.label} h={g.pick(b) ?? null} taxable={g.taxable} />
                    ))}
                    <td className="px-2 py-1 text-right tabular-nums">{money(b?.exempt ?? 0)}</td>
                  </tr>
                  {open === p.key && (
                    <tr>
                      <td colSpan={width} className="bg-muted/20 p-2">
                        <VoucherList list={opened} sources={sources} onLeave={onLeave} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            <tr className="cursor-pointer font-semibold hover:bg-muted/40" title="Every bill of the year, to search" onClick={() => setOpen(open === "year" ? null : "year")}>
              <td className="flex items-center gap-1 px-2 py-1">
                {open === "year" ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                Year
              </td>
              {groups.map((g) => (
                <HeadsTd key={g.label} h={g.pick(yearBook) ?? null} taxable={g.taxable} />
              ))}
              <td className="px-2 py-1 text-right tabular-nums">{money(yearBook?.exempt ?? 0)}</td>
            </tr>
            {open === "year" && (
              <tr>
                <td colSpan={width} className="bg-muted/20 p-2">
                  <VoucherList list={opened} sources={sources} onLeave={onLeave} />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 px-3 pb-3 md:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-semibold">Sales by rate for the year (net of notes)</div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Rate</th>
                <HeadsTh />
              </tr>
            </thead>
            <tbody>
              {rateKeys.map((k) => {
                const cells = Object.values(result.rates).map((r) => r[k]).filter(Boolean);
                const net = addHeads(...cells.map((c) => ({ taxable: c.sales.taxable - c.notes.taxable, igst: c.sales.igst - c.notes.igst, cgst: c.sales.cgst - c.notes.cgst, sgst: c.sales.sgst - c.notes.sgst, cess: c.sales.cess - c.notes.cess })));
                return (
                  <tr key={k} className="border-b">
                    <td className="px-2 py-0.5">{rateLabel(k)}</td>
                    <HeadsTd h={net} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold">ITC by type for the year (table 6B)</div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Type</th>
                <HeadsTh taxable={false} />
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["ip", "Inputs"],
                  ["is", "Input services"],
                  ["cg", "Capital goods"],
                  ["blocked", "Booked on blocked items (17(5))"],
                ] as const
              ).map(([k, label]) => (
                <tr key={k} className="border-b">
                  <td className="px-2 py-0.5">{label}</td>
                  <HeadsTd h={result.itcByType[k]} taxable={false} />
                </tr>
              ))}
            </tbody>
          </table>
          <Itc6bPanel state={state} onChange={onChange} readOnly={readOnly} />
          {result.hsn.length > 0 && (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer font-semibold">HSN from the stock items sold ({result.hsn.length})</summary>
              <table className="mt-1 w-full">
                <tbody>
                  {result.hsn.map((h) => (
                    <tr key={`${h.hsn}|${h.rate}`} className="border-b">
                      <td className="px-2 py-0.5 font-mono">{h.hsn}</td>
                      <td className="px-2 py-0.5">{h.rate === "?" ? "rate not in Tally" : rateLabel(h.rate)}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums">{money(h.taxable)}</td>
                      <td className="px-2 py-0.5 text-right tabular-nums">{h.qty}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

// What staff decide on before the books go in (docs/GSTR9.md §7.5): CGST /
// SGST / IGST corrections suggested from the place of supply, GST entries
// passed through journals, and set-off / tax payment entries left out
function ReviewPanel({
  result,
  sources,
  state,
  onChange,
  readOnly,
  userName,
}: {
  result: BooksResult;
  sources: { s: BooksSource; file: TallyBooksFile }[];
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  readOnly: boolean;
  userName: string;
}) {
  const [show, setShow] = useState<"fix" | "returns" | "held" | "rcm" | "journal" | "setoff" | "nogst" | "done">("fix");
  const review = state.review ?? {};
  const decide = (key: string, d: Omit<VoucherReview, "by" | "at"> | null) => {
    const next = { ...review };
    if (d) next[key] = { ...d, by: userName, at: new Date().toISOString() };
    else delete next[key];
    onChange({ ...state, review: next });
  };
  const held = result.vouchers.filter((v) => v.kind === "held");
  const viaRcm = result.vouchers.filter((v) => v.viaRcm);
  const journals = result.vouchers.filter((v) => v.journal && v.kind !== "held" && v.kind !== "rcmtwice" && v.kind !== "setoff" && v.kind !== "transfer" && v.kind !== "notposted");
  const returns = result.vouchers.filter((v) => v.viaSales);
  const setoffs = result.vouchers.filter((v) => v.kind === "setoff" || v.kind === "notposted" || v.kind === "left");
  const noGst = result.vouchers.filter((v) => v.noGst);
  const decided = result.vouchers.filter((v) => v.decided);
  const company = (v: { src: number }) => (sources.length > 1 ? `${sources[v.src]?.s.company} · ` : "");
  const lineOf = (v: { src: number; idx: number }) => sources[v.src]?.file.vouchers[v.idx];
  const acceptAll = () => {
    if (!confirm(`Accept all ${result.suggestions.length} corrections as suggested?`)) return;
    const next = { ...review };
    const at = new Date().toISOString();
    for (const sg of result.suggestions) next[sg.key] = { ...acceptSuggestion(next[sg.key], sg, sg.proposed), by: userName, at };
    onChange({ ...state, review: next });
  };
  const tabs: [typeof show, string, number][] = [
    ["fix", "CGST / SGST / IGST corrections to confirm", result.suggestions.length],
    ["returns", "Purchase returns entered in sales ledgers", returns.length],
    ["held", "GST journals to confirm (not taken)", held.length],
    ["rcm", "RCM through the ordinary tax ledgers", viaRcm.length],
    ["journal", "GST entries passed through journals", journals.length],
    ["setoff", "Left out: set-off, tax payment, delivery notes", setoffs.length],
    ["nogst", "Scheme / discount without GST, left out", noGst.length],
    ["done", "Decided by staff", decided.length],
  ];
  if (!result.suggestions.length && !returns.length && !held.length && !viaRcm.length && !journals.length && !setoffs.length && !noGst.length && !decided.length) return null;
  return (
    <div className="space-y-2 rounded-md border">
      <div className="border-b bg-muted/50 px-3 py-2">
        <div className="text-sm font-semibold">Entries to check before the books go in</div>
        <div className="text-xs text-muted-foreground">
          A correction is used in the books only once staff accept it (the Tally entry itself is not changed: correct it in Tally too, or note it). Journals that touch GST ledgers are taken as their ledgers say; change any that is wrong. A debit note entered in sales ledgers is taken as a purchase return (ITC reduced) when it is to a supplier or says it is a purchase return; choose &quot;Take as the ledgers say&quot; if it is a sale.
        </div>
      </div>
      <div className="flex flex-wrap gap-1 px-3 text-xs">
        {tabs.map(([k, label, n]) => (
          <button key={k} onClick={() => setShow(k)} className={cn("rounded border px-2 py-1", show === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted", (k === "fix" || k === "returns" || k === "held") && n > 0 && show !== k && "border-amber-400 text-amber-800 dark:text-amber-300")}>
            {label} ({n})
          </button>
        ))}
      </div>
      <div className="max-h-[32rem] overflow-auto px-3 pb-3">
        {show === "fix" && (
          <SuggestionTable list={result.suggestions} company={company} readOnly={readOnly} onAccept={(sg, fix) => decide(sg.key, acceptSuggestion(review[sg.key], sg, fix))} onReject={(sg) => decide(sg.key, keepAsEntered(review[sg.key], sg))} acceptAll={acceptAll} />
        )}
        {show === "held" && (
          <p className="py-2 text-xs text-muted-foreground">
            These journals have output tax without a sale, or add or reverse ITC without a purchase, expense or party (GST matching, duties and taxes, suspense): often an old balance or a set-off being closed. They are in no figure until you choose. Check the entry in Tally and in GSTR-3B, then take it or leave it out.
          </p>
        )}
        {show === "rcm" && (
          <p className="py-2 text-xs text-muted-foreground">
            These journals pass RCM through a ledger like &quot;GST Payable on RCM&quot; and the ordinary output and input tax ledgers. Where the RCM ledgers have the RCM too, they are left out, or it would be counted twice; otherwise they are taken as RCM. Compare the RCM with GSTR-3B 3.1(d) and 4A(3), and change any that is wrong.
          </p>
        )}
        {(show === "returns" || show === "held" || show === "rcm" || show === "journal" || show === "setoff" || show === "nogst" || show === "done") && (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-background">
              <tr className="border-b text-muted-foreground">
                {["Date", "Voucher", "Party", "Ledgers", "Taken as"].map((h) => (
                  <th key={h} className="px-2 py-1 text-left font-medium">
                    {h}
                  </th>
                ))}
                <HeadsTh />
                <th className="px-2 py-1 text-left font-medium">Staff</th>
              </tr>
            </thead>
            <tbody>
              {(show === "returns" ? returns : show === "held" ? held : show === "rcm" ? viaRcm : show === "journal" ? journals : show === "setoff" ? setoffs : show === "nogst" ? noGst : decided).slice(0, 1000).map((v) => {
                const raw = lineOf(v);
                const heads: Heads | null = v.rates ? addHeads(...Object.values(v.rates)) : (v.itc ?? v.rcm ?? v.rcmIn ?? v.held ?? v.twice ?? null);
                const treat = v.decided?.treat ?? "";
                return (
                  <tr key={v.key} className="border-b align-top">
                    <td className="whitespace-nowrap px-2 py-0.5">{day(v.d)}</td>
                    <td className="px-2 py-0.5">
                      {company(v)}
                      {v.vt} {v.no}
                    </td>
                    <td className="max-w-[10rem] truncate px-2 py-0.5">{v.party}</td>
                    <td className="max-w-[18rem] px-2 py-0.5 text-muted-foreground">{raw?.l.map(([n, a]) => `${n} ${a < 0 ? "Dr" : "Cr"} ${money(Math.abs(a))}`).join("; ")}</td>
                    <td className="px-2 py-0.5">
                      <select
                        disabled={readOnly}
                        value={treat}
                        onChange={(e) => decide(v.key, e.target.value || isCorrected(v.decided) ? { ...(v.decided ?? {}), treat: (e.target.value || undefined) as VoucherReview["treat"] } : null)}
                        className="h-7 rounded border border-input bg-background px-1"
                      >
                        <option value="">As worked out: {KIND_LABELS[v.kind]}{v.reversal ? " (ITC reversed)" : ""}</option>
                        <option value="include">{v.heldAs === "reversal" || v.reversal ? "Take as ITC reversed" : v.heldAs === "itc" ? "Take as ITC" : v.heldAs === "output" ? "Take as output tax" : "Take as the ledgers say"}</option>
                        <option value="sales">Take as a sale</option>
                        <option value="note">Take as a credit / debit note</option>
                        {(v.viaRcm || v.heldAs === "output" || v.heldAs === "itc") && <option value="rcm">Take as RCM</option>}
                        <option value="leave">Leave out (not for GST)</option>
                      </select>
                    </td>
                    <HeadsTd h={heads ? { ...heads, taxable: v.rates || (!v.itc && !v.held && v.rcm) ? heads.taxable : 0 } : null} />
                    <td className="whitespace-nowrap px-2 py-0.5 text-muted-foreground">{v.decided ? `${v.decided.by}${isCorrected(v.decided) ? " (corrected)" : ""}` : ""}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function SuggestionTable({
  list,
  company,
  readOnly,
  onAccept,
  onReject,
  acceptAll,
}: {
  list: Suggestion[];
  company: (v: { src: number }) => string;
  readOnly: boolean;
  onAccept: (s: Suggestion, fix: Suggestion["proposed"]) => void;
  onReject: (s: Suggestion) => void;
  acceptAll: () => void;
}) {
  const [edit, setEdit] = useState<Record<string, Suggestion["proposed"]>>({});
  if (!list.length) return <p className="py-2 text-xs text-muted-foreground">Nothing left to confirm.</p>;
  return (
    <div className="space-y-2">
      {!readOnly && (
        <Button size="sm" variant="outline" onClick={acceptAll}>
          Accept all as suggested
        </Button>
      )}
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-background">
          <tr className="border-b text-muted-foreground">
            {["Date", "Voucher", "Party / GSTIN", "Side", "Found"].map((h) => (
              <th key={h} className="px-2 py-1 text-left font-medium">
                {h}
              </th>
            ))}
            <th className="px-2 py-1 text-right font-medium">Now IGST / CGST / SGST</th>
            <th className="px-2 py-1 text-right font-medium">Corrected IGST</th>
            <th className="px-2 py-1 text-right font-medium">CGST</th>
            <th className="px-2 py-1 text-right font-medium">SGST</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {list.slice(0, 1000).map((sg) => {
            const id = `${sg.key}|${sg.side}`;
            const fix = edit[id] ?? sg.proposed;
            const set = (k: keyof Suggestion["proposed"], n: number | null) => setEdit({ ...edit, [id]: { ...fix, [k]: n ?? 0 } });
            return (
              <tr key={id} className="border-b align-top">
                <td className="whitespace-nowrap px-2 py-0.5">{day(sg.d)}</td>
                <td className="px-2 py-0.5">
                  {company(sg)}
                  {sg.vt} {sg.no}
                </td>
                <td className="max-w-[12rem] px-2 py-0.5">
                  <div className="truncate">{sg.party}</div>
                  <div className="font-mono text-muted-foreground">{sg.gstin}</div>
                </td>
                <td className="px-2 py-0.5">{sg.side === "sales" ? "Sale / note" : "ITC"}</td>
                <td className="px-2 py-0.5 text-amber-800 dark:text-amber-300">{sg.issue}</td>
                <td className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">
                  {money(sg.now.igst)} / {money(sg.now.cgst)} / {money(sg.now.sgst)}
                </td>
                {(["igst", "cgst", "sgst"] as const).map((k) => (
                  <td key={k} className="px-1 py-0.5">
                    <AmountInput value={fix[k]} disabled={readOnly} onCommit={(n) => set(k, n)} className="w-24" />
                  </td>
                ))}
                <td className="whitespace-nowrap px-2 py-0.5">
                  {!readOnly && (
                    <>
                      <Button size="sm" className="h-6 px-2 text-xs" onClick={() => onAccept(sg, fix)}>
                        Accept
                      </Button>{" "}
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => onReject(sg)}>
                        Keep as entered
                      </Button>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Table 6B: capital goods and input services from the books, bill by bill,
// with where each bill is in the 2Bs (docs/GSTR9.md table 6)
function Itc6bPanel({ state, onChange, readOnly }: { state: WorkingState; onChange: (next: WorkingState) => void; readOnly: boolean }) {
  const x = state.itc6b;
  if (!x) return <p className="mt-2 text-xs text-muted-foreground">6B capital goods and input services are taken from here (bills found in the year&apos;s GSTR-2B) when the books are filled.</p>;
  const list = x.list ?? [];
  const late = new Set(x.late ?? []);
  const next = new Set(state.claimed?.next ?? []);
  const sum = (pick: (b: Itc6bBill) => boolean): Heads => {
    const h = { ...ZERO };
    for (const b of list.filter(pick)) {
      h.igst += b.v.integrated ?? 0;
      h.cgst += b.v.central ?? 0;
      h.sgst += b.v.state ?? 0;
      h.cess += b.v.cess ?? 0;
    }
    return h;
  };
  const toHeads = (v: Values): Heads => ({ taxable: 0, igst: v.integrated ?? 0, cgst: v.central ?? 0, sgst: v.state ?? 0, cess: v.cess ?? 0 });
  const rows: [string, Heads, number][] = list.length
    ? [
        ["Capital goods: in this year's 2B (6B)", sum((b) => b.t === "cg" && b.in2b === "year" && !late.has(b.k)), list.filter((b) => b.t === "cg" && b.in2b === "year" && !late.has(b.k)).length],
        ["Input services: in this year's 2B (6B)", sum((b) => b.t === "is" && b.in2b === "year" && !late.has(b.k)), list.filter((b) => b.t === "is" && b.in2b === "year" && !late.has(b.k)).length],
        ["In this year's 2B, claimed in next year's 3B (8C / 13)", sum((b) => b.in2b === "year" && late.has(b.k)), list.filter((b) => b.in2b === "year" && late.has(b.k)).length],
        ["Only in next year's 2B, April – October (Next year tab: 8C / 13 when ticked)", sum((b) => b.in2b === "next"), list.filter((b) => b.in2b === "next").length],
        ["In no 2B: left in 6B inputs", sum((b) => b.in2b === "none"), list.filter((b) => b.in2b === "none").length],
      ]
    : [
        ["Capital goods (6B)", toHeads(x.cg), x.bills.cg],
        ["Input services (6B)", toHeads(x.is), x.bills.is],
        ["Not in this year's 2B: left in inputs", addHeads(toHeads(x.notIn2b.cg), toHeads(x.notIn2b.is)), x.notIn2b.count],
      ];
  const setLate = (k: string, on: boolean) => onChange({ ...state, itc6b: { ...x, late: on ? [...late, k] : [...late].filter((y) => y !== k) } });
  const setNext = (k: string, on: boolean) => onChange({ ...state, claimed: { ...state.claimed, next: on ? [...next, k] : [...next].filter((y) => y !== k) } });
  return (
    <div className="mt-2 rounded-md border p-2 text-xs">
      <div className="font-semibold">Table 6B: capital goods and input services from the books</div>
      <table className="mt-1 w-full">
        <tbody>
          {rows.map(([label, h, n]) => (
            <tr key={label} className="border-b">
              <td className="px-2 py-0.5">{label}</td>
              <HeadsTd h={h} taxable={false} />
              <td className="px-2 py-0.5 text-muted-foreground">{n} bill(s)</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-1 text-muted-foreground">
        The total of 6B is the GSTR-3B ITC (less 6A1); only its split comes from here. Capital goods and input services are kept within that total (scaled down if more, with a check);
        inputs is the balance. Worked out when the books were filled ({new Date(x.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}){list.length ? "" : ": fill the books again for the bill-wise list"}.
      </p>
      {list.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer">Bill-wise ({list.length})</summary>
          <div className="max-h-[24rem] overflow-auto">
            <table className="w-full">
              <thead className="sticky top-0 bg-background">
                <tr className="border-b text-muted-foreground">
                  {["Date", "Bill", "Party", "GSTIN", "Type", "In 2B of"].map((h) => (
                    <th key={h} className="px-2 py-1 text-left font-medium">
                      {h}
                    </th>
                  ))}
                  <HeadsTh taxable={false} />
                  <th className="px-2 py-1 text-left font-medium">Claimed in next year&apos;s 3B</th>
                </tr>
              </thead>
              <tbody>
                {list.map((b) => (
                  <tr key={b.k} className="border-b">
                    <td className="whitespace-nowrap px-2 py-0.5">{day(b.d)}</td>
                    <td className="px-2 py-0.5">{b.no}</td>
                    <td className="px-2 py-0.5">{b.party ?? ""}</td>
                    <td className="px-2 py-0.5 font-mono">{b.g ?? ""}</td>
                    <td className="px-2 py-0.5">{b.t === "cg" ? "Capital goods" : "Input services"}</td>
                    <td className="whitespace-nowrap px-2 py-0.5">{b.m ? monthLabel(b.m) : "none"}</td>
                    <HeadsTd h={toHeads(b.v)} taxable={false} />
                    <td className="px-2 py-0.5">
                      {b.in2b === "year" ? (
                        <input type="checkbox" disabled={readOnly} checked={late.has(b.k)} onChange={(e) => setLate(b.k, e.target.checked)} title="Ticked: out of 6B, into 8C / 13" />
                      ) : b.in2b === "next" && b.nk ? (
                        <input type="checkbox" disabled={readOnly} checked={next.has(b.nk)} onChange={(e) => setNext(b.nk!, e.target.checked)} title="The same tick as on the Next year tab: 8C / 13" />
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
