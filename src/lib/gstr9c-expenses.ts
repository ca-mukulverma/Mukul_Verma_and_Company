import { round2, totalTax } from "@/lib/gst-read/types";
import type { BooksResult, Mapping, TallyBooksFile } from "@/lib/gstr9-books";
import { EXPENSE_LABELS, type R9cInput, type R9cState, type R9cWorking, type Values9c } from "@/lib/gstr9c";

// Table 14 of GSTR-9C from the books (docs/GSTR9.md §9): the ITC of every
// voucher counted in the books, under the expense its ledgers are for. The
// total ITC is always that of 12A.

export interface ExpenseLedger {
  // Row of table 14
  code: string;
  ledger: string;
  value: number;
  itc: number;
  // Part of itc on ledgers blocked under 17(5): not eligible
  blocked: number;
}

export interface Expenses14 {
  rows: Record<string, Values9c>;
  labels: Record<string, string>;
  ledgers: ExpenseLedger[];
  // ITC of 12A that is in no voucher of Tally (additions, RCM ticked…): in 14P
  rest: number;
  blocked: number;
  // ITC reversed by journal: already taken off the row it was booked on
  reversed: number;
  // "tally": by ledger; "gstr9": the books have no ledgers, split by the
  // types of ITC in GSTR-9
  from: "tally" | "gstr9";
}

const NAMES: [string, RegExp][] = [
  ["14G", /royalt/i],
  ["14B", /freight|carriage|cartage|transport|lorry|\bgta\b|logistic/i],
  ["14D", /\bimport(s|ed)?\b|\bsez\b/i],
  ["14E", /\brent(al|als)?\b|insurance/i],
  ["14M", /repair|maintenance|\bamc\b/i],
  ["14C", /electricity|\bpower\b|\bfuel\b|diesel|petrol|\bcoal\b/i],
  ["14F", /\b(lost|stolen|destroyed|written off|gifts?|free samples?)\b/i],
  ["14H", /salar|\bwages\b|bonus|\bstaff\b|employee|manpower/i],
  ["14I", /conveyance|travel|\btaxi\b|\bcab\b/i],
  ["14J", /\bbank\b|swipe charges|\bpos charges/i],
  ["14K", /entertainment/i],
  ["14L", /stationer|printing|postage|courier/i],
];

const isUnder = (file: TallyBooksFile, group: string, head: RegExp, parent: Map<string, string>) => {
  let g = group;
  for (let i = 0; g && i < 15; i++) {
    if (head.test(g)) return true;
    g = parent.get(g.toLowerCase()) ?? "";
  }
  return false;
};

const PURCHASES = /^purchase accounts$/i;
const ASSETS = /^fixed assets$/i;
const EXPENSES = /^((direct|indirect) expenses|expenses \((direct|indirect)\))$/i;
const PURCHASE_ROLE = /^(purchase_goods|purchase_services|capital_goods|blocked)$/;
const NO_LEDGER = "No expense ledger in the entry";

