"use client";

import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { CalendarRange, FileSpreadsheet, FileText, Info, Mail, MessageCircle, PlusCircle, MinusCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { openChat, savedChatMode } from "@/components/compliance/whatsapp-send";
import { dateColumn, datesLabel, docInDates, rowsInDates, shareText, type ShareDoc } from "@/lib/audit/share-text";
import { call } from "./api";

// Shared pieces of the Internal Audit screens (docs/AUDIT_DESK.md): the line at the top of each tab saying what it is
// for, balances in Dr / Cr, what plus and minus mean, and the Excel / PDF / Email / WhatsApp bar on every table.

/** "₹1,25,000.50 Dr" / "₹3,200 Cr" (debit +, credit - as Tally gives it); "₹0" for nil. */
export function drcr(n: number | null | undefined): string {
  if (n === null || n === undefined) return "–";
  const v = Math.round(n * 100) / 100;
  if (Math.abs(v) < 0.005) return "₹0";
  return `₹${Math.abs(v).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${v > 0 ? "Dr" : "Cr"}`;
}

/** The banner at the top of a tab: what it is for and what happens here. */
export function TabIntro({ icon, title, children, actions }: { icon: ReactNode; title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-primary/15 bg-gradient-to-r from-primary/[0.07] via-primary/[0.03] to-transparent p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">{icon}</div>
        <div className="space-y-0.5">
          <h2 className="text-base font-semibold leading-tight">{title}</h2>
          <div className="text-sm text-muted-foreground">{children}</div>
        </div>
      </div>
      {actions && <div className="flex flex-wrap gap-2 sm:justify-end">{actions}</div>}
    </div>
  );
}

/** What plus and minus mean in a table that has signed figures. */
export function SignNote({ plus, minus, base }: { plus: string; minus: string; base?: string }) {
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-1 rounded-md border border-dashed bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {base && <span>{base}</span>}
      <span className="flex items-center gap-1"><PlusCircle className="h-3.5 w-3.5 text-emerald-600" /><b>Plus</b>: {plus}</span>
      <span className="flex items-center gap-1"><MinusCircle className="h-3.5 w-3.5 text-rose-600" /><b>Minus</b>: {minus}</span>
    </div>
  );
}

/** A section's own short description, under its title. */
export function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

export interface Contact { name: string; phone?: string; email?: string; for?: string }

async function download(code: string, format: "xlsx" | "pdf", doc: ShareDoc) {
  const t = toast.loading(format === "pdf" ? "Making the PDF…" : "Making the Excel…");
  try {
    const r = await fetch(`/api/audit/${code}/export`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format, doc }) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "Not made");
    const blob = await r.blob();
    const name = /filename="([^"]+)"/.exec(r.headers.get("Content-Disposition") ?? "")?.[1] ?? `audit.${format}`;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
    toast.success("Downloaded", { id: t });
  } catch (e) {
    toast.error((e as Error).message || "Not made – try again", { id: t });
  }
}

/** Choose one date or a range (either end may be left open). Used on its own and in every ShareBar. */
export function DateRange({ from, to, set, size = "sm", label = "Dates" }: { from: string; to: string; set: (from: string, to: string) => void; size?: "sm" | "xs"; label?: string }) {
  const [open, setOpen] = useState(false);
  const on = !!(from || to);
  const cls = size === "xs" ? "h-7 px-2 text-xs" : "";
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button size="sm" variant={on ? "secondary" : "outline"} className={cls} onClick={() => setOpen((x) => !x)} title="Choose one date or a range of dates">
        <CalendarRange className="mr-1.5 h-4 w-4 text-violet-700" />{on ? datesLabel(from, to).replace(/^dates? /, "") : label}
      </Button>
      {open && (
        <span className="flex flex-wrap items-center gap-1 rounded-md border bg-background px-1.5 py-0.5 text-xs">
          <span className="text-muted-foreground">From</span>
          <input type="date" className="rounded border bg-background px-1 py-0.5" value={from} max={to || undefined} onChange={(e) => set(e.target.value, to)} />
          <span className="text-muted-foreground">to</span>
          <input type="date" className="rounded border bg-background px-1 py-0.5" value={to} min={from || undefined} onChange={(e) => set(from, e.target.value)} />
          <button className="rounded px-1 text-muted-foreground hover:bg-muted" title="One date: the same day both sides" onClick={() => set(from || to, from || to)}>one day</button>
        </span>
      )}
      {on && <button className="rounded p-0.5 text-muted-foreground hover:bg-muted" title="All dates" onClick={() => { set("", ""); setOpen(false); }}><X className="h-3.5 w-3.5" /></button>}
    </div>
  );
}

