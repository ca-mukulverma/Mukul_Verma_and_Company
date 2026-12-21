"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { BookOpenCheck, Building2, ExternalLink, Flame, Gem, HardHat, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ACCOUNTS_DESKS, deskLevel } from "@/lib/accounts/desks";
import { AccountsAllotment } from "@/components/accounts/allotment";
import { openDeskWindow } from "@/components/accounts/open-desk";

const ICONS = { sg: Flame, gudakesa: Building2, mc: HardHat, amrapali: Gem, advitiya: ScanLine } as const;

// Accounts: clients whose books MVC keeps. Each desk opens in its own window (docs/ACCOUNTS.md).
export default function AccountsPage() {
  const { data: session } = useSession();
  const mine = ACCOUNTS_DESKS.filter((d) => deskLevel(session?.user, d.code));
  const isAdmin = session?.user?.role === "ADMIN";
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <BookOpenCheck className="h-6 w-6" />
        <div>
          <h1 className="text-2xl font-semibold">Accounts</h1>
          <p className="text-sm text-muted-foreground">Clients whose books MVC keeps. Each desk opens in its own window, so this app stays quick.</p>
        </div>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {mine.map((d) => {
          const Icon = ICONS[d.code];
          const level = deskLevel(session?.user, d.code);
          return (
            <Card key={d.code}>
              <CardHeader className="flex flex-row items-center gap-3 space-y-0">
                <Icon className="h-8 w-8 text-primary" />
                <div>
                  <CardTitle className="text-lg">{d.name}</CardTitle>
                  <p className="text-xs text-muted-foreground">{level === "admin" ? "Admin" : level === "reviewer" ? "Reviewer" : "Staff"}</p>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <p className="text-sm text-muted-foreground">{d.about}</p>
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => openDeskWindow(d.window, d.code)}>
                    <ExternalLink className="mr-2 h-4 w-4" /> Open {d.short} desk
                  </Button>
                  <Button variant="outline" asChild>
                    <Link href={d.page}>Details</Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
        {!mine.length && <p className="text-sm text-muted-foreground">No Accounts desk is allotted to you. Ask Admin.</p>}
      </div>
      {isAdmin && <AccountsAllotment />}
    </div>
  );
}
