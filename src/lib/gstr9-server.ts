import { Prisma } from "@prisma/client";
import { z } from "zod";
import { fileGstinsSchema, ALLOWED_TYPES, gstReadSchema, MAX_DOCUMENT_BYTES } from "@/lib/compliance-schemas";
import { gstinProblem } from "@/lib/gstin-check";
import { prisma } from "@/lib/prisma";
import { partyName } from "@/lib/compliance";
import { todayIST, utcDate } from "@/lib/compliance-periods";
import { loadPeriods } from "@/lib/gst-working";
import { paymentUsable, type GstRead } from "@/lib/gst-read/types";
import type { DocRead, PeriodResult } from "@/lib/gst-read/working";
import { buildPartyPeriods, year2b, yearReturns } from "@/lib/gstr9-working";
import { allFiled, allMonths, billDescription, FILE_KINDS, files9c, fyLabel, isMonthlyKind, readFilingQuarters, stageOf, type Gstr9FileKind } from "@/lib/gstr9";
import { defaultBillType, getBillingManagerIds, notifyBillingUsers } from "@/lib/billing";
import { readDetail } from "@/lib/gstr9-detail";
import { readJobBooks } from "@/lib/gstr9-books";
import { jsonFiles } from "@/lib/gstr9-detail-server";

// GSTR 9 & 9C on the server (docs/GSTR9.md): loading jobs and the returns
// their working is built from. Regular clients' returns come from their
// compliance documents (nothing is fetched twice); an outside party's from
// the files kept on its job.

export const jobListSelect = {
  id: true,
  financialYear: true,
  gstin: true,
  clientId: true,
  partyId: true,
  status: true,
  gstr9cMode: true,
  panTurnover: true,
  gstr9Arn: true,
  gstr9FiledOn: true,
  gstr9cArn: true,
  gstr9cFiledOn: true,
  billId: true,
  savedAt: true,
  updatedAt: true,
  remarks: true,
  client: { select: { id: true, contactPerson: true, companyName: true } },
  party: { select: { id: true, legalName: true, tradeName: true } },
  assignedTo: { select: { id: true, name: true } },
  bill: { select: { id: true, billNumber: true, status: true } },
} satisfies Prisma.Gstr9JobSelect;

type ListRow = Prisma.Gstr9JobGetPayload<{ select: typeof jobListSelect }>;

const num = (d: Prisma.Decimal | null) => (d == null ? null : Number(d));
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

export function jobRow(j: ListRow) {
  return {
    id: j.id,
    financialYear: j.financialYear,
    fy: fyLabel(j.financialYear),
    gstin: j.gstin,
    clientId: j.clientId,
    partyId: j.partyId,
    name: j.client ? partyName(j.client) : j.party ? j.party.tradeName || j.party.legalName : j.gstin,
    regular: !!j.clientId,
    status: j.status,
    stage: stageOf(j),
    gstr9cMode: j.gstr9cMode,
    panTurnover: num(j.panTurnover),
    gstr9Arn: j.gstr9Arn,
    gstr9FiledOn: day(j.gstr9FiledOn),
    gstr9cArn: j.gstr9cArn,
    gstr9cFiledOn: day(j.gstr9cFiledOn),
    bill: j.bill,
    savedAt: j.savedAt?.toISOString() ?? null,
    updatedAt: j.updatedAt.toISOString(),
    remarks: j.remarks,
    assignedTo: j.assignedTo,
  };
}
export type Gstr9JobRow = ReturnType<typeof jobRow>;

// ── The returns of a job ──

const fyStart = (fy: number) => utcDate(fy, 4);
const fyEnd = (fy: number) => utcDate(fy + 1, 3);

async function clientDocs(clientId: string, fy: number): Promise<DocRead[]> {
  const docs = await prisma.complianceDocument.findMany({
    where: { clientId, gstMonth: { gte: fyStart(fy), lte: fyEnd(fy) }, gst: { not: Prisma.DbNull } },
    select: { id: true, fileName: true, createdAt: true, gst: true },
  });
  return docs.map((d) => ({ id: d.id, fileName: d.fileName, createdAt: d.createdAt.toISOString(), read: d.gst as unknown as GstRead }));
}

// Only the returns of the job's own GSTIN
async function jobDocs(jobId: string): Promise<DocRead[]> {
  const files = await prisma.gstr9File.findMany({
    where: { jobId, gst: { not: Prisma.DbNull } },
    select: { id: true, fileName: true, createdAt: true, gst: true, job: { select: { gstin: true } } },
  });
  return files.filter((d) => (d.gst as unknown as GstRead).gstin === d.job.gstin).map((d) => ({ id: d.id, fileName: d.fileName, createdAt: d.createdAt.toISOString(), read: d.gst as unknown as GstRead }));
}