/**
 * Excel, PDF, Email and WhatsApp for one table. `doc` is made when a button is pressed (so it is always the table as
 * shown). **Dates** cuts every table of the list to one date or a range before it is downloaded or sent (by its date
 * column; share-text.ts docInDates). Email goes from "Audit-CA Mukul Verma" to the client's staff or any party's
 * address; WhatsApp opens with the text ready. Nothing is sent until the person presses Send.
 */
export function ShareBar({ code, doc, contacts, canSend = true, what, size = "sm", only, dates = true }: { code: string; doc: () => ShareDoc; contacts: Contact[]; canSend?: boolean; what?: string; size?: "sm" | "xs"; only?: ("xlsx" | "pdf" | "mail" | "wa")[]; dates?: boolean }) {
  const [mode, setMode] = useState<"" | "mail" | "wa">("");
  const [snap, setSnap] = useState<ShareDoc | null>(null);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const made = () => docInDates(doc(), from || undefined, to || undefined);
  const open = (m: "mail" | "wa") => {
    const d = made();
    if (!d.sections.some((s) => s.rows.length)) return toast.info(from || to ? "Nothing in this list on these dates" : "Nothing in this list to send");
    setSnap(d);
    setMode(m);
  };
  const get = (format: "xlsx" | "pdf") => {
    const d = made();
    if ((from || to) && !d.sections.some((s) => s.rows.length)) return toast.info("Nothing in this list on these dates");
    download(code, format, d);
  };
  const count = (from || to) ? (() => { try { return rowsInDates(doc(), from || undefined, to || undefined); } catch { return null; } })() : null;
  const cls = size === "xs" ? "h-7 px-2 text-xs" : "";
  const show = (k: "xlsx" | "pdf" | "mail" | "wa") => !only || only.includes(k);
  // the Dates button only where some table of the list has a date (or month) column
  const dated = dates && (() => { try { return doc().sections.some((s) => !!dateColumn(s.head)); } catch { return false; } })();
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {dated && <DateRange from={from} to={to} set={(f, t) => { setFrom(f); setTo(t); }} size={size} />}
      {count && <span className="text-xs text-muted-foreground">{count.kept} of {count.all} row(s){count.undated ? ` · ${count.undated} table(s) without dates kept whole` : ""}</span>}
      {show("xlsx") && <Button size="sm" variant="outline" className={cls} onClick={() => get("xlsx")}><FileSpreadsheet className="mr-1.5 h-4 w-4 text-emerald-700" />Excel</Button>}
      {show("pdf") && <Button size="sm" variant="outline" className={cls} onClick={() => get("pdf")}><FileText className="mr-1.5 h-4 w-4 text-rose-700" />PDF</Button>}
      {canSend && show("mail") && <Button size="sm" variant="outline" className={cls} onClick={() => open("mail")}><Mail className="mr-1.5 h-4 w-4 text-sky-700" />Email</Button>}
      {canSend && show("wa") && <Button size="sm" variant="outline" className={cls} onClick={() => open("wa")}><MessageCircle className="mr-1.5 h-4 w-4 text-green-700" />WhatsApp</Button>}
      {snap && mode === "mail" && <MailDialog code={code} doc={snap} contacts={contacts} what={what} close={() => setMode("")} />}
      {snap && mode === "wa" && <WhatsAppDialog code={code} text={shareText(snap)} contacts={contacts} what={what ?? snap.title} close={() => setMode("")} />}
    </div>
  );
}

