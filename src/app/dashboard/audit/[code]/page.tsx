"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { call } from "@/components/audit/api";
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

// One audit client (docs/AUDIT_DESK.md). Tabs are kept in the URL hash so a phone's back button stays on the tab.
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
    if (h) setTab(h);
  }, [load]);
  const go = (t: string) => {
    setTab(t);
    history.replaceState(null, "", "#" + t);
  };
  if (!o) return <div className="space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-64" /></div>;
  const role = o.who.role;
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3">
        <Link href="/dashboard/audit" className="text-muted-foreground" aria-label="Back"><ArrowLeft className="h-5 w-5" /></Link>
        <div>
          <h1 className="text-xl font-semibold sm:text-2xl">{o.settings.name}</h1>
          <p className="text-xs text-muted-foreground">
            {role === "admin" ? "Admin" : role === "reviewer" ? "Reviewer" : role === "viewer" ? "Read only (handed over)" : "Staff"} · visit staff {o.settings.staff?.name ?? "not allotted"} · reviewer {o.settings.reviewer?.name ?? "not allotted"}
          </p>
        </div>
      </div>
      <Tabs value={tab} onValueChange={go}>
        <div className="-mx-2 overflow-x-auto px-2">
          <TabsList className="w-max">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="issues">Visit list {o.counts.open ? `(${o.counts.open})` : ""}</TabsTrigger>
            <TabsTrigger value="vouching">Cash vouching</TabsTrigger>
            <TabsTrigger value="cash">Cash count</TabsTrigger>
            <TabsTrigger value="gst">GST</TabsTrigger>
            <TabsTrigger value="parties">Parties</TabsTrigger>
            <TabsTrigger value="opening">Opening</TabsTrigger>
            <TabsTrigger value="workings">Workings</TabsTrigger>
            <TabsTrigger value="files">Files</TabsTrigger>
            <TabsTrigger value="reports">Reports</TabsTrigger>
            <TabsTrigger value="handover">Handover</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview"><OverviewTab code={code} o={o} reload={load} go={go} /></TabsContent>
        <TabsContent value="issues">{tab === "issues" && <IssuesTab code={code} o={o} reload={load} />}</TabsContent>
        <TabsContent value="vouching">{tab === "vouching" && <VouchingTab code={code} o={o} />}</TabsContent>
        <TabsContent value="cash">{tab === "cash" && <CashTab code={code} o={o} />}</TabsContent>
        <TabsContent value="gst">{tab === "gst" && <GstTab code={code} o={o} />}</TabsContent>
        <TabsContent value="parties">{tab === "parties" && <PartiesTab code={code} o={o} />}</TabsContent>
        <TabsContent value="opening">{tab === "opening" && <OpeningTab code={code} o={o} />}</TabsContent>
        <TabsContent value="workings">{tab === "workings" && <WorkingsTab code={code} />}</TabsContent>
        <TabsContent value="files">{tab === "files" && <FilesTab code={code} o={o} />}</TabsContent>
        <TabsContent value="reports">{tab === "reports" && <ReportsTab code={code} o={o} />}</TabsContent>
        <TabsContent value="handover">{tab === "handover" && <HandoverTab code={code} o={o} reload={load} />}</TabsContent>
        <TabsContent value="settings">{tab === "settings" && <SettingsTab code={code} o={o} reload={load} />}</TabsContent>
      </Tabs>
    </div>
  );
}
