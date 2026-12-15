// The opening check on the desk (docs/AUDIT_DESK.md "Opening check"): stores the finalised (audited) books MVC loads,
// compares them with the client's live books for last year, keeps the result, re-checks every day and when staff
// press Re-check (the client's staff make the entries; the agent brings them), and the finalised trial balance /
// balance sheet against the client's Tally. Differences of balance-sheet ledgers stay on the visit list until they
// agree. Claude: a file + prompt that staff give to Claude (no API), its answer kept with the check.
import { gunzipSync, gzipSync } from "zlib";
import { putObject, readObject, writeJson } from "@/lib/r2";
import { fyOf, inr } from "./books";
import { syncFindings } from "./issues";
import { auditedAt, compareClosings, compareMasters, compareTb, compareVouchers, readTb, type Change, type Entry, type LedgerRow, type TbDiff } from "./opening";
import { K, loadBooks, read, settingsOf, update } from "./server";
import { readSheets } from "./sheets";
import { validVoucher } from "./sync";
import type { AuditSettings, Books, Finding, Issue, Masters } from "./types";

const LIST_CAP = 3000; // entries kept per list (the counts are always whole)

export interface OpeningResult {
  at: string;
  by: string;
  from: string; // the audited year
  to: string;
  audited: { name: string; company: string; vouchers: number; ledgers: number; at: string };
  counts: { add: number; remove: number; change: number; same: number; ledgers: number };
  add: Entry[];
  remove: Entry[];
  change: Change[];
  ledgers: LedgerRow[]; // ledgers whose closing (or year total) differs
  masters: { create: { ledger: string; group: string }[]; move: { ledger: string; from: string; to: string }[] };
  tb?: { at: string; by: string; name: string; rows: number; matched: number; diffs: TbDiff[] } | null;
  claude?: { at: string; by: string; text: string } | null;
  history: { at: string; add: number; remove: number; change: number; ledgers: number }[]; // how it came down
}

/** The year before today's (IST): the one the audit finalised. */
export function lastYear(today: string) {
  const fy = fyOf(today);
  return fyOf(`${Number(fy.from.slice(0, 4)) - 1}-06-01`);
}

/** An export made with `MVCAuditAgent.exe export` of the finalised company, uploaded to `key`: store it as the audited books. */
export async function loadAudited(code: string, key: string, s: AuditSettings, fileName: string) {
  let x: { format?: string; company?: { name?: string }; masters?: Masters; vouchers?: unknown[]; exportedAt?: string };
  try { x = JSON.parse(gunzipSync(await readObject(key)).toString("utf-8")); } catch { throw new Error("The file is not an export of the Audit Agent (MVCAuditAgent.exe export)"); }
  if (x.format !== "mvc-audit-export" || !x.masters || !Array.isArray(x.vouchers)) throw new Error("The file is not an export of the Audit Agent (MVCAuditAgent.exe export)");
  const vouchers = x.vouchers.filter(validVoucher).filter((v) => !v.cancelled && !v.optional);
  const company = x.company?.name ?? x.masters.company?.name ?? "";
  const books: Books = { masters: { ...x.masters, at: x.exportedAt ?? new Date().toISOString() }, vouchers };
  await putObject(K.audited(code), gzipSync(Buffer.from(JSON.stringify({ books, name: fileName, company, at: new Date().toISOString() }))), "application/json");
  return { company, vouchers: vouchers.length, ledgers: x.masters.ledgers.length, sameName: company.trim().toLowerCase() === s.tallyCompany.trim().toLowerCase() };
}

async function audited(code: string): Promise<{ books: Books; name: string; company: string; at: string } | null> {
  try { return JSON.parse(gunzipSync(await readObject(K.audited(code))).toString("utf-8")); } catch { return null; }
}

