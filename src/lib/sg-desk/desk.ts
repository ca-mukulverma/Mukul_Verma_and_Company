/* eslint-disable @typescript-eslint/no-explicit-any */
// What the SG Desk screens do with bills, apart from saving and Tally
// (sg/services.py): match, plan, status, duplicates, HSN checks, months.
// Pure functions over the loaded data, used in the browser and in tests.
import { SG_CLIENT } from "./clients";
import { finalise, setIgst } from "./excel";
import { HsnRules, KINDS, TieOut, billKind, returnHsn, splitByBills } from "./gstr-hsn";
import * as hsn from "./hsn";
import { matchItem, matchParty, norm, similarity } from "./matcher";
import { Tree } from "./tree";
import type { Batch, BatchSummary, Bill, Masters, Memory, Profile, Seller } from "./types";
import { Counter, dmy, r2 } from "./util";
import { Plan, plan as buildPlan } from "./voucher";

export class DeskError extends Error {}

export const DEFAULT_SELLER: Seller = SG_CLIENT.seller;

export const DEFAULT_SETTINGS = { company: "", learn_days: 120, seller: DEFAULT_SELLER };

// Everything the logic needs, loaded once per page
export interface Ctx {
  profile: Profile | null;
  masters: Masters | null;
  ledgers: Map<string, any>;
  items: Map<string, any>;
  tree: Tree;
  memory: Memory;
  index: BatchSummary[];
  existing: Record<string, string[]>;
  seller: Seller;
  company: string;
  // Amrapali: HSN is typed per stock item for the month, not on each handwritten bill
  hsnByItem: boolean;
}

export function makeCtx(p: {
  profile: Profile | null;
  masters: Masters | null;
  memory: Memory | null;
  index: BatchSummary[];
  existing: Record<string, string[]> | null;
  seller: Seller;
  company: string;
  hsnByItem?: boolean;
}): Ctx {
  const m = p.masters;
  return {
    profile: p.profile,
    masters: m,
    ledgers: new Map((m?.ledgers ?? []).map((l) => [l.name, l])),
    items: new Map((m?.items ?? []).map((i) => [i.name, i])),
    tree: new Tree(m?.groups ?? [], m?.ledgers ?? []),
    memory: { party: {}, item: {}, hsn: {}, ...(p.memory ?? {}) },
    index: p.index,
    existing: p.existing ?? {},
    seller: p.seller,
    company: p.company,
    hsnByItem: !!p.hsnByItem,
  };
}

export function companyStateCode(ctx: Ctx): string {
  const comp = ctx.profile?.company ?? {};
  const g = String(comp.gstin || ctx.seller.gstin || "");
  return g.slice(0, 2);
}

// ── matching ────────────────────────────────────────────────────────────────

export function refresh(ctx: Ctx, bill: Bill, rematch = true, refinal = false): Bill {
  if (refinal) finalise(bill);
  const list = ctx.masters?.ledgers ?? [];
  if (rematch && list.length) bill.match = matchParty(bill.party, list, ctx.tree, ctx.memory);
  const im = bill.item_matches ?? {};
  const items = ctx.masters?.items ?? [];
  (bill.items ?? []).forEach((line, i) => {
    const k = String(i);
    if (im[k]?.manual) return;
    // rate-wise lines (GSTR-1) have no item name to match
    if (items.length && line.name) im[k] = matchItem(line, items, ctx.memory);
  });
  bill.item_matches = im;
  return bill;
}

// ── the Tally entry for a bill ──────────────────────────────────────────────

export interface View {
  plan: Plan;
  duplicate: boolean;
  ledgerInfo: any | null;
}

export function hsnProblems(bill: Bill): string[] {
  if (bill.kind === "cash") return hsn.memoProblems(bill);
  // transport is inside the Excel's taxable value, so already in its HSN sheet
  return [];
}

