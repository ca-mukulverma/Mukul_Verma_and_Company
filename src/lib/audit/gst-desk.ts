// The GST tab, the debtors / creditors review, Marg's back-dated changes, mail to the client's staff and the monthly
// reminders (docs/AUDIT_DESK.md "GST", "Parties", "Reminders"). Loads from R2, uses the pure checks in gst.ts,
// parties.ts and materiality.ts, and keeps their points on the visit list (each closes only its own points).
import { createNotification } from "@/lib/notifications";
import { readObject, writeJson } from "@/lib/r2";
import { fyOf, inr, r2 } from "./books";
import { compare3b, compare3bFindings, compareFiled, g1Totals, gstr1Working, margChangeFindings, margChanges, margFresh, parseGstr1, rateIssueFindings, rcmLines, rcmMonth, suggestRcmLedgers, track2b, trackFindings, working3b, type Filed3b, type G1Totals, type MargChange, type TrackItem } from "./gst";
import { readSales, type SaleDoc } from "./gst-returns";
import { readSalesSheet } from "./marg";
import { match2b, parse2b, type B2bDoc } from "./gstr2b";
import { syncFindings, type Actor } from "./issues";
import { materiality, matUsed } from "./materiality";
import { partyFindings, partyReview, type PartyRow } from "./parties";
import { registerBills } from "./registers";
import type { FileEntry } from "./report";
import { auditFrom, fileIndex, K, loadBooks, read, settingsOf, update } from "./server";
import { readJsonFile, readSheets } from "./sheets";
import { recipients } from "./auto";
import { mailDoc } from "./share";
import { complianceClientId, complianceDocs, filed3b, newestByMonth, readCDoc, type CDoc } from "./compliance-src";
import type { AuditSettings, Finding, Issue } from "./types";

export const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
const prevMonth = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };

/** Points of one separate check onto the visit list: only points with these key starts are opened / closed. */
async function syncSeparate(code: string, s: AuditSettings, findings: Finding[], keys: string[], areas: Issue["area"][], from: string, to: string) {
  let counts = { opened: 0, reopened: 0, closed: 0 };
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    const r = syncFindings(issues, findings, { areas, from, to, keys, since: auditFrom(s) }, s.staff ? { id: s.staff.id, name: s.staff.name } : null);
    counts = { opened: r.opened, reopened: r.reopened, closed: r.closed };
    return r.issues;
  });
  return counts;
}

// ------------------------------------------------------------------ 2B

/**
 * Every GSTR-2B for this and the last financial year: from the Files tab (uploaded or from the shared folder) and
 * from Compliance (already downloaded for the return work). The newest file of each month wins.
 */
export async function all2b(code: string, gstin: string, today = istToday()): Promise<{ docs: B2bDoc[]; months: { month: string; from: "Compliance" | "Files"; at: string }[] }> {
  const from = fyOf(`${Number(fyOf(today).from.slice(0, 4)) - 1}-06-01`).from.slice(0, 7);
  const pick = new Map<string, { at: string; from: "Compliance" | "Files"; load: () => Promise<unknown> }>();
  for (const f of (await fileIndex(code)).filter((x) => x.kind === "gstr2b" && x.month >= from)) {
    const cur = pick.get(f.month);
    if (!cur || f.at > cur.at) pick.set(f.month, { at: f.at, from: "Files", load: async () => readJsonFile(await readObject(f.key)) });
  }
  const cdocs = await complianceDocs(code, gstin).catch(() => [] as CDoc[]);
  for (const [m, d] of newestByMonth(cdocs, "2b")) {
    if (m < from) continue;
    const cur = pick.get(m);
    if (!cur || d.at > cur.at) pick.set(m, { at: d.at, from: "Compliance", load: () => readCDoc(d) });
  }
  const docs: B2bDoc[] = [];
  const months: { month: string; from: "Compliance" | "Files"; at: string }[] = [];
  for (const [m, x] of [...pick.entries()].sort()) {
    try { docs.push(...parse2b(await x.load())); months.push({ month: m, from: x.from, at: x.at }); } catch { /* not a 2B: listed by the main run */ }
  }
  return { docs, months };
}

