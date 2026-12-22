/* eslint-disable @typescript-eslint/no-explicit-any */
// Shapes of SG Desk's data, kept in Cloudflare R2 as JSON (docs/SG_DESK.md).
// Bills keep the desktop app's field names (snake_case) so the logic ports
// one to one.
export type { Tree } from "./tree";
import type { PackSettings } from "./pack";

export type Kind = "credit" | "cash";

export interface Party {
  name: string;
  gstin: string;
  address: string;
  state: string;
  pincode: string;
  mobile: string;
}

export interface Line {
  name: string;
  hsn: string;
  qty: number;
  unit: string;
  rate: number;
  discount: number;
  amount: number;
  gst_rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  rate_line?: boolean;
  sales_ledger?: string;
}

export interface HsnRow {
  hsn: string;
  desc: string;
  uqc: string;
  qty: number;
  rate: number;
  taxable: number;
  [k: string]: any;
}

export interface Bill {
  id: string;
  batch_id: string;
  seq: number;
  kind: Kind;
  bill_no: string;
  date: string;
  party: Party;
  items: Line[];
  charges: { key: string; name: string; amount: number; ledger: string }[];
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
  round_off: number | null;
  total: number | null;
  taxable?: number;
  subtotal?: number;
  narration: string;
  narration_override?: string;
  extra: Record<string, any>;
  godown?: string;
  source: Record<string, any>;
  warnings?: string[];
  inter_state?: boolean;
  transport?: number;
  transport_gst?: boolean;
  transport_rate?: number | null;
  transport_hsn?: string;
  transport_tax?: Record<string, number>;
  hsn_rows?: HsnRow[];
  // Amrapali: quantity for the HSN working, GST rate -> quantity (item-hsn.ts)
  hsn_qty?: Record<string, number>;
  party_ledger_override?: string;
  match?: { ledger: string; status: string; score: number; candidates: any[] };
  match_manual?: boolean;
  item_matches?: Record<string, any>;
  checked?: boolean;
  checked_by?: string;
  checked_at?: number | null;
  posted?: boolean;
  post_result?: Record<string, any>;
  reentry?: Record<string, any> | null;
  edits?: Record<string, any>[];
  tally_check?: { at: number; missing: string[] };
  posting?: { by: string; at: number } | null;
  ai?: Record<string, any>;
  [k: string]: any;
}

export interface Batch {
  id: string;
  kind: Kind;
  filename: string;
  // R2 key of the uploaded Excel / PDF
  file: string;
  created_at: number;
  created_by: string;
  info: Record<string, any>;
  bills: Bill[];
  next_seq: number;
}

// One line per file in batches/index.json: enough for the lists, the month
// choice, duplicates and the HSN drop-downs without opening every file
export interface BatchSummary {
  id: string;
  kind: Kind;
  filename: string;
  created_at: number;
  created_by: string;
  month: string;
  count: number;
  checked: number;
  posted: number;
  total: number;
  state?: string;
  nos: string[];
  posted_keys: string[];
  hsn_rows?: { hsn: string; desc: string; uqc: string; rate: number; taxable: number }[];
  hsn_used?: Record<string, number>;
  hsn_info?: Record<string, { desc: string; uqc: string }>;
}

export interface Memory {
  party: Record<string, string>;
  item: Record<string, string>;
  hsn: Record<string, { desc: string; uqc: string; rate: number | null }>;
}

export interface Masters {
  at: number;
  company: string;
  groups: { name: string; parent: string }[];
  ledgers: any[];
  items: any[];
  units: any[];
  godowns: any[];
  vtypes: { name: string; parent: string; numbering?: string; active?: boolean }[];
}

export interface Seller {
  name: string;
  tagline: string;
  address: string;
  gstin: string;
  phone: string;
  email: string;
  state: string;
  bank: string;
  gst_registration?: string;
}

export interface Settings {
  company: string;
  learn_days: number;
  seller: Seller;
  // the month pack to the client: emails, HSN digits (docs/SG_DESK.md)
  pack?: PackSettings;
}

export interface LogEntry {
  ts: number;
  by: string;
  bill_id: string | null;
  bill_no?: string;
  action: string;
  ok: boolean;
  message: string;
  response?: string;
}

export type Profile = Record<string, any>;
