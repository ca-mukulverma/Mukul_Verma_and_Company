"use client";

import axios from "axios";
import type { GstRead } from "@/lib/gst-read/types";
import { nameWithGstin } from "@/lib/gst-read/ims";
import type { ReturnFileRow } from "@/lib/gstr9-server";

// The year's return files (GSTR-1 / 1A / 3B PDFs and JSONs, GSTR-2B JSONs)
// read in the browser and their figures kept on the file (docs/GSTR9.md
// §6.7): each file not read yet, or read before tax paid (6.1) was read, or
// every one (Read everything). A regular client's files go through the
// client's documents as on the GST working; an outside party's are kept on
// the job.

export interface ReadFilesResult {
  read: number;
  problems: string[];
}

export async function readReturnFiles(job: { id: string; regular: boolean; clientId?: string | null }, files: ReturnFileRow[], onProgress?: (text: string) => void): Promise<ReadFilesResult> {
  const { readGstBytes } = await import("@/components/compliance/gst-file");
  const client = !!job.clientId;
  const problems: string[] = [];
  const party: { fileId: string; gst: GstRead }[] = [];
  let read = 0;
  for (const [n, f] of files.entries()) {
    onProgress?.(`Reading return ${n + 1} of ${files.length}: ${f.fileName}`);
    try {
      const res = await fetch(client ? `/api/compliance/documents/${f.id}` : `/api/gstr9/files/${f.id}`);
      if (!res.ok) throw new Error("couldn't be downloaded");
      const gst = await readGstBytes(nameWithGstin(f.fileName, f.gstin), await res.arrayBuffer());
      if (!gst) {
        problems.push(`${f.fileName}: not a return the app reads`);
        continue;
      }
      if (client) {
        await axios.patch(`/api/compliance/documents/${f.id}`, { gst });
        read++;
      } else party.push({ fileId: f.id, gst });
    } catch (e) {
      const msg = axios.isAxiosError(e) ? (e.response?.data?.error ?? e.message) : e instanceof Error ? e.message : "couldn't be read";
      problems.push(`${f.fileName}: ${msg}`);
    }
  }
  for (let i = 0; i < party.length; i += 50) {
    const { data } = await axios.post(`/api/gstr9/jobs/${job.id}/reads`, { items: party.slice(i, i + 50) });
    read += data.saved;
    if (data.skipped) problems.push(`${data.skipped} file(s) are of another GSTIN: not used`);
  }
  if (client && read) await axios.post("/api/compliance/gst-working/file", { clientIds: [job.clientId] }).catch(() => undefined);
  return { read, problems };
}