/** Compare now: the audited year against the client's live books (as the agent last brought them). */
export async function runOpening(code: string, by: string, today = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)): Promise<OpeningResult> {
  const s = await settingsOf(code);
  if (!s) throw new Error("Not set up");
  const a = await audited(code);
  if (!a) throw new Error("Load the finalised data first (step 1)");
  const live = await loadBooks(code, lastYear(today).from, today);
  if (!live) throw new Error("No books from the client's Tally yet: the first pull must finish first");
  // the year the audited data covers: its last voucher's year (normally last year)
  const lastDate = a.books.vouchers.map((v) => v.date).sort().pop() ?? lastYear(today).to;
  const fy = fyOf(lastDate);
  const aud = auditedAt(a.books, fy.to);
  const v = compareVouchers(aud, live, fy.from, fy.to);
  const ledgers = compareClosings(aud, live, fy.from, fy.to);
  const masters = compareMasters(a.books.masters, live.masters);
  const prev = await read<OpeningResult | null>(K.opening(code), null);
  const res: OpeningResult = {
    at: new Date().toISOString(), by, from: fy.from, to: fy.to,
    audited: { name: a.name, company: a.company, vouchers: a.books.vouchers.length, ledgers: a.books.masters.ledgers.length, at: a.at },
    counts: { add: v.add.length, remove: v.remove.length, change: v.change.length, same: v.same, ledgers: ledgers.length },
    add: v.add.slice(0, LIST_CAP), remove: v.remove.slice(0, LIST_CAP), change: v.change.slice(0, LIST_CAP),
    ledgers, masters,
    tb: prev?.tb ?? null, claude: prev?.claude ?? null,
    history: [{ at: new Date().toISOString(), add: v.add.length, remove: v.remove.length, change: v.change.length, ledgers: ledgers.length }, ...(prev?.history ?? [])].slice(0, 60),
  };
  await writeJson(K.opening(code), res, undefined);
  await syncPoints(code, s, res);
  return res;
}

/** Balance-sheet ledgers whose closing differs go on the visit list; they close by themselves once they agree. */
async function syncPoints(code: string, s: AuditSettings, r: OpeningResult) {
  const findings: Finding[] = r.ledgers.filter((l) => !l.yearTotal).slice(0, 300).map((l) => ({
    key: `ledgers:opening:${l.ledger}`, area: "ledgers", check: "opening_differs", severity: Math.abs(l.difference) >= 1000 ? "high" : "medium",
    title: `Opening of ${r.to.slice(0, 4)}-${String(Number(r.to.slice(2, 4)) + 1).padStart(2, "0")} differs from the audited closing`,
    detail: `${l.ledger}: audited closing on ${r.to} ${inr(l.audited)}, client's Tally ${inr(l.live)} (difference ${inr(l.difference)}).${l.only === "audited" ? " The ledger is not in the client's Tally: create it." : l.only === "live" ? " The ledger is not in the audited data." : ""} See the Opening tab for the entries to make.`,
    party: l.ledger, amount: l.difference, date: r.to, period: r.to.slice(0, 7),
  }));
  await update<Issue[]>(K.issues(code), () => [], (issues) => syncFindings(issues, findings, { areas: ["ledgers"], from: "2000-01-01", to: "2999-12-31", keys: ["ledgers:opening:"] }, s.staff ?? null).issues);
}

/** The finalised trial balance / balance sheet (Excel) against the client's Tally on the audited year's last day. */
export async function checkTb(code: string, key: string, name: string, by: string) {
  const r = await read<OpeningResult | null>(K.opening(code), null);
  const day = r?.to ?? lastYear(new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)).to;
  const live = await loadBooks(code, fyOf(day).from, day);
  if (!live) throw new Error("No books from the client's Tally yet");
  const sh = await readSheets(await readObject(key), name);
  if (sh.problem) throw new Error(sh.problem);
  let best: ReturnType<typeof readTb> = { rows: [], problem: "No sheet in the file" };
  for (const x of sh.sheets) { const t = readTb(x.rows); if (t.rows.length > best.rows.length) best = t; }
  if (!best.rows.length) throw new Error(best.problem ?? "Nothing read");
  const c = compareTb(best.rows, live, day);
  const tb = { at: new Date().toISOString(), by, name, rows: best.rows.length, matched: c.matched, diffs: c.diffs.slice(0, 2000) };
  if (r) await writeJson(K.opening(code), { ...r, tb }, undefined);
  else await writeJson(K.opening(code), { tb, at: tb.at, by, from: fyOf(day).from, to: day, history: [] } as unknown as OpeningResult, undefined);
  return tb;
}

// ------------------------------------------------------------------ Claude (file exchange, no API)

