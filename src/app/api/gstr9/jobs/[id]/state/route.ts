import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { notFound, parseBody, requireComplianceAccess } from "@/lib/compliance-api";
import { BOOK_ADD_GROUPS, COLS } from "@/lib/gstr9-working";
import { HSN_DESC_MAX } from "@/lib/gstr9-detail";
import { cleanReason, COLS9C, EXTRA14_MAX, INCOME_MAX, REASON_TABLES, REASONS_MAX } from "@/lib/gstr9c";

type Params = { params: Promise<{ id: string }> };

const cell = z.number().min(-1e13).max(1e13);
const values = z.record(z.enum(COLS), cell.nullable()).transform((v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)));
const heads = z.object({ taxable: cell, igst: cell, cgst: cell, sgst: cell, cess: cell });
const month = z.object({ sales: heads.optional(), notes: heads.optional(), exempt: cell.optional(), itc: heads.optional(), rcmOut: heads.optional(), rcmIn: heads.optional(), itcReversed: heads.optional() });
const rateKey = z.string().max(10);
const rateTable = z.record(rateKey, z.object({ sales: heads, notes: heads }));
const hsnLine = z.object({
  hsn: z.string().max(20),
  desc: z.string().transform((s) => s.slice(0, HSN_DESC_MAX)),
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
const by = z.string().max(100);
const at = z.string().max(40);
const portalRead = z
  .object({ rows: z.record(z.string().max(10), values), fileName: z.string().max(300), at, by, unread: z.array(z.string().max(10)).max(200), fy: z.number().int().nullable().optional() })
  .nullable()
  .optional();
const reviewPoint = z.object({
  id: z.string().max(60),
  level: z.enum(["error", "warn", "info"]),
  area: z.string().max(100),
  table: z.string().max(20).optional(),
  text: z.string().max(3000),
  action: z.string().max(3000).optional(),
  amount: cell.optional(),
});
// GSTR-9C as typed; reasons are kept as the portal accepts them
const r9cReason = z.string().max(5000).transform(cleanReason);
const values9c = z.record(z.enum(COLS9C), cell.nullable()).transform((v) => Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)));
const r9c = z.object({
  rows: z.record(z.string().max(10), values9c).optional(),
  income: z.array(z.object({ label: z.string().max(100).transform(cleanReason), amount: cell })).max(INCOME_MAX).optional(),
  rcm: z.object({ out: z.record(z.string().max(10), values9c).nullable().optional(), in: values9c.nullable().optional() }).nullable().optional(),
  reasons: z.record(z.enum(REASON_TABLES), z.array(r9cReason).max(REASONS_MAX)).optional(),
  labels: z.record(z.string().max(10), z.string().max(100).transform(cleanReason)).optional(),
  act: z.string().max(100).transform(cleanReason).optional(),
  use14: z.boolean().optional(),
  audited: cell.nullable().optional(),
  extra14: z.number().int().min(0).max(EXTRA14_MAX).optional(),
  final: z.object({ at, by, print: z.string().max(40) }).nullable().optional(),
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
        .object({ kind: z.enum(["tally", "returns"]), at: z.string().max(40), by: z.string().max(100), companies: z.array(z.string().max(150)).max(20), branch: z.object({ sales: heads, itc: heads }).optional() })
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
      review: z
        .record(
          z.string().max(300),
          z.object({
            treat: z.enum(["leave", "include", "sales", "note", "rcm"]).optional(),
            fix: z.object({ igst: cell, cgst: cell, sgst: cell }).optional(),
            sides: z
              .object({
                sales: z.union([z.literal("keep"), z.object({ igst: cell, cgst: cell, sgst: cell })]).optional(),
                itc: z.union([z.literal("keep"), z.object({ igst: cell, cgst: cell, sgst: cell })]).optional(),
              })
              .optional(),
            move: z.enum(["sales", "itc"]).optional(),
            rejected: z.boolean().optional(),
            by,
            at,
          })
        )
        .optional(),
      portal: z.object({ system: portalRead, prev: portalRead }).optional(),
      table8a: z
        .object({
          total: values,
          parts: z.record(z.string().max(20), values),
          documents: z.number().int().min(0),
          notAvailable: z.object({ count: z.number().int().min(0), reasons: z.array(z.string().max(300)).max(50) }),
          gstin: z.string().max(20).nullable(),
          fy: z.string().max(10).nullable(),
          generatedAt: z.string().max(40).nullable(),
          fileName: z.string().max(300),
          at,
          by,
        })
        .nullable()
        .optional(),
      oneARate: rateKey.nullable().optional(),
      oneAByRate: rateTable.nullable().optional(),
      oneAMonths: z.record(z.string().regex(/^\d{4}-\d{2}$/), z.object({ b2b: rateTable.optional(), b2c: rateTable.optional() })).optional(),
      itc6b: z
        .object({ cg: values, is: values, bills: z.object({ cg: z.number().int().min(0), is: z.number().int().min(0) }), notIn2b: z.object({ cg: values, is: values, count: z.number().int().min(0) }),
          list: z
            .array(
              z.object({
                k: z.string().max(200),
                no: z.string().max(100),
                party: z.string().max(200).optional(),
                g: z.string().max(20).optional(),
                d: z.string().max(10),
                t: z.enum(["cg", "is"]),
                v: values,
                in2b: z.enum(["year", "next", "none"]),
                m: z.string().max(7).optional(),
                nk: z.string().max(200).optional(),
              })
            )
            .max(20000)
            .optional(),
          late: z.array(z.string().max(200)).max(20000).optional(),
          at,
          by,
        })
        .nullable()
        .optional(),
      baseNotes: z.record(z.string().max(20), z.string().max(2000)).optional(),
      final: z.object({ at, by, table9: z.literal("4N").optional() }).nullable().optional(),
      booksHsn: z.array(z.object({ hsn: z.string().max(20), rate: rateKey, taxable: cell, qty: cell })).max(5000).nullable().optional(),
      hsnClaude: z.object({ at, by, notes: z.string().max(5000).optional() }).nullable().optional(),
      claudeReview: z.object({ at, by, summary: z.string().max(5000).optional(), points: z.array(reviewPoint).max(500) }).nullable().optional(),
      booksAdjust: z.object({ prev: z.object({ by, at }).nullable().optional(), next: z.object({ by, at }).nullable().optional() }).nullable().optional(),
      earlierKeep: z.record(z.string().regex(/^(late|amend)\|\d{4}-\d{2}$/), z.object({ by, at })).optional(),
      prevKeep: z.object({ by, at }).nullable().optional(),
      r9c: r9c.nullable().optional(),
      bookAdds: z
        .array(
          z.object({
            id: z.string().max(60),
            key: z.string().regex(/^(\d{4}-\d{2}|year)$/),
            group: z.enum(BOOK_ADD_GROUPS),
            h: heads,
            reason: z.string().trim().min(3, "Give the reason for each figure added to the books").max(500),
            by,
            at,
          })
        )
        .max(500)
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
