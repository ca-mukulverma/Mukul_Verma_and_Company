"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Circle, Download, FolderOpen, Mail, PackageCheck, RefreshCw, Trash2, Upload } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import * as D from "@/lib/sg-desk/desk";
import { DEFAULT_PACK, PACK_SLOTS, Pack, PackSlot, SLOT_NAMES, defaultMail, emails, monthLong } from "@/lib/sg-desk/pack";
import { attempt, download, useDesk } from "./use-desk";
import { canPickFolder, rememberedFolder, tallyFolder } from "./tally-folder";

const lastMonth = () => {
  const d = new Date(Date.now() + 330 * 60_000);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
};

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const when = (t: number) => new Date(t).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// Month pack to S.G Industrial Traders once the month's data is complete:
// HSN summary (B2B + B2C, one file), columnar sales register, Tally data zip.
// "Prepare all" makes the three; then download them in one zip or mail them.
export function SendTab() {
  const desk = useDesk();
  const months = [...new Set([lastMonth(), ...D.months(desk.index)])].sort().reverse();
  const [month, setMonth] = useState(lastMonth());
  const [pack, setPack] = useState<Pack | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [mailReady, setMailReady] = useState(true);
  const [busy, setBusy] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [mailOpen, setMailOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fileSlot, setFileSlot] = useState<PackSlot>("register");

  const reload = useCallback(async () => {
    const r = await attempt(() => desk.pack(month));
    if (r) {
      setPack(r.pack);
      setLinks(r.links);
      setMailReady(r.mailReady);
    }
  }, [desk, month]);

  useEffect(() => {
    setPack(null);
    reload();
  }, [reload]);
  useEffect(() => {
    rememberedFolder().then(setFolder, () => setFolder(null));
  }, []);

  const step = async (label: string, fn: (p: (m: string) => void) => Promise<unknown>) => {
    setBusy(label);
    try {
      return await attempt(() => fn(setBusy));
    } finally {
      setBusy("");
    }
  };

  const makeHsn = () => step("Making the HSN summary", () => desk.packHsn(month)).then((p) => p && reload());
  const makeRegister = () => step("Reading Tally", (p) => desk.packRegister(month, p)).then((p) => p && reload());
  const makeTally = (pick = false) =>
    step("Reading the Tally folder", (p) => desk.packTally(month, p, pick)).then(async (p) => {
      setFolder(await rememberedFolder().catch(() => null));
      if (p) reload();
    });

  // One click: all three, each one that can be made on this computer
  const prepareAll = async () => {
    const done: string[] = [];
    const failed: string[] = [];
    // the folder first: Chrome asks for permission only right after the click
    const dir = canPickFolder() ? await attempt(() => tallyFolder()) : undefined;
    const note = (ok: unknown, what: string) => (ok ? done : failed).push(what);
    setBusy("Making the HSN summary");
    note(await attempt(() => desk.packHsn(month)), "HSN");
    setBusy("Reading the sales register from Tally");
    note(await attempt(() => desk.packRegister(month, setBusy)), "sales register");
    if (dir) {
      setBusy("Zipping the Tally data");
      note(await attempt(() => desk.packTally(month, setBusy, false, dir)), "Tally data");
      setFolder(await rememberedFolder().catch(() => null));
    } else failed.push(canPickFolder() ? "Tally data (no folder)" : "Tally data (this browser cannot open folders)");
    setBusy("");
    await reload();
    if (!failed.length) toast.success("All three files are ready. Download or mail them.");
    else toast.warning(`Ready: ${done.join(", ") || "nothing"}. Not made: ${failed.join(", ")}.`, { duration: 12_000 });
  };

  const chooseFile = (slot: PackSlot) => {
    setFileSlot(slot);
    fileInput.current?.click();
  };
  const putFile = async (f: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!f) return;
    const r = await step(`Saving ${f.name}`, (p) => desk.packPut(month, fileSlot, f, f.name, p));
    if (r) {
      toast.success(`${f.name} saved`);
      reload();
    }
  };

  const downloadAll = async () => {
    const blob = await step("Getting the files", (p) => desk.packZip(month, p));
    if (blob) download(blob as Blob, `${desk.client.short}_${month}_data.zip`);
  };

  const ready = PACK_SLOTS.filter((s) => pack?.files[s]);
  const lastMail = pack?.mails?.[pack.mails.length - 1];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <PackageCheck className="h-5 w-5" /> Month&apos;s data to the client
          </CardTitle>
          <CardDescription>
            When the month is complete from our side: the HSN summary (B2B and B2C in one file, as GSTR-1 wants it), the columnar sales register and the Tally data. Make them on the Tally PC, then
            download all in one zip or mail them to {desk.client.name}.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-2 text-sm">
          Month
          <select className="rounded border bg-background px-2 py-1" value={month} onChange={(e) => setMonth(e.target.value)} disabled={!!busy}>
            {months.map((x) => (
              <option key={x} value={x}>
                {monthLong(x)}
              </option>
            ))}
          </select>
          <Button size="sm" onClick={prepareAll} disabled={!!busy}>
            <RefreshCw className="mr-1 h-4 w-4" /> Prepare all
          </Button>
          <Button size="sm" variant="outline" onClick={downloadAll} disabled={!!busy || !ready.length}>
            <Download className="mr-1 h-4 w-4" /> Download all (zip)
          </Button>
          <Button size="sm" variant="outline" onClick={() => setMailOpen(true)} disabled={!!busy || !ready.length}>
            <Mail className="mr-1 h-4 w-4" /> Mail to client
          </Button>
          {busy && <span className="text-muted-foreground">{busy}…</span>}
        </CardContent>
        {lastMail && (
          <CardContent className="pt-0 text-xs text-muted-foreground">
            {lastMail.ok ? "Mailed" : "Mail failed"} on {when(lastMail.at)} by {lastMail.by} to {lastMail.to.join(", ")}
            {lastMail.error ? ` – ${lastMail.error}` : ""}
          </CardContent>
        )}
      </Card>

      <input ref={fileInput} type="file" className="hidden" onChange={(e) => putFile(e.target.files?.[0])} />
      <div className="grid gap-4 lg:grid-cols-3">
        {PACK_SLOTS.map((slot) => {
          const f = pack?.files[slot];
          return (
            <Card key={slot}>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  {f ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <Circle className="h-4 w-4 text-muted-foreground" />}
                  {SLOT_NAMES[slot]}
                </CardTitle>
                <CardDescription className="text-xs">
                  {slot === "hsn" && `From the month's bills${desk.client.hsnByItem ? " and the HSNs saved in Check & Post → HSN by stock item" : ""}. One line per HSN and rate in each of B2B and B2C. Any computer.`}
                  {slot === "register" && "Read from Tally: one row per sales voucher, one column per ledger. On the Tally PC."}
                  {slot === "tally" && (folder ? `Tally folder: ${folder}. On the Tally PC.` : `Choose ${desk.client.short}'s Tally company folder once (e.g. ...\\TallyPrime\\data\\10000). On the Tally PC.`)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {f ? (
                  <div className="flex items-center gap-2">
                    <a className="truncate text-primary underline" href={links[slot]}>
                      {f.name}
                    </a>
                    <span className="shrink-0 text-muted-foreground">{mb(f.size)}</span>
                    <Button size="icon" variant="ghost" className="ml-auto h-6 w-6" title="Remove" disabled={!!busy} onClick={() => step("Removing", () => desk.packRemove(month, slot)).then(() => reload())}>
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ) : (
                  <div className="text-muted-foreground">Not made yet</div>
                )}
                {f && <div className="text-muted-foreground">by {f.by}, {when(f.at)}</div>}
                <div className="flex flex-wrap gap-1">
                  {slot === "hsn" && (
                    <Button size="sm" variant="outline" disabled={!!busy} onClick={makeHsn}>
                      Make
                    </Button>
                  )}
                  {slot === "register" && (
                    <Button size="sm" variant="outline" disabled={!!busy} onClick={makeRegister}>
                      Read from Tally
                    </Button>
                  )}
                  {slot === "tally" && (
                    <>
                      <Button size="sm" variant="outline" disabled={!!busy || !canPickFolder()} onClick={() => makeTally(false)}>
                        <FolderOpen className="mr-1 h-3 w-3" /> {folder ? "Zip" : "Choose folder & zip"}
                      </Button>
                      {folder && (
                        <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => makeTally(true)}>
                          Other folder
                        </Button>
                      )}
                    </>
                  )}
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => chooseFile(slot)}>
                    <Upload className="mr-1 h-3 w-3" /> Choose a ready file
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
      <PackSettingsCard />
      <MailDialog open={mailOpen} onOpenChange={setMailOpen} month={month} pack={pack} mailReady={mailReady} onSent={reload} />
    </div>
  );
}

function PackSettingsCard() {
  const desk = useDesk();
  const cur = { ...DEFAULT_PACK, ...(desk.settings.pack ?? {}) };
  const [to, setTo] = useState(cur.to || desk.settings.seller.email || "");
  const [cc, setCc] = useState(cur.cc);
  const [digits, setDigits] = useState<4 | 6>(cur.hsn_digits);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Client&apos;s email and HSN rule</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm md:grid-cols-3">
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">Mail to (commas between)</span>
          <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="client@example.com" />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">Copy to</span>
          <Input value={cc} onChange={(e) => setCc(e.target.value)} />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted-foreground">{desk.client.short}&apos;s turnover last year (HSN digits needed)</span>
          <select className="w-full rounded border bg-background px-2 py-2" value={digits} onChange={(e) => setDigits(Number(e.target.value) === 6 ? 6 : 4)}>
            <option value={4}>Up to ₹5 crore – 4 digits (B2B)</option>
            <option value={6}>Above ₹5 crore – 6 digits (B2B and B2C)</option>
          </select>
        </label>
        <div className="md:col-span-3">
          <Button size="sm" onClick={() => attempt(() => desk.saveSettings({ pack: { to: emails(to).join(", "), cc: emails(cc).join(", "), hsn_digits: digits } }), "Saved")}>
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function MailDialog({ open, onOpenChange, month, pack, mailReady, onSent }: { open: boolean; onOpenChange: (v: boolean) => void; month: string; pack: Pack | null; mailReady: boolean; onSent: () => void }) {
  const desk = useDesk();
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  useEffect(() => {
    if (!open) return;
    const s = desk.settings.pack;
    const d = defaultMail(month, desk.client.name);
    setTo(s?.to || desk.settings.seller.email || "");
    setCc(s?.cc || "");
    setSubject(d.subject);
    setText(d.text);
  }, [open, month, desk]);
  const files = PACK_SLOTS.filter((s) => pack?.files[s]);
  const missing = PACK_SLOTS.filter((s) => !pack?.files[s]);
  const send = async () => {
    setSending(true);
    const r = await attempt(() => desk.packMail(month, { to: emails(to), cc: emails(cc), subject, text }));
    setSending(false);
    onSent();
    if (r?.ok) {
      toast.success(r.linked?.length ? "Mailed. The large file went as a download link (works 7 days)." : "Mailed to the client");
      onOpenChange(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Mail {monthLong(month)} to {desk.client.name}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {!mailReady && <div className="rounded border border-destructive p-2 text-destructive">The MVC mailbox is not set up on the server, so mail cannot go. Use Download all and send it yourself.</div>}
          <div className="flex flex-wrap gap-1">
            {files.map((s) => (
              <Badge key={s} variant="secondary">
                {pack!.files[s]!.name}
              </Badge>
            ))}
          </div>
          {missing.length > 0 && <div className="text-amber-700 dark:text-amber-300">Not made yet, so not sent: {missing.map((s) => SLOT_NAMES[s]).join(", ")}.</div>}
          <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="To" />
          <Input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="Copy to" />
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          <Textarea rows={10} value={text} onChange={(e) => setText(e.target.value)} />
          <p className="text-xs text-muted-foreground">Sent from the firm&apos;s mailbox. Files up to 18 MB together are attached; a larger one (usually the Tally data) goes as a download link that works for 7 days.</p>
          <Button onClick={send} disabled={sending || !mailReady || !emails(to).length || !files.length}>
            <Mail className="mr-1 h-4 w-4" /> {sending ? "Sending…" : "Send"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
