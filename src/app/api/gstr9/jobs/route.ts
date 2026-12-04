import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { partyName } from "@/lib/compliance";
import { DEFAULT_GSTR9_YEAR, GSTR9_YEARS, newPartySchema, panOf } from "@/lib/gstr9";
import { jobListSelect, jobRow, logGstr9 } from "@/lib/gstr9-server";
import { seal } from "@/lib/secret-box";

// GSTR 9 & 9C (docs/GSTR9.md): every staff member can see and work on them.

// GET /api/gstr9/jobs?fy=2025 – the year's jobs, and the clients and outside
// parties to start a new one for
export async function GET(request: NextRequest) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const fy = Number(request.nextUrl.searchParams.get("fy")) || DEFAULT_GSTR9_YEAR;
  const [jobs, parties, users, connectors] = await Promise.all([
    prisma.gstr9Job.findMany({ where: { financialYear: fy }, select: jobListSelect, orderBy: { createdAt: "desc" } }),
    prisma.gstr9Party.findMany({ select: { id: true, legalName: true, tradeName: true, gstin: true }, orderBy: { legalName: "asc" } }),
    prisma.user.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.connector.findMany({ where: { active: true }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return NextResponse.json({ fy, years: GSTR9_YEARS, jobs: jobs.map(jobRow), parties, users, connectors }, { headers: { "Cache-Control": "no-store" } });
}

const createSchema = z
  .object({
    fy: z.number().int().refine((y) => (GSTR9_YEARS as readonly number[]).includes(y), "Choose a financial year"),
    clientId: z.string().min(1).optional(),
    // An outside party already saved
    partyId: z.string().min(1).optional(),
    // A new outside party
    party: newPartySchema.optional(),
    assignedToId: z.string().min(1).optional().nullable(),
  })
  .refine((b) => [b.clientId, b.partyId, b.party].filter(Boolean).length === 1, "Choose a client or an outside party");

// POST /api/gstr9/jobs – a GSTR-9 for a client's GSTIN or an outside party's
export async function POST(request: NextRequest) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const body = parseBody(createSchema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const { fy, clientId, partyId, party, assignedToId } = body.data;

  let gstin: string;
  let owner: { clientId: string } | { partyId: string };
  if (clientId) {
    const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true, gstin: true } });
    if (!client) return badRequest("Client not found");
    if (!client.gstin?.trim()) return badRequest("Save this client's GSTIN first");
    gstin = client.gstin.trim().toUpperCase();
    owner = { clientId };
  } else if (partyId) {
    const found = await prisma.gstr9Party.findUnique({ where: { id: partyId }, select: { id: true, gstin: true } });
    if (!found) return badRequest("Party not found");
    gstin = found.gstin;
    owner = { partyId };
  } else {
    const p = party!;
    gstin = p.gstin;
    // A client's GSTIN is worked on as that client, with the files already saved
    const client = await prisma.client.findFirst({
      where: { gstin: { equals: gstin, mode: "insensitive" } },
      select: { contactPerson: true, companyName: true },
    });
    if (client) return badRequest(`${gstin} is the GSTIN of ${partyName(client)}, a client: choose the client instead`);
    const existing = await prisma.gstr9Party.findUnique({ where: { gstin }, select: { legalName: true } });
    if (existing) return badRequest(`${existing.legalName} is already saved with ${gstin}: choose it from the list`);
    const created = await prisma.gstr9Party.create({
      data: {
        legalName: p.legalName,
        tradeName: p.tradeName,
        gstin,
        pan: panOf(gstin),
        address: p.address,
        contactPerson: p.contactPerson,
        phone: p.phone,
        email: p.email,
        connectorId: p.connectorId,
        tallyLedgerName: p.tallyLedgerName,
        gstUsername: p.gstUsername,
        gstPassword: p.gstPassword ? seal(p.gstPassword) : null,
        createdById: access.userId,
      },
      select: { id: true },
    });
    await logGstr9(prisma, { partyId: created.id, action: "party_added", userId: access.userId });
    owner = { partyId: created.id };
  }

  const taken = await prisma.gstr9Job.findUnique({ where: { financialYear_gstin: { financialYear: fy, gstin } }, select: { id: true } });
  if (taken) return NextResponse.json({ error: `A GSTR-9 for ${gstin} is already started for this year`, id: taken.id }, { status: 409 });
  const job = await prisma.gstr9Job.create({
    data: { financialYear: fy, gstin, ...owner, assignedToId: assignedToId ?? null, createdById: access.userId },
    select: jobListSelect,
  });
  await logGstr9(prisma, { jobId: job.id, action: "created", userId: access.userId });
  return NextResponse.json(jobRow(job), { status: 201 });
}
