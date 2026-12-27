"use client";

import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { Copy, Loader2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readJobBooks, type BooksResult, type BooksSource, type TallyBooksFile } from "@/lib/gstr9-books";
import { changeHome, homeState, SHARED, stateName, suggestSplit, type StateSplit } from "@/lib/gstr9-states";
import type { PanGstin } from "@/lib/gstr9-pan";
import { money } from "./cells";

// One Tally company kept for several GSTINs of a firm (docs/GSTR9.md §7.5):
// which state each GST ledger is, the vouchers whose state is in doubt, and
// taking a company already read for another GSTIN of the firm.

const day = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

export function StateSplitPanel({
  source,
  file,
  own,
  codes: firm,
  doubts,
  missing,
  readOnly,
  onSave,
  onClose,
}: {
  source: BooksSource;
  file: TallyBooksFile;
  // This GSTIN's state, and all the states of the firm
  own: string;
  codes: string[];
  doubts: BooksResult["stateDoubts"];
  // GST ledgers with no state yet
  missing: string[];
  readOnly: boolean;
  onSave: (split: StateSplit) => Promise<unknown>;
  onClose: () => void;
}) {
  const saved = source.filter.kind === "states" ? source.filter : null;
  const codes = useMemo(() => [...new Set([...firm, ...(saved ? [saved.home, ...Object.values(saved.ledgers).filter((c) => c !== SHARED)] : [])])].sort(), [firm, saved]);
  const [home, setHome] = useState(() => saved?.home ?? homeState(file, codes, own));
  const suggested = useMemo(() => suggestSplit(file, codes, home, source.mapping), [file, codes, home, source.mapping]);
  const [split, setSplit] = useState<StateSplit>(saved ?? suggested);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  // Saved elsewhere (another GSTIN of the firm) or the company read again
  useEffect(() => {
    if (!saved) return;
    setSplit(saved);
    setHome(saved.home);
  }, [saved]);

  // Ledgers used in the year, with their amount (debits less credits aside)
  const used = useMemo(() => {
    const m = new Map<string, { n: number; amount: number }>();
    for (const v of file.vouchers)
      for (const [name, amt] of v.l) {
        const u = m.get(name) ?? { n: 0, amount: 0 };
        u.n++;
        u.amount += amt;
        m.set(name, u);
      }
    return m;
  }, [file]);
  const q = search.trim().toLowerCase();
  const names = [...new Set([...missing, ...Object.keys(split.ledgers)])].filter((n) => used.has(n) && (!q || n.toLowerCase().includes(q)));
  const group = new Map(file.ledgers.map((l) => [l.name, l.group]));
  const label = (c: string) => (c === SHARED ? "Used by several states" : `${c} ${stateName(c)}`);
  const changed = JSON.stringify(split) !== JSON.stringify(saved);

  const save = async (next: StateSplit) => {
    setBusy(true);
    try {
      await onSave(next);
    } catch {
      // The error is shown by the tab
    } finally {
      setBusy(false);
    }
  };
  const moveHome = (code: string) => {
    setSplit(changeHome(split, suggested, suggestSplit(file, codes, code, source.mapping)));
    setHome(code);
  };
  const give = (id: string, code: string) => {
    const vouchers = { ...(split.vouchers ?? {}) };
    if (code) vouchers[id] = code;
    else delete vouchers[id];
    setSplit({ ...split, vouchers });
  };
  // Doubts still open, and those staff already decided
  const byId = useMemo(() => new Map(file.vouchers.map((v) => [v.id, v])), [file]);
  const open = new Map(doubts.map((d) => [d.id, d]));
  const listed = [...new Set([...doubts.map((d) => d.id), ...Object.keys(split.vouchers ?? {})])].filter((id) => byId.has(id));

  return (
    <div className="space-y-3 rounded-md border border-primary/40 p-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-semibold">{source.company}: which state is each ledger?</div>
          <p className="max-w-4xl text-xs text-muted-foreground">
            One Tally company for several GSTINs. The tax ledgers of a voucher decide whose it is; without tax, its sales or purchase ledger. This GSTIN takes the vouchers of {stateName(own)} only. Suggested from the names, groups and vouchers: check it, then save. The same split goes to the firm&apos;s other GSTR-9s that split this company.
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      <div className="flex flex-wrap items-end gap-2 text-xs">
        <label>
          Ledgers with no state in their name are of
          <select value={home} disabled={readOnly} onChange={(e) => moveHome(e.target.value)} className="block h-8 w-56 rounded border border-input bg-background px-1">
            {codes.map((c) => (
              <option key={c} value={c}>
                {label(c)}
              </option>
            ))}
          </select>
        </label>
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a ledger" className="h-8 w-56" />
        {!readOnly && (
          <>
            <Button size="sm" variant="outline" onClick={() => setSplit({ ...suggested, vouchers: split.vouchers })}>
              <RotateCcw className="mr-1 h-3.5 w-3.5" /> Suggest again
            </Button>
            <Button size="sm" disabled={busy || (!changed && !!saved)} onClick={() => save(split)}>
              {busy && <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />} Save the split
            </Button>
          </>
        )}
        {!saved && <span className="font-medium text-amber-700 dark:text-amber-400">Not saved yet</span>}
      </div>
      {codes.length < 2 && <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Only one state is known: start the GSTR-9 of the firm&apos;s other GSTINs first, so that their states can be chosen here.</p>}

      <div className="max-h-96 overflow-auto rounded border">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-background">
            <tr className="border-b text-muted-foreground">
              {["Ledger", "Group", "Vouchers", "Net amount", "State"].map((h, i) => (
                <th key={h} className={`px-2 py-1 font-medium ${i === 2 || i === 3 ? "text-right" : "text-left"}`}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {names.map((n) => {
              const code = split.ledgers[n] ?? "";
              const u = used.get(n)!;
              return (
                <tr key={n} className="border-b">
                  <td className="px-2 py-0.5">{n}</td>
                  <td className="px-2 py-0.5 text-muted-foreground">{group.get(n)}</td>
                  <td className="px-2 py-0.5 text-right tabular-nums">{u.n}</td>
                  <td className="whitespace-nowrap px-2 py-0.5 text-right tabular-nums">
                    {money(Math.abs(u.amount))} {u.amount < 0 ? "Dr" : "Cr"}
                  </td>
                  <td className="px-2 py-0.5">
                    <select
                      value={code}
                      disabled={readOnly}
                      onChange={(e) => setSplit({ ...split, home, ledgers: { ...split.ledgers, [n]: e.target.value } })}
                      className={`h-7 rounded border bg-background px-1 ${code ? "border-input" : "border-amber-500"}`}
                    >
                      {!code && <option value="">Choose…</option>}
                      {[...codes, SHARED].map((c) => (
                        <option key={c} value={c}>
                          {label(c)}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <label className="block text-xs">
        <span className="font-semibold">Party ledgers that are the firm&apos;s own branches</span> (one a line). Sales to them are supplies of this GSTIN, but not turnover in the audited accounts. Parties with the firm&apos;s PAN in their GSTIN are known without being listed.
        <textarea
          key={(split.branches ?? []).join("|")}
          defaultValue={(split.branches ?? []).join("\n")}
          disabled={readOnly}
          rows={Math.max(2, split.branches?.length ?? 0)}
          onBlur={(e) => {
            const branches = [...new Set(e.target.value.split("\n").map((x) => x.trim().slice(0, 150)).filter(Boolean))].slice(0, 200);
            if (branches.join("|") !== (split.branches ?? []).join("|")) setSplit({ ...split, branches });
          }}
          className="mt-1 block w-full max-w-xl rounded border border-input bg-background px-1.5 py-1"
        />
      </label>

      {listed.length > 0 && (
        <div>
          <div className="text-xs font-semibold">Vouchers whose state is in doubt ({open.size} to decide)</div>
          <p className="text-xs text-muted-foreground">Until decided, a voucher goes with its tax ledger. Its narration or the GSTR-2B it is in tells the right GSTIN; correct the ledger in Tally too.</p>
          <div className="mt-1 max-h-80 overflow-auto rounded border">
            <table className="w-full text-xs">
              <tbody>
                {listed.map((id) => {
                  const v = byId.get(id)!;
                  const d = open.get(id);
                  const now = split.vouchers?.[id] ?? "";
                  return (
                    <tr key={id} className="border-b align-top">
                      <td className="whitespace-nowrap px-2 py-1">{day(v.d)}</td>
                      <td className="px-2 py-1">
                        {v.vt} {v.no}
                        <div>{v.party}</div>
                      </td>
                      <td className="px-2 py-1">
                        {d && <div className="text-amber-700 dark:text-amber-400">{d.why}</div>}
                        <div className="text-muted-foreground">{v.l.map(([n, a]) => `${n} ${a < 0 ? "Dr" : "Cr"} ${money(Math.abs(a))}`).join("; ")}</div>
                        {v.nar && <div>Narration: {v.nar}</div>}
                      </td>
                      <td className="px-2 py-1">
                        <select value={now} disabled={readOnly} onChange={(e) => give(id, e.target.value)} className="h-7 rounded border border-input bg-background px-1">
                          <option value="">{d?.code ? `As its tax ledger: ${stateName(d.code)}` : "By its ledgers"}</option>
                          {codes.map((c) => (
                            <option key={c} value={c}>
                              {label(c)}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// The Tally companies already read for the firm's other GSTINs: one read
// (and one mapping) serves them all
export function TakeFromFirm({ others, mine, onTake }: { others: PanGstin[]; mine: BooksSource[]; onTake: (fromJob: string, source: BooksSource) => Promise<unknown> }) {
  const [list, setList] = useState<{ gstin: string; jobId: string; source: BooksSource }[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const ids = others.map((o) => `${o.gstin}:${o.jobId}`).join(",");
  useEffect(() => {
    let gone = false;
    Promise.all(
      ids
        .split(",")
        .map((x) => x.split(":"))
        .filter(([, jobId]) => jobId && jobId !== "null")
        .map(async ([gstin, jobId]) => {
          const { data } = await axios.get(`/api/gstr9/jobs/${jobId}/books`);
          return readJobBooks(data).sources.map((source) => ({ gstin, jobId, source }));
        })
    )
      .then((x) => !gone && setList(x.flat()))
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [ids]);
  // A company here from the same read is not offered; a newer read is
  const offer = list.filter(({ source }) => {
    const m = mine.find((s) => s.company.toLowerCase() === source.company.toLowerCase());
    return !m || source.readAt > m.readAt || (!m.mapping && source.mapping);
  });
  if (!offer.length) return null;
  return (
    <div className="space-y-1 rounded-md border border-primary/40 p-3 text-xs">
      <div className="text-sm font-semibold">Already read for the firm&apos;s other GSTINs</div>
      {offer.map(({ gstin, jobId, source }) => (
        <div key={`${jobId}-${source.id}`} className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{gstin}</span>
          <span className="font-medium">{source.company}</span>
          <span className="text-muted-foreground">
            {source.vouchers} vouchers, read {new Date(source.readAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}, {source.mapping ? "mapped" : "not mapped"}
            {source.filter.kind === "states" ? ", split by state" : ""}
          </span>
          <Button
            size="sm"
            variant="outline"
            className="h-7"
            disabled={!!busy}
            onClick={async () => {
              if (mine.some((s) => s.company.toLowerCase() === source.company.toLowerCase()) && !confirm("Replace this company's read and mapping here with those of the other GSTIN?")) return;
              setBusy(source.id);
              await onTake(jobId, source).catch(() => undefined);
              setBusy(null);
            }}
          >
            {busy === source.id ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" /> : <Copy className="mr-1 h-3.5 w-3.5" />} Use it here too
          </Button>
        </div>
      ))}
    </div>
  );
}
