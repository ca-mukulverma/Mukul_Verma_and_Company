// Server side of the Internal Audit Desk (docs/AUDIT_DESK.md): who may open which client, and everything the desk
// keeps in Cloudflare R2 under audit/<CODE>/ (never in Neon, so desk work does not wake the database).
//
//   audit/clients.json                     the audit clients (codes, names) - written by Admin's set-up
//   audit/<CODE>/settings.json             client settings (plan A-4)
//   audit/<CODE>/books/masters.json        last masters pulled from Tally
//   audit/<CODE>/books/v/<yyyy-mm>.json    vouchers of a month (gzipped)
//   audit/<CODE>/books/index.json          voucher GUID -> month
//   audit/<CODE>/books/state.json          AlterIDs, last pull, pull log
//   audit/<CODE>/books/deleted.json        vouchers deleted in Tally (last 500)
//   audit/<CODE>/files/index.json + files  drop-folder and uploaded files
//   audit/<CODE>/issues.json               every issue with its history
//   audit/<CODE>/runs/last.json            the last run of the checks (findings + workings)
//   audit/<CODE>/vouching/<from>_<to>.json cash vouching lists with staff marks
//   audit/<CODE>/cash.json                 cash counts
//   audit/<CODE>/visits.json               weekly visits
//   audit/<CODE>/snapshots/<date>.json     ledger snapshots (plan H-1)
//   audit/<CODE>/reports/<to>.json         15-day reports
//   audit/<CODE>/handover/<id>.json        handover sheets
import { gzipSync } from "zlib";
import { accountsFlags } from "@/lib/accounts/desks";
import { getServerSession } from "next-auth";
import { NextResponse } from "next/server";
import { authOptions, getSessionUser } from "@/lib/auth";
import { R2Conflict, listObjects, putObjectIf, r2Configured, readJson, readObject, writeJson } from "@/lib/r2";
import { readStatement, type StatementLine, type SuspenseTrend } from "./bank";
import { allBalances, fyOf, monthsBetween, normName } from "./books";
import { mergeVouching, vouchingList } from "./cash";
import { readHsn, readSales, type HsnRow, type SaleDoc } from "./gst-returns";
import { readSalesSheet } from "./marg";
import { parse2b, type B2bDoc } from "./gstr2b";
import { act, inFocus, isOpen, manualIssue, syncFindings, type Action, type Actor, type HandoverSheet } from "./issues";
import { snapshot, type Snapshot } from "./ledgers";
import { updateRegister, type LedgerRegister } from "./newledgers";
import type { AgentHealth, FileEntry, FileRead, Report15 } from "./report";
import { runChecks, type RunResult } from "./run";
import { DEFAULT_AUDIT_FROM, withDefaults } from "./settings";
import { readJsonFile, readSheets } from "./sheets";
import { complianceDocs, newestByMonth, readCDoc } from "./compliance-src";
import { emptyState, istDay, logPull, mergeMonth, noteTouched, planMerge, sweepMonth, type GuidIndex, type SyncState } from "./sync";
import type { Area, AuditSettings, Books, CashCount, Issue, Masters, Visit, Voucher, VouchList } from "./types";

