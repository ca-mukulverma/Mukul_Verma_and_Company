"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { GraduationCap, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiError } from "./types";

// Training (see docs/GST_CHAIN.md#training): Admin creates a session for a
// topic and gives it to a trainer; the trainer opens practice periods and
// runs the GSTR-1 / GSTR-2B / GSTR-3B tools on real files in front of the
// others. Practice work is separate from Compliance and nothing is sent to
// anyone; "Complete" deletes the session with all its work and files.

interface Tool { id: string; kind: "GSTR1" | "GSTR2B" | "GSTR3B"; party: string | null; gstin: string | null; quarterly: boolean; month: string; period: string; savedAt: string | null; finalisedAt: string | null }
interface Session { id: string; title: string; topic: string; notes: string | null; createdAt: string; createdBy: string | null; trainer: { id: string; name: string }; tools: Tool[] }
interface Data { isAdmin: boolean; me: string; staff: { id: string; name: string; role: string }[] | null; sessions: Session[] }

const TOPIC_LABEL: Record<string, string> = { ALL: "GSTR-1, 2B and 3B", GSTR1: "GSTR-1", GSTR2B: "GSTR-2B", GSTR3B: "GSTR-3B" };
const KIND_LABEL = { GSTR1: "GSTR-1", GSTR2B: "GSTR-2B", GSTR3B: "GSTR-3B" };
const lastMonth = () => {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
};
// The months of a quarter (Apr-Jun, Jul-Sep, Oct-Dec, Jan-Mar) holding a month
function quarterMonths(month: string) {
  const [y, m] = month.split("-").map(Number);
  const first = m <= 3 ? 1 : m <= 6 ? 4 : m <= 9 ? 7 : 10;
  return [0, 1, 2].map((i) => `${y}-${String(first + i).padStart(2, "0")}`);
}

export function useTrainingVisible(isAdmin: boolean) {
  const [visible, setVisible] = useState(isAdmin);
  useEffect(() => {
    if (isAdmin) return setVisible(true);
    axios.get("/api/training").then(({ data }) => setVisible(data.sessions.length > 0)).catch(() => setVisible(false));
  }, [isAdmin]);
  return visible;
}

