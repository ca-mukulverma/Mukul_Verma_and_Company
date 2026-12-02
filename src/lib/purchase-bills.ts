import { PurchaseBillList } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { monthKey } from "@/lib/compliance-periods";

// A client's running record of purchase bills that need follow-up (see
// docs/GST_CHAIN.md#the-bills-record), kept by the GSTR-2B reconciliations:
//   TO_ENTER   in GSTR-2B, not in the books → to be entered in Tally
//   NOT_IN_2B  in the books, not in GSTR-2B → the supplier hasn't reported it
//   DEFERRED   ITC deferred (4B(2)) → reclaimed in a later GSTR-3B (4D(1))
// Each finalised reconciliation adds its new bills and closes the ones it now
// finds: a TO_ENTER bill found in the books, a NOT_IN_2B bill found in the 2B.
// Bills are matched by GSTIN + kind + invoice number without spaces, symbols
// or leading zeros (the same key the reconciliation uses).

export const billSchema = z.object({
  key: z.string().min(3).max(120),
  gstin: z.string().max(15),
  supplier: z.string().max(150).nullable().optional(),
  kind: z.string().max(10),
  no: z.string().max(40),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  taxable: z.number().finite(),
  I: z.number().finite(),
  C: z.number().finite(),
  S: z.number().finite(),
  X: z.number().finite(),
});
export type BillInput = z.infer<typeof billSchema>;

export const trackSchema = z.object({
  toEnter: z.array(billSchema).max(20_000),
  notIn2B: z.array(billSchema).max(20_000),
  deferred: z.array(billSchema).max(20_000),
  // Every bill key in the books and in the 2B of this reconciliation
  booksKeys: z.array(z.string().max(120)).max(100_000),
  twoBKeys: z.array(z.string().max(120)).max(100_000),
});
export type TrackInput = z.infer<typeof trackSchema>;

// Postgres takes at most 32,767 values in one query
function chunks<T>(list: T[], size = 5000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const toDate = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00Z`) : null);

// Applies one finalised 2B reconciliation (its month) to the record
export async function applyReconciliation(clientId: string, month: Date, input: TrackInput, userId: string) {
  const now = new Date();
  const found = async (list: PurchaseBillList, keys: string[]) => {
    let count = 0;
    for (const part of chunks(keys)) {
      const r = await prisma.purchaseBill.updateMany({
        where: { clientId, list, done: false, docKey: { in: part } },
        data: { done: true, doneAt: now, doneHow: "found", doneMonth: month, doneById: userId },
      });
      count += r.count;
    }
    return { count };
  };
  // Bills now found: entered in the books, or reported in the 2B
  const entered = await found("TO_ENTER", input.booksKeys);
  const reported = await found("NOT_IN_2B", input.twoBKeys);

  // New bills in one insert; bills already on the record only get "last seen"
  const add = async (list: PurchaseBillList, bills: BillInput[], skip: Set<string>) => {
    const wanted = new Map<string, BillInput>();
    for (const b of bills) if (!skip.has(b.key)) wanted.set(b.key, b);
    if (!wanted.size) return 0;
    const keys = [...wanted.keys()];
    const existing = new Set<string>();
    for (const part of chunks(keys)) {
      for (const r of await prisma.purchaseBill.findMany({ where: { clientId, list, docKey: { in: part } }, select: { docKey: true } })) existing.add(r.docKey);
    }
    for (const part of chunks(keys.filter((k) => existing.has(k)))) {
      await prisma.purchaseBill.updateMany({ where: { clientId, list, docKey: { in: part }, lastMonth: { lt: month } }, data: { lastMonth: month } });
    }
    const fresh = keys.filter((k) => !existing.has(k)).map((k) => {
      const b = wanted.get(k)!;
      return {
        clientId,
        list,
        docKey: k,
        gstin: (b.gstin || "-").slice(0, 15),
        supplier: b.supplier?.slice(0, 150) || null,
        kind: b.kind.slice(0, 10),
        docNo: b.no.slice(0, 40) || "-",
        docDate: toDate(b.date),
        taxable: b.taxable,
        igst: b.I,
        cgst: b.C,
        sgst: b.S,
        cess: b.X,
        firstMonth: month,
        lastMonth: month,
      };
    });
    for (const part of chunks(fresh, 1000)) await prisma.purchaseBill.createMany({ data: part, skipDuplicates: true });
    return fresh.length;
  };
  const booksKeys = new Set(input.booksKeys);
  const twoBKeys = new Set(input.twoBKeys);
  const toEnter = await add("TO_ENTER", input.toEnter, booksKeys);
  const notIn2B = await add("NOT_IN_2B", input.notIn2B, twoBKeys);
  const deferred = await add("DEFERRED", input.deferred, new Set());
  // A bill no longer deferred in this month's choices stops being deferred
  const deferredKeys = input.deferred.map((b) => b.key);
  await prisma.purchaseBill.deleteMany({
    where: { clientId, list: "DEFERRED", done: false, firstMonth: month, ...(deferredKeys.length && { docKey: { notIn: deferredKeys } }) },
  });
  return { added: { toEnter, notIn2B, deferred }, closed: { entered: entered.count, reported: reported.count } };
}

// Deferred ITC claimed in a GSTR-3B (4D(1))
export async function markReclaimed(clientId: string, ids: string[], month: Date, userId: string) {
  if (!ids.length) return 0;
  const { count } = await prisma.purchaseBill.updateMany({
    where: { clientId, list: "DEFERRED", done: false, id: { in: ids } },
    data: { done: true, doneAt: new Date(), doneHow: "reclaimed", doneMonth: month, doneById: userId },
  });
  return count;
}

export async function billsOf(clientId: string, showDone: boolean) {
  const rows = await prisma.purchaseBill.findMany({
    where: { clientId, ...(showDone ? { done: true, doneAt: { gte: new Date(Date.now() - 180 * 86_400_000) } } : { done: false }) },
    orderBy: [{ list: "asc" }, { firstMonth: "asc" }, { supplier: "asc" }, { docNo: "asc" }],
    take: 3000,
    select: {
      id: true,
      list: true,
      gstin: true,
      supplier: true,
      kind: true,
      docNo: true,
      docDate: true,
      taxable: true,
      igst: true,
      cgst: true,
      sgst: true,
      cess: true,
      firstMonth: true,
      lastMonth: true,
      done: true,
      doneAt: true,
      doneHow: true,
      doneBy: { select: { name: true } },
    },
  });
  return rows.map((r) => ({
    ...r,
    docDate: r.docDate ? r.docDate.toISOString().slice(0, 10) : null,
    taxable: Number(r.taxable),
    igst: Number(r.igst),
    cgst: Number(r.cgst),
    sgst: Number(r.sgst),
    cess: Number(r.cess),
    firstMonth: monthKey(r.firstMonth),
    lastMonth: monthKey(r.lastMonth),
    doneAt: r.doneAt?.toISOString() ?? null,
    doneBy: r.doneBy?.name ?? null,
  }));
}
