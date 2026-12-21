"use client";

import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { type StockRule, ruleRows } from "@/lib/sg-desk/clients";
import { attempt, useDesk } from "./use-desk";

// The stock rule (Amrapali, docs/AMRAPALI_DESK.md): while the client still keeps stock in Tally, every bill is
// entered item-wise with one stock item per GST rate, value only. Shown in the sales pattern (both sides) and the
// purchase pattern; the items can be created in Tally from here.
export function StockRuleEditor({ rule, onChange }: { rule: StockRule | null | undefined; onChange: (r: StockRule) => void }) {
  const desk = useDesk();
  const r: StockRule = rule ?? { enabled: false, items: {}, unit: "Nos", group: "" };
  const rows = ruleRows(r);
  const units = desk.unitNames();
  const set = (changes: Partial<StockRule>) => onChange({ ...r, ...changes });
  const setItem = (rate: string, name: string) => set({ items: { ...r.items, [rate]: name } });
  return (
    <div className="space-y-2 rounded border p-3">
      <label className="flex items-center gap-2 font-medium">
        <Checkbox checked={r.enabled} onCheckedChange={(c) => set({ enabled: !!c })} /> Stock rule: enter every bill item-wise, one stock item per GST rate (value only, no quantity)
      </label>
      {r.enabled && (
        <>
          <table className="text-xs">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th className="w-20">GST %</th>
                <th>Stock item</th>
                <th>In Tally</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(([rate, name]) => {
                const there = !!name && desk.ctx.items.has(name);
                return (
                  <tr key={rate}>
                    <td>{rate}%</td>
                    <td className="pr-2">
                      <Input className="h-7 w-48 px-1 text-xs" value={name} onChange={(e) => setItem(rate, e.target.value)} />
                    </td>
                    <td>
                      {!name ? (
                        <span className="text-muted-foreground">–</span>
                      ) : there ? (
                        <span className="text-green-600">yes</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={!desk.masters}
                          title={desk.masters ? "Create this stock item in Tally (Tally PC)" : "Read everything from Tally first"}
                          onClick={() => attempt(() => desk.createStockItem({ name, unit: r.unit || "Nos", parent: r.group || "" }), `'${name}' created in Tally`)}
                        >
                          Create in Tally
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 text-xs"
              onClick={() => {
                const rate = prompt("GST rate (e.g. 12)");
                if (rate && Number(rate) >= 0) setItem(String(Number(rate)), "");
              }}
            >
              <Plus className="mr-1 h-3 w-3" /> GST rate
            </Button>
            <label className="flex items-center gap-1">
              New items&apos; unit
              <Input list="sg-units" className="h-7 w-24 px-1 text-xs" value={r.unit} onChange={(e) => set({ unit: e.target.value })} />
            </label>
            <label className="flex items-center gap-1">
              under stock group
              <Input className="h-7 w-40 px-1 text-xs" placeholder="Primary" value={r.group} onChange={(e) => set({ group: e.target.value })} />
            </label>
            <datalist id="sg-units">
              {units.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </div>
          <p className="text-xs text-muted-foreground">
            The bill&apos;s value at each GST rate goes to that rate&apos;s stock item (and its sales / purchase ledger as below); tax, party and total stay as on the bill. Save the pattern after a change.
          </p>
        </>
      )}
    </div>
  );
}