export const P = (code: string) => `audit/${code}/`;
export const K = {
  clients: "audit/clients.json",
  settings: (c: string) => P(c) + "settings.json",
  masters: (c: string) => P(c) + "books/masters.json",
  month: (c: string, ym: string) => P(c) + `books/v/${ym}.json`,
  index: (c: string) => P(c) + "books/index.json",
  state: (c: string) => P(c) + "books/state.json",
  deleted: (c: string) => P(c) + "books/deleted.json",
  files: (c: string) => P(c) + "files/index.json",
  fileReads: (c: string) => P(c) + "files/read.json", // file key -> what the checks made of it the last time (report.ts FileRead)
  issues: (c: string) => P(c) + "issues.json",
  lastRun: (c: string) => P(c) + "runs/last.json",
  vouching: (c: string, from: string, to: string) => P(c) + `vouching/${from}_${to}.json`,
  cash: (c: string) => P(c) + "cash.json",
  visits: (c: string) => P(c) + "visits.json",
  snapshot: (c: string, date: string) => P(c) + `snapshots/${date}.json`,
  report: (c: string, to: string) => P(c) + `reports/${to}.json`,
  handover: (c: string, id: string) => P(c) + `handover/${id}.json`,
  auto: (c: string) => P(c) + "runs/auto.json", // the last automatic run (new files / Tally changes)
  imports: (c: string, sha: string) => P(c) + `import/${sha}.json.gz`, // a Tally export for testing (agent `export`)
  ask: (c: string) => P(c) + "ask.json", // "check now" from the desk; each PC reads it every 3 minutes (agent.ts askPcs)
  track2b: (c: string) => P(c) + "gst/2b-track.json", // the 2B follow-up lists (gst.ts track2b)
  rcmTaken: (c: string) => P(c) + "gst/rcm-taken.json", // month -> GUIDs taken in that month's RCM
  margLast: (c: string) => P(c) + "gst/marg-last.json", // the last Marg sales book read, to see what changed
  margChanges: (c: string) => P(c) + "gst/marg-changes.json",
  parties: (c: string) => P(c) + "parties.json", // the last debtors / creditors review
  mails: (c: string) => P(c) + "mails.json", // mails sent to the client's staff
  audited: (c: string) => P(c) + "opening/audited.json.gz", // the finalised (audited) books of last year (opening-desk.ts)
  openingUpload: (c: string, sha: string) => P(c) + `opening/upload/${sha}.json.gz`,
  openingTbFile: (c: string, sha: string, name: string) => P(c) + `opening/tb/${sha.slice(0, 16)}-${name}`,
  opening: (c: string) => P(c) + "opening/result.json", // the last opening check
  g1Remarks: (c: string) => P(c) + "gst/gstr1-remarks.json", // month -> the reason for GSTR-1 (books vs filed) differences
  g3Remarks: (c: string) => P(c) + "gst/gstr3b-remarks.json", // month -> the reason for GSTR-3B (working vs filed) differences
  ledgerReg: (c: string) => P(c) + "ledgers/known.json", // every ledger seen, when first seen, and staff's GST / RCM / TDS marks
  followups: (c: string) => P(c) + "followups.json", // the daily follow-up messages (prepared, read, sent)
  margTally: (c: string) => P(c) + "gst/marg-tally.json", // Marg vs Tally bill by bill, tracked until Tally agrees (marg.ts)
};

/** Points kept by their own checks (gst-desk.ts), not closed by the main run. */
export const SEPARATE = ["purchase:track:", "gst:filed:", "gst:marg:", "marg:tally:", "gst:3b:", "sales:gstrate:", "parties:", "ledgers:opening:"];

export const CODE_RE = /^[A-Z0-9_-]{2,30}$/;
export class Refused extends Error {}
export const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });
export const noStorage = () => bad("Document storage (Cloudflare R2) is not set up yet. See docs/COMPLIANCE.md", 503);

/** Read, change, write back; again on a clash with someone else's write. */
export async function update<T>(k: string, dflt: () => T, change: (current: T) => T | Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 6; attempt++) {
    const got = await readJson<T>(k);
    const next = await change(got ? got.data : dflt());
    try {
      await writeJson(k, next, got ? got.etag : null);
      return next;
    } catch (error) {
      if (!(error instanceof R2Conflict)) throw error;
      await new Promise((r) => setTimeout(r, 120 + Math.random() * 300 * (attempt + 1)));
    }
  }
  throw new Refused("Too many changes at the same moment. Try again.");
}

export async function read<T>(k: string, dflt: T): Promise<T> {
  return (await readJson<T>(k))?.data ?? dflt;
}

// ------------------------------------------------------------------ clients and access

export interface ClientRow { code: string; name: string }

export async function auditClients(): Promise<ClientRow[]> {
  return read<ClientRow[]>(K.clients, []);
}

export async function settingsOf(code: string): Promise<AuditSettings | null> {
  const s = await readJson<AuditSettings>(K.settings(code));
  return s ? withDefaults(s.data) : null;
}

