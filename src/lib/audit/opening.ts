// Opening check (docs/AUDIT_DESK.md "Opening check"): last year's books as MVC finalised them in the audit against the
// client's Tally as it runs now, so the client's closing (= this year's opening) becomes the audited one.
//   Step 1: the audited data (a Tally export of the finalised company) against the client's live books, entry by
//           entry: entries to add, delete or change in the client's Tally, and the ledgers whose closing differs.
//   Step 2: the finalised trial balance / balance sheet (Excel) against the client's Tally after those entries.
// Pure: src/lib/audit/opening-desk.ts loads and stores.
import { allBalances, booksFor, normName, num, r2, Tree } from "./books";
import type { Books, Masters, Voucher } from "./types";

// ------------------------------------------------------------------ step 1: entry by entry

export interface Entry {
  guid: string;
  date: string;
  type: string;
  number: string;
  party?: string;
  narration?: string;
  lines: { ledger: string; amount: number }[]; // debit +
  total: number; // the debit side
}

export interface Change { audited: Entry; live: Entry; what: string[] }

export interface VoucherDiff {
  add: Entry[]; // in the audited data, not in the client's Tally: enter them
  remove: Entry[]; // in the client's Tally, not in the audited data: delete (or cancel) them
  change: Change[]; // in both, but different: correct them
  same: number;
}

const entry = (v: Voucher): Entry => {
  const lines = merged(v);
  return { guid: v.guid, date: v.date, type: v.type, number: v.number, party: v.party, narration: v.narration, lines, total: r2(lines.reduce((t, l) => t + (l.amount > 0 ? l.amount : 0), 0)) };
};

/** One line per ledger (Tally can repeat a ledger on a voucher), amounts rounded, sorted. */
function merged(v: Voucher) {
  const m = new Map<string, { ledger: string; amount: number }>();
  for (const l of v.lines) {
    const k = normName(l.ledger);
    const cur = m.get(k);
    if (cur) cur.amount = r2(cur.amount + l.amount);
    else m.set(k, { ledger: l.ledger, amount: r2(l.amount) });
  }
  return [...m.values()].filter((l) => Math.abs(l.amount) >= 0.01).sort((a, b) => normName(a.ledger).localeCompare(normName(b.ledger)));
}

const sig = (e: Entry) => e.lines.map((l) => `${normName(l.ledger)}=${l.amount.toFixed(2)}`).join("|");

function differences(a: Entry, b: Entry): string[] {
  const what: string[] = [];
  if (a.date !== b.date) what.push(`date ${b.date} → ${a.date}`);
  if (normName(a.type) !== normName(b.type)) what.push(`type ${b.type} → ${a.type}`);
  if ((a.number || "") !== (b.number || "")) what.push(`no. ${b.number || "–"} → ${a.number || "–"}`);
  const am = new Map(a.lines.map((l) => [normName(l.ledger), l]));
  const bm = new Map(b.lines.map((l) => [normName(l.ledger), l]));
  for (const [k, l] of am) {
    const o = bm.get(k);
    if (!o) what.push(`add ${l.ledger} ${l.amount > 0 ? "Dr" : "Cr"} ${Math.abs(l.amount)}`);
    else if (Math.abs(o.amount - l.amount) >= 0.01) what.push(`${l.ledger} ${o.amount} → ${l.amount}`);
  }
  for (const [k, o] of bm) if (!am.has(k)) what.push(`remove ${o.ledger} ${o.amount > 0 ? "Dr" : "Cr"} ${Math.abs(o.amount)}`);
  return what;
}

/**
 * The audited books against the live ones for a period. Matched first by Tally's GUID (the audited company is a copy
 * of the client's, so untouched entries keep their GUID), then by the same date, ledgers and amounts (an entry
 * re-made with a new GUID), then by date + type + number (changed). What is left is to add or to delete.
 */
export function compareVouchers(audited: Books, live: Books, from: string, to: string): VoucherDiff {
  const A = booksFor(audited, from, to).map(entry);
  const L = booksFor(live, from, to).map(entry);
  const out: VoucherDiff = { add: [], remove: [], change: [], same: 0 };
  const liveByGuid = new Map(L.map((e) => [e.guid, e]));
  const usedLive = new Set<string>();
  const leftA: Entry[] = [];
  for (const a of A) {
    const l = liveByGuid.get(a.guid);
    if (!l) { leftA.push(a); continue; }
    usedLive.add(l.guid);
    const what = differences(a, l);
    if (what.length) out.change.push({ audited: a, live: l, what }); else out.same++;
  }
  // the same entry under another GUID
  const bySig = new Map<string, Entry[]>();
  for (const l of L) if (!usedLive.has(l.guid)) { const k = `${l.date}|${sig(l)}`; bySig.set(k, [...(bySig.get(k) ?? []), l]); }
  const leftA2: Entry[] = [];
  for (const a of leftA) {
    const hit = bySig.get(`${a.date}|${sig(a)}`)?.find((l) => !usedLive.has(l.guid));
    if (hit) { usedLive.add(hit.guid); out.same++; } else leftA2.push(a);
  }
  // the same voucher (date, type, number) changed
  for (const a of leftA2) {
    const hit = a.number ? L.find((l) => !usedLive.has(l.guid) && l.date === a.date && normName(l.type) === normName(a.type) && l.number === a.number) : undefined;
    if (hit) { usedLive.add(hit.guid); out.change.push({ audited: a, live: hit, what: differences(a, hit) }); } else out.add.push(a);
  }
  for (const l of L) if (!usedLive.has(l.guid)) out.remove.push(l);
  const byDate = (x: { date: string }, y: { date: string }) => x.date.localeCompare(y.date);
  out.add.sort(byDate); out.remove.sort(byDate); out.change.sort((x, y) => byDate(x.audited, y.audited));
  return out;
}