export function expenses14Tally(sources: { file: TallyBooksFile; mapping: Mapping | null }[], result: Pick<BooksResult, "vouchers">, total: number): Expenses14 {
  const sums = new Map<string, ExpenseLedger>();
  let reversed = 0;
  const books = sources.map(({ file, mapping }) => {
    const parent = new Map(file.groups.map((g) => [g.name.toLowerCase(), g.parent]));
    const roles = new Map(Object.entries(mapping?.ledgers ?? {}).map(([k, v]) => [k.toLowerCase(), v.role as string]));
    const groups = new Map(file.ledgers.map((l) => [l.name.toLowerCase(), l.group]));
    const under = (name: string, head: RegExp) => isUnder(file, groups.get(name.toLowerCase()) ?? "", head, parent);
    const role = (name: string) => roles.get(name.toLowerCase()) ?? "ignore";
    const codes = new Map<string, string>();
    const work = (name: string): string => {
      if (role(name) === "capital_goods" || under(name, ASSETS)) return "14O";
      const named = NAMES.find(([, re]) => re.test(name))?.[0];
      // Goods bought for sale stay purchases whatever they are ("Purchase of
      // diesel"): only their freight and imports are apart
      const goods = under(name, PURCHASES) || (role(name) === "purchase_goods" && /purchase/i.test(name)) || role(name).startsWith("sales");
      if (goods) return named === "14B" || named === "14D" ? named : "14A";
      return named ?? (role(name) === "purchase_goods" ? "14A" : "14N");
    };
    return {
      file,
      role,
      expense: (name: string) => under(name, PURCHASES) || under(name, ASSETS) || under(name, EXPENSES),
      codeOf: (name: string) => {
        const code = codes.get(name) ?? work(name);
        codes.set(name, code);
        return code;
      },
    };
  });
  const add = (code: string, ledger: string, value: number, itc: number, blocked: boolean) => {
    const key = `${code}|${ledger.toLowerCase()}`;
    const was = sums.get(key) ?? { code, ledger, value: 0, itc: 0, blocked: 0 };
    sums.set(key, { ...was, value: round2(was.value + value), itc: round2(was.itc + itc), blocked: round2(was.blocked + (blocked ? itc : 0)) });
  };

  for (const v of result.vouchers) {
    const itc = round2((v.itc ? totalTax(v.itc) : 0) + (v.rcmIn ? totalTax(v.rcmIn) : 0));
    if (Math.abs(itc) < 0.01) continue;
    if (v.reversal) reversed = round2(reversed + totalTax(v.reversal));
    const b = books[v.src];
    const all = b.file.vouchers[v.idx].l;
    let lines = all.filter(([n]) => PURCHASE_ROLE.test(b.role(n)));
    if (!lines.length) lines = all.filter(([n]) => b.role(n) === "ignore" && b.expense(n));
    // A purchase return entered in the sales ledgers
    if (!lines.length && v.viaSales) lines = all.filter(([n]) => b.role(n).startsWith("sales"));
    // The lines on the voucher's own side (a discount or round-off on the
    // other side takes no ITC)
    const net = lines.reduce((s, [, a]) => s - a, 0);
    lines = lines.filter(([, a]) => -a * net > 0);
    const sum = lines.reduce((s, [, a]) => s - a, 0);
    if (!lines.length || Math.abs(sum) < 0.01) {
      add(v.itcType === "cg" ? "14O" : "14N", NO_LEDGER, 0, itc, false);
      continue;
    }
    let left = itc;
    lines.forEach(([name, amt], i) => {
      const part = i === lines.length - 1 ? left : round2((itc * -amt) / sum);
      left = round2(left - part);
      // ITC reversed against an expense is not more of the expense
      add(b.codeOf(name), name, -amt * itc > 0 ? -amt : 0, part, b.role(name) === "blocked");
    });
  }

  const ledgers = [...sums.values()].filter((x) => Math.abs(x.itc) >= 0.01 || Math.abs(x.value) >= 0.01).sort((a, b) => a.code.localeCompare(b.code) || Math.abs(b.itc) - Math.abs(a.itc));
  const rows: Record<string, Values9c> = {};
  let blocked = 0;
  for (const x of ledgers) {
    // Blocked ITC already reversed on its own ledger is not taken off again
    const no = Math.max(0, x.blocked);
    blocked = round2(blocked + no);
    const was = rows[x.code] ?? {};
    rows[x.code] = { value: round2((was.value ?? 0) + x.value), itc: round2((was.itc ?? 0) + x.itc), eligible: round2((was.eligible ?? 0) + x.itc - no) };
  }
  const rest = round2(total - ledgers.reduce((s, x) => s + x.itc, 0));
  const labels: Record<string, string> = {};
  if (Math.abs(rest) >= 0.01) {
    rows["14P"] = { itc: rest, eligible: rest };
    labels["14P"] = "Other ITC as per the books";
  }
  return { rows, labels, ledgers, rest: Math.abs(rest) >= 0.01 ? rest : 0, blocked, reversed, from: "tally" };
}

// Books typed or taken from the returns have no ledgers: the ITC of 12A by
// the types GSTR-9 has it in, the rest being purchases
export function expenses14Types(input: R9cInput, total: number): Expenses14 {
  const tax = (code: string) => {
    const v = input.values.get(code)?.value ?? {};
    return round2((v.integrated ?? 0) + (v.central ?? 0) + (v.state ?? 0) + (v.cess ?? 0));
  };
  const parts: [string, number][] = [
    ["14O", round2(tax("6B-CG") + tax("6E-CG"))],
    ["14D", tax("6E-IP")],
    ["14N", round2(tax("6B-IS") + tax("6F"))],
  ];
  const others = round2(parts.reduce((s, [, n]) => s + n, 0));
  const use = others <= total ? parts : [];
  const rows: Record<string, Values9c> = {};
  for (const [code, n] of [["14A", use.length ? round2(total - others) : total] as [string, number], ...use]) if (Math.abs(n) >= 0.01) rows[code] = { itc: n, eligible: n };
  return { rows, labels: {}, ledgers: [], rest: 0, blocked: 0, reversed: 0, from: "gstr9" };
}

export const total12A = (working: R9cWorking) => working.values.get("12A")?.value.amount ?? 0;

// Table 14 as filled, in place of what it had
export function fill14(r9c: R9cState, x: Pick<Expenses14, "rows" | "labels">): R9cState {
  const keep = <T,>(o: Record<string, T> | undefined) => Object.fromEntries(Object.entries(o ?? {}).filter(([code]) => !code.startsWith("14")));
  return { ...r9c, use14: true, rows: { ...keep(r9c.rows), ...x.rows }, labels: { ...keep(r9c.labels), ...x.labels } };
}

export const expenseLabel = (code: string) => EXPENSE_LABELS[code] ?? code;