/** The access key of a person for an audit client in User.accountsDesks ("audit:ADVANTAGE" -> staff / reviewer). */
export const accessKey = (code: string) => `audit:${code}`;

export async function auditUser(code: string): Promise<Actor | null> {
  const session = await getServerSession(authOptions);
  const user = getSessionUser(session);
  if (!user || (session as { blocked?: boolean } | null)?.blocked) return null;
  const su = session?.user as { role?: string; accountsDesks?: Record<string, string> | null } | undefined;
  const name = user.name ?? user.email ?? "Staff";
  if (su?.role === "ADMIN") return { id: user.id, name, role: "admin" };
  const v = su?.accountsDesks?.[accessKey(code)];
  if (v === "reviewer" || v === "staff") return { id: user.id, name, role: v };
  // the old staff member keeps read-only access for 30 days after a handover (plan section 3A)
  const s = await settingsOf(code);
  const today = new Date().toISOString().slice(0, 10);
  if (s?.former?.some((f) => f.id === user.id && f.until >= today)) return { id: user.id, name, role: "viewer" };
  return null;
}

/** Any audit client allotted (for the menu). */
export function auditFlag(user: { role?: string; accountsDesks?: Record<string, string> | null } | null | undefined) {
  return accountsFlags(user).audit;
}

export async function forClient(code: string, fn: (who: Actor, s: AuditSettings) => Promise<NextResponse>): Promise<NextResponse> {
  if (!r2Configured()) return noStorage();
  if (!CODE_RE.test(code)) return bad("Unknown client", 404);
  const who = await auditUser(code);
  if (!who) return bad("This audit client is only for Admin and the staff Admin allotted it to", 403);
  const s = await settingsOf(code);
  if (!s) return bad(who.role === "admin" ? "Set up this client first (Internal Audit → Set up)" : "This client is not set up yet", 404);
  try {
    return await fn(who, s);
  } catch (error) {
    if (error instanceof Refused) return bad(error.message, 409);
    if (error instanceof Error && /^(Only|Write|Bad|No )/.test(error.message)) return bad(error.message, 400);
    console.error("audit desk", error);
    return bad("Something went wrong. Try again.", 500);
  }
}

// ------------------------------------------------------------------ books from the agent

export async function readMonth(code: string, ym: string): Promise<Voucher[]> {
  return read<Voucher[]>(K.month(code, ym), []);
}

async function writeMonthGz(code: string, ym: string, change: (cur: Voucher[]) => Voucher[]) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const got = await readJson<Voucher[]>(K.month(code, ym));
    const next = change(got?.data ?? []);
    try {
      await putObjectIf(K.month(code, ym), gzipSync(Buffer.from(JSON.stringify(next))), "application/json", got ? got.etag : null);
      return next.length;
    } catch (e) {
      if (!(e instanceof R2Conflict)) throw e;
      await new Promise((r) => setTimeout(r, 150 + Math.random() * 400));
    }
  }
  throw new Refused("The books are being written by another pull. The agent will send again.");
}

export async function storeMasters(code: string, m: Masters, pc: string, ids: { altMstId?: number; altVchId?: number }) {
  await writeJson(K.masters(code), m, undefined);
  await update<SyncState>(K.state(code), emptyState, (st) =>
    logPull({ ...st, altMstId: ids.altMstId ?? st.altMstId, lastPull: new Date().toISOString(), lastPullPc: pc }, { at: new Date().toISOString(), pc, kind: "masters", count: m.ledgers.length }));
  await ledgerRegister(code, m).catch((e) => console.error("audit ledger register", e));
}

/** New ledgers: the register of every ledger seen, brought up to date with these masters (the New Ledgers tab). */
export async function ledgerRegister(code: string, m: Masters): Promise<LedgerRegister> {
  const cur = await read<LedgerRegister | null>(K.ledgerReg(code), null);
  const baseline = cur ? null : (await latestSnapshot(code, "9999-12-31"))?.ledgers.map((l) => l.name) ?? null;
  const next = updateRegister(cur, m, baseline);
  await writeJson(K.ledgerReg(code), next, undefined);
  return next;
}

