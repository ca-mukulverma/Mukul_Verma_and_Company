/* eslint-disable @typescript-eslint/no-explicit-any */
"use client";

import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Check, Plus, RotateCcw, Send, Trash2, UserPlus, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PAY_MODES } from "@/lib/sg-desk/clients";
import { gstinValid, stateFromGstin } from "@/lib/sg-desk/matcher";
import { billRates, taxableAt, transportRate } from "@/lib/sg-desk/excel";
import { gstinCheck, nameMatch } from "@/lib/sg-desk/desk";
import * as H from "@/lib/sg-desk/hsn";
import * as I from "@/lib/sg-desk/item-hsn";
import type { Batch, Bill } from "@/lib/sg-desk/types";
import { dmy, inr } from "@/lib/sg-desk/util";
import { cn } from "@/lib/utils";
import { STATUS_STYLE } from "./check-post-tab";
import { QtyInput } from "./item-hsn-dialog";
import { attempt, useDesk } from "./use-desk";

const num = (v: string) => (v.trim() === "" ? 0 : Number(v.replace(/,/g, "")) || 0);
const LINE_COLS = [
  ["name", "Particulars", "min-w-[12rem]"],
  ["hsn", "HSN", "w-24"],
  ["qty", "Qty", "w-16"],
  ["unit", "Unit", "w-14"],
  ["rate", "Rate", "w-20"],
  ["amount", "Amount", "w-24"],
  ["gst_rate", "GST %", "w-14"],
] as const;
const NUMERIC = new Set(["qty", "rate", "amount", "gst_rate", "taxable"]);

