"use client";

import { useCallback, useEffect, useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Loader2, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { apiErrorMessage } from "@/components/billing/bill-types";

// Control Centre → Clients → Sign-in IDs: the people at a client who open the desktop software (SG Desk) with an
// ID and password. Admin IDs may also clean the app fully. MVC Admins of this website sign in with their own email.

interface DeskUser {
  id: string;
  login: string;
  name: string;
  role: string;
  active: boolean;
  lastLoginAt: string | null;
}

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }) : "never";

export function DeskLogins({ deskId, name }: { deskId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<DeskUser[] | null>(null);
  const [form, setForm] = useState({ login: "", name: "", password: "", role: "STAFF" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    axios
      .get<{ users: DeskUser[] }>(`/api/admin/desk/users?desk=${deskId}`)
      .then((r) => setUsers(r.data.users))
      .catch((e) => toast.error(apiErrorMessage(e, "Could not load")));
  }, [deskId]);
  useEffect(() => {
    if (open) load();
  }, [open, load]);

  const add = async () => {
    setBusy(true);
    try {
      await axios.post("/api/admin/desk/users", { deskClientId: deskId, ...form });
      toast.success(`ID ${form.login} made – tell the person their password`);
      setForm({ login: "", name: "", password: "", role: "STAFF" });
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const patch = async (u: DeskUser, data: Record<string, unknown>) => {
    try {
      await axios.patch("/api/admin/desk/users", { id: u.id, ...data });
      toast.success("Saved");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e));
    }
  };

  const newPassword = (u: DeskUser) => {
    const pw = window.prompt(`New password for ${u.login} (at least 6 characters)`);
    if (pw) patch(u, { password: pw });
  };

  if (!open)
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Users className="mr-1 h-4 w-4" /> Sign-in IDs
      </Button>
    );

  return (
    <div className="w-full space-y-2 rounded-md border bg-muted/30 p-2 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-medium">Sign-in IDs for {name}</span>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Close
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        Staff open the software with these. An Admin ID can also clean the app fully. MVC Admins sign in with their own
        email and password. A change works at the next sign-in (the PC keeps the last good password for when the
        internet is down).
      </p>
      {users === null ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : users.length === 0 ? (
        <p className="text-muted-foreground">No IDs yet.</p>
      ) : (
        users.map((u) => (
          <div key={u.id} className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{u.login}</span>
            <span>{u.name}</span>
            <Badge variant={u.role === "ADMIN" ? "default" : "outline"}>{u.role === "ADMIN" ? "Admin" : "Staff"}</Badge>
            {!u.active && <Badge variant="secondary">Switched off</Badge>}
            <span className="text-xs text-muted-foreground">last sign-in {when(u.lastLoginAt)}</span>
            <Button size="sm" variant="outline" onClick={() => newPassword(u)}>
              New password
            </Button>
            <Button size="sm" variant="outline" onClick={() => patch(u, { role: u.role === "ADMIN" ? "STAFF" : "ADMIN" })}>
              Make {u.role === "ADMIN" ? "staff" : "admin"}
            </Button>
            <Button size="sm" variant={u.active ? "destructive" : "default"} onClick={() => patch(u, { active: !u.active })}>
              {u.active ? "Switch off" : "Switch on"}
            </Button>
          </div>
        ))
      )}
      <div className="grid gap-2 sm:grid-cols-5">
        <Input placeholder="ID, e.g. ramesh" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value.toLowerCase() })} />
        <Input placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <Input placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <select
          className="h-9 rounded-md border bg-background px-2"
          value={form.role}
          onChange={(e) => setForm({ ...form, role: e.target.value })}
        >
          <option value="STAFF">Staff</option>
          <option value="ADMIN">Admin (can clean the app)</option>
        </select>
        <Button onClick={add} disabled={busy || !form.login || form.password.length < 6}>
          {busy ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Plus className="mr-1 h-4 w-4" />} Add ID
        </Button>
      </div>
    </div>
  );
}
