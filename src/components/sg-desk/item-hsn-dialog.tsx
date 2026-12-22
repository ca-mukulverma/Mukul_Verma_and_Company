"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, Download, Eraser, Plus, Save, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import * as G from "@/lib/sg-desk/gstr-hsn";
import * as I from "@/lib/sg-desk/item-hsn";
import { dmy, money, monthName } from "@/lib/sg-desk/util";
import { cn } from "@/lib/utils";
import { attempt, download, useDesk } from "./use-desk";

// "" = nothing typed, NaN = not a number
const parse = (v: string) => (v.trim() === "" ? null : Number(v.replace(/,/g, "")));

// A number box that keeps what is being typed and gives the number when left
function NumBox({ value, placeholder, disabled, className, title, onDone }: { value: number | null | undefined; placeholder?: string; disabled?: boolean; className?: string; title?: string; onDone: (n: number | null) => void }) {
  const shown = value === null || value === undefined ? "" : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const done = () => {
    const n = parse(text);
    if (n !== null && (!Number.isFinite(n) || n < 0)) {
      toast.error("Type a number, 0 or more.");
      return setText(shown);
    }
    if (n !== (value ?? null)) onDone(n);
  };
  return (
    <Input
      className={cn("h-7 px-1 text-right text-xs", className)}
      inputMode="decimal"
      title={title}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={done}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

// One bill's quantity at a rate; saved on the bill when the box is left
export function QtyInput({ billId, rate, qty, typed, disabled }: { billId: string; rate: string; qty: number | null; typed: boolean; disabled?: boolean }) {
  const desk = useDesk();
  const [busy, setBusy] = useState(false);
  return (
    <NumBox
      className="w-24"
      value={typed ? qty : null}
      placeholder={qty === null ? "Qty" : String(qty)}
      title={!typed && qty !== null ? "From the bill's lines; type to change" : undefined}
      disabled={disabled || busy}
      onDone={async (n) => {
        setBusy(true);
        await attempt(() => desk.setHsnQty(billId, rate, n));
        setBusy(false);
      }}
    />
  );
}

// Amrapali's HSN working (docs/AMRAPALI_DESK.md, "HSN by stock item"): one HSN per stock item, figures from the bills
export function ItemHsnDialog({ open, onOpenChange, month, onBill }: { open: boolean; onOpenChange: (v: boolean) => void; month: string; onBill: (b: I.ItemBill) => void }) {
  const desk = useDesk();
  const [ready, setReady] = useState(false);
  const [table, setTable] = useState<I.HsnTable>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [shown, setShown] = useState("");

  const saved = desk.hsnMonths[month];
  const start = useMemo(() => I.monthTable(desk.hsnMonths, month), [desk.hsnMonths, month]);
  useEffect(() => {
    if (!open) return;
    setTable(structuredClone(start.table));
    setDirty(false);
  }, [open, start]);
  useEffect(() => {
    if (!open || !month) return;
    let on = true;
    setReady(false);
    setShown("");
    attempt(() => desk.monthBatches(month, true)).then((x) => on && setReady(!!x));
    return () => {
      on = false;
    };
  }, [open, month, desk]);

  const w = useMemo(() => {
    if (!open || !ready) return null;
    const files = desk.index.filter((b) => b.month === month || !b.month).flatMap((b) => desk.batches.get(b.id) ?? []);
    return desk.itemHsnWorking(files, table);
    // desk.version: a bill's quantity changed
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, ready, month, table, desk, desk.version]);

  const edit = (it: I.ItemRow, change: Partial<I.ItemHsn>) => {
    setTable((t) => ({ ...t, [it.rate]: { ...it.entry, ...(t[it.rate] ?? {}), ...change } }));
    setDirty(true);
  };
  const editPart = (it: I.ItemRow, i: number, change: Partial<I.HsnPart>) => edit(it, { parts: (it.entry.parts ?? []).map((p, j) => (j === i ? { ...p, ...change } : p)) });
  const step = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    await attempt(fn, done);
    setBusy("");
  };
  const save = () => {
    // every stock item on screen, so its unit and description are saved with it
    const full = Object.fromEntries((w?.items ?? []).map((it) => [it.rate, it.entry]));
    return step("Saving", () => desk.saveItemHsn(month, { ...table, ...full }), "HSN saved for the month");
  };
  const clear = () => {
    if (!confirm(`Clear the HSN working of ${monthName(month)}?\n\nThis takes out the loaded HSN sheet, the HSNs and totals typed here, and the HSN file under Send to client.\n\nThe bills, their quantities and payments, and what is already in Tally stay as they are.`)) return;
    step("Clearing", () => desk.clearHsn(month), "HSN cleared. Type the HSNs again and Save.");
  };
  const close = (v: boolean) => {
    if (!v && dirty && !confirm("The HSNs typed are not saved. Close without saving?")) return;
    onOpenChange(v);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-6xl">
        <DialogHeader>
          <DialogTitle>HSN by stock item: {monthName(month)}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {start.saved && !dirty ? (
            <Badge>Saved{saved?.by ? ` by ${saved.by}` : ""}</Badge>
          ) : (
            <Badge variant="outline">{start.from && !dirty ? `HSNs of ${monthName(start.from)}: look and Save` : "Not saved yet"}</Badge>
          )}
          {busy && <span className="text-muted-foreground">{busy}…</span>}
          <div className="ml-auto flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="text-destructive" disabled={!!busy || !w} onClick={clear}>
              <Eraser className="mr-1 h-4 w-4" /> Clear HSN
            </Button>
            <Button size="sm" variant="outline" disabled={!!busy || dirty || !start.saved || !w?.bills} onClick={() => step("Making the Excel", async () => download(await desk.hsnSave(month), `${desk.client.short}_HSN_B2B_B2C_${month}.xlsx`))}>
              <Download className="mr-1 h-4 w-4" /> Excel
            </Button>
            <Button size="sm" disabled={!!busy || !w || (start.saved && !dirty)} onClick={save}>
              <Save className="mr-1 h-4 w-4" /> Save
            </Button>
          </div>
        </div>
        {!w ? (
          <p className="text-sm text-muted-foreground">Reading the month&apos;s bills…</p>
        ) : (
          <div className="min-w-0 space-y-3 text-sm">
            <p className="text-xs text-muted-foreground">
              Type one HSN for each stock item. Values and tax come from the {w.bills} bill(s) of the month, Excel and handwritten. Open a stock item to see its bills and type their quantities, or type one total quantity here.
            </p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[62rem] text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th>Stock item</th>
                    <th className="w-24">HSN</th>
                    <th>Description</th>
                    <th className="w-20">Unit</th>
                    <th className="w-12">Table</th>
                    <th className="text-right">Bills</th>
                    <th className="text-right">Taxable</th>
                    <th className="text-right">IGST</th>
                    <th className="text-right">CGST</th>
                    <th className="text-right">SGST</th>
                    <th className="w-24 text-right">Total qty</th>
                    <th className="w-32 text-right">Software&apos;s taxable</th>
                  </tr>
                </thead>
                <tbody>
                  {w.items.map((it) => {
                    const isOpen = shown === it.rate;
                    const off = it.diff !== null && Math.abs(it.diff) > I.SOFTWARE_TOL;
                    return (
                      <Fragment key={it.rate}>
                        {G.KINDS.map((k, n) => {
                          const s = it.side[k];
                          return (
                            <tr key={k} className={cn(n === 0 && "border-t")}>
                              {n === 0 && (
                                <>
                                  <td rowSpan={2} className="align-top">
                                    <button className="flex items-center gap-1 py-1 text-left font-medium" onClick={() => setShown(isOpen ? "" : it.rate)}>
                                      {isOpen ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                                      {it.name} ({it.rate}%)
                                    </button>
                                    {it.estimated > 0 && <div className="text-amber-600">{it.estimated} estimated split</div>}
                                  </td>
                                  <td rowSpan={2} className="pr-1 align-top">
                                    <Input aria-label={`HSN ${it.name}`} className={cn("h-7 px-1 text-xs", it.bills.length && !I.hsnValid(it.entry.hsn) && "border-amber-500")} inputMode="numeric" value={it.entry.hsn} onChange={(e) => edit(it, { hsn: e.target.value })} />
                                  </td>
                                  <td rowSpan={2} className="pr-1 align-top">
                                    <Input className="h-7 px-1 text-xs" value={it.entry.desc} onChange={(e) => edit(it, { desc: e.target.value })} />
                                  </td>
                                  <td rowSpan={2} className="pr-1 align-top">
                                    <Unit value={it.entry.uqc} onChange={(uqc) => edit(it, { uqc })} />
                                  </td>
                                </>
                              )}
                              <td>{k.toUpperCase()}</td>
                              <td className="text-right">{s.bills}</td>
                              <td className="text-right">{money(s.taxable)}</td>
                              <td className="text-right">{money(s.igst)}</td>
                              <td className="text-right">{money(s.cgst)}</td>
                              <td className="text-right">{money(s.sgst)}</td>
                              <td className="py-0.5 pl-1">
                                <NumBox
                                  value={it.entry.qty?.[k]}
                                  placeholder={String(s.billQty)}
                                  title={`Bills add up to ${s.billQty}${s.noQty ? `; ${s.noQty} bill(s) have no quantity` : ""}. Type a total to use it instead.`}
                                  disabled={!s.bills}
                                  className={cn(s.noQty > 0 && !it.entry.qty?.[k] && "border-amber-500")}
                                  onDone={(v) => edit(it, { qty: { ...it.entry.qty, [k]: v ?? undefined } })}
                                />
                              </td>
                              {n === 0 && (
                                <td rowSpan={2} className="pl-1 text-right align-top">
                                  <NumBox
                                    value={it.entry.software}
                                    placeholder={it.fromSheet && it.software !== null ? String(it.software) : "optional"}
                                    title="The billing software's taxable total, to compare with the Excel bills (it does not have the handwritten ones)"
                                    onDone={(v) => edit(it, { software: v })}
                                  />
                                  {it.diff !== null && <div className={off ? "text-red-600" : "text-emerald-600"}>{off ? `Excel bills ${it.diff > 0 ? "+" : "−"}${money(Math.abs(it.diff))}` : "matches"}</div>}
                                </td>
                              )}
                            </tr>
                          );
                        })}
                        {isOpen && (
                          <tr>
                            <td colSpan={12} className="space-y-2 bg-muted/40 p-2">
                              <Parts it={it} edit={edit} editPart={editPart} />
                              <Bills it={it} onBill={(b) => (dirty ? toast.error("Save the HSNs first.") : onBill(b))} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {w.ret.problems.length > 0 && (
              <div className="rounded border border-destructive p-2 text-destructive">
                <div className="font-medium">To correct before filing</div>
                {w.ret.problems.map((p, i) => (
                  <div key={i}>{p}</div>
                ))}
              </div>
            )}
            {w.ret.notes.length > 0 && (
              <details className="rounded border p-2 text-amber-700 dark:text-amber-300">
                <summary>{w.ret.notes.length} point(s) to look at</summary>
                {w.ret.notes.map((p, i) => (
                  <div key={i}>{p}</div>
                ))}
              </details>
            )}
            <Result w={w} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Unit({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <select className="h-7 w-full rounded border bg-background px-1" value={value} onChange={(e) => onChange(e.target.value)}>
      {G.UQC_LIST.map((u) => (
        <option key={u}>{u}</option>
      ))}
    </select>
  );
}

// Part of the stock item under other HSNs; the rest stays under the item's own
function Parts({ it, edit, editPart }: { it: I.ItemRow; edit: (it: I.ItemRow, c: Partial<I.ItemHsn>) => void; editPart: (it: I.ItemRow, i: number, c: Partial<I.HsnPart>) => void }) {
  const parts = it.entry.parts ?? [];
  return (
    <div className="space-y-1">
      {parts.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-1">
          Other HSN
          <Input className="h-7 w-24 px-1 text-xs" value={p.hsn} placeholder="HSN" onChange={(e) => editPart(it, i, { hsn: e.target.value })} />
          <Input className="h-7 w-40 px-1 text-xs" value={p.desc} placeholder="Description" onChange={(e) => editPart(it, i, { desc: e.target.value })} />
          <div className="w-20">
            <Unit value={p.uqc} onChange={(uqc) => editPart(it, i, { uqc })} />
          </div>
          {G.KINDS.map((k) => (
            <Fragment key={k}>
              {k.toUpperCase()}
              <NumBox className="w-24" placeholder="Taxable" value={p.value[k]} onDone={(v) => editPart(it, i, { value: { ...p.value, [k]: v ?? undefined } })} />
              <NumBox className="w-16" placeholder="Qty" value={p.qty[k]} onDone={(v) => editPart(it, i, { qty: { ...p.qty, [k]: v ?? undefined } })} />
            </Fragment>
          ))}
          <Button size="icon" variant="ghost" className="h-7 w-7" title="Remove" onClick={() => edit(it, { parts: parts.filter((_, j) => j !== i) })}>
            <X className="h-3 w-3" />
          </Button>
        </div>
      ))}
      <Button size="sm" variant="ghost" onClick={() => edit(it, { parts: [...parts, { hsn: "", desc: "", uqc: it.entry.uqc, value: {}, qty: {} }] })}>
        <Plus className="mr-1 h-3 w-3" /> Part of {it.name} under another HSN
      </Button>
    </div>
  );
}

function Bills({ it, onBill }: { it: I.ItemRow; onBill: (b: I.ItemBill) => void }) {
  if (!it.bills.length) return <p className="text-muted-foreground">No bill of this stock item in the month.</p>;
  return (
    <div className="max-h-72 overflow-auto">
      <table className="w-full">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th>Bill</th>
            <th>Date</th>
            <th>Party</th>
            <th>Table</th>
            <th className="text-right">Taxable</th>
            <th className="text-right">Tax</th>
            <th className="w-28 pl-2">Qty ({it.entry.uqc})</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {it.bills.map((b) => (
            <tr key={b.id} className="border-t">
              <td>
                <button className="text-primary underline" onClick={() => onBill(b)}>
                  {b.bill_no || "(no no.)"}
                </button>
              </td>
              <td>{dmy(b.date)}</td>
              <td className="max-w-[14rem] truncate">{b.party}</td>
              <td>{b.kind.toUpperCase()}</td>
              <td className="text-right">{money(b.taxable)}</td>
              <td className="text-right">{money(b.tax)}</td>
              <td className="pl-2">
                <QtyInput billId={b.id} rate={it.rate} qty={b.qty} typed={b.typed} />
              </td>
              <td className="pl-2 text-amber-600">{b.estimated ? "estimated split" : b.handwritten ? <span className="text-muted-foreground">handwritten</span> : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// The HSN working as it goes to the return, against the bills
function Result({ w }: { w: I.ItemWorking }) {
  const heads = ["taxable", "igst", "cgst", "sgst"] as const;
  return (
    <div className="overflow-x-auto">
      <div className="font-medium">HSN working (GSTR-1 Table 12)</div>
      <table className="w-full min-w-[44rem] text-xs">
        <thead className="text-left text-muted-foreground">
          <tr>
            <th>HSN</th>
            <th>Description</th>
            <th>UQC</th>
            <th className="text-right">Qty</th>
            <th className="text-right">Rate</th>
            {heads.map((h) => (
              <th key={h} className="text-right">
                {h === "taxable" ? "Taxable" : h.toUpperCase()}
              </th>
            ))}
          </tr>
        </thead>
        {G.KINDS.map((kind) => {
          const bills = w.tie.find((t) => t.kind === kind)!.bills;
          const t = G.lineTotals(w.ret[kind]);
          return (
            <tbody key={kind}>
              <tr className="border-t bg-muted/50 font-medium">
                <td colSpan={9}>{G.KIND_NAMES[kind]}</td>
              </tr>
              {w.ret[kind].map((r, i) => (
                <tr key={i} className="border-t">
                  <td>{r.hsn || "—"}</td>
                  <td>{r.desc}</td>
                  <td>{r.uqc}</td>
                  <td className="text-right">{r.qty}</td>
                  <td className="text-right">{r.rate}%</td>
                  {heads.map((h) => (
                    <td key={h} className="text-right">
                      {money(r[h])}
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="border-t font-medium">
                <td colSpan={5}>Total {kind.toUpperCase()} HSN</td>
                {heads.map((h) => (
                  <td key={h} className="text-right">
                    {money(t[h])}
                  </td>
                ))}
              </tr>
              <tr className="font-medium text-muted-foreground">
                <td colSpan={5}>{kind.toUpperCase()} bills</td>
                {heads.map((h) => (
                  <td key={h} className="text-right">
                    {money(bills[h])}
                  </td>
                ))}
              </tr>
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
