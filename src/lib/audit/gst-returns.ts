// GST checking at MVC's office (SOP section 6; plan F-3 to F-5): final sales vs Marg's sales book, HSN summary
// (B2B / B2C, rate by rate) and the GSTR-1 sheet (B2B invoices and credit notes one by one, B2C vs net sales).
// The client's files are Excel sheets in their own layout: columns are found from the header names.
import { GST_RATES, inr, invKey, month, near, num, r2, toYmd } from "./books";
import type { RegisterBill } from "./registers";
import type { Finding } from "./types";

export interface SaleDoc {
  no: string;
  date: string;
  party: string;
  gstin: string;
  rate: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  kind: "INV" | "CN";
  hsn?: string;
}

const COLS: Record<string, RegExp> = {
  no: /^(invoice|inv|bill|voucher|vch|doc(ument)?|note|cn|credit note)\s*(no|number|#)\b|^(invoice|bill) ?no|^number$|^inv\.? ?no/i,
  date: /date/i,
  party: /party|customer|buyer|receiver|name of|particulars|account/i,
  gstin: /gstin|gst no|gst number|uin/i,
  rate: /^(gst )?rate|tax ?%|gst ?%|^rate/i,
  taxable: /taxable|assessable|net amount|basic/i,
  cgst: /cgst|central/i,
  sgst: /sgst|state ?\/ ?ut tax|state tax|utgst/i,
  igst: /igst|integrated/i,
  hsn: /hsn|sac/i,
  type: /^type$|doc(ument)? type|note type|vch type|voucher type/i,
  value: /invoice value|total|bill amount|gross/i,
};

/** Finds the header row (the first with a date / number column and a taxable column) and reads every row under it. */
export function readSales(rows: unknown[][], kind: "INV" | "CN" | "auto" = "auto"): { docs: SaleDoc[]; problem?: string } {
  const cell = (v: unknown) => String((v as { text?: string })?.text ?? v ?? "").trim();
  let hi = -1;
  let col: Record<string, number> = {};
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const r = rows[i].map(cell);
    const found: Record<string, number> = {};
    r.forEach((c, j) => {
      for (const k of Object.keys(COLS)) if (found[k] === undefined && c && COLS[k].test(c)) { found[k] = j; break; }
    });
    if (found.taxable !== undefined && found.no === undefined && found.date === undefined) {
      // two-line header: "Invoice Details" above "Invoice Number | Invoice date"
      (rows[i + 1] ?? []).map(cell).forEach((c, j) => {
        for (const k of ["no", "date"]) if (found[k] === undefined && c && COLS[k].test(c)) found[k] = j;
      });
    }
    if (found.taxable !== undefined && (found.no !== undefined || found.date !== undefined)) { hi = i; col = found; break; }
  }
  if (hi < 0) return { docs: [], problem: "No header row with an invoice no. / date and a taxable value column was found." };
  // a second header line under the first (e.g. "Invoice Number | Invoice date" under "Invoice Details")
  const sub = rows[hi + 1]?.map(cell) ?? [];
  sub.forEach((c, j) => {
    for (const k of ["no", "date", "cgst", "sgst", "igst"]) if (c && COLS[k].test(c) && (col[k] === undefined || k === "no" || k === "date")) col[k] = j;
  });
  const start = sub.some((c) => c && Object.values(COLS).some((re) => re.test(c))) && !toYmd(rows[hi + 1]?.[col.date ?? -1]) ? hi + 2 : hi + 1;
  const docs: SaleDoc[] = [];
  let last: SaleDoc | null = null;
  for (const r of rows.slice(start)) {
    const get = (k: string) => (col[k] !== undefined ? r[col[k]] : undefined);
    const first = cell(r[0]).toLowerCase();
    if (/^(total|grand total|sub ?total)/.test(first)) continue;
    const taxable = num(get("taxable"));
    const no = cell(get("no"));
    const date = toYmd(get("date"));
    if (!taxable && !no) continue;
    let rate = num(get("rate"));
    if (rate > 0 && rate < 1) rate = r2(rate * 100);
    const t = cell(get("type")).toUpperCase();
    const isCn = kind === "CN" || (kind === "auto" && (/^C|CREDIT|^CN/.test(t) || taxable < 0));
    // a line with no invoice no., party or GSTIN is a further rate line of the invoice above it
    const cont = !no && !cell(get("party")) && !cell(get("gstin")) && !!last;
    const d: SaleDoc = {
      no: no || (cont ? last!.no : ""),
      date: date || (cont ? last!.date : ""),
      party: cell(get("party")) || (cont ? last!.party : ""),
      gstin: (cell(get("gstin")) || (cont ? last!.gstin : "")).toUpperCase(),
      rate,
      taxable: Math.abs(taxable),
      cgst: Math.abs(num(get("cgst"))),
      sgst: Math.abs(num(get("sgst"))),
      igst: Math.abs(num(get("igst"))),
      kind: isCn ? "CN" : "INV",
      hsn: cell(get("hsn")) || undefined,
    };
    if (!d.rate && d.taxable) {
      const raw = ((d.cgst + d.sgst + d.igst) / d.taxable) * 100;
      d.rate = GST_RATES.find((x) => Math.abs(x - raw) <= 0.2) ?? r2(raw);
    }
    docs.push(d);
    if (no) last = d;
  }
  return { docs };
}