export async function storeVouchers(code: string, vouchers: Voucher[], pc: string, opts: { full: boolean; altVchId?: number }) {
  const now = new Date().toISOString();
  const st = await read<SyncState>(K.state(code), emptyState());
  const fullDone = st.fullDone && !opts.full;
  const index = await read<GuidIndex>(K.index(code), {});
  const { add, remove } = planMerge(index, vouchers);
  const months = new Set([...add.keys(), ...remove.keys()]);
  const counts: Record<string, number> = {};
  const changed: Voucher[] = [];
  for (const ym of months) {
    const mine: Voucher[] = []; // the callback can run again on a retry: keep only the last run's list
    counts[ym] = await writeMonthGz(code, ym, (cur) => { mine.length = 0; return mergeMonth(cur, add.get(ym) ?? [], remove.get(ym), now, fullDone, mine); });
    changed.push(...mine);
  }
  await update<GuidIndex>(K.index(code), () => ({}), (ix) => {
    for (const v of vouchers) ix[v.guid] = v.date.slice(0, 7);
    return ix;
  });
  const maxAlter = vouchers.reduce((m, v) => Math.max(m, v.alterId || 0), 0);
  await update<SyncState>(K.state(code), emptyState, (s) =>
    logPull({ ...noteTouched(s, istDay(now), changed), lastAlterId: Math.max(s.lastAlterId, maxAlter), altVchId: opts.altVchId ?? s.altVchId, months: { ...s.months, ...counts }, lastPull: now, lastPullPc: pc }, { at: now, pc, kind: opts.full ? "full" : "changes", count: vouchers.length }));
  return { months: [...months], stored: vouchers.length };
}

/** The first full pull is over (the agent says so after the last month): from now on new vouchers get `firstSeen`. */
export async function markFullDone(code: string, pc: string, altVchId?: number) {
  await update<SyncState>(K.state(code), emptyState, (s) => logPull({ ...s, fullDone: true, altVchId: altVchId ?? s.altVchId }, { at: new Date().toISOString(), pc, kind: "full done", count: 0 }));
}

export async function storeSweep(code: string, ym: string, guids: string[], pc: string) {
  let dropped: Voucher[] = [];
  const count = await writeMonthGz(code, ym, (cur) => {
    const r = sweepMonth(cur, guids);
    dropped = r.dropped;
    return r.kept;
  });
  if (dropped.length) {
    const at = new Date().toISOString();
    await update<{ at: string; v: Voucher }[]>(K.deleted(code), () => [], (d) => [...dropped.map((v) => ({ at, v })), ...d].slice(0, 500));
    await update<GuidIndex>(K.index(code), () => ({}), (ix) => {
      for (const v of dropped) if (ix[v.guid] === ym) delete ix[v.guid];
      return ix;
    });
  }
  await update<SyncState>(K.state(code), emptyState, (s) => logPull({ ...s, months: { ...s.months, [ym]: count } }, { at: new Date().toISOString(), pc, kind: "sweep", count: dropped.length, note: ym }));
  return { dropped: dropped.length };
}

/** The books from the start of the financial year of `from` to `to` (balances and year-to-date limits need the whole year). */
export async function loadBooks(code: string, from: string, to: string): Promise<Books | null> {
  const masters = await readJson<Masters>(K.masters(code));
  if (!masters) return null;
  // an earlier year's balances run backwards from Tally's opening (books.ts openingDay): load up to that day
  const od = fyOf((masters.data.at || to).slice(0, 10)).from;
  const end = to < od ? new Date(Date.parse(od + "T00:00:00Z") - 864e5).toISOString().slice(0, 10) : to;
  const months = monthsBetween(fyOf(from).from, end);
  const parts = await Promise.all(months.map((m) => readMonth(code, m)));
  return { masters: masters.data, vouchers: parts.flat().filter((v) => !v.cancelled && !v.optional) };
}

// ------------------------------------------------------------------ files

export async function fileIndex(code: string) {
  return read<FileEntry[]>(K.files(code), []);
}

