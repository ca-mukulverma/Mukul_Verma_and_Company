"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, FolderSearch, Upload, XCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { FileEntry, FileRead, RegisterRow } from "@/lib/audit/report";
import { call, day, uploadFile, when } from "./api";
import type { Overview } from "./overview";
import { Hint, ShareBar } from "./ui";

interface FilesData { files: FileEntry[]; reads: Record<string, FileRead>; register: RegisterRow[]; auditFrom: string; sharedFolder: string | null }

const monthName = (ym: string) => new Date(ym + "-01T00:00:00").toLocaleDateString("en-IN", { month: "short", year: "numeric" });
const source = (f: FileEntry) => (f.from.startsWith("agent:") ? `Documents folder (PC ${f.from.slice(6)})` : f.from === "Compliance" ? "Compliance" : `Uploaded by ${f.from}`);
const where = (f: FileEntry) => (f.from.startsWith("agent:") ? (f.folder ? f.folder.replace(/\//g, " › ") : "(top of the folder)") : "–");
const readText = (f: FileEntry, r?: FileRead) => (r ? r.note : f.from === "Compliance" ? "Kept in Compliance" : "Not read by the checks yet (read at the next run of its month)");

// Files for the checks: from the agent's documents folder at the client's office, or uploaded here (GSTR-2B JSON that
// MVC downloads, a statement the staff got by email ...). The month and bank are guessed; correct them here.
// The register at the top shows, month by month from the audit start, what came in from the folder and what is still
// to be kept there, so the client's staff can be followed up.
export function FilesTab({ code, o }: { code: string; o: Overview }) {
  const [data, setData] = useState<FilesData | null>(null);
  const [kind, setKind] = useState(o.fileKinds[0]?.id ?? "other");
  const [month, setMonth] = useState(o.month);
  const [bank, setBank] = useState(o.banks[0] ?? "");
  const [busy, setBusy] = useState(false);
  const [older, setOlder] = useState(false);
  const [onlyMissing, setOnlyMissing] = useState(false);
  const load = useCallback(() => {
    call<FilesData>(code, "files").then((d) => d && setData({ ...d, files: (d.files ?? []).sort((a, b) => b.at.localeCompare(a.at)) }));
  }, [code]);
  useEffect(load, [load]);

  const since = data?.auditFrom ?? "2026-04-01";
  const files = useMemo(() => (data?.files ?? []).filter((f) => older || f.month >= since.slice(0, 7)), [data, older, since]);
  const hiddenOld = (data?.files.length ?? 0) - files.length;
  const register = useMemo(() => (data?.register ?? []).filter((r) => !onlyMissing || r.needed), [data, onlyMissing]);
  const needed = (data?.register ?? []).filter((r) => r.needed);
  const fromFolder = (data?.files ?? []).filter((f) => f.from.startsWith("agent:"));
  const lastIn = fromFolder[0]?.at;
  const notRead = files.filter((f) => data?.reads[f.key] && !data.reads[f.key].ok);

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
    if (r) { setData((cur) => (cur ? { ...cur, files: cur.files.map((x) => (x.key === f.key ? r.file : x)) } : cur)); load(); }
  }
  async function open(f: FileEntry) {
    const r = await call<{ url: string }>(code, "view", "GET", undefined, { key: f.key, download: "1" });
    if (r) window.open(r.url, "_blank");
  }

  const registerDoc = () => ({
    title: "Documents register",
    subtitle: `${o.settings.name} · from ${day(since)} · as on ${day(new Date().toISOString())}`,
    sections: [{
      head: ["Month", "Document", "Status", "Files received", "Received on"],
      rows: register.map((r) => [r.month, r.document, r.files.length ? "Received" : r.needed ? "NOT RECEIVED" : "–", r.files.map((f) => f.name).join(", "), r.files.map((f) => day(f.at)).join(", ")]),
    }],
  });
  const neededDoc = () => ({
    title: "Documents still to be kept in the folder",
    subtitle: `${o.settings.name} · from ${day(since)}${data?.sharedFolder ? ` · folder ${data.sharedFolder}` : ""}`,
    intro: ["Please keep these documents in the shared audit folder (each in its own sub-folder) so the internal audit can check them."],
    sections: [{ head: ["#", "Month", "Document"], rows: needed.map((r, i) => [i + 1, r.month, r.document]) }],
  });
  const readDoc = () => ({
    title: "Documents read from the folder",
    subtitle: `${o.settings.name}${data?.sharedFolder ? ` · ${data.sharedFolder}` : ""}`,
    sections: [{
      head: ["Received on", "File", "Sub-folder", "Document", "Month", "Bank", "From", "What the checks read"],
      rows: files.map((f) => [f.at.slice(0, 10), f.name, where(f), o.fileKinds.find((k) => k.id === f.kind)?.name ?? f.kind, f.month, f.bank ?? "", source(f), readText(f, data?.reads[f.key])]),
    }],
  });

  return (
    <div className="space-y-4">
      {o.missing.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          <span>Still needed for {o.month}: {o.missing.join(", ")}</span>
          <ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} only={["mail", "wa"]} size="xs" what="Files still needed" doc={() => ({ title: "Documents still needed", subtitle: `${o.settings.name} · ${o.month}`, sections: [{ head: ["#", "Document"], rows: o.missing.map((m, i) => [i + 1, m]) }] })} />
        </div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base"><FolderSearch className="h-5 w-5" />Documents register: what came from the folder, month by month</CardTitle>
          <Hint>
            From the audit start ({day(since)}) to this month: each document the client&apos;s staff should keep in the folder
            {data?.sharedFolder ? <> <span className="font-mono">{data.sharedFolder}</span></> : " (not set yet: Client Setup)"}, with the files the agent
            read for it. <b>Not received</b> ones are for the follow-up: send the list to the client&apos;s staff.
            {lastIn ? <> Last file from the folder: {when(lastIn)}.</> : " No file has come from the folder yet."}
          </Hint>
        </CardHeader>
        <CardContent className="space-y-3">
          {!data ? <Skeleton className="h-32" /> : (
            <>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant={needed.length ? "destructive" : "secondary"}>{needed.length} not received</Badge>
                <Badge variant="secondary">{(data.register ?? []).filter((r) => r.files.length).length} received</Badge>
                <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />Only not received</label>
                <div className="ml-auto flex flex-wrap gap-2">
                  {needed.length > 0 && <ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} size="xs" what="Documents still needed" doc={neededDoc} />}
                  <ShareBar code={code} contacts={o.settings.contacts} canSend={false} only={["xlsx", "pdf"]} size="xs" doc={registerDoc} />
                </div>
              </div>
              <div className="max-h-[28rem] overflow-auto rounded border">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-muted text-left text-xs"><tr><th className="p-2">Month</th><th className="p-2">Document</th><th className="p-2">Files read from the folder / uploaded</th></tr></thead>
                  <tbody>
                    {register.map((r, i) => (
                      <tr key={`${r.month}|${r.document}|${i}`} className={`border-t ${r.needed ? "bg-red-50 dark:bg-red-950/20" : ""}`}>
                        <td className="whitespace-nowrap p-2 align-top">{monthName(r.month)}</td>
                        <td className="p-2 align-top">{r.document}{r.optional && <span className="text-xs text-muted-foreground"> (optional)</span>}</td>
                        <td className="p-2 align-top">
                          {r.files.length ? r.files.map((f) => {
                            const rd = data.reads[f.key];
                            return (
                              <div key={f.key} className="flex items-start gap-1">
                                {rd && !rd.ok ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" /> : <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />}
                                <span>{f.name} <span className="text-xs text-muted-foreground">· {day(f.at)} · {source(f)}{rd ? ` · ${rd.note}` : ""}</span></span>
                              </div>
                            );
                          }) : r.needed ? <span className="font-medium text-destructive">Not received</span> : <span className="text-muted-foreground">–</span>}
                        </td>
                      </tr>
                    ))}
                    {!register.length && <tr><td colSpan={3} className="p-3 text-muted-foreground">{onlyMissing ? "Everything due has been received." : "Nothing yet."}</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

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

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Every file read ({files.length})</CardTitle>
          <Hint>
            Each file with the sub-folder it was found in, where it came from and what the checks made of it (bills, statement
            lines … or why it could not be read).{notRead.length ? <> <b className="text-destructive">{notRead.length} could not be read</b>: ask for it again in Excel.</> : null}
          </Hint>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            {hiddenOld > 0 || older ? (
              <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={older} onChange={(e) => setOlder(e.target.checked)} />Show files of months before the audit start ({hiddenOld || "shown"})</label>
            ) : null}
            <div className="ml-auto"><ShareBar code={code} contacts={o.settings.contacts} canSend={o.who.role !== "viewer"} size="xs" what="Documents read from the folder" doc={readDoc} /></div>
          </div>
          {!data ? <Skeleton className="h-32" /> : !files.length ? <p className="text-sm text-muted-foreground">No files yet.</p> : files.map((f) => {
            const rd = data.reads[f.key];
            return (
              <div key={f.key} className="rounded border p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <button className="min-w-0 flex-1 truncate text-left font-medium underline-offset-2 hover:underline" onClick={() => open(f)}>{f.name}</button>
                  <select className="rounded border bg-background px-1 py-1 text-xs" value={f.kind} disabled={o.who.role === "viewer"} onChange={(e) => change(f, { kind: e.target.value })}>{o.fileKinds.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}</select>
                  <input type="month" className="rounded border bg-background px-1 py-0.5 text-xs" value={f.month ?? ""} disabled={o.who.role === "viewer"} onChange={(e) => e.target.value && change(f, { month: e.target.value })} />
                  {(f.kind === "bank" || f.kind === "brs") && (
                    <select className="rounded border bg-background px-1 py-1 text-xs" value={f.bank ?? ""} disabled={o.who.role === "viewer"} onChange={(e) => change(f, { bank: e.target.value || null })}>
                      <option value="">Which bank?</option>{o.banks.map((b) => <option key={b}>{b}</option>)}
                    </select>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {source(f)}{f.from.startsWith("agent:") ? <> · sub-folder <span className="font-mono">{where(f)}</span></> : null} · received {when(f.at)}{f.modified ? ` · saved by the client ${when(f.modified)}` : ""}
                </p>
                <p className={`text-xs ${rd && !rd.ok ? "font-medium text-destructive" : "text-muted-foreground"}`}>{readText(f, rd)}{rd ? ` (${when(rd.at)})` : ""}</p>
                {f.copies?.length ? <p className="text-xs text-muted-foreground">Same file also found as: {f.copies.map((c) => `${c.folder ? c.folder.replace(/\//g, " › ") + " › " : ""}${c.name}`).join("; ")}</p> : null}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
