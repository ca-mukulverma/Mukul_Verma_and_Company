import axios from "axios";
import { BillReturnKindValue, BillStatusValue, BillTypeValue, CompanyValue, MvcBillTypeValue } from "@/lib/billing-constants";
import type { WorkParty } from "@/lib/bill-work-party";
import { ClientOption } from "./client-picker";

// A bill as returned by /api/bills (amounts are null when the user may not see them)
export interface Bill {
  id: string;
  company: CompanyValue;
  type: BillTypeValue | null;
  status: BillStatusValue;
  description: string;
  workDate: string;
  remark: string | null;
  // GST work billed to someone else: the party it was done for (or null)
  workParty: WorkParty | null;
  statusChangedAt: string;
  // assignedBy: who created the task
  task: { id: string; title: string; assignedBy: { id: string; name: string } } | null;
  client: (ClientOption & { gstin?: string | null }) | null;
  billToName: string | null;
  billToAddress: string | null;
  billToGstin: string | null;
  // The client's connector (fixed at approval): the bill goes to their ledger
  connector: { id: string; name: string } | null;
  // Connector clients: the client's GSTIN is printed (B2B) only when ticked
  showGstin: boolean;
  createdBy: { id: string; name: string };
  createdAt: string;
  amountRequestedFrom: { id: string; name: string } | null;
  amountRequestNote: string | null;
  amountEnteredBy: { id: string; name: string } | null;
  amountEnteredAt: string | null;
  amount: number | null;
  // The last send-back or Admin return, kept until final approval
  returned: {
    kind: BillReturnKindValue;
    remark: string | null;
    at: string | null;
    by: { id: string; name: string } | null;
    count: number;
  } | null;
  billNumber: string | null;
  billDate: string | null;
  reissuedFrom: { id: string; billNumber: string | null } | null;
  reissuedAs: { id: string; billNumber: string | null } | null;
  pendingChange: PendingChange | null;
  tallyExportedAt: string | null;
  tallyNeedsUpdate: boolean;
  // Tally income ledger (service) and line description; billing managers only
  incomeLedger: { id: string; name: string } | null;
  tallyLineDescription: string | null;
  // The party ledger in Tally (billing managers and Admin); null: no client yet
  partyLedger: PartyLedger | null;
  emailedAt: string | null;
  emailedTo: string | null;
  // Delivery of the last email: failed and delayed come with a reason
  emailStatus: "sent" | "delayed" | "failed" | null;
  emailError: string | null;
  emailStatusAt: string | null;
  canManage: boolean;
  // Admin: the amount can be corrected directly (also after approval)
  canEditAmount: boolean;
}

// fixed: numbered bill (fixed at final approval); connector: the connector's
// ledger; client: the ledger set on the client; client_name: the client's name
// (pending: still to be created in Tally); other: the name typed on the bill
export interface PartyLedger {
  name: string;
  source: "fixed" | "connector" | "client" | "client_name" | "other";
  pending: boolean;
}

export interface BillChanges {
  amount?: number;
  description?: string;
  workDate?: string;
  clientId?: string;
  type?: MvcBillTypeValue;
}

export interface PendingChange {
  id: string;
  kind: "edit" | "cancel" | "reissue";
  reason: string;
  changes: BillChanges | null;
  createdAt: string;
  requestedBy: { id: string; name: string };
}

// Who the bill is made out to: the saved client, or the name entered under "Other"
export function billParty(bill: {
  client?: { contactPerson: string; companyName?: string | null } | null;
  billToName?: string | null;
}) {
  return bill.client ? bill.client.companyName || bill.client.contactPerson : bill.billToName || null;
}

export interface BillEvent {
  id: string;
  action: string;
  remark: string | null;
  createdAt: string;
  user: { id: string; name: string };
}