export interface JobReturns {
  periods: PeriodResult[];
  // Where each file of a period was found: the client's documents or the job
  source: "client" | "job";
}

export async function jobReturns(job: { id: string; clientId: string | null; financialYear: number; filingQuarters?: unknown }) {
  const fy = job.financialYear;
  // Quarters set by hand: those quarterly, every other month monthly
  const quarters = readFilingQuarters(job.filingQuarters, fy);
  const set = quarters ? (month: string) => (quarters.includes(month) ? ("QUARTERLY" as const) : ("MONTHLY" as const)) : undefined;
  let periods: PeriodResult[];
  let docs: DocRead[];
  if (job.clientId) {
    [periods, docs] = await Promise.all([
      loadPeriods([job.clientId], fyStart(fy), fyEnd(fy), set).then((m) => m.get(job.clientId!) ?? []),
      clientDocs(job.clientId, fy),
    ]);
  } else {
    docs = await jobDocs(job.id);
    periods = buildPartyPeriods(docs, `${fy}-04`, `${fy + 1}-03`, quarters);
  }
  return { periods, year: yearReturns(periods, docs), itc2b: year2b(periods, docs), source: job.clientId ? ("client" as const) : ("job" as const) };
}

// Every return file of the year (and of April – October next year, for 8A,
// 8C and tables 10 – 13): read in the browser when not read yet, or when its
// figures lack something read later (GSTR-3B 6.1, tax paid; 4D(1), ITC
// reclaimed)
export interface ReturnFileRow {
  id: string;
  fileName: string;
  // The GSTIN read from it: a client's file is renamed when it is saved
  gstin: string | null;
  read: boolean;
  // Not read, or read before everything now read was
  needs: boolean;
}

const RETURN_DOC_KINDS = ["RETURN_PDF", "RETURN_JSON", "GSTR1A_PDF", "GSTR1A_JSON", "GSTR2B_JSON"] as const;

const needsRead = (gst: unknown) => {
  const g = gst as (Parameters<typeof paymentUsable>[0] & { form?: string; source?: string; unbalanced?: boolean; itc?: { reclaimed?: unknown } }) | null;
  // A GSTR-1 PDF flagged as not adding up was read before the check took in
  // exempt supplies: read again
  return !g || (g.form === "GSTR3B" && g.source === "PDF" && (!paymentUsable(g) || g.itc?.reclaimed === undefined)) || (g.form === "GSTR1" && g.source === "PDF" && !!g.unbalanced);
};

export async function returnFiles(job: { id: string; clientId: string | null; financialYear: number }): Promise<ReturnFileRow[]> {
  const fy = job.financialYear;
  const from = utcDate(fy, 4);
  const to = utcDate(fy + 1, 10);
  const rows = job.clientId
    ? await prisma.complianceDocument.findMany({
        where: {
          clientId: job.clientId,
          kind: { in: [...RETURN_DOC_KINDS] },
          OR: [{ gstMonth: { gte: from, lte: to } }, { gst: { equals: Prisma.DbNull }, item: { periodEnd: { gte: from, lte: utcDate(fy + 1, 11) }, workType: { kind: { in: ["GSTR1", "GSTR3B"] } } } }],
        },
        select: { id: true, fileName: true, gst: true },
        orderBy: { createdAt: "asc" },
        take: 400,
      })
    : await prisma.gstr9File.findMany({
        where: { jobId: job.id, kind: { in: ["GSTR1_JSON", "GSTR1_PDF", "GSTR1A_PDF", "GSTR1A_JSON", "GSTR3B_PDF", "GSTR3B_JSON", "GSTR2B_JSON"] } },
        select: { id: true, fileName: true, gst: true },
        orderBy: { createdAt: "asc" },
      });
  return rows.map((d) => ({ id: d.id, fileName: d.fileName, gstin: (d.gst as unknown as GstRead | null)?.gstin ?? null, read: !!d.gst, needs: needsRead(d.gst) }));
}

// ── One job, everything the working page shows ──

