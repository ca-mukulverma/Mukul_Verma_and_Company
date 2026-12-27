// GSTR-9 as a PDF from the portal: the system-computed summary of the year,
// or a filed GSTR-9 (last year's, for its tables 10–13). Each row is found
// by its label, in the form's order, and its amounts are on the same line or
// just after (long labels wrap). Rows not found are listed so staff can type
// them (docs/GSTR9.md §8, §13.1).

import { findLine } from "./pdf-lines";

type Values = Partial<Record<"taxable" | "central" | "state" | "integrated" | "cess" | "payable" | "cash" | "itc" | "itcCentral" | "itcState" | "itcIntegrated" | "itcCess" | "paid", number>>;

export interface Gstr9PdfRead {
  gstin: string | null;
  fy: string | null;
  // "system": the system-computed summary; "filed": a GSTR-9 as filed
  kind: "system" | "filed";
  rows: Record<string, Values>;
  unread: string[];
}

export const isGstr9Pdf = (lines: string[]) => lines.slice(0, 15).some((l) => /FORM\s*GSTR-?\s*9\b(?!\s*C)|GSTR-?9\s+System\s+Computed|Annual\s+Return/i.test(l));

// Amounts at the end of a line ("-" or blank cells as 0). Lenient: the
// portal writes "1,23,456.00", "0.00" and sometimes "0"
const AMOUNT = /^-?(\d{1,3}(,\d{2,3})*|\d+)(\.\d{1,2})?$/;
function amountsOf(line: string): number[] {
  const tokens = line.replace(/₹/g, "").split(/\s+/);
  const out: number[] = [];
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i];
    if (t === "-") out.unshift(0);
    else if (AMOUNT.test(t)) out.unshift(Number(t.replace(/,/g, "")));
    else break;
  }
  return out;
}
function amountsNear(lines: string[], at: number, min: number, lookahead = 5): number[] | null {
  for (let i = at; i < Math.min(lines.length, at + lookahead); i++) {
    const a = amountsOf(lines[i]);
    if (a.length >= min) return a;
  }
  return null;
}

type Shape = "tv" | "tax" | "pay" | "paid";
const NEED: Record<Shape, number> = { tv: 5, tax: 4, pay: 2, paid: 2 };

