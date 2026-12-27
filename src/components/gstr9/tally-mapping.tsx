"use client";

import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Bot, ClipboardCopy, Download, Loader2, Save, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CLAUDE_PROMPT, claudeRequest, ledgersFromVouchers, localInOneLedger, oneLedgerForBoth, partGstLedgers, readClaudeAnswer, ROLE_KEYS, ROLE_LABELS, type BooksSource, type LedgerMap, type Mapping, type Role, type TallyBooksFile } from "@/lib/gstr9-books";
import { round2 } from "@/lib/gst-read/types";
import { cn } from "@/lib/utils";
import { money } from "./cells";
import { download } from "./tally-pull";

// What each ledger of a Tally company is for GST (docs/GSTR9.md §7.5):
// Claude proposes it from a file the app makes (download it, give it to
// Claude with the prompt, bring back Claude's mapping.json), staff check and
// change it here, and it is saved for the company (and used next year).

const RATED: Role[] = ["sales", "sales_export", "out_igst", "out_cgst", "out_sgst", "out_local", "gst_igst", "gst_cgst", "gst_sgst", "gst_local", "rcm_igst", "rcm_cgst", "rcm_sgst", "rcm_local"];

export function MappingPanel({
  source,
  file,
  job,
  readOnly,
  onSave,
}: {
  source: BooksSource;
  file: TallyBooksFile;
  job: { name: string; gstin: string; fy: string };
  readOnly: boolean;
  onSave: (mapping: Pick<Mapping, "ledgers" | "source" | "notes"> | null) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, LedgerMap>>(() => ({ ...(source.mapping?.ledgers ?? {}) }));
  const [from, setFrom] = useState<Mapping["source"]>(source.mapping?.source ?? "staff");
  const [notes, setNotes] = useState(source.mapping?.notes ?? "");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [pasted, setPasted] = useState("");
  const [show, setShow] = useState<"all" | "unmapped" | "gst">("all");
  const [search, setSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const answerInput = useRef<HTMLInputElement>(null);

  // Every ledger with its use in the year's vouchers
  const ledgers = useMemo(() => {
    const stats = new Map<string, { n: number; dr: number; cr: number }>();
    for (const v of file.vouchers)
      for (const [name, a] of v.l) {
        const s = stats.get(name.toLowerCase()) ?? { n: 0, dr: 0, cr: 0 };
        s.n++;
        if (a < 0) s.dr = round2(s.dr - a);
        else s.cr = round2(s.cr + a);
        stats.set(name.toLowerCase(), s);
      }
    return [...file.ledgers, ...ledgersFromVouchers(file)]
      .map((l) => ({ ...l, ...(stats.get(l.name.toLowerCase()) ?? { n: 0, dr: 0, cr: 0 }) }))
      .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
  }, [file]);

  const used = ledgers.filter((l) => l.n > 0);
  // Tax ledgers used on sales and purchases but mapped one way only
  const bothSides = useMemo(() => oneLedgerForBoth(file, { ledgers: draft }), [file, draft]);
  // CGST and SGST in one ledger, mapped as one of them
  const localInOne = useMemo(() => localInOneLedger(file, { ledgers: draft }), [file, draft]);
  // Scheme / discount ledgers with GST in some entries, mapped one way for all
  const partGst = useMemo(() => partGstLedgers(file, { ledgers: draft }), [file, draft]);
  const unmapped = used.filter((l) => !draft[l.name]);
  const shown = ledgers.filter((l) => {
    if (search && !l.name.toLowerCase().includes(search.toLowerCase()) && !l.group.toLowerCase().includes(search.toLowerCase())) return false;
    if (show === "unmapped") return l.n > 0 && !draft[l.name];
    if (show === "gst") return draft[l.name] && draft[l.name].role !== "ignore";
    return l.n > 0 || draft[l.name];
  });

  const set = (name: string, m: LedgerMap | null) => {
    setDraft((d) => {
      const next = { ...d };
      if (m) next[name] = m;
      else delete next[name];
      return next;
    });
    setFrom("staff");
    setDirty(true);
  };

  const downloadRequest = () => {
    download(`for-claude-${file.company.replace(/[^A-Za-z0-9]+/g, "-").slice(0, 50)}-${job.fy}.json`, JSON.stringify(claudeRequest(file, job, source.mapping), null, 1));
  };
  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(CLAUDE_PROMPT);
      toast.success("Prompt copied: paste it in Claude with the file attached");
    } catch {
      toast.error("The browser didn't allow copying");
    }
  };
  const takeAnswer = (text: string) => {
    try {
      const { mapping, warnings: w } = readClaudeAnswer(text, file, "", job.gstin);
      setDraft(mapping.ledgers);
      setFrom("claude");
      setNotes(mapping.notes ?? "");
      setWarnings(w);
      setDirty(true);
      toast.success(`Claude's mapping of ${Object.keys(mapping.ledgers).length} ledgers is in: check it below, then save`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read Claude's answer");
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave({ ledgers: draft, source: from, notes: notes || undefined });
      setDirty(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      {!readOnly && (
        <div className="grid gap-3 rounded-md border bg-violet-50/50 p-3 text-xs dark:bg-violet-950/20 md:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-center gap-1 text-sm font-semibold">
              <Bot className="h-4 w-4" /> Ask Claude to map the ledgers
            </div>
            <ol className="list-decimal space-y-1 pl-4 text-muted-foreground">
              <li>Download the file for Claude (the ledgers with their groups, totals and example vouchers).</li>
              <li>Open Claude (claude.ai), attach the file and paste the prompt.</li>
              <li>Claude answers with a mapping.json: upload it here (or paste Claude&apos;s answer), check the roles below, and save.</li>
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={downloadRequest}>
                <Download className="mr-1 h-3.5 w-3.5" /> File for Claude
              </Button>
              <Button size="sm" variant="outline" onClick={copyPrompt}>
                <ClipboardCopy className="mr-1 h-3.5 w-3.5" /> Copy the prompt
              </Button>
              <Button size="sm" onClick={() => answerInput.current?.click()}>
                <Upload className="mr-1 h-3.5 w-3.5" /> Claude&apos;s mapping.json
              </Button>
              <input
                ref={answerInput}
                type="file"
                accept=".json,.txt"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) takeAnswer(await f.text());
                }}
              />
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-sm font-semibold">Or paste Claude&apos;s answer</div>
            <Textarea value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder='{"format":"mvc-gstr9-mapping", …}' className="h-20 font-mono text-[11px]" />
            <Button size="sm" variant="outline" disabled={!pasted.trim()} onClick={() => takeAnswer(pasted)}>
              Use the pasted answer
            </Button>
          </div>
        </div>
      )}
      {warnings.length > 0 && (
        <ul className="space-y-0.5 rounded-md border border-amber-300 bg-amber-50 p-2 text-xs dark:bg-amber-950/30">
          {warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
      {bothSides.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-2 text-xs dark:bg-red-950/30">
          <b className="text-red-700 dark:text-red-400">One tax ledger for sales and purchases, mapped one way only:</b>
          {bothSides.map((b) => (
            <div key={b.ledger}>
              {b.ledger}: mapped {ROLE_LABELS[b.role]}, but credited on {b.salesCrN} sales ({money(b.salesCr)}) and debited on {b.purchaseDrN} purchases ({money(b.purchaseDr)}). As it is, the purchases&apos; tax cuts the output tax and the ITC is lost.
              {!readOnly && (
                <Button size="sm" variant="outline" className="ml-2 h-6 text-xs" onClick={() => set(b.ledger, { role: b.suggested, ...(draft[b.ledger]?.rate && { rate: draft[b.ledger].rate }) })}>
                  Make it {ROLE_LABELS[b.suggested]}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {localInOne.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-2 text-xs dark:bg-red-950/30">
          <b className="text-red-700 dark:text-red-400">CGST and SGST in one ledger, mapped as only one of them:</b>
          {localInOne.map((b) => (
            <div key={b.ledger}>
              {b.ledger}: mapped {ROLE_LABELS[b.role]}, but {b.alone} of its {b.vouchers} entries ({money(b.amount)}) have no ledger for the other half of the tax.
            </div>
          ))}
          {!readOnly && (
            <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => localInOne.forEach((b) => set(b.ledger, { ...draft[b.ledger], role: b.suggested }))}>
              Split {localInOne.length === 1 ? "it" : `all ${localInOne.length}`} into CGST and SGST
            </Button>
          )}
        </div>
      )}
      {partGst.length > 0 && (
        <div className="space-y-1 rounded-md border border-red-300 bg-red-50 p-2 text-xs dark:bg-red-950/30">
          <b className="text-red-700 dark:text-red-400">Scheme, discount and credit note ledgers mapped one way for all their entries:</b>
          {partGst.map((p) => (
            <div key={p.ledger}>
              {p.ledger}: mapped {p.role ? ROLE_LABELS[p.role] : "nothing"}, but {p.withGst} entries have GST ({money(p.withGstAmount)}) and {p.without} don&apos;t ({money(p.withoutAmount)}).
            </div>
          ))}
          {!readOnly && (
            <Button size="sm" variant="outline" className="h-6 text-xs" onClick={() => partGst.forEach((p) => set(p.ledger, { role: "sales_if_gst" }))}>
              Take {partGst.length === 1 ? "it" : `all ${partGst.length}`} entry by entry
            </Button>
          )}
        </div>
      )}
      {notes && (
        <p className="rounded-md border p-2 text-xs">
          <b>Claude&apos;s notes:</b> {notes}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border p-0.5 text-xs">
          {(
            [
              ["all", `Ledgers used (${used.length})`],
              ["unmapped", `Not mapped (${unmapped.length})`],
              ["gst", "For GST"],
            ] as const
          ).map(([k, label]) => (
            <button key={k} onClick={() => setShow(k)} className={cn("rounded px-2 py-1", show === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>
              {label}
            </button>
          ))}
        </div>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search ledger or group" className="h-8 w-56 text-xs" />
        {!readOnly && unmapped.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => (unmapped.forEach((l) => set(l.name, { role: "ignore" })), undefined)}>
            Mark the {unmapped.length} not mapped as &quot;Not for GST&quot;
          </Button>
        )}
        {!readOnly && (
          <Button size="sm" onClick={save} disabled={saving || !dirty}>
            {saving ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1 h-3.5 w-3.5" />}
            {dirty ? "Save the mapping" : "Saved"}
          </Button>
        )}
        {source.mapping && !dirty && (
          <span className="text-xs text-muted-foreground">
            Saved {new Date(source.mapping.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} by {source.mapping.by} ({source.mapping.source === "claude" ? "from Claude, checked" : "by staff"})
          </span>
        )}
      </div>

      <div className="max-h-[34rem] overflow-auto rounded-md border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 z-10 bg-background">
            <tr className="border-b text-muted-foreground">
              {["Ledger", "Group", "Tally's GST details", "Vouchers", "Debit", "Credit", "For GST", "Rate %"].map((h) => (
                <th key={h} className="px-2 py-1 text-left font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => {
              const m = draft[l.name];
              return (
                <tr key={l.name} className={cn("border-b", l.n > 0 && !m && "bg-amber-50/60 dark:bg-amber-950/20")}>
                  <td className="px-2 py-0.5 font-medium">{l.name}</td>
                  <td className="px-2 py-0.5 text-muted-foreground">{l.group}</td>
                  <td className="max-w-[14rem] truncate px-2 py-0.5 text-muted-foreground" title={l.gst ? Object.entries(l.gst).map(([k, v]) => `${k}: ${v}`).join("\n") : ""}>
                    {l.gstin ?? (l.gst ? Object.values(l.gst).join(" · ") : "")}
                  </td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{l.n}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{l.dr ? money(l.dr) : ""}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{l.cr ? money(l.cr) : ""}</td>
                  <td className="px-2 py-0.5">
                    <select
                      disabled={readOnly}
                      value={m?.role ?? ""}
                      onChange={(e) => set(l.name, e.target.value ? { role: e.target.value as Role, ...(m?.rate && RATED.includes(e.target.value as Role) && { rate: m.rate }) } : null)}
                      className="h-7 rounded border border-input bg-background px-1 text-xs"
                    >
                      <option value="">— not mapped —</option>
                      {ROLE_KEYS.map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-0.5">
                    {m && RATED.includes(m.role) && (
                      <input
                        disabled={readOnly}
                        defaultValue={m.rate ?? ""}
                        key={`${l.name}-${m.rate ?? ""}`}
                        onBlur={(e) => {
                          const n = Number(e.target.value);
                          const rate = e.target.value.trim() && Number.isFinite(n) && n > 0 ? n : undefined;
                          if (rate !== m.rate) set(l.name, { role: m.role, ...(rate && { rate }) });
                        }}
                        placeholder="any"
                        className="h-7 w-16 rounded border border-input bg-background px-1 text-right text-xs"
                      />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        Rate: only for a sales, output-tax or RCM payable ledger kept for one rate (the full GST rate: 18 for &quot;CGST 9%&quot;, 5 for &quot;RCM CGST 2.5%&quot;). An RCM journal without an expense line gets its taxable value from its RCM ledger&apos;s rate; the input tax debited in an RCM entry is taken as ITC on RCM, apart from other ITC. Leave it blank when one ledger carries every rate: each voucher&apos;s rate is then worked out from its tax. A client with one CGST (SGST, IGST) ledger for both sales and purchases: map it &quot;CGST (output and ITC)&quot;, so its credits on sales are output tax and its debits on purchases (and expenses) are ITC. One ledger with CGST and SGST together (&quot;GST 12% OUTPUT&quot;): map it &quot;CGST + SGST (one ledger)&quot;, and each entry is halved between the two. A scheme, discount or credit note ledger with GST in some entries only: map it &quot;{ROLE_LABELS.sales_if_gst}&quot;; entries with output tax are taken in the taxable value, the others are left out.
      </p>
    </div>
  );
}