export async function loadJob(id: string) {
  const job = await prisma.gstr9Job.findUnique({
    where: { id },
    select: {
      ...jobListSelect,
      prevYearAato: true,
      filingQuarters: true,
      state: true,
      detail: true,
      books: true,
      version: true,
      savedBy: { select: { name: true } },
      removePassword: true,
      createdAt: true,
      createdBy: { select: { name: true } },
      client: { select: { id: true, contactPerson: true, companyName: true, address: true, email: true, phone: true, pan: true } },
      party: {
        select: {
          id: true,
          legalName: true,
          tradeName: true,
          pan: true,
          address: true,
          contactPerson: true,
          phone: true,
          email: true,
          connectorId: true,
          connector: { select: { id: true, name: true } },
          tallyLedgerName: true,
          gstUsername: true,
          gstPassword: true,
        },
      },
      files: {
        orderBy: [{ kind: "asc" }, { month: "asc" }, { createdAt: "desc" }],
        select: { id: true, kind: true, month: true, fileName: true, size: true, createdAt: true, gst: true, uploadedBy: { select: { name: true } } },
      },
    },
  });
  if (!job) return null;
  // The job's history and the party's (password viewed, portal opened)
  const [returns, events, jsons, returnList] = await Promise.all([
    jobReturns(job),
    prisma.gstr9Event.findMany({
      where: { OR: [{ jobId: id }, ...(job.partyId ? [{ partyId: job.partyId, jobId: null }] : [])] },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { id: true, action: true, note: true, createdAt: true, user: { select: { name: true } } },
    }),
    jsonFiles(job),
    returnFiles(job),
  ]);
  const { gstPassword, ...party } = job.party ?? ({} as NonNullable<typeof job.party>);
  return {
    ...jobRow(job),
    prevYearAato: num(job.prevYearAato),
    // Quarters filed quarterly, set by hand (null: from the returns)
    filingQuarters: readFilingQuarters(job.filingQuarters, job.financialYear),
    state: job.state,
    version: job.version,
    detail: readDetail(job.detail),
    // The JSONs the detail is read from (read again when a newer one is saved)
    jsons,
    // The return files, for reading in the browser
    returnFiles: returnList,
    books: readJobBooks(job.books),
    savedBy: job.savedBy?.name ?? null,
    removePassword: job.removePassword,
    createdAt: job.createdAt.toISOString(),
    createdBy: job.createdBy.name,
    client: job.client
      ? { id: job.client.id, name: partyName(job.client), address: job.client.address, email: job.client.email, phone: job.client.phone, pan: job.client.pan }
      : null,
    // The password is never sent with the job: it is shown on asking (and logged)
    party: job.party ? { ...party, hasPassword: !!gstPassword } : null,
    files: job.files.map((f) => ({
      id: f.id,
      kind: f.kind as Gstr9FileKind,
      month: f.month ? f.month.toISOString().slice(0, 7) : null,
      fileName: f.fileName,
      size: f.size,
      createdAt: f.createdAt.toISOString(),
      read: !!f.gst,
      monthly: isMonthlyKind(f.kind),
      uploadedBy: f.uploadedBy?.name ?? null,
    })),
    events: events.map((e) => ({ id: e.id, action: e.action, note: e.note, at: e.createdAt.toISOString(), by: e.user?.name ?? null })),
    ...returns,
  };
}
export type Gstr9JobDetail = NonNullable<Awaited<ReturnType<typeof loadJob>>>;

export async function logGstr9(
  tx: Prisma.TransactionClient | typeof prisma,
  data: { jobId?: string | null; partyId?: string | null; action: string; note?: string | null; userId: string }
) {
  await tx.gstr9Event.create({ data: { ...data, note: data.note?.slice(0, 500) ?? null } });
}

export const gstr9StorageKey = (jobId: string, sha256: string, gzipped: boolean) => `gstr9/${jobId}/${sha256}${gzipped ? ".gz" : ""}`;

// ── Billing (docs/GSTR9.md §12) ──

