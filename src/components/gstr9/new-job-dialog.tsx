"use client";

import { useState } from "react";
import axios from "axios";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ClientPicker, type ClientOption } from "@/components/billing/client-picker";
import { apiError } from "@/components/compliance/types";
import { emptyParty, PartyForm, partyPayload, type PartyFields } from "./party-form";
import { fyText } from "@/lib/gstr9";

export interface PartyOption {
  id: string;
  legalName: string;
  tradeName: string | null;
  gstin: string;
}

type Mode = "client" | "saved" | "new";

// A new GSTR-9: a regular client (its saved returns are used), an outside
// party saved before, or a new outside party
export function NewJobDialog({
  open,
  onOpenChange,
  fy,
  parties,
  users,
  connectors,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fy: number;
  parties: PartyOption[];
  users: { id: string; name: string }[];
  connectors: { id: string; name: string }[];
  onCreated: (id: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("client");
  const [client, setClient] = useState<ClientOption | null>(null);
  const [partyId, setPartyId] = useState("");
  const [party, setParty] = useState<PartyFields>(emptyParty());
  const [assignedToId, setAssignedToId] = useState("");
  const [saving, setSaving] = useState(false);

  const ready = mode === "client" ? !!client : mode === "saved" ? !!partyId : party.gstin.length === 15 && party.legalName.trim().length >= 2;

  const create = async () => {
    setSaving(true);
    try {
      const body = {
        fy,
        assignedToId: assignedToId || null,
        ...(mode === "client" ? { clientId: client!.id } : mode === "saved" ? { partyId } : { party: partyPayload(party, { withGstin: true }) }),
      };
      const { data } = await axios.post("/api/gstr9/jobs", body);
      toast.success("GSTR-9 started");
      onOpenChange(false);
      onCreated(data.id);
    } catch (e) {
      // Already started: open it
      if (axios.isAxiosError(e) && e.response?.status === 409 && e.response.data?.id) {
        toast.info(apiError(e));
        onOpenChange(false);
        onCreated(e.response.data.id);
      } else toast.error(apiError(e, "Could not start the GSTR-9"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>New GSTR-9 · {fyText(fy)}</DialogTitle>
          <DialogDescription>One GSTR-9 per GSTIN. A regular client&apos;s returns already saved in Compliance are used as they are.</DialogDescription>
        </DialogHeader>
        <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
          <TabsList>
            <TabsTrigger value="client">Regular client</TabsTrigger>
            <TabsTrigger value="saved" disabled={!parties.length}>
              Outside party (saved)
            </TabsTrigger>
            <TabsTrigger value="new">New outside party</TabsTrigger>
          </TabsList>
          <TabsContent value="client" className="space-y-2 pt-2">
            <Label>Client (the GSTIN saved on the client is used)</Label>
            <ClientPicker value={client} onChange={setClient} />
          </TabsContent>
          <TabsContent value="saved" className="space-y-2 pt-2">
            <Label>Outside party</Label>
            <Select value={partyId} onValueChange={setPartyId}>
              <SelectTrigger>
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {parties.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.tradeName || p.legalName} · {p.gstin}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </TabsContent>
          <TabsContent value="new" className="pt-2">
            <PartyForm value={party} onChange={setParty} connectors={connectors} />
          </TabsContent>
        </Tabs>
        <div className="space-y-1">
          <Label>Working on it</Label>
          <Select value={assignedToId || "none"} onValueChange={(v) => setAssignedToId(v === "none" ? "" : v)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Nobody yet</SelectItem>
              {users.map((u) => (
                <SelectItem key={u.id} value={u.id}>
                  {u.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={create} disabled={!ready || saving}>
            {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Start GSTR-9
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
