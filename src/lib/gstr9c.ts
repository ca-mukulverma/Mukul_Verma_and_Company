import { addHeads, round2, totalTax, ZERO, type Heads } from "@/lib/gst-read/types";
import { YEAR_KEY } from "@/lib/gstr9-detail";
import { fyLabel } from "@/lib/gstr9";
import { isTaxedKey, netOf, rateOf, type RateTable } from "@/lib/gstr9-rates";
import { keyLabel, sumBooks, withBookAdds, type BooksYear, type Check, type RowResult, type WorkingState, type WorkPeriod, type YearReturns } from "@/lib/gstr9-working";

// GSTR-9C (docs/GSTR9.md §9): the books of accounts reconciled with the
// GSTR-9 of this same working. Rows, labels and signs are those of the
// portal's offline tool v2.9 (FY 2025-26). The books side is filled from the
// books of the working, the GSTR-9 side from the GSTR-9 tables; what only
// staff can know (unbilled revenue, Schedule I, reasons…) is typed.
// Plain functions: the screen, the PDF and the Excel show the same figures.

export const COLS9C = ["amount", "taxable", "igst", "cgst", "sgst", "cess", "value", "itc", "eligible"] as const;
export type Col9c = (typeof COLS9C)[number];
export type Values9c = Partial<Record<Col9c, number>>;

export const COL9C_LABELS: Record<Col9c, string> = {
  amount: "Amount",
  taxable: "Taxable value",
  igst: "Integrated tax",
  cgst: "Central tax",
  sgst: "State / UT tax",
  cess: "Cess",
  value: "Value",
  itc: "Amount of total ITC",
  eligible: "Amount of eligible ITC availed",
};

export const REASON_TABLES = ["6", "8", "10", "13", "15"] as const;
export type ReasonTable = (typeof REASON_TABLES)[number];
// The portal's limits
export const REASONS_MAX = 10;
export const REASON_LENGTH = 1000;
export const EXTRA14_MAX = 8;
export const INCOME_MAX = 30;

export interface OtherIncome {
  label: string;
  amount: number;
}
export const incomeTotal = (r9c: R9cState | null | undefined) => round2((r9c?.income ?? []).reduce((s, x) => s + x.amount, 0));

// What is typed on the GSTR-9C tab (kept in the working's state)
export interface R9cState {
  // Figures typed or changed by staff, by row code
  rows?: Record<string, Values9c>;
  reasons?: Partial<Record<ReasonTable, string[]>>;
  // What an "any other expense" / "others" row is, by row code
  labels?: Record<string, string>;
  // "Name of the Act, if liable to audit under any Act"
  act?: string;
  // Table 14 (and 15) is optional for FY 2025-26, but the firm fills it for
  // every client: closed until clicked, which fills it from the books
  use14?: boolean;
  extra14?: number;
  // Other income of the profit & loss account that is not in GSTR-9: in 5A
  // and taken off again in 5O
  income?: OtherIncome[];
  // Reverse charge taken as the books' own where the books have no entries
  // of it (in their place, never on top). out: by row of table 9 (9B, 9D…);
  // in: the ITC on it, added to 12A
  rcm?: { out?: Record<string, Values9c> | null; in?: Values9c | null } | null;
  // Turnover of the whole firm in its audited accounts, all GSTINs together:
  // for the statement of the firm (lib/gstr9-firm.ts)
  audited?: number | null;
  // Marked final after GSTR-9; print: the figures and reasons as they were
  final?: { at: string; by: string; print: string } | null;
}

export type Kind9c = "auto" | "typed" | "linked" | "formula";
export interface Row9c {
  code: string;
  // The letter as on the portal
  mark: string;
  label: string;
  cols: Col9c[];
  // auto: filled, can be changed; linked: from GSTR-9, not changed here
  kind: Kind9c;
  hint?: string;
  // Has a "please specify" box
  specify?: boolean;
  // Only one column is asked in some rows of a wider table
  sign?: "+" | "-";
}
export interface Table9c {
  no: string;
  part?: string;
  title: string;
  note?: string;
  cols: Col9c[];
  rows: Row9c[];
  // The table its difference is explained in
  reasons?: { no: ReasonTable; title: string; row: string };
}

const AMT: Col9c[] = ["amount"];
const TV: Col9c[] = ["taxable", "igst", "cgst", "sgst", "cess"];
const TAX: Col9c[] = ["igst", "cgst", "sgst", "cess"];
const EXP: Col9c[] = ["value", "itc", "eligible"];
const OPERATOR = "Supplies on which e-commerce operator is required to pay tax as per section 9(5) (including amendments, if any) [E-commerce operator to report]";

const row = (code: string, mark: string, label: string, cols: Col9c[], kind: Kind9c, more: Partial<Row9c> = {}): Row9c => ({ code, mark, label, cols, kind, ...more });

const OPTIONAL5 = "Optional for FY 2025-26: may be put together in 5O instead";
const EXPENSES: [string, string][] = [
  ["A", "Purchases"],
  ["B", "Freight / Carriage"],
  ["C", "Power and Fuel"],
  ["D", "Imported goods (including received from SEZs)"],
  ["E", "Rent and Insurance"],
  ["F", "Goods lost, stolen, destroyed, written off or disposed of by way of gift or free samples"],
  ["G", "Royalties"],
  ["H", "Employees' cost (salaries, wages, bonus etc.)"],
  ["I", "Conveyance charges"],
  ["J", "Bank charges"],
  ["K", "Entertainment charges"],
  ["L", "Stationery expenses (including postage etc.)"],
  ["M", "Repair and Maintenance"],
  ["N", "Other miscellaneous expenses"],
  ["O", "Capital goods"],
];
export const EXPENSE_LABELS: Record<string, string> = Object.fromEntries([...EXPENSES.map(([m, l]) => [`14${m}`, l]), ["14P", "Any other expense 1"]]);
const extraCodes = (n: number) => Array.from({ length: Math.min(Math.max(n, 0), EXTRA14_MAX) }, (_, i) => `14Q${i + 1}`);

