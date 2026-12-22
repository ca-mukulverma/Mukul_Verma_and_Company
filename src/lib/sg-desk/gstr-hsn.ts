/* eslint-disable @typescript-eslint/no-explicit-any */
// HSN summary as GSTR-1 Table 12 wants it (docs/SG_DESK.md, "HSN summary
// for the return"). The rules:
//  1. Two tables, B2B (to GSTINs) and B2C (everyone else), one file.
//  2. One line per HSN + rate in each table: the same HSN at the same rate
//     never appears twice, whatever units or descriptions the bills used.
//  3. UQC from the GST list (NOS, KGS, MTR ...); a unit that is not on it
//     becomes OTH. When one HSN + rate was sold in more than one unit, the
//     line takes the unit with the most value and the quantity in that unit;
//     the other quantity is shown as a point to look at.
//  4. Services (SAC, starting 99): UQC NA, quantity 0.
//  5. HSN digits only, 4 / 6 / 8 long. B2B needs at least 4 digits (turnover
//     up to 5 crore) or 6 (above 5 crore); B2C too above 5 crore.
//  6. Rate must be a GST rate; tax must be about taxable × rate; CGST = SGST.
//  7. B2B and B2C totals tie to the bills (bills with a GSTIN are B2B).
import { HEADS, rateKey, share } from "./hsn";
import { r2, round } from "./util";

export type HsnKind = "b2b" | "b2c";
export const KINDS: HsnKind[] = ["b2b", "b2c"];
export const KIND_NAMES: Record<HsnKind, string> = { b2b: "B2B (registered buyers)", b2c: "B2C (others)" };

export const GST_RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];

// The GST portal's UQC list
export const UQC_LIST = [
  "BAG", "BAL", "BDL", "BKL", "BOU", "BOX", "BTL", "BUN", "CAN", "CBM", "CCM", "CMS", "CTN", "DOZ", "DRM", "GGK", "GMS", "GRS", "GYD", "KGS", "KLR", "KME", "LTR", "MLS", "MLT", "MTR", "MTS", "NOS", "OTH", "PAC", "PCS", "PRS", "QTL", "ROL", "SET", "SQF", "SQM", "SQY", "TBS", "TGM", "THD", "TON", "TUB", "UGS", "UNT", "YDS", "NA",
];

