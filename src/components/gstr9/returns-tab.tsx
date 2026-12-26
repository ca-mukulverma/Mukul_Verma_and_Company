"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import axios from "axios";
import { toast } from "sonner";
import { Check, Download, ExternalLink, Loader2, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiError } from "@/components/compliance/types";
import { gstr9PartyTarget, useGstDownloads } from "@/components/compliance/gst-download-queue";
import type { PeriodResult } from "@/lib/gst-read/working";
import { ANNUAL_KINDS, FILE_KIND_LABELS, isMonthlyKind, type Gstr9FileKind } from "@/lib/gstr9";
import type { ClientRef } from "@/components/compliance/return-save";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { cn } from "@/lib/utils";
import { BillsDialog } from "./bills";
import { HeadsTd, HeadsTh } from "./cells";
import { uploadGstr9File } from "./upload";
import { identifyFiles, looksLikeMonthlyReturn, type Identified } from "./identify";
import { YearDownloads } from "./year-downloads";

// The year's returns, period by period (docs/GSTR9.md §6): which files are
// there, the main figures, and how to get what is missing. A regular
// client's files are its Compliance files; an outside party's are kept here.


export const periodName = (p: Pick<PeriodResult, "start" | "months" | "quarterly">, label: (m: string) => string) =>
  p.quarterly ? `${label(p.months[0])} – ${label(p.months[p.months.length - 1])}` : label(p.start);

