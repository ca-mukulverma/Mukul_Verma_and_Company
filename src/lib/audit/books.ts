// Helpers over the books the agent sends: the group tree, which ledgers are cash / bank / tax / party, money and dates.
import type { Books, Masters, TallyLedger, Voucher } from "./types";

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const near = (a: number, b: number, tol = 1) => Math.abs(a - b) <= tol;
export const inr = (n: number) =>
  (n < 0 ? "-" : "") + "Rs " + Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

// ------------------------------------------------------------------ dates (yyyy-mm-dd strings, no time zones)
export const month = (d: string) => d.slice(0, 7);
export const days = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
export const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
export function fyOf(d: string) {
  const y = Number(d.slice(0, 4));
  const start = Number(d.slice(5, 7)) >= 4 ? y : y - 1;
  return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label: `${start}-${String((start + 1) % 100).padStart(2, "0")}` };
}
export function monthEnd(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
export function nextMonth(ym: string) {
  const [y, m] = ym.split("-").map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
}
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = month(from); m <= month(to); m = nextMonth(m)) out.push(m);
  return out;
}

/** dd-mm-yyyy, dd/mm/yyyy, dd.mm.yy, yyyy-mm-dd, 05-Nov-2026, a JS Date or an Excel serial -> yyyy-mm-dd ("" if not a date). */
export function toYmd(v: unknown): string {
  if (v instanceof Date && !isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  const s = String(v ?? "").trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{4})(\d{2})(\d{2})$/.exec(s); // Tally's 20261105
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/.exec(s);
  if (m) {
    const y = m[3].length === 2 ? "20" + m[3] : m[3];
    return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  }
  m = /^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]*(\d{2,4})$/.exec(s);
  if (m) {
    const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[2].toLowerCase());
    if (mi >= 0) {
      const y = m[3].length === 2 ? "20" + m[3] : m[3];
      return `${y}-${String(mi + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`;
    }
  }
  return "";
}

export function num(v: unknown): number {
  if (typeof v === "number") return isFinite(v) ? v : 0;
  if (v && typeof v === "object" && "result" in (v as object)) return num((v as { result: unknown }).result); // exceljs formula cell
  let s = String(v ?? "").trim();
  if (!s) return 0;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  const cr = /cr\.?$/i.test(s);
  s = s.replace(/[^0-9.]/g, "");
  const n = parseFloat(s);
  if (!isFinite(n)) return 0;
  return neg || cr ? -n : n;
}

/** An invoice number for matching: no spaces, slashes, dashes or leading zeros, upper case. */
export function invKey(no: string | undefined | null) {
  return String(no ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^0+/, "");
}
/** The last run of digits in an invoice number, without leading zeros ("SG/2627/0844" -> "844"). */
export const lastNumber = (no: string | undefined | null) => (/(\d+)(?!.*\d)/.exec(String(no ?? ""))?.[1] ?? "").replace(/^0+/, "");

// ------------------------------------------------------------------ the group tree

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.]/g, "");

export class Tree {
  private parentOf = new Map<string, string>();
  private ledgerParent = new Map<string, string>();
  readonly ledgers = new Map<string, TallyLedger>();

  constructor(m: Masters) {
    for (const g of m.groups) this.parentOf.set(norm(g.name), norm(g.parent || ""));
    for (const l of m.ledgers) {
      this.ledgerParent.set(norm(l.name), norm(l.parent || ""));
      this.ledgers.set(norm(l.name), l);
    }
  }

  ledger(name: string) {
    return this.ledgers.get(norm(name));
  }

  /** The chain of groups above a ledger (or group), nearest first. */
  chain(name: string, isGroup = false): string[] {
    const out: string[] = [];
    let g = isGroup ? norm(name) : this.ledgerParent.get(norm(name)) ?? "";
    // Tally names the top of the tree "Primary": the last real group before it is the primary group
    for (let i = 0; g && g !== "primary" && i < 30; i++) {
      out.push(g);
      g = this.parentOf.get(g) ?? "";
    }
    return out;
  }

  /** The ledger sits under this group (anywhere up the tree). Group names as in Tally, case ignored. */
  under(ledger: string, ...groups: string[]) {
    const c = this.chain(ledger);
    return groups.some((g) => c.includes(norm(g)));
  }

  /** The primary group (top of the chain). */
  primary(ledger: string, isGroup = false) {
    const c = this.chain(ledger, isGroup);
    return c[c.length - 1] ?? "";
  }

  nature(ledger: string, isGroup = false): "asset" | "liability" | "income" | "expense" | "" {
    const p = this.primary(ledger, isGroup);
    if (["capital account", "loans (liability)", "current liabilities", "suspense a/c", "branch / divisions"].includes(p)) return "liability";
    if (["fixed assets", "investments", "current assets", "misc expenses (asset)"].includes(p)) return "asset";
    if (["sales accounts", "direct incomes", "indirect incomes", "income (direct)", "income (indirect)"].includes(p)) return "income";
    if (["purchase accounts", "direct expenses", "indirect expenses", "expenses (direct)", "expenses (indirect)"].includes(p)) return "expense";
    return "";
  }

  isCash = (l: string) => this.under(l, "Cash-in-Hand", "Cash-in-hand");
  isBank = (l: string) => this.under(l, "Bank Accounts", "Bank OD A/c", "Bank OCC A/c");
  isParty = (l: string) => this.under(l, "Sundry Debtors", "Sundry Creditors");
  isDuty = (l: string) => this.under(l, "Duties & Taxes", "Duties and Taxes");
  isSales = (l: string) => this.under(l, "Sales Accounts");
  isPurchase = (l: string) => this.under(l, "Purchase Accounts");
  isSuspense = (l: string) => this.under(l, "Suspense A/c") || /suspense/i.test(l);
  isExpense = (l: string) => this.nature(l) === "expense";
}