export function TrainingPanel() {
  const [data, setData] = useState<Data | null>(null);
  const load = useCallback(async () => {
    try {
      const { data } = await axios.get("/api/training");
      setData(data);
    } catch (error) {
      toast.error(apiError(error, "Could not load training"));
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  if (!data) return <Loader2 className="mx-auto mt-6 h-5 w-5 animate-spin" />;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Practice on real files with the same GSTR-1, GSTR-2B and GSTR-3B tools, separate from Compliance: nothing is sent to anyone, and nothing reaches the real
        periods. When the training is over, <b>Complete</b> deletes the session with all its work and files.
      </p>
      {data.isAdmin && data.staff && <NewSession staff={data.staff} onMade={load} />}
      {!data.sessions.length && <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">No training sessions.</p>}
      {data.sessions.map((s) => (
        <SessionCard key={s.id} session={s} canRun={s.trainer.id === data.me || data.isAdmin} onChanged={load} />
      ))}
    </div>
  );
}

function NewSession({ staff, onMade }: { staff: { id: string; name: string }[]; onMade: () => void }) {
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("ALL");
  const [trainerId, setTrainerId] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const make = async () => {
    setBusy(true);
    try {
      await axios.post("/api/training", { title, topic, trainerId, notes });
      toast.success("Training session created");
      setTitle("");
      setNotes("");
      onMade();
    } catch (error) {
      toast.error(apiError(error, "Not created"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid gap-3 rounded-md border p-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="space-y-1">
        <Label className="text-xs">Session</Label>
        <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. GSTR-2B and 3B for new staff" />
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Topic</Label>
        <Select value={topic} onValueChange={setTopic}>
          <SelectTrigger><SelectValue /></SelectTrigger>
          <SelectContent>
            {Object.entries(TOPIC_LABEL).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Trainer</Label>
        <Select value={trainerId} onValueChange={setTrainerId}>
          <SelectTrigger><SelectValue placeholder="Who trains" /></SelectTrigger>
          <SelectContent>
            {staff.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label className="text-xs">Notes (optional)</Label>
        <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Who attends, what to cover" />
      </div>
      <div className="sm:col-span-2 lg:col-span-4">
        <Button onClick={make} disabled={busy || title.trim().length < 3 || !trainerId}>
          <GraduationCap className="mr-1 h-4 w-4" /> Create session
        </Button>
      </div>
    </div>
  );
}

function SessionCard({ session, canRun, onChanged }: { session: Session; canRun: boolean; onChanged: () => void }) {
  const [party, setParty] = useState("");
  const [gstin, setGstin] = useState("");
  const [month, setMonth] = useState(lastMonth());
  const [quarterly, setQuarterly] = useState(false);
  const [busy, setBusy] = useState(false);
  const kinds = (session.topic === "ALL" ? ["GSTR1", "GSTR2B", "GSTR3B"] : [session.topic]) as Tool["kind"][];
  const link = (kind: Tool["kind"], m: string) => {
    const p = new URLSearchParams({ training: session.id, kind, party: party.trim(), month: m, ...(gstin.trim() && { gstin: gstin.trim().toUpperCase() }), ...(quarterly && kind !== "GSTR2B" && { quarterly: "1" }) });
    return `/api/gst-tools/open?${p.toString()}`;
  };
  const groups = useMemo(() => {
    const m = new Map<string, Tool[]>();
    session.tools.forEach((t) => {
      const k = `${t.party ?? ""}`;
      m.set(k, [...(m.get(k) ?? []), t]);
    });
    return [...m.entries()];
  }, [session.tools]);

  const complete = async () => {
    if (!window.confirm(`Complete "${session.title}"? Its practice work and files are deleted for good.`)) return;
    setBusy(true);
    try {
      await axios.delete(`/api/training/${session.id}`);
      toast.success("Session completed and deleted");
      onChanged();
    } catch (error) {
      toast.error(apiError(error, "Not completed"));
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{session.title}</p>
          <p className="text-xs text-muted-foreground">
            {TOPIC_LABEL[session.topic]} · Trainer {session.trainer.name}
            {session.createdBy ? ` · created by ${session.createdBy}` : ""} · {new Date(session.createdAt).toLocaleDateString("en-IN")}
            {session.notes ? ` · ${session.notes}` : ""}
          </p>
        </div>
        {canRun && (
          <Button size="sm" variant="outline" onClick={complete} disabled={busy}>
            <Trash2 className="mr-1 h-4 w-4" /> Complete &amp; delete
          </Button>
        )}
      </div>

      {canRun && (
        <div className="space-y-2 rounded-md bg-muted/40 p-3">
          <p className="text-sm font-medium">Practice period</p>
          <div className="flex flex-wrap items-end gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Party</Label>
              <Input value={party} onChange={(e) => setParty(e.target.value)} placeholder="As in the files" className="w-56" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">GSTIN (optional)</Label>
              <Input value={gstin} onChange={(e) => setGstin(e.target.value)} maxLength={15} className="w-44" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{quarterly ? "A month of the quarter" : "Month"}</Label>
              <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-40" />
            </div>
            <label className="flex items-center gap-1.5 pb-2 text-sm">
              <input type="checkbox" checked={quarterly} onChange={(e) => setQuarterly(e.target.checked)} /> Quarterly (QRMP)
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            {kinds.map((k) =>
              k === "GSTR2B" ? (
                (quarterly ? quarterMonths(month) : [month]).map((m) => (
                  <Button key={k + m} size="sm" variant="outline" asChild disabled={!party.trim()}>
                    <a href={party.trim() ? link(k, m) : undefined} target="_blank" rel="noopener" onClick={() => setTimeout(onChanged, 3000)}>
                      GSTR-2B {m}
                    </a>
                  </Button>
                ))
              ) : (
                <Button key={k} size="sm" variant="outline" asChild disabled={!party.trim()}>
                  <a href={party.trim() ? link(k, month) : undefined} target="_blank" rel="noopener" onClick={() => setTimeout(onChanged, 3000)}>
                    {KIND_LABEL[k]}
                  </a>
                </Button>
              )
            )}
          </div>
          <p className="text-xs text-muted-foreground">Same party and period across the steps: the GSTR-3B takes the GSTR-1 and GSTR-2B done here.</p>
        </div>
      )}

      {groups.map(([p, tools]) => (
        <div key={p} className="text-sm">
          <p className="font-medium">{p || "—"}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {tools.map((t) => (
              <a
                key={t.id}
                href={`/api/gst-tools/open?tool=${t.id}`}
                target="_blank"
                rel="noopener"
                className="rounded border px-2 py-0.5 text-xs hover:bg-muted"
              >
                {KIND_LABEL[t.kind]} {t.period} {t.finalisedAt ? "✓" : t.savedAt ? "…" : ""}
              </a>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
