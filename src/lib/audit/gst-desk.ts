// The GST tab, the debtors / creditors review, Marg's back-dated changes, mail to the client's staff and the monthly
// reminders (docs/AUDIT_DESK.md "GST", "Parties", "Reminders"). Loads from R2, uses the pure checks in gst.ts,
// parties.ts and materiality.ts, and keeps their points on the visit list (each closes only its own points).
import { createNotification } from "@/lib/notifications";
import { sendEmail } from "@/lib/email";
import { readObject, writeJson } from "@/lib/r2";
import { fyOf, inr } from "./books";
import { compareFiled, gstr1Working, margChangeFindings, margChanges, margFresh, parseGstr1, rcmLines, rcmMonth, suggestRcmLedgers, track2b, trackFindings, working3b, type MargChange, type TrackItem } from "./gst";
import { readSales, type SaleDoc } from "./gst-returns";
import { parse2b, type B2bDoc } from "./gstr2b";
import { syncFindings, type Actor } from "./issues";
import { materiality, matUsed } from "./materiality";
import { partyFindings, partyReview, type PartyRow } from "./parties";
import { registerBills } from "./registers";
import type { FileEntry } from "./report";
import { fileIndex, K, loadBooks, read, settingsOf, update } from "./server";
import { readJsonFile, readSheets } from "./sheets";
import { recipients } from "./auto";
import { complianceDocs, newestByMonth, readCDoc, type CDoc } from "./compliance-src";
import type { AuditSettings, Finding, Issue } from "./types";

export const istToday = (now = new Date()) => new Date(now.getTime() + 330 * 60000).toISOString().slice(0, 10);
const prevMonth = (ym: string) => { const [y, m] = ym.split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };

