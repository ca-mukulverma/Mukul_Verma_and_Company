// Runs every check that is switched on for a client over a period and returns the findings and the workings the
// screens show. Pure: the caller (src/lib/audit/server.ts) loads the books and files from R2.
import { bankFindings, bookLines, brs, matchBank, suspense, suspenseFindings, type BankMatch, type Brs, type StatementLine, type SuspenseTrend } from "./bank";
import { booksFor, closingCheck, Tree } from "./books";
import { cashFindings } from "./cash";
import { compareDocs, compareGstr1, compareHsn, compareTotals, fromRegister, type HsnRow, type SaleDoc } from "./gst-returns";
import { match2b, match2bFindings, type B2bDoc, type MatchRow } from "./gstr2b";
import { interCompany, interCoFindings, type InterCo } from "./intercompany";
import { diffFindings, diffSnapshots, snapshot, wrongGroupFindings, type SnapDiff, type Snapshot } from "./ledgers";
import { registerBills, registerFindings } from "./registers";
import { rcmLines } from "./gst";
import { rcmFindings, tdsDeposits, tdsFindings, tdsWorking, type RcmRow, type TdsMonth, type TdsRow } from "./tds";
import { cashLoanFindings, cashSplitFindings, pairFindings, pairReview, purchaseRatio, ratioFindings, suggestPairs, type PairRow } from "./more";
import type { AuditSettings, Books, Finding } from "./types";

export interface RunInput {
  books: Books;
  settings: AuditSettings;
  from: string;
  to: string;
  today: string;
  b2b?: B2bDoc[];
  statements?: Record<string, StatementLine[]>; // Tally bank ledger -> statement lines
  marg?: SaleDoc[]; // Marg's sales book for the period
  finalSales?: SaleDoc[];
  hsn?: HsnRow[];
  gstr1?: SaleDoc[];
  prevSnapshot?: Snapshot | null;
  declarations?: Set<string>; // transporters with a 194C(6) declaration (normalised ledger names)
  partner?: { books: Books; settings: AuditSettings; isA: boolean } | null;
}

export interface RunResult {
  at: string;
  from: string;
  to: string;
  findings: Finding[];
  ran: string[]; // the checks that ran
  skipped: { area: string; why: string }[];
  work: {
    bank: { ledger: string; match: BankMatch; brs: Brs | null }[];
    suspense: SuspenseTrend[];
    b2b: MatchRow[];
    tds: TdsRow[];
    tdsMonths: TdsMonth[];
    rcm: RcmRow[];
    snapshot: Snapshot;
    diff: SnapDiff;
    interco: InterCo | null;
    pairs: PairRow[];
    ratio: ReturnType<typeof purchaseRatio> | null;
    closing: { ledger: string; tally: number; here: number }[];
  };
}