// The rates of tables 11 and Part V (no reverse charge rows there)
const SHORT_RATES: [string, string][] = [
  ["A", "5%"],
  ["A1", "6%"],
  ["B", "12%"],
  ["C", "18%"],
  ["D", "28%"],
  ["D1", "40%"],
  ["E", "3%"],
  ["F", "0.25%"],
  ["G", "0.10%"],
  ["G1", "Others%"],
];

// Whether anything is entered in table 14
export const has14 = (r9c: R9cState | null | undefined): boolean => Object.keys(r9c?.rows ?? {}).some((code) => code.startsWith("14"));

export const tables9c = (r9c: R9cState = {}): Table9c[] => [
  {
    no: "5",
    part: "Pt. II  Reconciliation of turnover declared in audited Annual Financial Statement with turnover declared in Annual Return (GSTR-9)",
    title: "Reconciliation of Gross Turnover",
    cols: AMT,
    reasons: { no: "6", title: "Reasons for Un-Reconciled difference in Annual Gross Turnover", row: "5R" },
    rows: [
      row("5A", "A", "Turnover (including exports) as per audited financial statements for the State / UT (for multi-GSTIN units under the same PAN, derived from the audited Annual Financial Statement)", AMT, "auto", { hint: "Books of this GSTIN: sales less credit notes, with exempt, nil and non-GST. The other income entered above is added" }),
      row("5B", "B", "Unbilled revenue at the beginning of Financial Year", AMT, "typed", { sign: "+", hint: OPTIONAL5 }),
      row("5C", "C", "Unadjusted advances at the end of the Financial Year", AMT, "auto", { sign: "+", hint: `Advances taxed without an invoice (GSTR-9 4F, already net of those adjusted). ${OPTIONAL5}` }),
      row("5D", "D", "Deemed Supply under Schedule I", AMT, "typed", { sign: "+", hint: OPTIONAL5 }),
      row("5E", "E", "Credit Notes issued after the end of the financial year but reflected in the annual return", AMT, "typed", { sign: "-", hint: OPTIONAL5 }),
      row("5F", "F", "Trade Discounts accounted for in the audited Annual Financial Statement but are not permissible under GST", AMT, "typed", { sign: "+", hint: OPTIONAL5 }),
      row("5G", "G", "Turnover from April 2017 to June 2017", AMT, "formula", { sign: "-", hint: "Only for FY 2017-18: nil" }),
      row("5H", "H", "Unbilled revenue at the end of Financial Year", AMT, "typed", { sign: "-", hint: OPTIONAL5 }),
      row("5I", "I", "Unadjusted Advances at the beginning of the Financial Year", AMT, "typed", { sign: "-", hint: OPTIONAL5 }),
      row("5J", "J", "Credit notes accounted for in the audited Annual Financial Statement but are not permissible under GST", AMT, "typed", { sign: "+", hint: OPTIONAL5 }),
      row("5K", "K", "Adjustments on account of supply of goods by SEZ units to DTA Units", AMT, "typed", { sign: "-", hint: OPTIONAL5 }),
      row("5L", "L", "Turnover for the period under composition scheme", AMT, "typed", { sign: "-", hint: OPTIONAL5 }),
      row("5M", "M", "Adjustments in turnover under section 15 and rules thereunder", AMT, "typed", { sign: "+", hint: `Can be negative. ${OPTIONAL5}` }),
      row("5N", "N", "Adjustments in turnover due to foreign exchange fluctuations", AMT, "typed", { sign: "+", hint: `Can be negative. ${OPTIONAL5}` }),
      row("5O", "O", "Adjustments in turnover due to reasons not listed above", AMT, "auto", { sign: "+", hint: "Can be negative. The other income entered above is taken off here" }),
      row("5P", "P", "Annual turnover after adjustments as above (A+B+C+D-E+F-G-H-I+J-K-L+M+N+O)", AMT, "formula"),
      row("5Q", "Q", "Turnover as declared in Annual Return (GSTR-9)", AMT, "linked", { hint: "GSTR-9: 5N + 10 - 11" }),
      row("5R", "R", "Un-Reconciled turnover (Q - P)", AMT, "formula"),
    ],
  },
  {
    no: "7",
    title: "Reconciliation of Taxable Turnover",
    cols: AMT,
    reasons: { no: "8", title: "Reasons for Un-Reconciled difference in taxable turnover", row: "7G" },
    rows: [
      row("7A", "A", "Annual turnover after adjustments (from 5P above)", AMT, "formula"),
      row("7B", "B", "Value of Exempted, Nil Rated, Non-GST supplies, No Supply turnover", AMT, "auto", { hint: "Exempt, nil and non-GST sales in the books" }),
      row("7C", "C", "Zero rated supplies without payment of tax", AMT, "auto", { hint: "Exports / SEZ without tax in the books by rate; not given there: GSTR-9 5A + 5B" }),
      row("7D", "D", "Supplies on which tax is to be paid by the recipient on reverse charge basis", AMT, "auto", { hint: "GSTR-9 5C" }),
      row("7D1", "D1", "Supplies on which tax is to be paid by e-commerce operators as per section 9(5) [Supplier to report]", AMT, "auto", { hint: "GSTR-9 5C1" }),
      row("7E", "E", "Taxable turnover as per adjustments above (A-B-C-D-D1)", AMT, "formula"),
      row("7F", "F", "Taxable turnover as per liability declared in Annual Return (GSTR-9)", AMT, "linked", { hint: "GSTR-9: 4N - 4G - 4G1 + 10 - 11" }),
      row("7G", "G", "Unreconciled taxable turnover (F-E)", AMT, "formula"),
    ],
  },
  {
    no: "9",
    part: "Pt. III  Reconciliation of tax paid",
    title: "Reconciliation of rate wise liability and amount payable thereon",
    cols: TV,
    reasons: { no: "10", title: "Reasons for un-reconciled payment of amount", row: "9R" },
    rows: [
      row("9A", "A", "5%", TV, "auto"),
      row("9B", "B", "5% (RC)", TV, "auto", { hint: "Reverse charge payable, from the books' RCM output, by the rate each period's tax works out to" }),
      row("9B1", "B1", "6%", TV, "auto"),
      row("9C", "C", "12%", TV, "auto"),
      row("9D", "D", "12% (RC)", TV, "auto"),
      row("9E", "E", "18%", TV, "auto"),
      row("9F", "F", "18% (RC)", TV, "auto"),
      row("9G", "G", "28%", TV, "auto"),
      row("9H", "H", "28% (RC)", TV, "auto"),
      row("9H1", "H1", "40%", TV, "auto"),
      row("9H2", "H2", "40% (RC)", TV, "auto"),
      row("9I", "I", "3%", TV, "auto"),
      row("9J", "J", "0.25%", TV, "auto"),
      row("9K", "K", "0.10%", TV, "auto"),
      row("9K1", "K1", "Others%", TV, "auto", { hint: "Rates not in this list (1%, 1.5%…) and tax that matches no rate" }),
      row("9K2", "K-2", OPERATOR, TV, "auto", { hint: "GSTR-9 4G1" }),
      row("9L", "L", "Interest", TAX, "auto", { hint: "Interest paid in GSTR-3B 6.1" }),
      row("9M", "M", "Late Fee", TAX, "auto", { hint: "Late fee paid in GSTR-3B 6.1" }),
      row("9N", "N", "Penalty", TAX, "typed"),
      row("9O", "O", "Others", TAX, "typed", { specify: true }),
      row("9P", "P", "Total amount to be paid as per tables above (A to O)", TAX, "formula"),
      row("9Q", "Q", "Total amount payable as declared in Annual Return (GSTR-9)", TAX, "auto", { hint: "GSTR-9 table 9 tax payable (4N), with table 14 (tax on 10 and 11), interest and late fee" }),
      row("9R", "R", "Un-reconciled payment of amount (Q-P)", TAX, "formula"),
    ],
  },
  {
    no: "11",
    title: "Additional amount payable but not paid (due to reasons specified under Tables 6, 8 and 10 above)",
    note: "Only what is still to be paid (by DRC-03, in cash or through ITC). Typed: it is a decision, not worked out.",
    cols: TV,
    rows: [
      ...SHORT_RATES.map(([m, l]) => row(`11${m}`, m, l, TV, "typed")),
      row("11G2", "G2", OPERATOR, TAX, "typed"),
      row("11H", "H", "Interest", TAX, "typed"),
      row("11I", "I", "Late Fee", TAX, "typed"),
      row("11J", "J", "Penalty", TAX, "typed"),
      row("11K", "K", "Others (please specify)", TAX, "typed", { specify: true }),
    ],
  },
  {
    no: "12",
    part: "Pt. IV  Reconciliation of Input Tax Credit (ITC)",
    title: "Reconciliation of Net Input Tax Credit (ITC)",
    cols: AMT,
    reasons: { no: "13", title: "Reasons for un-reconciled difference in ITC", row: "12F" },
    rows: [
      row("12A", "A", "ITC availed as per audited Annual Financial Statement for the State / UT (for multi-GSTIN units under the same PAN, derived from books of accounts)", AMT, "auto", { hint: "The books' ITC net of reversals, with the ITC on reverse charge" }),
      row("12B", "B", "ITC booked in earlier Financial Years claimed in current Financial Year", AMT, "typed", { sign: "+", hint: "GSTR-9 7J leaves out the earlier year's ITC (it is in 6A1), so a figure here comes back as a difference in 12F: explain it in table 13" }),
      row("12C", "C", "ITC booked in current Financial Year to be claimed in subsequent Financial Years", AMT, "auto", { sign: "-", hint: "GSTR-9 table 13, when the books of the year have that ITC" }),
      row("12D", "D", "ITC availed as per audited financial statements or books of account (A + B - C)", AMT, "formula"),
      row("12E", "E", "ITC claimed in Annual Return (GSTR-9)", AMT, "linked", { hint: "GSTR-9 7J" }),
      row("12F", "F", "Un-reconciled ITC (E-D)", AMT, "formula"),
    ],
  },
  ...(r9c.use14
    ? [
        {
          no: "14",
          title: "Reconciliation of ITC declared in Annual Return (GSTR-9) with ITC availed on expenses as per audited Annual Financial Statement or books of account",
          note: "The books' ITC by expense, taken from the books: change what is needed. Value is that of the entries that have ITC.",
          cols: EXP,
          reasons: { no: "15" as const, title: "Reasons for un-reconciled difference in ITC", row: "14T" },
          rows: [
            ...EXPENSES.map(([m, l]) => row(`14${m}`, m, l, EXP, "typed")),
            row("14P", "P", "Any other expense 1", EXP, "typed", { specify: true }),
            row("14Q", "Q", "Any other expense 2", EXP, "typed", { specify: true }),
            ...extraCodes(r9c.extra14 ?? 0).map((c, i) => row(c, `Q${i + 1}`, `Any other expense ${i + 3}`, EXP, "typed", { specify: true })),
            row("14R", "R", "Total amount of eligible ITC availed (A to Qn)", ["eligible"], "formula"),
            row("14S", "S", "ITC claimed in Annual Return (GSTR-9)", ["eligible"], "linked", { hint: "GSTR-9 7J" }),
            row("14T", "T", "Un-reconciled ITC (S-R)", ["eligible"], "formula"),
          ],
        } satisfies Table9c,
      ]
    : []),
  {
    no: "16",
    title: "Tax payable on un-reconciled difference in ITC (due to reasons specified in 13 and 15 above)",
    note: "Only ITC to be given back. Typed: it is a decision, not worked out.",
    cols: AMT,
    rows: [
      row("16A", "A", "Central Tax", AMT, "typed"),
      row("16B", "B", "State / UT Tax", AMT, "typed"),
      row("16C", "C", "Integrated Tax", AMT, "typed"),
      row("16D", "D", "Cess", AMT, "typed"),
      row("16E", "E", "Interest", AMT, "typed"),
      row("16F", "F", "Penalty", AMT, "typed"),
    ],
  },
  {
    no: "V",
    part: "Pt. V  Additional Liability due to non-reconciliation",
    title: "Additional liability due to non-reconciliation",
    note: "Filled from tables 11 and 16; change it where needed.",
    cols: TV,
    rows: [
      ...SHORT_RATES.map(([m, l]) => row(`V${m}`, m, l, TV, "auto")),
      row("VG2", "G2", OPERATOR, TAX, "auto"),
      row("VH", "H", "Input Tax Credit", TAX, "auto", { hint: "Table 16 A to D" }),
      row("VI", "I", "Interest", TAX, "auto", { hint: "Table 11 H. The interest of 16E has no tax head there: add it to the right head here" }),
      row("VJ", "J", "Late Fee", TAX, "auto"),
      row("VK", "K", "Penalty", TAX, "auto", { hint: "Table 11 J. The penalty of 16F has no tax head there: add it to the right head here" }),
      row("VL", "L", "Any other amount paid for supplies not included in Annual Return (GSTR-9)", TV, "typed"),
      row("VM", "M", "Erroneous refund to be paid back", TV, "typed"),
      row("VN", "N", "Outstanding demands to be settled", TV, "typed"),
      row("VO", "O", "Other (please specify)", TV, "auto", { specify: true }),
    ],
  },
];

