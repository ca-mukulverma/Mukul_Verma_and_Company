"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { Flame, Gem, Lock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { deskLevel } from "@/lib/accounts/desks";
import { type DeskCode, deskClient } from "@/lib/sg-desk/clients";
import { SgDesk, errText } from "./desk-client";
import { DeskContext } from "./use-desk";
import { HomeTab } from "./home-tab";
import { BringInTab } from "./bring-in-tab";
import { CheckPostTab } from "./check-post-tab";
import { TallyTab } from "./tally-tab";
import { SettingsTab } from "./settings-tab";
import { LogTab } from "./log-tab";
import { SendTab } from "./send-tab";
import { PurchaseTab } from "./purchase-tab";

const ABOUT: Record<DeskCode, string> = {
  sg: "S.G Industrial Traders, Bhopal – sales and purchases into Tally, GSTR-2B check",
  amrapali: "Amrapali Jewellers Ratna Showroom, Bhopal – sales (Excel and handwritten bills) and purchases into Tally stock-wise, GSTR-2B check",
};

// The desk's screens for one client (SG Desk, Amrapali Desk: docs/SG_DESK.md, docs/AMRAPALI_DESK.md), for Admin and
// the MVC staff allotted that client. Data in Cloudflare R2; Tally through the MV Company Tally extension on the
// client's Tally PC.
export function DeskScreens({ code }: { code: DeskCode }) {
  const client = deskClient(code);
  const { data: session, status } = useSession();
  const allowed = session?.user?.role === "ADMIN" || (code === "sg" ? !!session?.user?.canUseSgDesk : !!deskLevel(session?.user, code));
  const desk = useMemo(() => new SgDesk(code), [code]);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState("home");

  useEffect(() => {
    if (!allowed) return;
    desk.load().then(
      () => setReady(true),
      (e) => setError(errText(e))
    );
  }, [allowed, desk]);

  if (status === "loading") return <Skeleton className="h-64 w-full" />;
  if (!allowed)
    return (
      <Card>
        <CardContent className="flex items-center gap-3 p-6 text-sm text-muted-foreground">
          <Lock className="h-5 w-5" /> {client.short} Desk is only for the MVC staff Admin allotted it to. Ask Admin if you should have it.
        </CardContent>
      </Card>
    );
  if (error)
    return (
      <Card>
        <CardContent className="p-6 text-sm text-destructive">
          Could not open {client.short} Desk: {error}
        </CardContent>
      </Card>
    );
  if (!ready) return <Skeleton className="h-64 w-full" />;

  const Icon = code === "amrapali" ? Gem : Flame;
  return (
    <DeskContext.Provider value={desk}>
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Icon className={`h-6 w-6 ${code === "amrapali" ? "text-amber-500" : "text-orange-500"}`} />
          <div>
            <h1 className="text-xl font-semibold">{client.short} Desk</h1>
            <p className="text-xs text-muted-foreground">{ABOUT[code]}</p>
          </div>
        </div>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="flex-wrap">
            <TabsTrigger value="home">Home</TabsTrigger>
            <TabsTrigger value="bring">Bring in bills</TabsTrigger>
            <TabsTrigger value="check">Check &amp; Post</TabsTrigger>
            <TabsTrigger value="purchase">Purchases &amp; 2B</TabsTrigger>
            <TabsTrigger value="send">Send to client</TabsTrigger>
            <TabsTrigger value="tally">Tally &amp; Pattern</TabsTrigger>
            <TabsTrigger value="settings">Settings</TabsTrigger>
            <TabsTrigger value="log">Log</TabsTrigger>
          </TabsList>
          <TabsContent value="home">
            <HomeTab go={setTab} />
          </TabsContent>
          <TabsContent value="bring">
            <BringInTab go={setTab} />
          </TabsContent>
          <TabsContent value="check">
            <CheckPostTab />
          </TabsContent>
          <TabsContent value="purchase">
            <PurchaseTab />
          </TabsContent>
          <TabsContent value="send">
            <SendTab />
          </TabsContent>
          <TabsContent value="tally">
            <TallyTab />
          </TabsContent>
          <TabsContent value="settings">
            <SettingsTab />
          </TabsContent>
          <TabsContent value="log">
            <LogTab />
          </TabsContent>
        </Tabs>
      </div>
    </DeskContext.Provider>
  );
}
