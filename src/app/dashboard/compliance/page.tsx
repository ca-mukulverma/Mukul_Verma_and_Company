"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useSession } from "next-auth/react";
import axios from "axios";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ComplianceOverview } from "@/components/compliance/overview";
import { ComplianceSheet } from "@/components/compliance/sheet";
import { ClientsPanel } from "@/components/compliance/clients-panel";
import { GstPortalRound } from "@/components/compliance/gst-portal";
import { GstDownloadProvider } from "@/components/compliance/gst-download-queue";
import { ComplianceReco } from "@/components/compliance/reco";
import { ComplianceSetup, WorkType } from "@/components/compliance/setup";
import { apiError } from "@/components/compliance/types";
import { HelpLink } from "@/components/help/help-link";
import { TrainingPanel, useTrainingVisible } from "@/components/compliance/training-panel";

// Red count of overdue items on a sheet's tab
function OverdueBadge({ count }: { count?: number }) {
  if (!count) return null;
  return (
    <span className="ml-1.5 rounded-full bg-destructive px-1.5 text-[10px] font-semibold leading-4 text-white" title={`${count} overdue`}>
      {count}
    </span>
  );
}

// Recurring compliance work: GST, TDS, ITR, advance tax and any other regular
// work. See docs/COMPLIANCE.md.
export default function CompliancePage() {
  return (
    <Suspense>
      <CompliancePageContent />
    </Suspense>
  );
}

const TABS = ["overview", "gst", "tds", "work", "reco", "clients", "downloads", "training", "setup"] as const;
type Tab = (typeof TABS)[number];

function CompliancePageContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { data: session } = useSession();
  const isManager = session?.user?.role === "ADMIN" || session?.user?.role === "PARTNER";
  // Training: Admin, and whoever is the trainer of a session
  const showTraining = useTrainingVisible(session?.user?.role === "ADMIN");
  const requested = params.get("tab") as Tab | null;
  const tab: Tab = requested && TABS.includes(requested) && (requested !== "setup" || isManager) ? requested : "overview";
  const [workTypes, setWorkTypes] = useState<WorkType[] | null>(null);
  const [workSheetType, setWorkSheetType] = useState<string | null>(params.get("work"));
  // Opened from a link (e.g. My work → Open): the period and the item to open
  const linkMonth = params.get("month");
  const linkItem = params.get("item");
  const [overdue, setOverdue] = useState<{ gst: number; tds: number; work: number } | null>(null);

  useEffect(() => {
    axios
      .get("/api/compliance/overview", { params: { counts: 1 } })
      .then(({ data }) => setOverdue(data.overdue))
      .catch(() => setOverdue(null));
  }, []);

  const loadWorkTypes = useCallback(async () => {
    try {
      const { data } = await axios.get("/api/compliance/work-types");
      setWorkTypes(data.workTypes);
    } catch (error) {
      toast.error(apiError(error, "Could not load compliance work"));
    }
  }, []);
  useEffect(() => {
    loadWorkTypes();
  }, [loadWorkTypes]);

  const setTab = (next: string) => {
    const search = new URLSearchParams(params.toString());
    search.set("tab", next);
    if (next !== "clients") search.delete("client");
    // A link's item and period apply only to the sheet it was opened on
    search.delete("item");
    search.delete("month");
    router.replace(`/dashboard/compliance?${search.toString()}`, { scroll: false });
  };

  const openSheet = (kind: string, workTypeId: string) => {
    if (kind === "GSTR1" || kind === "GSTR3B") setTab("gst");
    else if (kind === "TDS_PAYMENT" || kind === "TDS_RETURN") setTab("tds");
    else {
      setWorkSheetType(workTypeId);
      setTab("work");
    }
  };

  return (
    // contain:inline-size keeps wide sheets from stretching the dashboard
    // layout; they scroll sideways inside the page instead
    <div className="space-y-4 p-1 [contain:inline-size] md:p-2">
      <div>
        <div className="flex items-center gap-1">
          <h1 className="text-2xl font-bold">Compliance</h1>
          <HelpLink section="compliance" />
        </div>
        <p className="text-sm text-muted-foreground">
          Recurring GST, TDS, ITR and other work for every client in one place. Click any cell in a sheet to update it.
        </p>
      </div>
      {!workTypes ? (
        <Loader2 className="mx-auto mt-10 h-6 w-6 animate-spin" />
      ) : (
        // GST portal downloads keep running across tabs and popups
        <GstDownloadProvider workTypes={workTypes}>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="flex h-auto flex-wrap justify-start">
              <TabsTrigger value="overview">Overview</TabsTrigger>
              <TabsTrigger value="gst">GST sheet<OverdueBadge count={overdue?.gst} /></TabsTrigger>
              <TabsTrigger value="tds">TDS sheet<OverdueBadge count={overdue?.tds} /></TabsTrigger>
              <TabsTrigger value="work">Other work<OverdueBadge count={overdue?.work} /></TabsTrigger>
              <TabsTrigger value="reco">Reconciliation</TabsTrigger>
              <TabsTrigger value="clients">Clients</TabsTrigger>
              <TabsTrigger value="downloads">GST downloads</TabsTrigger>
              {showTraining && <TabsTrigger value="training">Training</TabsTrigger>}
              {isManager && <TabsTrigger value="setup">Setup</TabsTrigger>}
            </TabsList>
            <TabsContent value="overview" className="mt-4">
              <ComplianceOverview onOpenSheet={openSheet} />
            </TabsContent>
            <TabsContent value="gst" className="mt-4">
              <ComplianceSheet
                view="gst"
                workTypes={workTypes}
                isManager={isManager}
                initialMonth={tab === "gst" ? linkMonth : null}
                initialItemId={tab === "gst" ? linkItem : null}
              />
            </TabsContent>
            <TabsContent value="tds" className="mt-4">
              <ComplianceSheet
                view="tds"
                workTypes={workTypes}
                isManager={isManager}
                initialMonth={tab === "tds" ? linkMonth : null}
                initialItemId={tab === "tds" ? linkItem : null}
              />
            </TabsContent>
            <TabsContent value="work" className="mt-4">
              <ComplianceSheet
                key={workSheetType ?? "work"}
                view="work"
                workTypes={workTypes}
                isManager={isManager}
                initialWorkTypeId={workSheetType}
                initialMonth={tab === "work" ? linkMonth : null}
                initialItemId={tab === "work" ? linkItem : null}
              />
            </TabsContent>
            <TabsContent value="reco" className="mt-4">
              <ComplianceReco isManager={isManager} />
            </TabsContent>
            <TabsContent value="clients" className="mt-4">
              <ClientsPanel workTypes={workTypes} isManager={isManager} initialClientId={params.get("client")} />
            </TabsContent>
            <TabsContent value="downloads" className="mt-4">
              {tab === "downloads" && <GstPortalRound />}
            </TabsContent>
            {showTraining && (
              <TabsContent value="training" className="mt-4">
                {tab === "training" && <TrainingPanel />}
              </TabsContent>
            )}
            {isManager && (
              <TabsContent value="setup" className="mt-4">
                <ComplianceSetup workTypes={workTypes} onChanged={loadWorkTypes} />
              </TabsContent>
            )}
          </Tabs>
        </GstDownloadProvider>
      )}
    </div>
  );
}