/** Re-match the 2B lists against today's books: entered bills clear by themselves. Daily and after every pull. */
export async function refresh2b(code: string, today = istToday()) {
  const s = await settingsOf(code);
  if (!s) return { items: [] as TrackItem[], counts: null };
  const { docs } = await all2b(code, s.gstin, today);
  if (!docs.length) return { items: await read<TrackItem[]>(K.track2b(code), []), counts: null };
  const first = docs.map((d) => d.period).filter(Boolean).sort()[0] ?? today.slice(0, 7);
  const books = await loadBooks(code, `${first}-01`, today);
  if (!books) return { items: [], counts: null };
  const bills = registerBills(books, fyOf(`${first}-01`).from, today);
  let items: TrackItem[] = [];
  await update<TrackItem[]>(K.track2b(code), () => [], (prev) => (items = track2b(prev, bills, docs, today)));
  const counts = await syncSeparate(code, s, trackFindings(items, today), ["purchase:track:"], ["purchase"], "2000-01-01", "2999-12-31");
  return { items, counts };
}

// ------------------------------------------------------------------ the GST tab for a month

export interface MonthRemark { text: string; by: string; at: string }

export async function gstMonth(code: string, s: AuditSettings, ym: string) {
  const today = istToday();
  const from = `${ym}-01`, to = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const books = await loadBooks(code, fyOf(from).from, to < today ? to : today);
  if (!books) return { empty: true as const };
  const [two, track, taken, files, cdocs, g1Remarks, g3Remarks, clientId] = await Promise.all([
    all2b(code, s.gstin, today), read<TrackItem[]>(K.track2b(code), []), read<Record<string, string[]>>(K.rcmTaken(code), {}), fileIndex(code),
    complianceDocs(code, s.gstin).catch(() => [] as CDoc[]), read<Record<string, MonthRemark>>(K.g1Remarks(code), {}), read<Record<string, MonthRemark>>(K.g3Remarks(code), {}),
    complianceClientId(code),
  ]);
  const docs = two.docs;
  const bills = registerBills(books, fyOf(from).from, to);
  const ledgers = s.rcmLedgers ?? [];
  const takenSet = new Set(Object.entries(taken).filter(([m]) => m < ym).flatMap(([, g]) => g));
  const rcm = ledgers.length ? rcmMonth(rcmLines(books, ledgers, fyOf(from).from, to, docs), ym, takenSet) : [];
  const w3b = working3b(ym, bills, docs, rcm, s);
  // the 3B as filed (Compliance reads the figures from the 3B PDF when it is saved there) against the working
  const f3 = await filed3b(code, s.gstin, ym).catch(() => null);
  const filed3: Filed3b | null = f3 ? {
    outward: hd(f3.read.outward, true), rcmInward: hd(f3.read.rcmInward, true), itcOther: hd(f3.read.itc.other), itcRcm: hd(f3.read.itc.rcm), itcNet: hd(f3.read.itc.net),
  } : null;
  const cmp3b = filed3 ? compare3b(w3b, filed3) : [];
  // Marg: the newest sales book of the month, used only when it is today's / yesterday's
  const marg = await newestMarg(files, ym);
  const fresh = margFresh(marg?.file.at ?? null, today);
  const g1 = gstr1Working(ym, s.gstin.slice(0, 2), fresh && marg ? marg.docs : null, bills);
  // the filed GSTR-1 against the books: the Files tab's, else the one already in Compliance
  const filedFile = files.filter((f) => f.kind === "gstr1_json" && f.month === ym).sort((a, b) => b.at.localeCompare(a.at))[0];
  const filedC = newestByMonth(cdocs, "gstr1").get(ym);
  const useFiles = filedFile && (!filedC || filedFile.at >= filedC.at);
  let filed: { at: string; findings: Finding[]; count: number; from: "Compliance" | "Files"; against: string; books: G1Totals; filed: G1Totals } | null = null;
  if (filedFile || filedC) {
    const at = useFiles ? filedFile!.at : filedC!.at, src = useFiles ? ("Files" as const) : ("Compliance" as const);
    const against = marg?.docs.length ? "Marg" : "Tally";
    const bookDocs: SaleDoc[] = marg?.docs.length ? marg.docs.filter((d) => d.date.slice(0, 7) === ym) : g1.all;
    try {
      const p = parseGstr1(useFiles ? readJsonFile(await readObject(filedFile!.key)) : await readCDoc(filedC!));
      filed = { at, from: src, against, findings: compareFiled(p.docs, bookDocs, ym, against), count: p.docs.length, books: g1Totals(bookDocs), filed: g1Totals(p.docs) };
    } catch { filed = { at, from: src, against, findings: [], count: -1, books: g1Totals(bookDocs), filed: g1Totals([]) }; }
  }
  // purchase register of the month against the month's 2B, row by row with the difference
  const pr2b = match2b(bills.filter((b) => b.date.slice(0, 7) === ym), docs.filter((d) => d.period === ym)).map((r) => ({
    status: r.status, why: r.why,
    party: r.bill?.party ?? r.doc?.supplier ?? "", gstin: r.bill?.gstin || r.doc?.gstin || "", bill: r.bill?.ref || r.doc?.invNo || "", voucher: r.bill?.number ?? "",
    date: r.bill?.date ?? r.doc?.date ?? "",
    booksTaxable: r.bill ? r.bill.taxable : null, b2bTaxable: r.doc ? r.doc.taxable : null,
    booksTax: r.bill ? r2(r.bill.igst + r.bill.cgst + r.bill.sgst) : null, b2bTax: r.doc ? r2(r.doc.igst + r.doc.cgst + r.doc.sgst) : null,
  }));
  const changes = await read<{ at: string; changes: MargChange[] }[]>(K.margChanges(code), []);
  const link = (tab: string) => `/dashboard/compliance?tab=${tab}&month=${ym}${clientId ? `&client=${clientId}` : ""}`;
  return {
    empty: false as const,
    month: ym,
    track,
    rcm: { ledgers, suggested: ledgers.length ? [] : suggestRcmLedgers(books), lines: rcm, taken: taken[ym] ?? null },
    w3b, filed3b: f3 ? { at: f3.at, name: f3.name, figures: filed3! } : null, cmp3b, remark3b: g3Remarks[ym] ?? null,
    gstr1: g1, filed, remark1: g1Remarks[ym] ?? null,
    pr2b,
    marg: { lastAt: marg?.file.at ?? null, name: marg?.file.name ?? null, fresh, changes: changes.slice(0, 30) },
    has2b: docs.some((d) => d.period === ym),
    twoB: two.months, // which 2B months are in, and from where (Compliance / Files)
    links: { downloads: link("downloads"), gst: link("gst") },
  };
}

