import { addHeads, addPayments, Gstr2bRead, Gstr3bRead, Heads, isNil, Payment3b, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";
import { buildPeriod, DocRead, monthLabel, PeriodResult, RowKey, sumRows } from "@/lib/gst-read/working";
import { bookRatesOf, claimedTotal, gstr1Rates, YEAR_KEY, type BookRates, type Hsn17Line, type JobDetail } from "@/lib/gstr9-detail";
import { addRateTables, RateTable, rateTableTotal, ROUND_OFF } from "@/lib/gstr9-rates";

// The GSTR-9 working (docs/GSTR9.md §7–§8): month-wise returns vs books, and
// GSTR-9 tables 4–16 in the portal's layout. Everything that can come from
// the returns is filled from them; the rest is typed. Plain functions: the
// same result is shown on screen and written to the Excel.

// ── Periods of an outside party (no compliance items): a quarter when its
// GSTR-3B is a quarterly one, else a month (as lib/gst-working.ts does for
// periods without items) ──

const pad = (n: number) => String(n).padStart(2, "0");
function addMonth(month: string, n: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
}

export function buildPartyPeriods(docs: DocRead[], first: string, last: string): PeriodResult[] {
  const periods: PeriodResult[] = [];
  for (let m = first; m <= last; ) {
    const quarterStart = ["04", "07", "10", "01"].includes(m.slice(5, 7));
    const end = addMonth(m, 2);
    const quarterly = quarterStart && end <= last && docs.some((d) => d.read.form === "GSTR3B" && d.read.quarterly && d.read.month === end);
    const months = quarterly ? [m, addMonth(m, 1), end] : [m];
    periods.push(buildPeriod({ start: m, months, quarterly, docs: docs.filter((d) => months.includes(d.read.month)), gstr1: null, gstr3b: null }));
    m = addMonth(m, months.length);
  }
  return periods;
}

// ── What staff type ──

// One month of the books (BOOKS - SALES / CDNR / ITC of the firm's working)
export interface BookMonth {
  // Taxable sales with their tax, before credit notes
  sales?: Heads;
  // Credit notes less debit notes
  notes?: Heads;
  // Exempt, nil-rated and non-GST sales (value only)
  exempt?: number;
  // ITC booked other than RCM
  itc?: Heads;
  // RCM: tax paid on reverse charge
  rcm?: Heads;
  // ITC reversed in the books by journal (a credit to an input tax ledger
  // other than a purchase return); already taken off itc, shown to match
  // GSTR-3B 4B and GSTR-9 table 7 / 12
  itcReversed?: Heads;
}

export const COLS = ["taxable", "central", "state", "integrated", "cess", "payable", "cash", "itc", "itcCentral", "itcState", "itcIntegrated", "itcCess", "paid", "interest", "penalty", "fee"] as const;
export type Col = (typeof COLS)[number];
export type Values = Partial<Record<Col, number>>;

// A difference found (books vs returns, invoice by invoice) and what staff
// made of it
export interface IssueNote {
  done?: boolean;
  reason?: string;
  note?: string;
  // The user it is given to
  to?: string;
}

export interface WorkingState {
  books: Record<string, BookMonth>;
  // A table cell typed or changed by staff, by row code
  overrides: Record<string, Values>;
  // A note against a row
  notes: Record<string, string>;
  // Books typed month by month (default) or once for the year
  booksMode?: "monthly" | "yearly";
  booksYear?: BookMonth;
  // Books by rate, by month (or "year"): the same as GSTR-1, or typed
  bookRates?: Record<string, BookRates>;
  // Where the books came from: typed, or filled from Tally
  booksSource?: { kind: "tally"; at: string; by: string; companies: string[] } | null;
  // Table 17 as corrected by staff (left out: GSTR-1's HSN summary)
  hsn?: Hsn17Line[] | null;
  // 2B documents ticked as claimed: of the year in next year's 3B (8C / 13),
  // of earlier years in this year's 3B (6A1); purchaseKey of each
  claimed?: { next?: string[]; prev?: string[] };
  // Differences found invoice by invoice, by their key
  issues?: Record<string, IssueNote>;
  // Tally vouchers staff decided on (key: company source id | voucher id):
  // taken or left out, and CGST / SGST / IGST corrections accepted
  review?: Record<string, VoucherReview>;
  // GSTR-9 PDFs read: the portal's system-computed one of this year, and the
  // previous year's filed one (its tables 10–13 come into this year)
  portal?: { system?: PortalRead | null; prev?: PortalRead | null };
  // The portal's Table 8A file read: 8A is taken from it
  table8a?: Table8aSaved | null;
  // The rate GSTR-1A's figures (read from its PDF, not by rate) go to
  oneARate?: string | null;
  // Everything other than HSN finalised (then HSN is checked by Claude)
  final?: { at: string; by: string } | null;
  // HSN from the stock items sold in the books (filled from Tally)
  booksHsn?: { hsn: string; rate: string; taxable: number; qty: number }[] | null;
  // Claude's HSN (table 17) answer brought in
  hsnClaude?: { at: string; by: string; notes?: string } | null;
  // Claude's review of the whole working: the points to act on
  claudeReview?: { at: string; by: string; summary?: string; points: ReviewPoint[] } | null;
}

export interface VoucherReview {
  // "leave": not for GST (set-off, tax payment, wrong ledger); "include":
  // taken as the ledgers say; "sales" / "note": taken as that
  treat?: "leave" | "include" | "sales" | "note";
  // Tax heads as corrected (CGST / SGST / IGST), accepted by staff
  fix?: { igst: number; cgst: number; sgst: number };
  // A suggestion staff said no to
  rejected?: boolean;
  by: string;
  at: string;
}

export interface PortalRead {
  rows: Record<string, Values>;
  fileName: string;
  at: string;
  by: string;
  // Rows not found in the PDF (typed in by staff if needed)
  unread: string[];
}

export interface Table8aSaved {
  total: Values;
  // B2B, B2BA, debit notes, credit notes (negative), amended notes, ECO
  parts: Record<string, Values>;
  documents: number;
  notAvailable: { count: number; reasons: string[] };
  gstin: string | null;
  fy: string | null;
  generatedAt: string | null;
  fileName: string;
  at: string;
  by: string;
}

export interface ReviewPoint {
  id: string;
  level: "error" | "warn" | "info";
  area: string;
  table?: string;
  text: string;
  action?: string;
  amount?: number;
}

// ── The return periods of the year (a quarter for a QRMP filer) ──

export interface WorkPeriod {
  // The period's first month: books and rates of a quarter are kept there
  key: string;
  months: string[];
  quarterly: boolean;
  label: string;
}

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function periodLabel(p: { start: string; months: string[]; quarterly: boolean }) {
  if (!p.quarterly || p.months.length < 2) return monthLabel(p.start);
  const last = p.months[p.months.length - 1];
  return `${SHORT[Number(p.start.slice(5, 7)) - 1]}–${SHORT[Number(last.slice(5, 7)) - 1]} ${last.slice(0, 4)}`;
}

export const workPeriods = (periods: { start: string; months: string[]; quarterly: boolean }[]): WorkPeriod[] =>
  periods.map((p) => ({ key: p.start, months: p.months, quarterly: p.quarterly && p.months.length > 1, label: periodLabel(p) }));

// The label of a month or period key ("year" for the year)
export const keyLabel = (key: string, periods: WorkPeriod[]) => (key === YEAR_KEY ? "The year" : periods.find((p) => p.key === key)?.label ?? monthLabel(key));

export const emptyState = (): WorkingState => ({ books: {}, overrides: {}, notes: {} });

export function readState(raw: unknown): WorkingState {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<WorkingState>;
  return {
    books: s.books ?? {},
    overrides: s.overrides ?? {},
    notes: s.notes ?? {},
    booksMode: s.booksMode === "yearly" ? "yearly" : "monthly",
    booksYear: s.booksYear ?? {},
    bookRates: s.bookRates ?? {},
    booksSource: s.booksSource ?? null,
    hsn: Array.isArray(s.hsn) ? s.hsn : null,
    claimed: s.claimed ?? {},
    issues: s.issues ?? {},
    review: s.review ?? {},
    portal: s.portal ?? {},
    oneARate: s.oneARate ?? null,
    table8a: s.table8a ?? null,
    final: s.final ?? null,
    booksHsn: Array.isArray(s.booksHsn) ? s.booksHsn : null,
    hsnClaude: s.hsnClaude ?? null,
    claudeReview: s.claudeReview ?? null,
  };
}

export const COL_LABELS: Record<Col, string> = {
  taxable: "Taxable value",
  central: "Central tax",
  state: "State / UT tax",
  integrated: "Integrated tax",
  cess: "Cess",
  payable: "Tax payable",
  cash: "Paid in cash",
  itc: "Paid through ITC",
  itcCentral: "ITC used: Central tax",
  itcState: "ITC used: State / UT tax",
  itcIntegrated: "ITC used: Integrated tax",
  itcCess: "ITC used: Cess",
  paid: "Paid",
  interest: "Interest",
  penalty: "Penalty",
  fee: "Late fee / others",
};

const TV: Col[] = ["taxable", "central", "state", "integrated", "cess"];
const TAX: Col[] = ["central", "state", "integrated", "cess"];
// Table 9: paid through ITC by the credit used, as on the portal
const PAY: Col[] = ["payable", "cash", "itcCentral", "itcState", "itcIntegrated", "itcCess"];
const PAY_CASH: Col[] = ["payable", "cash"];
const PAID: Col[] = ["payable", "paid"];
const DEMAND: Col[] = ["central", "state", "integrated", "cess", "interest", "penalty", "fee"];

// Heads (the readers' shape) in the portal's columns
export const toValues = (h: Heads | null | undefined, withTaxable = true): Values =>
  h ? { ...(withTaxable && { taxable: h.taxable }), central: h.cgst, state: h.sgst, integrated: h.igst, cess: h.cess } : {};

const v = (values: Values, col: Col) => values[col] ?? 0;
const combine = (sign: number[], list: Values[], cols: Col[]): Values => {
  const out: Values = {};
  for (const c of cols) out[c] = round2(list.reduce((s, x, i) => s + sign[i] * v(x, c), 0));
  return out;
};
const plus = (cols: Col[], ...list: Values[]) => combine(list.map(() => 1), list, cols);
const minus = (cols: Col[], a: Values, ...rest: Values[]) => combine([1, ...rest.map(() => -1)], [a, ...rest], cols);
const positivePart = (h: Heads): Heads => ({ taxable: Math.max(h.taxable, 0), igst: Math.max(h.igst, 0), cgst: Math.max(h.cgst, 0), sgst: Math.max(h.sgst, 0), cess: Math.max(h.cess, 0) });
const negativePart = (h: Heads): Heads => ({ taxable: Math.max(-h.taxable, 0), igst: Math.max(-h.igst, 0), cgst: Math.max(-h.cgst, 0), sgst: Math.max(-h.sgst, 0), cess: Math.max(-h.cess, 0) });

// ── The year's figures from the returns ──

export interface YearReturns {
  rows: Partial<Record<RowKey, Heads>>;
  // GSTR-3B totals of the year, table by table
  b3: {
    outward: Heads;
    zeroRated: Heads;
    nilExempt: Heads;
    rcmInward: Heads;
    nonGst: Heads;
    importGoods: Heads;
    importServices: Heads;
    rcm: Heads;
    isd: Heads;
    other: Heads;
    reversed: Heads;
    ineligible: Heads;
  };
  // GSTR-3B table 6.1 for the year: tax payable and how it was paid, with
  // interest and late fee. Payable of a GSTR-3B whose 6.1 isn't read is its
  // 3.1 (a), (b) and (d); its payment is not known
  paid: Payment3b;
  // Periods whose GSTR-3B 6.1 isn't read (read before it was, or not found)
  missingPaid: string[];
  // Periods whose GSTR-3B / GSTR-2B is not saved
  missing3b: string[];
  missing2b: string[];
}

export function yearReturns(periods: PeriodResult[], docs: DocRead[]): YearReturns {
  const byId = new Map(docs.map((d) => [d.id, d.read]));
  const withPeriod = periods
    .map((p) => {
      const f = p.files.find((x) => x.kind === "GSTR3B_PDF" && x.docId);
      const read = f?.docId ? byId.get(f.docId) : undefined;
      return read?.form === "GSTR3B" ? { start: p.start, read } : null;
    })
    .filter((x): x is { start: string; read: Gstr3bRead } => !!x);
  const reads3b = withPeriod.map((x) => x.read);
  const sum = (pick: (r: Gstr3bRead) => Heads) => addHeads(...reads3b.map(pick));
  // Payable of a GSTR-3B without 6.1: its 3.1 (a), (b), (d), nothing paid
  const payableOnly = (r: Gstr3bRead): Payment3b => {
    const h = addHeads(r.outward, r.zeroRated, r.rcmInward);
    const z = { itcIgst: 0, itcCgst: 0, itcSgst: 0, itcCess: 0, cash: 0, interest: 0, fee: 0 };
    return { igst: { ...z, payable: h.igst }, cgst: { ...z, payable: h.cgst }, sgst: { ...z, payable: h.sgst }, cess: { ...z, payable: h.cess } };
  };
  return {
    rows: sumRows(periods),
    b3: {
      outward: sum((r) => r.outward),
      zeroRated: sum((r) => r.zeroRated),
      nilExempt: sum((r) => r.nilExempt),
      rcmInward: sum((r) => r.rcmInward),
      nonGst: sum((r) => r.nonGst),
      importGoods: sum((r) => r.itc.importGoods),
      importServices: sum((r) => r.itc.importServices),
      rcm: sum((r) => r.itc.rcm),
      isd: sum((r) => r.itc.isd),
      other: sum((r) => r.itc.other),
      reversed: sum((r) => addHeads(r.itc.reversedRules, r.itc.reversedOthers)),
      ineligible: sum((r) => r.itc.ineligible),
    },
    paid: addPayments(...reads3b.map((r) => r.payment ?? payableOnly(r))),
    missingPaid: withPeriod.filter((x) => !x.read.payment).map((x) => x.start),
    missing3b: periods.filter((p) => !p.files.some((f) => f.kind === "GSTR3B_PDF" && f.docId)).map((p) => p.start),
    missing2b: periods.filter((p) => p.files.some((f) => f.kind === "GSTR2B_JSON" && !f.docId)).map((p) => p.start),
  };
}

// 2B figures for the year, whatever the periods' completeness (8A)
export function year2b(periods: PeriodResult[], docs: DocRead[]): Heads {
  const byId = new Map(docs.map((d) => [d.id, d.read]));
  const reads = periods.flatMap((p) => p.files.filter((f) => f.kind === "GSTR2B_JSON" && f.docId).map((f) => byId.get(f.docId!)));
  return addHeads(...reads.filter((r): r is Gstr2bRead => r?.form === "GSTR2B").map((r) => r.available));
}

// ── GSTR-9 tables as data (docs/GSTR9.md §8) ──

// auto: filled from the returns, can be changed · typed: staff type it ·
// formula: the portal works it out, as here
export type RowKind = "auto" | "typed" | "formula";

export interface Ctx {
  y: YearReturns;
  itc2b: Heads;
  // The returns read invoice by invoice, and the 2B documents ticked
  detail: JobDetail | null;
  state: WorkingState;
  get: (code: string) => Values;
}

export interface Row9 {
  code: string;
  label: string;
  cols: Col[];
  kind: RowKind;
  calc?: (c: Ctx) => Values;
  hint?: string;
}

export interface Table9 {
  no: string;
  title: string;
  rows: Row9[];
}

// The portal's system-computed figure of a row (its GSTR-9 PDF, when read)
export const portalRow = (state: WorkingState, code: string): Values | null => state.portal?.system?.rows?.[code] ?? null;
const prevRow = (state: WorkingState, code: string): Values | null => state.portal?.prev?.rows?.[code] ?? null;
const hasTax = (x: Values | null) => !!x && Object.values(x).some((n) => Math.abs(n ?? 0) >= 0.01);
// The previous year's ITC reversed in this year's GSTR-3B: last year's
// GSTR-9 table 12. It sits in this year's 4B but was reported last year
const prevReversed = (state: WorkingState): Values => {
  const p = prevRow(state, "12");
  return hasTax(p) ? pick(p!, TAX) : {};
};
export const itcFrom3b = (y: YearReturns) => toValues(addHeads(y.b3.importGoods, y.b3.importServices, y.b3.rcm, y.b3.isd, y.b3.other), false);

const pick = (x: Values, cols: Col[]): Values => Object.fromEntries(cols.map((k) => [k, x[k] ?? 0]));
const sumOf = (c: Ctx, cols: Col[], codes: string[]) => plus(cols, ...codes.map((x) => c.get(x)));
const exportsTaxed = (y: YearReturns) => {
  const e = addHeads(y.rows.g1_exp, y.rows.a_exp);
  return totalTax(e) > 0 ? e : null;
};

const PAID_HEADS = ["igst", "cgst", "sgst", "cess"] as const;
const paidRow = (p: Payment3b["igst"]): Values => ({ payable: p.payable, cash: p.cash, itcCentral: p.itcCgst, itcState: p.itcSgst, itcIntegrated: p.itcIgst, itcCess: p.itcCess });
const cashOnly = (n: number): Values => ({ payable: round2(n), cash: round2(n) });
// Paid through ITC, all credits together
export const itcUsed = (x: Values) => round2(v(x, "itcCentral") + v(x, "itcState") + v(x, "itcIntegrated") + v(x, "itcCess"));

export const GSTR9_TABLES: Table9[] = [
  {
    no: "4",
    title: "Details of advances, inward and outward supplies on which tax is payable",
    rows: [
      { code: "4A", label: "Supplies made to un-registered persons (B2C)", cols: TV, kind: "auto", calc: (c) => toValues(addHeads(c.y.rows.g1_b2c, c.y.rows.a_b2c)), hint: "GSTR-1 and 1A B2C (tables 5, 7)" },
      { code: "4B", label: "Supplies made to registered persons (B2B)", cols: TV, kind: "auto", calc: (c) => toValues(addHeads(c.y.rows.g1_b2b, c.y.rows.a_b2b)), hint: "GSTR-1 and 1A B2B (tables 4A, 4C)" },
      { code: "4C", label: "Zero rated supply (Export) on payment of tax (except supplies to SEZs)", cols: TV, kind: "auto", calc: (c) => toValues(exportsTaxed(c.y)), hint: "GSTR-1 exports, SEZ and deemed exports with tax are shown here together: move SEZ and deemed exports to 4D / 4E" },
      { code: "4D", label: "Supply to SEZs on payment of tax", cols: TV, kind: "typed" },
      { code: "4E", label: "Deemed Exports", cols: TV, kind: "typed" },
      { code: "4F", label: "Advances on which tax has been paid but invoice has not been issued", cols: TV, kind: "auto", calc: (c) => toValues(positivePart(addHeads(c.y.rows.g1_adv, c.y.rows.a_adv))) },
      { code: "4G", label: "Inward supplies on which tax is to be paid on reverse charge basis", cols: TV, kind: "auto", calc: (c) => toValues(c.y.b3.rcmInward), hint: "GSTR-3B 3.1(d)" },
      { code: "4G1", label: "Supplies on which e-commerce operator is required to pay tax as per section 9(5)", cols: TV, kind: "typed", hint: "For e-commerce operators only" },
      { code: "4H", label: "Sub-total (A to G1 above)", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["4A", "4B", "4C", "4D", "4E", "4F", "4G", "4G1"]) },
      { code: "4I", label: "Credit Notes issued in respect of transactions specified in (B) to (E) above (-)", cols: TV, kind: "auto", calc: (c) => toValues(addHeads(c.y.rows.g1_cn, c.y.rows.a_cn)) },
      { code: "4J", label: "Debit Notes issued in respect of transactions specified in (B) to (E) above (+)", cols: TV, kind: "auto", calc: (c) => toValues(addHeads(c.y.rows.g1_dn, c.y.rows.a_dn)) },
      { code: "4K", label: "Supplies / tax declared through Amendments (+)", cols: TV, kind: "auto", calc: (c) => toValues(positivePart(addHeads(c.y.rows.g1_amend, c.y.rows.a_amend))), hint: "Net effect of amendments by head, from the GSTR-1 / 1A PDFs" },
      { code: "4L", label: "Supplies / tax reduced through Amendments (-)", cols: TV, kind: "auto", calc: (c) => toValues(negativePart(addHeads(c.y.rows.g1_amend, c.y.rows.a_amend))) },
      { code: "4M", label: "Sub-total (I to L above)", cols: TV, kind: "formula", calc: (c) => combine([-1, 1, 1, -1], [c.get("4I"), c.get("4J"), c.get("4K"), c.get("4L")], TV) },
      { code: "4N", label: "Supplies and advances on which tax is to be paid (H + M) above", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["4H", "4M"]) },
    ],
  },
  {
    no: "5",
    title: "Details of outward supplies made during the financial year on which tax is not payable",
    rows: [
      { code: "5A", label: "Zero rated supply (Export) without payment of tax", cols: TV, kind: "auto", calc: (c) => (exportsTaxed(c.y) ? {} : { taxable: addHeads(c.y.rows.g1_exp, c.y.rows.a_exp).taxable }), hint: "GSTR-1 exports without tax (SEZ ones go to 5B)" },
      { code: "5B", label: "Supply to SEZs without payment of tax", cols: TV, kind: "typed" },
      { code: "5C", label: "Supplies on which tax is to be paid by the recipient on reverse charge basis", cols: TV, kind: "typed" },
      { code: "5C1", label: "Supplies on which tax is to be paid by e-commerce operators as per section 9(5)", cols: TV, kind: "typed" },
      { code: "5D", label: "Exempted", cols: TV, kind: "auto", calc: (c) => ({ taxable: addHeads(c.y.rows.g1_free, c.y.rows.a_free).taxable }), hint: "GSTR-1 table 8 (nil, exempt and non-GST together): move nil-rated to 5E and non-GST to 5F" },
      { code: "5E", label: "Nil Rated", cols: TV, kind: "typed" },
      { code: "5F", label: "Non-GST supply (includes 'no supply')", cols: TV, kind: "typed" },
      { code: "5G", label: "Sub-total (A to F above)", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["5A", "5B", "5C", "5C1", "5D", "5E", "5F"]) },
      { code: "5H", label: "Credit Notes issued in respect of transactions specified in A to F above (-)", cols: TV, kind: "typed" },
      { code: "5I", label: "Debit Notes issued in respect of transactions specified in A to F above (+)", cols: TV, kind: "typed" },
      { code: "5J", label: "Supplies declared through Amendments (+)", cols: TV, kind: "typed" },
      { code: "5K", label: "Supplies reduced through Amendments (-)", cols: TV, kind: "typed" },
      { code: "5L", label: "Sub-Total (H to K above)", cols: TV, kind: "formula", calc: (c) => combine([-1, 1, 1, -1], [c.get("5H"), c.get("5I"), c.get("5J"), c.get("5K")], TV) },
      { code: "5M", label: "Turnover on which tax is not to be paid (G + L) above", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["5G", "5L"]) },
      { code: "5N", label: "Total Turnover (including advances) (4N + 5M - 4G - 4G1) above", cols: TV, kind: "formula", calc: (c) => combine([1, 1, -1, -1], [c.get("4N"), c.get("5M"), c.get("4G"), c.get("4G1")], TV) },
    ],
  },
  {
    no: "6",
    title: "Details of ITC availed during the financial year",
    rows: [
      {
        code: "6A",
        label: "Total amount of input tax credit availed through FORM GSTR-3B (sum total of Table 4A of FORM GSTR-3B)",
        cols: TAX,
        kind: "auto",
        calc: (c) => portalRow(c.state, "6A") ?? itcFrom3b(c.y),
        hint: "The portal fills this from GSTR-3B and it can't be changed there: the system-computed PDF's figure when read, else the GSTR-3Bs' 4A",
      },
      {
        code: "6A1",
        label: "ITC of preceding financial year availed in the financial year (included in 6A above)",
        cols: TAX,
        kind: "auto",
        calc: (c) => (c.state.claimed?.prev?.length || !hasTax(prevRow(c.state, "13")) ? toValues(claimedTotal(c.detail?.gstr2b.prevYear ?? [], c.state.claimed?.prev), false) : pick(prevRow(c.state, "13")!, TAX)),
        hint: "Previous year's bills in this year's 2B ticked as claimed (Next year tab); none ticked: the previous year's GSTR-9 table 13",
      },
      { code: "6A2", label: "Net ITC of the financial year (A - A1)", cols: TAX, kind: "formula", calc: (c) => minus(TAX, c.get("6A"), c.get("6A1")) },
      {
        code: "6B-IP",
        label: "6B Inward supplies (other than imports and RCM): Inputs",
        cols: TAX,
        kind: "auto",
        calc: (c) => minus(TAX, toValues(c.y.b3.other, false), c.get("6A1"), c.get("6B-CG"), c.get("6B-IS")),
        hint: "GSTR-3B 4A(5) of the year, less the previous year's ITC taken this year (6A1), less capital goods and input services: net, so 6J stays nil",
      },
      { code: "6B-CG", label: "6B Inward supplies: Capital Goods", cols: TAX, kind: "typed" },
      { code: "6B-IS", label: "6B Inward supplies: Input Services", cols: TAX, kind: "typed" },
      { code: "6C", label: "Inward supplies received from unregistered persons liable to reverse charge on which tax is paid & ITC availed", cols: TAX, kind: "typed" },
      { code: "6D", label: "Inward supplies received from registered persons liable to reverse charge on which tax is paid & ITC availed", cols: TAX, kind: "auto", calc: (c) => minus(TAX, toValues(c.y.b3.rcm, false), c.get("6C")), hint: "GSTR-3B 4A(3) less 6C" },
      { code: "6E-IP", label: "6E Import of goods (including supplies from SEZs): Inputs", cols: TAX, kind: "auto", calc: (c) => minus(TAX, toValues(c.y.b3.importGoods, false), c.get("6E-CG")), hint: "GSTR-3B 4A(1) less 6E capital goods" },
      { code: "6E-CG", label: "6E Import of goods: Capital Goods", cols: TAX, kind: "typed" },
      { code: "6F", label: "Import of services (excluding inward supplies from SEZs)", cols: TAX, kind: "auto", calc: (c) => toValues(c.y.b3.importServices, false), hint: "GSTR-3B 4A(2)" },
      { code: "6G", label: "Input Tax credit received from ISD", cols: TAX, kind: "auto", calc: (c) => toValues(c.y.b3.isd, false), hint: "GSTR-3B 4A(4)" },
      { code: "6H", label: "Amount of ITC reclaimed under the provisions of the Act", cols: TAX, kind: "typed" },
      { code: "6I", label: "Sub-total (B to H above)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["6B-IP", "6B-CG", "6B-IS", "6C", "6D", "6E-IP", "6E-CG", "6F", "6G", "6H"]) },
      { code: "6J", label: "Difference (I - A2 above)", cols: TAX, kind: "formula", calc: (c) => minus(TAX, c.get("6I"), c.get("6A2")) },
      { code: "6K", label: "Transition Credit through TRAN-I (including revisions if any)", cols: TAX, kind: "typed" },
      { code: "6L", label: "Transition Credit through TRAN-II", cols: TAX, kind: "typed" },
      { code: "6M", label: "ITC availed through ITC-01, ITC-02 and ITC-02A (other than B above)", cols: TAX, kind: "typed" },
      { code: "6N", label: "Sub-total (K to M above)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["6K", "6L", "6M"]) },
      { code: "6O", label: "Total ITC availed (I + N above)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["6I", "6N"]) },
    ],
  },
  {
    no: "7",
    title: "Details of ITC Reversed and Ineligible ITC for the financial year",
    rows: [
      { code: "7A", label: "As per Rule 37", cols: TAX, kind: "typed" },
      { code: "7A1", label: "As per Rule 37A", cols: TAX, kind: "typed" },
      { code: "7A2", label: "As per Rule 38", cols: TAX, kind: "typed" },
      { code: "7B", label: "As per Rule 39", cols: TAX, kind: "typed" },
      { code: "7C", label: "As per Rule 42", cols: TAX, kind: "typed" },
      { code: "7D", label: "As per Rule 43", cols: TAX, kind: "typed" },
      { code: "7E", label: "As per section 17(5)", cols: TAX, kind: "typed" },
      { code: "7F", label: "Reversal of TRAN-I credit", cols: TAX, kind: "typed" },
      { code: "7G", label: "Reversal of TRAN-II credit", cols: TAX, kind: "typed" },
      {
        code: "7H1",
        label: "Other reversals (specify)",
        cols: TAX,
        kind: "auto",
        calc: (c) => minus(TAX, toValues(c.y.b3.reversed, false), prevReversed(c.state), ...["7A", "7A1", "7A2", "7B", "7C", "7D", "7E", "7F", "7G"].map((x) => c.get(x))),
        hint: "GSTR-3B 4B total, less the previous year's ITC reversed this year (last year's GSTR-9 table 12, shown there already), less the reversals typed by rule above",
      },
      { code: "7I", label: "Total ITC Reversed (Sum of A to H above)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["7A", "7A1", "7A2", "7B", "7C", "7D", "7E", "7F", "7G", "7H1"]) },
      { code: "7J", label: "Net ITC Available for Utilization (6O - 7I)", cols: TAX, kind: "formula", calc: (c) => minus(TAX, c.get("6O"), c.get("7I")) },
    ],
  },
  {
    no: "8",
    title: "Other ITC related information",
    rows: [
      {
        code: "8A",
        label: "ITC as per GSTR-2B [Table 3(I) thereof]",
        cols: TAX,
        kind: "auto",
        calc: (c) =>
          c.state.table8a
            ? pick(c.state.table8a.total, TAX)
            : hasTax(portalRow(c.state, "8A"))
              ? portalRow(c.state, "8A")!
              : c.detail?.gstr2b.year8a
                ? toValues(c.detail.gstr2b.year8a.total, false)
                : toValues(c.itc2b, false),
        hint: "From the portal's Table 8A file (GSTR-9 tab → Table 8A file → Read): the ITC it considers for 8A, credit notes taken off. Not read yet: the system-computed PDF's 8A, else worked out from the 2B JSONs",
      },
      { code: "8B", label: "ITC as per sum total of 6(B) above", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["6B-IP", "6B-CG", "6B-IS"]) },
      {
        code: "8C",
        label: "ITC on inward supplies received during the financial year but availed in the next financial year upto specified period",
        cols: TAX,
        kind: "auto",
        calc: (c) => toValues(claimedTotal(c.detail?.gstr2b.nextYear ?? [], c.state.claimed?.next), false),
        hint: "This year's bills in April – October next year's 2B, ticked as claimed (Next year tab)",
      },
      { code: "8D", label: "Difference [A-(B+C)]", cols: TAX, kind: "formula", calc: (c) => minus(TAX, c.get("8A"), c.get("8B"), c.get("8C")) },
      { code: "8E", label: "ITC available but not availed", cols: TAX, kind: "typed" },
      { code: "8F", label: "ITC available but ineligible", cols: TAX, kind: "typed" },
      { code: "8G", label: "IGST paid on import of goods (including supplies from SEZ)", cols: TAX, kind: "typed" },
      { code: "8H", label: "IGST credit availed on import of goods (as per 6(E) above)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["6E-IP", "6E-CG"]) },
      { code: "8H1", label: "IGST credit availed on import of goods in next financial year", cols: TAX, kind: "typed" },
      { code: "8I", label: "Difference (G-H-H1)", cols: TAX, kind: "formula", calc: (c) => minus(TAX, c.get("8G"), c.get("8H"), c.get("8H1")) },
      { code: "8J", label: "ITC available but not availed on import of goods (Equal to I)", cols: TAX, kind: "formula", calc: (c) => c.get("8I") },
      { code: "8K", label: "Total ITC to be lapsed in current financial year (E + F + J)", cols: TAX, kind: "formula", calc: (c) => sumOf(c, TAX, ["8E", "8F", "8J"]) },
    ],
  },
  {
    no: "9",
    title: "Details of tax paid as declared in returns filed during the financial year",
    rows: [
      { code: "9-IGST", label: "Integrated Tax", cols: PAY, kind: "auto", calc: (c) => paidRow(c.y.paid.igst), hint: "GSTR-3B 6.1 of the year: payable, paid in cash and the credit used to pay it" },
      { code: "9-CGST", label: "Central Tax", cols: PAY, kind: "auto", calc: (c) => paidRow(c.y.paid.cgst), hint: "GSTR-3B 6.1" },
      { code: "9-SGST", label: "State / UT Tax", cols: PAY, kind: "auto", calc: (c) => paidRow(c.y.paid.sgst), hint: "GSTR-3B 6.1" },
      { code: "9-CESS", label: "Cess", cols: PAY, kind: "auto", calc: (c) => paidRow(c.y.paid.cess), hint: "GSTR-3B 6.1" },
      { code: "9-INT", label: "Interest", cols: PAY_CASH, kind: "auto", calc: (c) => cashOnly(PAID_HEADS.reduce((s, k) => s + c.y.paid[k].interest, 0)), hint: "Interest paid in cash, GSTR-3B 6.1" },
      { code: "9-FEE", label: "Late fee", cols: PAY_CASH, kind: "auto", calc: (c) => cashOnly(PAID_HEADS.reduce((s, k) => s + c.y.paid[k].fee, 0)), hint: "Late fee paid in cash, GSTR-3B 6.1" },
      { code: "9-PEN", label: "Penalty", cols: PAY_CASH, kind: "typed" },
      { code: "9-OTH", label: "Other", cols: PAY_CASH, kind: "typed" },
    ],
  },
  {
    no: "10–13",
    title: "Transactions for the year declared in returns of the next financial year (April to October)",
    rows: [
      {
        code: "10",
        label: "Supplies / tax declared through Invoices / Debit Notes / Amendments (+)",
        cols: TV,
        kind: "auto",
        calc: (c) => (c.detail ? toValues(c.detail.gstr1.nextYear.added) : {}),
        hint: "This year's invoices added or increased in GSTR-1 / 1A of April – October next year (Next year tab)",
      },
      {
        code: "11",
        label: "Supplies / tax reduced through Amendments / Credit Notes (-)",
        cols: TV,
        kind: "auto",
        calc: (c) => (c.detail ? toValues(c.detail.gstr1.nextYear.reduced) : {}),
        hint: "This year's invoices reduced, or credit notes of the year, in GSTR-1 / 1A of April – October next year",
      },
      { code: "12", label: "Reversal of ITC availed during the financial year", cols: TAX, kind: "typed", hint: "Reversed in GSTR-3B of April – October next year" },
      { code: "13", label: "ITC of the financial year availed in the next financial year", cols: TAX, kind: "auto", calc: (c) => c.get("8C"), hint: "Equal to 8C (change it if not)" },
      { code: "TT", label: "Total turnover (5N + 10 - 11)", cols: ["taxable"], kind: "formula", calc: (c) => ({ taxable: round2(v(c.get("5N"), "taxable") + v(c.get("10"), "taxable") - v(c.get("11"), "taxable")) }) },
    ],
  },
  {
    no: "14",
    title: "Differential tax paid on account of declaration in 10 & 11 above",
    rows: [
      { code: "14A", label: "Integrated Tax", cols: PAID, kind: "auto", calc: (c) => ({ payable: round2(v(c.get("10"), "integrated") - v(c.get("11"), "integrated")) }) },
      { code: "14B", label: "Central Tax", cols: PAID, kind: "auto", calc: (c) => ({ payable: round2(v(c.get("10"), "central") - v(c.get("11"), "central")) }) },
      { code: "14C", label: "State / UT Tax", cols: PAID, kind: "auto", calc: (c) => ({ payable: round2(v(c.get("10"), "state") - v(c.get("11"), "state")) }) },
      { code: "14D", label: "Cess", cols: PAID, kind: "auto", calc: (c) => ({ payable: round2(v(c.get("10"), "cess") - v(c.get("11"), "cess")) }) },
      { code: "14E", label: "Interest", cols: PAID, kind: "typed" },
    ],
  },
  {
    no: "15",
    title: "Particulars of Demands and Refunds (optional)",
    rows: [
      { code: "15A", label: "Total Refund claimed", cols: DEMAND, kind: "typed" },
      { code: "15B", label: "Total Refund sanctioned", cols: DEMAND, kind: "typed" },
      { code: "15C", label: "Total Refund Rejected", cols: DEMAND, kind: "typed" },
      { code: "15D", label: "Total Refund Pending", cols: DEMAND, kind: "typed" },
      { code: "15E", label: "Total demand of taxes", cols: DEMAND, kind: "typed" },
      { code: "15F", label: "Total taxes paid in respect of E above", cols: DEMAND, kind: "typed" },
      { code: "15G", label: "Total demands pending out of E above", cols: DEMAND, kind: "typed" },
    ],
  },
  {
    no: "16",
    title: "Supplies received from composition taxpayers, deemed supply under section 143 and goods sent on approval basis",
    rows: [
      { code: "16A", label: "Supplies received from Composition taxpayers", cols: TV, kind: "typed", hint: "GSTR-3B table 5" },
      { code: "16B", label: "Deemed supply under section 143", cols: TV, kind: "typed" },
      { code: "16C", label: "Goods sent on approval basis but not returned", cols: TV, kind: "typed" },
    ],
  },
];

export const ALL_ROWS = GSTR9_TABLES.flatMap((t) => t.rows);
const ROW_BY_CODE = new Map(ALL_ROWS.map((r) => [r.code, r]));

export interface RowResult {
  auto: Values;
  value: Values;
  // Cells changed by staff
  changed: Col[];
}

// Every row's figures: the override where typed, else the returns' figure
export function gstr9Values(y: YearReturns, itc2b: Heads, state: WorkingState, detail: JobDetail | null = null): Map<string, RowResult> {
  const out = new Map<string, RowResult>();
  const busy = new Set<string>();
  const get = (code: string): Values => {
    const done = out.get(code);
    if (done) return done.value;
    const row = ROW_BY_CODE.get(code);
    if (!row) return {};
    if (busy.has(code)) throw new Error(`GSTR-9 row ${code} depends on itself`);
    busy.add(code);
    const auto = row.calc ? row.calc(ctx) : {};
    busy.delete(code);
    const typed = row.kind === "formula" ? {} : state.overrides[code] ?? {};
    const value: Values = {};
    const changed: Col[] = [];
    for (const col of row.cols) {
      const t = typed[col];
      if (t != null && Number.isFinite(t)) {
        value[col] = round2(t);
        if (row.kind === "typed" ? t !== 0 : round2(t) !== round2(auto[col] ?? 0)) changed.push(col);
      } else value[col] = round2(auto[col] ?? 0);
    }
    out.set(code, { auto, value, changed });
    return value;
  };
  const ctx: Ctx = { y, itc2b, detail, state, get };
  for (const row of ALL_ROWS) get(row.code);
  return out;
}

// ── Checks (the tool's Validate, and the firm's own) ──

export interface Check {
  level: "ok" | "warn" | "error";
  text: string;
}

const rupees = (n: number) => `₹${round2(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const taxOf = (x: Values) => round2(v(x, "central") + v(x, "state") + v(x, "integrated") + v(x, "cess"));

export function gstr9Checks(
  values: Map<string, RowResult>,
  y: YearReturns,
  books: BooksYear | null,
  more?: { detail: JobDetail | null; rates: PeriodRates[]; periods?: WorkPeriod[]; state?: WorkingState }
): Check[] {
  const g = (code: string) => values.get(code)?.value ?? {};
  const checks: Check[] = [];
  const periods = more?.periods ?? [];
  const label = (key: string) => keyLabel(key, periods);
  if (more) {
    const d = more.detail;
    if (!d) checks.push({ level: "warn", text: "The GSTR-1 / 2B JSONs are not read invoice by invoice yet: press \"Read the JSONs\" on the Rate-wise & HSN tab (rate-wise, HSN, tables 10, 11, 8C)" });
    else {
      // A quarterly filer's GSTR-1 is the quarter's last month (IFF in the
      // other months is optional)
      const needed = periods.length ? periods.map((p) => (p.quarterly ? { key: p.key, month: p.months[p.months.length - 1] } : { key: p.key, month: p.key })) : d.gstr1.missing.map((m) => ({ key: m, month: m }));
      const missing = needed.filter((n) => d.gstr1.missing.includes(n.month));
      if (missing.length) checks.push({ level: "warn", text: `GSTR-1 JSON not saved for ${missing.map((n) => label(n.key)).join(", ")}: rate-wise and HSN are incomplete` });
      if (d.gstr1.later.length) checks.push({ level: "warn", text: `${d.gstr1.later.length} document(s) in this year's GSTR-1 are dated after the year: check their dates` });
    }
    const differs = more.rates.filter((p) => p.sameButDiffers !== null);
    if (differs.length) checks.push({ level: "warn", text: `Books "same as GSTR-1" but the totals differ (${differs.map((p) => label(p.period)).join(", ")}): type those periods by rate` });
    const noAdd = more.rates.filter((p) => p.ratesDontAdd !== null);
    if (noAdd.length) checks.push({ level: "warn", text: `Books by rate don't add up to the books' total for ${noAdd.map((p) => label(p.period)).join(", ")}` });
  }
  if (y.missing3b.length) checks.push({ level: "error", text: `GSTR-3B not saved for ${y.missing3b.map(label).join(", ")}: tables 4G, 6, 7 and 9 are incomplete` });
  if (more?.state && !more.state.table8a) checks.push({ level: "warn", text: "8A is not from the portal's Table 8A file: upload it (Returns tab → Files for the year → Table 8A) and read it on the GSTR-9 tab" });
  const a8 = more?.state?.table8a ? null : more?.detail?.gstr2b.year8a;
  if (more?.detail && !a8) checks.push({ level: "warn", text: "8A is not worked out from the 2B JSONs yet: press \"Read the JSONs\" on the Rate-wise & HSN tab" });
  if (a8 && periods.length) {
    const fy = Number(periods[0].key.slice(0, 4));
    const need = Array.from({ length: 19 }, (_, i) => {
      const d = new Date(Date.UTC(fy, 3 + i, 1));
      return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
    });
    const gaps = need.filter((m) => !a8.months.includes(m));
    if (gaps.length) checks.push({ level: "warn", text: `8A: GSTR-2B JSON not read for ${gaps.map(monthLabel).join(", ")} (8A takes the year's bills from the 2Bs of April to October next year)` });
  }
  if (y.missing2b.length) checks.push({ level: "warn", text: `GSTR-2B not saved for ${y.missing2b.map(label).join(", ")}: 8A is incomplete` });
  const st = more?.state;
  if (st) {
    const sys = st.portal?.system;
    if (!sys) checks.push({ level: "warn", text: "The system-computed GSTR-9 PDF is not read: 6A, 8A and 9 should be the portal's figures (Returns tab → upload it, then GSTR-9 tab → Read)" });
    else {
      const ours6a = itcFrom3b(y);
      if (sys.rows["6A"] && Math.abs(taxOf(sys.rows["6A"]) - taxOf(ours6a)) >= 1) checks.push({ level: "warn", text: `6A on the portal ${rupees(taxOf(sys.rows["6A"]))} is not the GSTR-3Bs' 4A ${rupees(taxOf(ours6a))}: a GSTR-3B is missing or read wrong` });
      if (sys.rows["8A"] && Math.abs(taxOf(sys.rows["8A"]) - totalTax(y2bOf(values))) >= 1) checks.push({ level: "warn", text: `8A on the portal ${rupees(taxOf(sys.rows["8A"]))} differs from 8A here ${rupees(totalTax(y2bOf(values)))}` });
      if (sys.unread.length) checks.push({ level: "warn", text: `Not found in the system-computed PDF: ${sys.unread.slice(0, 12).join(", ")}${sys.unread.length > 12 ? "…" : ""}: check them on the GSTR-9 tab` });
    }
    const prev = st.portal?.prev;
    if (!prev) checks.push({ level: "warn", text: "Last year's filed GSTR-9 is not read: its tables 10–13 (last year's items in this year's returns) can't be checked" });
    else {
      const p13 = prev.rows["13"];
      if (p13 && Math.abs(taxOf(p13) - taxOf(g("6A1"))) >= 1) checks.push({ level: "warn", text: `Last year's GSTR-9 table 13 shows ${rupees(taxOf(p13))} of its ITC taken this year; 6A1 here is ${rupees(taxOf(g("6A1")))}` });
      const p10 = prev.rows["10"];
      const p11 = prev.rows["11"];
      if (p10 || p11) {
        const net = v(p10 ?? {}, "taxable") - v(p11 ?? {}, "taxable");
        if (Math.abs(net) >= 1) checks.push({ level: "warn", text: `Last year's GSTR-9 tables 10 – 11: ${rupees(net)} of last year's supplies are in this year's returns: take them out when matching with the books (GSTR 9 working)` });
      }
      const p12 = prev.rows["12"];
      if (p12 && Math.abs(taxOf(p12)) >= 1) checks.push({ level: "ok", text: `Last year's GSTR-9 table 12: ITC of ${rupees(taxOf(p12))} of last year reversed in this year's GSTR-3B is kept out of 7H1` });
    }
  }
  if (books && Math.abs(totalTax(books.total.itcReversed)) >= 1) {
    const in3b = totalTax(y.b3.reversed);
    const gap = round2(totalTax(books.total.itcReversed) - in3b);
    if (gap >= 1) checks.push({ level: "warn", text: `The books reverse ITC of ${rupees(totalTax(books.total.itcReversed))} by journal; GSTR-3B 4B shows ${rupees(in3b)}: ${rupees(gap)} not reversed in GSTR-3B goes in table 7 (or 12 if reversed next year)` });
  }
  const sales = y.rows.diff_sales;
  if (sales && !isNil(sales)) checks.push({ level: "warn", text: `GSTR-3B sales differ from GSTR-1 (+1A) for the year: taxable ${rupees(sales.taxable)}, tax ${rupees(totalTax(sales))}` });
  const j6 = g("6J");
  if (Math.abs(taxOf(j6)) >= 1) checks.push({ level: "error", text: `6J should be nil: it is ${rupees(taxOf(j6))}. 6B to 6H must add up to 6A2` });
  const d8 = taxOf(g("8D"));
  const ef8 = taxOf(g("8E")) + taxOf(g("8F"));
  if (d8 >= 1 && Math.abs(d8 - ef8) >= 1) checks.push({ level: "warn", text: `8D is ${rupees(d8)} but 8E + 8F is ${rupees(ef8)}: explain the ITC in 2B not claimed` });
  if (d8 <= -1) checks.push({ level: "warn", text: `8D is negative (${rupees(d8)}): more ITC claimed than in GSTR-2B` });
  const reversed = toValues(y.b3.reversed, false);
  const typedRules = ["7A", "7A1", "7A2", "7B", "7C", "7D", "7E", "7F", "7G"].some((x) => Math.abs(taxOf(g(x))) >= 1);
  if (Math.abs(taxOf(reversed)) >= 1 && !typedRules) checks.push({ level: "warn", text: `GSTR-3B 4B reversals of ${rupees(taxOf(reversed))} are all in 7H1: split them by rule` });
  if (y.missingPaid.length) checks.push({ level: "warn", text: `GSTR-3B 6.1 (tax paid) not read for ${y.missingPaid.map(label).join(", ")}: table 9 is short. Press "Read tax paid from the GSTR-3Bs" on the GSTR-9 tab, or type it` });
  for (const head of ["CGST", "SGST", "IGST", "CESS"] as const) {
    const row = g(`9-${head}`);
    const gap = round2(v(row, "payable") - v(row, "cash") - itcUsed(row));
    if (!y.missingPaid.length && Math.abs(gap) >= 1) {
      checks.push({ level: "warn", text: `Table 9 ${head === "CESS" ? "Cess" : head}: payable is not what was paid in cash and through ITC (short by ${rupees(gap)})` });
    }
  }
  if (Math.abs(v(g("4A"), "central") - v(g("4A"), "state")) >= 1 || Math.abs(v(g("4B"), "central") - v(g("4B"), "state")) >= 1) {
    checks.push({ level: "error", text: "Central and State tax differ in 4A or 4B: they must be equal" });
  }
  if (books) {
    const bookTurnover = round2(books.total.sales.taxable - books.total.notes.taxable + books.total.exempt);
    const turnover = v(g("5N"), "taxable");
    if (books.months > 0 && Math.abs(turnover - bookTurnover) >= 1) {
      checks.push({ level: "warn", text: `Total turnover (5N) ${rupees(turnover)} differs from the books ${rupees(bookTurnover)} by ${rupees(turnover - bookTurnover)}` });
    }
  }
  if (!checks.some((c) => c.level !== "ok")) checks.push({ level: "ok", text: "No problems found" });
  return checks;
}

