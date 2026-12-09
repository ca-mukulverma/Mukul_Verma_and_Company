"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import axios from "axios";
import { toast } from "sonner";
import { ArrowLeft, FileSpreadsheet, FileText, Loader2, Save, Trash2 } from "lucide-react";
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
import { ReturnsTab } from "@/components/gstr9/returns-tab";
import { ChecksList, TablesTab } from "@/components/gstr9/tables-tab";
import { STAGE_STYLE } from "@/components/gstr9/stage";
import { monthLabel } from "@/lib/gst-read/working";
import { R9C_LABELS, STAGE_LABELS, fyLabel, fyText } from "@/lib/gstr9";
import { ALL_ROWS, baseWorking, booksRatesYear, booksYear, comparisons, gstr9Checks, gstr9Values, periodRates, readState, sumBooks, workPeriods, type WorkingState } from "@/lib/gstr9-working";
import { addHeads } from "@/lib/gst-read/types";
import { rateRows } from "@/lib/gstr9-detail";
import { reviewRequest } from "@/lib/gstr9-claude";
import { BaseWorkingTab } from "@/components/gstr9/base-working";
import { FinalReview } from "@/components/gstr9/final-review";
import { FinalToggle, PortalPdfs, portalNote, portalPdfOf, table8aNote, table8aOf, unreadFile } from "@/components/gstr9/portal-pdfs";
import { readDetail, type JobDetail } from "@/lib/gstr9-detail";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { cn } from "@/lib/utils";

// One GSTR-9 (docs/GSTR9.md): the year's returns, the books typed, the
// differences, GSTR-9 in the portal's layout, filing and the Excel.