export async function addFile(code: string, e: FileEntry) {
  return update<FileEntry[]>(K.files(code), () => [], (list) => [e, ...list.filter((f) => f.key !== e.key)]);
}

const latestBy = <T extends { at: string }>(xs: T[]) => [...xs].sort((a, b) => b.at.localeCompare(a.at));

async function readFileBuf(f: FileEntry) {
  return readObject(f.key);
}

export interface Inputs {
  b2b: B2bDoc[];
  statements: Record<string, StatementLine[]>;
  marg: SaleDoc[];
  finalSales: SaleDoc[];
  hsn: HsnRow[];
  gstr1: SaleDoc[];
  problems: string[];
  reads: Record<string, FileRead>; // file key -> read or not, and what was found in it
}

/** Everything uploaded for the months of the period, read into what the checks use. The newest file of a kind wins. */
export async function loadInputs(code: string, from: string, to: string): Promise<Inputs> {
  const months = new Set(monthsBetween(from, to));
  const files = (await fileIndex(code)).filter((f) => months.has(f.month));
  const out: Inputs = { b2b: [], statements: {}, marg: [], finalSales: [], hsn: [], gstr1: [], problems: [], reads: {} };
  const at = new Date().toISOString();
  const note = (f: FileEntry, ok: boolean, text: string) => { out.reads[f.key] = { at, ok, note: text }; };
  const used = new Set<string>();
  const newest = (kind: string) => {
    const per = new Map<string, FileEntry>();
    for (const f of latestBy(files.filter((x) => x.kind === kind))) {
      const k = f.month + "|" + (f.bank ?? "");
      if (!per.has(k)) per.set(k, f);
      else note(f, true, `Not used: a newer ${kind === "bank" ? "statement" : "file"} of ${f.month} (${per.get(k)!.name}) is read instead`);
    }
    for (const f of per.values()) used.add(f.key);
    return [...per.values()];
  };
  for (const f of newest("gstr2b")) {
    try {
      const docs = parse2b(readJsonFile(await readFileBuf(f)));
      out.b2b.push(...docs);
      note(f, true, `Read: ${docs.length} bill(s) of suppliers`);
    } catch {
      out.problems.push(`${f.name}: not a GSTR-2B JSON file`);
      note(f, false, "Not read: not a GSTR-2B JSON file");
    }
  }
  // months with no 2B on the Files tab: the one already kept in Compliance (no second download)
  const have2b = new Set(newest("gstr2b").map((f) => f.month));
  const s = await settingsOf(code);
  if (s) {
    const cdocs = await complianceDocs(code, s.gstin).catch(() => []);
    for (const [m, d] of newestByMonth(cdocs, "2b")) {
      if (!months.has(m) || have2b.has(m)) continue;
      try { out.b2b.push(...parse2b(await readCDoc(d))); } catch { out.problems.push(`${d.name} (Compliance): not a GSTR-2B JSON file`); }
    }
  }
  for (const f of newest("bank")) {
    if (!f.bank) { out.problems.push(`${f.name}: choose the Tally bank ledger for this statement`); note(f, false, "Not read: choose which bank this statement is for"); continue; }
    const r = await readSheets(await readFileBuf(f), f.name);
    if (r.problem) { out.problems.push(r.problem); note(f, false, `Not read: ${r.problem}`); continue; }
    const st = readStatement(r.sheets[0]?.rows ?? []);
    if (st.problem) out.problems.push(`${f.name}: ${st.problem}`);
    note(f, !st.problem || st.lines.length > 0, st.problem ? `${st.lines.length ? `Read ${st.lines.length} line(s), but: ` : "Not read: "}${st.problem}` : `Read: ${st.lines.length} statement line(s)`);
    out.statements[f.bank] = [...(out.statements[f.bank] ?? []), ...st.lines];
  }
  const sales = async (kind: string, into: SaleDoc[]) => {
    // newest first: Marg's register covers the year so far, so a day already in a newer file is not taken again
    const covered: { from: string; to: string }[] = [];
    for (const f of newest(kind).sort((a, b) => b.at.localeCompare(a.at))) {
      const r = await readSheets(await readFileBuf(f), f.name);
      if (r.problem) { out.problems.push(r.problem); note(f, false, `Not read: ${r.problem}`); continue; }
      let any = false, n = 0;
      for (const sh of r.sheets) {
        const x = readSalesSheet(sh.rows, sh.name, readSales); // Marg's register (.xls as Marg saves it) or any layout
        if (x.problem) continue;
        any = true;
        const fresh = x.docs.filter((d) => !covered.some((c) => d.date >= c.from && d.date <= c.to));
        into.push(...fresh);
        n += fresh.length;
        if (x.book?.period) covered.push(x.book.period);
      }
      if (!any) { out.problems.push(`${f.name}: no sheet with invoice no. / date and taxable value columns`); note(f, false, "Not read: no sheet with invoice no. / date and taxable value columns"); }
      else note(f, true, n ? `Read: ${n} bill(s)` : "Read: its days are already in a newer file");
    }
  };
  await sales("marg", out.marg);
  await sales("final_sales", out.finalSales);
  await sales("gstr1", out.gstr1);
  for (const f of newest("hsn")) {
    const r = await readSheets(await readFileBuf(f), f.name);
    if (r.problem) { out.problems.push(r.problem); note(f, false, `Not read: ${r.problem}`); continue; }
    let n = 0;
    for (const sh of r.sheets) {
      const b2b = /b2b/i.test(sh.name) ? true : /b2c/i.test(sh.name) ? false : null;
      const x = readHsn(sh.rows, b2b);
      if (!x.problem) { out.hsn.push(...x.rows); n += x.rows.length; }
    }
    note(f, n > 0, n ? `Read: ${n} HSN row(s)` : "Not read: no sheet with HSN, quantity and taxable value columns");
  }
  // kept for the visit only (voucher scans, declarations …): not read by the checks
  for (const f of files) {
    if (out.reads[f.key] || used.has(f.key)) continue;
    if (f.kind === "gstr1_json") note(f, true, "Used on the GST tab: the filed GSTR-1 against the books");
    else note(f, true, "Kept: not read by the checks (for the visit / records)");
  }
  return out;
}