// 8A as worked out from the GSTR-2Bs (the row's own figure when not from the PDF)
const y2bOf = (values: Map<string, RowResult>): Heads => {
  const a = values.get("8A")?.auto ?? {};
  return { taxable: 0, igst: v(a, "integrated"), cgst: v(a, "central"), sgst: v(a, "state"), cess: v(a, "cess") };
};

// ── Returns vs books (the DIFFERENCE sheets of the firm's working) ──

export interface BooksYear {
  months: number;
  total: { sales: Heads; notes: Heads; exempt: number; itc: Heads; rcm: Heads; itcReversed: Heads };
}

export function booksYear(state: WorkingState, months: string[]): BooksYear {
  let count = 0;
  const total = { sales: { ...ZERO }, notes: { ...ZERO }, exempt: 0, itc: { ...ZERO }, rcm: { ...ZERO }, itcReversed: { ...ZERO } };
  const yearly = state.booksMode === "yearly";
  for (const m of yearly ? [YEAR_KEY] : months) {
    const b = yearly ? state.booksYear : state.books[m];
    if (!b) continue;
    if (b.sales || b.notes || b.exempt || b.itc || b.rcm) count++;
    total.sales = addHeads(total.sales, b.sales);
    total.notes = addHeads(total.notes, b.notes);
    total.exempt = round2(total.exempt + (b.exempt ?? 0));
    total.itc = addHeads(total.itc, b.itc);
    total.rcm = addHeads(total.rcm, b.rcm);
    total.itcReversed = addHeads(total.itcReversed, b.itcReversed);
  }
  return { months: count, total };
}