// ── The figures ──

export interface R9cInput {
  fy: number;
  // GSTR-9 as worked out (gstr9Values)
  values: Map<string, RowResult>;
  year: YearReturns;
  // The books of the year, and by rate; state: with the automatic additions
  books: BooksYear;
  booksRates: RateTable | null;
  state: WorkingState;
  periods: WorkPeriod[];
}
export interface Result9c {
  auto: Values9c;
  value: Values9c;
  changed: Col9c[];
}
export interface R9cWorking {
  values: Map<string, Result9c>;
  // Periods whose RCM is of more than one rate, split 5% / 18% by the tax
  rcmMixed: string[];
  // … and those that fit no rate (put in Others%)
  rcmOdd: string[];
}

const RATE_ROW: Record<string, string> = { "5": "9A", "6": "9B1", "12": "9C", "18": "9E", "28": "9G", "40": "9H1", "3": "9I", "0.25": "9J", "0.1": "9K" };
const RCM_ROW: Record<string, string> = { "5": "9B", "12": "9D", "18": "9F", "28": "9H", "40": "9H2" };
// The reverse charge rows of table 9
export const RCM_ROWS: { code: string; rate: string }[] = Object.entries(RCM_ROW).map(([rate, code]) => ({ code, rate: `${rate}%` }));

