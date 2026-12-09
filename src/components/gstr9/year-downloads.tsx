"use client";

import { useState } from "react";
import axios from "axios";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useGstDownloads, type DownloadTarget } from "@/components/compliance/gst-download-queue";
import { apiError } from "@/components/compliance/types";
import type { PortalSaved } from "@/components/compliance/portal-files";
import type { YearPortalFile } from "@/lib/gst-read/working";
import { fyLabel, FILE_KIND_LABELS, type Gstr9FileKind } from "@/lib/gstr9";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { uploadGstr9File } from "./upload";

// The year's GSTR-9 files from the GST portal (docs/GSTR9.md §6.6), in the
// same login as the monthly returns: this year's system-computed GSTR-9 PDF
// and Table 8A file, and last year's GSTR-9 as filed (only if it was filed:
// the portal's box must say Filed, else "Not filed on the portal"). Each is
// kept on the job under its kind. Until the admin has taught the extension
// a file, it comes back as "Download by hand".

interface YearFile {
  portal: YearPortalFile;
  kind: Gstr9FileKind;
  // The financial year's March: what the extension picks the year by
  month: string;
  label: string;
}

export function yearFiles(fy: number): YearFile[] {
  return [
    { portal: "R9_SYSTEM_PDF", kind: "R9_SYSTEM_PDF", month: `${fy + 1}-03`, label: `System-computed GSTR-9, FY ${fyLabel(fy)}` },
    { portal: "R9_TABLE_8A", kind: "TABLE_8A", month: `${fy + 1}-03`, label: `Table 8A file, FY ${fyLabel(fy)}` },
    { portal: "R9_FILED_PDF", kind: "PREV_R9_PDF", month: `${fy}-03`, label: `Last year's filed GSTR-9, FY ${fyLabel(fy - 1)} (only if filed)` },
  ];
}

export function YearDownloads({ job, onChanged }: { job: Gstr9JobDetail; onChanged: () => void }) {
  const queue = useGstDownloads();
  const files = yearFiles(job.financialYear);
  const have = (kind: Gstr9FileKind) => job.files.find((f) => f.kind === kind);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(files.filter((f) => !have(f.kind)).map((f) => f.portal)));
  if (!queue || job.bill) return null;
  const party = !job.regular;

  const save = async (fetched: File[], asked: { kind: string; month: string }): Promise<PortalSaved[]> => {
    const f = files.find((x) => x.portal === asked.kind && x.month === asked.month);
    const out: PortalSaved[] = [];
    for (const file of fetched) {
      try {
        const r = await uploadGstr9File(job.id, file, { kind: f?.kind ?? "OTHER" });
        out.push({ name: file.name, ok: true, message: r.duplicate ? "Already saved" : FILE_KIND_LABELS[r.kind] });
      } catch (e) {
        out.push({ name: file.name, ok: false, message: e instanceof Error && !axios.isAxiosError(e) ? e.message : apiError(e, "Couldn't save it") });
      }
    }
    onChanged();
    return out;
  };

  const start = () => {
    const chosen = files.filter((f) => ticked.has(f.portal));
    if (!chosen.length) return;
    const target: DownloadTarget = { key: `gstr9-year-${job.id}`, save, ...(party && { loginUrl: `/api/gstr9/parties/${job.partyId}/login` }) };
    queue.enqueue({
      clientId: party ? `gstr9-${job.partyId}` : job.clientId!,
      clientName: job.name,
      gstin: job.gstin,
      files: chosen.map((f) => ({ kind: f.portal, month: f.month })),
      target,
    });
  };

  return (
    <div className="space-y-2 rounded-md border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold">From the GST portal: the year&apos;s GSTR-9 files</div>
        <Button size="sm" onClick={start} disabled={!ticked.size}>
          <Download className="mr-1 h-4 w-4" /> Download {ticked.size || ""} from the GST portal
        </Button>
      </div>
      <ul className="space-y-1">
        {files.map((f) => {
          const saved = have(f.kind);
          return (
            <li key={f.portal} className="flex items-center gap-2 text-xs">
              <Checkbox
                checked={ticked.has(f.portal)}
                onCheckedChange={(on) =>
                  setTicked((t) => {
                    const next = new Set(t);
                    if (on) next.add(f.portal);
                    else next.delete(f.portal);
                    return next;
                  })
                }
              />
              <span className="flex-1">{f.label}</span>
              <span className={saved ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>{saved ? `Saved ${new Date(saved.createdAt).toLocaleDateString("en-IN")}` : "Not saved"}</span>
            </li>
          );
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        Fetched in one portal login and kept here by kind; a newer copy is kept alongside. Last year&apos;s GSTR-9 comes only if the portal shows it filed. A file the extension isn&apos;t taught yet shows &quot;Download by hand&quot;: upload it below.
      </p>
    </div>
  );
}
