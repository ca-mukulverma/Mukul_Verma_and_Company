"use client";

import { Lock, Unlock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { fyStart, readGstr9Pdf } from "@/lib/gst-read/gstr9";
import { COL_LABELS, toValues, type Col, type PortalRead, type Table8aSaved, type Values, type WorkingState } from "@/lib/gstr9-working";
import { TABLE8A_PART_LABELS, TABLE8A_PARTS, type SheetCells } from "@/lib/gst-read/table8a";
import type { Gstr9FileKind } from "@/lib/gstr9";
import { portalTone, worst } from "@/lib/gstr9-tone";
import { cn } from "@/lib/utils";
import { AmountInput, money, toneClass, toneTitle } from "./cells";

// The portal's GSTR-9 PDFs (docs/GSTR9.md §8, §13.1): this year's
// system-computed summary (6A, 8A, 9 and the rest as the portal fills them)
// and last year's filed GSTR-9 (its tables 10–13 are last year's items in
// this year's returns). Read in the browser; what can't be read is typed.

export type FileRow = { id: string; kind: Gstr9FileKind; fileName: string; createdAt: string };

async function readPdf(fileId: string) {
  const res = await fetch(`/api/gstr9/files/${fileId}`);
  if (!res.ok) throw new Error("The PDF couldn't be opened");
  const { pdfLines } = await import("@/components/compliance/gst-file");
  return readGstr9Pdf(await pdfLines(await res.arrayBuffer(), 40));
}

// The portal's Table 8A file (an Excel, in a ZIP as downloaded), read in
// the browser: its sheets' cells
async function readTable8aFile(fileId: string, fileName: string) {
  const res = await fetch(`/api/gstr9/files/${fileId}`);
  if (!res.ok) throw new Error("The file couldn't be opened");
  let bytes = await res.arrayBuffer();
  if (/\.zip$/i.test(fileName) || new Uint8Array(bytes.slice(0, 2)).join() === "80,75") {
    const JSZip = (await import("jszip")).default;
    const zip = await JSZip.loadAsync(bytes);
    const inner = Object.values(zip.files).filter((f) => !f.dir && /\.xlsx$/i.test(f.name));
    if (inner.length === 1) bytes = await inner[0].async("arraybuffer");
    else if (inner.length > 1) throw new Error("The ZIP has more than one Excel: upload the Table 8A Excel itself");
  }
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes);
  const sheets: SheetCells[] = wb.worksheets.map((ws) => {
    const rows: unknown[][] = [];
    ws.eachRow({ includeEmpty: true }, (r, n) => {
      rows[n - 1] = (r.values as unknown[]).slice(1);
    });
    return { name: ws.name, rows: Array.from(rows, (r) => r ?? []) };
  });
  const { isTable8a, readTable8a } = await import("@/lib/gst-read/table8a");
  if (!isTable8a(sheets)) throw new Error("This is not the portal's Table 8A Excel (GSTR-9 → Table 8A → download)");
  return readTable8a(sheets);
}

// A portal GSTR-9 PDF read: this year's system-computed or last year's filed
export async function portalPdfOf(which: "system" | "prev", f: FileRow, userName: string) {
  const r = await readPdf(f.id);
  if (!Object.keys(r.rows).length) throw new Error("No GSTR-9 figures found in this PDF: is it the GSTR-9 PDF from the portal?");
  const read: PortalRead = { rows: r.rows, fileName: f.fileName, at: new Date().toISOString(), by: userName, unread: which === "prev" ? r.unread.filter((c) => ["8C", "10", "11", "12", "13"].includes(c)) : r.unread, fy: fyStart(r.fy) };
  return { read, gstin: r.gstin };
}

export const portalNote = (read: PortalRead) =>
  `${Object.keys(read.rows).length} rows read from ${read.fileName}${read.unread.length ? `; not found: ${read.unread.slice(0, 8).join(", ")}${read.unread.length > 8 ? "…" : ""} (type them if needed)` : ""}`;

// The Table 8A file read, as kept in the working
export async function table8aOf(f: FileRow, userName: string) {
  const r = await readTable8aFile(f.id, f.fileName);
  const saved: Table8aSaved = {
    total: toValues(r.total, false),
    parts: Object.fromEntries(TABLE8A_PARTS.map((p) => [p, toValues(r.parts[p], false)])),
    documents: r.documents,
    notAvailable: r.notAvailable,
    gstin: r.gstin,
    fy: r.fy,
    generatedAt: r.generatedAt,
    fileName: f.fileName,
    at: new Date().toISOString(),
    by: userName,
  };
  return { saved, gstin: r.gstin, fy: r.fy };
}

export const table8aNote = (saved: Table8aSaved) =>
  `Table 8A read: ${saved.documents} documents${saved.notAvailable.count ? `, ${saved.notAvailable.count} with ITC not available` : ""}. 8A is taken from it.`;

