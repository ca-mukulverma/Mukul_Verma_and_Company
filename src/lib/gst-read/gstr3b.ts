import { Gstr3bRead, Heads, Payment3b, PaymentHead, paymentUsable, ZERO, ZERO_PAYMENT } from "./types";
import { amountsAfter, findLine, isoDate, monthOfPeriod } from "./pdf-lines";

// GSTR-3B: the filed PDF from the portal. Each table row is found by its
// label; its amounts are on the same line or just after (long labels wrap).

export function isGstr3bPdf(lines: string[]) {
  return lines.slice(0, 6).some((l) => /Form GSTR-3B/i.test(l));
}

const outwardRow = (a: number[] | null): Heads | null =>
  a && a.length >= 5 ? { taxable: a[a.length - 5], igst: a[a.length - 4], cgst: a[a.length - 3], sgst: a[a.length - 2], cess: a[a.length - 1] } : null;

const itcRow = (a: number[] | null): Heads | null =>
  a && a.length >= 4 ? { taxable: 0, igst: a[a.length - 4], cgst: a[a.length - 3], sgst: a[a.length - 2], cess: a[a.length - 1] } : null;

// Table 6.1, payment of tax, as the portal prints it now: each head's row
// reads total tax payable, adjustment of negative liability of the previous
// period, net tax payable, paid through ITC (integrated, central, state / UT,
// cess), paid in cash, interest paid in cash, late fee paid in cash; "-"
// where a cell doesn't apply. (Older PDFs have no adjustment and net columns:
// eight cells.) The head's name wraps ("Central" / "tax") and so do long
// amounts ("413996.0" / "0"): the next line holds the rest of the cut cells,
// in order. (A) is other than reverse charge, (B) reverse charge and 9(5)
// supplies (paid in cash). null: the table isn't in the PDF or its rows
// can't be made out.
const HEAD_ROWS: [keyof Payment3b, RegExp][] = [
  ["igst", /^Integrated(\s+tax)?(\s|$)/i],
  ["cgst", /^Central(\s+tax)?(\s|$)/i],
  ["sgst", /^State\s*\/?\s*UT(\s+tax)?(\s|$)/i],
  ["cess", /^Cess(\s|$)/i],
];
const CELL = /^(-|-?[\d,]*\d[\d,]*\.?\d*)$/;
// A whole amount (two decimals) or "-"; anything else was cut by the wrap
const whole = (t: string) => t === "-" || /^-?[\d,]+\.\d{2}$/.test(t);

// The cells of a head's row, the cut ones made whole from the lines below
export function paymentCells(lines: string[], at: number, end: number): number[] {
  const tokens = lines[at].split(/\s+/).filter(Boolean);
  const first = tokens.findIndex((t) => CELL.test(t));
  if (first < 0) return [];
  const cells = tokens.slice(first);
  if (!cells.every((t) => CELL.test(t))) return [];
  for (let i = at + 1; i < end && cells.some((c) => !whole(c)); i++) {
    if (HEAD_ROWS.some(([, p]) => p.test(lines[i])) || /^\(/.test(lines[i])) break;
    for (const frag of lines[i].split(/\s+/).filter((t) => /^[\d.,]+$/.test(t))) {
      const cut = cells.findIndex((c) => !whole(c));
      if (cut < 0) break;
      cells[cut] += frag;
    }
  }
  return cells.map((c) => (c === "-" ? 0 : Number(c.replace(/,/g, "")) || 0));
}

function paymentRow(x: number[]): PaymentHead | null {
  if (x.length >= 10) {
    // Payable net of the negative liability adjusted (GSTR-9 table 9)
    const [, , payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee] = x.slice(-10);
    return { payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee };
  }
  if (x.length >= 8) {
    const [payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee] = x.slice(-8);
    return { payable, itcIgst, itcCgst, itcSgst, itcCess, cash, interest, fee };
  }
  return null;
}

export function readPayment(lines: string[]): Payment3b | null {
  const start = findLine(lines, /^6\.1\s*Payment of tax/i);
  if (start < 0) return null;
  const a = findLine(lines, /^\(A\)\s*Other than reverse charge/i, start);
  if (a < 0) return null;
  const b = findLine(lines, /^\(B\)\s*Reverse charge/i, a);
  const after = findLine(lines, /^(Breakup of tax liability|Verification|\d+(\.\d+)?\s+[A-Z])/i, (b < 0 ? a : b) + 1);
  const endA = b >= 0 ? b : after >= 0 ? after : Math.min(lines.length, a + 20);
  const endB = b < 0 ? -1 : after >= 0 ? after : Math.min(lines.length, b + 20);
  const out = Object.fromEntries(HEAD_ROWS.map(([k]) => [k, { ...ZERO_PAYMENT }])) as Payment3b;

  const rows = (from: number, end: number) => {
    const found: [keyof Payment3b, PaymentHead | null][] = [];
    for (let i = from; i < end; i++) {
      const head = HEAD_ROWS.find(([, p]) => p.test(lines[i]));
      if (!head) continue;
      const cells = paymentCells(lines, i, end);
      if (cells.length) found.push([head[0], paymentRow(cells)]);
    }
    return found;
  };

  const partA = rows(a + 1, endA);
  // A row that can't be placed column by column: nothing is trusted
  if (!partA.length || partA.some(([, r]) => !r)) return null;
  for (const [k, r] of partA) out[k] = r!;
  if (b >= 0)
    for (const [k, r] of rows(b + 1, endB)) {
      if (!r) continue;
      const was = out[k];
      out[k] = {
        payable: was.payable + r.payable,
        itcIgst: was.itcIgst + r.itcIgst,
        itcCgst: was.itcCgst + r.itcCgst,
        itcSgst: was.itcSgst + r.itcSgst,
        itcCess: was.itcCess + r.itcCess,
        cash: was.cash + r.cash,
        interest: was.interest + r.interest,
        fee: was.fee + r.fee,
      };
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
  // 4D(1), before 4D(2): its figures are never taken from the row after it
  const at4d1 = findLine(lines, /^\(1\) ITC reclaimed/i, from);
  const at4d2 = findLine(lines, /^\(2\) Ineligible ITC/i, from);
  const reclaimed = at4d1 >= 0 && (at4d2 < 0 || at4d2 > at4d1) ? itcRow(amountsAfter(lines, at4d1, 4, at4d2 < 0 ? 3 : at4d2 - at4d1)) : null;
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
    itc: { importGoods, importServices, rcm, isd, other, reversedRules, reversedOthers, net, ineligible, reclaimed },
    unread,
    payment,
    ...(paymentLines && { paymentLines }),
  };
}
