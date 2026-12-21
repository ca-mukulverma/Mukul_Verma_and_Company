/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Check, Copy, Download, ExternalLink, FileText, Plus, RefreshCw, Scale, Search, Send, Trash2, Upload, UserPlus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { gstinCheck, nameMatch } from "@/lib/sg-desk/desk";
import { gstinValid, stateFromGstin } from "@/lib/sg-desk/matcher";
import * as P from "@/lib/sg-desk/purchase";
import { dmy, inr, monthName, rkey } from "@/lib/sg-desk/util";
import { cn } from "@/lib/utils";
import { STATUS_STYLE } from "./check-post-tab";
import { StockRuleEditor } from "./stock-rule";
import { attempt, download, useDesk } from "./use-desk";

// Purchase bills (docs/SG_DESK.md "Purchase bills"): bring in the suppliers'
// scanned bills, check them, look for them in GSTR-2B, enter them in Tally;
// and the GSTR-2B vs Tally reconciliation with its running record.
export function PurchaseTab() {
  const desk = useDesk();
  const pd = desk.purchase;
  const [sub, setSub] = useState("bring");
  useEffect(() => {
    attempt(() => pd.load());
  }, [pd]);
  if (!pd.loaded) return <p className="p-4 text-sm text-muted-foreground">Loading purchases…</p>;
  return (
    <Tabs value={sub} onValueChange={setSub}>
      <TabsList className="flex-wrap">
        <TabsTrigger value="bring">Bring in bills</TabsTrigger>
        <TabsTrigger value="check">Check &amp; enter</TabsTrigger>
        <TabsTrigger value="reco">GSTR-2B vs Tally</TabsTrigger>
        <TabsTrigger value="pattern">Purchase pattern</TabsTrigger>
      </TabsList>
      <TabsContent value="bring">
        <BringIn go={setSub} />
      </TabsContent>
      <TabsContent value="check">
        <CheckEnter />
      </TabsContent>
      <TabsContent value="reco">
        <Reco />
      </TabsContent>
      <TabsContent value="pattern">
        <Pattern />
      </TabsContent>
    </Tabs>
  );
}

// ── bring in ────────────────────────────────────────────────────────────────