// ------------------------------------------------------------------ step 1: ledger closings

export interface LedgerRow { ledger: string; group: string; audited: number; live: number; difference: number; only?: "audited" | "live"; yearTotal?: boolean }

/**
 * Every ledger in both books (debit +), only those that differ; ledgers missing on one side say so. Balance-sheet
 * ledgers: the closing on `day`. Income / expense ledgers start each year at nil in Tally, so for them the year's
 * total (`from` .. `day`) is compared.
 */
export function compareClosings(audited: Books, live: Books, from: string, day: string): LedgerRow[] {
  const ab = allBalances(audited, day), lb = allBalances(live, day);
  const ta = new Tree(audited.masters), tl = new Tree(live.masters);
  const moves = (b: Books) => {
    const m = new Map<string, number>();
    for (const v of booksFor(b, from, day)) for (const l of v.lines) m.set(normName(l.ledger), (m.get(normName(l.ledger)) ?? 0) + l.amount);
    return m;
  };
  const am = moves(audited), lm = moves(live);
  const nominal = (k: string, name: string) => { const n = (ta.ledger(name) ? ta : tl).nature(name); return n === "income" || n === "expense"; };
  const aL = new Map(audited.masters.ledgers.map((l) => [normName(l.name), l]));
  const lL = new Map(live.masters.ledgers.map((l) => [normName(l.name), l]));
  const out: LedgerRow[] = [];
  for (const k of new Set([...aL.keys(), ...lL.keys()])) {
    if (/profit\s*&\s*loss/.test(k)) continue;
    const nm = (aL.get(k) ?? lL.get(k))!.name;
    const pl = nominal(k, nm);
    const a = pl ? r2(am.get(k) ?? 0) : ab.get(k) ?? 0, l = pl ? r2(lm.get(k) ?? 0) : lb.get(k) ?? 0;
    const only = !lL.has(k) ? "audited" : !aL.has(k) ? "live" : undefined;
    if (Math.abs(a - l) < 1 && !(only && (Math.abs(a) >= 1 || Math.abs(l) >= 1))) continue;
    const m = aL.get(k) ?? lL.get(k)!;
    out.push({ ledger: m.name, group: m.parent, audited: r2(a), live: r2(l), difference: r2(l - a), ...(only && { only }), ...(pl && { yearTotal: true }) });
  }
  return out.sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference));
}

/** Ledgers and groups the audit made or moved that the client's Tally does not have (create / move them first). */
export function compareMasters(audited: Masters, live: Masters): { create: { ledger: string; group: string }[]; move: { ledger: string; from: string; to: string }[] } {
  const lL = new Map(live.ledgers.map((l) => [normName(l.name), l]));
  const create: { ledger: string; group: string }[] = [], move: { ledger: string; from: string; to: string }[] = [];
  for (const l of audited.ledgers) {
    const x = lL.get(normName(l.name));
    if (!x) create.push({ ledger: l.name, group: l.parent });
    else if (normName(x.parent) !== normName(l.parent)) move.push({ ledger: l.name, from: x.parent, to: l.parent });
  }
  return { create, move };
}

/**
 * The audited data's closing: its vouchers end by the year end, so Tally's own closing in the export is that day's
 * balance whatever period that Tally had open. Taken from the closing when the export carries one, else from the
 * vouchers. Returns the books with each ledger's opening set so balances work out for `day`.
 */
