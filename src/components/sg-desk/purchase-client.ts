/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

// SG's purchase bills in the browser (docs/SG_DESK.md "Purchase bills"): the
// suppliers' scanned bills read by Claude (copy prompt, paste reply),
// checked, matched with the GSTR-2B MVC keeps in Compliance, entered in Tally
// as purchase vouchers; and the GSTR-2B vs Tally reconciliation with its
// running record. Tally through the same extension as the sales.
import axios from "axios";
import { DeskError } from "@/lib/sg-desk/desk";
import * as P from "@/lib/sg-desk/purchase";
import { readSheets } from "@/lib/sg-desk/excel";
import { stateFromGstin } from "@/lib/sg-desk/matcher";
import { addDays, dmy, todayIso } from "@/lib/sg-desk/util";
import * as V from "@/lib/sg-desk/voucher";
import type { SgDesk } from "./desk-client";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const errText = (e: unknown) =>
  axios.isAxiosError(e) ? (typeof e.response?.data?.error === "string" ? e.response.data.error : e.message) : e instanceof Error ? e.message : String(e);

export interface Saved2B {
  month: string;
  source: string;
  at: number;
  docs: P.TwoBDoc[];
}

export interface RecoResult {
  rows: P.RecoRow[];
  cleared: P.RecoItem[];
  added: number;
  months: string[];
  from: string;
  to: string;
  read: number;
}

export class PurchaseDesk {
  index: P.PBatchSummary[] = [];
  pattern: P.PPattern = structuredClone(P.DEFAULT_PATTERN);
  patternSaved = false;
  record: P.RecoRecord = P.emptyRecord();
  batches = new Map<string, P.PBatch>();
  twoB = new Map<string, Saved2B>();
  twoBList: { gstin: string; compliance: { month: string; at: string; name: string }[]; saved: string[] } | null = null;
  lastReco: RecoResult | null = null;
  loaded = false;
  // Tally's purchases already read this session, per month: supplier GSTIN|invoice
  private inTally = new Map<string, { at: number; keys: Set<string> }>();

  constructor(readonly desk: SgDesk) {}

  private changed() {
    this.desk.changed();
  }

  get seller() {
    return this.desk.settings.seller;
  }

  async load(force = false) {
    if (this.loaded && !force) return;
    const { data } = await this.desk.api.get("/api/sg-desk/purchase");
    this.index = data.index ?? [];
    this.patternSaved = !!data.pattern;
    this.pattern = { ...structuredClone(P.DEFAULT_PATTERN), ...(data.pattern ?? {}) };
    if (!data.pattern && this.desk.masters) this.pattern = P.suggestPattern(this.desk.ctx.masters?.ledgers ?? [], this.desk.ctx.tree, this.pattern);
    // the client's stock rule (Amrapali) in a pattern that has none yet
    if (this.desk.client.stockRule && !("stock_rule" in this.pattern)) this.pattern.stock_rule = structuredClone(this.desk.client.stockRule);
    this.record = data.record ?? P.emptyRecord();
    this.loaded = true;
    this.changed();
  }

  async batch(id: string, reload = false): Promise<P.PBatch> {
    if (!reload && this.batches.has(id)) return this.batches.get(id)!;
    const { data } = await this.desk.api.get(`/api/sg-desk/purchase/batches/${id}`);
    this.batches.set(id, data.batch);
    this.changed();
    return data.batch;
  }

  private async patch(id: string, ops: any[]): Promise<P.PBill[]> {
    let res;
    try {
      res = (await this.desk.api.patch(`/api/sg-desk/purchase/batches/${id}`, { ops })).data;
    } catch (e) {
      throw new DeskError(errText(e));
    }
    const b = this.batches.get(id);
    if (b) {
      const byId = new Map(b.bills.map((x, i) => [x.id, i]));
      for (const nb of res.bills as P.PBill[]) {
        const i = byId.get(nb.id);
        if (i === undefined) b.bills.push(nb);
        else b.bills[i] = nb;
      }
      for (const o of ops) if (o.op === "remove") b.bills = b.bills.filter((x) => !o.ids.includes(x.id));
      b.info = res.info;
    }
    this.index = [...this.index.filter((x) => x.id !== id), res.summary].sort((p, q) => q.created_at - p.created_at);
    this.changed();
    return res.bills;
  }