/** Points of one separate check onto the visit list: only points with these key starts are opened / closed. */
async function syncSeparate(code: string, s: AuditSettings, findings: Finding[], keys: string[], areas: Issue["area"][], from: string, to: string) {
  let counts = { opened: 0, reopened: 0, closed: 0 };
  await update<Issue[]>(K.issues(code), () => [], (issues) => {
    const r = syncFindings(issues, findings, { areas, from, to, keys }, s.staff ? { id: s.staff.id, name: s.staff.name } : null);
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

export async function gstMonth(code: string, s: AuditSettings, ym: string) {
  const today = istToday();
  const from = `${ym}-01`, to = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const books = await loadBooks(code, fyOf(from).from, to < today ? to : today);
  if (!books) return { empty: true as const };
  const [two, track, taken, files, cdocs] = await Promise.all([all2b(code, s.gstin, today), read<TrackItem[]>(K.track2b(code), []), read<Record<string, string[]>>(K.rcmTaken(code), {}), fileIndex(code), complianceDocs(code, s.gstin).catch(() => [] as CDoc[])]);
  const docs = two.docs;
  const bills = registerBills(books, fyOf(from).from, to);
  const ledgers = s.rcmLedgers ?? [];
  const takenSet = new Set(Object.entries(taken).filter(([m]) => m < ym).flatMap(([, g]) => g));
  const rcm = ledgers.length ? rcmMonth(rcmLines(books, ledgers, fyOf(from).from, to, docs), ym, takenSet) : [];
  const w3b = working3b(ym, bills, docs, track, rcm, s);
  // Marg: the newest sales book of the month, used only when it is today's / yesterday's
  const marg = await newestMarg(files, ym);
  const fresh = margFresh(marg?.file.at ?? null, today);
  const g1 = gstr1Working(ym, s.gstin.slice(0, 2), fresh && marg ? marg.docs : null, bills);
  // the filed GSTR-1 against Marg (or Tally): the Files tab's, else the one already in Compliance
  const filedFile = files.filter((f) => f.kind === "gstr1_json" && f.month === ym).sort((a, b) => b.at.localeCompare(a.at))[0];
  const filedC = newestByMonth(cdocs, "gstr1").get(ym);
  const useFiles = filedFile && (!filedC || filedFile.at >= filedC.at);
  let filed: { at: string; findings: Finding[]; count: number; from: "Compliance" | "Files" } | null = null;
  if (filedFile || filedC) {
    const at = useFiles ? filedFile!.at : filedC!.at, from = useFiles ? ("Files" as const) : ("Compliance" as const);
    try {
      const p = parseGstr1(useFiles ? readJsonFile(await readObject(filedFile!.key)) : await readCDoc(filedC!));
      const against: SaleDoc[] = marg?.docs ?? g1.b2b.map((x) => ({ ...x, kind: "INV" as const }));
      filed = { at, from, findings: compareFiled(p.docs, against, ym), count: p.docs.length };
    } catch { filed = { at, from, findings: [], count: -1 }; }
  }
  const changes = await read<{ at: string; changes: MargChange[] }[]>(K.margChanges(code), []);
  return {
    empty: false as const,
    month: ym,
    track,
    rcm: { ledgers, suggested: ledgers.length ? [] : suggestRcmLedgers(books), lines: rcm, taken: taken[ym] ?? null },
    w3b, gstr1: g1, filed,
    marg: { lastAt: marg?.file.at ?? null, name: marg?.file.name ?? null, fresh, changes: changes.slice(0, 30) },
    has2b: docs.some((d) => d.period === ym),
    twoB: two.months, // which 2B months are in, and from where (Compliance / Files)
  };
}

async function newestMarg(files: FileEntry[], ym: string): Promise<{ file: FileEntry; docs: SaleDoc[] } | null> {
  const f = files.filter((x) => x.kind === "marg" && (x.month === ym || x.month > ym)).sort((a, b) => b.at.localeCompare(a.at))[0];
  if (!f) return null;
  const docs = await readMargFile(f);
  return docs ? { file: f, docs } : null;
}

async function readMargFile(f: FileEntry): Promise<SaleDoc[] | null> {
  const r = await readSheets(await readObject(f.key), f.name);
  if (r.problem) return null;
  const out: SaleDoc[] = [];
  for (const sh of r.sheets) {
    const x = readSales(sh.rows, /cdn|credit/i.test(sh.name) ? "CN" : "auto");
    if (!x.problem) out.push(...x.docs);
  }
  return out;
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
  const docs = await readMargFile(f);
  if (!docs?.length) return;
  const last = await read<{ at: string; docs: SaleDoc[] } | null>(K.margLast(code), null);
  await writeJson(K.margLast(code), { at: f.at, docs }, undefined);
  if (!last) return;
  // only bills dated before the new file's first new day: new days' bills are just new sales
  const lastDay = last.docs.map((d) => d.date).sort().pop() ?? "";
  const ch = margChanges(last.docs.filter((d) => d.date >= docs.map((x) => x.date).sort()[0]), docs, lastDay ? new Date(Date.parse(lastDay) + 864e5).toISOString().slice(0, 10) : "");
  if (!ch.length) return;
  await update<{ at: string; changes: MargChange[] }[]>(K.margChanges(code), () => [], (list) => [{ at: f.at, changes: ch }, ...list].slice(0, 60));
  const findings = margChangeFindings(ch, f.at);
  // add only: a change stays a point until staff close it (it is not "found again" by later files)
  await update<Issue[]>(K.issues(code), () => [], (issues) => syncFindings(issues, findings, { areas: ["gst"], from: "2000-01-01", to: "2999-12-31", keys: [] }, s.staff ?? null).issues);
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

export const MAIL_FROM_NAME = "Audit - Mukul Verma";

export interface SentMail { at: string; by: string; to: string[]; subject: string; ids: string[] }

/** The bills in the books but not in 2B (or other 2B items) as a table, to the client's staff, from the firm's mail. */
export async function mail2b(code: string, s: AuditSettings, ids: string[], to: string[], who: Actor, note?: string) {
  const items = (await read<TrackItem[]>(K.track2b(code), [])).filter((i) => ids.includes(i.id) && i.status === "open");
  if (!items.length) throw new Error("Choose open bills to send");
  const notIn2b = items.filter((i) => i.side === "not_in_2b"), notInBooks = items.filter((i) => i.side === "not_in_books");
  const table = (xs: TrackItem[]) =>
    `<table border="1" cellpadding="4" cellspacing="0" style="border-collapse:collapse;font-size:13px"><tr><th>Supplier</th><th>GSTIN</th><th>Bill no.</th><th>Date</th><th>Taxable</th><th>Tax</th></tr>${xs.map((i) => `<tr><td>${esc(i.party)}</td><td>${i.gstin}</td><td>${esc(i.invNo)}</td><td>${i.date}</td><td align="right">${inr(i.taxable)}</td><td align="right">${inr(i.tax)}</td></tr>`).join("")}</table>`;
  const html = `<p>Dear Sir / Madam,</p>${note ? `<p>${esc(note)}</p>` : ""}` +
    (notIn2b.length ? `<p><b>Bills in your books but not in GSTR-2B</b> (the supplier has not filed / filed wrongly). Please ask the suppliers to file them, so the input tax is not lost:</p>${table(notIn2b)}` : "") +
    (notInBooks.length ? `<p><b>Bills in GSTR-2B but not entered in Tally.</b> Please enter them (or tell us why not):</p>${table(notInBooks)}` : "") +
    `<p>Regards,<br/>Audit team, Mukul Verma &amp; Co.</p>`;
  const subject = `${s.name}: GST bills to follow up (${items.length})`;
  const fromAddr = process.env.EMAIL_USER;
  if (!fromAddr) throw new Error("The firm's mail is not set up (EMAIL_USER)");
  for (const t of to) {
    const r = await sendEmail({ to: t, subject, html, from: `"${MAIL_FROM_NAME}" <${fromAddr}>` });
    if (!r.success) throw new Error(`Could not send to ${t}`);
  }
  const at = new Date().toISOString();
  await update<TrackItem[]>(K.track2b(code), () => [], (list) => list.map((i) => (ids.includes(i.id) ? { ...i, mailed: [...(i.mailed ?? []), at] } : i)));
  await update<SentMail[]>(K.mails(code), () => [], (list) => [{ at, by: who.name, to, subject, ids }, ...list].slice(0, 200));
  return { sent: to.length, items: items.length };
}

const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// ------------------------------------------------------------------ reminders (daily job)

/** What to remind on a day of the month (monthly filer). */
export function remindersFor(today: string): { title: string; content: string }[] {
  const d = Number(today.slice(8, 10)), ym = today.slice(0, 7), last = prevMonth(ym);
  const out: { title: string; content: string }[] = [];
  if (d === 8) out.push({ title: `GSTR-1 of ${last}: prepare the working`, content: "Ask the client's staff for today's Marg sales book, then open the GST tab → GSTR-1 working. Due on the 11th." });
  if (d === 14) out.push({ title: `GSTR-2B of ${last} is out`, content: "Save the 2B in Compliance as usual (download queue / upload): the Audit Desk takes it from there by itself and the follow-up lists update. No separate download for the audit." });
  if (d === 17) out.push({ title: `GSTR-3B of ${last}: the working`, content: "Open the GST tab → 3B working (2B, RCM and set-off). Due on the 20th." });
  if (d === 1 || d === 11 || d === 21) out.push({ title: "Give the data to Claude (every 10 days)", content: "Open the client → Workings → Claude: download the file, give it to Claude with the prompt, load the answer back." });
  if (d === 1) out.push({ title: "Debtors and creditors: monthly review is in", content: "Open the Parties tab: opening-only balances, no billing, old dues, wrong-side balances." });
  return out;
}

export async function dailyGst(code: string, today = istToday()) {
  const s = await settingsOf(code);
  if (!s) return "not set up";
  const out: string[] = [];
  const r = await refresh2b(code, today).catch((e) => ({ items: [], counts: null, error: (e as Error).message }));
  if (r.counts) out.push(`2B: ${r.counts.closed} cleared, ${r.counts.opened} new`);
  if (today.slice(8, 10) === "01") {
    const p = await runParties(code, s, { name: "Desk (monthly)" }, today).catch(() => null);
    if (p) out.push(`parties: ${p.counts.opened} new`);
  }
  const op = await import("./opening-desk").then((m) => m.dailyOpening(code)).catch(() => "");
  if (op) out.push(op);
  const rem = remindersFor(today);
  if (rem.length) {
    const { to, from } = await recipients(s);
    if (from) for (const m of rem) for (const id of to) await createNotification({ title: `${s.name}: ${m.title}`, content: m.content, sentById: from, sentToId: id });
    out.push(`${rem.length} reminder(s)`);
  }
  return out.join("; ") || "nothing";
}