// One line of a comparison: per period, returns vs books
export interface CompareLine {
  key: string;
  label: string;
  // Per period start; null: not known (file missing)
  values: (Heads | null)[];
  total: Heads | null;
  difference?: boolean;
}

export interface Comparison {
  title: string;
  note: string;
  lines: CompareLine[];
}

const bookNet = (b: BookMonth | undefined): Heads | null =>
  b && (b.sales || b.notes || b.exempt) ? addHeads(subHeads(b.sales ?? ZERO, b.notes ?? ZERO), { ...ZERO, taxable: b.exempt ?? 0 }) : null;

// Yearly books have no month: null for every period
function periodBooks(state: WorkingState, p: PeriodResult, pick: (b: BookMonth | undefined) => Heads | null): Heads | null {
  if (state.booksMode === "yearly") return null;
  const list = p.months.map((m) => pick(state.books[m]));
  return list.every((x) => x === null) ? null : addHeads(...list);
}

// total: the year's figure when it isn't the sum of the periods (yearly books)
function line(key: string, label: string, values: (Heads | null)[], difference = false, total?: Heads | null): CompareLine {
  const known = values.filter((x): x is Heads => x !== null);
  return { key, label, values, total: total !== undefined ? total : known.length ? addHeads(...known) : null, difference };
}