// ------------------------------------------------------------------ tax ledgers on a voucher

export type TaxHead = "cgst" | "sgst" | "igst" | "cess" | "tds" | "tcs" | "rcm" | null;

export function taxHead(tree: Tree, ledger: string): TaxHead {
  const n = ledger.toUpperCase();
  if (!tree.isDuty(ledger) && !/GST|TDS|TCS/.test(n)) return null;
  // "12 IGST AYURVEDIC MEDICINE PURCHASES" under Purchase Accounts is the purchase itself, not tax
  if (!tree.isDuty(ledger) && (tree.isSales(ledger) || tree.isPurchase(ledger))) return null;
  if (/RCM|REVERSE/.test(n)) return "rcm";
  if (/\bTDS\b|T\.D\.S/.test(n)) return "tds";
  if (/\bTCS\b/.test(n)) return "tcs";
  if (/CESS/.test(n)) return "cess";
  if (/IGST|INTEGRATED/.test(n)) return "igst";
  if (/CGST|CENTRAL/.test(n)) return "cgst";
  if (/SGST|UTGST|STATE/.test(n)) return "sgst";
  return null;
}

/** "CGST 9%", "Output IGST @18" -> 9 / 18; null when the name has no rate. */
export function rateInName(ledger: string): number | null {
  const m = /(\d+(?:\.\d+)?)\s*%|@\s*(\d+(?:\.\d+)?)/.exec(ledger);
  const v = m ? Number(m[1] ?? m[2]) : NaN;
  return isFinite(v) && v > 0 && v <= 40 ? v : null;
}

export const GST_RATES = [0, 0.1, 0.25, 1.5, 3, 5, 6, 12, 18, 28, 40];

/**
 * The GST rate a sales or purchase ledger is for, when its name says so: "5 GST AYURVEDIC MEDICINE SALE",
 * "12 IGST ... PURCHASES", "Sales GST 18%", "Purchase @ 12%" -> 5 / 12 / 18 / 12. Null when the name has none.
 */
export function lineRate(ledger: string): number | null {
  const m = /(?:^|[\s(])(\d+(?:\.\d+)?)\s*%?\s*(?:I?GST|CGST|SGST)\b/i.exec(ledger) ?? /\bGST\b[^\d]{0,6}(\d+(?:\.\d+)?)\s*%/i.exec(ledger);
  const v = m ? Number(m[1]) : rateInName(ledger);
  return v !== null && GST_RATES.includes(v) && v > 0 ? v : null;
}

export function booksFor(b: Books, from: string, to: string): Voucher[] {
  return b.vouchers.filter((v) => !v.cancelled && !v.optional && v.date >= from && v.date <= to);
}

/** The ledger's balance at the end of a day, from Tally's opening (see openingDay): forward, or backwards for an earlier year. */
/**
 * The day the ledgers' opening balances are at. Tally gives each ledger's opening at the start of its current
 * financial year (the year of the pull), also when the books began earlier. Balances of that year run forward from
 * it; balances of an earlier year run backwards from it.
 */
export function openingDay(b: Books): string {
  const at = (b.masters.at || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(at) ? fyOf(at).from : "0000-01-01";
}

export function balanceOn(b: Books, ledger: string, day: string, tree?: Tree): number {
  const t = tree ?? new Tree(b.masters);
  const L = t.ledger(ledger);
  const od = openingDay(b);
  let bal = L?.opening ?? 0;
  const key = norm(ledger);
  for (const v of b.vouchers) {
    if (v.cancelled || v.optional) continue;
    const fwd = day >= od && v.date >= od && v.date <= day;
    const back = day < od && v.date > day && v.date < od;
    if (!fwd && !back) continue;
    for (const ln of v.lines) if (norm(ln.ledger) === key) bal += fwd ? ln.amount : -ln.amount;
  }
  return r2(bal);
}

export const sameLedger = (a: string, b: string) => norm(a) === norm(b);
export const normName = norm;

/** The party on a voucher: the voucher's party, else its first Sundry Debtor / Creditor line. */
export function partyOf(tree: Tree, v: Voucher) {
  if (v.party) return v.party;
  return v.lines.find((l) => tree.isParty(l.ledger))?.ledger ?? "";
}

/** Every ledger's balance at the end of a day (normalised name -> balance), in one pass. */
export function allBalances(b: Books, day: string): Map<string, number> {
  const od = openingDay(b);
  const bal = new Map<string, number>();
  for (const l of b.masters.ledgers) bal.set(norm(l.name), l.opening ?? 0);
  for (const v of b.vouchers) {
    if (v.cancelled || v.optional) continue;
    const fwd = day >= od && v.date >= od && v.date <= day;
    const back = day < od && v.date > day && v.date < od;
    if (!fwd && !back) continue;
    for (const ln of v.lines) bal.set(norm(ln.ledger), r2((bal.get(norm(ln.ledger)) ?? 0) + (fwd ? ln.amount : -ln.amount)));
  }
  return bal;
}

/** Ledgers whose balance worked out from the vouchers received differs from Tally's own closing (the books here are incomplete). */
export function closingCheck(b: Books, day: string): { ledger: string; tally: number; here: number }[] {
  const bal = allBalances(b, day);
  const out: { ledger: string; tally: number; here: number }[] = [];
  for (const l of b.masters.ledgers) {
    if (l.closing === undefined || /profit\s*&\s*loss/i.test(l.name)) continue;
    const here = bal.get(norm(l.name)) ?? 0;
    if (Math.abs(here - l.closing) >= 1) out.push({ ledger: l.name, tally: l.closing, here });
  }
  return out;
}