// Once everything due is filed: one draft MVC bill for the GSTIN (GSTR-9,
// and 9C when filed), the regular client's or made out to the outside party.
// The billing manager enters the fee and approves it as usual. An outside
// party's portal password is removed then, if the job says so.
// Returns the new bill's id, or null when nothing was done.
export async function billIfFiled(jobId: string, userId: string): Promise<string | null> {
  const job = await prisma.gstr9Job.findUnique({
    where: { id: jobId },
    select: {
      id: true,
      financialYear: true,
      gstin: true,
      clientId: true,
      partyId: true,
      gstr9cMode: true,
      gstr9Arn: true,
      gstr9FiledOn: true,
      gstr9cArn: true,
      gstr9cFiledOn: true,
      billId: true,
      removePassword: true,
      client: { select: { contactPerson: true, companyName: true } },
      party: { select: { legalName: true, tradeName: true, address: true, gstPassword: true } },
    },
  });
  if (!job || !allFiled(job)) return null;
  const with9c = files9c(job.gstr9cMode);
  const name = job.client ? partyName(job.client) : job.party?.legalName ?? job.gstin;

  if (job.party && job.removePassword && job.party.gstPassword) {
    await prisma.gstr9Party.update({ where: { id: job.partyId! }, data: { gstPassword: null } });
    await logGstr9(prisma, { jobId, partyId: job.partyId, action: "password_removed", note: "Removed after filing", userId });
  }
  if (job.billId) return null;

  const type = await defaultBillType("MVC", job.clientId);
  const arns = [`GSTR-9 ARN: ${job.gstr9Arn}`, with9c && job.gstr9cArn ? `GSTR-9C ARN: ${job.gstr9cArn}` : null].filter(Boolean).join("\n");
  const filedOn = [job.gstr9FiledOn, with9c ? job.gstr9cFiledOn : null].filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
  const billId = await prisma.$transaction(async (tx) => {
    // Raised once, whoever saves the last ARN first
    const fresh = await tx.gstr9Job.findUnique({ where: { id: jobId }, select: { billId: true } });
    if (fresh?.billId) return null;
    const bill = await tx.bill.create({
      data: {
        company: "MVC",
        type,
        description: `${billDescription(job.financialYear, with9c)}\nGSTIN: ${job.gstin}\n${arns}`,
        workDate: filedOn ?? todayIST(),
        remark: "GSTR 9 & 9C: enter the fee",
        amount: null,
        clientId: job.clientId,
        createdById: userId,
        ...(job.party && {
          billToName: job.party.legalName,
          billToAddress: job.party.address,
          billToGstin: job.gstin,
        }),
        tallyLineDescription: `GSTR-9${with9c ? " & 9C" : ""} - FY ${fyLabel(job.financialYear)}`,
      },
    });
    await tx.gstr9Job.update({ where: { id: jobId }, data: { billId: bill.id } });
    await logGstr9(tx, { jobId, action: "billed", note: "Draft bill sent to billing", userId });
    return bill.id;
  });
  if (billId) {
    const managerIds = await getBillingManagerIds("MVC");
    await notifyBillingUsers(managerIds.filter((id) => id !== userId), {
      title: "GSTR-9 ready for billing",
      content: `${billDescription(job.financialYear, with9c)} for ${name} (${job.gstin}) is filed (MVC). Enter the fee and approve the bill.`,
      sentById: userId,
    });
  }
  return billId;
}

// ── Files kept on a job (docs/GSTR9.md §6) ──

export const gstr9FileSchema = z
  .object({
    kind: z.enum(FILE_KINDS),
    // Monthly returns: the month ("2025-04")
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional()
      .nullable(),
    fileName: z.string().trim().min(1).max(150),
    contentType: z.enum(ALLOWED_TYPES as [string, ...string[]], { errorMap: () => ({ message: "Upload a PDF, JSON, Excel, CSV, ZIP or image file" }) }),
    // Books from Tally may be larger (checked below)
    size: z.number().int().positive().max(80 * 1024 * 1024, "The file is larger than 80 MB"),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    gzipped: z.boolean(),
    gst: gstReadSchema.optional().nullable(),
    gstins: fileGstinsSchema.optional().nullable(),
  })
  .refine((f) => !isMonthlyKind(f.kind) || !!f.month || !!f.gst, "Choose the month of the return")
  .refine((f) => f.kind === "TALLY_BOOKS" || f.size <= MAX_DOCUMENT_BYTES, "The file is larger than 15 MB");

// Whether a file may go on this job; null when it may
export async function gstr9FileProblem(
  job: { clientId: string | null; gstin: string; financialYear: number },
  f: z.infer<typeof gstr9FileSchema>
): Promise<string | null> {
  if (job.clientId && isMonthlyKind(f.kind)) {
    return "A client's monthly returns are kept in Compliance (Upload documents or the GST download): they show here from there";
  }
  // Its GSTIN against the job's (the books from Tally carry none: their
  // company is chosen by staff)
  if (f.kind !== "TALLY_BOOKS") {
    const problem = gstinProblem(f.gst ? [{ name: f.fileName, owner: f.gst.gstin, gstins: [f.gst.gstin], list: false }] : f.gstins, job.gstin, f.kind !== "OTHER");
    if (problem) return problem;
  }
  const month = f.gst?.month ?? f.month;
  if (month && isMonthlyKind(f.kind) && !allMonths(job.financialYear).includes(month)) return `${month} is outside FY ${fyLabel(job.financialYear)} and its specified period`;
  return null;
}