function diffLine(key: string, label: string, a: CompareLine | (Heads | null)[], b: CompareLine): CompareLine {
  const av = Array.isArray(a) ? a : a.values;
  const at = Array.isArray(a) ? line("", "", a).total : a.total;
  const yearly = b.values.every((x) => x === null) && b.total !== null;
  return line(key, label, av.map((x, i) => (x && b.values[i] ? subHeads(x, b.values[i]!) : null)), true, yearly ? (at && b.total ? subHeads(at, b.total) : null) : undefined);
}

export function comparisons(periods: PeriodResult[], state: WorkingState): Comparison[] {
  const yearly = state.booksMode === "yearly";
  const yb = state.booksYear;
  const yearOf = (pick: (b: BookMonth | undefined) => Heads | null) => (yearly ? pick(yb) : undefined);
  const g1 = line("g1", "GSTR-1 + 1A net of credit notes", periods.map((p) => p.rows.net_after_1a ?? null));
  const g3 = line("g3", "GSTR-3B sales (3.1 a, b, c, e)", periods.map((p) => p.rows.g3_sales ?? null));
  const books = line("books", `Books: sales less credit notes, with exempt${yearly ? " (typed for the year)" : ""}`, periods.map((p) => periodBooks(state, p, bookNet)), false, yearOf(bookNet));
  const itc3b = line("itc3b", "GSTR-3B net ITC (4A less 4B, other than RCM)", periods.map((p) => p.rows.itc_net ?? null));
  const itc2b = line("itc2b", "GSTR-2B ITC available", periods.map((p) => p.rows.itc_2b ?? null));
  const itcBooks = line("itcBooks", "Books ITC", periods.map((p) => periodBooks(state, p, (b) => b?.itc ?? null)), false, yearOf((b) => b?.itc ?? null));
  const rev3b = line("rev3b", "GSTR-3B ITC reversed (4B)", periods.map((p) => p.rows.itc_rev ?? null));
  const revBooks = line("revBooks", "Books: ITC reversed by journal (credit to input tax ledgers)", periods.map((p) => periodBooks(state, p, (b) => b?.itcReversed ?? null)), false, yearOf((b) => b?.itcReversed ?? null));
  const rcm3b = line("rcm3b", "GSTR-3B 3.1(d)", periods.map((p) => p.rows.rcm_out ?? null));
  const rcmBooks = line("rcmBooks", "Books RCM", periods.map((p) => periodBooks(state, p, (b) => b?.rcm ?? null)), false, yearOf((b) => b?.rcm ?? null));
  return [
    {
      title: "Sales: GSTR-1 (with 1A), GSTR-3B and books",
      note: "Positive difference: more in the first one named",
      lines: [g1, g3, books, diffLine("g1_g3", "GSTR-1 – GSTR-3B", g1, g3), diffLine("g1_books", "GSTR-1 – books", g1, books), diffLine("g3_books", "GSTR-3B – books", g3, books)],
    },
    {
      title: "ITC other than RCM: GSTR-3B, GSTR-2B and books",
      note: "Positive difference: more ITC claimed in GSTR-3B",
      lines: [itc3b, itc2b, itcBooks, diffLine("itc3b_2b", "GSTR-3B – GSTR-2B", itc3b, itc2b), diffLine("itc3b_books", "GSTR-3B – books", itc3b, itcBooks)],
    },
    {
      title: "ITC reversed: GSTR-3B 4B and books",
      note: "Books ITC above is already net of these reversals. A reversal in the books but not in GSTR-3B goes to GSTR-9 table 7 (or 12 if reversed next year)",
      lines: [rev3b, revBooks, diffLine("rev_diff", "GSTR-3B – books", rev3b, revBooks)],
    },
    {
      title: "RCM: GSTR-3B and books",
      note: "Tax paid on reverse charge",
      lines: [rcm3b, rcmBooks, diffLine("rcm_diff", "GSTR-3B – books", rcm3b, rcmBooks)],
    },
  ];
}