export function runChecks(i: RunInput): RunResult {
  const s = i.settings;
  const on = (a: string) => s.checks[a] !== false;
  const tree = new Tree(i.books.masters);
  const findings: Finding[] = [];
  const ran: string[] = [];
  const skipped: RunResult["skipped"] = [];
  const bills = registerBills(i.books, i.from, i.to, tree);

  if (on("cash")) {
    findings.push(...cashFindings(i.books, s, i.from, i.to), ...cashLoanFindings(i.books, i.from, i.to), ...cashSplitFindings(i.books, s, i.from, i.to));
    ran.push("cash");
  }

  const bankWork: RunResult["work"]["bank"] = [];
  let trends: SuspenseTrend[] = [];
  if (on("bank")) {
    for (const [ledger, st] of Object.entries(i.statements ?? {})) {
      const lines = st.filter((x) => x.date >= i.from && x.date <= i.to);
      const bk = bookLines(i.books, ledger, i.from, i.to);
      const m = matchBank(lines, bk, s.bankPairDays);
      const last = lines.map((x) => x.date).sort().pop() ?? i.to;
      const r = brs(i.books, ledger, lines, last, m, tree);
      bankWork.push({ ledger, match: m, brs: r });
      findings.push(...bankFindings(ledger, m, r, s, i.today, tree));
    }
    const banks = i.books.masters.ledgers.filter((l) => tree.isBank(l.name)).map((l) => l.name);
    const missing = banks.filter((b) => !(i.statements ?? {})[b] && booksFor(i.books, i.from, i.to).some((v) => v.lines.some((x) => x.ledger === b)));
    if (missing.length) skipped.push({ area: "bank", why: `No statement for ${missing.join(", ")}` });
    trends = suspense(i.books, i.from, i.to, i.today, tree);
    findings.push(...suspenseFindings(trends, s));
    ran.push("bank");
  }

  if (on("sales") || on("purchase")) {
    const f = registerFindings(bills, s.gstin);
    findings.push(...f.filter((x) => on(x.area)));
    ran.push("registers");
  }

  let ratio: ReturnType<typeof purchaseRatio> | null = null;
  if (on("purchase")) {
    ratio = purchaseRatio(i.books, i.from, i.to);
    findings.push(...ratioFindings(ratio, i.today));
  }

  let b2bRows: MatchRow[] = [];
  if (on("purchase")) {
    if (i.b2b?.length) {
      b2bRows = match2b(bills, i.b2b);
      findings.push(...match2bFindings(b2bRows));
      ran.push("2b");
    } else skipped.push({ area: "purchase", why: "No GSTR-2B for the period" });
  }

  if (on("gst")) {
    const tally = fromRegister(bills);
    // Marg's register covers the year so far: only its bills of the period
    const margP = (i.marg ?? []).filter((d) => d.date >= i.from && d.date <= i.to);
    const books = margP.length ? margP : tally;
    const period = i.from.slice(0, 7) === i.to.slice(0, 7) ? i.from.slice(0, 7) : `${i.from}..${i.to}`;
    if (margP.length && i.finalSales?.length) {
      findings.push(...compareTotals(i.finalSales, margP, "Final sales", "Marg sales book", period, "final_marg"));
      findings.push(...compareDocs(i.finalSales, margP, "Final sales", "Marg sales book", "gst", "final_marg"));
    }
    if (margP.length && s.software === "tally+marg") {
      // Tally only up to Marg's last day (bill by bill, and back-dated changes until Tally agrees: marg.ts, GST tab)
      const last = margP.map((d) => d.date).sort().pop() ?? "";
      findings.push(...compareTotals(margP, tally.filter((d) => d.date <= last), "Marg sales book", "Tally sales", period, "marg_tally"));
    }
    if (i.hsn?.length) findings.push(...compareHsn(i.hsn, books, period));
    if (i.gstr1?.length) findings.push(...compareGstr1(i.gstr1, books, period));
    if (!i.marg?.length && s.software === "tally+marg") skipped.push({ area: "gst", why: "Marg sales book not uploaded" });
    if (!i.hsn?.length) skipped.push({ area: "gst", why: "HSN summary not uploaded" });
    if (!i.gstr1?.length) skipped.push({ area: "gst", why: "GSTR-1 sheet not uploaded" });
    ran.push("gst");
  }

  let rcm: RcmRow[] = [];
  if (on("rcm")) {
    if (s.rcmLedgers?.length) {
      // the ledgers Admin confirmed in Settings (transport, rent, advocate ...), each with its own rule
      const lines = rcmLines(i.books, s.rcmLedgers, i.from, i.to, i.b2b ?? []);
      rcm = lines.map((l) => ({ month: l.month, date: l.date, voucher: l.voucher, guid: l.guid, party: l.party, gstin: l.gstin, billNo: l.voucher, amount: l.amount, in2b: l.rcm === 0, rcm: l.rcm }));
      findings.push(...rcmFindings(i.books, rcm));
      ran.push("rcm");
    } else skipped.push({ area: "rcm", why: "Choose the RCM ledgers (transport, rent, advocate …) in Settings" });
  }

  let tds: TdsRow[] = [], tdsMonths: TdsMonth[] = [];
  if (on("tds")) {
    tds = tdsWorking(i.books, s, i.from, i.to, i.declarations);
    tdsMonths = tdsDeposits(i.books, tds, i.today);
    findings.push(...tdsFindings(tds, tdsMonths, i.today));
    ran.push("tds");
  }

  const snap = snapshot(i.books.masters, i.to);
  let diff: SnapDiff = { added: [], removed: [], moved: [], bigChange: [] };
  if (on("ledgers")) {
    findings.push(...wrongGroupFindings(i.books.masters, s));
    diff = diffSnapshots(i.prevSnapshot ?? null, snap, s.bigChange);
    if (i.prevSnapshot) findings.push(...diffFindings(diff, i.prevSnapshot.date));
    else skipped.push({ area: "ledgers", why: "No earlier ledger snapshot to compare with (the first audit makes one)" });
    ran.push("ledgers");
  }

  let interco: InterCo | null = null;
  let pairs: PairRow[] = [];
  if (on("intercompany") && i.partner) {
    const p = i.partner;
    interco = p.isA
      ? interCompany(p.books, p.settings, i.books, s, i.from, i.to)
      : interCompany(i.books, s, p.books, p.settings, i.from, i.to);
    findings.push(...interCoFindings(interco, s, p.settings, i.to, !p.isA));
    // ledger pair by ledger pair (each brand's ledger in one = its ledger in the other)
    const set = s.pairs?.length ? s.pairs : suggestPairs(i.books, s, p.books, p.settings);
    pairs = pairReview(i.books, p.books, set, i.from, i.to);
    findings.push(...pairFindings(pairs, p.settings.name, i.to));
    ran.push("intercompany");
  } else if (on("intercompany") && s.partner) skipped.push({ area: "intercompany", why: "The other company's books are not in yet" });

  // the books here agree with Tally's own closing (only when the run reaches the day of the last pull)
  const pulled = (i.books.masters.at || "").slice(0, 10);
  const closing = pulled && i.to >= pulled ? closingCheck(i.books, i.to) : [];
  if (closing.length)
    findings.push({ key: `ledgers:books_incomplete:${i.to.slice(0, 7)}`, area: "ledgers", check: "books_incomplete", severity: "high", title: `${closing.length} ledger(s) here do not agree with Tally`, detail: `Worked out from the entries received, these differ from Tally's own closing: ${closing.slice(0, 6).map((c) => `${c.ledger} (Tally ${c.tally}, here ${c.here})`).join("; ")}${closing.length > 6 ? " …" : ""}. Entries are missing on the desk: ask MVC to check the agent's pull (Workings).`, period: i.to.slice(0, 7), date: i.to });

  // one finding per key (two checks can find the same thing)
  const seen = new Set<string>();
  const unique = findings.filter((f) => (seen.has(f.key) ? false : (seen.add(f.key), true)));
  return { at: new Date().toISOString(), from: i.from, to: i.to, findings: unique, ran, skipped, work: { bank: bankWork, suspense: trends, b2b: b2bRows, tds, tdsMonths, rcm, snapshot: snap, diff, interco, pairs, ratio, closing } };
}
