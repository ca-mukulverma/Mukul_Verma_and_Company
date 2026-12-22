"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { Copy, ExternalLink, FileSpreadsheet, FileText, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { inr, monthName } from "@/lib/sg-desk/util";
import { type SgDesk } from "./desk-client";
import { attempt, useDesk } from "./use-desk";

type Seen = Awaited<ReturnType<SgDesk["creditInspect"]>>;

export function BringInTab({ go }: { go: (tab: string) => void }) {
  const desk = useDesk();
  const party = desk.client.salesExcel === "party-summary";
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <CreditCard go={go} />
        <CashCard />
      </div>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Files brought in</CardTitle>
        </CardHeader>
        <CardContent>
          {!desk.index.length ? (
            <p className="text-sm text-muted-foreground">None yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1">File</th>
                  <th>Kind</th>
                  <th>Month</th>
                  <th className="text-right">Bills</th>
                  <th className="text-right">In Tally</th>
                  <th className="text-right">Amount</th>
                  <th>By</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {desk.index.map((b) => (
                  <tr key={b.id} className="border-t">
                    <td className="py-1">{b.filename}</td>
                    <td>{b.kind === "credit" ? (party ? "Sales Excel" : "Credit bills") : party ? "Handwritten bills" : "Cash memos"}</td>
                    <td>{b.month ? monthName(b.month) : "-"}</td>
                    <td className="text-right">{b.count}</td>
                    <td className="text-right">{b.posted}</td>
                    <td className="text-right">{inr(b.total)}</td>
                    <td>{b.created_by}</td>
                    <td className="text-right">
                      {!b.posted && (
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Delete this file"
                          onClick={() => confirm(`Delete '${b.filename}' and its ${b.count} bill(s) from ${desk.client.short} Desk? Tally is not touched.`) && attempt(() => desk.deleteBatch(b.id), "Deleted")}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function CreditCard({ go }: { go: (tab: string) => void }) {
  const desk = useDesk();
  const input = useRef<HTMLInputElement>(null);
  const input2 = useRef<HTMLInputElement>(null);
  const party = desk.client.salesExcel === "party-summary";
  const [file, setFile] = useState<File | null>(null);
  const [gstr1, setGstr1] = useState<File | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [withDupes, setWithDupes] = useState(false);
  const [busy, setBusy] = useState(false);

  const look = async (f: File | null, g: File | null) => {
    setSeen(null);
    if (!f) return;
    setBusy(true);
    setSeen((await attempt(() => desk.creditInspect(f, g))) ?? null);
    setBusy(false);
  };
  const pick = async (f: File | undefined) => {
    setFile(f ?? null);
    await look(f ?? null, gstr1);
  };
  const pick2 = async (g: File | undefined) => {
    setGstr1(g ?? null);
    await look(file, g ?? null);
  };
  const bring = async () => {
    if (!file || !seen) return;
    setBusy(true);
    const r = await attempt(() => desk.creditImport(file, seen, withDupes));
    setBusy(false);
    if (r) {
      toast.success(`${r.count} credit bill(s) brought in` + (r.skipped.length ? `; ${r.skipped.length} already brought in earlier were left out` : ""));
      setSeen(null);
      setFile(null);
      setGstr1(null);
      if (input.current) input.current.value = "";
      if (input2.current) input2.current.value = "";
      go("check");
    }
  };
  const total = seen?.bills.reduce((a, b) => a + (Number(b.total) || 0), 0) ?? 0;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <FileSpreadsheet className="h-4 w-4" /> {party ? "Sales bills – Party wise GSTR1 Summary" : "Credit bills – GSTR-1 Excel"}
        </CardTitle>
        <CardDescription>
          {party
            ? "1. The Party wise GSTR1 Summary (.xls or .xlsx) from the billing software. 2. The month's GSTR-1 Excel of the offline tool (the 'HSN' workbook, optional but better): it gives the GST rates of the B2B bills, the B2C rate totals the other bills are split to, and the software's total per rate to compare the HSN working with."
            : "The GSTR-1 Excel (.xlsx) from the billing software. Its HSN sheet is read too."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div>
          {party && <div className="mb-1 font-medium">1. Party wise GSTR1 Summary</div>}
          <input ref={input} type="file" accept={party ? ".xls,.xlsx,.xlsm" : ".xlsx,.xlsm,.xls"} disabled={busy} onChange={(e) => pick(e.target.files?.[0])} className="block text-sm" />
        </div>
        {party && (
          <div>
            <div className="mb-1 font-medium">2. GSTR-1 Excel (offline tool workbook) – optional</div>
            <input ref={input2} type="file" accept=".xlsx,.xlsm" disabled={busy} onChange={(e) => pick2(e.target.files?.[0])} className="block text-sm" />
          </div>
        )}
        {busy && <p className="text-muted-foreground">Reading…</p>}
        {seen && (
          <div className="space-y-2 rounded border p-3">
            <div>
              <b>{seen.bills.length}</b> bills, {inr(total)} (sheet &apos;{seen.sheet}&apos;)
              {seen.period ? ` – ${seen.period.from.split("-").reverse().join("-")} to ${seen.period.to.split("-").reverse().join("-")}` : ""}
            </div>
            <div>{seen.hsn ? `HSN sheet found: ${seen.hsn.rows.length} line(s)` : <span className="text-amber-600">No HSN sheet {party ? "(no GSTR-1 Excel chosen)" : "in this Excel"} – {party ? "the HSN is typed per stock item in Check & Post." : "it can be loaded later."}</span>}</div>
            {seen.docs && seen.docs.count !== seen.bills.length && (
              <div className="text-amber-600">
                The GSTR-1 Excel lists {seen.docs.count} invoices ({seen.docs.from} to {seen.docs.to}); the summary has {seen.bills.length}.
              </div>
            )}
            {seen.report && <SplitReportView report={seen.report} />}
            {seen.dupes.length > 0 && (
              <div className="space-y-1">
                <div className="text-amber-600">
                  {seen.dupes.length} bill number(s) were already brought in earlier: {seen.dupes.slice(0, 12).join(", ")}
                  {seen.dupes.length > 12 ? " ..." : ""}
                </div>
                <label className="flex items-center gap-2">
                  <Checkbox checked={withDupes} onCheckedChange={(v) => setWithDupes(!!v)} /> Bring them in again too
                </label>
              </div>
            )}
            <Button size="sm" onClick={bring} disabled={busy}>
              <Upload className="mr-1 h-4 w-4" /> Bring in
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function CashCard() {
  const desk = useDesk();
  const [busy, setBusy] = useState(false);
  const cash = desk.index.filter((b) => b.kind === "cash");
  const [sel, setSel] = useState<string>("");
  const [reply, setReply] = useState("");
  const current = cash.find((b) => b.id === sel) ?? cash[0];

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    const id = await attempt(() => desk.cashUpload(f), "Scan uploaded");
    if (id) setSel(id);
    setBusy(false);
  };
  const open = async () => {
    if (!current) return;
    const b = await desk.batch(current.id);
    const url = await attempt(() => desk.fileUrl(b.file));
    if (url) window.open(url, "_blank", "noopener");
  };
  const copy = async () => {
    await navigator.clipboard.writeText(desk.prompt);
    toast.success("Prompt copied. In claude.ai: attach the PDF, paste the prompt, send.");
  };
  const add = async () => {
    if (!current) return;
    setBusy(true);
    const n = await attempt(() => desk.cashPaste(current.id, reply));
    setBusy(false);
    if (n !== undefined) {
      toast.success(`${n} ${desk.client.memoWord} added – check them on Check & Post`);
      setReply("");
    }
  };
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <FileText className="h-4 w-4" /> {desk.client.code === "sg" ? "Cash memos" : "Handwritten bills"} – scanned PDF
        </CardTitle>
        <CardDescription>Read with Claude (claude.ai): copy the prompt, attach the PDF there, paste Claude&apos;s whole reply here.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div>
          <div className="mb-1 font-medium">1. Upload the scan</div>
          <input type="file" accept=".pdf" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} className="block text-sm" />
        </div>
        {cash.length > 0 && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">Scan:</span>
              <select className="rounded border bg-background px-2 py-1" value={current?.id} onChange={(e) => setSel(e.target.value)}>
                {cash.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.filename} ({b.count} memo{b.count === 1 ? "" : "s"})
                  </option>
                ))}
              </select>
              <Button size="sm" variant="outline" onClick={open}>
                <ExternalLink className="mr-1 h-4 w-4" /> Open PDF
              </Button>
            </div>
            <div>
              <div className="mb-1 font-medium">2. Copy the prompt and use it in claude.ai with the PDF</div>
              <Button size="sm" variant="outline" onClick={copy}>
                <Copy className="mr-1 h-4 w-4" /> Copy prompt
              </Button>{" "}
              <a className="text-primary underline" href="https://claude.ai/new" target="_blank" rel="noreferrer">
                Open claude.ai
              </a>
            </div>
            <div>
              <div className="mb-1 font-medium">3. Paste Claude&apos;s whole reply</div>
              <Textarea rows={5} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="[ { &quot;page&quot;: 1, &quot;bill_no&quot;: ..." />
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" onClick={add} disabled={busy || !reply.trim()}>
                  Add memos
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => current && attempt(() => desk.cashAddBlank(current.id), "Blank memo added – fill it on Check & Post")}>
                  Add a memo by hand
                </Button>
                {current?.state && <Badge variant="outline">{current.state}</Badge>}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// How the summary's bills were split by GST rate, and the check against the GSTR-1 Excel (Amrapali)
function SplitReportView({ report }: { report: NonNullable<Seen["report"]> }) {
  return (
    <div className="space-y-1">
      <div>
        GST rates: {report.b2b_from_template} B2B bill(s) from the GSTR-1 Excel, {report.single_rate} of one rate, {report.worked_out} worked out from the tax
        {report.worked_out ? " (marked on the bill – check them)" : ""}.
      </div>
      {report.check && (
        <table className="text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="pr-3 text-left">B2C + nil at</th>
              <th className="pr-3 text-right">Bills</th>
              <th className="pr-3 text-right">GSTR-1 Excel</th>
              <th className="text-right">Difference</th>
            </tr>
          </thead>
          <tbody>
            {report.check.map((r) => (
              <tr key={r.rate} className={Math.abs(r.diff) > 5 ? "text-destructive" : ""}>
                <td className="pr-3">{r.rate}%</td>
                <td className="pr-3 text-right">{inr(r.bills)}</td>
                <td className="pr-3 text-right">{inr(r.gstr1)}</td>
                <td className="text-right">{inr(r.diff)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {report.b2b_check.map((p) => (
        <div key={p.bill_no} className="text-amber-600">
          {p.bill_no}: {p.problem}
        </div>
      ))}
    </div>
  );
}
