/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

// SG Desk in the browser (docs/SG_DESK.md): holds what was loaded, does what
// the desktop app's services did, saves to the portal (Cloudflare R2) and
// talks to SG's TallyPrime through the MV Company Tally extension on the
// Tally PC. Nothing goes to Tally without a person clicking.
import axios, { type AxiosInstance } from "axios";
import { askTallyExtension, extensionCanSg, sgExtensionVersionNeeded, tallyExtensionVersion } from "@/components/billing/tally-extension";
import { CASH_MEMO_PROMPT, memoPrompt, memoToBill, parseJsonReply } from "@/lib/sg-desk/cashmemo";
import { amrapaliSales } from "@/lib/sg-desk/amrapali";
import { DESK_HEADER, type DeskClient, type DeskCode, deskClient } from "@/lib/sg-desk/clients";
import { readExcelQuick } from "@/lib/sg-desk/xlsx-lite";
import * as D from "@/lib/sg-desk/desk";
import { finalise, gstr1Bills, readSheets, setIgst } from "@/lib/sg-desk/excel";
import * as H from "@/lib/sg-desk/hsn";
import * as I from "@/lib/sg-desk/item-hsn";
import { HsnRules, returnXlsx } from "@/lib/sg-desk/gstr-hsn";
import { learn } from "@/lib/sg-desk/learner";
import { Pack, PackSlot, monthLong } from "@/lib/sg-desk/pack";
import { buildRegister, registerXlsx, salesOnlyTypes } from "@/lib/sg-desk/register";
import { gstinValid, norm, partyMemoryKeys, stateFromGstin } from "@/lib/sg-desk/matcher";
import { TallyClient, TallyError, Voucher } from "@/lib/sg-desk/tally";
import type { Batch, BatchSummary, Bill, LogEntry, Masters, Memory, Profile, Settings } from "@/lib/sg-desk/types";
import { addDays, dmy, inr, r2, stampDmy, todayIso } from "@/lib/sg-desk/util";
import * as V from "@/lib/sg-desk/voucher";
import { PurchaseDesk } from "./purchase-client";
import { tallyFolder, zipFolder } from "./tally-folder";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const DeskError = D.DeskError;
// SG's cash memo prompt; a desk's own is desk.prompt
export const PROMPT = CASH_MEMO_PROMPT;

const errText = (e: unknown) =>
  axios.isAxiosError(e) ? (typeof e.response?.data?.error === "string" ? e.response.data.error : e.message) : e instanceof Error ? e.message : String(e);

type Listener = () => void;

export class SgDesk {
  // the client this desk is for (SG, Amrapali ...) and its requests, which carry it (x-desk)
  readonly client: DeskClient;
  readonly api: AxiosInstance;
  constructor(code: DeskCode = "sg") {
    this.client = deskClient(code);
    this.api = axios.create({ headers: { [DESK_HEADER]: this.client.code } });
    this.settings = { ...this.settings, seller: { ...this.client.seller } };
    this.purchase = new PurchaseDesk(this);
  }
  get prompt() {
    return memoPrompt(this.client.code);
  }
  me = { name: "", isAdmin: false };
  settings: Settings = structuredClone(D.DEFAULT_SETTINGS) as Settings;
  profile: Profile | null = null;
  memory: Memory = { party: {}, item: {}, hsn: {} };
  // Amrapali: each month's HSN per stock item
  hsnMonths: I.HsnMonths = {};
  syncInfo: any = null;
  existing: Record<string, string[]> = {};
  masters: Masters | null = null;
  added: { ledgers: any[]; items: any[] } = { ledgers: [], items: [] };
  index: BatchSummary[] = [];
  batches = new Map<string, Batch>();
  ctx: D.Ctx = D.makeCtx({ profile: null, masters: null, memory: null, index: [], existing: null, seller: D.DEFAULT_SELLER, company: "" });
  loaded = false;
  version = 0;
  // purchase bills and the GSTR-2B reconciliation (purchase-client.ts)
  purchase!: PurchaseDesk;
  private listeners = new Set<Listener>();

  // ── change notices for React (useSyncExternalStore) ──
  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = () => this.version;
  changed() {
    this.version++;
    for (const l of this.listeners) l();
  }

  rebuild() {
    const m = this.masters
      ? { ...this.masters, ledgers: [...this.masters.ledgers.filter((l) => !this.added.ledgers.some((a) => a.name === l.name)), ...this.added.ledgers], items: [...this.masters.items, ...this.added.items.filter((a) => !this.masters!.items.some((i) => i.name === a.name))] }
      : null;
    this.ctx = D.makeCtx({ profile: this.profile, masters: m, memory: this.memory, index: this.index, existing: this.existing, seller: this.settings.seller, company: this.settings.company, hsnByItem: this.client.hsnByItem });
    this.changed();
  }

  // ── loading ─────────────────────────────────────────────────────────────

  async load() {
    const { data } = await this.api.get("/api/sg-desk/state");
    this.me = data.me;
    this.settings = { ...D.DEFAULT_SETTINGS, ...(data.settings ?? {}), seller: { ...this.client.seller, ...(data.settings?.seller ?? {}) } };
    this.profile = this.withRule(data.profile);
    this.memory = { party: {}, item: {}, hsn: {}, ...(data.memory ?? {}) };
    this.hsnMonths = data.hsn_items ?? {};
    this.syncInfo = data.sync_info;
    this.existing = data.existing ?? {};
    this.added = { ledgers: [], items: [], ...(data.masters_added ?? {}) };
    this.index = data.index ?? [];
    if (data.mastersUrl) {
      const res = await fetch(data.mastersUrl);
      if (res.ok) this.masters = await res.json();
    }
    this.loaded = true;
    this.rebuild();
  }

  // The client's stock rule (Amrapali) in a pattern that has none yet: both sides, sales and handwritten bills
  // and its payment setup (Amrapali: the receipt entered with each bill for what was received)
  withRule<T extends Profile | null>(p: T): T {
    const rule = this.client.stockRule;
    const pay = this.client.payments;
    if (!p || (!rule && !pay)) return p;
    for (const side of ["credit", "cash"]) {
      const s = (p as any)[side];
      if (s && rule && !("stock_rule" in s)) s.stock_rule = structuredClone(rule);
      if (s && pay && !("payments" in s)) {
        s.payments = structuredClone(pay);
        // the receipt now comes from the bill's payment, not the old one cash receipt per memo
        if (side === "cash") s.post_receipt = false;
      }
    }
    return p;
  }

  async refreshIndex() {
    const { data } = await this.api.get("/api/sg-desk/batches");
    this.index = data.index;
    this.rebuild();
  }

  async batch(id: string, reload = false): Promise<Batch> {
    if (!reload && this.batches.has(id)) return this.batches.get(id)!;
    const { data } = await this.api.get(`/api/sg-desk/batches/${id}`);
    this.batches.set(id, data.batch);
    this.changed();
    return data.batch;
  }

  private async patch(id: string, ops: any[]): Promise<Bill[]> {
    let res;
    try {
      res = (await this.api.patch(`/api/sg-desk/batches/${id}`, { ops })).data;
    } catch (e) {
      throw new D.DeskError(errText(e));
    }
    const b = this.batches.get(id);
    if (b) {
      const byId = new Map(b.bills.map((x, i) => [x.id, i]));
      for (const nb of res.bills as Bill[]) {
        const i = byId.get(nb.id);
        if (i === undefined) b.bills.push(nb);
        else b.bills[i] = nb;
      }
      for (const o of ops) if (o.op === "remove") b.bills = b.bills.filter((x) => !o.ids.includes(x.id));
      b.info = res.info;
    }
    this.index = [...this.index.filter((x) => x.id !== id), res.summary].sort((p, q) => q.created_at - p.created_at);
    this.rebuild();
    return res.bills;
  }

