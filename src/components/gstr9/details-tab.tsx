"use client";

import { useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Eye, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiError } from "@/components/compliance/types";
import { GSTR9_STATUSES, R9C_LABELS, R9C_LIMIT, R9C_MODES, STATUS_LABELS, croreText, files9c, needs9cByLaw, quarterLabel, yearQuarters, type R9cMode } from "@/lib/gstr9";
import type { Gstr9JobDetail } from "@/lib/gstr9-server";
import { AmountInput } from "./cells";
import { PartyForm, partyPayload, type PartyFields } from "./party-form";

// Who works on it, the turnover that decides 9C, filing (ARN and date: the
// bill is raised once everything due is filed) and the party's details.

const EVENT_TEXT: Record<string, string> = {
  created: "Started",
  updated: "Changed",
  file_added: "File added",
  file_removed: "File removed",
  billed: "Sent to billing",
  password_viewed: "Viewed the GST password",
  password_changed: "Changed the GST password",
  password_removed: "GST password removed",
  portal_login: "Opened the GST portal",
  party_added: "Party added",
  party_updated: "Party details changed",
};

export function DetailsTab({
  job,
  users,
  connectors,
  notFinal,
  onSaved,
}: {
  job: Gstr9JobDetail;
  users: { id: string; name: string }[];
  connectors: { id: string; name: string }[];
  // "GSTR-9", "GSTR-9C": those not marked final yet
  notFinal: string[];
  onSaved: (job: Gstr9JobDetail) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [remarks, setRemarks] = useState(job.remarks ?? "");
  const [filing, setFiling] = useState({ gstr9Arn: job.gstr9Arn ?? "", gstr9FiledOn: job.gstr9FiledOn ?? "", gstr9cArn: job.gstr9cArn ?? "", gstr9cFiledOn: job.gstr9cFiledOn ?? "" });
  const [party, setParty] = useState<PartyFields | null>(
    job.party
      ? {
          gstin: job.gstin,
          legalName: job.party.legalName,
          tradeName: job.party.tradeName ?? "",
          address: job.party.address ?? "",
          contactPerson: job.party.contactPerson ?? "",
          phone: job.party.phone ?? "",
          email: job.party.email ?? "",
          connectorId: job.party.connectorId ?? "",
          tallyLedgerName: job.party.tallyLedgerName ?? "",
          gstUsername: job.party.gstUsername ?? "",
          gstPassword: "",
        }
      : null
  );
  const [shown, setShown] = useState<{ username: string | null; password: string | null } | null>(null);
  const billed = !!job.bill;
  const law = needs9cByLaw(job.panTurnover);

  const patch = async (body: Record<string, unknown>, key: string) => {
    setBusy(key);
    try {
      const { data } = await axios.patch(`/api/gstr9/jobs/${job.id}`, body);
      onSaved(data.job);
      if (data.billed) toast.success("Everything is filed: the draft bill is with billing");
      else toast.success("Saved");
    } catch (e) {
      toast.error(apiError(e, "Could not save"));
    } finally {
      setBusy(null);
    }
  };

  const saveParty = async () => {
    if (!party || !job.partyId) return;
    setBusy("party");
    try {
      await axios.patch(`/api/gstr9/parties/${job.partyId}`, partyPayload(party, { withGstin: false }));
      toast.success("Party saved");
      setParty({ ...party, gstPassword: "" });
      const { data } = await axios.get(`/api/gstr9/jobs/${job.id}`);
      onSaved(data);
    } catch (e) {
      toast.error(apiError(e, "Could not save the party"));
    } finally {
      setBusy(null);
    }
  };

  const showPassword = async () => {
    if (!job.partyId) return;
    try {
      const { data } = await axios.post(`/api/gstr9/parties/${job.partyId}/password`);
      setShown(data);
    } catch (e) {
      toast.error(apiError(e, "Could not get the password"));
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <section className="space-y-3 rounded-md border p-3">
        <h3 className="text-sm font-semibold">Work</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>Status</Label>
            <Select value={job.status} onValueChange={(v) => patch({ status: v }, "status")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {GSTR9_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Working on it</Label>
            <Select value={job.assignedTo?.id ?? "none"} onValueChange={(v) => patch({ assignedToId: v === "none" ? null : v }, "assigned")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Nobody yet</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Aggregate turnover of the PAN (all GSTINs)</Label>
            <AmountInput value={job.panTurnover} onCommit={(n) => patch({ panTurnover: n }, "turnover")} className="h-9 text-sm" />
            <p className="text-[11px] text-muted-foreground">
              {job.panTurnover == null ? `Above ${croreText(R9C_LIMIT)}, GSTR-9C must be filed.` : law ? "Above ₹5 crore: GSTR-9C is compulsory." : "Up to ₹5 crore: GSTR-9C is optional."} Worked out GSTIN by GSTIN on the GSTR-9C tab; a change here is kept on the firm&apos;s other GSTINs too.
            </p>
          </div>
          <div className="space-y-1">
            <Label>GSTR-9C</Label>
            <Select value={job.gstr9cMode} disabled={billed} onValueChange={(v) => patch({ gstr9cMode: v as R9cMode }, "9c")}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {R9C_MODES.filter((m) => (law ? m === "compulsory" : m !== "compulsory")).map((m) => (
                  <SelectItem key={m} value={m}>
                    {R9C_LABELS[m]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Previous year&apos;s aggregate turnover</Label>
            <AmountInput value={job.prevYearAato} onCommit={(n) => patch({ prevYearAato: n }, "aato")} className="h-9 text-sm" />
          </div>
        </div>
        <div className="space-y-1">
          <Label>Remarks</Label>
          <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={3} />
          {remarks !== (job.remarks ?? "") && (
            <Button size="sm" onClick={() => patch({ remarks }, "remarks")} disabled={busy === "remarks"}>
              Save remarks
            </Button>
          )}
        </div>
      </section>

      <FilingFrequency job={job} busy={busy === "quarters"} onSave={(filingQuarters) => patch({ filingQuarters }, "quarters")} />

      <section className="space-y-3 rounded-md border p-3">
        <h3 className="text-sm font-semibold">Filing</h3>
        <p className="text-xs text-muted-foreground">
          The app never files: mark GSTR-9 final{files9c(job.gstr9cMode) ? ", then GSTR-9C, and file both on the portal from their PDFs, GSTR-9 first" : " and file it on the portal from its PDF"}; then enter the ARN and date. Once {files9c(job.gstr9cMode) ? "GSTR-9 and GSTR-9C are" : "GSTR-9 is"} filed, one draft bill (MVC) goes to
          billing for this GSTIN.
        </p>
        {!billed && notFinal.length > 0 && <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">{notFinal.join(" and ")} not marked final yet: do that before filing.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label>GSTR-9 ARN</Label>
            <Input value={filing.gstr9Arn} disabled={billed} onChange={(e) => setFiling({ ...filing, gstr9Arn: e.target.value.toUpperCase() })} />
          </div>
          <div className="space-y-1">
            <Label>Filed on</Label>
            <Input type="date" value={filing.gstr9FiledOn} disabled={billed} onChange={(e) => setFiling({ ...filing, gstr9FiledOn: e.target.value })} />
          </div>
          {files9c(job.gstr9cMode) && (
            <>
              <div className="space-y-1">
                <Label>GSTR-9C ARN</Label>
                <Input value={filing.gstr9cArn} disabled={billed} onChange={(e) => setFiling({ ...filing, gstr9cArn: e.target.value.toUpperCase() })} />
              </div>
              <div className="space-y-1">
                <Label>Filed on</Label>
                <Input type="date" value={filing.gstr9cFiledOn} disabled={billed} onChange={(e) => setFiling({ ...filing, gstr9cFiledOn: e.target.value })} />
              </div>
            </>
          )}
        </div>
        {!billed && (
          <Button
            size="sm"
            disabled={busy === "filing"}
            onClick={() =>
              patch(
                {
                  gstr9Arn: filing.gstr9Arn || null,
                  gstr9FiledOn: filing.gstr9Arn ? filing.gstr9FiledOn || null : null,
                  ...(files9c(job.gstr9cMode) && { gstr9cArn: filing.gstr9cArn || null, gstr9cFiledOn: filing.gstr9cArn ? filing.gstr9cFiledOn || null : null }),
                },
                "filing"
              )
            }
          >
            {busy === "filing" && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Save filing
          </Button>
        )}
        {job.bill && (
          <p className="text-sm">
            Bill: <span className="font-medium">{job.bill.billNumber ?? "Draft with billing"}</span>
          </p>
        )}
        {job.party && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={job.removePassword} onCheckedChange={(v) => patch({ removePassword: !!v }, "remove")} />
            Remove the party&apos;s GST password once everything is filed
          </label>
        )}
      </section>

      {job.party && party && (
        <section className="space-y-3 rounded-md border p-3 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Outside party</h3>
            {job.party.hasPassword && (
              <Button size="sm" variant="outline" onClick={showPassword}>
                <Eye className="mr-1 h-4 w-4" /> View GST login
              </Button>
            )}
          </div>
          {shown && (
            <div className="rounded border bg-muted/40 p-2 font-mono text-xs">
              {shown.username ?? "—"} / {shown.password ?? "—"}
              <span className="ml-2 font-sans text-muted-foreground">(viewing is logged)</span>
            </div>
          )}
          <PartyForm value={party} onChange={setParty} connectors={connectors} gstinLocked hasPassword={job.party.hasPassword} />
          <div className="flex gap-2">
            <Button size="sm" onClick={saveParty} disabled={busy === "party"}>
              {busy === "party" && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Save party
            </Button>
          </div>
        </section>
      )}

      <section className="space-y-2 rounded-md border p-3 lg:col-span-2">
        <h3 className="text-sm font-semibold">History</h3>
        <ul className="space-y-1 text-xs">
          {job.events.map((e) => (
            <li key={e.id} className="flex gap-2">
              <span className="w-36 shrink-0 text-muted-foreground">{new Date(e.at).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</span>
              <span className="w-28 shrink-0">{e.by ?? ""}</span>
              <span>
                {EVENT_TEXT[e.action] ?? e.action}
                {e.note ? `: ${e.note}` : ""}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// Monthly or quarterly (QRMP), period by period. Usually read from the
// returns; set by hand for a party that was a quarterly filer for some or all
// of the year and is monthly now, so its months aren't shown as missing
// GSTR-1s and 3Bs.
function FilingFrequency({ job, busy, onSave }: { job: Gstr9JobDetail; busy: boolean; onSave: (quarters: string[] | null) => void }) {
  const quarters = yearQuarters(job.financialYear);
  const set = job.filingQuarters;
  // What the working uses now: a quarter is quarterly when its period is
  const inUse = quarters.filter((q) => job.periods.some((p) => p.start === q && p.quarterly));
  // Ticked, but the monthly GSTR-3Bs saved say otherwise (lib/gst-read/working.ts filedMonthly)
  const notUsed = (set ?? []).filter((q) => !inUse.includes(q));
  const toggle = (q: string, on: boolean) => {
    const now = set ?? inUse;
    onSave(quarters.filter((x) => (x === q ? on : now.includes(x))));
  };
  return (
    <section className="space-y-3 rounded-md border p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Return filing: monthly or quarterly</h3>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
      <Select value={set ? "hand" : "auto"} disabled={busy} onValueChange={(v) => onSave(v === "auto" ? null : inUse)}>
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="auto">From the returns (automatic)</SelectItem>
          <SelectItem value="hand">Set by hand: choose the quarters filed quarterly</SelectItem>
        </SelectContent>
      </Select>
      {set ? (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            {quarters.map((q) => (
              <label key={q} className="flex items-center gap-2 text-sm">
                <Checkbox checked={set.includes(q)} disabled={busy} onCheckedChange={(v) => toggle(q, !!v)} />
                {quarterLabel(q)}: quarterly (QRMP)
              </label>
            ))}
          </div>
          {notUsed.length > 0 && (
            <p className="text-xs text-amber-700">
              {notUsed.map(quarterLabel).join(", ")}: taken as monthly, as monthly GSTR-3Bs are saved for it. As a quarter, the first two months&apos; GSTR-3Bs would be left out. Untick it.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {inUse.length
              ? `Quarterly: ${inUse.map(quarterLabel).join(", ")}. Every other month is monthly. In a quarter, GSTR-3B (and 2B) is for the quarter, GSTR-1 is in its last month, and the first two months' IFF is optional.`
              : "Monthly all year: no quarter is taken as quarterly, whatever the returns say."}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">
          {inUse.length ? `Now quarterly: ${inUse.map(quarterLabel).join(", ")}; monthly otherwise.` : "Now monthly all year."} Taken from {job.regular ? "the client's GST work in Compliance" : "the uploaded GSTR-3Bs (a quarterly 3B makes its quarter quarterly)"}. If the party was a quarterly (QRMP) filer this year and is monthly now, and months are shown missing,
          set it by hand.
        </p>
      )}
    </section>
  );
}