export function view(ctx: Ctx, bill: Bill): View {
  let p: Plan;
  const empty = (msg: string): Plan => ({
    voucher_type: "",
    number: bill.bill_no,
    date: bill.date,
    party_ledger: "",
    mode: "",
    view: "",
    ledger_tag: "",
    inter_state: false,
    narration: "",
    lines: [],
    inventory: [],
    bill_allocation: null,
    errors: [msg],
    notes: [],
    receipt: null,
  });
  if (ctx.profile) {
    try {
      p = buildPlan(bill, ctx.profile, ctx.ledgers, ctx.items);
    } catch (e) {
      p = empty(`Could not prepare voucher: ${(e as Error).message}`);
    }
  } else p = empty("Read everything from Tally first (Tally & Pattern).");
  if (!bill.posted && !ctx.hsnByItem) {
    const hp = hsnProblems(bill);
    if (hp.length) p.errors = [...p.errors, ...hp];
  }
  const pl = p.party_ledger || bill.match?.ledger || "";
  return { plan: p, duplicate: isDuplicate(ctx, bill), ledgerInfo: pl ? ledgerInfo(ctx, pl) : null };
}

export function ledgerInfo(ctx: Ctx, name: string) {
  const l = ctx.ledgers.get(name);
  return l ? { ...l, chain: ctx.tree.chain(name) } : null;
}

// How close the bill's party name is to a Tally ledger (its name, aliases,
// mailing name), 0..100 – shown beside the ledger as in the desktop app
export function nameMatch(ctx: Ctx, partyName: string, ledger: string): number {
  const l = ctx.ledgers.get(ledger);
  if (!l || !String(partyName ?? "").trim()) return 0;
  const names = [l.name, ...(l.aliases ?? []), ...(l.mailing_name ? [l.mailing_name] : [])].filter(Boolean);
  if (names.some((x: string) => norm(x) === norm(partyName))) return 100;
  return Math.round(Math.max(0, ...names.map((x: string) => similarity(partyName, x))) * 100);
}

export type GstinCheck = { code: "same" | "differs" | "ledger-none" | "bill-none" | "none"; text: string };

// The bill's GSTIN against the chosen ledger's GSTIN in Tally
export function gstinCheck(billGstin: string, ledgerGstin: string): GstinCheck {
  const b = String(billGstin ?? "").trim().toUpperCase(),
    l = String(ledgerGstin ?? "").trim().toUpperCase();
  if (b && l) return b === l ? { code: "same", text: "GSTIN matches the bill" } : { code: "differs", text: `GSTIN does NOT match: bill ${b}, ledger ${l}` };
  if (b) return { code: "ledger-none", text: `Ledger has no GSTIN in Tally; the bill has ${b}` };
  if (l) return { code: "bill-none", text: `The bill has no GSTIN; the ledger has ${l}` };
  return { code: "none", text: "No GSTIN on the bill or the ledger" };
}

export function postedKeys(ctx: Ctx): Set<string> {
  const s = new Set<string>();
  for (const b of ctx.index) for (const k of b.posted_keys ?? []) s.add(k);
  return s;
}

export function isDuplicate(ctx: Ctx, bill: Bill): boolean {
  const p = ctx.profile;
  if (!p || bill.posted) return false;
  const vt = String(p[bill.kind]?.voucher_type ?? "").toLowerCase();
  const no = String(bill.bill_no ?? "").toLowerCase();
  if (!no) return false;
  const re = bill.reentry;
  if (re && no === String(re.old?.number ?? "").toLowerCase()) return false; // its own voucher, changed in place
  return (ctx.existing[vt] ?? []).includes(no) || postedKeys(ctx).has(`${vt}|${no}`);
}

export function missingInTally(b: Bill): string[] {
  return b.posted ? [...(b.tally_check?.missing ?? [])] : [];
}

export type StatusCode = "posted" | "checked" | "error" | "todo";

export function status(b: Bill, v: View | null): [StatusCode, string] {
  if (b.posted) {
    const miss = missingInTally(b);
    if (miss.includes("sales")) return ["error", "Not found in Tally"];
    if (miss.length) return ["error", "Receipt not found in Tally"];
    return ["posted", "Entered in Tally" + (b.edits?.length ? " (edited)" : "")];
  }
  const re = b.reentry;
  const edit = re ? (re.mode === "create" ? " - to enter again" : " - edit to enter again") : "";
  if (b.post_result?.sales?.ok && !b.reentry) return ["error", "Receipt not entered"];
  if (b.checked) return ["checked", "Checked" + edit];
  const errs = (v?.plan.errors ?? []).filter((e) => !e.startsWith(hsn.NOT_GIVEN));
  if (errs.length || v?.duplicate) return ["error", "Needs attention" + edit];
  return ["todo", "To check" + edit];
}