  saveBills(batchId: string, bills: Bill[]) {
    return this.patch(batchId, [{ op: "save", bills }]);
  }

  async log(entries: Omit<LogEntry, "by" | "ts">[]) {
    await this.api.post("/api/sg-desk/log", { entries }).catch(() => undefined);
  }

  async readLog(month: string): Promise<LogEntry[]> {
    return (await this.api.get("/api/sg-desk/log", { params: { month } })).data.log;
  }

  async remember(kind: "party" | "item" | "hsn", entries: Record<string, any>) {
    Object.assign(this.memory[kind], entries);
    await this.api.post("/api/sg-desk/doc", { op: "remember", kind, entries }).catch(() => undefined);
  }

  async putDoc(name: string, data: any) {
    await this.api.post("/api/sg-desk/doc", { op: "put", name, data });
  }

  // ── a bill on screen ────────────────────────────────────────────────────

  view(bill: Bill) {
    return D.view(this.ctx, bill);
  }
  status(bill: Bill) {
    return D.status(bill, this.view(bill));
  }

  find(billId: string): Bill | null {
    const b = this.batches.get(billId.split(".")[0]);
    return b?.bills.find((x) => x.id === billId) ?? null;
  }
  private must(billId: string): Bill {
    const b = this.find(billId);
    if (!b) throw new D.DeskError("Bill not found. Reload the page.");
    return structuredClone(b);
  }

  async updateBill(billId: string, changes: Record<string, any>) {
    const b = D.applyChanges(this.ctx, this.must(billId), changes);
    if ("hsn_rows" in changes) {
      const e: Record<string, any> = {};
      for (const r of b.hsn_rows ?? []) if (String(r.hsn ?? "").trim()) e[String(r.hsn).trim()] = { desc: r.desc ?? "", uqc: r.uqc ?? "", rate: r.rate };
      if (Object.keys(e).length) await this.remember("hsn", e);
    }
    await this.saveBills(b.batch_id, [b]);
  }

  // Party ledger; the same choice goes to the other open bills of the party
  async setLedger(billId: string, name: string, remember = true): Promise<number> {
    if (name && !this.ctx.ledgers.has(name)) throw new D.DeskError(`'${name}' is not a ledger in Tally. Pick a name from the list.`);
    const b = this.must(billId);
    const batch = await this.batch(b.batch_id);
    b.match = { ledger: name, status: "manual", score: 1, candidates: b.match?.candidates ?? [] };
    b.match_manual = true;
    const save = [b];
    if (name) {
      if (remember) await this.remember("party", Object.fromEntries(partyMemoryKeys(b.party).map((k) => [k, name])));
      for (const o of batch.bills) {
        if (o.id !== b.id && !o.posted && !o.match_manual && norm(o.party?.name) === norm(b.party?.name)) {
          save.push({ ...structuredClone(o), match: { ...b.match }, match_manual: true });
        }
      }
    }
    await this.saveBills(b.batch_id, save);
    return save.length - 1;
  }

  async setItem(billId: string, index: number, name: string) {
    if (name && !this.ctx.items.has(name)) throw new D.DeskError(`'${name}' is not a stock item in Tally. Pick a name from the list.`);
    const b = this.must(billId);
    const im = b.item_matches ?? {};
    im[String(index)] = { item: name, status: "manual", manual: true, candidates: im[String(index)]?.candidates ?? [] };
    b.item_matches = im;
    if (name) await this.remember("item", { [`name:${norm(b.items[index]?.name)}`]: name });
    await this.saveBills(b.batch_id, [b]);
  }

  async checkBill(billId: string, checked = true, pendingHsn: any[] | null = null) {
    let b = this.must(billId);
    if (b.posted) throw new D.DeskError("Already entered in Tally.");
    if (checked && pendingHsn) b = D.applyChanges(this.ctx, b, { hsn_rows: pendingHsn });
    if (checked) {
      const p = D.view(this.ctx, b).plan;
      if (p.errors.length) throw new D.DeskError("Cannot mark checked yet:\n- " + p.errors.join("\n- "));
    }
    b.checked = checked;
    b.checked_by = this.me.name;
    b.checked_at = checked ? Date.now() : null;
    await this.saveBills(b.batch_id, [b]);
  }

  async deleteBill(billId: string) {
    const b = this.must(billId);
    if (b.posted) throw new D.DeskError("Already entered in Tally - cannot delete.");
    await this.patch(b.batch_id, [{ op: "remove", ids: [b.id] }]);
  }

  async deleteBatch(id: string) {
    try {
      await this.api.delete(`/api/sg-desk/batches/${id}`);
    } catch (e) {
      throw new D.DeskError(errText(e));
    }
    this.batches.delete(id);
    this.index = this.index.filter((b) => b.id !== id);
    this.rebuild();
  }

  // ── bringing in bills ───────────────────────────────────────────────────

  async upload(file: File, type: "xlsx" | "xls" | "pdf"): Promise<string> {
    const { data } = await this.api.post("/api/sg-desk/files", { type });
    const res = await fetch(data.url, { method: "PUT", body: file, headers: { "Content-Type": data.contentType } });
    if (!res.ok) throw new D.DeskError("The file could not be uploaded. Try again.");
    return data.key;
  }

  private excelType = (file: File): "xls" | "xlsx" => (/\.xls$/i.test(file.name) ? "xls" : "xlsx");

  // Look at the sales Excel before bringing it in: SG's GSTR-1 Excel; Amrapali's Party wise GSTR1 Summary
  // (.xls or .xlsx) with, optionally, the month's GSTR-1 offline-tool Excel (rates of B2B bills, B2C rate totals, HSN)
  async creditInspect(file: File, gstr1File: File | null = null) {
    const earlier = new Set(this.index.filter((b) => b.kind === "credit").flatMap((b) => b.nos));
    if (this.client.salesExcel === "party-summary") {
      if (!/\.xlsx$|\.xlsm$|\.xls$/i.test(file.name)) throw new D.DeskError("Please choose the Party wise GSTR1 Summary Excel (.xls or .xlsx).");
      if (gstr1File && !/\.xlsx$|\.xlsm$/i.test(gstr1File.name)) throw new D.DeskError("The GSTR-1 Excel (offline tool workbook) must be an .xlsx file.");
      const sheets = await readExcelQuick(await file.arrayBuffer());
      const g1 = gstr1File ? await readExcelQuick(await gstr1File.arrayBuffer(), (n) => !/help|master/i.test(n)) : null;
      const a = amrapaliSales(sheets, g1, this.settings.seller.state || "Madhya Pradesh");
      if (!a) throw new D.DeskError("This is not the Party wise GSTR1 Summary: no sheet with the headings 'Invoice Number', 'Bill Amount', 'Taxable Amount' and 'Tax Amount' was found.");
      if (gstr1File && !a.template) throw new D.DeskError("The second file is not the GSTR-1 Excel of the offline tool (sheets b2b, b2cs, hsn(b2b), hsn(b2c)).");
      const dupes = a.bills.filter((b) => earlier.has(String(b.bill_no).toLowerCase())).map((b) => b.bill_no);
      return { bills: a.bills, sheet: a.sheet, dupes, hsn: a.template?.hsn ?? null, period: a.period, report: a.report, docs: a.template?.docs ?? null, gstr1File };
    }
    if (!/\.xlsx$|\.xlsm$|\.xls$/i.test(file.name)) throw new D.DeskError("Please choose the GSTR-1 Excel (.xlsx or .xls).");
    const sheets = await readSheets(await file.arrayBuffer());
    const g = gstr1Bills(sheets);
    if (!g) throw new D.DeskError("This is not the GSTR-1 Excel of the billing software: no sheet with the headings 'Invoice Number' and 'Invoice Value' was found.");
    const dupes = g.bills.filter((b) => earlier.has(String(b.bill_no).toLowerCase())).map((b) => b.bill_no);
    return { bills: g.bills, sheet: g.sheet, dupes, hsn: H.readHsn(sheets), period: null, report: null, docs: null, gstr1File: null as File | null };
  }