// ------------------------------------------------------------------ running the checks

export async function latestSnapshot(code: string, before: string): Promise<Snapshot | null> {
  const keys = (await listObjects(P(code) + "snapshots/")).map((o) => o.key).filter((k) => k.slice(-15, -5) < before).sort();
  const k = keys.pop();
  return k ? read<Snapshot | null>(k, null) : null;
}

export interface StoredRun extends RunResult { problems: string[]; by: string }

/** The client's "Audit from" day (Client Setup): queries are kept only for vouchers / bills dated from it. */
export const auditFrom = (s: AuditSettings | null | undefined) => s?.auditFrom || DEFAULT_AUDIT_FROM;

export async function runFor(code: string, s: AuditSettings, asked: string, to: string, who: Actor): Promise<{ run: StoredRun; sync: { opened: number; reopened: number; closed: number } }> {
  // the books before the audit start were pulled only to learn the software: they are not checked for queries
  const since = auditFrom(s);
  if (to < since) throw new Refused(`The internal audit starts on ${since} (Client Setup → Audit from): choose dates from then on`);
  const from = asked < since ? since : asked;
  const books = await loadBooks(code, from, to);
  if (!books) throw new Refused("No books from Tally yet. The agent sends them after it is set up on the client's PC.");
  const inputs = await loadInputs(code, from, to);
  let partner: { books: Books; settings: AuditSettings; isA: boolean } | null = null;
  if (s.partner && s.checks.intercompany !== false) {
    const ps = await settingsOf(s.partner);
    const pb = ps ? await loadBooks(s.partner, from, to) : null;
    if (ps && pb) partner = { books: pb, settings: ps, isA: ps.code < s.code };
  }
  const today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  const result = runChecks({
    books, settings: s, from, to, today,
    b2b: inputs.b2b, statements: inputs.statements, marg: inputs.marg, finalSales: inputs.finalSales, hsn: inputs.hsn, gstr1: inputs.gstr1,
    prevSnapshot: await latestSnapshot(code, to),
    declarations: new Set(s.declarations.map(normName)),
    partner,
  });
  result.findings = result.findings.filter((f) => inFocus(f, since));
  const run: StoredRun = { ...result, problems: inputs.problems, by: who.name };
  if (Object.keys(inputs.reads).length) await update<Record<string, FileRead>>(K.fileReads(code), () => ({}), (cur) => ({ ...cur, ...inputs.reads })).catch(() => null);
  await writeJson(K.lastRun(code), run, undefined);
  // the ledger snapshot is kept by itself at an audit (the next audit compares with it): when there is none yet, or
  // the last is over a month old (Admin can still keep one for any date in Client Setup)
  const last = (await listObjects(P(code) + "snapshots/")).map((o) => o.key.slice(-15, -5)).sort().pop();
  if (!last || Date.parse(to) - Date.parse(last) > 30 * 864e5) await saveSnapshot(code, to).catch(() => null);
  const areaOf: Record<string, Area[]> = { cash: ["cash"], bank: ["bank"], registers: ["sales", "purchase"], "2b": ["purchase"], gst: ["gst"], rcm: ["rcm"], tds: ["tds"], ledgers: ["ledgers"], intercompany: ["intercompany"] };
  const areas = [...new Set(result.ran.flatMap((r) => areaOf[r] ?? []))];
  let counts = { opened: 0, reopened: 0, closed: 0 };
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    const r = syncFindings(issues, result.findings, { areas, from, to, skip: SEPARATE, since }, s.staff ? { id: s.staff.id, name: s.staff.name } : null);
    counts = { opened: r.opened, reopened: r.reopened, closed: r.closed };
    return r.issues;
  });
  return { run, sync: counts };
}