/** The month's wrong-rate bills and 3B differences onto the query list (each kept by its own keys, month by month). */
export async function syncGstPoints(code: string, s: AuditSettings, ym: string) {
  const g = await gstMonth(code, s, ym);
  if (g.empty) return null;
  const from = `${ym}-01`, to = `${ym}-28`;
  // Tally's bills with a wrong rate are already points from the main checks (registers.ts); Marg's are added here
  const a = await syncSeparate(code, s, g.gstr1.source === "marg" ? rateIssueFindings(g.gstr1.rateIssues, ym) : [], ["sales:gstrate:"], ["sales"], from, to);
  const b = g.cmp3b.length ? await syncSeparate(code, s, compare3bFindings(g.cmp3b, ym), ["gst:3b:"], ["gst"], from, to) : null;
  return { rates: a, gstr3b: b };
}

const hd = (h: { taxable: number; igst: number; cgst: number; sgst: number } | undefined, taxable = false) =>
  ({ ...(taxable ? { taxable: r2(h?.taxable ?? 0) } : {}), igst: r2(h?.igst ?? 0), cgst: r2(h?.cgst ?? 0), sgst: r2(h?.sgst ?? 0) }) as { taxable: number; igst: number; cgst: number; sgst: number };

/** Staff's reason for a month's differences (GSTR-1 books vs filed, or GSTR-3B working vs filed). */
export async function saveRemark(code: string, which: "gstr1" | "gstr3b", ym: string, text: string, who: { name: string }) {
  const k = which === "gstr1" ? K.g1Remarks(code) : K.g3Remarks(code);
  await update<Record<string, MonthRemark>>(k, () => ({}), (m) => ({ ...m, [ym]: { text: text.trim(), by: who.name, at: new Date().toISOString() } }));
}

