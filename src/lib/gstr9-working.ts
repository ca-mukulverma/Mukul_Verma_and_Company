import { addHeads, addPayments, Gstr2bRead, Gstr3bRead, Heads, isNil, netSales, Payment3b, paymentUsable, round2, subHeads, totalTax, ZERO } from "@/lib/gst-read/types";
import { buildPeriod, DocRead, filedMonthly, markReclaims, monthLabel, PeriodResult, RowKey, sumRows } from "@/lib/gst-read/working";
import { bookRatesOf, claimedTotal, gstr1Rates, YEAR_KEY, type BookRates, type Hsn17Line, type JobDetail } from "@/lib/gstr9-detail";
import { docNo, purchaseKey, type AmendLine, type OneAImsPart, type PurchaseDoc } from "@/lib/gst-read/detail";
import { addRateTables, RateTable, rateTableTotal, ROUND_OFF, subRateTables } from "@/lib/gstr9-rates";
import { filed8c } from "@/lib/gst-read/gstr9";
import type { R9cState } from "@/lib/gstr9c";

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

// quarters: the quarters filed quarterly, set by hand on the job (null: from
// the returns). One whose monthly GSTR-3Bs are saved stays monthly: as a
// quarter, its first two months' 3Bs would be left out of the year
export function buildPartyPeriods(docs: DocRead[], first: string, last: string, quarters: string[] | null = null): PeriodResult[] {
  const periods: PeriodResult[] = [];
  for (let m = first; m <= last; ) {
    const quarterStart = ["04", "07", "10", "01"].includes(m.slice(5, 7));
    const end = addMonth(m, 2);
    const quarterly =
      quarterStart && end <= last && (quarters ? quarters.includes(m) && !filedMonthly(docs, [m, addMonth(m, 1), end]) : docs.some((d) => d.read.form === "GSTR3B" && d.read.quarterly && d.read.month === end));
    const months = quarterly ? [m, addMonth(m, 1), end] : [m];
    periods.push(buildPeriod({ start: m, months, quarterly, docs: docs.filter((d) => months.includes(d.read.month)), gstr1: null, gstr3b: null }));
    m = addMonth(m, months.length);
  }
  markReclaims(periods);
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
  // RCM output: the liability on inward supplies under reverse charge, with
  // the taxable value (GSTR-3B 3.1(d), GSTR-9 4G)
  rcmOut?: Heads;
  // RCM input: the ITC taken on that tax (GSTR-3B 4A(2) + 4A(3), GSTR-9 6C,
  // 6D and 6F); tax only, kept apart from the ITC above
  rcmIn?: Heads;
  // Before RCM was split into output and input (read as rcmOut)
  rcm?: Heads;
  // ITC reversed in the books by journal (a credit to an input tax ledger
  // other than a purchase return); already taken off itc, shown to match
  // GSTR-3B 4B and GSTR-9 table 7 / 12
  itcReversed?: Heads;
}

// A figure added to the books by hand, apart from what was typed or taken
// from the returns (a sale left out of the books, an expense's ITC booked
// late…), with the reason it is added. Kept as its own line so the books
// working shows it and why; added on top of the period's books (key: the
// period's first month, or "year" for books typed for the year)
export const BOOK_ADD_GROUPS = ["sales", "notes", "exempt", "itc", "itcReversed", "rcmOut", "rcmIn"] as const;
export type BookAddGroup = (typeof BOOK_ADD_GROUPS)[number];
export const BOOK_ADD_LABELS: Record<BookAddGroup, string> = {
  sales: "Sales",
  notes: "Credit notes less debit notes",
  exempt: "Exempt / nil / non-GST",
  itc: "ITC (other than RCM)",
  itcReversed: "ITC reversed by journal",
  rcmOut: "RCM output (liability)",
  rcmIn: "RCM input (ITC on RCM)",
};
// The heads each group has: taxable value only, tax only, or both
export const BOOK_ADD_HEADS: Record<BookAddGroup, (keyof Heads)[]> = {
  sales: ["taxable", "igst", "cgst", "sgst", "cess"],
  notes: ["taxable", "igst", "cgst", "sgst", "cess"],
  exempt: ["taxable"],
  itc: ["igst", "cgst", "sgst", "cess"],
  itcReversed: ["igst", "cgst", "sgst", "cess"],
  rcmOut: ["taxable", "igst", "cgst", "sgst", "cess"],
  rcmIn: ["igst", "cgst", "sgst", "cess"],
};
export interface BookAdd {
  id: string;
  key: string;
  group: BookAddGroup;
  h: Heads;
  reason: string;
  by: string;
  at: string;
  // Made by the app from a tick on the Next year tab (not typed): earlier
  // years' ITC taken this year taken out (6A1), or this year's ITC taken
  // next year added (8C / 13); with the bills it is made of
  auto?: "prev" | "next";
  bills?: { d: string; n: string; nm: string; g: string; m: string; h: Heads }[];
}

// The books' ITC adjusted for the 2B bills ticked on the Next year tab, one
// line per period: (prev) earlier years' bills claimed in this year's 3B
// (6A1) taken out, as the books of this year don't have them; (next) this
// year's bills claimed in next year's 3B (8C / 13) added, as they are this
// year's purchases. Worked out afresh from the ticks, never saved
export function autoBookAdds(state: WorkingState, detail: JobDetail | null, periods: WorkPeriod[]): BookAdd[] {
  const adj = state.booksAdjust;
  if (!detail || !adj || (!adj.prev && !adj.next) || !periods.length) return [];
  const yearly = state.booksMode === "yearly";
  const keyOf = (month: string) => (yearly ? YEAR_KEY : (periods.find((p) => p.months.includes(month)) ?? (month < periods[0].key ? periods[0] : periods[periods.length - 1])).key);
  const out: BookAdd[] = [];
  const make = (which: "prev" | "next", docs: PurchaseDoc[], ticked: string[] | undefined, monthOf: (d: PurchaseDoc) => string, sign: 1 | -1, reason: (n: number) => string) => {
    const on = adj[which];
    if (!on) return;
    const set = new Set(ticked ?? []);
    const byKey = new Map<string, PurchaseDoc[]>();
    for (const d of docs) {
      if (!set.has(purchaseKey(d))) continue;
      const k = keyOf(monthOf(d));
      byKey.set(k, [...(byKey.get(k) ?? []), d]);
    }
    for (const [key, list] of byKey) {
      const tax = addHeads(...list.map((d) => ({ ...d.h, taxable: 0 })));
      const h = sign === 1 ? tax : subHeads(ZERO, tax);
      if (isNil(h, 0.01)) continue;
      out.push({ id: `auto-${which}-${key}`, key, group: "itc", h, reason: reason(list.length), by: on.by, at: on.at, auto: which, bills: list.map((d) => ({ d: d.d, n: d.n, nm: d.nm, g: d.g, m: d.m, h: { ...d.h, taxable: 0 } })) });
    }
  };
  make("prev", detail.gstr2b.prevYear, state.claimed?.prev, (d) => d.m, -1, (n) => `Earlier years' ITC claimed in this year's GSTR-3B (GSTR-9 6A1), taken out of the books' ITC: ${n} bill(s) of earlier years in this year's GSTR-2B, ticked as claimed (Next year tab)`);
  make("next", detail.gstr2b.nextYear, state.claimed?.next, (d) => d.d.slice(0, 7), 1, (n) => `This year's ITC claimed in next year's GSTR-3B (GSTR-9 8C / 13), added to the books' ITC: ${n} bill(s) of this year in next year's GSTR-2B, ticked as claimed (Next year tab)`);
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export const COLS = ["taxable", "integrated", "central", "state", "cess", "payable", "cash", "itc", "itcIntegrated", "itcCentral", "itcState", "itcCess", "paid", "interest", "penalty", "fee"] as const;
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

export interface Itc6bBill {
  k: string;
  no: string;
  party?: string;
  g?: string;
  d: string;
  t: "cg" | "is";
  v: Values;
  in2b: "year" | "next" | "none";
  m?: string;
  nk?: string;
}

// 6B capital goods and input services from the books: bills of this year's
// 2B not ticked as claimed next year. Kept within the 3B ITC less 6A1, head by
// head (scaled down together when more), so 6B inputs is never below nil.
export function itc6bOf(state: WorkingState, avail: Values): { cg: Values; is: Values; booked: { cg: Values; is: Values }; over: boolean; late: Values } {
  const x = state.itc6b;
  const late = new Set(x?.late ?? []);
  const sum = (list: Itc6bBill[]) => {
    const o: Values = {};
    for (const b of list) for (const col of TAX) o[col] = (o[col] ?? 0) + (b.v[col] ?? 0);
    return o;
  };
  const booked = x?.list
    ? { cg: sum(x.list.filter((b) => b.t === "cg" && b.in2b === "year" && !late.has(b.k))), is: sum(x.list.filter((b) => b.t === "is" && b.in2b === "year" && !late.has(b.k))) }
    : { cg: x?.cg ?? {}, is: x?.is ?? {} };
  const lateV = x?.list ? sum(x.list.filter((b) => b.in2b === "year" && late.has(b.k))) : {};
  const cg: Values = {};
  const is: Values = {};
  let over = false;
  for (const col of TAX) {
    const a = Math.max(avail[col] ?? 0, 0);
    const c = booked.cg[col] ?? 0;
    const i = booked.is[col] ?? 0;
    if (c + i > a + 0.5 && c + i > 0) {
      over = true;
      const f = a / (c + i);
      cg[col] = Math.round(c * f * 100) / 100;
      is[col] = Math.round((a - cg[col]!) * 100) / 100;
    } else {
      if (c) cg[col] = c;
      if (i) is[col] = i;
    }
  }
  return { cg, is, booked, over, late: lateV };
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
  // Where the books came from: Tally, or the returns themselves (when the
  // books match them); companies: Tally's
  // branch: supplies to and from the firm's other GSTINs in them (Tally)
  booksSource?: { kind: "tally" | "returns"; at: string; by: string; companies: string[]; branch?: { sales: Heads; itc: Heads } } | null;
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
  // GSTR-1A by rate, month by month (by the period's first month), B2B and
  // B2C apart. B2B not typed: the 1A zip's; B2C not typed: no rate yet
  oneAMonths?: Record<string, OneAEntry>;
  // Before it was kept by month: GSTR-1A typed by rate for the year; when given, it replaces the
  // zip's B2B and the PDF's remainder in the rate-wise working
  oneAByRate?: RateTable | null;
  // 6B capital goods and input services from the books, for bills found in
  // the year's GSTR-2B (filled with the books from Tally)
  // 6B capital goods / input services from the books (docs/GSTR9.md table 6):
  // the bills, where each is in the 2Bs, and those of this year's 2B ticked
  // as claimed in next year's 3B (they go to 8C / 13, not 6B)
  itc6b?: {
    cg: Values;
    is: Values;
    bills: { cg: number; is: number };
    notIn2b: { cg: Values; is: Values; count: number };
    list?: Itc6bBill[];
    late?: string[];
    at: string;
    by: string;
  } | null;
  // Comments on the GSTR 9 summary's lines (by line key), mostly on the
  // differences: shown on the summary, its PDF and Excel
  baseNotes?: Record<string, string>;
  // Everything other than HSN finalised (then HSN is checked by Claude)
  // table9: tax payable of table 9 is that of 4N. Without it, marked final when
  // it was GSTR-3B's: kept as it was marked (see payable9)
  final?: { at: string; by: string; table9?: "4N" } | null;
  // HSN from the stock items sold in the books (filled from Tally)
  booksHsn?: { hsn: string; rate: string; taxable: number; qty: number }[] | null;
  // Claude's HSN (table 17) answer brought in
  hsnClaude?: { at: string; by: string; notes?: string } | null;
  // Claude's review of the whole working: the points to act on
  claudeReview?: { at: string; by: string; summary?: string; points: ReviewPoint[] } | null;
  // Figures added to the books by hand, each with its reason (BookAdd)
  bookAdds?: BookAdd[];
  // Ticks on the Next year tab: adjust the books' ITC for the earlier
  // years' ITC taken this year (prev, out) and this year's ITC taken next
  // year (next, in): autoBookAdds
  booksAdjust?: { prev?: { by: string; at: string } | null; next?: { by: string; at: string } | null } | null;
  // Earlier years' entries in this year's GSTR-1 that staff chose to leave
  // in it (EarlierGroup.id): every other one is taken out (earlierItems)
  earlierKeep?: Record<string, { by: string; at: string }>;
  // Last year's GSTR-9 tables 10 / 11 not found in this year's GSTR-1
  // (EarlierItems.rest): left in by staff. Not set: reduced (the usual)
  prevKeep?: { by: string; at: string } | null;
  // GSTR-9C: figures typed, reasons and its own final mark (lib/gstr9c.ts)
  r9c?: R9cState | null;
  // autoBookAdds, worked out by the page (never saved)
  autoBookAdds?: BookAdd[];
  // Set on the copy withBookAdds makes (never saved): the additions are in
  // books / booksYear already
  addsIn?: boolean;
}

// The additions that count: those of the way the books are typed (for the
// year, or by period)
export const activeBookAdds = (state: WorkingState): BookAdd[] => [...(state.bookAdds ?? []), ...(state.autoBookAdds ?? [])].filter((a) => (state.booksMode === "yearly" ? a.key === YEAR_KEY : a.key !== YEAR_KEY));

function addToBook(b: BookMonth | undefined, a: BookAdd): BookMonth {
  const out: BookMonth = { ...(b ?? {}) };
  if (a.group === "exempt") out.exempt = round2((out.exempt ?? 0) + a.h.taxable);
  else out[a.group] = addHeads(out[a.group], a.h);
  return out;
}

// The books with the additions in: what every working, comparison and
// export uses (the Books tab edits the books without them)
export function withBookAdds(state: WorkingState): WorkingState {
  if (state.addsIn) return state;
  const adds = activeBookAdds(state);
  if (!adds.length) return { ...state, addsIn: true };
  const books = { ...state.books };
  let booksYear = state.booksYear;
  for (const a of adds) {
    if (a.key === YEAR_KEY) booksYear = addToBook(booksYear, a);
    else books[a.key] = addToBook(books[a.key], a);
  }
  return { ...state, books, booksYear, addsIn: true };
}

// The additions of some groups added up (null: none)
export function bookAddsOf(state: WorkingState, groups: BookAddGroup[], sign: Partial<Record<BookAddGroup, 1 | -1>> = {}): { h: Heads; reasons: string[] } | null {
  const list = activeBookAdds(state).filter((a) => groups.includes(a.group));
  if (!list.length) return null;
  let h: Heads = { ...ZERO };
  for (const a of list) {
    const x = a.group === "exempt" ? { ...ZERO, taxable: a.h.taxable } : a.h;
    h = (sign[a.group] ?? 1) === 1 ? addHeads(h, x) : subHeads(h, x);
  }
  return { h, reasons: list.map((a) => a.reason) };
}

export interface TaxHeadsFix {
  igst: number;
  cgst: number;
  sgst: number;
}
export interface VoucherReview {
  // "leave": not for GST (set-off, tax payment, wrong ledger); "include":
  // taken as the ledgers say; "sales" / "note": taken as that; "rcm": RCM
  // through a clearing ledger, taken as RCM
  treat?: "leave" | "include" | "sales" | "note" | "rcm";
  // Tax heads as corrected (CGST / SGST / IGST) and accepted by staff, for the
  // sale / note and for the ITC of the voucher apart; "keep": as entered
  sides?: { sales?: TaxHeadsFix | "keep"; itc?: TaxHeadsFix | "keep" };
  // The voucher's tax is all on this side: a tax line posted to the other
  // side's ledger (SGST of a purchase in Output SGST) is taken with it
  move?: "sales" | "itc";
  // Decisions saved before the sides were kept apart: one correction for the
  // whole voucher (used only where it can belong to one side), or a no to all
  fix?: TaxHeadsFix;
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
  // The financial year in the PDF (2025 = FY 2025-26), when found
  fy?: number | null;
}

// The year of a portal GSTR-9 PDF by the portal's own name for it
// (GSTR9_<GSTIN>_032026.pdf is FY 2025-26)
export function fyOfPortalName(fileName: string): number | null {
  const m = fileName.match(/GSTR-?9C?_[0-9A-Z]{15}_03(20\d{2})/i);
  return m ? Number(m[1]) - 1 : null;
}

// Whether a portal GSTR-9 PDF is of another year than its place is for: this
// year's system-computed, or last year's filed. Its own year tells, else its
// name; neither known, it is not said to be wrong
export function portalYearWrong(which: "system" | "prev", read: { fileName: string; fy?: number | null }, jobFy: number): boolean {
  const year = read.fy ?? fyOfPortalName(read.fileName);
  return year !== null && year !== (which === "system" ? jobFy : jobFy - 1);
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

export interface OneAEntry {
  b2b?: RateTable;
  b2c?: RateTable;
}

export const emptyState = (): WorkingState => ({ books: {}, overrides: {}, notes: {} });

// A month of the books saved before RCM was split: its RCM was the tax
// paid on reverse charge, i.e. the output side
function splitRcm(b: BookMonth | undefined): BookMonth | undefined {
  if (!b || !b.rcm) return b;
  const { rcm, ...rest } = b;
  return { ...rest, rcmOut: rest.rcmOut ?? rcm };
}

// Last year's GSTR-9 read before its 8C was found by the start of its label
// has 8D's figure there: put right from 8A, 8B and 8D
function withLast8c(portal: NonNullable<WorkingState["portal"]>): NonNullable<WorkingState["portal"]> {
  const rows = portal.prev?.rows;
  const right = rows && filed8c(rows);
  return right ? { ...portal, prev: { ...portal.prev!, rows: { ...rows, "8C": right } } } : portal;
}

// jobFy: the year of the GSTR-9. A portal PDF of another year read into it is
// left out (last year's 6A is not this year's), so the right file is read
export function readState(raw: unknown, jobFy: number | null): WorkingState {
  const s = (raw && typeof raw === "object" ? raw : {}) as Partial<WorkingState>;
  const ofYear = (which: "system" | "prev") => {
    const read = s.portal?.[which];
    return read && jobFy != null && portalYearWrong(which, read, jobFy) ? null : read;
  };
  return {
    books: Object.fromEntries(Object.entries(s.books ?? {}).map(([k, b]) => [k, splitRcm(b) ?? {}])),
    overrides: s.overrides ?? {},
    notes: s.notes ?? {},
    booksMode: s.booksMode === "yearly" ? "yearly" : "monthly",
    booksYear: splitRcm(s.booksYear) ?? {},
    bookRates: s.bookRates ?? {},
    booksSource: s.booksSource ?? null,
    hsn: Array.isArray(s.hsn) ? s.hsn : null,
    claimed: s.claimed ?? {},
    issues: s.issues ?? {},
    review: s.review ?? {},
    portal: withLast8c(s.portal ? { ...s.portal, system: ofYear("system"), prev: ofYear("prev") } : {}),
    oneARate: s.oneARate ?? null,
    oneAByRate: s.oneAByRate && Object.keys(s.oneAByRate).length ? s.oneAByRate : null,
    oneAMonths: s.oneAMonths ?? {},
    table8a: s.table8a ?? null,
    baseNotes: s.baseNotes ?? {},
    itc6b: s.itc6b ?? null,
    final: s.final ?? null,
    booksHsn: Array.isArray(s.booksHsn) ? s.booksHsn : null,
    hsnClaude: s.hsnClaude ?? null,
    claudeReview: s.claudeReview ?? null,
    bookAdds: Array.isArray(s.bookAdds) ? s.bookAdds : [],
    booksAdjust: s.booksAdjust ?? null,
    earlierKeep: s.earlierKeep ?? {},
    prevKeep: s.prevKeep ?? null,
    r9c: s.r9c ?? null,
  };
}

export const COL_LABELS: Record<Col, string> = {
  taxable: "Taxable value",
  integrated: "Integrated tax",
  central: "Central tax",
  state: "State / UT tax",
  cess: "Cess",
  payable: "Tax payable",
  cash: "Paid in cash",
  itc: "Paid through ITC",
  itcIntegrated: "ITC used: Integrated tax",
  itcCentral: "ITC used: Central tax",
  itcState: "ITC used: State / UT tax",
  itcCess: "ITC used: Cess",
  paid: "Paid",
  interest: "Interest",
  penalty: "Penalty",
  fee: "Late fee / others",
};

// Tax heads always in this order: IGST, CGST, SGST, cess
const TV: Col[] = ["taxable", "integrated", "central", "state", "cess"];
const TAX: Col[] = ["integrated", "central", "state", "cess"];
// Table 9: paid through ITC by the credit used, as on the portal
const PAY: Col[] = ["payable", "cash", "itcIntegrated", "itcCentral", "itcState", "itcCess"];
const PAY_CASH: Col[] = ["payable", "cash"];
const PAID: Col[] = ["payable", "paid"];
const DEMAND: Col[] = ["integrated", "central", "state", "cess", "interest", "penalty", "fee"];

// Heads (the readers' shape) in the portal's columns
export const toValues = (h: Heads | null | undefined, withTaxable = true): Values =>
  h ? { ...(withTaxable && { taxable: h.taxable }), integrated: h.igst, central: h.cgst, state: h.sgst, cess: h.cess } : {};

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
    // Reversed earlier and taken back (4D(1), or worked out): part of 4A(5)
    reclaimed: Heads;
    ineligible: Heads;
  };
  // Reverse charge liability (3.1(d)) of each GSTR-3B, for its rate
  rcmPeriods?: { start: string; h: Heads }[];
  // Periods with ITC reclaimed. workedOut: 4D(1) is nil or not read, the 3B's
  // ITC is more than its 2B by what an earlier 3B reversed
  reclaims?: { start: string; h: Heads; workedOut: boolean }[];
  // GSTR-3B table 6.1 for the year: tax payable and how it was paid, with
  // interest and late fee. Payable of a GSTR-3B whose 6.1 isn't read is its
  // 3.1 (a), (b) and (d); its payment is not known
  paid: Payment3b;
  // Periods whose GSTR-3B 6.1 isn't read (read before it was, or not found)
  missingPaid: string[];
  // Periods whose GSTR-3B / GSTR-2B is not saved
  missing3b: string[];
  missing2b: string[];
  // Each period's amendments as per the GSTR-1 / 1A PDFs (net differential),
  // and the months whose GSTR-1 PDF is saved: split by the year of the
  // documents amended in amendSplit
  amendments?: { start: string; months: string[]; pdf: Heads; pdfMonths: string[] }[];
  // Months whose GSTR-1 is a nil return (its PDF shows nil, or marked so):
  // no GSTR-1 JSON exists on the portal for them
  nilGstr1?: string[];
  // IFF months (a quarterly filer's first two months) whose IFF PDF shows
  // invoices: their JSON is needed for rate-wise, as the quarter's GSTR-1
  // JSON holds only the invoices of its own return
  iff?: { month: string; h: Heads }[];
  // Months whose GSTR-1A PDF saved is the combined GSTR-1 + 1A one (not used)
  combined1a?: string[];
  // GSTR-1A as per its PDF, period by period (periods with any 1A): net,
  // amendments (amendB2c: the B2C part, where known), B2B and notes (credit
  // less debit). noPdf: only its zip / JSON is saved, or only marked filed
  oneAPdf?: { start: string; months: string[]; net: Heads; amend: Heads; b2b: Heads; notes: Heads; amendB2c?: Heads; noPdf?: boolean }[];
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
  const reclaims = periods.filter((p) => p.rows.itc_recl && !isNil(p.rows.itc_recl, 0.01)).map((p) => ({ start: p.start, h: p.rows.itc_recl!, workedOut: !!p.reclaimWorkedOut }));
  return {
    rows: sumRows(periods),
    reclaims,
    rcmPeriods: withPeriod.filter((x) => !isNil(x.read.rcmInward, 0.01)).map((x) => ({ start: x.start, h: x.read.rcmInward })),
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
      reclaimed: addHeads(...reclaims.map((x) => x.h)),
      ineligible: sum((r) => r.itc.ineligible),
    },
    paid: addPayments(...reads3b.map((r) => (paymentUsable(r) ? r.payment : payableOnly(r)))),
    missingPaid: withPeriod.filter((x) => !paymentUsable(x.read)).map((x) => x.start),
    missing3b: periods.filter((p) => !p.files.some((f) => f.kind === "GSTR3B_PDF" && f.docId)).map((p) => p.start),
    missing2b: periods.filter((p) => p.files.some((f) => f.kind === "GSTR2B_JSON" && !f.docId)).map((p) => p.start),
    nilGstr1: periods.flatMap((p) => p.files.filter((f) => f.kind === "GSTR1_JSON" && f.nilReturn).map((f) => f.month)),
    iff: iffMonths(periods, docs),
    combined1a: periods.flatMap((p) => p.combined1a ?? []),
    oneAPdf: periods
      .filter((p) => p.rows.a_net || p.rows.a_b2b || p.files.some((f) => f.kind === "GSTR1A_PDF" && f.state === "missing"))
      .map((p) => ({ start: p.start, months: p.months, net: p.rows.a_net ?? { ...ZERO }, amend: p.rows.a_amend ?? { ...ZERO }, b2b: p.rows.a_b2b ?? { ...ZERO }, notes: subHeads(p.rows.a_cn ?? ZERO, p.rows.a_dn ?? ZERO), ...(p.rows.a_amend_b2c && { amendB2c: p.rows.a_amend_b2c }), ...(p.files.some((f) => f.kind === "GSTR1A_PDF" && (f.state === "missing" || (f.docId && byId.get(f.docId) && byId.get(f.docId)!.source !== "PDF"))) && { noPdf: true }) })),
    amendments: periods.map((p) => ({
      start: p.start,
      months: p.months,
      // GSTR-1's own: the portal nets GSTR-1A's amendments into 4A / 4B
      pdf: addHeads(p.rows.g1_amend),
      pdfMonths: p.files.filter((f) => f.kind === "GSTR1_PDF" && f.state === "ok").map((f) => f.month),
    })),
  };
}

