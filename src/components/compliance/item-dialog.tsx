"use client";

import { uploadEach } from "./file-gstins";
import { useEffect, useRef, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { AlertTriangle, Check, ChevronDown, ChevronUp, CloudDownload, Download, FileSpreadsheet, FileUp, History, Loader2, Lock, Mail, Trash2, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EVENT_LABELS } from "./event-labels";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  apiError,
  ClientCell,
  DOC_KIND_LABELS,
  FIGURE_FIELDS,
  formatBytes,
  GSTR1A_FIGURES,
  longDate,
  rupees,
  runItemAction,
  SheetItem,
  STATUS_LABELS,
  statusClasses,
  TDS_SECTIONS,
  todayKey,
} from "./types";
import { uploadComplianceFile } from "./upload";
import { canDownloadFor } from "@/lib/gst-portal";
import { requiredReturnFiles } from "@/lib/compliance-files";
import { useGstDownloads } from "./gst-download-queue";
import { PortalDownloadDialog } from "./portal-download-panel";
import { GstChain } from "./gst-chain";
import {
  AddAdjustment,
  Adjustment,
  AdjustmentDraft,
  AdjustmentFields,
  AdjustmentList,
  draftReady,
  emptyDraft,
  FollowUpBanner,
  FollowUps,
} from "./adjustments";

interface Props {
  item: SheetItem;
  client: ClientCell;
  isManager: boolean;
  onClose: () => void;
  onChange: (item: SheetItem) => void;
}

interface Details {
  events: { id: string; action: string; remark: string | null; createdAt: string; user: { name: string } | null }[];
  reminders: { id: string; channel: string; sentTo: string; ok: boolean; error: string | null; sentAt: string; sentBy: { name: string } | null }[];
  adjustments: Adjustment[];
  // Last period's adjustments ticked "follow up next period"
  followUps: FollowUps | null;
  fee?: number | null;
}


// Reasons offered when an RCM/TDS line is skipped
const SKIP_REASONS = [
  "Not paid this month",
  "Paid by the client directly",
  "Payee changed",
  "Agreement ended / no longer paid",
  "Other",
];
const ENDED_REASON = "Agreement ended / no longer paid";

interface Staff {
  users: { id: string; name: string }[];
  me: { id: string; name: string; isAdmin: boolean };
}

let staffCache: Promise<Staff> | null = null;
function loadStaff() {
  staffCache ??= axios.get<Staff>("/api/compliance/staff").then(({ data }) => data);
  staffCache.catch(() => (staffCache = null));
  return staffCache;
}

function useStaff() {
  const [staff, setStaff] = useState<Staff | null>(null);
  useEffect(() => {
    loadStaff().then(setStaff).catch(() => undefined);
  }, []);
  return staff;
}

// "self" or a user id; completedById is the signed-in user unless Admin picks someone
interface SignOffValue {
  completedById: string | null;
  checkedById: string;
}

function initialSignOff(item: SheetItem): SignOffValue {
  return {
    completedById: item.completedBy?.id ?? null,
    checkedById: !item.checkedBy || item.selfChecked ? "self" : item.checkedBy.id,
  };
}

function signOffPayload(value: SignOffValue) {
  return { checkedById: value.checkedById, ...(value.completedById && { completedById: value.completedById }) };
}