export function BillEditor({ bill, batch, onNext }: { bill: Bill; batch: Batch; onNext: (b: Bill) => void }) {
  const desk = useDesk();
  const v = desk.view(bill);
  const [code, label] = desk.status(bill);
  const p = v.plan;
  const locked = !!bill.posted;
  const [draft, setDraft] = useState(() => pick(bill));
  const [dirty, setDirty] = useState(false);
  const suggested = useMemo(() => desk.suggestedHsnRows(bill), [desk, bill]);
  const [hsnRows, setHsnRows] = useState<any[]>(() => bill.hsn_rows ?? suggested ?? []);
  const [hsnDirty, setHsnDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ledger, setLedger] = useState(bill.match?.ledger ?? "");
  const [newLedger, setNewLedger] = useState(false);
  const [reason, setReason] = useState<null | "alter" | "create">(null);
  const [pdf, setPdf] = useState("");

  useEffect(() => {
    // the bill changed on the server (a save) – show it, keeping nothing stale
    setDraft(pick(bill));
    setDirty(false);
    setHsnRows(bill.hsn_rows ?? desk.suggestedHsnRows(bill) ?? []);
    setHsnDirty(false);
    setLedger(bill.match?.ledger ?? "");
  }, [bill, desk]);

  useEffect(() => {
    if (bill.kind === "cash" && batch.file) desk.fileUrl(batch.file).then(setPdf, () => setPdf(""));
  }, [bill.kind, batch.file, desk]);

  const set = (k: string, val: any) => {
    setDraft((d: any) => ({ ...d, [k]: val }));
    setDirty(true);
  };
  const setParty = (k: string, val: string) => set("party", { ...draft.party, [k]: val });
  const setLine = (i: number, k: string, val: string) => {
    const items = draft.items.map((l: any, j: number) => (j === i ? { ...l, [k]: NUMERIC.has(k) ? num(val) : val } : l));
    set("items", items);
  };

  const run = async (fn: () => Promise<any>, done?: string) => {
    setBusy(true);
    const r = await attempt(fn, done);
    setBusy(false);
    return r;
  };
  const save = () => run(() => desk.updateBill(bill.id, draft), "Saved");
  const saveNow = (changes: Record<string, any>) => run(() => desk.updateBill(bill.id, changes));
  const markChecked = async () => {
    if (dirty) return toast.error("Save the changes first ('Save changes').");
    const ok = await run(() => desk.checkBill(bill.id, true, hsnDirty || (!bill.hsn_rows?.length && hsnRows.length) ? hsnRows : null).then(() => true));
    if (ok) onNext(desk.find(bill.id) ?? bill);
  };
  const post = async () => {
    const ok = await run(() => desk.postBill(bill.id).then(() => true));
    if (ok) toast.success(p.receipt ? `Entered in Tally (sales + ${p.receipt.voucher_type.toLowerCase()})` : "Entered in Tally");
  };

  // eslint-disable-next-line react-hooks/exhaustive-deps -- desk.ctx: new Tally data
  const ledgers = useMemo(() => desk.ledgerNames("party"), [desk, desk.ctx]);
  const transport = Number(bill.transport) || 0;
  const rates = billRates(bill);
  const trRate = transportRate(bill);
  const atRate = taxableAt(bill, trRate);
  // the ledger in the box (typed or chosen): its GSTIN and how close its name is
  const shown = desk.ctx.ledgers.has(ledger) ? ledger : bill.match?.ledger ?? "";
  const shownInfo = shown ? desk.ctx.ledgers.get(shown) : null;
  const pct = shown ? nameMatch(desk.ctx, bill.party?.name ?? "", shown) : 0;
  const gst = shownInfo ? gstinCheck(bill.party?.gstin ?? "", shownInfo.gstin ?? "") : null;
  const left = bill.kind === "cash" ? H.memoLeft({ ...bill, hsn_rows: hsnRows }) : {};
  // eslint-disable-next-line react-hooks/exhaustive-deps -- desk.ctx: new Tally data
  const hsnCodes = useMemo(() => desk.hsnList(), [desk, desk.ctx]);
  // Amrapali: how the bill was paid; what is not received stays due (a credit bill)
  const payOn = !!desk.client.payments;
  const pay: Record<string, number> = draft.payment ?? {};
  const received = Math.round(Object.entries(pay).reduce((a, [k, n]) => a + (k === "balance" ? 0 : Number(n) || 0), 0) * 100) / 100;
  const billTotal = Number(draft.total) || 0;
  const setPay = (k: string, val: string) => {
    const n = { ...pay, [k]: num(val) };
    if (!n[k]) delete n[k];
    set("payment", n);
  };
  const tickIgst = (on: boolean) => {
    if (dirty) return toast.error("Save the changes first ('Save changes'), then tick.");
    saveNow({ igst_tick: on });
  };

  return (
    <div className="space-y-3">
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center gap-2 space-y-0 pb-2">
          <CardTitle className="text-base">
            {bill.kind === "credit" ? "Credit bill" : "Cash memo"} {bill.bill_no || "(no number)"}
          </CardTitle>
          <span className={cn("rounded px-2 text-xs", STATUS_STYLE[code])}>{label}</span>
          {bill.checked_by && bill.checked && <span className="text-xs text-muted-foreground">checked by {bill.checked_by}</span>}
          {bill.posting && !bill.posted && <span className="text-xs text-amber-600">{bill.posting.by} is entering it in Tally</span>}
          {bill.ai?.confidence && bill.ai.confidence !== "high" && <Badge variant="outline">read: {bill.ai.confidence}</Badge>}
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          {(bill.ai?.unclear?.length ?? 0) > 0 && <div className="rounded bg-amber-50 p-2 text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">Not clear on the scan: {bill.ai!.unclear.join("; ")}</div>}
          <div className="grid gap-2 sm:grid-cols-3">
            <Field label="Bill no.">
              <Input disabled={locked} value={draft.bill_no} onChange={(e) => set("bill_no", e.target.value)} />
            </Field>
            <Field label="Date">
              <Input disabled={locked} type="date" value={draft.date} onChange={(e) => set("date", e.target.value)} />
            </Field>
            <Field label="Party GSTIN">
              <Input disabled={locked} value={draft.party.gstin} onChange={(e) => setParty("gstin", e.target.value.toUpperCase())} className={cn(draft.party.gstin && !gstinValid(draft.party.gstin) && "border-red-400")} />
            </Field>
            <Field label="Party name" className="sm:col-span-2">
              <Input disabled={locked} value={draft.party.name} onChange={(e) => setParty("name", e.target.value)} />
            </Field>
            <Field label="Party state">
              <Input disabled={locked} value={draft.party.state} placeholder={stateFromGstin(draft.party.gstin)} onChange={(e) => setParty("state", e.target.value)} />
            </Field>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-left text-muted-foreground">
                <tr>
                  {LINE_COLS.map(([k, l, w]) => (
                    <th key={k} className={w}>
                      {l}
                    </th>
                  ))}
                  {p.mode === "item" && <th>Tally item</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {draft.items.map((l: any, i: number) => (
                  <tr key={i}>
                    {LINE_COLS.map(([k]) => (
                      <td key={k} className="pr-1">
                        <Input disabled={locked} className={cn("h-7 px-1 text-xs", NUMERIC.has(k) && "text-right")} value={String(l[k] ?? "")} onChange={(e) => setLine(i, k, e.target.value)} />
                      </td>
                    ))}
                    {p.mode === "item" && (
                      <td className="min-w-[12rem]">
                        <ItemPick bill={bill} index={i} disabled={locked} />
                      </td>
                    )}
                    <td>
                      {!locked && (
                        <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => set("items", draft.items.filter((_: any, j: number) => j !== i))}>
                          <X className="h-3 w-3" />
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!locked && (
              <Button size="sm" variant="ghost" onClick={() => set("items", [...draft.items, { name: "", hsn: "", qty: 1, unit: "Nos", rate: 0, discount: 0, amount: 0, gst_rate: rates.at(-1) ?? 18, cgst: 0, sgst: 0, igst: 0 }])}>
                <Plus className="mr-1 h-3 w-3" /> Line
              </Button>
            )}
          </div>

          {desk.client.gstTick && (
            <label className={cn("flex w-fit items-center gap-2 rounded border px-2 py-1", bill.igst_tick && "border-amber-500 bg-amber-50 dark:bg-amber-950/30")}>
              <Checkbox disabled={locked || busy} checked={!!bill.igst_tick} onCheckedChange={(c) => tickIgst(!!c)} />
              <span className="font-medium">IGST (outside state)</span>
              <span className="text-xs text-muted-foreground">{bill.igst_tick ? "the tax is IGST" : "not ticked: CGST + SGST (the usual)"}</span>
            </label>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            <div className="grid grid-cols-2 gap-2">
              {(["cgst", "sgst", "igst"] as const).map((k) => (
                <Field key={k} label={k.toUpperCase()}>
                  <Input disabled={locked} className="text-right" value={String(draft[k] ?? 0)} onChange={(e) => set(k, num(e.target.value))} />
                </Field>
              ))}
              <Field label="Total">
                <Input disabled={locked} className="text-right font-semibold" value={String(draft.total ?? "")} onChange={(e) => set("total", e.target.value === "" ? null : num(e.target.value))} />
              </Field>
              <div className="col-span-2 text-xs text-muted-foreground">
                Taxable {inr(bill.taxable)} · Round off {inr(bill.round_off)} · Total {inr(bill.total)}
              </div>
            </div>
            {bill.kind === "credit" && (
              <div className="space-y-2 rounded border p-2">
                <div className="font-medium">Transport (inside the Excel&apos;s taxable value)</div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    disabled={locked || busy}
                    className="w-28 text-right"
                    defaultValue={transport || ""}
                    placeholder="Amount"
                    onBlur={(e) => num(e.target.value) !== transport && saveNow({ transport: num(e.target.value) })}
                  />
                  taken out of the value at GST
                  <select disabled={locked || busy || !rates.length} className="rounded border bg-background px-1 py-1" value={trRate} onChange={(e) => saveNow({ transport_rate: Number(e.target.value) })}>
                    {rates.map((r) => (
                      <option key={r} value={r}>
                        {r}%
                      </option>
                    ))}
                  </select>
                </div>
                {transport > 0 && (
                  <table className="w-full text-xs">
                    <tbody>
                      <tr>
                        <td>Taxable value at GST {trRate}% (Excel)</td>
                        <td className="text-right">{inr(atRate)}</td>
                      </tr>
                      <tr>
                        <td>less Transport</td>
                        <td className="text-right">− {inr(transport)}</td>
                      </tr>
                      <tr className={cn("border-t font-medium", transport > atRate + 0.005 && "text-red-600")}>
                        <td>Goods sales at GST {trRate}%</td>
                        <td className="text-right">{inr(atRate - transport)}</td>
                      </tr>
                      <tr className="text-muted-foreground">
                        <td>Bill value (unchanged, as in the Excel)</td>
                        <td className="text-right">{inr(bill.total)}</td>
                      </tr>
                    </tbody>
                  </table>
                )}
              </div>
            )}
          </div>

          {desk.client.hsnByItem && <BillQty bill={bill} dirty={dirty} />}

          {bill.kind === "cash" && !desk.client.hsnByItem && (
            <div className="space-y-1 rounded border p-2">
              <div className="flex items-center gap-2 font-medium">
                HSN for the GST return
                {!bill.hsn_rows?.length && hsnRows.length > 0 && <Badge variant="outline">suggested – saved when you mark checked</Badge>}
              </div>
              <datalist id="sg-hsn">
                {hsnCodes.map((h) => (
                  <option key={`${h.hsn}|${h.uqc}|${h.rate}`} value={h.hsn}>
                    {h.desc} {h.uqc} {h.rate}%
                  </option>
                ))}
              </datalist>
              <table className="w-full text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="w-24">HSN</th>
                    <th>Description</th>
                    <th className="w-16">UQC</th>
                    <th className="w-16">Qty</th>
                    <th className="w-14">GST %</th>
                    <th className="w-24">Value</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {hsnRows.map((r, i) => (
                    <tr key={i}>
                      {(["hsn", "desc", "uqc", "qty", "rate", "taxable"] as const).map((k) => (
                        <td key={k} className="pr-1">
                          <Input
                            disabled={locked}
                            list={k === "hsn" ? "sg-hsn" : undefined}
                            className={cn("h-7 px-1 text-xs", NUMERIC.has(k) && "text-right")}
                            value={String(r[k] ?? "")}
                            onChange={(e) => {
                              const val = NUMERIC.has(k) ? num(e.target.value) : e.target.value;
                              const row = { ...r, [k]: val };
                              if (k === "hsn") {
                                const h = hsnCodes.find((x) => x.hsn === val && Math.abs(x.rate - Number(r.rate)) < 0.01) ?? hsnCodes.find((x) => x.hsn === val);
                                if (h) Object.assign(row, { desc: row.desc || h.desc, uqc: row.uqc || h.uqc });
                              }
                              setHsnRows(hsnRows.map((x, j) => (j === i ? row : x)));
                              setHsnDirty(true);
                            }}
                          />
                        </td>
                      ))}
                      <td>
                        {!locked && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => {
                              setHsnRows(hsnRows.filter((_, j) => j !== i));
                              setHsnDirty(true);
                            }}
                          >
                            <X className="h-3 w-3" />
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {!locked && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const [rk, amt] = Object.entries(left)[0] ?? ["18", 0];
                      setHsnRows([...hsnRows, { hsn: "", desc: "", uqc: "", qty: 0, rate: Number(rk), taxable: Math.max(0, amt) }]);
                      setHsnDirty(true);
                    }}
                  >
                    <Plus className="mr-1 h-3 w-3" /> HSN row
                  </Button>
                )}
                {hsnDirty && !locked && (
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => saveNow({ hsn_rows: hsnRows })}>
                    Save HSN rows
                  </Button>
                )}
                {Object.entries(left).map(([rk, amt]) => (
                  <span key={rk} className="text-amber-600">
                    GST {rk}%: {amt > 0 ? `${inr(amt)} still without HSN` : `${inr(-amt)} more than the memo`}
                  </span>
                ))}
              </div>
            </div>
          )}

          {payOn && (
            <div className="space-y-2 rounded border p-2">
              <div className="flex flex-wrap items-center gap-2 font-medium">
                Payment received
                <span className="text-xs font-normal text-muted-foreground">type the amount in front of each way it was paid (more than one is fine); nothing typed = credit bill</span>
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {PAY_MODES.map((m) => (
                  <Field key={m.key} label={m.label}>
                    <Input disabled={locked} className="text-right" inputMode="decimal" value={pay[m.key] ? String(pay[m.key]) : ""} placeholder="0" onChange={(e) => setPay(m.key, e.target.value)} />
                  </Field>
                ))}
              </div>
              {Object.entries(pay)
                .filter(([k, n]) => !PAY_MODES.some((m) => m.key === k) && k !== "balance" && n)
                .map(([k, n]) => (
                  <div key={k} className="flex flex-wrap items-center gap-2 text-xs text-red-600">
                    {k === "card" ? "Card" : k} {inr(n)} read from the bill:
                    {k === "card" &&
                      !locked &&
                      (["credit_card", "debit_card"] as const).map((to) => (
                        <Button key={to} size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => {
                          const nx = { ...pay, [to]: Math.round(((Number(pay[to]) || 0) + Number(n)) * 100) / 100 };
                          delete nx[k];
                          set("payment", nx);
                        }}>
                          {to === "credit_card" ? "Credit Card" : "Debit Card"}
                        </Button>
                      ))}
                    {!locked && (
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => {
                        const nx = { ...pay };
                        delete nx[k];
                        set("payment", nx);
                      }}>
                        Remove
                      </Button>
                    )}
                  </div>
                ))}
              <div className={cn("text-xs", received > billTotal + 0.005 ? "text-red-600" : "text-muted-foreground")}>
                Received {inr(received)} · {received ? (billTotal - received > 0.005 ? `Due (credit) ${inr(billTotal - received)}` : received > billTotal + 0.005 ? `${inr(received - billTotal)} more than the bill` : "Fully paid") : `Credit bill: ${inr(billTotal)} due`}
              </div>
            </div>
          )}

          <Field label="Narration (blank = the standard wording)">
            <Input disabled={locked} value={draft.narration_override ?? ""} placeholder={p.narration} onChange={(e) => set("narration_override", e.target.value)} />
          </Field>

          {!locked && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant={dirty ? "default" : "outline"} disabled={!dirty || busy} onClick={save}>
                Save changes
              </Button>
              {dirty && (
                <Button size="sm" variant="ghost" onClick={() => (setDraft(pick(bill)), setDirty(false))}>
                  <RotateCcw className="mr-1 h-3 w-3" /> Undo changes
                </Button>
              )}
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" disabled={busy || !!bill.post_result?.sales?.ok} onClick={() => confirm(`Delete this bill from ${desk.client.short} Desk? Tally is not touched.`) && run(() => desk.deleteBill(bill.id), "Deleted")}>
                <Trash2 className="mr-1 h-3 w-3" /> Delete bill
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Party ledger in Tally</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <datalist id="sg-ledgers">
            {ledgers.map((n) => (
              <option key={n} value={n} />
            ))}
          </datalist>
          <div className="flex flex-wrap items-center gap-2">
            <Input disabled={locked} list="sg-ledgers" className="max-w-md" value={ledger} onChange={(e) => setLedger(e.target.value)} placeholder="Type to search the ledgers" />
            {!locked && (
              <Button
                size="sm"
                disabled={busy || ledger === (bill.match?.ledger ?? "")}
                onClick={async () => {
                  const n = await run(() => desk.setLedger(bill.id, ledger));
                  if (n !== undefined) toast.success(n ? `Ledger set, also on ${n} other open bill(s) of this party` : "Ledger set");
                }}
              >
                Use this ledger
              </Button>
            )}
            {!locked && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setNewLedger(true)}>
                <UserPlus className="mr-1 h-4 w-4" /> New ledger in Tally
              </Button>
            )}
            {shown && (
              <span className={cn("rounded px-2 py-0.5 text-xs font-medium", pct >= 90 ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200" : pct >= 70 ? "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200" : "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200")} title="How close the bill's party name is to this ledger's name in Tally">
                Name match {pct}%
              </span>
            )}
            {bill.match?.status && shown === bill.match.ledger && <Badge variant="outline">{matchWords(bill.match.status, bill.match.score)}</Badge>}
          </div>
          {!locked && (bill.match?.candidates?.length ?? 0) > 0 && (
            <div className="flex flex-wrap gap-1 text-xs">
              Close names:
              {bill.match!.candidates.slice(0, 6).map((c: any) => (
                <button key={c.name} className="rounded bg-muted px-2 hover:bg-muted/70" onClick={() => setLedger(c.name)}>
                  {c.name} ({nameMatch(desk.ctx, bill.party?.name ?? "", c.name)}%{c.why === "same GSTIN" ? ", same GSTIN" : ""})
                </button>
              ))}
            </div>
          )}
          {shownInfo && (
            <div className="space-y-1 rounded border p-2 text-xs">
              <div>
                <b>{shown}</b>
                {shown !== bill.match?.ledger && <span className="text-amber-600"> (not saved yet – press &apos;Use this ledger&apos;)</span>}
              </div>
              <div className="text-muted-foreground">
                Under {shownInfo.parent || "-"}
                {shownInfo.state ? ` · ${shownInfo.state}` : ""}
              </div>
              <div className="grid grid-cols-[7rem_1fr] gap-x-2">
                <span className="text-muted-foreground">Ledger GSTIN</span>
                <span className="font-mono">{shownInfo.gstin || "–"}</span>
                <span className="text-muted-foreground">Bill GSTIN</span>
                <span className="font-mono">{bill.party?.gstin || "–"}</span>
              </div>
              {gst && (
                <div
                  className={cn(
                    "font-medium",
                    gst.code === "same" ? "text-emerald-700 dark:text-emerald-300" : gst.code === "differs" ? "text-red-600" : gst.code === "none" ? "text-muted-foreground" : "text-amber-600"
                  )}
                >
                  {gst.code === "same" ? "✓ " : gst.code === "differs" ? "✗ " : ""}
                  {gst.text}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            Entry in Tally: {p.voucher_type || "-"} No. {p.number} {p.date ? `of ${dmy(p.date)}` : ""}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {v.duplicate && !bill.posted && <div className="text-red-600">Voucher no. {bill.bill_no} is already in Tally – it will not be entered again.</div>}
          {p.errors.map((e, i) => (
            <div key={i} className="text-red-600">
              • {e}
            </div>
          ))}
          <PlanTable lines={p.lines} />
          {p.receipt && (
            <>
              <div className="pt-1 font-medium">
                + {p.receipt.voucher_type} ({payOn ? "payment" : "cash"} received {inr(p.receipt.amount)}) of {dmy(p.receipt.date)}
              </div>
              <PlanTable lines={p.receipt.lines} />
            </>
          )}
          <div className="text-xs text-muted-foreground">Narration: {p.narration || "-"}</div>
          {p.notes.map((n, i) => (
            <div key={i} className="text-xs text-muted-foreground">
              {n}
            </div>
          ))}
          {bill.post_result?.sales?.message && !bill.post_result.sales.ok && <div className="text-red-600">Tally said: {bill.post_result.sales.message}</div>}
          {bill.post_result?.receipt?.message && !bill.post_result.receipt.ok && <div className="text-red-600">Tally said (receipt): {bill.post_result.receipt.message}</div>}
          {bill.reentry && (
            <div className="rounded border border-amber-400 p-2 text-amber-800 dark:text-amber-200">
              {bill.reentry.mode === "create" ? "To enter again in Tally" : "Being edited to enter again in Tally"} – reason: {bill.reentry.reason} ({bill.reentry.by})
            </div>
          )}
          {(bill.edits ?? []).map((e, i) => (
            <div key={i} className="text-xs text-muted-foreground">
              {e.mode === "create" ? "Entered again" : "Edited"} {new Date(e.entered_at).toLocaleDateString("en-IN")} by {e.by}: {e.reason} ({inr(e.before_total)} → {inr(e.after_total)})
              {e.check && e.check !== "ok" ? ` – check: ${e.check}` : ""}
            </div>
          ))}
          {bill.posted && bill.post_result?.sales?.ok && (
            <div className="text-xs text-muted-foreground">
              Entered by {bill.post_result.sales.by} on {new Date(bill.post_result.sales.at).toLocaleString("en-IN")}
              {bill.post_result.receipt?.ok ? " (with receipt)" : ""}
            </div>
          )}

          <div className="flex flex-wrap gap-2 pt-2">
            {!bill.posted && !bill.checked && (
              <Button size="sm" disabled={busy || p.errors.length > 0} onClick={markChecked}>
                <Check className="mr-1 h-4 w-4" /> Mark as checked &amp; next
              </Button>
            )}
            {!bill.posted && bill.checked && (
              <>
                <Button size="sm" disabled={busy} onClick={post}>
                  <Send className="mr-1 h-4 w-4" />
                  {bill.reentry ? (bill.reentry.mode === "create" ? "Enter again in Tally" : "Change it in Tally") : "Enter in Tally"}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => desk.checkBill(bill.id, false))}>
                  Not checked
                </Button>
              </>
            )}
            {bill.posted && bill.post_result?.sales?.ok && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setReason("alter")}>
                Edit &amp; enter again
              </Button>
            )}
            {bill.posted && (bill.tally_check?.missing?.length ?? 0) > 0 && (
              <Button size="sm" disabled={busy} onClick={() => setReason("create")}>
                Enter again in Tally
              </Button>
            )}
            {bill.reentry && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => desk.cancelReentry(bill.id), "Edit cancelled – the bill is as it was")}>
                Cancel this edit
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      {bill.kind === "cash" && pdf && (
        <Card>
          <CardContent className="p-2">
            <iframe key={`${pdf}#${bill.source?.page ?? 1}`} title="Cash memo scan" src={`${pdf}#page=${bill.source?.page ?? bill.ai?.page ?? 1}`} className="h-[80vh] w-full rounded border" />
          </CardContent>
        </Card>
      )}

      <NewLedgerDialog open={newLedger} onOpenChange={setNewLedger} bill={bill} />
      <ReasonDialog mode={reason} onClose={() => setReason(null)} bill={bill} />
    </div>
  );
}

function pick(b: Bill) {
  return structuredClone({
    bill_no: b.bill_no ?? "",
    date: b.date ?? "",
    party: { ...{ name: "", gstin: "", address: "", state: "", pincode: "", mobile: "" }, ...((b.party ?? {}) as object) },
    items: b.items ?? [],
    cgst: b.cgst ?? 0,
    sgst: b.sgst ?? 0,
    igst: b.igst ?? 0,
    total: b.total,
    narration_override: b.narration_override ?? "",
    payment: { ...((b.payment ?? {}) as object) },
  }) as any;
}

function matchWords(status: string, score: number) {
  return (
    { remembered: "chosen before", gstin: "same GSTIN", name: "same name", fuzzy: `close name (${Math.round(score * 100)}%)`, manual: "chosen by hand", none: "no ledger found" } as Record<string, string>
  )[status] ?? status;
}

function Field({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn("block space-y-1", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function PlanTable({ lines }: { lines: { ledger: string; dr: number; cr: number }[] }) {
  if (!lines?.length) return null;
  return (
    <table className="w-full text-xs">
      <thead className="text-left text-muted-foreground">
        <tr>
          <th>Ledger</th>
          <th className="text-right">Dr</th>
          <th className="text-right">Cr</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((l, i) => (
          <tr key={i} className="border-t">
            <td className="py-0.5">{l.ledger || <span className="text-red-600">(not chosen)</span>}</td>
            <td className="text-right">{l.dr ? inr(l.dr) : ""}</td>
            <td className="text-right">{l.cr ? inr(l.cr) : ""}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ItemPick({ bill, index, disabled }: { bill: Bill; index: number; disabled: boolean }) {
  const desk = useDesk();
  const cur = bill.item_matches?.[String(index)]?.item ?? "";
  const [val, setVal] = useState(cur);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- desk.ctx: new Tally data
  const items = useMemo(() => desk.itemNames(), [desk, desk.ctx]);
  const [make, setMake] = useState(false);
  return (
    <div className="flex gap-1">
      {index === 0 && (
        <datalist id="sg-items">
          {items.map((n) => (
            <option key={n} value={n} />
          ))}
        </datalist>
      )}
      <Input disabled={disabled} list="sg-items" className="h-7 px-1 text-xs" value={val} onChange={(e) => setVal(e.target.value)} onBlur={() => val !== cur && attempt(() => desk.setItem(bill.id, index, val))} />
      {!disabled && !cur && (
        <Button size="sm" variant="ghost" className="h-7 px-1 text-xs" onClick={() => setMake(true)}>
          New
        </Button>
      )}
      <NewItemDialog open={make} onOpenChange={setMake} bill={bill} index={index} />
    </div>
  );
}

function NewLedgerDialog({ open, onOpenChange, bill }: { open: boolean; onOpenChange: (v: boolean) => void; bill: Bill }) {
  const desk = useDesk();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- desk.ctx: new Tally data
  const groups = useMemo(() => desk.groupNames(), [desk, desk.ctx]);
  const side = desk.profile?.[bill.kind] ?? {};
  const [f, setF] = useState<any>({});
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open)
      setF({
        name: bill.party?.name ?? "",
        parent: side.party_group || "Sundry Debtors",
        gstin: bill.party?.gstin ?? "",
        state: bill.party?.state || stateFromGstin(bill.party?.gstin) || desk.settings.seller.state,
        address: bill.party?.address ?? "",
        pincode: bill.party?.pincode ?? "",
        mobile: bill.party?.mobile ?? "",
        billwise: true,
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const go = async () => {
    setBusy(true);
    const ok = await attempt(() => desk.createLedger({ ...f }, bill.id, force).then(() => true), "Ledger created in Tally and set on the bill");
    setBusy(false);
    if (ok) onOpenChange(false);
  };
  const s = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New party ledger in Tally</DialogTitle>
        </DialogHeader>
        <div className="grid gap-2 text-sm">
          <Field label="Name">
            <Input value={f.name ?? ""} onChange={s("name")} />
          </Field>
          <Field label="Under (group)">
            <Input list="sg-groups" value={f.parent ?? ""} onChange={s("parent")} />
            <datalist id="sg-groups">
              {groups.map((g) => (
                <option key={g} value={g} />
              ))}
            </datalist>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="GSTIN">
              <Input value={f.gstin ?? ""} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase(), state: stateFromGstin(e.target.value) || f.state })} />
            </Field>
            <Field label="State">
              <Input value={f.state ?? ""} onChange={s("state")} />
            </Field>
            <Field label="PIN code">
              <Input value={f.pincode ?? ""} onChange={s("pincode")} />
            </Field>
            <Field label="Mobile">
              <Input value={f.mobile ?? ""} onChange={s("mobile")} />
            </Field>
          </div>
          <Field label="Address">
            <Textarea rows={2} value={f.address ?? ""} onChange={s("address")} />
          </Field>
          <label className="flex items-center gap-2">
            <Checkbox checked={f.billwise !== false} onCheckedChange={(c) => setF({ ...f, billwise: !!c })} /> Bill-wise details
          </label>
          {f.gstin && !gstinValid(f.gstin) && (
            <label className="flex items-center gap-2 text-amber-700">
              <Checkbox checked={force} onCheckedChange={(c) => setForce(!!c)} /> GSTIN looks wrong – create anyway
            </label>
          )}
        </div>
        <DialogFooter>
          <Button onClick={go} disabled={busy}>
            Create in Tally
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NewItemDialog({ open, onOpenChange, bill, index }: { open: boolean; onOpenChange: (v: boolean) => void; bill: Bill; index: number }) {
  const desk = useDesk();
  const line = bill.items[index] ?? ({} as any);
  const [f, setF] = useState<any>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setF({ name: line.name ?? "", parent: "", unit: line.unit || "Nos", hsn: line.hsn ?? "", gst_rate: line.gst_rate ?? 18 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const go = async () => {
    setBusy(true);
    const ok = await attempt(() => desk.createItem({ ...f }, bill.id, index).then(() => true), "Stock item created in Tally");
    setBusy(false);
    if (ok) onOpenChange(false);
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New stock item in Tally</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2 text-sm">
          {(
            [
              ["name", "Name"],
              ["parent", "Stock group"],
              ["unit", "Unit"],
              ["hsn", "HSN"],
              ["gst_rate", "GST %"],
            ] as const
          ).map(([k, l]) => (
            <Field key={k} label={l} className={k === "name" ? "col-span-2" : ""}>
              <Input value={String(f[k] ?? "")} onChange={(e) => setF({ ...f, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        <DialogFooter>
          <Button onClick={go} disabled={busy}>
            Create in Tally
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReasonDialog({ mode, onClose, bill }: { mode: null | "alter" | "create"; onClose: () => void; bill: Bill }) {
  const desk = useDesk();
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => setWhy(""), [mode]);
  const go = async () => {
    setBusy(true);
    const ok = await attempt(() => desk.startReentry(bill.id, why, mode!).then(() => true));
    setBusy(false);
    if (ok) {
      toast.success(mode === "create" ? "Check the bill again, mark it checked, then 'Enter again in Tally'." : "Make the changes, Save, mark checked, then 'Change it in Tally'.", { duration: 12_000 });
      onClose();
    }
  };
  return (
    <Dialog open={!!mode} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "Enter this bill again in Tally" : "Edit this bill and enter it again"}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {mode === "create"
            ? "Tally no longer has this bill's voucher. Write why it is entered again; it goes into the narration and the log."
            : `The voucher ${desk.client.short} Desk entered in Tally will be changed in place (never deleted). Write why; it goes into the narration and the log.`}
        </p>
        <Textarea rows={3} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="Reason" />
        <DialogFooter>
          <Button onClick={go} disabled={busy || why.trim().length < 5}>
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Amrapali: the bill's quantity per stock item for the HSN working; can be typed after the bill is in Tally too
function BillQty({ bill, dirty }: { bill: Bill; dirty: boolean }) {
  const desk = useDesk();
  const names = desk.ruleNames();
  const { table } = I.monthTable(desk.hsnMonths, desk.index.find((x) => x.id === bill.batch_id)?.month || String(bill.date ?? "").slice(0, 7));
  const rates = Object.entries(I.billByRate(bill)).filter(([, h]) => h.taxable);
  if (!rates.length) return null;
  return (
    <div className="space-y-2 rounded border p-2">
      <div className="font-medium">
        Quantity for the HSN working <span className="text-xs font-normal text-muted-foreground">{dirty ? "save the bill's changes first" : "saved as you leave the box; it does not go to Tally"}</span>
      </div>
      <div className="flex flex-wrap gap-3">
        {rates.map(([rate, h]) => {
          const uqc = table[rate]?.uqc || I.blankItem(rate, names).uqc;
          return (
            <Field key={rate} label={`${I.itemName(names, rate)} (${inr(h.taxable)}), ${uqc}`}>
              <QtyInput billId={bill.id} rate={rate} {...I.billQty(bill, rate, uqc)} disabled={dirty} />
            </Field>
          );
        })}
      </div>
    </div>
  );
}