// ── editing a bill ──────────────────────────────────────────────────────────

export const EDITABLE = new Set([
  "hsn_rows", "transport_hsn", "bill_no", "date", "party", "items", "cgst", "sgst", "igst", "cess", "charges", "total", "transport",
  "transport_rate", "transport_gst", "narration", "narration_override", "godown", "extra", "party_ledger_override",
  "payment", "igst_tick",
]);

// The bill with the changes; transport typed on the screen grows the total
// by it and its GST (rounded again). Unchecks the bill.
export function applyChanges(ctx: Ctx, bill: Bill, changes: Record<string, any>): Bill {
  if (bill.posted) throw new DeskError("Already entered in Tally - cannot change.");
  const b: Bill = structuredClone(bill);
  const partyChanged = "party" in changes && (changes.party?.name !== b.party?.name || changes.party?.gstin !== b.party?.gstin);
  // transport only moves value from a goods sales ledger to the transport
  // ledger: the bill's total stays as in the Excel
  for (const [k, v] of Object.entries(changes)) if (EDITABLE.has(k)) (b as any)[k] = v;
  // Amrapali's GST tick: the tax moves between CGST + SGST and IGST; the party's state may change the place of supply
  if ("igst_tick" in changes || ("party" in changes && typeof b.igst_tick === "boolean")) setIgst(b, !!b.igst_tick, ctx.seller?.state || "Madhya Pradesh");
  if ("total" in changes) b.round_off = null;
  b.checked = false;
  return refresh(ctx, b, partyChanged && !b.match_manual, true);
}

// ── HSN ─────────────────────────────────────────────────────────────────────

export function creditHsnCheck(batch: Batch) {
  const h = batch.info?.hsn;
  if (!h) {
    return {
      ok: false,
      missing: true,
      rows: [] as any[],
      sales: {} as any,
      hsn: {} as any,
      diff: {} as any,
      problems: [] as string[],
      message:
        "This Excel's HSN sheet is not loaded, so the HSN for the GST return cannot be matched. Click 'Load HSN sheet' and choose the Excel that has it. Bills are entered in Tally only after the HSN matches.",
    };
  }
  const bills = batch.bills;
  const problems: string[] = [];
  const rows = h.rows.map((r: any) => ({ ...r }));
  const ht = hsn.totals(rows);
  const st = hsn.billTotals(bills);
  for (const [k, v] of Object.entries(batch.info?.skipped_totals ?? {})) (st as any)[k] = r2(((st as any)[k] ?? 0) + Number(v));
  const d = hsn.diffs(st, ht);
  let message = "";
  if (problems.length) message = "HSN for transport not chosen on: " + problems.slice(0, 8).join("; ") + (problems.length > 8 ? " ..." : "");
  else if (Object.keys(d).length)
    message = `Credit bills and the Excel's HSN sheet do not match (${hsn.explain(d, "bills", "HSN")}). Correct the bills from the hard copy, or load the corrected Excel ('Load HSN sheet'). Bills are entered in Tally only after the HSN matches.`;
  // Amrapali: the bills are CGST + SGST unless ticked; the return has IGST on some – tick 'IGST (outside state)' on those
  const dd = d as Record<string, number>;
  if (message && dd.igst && Math.abs((dd.igst ?? 0) + (dd.cgst ?? 0) + (dd.sgst ?? 0)) < 0.05 && bills.some((b) => typeof b.igst_tick === "boolean")) {
    const central = bills.filter((b) => b.extra?.tax_type === "Central" && !b.igst_tick).map((b) => b.bill_no);
    message += ` The difference is only IGST against CGST + SGST: tick 'IGST (outside state)' on the bills the return shows with IGST${central.length ? ` (Tax Type Central in the summary: ${central.slice(0, 10).join(", ")}${central.length > 10 ? " ..." : ""})` : ""}.`;
  }
  return { ok: !Object.keys(d).length && !problems.length, missing: false, rows, sales: st, hsn: ht, diff: d, problems, message };
}

