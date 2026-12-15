"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { FileEntry } from "@/lib/audit/report";
import { call, uploadFile, when } from "./api";
import type { Overview } from "./overview";

// Files for the checks: from the agent's drop folder at the client's office, or uploaded here (GSTR-2B JSON that MVC
// downloads, a statement the staff got by email ...). The month and bank are guessed; correct them here.
export function FilesTab({ code, o }: { code: string; o: Overview }) {
  const [files, setFiles] = useState<FileEntry[] | null>(null);
  const [kind, setKind] = useState(o.fileKinds[0]?.id ?? "other");
  const [month, setMonth] = useState(o.month);
  const [bank, setBank] = useState(o.banks[0] ?? "");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { call<{ files: FileEntry[] }>(code, "files").then((d) => setFiles((d?.files ?? []).sort((a, b) => b.at.localeCompare(a.at)))); }, [code]);
  useEffect(load, [load]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    let n = 0;
    for (const f of Array.from(list)) if (await uploadFile(code, f, kind, { month, bank: kind === "bank" || kind === "brs" ? bank : undefined })) n++;
    setBusy(false);
    if (n) toast.success(`${n} file(s) added`);
    load();
  }
  async function change(f: FileEntry, p: { month?: string; kind?: string; bank?: string | null }) {
    const r = await call<{ file: FileEntry }>(code, "files", "PATCH", { key: f.key, ...p });
    if (r) setFiles((cur) => cur?.map((x) => (x.key === f.key ? r.file : x)) ?? null);
  }
  async function open(f: FileEntry) {
    const r = await call<{ url: string }>(code, "view", "GET", undefined, { key: f.key, download: "1" });
    if (r) window.open(r.url, "_blank");
  }

  return (
    <div className="space-y-4">
      {o.missing.length > 0 && <p className="text-sm text-amber-600">Still needed for {o.month}: {o.missing.join(", ")}</p>}
      {o.who.role !== "viewer" && (
        <Card>
          <CardHeader><CardTitle className="text-base">Add files</CardTitle></CardHeader>
          <CardContent className="flex flex-wrap items-end gap-2">
            <select className="rounded border bg-background px-2 py-2 text-sm" value={kind} onChange={(e) => setKind(e.target.value)}>{o.fileKinds.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
            <Input type="month" className="w-auto" value={month} onChange={(e) => setMonth(e.target.value)} />
            {(kind === "bank" || kind === "brs") && <select className="rounded border bg-background px-2 py-2 text-sm" value={bank} onChange={(e) => setBank(e.target.value)}>{o.banks.map((b) => <option key={b}>{b}</option>)}</select>}
            <label className="inline-flex">
              <Button asChild disabled={busy}><span><Upload className="mr-2 h-4 w-4" />{busy ? "Uploading…" : "Choose files"}</span></Button>
              <input type="file" multiple className="hidden" accept=".xlsx,.csv,.json,.pdf,.jpg,.jpeg,.png" onChange={(e) => upload(e.target.files)} />
            </label>
            <p className="w-full text-xs text-muted-foreground">Excel (.xlsx) and CSV are read by the checks; old .xls must be saved as .xlsx first. The agent also brings files put in the drop folder at the client&apos;s office.</p>
          </CardContent>
        </Card>
      )}
      {!files ? <Skeleton className="h-32" /> : !files.length ? <p className="text-sm text-muted-foreground">No files yet.</p> : (
        <div className="space-y-2">
          {files.map((f) => (
            <Card key={f.key}>
              <CardContent className="flex flex-wrap items-center gap-2 p-3 text-sm">
                <button className="min-w-0 flex-1 truncate text-left font-medium underline-offset-2 hover:underline" onClick={() => open(f)}>{f.name}</button>
                <select className="rounded border bg-background px-1 py-1 text-xs" value={f.kind} disabled={o.who.role === "viewer"} onChange={(e) => change(f, { kind: e.target.value })}>{o.fileKinds.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
                <input type="month" className="rounded border bg-background px-1 py-0.5 text-xs" value={f.month ?? ""} disabled={o.who.role === "viewer"} onChange={(e) => e.target.value && change(f, { month: e.target.value })} />
                {(f.kind === "bank" || f.kind === "brs") && (
                  <select className="rounded border bg-background px-1 py-1 text-xs" value={f.bank ?? ""} disabled={o.who.role === "viewer"} onChange={(e) => change(f, { bank: e.target.value || null })}>
                    <option value="">Which bank?</option>{o.banks.map((b) => <option key={b}>{b}</option>)}
                  </select>
                )}
                <span className="w-full text-xs text-muted-foreground">{f.from} · {when(f.at)}</span>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