/** Keep a ledger snapshot for this audit date (the next audit compares with it). */
export async function saveSnapshot(code: string, date: string) {
  const books = await loadBooks(code, date, date);
  if (!books) throw new Refused("No books from Tally yet.");
  const snap = snapshot(books.masters, date, allBalances(books, date));
  await writeJson(K.snapshot(code, date), snap, undefined);
  return snap;
}

// ------------------------------------------------------------------ issues

/**
 * The queries staff work on: only those on vouchers / bills dated from the client's "Audit from" day (points dated
 * earlier stay stored, unseen; moving the day back in Client Setup brings them back). `all` for every point.
 */
export async function issuesOf(code: string, opts: { settings?: AuditSettings | null; all?: boolean } = {}) {
  const [list, s] = await Promise.all([read<Issue[]>(K.issues(code), []), opts.all || opts.settings !== undefined ? opts.settings : settingsOf(code)]);
  if (opts.all) return list;
  const since = auditFrom(s);
  return list.filter((i) => inFocus(i, since));
}

export async function actOn(code: string, ids: string[], a: Action, who: Actor) {
  let changed: Issue[] = [];
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    changed = [];
    return issues.map((i) => {
      if (!ids.includes(i.id)) return i;
      const n = act(i, a, who);
      changed.push(n);
      return n;
    });
  });
  return changed;
}

export async function addIssue(code: string, issue: Issue) {
  await update<Issue[]>(K.issues(code), () => [], (list) => [...list, issue]);
  return issue;
}

// ------------------------------------------------------------------ cash vouching and counting

export async function makeVouching(code: string, s: AuditSettings, from: string, to: string) {
  const books = await loadBooks(code, from, to);
  if (!books) throw new Refused("No books from Tally yet.");
  return update<VouchList | null>(K.vouching(code, from, to), () => null, (old) => mergeVouching(old, vouchingList(books, s, from, to)));
}

export async function vouchingOf(code: string, from: string, to: string) {
  return read<VouchList | null>(K.vouching(code, from, to), null);
}

export async function vouchingLists(code: string) {
  return (await listObjects(P(code) + "vouching/")).map((o) => {
    const m = /vouching\/(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})\.json$/.exec(o.key);
    return m ? { from: m[1], to: m[2], at: o.at } : null;
  }).filter(Boolean) as { from: string; to: string; at: string }[];
}