export function cashHsnCheck(batch: Batch, kinds: Set<string> = new Set(["all"])) {
  const memos = batch.bills;
  const bad = memos.filter((m) => hsn.memoProblems(m).length);
  const rows = memos.flatMap((m) => hsn.memoRows(m, kinds));
  const st = hsn.billTotals(memos),
    ht = hsn.totals(rows);
  const message = bad.length
    ? `${bad.length} memo(s) without full HSN details: ` + bad.slice(0, 10).map((m) => m.bill_no || "?").join(", ") + (bad.length > 10 ? " ..." : "")
    : "";
  return { ok: !bad.length, rows, sales: st, hsn: ht, diff: hsn.diffs(st, ht, 0.01), bad: bad.length, message };
}

export function hsnWorking(credit: Batch[], cash: Batch[], rules: HsnRules = {}) {
  const cr = credit.map((b) => ({ batch: b, check: creditHsnCheck(b) }));
  const layout = credit.map((b) => b.info?.hsn).find(Boolean) ?? null;
  const kinds = new Set<string>(["b2b", "b2c"]);
  const ca = cash.map((b) => ({ batch: b, check: cashHsnCheck(b, kinds) }));
  // credit lines from a single (not split) HSN sheet are shared out B2B / B2C by the bills
  const creditRows = cr.flatMap((c) => splitByBills(c.check.rows, c.batch.bills));
  const rows = [...creditRows, ...ca.flatMap((c) => c.check.rows)];
  const merged = hsn.merge(rows);
  const ret = returnHsn(rows, rules);
  const sales: any = { taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  for (const c of [...cr, ...ca]) for (const k of hsn.HEADS) sales[k] += c.check.sales[k] ?? 0;
  for (const k of hsn.HEADS) sales[k] = r2(sales[k]);
  const ht = hsn.totals(merged);
  const d = hsn.diffs(sales, ht);
  // B2B / B2C each against its bills
  const tie: TieOut[] = KINDS.map((kind) => {
    const bills = [...credit, ...cash].flatMap((b) => b.bills).filter((b) => billKind(b) === kind);
    const bt: Record<string, number> = hsn.billTotals(bills);
    const ht2: Record<string, number> = hsn.totals(ret[kind]);
    return { kind, bills: bt, hsn: ht2 };
  });
  const tieDiff = Object.fromEntries(tie.map((t) => [t.kind, hsn.diffs(t.bills, t.hsn)]));
  const tieNotes = tie
    .filter((t) => Object.keys(tieDiff[t.kind]).length)
    .map((t) => `${t.kind.toUpperCase()}: ${hsn.explain(tieDiff[t.kind], "bills", "HSN")}} (bills with${t.kind === "b2b" ? "" : "out"} a GSTIN against the ${t.kind.toUpperCase()} HSN table). Check the GSTIN and HSN on those bills.`);
  return {
    credit: cr,
    cash: ca,
    rows: merged,
    ret,
    tie,
    tieNotes,
    sales,
    hsn: ht,
    diff: d,
    layout,
    ok: !Object.keys(d).length && cr.every((c) => c.check.ok) && ca.every((c) => c.check.ok),
  };
}

// HSN codes for the drop-downs: every credit file's HSN sheet, plus the ones
// typed on cash memos before
export function hsnList(ctx: Ctx) {
  const seen = new Set<string>();
  const out: { hsn: string; desc: string; uqc: string; rate: number }[] = [];
  for (const bt of ctx.index) {
    for (const r of bt.hsn_rows ?? []) {
      const k = [r.hsn, String(r.uqc ?? "").toUpperCase(), hsn.rateKey(r.rate)].join("|");
      if (r.hsn && !seen.has(k)) {
        seen.add(k);
        out.push({ hsn: r.hsn, desc: r.desc ?? "", uqc: r.uqc ?? "", rate: Number(r.rate) || 0 });
      }
    }
  }
  for (const [code, v] of Object.entries(ctx.memory.hsn ?? {})) {
    const k = [code, String(v?.uqc ?? "").toUpperCase(), hsn.rateKey(v?.rate)].join("|");
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ hsn: code, desc: v?.desc ?? "", uqc: v?.uqc ?? "", rate: Number(v?.rate) || 0 });
    }
  }
  out.sort((a, b) => (a.hsn < b.hsn ? -1 : a.hsn > b.hsn ? 1 : a.rate - b.rate));
  return out;
}