  async creditImport(file: File, seen: Awaited<ReturnType<SgDesk["creditInspect"]>>, includeDuplicates = false) {
    const dupes = new Set(seen.dupes);
    const bills = includeDuplicates ? seen.bills : seen.bills.filter((b) => !dupes.has(b.bill_no));
    if (!bills.length) throw new D.DeskError("All these bills were already brought in earlier.");
    const key = await this.upload(file, this.excelType(file));
    const party = this.client.salesExcel === "party-summary";
    const info: any = { count: bills.length, format: party ? "Party wise GSTR1 Summary" : "GSTR-1", skipped_already_imported: includeDuplicates ? [] : seen.dupes };
    if (seen.report) info.rate_split = seen.report;
    if (seen.period) info.period = seen.period;
    if (seen.docs) info.gstr1_docs = seen.docs;
    if (seen.hsn) {
      info.hsn = seen.hsn;
      info.hsn_file = seen.gstr1File ? await this.upload(seen.gstr1File, "xlsx") : key;
      if (dupes.size && !includeDuplicates) info.skipped_totals = H.billTotals(seen.bills.filter((b) => dupes.has(b.bill_no)));
    }
    for (const b of bills) D.refresh(this.ctx, b);
    const { data } = await this.api.post("/api/sg-desk/batches", { kind: "credit", filename: file.name, file: key, info, bills });
    this.batches.set(data.batch.id, data.batch);
    await this.refreshIndex();
    return { id: data.batch.id as string, count: bills.length, skipped: includeDuplicates ? [] : seen.dupes };
  }

  async cashUpload(file: File) {
    if (!/\.pdf$/i.test(file.name)) throw new D.DeskError(`Please choose the scanned ${this.client.memoWord} PDF.`);
    const key = await this.upload(file, "pdf");
    const { data } = await this.api.post("/api/sg-desk/batches", { kind: "cash", filename: file.name, file: key, info: { state: "uploaded" }, bills: [] });
    this.batches.set(data.batch.id, data.batch);
    await this.refreshIndex();
    return data.batch.id as string;
  }

  async addMemos(batchId: string, memos: any[]) {
    const bills = memos.map((m) => {
      const b = memoToBill(m);
      // Amrapali: CGST + SGST unless "IGST (outside state)" is ticked on the bill
      if (this.client.gstTick) {
        if (b.igst) b.warnings.push(`IGST ${b.igst.toFixed(2)} was read on the bill; it is entered as CGST + SGST. Tick 'IGST (outside state)' if the bill charged IGST.`);
        setIgst(b, false, this.settings.seller.state || "Madhya Pradesh");
      }
      return D.refresh(this.ctx, b);
    });
    const batch = await this.batch(batchId);
    await this.patch(batchId, [
      { op: "add", bills },
      { op: "info", info: { state: "read", found: (batch.info?.found ?? 0) + bills.length } },
    ]);
    return bills.length;
  }

  async cashPaste(batchId: string, text: string) {
    let memos: any[];
    try {
      memos = parseJsonReply(text);
    } catch (e) {
      throw new D.DeskError(`Could not understand Claude's reply. Copy the WHOLE reply (it starts with [ ).\n\n${(e as Error).message}`);
    }
    return this.addMemos(batchId, memos);
  }

  cashAddBlank(batchId: string, page = 1) {
    return this.addMemos(batchId, [{ page, bill_no: "", party: { name: "Cash" }, items: [], total: 0 }]);
  }

  async fileUrl(key: string): Promise<string> {
    return (await this.api.get("/api/sg-desk/files", { params: { key } })).data.url;
  }

  // ── HSN ─────────────────────────────────────────────────────────────────

  async loadHsnSheet(batchId: string, file: File) {
    if (!/\.xlsx$|\.xlsm$/i.test(file.name)) throw new D.DeskError("Please choose the Excel (.xlsx) that has the HSN sheet.");
    const quick = this.client.salesExcel === "party-summary";
    const h = H.readHsn(quick ? await readExcelQuick(await file.arrayBuffer(), (n) => /hsn/i.test(n)) : await readSheets(await file.arrayBuffer()));
    if (!h) throw new D.DeskError("No HSN sheet found in that Excel. The sheet name must have 'HSN' in it, with the headings HSN and Taxable Value.");
    const key = await this.upload(file, "xlsx");
    await this.patch(batchId, [{ op: "info", info: { hsn: h, hsn_file: key } }]);
    return D.creditHsnCheck(await this.batch(batchId));
  }

  hsnRules(): HsnRules {
    return { digits: this.settings.pack?.hsn_digits === 6 ? 6 : 4 };
  }

  async hsnWorking(month: string) {
    const ids = D.batchesOfMonth(this.index, month);
    const all = await Promise.all(ids.map((b) => this.batch(b.id)));
    return D.hsnWorking(
      all.filter((b) => b.kind === "credit"),
      all.filter((b) => b.kind === "cash"),
      this.hsnRules()
    );
  }

  // ── HSN by stock item (Amrapali; item-hsn.ts) ───────────────────────────

  // GST rate -> stock item, from the pattern's stock rule
  ruleNames(): Record<string, string> {
    return this.profile?.credit?.stock_rule?.items ?? this.client.stockRule?.items ?? {};
  }

  monthBatches(month: string, reload = false) {
    return Promise.all(D.batchesOfMonth(this.index, month).map((b) => this.batch(b.id, reload)));
  }

  itemHsnWorking(batches: Batch[], table: I.HsnTable) {
    return I.itemWorking(batches, table, this.ruleNames(), this.hsnRules());
  }

  async saveItemHsn(month: string, table: I.HsnTable) {
    const rates = I.cleanTable(table);
    for (const [rate, e] of Object.entries(rates)) {
      const name = I.itemName(this.ruleNames(), rate);
      if (e.hsn && !I.hsnValid(e.hsn)) throw new D.DeskError(`${name}: HSN ${e.hsn} must be 4, 6 or 8 digits.`);
      for (const p of e.parts ?? []) if (!I.hsnValid(p.hsn)) throw new D.DeskError(`${name}: the other HSN ${p.hsn || "(blank)"} must be 4, 6 or 8 digits.`);
    }
    const { data } = await this.api.post("/api/sg-desk/doc", { op: "hsn_month", month, rates });
    this.hsnMonths = { ...this.hsnMonths, [month]: data.saved };
    this.changed();
  }

