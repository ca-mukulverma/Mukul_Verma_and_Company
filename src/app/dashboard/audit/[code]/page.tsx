"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState, type ReactNode } from "react";
import {
  ArrowLeft, BookOpenCheck, Building2, ClipboardList, FileBarChart, FolderOpen, Handshake, Landmark, LayoutDashboard, ListChecks, Receipt, Scale, Settings2, ShieldCheck, Sparkles, Users, Wallet,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { call, when } from "@/components/audit/api";
import type { Overview } from "@/components/audit/overview";
import { OverviewTab } from "@/components/audit/overview";
import { IssuesTab } from "@/components/audit/issues";
import { VouchingTab } from "@/components/audit/vouching";
import { CashTab } from "@/components/audit/cash";
import { WorkingsTab } from "@/components/audit/workings";
import { FilesTab } from "@/components/audit/files";
import { ReportsTab } from "@/components/audit/reports";
import { HandoverTab } from "@/components/audit/handover";
import { SettingsTab } from "@/components/audit/settings";
import { GstTab } from "@/components/audit/gst";
import { PartiesTab } from "@/components/audit/parties";
import { OpeningTab } from "@/components/audit/opening";
import { NewLedgersTab } from "@/components/audit/newledgers";
import { TabIntro } from "@/components/audit/ui";

// The tabs of one client, each with the line at its top saying what it is for (docs/AUDIT_DESK.md "Tabs").
const TABS: { id: string; label: string; icon: ReactNode; intro: string }[] = [
  { id: "overview", label: "Dashboard", icon: <LayoutDashboard className="h-5 w-5" />, intro: "Where this client stands today: open queries, the last data pulled from Tally, the checks run and the work still pending this month." },
  { id: "issues", label: "Queries to Clear", icon: <ListChecks className="h-5 w-5" />, intro: "Every query found in the books, grouped by kind, to clear on the visit. Pick a kind to work on its queries together; each query is still marked on its own. The daily follow-up for the client's staff is here too. (GST follow-up stays on the GST tab.)" },
  { id: "vouching", label: "Cash Bill Checking", icon: <Receipt className="h-5 w-5" />, intro: "Each cash receipt and payment in Tally checked against its bill or voucher on the visit: mark it Seen, or note the problem with a photo." },
  { id: "cash", label: "Physical Cash Count", icon: <Wallet className="h-5 w-5" />, intro: "Cash counted at the client's office, note by note, against the cash balance in the books. A difference becomes a query." },
  { id: "gst", label: "GST Returns & Reconciliation", icon: <Landmark className="h-5 w-5" />, intro: "All GST work in one place, month by month: GSTR-2B follow-up, purchase register vs 2B, the GSTR-3B working against the filed 3B, GSTR-1 against the filed return (with each month's reason), wrong GST rates on bills, and RCM." },
  { id: "parties", label: "Debtors & Creditors", icon: <Users className="h-5 w-5" />, intro: "Party balances reviewed: balances carried only from the opening, money without billing, old dues, wrong-side balances and the same party in many ledgers. Send a party its list by mail or WhatsApp." },
  { id: "opening", label: "Opening Balances Check", icon: <Scale className="h-5 w-5" />, intro: "This year's opening in the client's Tally against last year's finalised (audited) closing: the entries the client's staff must add, delete or change until they agree." },
  { id: "workings", label: "Bank, Suspense & Other Workings", icon: <BookOpenCheck className="h-5 w-5" />, intro: "The last run's workings: bank reconciliation, suspense ageing, TDS, RCM, the two group companies ledger by ledger (with the entries to pass on each side), purchases against sales, and the data check of the app against Tally." },
  { id: "ledgers", label: "New Ledgers", icon: <Sparkles className="h-5 w-5" />, intro: "Every ledger created in Tally since the desk began watching, under any group, so you decide for each whether GST, RCM and TDS apply." },
  { id: "files", label: "Client Documents", icon: <FolderOpen className="h-5 w-5" />, intro: "Files received from the client (bank statements, Marg sales, GSTR-2B …) and the files still due this month." },
  { id: "reports", label: "Reports", icon: <FileBarChart className="h-5 w-5" />, intro: "The internal audit report for the client (queries found and their status, with the date each was corrected) and the 15-day report for Admin and the checker." },
  { id: "handover", label: "Staff Handover", icon: <Handshake className="h-5 w-5" />, intro: "Hand this client to another staff member: the open queries move to them with a handover sheet." },
  { id: "settings", label: "Client Setup", icon: <Settings2 className="h-5 w-5" />, intro: "Contacts (with email and WhatsApp numbers), ledgers and limits for this client's checks, the ledger snapshot and the ledger review with Claude." },
];

export default function AuditClientPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [o, setO] = useState<Overview | null>(null);
  const [tab, setTab] = useState("overview");
  const load = useCallback(() => {
    call<Overview>(code, "overview").then((d) => d && setO(d));
  }, [code]);
  useEffect(() => {
    load();
    const h = window.location.hash.slice(1);
    if (h && TABS.some((t) => t.id === h)) setTab(h);
  }, [load]);
  const go = (t: string) => {
    setTab(t);
    history.replaceState(null, "", "#" + t);
  };
  if (!o) return <div className="space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-10 w-full" /><Skeleton className="h-64" /></div>;
  const role = o.who.role;
  const cur = TABS.find((t) => t.id === tab) ?? TABS[0];
  const stale = !o.state.lastPull || Date.now() - new Date(o.state.lastPull).getTime() > 26 * 3600e3;
  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-2xl border bg-gradient-to-br from-[#1f3a5f] to-[#2d5486] text-white shadow-sm">
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="flex items-center gap-3">
            <Link href="/dashboard/audit" className="rounded-lg p-1.5 text-white/80 hover:bg-white/10 hover:text-white" aria-label="Back"><ArrowLeft className="h-5 w-5" /></Link>
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-white/15"><Building2 className="h-6 w-6" /></div>
            <div>
              <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wider text-white/70"><ShieldCheck className="h-3.5 w-3.5" />Internal Audit</p>
              <h1 className="text-xl font-semibold leading-tight sm:text-2xl">{o.settings.name}</h1>
              <p className="text-xs text-white/75">
                {role === "admin" ? "Admin" : role === "reviewer" ? "Checker" : role === "viewer" ? "Read only (handed over)" : "Staff"} · visit staff {o.settings.staff?.name ?? "not allotted"} · checker {o.settings.reviewer?.name ?? "not allotted"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <button onClick={() => go("issues")} className="rounded-lg bg-white/15 px-3 py-2 text-left hover:bg-white/25"><span className="block text-lg font-semibold leading-none">{o.counts.open}</span>open queries</button>
            <button onClick={() => go("issues")} className="rounded-lg bg-white/15 px-3 py-2 text-left hover:bg-white/25"><span className="block text-lg font-semibold leading-none text-rose-200">{o.counts.high}</span>high</button>
            <div className="rounded-lg bg-white/15 px-3 py-2"><span className={`block text-sm font-semibold leading-tight ${stale ? "text-amber-200" : ""}`}>{when(o.state.lastPull)}</span>last Tally pull</div>
            <button onClick={() => go("overview")} className={`rounded-lg px-3 py-2 text-left ${o.state.today?.pulls ? "bg-emerald-400/25 hover:bg-emerald-400/35" : "bg-rose-400/30 hover:bg-rose-400/40"}`}><span className="block text-lg font-semibold leading-none">{(o.state.today?.vouchers ?? 0).toLocaleString("en-IN")}</span>{o.state.today?.pulls ? "vouchers pulled today" : "nothing pulled today"}</button>
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={go}>
        <div className="-mx-2 overflow-x-auto px-2 pb-1">
          <TabsList className="h-auto w-max gap-1 bg-muted/60 p-1">
            {TABS.map((t) => (
              <TabsTrigger key={t.id} value={t.id} className="gap-1.5 px-3 py-2 data-[state=active]:shadow">
                <span className="[&>svg]:h-4 [&>svg]:w-4">{t.icon}</span>
                {t.label}
                {t.id === "issues" && o.counts.open > 0 && <Badge variant="secondary" className="ml-1 h-5 px-1.5 text-[10px]">{o.counts.open}</Badge>}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <div className="mt-3"><TabIntro icon={cur.icon} title={cur.label}>{cur.intro}</TabIntro></div>
        <TabsContent value="overview" className="mt-4"><OverviewTab code={code} o={o} reload={load} go={go} /></TabsContent>
        <TabsContent value="issues" className="mt-4">{tab === "issues" && <IssuesTab code={code} o={o} reload={load} />}</TabsContent>
        <TabsContent value="vouching" className="mt-4">{tab === "vouching" && <VouchingTab code={code} o={o} />}</TabsContent>
        <TabsContent value="cash" className="mt-4">{tab === "cash" && <CashTab code={code} o={o} />}</TabsContent>
        <TabsContent value="gst" className="mt-4">{tab === "gst" && <GstTab code={code} o={o} />}</TabsContent>
        <TabsContent value="parties" className="mt-4">{tab === "parties" && <PartiesTab code={code} o={o} />}</TabsContent>
        <TabsContent value="opening" className="mt-4">{tab === "opening" && <OpeningTab code={code} o={o} />}</TabsContent>
        <TabsContent value="workings" className="mt-4">{tab === "workings" && <WorkingsTab code={code} o={o} />}</TabsContent>
        <TabsContent value="ledgers" className="mt-4">{tab === "ledgers" && <NewLedgersTab code={code} o={o} />}</TabsContent>
        <TabsContent value="files" className="mt-4">{tab === "files" && <FilesTab code={code} o={o} />}</TabsContent>
        <TabsContent value="reports" className="mt-4">{tab === "reports" && <ReportsTab code={code} o={o} />}</TabsContent>
        <TabsContent value="handover" className="mt-4">{tab === "handover" && <HandoverTab code={code} o={o} reload={load} />}</TabsContent>
        <TabsContent value="settings" className="mt-4">{tab === "settings" && <SettingsTab code={code} o={o} reload={load} />}</TabsContent>
      </Tabs>
      <p className="flex items-center gap-1 text-center text-[11px] text-muted-foreground"><ClipboardList className="h-3 w-3" />CA Mukul Verma · Internal Audit. Nothing is sent to the client unless you press Send.</p>
    </div>
  );
}