function BringIn({ go }: { go: (t: string) => void }) {
  const desk = useDesk();
  const pd = desk.purchase;
  const [busy, setBusy] = useState(false);
  const [sel, setSel] = useState("");
  const [reply, setReply] = useState("");
  const current = pd.index.find((b) => b.id === sel) ?? pd.index[0];

  const upload = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    const id = await attempt(() => pd.uploadScan(f), "Scan uploaded");
    if (id) setSel(id);
    setBusy(false);
  };
  const open = async () => {
    if (!current) return;
    const b = await pd.batch(current.id);
    const url = await attempt(() => desk.fileUrl(b.file));
    if (url) window.open(url, "_blank", "noopener");
  };
  const copy = async () => {
    await navigator.clipboard.writeText(P.purchasePrompt({ code: desk.client.code, name: desk.client.name, gstin: desk.settings.seller.gstin || desk.client.seller.gstin }));
    toast.success("Prompt copied. In claude.ai: attach the PDF, paste the prompt, send.");
  };
  const add = async () => {
    if (!current) return;
    setBusy(true);
    const r = await attempt(() => pd.paste(current.id, reply));
    setBusy(false);
    if (r) {
      toast.success(`${r.added} bill(s) added${r.repeats ? `; ${r.repeats} repeat copy/copies left out` : ""} – check them on 'Check & enter'`);
      setReply("");
      go("check");
    }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4" /> Purchase bills – scanned PDF from the party
          </CardTitle>
          <CardDescription>
            Read with Claude (claude.ai), the same way as the cash memos: copy the prompt, attach the PDF there, paste Claude&apos;s whole reply here. Printed and handwritten bills, several suppliers in one PDF, bills over two pages and repeat copies (Original / Duplicate) are all handled.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div>
            <div className="mb-1 font-medium">1. Upload the scan</div>
            <input type="file" accept=".pdf" disabled={busy} onChange={(e) => upload(e.target.files?.[0])} className="block text-sm" />
          </div>
          {pd.index.length > 0 && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">Scan:</span>
                <select className="rounded border bg-background px-2 py-1" value={current?.id} onChange={(e) => setSel(e.target.value)}>
                  {pd.index.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.filename} ({b.count} bill{b.count === 1 ? "" : "s"})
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
                <Textarea rows={5} value={reply} onChange={(e) => setReply(e.target.value)} placeholder='[ { "pages": [1], "supplier": ...' />
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" onClick={add} disabled={busy || !reply.trim()}>
                    Add bills
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy || !current} onClick={() => current && attempt(() => pd.addBlank(current.id), "Blank bill added – fill it on 'Check & enter'")}>
                    Add a bill by hand
                  </Button>
                </div>
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Scans brought in</CardTitle>
        </CardHeader>
        <CardContent>
          {!pd.index.length ? (
            <p className="text-sm text-muted-foreground">None yet.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-muted-foreground">
                <tr>
                  <th className="py-1">File</th>
                  <th>Month</th>
                  <th className="text-right">Bills</th>
                  <th className="text-right">Checked</th>
                  <th className="text-right">In Tally</th>
                  <th className="text-right">Amount</th>
                  <th>By</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pd.index.map((b) => (
                  <tr key={b.id} className="border-t">
                    <td className="py-1">{b.filename}</td>
                    <td>{b.month ? monthName(b.month) : "-"}</td>
                    <td className="text-right">{b.count}</td>
                    <td className="text-right">{b.checked}</td>
                    <td className="text-right">{b.posted}</td>
                    <td className="text-right">{inr(b.total)}</td>
                    <td>{b.created_by}</td>
                    <td className="text-right">
                      {!b.posted && (
                        <Button size="icon" variant="ghost" title="Delete this scan" onClick={() => confirm(`Delete '${b.filename}' and its ${b.count} bill(s) from ${desk.client.short} Desk? Tally is not touched.`) && attempt(() => pd.deleteBatch(b.id), "Deleted")}>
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

// ── check & enter ───────────────────────────────────────────────────────────

const FILTERS = [
  ["open", "Not in Tally"],
  ["todo", "To check"],
  ["error", "Needs attention"],
  ["checked", "Checked"],
  ["posted", "In Tally"],
  ["not2b", "Not in 2B"],
  ["all", "All"],
] as const;

export const TWOB_STYLE: Record<string, string> = {
  in_2b: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  differs: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200",
  not_in_2b: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  no_2b: "bg-muted text-muted-foreground",
};
const TWOB_TEXT: Record<string, string> = { in_2b: "In 2B", differs: "2B differs", not_in_2b: "Not in 2B", no_2b: "2B not loaded" };

function CheckEnter() {
  const desk = useDesk();
  const pd = desk.purchase;
  const [fileId, setFileId] = useState("");
  const fid = pd.index.some((f) => f.id === fileId) ? fileId : pd.index[0]?.id ?? "";
  const [filter, setFilter] = useState<string>("open");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState("");
  const [busy, setBusy] = useState("");
  const [twobOpen, setTwobOpen] = useState(false);
  const stop = useRef(false);

  useEffect(() => {
    if (fid) attempt(() => pd.batch(fid, true));
  }, [fid, pd]);
  const live = fid ? pd.batches.get(fid) : undefined;

  const rows = useMemo(() => {
    if (!live) return [];
    const needle = q.trim().toLowerCase();
    return live.bills
      .map((b) => ({ b, st: pd.status(b) }))
      .filter(({ b, st }) => {
        if (needle && !`${b.invoice_no} ${b.supplier.name} ${b.supplier.gstin} ${b.total}`.toLowerCase().includes(needle)) return false;
        if (filter === "all") return true;
        if (filter === "open") return st[0] !== "posted";
        if (filter === "not2b") return b.twob?.status === "not_in_2b" || b.twob?.status === "differs";
        return st[0] === filter;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, q, filter, pd, desk.version]);
  const current = live?.bills.find((b) => b.id === sel) ?? null;
  const next = (after: P.PBill) => {
    const list = live?.bills ?? [];
    const i = list.findIndex((b) => b.id === after.id);
    const n = [...list.slice(i + 1), ...list.slice(0, i)].find((b) => !b.posted && !b.checked);
    setSel(n?.id ?? after.id);
  };
  const counts = live ? live.bills.reduce((a, b) => ((a[pd.status(b)[0]] = (a[pd.status(b)[0]] ?? 0) + 1), a), {} as Record<string, number>) : {};

  const postAll = async () => {
    if (!live) return;
    const n = live.bills.filter((b) => b.checked && !b.posted).length;
    const no2b = live.bills.filter((b) => b.checked && !b.posted && b.twob?.status !== "in_2b").length;
    if (!confirm(`Enter ${n} checked purchase bill(s) in Tally now?${no2b ? `\n\n${no2b} of them are not matched with GSTR-2B (not in 2B, differs, or 2B not looked at).` : ""}`)) return;
    stop.current = false;
    setBusy("Starting");
    const out = await attempt(() => pd.postAll(live.id, setBusy, () => stop.current));
    setBusy("");
    if (out) {
      const bad = out.filter(([ok]) => !ok);
      if (bad.length) toast.error(`${out.length - bad.length} entered, ${bad.length} not:\n` + bad.map(([, t]) => t).join("\n"), { duration: 30_000 });
      else toast.success(`${out.length} purchase bill(s) entered in Tally`);
    }
  };

  if (!pd.index.length) return <p className="p-4 text-sm text-muted-foreground">No purchase bills yet – bring in a scan first.</p>;
  return (
    <div className="space-y-3">
      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 p-3 text-sm">
          <span>Scan</span>
          <select className="max-w-xs rounded border bg-background px-2 py-1" value={fid} onChange={(e) => setFileId(e.target.value)}>
            {pd.index.map((f) => (
              <option key={f.id} value={f.id}>
                {f.filename} ({f.count})
              </option>
            ))}
          </select>
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!!busy || !live} onClick={() => setTwobOpen(true)}>
              <Scale className="mr-1 h-4 w-4" /> Match with GSTR-2B
            </Button>
            <Button size="sm" onClick={postAll} disabled={!!busy || !live?.bills.some((b) => b.checked && !b.posted)}>
              <Send className="mr-1 h-4 w-4" /> Enter all checked in Tally
            </Button>
            {busy.startsWith("Entering") && (
              <Button size="sm" variant="outline" onClick={() => (stop.current = true)}>
                Stop
              </Button>
            )}
          </div>
          {busy && <div className="w-full text-xs text-muted-foreground">{busy} …</div>}
        </CardContent>
      </Card>
      <div className="grid gap-3 lg:grid-cols-[minmax(300px,420px)_1fr]">
        <Card className="h-fit">
          <CardContent className="space-y-2 p-2">
            <div className="flex flex-wrap gap-1">
              {FILTERS.map(([k, label]) => (
                <button key={k} onClick={() => setFilter(k)} className={cn("rounded px-2 py-0.5 text-xs", filter === k ? "bg-primary text-primary-foreground" : "bg-muted")}>
                  {label}
                  {counts[k] ? ` ${counts[k]}` : ""}
                </button>
              ))}
            </div>
            <div className="relative">
              <Search className="absolute left-2 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="pl-8" placeholder="Invoice no., supplier, GSTIN, amount" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {!live ? (
              <p className="p-2 text-sm text-muted-foreground">Loading…</p>
            ) : (
              <div className="max-h-[70vh] overflow-auto">
                <table className="w-full text-xs">
                  <tbody>
                    {rows.map(({ b, st }) => (
                      <tr key={b.id} onClick={() => setSel(b.id)} className={cn("cursor-pointer border-t hover:bg-muted/50", b.id === sel && "bg-muted")}>
                        <td className="max-w-[9rem] truncate py-1 pl-1" title={b.supplier.name}>
                          {b.supplier.name || "(no supplier)"}
                        </td>
                        <td className="font-medium">{b.invoice_no || "(no no.)"}</td>
                        <td>{b.date ? dmy(b.date) : ""}</td>
                        <td className="text-right">{inr(b.total)}</td>
                        <td className="pl-1">
                          <span className={cn("whitespace-nowrap rounded px-1", STATUS_STYLE[st[0]])}>{st[1]}</span>
                          {b.twob && <span className={cn("ml-1 whitespace-nowrap rounded px-1", TWOB_STYLE[b.twob.status])}>{TWOB_TEXT[b.twob.status]}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!rows.length && <p className="p-2 text-sm text-muted-foreground">No bill here.</p>}
              </div>
            )}
          </CardContent>
        </Card>
        <div>
          {current && live ? (
            <PBillEditor key={current.id} bill={current} batch={live} onNext={next} />
          ) : (
            <Card>
              <CardContent className="p-6 text-sm text-muted-foreground">Pick a bill on the left to check it against the paper.</CardContent>
            </Card>
          )}
        </div>
      </div>
      {live && <TwoBDialog open={twobOpen} onOpenChange={setTwobOpen} batchId={live.id} />}
    </div>
  );
}

function useTwoBList() {
  const pd = useDesk().purchase;
  useEffect(() => {
    if (!pd.twoBList) attempt(() => pd.list2B());
  }, [pd]);
  return pd.months2B();
}

function MonthPicks({ months, chosen, setChosen }: { months: string[]; chosen: string[]; setChosen: (m: string[]) => void }) {
  const pd = useDesk().purchase;
  return (
    <div className="flex flex-wrap gap-2">
      {months.map((m) => (
        <label key={m} className="flex items-center gap-1 rounded border px-2 py-0.5 text-xs">
          <Checkbox checked={chosen.includes(m)} onCheckedChange={(v) => setChosen(v ? [...chosen, m] : chosen.filter((x) => x !== m))} />
          {monthName(m)}
        </label>
      ))}
      {!months.length && <span className="text-xs text-muted-foreground">No GSTR-2B found in Compliance for {pd.desk.client.short} – upload the 2B JSON or Excel below.</span>}
    </div>
  );
}

function Upload2B() {
  const pd = useDesk().purchase;
  const ref = useRef<HTMLInputElement>(null);
  const [xl, setXl] = useState<{ file: File; read: ReturnType<typeof P.twoBFromExcel> } | null>(null);
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = async (f: File) => {
    if (/\.xlsx$|\.xlsm$/i.test(f.name)) {
      const read = await attempt(() => pd.read2BExcel(f));
      if (read) {
        setMonth(read.month);
        setXl({ file: f, read });
      }
      return;
    }
    if (/\.xls$/i.test(f.name)) return toast.error("An old .xls: open it in Excel and save it as .xlsx, then upload again.");
    const r = await attempt(() => pd.upload2B(f));
    if (r) toast.success(`GSTR-2B of ${monthName(r.month)} saved: ${r.docs.length} bill(s)`);
  };
  const save = async () => {
    if (!xl) return;
    setBusy(true);
    const r = await attempt(() => pd.upload2BExcel(xl.file, xl.read, month));
    setBusy(false);
    if (r) {
      toast.success(`GSTR-2B of ${monthName(r.month)} saved from the Excel: ${r.docs.length} bill(s)`);
      setXl(null);
    }
  };
  const t = xl?.read.docs.reduce((a, d) => ({ taxable: a.taxable + d.taxable, tax: a.tax + P.tax(d) }), { taxable: 0, tax: 0 });
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept=".json,.xlsx,.xlsm,.xls"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) await pick(f);
          if (ref.current) ref.current.value = "";
        }}
      />
      <Button size="sm" variant="outline" onClick={() => ref.current?.click()} title="The GSTR-2B JSON or the GSTR-2B Excel from the portal (as the party gives it)">
        <Upload className="mr-1 h-4 w-4" /> Upload 2B (JSON or Excel)
      </Button>
      <Dialog open={!!xl} onOpenChange={(v) => !v && setXl(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>GSTR-2B Excel: {xl?.file.name}</DialogTitle>
          </DialogHeader>
          {xl && (
            <div className="space-y-2 text-sm">
              <div>
                <b>{xl.read.docs.length}</b> bill(s) from sheet(s) {xl.read.sheets.join(", ")}: taxable {inr(t!.taxable)}, tax {inr(t!.tax)}.
              </div>
              {xl.read.gstin && <div>GSTIN in the Excel: {xl.read.gstin}</div>}
              <label className="block">
                2B month {xl.read.month ? "(as the Excel says)" : <span className="text-amber-600">(the Excel does not say – choose it)</span>}
                <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} />
              </label>
              <p className="text-xs text-muted-foreground">It is kept as the desk&apos;s 2B of that month, in place of the one from Compliance, until a newer 2B is uploaded.</p>
            </div>
          )}
          <DialogFooter>
            <Button onClick={save} disabled={busy || !/^\d{4}-\d{2}$/.test(month)}>
              Save as GSTR-2B of {month ? monthName(month) : "…"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function TwoBDialog({ open, onOpenChange, batchId }: { open: boolean; onOpenChange: (v: boolean) => void; batchId: string }) {
  const pd = useDesk().purchase;
  const months = useTwoBList();
  const live = pd.batches.get(batchId);
  // the bills' own months and the next two (a supplier may file late)
  const wanted = useMemo(() => {
    const ms = new Set((live?.bills ?? []).map((b) => b.date?.slice(0, 7)).filter(Boolean));
    return months.filter((m) => [...ms].some((x) => m >= x!)).slice(-6);
  }, [live, months]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  useEffect(() => {
    if (open) setChosen(wanted.length ? wanted : months.slice(0, 2));
  }, [open, wanted, months]);
  const go = async () => {
    setBusy("Working");
    const r = await attempt(() => pd.matchBatchWith2B(batchId, chosen, setBusy));
    setBusy("");
    if (r) {
      toast.success(`GSTR-2B ${r.months.map(monthName).join(", ")}: ${r.in2b} in 2B, ${r.differs} differ, ${r.missing} not in 2B`, { duration: 15_000 });
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Match these bills with GSTR-2B before entering them</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          The GSTR-2B saved in Compliance for the client is used (no new download). Each bill not yet in Tally is looked for by supplier GSTIN + invoice no.; taxable value, tax and IGST / CGST-SGST are compared.
        </p>
        <MonthPicks months={months} chosen={chosen} setChosen={setChosen} />
        {busy && <p className="text-xs text-muted-foreground">{busy} …</p>}
        <DialogFooter>
          <Upload2B />
          <Button onClick={go} disabled={!!busy || !chosen.length}>
            <Scale className="mr-1 h-4 w-4" /> Match
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const num = (v: string) => (v.trim() === "" ? 0 : Number(v.replace(/,/g, "")) || 0);
const LINE_COLS = [
  ["name", "Particulars", "min-w-[11rem]"],
  ["hsn", "HSN", "w-24"],
  ["qty", "Qty", "w-16"],
  ["unit", "Unit", "w-14"],
  ["rate", "Rate", "w-20"],
  ["amount", "Taxable", "w-24"],
  ["gst_rate", "GST %", "w-14"],
  ["cgst", "CGST", "w-20"],
  ["sgst", "SGST", "w-20"],
  ["igst", "IGST", "w-20"],
] as const;
const NUMERIC = new Set(["qty", "rate", "amount", "gst_rate", "cgst", "sgst", "igst", "discount"]);
const FIELDS = ["supplier", "invoice_no", "date", "voucher_date", "items", "charges", "cgst", "sgst", "igst", "cess", "tcs", "total", "narration", "eway_bill", "buyer_gstin"] as const;
const pick = (b: P.PBill) => structuredClone(Object.fromEntries(FIELDS.map((k) => [k, (b as any)[k] ?? (k === "voucher_date" ? "" : undefined)]))) as any;

function PBillEditor({ bill, batch, onNext }: { bill: P.PBill; batch: P.PBatch; onNext: (b: P.PBill) => void }) {
  const desk = useDesk();
  const pd = desk.purchase;
  const p = pd.plan(bill);
  const dupe = pd.duplicate(bill);
  const [code, label] = pd.status(bill);
  const locked = !!bill.posted;
  const [draft, setDraft] = useState(() => pick(bill));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ledger, setLedger] = useState(bill.match?.ledger ?? "");
  const [newLedger, setNewLedger] = useState(false);
  const [newItem, setNewItem] = useState<number | null>(null);
  const [pdf, setPdf] = useState("");

  useEffect(() => {
    setDraft(pick(bill));
    setDirty(false);
    setLedger(bill.match?.ledger ?? "");
  }, [bill]);
  useEffect(() => {
    if (batch.file) desk.fileUrl(batch.file).then(setPdf, () => setPdf(""));
  }, [batch.file, desk]);

  const set = (k: string, v: any) => {
    setDraft((d: any) => ({ ...d, [k]: v }));
    setDirty(true);
  };
  const setSup = (k: string, v: string) => set("supplier", { ...draft.supplier, [k]: k === "gstin" ? v.toUpperCase().trim() : v });
  const setLine = (i: number, k: string, v: string) => set("items", draft.items.map((l: any, j: number) => (j === i ? { ...l, [k]: NUMERIC.has(k) ? num(v) : v } : l)));
  const run = async (fn: () => Promise<any>, done?: string) => {
    setBusy(true);
    const r = await attempt(fn, done);
    setBusy(false);
    return r;
  };
  const saveDraft = () => run(() => pd.update(bill.id, { ...draft, voucher_date: draft.voucher_date || undefined }), "Saved");
  const checkNext = async () => {
    if (dirty && (await saveDraft()) === undefined) return;
    const ok = await run(() => pd.check(bill.id, true));
    if (ok !== undefined) onNext(pd.find(bill.id) ?? bill);
  };
  const lg = desk.ctx.ledgers.get(ledger);
  const gc = gstinCheck(bill.supplier.gstin, lg?.gstin ?? "");
  const nm = ledger ? nameMatch(desk.ctx, bill.supplier.name, ledger) : 0;
  const tw = bill.twob;
  // the stock rule (Amrapali) picks the stock items itself
  const itemMode = pd.pattern.mode === "item" && !pd.pattern.stock_rule?.enabled;

  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
            {bill.supplier.name || "(supplier)"} – {bill.invoice_no || "(no invoice no.)"}
            <span className={cn("rounded px-1.5 text-xs", STATUS_STYLE[code])}>{label}</span>
            {tw && <span className={cn("rounded px-1.5 text-xs", TWOB_STYLE[tw.status])}>{TWOB_TEXT[tw.status]}{tw.period ? ` ${monthName(tw.period)}` : ""}</span>}
            {bill.copies > 1 && <Badge variant="outline">{bill.copies} copies in scan</Badge>}
            <span className="text-xs font-normal text-muted-foreground">page {bill.pages.join(", ")}</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {dupe && <div className="rounded border border-destructive p-2 text-destructive">This invoice is {dupe}.</div>}
          {tw && tw.why.length > 0 && (
            <div className={cn("rounded border p-2", tw.status === "in_2b" ? "border-emerald-300" : "border-amber-400 text-amber-800 dark:text-amber-300")}>
              GSTR-2B: {tw.why.join("; ")}
            </div>
          )}
          {(bill.warnings ?? []).length > 0 && (
            <div className="rounded border border-amber-400 bg-amber-50 p-2 text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              {(bill.warnings ?? []).map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <label className="col-span-2">
              Supplier name
              <Input disabled={locked} value={draft.supplier.name} onChange={(e) => setSup("name", e.target.value)} />
            </label>
            <label>
              Supplier GSTIN
              <Input disabled={locked} value={draft.supplier.gstin} onChange={(e) => setSup("gstin", e.target.value)} className={cn(draft.supplier.gstin && !gstinValid(draft.supplier.gstin) && "border-destructive")} />
            </label>
            <label>
              State
              <Input disabled={locked} value={draft.supplier.state || stateFromGstin(draft.supplier.gstin)} onChange={(e) => setSup("state", e.target.value)} />
            </label>
            <label>
              Invoice no.
              <Input disabled={locked} value={draft.invoice_no} onChange={(e) => set("invoice_no", e.target.value)} />
            </label>
            <label>
              Invoice date
              <Input disabled={locked} type="date" value={draft.date} onChange={(e) => set("date", e.target.value)} />
            </label>
            <label>
              Enter in Tally on (blank = invoice date)
              <Input disabled={locked} type="date" value={draft.voucher_date ?? ""} onChange={(e) => set("voucher_date", e.target.value)} />
            </label>
            <label>
              Buyer GSTIN on the bill
              <Input disabled={locked} value={draft.buyer_gstin} onChange={(e) => set("buyer_gstin", e.target.value.toUpperCase())} />
            </label>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  {LINE_COLS.map(([, h]) => (
                    <th key={h}>{h}</th>
                  ))}
                  {itemMode && <th>Tally item</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {draft.items.map((l: any, i: number) => (
                  <tr key={i} className="border-t align-top">
                    {LINE_COLS.map(([k, , w]) => (
                      <td key={k} className={w}>
                        <Input disabled={locked} className="h-7 px-1 text-xs" value={l[k] ?? ""} onChange={(e) => setLine(i, k, e.target.value)} />
                      </td>
                    ))}
                    {itemMode && (
                      <td className="min-w-[10rem]">
                        <select
                          disabled={locked}
                          className="h-7 w-full rounded border bg-background px-1"
                          value={bill.item_matches?.[String(i)]?.item ?? ""}
                          onChange={(e) => (e.target.value === "+" ? setNewItem(i) : run(() => pd.setItem(bill.id, i, e.target.value)))}
                        >
                          <option value="">— choose —</option>
                          {(bill.item_matches?.[String(i)]?.candidates ?? []).map((c: any) => (
                            <option key={"c" + c.name} value={c.name}>
                              ★ {c.name} ({Math.round(c.score * 100)}%)
                            </option>
                          ))}
                          {desk.itemNames().map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                          <option value="+">+ Create in Tally…</option>
                        </select>
                      </td>
                    )}
                    <td>
                      {!locked && (
                        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => set("items", draft.items.filter((_: any, j: number) => j !== i))}>
                          <X className="h-3 w-3" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!locked && (
              <Button size="sm" variant="ghost" onClick={() => set("items", [...draft.items, { name: "", hsn: "", qty: 0, unit: "Nos", rate: 0, discount: 0, amount: 0, gst_rate: 18, cgst: 0, sgst: 0, igst: 0 }])}>
                <Plus className="mr-1 h-3 w-3" /> Line
              </Button>
            )}
          </div>
          <div>
            <div className="mb-1 text-xs text-muted-foreground">Freight / other charges (taxable = GST charged on it, inside the taxable value)</div>
            {draft.charges.map((c: any, i: number) => (
              <div key={i} className="mb-1 flex items-center gap-2">
                <Input disabled={locked} className="h-7 w-40 text-xs" value={c.name} onChange={(e) => set("charges", draft.charges.map((x: any, j: number) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <Input disabled={locked} className="h-7 w-28 text-xs" value={c.amount} onChange={(e) => set("charges", draft.charges.map((x: any, j: number) => (j === i ? { ...x, amount: num(e.target.value) } : x)))} />
                <label className="flex items-center gap-1 text-xs">
                  <Checkbox disabled={locked} checked={!!c.taxable} onCheckedChange={(v) => set("charges", draft.charges.map((x: any, j: number) => (j === i ? { ...x, taxable: !!v } : x)))} /> taxable
                </label>
                {!locked && (
                  <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => set("charges", draft.charges.filter((_: any, j: number) => j !== i))}>
                    <X className="h-3 w-3" />
                  </Button>
                )}
              </div>
            ))}
            {!locked && (
              <Button size="sm" variant="ghost" onClick={() => set("charges", [...draft.charges, { name: "Freight", amount: 0, taxable: true }])}>
                <Plus className="mr-1 h-3 w-3" /> Charge
              </Button>
            )}
          </div>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {(["cgst", "sgst", "igst", "cess", "tcs", "total"] as const).map((k) => (
              <label key={k}>
                {k === "total" ? "Bill total" : k.toUpperCase()}
                <Input disabled={locked} value={draft[k] ?? 0} onChange={(e) => set(k, num(e.target.value))} />
              </label>
            ))}
          </div>
          <div className="text-xs text-muted-foreground">
            Taxable {inr(bill.taxable)} · tax {inr(P.tax(bill))} · round off {inr(bill.round_off)}
          </div>
          <label className="block">
            Narration (blank = from the pattern)
            <Input disabled={locked} value={draft.narration ?? ""} onChange={(e) => set("narration", e.target.value)} placeholder={P.fillNarration(pd.pattern.narration_template, bill, ledger)} />
          </label>

          <div className="space-y-1 rounded border p-2">
            <div className="font-medium">Supplier ledger in Tally</div>
            <div className="flex flex-wrap items-center gap-2">
              <Input disabled={locked} list="sg-pledgers" className="max-w-xs" value={ledger} onChange={(e) => setLedger(e.target.value)} />
              <datalist id="sg-pledgers">
                {pd.ledgerNames("creditor").map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              {!locked && (
                <>
                  <Button size="sm" variant="outline" disabled={busy || ledger === (bill.match?.ledger ?? "")} onClick={() => run(() => pd.setLedger(bill.id, ledger), "Ledger set")}>
                    Use
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setNewLedger(true)}>
                    <UserPlus className="mr-1 h-4 w-4" /> New in Tally
                  </Button>
                </>
              )}
            </div>
            {ledger && (
              <div className="text-xs">
                <span className={cn(nm >= 90 ? "text-emerald-600" : nm >= 70 ? "text-amber-600" : "text-destructive")}>Name match {nm}%</span> ·{" "}
                <span className={cn(gc.code === "same" ? "text-emerald-600" : gc.code === "differs" ? "text-destructive" : "text-amber-600")}>{gc.text}</span>
              </div>
            )}
            {!ledger && (bill.match?.candidates ?? []).length > 0 && (
              <div className="flex flex-wrap gap-1 text-xs">
                {bill.match!.candidates.map((c: any) => (
                  <button key={c.name} className="rounded bg-muted px-1.5" onClick={() => setLedger(c.name)}>
                    {c.name} ({Math.round(c.score * 100)}%)
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="rounded border p-2">
            <div className="mb-1 font-medium">
              Tally entry: {p.voucher_type} {p.number ? `No. ${p.number}` : "(Tally numbers it)"} · {dmy(p.date)} · {p.mode === "item" ? "item invoice" : "accounting invoice"}
              {p.inter_state ? " · IGST" : ""}
            </div>
            <table className="w-full text-xs">
              <tbody>
                {p.lines.map((l, i) => (
                  <tr key={i} className="border-t">
                    <td>{l.ledger || <span className="text-destructive">?</span>}</td>
                    <td className="text-right">{l.dr ? inr(l.dr) : ""}</td>
                    <td className="text-right">{l.cr ? inr(l.cr) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-1 text-xs text-muted-foreground">Supplier invoice no. {bill.invoice_no} dated {dmy(bill.date)} goes in Tally&apos;s Supplier Invoice No. / Date.</div>
            {p.notes.map((n, i) => (
              <div key={i} className="text-xs text-muted-foreground">
                {n}
              </div>
            ))}
            {!locked &&
              p.errors.map((e, i) => (
                <div key={i} className="text-xs text-destructive">
                  • {e}
                </div>
              ))}
          </div>

          {!locked ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={busy || !dirty} onClick={saveDraft}>
                Save changes
              </Button>
              {bill.checked ? (
                <>
                  <Button size="sm" disabled={busy} onClick={() => run(() => pd.post(bill.id), "Entered in Tally")}>
                    <Send className="mr-1 h-4 w-4" /> Enter in Tally
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => pd.check(bill.id, false))}>
                    Un-check
                  </Button>
                </>
              ) : (
                <Button size="sm" disabled={busy} onClick={checkNext}>
                  <Check className="mr-1 h-4 w-4" /> Mark as checked &amp; next
                </Button>
              )}
              <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} onClick={() => confirm("Delete this bill from the desk?") && run(() => pd.deleteBill(bill.id), "Deleted")}>
                <Trash2 className="mr-1 h-4 w-4" /> Delete
              </Button>
            </div>
          ) : (
            <div className="text-xs text-muted-foreground">
              Entered in Tally by {bill.post_result?.by} on {bill.post_result?.at ? new Date(bill.post_result.at).toLocaleString("en-IN") : ""}.
            </div>
          )}
        </CardContent>
      </Card>
      {pdf && (
        <Card className="h-fit">
          <CardContent className="p-2">
            <iframe key={`${pdf}#${bill.pages[0]}`} title="Purchase bill scan" src={`${pdf}#page=${bill.pages[0] ?? 1}`} className="h-[85vh] w-full rounded border" />
          </CardContent>
        </Card>
      )}
      <NewSupplier open={newLedger} onOpenChange={setNewLedger} bill={bill} />
      <NewItem index={newItem} onClose={() => setNewItem(null)} bill={bill} />
    </div>
  );
}

function NewSupplier({ open, onOpenChange, bill }: { open: boolean; onOpenChange: (v: boolean) => void; bill: P.PBill }) {
  const desk = useDesk();
  const [f, setF] = useState({ name: "", gstin: "", address: "", state: "", parent: "Sundry Creditors" });
  const [force, setForce] = useState(false);
  useEffect(() => {
    if (open) setF({ name: bill.supplier.name, gstin: bill.supplier.gstin, address: bill.supplier.address, state: bill.supplier.state || stateFromGstin(bill.supplier.gstin), parent: "Sundry Creditors" });
  }, [open, bill]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New supplier ledger in Tally</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {(["name", "gstin", "address", "state", "parent"] as const).map((k) => (
            <label key={k} className="block capitalize">
              {k === "parent" ? "Group" : k}
              <Input value={f[k]} list={k === "parent" ? "sg-pgroups" : undefined} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </label>
          ))}
          <datalist id="sg-pgroups">
            {desk.groupNames().map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <label className="flex items-center gap-2">
            <Checkbox checked={force} onCheckedChange={(v) => setForce(!!v)} /> Create anyway if the GSTIN looks wrong
          </label>
        </div>
        <DialogFooter>
          <Button
            onClick={async () => {
              const r = await attempt(() => desk.purchase.createSupplier(bill.id, f, force), "Ledger created in Tally");
              if (r !== undefined) onOpenChange(false);
            }}
          >
            Create in Tally
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewItem({ index, onClose, bill }: { index: number | null; onClose: () => void; bill: P.PBill }) {
  const desk = useDesk();
  const [f, setF] = useState({ name: "", unit: "Nos", hsn: "", gst_rate: "18", parent: "" });
  useEffect(() => {
    if (index !== null) {
      const l = bill.items[index];
      setF({ name: l?.name ?? "", unit: l?.unit || "Nos", hsn: l?.hsn ?? "", gst_rate: rkey(l?.gst_rate ?? 18), parent: "" });
    }
  }, [index, bill]);
  return (
    <Dialog open={index !== null} onOpenChange={(v) => !v && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New stock item in Tally</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {(["name", "unit", "hsn", "gst_rate", "parent"] as const).map((k) => (
            <label key={k} className="block">
              {k === "parent" ? "Stock group (blank = Primary)" : k === "gst_rate" ? "GST %" : k.toUpperCase()}
              <Input value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button
            onClick={async () => {
              const r = await attempt(() => desk.purchase.createItem(bill.id, index!, f), "Item created in Tally");
              if (r !== undefined) onClose();
            }}
          >
            Create in Tally
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── GSTR-2B vs Tally ────────────────────────────────────────────────────────

const RECO_VIEWS = [
  ["2b_only", "In 2B, not in Tally"],
  ["tally_only", "In Tally, not in 2B"],
  ["differs", "Figures differ"],
  ["other_month", "Entered in another month"],
  ["cleared", "Cleared since last check"],
  ["open", "All still open"],
  ["matched", "Matched"],
] as const;

function Reco() {
  const desk = useDesk();
  const pd = desk.purchase;
  const months = useTwoBList();
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<string>("2b_only");
  useEffect(() => {
    // the last check's months, else the last three 2Bs
    if (!chosen.length && months.length) setChosen(pd.record.months.length ? pd.record.months.filter((m) => months.includes(m)) : months.slice(0, 3));
  }, [months, pd.record.months, chosen.length]);
  const r = pd.lastReco;
  const rec = pd.record;
  const open = Object.values(rec.items).filter((i) => i.open);
  const go = async () => {
    setBusy("Starting");
    const out = await attempt(() => pd.reconcile(chosen, setBusy));
    setBusy("");
    if (out) {
      const c = (s: string) => out.rows.filter((x) => x.status === s).length;
      toast.success(`Checked: ${c("matched")} matched, ${c("2b_only")} in 2B not in Tally, ${c("tally_only")} in Tally not in 2B, ${c("differs")} differ. ${out.cleared.length} cleared since the last check, ${out.added} new.`, { duration: 20_000 });
    }
  };
  const list = useMemo(() => {
    if (view === "open") return null;
    if (view === "cleared") return null;
    if (!r) return [];
    if (view === "other_month") return r.rows.filter((x) => x.other_month);
    return r.rows.filter((x) => x.status === view);
  }, [r, view]);
  const age = (ms: number) => Math.max(0, Math.round((Date.now() - ms) / 86_400_000));

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">GSTR-2B vs Tally (purchases)</CardTitle>
          <CardDescription>
            Uses the GSTR-2B already saved in Compliance for the client. Each 2B bill is looked for in all of Tally&apos;s purchases (it may be entered in an earlier or later month); a Tally purchase is reported missing from the 2B when its month&apos;s 2B is
            checked. The result is kept: the next check says which open bills were entered / reported since, and how long the rest have been open. Run on the Tally PC.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">GSTR-2B months</span>
            <Button size="sm" variant="ghost" title="Look in Compliance now for newly downloaded 2Bs" onClick={() => attempt(() => pd.list2B(true), "List refreshed from Compliance")}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          </div>
          <MonthPicks months={months} chosen={chosen} setChosen={setChosen} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={go} disabled={!!busy || !chosen.length}>
              <Scale className="mr-1 h-4 w-4" /> Check now
            </Button>
            <Button size="sm" variant="outline" disabled={!r} onClick={() => attempt(async () => download(await pd.recoExcel(), `SG_GSTR2B_vs_Tally_${new Date().toISOString().slice(0, 10)}.xlsx`), "Saved")}>
              <Download className="mr-1 h-4 w-4" /> Excel
            </Button>
            <Upload2B />
          </div>
          {busy && <div className="text-xs text-muted-foreground">{busy} …</div>}
          {rec.at > 0 && (
            <div className="text-xs text-muted-foreground">
              Last check {new Date(rec.at).toLocaleString("en-IN")} by {rec.by}: 2B {rec.months.map(monthName).join(", ")}; Tally {dmy(rec.from)} to {dmy(rec.to)}. Open now: {open.filter((i) => i.side === "2b_only").length} in 2B not in Tally,{" "}
              {open.filter((i) => i.side === "tally_only").length} in Tally not in 2B.
            </div>
          )}
        </CardContent>
      </Card>
      <div className="flex flex-wrap gap-1">
        {RECO_VIEWS.map(([k, t]) => {
          const n =
            k === "open" ? open.length : k === "cleared" ? (r ? r.cleared.length : 0) : !r ? 0 : k === "other_month" ? r.rows.filter((x) => x.other_month).length : r.rows.filter((x) => x.status === k).length;
          return (
            <button key={k} onClick={() => setView(k)} className={cn("rounded px-2 py-0.5 text-xs", view === k ? "bg-primary text-primary-foreground" : "bg-muted")}>
              {t} {n || ""}
            </button>
          );
        })}
      </div>
      <Card>
        <CardContent className="max-h-[65vh] overflow-auto p-2">
          {view === "open" || view === "cleared" ? (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background text-left text-muted-foreground">
                <tr>
                  <th>Side</th>
                  <th>Supplier</th>
                  <th>GSTIN</th>
                  <th>Invoice</th>
                  <th>Date</th>
                  <th className="text-right">Taxable</th>
                  <th className="text-right">Tax</th>
                  <th>Month</th>
                  <th>{view === "open" ? "Open for" : "Cleared"}</th>
                </tr>
              </thead>
              <tbody>
                {(view === "open" ? open.sort((a, b) => a.first_seen - b.first_seen) : r?.cleared ?? []).map((i) => (
                  <tr key={i.key} className="border-t">
                    <td>{i.side === "2b_only" ? "2B, not Tally" : "Tally, not 2B"}</td>
                    <td className="max-w-[12rem] truncate">{i.supplier}</td>
                    <td>{i.gstin}</td>
                    <td>{i.no}</td>
                    <td>{dmy(i.date)}</td>
                    <td className="text-right">{inr(i.taxable)}</td>
                    <td className="text-right">{inr(i.tax)}</td>
                    <td>{i.period}</td>
                    <td>{view === "open" ? `${age(i.first_seen)} day(s)${i.reopened ? " (open again)" : ""}` : i.cleared_how}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : !r ? (
            <p className="p-2 text-sm text-muted-foreground">Press &apos;Check now&apos; on the Tally PC.</p>
          ) : (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-background text-left text-muted-foreground">
                <tr>
                  <th>2B month</th>
                  <th>Supplier / ledger</th>
                  <th>GSTIN</th>
                  <th>Invoice</th>
                  <th>Inv. date</th>
                  <th className="text-right">Taxable</th>
                  <th className="text-right">Tax</th>
                  <th>In Tally</th>
                  <th>Note</th>
                  <th>Since</th>
                </tr>
              </thead>
              <tbody>
                {list!.map((x) => {
                  const d = x.doc,
                    t = x.tally;
                  const since = rec.items[x.key]?.first_seen;
                  return (
                    <tr key={x.key + (t?.guid ?? "")} className="border-t">
                      <td>{d?.period ?? ""}</td>
                      <td className="max-w-[12rem] truncate">{d?.supplier || t?.party}</td>
                      <td>{d?.gstin ?? t?.gstin}</td>
                      <td>{d?.invNo ?? t?.ref}</td>
                      <td>{dmy(d?.date ?? t?.date)}</td>
                      <td className="text-right">{inr(d?.taxable ?? t?.taxable)}</td>
                      <td className="text-right">{inr(d ? P.tax(d) : t ? P.tax(t) : 0)}</td>
                      <td>{t ? `${t.voucher_type} ${t.number} · ${dmy(t.date)}` : "—"}</td>
                      <td className="max-w-[18rem]">{x.why.join("; ")}</td>
                      <td>{since && (x.status === "2b_only" || x.status === "tally_only") ? `${age(since)} d` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {list && r && !list.length && <p className="p-2 text-sm text-muted-foreground">Nothing here.</p>}
        </CardContent>
      </Card>
    </div>
  );
}

// ── the pattern ─────────────────────────────────────────────────────────────

const RATES = ["0", "5", "12", "18", "28"];
// a jeweller's rates (Amrapali)
const JEWELLER_RATES = ["0", "0.25", "3", "5", "18"];

function Pattern() {
  const desk = useDesk();
  const pd = desk.purchase;
  const [p, setP] = useState<P.PPattern>(() => structuredClone(pd.pattern));
  const [days, setDays] = useState(180);
  const [busy, setBusy] = useState("");
  useEffect(() => setP(structuredClone(pd.pattern)), [pd.pattern]);
  const setRate = (rk: string, k: keyof P.RateLedgers, v: string) => setP({ ...p, rates: { ...p.rates, [rk]: { ...{ purchase: "", cgst: "", sgst: "", igst: "" }, ...p.rates[rk], [k]: v } } });
  const learn = async () => {
    setBusy("Starting");
    const r = await attempt(() => pd.learn(days, setBusy));
    setBusy("");
    if (r) toast.success(`${r.vouchers} purchase voucher(s) read (${dmy(r.from)} to ${dmy(r.to)}); learned from ${r.learned}.`);
  };
  const L = (v: string) => (v && !desk.ctx.ledgers.has(v) ? "border-destructive" : "");
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">How {desk.client.short} enters purchases in Tally</CardTitle>
        <CardDescription>Learned from {desk.client.short}&apos;s own purchase vouchers in Tally (Tally PC), or set here. A ledger name in red is not in Tally.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={!!busy} onClick={learn}>
            <RefreshCw className="mr-1 h-4 w-4" /> Learn from Tally&apos;s purchases of the last
          </Button>
          <Input className="h-8 w-20" type="number" value={days} onChange={(e) => setDays(Number(e.target.value) || 180)} /> days
          {pd.pattern.learned_from ? <span className="text-xs text-muted-foreground">Learned from {pd.pattern.learned_from} voucher(s)</span> : null}
          {!pd.patternSaved && <Badge variant="outline">Suggested from ledger names – not saved yet</Badge>}
          {busy && <span className="text-xs text-muted-foreground">{busy} …</span>}
        </div>
        <datalist id="sg-pall">
          {pd.ledgerNames("all").map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
        <div className="grid gap-2 sm:grid-cols-3">
          <label>
            Voucher type
            <Input value={p.voucher_type} onChange={(e) => setP({ ...p, voucher_type: e.target.value })} />
          </label>
          <label>
            Entered as
            <select className="block h-9 w-full rounded border bg-background px-2" value={p.mode} onChange={(e) => setP({ ...p, mode: e.target.value as P.PPattern["mode"] })}>
              <option value="accounting">Accounting invoice (ledger per GST rate)</option>
              <option value="item">Item invoice (stock items, quantities)</option>
            </select>
          </label>
          <label>
            Voucher number
            <select className="block h-9 w-full rounded border bg-background px-2" value={p.number} onChange={(e) => setP({ ...p, number: e.target.value as P.PPattern["number"] })}>
              <option value="invoice">Supplier&apos;s invoice no.</option>
              <option value="auto">Tally&apos;s own numbering</option>
            </select>
          </label>
          {(["freight_ledger", "tcs_ledger", "roundoff_ledger"] as const).map((k) => (
            <label key={k}>
              {k === "freight_ledger" ? "Freight ledger (blank = into purchase)" : k === "tcs_ledger" ? "TCS on purchase ledger" : "Round-off ledger"}
              <Input list="sg-pall" className={L(p[k])} value={p[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} />
            </label>
          ))}
          <label>
            Godown (item invoice)
            <Input value={p.godown} onChange={(e) => setP({ ...p, godown: e.target.value })} />
          </label>
          <label className="sm:col-span-2">
            Narration ({"{invoice_no} {date} {supplier}"})
            <Input value={p.narration_template} onChange={(e) => setP({ ...p, narration_template: e.target.value })} />
          </label>
        </div>
        {(p.stock_rule || desk.client.stockRule) && <StockRuleEditor rule={p.stock_rule} onChange={(r) => setP({ ...p, stock_rule: r })} />}
        <table className="w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th>GST %</th>
              <th>Purchase (in MP)</th>
              <th>Purchase (other state, IGST)</th>
              <th>Input CGST</th>
              <th>Input SGST</th>
              <th>Input IGST</th>
            </tr>
          </thead>
          <tbody>
            {[...new Set([...(desk.client.stockRule ? JEWELLER_RATES : RATES), ...Object.keys(p.rates)])].sort((a, b) => Number(a) - Number(b)).map((rk) => (
              <tr key={rk} className="border-t">
                <td className="pr-2">{rk}%</td>
                {(["purchase", "purchase_igst", "cgst", "sgst", "igst"] as const).map((k) => (
                  <td key={k} className="pr-1">
                    <Input list="sg-pall" className={cn("h-7 text-xs", L(p.rates[rk]?.[k] ?? ""))} value={p.rates[rk]?.[k] ?? ""} onChange={(e) => setRate(rk, k, e.target.value)} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex gap-2">
          <Button size="sm" onClick={() => attempt(() => pd.savePattern(p), "Pattern saved")}>
            Save pattern
          </Button>
          <Button size="sm" variant="outline" onClick={() => setP(P.suggestPattern(desk.ctx.masters?.ledgers ?? [], desk.ctx.tree, { ...P.DEFAULT_PATTERN, rates: {}, ...(p.stock_rule ? { stock_rule: p.stock_rule } : {}) }))}>
            Suggest again from ledger names
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