// Units as typed in Tally / billing software -> UQC
const UNIT_MAP: Record<string, string> = {
  NO: "NOS", NOS: "NOS", NUMBER: "NOS", NUMBERS: "NOS", "NO.": "NOS", "NOS.": "NOS", EA: "NOS", EACH: "NOS",
  PC: "PCS", PCS: "PCS", PIECE: "PCS", PIECES: "PCS", "PCS.": "PCS",
  KG: "KGS", KGS: "KGS", KILO: "KGS", KILOGRAM: "KGS", KILOGRAMS: "KGS", "KG.": "KGS",
  GM: "GMS", GMS: "GMS", G: "GMS", GRAM: "GMS", GRAMS: "GMS", GRM: "GMS",
  MT: "MTS", MTS: "MTS", TONNE: "MTS", TONNES: "MTS", "METRIC TON": "MTS", TON: "TON", TONS: "TON",
  QTL: "QTL", QUINTAL: "QTL",
  M: "MTR", MTR: "MTR", MTRS: "MTR", METER: "MTR", METERS: "MTR", METRE: "MTR", METRES: "MTR", RMT: "MTR",
  CM: "CMS", CMS: "CMS", KM: "KME", KME: "KME",
  FT: "OTH", FEET: "OTH", INCH: "OTH",
  SQFT: "SQF", "SQ FT": "SQF", "SQ.FT": "SQF", "SQ.FT.": "SQF", SFT: "SQF", SQF: "SQF",
  SQM: "SQM", "SQ M": "SQM", "SQ.M": "SQM", "SQ MTR": "SQM", SQMTR: "SQM", SQY: "SQY", "SQ YD": "SQY",
  CBM: "CBM", CUM: "CBM", CCM: "CCM", CC: "CCM",
  L: "LTR", LT: "LTR", LTR: "LTR", LTRS: "LTR", LITRE: "LTR", LITRES: "LTR", LITER: "LTR", LITERS: "LTR",
  ML: "MLT", MLT: "MLT", KL: "KLR", KLR: "KLR",
  BAG: "BAG", BAGS: "BAG", BOX: "BOX", BOXES: "BOX", BXS: "BOX", BTL: "BTL", BOTTLE: "BTL", BOTTLES: "BTL",
  BDL: "BDL", BUNDLE: "BDL", BUNDLES: "BDL", BUN: "BUN", BUNCH: "BUN",
  CAN: "CAN", CANS: "CAN", CTN: "CTN", CARTON: "CTN", CARTONS: "CTN", DRUM: "DRM", DRM: "DRM", DRUMS: "DRM",
  DOZ: "DOZ", DOZEN: "DOZ", DZN: "DOZ", GRS: "GRS", GROSS: "GRS",
  PAC: "PAC", PACK: "PAC", PACKET: "PAC", PACKETS: "PAC", PKT: "PAC", PKTS: "PAC",
  PRS: "PRS", PAIR: "PRS", PAIRS: "PRS", PR: "PRS",
  ROL: "ROL", ROLL: "ROL", ROLLS: "ROL", SET: "SET", SETS: "SET", TUB: "TUB", TUBE: "TBS", TUBES: "TBS", TBS: "TBS",
  UNT: "UNT", UNIT: "UNT", UNITS: "UNT", YDS: "YDS", YARD: "YDS", YARDS: "YDS",
  COIL: "OTH", LOT: "OTH", JOB: "OTH", OTH: "OTH", OTHERS: "OTH", NA: "NA",
};

export function cleanHsn(h: unknown): string {
  let s = String(h ?? "").trim();
  if (/^\d+\.0$/.test(s)) s = s.slice(0, -2);
  return s.replace(/[\s.\-/]/g, "");
}

export const isService = (hsn: string) => hsn.startsWith("99");

// [UQC, true when it had to become OTH]
export function toUqc(unit: unknown): [string, boolean] {
  const u = String(unit ?? "").trim().toUpperCase().replace(/\s+/g, " ");
  if (!u) return ["OTH", true];
  const code = u.split("-")[0].trim();
  if (UQC_LIST.includes(code)) return [code, false];
  if (UNIT_MAP[u]) return [UNIT_MAP[u], UNIT_MAP[u] === "OTH" && u !== "OTH" && u !== "OTHERS"];
  const noDot = u.replace(/\./g, "");
  if (UNIT_MAP[noDot]) return [UNIT_MAP[noDot], UNIT_MAP[noDot] === "OTH"];
  return ["OTH", true];
}

const fmt = (v: number) => v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ── B2B / B2C ───────────────────────────────────────────────────────────────

export const billKind = (bill: any): HsnKind => (String(bill?.party?.gstin ?? "").trim() ? "b2b" : "b2c");

