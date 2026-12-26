import { addHeads, Heads, isNil, round2, subHeads, ZERO } from "./types";
import { isGstr2aJson, isIffJson } from "./sales";
import { addRateTables, rateKey, RateTable, subRateTables } from "@/lib/gstr9-rates";

// The GSTR-1 and GSTR-2B JSONs of a year read document by document, for the
// GSTR-9 working (docs/GSTR9.md §7): sales by rate and by the month of each
// invoice, the HSN summary (table 17), and the items of the year found in
// the next year's returns (tables 8C, 10, 11, 13) or of the year before
// found in this year's (6A1). Plain functions: the server runs them on the
// stored files.
//
// Every invoice and note is kept under a key; a later return's copy (a
// re-download, an amendment, GSTR-1A) replaces the earlier one. The year's
// returns give "as filed"; with April – October of the next year added,
// "as corrected". Their difference, invoice by invoice, is tables 10 / 11.

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ReturnFile {
  fileName: string;
  createdAt: string;
  data: any;
}

type Sec = "b2b" | "b2cl" | "exp" | "cdnr" | "cdnur" | "b2cs" | "nil";

// One invoice, note or (B2CS / nil) month-and-place line as last filed
interface Doc {
  key: string;
  sec: Sec;
  gstin?: string;
  num?: string;
  // ISO date of the document (B2CS / nil: the 1st of its month)
  date: string;
  // The return month that filed this version
  filed: string;
  note?: "C" | "D";
  // The invoice type (R, SEWP, SEWOP, DE…) or export type (WPAY / WOPAY)
  type?: string;
  rcm?: boolean;
  items: { rate: string; h: Heads }[];
}

// Compact invoice or note for matching with the books
export interface SalesDoc {
  s: "b2b" | "b2cl" | "exp" | "cdnr" | "cdnur";
  g?: string;
  n: string;
  d: string;
  m: string;
  t?: "C" | "D";
  typ?: string;
  rc?: boolean;
  // Signed: a credit note is negative
  h: Heads;
  r: Record<string, Heads>;
}

// One bill as filed in the year's GSTR-1, IFF or GSTR-1A, return by return
// (not as corrected later): what each return's figure is made of
export interface FiledBill {
  // The return's month and form
  m: string;
  f: "1" | "IFF" | "1A";
  k: "sale" | "cn" | "dn" | "amend";
  s: Sec;
  g?: string;
  n?: string;
  // Date (B2CS / nil: the 1st of the month)
  d: string;
  typ?: string;
  rc?: boolean;
  // B2CS: the state code
  pos?: string;
  // As filed, a credit note positive too. An amendment: the change made
  // (null: its original isn't in a return read), the original's number and
  // the value now
  h: Heads | null;
  o?: string;
  now?: Heads;
}

export interface ChangeLine {
  sec: Sec;
  gstin?: string;
  num?: string;
  date: string;
  // The return that changed it
  filed: string;
  was: Heads | null;
  now: Heads | null;
  // null: an amendment of a document whose return isn't read (its change is
  // only in the GSTR-1 PDF)
  change: Heads | null;
  // Came in through an amendment (B2BA, CDNRA…)
  amended?: boolean;
  // Invoice type (R, SEWP, SEWOP, DE…) and note type, for GSTR-9 table 4 / 5
  type?: string;
  note?: "C" | "D";
}

// One amendment (B2BA, B2CLA, EXPA, CDNRA, CDNURA, B2CSA) in a return read.
// It belongs to the year of the document it amends: an earlier year's goes
// to that year's GSTR-9 (tables 10 / 11), not this year's 4K / 4L
export interface AmendLine {
  sec: Sec;
  gstin?: string;
  // The amended document's number now, and the original's
  num?: string;
  orig?: string;
  // ISO date of the original document (B2CS: the 1st of the month amended)
  date: string;
  // The return that amended it
  filed: string;
  // As filed before (null: its return isn't read, as for an earlier year's)
  was: Heads | null;
  // The return that filed it before
  wasFiled?: string;
  now: Heads;
  // now – was; null when the original isn't read (the difference is then
  // only in the GSTR-1 PDF's table 9A / 9C / 10)
  change: Heads | null;
  // Amended through GSTR-1A (GSTR-9 nets these into 4A / 4B, not 4K / 4L)
  oneA?: boolean;
}