/** GSTR-1 for every month of the year: books against the filed return, and whether the month's reason is written. */
export async function gstr1Year(code: string, s: AuditSettings, fyStart: string) {
  const today = istToday();
  const fyEnd = `${Number(fyStart.slice(0, 4)) + 1}-03-31`;
  const books = await loadBooks(code, fyStart, fyEnd < today ? fyEnd : today);
  if (!books) return [];
  const [files, cdocs, remarks] = await Promise.all([fileIndex(code), complianceDocs(code, s.gstin).catch(() => [] as CDoc[]), read<Record<string, MonthRemark>>(K.g1Remarks(code), {})]);
  const bills = registerBills(books, fyStart, fyEnd);
  const filedC = newestByMonth(cdocs, "gstr1");
  const out: { month: string; books: G1Totals; filed: G1Totals | null; difference: number | null; remark: MonthRemark | null }[] = [];
  for (let d = fyStart; d <= fyEnd && d.slice(0, 7) < today.slice(0, 7); ) {
    const ym = d.slice(0, 7);
    const mine = gstr1Working(ym, s.gstin.slice(0, 2), null, bills);
    const ff = files.filter((f) => f.kind === "gstr1_json" && f.month === ym).sort((a, b) => b.at.localeCompare(a.at))[0];
    const fc = filedC.get(ym);
    let filed: G1Totals | null = null;
    try {
      if (ff && (!fc || ff.at >= fc.at)) filed = g1Totals(parseGstr1(readJsonFile(await readObject(ff.key))).docs);
      else if (fc) filed = g1Totals(parseGstr1(await readCDoc(fc)).docs);
    } catch { filed = null; }
    const books = g1Totals(mine.all);
    out.push({ month: ym, books, filed, difference: filed ? r2(filed.total.tax - books.total.tax) : null, remark: remarks[ym] ?? null });
    const [y, m] = ym.split("-").map(Number);
    d = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
  }
  return out;
}

async function newestMarg(files: FileEntry[], ym: string): Promise<{ file: FileEntry; docs: SaleDoc[] } | null> {
  const f = files.filter((x) => x.kind === "marg" && (x.month === ym || x.month > ym)).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!f) return null;
  const docs = await readMargFile(f);
  return docs ? { file: f, docs } : null;
}

async function readMargFile(f: FileEntry): Promise<SaleDoc[] | null> {
  return (await readMargBook(f))?.docs ?? null;
}

/** A Marg file: Marg's own Sales-Tax Account Register (.xls as Marg saves it), or a sales sheet in another layout. */
async function readMargBook(f: FileEntry): Promise<{ docs: SaleDoc[]; period: { from: string; to: string } | null } | null> {
  const r = await readSheets(await readObject(f.key), f.name);
  if (r.problem) return null;
  const out: SaleDoc[] = [];
  let period: { from: string; to: string } | null = null;
  for (const sh of r.sheets) {
    const x = readSalesSheet(sh.rows, sh.name, readSales);
    if (!x.problem) out.push(...x.docs);
    period ??= x.book?.period ?? null;
  }
  return { docs: out, period };
}

/** RCM of a month is done (3B filed): its lines are taken; anything of it entered later comes in the next month. */
export async function closeRcm(code: string, ym: string, guids: string[]) {
  await update<Record<string, string[]>>(K.rcmTaken(code), () => ({}), (t) => ({ ...t, [ym]: [...new Set([...(t[ym] ?? []), ...guids])] }));
}

// ------------------------------------------------------------------ Marg: what changed since the last file

/** A Marg sales book came in: compare with the last one; back-dated additions / changes / removals become points. */
export async function onMargFile(code: string, f: FileEntry) {
  const s = await settingsOf(code);
  if (!s) return;
  const book = await readMargBook(f);
  const docs = book?.docs;
  if (!docs?.length) return;
  // the register says which days it covers: the file is for its last month (not a month guessed from its name)
  const ym = book?.period?.to.slice(0, 7);
  if (ym && ym !== f.month) await update<FileEntry[]>(K.files(code), () => [], (list) => list.map((x) => (x.key === f.key ? { ...x, month: ym } : x))).catch(() => null);
  try {
    await margChangesSince(code, s, f, docs);
  } finally {
    // Marg against Tally, bill by bill: back-dated changes stay queries until Tally agrees
    await import("./margtally-desk").then((m) => m.refreshMargTally(code)).catch(() => null);
  }
}