// The Excel's HSN sheet is one table ("all") when the billing software does
// not split it. Each line is then shared between B2B and B2C by the credit
// bills: their lines of that HSN and rate, else their value at that rate,
// else their whole value. Totals stay exactly the sheet's.
export function splitByBills(rows: any[], bills: any[]): any[] {
  const byHsnRate: Record<string, Record<HsnKind, number>> = {};
  const byRate: Record<string, Record<HsnKind, number>> = {};
  const whole: Record<HsnKind, number> = { b2b: 0, b2c: 0 };
  for (const b of bills) {
    const k = billKind(b);
    whole[k] += Number(b.taxable) || 0;
    for (const i of b.items ?? []) {
      const amt = Math.abs(Number(i.amount) || 0);
      const rk = rateKey(i.gst_rate);
      ((byRate[rk] ??= { b2b: 0, b2c: 0 })[k] += amt);
      const h = cleanHsn(i.hsn);
      if (h) ((byHsnRate[`${h}|${rk}`] ??= { b2b: 0, b2c: 0 })[k] += amt);
    }
  }
  const out: any[] = [];
  for (const r of rows) {
    if (r.kind === "b2b" || r.kind === "b2c") {
      out.push(r);
      continue;
    }
    const rk = rateKey(r.rate);
    const w = [byHsnRate[`${cleanHsn(r.hsn)}|${rk}`], byRate[rk], whole].find((x) => x && x.b2b + x.b2c > 0) ?? { b2b: 1, b2c: 0 };
    if (!w.b2c || !w.b2b) {
      out.push({ ...r, kind: w.b2b ? "b2b" : "b2c" });
      continue;
    }
    const a: any = { ...r, kind: "b2b" };
    const c: any = { ...r, kind: "b2c" };
    for (const h of [...HEADS, "value"]) {
      const [x, y] = share(Number(r[h]) || 0, [w.b2b, w.b2c]);
      a[h] = x;
      c[h] = y;
    }
    const q = Number(r.qty) || 0;
    a.qty = round((q * w.b2b) / (w.b2b + w.b2c), 3);
    c.qty = round(q - a.qty, 3);
    a.split = c.split = true;
    out.push(a, c);
  }
  return out;
}

// ── the return's lines ──────────────────────────────────────────────────────

export interface ReturnLine {
  kind: HsnKind;
  hsn: string;
  desc: string;
  uqc: string;
  qty: number;
  value: number;
  rate: number;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
  notes: string[];
}

export interface ReturnHsn {
  b2b: ReturnLine[];
  b2c: ReturnLine[];
  // must be put right before filing
  problems: string[];
  // worth a look; the return can be filed
  notes: string[];
}

export interface HsnRules {
  // 4: aggregate turnover up to 5 crore; 6: above 5 crore
  digits?: 4 | 6;
}