  // Takes out the month's HSN: the loaded HSN sheets, the HSNs typed and the HSN file of the month pack. Bills stay.
  async clearHsn(month: string) {
    for (const b of await this.monthBatches(month, true)) if (b.info?.hsn) await this.patch(b.id, [{ op: "info", info: { hsn: null, hsn_file: null } }]);
    const { data } = await this.api.post("/api/sg-desk/doc", { op: "hsn_month", month, rates: null });
    this.hsnMonths = { ...this.hsnMonths, [month]: data.saved };
    this.changed();
    if ((await this.pack(month)).pack.files.hsn) await this.packRemove(month, "hsn");
  }

  // Quantity is only for the HSN working, not in the Tally voucher: a checked or entered bill stays as it is
  async setHsnQty(billId: string, rate: string, qty: number | null) {
    const b = this.must(billId);
    const all = { ...(b.hsn_qty ?? {}) };
    if (qty === null) delete all[rate];
    else all[rate] = qty;
    b.hsn_qty = all;
    await this.saveBills(b.batch_id, [b]);
  }

  // Why this file's bills cannot be entered because of HSN ("" = they can)
  hsnStop(batch: Batch, bills: Bill[] = batch.bills): string {
    if (this.client.hsnByItem) {
      const month = this.index.find((x) => x.id === batch.id)?.month || String(bills[0]?.date ?? "").slice(0, 7);
      return I.itemHsnStop(bills, this.hsnMonths, month, this.ruleNames());
    }
    if (batch.kind !== "credit") return "";
    const hc = D.creditHsnCheck(batch);
    return hc.ok ? "" : hc.message;
  }

  // GSTR-1 Table 12: hsn(b2b), hsn(b2c) and a Check sheet in one Excel
  async hsnSave(month: string): Promise<Blob> {
    const byItem = this.client.hsnByItem;
    if (byItem && !I.monthTable(this.hsnMonths, month).saved) throw new D.DeskError(`HSN is not saved for ${monthLong(month)}. Check & Post → HSN by stock item: type one HSN for each stock item and Save.`);
    const items = byItem ? this.itemHsnWorking(await this.monthBatches(month), I.monthTable(this.hsnMonths, month).table) : null;
    const w = items ?? (await this.hsnWorking(month));
    if (!w.ret.b2b.length && !w.ret.b2c.length) throw new D.DeskError("Nothing to save: no HSN lines yet for this month.");
    const out = await returnXlsx(w.ret, { firm: this.settings.seller.name || "S.G Industrial Traders", gstin: this.settings.seller.gstin, period: monthLong(month), tie: w.tie, sheets: items ? I.detailSheets(items) : undefined });
    return new Blob([out], { type: XLSX });
  }

  // ── the month pack to the client ─────────────────────────────────────────

  async pack(month: string): Promise<{ pack: Pack; links: Record<string, string>; mailReady: boolean }> {
    return (await this.api.get("/api/sg-desk/pack", { params: { month } })).data;
  }

  async packPut(month: string, slot: PackSlot, blob: Blob, name: string, progress: (m: string) => void = () => undefined): Promise<Pack> {
    const { data } = await this.api.post("/api/sg-desk/pack", { op: "upload", month, slot, name });
    progress(`Saving ${name} (${(blob.size / 1024 / 1024).toFixed(1)} MB)`);
    const up = await fetch(data.url, { method: "PUT", body: blob, headers: { "Content-Type": data.contentType } });
    if (!up.ok) throw new D.DeskError(`${name} could not be saved (storage said ${up.status}). Try again.`);
    return (await this.api.post("/api/sg-desk/pack", { op: "done", month, slot, key: data.key, name })).data.pack;
  }

  async packRemove(month: string, slot: PackSlot): Promise<Pack> {
    return (await this.api.post("/api/sg-desk/pack", { op: "remove", month, slot })).data.pack;
  }

  async packHsn(month: string) {
    return this.packPut(month, "hsn", await this.hsnSave(month), `${this.client.short}_HSN_B2B_B2C_${month}.xlsx`);
  }

  // The month's sales vouchers from Tally, as the columnar register
  async salesRegister(month: string, progress: (m: string) => void = () => undefined): Promise<Blob> {
    const [y, m] = month.split("-").map(Number);
    const from = `${month}-01`;
    const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const t = this.tally();
    let vtypes = this.masters?.vtypes ?? [];
    if (!vtypes.length) {
      progress("Reading voucher types from Tally");
      vtypes = await t.voucherTypes();
    }
    const types = salesOnlyTypes(vtypes);
    if (!types.size) throw new D.DeskError("No sales voucher type found in Tally. Read everything from Tally first (Tally & Pattern).");
    progress(`Reading sales vouchers of ${monthLong(month)} from Tally`);
    const vouchers = await t.salesVouchers(from, to, types, progress);
    if (!vouchers.length) throw new D.DeskError(`Tally has no sales vouchers in ${monthLong(month)} (company ${this.settings.company || "as open in Tally"}).`);
    const reg = buildRegister(vouchers, this.masters);
    return new Blob([await registerXlsx(reg, { company: this.settings.company || this.settings.seller.name, from, to })], { type: XLSX });
  }

  async packRegister(month: string, progress: (m: string) => void = () => undefined) {
    return this.packPut(month, "register", await this.salesRegister(month, progress), `SG_Sales_Register_${month}.xlsx`, progress);
  }

  // The Tally company folder, zipped in the browser (the folder is chosen once
  // and remembered on this computer)
  async packTally(month: string, progress: (m: string) => void = () => undefined, pick = false, folder: any = null) {
    const dir = folder ?? (await tallyFolder(pick));
    const blob = await zipFolder(dir, progress);
    return this.packPut(month, "tally", blob, `SG_Tally_${dir.name}_${month}.zip`, progress);
  }

  // Every file of the pack in one zip, for staff to keep or send themselves
  async packZip(month: string, progress: (m: string) => void = () => undefined): Promise<Blob> {
    const { pack, links } = await this.pack(month);
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    for (const [slot, f] of Object.entries(pack.files)) {
      if (!f) continue;
      progress(`Getting ${f.name}`);
      const res = await fetch(links[slot]);
      if (!res.ok) throw new D.DeskError(`${f.name} could not be read back (${res.status}).`);
      zip.file(f.name, await res.blob(), { compression: f.name.endsWith(".zip") ? "STORE" : "DEFLATE" });
    }
    progress("Making the zip");
    return zip.generateAsync({ type: "blob" });
  }

  async packMail(month: string, mail: { to: string[]; cc: string[]; subject: string; text: string }) {
    return (await this.api.post("/api/sg-desk/pack", { op: "mail", month, ...mail })).data;
  }

  // ── Tally ───────────────────────────────────────────────────────────────

  tally(): TallyClient {
    const company = this.settings.company || null;
    return new TallyClient(async (xml, kind, timeoutMs) => {
      const version = tallyExtensionVersion();
      if (version && !extensionCanSg(version)) throw new TallyError(extensionTooOld(version));
      const answer = await askTallyExtension<{ text?: string }>(
        kind === "export" ? { type: "sg-tally-export", xml, timeoutMs } : { type: "sg-tally-import", xml, company: company ?? "" },
        timeoutMs + 15_000
      );
      if (!answer.ok) {
        const why = answer.error ?? "The Tally extension did not answer";
        throw new TallyError(/only the sg desk pages can ask this/i.test(why) ? extensionTooOld(version) : why);
      }
      return answer.text ?? "";
    }, company);
  }