export const OPENING_PROMPT = `You are helping a Chartered Accountant's audit team (Mukul Verma & Co.). The attached file compares the books of a client
as the auditors finalised them for the year ("audited") with the client's own Tally as it runs now ("live"), for the
same year. The client's staff must make their Tally agree with the audited books, so that the closing becomes the
right opening of the new year.

From the file:
1. Group the differences into a short list of entries the client's staff must pass in Tally: for each, the voucher
   type, date, ledgers with Dr / Cr amounts, and a one-line narration. Prefer correcting or deleting a wrong entry
   over passing a new one when the file shows the same entry changed.
2. For every ledger whose closing still differs after those entries, say why (e.g. an entry missing in "add", a
   ledger to create or move).
3. Then write the same list in simple Hinglish for the client's accounts staff, step by step.
Do not invent entries that the file does not support; where the file is not enough, say what to ask.
Answer in plain text.`;

/** The file staff give to Claude with the prompt above. */
export async function claudeFile(code: string): Promise<{ name: string; text: string } | null> {
  const r = await read<OpeningResult | null>(K.opening(code), null);
  if (!r || !r.counts) return null;
  const s = await settingsOf(code);
  const line = (e: Entry) => `${e.date} | ${e.type} ${e.number || ""} | ${e.lines.map((l) => `${l.ledger} ${l.amount > 0 ? "Dr" : "Cr"} ${Math.abs(l.amount)}`).join("; ")}${e.narration ? ` | ${e.narration}` : ""}`;
  const text = [
    `Client: ${s?.name ?? code}. Year: ${r.from} to ${r.to}. Audited data: ${r.audited.name} (${r.audited.company}).`,
    `Entries matched: ${r.counts.same}. To add: ${r.counts.add}. To delete: ${r.counts.remove}. To change: ${r.counts.change}.`,
    "", "LEDGERS WHOSE CLOSING DIFFERS (audited | live | difference; year total for income / expense ledgers):",
    ...r.ledgers.map((l) => `${l.ledger} [${l.group}] | ${l.audited} | ${l.live} | ${l.difference}${l.yearTotal ? " (year total)" : ""}${l.only ? ` (only in ${l.only})` : ""}`),
    "", "LEDGERS TO CREATE IN THE CLIENT'S TALLY:", ...r.masters.create.map((x) => `${x.ledger} under ${x.group}`),
    "", "LEDGERS TO MOVE TO ANOTHER GROUP:", ...r.masters.move.map((x) => `${x.ledger}: ${x.from} -> ${x.to}`),
    "", "ENTRIES IN THE AUDITED BOOKS, NOT IN THE CLIENT'S TALLY (to add):", ...r.add.map(line),
    "", "ENTRIES IN THE CLIENT'S TALLY, NOT IN THE AUDITED BOOKS (to delete):", ...r.remove.map(line),
    "", "ENTRIES IN BOTH BUT DIFFERENT (client's -> audited):", ...r.change.map((c) => `${c.audited.date} | ${c.audited.type} ${c.audited.number || ""} | ${c.what.join("; ")}`),
    ...(r.tb?.diffs.length ? ["", "FINALISED TRIAL BALANCE / BALANCE SHEET AGAINST THE CLIENT'S TALLY (sheet | Tally | difference):", ...r.tb.diffs.map((d) => `${d.name} (${d.kind}) | ${d.sheet} | ${d.tally} | ${d.difference}`)] : []),
  ].join("\n");
  return { name: `${code}-opening-check-${r.to}.txt`, text };
}

export async function saveClaudeAnswer(code: string, text: string, by: string) {
  const r = await read<OpeningResult | null>(K.opening(code), null);
  if (!r) throw new Error("Run the opening check first");
  await writeJson(K.opening(code), { ...r, claude: { at: new Date().toISOString(), by, text } }, undefined);
}

/** Daily: re-check when audited data is loaded and differences remain (the client's staff are making the entries). */
export async function dailyOpening(code: string) {
  const r = await read<OpeningResult | null>(K.opening(code), null);
  if (!r?.counts) return "";
  if (!r.counts.add && !r.counts.remove && !r.counts.change && !r.counts.ledgers) return "";
  const n = await runOpening(code, "Desk (daily)");
  return `opening: ${n.counts.ledgers} ledger(s) differ`;
}

