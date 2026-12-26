import { addHeads, type Heads, isNil, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";
import { monthLabel, type PeriodResult, type RowKey } from "@/lib/gst-read/working";
import { restOut, sumBooks, withBookAdds, type BaseSection, type BaseSource, type BookMonth, type Bridge2b, type CompareLine, type Comparison, type EarlierGroup, type EarlierItems, type WorkingState } from "@/lib/gstr9-working";

// How a figure on the Differences and Summary tabs comes up, step by step
// (docs/GSTR9.md): what it starts from, what is taken off or added, and the
// answer. Every step's figure is one already on the working, so the steps
// always add up to the figure clicked.

export interface WhyStep {
  key: string;
  label: string;
  // Added or taken off; null: a result (sub-total or the answer)
  sign: 1 | -1 | null;
  h: Heads | null;
  // What the step itself is made of
  parts?: { label: string; sign: 1 | -1; h: Heads }[];
  // Earlier years' entries behind the step
  groups?: EarlierGroup[];
  // Last year's GSTR-9 10 / 11 not found in the returns: with its tick
  rest?: boolean;
}
export interface Why {
  // The difference explained (its colour); null: not a difference
  diff: string | null;
  title: string;
  // false: tax only
  taxable: boolean;
  steps: WhyStep[];
  // The bills between the year's GSTR-2Bs and 8A
  bills2b?: Bridge2b;
  // Things worth knowing about the figure
  notes: string[];
}

// Taking off a figure that had reduced the returns adds it back: shown so
const plain = (s: WhyStep): WhyStep => (s.sign === -1 && s.h && !s.parts && (s.h.taxable < 0 || (s.h.taxable === 0 && totalTax(s.h) < 0)) ? { ...s, sign: 1, label: `${s.label} (they had reduced it)`, h: subHeads(ZERO, s.h) } : s);

const some = (h: Heads | null | undefined): h is Heads => !!h && !isNil(h, 0.01);

type Part = [RowKey, string, 1 | -1];
const G1: Part[] = [
  ["g1_b2b", "B2B sales", 1],
  ["g1_b2c", "B2C sales", 1],
  ["g1_exp", "Exports, SEZ and deemed exports", 1],
  ["g1_free", "Exempt, nil-rated and non-GST", 1],
  ["g1_amend", "Amendments (net change)", 1],
  ["g1_dn", "Debit notes", 1],
  ["g1_cn", "Credit notes", -1],
  ["g1_adv", "Advances (net)", 1],
  ["a_net", "GSTR-1A (net)", 1],
];
const ITC3B: Part[] = [
  ["itc_in", "ITC availed (4A, other than RCM)", 1],
  ["itc_rev", "ITC reversed (4B)", -1],
];
const REV_NET: Part[] = [
  ["itc_rev", "ITC reversed (4B)", 1],
  ["itc_recl", "ITC reclaimed, reversed earlier (4D(1))", -1],
];
const RETURN_PARTS: Record<string, Part[]> = { g1: G1, itc3b: ITC3B, revNet3b: REV_NET };

// What each comparison's difference is made of: the first line less the
// second, less earlier years' entries where the books are compared
const MADE: Record<string, { from: string; less: string; earlier?: boolean; taxOnly?: boolean }> = {
  g1_g3: { from: "g1", less: "g3" },
  g1_books: { from: "g1", less: "books", earlier: true },
  g3_books: { from: "g3", less: "books", earlier: true },
  itc3b_2b: { from: "itc3b", less: "itc2b" },
  itc3b_books: { from: "itc3b", less: "itcBooks" },
  rev_diff: { from: "rev3b", less: "revBooks" },
  rcm_diff: { from: "rcm3b", less: "rcmBooks" },
  rcmIn_diff: { from: "rcmIn3b", less: "rcmInBooks" },
  rcm_gap3b: { from: "rcm3b", less: "rcmIn3b", taxOnly: true },
  rcm_gapBooks: { from: "rcmBooks", less: "rcmInBooks", taxOnly: true },
};
export const canExplain = (key: string) => key in MADE || key === "g1" || key === "g3" || key === "books" || key === "itc3b" || key === "revNet3b" || key === "g1_prev_late" || key === "g1_prev_amend";

// Figures with GSTR-1 / 1A bills behind them, on the Differences and Summary tabs
const BILLED = new Set(["g1", "g3", "g1_g3", "g1_books", "g3_books", "o1", "o3b", "o3b1"]);
export const hasBills = (key: string) => BILLED.has(key);

const taxOnly = (h: Heads | null): Heads | null => (h ? { ...h, taxable: 0 } : null);

// index: the period clicked; null: the year
export function whyCompare(key: string, index: number | null, comparison: Comparison, periods: PeriodResult[], raw: WorkingState, items: EarlierItems | null): Why | null {
  const lines = new Map(comparison.lines.map((l) => [l.key, l]));
  const asked = lines.get(key);
  if (!asked || !canExplain(key)) return null;
  const answer = index === null ? asked.total : asked.values[index];
  if (!answer) return null;
  // The year's difference adds up only the periods where both sides are
  // known; books typed for the year are compared by the year's totals
  const byYear = index === null && asked.values.every((x) => x === null);
  const at = index !== null ? [index] : periods.map((_, i) => i).filter((i) => byYear || asked.values[i] !== null);
  const state = withBookAdds(raw);

  const of = (l: CompareLine | undefined): Heads | null => {
    if (!l) return null;
    if (byYear) return l.total;
    const known = at.map((i) => l.values[i]).filter((x): x is Heads => !!x);
    return known.length ? addHeads(...known) : null;
  };
  const partsOf = (k: string): WhyStep["parts"] => {
    const list = RETURN_PARTS[k];
    if (list) {
      const parts = list.map(([row, label, sign]) => ({ label, sign, h: addHeads(...at.map((i) => periods[i].rows[row])) })).filter((p) => some(p.h));
      return parts.length ? parts : undefined;
    }
    if (k === "books") {
      const b: BookMonth | undefined = state.booksMode === "yearly" ? state.booksYear : sumBooks(at.flatMap((i) => periods[i].months.map((m) => state.books[m])));
      const parts = [
        { label: "Sales as per the books", sign: 1 as const, h: b?.sales ?? { ...ZERO } },
        { label: "Credit notes less debit notes", sign: -1 as const, h: b?.notes ?? { ...ZERO } },
        { label: "Exempt, nil-rated and non-GST", sign: 1 as const, h: { ...ZERO, taxable: b?.exempt ?? 0 } },
      ].filter((p) => some(p.h));
      return parts.length ? parts : undefined;
    }
    return undefined;
  };
  const groups = (kind: EarlierGroup["kind"], kept = false) => (items?.groups ?? []).filter((g) => g.kind === kind && !!g.keep === kept && at.some((i) => periods[i].start === g.start));
  const noTaxable = comparison.taxable === false || comparison.title.startsWith("ITC");
  const why: Why = { diff: asked.difference ? key : null, title: asked.label, taxable: !noTaxable, steps: [], notes: [] };
  const add = (k: string, sign: 1 | -1) => {
    const l = lines.get(k);
    const h = of(l);
    why.steps.push({ key: k, label: l?.label ?? k, sign, h: MADE[key]?.taxOnly ? taxOnly(h) : h, parts: MADE[key]?.taxOnly ? undefined : partsOf(k) });
  };

  const made = MADE[key];
  if (!made) {
    // A line that is not a difference: what it adds up from
    if (key === "g1_prev_late" || key === "g1_prev_amend") {
      why.steps.push({ key, label: asked.label, sign: null, h: answer, groups: groups(key === "g1_prev_late" ? "late" : "amend") });
      return why;
    }
    // GSTR-3B has no bills of its own: GSTR-1 + 1A, and what it has besides
    if (key === "g3") {
      const g1 = lines.get("g1");
      if (at.every((i) => g1?.values[i])) {
        add("g1", 1);
        const other = subHeads(answer, of(g1) ?? ZERO);
        if (some(other)) why.steps.push(plain({ key: "g1_g3", label: "In GSTR-3B but not in GSTR-1 / 1A", sign: 1, h: other }));
      } else why.notes.push("GSTR-1 is not saved for every period of this figure, so it can't be set against it.");
      why.steps.push({ key: "answer", label: asked.label, sign: null, h: answer });
      return why;
    }
    const parts = partsOf(key);
    if (!parts) return null;
    for (const p of parts) why.steps.push({ key: p.label, label: p.label, sign: p.sign, h: p.h });
    why.steps.push({ key: "answer", label: asked.label, sign: null, h: answer });
    return why;
  }

  // Reversals are compared net of what was reclaimed, where any was
  add(made.from === "rev3b" && lines.has("revNet3b") ? "revNet3b" : made.from, 1);
  if (made.earlier) {
    const late = groups("late");
    const amend = groups("amend");
    if (late.length) why.steps.push(plain({ key: "late", label: "Earlier years' invoices declared for the first time in this year's GSTR-1", sign: -1, h: addHeads(...late.map((g) => g.h)), groups: late }));
    if (amend.length) why.steps.push(plain({ key: "amend", label: "Amendments related to earlier years", sign: -1, h: addHeads(...amend.map((g) => g.h)), groups: amend }));
    // Last year's 10 / 11 not found has no month: in the year's figure only
    const rest = restOut(items);
    const useRest = index === null && some(rest);
    if (useRest) why.steps.push(plain({ key: "rest", label: "Last year's supplies as per last year's GSTR-9 tables 10 less 11, not found in this year's GSTR-1", sign: -1, h: rest, rest: true }));
    else if (index !== null && some(rest)) why.notes.push(`Last year's GSTR-9 tables 10 / 11 also have taxable ${inr(rest.taxable)}, tax ${inr(totalTax(rest))}, not found in this year's GSTR-1: its month is not known, so it is taken out of the year's total and not of a month.`);
    if (useRest && Math.abs(rest.taxable) >= 100 && Math.abs(answer.taxable + rest.taxable) <= Math.min(10, Math.abs(rest.taxable) / 10))
      why.notes.push(`This year's books seem to have these supplies of last year (taxable ${inr(rest.taxable)}) already: without reducing them the taxable value agrees with the books. If so, untick them, or take them out of the books.`);
    if (index === null && items?.rest?.keep) why.notes.push(`Last year's GSTR-9 tables 10 / 11 of taxable ${inr(items.rest.h.taxable)} are not reduced here: unticked${items.rest.keep.by ? ` by ${items.rest.keep.by}` : ""}.`);
    if (late.length || amend.length || useRest) {
      const whole = why.steps[0].h ?? ZERO;
      why.steps.push({ key: "own", label: `${made.from === "g1" ? "GSTR-1" : "GSTR-3B"} sales of this year only`, sign: null, h: subHeads(whole, addHeads(useRest ? rest : ZERO, ...[...late, ...amend].map((g) => g.h))) });
    }
    for (const g of [...groups("late", true), ...groups("amend", true)]) why.notes.push(`Earlier years' entries of taxable ${inr(g.h.taxable)} (${g.kind === "late" ? "declared late" : "amended"}) are left in GSTR-1${g.keep?.by ? ` by ${g.keep.by}` : ""}: not taken out here.`);
    // The books may hold the entry already: they agree with it left in
    if (!byYear) {
      for (const i of at) {
        const d = asked.values[i];
        for (const g of items?.groups ?? []) {
          if (g.keep || g.start !== periods[i].start || !d || Math.abs(g.h.taxable) < 100) continue;
          if (Math.abs(d.taxable + g.h.taxable) <= 10)
            why.notes.push(`This year's books seem to hold the earlier years' entry of taxable ${inr(g.h.taxable)} already (${g.kind === "late" ? "declared late" : "amended"} in that month's GSTR-1): with it left in, the taxable value agrees with the books. If so, untick it so that it is left in GSTR-1, or take it out of the books.`);
        }
      }
    }
  }
  add(made.less, -1);
  if (made.from === "itc3b") {
    const back = at.filter((i) => some(periods[i].rows.itc_recl));
    if (back.length) why.notes.push(`${back.map((i) => `${monthLabel(periods[i].months[periods[i].months.length - 1])}'s GSTR-3B takes back ITC of ${inr(totalTax(periods[i].rows.itc_recl!))} reversed earlier (4D(1))`).join("; ")}: it is in 4A but not in that month's GSTR-2B or purchases.`);
  }
  why.steps.push({ key: "answer", label: "Difference", sign: null, h: answer });
  if (index === null && !byYear && at.length < periods.length) why.notes.push("Only the periods where both figures are known are added up.");
  return why;
}

// The same for a line of the GSTR 9 summary, from its own terms
export function whyBase(key: string, section: BaseSection, sources: BaseSource[], items: EarlierItems | null, bridge: Bridge2b | null = null): Why | null {
  const lines = new Map(section.lines.map((l) => [l.key, l]));
  const src = new Map(sources.map((s) => [s.id, s]));
  const asked = lines.get(key);
  if (!asked?.h) return null;
  const refOf = (ref: string) => {
    const l = ref.startsWith("line:") ? lines.get(ref.slice(5)) : undefined;
    return l ? { label: l.label.replace(/^(Less|Add|Add back|To compare): /, ""), h: l.h, terms: l.terms, key: l.key } : { label: src.get(ref)?.label ?? ref, h: src.get(ref)?.h ?? null, terms: [], key: ref };
  };
  const groupsOf = (k: string) => {
    const kind = k === "oPrevLate" || k === "late:earlier" ? "late" : k === "oPrevAmend" || k === "o1Amend" || k === "amend:earlier" ? "amend" : null;
    if (k === "oPrevFound") return items?.groups;
    return kind ? items?.groups.filter((g) => g.kind === kind && !g.keep) : undefined;
  };
  const steps: WhyStep[] = asked.terms.map((t) => {
    const r = refOf(t.ref);
    const parts = r.terms.length > 1 ? r.terms.map((x) => ({ ...refOf(x.ref), sign: x.sign })).filter((x) => some(x.h)).map((x) => ({ label: x.label, sign: x.sign, h: x.h! })) : undefined;
    return plain({ key: r.key, label: r.label, sign: t.sign, h: r.h, parts: parts?.length ? parts : undefined, groups: groupsOf(r.key), rest: r.key === "oPrev" || r.key === "oPrevRest" || r.key === "rest:earlier" || r.key === "rest:kept" });
  });
  // 8A comes from the portal's file or the 2Bs: shown from the 2B figure of
  // the Differences tab, line by line as on the summary
  if (key === "i8a" && lines.has("i2b")) steps.splice(0, steps.length, ...["i2b", "i2bPrev", "i2bNext", "i2bOther"].flatMap((k) => (lines.has(k) ? [{ key: k, label: refOf(`line:${k}`).label, sign: k === "i2bPrev" ? (-1 as const) : (1 as const), h: lines.get(k)!.h }] : [])));
  const about2b = !!bridge && ["i2bPrev", "i2bNext", "i8a", "i8d"].includes(key) && bridge.prev.length + bridge.next.length > 0;
  steps.push({ key: "answer", label: asked.difference ? "Difference" : asked.label, sign: null, h: asked.h });
  return { diff: asked.difference ? key : null, title: asked.label, taxable: section.taxable, steps, notes: about2b ? notes2b(bridge!, lines) : [], ...(about2b && { bills2b: key === "i2bPrev" ? { prev: bridge!.prev, next: [] } : key === "i2bNext" ? { prev: [], next: bridge!.next } : bridge! }) };
}

// What the bills not ticked on the Next year tab do to 8D
function notes2b(bridge: Bridge2b, lines: Map<string, { h: Heads | null }>): string[] {
  const open = (list: Bridge2b["prev"]) => list.filter((b) => !b.ticked);
  const tax = (list: Bridge2b["prev"]): Heads => ({ ...addHeads(...list.map((b) => b.h)), taxable: 0 });
  const heads = (h: Heads) => `IGST ${inr(h.igst)}, CGST ${inr(h.cgst)}, SGST ${inr(h.sgst)}${h.cess ? `, cess ${inr(h.cess)}` : ""}`;
  const prev = open(bridge.prev);
  const next = open(bridge.next);
  const notes: string[] = [];
  // 6A1 more than the bills ticked: from last year's table 13 or typed, so
  // it can already have these bills
  const a1 = lines.get("i6a1")?.h ?? ZERO;
  const byHand = some(subHeads({ ...a1, taxable: 0 }, tax(bridge.prev.filter((b) => b.ticked))));
  if (prev.length)
    notes.push(
      byHand
        ? `${prev.length} bill(s) of last year in this year's GSTR-2B are not ticked (${heads(tax(prev))}). 6A1 is not from the ticks here: see that it has them if their ITC was taken in this year's GSTR-3B.`
        : `${prev.length} bill(s) of last year in this year's GSTR-2B are not ticked (${heads(tax(prev))}). If their ITC was taken in this year's GSTR-3B, tick them on the Next year tab: they go to 6A1 and out of 6B. Until then 8D is less by this.`
    );
  if (next.length) notes.push(`${next.length} bill(s) of this year in next year's GSTR-2B are not ticked (${heads(tax(next))}). Tick on the Next year tab those claimed in next year's GSTR-3B (8C); the ITC of the rest goes in 8E or 8F. Until then 8D is more by this.`);
  const d = lines.get("i8d")?.h;
  if (d && !byHand && prev.length + next.length) notes.push(`With all of these ticked, 8D would be ${heads(subHeads(addHeads(d, tax(prev)), tax(next)))}.`);
  return notes;
}

export const inr = (n: number) => `${n < 0 ? "-" : ""}₹${Math.abs(round2(n)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// The figure in one sentence: "₹20,00,000 (GSTR-1) less ₹… = ₹…"
export function whySentence(why: Why): string {
  const amt = (h: Heads | null) => inr(h ? (why.taxable ? h.taxable : totalTax(h)) : 0);
  const signed = why.steps.filter((s) => s.sign !== null);
  const answer = why.steps[why.steps.length - 1];
  if (!signed.length) return "";
  const short = (s: WhyStep) => s.label.replace(/ \((in GSTR-1|3\.1|taxable value).*$/, "");
  return `${why.taxable ? "Taxable value" : "Tax"}: ${signed.map((s, i) => `${i === 0 ? (s.sign === -1 ? "less " : "") : s.sign === 1 ? "plus " : "less "}${short(s)} ${amt(s.h)}`).join(", ")} = ${amt(answer.h)}`;
}