type Tab = "returns" | "books" | "tally" | "rates" | "next" | "differences" | "gstr9" | "working" | "details";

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
  const [state, setState] = useState<WorkingState>(readState(null));
  const [version, setVersion] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tab, setTab] = useState<Tab>("returns");
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [reading, setReading] = useState(false);
  const [readingPaid, setReadingPaid] = useState(false);
  // GSTR-3B 6.1 read once a page: the job and its periods still missing it
  const paidTried = useRef("");

  const load = useCallback(
    async (keepState = false) => {
      try {
        const { data } = await axios.get<Gstr9JobDetail>(`/api/gstr9/jobs/${id}`);
        setJob(data);
        setDetail(data.detail);
        if (!keepState) {
          setState(readState(data.state));
          setVersion(data.version);
          setDirty(false);
        }
      } catch (e) {
        toast.error(apiError(e, "Could not load the GSTR-9"));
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
        setState(readState(e.response.data.state));
        setVersion(e.response.data.version);
        setDirty(false);
      } else toast.error(apiError(e, "Could not save the working"));
    } finally {
      setSaving(false);
    }
  }, [id, version, state]);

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

  // The year's GSTR-1 / 2B JSONs (and next year's to October) read in full
  // on the server: rate-wise, HSN, amendments, next-year items
  const readJsons = useCallback(
    async (quiet = false) => {
      setReading(true);
      try {
        const { data } = await axios.post(`/api/gstr9/jobs/${id}/detail`);
        setDetail(readDetail(data.detail));
        toast.success(quiet ? "GSTR-1 / 2B JSONs read" : "The JSONs are read");
      } catch (e) {
        toast.error(apiError(e, "Could not read the JSONs"));
      } finally {
        setReading(false);
      }
    },
    [id]
  );
  // Read by themselves: none read yet, or a JSON saved after the last read
  const jsonsTried = useRef("");
  useEffect(() => {
    if (!job || job.bill || !job.jsons.count || reading) return;
    if (job.detail && job.jsons.latestAt && job.jsons.latestAt <= job.detail.builtAt) return;
    const key = `${job.id}|${job.jsons.count}|${job.jsons.latestAt}`;
    if (jsonsTried.current === key) return;
    jsonsTried.current = key;
    readJsons(true);
  }, [job, reading, readJsons]);

  // The portal's GSTR-9 PDFs and the Table 8A file, read by themselves when
  // saved (or saved again), then the working is saved
  const [autoSave, setAutoSave] = useState(false);
  const portalTried = useRef(new Set<string>());
  useEffect(() => {
    if (!job || job.bill) return;
    const user = session?.user?.name ?? "";
    const of = (kind: string) => job.files.filter((f) => f.kind === kind);
    const todo = [
      { which: "system" as const, f: unreadFile(of("R9_SYSTEM_PDF"), state.portal?.system) },
      { which: "prev" as const, f: unreadFile(of("PREV_R9_PDF"), state.portal?.prev) },
      { which: "8a" as const, f: unreadFile(of("TABLE_8A"), state.table8a) },
    ].filter((t): t is { which: "system" | "prev" | "8a"; f: NonNullable<typeof t.f> } => !!t.f && !portalTried.current.has(t.f.id));
    if (!todo.length) return;
    todo.forEach((t) => portalTried.current.add(t.f.id));
    const wasDirty = dirty;
    (async () => {
      let any = false;
      for (const t of todo) {
        try {
          if (t.which === "8a") {
            const { saved, gstin, fy } = await table8aOf(t.f, user);
            if ((gstin && gstin !== job.gstin) || (fy && fy !== fyLabel(job.financialYear))) {
              toast.warning(`${t.f.fileName} is for ${gstin || job.gstin}, FY ${fy || fyLabel(job.financialYear)}: not used. Read it on the GSTR-9 tab to use it anyway.`, { duration: 10_000 });
              continue;
            }
            setState((s) => ({ ...s, table8a: saved }));
            toast.success(table8aNote(saved));
          } else {
            const { read, gstin } = await portalPdfOf(t.which, t.f, user);
            if (gstin && gstin !== job.gstin) {
              toast.warning(`${t.f.fileName} is for ${gstin}, not ${job.gstin}: not used. Read it on the GSTR-9 tab to use it anyway.`, { duration: 10_000 });
              continue;
            }
            setState((s) => ({ ...s, portal: { ...s.portal, [t.which]: read } }));
            toast.success(`${t.which === "system" ? "System-computed GSTR-9" : "Last year's GSTR-9"}: ${portalNote(read)}`);
          }
          any = true;
        } catch (e) {
          toast.error(`${t.f.fileName}: ${e instanceof Error ? e.message : "couldn't be read"}`, { duration: 10_000 });
        }
      }
      if (!any) return;
      setDirty(true);
      // Typing not saved yet: saved with it by hand
      if (!wasDirty) setAutoSave(true);
      else toast.info("Save the working: the files read are in it");
    })();
    // The state is read only for what was read last; the files decide
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job]);
  useEffect(() => {
    if (!autoSave || saving) return;
    setAutoSave(false);
    save();
  }, [autoSave, saving, save]);

  // Tax paid (GSTR-3B 6.1) of 3Bs saved before it was read: read from their
  // PDFs and kept, then table 9 is filled from it
  const readPaid = useCallback(
    async (quiet: boolean) => {
      if (!job) return;
      setReadingPaid(true);
      try {
        const { readTaxPaid } = await import("@/components/gstr9/tax-paid");
        const r = await readTaxPaid(job);
        if (r.read) await load(true);
        if (!quiet || r.notFound.length)
          (r.notFound.length ? toast.warning : toast.success)(
            `${r.read ? `Tax paid read from ${r.read} GSTR-3B(s)` : "No tax paid read"}${r.notFound.length ? `; not found in ${r.notFound.map(monthLabel).join(", ")}: type table 9 for those` : ""}`,
            { duration: 8000 }
          );
      } catch (e) {
        if (!quiet) toast.error(apiError(e, "Could not read the tax paid from the GSTR-3Bs"));
      } finally {
        setReadingPaid(false);
      }
    },
    [job, load]
  );
  useEffect(() => {
    if (!job || job.bill || !job.year.missingPaid.length) return;
    const key = `${job.id}|${job.year.missingPaid.join(",")}`;
    if (paidTried.current === key) return;
    paidTried.current = key;
    readPaid(true);
  }, [job, readPaid]);

  const months = useMemo(() => job?.periods.flatMap((p) => p.months) ?? [], [job]);
  // The return periods (a quarter for quarterly returns)
  const periods = useMemo(() => workPeriods(job?.periods ?? []), [job]);
  const values = useMemo(() => (job ? gstr9Values(job.year, job.itc2b, state, detail) : null), [job, state, detail]);
  const books = useMemo(() => booksYear(state, months), [state, months]);
  const rates = useMemo(() => periodRates(state, periods, detail), [state, periods, detail]);
  const booksRates = useMemo(() => booksRatesYear(rates), [rates]);
  const checks = useMemo(() => (job && values ? gstr9Checks(values, job.year, books, { detail, rates, periods, state }) : []), [job, values, books, detail, rates, periods, state]);
  const cmp = useMemo(() => (job ? comparisons(job.periods, state) : []), [job, state]);
  const base = useMemo(() => (job && values ? baseWorking(values, job.year, books, state) : []), [job, values, books, state]);
  // GSTR-1A read from its PDF (no rates) for the periods without a 1A JSON
  const oneA = useMemo(() => {
    if (!job) return null;
    const jsonMonths = detail?.gstr1.oneAMonths ?? [];
    const list = job.periods.filter((p) => !p.months.some((m) => jsonMonths.includes(m))).map((p) => p.rows.a_net).filter((h) => !!h);
    const h = list.length ? addHeads(...list) : null;
    return h && (Math.abs(h.taxable) >= 1 || Math.abs(h.igst + h.cgst + h.sgst) >= 1) ? h : null;
  }, [job, detail]);
  const rateRowsNow = useMemo(() => rateRows(detail, booksRates, state.hsn ?? detail?.gstr1.hsn ?? null, oneA && state.oneARate ? { key: state.oneARate, h: oneA } : null), [detail, booksRates, state.hsn, state.oneARate, oneA]);

  const exportExcel = async () => {
    if (!job || !values) return;
    try {
      const [{ gstr9Sheets, gstr9ExcelName }, { workbook }] = await Promise.all([import("@/lib/gstr9-excel"), import("@/components/compliance/gst-excel-file")]);
      const sheets = gstr9Sheets({ name: job.name, gstin: job.gstin, fy: job.financialYear, periods: job.periods, state, values, comparisons: cmp, checks, base, rates: rateRowsNow, hsn: state.hsn ?? detail?.gstr1.hsn ?? [] });
      const data = await workbook(sheets, [`GSTR-9 working · ${fyText(job.financialYear)}`, `${job.name} · ${job.gstin}`, `Made ${new Date().toLocaleString("en-IN")}`]);
      const url = URL.createObjectURL(new Blob([data], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = gstr9ExcelName(job.name, job.gstin, job.financialYear).replace(/[\\/:*?"<>|]+/g, " ");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not make the Excel");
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
      books: state.booksMode === "yearly" ? [{ period: "year", book: state.booksYear }] : periods.map((p) => ({ period: p.label, book: sumBooks(p.months.map((m) => state.books[m])) ?? null })),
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
            datedAfterTheYear: detail.gstr1.later.length,
            billsInNextYear2b: detail.gstr2b.nextYear.length,
            billsOfLastYearIn2b: detail.gstr2b.prevYear.length,
          }
        : "JSONs not read",
      openDifferences: open.length ? { sales: open.filter(([k]) => k.startsWith("s|")).length, purchases: open.filter(([k]) => k.startsWith("p|")).length, byReason } : null,
      tallyDecisions: Object.keys(state.review ?? {}).length,
      hsnByClaude: state.hsnClaude ?? null,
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
  const problems = checks.filter((c) => c.level === "error").length;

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
          <Button variant="outline" onClick={exportExcel}>
            <FileSpreadsheet className="mr-1 h-4 w-4" /> Excel
          </Button>
          <Button variant="outline" onClick={exportPdf} title={state.final ? "GSTR-9 in the form's layout" : "Stamped DRAFT until the working is marked final"}>
            <FileText className="mr-1 h-4 w-4" /> GSTR-9 PDF
          </Button>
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
      {readOnly && <p className="rounded-md border border-emerald-300 bg-emerald-50 p-2 text-sm dark:bg-emerald-950/30">Filed and billed: the working can be seen and exported, not changed.</p>}

      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)}>
        <TabsList className="flex h-auto flex-wrap justify-start">
          <TabsTrigger value="returns">Returns</TabsTrigger>
          <TabsTrigger value="books">Books</TabsTrigger>
          <TabsTrigger value="tally">Books from Tally</TabsTrigger>
          <TabsTrigger value="rates">Rate-wise &amp; HSN</TabsTrigger>
          <TabsTrigger value="next">Next year</TabsTrigger>
          <TabsTrigger value="differences">Differences</TabsTrigger>
          <TabsTrigger value="gstr9">
            GSTR-9
            {problems > 0 && <span className="ml-1.5 rounded-full bg-destructive px-1.5 text-[10px] font-semibold leading-4 text-white">{problems}</span>}
          </TabsTrigger>
          <TabsTrigger value="working">GSTR 9 working</TabsTrigger>
          <TabsTrigger value="details">Details &amp; filing</TabsTrigger>
        </TabsList>
        <TabsContent value="returns" className="space-y-3">
          <div className="rounded-md border p-3">
            <ChecksList checks={checks.filter((c) => /not saved|differ/.test(c.text)).length ? checks.filter((c) => /not saved|differ/.test(c.text)) : [{ level: "ok", text: "Every return of the year is saved" }]} />
          </div>
          <ReturnsTab job={job} onChanged={() => load(true)} label={monthLabel} />
        </TabsContent>
        <TabsContent value="books">
          <BooksTab periods={periods} state={state} onChange={change} books={books} readOnly={readOnly} rates={rates} hasDetail={!!detail} />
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
          />
        </TabsContent>
        <TabsContent value="rates">
          <RatesTab
            detail={detail}
            periods={periods}
            periodRates={rates}
            oneA={oneA}
            userName={session?.user?.name ?? ""}
            client={{ name: job.name, gstin: job.gstin, fy: fyText(job.financialYear) }}
            state={state}
            onChange={change}
            booksRates={booksRates}
            books={books}
            values={values}
            aato={job.prevYearAato ?? job.panTurnover ?? null}
            readOnly={readOnly}
            onRead={() => readJsons()}
            reading={reading}
          />
        </TabsContent>
        <TabsContent value="next">
          <NextYearTab job={job} detail={detail} state={state} onChange={change} readOnly={readOnly} />
        </TabsContent>
        <TabsContent value="differences">
          <DifferencesTab comparisons={cmp} periodNames={periods.map((p) => p.label)} />
        </TabsContent>
        <TabsContent value="gstr9">
          <div className="space-y-4">
            <FinalToggle state={state} onChange={change} readOnly={readOnly} userName={session?.user?.name ?? ""} problems={problems} />
            <PortalPdfs files={job.files} state={state} onChange={change} readOnly={readOnly} userName={session?.user?.name ?? ""} gstin={job.gstin} fy={fyLabel(job.financialYear)} />
            {job.year.missingPaid.length > 0 && !readOnly && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50/60 p-3 text-sm dark:bg-amber-950/20">
                <span>Tax paid (GSTR-3B 6.1) not read yet for {job.year.missingPaid.map(monthLabel).join(", ")}: table 9 is short.</span>
                <Button size="sm" variant="outline" disabled={readingPaid} onClick={() => readPaid(false)}>
                  {readingPaid && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />}
                  Read tax paid from the GSTR-3Bs
                </Button>
              </div>
            )}
            <TablesTab values={values} state={state} onChange={change} checks={checks} readOnly={readOnly} />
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
        <TabsContent value="working">
          <BaseWorkingTab sections={base} />
        </TabsContent>
        <TabsContent value="details">
          <DetailsTab key={`${job.id}-${job.bill?.id ?? ""}-${job.party?.hasPassword}`} job={job} users={lists.users} connectors={lists.connectors} onSaved={(j) => setJob({ ...j })} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