// The HSN most used at each GST rate: on cash memos so far, else the largest
// value in the credit Excel files
export function hsnSuggestions(ctx: Ctx): Record<string, { hsn: string; desc: string; uqc: string; rate: number; times: number }> {
  const used = new Map<string, number>(),
    value = new Map<string, number>(),
    info = new Map<string, any>();
  for (const bt of ctx.index) {
    for (const [k, n] of Object.entries(bt.hsn_used ?? {})) {
      used.set(k, (used.get(k) ?? 0) + n);
      if (!info.has(k)) info.set(k, bt.hsn_info?.[k] ?? {});
    }
    for (const r of bt.hsn_rows ?? []) {
      if (!r.hsn) continue;
      const k = [hsn.rateKey(r.rate), r.hsn, String(r.uqc ?? "")].join("|");
      value.set(k, (value.get(k) ?? 0) + (Number(r.taxable) || 0));
      if (!info.has(k)) info.set(k, r);
    }
  }
  const best = new Map<string, [number, number, string]>();
  for (const k of new Set([...used.keys(), ...value.keys()])) {
    const rk = k.split("|")[0];
    const score: [number, number, string] = [used.get(k) ?? 0, value.get(k) ?? 0, k];
    const cur = best.get(rk);
    if (!cur || score[0] > cur[0] || (score[0] === cur[0] && score[1] > cur[1])) best.set(rk, score);
  }
  const out: Record<string, any> = {};
  for (const [rk, [times, , k]] of best) {
    const [, code, uqc] = k.split("|");
    const r = info.get(k) ?? {};
    out[rk] = { hsn: code, desc: r.desc ?? "", uqc, rate: Number(rk), times };
  }
  return out;
}

// Pre-filled HSN rows for a memo without any: one per memo line, the HSN
// most used at its rate (not saved until a person acts)
export function suggestedHsnRows(ctx: Ctx, bill: Bill) {
  if (ctx.hsnByItem || bill.kind !== "cash" || (bill.hsn_rows ?? []).length) return null;
  const sug = hsnSuggestions(ctx);
  const rows = (bill.items ?? [])
    .filter((i) => i.amount)
    .map((i) => {
      const s = sug[hsn.rateKey(i.gst_rate)];
      return { hsn: s?.hsn ?? "", desc: s?.desc ?? i.name ?? "", uqc: s?.uqc ?? "", qty: Number(i.qty) || 0, rate: Number(i.gst_rate) || 0, taxable: r2(i.amount) };
    });
  return rows.length ? rows : null;
}

// ── files and months ────────────────────────────────────────────────────────

export function batchMonth(batch: Batch): string {
  const c = new Counter();
  for (const b of batch.bills) if (b.date) c.add(String(b.date).slice(0, 7));
  return c.size ? c.mostCommon(1)[0][0] : "";
}

