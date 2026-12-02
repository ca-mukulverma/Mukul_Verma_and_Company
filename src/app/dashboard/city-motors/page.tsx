"use client";

import { Suspense, useCallback, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Car } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { Segmented, StatusLine, istToday, periodOf, useCmStatus } from "@/components/city-motors/common";
import { PartyView, SalesmanView, SalesmenView } from "@/components/city-motors/reports";
import { TargetsView } from "@/components/city-motors/targets";
import { SettingsView } from "@/components/city-motors/settings";

// City Motors (a client; Maruti parts dealer), Admin only: each salesman's
// targets, sales and recovery from City Motors' Tally, their parties and the
// parties' ledgers. docs/CITY_MOTORS.md

export default function CityMotorsPageWrapper() {
  return (
    <Suspense fallback={<Skeleton className="h-96 w-full" />}>
      <CityMotorsPage />
    </Suspense>
  );
}

function CityMotorsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const today = istToday();
  const view = search.get("view") ?? "";
  const per = periodOf(search, today);
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);
  const { status, refresh, waiting, reload: reloadStatus } = useCmStatus(reload);

  // Change some of the address's parameters (period, branch…) and keep the rest
  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(search.toString());
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    if ("p" in changes && changes.p !== "custom") {
      next.delete("from");
      next.delete("to");
    }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  // Open another screen of the module
  const go = (params: Record<string, string>) => {
    router.push(`${pathname}?${new URLSearchParams(params).toString()}`);
    window.scrollTo(0, 0);
  };

  const section = view === "targets" ? "targets" : view === "settings" ? "settings" : "reports";
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold">
            <Car className="h-6 w-6" /> City Motors
          </h1>
          <p className="text-sm text-muted-foreground">Salesmen&apos;s targets, sales and recovery, from City Motors&apos; Tally.</p>
        </div>
        <StatusLine status={status} refresh={refresh} waiting={waiting} />
      </div>
      <Segmented
        label="City Motors"
        value={section}
        onChange={(s) => go(s === "reports" ? {} : { view: s })}
        options={[
          ["reports", "Salesmen"],
          ["targets", "Targets"],
          ["settings", "Settings"],
        ]}
      />
      {view === "salesman" ? (
        <SalesmanView per={per} today={today} id={search.get("id") ?? ""} set={set} go={go} reloadKey={reloadKey} />
      ) : view === "party" ? (
        <PartyView per={per} today={today} sid={search.get("s") ?? ""} name={search.get("name") ?? ""} set={set} go={go} reloadKey={reloadKey} />
      ) : view === "targets" ? (
        <TargetsView month={/^\d{4}-\d{2}$/.test(search.get("month") ?? "") ? search.get("month")! : today.slice(0, 7)} setMonth={(month) => set({ month })} />
      ) : view === "settings" ? (
        <SettingsView
          onSaved={() => {
            reloadStatus().catch(() => undefined);
            reload();
          }}
        />
      ) : (
        <SalesmenView per={per} today={today} branch={search.get("b") ?? ""} set={set} go={go} reloadKey={reloadKey} />
      )}
    </div>
  );
}