  save(batchId: string, bills: P.PBill[]) {
    return this.patch(batchId, [{ op: "save", bills }]);
  }

  find(billId: string): P.PBill | null {
    return this.batches.get(billId.split(".")[0])?.bills.find((b) => b.id === billId) ?? null;
  }
  private must(billId: string): P.PBill {
    const b = this.find(billId);
    if (!b) throw new DeskError("Bill not found. Reload the page.");
    return structuredClone(b);
  }

  // ── bringing in ─────────────────────────────────────────────────────────

  async uploadScan(file: File) {
    if (!/\.pdf$/i.test(file.name)) throw new DeskError("Please choose the scanned purchase bills PDF.");
    const key = await this.desk.upload(file, "pdf");
    const { data } = await this.desk.api.post("/api/sg-desk/purchase", { filename: file.name, file: key, info: { state: "uploaded" } });
    this.batches.set(data.batch.id, data.batch);
    await this.load(true);
    return data.batch.id as string;
  }

  private prepare(b: any): any {
    P.finishBill(b, this.seller.gstin, this.desk.client.short);
    const m = this.desk.ctx.masters;
    if (m) P.rematch(b, m.ledgers, this.desk.ctx.tree, this.desk.memory, m.items, false);
    if (!b.narration) b.narration = "";
    return b;
  }

  /** Bills already brought in (other scans) or seen in Tally: supplier GSTIN|invoice key -> where. */
  earlier(exceptBatch = ""): Map<string, string> {
    const out = new Map<string, string>();
    for (const s of this.index) if (s.id !== exceptBatch) for (const k of s.keys) out.set(k, `brought in from '${s.filename}'`);
    for (const [m, t] of this.inTally) for (const k of t.keys) out.set(k, `already in Tally (${m})`);
    return out;
  }

  async paste(batchId: string, text: string) {
    let bills: any[];
    try {
      bills = P.parseReply(text);
    } catch (e) {
      throw new DeskError(`Could not understand Claude's reply. Copy the WHOLE reply (it starts with [ ).\n\n${(e as Error).message}`);
    }
    // the same invoice twice in one reply (two copies Claude did not join): kept once
    const seen = new Set<string>();
    const batch = await this.batch(batchId, true);
    for (const b of batch.bills) seen.add(P.billKey(b.supplier.gstin, b.invoice_no));
    const fresh: any[] = [];
    let repeats = 0;
    for (const b of bills) {
      const k = P.billKey(b.supplier.gstin, b.invoice_no);
      if (b.invoice_no && seen.has(k)) {
        repeats++;
        continue;
      }
      seen.add(k);
      fresh.push(this.prepare(b));
    }
    if (fresh.length) await this.patch(batchId, [{ op: "add", bills: fresh }, { op: "info", info: { state: "read", found: (batch.info?.found ?? 0) + fresh.length } }]);
    return { added: fresh.length, repeats };
  }

  async addBlank(batchId: string) {
    const b = this.prepare(P.replyToBill({ pages: [1], supplier: { name: "" }, items: [], total: 0 }));
    await this.patch(batchId, [{ op: "add", bills: [b] }]);
  }

  async deleteBatch(id: string) {
    try {
      await this.desk.api.delete(`/api/sg-desk/purchase/batches/${id}`);
    } catch (e) {
      throw new DeskError(errText(e));
    }
    this.batches.delete(id);
    this.index = this.index.filter((b) => b.id !== id);
    this.changed();
  }

  async deleteBill(billId: string) {
    const b = this.must(billId);
    if (b.posted) throw new DeskError("Already entered in Tally - cannot delete.");
    await this.patch(b.batch_id, [{ op: "remove", ids: [b.id] }]);
  }

  // ── a bill on screen ────────────────────────────────────────────────────

  plan(b: P.PBill): P.PPlan {
    return P.plan(b, this.pattern, this.desk.ctx.ledgers, this.desk.ctx.items, this.seller.gstin);
  }

  duplicate(b: P.PBill): string {
    if (b.posted || !b.invoice_no) return "";
    return this.earlier(b.batch_id).get(P.billKey(b.supplier.gstin, b.invoice_no)) ?? "";
  }

  status(b: P.PBill) {
    return P.pstatus(b, this.plan(b), !!this.duplicate(b));
  }