const share = (h: Heads, part: number, taxable: number): Heads => ({ taxable: round2(taxable), igst: round2(h.igst * part), cgst: round2(h.cgst * part), sgst: round2(h.sgst * part), cess: 0 });

interface RcmRates {
  rows: Record<string, Heads>;
  mixed: string[];
  odd: string[];
}

// The books' reverse charge by rate, or what was entered in its place
function booksRcm(input: R9cInput): RcmRates {
  const typed = input.state.r9c?.rcm?.out;
  if (typed) {
    const rows = Object.fromEntries(RCM_ROWS.filter((r) => typed[r.code]).map(({ code }) => [code, toHeads(typed[code])]));
    return { rows, mixed: [], odd: [] };
  }
  const state = withBookAdds(input.state);
  return rcmByRate(
    state.booksMode === "yearly"
      ? [{ key: YEAR_KEY, h: state.booksYear?.rcmOut }]
      : input.periods.map((p) => ({ key: p.key, h: sumBooks(p.months.map((m) => state.books[m]))?.rcmOut })),
    input.periods
  );
}

const toHeads = (v: Values9c): Heads => ({ taxable: v.taxable ?? 0, igst: v.igst ?? 0, cgst: v.cgst ?? 0, sgst: v.sgst ?? 0, cess: v.cess ?? 0 });

// Reverse charge as per GSTR-3B, suggested for table 9 and 12A when the books
// have no entries of it. unplaced: tax that fits no rate, left to staff
export function rcmFrom3b(input: R9cInput): RcmRates & { total: Heads; unplaced: Heads | null; itc: Heads } {
  const { b3, rcmPeriods } = input.year;
  const list = rcmPeriods?.length ? rcmPeriods.map((p) => ({ key: p.start, h: p.h })) : [{ key: YEAR_KEY, h: b3.rcmInward }];
  const { rows, mixed, odd } = rcmByRate(list, input.periods);
  const { "9K1": unplaced, ...placed } = rows;
  return { rows: placed, mixed, odd, total: b3.rcmInward, unplaced: unplaced ?? null, itc: { ...addHeads(b3.importServices, b3.rcm), taxable: 0 } };
}

