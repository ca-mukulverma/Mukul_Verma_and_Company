"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, FileUp, Loader2, Plug, RefreshCw, Square, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { apiError } from "@/components/compliance/types";
import { downloadTallyExtension, extensionCanReadBooks, tallyExtensionVersion, BOOKS_EXTENSION_VERSION } from "@/components/billing/tally-extension";
import { totalTax, type Heads } from "@/lib/gst-read/types";
import { monthLabel } from "@/lib/gst-read/working";
import { rateLabel, sortRateKeys } from "@/lib/gstr9-rates";
import { workOutBooks, type BooksResult, type BooksSource, type ClassifiedVoucher, type JobBooks, type Mapping, type TallyBooksFile, type VoucherFilter } from "@/lib/gstr9-books";
import type { WorkingState } from "@/lib/gstr9-working";
import { cn } from "@/lib/utils";
import { money } from "./cells";
import { MappingPanel } from "./tally-mapping";
import { MatchPanel } from "./tally-match";
import { loadBooksFile, readFromTally, readTallyXmlFiles, saveBooksFile, tallyCompanies } from "./tally-pull";

// Books from Tally (docs/GSTR9.md §7.5): each Tally company of the GSTIN read
// (by the extension on the PC with TallyPrime, or an XML exported by hand),
// its ledgers mapped (Claude's file, checked by staff), the books worked out
// month by month with every voucher behind each figure, matched with the
// returns, and then put into the Books tab.

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
const gst = (h?: Heads) => (h ? totalTax(h) : 0);
const KIND_LABELS: Record<ClassifiedVoucher["kind"], string> = { sales: "Sale", note: "Note", purchase: "ITC", rcm: "RCM", transfer: "Transfer", other: "Other" };

interface Job {
  id: string;
  name: string;
  gstin: string;
  financialYear: number;
  fy: string;
}

export function TallyTab({
  job,
  months,
  books: initial,
  state,
  onChange,
  users,
  readOnly,
  hasDetail,
  userName,
}: {
  job: Job;
  months: string[];
  books: JobBooks;
  state: WorkingState;
  onChange: (next: WorkingState) => void;
  users: { id: string; name: string }[];
  readOnly: boolean;
  hasDetail: boolean;
  userName: string;
}) {
  const [books, setBooks] = useState<JobBooks>(initial);
  const [files, setFiles] = useState<Record<string, TallyBooksFile | "loading" | { error: string }>>({});
  const [adding, setAdding] = useState(!initial.sources.length);
  const [mappingOf, setMappingOf] = useState<string | null>(null);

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
      return data;
    } catch (e) {
      toast.error(apiError(e, "Couldn't save"));
      throw e;
    }
  };

  const loaded = books.sources.map((s) => ({ s, file: files[s.fileId] })).filter((x): x is { s: BooksSource; file: TallyBooksFile } => !!x.file && x.file !== "loading" && !("error" in x.file));
  const result = useMemo<BooksResult | null>(
    () => (loaded.length ? workOutBooks(loaded.map(({ s, file }) => ({ file, mapping: s.mapping, filter: s.filter })), { gstin: job.gstin, fy: job.financialYear }) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [books, files, job.gstin, job.financialYear]
  );
  const allMapped = books.sources.length > 0 && books.sources.every((s) => s.mapping);

  const fill = () => {
    if (!result) return;
    const typed = Object.values(state.books ?? {}).some((m) => m && Object.keys(m).length) || !!state.booksYear;
    if (typed && !confirm("Replace the books typed in the Books tab (and their rates) with these figures from Tally?")) return;
    if (result.unmapped.length && !confirm(`${result.unmapped.length} ledger(s) are not mapped and are left out. Fill anyway?`)) return;
    const nextBooks: WorkingState["books"] = {};
    const nextRates: NonNullable<WorkingState["bookRates"]> = {};
    for (const m of months) {
      const b = result.months[m];
      nextBooks[m] = b ? { ...b } : {};
      if (result.rates[m]) nextRates[m] = { rates: result.rates[m] };
    }
    onChange({
      ...state,
      books: nextBooks,
      booksMode: "monthly",
      booksYear: undefined,
      bookRates: nextRates,
      booksSource: { kind: "tally", at: new Date().toISOString(), by: userName, companies: books.sources.map((s) => s.company) },
    });
    toast.success("The Books tab is filled from Tally: save the working");
  };

  return (
    <div className="space-y-3">
      <div className="rounded-md border p-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="font-semibold">Tally companies of this GSTIN</div>
            <p className="text-xs text-muted-foreground">
              One line per Tally company (a branch kept in its own Tally is a company here). A company with several GSTINs: take only this GSTIN&apos;s vouchers. Transfers between branches of this GSTIN are mapped as &quot;Branch transfer&quot; and left out.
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
                      <FilterPicker source={s} file={f && f !== "loading" && !("error" in f) ? f : null} readOnly={readOnly} onSave={(filter) => put({ action: "filter", sourceId: s.id, filter })} />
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

      {result && (
        <Summary result={result} months={months} sources={loaded} allMapped={allMapped} readOnly={readOnly} onFill={fill} filledAt={state.booksSource?.kind === "tally" ? state.booksSource.at : null} />
      )}

      {result && allMapped && <MatchPanel jobId={job.id} books={result} state={state} onChange={onChange} users={users} readOnly={readOnly} hasDetail={hasDetail} />}
    </div>
  );
}

