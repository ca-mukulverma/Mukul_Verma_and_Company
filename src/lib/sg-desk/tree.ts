/* eslint-disable @typescript-eslint/no-explicit-any */
// Tally's group tree: which groups a ledger sits under (sg/learner.py Tree)

export class Tree {
  gparent = new Map<string, string>();
  ledgers = new Map<string, any>();

  constructor(groups: { name: string; parent?: string }[], ledgers: any[]) {
    for (const g of groups) this.gparent.set(g.name, g.parent ?? "");
    for (const l of ledgers) this.ledgers.set(l.name, l);
  }

  // Groups above a ledger or group, nearest first
  chain(name: string): string[] {
    const out: string[] = [];
    let cur = this.ledgers.has(name) ? this.ledgers.get(name).parent ?? "" : this.gparent.get(name) ?? "";
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      out.push(cur);
      cur = this.gparent.get(cur) ?? "";
    }
    return out;
  }

  under(name: string, ...groups: string[]) {
    const ch = this.chain(name).map((c) => c.toLowerCase());
    return groups.some((g) => ch.includes(g.toLowerCase()));
  }
  isCash(name: string) {
    return this.under(name, "Cash-in-Hand");
  }
  isBank(name: string) {
    return this.under(name, "Bank Accounts", "Bank OD A/c", "Bank OCC A/c");
  }
  isSales(name: string) {
    return this.under(name, "Sales Accounts");
  }
  isTax(name: string) {
    return this.under(name, "Duties & Taxes") || !!taxKind(this.ledgers.get(name) ?? { name });
  }
  isDebtor(name: string) {
    return this.under(name, "Sundry Debtors", "Sundry Creditors");
  }
}

// cgst / sgst / igst / cess / tcs / '' for a ledger
export function taxKind(ledger: any): string {
  const head = String(ledger?.gst_duty_head ?? "").toLowerCase();
  const n = String(ledger?.name ?? "").toLowerCase();
  if (head.includes("central") || head.includes("cgst")) return "cgst";
  if (head.includes("state") || head.includes("sgst") || head.includes("ut tax") || head.includes("utgst")) return "sgst";
  if (head.includes("integrated") || head.includes("igst")) return "igst";
  if (head.includes("cess")) return "cess";
  if (/\bcgst\b|central\s*(gst|tax)/.test(n)) return "cgst";
  if (/\b(sgst|utgst)\b|state\s*(gst|tax)/.test(n)) return "sgst";
  if (/\bigst\b|integrated/.test(n)) return "igst";
  if (/\btcs\b/.test(n)) return "tcs";
  if (n.includes("cess")) return "cess";
  return "";
}