export function auditedAt(b: Books, day: string): Books {
  if (!b.masters.ledgers.some((l) => l.closing !== undefined)) return b;
  const after = b.vouchers.filter((v) => v.date > day);
  const later = new Map<string, number>();
  for (const v of after) for (const l of v.lines) later.set(normName(l.ledger), (later.get(normName(l.ledger)) ?? 0) + l.amount);
  // rebuild: opening at the day after `day` = closing less anything later; vouchers up to `day` run backwards from it
  const next = new Date(Date.parse(day + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
  return {
    masters: { ...b.masters, at: next + "T00:00:00Z", ledgers: b.masters.ledgers.map((l) => ({ ...l, opening: r2((l.closing ?? 0) - (later.get(normName(l.name)) ?? 0)) })) },
    vouchers: b.vouchers.filter((v) => v.date <= day),
  };
}

// ------------------------------------------------------------------ step 2: the finalised trial balance / balance sheet

export interface TbRow { name: string; amount: number } // debit +

/**
 * A trial balance or balance sheet saved to Excel (Tally's own export or MVC's working): the name column
 * (Particulars / Ledger / Account) and either Debit + Credit columns or one Closing / Balance / Amount column
 * ("1,234.00 Dr" read as debit, "Cr" or a minus as credit). Rows without a name or amount are skipped.
 */
export function readTb(rows: unknown[][]): { rows: TbRow[]; problem?: string } {
  const cell = (v: unknown) => String((v as { text?: string })?.text ?? (v as { result?: unknown })?.result ?? v ?? "").trim();
  let hi = -1, name = -1, dr = -1, cr = -1, bal = -1;
  for (let i = 0; i < Math.min(rows.length, 40) && hi < 0; i++) {
    const r = rows[i].map((c) => cell(c).toLowerCase());
    const n = r.findIndex((c) => /^(particulars|ledger( name)?|account( name| head)?|name|head of account)$/.test(c));
    if (n < 0) continue;
    const d = r.findIndex((c) => /^(debit|dr\.?|debit amount|debit balance|closing debit)/.test(c));
    const c2 = r.findIndex((c) => /^(credit|cr\.?|credit amount|credit balance|closing credit)/.test(c));
    const b = r.findIndex((c) => /closing|balance|amount|^as at|^as on/.test(c));
    if ((d >= 0 && c2 >= 0) || b >= 0) { hi = i; name = n; dr = d; cr = c2; bal = d >= 0 && c2 >= 0 ? -1 : b; }
  }
  if (hi < 0) return { rows: [], problem: "No header row with Particulars / Ledger and Debit + Credit (or Closing balance) columns" };
  const out: TbRow[] = [];
  for (const r of rows.slice(hi + 1)) {
    const nm = cell(r[name]);
    if (!nm || /^(total|grand total|difference)/i.test(nm)) continue;
    let amt: number;
    if (bal >= 0) {
      const raw = cell(r[bal]);
      if (!raw) continue;
      amt = num(raw);
      if (/cr\b/i.test(raw)) amt = -Math.abs(amt);
      else if (/dr\b/i.test(raw)) amt = Math.abs(amt);
    } else {
      const d = num(cell(r[dr])), c = num(cell(r[cr]));
      if (!d && !c && !cell(r[dr]) && !cell(r[cr])) continue;
      amt = d - c;
    }
    out.push({ name: nm, amount: r2(amt) });
  }
  return out.length ? { rows: out } : { rows: [], problem: "No amounts under the header row" };
}

export interface TbDiff { name: string; kind: "ledger" | "group" | "unknown"; sheet: number; tally: number; difference: number }

/**
 * The sheet against the client's Tally on `day`: a row is a ledger or a group (its total from the ledgers under it).
 * Ledgers with a balance in Tally that the sheet does not show come at the end (sheet 0).
 */
export function compareTb(sheet: TbRow[], live: Books, day: string): { diffs: TbDiff[]; matched: number } {
  const tree = new Tree(live.masters);
  const bal = allBalances(live, day);
  const ledgers = new Map(live.masters.ledgers.map((l) => [normName(l.name), l.name]));
  const groups = new Map(live.masters.groups.map((g) => [normName(g.name), g.name]));
  const groupTotal = (g: string) => r2(live.masters.ledgers.filter((l) => tree.under(l.name, g)).reduce((t, l) => t + (bal.get(normName(l.name)) ?? 0), 0));
  const diffs: TbDiff[] = [];
  let matched = 0;
  const seen = new Set<string>();
  const unsigned = sheet.every((x) => x.amount >= 0);
  for (const r of sheet) {
    const k = normName(r.name);
    let kind: TbDiff["kind"] = "unknown", tally = 0;
    if (ledgers.has(k)) { kind = "ledger"; tally = r2(bal.get(k) ?? 0); seen.add(k); }
    else if (groups.has(k)) { kind = "group"; tally = groupTotal(groups.get(k)!); }
    // a sheet with amounts only (no Dr / Cr anywhere): compare the size
    const same = Math.abs(tally - r.amount) < 1 || (unsigned && Math.abs(Math.abs(tally) - r.amount) < 1);
    if (same && kind !== "unknown") { matched++; continue; }
    diffs.push({ name: r.name, kind, sheet: r.amount, tally, difference: r2(tally - r.amount) });
  }
  // ledgers with a balance that the sheet does not show at all (only when the sheet is ledger-wise)
  if (sheet.some((r) => ledgers.has(normName(r.name)))) {
    for (const [k, n] of ledgers) {
      const b = bal.get(k) ?? 0;
      if (!seen.has(k) && Math.abs(b) >= 1 && !/profit\s*&\s*loss/.test(k)) diffs.push({ name: n, kind: "ledger", sheet: 0, tally: r2(b), difference: r2(b) });
    }
  }
  return { diffs: diffs.sort((x, y) => Math.abs(y.difference) - Math.abs(x.difference)), matched };
}
