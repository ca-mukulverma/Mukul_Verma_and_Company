/* eslint-disable @typescript-eslint/no-explicit-any */
// Reading SG's TallyPrime and sending vouchers to it (sg/tally.py). The XML
// goes through the MV Company Tally extension on the Tally PC: `send` posts a
// request to Tally there and gives back Tally's reply.
import { addDays } from "./util";
import { XEl, children, cleanXml, descendant, escapeXml as x, iter, parseXml, t } from "./xml";

export type Send = (xml: string, kind: "export" | "import", timeoutMs: number) => Promise<string>;

export class TallyError extends Error {}

export function num(s: unknown): number {
  if (s === null || s === undefined) return 0;
  let v = String(s).trim();
  if (!v) return 0;
  v = v.split("/")[0].replace(/,/g, "");
  const m = /-?\d+(\.\d+)?/.exec(v);
  return m ? Number(m[0]) : 0;
}

export function unitOf(q: unknown): string {
  const s = String(q ?? "").trim();
  if (!s) return "";
  if (s.includes("/")) return s.split("/").slice(1).join("/").trim();
  const m = /^\s*-?[\d.,]+\s*(.*)$/.exec(s);
  return m ? m[1].trim() : "";
}

const MON: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export function isoDate(td: unknown): string {
  const s = String(td ?? "").trim();
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
  let m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(s);
  if (m && MON[m[2].toLowerCase()]) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${MON[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
  m = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return s;
}

const yes = (s: unknown) => String(s ?? "").trim().toLowerCase() === "yes";

// 2026-04-05 -> 5-Apr-2026
function dm(iso: string) {
  const [y, mo, d] = iso.split("-");
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${Number(d)}-${names[Number(mo) - 1]}-${y}`;
}

export function parseReply(text: string): XEl {
  try {
    return parseXml(cleanXml(text));
  } catch {
    throw new TallyError(`Tally returned something that is not XML: ${text.slice(0, 300)}`);
  }
}

function raiseIfError(root: XEl) {
  if (root.tag === "RESPONSE" && root.text.trim() && !root.children.length) throw new TallyError(root.text.trim());
  const err = descendant(root, "LINEERROR");
  if (err && err.text.trim() && !descendant(root, "LEDGER") && !descendant(root, "VOUCHER")) throw new TallyError(err.text.trim());
}

function staticVars(company: string | null, extra = "") {
  const comp = company ? `<SVCURRENTCOMPANY>${x(company)}</SVCURRENTCOMPANY>` : "";
  return `<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${comp}${extra}</STATICVARIABLES>`;
}

export function collectionRequest(company: string | null, cid: string, ctype: string, fetch: string[], filters: string[] = [], extraStatic = "", extraTdl = ""): string {
  let flt = "",
    sysf = "";
  if (filters.length) {
    const names = filters.map((f, i) => {
      sysf += `<SYSTEM TYPE="Formulae" NAME="SGF${i}">${x(f)}</SYSTEM>`;
      return `SGF${i}`;
    });
    flt = `<FILTERS>${names.join(",")}</FILTERS>`;
  }
  return (
    `<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE><ID>${cid}</ID></HEADER>` +
    `<BODY><DESC>${staticVars(company, extraStatic)}<TDL><TDLMESSAGE><COLLECTION NAME="${cid}" ISMODIFY="No"><TYPE>${ctype}</TYPE>${extraTdl}` +
    `<FETCH>${fetch.join(",")}</FETCH>${flt}</COLLECTION>${sysf}</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>`
  );
}

// SVFROMDATE/SVTODATE plus a $Date filter: SG's Tally ignores the period on its own (1.0.2)
export function period(from: string, to: string) {
  const sv = `<SVFROMDATE TYPE="Date">${dm(from)}</SVFROMDATE><SVTODATE TYPE="Date">${dm(to)}</SVTODATE>`;
  const flt = `$Date >= $$Date:"${dm(from)}" AND $Date <= $$Date:"${dm(to)}"`;
  return { sv, flt };
}

export const LEDGER_FETCH = [
  "Name", "Parent", "LanguageName", "PartyGSTIN", "GSTRegistrationType", "LedStateName", "StateName", "CountryName", "Address", "PinCode",
  "LedgerPhone", "LedgerMobile", "Email", "IsBillWiseOn", "MailingName", "TaxType", "GSTDutyHead", "RateOfTaxCalculation", "GSTApplicable",
  "GSTTypeOfSupply", "OpeningBalance", "ClosingBalance", "LedGSTRegDetails", "LedMailingDetails", "IncomeTaxNumber",
];
export const VCH_FETCH = ["*", "GUID", "MasterID", "AllLedgerEntries", "LedgerEntries", "AllInventoryEntries", "InventoryEntries"];

// ── parsers ─────────────────────────────────────────────────────────────────

export function cleanParent(p: string): string {
  const s = (p || "").trim();
  return !s || s.toLowerCase() === "primary" || s.toLowerCase() === "\x04 primary" || (s.endsWith("Primary") && s.length < 12) ? "" : s;
}

// All names: the main one, and the aliases. SG has ledgers saved as
// "NAME\r\n\r\n" with the clean name as alias: names are trimmed (1.0.3)
function names(el: XEl): [string, string[]] {
  const out: string[] = [];
  for (const nl of iter(el, "NAME.LIST")) {
    for (const n of children(nl, "NAME")) {
      const v = n.text.trim();
      if (v && !out.includes(v)) out.push(v);
    }
  }
  const main = (el.attrs.NAME || out[0] || t(el, "NAME") || "").trim();
  return [main, out.filter((n) => n !== main)];
}

function latest(el: XEl, listTag: string): XEl | null {
  const items = children(el, listTag);
  if (!items.length) return null;
  items.sort((a, b) => ((t(a, "APPLICABLEFROM") || "0") < (t(b, "APPLICABLEFROM") || "0") ? -1 : 1));
  return items[items.length - 1];
}

function address(el: XEl | null): string[] {
  if (!el) return [];
  const out: string[] = [];
  for (const al of children(el, "ADDRESS.LIST")) for (const a of children(al, "ADDRESS")) if (a.text.trim()) out.push(a.text.trim());
  return out;
}

export function parseLedger(l: XEl) {
  const [name, aliases] = names(l);
  const gst = latest(l, "LEDGSTREGDETAILS.LIST");
  const mail = latest(l, "LEDMAILINGDETAILS.LIST");
  const gstin = t(l, "PARTYGSTIN") || (gst ? t(gst, "GSTIN") : "");
  const regtype = t(l, "GSTREGISTRATIONTYPE") || (gst ? t(gst, "GSTREGISTRATIONTYPE") : "");
  const state = t(l, "LEDSTATENAME") || (mail ? t(mail, "STATE") : "") || (gst ? t(gst, "PLACEOFSUPPLY") : "") || t(l, "STATENAME");
  const addr = address(l);
  return {
    name,
    aliases,
    parent: cleanParent(t(l, "PARENT")),
    gstin: gstin.toUpperCase(),
    reg_type: regtype,
    state,
    pincode: t(l, "PINCODE") || (mail ? t(mail, "PINCODE") : ""),
    address: addr.length ? addr : address(mail),
    mailing_name: t(l, "MAILINGNAME") || (mail ? t(mail, "MAILINGNAME") : ""),
    mobile: t(l, "LEDGERMOBILE"),
    billwise: yes(t(l, "ISBILLWISEON")),
    gst_duty_head: t(l, "GSTDUTYHEAD"),
    tax_rate: num(t(l, "RATEOFTAXCALCULATION")),
    new_gst_format: !!(gst || mail),
  };
}

export function parseItem(i: XEl) {
  const [name, aliases] = names(i);
  let hsn = t(i, "HSNCODE");
  let rate = 0,
    best = "";
  for (const gd of iter(i, "GSTDETAILS.LIST")) {
    const ad = t(gd, "APPLICABLEFROM") || "0";
    hsn = hsn || t(gd, "HSNCODE");
    for (const rd of iter(gd, "RATEDETAILS.LIST")) {
      const h = t(rd, "GSTRATEDUTYHEAD").toLowerCase();
      if ((h === "igst" || h === "integrated tax") && ad >= best) {
        rate = num(t(rd, "GSTRATE"));
        best = ad;
      }
    }
  }
  return { name, aliases, parent: cleanParent(t(i, "PARENT")), unit: t(i, "BASEUNITS"), hsn, gst_rate: rate };
}

function ledgerEntries(v: XEl) {
  for (const tag of ["ALLLEDGERENTRIES.LIST", "LEDGERENTRIES.LIST"]) {
    const out: any[] = [];
    for (const le of children(v, tag)) {
      const name = t(le, "LEDGERNAME");
      if (!name) continue;
      const bills = children(le, "BILLALLOCATIONS.LIST")
        .filter((b) => t(b, "NAME") || t(b, "BILLTYPE"))
        .map((b) => ({ name: t(b, "NAME"), type: t(b, "BILLTYPE"), amount: num(t(b, "AMOUNT")) }));
      out.push({ ledger: name, amount: num(t(le, "AMOUNT")), deemed_positive: yes(t(le, "ISDEEMEDPOSITIVE")), is_party: yes(t(le, "ISPARTYLEDGER")), bills, tag });
    }
    if (out.length) return out;
  }
  return [];
}

function inventoryEntries(v: XEl) {
  for (const tag of ["ALLINVENTORYENTRIES.LIST", "INVENTORYENTRIES.LIST"]) {
    const out: any[] = [];
    for (const ie of children(v, tag)) {
      const item = t(ie, "STOCKITEMNAME");
      if (!item) continue;
      const q = t(ie, "ACTUALQTY") || t(ie, "BILLEDQTY");
      out.push({
        item,
        qty: num(q),
        unit: unitOf(q),
        rate: num(t(ie, "RATE")),
        amount: num(t(ie, "AMOUNT")),
        allocations: children(ie, "ACCOUNTINGALLOCATIONS.LIST")
          .filter((a) => t(a, "LEDGERNAME"))
          .map((a) => ({ ledger: t(a, "LEDGERNAME"), amount: num(t(a, "AMOUNT")) })),
        godowns: children(ie, "BATCHALLOCATIONS.LIST").map((b) => t(b, "GODOWNNAME")).filter(Boolean),
        batches: children(ie, "BATCHALLOCATIONS.LIST").map((b) => t(b, "BATCHNAME")).filter(Boolean),
        tag,
      });
    }
    if (out.length) return out;
  }
  return [];
}

export function parseVoucher(v: XEl) {
  return {
    date: isoDate(t(v, "DATE")),
    voucher_type: t(v, "VOUCHERTYPENAME") || v.attrs.VCHTYPE || "",
    number: t(v, "VOUCHERNUMBER"),
    party: t(v, "PARTYLEDGERNAME"),
    // the supplier's invoice no. / date on a purchase
    reference: t(v, "REFERENCE"),
    reference_date: isoDate(t(v, "REFERENCEDATE")),
    party_gstin: t(v, "PARTYGSTIN").toUpperCase(),
    buyer_name: t(v, "BASICBUYERNAME"),
    narration: t(v, "NARRATION"),
    view: t(v, "PERSISTEDVIEW") || v.attrs.OBJVIEW || "",
    is_invoice: yes(t(v, "ISINVOICE")),
    company_gstin: t(v, "CMPGSTIN"),
    cancelled: yes(t(v, "ISCANCELLED")),
    optional: yes(t(v, "ISOPTIONAL")),
    guid: t(v, "GUID") || v.attrs.REMOTEID || "",
    ledgers: ledgerEntries(v),
    items: inventoryEntries(v),
  };
}
export type Voucher = ReturnType<typeof parseVoucher>;

export interface ImportResult {
  created: number;
  altered: number;
  errors: number;
  exceptions: number;
  ignored: number;
  last_vch_id: string;
  messages: string[];
}

export function parseImportResponse(text: string): ImportResult {
  const res: ImportResult = { created: 0, altered: 0, errors: 0, exceptions: 0, ignored: 0, last_vch_id: "", messages: [] };
  let root: XEl;
  try {
    root = parseXml(cleanXml(text));
  } catch {
    res.errors = 1;
    res.messages.push(text.slice(0, 500));
    return res;
  }
  for (const k of ["created", "altered", "errors", "exceptions", "ignored"] as const) {
    const el = descendant(root, k.toUpperCase()) ?? (root.tag === k.toUpperCase() ? root : null);
    if (el && el.text.trim()) res[k] = Math.trunc(Number(el.text.trim())) || 0;
  }
  const lv = descendant(root, "LASTVCHID");
  if (lv && lv.text.trim()) res.last_vch_id = lv.text.trim();
  for (const le of iter(root, "LINEERROR")) if (le.text.trim()) res.messages.push(le.text.trim());
  if (root.tag === "RESPONSE" && root.text.trim() && !root.children.length) {
    res.messages.push(root.text.trim());
    res.errors = Math.max(res.errors, 1);
  }
  return res;
}

// ── the client ──────────────────────────────────────────────────────────────

export interface MonthStat {
  from: string;
  to: string;
  method: string;
  vouchers: number;
  kept: number;
  types: Record<string, number>;
  outside: number;
  problems: string[];
}

export class TallyClient {
  lastStats: MonthStat[] = [];
  constructor(
    private send: Send,
    public company: string | null
  ) {}

  async exportXml(xml: string, timeoutMs = 300_000): Promise<XEl> {
    const text = await this.send(xml, "export", timeoutMs);
    return parseReply(text);
  }

  async collection(cid: string, ctype: string, fetch: string[], filters: string[] = [], extraStatic = "", extraTdl = "", timeoutMs = 300_000) {
    const root = await this.exportXml(collectionRequest(this.company, cid, ctype, fetch, filters, extraStatic, extraTdl), timeoutMs);
    raiseIfError(root);
    return root;
  }

  async companies() {
    const root = await this.exportXml(
      collectionRequest(null, "SGCompanies", "Company", ["Name", "StartingFrom", "BooksFrom", "StateName", "GSTIN", "Email", "Address"]),
      60_000
    );
    const out: { name: string; state: string; gstin: string; books_from: string }[] = [];
    for (const c of iter(root, "COMPANY")) {
      const name = c.attrs.NAME || t(c, "NAME");
      if (name) out.push({ name, state: t(c, "STATENAME"), gstin: t(c, "GSTIN"), books_from: isoDate(t(c, "BOOKSFROM") || t(c, "STARTINGFROM")) });
    }
    return out;
  }

  async groups() {
    const root = await this.collection("SGGroups", "Group", ["Name", "Parent", "IsRevenue", "AffectsStock"]);
    return iter(root, "GROUP")
      .map((g) => ({ name: g.attrs.NAME || t(g, "NAME"), parent: cleanParent(t(g, "PARENT")) }))
      .filter((g) => g.name);
  }

  async ledgers() {
    const root = await this.collection("SGLedgers", "Ledger", LEDGER_FETCH);
    return iter(root, "LEDGER")
      .filter((l) => l.attrs.NAME || t(l, "NAME"))
      .map(parseLedger)
      .filter((l) => l.name);
  }

  async stockItems() {
    const root = await this.collection("SGItems", "StockItem", ["Name", "Parent", "LanguageName", "BaseUnits", "GSTApplicable", "GSTDetails", "HSNDetails", "HSNCode"]);
    return iter(root, "STOCKITEM")
      .filter((i) => i.attrs.NAME || t(i, "NAME"))
      .map(parseItem)
      .filter((i) => i.name);
  }

  async units() {
    const root = await this.collection("SGUnits", "Unit", ["Name", "OriginalName", "IsSimpleUnit", "DecimalPlaces"]);
    return iter(root, "UNIT")
      .map((u) => ({ name: u.attrs.NAME || t(u, "NAME"), formal: t(u, "ORIGINALNAME") }))
      .filter((u) => u.name);
  }

  async godowns() {
    const root = await this.collection("SGGodowns", "Godown", ["Name", "Parent"]);
    return iter(root, "GODOWN")
      .map((g) => ({ name: g.attrs.NAME || t(g, "NAME"), parent: cleanParent(t(g, "PARENT")) }))
      .filter((g) => g.name);
  }

  async voucherTypes() {
    const root = await this.collection("SGVchTypes", "VoucherType", ["Name", "Parent", "NumberingMethod", "IsActive", "IsDeemedPositive", "AffectsStock"]);
    return iter(root, "VOUCHERTYPE")
      .map((v) => ({ name: v.attrs.NAME || t(v, "NAME"), parent: cleanParent(t(v, "PARENT")), numbering: t(v, "NUMBERINGMETHOD"), active: t(v, "ISACTIVE") !== "No" }))
      .filter((v) => v.name);
  }

  async daybook(from: string, to: string) {
    const extra = `<SVFROMDATE TYPE="Date">${dm(from)}</SVFROMDATE><SVTODATE TYPE="Date">${dm(to)}</SVTODATE><EXPLODEFLAG>Yes</EXPLODEFLAG>`;
    return this.exportXml(`<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Data</TYPE><ID>Day Book</ID></HEADER><BODY><DESC>${staticVars(this.company, extra)}</DESC></BODY></ENVELOPE>`);
  }

  // Full vouchers of a period. salesOnly: Sales + Receipt types only
  async vouchersCollection(from: string, to: string, salesOnly = true) {
    const { sv, flt } = period(from, to);
    const formula = salesOnly ? `($$IsSales:$VoucherTypeName OR $$IsReceipt:$VoucherTypeName) AND ${flt}` : flt;
    return this.collection("SGVouchers", "Voucher", VCH_FETCH, [formula], sv, "<NATIVEMETHOD>*</NATIVEMETHOD>", 600_000);
  }

  // Light read (date + type + number) of all vouchers: where the sales are
  async voucherOverview(from: string, to: string): Promise<[Record<string, { count: number; first: string; last: string }>, string[]]> {
    const { sv, flt } = period(from, to);
    const out: Record<string, { count: number; first: string; last: string }> = {};
    const problems: string[] = [];
    const seen = new Set<string>();
    try {
      const root = await this.collection("SGVchOverview", "Voucher", ["Date", "VoucherTypeName", "VoucherNumber", "IsCancelled"], [flt], sv);
      for (const v of iter(root, "VOUCHER")) {
        const vt = t(v, "VOUCHERTYPENAME") || v.attrs.VCHTYPE || "";
        const d = isoDate(t(v, "DATE"));
        const key = [vt, t(v, "VOUCHERNUMBER"), d, v.attrs.REMOTEID || ""].join("|");
        if (!vt || !d || seen.has(key) || !(from <= d && d <= to)) continue;
        seen.add(key);
        const o = (out[vt] ??= { count: 0, first: d, last: d });
        o.count++;
        if (d < o.first) o.first = d;
        if (d > o.last) o.last = d;
      }
    } catch (e) {
      problems.push(`${from} to ${to}: ${(e as Error).message}`);
    }
    return [out, problems];
  }

  // Sales + receipt vouchers month by month; vouchers outside the month that
  // Tally sends anyway are dropped, repeats too
  async salesVouchers(from: string, to: string, salesTypes: Set<string>, progress: (m: string) => void = () => undefined) {
    const out: Voucher[] = [];
    const seen = new Set<string>();
    this.lastStats = [];
    let cur = from;
    while (cur <= to) {
      const [y, m] = cur.split("-").map(Number);
      const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const nxt = monthEnd < to ? monthEnd : to;
      const st: MonthStat = { from: cur, to: nxt, method: "", vouchers: 0, kept: 0, types: {}, outside: 0, problems: [] };
      progress(`Reading vouchers ${cur.slice(0, 7)} ...`);
      let root: XEl | null = null;
      const ways: [string, () => Promise<XEl>][] = [
        ["Voucher collection", () => this.vouchersCollection(cur, nxt, true)],
        ["Voucher collection (all types)", () => this.vouchersCollection(cur, nxt, false)],
        ["Day Book", () => this.daybook(cur, nxt)],
      ];
      for (const [method, fn] of ways) {
        try {
          root = await fn();
          st.method = method;
        } catch (e) {
          if (/isn't answering|didn't answer|extension/i.test((e as Error).message)) throw e;
          st.problems.push(`${method}: ${(e as Error).message}`);
          root = null;
          continue;
        }
        if (descendant(root, "VOUCHER")) break;
      }
      if (root) {
        for (const v of iter(root, "VOUCHER")) {
          if (!v.children.length) continue;
          let pv: Voucher;
          try {
            pv = parseVoucher(v);
          } catch (e) {
            st.problems.push(`could not read one voucher: ${(e as Error).message}`);
            continue;
          }
          if (!pv.date || !(cur <= pv.date && pv.date <= nxt)) {
            st.outside++;
            continue;
          }
          const key = [pv.voucher_type, pv.number, pv.date, pv.party, v.attrs.REMOTEID || ""].join("|");
          if (seen.has(key)) continue;
          seen.add(key);
          st.vouchers++;
          const k = pv.voucher_type || "(no type)";
          st.types[k] = (st.types[k] ?? 0) + 1;
          if (salesTypes.has(pv.voucher_type.toLowerCase()) && !pv.cancelled && !pv.optional) {
            out.push(pv);
            st.kept++;
          }
        }
      }
      if (st.outside && !st.vouchers) st.problems.push(`${st.method}: Tally sent ${st.outside} voucher(s) of other dates only`);
      this.lastStats.push(st);
      cur = addDays(nxt, 1);
    }
    return out;
  }

  // Sales + receipt vouchers from..to, de-duplicated, with their GUID
  async vouchersBetween(from: string, to: string): Promise<Voucher[]> {
    const root = await this.vouchersCollection(from, to, true);
    const out: Voucher[] = [];
    const seen = new Set<string>();
    for (const v of iter(root, "VOUCHER")) {
      if (!v.children.length) continue;
      const pv = parseVoucher(v);
      if (!(from <= (pv.date || "") && (pv.date || "") <= to) || pv.cancelled) continue;
      const k = pv.guid || [pv.voucher_type, pv.number, pv.party].join("|");
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(pv);
    }
    return out;
  }

  // Purchase (and debit note) vouchers month by month, for the purchase
  // pattern and the GSTR-2B reconciliation
  async purchaseVouchers(from: string, to: string, types: Set<string>, progress: (m: string) => void = () => undefined): Promise<Voucher[]> {
    const out: Voucher[] = [];
    const seen = new Set<string>();
    let cur = from;
    while (cur <= to) {
      const [y, m] = cur.split("-").map(Number);
      const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      const nxt = monthEnd < to ? monthEnd : to;
      progress(`Reading purchases ${cur.slice(0, 7)} ...`);
      const { sv, flt } = period(cur, nxt);
      let root: XEl;
      try {
        root = await this.collection("SGPurchases", "Voucher", VCH_FETCH, [`($$IsPurchase:$VoucherTypeName OR $$IsDebitNote:$VoucherTypeName) AND ${flt}`], sv, "<NATIVEMETHOD>*</NATIVEMETHOD>", 600_000);
      } catch (e) {
        if (/isn't answering|didn't answer|extension/i.test((e as Error).message)) throw e;
        root = await this.vouchersCollection(cur, nxt, false);
      }
      for (const v of iter(root, "VOUCHER")) {
        if (!v.children.length) continue;
        const pv = parseVoucher(v);
        if (!pv.date || !(cur <= pv.date && pv.date <= nxt) || pv.cancelled || pv.optional) continue;
        if (!types.has(pv.voucher_type.toLowerCase())) continue;
        const k = pv.guid || [pv.voucher_type, pv.number, pv.date, pv.party].join("|");
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(pv);
      }
      cur = addDays(nxt, 1);
    }
    return out;
  }

  vouchersOn(day: string) {
    return this.vouchersBetween(day, day);
  }

  // One object (voucher, ledger or stock item) into Tally
  async importData(report: "Vouchers" | "All Masters", body: string): Promise<{ request: string; text: string; result: ImportResult }> {
    const comp = this.company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${x(this.company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : "";
    const request =
      `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>${report}</REPORTNAME>${comp}</REQUESTDESC>` +
      `<REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">${body}</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
    const text = await this.send(request, "import", 150_000);
    return { request, text, result: parseImportResponse(text) };
  }
}
