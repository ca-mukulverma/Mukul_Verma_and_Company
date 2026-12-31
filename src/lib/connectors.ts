import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { z } from "zod";
import { authOptions, getSessionUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getBillingAccess, notifyBillingUsers } from "@/lib/billing";
import { sameName } from "@/lib/bill-work-party";

// Connectors bring clients to the firm and pay their fees, so a connector
// client's bills go to the connector's ledger in Tally (see docs/BILLING.md).
// The bill is still made out to the client; its GSTIN is printed, and the
// bill reported as B2B, only when the bill's "Show GSTIN" is ticked.

// Only billing managers and Admin set Tally ledger names
export async function canSetTallyLedger(userId: string) {
  const access = await getBillingAccess(userId);
  return !!access && (access.isAdmin || access.manages.length > 0);
}

// A new client needs its party ledger created in Tally unless a ledger was
// picked for it or its bills go to a connector's ledger. Guests aren't billed.
export function ledgerPendingFor(client: { tallyLedgerName?: string | null; connectorId?: string | null; isGuest?: boolean }) {
  return !client.tallyLedgerName && !client.connectorId && !client.isGuest;
}

// Tells the billing managers and Admins (except whoever added them) about new
// clients without a Tally ledger, so it can be created in Tally
export async function notifyLedgersNeeded(clientNames: string[], addedBy: { id: string; name: string }) {
  if (clientNames.length === 0) return;
  const setters = await prisma.user.findMany({
    where: {
      isActive: true,
      id: { not: addedBy.id },
      OR: [{ role: "ADMIN" }, { role: "PARTNER", OR: [{ canApproveBilling: true }, { canManageBedgeBilling: true }] }],
    },
    select: { id: true },
  });
  if (setters.length === 0) return;
  const one = clientNames.length === 1;
  const listed = clientNames.slice(0, 5).join(", ") + (clientNames.length > 5 ? ` and ${clientNames.length - 5} more` : "");
  await notifyBillingUsers(
    setters.map((u) => u.id),
    {
      title: one ? `Tally ledger needed: ${clientNames[0]}` : `Tally ledger needed for ${clientNames.length} new clients`,
      content: `${addedBy.name} added ${listed} without a Tally ledger. Create ${one ? "the ledger" : "the ledgers"} in Tally (or pick an existing one) in Billing → Tally.`,
      sentById: addedBy.id,
    },
    "/dashboard/billing?tab=tally"
  );
}

export function connectorLedger(connector: { name: string; tallyLedgerName: string | null }) {
  return connector.tallyLedgerName || connector.name;
}

export interface LedgerClient {
  contactPerson: string;
  companyName: string | null;
  tallyLedgerName: string | null;
  connector: { id: string; name: string; tallyLedgerName: string | null } | null;
}

// The party ledger a client's bills go to now: the connector's, else the
// client's own Tally name, else the client's name
export function clientLedger(client: LedgerClient) {
  if (client.connector) return connectorLedger(client.connector);
  return client.tallyLedgerName || client.companyName || client.contactPerson;
}

export const ledgerClientSelect = {
  contactPerson: true,
  companyName: true,
  tallyLedgerName: true,
  connector: { select: { id: true, name: true, tallyLedgerName: true } },
} as const;

// Whether a bill shows (and reports) the client's GSTIN: always for a client
// without a connector; for a connector's client only when ticked on the bill
export function billShowsGstin(bill: { showGstin: boolean; connectorId: string | null; billNumber?: string | null }, clientConnectorId: string | null) {
  // A numbered bill keeps the connector it had at approval
  const connectorId = bill.billNumber ? bill.connectorId : clientConnectorId;
  return !connectorId || bill.showGstin;
}

// The ledger and connector fixed on bills at final approval
export async function ledgersAtApproval(billIds: string[]) {
  const bills = await prisma.bill.findMany({
    where: { id: { in: billIds } },
    select: {
      id: true,
      billToName: true,
      client: { select: ledgerClientSelect },
      // GSTR 9 & 9C of an outside party: its connector or own Tally ledger,
      // unless the bill was made out to another name
      gstr9Job: { select: { party: { select: { legalName: true, tallyLedgerName: true, connector: { select: { id: true, name: true, tallyLedgerName: true } } } } } },
    },
  });
  return new Map(
    bills.map((b) => {
      const jobParty = b.gstr9Job?.party;
      const party = !b.client && jobParty && (!b.billToName || sameName(b.billToName, jobParty.legalName)) ? jobParty : null;
      return [
        b.id,
        {
          tallyLedgerName: b.client
            ? clientLedger(b.client)
            : party
              ? party.connector
                ? connectorLedger(party.connector)
                : party.tallyLedgerName || b.billToName || party.legalName
              : b.billToName || null,
          connectorId: b.client?.connector?.id ?? party?.connector?.id ?? null,
        },
      ];
    })
  );
}

export const connectorSchema = z.object({
  name: z.string().trim().min(2, "Enter the connector's name").max(100),
  phone: z.string().trim().max(15).optional().nullable(),
  email: z.string().trim().email("Invalid email").max(75).optional().nullable().or(z.literal("")),
  tallyLedgerName: z.string().trim().max(100).optional().nullable(),
});

// Billing managers and Admin look after connectors (Billing → Connectors)
export async function connectorAccess() {
  const user = getSessionUser(await getServerSession(authOptions));
  if (!user) return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  const access = await getBillingAccess(user.id);
  if (!access || (!access.isAdmin && access.manages.length === 0)) {
    return { error: NextResponse.json({ error: "Only the billing manager or Admin can do this" }, { status: 403 }) };
  }
  return { access };
}