// Reverse charge by rate: each period at the rate its tax works
// out to; a mixed period is split between 5% and 18% (the usual two), which
// is only a working assumption and is said so
function rcmByRate(list: { key: string; h: Heads | undefined }[], periods: WorkPeriod[]): RcmRates {
  const rows: Record<string, Heads> = {};
  const mixed: string[] = [];
  const odd: string[] = [];
  const add = (code: string, h: Heads) => (rows[code] = addHeads(rows[code] ?? ZERO, h));
  for (const { key, h } of list) {
    if (!h) continue;
    const tax = round2(h.igst + h.cgst + h.sgst);
    if (Math.abs(h.taxable) < 0.5 && Math.abs(tax) < 0.5) continue;
    const code = RCM_ROW[rateOf(h.taxable, tax) ?? ""];
    if (code) {
      add(code, h);
      continue;
    }
    // taxable at 18% that gives this tax, the rest being at 5%
    const at18 = (tax - h.taxable * 0.05) / 0.13;
    if (h.taxable > 0 && at18 > 0 && at18 < h.taxable) {
      const part = (at18 * 0.18) / tax;
      const high = share(h, part, at18);
      add("9F", { ...high, cess: h.cess });
      add("9B", { taxable: round2(h.taxable - high.taxable), igst: round2(h.igst - high.igst), cgst: round2(h.cgst - high.cgst), sgst: round2(h.sgst - high.sgst), cess: 0 });
      mixed.push(keyLabel(key, periods));
    } else {
      add("9K1", h);
      odd.push(keyLabel(key, periods));
    }
  }
  return { rows, mixed, odd };
}

const headsOf = (h: Heads | undefined): Values9c => (h ? { taxable: h.taxable, igst: h.igst, cgst: h.cgst, sgst: h.sgst, cess: h.cess } : {});

// The GSTR-9 figures 9C is made against
export function r9Side(values: Map<string, RowResult>) {
  const n = (code: string, col: "taxable" | "integrated" | "central" | "state" | "cess") => values.get(code)?.value[col] ?? 0;
  const tax = (code: string) => round2(n(code, "integrated") + n(code, "central") + n(code, "state") + n(code, "cess"));
  return {
    turnover: n("TT", "taxable"),
    taxable: round2(n("4N", "taxable") - n("4G", "taxable") - n("4G1", "taxable") + n("10", "taxable") - n("11", "taxable")),
    itc: tax("7J"),
    nextItc: tax("13"),
    prevItc: tax("6A1"),
  };
}

const HEADS = ["igst", "cgst", "sgst", "cess"] as const;
const PAYABLE = { igst: ["9-IGST", "14A"], cgst: ["9-CGST", "14B"], sgst: ["9-SGST", "14C"], cess: ["9-CESS", "14D"] } as const;

function autoRows(input: R9cInput): { rows: Record<string, Values9c>; mixed: string[]; odd: string[] } {
  const { values, year, books, booksRates, state } = input;
  const g = (code: string) => values.get(code)?.value ?? {};
  const nine = r9Side(values);
  const has = books.months > 0;
  const income = incomeTotal(state.r9c);
  const rcmIn = state.r9c?.rcm?.in;
  const zero = booksRates?.zero ? netOf(booksRates.zero).taxable : null;
  const rows: Record<string, Values9c> = {
    "5A": { amount: round2((has ? books.total.sales.taxable - books.total.notes.taxable + books.total.exempt : 0) + income) },
    "5C": { amount: g("4F").taxable ?? 0 },
    "5O": { amount: income ? -income : 0 },
    "7B": { amount: has ? books.total.exempt : 0 },
    "7C": { amount: zero ?? round2((g("5A").taxable ?? 0) + (g("5B").taxable ?? 0)) },
    "7D": { amount: g("5C").taxable ?? 0 },
    "7D1": { amount: g("5C1").taxable ?? 0 },
  };
  // Table 9: the books by rate
  const nineRows: Record<string, Heads> = {};
  for (const [key, cell] of Object.entries(booksRates ?? {})) {
    if (!isTaxedKey(key) && key !== "odd") continue;
    const code = RATE_ROW[key] ?? "9K1";
    nineRows[code] = addHeads(nineRows[code] ?? ZERO, netOf(cell));
  }
  const rcm = booksRcm(input);
  for (const [code, h] of Object.entries(rcm.rows)) nineRows[code] = addHeads(nineRows[code] ?? ZERO, h);
  for (const [code, h] of Object.entries(nineRows)) rows[code] = headsOf(h);
  const op = g("4G1");
  rows["9K2"] = { taxable: op.taxable ?? 0, igst: op.integrated ?? 0, cgst: op.central ?? 0, sgst: op.state ?? 0, cess: op.cess ?? 0 };
  rows["9L"] = Object.fromEntries(HEADS.map((k) => [k, year.paid[k].interest]));
  rows["9M"] = Object.fromEntries(HEADS.map((k) => [k, year.paid[k].fee]));
  rows["9Q"] = Object.fromEntries(HEADS.map((k) => [k, round2((g(PAYABLE[k][0]).payable ?? 0) + (g(PAYABLE[k][1]).payable ?? 0) + year.paid[k].interest + year.paid[k].fee)]));
  // Table 12. Books taken from the returns have only the ITC claimed in the
  // year, unless next year's was added to them on the Next year tab
  rows["12A"] = { amount: has ? round2(totalTax(books.total.itc) + totalTax(rcmIn ? toHeads(rcmIn) : books.total.rcmIn)) : 0 };
  rows["12C"] = { amount: has && (state.booksSource?.kind !== "returns" || state.booksAdjust?.next) ? nine.nextItc : 0 };
  return { rows, mixed: rcm.mixed, odd: rcm.odd };
}

