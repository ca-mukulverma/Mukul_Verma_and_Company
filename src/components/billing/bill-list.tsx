"use client";

import { remarkWithParty } from "@/lib/bill-work-party";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import axios from "axios";
import { format } from "date-fns";
import { toast } from "sonner";
import { Ban, BookOpen, CheckCheck, Copy, History, Mail, IndianRupee, Loader2, MoreVertical, Pencil, RotateCcw, Search, Send, Undo2, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { BillTypeSelect, billTypeShortLabel } from "./bill-type-select";
import { useDebounce } from "@/hooks/use-debounce";
import { cn } from "@/lib/utils";
import {
  BILL_STATUS_LABELS,
  BILL_TYPE_LABELS,
  BillStatusValue,
  CompanyValue,
  EDITABLE_BILL_STATUSES,
  formatRupees,
  gstAmount,
  MvcBillTypeValue,
} from "@/lib/billing-constants";
import { CompanyBadge } from "./company-select";
import { EmailStatus } from "./email-status";
import { EmailBillsDialog, MAX_EMAIL_BILLS } from "./bill-email-dialog";
import { BillReturnBadge, BillReturnNotice } from "./bill-return-notice";
import { WaitingChip, billWhereabouts } from "./bill-progress";
import {
  BillDialog,
  EditAmountDialog,
  IncomeLedgerDialog,
  EditDetailsDialog,
  EnterAmountDialog,
  HistoryDialog,
  NoBillingDialog,
  PARTY_EDITABLE_STATUSES,
  PartyLedgerDialog,
  partyLedgerSourceText,
  RemarkDialog,
  RequestAmountDialog,
} from "./bill-dialogs";
import { apiErrorMessage, BatchResult, Bill, billParty, BulkAction, runBillAction, runBulk, runBulkApproval } from "./bill-types";

// manage  – billing manager's bills of one company
// final   – Admin's final approval queue (all companies)
// amounts – bills sent to the user for the amount
// mine    – work the user logged or completed
export type BillListMode = "manage" | "final" | "amounts" | "mine";

const STATUS_STYLES: Record<BillStatusValue, string> = {
  draft: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300",
  awaiting_amount: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  amount_entered: "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
  manager_approved: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300",
  approved: "bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300",
  cancelled: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
  not_billable: "bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400",
};

// Status filters shown to billing managers
const MANAGE_FILTERS: { value: string; label: string }[] = [
  { value: "draft", label: "New – to bill" },
  { value: "returned", label: "Sent back" },
  { value: "awaiting_amount", label: "With partners" },
  { value: "amount_entered", label: "To approve" },
  { value: "manager_approved", label: "With Admin" },
  { value: "not_billable", label: "Not billable" },
  { value: "all", label: "All" },
];

export function BillStatusBadge({ status }: { status: BillStatusValue }) {
  return <Badge variant="outline" className={cn("border-0", STATUS_STYLES[status])}>{BILL_STATUS_LABELS[status]}</Badge>;
}

export function BillList({
  mode,
  company,
  counts,
  onChanged,
  onLogAgain,
}: {
  mode: BillListMode;
  company?: CompanyValue;
  counts?: Record<string, number>;
  // "My entries": fill the Log work form with an earlier entry
  onLogAgain?: (bill: Bill) => void;
  // Called after any change so the page can refresh its counts
  onChanged?: () => void;
}) {
  const [status, setStatus] = useState(
    mode === "manage" ? "draft" : mode === "amounts" ? "awaiting_amount" : mode === "final" ? "manager_approved" : "all"
  );
  // The billing manager's last filter is kept for next time, on this device
  const filterKey = mode === "manage" ? `billing-filter-${company ?? "all"}` : null;
  useEffect(() => {
    if (!filterKey) return;
    try {
      const saved = window.localStorage.getItem(filterKey);
      if (saved && MANAGE_FILTERS.some((f) => f.value === saved)) setStatus(saved);
    } catch {
      // Storage blocked: start from the default filter
    }
  }, [filterKey]);
  const chooseStatus = (value: string) => {
    setStatus(value);
    try {
      if (filterKey) window.localStorage.setItem(filterKey, value);
    } catch {
      // Not remembered; nothing else depends on it
    }
  };
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounce(search, 300);
  const [bills, setBills] = useState<Bill[] | null>(null);
  const [total, setTotal] = useState(0);
  // Company profiles' income ledger for bills without their own, by bill type
  const [defaultLedgers, setDefaultLedgers] = useState<Record<string, string>>({});
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<{ bill: Bill; dialog: BillDialog } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [approving, setApproving] = useState(false);
  // Amounts typed straight into the cards of "Awaiting my amount", by bill
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [savingAmounts, setSavingAmounts] = useState(false);
  // Bills just given final approval, to email to their parties
  const [emailIds, setEmailIds] = useState<string[] | null>(null);
  // A notification opens the bill it is about (…&bill=<id>)
  const focusBillId = useSearchParams().get("bill");
  const focused = useRef<string | null>(null);

  // Bills that can be approved together: the manager's "amount entered" list
  // and Admin's final approval queue
  const approvalAction =
    mode === "final" ? "final_approve" : mode === "manage" && status === "amount_entered" ? "manager_approve" : null;
  // New and sent-back bills: set the type of, or send for the amount, several at once
  const bulkSteps = mode === "manage" && ["draft", "returned", "awaiting_amount"].includes(status);
  const selectable = !!approvalAction || bulkSteps;

  const load = useCallback(async () => {
    try {
      const response = await axios.get("/api/bills", {
        params: {
          view: mode === "final" ? "manage" : mode,
          company,
          status,
          search: debouncedSearch || undefined,
          page,
        },
      });
      setBills(response.data.bills);
      setTotal(response.data.total);
      setDefaultLedgers(response.data.defaultIncomeLedgers ?? {});
      setSelected(new Set());
    } catch (error) {
      toast.error(apiErrorMessage(error, "Could not load bills"));
      setBills([]);
    }
  }, [mode, company, status, debouncedSearch, page]);

  useEffect(() => {
    setBills(null);
    load();
  }, [load]);

  useEffect(() => setPage(1), [status, debouncedSearch]);

  useEffect(() => {
    if (!bills || !focusBillId || focused.current === focusBillId) return;
    const bill = bills.find((b) => b.id === focusBillId);
    if (!bill) return;
    focused.current = focusBillId;
    if (mode === "amounts" && bill.status === "awaiting_amount") setOpen({ bill, dialog: "amount" });
  }, [bills, focusBillId, mode]);

  // A changed bill may no longer match the filter, so reload the list
  const handleDone = () => {
    load();
    onChanged?.();
  };

  const setType = async (bill: Bill, type: MvcBillTypeValue) => {
    try {
      await runBillAction(bill.id, { action: "set_type", type });
      handleDone();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    }
  };

  // Admin can email the bills to their parties straight after numbering them
  const approve = async (ids: string[], thenEmail = false) => {
    if (!approvalAction || ids.length === 0) return;
    setApproving(true);
    try {
      const result = await runBulkApproval(approvalAction, ids);
      if (result.done.length > 0) {
        const emailable = result.done.slice(0, MAX_EMAIL_BILLS);
        if (approvalAction === "final_approve" && thenEmail) setEmailIds(emailable);
        toast.success(
          approvalAction === "final_approve"
            ? `${result.done.length} bill${result.done.length === 1 ? "" : "s"} approved and numbered`
            : `${result.done.length} bill${result.done.length === 1 ? "" : "s"} sent for final approval`,
          approvalAction === "final_approve" && !thenEmail
            ? { action: { label: "Email to parties", onClick: () => setEmailIds(emailable) } }
            : undefined
        );
      }
      if (result.skipped.length > 0) {
        toast.error(`${result.skipped.length} not approved: ${result.skipped[0].reason}`);
      }
      handleDone();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    } finally {
      setApproving(false);
    }
  };

  const reportBatch = (result: BatchResult, done: string) => {
    if (result.done.length > 0) toast.success(`${result.done.length} bill${result.done.length === 1 ? "" : "s"} ${done}`);
    if (result.skipped.length > 0) toast.error(`${result.skipped.length} skipped: ${result.skipped[0].reason}`);
  };

  const runStep = async (action: BulkAction, done: string) => {
    if (selected.size === 0) return;
    setApproving(true);
    try {
      reportBatch(await runBulk(action, [...selected]), done);
      handleDone();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    } finally {
      setApproving(false);
    }
  };

  // Saves every amount typed into the cards, one bill after another
  const typedAmounts = Object.entries(amounts).filter(([, v]) => Number(v) > 0);
  const saveAmounts = async () => {
    setSavingAmounts(true);
    const failed: string[] = [];
    for (const [billId, value] of typedAmounts) {
      try {
        await runBillAction(billId, { action: "enter_amount", amount: Math.round(Number(value) * 100) / 100 });
      } catch (error) {
        failed.push(apiErrorMessage(error));
      }
    }
    const saved = typedAmounts.length - failed.length;
    if (saved > 0) toast.success(`${saved} amount${saved === 1 ? "" : "s"} saved`);
    if (failed.length > 0) toast.error(`${failed.length} not saved: ${failed[0]}`);
    setAmounts({});
    setSavingAmounts(false);
    handleDone();
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const reopen = async (bill: Bill) => {
    try {
      await runBillAction(bill.id, { action: "reopen" });
      toast.success("Bill reopened");
      handleDone();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    }
  };

  const pages = Math.max(Math.ceil(total / 50), 1);

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row gap-3 sm:items-center sm:justify-between">
        {mode === "manage" ? (
          // One line that scrolls sideways on phones, so the bills start higher up
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0">
            {MANAGE_FILTERS.map((filter) => (
              <Button
                key={filter.value}
                size="sm"
                className="shrink-0"
                variant={status === filter.value ? "default" : "outline"}
                onClick={() => chooseStatus(filter.value)}
              >
                {filter.label}
                {counts && filter.value !== "all" && (counts[filter.value] ?? 0) > 0 && (
                  <span className="ml-1.5 rounded-full bg-background/20 px-1.5 text-xs">{counts[filter.value]}</span>
                )}
              </Button>
            ))}
          </div>
        ) : (
          <div />
        )}
        <div className="relative sm:w-64">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            placeholder={mode === "manage" || mode === "final" ? "Search client, work, bill no. or fee" : "Search client or work"}
            className="pl-8"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {selectable && bills && bills.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 px-3 py-2">
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={selected.size === bills.length}
              onCheckedChange={(checked) => setSelected(checked ? new Set(bills.map((b) => b.id)) : new Set())}
              aria-label="Select all"
            />
            Select all
          </label>
          {approvalAction ? (
            <>
              <Button size="sm" disabled={selected.size === 0 || approving} onClick={() => approve([...selected])}>
                {approving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="mr-1 h-3.5 w-3.5" />}
                {approvalAction === "final_approve" ? "Give final approval" : "Approve"} ({selected.size})
              </Button>
              {approvalAction === "final_approve" && (
                <Button size="sm" variant="outline" disabled={selected.size === 0 || approving} onClick={() => approve([...selected], true)}>
                  <Mail className="mr-1 h-3.5 w-3.5" />Approve &amp; email ({selected.size})
                </Button>
              )}
            </>
          ) : (
            <BulkStepControls
              company={company}
              disabled={selected.size === 0 || approving}
              count={selected.size}
              onSetType={(type) => runStep({ action: "set_type", type }, "updated")}
              onRequest={(userId, remark) => runStep({ action: "request_amount", userId, remark }, "sent for the amount")}
            />
          )}
        </div>
      )}

      {mode === "amounts" && typedAmounts.length > 0 && (
        <div className="sticky top-2 z-10 flex flex-wrap items-center justify-between gap-3 rounded-md border bg-background px-3 py-2 shadow-sm">
          <span className="text-sm">{typedAmounts.length} amount{typedAmounts.length === 1 ? "" : "s"} typed</span>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={savingAmounts} onClick={() => setAmounts({})}>Clear</Button>
            <Button size="sm" disabled={savingAmounts} onClick={saveAmounts}>
              {savingAmounts ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <IndianRupee className="mr-1 h-3.5 w-3.5" />}
              Save all
            </Button>
          </div>
        </div>
      )}

      {bills === null ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : bills.length === 0 ? (
        <p className="text-center text-sm text-muted-foreground py-12">
          {mode === "amounts"
            ? "No bills are waiting for your amount."
            : mode === "final"
              ? "No bills are waiting for final approval."
              : "No bills here."}
        </p>
      ) : (
        <div className="space-y-3">
          {bills.map((bill) => (
            <BillCard
              key={bill.id}
              bill={bill}
              defaultIncomeLedger={bill.type ? defaultLedgers[bill.type] : undefined}
              mode={mode}
              onOpen={(dialog) => setOpen({ bill, dialog })}
              onSetType={(type) => setType(bill, type)}
              onReopen={() => reopen(bill)}
              onApprove={approvalAction ? () => approve([bill.id]) : undefined}
              onApproveAndEmail={approvalAction === "final_approve" ? () => approve([bill.id], true) : undefined}
              approving={approving}
              selected={selectable ? selected.has(bill.id) : undefined}
              onToggle={() => toggle(bill.id)}
              inlineAmount={amounts[bill.id] ?? ""}
              onInlineAmount={(value) => setAmounts((prev) => ({ ...prev, [bill.id]: value }))}
              onLogAgain={onLogAgain ? () => onLogAgain(bill) : undefined}
            />
          ))}
          {pages > 1 && (
            <div className="flex items-center justify-center gap-3 pt-2">
              <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm text-muted-foreground">Page {page} of {pages}</span>
              <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </div>
      )}

      {open?.dialog === "amount" && <EnterAmountDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {open?.dialog === "edit_amount" && <EditAmountDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {open?.dialog === "income_ledger" && <IncomeLedgerDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {open?.dialog === "request" && <RequestAmountDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {(open?.dialog === "send_back" || open?.dialog === "not_billable" || open?.dialog === "final_reject") && (
        <RemarkDialog bill={open.bill} kind={open.dialog} onClose={() => setOpen(null)} onDone={handleDone} />
      )}
      {open?.dialog === "party" && <PartyLedgerDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {open?.dialog === "details" && <EditDetailsDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {open?.dialog === "history" && <HistoryDialog bill={open.bill} onClose={() => setOpen(null)} />}
      {open?.dialog === "no_billing" && <NoBillingDialog bill={open.bill} onClose={() => setOpen(null)} onDone={handleDone} />}
      {emailIds && <EmailBillsDialog billIds={emailIds} onClose={() => setEmailIds(null)} onSent={handleDone} />}
    </div>
  );
}

// Bills whose amount (and usually income ledger) is still to be entered
function isBeforeAmount(status: BillStatusValue) {
  return status === "draft" || status === "awaiting_amount";
}

function BillCard({
  bill,
  defaultIncomeLedger,
  mode,
  onOpen,
  onSetType,
  onReopen,
  onApprove,
  onApproveAndEmail,
  approving,
  selected,
  onToggle,
  inlineAmount,
  onInlineAmount,
  onLogAgain,
}: {
  bill: Bill;
  // Used in Tally when the bill has no income ledger of its own
  defaultIncomeLedger?: string;
  mode: BillListMode;
  onOpen: (dialog: BillDialog) => void;
  onSetType: (type: MvcBillTypeValue) => void;
  onReopen: () => void;
  onApprove?: () => void;
  onApproveAndEmail?: () => void;
  approving?: boolean;
  // undefined when the bill can't be selected
  selected?: boolean;
  onToggle: () => void;
  // "Awaiting my amount": the fee typed into the card, saved with "Save all"
  inlineAmount: string;
  onInlineAmount: (value: string) => void;
  onLogAgain?: () => void;
}) {
  const [title, ...rest] = bill.description.split("\n");
  const clientName = billParty(bill);
  const editable = (EDITABLE_BILL_STATUSES as string[]).includes(bill.status);
  const canManage = mode === "manage" && bill.canManage;
  const isAwaitingMe = mode === "amounts" && bill.status === "awaiting_amount";
  // The billing manager and Admin see the party ledger and the income ledger
  // while approving. The party can be corrected until final approval, the
  // income ledger at any time.
  const showsLedger = (mode === "manage" || mode === "final") && bill.canManage && !["cancelled", "not_billable"].includes(bill.status);
  const canFixLedger = showsLedger && PARTY_EDITABLE_STATUSES.includes(bill.status);
  // New bills get their income ledger with the amount, so it is only flagged after that
  const incomeLedgerMissing = !bill.incomeLedger && !defaultIncomeLedger && !isBeforeAmount(bill.status);

  return (
    <Card>
      <CardContent className="p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          {selected !== undefined && (
            <Checkbox checked={selected} onCheckedChange={onToggle} className="mt-1" aria-label="Select bill" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <BillStatusBadge status={bill.status} />
              <BillReturnBadge bill={bill} />
              <WaitingChip bill={bill} />
              <CompanyBadge company={bill.company} />
              {mode === "final" && bill.type && bill.company === "MVC" && (
                <Badge variant="outline">{billTypeShortLabel(bill.type)}</Badge>
              )}
              {bill.billNumber && <Badge variant="secondary">{bill.billNumber}</Badge>}
            </div>
            <p className="font-medium break-words">
              {clientName ??
                (mode === "mine" ? (
                  <span className="text-amber-700 dark:text-amber-400">Client to be chosen by the billing manager</span>
                ) : (
                  <span className="text-destructive">No client selected</span>
                ))}
              {!clientName && bill.billToName && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">(Other – not a saved client)</span>
              )}
              {bill.connector && (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                  via {bill.connector.name}
                  {bill.type === "GST" ? (bill.showGstin ? " · GSTIN shown (B2B)" : " · no GSTIN (B2C)") : ""}
                </span>
              )}
            </p>
            <p className="text-sm break-words">{title}</p>
            {rest.length > 0 && <p className="text-sm text-muted-foreground whitespace-pre-line line-clamp-2">{rest.join("\n")}</p>}
          </div>
          {bill.amount !== null && (
            <div className="text-right shrink-0">
              <p className="font-semibold">{formatRupees(bill.amount)}</p>
              {bill.type === "GST" && (
                <p className="text-xs text-muted-foreground">+ GST {formatRupees(gstAmount(bill.amount))}</p>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>Work date: {format(new Date(bill.workDate), "d MMM yyyy")}</span>
          <span>
            {bill.task ? (
              <>
                From task: <Link href={`/dashboard/tasks/${bill.task.id}`} className="underline">{bill.task.title}</Link>
                {" · "}
                <span className="font-medium text-foreground/80">Task created by {bill.task.assignedBy.name}</span>
              </>
            ) : (
              <>Logged by {bill.createdBy.name}</>
            )}
          </span>
          {/* The badge says the stage; this says who has it (and, in My entries, where it is) */}
          {(mode === "mine" || bill.status === "awaiting_amount") && (
            <span className="font-medium text-foreground/80">{billWhereabouts(bill)}</span>
          )}
          {bill.amountEnteredBy && <span>Amount by {bill.amountEnteredBy.name}</span>}
          {canManage && !showsLedger && bill.incomeLedger && <span>Tally: {bill.incomeLedger.name}</span>}
          <EmailStatus bill={bill} compact />
        </div>
        {showsLedger && (
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-xs",
              !bill.partyLedger || bill.partyLedger.pending || bill.partyLedger.source === "other"
                ? "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                : "bg-muted/40"
            )}
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0" />
            {bill.partyLedger ? (
              <span>
                Party ledger: <span className="font-semibold">{bill.partyLedger.name}</span>{" "}
                <span className="opacity-75">({partyLedgerSourceText(bill.partyLedger)})</span>
              </span>
            ) : (
              <span className="font-medium">Party ledger: not set – choose the client</span>
            )}
            {canFixLedger && (
              <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => onOpen("party")}>
                {bill.partyLedger ? "Check / change" : "Choose client"}
              </Button>
            )}
          </div>
        )}
        {showsLedger && (
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border px-2 py-1 text-xs",
              incomeLedgerMissing
                ? "border-amber-400 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
                : "bg-muted/40"
            )}
          >
            <BookOpen className="h-3.5 w-3.5 shrink-0" />
            {bill.incomeLedger ? (
              <span>
                Income ledger: <span className="font-semibold">{bill.incomeLedger.name}</span>
              </span>
            ) : defaultIncomeLedger ? (
              <span>
                Income ledger: <span className="font-semibold">{defaultIncomeLedger}</span>{" "}
                <span className="opacity-75">(default in Company profiles – none set on the bill)</span>
              </span>
            ) : (
              <span className="font-medium">Income ledger: not set</span>
            )}
            <Button size="sm" variant="link" className="h-auto p-0 text-xs" onClick={() => onOpen("income_ledger")}>
              {bill.incomeLedger || defaultIncomeLedger ? "Check / change" : "Choose ledger"}
            </Button>
          </div>
        )}
        {(bill.workParty || bill.remark) && (
          <p className="text-xs text-muted-foreground">Remark: {remarkWithParty(bill.workParty, bill.remark)}</p>
        )}
        {bill.status === "awaiting_amount" && bill.amountRequestNote && (
          <p className="whitespace-pre-line rounded-md bg-muted px-2 py-1 text-xs">
            Remark for the amount: {bill.amountRequestNote}
          </p>
        )}
        <BillReturnNotice bill={bill} />

        {canManage && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {bill.company === "MVC" && editable && (
              // Only changes once it is saved
              <BillTypeSelect
                value={bill.type as MvcBillTypeValue | null}
                onChange={onSetType}
                className="h-8 w-auto min-w-44"
              />
            )}
            {bill.company === "MVC" && !editable && bill.type && (
              <Badge variant="outline">{BILL_TYPE_LABELS[bill.type]}</Badge>
            )}
            {editable && !clientName && (
              <Button size="sm" className="bg-amber-600 text-white hover:bg-amber-700" onClick={() => onOpen("party")}>
                <UserPlus className="mr-1 h-3.5 w-3.5" />Choose client
              </Button>
            )}
            {editable && (
              <Button size="sm" variant="outline" disabled={!clientName} onClick={() => onOpen("amount")}>
                <IndianRupee className="mr-1 h-3.5 w-3.5" />
                {bill.amount !== null ? "Change amount" : "Enter amount"}
              </Button>
            )}
            {!editable && bill.canEditAmount && (
              <Button size="sm" variant="outline" onClick={() => onOpen("edit_amount")}>
                <IndianRupee className="mr-1 h-3.5 w-3.5" />Edit amount
              </Button>
            )}
            {bill.status === "amount_entered" && onApprove && (
              <Button size="sm" disabled={approving || !bill.type || !clientName || bill.amount === null} onClick={onApprove}>
                <CheckCheck className="mr-1 h-3.5 w-3.5" />Approve
              </Button>
            )}
            {(bill.status === "draft" || bill.status === "awaiting_amount") && (
              <Button size="sm" variant="outline" disabled={!bill.type || !clientName} onClick={() => onOpen("request")}>
                <Send className="mr-1 h-3.5 w-3.5" />
                {bill.status === "awaiting_amount" ? "Send to someone else" : "Send for amount"}
              </Button>
            )}
            {bill.status === "not_billable" && (
              <Button size="sm" variant="outline" onClick={onReopen}>
                <RotateCcw className="mr-1 h-3.5 w-3.5" />Reopen
              </Button>
            )}
            {bill.task && (editable || bill.status === "not_billable") && (
              <Button size="sm" variant="outline" className="text-destructive" onClick={() => onOpen("no_billing")}>
                <Ban className="mr-1 h-3.5 w-3.5" />No billing
              </Button>
            )}
            {/* Not modal: these items open dialogs, and a modal menu leaves the page
                unclickable (pointer-events: none) after the dialog closes */}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" className="h-8 w-8" aria-label="More actions">
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {editable && (
                  <DropdownMenuItem onClick={() => onOpen("details")}>
                    <Pencil className="mr-2 h-4 w-4" />Edit details
                  </DropdownMenuItem>
                )}
                {bill.status !== "not_billable" && (
                  <DropdownMenuItem onClick={() => onOpen("income_ledger")}>
                    <BookOpen className="mr-2 h-4 w-4" />Tally ledger
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onOpen("history")}>
                  <History className="mr-2 h-4 w-4" />History
                </DropdownMenuItem>
                {editable && !bill.task && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive" onClick={() => onOpen("not_billable")}>
                      <Ban className="mr-2 h-4 w-4" />Not billable
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {canManage && editable && (!bill.type || !clientName) && (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            {!clientName && !bill.type
              ? "Choose the client and GST / Non-GST before entering the amount or sending it for the amount."
              : !clientName
                ? "Choose the client (or Other with the name) before entering the amount or sending it for the amount."
                : "Choose GST / Non-GST (and, for Non-GST, whose name the bill is in) before sending it for the amount. You can also choose it when you enter the amount."}
          </p>
        )}

        {mode === "final" && bill.status === "manager_approved" && (
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" disabled={approving} onClick={onApprove}>
              <CheckCheck className="mr-1 h-3.5 w-3.5" />Give final approval
            </Button>
            {onApproveAndEmail && (
              <Button size="sm" variant="outline" disabled={approving} onClick={onApproveAndEmail}>
                <Mail className="mr-1 h-3.5 w-3.5" />Approve &amp; email
              </Button>
            )}
            {bill.canEditAmount && (
              <Button size="sm" variant="outline" onClick={() => onOpen("edit_amount")}>
                <IndianRupee className="mr-1 h-3.5 w-3.5" />Edit amount
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => onOpen("final_reject")}>
              <Undo2 className="mr-1 h-3.5 w-3.5" />Return
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onOpen("history")}>
              <History className="mr-1 h-3.5 w-3.5" />History
            </Button>
          </div>
        )}

        {mode === "mine" && onLogAgain && (
          <div className="pt-1">
            <Button size="sm" variant="outline" onClick={onLogAgain}>
              <Copy className="mr-1 h-3.5 w-3.5" />Log again
            </Button>
          </div>
        )}

        {isAwaitingMe && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="relative">
              <IndianRupee className="absolute left-2 top-2 h-4 w-4 text-muted-foreground" />
              <Input
                type="number"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                placeholder="Fee"
                aria-label="Fee before GST"
                className="h-8 w-32 pl-7"
                value={inlineAmount}
                onChange={(e) => onInlineAmount(e.target.value)}
              />
            </div>
            {bill.type === "GST" && Number(inlineAmount) > 0 && (
              <span className="text-xs text-muted-foreground">+ GST {formatRupees(gstAmount(Number(inlineAmount)))}</span>
            )}
            <Button size="sm" variant="outline" onClick={() => onOpen("amount")}>
              <IndianRupee className="mr-1 h-3.5 w-3.5" />Enter amount
            </Button>
            <Button size="sm" variant="outline" onClick={() => onOpen("send_back")}>
              <Undo2 className="mr-1 h-3.5 w-3.5" />Send back
            </Button>
            <Button size="sm" variant="outline" className="text-destructive" onClick={() => onOpen("not_billable")}>
              <Ban className="mr-1 h-3.5 w-3.5" />Not billable
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onOpen("history")}>
              <History className="mr-1 h-3.5 w-3.5" />History
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// For the selected new or sent-back bills: set GST / Non-GST (MVC), or send
// them all to one partner or Admin for the amount
function BulkStepControls({
  company,
  disabled,
  count,
  onSetType,
  onRequest,
}: {
  company?: CompanyValue;
  disabled: boolean;
  count: number;
  onSetType: (type: MvcBillTypeValue) => void;
  onRequest: (userId: string, remark?: string) => void;
}) {
  const [users, setUsers] = useState<{ id: string; name: string; role: string }[]>([]);
  const [userId, setUserId] = useState("");
  const [remark, setRemark] = useState("");

  useEffect(() => {
    axios
      .get("/api/users", { params: { billAmounts: "1" } })
      .then((response) => setUsers(response.data.users || []))
      .catch(() => setUsers([]));
  }, []);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {company === "MVC" && (
        <BillTypeSelect value={null} onChange={onSetType} disabled={disabled} className="h-8 w-auto min-w-44" placeholder={`Set type (${count})`} />
      )}
      <Select value={userId} onValueChange={setUserId} disabled={disabled}>
        <SelectTrigger className="h-8 w-auto min-w-44"><SelectValue placeholder="Send for amount to…" /></SelectTrigger>
        <SelectContent>
          {users.map((user) => (
            <SelectItem key={user.id} value={user.id}>
              {user.name} {user.role === "ADMIN" ? "(Admin)" : "(Partner)"}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        className="h-8 w-56"
        placeholder="Remark (optional)"
        value={remark}
        maxLength={1000}
        disabled={disabled}
        onChange={(e) => setRemark(e.target.value)}
      />
      <Button size="sm" variant="outline" disabled={disabled || !userId} onClick={() => onRequest(userId, remark.trim() || undefined)}>
        <Send className="mr-1 h-3.5 w-3.5" />Send ({count})
      </Button>
    </div>
  );
}