export interface HsnLine {
  hsn: string;
  desc: string;
  uqc: string;
  qty: number;
  rate: string;
  taxable: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

// One month's GSTR-1A as the IMS outward file (zip / Excel) gives it
export interface OneAImsPart {
  // New invoices (SEZ and deemed exports too), and notes (credit less debit)
  b2b: Heads;
  notes: Heads;
  // Of b2b: SEZ and deemed exports (in the PDF with the exports)
  sez?: Heads;
  // Amended invoices and notes (tables 9A, 9C): the change from what was
  // filed before. Missing in a detail read before it was kept
  amend?: Heads;
  // Amended documents, and those whose original isn't in a return read (an
  // earlier year's): their change is only in the GSTR-1A PDF
  amended?: number;
  amendUnread?: number;
  // What the file changed in the year's figures by rate, amendments too
  rates: RateTable;
}

export interface Gstr1Detail {
  // Months with a GSTR-1 JSON (the year and April – October next year)
  monthsRead: string[];
  // Months of the year with no GSTR-1 JSON
  missing: string[];
  // Months with a GSTR-1A JSON read (else GSTR-1A comes from its PDF)
  oneAMonths?: string[];
  // Months whose GSTR-1A documents came from the IMS outward file (B2B only),
  // with their net (invoices and debit notes less credit notes): the rest of
  // that month's GSTR-1A PDF (B2C, exempt…) still comes from the PDF
  oneAIms?: Record<string, Heads>;
  // The same split: B2B invoices, notes (credit less debit) and by rate, to
  // compare with the GSTR-1A PDF and to take out when 1A is typed by rate.
  // Missing in a detail read before it was kept
  oneAImsParts?: Record<string, OneAImsPart>;
  // As corrected (with next year's returns), by the month of the document
  ratesByMonth: Record<string, RateTable>;
  // The same by the type of supply (b2b, b2c, exp, sez, de), for the year
  ratesByType: Record<string, RateTable>;
  // As filed in the year's own returns, for the year
  ratesAsFiled: RateTable;
  hsn: HsnLine[];
  // Taxable value in each of the year's returns' HSN summaries (GSTR-1 with
  // its 1A), by the month of the return: a month with sales and no HSN here
  // leaves table 17 short. Missing in a detail read before it was kept
  hsnMonths?: Record<string, number>;
  // The year's documents changed or first filed in April – October next year
  nextYear: { lines: ChangeLine[]; added: Heads; reduced: Heads };
  // Documents of earlier years filed or amended in the year's returns
  prevYear: { lines: ChangeLine[]; total: Heads };
  // Documents dated after the year in the year's returns (wrong dates)
  later: ChangeLine[];
  // Every amendment in the year's returns (April – March), with the year of
  // the document amended. Missing in a detail read before it was kept
  amendments?: AmendLine[];
}

const pad = (n: number) => String(n).padStart(2, "0");
const num = (v: any) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
const heads = (v: any): Heads => ({
  taxable: round2(num(v?.txval ?? v?.ad_amt)),
  igst: round2(num(v?.iamt ?? v?.igst)),
  cgst: round2(num(v?.camt ?? v?.cgst)),
  sgst: round2(num(v?.samt ?? v?.sgst)),
  cess: round2(num(v?.csamt ?? v?.cess)),
});
const neg = (h: Heads): Heads => subHeads(ZERO, h);

// "31-03-2026" → "2026-03-31"
export function isoOf(d: unknown): string | null {
  const m = /^(\d{2})[-/](\d{2})[-/](\d{4})$/.exec(String(d ?? "").trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}
// "032026" → "2026-03"
const monthOfFp = (fp: string) => `${fp.slice(2)}-${fp.slice(0, 2)}`;

// Invoice number for matching: no spaces, symbols or leading zeros
export const docNo = (n: unknown) =>
  String(n ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/^0+(?=.)/, "");

const fyOf = (iso: string) => (Number(iso.slice(5, 7)) >= 4 ? Number(iso.slice(0, 4)) : Number(iso.slice(0, 4)) - 1);

function itemsOf(list: any[] | undefined, zeroKey: string): { rate: string; h: Heads }[] {
  const out: { rate: string; h: Heads }[] = [];
  for (const i of list ?? []) {
    const det = i?.itm_det ?? i;
    const h = heads(det);
    const rt = num(det?.rt);
    out.push({ rate: rt > 0 ? rateKey(rt) : zeroKey, h });
  }
  return out;
}

const docTotal = (d: Doc) => addHeads(...d.items.map((i) => i.h));
const signed = (d: Doc, h: Heads) => (d.note === "C" ? neg(h) : h);

// The supply type of a document, for table 4 / 5 and the rate-wise sheet
function supplyType(d: Doc): string {
  if (d.sec === "exp" || (d.sec === "cdnur" && /^EXP/.test(d.type ?? ""))) return "exp";
  if (d.type === "SEWP" || d.type === "SEWOP") return "sez";
  if (d.type === "DE") return "de";
  if (d.sec === "b2b" || d.sec === "cdnr") return "b2b";
  return "b2c";
}

function addDoc(table: RateTable, d: Doc) {
  for (const i of d.items) {
    const was = table[i.rate] ?? { sales: { ...ZERO }, notes: { ...ZERO } };
    if (d.note === "C") was.notes = addHeads(was.notes, i.h);
    else if (d.note === "D") was.notes = subHeads(was.notes, i.h);
    else was.sales = addHeads(was.sales, i.h);
    table[i.rate] = was;
  }
}

function isGstr1A(f: ReturnFile) {
  return /r1a|gstr-?1a/i.test(f.fileName);
}

// The IMS outward file's GSTR-1A documents, read as a JSON (gstr9-detail-server)
const isIms = (f: ReturnFile) => /^IMS_R1A_/i.test(f.fileName);

function imsNet(parts: Record<string, OneAImsPart>): Record<string, Heads> {
  return Object.fromEntries(Object.entries(parts).map(([month, x]) => [month, subHeads(x.b2b, x.notes)]));
}

// The IMS file's documents by month (a file saved twice counts once): B2B
// invoices, notes (credit less debit) and what was amended. rates: what each
// month's file changed in the register (rateChange)
function imsParts(list: { f: ReturnFile; month: string }[], amends: AmendLine[], rates: Map<string, RateTable>): Record<string, OneAImsPart> {
  const docs = new Map<string, Map<string, { note?: "C" | "D"; type?: string; h: Heads }>>();
  for (const { f, month } of list) {
    const of = docs.get(month) ?? new Map<string, { note?: "C" | "D"; type?: string; h: Heads }>();
    docs.set(month, of);
    const total = (itms: any[]) => addHeads(...itemsOf(itms, "nil").map((i) => i.h));
    for (const p of f.data.b2b ?? []) for (const inv of p.inv ?? []) of.set(`inv|${p.ctin}|${docNo(inv.inum)}`, { type: inv.inv_typ, h: total(inv.itms) });
    for (const p of f.data.cdnr ?? []) for (const n of p.nt ?? []) of.set(`note|${p.ctin}|${docNo(n.nt_num)}`, { note: n.ntty === "D" ? "D" : "C", h: total(n.itms) });
  }
  const out: Record<string, OneAImsPart> = {};
  for (const [month, of] of docs) {
    const x = { b2b: { ...ZERO }, notes: { ...ZERO }, sez: { ...ZERO } };
    for (const d of of.values()) {
      if (d.note) x.notes = d.note === "D" ? subHeads(x.notes, d.h) : addHeads(x.notes, d.h);
      else x.b2b = addHeads(x.b2b, d.h);
      if (!d.note && /^(SEWP|SEWOP|DE)$/.test(d.type ?? "")) x.sez = addHeads(x.sez, d.h);
    }
    const lines = amends.filter((a) => a.oneA && a.filed === month);
    const known = lines.filter((a) => a.change);
    out[month] = { ...x, amend: addHeads(...known.map((a) => a.change)), amended: lines.length, amendUnread: lines.length - known.length, rates: rates.get(month) ?? {} };
  }
  return out;
}

// What a file read changed in the year's figures by rate
function rateChange(was: Map<string, Doc>, now: Map<string, Doc>, fy: number): RateTable {
  const plus: RateTable = {};
  const less: RateTable = {};
  for (const [k, d] of now) if (was.get(k) !== d && fyOf(d.date) === fy) addDoc(plus, d);
  for (const [k, d] of was) if (now.get(k) !== d && fyOf(d.date) === fy) addDoc(less, d);
  const out = subRateTables(plus, less);
  return Object.fromEntries(Object.entries(out).filter(([, c]) => !isNil(c.sales, 0.005) || !isNil(c.notes, 0.005)));
}

// Reads every invoice and note of one return file into the register.
// amends: the amendments read (by return and original document); alias: an
// original document's key → the key an amendment gave it (a later amendment
// still names the original number)
function readReturn(f: ReturnFile, docs: Map<string, Doc>, hsnByReturn: Map<string, HsnLine[]>, amends: Map<string, AmendLine>, alias: Map<string, string>) {
  const data = f.data;
  const filed = monthOfFp(String(data.fp));
  const firstOf = (m: string) => `${m}-01`;
  const put = (d: Doc) => docs.set(d.key, d);
  const drop = (key: string) => docs.delete(key);

  // An amendment: the document it amends comes out of the register, the
  // amended one goes in, and the change is kept with the original's date.
  // A file read again (a re-download) keeps the first reading
  const amended = (origKey: string, orig: string | undefined, origDate: string | null, d: Doc | null) => {
    const at = docs.has(origKey) ? origKey : alias.get(origKey);
    const before = at ? docs.get(at) : undefined;
    if (at) drop(at);
    if (!d) return;
    if (d.key !== origKey) alias.set(origKey, d.key);
    put(d);
    const id = `${filed}|${isGstr1A(f) ? "1A" : "1"}|${origKey}`;
    if (amends.has(id)) return;
    const now = signed(d, docTotal(d));
    const was = before ? signed(before, docTotal(before)) : null;
    amends.set(id, { sec: d.sec, gstin: d.gstin, num: d.num, orig, date: origDate ?? before?.date ?? d.date, filed, was, now, change: was ? subHeads(now, was) : null, ...(before && { wasFiled: before.filed }), ...(isGstr1A(f) && { oneA: true }) });
  };

  for (const amend of [false, true]) {
    for (const p of (amend ? data.b2ba : data.b2b) ?? []) {
      const gstin = String(p.ctin ?? "").toUpperCase();
      for (const inv of p.inv ?? []) {
        const date = isoOf(inv.idt) ?? isoOf(inv.oidt);
        const zero = inv.inv_typ === "SEWOP" ? "zero" : "nil";
        const d: Doc | null = date ? { key: `inv|${gstin}|${docNo(inv.inum)}`, sec: "b2b", gstin, num: String(inv.inum), date, filed, type: inv.inv_typ, rcm: inv.rchrg === "Y", items: itemsOf(inv.itms, zero) } : null;
        if (amend) amended(`inv|${gstin}|${docNo(inv.oinum)}`, inv.oinum != null ? String(inv.oinum) : undefined, isoOf(inv.oidt), d);
        else if (d) put(d);
      }
    }
    for (const p of (amend ? data.b2cla : data.b2cl) ?? []) {
      for (const inv of p.inv ?? []) {
        const date = isoOf(inv.idt) ?? isoOf(inv.oidt);
        const d: Doc | null = date ? { key: `inv|B2CL|${docNo(inv.inum)}`, sec: "b2cl", num: String(inv.inum), date, filed, items: itemsOf(inv.itms, "nil") } : null;
        if (amend) amended(`inv|B2CL|${docNo(inv.oinum)}`, inv.oinum != null ? String(inv.oinum) : undefined, isoOf(inv.oidt), d);
        else if (d) put(d);
      }
    }
    for (const p of (amend ? data.expa : data.exp) ?? []) {
      for (const inv of p.inv ?? []) {
        const date = isoOf(inv.idt) ?? isoOf(inv.oidt);
        const d: Doc | null = date ? { key: `inv|EXP|${docNo(inv.inum)}`, sec: "exp", num: String(inv.inum), date, filed, type: p.exp_typ, items: itemsOf(inv.itms, "zero") } : null;
        if (amend) amended(`inv|EXP|${docNo(inv.oinum)}`, inv.oinum != null ? String(inv.oinum) : undefined, isoOf(inv.oidt), d);
        else if (d) put(d);
      }
    }
    for (const p of (amend ? data.cdnra : data.cdnr) ?? []) {
      const gstin = String(p.ctin ?? "").toUpperCase();
      for (const nt of p.nt ?? []) {
        const date = isoOf(nt.nt_dt) ?? isoOf(nt.ont_dt);
        const zero = nt.inv_typ === "SEWOP" ? "zero" : "nil";
        const d: Doc | null = date ? { key: `note|${gstin}|${docNo(nt.nt_num)}`, sec: "cdnr", gstin, num: String(nt.nt_num), date, filed, note: nt.ntty === "D" ? "D" : "C", type: nt.inv_typ, rcm: nt.rchrg === "Y", items: itemsOf(nt.itms, zero) } : null;
        if (amend) amended(`note|${gstin}|${docNo(nt.ont_num)}`, nt.ont_num != null ? String(nt.ont_num) : undefined, isoOf(nt.ont_dt), d);
        else if (d) put(d);
      }
    }
    for (const nt of (amend ? data.cdnura : data.cdnur) ?? []) {
      const date = isoOf(nt.nt_dt) ?? isoOf(nt.ont_dt);
      const d: Doc | null = date ? { key: `note|UR|${docNo(nt.nt_num)}`, sec: "cdnur", num: String(nt.nt_num), date, filed, note: nt.ntty === "D" ? "D" : "C", type: nt.typ, items: itemsOf(nt.itms, /^EXPWOP/.test(nt.typ ?? "") ? "zero" : "nil") } : null;
      if (amend) amended(`note|UR|${docNo(nt.ont_num)}`, nt.ont_num != null ? String(nt.ont_num) : undefined, isoOf(nt.ont_dt), d);
      else if (d) put(d);
    }
  }

  // B2CS: by place of supply for the month; a return's B2CS replaces what
  // was filed for that month before, an amendment (b2csa) the month it names
  if (Array.isArray(data.b2cs) && data.b2cs.length) {
    for (const k of [...docs.keys()]) if (k.startsWith(`b2cs|${filed}|`)) docs.delete(k);
    const byPos = new Map<string, Doc>();
    for (const row of data.b2cs) {
      const key = `b2cs|${filed}|${row.pos ?? ""}`;
      const d = byPos.get(key) ?? { key, sec: "b2cs" as const, date: firstOf(filed), filed, items: [] };
      d.items.push(...itemsOf([row], "nil"));
      byPos.set(key, d);
    }
    for (const d of byPos.values()) put(d);
  }
  // The rows of one month and place amended together (one row per type of
  // supply) replace it as one
  const b2csa = new Map<string, Doc>();
  for (const row of data.b2csa ?? []) {
    const month = /^\d{6}$/.test(String(row.omon ?? "")) ? monthOfFp(String(row.omon)) : null;
    if (!month) continue;
    const key = `b2cs|${month}|${row.pos ?? ""}`;
    const d = b2csa.get(key) ?? { key, sec: "b2cs" as const, date: firstOf(month), filed, items: [] };
    d.items.push(...itemsOf(row.itms, "nil"));
    b2csa.set(key, d);
  }
  for (const d of b2csa.values()) amended(d.key, undefined, d.date, d);

  // Nil, exempt and non-GST (table 8): the month's figures
  const nil = data.nil?.inv;
  if (Array.isArray(nil) && nil.length) {
    const items: { rate: string; h: Heads }[] = [];
    for (const n of nil) {
      items.push({ rate: "nil", h: { ...ZERO, taxable: round2(num(n.nil_amt)) } });
      items.push({ rate: "exempt", h: { ...ZERO, taxable: round2(num(n.expt_amt)) } });
      items.push({ rate: "nongst", h: { ...ZERO, taxable: round2(num(n.ngsup_amt)) } });
    }
    put({ key: `nil|${filed}${isGstr1A(f) ? "|1A" : ""}`, sec: "nil", date: firstOf(filed), filed, items: items.filter((i) => i.h.taxable) });
  }

  // HSN (table 12): one list, or split B2B / B2C (from May 2025). Every list
  // the file has is read: a split file can still carry an empty "data"
  const hsn = data.hsn;
  const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);
  const rows: any[] = [...list(hsn?.data), ...list(hsn?.hsn_b2b), ...list(hsn?.hsn_b2c)];
  if (rows.length) {
    hsnByReturn.set(
      `${filed}${isGstr1A(f) ? "|1A" : ""}`,
      rows.map((r) => ({
        hsn: String(r.hsn_sc ?? "").trim(),
        desc: String(r.desc ?? r.user_desc ?? "").trim(),
        uqc: String(r.uqc ?? "").trim().toUpperCase(),
        qty: round2(num(r.qty)),
        rate: num(r.rt) > 0 ? rateKey(num(r.rt)) : "nil",
        taxable: round2(num(r.txval)),
        igst: round2(num(r.iamt)),
        cgst: round2(num(r.camt)),
        sgst: round2(num(r.samt)),
        cess: round2(num(r.csamt)),
      }))
    );
  }
}

export const isGstr1Data = (data: any) => !!data && typeof data === "object" && /^(0[1-9]|1[0-2])20\d{2}$/.test(String(data.fp ?? "")) && typeof data.gstin === "string";

export function mergeHsn(lists: HsnLine[][]): HsnLine[] {
  const out = new Map<string, HsnLine>();
  for (const list of lists) {
    for (const l of list) {
      const key = `${l.hsn}|${l.rate}|${l.uqc}`;
      const was = out.get(key);
      if (!was) out.set(key, { ...l });
      else {
        was.qty = round2(was.qty + l.qty);
        was.taxable = round2(was.taxable + l.taxable);
        was.igst = round2(was.igst + l.igst);
        was.cgst = round2(was.cgst + l.cgst);
        was.sgst = round2(was.sgst + l.sgst);
        was.cess = round2(was.cess + l.cess);
        if (!was.desc && l.desc) was.desc = l.desc;
      }
    }
  }
  return [...out.values()].sort((a, b) => a.hsn.localeCompare(b.hsn) || Number(a.rate) - Number(b.rate));
}

const AMENDED_TABLES = ["b2ba", "b2cla", "expa", "cdnra", "cdnura", "b2csa"];

function filedBills(fy: number, ordered: { f: ReturnFile; month: string }[], amendments: AmendLine[]): FiledBill[] {
  // A return's files together: one saved twice counts once
  const byReturn = new Map<string, { month: string; form: FiledBill["f"]; docs: Map<string, Doc> }>();
  for (const { f, month } of ordered) {
    if (month < `${fy}-04` || month > `${fy + 1}-03`) continue;
    const form = isGstr1A(f) ? "1A" : isIffJson(f.data) ? "IFF" : "1";
    const at = byReturn.get(`${month}|${form}`) ?? { month, form, docs: new Map<string, Doc>() };
    byReturn.set(`${month}|${form}`, at);
    const own = { ...f.data, ...Object.fromEntries(AMENDED_TABLES.map((t) => [t, undefined])) };
    readReturn({ ...f, data: own }, at.docs, new Map(), new Map(), new Map());
  }
  const out: FiledBill[] = [];
  for (const { month, form, docs } of byReturn.values())
    for (const d of docs.values())
      out.push({
        m: month,
        f: form,
        k: d.note === "C" ? "cn" : d.note === "D" ? "dn" : "sale",
        s: d.sec,
        ...(d.gstin && { g: d.gstin }),
        ...(d.num && { n: d.num }),
        d: d.date,
        ...(d.type && d.type !== "R" && { typ: d.type }),
        ...(d.rcm && { rc: true }),
        ...(d.sec === "b2cs" && { pos: d.key.split("|")[2] }),
        h: docTotal(d),
      });
  for (const a of amendments) {
    const form = a.oneA ? "1A" : byReturn.has(`${a.filed}|IFF`) ? "IFF" : "1";
    out.push({ m: a.filed, f: form, k: "amend", s: a.sec, ...(a.gstin && { g: a.gstin }), ...(a.num && { n: a.num }), ...(a.orig && { o: a.orig }), d: a.date, h: a.change, now: a.now });
  }
  return out;
}

export function buildGstr1Detail(fy: number, files: ReturnFile[]): { detail: Gstr1Detail; docs: SalesDoc[]; bills: FiledBill[] } {
  const yearEnd = `${fy + 1}-03`;
  // A GSTR-2A (purchases) saved as a GSTR-1 is left out. A client's files are
  // renamed when saved, so one not known by its contents is left out where the
  // month has its IFF: that month has no other GSTR-1
  const returns = files.filter((f) => isGstr1Data(f.data) && !isGstr2aJson(f.data, f.fileName));
  const iffs = new Set(returns.filter((f) => isIffJson(f.data)).map((f) => String(f.data.fp)));
  const usable = returns.filter((f) => isGstr1A(f) || isIffJson(f.data) || !iffs.has(String(f.data.fp)));
  // Oldest return first; GSTR-1 before its month's GSTR-1A; re-downloads in order
  const ordered = usable
    .map((f) => ({ f, month: monthOfFp(String(f.data.fp)) }))
    .sort((a, b) => a.month.localeCompare(b.month) || Number(isGstr1A(a.f)) - Number(isGstr1A(b.f)) || a.f.createdAt.localeCompare(b.f.createdAt));

  const docs = new Map<string, Doc>();
  const hsnByReturn = new Map<string, HsnLine[]>();
  const amends = new Map<string, AmendLine>();
  const alias = new Map<string, string>();
  const imsRates = new Map<string, RateTable>();
  let asFiled: Map<string, Doc> | null = null;
  for (const { f, month } of ordered) {
    if (month > yearEnd && !asFiled) asFiled = new Map(docs);
    const before = isIms(f) ? new Map(docs) : null;
    readReturn(f, docs, hsnByReturn, amends, alias);
    if (before) imsRates.set(month, addRateTables(imsRates.get(month), rateChange(before, docs, fy)));
  }
  const oneAParts = imsParts(ordered.filter((o) => isIms(o.f)), [...amends.values()], imsRates);
  // The amendments in the year's own returns
  const amendments = [...amends.values()].filter((a) => a.filed >= `${fy}-04` && a.filed <= yearEnd).sort((a, b) => a.filed.localeCompare(b.filed) || a.date.localeCompare(b.date));
  // An earlier year's document amended in the year's returns: its line on
  // the Next year tab shows the change where known, not the whole value
  const amendOf = new Map(amendments.filter((a) => fyOf(a.date) < fy).map((a) => [`${a.filed}|${a.sec}|${a.gstin ?? ""}|${a.num ?? a.date}`, a]));
  if (!asFiled) asFiled = new Map(docs);

  const inYear = (d: Doc) => fyOf(d.date) === fy;
  const monthsRead = [...new Set(ordered.map((o) => o.month))].sort();
  const yearMonthsList = Array.from({ length: 12 }, (_, i) => (4 + i <= 12 ? `${fy}-${pad(4 + i)}` : `${fy + 1}-${pad(i - 8)}`));

  // As corrected, by month of the document and by supply type
  const ratesByMonth: Record<string, RateTable> = {};
  const ratesByType: Record<string, RateTable> = {};
  for (const d of docs.values()) {
    if (!inYear(d)) continue;
    const m = d.date.slice(0, 7);
    ratesByMonth[m] ??= {};
    addDoc(ratesByMonth[m], d);
    const t = d.sec === "nil" ? "nil" : supplyType(d);
    ratesByType[t] ??= {};
    addDoc(ratesByType[t], d);
  }
  const ratesAsFiled: RateTable = {};
  for (const d of asFiled.values()) if (inYear(d)) addDoc(ratesAsFiled, d);

  // Changes made next year to the year's documents (tables 10 / 11)
  const nextLines: ChangeLine[] = [];
  for (const key of new Set([...docs.keys(), ...asFiled.keys()])) {
    const now = docs.get(key);
    const was = asFiled.get(key);
    const ref = now ?? was!;
    if (!inYear(ref)) continue;
    if (now && was && now.filed === was.filed) continue;
    const nowH = now ? signed(now, docTotal(now)) : null;
    const wasH = was ? signed(was, docTotal(was)) : null;
    const change = subHeads(nowH ?? ZERO, wasH ?? ZERO);
    if (isNil(change, 0.01)) continue;
    nextLines.push({ sec: ref.sec, gstin: ref.gstin, num: ref.num, date: ref.date, filed: now?.filed ?? "", was: wasH, now: nowH, change });
  }
  const pos = (h: Heads): Heads => ({ taxable: Math.max(h.taxable, 0), igst: Math.max(h.igst, 0), cgst: Math.max(h.cgst, 0), sgst: Math.max(h.sgst, 0), cess: Math.max(h.cess, 0) });
  const negPart = (h: Heads): Heads => pos(neg(h));
  const added = addHeads(...nextLines.map((l) => pos(l.change ?? ZERO)));
  const reduced = addHeads(...nextLines.map((l) => negPart(l.change ?? ZERO)));

  // Documents of other years in the year's own returns
  const prevLines: ChangeLine[] = [];
  const later: ChangeLine[] = [];
  for (const d of asFiled.values()) {
    if (d.filed > yearEnd || d.filed < `${fy}-04`) continue;
    const h = signed(d, docTotal(d));
    const a = amendOf.get(`${d.filed}|${d.sec}|${d.gstin ?? ""}|${d.num ?? d.date}`);
    const line: ChangeLine = a ? { sec: d.sec, gstin: d.gstin, num: d.num, date: d.date, filed: d.filed, was: a.was, now: h, change: a.change, amended: true } : { sec: d.sec, gstin: d.gstin, num: d.num, date: d.date, filed: d.filed, was: null, now: h, change: h, ...(d.type && d.type !== "R" && { type: d.type }), ...(d.note && { note: d.note }) };
    if (fyOf(d.date) < fy) prevLines.push(line);
    else if (fyOf(d.date) > fy) later.push(line);
  }

  // HSN of the year's returns (with their GSTR-1A)
  const yearHsn = [...hsnByReturn.entries()].filter(([k]) => k.slice(0, 7) >= `${fy}-04` && k.slice(0, 7) <= yearEnd);
  const hsn = mergeHsn(yearHsn.map(([, v]) => v));
  const hsnMonths: Record<string, number> = {};
  for (const [k, v] of yearHsn) hsnMonths[k.slice(0, 7)] = round2((hsnMonths[k.slice(0, 7)] ?? 0) + v.reduce((t, l) => t + l.taxable, 0));

  // Compact documents for matching with the books (as corrected)
  const salesDocs: SalesDoc[] = [];
  for (const d of docs.values()) {
    if (!inYear(d) || d.sec === "b2cs" || d.sec === "nil") continue;
    const r: Record<string, Heads> = {};
    for (const i of d.items) r[i.rate] = addHeads(r[i.rate], signed(d, i.h));
    salesDocs.push({ s: d.sec, g: d.gstin, n: d.num ?? "", d: d.date, m: d.filed, t: d.note, typ: d.type, rc: d.rcm || undefined, h: signed(d, docTotal(d)), r });
  }

  return {
    detail: {
      monthsRead,
      missing: yearMonthsList.filter((m) => !monthsRead.includes(m)),
      oneAMonths: [...new Set(ordered.filter((o) => isGstr1A(o.f) && !isIms(o.f)).map((o) => o.month))],
      oneAIms: imsNet(oneAParts),
      oneAImsParts: oneAParts,
      ratesByMonth,
      ratesByType,
      ratesAsFiled,
      hsn,
      hsnMonths,
      nextYear: { lines: nextLines.sort((a, b) => a.date.localeCompare(b.date)), added, reduced },
      // Amended ones count only where their change is known (the rest is in
      // the GSTR-1 PDF: see the GSTR-9 tab's earlier years' amendments)
      prevYear: { lines: prevLines.sort((a, b) => a.date.localeCompare(b.date)), total: addHeads(...prevLines.map((l) => l.change)) },
      later,
      amendments,
    },
    docs: salesDocs,
    bills: filedBills(fy, ordered, amendments),
  };
}

// ── GSTR-2B: documents ──

export interface PurchaseDoc {
  // inv, C, D (notes), isd, impg (bill of entry)
  t: "inv" | "C" | "D" | "isd" | "impg";
  g: string;
  nm: string;
  n: string;
  d: string;
  // The 2B month it is in
  m: string;
  rc?: boolean;
  // ITC available (itcavl Y)
  av: boolean;
  // Signed: a credit note is negative
  h: Heads;
}

export interface Gstr2bDetail {
  monthsRead: string[];
  // Documents of earlier years in the year's 2B (6A1, if claimed this year)
  prevYear: PurchaseDoc[];
  // The year's documents in April – October next year's 2B (8C / 13)
  nextYear: PurchaseDoc[];
  // GSTR-9 8A: ITC available in GSTR-2B table 3(I) (B2B invoices and debit
  // notes, less credit notes, amendments taken; not RCM, ISD or imports) of
  // documents dated in the year, from the 2Bs of April to October next year
  // (left out: read before 8A was worked out)
  year8a?: Year8a;
}

export interface Year8a {
  total: Heads;
  invoices: Heads;
  debitNotes: Heads;
  // Negative
  creditNotes: Heads;
  // The 2B months it is from (April of the year to October next year)
  months: string[];
}

export const isGstr2bData = (data: any) => {
  const d = data?.data ?? data;
  return !!d && /^(0[1-9]|1[0-2])20\d{2}$/.test(d.rtnprd ?? "") && typeof d.gstin === "string";
};

export const purchaseKey = (p: Pick<PurchaseDoc, "t" | "g" | "n">) => `${p.t}|${p.g}|${docNo(p.n)}`;

export function buildGstr2bDetail(fy: number, files: ReturnFile[]): { detail: Gstr2bDetail; docs: PurchaseDoc[] } {
  const all = new Map<string, PurchaseDoc>();
  const months = new Set<string>();
  const ordered = files.filter((f) => isGstr2bData(f.data)).sort((a, b) => String((a.data.data ?? a.data).rtnprd).slice(2).localeCompare(String((b.data.data ?? b.data).rtnprd).slice(2)) || a.createdAt.localeCompare(b.createdAt));
  for (const f of ordered) {
    const d = f.data.data ?? f.data;
    const m = monthOfFp(String(d.rtnprd));
    months.add(m);
    const docdata = d.docdata ?? {};
    const add = (p: PurchaseDoc) => all.set(`${purchaseKey(p)}|${p.m}`, p);
    for (const amend of [false, true]) {
      for (const s of (amend ? docdata.b2ba : docdata.b2b) ?? []) {
        for (const inv of s.inv ?? []) {
          const date = isoOf(inv.dt);
          if (!date) continue;
          add({ t: "inv", g: String(s.ctin ?? "").toUpperCase(), nm: String(s.trdnm ?? ""), n: String(inv.inum), d: date, m, rc: inv.rev === "Y" || undefined, av: inv.itcavl !== "N", h: heads(inv) });
        }
      }
      for (const s of (amend ? docdata.cdnra : docdata.cdnr) ?? []) {
        for (const nt of s.nt ?? []) {
          const date = isoOf(nt.dt);
          if (!date) continue;
          const t = nt.typ === "D" ? "D" : "C";
          const h = heads(nt);
          add({ t, g: String(s.ctin ?? "").toUpperCase(), nm: String(s.trdnm ?? ""), n: String(nt.ntnum), d: date, m, rc: nt.rev === "Y" || undefined, av: nt.itcavl !== "N", h: t === "C" ? neg(h) : h });
        }
      }
    }
    for (const s of docdata.isd ?? []) {
      for (const doc of s.doclist ?? []) {
        const date = isoOf(doc.docdt);
        if (!date) continue;
        const h = heads(doc);
        add({ t: "isd", g: String(s.ctin ?? "").toUpperCase(), nm: String(s.trdnm ?? ""), n: String(doc.docnum), d: date, m, av: doc.itcelg !== "N", h: doc.doctyp === "C" ? neg(h) : h });
      }
    }
    const boes = [...(docdata.impg ?? []).map((b: any) => ({ ...b, ctin: "IMPORT" })), ...(docdata.impgsez ?? []).flatMap((s: any) => (s.boe ?? []).map((b: any) => ({ ...b, ctin: s.ctin, trdnm: s.trdnm })))];
    for (const b of boes) {
      const date = isoOf(b.boedt);
      if (!date) continue;
      add({ t: "impg", g: String(b.ctin ?? "").toUpperCase(), nm: String(b.trdnm ?? "Import"), n: String(b.boenum), d: date, m, av: true, h: heads(b) });
    }
  }
  // A document in two 2Bs (amended): the later one
  const latest = new Map<string, PurchaseDoc>();
  for (const p of all.values()) {
    const k = purchaseKey(p);
    const was = latest.get(k);
    if (!was || was.m <= p.m) latest.set(k, p);
  }
  const list = [...latest.values()];
  const inYearMonth = (m: string) => m >= `${fy}-04` && m <= `${fy + 1}-03`;
  const in8a = list.filter((p) => p.m >= `${fy}-04` && p.m <= `${fy + 1}-10` && fyOf(p.d) === fy && p.av && !p.rc && (p.t === "inv" || p.t === "C" || p.t === "D"));
  const sumOf = (t: PurchaseDoc["t"]) => addHeads(...in8a.filter((p) => p.t === t).map((p) => p.h));
  const year8a: Year8a = {
    total: addHeads(...in8a.map((p) => p.h)),
    invoices: sumOf("inv"),
    debitNotes: sumOf("D"),
    creditNotes: sumOf("C"),
    months: [...months].filter((m) => m >= `${fy}-04` && m <= `${fy + 1}-10`).sort(),
  };
  return {
    detail: {
      monthsRead: [...months].sort(),
      prevYear: list.filter((p) => inYearMonth(p.m) && fyOf(p.d) < fy).sort((a, b) => a.d.localeCompare(b.d)),
      nextYear: list.filter((p) => p.m > `${fy + 1}-03` && fyOf(p.d) === fy).sort((a, b) => a.d.localeCompare(b.d)),
      year8a,
    },
    docs: list.filter((p) => inYearMonth(p.m)),
  };
}

export { addRateTables };
/* eslint-enable @typescript-eslint/no-explicit-any */