export async function markVouch(code: string, from: string, to: string, marks: { guid: string; side: string; mark: "ok" | "problem" | null; problem?: string; note?: string; photo?: string }[], who: Actor) {
  const at = new Date().toISOString();
  return update<VouchList | null>(K.vouching(code, from, to), () => null, (list) => {
    if (!list) throw new Refused("Make the vouching list first");
    return {
      ...list,
      lines: list.lines.map((l) => {
        const m = marks.find((x) => x.guid === l.guid && x.side === l.side);
        if (!m) return l;
        if (m.mark === null) return { ...l, mark: undefined, problem: undefined, note: undefined, by: undefined, at: undefined };
        return { ...l, mark: m.mark, problem: m.mark === "problem" ? m.problem ?? "Other" : undefined, note: m.note ?? l.note, photo: m.photo ?? l.photo, by: who.name, at };
      }),
    };
  });
}

/** A vouching problem becomes a point on the visit list (key vouch:<guid>|<side>), so it reaches the accounts team
 *  through the problem list; when the line is later marked Seen the point closes. */
export async function vouchIssues(code: string, list: VouchList, who: Actor) {
  const at = new Date().toISOString();
  let added = 0;
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    const out = [...issues];
    for (const l of list.lines) {
      const key = `vouch:${l.guid}|${l.side}`;
      const n = out.findIndex((i) => i.key === key && isOpen(i));
      if (l.mark === "problem" && n < 0) {
        const i = manualIssue({ area: "cash", severity: l.flags.length ? "high" : "medium", title: `Cash ${l.side} ${l.number}: ${l.problem ?? "problem"}`, detail: [l.note, `${l.party || l.ledger}${l.narration ? ` – ${l.narration}` : ""}`].filter(Boolean).join(". "), date: l.date, voucher: l.number, party: l.party || l.ledger, amount: l.amount }, who, "visit");
        out.push({ ...i, key, check: "vouching" });
        added++;
      } else if (l.mark === "ok" && n >= 0) {
        out[n] = { ...out[n], status: "closed", events: [...out[n].events, { at, by: who.name, what: "closed", note: "Voucher seen on a later visit" }] };
      }
    }
    return out;
  });
  return added;
}

export async function cashCounts(code: string) {
  return read<CashCount[]>(K.cash(code), []);
}

export async function addCashCount(code: string, c: CashCount) {
  return update<CashCount[]>(K.cash(code), () => [], (list) => [c, ...list].slice(0, 200));
}

// ------------------------------------------------------------------ visits, handover, reports

export async function visitsOf(code: string) {
  return read<Visit[]>(K.visits(code), []);
}

export async function saveVisit(code: string, v: Visit) {
  return update<Visit[]>(K.visits(code), () => [], (list) => [v, ...list.filter((x) => x.id !== v.id)].slice(0, 300));
}

export async function handovers(code: string): Promise<HandoverSheet[]> {
  const keys = (await listObjects(P(code) + "handover/")).map((o) => o.key);
  const sheets = await Promise.all(keys.map((k) => read<HandoverSheet | null>(k, null)));
  return (sheets.filter(Boolean) as HandoverSheet[]).sort((a, b) => b.at.localeCompare(a.at));
}

export async function reportsOf(code: string): Promise<{ to: string; key: string }[]> {
  return (await listObjects(P(code) + "reports/")).map((o) => ({ key: o.key, to: o.key.slice(-15, -5) })).sort((a, b) => b.to.localeCompare(a.to));
}

export async function lastRun(code: string) {
  return read<StoredRun | null>(K.lastRun(code), null);
}

export async function suspenseFromLastRun(code: string): Promise<Report15["suspense"]> {
  const r = await lastRun(code);
  return (r?.work.suspense ?? []).map((t: SuspenseTrend) => ({ ledger: t.ledger, months: t.months.map((m) => ({ month: m.month, closing: m.closing })), rising: t.rising }));
}

export async function syncState(code: string) {
  return read<SyncState>(K.state(code), emptyState());
}

export type { AgentHealth };