function FilterPicker({ source, file, readOnly, onSave }: { source: BooksSource; file: TallyBooksFile | null; readOnly: boolean; onSave: (filter: VoucherFilter) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<string[]>(source.filter.kind === "voucherTypes" ? source.filter.list : []);
  const gstins = useMemo(() => [...new Set((file?.vouchers ?? []).map((v) => v.cg).filter(Boolean))] as string[], [file]);
  const types = useMemo(() => {
    const n = new Map<string, number>();
    for (const v of file?.vouchers ?? []) n.set(v.vt, (n.get(v.vt) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [file]);
  const text = source.filter.kind === "all" ? "All" : source.filter.kind === "gstin" ? "This GSTIN's only" : `${source.filter.list.length} voucher type(s)`;
  if (readOnly) return <span>{text}</span>;
  return (
    <div>
      <select
        value={open ? "voucherTypes" : source.filter.kind}
        onChange={(e) => {
          const k = e.target.value;
          if (k === "voucherTypes") setOpen(true);
          else {
            setOpen(false);
            onSave({ kind: k as "all" | "gstin" }).catch(() => undefined);
          }
        }}
        className="h-7 rounded border border-input bg-background px-1"
      >
        <option value="all">All vouchers</option>
        <option value="gstin">Only this GSTIN&apos;s{gstins.length > 1 ? ` (${gstins.length} GSTINs in the company)` : ""}</option>
        <option value="voucherTypes">Chosen voucher types…</option>
      </select>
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
  months,
  sources,
  allMapped,
  readOnly,
  onFill,
  filledAt,
}: {
  result: BooksResult;
  months: string[];
  sources: { s: BooksSource; file: TallyBooksFile }[];
  allMapped: boolean;
  readOnly: boolean;
  onFill: () => void;
  filledAt: string | null;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [voucher, setVoucher] = useState<string | null>(null);
  const flagged = result.vouchers.filter((v) => v.flags.length);
  const total = (pick: (m: string) => number) => months.reduce((s, m) => s + pick(m), 0);
  const cols: { label: string; of: (m: string) => number }[] = [
    { label: "Sales taxable", of: (m) => result.months[m]?.sales?.taxable ?? 0 },
    { label: "Tax on sales", of: (m) => gst(result.months[m]?.sales) },
    { label: "Notes (net cr.)", of: (m) => result.months[m]?.notes?.taxable ?? 0 },
    { label: "Tax on notes", of: (m) => gst(result.months[m]?.notes) },
    { label: "Exempt / nil / non-GST", of: (m) => result.months[m]?.exempt ?? 0 },
    { label: "ITC", of: (m) => gst(result.months[m]?.itc) },
    { label: "RCM", of: (m) => gst(result.months[m]?.rcm) },
  ];
  const rateKeys = sortRateKeys([...new Set(Object.values(result.rates).flatMap((r) => Object.keys(r)))]);

  return (
    <div className="space-y-2 rounded-md border">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b bg-muted/50 px-3 py-2">
        <div>
          <div className="text-sm font-semibold">The books worked out</div>
          <div className="text-xs text-muted-foreground">
            {result.vouchers.length} vouchers for GST · left out: {result.leftOut.otherGstin} of other GSTINs / types, {result.leftOut.outsideYear} outside the year, {result.leftOut.transfers} branch transfers. Click a month for its vouchers.
          </div>
        </div>
        {!readOnly && (
          <div className="text-right">
            <Button size="sm" onClick={onFill} disabled={!allMapped} title={allMapped ? undefined : "Map every company first"}>
              Fill the Books tab with these
            </Button>
            {filledAt && <div className="mt-0.5 text-[11px] text-muted-foreground">Last filled {new Date(filledAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</div>}
          </div>
        )}
      </div>
      <div className="space-y-1 px-3">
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
              <th className="px-2 py-1 text-left font-medium">Month</th>
              {cols.map((c) => (
                <th key={c.label} className="px-2 py-1 text-right font-medium">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {months.map((m) => {
              const list = open === m ? result.vouchers.filter((v) => v.m === m && v.kind !== "transfer") : [];
              return (
                <Fragment key={m}>
                  <tr className="cursor-pointer border-b hover:bg-muted/40" onClick={() => setOpen(open === m ? null : m)}>
                    <td className="flex items-center gap-1 px-2 py-1">
                      {open === m ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                      {monthLabel(m)}
                    </td>
                    {cols.map((c) => (
                      <td key={c.label} className="px-2 py-1 text-right tabular-nums">
                        {money(c.of(m))}
                      </td>
                    ))}
                  </tr>
                  {open === m && (
                    <tr>
                      <td colSpan={cols.length + 1} className="bg-muted/20 p-2">
                        <VoucherList list={list} sources={sources} voucher={voucher} setVoucher={setVoucher} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            <tr className="font-semibold">
              <td className="px-2 py-1">Year</td>
              {cols.map((c) => (
                <td key={c.label} className="px-2 py-1 text-right tabular-nums">
                  {money(total(c.of))}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 px-3 pb-3 md:grid-cols-2">
        <div>
          <div className="mb-1 text-xs font-semibold">Sales by rate for the year (net of notes)</div>
          <table className="w-full text-xs">
            <tbody>
              {rateKeys.map((k) => {
                let taxable = 0;
                let tax = 0;
                for (const r of Object.values(result.rates)) {
                  const c = r[k];
                  if (!c) continue;
                  taxable += c.sales.taxable - c.notes.taxable;
                  tax += gst(c.sales) - gst(c.notes);
                }
                return (
                  <tr key={k} className="border-b">
                    <td className="px-2 py-0.5">{rateLabel(k)}</td>
                    <td className="px-2 py-0.5 text-right tabular-nums">{money(taxable)}</td>
                    <td className="px-2 py-0.5 text-right tabular-nums">{money(tax)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div>
          <div className="mb-1 text-xs font-semibold">ITC by type for the year (table 6B)</div>
          <table className="w-full text-xs">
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
                  <td className="px-2 py-0.5 text-right tabular-nums">{money(gst(result.itcByType[k]))}</td>
                </tr>
              ))}
            </tbody>
          </table>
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

function VoucherList({
  list,
  sources,
  voucher,
  setVoucher,
}: {
  list: ClassifiedVoucher[];
  sources: { s: BooksSource; file: TallyBooksFile }[];
  voucher: string | null;
  setVoucher: (k: string | null) => void;
}) {
  if (!list.length) return <p className="text-xs text-muted-foreground">No GST vouchers this month.</p>;
  return (
    <div className="max-h-[28rem] overflow-auto">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-background">
          <tr className="border-b text-muted-foreground">
            {["Date", "Type", "No.", "Party", "GSTIN", "Is", "Taxable", "Tax", "Flags"].map((h) => (
              <th key={h} className="px-2 py-0.5 text-left font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {list.slice(0, 2000).map((v) => {
            const key = `${v.src}-${v.idx}`;
            const taxable = v.rates ? Object.values(v.rates).reduce((s, h) => s + h.taxable, 0) : 0;
            const tax = v.rates ? Object.values(v.rates).reduce((s, h) => s + gst(h), 0) : gst(v.itc ?? v.rcm);
            const raw = sources[v.src]?.file.vouchers[v.idx];
            const map = sources[v.src]?.s.mapping?.ledgers ?? {};
            const roleOf = (name: string) => {
              const hit = Object.entries(map).find(([k]) => k.toLowerCase() === name.toLowerCase());
              return hit ? `${hit[1].role}${hit[1].rate ? ` ${hit[1].rate}%` : ""}` : "not mapped";
            };
            return (
              <Fragment key={key}>
                <tr className={cn("cursor-pointer border-b hover:bg-muted/40", v.flags.length && "bg-red-50 dark:bg-red-950/30")} onClick={() => setVoucher(voucher === key ? null : key)}>
                  <td className="whitespace-nowrap px-2 py-0.5">{day(v.d)}</td>
                  <td className="px-2 py-0.5">{v.vt}</td>
                  <td className="px-2 py-0.5">
                    {v.no}
                    {v.ref ? ` (${v.ref})` : ""}
                  </td>
                  <td className="max-w-[14rem] truncate px-2 py-0.5">{v.party}</td>
                  <td className="px-2 py-0.5 font-mono">{v.gstin}</td>
                  <td className="px-2 py-0.5">
                    {KIND_LABELS[v.kind]}
                    {v.rates ? ` · ${Object.keys(v.rates).map(rateLabel).join(", ")}` : v.itcType ? ` · ${v.itcType}` : ""}
                  </td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{taxable ? money(taxable) : ""}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{money(tax)}</td>
                  <td className="px-2 py-0.5 text-red-700 dark:text-red-400">{v.flags.join("; ")}</td>
                </tr>
                {voucher === key && raw && (
                  <tr>
                    <td colSpan={9} className="bg-background px-6 py-1">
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
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {list.length > 2000 && <p className="px-2 py-1 text-xs text-muted-foreground">The first 2,000 of {list.length} are shown.</p>}
    </div>
  );
}
