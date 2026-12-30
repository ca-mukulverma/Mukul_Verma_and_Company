"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import axios from "axios";
import { toast } from "sonner";
import { ArrowLeft, FileSpreadsheet, FileText, Loader2, RefreshCw, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { apiError } from "@/components/compliance/types";
import { GstDownloadProvider, useOnGstSaved } from "@/components/compliance/gst-download-queue";
import type { WorkType } from "@/components/compliance/setup";
import { BooksTab, DifferencesTab } from "@/components/gstr9/books-tab";
import { NextYearTab } from "@/components/gstr9/next-year-tab";
import { RatesTab } from "@/components/gstr9/rates-tab";
import { TallyTab } from "@/components/gstr9/tally-tab";
import { DetailsTab } from "@/components/gstr9/details-tab";
import { R9cTab } from "@/components/gstr9/r9c-tab";
import { ReturnsTab } from "@/components/gstr9/returns-tab";
import { ChecksList, TablesTab } from "@/components/gstr9/tables-tab";
import { STAGE_STYLE } from "@/components/gstr9/stage";
import { monthLabel } from "@/lib/gst-read/working";
import { R9C_LABELS, STAGE_LABELS, files9c, fyLabel, fyText, needs9cByLaw } from "@/lib/gstr9";
import { REASON_TABLES, r9cChecks, r9cFinal, r9cWorking, reasonsOf, tables9c, type R9cInput } from "@/lib/gstr9c";
import type { PanTurnover } from "@/lib/gstr9-pan";
import type { ExcelBooks } from "@/lib/gstr9-books-excel";
import { fyOfPortalName, portalYearWrong, booksCompanies, booksWaiting, bridge2b, ALL_ROWS, autoBookAdds, oneAWorking, withBookAdds, booksFromReturns, baseWorkingFull, booksRatesYear, booksYear, comparisons, earlierItems, earlierRowNotes, filedWith3b, gstr9Checks, gstr9Values, periodRates, readState, sumBooks, workPeriods, type WorkingState } from "@/lib/gstr9-working";
import { rateRows } from "@/lib/gstr9-detail";
import { reviewRequest } from "@/lib/gstr9-claude";
import type { MatchLine } from "@/lib/gstr9-books";
import { BaseWorkingTab } from "@/components/gstr9/base-working";
import { FinalReview } from "@/components/gstr9/final-review";
import { FinalToggle, PortalPdfs, portalNote, portalPdfOf, table8aNote, table8aOf, unreadFile } from "@/components/gstr9/portal-pdfs";
import { readDetail, type JobDetail } from "@/lib/gstr9-detail";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { cn } from "@/lib/utils";
import { FlowBar, type FlowStep } from "@/components/gstr9/flow";

// One GSTR-9 (docs/GSTR9.md): the year's returns, the books typed, the
// differences, GSTR-9 in the portal's layout, filing and the Excel.

type Tab = "returns" | "books" | "tally" | "rates" | "next" | "differences" | "gstr9" | "working" | "r9c" | "details";

export default function Gstr9JobPage() {
  const [workTypes, setWorkTypes] = useState<WorkType[] | null>(null);
  useEffect(() => {
    axios
      .get("/api/compliance/work-types")
      .then(({ data }) => setWorkTypes(data.workTypes))
      .catch(() => setWorkTypes([]));
  }, []);
  if (!workTypes) return <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin" />;
  return (
    // The GST portal download runs here as on the Compliance page
    <GstDownloadProvider workTypes={workTypes}>
      <JobPage />
    </GstDownloadProvider>
  );
}

function JobPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: session } = useSession();
  const isManager = session?.user?.role === "ADMIN" || session?.user?.role === "PARTNER";
  const [job, setJob] = useState<Gstr9JobDetail | null>(null);
  const [lists, setLists] = useState<{ users: { id: string; name: string }[]; connectors: { id: string; name: string }[] }>({ users: [], connectors: [] });
  const [state, setState] = useState<WorkingState>(readState(null, null));
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>("returns");
  const [detail, setDetail] = useState<JobDetail | null>(null);

  const load = useCallback(
    async (keepState = false) => {
      try {
        const { data } = await axios.get<Gstr9JobDetail>(`/api/gstr9/jobs/${id}`);
        setJob(data);
        setDetail(data.detail);
        if (!keepState) {
          setState(readState(data.state, data.financialYear));
          setVersion(data.version);
          setDirty(false);
        }
        return data;
      } catch (e) {
        toast.error(apiError(e, "Could not load the GSTR-9"));
        return null;
      }
    },
    [id]
  );
  useEffect(() => {
    load();
    axios
      .get("/api/gstr9/jobs")
      .then(({ data }) => setLists({ users: data.users, connectors: data.connectors }))
      .catch(() => undefined);
  }, [load]);

  // Files saved from the GST portal: the returns change, the typing stays
  useOnGstSaved(() => load(true));

  // Leaving with unsaved typing: the browser asks first
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty]);

  // The firm's turnover, all GSTINs of the PAN (decides GSTR-9C). Above the
  // limit with nothing confirmed yet: kept by itself, which makes 9C
  // compulsory (returns still missing could only add to it)
  const [pan, setPan] = useState<PanTurnover | null | "failed">(null);
  const loadPan = useCallback(async () => {
    setPan(null);
    try {
      const { data } = await axios.get<PanTurnover>(`/api/gstr9/jobs/${id}/pan`);
      setPan(data);
      return data;
    } catch {
      setPan("failed");
      return null;
    }
  }, [id]);
  const jobId = job?.id;
  const panOpen = !!job && job.panTurnover == null && !job.bill;
  const savedAt = job?.savedAt;
  useEffect(() => {
    if (!jobId) return;
    let gone = false;
    loadPan().then(async (p) => {
      if (gone || !p || !panOpen || !needs9cByLaw(p.total)) return;
      try {
        const { data } = await axios.patch(`/api/gstr9/jobs/${jobId}`, { panTurnover: p.total });
        if (gone) return;
        setJob(data.job);
        toast.info("The firm's turnover, all GSTINs together, is above ₹5 crore: GSTR-9C is compulsory (step 8)", { duration: 8000 });
      } catch {
        // Shown on the GSTR-9C tab: it can be confirmed there
      }
    });
    return () => {
      gone = true;
    };
  }, [jobId, savedAt, panOpen, loadPan]);

  const change = (next: WorkingState) => {
    setState(next);
    setDirty(true);
  };

  const save = useCallback(async () => {
    setSaving(true);
    try {
      const { data } = await axios.put(`/api/gstr9/jobs/${id}/state`, { version, state });
      setVersion(data.version);
      setDirty(false);
      setJob((j) => (j ? { ...j, savedAt: data.savedAt, savedBy: data.savedBy, status: j.status === "pending" ? "working" : j.status } : j));
      toast.success("Working saved");
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 409) {
        toast.error(apiError(e), { duration: 10_000 });
        setState(readState(e.response.data.state, job?.financialYear ?? null));
        setVersion(e.response.data.version);
        setDirty(false);
      } else toast.error(apiError(e, "Could not save the working"));
    } finally {
      setSaving(false);
    }
  }, [id, version, state, job?.financialYear]);

  // Ctrl+S saves
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (dirty && !saving) save();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [dirty, saving, save]);

  // ── Reading (docs/GSTR9.md §6.7) ──
  // Everything is read by itself: the return files not read yet (or read
  // before tax paid was), the JSONs invoice by invoice when a newer one is
  // saved, the portal's GSTR-9 PDFs and Table 8A file when saved. "Read
  // everything again" at the top reads every file once more, in one go.
  const [readingText, setReadingText] = useState<string | null>(null);
  const reading = readingText !== null;
  const busy = useRef(false);
  const tried = useRef(new Set<string>());
  const stateRef = useRef(state);
  stateRef.current = state;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [autoSave, setAutoSave] = useState(false);

  const readEverything = useCallback(
    async (all: boolean) => {
      if (!job || job.bill || busy.current) return;
      busy.current = true;
      const user = session?.user?.name ?? "";
      const wasDirty = dirtyRef.current;
      const done: string[] = [];
      const problems: string[] = [];
      let stateChanged = false;
      try {
        // 1. The return files (GSTR-1 / 1A / 3B / 2B): figures and tax paid
        let fresh: Gstr9JobDetail = job;
        const files = all ? job.returnFiles : job.returnFiles.filter((f) => f.needs && !tried.current.has(f.id));
        files.forEach((f) => tried.current.add(f.id));
        if (files.length) {
          const { readReturnFiles } = await import("@/components/gstr9/read-all");
          const r = await readReturnFiles(job, files, setReadingText);
          problems.push(...r.problems);
          if (r.read) {
            done.push(`${r.read} return file(s) read`);
            fresh = (await load(true)) ?? job;
          }
        }

        // 2. The JSONs invoice by invoice (rate-wise, HSN, 8A, next year)
        const jsonKey = `json|${fresh.jsons.count}|${fresh.jsons.latestAt}`;
        // A detail read before HSN was kept month by month is read again (the
        // HSN reader changed with it), and one read before the 1A zip's
        // amended documents were counted
        const oldOneA = Object.values(fresh.detail?.gstr1.oneAImsParts ?? {}).some((x) => !x.amend);
        const stale = !fresh.detail || !fresh.detail.gstr1.hsnMonths || oldOneA || !fresh.detail.gstinChecked || !fresh.detail.no2a || !fresh.detail.bills || (!!fresh.jsons.latestAt && fresh.jsons.latestAt > fresh.detail.builtAt);
        if (fresh.jsons.count && (all || (stale && !tried.current.has(jsonKey)))) {
          tried.current.add(jsonKey);
          setReadingText("Reading the GSTR-1 / 2B JSONs invoice by invoice…");
          try {
            const { data } = await axios.post(`/api/gstr9/jobs/${id}/detail`);
            setDetail(readDetail(data));
            done.push("GSTR-1 / 2B JSONs read");
          } catch (e) {
            problems.push(apiError(e, "The JSONs couldn't be read"));
          }
        }

        // 3. The portal's GSTR-9 PDFs and Table 8A file
        const st = stateRef.current;
        const of = (kind: string) => fresh.files.filter((f) => f.kind === kind);
        // A PDF named for another year only when there is no other (then refused
        // below, with the reason)
        const ofYear = (which: "system" | "prev", kind: string) => {
          const list = of(kind);
          const right = list.filter((f) => !portalYearWrong(which, f, job.financialYear));
          return right.length ? right : list;
        };
        const pick = (list: ReturnType<typeof of>, read: { fileName: string; at: string } | null | undefined) => (all ? (list[0] ?? null) : unreadFile(list, read));
        const todo = [
          { which: "system" as const, f: pick(ofYear("system", "R9_SYSTEM_PDF"), st.portal?.system) },
          { which: "prev" as const, f: pick(ofYear("prev", "PREV_R9_PDF"), st.portal?.prev) },
          { which: "8a" as const, f: pick(of("TABLE_8A"), st.table8a) },
        ].filter((t): t is { which: "system" | "prev" | "8a"; f: NonNullable<typeof t.f> } => !!t.f && (all || !tried.current.has(t.f.id)));
        const fy = fyLabel(job.financialYear);
        // Another year: asked when reading everything, else left
        const use = (fileName: string, gstin: string | null | undefined, year?: string | null) => {
          // Another party's file is never used; another year's only if staff say so
          if (gstin !== job.gstin) {
            problems.push(gstin ? `${fileName} is of GSTIN ${gstin}, not ${job.gstin}: not used. Remove it` : `${fileName}: no GSTIN found in it, so it can't be checked against ${job.gstin}: not used`);
            return false;
          }
          if (!year || year === fy) return true;
          const what = `${fileName} is for FY ${year}`;
          if (all) return confirm(`${what}, not FY ${fy}. Use it anyway?`);
          problems.push(`${what}: not used`);
          return false;
        };
        for (const t of todo) {
          tried.current.add(t.f.id);
          setReadingText(`Reading ${t.f.fileName}…`);
          try {
            if (t.which === "8a") {
              const { saved, gstin, fy: year } = await table8aOf(t.f, user);
              if (!use(t.f.fileName, gstin, year)) continue;
              setState((s) => ({ ...s, table8a: saved }));
              done.push(table8aNote(saved));
            } else {
              const { read, gstin } = await portalPdfOf(t.which, t.f, user);
              if (!use(t.f.fileName, gstin)) continue;
              // Another year's figures would be taken as this year's 6A (or as
              // last year's items): never used
              if (portalYearWrong(t.which, read, job.financialYear)) {
                const year = read.fy ?? fyOfPortalName(read.fileName);
                problems.push(`${t.f.fileName} is the GSTR-9 of FY ${year === null ? "?" : fyLabel(year)}, not FY ${fyLabel(t.which === "system" ? job.financialYear : job.financialYear - 1)} as needed for ${t.which === "system" ? "this year's system-computed GSTR-9" : "last year's filed GSTR-9"}: not used. Remove it and upload the right one`);
                continue;
              }
              setState((s) => ({ ...s, portal: { ...s.portal, [t.which]: read } }));
              done.push(`${t.which === "system" ? "System-computed GSTR-9" : "Last year's GSTR-9"}: ${portalNote(read)}`);
            }
            stateChanged = true;
          } catch (e) {
            problems.push(`${t.f.fileName}: ${e instanceof Error ? e.message : "couldn't be read"}`);
          }
        }
      } finally {
        busy.current = false;
        setReadingText(null);
      }
      if (stateChanged) {
        setDirty(true);
        // Unsaved typing: saved with it by hand
        if (!wasDirty) setAutoSave(true);
        else done.push("save the working to keep it");
      }
      if (done.length) toast.success(done.join(" · "), { duration: 8000 });
      if (problems.length) toast.warning(problems.slice(0, 4).join(" · ") + (problems.length > 4 ? ` and ${problems.length - 4} more` : ""), { duration: 12_000 });
      if (all && !done.length && !problems.length) toast.info("Everything is read: nothing new");
    },
    [job, session, load, id]
  );
  useEffect(() => {
    if (job && !job.bill) readEverything(false);
  }, [job, readEverything]);
  useEffect(() => {
    if (!autoSave || saving) return;
    setAutoSave(false);
    save();
  }, [autoSave, saving, save]);

  const months = useMemo(() => job?.periods.flatMap((p) => p.months) ?? [], [job]);
  // The return periods (a quarter for quarterly returns)
  const periods = useMemo(() => workPeriods(job?.periods ?? []), [job]);
  const values = useMemo(() => (job ? gstr9Values(job.year, job.itc2b, state, detail, job.gstr9FiledOn) : null), [job, state, detail]);
  // The working with the books' ITC adjusted for the 2B bills ticked on the
  // Next year tab (when asked there): what the books' figures are read from
  const work = useMemo(() => ({ ...state, autoBookAdds: autoBookAdds(state, detail, periods) }), [state, detail, periods]);
  const books = useMemo(() => booksYear(work, months), [work, months]);
  const rates = useMemo(() => periodRates(work, periods, detail, job?.year), [work, periods, detail, job]);
  const booksRates = useMemo(() => booksRatesYear(rates), [rates]);
  const checks = useMemo(() => (job && values ? gstr9Checks(values, job.year, books, { detail, rates, periods, state: work }) : []), [job, values, books, detail, rates, periods, work]);
  // Earlier years' invoices and amendments in this year's GSTR-1
  const items = useMemo(() => (job ? earlierItems(job.year, detail, state) : null), [job, detail, state]);
  const cmp = useMemo(() => (job ? comparisons(job.periods, work, {}, items) : []), [job, work, items]);
  const full = useMemo(() => (job && values ? baseWorkingFull(values, job.year, books, work, detail) : { sections: [], sources: [] }), [job, values, books, work, detail]);
  const base = full.sections;
  // GSTR-1A in rate-wise: the zip's B2B (read), the PDF's remainder at the
  // rate chosen, or 1A typed by rate; and the zip against the PDF
  const oneA = useMemo(() => (job ? oneAWorking(job.year, detail, state) : null), [job, detail, state]);
  const rateRowsNow = useMemo(() => rateRows(detail, booksRates, state.hsn ?? detail?.gstr1.hsn ?? null, oneA), [detail, booksRates, state.hsn, oneA]);

  // GSTR-9C: the books reconciled with these GSTR-9 figures
  const input9c = useMemo<R9cInput | null>(() => (job && values ? { fy: job.financialYear, values, year: job.year, books, booksRates, state: work, periods } : null), [job, values, books, booksRates, work, periods]);
  const working9c = useMemo(() => (input9c ? r9cWorking(input9c) : null), [input9c]);
  const checks9c = useMemo(() => (input9c && working9c ? r9cChecks(input9c, working9c) : []), [input9c, working9c]);

  const download = (data: ArrayBuffer | Blob, name: string, type: string) => {
    const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name.replace(/[\\/:*?"<>|]+/g, " ");
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  // The Excel to keep or send: the GSTR 9 summary linked by formulas to the
  // returns, books and GSTR-9 sheets, the documents bill by bill and the
  // working's other sheets
  const [making, setMaking] = useState(false);
  // The tab "Update the books now" was pressed on, until the books are filled
  const [fillBack, setFillBack] = useState<Tab | null>(null);
  // Leaving the tab drops the update asked for
  const goTo = (t: Tab) => {
    setFillBack(null);
    setTab(t);
  };
  const exportExcel = async () => {
    if (!job || !values) return;
    setMaking(true);
    try {
      const [{ gstr9Sheets }, { addSheet }, { buildLinkedWorkbook, linkedExcelName }, ExcelJS] = await Promise.all([
        import("@/lib/gstr9-excel"),
        import("@/components/compliance/gst-excel-file"),
        import("@/lib/gstr9-linked-excel"),
        import("exceljs").then((m) => m.default),
      ]);
      // The documents bill by bill, and the books against them (Tally)
      let docs: Awaited<ReturnType<typeof import("@/components/gstr9/tally-pull").loadDetailDocs>> | null = null;
      let match: { sales: MatchLine[]; purchases: MatchLine[] } | null = null;
      let tally: ExcelBooks | null = null;
      {
        const pull = await import("@/components/gstr9/tally-pull");
        if (detail) docs = await pull.loadDetailDocs(job.id).catch(() => null);
        const sources = job.books.sources.filter((x) => x.mapping);
        if (sources.length) {
          try {
            const { workOutBooks, matchSales, matchPurchases } = await import("@/lib/gstr9-books");
            const loaded = await Promise.all(sources.map(async (x) => ({ id: x.id, file: await pull.loadBooksFile(x.fileId), mapping: x.mapping, filter: x.filter })));
            const result = workOutBooks(loaded, { gstin: job.gstin, fy: job.financialYear }, state.review ?? {});
            tally = { sources: loaded, result };
            if (docs) match = { sales: matchSales(result, docs.sales), purchases: matchPurchases(result, docs.purchases) };
          } catch {
            toast.warning("The books from Tally couldn't be read: the Excel is made without their bills");
          }
        }
      }
      const extra = gstr9Sheets({ name: job.name, gstin: job.gstin, fy: job.financialYear, periods: job.periods, state: work, values, comparisons: cmp, checks, base, rates: rateRowsNow, hsn: state.hsn ?? detail?.gstr1.hsn ?? [], r9c: working9c && files9c(job.gstr9cMode) ? { values: working9c.values, state: state.r9c ?? {} } : null }).filter(
        (x) => !["Summary", "GSTR 9 WORKING", "GSTR-9"].includes(x.name)
      );
      const book = new ExcelJS.Workbook();
      book.creator = "MV Company";
      buildLinkedWorkbook(book, {
        name: job.name,
        gstin: job.gstin,
        fy: job.financialYear,
        by: session?.user?.name ?? "",
        sections: full.sections,
        sources: full.sources,
        notes: state.baseNotes ?? {},
        checks,
        periods: job.periods,
        state: work,
        values,
        docs,
        detail,
        match,
        tally,
        extra,
        addPlain: (b, sheet, taken) => addSheet(b, sheet, taken),
      });
      download(await book.xlsx.writeBuffer(), linkedExcelName(job.name, job.gstin, job.financialYear), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      if (!detail) toast.info("The JSONs are not read yet: the Excel has no bill-wise sheets of the returns");
      if (!job.books.sources.some((x) => x.mapping)) toast.info("The books are not from Tally: the Excel has no bill-wise sheets of the books");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the Excel");
    } finally {
      setMaking(false);
    }
  };

  // The GSTR 9 summary with the comments, as a PDF
  const exportSummaryPdf = async () => {
    if (!job || !values) return;
    try {
      const { gstr9SummaryPdf, gstr9SummaryPdfName } = await import("@/lib/gstr9-summary-pdf");
      const data = gstr9SummaryPdf({ name: job.name, gstin: job.gstin, fy: job.financialYear, sections: base, notes: state.baseNotes ?? {}, checks, final: !!state.final, by: session?.user?.name ?? "" });
      download(data, gstr9SummaryPdfName(job.name, job.gstin, job.financialYear), "application/pdf");
      if (dirty) toast.info("The PDF has what is on screen: save the working too");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the PDF");
    }
  };

  // GSTR-9 in the form's layout, from the figures on the GSTR-9 tab
  const exportPdf = async () => {
    if (!job || !values) return;
    try {
      const { gstr9Pdf, gstr9PdfName } = await import("@/lib/gstr9-pdf");
      const data = gstr9Pdf({
        gstin: job.gstin,
        fy: job.financialYear,
        legalName: job.party?.legalName ?? job.client?.name ?? job.name,
        tradeName: job.party?.tradeName ?? null,
        values,
        hsn: state.hsn ?? detail?.gstr1.hsn ?? [],
        final: !!state.final,
      });
      const url = URL.createObjectURL(new Blob([data], { type: "application/pdf" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = gstr9PdfName(job.name, job.gstin, job.financialYear);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      if (dirty) toast.info("The PDF has the figures on screen: save the working too");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the PDF");
    }
  };

  // GSTR-9C in the portal's order with the reasons: staff type it from this
  const export9cPdf = async () => {
    if (!job || !working9c) return;
    try {
      const { gstr9cPdf, gstr9cPdfName } = await import("@/lib/gstr9c-pdf");
      const final = r9cFinal(state, working9c) === "final";
      const data = gstr9cPdf({
        gstin: job.gstin,
        fy: job.financialYear,
        legalName: job.party?.legalName ?? job.client?.name ?? job.name,
        tradeName: job.party?.tradeName ?? null,
        values: working9c.values,
        r9c: state.r9c ?? {},
        final,
        finalBy: state.r9c?.final ? `${state.r9c.final.by}, ${new Date(state.r9c.final.at).toLocaleDateString("en-IN", { dateStyle: "medium" })}` : undefined,
      });
      download(data, gstr9cPdfName(job.name, job.gstin, job.financialYear, final), "application/pdf");
      if (!final) toast.info("Stamped DRAFT: mark GSTR-9C final before it is typed on the portal");
      else if (dirty) toast.info("The PDF has the figures on screen: save the working too");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the PDF");
    }
  };

  // Everything for Claude's final review
  const reviewFile = () => {
    if (!job || !values) return {};
    const issues = state.issues ?? {};
    const open = Object.entries(issues).filter(([k, n]) => !k.startsWith("claude|") && !n.done);
    const byReason: Record<string, number> = {};
    for (const [, n] of open) byReason[n.reason ?? "No reason given"] = (byReason[n.reason ?? "No reason given"] ?? 0) + 1;
    return reviewRequest({
      client: { name: job.name, gstin: job.gstin, fy: fyText(job.financialYear), regular: job.regular, gstr9c: R9C_LABELS[job.gstr9cMode], aato: job.prevYearAato ?? null, turnover: job.panTurnover ?? null },
      periods: job.periods.map((p, i) => ({ label: periods[i]?.label ?? p.start, quarterly: p.quarterly, rows: p.rows, issues: p.issues.map((x) => x.text) })),
      books: state.booksMode === "yearly" ? [{ period: "year", book: withBookAdds(work).booksYear }] : periods.map((p) => ({ period: p.label, book: sumBooks(p.months.map((m) => withBookAdds(work).books[m])) ?? null })),
      booksAddedByHand: [...(work.bookAdds ?? []), ...(work.autoBookAdds ?? [])].map((a) => ({ period: a.key, line: a.group, amounts: a.h, reason: a.reason, by: a.by })),
      booksSource: state.booksSource ?? "typed",
      rates: rateRowsNow,
      hsn: state.hsn ?? detail?.gstr1.hsn ?? [],
      gstr9: ALL_ROWS.map((r) => {
        const res = values.get(r.code);
        return { code: r.code, label: r.label, value: res?.value ?? {}, fromReturns: res?.auto ?? {}, changedByStaff: res?.changed ?? [], ...(state.notes[r.code] && { note: state.notes[r.code] }) };
      }),
      checks,
      comparisons: cmp,
      gstr9Working: base,
      portal: { systemComputed: state.portal?.system?.rows ?? null, lastYearGstr9: state.portal?.prev?.rows ?? null },
      nextYear: detail
        ? {
            gstr1NextYearAdded: detail.gstr1.nextYear.added,
            gstr1NextYearReduced: detail.gstr1.nextYear.reduced,
            lastYearDocsInThisYearGstr1: detail.gstr1.prevYear.total,
            lastYearEntriesTakenOut: items?.groups.map((g) => ({ kind: g.kind, period: g.start, amounts: g.h, documents: g.lines.length, leftIn: !!g.keep })) ?? [],
            lastYearTables10And11NotFound: items?.rest ? { amounts: items.rest.h, table: items.rest.row, leftIn: !!items.rest.keep } : null,
            datedAfterTheYear: detail.gstr1.later.length,
            billsInNextYear2b: detail.gstr2b.nextYear.length,
            billsOfLastYearIn2b: detail.gstr2b.prevYear.length,
          }
        : "JSONs not read",
      openDifferences: open.length ? { sales: open.filter(([k]) => k.startsWith("s|")).length, purchases: open.filter(([k]) => k.startsWith("p|")).length, byReason } : null,
      tallyDecisions: Object.keys(state.review ?? {}).length,
      hsnByClaude: state.hsnClaude ?? null,
      gstr9c:
        working9c && files9c(job.gstr9cMode)
          ? {
              rows: tables9c(state.r9c ?? {}).flatMap((t) => t.rows.map((r) => ({ code: r.code, label: r.label, value: working9c.values.get(r.code)?.value ?? {}, changedByStaff: working9c.values.get(r.code)?.changed ?? [] }))),
              reasons: Object.fromEntries(REASON_TABLES.map((no) => [no, reasonsOf(state.r9c, no)])),
              checks: checks9c,
              otherIncomeIn5ATakenOffIn5O: state.r9c?.income ?? [],
              reverseChargeEnteredHereInPlaceOfBooks: state.r9c?.rcm ?? null,
            }
          : null,
    });
  };

  const remove = async () => {
    if (!job || !confirm(`Remove the GSTR-9 of ${job.name}? Its files and working are deleted.`)) return;
    try {
      await axios.delete(`/api/gstr9/jobs/${job.id}`);
      router.push("/dashboard/gstr9");
    } catch (e) {
      toast.error(apiError(e, "Could not remove it"));
    }
  };

  if (!job || !values) return <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin" />;
  const readOnly = !!job.bill;
  const waiting = readOnly ? null : booksWaiting(state, job.books.sources);
  const changed = booksCompanies(state, job.books.sources);
  const earlierEdit = { state, onChange: change, readOnly, userName: session?.user?.name ?? "" };
  const problems = checks.filter((c) => c.level === "error").length;
  const has = (kind: string) => job.files.some((f) => f.kind === kind);
  const unreadFiles = job.returnFiles.filter((f) => f.needs).length;
  const filesMissing = [
    job.year.missing3b.length ? `GSTR-3B of ${job.year.missing3b.length} period(s)` : "",
    !has("R9_SYSTEM_PDF") ? "system-computed GSTR-9" : "",
    !has("TABLE_8A") ? "Table 8A file" : "",
  ].filter(Boolean);
  const openIssues = Object.entries(state.issues ?? {}).filter(([k, n]) => !k.startsWith("claude|") && !n.done).length;
  const uncommented = base.flatMap((x) => x.lines).filter((l) => l.difference && l.h && Object.values(l.h).some((n) => Math.abs(n) >= 1) && !state.baseNotes?.[l.key]?.trim()).length;
  const with9c = files9c(job.gstr9cMode);
  const final9c = working9c ? r9cFinal(state, working9c) : "open";
  const open9c = checks9c.filter((c) => c.level === "error").length;
  // Confirmed as below the limit, but the GSTINs together are above it
  const pan9c = !with9c && !!pan && pan !== "failed" && needs9cByLaw(pan.total);
  const steps: FlowStep[] = [
    {
      tab: "returns",
      no: 1,
      title: "Returns & files",
      done: !filesMissing.length && !unreadFiles,
      hint: filesMissing.length ? `Download or upload: ${filesMissing.join(", ")}` : unreadFiles ? `${unreadFiles} file(s) still to read` : "Every return and the year's files saved and read",
    },
    { tab: "next", no: 2, title: "Next year", done: !!detail, hint: detail ? "Next year's amendments and ITC of the year looked at" : "Waiting for the next year's JSONs to be read" },
    {
      tab: "rates",
      no: 3,
      title: "Rate-wise & HSN",
      done: !!detail && (state.hsn ?? detail.gstr1.hsn ?? []).length > 0,
      hint: !detail ? "Waiting for the JSONs to be read" : (state.hsn ?? detail.gstr1.hsn ?? []).length ? "Rates and HSN for table 17 / 18 in" : "No HSN summary yet: read the GSTR-1 HSN or type it",
    },
    { tab: "tally", no: 4, title: "Books", done: books.months > 0, hint: books.months > 0 ? `Books in (${state.booksSource?.kind === "tally" ? "from Tally" : state.booksSource?.kind === "returns" ? "taken from the returns" : "typed"})` : "Read the books from Tally (or type them)" },
    {
      tab: "differences",
      no: 5,
      title: "Differences",
      done: books.months > 0 && !!detail && openIssues === 0,
      hint: !detail ? "Waiting for the JSONs to be read" : openIssues ? `${openIssues} bill-wise difference(s) open` : "Month-wise, rate-wise and bill-wise differences looked at",
    },
    { tab: "gstr9", no: 6, title: "GSTR-9 tables", done: problems === 0, hint: problems ? `${problems} problem(s) in the checks` : "No problems in the checks" },
    {
      tab: "working",
      no: 7,
      title: "Summary & final",
      done: !!state.final && uncommented === 0,
      hint: uncommented ? `${uncommented} difference(s) without a comment` : state.final ? "Final; PDF and Excel ready" : "Comment the differences, then mark final",
    },
    {
      tab: "r9c",
      no: 8,
      title: "GSTR-9C",
      done: with9c ? final9c === "final" : !pan9c,
      hint: pan9c
        ? "The firm's turnover is above ₹5 crore: GSTR-9C is needed"
        : !with9c
          ? "Not being filed; open it to prepare it optionally"
          : final9c === "final"
            ? "Final; PDF ready to type on the portal"
            : final9c === "changed"
              ? "Changed after it was final: mark it again"
              : open9c
                ? `${open9c} point(s) to set right or explain`
                : state.final
                  ? "Reasons given: mark it final"
                  : "Mark GSTR-9 final first, then this",
    },
    { tab: "details", no: 9, title: "File & bill", done: !!job.bill, hint: job.bill ? "Filed and billed" : "File on the portal, put the ARN, then bill" },
  ];

  return (
    <div className="space-y-4 p-1 [contain:inline-size] md:p-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/dashboard/gstr9" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline">
            <ArrowLeft className="h-3 w-3" /> GSTR 9 &amp; 9C
          </Link>
          <h1 className="text-2xl font-bold">{job.name}</h1>
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <span className="font-mono">{job.gstin}</span>
            <span>· {fyText(job.financialYear)}</span>
            <span>· {job.regular ? "Regular client" : "Outside party"}</span>
            <span className={cn("rounded px-2 py-0.5 text-xs font-medium", STAGE_STYLE[job.stage])}>{STAGE_LABELS[job.stage]}</span>
            <span className="text-xs">{R9C_LABELS[job.gstr9cMode]}</span>
          </div>
          {job.savedAt && (
            <p className="text-xs text-muted-foreground">
              Saved {new Date(job.savedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
              {job.savedBy ? ` by ${job.savedBy}` : ""}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <Button variant="outline" onClick={() => readEverything(true)} disabled={reading} title="Reads every return file, the JSONs, the portal's GSTR-9 PDFs and the Table 8A file again, in one go">
              {reading ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1 h-4 w-4" />} Read everything again
            </Button>
          )}
          <Button variant="outline" onClick={exportExcel} disabled={making} title="The summary linked by formulas to the returns, books and GSTR-9 sheets, with bill-wise sheets">
            {making ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <FileSpreadsheet className="mr-1 h-4 w-4" />} Excel
          </Button>
          <Button variant="outline" onClick={exportSummaryPdf} title="The GSTR 9 summary with the comments">
            <FileText className="mr-1 h-4 w-4" /> Summary PDF
          </Button>
          <Button variant="outline" onClick={exportPdf} title={state.final ? "GSTR-9 in the form's layout" : "Stamped DRAFT until the working is marked final"}>
            <FileText className="mr-1 h-4 w-4" /> GSTR-9 PDF
          </Button>
          {with9c && (
            <Button variant="outline" onClick={export9cPdf} title={final9c === "final" ? "GSTR-9C with its reasons, to type on the portal" : "Stamped DRAFT until GSTR-9C is marked final (step 8)"}>
              <FileText className="mr-1 h-4 w-4" /> GSTR-9C PDF
            </Button>
          )}
          {!readOnly && (
            <Button onClick={save} disabled={!dirty || saving}>
              {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
              {dirty ? "Save working" : "Saved"}
            </Button>
          )}
          {isManager && !job.bill && (
            <Button variant="ghost" size="icon" onClick={remove} title="Remove this GSTR-9">
              <Trash2 className="h-4 w-4" />
            </Button>
          )}
        </div>
      </div>
      {readingText && (
        <p className="flex items-center gap-2 rounded-md border border-sky-300 bg-sky-50 p-2 text-sm dark:bg-sky-950/30">
          <Loader2 className="h-4 w-4 animate-spin" /> {readingText}
        </p>
      )}
      <FlowBar steps={steps} current={tab} onGo={(t) => goTo(t as Tab)} />
      {readOnly && <p className="rounded-md border border-emerald-300 bg-emerald-50 p-2 text-sm dark:bg-emerald-950/30">Filed and billed: the working can be seen and exported, not changed.</p>}

      {waiting && ["differences", "working", "r9c"].includes(tab) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-red-300 bg-red-50 p-2 text-sm dark:bg-red-950/30">
          <span>{changed.missing.length || changed.removed.length ? `The books figures here are old: they were filled on ${new Date(state.booksSource!.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}${changed.missing.length ? ` without ${changed.missing.join(", ")}` : ""}${changed.removed.length ? `${changed.missing.length ? ", and" : ""} with ${changed.removed.join(", ")}, since removed` : ""}.` : waiting === "empty" ? "The books from Tally are mapped but not in the working yet: sales and ITC as per the books are blank here." : "The books from Tally were read or mapped again, or entries were decided, after they were filled: the figures here may be the old ones."}</span>
          <Button
            size="sm"
            onClick={() => {
              setFillBack(tab);
              setTab("tally");
            }}
          >
            Update the books now
          </Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={(v) => goTo(v as Tab)}>
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="returns">1. Returns &amp; files</TabsTrigger>
          <TabsTrigger value="next">2. Next year</TabsTrigger>
          <TabsTrigger value="rates">3. Rate-wise &amp; HSN</TabsTrigger>
          <TabsTrigger value="tally">4. Books from Tally</TabsTrigger>
          <TabsTrigger value="books">4. Books (typed)</TabsTrigger>
          <TabsTrigger value="differences">5. Differences</TabsTrigger>
          <TabsTrigger value="gstr9">
            6. GSTR-9
            {problems > 0 && <span className="ml-1.5 rounded-full bg-destructive px-1.5 text-[10px] font-semibold leading-4 text-white">{problems}</span>}
          </TabsTrigger>
          <TabsTrigger value="working">7. Summary &amp; final</TabsTrigger>
          <TabsTrigger value="r9c">
            8. GSTR-9C
            {with9c && open9c > 0 && <span className="ml-1.5 rounded-full bg-destructive px-1.5 text-[10px] font-semibold leading-4 text-white">{open9c}</span>}
          </TabsTrigger>
          <TabsTrigger value="details">9. Filing</TabsTrigger>
        </TabsList>
        <TabsContent value="returns" className="space-y-3">
          <div className="rounded-md border p-3">
            <ChecksList checks={checks.filter((c) => /not saved|differ/.test(c.text)).length ? checks.filter((c) => /not saved|differ/.test(c.text)) : [{ level: "ok", text: "Every return of the year is saved" }]} />
          </div>
          <ReturnsTab job={job} onChanged={() => load(true)} label={monthLabel} builtAt={detail?.builtAt ?? null} />
        </TabsContent>
        <TabsContent value="books">
          <BooksTab
            periods={periods}
            state={work}
            onChange={change}
            books={books}
            readOnly={readOnly}
            rates={rates}
            hasDetail={!!detail}
            fromReturns={booksFromReturns(job.periods, items?.outByPeriod, items?.outNotesByPeriod)}
            userName={session?.user?.name ?? ""}
          />
        </TabsContent>
        <TabsContent value="tally">
          <TallyTab
            job={{ id: job.id, name: job.name, gstin: job.gstin, financialYear: job.financialYear, fy: fyText(job.financialYear) }}
            periods={periods}
            books={job.books}
            state={state}
            onChange={change}
            users={lists.users}
            readOnly={readOnly}
            hasDetail={!!detail}
            userName={session?.user?.name ?? ""}
            reading={reading}
            pan={pan && pan !== "failed" ? pan.list : []}
            onBooks={(b) => setJob((j) => (j ? { ...j, books: b } : j))}
            // Saved by itself, unless there was unsaved typing before
            onAutoFilled={() => !dirty && setAutoSave(true)}
            fillNow={!!fillBack}
            onFillNow={(done) => {
              if (done && !dirty) setAutoSave(true);
              if (done && fillBack && tab === "tally") setTab(fillBack);
              setFillBack(null);
            }}
          />
        </TabsContent>
        <TabsContent value="rates">
          <RatesTab
            nilMonths={job.year.nilGstr1 ?? []}
            iff={job.year.iff ?? []}
            detail={detail}
            periods={periods}
            periodRates={rates}
            oneA={oneA}
            toReturns={() => setTab("returns")}
            userName={session?.user?.name ?? ""}
            client={{ name: job.name, gstin: job.gstin, fy: fyText(job.financialYear) }}
            state={state}
            onChange={change}
            booksRates={booksRates}
            values={values}
            aato={job.prevYearAato ?? job.panTurnover ?? null}
            readOnly={readOnly}
            reading={reading}
          />
        </TabsContent>
        <TabsContent value="next">
          <NextYearTab job={job} detail={detail} state={state} onChange={change} readOnly={readOnly} userName={session?.user?.name ?? ""} />
        </TabsContent>
        <TabsContent value="differences">
          <DifferencesTab comparisons={cmp} periodNames={periods.map((p) => p.label)} periods={job.periods} items={items} work={work} edit={earlierEdit} billsOf={{ jobId: job.id, builtAt: detail?.builtAt ?? null }} />
        </TabsContent>
        <TabsContent value="gstr9">
          <div className="space-y-4">
            <PortalPdfs files={job.files} state={state} onChange={change} readOnly={readOnly} />
            <TablesTab filed9={filedWith3b(job.gstr9FiledOn)} values={values} state={state} onChange={change} checks={checks} readOnly={readOnly} rowNotes={items ? earlierRowNotes(items) : {}} />
          </div>
        </TabsContent>
        <TabsContent value="working">
          <div className="space-y-4">
            <BaseWorkingTab sections={base} sources={full.sources} items={items} edit={earlierEdit} periodName={(start) => periods.find((p) => p.key === start)?.label ?? start} state={state} onChange={change} readOnly={readOnly} onPdf={exportSummaryPdf} onExcel={exportExcel} billsOf={{ jobId: job.id, builtAt: detail?.builtAt ?? null }} periods={job.periods} bridge={bridge2b(detail, state)} />
            <FinalToggle state={state} onChange={change} readOnly={readOnly} userName={session?.user?.name ?? ""} problems={problems} />
            <FinalReview
              state={state}
              onChange={change}
              readOnly={readOnly}
              userName={session?.user?.name ?? ""}
              users={lists.users}
              fileName={`gstr9-review-${job.gstin}-${fyText(job.financialYear).replace(/\s+/g, "")}.json`}
              makeFile={reviewFile}
            />
          </div>
        </TabsContent>
        <TabsContent value="r9c">
          {input9c && working9c && (
            <R9cTab
              job={job}
              pan={pan}
              onPan={loadPan}
              input={input9c}
              working={working9c}
              checks={checks9c}
              state={state}
              onChange={change}
              readOnly={readOnly}
              userName={session?.user?.name ?? ""}
              onPdf={export9cPdf}
              onJob={(j) => setJob({ ...j })}
              toSummary={() => setTab("working")}
            />
          )}
        </TabsContent>
        <TabsContent value="details">
          <DetailsTab key={`${job.id}-${job.bill?.id ?? ""}-${job.party?.hasPassword}`} job={job} users={lists.users} connectors={lists.connectors} notFinal={[...(state.final ? [] : ["GSTR-9"]), ...(with9c && final9c !== "final" ? ["GSTR-9C"] : [])]} onSaved={(j) => setJob({ ...j })} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
