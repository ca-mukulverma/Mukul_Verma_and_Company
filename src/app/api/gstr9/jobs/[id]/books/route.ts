import { randomUUID } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { logGstr9 } from "@/lib/gstr9-server";
import { cutNotes, readJobBooks, ROLE_KEYS, type BooksSource, type JobBooks, type Role } from "@/lib/gstr9-books";

type Params = { params: Promise<{ id: string }> };

// The books of a GSTR-9 from Tally (docs/GSTR9.md §7.5): the Tally companies
// read for the job (each one file on the job), which of their vouchers are
// this GSTIN's, and each company's ledger mapping.

const filter = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("gstin") }),
  z.object({ kind: z.literal("voucherTypes"), list: z.array(z.string().max(60)).min(1).max(200) }),
]);
const mapping = z.object({
  ledgers: z.record(z.string().max(150), z.object({ role: z.enum(ROLE_KEYS as [Role, ...Role[]]), rate: z.number().positive().max(100).optional() })),
  source: z.enum(["claude", "staff"]),
  notes: z.string().transform(cutNotes).optional(),
});

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("add"),
    company: z.string().trim().min(1).max(150),
    fileId: z.string().min(1).max(36),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    vouchers: z.number().int().min(0),
    readAt: z.string().max(40),
    how: z.enum(["tally", "xml"]),
    // Replaces the company's earlier read (keeping its mapping)
    replaces: z.string().max(36).optional(),
  }),
  z.object({ action: z.literal("filter"), sourceId: z.string().max(36), filter }),
  z.object({ action: z.literal("mapping"), sourceId: z.string().max(36), mapping: mapping.nullable() }),
  z.object({ action: z.literal("remove"), sourceId: z.string().max(36) }),
]);

// GET /api/gstr9/jobs/[id]/books – the companies and their mappings
export async function GET(_request: NextRequest, { params }: Params) {
  const { error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const job = await prisma.gstr9Job.findUnique({ where: { id }, select: { books: true } });
  if (!job) return notFound("GSTR-9 not found");
  return NextResponse.json(readJobBooks(job.books), { headers: { "Cache-Control": "no-store" } });
}

// PUT /api/gstr9/jobs/[id]/books { action, … } – adds a company read from
// Tally, sets which vouchers are this GSTIN's, saves a mapping, removes one
export async function PUT(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(schema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const b = body.data;
  const result = await prisma.$transaction(async (tx) => {
    const job = await tx.gstr9Job.findUnique({ where: { id }, select: { books: true, billId: true } });
    if (!job) return { error: notFound("GSTR-9 not found") };
    if (job.billId) return { error: badRequest("Filed and billed: the books can't be changed") };
    const books: JobBooks = readJobBooks(job.books);
    let note = "";
    if (b.action === "add") {
      const file = await tx.gstr9File.findFirst({ where: { id: b.fileId, jobId: id, kind: "TALLY_BOOKS" }, select: { id: true } });
      if (!file) return { error: badRequest("The books file isn't on this GSTR-9: read it again") };
      const was = books.sources.find((s) => s.id === b.replaces) ?? books.sources.find((s) => s.company.toLowerCase() === b.company.toLowerCase());
      const source: BooksSource = {
        id: was?.id ?? randomUUID(),
        company: b.company,
        fileId: b.fileId,
        from: b.from,
        to: b.to,
        vouchers: b.vouchers,
        readAt: b.readAt,
        pulledBy: access.name ?? "",
        pulledAt: new Date().toISOString(),
        how: b.how,
        filter: was?.filter ?? { kind: "all" },
        mapping: was?.mapping ?? null,
      };
      books.sources = was ? books.sources.map((s) => (s.id === was.id ? source : s)) : [...books.sources, source];
      // The older file of the company goes
      if (was && was.fileId !== b.fileId) await tx.gstr9File.deleteMany({ where: { id: was.fileId, jobId: id } });
      note = `${b.company}: ${b.vouchers} vouchers read (${b.from} to ${b.to})`;
    } else {
      const source = books.sources.find((s) => s.id === b.sourceId);
      if (!source) return { error: notFound("That Tally company isn't on this GSTR-9") };
      if (b.action === "filter") {
        source.filter = b.filter;
        note = `${source.company}: vouchers taken: ${b.filter.kind === "voucherTypes" ? b.filter.list.join(", ") : b.filter.kind}`;
      } else if (b.action === "mapping") {
        source.mapping = b.mapping ? { ...b.mapping, by: access.name ?? "", at: new Date().toISOString() } : null;
        note = `${source.company}: ledger mapping ${b.mapping ? `saved (${b.mapping.source === "claude" ? "from Claude" : "by staff"}, ${Object.keys(b.mapping.ledgers).length} ledgers)` : "cleared"}`;
      } else {
        books.sources = books.sources.filter((s) => s.id !== source.id);
        await tx.gstr9File.deleteMany({ where: { id: source.fileId, jobId: id } });
        note = `${source.company}: removed`;
      }
    }
    await tx.gstr9Job.update({ where: { id }, data: { books: books as unknown as Prisma.InputJsonValue } });
    await logGstr9(tx, { jobId: id, action: "books", note, userId: access.userId });
    return { books };
  });
  if ("error" in result && result.error) return result.error;
  return NextResponse.json(result.books);
}