function SignOff({ value, onChange, disabled }: { value: SignOffValue; onChange: (v: SignOffValue) => void; disabled: boolean }) {
  const staff = useStaff();
  if (!staff) return <p className="text-xs text-muted-foreground">Loading staff…</p>;
  const completedById = value.completedById ?? staff.me.id;
  const completerName = staff.users.find((u) => u.id === completedById)?.name ?? staff.me.name;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <div className="space-y-1">
        <Label className="text-xs">Completed by</Label>
        {staff.me.isAdmin ? (
          <Select value={completedById} onValueChange={(id) => onChange({ ...value, completedById: id })} disabled={disabled}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {staff.users.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}{u.id === staff.me.id ? " (you)" : ""}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : (
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">{completerName}</p>
        )}
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Checked by</Label>
        <Select value={value.checkedById} onValueChange={(checkedById) => onChange({ ...value, checkedById })} disabled={disabled}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="self">Self</SelectItem>
            {staff.users.filter((u) => u.id !== completedById).map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function signOffText(item: SheetItem) {
  if (!item.completedBy) return null;
  return `Completed by ${item.completedBy.name} · ${item.selfChecked || !item.checkedBy ? "self-checked" : `checked by ${item.checkedBy.name}`}`;
}

const numberOrNull = (value: string) => (value.trim() === "" ? null : Number(value));

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-2 rounded-md border p-3", className)}>
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

export function ItemDialog({ item, client, isManager, onClose, onChange }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [details, setDetails] = useState<Details | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  // Occasional steps (GSTR-1A, the fee) stay folded under "More options"
  const [showMore, setShowMore] = useState(false);
  const [portal, setPortal] = useState(false);
  const downloads = useGstDownloads();

  useEffect(() => {
    let cancelled = false;
    axios
      .get(`/api/compliance/items/${item.id}`)
      .then(({ data }) => !cancelled && setDetails(data))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [item.id, item.updatedAt]);

  const run = async (key: string, body: Record<string, unknown>, success?: string) => {
    setBusy(key);
    try {
      const updated = await runItemAction(item.id, body);
      onChange(updated);
      if (success) toast.success(success);
      return true;
    } catch (error) {
      toast.error(apiError(error));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const locked = !!item.lockReason;
  const readOnly = !item.canEdit;
  const open = item.status === "pending" || item.status === "data_received";
  const moreLabels = [
    item.kind === "GSTR1" && (item.status === "filed" || item.status === "completed") && "GSTR-1A",
    isManager && details && "fee" in details && item.kind !== "TDS_PAYMENT" && item.kind !== "GSTR1" && "fee",
  ].filter((l): l is string => !!l);
  const hasMore = moreLabels.length > 0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        {portal && <PortalDownloadDialog item={item} client={client} onClose={() => setPortal(false)} />}
        <DialogHeader>
          <DialogTitle className="flex flex-wrap items-center gap-2">
            {item.workTypeName} · {item.period}
            <span className={cn("rounded border px-2 py-0.5 text-xs font-medium", statusClasses(item))}>
              {STATUS_LABELS[item.status]}
            </span>
            {item.historical && <span className="rounded border px-2 py-0.5 text-xs">Past period</span>}
            {item.notByUs && <span className="rounded border border-violet-300 bg-violet-50 px-2 py-0.5 text-xs text-violet-900 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200">Not filed by us</span>}
          </DialogTitle>
          <DialogDescription>
            {client.name}
            {client.gstin ? ` · ${client.gstin}` : ""} · Due {longDate(item.dueDate)}
            {item.updatedBy ? ` · Last updated by ${item.updatedBy}` : ""}
          </DialogDescription>
        </DialogHeader>

        {readOnly && (
          <p className="rounded-md bg-muted p-2 text-sm">You can see this work, but only its team, Admins and Partners can change it.</p>
        )}
        {locked && open && (
          <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <Lock className="mt-0.5 h-4 w-4 shrink-0" /> Can&apos;t be filed yet: {item.lockReason}
          </p>
        )}
        {item.warning && open && (
          <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {item.warning}. You can still file it; the warning is kept in the history.
            </span>
          </p>
        )}
        {item.previousNotByUs.length > 0 && (
          <p className="flex items-start gap-2 rounded-md border border-violet-300 bg-violet-50 p-2 text-sm text-violet-900 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              Not filed by us last period:{" "}
              {item.previousNotByUs.map((p, i) => (
                <span key={i}>
                  {i > 0 ? "; " : ""}
                  <b>
                    {p.work} {p.period}
                  </b>
                  {p.note ? ` (${p.note})` : ""}
                </span>
              ))}
              . Check those returns before filing this one.
            </span>
          </p>
        )}
        {details?.followUps && <FollowUpBanner followUps={details.followUps} />}
        {signOffText(item) && <p className="text-xs text-muted-foreground">{signOffText(item)}</p>}
        {item.historical && item.filesMissing.length > 0 && (
          <p className="rounded-md border border-dashed p-2 text-xs text-muted-foreground">
            Past period: {item.filesMissing.join(" and ")} not attached yet. Add {item.filesMissing.length === 1 ? "it" : "them"} under Files.
          </p>
        )}
        {item.status === "filed" && item.missing.length > 0 && (
          <p className="rounded-md border border-sky-300 bg-sky-50 p-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
            Filed. It will be completed{item.kind !== "GSTR1" ? " (and sent to billing, if billable)" : ""} once these are done: {item.missing.join(", ")}.
          </p>
        )}

        <div className="space-y-3">
          {item.kind !== "TDS_PAYMENT" && <DataReceived item={item} disabled={readOnly} onChange={onChange} />}

          {(item.kind === "GSTR3B" || item.kind === "TDS_PAYMENT" || item.kind === "GENERIC") && open && (
            <TaxPayable item={item} disabled={readOnly} busy={busy} run={run} />
          )}

          {item.lines.length > 0 && (
            <Lines item={item} disabled={readOnly || item.status === "completed"} busy={busy} run={run} />
          )}

          {item.kind === "TDS_PAYMENT" ? (
            <TdsPayment item={item} disabled={readOnly} busy={busy} run={run} onChange={onChange} />
          ) : (
            <Filing item={item} disabled={readOnly || (locked && open)} busy={busy} run={run} />
          )}

          {details && (
            <Adjustments
              item={item}
              adjustments={details.adjustments}
              readOnly={readOnly}
              onChanged={(adjustments) => setDetails((d) => d && { ...d, adjustments })}
            />
          )}

          {item.needsCertificates && (item.status === "filed" || item.status === "completed") && (
            <Certificates item={item} client={client} disabled={readOnly} busy={busy} run={run} onChange={onChange} />
          )}

          {item.kind === "GSTR1" && !item.historical && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
              <span className="text-muted-foreground">
                {open
                  ? "Prepare the GSTR-1 in the workbench: registers to working, 3B summary and GST utility. Your work is saved, so you can stop and carry on later."
                  : "The final GSTR-1 working from the workbench, to view and download."}
              </span>
              <Button size="sm" variant={open ? "default" : "outline"} asChild data-showme="gstr1-workbench">
                <a href={`/api/compliance/gstr1-workbench/${item.id}/open`} target="_blank" rel="noopener">
                  <FileSpreadsheet className="mr-1 h-4 w-4" /> {open ? "Open GSTR-1 Workbench" : "View final working"}
                </a>
              </Button>
            </div>
          )}

          <GstChain item={item} />

          {downloads && canDownloadFor(item) && !readOnly && client.gstin && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
              <span className="text-muted-foreground">
                {item.kind === "GSTR1" ? "GSTR-1 PDF and JSON" : `GSTR-3B PDF and GSTR-2B JSON${item.frequency === "QUARTERLY" ? " (all three months)" : ""}`} from the GST portal, and any other missing files of the client.
              </span>
              <Button size="sm" variant="outline" onClick={() => setPortal(true)}>
                <CloudDownload className="mr-1 h-4 w-4" /> Download from portal
              </Button>
            </div>
          )}

          <Files item={item} client={client} disabled={readOnly} onChange={onChange} />

          {showMore && item.kind === "GSTR1" && (item.status === "filed" || item.status === "completed") && (
            <Gstr1A item={item} client={client} disabled={readOnly} busy={busy} run={run} onChange={onChange} />
          )}

          {item.kind !== "TDS_PAYMENT" && item.status !== "not_required" && (!readOnly || item.notByUs) && (
            <NotByUs item={item} disabled={readOnly} busy={busy} run={run} />
          )}

          {item.status === "completed" && !item.notByUs && item.kind !== "TDS_PAYMENT" && !readOnly && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
              <span>
                Completed{item.billStatus ? ` · bill ${item.billStatus === "draft" ? "waiting for the billing manager" : "in billing"}` : ""}.
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={busy !== null || (!!item.billStatus && item.billStatus !== "draft")}
                onClick={() => run("reopen", { action: "reopen" }, "Reopened")}
              >
                <Undo2 className="mr-1 h-4 w-4" /> Reopen
              </Button>
            </div>
          )}

          {showMore && isManager && details && "fee" in details && item.kind !== "TDS_PAYMENT" && item.kind !== "GSTR1" && (
            <Fee item={item} fee={details.fee ?? null} busy={busy} run={run} />
          )}

          {hasMore && (
            <Button variant="outline" size="sm" className="w-full" onClick={() => setShowMore((v) => !v)}>
              {showMore ? <ChevronUp className="mr-1 h-4 w-4" /> : <ChevronDown className="mr-1 h-4 w-4" />}
              {showMore ? "Fewer options" : `More options (${moreLabels.join(", ")})`}
            </Button>
          )}

          <div>
            <Button variant="ghost" size="sm" onClick={() => setShowHistory((s) => !s)}>
              <History className="mr-1 h-4 w-4" /> {showHistory ? "Hide history" : "History and reminders"}
            </Button>
            {showHistory && details && (
              <div className="mt-2 grid gap-3 text-xs sm:grid-cols-2">
                <div>
                  <p className="mb-1 font-semibold">History</p>
                  <ul className="space-y-1">
                    {details.events.map((e) => (
                      <li key={e.id}>
                        {new Date(e.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                        {EVENT_LABELS[e.action] ?? e.action}
                        {e.remark ? ` (${e.remark})` : ""}
                        {e.user ? ` · ${e.user.name}` : ""}
                      </li>
                    ))}
                    {details.events.length === 0 && <li className="text-muted-foreground">Nothing yet</li>}
                  </ul>
                </div>
                <div>
                  <p className="mb-1 font-semibold">Reminders</p>
                  <ul className="space-y-1">
                    {details.reminders.map((r) => (
                      <li key={r.id}>
                        {new Date(r.sentAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} ·{" "}
                        {r.channel === "WHATSAPP" ? "WhatsApp" : "Email"} to {r.sentTo}
                        {r.ok ? "" : ` – failed: ${r.error}`}
                        {r.sentBy ? ` · ${r.sentBy.name}` : ""}
                      </li>
                    ))}
                    {details.reminders.length === 0 && <li className="text-muted-foreground">None sent</li>}
                  </ul>
                </div>
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Run = (key: string, body: Record<string, unknown>, success?: string) => Promise<boolean>;

// Filed by the client (or someone else), not by us: the period is closed with
// a remark and no bill; its files can still be added and their figures used
function NotByUs({ item, disabled, busy, run }: { item: SheetItem; disabled: boolean; busy: string | null; run: Run }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [filedAt, setFiledAt] = useState(item.filedAt ?? "");
  const [arn, setArn] = useState(item.arn ?? "");
  const billed = !!item.billStatus && item.billStatus !== "draft";

  if (item.notByUs) {
    return (
      <div className="flex flex-wrap items-start justify-between gap-2 rounded-md border border-violet-300 bg-violet-50 p-3 text-sm text-violet-900 dark:border-violet-900 dark:bg-violet-950/40 dark:text-violet-200">
        <span>
          <b>Not filed by us</b>: {item.notByUsNote}. Closed without a bill; its files can still be added and their figures are used.
        </span>
        {!disabled && (
          <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => confirm("Undo \"not filed by us\"? The period goes back to filed (and to billing when completed) or open.") && run("not_by_us_undo", { action: "not_by_us_undo" }, "Undone")}>
            <Undo2 className="mr-1 h-4 w-4" /> Undo
          </Button>
        )}
      </div>
    );
  }
  if (!open) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed p-3 text-sm">
        <span className="text-muted-foreground">Filed by the client or someone else, not by us? Close it with a remark and no bill.</span>
        <Button variant="outline" size="sm" disabled={disabled || billed} title={billed ? "Its bill is already in billing" : undefined} onClick={() => setOpen(true)}>
          Not filed by us
        </Button>
      </div>
    );
  }
  return (
    <Section title="Not filed by us">
      <div className="space-y-2 text-sm">
        <p className="text-muted-foreground">
          The period is closed without a bill{item.billStatus === "draft" ? " (its draft bill is removed)" : ""}, with no reminders. Its return files can still be uploaded and their figures go into the GST working and GSTR-9.
        </p>
        <div className="space-y-1">
          <Label>Remark (who filed it and why)</Label>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="e.g. Filed by the client's accountant; we file from November" autoFocus />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="space-y-1">
            <Label>Filed on (if known)</Label>
            <Input type="date" value={filedAt} max={todayKey()} onChange={(e) => setFiledAt(e.target.value)} />
          </div>
          <div className="min-w-48 flex-1 space-y-1">
            <Label>ARN (if known)</Label>
            <Input value={arn} onChange={(e) => setArn(e.target.value)} maxLength={50} />
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            disabled={disabled || busy !== null || note.trim().length < 3}
            onClick={async () => {
              if (await run("not_by_us", { action: "not_by_us", note: note.trim(), filedAt: filedAt || null, arn: arn.trim() || null }, "Marked not filed by us")) setOpen(false);
            }}
          >
            {busy === "not_by_us" ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Check className="mr-1 h-4 w-4" />} Mark not filed by us
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      </div>
    </Section>
  );
}

function DataReceived({ item, disabled, onChange }: { item: SheetItem; disabled: boolean; onChange: (i: SheetItem) => void }) {
  const [saving, setSaving] = useState(false);
  const received = !!item.dataReceivedAt;
  const toggle = async () => {
    setSaving(true);
    try {
      const { data } = await axios.post("/api/compliance/items/bulk", {
        itemIds: [item.id],
        action: received ? "undo_data_received" : "data_received",
      });
      if (data.items[0]) onChange(data.items[0]);
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <label className="flex items-center gap-2 rounded-md border p-3 text-sm">
      <Checkbox checked={received} disabled={disabled || saving} onCheckedChange={toggle} />
      Data received from the client
      {item.dataReceivedAt && <span className="text-muted-foreground">on {longDate(item.dataReceivedAt)}</span>}
      {saving && <Loader2 className="h-4 w-4 animate-spin" />}
    </label>
  );
}

function TaxPayable({ item, disabled, busy, run }: { item: SheetItem; disabled: boolean; busy: string | null; run: Run }) {
  const [value, setValue] = useState(item.taxPayable !== null ? String(item.taxPayable) : "");
  const changed = numberOrNull(value) !== item.taxPayable;
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border p-3">
      <div className="space-y-1">
        <Label htmlFor="tax-payable">Tax payable (used in the reminder message)</Label>
        <Input id="tax-payable" type="number" min={0} className="w-48" value={value} disabled={disabled} onChange={(e) => setValue(e.target.value)} />
      </div>
      <Button size="sm" variant="outline" disabled={disabled || !changed || busy !== null} onClick={() => run("tax", { action: "tax_payable", amount: numberOrNull(value) }, "Saved")}>
        {busy === "tax" && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save
      </Button>
    </div>
  );
}

function Lines({ item, disabled, busy, run }: { item: SheetItem; disabled: boolean; busy: string | null; run: Run }) {
  const [amounts, setAmounts] = useState<Record<string, string>>(
    Object.fromEntries(item.lines.map((l) => [l.id, l.taxAmount !== null ? String(l.taxAmount) : ""]))
  );
  const [skipping, setSkipping] = useState<string | null>(null);
  const title = item.kind === "GSTR3B" ? "RCM to pay this period" : "TDS to deduct and pay this month";
  const closes = item.kind === "GSTR3B" ? "The return can't be marked filed" : "The month can't be closed";
  return (
    <Section title={title}>
      <p className="text-xs text-muted-foreground">Confirm each line with the amount, or skip it with a reason. {closes} while a line is open.</p>
      <ul className="space-y-2">
        {item.lines.map((line) => (
          <li key={line.id} className="space-y-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-48 flex-1">
                {line.label} <span className="text-muted-foreground">@ {line.ratePercent}%</span>
                {line.fixed && line.baseAmount !== null && <span className="text-muted-foreground"> on {rupees(line.baseAmount)}</span>}
              </span>
              {line.status === "pending" ? (
                <>
                  <Input
                    type="number"
                    min={0}
                    placeholder="Tax amount"
                    className="w-32"
                    value={amounts[line.id] ?? ""}
                    disabled={disabled}
                    onChange={(e) => setAmounts((a) => ({ ...a, [line.id]: e.target.value }))}
                  />
                  <Button
                    size="sm"
                    disabled={disabled || busy !== null || numberOrNull(amounts[line.id] ?? "") === null}
                    onClick={() => run(`line-${line.id}`, { action: "line", lineId: line.id, status: "confirmed", taxAmount: numberOrNull(amounts[line.id] ?? "") })}
                  >
                    <Check className="mr-1 h-4 w-4" /> Confirm
                  </Button>
                  <Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => setSkipping((s) => (s === line.id ? null : line.id))}>
                    Skip
                  </Button>
                </>
              ) : (
                <>
                  <span className={line.status === "confirmed" ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"}>
                    {line.status === "confirmed" ? `✓ ${rupees(line.taxAmount)}` : `Skipped${line.note ? `: ${line.note}` : ""}`}
                    {line.resolvedBy && <span className="text-xs text-muted-foreground"> · {line.resolvedBy}</span>}
                  </span>
                  {!disabled && (
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => run(`line-${line.id}`, { action: "line", lineId: line.id, status: "pending" })}>
                      <Undo2 className="h-4 w-4" />
                    </Button>
                  )}
                </>
              )}
            </div>
            {skipping === line.id && line.status === "pending" && (
              <SkipForm
                busy={busy !== null}
                onCancel={() => setSkipping(null)}
                onSkip={async (note, stopObligation) => {
                  const ok = await run(`line-${line.id}`, { action: "line", lineId: line.id, status: "skipped", note, stopObligation }, "Skipped");
                  if (ok) setSkipping(null);
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function SkipForm({ busy, onCancel, onSkip }: { busy: boolean; onCancel: () => void; onSkip: (note: string, stop: boolean) => void }) {
  const [reason, setReason] = useState(SKIP_REASONS[0]);
  const [detail, setDetail] = useState("");
  const [stop, setStop] = useState(true);
  const note = (reason === "Other" ? detail : detail.trim() ? `${reason}: ${detail.trim()}` : reason).trim();
  return (
    <div className="space-y-2 rounded-md bg-muted/40 p-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <Select value={reason} onValueChange={setReason}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {SKIP_REASONS.map((r) => <SelectItem key={r} value={r}>{r}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input
          placeholder={reason === "Other" ? "Why is it skipped this time?" : "Details (optional)"}
          maxLength={250}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
        />
      </div>
      {reason === ENDED_REASON && (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox checked={stop} onCheckedChange={(c) => setStop(c === true)} /> Stop this monthly payment from this period
        </label>
      )}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || note.length < 3} onClick={() => onSkip(note, reason === ENDED_REASON && stop)}>
          Skip with this reason
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

function FigureInputs({
  fields,
  values,
  setValues,
  disabled,
}: {
  fields: { key: string; label: string }[];
  values: Record<string, string>;
  setValues: (fn: (v: Record<string, string>) => Record<string, string>) => void;
  disabled: boolean;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {fields.map((f) => (
        <div key={f.key} className="space-y-1">
          <Label className="text-xs">{f.label}</Label>
          <Input type="number" value={values[f.key] ?? ""} disabled={disabled} onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))} />
        </div>
      ))}
    </div>
  );
}

// GST figures are read from the uploaded returns (Compliance → GST working), not typed in
const readFromFiles = (kind: string) => kind === "GSTR1" || kind === "GSTR3B";

function ReadFigures({ item, fields }: { item: SheetItem; fields: { key: string; label: string }[] }) {
  const shown = fields.filter((f) => item.figures[f.key] !== undefined);
  return (
    <p className="text-xs text-muted-foreground">
      {shown.length
        ? <>From the uploaded returns: {shown.map((f) => `${f.label} ${rupees(item.figures[f.key])}`).join(" · ")}</>
        : "Figures are read from the uploaded return files (JSON and PDF); none uploaded yet."}
    </p>
  );
}

function figuresPayload(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, Number(v)]));
}

function Filing({ item, disabled, busy, run }: { item: SheetItem; disabled: boolean; busy: string | null; run: Run }) {
  const fields = readFromFiles(item.kind) ? [] : FIGURE_FIELDS[item.kind] ?? [];
  const [filedAt, setFiledAt] = useState(item.filedAt ?? todayKey());
  const [arn, setArn] = useState(item.arn ?? "");
  const [isNil, setIsNil] = useState(item.isNil === true);
  const [values, setValues] = useState<Record<string, string>>(
    Object.fromEntries(fields.map((f) => [f.key, item.figures[f.key] !== undefined ? String(item.figures[f.key]) : ""]))
  );
  const [signOff, setSignOff] = useState(() => initialSignOff(item));
  const [adjustment, setAdjustment] = useState<AdjustmentDraft>(emptyDraft);
  const filed = item.status === "filed" || item.status === "completed";
  const closed = item.status === "completed" || item.status === "not_required";
  const arnLabel = item.kind === "TDS_RETURN" ? "Token / RRR number" : "ARN / acknowledgement number";

  if (item.status === "not_required") {
    return <Section title="Filing"><p className="text-sm">Not required for this period (no challans in the quarter).</p></Section>;
  }

  return (
    <Section title={filed ? "Filing details" : "Mark as filed"}>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <Label className="text-xs">Filing date</Label>
          <Input type="date" max={todayKey()} value={filedAt} disabled={disabled || closed} onChange={(e) => setFiledAt(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{arnLabel}{item.kind === "TDS_RETURN" ? "" : " (optional)"}</Label>
          <Input value={arn} maxLength={50} disabled={disabled || closed} onChange={(e) => setArn(e.target.value)} />
        </div>
      </div>
      {(item.kind === "GSTR1" || item.kind === "GSTR3B" || item.kind === "GENERIC") && (
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={isNil} disabled={disabled || closed} onCheckedChange={(c) => setIsNil(c === true)} /> Nil return
        </label>
      )}
      {!closed && !item.historical && <SignOff value={signOff} onChange={setSignOff} disabled={disabled} />}
      {readFromFiles(item.kind) && <ReadFigures item={item} fields={FIGURE_FIELDS[item.kind] ?? []} />}
      {fields.length > 0 && (
        <>
          <p className="text-xs text-muted-foreground">
            {item.kind === "TDS_RETURN" ? "Return figures (needed to mark it filed):" : "Figures for the reconciliation (optional, can be added later):"}
          </p>
          <FigureInputs fields={fields} values={values} setValues={setValues} disabled={disabled} />
        </>
      )}
      {!filed && (
        <div className="space-y-1">
          <Label className="text-xs">Adjustments made in this return (optional, kept on the client&apos;s page; not sent to the client)</Label>
          <AdjustmentFields value={adjustment} onChange={setAdjustment} disabled={disabled} />
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {!closed && (
          <Button
            size="sm"
            disabled={disabled || busy !== null || !filedAt || (adjustment.body.trim() !== "" && !draftReady(adjustment))}
            onClick={async () => {
              const ok = await run(
                "file",
                {
                  action: "file",
                  filedAt,
                  arn: arn.trim() || null,
                  isNil,
                  figures: figuresPayload(values),
                  ...(!item.historical && signOffPayload(signOff)),
                  ...(!filed && draftReady(adjustment) && { adjustment: { body: adjustment.body.trim(), followUp: adjustment.followUp } }),
                },
                filed ? "Saved" : "Marked filed"
              );
              if (ok) setAdjustment(emptyDraft);
            }}
          >
            {busy === "file" && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {filed ? "Save filing details" : "Mark filed"}
          </Button>
        )}
        {closed && fields.length > 0 && (
          <Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => run("figures", { action: "figures", figures: figuresPayload(values) }, "Figures saved")}>
            Save figures
          </Button>
        )}
        {item.status === "filed" && (
          <Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => run("undo", { action: "undo_filed" }, "Set back")}>
            <Undo2 className="mr-1 h-4 w-4" /> Not filed yet
          </Button>
        )}
      </div>
    </Section>
  );
}

// Adjustments noted for this period. While it is still to be filed they are
// written in "Mark as filed"; after that (and for TDS months) added here.
function Adjustments({
  item,
  adjustments,
  readOnly,
  onChanged,
}: {
  item: SheetItem;
  adjustments: Adjustment[];
  readOnly: boolean;
  onChanged: (list: Adjustment[]) => void;
}) {
  const open = item.status === "pending" || item.status === "data_received";
  const canAdd = !readOnly && (!open || item.kind === "TDS_PAYMENT");
  if (adjustments.length === 0 && !canAdd) return null;
  return (
    <Section title="Adjustments in this return">
      {adjustments.length > 0 ? (
        <AdjustmentList adjustments={adjustments} readOnly={readOnly} onChanged={onChanged} />
      ) : (
        <p className="text-xs text-muted-foreground">None noted. Add one if anything was adjusted in this return; it is kept on the client&apos;s page.</p>
      )}
      {canAdd && <AddAdjustment key={adjustments.length} itemId={item.id} onAdded={onChanged} />}
    </Section>
  );
}

function Gstr1A({ item, client, disabled, busy, run, onChange }: { item: SheetItem; client: ClientCell; disabled: boolean; busy: string | null; run: Run; onChange: (i: SheetItem) => void }) {
  const [filed, setFiled] = useState(item.gstr1aFiled);
  const [filedAt, setFiledAt] = useState(item.gstr1aFiledAt ?? todayKey());
  const [arn, setArn] = useState(item.gstr1aArn ?? "");
  const save = () => run("1a", { action: "gstr1a", filed, filedAt: filed ? filedAt : null, arn: arn.trim() || null }, "GSTR-1A saved");
  return (
    <Section title="GSTR-1A (only if filed this period)">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={filed} disabled={disabled} onCheckedChange={(c) => setFiled(c === true)} /> GSTR-1A filed for this period
      </label>
      {filed && (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="space-y-1">
              <Label className="text-xs">Filing date</Label>
              <Input type="date" max={todayKey()} value={filedAt} disabled={disabled} onChange={(e) => setFiledAt(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">ARN (optional)</Label>
              <Input value={arn} disabled={disabled} onChange={(e) => setArn(e.target.value)} />
            </div>
          </div>
          <ReadFigures item={item} fields={GSTR1A_FIGURES} />
          <FileButtons item={item} client={client} kinds={["GSTR1A_PDF", "GSTR1A_JSON"]} disabled={disabled} onChange={onChange} />
        </>
      )}
      <Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={save}>
        {busy === "1a" && <Loader2 className="mr-1 h-4 w-4 animate-spin" />} Save GSTR-1A
      </Button>
    </Section>
  );
}

function TdsPayment({ item, disabled, busy, run, onChange }: { item: SheetItem; disabled: boolean; busy: string | null; run: Run; onChange: (i: SheetItem) => void }) {
  const [form, setForm] = useState({ section: "192", bsrCode: "", challanDate: todayKey(), serialNo: "", amount: "" });
  const [signOff, setSignOff] = useState(() => initialSignOff(item));
  const closed = item.status === "completed";
  const total = item.challans.reduce((s, c) => s + c.amount, 0);
  const addChallan = async () => {
    const ok = await run("challan", { action: "challan_add", ...form, amount: Number(form.amount) }, "Challan added");
    if (ok) setForm((f) => ({ ...f, bsrCode: "", serialNo: "", amount: "" }));
  };
  return (
    <Section title="TDS paid this month">
      {!closed && <DataReceived item={item} disabled={disabled} onChange={onChange} />}
      {item.challans.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {item.challans.map((c) => (
            <li key={c.id} className="flex items-center gap-2">
              <span className="flex-1">
                {c.section} · {rupees(c.amount)} · {longDate(c.challanDate)}
                {c.bsrCode ? ` · BSR ${c.bsrCode}` : ""}
                {c.serialNo ? ` · No. ${c.serialNo}` : ""}
              </span>
              {!closed && !disabled && (
                <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => run("challan", { action: "challan_remove", challanId: c.id })}>
                  <X className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
          <li className="font-medium">Total {rupees(total)}</li>
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{item.noTds ? "No TDS this month." : "No challans yet."}</p>
      )}
      {!closed && (
        <div className="grid gap-2 rounded-md bg-muted/40 p-2 sm:grid-cols-5">
          <Select value={form.section} onValueChange={(section) => setForm((f) => ({ ...f, section }))} disabled={disabled}>
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              {TDS_SECTIONS.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
            </SelectContent>
          </Select>
          <Input type="number" placeholder="Amount" value={form.amount} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} />
          <Input type="date" value={form.challanDate} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, challanDate: e.target.value }))} />
          <Input placeholder="BSR code" maxLength={7} value={form.bsrCode} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, bsrCode: e.target.value }))} />
          <div className="flex gap-2">
            <Input placeholder="Challan no." value={form.serialNo} disabled={disabled} onChange={(e) => setForm((f) => ({ ...f, serialNo: e.target.value }))} />
            <Button size="sm" disabled={disabled || busy !== null || !form.amount} onClick={addChallan}>Add</Button>
          </div>
        </div>
      )}
      {!closed && !item.historical && <SignOff value={signOff} onChange={setSignOff} disabled={disabled} />}
      <div className="flex flex-wrap gap-2">
        {closed ? (
          <Button size="sm" variant="outline" disabled={disabled || busy !== null} onClick={() => run("close", { action: "tds_reopen" }, "Reopened")}>
            <Undo2 className="mr-1 h-4 w-4" /> Reopen month
          </Button>
        ) : (
          <>
            <Button size="sm" disabled={disabled || busy !== null || item.challans.length === 0} onClick={() => run("close", { action: "tds_close", noTds: false, ...signOffPayload(signOff) }, "Month closed")}>
              Close month (TDS paid)
            </Button>
            <Button size="sm" variant="outline" disabled={disabled || busy !== null || item.challans.length > 0} onClick={() => run("close", { action: "tds_close", noTds: true, ...signOffPayload(signOff) }, "Marked no TDS")}>
              No TDS this month
            </Button>
          </>
        )}
      </div>
    </Section>
  );
}

function Certificates({ item, client, disabled, busy, run, onChange }: { item: SheetItem; client: ClientCell; disabled: boolean; busy: string | null; run: Run; onChange: (i: SheetItem) => void }) {
  const [date, setDate] = useState(item.certRequestedAt ?? todayKey());
  const [requestNo, setRequestNo] = useState(item.certRequestNo ?? "");
  const [to, setTo] = useState(client.email ?? "");
  const [sending, setSending] = useState(false);
  const certs = item.documents.filter((d) => d.kind === "CERTIFICATE");
  const name = item.workTypeName.includes("24Q") ? "Form 16" : "Form 16A";
  const closed = item.status === "completed";

  const email = async () => {
    setSending(true);
    try {
      const { data } = await axios.post("/api/compliance/documents/email", {
        docIds: certs.map((c) => c.id),
        to,
        certificateItemId: item.id,
      });
      if (data.item) onChange(data.item);
      toast.success(`${name} emailed`);
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setSending(false);
    }
  };

  return (
    <Section title={`${name}: request, attach and email`}>
      <ol className="space-y-3 text-sm">
        <li className="space-y-1">
          <p className="font-medium">1. Requested on TRACES {item.certRequestedAt && <span className="text-emerald-700 dark:text-emerald-400">✓ {longDate(item.certRequestedAt)}</span>}</p>
          {!item.certRequestedAt ? (
            <div className="flex flex-wrap gap-2">
              <Input type="date" className="w-40" max={todayKey()} value={date} disabled={disabled} onChange={(e) => setDate(e.target.value)} />
              <Input placeholder="Request number" className="w-44" value={requestNo} disabled={disabled} onChange={(e) => setRequestNo(e.target.value)} />
              <Button size="sm" disabled={disabled || busy !== null} onClick={() => run("cert", { action: "cert_requested", date, requestNo: requestNo.trim() || null }, "Request noted")}>
                Mark requested
              </Button>
            </div>
          ) : (
            !closed && !disabled && !item.certEmailedAt && (
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => run("cert", { action: "cert_undo" })}>
                <Undo2 className="mr-1 h-4 w-4" /> Undo
              </Button>
            )
          )}
          {item.certRequestNo && <p className="text-xs text-muted-foreground">Request no. {item.certRequestNo}</p>}
        </li>
        <li className="space-y-1">
          <p className="font-medium">2. Downloaded and attached {certs.length > 0 && <span className="text-emerald-700 dark:text-emerald-400">✓ {certs.length} file(s)</span>}</p>
          {!closed && <FileButtons item={item} client={client} kinds={["CERTIFICATE"]} disabled={disabled || !item.certRequestedAt} onChange={onChange} multiple />}
        </li>
        <li className="space-y-1">
          <p className="font-medium">
            3. Emailed to the client{" "}
            {item.certEmailedAt && <span className="text-emerald-700 dark:text-emerald-400">✓ {longDate(item.certEmailedAt)} to {item.certEmailedTo}</span>}
          </p>
          {!item.certEmailedAt && (
            <div className="flex flex-wrap gap-2">
              <Input className="min-w-64 flex-1" placeholder="Client email (several: separate with commas)" value={to} disabled={disabled} onChange={(e) => setTo(e.target.value)} />
              <Button size="sm" disabled={disabled || sending || certs.length === 0 || !item.certRequestedAt || !to.trim()} onClick={email}>
                {sending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Mail className="mr-1 h-4 w-4" />} Email {name}
              </Button>
            </div>
          )}
        </li>
      </ol>
    </Section>
  );
}

function FileButtons({
  item,
  client,
  kinds,
  disabled,
  onChange,
  multiple,
}: {
  item: SheetItem;
  client: ClientCell;
  kinds: string[];
  disabled: boolean;
  onChange: (i: SheetItem) => void;
  multiple?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState(kinds[0]);
  const [uploading, setUploading] = useState(false);
  const pick = (k: string) => {
    setKind(k);
    inputRef.current?.click();
  };
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      let latest: SheetItem | null = null;
      const filed: string[] = [];
      const { added, problems } = await uploadEach(
        Array.from(files),
        async (file) => {
          const result = await uploadComplianceFile(file, { clientId: client.id, itemId: item.id, kind });
          latest = result.item ?? latest;
          if (result.filed) filed.push(result.filed);
        },
        (error) => (error instanceof Error && !axios.isAxiosError(error) ? error.message : apiError(error))
      );
      if (latest) onChange(latest);
      if (added) toast.success([added === 1 ? "File added" : `${added} files added`, ...filed].join(". "));
      if (problems.length) toast.error(`Not uploaded: ${problems.join("; ")}`, { duration: 15_000 });
    } catch (error) {
      toast.error(error instanceof Error && !axios.isAxiosError(error) ? error.message : apiError(error));
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };
  const accept = kind.endsWith("JSON") ? ".json" : kind === "OTHER" ? ".pdf,.json,.xlsx,.xls,.csv,.zip,.jpg,.jpeg,.png" : ".pdf,.zip";
  return (
    <div className="flex flex-wrap gap-2">
      <input ref={inputRef} type="file" className="hidden" accept={accept} multiple={multiple} onChange={(e) => upload(e.target.files)} />
      {kinds.map((k) => (
        <Button key={k} size="sm" variant="outline" disabled={disabled || uploading} onClick={() => pick(k)}>
          {uploading && kind === k ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <FileUp className="mr-1 h-4 w-4" />}
          Add {DOC_KIND_LABELS[k]}
        </Button>
      ))}
    </div>
  );
}

function Files({ item, client, disabled, onChange }: { item: SheetItem; client: ClientCell; disabled: boolean; onChange: (i: SheetItem) => void }) {
  const [removing, setRemoving] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [to, setTo] = useState(client.email ?? "");
  const [sending, setSending] = useState(false);
  const kinds = [
    ...(item.kind !== "TDS_PAYMENT" ? ["RETURN_PDF"] : []),
    ...(item.requireJson || item.kind === "GSTR1" ? ["RETURN_JSON"] : []),
    ...(item.kind === "GSTR3B" ? ["GSTR2B_JSON"] : []),
    ...(item.kind === "TDS_PAYMENT" ? ["CHALLAN"] : []),
    "OTHER",
  ];
  const remove = async (id: string) => {
    if (!window.confirm("Remove this file?")) return;
    setRemoving(id);
    try {
      const { data } = await axios.delete(`/api/compliance/documents/${id}`);
      if (data.item) onChange(data.item);
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setRemoving(null);
    }
  };
  const email = async () => {
    setSending(true);
    try {
      await axios.post("/api/compliance/documents/email", { docIds: selected, to });
      toast.success("Emailed");
      setSelected([]);
    } catch (error) {
      toast.error(apiError(error));
    } finally {
      setSending(false);
    }
  };
  const files = requiredReturnFiles(item, item.isNil);
  const needed = [files.pdf && "Return PDF", files.json && "Return JSON"].filter(Boolean).join(" and ");
  return (
    <Section title="Files">
      {needed && item.kind !== "TDS_PAYMENT" && <p className="text-xs text-muted-foreground">Needed after filing: {needed}.</p>}
      {item.documents.length > 0 && (
        <ul className="space-y-1 text-sm">
          {item.documents.map((d) => (
            <li key={d.id} className="flex items-center gap-2">
              <Checkbox
                checked={selected.includes(d.id)}
                onCheckedChange={(c) => setSelected((s) => (c === true ? [...s, d.id] : s.filter((id) => id !== d.id)))}
                aria-label="Select to email"
              />
              <span className="flex-1 truncate">
                <span className="text-muted-foreground">{DOC_KIND_LABELS[d.kind]}:</span> {d.fileName} <span className="text-xs text-muted-foreground">({formatBytes(d.size)})</span>
              </span>
              <Button asChild size="sm" variant="ghost">
                <a href={`/api/compliance/documents/${d.id}`} target="_blank" rel="noreferrer" aria-label="Download">
                  <Download className="h-4 w-4" />
                </a>
              </Button>
              {!disabled && (item.status !== "completed" || item.historical) && (
                <Button size="sm" variant="ghost" disabled={removing === d.id} onClick={() => remove(d.id)} aria-label="Remove">
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-64 flex-1" placeholder="Client email" value={to} onChange={(e) => setTo(e.target.value)} />
          <Button size="sm" disabled={sending || !to.trim()} onClick={email}>
            {sending ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Mail className="mr-1 h-4 w-4" />} Email {selected.length} file(s)
          </Button>
        </div>
      )}
      {(item.status !== "completed" || item.historical || item.notByUs) && <FileButtons item={item} client={client} kinds={kinds} disabled={disabled} onChange={onChange} />}
    </Section>
  );
}

function Fee({ item, fee, busy, run }: { item: SheetItem; fee: number | null; busy: string | null; run: Run }) {
  const [value, setValue] = useState(fee !== null ? String(fee) : "");
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-md border border-dashed p-3">
      <div className="space-y-1">
        <Label className="text-xs">Fee for this period only (Admins and Partners; leave empty to use the client&apos;s fee)</Label>
        <Input type="number" min={0} className="w-40" value={value} onChange={(e) => setValue(e.target.value)} disabled={item.status === "completed"} />
      </div>
      <Button size="sm" variant="outline" disabled={busy !== null || item.status === "completed"} onClick={() => run("fee", { action: "fee", fee: numberOrNull(value) }, "Fee saved")}>
        Save fee
      </Button>
    </div>
  );
}
