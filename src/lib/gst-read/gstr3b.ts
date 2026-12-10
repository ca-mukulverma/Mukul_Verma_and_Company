import { Gstr3bRead, Heads, Payment3b, PaymentHead, paymentUsable, ZERO, ZERO_PAYMENT } from "./types";
import { amountsAfter, findLine, isoDate, monthOfPeriod, trailingAmounts } from "./pdf-lines";

// GSTR-3B: the filed PDF from the portal. Each table row is found by its
// label; its amounts are on the same line or just after (long labels wrap).

export function isGstr3bPdf(lines: string[]) {
  return lines.slice(0, 6).some((l) => /Form GSTR-3B/i.test(l));
}

const outwardRow = (a: number[] | null): Heads | null =>
  a && a.length >= 5 ? { taxable: a[a.length - 5], igst: a[a.length - 4], cgst: a[a.length - 3], sgst: a[a.length - 2], cess: a[a.length - 1] } : null;

const itcRow = (a: number[] | null): Heads | null =>
  a && a.length >= 4 ? { taxable: 0, igst: a[a.length - 4], cgst: a[a.length - 3], sgst: a[a.length - 2], cess: a[a.length - 1] } : null;

// Table 6.1, payment of tax. Each head's row reads: total tax payable, paid
// through ITC (integrated, central, state / UT, cess), tax paid in cash,
// interest paid in cash, late fee paid in cash; "-" where a cell doesn't
// apply. (A) is other than reverse charge, (B) reverse charge (paid in cash
// only). null: the table isn't in the PDF or its rows can't be made out.
const HEAD_ROWS: [keyof Payment3b, RegExp][] = [
  ["igst", /^Integrated\s+tax\b/i],
  ["cgst", /^Central\s+tax\b/i],
  ["sgst", /^State\s*\/?\s*UT\s+tax\b/i],
  ["cess", /^Cess\b/i],
];

function rowAmounts(lines: string[], at: number, end: number): number[] {
  const own = trailingAmounts(lines[at]);
  if (own.length) return own;
  // The label alone on its line: the amounts are on the next one
  return at + 1 < end && !HEAD_ROWS.some(([, p]) => p.test(lines[at + 1])) ? trailingAmounts(lines[at + 1]) : [];
}

export function readPayment(lines: string[]): Payment3b | null {
  const start = findLine(lines, /^6\.1\s*Payment of tax/i);
  if (start < 0) return null;
  const a = findLine(lines, /^\(A\)\s*Other than reverse charge/i, start);
  if (a < 0) return null;
  const b = findLine(lines, /^\(B\)\s*Reverse charge/i, a);
  const afterB = b < 0 ? -1 : findLine(lines, /^(Breakup of tax liability|Verification|\d+(\.\d+)?\s+[A-Z])/i, b + 1);
  const endA = b < 0 ? Math.min(lines.length, a + 12) : b;
  const endB = b < 0 ? b : afterB < 0 ? Math.min(lines.length, b + 12) : afterB;
  const out = Object.fromEntries(HEAD_ROWS.map(([k]) => [k, { ...ZERO_PAYMENT }])) as Payment3b;
  let found = 0;
  let from = a + 1;
  for (const [key, pattern] of HEAD_ROWS) {
    const at = findLine(lines.slice(0, endA), pattern, from);
    if (at < 0) continue;
    from = at + 1;
    const x = rowAmounts(lines, at, endA);
    // Every cell is printed ("-" where it doesn't apply): anything else
    // can't be placed in its column
    if (x.length < 8) return null;
    const [payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee] = x.slice(-8);
    out[key] = { payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee };
    found++;
  }
  if (!found) return null;
  if (b >= 0) {
    from = b + 1;
    for (const [key, pattern] of HEAD_ROWS) {
      const at = findLine(lines.slice(0, endB), pattern, from);
      if (at < 0) continue;
      from = at + 1;
      const x = rowAmounts(lines, at, endB);
      if (!x.length) continue;
      // Reverse charge is paid in cash: payable, (ITC cells "-"), cash, …
      const payable = x[0];
      const cash = x.length >= 6 ? x[5] : x.length >= 2 ? x[1] : x[0];
      const row: PaymentHead = out[key];
      out[key] = { ...row, payable: row.payable + payable, cash: row.cash + cash };
    }
  }
  return out;
}