  async update(billId: string, changes: Partial<P.PBill>) {
    const b = this.must(billId);
    if (b.posted) throw new DeskError("Already entered in Tally - cannot change.");
    const supplierChanged = changes.supplier && (changes.supplier.gstin !== b.supplier.gstin || changes.supplier.name !== b.supplier.name);
    Object.assign(b, structuredClone(changes));
    if (changes.supplier?.gstin && !changes.supplier.state) b.supplier.state = stateFromGstin(changes.supplier.gstin);
    b.checked = false;
    P.finishBill(b, this.seller.gstin, this.desk.client.short);
    const m = this.desk.ctx.masters;
    if (m && (supplierChanged || changes.items)) P.rematch(b, m.ledgers, this.desk.ctx.tree, this.desk.memory, m.items, true);
    // what the 2B said no longer applies to changed figures
    if (b.twob && (changes.items || changes.invoice_no || changes.supplier || changes.cgst !== undefined || changes.igst !== undefined)) b.twob = null;
    await this.save(b.batch_id, [b]);
  }

  async setLedger(billId: string, name: string) {
    if (name && !this.desk.ctx.ledgers.has(name)) throw new DeskError(`'${name}' is not a ledger in Tally. Pick a name from the list.`);
    const b = this.must(billId);
    b.match = { ledger: name, status: "manual", score: 1, candidates: b.match?.candidates ?? [] };
    b.match_manual = true;
    const keys = [...(b.supplier.gstin ? [`gstin:${b.supplier.gstin}`] : []), `name:${P.norm(b.supplier.name)}`];
    if (name) await this.desk.remember("party", Object.fromEntries(keys.map((k) => [k, name])));
    // the same supplier's other open bills of this scan
    const batch = await this.batch(b.batch_id);
    const save = [b];
    for (const o of batch.bills)
      if (o.id !== b.id && !o.posted && !o.match_manual && ((b.supplier.gstin && o.supplier.gstin === b.supplier.gstin) || P.norm(o.supplier.name) === P.norm(b.supplier.name)))
        save.push({ ...structuredClone(o), match: { ...b.match }, match_manual: true });
    await this.save(b.batch_id, save);
  }

  async setItem(billId: string, index: number, name: string) {
    if (name && !this.desk.ctx.items.has(name)) throw new DeskError(`'${name}' is not a stock item in Tally. Pick a name from the list.`);
    const b = this.must(billId);
    const im = b.item_matches ?? {};
    im[String(index)] = { item: name, status: "manual", manual: true, candidates: im[String(index)]?.candidates ?? [] };
    b.item_matches = im;
    if (name) await this.desk.remember("item", { [`name:${P.norm(b.items[index]?.name)}`]: name });
    await this.save(b.batch_id, [b]);
  }

  async check(billId: string, checked = true) {
    const b = this.must(billId);
    if (b.posted) throw new DeskError("Already entered in Tally.");
    if (checked) {
      const p = this.plan(b);
      if (p.errors.length) throw new DeskError("Cannot mark checked yet:\n- " + p.errors.join("\n- "));
      const d = this.duplicate(b);
      if (d) throw new DeskError(`This bill is ${d}. Delete it here if it is a repeat.`);
    }
    b.checked = checked;
    b.checked_by = this.desk.me.name;
    b.checked_at = checked ? Date.now() : null;
    await this.save(b.batch_id, [b]);
  }

  // ── Tally: supplier ledger / stock item ─────────────────────────────────

  async createSupplier(billId: string, info: any, force = false) {
    const b = this.must(billId);
    await this.desk.createLedger({ parent: "Sundry Creditors", billwise: true, ...info }, null, force);
    await this.setLedger(b.id, info.name.trim());
  }

  async createItem(billId: string, index: number, info: any) {
    if (!info.name?.trim()) throw new DeskError("Item name is required.");
    info.name = info.name.trim();
    if (this.desk.ctx.items.has(info.name)) throw new DeskError("This stock item is already in Tally - select it instead.");
    const { text, result } = await this.desk.tally().importData("All Masters", V.itemXml(info));
    const ok = result.created >= 1 && !result.errors;
    await this.desk.log([{ bill_id: billId, action: `Create item ${info.name} (purchase)`, ok, message: result.messages.join("; "), response: text }]);
    if (!ok) throw new DeskError("Tally did not create the item: " + (result.messages.join("; ") || text.slice(0, 300)));
    const row = { name: info.name, aliases: [], parent: info.parent ?? "", unit: info.unit || "Nos", hsn: info.hsn ?? "", gst_rate: Number(info.gst_rate) || 0 };
    await this.desk.api.post("/api/sg-desk/doc", { op: "master", type: "item", row });
    this.desk.added.items.push(row);
    this.desk.rebuild();
    await this.setItem(billId, index, info.name);
  }

