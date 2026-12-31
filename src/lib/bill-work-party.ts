import type { Prisma } from "@prisma/client";

// Whose GST work a bill is for. A return's bill (Compliance, GSTR 9 & 9C) may
// be billed to someone else's ledger, e.g. whoever referred the party: the
// party is then named in the bill's remark and the Tally narration, so the
// bill can still be identified (docs/BILLING.md).

const nameSelect = { contactPerson: true, companyName: true, gstin: true } as const;

const workSelect = {
  complianceItem: { select: { client: { select: nameSelect } } },
  gstr9Job: { select: { gstin: true, client: { select: nameSelect }, party: { select: { legalName: true } } } },
} as const;

// A reissued bill's work stays linked to the bill first raised; a bill
// reissued twice is followed back as well
export const workPartyInclude = {
  ...workSelect,
  reissuedFrom: {
    select: { id: true, billNumber: true, ...workSelect, reissuedFrom: { select: workSelect } },
  },
} satisfies Prisma.BillInclude;

interface Named {
  contactPerson: string;
  companyName: string | null;
  gstin?: string | null;
}

interface WorkLinks {
  complianceItem?: { client: Named } | null;
  gstr9Job?: { gstin: string; client: Named | null; party: { legalName: string } | null } | null;
  reissuedFrom?: WorkLinks | null;
}

export interface WorkParty {
  name: string;
  gstin: string | null;
}

const nameOf = (c: Named) => c.companyName || c.contactPerson;
const same = (a?: string | null, b?: string | null) => !!a?.trim() && a.trim().toUpperCase() === b?.trim().toUpperCase();

function linkedParty(bill: WorkLinks): WorkParty | null {
  const job = bill.gstr9Job;
  if (job) return { name: job.client ? nameOf(job.client) : job.party?.legalName ?? job.gstin, gstin: job.gstin };
  const client = bill.complianceItem?.client;
  if (client) return { name: nameOf(client), gstin: client.gstin ?? null };
  return bill.reissuedFrom ? linkedParty(bill.reissuedFrom) : null;
}

// The party the return was filed for, when the bill is made out to someone
// else; null when they are the same (by name or GSTIN) or it isn't GST work
export function otherWorkParty(bill: WorkLinks & { client: Named | null; billToName: string | null; billToGstin?: string | null }): WorkParty | null {
  const party = linkedParty(bill);
  if (!party) return null;
  const billed = bill.client ? { name: nameOf(bill.client), gstin: bill.client.gstin } : { name: bill.billToName, gstin: bill.billToGstin };
  if (!billed.name) return null; // no client chosen yet
  return same(party.name, billed.name) || same(party.gstin, billed.gstin) ? null : party;
}

// The bill's remark as shown: the party first, then what was typed
export function remarkWithParty(party: WorkParty | null, remark: string | null) {
  if (!party) return remark;
  const line = `Party: ${party.name}${party.gstin ? ` (${party.gstin})` : ""}`;
  return remark ? `${line} – ${remark}` : line;
}