export function r9cWorking(input: R9cInput): R9cWorking {
  const r9c = input.state.r9c ?? {};
  const nine = r9Side(input.values);
  const { rows: auto, mixed, odd } = autoRows(input);
  const tables = tables9c(r9c);
  const byCode = new Map(tables.flatMap((t) => t.rows).map((r) => [r.code, r]));
  const out = new Map<string, Result9c>();
  const n = (code: string, col: Col9c = "amount"): number => get(code).value[col] ?? 0;
  const formula: Record<string, () => Values9c> = {
    "5G": () => ({ amount: 0 }),
    "5P": () => ({ amount: ["A", "B", "C", "D", "F", "J", "M", "N", "O"].reduce((s, x) => s + n(`5${x}`), 0) - ["E", "G", "H", "I", "K", "L"].reduce((s, x) => s + n(`5${x}`), 0) }),
    "5Q": () => ({ amount: nine.turnover }),
    "5R": () => ({ amount: n("5Q") - n("5P") }),
    "7A": () => ({ amount: n("5P") }),
    "7E": () => ({ amount: n("7A") - n("7B") - n("7C") - n("7D") - n("7D1") }),
    "7F": () => ({ amount: nine.taxable }),
    "7G": () => ({ amount: n("7F") - n("7E") }),
    "9P": () => {
      const rows = tables.find((t) => t.no === "9")!.rows.filter((r) => !["9P", "9Q", "9R"].includes(r.code));
      return Object.fromEntries(HEADS.map((k) => [k, rows.reduce((s, r) => s + n(r.code, k), 0)]));
    },
    "9R": () => Object.fromEntries(HEADS.map((k) => [k, n("9Q", k) - n("9P", k)])),
    "12D": () => ({ amount: n("12A") + n("12B") - n("12C") }),
    "12E": () => ({ amount: nine.itc }),
    "12F": () => ({ amount: n("12E") - n("12D") }),
    "14R": () => ({ eligible: tables.find((t) => t.no === "14")!.rows.filter((r) => !["14R", "14S", "14T"].includes(r.code)).reduce((s, r) => s + n(r.code, "eligible"), 0) }),
    "14S": () => ({ eligible: nine.itc }),
    "14T": () => ({ eligible: n("14S", "eligible") - n("14R", "eligible") }),
    VH: () => ({ igst: n("16C"), cgst: n("16A"), sgst: n("16B"), cess: n("16D") }),
    ...Object.fromEntries(
      [...SHORT_RATES.map(([m]) => [m, m]), ["G2", "G2"], ["I", "H"], ["J", "I"], ["K", "J"], ["O", "K"]].map(([to, from]) => [`V${to}`, () => ({ ...get(`11${from}`).value })])
    ),
  };
  const get = (code: string): Result9c => {
    const done = out.get(code);
    if (done) return done;
    const r = byCode.get(code);
    if (!r) return { auto: {}, value: {}, changed: [] };
    const from = formula[code]?.() ?? auto[code] ?? {};
    const typed = r.kind === "auto" || r.kind === "typed" ? r9c.rows?.[code] ?? {} : {};
    const res: Result9c = { auto: {}, value: {}, changed: [] };
    for (const c of r.cols) {
      const a = round2(from[c] ?? 0);
      const t = typed[c];
      res.auto[c] = a;
      res.value[c] = t != null && Number.isFinite(t) ? round2(t) : a;
      if (res.value[c] !== a) res.changed.push(c);
    }
    out.set(code, res);
    return res;
  };
  for (const code of byCode.keys()) get(code);
  return { values: out, rcmMixed: mixed, rcmOdd: odd };
}

// ── Reasons ──