/** Marg's bills of earlier days added, changed or removed since the last Marg file: points, and staff are told. */
async function margChangesSince(code: string, s: AuditSettings, f: FileEntry, docs: SaleDoc[]) {
  // v2: read with Marg's register layout; a file kept before that was read differently and is not compared with
  const last = await read<{ at: string; docs: SaleDoc[]; v?: number } | null>(K.margLast(code), null);
  const lastOf = (ds: SaleDoc[]) => ds.reduce((m, d) => (d.date > m ? d.date : m), "");
  if (last?.v === 2 && lastOf(docs) < lastOf(last.docs)) return; // an older register sent late: the newer stays the base
  await writeJson(K.margLast(code), { at: f.at, docs, v: 2 }, undefined);
  if (!last || last.v !== 2) return;
  // only bills dated before the new file's first new day: new days' bills are just new sales
  const lastDay = last.docs.map((d) => d.date).sort().pop() ?? "";
  const ch = margChanges(last.docs.filter((d) => d.date >= docs.map((x) => x.date).sort()[0]), docs, lastDay ? new Date(Date.parse(lastDay) + 864e5).toISOString().slice(0, 10) : "");
  if (!ch.length) return;
  await update<{ at: string; changes: MargChange[] }[]>(K.margChanges(code), () => [], (list) => [{ at: f.at, changes: ch }, ...list].slice(0, 60));
  const findings = margChangeFindings(ch, f.at);
  // add only: a change stays a point until staff close it (it is not "found again" by later files)
  await update<Issue[]>(K.issues(code), () => [], (issues) => syncFindings(issues, findings, { areas: ["gst"], from: "2000-01-01", to: "2999-12-31", keys: [], since: auditFrom(s) }, s.staff ?? null).issues);
  const { to, from } = await recipients(s);
  if (from) for (const id of to) await createNotification({ title: `${s.name}: ${ch.length} Marg bill(s) changed after the day`, content: ch.slice(0, 5).map((c) => `${c.no} of ${c.date}: ${c.what}`).join("\n") + "\nSee the GST tab: update Tally (and GSTR-1 if filed).", sentById: from, sentToId: id });
}

// ------------------------------------------------------------------ debtors and creditors

export interface PartyRun { at: string; from: string; to: string; by: string; rows: PartyRow[]; counts: { opened: number; reopened: number; closed: number } }

export async function runParties(code: string, s: AuditSettings, who: Actor | { name: string }, today = istToday()): Promise<PartyRun> {
  const from = fyOf(today).from;
  const books = await loadBooks(code, from, today);
  if (!books) throw new Error("No books from Tally yet.");
  const m = materiality(books, s, today);
  const rows = partyReview(books, from, today, { debtors: matUsed(m, "debtors"), creditors: matUsed(m, "creditors"), overall: m.overall });
  const counts = await syncSeparate(code, s, partyFindings(rows, today), ["parties:"], ["parties"], "2000-01-01", "2999-12-31");
  const run: PartyRun = { at: new Date().toISOString(), from, to: today, by: who.name, rows, counts };
  await writeJson(K.parties(code), run, undefined);
  return run;
}

export async function materialityOf(code: string, s: AuditSettings) {
  const today = istToday();
  const books = await loadBooks(code, fyOf(`${Number(fyOf(today).from.slice(0, 4)) - 1}-06-01`).from, today);
  return books ? materiality(books, s, today) : null;
}

// ------------------------------------------------------------------ mail to the client's staff

export { AUDIT_SENDER as MAIL_FROM_NAME } from "./share";
export type { SentMail } from "./share";

/** The bills in the books but not in 2B (or other 2B items) as a table, to the client's staff, from "Audit-CA Mukul Verma". */
export async function mail2b(code: string, s: AuditSettings, ids: string[], to: string[], who: Actor, note?: string) {
  const items = (await read<TrackItem[]>(K.track2b(code), [])).filter((i) => ids.includes(i.id) && i.status === "open");
  if (!items.length) throw new Error("Choose open bills to send");
  const notIn2b = items.filter((i) => i.side === "not_in_2b"), notInBooks = items.filter((i) => i.side === "not_in_books");
  const head = ["Supplier", "GSTIN", "Bill no.", "Date", "Taxable", "Tax"];
  const row = (i: TrackItem) => [i.party, i.gstin, i.invNo, i.date, inr(i.taxable), inr(i.tax)];
  const doc = {
    title: "GST bills to follow up",
    subtitle: `${s.name} · ${items.length} bill(s)`,
    sections: [
      ...(notIn2b.length ? [{ title: "Bills in your books but not in GSTR-2B: please ask the suppliers to file them, so the input tax is not lost", head, rows: notIn2b.map(row) }] : []),
      ...(notInBooks.length ? [{ title: "Bills in GSTR-2B but not entered in Tally: please enter them (or tell us why not)", head, rows: notInBooks.map(row) }] : []),
    ],
  };
  const r = await mailDoc(code, who, { doc, to, note, ids, what: "2B bills", intro: "The GST bills below need follow-up. The list is also attached as Excel and PDF." });
  if (!r.sent) throw new Error(r.failed[0] ?? "Not sent");
  const at = new Date().toISOString();
  await update<TrackItem[]>(K.track2b(code), () => [], (list) => list.map((i) => (ids.includes(i.id) ? { ...i, mailed: [...(i.mailed ?? []), at] } : i)));
  return { sent: r.sent, items: items.length, failed: r.failed };
}