// ── Books by rate (RATE WISE DETAILS OF SALES, books side) ──

export interface PeriodRates {
  period: string;
  // Books' net (sales less notes, with exempt) of the period
  booksNet: Heads | null;
  // GSTR-1 as corrected, by rate
  gstr1: RateTable | null;
  // The books by rate, as chosen
  rates: RateTable | null;
  same: boolean;
  // Same as GSTR-1 chosen but the books' total isn't GSTR-1's
  sameButDiffers: number | null;
  // Typed by rate but the rates don't add up to the books' total
  ratesDontAdd: number | null;
}

export function periodRates(state: WorkingState, periods: WorkPeriod[], detail: JobDetail | null): PeriodRates[] {
  const yearly = state.booksMode === "yearly";
  const all = periods.flatMap((p) => p.months);
  const list = yearly ? [{ key: YEAR_KEY, months: all }] : periods;
  return list.map(({ key: period, months }) => {
    // A quarter's books and rates are kept on its first month; months typed
    // or filled one by one are added up
    const entry = yearly ? state.bookRates?.[period] : mergeRates(months.map((m) => state.bookRates?.[m]));
    const book = yearly ? state.booksYear : sumBooks(months.map((m) => state.books[m]));
    const booksNet = bookNet(book);
    const g1 = gstr1Rates(detail, period, months);
    const rates = bookRatesOf(entry, g1);
    const g1Net = g1 ? rateTableTotal(g1).taxable : null;
    const ratesNet = rates ? rateTableTotal(rates).taxable : null;
    return {
      period,
      booksNet,
      gstr1: g1,
      rates,
      same: !!entry?.same,
      sameButDiffers: entry?.same && booksNet && g1Net !== null && Math.abs(booksNet.taxable - g1Net) > ROUND_OFF ? round2(booksNet.taxable - g1Net) : null,
      ratesDontAdd: !entry?.same && rates && booksNet && ratesNet !== null && Math.abs(booksNet.taxable - ratesNet) > ROUND_OFF ? round2(booksNet.taxable - ratesNet) : null,
    };
  });
}