// The IFF PDFs of the year's months with invoices in them (latest read of a
// month), net of notes
function iffMonths(periods: PeriodResult[], docs: DocRead[]): { month: string; h: Heads }[] {
  const months = new Set(periods.flatMap((p) => p.months));
  const latest = new Map<string, DocRead>();
  for (const d of docs) {
    const r = d.read;
    if (r.form !== "IFF" || r.source !== "PDF" || !months.has(r.month)) continue;
    const was = latest.get(r.month);
    if (!was || was.createdAt < d.createdAt) latest.set(r.month, d);
  }
  return [...latest.entries()]
    .map(([month, d]) => ({ month, h: d.read.form === "IFF" ? netSales(d.read.rows) : { ...ZERO } }))
    .filter((x) => !isNil(x.h, 0.01))
    .sort((a, b) => a.month.localeCompare(b.month));
}

// ── GSTR-1A in the rate-wise working ──
// Month by month, B2B and B2C apart. The portal's GSTR-1A zip (IMS outward
// file) gives the B2B: new invoices and notes, and amended ones, read by
// rate. The rest of the 1A PDF (B2C, exempt…) has no rate anywhere: staff
// type it by rate for each month a 1A was filed. Where the zip's figures
// aren't the PDF's it is flagged, and the B2B can be typed too.

export interface OneAZip {
  start: string;
  months: string[];
  // amend: B2B amendments, the change; null: not known (the PDF was read
  // before its B2C amendments were kept apart, or an original isn't read)
  pdf: { b2b: Heads; notes: Heads; amend: Heads | null };
  zip: { b2b: Heads; notes: Heads; amend: Heads };
  // zip – PDF
  diff: { b2b: Heads; notes: Heads; amend: Heads };
  differs: boolean;
  // Amended documents in the zip, and those whose original isn't read
  amended: number;
  amendUnread: number;
}
export interface OneAPeriod {
  start: string;
  // json: a full 1A JSON is read, everything is by rate already; zip: the
  // B2B is; none: neither
  source: "json" | "zip" | "none";
  // No GSTR-1A PDF to compare with
  noPdf: boolean;
  zip: OneAZip | null;
  // The zip's B2B by rate, amendments too
  zipRates: RateTable | null;
  // As per the PDF, net: B2B with its amendments, and the rest (B2C, exempt…)
  pdfB2b: Heads;
  pdfB2c: Heads;
  // Typed by rate (null: not typed)
  b2b: RateTable | null;
  b2c: RateTable | null;
  // Typed less the PDF's (null: not typed, or no PDF)
  b2bDiff: Heads | null;
  b2cDiff: Heads | null;
  // Not by rate anywhere (null: nothing)
  open: Heads | null;
  // What goes into the rate-wise working: added, and taken out of the
  // figures read (the zip's, where the B2B is typed)
  extra: RateTable | null;
  less: RateTable | null;
}
export interface OneAWorking {
  periods: OneAPeriod[];
  // Every period's open figures together
  rest: Heads | null;
  // Periods whose zip is read, against the PDF
  zip: OneAZip[];
  // The zips' B2B of the year by rate (in the rate-wise figures read)
  zipRates: RateTable | null;
  // A zip was read before its B2B, notes and amendments were kept apart
  readAgain: boolean;
  // Typed by rate for the whole year (before it was kept by month)
  typed: RateTable | null;
  extra: RateTable | null;
  less: RateTable | null;
}

const someHead = (h: Heads, tol = 1) => Math.abs(h.taxable) >= tol || Math.abs(h.igst) >= tol || Math.abs(h.cgst) >= tol || Math.abs(h.sgst) >= tol || Math.abs(h.cess) >= tol;
const givenRates = (t: RateTable | null | undefined): RateTable | null => (t && Object.keys(t).length ? t : null);

export function oneAPeriods(y: YearReturns | null | undefined, detail: JobDetail | null, state: Pick<WorkingState, "oneAMonths" | "oneARate">): OneAPeriod[] {
  const jsonMonths = detail?.gstr1.oneAMonths ?? [];
  const ims = detail?.gstr1.oneAIms ?? {};
  const parts = detail?.gstr1.oneAImsParts ?? {};
  return (y?.oneAPdf ?? []).map((p) => {
    const noPdf = !!p.noPdf;
    const months = p.months.filter((m) => ims[m]);
    const source = p.months.some((m) => jsonMonths.includes(m)) ? "json" : months.length ? "zip" : "none";
    const got = source === "zip" ? months.map((m) => parts[m]).filter((x): x is OneAImsPart => !!x) : [];
    // SEZ and deemed exports are B2B in the zip, exports in the PDF
    const invoices = addHeads(p.b2b, ...got.map((x) => x.sez));
    const amendB2b = subHeads(p.amend, p.amendB2c ?? ZERO);
    const pdfB2b = addHeads(subHeads(invoices, p.notes), amendB2b);
    const pdfB2c = subHeads(p.net, pdfB2b);
    let zip: OneAZip | null = null;
    if (source === "zip" && got.length === months.length) {
      const z = { b2b: addHeads(...got.map((x) => x.b2b)), notes: addHeads(...got.map((x) => x.notes)), amend: addHeads(...got.map((x) => x.amend)) };
      const amendUnread = got.reduce((n, x) => n + (x.amendUnread ?? 0), 0);
      const amendKnown = !noPdf && !!p.amendB2c && !amendUnread && got.every((x) => x.amend);
      const nil = { ...ZERO };
      const diff = noPdf ? { b2b: nil, notes: nil, amend: nil } : { b2b: subHeads(z.b2b, invoices), notes: subHeads(z.notes, p.notes), amend: amendKnown ? subHeads(z.amend, amendB2b) : nil };
      zip = {
        start: p.start,
        months: p.months,
        pdf: { b2b: invoices, notes: p.notes, amend: noPdf || !p.amendB2c ? null : amendB2b },
        zip: z,
        diff,
        differs: someHead(diff.b2b) || someHead(diff.notes) || someHead(diff.amend),
        amended: got.reduce((n, x) => n + (x.amended ?? 0), 0),
        amendUnread,
      };
    }
    const zipRates = got.length ? addRateTables(...got.map((x) => x.rates)) : null;
    const entry = source === "json" ? undefined : state.oneAMonths?.[p.start];
    const b2b = givenRates(entry?.b2b);
    const b2c = givenRates(entry?.b2c);
    // B2B not by rate: what the zip lacks of the PDF's invoices and notes
    // (its amendments are read with it), or all of it without a zip
    const b2bLeft = source === "zip" ? subHeads(subHeads(invoices, p.notes), addHeads(...months.map((m) => ims[m]))) : pdfB2b;
    const left = source === "json" ? { ...ZERO } : addHeads(b2b ? ZERO : b2bLeft, b2c ? ZERO : pdfB2c);
    const open = isNil(left, 0.01) ? null : left;
    const atRate = open && state.oneARate ? { [state.oneARate]: { sales: open, notes: { ...ZERO } } } : null;
    const extra = b2b || b2c || atRate ? addRateTables(b2b, b2c, atRate) : null;
    return {
      start: p.start,
      source,
      noPdf,
      zip,
      zipRates,
      pdfB2b,
      pdfB2c,
      b2b,
      b2c,
      b2bDiff: b2b && !noPdf ? subHeads(rateTableTotal(b2b), pdfB2b) : null,
      b2cDiff: b2c && !noPdf ? subHeads(rateTableTotal(b2c), pdfB2c) : null,
      open,
      extra,
      less: b2b ? zipRates : null,
    };
  });
}

