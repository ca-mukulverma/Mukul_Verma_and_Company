"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { Flame, Lock } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SgDesk, errText } from "@/components/sg-desk/desk-client";
import { DeskContext } from "@/components/sg-desk/use-desk";
import { HomeTab } from "@/components/sg-desk/home-tab";
import { BringInTab } from "@/components/sg-desk/bring-in-tab";
import { CheckPostTab } from "@/components/sg-desk/check-post-tab";
import { TallyTab } from "@/components/sg-desk/tally-tab";
import { SettingsTab } from "@/components/sg-desk/settings-tab";
import { LogTab } from "@/components/sg-desk/log-tab";
import { SendTab } from "@/components/sg-desk/send-tab";
import { PurchaseTab } from "@/components/sg-desk/purchase-tab";

// SG Desk: S.G Industrial Traders' sales into their TallyPrime, for the MVC
// staff Admin allotted it to (docs/SG_DESK.md). Data in Cloudflare R2; Tally
// through the MV Company Tally extension on SG's Tally PC.
export default function SgDeskPage() {
  const { data: session, status } = useSession();
  const allowed = session?.user?.role === "ADMIN" || !!session?.user?.canUseSgDesk;
  const desk = useMemo(() => new SgDesk(), []);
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
          <Lock className="h-5 w-5" /> SG Desk is only for the MVC staff Admin allotted it to. Ask Admin if you should have it.
        </CardContent>
      </Card>
    );
  if (error)
    return (
      <Card>
        <CardContent className="p-6 text-sm text-destructive">Could not open SG Desk: {error}</CardContent>
      </Card>
    );
  if (!ready) return <Skeleton className="h-64 w-full" />;

  return (
    <DeskContext.Provider value={desk}>
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Flame className="h-6 w-6 text-orange-500" />
          <div>
            <h1 className="text-xl font-semibold">SG Desk</h1>
            <p className="text-xs text-muted-foreground">S.G Industrial Traders, Bhopal – sales and purchases into Tally, GSTR-2B check</p>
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
