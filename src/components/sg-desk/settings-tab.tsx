"use client";

import { useEffect, useState } from "react";
import axios from "axios";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { Seller } from "@/lib/sg-desk/types";
import { AccountsAllotment } from "@/components/accounts/allotment";
import { attempt, useDesk } from "./use-desk";

const FIELDS: [keyof Seller, string][] = [
  ["name", "Firm name"],
  ["gstin", "GSTIN"],
  ["state", "State"],
  ["gst_registration", "GST registration in Tally (blank = '<state> Registration')"],
  ["phone", "Phone"],
  ["email", "Email"],
];

export function SettingsTab() {
  const desk = useDesk();
  const admin = desk.me.isAdmin;
  const [seller, setSeller] = useState<Seller>(desk.settings.seller);
  const [days, setDays] = useState(desk.settings.learn_days);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{desk.client.short}&apos;s details</CardTitle>
          <CardDescription>{admin ? "Used on every voucher (GST registration, company GSTIN)." : "Only Admin changes these."}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          {FIELDS.map(([k, l]) => (
            <label key={k} className="block space-y-1">
              <span className="text-xs text-muted-foreground">{l}</span>
              <Input disabled={!admin} value={String(seller[k] ?? "")} onChange={(e) => setSeller({ ...seller, [k]: e.target.value })} />
            </label>
          ))}
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Address</span>
            <Textarea disabled={!admin} rows={2} value={seller.address} onChange={(e) => setSeller({ ...seller, address: e.target.value })} />
          </label>
          <label className="block space-y-1">
            <span className="text-xs text-muted-foreground">Days of sales to learn from (Read everything)</span>
            <Input type="number" className="w-28" value={days} onChange={(e) => setDays(Number(e.target.value) || 120)} />
          </label>
          <Button size="sm" onClick={() => attempt(() => desk.saveSettings(admin ? { seller, learn_days: days } : { learn_days: days }), "Saved")}>
            Save
          </Button>
        </CardContent>
      </Card>
      {admin && desk.client.code === "sg" && <Allotment />}
      {admin && desk.client.code !== "sg" && <AccountsAllotment only={desk.client.code} />}
    </div>
  );
}

interface Person {
  id: string;
  name: string;
  email: string;
  role: string;
  canUseSgDesk: boolean;
}

function Allotment() {
  const [people, setPeople] = useState<Person[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    attempt(async () => (await axios.get("/api/sg-desk/access")).data.people as Person[]).then((p) => setPeople(p ?? []));
  }, []);
  const toggle = async (p: Person, allowed: boolean) => {
    const ok = await attempt(() => axios.put("/api/sg-desk/access", { userId: p.id, allowed }), allowed ? `SG Desk allotted to ${p.name}` : `SG Desk taken away from ${p.name}`);
    if (ok) setPeople((list) => list!.map((x) => (x.id === p.id ? { ...x, canUseSgDesk: allowed } : x)));
  };
  const shown = (people ?? []).filter((p) => !q || `${p.name} ${p.email}`.toLowerCase().includes(q.toLowerCase()));
  const allotted = (people ?? []).filter((p) => p.canUseSgDesk);
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Who works on SG Desk</CardTitle>
        <CardDescription>
          Admin always has it. Allot it to one or more MVC staff; they see SG Desk in their menu within a minute, with their own login. Now: {allotted.length ? allotted.map((p) => p.name).join(", ") : "nobody else"}.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <Input placeholder="Search staff" value={q} onChange={(e) => setQ(e.target.value)} />
        {!people ? (
          <p className="text-muted-foreground">Loading…</p>
        ) : (
          <div className="max-h-[60vh] divide-y overflow-auto">
            {shown.map((p) => (
              <label key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                <span>
                  {p.name} <span className="text-xs text-muted-foreground">{p.email} · {p.role}</span>
                </span>
                <Switch checked={p.canUseSgDesk} onCheckedChange={(v) => toggle(p, v)} />
              </label>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
