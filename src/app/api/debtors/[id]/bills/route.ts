import { NextResponse } from "next/server";
import { getBillingAccess } from "@/lib/billing";
import { billsForLedger, MAX_LEDGER_BILLS } from "@/lib/ledger-bills";
import { debtorsUser, loadLedger, notAllowed } from "@/lib/tally-debtors";

export const dynamic = "force-dynamic";

// GET /api/debtors/[id]/bills – the ledger's bills from the Billing List, to
// attach to the ledger's email. Only the Billing Lists the user sees: none
// (canAttach false) for someone with Debtors but no Billing List.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await debtorsUser();
  if (!user) return notAllowed();
  const { id } = await params;
  const ledger = await loadLedger(id);
  if (!ledger) return NextResponse.json({ error: "This ledger is no longer in the Tally data" }, { status: 404 });

  const access = await getBillingAccess(user.id);
  const canAttach = !!access && access.listCompanies.includes(ledger.entity);
  const bills = canAttach ? await billsForLedger(ledger.entity, ledger.name, access!) : [];
  return NextResponse.json({ canAttach, max: MAX_LEDGER_BILLS, bills });
}
