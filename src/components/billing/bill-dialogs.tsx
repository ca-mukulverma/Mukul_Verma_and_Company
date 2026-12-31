"use client";

import { remarkWithParty } from "@/lib/bill-work-party";
import { useEffect, useState } from "react";
import axios from "axios";
import { format } from "date-fns";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  BillStatusValue,
  EDITABLE_BILL_STATUSES,
  formatRupees,
  gstAmount,
  GST_RATE_PERCENT,
  MvcBillTypeValue,
} from "@/lib/billing-constants";
import { BillTypeSelect } from "./bill-type-select";
import { BillReturnNotice } from "./bill-return-notice";
import { BillTo, BillToPicker, billToPayload, billToValid } from "./client-picker";
import { IncomeLedgerFields } from "./income-ledger-picker";
import { LedgerPicker } from "@/components/clients/ledger-picker";
import { useBillingOptions } from "@/components/clients/client-extra-fields";
import {
  apiErrorMessage,
  Bill,
  BillAction,
  BillEvent,
  billParty,
  billRaisedBy,
  EVENT_LABELS,
  PartyLedger,
  runBillAction,
} from "./bill-types";

export type BillDialog =
  | "amount"
  | "edit_amount"
  | "request"
  | "send_back"
  | "not_billable"
  | "final_reject"
  | "details"
  | "history"
  | "no_billing"
  | "income_ledger"
  | "party";

const REMARK_DIALOGS = {
  send_back: {
    title: "Send back to billing manager",
    description: "Say what is wrong or what you need to know. Admin and the billing manager will be notified.",
    required: true,
    button: "Send back",
    success: "Sent back",
  },
  not_billable: {
    title: "Mark as not billable",
    description: "The bill is set aside. You can reopen it later.",
    required: false,
    button: "Not billable",
    success: "Marked not billable",
  },
  final_reject: {
    title: "Return to billing manager",
    description: "The bill goes back to the billing manager without a number. Say what needs to change.",
    required: true,
    button: "Return",
    success: "Returned to billing manager",
  },
} as const;

interface DialogProps {
  bill: Bill;
  onClose: () => void;
  onDone: (bill: Bill) => void;
}

// Runs an action and reports the result; returns true when it worked
function useBillAction({ bill, onDone }: Pick<DialogProps, "bill" | "onDone">) {
  const [saving, setSaving] = useState(false);
  const run = async (action: BillAction, successMessage: string) => {
    setSaving(true);
    try {
      const updated = await runBillAction(bill.id, action);
      toast.success(successMessage);
      onDone(updated);
      return true;
    } catch (error) {
      toast.error(apiErrorMessage(error));
      return false;
    } finally {
      setSaving(false);
    }
  };
  return { saving, run };
}