export function summarize(batch: Batch): BatchSummary {
  const vt = (b: Bill) => String(b.post_result?.voucher_type ?? "").toLowerCase();
  const s: BatchSummary = {
    id: batch.id,
    kind: batch.kind,
    filename: batch.filename,
    created_at: batch.created_at,
    created_by: batch.created_by,
    month: batch.info?.month || batchMonth(batch),
    count: batch.bills.length,
    checked: batch.bills.filter((b) => b.checked && !b.posted).length,
    posted: batch.bills.filter((b) => b.posted).length,
    total: r2(batch.bills.reduce((a, b) => a + (Number(b.total) || 0), 0)),
    state: batch.info?.state,
    nos: batch.bills.map((b) => String(b.bill_no ?? "").toLowerCase()).filter(Boolean),
    posted_keys: batch.bills.filter((b) => b.post_result?.sales?.ok).map((b) => `${vt(b)}|${String(b.post_result?.voucher_number ?? b.bill_no).toLowerCase()}`),
  };
  if (batch.kind === "credit" && batch.info?.hsn) {
    s.hsn_rows = (batch.info.hsn.rows ?? []).map((r: any) => ({ hsn: r.hsn, desc: r.desc, uqc: r.uqc, rate: r.rate, taxable: r.taxable }));
  }
  if (batch.kind === "cash") {
    const used: Record<string, number> = {};
    const info: Record<string, { desc: string; uqc: string }> = {};
    for (const m of batch.bills) {
      for (const r of m.hsn_rows ?? []) {
        if (!String(r.hsn ?? "").trim()) continue;
        const k = [hsn.rateKey(r.rate), r.hsn, String(r.uqc ?? "")].join("|");
        used[k] = (used[k] ?? 0) + 1;
        info[k] ??= { desc: r.desc ?? "", uqc: r.uqc ?? "" };
      }
    }
    s.hsn_used = used;
    s.hsn_info = info;
  }
  return s;
}

export function months(index: BatchSummary[]): string[] {
  return [...new Set(index.map((b) => b.month).filter(Boolean))].sort().reverse();
}

// Files of one month (all when month is empty); a file without bills yet
// shows in every month
export function batchesOfMonth(index: BatchSummary[], month: string, kind?: string) {
  return index.filter((b) => (!kind || b.kind === kind) && (!month || b.month === month || !b.month));
}

// ── reading Tally ───────────────────────────────────────────────────────────

// Voucher types treated as sales: under Sales / Receipt, or named *sale* /
// *receipt* / *memo*; not 'Memorandum' or '... Order'
export function salesTypes(vtypes: { name: string; parent: string }[]): Set<string> {
  const parent = new Map(vtypes.map((v) => [v.name, v.parent]));
  const root = (n: string) => {
    const seen = new Set<string>();
    let cur = n;
    while (cur && !seen.has(cur) && parent.get(cur) && parent.get(cur) !== cur) {
      seen.add(cur);
      cur = parent.get(cur)!;
    }
    return (cur || "").toLowerCase().trim();
  };
  const out = new Set<string>();
  for (const v of vtypes) {
    const r = root(v.name),
      n = v.name.toLowerCase();
    if ((r.endsWith("sales") || r.endsWith("receipt") || n.includes("sale") || n.includes("receipt") || n.includes("memo")) && r !== "memorandum" && !n.includes("order")) out.add(n);
  }
  return out;
}

export function explainNoSales(info: any): string {
  const lines = [`No sales vouchers were found between ${dmy(info.from)} and ${dmy(info.to)}.`];
  if (info.problems?.length) lines.push("Tally gave these problems while reading: " + info.problems.slice(0, 3).join(" | "));
  const seen: Record<string, number> = info.seen_types ?? {};
  if (Object.keys(seen).length) {
    lines.push(
      "Vouchers Tally did send in that period: " +
        Object.entries(seen)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([k, n]) => `${k} (${n})`)
          .join(", ") +
        ". None of these types is treated as Sales. If one of them IS SG's sales voucher type, tell MVC its name."
    );
  } else if (!info.problems?.length) lines.push("Tally sent no vouchers at all for that period.");
  const ov: Record<string, any> = info.overview ?? {};
  if (Object.keys(ov).length) {
    lines.push(
      "Vouchers in Tally overall: " +
        Object.entries(ov)
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, 8)
          .map(([k, v]) => `${k} ${v.count} (${dmy(v.first)} to ${dmy(v.last)})`)
          .join(", ")
    );
  }
  lines.push("Next step: choose a period in which SG's sales are entered in Tally and press 'Read everything from Tally' again.");
  return lines.join("\n\n");
}

export function newGstFormat(ctx: Ctx): boolean {
  const ll = ctx.masters?.ledgers ?? [];
  return ll.length ? ll.some((l) => l.new_gst_format) : true;
}

export const REASON_MIN = 5;
