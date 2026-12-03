"use client";

import { useState } from "react";
import axios from "axios";
import { signOut, useSession } from "next-auth/react";
import { Loader2, LogOut } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";

// "Log out of all devices" (api/auth/logout-everywhere).
// Without user: the signed-in user's own account, this device included.
// With user (Admin, on a user's page): that user's devices; Admin stays signed in.
export function LogoutEverywhereButton({
  user,
  className,
}: {
  user?: { id: string; name: string };
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const { data: session } = useSession();
  // Admin opening their own user page counts as their own account
  const own = !user || user.id === session?.user?.id;

  const run = async () => {
    setBusy(true);
    try {
      await axios.post("/api/auth/logout-everywhere", own || !user ? {} : { userId: user.id });
      if (own) {
        await signOut({ callbackUrl: "/login?reason=signed-out-everywhere" });
        return;
      }
      toast.success(`${user?.name} will be signed out of every device within a minute.`);
    } catch (error: unknown) {
      toast.error(
        (error as { response?: { data?: { error?: string } } })?.response?.data?.error ||
          "Could not log out of all devices"
      );
    }
    setBusy(false);
  };

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="outline" className={className} disabled={busy}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogOut className="mr-2 h-4 w-4" />}
          Log out of all devices
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {own ? "Log out of all devices?" : `Log ${user?.name} out of all devices?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {own
              ? "Every phone, computer and installed app signed in to your account is signed out within a minute, this one right now. Sign in again with your password. Your password does not change."
              : `Every phone, computer and installed app signed in as ${user?.name} is signed out within a minute. Their password does not change: if it may be known to someone else, reset it instead (that also signs them out).`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={run}>Log out of all devices</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