// One line per table + HSN + rate, with every rule above applied
export function returnHsn(rows: any[], rules: HsnRules = {}): ReturnHsn {
  const digits = rules.digits ?? 4;
  const problems: string[] = [];
  const notes: string[] = [];
  const groups = new Map<string, any[]>();
  for (const r of rows) {
    const taxable = Number(r.taxable) || 0;
    const tax = (Number(r.igst) || 0) + (Number(r.cgst) || 0) + (Number(r.sgst) || 0) + (Number(r.cess) || 0);
    if (!taxable && !tax && !(Number(r.qty) || 0)) continue;
    const kind: HsnKind = r.kind === "b2b" ? "b2b" : "b2c";
    const k = `${kind}|${cleanHsn(r.hsn)}|${rateKey(r.rate)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const out: ReturnHsn = { b2b: [], b2c: [], problems, notes };
  for (const [k, grp] of groups) {
    const [kind, hsn, rk] = k.split("|") as [HsnKind, string, string];
    const rate = Number(rk);
    const where = `${kind.toUpperCase()} HSN ${hsn || "(blank)"} at ${rate}%`;
    const line: ReturnLine = { kind, hsn, desc: "", uqc: "", qty: 0, value: 0, rate, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0, notes: [] };
    for (const r of grp) for (const h of [...HEADS, "value"] as const) (line as any)[h] += Number(r[h]) || 0;
    for (const h of [...HEADS, "value"] as const) (line as any)[h] = r2((line as any)[h]);
    if (!line.value) line.value = r2(line.taxable + line.igst + line.cgst + line.sgst + line.cess);
    // description of the biggest part
    const big = [...grp].sort((a, b) => (Number(b.taxable) || 0) - (Number(a.taxable) || 0));
    line.desc = String(big.find((r) => String(r.desc ?? "").trim())?.desc ?? "").trim();

    // rule 4 / 3: units
    if (isService(hsn)) {
      line.uqc = "NA";
      line.qty = 0;
    } else {
      const byUqc = new Map<string, { qty: number; taxable: number; from: Set<string> }>();
      for (const r of grp) {
        const [u, other] = toUqc(r.uqc);
        const e = byUqc.get(u) ?? { qty: 0, taxable: 0, from: new Set<string>() };
        e.qty += Number(r.qty) || 0;
        e.taxable += Math.abs(Number(r.taxable) || 0);
        if (other && String(r.uqc ?? "").trim()) e.from.add(String(r.uqc).trim());
        byUqc.set(u, e);
      }
      const units = [...byUqc.entries()].sort((a, b) => b[1].taxable - a[1].taxable);
      const [main, e] = units[0];
      line.uqc = main;
      line.qty = round(e.qty, 3);
      if (e.from.size) line.notes.push(`unit ${[...e.from].join(", ")} is not a GST UQC, shown as OTH`);
      else if (main === "OTH" && !e.qty) line.notes.push("unit not given, shown as OTH");
      if (units.length > 1) {
        const rest = units.slice(1).map(([u, x]) => `${round(x.qty, 3)} ${u}`).join(", ");
        line.notes.push(`also sold in other units (${rest}); quantity shown is ${line.qty} ${main} only. Convert and add it if the units can be converted.`);
      }
      if (line.qty <= 0 && line.taxable > 0) line.notes.push("quantity is 0 for goods");
    }

    // rule 5: HSN
    if (!hsn) problems.push(`${where}: HSN is missing (${fmt(line.taxable)} taxable).`);
    else if (!/^\d+$/.test(hsn)) problems.push(`${where}: HSN must be digits only.`);
    else if (![4, 6, 8].includes(hsn.length)) problems.push(`${where}: HSN must be 4, 6 or 8 digits long.`);
    else if (hsn.length < digits && (kind === "b2b" || digits === 6)) problems.push(`${where}: at least ${digits} digits are needed.`);

    // rule 6: rate and tax
    if (!GST_RATES.includes(rate)) problems.push(`${where}: ${rate}% is not a GST rate.`);
    const tax = line.igst + line.cgst + line.sgst;
    const want = (line.taxable * rate) / 100;
    if (Math.abs(tax - want) > Math.max(2, want * 0.005)) line.notes.push(`tax ${fmt(tax)} is not ${rate}% of ${fmt(line.taxable)} (${fmt(want)})`);
    if (Math.abs(line.cgst - line.sgst) > 1) line.notes.push(`CGST ${fmt(line.cgst)} and SGST ${fmt(line.sgst)} differ`);
    if (line.taxable < 0) problems.push(`${where}: taxable value is negative.`);
    if (line.notes.length) notes.push(`${where}: ${line.notes.join("; ")}.`);
    out[kind].push(line);
  }
  for (const kind of KINDS) out[kind].sort((a, b) => (a.hsn < b.hsn ? -1 : a.hsn > b.hsn ? 1 : a.rate - b.rate));
  return out;
}

export function lineTotals(lines: ReturnLine[]) {
  const t = { count: lines.length, qty: 0, value: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };
  for (const l of lines) for (const h of ["qty", "value", ...HEADS] as const) (t as any)[h] += (l as any)[h];
  for (const h of ["value", ...HEADS] as const) (t as any)[h] = r2((t as any)[h]);
  t.qty = round(t.qty, 3);
  return t;
}

// ── the Excel ───────────────────────────────────────────────────────────────

export const RETURN_HEAD = ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"];
const RETURN_KEYS = ["hsn", "desc", "uqc", "qty", "value", "rate", "taxable", "igst", "cgst", "sgst", "cess"] as const;

export interface TieOut {
  kind: HsnKind;
  bills: Record<string, number>;
  hsn: Record<string, number>;
}

// One file: hsn(b2b), hsn(b2c) in the GST offline tool's layout, and a
// Check sheet (totals against the bills, points to look at)
export async function returnXlsx(h: ReturnHsn, meta: { firm: string; gstin?: string; period: string; tie?: TieOut[]; sheets?: { name: string; rows: (string | number | null)[][] }[] }): Promise<ArrayBuffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const money = "#,##0.00";
  for (const kind of KINDS) {
    const ws = wb.addWorksheet(`hsn(${kind})`);
    const lines = h[kind];
    const t = lineTotals(lines);
    ws.addRow([`Summary For HSN(12) - ${kind === "b2b" ? "B2B" : "B2C"}`]).font = { bold: true };
    const lab = ws.addRow(["No. of HSN", "", "", "Total Quantity", "Total Value", "", "Total Taxable Value", "Total Integrated Tax", "Total Central Tax", "Total State/UT Tax", "Total Cess"]);
    lab.font = { bold: true };
    ws.addRow([new Set(lines.map((l) => l.hsn)).size, "", "", t.qty, t.value, "", t.taxable, t.igst, t.cgst, t.sgst, t.cess]);
    const head = ws.addRow(RETURN_HEAD);
    head.font = { bold: true };
    head.eachCell((c) => (c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDDEBF7" } }));
    for (const l of lines) ws.addRow(RETURN_KEYS.map((k) => (l as any)[k]));
    ws.columns.forEach((col, i) => {
      col.width = [12, 34, 8, 15, 16, 7, 16, 18, 16, 16, 12][i] ?? 14;
      if (i >= 4 && i !== 5) col.numFmt = money;
    });
    ws.views = [{ state: "frozen", ySplit: 4 }];
  }
  const ck = wb.addWorksheet("Check");
  ck.addRow([`${meta.firm}${meta.gstin ? ` (${meta.gstin})` : ""} – HSN summary for GSTR-1, ${meta.period}`]).font = { bold: true };
  ck.addRow([]);
  ck.addRow(["Table", "Lines", "Taxable value", "IGST", "CGST", "SGST", "Cess", "Bills: taxable", "Bills: IGST", "Bills: CGST", "Bills: SGST", "Matches"]).font = { bold: true };
  for (const kind of KINDS) {
    const t = lineTotals(h[kind]);
    const tie = meta.tie?.find((x) => x.kind === kind);
    const b = tie?.bills ?? {};
    const ok = tie ? HEADS.every((k) => Math.abs((b[k] ?? 0) - (t as any)[k]) <= 1) : null;
    ck.addRow([kind.toUpperCase(), t.count, t.taxable, t.igst, t.cgst, t.sgst, t.cess, b.taxable ?? null, b.igst ?? null, b.cgst ?? null, b.sgst ?? null, ok === null ? "" : ok ? "Yes" : "NO"]);
  }
  ck.addRow([]);
  ck.addRow(["Rules followed: one line per HSN and rate in each table; B2B = bills to a GSTIN; units as GST UQC; services (99..) with UQC NA and no quantity."]);
  if (h.problems.length) {
    ck.addRow([]);
    ck.addRow(["To correct before filing"]).font = { bold: true, color: { argb: "FFC00000" } };
    for (const p of h.problems) ck.addRow([p]);
  }
  if (h.notes.length) {
    ck.addRow([]);
    ck.addRow(["Points to look at"]).font = { bold: true };
    for (const p of h.notes) ck.addRow([p]);
  }
  ck.getColumn(1).width = 14;
  for (let i = 3; i <= 11; i++) ck.getColumn(i).numFmt = money;
  for (const s of meta.sheets ?? []) {
    const ws = wb.addWorksheet(s.name);
    s.rows.forEach((r, i) => (ws.addRow(r).font = { bold: i === 0 }));
    s.rows[0]?.forEach((h, i) => {
      ws.getColumn(i + 1).width = h === "Party" ? 32 : 16;
      if (["Taxable value", "IGST", "CGST", "SGST", "Cess", "Tax"].includes(String(h))) ws.getColumn(i + 1).numFmt = money;
    });
    ws.views = [{ state: "frozen", ySplit: 1 }];
  }
  return (await wb.xlsx.writeBuffer()) as ArrayBuffer;
}
