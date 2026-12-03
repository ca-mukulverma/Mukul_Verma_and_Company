import { BillEmailStatus, BillType, Company } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { BillingAccess } from "@/lib/billing";
import { BillDocument, loadBillDocuments } from "@/lib/bill-document";
import { MAX_BILLS_PER_EMAIL } from "@/lib/billing-constants";
import { clientLedger, ledgerClientSelect } from "@/lib/connectors";
import { nameKey } from "@/lib/tally-debtors";

// Bills from the Billing List that belong to a debtor's Tally ledger, so they
// can be emailed along with the ledger (docs/TALLY_DEBTORS.md, "Sending a
// ledger"). A bill belongs to the ledger it goes to in Tally: the one fixed at
// final approval, else the client's (a connector's client: the connector's),
// else the "Other" name. Only numbered, not cancelled bills of the ledger's
// firm, and only the bill types whose Billing List the user sees.

// Same limit as Email to parties in the Billing List; more than
// BILLS_BEFORE_ZIP go in one ZIP file
export const MAX_LEDGER_BILLS = MAX_BILLS_PER_EMAIL;

export interface LedgerBill {
  id: string;
  billNumber: string;
  billDate: string; // YYYY-MM-DD
  description: string;
  // Who the bill is made out to (a connector's ledger holds its clients' bills)
  partyName: string;
  total: number;
  emailedAt: string | null;
  emailedTo: string | null;
  emailStatus: BillEmailStatus | null;
}

const companyOfType = (type: BillType): Company => (type === "BEDGE" ? "BEDGE" : "MVC");

async function ledgerBillIds(entity: Company, ledgerName: string, access: BillingAccess) {
  const types = access.listTypes.filter((t) => companyOfType(t) === entity);
  if (types.length === 0) return [];
  const bills = await prisma.bill.findMany({
    where: { company: entity, status: "approved", billNumber: { not: null }, type: { in: types } },
    select: { id: true, tallyLedgerName: true, billToName: true, client: { select: ledgerClientSelect } },
  });
  const key = nameKey(ledgerName);
  return bills
    .filter((b) => {
      const ledger = b.tallyLedgerName || (b.client ? clientLedger(b.client) : b.billToName);
      return !!ledger && nameKey(ledger) === key;
    })
    .map((b) => b.id);
}

const day = (date: Date) => date.toISOString().slice(0, 10);

// The ledger's bills, oldest first, for the email dialog
export async function billsForLedger(entity: Company, ledgerName: string, access: BillingAccess): Promise<LedgerBill[]> {
  const ids = await ledgerBillIds(entity, ledgerName, access);
  if (ids.length === 0) return [];
  const [docs, status] = await Promise.all([
    loadBillDocuments(ids, access),
    prisma.bill.findMany({ where: { id: { in: ids } }, select: { id: true, emailedAt: true, emailedTo: true, emailStatus: true } }),
  ]);
  return docs
    .filter((d) => !d.cancelled)
    .sort((a, b) => a.billDate.getTime() - b.billDate.getTime() || a.billNumber.localeCompare(b.billNumber))
    .map((d) => {
      const s = status.find((x) => x.id === d.id);
      return {
        id: d.id,
        billNumber: d.billNumber,
        billDate: day(d.billDate),
        description: d.description.split("\n")[0].trim(),
        partyName: d.client.name,
        total: d.total,
        emailedAt: s?.emailedAt?.toISOString() ?? null,
        emailedTo: s?.emailedTo ?? null,
        emailStatus: s?.emailStatus ?? null,
      };
    });
}

// The chosen bills as documents, or null if any of them is not one of the
// ledger's bills the user may send
export async function ledgerBillDocuments(
  entity: Company,
  ledgerName: string,
  billIds: string[],
  access: BillingAccess
): Promise<BillDocument[] | null> {
  if (billIds.length === 0) return [];
  const allowed = new Set(await ledgerBillIds(entity, ledgerName, access));
  if (!billIds.every((id) => allowed.has(id))) return null;
  const docs = (await loadBillDocuments(billIds, access)).filter((d) => !d.cancelled);
  if (docs.length !== billIds.length) return null;
  return docs.sort((a, b) => a.billDate.getTime() - b.billDate.getTime() || a.billNumber.localeCompare(b.billNumber));
}
