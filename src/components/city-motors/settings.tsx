"use client";

// City Motors: the Tally PC, the branches and salesmen, and how figures are counted. docs/CITY_MOTORS.md
import { useEffect, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Download, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiError } from "@/components/compliance/types";
import type { CmStatus, Settings } from "@/lib/city-motors/shared";
import { PACE_TEXT, Segmented, ago } from "./common";

type Answer = Settings & { status: CmStatus };
type BranchRow = { id: string; label: string; name: string; groups: string };

export function SettingsView({ onSaved }: { onSaved: () => void }) {
  const [data, setData] = useState<Answer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [branches, setBranches] = useState<BranchRow[]>([]);
  const [basis, setBasis] = useState<Settings["salesBasis"]>("gross");
  const [readFrom, setReadFrom] = useState("");
  const [times, setTimes] = useState("");
  const [hours, setHours] = useState({ from: "", to: "" });
  const [saving, setSaving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [confirmNewKey, setConfirmNewKey] = useState(false);

  useEffect(() => {
    let cancelled = false;
    axios
      .get<Answer>("/api/city-motors/settings")
      .then(({ data }) => {
        if (cancelled) return;
        setData(data);
        setBranches(data.companies.map((c) => ({ ...c, groups: c.groups.join(", ") })));
        setBasis(data.salesBasis);
        setReadFrom(data.readFrom);
        setTimes(data.syncTimes.join(", "));
        setHours(data.hours);
      })
      .catch((e) => !cancelled && setError(apiError(e, "Could not load the settings")));
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const download = async () => {
    setConfirmNewKey(false);
    setDownloading(true);
    try {
      const response = await axios.post("/api/city-motors/connector/download", {}, { responseType: "blob" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(response.data);
      a.download = "citymotors-connector.zip";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      toast.success("Downloaded. Unzip it on City Motors' Tally PC and double-click start-connector.bat");
      setReloadKey((k) => k + 1);
    } catch {
      toast.error("Could not make the connector");
    } finally {
      setDownloading(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await axios.post("/api/city-motors/settings", {
        salesBasis: basis,
        readFrom,
        syncTimes: times.split(",").map((x) => x.trim().padStart(5, "0")),
        hours,
        companies: branches.map((b) => ({ ...b, groups: b.groups.split(",") })),
      });
      toast.success("Settings saved");
      setReloadKey((k) => k + 1);
      onSaved();
    } catch (e) {
      toast.error(apiError(e, "Could not save the settings"));
    } finally {
      setSaving(false);
    }
  };

  if (error) return <p className="text-destructive">{error}</p>;
  if (!data) return <Skeleton className="h-96 w-full" />;
  const st = data.status;
  const pc = st.tallyPc;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">City Motors&apos; Tally PC</CardTitle>
            <CardDescription>
              The <b>Tally connector</b> runs on the PC where City Motors&apos; TallyPrime is open. It reads the salesman groups from Tally (it never changes anything in
              Tally) and sends them here at <b>{data.syncTimes.join(", ")}</b>, and within a minute of <i>Refresh now</i> (in office hours, {data.hours.from}–
              {data.hours.to}).
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            {pc.connected ? (
              <p>
                Connector:{" "}
                {pc.lastSeen ? (
                  <span className={PACE_TEXT.good}>
                    last in touch {ago(pc.lastSeen)}
                    {pc.version ? ` · version ${pc.version}` : ""}
                  </span>
                ) : (
                  <span className={PACE_TEXT.warn}>downloaded, not started yet</span>
                )}
              </p>
            ) : (
              <p className="rounded-md bg-amber-100 p-3 text-amber-950 dark:bg-amber-950/50 dark:text-amber-50">
                No Tally PC is connected yet. On City Motors&apos; Tally PC, sign in here and download the connector.
              </p>
            )}
            {st.branches.map((b) => (
              <p key={b.id}>
                <b>{b.label}:</b>{" "}
                {b.ok === false ? (
                  <span className={PACE_TEXT.bad}>
                    failed: {b.error}
                    {b.readAt ? ` (last good data ${ago(b.readAt)})` : ""}
                  </span>
                ) : b.readAt ? (
                  <span className={PACE_TEXT.good}>data as of {ago(b.readAt)}</span>
                ) : (
                  <span className="text-muted-foreground">no data yet</span>
                )}
                {b.missingGroups.length > 0 && <span className={`block ${PACE_TEXT.warn}`}>Groups not found in Tally: {b.missingGroups.join(", ")}</span>}
              </p>
            ))}
            <Button onClick={() => (pc.connected ? setConfirmNewKey(true) : download())} disabled={downloading} data-showme="city-motors-connector">
              {downloading ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Download className="mr-1 h-4 w-4" />}
              Download the Tally connector
            </Button>
            <p className="text-xs text-muted-foreground">
              Unzip it on that PC and double-click <b>start-connector.bat</b>. Node.js (LTS, from nodejs.org) is needed on that PC. TallyPrime: F1 › Settings › Connectivity ›
              TallyPrime acts as <b>Both</b>, port 9000.
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Figures</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <div className="space-y-1">
              <Label>Sales counted as</Label>
              <Segmented
                label="Sales counted as"
                value={basis}
                onChange={setBasis}
                options={[
                  ["gross", "Bill value with GST"],
                  ["taxable", "Taxable value (before GST)"],
                ]}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cm-from">Read vouchers from</Label>
              <Input id="cm-from" type="date" className="w-44" value={readFrom} onChange={(e) => setReadFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cm-times">Tally PC sends an update at (IST)</Label>
              <Input id="cm-times" className="w-64" value={times} onChange={(e) => setTimes(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>Office hours (IST), when Refresh now works</Label>
              <div className="flex items-center gap-2">
                <Input type="time" className="w-32" value={hours.from} onChange={(e) => setHours((h) => ({ ...h, from: e.target.value }))} aria-label="From" />
                to
                <Input type="time" className="w-32" value={hours.to} onChange={(e) => setHours((h) => ({ ...h, to: e.target.value }))} aria-label="To" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Branches and salesmen</CardTitle>
          <CardDescription>Each branch is a company in City Motors&apos; Tally. Each salesman is a group in it, holding the ledgers of the parties they look after.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y bg-muted/40 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-2 py-2">Short name</th>
                  <th className="px-2 py-2">Company name exactly as in Tally</th>
                  <th className="px-2 py-2">Salesman groups (comma separated, as in Tally)</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {branches.map((b, i) => {
                  const edit = (field: keyof BranchRow) => (e: React.ChangeEvent<HTMLInputElement>) => setBranches((list) => list.map((x, j) => (j === i ? { ...x, [field]: e.target.value } : x)));
                  return (
                    <tr key={i} className="border-b">
                      <td className="px-2 py-2">
                        <Input className="w-36" value={b.label} onChange={edit("label")} aria-label="Short name" />
                      </td>
                      <td className="px-2 py-2">
                        <Input className="w-72" value={b.name} onChange={edit("name")} aria-label="Company name in Tally" />
                      </td>
                      <td className="px-2 py-2">
                        <Input className="min-w-72" value={b.groups} onChange={edit("groups")} aria-label="Salesman groups" />
                      </td>
                      <td className="px-2 py-2 text-right">
                        <Button variant="ghost" size="icon" aria-label="Remove branch" onClick={() => setBranches((list) => list.filter((_, j) => j !== i))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <Button variant="outline" size="sm" onClick={() => setBranches((list) => [...list, { id: "", label: "", name: "", groups: "" }])}>
            <Plus className="mr-1 h-4 w-4" /> Add a branch
          </Button>
        </CardContent>
      </Card>
      <Button onClick={save} disabled={saving}>
        {saving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} Save settings
      </Button>

      <AlertDialog open={confirmNewKey} onOpenChange={setConfirmNewKey}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Download the connector again?</AlertDialogTitle>
            <AlertDialogDescription>
              This makes a new key. The connector already on City Motors&apos; Tally PC stops working until it is replaced with this download.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={download}>Download</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