export function oneAWorking(y: YearReturns, detail: JobDetail | null, state: WorkingState): OneAWorking {
  const periods = oneAPeriods(y, detail, state);
  const left = addHeads(...periods.map((p) => p.open));
  const rest = Math.abs(left.taxable) >= 1 || Math.abs(left.igst + left.cgst + left.sgst) >= 1 || periods.some((p) => p.open && someHead(p.open)) ? left : null;
  const some = (list: (RateTable | null)[]) => (list.some(Boolean) ? addRateTables(...list) : null);
  const zipRates = some(periods.map((p) => p.zipRates));
  const typed = givenRates(state.oneAByRate);
  const parts = detail?.gstr1.oneAImsParts;
  return {
    periods,
    rest,
    zip: periods.flatMap((p) => (p.zip ? [p.zip] : [])),
    zipRates,
    readAgain: periods.some((p) => p.source === "zip" && !p.zip) || Object.values(parts ?? {}).some((x) => !x.amend),
    typed,
    extra: typed ?? some(periods.map((p) => p.extra)),
    less: typed ? zipRates : some(periods.map((p) => p.less)),
  };
}

// ── Amendments by the year of the document amended ──
// An amendment belongs to the year of the invoice or note it amends: this
// year's go to 4K / 4L; an earlier year's stay out of table 4 (they are that
// year's GSTR-9 tables 10 / 11), as the portal fills it. The GSTR-1 PDF gives
// only a period's net differential; the JSONs give each document amended,
// with the original's date, and the change where the original's return is
// read (always for this year's documents). So: this year's = the change of
// this year's documents; earlier years' = the PDF less that.

export interface AmendSplit {
  // This year's documents' change, net
  thisYear: Heads;
  // The same as the portal shows it: document by document, what went up (4K)
  // and what came down (4L)
  up: Heads;
  down: Heads;
  // Earlier years' documents: paid through this year's GSTR-3B (table 9),
  // not in table 4
  earlier: Heads;
  // The same by period (start → change), where known
  earlierByPeriod: Record<string, Heads>;
  // The earlier years' documents amended
  earlierLines: AmendLine[];
  // Periods not split (all kept in 4K / 4L), and why
  unsplit: { start: string; why: string }[];
  // Periods with earlier years' amendments but no GSTR-1 PDF: their change
  // (and so table 9's gap) isn't known
  noPdf: string[];
  // The JSONs were read before amendments were kept: read them again
  readAgain: boolean;
}

const fyOfDate = (iso: string) => (Number(iso.slice(5, 7)) >= 4 ? Number(iso.slice(0, 4)) : Number(iso.slice(0, 4)) - 1);

export function amendSplit(y: YearReturns, detail: JobDetail | null): AmendSplit {
  const out: AmendSplit = { thisYear: { ...ZERO }, up: { ...ZERO }, down: { ...ZERO }, earlier: { ...ZERO }, earlierByPeriod: {}, earlierLines: [], unsplit: [], noPdf: [], readAgain: false };
  const list = y.amendments ?? [];
  if (!list.length) {
    // A year read before the periods' amendments were kept: as before
    out.thisYear = addHeads(y.rows.g1_amend);
    out.up = positivePart(out.thisYear);
    out.down = negativePart(out.thisYear);
    return out;
  }
  // A period's change: by document when the documents add up to it
  const take = (h: Heads, lines: AmendLine[] = []) => {
    out.thisYear = addHeads(out.thisYear, h);
    const changes = lines.map((l) => l.change ?? ZERO);
    const parts = changes.length && isNil(subHeads(addHeads(...changes), h), 1) ? changes : [h];
    out.up = addHeads(out.up, ...parts.map(positivePart));
    out.down = addHeads(out.down, ...parts.map(negativePart));
  };
  const fy = Number(list[0].start.slice(0, 4));
  const all = detail?.gstr1.amendments;
  for (const p of list) {
    // GSTR-1A's amended documents are in 4A / 4B (oneAAmend), not here
    const lines = (all ?? []).filter((l) => p.months.includes(l.filed) && !l.oneA);
    const hasPdf = !isNil(p.pdf, 0.01);
    if (!detail || !all) {
      // Not read invoice by invoice (or read before amendments were kept)
      take(p.pdf);
      if (detail && hasPdf) out.readAgain = true;
      continue;
    }
    if (!lines.length) {
      if (hasPdf && !p.months.some((m) => detail.gstr1.monthsRead.includes(m))) out.unsplit.push({ start: p.start, why: "GSTR-1 JSON not saved" });
      take(p.pdf);
      continue;
    }
    const mine = lines.filter((l) => fyOfDate(l.date) >= fy);
    const before = lines.filter((l) => fyOfDate(l.date) < fy);
    const known = mine.every((l) => l.change);
    const mineH = addHeads(...mine.map((l) => l.change ?? ZERO));
    const pdfOk = [...new Set(lines.map((l) => l.filed))].every((m) => p.pdfMonths.includes(m));
    if (!before.length) {
      // This year's only: the PDF as filed; without it, the JSONs' change
      take(pdfOk || !known ? p.pdf : mineH, mine);
      continue;
    }
    out.earlierLines.push(...before);
    if (!known) {
      take(p.pdf);
      out.unsplit.push({ start: p.start, why: "the GSTR-1 JSON of a month whose invoices were amended is not saved" });
    } else if (!pdfOk) {
      take(mineH, mine);
      out.noPdf.push(p.start);
    } else {
      take(mineH, mine);
      out.earlierByPeriod[p.start] = subHeads(p.pdf, mineH);
      out.earlier = addHeads(out.earlier, out.earlierByPeriod[p.start]);
    }
  }
  return out;
}

// ── Earlier years' entries in this year's GSTR-1 ──
// Two kinds: invoices and notes dated before the year and first declared in
// this year's GSTR-1 ("late", in its ordinary tables: B2B, B2C, notes…), and
// earlier years' documents changed through its amendment tables ("amend").
// Neither is this year's supply: they belong to that year's GSTR-9 tables
// 10 / 11, so they are taken out of table 4 / 5 (the portal leaves the late
// ones out too) and of GSTR-1 and GSTR-3B before these are compared with the
// books. Staff can leave a group in (state.earlierKeep), as when the books
// of this year hold the entry.

export interface EarlierLine {
  sec: string;
  gstin?: string;
  num?: string;
  date: string;
  filed: string;
  // What it adds to this year's GSTR-1; null: known only for the period (the
  // GSTR-1 PDF's net change), the original's return not being read
  h: Heads | null;
  // Amended: the figure as amended
  now?: Heads;
}
export interface EarlierGroup {
  id: string;
  kind: "late" | "amend";
  // The return period (its first month) that has it
  start: string;
  months: string[];
  h: Heads;
  lines: EarlierLine[];
  // By GSTR-9 table 4 / 5 (h = b2b + b2c + exp − cn + dn + amendment)
  parts: { b2b: Heads; b2c: Heads; exp: Heads; cn: Heads; dn: Heads };
  // Left in GSTR-1 by staff
  keep: { by: string; at: string } | null;
}
// Last year's GSTR-9 tables 10 less 11 that no document or amendment of this
// year's GSTR-1 shows (put in B2C sales, or in a bill with this year's date):
// only last year's GSTR-9 tells of it, so its month isn't known
export interface EarlierRest {
  // Table 10 less 11 as filed last year
  said: Heads;
  // Found in this year's GSTR-1 (the groups, taken out or left in)
  found: Heads;
  // The rest: negative where last year's supplies were reduced this year
  h: Heads;
  // The GSTR-9 row it is taken out of; null: no row can hold it
  row: "4A" | "4B" | "5D" | null;
  // Left in by staff
  keep: { by: string; at: string } | null;
}
export interface EarlierItems {
  groups: EarlierGroup[];
  // null: last year's 10 / 11 nil or not known, or all of it found
  rest: EarlierRest | null;
  // The groups taken out: total, by period, and of it credit less debit
  // notes (negative: they reduce the sales)
  out: Heads;
  outByPeriod: Record<string, Heads>;
  outNotesByPeriod: Record<string, Heads>;
  outParts: EarlierGroup["parts"];
  outLate: Heads;
  outAmend: Heads;
  // Amendments left in: B2C ones go to 4A, the others to 4K / 4L
  keptAmendB2c: Heads;
  keptAmendB2b: Heads[];
  // Every GSTR-1 of the year is read document by document, so all of them
  // are known (B2C small sales of an earlier year have no date of their own)
  complete: boolean;
}

const noParts = (): EarlierGroup["parts"] => ({ b2b: { ...ZERO }, b2c: { ...ZERO }, exp: { ...ZERO }, cn: { ...ZERO }, dn: { ...ZERO } });
const B2C_SECS = new Set(["b2cs", "b2cl"]);

type EarlierState = Pick<WorkingState, "earlierKeep"> & Partial<Pick<WorkingState, "prevKeep" | "portal">>;

export function earlierItems(y: YearReturns, detail: JobDetail | null, state?: EarlierState | null): EarlierItems {
  const out = earlierFound(y, detail, state);
  out.rest = earlierRest(y, out.groups, state);
  return out;
}

function earlierRest(y: YearReturns, groups: EarlierGroup[], state?: EarlierState | null): EarlierRest | null {
  const rows = state?.portal?.prev?.rows;
  if (!rows?.["10"] && !rows?.["11"]) return null;
  const said = subHeads(headsOf(rows["10"]), headsOf(rows["11"]));
  const found = addHeads(...groups.map((g) => g.h));
  // Never more than last year's GSTR-9 says, nor the other way round: more
  // found than it says is only shown as a difference
  const h = { ...ZERO };
  for (const k of Object.keys(h) as (keyof Heads)[]) {
    const left = round2(said[k] - found[k]);
    h[k] = said[k] >= 0 ? Math.min(Math.max(left, 0), said[k]) : Math.max(Math.min(left, 0), said[k]);
  }
  // Round-off, where some of it is found
  if (isNil(h, groups.length ? 1 : 0.01)) return null;
  // Every dated document of the return is this year's, so it is in the B2C
  // sales, which have no date; in B2B where there are not that many
  const holds = (x: Heads) => x.taxable > 0 && x.taxable >= h.taxable;
  const b2c = addHeads(y.rows.g1_b2c, y.rows.a_b2c);
  const b2b = addHeads(y.rows.g1_b2b, y.rows.a_b2b);
  const free = addHeads(y.rows.g1_free, y.rows.a_free);
  const row = totalTax(h) === 0 && h.taxable ? (holds(free) ? "5D" : null) : holds(b2c) ? "4A" : holds(b2b) ? "4B" : null;
  return { said, found, h, row, keep: state?.prevKeep ?? null };
}

// The rest where it is taken out (nil: left in, or none)
export const restOut = (e: EarlierItems | null | undefined): Heads => (e?.rest && !e.rest.keep ? e.rest.h : { ...ZERO });

function earlierFound(y: YearReturns, detail: JobDetail | null, state?: EarlierState | null): EarlierItems {
  const out: EarlierItems = {
    groups: [],
    rest: null,
    out: { ...ZERO },
    outByPeriod: {},
    outNotesByPeriod: {},
    outParts: noParts(),
    outLate: { ...ZERO },
    outAmend: { ...ZERO },
    keptAmendB2c: { ...ZERO },
    keptAmendB2b: [],
    complete: false,
  };
  const list = y.amendments ?? [];
  if (!list.length || !detail) return out;
  const fy = Number(list[0].start.slice(0, 4));
  const split = amendSplit(y, detail);

  // Declared late: as first filed. One amended again later in the year is no
  // longer in the register as first filed, but its amendment has that figure
  // (GSTR-1A's change is in 4A / 4B with the document: as amended)
  const late: (EarlierLine & { type?: string; note?: "C" | "D" })[] = (detail.gstr1.prevYear?.lines ?? [])
    .filter((l) => !l.amended && l.now)
    .map((l) => ({ sec: l.sec, gstin: l.gstin, num: l.num, date: l.date, filed: l.filed, h: l.now, type: l.type, note: l.note }));
  const id = (sec: string, gstin: string | undefined, num: string | undefined, date: string) => `${sec}|${gstin ?? ""}|${num ? docNo(num) : date}`;
  const amendedTo = new Set<string>();
  for (const l of detail.gstr1.amendments ?? []) {
    if (fyOfDate(l.date) >= fy) continue;
    if (l.was && !amendedTo.has(id(l.sec, l.gstin, l.orig, l.date))) late.push({ sec: l.sec, gstin: l.gstin, num: l.orig ?? l.num, date: l.date, filed: l.wasFiled ?? l.filed, h: l.oneA ? l.now : l.was });
    amendedTo.add(id(l.sec, l.gstin, l.num, l.date));
  }

  const keepOf = (key: string) => state?.earlierKeep?.[key] ?? null;
  for (const p of list) {
    const lines = late.filter((l) => p.months.includes(l.filed));
    if (lines.length) {
      const parts = noParts();
      for (const l of lines) {
        const h = l.h!;
        if (l.sec === "cdnr" || l.sec === "cdnur") {
          // Signed: a credit note is negative (where its type isn't kept)
          const credit = l.note ? l.note === "C" : h.taxable < 0 || (h.taxable === 0 && totalTax(h) < 0);
          if (credit) parts.cn = subHeads(parts.cn, h);
          else parts.dn = addHeads(parts.dn, h);
        } else {
          const k = l.sec === "exp" || (l.type && ["SEWP", "SEWOP", "DE"].includes(l.type)) ? "exp" : B2C_SECS.has(l.sec) ? "b2c" : "b2b";
          parts[k] = addHeads(parts[k], h);
        }
      }
      const key = `late|${p.start}`;
      out.groups.push({ id: key, kind: "late", start: p.start, months: p.months, h: addHeads(...lines.map((l) => l.h)), lines: lines.map(({ sec, gstin, num, date, filed, h }) => ({ sec, gstin, num, date, filed, h })), parts, keep: keepOf(key) });
    }
    const change = split.earlierByPeriod[p.start];
    if (change && !isNil(change, 0.01)) {
      const key = `amend|${p.start}`;
      out.groups.push({
        id: key,
        kind: "amend",
        start: p.start,
        months: p.months,
        h: change,
        lines: split.earlierLines.filter((l) => p.months.includes(l.filed)).map((l) => ({ sec: l.sec, gstin: l.gstin, num: l.orig ?? l.num, date: l.date, filed: l.filed, h: l.change, now: l.now })),
        parts: noParts(),
        keep: keepOf(key),
      });
    }
  }
  for (const g of out.groups) {
    if (g.keep) {
      if (g.kind === "amend") {
        if (g.lines.every((l) => B2C_SECS.has(l.sec))) out.keptAmendB2c = addHeads(out.keptAmendB2c, g.h);
        else out.keptAmendB2b.push(g.h);
      }
      continue;
    }
    out.out = addHeads(out.out, g.h);
    out.outByPeriod[g.start] = addHeads(out.outByPeriod[g.start], g.h);
    out.outNotesByPeriod[g.start] = addHeads(out.outNotesByPeriod[g.start], subHeads(g.parts.dn, g.parts.cn));
    if (g.kind === "late") out.outLate = addHeads(out.outLate, g.h);
    else out.outAmend = addHeads(out.outAmend, g.h);
    for (const k of ["b2b", "b2c", "exp", "cn", "dn"] as const) out.outParts[k] = addHeads(out.outParts[k], g.parts[k]);
  }
  const read = new Set(detail.gstr1.monthsRead ?? []);
  const nil = new Set(y.nilGstr1 ?? []);
  out.complete =
    !!detail.gstr1.amendments &&
    !split.noPdf.length &&
    !split.unsplit.length &&
    list.every((p) => read.has(p.months[p.months.length - 1]) || nil.has(p.months[p.months.length - 1])) &&
    (y.iff ?? []).every((x) => read.has(x.month));
  return out;
}