function MailDialog({ code, doc, contacts, what, close }: { code: string; doc: ShareDoc; contacts: Contact[]; what?: string; close: () => void }) {
  const withMail = contacts.filter((c) => c.email);
  const [to, setTo] = useState<Set<string>>(new Set());
  const [other, setOther] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = doc.sections.reduce((t, s) => t + s.rows.length, 0);
  async function send() {
    const extra = other.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean);
    const all = [...to, ...extra];
    if (!all.length) return toast.error("Choose or type who gets the mail");
    setBusy(true);
    const greeting = withMail.find((c) => all.includes(c.email!))?.name;
    const r = await call<{ sent: number; failed: string[] }>(code, "share", "POST", { doc, to: all, note: note || undefined, greeting, what });
    setBusy(false);
    if (!r) return;
    toast.success(`Mailed to ${r.sent} from "Audit-CA Mukul Verma"${r.failed.length ? `; not sent: ${r.failed.join(", ")}` : ""}`);
    close();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Email: {doc.title}</DialogTitle>
          <DialogDescription>From &quot;Audit-CA Mukul Verma&quot;, the firm&apos;s mailbox. {rows} row(s); the list is in the mail and attached as Excel and PDF. It goes only when you press Send.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {withMail.length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Client&apos;s staff</p>
              {withMail.map((c) => (
                <label key={c.email} className="flex items-center gap-2"><input type="checkbox" checked={to.has(c.email!)} onChange={(e) => { const n = new Set(to); if (e.target.checked) n.add(c.email!); else n.delete(c.email!); setTo(n); }} />{c.name} <span className="text-muted-foreground">({c.email}{c.for ? `, ${c.for}` : ""})</span></label>
              ))}
            </div>
          ) : <p className="text-amber-600">No contact of the client has an email yet (Client Setup). Type an address below.</p>}
          <label className="block space-y-1"><span className="text-xs font-medium text-muted-foreground">Other address (a party, or anyone else; several with commas)</span><Input placeholder="party@example.com" value={other} onChange={(e) => setOther(e.target.value)} /></label>
          <label className="block space-y-1"><span className="text-xs font-medium text-muted-foreground">A line for the mail (optional)</span><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button disabled={busy} onClick={send}><Mail className="mr-2 h-4 w-4" />{busy ? "Sending…" : "Send"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function WhatsAppDialog({ code, text, contacts, what, close, onSent }: { code: string; text: string; contacts: Contact[]; what: string; close: () => void; onSent?: (to: string) => void }) {
  const withPhone = contacts.filter((c) => c.phone);
  const [phone, setPhone] = useState(withPhone[0]?.phone ?? "");
  const [msg, setMsg] = useState(text);
  async function go() {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) return toast.error("Choose or type the WhatsApp number");
    const num = digits.length === 10 ? "91" + digits : digits;
    openChat(savedChatMode(), num, msg);
    await call(code, "whatsapp", "POST", { to: num, what });
    onSent?.(num);
    close();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>WhatsApp: {what}</DialogTitle>
          <DialogDescription>WhatsApp opens with this message ready; you press send there. Nothing goes by itself.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {withPhone.length > 0 && (
            <div className="flex flex-wrap gap-2">{withPhone.map((c) => <Button key={c.phone} size="sm" variant={phone === c.phone ? "default" : "outline"} onClick={() => setPhone(c.phone!)}>{c.name}</Button>)}</div>
          )}
          <Input inputMode="tel" placeholder="WhatsApp number (party or staff)" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Textarea rows={10} className="font-mono text-xs" value={msg} onChange={(e) => setMsg(e.target.value)} />
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={close}>Cancel</Button>
          <Button onClick={go}><MessageCircle className="mr-2 h-4 w-4" />Open WhatsApp</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A small figure card for the top of a tab. */
export function Stat({ label, value, tone = "default", sub }: { label: string; value: ReactNode; tone?: "default" | "bad" | "good" | "warn"; sub?: ReactNode }) {
  const color = tone === "bad" ? "text-rose-600" : tone === "good" ? "text-emerald-600" : tone === "warn" ? "text-amber-600" : "text-foreground";
  return (
    <div className="rounded-xl border bg-card p-3 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${color}`}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}
