"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useSession } from "next-auth/react";
import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { deskByCode, deskLevel } from "@/lib/accounts/desks";
import { AccountsAllotment } from "@/components/accounts/allotment";
import { openDeskWindow } from "@/components/accounts/open-desk";
import { deskExtensionVersion, downloadTallyExtension, extensionCanGk, extensionCanMc, tallyExtensionVersion } from "@/components/billing/tally-extension";
import { useEffect, useState } from "react";

// One client's desk in Accounts: open its window; Admin allots it (docs/ACCOUNTS.md)
export default function AccountsDeskPage() {
  const { desk: code } = useParams<{ desk: string }>();
  const { data: session } = useSession();
  const desk = deskByCode(code);
  const level = deskLevel(session?.user, code);
  const [ext, setExt] = useState<string | null>(null);
  useEffect(() => setExt(tallyExtensionVersion()), []);
  if (!desk) return <p>No such desk.</p>;
  if (!level) return <p className="text-sm text-muted-foreground">{desk.name}&apos;s desk is only for Admin and the staff Admin allotted it to.</p>;
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">{desk.name}</CardTitle>
          <p className="text-sm text-muted-foreground">{desk.about}</p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <Button size="lg" onClick={() => openDeskWindow(desk.window, desk.code)}>
              <ExternalLink className="mr-2 h-4 w-4" /> Open {desk.short} desk (own window)
            </Button>
            {desk.code === "sg" && (
              <Button variant="outline" asChild>
                <Link href="/dashboard/sg-desk">Open inside this app (old way)</Link>
              </Button>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            Posting into Tally works on the PC where TallyPrime runs, in Google Chrome with the MV Company Tally extension {deskExtensionVersion(desk.code)} or later. On this computer:{" "}
            {ext ? `version ${ext}${(desk.code === "mc" ? extensionCanMc(ext) : extensionCanGk(ext)) ? "" : " – please update"}` : "not installed"}.{" "}
            <button className="underline" onClick={() => downloadTallyExtension()}>
              Download the extension
            </button>
          </p>
        </CardContent>
      </Card>
      {level === "admin" && <AccountsAllotment only={desk.code} />}
    </div>
  );
}