// ------------------------------------------------------------------ reminders (daily job)

/** What to remind on a day of the month (monthly filer). */
export function remindersFor(today: string): { title: string; content: string }[] {
  const d = Number(today.slice(8, 10)), ym = today.slice(0, 7), last = prevMonth(ym);
  const out: { title: string; content: string }[] = [];
  if (d === 8) out.push({ title: `GSTR-1 of ${last}: prepare the working`, content: "Ask the client's staff for today's Marg sales book, then open GST Returns & Reconciliation → GSTR-1. After filing, compare with the filed GSTR-1 and write the month's reason bill by bill. Due on the 11th." });
  if (d === 14) out.push({ title: `GSTR-2B of ${last} is out`, content: "Save the 2B in Compliance as usual (download queue / upload): Internal Audit takes it from there by itself and the follow-up lists update. No separate download for the audit." });
  if (d === 17) out.push({ title: `GSTR-3B of ${last}: the working`, content: "Open GST Returns & Reconciliation → GSTR-3B (2B in full, RCM and set-off). After filing, compare with the filed 3B and write the reason for any difference. Due on the 20th." });
  if (d === 1 || d === 11 || d === 21) out.push({ title: "Give the data to Claude (every 10 days)", content: "Open the client → Client Setup → Ledger review with Claude: download the file, give it to Claude with the prompt, load the answer back." });
  if (d === 1) out.push({ title: "Debtors and creditors: monthly review is in", content: "Open Debtors & Creditors: opening-only balances, no billing, old dues, wrong-side balances." });
  return out;
}

export async function dailyGst(code: string, today = istToday()) {
  const s = await settingsOf(code);
  if (!s) return "not set up";
  const out: string[] = [];
  const r = await refresh2b(code, today).catch((e) => ({ items: [], counts: null, error: (e as Error).message }));
  if (r.counts) out.push(`2B: ${r.counts.closed} cleared, ${r.counts.opened} new`);
  for (const ym of [prevMonth(today.slice(0, 7)), today.slice(0, 7)]) {
    const g = await syncGstPoints(code, s, ym).catch(() => null);
    if (g && g.rates.opened + (g.gstr3b?.opened ?? 0)) out.push(`GST ${ym}: ${g.rates.opened + (g.gstr3b?.opened ?? 0)} new`);
  }
  if (today.slice(8, 10) === "01") {
    const p = await runParties(code, s, { name: "Desk (monthly)" }, today).catch(() => null);
    if (p) out.push(`parties: ${p.counts.opened} new`);
  }
  const op = await import("./opening-desk").then((m) => m.dailyOpening(code)).catch(() => "");
  if (op) out.push(op);
  // Marg vs Tally bill by bill (before the morning's follow-up is made)
  const mt = await import("./margtally-desk").then((m) => m.refreshMargTally(code, { name: "Desk (daily)" }, today)).catch(() => null);
  if (mt && !mt.problem) out.push(`Marg vs Tally: ${mt.summary.open} open (${mt.summary.backdated} back-dated), ${mt.summary.cleared} cleared`);
  const rem = remindersFor(today);
  if (rem.length) {
    const { to, from } = await recipients(s);
    if (from) for (const m of rem) for (const id of to) await createNotification({ title: `${s.name}: ${m.title}`, content: m.content, sentById: from, sentToId: id });
    out.push(`${rem.length} reminder(s)`);
  }
  return out.join("; ") || "nothing";
}