  async tallyCompanies() {
    const c = await this.tally().companies();
    if (!c.length) throw new D.DeskError(`Tally answered but no company is open. Open ${this.client.short}'s company in TallyPrime and try again.`);
    return c;
  }

  async saveSettings(changes: Partial<Settings>) {
    this.settings = { ...this.settings, ...changes, seller: { ...this.settings.seller, ...(changes.seller ?? {}) } };
    await this.putDoc("settings", this.settings);
    this.rebuild();
  }

  // Read everything from Tally and learn how SG enters sales (sg/services.py sync)
  async readEverything(dFrom: string | null, dTo: string | null, progress: (m: string) => void) {
    const days = Number(this.settings.learn_days) || 120;
    let from = dFrom || addDays(todayIso(), -days);
    let to = dTo || todayIso();
    const t = this.tally();
    progress("Connecting to Tally");
    const comps = await t.companies();
    const comp = comps.find((c) => c.name.toLowerCase() === (t.company ?? "").toLowerCase()) ?? comps[0] ?? ({} as any);
    if (!t.company && comp.name) {
      t.company = comp.name;
      await this.saveSettings({ company: comp.name });
    }
    progress("Reading groups");
    const groups = await t.groups();
    progress("Reading ledgers");
    const ledgers = await t.ledgers();
    progress("Reading stock items, units and godowns");
    const items = await t.stockItems();
    const units = await t.units();
    const godowns = await t.godowns();
    progress("Reading voucher types");
    const vtypes = await t.voucherTypes();
    const masters: Masters = { at: Date.now(), company: t.company ?? "", groups, ledgers, items, units, godowns, vtypes };
    progress("Saving what was read");
    const { data } = await this.api.post("/api/sg-desk/masters");
    const gz = new Blob([JSON.stringify(masters)]).stream().pipeThrough(new CompressionStream("gzip"));
    const body = await new Response(gz).arrayBuffer();
    const up = await fetch(data.url, { method: "PUT", body, headers: { "Content-Type": "application/json", "Content-Encoding": "gzip" } });
    if (!up.ok) throw new D.DeskError("What was read from Tally could not be saved. Try again.");
    this.masters = masters;
    this.added = { ledgers: [], items: [] };
    const wanted = D.salesTypes(vtypes);
    progress(`Reading sales and receipt vouchers ${dmy(from)} to ${dmy(to)} (can take a few minutes)`);
    let vouchers: Voucher[] = await t.salesVouchers(from, to, wanted, progress);
    let stats = [...t.lastStats];
    let note = "";
    let overview: Record<string, any> = {};
    let ovProblems: string[] = [];
    const nSales = (vs: Voucher[]) => vs.filter((v) => !v.voucher_type.toLowerCase().includes("receipt")).length;
    if (!nSales(vouchers)) {
      progress("No sales in that period - looking where the sales are in Tally ...");
      const start = comp.books_from || addDays(to, -3 * 366);
      [overview, ovProblems] = await t.voucherOverview(start, todayIso());
      const like = Object.entries(overview).filter(([k]) => wanted.has(k.toLowerCase()) && !k.toLowerCase().includes("receipt"));
      if (like.length) {
        const last = like.map(([, v]) => v.last).sort().pop()!;
        let first = addDays(last, -days);
        const min = like.map(([, v]) => v.first).sort()[0];
        if (min > first) first = min;
        note = `No sales vouchers in ${dmy(from)} to ${dmy(to)}. In Tally the latest sales are dated ${dmy(last)}, so ${dmy(first)} to ${dmy(last)} was read instead.`;
        vouchers = await t.salesVouchers(first, last, wanted, progress);
        stats = [...stats, ...t.lastStats];
        from = first;
        to = last;
      }
    }
    const existing: Record<string, string[]> = {};
    for (const v of vouchers) (existing[v.voucher_type.toLowerCase()] ??= []).push(String(v.number).toLowerCase());
    progress(`Learning how ${this.client.short} enters sales`);
    const prof = this.withRule(learn(groups, ledgers, vtypes, vouchers, comp));
    const old = this.profile;
    let keep: Profile = prof;
    if (old?.learned_from?.sales && !prof.learned_from.sales) {
      keep = old; // a reading that learned nothing keeps the old pattern
    } else if (old?.learned_from?.sales) {
      // the pattern people corrected stays; the new reading's examples are shown
      keep = { ...old, samples: prof.samples, receipt_samples: prof.receipt_samples, learned_from: prof.learned_from, company: { ...prof.company, ...(old.company ?? {}) } };
    }
    const seen: Record<string, number> = {};
    for (const st of stats) for (const [k, n] of Object.entries(st.types)) seen[k] = (seen[k] ?? 0) + n;
    const info: any = {
      at: Date.now(),
      by: this.me.name,
      company: t.company ?? comp.name ?? "",
      groups: groups.length,
      ledgers: ledgers.length,
      items: items.length,
      voucher_types: vtypes.length,
      vouchers: vouchers.length,
      from,
      to,
      sales: prof.learned_from.sales,
      receipts: prof.learned_from.receipts,
      note,
      seen_types: seen,
      wanted_types: [...wanted].sort(),
      overview,
      problems: [...stats.flatMap((s) => s.problems), ...ovProblems].slice(0, 20),
      months: stats.map((s) => ({ from: s.from, to: s.to, method: s.method, vouchers: s.vouchers, kept: s.kept, outside: s.outside })),
    };
    if (!prof.learned_from.sales) info.problem = D.explainNoSales(info);
    progress("Saving the pattern");
    await Promise.all([this.putDoc("profile", keep), this.putDoc("profile_learned", prof), this.putDoc("sync_info", info), this.putDoc("existing", existing)]);
    this.profile = keep;
    this.syncInfo = info;
    this.existing = existing;
    this.rebuild();
    progress("Matching open bills again");
    for (const s of this.index) {
      const b = await this.batch(s.id, true);
      const open = b.bills.filter((x) => !x.posted).map((x) => D.refresh(this.ctx, structuredClone(x), !x.match_manual));
      if (open.length) await this.saveBills(b.id, open);
    }
    return info;
  }

  async saveProfile(p: Profile) {
    await this.putDoc("profile", p);
    this.profile = p;
    this.rebuild();
  }

  async resetProfile() {
    const { data } = await this.api.get("/api/sg-desk/doc", { params: { name: "profile_learned" } });
    if (!data.data) throw new D.DeskError("Nothing learned yet - press 'Read everything from Tally' first.");
    await this.saveProfile(data.data);
  }

  // ── creating ledgers and stock items in Tally ───────────────────────────

  async createLedger(info: any, billId: string | null, force = false) {
    if (!info.name?.trim()) throw new D.DeskError("Ledger name is required.");
    info.name = info.name.trim();
    if (this.ctx.ledgers.has(info.name)) throw new D.DeskError("A ledger with this name is already in Tally - select it instead.");
    if (info.gstin && !gstinValid(info.gstin) && !force) throw new D.DeskError("This GSTIN looks wrong (check digit / state code). Correct it, or tick 'Create anyway'.");
    const nf = D.newGstFormat(this.ctx);
    const { text, result } = await this.tally().importData("All Masters", V.ledgerXml(info, nf));
    const ok = result.created >= 1 && !result.errors;
    const bill = billId ? this.find(billId) : null;
    await this.log([{ bill_id: billId, bill_no: bill?.bill_no, action: `Create ledger ${info.name}`, ok, message: result.messages.join("; "), response: text }]);
    if (!ok) throw new D.DeskError("Tally did not create the ledger: " + (result.messages.join("; ") || text.slice(0, 300)));
    const row = {
      name: info.name,
      aliases: [],
      parent: info.parent ?? "",
      gstin: String(info.gstin ?? "").toUpperCase(),
      reg_type: info.gstin ? "Regular" : "Unregistered/Consumer",
      state: info.state || stateFromGstin(info.gstin),
      pincode: info.pincode ?? "",
      address: String(info.address ?? "")
        .split("\n")
        .filter((a) => a.trim()),
      mailing_name: info.name,
      mobile: info.mobile ?? "",
      billwise: info.billwise !== false,
      gst_duty_head: "",
      tax_rate: 0,
      new_gst_format: nf,
    };
    await this.api.post("/api/sg-desk/doc", { op: "master", type: "ledger", row });
    this.added.ledgers.push(row);
    this.rebuild();
    if (billId) await this.setLedger(billId, info.name);
  }