// A reason as the portal accepts it: one line, up to 1000 characters, and
// only letters, figures and the usual punctuation (no ₹, %, quotes or *)
export function cleanReason(text: string): string {
  return text
    .replace(/₹\s?/g, "Rs. ")
    .replace(/\s*%/g, " percent")
    .replace(/[–—−]/g, "-")
    .replace(/[‘’`"“”]/g, "'")
    .replace(/\s*\*\s*/g, " x ")
    .replace(/×/g, "x")
    .replace(/#/g, "No. ")
    .replace(/[!{|}~$]/g, " ")
    .replace(/[^a-zA-Z0-9(),'.+-_&/ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, REASON_LENGTH)
    .trim();
}

export const reasonsOf = (r9c: R9cState | null | undefined, no: ReasonTable): string[] => (r9c?.reasons?.[no] ?? []).map((x) => x.trim()).filter(Boolean);

// A difference that has to be explained: ₹1 or more, by head
export function openDifference(values: Map<string, Result9c>, code: string): boolean {
  return Object.values(values.get(code)?.value ?? {}).some((n) => Math.abs(n ?? 0) >= 1);
}

const rs = (n: number) => `Rs. ${round2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Reasons the working itself can give: facts found in it and the comments
// staff wrote on the GSTR 9 summary. Staff keep, change or remove them
export function suggestReasons(no: ReasonTable, input: R9cInput, working: R9cWorking): string[] {
  const { values, state, fy } = input;
  const notes = state.baseNotes ?? {};
  const nine = r9Side(values);
  const taxable = (code: string) => values.get(code)?.value.taxable ?? 0;
  const v = (code: string, col: Col9c = "amount") => working.values.get(code)?.value[col] ?? 0;
  const next = fyLabel(fy + 1);
  const out: (string | null | undefined | false)[] = [];
  const small = (n: number) => Math.abs(n) >= 1 && Math.abs(n) <= 10 && "Rounding off difference";
  const nextYear = () => [
    Math.abs(taxable("10")) >= 1 && `Supplies of FY ${fyLabel(fy)} declared in the returns of FY ${next} up to the specified period, taxable value ${rs(taxable("10"))}, reported in table 10 of GSTR-9`,
    Math.abs(taxable("11")) >= 1 && `Supplies of FY ${fyLabel(fy)} reduced through amendments or credit notes in the returns of FY ${next} up to the specified period, taxable value ${rs(taxable("11"))}, reported in table 11 of GSTR-9`,
  ];
  if (no === "6" || no === "8") {
    const d = v(no === "6" ? "5R" : "7G");
    out.push(small(d));
    if (!small(d)) out.push(...nextYear(), notes.o9Diff, notes.oDiff);
  } else if (no === "10") {
    const d = HEADS.map((k) => v("9R", k));
    const allSmall = d.every((n) => Math.abs(n) <= 10);
    out.push(allSmall && d.some((n) => Math.abs(n) >= 1) && "Rounding off difference in tax");
    if (!allSmall) out.push(...nextYear(), notes.o9Diff, notes.oDiff);
  } else if (no === "13") {
    const d = v("12F");
    out.push(small(d));
    if (!small(d)) {
      if (Math.abs(v("12B")) >= 1) out.push(`ITC of earlier financial years claimed in the current year ${rs(v("12B"))} is shown in 12B but is reported in table 6A1 of GSTR-9 and is not part of table 7J`);
      else if (Math.abs(nine.prevItc) >= 1 && Math.abs(d + nine.prevItc) <= 10) out.push(`ITC of earlier financial years ${rs(nine.prevItc)} claimed in the current year is in the books but is reported in table 6A1 of GSTR-9 and is not part of table 7J`);
      out.push(notes.iDiff, notes.i6bDiff);
      // With the ITC on reverse charge entered here, the books' own gap is gone
      if (!state.r9c?.rcm?.in) out.push(notes.rDiff, notes.riDiff);
    }
  } else {
    const d = v("14T", "eligible");
    out.push(small(d));
    if (!small(d)) {
      if (Math.abs(v("12C")) >= 1) out.push(`ITC booked in FY ${fyLabel(fy)} and claimed in the returns of FY ${next} ${rs(v("12C"))} is in the ITC on expenses in table 14 but is not part of table 7J`);
      if (Math.abs(v("12B")) >= 1) out.push(`ITC of earlier financial years claimed in the current year ${rs(v("12B"))} is reported in table 6A1 of GSTR-9 and is not part of table 7J`);
      // The gap of table 12 is in table 14 too
      if (Math.abs(v("12F")) >= 1) out.push(...reasonsOf(state.r9c, "13"), notes.iDiff, notes.i6bDiff);
    }
  }
  return [...new Set(out.filter((x): x is string => !!x).map(cleanReason).filter(Boolean))].slice(0, REASONS_MAX);
}

// ── Final ──

// A short print of every figure and reason: when it is not the one kept with
// the final mark, something changed after it (in GSTR-9, the books or here)
export function r9cPrint(working: R9cWorking, r9c: R9cState | null | undefined): string {
  const text = JSON.stringify([
    [...working.values].map(([code, r]) => [code, Object.entries(r.value).filter(([, n]) => n).sort(([a], [b]) => a.localeCompare(b))]),
    REASON_TABLES.map((no) => reasonsOf(r9c, no)),
    Object.entries(r9c?.labels ?? {}).sort(([a], [b]) => a.localeCompare(b)),
    r9c?.act ?? "",
    ...(r9c?.income?.length ? [r9c.income.map((x) => [x.label, x.amount])] : []),
  ]);
  // Two FNV-1a runs: enough to notice a change, not a secret
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193) >>> 0;
    b = Math.imul(b ^ text.charCodeAt(text.length - 1 - i), 0x01000193) >>> 0;
  }
  return `${a.toString(16)}${b.toString(16)}`;
}

// open: not marked; changed: marked, but something changed since (or GSTR-9
// was opened again): it is to be marked final once more
export function r9cFinal(state: WorkingState, working: R9cWorking): "open" | "changed" | "final" {
  const f = state.r9c?.final;
  if (!f) return "open";
  return state.final && f.print === r9cPrint(working, state.r9c) ? "final" : "changed";
}

// ── Checks ──

export function r9cChecks(input: R9cInput, working: R9cWorking): Check[] {
  const { state, books, booksRates } = input;
  const r9c = state.r9c ?? {};
  const checks: Check[] = [];
  const v = (code: string, col: Col9c = "amount") => working.values.get(code)?.value[col] ?? 0;
  const g = (code: string) => input.values.get(code)?.value ?? {};
  const error = (text: string) => checks.push({ level: "error", text });
  const warn = (text: string) => checks.push({ level: "warn", text });
  const typed = (code: string, col: Col9c) => r9c.rows?.[code]?.[col] != null;

  if (!books.months) error("The books are not in yet (step 4): the turnover (5A), tax by rate (9) and ITC (12A) come from them");
  else if (!booksRates) error("The books are not given by rate (step 3): table 9 A to K1 is empty");
  else {
    const byRate = addHeads(...Object.values(booksRates).map(netOf));
    const net = round2(totalTax(books.total.sales) - totalTax(books.total.notes));
    const gap = round2(totalTax(byRate) - net);
    if (Math.abs(gap) > 10) warn(`Tax in the books by rate is ${rs(Math.abs(gap))} ${gap > 0 ? "more" : "less"} than the books' total: table 9 has the figure by rate`);
  }
  if (!v("5A") && books.months) error("5A (turnover as per the audited financial statements) is nil");
  if (!v("12A") && Math.abs(v("12E")) >= 1 && books.months) error("12A (ITC as per the books) is nil while GSTR-9 has ITC");

  // What the portal's tool refuses
  const tables = tables9c(r9c);
  for (const t of tables) {
    for (const r of t.rows) {
      if (r.kind === "typed" && r.sign === "-" && v(r.code) < 0) error(`${r.code} can't be negative: it is already taken off`);
      if (["9", "11", "V"].includes(t.no) && r.cols.includes("taxable") && !["VL", "VM", "VN", "VO"].includes(r.code) && Math.abs(v(r.code, "taxable")) < 0.01 && HEADS.some((k) => Math.abs(v(r.code, k)) >= 0.01)) {
        error(`${t.no === "V" ? "Part V" : `Table ${t.no}`} ${r.mark} (${r.label}): tax without a taxable value. The portal asks for both`);
      }
      if (r.specify && r.cols.some((c) => Math.abs(v(r.code, c)) >= 0.01) && !r9c.labels?.[r.code]?.trim()) warn(`${t.no === "V" ? "Part V" : `Table ${t.no}`} ${r.mark}: write what it is`);
    }
    if (t.no === "14" && !has14(r9c)) continue;
    if (t.no === "14") {
      const rows = t.rows.filter((r) => r.kind === "typed");
      const gap = round2(rows.reduce((s, r) => s + v(r.code, "itc"), 0) - v("12A"));
      if (Math.abs(gap) >= 1) warn(`Total ITC in table 14 is ${rs(Math.abs(gap))} ${gap > 0 ? "more" : "less"} than the books' ITC in 12A: take it from the books again, or correct it`);
      const bare = rows.filter((r) => Math.abs(v(r.code, "itc")) >= 1 && Math.abs(v(r.code, "value")) < 0.01);
      if (bare.length) warn(`Table 14 ${bare.map((r) => r.mark).join(", ")}: ITC without the value of the expense`);
    }
    if (t.reasons && openDifference(working.values, t.reasons.row) && !reasonsOf(r9c, t.reasons.no).length) {
      error(`Table ${t.reasons.no}: no reason given for the difference in ${t.reasons.row}`);
    }
  }

  if ((!r9c.use14 || !has14(r9c)) && (Math.abs(v("12A")) >= 1 || Math.abs(v("12E")) >= 1)) error("Table 14 (ITC by expense) is not filled: click it below table 12 to take the ITC from the books");

  // To look at
  const income = r9c.income ?? [];
  if (income.some((x) => Math.abs(x.amount) >= 0.01 && !x.label.trim())) warn("Other income above table 5: write what each amount is");
  if (incomeTotal(r9c)) {
    if (typed("5A", "amount")) warn(`5A is typed over: see that it has the other income of ${rs(incomeTotal(r9c))} in it, as 5O takes it off`);
    if (typed("5O", "amount")) warn(`5O is typed over: see that it takes off the other income of ${rs(incomeTotal(r9c))}`);
  }
  if (r9c.rcm?.in && typed("12A", "amount")) warn("12A is typed over: the ITC on reverse charge ticked above it is not added to it. Clear 12A to add it");
  if (books.months) {
    const ret = rcmFrom3b(input);
    if (!r9c.rcm?.out && Math.abs(totalTax(ret.total)) >= 1 && Math.abs(totalTax(books.total.rcmOut)) < 1 && !RCM_ROWS.some((r) => TV.some((k) => typed(r.code, k)))) {
      warn(`GSTR-3B has reverse charge tax of ${rs(totalTax(ret.total))} and the books have none: enter it by rate above table 9`);
    }
    if (!r9c.rcm?.in && Math.abs(totalTax(ret.itc)) >= 1 && Math.abs(totalTax(books.total.rcmIn)) < 1 && !typed("12A", "amount")) {
      warn(`GSTR-3B has ITC on reverse charge of ${rs(totalTax(ret.itc))} and the books show none apart: tick it above table 12, unless the books' ITC has it already`);
    }
  }
  if (working.rcmMixed.length && !["9B", "9F"].some((c) => TV.some((k) => typed(c, k)))) {
    warn(`Reverse charge (${working.rcmMixed.join(", ")}) is of more than one rate: it is split between 5% and 18% so that the tax agrees. Check 9B and 9F with the vouchers`);
  }
  if (working.rcmOdd.length && !TV.some((k) => typed("9K1", k))) warn(`Reverse charge (${working.rcmOdd.join(", ")}) matches no rate: it is in Others% (9K1). Move it to its rate`);
  const noHead = [
    ["9-PEN", "penalty"],
    ["9-OTH", "other amount"],
  ].filter(([c]) => Math.abs(g(c).payable ?? 0) >= 1);
  if (Math.abs(g("14E").payable ?? 0) >= 1) noHead.push(["14E", "interest"]);
  const paid = (f: "interest" | "fee") => HEADS.reduce((s, k) => s + input.year.paid[k][f], 0);
  if (Math.abs((g("9-INT").payable ?? 0) - paid("interest")) >= 1) noHead.push(["9-INT", "interest as changed"]);
  if (Math.abs((g("9-FEE").payable ?? 0) - paid("fee")) >= 1) noHead.push(["9-FEE", "late fee as changed"]);
  if (noHead.length && !TAX.some((k) => typed("9Q", k))) warn(`GSTR-9 ${noHead.map(([c, l]) => `${c} (${l})`).join(", ")} has no tax head, so it is not in table 9: put it by head in L to O and in Q`);
  const short = HEADS.filter((k) => v("9R", k) <= -1);
  if (short.length && !tables.find((t) => t.no === "11")!.rows.some((r) => r.cols.some((c) => Math.abs(v(r.code, c)) >= 0.01))) {
    warn(`Tax declared in GSTR-9 is short of the books (9R) by ${short.map((k) => `${COL9C_LABELS[k]} ${rs(-v("9R", k))}`).join(", ")}: put it in table 11 if it is payable, else the reason in table 10 must cover it`);
  }
  if (v("12F") >= 1 && !["A", "B", "C", "D"].some((x) => v(`16${x}`))) warn(`ITC claimed in GSTR-9 is ${rs(v("12F"))} more than the books (12F): put it in table 16 if it is to be given back, else the reason in table 13 must cover it`);
  if (v("16E") && !TAX.some((k) => typed("VI", k))) warn("Interest in 16E has no tax head: add it to Part V I under its head");
  if (v("16F") && !TAX.some((k) => typed("VK", k))) warn("Penalty in 16F has no tax head: add it to Part V K under its head");
  if (!checks.length) checks.push({ level: "ok", text: "Every difference has its reason; nothing the portal would refuse was found" });
  return checks;
}
