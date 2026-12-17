"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import axios from "axios";
import { toast } from "sonner";
import { Check, Download, ExternalLink, Loader2, Trash2, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiError } from "@/components/compliance/types";
import { gstr9PartyTarget, useGstDownloads } from "@/components/compliance/gst-download-queue";
import type { PeriodResult } from "@/lib/gst-read/working";
import { ANNUAL_KINDS, FILE_KIND_LABELS, type Gstr9FileKind } from "@/lib/gstr9";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { cn } from "@/lib/utils";
import { HeadsTd, HeadsTh } from "./cells";
import { uploadGstr9File } from "./upload";
import { YearDownloads } from "./year-downloads";

// The year's returns, period by period (docs/GSTR9.md §6): which files are
// there, the main figures, and how to get what is missing. A regular
// client's files are its Compliance files; an outside party's are kept here.


export const periodName = (p: Pick<PeriodResult, "start" | "months" | "quarterly">, label: (m: string) => string) =>
  p.quarterly ? `${label(p.months[0])} – ${label(p.months[p.months.length - 1])}` : label(p.start);

export function ReturnsTab({ job, onChanged, label }: { job: Gstr9JobDetail; onChanged: () => void; label: (m: string) => string }) {
  const queue = useGstDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const annualInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [annualKind, setAnnualKind] = useState<Gstr9FileKind>("R9_SYSTEM_PDF");
  const party = !job.regular;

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

  const uploadReturns = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading("returns");
    let ok = 0;
    for (const file of Array.from(list)) {
      try {
        await uploadGstr9File(job.id, file);
        ok++;
      } catch (e) {
        toast.error(e instanceof Error && !axios.isAxiosError(e) ? e.message : `${file.name}: ${apiError(e, "couldn't be saved")}`);
      }
    }
    setUploading(null);
    if (ok) toast.success(`${ok} file${ok > 1 ? "s" : ""} saved`);
    onChanged();
  };

  const uploadAnnual = async (list: FileList | null) => {
    if (!list?.length) return;
    setUploading("annual");
    for (const file of Array.from(list)) {
      try {
        await uploadGstr9File(job.id, file, { kind: annualKind });
      } catch (e) {
        toast.error(e instanceof Error && !axios.isAxiosError(e) ? e.message : `${file.name}: ${apiError(e, "couldn't be saved")}`);
      }
    }
    setUploading(null);
    onChanged();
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
        {party ? (
          <>
            <Button variant="outline" onClick={() => fileInput.current?.click()} disabled={!!uploading}>
              {uploading === "returns" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
              Upload returns
            </Button>
            <input ref={fileInput} type="file" multiple hidden accept=".pdf,.json,.zip" onChange={(e) => (uploadReturns(e.target.files), (e.target.value = ""))} />
            <span className="text-xs text-muted-foreground">
              GSTR-1 JSON, GSTR-1 / 1A / 3B PDF and GSTR-2B JSON: each is read and placed in its month. A GSTR-1 JSON asked for on the portal takes about 20 minutes: collect it from the download bar.
            </span>
          </>
        ) : (
          <span className="text-xs text-muted-foreground">
            A regular client&apos;s returns are its Compliance files (nothing is saved twice).{" "}
            <Link href={`/dashboard/clients/${job.clientId}`} className="inline-flex items-center gap-0.5 text-sky-700 hover:underline dark:text-sky-400">
              Open the client <ExternalLink className="h-3 w-3" />
            </Link>
          </span>
        )}
      </div>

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
                  <HeadsTd key={g.key} h={p.rows[g.key] ?? null} taxable={g.taxable} />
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
          The portal&apos;s system-computed GSTR-9, table 8A, last year&apos;s filed GSTR-9 / 9C and anything else. Download them from the portal above, or upload them here.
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
