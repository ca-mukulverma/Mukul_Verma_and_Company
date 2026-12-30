import { prisma } from "@/lib/prisma";
import { partyName } from "@/lib/compliance";
import { jobReturns } from "@/lib/gstr9-server";
import { readDetail } from "@/lib/gstr9-detail";
import { autoBookAdds, booksRatesYear, booksYear, emptyState, gstr9Values, periodRates, readState, workPeriods } from "@/lib/gstr9-working";
import { r9cFinal, r9cWorking } from "@/lib/gstr9c";
import type { FirmGstin } from "@/lib/gstr9-firm";
import { panOf } from "@/lib/gstr9";
import { round2 } from "@/lib/gst-read/types";

// Turnover of the whole firm (docs/GSTR9.md §4.3): GSTR-9C is decided on all
// the GSTINs of a PAN together. Each GSTIN's turnover is its GSTR-9's (5N +
// 10 - 11) where one is started here, else what its returns saved in
// Compliance give. A GSTIN with returns missing is counted short, and said so.

export interface PanGstin {
  gstin: string;
  name: string;
  // Its GSTR-9 of the year here (null: not started)
  jobId: string | null;
  // null: nothing saved to work it out from
  turnover: number | null;
  // Periods whose GSTR-3B isn't saved
  missing: number;
  this: boolean;
  // Its GSTR-9C figures as saved, for the statement of the firm
  firm?: FirmGstin;
}
export interface PanTurnover {
  pan: string;
  list: PanGstin[];
  total: number;
}

export async function panTurnoverOf(jobId: string): Promise<PanTurnover | null> {
  const job = await prisma.gstr9Job.findUnique({ where: { id: jobId }, select: { gstin: true, financialYear: true } });
  const pan = job && panOf(job.gstin);
  if (!job || !pan) return null;
  const fy = job.financialYear;
  const [jobs, clients, parties] = await Promise.all([
    prisma.gstr9Job.findMany({
      where: { financialYear: fy, gstin: { contains: pan } },
      select: {
        id: true,
        gstin: true,
        clientId: true,
        financialYear: true,
        gstr9FiledOn: true,
        filingQuarters: true,
        state: true,
        detail: true,
        client: { select: { contactPerson: true, companyName: true } },
        party: { select: { legalName: true, tradeName: true } },
      },
    }),
    prisma.client.findMany({ where: { gstin: { contains: pan, mode: "insensitive" } }, select: { id: true, gstin: true, contactPerson: true, companyName: true } }),
    prisma.gstr9Party.findMany({ where: { gstin: { contains: pan } }, select: { gstin: true, legalName: true } }),
  ]);
  const list = new Map<string, PanGstin>();
  for (const j of jobs) {
    if (panOf(j.gstin) !== pan) continue;
    const r = await jobReturns(j);
    const state = readState(j.state, fy);
    const detail = readDetail(j.detail);
    const values = gstr9Values(r.year, r.itc2b, state, detail, j.gstr9FiledOn?.toISOString() ?? null);
    // As the GSTR-9 page works it out
    const periods = workPeriods(r.periods);
    const work = { ...state, autoBookAdds: autoBookAdds(state, detail, periods) };
    const books = booksYear(work, r.periods.flatMap((p) => p.months));
    const working = r9cWorking({ fy, values, year: r.year, books, booksRates: booksRatesYear(periodRates(work, periods, detail, r.year)), state: work, periods });
    const missing = r.year.missing3b.length;
    const turnover = values.get("TT")?.value.taxable ?? 0;
    list.set(j.gstin, {
      gstin: j.gstin,
      name: j.client ? partyName(j.client) : j.party?.legalName ?? j.gstin,
      jobId: j.id,
      turnover: turnover === 0 && missing >= r.periods.length ? null : turnover,
      missing,
      this: j.id === jobId,
      firm: {
        booksIn: books.months > 0,
        final: !!state.final,
        final9c: r9cFinal(state, working) === "final",
        values: Object.fromEntries([...working.values].map(([code, x]) => [code, x.value])),
        reasons: state.r9c?.reasons ?? {},
        labels: state.r9c?.labels ?? {},
        act: state.r9c?.act ?? null,
        audited: state.r9c?.audited ?? null,
        branch: state.booksSource?.kind === "tally" ? state.booksSource.branch ?? null : null,
      },
    });
  }
  // The firm's other GSTINs that are clients, with no GSTR-9 started
  for (const c of clients) {
    const gstin = c.gstin!.trim().toUpperCase();
    if (panOf(gstin) !== pan || list.has(gstin)) continue;
    const r = await jobReturns({ id: "", clientId: c.id, financialYear: fy });
    const turnover = gstr9Values(r.year, r.itc2b, emptyState()).get("TT")?.value.taxable ?? 0;
    const missing = r.year.missing3b.length;
    list.set(gstin, { gstin, name: partyName(c), jobId: null, turnover: turnover === 0 && missing >= r.periods.length ? null : turnover, missing, this: false });
  }
  for (const p of parties) {
    if (panOf(p.gstin) === pan && !list.has(p.gstin)) list.set(p.gstin, { gstin: p.gstin, name: p.legalName, jobId: null, turnover: null, missing: 12, this: false });
  }
  const rows = [...list.values()].sort((a, b) => Number(b.this) - Number(a.this) || a.gstin.localeCompare(b.gstin));
  return { pan, list: rows, total: round2(rows.reduce((s, r) => s + (r.turnover ?? 0), 0)) };
}