const DAY = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
// What a group is, in words ("50 invoices / notes dated 20-02-2025 to …")
export function earlierGroupLabel(g: EarlierGroup, label: (key: string) => string = monthLabel): string {
  const dates = g.lines.map((l) => l.date).sort();
  const span = dates[0] === dates[dates.length - 1] ? DAY(dates[0]) : `${DAY(dates[0])} to ${DAY(dates[dates.length - 1])}`;
  const n = g.lines.length;
  if (g.kind === "late") return `${n} invoice${n === 1 ? "" : "s"} / note${n === 1 ? "" : "s"} of earlier years (dated ${span}) declared for the first time in GSTR-1 of ${label(g.start)}`;
  const b2c = g.lines.every((l) => l.sec === "b2cs");
  return b2c
    ? `B2C sales of ${[...new Set(g.lines.map((l) => monthLabel(l.date.slice(0, 7))))].join(", ")} (an earlier year) amended in GSTR-1 of ${label(g.start)}`
    : `${n} document${n === 1 ? "" : "s"} of earlier years (dated ${span}) amended in GSTR-1 of ${label(g.start)}`;
}

// What is kept out of a GSTR-9 row for earlier years, by row code
export function earlierRowNotes(e: EarlierItems): Record<string, string> {
  const out: Record<string, string> = {};
  const text = (h: Heads) =>
    [`taxable ${rupees(h.taxable)}`, ...(["igst", "cgst", "sgst", "cess"] as const).filter((k) => Math.abs(h[k]) >= 0.01).map((k) => `${k === "cess" ? "Cess" : k.toUpperCase()} ${rupees(h[k])}`)].join(", ");
  const put = (code: string, h: Heads, what: string) => {
    if (!isNil(h, 0.01)) out[code] = `${out[code] ? `${out[code]}. ` : ""}${what} (${text(h)}) kept out: last year's GSTR-9 tables 10 / 11`;
  };
  const p = e.outParts;
  if (e.rest?.row) put(e.rest.row, restOut(e), "Last year's supplies as per last year's GSTR-9 tables 10 less 11, not found in this year's GSTR-1");
  put("4A", p.b2c, "Earlier years' B2C invoices declared this year");
  put("4B", p.b2b, "Earlier years' B2B invoices declared this year");
  put(totalTax(p.exp) > 0 ? "4C" : "5A", p.exp, "Earlier years' exports / SEZ supplies declared this year");
  put("4I", p.cn, "Earlier years' credit notes declared this year");
  put("4J", p.dn, "Earlier years' debit notes declared this year");
  const amends = e.groups.filter((g) => g.kind === "amend" && !g.keep);
  const isB2c = (g: EarlierGroup) => g.lines.every((l) => B2C_SECS.has(l.sec));
  put("4A", addHeads(...amends.filter(isB2c).map((g) => g.h)), "Amendments of earlier years' B2C sales, net");
  put("4K", addHeads(...amends.filter((g) => !isB2c(g)).map((g) => g.h)), "Amendments of earlier years' documents, net");
  return out;
}

// GSTR-1A's amendments, which the portal nets into 4A (B2C: the PDF's 9A to
// unregistered persons and 10) and 4B (the rest), not 4K / 4L. A 1A PDF read
// before the B2C part was kept counts as B2B until it is read again
export function oneAAmend(y: YearReturns): { b2c: Heads; b2b: Heads; unsplit: Heads } {
  const all = y.rows.a_amend ?? { ...ZERO };
  const b2c = y.rows.a_amend_b2c ?? { ...ZERO };
  const unsplit = subHeads(all, y.rows.a_amend_known ?? ZERO);
  return { b2c, b2b: subHeads(all, b2c), unsplit };
}