export function readGstr3bPdf(lines: string[]): Gstr3bRead | null {
  const head = lines.slice(0, 14).join("\n");
  const fy = head.match(/^Year\s+(\d{4}-\d{2})/m)?.[1];
  const period = head.match(/^Period\s+([A-Za-z]+(?:\s*[-–]\s*[A-Za-z]+)?)/m)?.[1];
  const gstin = head.match(/GSTIN of the supplier\s+(\d{2}[A-Z0-9]{13})/)?.[1];
  const when = fy && period ? monthOfPeriod(fy, period) : null;
  if (!when || !gstin) return null;

  const unread: string[] = [];
  // Rows are looked for in order, each after the previous one
  let from = 0;
  const row = (label: string, pattern: RegExp, read: (a: number[] | null) => Heads | null, min: number): Heads => {
    const at = findLine(lines, pattern, from);
    const value = at >= 0 ? read(amountsAfter(lines, at, min)) : null;
    if (at >= 0) from = at + 1;
    if (!value) {
      unread.push(label);
      return { ...ZERO };
    }
    return value;
  };

  const outward = row("3.1(a)", /^\(a\) Outward taxable supplies \(other than zero rated/i, outwardRow, 5);
  const zeroRated = row("3.1(b)", /^\(b\) Outward taxable supplies \(zero rated\)/i, outwardRow, 5);
  const nilExempt = row("3.1(c)", /^\(c\s*\) Other outward supplies/i, outwardRow, 5);
  const rcmInward = row("3.1(d)", /^\(d\) Inward supplies \(liable to reverse charge\)/i, outwardRow, 5);
  const nonGst = row("3.1(e)", /^\(e\) Non-GST outward supplies/i, outwardRow, 5);
  from = Math.max(from, findLine(lines, /^4\.\s*Eligible ITC/i, from));
  const importGoods = row("4A(1)", /^\(1\) Import of goods/i, itcRow, 4);
  const importServices = row("4A(2)", /^\(2\) Import of services/i, itcRow, 4);
  const rcm = row("4A(3)", /^\(3\) Inward supplies liable to reverse charge/i, itcRow, 4);
  const isd = row("4A(4)", /^\(4\) Inward supplies from ISD/i, itcRow, 4);
  const other = row("4A(5)", /^\(5\) All other ITC/i, itcRow, 4);
  const reversedRules = row("4B(1)", /^\(1\) As per rules 38/i, itcRow, 4);
  const reversedOthers = row("4B(2)", /^\(2\) Others/i, itcRow, 4);
  const net = row("4C", /^C\. Net ITC available/i, itcRow, 4);
  const ineligible = row("4D(2)", /^\(2\) Ineligible ITC/i, itcRow, 4);
  const read6 = readPayment(lines);
  // A nil 6.1 on a return with tax on it is a misread: not kept
  const payment = paymentUsable({ payment: read6, outward, zeroRated, rcmInward }) ? read6 : null;
  const at61 = findLine(lines, /^6\.1\s*Payment of tax/i);
  const paymentLines = !payment && at61 >= 0 ? lines.slice(at61, at61 + 45).map((l) => l.slice(0, 200)) : undefined;

  return {
    form: "GSTR3B",
    source: "PDF",
    gstin,
    month: when.month,
    quarterly: when.quarterly,
    arn: head.match(/2\(c\)\.?\s*ARN\s+([A-Z0-9]{10,20})/)?.[1] ?? null,
    filedAt: isoDate(head.match(/Date of ARN\s+(\d{2}\/\d{2}\/\d{4})/i)?.[1]),
    outward,
    zeroRated,
    nilExempt,
    rcmInward,
    nonGst,
    itc: { importGoods, importServices, rcm, isd, other, reversedRules, reversedOthers, net, ineligible },
    unread,
    payment,
    ...(paymentLines && { paymentLines }),
  };
}