  // A new stock item in Tally (from a bill, or the stock rule's items)
  async createStockItem(info: any, billId: string | null = null) {
    if (!info.name?.trim()) throw new D.DeskError("Item name is required.");
    info.name = info.name.trim();
    if (this.ctx.items.has(info.name)) throw new D.DeskError("This stock item is already in Tally - select it instead.");
    const { text, result } = await this.tally().importData("All Masters", V.itemXml(info));
    const ok = result.created >= 1 && !result.errors;
    await this.log([{ bill_id: billId, action: `Create item ${info.name}`, ok, message: result.messages.join("; "), response: text }]);
    if (!ok) throw new D.DeskError("Tally did not create the item: " + (result.messages.join("; ") || text.slice(0, 300)));
    const row = { name: info.name, aliases: [], parent: info.parent ?? "", unit: info.unit || "Nos", hsn: info.hsn ?? "", gst_rate: Number(info.gst_rate) || 0 };
    await this.api.post("/api/sg-desk/doc", { op: "master", type: "item", row });
    this.added.items.push(row);
    this.rebuild();
  }

  async createItem(info: any, billId: string, index: number) {
    await this.createStockItem(info, billId);
    await this.setItem(billId, index, info.name);
  }

  // The units read from Tally (for the stock rule's new items)
  unitNames(): string[] {
    return [...new Set((this.ctx.masters?.units ?? []).map((u: any) => String(u.name ?? u)).filter(Boolean))].sort();
  }

  // ── entering in Tally ───────────────────────────────────────────────────

  private async send(bill: Bill, what: string, xml: string, alter = false) {
    const { text, result } = await this.tally().importData("Vouchers", xml);
    const ok = result[alter ? "altered" : "created"] >= 1 && !result.errors && !result.exceptions;
    const msg = result.messages.join("; ") || (ok ? "" : text.slice(0, 400));
    await this.log([{ bill_id: bill.id, bill_no: bill.bill_no, action: what, ok, message: msg, response: text }]);
    return { ok, result, msg };
  }

  private async hsnGate(bill: Bill) {
    const stop = this.hsnStop(await this.batch(bill.batch_id), [bill]);
    if (stop) throw new D.DeskError(stop);
  }

  // Sales voucher, then (cash memo) the cash Receipt. A retry sends only the
  // part not yet in Tally. The bill is held for this person while it goes.
  async postBill(billId: string, forceDuplicate = false) {
    const cur = this.find(billId);
    if (!cur) throw new D.DeskError("Bill not found.");
    if (cur.posted) return;
    if (!cur.checked) throw new D.DeskError("This bill is not marked as checked.");
    const v = this.view(cur);
    if (v.plan.errors.length) throw new D.DeskError(v.plan.errors.join("\n"));
    await this.hsnGate(cur);
    const [claimed] = await this.patch(cur.batch_id, [{ op: "claim", id: billId }]);
    const b = structuredClone(claimed);
    try {
      if (b.reentry) return b.reentry.mode === "create" ? await this.recreate(b) : await this.reenter(b);
      const p = D.view(this.ctx, b).plan;
      const pr = b.post_result ?? {};
      if (v.duplicate && !forceDuplicate && !pr.sales?.ok) throw new D.DeskError(`Voucher no. ${b.bill_no} is already in Tally (${p.voucher_type}) - not entered again.`);
      pr.voucher_type = p.voucher_type;
      pr.voucher_number = p.number;
      const at = Date.now();
      if (!pr.sales?.ok) {
        const r = await this.send(b, `Sales ${p.voucher_type} ${p.number}`, V.salesXml(b, p, this.ctx.ledgers, this.settings.seller));
        pr.sales = { ok: r.ok, vch_id: r.result.last_vch_id, message: r.msg, at, by: this.me.name };
        if (!r.ok) {
          b.post_result = pr;
          throw new D.DeskError(`Tally did not accept the sales voucher: ${r.msg}`);
        }
      }
      if (p.receipt && !pr.receipt?.ok) {
        const rr = await this.send(b, `Receipt ${p.receipt.voucher_type} for ${p.number}`, V.receiptXml(p.receipt));
        pr.receipt = { ok: rr.ok, vch_id: rr.result.last_vch_id, message: rr.msg, at, by: this.me.name };
        if (!rr.ok) {
          b.post_result = pr;
          throw new D.DeskError(`Sales voucher entered, but Tally did not accept the receipt: ${rr.msg}. Fix it and press Enter in Tally again (only the receipt will be sent).`);
        }
      }
      b.post_result = pr;
      b.posted = true;
    } finally {
      b.posting = null;
      await this.saveBills(b.batch_id, [b]);
    }
  }

  async postAll(batchId: string, progress: (m: string) => void, stop: () => boolean) {
    const batch = await this.batch(batchId, true);
    const todo = batch.bills.filter((b) => b.checked && !b.posted);
    if (!todo.length) throw new D.DeskError("No checked bill is waiting. Mark bills as checked first.");
    const stopped = this.hsnStop(batch, batch.bills.filter((b) => b.checked && !b.posted));
    if (stopped) throw new D.DeskError(stopped);
    const out: [boolean, string][] = [];
    for (const [n, b] of todo.entries()) {
      if (stop()) break;
      const label = `${b.bill_no || "(no number)"} - ${b.party?.name ?? ""} - ${b.total}`;
      progress(`Entering ${n + 1} of ${todo.length}: ${label}`);
      try {
        await this.postBill(b.id);
        const r = this.find(b.id)?.post_result ?? {};
        out.push([true, label + (r.receipt?.ok ? " (+ receipt)" : "")]);
      } catch (e) {
        out.push([false, `${label}: ${errText(e)}`]);
        if (/isn't answering|didn't answer|extension/i.test(errText(e))) break;
      }
    }
    return out;
  }