// The bills that make 8A (by the bill's date) other than the year's twelve
// GSTR-2Bs (by month): last year's bills in this year's 2B, and this year's
// in next year's. Only those 8A counts: ITC available, not RCM, ISD or imports
export interface Bill2b extends PurchaseDoc {
  // Ticked as claimed on the Next year tab
  ticked: boolean;
}
export interface Bridge2b {
  prev: Bill2b[];
  next: Bill2b[];
}
export function bridge2b(detail: JobDetail | null, state: WorkingState): Bridge2b | null {
  if (!detail) return null;
  const pick = (list: PurchaseDoc[], ticks: string[] | undefined): Bill2b[] => {
    const set = new Set(ticks ?? []);
    return list.filter((p) => p.av && !p.rc && (p.t === "inv" || p.t === "C" || p.t === "D")).map((p) => ({ ...p, ticked: set.has(purchaseKey(p)) }));
  };
  return { prev: pick(detail.gstr2b.prevYear ?? [], state.claimed?.prev), next: pick(detail.gstr2b.nextYear ?? [], state.claimed?.next) };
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
// Tables 4 / 5 without the earlier years' entries in this year's GSTR-1
const earlierOf = (c: Ctx) => earlierItems(c.y, c.detail, c.state);
const restIn = (c: Ctx, row: EarlierRest["row"]) => {
  const e = earlierOf(c);
  return e.rest?.row === row ? restOut(e) : { ...ZERO };
};
const exportsOf = (c: Ctx) => subHeads(addHeads(c.y.rows.g1_exp, c.y.rows.a_exp), earlierOf(c).outParts.exp);
const exportsTaxed = (c: Ctx) => {
  const e = exportsOf(c);
  return totalTax(e) > 0 ? e : null;
};
// This year's amendments, and an earlier year's (not B2C) left in by staff
const amendUp = (c: Ctx) => addHeads(amendSplit(c.y, c.detail).up, ...earlierOf(c).keptAmendB2b.map(positivePart));
const amendDown = (c: Ctx) => addHeads(amendSplit(c.y, c.detail).down, ...earlierOf(c).keptAmendB2b.map(negativePart));

const PAID_HEADS = ["igst", "cgst", "sgst", "cess"] as const;
const paidRow = (p: Payment3b["igst"]): Values => ({ payable: p.payable, cash: p.cash, itcCentral: p.itcCgst, itcState: p.itcSgst, itcIntegrated: p.itcIgst, itcCess: p.itcCess });
// Tax payable of table 9: the year's liability as declared in table 4 (4N, with
// reverse charge), against what GSTR-3B paid
const payable9 = (c: Ctx, head: (typeof PAID_HEADS)[number], col: Col): Values => {
  const paid = paidRow(c.y.paid[head]);
  return c.state.final && c.state.final.table9 !== "4N" ? paid : { ...paid, payable: v(c.get("4N"), col) };
};
const cashOnly = (n: number): Values => ({ payable: round2(n), cash: round2(n) });
// Paid through ITC, all credits together
export const itcUsed = (x: Values) => round2(v(x, "itcCentral") + v(x, "itcState") + v(x, "itcIntegrated") + v(x, "itcCess"));

export const GSTR9_TABLES: Table9[] = [
  {
    no: "4",
    title: "Details of advances, inward and outward supplies on which tax is payable",
    rows: [
      { code: "4A", label: "Supplies made to un-registered persons (B2C)", cols: TV, kind: "auto", calc: (c) => toValues(subHeads(addHeads(c.y.rows.g1_b2c, c.y.rows.a_b2c, oneAAmend(c.y).b2c, earlierOf(c).keptAmendB2c), addHeads(earlierOf(c).outParts.b2c, restIn(c, "4A")))), hint: "GSTR-1 and 1A B2C (tables 5, 7), with GSTR-1A's B2C amendments net (tables 9A to unregistered persons, 10), as the portal does" },
      { code: "4B", label: "Supplies made to registered persons (B2B)", cols: TV, kind: "auto", calc: (c) => toValues(subHeads(addHeads(c.y.rows.g1_b2b, c.y.rows.a_b2b, oneAAmend(c.y).b2b), addHeads(earlierOf(c).outParts.b2b, restIn(c, "4B")))), hint: "GSTR-1 and 1A B2B (tables 4A, 4C) dated in the year, with GSTR-1A's other amendments net (tables 9A, 9C), as the portal does" },
      { code: "4C", label: "Zero rated supply (Export) on payment of tax (except supplies to SEZs)", cols: TV, kind: "auto", calc: (c) => toValues(exportsTaxed(c)), hint: "GSTR-1 exports, SEZ and deemed exports with tax are shown here together: move SEZ and deemed exports to 4D / 4E" },
      { code: "4D", label: "Supply to SEZs on payment of tax", cols: TV, kind: "typed" },
      { code: "4E", label: "Deemed Exports", cols: TV, kind: "typed" },
      { code: "4F", label: "Advances on which tax has been paid but invoice has not been issued", cols: TV, kind: "auto", calc: (c) => toValues(positivePart(addHeads(c.y.rows.g1_adv, c.y.rows.a_adv))) },
      { code: "4G", label: "Inward supplies on which tax is to be paid on reverse charge basis", cols: TV, kind: "auto", calc: (c) => toValues(c.y.b3.rcmInward), hint: "GSTR-3B 3.1(d)" },
      { code: "4G1", label: "Supplies on which e-commerce operator is required to pay tax as per section 9(5)", cols: TV, kind: "typed", hint: "For e-commerce operators only" },
      { code: "4H", label: "Sub-total (A to G1 above)", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["4A", "4B", "4C", "4D", "4E", "4F", "4G", "4G1"]) },
      { code: "4I", label: "Credit Notes issued in respect of transactions specified in (B) to (E) above (-)", cols: TV, kind: "auto", calc: (c) => toValues(subHeads(addHeads(c.y.rows.g1_cn, c.y.rows.a_cn), earlierOf(c).outParts.cn)) },
      { code: "4J", label: "Debit Notes issued in respect of transactions specified in (B) to (E) above (+)", cols: TV, kind: "auto", calc: (c) => toValues(subHeads(addHeads(c.y.rows.g1_dn, c.y.rows.a_dn), earlierOf(c).outParts.dn)) },
      {
        code: "4K",
        label: "Supplies / tax declared through Amendments (+)",
        cols: TV,
        kind: "auto",
        calc: (c) => toValues(amendUp(c)),
        hint: "Amendments made through GSTR-1 to this year's documents: increases here, decreases in 4L, document by document as on the portal (GSTR-1 PDFs, split by the JSONs). GSTR-1A's amendments are netted in 4A / 4B, as the portal does. Earlier years' invoices amended this year are kept out: they go to that year's GSTR-9 tables 10 / 11",
      },
      { code: "4L", label: "Supplies / tax reduced through Amendments (-)", cols: TV, kind: "auto", calc: (c) => toValues(amendDown(c)) },
      { code: "4M", label: "Sub-total (I to L above)", cols: TV, kind: "formula", calc: (c) => combine([-1, 1, 1, -1], [c.get("4I"), c.get("4J"), c.get("4K"), c.get("4L")], TV) },
      { code: "4N", label: "Supplies and advances on which tax is to be paid (H + M) above", cols: TV, kind: "formula", calc: (c) => sumOf(c, TV, ["4H", "4M"]) },
    ],
  },
  {
    no: "5",
    title: "Details of outward supplies made during the financial year on which tax is not payable",
    rows: [
      { code: "5A", label: "Zero rated supply (Export) without payment of tax", cols: TV, kind: "auto", calc: (c) => (exportsTaxed(c) ? {} : { taxable: exportsOf(c).taxable }), hint: "GSTR-1 exports without tax (SEZ ones go to 5B)" },
      { code: "5B", label: "Supply to SEZs without payment of tax", cols: TV, kind: "typed" },
      { code: "5C", label: "Supplies on which tax is to be paid by the recipient on reverse charge basis", cols: TV, kind: "typed" },
      { code: "5C1", label: "Supplies on which tax is to be paid by e-commerce operators as per section 9(5)", cols: TV, kind: "typed" },
      { code: "5D", label: "Exempted", cols: TV, kind: "auto", calc: (c) => ({ taxable: subHeads(addHeads(c.y.rows.g1_free, c.y.rows.a_free), restIn(c, "5D")).taxable }), hint: "GSTR-1 table 8 (nil, exempt and non-GST together): move nil-rated to 5E and non-GST to 5F" },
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
        calc: (c) => minus(TAX, toValues(c.y.b3.other, false), c.get("6A1"), c.get("6H"), c.get("6B-CG"), c.get("6B-IS")),
        hint: "GSTR-3B 4A(5) of the year, less the previous year's ITC taken this year (6A1), less ITC reclaimed (6H), less capital goods and input services: net, so 6J stays nil",
      },
      { code: "6B-CG", label: "6B Inward supplies: Capital Goods", cols: TAX, kind: "auto", calc: (c) => itc6bOf(c.state, minus(TAX, toValues(c.y.b3.other, false), c.get("6A1"), c.get("6H"))).cg, hint: "Capital goods ITC in the books, bills found in the year's GSTR-2B and not claimed next year (filled with the books from Tally); kept within the 3B ITC" },
      { code: "6B-IS", label: "6B Inward supplies: Input Services", cols: TAX, kind: "auto", calc: (c) => itc6bOf(c.state, minus(TAX, toValues(c.y.b3.other, false), c.get("6A1"), c.get("6H"))).is, hint: "Input services ITC in the books, bills found in the year's GSTR-2B and not claimed next year (filled with the books from Tally); kept within the 3B ITC" },
      { code: "6C", label: "Inward supplies received from unregistered persons liable to reverse charge on which tax is paid & ITC availed", cols: TAX, kind: "typed" },
      { code: "6D", label: "Inward supplies received from registered persons liable to reverse charge on which tax is paid & ITC availed", cols: TAX, kind: "auto", calc: (c) => minus(TAX, toValues(c.y.b3.rcm, false), c.get("6C")), hint: "GSTR-3B 4A(3) less 6C" },
      { code: "6E-IP", label: "6E Import of goods (including supplies from SEZs): Inputs", cols: TAX, kind: "auto", calc: (c) => minus(TAX, toValues(c.y.b3.importGoods, false), c.get("6E-CG")), hint: "GSTR-3B 4A(1) less 6E capital goods" },
      { code: "6E-CG", label: "6E Import of goods: Capital Goods", cols: TAX, kind: "typed" },
      { code: "6F", label: "Import of services (excluding inward supplies from SEZs)", cols: TAX, kind: "auto", calc: (c) => toValues(c.y.b3.importServices, false), hint: "GSTR-3B 4A(2)" },
      { code: "6G", label: "Input Tax credit received from ISD", cols: TAX, kind: "auto", calc: (c) => toValues(c.y.b3.isd, false), hint: "GSTR-3B 4A(4)" },
      { code: "6H", label: "Amount of ITC reclaimed under the provisions of the Act", cols: TAX, kind: "auto", calc: (c) => toValues(c.y.b3.reclaimed, false), hint: "ITC reversed in an earlier GSTR-3B (4B(2)) and taken back: GSTR-3B 4D(1), or worked out where 4D(1) is nil and 4A is more than the 2B by exactly what was reversed. It is in 4A(5), so it comes out of 6B; the reversal is in table 7" },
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
        calc: (c) => combine([1, 1], [toValues(claimedTotal(c.detail?.gstr2b.nextYear ?? [], c.state.claimed?.next), false), itc6bOf(c.state, {}).late], TAX),
        hint: "This year's bills in April – October next year's 2B, ticked as claimed (Next year tab), and capital goods / input services bills of this year's 2B ticked as claimed next year (Books from Tally tab)",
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
      { code: "9-IGST", label: "Integrated Tax", cols: PAY, kind: "auto", calc: (c) => payable9(c, "igst", "integrated"), hint: "Payable: tax of 4N. Paid in cash and the credit used to pay it: GSTR-3B 6.1 of the year" },
      { code: "9-CGST", label: "Central Tax", cols: PAY, kind: "auto", calc: (c) => payable9(c, "cgst", "central"), hint: "Payable: 4N. Paid: GSTR-3B 6.1" },
      { code: "9-SGST", label: "State / UT Tax", cols: PAY, kind: "auto", calc: (c) => payable9(c, "sgst", "state"), hint: "Payable: 4N. Paid: GSTR-3B 6.1" },
      { code: "9-CESS", label: "Cess", cols: PAY, kind: "auto", calc: (c) => payable9(c, "cess", "cess"), hint: "Payable: 4N. Paid: GSTR-3B 6.1" },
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
      { code: "TT", label: "Total turnover (5N + 10 - 11)", cols: TV, kind: "formula", calc: (c) => combine([1, 1, -1], [c.get("5N"), c.get("10"), c.get("11")], TV) },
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

// Tax on earlier years' items kept out of table 4 (what no row could hold is
// still in it)
const earlierTax = (e: EarlierItems | null): Heads => (e ? { ...addHeads(e.out, e.rest?.row ? restOut(e) : ZERO), taxable: 0 } : { ...ZERO });

// Table 9, head by head: payable against what was paid. earlier: tax on earlier
// years' items kept out of table 4, paid through this year's GSTR-3B
export function table9Gaps(values: Map<string, RowResult>, e: EarlierItems | null): Record<string, { payable: number; paid: number; earlier: number; gap: number }> {
  const taken = earlierTax(e);
  return Object.fromEntries(
    PAID_HEADS.map((k) => {
      const code = `9-${k.toUpperCase()}`;
      const row = values.get(code)?.value ?? {};
      const payable = v(row, "payable");
      const paid = round2(v(row, "cash") + itcUsed(row));
      return [code, { payable, paid, earlier: taken[k], gap: round2(payable + taken[k] - paid) }];
    })
  );
}

// The same in words, under the rows of table 9
export function table9Notes(values: Map<string, RowResult>, y: YearReturns, e: EarlierItems | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (y.missingPaid.length) return out;
  for (const [code, x] of Object.entries(table9Gaps(values, e))) {
    if (Math.abs(x.payable) < 0.01 && Math.abs(x.paid) < 0.01) continue;
    const earlier = Math.abs(x.earlier) >= 0.01 ? ` + earlier years' items paid this year ${rupees(x.earlier)}` : "";
    out[code] = `Payable ${rupees(x.payable)}${earlier} - paid ${rupees(x.paid)} = ${Math.abs(x.gap) < 0.01 ? "no difference" : `${rupees(Math.abs(x.gap))} ${x.gap > 0 ? "short paid" : "paid in excess"}`}`;
  }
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
  if (y.combined1a?.length)
    checks.push({
      level: "error",
      text: `GSTR-1A of ${y.combined1a.map(monthLabel).join(", ")} is not in tables 4 / 5: the PDF saved is the portal's combined GSTR-1 and 1A. Upload the GSTR-1A alone (GSTR-1A → View GSTR-1A → Download PDF), then check any 1A figures typed by rate for the month (Rate-wise tab)`,
    });
  if (more) {
    const d = more.detail;
    if (!d) checks.push({ level: "warn", text: "The GSTR-1 / 2B JSONs are not read invoice by invoice yet: they are read by themselves once saved, or press \"Read everything again\" (rate-wise, HSN, tables 10, 11, 8C)" });
    else {
      // A quarterly filer's GSTR-1 is the quarter's last month (IFF in the
      // other months is optional)
      const needed = periods.length ? periods.map((p) => (p.quarterly ? { key: p.key, month: p.months[p.months.length - 1] } : { key: p.key, month: p.key })) : d.gstr1.missing.map((m) => ({ key: m, month: m }));
      // A nil GSTR-1 has no JSON on the portal: not asked for
      const nil = new Set(y.nilGstr1 ?? []);
      const missing = needed.filter((n) => d.gstr1.missing.includes(n.month) && !nil.has(n.month));
      if (missing.length) checks.push({ level: "warn", text: `GSTR-1 JSON not saved for ${missing.map((n) => label(n.key)).join(", ")}: rate-wise and HSN are incomplete` });
      // IFF: the quarter's GSTR-1 JSON doesn't hold the invoices filed by
      // IFF in its first two months; each IFF month's own JSON does
      const iffOpen = (y.iff ?? []).filter((x) => !d.gstr1.monthsRead.includes(x.month));
      if (iffOpen.length) {
        const short = addHeads(...iffOpen.map((x) => x.h));
        checks.push({
          level: "warn",
          text: `IFF JSON not saved for ${iffOpen.map((x) => `${monthLabel(x.month)} (${rupees(x.h.taxable)})`).join(", ")}: their invoices are not in the quarter's GSTR-1 JSON, so rate-wise is short by ${rupees(short.taxable)} (tax ${rupees(totalTax(short))}). Download each IFF month's JSON from the portal, upload it against its month and read again`,
        });
      }
      if (d.gstr1.later.length) checks.push({ level: "warn", text: `${d.gstr1.later.length} document(s) in this year's GSTR-1 are dated after the year: check their dates` });
    }
    checks.push(...amendChecks(amendSplit(y, d), label));
    checks.push(...earlierChecks(earlierItems(y, d, more.state), g("4A"), more.state?.portal?.system?.rows["4A"], label));
    const unsplit1a = oneAAmend(y).unsplit;
    if (!isNil(unsplit1a, 1)) checks.push({ level: "warn", text: `GSTR-1A amendments of ${rupees(unsplit1a.taxable)} are counted in 4B: the GSTR-1A PDFs were read before B2C amendments were kept apart. Press "Read everything again" so B2C amendments go to 4A` });
    if (d && more.state) {
      const a = oneAWorking(y, d, more.state);
      if (a.readAgain) checks.push({ level: "warn", text: 'GSTR-1A zip is not compared with its PDF yet: press "Read everything again"' });
      for (const z of a.zip.filter((x) => x.differs)) {
        const part = (name: string, zh: Heads, ph: Heads, dh: Heads) =>
          someHead(dh) ? `${name}: zip ${rupees(zh.taxable)} (tax ${rupees(totalTax(zh))}), PDF ${rupees(ph.taxable)} (tax ${rupees(totalTax(ph))})` : null;
        const what = [part("B2B", z.zip.b2b, z.pdf.b2b, z.diff.b2b), part("credit / debit notes", z.zip.notes, z.pdf.notes, z.diff.notes), part("amended B2B documents (change)", z.zip.amend, z.pdf.amend ?? ZERO, z.diff.amend)].filter(Boolean).join("; ");
        checks.push({
          level: "warn",
          text: `GSTR-1A ${label(z.start)}: the zip's figures are not the PDF's (${what}). ${a.typed || a.periods.find((p) => p.start === z.start)?.b2b ? "The B2B is typed by rate, so the zip is not used in rate-wise" : "Check the zip, or type the month's B2B by rate (Rate-wise tab)"}`,
        });
      }
      if (!a.typed) {
        if (a.rest && !more.state.oneARate) {
          const left = a.periods.filter((p) => p.open && someHead(p.open));
          checks.push({ level: "warn", text: `GSTR-1A not by rate yet: ${left.map((p) => `${label(p.start)} (taxable ${rupees(p.open!.taxable)})`).join(", ")}. Type it by rate for the month, B2B and B2C apart (Rate-wise tab)` });
        }
        for (const p of a.periods) {
          for (const [name, d] of [["B2B", p.b2bDiff], ["B2C", p.b2cDiff]] as const)
            if (d && someHead(d)) checks.push({ level: "warn", text: `GSTR-1A ${label(p.start)}: the ${name} typed by rate is not the PDF's (taxable ${rupees(d.taxable)}, tax ${rupees(totalTax(d))} apart)` });
        }
      }
    }
    const differs = more.rates.filter((p) => p.sameButDiffers !== null);
    if (differs.length) checks.push({ level: "warn", text: `Books "same as GSTR-1" but the totals differ (${differs.map((p) => label(p.period)).join(", ")}): type those periods by rate` });
    const noRate1a = more.rates.filter((p) => p.same && p.oneANoRate && p.sameButDiffers === null);
    if (noRate1a.length) checks.push({ level: "warn", text: `Books "same as GSTR-1" for ${noRate1a.map((p) => label(p.period)).join(", ")} include GSTR-1A, which has no rate yet: choose its rate (or type it by rate) on the Rate-wise tab, so the books by rate take it` });
    const noAdd = more.rates.filter((p) => p.ratesDontAdd !== null);
    if (noAdd.length) checks.push({ level: "warn", text: `Books by rate don't add up to the books' total for ${noAdd.map((p) => label(p.period)).join(", ")}` });
  }
  if (y.missing3b.length) checks.push({ level: "error", text: `GSTR-3B not saved for ${y.missing3b.map(label).join(", ")}: tables 4G, 6, 7 and 9 are incomplete` });
  if (more?.state && !more.state.table8a) checks.push({ level: "warn", text: "8A is not from the portal's Table 8A file: upload it (Returns tab → Files for the year → Table 8A) and read it on the GSTR-9 tab" });
  const a8 = more?.state?.table8a ? null : more?.detail?.gstr2b.year8a;
  if (more?.detail && !a8) checks.push({ level: "warn", text: "8A is not worked out from the 2B JSONs yet: press \"Read everything again\"" });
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
  if (st?.itc6b) {
    const x = itc6bOf(st, minus(TAX, toValues(y.b3.other, false), g("6A1"), g("6H")));
    const amt = (v: Values) => TAX.reduce((n, c) => n + (v[c] ?? 0), 0);
    if (x.over)
      checks.push({
        level: "warn",
        text: `6B: capital goods and input services in the books (₹${Math.round(amt(x.booked.cg) + amt(x.booked.is)).toLocaleString("en-IN")}) are more than the GSTR-3B ITC less 6A1 and 6H: scaled down to fit and inputs nil. Check the bills claimed next year (Books from Tally tab → table 6B) or the 3B`,
      });
    const ticked = new Set(st.claimed?.next ?? []);
    const nextOpen = (st.itc6b.list ?? []).filter((b) => b.in2b === "next" && b.nk && !ticked.has(b.nk));
    if (nextOpen.length) checks.push({ level: "warn", text: `${nextOpen.length} capital goods / input services bill(s) of the books are only in next year's 2B (April – October): tick them on the Next year tab if claimed in next year's 3B (8C / 13)` });
    const none = (st.itc6b.list ?? []).filter((b) => b.in2b === "none");
    if (none.length) checks.push({ level: "warn", text: `${none.length} capital goods / input services bill(s) of the books are in no 2B of April – October next year: left in 6B inputs; look at them (wrong number or GSTIN, or ITC not available)` });
  }
  if (st) {
    const sys = st.portal?.system;
    if (!sys) checks.push({ level: "warn", text: "The system-computed GSTR-9 PDF is not read: 6A, 8A and 9 should be the portal's figures (Returns tab → upload it, then GSTR-9 tab → Read)" });
    else {
      const ours6a = itcFrom3b(y);
      if (sys.rows["6A"] && Math.abs(taxOf(sys.rows["6A"]) - taxOf(ours6a)) >= 1) checks.push({ level: "warn", text: `6A on the portal ${rupees(taxOf(sys.rows["6A"]))} is not the GSTR-3Bs' 4A ${rupees(taxOf(ours6a))}: a GSTR-3B is missing or read wrong` });
      if (sys.rows["8A"] && Math.abs(taxOf(sys.rows["8A"]) - totalTax(y2bOf(values))) >= 1) checks.push({ level: "warn", text: `8A on the portal ${rupees(taxOf(sys.rows["8A"]))} differs from 8A here ${rupees(totalTax(y2bOf(values)))}` });
      // Rows filled from the returns where the portal's figure differs (6A
      // and 8A are checked above; sub-totals the portal leaves blank aren't
      // compared)
      const differs = ALL_ROWS.filter((r) => r.kind === "auto" && r.code !== "6A" && r.code !== "8A" && sys.rows[r.code] && r.cols.some((c) => Math.abs(v(sys.rows[r.code], c) - v(g(r.code), c)) >= 1)).map((r) => r.code);
      if (differs.length) checks.push({ level: "warn", text: `The portal's system-computed figure differs from the figure here for ${differs.join(", ")}: see the "Portal" line under each row on the GSTR-9 tab and note why` });
      if (sys.unread.length) checks.push({ level: "warn", text: `Not found in the system-computed PDF: ${sys.unread.slice(0, 12).join(", ")}${sys.unread.length > 12 ? "…" : ""}: check them on the GSTR-9 tab` });
    }
    const prev = st.portal?.prev;
    if (!prev) checks.push({ level: "warn", text: "Last year's filed GSTR-9 is not read: its tables 10–13 (last year's items in this year's returns) can't be checked" });
    else {
      // Not read: 8C, the same ITC as last year's form has it in table 8
      const at = prev.rows["13"] ? "table 13" : "table 8C";
      const p13 = prev.rows["13"] ?? prev.rows["8C"];
      if (p13 && Math.abs(taxOf(p13) - taxOf(g("6A1"))) >= 1) checks.push({ level: "warn", text: `Last year's GSTR-9 ${at} shows ${rupees(taxOf(p13))} of its ITC taken this year; 6A1 here is ${rupees(taxOf(g("6A1")))}` });
      const p10 = prev.rows["10"];
      const p11 = prev.rows["11"];
      if (p10 || p11) {
        const rest = earlierItems(y, more?.detail ?? null, st).rest;
        if (rest) {
          const what = `Last year's GSTR-9 tables 10 less 11: taxable ${rupees(rest.h.taxable)}, tax ${rupees(totalTax(rest.h))} not found in this year's GSTR-1 by date or as an amendment`;
          checks.push({
            level: "warn",
            text: rest.keep
              ? `${what}. Left in GSTR-1, GSTR-3B and the tables by ${rest.keep.by || "staff"}`
              : `${what}. Reduced from GSTR-1 and GSTR-3B against the books, and ${rest.row ? `from table ${rest.row}` : "not from table 4 / 5, as no row is sure to hold it: change the row yourself"}. If this year's books have it too, untick it on the Differences tab`,
          });
        }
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
  // RCM: output (liability, with taxable value) and input (ITC on it) apart
  const rcmItc9 = taxOf(g("6C")) + taxOf(g("6D")) + taxOf(g("6F"));
  const rcmTax9 = taxOf(g("4G"));
  if (rcmItc9 - rcmTax9 >= 1) checks.push({ level: "warn", text: `ITC on RCM (6C + 6D + 6F) ${rupees(rcmItc9)} is more than the RCM tax paid (4G) ${rupees(rcmTax9)}` });
  else if (rcmTax9 - rcmItc9 >= 1) checks.push({ level: "warn", text: `RCM tax paid (4G) ${rupees(rcmTax9)} is more than the ITC taken on it (6C + 6D + 6F) ${rupees(rcmItc9)} by ${rupees(rcmTax9 - rcmItc9)}: ITC not taken, ineligible (7 / 8F) or taken next year (13)` });
  if (books && books.months > 0) {
    const out = books.total.rcmOut;
    const ret = y.b3.rcmInward;
    const taxGap = round2(totalTax(ret) - totalTax(out));
    const valueGap = round2(ret.taxable - out.taxable);
    if (Math.abs(taxGap) >= 1 || Math.abs(valueGap) >= 1)
      checks.push({ level: "warn", text: `RCM output: GSTR-3B 3.1(d) has taxable value ${rupees(ret.taxable)} and tax ${rupees(totalTax(ret))}; the books ${rupees(out.taxable)} and ${rupees(totalTax(out))} (difference ${rupees(valueGap)} / ${rupees(taxGap)})` });
    const inRet = round2(totalTax(y.b3.importServices) + totalTax(y.b3.rcm));
    const inGap = round2(inRet - totalTax(books.total.rcmIn));
    if (Math.abs(inGap) >= 1) checks.push({ level: "warn", text: `RCM input: GSTR-3B 4A(2) + 4A(3) has ITC on RCM of ${rupees(inRet)}; the books ${rupees(totalTax(books.total.rcmIn))} (difference ${rupees(inGap)})` });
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
  if (y.reclaims?.length) {
    const amt = (h: Heads) => (["igst", "cgst", "sgst", "cess"] as const).filter((k) => Math.abs(h[k]) >= 0.01).map((k) => `${k === "cess" ? "Cess" : k.toUpperCase()} ${rupees(h[k])}`).join(", ");
    for (const r of y.reclaims)
      checks.push({
        level: "warn",
        text: `${label(r.start)}: ITC reversed in an earlier GSTR-3B is taken back (${amt(r.h)}). ${r.workedOut ? "GSTR-3B 4D(1) is nil or not read: worked out, as the ITC is more than the 2B by exactly what was reversed. " : ""}It goes in 6H and not in 6B; the reversal stays in table 7`,
      });
    // Reversed as claimed twice and then taken back: claimed twice again
    const net = subHeads(addHeads(y.b3.importGoods, y.b3.isd, y.b3.other), y.b3.reversed);
    const over = y.rows.itc_2b && !y.missing2b.length && !y.missing3b.length ? subHeads({ ...net, taxable: 0 }, { ...y.rows.itc_2b, taxable: 0 }) : null;
    if (over && totalTax(over) >= 1)
      checks.push({ level: "warn", text: `After the ITC taken back, the year's net ITC in GSTR-3B is more than the GSTR-2Bs of the year by ${amt(over)}: see that the reversal was not of ITC claimed twice. If it was, the reclaim is excess ITC to be reversed or paid` });
    if (totalTax(y.b3.reclaimed) - totalTax(y.b3.reversed) >= 1)
      checks.push({ level: "warn", text: "More ITC is taken back than was reversed this year: the part reversed in an earlier year is the previous year's ITC (6A1), unless reversed under rule 37 / 37A (6H)" });
  }
  if (y.missingPaid.length) checks.push({ level: "warn", text: `GSTR-3B 6.1 (tax paid) not read for ${y.missingPaid.map(label).join(", ")}: table 9 is short. Press "Read everything again"; if it stays, the PDF has no 6.1 the app can read: type table 9` });
  for (const [code, x] of Object.entries(table9Gaps(values, earlierItems(y, more?.detail ?? null, more?.state)))) {
    if (y.missingPaid.length || Math.abs(x.gap) < 1) continue;
    const name = code === "9-CESS" ? "Cess" : code.slice(2);
    const earlier = Math.abs(x.earlier) >= 0.01 ? `, with ${rupees(x.earlier)} of earlier years' items` : "";
    checks.push({ level: "warn", text: `Table 9 ${name}: ${rupees(Math.abs(x.gap))} ${x.gap > 0 ? "short paid: pay it by DRC-03 if it is due" : "paid in excess: see why"} (payable ${rupees(x.payable)}${earlier}, paid in cash and through ITC ${rupees(x.paid)})` });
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

// What the amendments' split by year needs looked at (amendSplit)
function amendChecks(a: AmendSplit, label: (key: string) => string): Check[] {
  const out: Check[] = [];
  const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  if (a.readAgain) out.push({ level: "warn", text: 'Amendments are not split by year yet: press "Read everything again" (until then 4K / 4L take every amendment, earlier years\' invoices too)' });
  if (a.earlierLines.length) {
    const docs = a.earlierLines.map((l) => `${l.orig ?? l.num ?? "B2C small"} of ${day(l.date)} (amended in ${monthLabel(l.filed)})`);
    const list = `${docs.slice(0, 6).join(", ")}${docs.length > 6 ? ` and ${docs.length - 6} more` : ""}`;
    const tax = (["igst", "cgst", "sgst", "cess"] as const).filter((k) => Math.abs(a.earlier[k]) >= 0.01).map((k) => `${k === "cess" ? "Cess" : k.toUpperCase()} ${rupees(a.earlier[k])}`);
    const known = !isNil(a.earlier, 0.01);
    out.push({
      level: "warn",
      text: `Earlier years' invoices amended in this year's GSTR-1: ${list}. Kept out of table 4: they go to last year's GSTR-9 tables 10 / 11.${
        known ? ` Their net change (taxable ${rupees(a.earlier.taxable)}${tax.length ? `, ${tax.join(", ")}` : ""}) is in this year's GSTR-3B, so table 9 is more than table 4 by that tax: note it` : ""
      }`,
    });
  }
  if (a.noPdf.length) out.push({ level: "warn", text: `GSTR-1 PDF not saved for ${a.noPdf.map(label).join(", ")}: the change made by its amendments of earlier years' invoices is only in the PDF; upload it` });
  if (a.unsplit.length) out.push({ level: "warn", text: `Amendments of ${a.unsplit.map((u) => `${label(u.start)} (${u.why})`).join(", ")} can't be split between this year's and earlier years' documents: all kept in 4K / 4L. Save the JSON and read again, or change 4K / 4L` });
  return out;
}

// Earlier years' entries in this year's GSTR-1: what is taken out, what staff
// left in, and the portal's 4A where it nets an earlier year's B2C amendment
function earlierChecks(e: EarlierItems, ours4a: Values, portal4a: Values | undefined, label: (key: string) => string): Check[] {
  const out: Check[] = [];
  const amt = (h: Heads) => `taxable ${rupees(h.taxable)}, tax ${rupees(totalTax(h))}`;
  for (const g of e.groups.filter((x) => x.kind === "late" && !x.keep))
    out.push({ level: "warn", text: `${earlierGroupLabel(g, label)}: ${amt(g.h)}. Kept out of table 4 / 5, as the portal does, and of the differences with the books: they go to last year's GSTR-9 table 10 / 11. Their tax is paid in this year's GSTR-3B, so table 9 is more than table 4 by it` });
  for (const g of e.groups.filter((x) => x.keep))
    out.push({ level: "warn", text: `${earlierGroupLabel(g, label)}: ${amt(g.h)}. Left in GSTR-1 and in table 4 / 5 by ${g.keep!.by || "staff"}` });
  const b2c = addHeads(...e.groups.filter((g) => g.kind === "amend" && !g.keep && g.lines.every((l) => B2C_SECS.has(l.sec))).map((g) => g.h));
  if (portal4a && !isNil(b2c, 1) && Math.abs(v(portal4a, "taxable") - v(ours4a, "taxable") - b2c.taxable - (e.rest?.row === "4A" ? restOut(e).taxable : 0)) < 1)
    out.push({ level: "warn", text: `4A on the portal is ${rupees(v(portal4a, "taxable"))}: it has netted the earlier years' B2C amendment (${amt(b2c)}). 4A here ${rupees(v(ours4a, "taxable"))} leaves it out, as it is not this year's supply. To follow the portal, untick it on the Differences tab` });
  return out;
}

// 8A as worked out from the GSTR-2Bs (the row's own figure when not from the PDF)
const y2bOf = (values: Map<string, RowResult>): Heads => {
  const a = values.get("8A")?.auto ?? {};
  return { taxable: 0, igst: v(a, "integrated"), cgst: v(a, "central"), sgst: v(a, "state"), cess: v(a, "cess") };
};

// ── Returns vs books (the DIFFERENCE sheets of the firm's working) ──

export interface BooksYear {
  months: number;
  total: { sales: Heads; notes: Heads; exempt: number; itc: Heads; rcmOut: Heads; rcmIn: Heads; itcReversed: Heads };
}

// The books taken from the returns, period by period (start → its books),
// for when the books match them: sales from GSTR-1 + 1A (B2B, B2C, exports
// and this year's amendments; earlier years' amendments left out, as they
// are not in this year's books), credit less debit notes, exempt; ITC other
// than RCM as GSTR-3B 4A less 4B (4B less what is reclaimed as the ITC
// reversed); RCM output as
// 3.1(d) with its taxable value, RCM input as 4A(2) + 4A(3).
// earlierNotes: the part of earlier that is notes (debit less credit).
// A period without its GSTR-1 or GSTR-3B read has none of those figures.
export function booksFromReturns(periods: PeriodResult[], earlier: Record<string, Heads> = {}, earlierNotes: Record<string, Heads> = {}): Record<string, BookMonth> {
  const out: Record<string, BookMonth> = {};
  const some = (h: Heads | undefined) => (h && !isNil(h, 0.01) ? h : undefined);
  for (const p of periods) {
    const r = p.rows;
    const b: BookMonth = {};
    if (r.g1_net || r.a_net) {
      const amend = subHeads(addHeads(r.g1_amend, r.a_amend, earlierNotes[p.start]), earlier[p.start] ?? ZERO);
      const sales = some(addHeads(r.g1_b2b, r.g1_b2c, r.g1_exp, r.a_b2b, r.a_b2c, r.a_exp, amend));
      const notes = some(addHeads(subHeads(addHeads(r.g1_cn, r.a_cn), addHeads(r.g1_dn, r.a_dn)), earlierNotes[p.start]));
      const exempt = round2(addHeads(r.g1_free, r.a_free).taxable);
      if (sales) b.sales = sales;
      if (notes) b.notes = notes;
      if (Math.abs(exempt) >= 0.01) b.exempt = exempt;
    }
    if (r.itc_net) {
      const tax = (h: Heads | undefined) => (h ? some({ ...h, taxable: 0 }) : undefined);
      const itc = tax(r.itc_net);
      const reversed = tax(r.itc_rev && subHeads(r.itc_rev, r.itc_recl ?? ZERO));
      if (itc) b.itc = itc;
      if (reversed) b.itcReversed = reversed;
    }
    if (r.rcm_out || r.rcm_in) {
      const rcmOut = some(r.rcm_out);
      const rcmIn = r.rcm_in ? some({ ...r.rcm_in, taxable: 0 }) : undefined;
      if (rcmOut) b.rcmOut = rcmOut;
      if (rcmIn) b.rcmIn = rcmIn;
    }
    if (Object.keys(b).length) out[p.start] = b;
  }
  return out;
}

export function booksYear(raw: WorkingState, months: string[]): BooksYear {
  const state = withBookAdds(raw);
  let count = 0;
  const total = { sales: { ...ZERO }, notes: { ...ZERO }, exempt: 0, itc: { ...ZERO }, rcmOut: { ...ZERO }, rcmIn: { ...ZERO }, itcReversed: { ...ZERO } };
  const yearly = state.booksMode === "yearly";
  for (const m of yearly ? [YEAR_KEY] : months) {
    const b = yearly ? state.booksYear : state.books[m];
    if (!b) continue;
    if (b.sales || b.notes || b.exempt || b.itc || b.rcmOut || b.rcmIn) count++;
    total.sales = addHeads(total.sales, b.sales);
    total.notes = addHeads(total.notes, b.notes);
    total.exempt = round2(total.exempt + (b.exempt ?? 0));
    total.itc = addHeads(total.itc, b.itc);
    total.rcmOut = addHeads(total.rcmOut, b.rcmOut);
    total.rcmIn = addHeads(total.rcmIn, b.rcmIn);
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
  // false: tax only (no taxable value shown)
  taxable?: boolean;
}

const bookNet = (b: BookMonth | undefined): Heads | null =>
  b && (b.sales || b.notes || b.exempt) ? addHeads(subHeads(b.sales ?? ZERO, b.notes ?? ZERO), { ...ZERO, taxable: b.exempt ?? 0 }) : null;

const hasFigures = (b: BookMonth | undefined) => !!b && !!(b.sales || b.notes || b.exempt || b.itc || b.rcmOut || b.rcmIn || b.itcReversed);

// Whether a period's books are in, so that what they don't have (no ITC, no
// taxable sales…) is nil, not unknown. Tally's books are the whole year's: a
// month without a voucher is nil too
function booksIn(state: WorkingState, p: PeriodResult): boolean {
  if (p.months.some((m) => hasFigures(state.books[m]))) return true;
  return state.booksSource?.kind === "tally" && Object.values(state.books).some(hasFigures);
}

// Tally's books mapped but not put in the working yet ("empty"), or changed
// after they were put in ("changed": a company read, mapped, added or removed,
// or an entry decided by staff): the differences, summary and 9C don't have
// them. null: nothing waiting
export interface BooksSourceInfo {
  id?: string;
  company?: string;
  pulledAt: string;
  filterAt?: string;
  mapping: { at: string } | null;
}
export function booksWaiting(state: WorkingState, sources: BooksSourceInfo[]): "empty" | "changed" | null {
  if (!sources.length) return null;
  const from = state.booksSource;
  if (from?.kind === "tally") {
    if (sources.some((s) => (s.mapping?.at ?? "") > from.at || s.pulledAt > from.at || (s.filterAt ?? "") > from.at)) return "changed";
    const { missing, removed } = booksCompanies(state, sources);
    if (missing.length || removed.length) return "changed";
    return Object.entries(state.review ?? {}).some(([k, r]) => r.at > from.at && sources.some((s) => s.id && k.startsWith(`${s.id}|`))) ? "changed" : null;
  }
  if (sources.some((s) => !s.mapping)) return null;
  return from || hasFigures(state.booksYear) || Object.values(state.books).some(hasFigures) ? null : "empty";
}

// The Tally companies read but not in the books filled, and those in the books
// filled but no longer on the job
export function booksCompanies(state: WorkingState, sources: BooksSourceInfo[]): { missing: string[]; removed: string[] } {
  if (state.booksSource?.kind !== "tally") return { missing: [], removed: [] };
  const inBooks = state.booksSource.companies;
  const now = sources.map((s) => s.company).filter((c): c is string => !!c);
  if (!now.length) return { missing: [], removed: [] };
  const lacks = (list: string[], c: string) => !list.some((x) => x.toLowerCase() === c.toLowerCase());
  return { missing: now.filter((c) => lacks(inBooks, c)), removed: inBooks.filter((c) => lacks(now, c)) };
}

// Whether the books in the working are not the figures given (period by
// period), to a rupee
export function booksDiffer(state: WorkingState, now: Record<string, BookMonth | undefined>): boolean {
  if (state.booksMode === "yearly") return false;
  return [...new Set([...Object.keys(state.books), ...Object.keys(now)])].some((k) => {
    const a = state.books[k];
    const b = now[k];
    if (Math.abs((a?.exempt ?? 0) - (b?.exempt ?? 0)) >= 1) return true;
    return (["sales", "notes", "itc", "itcReversed", "rcmOut", "rcmIn"] as const).some((g) => !isNil(subHeads(a?.[g] ?? ZERO, b?.[g] ?? ZERO), 1));
  });
}

// Yearly books have no month: null for every period
function periodBooks(state: WorkingState, p: PeriodResult, pick: (b: BookMonth | undefined) => Heads | null): Heads | null {
  if (state.booksMode === "yearly") return null;
  const list = p.months.map((m) => pick(state.books[m]));
  return list.every((x) => x === null) ? (booksIn(state, p) ? { ...ZERO } : null) : addHeads(...list);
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

// earlier: earlier years' invoices amended in the year's GSTR-1, by period
// (amendSplit): in GSTR-1 and 3B but not in the year's books, so taken out
// of both before they are compared with the books
// items: the same with what they are (earlierItems), each kind on its line
export function comparisons(periods: PeriodResult[], raw: WorkingState, earlierBy: Record<string, Heads> = {}, items?: EarlierItems | null): Comparison[] {
  const earlier = items ? items.outByPeriod : earlierBy;
  const state = withBookAdds(raw);
  const yearly = state.booksMode === "yearly";
  const yb = state.booksYear;
  const yearOf = (pick: (b: BookMonth | undefined) => Heads | null) => (yearly ? (pick(yb) ?? (hasFigures(yb) ? { ...ZERO } : null)) : undefined);
  const g1 = line("g1", "GSTR-1 + 1A net of credit notes", periods.map((p) => p.rows.net_after_1a ?? null));
  const g3 = line("g3", "GSTR-3B sales (3.1 a, b, c, e)", periods.map((p) => p.rows.g3_sales ?? null));
  const books = line("books", `Books: sales less credit notes, with exempt${yearly ? " (typed for the year)" : ""}`, periods.map((p) => periodBooks(state, p, bookNet)), false, yearOf(bookNet));
  const itc3b = line("itc3b", "GSTR-3B net ITC (4A less 4B, other than RCM)", periods.map((p) => p.rows.itc_net ?? null));
  const itc2b = line("itc2b", "GSTR-2B ITC available", periods.map((p) => p.rows.itc_2b ?? null));
  const itcBooks = line("itcBooks", "Books ITC", periods.map((p) => periodBooks(state, p, (b) => b?.itc ?? null)), false, yearOf((b) => b?.itc ?? null));
  const rev3b = line("rev3b", "GSTR-3B ITC reversed (4B)", periods.map((p) => p.rows.itc_rev ?? null));
  // ITC reversed earlier and taken back: in 4A, so in the net ITC too
  const recl = periods.map((p) => (p.rows.itc_recl && !isNil(p.rows.itc_recl, 0.01) ? p.rows.itc_recl : null));
  const reclaimed = recl.some(Boolean);
  const revNet3b = line("revNet3b", "GSTR-3B ITC reversed, net of ITC reclaimed", periods.map((p, i) => (p.rows.itc_rev ? subHeads(p.rows.itc_rev, recl[i] ?? ZERO) : null)));
  const revBooks = line("revBooks", "Books: ITC reversed by journal (credit to input tax ledgers)", periods.map((p) => periodBooks(state, p, (b) => b?.itcReversed ?? null)), false, yearOf((b) => b?.itcReversed ?? null));
  const rcm3b = line("rcm3b", "GSTR-3B 3.1(d): RCM liability (taxable value and tax)", periods.map((p) => p.rows.rcm_out ?? null));
  const rcmBooks = line("rcmBooks", "Books: RCM liability", periods.map((p) => periodBooks(state, p, (b) => b?.rcmOut ?? null)), false, yearOf((b) => b?.rcmOut ?? null));
  const rcmIn3b = line("rcmIn3b", "GSTR-3B 4A(2) + 4A(3): ITC on RCM", periods.map((p) => (p.rows.rcm_in ? { ...p.rows.rcm_in, taxable: 0 } : null)));
  const rcmInBooks = line("rcmInBooks", "Books: ITC on RCM", periods.map((p) => periodBooks(state, p, (b) => b?.rcmIn ?? null)), false, yearOf((b) => b?.rcmIn ?? null));
  const taxOnly = (h: Heads | null): Heads | null => (h ? { ...h, taxable: 0 } : null);
  const rcmTax3b = { ...rcm3b, values: rcm3b.values.map(taxOnly), total: taxOnly(rcm3b.total) };
  const rcmTaxBooks = { ...rcmBooks, values: rcmBooks.values.map(taxOnly), total: taxOnly(rcmBooks.total) };
  const prevAmend = periods.map((p) => (earlier[p.start] && !isNil(earlier[p.start], 0.01) ? earlier[p.start] : null));
  const hasPrev = prevAmend.some((x) => x !== null);
  const less = (l: CompareLine) => l.values.map((x, i) => (x && prevAmend[i] ? subHeads(x, prevAmend[i]!) : x));
  const outOf = (kind: EarlierGroup["kind"]) => periods.map((p) => items?.groups.find((g) => g.kind === kind && g.start === p.start && !g.keep)?.h ?? null);
  const lateBy = outOf("late");
  const amendBy = items ? outOf("amend") : prevAmend;
  // Last year's 10 / 11 not found in the returns: no month, so off the year's
  // total only
  const rest = restOut(items);
  const hasRest = !isNil(rest, 0.01);
  const lessRest = (l: CompareLine): CompareLine => (hasRest && l.total ? { ...l, total: subHeads(l.total, rest) } : l);
  const lessPrev = hasPrev || hasRest;
  const prevLines = [
    ...(lateBy.some(Boolean) ? [line("g1_prev_late", "Earlier years' invoices declared for the first time in this year's GSTR-1 (in GSTR-1 and 3B, not this year's sales: taken out below)", lateBy)] : []),
    ...(amendBy.some(Boolean) ? [line("g1_prev_amend", "Earlier years' invoices amended in this year's GSTR-1 (in GSTR-1 and 3B, not in this year's books: taken out below)", amendBy)] : []),
    ...(hasRest ? [line("g1_prev_rest", "Last year's supplies as per last year's GSTR-9 tables 10 less 11, not found in this year's GSTR-1 (month not known: taken out of the year's total below)", periods.map(() => null), false, rest)] : []),
  ];
  return [
    {
      title: "Sales: GSTR-1 (with 1A), GSTR-3B and books",
      note: lessPrev
        ? "Positive difference: more in the first one named. Against the books, GSTR-1 and GSTR-3B are taken less earlier years' invoices and amendments (last year's GSTR-9 tables 10 / 11)"
        : "Positive difference: more in the first one named",
      lines: [
        g1,
        g3,
        books,
        ...prevLines,
        diffLine("g1_g3", "GSTR-1 – GSTR-3B", g1, g3),
        lessRest(diffLine("g1_books", lessPrev ? "GSTR-1 (less earlier years' entries) – books" : "GSTR-1 – books", hasPrev ? less(g1) : g1, books)),
        lessRest(diffLine("g3_books", lessPrev ? "GSTR-3B (less earlier years' entries) – books" : "GSTR-3B – books", hasPrev ? less(g3) : g3, books)),
      ],
    },
    {
      title: "ITC other than RCM: GSTR-3B, GSTR-2B and books",
      note: `Positive difference: more ITC claimed in GSTR-3B${reclaimed ? ". ITC reversed and later reclaimed is short in the month of the reversal and more in the month it is taken back" : ""}`,
      lines: [
        itc3b,
        ...(reclaimed
          ? [
              line("itcRevIn", "of which: ITC reversed (4B), taken off above", rev3b.values.map((x) => (x && !isNil(x, 0.01) ? subHeads(ZERO, x) : null))),
              line("itcReclIn", "of which: ITC reclaimed, reversed in an earlier GSTR-3B (4D(1)), included above", recl),
            ]
          : []),
        itc2b,
        itcBooks,
        diffLine("itc3b_2b", "GSTR-3B – GSTR-2B", itc3b, itc2b),
        diffLine("itc3b_books", "GSTR-3B – books", itc3b, itcBooks),
      ],
    },
    {
      title: "ITC reversed: GSTR-3B 4B and books",
      note: "Books ITC above is already net of these reversals. A reversal in the books but not in GSTR-3B goes to GSTR-9 table 7 (or 12 if reversed next year)",
      lines: reclaimed
        ? [rev3b, line("recl3b", "Less: ITC reclaimed, reversed in an earlier GSTR-3B (4D(1))", recl), revNet3b, revBooks, diffLine("rev_diff", "GSTR-3B (net of reclaimed) – books", revNet3b, revBooks)]
        : [rev3b, revBooks, diffLine("rev_diff", "GSTR-3B – books", rev3b, revBooks)],
    },
    {
      title: "RCM output (liability): GSTR-3B 3.1(d) and books",
      note: "Inward supplies on which the firm pays tax on reverse charge: taxable value and tax (GSTR-9 4G). Positive difference: more in GSTR-3B",
      lines: [rcm3b, rcmBooks, diffLine("rcm_diff", "GSTR-3B – books", rcm3b, rcmBooks)],
    },
    {
      title: "RCM input (ITC on RCM): GSTR-3B 4A(2) + 4A(3) and books",
      note: "ITC taken on the tax paid on reverse charge (GSTR-9 6C, 6D, 6F), apart from the ITC above. Positive difference: more in GSTR-3B",
      taxable: false,
      lines: [
        rcmIn3b,
        rcmInBooks,
        diffLine("rcmIn_diff", "GSTR-3B – books", rcmIn3b, rcmInBooks),
        diffLine("rcm_gap3b", "GSTR-3B: RCM tax paid – ITC on RCM", rcmTax3b, rcmIn3b),
        diffLine("rcm_gapBooks", "Books: RCM tax paid – ITC on RCM", rcmTaxBooks, rcmInBooks),
      ],
    },
  ];
}

// ── Books by rate (RATE WISE DETAILS OF SALES, books side) ──

export interface PeriodRates {
  period: string;
  // Books' net (sales less notes, with exempt) of the period
  booksNet: Heads | null;
  // GSTR-1 as corrected, by rate, with the period's GSTR-1A (at the 1A rate
  // chosen, where it isn't read by rate)
  gstr1: RateTable | null;
  // The period's GSTR-1A not in GSTR-1's rate-wise figures read: what has no
  // rate yet, else what is typed
  oneA: Heads | null;
  // That GSTR-1A has no rate chosen: it is in the total compared, not by rate
  oneANoRate: boolean;
  // GSTR-1 + 1A net taxable value, as compared with the books
  g1Net: number | null;
  // The books by rate, as chosen
  rates: RateTable | null;
  same: boolean;
  // Same as GSTR-1 chosen but the books' total isn't GSTR-1's
  sameButDiffers: number | null;
  // Typed by rate but the rates don't add up to the books' total
  ratesDontAdd: number | null;
}

// y: the year's returns, for the GSTR-1A of each period (the books are
// compared with GSTR-1 + 1A, as they are taken from the returns)
export function periodRates(raw: WorkingState, periods: WorkPeriod[], detail: JobDetail | null, y?: YearReturns | null): PeriodRates[] {
  const state = withBookAdds(raw);
  const yearly = state.booksMode === "yearly";
  const all = periods.flatMap((p) => p.months);
  const list = yearly ? [{ key: YEAR_KEY, months: all }] : periods;
  const oneAList = oneAPeriods(y, detail, state);
  return list.map(({ key: period, months }) => {
    // A quarter's books and rates are kept on its first month; months typed
    // or filled one by one are added up
    const entry = yearly ? state.bookRates?.[period] : mergeRates(months.map((m) => state.bookRates?.[m]));
    const book = yearly ? state.booksYear : sumBooks(months.map((m) => state.books[m]));
    const booksNet = bookNet(book);
    const g1Only = gstr1Rates(detail, period, months);
    // The period's GSTR-1A (the year's, books typed for the year)
    const oneAs = oneAList.filter((p) => yearly || months.includes(p.start));
    const extra = oneAs.some((p) => p.extra) ? addRateTables(...oneAs.map((p) => p.extra)) : null;
    const less = oneAs.some((p) => p.less) ? addRateTables(...oneAs.map((p) => p.less)) : null;
    const g1 = extra || less ? subRateTables(addRateTables(g1Only, extra), less) : g1Only;
    // Not by rate: in the total compared, no rate chosen or typed
    const open = !state.oneARate && oneAs.some((p) => p.open) ? addHeads(...oneAs.map((p) => p.open)) : null;
    const oneANoRate = !!open;
    const oneA = open ?? (extra ? rateTableTotal(extra) : null);
    const rates = bookRatesOf(entry, g1);
    const g1Net = g1 || open ? round2((g1 ? rateTableTotal(g1).taxable : 0) + (open?.taxable ?? 0)) : null;
    const ratesNet = rates ? rateTableTotal(rates).taxable : null;
    return {
      period,
      booksNet,
      gstr1: g1,
      oneA,
      oneANoRate,
      g1Net,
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
  for (const k of ["sales", "notes", "itc", "rcmOut", "rcmIn", "itcReversed"] as const) {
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

// Where a figure of the summary comes from (the Excel links to it there)
export type BaseOrigin =
  // GSTR-9 tab rows (or last year's GSTR-9): per head, the cells added up
  | { kind: "r9" | "prev"; cells: Partial<Record<keyof Heads, { code: string; col: Col }[]>> }
  // The returns or the books, period by period (the Excel adds them up)
  | { kind: "returns" | "books"; key: string }
  // Worked out here, written as it is (no sheet to link to)
  | { kind: "value" };

export interface BaseSource {
  id: string;
  label: string;
  h: Heads | null;
  origin: BaseOrigin;
}

// A part of a line: a source, or an earlier line ("line:<key>"), added or
// taken off
export interface BaseTerm {
  ref: string;
  sign: 1 | -1;
}

export interface BaseLine {
  key: string;
  label: string;
  h: Heads | null;
  strong?: boolean;
  difference?: boolean;
  // "less" lines are shown as they are and taken off
  sign?: 1 | -1;
  terms: BaseTerm[];
}
export interface BaseSection {
  title: string;
  note: string;
  taxable: boolean;
  lines: BaseLine[];
}

const headsOf = (x: Values | null | undefined): Heads => ({ taxable: v(x ?? {}, "taxable"), igst: v(x ?? {}, "integrated"), cgst: v(x ?? {}, "central"), sgst: v(x ?? {}, "state"), cess: v(x ?? {}, "cess") });
const HEAD_COL: Record<keyof Heads, Col> = { taxable: "taxable", igst: "integrated", cgst: "central", sgst: "state", cess: "cess" };
const TABLE9: Record<Exclude<keyof Heads, "taxable">, string> = { igst: "9-IGST", cgst: "9-CGST", sgst: "9-SGST", cess: "9-CESS" };
const TABLE14: Record<Exclude<keyof Heads, "taxable">, string> = { igst: "14A", cgst: "14B", sgst: "14C", cess: "14D" };
const ITC_USED: Col[] = ["itcIntegrated", "itcCentral", "itcState", "itcCess"];

// The summary and the figures it is made of
export function baseWorkingFull(values: Map<string, RowResult>, y: YearReturns, books: BooksYear, state: WorkingState, detail: JobDetail | null = null): { sections: BaseSection[]; sources: BaseSource[] } {
  const hasBooks = books.months > 0;
  const sources: BaseSource[] = [];
  const src = (id: string, label: string, h: Heads | null, origin: BaseOrigin) => {
    sources.push({ id, label, h, origin });
    return id;
  };
  const allHeads = (code: string): Partial<Record<keyof Heads, { code: string; col: Col }[]>> =>
    Object.fromEntries((Object.keys(HEAD_COL) as (keyof Heads)[]).map((k) => [k, [{ code, col: HEAD_COL[k] }]]));
  const r9 = (code: string, label: string) => src(`r9:${code}`, label, headsOf(values.get(code)?.value), { kind: "r9", cells: allHeads(code) });
  const prev = (code: string, label: string) => {
    const row = state.portal?.prev?.rows?.[code];
    return src(`prev:${code}`, label, row ? headsOf(row) : null, { kind: "prev", cells: allHeads(code) });
  };
  const pay = (id: string, label: string, codes: Record<Exclude<keyof Heads, "taxable">, string>, cols: Col[]) => {
    const h = { ...ZERO };
    const cells: Partial<Record<keyof Heads, { code: string; col: Col }[]>> = {};
    for (const k of Object.keys(codes) as Exclude<keyof Heads, "taxable">[]) {
      const val = values.get(codes[k])?.value ?? {};
      h[k] = round2(cols.reduce((a, c) => a + v(val, c), 0));
      cells[k] = cols.map((col) => ({ code: codes[k], col }));
    }
    return src(id, label, h, { kind: "r9", cells });
  };

  // The returns and the books
  const g3 = src("ret:3bSales", "Sales as per GSTR-3B (3.1 a, b, c, e)", addHeads(y.b3.outward, y.b3.zeroRated, y.b3.nilExempt, y.b3.nonGst), { kind: "returns", key: "3bSales" });
  const g1 = src("ret:g1", "Sales as per GSTR-1 + 1A (net)", y.rows.net_after_1a ?? { ...ZERO }, { kind: "returns", key: "g1" });
  const rev = src("ret:3bReversed", "ITC reversed in GSTR-3B (4B)", y.b3.reversed, { kind: "returns", key: "3bReversed" });
  const reclaimed = y.reclaims?.length ? src("ret:3bReclaimed", "ITC reclaimed in GSTR-3B, reversed earlier (4D(1), in 4A)", y.b3.reclaimed, { kind: "returns", key: "3bReclaimed" }) : null;
  const rcm3b = src("ret:3bRcm", "RCM liability as per GSTR-3B 3.1(d)", y.b3.rcmInward, { kind: "returns", key: "3bRcm" });
  const rcmIn3b = src("ret:3bRcmItc", "ITC on RCM as per GSTR-3B 4A(2) + 4A(3)", { ...addHeads(y.b3.importServices, y.b3.rcm), taxable: 0 }, { kind: "returns", key: "3bRcmItc" });
  const found = earlierItems(y, detail, state);
  const earlierAmend = isNil(found.outAmend, 0.01) ? null : found.outAmend;
  const earlierLate = isNil(found.outLate, 0.01) ? null : found.outLate;
  // Last year's GSTR-9 10 – 11 has the entries found in this year's GSTR-1
  // too: those are taken out by document, and only the rest of 10 – 11 with
  // them, so nothing is taken out twice
  const prevSaid = !!state.portal?.prev?.rows?.["10"] || !!state.portal?.prev?.rows?.["11"];
  const anyFound = found.groups.length > 0;
  const rest = found.rest;
  const useRest = !!rest && !rest.keep;
  const bSales = src("books:sales", "Sales as per the books", hasBooks ? books.total.sales : null, { kind: "books", key: "sales" });
  const bNotes = src("books:notes", "Credit notes less debit notes (books)", hasBooks ? books.total.notes : null, { kind: "books", key: "notes" });
  const bExempt = src("books:exempt", "Exempt, nil-rated and non-GST (books)", hasBooks ? { ...ZERO, taxable: books.total.exempt } : null, { kind: "books", key: "exempt" });
  const bItc = src("books:itc", "ITC other than RCM as per the books (net of reversals)", hasBooks ? books.total.itc : null, { kind: "books", key: "itc" });
  const bItcRev = src("books:itcReversed", "ITC reversed in the books by journal", hasBooks ? books.total.itcReversed : null, { kind: "books", key: "itcReversed" });
  const bRcm = src("books:rcmOut", "RCM liability as per the books", hasBooks ? books.total.rcmOut : null, { kind: "books", key: "rcmOut" });
  const bRcmIn = src("books:rcmIn", "ITC on RCM as per the books", hasBooks ? { ...books.total.rcmIn, taxable: 0 } : null, { kind: "books", key: "rcmIn" });

  const byKey = new Map<string, BaseLine>();
  const valueOf = (ref: string): Heads | null => (ref.startsWith("line:") ? (byKey.get(ref.slice(5))?.h ?? null) : (sources.find((x) => x.id === ref)?.h ?? null));
  // A line: its terms added up (a part not known counts as nil); not known
  // at all when none of its parts is, or it needs the books and there are none
  const line = (key: string, label: string, terms: [string, 1 | -1][], opts: { strong?: boolean; difference?: boolean; sign?: 1 | -1; books?: boolean } = {}): BaseLine => {
    const parts = terms.map(([ref]) => valueOf(ref));
    const known = parts.some((p) => p !== null) && (!opts.books || hasBooks);
    const h = known ? terms.reduce<Heads>((a, [, sign], i) => (parts[i] ? (sign === 1 ? addHeads(a, parts[i]!) : subHeads(a, parts[i]!)) : a), { ...ZERO }) : null;
    const l: BaseLine = { key, label, h, terms: terms.map(([ref, sign]) => ({ ref, sign })), ...(opts.strong && { strong: true }), ...(opts.difference && { difference: true }), ...(opts.sign && { sign: opts.sign }) };
    byKey.set(key, l);
    return l;
  };
  const L = (key: string) => `line:${key}`;
  // The figures added to the books by hand, shown under the books' line
  // with their reasons (already in the books' figure above)
  const addLine = (key: string, groups: BookAddGroup[], sign: Partial<Record<BookAddGroup, 1 | -1>> = {}) => {
    const a = hasBooks ? bookAddsOf(state, groups, sign) : null;
    if (!a) return [];
    return [line(key, `of which added to the books separately: ${a.reasons.join("; ")}`, [[src(`add:${key}`, "Added to the books separately", a.h, { kind: "value" }), 1]])];
  };

  // Output
  const out = [
    line("o3b", "Sales as per GSTR-3B (3.1 a, b, c, e)", [[g3, 1]]),
    line("o1", "Sales as per GSTR-1 + 1A, net of credit / debit notes and amendments", [[g1, 1]]),
    line("o3b1", "Difference GSTR-3B – GSTR-1", [[L("o3b"), 1], [L("o1"), -1]], { difference: true }),
    ...(earlierAmend
      ? [line("o1Amend", "of which: earlier years' invoices amended in this year's GSTR-1 (in GSTR-1 and 3B, not in table 4; last year's GSTR-9 10 / 11)", [[src("amend:earlier", "Earlier years' amendments (GSTR-1 PDF less this year's)", earlierAmend, { kind: "value" }), 1]])]
      : []),
    // Known from this year's returns, so always taken out (not in this
    // year's books)
    ...(earlierLate ? [line("oPrevLate", "Less: earlier years' invoices declared for the first time in this year's GSTR-1 (last year's GSTR-9 10 / 11)", [[src("late:earlier", "Earlier years' invoices declared late (GSTR-1 JSONs)", earlierLate, { kind: "value" }), 1]], { sign: -1 })] : []),
    ...(earlierAmend ? [line("oPrevAmend", "Less: earlier years' invoices amended in this year's GSTR-1 (as above)", [[L("o1Amend"), 1]], { sign: -1 })] : []),
    // Nothing found: last year's 10 – 11 as they are (linked to them)
    ...(anyFound || rest?.keep
      ? []
      : [line("oPrev", "Less: last year's supplies declared in this year's returns (last year's GSTR-9 10 – 11)", [[prev("10", "Last year's GSTR-9 table 10"), 1], [prev("11", "Last year's GSTR-9 table 11"), -1]], { sign: -1 })]),
    ...(anyFound && useRest ? [line("oPrevRest", "Less: the rest of last year's GSTR-9 10 – 11, not found in this year's GSTR-1", [[src("rest:earlier", "Last year's GSTR-9 10 – 11 less the entries found in this year's GSTR-1", rest!.h, { kind: "value" }), 1]], { sign: -1 })] : []),
    ...(rest?.keep ? [line("oPrevKept", `Not reduced (unticked${rest.keep.by ? ` by ${rest.keep.by}` : ""}): last year's GSTR-9 10 – 11 not found in this year's GSTR-1`, [[src("rest:kept", "Last year's GSTR-9 10 – 11 left in", rest.h, { kind: "value" }), 1]])] : []),
    line("oNext", "Add: this year's supplies declared in next year's returns (tables 10 – 11)", [[r9("10", "GSTR-9 table 10"), 1], [r9("11", "GSTR-9 table 11"), -1]]),
    line("oAdj", "Turnover of the year as per the returns", [[L("o1"), 1], ...(earlierLate ? ([[L("oPrevLate"), -1]] as [string, 1 | -1][]) : []), ...(earlierAmend ? ([[L("oPrevAmend"), -1]] as [string, 1 | -1][]) : []), ...(anyFound ? (useRest ? ([[L("oPrevRest"), -1]] as [string, 1 | -1][]) : []) : rest?.keep ? [] : ([[L("oPrev"), -1]] as [string, 1 | -1][])), [L("oNext"), 1]], { strong: true }),
    line("oBooks", "Turnover as per the books (sales – notes + exempt)", [[bSales, 1], [bNotes, -1], [bExempt, 1]], { strong: true, books: true }),
    ...addLine("oBooksAdd", ["sales", "notes", "exempt"], { notes: -1 }),
    line("oDiff", "Difference returns – books", [[L("oAdj"), 1], [L("oBooks"), -1]], { difference: true, books: true }),
    line("o9", "Total turnover as per GSTR-9 (5N + 10 – 11)", [[r9("4N", "GSTR-9 4N"), 1], [r9("5M", "GSTR-9 5M"), 1], [r9("4G", "GSTR-9 4G"), -1], [r9("4G1", "GSTR-9 4G1"), -1], [L("oNext"), 1]]),
    line("o9Diff", "Difference GSTR-9 – books", [[L("o9"), 1], [L("oBooks"), -1]], { difference: true, books: true }),
    ...(anyFound && prevSaid
      ? [
          line("oPrev", "To compare: last year's GSTR-9 tables 10 – 11 as filed", [[prev("10", "Last year's GSTR-9 table 10"), 1], [prev("11", "Last year's GSTR-9 table 11"), -1]]),
          line("oPrevFound", "Earlier years' invoices and amendments found in this year's GSTR-1", [[src("found:earlier", "Earlier years' entries found in this year's GSTR-1", addHeads(...found.groups.map((x) => x.h)), { kind: "value" }), 1]]),
          line("oPrevGap", "Difference last year's GSTR-9 10 – 11 – this year's GSTR-1", [[L("oPrev"), 1], [L("oPrevFound"), -1]], { difference: true }),
        ]
      : []),
  ];

  // Input
  const r12 = r9("12", "GSTR-9 table 12");
  const r13 = r9("13", "GSTR-9 table 13");
  // 8A step by step from the 2B figure of the Differences tab
  const taxOf2b = (list: Bill2b[]): Heads => ({ ...addHeads(...list.map((b) => b.h)), taxable: 0 });
  const bridge = bridge2b(detail, state);
  const g2b = y.rows.itc_2b;
  const steps2b = (): BaseLine[] => {
    if (!bridge || !g2b) return [];
    const a8 = { ...headsOf(values.get("8A")?.value), taxable: 0 };
    const last = taxOf2b(bridge.prev);
    const later = taxOf2b(bridge.next);
    const other = subHeads(a8, addHeads(subHeads({ ...g2b, taxable: 0 }, last), later));
    if (isNil(last, 0.01) && isNil(later, 0.01) && isNil(other, 0.01)) return [];
    return [
      line("i2b", "ITC as per the year's GSTR-2Bs, month by month (as on the Differences tab)", [[src("ret:2b", "ITC as per GSTR-2B", { ...g2b, taxable: 0 }, { kind: "returns", key: "2b" }), 1]]),
      line("i2bPrev", `Less: last year's bills in this year's GSTR-2B (${bridge.prev.length})`, [[src("2b:prev", "Last year's bills in this year's GSTR-2B", last, { kind: "value" }), 1]], { sign: -1 }),
      line("i2bNext", `Add: this year's bills in next year's GSTR-2B (${bridge.next.length})`, [[src("2b:next", "This year's bills in next year's GSTR-2B", later, { kind: "value" }), 1]]),
      ...(isNil(other, 0.01) ? [] : [line("i2bOther", "Add: other differences of 8A (imports, ISD, amended bills, a GSTR-2B not saved, or 8A changed)", [[src("2b:other", "Other differences of 8A", other, { kind: "value" }), 1]])]),
    ];
  };
  const inp = [
    line("i4a", "ITC availed in GSTR-3B (4A, = 6A)", [[r9("6A", "GSTR-9 6A"), 1]]),
    ...(reclaimed ? [line("iReclaimed", "of which: ITC reversed earlier and reclaimed (GSTR-3B 4D(1), = 6H)", [[reclaimed, 1]])] : []),
    line("i4b", "Less: ITC reversed in GSTR-3B (4B)", [[rev, 1]], { sign: -1 }),
    ...(reclaimed ? [line("iRevNet", "of which: ITC reversed and not reclaimed (4B – 4D(1))", [[L("i4b"), 1], [L("iReclaimed"), -1]])] : []),
    line("iNet", "Net ITC as per GSTR-3B", [[L("i4a"), 1], [L("i4b"), -1]], { strong: true }),
    line("iRcm", "Less: ITC on RCM in GSTR-3B 4A(2) + 4A(3) (shown under RCM input)", [[rcmIn3b, 1]], { sign: -1 }),
    line("i6a1", "Less: last year's ITC taken this year (6A1)", [[r9("6A1", "GSTR-9 6A1"), 1]], { sign: -1 }),
    line("iPrev12", "Add back: last year's ITC reversed in this year's GSTR-3B (last year's GSTR-9 table 12)", [[prev("12", "Last year's GSTR-9 table 12"), 1]]),
    line("i12", "Less: this year's ITC reversed in next year's GSTR-3B (table 12)", [[r12, 1]], { sign: -1 }),
    line("i13", "Add: this year's ITC taken in next year's GSTR-3B (8C / 13)", [[r13, 1]]),
    line("iAdj", "ITC of the year other than RCM as per the returns", [[L("iNet"), 1], [L("iRcm"), -1], [L("i6a1"), -1], [L("i12"), -1], [L("i13"), 1], [L("iPrev12"), 1]], { strong: true }),
    line("iBooks", "ITC other than RCM as per the books (net of reversals)", [[bItc, 1]], { strong: true, books: true }),
    ...addLine("iBooksAdd", ["itc"]),
    line("iBooksRev", "of which ITC reversed in the books by journal", [[bItcRev, 1]], { books: true }),
    line("iDiff", "Difference returns – books", [[L("iAdj"), 1], [L("iBooks"), -1]], { difference: true, books: true }),
    line("i6bIp", "GSTR-9 6B: inputs", [[r9("6B-IP", "GSTR-9 6B inputs"), 1]]),
    line("i6bCg", "GSTR-9 6B: capital goods", [[r9("6B-CG", "GSTR-9 6B capital goods"), 1]]),
    line("i6bIs", "GSTR-9 6B: input services", [[r9("6B-IS", "GSTR-9 6B input services"), 1]]),
    line("i6b", "Total 6B (inputs + capital goods + input services, = 8B)", [[L("i6bIp"), 1], [L("i6bCg"), 1], [L("i6bIs"), 1]], { strong: true }),
    line("i6b12", "Less: this year's ITC reversed in next year's GSTR-3B (table 12)", [[r12, 1]], { sign: -1 }),
    line("i6b13", "Add: this year's ITC taken in next year's GSTR-3B (table 13)", [[r13, 1]]),
    line("i6bAdj", "6B of the year (6B – 12 + 13)", [[L("i6b"), 1], [L("i6b12"), -1], [L("i6b13"), 1]], { strong: true }),
    line("i6bDiff", "Difference 6B of the year – books", [[L("i6bAdj"), 1], [L("iBooks"), -1]], { difference: true, books: true }),
    ...steps2b(),
    line("i8a", "ITC as per GSTR-2B by the bill's date (8A)", [[r9("8A", "GSTR-9 8A"), 1]]),
    line("i8c", "Less: this year's ITC taken in next year's GSTR-3B (8C)", [[r9("8C", "GSTR-9 8C"), 1]], { sign: -1 }),
    line("i8d", "8D: 2B – (6B + 8C)", [[L("i8a"), 1], [L("i6b"), -1], [L("i8c"), -1]], { difference: true }),
  ];

  const rcmOut = [
    line("r3b", "RCM liability as per GSTR-3B 3.1(d)", [[rcm3b, 1]], { strong: true }),
    line("r4g", "RCM liability as per GSTR-9 (4G)", [[r9("4G", "GSTR-9 4G"), 1]]),
    line("rBooks", "RCM liability as per the books", [[bRcm, 1]], { strong: true, books: true }),
    ...addLine("rBooksAdd", ["rcmOut"]),
    line("rDiff", "Difference GSTR-3B – books", [[L("r3b"), 1], [L("rBooks"), -1]], { difference: true, books: true }),
    line("r4gDiff", "Difference GSTR-9 4G – books", [[L("r4g"), 1], [L("rBooks"), -1]], { difference: true, books: true }),
  ];
  const rcmIn = [
    line("ri3b", "ITC on RCM as per GSTR-3B 4A(2) + 4A(3)", [[rcmIn3b, 1]], { strong: true }),
    line("rItc", "ITC on RCM as per GSTR-9 (6C + 6D + 6F)", [[r9("6C", "GSTR-9 6C"), 1], [r9("6D", "GSTR-9 6D"), 1], [r9("6F", "GSTR-9 6F"), 1]]),
    line("riBooks", "ITC on RCM as per the books", [[bRcmIn, 1]], { strong: true, books: true }),
    ...addLine("riBooksAdd", ["rcmIn"]),
    line("riDiff", "Difference GSTR-3B – books", [[L("ri3b"), 1], [L("riBooks"), -1]], { difference: true, books: true }),
    line("ri9Diff", "Difference GSTR-9 (6C + 6D + 6F) – books", [[L("rItc"), 1], [L("riBooks"), -1]], { difference: true, books: true }),
    line("riGap", "RCM tax paid (4G) – ITC on RCM (6C + 6D + 6F)", [[L("r4g"), 1], [L("rItc"), -1]], { difference: true }),
  ];

  const earlierPaid = earlierTax(found);
  const paid = [
    line("pPayable", "Tax payable (table 9)", [[pay("pay:payable", "Table 9: tax payable", TABLE9, ["payable"]), 1]]),
    ...(isNil(earlierPaid, 0.01) ? [] : [line("pEarlier", "Add: tax on earlier years' items, paid through this year's GSTR-3B", [[src("val:pEarlier", "Tax on earlier years' items kept out of table 4", earlierPaid, { kind: "value" }), 1]])]),
    line("pCash", "Paid in cash", [[pay("pay:cash", "Table 9: paid in cash", TABLE9, ["cash"]), 1]]),
    line("pItc", "Paid through ITC", [[pay("pay:itc", "Table 9: paid through ITC", TABLE9, ITC_USED), 1]]),
    // Not known while a GSTR-3B's 6.1 isn't read
    ...(y.missingPaid.length ? [] : [line("pDiff", "Difference: payable – paid", [[L("pPayable"), 1], ...(isNil(earlierPaid, 0.01) ? [] : [[L("pEarlier"), 1] as [string, 1]]), [L("pCash"), -1], [L("pItc"), -1]], { difference: true })]),
    line("p14", "Differential tax on next year's items (table 14)", [[pay("pay:14", "Table 14: tax payable", TABLE14, ["payable"]), 1]]),
  ];

  return {
    sources,
    sections: [
      {
        title: "Output: returns adjusted for last year's and next year's items, against the books",
        note: "Taxable value and tax by head. Last year's items come from last year's GSTR-9 (tables 10 / 11); next year's from this year's tables 10 / 11.",
        taxable: true,
        lines: out,
      },
      {
        title: "Input: ITC in GSTR-3B adjusted for last year's and next year's items, against the books",
        note: "Other than RCM: the ITC on RCM (4A(2) + 4A(3)) is taken out here and shown under RCM input below. 6A1, 8C, 12 and 13 are as on the GSTR-9 tab. Books ITC is net of the ITC reversed in the books. 6B of the year takes off 12 and adds 13.",
        taxable: false,
        lines: inp,
      },
      {
        title: "RCM output (liability)",
        note: "Inward supplies on which tax is paid on reverse charge: taxable value and tax as per GSTR-3B 3.1(d) and GSTR-9 4G, against the books' RCM payable.",
        taxable: true,
        lines: rcmOut,
      },
      {
        title: "RCM input (ITC on RCM)",
        note: "ITC taken on the tax paid on reverse charge: GSTR-3B 4A(2) + 4A(3) and GSTR-9 6C + 6D + 6F, against the books. Kept out of the input above. Tax only.",
        taxable: false,
        lines: rcmIn,
      },
      { title: "Tax paid", note: "Table 9: payable as per 4N, paid in cash / through ITC as per GSTR-3B. A plus difference is tax short paid.", taxable: false, lines: paid },
    ],
  };
}

export const baseWorking = (values: Map<string, RowResult>, y: YearReturns, books: BooksYear, state: WorkingState, detail: JobDetail | null = null): BaseSection[] => baseWorkingFull(values, y, books, state, detail).sections;