function mergeRates(list: (BookRates | undefined)[]): BookRates | undefined {
  const given = list.filter((x): x is BookRates => !!x);
  if (!given.length) return undefined;
  if (given.every((x) => x.same)) return { same: true };
  return { rates: addRateTables(...given.map((x) => x.rates ?? null)) };
}

// Several months' books as one (a quarter)
export function sumBooks(list: (BookMonth | undefined)[]): BookMonth | undefined {
  const given = list.filter((x): x is BookMonth => !!x && Object.keys(x).length > 0);
  if (!given.length) return undefined;
  if (given.length === 1) return given[0];
  const out: BookMonth = {};
  for (const k of ["sales", "notes", "itc", "rcm", "itcReversed"] as const) {
    const h = given.map((b) => b[k]).filter((x): x is Heads => !!x);
    if (h.length) out[k] = addHeads(...h);
  }
  const ex = given.reduce((t, b) => t + (b.exempt ?? 0), 0);
  if (ex) out.exempt = round2(ex);
  return out;
}

// The books by rate for the year (null: not given for any period)
export function booksRatesYear(list: PeriodRates[]): RateTable | null {
  const given = list.filter((p) => p.rates);
  return given.length ? addRateTables(...given.map((p) => p.rates)) : null;
}

export { monthLabel };