// The bill, and why it was last sent back, so whoever acts on it sees the comment
function BillSummary({ bill }: { bill: Bill }) {
  const client = billParty(bill) ?? "No client";
  const remark = remarkWithParty(bill.workParty, bill.remark);
  return (
    <>
      <div className="rounded-md bg-muted/50 p-3 text-sm">
        <p className="font-medium">{client}</p>
        <p className="text-muted-foreground whitespace-pre-line line-clamp-3">{bill.description}</p>
        {/* Not printed on the bill: details for whoever enters the amount (e.g. the period) */}
        {remark && (
          <p className="mt-1 whitespace-pre-line break-words rounded bg-amber-50 px-2 py-1 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
            <span className="font-medium">Remark:</span> {remark}
          </p>
        )}
        {bill.status === "awaiting_amount" && bill.amountRequestNote && (
          <p className="mt-1 whitespace-pre-line break-words text-xs">
            <span className="font-medium">Remark for the amount:</span> {bill.amountRequestNote}
          </p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {billRaisedBy(bill).viaTask ? "Task created by" : "Logged by"}{" "}
          <span className="font-medium text-foreground">{billRaisedBy(bill).name}</span>
        </p>
      </div>
      <BillReturnNotice bill={bill} />
    </>
  );
}

interface FeeHint {
  id: string;
  work: string;
  amount: number;
  type: string | null;
  date: string;
  similar: boolean;
}

// The party's earlier fees, similar work first; a click puts the fee in
function FeeHints({ billId, onPick }: { billId: string; onPick: (amount: number) => void }) {
  const [hints, setHints] = useState<FeeHint[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    axios
      .get<{ hints: FeeHint[] }>(`/api/bills/${billId}/fee-hints`)
      .then((response) => !cancelled && setHints(response.data.hints))
      .catch(() => !cancelled && setHints([]));
    return () => {
      cancelled = true;
    };
  }, [billId]);

  if (!hints || hints.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">Earlier fees for this client – click to use</p>
      <div className="space-y-1">
        {hints.map((hint) => (
          <button
            key={hint.id}
            type="button"
            onClick={() => onPick(hint.amount)}
            className="flex w-full items-center justify-between gap-3 rounded-md border px-2.5 py-1.5 text-left text-xs hover:bg-muted"
          >
            <span className="min-w-0">
              <span className="block truncate">{hint.work}</span>
              <span className="text-muted-foreground">
                {format(new Date(hint.date), "d MMM yyyy")}
                {hint.similar && " · similar work"}
              </span>
            </span>
            <span className="shrink-0 font-semibold">{formatRupees(hint.amount)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// The bill's work in one line: the default description of its Tally line
export function billWorkLine(bill: Bill) {
  return bill.description.replace(/\s*\n\s*/g, "; ").trim();
}

export function EnterAmountDialog({ bill, onClose, onDone }: DialogProps) {
  const [value, setValue] = useState(bill.amount !== null ? String(bill.amount) : "");
  // The billing manager also chooses the Tally income ledger (the service)
  const [ledgerId, setLedgerId] = useState<string | null>(bill.incomeLedger?.id ?? null);
  const [line, setLine] = useState(bill.tallyLineDescription ?? "");
  // The billing manager chooses who an MVC bill is issued by along with the amount
  const canChooseType =
    bill.canManage && bill.company === "MVC" && (EDITABLE_BILL_STATUSES as string[]).includes(bill.status);
  const [type, setType] = useState(bill.type as MvcBillTypeValue | null);
  const { saving, run } = useBillAction({ bill, onDone });
  const amount = Number(value);
  const valid = value !== "" && Number.isFinite(amount) && amount > 0 && !!type;
  const gst = type === "GST" && valid ? gstAmount(amount) : 0;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Enter amount</DialogTitle>
          <DialogDescription>
            Professional fee for this work, before GST.
            {bill.canManage && " Saving it approves the bill and sends it to Admin for final approval."}
          </DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            const action: BillAction = {
              action: "enter_amount",
              amount,
              ...(canChooseType && type && type !== bill.type && { type }),
              ...(bill.canManage && ledgerId && ledgerId !== bill.incomeLedger?.id && { incomeLedgerId: ledgerId }),
              ...(bill.canManage && line.trim() !== (bill.tallyLineDescription ?? "") && { lineDescription: line.trim() }),
            };
            if (await run(action, bill.canManage ? "Amount saved and sent for final approval" : "Amount saved")) onClose();
          }}
        >
          {canChooseType && (
            <div className="space-y-2">
              <Label htmlFor="bill-type">Bill type</Label>
              <BillTypeSelect id="bill-type" value={type} onChange={setType} className="w-full" />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="bill-amount">Fee (₹)</Label>
            <Input
              id="bill-amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <FeeHints billId={bill.id} onPick={(fee) => setValue(String(fee))} />
          {bill.canManage && (
            <IncomeLedgerFields
              entity={bill.company}
              ledgerId={ledgerId}
              onLedgerChange={setLedgerId}
              description={line}
              onDescriptionChange={setLine}
              descriptionPlaceholder={billWorkLine(bill)}
            />
          )}
          {type === "GST" && valid && (
            <div className="text-sm space-y-1 rounded-md border p-3">
              <div className="flex justify-between"><span>Fee</span><span>{formatRupees(amount)}</span></div>
              <div className="flex justify-between"><span>GST @ {GST_RATE_PERCENT}%</span><span>{formatRupees(gst)}</span></div>
              <div className="flex justify-between font-medium border-t pt-1"><span>Total</span><span>{formatRupees(amount + gst)}</span></div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save amount
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Billing manager or Admin: the Tally income ledger and line description of
// any bill; on a bill already in Tally it makes it "Tally update due"
export function IncomeLedgerDialog({ bill, onClose, onDone }: DialogProps) {
  const [ledgerId, setLedgerId] = useState<string | null>(bill.incomeLedger?.id ?? null);
  const [line, setLine] = useState(bill.tallyLineDescription ?? "");
  const { saving, run } = useBillAction({ bill, onDone });
  const inTally = bill.status === "approved" && !!bill.tallyExportedAt;
  const changed = ledgerId !== (bill.incomeLedger?.id ?? null) || line.trim() !== (bill.tallyLineDescription ?? "");

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tally ledger{bill.billNumber ? ` – ${bill.billNumber}` : ""}</DialogTitle>
          <DialogDescription>The income ledger (service) this bill goes to in Tally, and the description on its line.</DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        {inTally && (
          <p className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            This bill is already in Tally. After the change it is marked <strong>Tally update due</strong>, and the next
            send to Tally alters the voucher.
          </p>
        )}
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!ledgerId || !changed) return;
            const action: BillAction = { action: "set_income_ledger", incomeLedgerId: ledgerId, lineDescription: line.trim() };
            if (await run(action, inTally ? "Ledger saved – Tally update due" : "Ledger saved")) onClose();
          }}
        >
          <IncomeLedgerFields
              entity={bill.company}
            ledgerId={ledgerId}
            onLedgerChange={setLedgerId}
            description={line}
            onDescriptionChange={setLine}
            descriptionPlaceholder={billWorkLine(bill)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ledgerId || !changed || saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// Where the party ledger comes from, in words
export function partyLedgerSourceText(ledger: PartyLedger) {
  switch (ledger.source) {
    case "fixed":
      return "fixed at final approval";
    case "connector":
      return "connector's ledger";
    case "client":
      return "ledger set on the client";
    case "client_name":
      return ledger.pending ? "client's name – ledger still to be created in Tally" : "client's name";
    case "other":
      return "name typed under Other – must exist in Tally";
  }
}

// Bills whose client (and so party ledger) can still be changed: until Admin's
// final approval
export const PARTY_EDITABLE_STATUSES: BillStatusValue[] = [...EDITABLE_BILL_STATUSES, "manager_approved"];

// Billing manager or Admin, while approving: checks the party ledger the bill
// goes to in Tally and corrects it, by choosing the right client (or Other)
// or by setting the client's ledger in Tally (which applies to all its bills)
export function PartyLedgerDialog({ bill, onClose, onDone }: DialogProps) {
  const options = useBillingOptions();
  const [billTo, setBillTo] = useState<BillTo>({
    client: bill.client,
    other: !bill.client && bill.billToName
      ? { name: bill.billToName, address: bill.billToAddress ?? "", gstin: bill.billToGstin ?? "" }
      : null,
  });
  const [ledger, setLedger] = useState(bill.partyLedger?.source === "client" ? bill.partyLedger.name : "");
  const [savingLedger, setSavingLedger] = useState(false);
  const { saving, run } = useBillAction({ bill, onDone });
  const canChangeParty = PARTY_EDITABLE_STATUSES.includes(bill.status);
  const clientName = bill.client ? bill.client.companyName || bill.client.contactPerson : "";
  // The client's own ledger can be set when its bills don't go to a connector
  const canSetClientLedger = !!bill.client && (bill.partyLedger?.source === "client" || bill.partyLedger?.source === "client_name");
  const partyChanged = billToValid(billTo) && (billTo.other
    ? !!bill.client || billTo.other.name.trim() !== (bill.billToName ?? "") ||
      billTo.other.address.trim() !== (bill.billToAddress ?? "") ||
      billTo.other.gstin.trim().toUpperCase() !== (bill.billToGstin ?? "")
    : billTo.client?.id !== bill.client?.id);
  const ledgerChanged = ledger.trim() !== (bill.partyLedger?.source === "client" ? bill.partyLedger.name : "");

  const saveParty = async () => {
    const payload = billToPayload(billTo);
    const action: BillAction =
      "other" in payload && payload.other
        ? { action: "set_party", other: payload.other }
        : { action: "set_party", clientId: billTo.client!.id };
    if (await run(action, "Client changed")) onClose();
  };

  const saveClientLedger = async () => {
    if (!bill.client) return;
    setSavingLedger(true);
    try {
      // Empty, or the client's own name: the ledger is the client's name
      const name = ledger.trim() === clientName ? "" : ledger.trim();
      await axios.put("/api/billing/tally/ledgers", { clientId: bill.client.id, tallyLedgerName: name });
      const response = await axios.get<Bill>(`/api/bills/${bill.id}`);
      toast.success(`${clientName}: Tally ledger saved`);
      onDone(response.data);
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    } finally {
      setSavingLedger(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Party ledger</DialogTitle>
          <DialogDescription>The ledger in Tally this bill is debited to. Correct the client, or the client&apos;s ledger, if it is wrong.</DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        <div className="rounded-md border p-3 text-sm">
          {bill.partyLedger ? (
            <>
              <p>
                Goes to <span className="font-semibold">{bill.partyLedger.name}</span>
              </p>
              <p className="text-xs text-muted-foreground">{partyLedgerSourceText(bill.partyLedger)}</p>
            </>
          ) : (
            <p className="font-medium text-destructive">No client chosen: the bill has no party ledger yet.</p>
          )}
        </div>

        {canChangeParty ? (
          <div className="space-y-2">
            <Label>Client</Label>
            <BillToPicker value={billTo} onChange={setBillTo} />
            <div className="flex justify-end">
              <Button disabled={!partyChanged || saving} onClick={saveParty}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save client
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            The client is fixed after final approval. Ask for an edit of the bill to change it.
          </p>
        )}

        {bill.connector && bill.partyLedger?.source === "connector" && (
          <p className="text-xs text-muted-foreground">
            {clientName} is a client of connector <span className="font-medium">{bill.connector.name}</span>, so the bill goes to the
            connector&apos;s ledger. Change it in Billing → Connectors, or the client&apos;s connector on the client form.
          </p>
        )}

        {canSetClientLedger && !partyChanged && options?.canSetLedger && (
          <div className="space-y-2 border-t pt-4">
            <Label>{clientName}&apos;s ledger in Tally</Label>
            <LedgerPicker value={ledger} onChange={setLedger} ledgers={options.ledgers} clientName={clientName} />
            <p className="text-xs text-muted-foreground">
              Saved on the client: applies to all of {clientName}&apos;s bills not yet in Tally. Leave empty to use the client&apos;s name.
            </p>
            <div className="flex justify-end">
              <Button variant="outline" disabled={!ledgerChanged || savingLedger} onClick={saveClientLedger}>
                {savingLedger && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save ledger
              </Button>
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Admin corrects the amount after it was entered, also on an approved bill.
// A bill already exported to Tally is flagged "Tally update due".
export function EditAmountDialog({ bill, onClose, onDone }: DialogProps) {
  const [value, setValue] = useState(bill.amount !== null ? String(bill.amount) : "");
  const [remark, setRemark] = useState("");
  const { saving, run } = useBillAction({ bill, onDone });
  const amount = Number(value);
  const valid = value !== "" && Number.isFinite(amount) && amount > 0 && amount !== bill.amount;
  const gst = bill.type === "GST" && valid ? gstAmount(amount) : 0;
  const inTally = bill.status === "approved" && !!bill.tallyExportedAt;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit amount{bill.billNumber ? ` – ${bill.billNumber}` : ""}</DialogTitle>
          <DialogDescription>
            Professional fee before GST. Currently {bill.amount !== null ? formatRupees(bill.amount) : "not entered"}.
            {bill.billNumber && " The bill keeps its number and date."}
          </DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        {inTally && (
          <p className="rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
            This bill is already in Tally. After the change it is marked <strong>Tally update due</strong>; export it
            again from the Tally tab so the voucher in Tally is altered.
          </p>
        )}
        <form
          className="space-y-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valid) return;
            const action: BillAction = { action: "edit_amount", amount, remark: remark.trim() || undefined };
            if (await run(action, inTally ? "Amount changed – Tally update due" : "Amount changed")) onClose();
          }}
        >
          <div className="space-y-2">
            <Label htmlFor="bill-new-amount">New fee (₹)</Label>
            <Input
              id="bill-new-amount"
              type="number"
              inputMode="decimal"
              min="0.01"
              step="0.01"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          {bill.type === "GST" && valid && (
            <div className="text-sm space-y-1 rounded-md border p-3">
              <div className="flex justify-between"><span>Fee</span><span>{formatRupees(amount)}</span></div>
              <div className="flex justify-between"><span>GST @ {GST_RATE_PERCENT}%</span><span>{formatRupees(gst)}</span></div>
              <div className="flex justify-between font-medium border-t pt-1"><span>Total</span><span>{formatRupees(amount + gst)}</span></div>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="bill-amount-reason">Reason (optional)</Label>
            <Textarea id="bill-amount-reason" value={remark} onChange={(e) => setRemark(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!valid || saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save amount
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RequestAmountDialog({ bill, onClose, onDone }: DialogProps) {
  const [users, setUsers] = useState<{ id: string; name: string; role: string }[]>([]);
  const [userId, setUserId] = useState(bill.amountRequestedFrom?.id || "");
  const [remark, setRemark] = useState("");
  const { saving, run } = useBillAction({ bill, onDone });

  useEffect(() => {
    axios
      .get("/api/users", { params: { billAmounts: "1" } })
      .then((response) => setUsers(response.data.users || []))
      .catch(() => toast.error("Could not load partners"));
  }, []);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Send for amount</DialogTitle>
          <DialogDescription>
            The partner or admin you choose will see this bill on their dashboard and enter the amount. Only
            partners Admin has allowed to enter amounts are listed.
          </DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        <div className="space-y-2">
          <Label>Send to</Label>
          <Select value={userId} onValueChange={setUserId}>
            <SelectTrigger><SelectValue placeholder="Choose a partner or admin" /></SelectTrigger>
            <SelectContent>
              {users.map((user) => (
                <SelectItem key={user.id} value={user.id}>
                  {user.name} {user.role === "ADMIN" ? "(Admin)" : "(Partner)"}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="request-amount-remark">Remark (optional)</Label>
          <Textarea
            id="request-amount-remark"
            placeholder="Anything they should know before entering the amount"
            value={remark}
            maxLength={1000}
            onChange={(e) => setRemark(e.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!userId || saving}
            onClick={async () => {
              const action: BillAction = { action: "request_amount", userId, remark: remark.trim() || undefined };
              if (await run(action, "Sent for amount")) onClose();
            }}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Actions that only need a remark: send back, not billable, Admin's return
export function RemarkDialog({ bill, onClose, onDone, kind }: DialogProps & { kind: keyof typeof REMARK_DIALOGS }) {
  const [remark, setRemark] = useState("");
  const { saving, run } = useBillAction({ bill, onDone });
  // The person asked for the amount must say why it should not be billed:
  // the billing managers are told and can reopen it
  const config =
    kind === "not_billable" && !bill.canManage
      ? {
          ...REMARK_DIALOGS.not_billable,
          description: "Use this when the work should not be billed. Admin and the billing managers are told and can reopen it.",
          required: true,
        }
      : REMARK_DIALOGS[kind];
  const valid = !config.required || remark.trim().length >= 3;

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{config.title}</DialogTitle>
          <DialogDescription>{config.description}</DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        <div className="space-y-2">
          <Label htmlFor="bill-remark">Remark{config.required ? "" : " (optional)"}</Label>
          <Textarea id="bill-remark" value={remark} onChange={(e) => setRemark(e.target.value)} autoFocus />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant={kind === "not_billable" ? "destructive" : "default"}
            disabled={!valid || saving}
            onClick={async () => {
              const action: BillAction =
                kind === "not_billable"
                  ? { action: "not_billable", remark: remark.trim() || undefined }
                  : { action: kind, remark: remark.trim() };
              if (await run(action, config.success)) onClose();
            }}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {config.button}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// A completed task that is not to be billed: the task and its bill are deleted
export function NoBillingDialog({ bill, onClose, onDone }: DialogProps) {
  const [remark, setRemark] = useState("");
  const [saving, setSaving] = useState(false);
  if (!bill.task) return null;
  const taskId = bill.task.id;

  const save = async () => {
    setSaving(true);
    try {
      await axios.post(`/api/tasks/${taskId}/no-billing`, { remark: remark.trim() || undefined });
      toast.success("No billing: the task and its bill have been removed");
      onDone(bill);
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>No billing</DialogTitle>
          <DialogDescription>
            No bill is made for this work. The task &quot;{bill.task.title}&quot; and this bill are deleted
            completely; the client&apos;s history keeps a note that the work was done. This can&apos;t be undone.
          </DialogDescription>
        </DialogHeader>
        <BillSummary bill={bill} />
        <div className="space-y-2">
          <Label htmlFor="no-billing-remark">Reason (optional)</Label>
          <Textarea
            id="no-billing-remark"
            maxLength={500}
            placeholder="e.g. Covered by the annual retainer"
            value={remark}
            onChange={(e) => setRemark(e.target.value)}
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={saving} onClick={save}>
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}No billing – delete task
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function EditDetailsDialog({ bill, onClose, onDone }: DialogProps) {
  const [billTo, setBillTo] = useState<BillTo>({
    client: bill.client,
    other: !bill.client && bill.billToName
      ? { name: bill.billToName, address: bill.billToAddress ?? "", gstin: bill.billToGstin ?? "" }
      : null,
  });
  const [description, setDescription] = useState(bill.description);
  const [workDate, setWorkDate] = useState(format(new Date(bill.workDate), "yyyy-MM-dd"));
  const [remark, setRemark] = useState(bill.remark || "");
  const [showGstin, setShowGstin] = useState(bill.showGstin);
  const [saving, setSaving] = useState(false);
  // Only for the saved client the bill had when opened; a new client's
  // connector shows once saved
  const connectorBill = !!bill.connector && billTo.client?.id === bill.client?.id;

  const save = async () => {
    setSaving(true);
    try {
      const response = await axios.patch<Bill>(`/api/bills/${bill.id}`, {
        ...(connectorBill && { showGstin }),
        // Leave the bill-to alone if nothing has been chosen yet
        ...(billToValid(billTo) && billToPayload(billTo)),
        description: description.trim(),
        workDate: new Date(`${workDate}T12:00:00`).toISOString(),
        remark: remark.trim() || null,
      });
      toast.success("Bill updated");
      onDone(response.data);
      onClose();
    } catch (error) {
      toast.error(apiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit bill details</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label>Client</Label>
            <BillToPicker value={billTo} onChange={setBillTo} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bill-description">Work done</Label>
            <Textarea id="bill-description" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bill-date">Date of work</Label>
            <Input id="bill-date" type="date" value={workDate} onChange={(e) => setWorkDate(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="bill-edit-remark">Remark</Label>
            <Textarea id="bill-edit-remark" value={remark} onChange={(e) => setRemark(e.target.value)} />
          </div>
          {connectorBill && (
            <div className="space-y-1 rounded-md border p-3">
              <p className="text-sm">Client of connector <span className="font-medium">{bill.connector!.name}</span>: the bill goes to their ledger in Tally.</p>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={showGstin} onCheckedChange={(c) => setShowGstin(c === true)} disabled={!bill.client?.gstin} />
                Show the client&apos;s GSTIN on this bill (reported as B2B)
              </label>
              <p className="text-xs text-muted-foreground">
                {bill.client?.gstin ? "Not ticked: no GSTIN on the bill and it is reported as B2C." : "The client has no GSTIN saved."}
              </p>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            disabled={saving || description.trim().length < 3 || !workDate || (!!billTo.other && !billToValid(billTo))}
            onClick={save}
          >
            {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function HistoryDialog({ bill, onClose }: Pick<DialogProps, "bill" | "onClose">) {
  const [events, setEvents] = useState<BillEvent[] | null>(null);

  useEffect(() => {
    axios
      .get<{ events: BillEvent[] }>(`/api/bills/${bill.id}`)
      .then((response) => setEvents(response.data.events))
      .catch(() => setEvents([]));
  }, [bill.id]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Bill history</DialogTitle>
        </DialogHeader>
        <BillSummary bill={bill} />
        {events === null ? (
          <div className="flex justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">No history available.</p>
        ) : (
          <ol className="space-y-3 max-h-80 overflow-y-auto">
            {events.map((event) => (
              <li key={event.id} className="text-sm border-l-2 pl-3">
                <p className="font-medium">{EVENT_LABELS[event.action] || event.action}</p>
                {event.remark && <p className="whitespace-pre-line">{event.remark}</p>}
                <p className="text-xs text-muted-foreground">
                  {event.user.name} · {format(new Date(event.createdAt), "d MMM yyyy, h:mm a")}
                </p>
              </li>
            ))}
          </ol>
        )}
      </DialogContent>
    </Dialog>
  );
}