  // ── the pattern ─────────────────────────────────────────────────────────

  async savePattern(p: P.PPattern) {
    await this.desk.api.post("/api/sg-desk/purchase/doc", { op: "pattern", data: p });
    this.pattern = p;
    this.patternSaved = true;
    this.changed();
  }

  purchaseTypes(withNotes = false) {
    return P.purchaseTypes(this.desk.masters?.vtypes ?? [], withNotes);
  }

  /** Learn how SG enters purchases from Tally's purchase vouchers of the last `days` days. */
  async learn(days: number, progress: (m: string) => void) {
    if (!this.desk.masters) throw new DeskError("Read everything from Tally first (Tally & Pattern).");
    const to = todayIso(),
      from = addDays(to, -days);
    const vs = await this.desk.tally().purchaseVouchers(from, to, this.purchaseTypes(true), progress);
    this.remember(vs);
    const p = P.learnPattern(vs, this.desk.masters.ledgers, this.desk.ctx.tree, this.pattern, this.purchaseTypes(false));
    await this.savePattern(p);
    return { vouchers: vs.length, learned: p.learned_from ?? 0, from, to };
  }

  private remember(vs: { date: string; reference: string; number: string; party: string; party_gstin: string }[]) {
    const now = Date.now();
    for (const v of vs) {
      const m = v.date.slice(0, 7);
      const e = this.inTally.get(m) ?? { at: now, keys: new Set<string>() };
      e.keys.add(P.billKey(v.party_gstin || this.desk.ctx.ledgers.get(v.party)?.gstin || "", v.reference || v.number));
      this.inTally.set(m, e);
    }
  }

  // ── GSTR-2B ─────────────────────────────────────────────────────────────

  /** fresh: ask Compliance now, not the two-hour cached list (the refresh button) */
  async list2B(fresh = false): Promise<NonNullable<PurchaseDesk["twoBList"]>> {
    try {
      this.twoBList = (await this.desk.api.get("/api/sg-desk/purchase/gstr2b", { params: { list: 1, ...(fresh ? { fresh: 1 } : {}) } })).data;
      // a month downloaded again in Compliance is read again too
      if (fresh) this.twoB.clear();
    } catch (e) {
      throw new DeskError(errText(e));
    }
    this.changed();
    return this.twoBList!;
  }

  async get2B(month: string, fresh = false): Promise<Saved2B> {
    if (!fresh && this.twoB.has(month)) return this.twoB.get(month)!;
    let data: Saved2B;
    try {
      data = (await this.desk.api.get("/api/sg-desk/purchase/gstr2b", { params: { month, ...(fresh ? { fresh: 1 } : {}) } })).data;
    } catch (e) {
      throw new DeskError(errText(e));
    }
    this.twoB.set(month, data);
    this.changed();
    return data;
  }

  /** The 2B Excel as the party gives it: its bills, and the month if its "Read me" sheet says it. */
  async read2BExcel(file: File) {
    const r = P.twoBFromExcel(await readSheets(await file.arrayBuffer()));
    if (!r.docs.length) throw new DeskError("No bills found in this Excel. It must be the GSTR-2B Excel from the portal (sheet 'B2B' with the heading 'GSTIN of supplier').");
    return r;
  }

  async upload2BExcel(file: File, read: ReturnType<typeof P.twoBFromExcel>, month: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new DeskError("Choose the 2B month.");
    let data: Saved2B;
    try {
      data = (await this.desk.api.post("/api/sg-desk/purchase/gstr2b", { excel: { month, gstin: read.gstin, docs: read.docs, file: file.name.slice(0, 200) } })).data;
    } catch (e) {
      throw new DeskError(errText(e));
    }
    this.twoB.set(data.month, data);
    await this.list2B().catch(() => undefined);
    return data;
  }

