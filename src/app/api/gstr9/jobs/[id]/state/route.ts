import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { COLS } from "@/lib/gstr9-working";

type Params = { params: Promise<{ id: string }> };

const cell = z.number().min(-1e13).max(1e13);
const values = z.record(z.enum(COLS), cell.nullable()).transform((v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)));
const heads = z.object({ taxable: cell, igst: cell, cgst: cell, sgst: cell, cess: cell });
const month = z.object({ sales: heads.optional(), notes: heads.optional(), exempt: cell.optional(), itc: heads.optional(), rcm: heads.optional() });
const rateKey = z.string().max(10);
const rateTable = z.record(rateKey, z.object({ sales: heads, notes: heads }));
const hsnLine = z.object({
  hsn: z.string().max(20),
  desc: z.string().max(300),
  uqc: z.string().max(10),
  qty: cell,
  rate: rateKey,
  taxable: cell,
  igst: cell,
  cgst: cell,
  sgst: cell,
  cess: cell,
  conc: z.boolean().optional(),
});
const docKeys = z.array(z.string().max(200)).max(20_000);

const schema = z.object({
  version: z.number().int().min(0),
  state: z
    .object({
      books: z.record(z.string().regex(/^\d{4}-\d{2}$/), month),
      overrides: z.record(z.string().max(10), values),
      notes: z.record(z.string().max(10), z.string().max(1000)),
      booksMode: z.enum(["monthly", "yearly"]).optional(),
      booksYear: month.optional(),
      bookRates: z.record(z.string().regex(/^(\d{4}-\d{2}|year)$/), z.object({ same: z.boolean().optional(), rates: rateTable.optional() })).optional(),
      booksSource: z
        .object({ kind: z.literal("tally"), at: z.string().max(40), by: z.string().max(100), companies: z.array(z.string().max(150)).max(20) })
        .nullable()
        .optional(),
      hsn: z.array(hsnLine).max(5000).nullable().optional(),
      claimed: z.object({ next: docKeys.optional(), prev: docKeys.optional() }).optional(),
      issues: z
        .record(
          z.string().max(200),
          z.object({ done: z.boolean().optional(), reason: z.string().max(60).optional(), note: z.string().max(500).optional(), to: z.string().max(36).optional() })
        )
        .optional(),
    })
    .refine((s) => JSON.stringify(s).length < 3_000_000, "The working is too large"),
});

// PUT /api/gstr9/jobs/[id]/state { version, state } – saves the working
// (books typed, figures changed, notes). Saved on top of the version the
// browser had: if someone saved in between, nothing is saved and the newer
// version is sent back, so nobody's typing is lost silently.
export async function PUT(request: NextRequest, { params }: Params) {
  const { access, error } = await requireComplianceAccess();
  if (error) return error;
  const { id } = await params;
  const body = parseBody(schema, await request.json().catch(() => null));
  if (body.error) return body.error;
  const { version, state } = body.data;
  const savedAt = new Date();
  const { count } = await prisma.gstr9Job.updateMany({
    where: { id, version },
    data: { state, version: { increment: 1 }, savedAt, savedById: access.userId },
  });
  if (count === 0) {
    const now = await prisma.gstr9Job.findUnique({ where: { id }, select: { version: true, state: true, savedAt: true, savedBy: { select: { name: true } } } });
    if (!now) return notFound("GSTR-9 not found");
    return NextResponse.json(
      { error: `${now.savedBy?.name ?? "Someone"} saved this working after you opened it. Their version is loaded: type your change again.`, ...now },
      { status: 409 }
    );
  }
  // Work has begun
  await prisma.gstr9Job.updateMany({ where: { id, status: "pending" }, data: { status: "working" } });
  return NextResponse.json({ version: version + 1, savedAt: savedAt.toISOString(), savedBy: access.name });
}
