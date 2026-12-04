"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

// An outside party's details (docs/GSTR9.md §5): used when adding one and on
// its GSTR-9 page. The password box is for a new password only: the saved
// one is never filled in here.

export interface PartyFields {
  gstin: string;
  legalName: string;
  tradeName: string;
  address: string;
  contactPerson: string;
  phone: string;
  email: string;
  connectorId: string;
  tallyLedgerName: string;
  gstUsername: string;
  gstPassword: string;
}

export const emptyParty = (): PartyFields => ({
  gstin: "",
  legalName: "",
  tradeName: "",
  address: "",
  contactPerson: "",
  phone: "",
  email: "",
  connectorId: "",
  tallyLedgerName: "",
  gstUsername: "",
  gstPassword: "",
});

// For the API: blank password left out (kept as it is) unless asked to remove
export function partyPayload(p: PartyFields, opts: { withGstin: boolean; removePassword?: boolean }) {
  const { gstin, gstPassword, ...rest } = p;
  return {
    ...rest,
    ...(opts.withGstin && { gstin }),
    ...(gstPassword ? { gstPassword } : opts.removePassword ? { gstPassword: "" } : {}),
  };
}

export function PartyForm({
  value,
  onChange,
  connectors,
  gstinLocked,
  hasPassword,
}: {
  value: PartyFields;
  onChange: (next: PartyFields) => void;
  connectors: { id: string; name: string }[];
  gstinLocked?: boolean;
  hasPassword?: boolean;
}) {
  const set = (key: keyof PartyFields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...value, [key]: e.target.value });
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label>GSTIN</Label>
        <Input value={value.gstin} onChange={(e) => onChange({ ...value, gstin: e.target.value.toUpperCase() })} disabled={gstinLocked} maxLength={15} className="font-mono" />
      </div>
      <div className="space-y-1">
        <Label>Legal name</Label>
        <Input value={value.legalName} onChange={set("legalName")} maxLength={150} />
      </div>
      <div className="space-y-1">
        <Label>Trade name</Label>
        <Input value={value.tradeName} onChange={set("tradeName")} maxLength={150} />
      </div>
      <div className="space-y-1">
        <Label>Contact person</Label>
        <Input value={value.contactPerson} onChange={set("contactPerson")} maxLength={75} />
      </div>
      <div className="space-y-1 sm:col-span-2">
        <Label>Address (printed on the bill)</Label>
        <Textarea value={value.address} onChange={set("address")} rows={2} maxLength={500} />
      </div>
      <div className="space-y-1">
        <Label>Phone</Label>
        <Input value={value.phone} onChange={set("phone")} maxLength={15} />
      </div>
      <div className="space-y-1">
        <Label>Email</Label>
        <Input value={value.email} onChange={set("email")} maxLength={75} type="email" />
      </div>
      <div className="space-y-1">
        <Label>Referred by (connector)</Label>
        <Select value={value.connectorId || "none"} onValueChange={(v) => onChange({ ...value, connectorId: v === "none" ? "" : v })}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">No connector: billed to the party</SelectItem>
            {connectors.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1">
        <Label>Tally ledger (if not the legal name)</Label>
        <Input value={value.tallyLedgerName} onChange={set("tallyLedgerName")} maxLength={100} disabled={!!value.connectorId} />
      </div>
      <div className="space-y-1">
        <Label>GST portal username</Label>
        <Input value={value.gstUsername} onChange={set("gstUsername")} maxLength={75} autoComplete="off" />
      </div>
      <div className="space-y-1">
        <Label>GST portal password{hasPassword ? " (saved: type to change)" : ""}</Label>
        <Input value={value.gstPassword} onChange={set("gstPassword")} maxLength={100} type="password" autoComplete="new-password" placeholder={hasPassword ? "••••••••" : ""} />
      </div>
      <p className="text-xs text-muted-foreground sm:col-span-2">The password is kept encrypted. Each time someone views it, it is logged with their name.</p>
    </div>
  );
}