  async upload2B(file: File) {
    let json: any;
    try {
      json = JSON.parse(await file.text());
    } catch {
      throw new DeskError("This file is not a JSON file. Download the GSTR-2B JSON from the GST portal (Returns → GSTR-2B → Download JSON).");
    }
    let data: Saved2B;
    try {
      data = (await this.desk.api.post("/api/sg-desk/purchase/gstr2b", { json })).data;
    } catch (e) {
      throw new DeskError(errText(e));
    }
    this.twoB.set(data.month, data);
    await this.list2B().catch(() => undefined);
    return data;
  }

  /** The 2B months there are (Compliance + uploaded), newest first. */
  months2B(): string[] {
    const l = this.twoBList;
    return [...new Set([...(l?.compliance ?? []).map((c) => c.month), ...(l?.saved ?? [])])].sort().reverse();
  }

  private async docs(months: string[], progress: (m: string) => void) {
    const out: P.TwoBDoc[] = [];
    const had: string[] = [];
    for (const m of months) {
      progress(`Getting GSTR-2B of ${m}`);
      try {
        out.push(...(await this.get2B(m)).docs);
        had.push(m);
      } catch (e) {
        progress(`${m}: ${errText(e)}`);
      }
    }
    return { docs: out, months: had };
  }

  /** Before entering: each open bill of a scan looked for in the GSTR-2B months chosen. */
  async matchBatchWith2B(batchId: string, months: string[], progress: (m: string) => void = () => undefined) {
    if (!months.length) throw new DeskError("Choose the GSTR-2B month(s) to look in.");
    const { docs, months: had } = await this.docs(months, progress);
    if (!had.length) throw new DeskError("No GSTR-2B could be had for those months.");
    const batch = await this.batch(batchId, true);
    const save = batch.bills.filter((b) => !b.posted).map((b) => ({ ...structuredClone(b), twob: P.twoBStatus(b, docs, had) }));
    if (save.length) await this.save(batchId, save);
    const c = (s: string) => save.filter((b) => b.twob.status === s).length;
    return { in2b: c("in_2b"), differs: c("differs"), missing: c("not_in_2b"), months: had };
  }

  // ── entering in Tally ───────────────────────────────────────────────────