export const fromRegister = (bills: RegisterBill[]): SaleDoc[] =>
  bills
    .filter((b) => b.kind === "sales" || b.kind === "credit_note")
    .map((b) => {
      const raw = b.taxable ? ((b.cgst + b.sgst + b.igst) / b.taxable) * 100 : 0;
      return { no: b.number, date: b.date, party: b.party, gstin: b.gstin, rate: GST_RATES.find((x) => Math.abs(x - raw) <= 0.2) ?? r2(raw), taxable: b.taxable, cgst: b.cgst, sgst: b.sgst, igst: b.igst, kind: b.kind === "credit_note" ? "CN" : "INV" };
    });

const tax = (d: { cgst: number; sgst: number; igst: number }) => d.cgst + d.sgst + d.igst;
const sign = (d: SaleDoc) => (d.kind === "CN" ? -1 : 1);

export interface Totals { taxable: number; tax: number; count: number }
export function totals(docs: SaleDoc[]): Totals {
  return docs.reduce((t, d) => ({ taxable: r2(t.taxable + sign(d) * d.taxable), tax: r2(t.tax + sign(d) * tax(d)), count: t.count + 1 }), { taxable: 0, tax: 0, count: 0 });
}

/** Rate-wise net (invoices minus credit notes), split B2B (with GSTIN) and B2C. */
export function byRate(docs: SaleDoc[]) {
  const out = new Map<string, { b2b: Totals; b2c: Totals }>();
  for (const d of docs) {
    const k = String(d.rate);
    const e = out.get(k) ?? { b2b: { taxable: 0, tax: 0, count: 0 }, b2c: { taxable: 0, tax: 0, count: 0 } };
    const side = d.gstin ? e.b2b : e.b2c;
    side.taxable = r2(side.taxable + sign(d) * d.taxable);
    side.tax = r2(side.tax + sign(d) * tax(d));
    side.count++;
    out.set(k, e);
  }
  return out;
}

/** Two invoice lists, invoice by invoice (several lines of one invoice are added up first). */
export function compareDocs(a: SaleDoc[], b: SaleDoc[], aName: string, bName: string, area: "gst", tag: string): Finding[] {
  const group = (ds: SaleDoc[]) => {
    const m = new Map<string, SaleDoc>();
    for (const d of ds) {
      const k = d.kind + ":" + invKey(d.no);
      const e = m.get(k);
      if (e) { e.taxable = r2(e.taxable + d.taxable); e.cgst = r2(e.cgst + d.cgst); e.sgst = r2(e.sgst + d.sgst); e.igst = r2(e.igst + d.igst); }
      else m.set(k, { ...d });
    }
    return m;
  };
  const A = group(a), B = group(b);
  const out: Finding[] = [];
  for (const [k, x] of A) {
    const y = B.get(k);
    const what = `${x.kind === "CN" ? "Credit note" : "Invoice"} ${x.no} (${x.party || x.gstin || "no party"})`;
    if (!y) {
      out.push({ key: `gst:${tag}:missing_b:${k}`, area, check: `${tag}_missing`, severity: "high", title: `In ${aName}, not in ${bName}`, detail: `${what} of ${x.date}: taxable ${inr(x.taxable)}, tax ${inr(tax(x))}.`, date: x.date, voucher: x.no, party: x.party, amount: x.taxable, period: x.date ? month(x.date) : undefined });
      continue;
    }
    const why: string[] = [];
    if (!near(x.taxable, y.taxable, 1)) why.push(`taxable ${inr(x.taxable)} vs ${inr(y.taxable)}`);
    if (!near(tax(x), tax(y), 1)) why.push(`tax ${inr(tax(x))} vs ${inr(tax(y))}`);
    if (x.gstin && y.gstin && x.gstin !== y.gstin) why.push(`GSTIN ${x.gstin} vs ${y.gstin}`);
    if (!!x.gstin !== !!y.gstin) why.push(x.gstin ? `B2B in ${aName}, B2C in ${bName}` : `B2C in ${aName}, B2B in ${bName}`);
    if (x.date && y.date && x.date !== y.date) why.push(`date ${x.date} vs ${y.date}`);
    if (why.length)
      out.push({ key: `gst:${tag}:diff:${k}`, area, check: `${tag}_diff`, severity: why.some((w) => !w.startsWith("date")) ? "high" : "low", title: `${aName} and ${bName} differ`, detail: `${what}: ${why.join("; ")} (${aName} vs ${bName}).`, date: x.date, voucher: x.no, party: x.party, amount: r2(x.taxable - y.taxable), period: x.date ? month(x.date) : undefined });
  }
  for (const [k, y] of B)
    if (!A.has(k))
      out.push({ key: `gst:${tag}:missing_a:${k}`, area, check: `${tag}_missing`, severity: "high", title: `In ${bName}, not in ${aName}`, detail: `${y.kind === "CN" ? "Credit note" : "Invoice"} ${y.no} (${y.party || y.gstin}) of ${y.date}: taxable ${inr(y.taxable)}.`, date: y.date, voucher: y.no, party: y.party, amount: y.taxable, period: y.date ? month(y.date) : undefined });
  return out;
}