// The file still to read: none read yet, or a newer one saved since
export function unreadFile(list: FileRow[], read: { fileName: string; at: string } | null | undefined) {
  const f = list[0];
  if (!f) return null;
  if (!read) return f;
  return f.createdAt > read.at ? f : null;
}

const PREV_ROWS: { code: string; label: string; cols: Col[] }[] = [
  { code: "8C", label: "8C: ITC of last year taken this year (as shown last year)", cols: ["integrated", "central", "state", "cess"] },
  { code: "10", label: "10: last year's supplies declared in this year's returns (+)", cols: ["taxable", "integrated", "central", "state", "cess"] },
  { code: "11", label: "11: last year's supplies reduced in this year's returns (−)", cols: ["taxable", "integrated", "central", "state", "cess"] },
  { code: "12", label: "12: last year's ITC reversed in this year's GSTR-3B", cols: ["integrated", "central", "state", "cess"] },
  { code: "13", label: "13: last year's ITC taken in this year's GSTR-3B (→ 6A1)", cols: ["integrated", "central", "state", "cess"] },
];

export function PortalPdfs({ files, state, onChange, readOnly }: { files: FileRow[]; state: WorkingState; onChange: (next: WorkingState) => void; readOnly: boolean }) {
  const system = files.filter((f) => f.kind === "R9_SYSTEM_PDF");
  const prev = files.filter((f) => f.kind === "PREV_R9_PDF");
  const t8a = files.filter((f) => f.kind === "TABLE_8A");

  const setPrev = (code: string, col: Col, n: number | null) => {
    const p = state.portal?.prev ?? { rows: {}, fileName: "typed", at: new Date().toISOString(), by: "", unread: [] };
    const row: Values = { ...(p.rows[code] ?? {}), [col]: n ?? 0 };
    onChange({ ...state, portal: { ...state.portal, prev: { ...p, rows: { ...p.rows, [code]: row } } } });
  };

  const Box = ({ which, title, list, note }: { which: "system" | "prev"; title: string; list: FileRow[]; note: string }) => {
    const done = state.portal?.[which];
    return (
      <div className="space-y-1 rounded-md border p-3 text-xs">
        <div className="text-sm font-semibold">{title}</div>
        <p className="text-muted-foreground">{note}</p>
        {done ? (
          <p>
            Read from {done.fileName} on {new Date(done.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
            {done.by ? ` by ${done.by}` : ""}: {Object.keys(done.rows).length} rows.
            {done.unread.length > 0 && <span className="text-amber-700 dark:text-amber-400"> Not found: {done.unread.join(", ")}.</span>}
          </p>
        ) : list.length ? (
          <p className="text-amber-700 dark:text-amber-400">Saved, not read yet: it is read by itself (or press Read everything again at the top).</p>
        ) : (
          <p className="text-amber-700 dark:text-amber-400">Download or upload it on the Returns &amp; files tab (Files for the year): it is read by itself.</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="grid gap-3 md:grid-cols-2">
        <Box which="system" title="This year's system-computed GSTR-9 (portal)" list={system} note="6A and 8A are taken from it as the portal fills them (they can't be changed there); every other row shows the portal's figure under ours, coloured where they differ: green where ours is fine for the department (more tax, less ITC), red otherwise." />
        <Box which="prev" title="Last year's filed GSTR-9" list={prev} note="Only if last year's GSTR-9 was actually filed. Its tables 10–13 are last year's items that sit in this year's returns: 13 goes to 6A1 here (unless bills are ticked on the Next year tab), and 10 / 11 / 12 are taken out when matching this year's returns with the books." />
      </div>
      <Table8aBox list={t8a} saved={state.table8a ?? null} />
      {(state.portal?.prev || prev.length > 0) && (
        <div className="overflow-x-auto rounded-md border">
          <div className="border-b bg-muted/50 px-3 py-2 text-sm font-semibold">From last year&apos;s GSTR-9 (can be typed or corrected)</div>
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Table</th>
                {(["taxable", "integrated", "central", "state", "cess"] as Col[]).map((c) => (
                  <th key={c} className="px-2 py-1 text-right font-medium">
                    {COL_LABELS[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PREV_ROWS.map((r) => (
                <tr key={r.code} className="border-b">
                  <td className="px-2 py-0.5">{r.label}</td>
                  {(["taxable", "integrated", "central", "state", "cess"] as Col[]).map((c) => (
                    <td key={c} className="px-1 py-0.5">
                      {r.cols.includes(c) ? <AmountInput value={state.portal?.prev?.rows[r.code]?.[c] ?? null} disabled={readOnly} onCommit={(n) => setPrev(r.code, c, n)} /> : null}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// The portal's figure of a row, under ours (where different: green if ours is fine for the
// department, else red)
// formula: a sub-total. The system-computed PDF leaves those blank (read as
// nil): not shown then, as they aren't the portal's figure
export function PortalLine({ code, ours, portal, cols, formula = false }: { code: string; ours: Values; portal: Values | null | undefined; cols: Col[]; formula?: boolean }) {
  if (!portal) return null;
  if (formula && cols.every((c) => Math.abs(portal[c] ?? 0) < 0.01)) return null;
  const tone = worst(cols.map((c) => portalTone(code, ours[c] ?? 0, portal[c] ?? 0)));
  return (
    <div className={cn("text-[11px]", tone ? cn("font-medium", toneClass(tone)) : "text-muted-foreground")} title={toneTitle(tone)}>
      Portal: {cols.map((c) => `${COL_LABELS[c]} ${money(portal[c] ?? 0)}`).join(" · ")}
      {tone ? " (differs)" : ""}
    </div>
  );
}

// Everything other than HSN final: then HSN goes to Claude, then the review
export function FinalToggle({ state, onChange, readOnly, userName, problems }: { state: WorkingState; onChange: (next: WorkingState) => void; readOnly: boolean; userName: string; problems: number }) {
  const final = state.final;
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm", final ? "border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/20" : "")}>
      <div>
        <div className="font-semibold">{final ? `Final except HSN (${final.by}, ${new Date(final.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })})` : "Working not final yet"}</div>
        <div className="text-xs text-muted-foreground">
          Order of work: returns, books and differences → GSTR-9 tables → mark final → HSN by Claude (Rate-wise &amp; HSN tab; only table 17 changes then) → Claude&apos;s review of everything (below) → GSTR-9C final (step 8, where it is filed) → file both.
        </div>
      </div>
      {!readOnly &&
        (final ? (
          <Button size="sm" variant="outline" onClick={() => confirm(`Open the working again? HSN should be checked again afterwards${state.r9c?.final ? ", and GSTR-9C marked final again" : ""}.`) && onChange({ ...state, final: null, ...(state.r9c?.final && { r9c: { ...state.r9c, final: null } }) })}>
            <Unlock className="mr-1 h-3.5 w-3.5" /> Not final
          </Button>
        ) : (
          <Button size="sm" onClick={() => (problems === 0 || confirm(`${problems} check(s) still show an error. Mark final anyway?`)) && onChange({ ...state, final: { at: new Date().toISOString(), by: userName, table9: "4N" } })}>
            <Lock className="mr-1 h-3.5 w-3.5" /> Mark final (except HSN)
          </Button>
        ))}
    </div>
  );
}

// The Table 8A file: read, and what 8A is made of
function Table8aBox({ list, saved }: { list: FileRow[]; saved: Table8aSaved | null }) {
  const cols: Col[] = ["integrated", "central", "state", "cess"];
  const newer = !!saved && !!unreadFile(list, saved);
  return (
    <div className="space-y-2 rounded-md border p-3 text-xs">
      <div className="text-sm font-semibold">Table 8A file (portal)</div>
      {!saved && (
        <p className="text-amber-700 dark:text-amber-400">
          {list.length ? "Saved, not read yet: it is read by itself (or press Read everything again at the top)." : "Download or upload it on the Returns & files tab (Files for the year → Table 8A, the ZIP or the Excel): it is read by itself."}
        </p>
      )}
      {newer && <p className="text-amber-700 dark:text-amber-400">A newer Table 8A file is saved: it is read by itself.</p>}
      <p className="text-muted-foreground">8A is taken from this file: the ITC the portal considers for 8A, document by document (the year&apos;s bills in the 2Bs of April to October next year), credit notes taken off.</p>
      {saved && (
        <>
          <p>
            Read from {saved.fileName} on {new Date(saved.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {saved.by}: {saved.documents} documents
            {saved.generatedAt ? ` (generated ${saved.generatedAt})` : ""}.
            {saved.notAvailable.count > 0 && (
              <span className="text-amber-700 dark:text-amber-400">
                {" "}
                {saved.notAvailable.count} with ITC not available{saved.notAvailable.reasons.length ? `: ${saved.notAvailable.reasons.join("; ")}` : ""}.
              </span>
            )}
          </p>
          <table className="w-full max-w-3xl">
            <thead>
              <tr className="border-b text-muted-foreground">
                <th className="px-2 py-1 text-left font-medium">Part</th>
                {cols.map((c) => (
                  <th key={c} className="px-2 py-1 text-right font-medium">
                    {COL_LABELS[c]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {TABLE8A_PARTS.filter((p) => cols.some((c) => Math.abs(saved.parts[p]?.[c] ?? 0) >= 0.01)).map((p) => (
                <tr key={p} className="border-b">
                  <td className="px-2 py-0.5">{TABLE8A_PART_LABELS[p]}</td>
                  {cols.map((c) => (
                    <td key={c} className="px-2 py-0.5 text-right tabular-nums">
                      {money(saved.parts[p]?.[c] ?? 0)}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-2 py-0.5">8A</td>
                {cols.map((c) => (
                  <td key={c} className="px-2 py-0.5 text-right tabular-nums">
                    {money(saved.total[c] ?? 0)}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