  // All checked bills of a file as one Tally import file
  async batchXml(batchId: string): Promise<Blob> {
    const batch = await this.batch(batchId, true);
    const stopped = this.hsnStop(batch, batch.bills.filter((b) => b.checked && !b.posted));
    if (stopped) throw new D.DeskError(stopped);
    const parts: string[] = [];
    for (const b of batch.bills) {
      if (!b.checked || b.posted || b.reentry) continue;
      const p = this.view(b).plan;
      if (p.errors.length) continue;
      parts.push(V.message(V.salesXml(b, p, this.ctx.ledgers, this.settings.seller)));
      if (p.receipt) parts.push(V.message(V.receiptXml(p.receipt)));
    }
    if (!parts.length) throw new D.DeskError("No checked bill is waiting in this file.");
    return new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + V.envelope("Vouchers", parts.join(""), this.settings.company || null)], { type: "text/xml" });
  }

  // ── a bill already in Tally needs a change, or is no longer there ───────

  async startReentry(billId: string, reason: string, mode: "alter" | "create" = "alter") {
    const b = this.must(billId);
    if (!b.posted || !b.post_result?.sales?.ok) throw new D.DeskError("Only a bill that SG Desk entered in Tally can be edited this way.");
    const why = (reason || "").trim();
    if (why.length < D.REASON_MIN) throw new D.DeskError(mode === "create" ? "Please write why this bill is entered again (a few words)." : "Please write why this bill is being edited (a few words).");
    const missing = D.missingInTally(b);
    if (mode === "create" && !missing.length) throw new D.DeskError("'Check against Tally' has not found this bill missing. Check against Tally first.");
    const pr = b.post_result;
    const p = this.view(b).plan;
    const { reentry: _r, ...before } = b;
    void _r;
    delete b.tally_check;
    b.reentry = {
      reason: why,
      by: this.me.name,
      at: Date.now(),
      mode,
      missing,
      old: {
        date: b.date,
        number: pr.voucher_number || b.bill_no,
        voucher_type: pr.voucher_type || p.voucher_type,
        party_ledger: p.party_ledger,
        total: b.total,
        receipt: !!pr.receipt?.ok,
        receipt_type: p.receipt?.voucher_type ?? "",
        receipt_amount: p.receipt?.amount ?? null,
      },
      before,
    };
    b.posted = false;
    b.checked = false;
    await this.saveBills(b.batch_id, [b]);
  }

  async cancelReentry(billId: string) {
    const b = this.must(billId);
    const re = b.reentry;
    if (!re) throw new D.DeskError("This bill is not being edited.");
    const nb: Bill = { ...structuredClone(re.before), id: b.id, batch_id: b.batch_id, posted: true, checked: re.before.checked ?? true, reentry: null };
    await this.saveBills(b.batch_id, [nb]);
  }

  private async vouchers(day: string) {
    try {
      return await this.tally().vouchersOn(day);
    } catch (e) {
      throw new D.DeskError(`Could not read Tally: ${errText(e)}`);
    }
  }

  private async findInTally(day: string, pick: (v: Voucher) => boolean) {
    const found = (await this.vouchers(day)).filter(pick);
    if (!found.length) return null;
    if (found.length > 1) throw new D.DeskError(`${found.length} vouchers in Tally fit this bill on ${dmy(day)} - not changed. Change it in Tally by hand.`);
    return found[0];
  }

  // Change the bill's own voucher in Tally (found by its GUID), and its cash
  // receipt; read back afterwards
  private async reenter(b: Bill) {
    const re = b.reentry!;
    const old = re.old;
    const p = { ...D.view(this.ctx, b).plan };
    const stamp = stampDmy();
    p.narration = `${(p.narration || "").trim()} | Edited ${stamp}: ${re.reason}`;
    const vt = old.voucher_type,
      no = String(old.number ?? "");
    const sv: { guid: string } | null = re.sales_guid ? { guid: re.sales_guid } : await this.findInTally(old.date, (v) => v.voucher_type === vt && v.number === no);
    if (!sv) {
      re.mode = "create";
      re.missing = ["sales"];
      throw new D.DeskError(
        `Voucher ${vt} No. ${no} of ${dmy(old.date)} was not found in Tally (deleted there?), so nothing was changed.\n\nThis bill is now set to 'Enter again in Tally': click the button again to enter it as a new voucher (its cash receipt too, if that is also missing), or 'Cancel this edit'.`
      );
    }
    if (!sv.guid) throw new D.DeskError(`Tally did not give the ID of voucher ${vt} No. ${no} of ${dmy(old.date)}, so it was not changed. Change it in Tally by hand, then cancel this edit.`);
    let rv: Voucher | null = null;
    if (p.receipt && old.receipt) {
      const rt = old.receipt_type || p.receipt.voucher_type,
        pl = old.party_ledger,
        amt = r2(old.receipt_amount ?? old.total);
      rv = await this.findInTally(old.date, (v) => v.voucher_type === rt && v.party === pl && Math.abs(partyAmount(v, pl) - amt) < 0.01);
      if (!rv?.guid) throw new D.DeskError(`The cash receipt of ${inr(amt)} from '${pl}' on ${dmy(old.date)} was not found in Tally, so nothing was changed. Check Tally first.`);
    }
    const why = ` - reason: ${re.reason}`;
    if (!re.sales_guid) {
      const r = await this.send(b, `Edit in Tally: Sales ${vt} ${no}${why}`, V.salesXml(b, p, this.ctx.ledgers, this.settings.seller, sv.guid), true);
      if (!r.ok) throw new D.DeskError(`Tally did not accept the change to the sales voucher: ${r.msg}. Nothing else was changed.`);
      re.sales_guid = sv.guid;
    }
    if (rv) {
      const r = { ...p.receipt, narration: `${(p.receipt.narration || "").trim()} | Edited ${stamp}: ${re.reason}` };
      const res = await this.send(b, `Edit in Tally: Receipt for ${no}${why}`, V.receiptXml(r, rv.guid), true);
      if (!res.ok) throw new D.DeskError(`Sales voucher changed, but Tally did not accept the change to the cash receipt: ${res.msg}. Change the receipt in Tally by hand.`);
    }
    let check = "";
    try {
      const back = (await this.tally().vouchersOn(b.date)).find((v) => v.guid === sv!.guid);
      if (!back) check = "could not read the voucher back from Tally";
      else if (back.number !== String(p.number) || Math.abs(partyAmount(back, p.party_ledger) - Number(b.total)) > 0.01)
        check = `Tally now shows No. ${back.number} for ${inr(partyAmount(back, p.party_ledger))}, expected No. ${p.number} for ${inr(b.total)}`;
    } catch (e) {
      check = `could not read Tally back: ${errText(e)}`;
    }
    (b.edits ??= []).push({
      reason: re.reason,
      by: re.by,
      at: re.at,
      entered_at: Date.now(),
      before_total: old.total,
      after_total: b.total,
      before_date: old.date,
      after_date: b.date,
      before_number: no,
      after_number: p.number,
      receipt_changed: !!rv,
      check: check || "ok",
    });
    b.post_result = { ...(b.post_result ?? {}), voucher_type: p.voucher_type, voucher_number: p.number };
    b.reentry = null;
    b.posted = true;
    if (check) throw new D.DeskError(`The change was sent and Tally accepted it, but the check afterwards did not agree (${check}). Open the voucher in Tally and compare it with the bill.`);
  }

  // Enter again a bill whose voucher is no longer in Tally; Tally is read
  // first so nothing that is there is entered twice
  private async recreate(b: Bill) {
    const re = b.reentry!;
    const old = re.old;
    const p = { ...D.view(this.ctx, b).plan };
    const note = ` | Entered again ${stampDmy()}: ${re.reason}`;
    p.narration = `${(p.narration || "").trim()}${note}`;
    const pr = b.post_result ?? {};
    const vt = p.voucher_type,
      no = String(p.number);
    if (!re.sales_done && (re.missing ?? ["sales"]).includes("sales")) {
      const looks = new Map<string, [string, string, string]>();
      for (const l of [
        [old.date, old.voucher_type, String(old.number ?? "")],
        [b.date, vt, no],
      ] as [string, string, string][])
        looks.set(l.join("|"), l);
      for (const [day, typ, num] of looks.values()) {
        if ((await this.vouchers(day)).some((v) => v.voucher_type === typ && v.number === num))
          throw new D.DeskError(`Voucher ${typ} No. ${num} of ${dmy(day)} IS in Tally, so it was not entered again. Press 'Check against Tally' again, then 'Cancel this edit'.`);
      }
      const r = await this.send(b, `Enter again: Sales ${vt} ${no} - reason: ${re.reason}`, V.salesXml(b, p, this.ctx.ledgers, this.settings.seller));
      if (!r.ok) throw new D.DeskError(`Tally did not accept the sales voucher: ${r.msg}`);
      pr.sales = { ok: true, vch_id: r.result.last_vch_id, message: r.msg, at: Date.now(), by: this.me.name };
      pr.voucher_type = vt;
      pr.voucher_number = p.number;
      re.sales_done = true;
      b.post_result = pr;
    }
    let made = false;
    if (p.receipt) {
      const r = { ...p.receipt };
      const rt = r.voucher_type,
        pl = p.party_ledger,
        amt = r2(r.amount ?? b.total);
      const isRcpt = (party: string, amount: number) => (v: Voucher) => v.voucher_type === rt && v.party === party && Math.abs(partyAmount(v, party) - amount) < 0.01;
      if (!(await this.vouchers(b.date)).some(isRcpt(pl, amt))) {
        const oPl = old.party_ledger || pl,
          oAmt = r2(old.receipt_amount ?? old.total);
        if ((oPl !== pl || oAmt !== amt || old.date !== b.date) && (await this.vouchers(old.date)).some(isRcpt(oPl, oAmt)))
          throw new D.DeskError(`Sales voucher entered. The cash receipt in Tally is still the old one (${inr(oAmt)} from '${oPl}' on ${dmy(old.date)}): change it in Tally by hand to ${inr(amt)}.`);
        r.narration = `${(r.narration || "").trim()}${note}`;
        const res = await this.send(b, `Enter again: Receipt for ${no} - reason: ${re.reason}`, V.receiptXml(r));
        if (!res.ok) throw new D.DeskError(`Sales voucher entered, but Tally did not accept the cash receipt: ${res.msg}. Fix it and press the button again (only the receipt will be sent).`);
        pr.receipt = { ok: true, vch_id: res.result.last_vch_id, message: res.msg, at: Date.now(), by: this.me.name };
        made = true;
      }
    }
    (b.edits ??= []).push({
      mode: "create",
      reason: re.reason,
      by: re.by,
      at: re.at,
      entered_at: Date.now(),
      before_total: old.total,
      after_total: b.total,
      before_date: old.date,
      after_date: b.date,
      before_number: old.number,
      after_number: p.number,
      sales_made: true,
      receipt_made: made,
      check: "ok",
    });
    b.post_result = pr;
    b.reentry = null;
    b.tally_check = { at: Date.now(), missing: [] };
    b.posted = true;
  }

  // Bills shown as entered: are their vouchers still in Tally? One read of
  // Tally for the month's period
  async checkAgainstTally(month: string, progress: (m: string) => void) {
    const ids = D.batchesOfMonth(this.index, month);
    const batches = await Promise.all(ids.map((s) => this.batch(s.id, true)));
    const bills = batches.flatMap((bt) => bt.bills.filter((b) => b.posted && b.post_result?.sales?.ok && b.date));
    if (!bills.length) return { checked: 0, missing: [] as any[], message: "No bill of this month is entered in Tally yet." };
    const from = bills.map((b) => b.date).sort()[0],
      to = bills.map((b) => b.date).sort().pop()!;
    progress(`Reading Tally ${dmy(from)} to ${dmy(to)}...`);
    let vs: Voucher[];
    try {
      vs = await this.tally().vouchersBetween(from, to);
    } catch (e) {
      throw new D.DeskError(`Could not read Tally: ${errText(e)}`);
    }
    const used = new Set<number>();
    const take = (pick: (v: Voucher) => boolean) => {
      for (let i = 0; i < vs.length; i++)
        if (!used.has(i) && pick(vs[i])) {
          used.add(i);
          return true;
        }
      return false;
    };
    const out: any[] = [];
    const save = new Map<string, Bill[]>();
    for (const b of [...bills].sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : p.seq - q.seq))) {
      const pr = b.post_result!;
      const p = this.view(b).plan;
      const miss: string[] = [];
      const vt = pr.voucher_type || p.voucher_type,
        no = String(pr.voucher_number || b.bill_no || "");
      if (!take((v) => v.voucher_type === vt && v.number === no)) miss.push("sales");
      if (pr.receipt?.ok && p.receipt) {
        const rt = p.receipt.voucher_type,
          pl = p.party_ledger,
          amt = r2(p.receipt.amount ?? b.total);
        if (!take((v) => v.voucher_type === rt && v.party === pl && v.date === b.date && Math.abs(partyAmount(v, pl) - amt) < 0.01)) miss.push("receipt");
      }
      const nb = { ...structuredClone(b), tally_check: { at: Date.now(), missing: miss } };
      save.set(b.batch_id, [...(save.get(b.batch_id) ?? []), nb]);
      if (miss.length) out.push({ id: b.id, bill_no: b.bill_no, party: b.party?.name, total: b.total, date: b.date, missing: miss });
    }
    for (const [id, list] of save) await this.saveBills(id, list);
    const message = !out.length
      ? `${bills.length} bill(s) shown as entered were looked for in Tally: all found.`
      : `${bills.length} bill(s) looked for in Tally: ${out.length} NOT found (deleted in Tally?). They now show 'Not found in Tally' - open one and click 'Enter again in Tally' (a reason is asked).`;
    return { checked: bills.length, missing: out, message };
  }

  // ── bits the screens need ───────────────────────────────────────────────

  ledgerNames(kind: "all" | "party" | "sales" | "tax" | "cash" = "all"): string[] {
    const t = this.ctx.tree;
    return [...this.ctx.ledgers.keys()]
      .filter((n) => kind === "all" || (kind === "party" && (t.isDebtor(n) || t.isCash(n) || t.isBank(n))) || (kind === "sales" && t.isSales(n)) || (kind === "tax" && t.isTax(n)) || (kind === "cash" && t.isCash(n)))
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  itemNames() {
    return [...this.ctx.items.keys()].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  groupNames() {
    return (this.ctx.masters?.groups ?? []).map((g) => g.name).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
  hsnList() {
    return D.hsnList(this.ctx);
  }
  suggestedHsnRows(bill: Bill) {
    return D.suggestedHsnRows(this.ctx, bill);
  }
  // finalise again (e.g. a fresh memo typed by hand)
  refinal(bill: Bill) {
    return finalise(structuredClone(bill));
  }
}

function partyAmount(v: Voucher, party: string) {
  return r2(v.ledgers.filter((l) => l.ledger === party).reduce((a, l) => a + Math.abs(l.amount), 0));
}

export { errText };

// The extension refused this page: it is older than this window needs, or it
// was downloaded from another address of the app (e.g. with/without www)
function extensionTooOld(version: string | null) {
  return `The MV Company Tally extension on this computer (version ${version ?? "unknown"}) does not accept requests from this desk window. Download the latest extension (${sgExtensionVersionNeeded()} or later) from this same address of the app (the desk's Tally & Pattern tab, or the Tally extension card), unzip it over the old folder, press Reload on chrome://extensions, then reload this window and try again.`;
}