// code, how its label starts, the shape of its amounts
const ROWS: [string, RegExp, Shape][] = [
  ["4A", /Supplies made to un-?\s*registered persons/i, "tv"],
  ["4B", /Supplies made to registered persons/i, "tv"],
  ["4C", /Zero rated supply \(Export\) on payment of tax/i, "tv"],
  ["4D", /Supply to SEZs? on payment of tax/i, "tv"],
  ["4E", /Deemed Exports?/i, "tv"],
  ["4F", /Advances on which tax has been paid/i, "tv"],
  ["4G", /Inward supplies on which tax is to be paid on reverse charge/i, "tv"],
  ["4G1", /e-?commerce operator is required to pay tax/i, "tv"],
  ["4H", /Sub-?\s*total \(A to G/i, "tv"],
  ["4I", /Credit Notes issued in respect of transactions specified in \(?B\)?/i, "tv"],
  ["4J", /Debit Notes issued in respect of transactions specified in \(?B\)?/i, "tv"],
  ["4K", /Supplies \/ tax declared through Amendments/i, "tv"],
  ["4L", /Supplies \/ tax reduced through Amendments/i, "tv"],
  ["4M", /Sub-?\s*total \(I to L/i, "tv"],
  ["4N", /Supplies and advances on which tax is to be paid/i, "tv"],
  ["5A", /Zero rated supply \(Export\) without payment of tax/i, "tv"],
  ["5B", /Supply to SEZs? without payment of tax/i, "tv"],
  ["5C", /tax is to be paid by the recipient on reverse charge/i, "tv"],
  ["5C1", /tax is to be paid by e-?commerce operators/i, "tv"],
  ["5D", /^(D\s+)?Exempted/i, "tv"],
  ["5E", /^(E\s+)?Nil Rated/i, "tv"],
  ["5F", /Non-?GST supply/i, "tv"],
  ["5G", /Sub-?\s*total \(A to F/i, "tv"],
  ["5H", /Credit Notes issued in respect of transactions specified in A to F/i, "tv"],
  ["5I", /Debit Notes issued in respect of transactions specified in A to F/i, "tv"],
  ["5J", /Supplies declared through Amendments/i, "tv"],
  ["5K", /Supplies reduced through Amendments/i, "tv"],
  ["5L", /Sub-?\s*total \(H to K/i, "tv"],
  ["5M", /Turnover on which tax is not to be paid/i, "tv"],
  ["5N", /Total Turnover \(including advances\)/i, "tv"],
  ["6A", /Total amount of input tax credit availed through/i, "tax"],
  ["6A1", /ITC of preceding financial year/i, "tax"],
  ["6A2", /Net ITC of the financial year/i, "tax"],
  ["6C", /received from unregistered persons liable to reverse charge/i, "tax"],
  ["6D", /received from registered persons liable to reverse charge/i, "tax"],
  ["6F", /Import of services/i, "tax"],
  ["6G", /Input Tax credit received from ISD/i, "tax"],
  ["6H", /Amount of ITC reclaimed/i, "tax"],
  ["6I", /Sub-?\s*total \(B to H/i, "tax"],
  ["6J", /^(J\s+)?Difference \(I\s*-\s*A/i, "tax"],
  ["6K", /Transition Credit through TRAN-?\s*I\b(?!I)/i, "tax"],
  ["6L", /Transition Credit through TRAN-?\s*II/i, "tax"],
  ["6M", /ITC availed through ITC-01/i, "tax"],
  ["6N", /Sub-?\s*total \(K to M/i, "tax"],
  ["6O", /Total ITC availed/i, "tax"],
  ["7A", /As per Rule 37\b(?!A)/i, "tax"],
  ["7A1", /As per Rule 37A/i, "tax"],
  ["7A2", /As per Rule 38/i, "tax"],
  ["7B", /As per Rule 39/i, "tax"],
  ["7C", /As per Rule 42/i, "tax"],
  ["7D", /As per Rule 43/i, "tax"],
  ["7E", /As per section 17\s*\(5\)/i, "tax"],
  ["7F", /Reversal of TRAN-?\s*I\b(?!I)/i, "tax"],
  ["7G", /Reversal of TRAN-?\s*II/i, "tax"],
  ["7H1", /Other reversals/i, "tax"],
  ["7I", /Total ITC Reversed/i, "tax"],
  ["7J", /Net ITC Available for Utili[sz]ation/i, "tax"],
  ["8A", /ITC as per GSTR-?\s*2[AB]/i, "tax"],
  ["8B", /ITC as per sum total of 6\s*\(B\)/i, "tax"],
  ["8C", /ITC on inward supplies|availed in the next financial year/i, "tax"],
  ["8D", /^(D\s+)?Difference \[?A\s*-/i, "tax"],
  ["8E", /ITC available but not availed(?! on import)/i, "tax"],
  ["8F", /ITC available but ineligible/i, "tax"],
  ["8G", /IGST paid on import of goods/i, "tax"],
  ["8H", /IGST credit availed on import of goods \(as per/i, "tax"],
  ["8H1", /IGST credit availed on import of goods in next/i, "tax"],
  ["8I", /^(I\s+)?Difference \(G\s*-\s*H/i, "tax"],
  ["8J", /not availed on import of goods/i, "tax"],
  ["8K", /Total ITC to be lapsed/i, "tax"],
  ["9-IGST", /^Integrated Tax\b/i, "pay"],
  ["9-CGST", /^Central Tax\b/i, "pay"],
  ["9-SGST", /^State\s*\/?\s*UT Tax\b/i, "pay"],
  ["9-CESS", /^Cess\b/i, "pay"],
  ["9-INT", /^Interest\b/i, "pay"],
  ["9-FEE", /^Late fee\b/i, "pay"],
  ["9-PEN", /^Penalty\b/i, "pay"],
  ["9-OTH", /^Other\b/i, "pay"],
  ["10", /Supplies \/ tax declared through Amendments \(\+\)|Supplies \/ tax declared through/i, "tv"],
  ["11", /Supplies \/ tax reduced through/i, "tv"],
  ["12", /Reversal of ITC|ITC of the (previous |preceding )?financial year reversed/i, "tax"],
  ["13", /ITC of the (previous |preceding )?financial year(?! reversed)|(?<!Reversal of )ITC availed/i, "tax"],
];

// A filed form always has 8D = 8A – (8B + 8C), so 8C is known from the others.
// null: a row is missing, or 8C as read agrees with them
export function filed8c(rows: Record<string, Values>): Values | null {
  const [a, b, c, d] = [rows["8A"], rows["8B"], rows["8C"], rows["8D"]];
  if (!a || !b || !d) return null;
  const cols = ["central", "state", "integrated", "cess"] as const;
  const right = Object.fromEntries(cols.map((k) => [k, Math.round(((a[k] ?? 0) - (b[k] ?? 0) - (d[k] ?? 0)) * 100) / 100])) as Values;
  // Only 8D's own figure read as 8C's is put right: a figure typed stays
  const copied = !c || cols.every((k) => (c[k] ?? 0) === (d[k] ?? 0));
  return copied && cols.some((k) => Math.abs((right[k] ?? 0) - (c?.[k] ?? 0)) >= 0.01) ? right : null;
}

function shapeValues(shape: Shape, a: number[]): Values {
  if (shape === "tv") {
    const x = a.slice(-5);
    return { taxable: x[0], central: x[1], state: x[2], integrated: x[3], cess: x[4] };
  }
  if (shape === "tax") {
    const x = a.slice(-4);
    return { central: x[0], state: x[1], integrated: x[2], cess: x[3] };
  }
  if (shape === "paid") return { payable: a[0], paid: a[1] ?? 0 };
  // Table 9: payable, paid in cash, then paid through ITC: central, state /
  // UT, integrated, cess (interest and late fee have no ITC cells)
  const [itcCentral = 0, itcState = 0, itcIntegrated = 0, itcCess = 0] = a.slice(2, 6);
  return { payable: a[0], cash: a[1] ?? 0, itcCentral, itcState, itcIntegrated, itcCess, itc: Math.round(a.slice(2).reduce((s, n) => s + n, 0) * 100) / 100 };
}

// "2025-26" or "2025-2026" as the year it starts in; anything else is no year
export const fyStart = (text: string | null | undefined): number | null => {
  for (const m of (text ?? "").matchAll(/\b(20\d{2})\s*-\s*(?:20)?(\d{2})\b/g)) {
    if ((Number(m[1]) + 1) % 100 === Number(m[2])) return Number(m[1]);
  }
  return null;
};

export function readGstr9Pdf(lines: string[]): Gstr9PdfRead {
  const head = lines.slice(0, 25).join("\n");
  const gstin = head.match(/\b(\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9])\b/)?.[1] ?? null;
  const fy = head.match(/\b(20\d{2}\s*-\s*\d{2,4})\b/)?.[1]?.replace(/\s+/g, "") ?? null;
  const kind = /system\s*computed/i.test(head) ? "system" : "filed";
  const rows: Record<string, Values> = {};
  const unread: string[] = [];
  // Each table's lines: from its heading to the next table's (a row is only
  // looked for in its own table, so a row missing from the PDF can't take a
  // later table's line)
  const HEADINGS: [string, RegExp][] = [
    ["4", /^4\.?\s+Details of|Details of advances,? inward and outward supplies/i],
    ["5", /^5\.?\s+Details of|on which tax is not payable/i],
    ["6", /^6\.?\s+Details of ITC|Details of ITC (availed|as declared)/i],
    ["7", /^7\.?\s+Details of ITC|Details of ITC Reversed/i],
    ["8", /^8\.?\s+Other ITC|Other ITC related information/i],
    ["9", /^9\.?\s+Details of tax|Details of tax paid as declared/i],
    ["10", /Particulars of the transactions for the (previous )?F\.?Y\.?|^10\s+Supplies \/ tax declared/i],
    ["14", /Differential tax paid on account of declaration/i],
  ];
  const starts: { t: string; at: number }[] = [];
  let pos = 0;
  for (const [t, re] of HEADINGS) {
    const at = findLine(lines, re, pos);
    if (at >= 0) {
      starts.push({ t, at });
      pos = at + 1;
    }
  }
  const tableOf = (code: string) => (["10", "11", "12", "13"].includes(code) ? "10" : code.startsWith("9-") ? "9" : code.match(/^\d+/)![0]);
  const segment = (t: string): [number, number] => {
    const i = starts.findIndex((x) => x.t === t);
    if (i < 0) return [-1, -1];
    return [starts[i].at, i + 1 < starts.length ? starts[i + 1].at : lines.length];
  };
  let lastTable = "";
  let from = 0;
  for (const [code, pattern, shape] of ROWS) {
    const t = tableOf(code);
    const [s0, s1] = segment(t);
    if (t !== lastTable) {
      from = s0;
      lastTable = t;
    }
    if (s0 < 0) {
      unread.push(code);
      continue;
    }
    const within = lines.slice(0, s1);
    const at = findLine(within, pattern, Math.max(from, s0));
    const a = at >= 0 ? amountsNear(within, at, NEED[shape]) : null;
    if (at < 0 || !a) {
      unread.push(code);
      continue;
    }
    rows[code] = shapeValues(shape, a);
    from = at + 1;
  }
  const right = kind === "filed" ? filed8c(rows) : null;
  if (right) {
    rows["8C"] = right;
    const i = unread.indexOf("8C");
    if (i >= 0) unread.splice(i, 1);
  }
  // 6B and 6E: one label, then Inputs / Capital Goods / Input Services
  const typed = (code: string, label: RegExp, parts: [string, RegExp][]) => {
    const [s0, s1] = segment("6");
    const at = s0 < 0 ? -1 : findLine(lines.slice(0, s1), label, s0);
    for (const [sub, p] of parts) {
      const i = at < 0 ? -1 : findLine(lines.slice(0, at + 8), p, at);
      const a = i >= 0 ? amountsNear(lines, i, 4, 2) : null;
      if (a) rows[`${code}-${sub}`] = shapeValues("tax", a);
      else unread.push(`${code}-${sub}`);
    }
  };
  typed("6B", /Inward supplies \(other than imports and inward supplies liable to reverse charge/i, [
    ["IP", /\bInputs\b/i],
    ["CG", /Capital Goods/i],
    ["IS", /Input Services/i],
  ]);
  typed("6E", /Import of goods \(including supplies from SEZ/i, [
    ["IP", /\bInputs\b/i],
    ["CG", /Capital Goods/i],
  ]);
  return { gstin, fy, kind, rows, unread };
}