export function ReturnsTab({ job, onChanged, label, builtAt }: { builtAt: string | null; job: Gstr9JobDetail; onChanged: () => void; label: (m: string) => string }) {
  const queue = useGstDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const annualInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [annualKind, setAnnualKind] = useState<Gstr9FileKind>("R9_SYSTEM_PDF");
  const party = !job.regular;
  // The period whose sales figure is clicked: its bills are shown
  const [billsOf, setBillsOf] = useState<{ p: PeriodResult; g3: boolean } | null>(null);
  const billPeriods = useMemo(() => (billsOf ? [billsOf.p] : null), [billsOf]);

  // Every missing file, an outside party's too: its GSTR-1 JSON is asked for
  // on the portal and collected later from the download bar, with its login
  const missing = job.periods.flatMap((p) => p.files.filter((f) => f.state === "missing").map((f) => ({ kind: f.kind, month: f.month })));
  const jsons = missing.filter((f) => f.kind === "GSTR1_JSON").length;

  const download = async () => {
    if (!queue) return;
    if (party && !job.party?.hasPassword) {
      toast.info("Save the party's GST username and password (Details) first, or log in by hand when the portal opens");
    }
    const files = missing.length ? missing : [];
    await queue.enqueue({
      clientId: party ? `gstr9-${job.partyId}` : job.clientId!,
      clientName: job.name,
      gstin: job.gstin,
      files,
      ...(party && job.partyId && { target: gstr9PartyTarget({ jobId: job.id, partyId: job.partyId }) }),
    });
  };

  // Any files: each is read for what it is, checked against this GSTR-9's
  // GSTIN and year, and kept where it is read from (a client's monthly
  // returns: its Compliance documents; the rest: this GSTR-9)
  type Report = { name: string; ok: boolean; message: string };
  const [report, setReport] = useState<Report[]>([]);

  // Files identified as returns of this GSTR-9: saved where they are read from
  const place = async (good: Extract<Identified, { ok: true }>[], out: Report[]) => {
    const toCompliance = good.filter((f) => !party && isMonthlyKind(f.kind));
    for (const f of good.filter((x) => !toCompliance.includes(x))) {
      try {
        const r = await uploadGstr9File(job.id, f.file, isMonthlyKind(f.kind) ? undefined : { kind: f.kind });
        out.push({ name: f.file.name, ok: true, message: `${f.what}${r.duplicate ? ": already saved" : ": saved"}` });
      } catch (e) {
        out.push({ name: f.file.name, ok: false, message: e instanceof Error && !axios.isAxiosError(e) ? e.message : `${f.what}: ${apiError(e, "couldn't be saved")}` });
      }
    }
    if (!toCompliance.length) return;
    if (!queue) {
      for (const f of toCompliance) out.push({ name: f.file.name, ok: false, message: `${f.what}: upload it from the client's page (Compliance → Upload documents)` });
      return;
    }
    try {
      const { data: refs } = await axios.get<ClientRef[]>(`/api/gstr9/jobs/${job.id}/party`);
      const saved = await queue.saveClientFiles(refs, toCompliance.map((f) => f.file));
      saved.forEach((x, i) => {
        const what = toCompliance[i]?.what ?? x.name;
        out.push({ name: x.name, ok: x.ok, message: x.ok ? `${what}: saved to the client's Compliance documents${x.message ? ` (${x.message})` : ""}` : `${what}: ${x.message ?? "not saved"}` });
      });
    } catch (e) {
      for (const f of toCompliance) out.push({ name: f.file.name, ok: false, message: `${f.what}: ${apiError(e, "couldn't be saved")}` });
    }
  };

  const finish = (out: Report[]) => {
    setUploading(null);
    setReport(out);
    const ok = out.filter((x) => x.ok).length;
    if (ok) toast.success(`${ok} file${ok > 1 ? "s" : ""} saved`);
    if (out.length > ok) toast.error(`${out.length - ok} file${out.length - ok > 1 ? "s" : ""} not saved: see the list under the buttons`);
    onChanged();
  };

  const uploadAny = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading("returns");
    setReport([]);
    const out: Report[] = [];
    try {
      const found = await identifyFiles(Array.from(list), { gstin: job.gstin, financialYear: job.financialYear });
      for (const f of found) if (!f.ok) out.push({ name: f.file.name, ok: false, message: f.why });
      await place(found.filter((f): f is Extract<Identified, { ok: true }> => f.ok), out);
    } finally {
      finish(out);
    }
  };

  // Files for the year, with the kind chosen. Each is read first: a monthly
  // return (a GSTR-1A PDF, say) is placed as "Upload files" places it, never
  // kept here as a year file it would not be read from; a year file the app
  // recognises keeps its own kind when "Other file" was chosen
  const uploadAnnual = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading("annual");
    setReport([]);
    const out: Report[] = [];
    try {
      for (const file of Array.from(list)) {
        // A ZIP is read file by file
        const parts = await identifyFiles([file], { gstin: job.gstin, financialYear: job.financialYear });
        const returns = parts.filter((f): f is Extract<Identified, { ok: true }> => f.ok && isMonthlyKind(f.kind));
        const refused = parts.filter((f) => !f.ok && f.returnFile);
        await place(returns, out);
        for (const f of refused) if (!f.ok) out.push({ name: f.file.name, ok: false, message: `${f.why}. A monthly return is read under its own kind, never as a file for the year` });
        // Every file in it a monthly return: nothing kept as a year file
        if (returns.length + refused.length === parts.length) continue;
        const own = parts.length === 1 && parts[0].ok ? parts[0] : null;
        const kind = annualKind === "OTHER" && own ? own.kind : annualKind;
        try {
          const r = await uploadGstr9File(job.id, file, { kind });
          out.push({ name: file.name, ok: true, message: `${FILE_KIND_LABELS[kind]}${r.duplicate ? ": already saved" : ": saved"}` });
        } catch (e) {
          out.push({ name: file.name, ok: false, message: e instanceof Error && !axios.isAxiosError(e) ? e.message : `${file.name}: ${apiError(e, "couldn't be saved")}` });
        }
      }
    } finally {
      finish(out);
    }
  };

  const remove = async (id: string, name: string) => {
    if (!confirm(`Remove ${name}?`)) return;
    try {
      await axios.delete(`/api/gstr9/files/${id}`);
      onChanged();
    } catch (e) {
      toast.error(apiError(e, "Could not remove the file"));
    }
  };

  const fileLink = (docId: string) => (party ? `/api/gstr9/files/${docId}` : `/api/compliance/documents/${docId}`);
  const GROUPS: { key: keyof PeriodResult["rows"]; label: string; taxable: boolean }[] = [
    { key: "net_after_1a", label: "Sales GSTR-1 + 1A (net)", taxable: true },
    { key: "g3_sales", label: "Sales GSTR-3B", taxable: true },
    { key: "itc_net", label: "Net ITC GSTR-3B", taxable: false },
    { key: "itc_2b", label: "ITC GSTR-2B", taxable: false },
  ];

  return (
    <div className="space-y-4">
      <BillsDialog of={{ jobId: job.id, builtAt }} periods={billPeriods} title={billsOf ? `Sales of ${periodName(billsOf.p, label)}${billsOf.g3 ? ". GSTR-3B is filed in totals, without bills: these are the bills of GSTR-1 and GSTR-1A" : ""}` : ""} onClose={() => setBillsOf(null)} />
      <div className="flex flex-wrap items-center gap-2">
        {queue && (
          <Button onClick={download} variant="default">
            <Download className="mr-1 h-4 w-4" />
            {!missing.length
              ? "Open the GST portal"
              : jsons === missing.length
                ? `Ask the GST portal for ${jsons} GSTR-1 JSON`
                : `Download ${missing.length} missing file${missing.length > 1 ? "s" : ""} from the GST portal`}
          </Button>
        )}
        <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={!!uploading}>
          {uploading === "returns" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
          Upload files
        </Button>
        <input ref={fileInput} type="file" multiple hidden accept=".pdf,.json,.zip,.xlsx" onChange={(e) => (uploadAny(e.target.files), (e.target.value = ""))} />
        {party ? (
          <span className="text-xs text-muted-foreground">
            Any return files, several at once, ZIPs too: GSTR-1 / IFF / 1A JSON or PDF, GSTR-3B PDF, GSTR-2B JSON, the GSTR-9 PDFs and Table 8A. Each is read for its GSTIN and month, and placed. A GSTR-1 JSON asked for on the portal takes about 20 minutes: collect it from the download bar.
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">
            Any return files, several at once, ZIPs too: each is read for its GSTIN and month. A regular client&apos;s monthly returns are saved to its Compliance files (nothing is saved twice); the GSTR-9 PDFs and Table 8A here.{" "}
            <Link href={`/dashboard/clients/${job.clientId}`} className="inline-flex items-center gap-0.5 text-sky-700 hover:underline dark:text-sky-400">
              Open the client <ExternalLink className="h-3 w-3" />
            </Link>
          </span>
        )}
      </div>

      {report.length > 0 && (
        <div className="rounded-md border p-2 text-xs">
          <div className="mb-1 flex items-center justify-between">
            <span className="font-medium">Files uploaded</span>
            <Button size="icon" variant="ghost" className="h-6 w-6" onClick={() => setReport([])} aria-label="Close">
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <ul className="space-y-0.5">
            {report.map((r, i) => (
              <li key={i} className="flex items-start gap-1.5">
                {r.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" /> : <X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />}
                <span>
                  <span className="font-medium">{r.name}</span> · {r.message.startsWith(`${r.name}: `) ? r.message.slice(r.name.length + 2) : r.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b bg-muted/50 text-muted-foreground">
              <th rowSpan={2} className="px-2 py-1 text-left font-medium">
                Period
              </th>
              <th rowSpan={2} className="px-2 py-1 text-left font-medium">
                Files
              </th>
              {GROUPS.map((g) => (
                <th key={g.key} colSpan={g.taxable ? 4 : 3} className="border-l px-2 py-1 text-center font-medium">
                  {g.label}
                </th>
              ))}
            </tr>
            <tr className="border-b bg-muted/50 text-muted-foreground">
              {GROUPS.map((g) => (
                <HeadsTh key={g.key} taxable={g.taxable} />
              ))}
            </tr>
          </thead>
          <tbody>
            {job.periods.map((p) => (
              <tr key={p.start} className={cn("border-b align-top", p.hasDifference && "bg-amber-50/50 dark:bg-amber-950/20")}>
                <td className="whitespace-nowrap px-2 py-1 font-medium">{periodName(p, label)}</td>
                <td className="px-2 py-1">
                  <div className="flex flex-wrap gap-1">
                    {p.files.map((f) => (
                      <span
                        key={`${f.kind}-${f.month}`}
                        className={cn(
                          "inline-flex items-center gap-0.5 rounded border px-1 py-0.5",
                          f.state === "ok" ? "border-emerald-300 text-emerald-800 dark:text-emerald-300" : f.state === "missing" ? "border-red-300 text-red-700 dark:text-red-400" : "border-dashed text-muted-foreground"
                        )}
                        title={f.state === "optional" ? "Only if filed" : undefined}
                      >
                        {f.state === "ok" ? <Check className="h-3 w-3" /> : f.state === "missing" ? <X className="h-3 w-3" /> : null}
                        {f.docId ? (
                          <a href={fileLink(f.docId)} target="_blank" rel="noreferrer" className="hover:underline">
                            {f.label}
                          </a>
                        ) : (
                          f.label
                        )}
                      </span>
                    ))}
                  </div>
                  {p.issues.length > 0 && (
                    <ul className="mt-1 space-y-0.5 text-[11px] text-amber-800 dark:text-amber-300">
                      {p.issues.slice(0, 4).map((i, n) => (
                        <li key={n}>{i.text}</li>
                      ))}
                    </ul>
                  )}
                </td>
                {GROUPS.map((g) => (
                  <HeadsTd key={g.key} h={p.rows[g.key] ?? null} taxable={g.taxable} onClick={g.key === "net_after_1a" || g.key === "g3_sales" ? () => setBillsOf({ p, g3: g.key === "g3_sales" }) : undefined} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <YearDownloads job={job} onChanged={onChanged} />

      <div className="space-y-2 rounded-md border p-3">
        <div className="text-sm font-semibold">Files for the year</div>
        <p className="text-xs text-muted-foreground">
          The portal&apos;s system-computed GSTR-9, table 8A, last year&apos;s filed GSTR-9 / 9C and anything else. Download them from the portal above, or upload them here. A monthly return (GSTR-1, 1A, 3B, 2B) uploaded here is read and placed as Upload files places it.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={annualKind} onValueChange={(v) => setAnnualKind(v as Gstr9FileKind)}>
            <SelectTrigger className="w-72">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ANNUAL_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {FILE_KIND_LABELS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" onClick={() => annualInput.current?.click()} disabled={!!uploading}>
            {uploading === "annual" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
            Upload
          </Button>
          <input ref={annualInput} type="file" multiple hidden onChange={(e) => (uploadAnnual(e.target.files), (e.target.value = ""))} />
        </div>
        {job.files.length > 0 && (
          <ul className="divide-y text-xs">
            {job.files.map((f) => (
              <li key={f.id} className="flex items-center gap-2 py-1">
                <span className="w-56 shrink-0 text-muted-foreground">
                  {FILE_KIND_LABELS[f.kind] ?? f.kind}
                  {f.month ? ` · ${label(f.month)}` : ""}
                </span>
                <a href={`/api/gstr9/files/${f.id}`} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate hover:underline">
                  {f.fileName}
                </a>
                {/* Saved as a year file before monthly returns were refused here: never read */}
                {f.kind === "OTHER" && looksLikeMonthlyReturn(f.fileName) && (
                  <span className="text-amber-700 dark:text-amber-400">Not read: a monthly return. Remove it and upload it with Upload files</span>
                )}
                <span className="text-muted-foreground">{f.uploadedBy ?? ""}</span>
                {!job.bill && (
                  <button onClick={() => remove(f.id, f.fileName)} className="text-muted-foreground hover:text-red-600" title="Remove">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