  private async tallyKeys(month: string): Promise<Set<string>> {
    const c = this.inTally.get(month);
    if (c && Date.now() - c.at < 10 * 60_000) return c.keys;
    const [y, m] = month.split("-").map(Number);
    const vs = await this.desk.tally().purchaseVouchers(`${month}-01`, new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10), this.purchaseTypes(false));
    this.inTally.set(month, { at: Date.now(), keys: new Set() });
    this.remember(vs);
    return this.inTally.get(month)!.keys;
  }

  async post(billId: string, force = false) {
    const cur = this.find(billId);
    if (!cur) throw new DeskError("Bill not found.");
    if (cur.posted) return;
    if (!cur.checked) throw new DeskError("This bill is not marked as checked.");
    const p0 = this.plan(cur);
    if (p0.errors.length) throw new DeskError(p0.errors.join("\n"));
    const k = P.billKey(cur.supplier.gstin, cur.invoice_no);
    // the supplier's invoice already in Tally (in the voucher's month or the invoice's month)?
    if (!force)
      for (const m of new Set([p0.date.slice(0, 7), cur.date.slice(0, 7)]))
        if ((await this.tallyKeys(m)).has(k)) throw new DeskError(`Invoice ${cur.invoice_no} of ${cur.supplier.name} is already in Tally (${m}) - not entered again.`);
    const [claimed] = await this.patch(cur.batch_id, [{ op: "claim", id: billId }]);
    const b = structuredClone(claimed);
    try {
      const p = this.plan(b);
      const xml = P.purchaseXml(b, p, this.desk.ctx.ledgers, this.seller);
      const { text, result } = await this.desk.tally().importData("Vouchers", xml);
      const ok = result.created >= 1 && !result.errors && !result.exceptions;
      const msg = result.messages.join("; ") || (ok ? "" : text.slice(0, 400));
      await this.desk.log([{ bill_id: b.id, bill_no: b.invoice_no, action: `Purchase ${p.voucher_type} - ${b.supplier.name} inv. ${b.invoice_no}`, ok, message: msg, response: text }]);
      b.post_result = { ok, vch_id: result.last_vch_id, message: msg, at: Date.now(), by: this.desk.me.name, voucher_type: p.voucher_type, voucher_number: p.number, date: p.date };
      if (!ok) throw new DeskError(`Tally did not accept the purchase voucher: ${msg}`);
      b.posted = true;
      for (const m of new Set([p.date.slice(0, 7)])) this.inTally.get(m)?.keys.add(k);
    } finally {
      b.posting = null;
      await this.save(b.batch_id, [b]);
    }
    // the 2B record: its "in 2B, not in Tally" line is cleared at once
    try {
      const { data } = await this.desk.api.post("/api/sg-desk/purchase/doc", { op: "entered", bill: b, how: `entered in Tally from SG Desk on ${dmy(todayIso())} (voucher date ${dmy(b.post_result!.date)})` });
      this.record = data.record;
      this.changed();
    } catch {
      /* the next check clears it from Tally anyway */
    }
  }

  async postAll(batchId: string, progress: (m: string) => void, stop: () => boolean) {
    const batch = await this.batch(batchId, true);
    const todo = batch.bills.filter((b) => b.checked && !b.posted);
    if (!todo.length) throw new DeskError("No checked bill is waiting. Mark bills as checked first.");
    const out: [boolean, string][] = [];
    for (const [n, b] of todo.entries()) {
      if (stop()) break;
      const label = `${b.supplier.name} inv. ${b.invoice_no} - ${b.total}`;
      progress(`Entering ${n + 1} of ${todo.length}: ${label}`);
      try {
        await this.post(b.id);
        out.push([true, label]);
      } catch (e) {
        out.push([false, `${label}: ${errText(e)}`]);
        if (/isn't answering|didn't answer|extension/i.test(errText(e))) break;
      }
    }
    return out;
  }

  // ── GSTR-2B vs Tally ────────────────────────────────────────────────────

  /**
   * The 2B months chosen against Tally's purchases. Tally is read from the oldest invoice date in those 2Bs (a late 2B bill
   * may be entered in its own month) to today, so a bill entered in any month is found. Saves the running record: what is
   * still open, and what was cleared since the last check.
   */
  async reconcile(months: string[], progress: (m: string) => void): Promise<RecoResult> {
    if (!this.desk.masters) throw new DeskError("Read everything from Tally first (Tally & Pattern).");
    if (!months.length) throw new DeskError("Choose the GSTR-2B month(s) to check.");
    const { docs, months: had } = await this.docs([...months].sort(), progress);
    if (!had.length) throw new DeskError("No GSTR-2B could be had for those months.");
    const first = [...docs.map((d) => d.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)), `${had[0]}-01`].sort()[0];
    const from = first < addDays(`${had[0]}-01`, -400) ? addDays(`${had[0]}-01`, -400) : first;
    const to = todayIso();
    const vs = await this.desk.tally().purchaseVouchers(from, to, this.purchaseTypes(true), progress);
    this.remember(vs);
    progress("Matching");
    const rows = vs.map((v) => P.tallyRow(v, this.desk.ctx.ledgers, this.desk.ctx.tree)).filter((r): r is P.TallyRow => !!r);
    const reco = P.reconcile(docs, rows, had);
    const base = this.record.at;
    const { record, cleared, added } = P.updateRecord(this.record, reco, { by: this.desk.me.name, months: had, from, to });
    progress("Saving the record");
    try {
      const { data } = await this.desk.api.post("/api/sg-desk/purchase/doc", { op: "record", data: record, base });
      this.record = data.record;
    } catch (e) {
      throw new DeskError(`The check was done but could not be saved: ${errText(e)}`);
    }
    this.lastReco = { rows: reco, cleared, added, months: had, from, to, read: vs.length };
    this.changed();
    return this.lastReco;
  }

  async recoExcel(): Promise<Blob> {
    if (!this.lastReco) throw new DeskError("Run the check first.");
    const out = await P.recoXlsx(this.lastReco.rows, this.record, { firm: this.seller.name || this.desk.client.name, gstin: this.seller.gstin });
    return new Blob([out], { type: XLSX });
  }

  ledgerNames(kind: "creditor" | "purchase" | "tax" | "all") {
    const t = this.desk.ctx.tree;
    return [...this.desk.ctx.ledgers.keys()]
      .filter((n) => kind === "all" || (kind === "creditor" && (t.isDebtor(n) || t.isCash(n) || t.isBank(n))) || (kind === "purchase" && t.under(n, "Purchase Accounts", "Direct Expenses", "Indirect Expenses")) || (kind === "tax" && t.isTax(n)))
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }
}