// ── GSTR 9 WORKING: the firm's summary for the final check ──
// (the working's "GSTR 9 BASE WORKING" sheet: the returns, adjusted for last
// year's and next year's items, against the books; by head)

export interface BaseLine {
  label: string;
  h: Heads | null;
  strong?: boolean;
  difference?: boolean;
  // "less" lines are shown as they are and taken off
  sign?: 1 | -1;
}
export interface BaseSection {
  title: string;
  note: string;
  taxable: boolean;
  lines: BaseLine[];
}

const headsOf = (x: Values | null | undefined): Heads => ({ taxable: v(x ?? {}, "taxable"), igst: v(x ?? {}, "integrated"), cgst: v(x ?? {}, "central"), sgst: v(x ?? {}, "state"), cess: v(x ?? {}, "cess") });

export function baseWorking(values: Map<string, RowResult>, y: YearReturns, books: BooksYear, state: WorkingState): BaseSection[] {
  const g = (code: string) => headsOf(values.get(code)?.value);
  const prev = (code: string) => (state.portal?.prev?.rows?.[code] ? headsOf(state.portal.prev.rows[code]) : null);
  const zero = { ...ZERO };
  const hasBooks = books.months > 0;

  // Output
  const g1 = y.rows.net_after_1a ?? zero;
  const prevNet = prev("10") || prev("11") ? subHeads(prev("10") ?? zero, prev("11") ?? zero) : null;
  const nextNet = subHeads(g("10"), g("11"));
  const adjusted = addHeads(subHeads(g1, prevNet ?? zero), nextNet);
  const bookSales = addHeads(subHeads(books.total.sales, books.total.notes), { ...ZERO, taxable: books.total.exempt });
  const g3 = addHeads(y.b3.outward, y.b3.zeroRated, y.b3.nilExempt, y.b3.nonGst);
  const turnover9 = addHeads(subHeads(addHeads(g("4N"), g("5M")), addHeads(g("4G"), g("4G1"))), nextNet);

  // Input
  const itc4a = g("6A");
  const rev4b = y.b3.reversed;
  const net3b = subHeads(itc4a, rev4b);
  const a1 = g("6A1");
  const next13 = g("13");
  const next12 = g("12");
  const prev12 = prev("12");
  const adjustedItc = addHeads(subHeads(subHeads(net3b, a1), next12), next13, prev12 ?? zero);
  const bookItc = books.total.itc;
  const total6b = addHeads(g("6B-IP"), g("6B-CG"), g("6B-IS"));

  return [
    {
      title: "Output: returns adjusted for last year's and next year's items, against the books",
      note: "Taxable value and tax by head. Last year's items come from last year's GSTR-9 (tables 10 / 11); next year's from this year's tables 10 / 11.",
      taxable: true,
      lines: [
        { label: "Sales as per GSTR-3B (3.1 a, b, c, e)", h: g3 },
        { label: "Sales as per GSTR-1 + 1A, net of credit / debit notes and amendments", h: g1 },
        { label: "Difference GSTR-3B – GSTR-1", h: subHeads(g3, g1), difference: true },
        { label: "Less: last year's supplies declared in this year's returns (last year's GSTR-9 10 – 11)", h: prevNet, sign: -1 },
        { label: "Add: this year's supplies declared in next year's returns (tables 10 – 11)", h: nextNet },
        { label: "Turnover of the year as per the returns", h: adjusted, strong: true },
        { label: "Turnover as per the books (sales – notes + exempt)", h: hasBooks ? bookSales : null, strong: true },
        { label: "Difference returns – books", h: hasBooks ? subHeads(adjusted, bookSales) : null, difference: true },
        { label: "Total turnover as per GSTR-9 (5N + 10 – 11)", h: turnover9 },
        { label: "Difference GSTR-9 – books", h: hasBooks ? subHeads(turnover9, bookSales) : null, difference: true },
      ],
    },
    {
      title: "Input: ITC in GSTR-3B adjusted for last year's and next year's items, against the books",
      note: "6A1, 8C, 12 and 13 are as on the GSTR-9 tab. Books ITC is net of the ITC reversed in the books.",
      taxable: false,
      lines: [
        { label: "ITC availed in GSTR-3B (4A, = 6A)", h: itc4a },
        { label: "Less: ITC reversed in GSTR-3B (4B)", h: rev4b, sign: -1 },
        { label: "Net ITC as per GSTR-3B", h: net3b, strong: true },
        { label: "Less: last year's ITC taken this year (6A1)", h: a1, sign: -1 },
        { label: "Add back: last year's ITC reversed in this year's GSTR-3B (last year's GSTR-9 table 12)", h: prev12 },
        { label: "Less: this year's ITC reversed in next year's GSTR-3B (table 12)", h: next12, sign: -1 },
        { label: "Add: this year's ITC taken in next year's GSTR-3B (8C / 13)", h: next13 },
        { label: "ITC of the year as per the returns", h: adjustedItc, strong: true },
        { label: "ITC as per the books (net of reversals)", h: hasBooks ? bookItc : null, strong: true },
        { label: "of which ITC reversed in the books by journal", h: hasBooks ? books.total.itcReversed : null },
        { label: "Difference returns – books", h: hasBooks ? subHeads(adjustedItc, bookItc) : null, difference: true },
        { label: "GSTR-9 6B: inputs", h: g("6B-IP") },
        { label: "GSTR-9 6B: capital goods", h: g("6B-CG") },
        { label: "GSTR-9 6B: input services", h: g("6B-IS") },
        { label: "Total 6B (inputs + capital goods + input services, = 8B)", h: total6b, strong: true },
        { label: "Difference 6B – books", h: hasBooks ? subHeads(total6b, bookItc) : null, difference: true },
        { label: "ITC as per GSTR-2B (8A)", h: g("8A") },
        { label: "8D: 2B – (6B + 8C)", h: g("8D"), difference: true },
      ],
    },
    {
      title: "RCM",
      note: "Tax paid on reverse charge in GSTR-3B 3.1(d) against the books; ITC on it in 6C / 6D.",
      taxable: false,
      lines: [
        { label: "RCM tax as per GSTR-3B 3.1(d)", h: y.b3.rcmInward },
        { label: "RCM as per the books", h: hasBooks ? books.total.rcm : null },
        { label: "Difference GSTR-3B – books", h: hasBooks ? subHeads(y.b3.rcmInward, books.total.rcm) : null, difference: true },
        { label: "ITC on RCM (6C + 6D)", h: addHeads(g("6C"), g("6D")) },
      ],
    },
    {
      title: "Tax paid",
      note: "Table 9: payable as per GSTR-3B and paid in cash / through ITC.",
      taxable: false,
      lines: [
        { label: "Tax payable (table 9)", h: { taxable: 0, igst: v(values.get("9-IGST")?.value ?? {}, "payable"), cgst: v(values.get("9-CGST")?.value ?? {}, "payable"), sgst: v(values.get("9-SGST")?.value ?? {}, "payable"), cess: v(values.get("9-CESS")?.value ?? {}, "payable") } },
        { label: "Paid in cash", h: { taxable: 0, igst: v(values.get("9-IGST")?.value ?? {}, "cash"), cgst: v(values.get("9-CGST")?.value ?? {}, "cash"), sgst: v(values.get("9-SGST")?.value ?? {}, "cash"), cess: v(values.get("9-CESS")?.value ?? {}, "cash") } },
        { label: "Paid through ITC", h: { taxable: 0, igst: itcUsed(values.get("9-IGST")?.value ?? {}), cgst: itcUsed(values.get("9-CGST")?.value ?? {}), sgst: itcUsed(values.get("9-SGST")?.value ?? {}), cess: itcUsed(values.get("9-CESS")?.value ?? {}) } },
        { label: "Differential tax on next year's items (table 14)", h: { taxable: 0, igst: v(values.get("14A")?.value ?? {}, "payable"), cgst: v(values.get("14B")?.value ?? {}, "payable"), sgst: v(values.get("14C")?.value ?? {}, "payable"), cess: v(values.get("14D")?.value ?? {}, "payable") } },
      ],
    },
  ];
}