export function compareTotals(a: SaleDoc[], b: SaleDoc[], aName: string, bName: string, period: string, tag: string): Finding[] {
  const x = totals(a), y = totals(b);
  if (near(x.taxable, y.taxable, 1) && near(x.tax, y.tax, 1)) return [];
  return [{ key: `gst:${tag}:total:${period}`, area: "gst", check: `${tag}_total`, severity: "high", title: `${aName} total does not match ${bName}`, detail: `${period}: ${aName} taxable ${inr(x.taxable)} tax ${inr(x.tax)}; ${bName} taxable ${inr(y.taxable)} tax ${inr(y.tax)}.`, amount: r2(x.taxable - y.taxable), period }];
}

export interface HsnRow { hsn: string; rate: number; taxable: number; tax: number; b2b: boolean | null }

export function readHsn(rows: unknown[][], b2bDefault: boolean | null): { rows: HsnRow[]; problem?: string } {
  const r = readSales(rows.map((x) => x), "INV");
  if (r.problem) return { rows: [], problem: "No header row with HSN and taxable value columns was found." };
  return { rows: r.docs.filter((d) => d.hsn || d.taxable).map((d) => ({ hsn: d.hsn ?? "", rate: d.rate, taxable: d.taxable, tax: r2(tax(d)), b2b: b2bDefault })) };
}

/** HSN summary rate by rate (B2B and B2C separately when the summary is split) vs the books. */
export function compareHsn(hsn: HsnRow[], books: SaleDoc[], period: string): Finding[] {
  const want = byRate(books);
  const out: Finding[] = [];
  const split = hsn.some((h) => h.b2b !== null);
  const got = new Map<string, { b2b: number; b2c: number; all: number }>();
  for (const h of hsn) {
    const e = got.get(String(h.rate)) ?? { b2b: 0, b2c: 0, all: 0 };
    if (h.b2b === true) e.b2b = r2(e.b2b + h.taxable);
    else if (h.b2b === false) e.b2c = r2(e.b2c + h.taxable);
    e.all = r2(e.all + h.taxable);
    got.set(String(h.rate), e);
  }
  for (const rate of new Set([...want.keys(), ...got.keys()])) {
    const w = want.get(rate), g = got.get(rate);
    const wb2b = w?.b2b.taxable ?? 0, wb2c = w?.b2c.taxable ?? 0;
    const checks: [string, number, number][] = split
      ? [["B2B", g?.b2b ?? 0, wb2b], ["B2C", g?.b2c ?? 0, wb2c]]
      : [["total", g?.all ?? 0, r2(wb2b + wb2c)]];
    for (const [side, have, need] of checks)
      if (!near(have, need, 1))
        out.push({ key: `gst:hsn:${period}:${rate}:${side}`, area: "gst", check: "hsn_rate", severity: "high", title: `HSN summary at ${rate}% (${side}) does not match the books`, detail: `${period}: HSN summary ${inr(have)}, books (sales minus credit notes) ${inr(need)}.`, amount: r2(have - need), period });
  }
  return out;
}

/** GSTR-1 sheet: B2B invoices and credit notes one by one; B2C rate-wise vs books' net (sales - credit notes). */
export function compareGstr1(sheet: SaleDoc[], books: SaleDoc[], period: string): Finding[] {
  const out = compareDocs(books.filter((d) => d.gstin), sheet.filter((d) => d.gstin), "books", "GSTR-1 sheet", "gst", "gstr1_b2b");
  const wb = byRate(books), sb = byRate(sheet);
  for (const rate of new Set([...wb.keys(), ...sb.keys()])) {
    const need = wb.get(rate)?.b2c.taxable ?? 0, have = sb.get(rate)?.b2c.taxable ?? 0;
    if (!near(need, have, 1))
      out.push({ key: `gst:gstr1_b2c:${period}:${rate}`, area: "gst", check: "gstr1_b2c", severity: "high", title: `GSTR-1 B2C at ${rate}% does not match net sales`, detail: `${period}: GSTR-1 sheet ${inr(have)}; books' B2C sales minus credit notes ${inr(need)}.`, amount: r2(have - need), period });
  }
  return out;
}