export type BillAction =
  | { action: "set_type"; type: MvcBillTypeValue }
  | { action: "request_amount"; userId: string; remark?: string }
  | { action: "enter_amount"; amount: number; type?: MvcBillTypeValue; incomeLedgerId?: string; lineDescription?: string }
  | { action: "send_back"; remark: string }
  | { action: "not_billable"; remark?: string }
  | { action: "reopen" }
  | { action: "manager_approve" }
  | { action: "final_approve" }
  | { action: "final_reject"; remark: string }
  | { action: "edit_amount"; amount: number; remark?: string }
  | { action: "set_income_ledger"; incomeLedgerId: string; lineDescription?: string }
  | { action: "set_party"; clientId?: string; other?: { name: string; address: string | null; gstin: string | null } };

export interface BatchResult {
  done: string[];
  skipped: { id: string; reason: string }[];
}

export type BulkAction =
  | { action: "manager_approve" }
  | { action: "final_approve" }
  | { action: "set_type"; type: MvcBillTypeValue }
  | { action: "request_amount"; userId: string; remark?: string };

export async function runBulk(action: BulkAction, ids: string[]) {
  const response = await axios.post<BatchResult>("/api/bills/bulk", { ...action, ids });
  return response.data;
}

export async function runBulkApproval(action: "manager_approve" | "final_approve", ids: string[]) {
  return runBulk({ action }, ids);
}

export async function runBillAction(billId: string, action: BillAction): Promise<Bill> {
  const response = await axios.post<Bill>(`/api/bills/${billId}`, action);
  return response.data;
}

export function apiErrorMessage(error: unknown, fallback = "Something went wrong") {
  if (axios.isAxiosError(error) && typeof error.response?.data?.error === "string") {
    return error.response.data.error;
  }
  return fallback;
}

export const EVENT_LABELS: Record<string, string> = {
  created: "Created",
  type_set: "Bill type set",
  amount_requested: "Sent for amount",
  amount_entered: "Amount entered",
  amount_edited: "Amount changed by Admin",
  income_ledger_set: "Tally income ledger set",
  tally_imported: "Imported into Tally",
  tally_failed: "Tally refused it",
  sent_back: "Sent back",
  not_billable: "Marked not billable",
  gst_return_pushed: "Pushed to GST return",
  gst_return_undone: "Taken out of GST return",
  reopened: "Reopened",
  details_updated: "Details updated",
  party_changed: "Client / party ledger changed",
  work_corrected: "Work corrected",
  company_changed: "Company changed",
  manager_approved: "Approved by billing manager",
  final_rejected: "Returned by Admin",
  approved: "Final approval",
  edit_requested: "Edit requested",
  cancel_requested: "Cancellation requested",
  reissue_requested: "Reissue requested",
  change_rejected: "Request rejected",
  edited: "Edited",
  cancelled: "Cancelled",
  reissued: "Reissued",
  emailed: "Emailed to party",
  email_failed: "Email not delivered",
  email_delayed: "Email delivery delayed",
};

export const CHANGE_KIND_LABELS = { edit: "Edit", cancel: "Cancel", reissue: "Reissue" } as const;

// Downloads a bill file from the API and saves it under the server's file name
export async function downloadBillFile(
  request: { method: "get"; url: string } | { method: "post"; url: string; data: unknown }
) {
  const response = await axios.request<Blob>({ ...request, responseType: "blob" });
  const disposition = String(response.headers["content-disposition"] || "");
  const fileName = disposition.match(/filename="([^"]+)"/)?.[1] || "bill";
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Error bodies of blob requests arrive as a Blob, not JSON
export async function blobErrorMessage(error: unknown, fallback = "Download failed") {
  if (axios.isAxiosError(error) && error.response?.data instanceof Blob) {
    try {
      const body = JSON.parse(await error.response.data.text());
      if (typeof body.error === "string") return body.error;
    } catch {
      // not JSON
    }
  }
  return fallback;
}

// Who the work came from: the person who created the task, or who logged the
// work directly. Billing goes back to them.
export function billRaisedBy(bill: Pick<Bill, "task" | "createdBy">): { id: string; name: string; viaTask: boolean } {
  return bill.task ? { ...bill.task.assignedBy, viaTask: true } : { ...bill.createdBy, viaTask: false };
}
